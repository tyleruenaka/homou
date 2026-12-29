import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { activities, appointments, assignLog, db, googleCalendars, googleEvents, mailboxes, members, messages, notifications, numbers, sqlite, turns } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, runAs } from '../server/lib/bus.ts'
import { setAccount } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { accountIds, inAccount, patchState, pointAtFakeGoogle, state } from '../server/providers/google-auth.ts'
import { calendarIdle, homeCalendar } from '../server/providers/google-calendar.ts'
import { checkGoogle, startGoogle } from '../server/providers/google-sync.ts'
import { startBooking, takeBooking } from '../server/services/booking.ts'
import { bookAppointment, createCalendar, getAppointment, updateAppointment } from '../server/services/calendars.ts'
import { createContact } from '../server/services/contacts.ts'
import { bringMemberBack, finishLeaving, leave } from '../server/services/leave.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { deliver, sendMessage } from '../server/services/messages.ts'
import { DEFAULT_BOOKING } from '../shared/booking.ts'
import { FIRST_ID, type Leaving } from '../shared/team.ts'
import { FakeGoogle } from './google-fake.ts'

/** What a leaving teammate had at Google: the meetings in their calendar, the mailbox, and the emails that wait. */
const DAY = 86_400_000, HOUR = 3_600_000
/** Later than today, because the database itself goes by the real clock. */
const NOW = Date.parse('2027-01-04T15:00:00Z')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, KIM = id(1), LEE = id(2), at = (h: number) => NOW + DAY + h * HOUR
const as = <T>(who: string, fn: () => T) => runAs({ actor: 'me', by: who, eyes: eyesOf(memberOf(who)!), looks: false, depth: 0 }, fn)
const google = new FakeGoogle('olive@example.com'), kims = google.add('kim@example.com'), lees = google.add('lee@example.com')
const settle = async () => { await eventsSettled(); await calendarIdle(); await eventsSettled() }
const check = async () => { await settle(); for (const account of accountIds()) await inAccount(account, checkGoogle); await settle() }
const live = (who: { events: Map<string, any> }) => [...who.events.values()].filter(e => e.status !== 'cancelled')
const boxOf = (email: string) => db.select().from(mailboxes).where(eq(mailboxes.email, email)).get(), header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'im').exec(raw)?.[1]
const writes = () => google.calls.filter(c => /^(POST|PATCH|DELETE)$/.test(c.method) && /calendar/.test(c.path)).map(c => `${c.method} ${c.email}${c.query.get('sendUpdates') === 'all' ? ' and tells' : ''}`).sort()
let n = 0
const person = (more: object = {}) => createContact({ name: `Maya ${++n}`, email: `maya${n}@client.test`, assignedId: KIM, ...more })
const gone = (more: Partial<Leaving> = {}, to = LEE) => { as(FIRST_ID, () => leave(KIM, { to: { kind: 'member', id: to }, mailbox: 'keep', messages: 'send', ...more }, memberOf(FIRST_ID)!)) }
/** What happens by itself in the minutes after. */
const minutes = async () => { for (let i = 0; i < 3; i++) { await finishLeaving(); await check() } await finishLeaving(); await settle() }

