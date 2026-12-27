import Sqlite from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { TABLES, type Env } from '../cloud/store.ts'
import page from '../cloud/worker.ts'
import { findTool } from '../server/ai/all-tools.ts'
import { useAs } from '../server/ai/use-as.ts'
import { app } from '../server/app.ts'
import { activities, appointments, assignLog, contacts, db, googleCalendars, googleEvents, mailboxes, members, messages, notifications, settings, sqlite, turns } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, runAs } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { accountIds, inAccount, MAIN, pointAtFakeGoogle, state } from '../server/providers/google-auth.ts'
import { calendarIdle, googleCalendarList, homeCalendar } from '../server/providers/google-calendar.ts'
import { checkGoogle, startGoogle } from '../server/providers/google-sync.ts'
import { assign } from '../server/services/assign.ts'
import { bookingDoc, personalPart, startBooking, takeBooking } from '../server/services/booking.ts'
import { bookAppointment, createCalendar, deleteAppointment, freeSlots, getAppointment, listGoogleEvents, openTimes, releaseAppointments, saveBookingRules, updateAppointment, updateCalendar, whyTaken } from '../server/services/calendars.ts'
import { createContact } from '../server/services/contacts.ts'
import { alone, eyesOf, inHours, isAway, memberOf } from '../server/services/members.ts'
import { saveWidget, takeWidget } from '../server/services/widget.ts'
import { DEFAULT_BOOKING, teamOfOne, type BookingDoc, type BookingEvent, type BookingSettings } from '../shared/booking.ts'
import { notWorking } from '../shared/slots.ts'
import { FIRST_ID, type CalendarTeam } from '../shared/team.ts'
import type { AppointmentView, Availability, Calendar } from '../shared/types.ts'
import { findConflicts } from '../web/src/features/calendar/hours.ts'
import { fakeD1 } from './cloud-fake.ts'
import { FakeGoogle } from './google-fake.ts'

/** Calendars, booking and website chat with a team: whose time it is, who gets it, and what nobody else reads. */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const everyDay = (start: string, end: string): Availability => Object.fromEntries(DAYS.map(d => [d, [{ start, end }]]))
const ny = (iso: string, offset = '-05:00') => Date.parse(`${iso}:00${offset}`)
/** Midnight in New York on Monday, January 4 2027. */
const NOW = Date.parse('2027-01-04T05:00:00Z')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const KIM = id(1), LEE = id(2), JO = id(3)
const as = <T>(who: string, fn: () => T, looks = false) => runAs({ actor: 'me', by: who, eyes: eyesOf(memberOf(who)!), looks, depth: 0 }, fn)
const on = (extra: Partial<BookingSettings> = {}): BookingSettings => ({ ...DEFAULT_BOOKING, on: true, ...extra })
const several = (ids: string[], more: Partial<CalendarTeam> = {}): CalendarTeam => ({ ...teamOfOne(ids[0]), mode: 'shared', people: ids.map(x => ({ id: x, share: 1 })), ...more })
let made = 0
const make = (patch: Partial<Calendar> = {}) => createCalendar({ name: `Intro ${++made}`, durationMin: 60, intervalMin: 60, availability: everyDay('09:00', '12:00'), maxDaysAhead: 60, booking: on(), ...patch })
const person = (more: object = {}) => createContact({ name: `Maya ${++made}`, email: `maya${made}@client.test`, ...more })
const change = (who: string, patch: Partial<typeof members.$inferInsert>) => db.update(members).set(patch).where(eq(members.id, who)).run()
const hours = (slots: number[], day: string) => slots.map(ms => new Date(ms).toLocaleString('sv-SE', { timeZone: 'America/New_York' }).split(' ')).filter(p => p[0] === day).map(p => Number(p[1].slice(0, 2)))
const on5 = (cal: Calendar, who?: string) => hours(freeSlots(cal.id, NOW, NOW + 3 * DAY, undefined, who), '2027-01-05')
const at = (h: number, day = '05') => ny(`2027-01-${day}T${String(h).padStart(2, '0')}:00`)
const news = (who: string) => db.select().from(notifications).where(eq(notifications.memberId, who)).all().map(n => n.title)
function begin() {
  db.insert(members).values([
    { id: FIRST_ID, role: 'owner', status: 'active', short: '0' },
    { id: KIM, name: 'Kim Lee', email: 'kim@team.test', status: 'active', short: 'kim111', sees: 'own', rights: { setup: true }, createdAt: 1 }, { id: LEE, name: 'Lee Novak', email: 'lee@team.test', status: 'active', short: 'lee222', sees: 'own', createdAt: 2 }, { id: JO, name: 'Jo Brandt', email: 'jo@team.test', status: 'active', short: 'jo3333', sees: 'all', createdAt: 3 },
  ]).run()
}
/** A second Google account without going there: Kim's own calendar. */
const box = (accountId: string, memberId: string | null) => { db.insert(mailboxes).values({ id: accountId, email: `${accountId}@team.test`, memberId }).run(); db.insert(googleCalendars).values({ id: `${accountId}/primary`, accountId, calendarId: 'primary', name: accountId, primary: true, canWrite: true, on: true }).run() }

