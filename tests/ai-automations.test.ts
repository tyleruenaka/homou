import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowGraph } from '../shared/types.ts'
import { WORKFLOW_TEMPLATES } from '../shared/workflow-templates.ts'
import { emailFields, emailSteps, eachStep, findProblems, fromEmails, stepDef, threadOf, wordingsOf } from '../shared/workflows.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { approve, listApprovals } from '../server/ai/approvals.ts'
import { startChat } from '../server/ai/chat.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { writeEmail } from '../server/ai/email-write.ts'
import { startAi } from '../server/ai/index.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { lookAt } from '../server/ai/screen.ts'
import { graphText } from '../server/ai/tools-workflows.ts'
import { draftWorkflow } from '../server/ai/workflow-draft.ts'
import { eq } from 'drizzle-orm'
import { aiRuns, approvals, db, mailboxes, workflowPeople, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { removeAccount, saveAccount } from '../server/services/accounts.ts'
import { emit, eventsSettled } from '../server/lib/bus.ts'
import { createContact } from '../server/services/contacts.ts'
import { toPlain } from '../server/services/email-text.ts'
import { receiveMessage } from '../server/services/messages.ts'
import { tagMany } from '../server/services/tags.ts'
import { startWorkflows } from '../server/workflows/index.ts'
import { createWorkflow, listSummaries, publish, saveWorkflow, testWorkflow } from '../server/workflows/store.ts'
import { getWorkflow } from '../server/workflows/runs.ts'

vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
/** Stands in for Claude: every answer in turn, and the last one for the rest. */
let asked: ModelRequest[] = []
const claude = (...answers: (string | object)[]) => { asked = []; useFakeModel(async r => { const a = answers[Math.min(asked.push(r), answers.length) - 1]; return r.schema ? { text: '', data: a } : { text: typeof a === 'string' ? a : JSON.stringify(a) } }) }
const tool = (name: string) => TOOLS.find(t => t.name === name)!
/** What a tool says when Claude calls it. */
const use = async (name: string, args: Record<string, unknown>) => { const t = tool(name), a = t.input.parse(args); return [t.title(a), await t.run(a), !!t.careful?.(a)] as const }
/** The owner asks, and Claude calls these tools one after the other. */
async function chat(message: string, ...calls: [name: string, args: Record<string, unknown>][]) {
  const said: string[] = []
  useFakeModel(async r => { if (!r.tools?.length) return { text: 'A title' }; const own = (n: string) => r.tools!.find(t => t.name === n); for (const [name, input] of calls) said.push(own(name) ? (await own(name)!.run(input)).text : (await own('use_tool')!.run({ name, input })).text); return { text: 'Done.' } })
  await startChat({ message }).finished
  return said
}
const box = (email: string) => db.insert(mailboxes).values({ id: `box-${email}`, email }).onConflictDoNothing().returning().get()?.id ?? `box-${email}`
const list = (name: string, graph: WorkflowGraph = { triggers: [], steps: fromEmails([{ waitDays: 0, wordings: [{ subject: 'front desk', html: '<p>Hi</p>' }] }]) }) => createWorkflow({ name, list: true, graph })
const mails = (id: string) => emailSteps(getWorkflow(id).draft).map(e => ({ id: e.step.id, thread: e.step.config.thread, words: wordingsOf(e.step).map(w => [w.id, w.subject, toPlain(w.html).trim()]) }))
const order = (g: WorkflowGraph) => { const out: string[] = []; eachStep(g.steps, s => { out.push(s.id) }); return out }

beforeAll(() => { seed(); startAi(); startWorkflows() })
beforeEach(async () => { await eventsSettled(); db.delete(approvals).run(); db.delete(aiRuns).run(); db.delete(workflows).run(); saveAiSettings({ mode: 'signin', paused: false, monthlyCapUsd: 20, problem: null }) })

const FOUNDERS = {
  name: 'Startup founders', list: true, notes: '', settings: {}, triggers: [], steps: [
    { id: 'first', type: 'send_email', config: { thread: 'reply', subject: 'your next hire', html: '<p>Hi {{contact.first_name | there}},</p><p>Who answers the phone?</p>' } },
    { id: 'wait_1', type: 'wait', config: { mode: 'duration', duration: { amount: 2, unit: 'days' } } },
    { id: 'if_else_1', type: 'if_else', config: {}, branches: [{ id: 'yes', name: 'Yes', filters: { match: 'all', conditions: [{ field: 'emails.first.opened', op: 'is_true' }] }, steps: [{ id: 'create_task_1', type: 'create_task', config: { title: 'Call {{contact.name}}', type: 'call' } }] }, { id: 'none', name: 'No', steps: [{ id: 'send_email_7', type: 'send_email', config: { thread: 'reply', html: '<p>Still open?</p>' } }] }] },
  ],
}

describe('an automation from a sentence', () => {
  it('makes a list one out of "Email 400 startup founders, call the ones who open it"', async () => {
    claude(FOUNDERS)
    const d = await draftWorkflow({ prompt: 'Email 400 startup founders, call the ones who open it' })
    expect(asked).toHaveLength(1)
    expect([d.list, d.notes, findProblems(d.graph)]).toEqual([true, '', []])
    // The first email answers nothing, the condition follows the email to its new id, and opens are counted.
    expect(order(d.graph)).toEqual(['send_email_1', 'wait_1', 'if_else_1', 'create_task_1', 'send_email_7'])
    expect([d.graph.steps[0].config.thread, d.graph.steps[2].branches![1].steps[0].config.thread]).toEqual(['new', 'reply'])
    expect(d.graph.steps[2].branches![0].filters!.conditions).toEqual([{ field: 'emails.send_email_1.opened', op: 'is_true' }])
    expect(d.settings).toEqual({ email: { textOnly: 'off', trackOpens: true } })
    const w = createWorkflow({ name: d.name, graph: d.graph, settings: d.settings, list: true })
    expect(w.settings).toMatchObject({ stopOnResponse: true, allowReentry: false, email: { trackOpens: true, textOnly: 'off', optOut: 'line' }, sending: { dailyLimit: 100 } })
    // The rules for cold email and what an email can be asked about are part of what Claude is told.
    expect(asked[0].system).toContain('50 to 100 words'); expect(asked[0].system).toContain('.opened'); expect(asked[0].prompt).toContain('emails.<step id>.opened')
  })
  it('asks again when a path looks at an email that is not there, or at one nobody can have opened yet', async () => {
    const [mail, , fork] = FOUNDERS.steps, about = (field: string) => ({ ...fork, branches: [{ ...fork.branches![0], filters: { match: 'all', conditions: [{ field, op: 'is_true' }] } }, fork.branches![1]] })
    claude({ ...FOUNDERS, steps: [mail, about('emails.first.opened')] }, { ...FOUNDERS, steps: [mail, FOUNDERS.steps[1], about('emails.other.opened')] })
    const d = await draftWorkflow({ prompt: 'x' })
    expect(asked[1].prompt).toContain('put a wait between send_email_1 and this step')
    // Still wrong the second time: it is left open for the owner and does not point at nothing.
    expect(d.graph.steps[2].branches![0].filters!.conditions).toEqual([])
    expect(d.notes).toContain('say who goes to "Yes"')
  })
  it('keeps what is asked for about the whole of it, and says when that makes no sense', async () => {
    const mail = FOUNDERS.steps[0]
    claude({ ...FOUNDERS, steps: [mail], settings: { sending: { dailyLimit: 'fifty' } } }, { ...FOUNDERS, steps: [mail], settings: { sending: { dailyLimit: 50, windows: [{ days: ['mon'], start: '09:00', end: '11:00' }] }, allowReentry: false } })
    expect((await draftWorkflow({ prompt: 'x' })).settings).toEqual({ allowReentry: false, sending: { dailyLimit: 50, windows: [{ days: ['mon'], start: '09:00', end: '11:00' }] } })
    expect(asked[1].prompt).toContain('settings.sending.dailyLimit')
    // Something that starts by itself for one person is never slowed down.
    claude({ ...FOUNDERS, list: false, triggers: [{ type: 'contact_created' }], steps: [mail], settings: { sending: { dailyLimit: 50 }, stopOnResponse: true } })
    expect(await draftWorkflow({ prompt: 'x' })).toMatchObject({ list: false, settings: { stopOnResponse: true } })
  })
  it('changes one without touching ids, threads and what Claude does not know about', async () => {
    const [mail] = fromEmails([{ waitDays: 0, wordings: [{ id: 'k', subject: 'one', html: '<p>One</p>' }, { id: 'b', subject: 'two', html: '<p>Two</p>' }] }]), old = { ...mail, id: 'send_email_2', config: { subject: 'Old way', html: '<p>Old</p>', mailboxId: 'm1', track: 'opens' } }
    const seen = { ...mail, config: { thread: 'new', subject: 'one', html: '<p>One, but shorter</p>', others: [{ id: 'b', subject: 'two', html: '<p>Two</p>' }, { subject: 'three', html: '<p>Three</p>' }] } }
    claude({ name: 'x', notes: '', triggers: [], steps: [seen, { id: 'send_email_2', type: 'send_email', config: { subject: 'Old way', html: '<p>Old</p>' } }] })
    const d = await draftWorkflow({ prompt: 'Shorter', graph: { triggers: [], steps: [mail, old] }, list: true })
    expect(asked[0].prompt).toContain('as it is now, for a list of people')
    expect(wordingsOf(d.graph.steps[0]).map(w => [w.id, w.subject])).toEqual([['k', 'one'], ['b', 'two'], [expect.stringMatching(/^w_/), 'three']])
    // An email from before there were threads goes out the way it always did.
    expect(d.graph.steps[1].config).toEqual({ subject: 'Old way', html: '<p>Old</p>', approve: false, mailboxId: 'm1', track: 'opens' })
    // Wording A was taken out, so B moved up. It is still B in the numbers.
    claude({ name: 'x', notes: '', triggers: [], steps: [{ ...mail, config: { thread: 'new', subject: 'two', html: '<p>Two</p>' } }] })
    expect(wordingsOf((await draftWorkflow({ prompt: 'Drop the first', graph: { triggers: [], steps: [mail] } })).graph.steps[0]).map(w => w.id)).toEqual(['b'])
  })
})

describe('research from a sentence', () => {
  it('takes accounts by name, says which one is not there, and calls them by name afterwards', async () => {
    const LINKED = { id: 'account-linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com' }
    saveAccount(LINKED)
    claude({ name: 'Look up', list: false, notes: '', settings: {}, triggers: [{ type: 'contact_created' }], steps: [{ id: 'ai_research_1', type: 'ai_research', config: { prompt: 'Find out what they do', accounts: ['linkedin', 'Instagram'], depth: 'deepest' } }] })
    const { graph } = await draftWorkflow({ prompt: 'Look up every new contact on LinkedIn and Instagram' })
    expect(graph.steps[0].config).toEqual({ prompt: 'Find out what they do', accounts: [LINKED.id], goOn: true, depth: 'normal', model: 'fast', includeKnowledge: true })
    expect(asked[1].prompt).toContain('There is no account called "Instagram"')
    expect(asked[0].prompt).toContain('Accounts AI research can use: LinkedIn')
    expect(graphText(graph)).toContain('Accounts it can use: LinkedIn'); expect(graphText(graph)).not.toContain(LINKED.id)
    removeAccount(LINKED.id)
  })
})

describe('one email from a sentence', () => {
  it('knows what came before, leaves out the subject of a reply and keeps the ids', async () => {
    const w = list('Dentists', { triggers: [], steps: fromEmails([{ waitDays: 0, wordings: [{ subject: 'front desk', html: '<p>Who answers after six?</p>' }] }, { waitDays: 3, thread: 'reply', wordings: [{ id: 'q', subject: 'kept', html: '<p>Bump</p>' }] }]) })
    claude({ wordings: [{ subject: 'ignored', body: 'Hi there,\n\nA & B?' }, { subject: '', body: 'Another one' }, { subject: '', body: '  ' }] })
    const { wordings } = await writeEmail({ workflowId: w.id, stepId: 'send_email_2', prompt: 'Two ideas' })
    expect(wordings).toEqual([{ id: 'q', subject: 'kept', html: '<p>Hi there,</p><p>A &amp; B?</p>' }, { id: expect.stringMatching(/^w_/), subject: '', html: '<p>Another one</p>' }])
    expect(asked[0].prompt).toContain('Who answers after six?'); expect(asked[0].prompt).toContain('answers Email 1'); expect(asked[0].prompt).toContain('Bump'); expect(asked[0].system).toContain('do not know the owner yet')
    expect(mails(w.id)[1].words).toEqual([['q', 'kept', 'Bump']])
    // One that starts by itself is not a cold email.
    const greet = createWorkflow({ name: 'Greet', graph: { triggers: [{ id: 't_1', type: 'contact_created', config: {} }], steps: fromEmails([{ waitDays: 0, wordings: [{ subject: '', html: '' }] }]) } })
    claude({ wordings: [{ subject: ' Welcome ', body: 'Hello' }] })
    expect((await writeEmail({ workflowId: greet.id, stepId: 'send_email_1', prompt: 'Say hello' })).wordings[0].subject).toBe('Welcome')
    expect(asked[0].system).not.toContain('do not know the owner yet'); expect(asked[0].prompt).toContain('When a new contact is added')
    await expect(writeEmail({ workflowId: greet.id, stepId: 'gone', prompt: 'x' })).rejects.toThrow('deleted')
  })
})

describe('emails word for word', () => {
  it('makes a campaign, and later emails are replies unless they have a subject of their own', async () => {
    const [title, said] = await use('write_emails', { name: 'Clinics', emails: [{ wordings: [{ subject: 'after six', body: 'Hi' }, { subject: 'late calls', body: 'Hello' }] }, { waitDays: 3, wordings: [{ subject: 'Re: after six', body: 'Bump' }] }, { wordings: [{ subject: 'one more idea', body: 'New' }] }] })
    const w = listSummaries()[0]
    expect([title, w.name, w.status, w.campaign]).toEqual(['Make the email campaign "Clinics" with 3 emails', 'Clinics', 'draft', true])
    expect(said).toContain(`[Clinics](/workflows/${w.id})`)
    expect(mails(w.id).map(m => [m.thread, m.words[0][1], m.words.length])).toEqual([['new', 'after six', 2], ['reply', '', 1], ['new', 'one more idea', 1]])
    expect(order(w.draft)).toEqual(['send_email_1', 'wait_1', 'send_email_2', 'wait_2', 'send_email_3'])
    expect(w.draft.steps[1].config.duration).toEqual({ amount: 3, unit: 'days' })
  })
  it('changes them in place: ids, formatting, files and paths stay', async () => {
    const steps = fromEmails([{ waitDays: 0, wordings: [{ id: 'x', subject: 'one', html: '<p>Hi <b>there</b></p><p>Bye</p>' }] }, { waitDays: 2, wordings: [{ subject: '', html: '<p>Two</p>' }] }, { waitDays: 4, wordings: [{ subject: '', html: '<p>Three</p>' }] }])
    Object.assign(steps[0].config, { fileIds: ['f1'], cc: 'a@example.com' })
    const w = list('Three', { triggers: [], steps })
    await use('write_emails', { workflowId: 'three', emails: [{ wordings: [{ subject: 'uno', body: 'Hi there\n\nBye' }] }, { waitDays: 5, wordings: [{ body: 'Dos' }] }] })
    expect(mails(w.id)).toEqual([{ id: 'send_email_1', thread: 'new', words: [['x', 'uno', 'Hi there\n\nBye']] }, { id: 'send_email_2', thread: 'reply', words: [['a', '', 'Dos']] }])
    const now = getWorkflow(w.id).draft
    expect(now.steps[0].config).toMatchObject({ html: '<p>Hi <b>there</b></p><p>Bye</p>', fileIds: ['f1'], cc: 'a@example.com' })
    expect([order(now), now.steps[1].config.duration]).toEqual([['send_email_1', 'wait_1', 'send_email_2'], { amount: 5, unit: 'days' }])
    // One more goes below the others, above an end.
    saveWorkflow(w.id, { graph: { ...now, steps: [...now.steps, { id: 'end_1', type: 'end', config: {} }] } })
    await use('write_emails', { workflowId: w.id, emails: [{ wordings: [{ body: 'Hi there' }] }, { wordings: [{ body: 'Dos' }] }, { waitDays: 7, wordings: [{ body: 'Bye' }] }] })
    expect(order(getWorkflow(w.id).draft)).toEqual(['send_email_1', 'wait_1', 'send_email_2', 'wait_2', 'send_email_3', 'end_1'])
    expect(mails(w.id)[0].words[0][1]).toBe('uno')
  })
  it('leaves emails on paths alone and says so', async () => {
    claude(FOUNDERS)
    const { graph } = await draftWorkflow({ prompt: 'x' }), w = list('Paths', graph)
    const [, said] = await use('write_emails', { workflowId: w.id, emails: [{ wordings: [{ subject: 'new words', body: 'Hey' }] }] })
    expect(said).toContain('has paths, so the email that was not given is still there')
    expect(mails(w.id).map(m => m.words[0][2])).toEqual(['Hey', 'Still open?'])
  })
  it('asks first when it is on', async () => {
    const w = list('Live')
    expect((await use('write_emails', { workflowId: w.id, emails: [{ wordings: [{ body: 'x' }] }] }))[2]).toBe(false)
    db.update(workflows).set({ status: 'published' }).run()
    const said = await chat('Make the first email of Live shorter', ['write_emails', { workflowId: w.id, emails: [{ wordings: [{ subject: 's', body: 'Short' }] }] }], ['set_workflow_settings', { workflowId: w.id, settings: { sending: { dailyLimit: 20 } } }])
    expect(said.every(s => s.includes('Not done yet'))).toBe(true)
    expect(listApprovals('pending').map(a => a.title).sort()).toEqual(['Change the emails of "Live": 1 email', 'Change the settings of "Live": at most 20 emails a day'])
    expect(mails(w.id)[0].words[0][2]).toBe('x')
  })
})

describe('settings in words', () => {
  it('takes mailboxes by address and refuses shares that do not add up', async () => {
    const [a, b] = [box('a@acme.test'), box('b@acme.test')], w = list('Shares'), set = (email: object) => use('set_workflow_settings', { workflowId: w.id, settings: { email } })
    const [title] = await set({ mailboxes: ['a@acme.test', 'B@acme.test'], shares: { 'a@acme.test': 60, 'b@acme.test': 40 } })
    expect(title).toContain('emails go out from a@acme.test, b@acme.test; shared as a@acme.test 60%, b@acme.test 40%')
    expect(getWorkflow(w.id).settings.email).toMatchObject({ mailboxes: [a, b], shares: { [a]: 60, [b]: 40 } })
    await expect(set({ shares: { 'a@acme.test': 60, 'b@acme.test': 30 } })).rejects.toThrow('add up to 90, not 100')
    await expect(set({ mailboxes: ['a@acme.test'], shares: { 'a@acme.test': 60, 'b@acme.test': 40 } })).rejects.toThrow('exactly the mailboxes')
    await expect(set({ mailboxes: ['c@acme.test'] })).rejects.toThrow('There is no mailbox called "c@acme.test"')
    expect(getWorkflow(w.id).settings.email!.shares).toEqual({ [a]: 60, [b]: 40 })
  })
  it('has words for every setting there is', async () => {
    const w = list('All'), { email, sending, ...own } = getWorkflow(w.id).settings
    const { sharesSince: _s, ...mail } = email!, said = (await use('set_workflow_settings', { workflowId: w.id, settings: { ...own, window: null, email: mail, sending } }))[0]
    expect(said.split('; ')).toHaveLength(Object.keys({ ...own, window: 1 }).length + Object.keys(mail).length + Object.keys(sending!).length)
  })
})

describe('switching', () => {
  it('always asks before it goes on, and never before it pauses', async () => {
    const w = createWorkflow({ name: 'Go', graph: { triggers: [], steps: [{ id: 'send_sms_1', type: 'send_sms', config: { body: 'Hi' } }] } })
    const said = await chat('Turn on Go, pause it', ['switch_workflow', { workflowId: 'go', to: 'on' }], ['switch_workflow', { workflowId: 'go', to: 'pause' }])
    expect(said[0]).toContain('Not done yet'); expect(said[1]).toContain('was not on')
    expect([listApprovals('pending').map(a => a.title), getWorkflow(w.id).status]).toEqual([['Turn on "Go"'], 'draft'])
    await approve(listApprovals('pending')[0].id)
    expect(getWorkflow(w.id).status).toBe('published')
    expect((await use('switch_workflow', { workflowId: w.id, to: 'pause' }))[1]).toContain('is paused')
    expect((await use('switch_workflow', { workflowId: w.id, to: 'on' })).slice(0, 1)).toEqual(['Carry on with "Go"'])
  })
})

describe('what Claude reads about them', () => {
  it('has the emails, threads, paths and no secrets', () => {
    const g: WorkflowGraph = { triggers: [], steps: [...fromEmails([{ waitDays: 0, wordings: [{ subject: 'one', html: '<p>First</p><p>More</p>' }, { subject: 'two', html: '<p>Second</p>' }] }, { waitDays: 2, wordings: [{ subject: '', html: '<p>Third</p>' }] }]),
      { id: 'if_else_1', type: 'if_else', config: {}, branches: [{ id: 'b_1', name: 'Yes', filters: { match: 'all', conditions: [{ field: 'emails.send_email_1.opened', op: 'is_true' }] }, steps: [] }, { id: 'none', name: 'No', steps: [{ id: 'webhook_1', type: 'webhook', config: { url: 'https://x.test', headers: [{ key: 'Authorization', value: 'sk_SECRET' }] } }] }] }] }
    const said = graphText(g, { list: true, off: ['send_email_1/b'] })
    for (const part of ['A list of people', 'Email 1 (send_email_1)', 'First\n   \n   More', 'Wording B, switched off. Subject: two', 'Second', 'A reply in the same thread', 'Path "Yes", if They opened Email 1']) expect(said).toContain(part)
    expect(said).not.toContain('SECRET')
  })
  it('never makes a screen longer than 6,000 letters', () => {
    const long = 'word '.repeat(400), w = list('Long', { triggers: [], steps: fromEmails(Array.from({ length: 8 }, (_, i) => ({ waitDays: 2, wordings: [{ subject: `s${i}`, html: `<p>${long}</p>` }] }))) })
    for (let i = 0; i < 60; i++) createWorkflow({ name: `Number ${i} ${'x'.repeat(80)}` })
    for (const at of ['', '?tab=email-stats', '?tab=mailboxes', '?tab=never-email', '/new', `/${w.id}`, `/${w.id}?tab=settings`]) { const s = lookAt(`/workflows${at}`); expect([at, s.text.length > 40, s.text.length < 6_100]).toEqual([at, true, true]) }
    expect(lookAt(`/workflows/${w.id}`).text).toContain('Email 8')
  })
})

describe('putting people in and taking them out', () => {
  const names = (id: string) => db.select({ id: workflowPeople.contactId }).from(workflowPeople).where(eq(workflowPeople.workflowId, id)).all().length
  let n = 0
  const person = (name: string, more: object = {}) => createContact({ name, email: `${name.toLowerCase().replace(/\W/g, '.')}.${++n}@example.org`, phone: `+1415777${3000 + n}`, ...more })
  it('adds everyone with a tag, cold leads too, and says who was left out and why', async () => {
    const w = list('Outreach'), [a, b, c] = [person('Ada Low'), person('Ben Cold', { type: 'cold' }), person('No Mail', { email: null })]
    tagMany([a.id, b.id, c.id], 'dentist', true)
    const [title, said] = await use('add_people_to_workflow', { workflowId: 'outreach', tag: 'Dentist' })
    expect(title).toBe('Add everyone tagged "Dentist" (3) to the automation "Outreach"')
    expect(said).toMatch(/^2 people added to \[Outreach\].*Left out: 1 no email address/)
    expect(said).toContain('start when it is switched on')
    expect(names(w.id)).toBe(2)
    await expect(use('add_people_to_workflow', { workflowId: w.id, tag: 'nobody has this' })).rejects.toThrow('There is no tag')
  })
  it('asks the owner once about addresses nobody could check', async () => {
    const w = list('Unsure'), all = [person('Ok One', { emailStatus: 'valid' }), person('Catch All', { emailStatus: 'catch_all' })].map(x => x.id)
    expect((await use('add_people_to_workflow', { workflowId: w.id, contactIds: all }))[1]).toMatch(/Nobody was added yet\. 1: catch-all/)
    expect(names(w.id)).toBe(0)
    expect((await use('add_people_to_workflow', { workflowId: w.id, contactIds: all, unsure: 'leave_out' }))[1]).toContain('1 person added')
    expect(names(w.id)).toBe(1)
  })
  it('adds one, takes them out again, and labels what they answered', async () => {
    const w = list('One by one'), c = person('Cleo Park')
    expect((await use('add_to_workflow', { workflowId: 'One by one', contactId: c.id })).slice(0, 2)).toEqual(['Add Cleo Park to the automation "One by one"', expect.stringContaining('Added to [One by one]')])
    expect((await use('add_to_workflow', { workflowId: w.id, contactId: c.id }))[1]).toContain('Not added')
    expect((await use('label_answer', { contactId: c.id, interest: 'interested' })).slice(0, 2)).toEqual(['Mark Cleo Park as "interested"', 'Labelled'])
    expect((await use('get_workflow', { workflowId: w.id }))[1]).toContain('Email 1')
    expect(lookAt(`/workflows/${w.id}?tab=people`).text).toContain('Cleo Park')
    expect((await use('remove_from_workflow', { workflowId: w.id, contactId: c.id }))[1]).toBe('Removed')
    expect((await use('remove_from_workflow', { workflowId: w.id, contactId: c.id }))[1]).toBe('They were not in it')
  })
  it('reads the numbers of one and of all', async () => {
    const w = list('Counted')
    expect((await use('workflow_stats', { workflowId: w.id }))[1]).toContain('People:')
    expect((await use('workflow_stats', { range: '30d' }))[1]).toMatch(/All email campaigns, 20.* to 20/)
    await expect(use('workflow_stats', { range: 'whenever' })).rejects.toThrow('is not a range')
    expect((await use('list_workflows', {}))[1]).toContain('[Counted]')
  })
})

describe('ready-made ones', () => {
  it('are complete, apart from the review link only the owner knows', () => {
    expect(WORKFLOW_TEMPLATES.filter(t => !t.more).map(t => t.name)).toEqual(['Cold email, 3 steps', 'Cold email and calls', 'New lead greeting', 'Booking reminders', 'Answer campaign replies', 'Win back old customers'])
    expect(new Set(WORKFLOW_TEMPLATES.map(t => t.key)).size).toBe(WORKFLOW_TEMPLATES.length)
    for (const t of WORKFLOW_TEMPLATES) {
      expect([t.key, findProblems(t.graph).map(p => p.message)]).toEqual([t.key, t.key === 'won_deal' ? ['Ask for a review, with your link: "Message" is empty'] : []])
      // Later emails really are replies, and a path never looks at an email that is not there.
      for (const { step } of emailSteps(t.graph)) expect([t.key, step.id, step.config.thread]).toEqual([t.key, step.id, threadOf(t.graph, step)])
      eachStep(t.graph.steps, s => { expect(stepDef(s.type)).toBeTruthy(); for (const b of s.branches ?? []) for (const c of b.filters?.conditions ?? []) if (c.field.startsWith('emails.')) expect(emailFields(t.graph, s.id).map(f => f.path)).toContain(c.field) })
      expect([t.key, !!t.list]).toEqual([t.key, !t.graph.triggers.length])
    }
  })
  it('get the settings they need', async () => {
    const make = (key: string) => { const { name, graph, settings, list } = WORKFLOW_TEMPLATES.find(t => t.key === key)!; return createWorkflow({ name, graph, settings, list }) }
    expect(make('cold_calls').settings).toMatchObject({ stopOnResponse: true, sending: { includeCustomers: false }, email: { trackOpens: true, textOnly: 'off', optOut: 'line' } })
    // Old customers would be left out of a cold one.
    expect(make('win_back').settings).toMatchObject({ sending: { includeCustomers: true }, email: { mailboxes: [] } })
    expect(make('new_lead').settings).toMatchObject({ stopOnResponse: true, allowReentry: false }); expect(make('new_lead').settings.sending ?? null).toBeNull()
    claude('Sure, happy to help.')
    const c = createContact({ name: 'Tess Ray', email: 'tess@example.org', phone: '+14155550173' })
    for (const t of WORKFLOW_TEMPLATES.filter(x => x.key !== 'won_deal')) expect([t.key, (await testWorkflow(make(t.key).id, c.id)).status]).toEqual([t.key, 'completed'])
  })
  it('answers a campaign reply in the conversation it came from, after a yes', async () => {
    const { name, graph, settings } = WORKFLOW_TEMPLATES.find(t => t.key === 'campaign_answers')!, from = list('Dentists'), w = publish(createWorkflow({ name, graph, settings }).id)
    const c = createContact({ name: 'Rita Moss', email: 'rita@example.org' })
    claude('We can. Does Tuesday work?')
    const m = await receiveMessage({ channel: 'email', from: 'rita@example.org', subject: 'Re: front desk', body: 'Can you do nights?', provider: 'gmail', providerId: 'g-rita', threadId: 'thread-rita' })
    emit('email.replied', { contactId: c.id, messageId: m!.id, data: { workflowId: from.id } })
    await vi.waitFor(() => expect(listApprovals('pending').map(a => a.workflow?.id)).toEqual([w.id]), 3000)
    const [ask] = listApprovals('pending')
    expect(ask.args).toMatchObject({ contactId: c.id, subject: 'Re: front desk', html: expect.stringContaining('Does Tuesday work?') })
    expect(ask.args.threadId).toBe('thread-rita')
  })
})
