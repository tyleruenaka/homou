import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentReport, AgentView } from '../shared/ai.ts'
import type { Interest } from '../shared/campaigns.ts'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import type { AgentScope, AgentToolSetting } from '../shared/types.ts'
import { agentReport, agentView, getAgent, onAgentEvent, saveAgent, startAgent, TEMPLATES, templates } from '../server/ai/agents.ts'
import { approve, listApprovals } from '../server/ai/approvals.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { startAi } from '../server/ai/index.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { findTool } from '../server/ai/all-tools.ts'
import { app } from '../server/app.ts'
import { agents, aiRuns, approvals, db, files, messages, workflowPeople, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { emit, eventsSettled } from '../server/lib/bus.ts'
import { createContact, updateContact } from '../server/services/contacts.ts'
import { updateConversation } from '../server/services/conversations.ts'
import { createPipeline } from '../server/services/opportunities.ts'
import { deleteFile, saveFile } from '../server/services/files.ts'
import { receiveMessage, sendMessage } from '../server/services/messages.ts'

const req = async (method: string, url: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api/ai${url}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: res.status, data: await res.json() } }
let n = 0, seen: ModelRequest[] = []
type Use = (name: string, args?: object) => Promise<string>
const claude = (script: (use: Use, r: ModelRequest) => Promise<void> = async () => {}) => { seen = []; useFakeModel(async r => { seen.push(r); await script(async (name, args = {}) => { const t = r.tools?.find(x => x.name === name); return t ? (await t.run(args)).text : 'NOT OFFERED' }, r); return { text: 'ok' } }) }
const person = (name = 'Maya Chen', more = {}) => createContact({ name, phone: `+1415777${String(2000 + ++n)}`, email: `a${n}@example.com`, ...more })
const agent = (tools: Record<string, AgentToolSetting['mode']> = {}, more: Parameters<typeof saveAgent>[1] = {}) => getAgent(saveAgent(null, { name: 'Bot', instructions: 'Help.', tools: Object.entries(tools).map(([name, mode]) => ({ name, mode })), ...more }).id)
const onReply = (scope: AgentScope = {}) => ({ enabled: true, trigger: { type: 'event' as const, event: 'customer_replied' as const }, scope })
const run = (a: ReturnType<typeof agent>, contactId: string | null, more = {}) => startAgent(a, { contactId, why: 'Test.', outside: false, byHand: true, depth: 0, ...more }).finished
const hears = (c: { phone: string | null; email: string | null }, channel: 'sms' | 'email' = 'sms', more = {}) => receiveMessage({ channel, from: (channel === 'sms' ? c.phone : c.email)!, body: 'Hello?', provider: 'test', providerId: `in${++n}`, ...more })
const settle = async () => { await eventsSettled(); await vi.waitFor(() => expect(db.select().from(aiRuns).where(eq(aiRuns.status, 'running')).all()).toEqual([])) }
const inCampaign = (contactId: string, sent = true) => { const w = db.insert(workflows).values({ name: 'Cold', draft: { triggers: [], steps: [] }, settings: { allowReentry: false, stopOnResponse: true, sending: { ...DEFAULT_SENDING, timezone: 'UTC' } } }).returning().get(); db.insert(workflowPeople).values({ workflowId: w.id, contactId, firstEmailAt: sent ? Date.now() - 1000 : null }).run(); return w.id }

beforeAll(() => { seed(); startAi() })
beforeEach(async () => {
  await eventsSettled()
  db.delete(approvals).run(); db.delete(aiRuns).run(); db.delete(agents).run(); db.delete(workflows).run()
  saveAiSettings({ mode: 'signin', paused: false, monthlyCapUsd: 20, disclosure: '', problem: null })
  claude()
})

