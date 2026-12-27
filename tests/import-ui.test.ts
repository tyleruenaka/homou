// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryClient } from '../web/src/lib/queries'

const FILE = { id: 'f', name: 'people.csv' }, person = (id: string, name: string) => ({ id, name, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null })
const ME = { ...person('owner', 'Olive Owner'), role: 'owner', sees: 'all', rights: { give: true, write: true, import: true, setup: true, bulk: true }, alone: false, todo: [], team: [person('owner', 'Olive Owner'), person('kim', 'Kim Lee')] }
const FLOW = { id: 'w', name: 'Outreach', status: 'draft', draft: { triggers: [], steps: [{ id: 's', type: 'send_sms', config: { body: 'Hello' } }] }, settings: {} }
let root: Root, sent: { url: string; body: any }[] = []
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') { sent.push({ url, body: JSON.parse(init.body as string) }); return Response.json(url.endsWith('/import') ? { added: ['a'], updated: [], back: [], skipped: 0, taken: 0, problems: [] } : { added: 1, skipped: [], contactIds: ['a'], spread: false }) }
    return url.endsWith('/content') ? new Response('Name,Phone\nAva Stone,(415) 555-0142\n') : Response.json(url.endsWith('/me') ? ME : url.endsWith('/files') ? [FILE] : url.endsWith('/workflows/w') ? FLOW : [])
  })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); sent = []; vi.unstubAllGlobals(); vi.restoreAllMocks() })
const named = (name: string) => [...document.querySelectorAll<HTMLElement>('button, [role=combobox], [role=option]')].find(b => (b.getAttribute('aria-label') ?? b.textContent!).endsWith(name))
const click = async (name: string) => { await vi.waitFor(() => expect(named(name), name).toBeTruthy(), 20_000); await act(async () => named(name)!.click()) }
async function show(dialog: ReactElement) {
  queryClient.setQueryData(['me'], ME)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, dialog))))
}
const props = { open: true, onOpenChange: () => {}, fileId: FILE.id }

it('an import leaves everybody unassigned when that was chosen', async () => {
  const { ImportDialog } = await import('../web/src/features/contacts/import-dialog')
  await show(createElement(ImportDialog, props))
  await click('Assign them to'); await click('Leave unassigned'); await click('Import 1 person')
  await vi.waitFor(() => expect(sent).toMatchObject([{ url: '/api/contacts/import', body: { rows: [{ phone: '(415) 555-0142' }], to: { kind: 'nobody' } } }]), 20_000)
})
it('a file for an automation gives new people to the teammate who was chosen', async () => {
  const { AddPeopleDialog } = await import('../web/src/features/workflows/add-people')
  await show(createElement(AddPeopleDialog, { ...props, workflowId: 'w' }))
  await click('Assign new people to'); await click('Kim Lee'); await click('Add 1 person')
  await vi.waitFor(() => expect(sent).toMatchObject([{ url: '/api/workflows/w/people', body: { rows: [{ phone: '(415) 555-0142' }], to: { kind: 'member', id: 'kim' } } }]), 20_000)
})
