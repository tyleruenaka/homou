import { isDeepStrictEqual } from 'node:util'
import { eq } from 'drizzle-orm'
import type { z } from 'zod'
import type { BookingReminders, ReminderChannel } from '../../shared/booking.ts'
import type { remindersInput } from '../../shared/inputs.ts'
import type { Calendar, WorkflowGraph, WorkflowStep } from '../../shared/types.ts'
import { ANY_VALUE, DEFAULT_WORKFLOW_SETTINGS, durationMs, newStep, newTrigger, stepDef, type Duration } from '../../shared/workflows.ts'
import { db, workflows } from '../db/index.ts'
import { runAs } from '../lib/bus.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { getCalendar, listAppointments } from '../services/calendars.ts'
import { enrollAs, stopRuns } from './engine.ts'
import { getVersion, getWorkflow } from './runs.ts'
import { createWorkflow, publish, saveWorkflow, unpublish } from './store.ts'
import { sayDuration } from './time.ts'

/**
 * "Remind people before" in the booking settings. It is an ordinary workflow, so whatever it cannot say there can be changed in
 * the workflow itself. Only which workflow belongs to which type is kept here.
 */
const KEY = 'booking_reminders'

const longest = (a: Duration, b: Duration) => durationMs(b) - durationMs(a)
const same = (a: Duration, b: Duration) => durationMs(a) === durationMs(b)
const DAY = 86_400_000
function stepsFor(channel: ReminderChannel, before: Duration[]): WorkflowStep[] {
  const make = (type: string, n: number, name: string, config: Record<string, unknown>) => { const s = newStep({ triggers: [], steps: [] }, type); return { ...s, id: `${type}_${n}`, name, config: { ...s.config, ...config } } }
  return before.toSorted(longest).flatMap((offset, i) => {
    const soon = durationMs(offset) < DAY / 2, said = sayDuration(offset), n = i + 1
    return [
      { ...make('wait', n, `Until ${said} before`, { mode: 'appointment', direction: 'before', offset, ifPassed: 'skip' }) },
      ...(channel === 'email' ? [] : [make('send_sms', n, `Text, ${said} before`, { body: soon ? 'See you at {{appointment.guest_time}}, {{contact.first_name | there}}!' : 'Hi {{contact.first_name | there}}, a reminder of our appointment on {{appointment.guest_date}} at {{appointment.guest_time}}. Reply here if you need another time.' })]),
      ...(channel === 'sms' ? [] : [make('send_email', n, `Email, ${said} before`, { subject: 'Reminder: {{calendar.name}}, {{appointment.guest_date}} at {{appointment.guest_time}}', html: '<p>Hi {{contact.first_name | there}},</p><p>A quick reminder of our appointment on {{appointment.guest_date}} at {{appointment.guest_time}}.</p><p>{{appointment.meeting_location}}</p><p>If you need another time, just reply to this email.</p>' })]),
    ]
  })
}
/** Whoever has to be confirmed first is only reminded once that is done. */
const graphFor = (cal: Pick<Calendar, 'id'>, channel: ReminderChannel, before: Duration[]): WorkflowGraph => {
  const on = (type: string, id: string, config: Record<string, unknown>, filters?: WorkflowGraph['triggers'][number]['filters']) => { const t = newTrigger(type); return { ...t, id, config: { ...t.config, ...config }, ...(filters && { filters }) } }
  const confirmed = { match: 'all' as const, conditions: [{ field: 'appointment.status', op: 'is' as const, value: 'confirmed' }] }
  return { triggers: [on('appointment_booked', 't_1', { calendarId: cal.id }, confirmed), on('appointment_moved', 't_2', { calendarId: cal.id }, confirmed), on('appointment_status', 't_3', { calendarId: cal.id, status: 'confirmed' })], steps: stepsFor(channel, before) }
}
/** What the switches would have to say to get these steps. Null when they were changed beyond that. Wording may differ. */
function readSteps(graph: WorkflowGraph): Pick<BookingReminders, 'channel' | 'before'> | null {
  const before: Duration[] = [], kinds = new Set<string>()
  let last = ''
  for (const s of graph.steps) {
    if (s.disabled) return null
    if (s.type === 'wait') { if (last === 'wait' || s.config.mode !== 'appointment' || s.config.direction !== 'before' || !s.config.offset) return null; before.push(s.config.offset) }
    else if (s.type === 'send_sms' || s.type === 'send_email') { if (!last || s.type === last) return null; kinds.add(s.type) }
    else return null
    last = s.type
  }
  if (!before.length || last === 'wait') return null
  const channel = kinds.size > 1 ? 'both' : kinds.has('send_sms') ? 'sms' : 'email'
  return isDeepStrictEqual(stepsFor(channel, before).map(s => s.type), graph.steps.map(s => s.type)) ? { channel, before } : null
}

