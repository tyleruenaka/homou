import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { deflateRaw, inflateRaw } from 'node:zlib'
import type Database from 'better-sqlite3'
import { BACKUP_DIR, DATA_DIR, DB_FILE, FILES_DIR } from '../../server/lib/paths.ts'
import * as store from './store.ts'

/**
 * Keeps everything SQLite writes in the owner's Supabase, and lets nothing leave before it is there. The disk here is only borrowed: it is gone with this program.
 *
 * SQLite writes every change to a log next to its file (WAL). What is new in it goes up, and one note in Supabase names all the pieces in their order. The note
 * is only ever replaced by whoever read the last one, in one step. So of two copies that both think they are the CRM, only one can save anything, and what is
 * not saved does not leave. Now and then the log is folded into the file, and the file goes up anew.
 */
type Real = Database.Database
type Gen = { /** The file as it was when this stretch of the log began. Null: the one before, with its log folded in. */ base: string | null; parts: number; /** Tells this log from the next one. */ salt: string | null; /** Pieces of the log, and how long they are. */ segs: { id: string; bytes: number }[] }
export type Note = {
  /** Counts who had it. */
  epoch: number
  /** Who has it, in which machine, and where it answers. */
  by: string; box: string; url: string; since: number; version: string
  /** Whoever had it has stopped by itself. */
  free: boolean
  /** The CRM is on its owner's computer again, so nobody is started any more (door/api/homou-door.js). */
  home?: boolean
  memory?: number
  gens: Gen[]
  /** The end of the log, in here because one note is quicker than a piece and a note. */
  tail: string; tailBytes: number
  /** Pieces nobody needs any more. They stay until the next fold, as a way back. */
  drop: string[]
}
const NONE: Note = { epoch: 0, by: '', box: '', url: '', since: 0, version: '', free: true, gens: [], tail: '', tailBytes: 0, drop: [] }
const MB = 1024 * 1024, PART = 8 * MB, SEGMENT = MB / 8, MANY = 48
export const pace = { fold: 32 * MB, background: 2_000 }
const small = promisify(deflateRaw) as (b: Buffer, o: object) => Promise<Buffer>, big = promisify(inflateRaw) as (b: Buffer) => Promise<Buffer>
const pack = (b: Buffer) => small(b, { level: 1 })
const LOG = `${DB_FILE}-wal`, HEAD = 32

let n = 0, now: Note = NONE
export const note = () => now
export const stats = { notes: 0, bytes: 0, folds: 0 }

// ---- SQLite ----

const need = createRequire(import.meta.url), where = need.resolve('better-sqlite3'), Plain = need(where) as new (file?: string, options?: Database.Options) => Real
const open = new Set<Real>()
/** Everybody who opens the database gets this one. Folding the log is only done here, or a piece of it would be gone before it was saved. */
class Kept extends (Plain as new (file?: string, options?: Database.Options) => Real) {
  constructor(file?: string, options?: Database.Options) {
    super(file, options)
    if (file && path.resolve(file) === DB_FILE) { this.pragma('wal_autocheckpoint = 0'); open.add(this) }
  }
  close() { open.delete(this); return super.close() }
}
need.cache[where]!.exports = Object.assign(Kept, { default: Kept })
/** One that stays open. SQLite folds the log by itself when the last one closes. */
let keeper: Real | null = null
let held: bigint | null = null
function hold(): Real {
  const { ino } = fs.statSync(DB_FILE, { bigint: true })
  // Another file took its place, such as a backup the owner went back to.
  if (keeper && ino !== held) letGo()
  if (!keeper) { keeper = new Plain(DB_FILE, { timeout: 0 }); keeper.pragma('wal_autocheckpoint = 0'); held = ino }
  return keeper
}
/** An update of the data wants the database for itself. */
const letGo = () => { keeper?.close(); keeper = null }

const sizeOf = (file: string) => { try { return fs.statSync(file).size } catch { return 0 } }
function saltOf(): string | null {
  if (sizeOf(LOG) < HEAD) return null
  const fd = fs.openSync(LOG, 'r'), b = Buffer.alloc(8)
  try { fs.readSync(fd, b, 0, 8, 16) } finally { fs.closeSync(fd) }
  return b.toString('hex')
}
function readLog(from: number, to: number) {
  const b = Buffer.alloc(Math.max(0, to - from))
  if (b.length) { const fd = fs.openSync(LOG, 'r'); try { fs.readSync(fd, b, 0, b.length, from) } finally { fs.closeSync(fd) } }
  return b
}
const markOfFile = () => { try { const s = fs.statSync(DB_FILE, { bigint: true }); return `${s.size}:${s.mtimeNs}:${s.ino}` } catch { return null } }
/** The file as this program left it. Another one means that somebody folded or replaced it. */
let file: string | null = null
/** How much of the log was handed over, and how much of it is saved for sure. */
let taken = 0, sure = 0, tail: Buffer = Buffer.alloc(0)

