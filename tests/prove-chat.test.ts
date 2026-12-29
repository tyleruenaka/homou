import Anthropic from '@anthropic-ai/sdk'
import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveAgent } from '../server/ai/agents.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { app } from '../server/app.ts'
import { approve, listApprovals } from '../server/ai/approvals.ts'
import { getThread, startChat } from '../server/ai/chat.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { startAi } from '../server/ai/index.ts'
import { fromEmails } from '../shared/workflows.ts'
import { ClaudeProblem, keyProblem, type ModelRequest } from '../server/ai/models.ts'
import { isGone, lookAt } from '../server/ai/screen.ts'
import { graphText } from '../server/ai/tools-workflows.ts'
import { activities, aiRuns, approvals, db, emailEvents, messages, workflowRuns } from '../server/db/index.ts'
import { addSampleData } from '../server/db/sample.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled } from '../server/lib/bus.ts'
import { getAccount } from '../server/lib/settings.ts'
import { freeSlots, listAppointments, listCalendars } from '../server/services/calendars.ts'
import { createCompany, queryCompanies } from '../server/services/companies.ts'
import { createContact, listContacts } from '../server/services/contacts.ts'
import { ensureConversation, listConversations, listScheduled } from '../server/services/conversations.ts'
import { reportAll } from '../server/services/email-report.ts'
import { listValues } from '../server/services/fields.ts'
import { saveFile } from '../server/services/files.ts'
import { catalogInfo, runQuery } from '../server/services/metrics.ts'
import { listOpportunities } from '../server/services/opportunities.ts'
import { overview } from '../server/services/reports.ts'
import { resolveTag } from '../server/services/tags.ts'
import { createWorkflow } from '../server/workflows/index.ts'
import { addPeople, listPeople, startPeople } from '../server/workflows/people.ts'
import { getWorkflow } from '../server/workflows/runs.ts'
import { listSummaries, publish, saveWorkflow } from '../server/workflows/store.ts'

/** Uses tools one after another, as if the owner had asked for just that. */
async function using(message: string, ...calls: [string, Record<string, unknown>][]) {
  const said: string[] = []
  useFakeModel(async (r: ModelRequest) => {
    if (!r.tools?.length) return { text: 'A name' }
    for (const [name, input] of calls) { const own = (n: string) => r.tools!.find(t => t.name === n); said.push(((own(name) ? await own(name)!.run(input) : await own('use_tool')!.run({ name, input }))).text) }
    return { text: 'ok' }
  })
  const run = await startChat({ message }).finished
  return { said, steps: run.steps.flatMap(s => (s.type === 'tool' ? [s] : [])) }
}
const person = (first: string, last: string) => listContacts({ search: `${first} ${last}` }).rows[0]

beforeAll(() => { seed(); startAi(); addSampleData() })
beforeEach(async () => { await eventsSettled(); db.delete(approvals).run(); db.delete(aiRuns).run(); saveAiSettings({ mode: 'signin', paused: false, monthlyCapUsd: 20, problem: null }) })

describe('names in reports', () => {
  it('calls a mailbox the same as the email report does, also one that is only known by what it sent', () => {
    const rows = runQuery({ source: 'emails', measures: [{ metric: 'sent' }], groupBy: { field: 'email.mailbox_id' } }, { range: 'all' }).rows, report = reportAll().mailboxes
    expect(report.length).toBeGreaterThan(1)
    expect(Object.fromEntries(rows.map(r => [r.label, r.values[0]]))).toEqual(Object.fromEntries(report.map(m => [m.email, m.sent])))
  })
  it('knows every kind of thing that is on a timeline', () => {
    for (const type of ['campaign_interest', 'website_message', 'text_consent']) db.insert(activities).values({ type, title: 'x' }).run()
    expect(runQuery({ source: 'activity', measures: [{ op: 'count' }], groupBy: { field: 'activity.type' }, limit: 200 }, { range: 'all' }).rows.map(r => r.label)).not.toContain('No longer there')
    expect(catalogInfo().find(s => s.key === 'activity')!.fields.find(f => f.path === 'activity.type')!.options!.map(o => o.value)).toEqual(expect.arrayContaining(['campaign_interest', 'website_message', 'text_consent']))
  })
})

