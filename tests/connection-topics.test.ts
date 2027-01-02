// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aboutPart, cardOf, CARDS, CONNECTIONS, TOPICS, type ConnectionCard } from '../shared/connections.ts'
import { COMPANIES } from '../shared/models.ts'
import { ConnectionSettings } from '../web/src/features/settings/connections'
import { SETTINGS_SECTIONS } from '../web/src/features/settings/sections'
import { CONNECTION_CARDS } from '../web/src/lib/queries'

// What is inside a card has tests of its own.
vi.mock('../web/src/features/settings/ai-models', async () => ({ AI_INSIDE: Object.fromEntries((await import('../shared/models.ts')).COMPANIES.map(c => [c, () => `Inside ${c}`])) }))
vi.mock('../web/src/features/settings/bluebox', () => ({ BlueboxSettings: () => 'Inside bluebox' }))
vi.mock('../web/src/features/settings/cloud', () => ({ CloudSettings: () => 'Inside cloud' }))
vi.mock('../web/src/features/settings/github', () => ({ GithubSettings: () => 'Inside github' }))
vi.mock('../web/src/features/settings/google', () => ({ GoogleSettings: () => 'Inside google' }))
vi.mock('../web/src/features/settings/phone', () => ({ PhoneSettings: () => 'Inside phone' }))
vi.mock('../web/src/features/settings/supabase', () => ({ SupabaseSettings: () => 'Inside supabase' }))
vi.mock('../web/src/features/settings/perplexity', () => ({ PerplexitySettings: () => 'Inside both halves' }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const base = { detail: '', costs: null, problem: null, tries: '', accounts: [], test: null }
const cards = (on: Record<string, object> = {}) => CONNECTIONS.map(key => ({ ...base, key, state: on[key] ? 'on' : 'off', ...on[key] })) as ConnectionCard[]
let root: Root, box: HTMLElement, go: (to: string) => void
const Go = () => { const navigate = useNavigate(); go = to => void navigate(to); return null }
function show(on?: Record<string, object>, at = '/settings/connections') {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(CONNECTION_CARDS.queryKey, cards(on))
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(Go), createElement(ConnectionSettings)))))
}
const button = (name: string) => [...box.querySelectorAll('button')].find(b => b.textContent === name)
const click = (name: string) => act(() => button(name)!.click())
const names = () => [...box.querySelectorAll('section[aria-label]')].map(s => s.getAttribute('aria-label'))
const open = () => [...box.querySelectorAll('section[aria-label]')].filter(s => s.querySelector('[aria-expanded=true]')).map(s => s.id)
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}; Element.prototype.scrollBy = () => {}
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box)
})
afterEach(() => { act(() => root.unmount()); box.remove(); history.replaceState(null, '', '/') })

describe('the list of connections', () => {
  it('has every connection once, and keeps the addresses that are already out there', () => {
    const keys: string[] = TOPICS.flatMap(t => t.cards.map(c => c.key))
    expect([...keys].sort()).toEqual([...COMPANIES, 'cloud', 'vercel', 'github', 'google', 'phone', 'bluebox', 'resend', 'smtp', 'supabase'].sort())
    // Topics and cards are both places on the same page.
    const ids = [...TOPICS.map(t => t.key), ...keys]
    expect(new Set(ids).size).toBe(ids.length)
    // One line each, also next to its topic in the setup.
    for (const t of TOPICS) for (const c of t.cards) expect(c.gives.length, c.gives).toBeLessThan(56)
  })
  it('is found by every word people looked for it with', () => {
    const start = (words: string, typed: string) => words.toLowerCase().split(/[^a-z0-9]+/).some(w => w.startsWith(typed))
    const found = (typed: string) => CARDS.filter(c => start(`${c.name} settings connect connection ${c.words}`, typed)).map(c => c.key as string)
    const BY: Record<string, string> = { claude: 'claude', ai: 'claude', supabase: 'supabase', database: 'supabase', sync: 'supabase', second: 'supabase', google: 'google', gmail: 'google', calendar: 'google', twilio: 'phone', phone: 'phone', number: 'phone', bluebox: 'bluebox', iphone: 'bluebox', cloudflare: 'cloud', public: 'cloud', booking: 'cloud', website: 'cloud', forms: 'cloud', chat: 'cloud', opens: 'cloud', tracking: 'cloud', github: 'github', web: 'perplexity', research: 'perplexity', perplexity: 'perplexity' }
    for (const [typed, key] of Object.entries(BY)) expect(found(typed), typed).toContain(key)
    const page = SETTINGS_SECTIONS.find(s => s.key === 'connections')!
    for (const typed of ['connect', 'integrations']) expect(start(`${page.label} ${page.words}`, typed)).toBe(true)
  })
})

