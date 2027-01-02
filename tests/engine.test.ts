import dns from 'node:dns'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { TZDate } from '@date-fns/tz'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contact, WorkflowBranch, WorkflowGraph, WorkflowRun, WorkflowSettings, WorkflowStep, WorkflowTrigger } from '../shared/types.ts'
import { byResult, findProblems, STEPS, stepDef, TRIGGERS } from '../shared/workflows.ts'
import { WORKFLOW_TEMPLATES } from '../shared/workflow-templates.ts'
import { approve, deny, editApproval, listApprovals } from '../server/ai/approvals.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { resumeForApproval } from '../server/ai/loop.ts'
import { ClaudeProblem, type ModelRequest } from '../server/ai/models.ts'
import { app } from '../server/app.ts'
import { agents, aiRuns, approvals, db, emailSends, messages, notifications, workflowRuns, workflows, withDeleted } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onEvent, runAs } from '../server/lib/bus.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { removeSetting, setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import { google, WAITING } from '../server/providers/google.ts'
import { testProvider } from '../server/providers/test.ts'
import { logCall } from '../server/providers/twilio-calls.ts'
import { addResult, listResults, releaseResults, saveResults, setResult } from '../server/services/call-results.ts'
import { bookAppointment, createCalendar, deleteAppointment, findAppointment, updateAppointment } from '../server/services/calendars.ts'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import { createCompany } from '../server/services/companies.ts'
import { noteAiCallConsent } from '../server/services/consent.ts'
import { importContacts } from '../server/services/contact-bulk.ts'
import { eraseContacts, allContacts, createContact, findContact, getContact, setDnd, updateContact } from '../server/services/contacts.ts'
import { ensureConversation, getConversation, listConversations, listMessages } from '../server/services/conversations.ts'
import { noteEvent, type EmailOrigin } from '../server/services/email-log.ts'
import { createField, createValue, listValues } from '../server/services/fields.ts'
import { saveFile } from '../server/services/files.ts'
import { makeForm, takeForm } from '../server/services/forms.ts'
import { saveSmartList } from '../server/services/lists.ts'
import { practiceReply, receiveMessage, saveCall, sendMessage, setDeliveryStatus } from '../server/services/messages.ts'
import { createOpportunity, createPipeline, getOpportunity, listOpportunities, listPipelines, savePipeline, updateOpportunity } from '../server/services/opportunities.ts'
import { addTag, deleteTag, removeTag, resolveTag } from '../server/services/tags.ts'
import { createNote, createTask, listNotes, listTasks, updateTask } from '../server/services/tasks.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { checkClock } from '../server/workflows/clock.ts'
import { recoverRuns, retry, tick, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { enroll, removeFromWorkflow } from './enroll.ts'
import { listPeople } from '../server/workflows/people.ts'
import { getRun, getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, deleteWorkflow, listSummaries, publish, saveWorkflow, counts, testWorkflow, unpublish } from '../server/workflows/store.ts'
import { nextOpening, shift } from '../server/workflows/time.ts'
import { deleteContacts, bringBack, eraseDeleted, listDeleted } from '../server/services/trash.ts'

const net = vi.hoisted(() => ({ allowLocal: false }))
vi.mock('../server/workflows/address.ts', async original => { const real = await original<{ isPublicAddress: (ip: string) => boolean }>(); return { isPublicAddress: (ip: string) => (net.allowLocal && ip === '127.0.0.1') || real.isPublicAddress(ip) } })
vi.mock('node:timers/promises', async original => ({ ...await original<object>(), setTimeout: async () => {} }))

// ---- Helpers ----

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, ZONE = 'America/New_York'
/** A time on the wall in New York. */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new TZDate(y, m - 1, d, h, min, 0, ZONE).getTime()
/** A Wednesday morning, away from any clock change. */
const START = at(2026, 6, 10, 10)
let n = 0
const phone = () => `+1415556${String(1000 + ++n)}`
const person = (extra: Parameters<typeof createContact>[0] = {}) => { const p = phone(); return createContact({ firstName: 'Maya', lastName: `Test${n}`, phone: p, email: `maya${n}@example.com`, ...extra }) }
const t = (type: string, config: Record<string, any> = {}, filters?: WorkflowTrigger['filters']): WorkflowTrigger => ({ id: `t_${type}`, type, config, filters })
const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[], more: Partial<WorkflowStep> = {}): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }), ...more })
const b = (id: string, steps: WorkflowStep[] = [], more: Partial<WorkflowBranch> = {}): WorkflowBranch => ({ id, name: id, steps, ...more })
const sms = (body: string, i = 1, config = {}) => s(`send_sms_${i}`, { body, ...config })
const days = (amount: number) => ({ amount, unit: 'days' }), hours = (amount: number) => ({ amount, unit: 'hours' })
const pause = (amount: number, unit = 'days', i = 1) => s(`wait_${i}`, { mode: 'duration', duration: { amount, unit } })
const tested = { steps: new Set<string>(), triggers: new Set<string>() }
function make(steps: WorkflowStep[], triggers: WorkflowTrigger[] = [t('manual')], settings: Partial<WorkflowSettings> = {}, name = `Flow ${++n}`) {
  const w = createWorkflow({ name, graph: { triggers, steps }, settings: { allowReentry: true, stopOnResponse: false, window: null, ...settings } })
  return publish(w.id)
}
const add = (w: { id: string }, c: { id: string } | null, more = {}) => enroll(w.id, { contactId: c?.id, ...more })
const settled = workflowsSettled
const run = (r: { id: string } | null) => getRun(r!.id)!
const runsOf = (w: { id: string }) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all()
const lines = (r: { id: string } | null) => logsOf(r!.id).map(l => l.detail)
const texts = (c: { id: string }) => listMessages({ contactId: c.id }).filter(m => m.direction === 'out' && m.channel === 'sms').map(m => m.body)
const reply = (c: Contact | { phone: string | null }, body = 'Yes please') => receiveMessage({ channel: 'sms', from: c.phone!, body, provider: 'practice', providerId: crypto.randomUUID() })
const alerts = () => db.select().from(notifications).all().map(x => x.title)
async function go(steps: WorkflowStep[], c: { id: string } | null, ids = {}) {
  for (const x of steps) tested.steps.add(x.type)
  const r = add(make(steps), c, ids)
  await settled()
  return run(r)
}
async function later(ms: number) { vi.setSystemTime(Date.now() + ms); tick(); await settled() }
async function goTo(ms: number) { vi.setSystemTime(ms); tick(); await settled() }
const pipeline = () => listPipelines()[0]
const req = async (method: string, path: string, body?: unknown) => { const r = await app.request(`http://localhost:4747/api/workflows${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: r.status, body: await r.json() as any } }

let calendarId = ''
beforeAll(() => { seed(); setAccount({ ownerName: 'Robin Reed' }); createPipeline({ name: 'Other' }); onEvent(onCrmEvent); onEvent(e => (e.type === 'approval.decided' ? resumeForApproval(e.data.approvalId) : undefined)) })
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE })
  for (const table of [workflows, notifications, approvals, emailSends]) db.delete(table).run()
  eraseContacts(withDeleted(allContacts).map(c => c.id))
  for (const key of ['workflow_alerts', 'workflow_clock']) setSetting(key, null)
  setSetting('practice_mode', true)
  saveAiSettings({ mode: 'signin', paused: false, problem: null })
  useFakeModel(async () => ({ text: 'Hello from AI' }))
  net.allowLocal = false
  calendarId ||= createCalendar({ name: 'Calls', durationMin: 30, intervalMin: 30, minNoticeMin: 0 }).id
  tick(); checkClock()
  await settled()
})
afterEach(async () => { vi.restoreAllMocks(); await settled(); vi.useRealTimers() })

// ---- Steps ----

describe('message steps', () => {
  it('sends a text with merge tags filled in and logs it', async () => {
    const c = person(), r = await go([sms('Hi {{contact.first_name}}, from {{user.first_name}}{{contact.city | !}}')], c)
    expect(texts(c)).toEqual(['Hi Maya, from Robin!'])
    expect(r).toMatchObject({ status: 'completed', stepId: null })
    expect(lines(r)[0]).toMatch(/^Sent text: Hi Maya, from Robin!/)
    expect(listMessages({ contactId: c.id })[0]).toMatchObject({ source: 'workflow', runId: r.id })
  })
  it('sends an email and keeps outside text from becoming markup', async () => {
    const c = person({ firstName: '<b>Eve</b>' }), r = await go([s('send_email_1', { subject: 'For {{contact.first_name}}', html: '<p>Hi {{contact.first_name}}</p>' })], c)
    expect(listMessages({ contactId: c.id })[0]).toMatchObject({ channel: 'email', subject: 'For <b>Eve</b>', html: '<p>Hi &lt;b&gt;Eve&lt;/b&gt;</p>', status: 'sent' })
    expect(lines(r)[0]).toMatch(/^Sent email: /)
  })
  it('skips with the reason when they opted out or have no address, and goes on', async () => {
    const c = person({ dnd: { sms: true }, email: undefined })
    const r = await go([sms('Hi'), s('send_email_1', { subject: 'a', html: '<p>b</p>' }), s('add_note_1', { body: 'after' })], c)
    expect(logsOf(r.id).map(l => [l.status, l.detail])).toEqual([['skipped', 'Skipped: Maya asked not to get texts'], ['skipped', 'Skipped: Maya has no email address'], ['done', 'Added note: after']])
    expect(texts(c)).toEqual([])
  })
  it('fails with the provider\'s reason, tells the owner, and can be tried again from there', async () => {
    const c = person(), r = await go([s('add_note_1', { body: 'once' }), sms('Hi [fail]')], c)
    expect(r).toMatchObject({ status: 'failed', stepId: 'send_sms_1', reason: 'Practice failure' })
    expect(alerts().some(a => /stopped for Maya/.test(a))).toBe(true)
    vi.spyOn(testProvider, 'send').mockResolvedValue({ providerId: crypto.randomUUID() })
    await retry(r.id)
    expect(run(r)).toMatchObject({ status: 'completed', reason: null })
    expect(listNotes({ contactId: c.id })).toHaveLength(1)
  })
  it('never sends a message with a hole where an earlier result should be', async () => {
    const c = person(), r = await go([sms('{{steps.ai_write_9.text}}')], c)
    expect(r.status).toBe('failed')
    expect(texts(c)).toEqual([])
  })
  it('says which workflow wrote a draft, and counts it as your answer once you said yes', async () => {
    const c = person(), waits = () => listConversations({ view: 'needs_reply' }).some(x => x.contactId === c.id)
    const w = make([sms('Yes we can', 1, { approve: true })], [t('customer_replied')], {}, 'Answers')
    reply(c, 'Can you?'); await settled()
    const asked = listApprovals('pending').find(a => a.contactId === c.id)!, r = runsOf(w)[0]
    expect(asked).toMatchObject({ workflow: { id: w.id, name: 'Answers', runId: r.id }, sentSince: null })
    expect(waits()).toBe(true)
    await approve(asked.id); await settled()
    expect(db.select().from(messages).where(eq(messages.id, asked.id)).get()).toMatchObject({ source: 'workflow', runId: r.id, body: 'Yes we can' })
    expect(waits()).toBe(false)
    expect(ensureConversation(c.id).unread).toBe(0)
    expect(listApprovals().find(a => a.id === asked.id)!.workflow?.name).toBe('Answers')
    unpublish(w.id, true)
  })
  it('still says they are waiting after an automatic text, until you answer', async () => {
    const c = person(), w = make([sms('We are closed now')], [t('customer_replied')]), now = () => getConversation(ensureConversation(c.id).id)
    reply(c, 'Can you?'); await settled()
    expect(now()).toMatchObject({ lastDirection: 'out', waiting: true })
    vi.setSystemTime(Date.now() + 1000); await sendMessage({ contactId: c.id, channel: 'sms', body: 'Yes we can' })
    expect(now().waiting).toBe(false)
    unpublish(w.id, true)
  })
  it('warns when somebody else has answered them since', async () => {
    const c = person(), w = make([pause(1, 'minutes'), sms('Draft', 1, { approve: true })], [t('customer_replied')])
    reply(c, 'Can you?'); await settled()
    vi.setSystemTime(Date.now() + 1000); await sendMessage({ contactId: c.id, channel: 'sms', body: 'I already said yes' })
    await later(MIN)
    expect(listApprovals('pending').find(a => a.contactId === c.id)!.sentSince).toBe('I already said yes')
    unpublish(w.id, true)
  })
  it('asks first when told to, and waits for the answer', async () => {
    const c = person(), steps = [sms('May I?', 1, { approve: true }), s('add_note_1', { body: 'after' })]
    const yes = await go(steps, c)
    expect(yes).toMatchObject({ status: 'waiting', stepId: 'send_sms_1' })
    expect(texts(c)).toEqual([])
    await approve(listApprovals('pending')[0].id); await settled()
    expect(texts(c)).toEqual(['May I?'])
    expect(run(yes).status).toBe('completed')
    const no = await go(steps, c)
    deny(listApprovals('pending')[0].id); await settled()
    expect(lines(no)).toEqual([expect.stringMatching(/^Waiting for your yes/), 'Skipped: you said no to this text', 'Added note: after'])
    expect(texts(c)).toHaveLength(1)
  })
  it('takes back the question when the run is stopped', async () => {
    const c = person(), w = make([sms('May I?', 1, { approve: true })])
    add(w, c); await settled()
    expect(removeFromWorkflow(w.id, c.id, 'Enough')).toBe(1)
    expect(listApprovals('pending')).toEqual([])
  })
  it('treats an email that waits for Google as done, so trying again cannot send it twice', async () => {
    const mail = (config = {}) => s('send_email_1', { subject: 'Your quote', html: '<p>Here it is</p>', ...config }), after = s('add_note_1', { body: 'after' })
    vi.spyOn(testProvider, 'send').mockRejectedValue(new Error(WAITING.offline))
    const c = person(), r = await go([mail(), after], c)
    expect(run(r)).toMatchObject({ status: 'completed', reason: null })
    expect(lines(r)).toEqual([expect.stringMatching(/^Waiting for the connection to Google, then this email goes out by itself: Your quote/), 'Added note: after'])
    const d = person(), asked = await go([mail({ approve: true }), after], d)
    await approve(listApprovals('pending')[0].id); await settled()
    expect(run(asked).status).toBe('completed')
    expect(lines(asked).at(-2)).toBe('Waiting for the connection to Google, then this email goes out by itself: Your quote')
    expect(alerts().filter(a => /stopped/.test(a))).toEqual([])
  })
  it('notifies, comments and updates the conversation', async () => {
    const c = person(), r = await go([s('notify_me_1', { title: 'Look at {{contact.first_name}}', body: 'x' }), s('add_comment_1', { body: 'Private {{contact.first_name}}' }), s('update_conversation_1', { action: 'star' }), s('update_conversation_2', { action: 'close' })], c)
    expect(r.status).toBe('completed')
    expect(alerts()).toContain('Look at Maya')
    expect(listMessages({ contactId: c.id })[0]).toMatchObject({ channel: 'comment', body: 'Private Maya' })
    expect(ensureConversation(c.id)).toMatchObject({ starred: true, status: 'closed' })
  })
  it('stops texting one person past ten automated messages in an hour', async () => {
    const c = person(), r = await go(Array.from({ length: 12 }, (_, i) => sms(`No ${i + 1}`, i + 1)), c)
    expect(texts(c)).toHaveLength(10)
    expect(r).toMatchObject({ status: 'failed', stepId: 'send_sms_11' })
    expect(r.reason).toMatch(/already got 10 automated messages/)
    expect(alerts().some(a => /stopped for Maya/.test(a))).toBe(true)
  })
})

describe('contact, deal and appointment steps', () => {
  it('adds and removes tags', async () => {
    const c = person(), a = resolveTag('hot'), z = resolveTag('cold lead')
    addTag(c.id, z.id)
    const r = await go([s('add_tag_1', { tagIds: [a.id] }), s('remove_tag_1', { tagIds: [z.id] })], c)
    expect(getContact(c.id).tags.map(x => x.name)).toEqual(['hot'])
    expect(lines(r)).toEqual(['Added "hot"', 'Removed "cold lead"'])
  })
  it('updates contact, company and deal fields, clears on purpose, and leaves a field alone when a tag is blank', async () => {
    const company = createCompany({ name: `Acme ${++n}` }), c = person({ companyId: company.id, city: 'Oakland', state: 'CA' })
    const o = createOpportunity({ contactId: c.id, pipelineId: pipeline().id, stageId: pipeline().stages[0].id, name: 'Deal' })
    const r = await go([s('update_fields_1', { values: [{ field: 'contact.city', value: '' }, { field: 'contact.state', value: '{{contact.website}}' }, { field: 'contact.job_title', value: 'Boss of {{company.name}}' }, { field: 'company.city', value: 'Reno' }, { field: 'opportunity.value', value: '1,250.50' }] })], c, { opportunityId: o.id })
    expect(r.status).toBe('completed')
    expect(getContact(c.id)).toMatchObject({ city: null, state: 'CA', jobTitle: `Boss of ${company.name}` })
    expect(getOpportunity(o.id).valueCents).toBe(125_050)
  })
  it('finds or adds a contact and can carry on with them', async () => {
    const c = person(), other = person(), p = phone()
    await go([s('create_contact_1', { email: other.email, switch: true }), s('add_note_1', { body: 'on the other one' })], c)
    expect(listNotes({ contactId: other.id })).toHaveLength(1)
    const r = await go([s('create_contact_1', { phone: p, name: 'New Person' }), s('add_note_1', { body: 'Added {{steps.create_contact_1.name}}' })], c)
    expect(lines(r)).toEqual(['Added New Person', 'Added note: Added New Person'])
    expect(listNotes({ contactId: c.id })).toHaveLength(1)
  })
  it('adds a note and a task, and sets do not disturb', async () => {
    const c = person(), r = await go([s('add_note_1', { body: 'Note for {{contact.first_name}}' }), s('create_task_1', { title: 'Call {{contact.first_name}}', type: 'call', priority: 'high', due: days(2) }), s('set_dnd_1', { channel: 'sms', on: true })], c)
    expect(r.status).toBe('completed')
    expect(listNotes({ contactId: c.id })[0].body).toBe('Note for Maya')
    // A call is due on that day, without a time.
    expect(listTasks({ contactId: c.id })[0]).toMatchObject({ title: 'Call Maya', type: 'call', priority: 'high', dueAt: new Date(START + 2 * DAY).setHours(23, 59, 0, 0)})
    expect(lines(r)).toContainEqual(expect.stringMatching(/^Added the task "Call Maya", due Fri$/))
    expect(getContact(c.id).dnd.sms).toBe(true)
  })
  it('says so when texts stay off because everything is off', async () => {
    const c = person({ dnd: { all: true } }), r = await go([s('set_dnd_1', { channel: 'sms', on: false })], c)
    expect(logsOf(r.id)[0]).toMatchObject({ status: 'skipped', detail: expect.stringMatching(/everything is turned off for Maya, so texts stay off/) })
    await go([s('set_dnd_1', { channel: 'all', on: false }), sms('Welcome back')], c)
    expect(texts(c)).toEqual(['Welcome back'])
  })
  it('deletes the contact and still shows what happened', async () => {
    const c = person()
    // Nothing to be seen of it as long as they are deleted.
    expect([await go([s('delete_contact_1'), s('add_note_1', { body: 'never' })], c), findContact(c.id)]).toEqual([undefined, null])
    const r = withDeleted(() => db.select().from(workflowRuns).where(eq(workflowRuns.contactId, c.id)).get()!)
    expect(listDeleted({ search: c.email! }).rows).toMatchObject([{ id: c.id, actor: 'workflow', byName: getWorkflow(r.workflowId).name }])
    // Brought back, it is over for them. Deleted for good, what the automation did is still there to read.
    bringBack([c.id])
    expect(run(r)).toMatchObject({ status: 'completed', reason: 'The contact was deleted', contactId: c.id })
    deleteContacts([c.id]); await eraseDeleted([c.id])
    expect(run(r)).toMatchObject({ status: 'completed', reason: 'The contact was deleted', contactId: null })
    expect(lines(r)).toEqual([expect.stringMatching(/^Deleted Maya/)])
  })
  it('adds a deal once, moves it and closes it', async () => {
    const c = person(), p = pipeline(), [first, second] = p.stages
    const r = await go([
      s('create_opportunity_1', { pipelineId: p.id, stageId: first.id, name: '{{contact.first_name}} deal', value: '500' }), s('create_opportunity_2', { pipelineId: p.id, stageId: first.id }),
      s('move_opportunity_1', { pipelineId: p.id, stageId: second.id }), s('opportunity_status_1', { status: 'lost', lostReason: 'Too {{contact.first_name}}' }),
    ], c)
    expect(r.status).toBe('completed')
    const all = listOpportunities({ contactId: c.id })
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ name: 'Maya deal', valueCents: 50_000, stageId: second.id, status: 'lost', lostReason: 'Too Maya' })
  })
  it('books the next open time and sets its status', async () => {
    const c = person(), r = await go([s('book_appointment_1', { calendarId, after: days(1) }), s('appointment_status_set_1', { status: 'confirmed' }), sms('See you {{steps.book_appointment_1.time}}')], c)
    expect(r.status).toBe('completed')
    expect(findAppointment(r.appointmentId)).toMatchObject({ startAt: START + DAY, status: 'confirmed' })
    expect(texts(c)).toEqual(['See you Thursday, June 11 at 10:00 AM'])
  })
})

describe('flow steps', () => {
  const none = b('none')
  it('takes the first branch that fits and carries on below it, however deep', async () => {
    const c = person({ city: 'Reno' }), where = (value: string) => ({ filters: { match: 'all' as const, conditions: [{ field: 'contact.city', op: 'is' as const, value }] } })
    const r = await go([
      s('if_else_1', {}, [b('no', [s('add_note_1', { body: 'wrong' })], where('Paris')), b('yes', [s('if_else_2', {}, [b('in', [s('add_note_2', { body: 'inner' })], where('Reno')), none]), s('add_note_3', { body: 'outer' })], where('Reno')), none]),
      s('add_note_4', { body: 'below' }),
    ], c)
    expect(r.status).toBe('completed')
    expect(lines(r)).toEqual(['Took "yes"', 'Took "in"', 'Added note: inner', 'Added note: outer', 'Added note: below'])
  })
  it('splits by percent', async () => {
    const c = person(), split = () => go([s('split_1', {}, [b('A', [], { percent: 30 }), b('B', [], { percent: 70 })])], c)
    vi.spyOn(Math, 'random').mockReturnValue(0.29)
    expect(lines(await split())).toEqual(['Took "A"'])
    vi.spyOn(Math, 'random').mockReturnValue(0.31)
    expect(lines(await split())).toEqual(['Took "B"'])
  })
  it('ends early, and skips steps that are turned off', async () => {
    const c = person(), r = await go([s('add_note_1', { body: 'x' }, undefined, { disabled: true }), s('end_1'), s('add_note_2', { body: 'y' })], c)
    expect(r).toMatchObject({ status: 'completed', reason: 'Reached an end step' })
    expect(lines(r)).toEqual(['Skipped: this step is turned off', 'Ended here'])
  })
  it('jumps, and stops a loop that never waits', async () => {
    const c = person()
    expect(lines(await go([s('go_to_1', { stepId: 'add_note_2' }), s('add_note_1', { body: 'skipped' }), s('add_note_2', { body: 'landed' })], c))).toEqual(['Went to "Add note"', 'Added note: landed'])
    const loop = await go([s('add_tag_1', { tagIds: [resolveTag('hot').id] }), s('go_to_1', { stepId: 'add_tag_1' })], c)
    expect(loop.status).toBe('failed')
    expect(loop.reason).toMatch(/200 steps in a row/)
  })
  it('lets a loop with a wait in it go round', async () => {
    const c = person(), r = await go([sms('Again'), pause(1), s('go_to_1', { stepId: 'send_sms_1' })], c)
    await later(DAY); await later(DAY)
    expect(texts(c)).toHaveLength(3)
    expect(run(r).status).toBe('waiting')
  })
  it('lets people through in batches', async () => {
    const people = Array.from({ length: 5 }, () => person()), w = make([s('drip_1', { batch: 2, every: hours(1) }), sms('Your turn')])
    tested.steps.add('drip')
    for (const c of people) add(w, c)
    const got = () => people.filter(c => texts(c).length).length
    await settled(); expect(got()).toBe(2)
    await later(HOUR); expect(got()).toBe(4)
    await later(HOUR); expect(got()).toBe(5)
  })
  it('starts and stops other workflows', async () => {
    const c = person(), other = make([pause(5)]), third = make([pause(5)])
    add(third, c)
    const r = await go([s('add_to_workflow_1', { workflowId: other.id }), s('add_to_workflow_2', { workflowId: other.id }), s('remove_from_workflow_1', { scope: 'one', workflowId: other.id }), s('remove_from_workflow_2', { scope: 'others' })], c)
    expect(lines(r)).toEqual([`Added to "${other.name}"`, `Skipped: not added to "${other.name}". They are already in it`, `Stopped "${other.name}"`, 'Stopped all other automations'])
    expect(runsOf(other)[0]).toMatchObject({ status: 'removed', reason: expect.stringMatching(/^Stopped by/), depth: 2 })
    expect(runsOf(third)[0].status).toBe('removed')
  })
})

describe('waits', () => {
  it('waits for a set time and says until when', async () => {
    const c = person(), r = await go([pause(6), sms('Later')], c)
    expect(lines(r)).toEqual(['Waiting until Tue, Jun 16, 10:00 AM'])
    await later(6 * DAY - 1); expect(texts(c)).toEqual([])
    await later(1); expect(texts(c)).toEqual(['Later'])
    expect(lines(r)).toEqual(['Waiting until Tue, Jun 16, 10:00 AM', 'Waited 6 days', expect.stringMatching(/^Sent text/)])
  })
  it('keeps the time of day across both clock changes', async () => {
    for (const [from, to] of [[at(2026, 3, 7, 9), at(2026, 3, 8, 9)], [at(2026, 10, 31, 9), at(2026, 11, 1, 9)]]) {
      vi.setSystemTime(from); tick()
      expect(to - from).not.toBe(DAY)
      expect((await go([pause(1)], person())).resumeAt).toBe(to)
      expect((await go([s('wait_1', { mode: 'time', time: '09:00' })], person())).resumeAt).toBe(to)
      // Hours are exact.
      expect((await go([pause(24, 'hours')], person())).resumeAt).toBe(from + DAY)
    }
  })
  it('waits for a time of day on chosen days', async () => {
    const r = await go([s('wait_1', { mode: 'time', time: '08:30', days: ['mon'] })], person())
    expect(r.resumeAt).toBe(at(2026, 6, 15, 8, 30))
  })
  it('waits around a date on the record and follows it when it changes', async () => {
    const c = person({ dateOfBirth: '1990-06-20' }), r = await go([s('wait_1', { mode: 'date', field: 'contact.date_of_birth', direction: 'before', offset: days(2) }), sms('Soon')], c)
    expect(r.resumeAt).toBe(at(2026, 6, 18, 9))
    updateContact(c.id, { dateOfBirth: '1990-06-25' }); await settled()
    expect(run(r)).toMatchObject({ status: 'waiting', resumeAt: at(2026, 6, 23, 9) })
    await goTo(at(2026, 6, 23, 9)); expect(texts(c)).toEqual(['Soon'])
  })
  it('handles a time that already passed the way it is set', async () => {
    const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 3 * HOUR })
    const steps = (ifPassed: string) => [s('wait_1', { mode: 'appointment', direction: 'before', offset: days(1), ifPassed }), sms('Tomorrow'), s('wait_2', { mode: 'appointment', direction: 'before', offset: hours(1) }), sms('In an hour', 2)]
    const skip = await go(steps('skip'), c, { appointmentId: a.id })
    expect(lines(skip).slice(0, 3)).toEqual([expect.stringMatching(/already passed, so messages are skipped/), 'Skipped: the time it was meant for has passed', expect.stringMatching(/^Waiting until Wed 12:00 PM/)])
    await later(2 * HOUR); expect(texts(c)).toEqual(['In an hour'])
    vi.setSystemTime(START)
    expect(await go(steps('end'), c, { appointmentId: a.id })).toMatchObject({ status: 'completed', stepId: null })
    const on = await go(steps('continue'), person(), { appointmentId: a.id })
    expect(on).toMatchObject({ status: 'waiting', stepId: 'wait_2' })
  })
  it('does not send a reminder for something that began while the Mac was asleep', async () => {
    const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: START + DAY })
    const r = await go([s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1) }), sms('See you soon')], c, { appointmentId: a.id })
    await later(2 * DAY)
    expect(texts(c)).toEqual([])
    expect(run(r).status).toBe('completed')
  })
  it('ends instead of reminding when the appointment is deleted or the date is cleared', async () => {
    const before = (mode: object) => s('wait_1', { direction: 'before', offset: days(1), ifPassed: 'continue', ...mode })
    const c = person(), booked = await go([s('book_appointment_1', { calendarId, after: days(5) }), before({ mode: 'appointment' }), sms('We meet tomorrow at {{appointment.only_start_time}}')], c)
    deleteAppointment(booked.appointmentId!); await settled()
    expect(run(booked)).toMatchObject({ status: 'completed', reason: 'The appointment was deleted' })
    updateContact(c.id, { dateOfBirth: '1990-06-20' })
    const birthday = await go([before({ mode: 'date', field: 'contact.date_of_birth' }), sms('Soon')], c)
    updateContact(c.id, { dateOfBirth: '' }); await settled()
    expect(run(birthday)).toMatchObject({ status: 'completed', reason: expect.stringMatching(/was cleared$/) })
    expect(texts(c)).toEqual([])
    // One that never had a date still does what it is set to do.
    expect(lines(await go([before({ mode: 'appointment' })], c))).toEqual(['There is no appointment in this automation, so it carried on'])
  })
  it('does not remind of an appointment that went away while it stood at another step', async () => {
    const book = s('book_appointment_1', { calendarId, after: days(5) }), wait = (offset: object) => s('wait_1', { mode: 'appointment', direction: 'before', offset, ifPassed: 'continue' }), remind = sms('We meet at {{appointment.only_start_time}}')
    const c = person(), early = await go([book, pause(1, 'days', 2), wait(days(1)), remind], c)
    deleteAppointment(early.appointmentId!); await settled(); await later(DAY)
    expect(run(early)).toMatchObject({ status: 'completed', reason: 'The appointment was deleted' })
    // The reminder is due at night and stands waiting for the sending hours.
    const w = make([book, wait(hours(12)), remind, sms('Unrelated', 2)], undefined, { window: { start: '09:00', end: '18:00', days: [] } })
    const [deleted, cancelled, kept] = [person(), person(), person()], runs = [deleted, cancelled, kept].map(p => add(w, p)); await settled()
    const ids = runs.map(r => run(r).appointmentId!), start = Math.max(...ids.map(id => findAppointment(id)!.startAt))
    await goTo(start - 12 * HOUR); expect(runs.map(r => run(r).stepId)).toEqual(['send_sms_1', 'send_sms_1', 'send_sms_1'])
    deleteAppointment(ids[0]); updateAppointment(ids[1], { status: 'cancelled' }); await settled(); await goTo(start - HOUR)
    expect([c, deleted, cancelled].map(texts)).toEqual([[], ['Unrelated'], ['Unrelated']])
    expect(texts(kept)).toEqual([expect.stringMatching(/^We meet at \d/), 'Unrelated'])
  })
  it('counts a deal date without a time from 9:00 AM, not from midnight', async () => {
    const field = createField({ object: 'opportunity', name: `Visit day ${++n}`, type: 'date' } as any), c = person()
    const o = createOpportunity({ contactId: c.id, name: 'D', expectedCloseAt: at(2026, 6, 20), custom: { [field.key]: at(2026, 6, 22) } })
    const wait = (path: string) => go([s('wait_1', { mode: 'date', field: path, direction: 'before', offset: days(1) })], person(), { opportunityId: o.id })
    expect((await wait('opportunity.expected_close_at')).resumeAt).toBe(at(2026, 6, 19, 9))
    expect((await wait(`opportunity.${field.key}`)).resumeAt).toBe(at(2026, 6, 21, 9))
    // Picked on a Mac that is in another time zone than the business.
    updateOpportunity(o.id, { expectedCloseAt: new Date(2026, 5, 20).getTime() })
    expect((await wait('opportunity.expected_close_at')).resumeAt).toBe(at(2026, 6, 19, 9))
    updateOpportunity(o.id, { expectedCloseAt: at(2026, 6, 20, 15) })
    expect((await wait('opportunity.expected_close_at')).resumeAt).toBe(at(2026, 6, 19, 15))
  })
  it('waits for a reply on the right channel, or gives up', async () => {
    const steps = [sms('Interested?'), s('wait_reply_1', { channel: 'sms', timeout: days(2) }, [b('replied', [s('add_note_1', { body: 'Said {{steps.wait_reply_1.body}} / {{message.body}}' })]), b('timeout', [s('add_note_2', { body: 'Silence' })])])]
    const c = person(), r = await go(steps, c)
    receiveMessage({ channel: 'email', from: c.email!, body: 'wrong channel', provider: 'x', providerId: crypto.randomUUID() }); await settled()
    expect(run(r).status).toBe('waiting')
    vi.setSystemTime(Date.now() + 1000); reply(c, 'Sure'); await settled()
    expect(listNotes({ contactId: c.id }).map(x => x.body)).toEqual(['Said Sure / Sure'])
    const quiet = person(); await go(steps, quiet); await later(2 * DAY)
    expect(listNotes({ contactId: quiet.id }).map(x => x.body)).toEqual(['Silence'])
  })
  it('waits for a condition, or gives up', async () => {
    const steps = [s('wait_until_1', { filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'Reno' }] }, timeout: days(3) }, [b('met', [s('add_note_1', { body: 'met' })]), b('timeout', [s('add_note_2', { body: 'late' })])])]
    const c = person(), r = await go(steps, c)
    updateContact(c.id, { state: 'NV' }); await settled(); expect(run(r).status).toBe('waiting')
    updateContact(c.id, { city: 'Reno' }); await settled(); expect(listNotes({ contactId: c.id })[0].body).toBe('met')
    const d = person(); await go(steps, d); await later(3 * DAY)
    expect(listNotes({ contactId: d.id })[0].body).toBe('late')
  })
  it('catches up in order after a long sleep', async () => {
    const c = person(), order: string[] = []
    vi.spyOn(testProvider, 'send').mockImplementation(async m => { order.push(m.body); return { providerId: crypto.randomUUID() } })
    add(make([pause(3), sms('third')]), c); add(make([pause(1), sms('first')]), c); add(make([pause(2), sms('second')]), c)
    await settled(); await later(9 * DAY)
    expect(order).toEqual(['first', 'second', 'third'])
  })
})

describe('data steps', () => {
  const value = async (config: Record<string, any>, c = person({ city: 'san francisco' })) => { const r = await go([s('set_value_1', config)], c); return r.status === 'failed' ? r.reason : logsOf(r.id)[0].output }
  it('formats and calculates', async () => {
    const is = (v: unknown) => ({ value: v })
    expect(await value({ operation: 'titlecase', input: '{{contact.city}}' })).toEqual(is('San Francisco'))
    expect(await value({ operation: 'uppercase', input: 'ab' })).toEqual(is('AB'))
    expect(await value({ operation: 'lowercase', input: 'AB' })).toEqual(is('ab'))
    expect(await value({ operation: 'first_word', input: 'Ada Lovelace' })).toEqual(is('Ada'))
    expect(await value({ operation: 'replace', input: 'a-b-c', second: '-', third: '$&' })).toEqual(is('a$&b$&c'))
    expect(await value({ operation: 'add', input: '0.1', second: '0.2' })).toEqual(is(0.3))
    expect(await value({ operation: 'subtract', input: '$1,000', second: '1' })).toEqual(is(999))
    expect(await value({ operation: 'multiply', input: '3', second: '4' })).toEqual(is(12))
    expect(await value({ operation: 'divide', input: '3', second: '0' })).toMatch(/divide by zero/)
    expect(await value({ operation: 'round', input: '2.6' })).toEqual(is(3))
    expect(await value({ operation: 'currency', input: '1234.5' })).toEqual(is('$1,234.50'))
    expect(await value({ operation: 'date', input: '2026-07-04', format: 'MMM d' })).toEqual(is('Jul 4'))
    expect(await value({ operation: 'add_days', input: '2026-03-07', second: '1', format: 'yyyy-MM-dd' })).toEqual(is('2026-03-08'))
    expect(await value({ operation: 'text', input: '{{contact.first_name}}!' })).toEqual(is('Maya!'))
  })
  it('covers every operation the catalog offers', async () => {
    for (const { value: operation } of stepDef('set_value')!.config[0].options!) expect(await value({ operation, input: operation === 'date' || operation === 'add_days' ? '2026-01-01' : '4155550123', second: '1' }), operation).toHaveProperty('value')
  })
  it('updates a custom value', async () => {
    const v = createValue({ name: `Offer ${++n}`, value: 'old' })
    const r = await go([s('update_custom_value_1', { key: v.key, value: 'New for {{contact.first_name}}' }), s('add_note_1', { body: `{{custom_values.${v.key}}}` })], person())
    expect(listValues().find(x => x.id === v.id)!.value).toBe('New for Maya')
    expect(lines(r)[1]).toBe('Added note: New for Maya')
  })
})

describe('webhook step', () => {
  const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = []
  let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void, server: http.Server, base = ''
  beforeAll(async () => {
    server = http.createServer((q, res) => { let body = ''; q.on('data', d => { body += d }); q.on('end', () => { seen.push({ method: q.method!, url: q.url!, headers: q.headers, body }); answer(q, res) }) })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => { server.closeAllConnections(); server.close() })
  beforeEach(() => { seen.length = 0; net.allowLocal = true; answer = (_, res) => { res.setHeader('content-type', 'application/json'); res.end('{"score": 42}') } })

  it('sends the data and lets later steps use the reply', async () => {
    const c = person({ city: 'A&B?c=d' }), r = await go([s('webhook_1', { method: 'POST', url: `${base}/hook?city={{contact.city}}`, headers: [{ key: 'X-Key', value: 'k1' }], data: [{ key: 'name', value: '{{contact.first_name}}' }] }), s('add_note_1', { body: 'Score {{steps.webhook_1.body.score}}' })], c)
    expect(seen).toMatchObject([{ method: 'POST', url: '/hook?city=A%26B%3Fc%3Dd', body: '{"name":"Maya"}', headers: { 'x-key': 'k1' } }])
    expect(lines(r)).toEqual(['127.0.0.1 answered 200', 'Added note: Score 42'])
    await go([s('webhook_1', { method: 'POST', url: base })], c)
    expect(JSON.parse(seen[1].body)).toMatchObject({ contact: { first_name: 'Maya' }, workflow: { name: expect.any(String) } })
  })
  it('can take a path on what a whole reply says', async () => {
    const c = person(), has = (value: string) => b('yes', [s('add_note_1', { body: 'Has it' })], { filters: { match: 'all', conditions: [{ field: 'steps.webhook_1.body', op: 'contains', value }] } })
    expect(lines(await go([s('webhook_1', { method: 'GET', url: base }), s('if_else_1', {}, [has('42'), b('none')])], c))).toContain('Added note: Has it')
    expect(lines(await go([s('webhook_1', { method: 'GET', url: base }), s('if_else_1', {}, [has('43'), b('none')])], c))).not.toContain('Added note: Has it')
  })
  it('repeats a GET that got a server error, never a POST', async () => {
    answer = (_, res) => { res.statusCode = seen.length < 3 ? 500 : 200; res.end('ok') }
    expect((await go([s('webhook_1', { method: 'GET', url: base })], person())).status).toBe('completed')
    expect(seen).toHaveLength(3)
    seen.length = 0; answer = (_, res) => { res.statusCode = 500; res.end('broken') }
    const r = await go([s('webhook_1', { method: 'POST', url: base })], person())
    expect(r).toMatchObject({ status: 'failed', reason: expect.stringMatching(/answered with an error \(500\)/) })
    expect(seen).toHaveLength(1)
  })
  it('is not held up by an error page made of brackets', async () => {
    answer = (_, res) => { res.statusCode = 400; res.end('<'.repeat(256 * 1024)) }
    const r = await go([s('webhook_1', { method: 'POST', url: base })], person())
    expect(r.reason).toMatch(/answered with an error \(400\)/)
  }, 3_000)
  it('cuts a huge reply short', async () => {
    answer = (_, res) => { res.end('x'.repeat(3_000_000)) }
    const r = await go([s('webhook_1', { method: 'GET', url: base })], person())
    expect(r.status).toBe('completed')
    expect(JSON.stringify(logsOf(r.id)[0].output).length).toBeLessThan(60_000)
  })
  it('refuses private addresses: typed, looked up, or redirected to', async () => {
    const reason = async (url: string) => (await go([s('webhook_1', { method: 'GET', url })], person())).reason
    answer = (_, res) => { res.statusCode = 302; res.setHeader('location', 'http://169.254.169.254/latest/meta-data'); res.end() }
    expect(await reason(base)).toMatch(/private network/)
    net.allowLocal = false
    for (const url of ['http://127.0.0.1:1', 'http://localhost:1', 'http://10.0.0.5', 'http://192.168.1.1', 'http://169.254.169.254', 'http://[::1]', 'http://[fd00::1]', 'http://[::ffff:10.0.0.1]', 'http://0x7f.1', 'http://100.64.0.1']) expect(await reason(url), url).toMatch(/private network/)
    expect(await reason('file:///etc/passwd')).toMatch(/not a web address/)
    vi.spyOn(dns, 'lookup').mockImplementation(((_: string, __: unknown, done: Function) => done(null, [{ address: '10.1.2.3', family: 4 }])) as any)
    expect(await reason('http://looks-fine.example')).toMatch(/private network/)
    expect(seen).toHaveLength(1)
  })
})

describe('AI steps', () => {
  const asked: ModelRequest[] = []
  const answers = (...list: unknown[]) => { asked.length = 0; useFakeModel(async r => { asked.push(r); const a = list[Math.min(asked.length, list.length) - 1]; if (a instanceof Error) throw a; return typeof a === 'string' ? { text: a } : { text: '', data: a } }) }
  const write = s('ai_write_1', { prompt: 'Greet {{contact.first_name}}', model: 'fast', maxWords: 20 })

  it('writes text that goes straight into a message', async () => {
    answers('Hey Maya, all good?')
    const c = person(); await go([write, sms('{{steps.ai_write_1.text}}')], c)
    expect(texts(c)).toEqual(['Hey Maya, all good?'])
    expect(asked[0].prompt).toContain('Greet Maya')
  })
  it('looks something up on the web and hands on what it found', async () => {
    const real = globalThis.fetch, searched: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => { if (!String(url).startsWith('https://api.perplexity.ai/')) return real(url, init); searched.push(JSON.parse(String(init!.body)).query[0]); return Response.json({ results: [{ title: 'Acme', url: 'https://acme.example.com', snippet: 'A second shop' }] }) })
    setSecret('search_key', `pplx-example${'1'.repeat(20)}`)
    useFakeModel(async r => { const { text } = await r.tools!.find(x => x.name === 'search_web')!.run({ queries: ['Acme'] }); return { text: text.includes('A second shop') ? 'You opened a second shop' : 'Nothing' } })
    const c = person(), r = await go([s('ai_research_1', { prompt: 'News about {{contact.first_name}}' }), sms('Congrats! {{steps.ai_research_1.text}}')], c)
    expect([searched, texts(c), r.status]).toEqual([['Acme'], ['Congrats! You opened a second shop'], 'completed'])
    removeSetting('search_key')
  })
  it('picks a branch, and falls back to the last one', async () => {
    const steps = [s('ai_decide_1', { prompt: 'Ready?' }, [b('Ready', [s('add_note_1', { body: 'ready' })], { description: 'Wants to buy' }), b('none', [s('add_note_2', { body: 'unsure' })])])]
    answers({ reason: 'Asked for a price', choice: 1 })
    expect(lines(await go(steps, person()))).toEqual(['AI picked "Ready": Asked for a price', 'Added note: ready'])
    answers({ reason: 'Odd', choice: 9 })
    expect(lines(await go(steps, person()))[1]).toBe('Added note: unsure')
  })
  it('pulls out details and saves only what it found', async () => {
    answers({ city: 'Boise', budget: 900, role: null })
    const c = person({ jobTitle: 'Keep me' })
    const r = await go([s('ai_extract_1', { input: 'I live in Boise', fields: [{ key: 'city', label: 'City', saveTo: 'contact.city' }, { key: 'budget', label: 'Budget', kind: 'number' }, { key: 'role', label: 'Role', saveTo: 'contact.job_title' }] }), s('add_note_1', { body: '{{steps.ai_extract_1.budget}}' })], c)
    expect(getContact(c.id)).toMatchObject({ city: 'Boise', jobTitle: 'Keep me' })
    expect(lines(r)[1]).toBe('Added note: 900')
  })
  it('hands over to an agent, and waits when the agent needs a yes', async () => {
    const agent = db.insert(agents).values({ name: 'Helper', instructions: 'Help', tools: [{ name: 'send_sms', mode: 'ask' }] }).returning().get(), c = person(), d = person()
    const steps = [s('ai_agent_1', { agentId: agent.id, task: 'Look after {{contact.first_name}}' }), s('add_note_1', { body: '{{steps.ai_agent_1.text}}' })]
    answers('All set')
    expect(lines(await go(steps, c))).toEqual(['Helper: All set', 'Added note: All set'])
    expect(asked[0].prompt).toContain('Look after Maya')
    let calls = 0
    useFakeModel(async r => { if (calls++) return { text: 'Sent it' }; await r.tools!.find(x => x.name === 'send_sms')!.run({ contactId: d.id, body: 'From the agent' }); return { text: 'Asked first' } })
    const r = await go(steps, d)
    expect([r.status, lines(r)]).toEqual(['waiting', ['Waiting for your yes to what Helper wants to do']])
    await approve(listApprovals('pending')[0].id); await settled()
    await later(2 * MIN)
    expect(texts(d)).toEqual([expect.stringContaining('From the agent')])
    expect(lines(r).at(-1)).toBe('Added note: Sent it')
  })
  const texter = (mode: 'ask' | 'auto') => db.insert(agents).values({ name: 'Helper', instructions: 'Help', tools: [{ name: 'send_sms', mode }] }).returning().get()
  /** An agent that sends one text, or asks to, and is then busy until `until` is done. */
  const sends = (c: { id: string }, until: Promise<unknown> = Promise.resolve()) => { let calls = 0; useFakeModel(async r => { if (!calls++) { await r.tools!.find(x => x.name === 'send_sms')!.run({ contactId: c.id, body: 'From the agent' }); await until } return { text: 'Done' } }) }
  it('an agent that texts by itself keeps to the sending hours', async () => {
    vi.setSystemTime(at(2026, 6, 11, 3)); tick()
    const c = person(), window = { start: '09:00', end: '18:00', days: [] }
    const start = async (mode: 'ask' | 'auto') => { sends(c); const r = add(make([s('ai_agent_1', { agentId: texter(mode).id })], undefined, { window }), c); await settled(); return run(r) }
    const auto = await start('auto')
    expect(auto).toMatchObject({ status: 'waiting', resumeAt: at(2026, 6, 11, 9) })
    expect(texts(c)).toEqual([])
    // One that asks first may think at night.
    await start('ask'); expect(listApprovals('pending')).toHaveLength(1)
    sends(c); await goTo(at(2026, 6, 11, 9))
    expect(texts(c)).toEqual([expect.stringContaining('From the agent')])
    expect(run(auto).status).toBe('completed')
  })
  it('takes back what an agent asked when the run is stopped', async () => {
    const c = person(), w = make([s('ai_agent_1', { agentId: texter('ask').id })])
    sends(c); add(w, c); await settled()
    expect(listApprovals('pending')).toHaveLength(1)
    removeFromWorkflow(w.id, c.id, 'Enough'); await settled()
    expect(listApprovals('pending')).toEqual([])
    expect(listApprovals()[0]).toMatchObject({ status: 'expired', result: 'The automation moved on' })
    expect(db.select().from(aiRuns).where(eq(aiRuns.contactId, c.id)).all().map(r => r.status)).toEqual(['failed'])
    expect(texts(c)).toEqual([])
  })
  it('stops an agent that is carrying on after a yes along with the run', async () => {
    const c = person(), w = make([s('ai_agent_1', { agentId: texter('ask').id })]), gate = Promise.withResolvers<void>()
    let calls = 0; useFakeModel(async r => { if (calls++) await gate.promise; await r.tools!.find(x => x.name === 'send_sms')!.run({ contactId: c.id, body: `Text ${calls}` }); return { text: 'Done' } })
    add(w, c); await settled(); await approve(listApprovals('pending')[0].id)
    await vi.waitFor(() => expect(calls).toBe(2))
    removeFromWorkflow(w.id, c.id, 'Enough'); gate.resolve()
    await vi.waitFor(() => expect(db.select().from(aiRuns).where(eq(aiRuns.contactId, c.id)).get()!.status).toBe('done')); await settled()
    expect(listApprovals('pending')).toEqual([])
    expect(texts(c)).toEqual(['Text 1'])
  })
  it('lets an agent finish that reaches the goal itself', async () => {
    const tag = resolveTag('qualified'), c = person(), agent = db.insert(agents).values({ name: 'Helper', instructions: 'Help', tools: [{ name: 'send_sms', mode: 'ask' }, { name: 'add_tag', mode: 'auto' }] }).returning().get()
    let calls = 0; useFakeModel(async r => {
      const use = (name: string, args: object) => r.tools!.find(x => x.name === name)!.run({ contactId: c.id, ...args })
      if (!calls++) await use('send_sms', { body: 'One' }); else { await use('add_tag', { tag: 'qualified' }); await new Promise(resolve => setTimeout(resolve, 20)); await use('send_sms', { body: 'Two' }) }
      return { text: 'Done' }
    })
    const r = add(make([s('ai_agent_1', { agentId: agent.id }), s('goal_1', { event: 'tag', tagIds: [tag.id] })]), c); await settled(); await approve(listApprovals('pending')[0].id)
    await vi.waitFor(() => expect(listApprovals('pending').map(a => a.args.body)).toEqual(['Two'])); await settled()
    expect(run(r).status).toBe('completed')
  })
  it('remembers a goal that was reached while an agent was working, also when the agent then asks', async () => {
    const c = person(), done = Promise.withResolvers<void>()
    sends(c, done.promise)
    const r = add(make([sms('One'), s('ai_agent_1', { agentId: texter('ask').id }), pause(1), sms('Still nothing from you?', 2), s('goal_1', { event: 'replied' }), s('add_note_1', { body: 'there' })]), c)
    await vi.waitFor(() => expect(listApprovals('pending')).toHaveLength(1))
    vi.setSystemTime(Date.now() + 1000); reply(c, 'I am here')
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
    done.resolve(); await settled()
    expect(run(r).status).toBe('completed')
    expect(lines(r).at(-1)).toBe('Added note: there')
    expect(listApprovals('pending')).toEqual([])
    await later(2 * DAY); expect(texts(c)).toEqual(['One'])
  })
  it('an agent waits for a plan limit too', async () => {
    const agent = db.insert(agents).values({ name: 'Helper', instructions: 'Help' }).returning().get()
    answers(new ClaudeProblem('plan_limit', 'Your Claude plan limit is reached.', START + HOUR))
    const r = await go([s('ai_agent_1', { agentId: agent.id })], person())
    expect([r.status, lines(r)[0]]).toEqual(['waiting', expect.stringMatching(/^Waiting for AI/)])
    answers('Done now'); await later(HOUR + MIN)
    expect(lines(r).at(-1)).toBe('Helper: Done now')
  })
  it('waits out a plan limit, says so once, and carries on by itself', async () => {
    answers(new ClaudeProblem('plan_limit', 'Your Claude plan limit is reached.', START + HOUR))
    const c = person(), r = await go([write, sms('{{steps.ai_write_1.text}}')], c), other = await go([write], person())
    expect([r.status, run(other).status]).toEqual(['waiting', 'waiting'])
    expect(lines(r)[0]).toMatch(/^Waiting for AI\. Your Claude plan limit is reached\. Trying again/)
    expect(alerts()).toHaveLength(1)
    answers('Back again')
    await later(HOUR + MIN)
    expect(texts(c)).toEqual(['Back again'])
    expect(alerts()).toHaveLength(1)
  })
  it('waits when Claude is not connected and goes on soon after it is', async () => {
    saveAiSettings({ mode: null }); answers('Connected')
    const r = await go([write], person()), again = await go([write], person())
    expect(r.status).toBe('waiting')
    expect(alerts()).toEqual(['Automations are waiting for AI'])
    saveAiSettings({ mode: 'signin' })
    await later(61_000)
    expect([run(r).status, run(again).status]).toEqual(['completed', 'completed'])
  })
  it('uses the fallback text instead of waiting when there is one', async () => {
    saveAiSettings({ mode: null })
    const c = person(); await go([{ ...write, config: { ...write.config, fallback: 'Hi {{contact.first_name}}' } }, sms('{{steps.ai_write_1.text}}')], c)
    expect(texts(c)).toEqual(['Hi Maya'])
  })
})

// ---- Triggers ----

describe('triggers', () => {
  const p = () => pipeline()
  const deal = (c: { id: string }, more = {}) => createOpportunity({ contactId: c.id, pipelineId: p().id, stageId: p().stages[0].id, name: 'Deal', ...more })
  const call = (c: { id: string }, status: any, direction: 'in' | 'out' = 'in', startedAt = Date.now()) => saveCall({ contactId: c.id, direction, status, startedAt, providerSid: crypto.randomUUID() })
  const book = (c: { id: string }, startAt = START + 3 * DAY) => bookAppointment({ calendarId, contactId: c.id, startAt })
  const known = (id: string) => { db.insert(workflows).values({ id, name: id, draft: { triggers: [], steps: [] }, settings: { allowReentry: true, stopOnResponse: false } }).onConflictDoNothing().run(); return id }
  const mailed = async (c: { id: string }, origin: EmailOrigin) => (await sendMessage({ contactId: c.id, channel: 'email', subject: 'Hi', body: 'x', origin })).id
  const quiz = makeForm.bind(null, { kind: 'quiz', template: 'readiness', name: 'Ready?' }), other = makeForm.bind(null, { kind: 'form', template: 'contact' })
  let quizForm: ReturnType<typeof quiz> | undefined
  const ready = () => (quizForm ??= quiz()), send = (c: ReturnType<typeof person>, form: ReturnType<typeof quiz>, score: number | null, end: string) => takeForm({ id: crypto.randomUUID(), formId: form.id, answers: { email: c.email! }, files: [], score, end, agreed: null, timezone: '', visit: null }, Date.now())
  /** `yes` has to start it once, `no` never. */
  const cases: [string, Record<string, any>, (c: ReturnType<typeof person>) => unknown, ((c: ReturnType<typeof person>) => unknown)?][] = [
    ['contact_changed', { fields: ['contact.city'] }, c => updateContact(c.id, { city: 'Reno' }), c => updateContact(c.id, { state: 'NV' })],
    ['tag_added', { get tagIds() { return [resolveTag('hot').id] } }, c => addTag(c.id, 'hot'), c => addTag(c.id, 'warm-lead')],
    ['tag_removed', { get tagIds() { return [resolveTag('hot').id] } }, c => { addTag(c.id, 'hot'); removeTag(c.id, 'hot') }, c => { addTag(c.id, 'warm-lead'); removeTag(c.id, 'warm-lead') }],
    ['dnd_changed', {}, c => setDnd(c.id, { sms: true })],
    ['note_added', {}, c => createNote({ contactId: c.id, body: 'x' })],
    ['task_completed', {}, c => updateTask(createTask({ title: 'x', contactId: c.id }).id, { completedAt: Date.now() }), c => createTask({ title: 'x', contactId: c.id })],
    ['file_added', {}, c => saveFile({ name: 'a.txt', data: Buffer.from('a'), contactId: c.id })],
    ['customer_replied', { channel: 'sms', contains: 'price, call me' }, c => reply(c, 'Please CALL  me!'), c => reply(c, 'You are priceless')],
    ['call_ended', { direction: 'in', status: 'missed' }, c => call(c, 'voicemail'), c => { call(c, 'completed'); call(c, 'missed', 'in', START - 3 * DAY) }],
    ['message_failed', { channel: 'sms' }, c => sendMessage({ contactId: c.id, channel: 'sms', body: '[fail]' })],
    ['automation_event', { what: 'opened', get workflowId() { return known('w1') } }, async c => noteEvent(await mailed(c, { workflowId: 'w1' }), { type: 'open' }), async c => { noteEvent(await mailed(c, { workflowId: 'w2' }), { type: 'open' }); noteEvent(await mailed(c, { workflowId: 'w1' }), { type: 'open', machine: true }); noteEvent(await mailed(c, {}), { type: 'open' }) }],
    ['automation_event', { what: 'clicked', contains: 'Pricing' }, async c => noteEvent(await mailed(c, { workflowId: 'w1' }), { type: 'click', url: 'https://example.com/pricing?a=1' }), async c => { const m = await mailed(c, { workflowId: 'w1' }); noteEvent(m, { type: 'click', url: 'https://example.com/about' }); noteEvent(m, { type: 'open' }) }],
    ['opportunity_created', { get pipelineId() { return p().id } }, c => deal(c), c => deal(c, { pipelineId: listPipelines()[1].id, stageId: listPipelines()[1].stages[0].id })],
    ['stage_changed', { get stageId() { return p().stages[2].id } }, c => updateOpportunity(deal(c).id, { stageId: p().stages[2].id }), c => updateOpportunity(deal(c).id, { stageId: p().stages[1].id })],
    ['status_changed', { status: 'won' }, c => updateOpportunity(deal(c).id, { status: 'won' }), c => updateOpportunity(deal(c).id, { status: 'lost' })],
    ['appointment_booked', { get calendarId() { return calendarId } }, c => book(c)],
    ['form_submitted', { get formId() { return ready().id }, get endId() { return ready().content.ends[2].id }, scoreFrom: 30 }, c => send(c, ready(), 31, ready().content.ends[2].id), async c => { await send(c, ready(), 29, ready().content.ends[2].id); await send(c, ready(), 32, ready().content.ends[1].id); await send(c, other(), null, 'x') }],
    ['appointment_status', { status: 'no_show' }, c => updateAppointment(book(c).id, { status: 'no_show' }), c => updateAppointment(book(c, START + 4 * DAY).id, { status: 'confirmed' })],
    ['appointment_moved', {}, c => updateAppointment(book(c).id, { startAt: START + 5 * DAY, endAt: START + 5 * DAY + HOUR }), c => updateAppointment(book(c, START + 6 * DAY).id, { title: 'New title' })],
  ]
  for (const [type, config, yes, no] of cases) it(`${type} starts it, and only when it fits`, async () => {
    tested.triggers.add(type)
    const c = person(); await settled()
    const w = make([s('add_note_1', { body: 'ran' }, undefined, { type: 'notify_me', config: { title: 'ran' } })], [t(type, config)])
    vi.setSystemTime(Date.now() + 1000)
    await no?.(c); await settled()
    expect(runsOf(w)).toHaveLength(0)
    await yes(c); await settled()
    expect(runsOf(w)).toMatchObject([{ contactId: c.id, status: 'completed', trigger: { type } }])
  })
  it('contact_created starts it, with filters', async () => {
    tested.triggers.add('contact_created')
    const w = make([s('notify_me_1', { title: 'x' })], [t('contact_created', {}, { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'Reno' }] })])
    person({ city: 'Oslo' }); const c = person({ city: 'Reno' }); await settled()
    expect(runsOf(w).map(r => r.contactId)).toEqual([c.id])
  })
  it('manual starts nothing by itself, and the draft or a turned off workflow takes nobody', async () => {
    tested.triggers.add('manual')
    const w = make([s('notify_me_1', { title: 'x' })]), c = person(); await settled()
    expect(runsOf(w)).toHaveLength(0)
    unpublish(w.id, false)
    expect(add(w, c)).toBeNull()
  })
  it('what somebody answered in a form can be used in the steps after it', async () => {
    const c = person({ firstName: 'Maya' }), form = other(); await settled()
    make([sms('Thanks for "{{form.name}}". You wrote:\n{{form.answers}}'), s('if_else_1', {}, [b('water', [s('add_note_1', { body: 'pond' })], { filters: { match: 'all', conditions: [{ field: 'form.answers', op: 'contains', value: 'koi' }] } }), b('none')])], [t('form_submitted', { formId: form.id })])
    await takeForm({ id: crypto.randomUUID(), formId: form.id, answers: { email: c.email!, message: 'A pond with koi' }, files: [], score: null, end: '', agreed: null, timezone: '', visit: null }, Date.now()); await settled()
    expect(texts(c)).toEqual([`Thanks for "${form.name}". You wrote:\nEmail: ${c.email}\nHow can we help?: A pond with koi`])
    expect(listNotes({ contactId: c.id }).map(x => x.body)).toEqual(['pond'])
  })
  it('a deleted appointment can still be named in the cancellation text', async () => {
    const c = person(), a = book(c); await settled()
    make([sms('Your {{appointment.only_start_time}} is cancelled')], [t('appointment_status', { status: 'cancelled' })])
    deleteAppointment(a.id); await settled()
    expect(texts(c)).toEqual(['Your 10:00 AM is cancelled'])
  })
  it('deleting an appointment that is over is not a cancellation', async () => {
    const c = person(), past = book(c, START - 3 * DAY), ahead = book(c); updateAppointment(past.id, { status: 'showed' }); await settled()
    make([sms('Sorry you had to cancel')], [t('appointment_status', { status: 'cancelled' })])
    deleteAppointment(past.id); await settled()
    expect(texts(c)).toEqual([])
    deleteAppointment(ahead.id); await settled()
    expect(texts(c)).toEqual(['Sorry you had to cancel'])
  })
  it('messages that only came in days later start nothing, but still count as a reply', async () => {
    const c = person(), w = make([sms('Thanks for writing')], [t('customer_replied')]), chase = add(make([sms('Hi'), pause(20), sms('Hello?', 2)], undefined, { stopOnResponse: true }), c)
    await settled(); await later(6 * DAY)
    const arrive = (ago: number) => receiveMessage({ channel: 'sms', from: c.phone!, body: 'Hello', provider: 'practice', providerId: crypto.randomUUID(), createdAt: Date.now() - ago })
    arrive(5 * DAY); await settled()
    expect(runsOf(w)).toHaveLength(0)
    expect(run(chase)).toMatchObject({ status: 'removed', reason: 'They replied' })
    arrive(HOUR); await settled()
    expect(runsOf(w)).toHaveLength(1)
  })
  it('imported history starts nothing, a new text does', async () => {
    const w = make([s('notify_me_1', { title: 'x' })], [t('contact_created'), t('customer_replied'), t('call_ended'), t('appointment_booked')])
    const sync = { actor: 'sync' as const, depth: 99 }
    runAs(sync, () => { const c = person(); receiveMessage({ channel: 'sms', from: c.phone!, body: 'old', provider: 'tw', providerId: crypto.randomUUID(), history: true }); call(c, 'missed', 'in', START - 30 * DAY); book(c) })
    receiveMessage({ channel: 'email', from: 'someone@old.example', body: 'old', provider: 'g', providerId: crypto.randomUUID(), history: true })
    receiveMessage({ channel: 'email', from: 'me@me.example', to: `stranger${n}@new.example`, body: 'I wrote this in Gmail', provider: 'g', providerId: crypto.randomUUID(), direction: 'out' })
    await settled()
    expect(runsOf(w)).toHaveLength(0)
    // A stranger is no new lead, so what greets those only starts when it asks for people like this.
    const p2 = phone(), asks = make([s('notify_me_1', { title: 'x' })], [t('contact_created', {}, { match: 'all', conditions: [{ field: 'contact.source', op: 'is', value: 'Text message' }] })])
    reply({ phone: p2 }, 'Hello, I am new'); await settled()
    expect(runsOf(w).map(r => r.trigger.type)).toEqual(['customer_replied'])
    expect(runsOf(asks).map(r => r.trigger.type)).toEqual(['contact_created'])
  })
})

describe('emails of automations', () => {
  it('never starts because of its own emails, and stops only email campaigns when told to', async () => {
    const own = make([s('send_email_1', { subject: 'Hi', html: '<p>Hello</p>' }), pause(5)], [t('automation_event', { what: 'opened' })]), other = make([pause(5)], [t('automation_event', { what: 'opened' })]), c = person()
    add(own, c); await settled()
    noteEvent(db.select().from(emailSends).where(eq(emailSends.contactId, c.id)).get()!.messageId, { type: 'open' }); await settled()
    expect([runsOf(own).length, runsOf(other).length]).toEqual([1, 1])
    db.update(workflows).set({ settings: { ...own.settings, sending: { ...DEFAULT_SENDING, timezone: ZONE } } }).where(eq(workflows.id, own.id)).run()
    const r = await go([s('remove_from_workflow_1', { scope: 'campaigns' }), s('remove_from_workflow_2', { scope: 'campaigns' })], c)
    expect(lines(r)).toEqual(['Stopped all email campaigns', 'Skipped: Maya was not in any email campaign'])
    expect([runsOf(own)[0].status, runsOf(other)[0].status]).toEqual(['removed', 'waiting'])
  })
  it('sends from the mailbox of the step and counts what it is told to', async () => {
    const c = person(), w = make([s('send_email_1', { subject: 'Hi', html: '<p>Hello</p>', track: 'both' }), s('send_email_2', { subject: 'Hi', html: '<p>Hello</p>', approve: true, track: 'opens' })]), r = add(w, c)
    await settled()
    const asked = listApprovals('pending').find(a => a.contactId === c.id)!
    expect(asked.args.origin).toEqual({ tracksOpens: true, tracksClicks: false })
    editApproval(asked.id, { subject: 'Changed' }); await approve(asked.id); await settled()
    expect(run(r).status).toBe('completed')
    const rows = db.select().from(emailSends).where(eq(emailSends.contactId, c.id)).all()
    expect(rows.map(x => [x.workflowId, x.stepId])).toEqual([[w.id, 'send_email_1'], [w.id, 'send_email_2']])
    db.update(emailSends).set({ practice: false }).run(); noteEvent(rows[0].messageId, { type: 'open' })
    expect((await req('GET', `/${w.id}/stats`)).body.email.steps).toMatchObject([{ stepId: 'send_email_1', sent: 1, contacted: 1, opened: 1, clicked: 0, replied: 0, bounced: 0 }, { stepId: 'send_email_2', sent: 1, contacted: 1, opened: 0 }])
    expect((await req('GET', '/nope/stats')).status).toBe(404)
  })
  it('cannot be turned on with an automation that is gone', () => {
    expect(() => make([s('add_to_workflow_1', { workflowId: 'gone' })])).toThrow('Fix one thing')
    expect(() => make([s('add_to_workflow_1', {})])).toThrow('Fix one thing')
  })
})

describe('time triggers', () => {
  const start = (trigger: WorkflowTrigger, steps = [s('notify_me_1', { title: 'x' })]) => { tested.triggers.add(trigger.type); return make(steps, [trigger]) }
  async function clock(ms: number) { vi.setSystemTime(ms); checkClock(); await settled() }

  it('runs on a schedule once per time, for each contact in a list', async () => {
    const c = person({ city: 'Listville' }), list = saveSmartList({ name: 'L', filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'Listville' }] } })
    const w = start(t('schedule', { schedule: { every: 'day', time: '09:00' }, smartListId: list.id })), alone = start(t('schedule', { schedule: { every: 'week', day: 'fri', time: '09:00' } }))
    await clock(START + HOUR); expect(runsOf(w)).toHaveLength(0)
    await clock(at(2026, 6, 11, 9)); await clock(at(2026, 6, 11, 9) + 20_000)
    expect(runsOf(w).map(r => r.contactId)).toEqual([c.id])
    await clock(at(2026, 6, 12, 9, 1))
    expect(runsOf(w)).toHaveLength(2)
    expect(runsOf(alone)).toMatchObject([{ contactId: null, status: 'completed' }])
    // Asleep for days: only the latest one, not one for every day missed.
    await clock(at(2026, 6, 20, 12)); expect(runsOf(w)).toHaveLength(3)
  })
  it('keeps the clock time across daylight saving', async () => {
    vi.setSystemTime(at(2026, 3, 6, 12)); checkClock()
    const w = start(t('schedule', { schedule: { every: 'day', time: '09:00' } }))
    for (const [day, count] of [[7, 1], [8, 2], [9, 3]]) {
      await clock(at(2026, 3, day, 9) - 1000); expect(runsOf(w), `before ${day}`).toHaveLength(count - 1)
      await clock(at(2026, 3, day, 9)); expect(runsOf(w), `on ${day}`).toHaveLength(count)
    }
  })
  it('wishes a happy birthday once a year, on the 28th for a leap day', async () => {
    const c = person({ dateOfBirth: '1992-02-29' }), w = start(t('birthday', { daysBefore: 0, time: '09:00' }))
    await clock(at(2027, 2, 27, 10)); expect(runsOf(w)).toHaveLength(0)
    await clock(at(2027, 2, 28, 9)); await clock(at(2027, 2, 28, 10)); expect(runsOf(w).map(r => r.contactId)).toEqual([c.id])
    await clock(at(2028, 2, 28, 10)); expect(runsOf(w)).toHaveLength(1)
    await clock(at(2028, 2, 29, 9)); expect(runsOf(w)).toHaveLength(2)
  })
  it('does not send wishes days late or for dates before it was turned on', async () => {
    const c = person({ dateOfBirth: '1990-06-10' }), w = start(t('birthday', { time: '09:00' }))
    await clock(START + MIN); expect(runsOf(w)).toHaveLength(0) // today, but 9:00 was before it was turned on
    updateContact(c.id, { dateOfBirth: '1990-06-15' })
    await clock(at(2026, 6, 18, 12)); expect(runsOf(w)).toHaveLength(0)
  })
  it('reminds before and after a saved date', async () => {
    const c = person({ dateOfBirth: '1990-06-20' }), before = start(t('date_reminder', { field: 'contact.date_of_birth', offsetDays: -7, time: '08:00' })), after = start(t('date_reminder', { field: 'contact.date_of_birth', offsetDays: 1, time: '08:00' }))
    await clock(at(2026, 6, 13, 8)); expect([runsOf(before).length, runsOf(after).length]).toEqual([1, 0])
    await clock(at(2026, 6, 21, 8)); await clock(at(2026, 6, 21, 9)); expect([runsOf(before).length, runsOf(after).length]).toEqual([1, 1])
  })
  it('notices a stuck deal once per stage', async () => {
    const c = person(), p = pipeline(), old = createOpportunity({ contactId: c.id, pipelineId: p.id, stageId: p.stages[0].id, name: 'Old' })
    await later(10 * DAY); checkClock()
    const w = start(t('stale_opportunity', { days: 7 }))
    await clock(Date.now() + MIN); expect(runsOf(w)).toHaveLength(0) // was stuck long before it was turned on
    updateOpportunity(old.id, { stageId: p.stages[1].id }); const from = Date.now()
    await clock(from + 7 * DAY - MIN); expect(runsOf(w)).toHaveLength(0)
    await clock(from + 7 * DAY); await clock(from + 8 * DAY)
    expect(runsOf(w)).toMatchObject([{ opportunityId: old.id, contactId: c.id }])
    updateOpportunity(old.id, { stageId: p.stages[2].id }); await clock(Date.now() + 7 * DAY + MIN)
    expect(runsOf(w)).toHaveLength(2)
  })
})

// ---- Rules ----

describe('rules', () => {
  it('adds nobody twice, and lets people back in only when allowed', async () => {
    const c = person(), w = make([pause(1)]), once = make([pause(1)], undefined, { allowReentry: false })
    expect([add(w, c), add(w, c), add(once, c)].map(Boolean)).toEqual([true, false, true])
    await settled(); await later(DAY)
    expect([add(w, c), add(once, c)].map(Boolean)).toEqual([true, false])
  })
  it('runs once for each deal, also while the run for another one still waits', async () => {
    const c = person(), w = make([pause(5), sms('About {{opportunity.name}}')], [t('status_changed', { status: 'won' }), t('manual')]), once = make([pause(5)], [t('status_changed', { status: 'won' })], { allowReentry: false })
    const [one, two] = ['Kitchen', 'Bathroom'].map(name => createOpportunity({ contactId: c.id, name }))
    updateOpportunity(one.id, { status: 'won' }); await settled(); updateOpportunity(two.id, { status: 'won' }); await settled()
    expect(runsOf(w).map(r => [r.opportunityId, r.status])).toEqual([[one.id, 'waiting'], [two.id, 'waiting']])
    updateOpportunity(two.id, { status: 'open' }); await settled(); updateOpportunity(two.id, { status: 'won' }); await settled()
    expect([runsOf(w).length, runsOf(once).length, add(w, c)]).toEqual([2, 1, null])
    await later(5 * DAY); expect(texts(c)).toEqual(['About Kitchen', 'About Bathroom'])
  })
  it('a goal about deals means the deal that started the run', async () => {
    const c = person(), p = pipeline(), goal = (config: object) => make([pause(5), s('goal_1', { otherwise: 'wait', ...config }), sms('Thanks for {{opportunity.name}}')], [t('opportunity_created')])
    const all = [goal({ event: 'won' }), goal({ event: 'stage', pipelineId: p.id, stageId: p.stages[2].id })]
    const [one, two] = ['Kitchen', 'Bathroom'].map(name => createOpportunity({ contactId: c.id, name })); await settled()
    updateOpportunity(two.id, { status: 'won', stageId: p.stages[2].id }); await settled(); await later(5 * DAY)
    expect(all.map(w => runsOf(w).map(r => [r.opportunityId, r.status]))).toEqual([[[one.id, 'waiting'], [two.id, 'completed']], [[one.id, 'waiting'], [two.id, 'completed']]])
    expect(texts(c)).toEqual(['Thanks for Bathroom', 'Thanks for Bathroom'])
    // Without a deal of its own, any deal of theirs counts.
    const r = await go([pause(5), s('goal_1', { event: 'won' })], c); updateOpportunity(one.id, { status: 'won' }); await settled()
    expect(run(r).status).toBe('completed')
  })
  it('stops when they reply, but only after it wrote to them', async () => {
    const c = person(), w = make([pause(1, 'hours'), sms('Hi'), pause(1, 'days', 2), sms('Again', 2)], undefined, { stopOnResponse: true })
    const r = add(w, c); await settled()
    reply(c); await settled(); expect(run(r).status).toBe('waiting')
    await later(HOUR); vi.setSystemTime(Date.now() + 1000); reply(c); await settled()
    expect(run(r)).toMatchObject({ status: 'removed', reason: 'They replied' })
  })
  it('holds messages for the send window, everything else goes on', async () => {
    const c = person(), w = make([s('add_note_1', { body: 'now' }), sms('Morning')], undefined, { window: { start: '09:00', end: '17:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] } })
    vi.setSystemTime(at(2026, 6, 12, 18)); tick() // Friday evening
    const r = add(w, c); await settled()
    expect(listNotes({ contactId: c.id })).toHaveLength(1)
    expect(run(r)).toMatchObject({ status: 'waiting', resumeAt: at(2026, 6, 15, 9) })
    await goTo(at(2026, 6, 15, 9)); expect(texts(c)).toEqual(['Morning'])
  })
  it('skips a reminder it could only send once the appointment has begun', async () => {
    const window = { start: '09:00', end: '18:00', days: [] }, w = make([s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1) }), sms('See you at {{appointment.only_start_time}}!')], [t('appointment_booked')], { window })
    make([sms('Sorry you cancelled')], [t('appointment_status', { status: 'cancelled' })], { window })
    const c = person(); bookAppointment({ calendarId, contactId: c.id, startAt: at(2026, 6, 15, 9) }); await settled()
    await goTo(at(2026, 6, 15, 8)); expect(run(runsOf(w)[0]).status).toBe('completed')
    await goTo(at(2026, 6, 15, 9)); expect(texts(c)).toEqual([])
    // A cancellation is still worth telling in the morning.
    const early = bookAppointment({ calendarId, contactId: c.id, startAt: at(2026, 6, 17, 8, 30) }); await settled()
    vi.setSystemTime(at(2026, 6, 16, 22)); tick(); updateAppointment(early.id, { status: 'cancelled' }); await settled()
    await goTo(at(2026, 6, 17, 9)); expect(texts(c)).toEqual(['Sorry you cancelled'])
    // An agent that may text by itself is no different.
    const agent = db.insert(agents).values({ name: 'Helper', instructions: 'Help', tools: [{ name: 'send_sms', mode: 'auto' }] }).returning().get()
    const byAgent = make([s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1) }), s('ai_agent_1', { agentId: agent.id })], [t('appointment_booked')], { window }), d = person()
    bookAppointment({ calendarId, contactId: d.id, startAt: at(2026, 6, 19, 8, 30) }); await settled(); await goTo(at(2026, 6, 19, 7, 30))
    expect(lines(runsOf(byAgent)[0]).at(-1)).toBe('Skipped: the appointment starts before messages may go out again')
    // An agent that waits for the morning is not the next wait, so a reminder that came too late stays skipped.
    const muted = make([s('wait_1', { mode: 'appointment', direction: 'before', offset: days(1), ifPassed: 'skip' }), s('ai_agent_1', { agentId: agent.id }), sms('We meet tomorrow')], [t('appointment_booked')], { window }), e = person()
    await goTo(at(2026, 6, 19, 22)); bookAppointment({ calendarId, contactId: e.id, startAt: at(2026, 6, 20, 12) }); await settled(); await goTo(at(2026, 6, 20, 9))
    expect(lines(runsOf(muted)[0]).slice(1)).toEqual([expect.stringMatching(/^Waiting until/), 'Helper: Hello from AI', 'Skipped: the time it was meant for has passed'])
  })
  it('a new automation texts from 8 AM to 8 PM, unless it says at any hour', async () => {
    const graph = { triggers: [t('manual')], steps: [sms('Hi')] }, c = person()
    await goTo(at(2026, 6, 10, 2, 30))
    const plain = publish(createWorkflow({ name: 'Plain', graph }).id), always = publish(createWorkflow({ name: 'Always', graph, settings: { window: null } }).id), r = add(plain, c), free = person()
    add(always, free); await settled()
    expect([texts(c), texts(free)]).toEqual([[], ['Hi']])
    expect(lines(r)[0]).toMatch(/^Waiting until .*8:00.* when messages may go out/)
    await goTo(at(2026, 6, 10, 8, 1)); expect(texts(c)).toEqual(['Hi'])
    const d = person(); await goTo(at(2026, 6, 10, 19, 59)); add(plain, d); await settled(); expect(texts(d)).toEqual(['Hi'])
    const e = person(); await goTo(at(2026, 6, 10, 20, 1)); add(plain, e); await settled(); expect(texts(e)).toEqual([])
    // Whoever made one before keeps what it had.
    expect(getWorkflow(always.id).settings.window).toBeNull()
  })
  it('understands a window past midnight and one across a clock change', () => {
    const late = { start: '20:00', end: '02:00', days: [] }
    expect(nextOpening(at(2026, 6, 10, 1), late)).toBe(at(2026, 6, 10, 1))
    expect(nextOpening(at(2026, 6, 10, 3), late)).toBe(at(2026, 6, 10, 20))
    expect(nextOpening(at(2026, 3, 7, 18), { start: '09:00', end: '17:00', days: [] })).toBe(at(2026, 3, 8, 9))
    expect(shift(at(2026, 3, 9, 9), { amount: 1, unit: 'weeks' }, -1)).toBe(at(2026, 3, 2, 9))
  })
  it('jumps to a goal from anywhere before it, never backwards', async () => {
    const steps = [sms('One'), pause(3), sms('Two', 2), s('goal_1', { event: 'booked', otherwise: 'end' }), s('add_note_1', { body: 'Booked!' }), pause(3, 'days', 2)]
    const c = person(), r = await go(steps, c)
    bookAppointment({ calendarId, contactId: c.id, startAt: START + 20 * DAY }); await settled()
    expect(texts(c)).toEqual(['One'])
    expect(run(r)).toMatchObject({ status: 'waiting', stepId: 'wait_2' })
    bookAppointment({ calendarId, contactId: c.id, startAt: START + 21 * DAY }); await settled()
    expect(listNotes({ contactId: c.id })).toHaveLength(1)
    const d = person(), late = await go(steps, d); await later(3 * DAY)
    expect(run(late)).toMatchObject({ status: 'completed', reason: 'The goal was not reached' })
  })
  it('does not jump into a branch before it is known that they belong there', async () => {
    const vip = resolveTag('vip').id, goal = (i: number) => s(`goal_${i}`, { event: 'replied' })
    const r = await go([pause(2), s('if_else_1', {}, [b('vip', [goal(1), sms('VIP discount')], { filters: { match: 'all', conditions: [{ field: 'contact.tag_ids', op: 'includes_any', value: [vip] }] } }), b('none', [pause(1, 'days', 2), goal(2), sms('Regular offer', 2)])])], person())
    const c = { id: r.contactId! }
    vi.setSystemTime(Date.now() + HOUR); reply(findContact(c.id)!); await settled()
    expect(run(r)).toMatchObject({ status: 'waiting', stepId: 'wait_1' })
    await later(2 * DAY); expect(run(r).stepId).toBe('wait_2')
    vi.setSystemTime(Date.now() + HOUR); reply(findContact(c.id)!); await settled()
    expect(run(r).status).toBe('completed')
    expect(texts(c)).toEqual(['Regular offer'])
  })
  it('gives up on a goal for a tag or stage that was deleted, unless it comes back', async () => {
    const tag = resolveTag('signed'), p = createPipeline({ name: `P${++n}`, stages: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }), minutes = async (count: number) => { for (let i = 0; i < count; i++) await later(MIN) }
    const wait = (config: object) => go([s('goal_1', { otherwise: 'wait', ...config })], person())
    const signed = await wait({ event: 'tag', tagIds: [tag.id] }), [b2, c3] = [await wait({ event: 'stage', stageId: p.stages[1].id }), await wait({ event: 'stage', stageId: p.stages[2].id })]
    await minutes(8); expect(run(signed).status).toBe('waiting')
    deleteTag(tag.id); savePipeline(p.id, { stages: [p.stages[0]] })
    await minutes(2)
    expect([signed, b2, c3].map(r => run(r).status)).toEqual(['waiting', 'waiting', 'waiting'])
    savePipeline(p.id, { stages: [p.stages[0], p.stages[2]] })
    await minutes(6)
    expect(run(signed)).toMatchObject({ status: 'failed', reason: 'The tag it waits for was deleted' })
    expect(run(b2)).toMatchObject({ status: 'failed', reason: 'The stage it waits for was deleted' })
    expect(run(c3).status).toBe('waiting')
    expect(alerts().filter(a => /stopped for Maya/.test(a))).toHaveLength(2)
  })
  it('knows every kind of goal', async () => {
    const p = pipeline(), tag = resolveTag('hot')
    const events: [Record<string, any>, (c: ReturnType<typeof person>) => unknown][] = [
      [{ event: 'replied' }, c => reply(c)], [{ event: 'tag', tagIds: [tag.id] }, c => addTag(c.id, tag.id)],
      [{ event: 'won' }, c => updateOpportunity(createOpportunity({ contactId: c.id, pipelineId: p.id, stageId: p.stages[0].id, name: 'W' }).id, { status: 'won' })],
      [{ event: 'stage', pipelineId: p.id, stageId: p.stages[1].id }, c => createOpportunity({ contactId: c.id, pipelineId: p.id, stageId: p.stages[1].id, name: 'S' })],
    ]
    for (const [config, act] of events) {
      const c = person(), r = await go([s('goal_1', { ...config, otherwise: 'wait' }), s('add_note_1', { body: 'there' })], c)
      expect(r.status, config.event).toBe('waiting')
      vi.setSystemTime(Date.now() + 1000); act(c); await settled()
      expect(run(r).status, config.event).toBe('completed')
    }
  })
  it('starts over when the appointment moves, and ends when it is cancelled', async () => {
    const c = person(), w = make([sms('Booked {{appointment.only_start_time}}'), s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1) }), sms('Soon', 2)], [t('appointment_booked')])
    const a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 2 * DAY }); await settled()
    updateAppointment(a.id, { startAt: START + 4 * DAY + HOUR, endAt: START + 4 * DAY + 2 * HOUR }); await settled()
    expect(runsOf(w).map(r => r.status)).toEqual(['removed', 'waiting'])
    expect(runsOf(w)[1].resumeAt).toBe(START + 4 * DAY)
    expect(texts(c)).toEqual(['Booked 10:00 AM', 'Booked 11:00 AM'])
    // Two appointments are two runs.
    bookAppointment({ calendarId, contactId: c.id, startAt: START + 5 * DAY }); await settled()
    expect(runsOf(w)).toHaveLength(3)
    updateAppointment(a.id, { status: 'cancelled' }); await settled()
    expect(runsOf(w).map(r => r.status)).toEqual(['removed', 'removed', 'waiting'])
    expect(runsOf(w)[1].reason).toBe('The appointment was cancelled')
  })
  it('does not start for an appointment that is over when it is written down, or moved to the past', async () => {
    const c = person(), w = make([sms('Booked {{appointment.only_start_time}}'), s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1), ifPassed: 'skip' }), sms('Soon', 2)], [t('appointment_booked'), t('appointment_moved')])
    bookAppointment({ calendarId, contactId: c.id, startAt: START - 2 * DAY }); await settled()
    expect(runsOf(w)).toEqual([])
    const a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 2 * DAY }); await settled()
    updateAppointment(a.id, { startAt: START - DAY, endAt: START - DAY + HOUR }); await settled()
    expect(texts(c)).toEqual(['Booked 10:00 AM'])
  })
  it('does not start twice when it also listens for moved appointments', async () => {
    const c = person(), w = make([s('wait_1', { mode: 'appointment', direction: 'before', offset: hours(1) })], [t('appointment_booked'), t('appointment_moved')])
    const a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 2 * DAY }); await settled()
    updateAppointment(a.id, { startAt: START + 3 * DAY, endAt: START + 3 * DAY + HOUR }); await settled()
    expect(runsOf(w).map(r => r.status)).toEqual(['removed', 'waiting'])
  })
  it('keeps going on the version it started with', async () => {
    const c = person(), w = make([pause(1), sms('Old words')]), r = add(w, c); await settled()
    saveWorkflow(w.id, { graph: { triggers: [t('manual')], steps: [sms('New words')] } }); publish(w.id)
    await later(DAY); expect(texts(c)).toEqual(['Old words'])
    expect(run(r).versionId).not.toBe(getWorkflow(w.id).versionId)
  })
  it('can be turned off with or without stopping people, and deleted mid-run', async () => {
    const [a, c, d] = [person(), person(), person()], keep = make([pause(1), sms('Still')]), stop = make([pause(1), sms('No')]), gone = make([pause(1), sms('No')])
    add(keep, a); const r = add(stop, c); add(gone, d); await settled()
    unpublish(keep.id, false); unpublish(stop.id, true); deleteWorkflow(gone.id)
    await later(DAY)
    expect([texts(a), texts(c), texts(d)]).toEqual([['Still'], [], []])
    expect(run(r)).toMatchObject({ status: 'removed', reason: 'The automation was turned off' })
  })
  it('survives the contact or the workflow vanishing in the middle of a send', async () => {
    const oops = vi.spyOn(console, 'error')
    for (const vanish of ['contact', 'workflow']) {
      const c = person(), w = make([sms('Hi'), s('add_note_1', { body: 'x' })])
      vi.spyOn(testProvider, 'send').mockImplementation(async () => { if (vanish === 'contact') deleteContacts([c.id]); else deleteWorkflow(w.id); return { providerId: crypto.randomUUID() } })
      add(w, c); await settled()
      expect(db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().filter(r => r.status === 'active')).toEqual([])
    }
    expect(oops.mock.calls.filter(([x]) => x === '[workflow]')).toEqual([])
  })
  it('stops workflows that keep setting each other off', async () => {
    const c = person(), hot = resolveTag('hot').id, cold = resolveTag('cold lead').id
    const flip = (on: string, off: string) => [s('remove_tag_1', { tagIds: [off] }), s('add_tag_1', { tagIds: [off] }, undefined, { type: 'add_tag', config: { tagIds: [off] } }), s('remove_tag_2', { tagIds: [on] })]
    const one = make(flip(hot, cold), [t('tag_added', { tagIds: [hot] })], {}, 'One'), two = make(flip(cold, hot), [t('tag_added', { tagIds: [cold] })], {}, 'Two')
    addTag(c.id, hot); await settled()
    const all = [...runsOf(one), ...runsOf(two)]
    expect(all.length).toBeGreaterThan(1)
    expect(Math.max(...all.map(r => r.depth))).toBeLessThanOrEqual(5)
    expect(alerts().filter(a => /was held back/.test(a))).toHaveLength(1)
  })
  it('is not restarted by its own changes', async () => {
    const c = person(), w = make([s('update_fields_1', { values: [{ field: 'contact.city', value: 'Reno' }] })], [t('contact_changed')])
    updateContact(c.id, { state: 'NV' }); await settled()
    expect(runsOf(w)).toHaveLength(1)
  })
  it('starts "message failed" when a carrier rejects a text later, without looping', async () => {
    const c = person(), w = make([sms('Did you get this?')], [t('message_failed')]), sender = make([sms('First')])
    const bounce = async (body: string) => { const m = listMessages({ contactId: c.id }).find(x => x.body === body)!; setDeliveryStatus(m.provider!, m.providerId!, 'failed', 'Unreachable'); await settled() }
    add(sender, c); await settled()
    await bounce('First'); expect(runsOf(w)).toMatchObject([{ depth: 2 }])
    await bounce('Did you get this?'); expect(runsOf(w)).toHaveLength(1)
  })
  it('goes by what an automation listens to now, not by what it listened to before', async () => {
    const steps = [s('notify_me_1', { title: 'x' })], w = make(steps, [t('tag_added')]), c = person(), times = async () => { await settled(); return runsOf(w).length }
    addTag(c.id, 'one'); expect(await times()).toBe(1)
    saveWorkflow(w.id, { graph: { triggers: [t('tag_removed')], steps } }); addTag(c.id, 'two'); expect(await times()).toBe(2)
    publish(w.id); addTag(c.id, 'three'); expect(await times()).toBe(2)
    removeTag(c.id, resolveTag('one').id); expect(await times()).toBe(3)
    unpublish(w.id, false); removeTag(c.id, resolveTag('two').id); expect(await times()).toBe(3)
  })
  it('says what kept every message from somebody who is through', async () => {
    const w = make([sms('Hi'), s('notify_me_1', { title: 'x' })]), [c, d] = [person({ phone: null }), person()], note = (id: string) => { const p = listPeople(w.id, {}).rows.find(r => r.contactId === id)!; return [p.where, p.note] }
    add(w, c); add(w, d); await settled()
    expect([note(c.id), note(d.id)]).toEqual([['Went through all of it', 'Maya has no phone number'], ['Went through all of it', null]])
  })
  it('stays quiet during an import, without calling it a loop', async () => {
    const w = make([s('notify_me_1', { title: 'x' })], [t('contact_created'), t('tag_added')])
    expect(importContacts({ rows: [{ name: 'A One', phone: phone() }, { name: 'B Two', phone: phone() }], tags: ['imported'] }).added).toHaveLength(2)
    await settled()
    expect([runsOf(w).length, alerts()]).toEqual([0, []])
  })
  it('lets replies come in first after the Mac was asleep', async () => {
    const steps = [sms('Hi'), pause(1), sms('Still there?', 2)], w = make(steps, undefined, { stopOnResponse: true }), c = person(), d = person()
    add(w, c); add(w, d); await settled()
    vi.spyOn(google, 'connected').mockReturnValue(true)
    await later(DAY + HOUR)
    expect([texts(c), texts(d)]).toEqual([['Hi'], ['Hi']])
    reply(c, 'I was away'); await settled()
    for (let i = 0; i < 31; i++) await later(3_000)
    expect([texts(c), texts(d)]).toEqual([['Hi'], ['Hi', 'Still there?']])
  })
})

// ---- Crashes and restarts ----

describe('picking up after a crash', () => {
  const crashed = (r: { id: string }, patch: Partial<WorkflowRun>) => db.update(workflowRuns).set({ status: 'active', reason: null, finishedAt: null, ...patch }).where(eq(workflowRuns.id, r.id)).run()
  const steps = [sms('Only once'), s('add_note_1', { body: 'after' })]
  it('goes on without sending again when the text is known to have gone', async () => {
    const c = person(), r = await go(steps, c), m = listMessages({ contactId: c.id })[0]
    crashed(r, { stepId: 'send_sms_1', vars: { started: { stepId: 'send_sms_1', at: 1, id: m.id } } })
    recoverRuns(); tick(); await settled()
    expect(texts(c)).toEqual(['Only once'])
    expect(run(r).status).toBe('completed')
  })
  it('sends it when it is certain nothing went out', async () => {
    const c = person(), r = await go(steps, c)
    db.delete(messages).where(eq(messages.contactId, c.id)).run()
    crashed(r, { stepId: 'send_sms_1', vars: { started: { stepId: 'send_sms_1', at: 1, id: crypto.randomUUID() } } })
    recoverRuns(); tick(); await settled()
    expect(texts(c)).toEqual(['Only once'])
  })
  it('does not repeat a webhook or an agent that may be half done', async () => {
    const c = person(), r = await go([s('notify_me_1', { title: 'x' })], c)
    const w = make([s('webhook_1', { method: 'POST', url: 'https://example.com' })])
    crashed(r, { workflowId: w.id, versionId: w.versionId!, stepId: 'webhook_1', vars: { started: { stepId: 'webhook_1', at: 1, id: 'x' } } })
    recoverRuns(); tick(); await settled()
    expect(run(r)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/may have been delivered/) })
  })

  it('a real restart: waits resume, and a text cut off halfway is not sent twice', async () => {
    const memory = process.env.CRM_DB_MEMORY
    delete process.env.CRM_DB_MEMORY
    async function boot() {
      vi.resetModules()
      const [dbm, seeds, bus, engine, events, clock, store, index, contacts, msgs, convs, provider, settings] = await Promise.all([
        import('../server/db/index.ts'), import('../server/db/seed.ts'), import('../server/lib/bus.ts'), import('../server/workflows/engine.ts'), import('../server/workflows/events.ts'), import('../server/workflows/clock.ts'), import('../server/workflows/store.ts'),
        import('./enroll.ts'), import('../server/services/contacts.ts'), import('../server/services/messages.ts'), import('../server/services/conversations.ts'), import('../server/providers/test.ts'), import('../server/lib/settings.ts')])
      seeds.seed(); msgs.recoverStuck(); engine.recoverRuns(); bus.onEvent(events.onCrmEvent)
      return { dbm, bus, engine, clock, store, index, contacts, msgs, convs, provider, settings, sent: (id: string) => convs.listMessages({ contactId: id }).filter(m => m.direction === 'out').map(m => [m.body, m.status]), row: (id: string) => dbm.db.select().from(dbm.workflowRuns).where(eq(dbm.workflowRuns.id, id)).get()! }
    }
    try {
      const one = await boot()
      one.settings.setAccount({ timezone: ZONE })
      const flow = (steps: WorkflowStep[], triggers = [t('manual')]) => one.store.publish(one.store.createWorkflow({ name: `F${++n}`, graph: { triggers, steps } }).id)
      const [a, z, d] = ['+12125550101', '+12125550102', '+12125550103'].map(p => one.contacts.createContact({ name: 'Rae', phone: p }))
      const waiting = one.index.enroll(flow([pause(1), sms('After the wait')]).id, { contactId: a.id })!
      const asking = one.index.enroll(flow([s('wait_reply_1', { timeout: days(5) }, [b('replied', [sms('Thanks')]), b('timeout')])]).id, { contactId: d.id })!
      const daily = flow([s('notify_me_1', { title: 'daily' })], [t('schedule', { schedule: { every: 'day', time: '12:00' } })])
      await one.engine.workflowsSettled()
      one.clock.checkClock()
      vi.setSystemTime(at(2026, 6, 10, 12)); one.clock.checkClock()
      await one.engine.workflowsSettled()
      // The provider never answers, and then the app is gone.
      const send = vi.spyOn(one.provider.testProvider, 'send').mockReturnValue(new Promise(() => {}))
      const cut = one.index.enroll(flow([sms('Cut off')]).id, { contactId: z.id })!
      await vi.waitFor(() => expect(send).toHaveBeenCalled())
      one.dbm.sqlite.close()

      vi.setSystemTime(START + 2 * DAY)
      const two = await boot(), again = vi.spyOn(two.provider.testProvider, 'send')
      expect(two.row(cut.id)).toMatchObject({ status: 'failed', reason: expect.stringMatching(/may have been sent/) })
      expect(two.sent(z.id)).toEqual([['Cut off', 'failed']])
      two.engine.tick(); await two.engine.workflowsSettled()
      expect(two.sent(a.id)).toEqual([['After the wait', 'sent']])
      expect(two.row(waiting.id).status).toBe('completed')
      expect(again).toHaveBeenCalledTimes(1)
      two.msgs.receiveMessage({ channel: 'sms', from: d.phone!, body: 'Hi', provider: 'practice', providerId: 'r1' }); await two.engine.workflowsSettled()
      expect(two.row(asking.id).status).toBe('completed')
      // Two noons went by: the one that already ran is not repeated, and the latest missed one runs once.
      two.clock.checkClock(); two.clock.checkClock(); await two.engine.workflowsSettled()
      expect(two.dbm.db.select().from(two.dbm.workflowRuns).where(eq(two.dbm.workflowRuns.workflowId, daily.id)).all()).toHaveLength(2)
      two.dbm.sqlite.close()
    } finally { process.env.CRM_DB_MEMORY = memory }
  })
})

// ---- Test mode, storage and routes ----

describe('test mode', () => {
  it('shows what every step would do and changes nothing', async () => {
    const send = vi.spyOn(testProvider, 'send'), c = person(), tag = resolveTag('vip').id, p = pipeline()
    const w = createWorkflow({ name: 'Draft', graph: { triggers: [t('customer_replied')], steps: [
      sms('Hi {{contact.first_name}}'), pause(3), s('add_tag_1', { tagIds: [tag] }),
      s('if_else_1', {}, [b('tagged', [s('add_note_1', { body: 'tag seen' })], { filters: { match: 'all', conditions: [{ field: 'contact.tag_ids', op: 'includes_any', value: [tag] }] } }), b('none')]),
      s('create_opportunity_1', { pipelineId: p.id, stageId: p.stages[0].id, name: 'New' }), s('webhook_1', { method: 'POST', url: 'https://example.com/x' }), sms('Ask', 2, { approve: true }), s('create_task_1', { title: 'T' }), s('go_to_1', { stepId: 'send_sms_1' }),
    ] } })
    const out = await testWorkflow(w.id, c.id)
    expect(out).toMatchObject({ status: 'completed', test: true })
    expect(out.logs.map(l => l.detail)).toEqual([
      'Would send this text: Hi Maya', 'Would wait until Sat 10:00 AM', 'Would add "vip"', 'Took "tagged"', 'Would add this note: tag seen', expect.stringMatching(/^Would add the opportunity "New"/), expect.stringMatching(/^Would send POST to https:\/\/example.com\/x/),
      'Would ask you before sending this text: Ask', expect.stringMatching(/^Would add the task "T"/), expect.stringMatching(/^Would go back to "Send text"/),
    ])
    expect(send).not.toHaveBeenCalled()
    expect([getContact(c.id).tags, listNotes({ contactId: c.id }), listTasks({ contactId: c.id }), listOpportunities({ contactId: c.id }), listMessages({ contactId: c.id }), listApprovals('pending')].map(x => x.length)).toEqual([0, 0, 0, 0, 0, 0])
    expect(getWorkflow(w.id).status).toBe('draft')
    expect(listSummaries().find(x => x.id === w.id)).toMatchObject({ totalRuns: 0 })
    expect(counts(w.id)).toEqual({})
  })
  it('tries out a single "Go to step" without calling its target deleted', async () => {
    const w = createWorkflow({ name: 'Jump', graph: { triggers: [t('manual')], steps: [sms('Hi'), s('go_to_1', { stepId: 'send_sms_1' }), s('go_to_2', { stepId: 'gone_1' })] } }), c = person()
    expect(await testWorkflow(w.id, c.id, 'go_to_1')).toMatchObject({ status: 'completed', logs: [{ detail: 'Would go to "Send text"' }] })
    expect(await testWorkflow(w.id, c.id, 'go_to_2')).toMatchObject({ status: 'failed', reason: 'The step it jumps to was deleted' })
  })
  it('has a safe answer for every step in the catalog', async () => {
    const send = vi.spyOn(testProvider, 'send'), c = person(), p = pipeline(), tagIds = [resolveTag('vip').id], other = make([pause(1)]), v = createValue({ name: `V${++n}`, value: 'before' })
    const agent = db.insert(agents).values({ name: 'Bot', instructions: 'x' } as any).returning().get()
    useFakeModel(async r => (r.schema ? { text: '', data: { reason: 'r', choice: 1, k: 'v' } } : { text: 'ai' }))
    const config: Record<string, any> = {
      send_sms: { body: 'x' }, ai_call: { prompt: 'x' }, send_email: { subject: 'x', html: '<p>x</p>' }, notify_me: { title: 'x' }, add_comment: { body: 'x' }, update_conversation: { action: 'close' }, ai_write: { prompt: 'x' }, ai_decide: { prompt: 'x' }, ai_extract: { input: 'x', fields: [{ key: 'k', label: 'K', saveTo: 'contact.city' }] }, ai_agent: { agentId: agent.id }, ai_research: { prompt: 'x' },
      add_tag: { tagIds }, remove_tag: { tagIds }, update_fields: { values: [{ field: 'contact.city', value: 'x' }] }, create_contact: { email: 'nobody@nowhere.example' }, add_note: { body: 'x' }, create_task: { title: 'x' }, set_dnd: { channel: 'all', on: true }, delete_contact: {},
      create_opportunity: { pipelineId: p.id, stageId: p.stages[0].id }, move_opportunity: { pipelineId: p.id, stageId: p.stages[1].id }, opportunity_status: { status: 'won' }, book_appointment: { calendarId, after: days(1) }, appointment_status_set: { status: 'confirmed' },
      wait: { mode: 'duration', duration: days(1) }, wait_reply: { timeout: days(1) }, wait_call: { timeout: days(1) }, wait_until: { filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'zz' }] }, timeout: days(1) }, goal: { event: 'replied', otherwise: 'wait' }, drip: { batch: 1, every: days(1) },
      go_to: { stepId: 'add_note_1' }, add_to_workflow: { workflowId: other.id }, remove_from_workflow: { scope: 'others' }, set_value: { operation: 'text', input: 'x' }, update_custom_value: { key: v.key, value: 'after' }, webhook: { method: 'POST', url: 'https://example.com' },
    }
    createOpportunity({ contactId: c.id, pipelineId: p.id, stageId: p.stages[0].id, name: 'Mine' }); bookAppointment({ calendarId, contactId: c.id, startAt: START + 9 * DAY }); await settled()
    const before = JSON.stringify([getContact(c.id), listOpportunities({ contactId: c.id }), findContact(c.id)])
    for (const def of STEPS) {
      const branches = def.branching === 'fixed' ? def.fixedBranches!.map(x => b(x.id)) : def.branching ? [b('a', [], { percent: 100, description: 'x', filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'x' }] } }), b('none', [], { percent: 0 })] : undefined
      const w = createWorkflow({ name: def.type, graph: { triggers: [t('manual')], steps: [s(`${def.type}_1`, config[def.type], branches), ...(def.type === 'add_note' ? [] : [s('add_note_1', { body: 'end' })])] } })
      expect((await testWorkflow(w.id, c.id)).status, def.type).toBe('completed')
    }
    await settled()
    expect(send).not.toHaveBeenCalled()
    expect(JSON.stringify([getContact(c.id), listOpportunities({ contactId: c.id }), findContact(c.id)])).toBe(before)
    expect([listNotes({ contactId: c.id }).length, listTasks({ contactId: c.id }).length, listValues().find(x => x.id === v.id)!.value, runsOf(other).length]).toEqual([0, 0, 'before', 0])
    expect(findContact(c.id)).not.toBeNull()
  })
})

describe('routes', () => {
  it('creates, edits, publishes, enrolls, reports and deletes', async () => {
    const c = person(), d = person({ dnd: { sms: true } }), graph: WorkflowGraph = { triggers: [t('manual')], steps: [sms('')] }
    const made = await req('POST', '', { name: 'Mine', graph })
    expect(made).toMatchObject({ status: 200, body: { status: 'draft', name: 'Mine' } })
    const id = made.body.id
    expect(await req('POST', `/${id}/publish`)).toMatchObject({ status: 422, body: { data: { problems: [{ stepId: 'send_sms_1', message: 'Send text: "Message" is empty' }] } } })
    await req('PATCH', `/${id}`, { graph: { ...graph, steps: [sms('Hi [fail]')] } })
    expect((await req('POST', `/${id}/publish`)).body.status).toBe('published')
    expect((await req('GET', '')).body[0]).toMatchObject({ id, hasUnpublishedChanges: false, totalRuns: 0 })
    add({ id }, c); add({ id }, d)
    await settled()
    const runs = (await req('GET', `/${id}/runs`)).body
    expect(runs.map((r: any) => r.status).sort()).toEqual(['completed', 'failed'])
    const failed = (await req('GET', `/${id}/runs?status=failed`)).body[0]
    expect(failed).toMatchObject({ contactName: expect.stringMatching(/^Maya/), stepName: 'Send text', workflowName: 'Mine' })
    expect((await req('GET', `/runs/${failed.id}`)).body.logs).toHaveLength(1)
    expect((await req('GET', `/${id}/counts`)).body).toEqual({ send_sms_1: { done: 0, waiting: 0, failed: 1 } })
    vi.spyOn(testProvider, 'send').mockResolvedValue({ providerId: 'ok' })
    expect((await req('POST', `/runs/${failed.id}/retry`)).body.status).toBe('completed')
    expect((await req('POST', `/runs/${failed.id}/retry`)).status).toBe(400)
    await req('PATCH', `/${id}`, { graph: { ...graph, steps: [pause(1)] } })
    expect((await req('GET', '')).body[0]).toMatchObject({ hasUnpublishedChanges: true, totalRuns: 2 })
    await req('POST', `/${id}/publish`); add({ id }, c); await settled()
    const waiting = (await req('GET', `/${id}/runs?status=waiting`)).body[0]
    expect((await req('POST', `/runs/${waiting.id}/stop`)).body).toEqual({ ok: true })
    expect((await req('GET', `/runs/${waiting.id}`)).body).toMatchObject({ status: 'removed', reason: 'You stopped it' })
    expect((await req('POST', `/${id}/test`, { contactId: c.id })).body).toMatchObject({ test: true, status: 'completed', logs: [{ detail: expect.stringMatching(/^Would wait/) }] })
    expect((await req('POST', `/${id}/duplicate`)).body).toMatchObject({ name: 'Mine copy', status: 'draft' })
    expect((await req('POST', `/${id}/unpublish`, { stopRuns: true })).body.status).toBe('draft')
    expect((await req('DELETE', `/${id}`)).body).toEqual({ ok: true })
    expect((await req('GET', `/${id}`)).status).toBe(404)
  })
  it('will not turn on a workflow with a condition that was left half made', async () => {
    const half = { match: 'all' as const, conditions: [{ field: 'contact.tag_ids', op: 'includes_all' as const, value: [] }] }
    const w = createWorkflow({ name: 'Half', graph: { triggers: [t('contact_created', {}, half)], steps: [s('if_else_1', {}, [b('Both', [], { filters: half }), b('none')]), s('wait_until_1', { filters: half, timeout: days(1) }, [b('met'), b('timeout')])] } })
    expect((await req('POST', `/${w.id}/publish`)).body.data.problems.map((p: any) => p.message)).toEqual(['Contact added: a condition has no value yet', 'If / else: a condition in "Both" has no value yet', 'Wait for condition: a condition has no value yet'])
  })
  it('will not turn on a workflow that points at something deleted', async () => {
    const tag = resolveTag('short lived'), w = createWorkflow({ name: 'X', graph: { triggers: [t('manual')], steps: [s('add_tag_1', { tagIds: [tag.id] })] } })
    deleteTag(tag.id)
    expect((await req('POST', `/${w.id}/publish`)).body.data.problems).toEqual([{ stepId: 'add_tag_1', message: 'Add tag: "Tags" uses something that was deleted' }])
  })
})

describe('templates', () => {
  it('are ready to turn on, apart from the review link only the owner knows', async () => {
    // The ones for a list of people need a mailbox and somebody on the list. What is in them is checked along with the screens.
    const ready = WORKFLOW_TEMPLATES.filter(x => !x.list)
    expect(ready.length).toBeGreaterThanOrEqual(9)
    for (const x of ready) {
      expect(findProblems(x.graph).map(p => p.message), x.key).toEqual(x.key === 'won_deal' ? ['Ask for a review, with your link: "Message" is empty'] : [])
      const w = createWorkflow({ name: x.name, graph: x.graph, settings: x.settings }), c = person()
      if (x.key !== 'won_deal') publish(w.id)
      const a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 3 * DAY }); void a
      if (x.key !== 'won_deal') expect((await testWorkflow(w.id, c.id)).status, x.key).toBe('completed')
      db.delete(workflows).run(); await settled()
    }
  })
  const live = (key: string) => { const x = WORKFLOW_TEMPLATES.find(y => y.key === key)!; return publish(createWorkflow({ name: x.name, graph: x.graph, settings: x.settings }).id) }
  it('the reminder template does not book again when only the length changes', async () => {
    live('appointment_reminders')
    const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: at(2026, 6, 15, 14) }); await settled()
    updateAppointment(a.id, { startAt: a.startAt, endAt: a.endAt + 15 * MIN }); await settled()
    expect(texts(c)).toHaveLength(1)
  })
  it('cancelling or moving by hand and pressing Undo changes nothing for the customer', async () => {
    undoWindow.ms = 60_000
    try {
      const w = live('appointment_reminders'), sorry = make([sms('Sorry you cancelled')], [t('appointment_status', { status: 'cancelled' })])
      const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: at(2026, 6, 15, 14) }); await settled()
      updateAppointment(a.id, { status: 'cancelled' }); await settled(); updateAppointment(a.id, { status: 'confirmed' })
      updateAppointment(a.id, { startAt: a.startAt + DAY, endAt: a.endAt + DAY }); await settled(); updateAppointment(a.id, { startAt: a.startAt, endAt: a.endAt }); await settled()
      expect(runsOf(w).map(r => r.status)).toEqual(['waiting'])
      expect([texts(c).length, runsOf(sorry).length]).toEqual([1, 0])
      undoWindow.ms = 20
      updateAppointment(a.id, { status: 'cancelled' })
      await new Promise(resolve => setTimeout(resolve, 60)); await settled()
      expect(runsOf(w)[0]).toMatchObject({ status: 'removed', reason: 'The appointment was cancelled' })
      expect(texts(c).at(-1)).toBe('Sorry you cancelled')
    } finally { undoWindow.ms = 0 }
  })
  it('keeps the reminder when it is due, or something else happens, before they press Undo', async () => {
    undoWindow.ms = 6_000
    try {
      const w = make([s('wait_1', { mode: 'appointment', direction: 'before', offset: days(1) }), sms('We meet at {{appointment.only_start_time}}')], [t('appointment_booked')])
      const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 5 * DAY }); await settled()
      updateAppointment(a.id, { startAt: a.startAt + 7 * DAY }); createNote({ contactId: c.id, body: 'x' }); await settled(); updateAppointment(a.id, { startAt: a.startAt })
      await later(6_000); expect(runsOf(w)[0]).toMatchObject({ status: 'waiting', resumeAt: START + 4 * DAY })
      vi.setSystemTime(START + 4 * DAY - 1_000); updateAppointment(a.id, { status: 'cancelled' }); await later(1_000); updateAppointment(a.id, { status: 'confirmed' })
      await later(6_000); expect(texts(c)).toEqual(['We meet at 10:00 AM'])
    } finally { undoWindow.ms = 0 }
  })
  it('the AI reply template drafts a new answer when they write again before the yes', async () => {
    const w = live('ai_reply'), c = person()
    let drafts = 0; useFakeModel(async () => ({ text: `Draft ${++drafts}` }))
    reply(c, 'Do you do kitchens?'); await settled(); await later(2 * MIN)
    await later(HOUR); reply(c, 'And bathrooms?'); await settled()
    expect(listApprovals('pending')).toEqual([])
    await later(2 * MIN)
    expect(runsOf(w).map(r => [r.status, r.reason])).toEqual([['removed', 'They wrote again'], ['waiting', null]])
    await approve(listApprovals('pending')[0].id); await settled()
    expect(texts(c)).toEqual(['Draft 2'])
  })
  it('keeps the old draft when they may not go through it again, it already wrote to them, or another run of theirs is in the way', async () => {
    const draft = sms('Draft', 2, { approve: true })
    const once = make([draft], [t('customer_replied')], { allowReentry: false }), long = make([sms('One moment'), draft], [t('customer_replied')]), c = person()
    reply(c); await settled(); vi.setSystemTime(Date.now() + HOUR); reply(c); await settled()
    expect([runsOf(once), runsOf(long)].map(all => all.map(r => r.status))).toEqual([['waiting'], ['waiting']])
    expect(texts(c)).toEqual(['One moment'])
    const both = make([draft], [t('customer_replied'), t('appointment_booked')]), d = person()
    reply(d); await settled(); bookAppointment({ calendarId, contactId: d.id, startAt: START + 5 * DAY }); await settled(); vi.setSystemTime(Date.now() + HOUR); reply(d); await settled()
    expect(runsOf(both).map(r => r.status)).toEqual(['waiting', 'waiting'])
  })
  it('the reminder template reminds a day and an hour before, at the new time', async () => {
    const x = WORKFLOW_TEMPLATES.find(y => y.key === 'appointment_reminders')!, w = createWorkflow({ name: x.name, graph: x.graph, settings: x.settings }); publish(w.id)
    const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: at(2026, 6, 15, 14) }); await settled()
    updateAppointment(a.id, { startAt: at(2026, 6, 16, 15), endAt: at(2026, 6, 16, 16) }); await settled()
    await goTo(at(2026, 6, 15, 14, 1)); expect(texts(c)).toHaveLength(2)
    await goTo(at(2026, 6, 15, 15)); expect(texts(c).at(-1)).toMatch(/we meet tomorrow at 3:00 PM/)
    await goTo(at(2026, 6, 16, 14)); expect(texts(c).at(-1)).toBe('See you at 3:00 PM, Maya!')
    expect(texts(c)).toHaveLength(4)
  })
})

describe('calls and how they went', () => {
  const callTask = s('create_task_1', { type: 'call', title: 'Call {{contact.name}}', due: days(1) }), path = (id: string, results: string[], ...steps: WorkflowStep[]) => b(id, steps, { filters: byResult(results) }), note = (body: string, i = 1) => s(`add_note_${i}`, { body })
  const flow = (...paths: WorkflowBranch[]) => [callTask, s('wait_call_1', { timeout: days(7) }, [...paths, b('none', [note('rest', 9)])])]
  /** A call made on another phone, and what the owner said about it. */
  const called = async (c: Contact, result?: string, more = {}) => { const k = logCall({ phone: c.phone!, contactId: c.id, direction: 'out', outcome: result, ...more }); await settled(); return k }
  const wrote = (c: Contact) => listNotes({ contactId: c.id }).map(x => x.body)
  it('puts them on the list of calls and goes on by how it went', async () => {
    const steps = flow(path('b_1', ['answered', 'meeting_booked'], note('reached {{steps.wait_call_1.result}}')), path('b_2', ['not_interested'], note('no', 2)))
    const [a, c, d] = [person(), person(), person()], runs = [await go(steps, a), await go(steps, c), await go(steps, d)]
    expect(listTasks({ contactId: a.id, done: false })).toMatchObject([{ type: 'call', title: `Call ${a.name}` }])
    expect(runs.map(r => [r.status, r.stepId])).toEqual(Array(3).fill(['waiting', 'wait_call_1']))
    vi.setSystemTime(START + HOUR)
    await called(a, 'meeting_booked'); await called(c, 'not_interested'); await called(d, 'do_not_call')
    expect([wrote(a), wrote(c), wrote(d)]).toEqual([['reached Meeting booked'], ['no'], ['rest']])
    expect(listTasks({ contactId: a.id, done: false })).toHaveLength(0)
  })
  it('waits for the next try after no answer, unless there is a path for that', async () => {
    const c = person(), d = person(), r = await go(flow(path('b_1', ['answered'], note('reached'))), c), q = await go(flow(path('b_1', ['no_answer'], note('nobody'))), d)
    await called(c, 'no_answer'); await called(d, 'no_answer')
    expect([run(r).status, wrote(c), wrote(d)]).toEqual(['waiting', [], ['nobody']])
    expect(run(q).status).toBe('completed')
    vi.setSystemTime(START + DAY)
    await called(c, 'answered')
    expect(wrote(c)).toEqual(['reached'])
  })
  it('goes on without a call when the time is up, or when the task is ticked off by hand', async () => {
    const c = person(), d = person()
    await go(flow(path('b_1', ['answered'], note('reached'))), c); await go(flow(path('b_1', ['answered'], note('reached'))), d)
    updateTask(listTasks({ contactId: d.id })[0].id, { completedAt: Date.now() }); await settled()
    expect([wrote(c), wrote(d)]).toEqual([[], ['rest']])
    await later(7 * DAY + MIN)
    expect(wrote(c)).toEqual(['rest'])
  })
  it('goes on with a call that was on the list already, also when that one is ticked off by hand', async () => {
    const steps = flow(path('b_1', ['answered'], note('reached'))), [c, d] = [person(), person()], [mine, yours] = [c, d].map(x => createTask({ title: 'Ask about the roof', type: 'call', contactId: x.id, dueAt: START }))
    vi.setSystemTime(START + MIN); const r = await go(steps, c); await go(steps, d)
    expect([listTasks({ contactId: c.id, done: false }).length, run(r).status]).toEqual([1, 'waiting'])
    updateTask(mine.id, { completedAt: Date.now() }); await settled(); expect(wrote(c)).toEqual(['rest'])
    await called(d, 'answered', { taskId: yours.id }); expect(wrote(d)).toEqual(['reached'])
  })
  it('does not count a call from before, and holds still while the result can be undone', async () => {
    const c = person()
    await called(c, 'answered'); vi.setSystemTime(START + MIN)
    const r = await go(flow(path('b_1', ['answered'], note('reached')), path('b_2', ['wrong_number'], note('wrong', 2))), c)
    expect(run(r).status).toBe('waiting')
    undoWindow.ms = 6_000
    try {
      const k = await called(c, 'answered')
      expect(wrote(c)).toEqual([])
      setResult(k.id, 'wrong_number'); await settled()
      releaseResults(); await settled(); await later(10_000)
      expect(wrote(c)).toEqual(['wrong'])
    } finally { undoWindow.ms = 0 }
  })
  it('never puts somebody on the list of calls twice', async () => {
    const c = person(), w = make([callTask]), other = make([callTask])
    add(w, c); add(other, c); await settled(); add(w, c); await settled()
    expect(listTasks({ contactId: c.id, done: false })).toHaveLength(1)
    // One that is planned for next month is another call.
    updateTask(listTasks({ contactId: c.id })[0].id, { dueAt: START + 30 * DAY })
    add(w, c); await settled(); add(w, c); await settled()
    expect(listTasks({ contactId: c.id, done: false })).toHaveLength(2)
  })
  it('starts when you pick one of the chosen results, once for each call, also when that is corrected later', async () => {
    const own = addResult('Asked for a quote', 'done'), w = make([note('started')], [t('call_ended', { status: 'picked', direction: 'out', results: ['meeting_booked', own.id] })]), c = person(), d = person(), e = person()
    const ended = make([note('ended', 2)], [t('call_ended', { status: '__any' })])
    const k = await called(c, 'answered'); await called(d, own.id); await called(e, 'meeting_booked', { direction: 'in' })
    expect([runsOf(w).map(r => r.contactId), runsOf(ended).length]).toEqual([[d.id], 3])
    setResult(k.id, 'meeting_booked'); await settled()
    expect(runsOf(w).map(r => r.contactId)).toEqual([d.id, c.id])
    setResult(k.id, 'no_answer'); await settled(); setResult(k.id, 'meeting_booked'); await settled()
    expect(runsOf(w)).toHaveLength(2)
    // The next call is another one.
    vi.setSystemTime(START + DAY); await called(c, 'meeting_booked')
    expect(runsOf(w)).toHaveLength(3)
    tested.triggers.add('call_ended')
  })
  it('says before it is turned on that a result it uses was removed, and keeps working after a new name', async () => {
    const own = addResult('Send a brochure', 'done'), name = (name: string, off = false) => saveResults(listResults().filter(r => !r.gone && (!off || r.id !== own.id)).map(r => (r.id === own.id ? { ...r, name } : r)))
    const w = createWorkflow({ name: 'Brochure', graph: { triggers: [t('call_ended', { status: 'picked', results: [own.id] })], steps: flow(path('b_1', [own.id])) } })
    name('Mail a brochure')
    expect(checkWorkflow(w.id).problems).toEqual([])
    // Hidden, nobody can pick it any more, and only this automation is named.
    make([note('x')], [t('call_ended', { status: '__any' })]); const hide = (off: boolean) => saveResults(listResults().filter(r => !r.gone).map(r => (r.id === own.id ? { ...r, off } : r))).usedBy
    expect([hide(true), hide(true), hide(false)]).toEqual([['Brochure'], [], []])
    expect(name('', true).usedBy).toContain('Brochure')
    expect(checkWorkflow(w.id).problems.map(p => p.message)).toEqual(['Call ended: "Any of these results" uses something that was deleted', 'Wait for the call: "b_1" is for a call result that was removed. Pick another one'])
    expect(listResults().find(r => r.id === own.id)).toMatchObject({ gone: true, name: 'Mail a brochure' })
  })
  it('skips an AI call without consent, dry-runs cleanly, and practices in practice mode', async () => {
    const c = person()
    setSetting('practice_mode', false)
    const skipped = await go([s('ai_call_1', { prompt: 'Check in with {{contact.first_name}}' })], c)
    expect(skipped.status).toBe('completed')
    expect(lines(skipped)[0]).toContain('agree to AI calls')
    noteAiCallConsent(c.id, { how: 'you', phone: c.phone!, agreed: true, note: 'Agreed on call' })
    const w = createWorkflow({ name: 'AI Call', graph: { triggers: [t('manual')], steps: [s('ai_call_1', { prompt: 'Check in with {{contact.first_name}}' })] } })
    const dry = await testWorkflow(w.id, c.id)
    expect(dry).toMatchObject({ status: 'completed', test: true, logs: [{ detail: 'Would have Bluebox call Maya: Check in with Maya' }] })
    setSetting('practice_mode', true)
    const practiced = await go([s('ai_call_1', { prompt: 'Check in with {{contact.first_name}}' })], c)
    expect(practiced.status).toBe('completed')
    expect(lines(practiced)[0]).toBe('Practiced AI call to Maya: Check in with Maya')
  })
})

it('nothing in the catalog went untested', () => {
  expect(STEPS.map(x => x.type).filter(x => !tested.steps.has(x))).toEqual([])
  expect(TRIGGERS.map(x => x.type).filter(x => !tested.triggers.has(x))).toEqual([])
})
