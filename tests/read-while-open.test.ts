// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Thread } from '../web/src/features/conversations/thread'
import { queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/conversations/composer', () => ({ Composer: () => null, focusComposer: () => {} }))
vi.mock('../web/src/features/conversations/message-item', () => ({ MessageItem: () => null }))

let root: Root, asked: unknown[] = [], focus = true
/** The conversation as the server has it. */
let conversation: Record<string, unknown>
const pass = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
const arrives = async (patch: Record<string, unknown>) => { conversation = { ...conversation, ...patch }; await act(() => queryClient.invalidateQueries()); await pass() }

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } })
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focus)
})
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals() })

it('what arrives in the conversation in front of you is read, also STOP and an out-of-office answer, and marking it unread holds', async () => {
  conversation = { id: 'v1', contactId: 'c1', unread: 0, lastInboundAt: 100, lastMessageAt: 100 }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (init.method === 'PATCH') { const patch = JSON.parse(String(init.body)); asked.push(patch); conversation = { ...conversation, ...patch } }
    const json = url.endsWith('/conversation') || init.method === 'PATCH' ? conversation : url.endsWith('/contacts/c1') ? { id: 'c1', name: 'Mia Fox', firstName: 'Mia' } : url.endsWith('/me') ? { id: 'owner', alone: true, team: [], rights: { write: true } } : []
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Thread, { contactId: 'c1' })))) })
  await pass()
  expect(asked).toEqual([])
  await arrives({ unread: 1, lastInboundAt: 200, lastMessageAt: 200 }); expect(asked).toEqual([{ unread: 0 }])
  // Nobody waits for an answer to these, so the time of their last message stays as it is.
  await arrives({ unread: 1, lastMessageAt: 300 }); expect(asked).toEqual([{ unread: 0 }, { unread: 0 }])
  await arrives({ unread: 1 }); expect(asked).toHaveLength(2)
  focus = false; await arrives({ unread: 1, lastMessageAt: 400 }); expect(asked).toHaveLength(2)
  focus = true; await act(async () => { window.dispatchEvent(new Event('focus')) }); expect(asked).toHaveLength(3)
})