describe('the connections page', () => {
  it('shows each one next to what it is for, and folds away the ones few people need', () => {
    show()
    expect([...box.querySelectorAll('h3')].map(h => h.textContent)).toEqual([...TOPICS.map(t => t.name), 'Run it online'])
    expect(names()).toEqual(['Claude', 'ChatGPT', 'Gemini', 'Grok', 'Google', 'Twilio', 'Cloudflare', 'Vercel', 'Supabase', 'GitHub'])
    const more = button('6 more OpenRouter, Mistral, DeepSeek, Groq, Perplexity, Ollama')!
    act(() => more.click())
    expect(names().slice(0, 10)).toEqual(['Claude', 'ChatGPT', 'Gemini', 'Grok', 'OpenRouter', 'Mistral', 'DeepSeek', 'Groq', 'Perplexity', 'Ollama'])
    click('Show fewer')
    expect(names()).toHaveLength(10)
  })
  it('says what each one is connected to, and never folds that away', () => {
    show({ google: { detail: 'jordan@example.com and 2 more' }, ollama: { detail: 'This computer', problem: { text: 'Ollama is not running.' } } })
    expect(box.querySelector('#google')!.textContent).toContain('jordan@example.com and 2 more')
    expect(box.querySelector('#google')!.textContent).toContain('Connected')
    expect(names()).toContain('Ollama')
    // The problem shows on the card and next to what it is for.
    expect(box.querySelector('#ollama')!.textContent).toContain('Ollama is not running.')
    expect([...box.querySelectorAll('section')].filter(s => s.querySelector('h3 [aria-label="Something needs you"]')).map(s => s.id)).toEqual(['ai'])
  })
  it('says that Twilio is connected before there is a number, with the number as the button', () => {
    show({ phone: { state: 'started', detail: 'Connected to Robin Studio.', next: { label: 'Get a number', url: '/settings/phone' } }, google: { state: 'started', detail: 'Sign in to finish.' } })
    const [phone, google] = ['phone', 'google'].map(id => box.querySelector(`#${id}`)!)
    expect(phone.textContent).toMatch(/Connected.*Get a number/)
    expect(phone.textContent).not.toContain('Continue')
    expect([...phone.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')])).toEqual([['Get a number', '/settings/phone']])
    // Nobody has signed in there yet.
    expect(google.textContent).toContain('Connect yours')
  })
  it('has one open at a time, and the address says which', () => {
    show()
    click('Connect Google')
    expect([open(), location.hash]).toEqual([['google'], '#google'])
    expect(box.textContent).toContain('Inside google')
    click('Connect Twilio')
    expect([open(), location.hash]).toEqual([['phone'], '#phone'])
    expect(box.textContent).not.toContain('Inside google')
    click('Twilio')
    expect([open(), location.hash]).toEqual([[], ''])
  })
  it('opens the card a link leads to, also when it is already on screen', () => {
    show({}, '/settings/connections#cloud')
    expect(open()).toEqual(['cloud'])
    act(() => go('/settings/connections#supabase'))
    expect(open()).toEqual(['supabase'])
    click('Supabase')
    act(() => go('/settings/connections#supabase'))
    expect(open()).toEqual(['supabase'])
    act(() => go('/settings/connections#email'))
    expect(open()).toEqual(['supabase'])
  })
  it('opens the one box of Perplexity from both of its addresses, also while it is folded away', () => {
    for (const at of ['search', 'perplexity']) {
      show({}, `/settings/connections#${at}`)
      expect([open(), names().filter(n => n === 'Perplexity')], at).toEqual([['perplexity'], ['Perplexity']])
      expect(box.textContent).toContain('Inside both halves')
      act(() => root.unmount()); root = createRoot(box)
    }
    show()
    act(() => go('/settings/connections#search'))
    expect(open()).toEqual(['perplexity'])
    click('Perplexity')
    expect([open(), location.hash]).toEqual([[], ''])
  })
  it('says on that box what is on, and what is wrong with which half', () => {
    const head = (on: Record<string, object>) => { show(on); const said = box.querySelector('#perplexity')?.textContent; act(() => root.unmount()); root = createRoot(box); return said }
    const key = { text: aboutPart('search', 'Perplexity does not accept your key. Make a new one there and paste it.'), inside: true, fix: { label: 'Paste a new key' } }, credit = { text: aboutPart('perplexity', 'Your Perplexity account is out of credit. Add some there, or choose another model.'), inside: true, fix: { label: 'See what to do' } }
    expect(head({ search: {} })).toMatch(/Pay per use.*AI search is onConnected$/)
    expect(head({ perplexity: { detail: 'API key ending in 1111', costs: '$0.12 this month' } })).toMatch(/Pay per use.*AI chat is onConnected$/)
    expect(head({ search: {}, perplexity: {} })).toMatch(/AI search and AI chat are onConnected$/)
    expect(head({ search: { problem: key }, perplexity: {} })).toMatch(/AI chat is onNeeds youSomething is not working\. Perplexity does not accept your key for AI search\. Make a new one there and paste it\.Paste a new key$/)
    expect(head({ search: { problem: key }, perplexity: { problem: credit } })).toMatch(/Needs you.*for AI search\..*out of credit for AI chat\..*See what to do$/)
    expect(head({ search: {}, perplexity: { problem: { text: 'Perplexity is very busy right now.', quiet: true } } })).toMatch(/AI search and AI chat are on/)
    expect([cardOf(cards(), 'perplexity')!.state, cardOf(undefined, 'perplexity')]).toEqual(['off', undefined])
  })
})
