// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONNECTIONS, type ConnectionCard } from '../shared/connections'
import { COMPANIES } from '../shared/models'

const { asked, server } = vi.hoisted(() => ({ asked: [] as [string, unknown][], server: { answer: (_path: string): unknown => new Promise(() => {}) } }))
vi.mock('@/lib/api', async original => ({ ...await original<object>(), api: { get: () => new Promise(() => {}), post: async (path: string, body?: unknown) => { asked.push([path, body]); return server.answer(path) }, del: () => new Promise(() => {}) } }))
const { queryClient, CONNECTION_CARDS } = await import('../web/src/lib/queries'), { MODELS_KEY } = await import('../web/src/features/models/data'), { ConnectionSettings } = await import('../web/src/features/settings/connections'), { ConfirmProvider } = await import('../web/src/components/app/confirm'), { setTrip } = await import('../web/src/features/needs/ask')

const KEY = `pplx-example${'1'.repeat(20)}`
const REFUSED = { text: 'Perplexity does not accept your key for AI search. Make a new one there and paste it.', inside: true, fix: { label: 'Paste a new key' } }, EMPTY = { text: 'Your Perplexity account is out of credit for AI search. Add some there, then try again.', inside: true, fix: { label: 'Add credit', url: 'https://console.perplexity.ai/project/billing' } }
const cards = (search: Partial<ConnectionCard> = {}, chat: Partial<ConnectionCard> = {}) => CONNECTIONS.map(key => ({ key, state: 'off', detail: '', costs: null, problem: null, tries: '', accounts: [], test: null, ...(key === 'search' && search), ...(key === 'perplexity' && chat) })) as ConnectionCard[]
const ON = { state: 'on', detail: 'API key ending in 1111', tries: 'Does one quick search. Costs a tenth of a cent.' } as const, CHAT = { state: 'on', detail: 'API key ending in 2222', costs: '$0.12 this month', tries: 'Asks Perplexity two short questions.' } as const
const models = (on = false, problem: object | null = null) => ({ companies: COMPANIES.map(key => ({ key, connected: on && key === 'perplexity', mode: on && key === 'perplexity' ? 'key' : null, keyHint: null, signin: null, address: null, problem: key === 'perplexity' ? problem : null, listedAt: 1, spentThisMonthUsd: 0 })), models: [], uses: {}, chosen: {}, listens: null })
let root: Root
async function show(now = cards(), view: object = models(), at = '/settings/connections#search') {
  queryClient.setQueryData(['me'], { id: 'owner', role: 'owner', alone: true, team: [] }); queryClient.setQueryData(['needs'], { online: 'off' }); queryClient.setQueryData(CONNECTION_CARDS.queryKey, now); queryClient.setQueryData(MODELS_KEY, view)
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(ConfirmProvider, null, createElement(ConnectionSettings))))))
}
const part = (name: string) => [...document.querySelectorAll('h5')].find(h => h.textContent === name)!.closest('section')!, text = (el: Element) => el.textContent!
const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!
const press = (el: HTMLElement) => act(async () => { el.click(); await new Promise(done => setTimeout(done, 5)) })
async function paste(within: Element, key = KEY) {
  const box = within.querySelector('input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, key); box.dispatchEvent(new Event('input', { bubbles: true })) })
  await press(button('Connect', within))
}
beforeEach(() => {
  asked.length = 0; server.answer = () => new Promise(() => {})
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }); Object.assign(Element.prototype, { scrollIntoView() {}, scrollBy() {}, animate: () => {} })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); setTrip(null) })

describe('the box of Perplexity', () => {
  it('has AI search first and AI chat folded, in the words that were decided', async () => {
    await show()
    expect([...document.querySelectorAll('#perplexity h5')].map(h => h.textContent)).toEqual(['AI search', 'AI chat'])
    expect(text(part('AI search'))).toBe('AI searchLooks up people and companies on the web for the AI research step.Perplexity API key for AI searchConnectAbout half a cent per search. Uses Perplexity API credit, which is separate from a Pro or Max plan. Free sign-up credit works.Open API keys')
    expect(text(part('AI chat'))).toBe('AI chatUses Perplexity as your AI throughout Homou, instead of Claude or ChatGPT. Set up')
    await press(button('Set up AI chat'))
    expect(text(part('AI chat'))).toMatch(/Set upPerplexity API key for AI chatConnectNeeds paid Perplexity API credit, which is separate from a Pro or Max plan\.Open API keys$/)
  })
  it('sends each key to its own connection', async () => {
    await show(); await paste(part('AI search'))
    await press(button('Set up AI chat')); await paste(part('AI chat'))
    expect(asked).toEqual([['/knowledge/search/connect', { key: KEY }], ['/ai/companies/perplexity/connect', { mode: 'key', key: KEY }]])
  })
  it('says in the half where a key was refused which one it is about, and what AI chat needs', async () => {
    server.answer = path => { throw new Error(path.startsWith('/ai') ? 'Perplexity does not let this key in. Look at your account there, or choose another model.' : 'Perplexity does not accept your key. Make a new one there and paste it.') }
    await show(); await paste(part('AI search')); await press(button('Set up AI chat')); await paste(part('AI chat'))
    const [search, chat] = ['AI search', 'AI chat'].map(name => part(name).querySelector('[role=alert]')!)
    expect(text(search)).toBe('Perplexity does not accept your key for AI search. Make a new one there and paste it.')
    expect(text(chat)).toBe('Perplexity does not let this key in for AI chat. AI chat needs paid API credit, and free sign-up credit does not count. AI search is not affected by this. Add credit')
    expect(chat.querySelector('a')!.getAttribute('href')).toBe('https://console.perplexity.ai/project/billing')
  })
  it('keeps the key, the problem and the test of each half apart once both are on', async () => {
    const problem = { code: 'key', message: 'Perplexity did not accept the API key. Paste a new one in Settings.', until: null }
    await show(cards({ ...ON, problem: REFUSED }, { ...CHAT, problem: { text: 'x', inside: true } }), models(true, problem))
    expect(text(part('AI search'))).toMatch(/API key ending in 1111Perplexity does not accept your key for AI search\..*Perplexity API key for AI search.*Test it$/)
    expect(text(part('AI chat'))).toMatch(/API key ending in 2222 · \$0\.12 this monthPerplexity did not accept the API key for AI chat\..*AI search is not affected by this\.Paste a new key/)
    await press(button('Test AI search')); await press(button('Test AI chat'))
    expect(asked.map(a => a[0])).toEqual(['/connections/search/test', '/connections/perplexity/test'])
  })
  it('leads to more credit when that is all that is missing, without asking for a key', async () => {
    await show(cards({ ...ON, problem: EMPTY }))
    expect(part('AI search').querySelector('input')).toBeNull(); expect(part('AI search').querySelector('[role=alert] a')!.getAttribute('href')).toBe(EMPTY.fix.url)
  })
  it('marks the half somebody was sent to', async () => {
    setTrip({ name: 'search', from: '/x', to: '/settings/connections#search', at: 0, had: false }); await show()
    expect([part('AI search'), part('AI chat')].map(p => p.className.includes('inset-ring'))).toEqual([true, false])
  })
})
