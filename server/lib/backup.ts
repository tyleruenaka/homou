import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { format } from 'date-fns'
import { TODAYS } from '../../shared/workspaces.ts'
import { sqlite } from '../db/index.ts'
import { refuseNewer } from '../db/update.ts'
import { AppError } from './errors.ts'
import { holdIn } from './hold.ts'
import { BACKUP_DIR, DATA_DIR, DB_FILE, WORKSPACE } from './paths.ts'
import { replaceFile } from './replace.ts'

const KEEP = 14
/** How people get in. An old copy must never let somebody back in who left. */
const SIGN_INS = ['member_logins', 'sessions', 'api_tokens', 'links', 'sign_in_steps', 'sign_in_tries']
const columnsIn = (copy: Database.Database, t: string) => (copy.pragma(`table_info(${t})`) as { name: string }[]).map(c => c.name)
/** Deleted rows stay in a file until something else is written there, so it is written anew. Somebody alone has none of it, and then nothing is done. */
function withoutSignIns(file: string) {
  const copy = new Database(file)
  try {
    const there = SIGN_INS.filter(t => columnsIn(copy, t).length)
    if (!['members', ...there].some(t => copy.prepare(`select 1 from ${t} limit 1`).get())) return
    for (const t of there) copy.exec(`delete from ${t}`)
    copy.exec('vacuum')
  } finally { copy.close() }
}
/**
 * Going back changes the records, and not who works here: whoever left since stays gone, whoever joined is still there, and what somebody may do is what it is
 * today. Nobody needs a new link for it. A copy from before there were teams has no place for any of this.
 */
function keepPeople(copy: Database.Database) {
  if (!columnsIn(copy, 'members').length) return
  copy.transaction(() => {
    const here = sqlite.prepare('select id from members').pluck().all()
    // Somebody who is not in the team at all today was only ever invited.
    copy.prepare(`update members set status = 'left' where id not in (select value from json_each(?))`).run(JSON.stringify(here))
    for (const t of ['members', 'audit', ...SIGN_INS]) {
      const known = columnsIn(copy, t)
      if (known.length) for (const row of sqlite.prepare(`select * from ${t}`).all() as Record<string, unknown>[]) {
        const names = Object.keys(row).filter(c => known.includes(c))
        copy.prepare(`insert or replace into ${t} (${names.map(n => `"${n}"`).join()}) values (${names.map(n => `@${n}`).join()})`).run(row)
      }
    }
    copy.exec(`update members set status = 'left', leaving = null where status = 'leaving'`)
    for (const row of sqlite.prepare(`select * from settings where key in ('held_logins', 'held_logins_taken')`).all()) copy.prepare('insert or replace into settings (key, value, secret, updated_at) values (@key, @value, @secret, @updated_at)').run(row)
  })()
}
export function keepDeletions(copy: Pick<Database.Database, 'exec' | 'prepare'>) {
  copy.exec(`delete from settings where ${TODAYS}`)
  for (const row of sqlite.prepare(`select * from settings where ${TODAYS}`).all()) copy.prepare('insert into settings (key, value, secret, updated_at) values (@key, @value, @secret, @updated_at)').run(row)
}
/** An online copy knows in there whether it is open and under which address. That is about now, whenever the backup is from. */
function keepPlace(copy: Database.Database) {
  if (!process.env.CRM_HOST) return
  copy.exec('create table if not exists host_state (key text primary key, value text not null)')
  for (const row of sqlite.prepare('select key, value from host_state').all()) copy.prepare('insert or replace into host_state (key, value) values (@key, @value)').run(row)
  for (const row of sqlite.prepare(`select * from settings where key = 'team_address'`).all()) copy.prepare('insert or replace into settings (key, value, secret, updated_at) values (@key, @value, @secret, @updated_at)').run(row)
}
export const listBackups = (dir = BACKUP_DIR) => fs.readdirSync(dir).filter(f => f.endsWith('.db')).sort().reverse().map(name => ({ name, size: fs.statSync(path.join(dir, name)).size, createdAt: fs.statSync(path.join(dir, name)).mtimeMs })).sort((a, b) => b.createdAt - a.createdAt)
let last: Promise<unknown> = Promise.resolve()
/** One after the other. Two in the same second would write into one file, and both would be gone. */
export function backupNow(of?: { db: string; backups: string }): Promise<string> { const mine = last.then(() => make(of), () => make(of)); last = mine; return mine }
async function make({ db, backups } = { db: '', backups: BACKUP_DIR }) {
  const second = `crm-${format(new Date(), 'yyyy-MM-dd-HH-mm-ss')}`
  let name = `${second}.db`
  for (let n = 2; fs.existsSync(path.join(backups, name)); n++) name = `${second}-${n}.db`
  const file = path.join(backups, name), from = db ? new Database(db) : sqlite
  try { await from.backup(file) } catch (err) {
    // Without any room SQLite cannot even begin, and only says that it could not open the file. Writing one says why.
    const probe = `${file}.try`
    try { fs.writeFileSync(probe, Buffer.alloc(1_000_000)) } finally { fs.rmSync(probe, { force: true }) }
    throw err
  } finally { if (db) from.close() }
  fs.chmodSync(file, 0o600)
  withoutSignIns(file)
  for (const old of listBackups(backups).slice(KEEP)) fs.rmSync(path.join(backups, old.name))
  return name
}
export async function backupIfDue() {
  const latest = listBackups()[0]
  if (!latest || Date.now() - latest.createdAt > 24 * 3_600_000) await backupNow()
}