// ---- The note ----

/** Somebody else is the CRM by now. Nothing may happen here any more, not even finishing. */
export class Gone extends Error {}
const out = (): never => process.exit(3)
async function write(patch: Partial<Note>) {
  const next = { ...now, ...patch }, value = JSON.stringify(next)
  for (;;) {
    if (await store.swap(n, value)) break
    // Either somebody else was here, or it went through and only the answer got lost.
    const there = await store.read()
    if (there?.value === value) break
    if ((there?.n ?? 0) !== n) throw new Gone()
    await sleep(200)
  }
  n++
  now = next
  stats.notes++
  stats.bytes += value.length
}
let asking: Promise<void> | null = null
/** One more question before something leaves. A program that was frozen for a while does not know that it was replaced. */
export async function stillMine() {
  // One that was asked before this call may have been answered before it, too.
  if (asking) await asking
  await (asking ??= store.read(n).then(there => { if (!there || (there.n !== n && (JSON.parse(there.value!) as Note).by !== now.by)) throw new Gone() }).finally(() => { asking = null }))
}

// ---- Saving ----

const seen = new Map<string, string>()
let filesAt = 0n, unsettled = false
const SETTLED = 3_000, folderAt = () => fs.statSync(FILES_DIR, { bigint: true }).mtimeNs
/** Files that are new here, or were changed. They come in pieces, so while a copy is coming in only those are taken that have been left alone for a moment. */
function newFiles(all: boolean): { name: string; mark: string }[] {
  const at = folderAt()
  if (at === filesAt && !unsettled) return []
  filesAt = at
  unsettled = false
  const out: { name: string; mark: string }[] = []
  for (const name of fs.readdirSync(FILES_DIR)) {
    const s = fs.statSync(path.join(FILES_DIR, name)), mark = `${s.size}:${s.mtimeMs}`
    if (Date.now() - s.mtimeMs < SETTLED) unsettled = true
    if (seen.get(name) !== mark && (all || Date.now() - s.mtimeMs > SETTLED)) out.push({ name, mark })
  }
  return out
}
const each = async <T>(all: T[], many: number, job: (one: T) => Promise<void>) => { const left = [...all]; await Promise.all(Array.from({ length: Math.min(many, left.length) }, async () => { for (let one; (one = left.shift()) !== undefined;) await job(one) })) }
/** The free plan of Supabase takes 50 MB at a time, so a larger one goes up in parts. */
const WHOLE = 45 * MB
const shelve = (all: boolean) => each(newFiles(all), 6, async ({ name, mark }) => {
  const from = path.join(FILES_DIR, name)
  if (sizeOf(from) > WHOLE || !await store.put(store.FILES, name, await fs.promises.readFile(from))) await putFile(`files/${name}`, from)
  seen.set(name, mark)
})
async function getFile(name: string): Promise<Buffer | null> {
  const parts: Buffer[] = []
  for (let part; (part = await store.get(store.PIECES, `files/${name}.${parts.length}`));) parts.push(await big(part))
  return parts.length ? Buffer.concat(parts) : store.get(store.FILES, name)
}

/** A file in parts, each made small. */
async function putFile(name: string, from: string): Promise<number> {
  const h = await fs.promises.open(from), { size } = await h.stat(), parts = Math.max(1, Math.ceil(size / PART))
  try {
    await each(Array.from({ length: parts }, (_, i) => i), 3, async i => { const b = Buffer.alloc(Math.min(PART, size - i * PART)); await h.read(b, 0, b.length, i * PART); await store.put(store.PIECES, `${name}.${i}`, await pack(b)) })
  } finally { await h.close() }
  return parts
}
const idsOf = (g: Gen) => [...(g.base ? Array.from({ length: g.parts }, (_, i) => `${g.base}.${i}`) : []), ...g.segs.map(s => s.id)]