vi.setConfig({ testTimeout: 60_000 })
beforeAll(() => { seed(); setAccount({ businessName: 'Acme', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com' }); setSetting('practice_mode', true); useFakeCloudflare('http://127.0.0.1:1') })
beforeEach(async () => {
  await eventsSettled()
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  setAccount({ timezone: 'America/New_York' })
  for (const t of [appointments, googleEvents, googleCalendars, notifications, turns, mailboxes, members, activities, assignLog]) db.delete(t).run()
  sqlite.exec('delete from contact_followers')
  saveBookingRules({ daysOff: [], dailyLimits: {} })
  begin()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { await eventsSettled(); undoWindow.ms = 0; vi.useRealTimers() })

describe('when somebody works', () => {
  const cal = { bufferBeforeMin: 0, bufferAfterMin: 0 }, week = { timezone: 'America/New_York', hours: everyDay('10:00', '16:00'), off: [], awayUntil: null }
  it('is taken time around their hours, on their own clock, also when the clocks change', () => {
    const closed = notWorking(week, at(0), at(0, '06'), cal)
    expect(closed).toEqual([{ startAt: at(0), endAt: at(10) }, { startAt: at(16), endAt: at(0, '06') }])
    // The night with 23 hours.
    const march = (h: string, offset: string) => Date.parse(`2027-03-14T${h}:00${offset}`)
    expect(notWorking(week, march('00:00', '-05:00'), march('23:00', '-04:00'), cal)[0]).toEqual({ startAt: march('00:00', '-05:00'), endAt: march('10:00', '-04:00') })
    expect(notWorking({ ...week, hours: null }, at(0), at(0, '06'), cal)).toEqual([])
  })
  it('leaves out days off and the time they are away', () => {
    expect(notWorking({ ...week, hours: null, off: [{ from: '2027-01-05', to: '2027-01-05' }] }, at(0), at(0, '07'), cal)).toEqual([{ startAt: at(0), endAt: at(0, '06') }])
    expect(notWorking({ ...week, hours: null, awayUntil: at(12) }, at(0), at(0, '06'), cal)).toEqual([{ startAt: at(0), endAt: at(12) }])
  })
})

describe('what a time would run into, on screen', () => {
  const t = { startAt: at(9), endAt: at(10) }, meeting = (more: object) => ({ id: crypto.randomUUID(), title: 'Demo', status: 'confirmed', assignedId: null, withIds: [], ...t, ...more }) as unknown as AppointmentView
  it('is only what is in the way of the people it is with', () => {
    const all = [meeting({ assignedId: KIM }), meeting({ title: 'Mine', withIds: [LEE] })], google = [{ title: 'Busy', busy: true, memberId: LEE, ...t }, { title: 'Dentist', busy: true, memberId: null, ...t }] as Parameters<typeof findConflicts>[2]
    const titles = (who?: string[]) => findConflicts({ ...t, who }, all, google).map(x => x.title)
    expect(titles([KIM])).toEqual(['Demo'])
    expect(titles([LEE])).toEqual(['Mine', 'something else'])
    // Nobody's is the first person's, and without anybody named everything counts, as before there was a team.
    expect([titles([FIRST_ID]), titles()]).toEqual([['Mine', 'Dentist'], ['Demo', 'Mine', 'something else', 'Dentist']])
  })
})

describe('open times with a team', () => {
  it('are those of whoever it is with: the first person as long as nobody chose, and then whom it says', () => {
    const olive = make(), kims = make({ team: teamOfOne(KIM) }), c = person().id
    bookAppointment({ calendarId: olive.id, contactId: c, startAt: at(9), assignedId: FIRST_ID })
    bookAppointment({ calendarId: olive.id, contactId: c, startAt: at(10), assignedId: KIM })
    expect(on5(olive)).toEqual([10, 11])
    expect(on5(kims)).toEqual([9, 11])
    // What nobody has is the first person's, from before there was a team.
    db.update(appointments).set({ assignedId: null }).run()
    expect(on5(olive)).toEqual([11])
    expect(on5(kims)).toEqual([9, 10, 11])
  })
  it('go by their own hours, days off and time away, inside the hours of the type, and free time around it may reach into the evening', () => {
    const cal = make({ team: teamOfOne(KIM), availability: everyDay('08:00', '18:00'), bufferAfterMin: 30, bufferBeforeMin: 30 })
    change(KIM, { hours: everyDay('07:00', '11:00') })
    expect(on5(cal)).toEqual([8, 9, 10])
    // Nine to eleven in Los Angeles.
    change(KIM, { hours: everyDay('09:00', '11:00'), timezone: 'America/Los_Angeles' })
    expect(on5(cal)).toEqual([12, 13])
    change(KIM, { hours: null, timezone: null, daysOff: [{ from: '2027-01-05', to: '2027-01-05' }] })
    expect(on5(cal)).toEqual([])
    change(KIM, { daysOff: [], awayUntil: at(12) })
    expect(on5(cal)).toEqual([12, 13, 14, 15, 16, 17])
    change(KIM, { status: 'paused', awayUntil: null })
    expect(on5(cal)).toEqual([])
  })
  it('go by other hours on a single day, also when the type is closed then, and only for whoever has them', () => {
    // Open from nine to noon, Monday to Friday. The fifth is a Tuesday and the ninth a Saturday.
    const cal = make({ team: several([KIM, LEE]), availability: { ...everyDay('09:00', '12:00'), sat: [], sun: [] } }), on = (day: string) => [...openTimes(cal.id, at(0, day), at(23, day))].map(([ms, who]) => [new Date(ms - 5 * HOUR).getUTCHours() + new Date(ms).getUTCMinutes() / 60, who]), one = (day: string, start: string, end: string) => ({ from: `2027-01-${day}`, to: `2027-01-${day}`, hours: [{ start, end }] })
    expect(on('09')).toEqual([])
    change(KIM, { hours: everyDay('10:00', '16:00'), daysOff: [one('05', '14:15', '16:15'), one('09', '10:00', '12:00')] })
    expect(on('09')).toEqual([[10, [KIM]], [11, [KIM]]])
    // Not at their usual hours on that day, and Lee as always.
    expect(on('05')).toEqual([[9, [LEE]], [10, [LEE]], [11, [LEE]], [14.25, [KIM]], [15.25, [KIM]]])
    expect(on('06')).toEqual([[9, [LEE]], [10, [KIM, LEE]], [11, [KIM, LEE]]])
    const kim = () => memberOf(KIM)!, said = (h: number, day: string) => whyTaken(cal.id, at(h, day)).map(w => w.why)
    expect([said(10, '09'), said(9, '09')]).toEqual([[null, 'Outside the hours of this type'], ['Outside their hours', 'Outside the hours of this type']])
    expect([inHours(kim(), at(10, '09')), inHours(kim(), at(13, '09')), isAway(kim(), at(13, '09')), inHours(kim(), at(11, '05')), inHours(kim(), at(15, '05')), inHours(kim(), at(11, '06'))]).toEqual([true, false, false, false, true, true])
    // A day off of the business is one for everybody.
    saveBookingRules({ daysOff: [{ from: '2027-01-09', to: '2027-01-09' }] })
    expect(on('09')).toEqual([])
  })
  it('are everybody\'s together for one of several, and only the shared ones for all together', () => {
    const cal = make({ team: several([KIM, LEE]) }), all = make({ team: several([KIM, LEE], { mode: 'together' }) }), c = person().id
    bookAppointment({ calendarId: cal.id, contactId: c, startAt: at(9), assignedId: KIM })
    bookAppointment({ calendarId: cal.id, contactId: c, startAt: at(10), assignedId: LEE, withIds: [KIM] })
    expect([on5(cal), on5(all)]).toEqual([[9, 11], [11]])
    expect(openTimes(cal.id, NOW, NOW + 3 * DAY).get(at(9))).toEqual([LEE])
    expect(openTimes(cal.id, NOW, NOW + 3 * DAY).get(at(11))).toEqual([KIM, LEE])
    // Asked for certain people, whoever the type is with.
    expect([on5(cal, LEE), on5(cal, `${KIM},${LEE}`), on5(cal, JO)]).toEqual([[9, 11], [11], [9, 10, 11]])
    // Everybody in the team takes in who is new by itself, and leaves out who is gone.
    const team = make({ team: { ...several([KIM]), people: 'everyone' } })
    expect(openTimes(team.id, NOW, NOW + 3 * DAY).get(at(11))).toEqual([FIRST_ID, KIM, LEE, JO])
    change(LEE, { status: 'left' })
    expect(openTimes(team.id, NOW, NOW + 3 * DAY).get(at(11))).toEqual([FIRST_ID, KIM, JO])
  })
  it('count the most per day for the type, whoever had them', () => {
    const cal = make({ team: several([KIM, LEE]) }), c = person().id
    saveBookingRules({ dailyLimits: { [cal.id]: 2 } })
    bookAppointment({ calendarId: cal.id, contactId: c, startAt: at(9), assignedId: KIM })
    expect(on5(cal)).toEqual([9, 10, 11])
    bookAppointment({ calendarId: cal.id, contactId: c, startAt: at(9), assignedId: LEE })
    expect(on5(cal)).toEqual([])
  })
  it('are only blocked by the calendars of that person (trap 10)', () => {
    box('main', FIRST_ID); box('kimbox', KIM)
    const both = make({ team: several([FIRST_ID, KIM]) }), event = (calendarId: string | null, h: number) => db.insert(googleEvents).values({ id: `${calendarId}${h}`, title: 'Private', startAt: at(h), endAt: at(h + 1), calendarId }).run()
    event(null, 9); event('kimbox/primary', 10)
    const who = (cal: Calendar) => [9, 10, 11].map(h => openTimes(cal.id, NOW, NOW + 3 * DAY).get(at(h)))
    expect(who(both)).toEqual([[KIM], [FIRST_ID], [FIRST_ID, KIM]])
    // Chosen while working alone: it says nothing about Kim's calendars.
    expect(who(make({ team: several([FIRST_ID, KIM]), conflictIds: ['main/primary'] }))).toEqual([[KIM], [FIRST_ID], [FIRST_ID, KIM]])
    expect(who(make({ team: several([FIRST_ID, KIM]), conflictIds: [] }))).toEqual([[FIRST_ID, KIM], [FIRST_ID, KIM], [FIRST_ID, KIM]])
    // One of the team's that was chosen counts for everybody, and otherwise only for the first person.
    db.update(mailboxes).set({ memberId: null }).where(eq(mailboxes.id, 'main')).run()
    expect(who(both)).toEqual([[KIM], [FIRST_ID], [FIRST_ID, KIM]])
    expect(who(make({ team: several([FIRST_ID, KIM]), conflictIds: ['main/primary'] }))).toEqual([undefined, [FIRST_ID], [FIRST_ID, KIM]])
  })
  it('are the same for whoever asks, and say why one is missing without telling what it is (trap 3)', () => {
    box('main', FIRST_ID); box('leebox', LEE)
    const cal = make({ team: several([KIM, LEE]) }), secret = createContact({ name: 'Secret Client', email: 'secret@client.test', assignedId: LEE })
    bookAppointment({ calendarId: cal.id, contactId: secret.id, startAt: at(9), assignedId: LEE })
    db.insert(googleEvents).values({ id: 'x', title: 'Secret doctor', startAt: at(10), endAt: at(11), calendarId: 'leebox/primary' }).run()
    change(KIM, { hours: everyDay('10:00', '11:00') })
    const slots = (who: string) => as(who, () => freeSlots(cal.id, NOW, NOW + 3 * DAY), true)
    expect(slots(KIM)).toEqual(slots(FIRST_ID))
    expect(hours(slots(KIM), '2027-01-05')).toEqual([10, 11])
    const why = (who: string, h: number) => as(who, () => whyTaken(cal.id, at(h)), true)
    expect(why(KIM, 9)).toEqual([{ memberId: KIM, why: 'Outside their hours' }, { memberId: LEE, why: 'Busy, 9:00 AM to 10:00 AM' }])
    expect(why(KIM, 10)).toEqual([{ memberId: KIM, why: null }, { memberId: LEE, why: 'Busy, 10:00 AM to 11:00 AM' }])
    // The owner sees the meeting, and still not what is in Lee's own calendar.
    expect(why(FIRST_ID, 9)[1].why).toMatch(/Secret Client, 9:00/)
    expect(JSON.stringify(why(FIRST_ID, 10))).not.toContain('Secret')
    expect(why(LEE, 10)[1].why).toBe('Secret doctor, 10:00 AM to 11:00 AM')
    expect(why(KIM, 13).map(w => w.why)).toEqual(['Outside the hours of this type', 'Outside the hours of this type'])
    change(LEE, { awayUntil: at(0, '08') })
    expect(why(KIM, 9)[1].why).toBe('Away until Jan 8')
  })
})

describe('a type of appointment', () => {
  it('that somebody else makes is with them, and only holds people who are here', () => {
    expect(as(FIRST_ID, () => make()).team).toBeNull()
    expect(as(KIM, () => make()).team).toEqual(teamOfOne(KIM))
    change(LEE, { status: 'left' })
    expect(make({ team: several([LEE, JO]) }).team!.people).toEqual([{ id: JO, share: 1 }])
    expect(() => make({ team: several([LEE]) })).toThrow('Choose who it is with')
    // One teammate is one, whoever was ticked before.
    const cal = make({ team: several([KIM, JO]) })
    expect(updateCalendar(cal.id, { team: several([JO, KIM], { mode: 'one' }) }).team!.people).toEqual([{ id: JO, share: 1 }])
  })
  it('starts counting again when the shares change, and only then', () => {
    const cal = make({ team: several([KIM, LEE], { shareBy: 'even' }) }), c = person().id, rows = () => db.select().from(turns).where(eq(turns.listId, `calendar/${cal.id}`)).all().length
    bookAppointment({ calendarId: cal.id, contactId: c, startAt: at(9) })
    updateCalendar(cal.id, { team: several([KIM, LEE], { shareBy: 'even', guestPicks: true }) })
    expect(rows()).toBe(2)
    updateCalendar(cal.id, { team: several([KIM, LEE, JO], { shareBy: 'even' }) })
    expect(rows()).toBe(0)
  })
})

describe('who gets it', () => {
  const book = (cal: Calendar, h: number, more: object = {}, who = FIRST_ID) => as(who, () => bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(h), ...more }))
  it('by hand is whoever books, also for somebody else\'s contact, for a type that is with nobody in particular', () => {
    const cal = make(), kims = person({ assignedId: KIM }).id
    expect(book(cal, 9, { contactId: kims })).toMatchObject({ assignedId: FIRST_ID, memberId: FIRST_ID })
    expect(book(cal, 10, {}, LEE)).toMatchObject({ assignedId: LEE, memberId: LEE })
    // Blocked time is one's own.
    expect(book(cal, 11, { contactId: null }, JO)).toMatchObject({ assignedId: JO, withIds: [] })
    // By an automation it is as the type says.
    expect(runAs({ actor: 'workflow', by: null, depth: 0 }, () => bookAppointment({ calendarId: cal.id, contactId: kims, startAt: at(11) }))).toMatchObject({ assignedId: FIRST_ID, source: 'workflow' })
    expect(book(cal, 9, { assignedId: JO, withIds: [JO, KIM, 'nobody'] })).toMatchObject({ assignedId: JO, withIds: [KIM] })
  })
  it('is whoever asked AI for it the same way, at a time they have, and as the type says when an agent books by itself', async () => {
    const cal = make(), kims = person({ assignedId: KIM }).id, tool = (by: string | null, name: string, args: object) => runAs({ actor: 'agent', by, depth: 1 }, () => useAs(findTool(name)!, { calendarId: cal.id, ...args }))
    await tool(LEE, 'book_appointment', { contactId: person().id, startAt: '2027-01-05T09:00' }); await tool(LEE, 'book_appointment', { contactId: kims, startAt: '2027-01-05T11:00' }); await tool(null, 'book_appointment', { contactId: kims, startAt: '2027-01-05T09:00' })
    expect(db.select({ a: appointments.assignedId }).from(appointments).orderBy(appointments.createdAt).all().map(x => x.a)).toEqual([LEE, LEE, FIRST_ID])
    const free = async (by: string | null) => (await tool(by, 'free_times', { from: '2027-01-05T00:00', to: '2027-01-06T00:00' }) as string).split('\n').length
    book(cal, 10, {}, LEE); expect([await free(LEE), await free(JO), await free(null)]).toEqual([1, 3, 2])
  })
  it('moves with AI to a time its own people have, whoever asks', async () => {
    const cal = make(), kims = book(cal, 9, {}, KIM), tool = (name: string, args: object) => runAs({ actor: 'agent', by: LEE, depth: 1 }, () => useAs(findTool(name)!, args))
    book(cal, 10, {}, KIM); book(cal, 11, {}, FIRST_ID); book(cal, 11, {}, LEE)
    expect(await tool('free_times', { calendarId: cal.id, from: '2027-01-05T00:00', to: '2027-01-06T00:00', appointmentId: kims.id })).toMatch(/9:00.*\n.*11:00/)
    await expect((async () => tool('update_appointment', { appointmentId: kims.id, startAt: '2027-01-05T10:00' }))()).rejects.toThrow('That time is not open')
    await tool('update_appointment', { appointmentId: kims.id, startAt: '2027-01-05T11:00' })
    expect(getAppointment(kims.id)).toMatchObject({ assignedId: KIM, startAt: at(11) })
  })
  it('is whoever is free, the important ones first and then who waited longest', () => {
    const cal = make({ team: several([KIM, LEE, JO]) }), got = [9, 9, 9].map(h => book(cal, h).assignedId)
    expect(got).toEqual([KIM, LEE, JO])
    const vip = make({ team: { ...several([]), people: [{ id: KIM, share: 1, priority: 3 }, { id: LEE, share: 1, priority: 1 }] } })
    expect([10, 10, 11].map(h => book(vip, h).assignedId)).toEqual([LEE, KIM, LEE])
  })
  it('is shared out evenly when that is chosen, and nobody away gets a pile on their first day back', () => {
    const cal = make({ team: several([KIM, LEE], { shareBy: 'even' }), perSlot: 50 })
    change(LEE, { awayUntil: at(0, '06') })
    for (let i = 0; i < 6; i++) expect(book(cal, 9).assignedId).toBe(KIM)
    const later = Array.from({ length: 4 }, () => bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9, '07') }).assignedId)
    expect(later.filter(x => x === LEE)).toHaveLength(2)
  })
  it('is the contact\'s own person first when they have time, and that was their turn', () => {
    const cal = make({ team: several([KIM, LEE]) }), lees = person({ assignedId: LEE }).id
    expect(book(cal, 9, { contactId: lees }).assignedId).toBe(LEE)
    expect(book(cal, 10).assignedId).toBe(KIM)
    // Not free then.
    expect(book(cal, 9, { contactId: lees }).assignedId).toBe(KIM)
    updateCalendar(cal.id, { team: several([KIM, LEE], { assignedFirst: false }) })
    db.delete(turns).run()
    expect(book(cal, 11, { contactId: lees }).assignedId).toBe(KIM)
  })
  it('is everybody for all together, and somebody also when nobody has time any more', () => {
    const all = make({ team: several([KIM, LEE, JO], { mode: 'together' }) }), cal = make({ team: several([KIM, LEE]) })
    expect(book(all, 9)).toMatchObject({ assignedId: KIM, withIds: [LEE, JO] })
    expect([KIM, LEE]).toContain(book(cal, 9).assignedId)
    // After hours, whoever has nothing on then.
    book(cal, 20, { assignedId: KIM })
    expect(book(cal, 20).assignedId).toBe(LEE)
    expect(() => book(all, 9, { onlyIfFree: true })).toThrow('not open any more')
  })
  it('lets them open the contact, tells them, and puts their place and name into it', () => {
    const cal = make({ titleTemplate: '{{contact.first_name}} with {{host.first_name}}', locationType: 'custom', locationValue: 'Office', team: { ...several([]), people: [{ id: KIM, share: 1, place: 'https://meet.example.com/kim' }, { id: LEE, share: 1 }] } }), c = person()
    const a = book(cal, 9, { contactId: c.id }), b = book(cal, 9)
    expect(a).toMatchObject({ assignedId: KIM, title: 'Maya with Kim', location: 'https://meet.example.com/kim' })
    expect(b).toMatchObject({ assignedId: LEE, title: 'Maya with Lee', location: 'Office' })
    expect(as(KIM, () => [a, b].map(x => !!db.select().from(contacts).where(eq(contacts.id, x.contactId!)).get()), true)).toEqual([true, false])
    expect(news(KIM)).toEqual(['Olive Owner booked: Maya with Kim'])
    expect(news(FIRST_ID)).toEqual([])
    // The place goes along when it changes hands.
    expect(as(FIRST_ID, () => updateAppointment(a.id, { assignedId: LEE })).location).toBe('Office')
    // A Meet link is the usual place of a type on Google Meet. One that was chosen for this meeting stays.
    updateCalendar(cal.id, { locationType: 'google_meet' })
    updateAppointment(b.id, { location: 'https://meet.google.com/abc-defg-hij' })
    const give = (to: string) => as(FIRST_ID, () => updateAppointment(b.id, { assignedId: to })).location
    expect([give(KIM), give(LEE)]).toEqual(['https://meet.example.com/kim', 'Google Meet'])
    updateAppointment(b.id, { location: 'Cafe' })
    expect([give(KIM), give(LEE)]).toEqual(['Cafe', 'Cafe'])
  })
})

