import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import type { PageNews } from '../../shared/accounts.ts'
import { SIZES, whenFree, type HomePhase, type HostKey, type HostNote, type HostView, type OnlineState } from '../../shared/host.ts'
import { COMPANIES, COMPANY } from '../../shared/models.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { baseOf } from '../../shared/workspaces.ts'
import { onlyAtHome } from '../ai/companies.ts'
import { db, mailboxes, sqlite } from '../db/index.ts'
import { bringUpToDate, DATA, noRoom, versionOf } from '../db/update.ts'
import { teamAddress } from '../lib/address.ts'
import { backupNow, startAnew } from '../lib/backup.ts'
import { changed } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { ask as askInside, keeper } from '../lib/inside.ts'
import { DATA_DIR, DB_FILE } from '../lib/paths.ts'
import { masterKey, seal, unseal } from '../lib/seal.ts'
import { holdIn } from '../lib/hold.ts'
import { getAccount } from '../lib/settings.ts'
import { googleApp } from '../providers/google-auth.ts'
import { noteReturn } from '../services/audit.ts'
import { hasCode, hasPassword } from '../services/logins.ts'
import { firstPerson } from '../services/members.ts'
import { standStill } from '../start.ts'
import { theHolder, workState } from '../sync/duty.ts'
import { bringAlong } from '../sync/engine.ts'
import { link, RENEW, SECRET, type Lent, type Link } from '../sync/state.ts'
import { hostOf, hosts } from './index.ts'
import { WHICH } from './key.ts'
import * as memory from './memory.ts'
import { VERSION, type Begin, type End } from './online.ts'
import { aboutOf, differs, markOf, readPart, setKeys, START, STAYS_HERE, sumOf, writePart, type About, type Cursor } from './pack.ts'
import { useCopy } from './copy.ts'
import * as shelf from './shelf.ts'
import { NOT_CLEARED, type Made, type Size } from './types.ts'
import { accountOf, needsStore } from './accounts.ts'
import { emptyAt, tryOut } from './update.ts'
import { ending, home, NEXT_FILES, placeOf, saveHome, sayProblem, sweepGone, wake, type Home, type Pack } from './work.ts'

/**
 * The move: this computer's side of it. One step after the other, each written down (work.ts) before it changes who does the work, and each can be done again.
 * So whatever stops it, a crash, no internet or a full disk, it goes on from there, and the two sides never both do the work.
 *
 * There:  making -> copying (this one stops) -> opening (this one has given up) -> away
 * Back:   fetching (the online copy stops) -> it gives up -> landing -> here
 */

// ---- What is known about the online copy ----

type Secret = { token: string; hostKey: string; name: string; more: Record<string, string>; parts: Record<string, string> }
const secret = (): Secret => { try { return JSON.parse(unseal(home().secret!)) as Secret } catch { throw new AppError(keyLost(), { status: 409, code: 'key_lost' }) } }
/** The file that opens what is saved here about the online copy is gone, or belongs to other data. */
const isLost = () => { try { return !!home().secret && !secret() } catch { return true } }
const keyLost = () => `The hidden .key file next to the data on this computer is missing, so this computer cannot reach your online CRM any more. Your CRM goes on online. Put the file back and start Homou again. Or open your CRM online, choose Download a copy under Data and backup in Settings > Connections, delete it at ${nameOf()}, and choose "The online copy is gone" here with that file.`
const keepSecret = (patch: Partial<Secret>) => saveHome({ secret: seal(JSON.stringify({ ...(home().secret ? secret() : {}), ...patch })) })
const rest = () => Object.keys(home().others), all = () => ['', ...rest()]
const partOf = (id: string) => (id ? home().others[id] : home()), packOf = (id: string) => partOf(id).pack!
const saveParts = (parts: Record<string, Pick<Home, 'pack'>>) => { const { '': first, ...others } = parts; saveHome({ ...first, others: { ...home().others, ...others } }) }
const savePart = (id: string, part: Partial<Pick<Home, 'pack' | 'along'>>) => saveHome(id ? { others: { ...home().others, [id]: { ...home().others[id], ...part } } } : part)
const noPacks = (): Pick<Home, 'pack' | 'others'> => ({ pack: null, others: Object.fromEntries(Object.entries(home().others).map(([id, o]) => [id, { ...o, pack: null }])) })
const made = (): Made => { const { token, more, parts } = secret(); return { token, more, parts, account: home().account, address: home().address ?? '' } }

/** `patience`: how long one question is asked again before it stands still and says so. Tests make all of it shorter. */
export const pace = { patience: 5 * 60_000, first: 500, most: 15_000, answer: 90_000, up: 5 * 60_000, /** After that it goes on by itself. */ again: 60_000, /** How often the company is asked why the copy does not answer. */ why: 60_000, beat: 60_000 }
/** What the online copy said no with. `code` is its phase, or what is wrong. */
class Refused extends Error { code: string; constructor(message: string, code: string) { super(message); this.code = code } }
class Unreachable extends Error { /** What stands in its place says why, in words for people. */ said?: string; id?: string; constructor(message: string, said?: string, id?: string) { super(message); this.said = said; this.id = id } }
/** The owner does not want it any more. */
class Halted extends Error {}
let halt = false

