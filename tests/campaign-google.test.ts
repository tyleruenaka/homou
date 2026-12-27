import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, emailSends, mailboxes, messages } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onEvent } from '../server/lib/bus.ts'
import { setAccount } from '../server/lib/settings.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { createContact, getContact } from '../server/services/contacts.ts'
import { dns, listMailboxes } from '../server/services/mailboxes.ts'
import { recoverStuck } from '../server/services/messages.ts'
import { FakeGoogle, type FakeAccount } from './google-fake.ts'
import { at, leadOf, MIN, restart, step, store, tick, ZONE } from './campaign-world.ts'

const { addPeople, createCampaign, launchCampaign, summaryOf } = store

/** The whole way, with nothing replaced but Google itself: the emails that leave, what mail apps read in them, and the answers that come back. */
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
const fake = await new FakeGoogle().start(), ann = fake.add('ann@work-one.test'), bob = fake.add('bob@work-two.test')
const json = async (method: string, path: string, body?: unknown) => (await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })).json() as Promise<any>
const go = async (ms: number) => { vi.setSystemTime(ms); await tick() }
/** A look every minute. Any longer in between and it takes the computer for asleep, and with Google connected it first gives answers a moment to come in. */
const run = async (until: number, every = MIN) => { while (Date.now() < until) await go(Math.min(until, Date.now() + every)) }
let n = 0
const people = (count: number) => Array.from({ length: count }, () => createContact({ firstName: `P${++n}`, email: `p${n}@client${n}.test`, type: 'cold' }))
// A busy computer needs longer than the usual five seconds for this many requests.
vi.setConfig({ testTimeout: 60_000 })
const start = async (who: { id: string }[], settings = {}) => { const c = createCampaign({ name: `C${n}`, steps: [step('one', 0, '<p>Hi {{firstName}}, see <a href="https://example.com/a">this</a></p>', 'Quick question'), step('two', 1)], settings: { timezone: ZONE, stopForCompany: false, ...settings } }); await addPeople(c.id, { contactIds: who.map(p => p.id) }); return launchCampaign(c.id) }
const rowOf = (contactId: string, stepId: string) => db.select({ send: emailSends, m: messages }).from(emailSends).innerJoin(messages, eq(messages.id, emailSends.messageId)).where(eq(emailSends.contactId, contactId)).all().find(r => r.send.stepId === stepId)
const boxOf = (contactId: string): FakeAccount => (listMailboxes().find(m => m.id === rowOf(contactId, 'one')!.send.mailboxId)!.email === ann.email ? ann : bob)
const toHim = (email: string) => [ann, bob].flatMap(b => b.sent().filter(m => b.header(m.id, 'To') === email))

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2027, 6, 7, 8))
  seed(); setAccount({ timezone: ZONE, ownerName: 'Sam Reed', emailSignature: 'Sam' })
  pointAtFakeGoogle(fake.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 })
  dns.txt = async () => []; dns.mx = async () => []
  onEvent(onCrmEvent); onEvent(onAnswer)
  await fake.setUp(app)
  for (const who of [ann, bob]) await fake.signIn(app, {}, who)
  db.update(mailboxes).set({ gapMin: 1, gapExtra: 0, rampUp: false }).run()
  expect(listMailboxes().map(m => m.connected)).toEqual([true, true])
})
afterAll(() => { fake.stop(); vi.useRealTimers() })
beforeEach(() => { ann.calm(); bob.calm(); restart() })

it('sends, follows up in the same thread, and never over the head of someone who just answered', async () => {
  vi.setSystemTime(at(2027, 6, 7, 9))
  const who = people(4), c = await start(who)
  await run(at(2027, 6, 7, 10))
  expect([ann.sent().length, bob.sent().length]).toEqual([2, 2])
  const [answers, stops, silent] = who, box = boxOf(silent.id), [first] = toHim(silent.email!)
  // The first one is plain text without a pixel or anything else to load, and says how to stop.
  expect(first.raw).toContain('Content-Type: text/plain'); expect(first.raw).not.toContain('text/html')
  expect(first.raw).toContain(`Hi ${silent.firstName}, see this (https://example.com/a)`); expect(first.raw.replace(/=\r?\n/g, '')).toContain('Just reply "stop"')
  expect(box.header(first.id, 'From')).toContain(`Sam Reed <${box.email}>`)
  const unsubscribe = box.header(first.id, 'List-Unsubscribe')!
  expect(unsubscribe).toContain(`mailto:${box.email}?subject=unsubscribe`)

  // Overnight one answers and one uses the unsubscribe button of the mail app. Nothing has read it when the follow-ups are due.
  vi.setSystemTime(at(2027, 6, 8, 8, 59))
  const one = rowOf(answers.id, 'one')!.m, mine = boxOf(answers.id), theirs = boxOf(stops.id)
  mine.write(answers.email!, 'Yes, tell me more', { subject: 'Re: Quick question', threadId: one.threadId!, headers: `In-Reply-To: ${one.rfcMessageId}`, at: Date.now() })
  theirs.write(stops.email!, '', { subject: decodeURIComponent(/subject=([^>]+)/.exec(theirs.header(toHim(stops.email!)[0].id, 'List-Unsubscribe')!)![1]), at: Date.now() })
  await run(at(2027, 6, 8, 11))
  expect([answers, stops, silent].map(p => toHim(p.email!).length)).toEqual([1, 1, 2])
  expect([answers, stops, silent].map(p => leadOf(c.id, p.id).status)).toEqual(['replied', 'unsubscribed', 'done'])
  expect([getContact(answers.id).type, getContact(stops.id).dnd.email, leadOf(c.id, answers.id).interest]).toEqual(['lead', true, 'interested'])
  const [, second] = toHim(silent.email!)
  expect(second.threadId).toBe(first.threadId)
  expect(box.header(second.id, 'Subject')).toBe('Re: Quick question')
  expect(box.header(second.id, 'In-Reply-To')).toBe(rowOf(silent.id, 'one')!.m.rfcMessageId)
  expect(second.raw).toContain('text/html')
  expect(summaryOf(c.id)).toMatchObject({ status: 'done', stats: { contacted: 4, sent: 6, replied: 1, positive: 1, unsubscribed: 1 } })
})

