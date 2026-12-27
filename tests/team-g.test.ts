import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAgent, onAgentEvent, runAgent, saveAgent, startAgent } from '../server/ai/agents.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { requestApproval } from '../server/ai/approvals.ts'
import { startChat } from '../server/ai/chat.ts'
import { askText, assertReady, saveAiSettings, spentByPerson, spentThisMonth, useFakeModel } from '../server/ai/client.ts'
import { startAi } from '../server/ai/index.ts'
import { asksForChange, recoverRuns, stopRun } from '../server/ai/loop.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { useAs } from '../server/ai/use-as.ts'
import { sqlite } from '../server/db/index.ts'
import { currentActor, eventsSettled, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { setSetting } from '../server/lib/settings.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { FIRST_ID, type Right } from '../shared/team.ts'
import type { AgentView, AiStatus, ApprovalView } from '../shared/ai.ts'
import type { ModelsView } from '../shared/models.ts'
import { ADA, ALL, ask, changeKim, KIM, makeTeam, NOW, put, SAM, SETS, SHARED, WORD } from './team-world.ts'

// Whoever runs these tests may be signed in to Claude Code. That is not looked at.
vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

/** Ask AI and agents in a team: whose question it is, what it may do and see, and whose AI pays. */
const one = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as T
const all = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as T[]
const json = async <T>(res: Response | Promise<Response>) => (await (await res).json()) as T
const sams = new RegExp(WORD.sam, 'i'), everybodys = new RegExp(`${WORD.sam}|${WORD.nobody}`, 'i')
/** The way a request of this person runs once the door let it in. */
const as = <T>(id: string, fn: () => T, looks = false) => runAs({ actor: 'me', by: id, eyes: eyesOf(memberOf(id)!), looks, depth: 0 }, fn)

type Turn = { r: ModelRequest; use: (name: string, input?: Record<string, unknown>) => Promise<string>; offered: string[] }
const asked: ModelRequest[] = []
/** Stands in for the model: every entry is one time it is called. What it wrote down in `asked` is what it was told. */
function brain(...turns: ((t: Turn) => Promise<string | void> | string | void)[]) {
  asked.length = 0
  useFakeModel(async r => {
    asked.push(r)
    // The title and the memory of a chat are asked for as well, and have no tools.
    if (!r.tools?.length) return { text: 'Something' }
    const turn = turns.shift(), use = async (name: string, input: Record<string, unknown> = {}) => { const t = r.tools!.find(x => x.name === name); return ((await (t ? t.run(input) : r.tools!.find(x => x.name === 'use_tool')!.run({ name, input }))) as { text: string }).text }
    return { text: await turn?.({ r, use, offered: r.tools.map(t => t.name) }) ?? 'Done' }
  })
}
const chat = async (who: string, message: string, more: object = {}) => { const text = await (await ask(who, 'POST', '/ai/chat', { message, ...more })).text(); await eventsSettled(); return text }
const pending = () => one<{ id: string; title: string; args: string; asked_id: string | null; run_id: string }>("select * from approvals where status = 'pending' and agent_id is null or (status = 'pending' and created_at >= ?) order by created_at desc, rowid desc", start)
const settledRun = async (id: string) => { for (let i = 0; i < 100 && ['running'].includes(one(`select status from ai_runs where id = ?`, id).status); i++) await new Promise(r => setTimeout(r, 10)); await eventsSettled(); return one('select * from ai_runs where id = ?', id) }
const bell = (id: string) => all<{ title: string }>('select title from notifications where member_id = ? and created_at >= ? order by created_at, rowid', id, start).map(n => n.title)
const rights = (...off: Right[]) => ({ ...ALL, ...Object.fromEntries(off.map(r => [r, false])) })
const OPENAI = { companies: { openai: { mode: 'key', keyHint: 'abcd', address: null, problem: null } }, smart: null, fast: null }
let start = NOW

beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', () => Promise.reject(new Error('No test reaches the internet')))
  makeTeam()
  saveAiSettings({ mode: 'key', keyHint: 'wxyz', monthlyCapUsd: 1000 })
  startAi()
})
beforeEach(() => { start = Date.now(); sqlite.exec('savepoint one'); brain() })
afterEach(async () => { await eventsSettled(); sqlite.exec('rollback to one; release one') })
afterAll(() => { useFakeModel(null); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('whose AI pays', () => {
  const plan = () => saveAiSettings({ mode: 'signin', keyHint: null })
  it('is only the plan of the first person for what they ask themselves, and a teammate hears why', async () => {
    plan()
    const said = await json<{ error: string; code: string }>(ask(KIM, 'POST', '/ai/chat', { message: 'Hello' }))
    expect(said).toMatchObject({ code: 'not_connected', error: "AI is connected with Olive's own plan, and that may only work for Olive. For you it needs an API key. Ask Olive to add one." })
    expect(asked).toEqual([])
    // The same for an admin, and for every other way to ask.
    for (const [who, at, body] of [[ADA, '/ai/chat', { message: 'Hi' }], [KIM, '/ai/reply', { contactId: SETS.kim.contact, channel: 'sms' }], [KIM, '/ai/rewrite', { text: 'Hi', how: 'shorter' }], [KIM, `/ai/brief/${SETS.kim.contact}`, {}], [KIM, '/ai/morning', {}], [KIM, '/ai/workflow-draft', { prompt: 'Text them' }]] as const) expect.soft((await ask(who, 'POST', at, body)).status, `${who} ${at}`).toBe(409)
    expect(asked).toEqual([])
    expect(await chat(FIRST_ID, 'Hello')).toContain('event: done')
    expect(asked.length).toBeGreaterThan(0)
  })
  it('says on every screen whether it works for them, and not how it is connected', async () => {
    plan()
    const [kim, owner] = [await json<AiStatus>(ask(KIM, 'GET', '/ai/status')), await json<AiStatus>(ask(FIRST_ID, 'GET', '/ai/status'))]
    expect(kim).toMatchObject({ connected: false, mode: null, keyHint: null, people: [] })
    expect(kim.why).toMatch(/API key/)
    expect(owner).toMatchObject({ connected: true, why: null, mode: 'signin' })
    expect((await json<any>(ask(KIM, 'GET', '/connections'))).ai).toEqual({ connected: false })
    expect((await json<any>(ask(FIRST_ID, 'GET', '/connections'))).ai).toEqual({ connected: true })
    expect(await json<ModelsView>(ask(KIM, 'GET', '/ai/models'))).toMatchObject({ models: [], uses: { smart: null, fast: null, best: null } })
    expect((await json<ModelsView>(ask(FIRST_ID, 'GET', '/ai/models'))).uses.smart).toMatch(/^claude\//)
  })
  it('goes to any company that has a key, for the teammate only', async () => {
    plan(); setSetting('ai_companies', OPENAI)
    expect(await json<AiStatus>(ask(KIM, 'GET', '/ai/status'))).toMatchObject({ connected: true, why: null })
    const view = await json<ModelsView>(ask(KIM, 'GET', '/ai/models'))
    expect([...new Set(view.models.map(m => m.company))]).toEqual(['openai'])
    expect(view.companies.find(c => c.key === 'openai')!.keyHint).toBeNull()
    await chat(KIM, 'Hello'); await chat(FIRST_ID, 'Hello')
    const models = all<{ member_id: string; model: string }>("select member_id, model from ai_runs where kind = 'assistant' and created_at >= ?", start)
    expect(models.find(m => m.member_id === KIM)!.model).toMatch(/^openai\//)
    expect(models.find(m => m.member_id === FIRST_ID)!.model).toMatch(/^claude-/)
    // Nor by picking a model of the plan.
    const picked = await json<{ error: string }>(ask(KIM, 'POST', '/ai/chat', { message: 'Hello', model: 'claude/claude-opus-5-6' }))
    expect(picked.error).toMatch(/plan of its own here, which only works for Olive/)
  })
  it('goes by who made an agent, whoever set it off', async () => {
    plan()
    const mine = await json<AgentView>(ask(KIM, 'POST', '/ai/agents', { name: 'Kims', instructions: 'Help', enabled: true, trigger: { type: 'event', event: 'tag_added' } }))
    const his = await json<AgentView>(ask(FIRST_ID, 'POST', '/ai/agents', { name: 'Olives', instructions: 'Help', enabled: true, trigger: { type: 'event', event: 'tag_added' } }))
    expect(mine.memberId).toBe(KIM)
    expect(mine).toMatchObject({ waits: true, why: expect.stringMatching(/For you it needs an API key/) })
    expect(his).toMatchObject({ waits: false, why: null })
    expect((await json<AgentView>(ask(FIRST_ID, 'GET', `/ai/agents/${mine.id}`))).why).toBe("AI is connected with Olive's own plan, and that may only work for Olive. What Kim Lee asks or makes needs an API key.")
    // Kim adds the tag, and the owner's agent goes on as before there was a team.
    const event: CrmEvent = { type: 'contact.tag_added', contactId: SETS.kim.contact, data: {}, actor: 'me', by: KIM, depth: 0 }
    await as(KIM, () => onAgentEvent(event))
    expect(one('select status, member_id from ai_runs where agent_id = ?', his.id)).toEqual({ status: 'done', member_id: null })
    const run = one('select status, error from ai_runs where agent_id = ?', mine.id)
    expect(run).toMatchObject({ status: 'skipped', error: expect.stringMatching(/What Kim Lee asks or makes needs an API key/) })
    // It is not lost: with a key it can catch up. Kim hears of it, and so does whoever looks after the team.
    expect((await json<AgentView>(ask(KIM, 'GET', `/ai/agents/${mine.id}`))).missed.map(m => m.id)).toEqual([SETS.kim.contact])
    expect([bell(KIM), bell(FIRST_ID), bell(SAM)]).toEqual([['Kims is waiting for AI'], ['Kims is waiting for AI'], []])
    // Not by hand either, neither hers by the owner nor his by her.
    expect((await ask(FIRST_ID, 'POST', `/ai/agents/${mine.id}/run`, { contactId: SETS.kim.contact })).status).toBe(409)
    expect((await ask(KIM, 'POST', `/ai/agents/${his.id}/run`, { contactId: SETS.kim.contact })).status).toBe(409)
  })
  it('goes by who made an automation, whoever set it off', async () => {
    plan()
    const step = (by: string) => runAs({ actor: 'workflow', by, eyes: null, looks: false, runId: SETS.kim.run, depth: 0 }, () => assertReady({ background: true }).company)
    expect(step(KIM)).toBe('claude')
    sqlite.prepare('update workflows set member_id = ? where id = ?').run(KIM, SHARED.workflow)
    expect(() => step(FIRST_ID)).toThrow(/What Kim Lee asks or makes needs an API key/)
    // With a key it counts as hers.
    setSetting('ai_companies', OPENAI)
    expect(step(FIRST_ID)).toBe('openai')
    await runAs({ actor: 'workflow', by: FIRST_ID, eyes: null, looks: false, runId: SETS.kim.run, depth: 0 }, () => askText({ kind: 'workflow', prompt: 'Write', contactId: SETS.kim.contact }))
    expect(one("select member_id from ai_runs where kind = 'workflow'")).toEqual({ member_id: KIM })
    // Not by way of an agent of the owner's either, also when it goes on after a yes.
    put('agents', { id: 'olives', name: 'Olives', instructions: 'Help', enabled: true, tools: [{ name: 'add_note', mode: 'ask' }] })
    const models: (string | undefined)[] = [], turn = async (t: Turn) => { models.push(one('select model from ai_runs where agent_id = ?', 'olives').model); await t.use('add_note', { contactId: SETS.kim.contact, body: 'Hi' }) }
    brain(turn, turn)
    const run = await runAs({ actor: 'workflow', by: FIRST_ID, eyes: null, looks: false, runId: SETS.kim.run, depth: 0 }, () => runAgent('olives', { contactId: SETS.kim.contact }))
    expect(run.model).toMatch(/^openai\//)
    setSetting('ai_companies', { companies: {}, smart: null, fast: null })
    await ask(FIRST_ID, 'POST', `/ai/approvals/${pending().id}/approve`, {})
    expect((await settledRun(run.id)).error).toMatch(/connect|key/i)
    expect(models).toHaveLength(1)
  })
  it('says it plainly when there is no AI at all', async () => {
    saveAiSettings({ mode: null, keyHint: null })
    expect((await json<AiStatus>(ask(KIM, 'GET', '/ai/status'))).why).toBe('Your team has no AI yet. Ask Olive to connect one.')
    expect((await json<AiStatus>(ask(FIRST_ID, 'GET', '/ai/status'))).why).toBeNull()
  })
})

describe('the limits', () => {
  it('count for everybody together, and for one teammate alone', async () => {
    // One dollar each for a chat, a brief and an agent, for Kim, Sam and nobody.
    const total = spentThisMonth()
    expect(as(KIM, () => spentThisMonth(), true)).toBe(total)
    const hers = spentByPerson(KIM)
    expect(hers).toBeGreaterThan(0)
    expect(hers).toBeLessThan(total)
    changeKim({ ai_cap_usd: hers })
    const said = await json<{ error: string; code: string }>(ask(KIM, 'POST', '/ai/chat', { message: 'Hello' }))
    expect(said).toMatchObject({ code: 'ai_limit', error: `You have used the $${hers} of AI you may use per month. An owner can raise the limit.` })
    expect(await chat(SAM, 'Hello')).toContain('event: done')
    changeKim({ ai_cap_usd: hers + 1 })
    expect(await chat(KIM, 'Hello')).toContain('event: done')
  })
  it('of a teammate also hold for the agents they made', () => {
    const before = spentByPerson(KIM), id = put('agents', { id: 'kims', name: 'Kims', instructions: 'Help', member_id: KIM, enabled: true })
    put('ai_runs', { id: 'by-itself', kind: 'agent', agent_id: id, status: 'done', cost_usd: 3, value_usd: 3 })
    expect(spentByPerson(KIM)).toBe(before + 3)
    changeKim({ ai_cap_usd: before + 2 })
    const { run } = startAgent(getAgent(id), { why: 'It is time.', outside: false })
    expect(run).toMatchObject({ status: 'skipped', error: `Kim Lee has used the $${before + 2} of AI they may use per month. An owner can raise the limit.` })
  })
  it('are shown to owners for everybody, and to a teammate only for themselves', async () => {
    changeKim({ ai_cap_usd: 25 })
    const owner = await json<AiStatus>(ask(FIRST_ID, 'GET', '/ai/status')), kim = await json<AiStatus>(ask(KIM, 'GET', '/ai/status'))
    expect(owner.people.find(p => p.id === KIM)).toEqual({ id: KIM, capUsd: 25, spentUsd: spentByPerson(KIM) })
    expect(owner.people.map(p => p.id)).toEqual([ADA, KIM, SAM])
    expect(owner.spentThisMonthUsd).toBe(spentThisMonth())
    expect(kim).toMatchObject({ monthlyCapUsd: 25, spentThisMonthUsd: spentByPerson(KIM), people: [] })
    expect((await json<ModelsView>(ask(KIM, 'GET', '/ai/models'))).companies.every(c => !c.spentThisMonthUsd && !c.keyHint)).toBe(true)
  })
})

describe('Ask AI acts as whoever asks', () => {
  it('is only told about what they may use', async () => {
    let seen: string[] = [], more = ''
    const look = () => brain(async t => { seen = t.offered; more = await t.use('more_tools', { topics: ['many', 'delete', 'automations', 'setup', 'numbers'] }) })
    look(); changeKim({ rights: {} }); await chat(KIM, 'Text everybody and delete the tag cold, and assign them to Sam')
    const may = [...seen, more].join()
    for (const no of ['message_people', 'tag_people', 'delete_record', 'delete_setup', 'draft_workflow', 'save_pipeline', 'update_business', 'change_agent']) expect.soft(may, no).not.toContain(`${no}:`)
    for (const no of ['message_people', 'delete_record', 'draft_workflow']) expect.soft(seen, no).not.toContain(no)
    expect(seen).toEqual(expect.arrayContaining(['find_contacts', 'send_sms', 'list_team', 'assign']))
    look(); await chat(FIRST_ID, 'Text everybody and delete the tag cold')
    expect([...seen, more].join()).toMatch(/message_people/)
    expect(seen).toContain('delete_record')
  })
  it('knows who asks and what they see, without a word about the others', async () => {
    await chat(KIM, 'What is new?', { context: { path: `/contacts/${SETS.kim.contact}` } })
    const [{ system, prompt }] = asked
    expect(prompt).toMatch(/This is for Kim Lee, who works here with Olive Owner/)
    expect(prompt).toMatch(/Who works here: Olive Owner, Ada Admin, Kim Lee, Sam Rivera/)
    expect(prompt).toMatch(/They only see part of the CRM/)
    expect(`${system}${prompt}`).not.toMatch(everybodys)
    await chat(FIRST_ID, 'What is new?')
    const owners = asked.find(r => r.prompt.includes('What is new?') && r !== asked[0] && r.tools?.length)!
    expect(owners.prompt).not.toMatch(/This is for/)
    // The same instructions for both, so they are only read once.
    expect(owners.system).toBe(system)
  })
  it('goes on after a restart with what they see', async () => {
    let found = ''
    brain(t => t.use('delete_record', { type: 'note', id: SETS.kim.note }), async t => { found = await t.use('find_contacts') })
    await chat(KIM, 'Delete that note')
    const { id, run_id } = pending()
    // The CRM closed right after the yes, and starts again. Nobody is behind that.
    sqlite.prepare("update approvals set status = 'approved', result = 'Deleted' where id = ?").run(id)
    recoverRuns()
    expect((await settledRun(run_id)).status).toBe('done')
    expect(found).toMatch(WORD.kim)
    expect(found).not.toMatch(everybodys)
  })
  it('uses the rights of that moment, and not those from when it was asked', async () => {
    let said = ''
    brain(t => t.use('delete_record', { type: 'note', id: SETS.kim.note }), async t => { said = await t.use('find_contacts') })
    await chat(KIM, 'Delete that note')
    const { id, run_id } = pending()
    changeKim({ rights: rights('delete') })
    const no = await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})
    expect([no.status, (await json<{ error: string }>(no)).error]).toEqual([403, 'You need the right "Delete and merge" for this. Ask an admin.'])
    expect(one('select status from approvals where id = ?', id)).toEqual({ status: 'pending' })
    expect(one('select id from notes where id = ?', SETS.kim.note)).toBeTruthy()
    // Allowed again, but no AI any more: what was said yes to is done, and nothing after it.
    changeKim({ rights: rights('ai') })
    expect((await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})).status).toBe(200)
    const run = await settledRun(run_id)
    expect(one('select id from notes where id = ?', SETS.kim.note)).toBeUndefined()
    expect(run.error).toMatch(/You need the right "Use AI"/)
    expect(said).toBe('')
  })
  it('stops in the middle when the right is taken away, or the person is gone', async () => {
    const said: string[] = []
    brain(async t => {
      changeKim({ rights: rights('automations') }); said.push(await t.use('get_agents'))
      changeKim({ sees: 'all' }); said.push(await t.use('find_contacts'))
      changeKim({ sees: 'own' }); said.push(await t.use('find_contacts'))
      changeKim({ rights: rights('ai') }); said.push(await t.use('find_contacts'))
      changeKim({ status: 'left' }); said.push(await t.use('find_contacts'))
    })
    await chat(KIM, 'What do the agents do?')
    expect(said[0]).toMatch(/You need the right "Automations and AI agents"|There is no tool/)
    expect(said[1]).toMatch(sams)
    expect(said[2]).not.toMatch(sams)
    expect(said[3]).toMatch(/You need the right "Use AI"/)
    expect(said[4]).toMatch(/not in the team any more/)
  })
  it('counts everything that goes in the title of a deletion, and names nobody hidden', async () => {
    put('smart_lists', { id: 'private', name: `${WORD.sam}private too`, filters: { match: 'all', conditions: [{ field: 'opportunity.pipeline_id', op: 'includes_any', value: [SHARED.pipeline] }] }, member_id: SAM })
    brain(t => t.use('delete_setup', { type: 'pipeline', id: 'Sales' }))
    await chat(KIM, 'Delete the pipeline Sales')
    // Kim sees 2 of the 6.
    expect(pending().title).toMatch(/^Delete the pipeline "Sales" and the 6 opportunities in it/)
    expect(pending().title).toMatch(/Something of a teammate's own uses it too/)
    expect(pending().title).not.toMatch(sams)
    await as(KIM, async () => expect(await useAs(TOOLS.find(t => t.name === 'delete_setup')!, { type: 'template', id: 'No such' }).catch((e: Error) => e.message)).not.toMatch(sams))
  })
  it('does not pass on the words of an error about somebody hidden', async () => {
    const tool = TOOLS.find(t => t.name === 'update_contact')!
    const said = await as(KIM, () => useAs(tool, { contactId: SETS.kim.contact, email: `${WORD.sam.toLowerCase()}@example.com` })).catch((e: Error) => e.message)
    expect(said).not.toMatch(sams)
  })
  it('goes out from the person on the card, also when the words are changed and the contact is somebody else\'s by then', async () => {
    let went: Record<string, unknown> | undefined, by: string | null | undefined
    const send = TOOLS.find(t => t.name === 'send_email')!, spy = vi.spyOn(send, 'run').mockImplementation(a => { went = a; by = currentActor().by; return 'Sent' })
    changeKim({ sees: 'all' })
    brain(t => t.use('send_email', { contactId: SETS.kim.contact, subject: 'Hello', body: 'The words' }))
    await chat(KIM, 'Email her')
    const { id, args } = pending(), { mailboxId } = JSON.parse(args)
    expect(mailboxId).toBeTruthy()
    const card = await json<ApprovalView>(ask(KIM, 'GET', `/ai/approvals/${id}`))
    expect(card.from).toBe(`Kim Lee, ${one('select email from mailboxes where id = ?', mailboxId).email}`)
    await ask(KIM, 'PATCH', `/ai/approvals/${id}`, { args: { body: 'Other words' } })
    sqlite.prepare('update contacts set assigned_id = ? where id = ?').run(SAM, SETS.kim.contact)
    await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})
    expect(went).toMatchObject({ body: 'Other words', mailboxId })
    expect(by).toBe(KIM)
    spy.mockRestore()
  })
  it('offers the open times of whoever writes in a suggested reply, and not somebody else\'s', async () => {
    const times = async (who: string) => { brain(); await ask(who, 'POST', '/ai/reply', { contactId: SETS.kim.contact, channel: 'sms' }); return /Open times you can offer \((\w+)/.exec(asked[0].prompt)?.[1] ?? null }
    expect([await times(FIRST_ID), await times(KIM)]).toEqual(['Demo', null])
    put('calendars', { id: 'kims-page', name: 'Kims', slug: 'kims', availability: { mon: [{ start: '00:00', end: '24:00' }], tue: [{ start: '00:00', end: '24:00' }], wed: [{ start: '00:00', end: '24:00' }], thu: [{ start: '00:00', end: '24:00' }], fri: [{ start: '00:00', end: '24:00' }] }, team: { mode: 'one', people: [{ id: KIM, share: 1 }], shareBy: 'free', assignedFirst: false, assignContact: false, keepPerson: false, guestPicks: false } })
    expect([await times(FIRST_ID), await times(KIM)]).toEqual(['Demo', 'Kims'])
  })
  it('keeps a chat and its title for whoever asked', async () => {
    const threadId = 'a-chat-of-kims'
    await chat(KIM, 'Hello', { threadId })
    await vi.waitFor(() => expect(one('select member_id, title from ai_threads where id = ?', threadId)).toEqual({ member_id: KIM, title: 'Something' }))
    for (const who of [FIRST_ID, ADA, SAM]) expect((await json<{ id: string }[]>(ask(who, 'GET', '/ai/threads'))).map(t => t.id)).not.toContain(threadId)
    expect((await json<{ id: string }[]>(ask(KIM, 'GET', '/ai/threads'))).map(t => t.id)).toContain(threadId)
  })
  it('tidies up old chats without deleting a file that is used where they do not see it', async () => {
    const file = put('files', { id: 'shown-file', name: 'a.pdf', mime: 'application/pdf', path: 'shown-file', folder: 'Ask AI', member_id: KIM })
    put('ai_runs', { id: 'gone', kind: 'assistant', thread_id: `deleted:${Date.now() - 3_600_000}:old-chat`, prompt: 'Old', file_ids: [file], member_id: KIM })
    sqlite.prepare('update approvals set args = ? where id = ?').run(JSON.stringify({ contactId: SETS.sam.contact, fileIds: [file] }), SETS.sam.question)
    await ask(KIM, 'GET', '/ai/threads')
    expect(one('select prompt from ai_runs where id = ?', 'gone')).toEqual({ prompt: '' })
    expect(one('select id from files where id = ?', file)).toBeTruthy()
  })
})

describe('agents in a team', () => {
  const agent = (more: object = {}) => getAgent(put('agents', { id: 'helper', name: 'Helper', instructions: 'Help', enabled: true, tools: [{ name: 'add_note', mode: 'ask' }, { name: 'notify_owner', mode: 'auto' }], ...more }))
  it('started by hand see and may do what whoever started them may, and by themselves they work for the CRM (trap 40)', async () => {
    agent()
    let found = ''
    const look = () => brain(async t => { found = await t.use('find_opportunities') })
    look(); const run = await json<{ id: string; memberId: string }>(ask(KIM, 'POST', '/ai/agents/helper/run', { task: 'List all open deals' }))
    await settledRun(run.id)
    expect(run.memberId).toBe(KIM)
    expect(found).toMatch(WORD.kim)
    expect(`${found}${asked[0].prompt}`).not.toMatch(everybodys)
    look(); const alone = await as(KIM, () => startAgent(getAgent('helper'), { why: 'It is time.', outside: false }).finished)
    expect(found).toMatch(sams)
    expect(alone.memberId).toBeNull()
    // What it said then is not for Kim.
    expect((await ask(KIM, 'GET', `/ai/runs/${alone.id}`)).status).toBe(404)
  })
  it('do what they were allowed to in the name of whoever started them, not of whoever says yes', async () => {
    agent()
    const note = TOOLS.find(t => t.name === 'add_note')!, was: unknown[] = [], spy = vi.spyOn(note, 'run').mockImplementation(() => { const { by, eyes, looks } = currentActor(); was.push([by, eyes?.sees, looks]); return 'Noted' })
    const ask1 = async (who: string) => { brain(t => t.use('add_note', { contactId: SETS.kim.contact, body: 'Hi' })); const r = await json<{ id: string }>(ask(who, 'POST', '/ai/agents/helper/run', { contactId: SETS.kim.contact })); await settledRun(r.id); return pending() }
    const q = await ask1(KIM)
    expect(q.asked_id).toBe(KIM)
    expect(await json<ApprovalView>(ask(ADA, 'POST', `/ai/approvals/${q.id}/approve`, {}))).toMatchObject({ status: 'approved', decidedId: ADA })
    expect(was).toEqual([[KIM, 'own', false]])
    // Whoever started it is gone before the yes: nothing is done in their name.
    const later = await ask1(KIM)
    changeKim({ status: 'left' })
    expect(await json<ApprovalView>(ask(ADA, 'POST', `/ai/approvals/${later.id}/approve`, {}))).toMatchObject({ status: 'failed', result: expect.stringMatching(/Kim Lee is paused or not in the team any more/) })
    expect(was).toHaveLength(1)
    spy.mockRestore()
  })
  it('that work by themselves are nobody\'s, also after a yes', async () => {
    agent()
    const was: unknown[] = [], spy = vi.spyOn(TOOLS.find(t => t.name === 'add_note')!, 'run').mockImplementation(() => { was.push([currentActor().by, currentActor().eyes]); return 'Noted' })
    brain(t => t.use('add_note', { contactId: SETS.kim.contact, body: 'Hi' }))
    await as(KIM, () => startAgent(getAgent('helper'), { contactId: SETS.kim.contact, why: 'It is time.', outside: false }).finished)
    expect(pending().asked_id).toBeNull()
    await ask(KIM, 'POST', `/ai/approvals/${pending().id}/approve`, {})
    expect(was).toEqual([[null, null]])
    spy.mockRestore()
  })
  it('send as whom they were told, and an edit of the words does not change that', async () => {
    const as = { kind: 'member', id: KIM, otherwise: 'usual' }, went: unknown[] = [], spy = vi.spyOn(TOOLS.find(t => t.name === 'send_email')!, 'run').mockImplementation(a => { went.push(a.as); return 'Sent' })
    for (const mode of ['ask', 'auto']) {
      sqlite.exec("delete from agents where id = 'helper'")
      agent({ tools: [{ name: 'send_email', mode }], scope: { sendAs: as } })
      brain(t => t.use('send_email', { contactId: SETS.nobody.contact, subject: 'Hello', body: 'The words' }))
      await startAgent(getAgent('helper'), { contactId: SETS.nobody.contact, why: 'It is time.', outside: false }).finished
      if (mode === 'auto') break
      await ask(ADA, 'PATCH', `/ai/approvals/${pending().id}`, { args: { body: 'Other words' } })
      expect((await json<ApprovalView>(ask(ADA, 'POST', `/ai/approvals/${pending().id}/approve`, {}))).args.body).toBe('Other words')
    }
    expect(went).toEqual([as, as])
    expect(as).toEqual((await json<AgentView>(ask(ADA, 'PATCH', '/ai/agents/helper', { scope: { sendAs: as } }))).scope.sendAs)
    spy.mockRestore()
  })
  it('need a yes from somebody who may do that by hand', async () => {
    agent()
    const { id } = requestApproval({ tool: 'delete_record', args: { type: 'contact', id: SETS.kim.contact }, title: 'Delete Kim\'s', contactId: SETS.kim.contact, agentId: 'helper' })
    changeKim({ rights: rights('delete') })
    expect((await json<ApprovalView>(ask(KIM, 'GET', `/ai/approvals/${id}`))).may).toBe(false)
    expect((await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})).status).toBe(403)
    expect(one('select status, decided_id from approvals where id = ?', id)).toEqual({ status: 'pending', decided_id: null })
    changeKim({ rights: ALL })
    expect((await ask(KIM, 'POST', `/ai/approvals/${id}/approve`, {})).status).toBe(200)
    expect(one('select status, decided_id from approvals where id = ?', id)).toEqual({ status: 'approved', decided_id: KIM })
  })
  it('ask whoever is meant, or everybody who may decide, once in a while and not for every question', () => {
    agent()
    const about = (contactId: string, more: object = {}) => requestApproval({ tool: 'send_sms', args: { contactId, body: 'Hi' }, title: 'Text them', contactId, agentId: 'helper', ...more })
    about(SETS.kim.contact); about(SETS.kim.contact)
    expect([bell(KIM), bell(SAM), bell(FIRST_ID), bell(ADA)]).toEqual([['Your OK is needed'], [], ['Your OK is needed'], ['Your OK is needed']])
    about(SETS.sam.contact, { askedId: SAM })
    expect([bell(SAM), bell(KIM).length, bell(ADA).length]).toEqual([['Your OK is needed'], 1, 1])
    // Whoever is asked and does not see the person cannot say yes, so the others hear of it.
    sqlite.exec('delete from notifications')
    about(SETS.sam.contact, { askedId: KIM })
    expect([bell(KIM), bell(SAM), bell(FIRST_ID)]).toEqual([[], ['Your OK is needed'], ['Your OK is needed']])
  })
  it('hand over to whoever has the contact, or to whom they were told', async () => {
    const hand = async (contactId: string, handTo?: object) => { sqlite.exec("delete from agents where id = 'helper'"); agent(handTo ? { hand_to: handTo } : {}); start = Date.now(); sqlite.exec('delete from notifications'); brain(t => t.use('notify_owner', { title: 'Please look' })); await startAgent(getAgent('helper'), { contactId, why: 'It is time.', outside: false }).finished; return Object.fromEntries([['owner', FIRST_ID], ['ada', ADA], ['kim', KIM], ['sam', SAM]].filter(([, id]) => bell(id).length).map(([n]) => [n, true])) }
    expect(await hand(SETS.kim.contact)).toEqual({ kim: true })
    expect(await hand(SETS.nobody.contact)).toEqual({ owner: true })
    expect(await hand(SETS.sam.contact, { kind: 'members', ids: [ADA] })).toEqual({ ada: true })
    // Somebody who does not see the contact would hear nothing, so the first person does.
    expect(await hand(SETS.sam.contact, { kind: 'members', ids: [KIM] })).toEqual({ owner: true })
    expect(await hand(SETS.kim.contact, { kind: 'everyone' })).toEqual({ owner: true, ada: true, kim: true })
  })
  it('belong to whoever made them, and saving one tells nothing about people they do not see', async () => {
    sqlite.prepare("update ai_runs set created_at = ?, status = 'done' where id = ?").run(NOW + 60_000, SETS.sam.agentRun)
    const said = await (await ask(KIM, 'PATCH', `/ai/agents/${SHARED.agent}`, { description: 'Other', handTo: { kind: 'everyone' } })).text()
    expect(said).toContain('"handTo":{"kind":"everyone"}')
    expect(said).not.toMatch(everybodys)
    expect(as(KIM, () => saveAgent(null, { name: 'New' })).memberId).toBe(KIM)
  })
})