/** Asks the online copy, and again while it does not answer. Everything it is asked may be asked twice. */
async function ask(what: string, { id, json, body, headers, patience = pace.patience }: { id?: string; json?: unknown; body?: Uint8Array; headers?: Record<string, string>; patience?: number } = {}): Promise<Response> {
  const [method, to] = what.split(' '), from = Date.now(), { hostKey } = secret()
  let why = '', words: string | undefined
  for (let wait = pace.first; ; wait = Math.min(pace.most, wait * 2)) {
    if (halt) throw new Halted()
    try {
      const res = await fetch(`${home().address}/api/host/${to}`, {
        method, headers: { authorization: `Bearer ${hostKey}`, 'x-crm': '1', 'content-type': json === undefined ? 'application/octet-stream' : 'application/json', ...(id && { [WHICH]: id }), ...headers },
        body: json === undefined ? body as Uint8Array<ArrayBuffer> | undefined : JSON.stringify(json), redirect: 'manual', signal: AbortSignal.timeout(Math.min(pace.answer, Math.max(10_000, patience))),
      })
      if (res.ok) return res
      const said = await res.json().catch(() => null) as { error?: string; code?: string } | null
      // Only what the copy itself says counts. A page of the company in front of it means that it is not up.
      if (said?.code && res.status !== 503 && said.code !== 'internal') throw new Refused(said.error ?? 'It said no', said.code)
      why = `it answers with ${res.status}`
      words = said?.code && said.code !== 'internal' ? said.error?.replace('at midnight UTC', whenFree()) : undefined
    } catch (err) {
      if (err instanceof Refused) throw err
      words = undefined
      why = (err as Error).name === 'TimeoutError' ? 'it does not answer' : (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).message
    }
    if (Date.now() - from + wait > patience) throw new Unreachable(why, words, id)
    await sleep(wait)
  }
}
export async function askPages(what: string, signal: AbortSignal, { id, json }: { id?: string; json?: object } = {}): Promise<Partial<PageNews>> {
  const [method, to] = what.split(' ')
  const res = await fetch(`${home().address}/api/host/${to}`, {
    method, headers: { authorization: `Bearer ${secret().hostKey}`, 'x-crm': '1', 'content-type': 'application/json', ...(id && { [WHICH]: id }) }, body: json && JSON.stringify(json), redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  }).catch(() => null)
  if (!res?.ok) throw new AppError('Your online CRM does not answer right now', { status: 503, code: 'away' })
  const said = await res.json() as Partial<PageNews>
  if (home().phase === 'away') learn({ workspaces: said.others })
  return said
}
const stateThere = async (patience?: number, id?: string) => await (await ask('GET state', { id, patience })).json() as OnlineState
function learn({ workspaces: ids, gone }: Pick<OnlineState, 'workspaces' | 'gone'>) {
  if (gone && gone.join() !== home().gone?.join()) saveHome({ gone })
  if (ids && ids.join() !== rest().join()) saveHome({ others: Object.fromEntries(ids.map(id => [id, home().others[id] ?? { pack: null }])) })
}
/** Waits for the copy to be somewhere. The new program takes a moment to be there after it went up. */
async function until(right: (s: OnlineState) => boolean, patience: number, id?: string): Promise<OnlineState> {
  let last: OnlineState | null = null, why: unknown
  for (const from = Date.now(); Date.now() - from < patience; await sleep(pace.first)) {
    try { last = await stateThere(pace.first, id); if (right(last)) return last } catch (err) { if (err instanceof Halted) throw err; why = err }
  }
  if (last?.note) throw new Refused(last.note, 'stuck')
  throw last ? new Unreachable('it still does something else', undefined, id) : why
}
const upToDate = async (ids = all()) => { for (const id of ids) await until(s => s.version === VERSION && s.phase !== 'stuck', pace.up, id) }
const stands = (s: OnlineState) => ['paused', 'given', 'stuck'].includes(s.phase)
/** Somebody changed its key at the company. It gets the one of this computer once more, and then it is asked again. */
async function withKey<T>(job: () => Promise<T>): Promise<T> {
  try { return await job() } catch (err) {
    if (!(err instanceof Refused) || err.code !== 'locked') throw err
    say('Giving it the key of this computer once more')
    await put(true)
    await until(() => true, pace.up)
    return job()
  }
}

// ---- One step after the other ----

let running: Promise<void> | null = null, lines: string[] = []
const again = new Set<string>()
const oncePer = (id: string, what: string) => !again.has(`${id} ${what}`) && !!again.add(`${id} ${what}`)
const say = (line: string) => { if (lines.at(-1) !== line) { lines.push(line); changed('host') } }
const nameOf = () => hostOf(home().host!).card.name
/** What the company says about it when the copy itself does not answer, such as that it paused the project. */
const companySays = async () => (await Promise.resolve().then(() => hostOf(home().host!).status(made())).catch(() => null))?.note ?? null
/** In words for the owner. */
async function reason(err: unknown): Promise<string> {
  const what = err instanceof Error ? err.message : String(err)
  if (err instanceof Unreachable) return await companySays() ?? (err.id ? `One of your workspaces at ${nameOf()} does not answer right now.${err.said ? ` ${err.said}` : ''}` : err.said ? `Your place at ${nameOf()} says: ${err.said}` : `Your place at ${nameOf()} does not answer. Check your internet connection.`)
  if (err instanceof Refused && err.code === 'stuck') return `Your CRM at ${nameOf()} could not start. Nothing in it is lost. Try again. If it says so once more, the details are in the server log.`
  if (err instanceof Refused) return err.code === 'locked' ? `Your place at ${nameOf()} does not know this computer, because its key was changed there. Bring your CRM back or try again, then it gets the right one.` : `Your place at ${nameOf()} says: ${what}`
  if (err instanceof AppError) return what
  return noRoom(err) ? 'The disk of this computer is full. Make some room, then try again.' : 'Something in this app did not work, so it stopped here. Nothing is lost. Try again. If it says so once more, the details are in the server log.'
}
const STEPS: Partial<Record<HomePhase, () => Promise<void>>> = { making: make, copying: copy, opening: openThere, updating: update, fetching: fetchBack }
let later: NodeJS.Timeout | undefined
/** Goes on until it is done or stands still. Whoever calls it does not wait. */
function run() {
  clearTimeout(later)
  running ??= (async () => {
    sayProblem(null)
    changed('host')
    const beat = setInterval(() => { if (rest().length && ['updating', 'fetching'].includes(home().phase)) void stateThere(pace.first).then(() => Promise.all(rest().map(id => stateThere(pace.first, id)))).catch(() => {}) }, pace.beat)
    try {
      for (let step; (step = STEPS[home().phase]);) await withKey(step)
      if (home().phase === 'landing') startAnew()
    } catch (err) {
      if (err instanceof Halted) return
      console.error('[online]', err)
      // A line that is down and a disk that is full get better without anybody touching the CRM.
      const passes = err instanceof Unreachable || noRoom(err), { phase } = home()
      sayProblem(`${await reason(err)}${passes ? ` This computer tries again by itself every minute.${phase === 'updating' ? ' If that takes longer than ten minutes, your CRM goes on online with what it has.' : ''}` : ''}`)
      if (passes) later = setTimeout(() => { if (home().phase === phase && home().problem) run() }, pace.again).unref()
    } finally { clearInterval(beat) }
  })().finally(() => { running = null; changed('host') })
}
/** Nothing else begins while this is done. */
function alone<T>(job: () => Promise<T>): Promise<T> {
  busyNow()
  const mine = job()
  running = mine.then(() => {}, () => {}).finally(() => { running = null; changed('host') })
  return running.then(() => mine)
}
/** At the start: a step that was cut off goes on by itself, and the online copy gets the version of this app. */
export function goOn() {
  const { phase } = home()
  if (STEPS[phase]) return run()
  if (phase === 'here') void restThere()
  if (phase !== 'away') return
  void along().then(() => stateThere(pace.first)).then(s => { saveHome({ version: s.version }); learn(s); if (older(s.version, VERSION) && home().phase === 'away') { saveHome({ phase: 'updating' }); run() } }, err => {
    // A computer that was just switched on may not have a line yet. The page says anything else.
    if (err instanceof Unreachable) later = setTimeout(goOn, pace.again).unref()
  })
}
const older = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) < 0

