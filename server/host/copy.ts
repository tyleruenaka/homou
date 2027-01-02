import fs from 'node:fs'
import Database from 'better-sqlite3'
import { format } from 'date-fns'
import { sqlite, withDeleted } from '../db/index.ts'
import { DATA, noRoom } from '../db/update.ts'
import { COPY, type CopyOf } from '../../shared/host.ts'
import { GONE, isWorkspaceId, WAS } from '../../shared/workspaces.ts'
import { backupNow, keepDeletions, startAnew } from '../lib/backup.ts'
import { changed } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { forgetGone, idBefore } from '../lib/gone.ts'
import { holdIn } from '../lib/hold.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { noteReturn } from '../services/audit.ts'
import { aboutOf, differs, readPart, setKeys, START, writePart, type About, type Cursor, type Db } from './pack.ts'
import { emptyAt } from './update.ts'
import { placeOf, saveHome, type Home } from './work.ts'

/**
 * The whole CRM in one file, to keep somewhere else: a line that says what it is, what has to be in it, every part of a copy (pack.ts) with its length in front, and at
 * the end how many files came along. Made online, where a database is no file one could take along, and read on a computer.
 */
const HEAD = Buffer.from(COPY), COPIED = 'host_copied_at'
/** Sees everything that is there, also what is deleted and can still be brought back. */
const whole: Db = { prepare: (sql: string) => withDeleted(() => sqlite.prepare(sql)), exec: sql => sqlite.exec(sql), pragma: (sql, o) => sqlite.pragma(sql, o), transaction: fn => sqlite.transaction(fn) } as Db

/** How much is kept here, in bytes, and when somebody last took a copy along. */
export function stored() {
  const files = (whole.prepare('select coalesce(sum(size), 0) n from (select max(size) size from files group by path)').get() as { n: number }).n
  const pages = Number(sqlite.pragma('page_count', { simple: true })) * Number(sqlite.pragma('page_size', { simple: true }))
  return { bytes: files + (pages || 0), copiedAt: getSetting<number>(COPIED) }
}
const long = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
/** The rows are read in one go, so they fit together. The files follow while people go on working: one never changes once it is there. */
export function copyStream(): { name: string; body: ReadableStream<Uint8Array> } {
  const rows: Buffer[] = [], about = aboutOf(whole)
  let at: Cursor | null = START
  while (at && 't' in at) { const part = readPart(whole, at); rows.push(part.body); at = part.next }
  const said = Buffer.from(JSON.stringify({ ...about, ...(WORKSPACE && { workspace: WORKSPACE, name: getAccount().businessName }) } satisfies About & CopyOf)), start: Uint8Array[] = [HEAD, long(said.length), said, ...rows.flatMap(b => [long(b.length), b])]
  let files = 0, bytes = 0
  setSetting(COPIED, Date.now())
  changed('host')
  return {
    name: `Homou ${format(new Date(), 'yyyy-MM-dd')}.homou`,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = start.shift()
        if (next) return controller.enqueue(new Uint8Array(next))
        if (at) { const part = readPart(whole, at); at = part.next; files += part.files; bytes += part.bytes; controller.enqueue(new Uint8Array(long(part.body.length))); return controller.enqueue(new Uint8Array(part.body)) }
        controller.enqueue(new Uint8Array(long(0)))
        controller.enqueue(new Uint8Array(Buffer.from(JSON.stringify({ files, bytes }))))
        controller.close()
      },
    }),
  }
}

