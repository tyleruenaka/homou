import { randomBytes } from 'node:crypto'
import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, notInArray, sql } from 'drizzle-orm'
import { CALL, DEFAULT_BOOKING, isMeetLink, MEET, teamOfOne, waitsForMeet, type BookingSettings } from '../../shared/booking.ts'
import type { BookingRules } from '../../shared/inputs.ts'
import { dayOffOn, notWorking, openSlots, openWith, type Booked, type Busy, type Seat, type SlotRules, type Turn, type WorkHours } from '../../shared/slots.ts'
import { FIRST_ID, type CalendarTeam, type Share } from '../../shared/team.ts'
import type { Appointment, AppointmentView, Availability, Calendar, DayKey, GoogleEvent } from '../../shared/types.ts'
import { activities, appointments, calendars, contacts, db, googleCalendars, googleEvents, mailboxes, turns, withDeleted } from '../db/index.ts'
import { asCrm, changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { render } from '../lib/merge.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { heldBefore, undoWindow } from '../lib/undo.ts'
import { forgetActivity, logActivity, notify } from './activity.ts'
import { adder, letFollowersGo } from './assign.ts'
import { findContact, touchContact } from './contacts.ts'
import { buildContext, inWords, personRecord } from './context.ts'
import { slug } from './fields.ts'
import { alone, isAway, isHere, memberOf, nameOf, sharesOf, team, who as whom, whoseOnly, type Person } from './members.ts'
import { inOrder } from './search.ts'
import { nextPerson } from './turns.ts'

export const WEEKDAYS_9_TO_5: Availability = Object.fromEntries((['mon', 'tue', 'wed', 'thu', 'fri'] as DayKey[]).map(d => [d, [{ start: '09:00', end: '17:00' }]]))
const MINUTE = 60_000

export const listCalendars = () => db.select().from(calendars).orderBy(asc(calendars.createdAt)).all()
export function getCalendar(id: string): Calendar {
  const row = db.select().from(calendars).where(eq(calendars.id, id)).get()
  if (!row) throw notFound('Calendar')
  return row
}
function checkHours(hours: Availability | undefined) {
  if (Object.values(hours ?? {}).flat().some(r => r.end <= r.start)) throw new AppError('Closing time must be after the start time')
}
/** Somebody has to be in it who is in the team. One teammate is one, whoever else was ticked before. */
function checkTeam(t: CalendarTeam): CalendarTeam {
  if (t.people === 'everyone') return t.mode === 'one' ? { ...t, mode: 'shared' } : t
  const here = new Set(team().filter(p => p.status !== 'left' && p.status !== 'leaving').map(p => p.id)), people = t.people.filter(p => here.has(p.id))
  if (!people.length) throw new AppError('Choose who it is with')
  return { ...t, people: t.mode === 'one' ? people.slice(0, 1) : people }
}
export function createCalendar(input: Partial<Calendar> & { name: string }) {
  if (!input.name.trim()) throw new AppError('Calendar needs a name')
  checkHours(input.availability)
  const base = slug(input.slug || input.name).replaceAll('_', '-') || 'calendar'
  const taken = new Set(listCalendars().map(c => c.slug))
  let unique = base
  for (let n = 2; taken.has(unique); n++) unique = `${base}-${n}`
  // Without a team it is with the first person, so whoever else makes one says so.
  const { by } = currentActor(), whose = input.team ? { team: checkTeam(input.team) } : by && by !== FIRST_ID && !alone() ? { team: teamOfOne(by) } : {}
  const row = db.insert(calendars).values({ availability: WEEKDAYS_9_TO_5, ...input, ...whose, slug: unique }).returning().get()
  changed('calendars')
  return row
}
const forgetTurns = (id: string) => db.delete(turns).where(eq(turns.listId, `calendar/${id}`)).run()
export function updateCalendar(id: string, patch: Partial<Calendar>) {
  checkHours(patch.availability)
  // Only what changed is sent, so two quick changes do not undo each other.
  const values = { ...patch, ...(patch.booking && { booking: { ...getCalendar(id).booking, ...patch.booking } }) }
  if (patch.slug !== undefined) {
    values.slug = slug(patch.slug).replaceAll('_', '-')
    if (!values.slug) throw new AppError('Use letters or numbers for the address')
    if (listCalendars().some(c => c.id !== id && c.slug === values.slug)) throw new AppError(`"${values.slug}" is already the address of another type`, { status: 409, code: 'taken' })
  }
  if (patch.team) {
    values.team = checkTeam(patch.team)
    // Whoever got more or less than the others so far says nothing about new shares.
    const { team: old } = getCalendar(id)
    if (old?.shareBy !== values.team.shareBy || JSON.stringify(old.people) !== JSON.stringify(values.team.people)) forgetTurns(id)
  }
  if (patch.googleCalendarId && !db.select().from(googleCalendars).where(and(eq(googleCalendars.id, patch.googleCalendarId), eq(googleCalendars.canWrite, true))).get()) throw new AppError('Google does not let you add events to that calendar')
  const row = db.update(calendars).set(values).where(eq(calendars.id, id)).returning().get()
  if (!row) throw notFound('Calendar')
  changed('calendars', 'appointments')
  return row
}
export function deleteCalendar(id: string) {
  if (listCalendars().length <= 1) throw new AppError('Keep at least one calendar')
  const upcoming = listAppointments({ calendarId: id, upcoming: true }).length
  // Deleting the type deletes its appointments, and nobody would be told about the upcoming ones.
  if (upcoming) throw new AppError(`This type has ${upcoming} upcoming appointment${upcoming === 1 ? '' : 's'}. Move or cancel ${upcoming === 1 ? 'it' : 'them'} first, or turn the type off.`, { status: 409, code: 'in_use' })
  // Somebody who was deleted may be back before theirs. It goes to another type, because nobody sees it here to move it.
  const theirs = withDeleted(() => listAppointments({ calendarId: id, upcoming: true })).map(a => a.id)
  if (theirs.length) db.update(appointments).set({ calendarId: listCalendars().find(c => c.id !== id)!.id }).where(inArray(appointments.id, theirs)).run()
  db.delete(calendars).where(eq(calendars.id, id)).run()
  forgetTurns(id)
  const { [id]: _, ...dailyLimits } = getBookingRules().dailyLimits
  saveBookingRules({ dailyLimits, ...(getSetting('primary_calendar') === id && { defaultId: listCalendars()[0].id }) })
}

/** Rules that are not part of one calendar row: days off for every type, and the most people a type takes in a day. */
const savedRules = (): Omit<BookingRules, 'defaultId'> => ({ daysOff: [], dailyLimits: {}, listPage: false, ...getSetting<Partial<BookingRules>>('booking_rules') })
/** `people`: when each of the team works, for the calendar. Left out while you work alone. */
export const getBookingRules = (): Omit<BookingRules, 'defaultId'> & { people?: Record<string, WorkHours> } => ({ ...savedRules(), ...(!alone() && { people: Object.fromEntries(team().filter(isHere).map(p => [p.id, workHours(p)])) }) })
export function saveBookingRules({ defaultId, ...patch }: Partial<BookingRules>) {
  if (defaultId) setSetting('primary_calendar', getCalendar(defaultId).id)
  setSetting('booking_rules', { ...savedRules(), ...patch })
  changed('calendars', 'appointments')
}

export const DEAD: Appointment['status'][] = ['cancelled', 'invalid']
/** The main calendar of the main Google account. Its events and appointments carry no calendar id. */
export const MAIN_CALENDAR = 'main/primary'
export const listGoogleCalendars = () => db.select().from(googleCalendars).orderBy(desc(googleCalendars.primary), inOrder(googleCalendars.name)).all()
/** An event outside the main calendar is kept as "calendar#event", because an invitation has the same id in every calendar it is in. */
const eventId = (rowId: string) => rowId.slice(rowId.lastIndexOf('#') + 1)
/** Google ids of our own appointments, so their copies in Google are not counted twice. */
const mirroredIds = () => new Set(asCrm(() => withDeleted(() => db.select({ id: appointments.googleEventId }).from(appointments).where(sql`${appointments.googleEventId} is not null`).all())).map(r => r.id!))
export function busyEvents(from: number, to: number): GoogleEvent[] {
  const mirrored = mirroredIds()
  return db.select().from(googleEvents).where(and(lt(googleEvents.startAt, to), gt(googleEvents.endAt, from), eq(googleEvents.busy, true))).all().filter(e => !mirrored.has(eventId(e.id)))
}
/** Whose each Google account is. Null: the team's, and as long as you work alone all of them are. */
export const accountOwners = () => { const all = new Map(db.select({ id: mailboxes.id, who: mailboxes.memberId }).from(mailboxes).all().map(m => [m.id, m.who])); return (accountId: string) => all.get(accountId) ?? null }
const accountOf = (googleCalendarId: string) => googleCalendarId.split('/')[0]
/** The Google calendars that block times for a type. Null is all of them. Choices that are all gone count as none made, so nobody is booked twice because of it. */
export function conflictsOf(cal: Pick<Calendar, 'conflictIds'>) {
  if (!cal.conflictIds?.length) return cal.conflictIds
  const known = listGoogleCalendars().map(g => g.id).filter(id => cal.conflictIds!.includes(id))
  return known.length ? known : null
}
/** The same for one of the team. "All" is all of theirs, and so is a choice in which none of theirs is. One of the team's that was chosen counts for everybody. */
export function conflictsFor(cal: Pick<Calendar, 'conflictIds'>, memberId: string): string[] {
  const chosen = cal.conflictIds, ownerOf = accountOwners(), all = listGoogleCalendars(), ids = [...new Set([MAIN_CALENDAR, ...all.map(g => g.id)])], off = new Set(all.filter(g => !g.on).map(g => g.id))
  if (chosen && !chosen.length) return []
  const own = ids.filter(id => { const who = ownerOf(accountOf(id)); return who === memberId || (who === null && memberId === FIRST_ID) }), picked = own.filter(id => chosen?.includes(id))
  return [...new Set([...(picked.length ? picked : own.filter(id => !off.has(id))), ...ids.filter(id => chosen?.includes(id) && ownerOf(accountOf(id)) === null)])]
}

export function slotRules(cal: Calendar): SlotRules {
  const { daysOff, dailyLimits } = getBookingRules()
  const { id, durationMin, intervalMin, bufferBeforeMin, bufferAfterMin, minNoticeMin, maxDaysAhead, perSlot, availability } = cal
  // Google Calendar is read a good year ahead. Later than that nobody knows what is taken.
  return { id, timezone: getAccount().timezone, durationMin, intervalMin, bufferBeforeMin, bufferAfterMin, minNoticeMin, maxDaysAhead: Math.min(maxDaysAhead, 365), perSlot, availability, daysOff: daysOff.map(d => ({ from: d.from, to: d.to })), dailyLimit: dailyLimits[id] ?? null }
}
/** Everybody of the team who is in it. What nobody has is from before there was a team, or was left to the first person. */
export const peopleIn = (a: Pick<Appointment, 'assignedId' | 'withIds'>) => [...new Set([a.assignedId ?? FIRST_ID, ...a.withIds])]
/** Everything that takes up time, of every type, with the free time each wants around it, and who of the team is in it. */
export function bookedTimes(from: number, to: number, ignoreId?: string): (Booked & { appt: Appointment; who: string[] })[] {
  const types = new Map(listCalendars().map(c => [c.id, c]))
  return db.select().from(appointments).where(and(lt(appointments.startAt, to), gt(appointments.endAt, from), notInArray(appointments.status, DEAD), ignoreId ? ne(appointments.id, ignoreId) : undefined)).all()
    .map(appt => ({ appt, who: peopleIn(appt), calendarId: appt.calendarId, startAt: appt.startAt, endAt: appt.endAt, person: !!appt.contactId, beforeMin: types.get(appt.calendarId)!.bufferBeforeMin, afterMin: types.get(appt.calendarId)!.bufferAfterMin }))
}
/** Nobody chose: the first person, as before there was a team. */
export const teamOf = (cal: Pick<Calendar, 'team'>): CalendarTeam => cal.team ?? teamOfOne(FIRST_ID)
/** Who a type is with, and how much each gets. Without those who are paused or gone. */
export function hostsOf(cal: Pick<Calendar, 'team'>): Share[] {
  const here = new Set(team().filter(isHere).map(p => p.id))
  return sharesOf(teamOf(cal).people).filter(s => here.has(s.id))
}
export const workHours = (p: Person): WorkHours => ({ timezone: p.timezone ?? getAccount().timezone, hours: p.hours, off: p.daysOff, awayUntil: p.awayUntil })
/** What is in the way of each of these people: what is in their calendars, and when they do not work. `but`: the id of an event at Google that does not count. */
export function seatsOf(cal: Calendar, ids: string[], from: number, to: number, but?: string): Seat[] {
  const busy = busyEvents(from, to).filter(e => !but || !e.id.endsWith(but))
  return ids.map(id => { const only = conflictsFor(cal, id), p = memberOf(id)!; return { id, busy: [...busy.filter(e => only.includes(e.calendarId ?? MAIN_CALENDAR)), ...notWorking(workHours(p), from, to, cal)], own: workHours(p) } })
}
type Asked = { ignoreId?: string; /** Only when these of the team have time, all of them, whoever the type is with. */ who?: string[] }
/**
 * Open start times between two moments, and who of the team has time at each. Google events that are marked busy count as taken. It is the same for whoever asks: a time
 * is also taken by a meeting they do not see. Alone nobody is named, and everything there is counts.
 */
export const openTimes = (calendarId: string, from: number, to: number, { ignoreId, who }: Asked = {}): Map<number, string[]> => asCrm(() => {
  const cal = getCalendar(calendarId)
  if (!cal.active && !ignoreId) return new Map()
  const now = Date.now(), pad = 2 * 1440 * MINUTE
  const start = Math.max(from, now) - pad, end = Math.min(to, now + cal.maxDaysAhead * 1440 * MINUTE) + pad
  const booked = bookedTimes(start, end, ignoreId)
  if (alone()) {
    const only = conflictsOf(cal), busy = busyEvents(start, end).filter(e => !only || only.includes(e.calendarId ?? MAIN_CALENDAR))
    return new Map(openSlots(slotRules(cal), { booked, busy }, from, to, now).map(s => [s, []]))
  }
  const ids = who?.filter(memberOf) ?? hostsOf(cal).map(h => h.id)
  return openWith(slotRules(cal), seatsOf(cal, ids, start, end), !!who || teamOf(cal).mode === 'together', booked, from, to, now)
})
/** `who`: ids with commas, for only what these of the team have open. */
export const freeSlots = (calendarId: string, from: number, to: number, ignoreId?: string, who?: string): number[] => [...openTimes(calendarId, from, to, { ignoreId, who: who?.split(',') }).keys()]

const overlaps = (t: Busy) => (b: Busy) => b.startAt < t.endAt && b.endAt > t.startAt
/** Whether somebody has nothing else on and works then, whatever the hours of the type are. */
function hasTime(cal: Calendar, id: string, t: Busy) {
  const plain = { ...cal, bufferBeforeMin: 0, bufferAfterMin: 0 }
  return !bookedTimes(t.startAt, t.endAt).some(b => b.who.includes(id) && overlaps(t)(b)) && !seatsOf(plain, [id], t.startAt, t.endAt)[0].busy.some(overlaps(t))
}
/** How often each of a type had their turn, for the page. Whoever is new stands level with the one who had the fewest. */
export function standings(cal: Calendar): Turn[] {
  const rows = new Map(db.select().from(turns).where(eq(turns.listId, `calendar/${cal.id}`)).all().map(t => [t.memberId, t])), hosts = hostsOf(cal), known = hosts.filter(h => rows.has(h.id) && h.share > 0)
  const least = known.length ? Math.min(...known.map(h => rows.get(h.id)!.given / h.share)) : 0
  return hosts.map(h => ({ id: h.id, share: h.share, priority: h.priority ?? 2, given: rows.get(h.id)?.given ?? Math.floor(least * h.share), at: rows.get(h.id)?.lastAt ?? 0 }))
}
/**
 * Who of the team a new appointment is with. It takes the turn of whoever gets it, so call it in the transaction that books. `asked`: whom the booking page or somebody chose.
 * With `firm` it stays with them, otherwise the contact's own person comes first where the type says so.
 */
export function pickHosts(cal: Calendar, t: Busy, { contactId, asked, firm }: { contactId?: string | null; asked?: string | null; firm?: boolean } = {}): Pick<Appointment, 'assignedId' | 'withIds'> {
  const hosts = hostsOf(cal), { mode, assignedFirst, shareBy } = teamOf(cal)
  if (mode !== 'shared') return { assignedId: hosts[0]?.id ?? null, withIds: mode === 'together' ? hosts.slice(1).map(h => h.id) : [] }
  return asCrm(() => {
    const open = openTimes(cal.id, t.startAt, t.startAt).get(t.startAt), free = open ?? hosts.filter(h => hasTime(cal, h.id, t)).map(h => h.id)
    const own = assignedFirst && contactId ? db.select({ id: contacts.assignedId }).from(contacts).where(eq(contacts.id, contactId)).get()?.id : null
    const known = asked && hosts.some(h => h.id === asked) ? asked : null, first = firm ? known : (own && free.includes(own) ? own : null) ?? known
    const turn = (can?: (id: string) => boolean) => nextPerson(`calendar/${cal.id}`, hosts, { by: shareBy, away: id => isAway(memberOf(id)!, t.startAt) && id !== first, can })
    // Nobody has time any more, and somebody has to hear of it.
    if (first) turn(id => id === first)
    return { assignedId: first ?? turn(id => free.includes(id)) ?? turn() ?? hosts[0]?.id ?? null, withIds: [] }
  })
}
/** Where one of the team meets people, when that is another place than the type says. */
export const placeOf = (cal: Pick<Calendar, 'team'>, memberId: string | null) => (cal.team && cal.team.people !== 'everyone' && cal.team.people.find(p => p.id === memberId)?.place?.trim()) || null
export const whereFor = (cal: Calendar, memberId: string | null) => placeOf(cal, memberId) ?? { google_meet: MEET, phone: CALL, custom: cal.locationValue }[cal.locationType]
/** The place once somebody else has it: theirs, unless another one was chosen for this appointment. */
export function placeWith(cal: Calendar, location: string | null, from: string | null, to: string | null) {
  const was = whereFor(cal, from), now = whereFor(cal, to)
  return was !== now && (isMeetLink(location) && was === MEET ? MEET : location || null) === was ? now : location
}
/** Why this time is not offered: what is in the way for each teammate of this type, or null for whoever is free. What is in somebody's own calendar is only ever "Busy". */
export function whyTaken(calendarId: string, at: number): { memberId: string; why: string | null }[] {
  const cal = getCalendar(calendarId), rules = slotRules(cal), zone = rules.timezone, t = { startAt: at, endAt: at + cal.durationMin * MINUTE }, now = Date.now(), pad = 2 * 1440 * MINUTE
  const wide = { startAt: t.startAt - cal.bufferBeforeMin * MINUTE, endAt: t.endAt + cal.bufferAfterMin * MINUTE }, say = (ms: number) => format(new TZDate(ms, zone), 'h:mm a')
  const all = asCrm(() => bookedTimes(at - pad, at + pad)), day = format(new TZDate(at, zone), 'yyyy-MM-dd')
  const ofType = all.filter(b => b.calendarId === cal.id && b.person && format(new TZDate(b.startAt, zone), 'yyyy-MM-dd') === day).length
  // The same for everybody: it is about the type.
  const everybody = !cal.active ? 'This type is off' : at < now ? 'It is over' : at < now + cal.minNoticeMin * MINUTE ? 'Too soon, because of the shortest notice' : at > now + rules.maxDaysAhead * 1440 * MINUTE ? 'Further ahead than this type can be booked'
    : rules.daysOff.some(d => d.from <= day && day <= d.to) ? 'A day off' : rules.dailyLimit && ofType >= rules.dailyLimit ? `${ofType} booked that day, and that is the most`
    : null, closed = !everybody && !openSlots({ ...rules, dailyLimit: null, minNoticeMin: 0, maxDaysAhead: 9_999 }, { booked: [], busy: [] }, at, at, at).length
  // Read as whoever asks, so the title of a meeting they do not see, and of an event in a colleague's calendar, is not in here.
  const seen = new Map(listAppointments({ from: at - pad, to: at + pad }).map(a => [a.id, a])), events = busyEvents(at - pad, at + pad)
  return hostsOf(cal).map(({ id }) => {
    const p = memberOf(id)!, only = conflictsFor(cal, id)
    if (everybody) return { memberId: id, why: everybody }
    if (p.awayUntil && p.awayUntil > at) return { memberId: id, why: `Away until ${format(new TZDate(p.awayUntil, zone), 'MMM d')}` }
    if (isAway(p, at)) return { memberId: id, why: 'A day off' }
    // Other hours on this one day count also when the type is closed.
    if (closed && !dayOffOn(p.daysOff, format(new TZDate(at, p.timezone ?? zone), 'yyyy-MM-dd'))?.hours) return { memberId: id, why: 'Outside the hours of this type' }
    if (notWorking(workHours(p), at - pad, at + pad, { bufferBeforeMin: 0, bufferAfterMin: 0 }).some(overlaps(t))) return { memberId: id, why: 'Outside their hours' }
    const sharing = all.filter(b => b.who.includes(id) && b.calendarId === cal.id && b.startAt === at && b.person).length
    const other = all.find(b => b.who.includes(id) && !(b.calendarId === cal.id && b.startAt === at && b.person && sharing < cal.perSlot) && (overlaps(wide)(b) || overlaps(t)({ startAt: b.startAt - b.beforeMin * MINUTE, endAt: b.endAt + b.afterMin * MINUTE })))
    if (other) return { memberId: id, why: `${seen.get(other.appt.id)?.title ?? 'Busy'}, ${say(other.startAt)} to ${say(other.endAt)}` }
    const event = events.find(e => only.includes(e.calendarId ?? MAIN_CALENDAR) && overlaps(wide)(e))
    return { memberId: id, why: event ? `${event.title}${event.allDay ? '' : `, ${say(event.startAt)} to ${say(event.endAt)}`}` : null }
  })
}
/** What the booking page of a type is set to, with everything that was never touched filled in. */
export const bookingOf = (cal: Pick<Calendar, 'booking'>): BookingSettings => ({ ...DEFAULT_BOOKING, ...cal.booking })

export type AppointmentInput = Partial<Omit<Appointment, 'id' | 'createdAt' | 'updatedAt' | 'syncError'>>
const select = () => db.select({ appt: appointments, cal: calendars, first: contacts.firstName, last: contacts.lastName, email: contacts.email }).from(appointments).innerJoin(calendars, eq(calendars.id, appointments.calendarId)).leftJoin(contacts, eq(contacts.id, appointments.contactId))
type Row = ReturnType<ReturnType<typeof select>['all']>[number]
/** Null is from before there was a choice for each one: then a type on Google Meet says it. Since then nowhere is ''. */
const view = (r: Row): AppointmentView => ({ ...r.appt, location: r.appt.location ?? (r.appt.contactId && r.cal.locationType === 'google_meet' ? MEET : null), contactName: `${r.first ?? ''} ${r.last ?? ''}`.trim() || r.email, hasEmail: !!r.email, calendarName: r.cal.name, calendarColor: r.cal.color })

export function listAppointments(q: { from?: number; /** Those that start after it. */ after?: number; to?: number; contactId?: string; calendarId?: string; upcoming?: boolean; who?: string } = {}) {
  return select().where(and(q.from ? gt(appointments.endAt, q.from) : undefined, q.after ? gt(appointments.startAt, q.after) : undefined, q.to ? lt(appointments.startAt, q.to) : undefined, q.contactId ? eq(appointments.contactId, q.contactId) : undefined, whoseOnly(appointments.assignedId, q.who),
    q.calendarId ? eq(appointments.calendarId, q.calendarId) : undefined, q.upcoming ? and(gt(appointments.endAt, Date.now()), notInArray(appointments.status, DEAD)) : undefined)).orderBy(asc(appointments.startAt)).all().map(view)
}
/** `memberId`: whose calendar it is in. Null for the team's, and as long as you work alone. */
export const listGoogleEvents = (from: number, to: number): (GoogleEvent & { memberId: string | null })[] => {
  const seen = mirroredIds(), ownerOf = accountOwners()
  // An event that is in two calendars is one event.
  return db.select().from(googleEvents).where(and(lt(googleEvents.startAt, to), gt(googleEvents.endAt, from))).orderBy(sql`${googleEvents.calendarId} is not null`).all().map(e => ({ ...e, memberId: ownerOf(accountOf(e.calendarId ?? MAIN_CALENDAR)) }))
    // Two teammates who are invited to the same one are both busy.
    .filter(e => { const id = eventId(e.id), once = `${id} ${e.memberId ?? ''}`; return !seen.has(id) && !seen.has(once) && !!seen.add(once) })
}
export const findAppointment = (id: string | null | undefined) => { const r = id ? select().where(eq(appointments.id, id)).get() : null; return r ? view(r) : null }
export function getAppointment(id: string) {
  const row = findAppointment(id)
  if (!row) throw notFound('Appointment')
  return row
}
export const zoneName = (timezone: string) => new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'longGeneric' }).formatToParts().find(p => p.type === 'timeZoneName')!.value
const knownZone = (timezone: string | null | undefined) => { try { return timezone ? new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone : null } catch { return null } }
export function appointmentRecord(a: AppointmentView) {
  const { timezone } = getAccount(), known = a.guestTimezone ?? knownZone(a.contactId && db.select({ zone: contacts.timezone }).from(contacts).where(eq(contacts.id, a.contactId)).get()?.zone), theirs = known ?? timezone
  const start = new TZDate(a.startAt, timezone), there = new TZDate(a.startAt, theirs)
  return {
    id: a.id, assigned_id: a.assignedId, title: a.title, calendar_id: a.calendarId, status: a.status, start_time: a.startAt, end_time: a.endAt,
    only_start_date: format(start, 'EEEE, MMMM d'), only_start_time: format(start, 'h:mm a'),
    // Someone in another timezone reads this and not your clock. When nobody knows where they are, it says whose clock it is.
    guest_date: format(there, 'EEEE, MMMM d'), guest_time: `${format(there, 'h:mm a')}${known && there.getTimezoneOffset() === start.getTimezoneOffset() ? '' : ` (${zoneName(theirs)})`}`, meeting_location: a.location, notes: a.notes,
    // Name and email come first, and are on the contact already.
    answers: a.source === 'booking' ? a.answers?.slice(2).map(x => `${x.label}: ${x.value}`).join('\n') || null : null,
  } as Record<string, any>
}

