// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cloudflare } from '../server/host/cloudflare.ts'
import { vercel } from '../server/host/vercel.ts'
import type { HostView } from '../shared/host.ts'

const server = vi.hoisted(() => ({ view: {} as object, store: 'on', begun: 0 }))
vi.mock('@/lib/api', async original => ({ ...await original<object>(), api: {
  get: async (path: string) => (path === '/host' ? server.view : path === '/connections/needs' ? { supabase: server.store } : { notes: [], signIn: { email: 'robin@example.com', password: true, code: true } }),
  post: async (path: string) => { if (path === '/host/begin') server.begun++; server.view = { ...server.view, phase: 'making' }; await queryClient.refetchQueries({ queryKey: ['host'] }); return server.view },
} }))
const { queryClient } = await import('../web/src/lib/queries'), { HostNext, hostNext } = await import('../web/src/features/settings/online-next')

const VIEW: HostView = { phase: 'here', online: false, host: null, address: null, since: null, lines: [], share: null, busy: false, problem: null, version: '1.0.1', onlineVersion: null, cards: [cloudflare.card, vercel.card], leftover: false, runsOn: false, up: true, domain: null, connected: { cloudflare: { account: 'Example Studio' }, vercel: { account: 'Example Studio' } }, stored: null, usage: null }
let root: Root, at = '', to: (path: string) => unknown
const Place = () => { at = useLocation().pathname + useLocation().hash; to = useNavigate(); return null }
const until = async (there: () => boolean) => { for (let i = 0; i < 500 && !there(); i++) await act(() => new Promise<void>(r => setTimeout(r, 20))); expect(there()).toBe(true) }
const said = () => document.querySelector('[role=dialog] h2')?.textContent
async function after(host: 'cloudflare' | 'vercel', view: Partial<HostView> = {}, store = 'on') {
  Object.assign(server, { view: { ...VIEW, ...view }, store, begun: 0 })
  hostNext.set(host)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(HostNext), createElement(Place)))))
  await until(() => !hostNext.get() || !!said())
}
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } }) })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); hostNext.set(null) })

describe('hosting that was chosen in the setup', () => {
  it('asks right away, starts the move, and leads to where one sees how it goes', async () => {
    queryClient.setQueryData(['host'], { ...VIEW, connected: {} })
    await after('cloudflare')
    expect(said()).toBe('Host your CRM on Cloudflare?')
    const go = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Host it' && !b.disabled)
    await until(() => !!go())
    await act(async () => go()!.click())
    await until(() => at === '/settings/connections#online')
    expect([server.begun, hostNext.get(), said()]).toEqual([1, null, undefined])
  })
  it('opens nothing when the account was not connected, it runs elsewhere already, or Vercel has no database', async () => {
    for (const [host, view, store] of [['cloudflare', { connected: {} }, 'on'], ['cloudflare', { phase: 'making' }, 'on'], ['cloudflare', { leftover: true }, 'on'], ['vercel', {}, 'off']] as const) {
      await after(host, view, store)
      expect([said(), hostNext.get()], `${host} ${JSON.stringify(view)}`).toEqual([undefined, null])
      await act(async () => root.unmount()); queryClient.clear()
    }
    await after('vercel')
    expect(said()).toBe('Host your CRM on Vercel?')
  })
  it('is gone when something in it leads to another page', async () => {
    await after('cloudflare')
    await act(async () => { await to('/settings/profile') })
    expect([said(), hostNext.get()]).toEqual([undefined, null])
  })
})