/** The backup that takes the place of the data once nothing uses it any more. */
const NEXT = path.join(DATA_DIR, 'crm-next.db')
/** Windows cannot start a program in the place of a running one, so there you start the CRM yourself. The desktop app does it for you everywhere. */
const inApp = !!process.env.CRM_APP, startsAgain = !!WORKSPACE || inApp || process.platform !== 'win32'
export { startsAgain }
let waiting = false, anew = false
/** Goes back to a backup. So much of the data is in use that only a fresh start can do it. What is here now is saved first. */
export async function putBack(name: string) {
  const to = listBackups().find(b => b.name === name)
  if (!to) throw new AppError('That backup is not there any more', { status: 404, code: 'not_found' })
  // A copy, because saving what is here now can throw out the oldest one.
  fs.copyFileSync(path.join(BACKUP_DIR, name), NEXT)
  fs.chmodSync(NEXT, 0o600)
  try {
    refuseNewer(NEXT)
    const copy = new Database(NEXT)
    try { if (copy.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('damaged') } finally { copy.close() }
  } catch (err) {
    fs.rmSync(NEXT, { force: true })
    throw new AppError(/newer version/.test(String(err)) ? 'That backup is from a newer version of the CRM. Update the CRM first.' : 'That backup is damaged. Nothing was changed.')
  }
  const undo = await backupNow(), copy = new Database(NEXT)
  try { holdIn(copy, to, undo); keepPeople(copy); keepDeletions(copy); keepPlace(copy) } finally { copy.close() }
  waiting = true
  return { startsAgain }
}
/** Ends the way it does when you close it, and starts again, where the system lets it. */
export function startAnew() {
  anew = true
  setTimeout(() => process.emit('SIGTERM'), 100)
}
/** Right after the database was closed at the end. Online the host starts it again (host/online.ts). */
export function finishPutBack() {
  if (!waiting && !anew) return
  if (waiting) {
    for (const end of ['-wal', '-shm']) fs.rmSync(DB_FILE + end, { force: true })
    replaceFile(NEXT, DB_FILE)
  }
  if (!startsAgain && !process.env.CRM_HOST) console.log('Everything is in place. Start Homou again, the same way as before.')
  if (startsAgain && !WORKSPACE && !inApp && !process.env.CRM_HOST) process.execve!(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], process.env)
}
