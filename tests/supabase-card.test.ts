// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SupabaseStatus } from '../shared/sync.ts'
import { SupabaseSettings } from '../web/src/features/settings/supabase'
import { STATUS } from '../web/src/features/settings/supabase-work'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
const OFF: SupabaseStatus = {
  project: null, phase: null, progress: null, update: null, lastSyncAt: null, waiting: 0, offline: false, problem: null, refused: [], files: { waiting: 0, tooBig: [] }, conflicts: [],
  work: { state: 'here', computer: null, seenAt: null, missing: [], unsure: false, alone: true }, thisComputer: 'This Mac', tokenUrl: 'https://example.com/tokens',
}
let root: Root, box: HTMLElement
beforeEach(() => { box = document.body.appendChild(document.createElement('div')); root = createRoot(box) })
afterEach(() => { act(() => root.unmount()); box.remove() })
function show(status: SupabaseStatus) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } })
  client.setQueryData(STATUS, status)
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(SupabaseSettings)))))
}

it('goes from the project to the token for it, with every permission as a line to tick off', () => {
  show(OFF)
  expect([...box.querySelectorAll('ol h4')].map(h => h.textContent)).toEqual(['Make a project', 'Get a token for that project', 'Paste it here'])
  expect([...box.querySelectorAll('label')].filter(l => l.querySelector('[role=checkbox]')).map(l => l.textContent)).toEqual([
    'Database: Read and write', 'Data API config: Read and write', 'Data API JWT secret: Read only', 'API keys: Read only', 'API key secrets: Read only', 'Projects (account-wide): Read only',
  ])
  expect(box.textContent).toMatch(/GitHub is not needed/)
})
it('says where the tables are once they are made, and leads there', () => {
  show({ ...OFF, project: { ref: 'abc', name: 'Example', organization: '', schema: 'crm', tablesUrl: 'https://supabase.com/dashboard/project/abc/editor?schema=crm' }, phase: 'live' })
  expect(box.textContent).toContain('choose crm instead of public')
  expect(box.querySelector('a[href$="/project/abc/editor?schema=crm"]')?.textContent).toBe('Open the tables')
})