describe('what the owner reads about a step', () => {
  it('names an automation and the people, and never shows an id', async () => {
    const w = createWorkflow({ name: 'Gyms', list: true }), [a, b] = [createContact({ firstName: 'Ann', email: 'ann@gym.example' }), createContact({ firstName: 'Bo', email: 'bo@gym.example' })]
    const { steps } = await using('Add them and read it', ['get_workflow', { workflowId: w.id }], ['workflow_stats', { workflowId: w.id }], ['set_workflow_settings', { workflowId: w.id, settings: { sending: { dailyLimit: 5 } } }], ['switch_workflow', { workflowId: w.id, to: 'pause' }], ['add_people_to_workflow', { workflowId: w.id, contactIds: [a.id] }], ['add_people_to_workflow', { workflowId: w.id, contactIds: [a.id, b.id], tag: 'referral' }])
    expect(steps.map(s => s.label)).toEqual(['Read the automation "Gyms"', 'Read the numbers of "Gyms"', 'Change the settings of "Gyms": at most 5 emails a day', 'Pause "Gyms"', 'Add Ann to the automation "Gyms"', expect.stringMatching(/^Add Ann, Bo, and everyone tagged "referral" \(\d+\) to the automation "Gyms"$/)])
    expect(listApprovals('pending').map(x => x.title).join()).not.toContain(w.id)
  })
  it('says dates the way people do', async () => {
    const o = listOpportunities({ status: 'open' })[0], { steps } = await using('Change it', ['update_opportunity', { opportunityId: o.id, expectedCloseAt: '2027-01-15T17:00', value: 100 }])
    expect(steps[0].label).toBe(`Update "${o.name}": value to "$100", expected close date to "Fri Jan 15 2027"`)
  })
  it('says which automations still need a tag before it is deleted', async () => {
    const tag = resolveTag('Gold')
    createWorkflow({ name: 'Thank you', graph: { triggers: [{ id: 't', type: 'tag_added', config: { tagIds: [tag.id] } }], steps: [] } })
    const { steps } = await using('Delete the tag Gold', ['delete_record', { type: 'tag', id: 'Gold' }])
    expect(steps[0]).toMatchObject({ status: 'waiting', label: 'Delete the tag "Gold" from 0 contacts, which "Thank you" uses' })
  })
})

describe('email campaigns', () => {
  it('are only offered to turn on when that can work, and practice needs no mailbox', async () => {
    const steps = (html: string) => ({ triggers: [], steps: fromEmails([{ waitDays: 0, wordings: [{ subject: 'Hello', html }] }]) }), w = createWorkflow({ name: 'Bakers', list: true, graph: steps('') })
    const empty = await using('Start it in practice', ['switch_workflow', { workflowId: 'Bakers', to: 'on', practice: true }])
    expect(empty.steps[0].status).toBe('failed'); expect(empty.said[0]).toContain('not even in practice'); expect(listApprovals('pending')).toEqual([])
    saveWorkflow(w.id, { graph: steps('<p>Hi</p>') }); await addPeople(w.id, { contactIds: [createContact({ firstName: 'Cy', email: 'cy@bakery.example' }).id] })
    const ready = await using('Start it in practice', ['get_workflow', { workflowId: 'Bakers' }], ['switch_workflow', { workflowId: 'Bakers', to: 'on', practice: true }], ['switch_workflow', { workflowId: 'Bakers', to: 'on' }])
    expect(ready.said[0]).toMatch(/mailbox.*To try it in practice, nothing is missing\./)
    expect(ready.steps.map(s => s.status)).toEqual(['done', 'waiting', 'failed']); expect(ready.steps[1].label).toBe('Try "Bakers" in practice: 1 email to 1 person, nothing is really sent')
    useFakeModel(async () => ({ text: 'ok' })); await approve(listApprovals('pending')[0].id); await eventsSettled()
    expect(getWorkflow(w.id)).toMatchObject({ status: 'published', practice: true })
    // It is still practice when nobody says so again, and the owner reads that before saying yes.
    expect((await using('Pause it and carry on', ['switch_workflow', { workflowId: 'Bakers', to: 'pause' }], ['switch_workflow', { workflowId: 'Bakers', to: 'pause' }], ['switch_workflow', { workflowId: 'Bakers', to: 'on' }])).said).toEqual([expect.stringContaining('is paused'), expect.stringContaining('was not on'), expect.stringContaining('Not done yet')])
    expect([getWorkflow(w.id).status, listApprovals('pending')[0].title]).toEqual(['paused', expect.stringMatching(/^Try "Bakers" in practice.*, nothing is really sent$/)])
  })
})