describe('which messages an agent answers', () => {
  const answers = async (scope: AgentScope, act: () => unknown) => { db.delete(agents).run(); agent({}, onReply(scope)); seen = []; act(); await settle(); return seen.length }
  it('takes everyone, unless it only does texts or emails', async () => {
    const c = person()
    expect([await answers({}, () => hears(c)), await answers({}, () => hears(c, 'email'))]).toEqual([1, 1])
    expect([await answers({ channels: ['email'] }, () => hears(c)), await answers({ channels: ['email'] }, () => hears(c, 'email'))]).toEqual([0, 1])
  })
  it('takes only campaign people, or leaves them to others', async () => {
    const [cold, other, planned, client] = [person('Cold'), person('Other'), person('Planned'), person('Client', { type: 'customer' })], id = inCampaign(cold.id), another = inCampaign(other.id)
    inCampaign(planned.id, false); inCampaign(client.id)
    const who = async (scope: AgentScope) => { const got = []; for (const c of [cold, other, planned, client]) got.push(await answers(scope, () => hears(c))); return got }
    expect(await who({ workflowIds: [] })).toEqual([1, 1, 0, 0])
    expect(await who({ workflowIds: [id] })).toEqual([1, 0, 0, 0])
    expect(await who({ workflowIds: [another] })).toEqual([0, 1, 0, 0])
    expect(await who({ skipCampaigns: true })).toEqual([0, 0, 1, 1])
  })
  it('leaves out-of-office mails alone until it is told to take them', async () => {
    const c = person()
    await sendMessage({ contactId: c.id, channel: 'email', subject: 'Hi', body: 'Hello', practice: true })
    const away = () => hears(c, 'email', { body: 'I am away until Monday.', automatic: true, history: true, simulated: true })
    expect([await answers({}, away), await answers({ automatic: true }, away)]).toEqual([0, 1])
    expect(seen[0].prompt).toContain('automatic reply')
    // A person who writes back is only answered once, although two things happened.
    expect(await answers({ automatic: true }, () => hears(c, 'email', { body: 'I am back.' }))).toBe(1)
  })
})

describe('starting on what happens in a campaign', () => {
  const ran = async (event: 'campaign_interested' | 'campaign_finished', happens: () => void) => {
    const a = agent({}, { enabled: true, trigger: { type: 'event', event } })
    claude(); happens(); await eventsSettled()
    await vi.waitFor(() => expect(db.select().from(aiRuns).all().every(r => r.status !== 'running')).toBe(true))
    db.delete(agents).run()
    return a && seen.length
  }
  const news = (contactId: string, interest: Interest | null, before: Interest | null = null) => () => { emit('campaign.labelled', { contactId, data: { workflowId: 'x', personId: 'y', interest, before } }) }
  it('runs once for good news, also when the label is made more exact right after', async () => {
    const c = person()
    expect(await ran('campaign_interested', news(c.id, 'question'))).toBe(1)
    expect(seen[0].prompt).toContain('replied to one of your email campaigns')
    expect(await ran('campaign_interested', news(c.id, 'meeting', 'question'))).toBe(0)
    expect(await ran('campaign_interested', news(c.id, 'interested', 'later'))).toBe(1)
    expect([await ran('campaign_interested', news(c.id, 'not_interested')), await ran('campaign_interested', news(c.id, 'out_of_office'))]).toEqual([0, 0])
  })
  it('runs for people who never answered', async () => {
    const c = person()
    expect(await ran('campaign_finished', () => emit('campaign.finished', { contactId: c.id, data: { workflowId: 'x', personId: 'y' } }))).toBe(1)
    expect(await ran('campaign_finished', news(c.id, 'interested'))).toBe(0)
  })
})

describe('how it writes', () => {
  it('tells Claude the tone and the length', async () => {
    await run(agent({}, { tone: 'playful', length: 'short' }), null)
    expect(seen[0].system).toMatch(/Tone of your messages: Light[\s\S]*Length of your messages: One or two sentences/)
    await run(agent(), null)
    expect(seen.at(-1)!.system).not.toMatch(/Tone of your|Length of your/)
    expect((await req('POST', '/agents', { name: 'x', tone: 'angry' })).status).toBe(400)
  })
})

