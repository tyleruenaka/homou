// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeAll, expect, it, vi } from 'vitest'
import { RecordTable } from '../web/src/features/contacts/record-table'
import { queryClient } from '../web/src/lib/queries'

const people = Array.from({ length: 135 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}` })), ids = people.map(p => p.id)
const columns = [{ id: 'name', label: 'Name', width: 200, cell: (p: typeof people[number]) => p.name }], rowAt = (i: number) => people[i]
const said = () => document.querySelector('[role=status]')?.textContent, rows = () => [...document.querySelectorAll('tr[data-row]')].map(r => r.textContent), press = (name: string) => act(async () => { [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click() })
let picked = new Set<string>(), root: Root
async function open(more: object = {}, list = ids) {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await draw(more, list)
  return document.querySelector('[data-table]')!
}
const draw = (more: object = {}, list = ids) => act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(RecordTable<typeof people[number]>, { place: '/people', name: 'person', columns, ids: list, rowAt, sort: { by: 'name', dir: 'asc' }, onSort: () => {}, onOpen: () => {}, selected: picked, onSelect: next => { picked = next }, ...more }))))
const leave = () => act(async () => { root.unmount(); document.body.innerHTML = '' })
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } })
  vi.stubGlobal('fetch', async () => new Response('{}'))
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(4000)
  let top = 0
  vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => top)
  vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(to => { top = to })
})

it('shows fifty to a page, turns the pages, and is on the same one on the way back', async () => {
  await open()
  expect([said(), rows().length, rows()[0]]).toEqual(['1 to 50 of 135', 50, 'Person 0'])
  await press('Next'); expect([said(), rows()[0]]).toEqual(['51 to 100 of 135', 'Person 50'])
  await press('Page 3'); expect([said(), rows().length]).toEqual(['101 to 135 of 135', 35])
  await leave(); await open(); expect(said()).toBe('101 to 135 of 135')
  await draw({}, ids.slice(0, 60)); expect([said(), rows().length]).toEqual(['51 to 60 of 60', 10])
  await draw({}, ids.slice(0, 40)); expect([said(), rows().length]).toEqual([undefined, 40])
  await leave()
})
it('selects the page, and goes on to the next page with the keyboard', async () => {
  await open({ place: '/keys' }); await press('Select the 50 on this page'); expect(picked.size).toBe(50)
  const key = (k: string) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k })) })
  for (let i = 0; i < 51; i++) await key('j')
  expect(said()).toBe('51 to 100 of 135'); await key('k'); expect(said()).toBe('1 to 50 of 135')
  await leave()
})
it('turns to the page of the one that is open, and stays there when its place in the order changes', async () => {
  await open({ place: '/open', openId: 'p89' }); expect(said()).toBe('51 to 100 of 135')
  const last = [...ids.filter(id => id !== 'p89'), 'p89']
  await draw({ place: '/open', openId: 'p89' }, last); expect(said()).toBe('51 to 100 of 135')
  await draw({ place: '/open', openId: null }, last); expect(said()).toBe('51 to 100 of 135')
  await draw({ place: '/open', openId: 'p1' }, last); expect(said()).toBe('1 to 50 of 135')
  await leave()
})
it('ticks several pages one after another, and takes only one of them off again', async () => {
  picked = new Set()
  await open({ place: '/several' }); await press('Select the 50 on this page')
  await draw({ place: '/several' }); await press('Next'); await press('Select the 50 on this page'); expect(picked.size).toBe(100)
  await draw({ place: '/several' }); await press('Clear the 50 on this page'); expect([picked.size, picked.has('p0'), picked.has('p50')]).toEqual([50, true, false])
  await leave()
})
it('starts a range anew on another page', async () => {
  picked = new Set()
  const tick = (i: number, shiftKey = false) => act(async () => { document.querySelectorAll('tbody [role=checkbox]')[i].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey })) })
  await open({ place: '/range' }); await tick(2)
  await draw({ place: '/range' }); await press('Next'); await tick(6, true)
  expect([...picked]).toEqual(['p2', 'p56'])
  await leave()
})
it('goes to the first page when another order is chosen', async () => {
  const onSort = vi.fn()
  await open({ place: '/order', onSort }); await press('Page 3'); await press('Name')
  expect([said(), onSort.mock.calls]).toEqual(['1 to 50 of 135', [[{ by: 'name', dir: 'desc' }]]])
  await leave()
})
it('shows the row that has the focus when K goes back from a short last page', async () => {
  let top = 0
  const get = vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(() => top), set = vi.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(to => { top = Math.min(to, rows().length * 44) })
  await open({ place: '/back' }); await press('Page 3')
  for (const key of ['j', 'k']) await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key })) })
  expect([said(), top]).toEqual(['51 to 100 of 135', 49 * 44])
  await leave(); get.mockRestore(); set.mockRestore()
})
it('keeps the focus on somebody who is there when the last one is gone', async () => {
  const onOpen = vi.fn(), key = (key: string) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key })) })
  await open({ place: '/gone', onOpen }, ids.slice(0, 3)); for (const k of ['j', 'j', 'j']) await key(k)
  await draw({ place: '/gone', onOpen }, ids.slice(0, 2)); await key('Enter')
  expect(onOpen.mock.calls).toEqual([['p1']])
  await leave()
})