describe('giving a meeting to somebody else', () => {
  it('is held like any other change, keeps who did it, and Undo takes all of it back (trap 2)', async () => {
    undoWindow.ms = 60_000
    const cal = make(), a = as(FIRST_ID, () => bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9), assignedId: KIM }))
    db.delete(notifications).run()
    as(JO, () => updateAppointment(a.id, { assignedId: LEE }))
    expect(news(LEE)).toEqual([])
    as(JO, () => updateAppointment(a.id, { assignedId: KIM }))
    releaseAppointments()
    expect([news(LEE), news(KIM), db.select().from(activities).where(eq(activities.type, 'assigned')).all()]).toEqual([[], [], []])
    as(JO, () => updateAppointment(a.id, { assignedId: LEE, startAt: at(10) }))
    // Whatever lets it go, it was Jo who did it.
    as(FIRST_ID, () => releaseAppointments())
    expect(news(LEE)).toEqual([`Jo Brandt gave you the meeting "${a.title}"`])
    expect(db.select().from(activities).where(eq(activities.type, 'assigned')).all()).toMatchObject([{ memberId: JO }])
  })
  it('tells whoever has it when a teammate moves or cancels it, and nobody about their own doing', () => {
    const cal = make({ name: 'Demo', titleTemplate: 'Demo' }), a = as(FIRST_ID, () => bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9), assignedId: KIM, withIds: [LEE] }))
    db.delete(notifications).run()
    as(LEE, () => updateAppointment(a.id, { startAt: at(10) }))
    expect([news(KIM), news(LEE)]).toEqual([['Lee Novak moved Demo'], []])
    as(FIRST_ID, () => deleteAppointment(a.id))
    expect([news(KIM).at(-1), news(LEE)]).toEqual(['Olive Owner cancelled Demo', ['Olive Owner cancelled Demo']])
  })
  it('works through the door: Kim gives hers away with the right to give, and an id of nobody is refused', async () => {
    const { ask, signIn } = await import('./team-world.ts')
    signIn(KIM); signIn(LEE)
    const cal = make(), a = bookAppointment({ calendarId: cal.id, contactId: person({ assignedId: KIM }).id, startAt: at(9), assignedId: KIM })
    expect((await ask(KIM, 'PATCH', `/appointments/${a.id}`, { assignedId: LEE })).status).toBe(200)
    expect(getAppointment(a.id).assignedId).toBe(LEE)
    expect((await ask(LEE, 'PATCH', `/appointments/${a.id}`, { assignedId: id(77) })).status).toBe(404)
    // A page of their own is for everybody. A calendar of somebody else is not for the taking.
    box('kimbox', KIM)
    const own = { name: 'Lee', team: teamOfOne(LEE) }
    expect((await ask(LEE, 'POST', '/calendars', own)).status).toBe(200)
    expect((await ask(LEE, 'POST', '/calendars', { ...own, googleCalendarId: 'kimbox/primary' })).status).toBe(403)
    expect((await ask(LEE, 'POST', '/calendars', { ...own, conflictIds: ['kimbox/primary'] })).status).toBe(403)
    expect((await ask(LEE, 'POST', '/calendars', { ...own, team: teamOfOne(KIM) })).status).toBe(403)
  })
})

