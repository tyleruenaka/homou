// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { toast } from 'sonner'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { queryClient } from '../web/src/lib/queries'

let root: Root, sent: { url: string; body: any }[] = [], check: { starts: object[]; goals: object[]; waits?: object[] } = { starts: [], goals: [] }
const WAS = [{ id: 'a', 'opportunity.status': 'open' }, { id: 'b', 'opportunity.status': 'open' }]
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { vi.useRealTimers(); await act(async () => root?.unmount()); document.body.innerHTML = ''; queryClient.clear(); sent = []; vi.unstubAllGlobals() })
const wait = () => act(async () => { await new Promise(r => setTimeout(r, 40)) }), text = () => document.body.textContent!
const click = async (el: Element | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); (el as HTMLElement).click() }); await wait() }
const named = (name: string) => [...document.querySelectorAll('button, [role=option], [role=combobox]')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
async function openMany(ids: string[], what: 'opportunities' | 'contacts' = 'opportunities') {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') sent.push({ url, body: JSON.parse(init.body as string) })
    return Response.json(url.endsWith('/check') ? check : url.endsWith('/me') ? { rights: { write: true, bulk: false } } : url.endsWith('/many') ? { was: WAS, undo: 'locked' } : url.includes('/companies?') ? [{ id: 'c1', name: 'Acme' }] : [])
  })
  const { EditManyButton } = await import('../web/src/features/records/edit-many')
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(EditManyButton, { what, ids })))))
  await wait(); await click(named('Edit field'))
}
async function edit(what: 'opportunities' | 'contacts', field: string) {
  await openMany(['a', 'b'], what)
  await click(named('Field')); await click(named(field))
  await click(document.querySelector('[role=group] button, [role=group] [role=combobox]')!)
}
async function mark(as: 'Won' | 'Lost') { await edit('opportunities', 'Opportunity status'); await click(named(as)) }

it('names the automations whose goal this is, counts the people, and says what the tick does', async () => {
  check = { starts: [], goals: [{ id: 'f', name: 'Follow up', people: 1_200 }, { id: 'g', name: 'Reviews', people: 1 }] }
  await mark('Won')
  expect(text()).toContain('Let automations go on after their goalThis is the goal for 1,200 people in Follow up, 1 person in Reviews. It ends there for them, and nothing after it is sent.')
  await click(document.querySelector('[role=checkbox]')!)
  expect(text()).toContain('They go on with what comes after it, messages too.')
  await click(named('Change 2 opportunities'))
  expect(sent.at(-1)).toEqual({ url: '/api/opportunities/many', body: { ids: ['a', 'b'], values: { 'opportunity.status': 'won' }, automations: true } })
})
it('names the automations where some of them wait for this', async () => {
  check = { starts: [], goals: [], waits: [{ id: 'w', name: 'Welcome', people: 3 }] }
  await mark('Won')
  expect(text()).toContain('Let automations that wait for this go onSomething waits for this: 3 people in Welcome. It ends there for whoever it comes true for, and nothing after it is sent.')
  await click(document.querySelector('[role=checkbox]')!)
  expect(text()).toContain('Whoever it comes true for goes on, messages too.')
})
it('says right away that they are too many for somebody without the right to it', async () => {
  await openMany(Array.from({ length: 26 }, (_, i) => `o${i}`))
  expect([document.querySelector('[role=dialog]'), toast.getHistory().at(-1)]).toMatchObject([null, { title: 'You can change 25 at once' }])
})
it('has no tick when no automation hears of it', async () => {
  check = { starts: [], goals: [] }
  await mark('Won')
  expect(document.querySelector('[role=checkbox]')).toBeNull()
  await click(named('Change 2 opportunities'))
  expect(sent.at(-1)!.body).not.toHaveProperty('automations')
})
it('puts back exactly what it was with Undo, and offers that for as long as the change is held', async () => {
  check = { starts: [], goals: [] }
  await mark('Won')
  vi.useFakeTimers({ toFake: ['setTimeout'] }); const gone = vi.spyOn(toast, 'dismiss')
  await act(async () => { (named('Change 2 opportunities') as HTMLElement).click(); await vi.advanceTimersByTimeAsync(5_900) })
  const said = toast.getToasts().at(-1) as any
  expect([said.title, gone.mock.calls]).toEqual(['Opportunity status changed on 2 opportunities', []])
  await vi.advanceTimersByTimeAsync(200)
  expect(gone.mock.calls).toEqual([[said.id]])
  await act(async () => said.action.onClick())
  expect(sent.at(-1)).toEqual({ url: '/api/opportunities/many', body: { changes: WAS, undo: 'locked' } })
})
it('takes the reason along when they were lost', async () => {
  await mark('Lost')
  const why = document.querySelector<HTMLInputElement>('[aria-label="Why they were lost"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(why, 'Too expensive '); why.dispatchEvent(new Event('input', { bubbles: true })) })
  await click(named('Change 2 opportunities'))
  expect(sent.at(-1)!.body.values).toEqual({ 'opportunity.status': 'lost', 'opportunity.lost_reason': 'Too expensive' })
})
it('sends the company that was picked and not only its name, and a birthday as a day', async () => {
  await edit('contacts', 'Company'); await click(named('Acme')); await click(named('Change 2 contacts'))
  expect(sent.at(-1)!.body.values).toEqual({ 'contact.company_id': 'c1' })
  await act(async () => root.unmount()); document.body.innerHTML = ''
  await edit('contacts', 'Birthday'); await click(document.querySelector('[role=gridcell]:not([data-outside]) button')!); await click(named('Change 2 contacts'))
  expect(sent.at(-1)!.body.values).toEqual({ 'contact.date_of_birth': expect.stringMatching(/^\d{4}-\d\d-01$/) })
})
