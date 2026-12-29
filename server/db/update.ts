import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { format } from 'date-fns'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { BACKUP_DIR } from '../lib/paths.ts'
import { replaceFile } from '../lib/replace.ts'
import { campaignsToAutomations } from './campaigns-to-automations.ts'

/**
 * Brings a database up to the version this CRM was written for. It happens by itself at the start: with a copy made first, all of it or
 * nothing, and by one process only, while no other one has it open.
 */

/** Tests point this at a folder with a migration from the future in it. */
const FOLDER = process.env.CRM_MIGRATIONS ?? path.join(import.meta.dirname, 'migrations')
export type Step = { when: number; sql: string[]; hash: string }
/** Every change there ever was, oldest first. */
export const STEPS: Step[] = readMigrationFiles({ migrationsFolder: FOLDER }).map(m => ({ when: m.folderMillis, sql: m.sql.filter(s => s.trim()), hash: m.hash }))
/** The version of the data: when its last change was written. Supabase goes by the same number, so any two copies know which one is newer. */
export const DATA = STEPS.at(-1)!.when
export const between = (from: number, to: number) => STEPS.filter(s => s.when > from && s.when <= to)
/** Whether these steps touch records. New tables, new columns and indexes do not, and that is what most updates are. */
export const changesRecords = (steps: Step[]) => steps.some(s => s.sql.some(q => !/^(create (unique )?index|drop index|create table [^(]+\(|alter table \S+ add )/i.test(q.replace(/--.*$/gm, '').trim())))

/** Something the owner has to know before the CRM can start. The message is shown as it is. */
export class UpdateError extends Error {}
/** Whether it went wrong because the disk is full. */
export const noRoom = (err: unknown) => ['SQLITE_FULL', 'ENOSPC'].includes((err as { code?: string }).code ?? '')
const NEWER = `This data was last used with a newer version of the CRM, so this one leaves it alone. ${process.env.CRM_APP ? 'Get the newest version of this app' : 'Update the CRM in this folder'}, then start it again. Nothing was changed.`
const OPEN = 'The CRM is still open in the version from before the update. Close it, then start it again. If you cannot find it, restart this computer. Nothing was changed.'

const LEDGER = '__drizzle_migrations'
/** The version a database is at. 0 for an empty one. */
export const versionOf = (db: Database.Database) => (db.prepare(`select 1 from sqlite_master where name = '${LEDGER}'`).get() ? Number(db.prepare(`select max(created_at) from ${LEDGER}`).pluck().get() ?? 0) : 0)
/** Parts of a migration that are too much for SQL. It names them like a function, SELECT in_code('campaigns'), which no database knows, so whatever runs the file without this one stops there. */
const IN_CODE: Record<string, (db: Database.Database) => void> = { campaigns: campaignsToAutomations }
export function take(db: Database.Database, steps: Step[]) {
  db.exec(`create table if not exists ${LEDGER} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`)
  const log = db.prepare(`select 1 from sqlite_master where name = 'sync_log'`)
  for (const s of steps) {
    for (const q of s.sql) {
      const part = /^SELECT in_code\('(\w+)'\)/m.exec(q)?.[1]
      if (part) { IN_CODE[part](db); continue }
      db.exec(q)
      // What was changed here and has not gone up to Supabase yet is written down under the name of its table.
      const [, was, now] = renames(q) ?? []
      if (now && log.get()) db.prepare('update sync_log set tbl = ? where tbl = ?').run(now, was)
    }
    db.prepare(`insert into ${LEDGER} (hash, created_at) values (?, ?)`).run(s.hash, s.when)
  }
}
const renames = (q: string) => /^\s*alter table [`"]?(\w+)[`"]? rename to [`"]?(\w+)/i.exec(q.replace(/--.*$/gm, ''))
/** Tables that get another name on the way, as [before, after]. */
export const renamed = (steps: Step[]) => steps.flatMap(s => s.sql.flatMap(q => { const [, was, now] = renames(q) ?? []; return now && !was.startsWith('__') ? [[was, now]] : [] }))

const busy = (err: unknown) => !!(err as { code?: string }).code?.startsWith('SQLITE_BUSY')
/** Looks without opening it for writing, so a database this version is too old for stays exactly as it is. Null while another process updates it. */
function look(file: string, readonly = true): number | null {
  if (!fs.existsSync(file) || !fs.statSync(file).size) return 0
  const db = new Database(file, { readonly, timeout: 500 })
  try { return versionOf(db) } catch (err) {
    if (busy(err)) return null
    // One that was cut off in the middle has to be put right first, and that takes writing.
    if (!readonly) throw err
  } finally { db.close() }
  return look(file, false)
}
export function refuseNewer(file: string) { if ((look(file) ?? 0) > DATA) throw new UpdateError(NEWER) }

export const UPDATE_DIR = path.join(BACKUP_DIR, 'updates')
const updatesOf = (file: string) => path.join(path.dirname(file), 'backups/updates')
const KEEP = 3, MB = 1_000_000
const size = (bytes: number) => (bytes < 1000 * MB ? `${Math.ceil(bytes / MB)} MB` : `${(bytes / 1000 / MB).toFixed(1)} GB`)
/** A place for a copy from before an update, next to the daily ones and never thrown out with them. The last three of each kind stay. */
export function placeFor(kind: 'crm' | 'supabase', dir = UPDATE_DIR) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return path.join(dir, `${kind}-before-update-${format(new Date(), 'yyyy-MM-dd-HH-mm-ss-SSS')}.db`)
}
export function tidyCopies(dir = UPDATE_DIR) {
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort().reverse() : []
  for (const kind of ['crm', 'supabase']) for (const old of names.filter(n => n.startsWith(`${kind}-`) && n.endsWith('.db')).slice(KEEP)) fs.rmSync(path.join(dir, old))
  // Half a copy, from an update that was interrupted.
  for (const half of names.filter(n => n.endsWith('.part'))) fs.rmSync(path.join(dir, half))
}
function saveCopy(db: Database.Database, file: string) {
  const used = [file, `${file}-wal`].reduce((sum, f) => sum + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0), needed = used * 2 + 50 * MB
  // Some network drives do not say.
  const free = (() => { try { const disk = fs.statfsSync(path.dirname(file)); return disk.bavail * disk.bsize } catch { return Infinity } })()
  if (free < needed) throw new UpdateError(`There is not enough room on this disk to update the CRM. It needs ${size(needed)}, and ${size(free)} is free. Make some room, then start the CRM again. Your data is exactly as it was.`)
  tidyCopies(updatesOf(file))
  const to = placeFor('crm', updatesOf(file))
  db.prepare('vacuum into ?').run(`${to}.part`)
  const copy = new Database(`${to}.part`, { readonly: true })
  try { if (copy.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('The copy could not be read') } finally { copy.close() }
  fs.chmodSync(`${to}.part`, 0o600)
  replaceFile(`${to}.part`, to)
  return to
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** Closing takes a CRM a few seconds. */
const CLOSING = 10_000
/**
 * Opens it so that no other process has it open. A CRM from before the update that is still running would go on writing the old way into the
 * new tables. Null when nothing is left to do, because another process that started at the same moment has done it.
 */
function alone(file: string): Database.Database | null {
  for (let since = Date.now(); ; pause(50 + Math.random() * 150)) {
    const at = look(file)
    // Whoever comes second waits here until the first one is done, however long that takes.
    if (at === null) { since = Date.now(); continue }
    if (at > DATA) throw new UpdateError(NEWER)
    if (at === DATA) return null
    const db = new Database(file, { timeout: 0 })
    try {
      db.pragma('locking_mode = EXCLUSIVE')
      db.pragma('journal_mode = WAL')
      db.exec('begin exclusive; commit')
      if (versionOf(db) === at) return db
      db.close()
    } catch (err) {
      db.close()
      if (!busy(err)) throw err
      if (Date.now() - since > CLOSING) throw new UpdateError(OPEN)
    }
  }
}
export function bringUpToDate(file: string) {
  const db = alone(file)
  if (!db) return
  let copy: string | undefined
  try {
    // Outside the transaction, where it counts. With it on, making a table anew would take along everything that belongs to its records.
    db.pragma('foreign_keys = OFF')
    const from = versionOf(db)
    if (from) { console.log('Updating your data to the new version. A copy is saved first.'); copy = saveCopy(db, file) }
    db.exec('begin immediate')
    // They name columns that may go. With Supabase connected, the start makes them again.
    for (const name of db.prepare(`select name from sqlite_master where type = 'trigger' and name glob 'sync_*'`).pluck().all()) db.exec(`drop trigger "${name}"`)
    const wrong = (db.pragma('foreign_key_check') as unknown[]).length
    take(db, between(from, DATA))
    if ((db.pragma('foreign_key_check') as unknown[]).length > wrong) throw new Error('Some records would have lost what they belong to')
    db.exec('commit')
    if (copy) { tidyCopies(updatesOf(file)); console.log('Your data is up to date.') }
  } catch (err) {
    if (db.inTransaction) db.exec('rollback')
    if (copy) fs.rmSync(copy, { force: true })
    if (err instanceof UpdateError) throw err
    if (noRoom(err)) throw new UpdateError('This disk is full, so the CRM could not update your data. Make some room, then start the CRM again. Your data is exactly as it was.')
    throw new UpdateError(`The CRM could not update your data, so it changed nothing. Everything is exactly as it was. Start the CRM again to try once more. If that does not help, the version you had before still works with it.\n\nWhat went wrong: ${(err as Error).message}`, { cause: err })
  } finally { db.close() }
}
export async function withoutChecks(db: Database.Database, job: () => void, _mend: () => void) {
  db.pragma('foreign_keys = OFF')
  try { job() } finally { db.pragma('foreign_keys = ON') }
}
