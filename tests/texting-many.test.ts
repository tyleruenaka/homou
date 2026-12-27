import { TZDate } from '@date-fns/tz'
import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { contacts, db, messages, notifications, withDeleted } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, runAs } from '../server/lib/bus.ts'
import { getSetting, removeSetting, setAccount, setSetting } from '../server/lib/settings.ts'
import { changeState, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { logCall } from '../server/providers/twilio-calls.ts'
import { syncNow } from '../server/providers/twilio-sync.ts'
import { checkMany, importContacts, messageMany } from '../server/services/contact-bulk.ts'
import { consentOf, heldBack, noteConsent } from '../server/services/consent.ts'
import { createContact, setDnd } from '../server/services/contacts.ts'
import { changeMany, deliverMany, listMany, startMany } from '../server/services/many.ts'
import { deliverDue, receiveMessage, recoverStuck, retryMessage, saysNoTexts, sendMessage } from '../server/services/messages.ts'
import { bringBack, deleteContacts } from '../server/services/trash.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'

const SEC = 1000, HOUR = 3_600_000, DAY = 24 * HOUR, LINE = '+14155550199'
const la = (d: number, h: number, min = 0) => new TZDate(2026, 5, d, h, min, 0, 'America/Los_Angeles').getTime()
const NOW = la(10, 10)
let fake: Awaited<ReturnType<typeof startFakeTwilio>>, n = 0
const number = (area = '415') => `+1${area}5${String(550000 + ++n).slice(-6)}`
/** Somebody who said yes to texts. */
const person = (area?: string, extra: Parameters<typeof createContact>[0] = {}) => { const c = createContact({ firstName: `Pat${++n}`, phone: number(area), ...extra }); if (c.phone) noteConsent(c.id, { how: 'you', phone: c.phone, info: true, marketing: true, note: 'At the fair', at: NOW - DAY }); return c }
const req = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
const outOf = (id: string) => db.select().from(messages).where(eq(messages.runId, id)).orderBy(asc(messages.scheduledAt), sql`rowid`).all()
const byStatus = (id: string) => Object.fromEntries(Object.entries(Object.groupBy(outOf(id), m => m.status)).map(([k, v]) => [k, v!.length]))
const send = (people: { id: string }[], body = 'Hi {{contact.first_name}}, our news.', more = {}) => messageMany({ ids: people.map(p => p.id), channel: 'sms', body, ...more })
/** Passes the time the way the clock does, a look every 5 seconds. */
async function pass(ms: number) { for (const end = Date.now() + ms; Date.now() < end;) { vi.setSystemTime(Date.now() + 5 * SEC); await deliverMany() } }
/** What really arrived at Twilio. */
const arrived = () => fake.messages.filter(m => m.direction !== 'inbound').toReversed()

beforeAll(() => { seed(); setAccount({ timezone: 'America/Los_Angeles' }); Object.assign(timing, { buildPoll: 1, lookups: [1], retry: 1, sendTimeout: 300 }) })
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  await fake?.close()
  fake = await startFakeTwilio(); useFakeTwilio(fake.url); fake.registered = true
  for (const key of ['phone', 'phone_sync', 'phone_texting', 'practice_mode', 'to_many']) removeSetting(key)
  db.delete(contacts).run(); db.delete(notifications).run()
  const line = fake.addNumber(LINE)
  await req('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN }); await req('POST', '/phone/use', { sid: line.sid, takeOver: true })
  changeState(s => { for (const l of s.lines) l.readyAt = Date.now() - 600_000 })
  await syncNow()
})
afterEach(async () => { await eventsSettled(); vi.useRealTimers(); vi.restoreAllMocks() })
afterAll(() => { stopAll(); return fake.close() })
const told = () => db.select().from(notifications).all().map(x => x.title)

