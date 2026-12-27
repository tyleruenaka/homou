import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { WorkflowBranch, WorkflowStep } from '../shared/types.ts'
import { threadOf } from '../shared/workflows.ts'
import { saveAiSettings } from '../server/ai/client.ts'
import { approve, editApproval, listApprovals } from '../server/ai/approvals.ts'
import { db, emailSends, mailboxes, messages } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { updateContact } from '../server/services/contacts.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { receiveMessage } from '../server/services/messages.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { previewStep } from '../server/workflows/email.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, publish, saveWorkflow } from '../server/workflows/store.ts'
import { at, box, clean, fakeProvider, flow, leadOf, MIN, person, run, runDays, world, ZONE } from './campaign-world.ts'

/** Whether an email answers the last one or starts a thread of its own, whatever path somebody took. */
vi.mock('../server/providers/google-sync.ts', async original => ({
  ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id),
  accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }),
}))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, mailSender: (id: string) => ({ ...real.mailSender(id), connected: () => db.select().from(mailboxes).all().some(m => m.id === id) }), emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample || !db.select().from(mailboxes).all().length ? real.emailProvider(c as { sample: boolean }) : fakeProvider(id ?? 'main')), providerFor: (m: any, c: any) => (c.sample || m.provider === 'practice' || m.channel === 'sms' ? real.providerFor(m, c) : fakeProvider(m.mailboxId ?? 'main')) }
})
const page = vi.hoisted(() => ({ on: true }))
vi.mock('../server/providers/cloud.ts', async original => ({ ...await original<object>(), cloudReady: () => page.on, cloudUrl: () => (page.on ? 'https://page.example.com' : null), signKey: () => Buffer.alloc(32) }))
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async (domain: string) => !world.noMail.has(domain) }))
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

/** A Monday, 8 in the morning in New York. */
const START = at(2027, 6, 7, 8)
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  setSetting('practice_mode', true)
  saveAiSettings({ mode: null, paused: false, problem: null })
  clean()
})
afterEach(async () => { await settled(); vi.useRealTimers() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }
const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[]): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }) })
const b = (id: string, steps: WorkflowStep[] = [], more: Partial<WorkflowBranch> = {}): WorkflowBranch => ({ id, name: id, steps, ...more })
const mail = (n: number, config: Record<string, any> = {}) => s(`send_email_${n}`, { subject: `Subject ${n}`, html: `<p>Email ${n} for {{firstName}}</p>`, thread: 'new', ...config })
const pause = (amount: number, unit = 'days', n = 1) => s(`wait_${n}`, { mode: 'duration', duration: { amount, unit } })

const reply = (n: number, html = `<p>Email ${n}</p>`) => mail(n, { thread: 'reply', subject: 'never shown', html })
const go = async (steps: WorkflowStep[], people: { id: string }[], settings: Parameters<typeof flow>[1] = {}) => { const w = flow(steps, settings); await addPeople(w.id, { contactIds: people.map(p => p.id) }); publish(w.id); await run(at(2027, 6, 7, 11), MIN); await runDays(5, 10 * MIN); return w }
/** What someone got: the subject, and which of their emails began the thread. */
const got = (c: { id: string }) => { const mine = world.sent.filter(x => x.contactId === c.id); return mine.map(x => [x.subject, x.threadId === null ? 'own' : mine.findIndex(y => `t-${y.id}` === x.threadId)]) }
const lines = (w: { id: string }, c: { id: string }) => logsOf(leadOf(w.id, c.id).runId!).map(l => l.detail)
const city = (name: string) => ({ filters: { match: 'all' as const, conditions: [{ field: 'contact.city', op: 'is' as const, value: name }] } })
beforeEach(() => { box('a', { gapMin: 1, dailyLimit: 200 }) })