/** Whether the log here goes on where the saved one ended. */
function goesOn(): boolean {
  const g = now.gens.at(-1), salt = saltOf()
  return !!g && markOfFile() === file && (salt === null ? taken === 0 : (g.salt ?? salt) === salt && sizeOf(LOG) >= taken)
}
const settled = async () => { while ([...open].some(d => d.open && d.inTransaction)) await sleep(2) }
/** False: somebody is in the middle of reading. What is in the file by then is in the log as well, so nothing is wrong. */
function foldNow(): boolean {
  const [done] = hold().pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[]
  file = markOfFile()
  if (done.busy || sizeOf(LOG)) return false
  taken = sure = 0
  tail = Buffer.alloc(0)
  return true
}
async function ship(all: boolean): Promise<void> {
  await shelve(all)
  if (!fs.existsSync(DB_FILE)) return
  await settled()
  hold()
  if (!goesOn()) {
    // The first time, or an update has made the file anew. What was saved before stays the truth until all of this is up.
    while (!foldNow()) await sleep(20)
    const base = `db/${randomUUID()}`, parts = await putFile(base, DB_FILE), before = now.gens.flatMap(idsOf), old = now.drop
    await write({ gens: [{ base, parts, salt: null, segs: [] }], tail: '', tailBytes: 0, drop: before })
    stats.folds++
    void store.del(old).catch(() => {})
  }
  await settled()
  const to = sizeOf(LOG), from = taken, g = now.gens.at(-1)!
  if (to === from) return
  const salt = saltOf()
  tail = Buffer.concat([tail, readLog(from, to)])
  taken = to
  let { segs } = g, { drop } = now
  if (tail.length > SEGMENT) {
    segs = [...segs, ...await segments(tail)]
    tail = Buffer.alloc(0)
  }
  const first = segs.findIndex(s => s.bytes < PART / 2)
  if (first >= 0 && segs.length - first > MANY) {
    // Many small ones become a few large ones, or the note would grow and grow. The large ones are in front.
    const size = (some: typeof segs) => some.reduce((sum, s) => sum + s.bytes, 0), start = size(segs.slice(0, first)), few = segs.slice(first)
    drop = [...drop, ...few.map(s => s.id)]
    segs = [...segs.slice(0, first), ...await segments(readLog(start, start + size(few)))]
  }
  await write({ gens: [...now.gens.slice(0, -1), { ...g, salt, segs }], tail: tail.length ? (await pack(tail)).toString('base64') : '', tailBytes: tail.length, drop })
  sure = to
  // Two stretches of the log: a fold that was cut off, which only lacks the file.
  if ((now.gens.length > 1 || to > Math.max(pace.fold, sizeOf(DB_FILE))) && !folding && !ended) folding = fold().catch(fail).finally(() => { folding = null })
}
/** Never larger than Supabase takes. */
async function segments(bytes: Buffer) {
  const all = Array.from({ length: Math.ceil(bytes.length / PART) }, (_, i) => ({ id: `log/${randomUUID()}`, bytes: Math.min(PART, bytes.length - i * PART) }))
  await each([...all.entries()], 3, async ([i, s]) => { await store.put(store.PIECES, s.id, await pack(bytes.subarray(i * PART, i * PART + s.bytes))) })
  return all
}
let folding: Promise<void> | null = null
/** Folds the log while work goes on: the file does not change until the next time, so it goes up in peace. */
async function fold() {
  const folded = now.gens.length > 1 || await inTurn(async () => {
    while (await settled(), !goesOn() || sizeOf(LOG) !== sure) await ship(true)
    const last = now.gens.at(-1)!, end = tail
    if (!foldNow()) return false
    // The end of the log stands in the note, which now gets a new one.
    await write({ gens: [end.length ? { ...last, segs: [...last.segs, ...await segments(end)] } : last, { base: null, parts: 0, salt: null, segs: [] }], tail: '', tailBytes: 0 })
    return true
  })
  if (!folded) return
  const base = `db/${randomUUID()}`, parts = await putFile(base, DB_FILE)
  await inTurn(async () => {
    const [was, is] = now.gens, old = now.drop
    // An update came in between, or this copy has stopped. Two stretches of the log are just as good.
    if (!is || ended) return
    await write({ gens: [{ ...is, base, parts }], drop: idsOf(was) })
    stats.folds++
    void store.del(old).catch(() => {})
  })
}
let ended = false
const fail = (err: unknown) => { if (err instanceof Gone) { console.log('[keep] another copy is the CRM now'); out() } console.error('[keep]', err) }