const place = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '')
async function put(anew = false, workspaces?: number) {
  const { token, hostKey, name, more, parts } = secret(), host = hostOf(home().host!), { phase, memory: size } = home()
  const done = await host.put({ token, account: home().account, name, hostKey, masterKey: masterKey(), version: VERSION, more, parts, anew, workspaces, ...(phase === 'making' && size && { memory: size.gb }) }, say, parts => keepSecret({ parts }))
  keepSecret({ parts: done.parts })
  saveHome({ address: done.address.replace(/\/+$/, ''), plan: done.parts.plan, ...(host.memory && { memory: { gb: size?.gb ?? SIZES[0].gb, region: done.parts.region } }) })
}
async function make() {
  say(`Making your place at ${nameOf()}`)
  await put(false, keeper.ids().length + 1)
  say('Waiting until it answers')
  const ids = keeper.ids()
  await upToDate(['', ...ids])
  saveHome({ others: Object.fromEntries(ids.map(id => [id, { pack: null }])) })
  const { '': first, ...others } = await beginAll(ids)
  // From here on this computer does nothing by itself, also after a crash.
  ending(true)
  saveHome({ phase: 'copying', since: Date.now(), ...first, others })
  changed('moved')
}
const newPack = (more: Partial<Pack> = {}): Pack => ({ id: randomUUID(), parts: 0, next: START, done: 0, total: 0, ...more })
async function beginCopy(id: string, workspaces = rest()): Promise<{ pack: Pack }> {
  const pack = newPack()
  await ask('POST take', { id, headers: { 'x-part': 'begin' }, json: { id: pack.id, data: DATA, mark: markOf(Buffer.from(masterKey(), 'base64')), address: home().address!, from: '', ...(!id && workspaces.length && { workspaces }) } satisfies Begin })
  return { pack }
}
async function beginAll(ids: string[]) {
  const parts: Record<string, { pack: Pack }> = {}
  for (const id of ['', ...ids]) parts[id] = await beginCopy(id, ids)
  return parts
}

/** What a copy weighs, to say how far it is. */
const weigh = (rows: number, bytes: number) => rows * 300 + bytes
const weightOf = (a: About) => weigh(Object.values(a.tables).reduce((sum, n) => sum + n, 0), a.bytes)
/** The database as it is on the disk, without what the CRM leaves out of every question. */
const plain = (file = DB_FILE) => new Database(file, { readonly: true })
function staysHere(file: string) {
  if (!fs.existsSync(file)) return []
  const db = plain(file)
  try { return db.prepare(`select key, value, secret, updated_at from settings where ${STAYS_HERE}`).all() } finally { db.close() }
}
const nth = (id: string) => (rest().length ? ` (${all().indexOf(id) + 1} of ${all().length})` : '')

async function copy() {
  // What is going out gets there first, and what follows from it is written down.
  if (duty.closing) { say('Finishing what is going out right now'); await Promise.all([standStill(), keeper.rest()]); ending(false) }
  for (const id of rest()) bringUpToDate(placeOf(id).db)
  const from = all().map(id => ({ id, db: plain(placeOf(id).db) }))
  try {
    saveParts(Object.fromEntries(from.map(({ id, db }) => [id, { pack: { ...packOf(id), total: weightOf(aboutOf(db, placeOf(id).files)) } }])))
    // This app got its next version in between, which may keep the data in another form. The half of a copy goes, and both sides begin anew with the same program.
    if ((await stateThere()).version !== VERSION) {
      for (const id of all()) await ask('POST take', { id, headers: { 'x-part': 'cancel', 'x-pack': packOf(id).id }, json: {} })
      await put()
      await upToDate()
      return saveParts(await beginAll(rest()))
    }
    for (const { id, db } of from) await copyOne(id, db).catch(async err => {
      if (!(err instanceof Refused) || !['order', 'differs', 'taking', 'ready', 'empty'].includes(err.code) || !oncePer(id, 'copy')) throw err
      console.error('[online] once more from the beginning:', err.message)
      savePart(id, await beginCopy(id))
      await copyOne(id, db)
    })
  } finally { for (const { db } of from) db.close() }
  // This computer has given up before the other one hears that it may begin.
  saveHome({ phase: 'opening' })
}
async function copyOne(id: string, db: Database.Database) {
  const dir = placeOf(id).files, about = aboutOf(db, dir), pack = packOf(id).id
  say(`Copying everything${nth(id)}`)
  const there = await stateThere(undefined, id)
  // It may have lost the beginning, such as when it was made anew.
  if (there.pack?.id !== pack || !['taking', 'ready'].includes(there.phase)) throw new Refused('It has another copy', 'order')
  for (let p = { ...packOf(id), total: weightOf(about) }; p.next;) {
    const part = readPart(db, p.next, dir)
    await ask('POST take', { id, body: part.body, headers: { 'x-pack': pack, 'x-part': String(p.parts + 1), 'x-sum': sumOf(part.body) } })
    p = { ...p, parts: p.parts + 1, next: part.next, done: p.done + weigh(part.rows, part.bytes) }
    savePart(id, { pack: p })
    changed('host')
  }
  say(`Counting on both sides${nth(id)}`)
  const mine = aboutOf(db, dir), theirs = (await (await ask('POST take', { id, headers: { 'x-pack': pack, 'x-part': 'end' }, json: { id: pack, parts: packOf(id).parts, about: mine } satisfies End })).json() as { about: About }).about
  const other = differs(mine, theirs)
  if (other) throw new Refused(`Not everything arrived. ${other}`, 'differs')
}
async function openThere() {
  say('Opening it')
  const { version } = await (await ask('POST open', { json: { id: home().pack!.id } })).json() as OnlineState
  const shut = (await Promise.allSettled(rest().map(id => ask('POST open', { id, json: { id: packOf(id).id } })))).find(r => r.status === 'rejected')
  if (shut) throw shut.reason
  // This app may have got its next version since the program went up.
  saveHome({ phase: older(version, VERSION) ? 'updating' : 'away', since: Date.now(), ...noPacks(), version })
  say('Your CRM runs online')
}
async function askRest() {
  if (rest().length) say('Asking all workspaces whether they are there')
  const all = await Promise.allSettled(rest().map(id => stateThere(pace.again, id)))
  return { states: all.flatMap(r => (r.status === 'fulfilled' ? [r.value] : [])), shut: all.find(r => r.status === 'rejected') }
}
async function openRest(patience = pace.first, right?: (s: OnlineState) => boolean) {
  for (const r of await Promise.allSettled(rest().map(async id => { if (right) await until(right, patience, id); await ask('POST open', { id, json: {}, patience }) }))) if (r.status === 'rejected') console.error('[online]', r.reason)
}

