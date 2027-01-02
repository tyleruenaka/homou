import { startOfDay } from 'date-fns'
import { and, asc, eq, gte, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import { resultId, TWIN, type CallCheck, type CallRow } from '../../shared/calls.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { Call, ContactView } from '../../shared/types.ts'
import { calls, db, tasks, withDeleted } from '../db/index.ts'
import { asCrm, currentActor, takingLong } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { getSetting } from '../lib/settings.ts'
import { openings, zonesOf } from '../lib/their-time.ts'
import { callProvider } from '../providers/call-provider.ts'
import { US_AND_CANADA } from '../providers/twilio-function.ts'
import { adder } from './assign.ts'
import { aiCallHeldBack } from './consent.ts'
import { dayEnd, hasTime } from './call-results.ts'
import { pickContacts } from './contact-bulk.ts'
import { silentNumbers } from './contacts.ts'
import { alone } from './members.ts'
import { createTask } from './tasks.ts'

/** The open call tasks are the list of people to call. Nothing else is kept: whoever was dealt with has no open task any more. */

/** The CRM's own line calls the US and Canada. From your own phone everything goes. */
export const lineCalls = (phone: string) => US_AND_CANADA.test(phone)
/** Nothing rings: there is no line, and either it is a sample person or practice mode is on. */
export const practiceCall = (contact: Pick<ContactView, 'sample'> | null | undefined, provider = callProvider()) => (provider ? !!provider.practice?.() : !!contact?.sample || getSetting('practice_mode') === true)

/** The window each person is on the phone in right now, and until when that counts if it is not heard of again. Nobody can be on two calls, and everybody on one of their own. */
const onCall = new Map<string, { tab: string; until: number }>()
const me = () => currentActor().by ?? FIRST_ID
/** Whether somebody is on the phone in the CRM right now. */
export const isTalking = (id: string) => (onCall.get(id)?.until ?? 0) > Date.now()
const LINE_HELD = 90_000
/** Said when a call begins and every few seconds while it goes on. */
export function holdLine(tab: string, on = true) {
  const now = Date.now(), mine = onCall.get(me())
  if (mine && mine.tab !== tab && mine.until > now) { if (on) throw new AppError('You are on a call in another window of the CRM. If you closed that one, try again in a minute', { status: 409, code: 'busy' }); return }
  if (on) onCall.set(me(), { tab, until: now + LINE_HELD }); else onCall.delete(me())
}
/** It goes on right now, in another window than this one: of the same person or of a teammate. */
function going(call: Pick<Call, 'status' | 'memberId'>, tab: string | undefined, now: number) {
  const who = call.memberId ?? FIRST_ID, on = onCall.get(who)
  return (call.status === 'ringing' || call.status === 'in_progress') && !!on && on.until > now && !(who === me() && on.tab === tab)
}

const other = (c: Pick<Call, 'direction' | 'fromNumber' | 'toNumber'>) => (c.direction === 'in' ? c.fromNumber : c.toNumber)
/** Numbers that turned out to belong to somebody else, as "contact number". Another result for that call takes it back. */
export function wrongNumbers(contactId?: string): Set<string> {
  const wrong = new Set<string>()
  for (const c of db.select({ contactId: calls.contactId, direction: calls.direction, fromNumber: calls.fromNumber, toNumber: calls.toNumber, outcome: calls.outcome }).from(calls).where(and(isNotNull(calls.outcome), contactId ? eq(calls.contactId, contactId) : undefined)).orderBy(asc(calls.startedAt)).all()) {
    const key = `${c.contactId} ${other(c)}`
    if (resultId(c.outcome) === 'wrong_number') wrong.add(key); else wrong.delete(key)
  }
  return wrong
}

type Who = { contact: ContactView; phone: string | null; out?: string; opensAt: number; zone: string; agreed: boolean; practice: boolean }
/** Whether each of these can be called now, by the same rules for a list, a window that asks first, and the call itself. `once`: in their order, and of two people with one number only the first one. */
function standing(people: ContactView[], now = Date.now(), once = false): Who[] {
  // Who said no and what rang today counts also when it was somebody the caller does not see.
  const provider = callProvider(), byAi = provider?.name === 'bluebox', wrong = asCrm(() => wrongNumbers()), silent = asCrm(() => silentNumbers('call')), opens = openings(now), later = (at: number) => (at > now ? at : 0), numbers = new Set<string>()
  // Also when it was somebody who was deleted since: that phone rang today.
  const today = new Map(asCrm(() => withDeleted(() => db.select().from(calls).where(and(eq(calls.direction, 'out'), gte(calls.startedAt, startOfDay(now).getTime()))).all())).map(c => [c.toNumber, c.contactId]))
  return people.map(contact => {
    const all = [contact.phone, ...contact.additionalPhones].filter(p => p != null), phone = all.find(p => !wrong.has(`${contact.id} ${p}`)) ?? null, zones = zonesOf(contact.timezone, phone)
    const twin = phone && numbers.has(phone), called = phone ? today.get(phone) : undefined, practice = practiceCall(contact, provider)
    const out = contact.dnd.all || contact.dnd.call ? 'Asked not to be called' : !all.length ? 'Without a phone number' : !phone ? 'With a wrong number' : contact.sample && !practice ? 'Made up, from the sample data' : provider && !provider.reaches(phone) ? 'With a number outside the US and Canada, which your line cannot call'
      : phone && silent.has(phone) ? 'With the number of somebody who asked not to be called' : once && twin ? TWIN : called && called !== contact.id ? 'With a number that was called today already' : byAi && !practice && (contact.custom.ai_call_consent !== 'yes' || aiCallHeldBack(contact.id, phone)) ? 'Never agreed to AI calls' : undefined
    if (phone && !out) numbers.add(phone)
    // With two clocks, the one that is in the way.
    return { contact, phone, out, opensAt: later(opens(zones)), zone: zones.find(z => opens([z]) > now) ?? zones[0], agreed: ['all', 'info', 'marketing'].includes(String(contact.custom.text_consent)), practice }
  })
}

/** Everybody with an open call task, soonest first. Somebody with two is there once, for each person who is to call them. `tab`: the window that asks. */
export function listCalls(taskIds?: string[], now = Date.now(), tab?: string): CallRow[] {
  const all = db.select().from(tasks).where(and(eq(tasks.type, 'call'), isNull(tasks.completedAt), taskIds ? inArray(tasks.id, taskIds) : undefined)).orderBy(asc(isNull(tasks.dueAt)), asc(tasks.dueAt), asc(tasks.createdAt)).all()
  const seen = new Set<string>(), once = new Set<string>(), solo = alone(), open = all.filter(t => { const key = `${t.contactId} ${solo || t.assignedId}`; if (!t.contactId) return true; if (once.has(key)) return false; once.add(key); return seen.add(t.contactId) })
  const who = new Map(standing(pickContacts([...seen]), now).map(w => [w.contact.id, w])), midnight = startOfDay(now).getTime()
  // Closed in the middle of a call and opened again the next morning, it still wants to know. So it looks back to the day each of them was due.
  const since = (t: (typeof open)[number]) => Math.max(t.createdAt, Math.min(midnight, t.dueAt ? startOfDay(t.dueAt).getTime() : midnight))
  const unsaid = Map.groupBy(db.select().from(calls).where(and(gte(calls.startedAt, open.reduce((first, t) => Math.min(first, since(t)), midnight)), isNull(calls.outcome))).orderBy(asc(calls.startedAt)).all().filter(c => c.direction === 'out' || c.status === 'completed' || c.status === 'in_progress')
    // How a teammate's call went is theirs to say. Only while it goes on nobody else calls.
    .filter(c => (c.memberId ?? FIRST_ID) === me() || going(c, tab, now)), c => c.contactId)
  return open.map((t): CallRow => {
    const w = who.get(t.contactId ?? ''), planned = t.dueAt && t.dueAt > now ? (hasTime(t.dueAt) ? t.dueAt : t.dueAt > dayEnd(now) ? startOfDay(t.dueAt).getTime() : undefined) : undefined
    if (!w) return { taskId: t.id, contactId: null, name: t.title, phone: null, out: 'Without a person on the task', opensAt: 0, zone: '', agreed: false, practice: false }
    const call = unsaid.get(t.contactId ?? '')?.findLast(c => c.startedAt >= since(t))
    return { taskId: t.id, contactId: t.contactId, name: w.contact.name, phone: w.phone, out: w.out, planned, opensAt: w.opensAt, zone: w.zone, agreed: w.agreed, practice: w.practice, ...(call && { call: { id: call.id, startedAt: call.startedAt, direction: call.direction, going: going(call, tab, now) } }) }
  })
}

/** What a list of calls may do and a single one by hand does not have to ask: not at night, not twice, not once it is dealt with. Returns the number. */
export function mayCall(taskId: string, again = false, now = Date.now()): { contactId: string; phone: string } {
  const row = listCalls(undefined, now).find(r => r.taskId === taskId)
  if (!row) throw new AppError('This call is done already', { status: 409, code: 'done' })
  if (row.out || !row.phone) throw new AppError(`${row.name} is left out: ${(row.out ?? 'Without a phone number').replace(/^./, c => c.toLowerCase())}`, { status: 409, code: 'left_out' })
  if (row.opensAt > now) throw new AppError(`It is too early or too late to call ${row.name}. It is ${new Date(now).toLocaleTimeString('en-US', { timeZone: row.zone, hour: 'numeric', minute: '2-digit' })} there`, { status: 409, code: 'night', data: { opensAt: row.opensAt } })
  if (row.call && !again) throw new AppError(`You were on the phone with ${row.name} already. Say how that went first`, { status: 409, code: 'called', data: row.call })
  return { contactId: row.contactId!, phone: row.phone }
}

/** Whom calling these people one by one would reach, and who is left out and why. `agreed`: only those who said yes to texts at some point. */
export function checkCalls(ids: string[], agreed = false, now = Date.now()): CallCheck {
  const all = standing(pickContacts([...new Set(ids)]), now, true), fine = all.filter(w => !w.out), ready = agreed ? fine.filter(w => w.agreed) : fine, later = ready.filter(w => w.opensAt > now), why = Map.groupBy(all.filter(w => w.out), w => w.out!)
  return {
    ready: ready.map(w => w.contact.id), unasked: fine.filter(w => !w.agreed).length, wait: later.length ? { count: later.length, first: Math.min(...later.map(w => w.opensAt)) } : null,
    left: [...why].map(([why, some]) => ({ why, count: some.length })).sort((a, b) => b.count - a.count), practice: ready.filter(w => w.practice).length,
  }
}
/** The calls to these that are open already. One that a teammate is to make stays theirs. */
function openTasks(ids: string[]) {
  const wanted = new Set(ids), { by } = currentActor()
  return new Map(db.select({ id: tasks.id, contactId: tasks.contactId }).from(tasks).where(and(eq(tasks.type, 'call'), isNull(tasks.completedAt), isNotNull(tasks.contactId), by ? or(eq(tasks.assignedId, by), isNull(tasks.assignedId)) : undefined)).orderBy(asc(tasks.dueAt)).all().filter(t => wanted.has(t.contactId!)).toReversed().map(t => [t.contactId!, t.id]))
}
/** Puts them on the list of calls for today, each of them once. Whoever is on it already stays as they are. */
export const addCalls = (ids: string[]): Promise<{ taskIds: string[]; added: number }> => takingLong(async () => {
  const { ready } = checkCalls(ids), open = openTasks(ready), names = new Map(pickContacts(ready).map(c => [c.id, c.name])), fresh = ready.filter(id => !open.has(id)), dueAt = dayEnd(Date.now())
  if (!ready.length) throw new AppError('None of them can be called')
  db.transaction(() => { for (const contactId of fresh) open.set(contactId, createTask({ title: `Call ${names.get(contactId)}`, type: 'call', contactId, dueAt, assignedId: adder() }).id) })
  return { taskIds: ready.map(id => open.get(id)!), added: fresh.length }
})
export const wrongNumberText = (phone: string, name: string, so = '') => `${formatPhone(phone)} is marked as a wrong number for ${name}${so}. Change the number, or what you said about that call`
