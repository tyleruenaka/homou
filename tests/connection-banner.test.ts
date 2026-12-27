// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONNECTIONS, MY_ACCOUNT, type ConnectionCard, type ConnectionKey } from '../shared/connections'

const { asked, said } = vi.hoisted(() => ({ asked: [] as string[], said: [] as any[] }))
vi.mock('@/lib/api', async original => ({ ...await original<object>(), api: { get: (path: string) => { asked.push(path); return new Promise(() => {}) }, put: async () => ({}) } }))
vi.mock('sonner', () => ({ toast: (title: string, more: object) => said.push({ title, ...more }) }))
const { queryClient, CONNECTION_CARDS } = await import('../web/src/lib/queries'), { ConnectionBanner } = await import('../web/src/features/settings/connection-banner'), { setTrip } = await import('../web/src/features/needs/ask'), { playOpening } = await import('../web/src/features/opening/play')

const slides = vi.fn()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, matchMedia: () => ({ matches: false }) }); Object.assign(Element.prototype, { animate: slides })
type Problems = Partial<Record<ConnectionKey, ConnectionCard['problem']>>
const cards = (problems: Problems) => CONNECTIONS.map(key => ({ key, state: problems[key] ? 'on' : 'off', detail: '', costs: null, problem: problems[key] ?? null, tries: '', accounts: [], test: null })) as ConnectionCard[]
const KEY = { text: 'Supabase does not accept the saved key any more. Paste a new token.', fix: { label: 'Paste a new token' }, inside: true }, GONE = { text: 'Your Anthropic account is out of credits.', fix: { label: 'See what to do' }, inside: true }
let root: Root, go: (to: string) => void
const Go = () => { const navigate = useNavigate(); go = to => void navigate(to); return null }
const now = (problems: Problems) => act(async () => { queryClient.setQueryData(CONNECTION_CARDS.queryKey, cards(problems)); await vi.advanceTimersByTimeAsync(1) })
async function show(problems: Problems | null, { me = {}, pending = false, at = '/contacts' } = {}) {
  queryClient.setQueryData(['me'], { id: 'owner', role: 'owner', lookingAs: null, todo: [], team: [], ...me }); queryClient.setQueryData(['prefs'], {}); queryClient.setQueryData(['settings', 'setup'], { pending }); queryClient.setQueryData(['needs'], { online: 'off' })
  if (problems) queryClient.setQueryData(CONNECTION_CARDS.queryKey, cards(problems))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(Go), createElement(ConnectionBanner)))))
}
const bar = () => document.querySelector('[role=status]'), text = () => bar()?.querySelector('p')!.textContent, links = () => [...bar()!.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')])
const press = (click: () => void) => act(async () => { click(); await vi.advanceTimersByTimeAsync(1) }), hide = () => press(() => bar()!.querySelector<HTMLElement>('[aria-label="Hide until tomorrow"]')!.click())
beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00') }); root = createRoot(document.body.appendChild(document.createElement('div'))) })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); setTrip(null); playOpening(null); asked.length = said.length = 0; slides.mockClear(); vi.useRealTimers() })

describe('the bar about a connection', () => {
  it('is not there while nothing is wrong, or only something that passes by itself', async () => {
    await show({}); expect(bar()).toBeNull()
    await now({ google: { text: 'Could not reach Google.', quiet: true } }); expect(bar()).toBeNull()
  })
  it('says what is wrong, with one button to where it is solved', async () => {
    await show({ supabase: KEY })
    expect([text(), links()]).toEqual([KEY.text, [['Paste a new token', '/settings/connections#supabase']]])
    await now({ claude: GONE, supabase: KEY, phone: { text: 'Twilio cannot be reached right now.', quiet: true } })
    expect([text(), links()]).toEqual([`Claude: ${GONE.text} And 1 more`, [['And 1 more', '/settings/connections'], ['See what to do', '/settings/connections#claude']]])
  })
  it('says the limit of all AI together once', async () => {
    const limit = { text: 'AI has used the $5 you allow per month.', fix: { label: 'Change the limit', url: '/settings/ai' } }
    await show({ claude: limit, openai: limit }); expect(text()).toBe(limit.text)
  })
  it('can be hidden, is back a day later, and can be taken back', async () => {
    await show({ supabase: KEY }); await hide()
    expect(bar()).toBeNull(); expect(said[0]).toMatchObject({ title: 'Hidden until tomorrow', action: { label: 'Undo' } })
    await press(() => said[0].action.onClick()); expect(bar()).not.toBeNull(); await hide()
    await act(async () => { await vi.advanceTimersByTimeAsync(23 * 3_600_000) }); expect(bar()).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(62 * 60_000) }); expect(text()).toBe(KEY.text)
  })
  it('shows another problem at once, but not the same one with another number', async () => {
    const refused = (n: number) => ({ text: `Supabase did not take ${n} records.`, fix: { label: 'See which' } })
    await show({ supabase: refused(2) }); await hide(); await now({ supabase: refused(3) }); expect(bar()).toBeNull()
    await now({ claude: GONE, supabase: refused(3) }); expect(text()).toBe(`Claude: ${GONE.text}`)
    await now({ supabase: KEY }); expect(text()).toBe(KEY.text)
    const away = (number: string) => ({ text: `Calls to ${number} go to other.example now.`, fix: { label: 'See what to do', url: '/settings/phone' } })
    await now({ phone: away('(415) 555-0123') }); await hide(); expect(bar()).toBeNull()
    await now({ phone: away('(415) 555-0199') }); expect(text()).toMatch(/0199/)
  })
  it('stands there from the start, and slides in when it comes later', async () => {
    await show({ supabase: KEY }); expect(bar()).not.toBeNull(); expect(slides).not.toHaveBeenCalled()
    await now({}); await now({ supabase: KEY }); expect(slides).toHaveBeenCalledTimes(1)
    await now({ claude: GONE, supabase: KEY }); expect(slides).toHaveBeenCalledTimes(1)
  })
  it('is not there where the same is said already, and not in the way of a setup', async () => {
    await show({ supabase: KEY, github: { text: 'GitHub no longer accepts this sign-in.', fix: { label: 'See your sources', url: '/settings/knowledge' } } }, { at: '/settings/connections' }); expect(bar()).toBeNull()
    await act(async () => go('/settings/knowledge')); expect(text()).toBe(KEY.text)
    await act(async () => go('/tasks')); expect(text()).toMatch(/And 1 more$/)
    await now({ google: { text: 'Google needs you to sign in again. 1 more account needs you too.', fix: { label: 'See all of them', url: '/workflows?tab=mailboxes' } } })
    await act(async () => go('/workflows')); expect(bar()).not.toBeNull(); await act(async () => go('/workflows?tab=mailboxes')); expect(bar()).toBeNull(); await act(async () => go('/tasks'))
    await act(async () => playOpening('again')); expect(bar()).toBeNull(); await act(async () => playOpening(null))
    await act(async () => setTrip({ name: 'texts', from: '/x', to: '/tasks', at: 0, had: false })); expect(bar()).toBeNull()
  })
  it('waits for the setup to be over, and is not for whoever looks at it as somebody else', async () => {
    await show({ supabase: KEY }, { pending: true }); expect(bar()).toBeNull()
    await act(async () => { queryClient.setQueryData(['settings', 'setup'], { pending: false }); queryClient.setQueryData(['me'], { id: 'kim', role: 'owner', lookingAs: { id: 'kim', name: 'Kim' }, todo: [], team: [] }); await vi.advanceTimersByTimeAsync(1) }); expect(bar()).toBeNull()
  })
  it('tells a teammate about their own mailbox only, and asks nothing they may not see', async () => {
    await show(null, { me: { id: 'kim', role: 'member', todo: ['sign_in', 'photo'] } })
    expect([text(), links()]).toEqual(['Your mailbox is signed out. Its email waits until you sign in again.', [['Sign in again', MY_ACCOUNT]]])
    expect(asked).not.toContain('/connections/cards')
    await act(async () => go('/settings/profile')); expect(bar()).toBeNull()
  })
})