let line: Promise<unknown> = Promise.resolve()
/** One after the other. */
function inTurn<T>(job: () => Promise<T>): Promise<T> { const mine = line.then(job); line = mine.catch(() => {}); return mine }
let waiting: Promise<void> | null = null
const fresh = () => (fs.existsSync(DB_FILE) && !(goesOn() && sizeOf(LOG) === sure)) || unsettled || folderAt() !== filesAt
let wantAll = false
/** Resolves once everything that was written up to now is saved. Whoever comes while one is on its way shares the next one. */
export function saved(all = true): Promise<void> {
  if (!fresh()) return line.then(() => {})
  wantAll ||= all
  return (waiting ??= (async () => {
    await line
    waiting = null
    const every = wantAll
    wantAll = false
    try { await inTurn(() => ship(every)) } catch (err) { fail(err); throw err }
  })())
}
/** What nobody waits for goes up as well, a little later. */
export function inBackground() {
  let last = 0
  return setInterval(() => { if (fresh() && Date.now() - last > pace.background) { last = Date.now(); void saved(false).catch(() => {}) } }, 500)
}

// ---- Beginning and ending ----

const CACHE = path.join(DATA_DIR, 'pieces')
async function piece(id: string): Promise<Buffer> {
  const local = path.join(CACHE, id.replaceAll('/', '-'))
  if (fs.existsSync(local)) return big(fs.readFileSync(local))
  const got = await store.get(store.PIECES, id)
  // Going on without it would be another database.
  if (!got) throw new Error(`A piece of the database is missing in Supabase: ${id}`)
  fs.writeFileSync(`${local}.part`, got)
  fs.renameSync(`${local}.part`, local)
  return big(got)
}
/** Puts the database back together as it was when the last change was saved. */
async function rebuild(of: Note, to: string) {
  fs.mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  for (const end of ['', '-wal', '-shm']) fs.rmSync(to + end, { force: true })
  const ids = of.gens.flatMap(idsOf)
  await each(ids, 6, async id => { await piece(id) })
  for (const [i, g] of of.gens.entries()) {
    if (g.base) for (let p = 0; p < g.parts; p++) fs.writeFileSync(to, await piece(`${g.base}.${p}`), { flag: p ? 'a' : 'w', mode: 0o600 })
    // It stopped while the newer file was still going up, so what it is made of is folded here.
    else { const db = new Plain(to); db.pragma('wal_checkpoint(TRUNCATE)'); db.close() }
    const log = fs.openSync(`${to}-wal`, 'w', 0o600)
    try {
      for (const s of g.segs) { const b = await piece(s.id); if (b.length !== s.bytes) throw new Error(`A piece of the database is damaged: ${s.id}`); fs.writeSync(log, b) }
      if (i === of.gens.length - 1 && of.tail) fs.writeSync(log, await big(Buffer.from(of.tail, 'base64')))
    } finally { fs.closeSync(log) }
    if (!sizeOf(`${to}-wal`)) fs.rmSync(`${to}-wal`)
  }
}
/** Every file the database names. From the copy that is still working when there is one, because that costs nothing. */
async function bringFiles(db: string, from: ((name: string) => Promise<Buffer | null>) | null) {
  const d = new Plain(db, { readonly: true })
  let names: string[] = []
  try { names = (d.prepare('select distinct path from files').pluck().all() as string[]).map(p => path.basename(p)) } catch { /* nothing in it yet */ } finally { d.close() }
  await each(names.filter(name => !fs.existsSync(path.join(FILES_DIR, name))), 12, async name => {
    const got = await from?.(name).catch(() => null) ?? await getFile(name), to = path.join(FILES_DIR, name)
    if (!got) return void console.log('[keep] a file is not in Supabase:', name)
    fs.writeFileSync(`${to}.part`, got, { mode: 0o600 })
    fs.renameSync(`${to}.part`, to)
  })
}
export type Me = { box: string; url: string; version: string; memory: number; fromHome: string }
/** What a new copy needs from the one that works right now. `leave`: resolves once it has stopped, or once it is sure that it does not answer any more. */
export type Before = { leave: (url: string) => Promise<void>; file: (url: string) => Promise<(name: string) => Promise<Buffer | null>> }
/** Becomes the CRM: brings everything here while the one before still works, asks it to stop, and takes over. From then on that one can save nothing. */
export async function begin(me: Me, before: Before) {
  const mine = randomUUID(), nth = (box: string) => Number(box.split('-')[1]), WARM = path.join(DATA_DIR, 'warm.db')
  for (;;) {
    const there = await store.read()
    n = there?.n ?? 0
    now = there ? JSON.parse(there.value!) as Note : NONE
    if (!there) await store.makePlace()
    // Two were started at once, and the other one was quicker.
    if ((!now.free && nth(now.box) > nth(me.box)) || (now.home && String(now.epoch) !== me.fromHome)) throw new Gone()
    if (!now.free && now.url !== me.url) {
      if (now.gens.length) { await rebuild(now, WARM); await bringFiles(WARM, await before.file(now.url)) }
      await before.leave(now.url)
      const last = await store.read()
      if (last && last.n !== n) { n = last.n; now = JSON.parse(last.value!) as Note }
    }
    try { await write({ epoch: now.epoch + 1, by: mine, box: me.box, url: me.url, version: me.version, memory: me.memory, since: Date.now(), free: false, home: false }); break } catch (err) { if (!(err instanceof Gone)) throw err }
  }
  // Nobody else writes from here on.
  if (now.gens.length) {
    await rebuild(now, DB_FILE)
    await bringFiles(DB_FILE, null)
  }
  for (const end of ['', '-wal', '-shm']) fs.rmSync(WARM + end, { force: true })
  fs.rmSync(CACHE, { recursive: true, force: true })
  if (now.gens.length) {
    const { DATA, versionOf } = await import('../../server/db/update.ts')
    if (versionOf(hold()) !== DATA) letGo()
  }
  file = markOfFile()
  taken = sure = sizeOf(LOG)
  tail = now.tail ? await big(Buffer.from(now.tail, 'base64')) : Buffer.alloc(0)
  for (const { name, mark } of newFiles(true)) seen.set(name, mark)
  await sweep()
  console.log(`[keep] this is the CRM now, number ${now.epoch}, ${sizeOf(DB_FILE) + taken} bytes`)
}
/** The last word: all of it is saved, and whoever comes next need not wait. */
export async function end() {
  ended = true
  await saved()
  await inTurn(() => write({ free: true }))
}
/** Pieces of a program that was cut off before it could name them, and large files nobody uses any more, after the same 30 days as the others (server/sync/files.ts). */
async function sweep() {
  if (!now.gens.length) return
  const used = new Set([...now.gens.flatMap(idsOf), ...now.drop]), lost: string[] = []
  for (const folder of ['db', 'log']) for (const { name } of await store.list(folder)) if (!used.has(`${folder}/${name}`)) lost.push(`${folder}/${name}`)
  for (const { name, created_at } of await store.list('files')) if (!fs.existsSync(path.join(FILES_DIR, name.replace(/\.\d+$/, ''))) && Date.now() - Date.parse(created_at) > 30 * 86_400_000) lost.push(`files/${name}`)
  if (lost.length) await store.del(lost)
}