describe('who gets it', () => {
  it('leaves out who said no, never agreed or shares a phone, also when they say no in the middle', async () => {
    const [a, b, c, d] = [person(), person(), person(), person()], no = person(undefined, { dnd: { sms: true } }), never = createContact({ firstName: 'Nia', phone: number() }), twin = person()
    db.update(contacts).set({ phone: a.phone }).where(eq(contacts.id, twin.id)).run()
    const wrong = person(); logCall({ phone: wrong.phone!, contactId: wrong.id, direction: 'out', outcome: 'wrong_number' })
    const all = [a, b, c, d, no, never, twin, wrong]
    expect(checkMany({ ids: all.map(x => x.id), channel: 'sms', body: 'Hi' })).toMatchObject({ ready: [a.id, b.id, c.id, d.id], optedOut: 1, notAgreed: 1, same: 1, wrong: 1 })
    const { id } = await send(all)
    await pass(5 * SEC)
    receiveMessage({ channel: 'sms', from: d.phone!, to: LINE, body: 'STOP', provider: 'twilio', providerId: 'SMstop', createdAt: Date.now() }); setDnd(c.id, { all: true })
    await pass(20 * SEC)
    const got = arrived().map(m => m.to)
    expect(got.length).toBe(new Set(got).size)
    expect(got).not.toContain(no.phone); expect(got).not.toContain(never.phone)
    // Whoever said no before their turn came got nothing.
    for (const x of [c, d]) { const m = outOf(id).find(m => m.contactId === x.id)!; expect(got.includes(x.phone)).toBe(m.status === 'sent') }
    expect(outOf(id).filter(m => m.status === 'failed').every(m => /asked not to get texts/.test(m.error!))).toBe(true)
  })
  it('leaves out whoever shares the number of somebody who said stop', () => {
    const a = person(), b = person(); db.update(contacts).set({ phone: a.phone }).where(eq(contacts.id, b.id)).run(); setDnd(a.id, { sms: true })
    expect(checkMany({ ids: [b.id, a.id], channel: 'sms', body: 'Hi' })).toMatchObject({ ready: [], optedOut: 2 })
  })
  it('says how to stop in the first text, unless you do, and not again in the next one', async () => {
    const [a, b] = [person(), person()]
    await sendMessage({ contactId: a.id, channel: 'sms', body: 'Reply STOP and you hear nothing more' })
    expect(checkMany({ ids: [b.id, a.id], channel: 'sms', body: 'Hi' })).toMatchObject({ needStop: 1, example: { body: 'Hi\nReply STOP to opt out.' } })
    const { id } = await send([a, b], 'Hi')
    expect(outOf(id).map(m => m.body)).toEqual(['Hi', 'Hi\nReply STOP to opt out.'])
    expect(checkMany({ ids: [b.id], channel: 'sms', body: 'Hi. Text stop and I leave you alone' })).toMatchObject({ needStop: 0 })
    // What sounds like it and is not, and what never told them.
    const c = person(), says = (body: string) => checkMany({ ids: [c.id], channel: 'sms', body }).needStop === 0
    expect(['Stop by our open house on Saturday!', 'Send us a text or stop by', "Don't stop now", 'STOP! Big sale', 'STOP WASTING MONEY'].filter(says)).toEqual([])
    expect(['Reply STOP to opt out', 'reply with "stop"', 'Text us STOP anytime', 'STOP=end', 'Not for you? Just write stop.'].filter(b => !says(b))).toEqual([])
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'Running five minutes late' }); expect(says('Hi')).toBe(false)
    db.update(messages).set({ body: 'Reply STOP', provider: 'practice' }).where(eq(messages.contactId, c.id)).run(); expect(says('Hi')).toBe(false)
  })
})

