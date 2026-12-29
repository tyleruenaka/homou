import { QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AiRunView } from '../shared/ai.ts'
import { COMPANIES, COMPANY, companyOf, fullName, isModelChoice, limitsOf, plainName, priceWords, ranOn, unfit, type AiProblem, type CompanyKey, type CompanyState, type Model, type ModelId, type ModelsView } from '../shared/models.ts'

vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { queryClient } = await import('../web/src/lib/queries')
const { brokenAt, closest, insteadOf, MODELS_KEY, resolve } = await import('../web/src/features/models/data')
const { AiNotice, asProblem, NOT_CONNECTED } = await import('../web/src/features/ai/notice')
const { lineOf, ModelPicker } = await import('../web/src/features/models/picker')
const { chatModel } = await import('../web/src/features/chat/store')

const ALL = { tools: true, pictures: true, pdf: true }
const model = (id: ModelId, tier: Model['tier'], more: Partial<Model> = {}): Model => ({ id, company: companyOf(id)!, name: plainName(id), top: true, tier, price: { input: 2, output: 10 }, can: ALL, context: 1_000_000, ...more })
const MODELS = [
  model('claude/claude-sonnet-5-6', 'smart'), model('claude/claude-haiku-5-5', 'fast'), model('claude/claude-opus-5-6', 'best'),
  model('openai/gpt-6.2-sol', 'smart'), model('openai/gpt-6-luna', 'fast'), model('openai/gpt-7-nova', null, { top: false, price: null }),
  model('groq/some/words-only', 'smart', { can: { tools: false, pictures: false, pdf: false } }), model('ollama/gemma4:latest', null, { price: { input: 0, output: 0 } }),
]
const CREDITS: AiProblem = { code: 'credits', message: 'Your Anthropic account is out of credit.', until: null }
/** What the server would say with these connected. The first one is the default. */
function world(on: CompanyKey[], more: { problems?: Partial<Record<CompanyKey, AiProblem>>; listedAt?: number | null } = {}): ModelsView {
  const models = MODELS.filter(m => on.includes(m.company)), of = (tier: string) => models.find(m => m.company === on[0] && m.tier === tier)?.id ?? null
  const companies = COMPANIES.map((key): CompanyState => ({ key, connected: on.includes(key), mode: on.includes(key) ? 'key' : null, keyHint: null, signin: null, address: null, problem: more.problems?.[key] ?? null, spentThisMonthUsd: 0, listedAt: more.listedAt === undefined ? 1 : more.listedAt }))
  const view = { companies, models, uses: { smart: of('smart'), fast: of('fast'), best: of('best') }, chosen: { smart: null, fast: null }, listens: null }
  queryClient.setQueryData(MODELS_KEY, view)
  return view
}
const html = (el: ReactElement) => renderToStaticMarkup(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, el)))
beforeEach(() => queryClient.clear())

