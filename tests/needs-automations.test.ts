import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { Calendar, WorkflowStep, WorkflowTrigger } from '../shared/types.ts'
import { needText } from '../shared/needs.ts'
import { saveAiSettings } from '../server/ai/client.ts'
import { db, mailboxes, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { bookAppointment, createCalendar, updateCalendar } from '../server/services/calendars.ts'
import { listMessages } from '../server/services/conversations.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { getRun, getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, publish, saveWorkflow } from '../server/workflows/store.ts'
import { at, box, clean, DAY, fakeProvider, flow, goTo, HOUR, leadOf, MIN, person, run, world, ZONE } from './campaign-world.ts'

/** What an automation does while something it needs is not connected or filled in, and what it says about that before it is turned on. */
const there = vi.hoisted(() => ({ page: true, phone: true, texts: [] as string[] }))
vi.mock('../server/providers/google-sync.ts', async original => ({ ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id), accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }) }))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>(), has = () => db.select().from(mailboxes).all().length > 0
  const phone = { name: 'a phone', connected: () => true, from: () => '+14155550100', send: async (m: { body: string }) => { there.texts.push(m.body); return { providerId: crypto.randomUUID() } } }
  return {
    ...real, connectionStatus: () => { const s = real.connectionStatus(); return { ...s, phone: { ...s.phone, connected: there.phone }, google: { ...s.google, connected: has() } } },
    mailSender: (id: string) => ({ ...real.mailSender(id), connected: () => db.select().from(mailboxes).all().some(m => m.id === id) }),
    smsProvider: (c: { sample: boolean }) => (there.phone && !c.sample ? phone : real.smsProvider(c)), emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample || !has() ? real.emailProvider(c) : fakeProvider(id ?? 'main')),
    providerFor: (m: any, c: any) => (m.provider === phone.name ? phone : m.provider === 'practice' ? real.providerFor(m, c) : fakeProvider(m.mailboxId ?? 'main')),
  }
})
vi.mock('../server/providers/cloud.ts', async original => ({ ...await original<object>(), cloudReady: () => there.page, cloudUrl: () => (there.page ? 'https://page.example.com' : null), customerAddress: () => (there.page ? 'https://page.example.com' : null), signKey: () => Buffer.alloc(32) }))
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
vi.setConfig({ testTimeout: 60_000 })