const mine = (calendarId: string) => { const id = getSetting<Record<string, string>>(KEY)?.[calendarId]; return id ? db.select().from(workflows).where(eq(workflows.id, id)).get() : undefined }
/** Other live workflows that wait for a time before these appointments, so that nobody is reminded twice without the owner knowing. */
function others(calendarId: string, own?: string) {
  return db.select().from(workflows).where(eq(workflows.status, 'published')).all().filter(w => {
    const graph = w.id !== own && w.versionId ? getVersion(w.versionId)?.graph : undefined
    return graph?.triggers.some(t => t.type === 'appointment_booked' && (!t.config.calendarId || t.config.calendarId === ANY_VALUE || t.config.calendarId === calendarId)) && graph.steps.some(s => s.type === 'wait' && s.config.mode === 'appointment' && s.config.direction !== 'after')
  }).map(w => ({ id: w.id, name: w.name }))
}
export function getReminders(calendarId: string): BookingReminders {
  getCalendar(calendarId)
  const w = mine(calendarId), read = w && readSteps(w.draft)
  return { on: w?.status === 'published', workflow: w ? { id: w.id, name: w.name } : null, changed: !!w && !read, channel: read?.channel ?? 'email', before: read?.before ?? [{ amount: 1, unit: 'days' }, { amount: 1, unit: 'hours' }], others: others(calendarId, w?.id) }
}
export function setReminders(calendarId: string, input: z.infer<typeof remindersInput>): BookingReminders {
  const cal = getCalendar(calendarId), now = getReminders(calendarId), on = input.on ?? now.on
  const channel = input.channel ?? now.channel, before = (input.before ?? now.before).filter((d, i, all) => all.findIndex(x => same(x, d)) === i)
  // Steps the owner rewrote are only replaced when they pick something here again.
  const again = !now.workflow || !!input.channel || !!input.before
  let id = now.workflow?.id
  if (!id) {
    id = createWorkflow({ name: `Reminders for ${cal.name}`, description: 'Reminds people before an appointment. Made in the booking settings, and yours to change.', graph: graphFor(cal, channel, before), settings: { ...DEFAULT_WORKFLOW_SETTINGS, allowReentry: true, stopOnResponse: false, window: null } }).id
    setSetting(KEY, { ...getSetting<Record<string, string>>(KEY), [cal.id]: id })
  } else if (again) saveWorkflow(id, { graph: keepWords(getWorkflow(id).draft, graphFor(cal, channel, before)) })
  if (!on) { if (now.on) unpublish(id, true); return getReminders(calendarId) }
  const from = getWorkflow(id).versionId
  publish(id)
  if (!now.on || getWorkflow(id).versionId !== from) startOver(cal.id, id)
  return getReminders(calendarId)
}
/** Another time or channel must not throw away words the owner wrote for the ones that stay. */
function keepWords(old: WorkflowGraph, next: WorkflowGraph): WorkflowGraph {
  const said = new Map<string, WorkflowStep['config']>()
  let at = 0
  for (const s of old.steps) { if (s.type === 'wait') at = durationMs(s.config.offset); else said.set(`${s.type} ${at}`, s.config) }
  at = 0
  return { ...next, steps: next.steps.map(s => { if (s.type === 'wait') { at = durationMs(s.config.offset); return s } return { ...s, config: said.get(`${s.type} ${at}`) ?? s.config } }) }
}
/** Appointments that are booked already get the reminders as they are now. What is over by then is skipped, so nobody hears the same twice. */
function startOver(calendarId: string, workflowId: string) {
  const wf = getWorkflow(workflowId)
  stopRuns(r => r.workflowId === workflowId, 'The reminders were changed')
  runAs({ actor: 'workflow', depth: 0 }, () => {
    for (const a of listAppointments({ calendarId, upcoming: true })) if (a.contactId && a.status === 'confirmed' && a.startAt > Date.now()) enrollAs(wf, { contactId: a.contactId, appointmentId: a.id, opportunityId: a.opportunityId }, { type: 'appointment_booked', label: 'Appointment booked' })
  })
}
