import { eq, like, or } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelChoice } from '../shared/models.ts'
import { NEEDS } from '../shared/needs.ts'
import type { WorkflowStep } from '../shared/types.ts'
import { saveAgent } from '../server/ai/agents.ts'
import { keepList, specsOf } from '../server/ai/catalog.ts'
import { askJson, askText, saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { choose, connectCompany, disconnectCompany, pointAtFakes } from '../server/ai/companies.ts'
import { startAi } from '../server/ai/index.ts'
import { research } from '../server/ai/research.ts'
import { app } from '../server/app.ts'
import { agents, aiRuns, db, notifications, settings, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled } from '../server/lib/bus.ts'
import { removeSetting, setSecret } from '../server/lib/settings.ts'
import { createContact } from '../server/services/contacts.ts'
import { needsForAi, needStates } from '../server/services/needs.ts'
import { setupView } from '../server/services/setup.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { enrollAs, restart, tick, workflowsSettled } from '../server/workflows/engine.ts'
import { getRun, getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, publish, saveWorkflow } from '../server/workflows/store.ts'
import { type Brain, FakeModels, GOOD_KEYS } from './fake-models.ts'

// Whoever runs these tests may be signed in to Claude Code. That is not looked at.
vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

/** Automations with every AI company, over the wire to stand-ins. */
const fakes = new FakeModels()
const link = (company: 'openai' | 'gemini' | 'mistral') => connectCompany(company, { mode: 'key', key: GOOD_KEYS[company] })
const says = (brain: Brain) => { fakes.brain = brain }
const models = () => fakes.asked.flatMap(a => (a.heard ? [a.heard.body.model as string] : []))
const post = async (url: string, body: unknown) => { const res = await app.request(`http://localhost:4747/api${url}`, { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }, { door: 'home' }); return { status: res.status, body: await res.json() } }
const settled = async () => { await workflowsSettled(); await eventsSettled() }
const write = (model?: ModelChoice): WorkflowStep => ({ id: 'ai_write_1', type: 'ai_write', config: { prompt: 'Write a line', ...(model && { model }) } })
const made = (steps: WorkflowStep[]) => createWorkflow({ name: 'Welcome', graph: { triggers: [{ id: 't', type: 'manual', config: {} }], steps }, settings: { window: null } })
let n = 0
const enter = async (w: { id: string }) => { const got = enrollAs(getWorkflow(w.id), { contactId: createContact({ name: 'Maya Chen', email: `maya${++n}@example.com` }).id }, { type: 'manual' }); await settled(); if (!('run' in got)) throw new Error(got.why); return got.run.id }
const start = (w: { id: string }) => { publish(w.id); return enter(w) }
const alerts = () => db.select().from(notifications).all().map(x => ({ title: x.title, body: x.body, link: x.link }))

beforeAll(async () => { seed(); startAi(); await fakes.start(); pointAtFakes(fakes.base) })
afterAll(() => fakes.stop())
beforeEach(async () => {
  await settled(); restart()
  db.delete(workflows).run(); db.delete(aiRuns).run(); db.delete(agents).run(); db.delete(notifications).run()
  db.delete(settings).where(or(eq(settings.key, 'ai_companies'), like(settings.key, 'ai_key%'), like(settings.key, '%alert%'))).run()
  saveAiSettings({ mode: null, keyHint: null, paused: false, monthlyCapUsd: 20, problem: null })
  useFakeModel(null); fakes.forget(); says(async () => ({ text: 'Ready' }))
})

describe('an automation', () => {
  it('writes with the model of the step, and with the default when it has none of its own', async () => {
    await link('openai'); await link('gemini'); fakes.forget()
    await start(made([write()])); await start(made([write('gemini/gemini-4-carbon')])); await start(made([write('fast')]))
    expect(models()).toEqual(['gpt-6.2-sol', 'gemini-4-carbon', 'gpt-6-luna'])
    choose({ smart: 'gemini/gemini-4-neon' }); fakes.forget()
    await start(made([write()]))
    expect(models()).toEqual(['gemini-4-neon'])
  })
  it('starts an agent with the model of that agent', async () => {
    await link('openai'); await link('mistral'); fakes.forget()
    const { id } = saveAgent(null, { name: 'Helper', instructions: 'Help.', model: 'mistral/mistral-5-flash' } as never)
    const run = await start(made([{ id: 'ai_agent_1', type: 'ai_agent', config: { agentId: id } }]))
    expect([getRun(run)!.status, models()]).toEqual(['completed', ['mistral-5-flash']])
    // Its company is gone, while another one is there.
    const waits = made([{ id: 'ai_agent_1', type: 'ai_agent', config: { agentId: id } }]); publish(waits.id)
    disconnectCompany('mistral'); fakes.forget()
    const late = await enter(waits)
    expect([getRun(late)!.status, logsOf(late)[0].detail]).toEqual(['waiting', expect.stringMatching(/^Waiting for AI\. Connect Mistral in Settings first, or choose another model\. Trying again/)])
    expect(models()).toEqual([])
  })
  it('waits when a model is taken away, and goes on with the one you choose instead', async () => {
    await link('openai')
    const w = made([write('openai/gpt-6.3-astra')]); publish(w.id)
    keepList('openai', specsOf('openai').filter(m => m.id !== 'gpt-6.3-astra')); fakes.forget()
    const id = await enter(w)
    expect([getRun(id)!.status, models()]).toEqual(['waiting', []])
    expect(alerts()).toEqual([{ title: 'Automations are waiting for AI', body: 'ChatGPT does not offer GPT-6.3 Astra any more. Choose another model. They carry on by themselves once that is done.', link: '/settings/connections#ai' }])
    saveWorkflow(w.id, { graph: { triggers: w.draft.triggers, steps: [write('openai/gpt-6-luna')] } })
    publish(w.id, { people: 'move' }); await settled(); tick(Date.now() + 1000); await settled()
    expect([getRun(id)!.status, models()]).toEqual(['completed', ['gpt-6-luna']])
  })
  it('says before it is turned on that a model is not there any more', async () => {
    const { id } = saveAgent(null, { name: 'Helper', instructions: 'Help.', model: 'gemini/gemini-4-neon' } as never)
    const w = made([write('openai/gpt-1'), { id: 'ai_agent_1', type: 'ai_agent', config: { agentId: id } }, { id: 'ai_write_2', type: 'ai_write', config: { prompt: 'x' } }, { ...write('grok/grok-1'), id: 'ai_write_3', disabled: true }])
    const said = () => checkWorkflow(w.id).problems.map(p => [p.stepId, p.message])
    // Without any AI that is said once, for all of it.
    expect(said()).toEqual([])
    await link('openai')
    expect(said()).toEqual([
      ['ai_write_1', '"AI write" cannot work. ChatGPT does not offer GPT-1 any more. Choose another model'],
      ['ai_agent_1', 'Helper cannot work. Connect Gemini in Settings first, or choose another model'],
    ])
    await link('gemini')
    saveWorkflow(w.id, { graph: { ...w.draft, steps: [write('openai/gpt-6-luna'), ...w.draft.steps.slice(1)] } })
    expect(said()).toEqual([])
  })
  it('says before it is turned on that the model of a research cannot look anything up', async () => {
    await link('openai')
    const all = specsOf('openai'), only = (id: string) => keepList('openai', all.map(m => (m.id === id ? { ...m, can: { ...m.can, tools: false } } : m)))
    const problems = (type: string, model?: ModelChoice) => checkWorkflow(made([{ id: `${type}_1`, type, config: { prompt: 'x', ...(model && { model }) } }]).id).problems.map(p => p.message)
    only('gpt-6-luna')
    expect(problems('ai_research', 'openai/gpt-6-luna')).toEqual(['"AI research" cannot work. GPT-6 Luna can only write and not look anything up. Choose another model'])
    choose({ fast: 'openai/gpt-6-luna' })
    expect([problems('ai_research').length, problems('ai_research', 'smart'), problems('ai_write', 'openai/gpt-6-luna')]).toEqual([1, [], []])
    choose({ fast: null }); keepList('openai', all)
  })
})

it('stops a research at the monthly limit before it begins, also with a model on this computer that costs nothing', async () => {
  await connectCompany('ollama', { mode: 'local' }); setSecret('search_key', `pplx-example${'1'.repeat(20)}`)
  const look = () => research({ title: 'x', contactId: null, ctx: { contact: {}, company: {} }, prompt: 'x', output: '', accounts: [], depth: 'normal', model: 'smart' })
  fakes.forget(); expect((await look()).text).toBe('Ready')
  db.insert(aiRuns).values({ kind: 'other', costUsd: 21 }).run(); fakes.forget()
  await expect(look()).rejects.toMatchObject({ code: 'ai_limit' })
  expect(models()).toEqual([])
  removeSetting('search_key')
})

describe('writing for an automation', () => {
  it('takes the default, or the one that was picked for it', async () => {
    await link('openai'); await link('gemini')
    says(async r => (/You write one email/.test(r.system) ? { text: '', data: { wordings: [{ subject: 'Hello', body: 'Hi there' }] } } : { text: '{"name": "Greet", "triggers": [], "steps": [{"id": "ai_write_1", "type": "ai_write", "config": {"prompt": "Say hello", "model": "gemini/gemini-4-neon"}}]}' }))
    const w = createWorkflow({ name: 'Mail', graph: { triggers: [], steps: [{ id: 'send_email_1', type: 'send_email', config: { subject: '', html: '', thread: 'new' } }] } }), email = (model?: string) => post('/workflows/write', { workflowId: w.id, stepId: 'send_email_1', prompt: 'Say hello', model }), draft = (model?: string) => post('/ai/workflow-draft', { prompt: 'Greet people', model })
    fakes.forget()
    expect((await email()).body).toMatchObject({ wordings: [{ subject: 'Hello' }] })
    expect((await email('gemini/gemini-4-neon')).status).toBe(200)
    expect((await draft()).body.graph.steps[0].config.model).toBe('gemini/gemini-4-neon')
    expect((await draft('gemini/gemini-4-carbon')).status).toBe(200)
    expect([...new Set(models())]).toEqual(['gpt-6.2-sol', 'gemini-4-neon', 'gemini-4-carbon'])
    expect((await draft('nobody/x')).status).toBe(400)
  })
  it('does not think long about small things, whichever company does them', async () => {
    const thought: unknown[] = []
    saveAiSettings({ mode: 'key' })
    useFakeModel(async r => { thought.push(r.effort); return { text: 'ok', data: { wordings: [] } } })
    await askText({ kind: 'other', prompt: 'hi' })
    await askJson({ kind: 'other', prompt: 'hi', schema: { safeParse: (data: unknown) => ({ success: true, data }) } as never })
    await askJson({ kind: 'other', prompt: 'hi', effort: 'medium', schema: { safeParse: (data: unknown) => ({ success: true, data }) } as never })
    expect(thought).toEqual(['low', 'low', 'medium'])
  })
})

describe('needing an AI', () => {
  it('is met by any company, and names none of them before', async () => {
    expect(JSON.stringify(NEEDS.ai)).not.toMatch(/claude/i)
    expect([needStates().ai, setupView().connected.openai]).toEqual(['off', false])
    await link('mistral')
    expect([needStates().ai, setupView().connected.mistral, setupView().connected.claude]).toEqual(['on', true, false])
    expect(needsForAi()).toContain('- AI (Mistral): connected')
  })
})
