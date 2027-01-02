import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, gt, isNull, lte } from 'drizzle-orm'
import { FIRST_ID } from '../../shared/team.ts'
import { db, tasks } from '../db/index.ts'
import { onDuty } from '../lib/duty.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { notify } from './activity.ts'
import { listAppointments } from './calendars.ts'
import { memberOf } from './members.ts'

const CHECKED = 'reminders_checked', AHEAD = 10 * 60_000
/** After a night asleep, what was due hours ago is on Home as overdue. Alerting about each one then would only be noise. */
const LATEST = 60 * 60_000
let checked: number | null = null
// Another computer may have told since, so what is saved counts.
onDuty(() => { checked = null })
/** Tells whoever it belongs to when a task comes due and shortly before an appointment. Each check covers the time since the last one, so everything is told once. */
export function remind(now = Date.now()) {
  const from = Math.max(checked ?? getSetting<number>(CHECKED) ?? now, now - LATEST)
  // Written down as 11:59 pm means "that day", without a time to be reminded at.
  const due = db.select().from(tasks).where(and(isNull(tasks.completedAt), gt(tasks.dueAt, from), lte(tasks.dueAt, now))).all().filter(t => { const at = new Date(t.dueAt!); return at.getHours() !== 23 || at.getMinutes() !== 59 })
  // One that is nobody's goes to whoever wrote it down.
  for (const t of due) notify(`Due now: ${t.title}`, { to: [t.assignedId ?? t.memberId ?? FIRST_ID], kind: 'task', body: t.description ?? undefined, link: `/tasks?open=${t.id}` })
  // Time blocked without a person needs no reminder.
  const soon = listAppointments({ after: Math.max(from + AHEAD, now), to: now + AHEAD + 1, upcoming: true }).filter(a => a.contactId)
  // Everybody reads the time where they are.
  for (const a of soon) for (const p of [a.assignedId ?? FIRST_ID, ...a.withIds].map(memberOf)) if (p) notify(`${a.title} starts at ${format(new TZDate(a.startAt, p.timezone ?? getAccount().timezone), 'h:mm a')}`, { to: [p.id], kind: 'soon', body: [a.contactName, a.location].filter(Boolean).join(' · ') || undefined, link: `/calendar?appointment=${a.id}` })
  if (due.length || soon.length) setSetting(CHECKED, now)
  checked = now
}