// ---- The page on the internet ----

/** The page on its own, with whatever the CRM last left there. */
function site() {
  const d1 = fakeD1(new Sqlite(':memory:'))
  for (const sql of [...TABLES, ...BOOKING_TABLES]) d1.sqlite.exec(sql)
  const env = { DB: d1, SYNC_KEY: 'sync', SIGN_KEY: 'sign' } as Env, doc = (): BookingDoc => JSON.parse(JSON.stringify(bookingDoc()))
  const push = (value = doc()) => { d1.sqlite.prepare('insert or replace into docs values (?, ?)').run('booking', JSON.stringify(value)) }
  push()
  const visit = (path: string, body?: unknown) => page.fetch(new Request(`https://acme.test${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'cf-connecting-ip': `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} })
  const data = async (path: string) => JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/s.exec(await (await visit(path)).text())![1])
  let n = 0
  const book = async (cal: Calendar, startAt: number, more: Record<string, unknown> = {}) => {
    const { ticket } = await data(`/b/${cal.slug}`)
    vi.setSystemTime(Date.now() + 3_000)
    return await (await visit(`/b/${cal.slug}`, { id: crypto.randomUUID(), startAt, timezone: 'America/New_York', name: `Guest ${++n}`, email: `guest${n}.${made}@client.test`, answers: {}, ticket, ...more })).json() as any
  }
  const change = async (token: string, body: unknown) => (await visit(`/m/${token}`, body)).json() as any
  const events = () => d1.sqlite.prepare("select data from events where kind = 'booking' order by n").all().map((r: any) => JSON.parse(r.data) as BookingEvent)
  let taken = 0
  /** What the CRM does when it hears of it. */
  const collect = async () => { for (const e of events().slice(taken)) { await takeBooking(e); taken++ } push() }
  return { env, d1, doc, push, visit, data, book, change, events, collect }
}
const times = async (s: ReturnType<typeof site>, cal: Calendar, query = '') => ((await (await s.visit(`/b/${cal.slug}/times?from=${NOW}&to=${NOW + 3 * DAY}${query}`)).json()) as any).slots as number[]