/** The same way as out, the other way round. The database here stays untouched until everything has arrived and the online copy has given up. */
async function fetchBack() {
  try {
    if (!all().every(id => partOf(id).pack?.whole)) {
      const now = await stateThere()
      learn(now)
      const { states, shut } = await askRest()
      if (shut && now.phase !== 'working') throw shut.reason
      if (shut) { saveHome({ phase: 'away', ...noPacks() }); throw new AppError(`Your CRM stays online for now, with all its workspaces. ${await reason(shut.reason)} Bring it back once all of them answer.`) }
      if ([now, ...states].some(s => (s.data ?? 0) > DATA)) { saveHome({ phase: 'away', ...noPacks() }); throw new AppError('Your online CRM has a newer version than this app. Update this app first, then bring it back.') }
      // It had stopped for this already, and somebody let it go on since. This computer does not take it away a second time without being asked.
      if (home().pack!.since && now.phase === 'working') throw new Refused('It went on in the meantime', 'went_on')
      say('Stopping it there')
      learn(await stopOne(''))
      for (const id of rest()) await stopOne(id)
      const abouts = new Map<string, About>()
      for (const id of all()) abouts.set(id, await (await ask('GET pack', { id })).json() as About)
      saveParts(Object.fromEntries([...abouts].map(([id, about]) => [id, { pack: { ...packOf(id), total: weightOf(about) } }])))
      needsRoom([...abouts.values()].reduce((sum, about) => sum + weightOf(about), 0))
      for (const id of all().filter(id => !packOf(id).whole)) {
        say(`Copying everything to this computer${nth(id)}`)
        const { id: pack, since } = packOf(id)
        await fetchAll(id, pack, since!).catch(err => { if (!(err instanceof Refused) || err.code !== 'differs' || !oncePer(id, 'fetch')) throw err; console.error('[online] once more from the beginning:', err.message); return fetchAll(id, pack, since!) })
        savePart(id, { pack: { ...packOf(id), whole: true } })
      }
    }
    say('Counted, all of it is here')
    // How it was here before the move stays one of the backups.
    await backupNow()
    for (const at of rest().map(placeOf)) if (fs.existsSync(at.db)) await backupNow(at)
    // The last moment in which it could go on there. After this it never starts by itself again.
    await giveOne('')
  } catch (err) {
    if (!(err instanceof Refused) || !['went_on', 'working', 'pausing'].includes(err.code)) throw err
    await openRest()
    saveHome({ phase: 'away', ...noPacks() })
    throw new AppError('Somebody let your CRM go on online while it was being copied, so it stays there. Bring it back once more when nobody needs it for a few minutes.')
  }
  for (const id of rest()) await giveOne(id)
  saveHome({ phase: 'landing', lands: all(), ...noPacks() })
  say('Starting it here')
}
async function stopOne(id: string) {
  await ask('POST pause', { id, json: {} })
  const there = await until(stands, pace.up, id), pack = partOf(id).pack ?? newPack({ by: home().pack!.by })
  if (there.phase === 'given' && there.pack?.id !== pack.id) throw new Refused('It has given everything to another computer', 'given')
  savePart(id, { pack: { ...pack, since: there.since, whole: pack.whole && pack.since === there.since } })
  return there
}
const giveOne = (id: string) => ask('POST pause', { id, json: { give: packOf(id).id, since: packOf(id).since } })
function needsRoom(total: number) {
  const free = (() => { try { const disk = fs.statfsSync(DATA_DIR); return disk.bavail * disk.bsize } catch { return Infinity } })()
  if (free < total * 3 + 100_000_000) throw new AppError(`There is not enough room on this disk. It needs about ${Math.ceil((total * 3 + 100_000_000) / 1e9 * 10) / 10} GB. Make some room, then try again. Your CRM goes on online if you stop here.`)
}
type Kept = { id: string; /** When it stopped there. If it went on since, what is here is worth nothing. */ since: number; next: Cursor | null; parts: number; done: number; sums: Record<string, string> }
async function fetchAll(ws: string, id: string, since: number, file = placeOf(ws).nextDb, withFiles = true): Promise<About> {
  const about = await (await ask('GET pack', { id: ws })).json() as About, total = weightOf(about), at = placeOf(ws), files = withFiles ? at.nextFiles : NEXT_FILES
  if (withFiles && ws) { fs.mkdirSync(at.dir, { recursive: true, mode: 0o700 }); if (!fs.existsSync(at.db)) fs.writeFileSync(at.half, '') } else if (!withFiles) needsRoom(total)
  let db: Database.Database | null = null, p: Kept = { id, since, next: START, parts: 0, done: 0, sums: {} }
  if (fs.existsSync(file)) {
    // How far it got is written down in there, in the same step as the rows.
    db = new Database(file)
    const kept = db.prepare(`select 1 from sqlite_master where name = 'host_state'`).get() ? db.prepare(`select value from host_state where key = 'pack'`).get() as { value: string } | undefined : undefined
    const was = kept ? JSON.parse(kept.value) as Kept : null
    if (was?.id === id && was.since === since && versionOf(db) === about.data) p = was; else { db.close(); db = null }
  }
  if (!db) {
    fs.rmSync(files, { recursive: true, force: true })
    db = emptyAt(file, about.data)
    db.exec('create table host_state (key text primary key, value text not null)')
  }
  fs.mkdirSync(files, { recursive: true, mode: 0o700 })
  const note = (next: Kept) => db!.prepare(`insert into host_state (key, value) values ('pack', ?) on conflict (key) do update set value = excluded.value`).run(JSON.stringify(next))
  try {
    while (p.next && (withFiles || 't' in p.next)) {
      const res = await ask(`GET pack?at=${encodeURIComponent(JSON.stringify(p.next))}`, { id: ws }), body = Buffer.from(await res.arrayBuffer()), says = res.headers.get('x-next')!
      if (sumOf(body) !== res.headers.get('x-sum')) continue
      const next = says === 'end' ? null : JSON.parse(says) as Cursor, sums = { ...p.sums }
      let now = p
      writePart(db, body, sums, (rows, bytes) => { now = { ...p, next, parts: p.parts + 1, done: p.done + weigh(rows, bytes), sums }; note(now) }, files)
      p = now
      if (withFiles) { savePart(ws, { pack: { ...packOf(ws), id, since, parts: p.parts, next: p.next, done: p.done, total } }); changed('host') }
    }
    setKeys(db, about.keys)
    if (!withFiles) return about
    const mine = aboutOf(db, files), theirs = await (await ask('GET pack', { id: ws })).json() as About, other = differs(mine, theirs)
    if (other) { note({ ...p, id: '' }); throw new Refused(`Not everything arrived. ${other}`, 'differs') }
    db.transaction(() => {
      // Only online it had that address, and whoever signed in did so there.
      if (home().before) db!.prepare(`update settings set value = ? where key = 'team_address'`).run(JSON.stringify(home().before + baseOf(ws))); else db!.exec(`delete from settings where key = 'team_address'`)
      for (const t of ['sessions', 'sign_in_steps']) db!.exec(`delete from ${t}`)
      for (const own of staysHere(at.db)) db!.prepare('insert or replace into settings (key, value, secret, updated_at) values (@key, @value, @secret, @updated_at)').run(own)
      db!.exec('drop table host_state')
      noteReturn(db!, packOf(ws).by ?? null)
    })()
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new AppError('What arrived is damaged. Try again.')
    db.pragma('wal_checkpoint(TRUNCATE)')
    return about
  } finally { db.close() }
}