describe('questions about the team', () => {
  const list = TOOLS.find(t => t.name === 'list_team')!, give = TOOLS.find(t => t.name === 'assign')!
  const read = (who: string, args: object = {}) => runAs({ actor: 'agent', by: who, eyes: eyesOf(memberOf(who)!), looks: true, depth: 1 }, () => useAs(list, args))
  it('say who has what, as far as the person asking sees it', async () => {
    const said = await read(FIRST_ID)
    expect(said).toMatch(/Kim Lee \(id .+\): 1 contacts, 1 open opportunities worth \$123, 2 open tasks, 1 coming appointments/)
    expect(said).toMatch(/Unassigned: 1 contacts/)
    sqlite.prepare('update members set away_until = ?, title = ? where id = ?').run(NOW + 86_400_000, 'Sales', SAM)
    const sam = await read(FIRST_ID, { person: 'sam' })
    expect(sam).toMatch(/Sales, away until/)
    expect(sam).toMatch(/Sammarker call them/)
    expect(sam).toMatch(/Waiting for an answer:\n- \[Sammarker Person\]/)
    // Kim is not told that Sam has nothing, only because she does not see it.
    const hers = await read(KIM), kims = await read(KIM, { person: 'Sam Rivera' })
    expect(hers).toMatch(/Kim Lee \(id .+\): 1 contacts/)
    expect(hers).toMatch(/Sam Rivera \(id [\w-]+\), Sales, away until [^:]+:\d\d [AP]M\n/)
    expect(hers).not.toMatch(/Unassigned/)
    expect(kims).toMatch(/Only what this person may see is in here/)
    expect(kims).not.toMatch(sams)
    await expect(read(KIM, { person: 'Zoe' })).rejects.toThrow(/Nobody in the team is called "Zoe"/)
  })
  it('are done right away when somebody says so, and only with a team', () => {
    const said = ['Give my leads in Austin to Kim', 'Please hand Maya over to Sam', 'Give me a list of my leads', 'Who has Maya?']
    expect([said.map(s => asksForChange(s, true)), said.map(s => asksForChange(s))]).toEqual([[true, true, false, false], [false, false, false, false]])
  })
  it('can end in giving things to somebody, with the right to it, and asks first when it is many', async () => {
    const plain = put('contacts', { id: 'plain', first_name: 'Plain', assigned_id: KIM }), args = { what: 'contacts', ids: [plain], to: ['Sam'] }
    expect(give.title(args)).toBe('Give Plain to Sam Rivera')
    expect(give.title({ ...args, to: ['Sam', 'Ada'] })).toBe('Share Plain out between Sam Rivera and Ada Admin')
    changeKim({ rights: rights('give') })
    await expect(as(KIM, () => useAs(give, args))).rejects.toThrow(/Give things to teammates/)
    changeKim({ rights: ALL })
    expect(await as(KIM, () => useAs(give, args))).toBe('Done. Sam Rivera got 1')
    expect(one('select assigned_id from contacts where id = ?', plain)).toEqual({ assigned_id: SAM })
    // Hers is gone now, so she does not get it back by naming it.
    await expect(as(KIM, () => useAs(give, { ...args, to: ['me'] }))).rejects.toThrow(/not found/)
    const many = Array.from({ length: 26 }, (_, i) => put('contacts', { id: `m-${i}`, first_name: 'Many', assigned_id: KIM }))
    expect([give.careful!({ ...args, ids: many }), give.careful!({ ...args, ids: many.slice(1) })]).toEqual([true, false])
    // By a filter it finds only what she sees.
    const all = { match: 'any', conditions: [{ field: 'contact.first_name', op: 'contains', value: 'marker' }] }
    await as(KIM, () => useAs(give, { what: 'contacts', filters: all, to: [] })).catch(() => {})
    expect(one('select assigned_id from contacts where id = ?', SETS.sam.contact)).toEqual({ assigned_id: SAM })
  })
})