describe('the booking page', () => {
  it('offers the same times as the CRM, for every way a type can be with a team', async () => {
    box('main', FIRST_ID); box('kimbox', KIM)
    change(KIM, { hours: everyDay('10:00', '15:00'), timezone: 'America/Chicago' }); change(LEE, { daysOff: [{ from: '2027-01-06', to: '2027-01-06' }] })
    const people = [KIM, LEE, FIRST_ID], base = { availability: everyDay('08:00', '20:00'), intervalMin: 30, bufferAfterMin: 15 }
    const all = [make(base), make({ ...base, team: teamOfOne(KIM) }), make({ ...base, team: several(people) }), make({ ...base, team: several(people, { mode: 'together' }) }), make({ ...base, team: { ...several([]), people: 'everyone' } })]
    saveBookingRules({ dailyLimits: { [all[2].id]: 3 } })
    for (const [i, h] of [9, 11, 13, 14, 16, 17].entries()) bookAppointment({ calendarId: all[i % 5].id, contactId: person().id, startAt: at(h), assignedId: people[i % 3], withIds: i % 2 ? [LEE] : [] })
    db.insert(googleEvents).values([{ id: 'a', startAt: at(12), endAt: at(13) }, { id: 'b', startAt: at(18), endAt: at(19), calendarId: 'kimbox/primary' }]).run()
    const s = site()
    for (const cal of all) { const mine = freeSlots(cal.id, NOW, NOW + 3 * DAY); expect(mine.length, cal.name).toBeGreaterThan(5); expect(await times(s, cal), cal.name).toEqual(mine) }
  })
  it('knows people by a short code, and a name only when guests may choose', () => {
    box('kimbox', KIM)
    const cal = make({ team: several([KIM, LEE]) }), c = person({ assignedId: KIM })
    bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: at(9), assignedId: KIM })
    db.insert(googleEvents).values({ id: 'z', title: 'Secret doctor', startAt: at(10), endAt: at(11), calendarId: 'kimbox/primary' }).run()
    const text = JSON.stringify(bookingDoc())
    for (const never of [KIM, LEE, 'Kim Lee', 'Lee Novak', 'team.test', 'Secret', c.email!]) expect(text).not.toContain(never)
    expect(text).toContain('kim111')
    updateCalendar(cal.id, { team: several([KIM, LEE], { guestPicks: true }) })
    expect(JSON.stringify(bookingDoc())).toContain('Lee Novak')
  })
  it('never gives two guests the same one, and says so when nobody is left (52)', async () => {
    const cal = make({ team: several([KIM, LEE]) }), s = site()
    const two = await Promise.all([s.book(cal, at(9)), s.book(cal, at(9)), s.book(cal, at(9))])
    expect(two.filter(r => r.booking)).toHaveLength(2)
    expect(two.filter(r => r.code === 'taken')).toHaveLength(1)
    expect(new Set(s.events().map(e => 'host' in e && e.host))).toEqual(new Set(['kim111', 'lee222']))
    await s.collect()
    expect(new Set(db.select().from(appointments).all().map(a => a.assignedId))).toEqual(new Set([KIM, LEE]))
    expect(await times(s, cal)).toEqual(freeSlots(cal.id, NOW, NOW + 3 * DAY))
  })
  it('goes on taking turns by itself while the computer is off, and the CRM counts them', async () => {
    const cal = make({ team: several([KIM, LEE], { shareBy: 'even' }), availability: everyDay('09:00', '18:00') }), s = site()
    for (const h of [9, 10, 11, 12]) await s.book(cal, at(h))
    expect(s.events().map(e => 'host' in e && e.host)).toEqual(['kim111', 'lee222', 'kim111', 'lee222'])
    await s.collect()
    expect(db.select().from(turns).all().map(t => t.given).sort()).toEqual([2, 2])
    await s.book(cal, at(13)); await s.collect()
    expect(db.select().from(appointments).all().at(-1)!.assignedId).toBe(KIM)
  })
  it('gives a guest to the one who has them already, through their own link and also when only the CRM knows', async () => {
    const cal = make({ team: several([KIM, LEE]) }), c = person({ assignedId: LEE }), s = site()
    const part = personalPart(c, 'lee222')
    expect((await s.data(`/b/${cal.slug}?c=${part}`)).guest).toEqual({ name: c.name, email: c.email })
    await s.book(cal, at(9), { c: part, name: c.name, email: c.email })
    expect(s.events()[0]).toMatchObject({ host: 'lee222', known: { email: c.email, host: 'lee222' } })
    // Without the link the page thinks it is Kim's turn.
    const d = person({ assignedId: LEE })
    await s.book(cal, at(10), { name: d.name, email: d.email })
    expect(s.events()[1]).toMatchObject({ host: 'kim111' })
    await s.collect()
    expect(db.select().from(appointments).all().map(a => a.assignedId)).toEqual([LEE, LEE])
  })
  it('lets guests choose when the type says so, and then it stays that way', async () => {
    const cal = make({ team: several([KIM, LEE], { guestPicks: true }) }), c = person({ assignedId: LEE }), s = site()
    expect((await s.data(`/b/${cal.slug}`)).people).toEqual([{ id: 'kim111', name: 'Kim Lee' }, { id: 'lee222', name: 'Lee Novak' }])
    bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: at(9), assignedId: KIM }); s.push()
    expect(hours(await times(s, cal, '&with=kim111'), '2027-01-05')).toEqual([10, 11])
    expect((await s.book(cal, at(9), { with: 'kim111' })).code).toBe('taken')
    const r = await s.book(cal, at(10), { with: 'kim111', name: c.name, email: c.email })
    expect(r.booking.with).toBe('Kim Lee')
    await s.collect()
    expect(db.select().from(appointments).where(eq(appointments.startAt, at(10))).get()!.assignedId).toBe(KIM)
    // Nobody can choose where that is off.
    updateCalendar(cal.id, { team: several([KIM, LEE]) }); s.push()
    expect((await s.data(`/b/${cal.slug}`)).people).toBeUndefined()
    expect(hours(await times(s, cal, '&with=kim111'), '2027-01-05')).toEqual([9, 10, 11])
  })
  it('keeps the teammate when a guest moves it, also one who only got it later, or finds another one where that is allowed', async () => {
    const cal = make({ team: several([KIM, LEE]) }), s = site(), { booking } = await s.book(cal, at(9))
    await s.collect()
    expect(getAppointment(db.select().from(appointments).get()!.id).assignedId).toBe(KIM)
    bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(10), assignedId: KIM }); s.push()
    expect((await s.change(booking.token, { action: 'move', startAt: at(10) })).code).toBe('taken')
    // Jo is not in the type at all, and has it now.
    const { id: appointment } = db.select().from(appointments).where(eq(appointments.startAt, at(9))).get()!
    as(FIRST_ID, () => updateAppointment(appointment, { assignedId: JO }))
    bookAppointment({ calendarId: make().id, contactId: person().id, startAt: at(11), assignedId: JO }); s.push()
    expect((await s.change(booking.token, { action: 'move', startAt: at(11) })).code).toBe('taken')
    expect((await s.change(booking.token, { action: 'move', startAt: at(10) })).booking.startAt).toBe(at(10))
    await s.collect()
    expect(getAppointment(appointment)).toMatchObject({ assignedId: JO, startAt: at(10) })
    // Shared out again.
    as(FIRST_ID, () => updateAppointment(appointment, { assignedId: KIM })); updateCalendar(cal.id, { team: several([KIM, LEE], { keepPerson: false }) })
    bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9, '06'), assignedId: KIM }); s.push()
    db.delete(notifications).run()
    await s.change(booking.token, { action: 'move', startAt: at(9, '06') }); await s.collect()
    expect(getAppointment(appointment)).toMatchObject({ assignedId: LEE, startAt: at(9, '06') })
    expect(news(LEE)).toHaveLength(1)
    expect(db.select().from(notifications).where(eq(notifications.memberId, KIM)).get()!.body).toMatch(/It is with Lee Novak now/)
  })
  it('takes a booking from an older page, which names nobody', async () => {
    const cal = make({ team: several([KIM, LEE]) }), event = (n: number, h: number): BookingEvent => ({ action: 'booked', id: id(500 + n), rev: 1, calendarId: cal.id, token: `old-page-token-${n}-${made}`, startAt: at(h), endAt: at(h + 1), timezone: 'UTC', name: `Old ${n}`, email: `old${n}.${made}@client.test`, answers: [], title: 'Old' })
    await takeBooking(event(1, 9)); await takeBooking(event(2, 9)); await takeBooking(event(3, 9))
    expect(db.select().from(appointments).all().slice(0, 2).map(a => a.assignedId).sort()).toEqual([KIM, LEE].sort())
    expect(db.select().from(notifications).all().map(n => n.title)).toEqual(['Old 1 booked ' + cal.name, 'Old 2 booked ' + cal.name, 'Old 3 booked a time that is taken'])
  })
  it('is as it was while somebody works alone', async () => {
    db.delete(members).where(eq(members.id, KIM)).run(); db.delete(members).where(eq(members.id, LEE)).run(); db.delete(members).where(eq(members.id, JO)).run()
    expect(alone()).toBe(true)
    const cal = make({ team: several([FIRST_ID]) }), c = person(), a = bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: at(9) }), doc = bookingDoc()
    expect(a).toMatchObject({ assignedId: null, withIds: [], memberId: null })
    expect(doc.calendars.find(x => x.slug === cal.slug)).not.toHaveProperty('team')
    expect(doc.appointments[0]).not.toHaveProperty('who')
    expect(db.select().from(notifications).all()).toEqual([])
    const s = site(); await s.book(cal, at(10)); await s.collect()
    expect(s.events()[0]).not.toHaveProperty('host')
    expect(db.select().from(notifications).all()).toMatchObject([{ memberId: null }])
    expect(db.select().from(appointments).all().map(x => x.assignedId)).toEqual([null, null])
  })
})

