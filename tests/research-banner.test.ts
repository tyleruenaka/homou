// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ResearchWaiting, WaitingAt } from '../shared/accounts'

const { asked, said, server } = vi.hoisted(() => ({ asked: [] as string[], said: [] as any[], server: { answer: (): unknown => new Promise(() => {}) } }))
vi.mock('@/lib/api', async original => { const ask = (method: string) => async (path: string) => { asked.push(`${method} ${path}`); return method === 'POST' ? server.answer() : new Promise(() => {}) }; return { ...await original<object>(), api: { get: ask('GET'), post: ask('POST'), put: async () => ({}) } } })
vi.mock('sonner', () => ({ toast: Object.assign((title: string, more: object) => said.push({ title, ...more }), { success: (title: string) => said.push({ title }) }) }))
const { queryClient } = await import('../web/src/lib/queries'), { ResearchBanner } = await import('../web/src/features/accounts/banner'), { setTrip } = await import('../web/src/features/needs/ask')

const HOUR = 3_600_000, slides = vi.fn(), at: WaitingAt[] = [{ workflowId: 'w1', stepId: 'ai_research_1', name: 'New leads', people: 12 }], more = [...at, { workflowId: 'w2', stepId: 'ai_research_4', name: 'Old leads', people: 3 }]
const away: ResearchWaiting = { why: 'away', at, people: 12 }, resume: ResearchWaiting = { why: 'resume', at, people: 12 }, going: ResearchWaiting = { why: 'going', at, people: 12 }, out = (id = 'account-1'): ResearchWaiting => ({ why: 'signed_out', account: { id, name: 'LinkedIn' }, at, people: 12 })
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, matchMedia: () => ({ matches: false }), PointerEvent: globalThis.PointerEvent ?? MouseEvent, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } }); Object.assign(Element.prototype, { animate: slides, scrollIntoView() {} })
let root: Root
const now = (waiting: ResearchWaiting | null) => act(async () => { queryClient.setQueryData(['accounts', 'waiting'], waiting); await vi.advanceTimersByTimeAsync(1) })
async function show(waiting: ResearchWaiting | null, { me = {}, pending = false, path = '/contacts' } = {}) {
  queryClient.setQueryData(['me'], { id: 'owner', role: 'owner', lookingAs: null, team: [], ...me }); queryClient.setQueryData(['prefs'], {}); queryClient.setQueryData(['settings', 'setup'], { pending })
  if (waiting) queryClient.setQueryData(['accounts', 'waiting'], waiting)
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(ResearchBanner)))))
}
const bar = () => document.querySelector('[role=status]'), says = () => bar()?.querySelector('p')!.textContent, ways = () => [...bar()!.querySelectorAll('a, button')].map(b => [b.getAttribute('aria-label') ?? b.textContent, b.getAttribute('href')].filter(Boolean).join(' '))
const press = (click: () => void) => act(async () => { click(); await vi.advanceTimersByTimeAsync(1) }), button = (name: string) => [...bar()!.querySelectorAll<HTMLElement>('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00') }); root = createRoot(document.body.appendChild(document.createElement('div'))) })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); setTrip(null); asked.length = said.length = 0; slides.mockClear(); vi.useRealTimers() })

it('says why people wait and what to do, each with its own way on', async () => {
  const STEP = '/workflows/w1?step=ai_research_1'
  await show(null); expect(bar()).toBeNull(); expect(asked).toContain('GET /accounts/waiting')
  await now(away); expect([says(), ways()]).toEqual(['12 people are waiting at AI research. Your computer has to be on with Homou open.', [`View ${STEP}`, 'Hide until tomorrow']])
  await now(resume); expect([says(), ways()]).toEqual(['Your computer was off, so 12 people waited at AI research.', [`View ${STEP}`, 'Resume', 'Hide until tomorrow']])
  await now(going); expect([says(), ways()]).toEqual(['Your computer was off, so 12 people waited at AI research. They are going again now.', [`View ${STEP}`, 'Close']])
  await now(out()); expect([says(), ways()]).toEqual(['LinkedIn is signed out, so 12 people are waiting at AI research.', [`Sign in ${STEP}`, 'Hide until tomorrow']])
  await now({ ...away, people: 1 }); expect(says()).toMatch(/^1 person is waiting at AI research/)
  await now({ ...going, people: 1 }); expect(says()).toMatch(/so 1 person waited at AI research\. That person is going again now\.$/)
  expect(slides).toHaveBeenCalledTimes(1)
})
it('lets people choose where to look when they wait in several automations', async () => {
  await show({ ...resume, at: more, people: 15 }); expect(ways()).toEqual(['View', 'Resume', 'Hide until tomorrow'])
  await press(() => button('View').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })))
  expect([...document.querySelectorAll('[role=menuitem]')].map(i => [i.textContent, i.getAttribute('href')])).toEqual([['New leads12', '/workflows/w1?step=ai_research_1'], ['Old leads3', '/workflows/w2?step=ai_research_4']])
})
it('lets them go on at once, and says how many', async () => {
  let done = (_: unknown) => {}
  server.answer = () => new Promise(resolve => { done = resolve })
  await show(resume); await press(() => button('Resume').click())
  expect(asked).toContain('POST /accounts/resume'); expect(bar()).toBeNull(); expect(said).toEqual([])
  await press(() => done({ people: 12 })); expect(said).toEqual([{ title: '12 people go on' }])
})
it('can be hidden until tomorrow, but not when it turns to something else', async () => {
  await show(away); await press(() => button('Hide until tomorrow').click()); expect(bar()).toBeNull(); expect(said[0]).toMatchObject({ title: 'Hidden until tomorrow', action: { label: 'Undo' } })
  await now({ ...away, people: 13 }); expect(bar()).toBeNull(); await now(resume); expect(bar()).not.toBeNull()
  await now(away); await later(23 * HOUR); expect(bar()).toBeNull(); await later(HOUR + 60_000); expect(bar()).not.toBeNull()
  await press(() => button('Hide until tomorrow').click()); await press(() => said[1].action.onClick()); expect(bar()).not.toBeNull()
  await now(out()); await press(() => button('Hide until tomorrow').click()); expect(bar()).toBeNull(); await now(out('account-2')); expect(bar()).not.toBeNull()
})
it('puts "going again" away without a word, and says it anew another time', async () => {
  await show(going); await press(() => button('Close').click()); expect([bar(), said]).toEqual([null, []])
  await later(HOUR + 60_000); expect(bar()).not.toBeNull()
})
it('is not there where the sign-in is already, nor in the way of a setup', async () => {
  await show(out(), { path: '/workflows/w1?step=ai_research_1' }); expect(bar()).toBeNull(); await now(away); expect(bar()).not.toBeNull()
  await act(async () => setTrip({ name: 'texts', from: '/x', to: '/contacts', at: 0, had: false })); expect(bar()).toBeNull(); await act(async () => setTrip(null)); expect(bar()).not.toBeNull()
  await act(async () => { queryClient.setQueryData(['settings', 'setup'], { pending: true }); await vi.advanceTimersByTimeAsync(1) }); expect(bar()).toBeNull()
})
it('is for owners only, and asks nothing a teammate may not see', async () => {
  await show(null, { me: { id: 'kim', role: 'admin' } }); expect(asked).not.toContain('GET /accounts/waiting')
  await now(away); expect(bar()).toBeNull()
})