describe('looking things up', () => {
  it('counts everything that happened, also what no longer fits in the list', async () => {
    db.insert(activities).values([...Array.from({ length: 70 }, () => ({ type: 'sms_sent', title: 'Text sent', actor: 'workflow' as const, createdAt: Date.now() + 1000 })), { type: 'note_created', title: 'Note added', actor: 'me' as const, createdAt: Date.now() - 1000 }]).run()
    const { said, steps } = await using('What happened today?', ['get_activity', { days: 1 }])
    expect(said[0]).toMatch(/- automations: 7\d times text sent/); expect(said[0]).toMatch(/- the owner: .*1 times note added/); expect(said[0]).toContain('The latest 40:')
    expect(steps[0].label).toBe('See what happened in the last day')
  })
  it('says what to do about a scan', async () => {
    const { id } = saveFile({ name: 'scan.pdf', mime: 'application/pdf', data: Buffer.from(SCAN, 'latin1') }), { said } = await using('Read the file', ['read_file', { fileId: id }])
    expect(said[0]).toContain('add'); expect(said[0]).toContain('paperclip')
  })
  it('describes colors so that the first try works', () => {
    const shape = TOOLS.find(t => t.name === 'save_tag')!.input.shape as any
    expect(shape.color.description).toContain('#')
  })
})

describe('what is on screen', () => {
  it('goes by the same filters as the screen itself', () => {
    const answered = listConversations({ view: 'all', channel: 'campaign' })
    expect(answered.length).toBeGreaterThan(0)
    expect(lookAt('/conversations?view=all&channel=campaign').text).toContain(`only people who replied to an email campaign: ${answered.length}.`)
    const all = queryCompanies(), cold = queryCompanies({ cold: true })
    expect(cold.total).toBeGreaterThan(0)
    expect(lookAt('/companies').text).toContain(`Companies: ${all.total}`); expect(lookAt('/companies?list=cold').text).toContain(`: ${cold.total}`)
  })
  it('sees who is in an automation, and only the ones that are shown', () => {
    const w = listSummaries().find(x => x.campaign && x.answered)!, { total } = listPeople(w.id, { show: 'replied' }), { text } = lookAt(`/workflows/${w.id}?tab=people&show=replied`)
    expect(total).toBeGreaterThan(0)
    expect(text).toContain(`marked "replied": ${total}`); expect(text.match(/: Replied/g)).toHaveLength(Math.min(25, total))
    expect(lookAt(`/workflows/${w.id}?tab=people&q=nobody-has-this-name`).text).toContain('searching for "nobody-has-this-name": 0.')
    expect(lookAt(`/workflows/${w.id}`).text).not.toContain('People in it')
  })
  it('sees a run that lies open, and what was answered before', () => {
    const run = db.insert(aiRuns).values({ kind: 'agent', status: 'done', output: 'Told Ann the price' }).returning().get()
    db.insert(approvals).values({ tool: 'send_sms', args: {}, title: 'Text Ann: hello', status: 'denied', decidedAt: Date.now() }).run()
    expect(lookAt(`/review?run=${run.id}`).text).toContain('Told Ann the price'); expect(lookAt('/review?tab=history').text).toContain('denied: Text Ann'); expect(lookAt('/review').text).not.toContain('denied')
  })
  it('names every connection there is a card for', () => {
    const { text } = lookAt('/settings/connections')
    for (const name of ['AI', 'Supabase', 'Google', 'Twilio', 'Cloudflare']) expect(text).toContain(`${name}`)
  })
  it('does not open a record that is gone', async () => {
    const maya = person('Maya', 'Chen'), firm = createCompany({ name: 'Here' })
    expect([`/contacts?contact=${maya.id}`, `/tasks?company=${firm.id}`, '/contacts?contact=nope', '/opportunities?deal=nope'].map(isGone)).toEqual([false, false, true, true])
    const { steps } = await using('Open it', ['open_screen', { path: '/opportunities?deal=nope' }], ['open_screen', { path: `/contacts?contact=${maya.id}` }])
    expect(steps.map(s => s.status)).toEqual(['failed', 'done'])
  })
  it('reads an automation without stray marks', () => {
    const lead = { match: 'all' as const, conditions: [{ field: 'contact.type', op: 'includes_any' as const, value: ['lead'] }] }
    const text = graphText({ triggers: [{ id: 't', type: 'contact_created', config: {}, filters: lead }], steps: [{ id: 'wait_1', type: 'wait', config: { mode: 'duration', duration: { amount: 1, unit: 'days' } } }] })
    expect(text).toContain('Contact added. Only if Type'); expect(text).toContain('How long: 1 day'); expect(text).not.toContain('1 days')
  })
})