describe('the words about a model', () => {
  it('takes the three old words and a model by its id, and nothing else', () => {
    for (const good of ['fast', 'smart', 'best', 'openai/gpt-6.2-sol', 'openrouter/mistralai/some-model', 'ollama/qwen3:8b']) expect(isModelChoice(good), good).toBe(true)
    for (const bad of ['', 'clever', 'openai/', 'nobody/model', 'gpt-6.2-sol', 'openai/a b', null, 3, `openai/${'x'.repeat(300)}`]) expect(isModelChoice(bad), String(bad)).toBe(false)
  })
  it('knows what answered, also in runs from before there was a choice', () => {
    expect([ranOn('claude-sonnet-5-6'), ranOn('grok/grok-4.7'), ranOn('something'), ranOn(null)]).toEqual(['claude/claude-sonnet-5-6', 'grok/grok-4.7', null, null])
    expect(fullName('claude/claude-haiku-5-5-20260912')).toBe('Claude Haiku 5.5')
    expect(['openai/gpt-6.2-sol', 'openrouter/mistralai/mistral-large', 'groq/openai/gpt-oss-120b'].map(id => plainName(id as ModelId))).toEqual(['GPT-6.2 Sol', 'Mistral Large', 'GPT-OSS 120b'])
  })
  it('gives a price people can picture, and never calls an unknown one free', () => {
    const at = (input: number, output: number) => priceWords(model('openai/x', null, { price: { input, output } }))
    expect([at(0.1, 0.5), at(2, 10), at(100, 500), at(0, 0)]).toEqual(['Under 1¢ an answer', 'About 3¢ an answer', 'About $1.30 an answer', 'Free'])
    expect(priceWords(model('openai/x', null, { price: null }))).toBe('Price not known yet')
    expect(priceWords(model('openai/x', null), 'signin')).toBe('In your ChatGPT plan')
  })
  it('says what it cannot do before it is chosen', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 24) })
    onTestFinished(() => { vi.useRealTimers() })
    const words = MODELS.find(m => m.id === 'groq/some/words-only')!, grok = model('grok/grok-4.7', 'smart', { can: { ...ALL, pdf: false }, endsOn: '2027-01-14' })
    expect(unfit(words, 'tools')).toMatch(/only works for writing/)
    expect(unfit(words, 'words')).toBeNull()
    expect(limitsOf(words)).toEqual(['Only writes. Cannot look things up or change anything', 'Cannot see pictures or scans'])
    expect(lineOf(grok)).toBe('Right for almost everything. Cannot read scanned PDFs. Goes away on Jan 14, 2027')
    expect(limitsOf(MODELS[0])).toEqual([])
  })
  it('tells for every company how to get in', () => {
    for (const key of COMPANIES) {
      const { steps, keyUrl, billingUrl, gives } = COMPANY[key]
      expect(steps, key).toHaveLength(key === 'perplexity' ? 0 : 3)
      // The cards are one line high.
      expect(gives.length, key).toBeLessThanOrEqual(54)
      if (key !== 'ollama') for (const url of [keyUrl, billingUrl]) expect(url, key).toMatch(/^https:\/\//)
    }
  })
})

describe('what a choice comes down to', () => {
  it('follows the default, and keeps a model that was chosen by name', () => {
    const view = world(['claude', 'openai'])
    expect(resolve(view, 'smart')).toMatchObject({ id: 'claude/claude-sonnet-5-6', name: 'Claude Sonnet 5.6', short: 'Sonnet 5.6', gone: false })
    expect(resolve(view, 'openai/gpt-6-luna')).toMatchObject({ company: 'openai', name: 'GPT-6 Luna', gone: false })
  })
  it('knows a model that is gone, but not only because the list has not been read', () => {
    expect(resolve(world(['openai']), 'claude/claude-sonnet-5-6').gone).toBe(true)
    expect(resolve(world(['openai']), 'openai/gpt-1').gone).toBe(true)
    expect(resolve(world(['openai'], { listedAt: null }), 'openai/gpt-1').gone).toBe(false)
    expect(resolve(undefined, 'openai/gpt-1').gone).toBe(false)
    // Also when it is the default that was taken away. Nothing takes its place by itself, so it has to be seen.
    const view = world(['openai'])
    expect(resolve({ ...view, uses: { ...view.uses, smart: 'openai/gpt-1' } }, 'smart')).toMatchObject({ gone: true, name: 'GPT-1' })
    expect(resolve(world([]), 'smart').gone).toBe(false)
  })
  it('still knows after a reload which company an answer failed at, as long as that lasts', () => {
    expect(brokenAt(world(['claude', 'openai'], { problems: { claude: CREDITS } }), 'claude-sonnet-5-6')).toEqual({ company: 'claude', model: 'claude/claude-sonnet-5-6' })
    expect(brokenAt(world(['claude', 'openai']), 'claude-sonnet-5-6')).toBeUndefined()
    expect(brokenAt(world(['openai']), 'openai/gpt-1')).toEqual({ company: 'openai', model: 'openai/gpt-1' })
    expect(brokenAt(undefined, 'openai/gpt-1')).toBeUndefined()
  })
  it('offers the same kind of model of the others, and none that fails too or cannot do the work', () => {
    const failed = { company: 'claude', model: 'claude/claude-haiku-5-5' } as const
    expect(insteadOf(world(['claude', 'openai', 'groq', 'ollama']), failed).map(m => m.id)).toEqual(['openai/gpt-6-luna', 'ollama/gemma4:latest'])
    expect(insteadOf(world(['claude', 'openai'], { problems: { openai: CREDITS } }), failed)).toEqual([])
    expect(insteadOf(world(['claude', 'openai'], { problems: { openai: { ...CREDITS, until: Date.now() - 1000 } } }), failed)).toHaveLength(1)
    expect(closest(world(['groq']), 'groq', 'smart', 'words')?.id).toBe('groq/some/words-only')
  })
})

