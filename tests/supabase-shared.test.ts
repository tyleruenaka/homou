// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SupabaseStatus } from '../shared/sync.ts'
import { FIRST_ID } from '../shared/team.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
window.history.replaceState(null, '', '/w/ab12cd34/settings/connections')
const { SupabaseSettings } = await import('../web/src/features/settings/supabase'), { STATUS } = await import('../web/src/features/settings/supabase-work'), { ME, queryClient } = await import('../web/src/lib/queries')
const OFF: SupabaseStatus = {
  project: null, phase: null, progress: null, update: null, lastSyncAt: null, waiting: 0, offline: false, problem: null, refused: [], files: { waiting: 0, tooBig: [] }, conflicts: [],
  work: { state: 'here', computer: null, seenAt: null, missing: [], unsure: false, alone: true }, thisComputer: 'This Mac', tokenUrl: 'https://example.com/tokens',
}
const ON: SupabaseStatus = { ...OFF, phase: 'live', project: { ref: 'abc', name: 'Example', organization: 'Acme', schema: 'crm_ab12cd34', tablesUrl: 'https://example.com/tables' } }
const cafe = { id: 'ab12cd34', name: 'Harbor Cafe', logo: '', people: 1, unread: 0, here: true }, first = { ...cafe, id: '', name: 'Northwind', here: false }
let root: Root, box: HTMLElement
beforeEach(() => { vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 })); box = document.body.appendChild(document.createElement('div')); root = createRoot(box) })
afterEach(() => { act(() => root.unmount()); box.remove(); queryClient.clear(); vi.unstubAllGlobals() })
function show(status: SupabaseStatus, me: string, workspaces: object[]) {
  queryClient.setDefaultOptions({ queries: { staleTime: Infinity, retry: false, enabled: false } })
  queryClient.setQueryData(STATUS, status)
  queryClient.setQueryData(['workspaces'], workspaces)
  queryClient.setQueryData(ME.queryKey, { id: me, role: 'owner', team: [], alone: true } as never)
  act(() => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(SupabaseSettings)))))
}
const says = (words: string) => expect(box.textContent).toContain(words)
const never = () => { expect(box.querySelector('input[type=password]')).toBeNull(); expect([...box.querySelectorAll('button')].map(b => b.textContent)).not.toContain('Disconnect') }

it('leads the first person to the first workspace, connected or not', () => {
  show(OFF, FIRST_ID, [first, cafe])
  says('All workspaces share one Supabase. Connect it in Northwind, and this workspace follows by itself.')
  expect(box.querySelector('a')).toMatchObject({ textContent: 'Open Northwind' })
  expect(box.querySelector('a')!.getAttribute('href')).toBe('/settings/connections#supabase')
  never()
  show(ON, FIRST_ID, [first, cafe])
  says('It is connected in Northwind.')
  says('choose crm_ab12cd34 instead of public')
  says('Up to date.')
  never()
})
it('does not name the first one to somebody who is not in it, and leads nowhere', () => {
  for (const status of [OFF, ON]) {
    show(status, 'kim', [cafe])
    says('in the first workspace')
    expect(box.textContent).not.toMatch(/Northwind|Example|Acme/)
    expect(box.querySelector('a')).toBeNull()
    never()
  }
})
it('says when the first one has something to do first', () => {
  const problem = { fix: 'first' as const, message: 'It needs something in the first workspace.' }
  show({ ...OFF, problem }, FIRST_ID, [first, cafe])
  says('It needs something in the first workspace.')
  says('Supabase is connected in Northwind.')
  show({ ...ON, problem }, FIRST_ID, [first, cafe])
  says('It needs something in the first workspace.')
  never()
})