describe('what it may share', () => {
  it('attaches the files on its list and nothing else', async () => {
    const [mine, secret] = ['Prices.pdf', 'Salaries.pdf'].map(name => saveFile({ name, data: Buffer.from(name), folder: 'General' })), c = person(), said: string[] = []
    const a = agent({ send_email: 'auto' }, { shares: [{ id: '1', title: 'Price list', when: 'When they ask what it costs', fileId: mine.id }, { id: '2', title: 'Demo video', when: '', url: 'https://example.com/demo' }] })
    claude(async use => { said.push(await use('share', { title: 'price list' }), await use('share', { title: 'Demo video' }), await use('share', { title: 'Salaries' }), await use('send_email', { contactId: c.id, subject: 'A', body: 'Here', fileIds: [secret.id] }), await use('send_email', { contactId: c.id, subject: 'B', body: 'Here', fileIds: [mine.id] })) })
    await run(a, c.id)
    expect(seen[0].system).toContain('- "Price list" (a file): When they ask what it costs\n- "Demo video" (a link): when it helps')
    expect(said).toEqual([expect.stringContaining(mine.id), expect.stringContaining('https://example.com/demo'), expect.stringContaining('not on the list'), expect.stringContaining('only attach what is on your list'), expect.stringMatching(/^(Practice|Sent)/)])
    const sent = db.select().from(messages).where(eq(messages.contactId, c.id)).all()
    expect([sent.map(m => m.subject), db.select().from(files).where(eq(files.messageId, sent[0].id)).all().map(f => f.name)]).toEqual([['B'], ['Prices.pdf']])
    deleteFile(mine.id); claude(async use => { said.push(await use('share', { title: 'price list' })) })
    await run(getAgent(a.id), c.id)
    expect([seen[0].system.includes('Price list'), said.at(-1)]).toEqual([false, expect.stringContaining('not on the list')])
    claude(async use => { said.push(await use('share', { title: 'x' })) }); await run(agent(), c.id)
    expect(said.at(-1)).toBe('NOT OFFERED')
  })
  it('refuses a link that is not one, or something that is both', async () => {
    for (const share of [{ url: 'javascript:alert(1)' }, { url: 'https://a.com', fileId: 'x' }, {}]) expect((await req('POST', '/agents', { name: 'x', shares: [{ id: '1', title: 'T', when: '', ...share }] })).status).toBe(400)
  })
})

describe('what it did', () => {
  it('counts real messages, who sent them, how fast, and what it left for the owner', async () => {
    const a = agent({ send_sms: 'auto', send_email: 'ask', notify_owner: 'auto' }), [one, two, three] = [person('One'), person('Two'), person('Three')]
    hears(one); hears(two); await settle()
    db.update(messages).set({ createdAt: Date.now() - 60_000 }).where(eq(messages.contactId, one.id)).run()
    claude(async use => { await use('send_sms', { contactId: one.id, body: 'Hi One' }) }); await run(a, one.id)
    claude(async use => { await use('send_email', { contactId: two.id, subject: 'Hi', body: 'Hi Two' }) }); await run(a, two.id)
    await approve(listApprovals('pending')[0].id); await settle()
    claude(async use => { await use('notify_owner', { title: 'Three wants a refund', body: 'Paid twice.' }) }); await run(a, three.id)
    claude(async use => { await use('send_sms', { contactId: one.id, body: 'Test' }) }); await run(a, one.id, { test: true })
    hears(one); await settle()
    const { data } = await req('GET', `/agents/${a.id}/report?days=7`) as { data: AgentReport }
    expect(data.totals).toMatchObject({ replies: 2, approved: 1, conversations: 2, answered: 1, runs: 3, finished: 3, alone: 1, handedOver: 1 })
    expect(data.totals.answerMs).toBeLessThan(120_000)
    expect([data.byDay.length, data.byDay.at(-1)]).toEqual([7, { day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), alone: 1, approved: 1, runs: 3 }])
    expect(data.needsYou).toMatchObject([{ title: 'Three wants a refund', body: 'Paid twice.', contactName: 'Three' }])
    const card = agentView(a.id) as AgentView
    expect([card.last30.replies, card.last30.conversations, card.last30.runs, card.last30.repliesByDay.length, card.last30.repliesByDay.at(-1)]).toEqual([2, 2, 3, 30, 2])
    expect(agentView(agent().id).last30).toMatchObject({ replies: 0, conversations: 0 })
  })
  it('stops asking for the owner once it is done, answered or closed, and brings it back on undo', async () => {
    const a = agent({ notify_owner: 'auto' }), [x, y, z] = [person('X'), person('Y'), person('Z')], left = () => agentReport(a.id).needsYou.map(h => h.contactName).toSorted()
    claude(async use => { await use('notify_owner', { title: 'Look at this' }) })
    const runs = []; for (const c of [x, y, z]) { hears(c); runs.push(await run(a, c.id)) }
    expect(left()).toEqual(['X', 'Y', 'Z'])
    await req('POST', `/runs/${runs[0].id}/done`, { done: true }); expect(left()).toEqual(['Y', 'Z'])
    await req('POST', `/runs/${runs[0].id}/done`, { done: false }); expect(left()).toEqual(['X', 'Y', 'Z'])
    await new Promise(r => setTimeout(r, 5))
    await sendMessage({ contactId: y.id, channel: 'sms', body: 'I am on it' }); expect(left()).toEqual(['X', 'Z'])
    updateConversation(agentReport(a.id).needsYou.find(h => h.contactName === 'Z')!.conversationId!, { status: 'closed' }); expect(left()).toEqual(['X'])
    // A weekly summary is news, not a person waiting.
    await run(a, null); expect(left()).toEqual(['X'])
  })
})