/** The online copy gets the version of this app. It stops for that, so nothing is cut off, and is tried on a copy here first when the update changes the data. */
async function update() {
  const now = await stateThere(), TRY = path.join(DATA_DIR, 'crm-try.db'), clear = () => { for (const end of ['', '-wal', '-shm']) fs.rmSync(TRY + end, { force: true }) }
  const goesOn = async (patience?: number) => { await ask('POST open', { json: {}, patience }); saveHome({ phase: 'away', version: (await stateThere(patience)).version }) }
  // When not even this gets through it stands still, which is worse than an update that did not work. So that is what is said, and tried again.
  const notNow = async (err: unknown) => { await goesOn(pace.first); await openRest(); throw new AppError(`The online copy could not be updated, so it goes on with the version it has. ${await reason(err)}`) }
  learn(now)
  const { states, shut } = await askRest()
  if ([now, ...states].some(s => s.version !== VERSION) || home().anew) {
    if (shut) await notNow(shut.reason)
    say('Stopping it for a moment')
    const stop = async (id: string) => { await ask('POST update', { id, json: {} }); return until(s => s.phase === 'paused' || s.phase === 'stuck', pace.up, id) }, there = new Map([['', await stop('')]])
    learn(there.get('')!)
    try {
      for (const id of rest()) there.set(id, await stop(id))
      for (const [id, { data, since }] of there) if (data !== null && data < DATA) {
        say(`Trying the update on a copy${nth(id)}`)
        clear()
        const was = await fetchAll(id, randomUUID(), since, TRY, false), db = new Database(TRY)
        try { savePart(id, { along: supabaseOf(db, id) }); tryOut(db, was) } finally { db.close() }
      }
      say('Bringing the new version up')
      await put()
    } catch (err) {
      for (const id of all()) savePart(id, { along: null })
      await notNow(err)
    } finally { clear(); fs.rmSync(NEXT_FILES, { recursive: true, force: true }) }
    const up = await until(s => s.version === VERSION, pace.up)
    if (up.phase === 'stuck') throw new Refused(up.note ?? 'It cannot start', 'stuck')
    saveHome({ anew: false })
  }
  if (all().some(id => partOf(id).along)) say('Bringing your Supabase to the new version')
  await along()
  say('Opening it again')
  await goesOn()
  await openRest(pace.again, s => s.version === VERSION)
  say('Your online CRM is up to date')
}
/** The Supabase an online copy is connected to, and what it takes to speak in its name. */
function supabaseOf(db: Database.Database, workspace: string): string | null {
  const link = db.prepare(`select value from sync_state where key = 'link'`).pluck().get() as string | undefined, row = db.prepare('select value from settings where key = ?').pluck()
  const secret = (name: string) => { const value = row.get(name) as string | undefined; return value ? JSON.parse(unseal(JSON.parse(value) as string)) as string : null }, key = secret(SECRET)
  return link && key ? seal(JSON.stringify({ link: JSON.parse(link) as Link, key, renew: secret(RENEW), ...(workspace && { workspace }) } satisfies Lent)) : null
}
/** The online copy goes on without it, so this is tried again whenever this computer looks after it. */
async function along() {
  for (const id of all()) {
    const { along } = partOf(id)
    if (along) await bringAlong(JSON.parse(unseal(along)) as Lent).then(() => savePart(id, { along: null }), err => console.error('[online] Supabase:', err))
  }
}

// ---- What the owner clicks ----

const busyNow = () => { if (running) throw new AppError('One moment, it is doing something already', { status: 409, code: 'busy' }) }
const must = (...phases: ReturnType<typeof home>['phase'][]) => { busyNow(); if (!phases.includes(home().phase)) throw new AppError('That is not possible right now. Load this page again.', { status: 409, code: 'phase' }) }

/** Everything to know and to do before the move. */
export function notes(key: HostKey | null): HostNote[] {
  const out: HostNote[] = [], l = link(), stays = COMPANIES.filter(onlyAtHome), local = stays.filter(c => c !== 'claude').map(c => COMPANY[c].name), atMailServer = db.select({ email: mailboxes.email, config: mailboxes.config }).from(mailboxes).where(eq(mailboxes.provider, 'smtp')).all(), named = (boxes: { email: string }[]) => new Intl.ListFormat('en').format(boxes.map(m => m.email))
  // Nobody does the work until that is decided, here or there.
  if (l?.apart) out.push({ key: 'apart', stop: true, text: 'This computer and your Supabase went apart, such as after going back to a backup. Choose there which data is right, then host your CRM.', link: '/settings/connections#supabase' })
  else if (l && workState() !== 'here') out.push({ key: 'elsewhere', stop: true, text: `${theHolder()?.name ?? 'Another computer'} does the work of this CRM right now. Choose "Run it on this computer" under Supabase first.`, link: '/settings/connections#supabase' })
  else if (l) out.push({ key: 'supabase', text: 'Your Supabase stays connected. The online copy goes on with it where this computer stops, and your other computers stay in step.' })
  if (stays.includes('claude')) out.push({ key: 'ai', text: 'Online, AI needs an API key. Signing in with Claude only works on this computer, so agents and automations that use it wait there until you add a key, which is paid by use.', link: '/settings/connections#claude' })
  if (local.length) out.push({ key: 'local_ai', text: `${new Intl.ListFormat('en').format(local)} only runs on this computer. Agents and automations that use it wait online until you choose another model for them.`, link: '/settings/connections#ai' })
  if (googleApp()?.secret) out.push({ key: 'google', text: 'Accounts at Google go on. Before you connect another one there, Google has to know the new address. Your CRM shows you how, right after the move.' })
  if (key === 'cloudflare' && atMailServer.length) out.push({ key: 'mail', text: `Cloudflare opens no connection to a mail server, so nothing goes out from ${named(atMailServer)} there and nothing comes in. Connect Google or Resend for that.`, link: '/settings/connections#email' })
  const onlyHere = atMailServer.filter(m => [m.config?.smtp, m.config?.imap].some(s => /^(localhost$|127\.|::1$)/i.test(s?.host ?? '')))
  if (key === 'vercel' && onlyHere.length) out.push({ key: 'mail', text: `Online, nothing goes out from ${named(onlyHere)} and nothing comes in. That email goes through a program on this computer, such as Proton Mail Bridge. Connect Google or Resend for that.`, link: '/settings/connections#email' })
  const lacks = key && hostOf(key).lacks?.()
  if (lacks) out.push({ key: 'lacks', stop: true, text: lacks })
  if (key) for (const t of tooLarge(key)) out.push({ key: 'large', stop: true, text: t })
  return out
}
function tooLarge(key: HostKey): string[] {
  const { limits, card } = hostOf(key), out: string[] = []
  if (!limits || !fs.existsSync(DB_FILE)) return out
  const db = plain()
  try {
    if (limits.file) { const big = (db.prepare('select name, path from files where size > ? group by path limit 4').all(limits.file) as { name: string; path: string }[]).filter(f => (shelf.size(f.path) ?? 0) > limits.file!); if (big.length) out.push(`${big.map(f => `"${f.name}"`).join(', ')} ${big.length > 1 ? 'are' : 'is'} too large for ${card.name}, which takes files up to ${Math.round(limits.file / 1e6)} MB. Delete ${big.length > 1 ? 'them' : 'it'} under Files, or choose the other company.`) }
    const row = limits.row && (db.prepare(`select count(*) n from messages where length(cast(coalesce(body, '') as blob)) + length(cast(coalesce(html, '') as blob)) > ?`).get(limits.row) as { n: number }).n
    if (row) out.push(`${row === 1 ? 'One email is' : `${row} emails are`} too large for ${card.name}. Choose the other company.`)
    if (limits.total) { const weight = fs.statSync(DB_FILE).size + aboutOf(db).bytes; if (weight > limits.total) out.push(`Your CRM is ${(weight / 1e9).toFixed(1)} GB, and ${card.name} takes ${(limits.total / 1e9).toFixed(0)} GB.`) }
  } finally { db.close() }
  return out
}
type Told = { name: string; notes: HostNote[] }
export const toldBy = (key: HostKey | null): Told => ({ name: getAccount().businessName, notes: notes(key) })
export async function allNotes(key: HostKey | null): Promise<HostNote[]> {
  const ids = keeper.ids(), out = notes(key)
  if (!ids.length) return out
  if (key === 'cloudflare') out.push({ key: 'several', text: `Your ${ids.length + 1} workspaces go together. That takes the plan "Workers Paid" at Cloudflare, for $5 a month. The free plan has room for one. This is checked before anything moves.` })
  const shut: Told = { name: '', notes: [{ key: 'shut', stop: true, text: 'One of your workspaces does not open, so nothing can move. Open it to see what is wrong with it.' }] }
  for (const { id, name, notes } of await Promise.all(ids.map(async id => ({ id, ...await askInside<Told>(id, 'notes', { host: key }).catch(() => shut) })))) for (const n of notes) {
    if (n.stop || n.key === 'mail' || !out.some(o => o.key === n.key)) out.push({ ...n, key: `${n.key}-${id}`, text: name ? `${name}: ${n.text}` : n.text, ...(n.link && { link: baseOf(id) + n.link }) })
  }
  return out
}
export const signIn = () => { const p = firstPerson(); return { email: p.email, password: hasPassword(FIRST_ID), code: hasCode(FIRST_ID) } }

