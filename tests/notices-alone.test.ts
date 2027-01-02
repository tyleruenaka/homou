import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { FIRST_ID } from '../shared/team.ts'
import { app } from '../server/app.ts'
import { db, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { changeState, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { notify } from '../server/services/activity.ts'
import { savePerson } from '../server/services/members.ts'
import { mailAnswer, sendNotices } from '../server/services/notices.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'

const MIN = 60_000, NUMBER = '+14155550199', PHONE = '+14155550111'
let google: FakeGoogle, twilio: Awaited<ReturnType<typeof startFakeTwilio>>, now = Date.parse('2027-03-01T15:00:00Z')
const ask = (method: string, at: string, body?: unknown) => app.request(`http://localhost:4747/api${at}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }, { door: 'home' })
const emails = () => [...google.mail.values()].map(m => ['from', 'to', 'subject'].map(name => m.payload.headers!.find(h => h.name.toLowerCase() === name)?.value))
const texts = () => twilio.messages.map(m => [m.from, m.to, m.body])
const later = (ms: number) => vi.setSystemTime(now += ms)

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now })
  seed(); setSetting('practice_mode', false); setAccount({ ownerName: 'Robin Reed', ownerEmail: 'robin@example.com', ownerPhone: PHONE })
  google = await new FakeGoogle('info@example.com').start(); twilio = await startFakeTwilio()
  pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 }); useFakeTwilio(twilio.url)
  await google.setUp(app); expect(await google.signIn(app)).toMatchObject({ state: 'connected' }); stopAll()
  expect((await ask('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN })).status).toBe(200)
  expect((await ask('POST', '/phone/use', { sid: twilio.addNumber(NUMBER).sid, takeOver: true })).status).toBe(200)
  changeState(s => { for (const l of s.lines) l.readyAt = 1 })
})
beforeEach(async () => { later(60 * MIN); db.delete(notifications).run(); google.mail.clear(); twilio.messages.length = 0; savePerson(FIRST_ID, { notices: {} }); await sendNotices(now); later(MIN) })
afterAll(async () => { vi.useRealTimers(); await twilio.close(); google.stop() })

it('sends somebody alone nothing by email or SMS until they choose it', async () => {
  notify('Maya Chen texted you', { kind: 'message' }); notify('Your OK is needed', { kind: 'question' }); later(6 * MIN); await sendNotices(now)
  expect([emails(), texts()]).toEqual([[], []])
})
it('emails what they chose, from the connected mailbox to their own address, as one email and once', async () => {
  savePerson(FIRST_ID, { notices: { message: { email: true } } })
  notify('Maya Chen texted you', { kind: 'message', body: 'See you at 3' }); notify('Missed call from Leo Park', { kind: 'call' }); notify('Due now: Call Ava', { kind: 'task' })
  later(MIN); await sendNotices(now); later(10 * MIN); await sendNotices(now)
  expect(emails()).toEqual([[expect.stringContaining('info@example.com'), 'robin@example.com', 'Maya Chen texted you, and 1 more']])
  expect(texts()).toEqual([])
})
it('texts what they chose, from the Twilio number to their own phone', async () => {
  savePerson(FIRST_ID, { notices: { soon: { text: true } } })
  notify('Demo starts at 3:00 PM', { kind: 'soon' }); notify('Maya Chen texted you', { kind: 'message' })
  later(MIN); await sendNotices(now); later(MIN); await sendNotices(now)
  expect(texts()).toEqual([[NUMBER, PHONE, 'Demo starts at 3:00 PM']]); expect(emails()).toEqual([])
})
it('still emails when so many wrote that one line stands for all of them', async () => {
  savePerson(FIRST_ID, { notices: { message: { email: true } } })
  for (const who of ['Ann', 'Ben', 'Cid', 'Dee', 'Eve']) notify(`${who} emailed you`, { kind: 'message', group: 'messages', who, link: `/conversations/${who}` })
  later(MIN); await sendNotices(now)
  expect(emails().map(e => e[2])).toEqual(['5 people wrote to you'])
})
it('keeps what was chosen a moment before when the next choice comes in', async () => {
  await ask('PATCH', '/me', { notices: { message: { email: true } } }); await ask('PATCH', '/me', { notices: { task: { text: true } } }); await ask('PATCH', '/me', { notices: { message: { text: false } } })
  expect((await (await ask('GET', '/me')).json()).notices).toEqual({ message: { email: true, text: false }, task: { text: true } })
})
it('does not write about answers to a form that are on their way as an email already', () => {
  savePerson(FIRST_ID, { notices: { form: { email: true } } })
  for (let i = 0; i < 5; i++) { const link = `/forms/f?tab=answers&answer=${i}`; notify(`Q${i} filled in "Quote"`, { kind: 'form', group: 'forms', who: `Q${i}`, link }); mailAnswer(`${i}`, link) }
  expect(db.select().from(notifications).all().map(n => [n.title, n.mail])).toEqual([['5 answers to your forms', null]])
})