describe('someone who writes again', () => {
  it('is one line for the owner, and done is done for the times before', async () => {
    const a = agent({ notify_owner: 'auto' }), x = person('Again'), left = () => agentReport(a.id).needsYou.map(h => h.title), runs = []
    for (const title of ['Upset', 'Still upset']) { claude(async use => { await use('notify_owner', { title }) }); hears(x); runs.push(await run(a, x.id)); await new Promise(r => setTimeout(r, 5)) }
    expect(left()).toEqual(['Still upset'])
    await req('POST', `/runs/${runs[1].id}/done`, { done: true }); expect(left()).toEqual([])
    await req('POST', `/runs/${runs[1].id}/done`, { done: false }); expect(left()).toEqual(['Still upset'])
  })
})

describe('starting points', () => {
  it('have a support agent and one for campaign replies, both off and asking first', async () => {
    const [support, replies] = ['support', 'campaign_replies'].map(key => TEMPLATES.find(t => t.key === key)!)
    expect([support.scope, replies.scope]).toEqual([{ skipCampaigns: true }, { workflowIds: [] }])
    for (const t of [support, replies]) for (const x of t.tools) { expect([x.name, !!findTool(x.name)]).toEqual([x.name, true]); if (findTool(x.name)!.risk === 'outbound') expect(x.mode).toBe('ask') }
    expect(support.tools.map(t => t.name)).toEqual(expect.arrayContaining(['search_knowledge', 'search_code', 'add_comment', 'notify_owner', 'set_do_not_disturb']))
    expect(replies.tools.map(t => t.name)).toEqual(expect.arrayContaining(['get_booking_link', 'label_answer']))
    // Support is only tracked in a pipeline that is really there.
    const now = () => templates().find(t => t.key === 'support')!
    expect([/pipeline/i.test(now().instructions), now().tools.some(t => t.name === 'update_opportunity')]).toEqual([false, false])
    createPipeline({ name: 'Support desk' })
    expect([now().instructions, now().tools.map(t => t.name)]).toEqual([expect.stringContaining('the pipeline called Support desk'), expect.arrayContaining(['create_opportunity', 'update_opportunity'])])
    const { key: _, ...input } = replies
    expect((await req('POST', '/agents', input)).data).toMatchObject({ enabled: false, scope: { workflowIds: [] }, tone: replies.tone })
  })
})
