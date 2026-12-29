// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'

const heard = vi.hoisted(() => ({ alerts: 0 }))
vi.mock('@/features/settings/connection-banner', () => ({ ConnectionBanner: () => 'The bar about connections.' }))
vi.mock('@/features/accounts/banner', () => ({ ResearchBanner: () => 'The bar about research.' }))
vi.mock('@/features/settings/online-next', () => ({ HostNext: () => 'The window that starts the move.', hostNext: { get: () => null } }))
vi.mock('@/features/command/alerts', async original => ({ ...await original<object>(), useAlerts: () => { heard.alerts++ } }))

it('has the bars about connections and research, the notifications of the computer and the move after the setup on every screen', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, showLook: Object.assign(() => {}, { last: {} }) })
  Object.assign(navigator, { locks: { request: () => new Promise(() => {}) } }); vi.stubGlobal('fetch', () => new Promise(() => {}))
  const { queryClient } = await import('../web/src/lib/queries'), { Shell } = await import('../web/src/components/app/shell'), root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(Shell)))))
  expect(document.body.textContent).toMatch(/The bar about connections\.The bar about research\..*The window that starts the move\./)
  expect(heard.alerts).toBeGreaterThan(0)
  await act(async () => root.unmount())
})
