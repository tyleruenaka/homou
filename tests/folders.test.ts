// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmProvider } from '../web/src/components/app/confirm'
import { dragged, FolderRail, FolderRow, useFolderNames } from '../web/src/components/app/folder-rail'
import { SidebarProvider } from '../web/src/components/ui/sidebar'
import { queryClient } from '../web/src/lib/queries'
import AutomationsPage from '../web/src/pages/workflows'

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root, box: HTMLElement, saved: Record<string, unknown>, things: Record<string, string | null>, at: string | null
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box); saved = {}; at = null
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { if (init?.method === 'PUT') saved[path.split('/').at(-1)!] = JSON.parse(init.body as string).value; return new Response(JSON.stringify(saved)) })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); toast.mockClear(); toast.error.mockClear(); vi.unstubAllGlobals() })

async function show(start: typeof things, home?: string, fixed?: boolean) {
  const Rail = () => {
    const [all, setAll] = useState(start), [open, setOpen] = useState<string | null>(null)
    things = all; at = open
    const folders = useFolderNames('some_folders', Object.values(all).flatMap(f => f ?? []), { home, taken: 'From messages' })
    return createElement(FolderRail, { folders, fixed, open, onOpen: name => setOpen(name), what: home ? 'file' : 'automation', total: Object.keys(all).length, inside: name => Object.keys(all).filter(id => all[id] === name), move: (id, to) => setAll(now => ({ ...now, [id]: to })) })
  }
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Rail))))
}
const wait = () => act(() => new Promise<void>(done => setTimeout(done, 20)))
const button = (name: string) => [...document.querySelectorAll<HTMLElement>('button, [role=menuitem]')].find(b => (b.getAttribute('aria-label') ?? b.textContent)!.startsWith(name))!
const click = async (name: string) => { await act(async () => button(name).click()); await wait() }
const names = () => [...box.querySelectorAll('nav > div > button:first-child')].map(b => b.textContent)
const write = async (text: string) => {
  const input = box.querySelector<HTMLInputElement>('[aria-label="Folder name"]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))); await wait()
}
const menu = async (folder: string, entry: string) => { await act(async () => button(`More for ${folder}`).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))); await wait(); await click(entry) }

it('makes a folder that stays while it is empty, and never the same one twice', async () => {
  await show({ a: null })
  await click('New folder'); await write(' Sales ')
  expect([names(), at, saved]).toEqual([['All automations1', 'Sales'], 'Sales', { some_folders: ['Sales'] }])
  await click('All automations'); await click('New folder'); await write('sales')
  expect([names(), at]).toEqual([['All automations1', 'Sales'], 'Sales'])
  await click('New folder'); await write('from messages')
  expect(names()).toHaveLength(2); expect(toast.error).toHaveBeenCalled()
})
it('takes everything along when a folder gets another name', async () => {
  await show({ a: 'Sales', b: 'Sales', c: 'Care', d: null })
  await click('Sales'); await menu('Sales', 'Rename'); await write('Deals')
  expect([names(), things, at]).toEqual([['All automations4', 'Care1', 'Deals2'], { a: 'Deals', b: 'Deals', c: 'Care', d: null }, 'Deals'])
  await menu('Deals', 'Rename'); await write('care')
  expect(things.a).toBe('Deals'); expect(toast.error).toHaveBeenCalled()
})
it.each([[undefined, null, '1 automation kept, in no folder now'], ['General', 'General', '1 file moved to General']])('removes a folder and puts it back, with %s as the place for the rest', async (home, to, said) => {
  await show({ a: 'Sales', b: 'Care' }, home)
  await click('Sales'); await menu('Sales', 'Remove')
  expect([things, at, names().some(n => n?.startsWith('Sales'))]).toEqual([{ a: to, b: 'Care' }, null, false])
  const { description, action } = toast.mock.calls[0][1]
  expect(description).toBe(said)
  await act(async () => action.onClick()); await wait()
  expect([things, names().includes('Sales1')]).toEqual([{ a: 'Sales', b: 'Care' }, true])
})
it('keeps what was made since when a removed folder comes back', async () => {
  await show({ a: null })
  await click('New folder'); await write('Sales'); await menu('Sales', 'Remove')
  await click('New folder'); await write('Care')
  await act(async () => toast.mock.calls[0][1].action.onClick()); await wait()
  expect([names(), saved]).toEqual([['All automations1', 'Care', 'Sales'], { some_folders: ['Care', 'Sales'] }])
})
it('leaves what went into another folder since where it is', async () => {
  await show({ a: 'Sales', b: 'Sales', c: 'Care' })
  await menu('Sales', 'Remove')
  const care = [...box.querySelectorAll('nav > div')].find(row => row.textContent?.startsWith('Care'))!, drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { types: ['application/x-crm-item'], getData: () => 'b', files: [] } })
  await act(async () => { care.dispatchEvent(drop) }); await wait()
  expect(things).toEqual({ a: null, b: 'Care', c: 'Care' })
  await act(async () => toast.mock.calls[0][1].action.onClick()); await wait()
  expect(things).toEqual({ a: 'Sales', b: 'Care', c: 'Care' })
})
it('brings the open folder into view, which can be off the screen on a phone', async () => {
  const seen: string[] = []; Element.prototype.scrollIntoView = function () { seen.push(this.textContent!) }
  await show({ a: 'Sales', b: 'Care' })
  await click('Sales'); await click('New folder'); await write('Zoo')
  expect(seen).toEqual(['All automations2', 'Sales1', 'Zoo'])
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})
it('only shows them to somebody who may not change them', async () => {
  await show({ a: 'Sales' }, undefined, true)
  expect([names(), button('New folder'), button('More for Sales')]).toEqual([['All automations1', 'Sales1'], undefined, undefined])
  await click('Sales'); expect(at).toBe('Sales')
})
it('takes what is dropped on a folder, and nothing dropped on all of them', async () => {
  await show({ a: 'Sales', b: null })
  const data = new Map<string, string>(), dataTransfer = { setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? '', get types() { return [...data.keys()] }, files: [] }
  dragged('b').onDragStart({ dataTransfer } as never)
  const drop = (name: string) => act(async () => { button(name).dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer })) })
  await drop('All automations'); expect(things.b).toBeNull()
  await drop('Sales'); expect(things.b).toBe('Sales')
})

