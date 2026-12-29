// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { like } from 'drizzle-orm'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, settings, sqlite } from '../server/db/index.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { duty } from '../server/lib/duty.ts'
import { removeSetting, setSetting } from '../server/lib/settings.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { note } from '../server/services/audit.ts'
import { releaseAppointments, tellAppointments } from '../server/services/calendars.ts'
import { releaseMoves, tellMoves } from '../server/services/opportunities.ts'
import { hashPassword } from '../server/services/sign-in.ts'
import { FIRST_ID, type TeamLogLine } from '../shared/team.ts'
import { ADA, ask, KIM, makeTeam, NOW, put, SETS, SHARED, signIn, withDigits } from './team-world.ts'

/** Where teams and hosting meet: the password before the CRM moves, what the log says of it, and the way back in for an owner. The move itself is in host-*.test.ts. */
const PASSWORD = 'violet harbor teapot 7'
const code = async (res: Response) => ((await res.json().catch(() => null)) as { code?: string } | null)?.code
/** Somebody at the computer itself. With an address on the internet this door asks who it is, too. */
const tokens = new Map<string, string>()
const atHome = (who: string, method: string, to: string, body?: unknown) => app.request(`http://localhost:4747/api${to}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json', cookie: `crm=${tokens.get(who)}` }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' })
const provedAt = (at: number) => sqlite.prepare('update sessions set proved_at = ?').run(at)

beforeAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  makeTeam()
  for (const who of [FIRST_ID, ADA, KIM]) tokens.set(who, signIn(who))
  put('member_logins', { member_id: FIRST_ID, password: await hashPassword(PASSWORD), password_at: NOW, recovery: '[]' })
  withDigits()
})

describe('moving the CRM', () => {
  const MOVES = [['POST', '/host/begin', { host: 'cloudflare' }], ['POST', '/host/back', {}], ['POST', '/host/memory', { gb: 4 }], ['POST', '/host/give-up', { confirm: 'start here' }], ['POST', '/host/use-copy', {}], ['POST', '/host/vercel', { token: 'x' }], ['DELETE', '/host/vercel', undefined], ['GET', '/host/copy', undefined]] as const
  beforeEach(() => setSetting('team_address', 'https://crm.example.com'))
  afterEach(() => { removeSetting('team_address'); duty.asleep = () => false })
  it.each(MOVES)('%s %s asks an owner for the password again, and lets nobody else', async (method, to, body) => {
    provedAt(NOW - 3_600_000)
    const res = await atHome(FIRST_ID, method, to, body)
    expect([res.status, await code(res)]).toEqual([403, 'prove'])
    for (const who of [ADA, KIM]) expect([(await ask(who, method, to, body)).status, (await atHome(who, method, to, body)).status]).toEqual([403, 403])
  })
  it('takes the password also while the CRM is not here, or it could never come back', async () => {
    provedAt(NOW - 3_600_000)
    duty.asleep = () => true
    expect(await code(await atHome(FIRST_ID, 'GET', '/contacts'))).toBe('away')
    expect(await code(await atHome(FIRST_ID, 'POST', '/host/back', {}))).toBe('prove')
    expect((await atHome(FIRST_ID, 'POST', '/me/prove', { password: PASSWORD })).status).toBe(200)
    // Nothing is online here, so there is nothing to bring back. But it was asked.
    expect(await code(await atHome(FIRST_ID, 'POST', '/host/back', {}))).toBe('phase')
  })
  it('stands in the log for owners only', async () => {
    note('moved', { detail: { to: 'Cloudflare', owners: true } }); note('connected', { detail: { name: 'Vercel', owners: true } }); note('connected', { detail: { name: 'Twilio' } })
    const said = async (who: string) => ((await (await ask(who, 'GET', '/team/log')).json()) as TeamLogLine[]).map(l => [l.what, l.detail?.to ?? l.detail?.name])
    expect(await said(FIRST_ID)).toEqual(expect.arrayContaining([['moved', 'Cloudflare'], ['connected', 'Vercel'], ['connected', 'Twilio']]))
    expect(await said(ADA)).toContainEqual(['connected', 'Twilio'])
    expect(JSON.stringify(await said(ADA))).not.toMatch(/moved|Vercel/)
  })
})

describe('an owner who cannot get in online', () => {
  let root: Root, sent: unknown[], asked: string[]
  const text = () => document.body.textContent!, button = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent === name)
  /** The page the way a server marks it: which door, and whether the CRM is somewhere else. */
  async function show(page: 'sign-in' | 'away', { inApp = false, search = '' } = {}) {
    vi.resetModules()
    const data = document.documentElement.dataset
    delete data.door; delete data.away
    if (page === 'sign-in') data.door = 'team'; else data.away = ''
    if (inApp) Object.assign(window, { crmApp: { send: async (c: unknown) => { sent.push(c) }, listen() {} } }); else delete (window as { crmApp?: unknown }).crmApp
    history.replaceState(null, '', `/${search}`)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      asked.push(`${init.method ?? 'GET'} ${url}`)
      if (url === '/api/host/way-in') return Response.json({ error: 'It does not answer', code: 'host' }, { status: 502 })
      return Response.json({ phase: 'away', online: false, host: { key: 'cloudflare', name: 'Cloudflare' }, address: 'https://crm.example.com', since: NOW, lines: [], busy: false, problem: null, up: true, domain: null, cards: [], connected: {} })
    })
    const { queryClient } = await import('../web/src/lib/queries'), { ConfirmProvider } = await import('../web/src/components/app/confirm')
    const Page = page === 'sign-in' ? (await import('../web/src/pages/sign-in')).default : (await import('../web/src/features/settings/online-away')).Away
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(ConfirmProvider, null, createElement(Page)))))
    await vi.waitFor(() => act(async () => { expect(text()).toMatch(/Sign in|runs online/) }))
  }
  beforeEach(() => { sent = []; asked = [] })
  afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals() })

  it('is told in a browser which computer lets them in', async () => {
    await show('sign-in')
    expect(text()).toContain('open Homou on the computer you put it online from, which can let you in')
  })
  it('gets to that computer from the app, which shows the online CRM and nothing else', async () => {
    await show('sign-in', { inApp: true })
    await act(async () => button('This computer can let you in')!.click())
    expect(sent).toContainEqual({ do: 'home' })
  })
  it('finds the way to a new password there, without looking for it', async () => {
    await show('away', { inApp: true, search: '?stay' })
    expect(text()).toContain('Lost your password or your phone?')
    await act(async () => button('Choose a new password')!.click())
    expect(asked).toContain('POST /api/host/way-in')
  })
})

it('tells somebody online whose connection drops about the connection, and not to start a program they do not have', async () => {
  const said = async (door?: 'team') => {
    vi.resetModules()
    if (door) document.documentElement.dataset.door = door; else delete document.documentElement.dataset.door
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    const { api } = await import('../web/src/lib/api'), { START_IT } = await import('../web/src/lib/keys')
    return [await api.get('/contacts').catch((err: Error) => err.message), START_IT]
  }
  expect(await said('team')).toEqual(['The CRM does not answer. Check your internet connection.', 'Check your internet connection'])
  expect((await said()).join()).not.toMatch(/internet/)
  vi.unstubAllGlobals()
})

it('still knows who changed something when the program ended in the seconds for Undo', async () => {
  const heard: [string, string | null][] = []
  onEvent(e => { if (/^(opportunity|appointment)\./.test(e.type)) heard.push([e.type, e.by]) })
  undoWindow.ms = 60_000
  try {
    expect((await ask(KIM, 'PATCH', `/opportunities/${SETS.kim.deal}`, { stageId: SHARED.later })).status).toBe(200)
    expect((await ask(KIM, 'PATCH', `/appointments/${SETS.kim.meeting}`, { status: 'cancelled' })).status).toBe(200)
    const written = db.select().from(settings).where(like(settings.key, 'held_%')).all()
    releaseMoves(); releaseAppointments(); await eventsSettled(); heard.length = 0
    // All that the next start knows of it.
    db.insert(settings).values(written).run()
    tellMoves(); tellAppointments(); await eventsSettled()
    expect(heard).toEqual(expect.arrayContaining([['opportunity.stage_changed', KIM], ['appointment.status_changed', KIM]]))
    tellMoves(); tellAppointments(); await eventsSettled()
    expect(heard).toHaveLength(2)
  } finally { undoWindow.ms = 0 }
})
