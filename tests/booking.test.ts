import Sqlite from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { TABLES, type Env } from '../cloud/store.ts'
import page from '../cloud/worker.ts'
import { getTool, parseArgs } from '../server/ai/all-tools.ts'
import { app } from '../server/app.ts'
import { activities, appointments, db, googleCalendars, googleEvents, messages, notifications, opportunities } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { getAccount, setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { checkCloud, cloudUrl, startCloud } from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { calendarIdle } from '../server/providers/google-calendar.ts'
import { checkGoogle, startGoogle } from '../server/providers/google-sync.ts'
import { bookingDoc, bookingLink, personalPart, startBooking } from '../server/services/booking.ts'
import { bookAppointment, createCalendar, deleteAppointment, findAppointment, freeSlots, getAppointment, getCalendar, listGoogleEvents, saveBookingRules, updateAppointment, updateCalendar } from '../server/services/calendars.ts'
import { createContact, findByAddress, getContact } from '../server/services/contacts.ts'
import { buildContext } from '../server/services/context.ts'
import { render } from '../server/lib/merge.ts'
import { createField } from '../server/services/fields.ts'
import { createPipeline } from '../server/services/opportunities.ts'
import { resolveTag } from '../server/services/tags.ts'
import { DEFAULT_BOOKING, type BookingDoc, type BookingSettings } from '../shared/booking.ts'
import { openSlots } from '../shared/slots.ts'
import type { Availability, Calendar } from '../shared/types.ts'
import { fakeD1, FakeCloudflare } from './cloud-fake.ts'
import { FakeGoogle, googleError } from './google-fake.ts'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const everyDay = (start: string, end: string): Availability => Object.fromEntries(DAYS.map(d => [d, [{ start, end }]]))
const ny = (iso: string, offset = '-05:00') => Date.parse(`${iso}:00${offset}`)
/** Midnight in New York on Monday, January 4 2027. */
const NOW = Date.parse('2027-01-04T05:00:00Z')

const on = (extra: Partial<BookingSettings> = {}): BookingSettings => ({ ...DEFAULT_BOOKING, on: true, ...extra })
let made = 0
const make = (patch: Partial<Calendar> = {}) => createCalendar({ name: `Intro ${++made}`, durationMin: 60, intervalMin: 60, availability: everyDay('09:00', '12:00'), maxDaysAhead: 365, booking: on(), ...patch })

/** The page on its own, with whatever the CRM last left there. */
function site(doc: () => BookingDoc | null = bookingDoc) {
  const d1 = fakeD1(new Sqlite(':memory:'))
  for (const sql of [...TABLES, ...BOOKING_TABLES]) d1.sqlite.exec(sql)
  const env = { DB: d1, SYNC_KEY: 'sync', SIGN_KEY: 'sign' } as Env & { GOOGLE_CALENDAR?: string }
  const push = () => { const value = doc(); d1.sqlite.prepare('insert or replace into docs values (?, ?)').run('booking', JSON.stringify(value)) }
  push()
  const visit = (path: string, init: { method?: string; body?: unknown; ip?: string; headers?: Record<string, string> } = {}) =>
    page.fetch(new Request(`https://acme.test${path}`, { method: init.method ?? (init.body === undefined ? 'GET' : 'POST'), headers: { 'cf-connecting-ip': init.ip ?? `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, 'content-type': 'application/json', ...init.headers }, body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }), env, { waitUntil() {} })
  const data = async (path: string) => JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/s.exec(await (await visit(path)).text())![1])
  const book = async (slug: string, startAt: number, more: Record<string, unknown> = {}, ip?: string) => {
    const { ticket } = await data(`/b/${slug}`)
    vi.setSystemTime(Date.now() + 5_000)
    const res = await visit(`/b/${slug}`, { body: { id: crypto.randomUUID(), startAt, timezone: 'Europe/Berlin', name: 'Anna Lee', email: 'anna@client.test', answers: {}, ticket, ...more }, ip })
    return { status: res.status, ...await res.json() as any }
  }
  const change = async (token: string, body: unknown) => { const res = await visit(`/m/${token}`, { body }); return { status: res.status, ...await res.json() as any } }
  const events = () => d1.sqlite.prepare("select data from events where kind = 'booking' order by n").all().map((r: any) => JSON.parse(r.data))
  return { env, d1, push, visit, data, book, change, events }
}
const google0 = (startAt: number, endAt: number) => db.insert(googleEvents).values({ id: crypto.randomUUID(), title: 'Dentist', startAt, endAt }).run()
/** Wall clock times on one day somewhere. */
const wall = (slots: number[], day: string, timeZone: string) => slots.map(ms => new Date(ms).toLocaleString('sv-SE', { timeZone }).split(' ')).filter(p => p[0] === day).map(p => p[1].slice(0, 5))

// The page really runs here. On a busy computer that takes longer than the usual five seconds.
vi.setConfig({ testTimeout: 60_000 })
beforeAll(() => { seed(); setAccount({ businessName: 'Acme & Söhne' }); saveBookingRules({ daysOff: [], dailyLimits: {} }) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  setAccount({ timezone: 'America/New_York' })
  saveBookingRules({ daysOff: [], dailyLimits: {} })
  db.delete(appointments).run(); db.delete(googleEvents).run()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers() })

describe('open times on the page', () => {
  it('are the same as in the CRM, around buffers, days off, limits and busy events', async () => {
    const cal = make({ bufferBeforeMin: 15, bufferAfterMin: 30, minNoticeMin: 600, availability: everyDay('08:00', '20:00'), intervalMin: 15 }), other = make({ bufferAfterMin: 45 })
    saveBookingRules({ daysOff: [{ from: '2027-01-06', to: '2027-01-07' }], dailyLimits: { [cal.id]: 2 } })
    const person = createContact({ name: 'Kim', email: `kim${made}@client.test` }).id
    bookAppointment({ calendarId: cal.id, contactId: person, startAt: ny('2027-01-05T10:00') })
    for (const h of ['09:00', '15:00']) bookAppointment({ calendarId: cal.id, contactId: person, startAt: ny(`2027-01-08T${h}`) })
    bookAppointment({ calendarId: other.id, startAt: ny('2027-01-09T12:00') })
    db.insert(googleEvents).values([{ id: 'a', startAt: ny('2027-01-10T13:10'), endAt: ny('2027-01-10T14:05') }, { id: 'b', startAt: ny('2027-01-11T00:00'), endAt: ny('2027-01-12T00:00'), allDay: true }, { id: 'c', startAt: ny('2027-01-12T09:00'), endAt: ny('2027-01-12T19:00'), busy: false }]).run()
    db.insert(googleCalendars).values({ id: 'main/primary', accountId: 'main', calendarId: 'primary', name: 'Main', on: true, canWrite: true, primary: true }).onConflictDoNothing().run()
    const s = site(), { times } = await s.data(`/b/${cal.slug}`)
    expect(times.slots.length).toBeGreaterThan(500)
    expect(times.slots).toEqual(freeSlots(cal.id, NOW, times.until))
    expect(wall(times.slots, '2027-01-04', 'America/New_York')[0]).toBe('10:00')
    for (const day of ['2027-01-06', '2027-01-07', '2027-01-08', '2027-01-11']) expect(wall(times.slots, day, 'America/New_York')).toEqual([])
    const more = await (await s.visit(`/b/${cal.slug}/times?from=${times.until}&to=${times.until + 40 * DAY}`)).json() as any
    expect(more.slots).toEqual(freeSlots(cal.id, times.until, times.until + 40 * DAY))
  })
  it('keep the owner\'s hours on days when the clocks change, seen from anywhere', async () => {
    const cal = make(), s = site()
    const get = async (day: string) => (await (await s.visit(`/b/${cal.slug}/times?from=${Date.parse(`${day}T00:00Z`) - DAY}&to=${Date.parse(`${day}T00:00Z`) + 2 * DAY}`)).json() as any).slots as number[]
    for (const day of ['2027-03-13', '2027-03-14', '2027-03-15', '2027-11-06', '2027-11-07', '2027-11-08']) expect(wall(await get(day), day, 'America/New_York'), day).toEqual(['09:00', '10:00', '11:00'])
    // 9 AM in New York is already the next day in Auckland, half past in India and the middle of the night in Honolulu.
    expect(wall(await get('2027-01-05'), '2027-01-06', 'Pacific/Auckland').slice(0, 3)).toEqual(['03:00', '04:00', '05:00'])
    expect(wall(await get('2027-01-05'), '2027-01-05', 'Asia/Kolkata')).toEqual(['19:30', '20:30', '21:30'])
    expect(wall(await get('2027-01-05'), '2027-01-05', 'Pacific/Honolulu')).toEqual(['04:00', '05:00', '06:00'])
    // Between the two changes, New York and Berlin are an hour closer.
    expect(wall(await get('2027-03-20'), '2027-03-20', 'Europe/Berlin')).toEqual(['14:00', '15:00', '16:00'])
    expect(wall(await get('2027-03-29'), '2027-03-29', 'Europe/Berlin')).toEqual(['15:00', '16:00', '17:00'])
  })
  it('go on to the first open time when nothing is open for months', async () => {
    const cal = make({ minNoticeMin: 100 * 1440 }), s = site(), { times } = await s.data(`/b/${cal.slug}`)
    expect(times.slots[0]).toBe(freeSlots(cal.id, NOW, NOW + 200 * DAY)[0])
    expect((await s.data(`/b/${make({ availability: {} }).slug}`.replace(/^.*$/, m => { s.push(); return m }))).times).toMatchObject({ slots: [], until: Number.MAX_SAFE_INTEGER })
  })
  it('stop where the owner said, and leave out what is over', async () => {
    const cal = make({ maxDaysAhead: 3 }), s = site()
    const { times } = await s.data(`/b/${cal.slug}`)
    expect(times.slots.at(-1)).toBeLessThanOrEqual(NOW + 3 * DAY)
    expect(times.until).toBe(Number.MAX_SAFE_INTEGER)
    vi.setSystemTime(ny('2027-01-04T10:30'))
    expect(wall((await s.data(`/b/${cal.slug}`)).times.slots, '2027-01-04', 'America/New_York')).toEqual(['11:00'])
  })
})

describe('booking', () => {
  it('takes a booking, tells the CRM and gives the time to nobody else', async () => {
    const cal = make(), s = site(), at = ny('2027-01-05T10:00')
    const r = await s.book(cal.slug, at, { answers: { phone: '+1 415 555 0123', notes: 'Hello\nthere', made_up: 'x' } })
    expect(r).toMatchObject({ status: 200, booking: { startAt: at, endAt: at + HOUR, state: 'on', waiting: false, canMove: true, canCancel: true } })
    expect(s.events()).toMatchObject([{ action: 'booked', rev: 1, calendarId: cal.id, startAt: at, timezone: 'Europe/Berlin', name: 'Anna Lee', email: 'anna@client.test', title: `${cal.name} with Anna Lee`, answers: [{ id: 'phone', value: '+1 415 555 0123' }, { id: 'notes', value: 'Hello\nthere' }] }])
    const again = await s.book(cal.slug, at, { email: 'bob@client.test' })
    expect(again).toMatchObject({ status: 409, code: 'taken' })
    expect(again.slots).not.toContain(at)
    expect(again.slots).toContain(at + HOUR)
    // Neither the page nor its table says who booked.
    expect(JSON.stringify(s.d1.sqlite.prepare('select * from bookings').all())).not.toMatch(/anna/i)
  })
  it('lets exactly one of many people have a time they all want at once', async () => {
    const cal = make(), group = make({ perSlot: 3 }), s = site(), at = ny('2027-01-05T10:00')
    const { ticket } = await s.data(`/b/${cal.slug}`), other = (await s.data(`/b/${group.slug}`)).ticket
    vi.setSystemTime(Date.now() + 5_000)
    const go = (slug: string, t: string, n: number) => Promise.all(Array.from({ length: n }, async (_, i) => (await s.visit(`/b/${slug}`, { body: { id: crypto.randomUUID(), startAt: at + (slug === group.slug ? DAY : 0), timezone: 'UTC', name: `P ${i}`, email: `p${i}@client.test`, answers: {}, ticket: t } })).status))
    const one = await go(cal.slug, ticket, 6)
    expect(one.filter(x => x === 200)).toHaveLength(1)
    expect(one.filter(x => x === 409)).toHaveLength(5)
    const three = await go(group.slug, other, 5)
    expect(three.filter(x => x === 200)).toHaveLength(3)
    expect(s.d1.sqlite.prepare('select count(*) n from bookings').get()).toEqual({ n: 4 })
    expect(s.events()).toHaveLength(4)
  })
  it('gives a time to one person also when others take other times in the same moment', async () => {
    const cal = make(), s = site(), { ticket } = await s.data(`/b/${cal.slug}`)
    vi.setSystemTime(Date.now() + 5_000)
    // Whoever looked before two others had booked may not get one of theirs.
    const all = await Promise.all(['10:00', '11:00', '10:00', '11:00', '10:00', '09:00', '09:00', '10:00'].map(async (h, i) => (await s.visit(`/b/${cal.slug}`, { body: { id: crypto.randomUUID(), startAt: ny(`2027-01-05T${h}`), timezone: 'UTC', name: `P ${i}`, email: `q${i}@client.test`, answers: {}, ticket } })).status))
    expect(all.filter(x => x === 200)).toHaveLength(3)
    expect(new Set(s.events().map(e => e.startAt)).size).toBe(3)
  })
  it('counts bookings on every type together, with the free time each wants', async () => {
    const strict = make({ bufferAfterMin: 60 }), plain = make(), s = site()
    await s.book(strict.slug, ny('2027-01-05T09:00'))
    expect(wall((await s.data(`/b/${plain.slug}`)).times.slots, '2027-01-05', 'America/New_York')).toEqual(['11:00'])
  })
  it('stops at the most per day, with nobody at the Mac', async () => {
    const cal = make()
    saveBookingRules({ dailyLimits: { [cal.id]: 2 } })
    const s = site()
    expect((await s.book(cal.slug, ny('2027-01-05T09:00'))).status).toBe(200)
    expect((await s.book(cal.slug, ny('2027-01-05T10:00'), { email: 'b@client.test' })).status).toBe(200)
    expect((await s.book(cal.slug, ny('2027-01-05T11:00'), { email: 'c@client.test' })).code).toBe('taken')
    expect((await s.book(cal.slug, ny('2027-01-06T11:00'), { email: 'c@client.test' })).status).toBe(200)
  })
  it('answers a repeated request with the same booking', async () => {
    const cal = make(), s = site(), id = crypto.randomUUID(), at = ny('2027-01-05T10:00')
    const a = await s.book(cal.slug, at, { id }), b = await s.book(cal.slug, at, { id })
    expect(b).toEqual(a)
    expect(s.events()).toHaveLength(1)
    // Knowing the number of somebody's booking is not enough to get at it.
    expect((await s.book(cal.slug, at, { id, email: 'else@client.test' })).booking).toBeUndefined()
  })
  it('refuses times that are not offered', async () => {
    const cal = make({ minNoticeMin: 120 }), s = site()
    for (const at of [ny('2027-01-05T09:30'), ny('2027-01-05T20:00'), NOW - DAY, ny('2027-01-04T01:00'), ny('2029-01-05T09:00')]) expect((await s.book(cal.slug, at)).status).toBe(409)
    for (const startAt of ['soon', null, -5, 1.5, 1e300, {}]) expect([400, 409]).toContain((await s.book(cal.slug, startAt as number)).status)
  })
  it('checks what was typed, in words that help', async () => {
    const cal = make({ booking: on({ fields: [{ id: 'size', label: 'Team size', type: 'select', required: true, options: ['1', '2 to 10'] }, { id: 'ok', label: 'I agree', type: 'checkbox', required: true }, { id: 'tel', label: 'Phone', type: 'phone', required: false }] }) }), s = site()
    const r = await s.book(cal.slug, ny('2027-01-05T10:00'), { name: ' ', email: 'anna', answers: { size: '99', tel: 'call me' } })
    expect(r).toMatchObject({ status: 422, errors: { name: expect.any(String), email: expect.any(String), size: 'Pick one', ok: expect.any(String), tel: expect.any(String) } })
    expect((await s.book(cal.slug, ny('2027-01-05T10:00'), { answers: { size: '1', ok: true } })).status).toBe(200)
  })
  it('asks for a number when it is a phone call', async () => {
    const cal = make({ locationType: 'phone', booking: on({ fields: [] }) }), s = site()
    expect((await s.book(cal.slug, ny('2027-01-05T10:00'))).errors).toMatchObject({ phone: 'Fill this in' })
  })
})

describe('keeping junk out', () => {
  it('turns away robots, old pages and floods', async () => {
    const cal = make(), s = site(), at = ny('2027-01-05T10:00')
    expect((await s.book(cal.slug, at, { extra: 'buy now' })).status).toBe(400)
    expect((await s.book(cal.slug, at, { ticket: 'made.up' })).code).toBe('stale')
    const { ticket } = await s.data(`/b/${cal.slug}`), body = { id: crypto.randomUUID(), startAt: at, name: 'A', email: 'a@client.test', answers: {}, ticket }
    expect(await (await s.visit(`/b/${cal.slug}`, { body })).json()).toMatchObject({ code: 'stale', ticket })
    // A ticket of another page does not count.
    vi.setSystemTime(Date.now() + 5_000)
    expect(await (await s.visit(`/b/${make().slug}`, { body })).json()).toMatchObject({ error: expect.any(String) })
    const wide = make({ availability: everyDay('00:00', '24:00'), intervalMin: 15, durationMin: 15 }); s.push()
    const tries = []
    for (let i = 0; i < 15; i++) tries.push((await s.book(wide.slug, ny('2027-01-08T00:00') + i * HOUR, { email: `f${i}@client.test` }, '198.51.100.4')).status)
    expect(tries.filter(x => x === 200)).toHaveLength(12)
    expect(tries.at(-1)).toBe(429)
    vi.setSystemTime(Date.now() + HOUR)
    expect((await s.book(wide.slug, ny('2027-01-09T00:00'), { email: 'later@client.test' }, '198.51.100.4')).status).toBe(200)
    expect(JSON.stringify(s.d1.sqlite.prepare('select * from booking_tries').all())).not.toContain('198.51')
  })
  it('lets one email address hold only a few times', async () => {
    const cal = make(), s = site(), got = []
    for (let i = 0; i < 6; i++) got.push((await s.book(cal.slug, ny('2027-01-05T10:00') + i * DAY)).status)
    expect(got).toEqual([200, 200, 200, 200, 200, 429])
  })
  it('has one page with every type that is on, only when the owner wants one', async () => {
    const evil = '<img src=x onerror=alert(1)>', [a, b, off] = [make({ name: `Demo ${evil}`, description: 'Look around' }), make({ durationMin: 45 }), make({ booking: on({ on: false }) })], s = site()
    expect((await s.visit('/b')).status).toBe(404)
    saveBookingRules({ listPage: true }); s.push()
    try {
      const res = await s.visit('/b'), html = await res.text()
      expect([res.status, res.headers.get('x-robots-tag')]).toEqual([200, 'noindex'])
      expect(html).toContain(`href="/b/${a.slug}"`); expect(html).toContain(`href="/b/${b.slug}"`); expect(html).toContain('45 min'); expect(html).toContain('60 min. Look around')
      expect(html).not.toContain(`/b/${off.slug}"`); expect(html).not.toContain('<img')
      expect((await s.visit(`/b/${a.slug}`)).status).toBe(200)
      expect((await s.visit('/b', { method: 'POST', body: {} })).status).toBe(404)
    } finally { saveBookingRules({ listPage: false }) }
  })
  it('stands inside another website only at the address made for that', async () => {
    const cal = make(), s = site(), token = (await s.book(cal.slug, ny('2027-01-05T10:00'))).booking.token
    const framed = async (path: string) => /frame-ancestors ([^;]+)/.exec((await s.visit(path)).headers.get('content-security-policy')!)![1]
    for (const path of [`/b/${cal.slug}`, `/m/${token}`, `/m/${token}?embed=light`, '/b/nothing', '/', '/?embed=light']) expect(await framed(path), path).toBe("'none'")
    for (const path of [`/b/${cal.slug}?embed=light`, `/b/${cal.slug}?embed=x`, '/b/nothing?embed=dark']) expect(await framed(path), path).toBe('*')
    expect((await s.data(`/b/${cal.slug}?embed=x`)).embed).toBe('light')
    expect((await s.data(`/b/${cal.slug}`)).embed).toBeUndefined()
    expect(await (await s.visit('/b/nothing?embed=light')).text()).toContain(':root{color-scheme:light}')
    const res = await s.visit(`/b/${cal.slug}/embed.js`), code = await res.text()
    expect([res.status, res.headers.get('content-type'), res.headers.get('cross-origin-resource-policy')]).toEqual([200, 'text/javascript; charset=utf-8', 'cross-origin'])
    expect(code).toContain(`"https://acme.test/b/${cal.slug}?embed=light"`)
    expect(await (await s.visit(`/b/${cal.slug}/embed.js?theme=auto`)).text()).toContain(`${cal.slug}?embed=auto`)
  })
  it('never lets anything typed become part of the page', async () => {
    const evil = '</script><script>alert(1)</script><img src=x onerror=alert(1)>'
    setAccount({ businessName: evil })
    const cal = make({ name: evil, description: `${evil}\u2028`, booking: on({ headline: evil, thanks: evil, fields: [{ id: 'q', label: evil, type: 'text', required: false }] }) }), s = site()
    const res = await s.visit(`/b/${cal.slug}`), html = await res.text()
    expect(html.match(/<script/g)).toHaveLength(2)
    expect(html).not.toMatch(/<img|<script>alert/)
    const csp = res.headers.get('content-security-policy')!, nonce = /script-src 'nonce-([\w-]{20,})'/.exec(csp)![1]
    expect(csp).toMatch(/default-src 'none'/)
    expect(csp).not.toMatch(/unsafe/)
    expect(html).toContain(`<script nonce="${nonce}">`)
    expect(await (await s.visit(`/b/${cal.slug}`)).text()).not.toContain(nonce)
    // Links in a name would go out to strangers with Google's invitation.
    expect((await s.book(cal.slug, ny('2027-01-05T10:00'), { name: 'Win at https://bad.test/x' })).errors).toHaveProperty('name')
    expect((await s.book(cal.slug, ny('2027-01-05T10:00'), { name: `A${'\u202e'}nna\u0000 \n Lee`, answers: { q: evil } })).status).toBe(200)
    expect(s.events().at(-1)).toMatchObject({ name: 'Anna Lee' })
    setAccount({ businessName: 'Acme & Söhne' })
  })
  it('survives requests that make no sense', async () => {
    const cal = make(), s = site()
    for (const body of ['', 'null', '[]', '"x"', '{', '{"answers":[1,2]}', '{"name":{"a":1},"email":["x"]}', JSON.stringify({ answers: { __proto__: 1, constructor: 'x' } }), 'x'.repeat(30_000)]) expect((await s.visit(`/b/${cal.slug}`, { body })).status, body.slice(0, 20)).toBeGreaterThanOrEqual(400)
    for (const path of ['/b/', '/b/nope', "/b/x'%20or%201=1", `/b/${cal.slug}/x`, '/m/', '/m/short', `/m/${'a'.repeat(22)}`, `/b/${cal.slug}/times`, `/b/${cal.slug}/times?from=x&to=1`, `/b/${cal.slug}/times?from=1&to=1e99`]) expect((await s.visit(path)).status, path).toBeGreaterThanOrEqual(400)
    expect((await s.visit(`/b/${cal.slug.toUpperCase()}`)).status).toBe(200)
    expect((await s.visit(`/b/${cal.slug}`, { method: 'HEAD' })).status).toBe(200)
    expect((await s.visit(`/b/${cal.slug}`, { method: 'DELETE' })).status).toBe(404)
    updateCalendar(cal.id, { booking: { on: false } }); s.push()
    expect(getCalendar(cal.id).booking.fields).toHaveLength(2)
    expect((await s.visit(`/b/${cal.slug}`)).status).toBe(404)
  })
})

describe('links made for one person', () => {
  it('fill in the form, and cannot be read or changed', async () => {
    const cal = make(), s = site(), c = createContact({ name: 'Zoë Müller', email: 'zoe@client.test' })
    const part = personalPart(c)
    expect(part.length).toBeLessThan(70)
    expect(personalPart(c)).toBe(part)
    expect(Buffer.from(part, 'base64url').toString('latin1')).not.toMatch(/zoe|client/i)
    expect((await s.data(`/b/${cal.slug}?c=${part}`)).guest).toEqual({ name: 'Zoë Müller', email: 'zoe@client.test' })
    for (const bad of [`${part.slice(0, 10)}${part[10] === 'A' ? 'B' : 'A'}${part.slice(11)}`, part.slice(4), 'x'.repeat(60), '%00', '']) expect((await s.data(`/b/${cal.slug}?c=${bad}`)).guest).toBeUndefined()
    const phoneOnly = createContact({ name: 'No Mail', phone: '+14155550177' })
    await s.book(cal.slug, ny('2027-01-05T10:00'), { name: 'No Mail', email: 'nomail@client.test', c: personalPart(phoneOnly) })
    expect(s.events()[0].known).toEqual({ name: 'No Mail', email: '', id: phoneOnly.id })
  })
})

describe('moving and cancelling', () => {
  it('moves, frees the old time, and cancels', async () => {
    const cal = make(), s = site(), at = ny('2027-01-05T10:00')
    const { booking } = await s.book(cal.slug, at)
    const own = async () => (await s.data(`/m/${booking.token}`)).booking
    expect(await own()).toMatchObject({ startAt: at, state: 'on' })
    const { slots } = await (await s.visit(`/m/${booking.token}/times?from=${NOW}&to=${NOW + 3 * DAY}`)).json() as any
    expect(slots).toContain(at)
    expect((await s.change(booking.token, { action: 'move', startAt: at + 30 * MIN })).code).toBe('taken')
    expect((await s.change(booking.token, { action: 'move', startAt: at + DAY, timezone: 'Asia/Kolkata' })).booking).toMatchObject({ startAt: at + DAY, state: 'on' })
    const { times } = await s.data(`/b/${cal.slug}`)
    expect(times.slots).toContain(at)
    expect(times.slots).not.toContain(at + DAY)
    const ics = await s.visit(`/m/${booking.token}/appointment.ics`), text = await ics.text()
    expect(ics.headers.get('content-type')).toMatch(/text\/calendar/)
    expect(text).toContain('DTSTART:20270106T150000Z\r\n')
    expect(text.split('\r\n').every(l => Buffer.byteLength(l) <= 75)).toBe(true)
    expect((await s.change(booking.token, { action: 'cancel', reason: 'Sick' })).booking.state).toBe('cancelled')
    expect((await s.change(booking.token, { action: 'cancel' })).booking.state).toBe('cancelled')
    expect((await s.change(booking.token, { action: 'move', startAt: at })).status).toBe(409)
    expect(await own()).toMatchObject({ state: 'cancelled', canMove: false, canCancel: false })
    expect((await s.data(`/b/${cal.slug}`)).times.slots).toContain(at + DAY)
    expect(s.events().map((e: any) => [e.action, e.rev])).toEqual([['booked', 1], ['moved', 2], ['cancelled', 3]])
  })
  it('only allows what the owner allows, and nothing once it started', async () => {
    const cal = make({ booking: on({ allowCancel: false }) }), s = site(), at = ny('2027-01-05T10:00')
    const { booking } = await s.book(cal.slug, at)
    expect(booking).toMatchObject({ canMove: true, canCancel: false })
    expect((await s.change(booking.token, { action: 'cancel' })).status).toBe(409)
    vi.setSystemTime(at + MIN)
    expect((await s.change(booking.token, { action: 'move', startAt: at + DAY })).status).toBe(409)
    expect((await s.data(`/m/${booking.token}`)).booking.state).toBe('over')
  })
  it('keeps going with what the CRM says once the CRM has it', async () => {
    const cal = make(), s = site(), at = ny('2027-01-05T10:00')
    const { booking } = await s.book(cal.slug, at)
    const { takeBooking } = await import('../server/services/booking.ts')
    for (const e of s.events()) await takeBooking(e)
    const a = findAppointment(s.events()[0].id)!
    expect(a).toMatchObject({ startAt: at, manageToken: booking.token, source: 'booking' })
    // The owner moves it by hand.
    updateAppointment(a.id, { startAt: at + HOUR }); s.push()
    expect((await s.data(`/m/${booking.token}`)).booking.startAt).toBe(at + HOUR)
    // The guest moves it back before the Mac wakes up, and then the owner's change is the older one.
    expect((await s.change(booking.token, { action: 'move', startAt: at })).status).toBe(200)
    s.push()
    expect((await s.data(`/m/${booking.token}`)).booking.startAt).toBe(at)
    for (const e of s.events()) await takeBooking(e)
    expect(getAppointment(a.id).startAt).toBe(at)
    deleteAppointment(a.id); s.push()
    expect((await s.data(`/m/${booking.token}`)).booking.state).toBe('cancelled')
    expect((await s.data(`/b/${cal.slug}`)).times.slots).toContain(at)
  })
  it('still shows and cancels what is booked after the type was turned off', async () => {
    const cal = make(), s = site(), { booking } = await s.book(cal.slug, ny('2027-01-05T10:00'))
    updateCalendar(cal.id, { active: false }); s.push()
    expect((await s.visit(`/b/${cal.slug}`)).status).toBe(404)
    expect((await s.data(`/m/${booking.token}`)).booking).toMatchObject({ state: 'on', canMove: false, canCancel: true, again: null })
    expect((await s.change(booking.token, { action: 'cancel' })).booking.state).toBe('cancelled')
  })
  it('keeps the length the owner gave it, and only offers times where that fits', async () => {
    const cal = make({ availability: everyDay('09:00', '15:00') }), s = site(), at = ny('2027-01-05T10:00')
    const { booking } = await s.book(cal.slug, at)
    const { takeBooking } = await import('../server/services/booking.ts')
    for (const e of s.events()) await takeBooking(e)
    updateAppointment(s.events()[0].id, { endAt: at + 2 * HOUR })
    google0(ny('2027-01-06T12:00'), ny('2027-01-06T13:00')); s.push()
    expect((await s.data(`/m/${booking.token}`)).minutes).toBe(120)
    const { slots } = await (await s.visit(`/m/${booking.token}/times?from=${NOW}&to=${NOW + 3 * DAY}`)).json() as any
    expect(wall(slots, '2027-01-06', 'America/New_York')).toEqual(['09:00', '10:00', '13:00'])
    expect((await s.change(booking.token, { action: 'move', startAt: ny('2027-01-06T11:00') })).code).toBe('taken')
    expect((await s.change(booking.token, { action: 'move', startAt: ny('2027-01-06T10:00') })).booking).toMatchObject({ startAt: ny('2027-01-06T10:00'), endAt: ny('2027-01-06T12:00') })
  })
  it('works for one the owner made, too', async () => {
    const cal = make({ booking: { ...DEFAULT_BOOKING } }), s0 = createContact({ name: 'Hand Made', email: `hand${made}@client.test` })
    const a = bookAppointment({ calendarId: cal.id, contactId: s0.id, startAt: ny('2027-01-05T10:00') }), s = site()
    expect((await s.change(a.manageToken!, { action: 'move', startAt: ny('2027-01-06T10:00') })).booking).toMatchObject({ startAt: ny('2027-01-06T10:00'), again: null })
    expect(s.events()).toMatchObject([{ action: 'moved', id: a.id, rev: 1 }])
  })
})

describe('from the page into the CRM', () => {
  const cloudflare = new FakeCloudflare(), google = new FakeGoogle()
  const events: CrmEvent[] = []
  const api = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
  const visit = (path: string, body?: unknown) => cloudflare.visit(`${cloudUrl()}${path}`, { ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }), ip: `203.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` })
  const data = async (path: string) => JSON.parse(/id="data">(.*?)<\/script>/s.exec(await (await visit(path)).text())![1])
  /** What a visitor does. */
  const book = async (slug: string, startAt: number, more: Record<string, unknown> = {}, query = '') => {
    const { ticket } = await data(`/b/${slug}${query}`)
    vi.setSystemTime(Date.now() + 5_000)
    const id = crypto.randomUUID()
    return { id, ...await (await visit(`/b/${slug}`, { id, startAt, timezone: 'America/Los_Angeles', name: 'Ada Byron', email: 'ada@client.test', answers: {}, ticket, ...more })).json() as any }
  }
  const change = async (token: string, body: unknown) => (await visit(`/m/${token}`, body)).json() as any
  const settle = async () => { await eventsSettled(); await calendarIdle(); await eventsSettled() }
  // Twice, because the first may join a check that started before the last change.
  const sync = async () => { await settle(); await checkCloud(); await checkCloud(); await settle() }
  const syncGoogle = async () => { await settle(); expect(await checkGoogle()).toBeNull(); await settle() }
  const news = () => db.select().from(notifications).all().map(n => `${n.title} | ${n.body}`)
  const mails = (contactId: string) => db.select().from(messages).where(eq(messages.contactId, contactId)).all().filter(m => m.channel === 'email')
  const callback = (link: string, who?: FakeGoogle) => app.request(`http://localhost:4747/api/google/callback?${new URLSearchParams(google.approve(link, who))}`, { headers: { host: 'localhost:4747', 'sec-fetch-site': 'cross-site' } }, { door: 'home' })
  async function signIn() {
    expect(await google.connect(app)).toMatchObject({ state: 'connected' })
    await syncGoogle()
  }

  beforeAll(async () => {
    await cloudflare.start(); await google.start()
    useFakeCloudflare(cloudflare.url)
    Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 1, request: 2_000 })
    pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3_000, sendMs: 3_000, lookupMs: 2, paceMs: 0 })
    setSetting('practice_mode', true)
    onEvent(e => { events.push(e) })
    startGoogle(); startBooking(); startCloud(); stopAll()
    const { status } = await api('POST', '/cloud/connect', { token: cloudflare.addToken([cloudflare.addAccount()]) })
    expect(status).toBe(200)
  })
  afterAll(() => { cloudflare.stop(); google.stop() })
  beforeEach(async () => { await sync(); events.length = 0; google.calls.length = 0; google.calm(); db.delete(notifications).run() })

  it('adds the person, their answers, tags and an opportunity, and starts automations as if they did it', async () => {
    const pipeline = createPipeline({ name: 'Demos', stages: [{ name: 'Booked' }, { name: 'Done' }] }), tag = resolveTag('Demo'), field = createField({ object: 'contact', name: 'Team size', type: 'select', options: ['1', '2 to 10'] })
    const cal = make({ name: 'Demo call', titleTemplate: '{{calendar.name}}: {{contact.first_name}} {{contact.phone | no phone}} by {{location.name}}', booking: on({ tagIds: [tag.id, 'deleted'], opportunity: { pipelineId: pipeline.id, stageId: pipeline.stages[0].id }, thanks: 'Bring your questions.', fields: [{ id: 'p', label: 'Phone', type: 'phone', required: false, saveTo: 'contact.phone' }, { id: 't', label: 'How many are you?', type: 'select', required: true, options: ['1', '2 to 10'], saveTo: `contact.${field.key}` }, { id: 'c', label: 'Company', type: 'text', required: false, saveTo: 'contact.company_name' }] }) })
    await sync()
    const at = ny('2027-01-05T10:00'), r = await book(cal.slug, at, { answers: { p: '(415) 555-0142', t: '2 to 10', c: 'Engines Ltd' } })
    await sync()
    const a = getAppointment(r.id), c = getContact(a.contactId!)
    expect(c).toMatchObject({ name: 'Ada Byron', email: 'ada@client.test', phone: '+14155550142', type: 'lead', source: 'Booking page', companyName: 'Engines Ltd', timezone: 'America/Los_Angeles', custom: { [field.key]: '2 to 10' }, tags: [{ name: 'Demo' }] })
    expect(a).toMatchObject({ title: 'Demo call: Ada (415) 555-0142 by Acme & Söhne', source: 'booking', status: 'confirmed', startAt: at, guestTimezone: 'America/Los_Angeles', manageToken: r.booking.token, answers: [{ label: 'Name', value: 'Ada Byron' }, { label: 'Email', value: 'ada@client.test' }, { label: 'Phone', value: '(415) 555-0142' }, { label: 'How many are you?', value: '2 to 10' }, { label: 'Company', value: 'Engines Ltd' }] })
    expect(render('{{appointment.answers}}', buildContext({ appointmentId: a.id }))).toBe('Phone: (415) 555-0142\nHow many are you?: 2 to 10\nCompany: Engines Ltd')
    expect(db.select().from(opportunities).where(eq(opportunities.contactId, c.id)).all()).toMatchObject([{ id: a.opportunityId, stageId: pipeline.stages[0].id }])
    expect(events.filter(e => e.type === 'appointment.booked')).toMatchObject([{ actor: 'contact', depth: 0, appointmentId: a.id, contactId: c.id }])
    expect(db.select().from(activities).where(eq(activities.contactId, c.id)).all().find(x => x.type === 'appointment_booked')).toMatchObject({ actor: 'contact' })
    expect(news()).toEqual(['Ada Byron booked Demo call | Tuesday, January 5, 10:00 AM'])
    expect(events.filter(e => e.type === 'contact.updated')).toHaveLength(1)
    // No Google here, so the CRM writes to them, in their own timezone.
    const [mail] = mails(c.id)
    expect(mail).toMatchObject({ subject: 'Booked: Demo call, Tue, Jan 5 at 7:00 AM', source: 'workflow', toAddress: 'ada@client.test' })
    expect(mail.body).toMatch(/7:00 AM to 8:00 AM \(Pacific Time\)/)
    expect(mail.body).toMatch(/Bring your questions\./)
    expect(mail.body).toContain(`${cloudUrl()}/m/${a.manageToken}`)
    // Booking again uses the open opportunity instead of adding a second one.
    await book(cal.slug, at + DAY, { answers: { t: '1', p: '+1 415.555.0142' } }); await sync()
    expect(getContact(c.id)).toMatchObject({ additionalPhones: [], custom: { [field.key]: '1' } })
    expect(db.select().from(opportunities).where(eq(opportunities.contactId, c.id)).all()).toHaveLength(1)
    await sync()
    expect(db.select().from(appointments).where(eq(appointments.contactId, c.id)).all()).toHaveLength(2)
  })
  it('recognizes people it knows, also behind another address, but not whoever a link was passed on to', async () => {
    const cal = make(); await sync()
    const cold = createContact({ name: 'Grace Hopper', email: 'grace@navy.test', type: 'cold' }), url = bookingLink(cal, cold).url!
    const part = new URL(url).search
    expect((await data(`/b/${cal.slug}${part}`)).guest).toEqual({ name: 'Grace Hopper', email: 'grace@navy.test' })
    const c = part.slice(3), at = ny('2027-01-05T09:00')
    const one = await book(cal.slug, at, { name: 'grace hopper', email: 'grace@home.test', c }, part), two = await book(cal.slug, at + HOUR, { name: 'Bob', email: 'bob@navy.test', c }, part)
    await sync()
    expect(getAppointment(one.id).contactId).toBe(cold.id)
    expect(getContact(cold.id)).toMatchObject({ type: 'lead', email: 'grace@navy.test', additionalEmails: ['grace@home.test'] })
    expect(mails(cold.id)[0].toAddress).toBe('grace@home.test')
    expect(getAppointment(two.id).contactId).not.toBe(cold.id)
    expect(findByAddress({ email: 'bob@navy.test' })).toMatchObject({ name: 'Bob', type: 'lead' })
  })
  it('keeps a booking that clashes with something newer on the Mac, and says so', async () => {
    const cal = make(); await sync()
    const at = ny('2027-01-05T10:00'), r = await book(cal.slug, at)
    db.insert(googleEvents).values({ id: 'dentist', title: 'Dentist', startAt: at + 10 * MIN, endAt: at + 20 * MIN }).run()
    await sync()
    expect(getAppointment(r.id)).toMatchObject({ status: 'confirmed', startAt: at })
    expect(news()).toEqual(['Ada Byron booked a time that is taken | Tuesday, January 5, 10:00 AM. At the same time as Dentist'])
  })
  it('catches up in order after the Mac was off, and takes everything only once', async () => {
    const cal = make(); await sync()
    const at = ny('2027-01-05T10:00'), r = await book(cal.slug, at)
    await change(r.booking.token, { action: 'move', startAt: at + HOUR })
    await change(r.booking.token, { action: 'move', startAt: at + DAY })
    const s = await book(cal.slug, at, { email: 'second@client.test', name: 'Second' })
    await change(s.booking.token, { action: 'cancel', reason: 'Found someone else {{contact.email}}' })
    // The answer that everything was saved gets lost, so it all comes again.
    cloudflare.trouble = path => (path === '/sync/ack' ? 500 : null)
    await sync()
    cloudflare.trouble = null
    await sync(); await sync()
    expect(getAppointment(r.id)).toMatchObject({ startAt: at + DAY, endAt: at + DAY + HOUR, status: 'confirmed' })
    expect(getAppointment(s.id)).toMatchObject({ status: 'cancelled', notes: 'Why they cancelled: Found someone else {{contact.email}}' })
    expect(db.select().from(notifications).all()).toMatchObject([{ title: '4 changes to your bookings', link: '/calendar', body: expect.stringContaining('Second') }])
    expect(events.filter(e => e.appointmentId === r.id).map(e => e.type)).toEqual(['appointment.booked', 'appointment.updated', 'appointment.updated'])
    expect((await data(`/b/${cal.slug}`)).times.slots).toContain(at)
  })
  it('holds a request until the owner says yes, and only then writes to the person', async () => {
    const cal = make({ autoConfirm: false }); await sync()
    const r = await book(cal.slug, ny('2027-01-05T10:00'), { email: 'ask@client.test', name: 'Ask Er' })
    expect(r.booking.waiting).toBe(true)
    await sync()
    const a = getAppointment(r.id)
    expect(a.status).toBe('unconfirmed')
    expect(news()[0]).toMatch(/^Ask Er asks for .* Confirm it on the calendar$/)
    expect(mails(a.contactId!)).toHaveLength(0)
    updateAppointment(a.id, { status: 'confirmed' }); await sync()
    expect(mails(a.contactId!).map(m => m.subject)).toEqual([expect.stringMatching(/^Booked: /)])
    expect((await data(`/m/${a.manageToken}`)).booking.waiting).toBe(false)
  })
  it('gives links for messages, and none that would not open', async () => {
    const cal = make({ slug: 'first-call' }), off = make({ booking: { ...DEFAULT_BOOKING } }), c = createContact({ name: 'Link Person', email: 'link@client.test' })
    expect(render('Book here: {{booking.first-call}}', buildContext())).toBe(`Book here: ${cloudUrl()}/b/first-call`)
    expect(render('{{booking.first-call}}', buildContext({ contactId: c.id }))).toBe(bookingLink(cal, c).url)
    expect((await api('GET', `/calendars/${off.id}/link`)).body).toEqual({ url: null, reason: 'off' })
    expect((await api('GET', `/calendars/${cal.id}/link?contactId=${c.id}`)).body.url).toMatch(/\/b\/first-call\?c=/)
    expect((await api('PATCH', `/calendars/${off.id}`, { slug: 'First Call' })).status).toBe(409)
    expect((await api('PATCH', `/calendars/${off.id}`, { slug: 'Zweites Gespräch!' })).body.slug).toBe('zweites-gesprach')
    expect((await api('PATCH', `/calendars/${off.id}`, { booking: { redirectUrl: 'javascript:alert(1)' } })).status).toBe(400)
    const tool = (name: string, args = {}) => getTool(name).run(parseArgs(getTool(name), args))
    expect(getTool('get_booking_link').available!(null)).toBe(true)
    expect(await tool('list_booking_pages')).toContain(`calendarId ${cal.id}`)
    expect(await tool('list_booking_pages')).not.toContain(off.id)
    expect(await tool('get_booking_link', { calendarId: cal.id, contactId: c.id })).toBe(`${cal.name}: ${bookingLink(cal, c).url}`)
    expect(() => tool('get_booking_link', { calendarId: off.id })).toThrow(/cannot be booked online/)
    const a = bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: ny('2027-01-05T10:00') })
    expect(render('{{appointment.manage_link}}', buildContext({ appointmentId: a.id }))).toBe(`${cloudUrl()}/m/${a.manageToken}`)
    const preview = await app.request(`http://localhost:4747/api/calendars/${off.id}/preview`, { headers: { host: 'localhost:4747' } }, { door: 'home' })
    expect(preview.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts/)
    expect(await preview.text()).toContain('"mode":"preview"')
  })

  describe('with Google', () => {
    const LIST = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
    beforeAll(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW })
      google.grant = [...google.grant, LIST]
      google.addCalendar('team@group.calendar.google.com', 'Team')
      google.addCalendar('en.usa#holiday@group.v.calendar.google.com', 'Holidays', 'reader')
      google.addCalendar('boss@work.test', 'Boss', 'freeBusyReader')
      setAccount({ timezone: 'America/New_York' })
      db.delete(appointments).run()
      await signIn()
    })
    const TEAM = 'main/team@group.calendar.google.com', BOSS = 'main/boss@work.test'
    const event = (id: string, from: string, to: string, extra: object = {}) => ({ id, summary: id, start: { dateTime: `${from}:00-05:00` }, end: { dateTime: `${to}:00-05:00` }, ...extra })
    const list = async () => (await api('GET', '/calendars/google')).body as { id: string; name: string; on: boolean; canWrite: boolean; syncToken: null }[]

    it('lists every calendar and follows the ones that are switched on', async () => {
      expect((await list()).map(g => [g.name, g.on, g.canWrite, g.syncToken])).toEqual([['robin@gmail.com', true, true, null], ['Boss', false, false, null], ['Holidays', false, false, null], ['Team', false, true, null]])
      expect((await api('GET', '/calendars/google/access')).body).toEqual({ connected: true, all: true })
      const team = google.calendars.get('team@group.calendar.google.com')!.events, boss = google.calendars.get('boss@work.test')!.events
      google.putEvent(event('teammeet', '2027-02-05T10:00', '2027-02-05T11:00'), team)
      // The same invitation is in both calendars.
      google.putEvent(event('shared', '2027-02-06T10:00', '2027-02-06T11:00'), team); google.putEvent(event('shared', '2027-02-06T10:00', '2027-02-06T11:00'))
      google.putEvent({ id: 'trip', summary: 'Trip', start: { date: '2027-02-09' }, end: { date: '2027-02-11' } }, team)
      google.putEvent({ ...event('bossy', '2027-02-07T09:00', '2027-02-07T10:00'), summary: undefined }, boss)
      const all = make(), main = make({ conflictIds: ['main/primary'] }), none = make({ conflictIds: [] }), gone = make({ conflictIds: ['main/not-there'] })
      const open = (cal: Calendar, day: string) => wall(freeSlots(cal.id, NOW, NOW + 45 * DAY), day, 'America/New_York')
      await syncGoogle()
      expect(open(all, '2027-02-05')).toHaveLength(3)
      for (const id of [TEAM, BOSS]) expect((await api('PATCH', `/calendars/google/${encodeURIComponent(id)}`, { on: true })).body.on).toBe(true)
      await syncGoogle()
      expect([open(all, '2027-02-05'), open(all, '2027-02-06'), open(all, '2027-02-07'), open(all, '2027-02-09'), open(all, '2027-02-10'), open(all, '2027-02-11')].map(o => o.length)).toEqual([2, 2, 2, 0, 0, 3])
      expect([open(main, '2027-02-05'), open(main, '2027-02-06')].map(o => o.length)).toEqual([3, 2])
      expect([open(none, '2027-02-05'), open(none, '2027-02-06')].map(o => o.length)).toEqual([3, 3])
      // A choice that is gone must not mean that anything goes.
      expect(open(gone, '2027-02-05')).toHaveLength(2)
      expect(listGoogleEvents(NOW, NOW + 45 * DAY).map(e => e.title).sort()).toEqual(['Busy', 'Trip', 'shared', 'teammeet'])
      // Only what changed is asked for the next time.
      google.calls.length = 0
      google.putEvent({ id: 'teammeet', status: 'cancelled' }, team); google.putEvent(event('bossy', '2027-02-07T11:00', '2027-02-07T12:00'), boss)
      await syncGoogle()
      const reads = google.calls.filter(c => c.method === 'GET' && /calendar/.test(c.path))
      expect(reads.length && reads.every(c => c.query.get('syncToken'))).toBe(true)
      expect([open(all, '2027-02-05'), open(all, '2027-02-07')]).toEqual([['09:00', '10:00', '11:00'], ['09:00', '10:00']])
      await api('PATCH', `/calendars/google/${encodeURIComponent(TEAM)}`, { on: false })
      expect(open(all, '2027-02-09')).toHaveLength(3)
      google.calendars.delete('boss@work.test'); await syncGoogle()
      expect((await list()).map(g => g.name)).not.toContain('Boss')
      google.addCalendar('boss@work.test', 'Boss', 'freeBusyReader')
    })
    it('puts appointments in the chosen calendar, and follows them there', async () => {
      const team = google.calendars.get('team@group.calendar.google.com')!.events
      const cal = make({ googleCalendarId: TEAM }), c = createContact({ name: 'Team Guest', email: `tg${made}@client.test` })
      const a = bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: ny('2027-01-12T10:00') })
      await settle()
      const id = `crm${a.id.replaceAll('-', '')}`
      expect(google.events.has(id)).toBe(false)
      expect(team.get(id)).toMatchObject({ summary: a.title })
      expect(getAppointment(a.id)).toMatchObject({ googleEventId: id, googleCalendarId: TEAM, location: expect.stringMatching(/meet\.google/) })
      // Not switched on, but a change to our own event is still noticed. Other events there are not.
      google.putEvent(event(id, '2027-01-12T11:00', '2027-01-12T12:00', { summary: a.title }), team)
      google.putEvent(event('private', '2027-01-12T09:00', '2027-01-12T10:00'), team)
      await syncGoogle()
      expect(getAppointment(a.id).startAt).toBe(ny('2027-01-12T11:00'))
      expect(wall(freeSlots(cal.id, NOW, NOW + 20 * DAY), '2027-01-12', 'America/New_York')).toEqual(['09:00', '10:00'])
      deleteAppointment(a.id); await settle()
      expect(team.get(id)!.status).toBe('cancelled')
      expect((await api('PATCH', `/calendars/${cal.id}`, { googleCalendarId: 'main/en.usa#holiday@group.v.calendar.google.com' })).status).toBe(400)
    })
    it('lets Google invite whoever booked, once, and tell them about changes', async () => {
      const cal = make(); await sync()
      const at = ny('2027-01-13T10:00'), r = await book(cal.slug, at, { email: 'inv@client.test', name: 'In Vited' })
      await sync(); await syncGoogle()
      const a = getAppointment(r.id), id = `crm${r.id.replaceAll('-', '')}`, sent = () => google.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET').map(c => `${c.method} ${c.query.get('sendUpdates')}`)
      expect(sent()).toEqual(['POST all'])
      expect(google.events.get(id)).toMatchObject({ attendees: [{ email: 'inv@client.test' }], description: `Move or cancel it: ${cloudUrl()}/m/${a.manageToken}` })
      expect(mails(a.contactId!)).toHaveLength(0)
      expect(a.location).toMatch(/meet\.google/)
      // The link shows on their page as well.
      await sync()
      expect((await data(`/m/${a.manageToken}`)).booking.place).toMatch(/meet\.google/)
      await change(a.manageToken!, { action: 'move', startAt: at + HOUR }); await sync()
      expect(google.events.get(id)!.start.dateTime).toBe(new Date(at + HOUR).toISOString())
      updateAppointment(a.id, { status: 'cancelled' }); await settle()
      expect(sent()).toEqual(['POST all', 'PATCH all', 'DELETE all'])
      expect(getAppointment(a.id).notes).toBeNull()
    })
    it('still puts it in the calendar and invites them when Google makes no Meet links there', async () => {
      const cal = make(); await sync()
      google.noMeet = true
      const r = await book(cal.slug, ny('2027-01-13T09:00'), { email: 'nomeet@client.test', name: 'No Meet' })
      await sync(); await syncGoogle()
      google.noMeet = false
      expect(google.events.get(`crm${r.id.replaceAll('-', '')}`)).toMatchObject({ attendees: [{ email: 'nomeet@client.test' }] })
      expect(getAppointment(r.id)).toMatchObject({ syncError: null, location: '' })
      expect(news().filter(n => /^No Google Meet link for/.test(n))).toHaveLength(1)
    })
    it('says so when someone books who gets no emails, because then no invitation goes out', async () => {
      const cal = make(), c = createContact({ name: 'Quiet One', email: 'quiet@client.test', dnd: { email: true } }); await sync()
      const r = await book(cal.slug, ny('2027-01-15T09:00'), { email: 'quiet@client.test', name: 'Quiet One' }); await sync()
      expect(getAppointment(r.id).contactId).toBe(c.id)
      expect(google.calls.some(c => c.query.get('sendUpdates') === 'all')).toBe(false)
      expect(news()).toEqual([expect.stringContaining('Emails to them are turned off, so they get no invitation')])
    })
    it('promises no invitation while Google waits for a new sign-in', async () => {
      const { inAccount, patchState } = await import('../server/providers/google-auth.ts')
      expect(bookingDoc().confirms).toBe('google')
      inAccount('main', () => patchState({ problem: 'sign_in' }))
      expect(bookingDoc().confirms).toBeNull()
      inAccount('main', () => patchState({ problem: null }))
    })
    it('may add to a calendar where it cannot see private events', async () => {
      google.addCalendar('partner@work.test', 'Partner', 'writerWithoutPrivateAccess')
      vi.setSystemTime(Date.now() + 2 * HOUR); await syncGoogle()
      expect((await list()).find(g => g.name === 'Partner')).toMatchObject({ canWrite: true })
      google.calendars.delete('partner@work.test')
    })
    it('invites the person behind a request when it is accepted', async () => {
      const cal = make({ autoConfirm: false }); await sync()
      const r = await book(cal.slug, ny('2027-01-14T10:00'), { email: 'later@client.test', name: 'La Ter' }); await sync()
      const id = `crm${r.id.replaceAll('-', '')}`
      expect(google.events.get(id)).not.toHaveProperty('attendees')
      updateAppointment(r.id, { status: 'confirmed' }); await settle(); await syncGoogle()
      expect(google.events.get(id)).toMatchObject({ attendees: [{ email: 'later@client.test' }], description: expect.stringContaining('/m/') })
      expect(google.calls.filter(c => c.query.get('sendUpdates') === 'all')).toHaveLength(1)
    })

    describe('that the page may ask itself', () => {
      beforeAll(async () => {
        google.grant = [...google.grant, 'https://www.googleapis.com/auth/calendar.freebusy']
        // A colleague can look into the calendar, but nobody can be invited from it with their sign-in.
        const colleague = google.add('colleague@work.test'); colleague.addCalendar(google.email, 'Robin', 'reader')
        const wrong = await api('POST', '/cloud/calendar')
        expect((await callback(wrong.body.url, colleague as FakeGoogle)).headers.get('location')).toBe('/settings/connections?calendar=error&why=wrong_account#cloud')
        expect((await api('GET', '/cloud/status')).body).toMatchObject({ calendarLive: false })
        const { body } = await api('POST', '/cloud/calendar')
        expect(new URL(body.url).searchParams.get('scope')!.split(' ').map(s => s.split('/').at(-1))).toEqual(['calendar.events', 'calendar.freebusy'])
        expect((await callback(body.url)).headers.get('location')).toBe('/settings/connections?calendar=live#cloud')
        expect((await api('GET', '/cloud/status')).body).toMatchObject({ calendarLive: true })
        expect(JSON.stringify((await api('GET', '/cloud/status')).body)).not.toMatch(/rt-|GOCSPX/)
      })
      it('knows what is in Google while the Mac is off, writes the event at once, and the CRM adds no second one', async () => {
        const cal = make(); await sync()
        const at = ny('2027-01-19T10:00'), team = google.calendars.get('team@group.calendar.google.com')!.events
        // From here on the Mac is asleep.
        google.putEvent(event('phoned', '2027-01-19T09:00', '2027-01-19T10:00')); google.putEvent(event('nope', '2027-01-19T10:00', '2027-01-19T11:00', { attendees: [{ email: google.email, self: true, responseStatus: 'declined' }] }))
        google.putEvent({ id: 'off', summary: 'Day off', start: { date: '2027-01-20' }, end: { date: '2027-01-21' } }); google.putEvent({ id: 'fyi', summary: 'FYI', transparency: 'transparent', start: { date: '2027-01-19' }, end: { date: '2027-01-20' } })
        const { times } = await data(`/b/${cal.slug}`)
        expect(wall(times.slots, '2027-01-19', 'America/New_York')).toEqual(['10:00', '11:00'])
        expect(wall(times.slots, '2027-01-20', 'America/New_York')).toEqual([])
        google.calls.length = 0
        const r = await book(cal.slug, at, { email: 'live@client.test', name: 'Li Ve' }), id = `crm${r.id.replaceAll('-', '')}`
        expect(r.booking.place).toBe('https://meet.google.com/abc-defg-hij')
        expect(google.events.get(id)).toMatchObject({ status: 'confirmed', summary: `${cal.name} with Li Ve`, attendees: [{ email: 'live@client.test' }] })
        // Something came up between looking and booking.
        google.putEvent(event('sudden', '2027-01-19T11:00', '2027-01-19T12:00'))
        const late = await book(cal.slug, at + HOUR, { email: 'late@client.test' })
        expect(late.code).toBe('taken')
        // What is offered instead knows about it too, although the page looked at Google a moment ago.
        expect(wall(late.slots, '2027-01-19', 'America/New_York')).toEqual([])
        expect((await change(r.booking.token, { action: 'move', startAt: ny('2027-01-21T10:00') })).booking.startAt).toBe(ny('2027-01-21T10:00'))
        expect(google.events.get(id)!.start.dateTime).toBe(new Date(ny('2027-01-21T10:00')).toISOString())
        // And awake again. Google is read before the page is, in the worst case.
        await syncGoogle(); await sync(); await syncGoogle()
        expect(getAppointment(r.id)).toMatchObject({ startAt: ny('2027-01-21T10:00'), googleEventId: id, location: 'https://meet.google.com/abc-defg-hij', title: `${cal.name} with Li Ve` })
        expect([...google.events.values()].filter(e => e.summary?.includes('Li Ve'))).toHaveLength(1)
        expect(google.calls.filter(c => c.query.get('sendUpdates') === 'all').map(c => c.method)).toEqual(['POST', 'PATCH'])
        expect(news()).toEqual([`Li Ve booked ${cal.name} | Tuesday, January 19, 10:00 AM`, `Li Ve moved ${cal.name} | Now Thursday, January 21, 10:00 AM`])
        expect(listGoogleEvents(ny('2027-01-21T00:00'), ny('2027-01-22T00:00'))).toEqual([])
        expect(team.has(id)).toBe(false)
        await change(r.booking.token, { action: 'cancel' })
        expect(google.events.get(id)!.status).toBe('cancelled')
        await sync(); await syncGoogle()
        expect(getAppointment(r.id).status).toBe('cancelled')
      })
      it('asks about calendars where it may only see busy or free, and leaves the others to the CRM', async () => {
        const boss = google.calendars.get('boss@work.test')!.events
        // It was taken away and shared again, which is looked at every hour.
        vi.setSystemTime(Date.now() + 2 * HOUR); await syncGoogle()
        expect((await api('PATCH', `/calendars/google/${encodeURIComponent(BOSS)}`, { on: true })).status).toBe(200)
        await syncGoogle()
        const cal = make({ conflictIds: [BOSS] }); await sync()
        google.putEvent(event('b1', '2027-01-26T10:00', '2027-01-26T11:00'), boss)
        google.trouble(/GET .*boss/, googleError(403, 'forbidden'), 9)
        expect(wall((await data(`/b/${cal.slug}`)).times.slots, '2027-01-26', 'America/New_York')).toEqual(['09:00', '11:00'])
      })
      it('falls back to what the CRM last said when Google does not answer', async () => {
        const cal = make(); google.putEvent(event('told', '2027-01-27T09:00', '2027-01-27T10:00')); await syncGoogle(); await sync()
        google.trouble(/.*/, 'drop', 50)
        const r = await book(cal.slug, ny('2027-01-27T10:00'), { email: 'dark@client.test', name: 'Da Rk' })
        expect(r.booking).toMatchObject({ state: 'on', place: 'Google Meet' })
        expect(wall((await data(`/b/${cal.slug}`)).times.slots, '2027-01-27', 'America/New_York')).toEqual(['11:00'])
        google.calm(); await sync(); await syncGoogle()
        expect(google.events.get(`crm${r.id.replaceAll('-', '')}`)).toMatchObject({ attendees: [{ email: 'dark@client.test' }] })
      })
      it('goes on without, and says so once, when the owner takes the permission back', async () => {
        const cal = make(); await sync()
        google.signOut()
        vi.setSystemTime(Date.now() + 2 * HOUR)
        for (let i = 0; i < 3; i++) expect((await data(`/b/${cal.slug}`)).times.slots.length).toBeGreaterThan(10)
        await checkCloud(); await checkCloud()
        expect(news().filter(n => /cannot look at Google/.test(n))).toHaveLength(1)
        expect((await api('GET', '/cloud/status')).body.calendarLive).toBe(false)
      })
    })
  })
})