describe('the model of a chat', () => {
  const run = (m: string | null) => ({ id: `r-${m}`, model: m }) as AiRunView
  const chat = (id: string, ...runs: (string | null)[]) => queryClient.setQueryData(['ai-runs', 'thread', id], runs.map(run))
  it('stays what it was, as long as it is there', () => {
    world(['claude', 'openai'])
    chat('a', 'claude-sonnet-5-6', 'openai/gpt-6-luna'); expect(chatModel('a')).toBe('openai/gpt-6-luna')
    // The default by name follows the default from then on.
    chat('b', 'claude-sonnet-5-6'); expect(chatModel('b')).toBe('smart')
    chat('c', 'claude-opus-5-6', null); expect(chatModel('c')).toBe('claude/claude-opus-5-6')
    world(['openai']); expect(chatModel('c')).toBe('smart')
  })
  it('starts a new one with what was picked last, or else the default', () => {
    world(['claude', 'openai'])
    expect(chatModel(null)).toBe('smart')
    queryClient.setQueryData(['prefs'], { ai_chat_model: 'best' }); expect(chatModel(null)).toBe('best')
    queryClient.setQueryData(['prefs'], { ai_chat_model: 'grok/grok-4.7' }); expect(chatModel(null)).toBe('smart')
  })
})

describe('what is shown', () => {
  const notice = (problem: Parameters<typeof AiNotice>[0]['problem']) => html(createElement(AiNotice, { problem, use: 'get a brief', onRetry: () => {} }))
  const error = (code: string, data?: unknown) => asProblem(Object.assign(new Error('It did not work.'), { code, data }))
  it('asks for any AI when there is none, and leads to all of them', () => {
    world([])
    expect(notice(NOT_CONNECTED)).toMatch(/Connect an AI to get a brief/)
    const out = html(createElement(ModelPicker, { value: 'smart', onChange: () => {} }))
    expect(out).toContain('Connect an AI'); expect(out).toContain('href="/settings/connections#ai"'); expect(out).not.toContain('Claude')
  })
  it('offers the other one when a company does not answer, and never when it is about your own limit', () => {
    world(['claude', 'openai'], { problems: { claude: CREDITS } })
    const failed = { company: 'claude', model: 'claude/claude-sonnet-5-6' }
    for (const code of ['ai_limit', 'not_connected', 'ai_busy', 'ai_failed']) expect(notice(error(code, failed)), code).toContain('Use ChatGPT instead')
    expect(notice(error('not_connected', failed))).toContain('href="/settings/connections#claude"')
    // Without internet the others do not answer either.
    expect(notice(error('offline', failed))).not.toContain('instead')
    expect(notice(error('ai_limit'))).toContain('href="/settings/ai"'); expect(notice(error('ai_limit'))).not.toContain('instead')
    expect(notice(error('ai_limit', 'agent'))).toContain('href="/agents"')
  })
  it('lets more than one other be picked, and another model of the same company when only the model is gone', () => {
    world(['claude', 'openai', 'ollama'])
    expect(notice(error('ai_busy', { company: 'claude', model: null }))).toContain('Use another AI')
    world(['openai'])
    expect(notice(error('model_gone', { company: 'openai', model: 'openai/gpt-1' }))).toContain('Use GPT-6.2 Sol instead')
    // Closed to this account, so trying again changes nothing and it is not offered again.
    const closed = notice(error('model_closed', { company: 'openai', model: 'openai/gpt-6.2-sol' }))
    expect(closed).toContain('Use GPT-6 Luna instead'); expect(closed).not.toContain('Try again')
  })
  it('shows the model by name with its company, and warns when that one is in trouble', () => {
    world(['claude', 'openai'], { problems: { openai: CREDITS } })
    const out = html(createElement(ModelPicker, { value: 'openai/gpt-6.2-sol', onChange: () => {} }))
    expect(out).toContain('GPT-6.2 Sol'); expect(out).toContain(CREDITS.message)
    expect(html(createElement(ModelPicker, { value: 'smart', onChange: () => {} }))).toContain('aria-label="Model: Default, Claude Sonnet 5.6"')
  })
})