describe('when it goes out', () => {
  it('never at night where they are: those wait for 8 in the morning', async () => {
    vi.setSystemTime(la(10, 19)) // 10 in the evening in New York.
    const west = person(), east = person('212'), moved = person('212', { timezone: 'America/Los_Angeles' })
    expect(checkMany({ ids: [west.id, east.id, moved.id], channel: 'sms', body: 'Hi' }).night).toEqual({ count: 1, first: la(11, 5) })
    const { id } = await send([west, east, moved])
    await pass(60 * SEC)
    expect(arrived().map(m => m.to)).toEqual([west.phone, moved.phone])
    expect(outOf(id).find(m => m.contactId === east.id)).toMatchObject({ status: 'scheduled', scheduledAt: la(11, 5) })
    vi.setSystemTime(la(11, 4, 59)); await deliverMany(); expect(arrived()).toHaveLength(2)
    vi.setSystemTime(la(11, 5)); await deliverMany(); expect(arrived()).toHaveLength(3)
    expect(told()).toContain('Your text went out to 3 people')
  })
  it('sent in the middle of the night, each of them waits for their own morning and not for yours', async () => {
    vi.setSystemTime(la(10, 23))
    const west = person(), east = person('212'), island = person('808')
    expect(checkMany({ ids: [west.id, east.id, island.id], channel: 'sms', body: 'Hi' }).night).toEqual({ count: 2, first: la(11, 5) })
    const { id } = await send([west, east, island]), at = (c: { id: string }) => outOf(id).find(m => m.contactId === c.id)!.scheduledAt
    expect([at(east), at(west)]).toEqual([la(11, 5), la(11, 8)])
  })
  it('asks once more before it goes out: who said no in their own words or turned out to have another number is spared', async () => {
    vi.setSystemTime(la(10, 23))
    const [yes, no, other, stays] = [person(), person(), person(), person()], says = (c: typeof no, body: string) => receiveMessage({ channel: 'sms', from: c.phone!, body, provider: 'twilio', providerId: crypto.randomUUID(), createdAt: Date.now() })
    const { id } = await send([yes, no, other, stays])
    says(no, 'Please stop texting me'); says(stays, 'Don\u2019t text me before nine')
    logCall({ phone: other.phone!, contactId: other.id, direction: 'out', outcome: 'wrong_number' })
    vi.setSystemTime(la(11, 8)); await pass(20 * SEC)
    expect(arrived().map(m => m.to)).toEqual([yes.phone, stays.phone])
    expect(outOf(id).filter(m => m.status === 'failed').map(m => m.error)).toEqual([expect.stringMatching(/asked not to get texts/), expect.stringMatching(/wrong number/)])
    // It counts like STOP: also when you allow texts again to write yourself, automations wait for START.
    setDnd(no.id, { sms: false }); expect([consentOf(no.id)?.state, heldBack(no.id)]).toEqual(['stopped', expect.stringMatching(/until they text START/)])
    // Nor does an automation, which goes by what they once agreed to.
    await expect(runAs({ actor: 'workflow', depth: 0 }, () => sendMessage({ contactId: other.id, channel: 'sms', body: 'Reminder' }))).rejects.toThrow(/wrong number.*nothing automatic/)
  })
  it('one you planned for the evening does not go out at night because the computer slept until then', async () => {
    const plan = (c: { id: string }, at: number) => { vi.setSystemTime(la(10, 10)); return sendMessage({ contactId: c.id, channel: 'sms', body: 'Are you still coming?', scheduledAt: at }) }
    const here = person(), island = person('808'), early = await plan(here, la(10, 20)), fine = await plan(island, la(10, 20)), night = await plan(here, la(10, 22))
    vi.setSystemTime(la(10, 22, 15)); await deliverDue()
    const status = (id: string) => db.select().from(messages).where(eq(messages.id, id)).get()!
    expect(status(early.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/asleep/) })
    expect([status(fine.id).status, status(night.id).status]).toEqual(['sent', 'sent'])
  })
  it('knows a no to texts when it is not the word STOP', () => {
    for (const s of ['Stop', 'Please stop texting me', 'STOP TEXTING ME!!', "Hi, don't text me anymore", 'do not contact me', 'No more texts please', 'Take me off your list', 'remove my number from this list please', 'Quit bothering me', 'Dont text me, call me', 'stop sending me these messages']) expect([s, saysNoTexts(s)]).toEqual([s, true])
    for (const s of ["Don't text me before nine", 'Can you stop by at 5?', 'Remove me from the list for Saturday', 'Please take me off the waiting list', 'Take us off the guest list', "Please don't text me the address, email it", 'I will stop texting while driving', 'Never mind', 'Cancel my 3 pm', 'Did you get my text?', 'I never got more texts']) expect([s, saysNoTexts(s)]).toEqual([s, false])
  })
  it('looks at the clock again when it is late, so nobody gets one at 11 at night after the computer slept', async () => {
    const people = [person(), person('212')], { id } = await send(people)
    vi.setSystemTime(la(10, 23)); await deliverMany()
    expect([arrived().length, byStatus(id)]).toEqual([0, { scheduled: 2 }])
    vi.setSystemTime(la(11, 5)); await deliverMany(); expect(arrived().map(m => m.to)).toEqual([people[1].phone])
    vi.setSystemTime(la(11, 8)); await deliverMany(); expect(byStatus(id)).toEqual({ sent: 2 })
  })
  it('goes on where it stopped after hours without the CRM, a few at a time, and loses none', async () => {
    const people = Array.from({ length: 30 }, () => person()), { id } = await send(people)
    await pass(10 * SEC); const before = arrived().length
    vi.setSystemTime(Date.now() + 5 * HOUR); await deliverMany()
    expect(arrived().length - before).toBe(5)
    await pass(60 * SEC)
    expect([byStatus(id), new Set(arrived().map(m => m.to)).size, arrived().length]).toEqual([{ sent: 30 }, 30, 30])
  })
  it('asks first when days went by', async () => {
    const { id } = await send([person(), person()])
    vi.setSystemTime(Date.now() + 4 * DAY); await deliverMany(); await pass(20 * SEC)
    expect([arrived().length, listMany()[0].paused, told()[0]]).toEqual([0, true, '2 messages to many people are waiting for you'])
    await changeMany(id, 'go'); await pass(10 * SEC); expect(arrived()).toHaveLength(2)
  })
  it('keeps who wrote it, so one that AI sends to many does not look like yours', async () => {
    const people = [person(), person()], { id } = await runAs({ actor: 'agent', runId: 'a chat', depth: 0 }, () => send(people))
    expect(listMany()).toMatchObject([{ id, total: 2, left: 2 }])
    await pass(10 * SEC)
    expect([byStatus(id), arrived().length]).toEqual([{ sent: 2 }, 2])
    expect(db.select({ source: messages.source }).from(messages).where(eq(messages.runId, id)).all()).toEqual([{ source: 'agent' }, { source: 'agent' }])
  })
  it('lets your own texts through in between', async () => {
    await send(Array.from({ length: 20 }, () => person()))
    const c = person(), m = await sendMessage({ contactId: c.id, channel: 'sms', body: 'Mine', scheduledAt: Date.now() + SEC })
    vi.setSystemTime(Date.now() + 5 * SEC); await deliverDue()
    expect(arrived().map(x => x.body)).toEqual(['Mine']); expect(m.id).toBeTruthy()
  })
})