it('is the first row of a list too: opens, takes what is dropped on it, and gets another name', async () => {
  const did: unknown[] = [], own = { onRename: (to: string) => did.push(to), onRemove: () => did.push('remove'), removing: 'Remove' }
  await act(async () => { root.render(createElement(FolderRow, { label: 'Follow-up', note: '2 automations', onOpen: () => did.push('open'), onDrop: id => did.push(id), own })) })
  await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent!.startsWith('Follow-up'))!.click() })
  const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { types: ['application/x-crm-item'], getData: () => 'w1', files: [] } })
  await act(async () => { document.querySelector('li')!.dispatchEvent(drop) })
  expect(did).toEqual(['open', 'w1'])
})
const workflow = (id: string, name: string, folder: string | null = null) => ({ id, name, description: null, folder, draft: { triggers: [], steps: [] }, live: null, settings: {}, people: { total: 0, waiting: 0, going: 0 }, failedRuns: 0, memberId: null })
async function showAutomations(address: string, all: object[]) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { if (init?.method === 'PUT') saved[path.split('/').at(-1)!] = JSON.parse(init.body as string).value; return new Response(JSON.stringify(path === '/api/workflows' ? all : path === '/api/prefs' ? saved : path === '/api/me' ? { id: 'first', role: 'owner', alone: true, rights: { automations: true }, team: [] } : [])) })
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(ConfirmProvider, null, createElement(MemoryRouter, { initialEntries: [address] }, createElement(SidebarProvider, null, createElement(AutomationsPage))))))); await wait()
}
it('shows a new folder of automations also when it was made while searching', async () => {
  await showAutomations('/workflows?q=nothing', [workflow('w1', 'Welcome')])
  await click('New folder'); await write('Sales')
  expect([...box.querySelectorAll('ul > li')].map(l => l.textContent)).toEqual([expect.stringContaining('Sales'), expect.stringContaining('Welcome')])
})
it('shows only the automations of the open folder', async () => {
  await showAutomations('/workflows?folder=Sales', [workflow('w1', 'Welcome'), workflow('w2', 'Offer', 'Sales')])
  expect([...box.querySelectorAll('ul > li')].map(l => l.textContent)).toEqual([expect.stringContaining('Offer')])
})