describe('alone', () => {
  beforeEach(() => { sqlite.exec("delete from sessions; delete from members; update contacts set assigned_id = null; update ai_runs set member_id = null") })
  it('nothing is different, except that things can be yours', async () => {
    saveAiSettings({ mode: 'signin' })
    let seen: string[] = [], more = ''
    brain(async t => { seen = t.offered; more = await t.use('more_tools', { topics: ['history', 'setup'] }); await t.use('send_sms', { contactId: SETS.kim.contact, body: 'Hi' }) })
    const { finished } = startChat({ message: 'Who is Kimmarker, and assign it to me?' })
    const run = await finished
    expect(run.memberId).toBeNull()
    expect([...seen, more].join()).not.toMatch(/list_team/); expect([...seen, more].join()).toMatch(/\bassign\b/)
    expect(`${asked[0].system}${asked[0].prompt}`).not.toMatch(/list_team|Who works here|This is for/)
    const [q] = all<{ args: string; asked_id: string | null; id: string }>("select * from approvals where run_id = ?", run.id)
    expect([JSON.parse(q.args), q.asked_id]).toEqual([{ contactId: SETS.kim.contact, body: 'Hi' }, null])
    stopRun(run.id)
    expect(one('select decided_id from approvals where id = ?', q.id)).toEqual({ decided_id: null })
    requestApproval({ tool: 'send_sms', args: { contactId: SETS.kim.contact, body: 'Hi' }, title: 'Text them', contactId: SETS.kim.contact, agentId: SHARED.agent })
    expect(all('select title, member_id, kind from notifications where created_at >= ?', start)).toEqual([{ title: 'Your OK is needed', member_id: null, kind: 'question' }])
    const find = TOOLS.find(t => t.name === 'find_contacts')!, give = TOOLS.find(t => t.name === 'assign')!
    expect(String(await find.run({}))).not.toMatch(/assigned/)
    await give.run({ what: 'contacts', ids: [SETS.kim.contact], to: ['me'] }); expect(one('select assigned_id from contacts where id = ?', SETS.kim.contact)).toEqual({ assigned_id: FIRST_ID })
    expect(String(await find.run({}))).toMatch(/, assigned to /)
  })
})