vi.setConfig({ testTimeout: 60_000 })
beforeAll(async () => { seed(); setAccount({ businessName: 'Acme', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', timezone: 'America/New_York' }); useFakeCloudflare('http://127.0.0.1:1'); await google.start(); pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3_000, sendMs: 3_000, lookupMs: 2, paceMs: 0 }); startGoogle(); startBooking(); stopAll() })
afterAll(() => google.stop())
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {})
  for (const t of [appointments, googleEvents, googleCalendars, notifications, turns, mailboxes, members, activities, assignLog, messages, numbers]) db.delete(t).run()
  sqlite.exec("delete from settings where key like 'google%' or key in ('main_account', 'old_mailboxes')")
  for (const g of [google, kims, lees]) { g.events.clear(); g.mail.clear(); g.calm() }
  db.insert(members).values([{ id: FIRST_ID, role: 'owner', status: 'active', short: '0' }, { id: KIM, name: 'Kim Lee', email: 'kim@example.com', signature: 'Best, Kim', status: 'active', short: 'kim111', joinedAt: 1, createdAt: 1 }, { id: LEE, name: 'Lee Novak', email: 'lee@example.com', signature: 'Lee', status: 'active', short: 'lee222', createdAt: 2 }]).run()
  await google.connect(app); await google.signIn(app, { calendar: true }, kims); await google.signIn(app, { calendar: true }, lees)
  for (const [email, memberId] of [[google.email, FIRST_ID], [kims.email, KIM], [lees.email, LEE]]) db.update(mailboxes).set({ memberId }).where(eq(mailboxes.email, email)).run()
  db.update(mailboxes).set({ name: 'Kim Lee', signature: 'Kim from Acme' }).where(eq(mailboxes.email, kims.email)).run()
  await check()
  google.calls.length = 0
})
afterEach(async () => { for (const g of [google, kims, lees]) g.calm(); await minutes(); undoWindow.ms = 0; vi.useRealTimers() })
const LINK = 'https://meet.google.com/abc-defg-hij', NEW = 'https://meet.google.com/new-made-one'
const SHARED = { mode: 'shared', shareBy: 'free', assignedFirst: true, assignContact: true, keepPerson: true, guestPicks: false } as const
const cal = () => createCalendar({ name: `Intro ${++n}`, durationMin: 60, booking: { ...DEFAULT_BOOKING, on: true } })

describe('meetings', () => {
  it('move into the calendar of whoever has them now, and the mailbox passes on once that is done', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }), old = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: Date.parse('2026-01-05T15:00:00Z'), assignedId: KIM }); await settle()
    expect([live(kims).length, live(lees).length]).toEqual([2, 0])
    gone()
    expect([getAppointment(a.id).assignedId, getAppointment(old.id).assignedId]).toEqual([LEE, KIM])
    // Until Google is through, nobody else has the mailbox, or their meetings would seem to be in the right calendar.
    expect(boxOf(kims.email)).toMatchObject({ memberId: KIM })
    await minutes()
    expect([live(kims).map(e => e.summary), live(lees).map(e => e.summary)]).toEqual([[old.title], [a.title]])
    expect(getAppointment(a.id)).toMatchObject({ googleCalendarId: homeCalendar(LEE)!.id, syncError: null })
    const box = boxOf(kims.email)!
    expect(box).toMatchObject({ memberId: LEE, name: '', signature: null })
    // Their calendar is private again, and only answers to them still arrive.
    expect(inAccount(box.id, state).syncCalendar).toBe(false)
    expect(db.select().from(googleCalendars).where(eq(googleCalendars.accountId, box.id)).all()).toEqual([])
    expect(homeCalendar(LEE)!.accountId).toBe(boxOf(lees.email)!.id)
    expect(memberOf(KIM)).toMatchObject({ status: 'left', leaving: null })
    await check(); await check()
    expect([getAppointment(a.id).status, live(lees).length]).toEqual(['confirmed', 1])
  })
  it('on Google Meet say why there is no link when nobody can make one, and get it with somebody who has a calendar', async () => {
    const JO = id(3)
    db.insert(members).values({ id: JO, name: 'Jo Berg', email: 'jo@example.com', status: 'active', short: 'jo3333', createdAt: 3 }).run()
    const type = createCalendar({ name: `Meet ${++n}`, durationMin: 30, locationType: 'google_meet' }), a = bookAppointment({ calendarId: type.id, contactId: person().id, startAt: at(5), assignedId: JO }), now = () => { const { location, syncError } = getAppointment(a.id); return [location, syncError] }
    await settle()
    expect(now()).toEqual(['Google Meet', 'Jo Berg has not connected one, so there is no link to join'])
    updateAppointment(a.id, { location: 'Cafe' }); await settle()
    expect(now()).toEqual(['Cafe', null])
    updateAppointment(a.id, { location: 'Google Meet' }); await settle()
    updateAppointment(a.id, { assignedId: LEE }); await settle()
    expect(now()).toEqual([expect.stringMatching(/^https:\/\/meet\.google\.com\//), null])
    // The link belongs to the event in Lee's calendar and goes with it.
    updateAppointment(a.id, { assignedId: KIM }); await settle(); await check()
    expect([live(lees).length, live(kims).length]).toEqual([0, 1])
    expect(now()).toEqual([live(kims)[0].hangoutLink, null])
  })
  it('take a teammate\'s own Meet room along, and say nothing about a link once they are off', async () => {
    const JO = id(3), room = 'https://meet.google.com/lees-room-abc', share = (id: string, place?: string) => ({ id, share: 1, ...(place && { place }) })
    db.insert(members).values({ id: JO, name: 'Jo Berg', email: 'jo@example.com', status: 'active', short: 'jo3333', createdAt: 3 }).run()
    const type = createCalendar({ name: `Rooms ${++n}`, durationMin: 30, locationType: 'google_meet', team: { ...SHARED, people: [share(KIM), share(LEE, room), share(JO)] } }), a = bookAppointment({ calendarId: type.id, contactId: person().id, startAt: at(6), assignedId: KIM }); await settle()
    updateAppointment(a.id, { assignedId: LEE }); await settle(); await check()
    expect([getAppointment(a.id).location, live(lees)[0].location, live(lees)[0].hangoutLink]).toEqual([room, room, undefined])
    updateAppointment(a.id, { assignedId: JO }); await settle()
    updateAppointment(a.id, { status: 'cancelled' }); await settle()
    expect(getAppointment(a.id)).toMatchObject({ location: 'Google Meet', syncError: null })
  })
  it('get a link that works when whoever left comes back, also in the calendar that everybody shares', async () => {
    const people = [{ id: KIM, share: 1 }, { id: LEE, share: 1, place: 'Office' }], type = createCalendar({ name: `Back ${++n}`, durationMin: 30, locationType: 'google_meet', team: { ...SHARED, people } })
    db.delete(mailboxes).where(inArray(mailboxes.email, [kims.email, lees.email])).run(); db.update(mailboxes).set({ memberId: null }).where(eq(mailboxes.email, google.email)).run()
    for (const id of accountIds()) if (id !== 'main') inAccount(id, () => patchState({ syncCalendar: false }))
    const a = bookAppointment({ calendarId: type.id, contactId: person().id, startAt: at(7), assignedId: KIM }); await settle()
    const event = () => { const { location, hangoutLink } = live(google).find(e => e.summary === a.title)!; return [getAppointment(a.id).location, location, hangoutLink] }
    expect(event()).toEqual([LINK, '', LINK])
    gone(); await minutes()
    expect(event()).toEqual(['Office', 'Office', undefined])
    bringMemberBack(KIM, memberOf(FIRST_ID)!); await minutes()
    expect(event()).toEqual([NEW, '', NEW])
  })
  it('go into the calendar of the first person when nobody gets them, and still happen', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }); await settle()
    as(FIRST_ID, () => leave(KIM, { to: { kind: 'nobody' }, mailbox: 'keep', messages: 'send' }, memberOf(FIRST_ID)!)); await minutes()
    expect([live(kims).length, live(google).map(e => e.summary)]).toEqual([0, [a.title]])
    expect(getAppointment(a.id)).toMatchObject({ assignedId: null, status: 'confirmed', syncError: null })
    expect(memberOf(KIM)!.status).toBe('left')
  })
  it('wait while Google cannot be reached, and go on by themselves', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }); await settle()
    kims.trouble(/calendar/, 'drop', 1000); lees.trouble(/calendar/, 'drop', 1000)
    gone(); await minutes()
    expect([memberOf(KIM)!.status, boxOf(kims.email)!.memberId, live(kims).length]).toEqual(['leaving', KIM, 1])
    for (const g of [kims, lees]) g.calm()
    await minutes()
    expect([memberOf(KIM)!.status, boxOf(kims.email)!.memberId, live(kims).length, live(lees).length]).toEqual(['left', LEE, 0, 1])
    expect(getAppointment(a.id).assignedId).toBe(LEE)
  })
  it('are not waited for when Google wants a sign-in only they could give, and somebody hears what is left to do', async () => {
    bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }); await settle()
    kims.revoked = true; sqlite.prepare('update settings set value = json_set(value, ?, ?) where key = ?').run('$.problem', 'sign_in', `google:${boxOf(kims.email)!.id}`)
    gone(); await finishLeaving(); await settle(); await finishLeaving()
    expect([memberOf(KIM)!.status, boxOf(kims.email)!.memberId, live(lees).length]).toEqual(['left', LEE, 1])
    expect(db.select().from(notifications).all().map(x => x.title)).toContain('A meeting is still in the Google calendar of kim@example.com as well')
    kims.revoked = false
  })
  it('tell nobody outside as long as Undo is there', async () => {
    await takeBooking({ action: 'booked', id: id(900), rev: 1, calendarId: cal().id, token: 'guest-token-guest-token', startAt: at(9), endAt: at(10), timezone: 'UTC', name: 'Ada Guest', email: 'ada.guest@client.test', answers: [], title: 'Call with Ada' })
    sqlite.prepare('update appointments set assigned_id = ? where id = ?').run(KIM, id(900)); await settle()
    const { emit } = await import('../server/lib/bus.ts'); emit('appointment.updated', { appointmentId: id(900), data: { given: true, from: FIRST_ID, to: KIM } }); await settle()
    expect(live(kims)).toHaveLength(1)
    google.calls.length = 0; undoWindow.ms = 6_000
    gone(); await finishLeaving(); await check()
    expect(writes()).toEqual([])
    expect(as(FIRST_ID, () => bringMemberBack(KIM, memberOf(FIRST_ID)!))).toMatchObject({ left: 0 })
    vi.setSystemTime(NOW + 60_000); await minutes()
    expect([writes(), getAppointment(id(900)).assignedId, live(kims).length]).toEqual([[], KIM, 1])
    gone(); vi.setSystemTime(NOW + 120_000); await finishLeaving(); await settle()
    expect(writes()).toEqual([`DELETE ${kims.email} and tells`, `POST ${lees.email} and tells`])
  })
  it('of somebody else, with them as one of the others, invite whoever is in them instead', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person({ assignedId: FIRST_ID }).id, startAt: at(1), assignedId: FIRST_ID, withIds: [KIM] }); await settle()
    const guests = () => (live(google)[0].attendees ?? []).map((g: { email: string }) => g.email).filter((e: string) => /kim|lee/.test(e))
    expect(guests()).toEqual(['kim@example.com'])
    gone(); await minutes()
    expect([getAppointment(a.id).withIds, guests()]).toEqual([[LEE], ['lee@example.com']])
    as(FIRST_ID, () => bringMemberBack(KIM, memberOf(FIRST_ID)!)); await minutes()
    expect([getAppointment(a.id).withIds, guests()]).toEqual([[KIM], ['kim@example.com']])
  })
  it('and the mailbox are nobody\'s when the one who got them leaves right after', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }); await settle()
    gone(); as(FIRST_ID, () => leave(LEE, { to: { kind: 'member', id: FIRST_ID }, mailbox: 'keep', messages: 'send' }, memberOf(FIRST_ID)!))
    await minutes()
    expect([getAppointment(a.id).assignedId, live(kims).length, live(lees).length, live(google).length]).toEqual([FIRST_ID, 0, 0, 1])
    expect([boxOf(kims.email)!.memberId, boxOf(lees.email)!.memberId, memberOf(KIM)!.status, memberOf(LEE)!.status]).toEqual([null, FIRST_ID, 'left', 'left'])
  })
  it('go back with whoever comes back, also when everything was done already', async () => {
    const a = bookAppointment({ calendarId: cal().id, contactId: person().id, startAt: at(1), assignedId: KIM }); await settle()
    gone(); await minutes()
    as(FIRST_ID, () => bringMemberBack(KIM, memberOf(FIRST_ID)!)); await minutes()
    expect([getAppointment(a.id).assignedId, live(kims).length, live(lees).length]).toEqual([KIM, 1, 0])
    expect(boxOf(kims.email)).toMatchObject({ memberId: KIM, name: 'Kim Lee', signature: 'Kim from Acme' })
    expect(inAccount(boxOf(kims.email)!.id, state).syncCalendar).toBe(true)
  })
})

