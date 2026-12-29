import fs from 'node:fs'
import path from 'node:path'
import { eq, like, or } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { COMPANY, type CompanyKey, type ModelId, type ModelsView } from '../shared/models.ts'
import { aboutPart, type ConnectionCard } from '../shared/connections.ts'
import type { AgentToolSetting, AiRun } from '../shared/types.ts'
import { app } from '../server/app.ts'
import { getAgent, saveAgent, startAgent } from '../server/ai/agents.ts'
import { approve, listApprovals } from '../server/ai/approvals.ts'
import { KNOWN, pick, specsOf } from '../server/ai/catalog.ts'
import { startChat } from '../server/ai/chat.ts'
import { aiSettings, aiStatus, askJson, askText, callModel, saveAiSettings, spentThisMonth, useFakeModel } from '../server/ai/client.ts'
import { choose, connectCompany, disconnectCompany, idOf, isBest, isConnected, pointAtFakes, refreshLists, runName, spentBy, target } from '../server/ai/companies.ts'
import { startAi } from '../server/ai/index.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { costOf, viaCompany } from '../server/ai/providers/drive.ts'
import { explain, worthAgain } from '../server/ai/providers/problems.ts'
import { shapeOf, toolsFor } from '../server/ai/providers/schema.ts'
import { pace, SaidNo } from '../server/ai/providers/wire.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { aiRuns, agents, approvals, db, messages, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled } from '../server/lib/bus.ts'
import { getSetting } from '../server/lib/settings.ts'
import { createContact } from '../server/services/contacts.ts'
import { saveFile } from '../server/services/files.ts'
import { pdf, PNG } from './samples.ts'
import { type Brain, FakeModels, FAKES, GOOD_KEYS, LISTS, specFor, type FakeCompany } from './fake-models.ts'

// Whoever runs these tests may be signed in to Claude Code. That is not looked at.
vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