// ---- Backups ----

/** The daily copies, and those from before an update. They are made on this disk, which does not last. Named by their day, or the oldest would look like the newest. */
export async function keepBackups() {
  const have = new Map<string, number>()
  for (const o of await store.list('backups')) { const [, name] = /^(.+)\.\d+$/.exec(o.name)!; have.set(name, (have.get(name) ?? 0) + 1) }
  for (const [name, parts] of have) {
    const [, at, rel] = /^(\d+)~(.+)$/.exec(name)!, to = path.join(BACKUP_DIR, rel.replace('!', '/'))
    if (fs.existsSync(to)) continue
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
    for (let p = 0; p < parts; p++) fs.writeFileSync(`${to}.part`, await big((await store.get(store.PIECES, `backups/${name}.${p}`))!), { flag: p ? 'a' : 'w', mode: 0o600 })
    fs.renameSync(`${to}.part`, to)
    fs.utimesSync(to, Number(at) / 1000, Number(at) / 1000)
  }
  let busy = false
  const look = async () => {
    if (busy) return
    busy = true
    try {
      const here = new Set<string>()
      for (const rel of fs.readdirSync(BACKUP_DIR, { recursive: true }) as string[]) {
        const from = path.join(BACKUP_DIR, rel), s = fs.statSync(from), name = `${Math.round(s.mtimeMs)}~${rel.replace(/[\\/]/, '!')}`
        if (!rel.endsWith('.db') || Date.now() - s.mtimeMs < 5_000) continue
        here.add(name)
        if (!have.has(name)) have.set(name, await putFile(`backups/${name}`, from))
      }
      for (const [name, parts] of have) if (!here.has(name) && !fs.existsSync(path.join(BACKUP_DIR, name.replace(/^\d+~/, '').replace('!', '/')))) { await store.del(Array.from({ length: parts }, (_, p) => `backups/${name}.${p}`)); have.delete(name) }
    } finally { busy = false }
  }
  return setInterval(() => void look().catch(err => console.error('[backups]', err)), 60_000)
}