describe('reply times', () => {
  it('do not wait for an answer to an out-of-office reply, in reports and on dashboards alike', () => {
    const c = createContact({ firstName: 'Away', email: 'away@office.example' }), talk = ensureConversation(c.id), at = (h: number) => new Date('2026-03-10T17:00:00Z').getTime() + h * 3_600_000
    const say = (id: string, direction: 'in' | 'out', h: number, source: 'me' | 'contact' | 'campaign') => db.insert(messages).values({ id, conversationId: talk.id, contactId: c.id, channel: 'email', direction, status: direction === 'in' ? 'received' : 'sent', source, body: 'x', createdAt: at(h) }).run()
    say('rt-1', 'out', 0, 'me'); say('rt-2', 'in', 1, 'contact'); say('rt-3', 'in', 30, 'contact'); say('rt-4', 'out', 32, 'me')
    db.insert(emailEvents).values({ messageId: 'rt-1', type: 'auto_reply', at: at(1), ref: 'message:rt-2' }).run()
    const range = '2026-03-09..2026-03-14', of = (metric: string) => runQuery({ source: 'replies', measures: [{ metric }] }, { range, type: 'number' }).columns[0].total
    expect([of('reply_time'), of('answers'), of('unanswered')]).toEqual([120, 1, 0])
    expect(overview({ from: '2026-03-09', to: '2026-03-14' }).totals.replyMinutes).toBe(120)
  })
  it('do not take the emails of the made-up email campaigns for answers', () => {
    expect(runQuery({ source: 'replies', measures: [{ metric: 'answers' }], groupBy: { field: 'reply.answered_by' } }, { range: 'all' }).rows.map(r => r.label)).not.toContain('Campaigns')
  })
})