it('sends once when Gmail takes an email and the line goes dead, or the CRM closes', async () => {
  vi.setSystemTime(at(2027, 6, 14, 9))
  const [p] = people(1), c = await start([p])
  // Gmail takes it, the answer is lost, and it cannot be looked up either.
  for (const box of [ann, bob]) { box.trouble(/POST \/upload/, 'act then drop'); box.trouble(/GET \/gmail\/(messages|profile)/, { status: 500 }, 1000) }
  await run(at(2027, 6, 14, 9, 30))
  expect(toHim(p.email!)).toHaveLength(1)
  expect(leadOf(c.id, p.id).lastSentAt).toBeNull()
  recoverStuck(); restart(); ann.calm(); bob.calm()
  await run(at(2027, 6, 14, 12))
  expect(toHim(p.email!)).toHaveLength(1)
  // On to the second one, tomorrow.
  expect(leadOf(c.id, p.id)).toMatchObject({ status: 'active', stepId: 'wait_1', nextAt: at(2027, 6, 15, 9) })
  vi.setSystemTime(at(2027, 6, 15, 8, 55)); await run(at(2027, 6, 15, 10))
  expect(toHim(p.email!)).toHaveLength(2)
  expect(summaryOf(c.id).stats).toMatchObject({ contacted: 1, sent: 2 })
})

it('takes a mailbox that has to sign in again out of the round, and carries on once it is back', async () => {
  vi.setSystemTime(at(2027, 6, 21, 9))
  const who = people(3)
  ann.signOut()
  const c = await start(who)
  await run(at(2027, 6, 21, 10))
  expect(who.map(p => toHim(p.email!).length)).toEqual([1, 1, 1])
  expect(new Set(who.map(p => boxOf(p.id)))).toEqual(new Set([bob]))
  bob.signOut()
  await run(at(2027, 6, 21, 11)); vi.setSystemTime(at(2027, 6, 22, 8, 55)); await run(at(2027, 6, 22, 12))
  expect(who.map(p => toHim(p.email!).length)).toEqual([1, 1, 1])
  expect(summaryOf(c.id).holdUp).toMatch(/can send right now|needs you to sign in again/)
})

it('starts a thread of its own for a new email, whatever subject it has, and answers in one when told to', async () => {
  vi.setSystemTime(at(2027, 7, 5, 9));
  await fake.signIn(app, { account: listMailboxes().find(m => m.email === ann.email)!.id }, ann); await fake.signIn(app, { account: listMailboxes().find(m => m.email === bob.email)!.id }, bob)
  const [p] = people(1), send = (id: string, waitDays: number, subject: string) => ({ ...step(id, waitDays), variants: [{ id: `${id}-a`, subject, html: `<p>${id}</p>` }] })
  const c = createCampaign({ name: 'Threads', steps: [send('one', 0, 'Quick question'), send('two', 1, 'Quick question'), send('three', 1, '')], settings: { timezone: ZONE } }); await addPeople(c.id, { contactIds: [p.id] }); launchCampaign(c.id)
  for (let day = 5; day < 9; day++) { vi.setSystemTime(at(2027, 7, day, 8, 55)); await run(at(2027, 7, day, 9, 20)) }
  const [one, two, three] = toHim(p.email!), from = boxOf(p.id)
  expect([one, two, three].map(m => from.header(m.id, 'Subject'))).toEqual(['Quick question', 'Quick question', 'Re: Quick question'])
  expect(two.threadId).not.toBe(one.threadId); expect(three.threadId).toBe(two.threadId)
  expect([from.header(two.id, 'In-Reply-To'), from.header(two.id, 'References')].map(h => h ?? null)).toEqual([null, null])
  expect(from.header(three.id, 'In-Reply-To')).toBe(rowOf(p.id, 'two')!.m.rfcMessageId)
})
