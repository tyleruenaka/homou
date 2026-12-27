// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { SidebarProvider } from '../web/src/components/ui/sidebar'
import { TooltipProvider } from '../web/src/components/ui/tooltip'
import { Board } from '../web/src/features/opportunities/board'
import { queryClient } from '../web/src/lib/queries'
import Conversations from '../web/src/pages/conversations'
import Tasks from '../web/src/pages/tasks'

let root: Root, asked: string[], hold: Promise<void> | undefined, here: number, alone: boolean
const watched = new Set<{ el?: Element; seen: (e: { isIntersecting: boolean }[]) => void }>()
beforeAll(() => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { me: { el?: Element; seen: (e: { isIntersecting: boolean }[]) => void }; constructor(seen: (e: { isIntersecting: boolean }[]) => void) { this.me = { seen } } observe(el: Element) { this.me.el = el; watched.add(this.me) } disconnect() { watched.delete(this.me) } },
  })
  Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
  Object.assign(Element.prototype, { scrollIntoView() {}, scrollTo() {} })
})
beforeEach(() => {
  asked = []; hold = undefined; here = 120; alone = true
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace('/api', ''), limit = Number(new URLSearchParams(path.split('?')[1]).get('limit'))
    if (path === '/me') return Response.json({ id: 'me', role: 'owner', sees: 'all', alone, team: alone ? [] : [{ id: 'me', name: 'Ana', status: 'active' }, { id: 'sam', name: 'Sam', status: 'active' }], rights: {} })
    if (path.startsWith('/conversations?')) { asked.push(String(limit)); await hold; return Response.json(Array.from({ length: Math.min(limit, here) }, (_, i) => ({ id: `v${i}`, contactId: `c${i}`, status: 'open', unread: 0, starred: 0, lastChannel: 'sms', lastPreview: 'Hello', lastMessageAt: 1, contact: { id: `c${i}`, name: `Person ${i}` } }))) }
    if (path.startsWith('/tasks?')) return Response.json(path.includes('done=true') ? Array.from({ length: 130 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, type: 'todo', priority: 'none', completedAt: 1, dueAt: null })) : [])
    return Response.json(/^\/contacts(\?|$)/.test(path) ? { rows: [], total: 0 } : path === '/connections' ? { phone: { numbers: [] }, google: {} } : path.endsWith('/left-out') ? { list: [], today: 0 } : /prefs|counts|settings/.test(path) ? {} : [])
  })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); watched.clear(); vi.unstubAllGlobals() })
const wait = (ms = 40) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const reachEnd = async () => { await act(async () => { for (const w of [...watched]) w.seen([{ isIntersecting: true }]) }); await wait() }
const draw = async (what: ReactElement, at = '/') => { await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(TooltipProvider, null, createElement(SidebarProvider, null, what)))))); await wait() }
async function show(what: ReactElement, at?: string) {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await draw(what, at)
}

it('the inbox asks for the next fifty at its end, once each time, and stops when that was all', async () => {
  await show(createElement(Conversations))
  const rows = () => document.querySelectorAll('[data-thread]').length
  expect([rows(), asked]).toEqual([50, ['50']])
  let go = () => {}
  hold = new Promise(r => { go = r })
  await reachEnd(); await reachEnd()
  expect([rows(), asked]).toEqual([50, ['50', '100']])
  await act(async () => go()); await wait()
  expect(rows()).toBe(100)
  await reachEnd()
  expect([rows(), asked]).toEqual([120, ['50', '100', '150']])
  await reachEnd()
  expect(asked).toHaveLength(3)
})
it('the inbox of somebody else starts with fifty again', async () => {
  alone = false
  queryClient.setQueryData(['prefs'], { whose_conversations: 'all' })
  await show(createElement(Conversations)); await reachEnd()
  expect(asked).toEqual(['50', '100'])
  await act(async () => { queryClient.setQueryData(['prefs'], { whose_conversations: 'sam' }) }); await wait()
  expect(asked).toEqual(['50', '100', '50'])
})
it('a finished task further down that is opened by a link is there at once on a phone', async () => {
  vi.stubGlobal('innerWidth', 390)
  await show(createElement(Tasks), '/tasks?done=1&open=t70')
  expect(document.querySelector('[data-task="t70"] textarea, [data-task="t70"] input')).toBeTruthy()
  expect(document.querySelector('[data-task="t120"]')).toBeNull()
})

const stage = { id: 's1', name: 'New', color: '#000000', probability: 10, position: 0, pipelineId: 'p1', staleDays: null }
const deals = Array.from({ length: 120 }, (_, i) => ({ id: `d${i}`, name: `Deal ${i}`, stageId: 's1', pipelineId: 'p1', stageName: 'New', status: 'open', valueCents: 100, position: i, custom: {}, assignedId: null, stageChangedAt: Date.now(), createdAt: 1 }))
const board = (place: string, openId: string | null = null, adding: string | null = null) => createElement(Board, { place, stages: [stage], deals, tasks: new Map(), ctx: { show: [], customFields: [], money: String }, manual: true, adding, setAdding() {}, onAdded() {}, onOpen() {}, openId } as unknown as Parameters<typeof Board>[0])
const cards = () => document.querySelectorAll('[data-deal]').length, column = () => document.querySelector('section header + div')!

it('a stage shows fifty cards, then fifty more, and counts all of them from the start', async () => {
  await show(board('a'))
  expect([cards(), document.querySelector('section header')!.textContent]).toEqual([50, expect.stringContaining('New120')])
  await reachEnd(); expect(cards()).toBe(100)
  await reachEnd(); expect(cards()).toBe(120)
  expect(watched.size).toBe(0)
})
it('a card further down that is opened by a link is there at once', async () => {
  await show(board('b', 'd110'))
  expect(document.querySelector('[data-deal="d110"]')).toBeTruthy()
})
it('coming back to the board finds a stage where it was, and another search starts at the top', async () => {
  await show(board('c')); await reachEnd()
  await act(async () => { column().scrollTop = 7000; column().dispatchEvent(new Event('scroll')) })
  await act(async () => root.unmount())
  await show(board('c'))
  expect([cards(), column().scrollTop]).toEqual([100, 7000])
  await act(async () => root.unmount())
  await show(board('c with a search'))
  expect([cards(), column().scrollTop]).toEqual([50, 0])
})
it('adding a card from a search ends the search at the top of the stage, where the new card is', async () => {
  await show(board('d')); await reachEnd()
  await act(async () => { column().scrollTop = 7000; column().dispatchEvent(new Event('scroll')) })
  await draw(board('d with a search', null, 's1'))
  expect(column().scrollTop).toBe(0)
  await draw(board('d', null, 's1'))
  expect(column().scrollTop).toBe(0)
})