export async function begin({ host, memory: gb = SIZES[0].gb }: { host: HostKey; memory?: number }): Promise<HostView> {
  must('here')
  const input = { host, more: {}, ...accountOf(host) }
  if (!input.token || !input.account) throw new AppError(`Connect ${hostOf(host).card.name} first`, { status: 409, code: 'not_connected', data: host === 'cloudflare' ? 'cloud' : 'vercel' })
  if (host === 'vercel') needsStore()
  const who = signIn(), stop = (await allNotes(input.host)).find(n => n.stop)
  must('here')
  if (keeper.busy()) throw new AppError('One moment, a workspace is being added', { status: 409, code: 'busy' })
  if (!who.email || !who.password || !who.code) throw new AppError('Set your email, a password and a code first. You sign in with them online.', { status: 409, code: 'sign_in' })
  if (stop) throw new AppError(stop.text, { status: 409, code: stop.key })
  const kept = home().secret && home().host === input.host && home().account === input.account ? secret() : null
  if (home().secret && !kept) throw new AppError(`An online copy from before is still at ${nameOf()}. Remove that one first.`, { status: 409, code: 'leftover' })
  again.clear()
  lines = []
  const business = place(getAccount().businessName)
  saveHome({ phase: 'making', /** It is still there from the last time, and has to be told where it leads. */ domain: kept && home().domain ? { ...home().domain!, works: false } : null, host: input.host, account: input.account, since: Date.now(), problem: null, rested: false, memory: hostOf(host).memory && { gb, region: null }, before: teamAddress(), secret: seal(JSON.stringify({ token: input.token.trim(), more: input.more, hostKey: kept?.hostKey ?? randomBytes(32).toString('base64url'), name: kept?.name ?? (business ? `${business}-crm` : 'my-crm'), parts: kept?.parts ?? {} } satisfies Secret)) })
  run()
  return view()
}
/** `token`: the one from before ran out or was replaced. */
export async function tryAgain(token?: string, plan = false): Promise<HostView> {
  must('making', 'copying', 'opening', 'updating', 'fetching', 'landing', 'away')
  secret()
  if (token) {
    const { accounts, problem } = await hostOf(home().host!).check(token.trim(), secret().more), { vercel, host, account } = home()
    if (problem || !accounts.some(a => a.id === account)) throw new AppError(problem ?? `This token is for another account at ${nameOf()}. Make one in the account your CRM runs in.`, { code: 'invalid' })
    must(home().phase)
    keepSecret({ token: token.trim() })
    if (host === 'vercel' && vercel) saveHome({ vercel: { ...vercel, token: seal(token.trim()) } })
  }
  again.clear()
  // It runs there. An update gives it the new version, and its key when it has another one. Anything else is only looked at once more.
  if (home().phase === 'away' && (plan || seen.locked || older(home().version ?? VERSION, VERSION))) saveHome({ phase: 'updating', anew: plan })
  if (home().phase === 'away') { sayProblem(null); domainAt = 0; lookThere() } else run()
  return view()
}
const callOff = (id: string) => ask('POST take', { id, headers: { 'x-part': 'cancel', 'x-pack': partOf(id).pack?.id ?? '' }, json: {}, patience: pace.first })
/** Everything stays on this computer. Only as long as the online copy cannot have started. */
export async function cancel(): Promise<HostView> {
  if (running) { halt = true; await running; halt = false }
  clearTimeout(later)
  must('making', 'copying', 'opening')
  const { phase, address } = home()
  // It may have heard that it can begin, and only it knows.
  if (phase === 'opening') {
    try { await callOff('') } catch (err) {
      if (!(err instanceof Refused)) throw new AppError(`It is not clear whether the online copy has started, because it does not answer. ${await reason(err)}`, { status: 409, code: 'unclear' })
      if (rest().length) run(); else saveHome({ phase: 'away', pack: null, problem: null })
      throw new AppError('Your CRM has started online already. You can bring it back.', { status: 409, code: 'open' })
    }
  } else if (address) await callOff('').catch(() => { /* It is locked, and nobody will open it. */ })
  for (const id of rest()) await callOff(id).catch(() => {})
  saveHome({ phase: 'here', ...noPacks(), problem: null })
  ending(false)
  wake()
  keeper.wake()
  void restThere()
  changed('host')
  return view()
}
/** Also from an update that left it standing: its data is untouched. */
export function bringBack(by: string | null): HostView {
  must('away', 'updating')
  secret()
  again.clear()
  lines = []
  saveHome({ phase: 'fetching', pack: newPack({ by }) })
  run()
  return view()
}
/** It stays online after all, or goes on there after an update that did not work. Nothing was changed there. */
export async function leaveOnline(): Promise<HostView> {
  must('fetching', 'updating')
  // Without its key nothing can be said to it. An owner lets it go on there.
  if (!isLost()) {
    await withKey(() => ask('POST open', { json: {}, patience: pace.first })).catch(async err => { throw new AppError(await reason(err), { status: 502, code: 'host' }) })
    await openRest()
  }
  saveHome({ phase: 'away', ...noPacks(), problem: null })
  changed('host')
  return view()
}
const NOTHING: Partial<Home> = { host: null, others: {}, plan: undefined, account: '', address: null, domain: null, secret: null, problem: null, version: null, rested: false }
const isUncleared = (err: unknown) => err instanceof AppError && err.code === NOT_CLEARED
/** By the token it was made with, or by the one that is connected now, when that is another one. */
async function takeAway() {
  const { host, account } = home(), mine = made(), now = accountOf(host!)
  let why: unknown
  for (const token of new Set([...(now?.account === account ? [now.token] : []), mine.token])) try { return await hostOf(host!).remove({ ...mine, token }) } catch (err) { why = err }
  if (isUncleared(why)) keepSecret({ parts: mine.parts })
  throw why
}
/** Whether something of the CRM answers under its address. It says no without a key, and nobody else says it like that. Null: nobody can tell. */
const answersStill = async (): Promise<boolean | null> => {
  const res = await fetch(`${home().address}/api/host/state`, { headers: { authorization: 'Bearer nobody' }, redirect: 'manual', signal: AbortSignal.timeout(pace.first * 20) }).catch(() => null), said = await res?.json().catch(() => null) as { code?: unknown } | null | undefined
  return typeof said?.code === 'string' ? true : res && [404, 410].includes(res.status) ? false : null
}
const keepSize = ({ gb, region }: Size) => { const now = home().memory; if (now?.gb !== gb || now.region !== region) saveHome({ memory: { gb, region } }) }
export async function resize(gb: number): Promise<HostView> {
  must('away')
  await memory.change(hostOf(home().host!), gb, made(), keepSize)
  return view()
}
/** Takes the online copy away from the company. Never while it is the CRM. */
export async function remove(): Promise<HostView> {
  must('here')
  await alone(async () => {
    // Somebody deleted it there by hand.
    if (home().secret) await takeAway().catch(async err => {
      if (!isUncleared(err) && await answersStill() === false) return
      console.error('[online]', err)
      if (isLost()) throw new AppError(`The hidden .key file next to the data on this computer is missing, so the copy cannot be removed from here. Delete it in your ${nameOf()} account, then choose "Remove it" once more.`, { status: 409, code: 'key_lost' })
      throw new AppError(await reason(err), { status: 502, code: 'host' })
    })
    saveHome(NOTHING)
  })
  changed('host')
  return view()
}
/** It stops and never starts by itself again. That only takes the key of this computer and nothing from the company. */
async function stopForGood() {
  const stopped: { id: string; since: number }[] = []
  learn(await stateThere(pace.first))
  try {
    for (const id of all()) {
      const now = await stateThere(pace.first, id)
      if (now.phase === 'given') continue
      if (['empty', 'taking', 'ready'].includes(now.phase)) { await callOff(id); continue }
      await ask('POST pause', { id, json: {}, patience: pace.first })
      stopped.push({ id, since: (await until(stands, pace.up, id)).since })
    }
  } catch (err) {
    if (rest().length) for (const { id } of stopped) await ask('POST open', { id, json: {}, patience: pace.first }).catch(err => console.error('[online]', err))
    throw err
  }
  for (const { id, since } of stopped) await ask('POST pause', { id, json: { give: randomUUID(), since }, patience: pace.first })
}
/**
 * Before this computer goes on without the online copy: nothing may run there any more, or everything goes out twice. What the CRM then still remembers of it. `gone`: the owner
 * says it was deleted there. That only counts while nobody answers.
 */
