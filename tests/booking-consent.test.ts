import Sqlite from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { TABLES, type Env } from '../cloud/store.ts'
import page from '../cloud/worker.ts'
import '../server/ai/all-tools.ts'
import { requestApproval } from '../server/ai/approvals.ts'
import { getTool } from '../server/ai/registry.ts'
import { app } from '../server/app.ts'
import { activities, aiRuns, approvals, db, messages, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { getSetting, removeSetting, setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import { bookingDoc, takeBooking } from '../server/services/booking.ts'
import { createCalendar, getAppointment, saveBookingRules, updateCalendar } from '../server/services/calendars.ts'
import { checkMany } from '../server/services/contact-bulk.ts'
import { consentOf, heldBack, noteConsent, onAgreed, textNumberOf } from '../server/services/consent.ts'
import { createContact, findContact, getContact } from '../server/services/contacts.ts'
import { block, listBlocked, unblock } from '../server/services/never-email.ts'
import { workflowsSettled, type EnrollIds } from '../server/workflows/engine.ts'
import { logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import { enroll } from './enroll.ts'
import { receiveMessage, sendMessage } from '../server/services/messages.ts'
import { addStranger, letStrangersGo, notAContact } from '../server/services/strangers.ts'
import { optInFacts, saveWidget, takeWidget, widgetDoc, widgetView } from '../server/services/widget.ts'
import { runAs } from '../server/lib/bus.ts'
import { DEFAULT_BOOKING, type BookingDoc, type BookingEvent, type BookingSettings } from '../shared/booking.ts'
import type { Availability, Calendar } from '../shared/types.ts'
import { fakeD1 } from './cloud-fake.ts'

const DAY = 86_400_000, NOW = Date.parse('2027-01-04T15:00:00Z'), ORIGIN = 'https://acme.test'
const always: Availability = Object.fromEntries((['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const).map(d => [d, [{ start: '00:00', end: '23:59' }]]))
const on = (extra: Partial<BookingSettings> = {}): BookingSettings => ({ ...DEFAULT_BOOKING, on: true, ...extra })
let made = 0
const make = (patch: Partial<Calendar> = {}) => createCalendar({ name: `Call ${++made}`, durationMin: 30, intervalMin: 30, availability: always, minNoticeMin: 0, bufferBeforeMin: 0, bufferAfterMin: 0, maxDaysAhead: 30, perSlot: 50, booking: on(), ...patch })
/** A phone at Twilio. `ready`: with a number that works here. */
const connect = (ready = true) => setSecret('phone', { accountSid: 'AC', accountName: 'Test', keySid: 'SK', keySecret: 's', lines: [{ sid: 'PN1', number: '+14155550101', original: {}, ...(ready && { readyAt: 1 }) }], defaultSid: 'PN1' })

/** The public page on its own, with what the CRM leaves there. */
function site(doc: () => BookingDoc = bookingDoc) {
  const d1 = fakeD1(new Sqlite(':memory:')), env = { DB: d1, SYNC_KEY: 'sync', SIGN_KEY: 'sign' } as Env
  for (const sql of [...TABLES, ...BOOKING_TABLES]) d1.sqlite.exec(sql)
  const push = () => { for (const [k, v] of [['booking', doc()], ['widget', widgetDoc()]] as const) if (v) d1.sqlite.prepare('insert or replace into docs values (?, ?)').run(k, JSON.stringify(v)); else d1.sqlite.prepare('delete from docs where key = ?').run(k) }
  push()
  const visit = (path: string, body?: unknown) => page.fetch(new Request(`${ORIGIN}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'cf-connecting-ip': `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, 'user-agent': 'Browser/1.0', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} })
  const data = async (slug: string) => JSON.parse(/id="data">(.*?)<\/script>/s.exec(await (await visit(`/b/${slug}`)).text())![1])
  /** What the page sends. `d`: the page as it was opened. */
  const book = async (slug: string, more: Record<string, unknown> = {}, d?: any) => {
    d ??= await data(slug)
    vi.setSystemTime(Date.now() + 5_000)
    const res = await visit(`/b/${slug}`, { id: crypto.randomUUID(), startAt: d.times.slots[5], timezone: 'UTC', name: 'Anna Lee', email: `anna${++made}@client.test`, answers: {}, ticket: d.ticket, ...(d.consent && { info: false, marketing: false, said: JSON.stringify([d.consent.texts, d.consent.links]), seal: d.consent.seal }), ...more })
    return { status: res.status, ...await res.json() as any }
  }
  const events = () => d1.sqlite.prepare("select data from events where kind = 'booking' order by n").all().map((r: any) => JSON.parse(r.data) as BookingEvent & { action: 'booked' })
  return { push, visit, data, book, events }
}
const phone = () => `(415) 555-${String(2000 + ++made)}`
/** All the way: booked on the page and taken in here. */
async function booked(slug: string, more: Record<string, unknown> = {}) {
  const s = site(), r = await s.book(slug, more)
  expect(r.status).toBe(200)
  const e = s.events().at(-1)!
  await takeBooking(e, Date.now())
  return { e, contact: getContact(getAppointment(e.id).contactId!) }
}
const records = (contactId: string) => db.select().from(activities).where(eq(activities.contactId, contactId)).all().filter(a => a.type === 'text_consent')
const agreed: string[] = []

vi.setConfig({ testTimeout: 30_000 })
beforeAll(() => { seed(); onAgreed((_, to) => { agreed.push(to) }) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  setAccount({ businessName: 'Acme LLC', ownerName: 'Kim Berg', ownerEmail: 'hello@acme.test', ownerPhone: '', timezone: 'UTC' })
  setSetting('practice_mode', true)
  saveBookingRules({ daysOff: [], dailyLimits: {} })
  removeSetting('widget'); db.delete(notifications).run()
  connect()
  agreed.length = 0
})

describe('the boxes for texts on a booking page', () => {
  it('are there once a phone is connected, with a name to agree to and a number to text', async () => {
    const cal = make(), has = async () => !!(await site().data(cal.slug)).consent
    expect([widgetView().onBooking, await has()]).toEqual(['asks', true])
    // Being registered: the account is there, but no number works yet.
    connect(false)
    expect(await has()).toBe(true)
    setAccount({ businessName: '' })
    expect([widgetView().onBooking, await has()]).toEqual(['no_business', false])
    setAccount({ businessName: 'Acme LLC', ownerEmail: '' })
    expect(await has()).toBe(false)
    setAccount({ ownerEmail: 'hello@acme.test' })
    updateCalendar(cal.id, { booking: on({ fields: [{ id: 'p', label: 'Phone', type: 'phone', required: false }] }) })
    expect(await has()).toBe(false)
    // A call always asks for a number, so it always has them.
    updateCalendar(cal.id, { locationType: 'phone', booking: on({ fields: [] }) })
    expect(await has()).toBe(true)
    removeSetting('phone')
    expect([widgetView().onBooking, await has()]).toEqual(['no_phone', false])
  })
  it('bring the privacy policy and the terms online, and those stay', async () => {
    const cal = make({ booking: on({ on: false }) }), code = async (path: string) => (await site().visit(path)).status
    for (const c of (await (await app.request('http://localhost:4747/api/calendars', { headers: { host: 'localhost:4747' } }, { door: 'home' })).json() as Calendar[])) if (c.booking?.on) updateCalendar(c.id, { booking: { ...c.booking, on: false } })
    expect(await code('/privacy')).toBe(404)
    updateCalendar(cal.id, { booking: on() })
    expect([await code('/privacy'), await code('/terms'), await code('/join')]).toEqual([200, 200, 404])
    updateCalendar(cal.id, { booking: on({ on: false }) })
    expect(await code('/privacy')).toBe(200)
    expect(getSetting<{ on?: boolean }>('widget')!.on).toBeUndefined()
  })
  it('say the same as the website chat, and point at the same two pages', async () => {
    const cal = make(), view = widgetView()
    expect((await site().data(cal.slug)).consent).toMatchObject({ phone: 'phone', legal: 'Acme LLC', texts: view.texts, links: { privacy: `${ORIGIN}/privacy`, terms: `${ORIGIN}/terms` } })
    saveWidget({ privacyUrl: 'https://shop.test/privacy', legalName: 'Acme Holding LLC' })
    const d = await site().data(cal.slug)
    expect(d.consent.links).toEqual({ privacy: 'https://shop.test/privacy', terms: `${ORIGIN}/terms` })
    expect(d.consent.texts.info).toContain('from Acme Holding LLC')
  })
  it('need a number that can be texted, and words we really showed', async () => {
    const cal = make(), s = site(), number = phone()
    expect(await s.book(cal.slug, { info: true })).toMatchObject({ status: 422, errors: { phone: 'Add your phone number to get texts' } })
    expect(await s.book(cal.slug, { marketing: true, answers: { phone: '555-0123' } })).toMatchObject({ status: 422, errors: { phone: expect.stringContaining('area code') } })
    expect(await s.book(cal.slug, { info: true, answers: { phone: number }, said: JSON.stringify([{ info: 'Anything goes', marketing: '' }, { privacy: '', terms: '' }]) })).toMatchObject({ status: 400 })
    expect(s.events()).toEqual([])
    // Without a tick, the same number is only an answer.
    expect(await s.book(cal.slug, { answers: { phone: '555-0123' } })).toMatchObject({ status: 200 })
    const open = await s.data(cal.slug)
    saveWidget({ topics: 'reminders' }); s.push()
    expect(await s.book(cal.slug, { info: true, answers: { phone: number } }, open)).toMatchObject({ status: 200 })
    expect(s.events().at(-1)!.agreed).toMatchObject({ phone: number, page: `${ORIGIN}/b/${cal.slug}`, info: true, marketing: false, texts: open.consent.texts, ip: expect.stringContaining('10.2.'), browser: 'Browser/1.0' })
  })
  it('stand on the page empty and optional, and go out as they were ticked', async () => {
    const cal = make(), s = site(), html = await (await s.visit(`/b/${cal.slug}`)).text(), sent: any[] = []
    const { window } = new JSDOM(html, { runScripts: 'dangerously', url: `${ORIGIN}/b/${cal.slug}`, beforeParse(w) { Object.assign(w, { matchMedia: () => ({ matches: false }), scrollTo() {}, fetch: async (_: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return { ok: false, json: async () => ({ error: 'No' }) } } }); w.crypto.randomUUID ??= () => crypto.randomUUID() } }), doc = window.document
    expect(doc.querySelector('footer')!.textContent).toBe('Acme LLC · Privacy policy · Terms')
    doc.querySelector<HTMLElement>('.time')!.click()
    const boxes = [...doc.querySelectorAll<HTMLInputElement>('.boxes input')], set = (id: string, v: string) => { const el = doc.getElementById(`f-${id}`) as HTMLInputElement; el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })) }
    const submit = async () => { doc.querySelector('form')!.dispatchEvent(new window.Event('submit', { cancelable: true })); await new Promise(r => setTimeout(r)) }
    expect(boxes.map(b => [b.checked, b.required])).toEqual([[false, false], [false, false]])
    expect([...doc.querySelectorAll('.boxes a')].map(a => a.getAttribute('href'))).toEqual([1, 2].flatMap(() => [`${ORIGIN}/privacy`, `${ORIGIN}/terms`]))
    set('name', 'Anna Lee'); set('email', 'anna@client.test'); boxes[0].click()
    await submit()
    expect([sent.length, doc.getElementById('f-phone-bad')!.textContent]).toEqual([0, 'Add your phone number to get texts'])
    boxes[0].click()
    expect(doc.getElementById('f-phone-bad')!.hidden).toBe(true)
    boxes[1].click(); set('phone', '(415) 555-0123')
    await submit()
    expect(sent).toMatchObject([{ info: false, marketing: true, answers: { phone: '(415) 555-0123' }, seal: expect.any(String) }])
  })
})

describe('what a booking says about texts', () => {
  it('is kept like in the chat, and lets reminders through', async () => {
    const cal = make(), yes = await booked(cal.slug, { info: true, answers: { phone: phone() } }), no = await booked(cal.slug, { answers: { phone: phone() } }), none = await booked(cal.slug)
    expect(consentOf(yes.contact.id)).toMatchObject({ state: 'yes', how: 'booking', info: true, marketing: false, phone: yes.contact.phone, page: `${ORIGIN}/b/${cal.slug}` })
    expect(consentOf(yes.contact.id)!.records[0].texts!.info).toContain(`Privacy policy (${ORIGIN}/privacy)`)
    expect(getContact(yes.contact.id).custom.text_consent).toBe('info')
    expect([heldBack(yes.contact.id), heldBack(no.contact.id)]).toEqual([null, expect.stringContaining('did not agree to automated texts')])
    expect(records(no.contact.id)[0].meta).not.toHaveProperty('ip')
    expect(records(none.contact.id)).toEqual([])
    // Only a yes is answered with the text carriers ask for.
    expect(agreed).toEqual([yes.contact.phone])
    // The same thing twice from the page is one booking with one record.
    await takeBooking(yes.e)
    expect(records(yes.contact.id)).toHaveLength(1)
  })
  it('counts for the number they agreed with, also when it is their second one', async () => {
    const cal = make(), first = phone(), second = phone(), known = createContact({ name: 'Carl Diaz', email: `carl${++made}@client.test`, phone: first })
    expect(heldBack(known.id)).toMatch(/Nobody has asked/)
    await booked(cal.slug, { name: 'Carl Diaz', email: known.email, info: true, answers: { phone: second } })
    const to = getContact(known.id).additionalPhones[0]
    expect([textNumberOf(known.id), heldBack(known.id), heldBack(known.id, known.phone)]).toEqual([to, null, expect.stringMatching(/Nobody has asked/)])
    expect(consentOf(known.id)).toMatchObject({ state: 'yes', phone: to })
    // The last one they texted from still comes first.
    receiveMessage({ channel: 'sms', from: known.phone!, body: 'Hi', provider: 'twilio', providerId: `SM${++made}` })
    expect(textNumberOf(known.id)).toBe(known.phone)
    removeSetting('phone')
    expect((await runAs({ actor: 'workflow', depth: 0 }, () => sendMessage({ contactId: known.id, channel: 'sms', body: 'See you' }))).toAddress).toBe(known.phone)
  })
  it('takes nothing back from somebody whose number was here before', async () => {
    const cal = make(), number = phone(), known = createContact({ name: 'Ida Holm', email: `ida${++made}@client.test`, phone: number })
    noteConsent(known.id, { how: 'you', phone: known.phone!, info: true, marketing: false, note: 'On paper' })
    await booked(cal.slug, { name: 'Ida Holm', email: known.email, answers: { phone: number } })
    expect(records(known.id)).toHaveLength(1)
    expect(heldBack(known.id)).toBeNull()
  })
  it('is not changed by a plain change of the contact', async () => {
    const save = async (method: string, path: string, body: unknown) => (await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }, { door: 'home' })).json() as any
    const custom = { text_consent: 'all', shoe: '42' }, offered = (id: string) => checkMany({ ids: [id], channel: 'sms', body: 'Sale', offer: true })
    const { contact: { id } } = await booked(make().slug, { answers: { phone: phone() } })
    expect((await save('PATCH', `/contacts/${id}`, { custom })).custom).toEqual({ text_consent: 'none', shoe: '42' })
    expect(offered(id)).toMatchObject({ ready: [], notAgreed: 1 })
    await getTool('update_contact').run({ contactId: id, custom }, { agentId: null })
    await save('PATCH', `/contacts/${id}`, { custom: { text_consent: null, shoe: null } })
    expect(getContact(id).custom).toEqual({ text_consent: 'none' })
    expect((await save('POST', '/contacts', { name: 'Finn Moe', phone: phone(), custom })).custom).toEqual({ shoe: '42' })
    noteConsent(id, { how: 'you', phone: getContact(id).phone!, info: true, marketing: true, note: 'On paper' })
    expect([getContact(id).custom.text_consent, offered(id).ready]).toEqual(['all', [id]])
  })
  it('tells the owner when the number is somebody else\'s', async () => {
    const cal = make(), number = phone(), maya = createContact({ name: 'Maya Chen', phone: number })
    const { contact } = await booked(cal.slug, { name: 'Dora Kim', info: true, answers: { phone: number } })
    expect(contact.phone).toBeNull()
    expect(getAppointment(db.select().from(activities).where(eq(activities.contactId, contact.id)).all().find(a => a.type === 'appointment_booked')!.meta.appointmentId as string).answers).toContainEqual({ label: 'Phone number', value: number })
    expect(db.select().from(notifications).all().map(n => `${n.title} | ${n.body}`)).toContain(`Dora Kim gave the number of Maya Chen | ${number} stays with Maya Chen. If they are the same person, merge them`)
    // Whoever answers that phone said yes, so it is written down there.
    expect([consentOf(maya.id)!.state, consentOf(contact.id)]).toEqual(['yes', null])
    // The same name and number with another email is the same person.
    const again = await booked(cal.slug, { name: 'maya chen', email: 'maya@home.test', answers: { phone: number } })
    expect(again.contact).toMatchObject({ id: maya.id, email: 'maya@home.test' })
  })
  it('says in the reminder whose number it is', async () => {
    const cal = make(), number = phone(), maya = createContact({ name: 'Maya Chen', phone: number }), { e, contact } = await booked(cal.slug, { name: 'Dora Kim', info: true, answers: { phone: number } })
    const w = createWorkflow({ name: 'Remind', graph: { triggers: [{ id: 't', type: 'manual', config: {} }], steps: [{ id: 'send_sms_1', type: 'send_sms', config: { body: 'See you' } }] }, settings: { window: null } }); publish(w.id)
    const says = async (ids: EnrollIds) => { const r = enroll(w.id, ids)!; await workflowsSettled(); return logsOf(r.id)[0].detail }
    expect(await says({ contactId: contact.id, appointmentId: e.id })).toBe(`Skipped: Dora has no phone number of their own. ${number}, which they gave when they booked, belongs to Maya Chen. If they are the same person, merge them`)
    expect(await says({ contactId: createContact({ name: 'Ole Dahl', email: 'ole@client.test' }).id })).toBe('Skipped: Ole has no phone number')
    expect(db.select().from(messages).where(eq(messages.contactId, maya.id)).all()).toEqual([])
  })
  it('confirms a booking to somebody on the never-email list, unless they unsubscribed', async () => {
    removeSetting('google')
    const cal = make(), out = (id: string) => db.select().from(messages).where(eq(messages.contactId, id)).all().filter(m => m.direction === 'out').map(m => m.subject!.split(':')[0])
    block(['client.test'])
    const { contact } = await booked(cal.slug, { name: 'Nia Bell', email: 'nia@client.test' })
    expect(out(contact.id)).toEqual(['Booked'])
    block(['nia@client.test'], 'unsubscribed')
    await booked(cal.slug, { name: 'Nia Bell', email: 'nia@client.test' })
    expect(out(contact.id)).toEqual(['Booked'])
    expect(db.select().from(notifications).all().map(x => x.title)).toContain('Nia Bell did not get a confirmation')
    for (const b of listBlocked()) unblock(b.id)
  })
  it('is in the words the registration sends', () => {
    setSecret('cloud', { url: ORIGIN, liveAt: 1, accountId: 'a', databaseId: 'd', scriptName: 's', token: 't', syncKey: 'k' })
    saveWidget({ on: true })
    const cal = make()
    expect(optInFacts()!.flow).toMatch(/The same two checkboxes are on our booking pages, such as https:\/\/acme\.test\/b\/[\w-]+\./)
    expect(optInFacts()!.flow.length).toBeLessThanOrEqual(2048)
    removeSetting('phone')
    expect(optInFacts()!.flow).not.toContain('/b/')
    removeSetting('cloud'); updateCalendar(cal.id, { active: false })
  })
})