describe('what goes wrong at Claude', () => {
  const said = (status: number, type: string, message: string, code?: string) => keyProblem(Anthropic.APIError.generate(status, { type: 'error', error: { type, message, ...(code ? { details: { error_code: code } } : {}) } }, message, new Headers()))
  it('is told apart the way the API tells it apart, with when it is over', () => {
    const month = new Date(); const next = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)
    expect(said(400, 'invalid_request_error', 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.')).toMatchObject({ code: 'plan_limit', until: next })
    expect(said(429, 'rate_limit_error', 'Spend cap', 'enforced_spend_limit_reached')).toMatchObject({ code: 'plan_limit', until: next })
    expect(said(429, 'rate_limit_error', 'Slow down')).toMatchObject({ code: 'plan_limit', until: null })
    expect(said(413, 'request_too_large', 'Request exceeds the maximum size')).toMatchObject({ code: 'too_big' })
    expect(said(402, 'billing_error', 'Billing')).toMatchObject({ code: 'credits' })
    expect(said(401, 'authentication_error', 'invalid x-api-key')).toMatchObject({ code: 'key' })
    // In the middle of an answer there is no status any more.
    expect(said(529, 'overloaded_error', 'Overloaded')).toMatchObject({ code: 'overloaded' })
    expect(keyProblem(new Anthropic.APIError(undefined, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'Overloaded', new Headers(), 'overloaded_error'))).toMatchObject({ code: 'overloaded' })
    expect(said(400, 'invalid_request_error', 'messages: at least one message is required')).toBeNull()
  })
  it('is passed on to the chat with everything the owner needs', async () => {
    const until = Date.now() + 3_600_000
    useFakeModel(async () => { throw new ClaudeProblem('plan_limit', "You have reached your Claude plan's limit for now.", until) })
    const res = await app.request('http://localhost:4747/api/ai/chat', { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Hi' }) }, { door: 'home' }), last = (await res.text()).trim().split('\n\n').at(-1)!
    expect(last).toMatch(/^event: error/); expect(JSON.parse(last.split('data: ')[1])).toMatchObject({ code: 'ai_limit', data: { until } })
  })
})

describe('asking again another way', () => {
  it('leaves nothing behind of a question that only looked at numbers', async () => {
    useFakeModel(async r => { await r.tools?.find(t => t.name === 'run_report')?.run({ source: 'contacts', measures: [{ metric: 'contacts' }] }); return { text: 'ok' } })
    const first = await startChat({ message: 'How many contacts are there?' }).finished
    expect(first.steps).toMatchObject([{ name: 'run_report', status: 'done' }])
    await startChat({ threadId: first.threadId, message: 'How many contacts came this month?', replaces: first.id }).finished
    expect(getThread(first.threadId!).map(r => r.prompt)).toEqual(['How many contacts came this month?'])
  })
  it('ends a long name with a whole word', async () => {
    useFakeModel(async () => ({ text: 'ok' }))
    const { title } = await startChat({ message: 'How many contacts do I have in Austin and in Denver? Then write two sentences about why both are nice.' }).finished
    expect(title).toMatch(/^How many contacts.* \w+…$/); expect(title!.length).toBeLessThan(90)
  })
})

describe('every tool does what it says', () => {
  /** Says yes to everything that waits, without the chat doing more by itself. */
  const yes = async () => { useFakeModel(async () => ({ text: 'ok' })); for (const a of listApprovals('pending')) await approve(a.id); await eventsSettled() }
  it('for people, words and appointments', async () => {
    const maya = person('Maya', 'Chen'), demo = listCalendars().find(c => c.name === 'Demo')!, week = Date.now() + 7 * 86_400_000, open = freeSlots(demo.id, week, week + 7 * 86_400_000)[0], local = new TZDate(open, getAccount().timezone), startAt = format(local, "yyyy-MM-dd'T'HH:mm")
    const { said, steps } = await using('Set these up', ['search_crm', { query: 'Maya Chen' }], ['read_conversation', { contactId: maya.id }], ['find_conversations', { view: 'needs_reply' }], ['remove_tag', { contactId: maya.id, tag: 'warm lead' }], ['create_company', { name: 'Tool Test Ltd', city: 'Denver' }], ['set_custom_value', { name: 'Offer', value: 'Two for one' }], ['book_appointment', { calendarId: demo.id, contactId: maya.id, startAt }], ...(['tags', 'pipelines', 'calendars', 'workflows', 'custom_fields', 'custom_values', 'templates'].map(kind => ['list_options', { kind }] as [string, Record<string, unknown>])), ['get_report', { from: '2026-01-01', to: '2026-01-31' }])
    expect(steps.filter(s => s.status !== 'done').map(s => `${s.name}: ${s.result}`)).toEqual([])
    expect(said[0]).toContain(`/contacts/${maya.id}`); expect(said[1]).toContain('Slack'); expect(said[2]).toContain('Maya Chen')
    expect(person('Maya', 'Chen').tags.map(t => t.name)).not.toContain('warm lead'); expect(queryCompanies({ search: 'Tool Test Ltd' }).rows[0].city).toBe('Denver'); expect(listValues().find(v => v.name === 'Offer')?.value).toBe('Two for one')
    expect(listAppointments({ contactId: maya.id }).some(a => a.startAt === open && a.calendarId === demo.id)).toBe(true); expect(JSON.parse(said.at(-1)!).totals).toHaveProperty('newContacts')
  })
  it('for planned messages, automations and agents', async () => {
    const maya = person('Maya', 'Chen'), daniel = person('Daniel', 'Okafor'), w = createWorkflow({ name: 'Slow', graph: { triggers: [{ id: 't', type: 'manual', config: {} }], steps: [{ id: 'wait_1', type: 'wait', config: { mode: 'duration', duration: { amount: 5, unit: 'days' } } }] } })
    publish(w.id)
    const at = format(new TZDate(Date.now() + 3 * 86_400_000, getAccount().timezone), "yyyy-MM-dd'T'09:00")
    await using('Text Maya in three days, and start both', ['send_sms', { contactId: maya.id, body: 'Later', scheduledAt: at }], ['add_to_workflow', { contactId: maya.id, workflowId: 'Slow' }], ['add_people_to_workflow', { contactIds: [maya.id, daniel.id], workflowId: 'Slow' }]); await yes(); startPeople(); await eventsSettled()
    const inside = () => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().filter(r => ['active', 'waiting'].includes(r.status)).map(r => r.contactId).sort()
    expect(inside()).toEqual([maya.id, daniel.id].sort()); const [planned] = listScheduled(maya.id); expect(planned.body).toBe('Later')
    const { said } = await using('Take it back', ['find_scheduled', {}], ['cancel_scheduled', { messageId: planned.id }], ['remove_from_workflow', { contactId: maya.id, workflowId: 'Slow' }], ['get_agents', {}])
    expect(said[0]).toContain(planned.id); expect(listScheduled(maya.id)).toEqual([]); expect(inside()).toEqual([daniel.id])
    saveAgent(null, { name: 'Helper', instructions: 'Say hi' }); await using('Start the helper', ['run_agent', { agentId: 'Helper', contactId: maya.id, task: 'Say hi' }]); await yes()
    await vi.waitFor(() => expect(db.select().from(aiRuns).where(eq(aiRuns.kind, 'agent')).all()).toMatchObject([{ contactId: maya.id, status: 'done' }]))
  })
})

/** A page with nothing but a drawn line on it. */
const SCAN = (() => {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R>>', '<</Length 21>>stream\n0 0 m 100 100 l S     \nendstream']
  let out = '%PDF-1.4\n'; const at = objects.map((o, i) => { const pos = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return pos }), start = out.length
  return `${out}xref\n0 5\n0000000000 65535 f \n${at.map(p => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 5/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`
})()
