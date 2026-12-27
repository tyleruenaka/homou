import { FREE, type HostUsage } from '../../shared/host.ts'
import * as outside from './outside.ts'
import { place } from './place.ts'
import { ask } from './shelf.ts'

type Count = Record<keyof typeof FREE, number>
const DAY = 86_400_000, KINDS = Object.keys(FREE) as (keyof Count)[], shareOf = (c: Count) => Math.max(...KINDS.map(k => c[k] / FREE[k]))
const today = () => Math.floor(Date.now() / DAY), NONE: Count = { read: 0, written: 0, requests: 0 }
ask('create table if not exists host_usage (day integer primary key, read integer not null, written integer not null, requests integer not null)')
const days = new Map(ask('select * from host_usage where day > ?', today() - 7).map(({ day, ...c }) => [day as number, c as Count]))
let day = today(), now = { ...NONE, ...days.get(day) }, saved = { ...now }

const before = place.meter
place.meter = (sql, cursor) => { before?.(sql, cursor); now.read += cursor.rowsRead; now.written += cursor.rowsWritten }
function save() {
  saved = { ...now }
  days.set(day, saved)
  try {
    ask('insert or replace into host_usage values (?, ?, ?, ?)', day, now.read, now.written, now.requests)
    ask('delete from host_usage where day <= ?', day - 7)
  } catch { }
}
export function again(written = 0) {
  outside.again()
  if (today() !== day) { save(); day = today(); now = { ...NONE }; saved = { ...NONE } }
  now.requests++
  now.written += written
  if (KINDS.some(k => now[k] - saved[k] >= FREE[k] / 100)) save()
}
export function usage(): HostUsage | null {
  if (process.env.CRM_PLAN === 'paid' || shareOf(now) > 1.5 || [...days].some(([d, c]) => d > today() - 7 && shareOf(c) > 1.5)) return null
  return { share: today() === day ? Math.min(1, shareOf(now)) : 0, until: (today() + 1) * DAY }
}