describe('around it', () => {
  it('the chat also shows a number that belongs to somebody else', () => {
    const number = phone(), email = `eva${++made}@client.test`
    createContact({ name: 'Maya Chen', phone: number })
    const eva = createContact({ name: 'Eva Roth', email })
    takeWidget({ id: crypto.randomUUID(), name: 'Eva Roth', phone: number, email, message: 'Call me', page: 'https://shop.test/', own: false, timezone: '', agreed: null }, Date.now())
    expect(db.select().from(messages).where(eq(messages.contactId, eva.id)).get()!.body).toBe(`Call me\n\nPhone: ${number}`)
  })
  it('the previews let the button at the end of their form work, and send nothing', async () => {
    const cal = make(), get = async (path: string) => (await app.request(`http://localhost:4747/api${path}`, { headers: { host: 'localhost:4747' } }, { door: 'home' }))
    for (const path of [`/calendars/${cal.id}/preview?show=form`, '/widget/preview?show=open']) expect((await get(path)).headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts allow-popups allow-forms;.*form-action 'none'/)
    expect(await (await get(`/calendars/${cal.id}/preview?show=form`)).text()).toContain('"consent":{"phone":"phone"')
  })
  it('"not a contact" takes back what AI still asks about them', async () => {
    const someone = addStranger({ name: 'Unknown', email: `who${++made}@client.test`, source: 'Email' }, true), run = db.insert(aiRuns).values({ kind: 'assistant' }).returning().get()
    const { id } = requestApproval({ tool: 'send_email', args: { contactId: someone.id, subject: 'Hi', body: 'Hi' }, title: 'Email Unknown', contactId: someone.id, runId: run.id })
    notAContact(someone.id)
    await letStrangersGo(Date.now() + DAY)
    expect(findContact(someone.id)).toBeNull()
    expect(db.select().from(approvals).where(eq(approvals.id, id)).get()).toMatchObject({ status: 'expired', contactId: null, result: 'The contact was deleted' })
  })
})
