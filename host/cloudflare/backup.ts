import Database from './sqlite.ts'
import { place } from './place.ts'
import { DIR, headOf, plan, type Head } from './restore.ts'
import * as shelf from './shelf.ts'
import { DATA } from '../../server/db/update.ts'
import { aboutOf, readPart, START, type Cursor } from '../../server/host/pack.ts'
import { AppError } from '../../server/lib/errors.ts'
import { holdIn } from '../../server/lib/hold.ts'

/**
 * Takes the place of server/lib/backup.ts. There is no second database to copy into, so a copy is a file on the shelf, in the same parts the CRM moves in. It helps when
 * something was deleted or changed by mistake. Against the loss of the account there is the download, and Cloudflare itself can go back 30 days.
 */
const KEEP = 14
/** Read in one go, so nothing can change in the middle. That must not take longer than an object may be busy. */
const MOST = 150_000_000
const plainly = () => new Database() as unknown as import('better-sqlite3').Database
export const listBackups = () => shelf.list(DIR).map(name => ({ name, size: shelf.size(name, DIR)!, createdAt: shelf.row(`${DIR}/${name}`)!.mtime })).sort((a, b) => b.createdAt - a.createdAt)
export async function backupNow() {
  if (place.storage.sql.databaseSize > MOST) throw new AppError('Your CRM is too large to keep copies of itself online. Download a copy instead.')
  const db = plainly(), now = new Date(), two = (n: number) => String(n).padStart(2, '0'), at = `crm-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`
  // The one it goes back to may be from the same second.
  let name = `${at}.copy`
  for (let n = 2; shelf.size(name, DIR) !== null; n++) name = `${at}-${n}.copy`
  const parts: Buffer[] = []
  for (let next: Cursor | null = START; next && 't' in next;) { const part = readPart(db, next); if (part.body[0] !== 82) break; parts.push(part.body); next = part.next }
  let from = 0
  for (const body of [Buffer.from(`${JSON.stringify({ about: aboutOf(db), parts: parts.map(p => p.length) } satisfies Head)}\n`), ...parts]) { shelf.write(name, from, body, DIR); from += body.length }
  for (const old of listBackups().slice(KEEP)) shelf.remove(old.name, DIR)
  return name
}
export async function backupIfDue() {
  const [latest] = listBackups()
  if ((!latest || Date.now() - latest.createdAt > 86_400_000) && place.storage.sql.databaseSize <= MOST) await backupNow()
}
/** What is here now is saved first. The object starts anew for it (restore.ts). */
export async function putBack(name: string) {
  const to = listBackups().find(b => b.name === name)
  if (!to) throw new AppError('That backup is not there any more', { status: 404, code: 'not_found' })
  if (headOf(name).head.about.data > DATA) throw new AppError('That backup is from a newer version of the CRM. Update the CRM first.')
  const undo = await backupNow(), hold: unknown[][] = []
  holdIn({ prepare: () => ({ run: (...values: unknown[]) => hold.push(values) }) } as never, to, undo)
  plan(name, hold)
  startAnew()
  return { startsAgain: true }
}
export const startsAgain = true, keepDeletions = () => {}
export const startAnew = () => { setTimeout(place.restart, 500) }
export const finishPutBack = () => {}