/** Whoever has it can move or cancel that one appointment, so it is long enough that nobody guesses it. */
const newManageToken = () => randomBytes(16).toString('base64url')
/** For appointments from before there were booking links. */
export function manageTokenOf(a: Pick<Appointment, 'id' | 'manageToken'>) {
  if (a.manageToken) return a.manageToken
  const manageToken = newManageToken()
  return db.update(appointments).set({ manageToken }).where(and(eq(appointments.id, a.id), isNull(appointments.manageToken))).returning().get()?.manageToken ?? getAppointment(a.id).manageToken!
}

/** Writing down or tidying up one that is over is not news, so no workflow or agent starts because of it. */
const newsUntil = (at: number) => (at < Date.now() ? { ...currentActor(), depth: 99 } : currentActor())

function hostsFor(cal: Calendar, t: Busy, contactId: string | null | undefined): Pick<Appointment, 'assignedId' | 'withIds'> {
  const { by } = currentActor(), hand = adder()
  if (!contactId) return { assignedId: by ?? FIRST_ID, withIds: [] }
  if (cal.team || !hand) return pickHosts(cal, t, { contactId })
  return { assignedId: hand, withIds: [] }
}
/** The others in it: whoever is in the team, and not the one it is with already. */
const others = (ids: string[], assignedId: string | null) => whom({ kind: 'members', ids }).filter(id => id !== assignedId)
/** Whoever has a meeting with a contact has to be able to open them, for as long as it is coming up. */
const letSee = (...contactIds: (string | null)[]) => { if (!alone()) for (const id of new Set(contactIds)) if (id) letFollowersGo(id) }
/** News for whoever it is with. Not from the booking page, which has words of its own, and not from Google, where they did it themselves. */
function tellHosts(a: Appointment, title: string, to = peopleIn(a), kind: 'meeting' | 'given' = 'meeting') {
  if (alone() || ['contact', 'sync'].includes(currentActor().actor) || a.endAt < Date.now()) return
  notify(title, { to, kind, about: a.contactId, link: `/calendar?appointment=${a.id}`, body: format(new TZDate(a.startAt, getAccount().timezone), 'EEEE, MMMM d, h:mm a') })
}

