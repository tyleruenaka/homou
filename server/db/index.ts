import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import type { Eyes } from '../../shared/team.ts'
import { currentActor } from '../lib/bus.ts'
import { land } from '../host/work.ts'
import { BACKUP_DIR, DB_FILE } from '../lib/paths.ts'
import { elsewhere, hidden, look } from './eyes.ts'
import * as schema from './schema.ts'
import { bringUpToDate, STEPS, take, UpdateError } from './update.ts'

let deletedToo = 0
/** Whether what is deleted is there right now. */
export const seesDeleted = () => deletedToo > 0
/**
 * In here, and only while it runs, questions also find what is deleted and can still be brought back. Everywhere else they do not, without anybody having to think
 * of it. Every place that uses this is on the list in tests/trash-reads.test.ts, with the reason. Never async: then it would count for whatever else runs meanwhile.
 */
export function withDeleted<T>(fn: () => T): T {
  deletedToo++
  try {
    const done = fn()
    if (done instanceof Promise) throw new Error('withDeleted cannot wait for anything')
    return done
  } finally { deletedToo-- }
}

let plain: (sql: string) => Database.Statement
const file = process.env.CRM_DB_MEMORY ? undefined : DB_FILE
function open() {
  land()
  if (file) bringUpToDate(file)
  const sqlite = new Database(file ?? ':memory:', { timeout: 600_000 })
  sqlite.pragma('journal_mode = WAL')
  if (!file) take(sqlite, STEPS)
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  // Every question goes through eyes.ts, whoever asks it, so nothing that is deleted turns up anywhere, and nothing that this person may not see.
  // get() on "insert ... returning" stops at the record and never hears that keeping it failed, such as on a full disk. all() does.
  const prepare = plain = sqlite.prepare.bind(sqlite)
  sqlite.prepare = ((sql: string) => { const { looks, eyes, project } = currentActor(), s = prepare(look(sql, looks ? eyes : null, deletedToo > 0, looks ? project : null)); if (s.reader && !s.readonly) s.get = (...values: unknown[]) => s.all(...values)[0]; return s }) as typeof sqlite.prepare
  return sqlite
}
const isDamaged = (err: unknown) => /^SQLITE_(NOTADB|CORRUPT)/.test((err as { code?: string }).code ?? '')
const DAMAGED = `The file with your data is damaged and cannot be opened. There is a copy from each of the last days in the folder ${BACKUP_DIR}. To go back to one, take everything that starts with "crm.db" out of the folder around it, put the newest copy there and name it crm.db. Then start again.`
function openOrSay() {
  try { return open() } catch (err) {
    const known = err instanceof UpdateError ? err.message : isDamaged(err) ? DAMAGED : null
    // Online it says so where the owner looks (host/online.ts).
    if (!known || process.env.VITEST || process.env.CRM_HOST) throw err
    console.error(`\n${known}\n`)
    // The Mac app knows by this number that the last words are meant for you.
    process.exit(78)
  }
}
export const sqlite = openOrSay()
export const db = drizzle(sqlite, { schema, casing: 'snake_case' })

/** The table of the first of these ids that is there and that this person does not see. Null: nothing wrong. */
export const hiddenFrom = (ids: string[], eyes: Eyes) => hidden(ids, eyes, (sql, list) => plain(sql).get(list))
export const notInProject = (ids: string[], project: string) => elsewhere(ids, project, (sql, list) => plain(sql).get(list)) !== null
/**
 * Whether whoever is acting right now sees all of these. For services that find somebody by an address or a name instead of an id, which the door cannot check.
 * The CRM itself, and somebody who works alone, sees everything.
 */
export const seesAll = (ids: string[]) => { const { eyes } = currentActor(); return !eyes || hiddenFrom(ids, eyes) === null }

export * from './schema.ts'
