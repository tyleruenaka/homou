import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { Who } from '../shared/team.ts'
import { fieldsOf, findProblems, newStep, stepDef, visible } from '../shared/workflows.ts'
import { app } from '../server/app.ts'
import { contactFollowers, db, members, notifications, workflowRuns } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { changeState, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { createContact, setDnd } from '../server/services/contacts.ts'
import { ensureConversation } from '../server/services/conversations.ts'
import { saveFile } from '../server/services/files.ts'
import { block } from '../server/services/never-email.ts'
import { createOpportunity, listPipelines } from '../server/services/opportunities.ts'
import { enrollAs, recoverRuns, tick, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, publish, testWorkflow } from '../server/workflows/store.ts'
import { NO_NAMES, stepLine } from '../web/src/features/workflows/describe.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'

const MIN = 60_000, NUMBER = '+14155550199', MINE = '+14155550111', KIM = 'kim-0000-0000', LEE = 'lee-0000-0000'
let google: FakeGoogle, twilio: Awaited<ReturnType<typeof startFakeTwilio>>, now = Date.parse('2027-03-01T17:00:00Z'), n = 0
const ask = (method: string, at: string, body?: unknown) => app.request(`http://localhost:4747/api${at}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }, { door: 'home' })
const header = (m: { payload: { headers?: { name: string; value: string }[] } }, name: string) => m.payload.headers!.find(h => h.name.toLowerCase() === name)?.value
const emails = () => [...google.mail.values()].map(m => ['to', 'cc', 'subject'].map(name => header(m, name)))
const texts = () => twilio.messages.map(m => [m.from, m.to, m.body])
const bell = () => db.select({ to: notifications.memberId, title: notifications.title, body: notifications.body, link: notifications.link, kind: notifications.kind }).from(notifications).orderBy(sql`rowid`).all()
const settled = async () => { await workflowsSettled(); await eventsSettled(); await workflowsSettled() }
const make = (config: Record<string, unknown>) => createWorkflow({ name: 'Auto', graph: { triggers: [], steps: [{ id: 'notify_me_1', type: 'notify_me', config }, { id: 'add_note_1', type: 'add_note', config: { body: 'went on' } }] } })
const person = (more: object = {}) => createContact({ name: 'Maya Chen', email: `maya${++n}@client.test`, ...more })
async function go(config: Record<string, unknown>, contact = person()) {
  const w = publish(make(config).id), got = enrollAs(w, { contactId: contact.id }, { type: 'manual' })
  await settled()
  const [first, second] = logsOf((got as { run: { id: string } }).run.id)
  expect(second?.type).toBe('add_note')
  return first.detail
}
const team = () => {
  db.insert(members).values({ id: 'owner', role: 'owner', status: 'active', short: '0' }).run()
  for (const [id, name, phone] of [[KIM, 'Kim Lee', '+14155550122'], [LEE, 'Lee Novak', null]] as const) db.insert(members).values({ id, name, phone, email: `${id.slice(0, 3)}@example.com`, role: 'member', status: 'active', short: id.slice(0, 3) }).run()
}
const later = (ms: number) => vi.setSystemTime(now += ms)
const only = (...ids: string[]): Who => ({ kind: 'members', ids })

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now })
  seed(); onEvent(onCrmEvent); setSetting('practice_mode', false)
  google = await new FakeGoogle('info@example.com').start(); twilio = await startFakeTwilio()
  pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 }); useFakeTwilio(twilio.url)
  setAccount({ ownerName: 'Robin Reed', ownerEmail: 'robin@example.com', ownerPhone: MINE })
  await google.setUp(app); expect(await google.signIn(app)).toMatchObject({ state: 'connected' })
  await ask('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN }); await ask('POST', '/phone/use', { sid: twilio.addNumber(NUMBER).sid, takeOver: true })
  changeState(s => { for (const l of s.lines) l.readyAt = 1 }); stopAll()
})
beforeEach(async () => { await settled(); vi.setSystemTime(now += 120 * MIN); for (const t of [notifications, members, contactFollowers]) db.delete(t).run(); google.mail.clear(); twilio.messages.length = 0; setAccount({ ownerEmail: 'robin@example.com', ownerPhone: MINE }) })
afterAll(async () => { await settled(); vi.useRealTimers(); await twilio.close(); google.stop() })

it('texts you from your number, and emails you from your mailbox with a copy, with their details filled in', async () => {
  expect(await go({ type: 'sms', message: 'New lead: {{contact.name}}' })).toBe('Texted you: New lead: Maya Chen')
  expect(await go({ type: 'email', subject: 'New lead: {{contact.name}}', html: '<p>Call {{contact.first_name}} <b>now</b></p>', cc: 'boss@example.com' }, person({ name: '<i>Maya</i> Chen' }))).toBe('Emailed you: New lead: <i>Maya</i> Chen')
  expect(texts()).toEqual([[NUMBER, MINE, 'New lead: Maya Chen']])
  expect(emails()).toEqual([['robin@example.com', 'boss@example.com', 'New lead: <i>Maya</i> Chen']])
  expect(JSON.stringify([...google.mail.values()].map(m => m.raw))).not.toContain('<i>Maya</i></')
  expect(bell()).toEqual([])
})
it('carries files in an email', async () => {
  const file = saveFile({ name: 'offer.txt', mime: 'text/plain', data: Buffer.from('hello') })
  await go({ type: 'email', subject: 'Offer', html: '<p>Here</p>', fileIds: [file.id] })
  expect(JSON.stringify([...google.mail.values()][0].payload)).toContain('offer.txt')
})
it('goes to another address or number, unless that one does not want to hear from you', async () => {
  const other = { type: 'sms', custom: true, message: 'New lead' }
  expect(await go({ ...other, phone: '(415) 555-0133' })).toBe('Texted (415) 555-0133: New lead')
  expect(await go({ type: 'email', custom: true, address: 'desk@example.com', subject: 'New lead', html: '<p>x</p>' })).toBe('Emailed desk@example.com: New lead')
  expect([texts().map(t => t[1]), emails().map(e => e[0])]).toEqual([['+14155550133'], ['desk@example.com']])
  const stopped = person({ phone: '+14155550144' }); setDnd(stopped.id, { sms: true }); block(['gone@example.com'])
  expect(await go({ ...other, phone: '+1 415 555 0144' })).toBe('Skipped: +1 415 555 0144 does not want to hear from you')
  expect(await go({ type: 'email', custom: true, address: 'gone@example.com', subject: 'New lead', html: '<p>x</p>' })).toBe('Skipped: gone@example.com does not want to hear from you')
  expect([texts().length, emails().length, bell()]).toEqual([1, 1, []])
  expect(await go({ ...other, phone: '12' })).toBe('Skipped: "12" is not a phone number, so it is under the bell instead')
  expect(bell().map(b => [b.title, b.body])).toEqual([['New lead', '"12" is not a phone number.']])
})
it('leaves out of the copies who wants no email from you, and what is no address', async () => {
  setDnd(person({ email: 'stopped@client.test' }).id, { all: true }); block(['never@client.test'])
  await go({ type: 'email', subject: 'New lead', html: '<p>x</p>', cc: 'Boss <boss@example.com>, stopped@client.test, nonsense', bcc: 'never@client.test' })
  expect(emails()).toEqual([['robin@example.com', 'Boss <boss@example.com>', 'New lead']])
  expect(JSON.stringify([...google.mail.values()].map(m => m.payload.headers))).not.toContain('never@client.test')
})
it('sends nothing when there is no text left once it is filled in', async () => {
  expect(await go({ type: 'sms', message: '{{contact.city}}' })).toBe('Skipped: there is no text in it'); expect([texts(), bell()]).toEqual([[], []])
})
it('stands under the bell when it cannot go out, says why, and the automation goes on', async () => {
  setAccount({ ownerPhone: '' })
  const contact = person()
  expect(await go({ type: 'sms', message: 'New lead' }, contact)).toBe('Skipped: You have no phone number, so it is under the bell instead')
  expect(bell()).toEqual([{ to: null, title: 'New lead', body: 'You have no phone number.', link: `/contacts/${contact.id}`, kind: 'automation' }])
})
it('stops texting the same phone after twenty in an hour, and keeps the rest under the bell', async () => {
  const all = []
  for (let i = 0; i < 22; i++) all.push(await go({ type: 'sms', message: `Lead ${i}` }))
  expect(texts()).toHaveLength(20); expect(all.at(-1)).toBe('Skipped: You already got 20 of them in the last hour, so it is under the bell instead')
  expect(bell().map(b => b.title)).toEqual(['Lead 20', 'Lead 21'])
  vi.setSystemTime(now += 61 * MIN); await go({ type: 'sms', message: 'Later' }); expect(texts()).toHaveLength(21)
})
it('keeps to the limit when a whole list arrives at the same moment', async () => {
  const w = publish(make({ type: 'sms', message: 'Lead {{contact.name}}' }).id)
  for (let i = 0; i < 60; i++) enrollAs(w, { contactId: person().id }, { type: 'manual' })
  await settled()
  expect(texts()).toHaveLength(20); expect(bell()).toHaveLength(40)
})
it('is not sent a second time when the CRM closed in the middle, and stands under the bell', async () => {
  const w = publish(make({ type: 'sms', message: 'New lead' }).id), contact = person(), { run } = enrollAs(w, { contactId: contact.id }, { type: 'manual' }) as { run: { id: string } }
  await settled(); twilio.messages.length = 0; db.delete(notifications).run()
  db.update(workflowRuns).set({ status: 'active', finishedAt: null, stepId: 'notify_me_1', vars: { started: { stepId: 'notify_me_1', at: now, id: 'cut-off' } } }).where(eq(workflowRuns.id, run.id)).run()
  recoverRuns()
  for (let i = 0; i < 15; i++) { later(50_000); tick() }
  await settled()
  expect(texts()).toEqual([]); expect(bell().map(b => [b.title, b.body])).toEqual([['New lead', 'The CRM closed while this was going out, so it may not have arrived.']])
})
it('reaches the teammates it is for, each once, with followers on top, and whoever has no number under the bell', async () => {
  team()
  const contact = person({ assignedId: KIM })
  db.insert(contactFollowers).values([{ contactId: contact.id, memberId: LEE }, { contactId: contact.id, memberId: KIM }]).run()
  expect(await go({ type: 'sms', to: { kind: 'assigned' }, followers: true, message: 'New lead' }, contact)).toBe('Texted Kim Lee: New lead. Lee Novak has no phone number, so it is under the bell instead')
  expect(texts().map(t => t[1])).toEqual(['+14155550122']); expect(bell().map(b => [b.to, b.body])).toEqual([[LEE, 'Lee Novak has no phone number.']])
  await go({ type: 'email', to: only(KIM, LEE), subject: 'Both', html: '<p>x</p>', cc: 'boss@example.com' })
  expect(emails()).toEqual([['kim@example.com', 'boss@example.com', 'Both'], ['lee@example.com', undefined, 'Both']])
})
it('tells followers next to an address of its own, and writes to nobody who has not joined yet', async () => {
  team(); db.update(members).set({ status: 'invited' }).where(eq(members.id, LEE)).run()
  const contact = person(); db.insert(contactFollowers).values([{ contactId: contact.id, memberId: KIM }, { contactId: contact.id, memberId: LEE }]).run()
  expect(await go({ type: 'email', custom: true, address: 'desk@example.com', followers: true, subject: 'New lead', html: '<p>x</p>' }, contact)).toBe('Emailed desk@example.com and Kim Lee: New lead. Lee Novak has not joined yet, so it is under the bell instead')
  expect(emails().map(e => e[0])).toEqual(['desk@example.com', 'kim@example.com'])
})
it('tells the admins when nobody it is for is there', async () => {
  team()
  expect(await go({ type: 'email', to: { kind: 'assigned' }, subject: 'New lead', html: '<p>x</p>' })).toBe('Emailed Robin Reed: New lead. Nobody it is for is here')
})
it('opens the contact, their conversation or their opportunity', async () => {
  const contact = person(), [p] = listPipelines(), link = async (page?: string) => { db.delete(notifications).run(); await go({ type: 'notification', title: 'Look', page }, contact); return bell()[0].link }
  expect([await link(), await link('contact'), await link('opportunity')]).toEqual(Array(3).fill(`/contacts/${contact.id}`))
  const deal = createOpportunity({ contactId: contact.id, pipelineId: p.id, stageId: p.stages[0].id, name: 'Roof' }); await settled()
  expect([await link('opportunity'), await link('conversation')]).toEqual([`/opportunities?deal=${deal.id}`, `/conversations/${ensureConversation(contact.id).id}`])
})
it('only says what it would do in a test run, and sends a real one to yourself when you ask', async () => {
  const w = make({ type: 'sms', custom: true, phone: '(415) 555-0133', message: 'Hi {{contact.first_name}}' }), contact = person()
  expect((await testWorkflow(w.id, contact.id)).logs[0].detail).toBe('Would text (415) 555-0133: Hi Maya'); expect(texts()).toEqual([])
  const res = await ask('POST', `/workflows/${w.id}/test-notification`, { stepId: 'notify_me_1', contactId: contact.id })
  expect([res.status, await res.json()]).toEqual([200, { to: MINE }]); expect(texts()).toEqual([[NUMBER, MINE, 'Hi Maya']])
  expect((await ask('POST', `/workflows/${make({ title: 'x' }).id}/test-notification`, { stepId: 'notify_me_1' })).status).toBe(404)
})
it('shows only what the chosen type needs, and says what is missing', () => {
  const shown = (config: Record<string, unknown>, team = false) => fieldsOf(stepDef('notify_me')!, team).filter(f => visible(f, config)).map(f => f.label)
  expect(shown({})).toEqual(['Type of notification', 'Title', 'Message', 'Redirect page'])
  expect(shown({ type: 'email' })).toEqual(['Type of notification', 'To', 'Subject', 'Message', 'Cc', 'Bcc', 'Attachments'])
  expect(shown({ type: 'sms', custom: true })).toEqual(['Type of notification', 'To', 'Phone number', 'Message', 'Pictures'])
  expect(shown({}, true)).toEqual(['Type of notification', 'To', 'Title', 'Message', 'Redirect page', 'Also tell followers of the contact', 'Also by email'])
  expect(shown({ type: 'sms' }, true)).toEqual(['Type of notification', 'To', 'Message', 'Pictures', 'Also tell followers of the contact'])
  const problems = (config: Record<string, unknown>) => findProblems({ triggers: [], steps: [{ id: 'notify_me_1', type: 'notify_me', config }] }).map(p => p.message)
  expect(problems({ type: 'sms', custom: true })).toEqual(['Internal notification: "Phone number" is empty', 'Internal notification: "Message" is empty'])
  expect([problems({ title: 'x' }), problems({ type: 'email', subject: 'x', html: '<p>x</p>' })]).toEqual([[], []])
})
it('says on its card how it goes out and to whom', () => {
  const graph = { triggers: [], steps: [] }, line = (config: Record<string, unknown>) => stepLine({ ...newStep(graph, 'notify_me'), config }, graph, NO_NAMES)
  expect([line({ title: 'Look' }), line({ type: 'sms', message: 'Hi' }), line({ type: 'email', subject: 'Hi', custom: true, address: 'desk@example.com' }), line({ type: 'sms', message: 'Hi', to: { kind: 'assigned' } })]).toEqual(['Look', 'SMS: You', 'Email: desk@example.com', 'SMS: The assigned person'])
})