type NewAppointment = AppointmentInput & { id?: string; calendarId: string; startAt: number; onlyIfFree?: boolean }
/** `id`: only for a booking from the public page, which already has one. With a team, the turn of whoever gets it is taken in the same go. */
export const bookAppointment = (input: NewAppointment): AppointmentView => db.transaction(() => book(input))
function book({ onlyIfFree, ...input }: NewAppointment) {
  const cal = getCalendar(input.calendarId), { actor, by } = currentActor(), single = alone()
  const endAt = input.endAt ?? input.startAt + cal.durationMin * MINUTE
  if (endAt <= input.startAt) throw new AppError('The end time must be after the start time')
  const picked = input.assignedId !== undefined || single ? { assignedId: input.assignedId === undefined ? adder() : input.assignedId, withIds: [] } : hostsFor(cal, { startAt: input.startAt, endAt }, input.contactId)
  const hosts = { assignedId: picked.assignedId, withIds: others([...picked.withIds, ...input.withIds ?? []], picked.assignedId) }
  if (onlyIfFree && !freeSlots(cal.id, input.startAt, input.startAt, undefined, single ? undefined : peopleIn(hosts).join()).includes(input.startAt)) throw new AppError('That time is not open any more. Pick another one.', { status: 409, code: 'slot_taken' })
  const ctx = { ...inWords(buildContext({ contactId: input.contactId })), calendar: { name: cal.name }, ...(!single && { host: personRecord(memberOf(hosts.assignedId)) }) }
  // Without a person it is blocked time, so the type's wording for people does not apply.
  const forPerson = (template: string | null) => (input.contactId ? render(template, ctx).trim() : '')
  const location = input.location ?? (input.contactId ? whereFor(cal, hosts.assignedId) : null) ?? ''
  const row = db.insert(appointments).values({
    ...input, ...hosts, memberId: by, endAt, location, title: input.title?.trim() || forPerson(cal.titleTemplate) || cal.name, notes: input.notes ?? (forPerson(cal.notesTemplate) || null),
    status: input.status ?? (cal.autoConfirm ? 'confirmed' : 'unconfirmed'), manageToken: input.manageToken ?? (input.contactId ? newManageToken() : null), source: input.source ?? (actor === 'workflow' || actor === 'agent' ? actor : 'me'),
  }).returning().get()
  logActivity({ type: 'appointment_booked', title: `Appointment booked: ${row.title}`, contactId: row.contactId, opportunityId: row.opportunityId, meta: { appointmentId: row.id, startAt: row.startAt } })
  if (row.contactId) touchContact(row.contactId)
  letSee(row.contactId)
  runAs(newsUntil(row.startAt), () => emit('appointment.booked', { contactId: row.contactId, appointmentId: row.id, opportunityId: row.opportunityId, data: { calendarId: row.calendarId } }))
  changed('appointments', 'dashboard')
  tellHosts(row, `${by && actor === 'me' ? `${nameOf(by)} booked` : 'Booked'}: ${row.title}`)
  return getAppointment(row.id)
}

