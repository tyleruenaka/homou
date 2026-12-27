// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { FieldDef } from '../shared/fields'
import { FieldSelect } from '../web/src/components/app/filter-builder'
import { FieldFolders, type Row } from '../web/src/features/contacts/detail-fields'
import { FieldSettings } from '../web/src/features/settings/fields'
import { queryClient } from '../web/src/lib/queries'
import { Toaster } from '../web/src/components/ui/sonner'

const drop = vi.hoisted(() => ({ on: undefined as ((ids: string[], moved: string, over: string) => void) | undefined }))
vi.mock('../web/src/features/contacts/sortable', async original => { const real = await original<typeof import('../web/src/features/contacts/sortable')>(); return { ...real, SortableList: (props: Parameters<typeof real.SortableList>[0]) => { drop.on = props.onReorder; return createElement(real.SortableList, props) } } })
let root: Root | undefined, saved: unknown[] = []
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => { if (init?.method === 'PUT') saved.push(JSON.parse(String(init.body)).value); return new Response('{}', { headers: { 'content-type': 'application/json' } }) })
})
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; saved = [] })
const show = async (what: React.ReactElement) => { root = createRoot(document.body.appendChild(document.createElement('div'))); await act(async () => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, what))) }
const texts = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(e => !e.closest('[hidden]')).map(e => e.textContent)
const turn = () => new Promise(r => setTimeout(r))
const click = (e: Element) => act(async () => { (e as HTMLElement).click(); await turn() })

it('gives every folder its own heading in the field menu, and finds its fields by its name', async () => {
  const field = (path: string, label: string, folder?: string): FieldDef => ({ path, label, kind: 'text', ...(folder ? { folder } : {}) })
  await show(createElement(FieldSelect, { fields: [field('contact.name', 'Full name'), field('contact.policy', 'Policy number', 'Insurance'), field('contact.beds', 'Bedrooms', 'Property'), field('contact.color', 'Color'), field('company.vat', 'VAT number', 'Billing')], onSelect: () => {}, children: createElement('button', {}, 'Add') }))
  await click(document.querySelector('button')!)
  expect(texts('[cmdk-group-heading]')).toEqual(['Contact', 'Contact: Insurance', 'Contact: Property', 'Company: Billing'])
  expect(texts('[cmdk-group]')[0]).toBe('ContactFull nameColor')
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'insurance'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(texts('[role=option]')).toEqual(['Policy number'])
})

it('leaves out what only has the typed letters somewhere, so Enter takes the field in a later folder', async () => {
  await show(createElement(FieldSelect, { fields: [{ path: 'contact.address1', label: 'Street address', kind: 'text' }, { path: 'contact.custom.alarm_code', label: 'Alarm code', kind: 'text', folder: 'Access' }], onSelect: () => {}, children: createElement('button', {}, 'Add') }))
  await click(document.querySelector('button')!)
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'access'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(texts('[cmdk-item]')).toEqual(['Alarm code'])
})
it('shows the folders of a record, and remembers which are closed', async () => {
  const row = (label: string, value: string | null, folder: string | null): Row => ({ id: label, label, value, folder, onSave: () => {} })
  await show(createElement(FieldFolders, { object: 'contact', rows: [row('Color', 'Red', null), row('Policy number', 'A1', 'Insurance'), row('Covers', null, 'Insurance'), row('Bedrooms', '3', 'Property')] }))
  const folders = () => [...document.querySelectorAll('[data-slot=collapsible-trigger]')]
  expect(folders().map(f => f.textContent)).toEqual(['Insurance1', 'Property1'])
  expect(texts('label')).toEqual(['Policy number', 'Bedrooms'])
  await click(folders()[0])
  expect(texts('label')).toEqual(['Bedrooms'])
  expect(saved).toEqual([['contact:Insurance']])
})
it('renames a folder without losing the next click, and Undo of removing it leaves later changes alone', async () => {
  let fields = [['a', 'Policies'], ['b', 'Policies'], ['c', 'Online']].map(([id, folder], position) => ({ id, object: 'contact', key: id, name: `Field ${id}`, type: 'text', options: [], position, folder: folder as string | null }))
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/fields/order') { const { ids, folders } = JSON.parse(String(init!.body)); fields = ids.map((id: string) => ({ ...fields.find(f => f.id === id)!, folder: folders[id] })) }
    return new Response(JSON.stringify(url === '/api/fields' ? fields : {}), { headers: { 'content-type': 'application/json' } })
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root!.render(createElement(QueryClientProvider, { client: queryClient }, createElement(FieldSettings), createElement(Toaster))))
  await act(async () => { await queryClient.refetchQueries({ queryKey: ['fields'] }); await turn() })
  const label = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!, inFolders = () => Object.fromEntries(fields.map(f => [f.id, f.folder])), view = (name: RegExp) => click([...document.querySelectorAll('[role=radio]')].find(e => name.test(e.textContent!))!)
  const type = (el: HTMLInputElement, text: string) => act(async () => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })) })
  await view(/^Folders/)
  const name = label('Name of the folder Policies'), away = label('Remove the folder Policies')
  await type(name, 'Cover')
  await act(async () => { away.focus(); await turn() })
  expect(inFolders()).toEqual({ a: 'Cover', b: 'Cover', c: 'Online' })
  expect(document.activeElement).toBe(label('Remove the folder Cover'))
  await click(away)
  expect(inFolders()).toEqual({ a: null, b: null, c: 'Online' })
  await view(/^Fields/)
  await click(label('Folder of Field b'))
  await click([...document.querySelectorAll('[role=option]')].find(e => e.textContent === 'Online')!)
  await click([...document.querySelectorAll('button')].find(e => e.textContent === 'Undo')!)
  expect(inFolders()).toEqual({ a: 'Cover', b: 'Online', c: 'Online' })
  await act(async () => { drop.on!(['c', 'b', 'a'], 'a', 'b'); await turn() })
  expect([inFolders(), document.body.textContent]).toEqual([{ a: 'Online', b: 'Online', c: 'Online' }, expect.stringContaining('"Field a" is in the folder "Online" now')])
  await click([...document.querySelectorAll('[data-sonner-toast]')].find(e => e.textContent!.includes('Field a'))!.querySelector('button')!)
  expect([inFolders(), fields.map(f => f.id)]).toEqual([{ a: 'Cover', b: 'Online', c: 'Online' }, ['a', 'c', 'b']])
  await click([...document.querySelectorAll('button')].find(e => e.textContent === 'New folder')!)
  await type(label('Folder name'), 'Insurance'); await act(async () => { label('Folder name').blur(); await turn() })
  expect(label('Name of the folder Insurance')).toBeTruthy()
  await click([...document.querySelectorAll('button')].find(e => e.textContent === '2 fields')!)
  expect(['a', 'b', 'c'].filter(id => label(`Name of Field ${id}`))).toEqual(['b', 'c'])
  for (const id of ['b', 'c']) { await click(label(`Folder of Field ${id}`)); await click([...document.querySelectorAll('[role=option]')].find(e => e.textContent === 'Cover')!) }
  expect(inFolders()).toEqual({ a: 'Cover', b: 'Cover', c: 'Cover' })
  expect(document.body.textContent).toContain('This folder is empty')
  await view(/^Folders/)
  expect(label('Name of the folder Online')).toBeTruthy()
})