describe('emails', () => {
  const later = (contactId: string) => as(KIM, () => sendMessage({ contactId, channel: 'email', subject: 'Hello', body: 'See you', scheduledAt: NOW + DAY })), sentBy = (who: typeof kims) => who.sent().map(m => m.raw), row = (x: string) => db.select().from(messages).where(eq(messages.id, x)).get()!
  it('that wait go out from the new person, with their address, name and signature', async () => {
    const m = await later(person().id)
    expect(m).toMatchObject({ mailboxId: boxOf(kims.email)!.id, memberId: KIM })
    gone()
    expect(row(m.id)).toMatchObject({ mailboxId: boxOf(lees.email)!.id, fromAddress: 'lee@example.com', memberId: LEE, status: 'scheduled' })
    await minutes(); await deliver(m.id)
    expect([sentBy(kims).length, sentBy(lees).length]).toEqual([0, 1])
    expect(header(sentBy(lees)[0], 'From')).toBe('Lee Novak <lee@example.com>')
    expect(sentBy(lees)[0]).not.toMatch(/Kim/)
  })
  it('go out from the old mailbox when the new person has none, without the old name', async () => {
    db.delete(mailboxes).where(eq(mailboxes.email, lees.email)).run();
    const m = await later(person().id), box = boxOf(kims.email)!.id
    gone()
    expect(row(m.id)).toMatchObject({ mailboxId: box, memberId: LEE })
    await deliver(m.id)
    expect(header(sentBy(kims)[0], 'From')).toBe('Lee Novak <kim@example.com>')
    expect(sentBy(kims)[0]).not.toMatch(/Kim (Lee|from)/)
    await minutes()
    expect(boxOf(kims.email)).toMatchObject({ memberId: LEE })
  })
  it('go out from the main mailbox when theirs ends and the new person has none', async () => {
    db.delete(mailboxes).where(eq(mailboxes.email, lees.email)).run()
    const m = await later(person().id)
    gone({ mailbox: 'disconnect' })
    expect(row(m.id)).toMatchObject({ mailboxId: null, fromAddress: 'olive@example.com', memberId: LEE })
    await minutes()
    expect([boxOf(kims.email), accountIds().length, memberOf(KIM)!.status]).toEqual([undefined, 2, 'left'])
    await deliver(m.id)
    expect(sentBy(google)).toHaveLength(1)
  })
  it('that may have gone out already never change their mailbox', async () => {
    const m = await later(person().id), box = boxOf(kims.email)!.id
    db.update(messages).set({ rfcMessageId: '<maybe@example.com>' }).where(eq(messages.id, m.id)).run()
    gone()
    expect(row(m.id)).toMatchObject({ mailboxId: box, memberId: LEE })
  })
  it('of colleagues leave a mailbox that ends', async () => {
    const m = await runAs({ actor: 'me', by: FIRST_ID, depth: 0 }, () => sendMessage({ contactId: person().id, channel: 'email', subject: 'Hello', body: 'Hi', scheduledAt: NOW + DAY, mailboxId: boxOf(kims.email)!.id }))
    gone({ mailbox: 'disconnect' })
    expect(row(m.id)).toMatchObject({ mailboxId: null, memberId: FIRST_ID })
  })
})