// ---- Changes made by hand ----

/** `before` is the appointment as automations and Google last heard of it. */
type Held = { before: AppointmentView; timer?: NodeJS.Timeout; activityIds: string[]; /** Who changed it last. */ by: string | null }
const held = new Map<string, Held>(), kept = heldBefore<Pick<Held, 'before' | 'by'>>('held_appointments')
/** Off the calendar because their person was deleted, and until when that can still be undone. */
const off = new Map<string, number>()
export function offWithPerson(ids: string[], ms: number) { for (const id of ids) if (ms) off.set(id, Date.now() + ms); else off.delete(id) }
/** While a change can still be undone, Google is not told and its older copy does not replace it. */
export const changeHeld = (id: string) => held.has(id) || (off.get(id) ?? 0) > Date.now()

const sameHosts = (a: Appointment, b: Appointment) => peopleIn(a).join() === peopleIn(b).join()
const sameTime = (a: Appointment, b: Appointment) => a.startAt === b.startAt && a.endAt === b.endAt
function announce(a: AppointmentView, before: AppointmentView) {
  const link = { contactId: a.contactId, appointmentId: a.id, opportunityId: a.opportunityId }, { by } = currentActor(), given = (a.assignedId ?? FIRST_ID) !== (before.assignedId ?? FIRST_ID), moved = a.startAt !== before.startAt && !DEAD.includes(a.status)
  if (a.status !== before.status) emit('appointment.status_changed', { ...link, data: { from: before.status, to: a.status, calendarId: a.calendarId } })
  // A new length is for Google and for waits after the end. Only a new start counts as moved, and not for one that is off. `given`, `from` and `to`: whose it is now, the same as in assign.ts.
  if (!sameHosts(a, before) || (['startAt', 'endAt', 'title', 'location', 'notes', 'contactId', 'calendarId'] as const).some(k => a[k] !== before[k])) runAs(newsUntil(a.startAt), () => emit('appointment.updated', { ...link, data: { moved, calendarId: a.calendarId, ...(a.location !== before.location && { place: true }), ...(given && { given, from: before.assignedId, to: a.assignedId }) } }))
  const said = by ? `${nameOf(by)} ` : '', fresh = peopleIn(a).filter(id => !peopleIn(before).includes(id))
  if (fresh.length && !DEAD.includes(a.status)) tellHosts(a, by ? `${said}gave you the meeting "${a.title}"` : `The meeting "${a.title}" is yours now`, fresh, 'given')
  const known = peopleIn(a).filter(id => !fresh.includes(id))
  if (DEAD.includes(a.status) && !DEAD.includes(before.status)) tellHosts(before, by ? `${said}cancelled ${a.title}` : `Cancelled: ${a.title}`, known)
  else if (moved) tellHosts(a, by ? `${said}moved ${a.title}` : `Moved: ${a.title}`, known)
}
function release(id: string) {
  const from = held.get(id), a = findAppointment(id)
  clearTimeout(from?.timer)
  held.delete(id)
  kept.keep(id, null)
  if (from && a) runAs({ actor: 'me', by: from.by, depth: 0 }, () => announce(a, from.before))
}
/** For when the CRM closes: nothing that was changed may be forgotten. */
export const releaseAppointments = () => { for (const id of [...held.keys()]) release(id) }
/** And for when it could not close properly: what was held then counts now. */
export function tellAppointments() { for (const [id, from] of Object.entries(kept.all())) if (!held.has(id)) { held.set(id, { activityIds: [], ...from }); release(id) } }