export async function endThere(gone: boolean): Promise<Partial<Home>> {
  let why: unknown
  try { await takeAway(); return NOTHING } catch (err) { if (isUncleared(err)) return { domain: null, problem: null, rested: true }; why = err; console.error('[online]', err) }
  try { await stopForGood(); return { domain: null, problem: null, rested: false } } catch (err) { console.error('[online]', err) }
  const still = await answersStill()
  if (still === false || (still === null && gone)) return NOTHING
  const at = new URL(home().address!).host
  if (still) throw new AppError([`Your online CRM still runs at ${at}, and this computer could not stop it.`, why instanceof AppError && why.message, `With two at once everything goes out twice, so nothing was changed. Delete it in your ${nameOf()} account, then do this again.`].filter(Boolean).join(' '), { status: 409, code: 'still_there' })
  throw new AppError(`Nobody answers at ${at}, so it is not clear whether your online CRM is gone or only away for a moment. If it comes back, everything goes out twice. Look in your ${nameOf()} account and delete it there. Nothing was changed.`, { status: 409, code: 'unclear' })
}
/** The online copy is gone for good, such as with a closed account. This computer goes on with what it had on the day of the move. The owner typed that this is meant. */
export async function giveUp(gone = false): Promise<HostView> {
  must('away', 'updating', 'fetching', 'opening')
  await alone(async () => {
    const known = await endThere(gone)
    await holdAll()
    changed('settings')
    saveHome({ ...known, phase: 'here', pack: null, others: {} })
  })
  clearTimeout(later)
  sweepGone()
  wake()
  keeper.wake()
  void restThere()
  changed('host')
  return view()
}
async function holdAll(but?: string) {
  // Most of what was planned back then has gone out online since.
  const to = { name: '', createdAt: home().since }
  if (but !== '') holdIn(sqlite, to, await backupNow())
  for (const id of rest().filter(id => id !== but)) {
    const at = placeOf(id)
    if (!fs.existsSync(at.db)) { fs.rmSync(at.dir, { recursive: true, force: true }); continue }
    const undo = await backupNow(at), db = new Database(at.db)
    try { holdIn(db, to, undo) } finally { db.close() }
  }
}
/** Goes on with a copy that was downloaded online. Not before the file was read and counted, the online copy is only given up for a good one. */
export async function goOnWith(file: ReadableStream<Uint8Array>, by: string | null, gone = false) {
  const away = home().phase !== 'here'
  if (away) must('away', 'updating', 'fetching', 'opening')
  if (home().phase === 'fetching') for (const id of all()) { const { pack } = partOf(id); if (pack) savePart(id, { pack: { ...pack, whole: false } }) }
  await alone(async () => useCopy(file, by, away ? async id => { const known = await endThere(gone); await holdAll(id); return known } : undefined))
}
/** Everything is here again. The locked copy stays until the owner takes it away, but some hosts cost money for as long as it runs. Tried again until it worked. */
async function restThere() {
  clearTimeout(resting)
  const { phase, host, secret, rested } = home()
  if (phase !== 'here' || !secret || rested) return
  await Promise.resolve().then(() => hostOf(host!).rest?.(made())).then(() => { if (home().secret === secret && home().phase === 'here') { saveHome({ rested: true, others: {} }); changed('host') } }, async err => {
    console.error('[online]', err)
    for (const id of all()) if (home().phase === 'here') await callOff(id).catch(() => {})
    resting = setTimeout(() => void restThere(), pace.again).unref()
  })
}
let resting: NodeJS.Timeout | undefined
/** A link to choose a new password with, for an owner who cannot get in online any more. Only this computer can ask for it. */
export async function wayIn(): Promise<{ link: string }> {
  must('away')
  return await (await withKey(() => ask('POST way-in', { json: {}, patience: 5_000 })).catch(async err => { throw err instanceof AppError ? err : new AppError(await reason(err), { status: 502, code: 'host' }) })).json() as { link: string }
}

