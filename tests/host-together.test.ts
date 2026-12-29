import { QueryClientProvider } from '@tanstack/react-query'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { COPY, copyOf, type HostView } from '../shared/host.ts'
import { CARDS, type ConnectionCard as Card, type ConnectionKey } from '../shared/connections.ts'
import { FIRST_ID } from '../shared/team.ts'
import { cloudflare } from '../server/host/cloudflare.ts'
import { vercel } from '../server/host/vercel.ts'

vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('window', {})
vi.stubGlobal('location', { search: '', hash: '', pathname: '/w/bbbbbbbb/settings/connections', assign: () => {} })
const { queryClient } = await import('../web/src/lib/queries'), { ConfirmProvider } = await import('../web/src/components/app/confirm'), { HOST } = await import('../web/src/features/settings/online-going')
const { HostPanel, OnlineSettings } = await import('../web/src/features/settings/online'), { VercelSettings } = await import('../web/src/features/settings/vercel'), { Away } = await import('../web/src/features/settings/online-away'), { ConnectionCard } = await import('../web/src/features/settings/connection-card')

const VIEW: HostView = { phase: 'here', online: false, host: null, address: null, since: 1, lines: [], share: null, busy: false, problem: null, version: '1.1.0', onlineVersion: null, cards: [cloudflare.card, vercel.card], leftover: false, runsOn: false, up: true, domain: null, connected: { cloudflare: { account: 'Example Studio' } }, stored: null, usage: null }
function page(el: ReactElement, more: Partial<HostView> = {}, me = FIRST_ID) {
  queryClient.setQueryData(HOST, { ...VIEW, ...more })
  queryClient.setQueryData(['me'], { id: me, role: 'owner', team: [] })
  queryClient.setQueryData(['workspaces'], me === FIRST_ID ? [{ id: '', name: 'Northwind' }, { id: 'bbbbbbbb', name: 'Harbor Cafe', here: true }] : [{ id: 'bbbbbbbb', name: 'Harbor Cafe', here: true }])
  const html = renderToStaticMarkup(h(QueryClientProvider, { client: queryClient }, h(MemoryRouter, null, h(ConfirmProvider, null, el))))
  return { html, text: html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') }
}
beforeEach(() => queryClient.clear())

it('says in another workspace that all are hosted together, and leads the first person to where that is done', () => {
  for (const el of [h(OnlineSettings), h(VercelSettings)]) {
    const { html, text } = page(el)
    expect(text).toContain('All workspaces are hosted together. You start that in Northwind.')
    expect(html).toContain('href="/settings/connections#online"')
    expect(text).not.toMatch(/Host it|Connect\b/)
  }
  expect(page(h(HostPanel, { host: 'cloudflare' })).text.trim()).toBe('')
  const online = page(h(OnlineSettings), { online: true, phase: 'away', host: { key: 'cloudflare', name: 'Cloudflare' }, address: 'https://crm.example.com/w/bbbbbbbb' }).text
  expect(online).toContain('crm.example.com/w/bbbbbbbb')
  expect(online).toContain('All workspaces are hosted together, and you look after that in Northwind.')
  expect(online).not.toContain('open Homou on the computer')
})
it('has no button to connect what only the first workspace connects, and says what the one of Cloudflare does here', () => {
  const card = (key: ConnectionKey, state: Card['state'] = 'off') => page(h(ConnectionCard, { connection: CARDS.find(c => c.key === key)!, card: { key, state, detail: state === 'on' ? 'Example' : '', costs: null, problem: null, tries: '', accounts: [], test: null }, open: false, linked: false, onToggle: () => {}, children: null })).text
  expect(card('supabase')).toContain('All workspaces share one Supabase.')
  expect(card('vercel')).toContain('All workspaces are hosted together.')
  for (const key of ['supabase', 'vercel'] as const) expect(card(key)).not.toMatch(/Connect\b/)
  expect(card('cloud')).toMatch(/Booking links and website chat, for this workspace\. Add booking links/)
  expect(card('cloud')).not.toMatch(/Connect\b/)
  expect([card('google'), card('supabase', 'on')]).toEqual([expect.stringContaining('Connect'), expect.stringContaining('Connected')])
})
it('does not name the first workspace to somebody who is not in it', () => {
  const { html, text } = page(h(OnlineSettings), {}, 'kim')
  expect(text).toContain('You start that in the first workspace.')
  expect(html).not.toMatch(/Northwind|href=/)
})
it('says how many are online, on the page of the computer', () => {
  const online = { phase: 'away', host: { key: 'cloudflare', name: 'Cloudflare' }, address: 'https://crm.example.com' } as const
  expect(page(h(Away), { ...online, workspaces: 3 }).text).toContain('with your 3 workspaces')
  expect(page(h(Away), online).text).not.toContain('workspaces')
})
it('knows of a downloaded copy which workspace it is of, before anybody sends it', async () => {
  const file = (head: string, about: object) => { const said = Buffer.from(JSON.stringify(about)), long = Buffer.alloc(4); long.writeUInt32BE(said.length); return new Blob([head, long, said, 'the rest']) }
  expect(await copyOf(file(COPY, { data: 1, workspace: 'bbbbbbbb', name: 'Harbor Café' }))).toMatchObject({ workspace: 'bbbbbbbb', name: 'Harbor Café' })
  expect((await copyOf(file(COPY, { data: 1 })))?.workspace).toBeUndefined()
  for (const other of [file('Something els', {}), new Blob(['PK']), new Blob([])]) expect(await copyOf(other)).toBeNull()
})