describe('somebody new', () => {
  let hour = 0
  const arrives = async (cal: Calendar, email: string) => { const s = site(); await s.book(cal, at(9 + (hour++ % 3), `0${5 + Math.floor(hour / 4)}`), { email, name: 'New Guest' }); await s.collect(); return db.select().from(contacts).where(eq(contacts.email, email)).get()! }
  it('who books belongs to whoever they booked, never away from somebody else', async () => {
    const cal = make({ team: teamOfOne(KIM) }), lees = person({ assignedId: LEE }), nobodys = person({ assignedId: null })
    expect((await arrives(cal, 'first@client.test')).assignedId).toBe(KIM)
    expect((await arrives(cal, lees.email!)).assignedId).toBe(LEE)
    expect((await arrives(cal, nobodys.email!)).assignedId).toBe(KIM)
    // With that off, somebody new goes where all new contacts go.
    setSetting('new_contacts', { to: { kind: 'member', id: JO }, ownNumber: true })
    updateCalendar(cal.id, { team: { ...teamOfOne(KIM), assignContact: false } })
    expect((await arrives(cal, 'second@client.test')).assignedId).toBe(JO)
    expect((await arrives(cal, person({ assignedId: null }).email!)).assignedId).toBeNull()
    db.delete(settings).where(eq(settings.key, 'new_contacts')).run()
  })
  it('who writes on the website goes like all new contacts, or where the chat says', () => {
    setSetting('new_contacts', { to: { kind: 'member', id: JO }, ownNumber: true })
    const write = (n: number) => { takeWidget({ id: `w${made++}`, name: `Web ${n}`, email: `web${n}.${made}@client.test`, phone: '', message: 'Hello', page: 'https://example.com/', timezone: '' } as Parameters<typeof takeWidget>[0], Date.now()); return db.select().from(contacts).all().at(-1)!.assignedId }
    expect(write(1)).toBe(JO)
    saveWidget({ newContacts: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: LEE, share: 1 }], skipAway: true } })
    expect([write(2), write(3), write(4)]).toEqual([KIM, LEE, KIM])
    saveWidget({ newContacts: { kind: 'nobody' } })
    expect(write(5)).toBeNull()
    saveWidget({ newContacts: null })
    expect(write(6)).toBe(JO)
    db.delete(settings).where(eq(settings.key, 'new_contacts')).run()
  })
})