// ---- An address of one's own ----

/** What people are told. This computer itself always asks where the company put it, so a domain that stops working never cuts the two off from each other. */
export const shown = () => { const { domain, address } = home(); return domain?.works ? `https://${domain.name}` : address }
/** Whether it is really this CRM that answers under that name, and with https. */
const answers = (name: string) => fetch(`https://${name}/api/host/state`, { headers: { authorization: `Bearer ${secret().hostKey}`, 'x-crm': '1' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) }).then(async r => r.ok && (await r.json() as OnlineState).phase === 'working', () => false)
async function tellAddress(address = shown()) {
  learn(await stateThere(5_000))
  for (const id of all()) await ask('POST address', { id, json: { address }, patience: 5_000 }).catch(err => { if (!id || !(err instanceof Refused)) throw err; console.error('[online]', err) })
}
/** Does what is to do for the domain at the company and looks whether it works yet. Asked again while the page is open. */
async function lookDomain() {
  const { domain, host } = home()
  if (!domain) return
  const at = await hostOf(host!).domain(made(), domain.name).catch(async (err: Error) => ({ works: false, records: domain.records, problem: await reason(err) })), works = at.works && await answers(domain.name)
  if (home().domain?.name !== domain.name) return
  // One that worked and does not for a moment, such as while a record is being changed, stays what people are told until the owner takes it away.
  const before = domain.works
  if (!before && works) await tellAddress(`https://${domain.name}`)
  saveHome({ domain: { name: domain.name, works: before || works, records: at.records, problem: at.problem ?? (before && !works ? `${domain.name} does not lead to your CRM right now. The address from ${nameOf()} still does: ${home().address}` : null) } })
  changed('host')
}
export async function setDomain(name: string | null): Promise<HostView> {
  must('away')
  const old = home().domain
  if (old && old.name !== name) {
    // Everything leads to the other address first, and only then this one goes.
    saveHome({ domain: null })
    await tellAddress().catch(async err => { saveHome({ domain: old }); throw new AppError(await reason(err), { status: 502, code: 'host' }) })
    await hostOf(home().host!).noDomain(made(), old.name)
  }
  if (name && old?.name !== name) saveHome({ domain: { name, works: false, records: [], problem: null } })
  await lookDomain()
  changed('host')
  return view()
}
export const domains = async (): Promise<string[]> => { must('away'); return await hostOf(home().host!).domains?.(made()) ?? [] }

let looking = false, domainAt = 0, askedAt = 0, silent = 0, seen: { at: number; up: boolean; /** Why it does not answer. */ note: string | null; locked?: boolean } = { at: 0, up: true, note: null }
/** Looked at while somebody has the page open. The page does not wait for it, the next look at the page knows. */
export function lookThere() {
  const { phase, host } = home()
  if (phase === 'away' && !running && !isLost()) memory.lookAt(hostOf(host!), made(), keepSize)
  if (['away', 'here'].includes(home().phase) && !running && !looking) { looking = true; void (home().phase === 'here' ? restThere() : lookNow()).catch(err => console.error('[online]', err)).finally(() => { looking = false }) }
}
async function lookNow() {
  if (isLost()) return
  const every = home().domain?.works ? 60 * 60_000 : 0
  // One that works is looked at now and then, in case somebody changed it at the company.
  if (home().domain && Date.now() - domainAt >= every) { domainAt = Date.now(); await lookDomain() }
  if (Date.now() - seen.at < 10_000) return
  await along()
  seen = { ...seen, at: Date.now() }
  let note: string | null = null, locked = false
  const s = await stateThere(pace.first).catch(async err => {
    if (err instanceof Refused) { note = await reason(err); locked = err.code === 'locked' }
    else if (Date.now() - askedAt < pace.why) note = seen.note
    else { askedAt = Date.now(); note = await companySays() ?? (err as Unreachable).said ?? null }
    return null
  })
  if (s) {
    learn(s)
    askedAt = 0
    const others = await Promise.all(rest().map(id => stateThere(pace.first, id).catch(() => null))), stuck = [s, ...others].find(x => x?.phase === 'stuck'), store = [s, ...others].find(x => x?.storeTrouble)?.storeTrouble
    if (store) note = `${store} Your online CRM keeps its data there, and new things may not be saved until that is solved.`
    silent = others.includes(null) ? silent + 1 : 0
    if (silent > 1) note = `One of your workspaces at ${nameOf()} does not answer right now. Nothing in it is lost, and the others go on. It starts again by itself.`
    if (stuck) { if (!seen.note) console.error('[online]', stuck.note); note = stuck === s ? await reason(new Refused(s.note ?? '', 'stuck')) : `One of your workspaces at ${nameOf()} could not start. Nothing in it is lost, and the others go on. The details are in the server log.` }
  }
  seen = { at: Date.now(), up: s?.phase === 'working' && !note, note, locked }
  if (s && s.version !== home().version) saveHome({ version: s.version })
  changed('host')
}
export function view(): HostView {
  const { phase, host, domain, since, version, secret, rested, plan } = home(), packs = all().map(id => partOf(id).pack), sum = (of: 'done' | 'total') => packs.reduce((n, p) => n + (p?.[of] ?? 0), 0), h = hosts.find(x => x.key === host), problem = home().problem ?? (phase === 'away' ? (isLost() ? keyLost() : seen.up ? null : seen.note) : null)
  return {
    phase, online: false, host: h ? { key: h.key, name: h.card.name } : null, address: shown(), domain, since: since || null, lines: lines.slice(-8), busy: !!running, problem,
    share: sum('total') ? Math.min(1, sum('done') / sum('total')) : null, version: VERSION, onlineVersion: version, cards: hosts.map(x => x.card),
    leftover: phase === 'here' && !!secret, runsOn: phase === 'here' && !!secret && !rested && !!h && 'rest' in h, up: seen.up, stored: null, usage: null, ...(plan === 'free' && { plan }), ...(rest().length && { workspaces: all().length }), ...(phase === 'away' && { memory: memory.shown(home().memory) }), connected: Object.fromEntries(hosts.flatMap(x => { const a = accountOf(x.key); return a ? [[x.key, { account: a.name }]] : [] })),
  }
}