const fakes = new FakeModels()
let n = 0
const person = (name = 'Maya Chen') => createContact({ name, phone: `+1415777${String(1000 + ++n)}`, email: `m${++n}@example.com` })
const req = (method: string, url: string, body?: unknown) => app.request(`http://localhost:4747/api${url}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const link = (company: FakeCompany) => connectCompany(company, company === 'ollama' ? { mode: 'local' } : { mode: 'key', key: GOOD_KEYS[company] })
const run = (id: string) => db.select().from(aiRuns).where(eq(aiRuns.id, id)).get() as AiRun
const tool = (name: string, does: (a: any) => string | Promise<string> = () => 'found', input = z.object({ q: z.string().optional() })) => ({ name, description: `Does ${name}`, input, run: async (a: unknown) => ({ text: await does(a) }) })
const usage = (): ModelRequest['usage'] => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
/** Straight to one company, without the CRM around it. */
const direct = (company: FakeCompany, more: Partial<ModelRequest> = {}, spec = specFor(company)) => {
  const request: ModelRequest = { system: 'Be brief.', prompt: 'Who is Zoë?', model: 'smart', effort: 'low', maxTurns: 5, signal: AbortSignal.timeout(20_000), usage: usage(), ...more }
  return { request, reply: viaCompany(spec, async () => ({ base: `${fakes.base}/${company}`, headers: { [company === 'gemini' ? 'x-goog-api-key' : 'authorization']: `${company === 'gemini' ? '' : 'Bearer '}${GOOD_KEYS[company]}` } }))(request) }
}
const says = (brain: Brain | string) => { fakes.brain = typeof brain === 'string' ? async () => ({ text: brain }) : brain }

beforeAll(async () => { seed(); startAi(); await fakes.start(); pointAtFakes(fakes.base) })
afterAll(() => fakes.stop())
beforeEach(async () => {
  await eventsSettled()
  db.delete(approvals).run(); db.delete(aiRuns).run(); db.delete(agents).run(); db.delete(notifications).run(); db.delete(settings).where(or(eq(settings.key, 'ai_companies'), like(settings.key, 'ai_key%'))).run()
  saveAiSettings({ mode: null, keyHint: null, paused: false, monthlyCapUsd: 20, problem: null })
  useFakeModel(null); fakes.forget(); fakes.keys = { ...GOOD_KEYS }; says('Ready')
  Object.assign(pace, { again: [5, 10], silence: 120_000 })
})
afterEach(() => vi.restoreAllMocks())

describe.each(FAKES)('%s', company => {
  it('uses tools, several at once too, and brings back what it thought exactly as it was', async () => {
    const heard: string[] = [], ran: unknown[] = []
    says(async r => {
      r.onText?.('Let me look, schön. ')
      const use = (name: string, a: object = {}) => r.tools!.find(t => t.name === name)!.run(a)
      const [one, two] = await Promise.all([use('look', { q: 'Zoë 🙂' }), use('count')]), bad = await use('fail')
      heard.push(one.text, two.text, bad.text)
      return { text: `Zoë — ${one.text}` }
    })
    let streamed = ''
    const { request, reply } = direct(company, { onText: d => { streamed += d }, tools: [tool('look', a => { ran.push(a); return 'found Zoë' }), tool('count', () => '3'), { ...tool('fail'), run: async () => ({ text: 'No such person', failed: true }) }] })
    expect(await reply).toEqual({ text: 'Zoë — found Zoë' })
    expect(ran).toEqual([{ q: 'Zoë 🙂' }])
    expect(heard).toEqual(['found Zoë', '3', 'No such person'])
    expect(streamed).toBe('Let me look, schön. Zoë — found Zoë')
    // Three questions of 40 tokens in and 8 out, each of them counted.
    expect(fakes.reqs(company)).toHaveLength(3)
    expect(request.usage).toMatchObject({ input: 120, output: 24 })
    expect(request.usage.usd).toBeCloseTo(company === 'openrouter' ? 3 * 0.00123 : company === 'grok' ? 3 * 0.0012345 : costOf(specFor(company).price!, { input: 120, output: 24, cacheRead: 0, cacheWrite: 0 }), 9)
  })
  it('stops after as many turns as it may take, and never answers with half an answer', async () => {
    says(async r => { for (let i = 0; i < 9; i++) await r.tools![0].run({}); return { text: 'never' } })
    expect(await direct(company, { maxTurns: 2, tools: [tool('look')] }).reply).toEqual({ text: '', outOfTurns: true })
    says('A long and lovely answer that breaks off')
    fakes.rude[company] = [{ status: 200, body: null, after: 4 }]
    await expect(direct(company).reply).rejects.toMatchObject({ code: 'overloaded' })
  })
  it('fits an answer to a shape, and has it corrected once when it does not', async () => {
    const schema = z.object({ name: z.string().max(40), age: z.number().int().nullable(), kind: z.enum(['a', 'b']) }), good = { name: 'Zoë', age: null, kind: 'a' as const }
    says(async () => ({ text: '', data: good }))
    expect((await direct(company, { schema }).reply).data).toEqual(good)
    let asked = 0
    says(async r => { if (++asked === 1) return { text: 'Sure! ```json\n{"name":"Zoë","age":"old","kind":"a"}\n```' }; expect(r.prompt).toMatch(/age: /); return { text: `Here you are:\n${JSON.stringify(good)}` } })
    expect(await direct(company, { schema }).reply).toMatchObject({ data: good, repaired: true })
    expect(asked).toBe(2)
  })
  it('really hangs up when it is stopped, and still counts what was said by then', async () => {
    const stop = new AbortController()
    says(async r => { r.onText?.('This goes on and on and on'); await r.tools![0].run({}); await new Promise(() => {}); return { text: '' } })
    const { request, reply } = direct(company, { signal: stop.signal, tools: [tool('look', () => { setTimeout(() => stop.abort(), 60); return 'x' })] })
    await expect(reply).rejects.toThrow()
    await vi.waitFor(() => expect(fakes.hungUp).toBe(1))
    expect(request.usage.output).toBeGreaterThan(0)
  })
  it('asks again when it is busy, but not once an answer has begun', async () => {
    fakes.rude[company] = [{ status: 503, body: { error: { message: 'busy' } } }, { status: 500, body: { error: { message: 'oops' } } }]
    expect((await direct(company).reply).text).toBe('Ready')
    fakes.forget()
    fakes.rude[company] = [{ status: 200, body: null, after: 3, event: { type: 'error', event_type: 'error', error: { code: 'server_is_overloaded', message: 'overloaded' } } }]
    await expect(direct(company).reply).rejects.toMatchObject({ code: 'overloaded' })
    expect(fakes.reqs(company)).toHaveLength(1)
  })
  it('connects with a key that works, shows nobody the key, and lists what can be used', async () => {
    const answer = await req('POST', `/ai/companies/${company}/connect`, company === 'ollama' ? { mode: 'local' } : { mode: 'key', key: GOOD_KEYS[company] }), text = await answer.text(), view = JSON.parse(text) as ModelsView
    expect([answer.status, view.companies.find(c => c.key === company)]).toEqual([200, expect.objectContaining({ connected: true, mode: company === 'ollama' ? 'local' : 'key', keyHint: company === 'ollama' ? null : GOOD_KEYS[company].slice(-4), problem: null })])
    if (company !== 'ollama') expect(text).not.toContain(GOOD_KEYS[company])
    expect(view.companies.filter(c => c.connected)).toHaveLength(1)
    // It is the only one, so it does everything.
    expect(view.uses.smart).toBe(`${company}/${pick(company, 'smart')!.id}`)
    expect(view.models.every(m => m.company === company)).toBe(true)
    expect((await askText({ kind: 'other', prompt: 'hi' })).text).toBe('Ready')
    const card = (await (await req('GET', '/connections/cards')).json() as ConnectionCard[]).find(c => c.key === company)!
    expect(card).toMatchObject({ state: 'on', problem: null })
    expect((await (await req('GET', '/connections')).json()).ai).toEqual({ connected: true })
    expect((await (await req('DELETE', `/ai/companies/${company}`)).json() as ModelsView).companies.some(c => c.connected)).toBe(false)
    expect(getSetting(`ai_key_${company}`)).toBeNull()
  })
  it('does all three steps of "Test it"', async () => {
    await link(company)
    says(async r => { const t = r.tools?.find(x => x.name === 'word_of_the_day'); return { text: t ? (await t.run({})).text.split(' ').at(-1)! : 'Ready' } })
    await req('POST', `/connections/${company}/test`, {})
    const card = async () => (await (await req('GET', '/connections/cards')).json() as ConnectionCard[]).find(c => c.key === company)!
    await vi.waitFor(async () => expect((await card()).test?.state).not.toBe('running'), 10_000)
    expect((await card()).test!.steps.map(s => [s.title, s.state])).toEqual([['Allowed to run', 'ok'], ['Reading its list of models', 'ok'], ['Answering a short question', 'ok'], ['Using a tool of the CRM', 'ok']])
  })
  it('answers in Ask AI, asks before it writes to somebody, and carries on after the yes', async () => {
    await link(company)
    const c = person()
    says(async r => {
      if (r.prompt.includes('The title, in')) return { text: 'Text Maya' }
      if (r.prompt.includes('carries on now')) return { text: 'It went out.' }
      const t = r.tools!.find(x => x.name === 'send_sms')!
      return { text: (await t.run({ contactId: c.id, body: 'Hi Maya' })).text.startsWith('Not done yet') ? 'It is waiting for you.' : 'SENT WITHOUT ASKING' }
    })
    const r = await startChat({ message: 'Text Maya hi' }).finished
    expect(r).toMatchObject({ status: 'needs_approval', output: 'It is waiting for you.', model: `${company}/${pick(company, 'smart')!.id}` })
    expect(db.select().from(messages).where(eq(messages.contactId, c.id)).all()).toEqual([])
    await approve(listApprovals('pending')[0].id); await eventsSettled()
    await vi.waitFor(() => expect(run(r.id).status).toBe('done'))
    expect(run(r.id).output).toBe('It went out.')
  })
})

describe('what a company refuses is put in words it takes', () => {
  it('every tool of the CRM, for every company', () => {
    const all = TOOLS.map(t => ({ name: t.name, description: t.description, input: t.input, run: async () => ({ text: '' }) }))
    for (const company of FAKES) {
      const made = toolsFor(company, all), text = JSON.stringify(made)
      expect(made.map(t => t.name)).toEqual(TOOLS.map(t => t.name))
      expect(made.every(t => /^[a-zA-Z_][\w-]{0,63}$/.test(t.name) && t.parameters.type === 'object' && t.parameters.properties)).toBe(true)
      expect(text).not.toMatch(/"(\$schema|propertyNames|pattern)":/)
    }
  })
  it('names with other signs, or the same after they were cut', () => {
    const long = 'a'.repeat(80), made = toolsFor('openai', [tool('do.this now'), tool(`${long}1`), tool(`${long}2`), tool('9lives')])
    expect(made.map(t => t.name)).toEqual(['do_this_now', 'a'.repeat(60), `${'a'.repeat(60)}_2`, '_9lives'])
  })
  it('holds a model to a shape only where nothing is open', () => {
    expect(shapeOf('openai', z.object({ a: z.string(), b: z.array(z.object({ c: z.literal('x') })) })).strict).toBe(true)
    expect(shapeOf('openai', z.object({ a: z.string().optional() })).strict).toBe(false)
    expect(shapeOf('openai', z.object({ a: z.record(z.string(), z.string()) })).strict).toBe(false)
    expect(JSON.stringify(shapeOf('gemini', z.object({ a: z.literal('x') })).schema)).toContain('"enum":["x"]')
  })
  it('asks a new model more simply when it does not take the finer points', async () => {
    const no = { status: 400, body: { error: { message: "Unsupported value: 'low' is not supported with this model.", type: 'invalid_request_error', code: 'unsupported_value' } } }
    fakes.rude.perplexity = [no]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const spec = { ...specFor('perplexity'), id: 'someone/new', efforts: ['low'] }, schema = z.object({ ok: z.boolean() })
    says(async () => ({ text: '', data: { ok: true } }))
    expect((await direct('perplexity', { schema }, spec).reply).data).toEqual({ ok: true })
    expect((await direct('perplexity', { schema }, spec).reply).data).toEqual({ ok: true })
    const bodies = fakes.reqs('perplexity').map(h => h.body)
    // The first one was refused before it was read. From then on it is asked simply right away.
    expect(bodies).toHaveLength(2)
    for (const b of bodies) { expect(b).not.toHaveProperty('response_format'); expect(b).not.toHaveProperty('reasoning_effort'); expect(b.messages[0].content).toContain('JSON schema') }
  })
})

describe('pictures and files', () => {
  const files = [{ kind: 'image' as const, mime: 'image/png', name: 'logo.png', data: PNG.toString('base64') }, { kind: 'pdf' as const, mime: 'application/pdf', name: 'offer.pdf', data: pdf('Twelve chairs').toString('base64') }]
  it.each(FAKES)('%s sees what it can, and gets the words of the rest', async company => {
    await direct(company, { files }).reply
    const [h] = fakes.reqs(company), { can } = specFor(company)
    expect([h.pictures.length, h.pdfs.length]).toEqual([can.pictures ? 1 : 0, can.pdf ? 1 : 0])
    expect(h.prompt).toContain('File: logo.png'); expect(h.prompt).toContain('File: offer.pdf')
    if (!can.pdf) expect(h.prompt).toContain('Twelve chairs')
    if (!can.pictures) expect(h.prompt).toContain('A picture that you cannot see')
    expect(h.prompt.endsWith('Who is Zoë?')).toBe(true)
  })
  it('says before the question that a model cannot look at a picture', async () => {
    await link('groq')
    const f = saveFile({ name: 'logo.png', mime: 'image/png', data: PNG })
    expect(() => startChat({ message: 'What is this?', fileIds: [f.id] })).toThrow('GPT-OSS 120B cannot look at pictures, so "logo.png" is of no use to it. Choose another model, or take the picture out.')
    expect((await startChat({ message: 'What is this?', fileIds: [f.id], model: 'groq/qwen/qwen3.8-27b' }).finished).status).toBe('done')
    expect(db.select().from(aiRuns).all().filter(r => r.kind === 'assistant')).toHaveLength(1)
  })
  it('takes no more pictures than fit, and says which ones it cannot see', async () => {
    const spec = specsOf('groq').find(m => m.id === 'qwen/qwen3.8-27b')!
    await direct('groq', { files: Array.from({ length: 5 }, () => files[0]) }, spec).reply
    expect(fakes.reqs('groq')[0].pictures).toHaveLength(3)
    expect(fakes.reqs('groq')[0].prompt.match(/A picture that you cannot see/g)).toHaveLength(2)
  })
})

describe('the lists', () => {
  it('leave out what is not for this, and put the well-known ones first under their own names', async () => {
    for (const c of FAKES) await link(c)
    const ids = (c: FakeCompany) => specsOf(c).map(m => m.id)
    expect(ids('openai')).toEqual(['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-7-nova'])
    expect(ids('gemini')).toEqual(['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-carbon', 'gemini-4-neon'])
    expect(ids('grok')).toEqual(['grok-4.7', 'grok-4.3', 'grok-4.6'])
    expect(ids('openrouter')).toEqual(['anthropic/claude-sonnet-5.6', 'openai/gpt-6-luna', 'anthropic/claude-opus-5.6', 'someone/words-only'])
    expect(ids('mistral')).toEqual(['mistral-5-flash', 'mistral-5-nano', 'mistral-large-4-0', 'mistral-small-2603', 'ministral-8b-2512'])
    expect(ids('groq')).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'meta-models/muse-spark-open'])
    expect(ids('perplexity')).toEqual(['perplexity/glm-5.3', 'perplexity/glm-5.3-flash', 'openai/gpt-6.2-sol'])
    // One that runs in Ollama's cloud would send what you ask away.
    expect(ids('ollama')).toEqual(['gemma4:latest', 'tiny:1b'])
    const view = await (await req('GET', '/ai/models')).json() as ModelsView, model = (id: string) => view.models.find(m => m.id === id)!
    expect(model('openai/gpt-7-nova')).toMatchObject({ name: 'GPT-7 Nova', top: false, tier: null, price: null })
    expect(model('openai/gpt-6.2-sol')).toMatchObject({ name: 'GPT-6.2 Sol', top: true, tier: 'smart', price: { input: 2, output: 10 }, can: { tools: true, pictures: true, pdf: true } })
    expect(model('openrouter/someone/words-only').can.tools).toBe(false)
    expect(model('grok/grok-4.7').price).toEqual({ input: 2, output: 6 })
    expect(model('ollama/tiny:1b')).toMatchObject({ can: { tools: false }, context: 8192, price: { input: 0, output: 0 } })
    expect(view.models.findIndex(m => !m.top)).toBeGreaterThan(view.models.findLastIndex(m => m.top))
  })
  it('are read again once a day, and stay as they were when that fails', async () => {
    await link('openai')
    const before = LISTS.openai
    LISTS.openai = { data: [{ id: 'gpt-6.2-sol', created: 1 }, { id: 'gpt-8-orion', created: 2 }] }
    try {
      await refreshLists(Date.now() + 3_600_000); expect(specsOf('openai')).toHaveLength(5)
      await refreshLists(Date.now() + 25 * 3_600_000); expect(specsOf('openai').map(m => m.id)).toEqual(['gpt-6.2-sol', 'gpt-8-orion'])
      LISTS.openai = { data: [] }
      expect((await req('POST', '/ai/companies/openai/refresh')).status).toBe(200)
      expect(specsOf('openai')).toHaveLength(2)
    } finally { LISTS.openai = before }
    // Kept in a file of this computer, without a key in it.
    const file = fs.readFileSync(path.join(process.env.CRM_DATA_DIR!, 'ai-models.json'), 'utf8')
    expect(file).toContain('gpt-8-orion'); expect(file).not.toContain(GOOD_KEYS.openai)
  })
})

describe('connecting', () => {
  it('refuses a wrong key in plain words, and keeps nothing', async () => {
    for (const c of FAKES.filter(x => x !== 'ollama')) {
      fakes.keys[c] = 'another'
      const res = await req('POST', `/ai/companies/${c}/connect`, { mode: 'key', key: GOOD_KEYS[c] })
      expect([c, res.status, await res.json()]).toEqual([c, 400, { error: `${COMPANY[c].by} does not accept this key. Copy all of it again, or make a new one.`, code: 'connect_failed' }])
      expect([isConnected(c), getSetting(`ai_key_${c}`)]).toEqual([false, null])
    }
  })
  it('never sends something else that was pasted by mistake', async () => {
    const no = async (c: FakeCompany, key: string) => (await (await req('POST', `/ai/companies/${c}/connect`, { mode: 'key', key })).json()).error
    expect(await no('openai', 'sk-ant-api03-abcdefghijklmnop')).toBe('That is a Claude API key. Copy the one from OpenAI instead. It starts with sk-.')
    expect(await no('grok', GOOD_KEYS.groq)).toBe('That is a Groq key. Copy the one from xAI instead. It starts with xai-.')
    expect(await no('mistral', 'my password 1234567')).toMatch(/not a whole key/)
    expect(await no('openai', GOOD_KEYS.openrouter)).toMatch(/That is an OpenRouter key/)
    expect(await no('gemini', 'short')).toMatch(/not a whole key/)
    expect(fakes.asked).toEqual([])
    // Only a model on this computer is one that nothing leaves this computer for.
    expect((await (await req('POST', '/ai/companies/ollama/connect', { mode: 'local', address: 'http://example.com:11434' })).json()).error).toMatch(/has to run on this computer/)
  })
  it('says when there is no credit, and when Google would read along', async () => {
    fakes.rude.openai = [{ status: 429, body: { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: 'You exceeded your current quota' } } }]
    await expect(link('openai')).rejects.toMatchObject({ code: 'connect_failed', message: 'Your OpenAI account is out of credit. Add some there, or choose another model.' })
    // The free kind of key answers the small question, but not the one to a model that has to be paid.
    let asked = 0
    says(async () => { if (++asked === 1) fakes.rude.gemini = [{ status: 429, body: { error: { code: 'quota_exceeded', message: 'limit: 0' } } }]; return { text: 'Ready' } })
    await expect(link('gemini')).rejects.toThrow(/no billing yet, so Google may read/)
    expect(isConnected('gemini')).toBe(false)
  })
  it('says of a key Perplexity refuses that AI chat needs paid credit, on the card as well', async () => {
    const NEEDS_PAID = 'AI chat needs paid API credit, and free sign-up credit does not count.', no = (status: number, message: string, type?: string) => { fakes.rude.perplexity = [{ status, body: { error: { message, type } } }] }
    const why = async () => aboutPart('perplexity', (await (await req('POST', '/ai/companies/perplexity/connect', { mode: 'key', key: GOOD_KEYS.perplexity })).json()).error)
    no(403, 'Sign-up credits do not unlock this API')
    expect(await why()).toBe(`Perplexity does not let this key in for AI chat. ${NEEDS_PAID} AI search is not affected by this.`)
    no(403, 'This model is not open to your organization')
    expect(await why()).toMatch(/^Perplexity does not let this key use GLM 5\.3 Flash for AI chat\. .* AI search is not affected by this\.$/)
    no(401, 'You exceeded your current quota, add credits', 'insufficient_quota')
    expect(await why()).toBe(`Your Perplexity account is out of credit for AI chat. Add some there, or choose another model. ${NEEDS_PAID}`)
    no(403, 'Not available in your country')
    expect(await why()).toBe('Perplexity is not available in your country.')
    fakes.keys.perplexity = 'another'
    expect(await why()).toBe(`Perplexity does not accept this key for AI chat. Copy all of it again, or make a new one. ${NEEDS_PAID} AI search is not affected by this.`)
    fakes.keys.perplexity = GOOD_KEYS.perplexity
    await link('perplexity'); no(403, 'Sign-up credits do not unlock this API')
    await expect(askText({ kind: 'other', prompt: 'hi' })).rejects.toThrow(/does not let this key in/)
    const cards = await (await req('GET', '/connections/cards')).json() as ConnectionCard[]
    expect(cards.find(c => c.key === 'perplexity')!.problem!.text).toBe(`Perplexity does not let this key in for AI chat. ${NEEDS_PAID} AI search is not affected by this.`)
    expect(db.select().from(notifications).all().at(-1)!.body).toMatch(/^Perplexity does not let this key in for AI chat\./)
    expect(cards.find(c => c.key === 'search')).toMatchObject({ state: 'off', problem: null })
  })
  it('says when Ollama is not there or empty', async () => {
    const before = LISTS.ollama
    LISTS.ollama = { models: [] }
    try { await expect(link('ollama')).rejects.toThrow(/there is no model in it yet/) } finally { LISTS.ollama = before }
    await expect(connectCompany('ollama', { mode: 'local', address: 'http://127.0.0.1:9' })).rejects.toThrow('Ollama does not answer. Open it on this computer and try again.')
  })
})

describe('which model does what', () => {
  it('is Claude when Claude is connected, and nothing changes by itself afterwards', async () => {
    saveAiSettings({ mode: 'signin' })
    expect([idOf('smart'), runName('smart'), runName('best')]).toEqual(['claude/claude-sonnet-5-6', 'claude-sonnet-5-6', 'claude-opus-5-6'])
    await link('openai')
    expect([idOf('smart'), idOf('fast'), idOf('best')]).toEqual(['claude/claude-sonnet-5-6', 'claude/claude-haiku-5-5', 'claude/claude-opus-5-6'])
  })
  it('keeps working with the one that was there first when another one is added', async () => {
    await link('openai'); await link('mistral')
    expect([idOf('smart'), idOf('fast'), idOf('best')]).toEqual(['openai/gpt-6.2-sol', 'openai/gpt-6-luna', 'openai/gpt-6.3-astra'])
    disconnectCompany('openai')
    expect(idOf('smart')).toBe('mistral/mistral-5-flash')
    await link('openai')
    expect(idOf('smart')).toBe('mistral/mistral-5-flash')
  })
  it('follows what you pick, one for everything and one for the quick jobs', async () => {
    await link('openai'); await link('gemini')
    const view = await (await req('PATCH', '/ai/models', { smart: 'gemini/gemini-4-neon', fast: 'openai/gpt-6-luna' })).json() as ModelsView
    expect(view).toMatchObject({ chosen: { smart: 'gemini/gemini-4-neon', fast: 'openai/gpt-6-luna' }, uses: { smart: 'gemini/gemini-4-neon', fast: 'openai/gpt-6-luna', best: 'gemini/gemini-4-carbon' } })
    await askText({ kind: 'other', prompt: 'hi', model: 'fast' }); await askText({ kind: 'other', prompt: 'hi' })
    expect(fakes.asked.filter(a => a.heard).slice(-2).map(a => a.heard!.body.model)).toEqual(['gpt-6-luna', 'gemini-4-neon'])
    expect((await (await req('PATCH', '/ai/models', { smart: null })).json() as ModelsView).chosen).toEqual({ smart: null, fast: 'openai/gpt-6-luna' })
    expect((await req('PATCH', '/ai/models', { smart: 'nobody/x' })).status).toBe(400)
    expect((await (await req('PATCH', '/ai/models', { smart: 'openai/gpt-1' })).json()).code).toBe('model_gone')
    expect(isBest('openai/gpt-6.3-astra') && isBest('claude/claude-opus-5-6') && !isBest('smart')).toBe(true)
  })
  it('does not make a model the default that cannot use tools', async () => {
    await link('openrouter')
    expect((await (await req('PATCH', '/ai/models', { smart: 'openrouter/someone/words-only' })).json()).error).toMatch(/cannot look things up or change anything here/)
    expect((await req('PATCH', '/ai/models', { fast: 'openrouter/someone/words-only' })).status).toBe(200)
    // It says so before a chat, and an agent does not run without its tools either.
    expect(() => startChat({ message: 'hi', model: 'openrouter/someone/words-only' })).toThrow('Words Only cannot look things up or change anything here')
    expect((await startAgent(getAgent(saveAgent(null, { name: 'Bot', instructions: 'Help.', model: 'openrouter/someone/words-only' }).id), { contactId: null, why: '', outside: false, byHand: true }).finished)).toMatchObject({ status: 'failed', error: expect.stringContaining('only works for writing') })
    // Writing works without tools, and without being held to a shape.
    says(async () => ({ text: '', data: { ok: true } }))
    expect((await askJson({ kind: 'other', prompt: 'hi', model: 'fast', schema: z.object({ ok: z.boolean() }) })).data).toEqual({ ok: true })
  })
  it('never takes another model than the one that was chosen', async () => {
    await link('openai')
    const a = getAgent(saveAgent(null, { name: 'Bot', instructions: 'Help.', model: 'gemini/gemini-helium' }).id), c = person()
    const err = await Promise.resolve().then(() => startAgent(a, { contactId: c.id, why: '', outside: false, byHand: true })).then(() => null, e => e)
    expect(err).toMatchObject({ code: 'not_connected', message: 'Connect Gemini in Settings first, or choose another model', data: { company: 'gemini', model: 'gemini/gemini-helium' } })
    expect(startAgent(a, { contactId: c.id, why: '', outside: true }).run).toMatchObject({ status: 'skipped', error: err.message })
    fakes.rude.openai = [{ status: 429, body: { error: { code: 'credit_balance_exhausted', message: 'x' } } }]
    await link('mistral')
    const res = await req('POST', '/ai/rewrite', { text: 'hi', how: 'fix' })
    expect([res.status, await res.json()]).toEqual([429, { error: 'Your OpenAI account is out of credit. Add some there, or choose another model.', code: 'ai_limit', data: { company: 'openai', model: 'openai/gpt-6-luna', until: null } }])
    expect(fakes.reqs('mistral').at(-1)!.prompt).toBe('Say ready.')
    // It is remembered for that company alone, said once, and gone with the next answer.
    expect(db.select().from(notifications).all().map(x => x.title)).toEqual(['ChatGPT has stopped answering'])
    expect((await (await req('GET', '/ai/models')).json() as ModelsView).companies.filter(x => x.problem).map(x => x.key)).toEqual(['openai'])
    expect((await aiStatus()).problem).toMatchObject({ code: 'credits' })
    await askText({ kind: 'other', prompt: 'hi' })
    expect((await aiStatus()).problem).toBeNull()
  })
  it('carries on with the same model after a yes, also when the default changed meanwhile', async () => {
    await link('openai'); await link('mistral')
    const c = person()
    says(async r => { if (/carries on now/.test(r.prompt)) return { text: 'Done.' }; await r.tools!.find(t => t.name === 'send_sms')!.run({ contactId: c.id, body: 'Hi' }); return { text: 'Asked.' } })
    const a = getAgent(saveAgent(null, { name: 'Bot', instructions: 'Help.', tools: [{ name: 'send_sms', mode: 'ask' }] satisfies AgentToolSetting[] }).id)
    const r = await startAgent(a, { contactId: c.id, why: 'Test.', outside: false, byHand: true }).finished
    expect(r).toMatchObject({ status: 'needs_approval', model: 'openai/gpt-6.2-sol' })
    choose({ smart: 'mistral/mistral-5-flash' as ModelId })
    fakes.forget()
    await approve(listApprovals('pending')[0].id); await eventsSettled()
    await vi.waitFor(() => expect(run(r.id).status).toBe('done'))
    expect(fakes.asked.map(x => x.company)).toEqual(['openai'])
  })
  it('knows a Claude model by the name it had before', () => {
    saveAiSettings({ mode: 'signin' })
    expect(target('claude/claude-opus-4-1')).toMatchObject({ id: 'claude/claude-opus-5-6', tier: 'best' })
  })
})

describe('cost', () => {
  it('counts a model without a price as the dearest one there, so the limit still holds', async () => {
    await link('openai')
    const dearest = Math.max(...KNOWN.openai.map(k => k.price!.input + k.price!.output))
    expect(target('openai/gpt-7-nova')!.spec!.price).toMatchObject({ input: 10, output: 50 })
    expect(dearest).toBe(60)
    expect(specsOf('openai').find(m => m.id === 'gpt-7-nova')!.price).toBeNull()
    says(async r => { r.usage.input = 1; return { text: 'ok' } })
    const { runId, costUsd } = await askText({ kind: 'other', prompt: 'hi', model: 'openai/gpt-7-nova' })
    expect(costUsd).toBeCloseTo((40 * 10 + 8 * 50) / 1e6, 9)
    expect([run(runId).model, run(runId).costUsd]).toEqual(['openai/gpt-7-nova', costUsd])
    expect(spentBy(0)).toEqual({ openai: costUsd })
    saveAiSettings({ monthlyCapUsd: costUsd / 2 })
    await expect(askText({ kind: 'other', prompt: 'hi' })).rejects.toMatchObject({ code: 'ai_limit' })
  })
  it('lets a model on this computer go on, because it costs nothing', async () => {
    await link('ollama')
    db.insert(aiRuns).values({ kind: 'other', costUsd: 50, model: 'openai/gpt-6.2-sol' }).run()
    const { costUsd } = await askText({ kind: 'other', prompt: 'hi' })
    expect([costUsd, spentThisMonth()]).toEqual([0, 50])
    await link('mistral')
    await expect(askText({ kind: 'other', prompt: 'hi', model: 'mistral/mistral-5-flash' })).rejects.toMatchObject({ code: 'ai_limit' })
  })
  it('knows the higher price of long prompts and of busy hours', () => {
    const { price } = KNOWN.openai[0], used = (input: number) => ({ input, output: 1000, cacheRead: 0, cacheWrite: 0 })
    expect(costOf(price!, used(100_000))).toBeCloseTo(0.21, 9)
    expect(costOf(price!, used(300_000))).toBeCloseTo(1.2 + 0.015, 9)
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 2) })
    try {
      const flash = KNOWN.deepseek[0].price!, busy = costOf(flash, used(1e6))
      vi.setSystemTime(Date.UTC(2026, 11, 23, 12))
      expect(busy).toBeCloseTo(2 * costOf(flash, used(1e6)), 9)
    } finally { vi.useRealTimers() }
  })
})

describe('when a company says no', () => {
  const no = (status: number, body: unknown, headers = {}) => new SaidNo(status, body, new Headers(headers))
  const e = (code: string | number | null, message = '', type = '') => ({ error: { code, message, type } })
  it.each<[CompanyKey, SaidNo, string, RegExp]>([
    ['openai', no(401, e('invalid_api_key')), 'key', /OpenAI did not accept/], ['openai', no(429, e('project_spend_limit_exceeded')), 'plan_limit', /spending limit that is set in your OpenAI account/], ['openai', no(429, e('rate_limit_exceeded'), { 'retry-after': '30' }), 'plan_limit', /limit of your OpenAI account/],
    ['openai', no(503, e('server_is_overloaded')), 'overloaded', /very busy/], ['openai', no(400, e('context_length_exceeded')), 'too_big', /more than This model can take in/], ['openai', no(404, e('model_not_found')), 'model_gone', /does not offer/], ['openai', no(400, e('invalid_prompt', 'flagged')), 'ai_refused', /declined/], ['openai', no(403, e('unsupported_country_region_territory', 'Country, region, or territory not supported')), 'key', /not available in your country/],
    ['gemini', no(401, e('authentication')), 'key', /can take a minute/], ['gemini', no(402, e('payment_required')), 'credits', /out of credit/], ['gemini', no(400, e('spii')), 'ai_refused', /sensitive personal details/], ['gemini', no(429, e('quota_exceeded')), 'plan_limit', /limit of your Google account/], ['gemini', no(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid', details: [{ reason: 'API_KEY_INVALID' }] } }), 'key', /did not accept/],
    ['grok', no(400, { code: 'invalid-argument', error: 'Incorrect API key provided: xa***' }), 'key', /xAI did not accept/], ['grok', no(429, { code: 'x', error: 'The model is at capacity' }), 'overloaded', /very busy/],
    ['openrouter', no(402, e(402, 'This request requires more credits')), 'credits', /out of credit/], ['openrouter', no(403, e(403, 'Key limit exceeded. $5 of $5 used')), 'plan_limit', /spending limit/], ['openrouter', no(404, e(404, 'No endpoints found matching your data policy')), 'model_gone', /without learning from what is sent/],
    ['mistral', no(401, { detail: 'Invalid API Key' }), 'key', /Mistral AI did not accept/], ['mistral', no(402, { code: '2309', message: 'limit' }), 'plan_limit', /spending limit/], ['mistral', no(402, { code: '2314', message: 'You need a subscription' }), 'credits', /out of credit/], ['mistral', no(429, { code: '3505', message: 'Not enough capacity available' }), 'overloaded', /very busy/], ['mistral', no(400, { code: '3059', message: 'too long' }), 'too_big', /can take in/],
    ['deepseek', no(402, e(null, 'Insufficient Balance')), 'credits', /out of credit/], ['groq', no(413, e('rate_limit_exceeded', 'Request too large')), 'too_big', /can take in/], ['groq', no(413, e('rate_limit_exceeded', 'Request too large on tokens per minute (TPM): Limit 8000')), 'plan_limit', /too little per minute/],
    ['perplexity', no(401, e(null, 'You exceeded your current quota, add credits', 'insufficient_quota')), 'credits', /out of credit/], ['perplexity', no(402, e(null, "The model 'x' requires usage tier 2 or higher")), 'model_closed', /opens after you have bought more credit/],
    ['ollama', no(404, { error: 'model "x" not found' }), 'model_gone', /not in Ollama any more/], ['ollama', no(500, { error: 'model requires more system memory' }), 'ai_failed', /too big for this computer/],
  ])('%s %#', (company, err, code, message) => {
    expect(explain(company, err)).toMatchObject({ code, message: expect.stringMatching(message) })
  })
  it('waits a moment only where that helps', () => {
    expect(worthAgain('openai', no(429, e('rate_limit_exceeded'), { 'retry-after': '3' }))).toBe(3000)
    expect(worthAgain('openai', no(429, e('rate_limit_exceeded'), { 'retry-after': '300' }))).toBeNull()
    expect(worthAgain('openai', no(429, e('credit_balance_exhausted')))).toBeNull()
    expect(worthAgain('openai', no(503, e('x'), { 'x-should-retry': 'false' }))).toBeNull()
    expect(worthAgain('groq', no(400, e('tool_use_failed', 'Failed to call a function')))).toBe(0)
    expect(worthAgain('gemini', no(401, e('authentication')))).toBeNull()
  })
  it('gives up on one that says nothing at all', async () => {
    pace.silence = 80
    says(async () => { await new Promise(() => {}); return { text: '' } })
    await expect(direct('mistral').reply).rejects.toMatchObject({ code: 'overloaded', message: /stopped halfway/ })
  })
  it('says a call took too long in the name of whoever it was', async () => {
    await link('grok')
    says(async () => { await new Promise(() => {}); return { text: '' } })
    await expect(callModel({ system: 's', prompt: 'p', timeoutMs: 80 })).rejects.toMatchObject({ code: 'ai_timeout', message: 'Grok took too long to answer. Try again.', data: { company: 'grok', model: 'grok/grok-4.7' } })
  })
  it('keeps secrets out of the log', async () => {
    const said: unknown[] = []
    vi.spyOn(console, 'error').mockImplementation((...a) => { said.push(...a) })
    fakes.rude.openai = [{ status: 418, body: { error: { message: 'teapot' } } }]
    await link('openai').catch(() => {})
    expect(JSON.stringify(said)).toContain('teapot'); expect(JSON.stringify(said)).not.toContain(GOOD_KEYS.openai)
    expect(aiSettings().problem).toBeNull()
  })
})