it('answers the last email they really got, on every path', async () => {
  const [yes, no, loop] = [person({ city: 'Yes' }), person({ city: 'No' }), person({ city: 'Loop' })]
  const w = await go([
    s('if_else_1', {}, [b('yes', [mail(1)], city('Yes')), b('loop', [mail(5), s('go_to_1', { stepId: 'send_email_3' })], city('Loop')), b('none')]),
    pause(1), reply(2), s('split_1', {}, [b('x', [pause(1, 'days', 2)], { percent: 100 }), b('y', [mail(9)], { percent: 0 })]), mail(3), pause(1, 'days', 3), reply(4),
  ], [yes, no, loop])
  // Nobody hears "just following up" who did not hear anything before.
  expect(got(yes)).toEqual([['Subject 1', 'own'], ['Re: Subject 1', 0], ['Subject 3', 'own'], ['Re: Subject 3', 2]])
  expect(got(no)).toEqual([['Subject 3', 'own'], ['Re: Subject 3', 0]])
  expect(lines(w, no)).toContain('Skipped: there is no earlier email to reply to')
  expect(got(loop)).toEqual([['Subject 5', 'own'], ['Subject 3', 'own'], ['Re: Subject 3', 1]])
  expect(checkWorkflow(w.id).warnings).toContainEqual(expect.objectContaining({ stepId: 'send_email_2', message: expect.stringMatching(/^Email \d replies to the email before it\. People who come by "none" have had none, so they skip it$/), fix: { label: 'Start a new email', step: { id: 'send_email_2', config: { thread: 'new' } } } }))
})
it('passes over an email that was skipped, came back or is deleted since', async () => {
  const c = person(), d = person(), w = flow([mail(1), pause(1), mail(2), pause(1, 'days', 2), reply(3)]); await addPeople(w.id, { contactIds: [c.id, d.id] }); publish(w.id)
  await run(at(2027, 6, 7, 10), MIN)
  saveWorkflow(w.id, { wordingsOff: ['send_email_2/a'] })
  await runDays(4, 10 * MIN)
  expect([got(c), got(d)]).toEqual(Array(2).fill([['Subject 1', 'own'], ['Re: Subject 1', 0]]))
  // Deleted while they are in it: the reply still answers what they got.
  vi.setSystemTime(at(2027, 6, 14, 1)); const e = person(), x = flow([mail(1), pause(1), reply(2)]); await addPeople(x.id, { contactIds: [e.id] }); publish(x.id); await run(Date.now() + 10 * 60 * MIN, 5 * MIN)
  saveWorkflow(x.id, { graph: { triggers: [], steps: [mail(7), pause(1), reply(2)] } }); publish(x.id, { people: 'move' }); await runDays(3, 10 * MIN)
  expect(got(e)).toEqual([['Subject 1', 'own'], ['Re: Subject 1', 0]])
  // One that came back was never read. With only emails left that is the end for them.
  vi.setSystemTime(at(2027, 6, 21, 1)); const f = person(), y = flow([mail(1), pause(2), s('add_note_1', { body: 'x' }), reply(2)]); await addPeople(y.id, { contactIds: [f.id] }); publish(y.id); await run(Date.now() + 10 * 60 * MIN, 5 * MIN)
  noteEvent(world.sent.find(s => s.contactId === f.id)!.id, { type: 'bounce', hard: false }); await settled(); await runDays(4, 10 * MIN)
  expect(got(f)).toHaveLength(1); expect(leadOf(y.id, f.id).status).toBe('bounced')
})
it('carries the wording they got on into every reply', async () => {
  const people = Array.from({ length: 12 }, () => person())
  await go([mail(1, { subject: 'A for {{firstName}}', others: [{ id: 'b', subject: 'B', html: '<p>B</p>' }, { id: 'c', subject: 'RE: C', html: '<p>C</p>' }] }), pause(1), reply(2), pause(1, 'days', 2), reply(3)], people)
  for (const c of people) { const [first, ...rest] = world.sent.filter(x => x.contactId === c.id); expect(rest.map(x => x.subject)).toEqual(Array(2).fill(`Re: ${first.subject.replace(/^RE: /, '')}`)) }
  expect(new Set(world.sent.map(x => x.subject.replace(/P\d+/, 'P'))).size).toBe(6)
  const sends = db.select().from(emailSends).all().filter(x => x.stepId === 'send_email_1').map(x => x.variantId)
  expect(['a', 'b', 'c'].map(v => sends.filter(x => x === v).length)).toEqual([4, 4, 4])
})
it('makes a reply that comes first a new email, and asks for its subject', async () => {
  const w = flow([{ ...reply(1), config: { ...reply(1).config, subject: '' } }, pause(1), mail(2)])
  expect(checkWorkflow(w.id).problems).toContainEqual({ stepId: 'send_email_1', message: 'Email 1 has no subject' })
  const c = person(); await go([mail(1, { thread: 'reply', subject: 'Mine' })], [c]); expect(got(c)).toEqual([['Mine', 'own']])
})
it('never answers an email of the pass before', async () => {
  const c = person(), w = await go([s('if_else_1', {}, [b('first', [mail(1)], city('First')), b('none')]), pause(1), reply(2)], [person({ city: 'First' })], { allowReentry: true })
  updateContact(c.id, { city: 'First' }); await addPeople(w.id, { contactIds: [c.id] }); await runDays(6, 10 * MIN)
  expect(got(c)).toHaveLength(2)
  updateContact(c.id, { city: null }); await addPeople(w.id, { contactIds: [c.id] }); await runDays(3, 10 * MIN)
  expect(got(c)).toHaveLength(2)
})
it('shows in the preview what it answers', async () => {
  const w = flow([mail(1, { subject: 'About {{companyName}}' }), pause(1), reply(2)]), ask = (n: number) => previewStep(w.id, { stepId: `send_email_${n}`, wordingId: 'a' })
  expect([ask(1), ask(2)].map(x => [x.subject, x.answers])).toEqual([['About Example Company', null], ['Re: About Example Company', 'About Example Company']])
  // What AI will write is not there yet, and that is not something to fill in.
  const x = flow([s('ai_write_1', { prompt: 'x' }), mail(1, { html: '<p>{{steps.ai_write_1.text}} {{lead.note}}</p>' })]); await addPeople(x.id, { contactIds: [person().id] })
  expect(previewStep(x.id, { stepId: 'send_email_1', wordingId: 'a' })).toMatchObject({ text: expect.stringContaining('[AI text]'), missing: ['lead.note'] })
})
it('answers the email that started it, from the mailbox they wrote to', async () => {
  db.update(mailboxes).set({ paused: false }).run(); box('b'); box('c')
  const graph = { triggers: [{ id: 'customer_replied_1', type: 'customer_replied', config: { channel: 'email' } }], steps: [reply(1), pause(1), reply(2)] }
  const c = person(), w = publish(createWorkflow({ name: 'Answers', settings: { stopOnResponse: false, email: { mailboxes: ['c'] } }, graph }).id)
  expect(checkWorkflow(w.id)).toMatchObject({ problems: [], warnings: [] })
  expect(previewStep(w.id, { stepId: 'send_email_1', wordingId: 'a' }).subject).toBe('Re: [the subject of their email]')
  // An older one of theirs, and then the one that counts.
  for (const [i, subject] of ['Invoice', 'Opening hours'].entries()) await receiveMessage({ channel: 'email', from: c.email!, subject, body: 'Hello?', provider: 'gmail', providerId: `in-${i}`, threadId: `theirs-${i}`, mailboxId: 'b', ...(!i && { createdAt: Date.now() - 48 * 60 * MIN }) })
  await settled(); await runDays(2, 10 * MIN)
  expect(world.sent.map(x => [x.mailbox, x.subject, x.threadId])).toEqual([['b', 'Re: Opening hours', 'theirs-1'], ['b', 'Re: Opening hours', 'theirs-1']])
  // Without a trigger like that, the first email has nothing to answer and needs a subject.
  saveWorkflow(w.id, { graph: { ...graph, triggers: [] } })
  expect(threadOf(getWorkflow(w.id).draft, getWorkflow(w.id).draft.steps[0])).toBe('new')
})
it('keeps thread and mailbox when you are asked first, and shows both in the same thread', async () => {
  db.update(mailboxes).set({ paused: false }).run(); box('b')
  const c = person(), w = publish(createWorkflow({ name: 'Ask', settings: { email: { mailboxes: ['b'] } }, graph: { triggers: [], steps: [mail(1, { approve: true }), pause(1), mail(2, { thread: 'reply', approve: true })] } }).id)
  enrollAs(w, { contactId: c.id }, { type: 'contact_created' }); await settled()
  const yes = async () => { const a = listApprovals('pending')[0]; editApproval(a.id, { subject: a.args.subject }); await approve(a.id); await settled() }
  await yes(); await runDays(2, 10 * MIN); await yes()
  expect(world.sent.map(x => [x.mailbox, x.subject, x.threadId])).toEqual([['b', 'Subject 1', null], ['b', 'Re: Subject 1', `t-${world.sent[0].id}`]])
  expect(db.select().from(emailSends).all().map(x => [x.workflowId, x.stepId, x.paced])).toEqual([[w.id, 'send_email_1', false], [w.id, 'send_email_2', false]])
})
it('says once that opens cannot be known, and leads to where that is put right', () => {
  page.on = false
  try {
    const opened = (id: string) => ({ field: `emails.${id}.opened`, op: 'is_true' as const })
    const w = flow([mail(1), pause(2), mail(2), pause(2, 'days', 2), s('if_else_1', {}, [b('Yes', [], { filters: { match: 'any', conditions: [opened('send_email_1'), opened('send_email_2')] } }), b('No')])], { email: { trackOpens: true, textOnly: 'off' } })
    expect(checkWorkflow(w.id).problems.filter(p => p.need)).toEqual([{ stepId: 'if_else_1', tab: 'settings', at: 'tracking', need: 'opens_clicks', message: 'Tracking opens and clicks needs Cloudflare, and "If / else" asks about that' }])
  } finally { page.on = true }
})
it('does not go on with a gap where your own name belongs', () => {
  const ready = (steps: WorkflowStep[]) => checkWorkflow(createWorkflow({ name: 'Greeting', graph: { triggers: [], steps } }).id).problems
  const steps = [s('send_sms_1', { body: 'Hi, this is {{user.first_name}} from {{location.name | us}}' }), mail(1, { html: '<p>Best, {{user.name}}</p>' })]
  expect(ready(steps).filter(p => p.at === 'business')).toEqual([])
  setAccount({ ownerName: '' })
  expect(ready(steps).filter(p => p.at === 'business')).toEqual([
    { stepId: 'send_sms_1', at: 'business', need: 'your_name', message: 'Your first name is not filled in, so "Send text" would go out with a gap' },
    { stepId: 'send_email_1', at: 'business', need: 'your_name', message: 'Your name is not filled in, so "Email 1" would go out with a gap' },
  ])
})
it('looks a long list over in a few questions to the database, and not in some for every person', async () => {
  const asked = async (n: number) => {
    const w = flow([mail(1, { html: '<p>Hi {{firstName}} at {{company.name}}</p>' })])
    await addPeople(w.id, { rows: Array.from({ length: n }, (_, i) => ({ firstName: 'Ann', email: `ann${i}@shop${w.id.slice(0, 6)}x${i}.example`, companyName: `Shop ${w.id.slice(0, 6)} ${i}` })) } as Parameters<typeof addPeople>[1])
    const count = vi.spyOn((db as unknown as { $client: { prepare: () => unknown } }).$client, 'prepare')
    try { expect(checkWorkflow(w.id).people).toBe(n); return count.mock.calls.length } finally { count.mockRestore() }
  }
  const few = await asked(20), many = await asked(120)
  expect(many - few).toBeLessThan(10)
})
it('goes by the settings, also where an old email step still names a mailbox and what to count', async () => {
  box('b'); const c = person(), old = s('send_email_1', { subject: 'Hi', html: '<p>Hello</p>', mailboxId: 'a', track: 'both' })
  const w = publish(createWorkflow({ name: 'Old', graph: { triggers: [], steps: [old] }, settings: { email: { mailboxes: ['b'], trackOpens: false, trackClicks: false } } }).id)
  enrollAs(w, { contactId: c.id }, { type: 'manual' }); await settled()
  expect(world.sent.map(x => x.mailbox)).toEqual(['b'])
  expect(db.select().from(emailSends).where(eq(emailSends.contactId, c.id)).all().map(x => [x.tracksOpens, x.tracksClicks])).toEqual([[false, false]])
})
it('sends a step from before there was a choice exactly the way it did', async () => {
  const c = person({ firstName: '<b>Eve</b>' }), step = s('send_email_1', { subject: 'For {{contact.first_name}}{{contact.city}}', html: '<p>Hi {{contact.first_name}} {{contact.city}}</p>' })
  const w = publish(createWorkflow({ name: 'Old', graph: { triggers: [], steps: [step] } }).id); enrollAs(w, { contactId: c.id }, { type: 'manual' }); await settled()
  expect(world.sent).toMatchObject([{ subject: 'For <b>Eve</b>', html: '<p>Hi &lt;b&gt;Eve&lt;/b&gt; </p>', body: 'Hi <b>Eve</b>', mailbox: 'main', threadId: null, cc: null, bcc: null }])
  // Nothing says which thread, so Google still looks for one with the same subject. A step with a choice says so.
  const thread = () => db.select({ t: messages.threadId, subject: messages.subject }).from(messages).where(eq(messages.contactId, c.id)).all()
  expect(thread()).toHaveLength(1)
  const seen: (string | null)[] = []; world.fail = m => { seen.push(m.threadId); return null }
  enrollAs(publish(createWorkflow({ name: 'Old 2', graph: { triggers: [], steps: [step] } }).id), { contactId: c.id }, { type: 'manual' }); enrollAs(publish(createWorkflow({ name: 'New', graph: { triggers: [], steps: [mail(1)] } }).id), { contactId: c.id }, { type: 'manual' }); await settled()
  expect(seen.sort()).toEqual(['', null])
})
