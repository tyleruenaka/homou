import Database, { type default as Stand } from './sqlite.ts'
import { place } from './place.ts'
import { ask } from './shelf.ts'
import * as real from '../../server/db/update.ts'
import { between, DATA, UpdateError, versionOf } from '../../server/db/update.ts'

/** Takes the place of server/db/update.ts. The steps are the same, only how they are saved is not: there is no second file for a copy, and nobody else has it open. */
export * from '../../server/db/update.ts'

/** A database that is only there to look at its tables does not take the steps, it says where it is. */
export function take(db: import('better-sqlite3').Database, steps: real.Step[]) { const only = db as unknown as Stand; if (only.kind === 'shape') { if (steps.length) only.version = steps.at(-1)!.when } else real.take(db, steps) }

const NEWER = 'This data was last used with a newer version of the CRM, so this one leaves it alone. Update it from the computer it was made with. Nothing was changed.'
const FK = () => Number(place.storage.sql.exec('pragma foreign_keys').toArray()[0].foreign_keys)

/**
 * The first thing in the life of an object, with the check of what belongs together switched off since before its first write (worker.ts). Later it cannot be switched
 * off any more, and a table made anew would take along everything that belongs to its records. All of it or nothing, and what it was before can be had back for 30 days.
 */
export function bringUpToDate(file?: string) {
  if (place.failed) throw place.failed
  const db = new Database() as unknown as import('better-sqlite3').Database, from = versionOf(db)
  if (from > DATA) throw new UpdateError(NEWER)
  // Nothing in it yet: the tables are made when the CRM opens it, which it does by the name of its file.
  if (from === DATA || (!from && !file)) return
  try {
    if (from && FK()) throw new Error('the check of what belongs together is still on')
    place.storage.transactionSync(() => {
      const wrong = (db.pragma('foreign_key_check') as unknown[]).length
      for (const r of ask(`select name from sqlite_master where type = 'trigger' and name glob 'sync_*'`)) db.exec(`drop trigger "${r.name}"`)
      // Only made for counting (sqlite.ts). A table cannot get another name while one of them looks at it.
      for (const r of ask(`select name from sqlite_master where type = 'view'`)) db.exec(`drop view "${r.name}"`)
      real.take(db, between(from, DATA))
      if ((db.pragma('foreign_key_check') as unknown[]).length > wrong) throw new Error('some records would have lost what they belong to')
    })
  } catch (err) {
    throw place.failed = new UpdateError(`The CRM could not update your data, so it changed nothing. Everything is exactly as it was. What went wrong: ${(err as Error).message}`, { cause: err })
  }
}
async function checks(on: boolean) { while (FK() !== Number(on)) { await place.storage.sync(); place.storage.sql.exec(`pragma foreign_keys = ${on ? 'ON' : 'OFF'}`) } }
export async function withoutChecks(_db: import('better-sqlite3').Database, job: () => void, mend: () => void) {
  await checks(false)
  try { job() } finally { await checks(true) }
  mend()
}
/** Before an update. The point to go back to is written down, for whoever has to. */
export async function mark() {
  const db = new Database() as unknown as import('better-sqlite3').Database, from = versionOf(db)
  if (!from || from >= DATA) return
  const at = await place.storage.getCurrentBookmark?.().catch(() => undefined)
  ask('create table if not exists host_updates (at integer not null, was integer not null, now integer not null, bookmark text)')
  ask('insert into host_updates values (?, ?, ?, ?)', Date.now(), from, DATA, at ?? null)
}
export const placeFor = () => { throw new Error('There is no second file here') }
export const refuseNewer = placeFor
export const tidyCopies = () => {}