export function updateAppointment(id: string, patch: AppointmentInput) {
  const { actor, by } = currentActor(), byHand = actor === 'me' && undoWindow.ms > 0
  if (!byHand) release(id)
  const before = getAppointment(id)
  const values = { ...patch }
  if (patch.startAt && !patch.endAt) values.endAt = patch.startAt + (before.endAt - before.startAt)
  if ((values.endAt ?? before.endAt) <= (values.startAt ?? before.startAt)) throw new AppError('The end time must be after the start time')
  if (patch.location !== undefined) values.location = waitsForMeet(patch.location) && isMeetLink(before.location) ? before.location : patch.location ?? ''
  else if (patch.assignedId !== undefined && !alone()) values.location = placeWith(getCalendar(before.calendarId), before.location, before.assignedId, patch.assignedId)
  if (patch.withIds || patch.assignedId !== undefined) values.withIds = others(patch.withIds ?? before.withIds, patch.assignedId === undefined ? before.assignedId : patch.assignedId)
  db.update(appointments).set(values).where(eq(appointments.id, id)).run()
  const after = getAppointment(id)
  const logged: string[] = []
  if (!sameTime(after, before)) logged.push(logActivity({ type: 'appointment_moved', title: `Appointment moved: ${after.title}`, contactId: after.contactId, meta: { appointmentId: id, from: before.startAt, to: after.startAt } }).id)
  if (after.status !== before.status) logged.push(logActivity({ type: 'appointment_status', title: `${after.title}: ${after.status.replace('_', '-')}`, contactId: after.contactId, meta: { appointmentId: id, from: before.status, to: after.status } }).id)
  if (after.assignedId !== before.assignedId) logged.push(logActivity({ type: 'assigned', title: `The meeting "${after.title}": ${after.assignedId ? `given to ${nameOf(after.assignedId) || 'you'}` : 'unassigned'}`, contactId: after.contactId, meta: { appointmentId: id, from: before.assignedId, to: after.assignedId } }).id)
  if (!sameHosts(after, before) || after.status !== before.status || after.contactId !== before.contactId) letSee(before.contactId, after.contactId)
  const first = held.get(id)
  if (!byHand || (!first && !logged.length)) announce(after, before)
  // Anything else that is edited meanwhile goes along with the change that is held.
  else if (logged.length) {
    const from: Held = first ?? { before, activityIds: [], by }
    clearTimeout(from.timer)
    from.by = by
    from.activityIds.push(...logged)
    if (after.status === from.before.status && sameTime(after, from.before) && after.assignedId === from.before.assignedId) {
      held.delete(id)
      kept.keep(id, null)
      db.delete(activities).where(inArray(activities.id, from.activityIds)).run()
      changed('activities')
      announce(after, from.before)
    } else {
      from.timer = setTimeout(release, undoWindow.ms, id)
      held.set(id, from)
      kept.keep(id, { before: from.before, by })
    }
  }
  changed('appointments', 'dashboard')
  return after
}
export function deleteAppointment(id: string) {
  const now = getAppointment(id), from = held.get(id)
  clearTimeout(from?.timer)
  held.delete(id)
  kept.keep(id, null)
  // A change nobody has heard of yet never happened for them.
  const a = from ? { ...now, status: from.before.status, startAt: from.before.startAt, endAt: from.before.endAt, assignedId: from.before.assignedId, withIds: from.before.withIds } : now
  // Cancel first so the Google event is removed and reminders stop.
  if (!DEAD.includes(a.status)) runAs(newsUntil(a.endAt), () => emit('appointment.status_changed', { contactId: a.contactId, appointmentId: id, data: { from: a.status, to: 'cancelled', calendarId: a.calendarId, googleEventId: a.googleEventId, googleCalendarId: a.googleCalendarId, source: a.source, deleted: true, record: appointmentRecord(a), calendarName: a.calendarName, dnd: findContact(a.contactId)?.dnd } }))
  db.delete(appointments).where(eq(appointments.id, id)).run()
  forgetActivity(['appointment_booked', 'appointment_moved', 'appointment_status', 'assigned'], 'appointmentId', id)
  if (!DEAD.includes(a.status)) tellHosts(a, `${currentActor().by ? `${nameOf(currentActor().by)} cancelled` : 'Cancelled:'} ${a.title}`)
  letSee(a.contactId)
  changed('appointments', 'dashboard')
}