export async function useCopy(input: ReadableStream<Uint8Array>, by: string | null, sure?: (id: string) => Promise<Partial<Home>>) {
  const damaged = () => new AppError('This file is damaged or was not downloaded to the end. Nothing was changed.', { code: 'damaged' })
  let db: Database.Database | null = null, id = '', have = Buffer.alloc(0), ended = false, known: Partial<Home> = {}
  const reader = input.getReader()
  /** Exactly so many bytes, or everything that is left. */
  const take = async (n: number) => { while (have.length < n && !ended) { const { value, done } = await reader.read(); if (done) ended = true; else have = Buffer.concat([have, value]) } const got = have.subarray(0, n); have = have.subarray(n); return got }
  try {
    if (!(await take(HEAD.length)).equals(HEAD)) throw new AppError('That is not a copy of Homou. Its name ends in .homou.', { code: 'invalid' })
    const size = await take(4), about = JSON.parse((await take(size.length < 4 ? 0 : size.readUInt32BE())).toString() || 'null') as About & CopyOf | null, sums = {}
    if (!about) throw damaged()
    if (WORKSPACE && about.workspace !== WORKSPACE) throw new AppError('This copy is from another workspace. Open that one and use it there. Nothing was changed.', { status: 409, code: 'other_workspace' })
    id = WORKSPACE || about.workspace === idBefore() ? '' : about.workspace ?? ''
    if (id && !isWorkspaceId(id)) throw damaged()
    if (about.data > DATA) throw new AppError('This copy is from a newer version. Update this app first.', { code: 'version' })
    const { db: file, backups, half, nextDb, nextFiles } = placeOf(id), isHere = !id || fs.existsSync(file)
    const undo = isHere ? await backupNow(id ? { db: file, backups } : undefined) : ''
    fs.rmSync(nextFiles, { recursive: true, force: true })
    fs.mkdirSync(nextFiles, { recursive: true, mode: 0o700 })
    if (!isHere) fs.writeFileSync(half, '')
    db = emptyAt(nextDb, about.data)
    for (;;) {
      const size = await take(4)
      if (size.length < 4) throw damaged()
      if (!size.readUInt32BE()) break
      const n = size.readUInt32BE(), part = await take(n)
      if (n > 100_000_000 || part.length < n) throw damaged()
      writePart(db, part, sums, () => {}, nextFiles)
    }
    const { files, bytes } = JSON.parse((await take(Infinity)).toString() || '{}') as Pick<About, 'files' | 'bytes'>
    setKeys(db, about.keys)
    const other = differs({ ...about, files, bytes }, aboutOf(db, nextFiles))
    if (other) { console.error('[copy]', other); throw damaged() }
    const was = db.prepare(`select value from settings where key = '${WAS}'`).pluck().get() as string | undefined, of = about.workspace ?? (was ? JSON.parse(was) as string : '')
    if (!WORKSPACE && !about.workspace && of !== idBefore() && (idBefore() || (of && fs.existsSync(placeOf(of).db)))) throw new AppError('This copy is from the workspace that was the first one before. It cannot take the place of the one that is first now. Nothing was changed.', { status: 409, code: 'other_workspace' })
    if (!WORKSPACE && !id && of === idBefore()) keepDeletions(db)
    for (const { key } of db.prepare(`select key from settings where key glob '${GONE}*'`).all() as { key: string }[]) if (!WORKSPACE && of !== idBefore() && fs.existsSync(placeOf(key.slice(GONE.length)).db)) db.prepare('delete from settings where key = ?').run(key)
    db.exec(`delete from settings where key = 'team_address'; delete from sessions; delete from sign_in_steps`)
    if ((db.pragma('table_info(api_tokens)') as unknown[]).length) db.exec('delete from api_tokens')
    holdIn(db, { name: '', createdAt: (db.prepare(`select value from settings where key = '${COPIED}'`).pluck().get() as number | undefined) ?? Date.now() }, undo)
    noteReturn(db, by, { copy: true })
    db.pragma('wal_checkpoint(TRUNCATE)')
    db.close()
    if (sure) known = await sure(id)
  } catch (err) {
    db?.close()
    const { dir, nextDb, nextFiles, half } = placeOf(id)
    for (const end of ['', '-wal', '-shm']) fs.rmSync(nextDb + end, { force: true })
    fs.rmSync(id && fs.existsSync(half) ? dir : nextFiles, { recursive: true, force: true })
    // Whoever sends it only hears the answer once all of it was taken.
    try { while (!(await reader.read()).done); } catch { /* It was cut off. */ }
    if (err instanceof AppError) throw err
    console.error('[copy]', err)
    throw noRoom(err) ? new AppError('The disk of this computer is full. Make some room, then try again. Nothing was changed.', { status: 507, code: 'disk_full' }) : damaged()
  } finally { void reader.cancel().catch(() => {}) }
  if (id) forgetGone(id)
  saveHome({ phase: 'landing', lands: [id], pack: null, others: {}, problem: null, ...known })
  startAnew()
}