const START = at(2027, 6, 7, 10)
let type: Calendar
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  setSetting('practice_mode', false)
  saveAiSettings({ mode: null, paused: false, problem: null })
  clean()
  Object.assign(there, { page: true, phone: true, texts: [] })
  type ??= createCalendar({ name: 'First chat' })
  page(true)
})
afterEach(async () => { await settled(); vi.useRealTimers() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }
const page = (on: boolean) => { type = updateCalendar(type.id, { booking: { ...type.booking, on } }) }
const sms = (body: string): WorkflowStep => ({ id: 'send_sms_1', type: 'send_sms', config: { body } }), mail = (html: string, config = {}): WorkflowStep => ({ id: 'send_email_1', type: 'send_email', config: { subject: 'Hello', html, thread: 'new', ...config } })
const made = (steps: WorkflowStep[], triggers: WorkflowTrigger[] = [{ id: 't', type: 'manual', config: {} }]) => createWorkflow({ name: 'Welcome', graph: { triggers, steps }, settings: { window: null } })
const phoneOf = (() => { let n = 0; return () => `+1415556${2000 + ++n}` })()
const start = async (w: { id: string }, ids: Parameters<typeof enrollAs>[1]) => { const got = enrollAs(publish(w.id), ids, { type: 'manual' }); await settled(); if (!('run' in got)) throw new Error(got.why); return got.run.id }
const said = (id: string) => logsOf(id).map(l => l.detail), alerts = () => db.select().from(notifications).all().map(x => [x.title, x.link])
const PICK = 'Pick a time: {{booking.first-chat}}'

it('waits for a phone number instead of failing for everybody, says so once, and goes on by itself', async () => {
  there.phone = false
  const w = made([sms('Hi {{contact.first_name}}')]), [a, b] = [person({ firstName: 'Ann', phone: phoneOf() }), person({ firstName: 'Ben', phone: phoneOf() })]
  const runs = [await start(w, { contactId: a.id }), await start(w, { contactId: b.id })]
  expect(runs.map(id => getRun(id)!.status)).toEqual(['waiting', 'waiting'])
  expect(said(runs[0])).toEqual([`Waiting for Twilio. ${needText('texts')}`])
  expect(leadOf(w.id, a.id)).toMatchObject({ where: 'Waiting for Twilio', nextAt: null })
  expect(alerts()).toEqual([['Automations are waiting for Twilio', '/settings/connections#phone']])
  // It is not asked for again and again meanwhile.
  await goTo(START + 2 * HOUR)
  expect(said(runs[0])).toHaveLength(1)
  there.phone = true
  await run(START + 2 * HOUR + 4 * MIN, MIN)
  expect(there.texts.sort()).toEqual(['Hi Ann', 'Hi Ben'])
  expect(runs.map(id => getRun(id)!.status)).toEqual(['completed', 'completed'])
})
it('gives up after 3 days, with the reason', async () => {
  there.phone = false
  const c = person({ phone: phoneOf() }), id = await start(made([sms('Hi')]), { contactId: c.id })
  await goTo(START + 3 * DAY + MIN)
  expect(getRun(id)).toMatchObject({ status: 'failed', reason: `It waited 3 days. ${needText('texts')}` })
  there.phone = true
  await goTo(START + 4 * DAY)
  expect(there.texts).toEqual([])
})
it('sends no booking link that is blank, and none that leads to a page that is turned off', async () => {
  const c = person({ phone: phoneOf() }), w = made([sms(PICK)])
  const id = await start(w, { contactId: c.id })
  expect(there.texts).toEqual([expect.stringMatching(/^Pick a time: https:\/\/page\.example\.com\/b\/first-chat/)])
  expect(getRun(id)!.status).toBe('completed')

  const later = person({ phone: phoneOf() }), other = publish(w.id)
  there.page = false
  const got = enrollAs(other, { contactId: later.id }, { type: 'manual' }) as { run: { id: string } }
  await settled()
  expect(said(got.run.id)).toEqual([`Waiting for Cloudflare. ${needText('booking_links')}`])
  // Connected, but the page of this type is off now.
  there.page = true; page(false)
  await run(START + 4 * MIN, MIN)
  expect(said(got.run.id)).toEqual(['Waiting for a booking page. The booking page of "First chat" is turned off'])
  page(true)
  await run(START + 8 * MIN, MIN)
  expect(there.texts).toHaveLength(2)
  expect(there.texts.every(t => /\/b\/first-chat/.test(t))).toBe(true)
})
it('plays it in practice, where nothing really leaves', async () => {
  there.page = there.phone = false
  setSetting('practice_mode', true)
  const c = person({ phone: phoneOf() }), id = await start(made([sms(PICK)]), { contactId: c.id })
  expect(getRun(id)!.status).toBe('completed')
  expect(listMessages({ contactId: c.id })).toMatchObject([{ body: 'Pick a time:', simulated: true }])
})
it('does not remind of an appointment that has begun meanwhile', async () => {
  there.phone = false
  const c = person({ phone: phoneOf() }), a = bookAppointment({ calendarId: type.id, contactId: c.id, startAt: START + 5 * HOUR })
  const id = await start(made([sms('See you at {{appointment.only_start_time}}')], [{ id: 't', type: 'appointment_booked', config: {} }]), { contactId: c.id, appointmentId: a.id })
  await goTo(START + 5 * HOUR + MIN)
  there.phone = true
  await goTo(START + 6 * HOUR)
  expect([getRun(id)!.status, said(id).at(-1), there.texts]).toEqual(['completed', 'Skipped: the appointment began before it could go out', []])
})
it('keeps a list waiting for as long as it takes, nobody on hold', async () => {
  box('b')
  const people = [person(), person()], w = flow([mail(`<p>${PICK}</p>`)], { email: { mailboxes: ['b'] } })
  await addPeople(w.id, { contactIds: people.map(p => p.id) }); publish(w.id)
  there.page = false
  await run(START + 40 * MIN, MIN)
  expect(people.map(p => leadOf(w.id, p.id))).toMatchObject([{ where: 'Waiting for Cloudflare', pausedAt: null }, { where: 'Waiting for Cloudflare', pausedAt: null }])
  await goTo(START + 7 * DAY)
  expect(world.sent).toEqual([])
  there.page = true
  await run(START + 7 * DAY + HOUR, MIN)
  expect(world.sent.map(m => /\/b\/first-chat/.test(m.html ?? ''))).toEqual([true, true])
})

it('goes on without the link once it is taken out of the text', async () => {
  const w = made([sms(PICK)]), c = person({ phone: phoneOf() })
  publish(w.id); there.page = false
  const got = enrollAs(getWorkflow(w.id), { contactId: c.id }, { type: 'manual' }) as { run: { id: string } }
  await settled()
  expect(getRun(got.run.id)!.status).toBe('waiting')
  saveWorkflow(w.id, { graph: { ...w.draft, steps: [sms('Just reply to this')] } }); publish(w.id, { people: 'move' })
  await run(START + 4 * MIN, MIN)
  expect([getRun(got.run.id)!.status, there.texts]).toEqual(['completed', ['Just reply to this']])
})

it('says before it is turned on what its links are waiting for, also when nobody is in it yet', () => {
  const w = made([sms(PICK), mail(`<p>${PICK}</p>`)]), missing = () => checkWorkflow(w.id).problems.filter(p => p.need)
  expect(missing()).toEqual([])
  there.page = false
  // One line, however many steps use it.
  expect(missing()).toEqual([{ stepId: 'send_sms_1', need: 'booking_links', message: needText('booking_links') }])
  expect(() => publish(w.id)).toThrow('Fix one thing')
  // With practice mode on it can run, and says what is missing for real.
  setSetting('practice_mode', true)
  expect([missing(), checkWorkflow(w.id).warnings.filter(p => p.need)]).toEqual([[], [{ stepId: 'send_sms_1', need: 'booking_links', message: needText('booking_links') }]])
  setSetting('practice_mode', false)
  there.page = true; page(false)
  expect(missing()).toEqual([{ stepId: 'send_sms_1', need: 'booking_links', link: '/calendar#booking-links', message: 'The booking page of "First chat" is turned off, so its link would be blank' }])
  // With words to fall back on nothing is blank.
  expect(checkWorkflow(made([sms('{{booking.first-chat | Just reply to this}}')]).id).problems).toEqual([])
})
it('does not tell anybody to check how a tag is written when Cloudflare is what is missing', async () => {
  box('b'); there.page = false
  const w = flow([mail(`<p>${PICK}</p>`)], { email: { mailboxes: ['b'], optOut: 'link', trackOpens: true } })
  await addPeople(w.id, { contactIds: [person().id] })
  const real = checkWorkflow(w.id), practice = checkWorkflow(w.id, true)
  expect(real.problems).toEqual([{ stepId: 'send_email_1', need: 'booking_links', message: needText('booking_links') }])
  expect(real.warnings.filter(p => p.need).map(p => [p.need, p.message])).toEqual([
    ['unsubscribe_links', 'Unsubscribe links need Cloudflare. Your emails ask people to reply "stop" instead, and that works'], ['opens_clicks', 'Tracking opens and clicks needs Cloudflare. Replies and bounces are counted anyway'],
  ])
  expect([practice.problems, practice.warnings.some(p => p.need === 'booking_links')]).toEqual([[], true])
  db.delete(mailboxes).run()
  expect(checkWorkflow(w.id).problems.find(p => p.tab === 'mailboxes')).toEqual({ tab: 'mailboxes', need: 'email', link: '/workflows?tab=mailboxes', message: 'Connect a mailbox to send from' })
})
it('says how many never agreed to texts', async () => {
  setSetting('practice_mode', true)
  const w = made([sms('Hi')], []), about = () => checkWorkflow(w.id).warnings.filter(p => /agreed/.test(p.message)).map(p => p.message)
  expect(about()).toEqual([])
  await addPeople(w.id, { contactIds: [person({ phone: phoneOf() }).id, person({ phone: phoneOf() }).id, person({ phone: phoneOf(), sample: true }).id] })
  expect(about()).toEqual(['Once it is real, 2 people would get no texts, because they never agreed to any'])
  // Whoever you say yes to yourself is up to you.
  expect(checkWorkflow(made([{ ...sms('Hi'), config: { body: 'Hi', approve: true } }], []).id).warnings).toEqual([])
})