describe('nothing lost and nothing twice', () => {
  it('sends the same click only once', async () => {
    const people = [person(), person()], id = crypto.randomUUID(), body = { ids: people.map(p => p.id), channel: 'sms', body: 'Hi', id }
    const [one, two] = [await req('POST', '/contacts/message', body), await req('POST', '/contacts/message', body)]
    expect(two.body).toMatchObject({ id: `many:${id}`, messageIds: one.body.messageIds })
    await pass(20 * SEC); expect(arrived()).toHaveLength(2)
  })
  it('sends it once when the same click arrives twice at the same moment', async () => {
    const people = [person(), person(), person()], body = { ids: people.map(p => p.id), channel: 'sms', body: 'Hi', id: crypto.randomUUID() }
    const [one, two] = await Promise.all([req('POST', '/contacts/message', body), req('POST', '/contacts/message', body)])
    expect(two.body).toEqual(one.body)
    await pass(20 * SEC); expect(arrived().map(m => m.to)).toEqual(people.map(p => p.phone))
  })
  it('sends none when the CRM closed before all of them were written down', async () => {
    const people = [person(), person(), person()], { id } = await send(people)
    // As a crash in the middle of writing them down leaves it.
    setSetting('to_many', { [id]: { at: Date.now(), state: 'filling' } })
    await pass(20 * SEC); expect(arrived()).toHaveLength(0)
    startMany(); stopAll()
    expect([outOf(id).length, told()]).toEqual([0, ['Your message to many people was not sent']])
  })
  it('neither repeats nor loses one that was on its way when the CRM closed', async () => {
    const people = Array.from({ length: 8 }, () => person()), { id } = await send(people)
    await pass(5 * SEC)
    // One that Twilio got, and one that never left. Nobody here knows which is which.
    const got = outOf(id).find(m => m.status === 'sent')!, [mid] = outOf(id).filter(m => m.status === 'scheduled')
    for (const m of [got, mid]) db.update(messages).set({ status: 'sending', providerId: null, createdAt: Date.now() }).where(eq(messages.id, m.id)).run()
    recoverStuck(); startMany(); stopAll(); await pass(40 * SEC)
    expect([byStatus(id), arrived().map(m => m.to).sort()]).toEqual([{ sent: 8 }, people.map(p => p.phone).sort()])
  })
  it('sends the rest tomorrow when T-Mobile takes no more today, and does not show the refused one as sent', async () => {
    const people = [person(), person(), person()], { id } = await send(people)
    await pass(10 * SEC); expect(arrived()).toHaveLength(3)
    const refused = arrived().find(m => m.to === people[1].phone)!
    Object.assign(refused, { status: 'undelivered', error_code: 30023 }); for (const m of arrived()) if (m !== refused) m.status = 'delivered'
    await syncNow()
    expect(byStatus(id)).toEqual({ delivered: 2, scheduled: 1 })
    expect(outOf(id).find(m => m.status === 'scheduled')).toMatchObject({ contactId: people[1].id, providerId: null, error: null, scheduledAt: la(11, 8) })
    expect(told()).toContain('T-Mobile takes no more texts from you today')
    expect(listMany()[0].why).toMatch(/^T-Mobile takes no more texts from you today/)
    await syncNow(); await syncNow()
    expect(db.select().from(messages).where(and(eq(messages.contactId, people[1].id), eq(messages.channel, 'sms'))).all()).toHaveLength(1)
    // The next day is another day, and says so.
    vi.setSystemTime(la(11, 8)); expect(listMany()[0].why).toBeNull(); await deliverMany()
    expect(arrived().filter(m => m.to === people[1].phone)).toHaveLength(2)
    expect(byStatus(id)).toEqual({ delivered: 2, sent: 1 })
  })
  it('can be paused, go on and be stopped', async () => {
    const people = Array.from({ length: 20 }, () => person()), { id } = await send(people)
    await pass(5 * SEC); const first = arrived().length
    await req('POST', `/contacts/message/going/${id}`, { do: 'pause' }); await pass(60 * SEC); expect(arrived()).toHaveLength(first)
    expect((await req('GET', '/contacts/message/going')).body).toMatchObject([{ id, channel: 'sms', total: 20, left: 20 - first, failed: 0, paused: true }])
    await req('POST', `/contacts/message/going/${id}`, { do: 'go' }); await pass(5 * SEC); const second = arrived().length; expect(second).toBeGreaterThan(first)
    expect((await req('POST', `/contacts/message/going/${id}`, { do: 'stop' })).body).toEqual({ stopped: 20 - second })
    await pass(60 * SEC); expect(arrived()).toHaveLength(second)
    expect([listMany(), getSetting('to_many')]).toEqual([[], {}])
  })
  it('waits for the internet instead of failing one after the other', async () => {
    const people = Array.from({ length: 12 }, () => person()), { id } = await send(people)
    await pass(5 * SEC); const before = arrived().length, url = fake.url
    useFakeTwilio('http://127.0.0.1:4949') // Nobody answers there.
    await pass(120 * SEC)
    expect(byStatus(id).failed).toBeUndefined()
    // It says that nothing gets through, and an email to many goes out all the same.
    expect(listMany()).toMatchObject([{ stuck: true, why: expect.stringMatching(/Twilio/) }])
    const s = createContact({ firstName: 'Sam', email: 'sam@example.com', sample: true }), mail = await messageMany({ ids: [s.id], channel: 'email', subject: 'Hello', body: '', html: '<p>Hi</p>' })
    await pass(10 * SEC); expect(byStatus(mail.id)).toEqual({ sent: 1 })
    useFakeTwilio(url); await pass(70 * SEC); expect(listMany().every(m => !m.stuck && !m.why)).toBe(true); await pass(60 * SEC)
    expect([before, byStatus(id), arrived().length]).toEqual([before, { sent: 12 }, 12])
  })
  it('knows what became of it for somebody who was deleted meanwhile, and sends them nothing late', async () => {
    const people = Array.from({ length: 5 }, () => person()), [refused, lost, never] = people, { id } = await send(people), of = (c: { id: string }) => withDeleted(() => outOf(id)).find(m => m.contactId === c.id)!
    await pass(10 * SEC); expect(arrived()).toHaveLength(5)
    // One is turned away because of how many there were, two were being handed over when the CRM closed, and only one of those got there. All are deleted by then.
    for (const c of [lost, never]) db.update(messages).set({ status: 'sending', providerId: null, createdAt: Date.now() }).where(eq(messages.id, of(c).id)).run()
    fake.messages.splice(fake.messages.findIndex(m => m.to === never.phone), 1)
    deleteContacts([refused.id, lost.id, never.id])
    Object.assign(arrived().find(m => m.to === refused.phone)!, { status: 'undelivered', error_code: 30022 })
    recoverStuck(); startMany(); stopAll(); await syncNow(); await pass(20 * SEC)
    expect([of(refused).status, of(lost).status, of(never).status, arrived().length, listMany()]).toEqual(['scheduled', 'sent', 'sending', 4, []])
    vi.setSystemTime(la(12, 10)); bringBack([refused.id, lost.id, never.id]); await pass(20 * SEC)
    expect([of(refused), of(never)]).toMatchObject([{ status: 'failed', error: expect.stringContaining('while they were deleted') }, { status: 'failed', error: expect.stringContaining('Check whether it arrived') }])
    expect(arrived()).toHaveLength(4)
    await retryMessage(of(never).id); expect([of(never).status, arrived().length]).toEqual(['sent', 5])
  })
  it('looks for the first copy when Twilio took one and never said so', async () => {
    const people = [person(), person(), person()], { id } = await send(people)
    // It does the work and drops the line, and then it cannot be asked either.
    fake.break(/POST .*Messages\.json/, 'lose'); fake.break(/GET .*Messages\.json/, 'drop', 3)
    await pass(5 * SEC); expect([arrived().length, byStatus(id)]).toEqual([1, { scheduled: 3 }])
    fake.trouble.length = 0
    await pass(120 * SEC)
    expect([byStatus(id), arrived().length, new Set(arrived().map(m => m.to)).size]).toEqual([{ sent: 3 }, 3, 3])
  })
})

it('is quick enough for 3,000 people, and everybody gets exactly one', async () => {
  setSetting('practice_mode', false)
  importContacts({ rows: Array.from({ length: 3_000 }, (_, i) => ({ firstName: `Lee ${i}`, phone: `+1${['415', '212', '312', '808'][i % 4]}7${String(100000 + i)}`, texts: { info: true, marketing: true, stopped: false, where: 'Website' } })) } as any)
  const ids = db.select({ id: contacts.id }).from(contacts).all().map(c => c.id), start = performance.now()
  const check = checkMany({ ids, channel: 'sms', body: 'Hi {{contact.first_name}}' }), checked = performance.now() - start
  expect(check).toMatchObject({ ready: { length: 3_000 }, same: 0, notAgreed: 0, needStop: 3_000 })
  const { messageIds, id } = await messageMany({ ids, channel: 'sms', body: 'Hi {{contact.first_name}}' }), written = performance.now() - start - checked
  expect(new Set(outOf(id).map(m => m.toAddress)).size).toBe(3_000)
  expect(messageIds).toHaveLength(3_000)
  console.info(`3,000 people: checked in ${Math.round(checked)} ms, written down in ${Math.round(written)} ms`)
  expect(written).toBeLessThan(90_000)
}, 180_000)