// ---- Google ----

describe('Google Calendar with a team', () => {
  const google = new FakeGoogle(), kims = google.add('kim@example.com')
  const settle = async () => { await eventsSettled(); await calendarIdle(); await eventsSettled() }
  const check = async () => { await settle(); for (const account of accountIds()) await inAccount(account, checkGoogle); await settle() }
  const live = (who: { events: Map<string, any> }) => [...who.events.values()].filter(e => e.status !== 'cancelled')
  const kimsBox = () => db.select().from(mailboxes).where(eq(mailboxes.email, kims.email)).get()!.id
  const writes = () => google.calls.filter(c => /^(POST|PATCH|DELETE)$/.test(c.method) && /calendar/.test(c.path)).map(c => `${c.method} ${c.email}${c.query.get('sendUpdates') === 'all' ? ' and tells' : ''}`)
  beforeAll(async () => { await google.start(); pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3_000, sendMs: 3_000, lookupMs: 2, paceMs: 0 }); startGoogle(); startBooking(); stopAll() })
  afterAll(() => google.stop())
  /** The first person has the main account, and Kim one of her own. */
  async function connect(kim = true) {
    sqlite.exec("delete from settings where key like 'google%'")
    google.events.clear(); kims.events.clear(); google.calm(); kims.calm()
    expect(await google.connect(app)).toMatchObject({ state: 'connected' })
    db.update(mailboxes).set({ memberId: FIRST_ID }).run()
    if (kim) { expect(await google.signIn(app, { calendar: true }, kims)).toMatchObject({ state: 'connected' }); db.update(mailboxes).set({ memberId: KIM }).where(eq(mailboxes.email, kims.email)).run() }
    await check()
    google.calls.length = 0
  }
  afterEach(async () => { google.calm(); kims.calm(); await settle(); sqlite.exec("delete from settings where key like 'google%'") })

  it('puts each meeting into the calendar of whoever has it, and moves it when somebody else gets it (trap 8)', async () => {
    await connect()
    const cal = make(), a = bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9), assignedId: FIRST_ID }), b = bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(10), assignedId: KIM })
    await settle()
    expect([live(google).map(e => e.summary), live(kims).map(e => e.summary)]).toEqual([[a.title], [b.title]])
    as(FIRST_ID, () => updateAppointment(a.id, { assignedId: KIM })); await settle()
    expect([live(google), live(kims).map(e => e.summary).sort()]).toEqual([[], [a.title, b.title].sort()])
    expect(getAppointment(a.id)).toMatchObject({ googleCalendarId: homeCalendar(KIM)!.id, status: 'confirmed', syncError: null })
    // What Google says about the old one does not cancel it, and nothing is there twice.
    await check(); await check()
    expect(getAppointment(a.id)).toMatchObject({ status: 'confirmed', assignedId: KIM })
    expect([live(google), live(kims)].map(x => x.length)).toEqual([0, 2])
    // Given away in bulk it goes the same way.
    as(FIRST_ID, () => assign({ what: 'appointments', ids: [a.id, b.id], to: { kind: 'member', id: FIRST_ID } })); await settle()
    expect([live(google).length, live(kims).length]).toEqual([2, 0])
  })
  it('gets it right when Google could not be reached meanwhile, also back and forth (53)', async () => {
    await connect()
    const cal = make(), a = bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9), assignedId: FIRST_ID }); await settle()
    const offline = () => { google.trouble(/calendar/, 'drop', 1000); kims.trouble(/calendar/, 'drop', 1000) }, online = async () => { google.calm(); kims.calm(); await check(); await check() }, give = async (to: string) => { as(FIRST_ID, () => updateAppointment(a.id, { assignedId: to })); await settle() }
    offline(); await give(KIM)
    expect(inAccount(MAIN, state).outbox).toHaveLength(2)
    await online()
    expect([live(google).length, live(kims).length]).toEqual([0, 1])
    offline(); await give(FIRST_ID); await give(KIM); await online()
    expect([live(google).length, live(kims).length]).toEqual([0, 1])
    offline(); await give(FIRST_ID); await give(KIM); await give(FIRST_ID); await online()
    expect([live(google).length, live(kims).length]).toEqual([1, 0])
    expect(inAccount(MAIN, state).outbox).toEqual([])
    expect(getAppointment(a.id)).toMatchObject({ googleEventId: live(google)[0].id, googleCalendarId: null, status: 'confirmed' })
    // With another change waiting already, which goes first. Taking it out afterwards would leave nobody with it.
    offline(); as(FIRST_ID, () => updateAppointment(a.id, { startAt: at(11) })); await settle(); await give(KIM); await give(FIRST_ID); await online()
    expect([live(google).map(e => new Date(e.start.dateTime).getTime()), live(kims)]).toEqual([[at(11)], []])
  })
  it('leaves nothing behind when it changes hands while Google is still answering', async () => {
    await connect()
    const a = bookAppointment({ calendarId: make().id, contactId: person().id, startAt: at(9), assignedId: FIRST_ID })
    google.onCall = key => { if (key.startsWith('POST /calendar')) { google.onCall = null; as(FIRST_ID, () => updateAppointment(a.id, { assignedId: KIM })) } }
    await settle(); await check(); await check()
    expect([live(google).length, live(kims).length]).toEqual([0, 1])
    expect(getAppointment(a.id)).toMatchObject({ assignedId: KIM, googleCalendarId: homeCalendar(KIM)!.id, status: 'confirmed' })
  })
  it('tells a guest who booked with a cancellation and a new invitation, or writes when the next one has no calendar', async () => {
    await connect()
    const cal = make(), event: BookingEvent = { action: 'booked', id: id(900), rev: 1, calendarId: cal.id, token: 'guest-token-guest-token', startAt: at(9), endAt: at(10), timezone: 'UTC', name: 'Ada Guest', email: 'ada.guest@client.test', answers: [], title: 'Call with Ada' }
    await takeBooking(event); await settle()
    expect(live(google)[0].attendees).toMatchObject([{ email: 'ada.guest@client.test' }])
    const mails = () => db.select().from(messages).where(eq(messages.toAddress, 'ada.guest@client.test')).all().length
    google.calls.length = 0
    as(FIRST_ID, () => updateAppointment(id(900), { assignedId: KIM })); await settle()
    expect(writes().sort()).toEqual([`DELETE ${google.email} and tells`, `POST ${kims.email} and tells`])
    expect(live(kims)[0].attendees).toMatchObject([{ email: 'ada.guest@client.test' }])
    expect(mails()).toBe(0)
    // Lee has no Google: the old one goes quietly, and the CRM writes to them.
    google.calls.length = 0
    as(FIRST_ID, () => updateAppointment(id(900), { assignedId: LEE })); await settle()
    expect(writes()).toEqual([`DELETE ${kims.email}`])
    expect([live(google), live(kims), mails()]).toEqual([[], [], 1])
  })
  it('invites the others of the team who are in it, and takes them off again', async () => {
    await connect()
    const a = bookAppointment({ calendarId: make().id, contactId: person().id, startAt: at(9), assignedId: FIRST_ID, withIds: [KIM, LEE] }); await settle()
    const guests = () => (live(google)[0].attendees ?? []).map((p: any) => p.email).sort()
    expect(guests()).toEqual([kims.email, 'lee@team.test'].sort())
    as(FIRST_ID, () => updateAppointment(a.id, { withIds: [LEE, JO] })); await settle()
    expect(guests()).toEqual(['jo@team.test', 'lee@team.test'])
    as(FIRST_ID, () => updateAppointment(a.id, { withIds: [] })); await settle()
    expect(guests()).toEqual([])
    await check(); await check()
    expect(inAccount(MAIN, state).outbox).toEqual([])
  })
  it('gives a first calendar only what belongs to that person (trap 9)', async () => {
    const cal = make(), mine = bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(9), assignedId: FIRST_ID }), hers = bookAppointment({ calendarId: cal.id, contactId: person().id, startAt: at(10), assignedId: KIM })
    await connect(false)
    expect(live(google).map(e => e.summary)).toEqual([mine.title])
    expect(await google.signIn(app, { calendar: true }, kims)).toMatchObject({ state: 'connected' })
    // Whose it is stands on the mailbox from the moment it is connected.
    db.update(mailboxes).set({ memberId: KIM }).where(eq(mailboxes.email, kims.email)).run()
    const { calendarShared } = await import('../server/providers/google-calendar.ts')
    calendarShared(); await check()
    expect([live(google).map(e => e.summary), live(kims).map(e => e.summary)]).toEqual([[mine.title], [hers.title]])
  })
  it('keeps what is in Kim\'s calendar to Kim: neither titles nor names of calendars', async () => {
    await connect()
    kims.putEvent({ id: 'doctor', summary: 'Secret doctor', start: { dateTime: new Date(at(9)).toISOString() }, end: { dateTime: new Date(at(10)).toISOString() } }); await check()
    const cal = make({ team: teamOfOne(KIM) }), look = <T>(who: string, fn: () => T) => as(who, fn, true)
    expect(look(FIRST_ID, () => listGoogleEvents(NOW, NOW + 3 * DAY))).toMatchObject([{ title: 'Busy', memberId: KIM }])
    expect(look(KIM, () => listGoogleEvents(NOW, NOW + 3 * DAY))).toMatchObject([{ title: 'Secret doctor', memberId: KIM }])
    expect(look(FIRST_ID, googleCalendarList).map(g => g.accountId)).toEqual([MAIN])
    expect(look(KIM, googleCalendarList).map(g => [g.accountId, g.home, g.mine])).toEqual([[kimsBox(), true, true]])
    expect(hours(freeSlots(cal.id, NOW, NOW + 3 * DAY), '2027-01-05')).toEqual([10, 11])
    // A guest runs into it: Kim reads what it was, in her own bell.
    await takeBooking({ action: 'booked', id: id(901), rev: 1, calendarId: cal.id, token: 'other-token-other-token', startAt: at(9), endAt: at(10), timezone: 'UTC', name: 'Cy Guest', email: 'cy.guest@client.test', answers: [], title: 'Call' })
    const said = db.select().from(notifications).all().filter(n => /Secret/.test(`${n.title} ${n.body}`))
    expect(said.map(n => n.memberId)).toEqual([KIM])
  })
  it('lets a teammate without a calendar use the shared one, and never the owner\'s own', async () => {
    await connect(false)
    expect(homeCalendar(LEE)).toBeUndefined()
    db.update(mailboxes).set({ memberId: null }).run()
    expect(homeCalendar(LEE)?.accountId).toBe(MAIN)
    const a = bookAppointment({ calendarId: make().id, contactId: person().id, startAt: at(9), assignedId: LEE }); await settle()
    expect(live(google).map(e => e.summary)).toEqual([a.title])
  })
})
