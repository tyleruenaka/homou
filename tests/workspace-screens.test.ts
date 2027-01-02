// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { locks } from 'node:worker_threads'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router'
import { Toaster, toast } from 'sonner'
import { parseSync } from 'vite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { outgrown, SIZES } from '../shared/host.ts'
import { FIRST_ID } from '../shared/team.ts'
import type { PersonWorkspace, WorkspaceView } from '../shared/workspaces.ts'
import { SidebarProvider } from '../web/src/components/ui/sidebar'
import { playOpening } from '../web/src/features/opening/play'
import { ProfileSettings } from '../web/src/features/settings/profile'
import { TeamSettings } from '../web/src/features/settings/team'
import { VercelSettings } from '../web/src/features/settings/vercel'
import { LeaveWindow } from '../web/src/features/team/leave'
import { PersonSheet } from '../web/src/features/team/person'
import { WorkspaceMenu } from '../web/src/features/workspaces/menu'
import { api, prove } from '../web/src/lib/api'
import { ME, queryClient, useMe } from '../web/src/lib/queries'
import Join from '../web/src/pages/join'
import SignIn from '../web/src/pages/sign-in'

const RIGHTS = { write: true, calls: false, ai: true, reports: true, give: true, delete: false, export: false, import: false, bulk: false, automations: false, setup: false, leads: false }
const person = (id: string, name: string, more: object = {}) => ({ id, name, email: `${name.split(' ')[0].toLowerCase()}@example.com`, phone: null, title: null, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null, role: 'member', sees: 'all', rights: RIGHTS, numbers: [], number: null, mailboxes: [], mailboxId: null, hours: null, daysOff: [], notices: {}, signature: '', joinedAt: 1, lastSeenAt: null, twoStep: false, todo: [], ...more })
const sam = person(FIRST_ID, 'Sam Rivera', { role: 'owner' }), kim = person('kim', 'Kim Park'), lee = person('lee', 'Lee Novak', { status: 'invited', joinedAt: null }), old = person('old', 'Olga Stone', { status: 'left' }), TEAM = [sam, kim, lee, old]
const here: WorkspaceView = { id: '', name: 'Northside Roofing', logo: '', people: 3, unread: 4, here: true }, acme: WorkspaceView = { id: 'acme2345', name: 'Acme', logo: '', people: 1, unread: 7, here: false }, bay: WorkspaceView = { id: 'bay23456', name: '', logo: 'data:image/png;base64,AA==', people: 1, unread: 0, here: false }
const place = (w: WorkspaceView, more: Partial<PersonWorkspace> = {}): PersonWorkspace => ({ id: w.id, name: w.name, here: w.here, role: null, status: null, mayAdd: false, ...more })
const NOTHING = { contacts: 0, companies: 0, opportunities: 0, tasks: 0, appointments: 0, waiting: 0, messages: 0, numbers: 0, mailboxes: 0, automations: 0, agents: 0, calendars: 0 }

const phone = vi.hoisted(() => ({ onCall: false }))
vi.mock('../web/src/features/phone/phone-provider', async original => ({ ...await original<object>(), useOnCall: () => phone.onCall }))

let root: Root, sent: { method: string; url: string; body: any }[], answers: Record<string, unknown>, went: string[], address = ''
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
})
beforeEach(() => {
  sent = []; went = []; phone.onCall = false; queryClient.clear()
  answers = { 'GET /me': { ...sam, alone: false, team: TEAM, door: 'home', online: false, lookingAs: null }, 'GET /account': { businessName: 'Northside Roofing', logo: '', currency: 'USD' }, 'GET /workspaces': [here], 'GET /team': TEAM, 'GET /team/settings': { newContacts: { to: { kind: 'nobody' }, ownNumber: true }, online: true, address: null, doorProblem: null, ask: { ring: [], unassigned: 0 } }, 'GET /connections': {}, 'GET /prefs': {} }
  const go = (to: string) => { went.push(to) }
  vi.stubGlobal('location', { pathname: '/', search: '', hash: '', origin: 'http://localhost:4747', assign: go, replace: go, reload: () => go('again') })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', said = answers[`${method} ${url.replace(/^\/api/, '').split('?')[0]}`]
    if (method !== 'GET') sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return said instanceof Response ? said.clone() : said ? Response.json(said) : Response.json({ error: 'Not in this test', code: 'not_found' }, { status: 404 })
  })
})
afterEach(async () => { await act(async () => { root?.unmount(); playOpening(null); toast.dismiss() }); document.body.innerHTML = ''; vi.unstubAllGlobals() })
const wait = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)) })
const Address = () => { const l = useLocation(); address = l.pathname + l.search; return null }
async function show(what: ReactElement, at = '/') {
  await queryClient.fetchQuery(ME)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, createElement(SidebarProvider, null, what), createElement(Address), createElement(Toaster)))))
  await wait()
}
const text = () => document.body.textContent!
const items = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
const named = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>('button, a, [role=option], [role=menuitem], [role=combobox]')].filter(b => { const said = b.getAttribute('aria-label') ?? b.textContent!; return typeof name === 'string' ? said === name : name.test(said) }).at(-1)!
const press = async (el: Element, key: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) }); await wait() }
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); (el as HTMLElement).click() }); await wait() }
const type = async (el: HTMLInputElement, value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })) }) }
const as = (me: object) => { answers['GET /me'] = { ...(answers['GET /me'] as object), ...me } }

describe('the menu at the company name', () => {
  const menu = createElement(WorkspaceMenu, null, createElement('span', { 'data-film': 'name' }, 'Northside Roofing')), open = () => press(named(/^Northside/), 'Enter')
  it('says who is here, and leads to the team and the settings', async () => {
    await show(menu); await open()
    expect(document.querySelector('[role=menu]')!.textContent).toContain('NNorthside Roofing3 people')
    expect(items().map(i => i.textContent)).toEqual(['Members', 'Invite people', 'Workspace settings', 'Add workspace'])
    await click(named('Invite people'))
    expect(address).toBe('/settings/team?add=1')
  })
  it('counts nobody else while you work alone', async () => {
    as({ alone: true, team: [] })
    await show(menu); await open()
    expect(text()).toContain('Just you')
  })
  it('lists the others with what is unread there, and each is a whole new page', async () => {
    answers['GET /workspaces'] = [here, acme, bay]
    await show(menu); await open()
    expect(items().slice(0, 3).map(i => [i.textContent, i.getAttribute('href'), i.getAttribute('aria-current')])).toEqual([['NNorthside Roofing', null, 'true'], ['AAcme7 unread', '/w/acme2345/', null], ['Homou', '/w/bay23456/', null]])
    expect(items()[2].querySelector('img')).not.toBeNull()
  })
  it('works with the keys: arrows move, a letter jumps, Escape closes', async () => {
    answers['GET /workspaces'] = [here, acme]
    await show(menu); await open()
    expect(document.activeElement!.textContent).toContain('Northside')
    await press(document.activeElement!, 'ArrowDown'); expect(document.activeElement!.getAttribute('href')).toBe('/w/acme2345/')
    await press(document.activeElement!, 'w'); expect(document.activeElement!.textContent).toBe('Workspace settings')
    await press(document.activeElement!, 'Escape'); expect(document.querySelector('[role=menu]')).toBeNull()
  })
  it('only offers a teammate what they may open, and is just the name when that is nothing', async () => {
    as({ ...kim, team: [kim, sam] })
    await show(menu)
    expect(named(/^Northside/)).toBeUndefined(); expect(text()).toContain('Northside Roofing')
    await act(async () => { answers['GET /workspaces'] = [here, acme]; await queryClient.invalidateQueries({ queryKey: ['workspaces'] }) }); await wait(); await open()
    expect(items().map(i => i.textContent)).toEqual(['NNorthside Roofing', 'AAcme7 unread'])
  })
  it('is just the name while the opening plays', async () => {
    await show(menu); await act(async () => playOpening('film' as never))
    expect(document.querySelector('[data-film=name]')!.closest('button')).toBeNull()
    await act(async () => playOpening(null))
    expect(document.querySelector('[data-film=name]')!.closest('button')).not.toBeNull()
  })
  it('adds a workspace with a name, and opens it', async () => {
    answers['POST /workspaces'] = { id: 'new23456' }
    await show(menu); await open(); await click(named('Add workspace'))
    const box = document.querySelector<HTMLInputElement>('#workspace')!
    expect(document.activeElement).toBe(box); expect((named('Add workspace') as HTMLButtonElement).disabled).toBe(true)
    expect(text()).toContain('Its own contacts, team and connections. Hosting and database are shared.')
    await type(box, ' Harbor Homes '); await click(named('Add workspace'))
    expect([sent, went]).toEqual([[{ method: 'POST', url: '/api/workspaces', body: { name: 'Harbor Homes' } }], ['/w/new23456/']])
    expect(document.querySelector('[role=dialog] .animate-spin')).not.toBeNull()
  })
  it('says at Vercel when one more is more than the memory is recommended for, and stops nobody', async () => {
    const [{ gb, to }, next] = SIZES, host = (gb: number, online = true) => { answers['GET /host'] = { online, memory: { gb, region: 'iad1', next: null, problem: null } } }
    answers['GET /workspaces'] = Array.from({ length: to }, (_, i) => (i ? { ...acme, id: `acme234${i}` } : here)); answers['POST /workspaces'] = { id: 'new23456' }
    for (const [gb, online, said] of [[SIZES[0].gb, true, true], [SIZES[1].gb, true, false], [SIZES[0].gb, false, false]] as const) {
      host(gb, online)
      await show(menu); await open(); await click(named('Add workspace')); await wait()
      expect(text().includes(`With this one you have ${to + 1} workspaces, and the ${gb} GB of memory your CRM has at Vercel`), `${gb} ${online}`).toBe(said)
      await act(async () => root.unmount()); queryClient.clear()
    }
    host(gb)
    await show(menu); await open(); await click(named('Add workspace')); await wait()
    expect(text()).toContain(`${next.gb} GB is the largest size here and is recommended for up to ${next.to}. You can change it at any time under Connections, Vercel.`)
    await type(document.querySelector('#workspace')!, 'Harbor Homes'); await click(named('Add workspace'))
    expect(went).toEqual(['/w/new23456/'])
  })
  it('leaves the page alone while somebody is on the phone, because the call would end', async () => {
    phone.onCall = true
    answers['GET /workspaces'] = [here, acme]; answers['POST /workspaces'] = { id: 'new23456' }
    await show(menu); await open()
    expect(items()[1].getAttribute('target')).toBe('_blank')
    await click(named('Add workspace')); await type(document.querySelector('#workspace')!, 'Harbor Homes'); await click(named('Add workspace'))
    expect([went, document.querySelector('[role=dialog]')]).toEqual([[], null]); expect(text()).toContain('Harbor Homes is ready')
  })
  it('keeps the name when it did not work, and says why', async () => {
    answers['POST /workspaces'] = Response.json({ error: 'One of your workspaces does not answer. Try again in a moment.', code: 'workspace_away' }, { status: 503 })
    await show(menu); await open(); await click(named('Add workspace')); await type(document.querySelector('#workspace')!, 'Harbor Homes'); await click(named('Add workspace'))
    expect(went).toEqual([]); expect(document.querySelector<HTMLInputElement>('#workspace')!.value).toBe('Harbor Homes'); expect(text()).toContain('does not answer')
  })
})

describe('changing the memory of the online CRM', () => {
  const [small, large] = SIZES, host = (memory: object) => ({ phase: 'away', online: true, host: { key: 'vercel', name: 'Vercel' }, address: 'https://crm.example.com', cards: [], connected: {}, lines: [], up: true, workspaces: small.to + 1, memory: { gb: large.gb, region: 'iad1', next: null, problem: null, ...memory } })
  it('warns before a size that is too small is taken, says nothing when the password is not given, and keeps the place of the keyboard', async () => {
    answers['GET /host'] = host({})
    await show(createElement(VercelSettings))
    expect(text()).not.toContain('Homou gets slow')
    await click(named('Change')); await click(document.querySelector(`[role=radio][value="${small.gb}"]`)!)
    expect(text()).toContain(outgrown(small.gb, small.to + 1))
    answers['POST /host/memory'] = Response.json({ error: 'Your password, please', code: 'prove' }, { status: 401 })
    prove.ask = async () => false
    await click(named(`Change to ${small.gb} GB`))
    expect([sent.length, document.querySelector('[role=alert]'), (named(`Change to ${small.gb} GB`) as HTMLButtonElement).disabled]).toEqual([1, null, false])
    answers['POST /host/memory'] = answers['GET /host'] = host({ next: small.gb })
    await click(named(`Change to ${small.gb} GB`))
    expect(document.activeElement!.textContent).toBe(`A new machine with ${small.gb} GB is starting. Everything goes on meanwhile, and it takes over within a few minutes.`)
  })
})

describe('somebody in several workspaces', () => {
  const onLink = vi.fn(), Sheet = () => { const me = useMe(); return me ? createElement(PersonSheet, { me, p: kim as never, settings: undefined, onClose() {}, onLink, onLeave() {} }) : null }
  beforeEach(() => { onLink.mockClear(); answers['GET /team/kim/has'] = NOTHING; answers['GET /team/kim/workspaces'] = [place(here, { role: 'member', status: 'active' }), place(acme, { mayAdd: true }), place(bay, { mayAdd: true })]; answers['GET /me/workspaces'] = [here, acme, bay].map(w => place(w, { role: 'owner', status: 'active' })) })
  it('has no such section when there is one workspace', async () => {
    answers['GET /team/kim/workspaces'] = [place(here, { role: 'member', status: 'active' })]
    await show(createElement(Sheet))
    expect(text()).toContain('Kim Park'); expect(text()).not.toContain('Workspaces')
  })
  it('shows where they are, and adds them to another one with what a new teammate gets', async () => {
    answers['POST /team/kim/workspaces'] = { workspaces: [place(here, { role: 'member', status: 'active' }), place(acme, { role: 'member', status: 'active' }), place(bay, { mayAdd: true })], link: null }
    await show(createElement(Sheet))
    expect(text()).toContain('WorkspacesNorthside RoofingThis oneMember')
    await click(named('Add to a workspace')); expect(named('Workspace').textContent).toBe('Acme')
    await click(named('Add Kim'))
    expect(sent).toEqual([{ method: 'POST', url: '/api/team/kim/workspaces', body: { workspace: 'acme2345', role: 'member', sees: 'all', rights: { ...RIGHTS, calls: true } } }])
    expect(text()).toContain('This oneMemberAcmeMember'); expect(text()).toContain('Kim is in Acme now'); expect(onLink).not.toHaveBeenCalled(); expect(named('Add to a workspace')).toBeDefined()
  })
  it('hands on the link when they need one', async () => {
    answers['POST /team/kim/workspaces'] = { workspaces: [], link: 'http://localhost:4747/w/acme2345/join#x' }
    await show(createElement(Sheet)); await click(named('Add to a workspace')); await click(named('Add Kim'))
    expect(onLink).toHaveBeenCalledWith(kim, 'http://localhost:4747/w/acme2345/join#x')
  })
  it('stands in their own profile too, only to read', async () => {
    await show(createElement(ProfileSettings))
    expect(text()).toContain('WorkspacesThe same login opens all of them.Northside RoofingThis oneOwnerAcmeOwnerHomouOwner'); expect(named('Add to a workspace')).toBeUndefined()
  })
  it('says that whoever is removed here stays in the other one', async () => {
    answers['GET /team/kim/workspaces'] = [place(here, { role: 'member', status: 'active' }), place(acme, { role: 'admin', status: 'active' }), place(bay, { role: 'member', status: 'left' })]
    await show(createElement(LeaveWindow, { id: 'kim', onClose() {}, onLink }))
    expect(text()).toContain('Kim stays in Acme. You can bring Kim back for 30 days.')
  })
})

describe('adding teammates', () => {
  it('opens from an address', async () => {
    await show(createElement(TeamSettings), '/settings/team?add=1')
    expect(document.querySelector('[role=dialog]')!.textContent).toContain('Add teammates')
  })
})

describe('where signing in leads', () => {
  const signIn = async (said: object) => { answers['POST /in/password'] = said; await show(createElement(SignIn)); await type(document.querySelector('#email')!, 'kim@example.com'); await type(document.querySelector('#password')!, 'correct horse battery'); await click(named('Sign in')) }
  it('is the workspace the answer names, and only an address of a workspace', async () => {
    await signIn({ ok: true, at: '/w/acme2345/' }); expect(went).toEqual(['/w/acme2345/'])
    await act(async () => root.unmount()); document.body.innerHTML = ''; went = []
    for (const at of ['https://evil.example.com/', '//evil.example.com/', '/w/ACME2345/', '/w/acme2345/contacts', '/']) { await signIn({ ok: true, at }); await act(async () => root.unmount()); document.body.innerHTML = '' }
    expect(went).toEqual(Array(5).fill('again'))
  })
  it('goes along when joining, and when the sign-in is only good elsewhere', async () => {
    vi.stubGlobal('location', { ...location, hash: `#${'x'.repeat(24)}` })
    answers['POST /in/link'] = { kind: 'invite', name: 'Kim Park', business: 'Acme', email: 'kim@example.com' }; answers['POST /in/accept'] = { ok: true, at: '/w/acme2345/' }
    await show(createElement(Join)); await type(document.querySelector('#password')!, 'correct horse battery'); await click(named('Join'))
    expect(went).toEqual(['/w/acme2345/'])
    const heard = vi.fn(); window.addEventListener('crm-signed-out', heard)
    answers['GET /tags'] = Response.json({ error: 'Sign in first', code: 'signed_out', data: { at: '/w/bay23456/' } }, { status: 401 })
    void api.get('/tags'); await wait()
    expect([went.at(-1), heard.mock.calls.length]).toEqual(['/w/bay23456/', 0])
    answers['GET /tags'] = Response.json({ error: 'Sign in first', code: 'signed_out' }, { status: 401 })
    await expect(api.get('/tags')).rejects.toThrow('Sign in first')
    expect([went.length, heard.mock.calls.length]).toEqual([2, 1]); window.removeEventListener('crm-signed-out', heard)
  })
})

describe('an invitation for somebody who has a login already', () => {
  const see = async (more: object) => { vi.stubGlobal('location', { ...location, hash: `#${'x'.repeat(24)}` }); answers['POST /in/link'] = { kind: 'invite', name: 'Kim Park', business: 'Acme', email: 'kim@example.com', has: true, signedIn: false, by: 'Sam Rivera', ...more }; answers['POST /in/accept'] = { ok: true }; await show(createElement(Join)); sent = [] }
  it('asks for the password they have, then the digits, and joins', async () => {
    await see({})
    expect(text()).toContain('Kim, you are invited to Acme'); expect(text()).toContain('Sign in with your usual password to join.'); expect(text()).toContain('Tell Sam Rivera.')
    expect(document.querySelector<HTMLInputElement>('#email')!.value).toBe('kim@example.com')
    answers['POST /in/password'] = { code: true }; answers['POST /in/code'] = { ok: true, at: '/w/bay23456/' }
    await type(document.querySelector('#password')!, 'correct horse battery'); await click(named('Join'))
    expect([text().includes('Enter the 6 digits'), went]).toEqual([true, []])
    await type(document.querySelector('input')!, '123456'); await click(named('Continue'))
    expect(sent.map(s => [s.url, s.body])).toEqual([['/api/in/password', { email: 'kim@example.com', password: 'correct horse battery' }], ['/api/in/code', { code: '123456' }], ['/api/in/accept', { token: 'x'.repeat(24) }]])
    expect(went).toEqual(['/'])
  })
  it('is one click when they are signed in, and says why when it does not work', async () => {
    await see({ signedIn: true })
    expect(document.querySelector('input')).toBeNull()
    answers['POST /in/accept'] = Response.json({ error: 'This link does not work any more.', code: 'used' }, { status: 410 }); await click(named('Join'))
    expect([went, text().includes('This link does not work any more.')]).toEqual([[], true])
    answers['POST /in/accept'] = { ok: true }; await click(named('Join'))
    expect(went).toEqual(['/'])
  })
})

describe('the address of a workspace', () => {
  const from = async (pathname: string) => { vi.resetModules(); vi.stubGlobal('location', { ...location, pathname }); return import('../web/src/lib/place') }
  it('is nothing in the first one, where every key stays what it was', async () => {
    const p = await from('/contacts/x')
    expect([p.BASE, p.at('/api/me'), p.here(), p.own('crm-drafts'), p.FROM_HERE['x-crm-in']]).toEqual(['', '/api/me', '/contacts/x', 'crm-drafts', ''])
  })
  it('stands before every address of another one, and in its keys', async () => {
    const p = await from('/w/acme2345/contacts/x')
    expect([p.BASE, p.at('/api/me'), p.here(), p.own('crm-drafts'), p.FROM_HERE['x-crm-in']]).toEqual(['/w/acme2345', '/w/acme2345/api/me', '/contacts/x', 'crm-drafts-acme2345', 'acme2345'])
    expect([p.goElsewhere('/w/acme2345/'), p.goElsewhere('/'), went]).toEqual([false, true, ['/']])
    expect((await from('/w/acme2345')).here()).toBe('/')
  })
  it('takes only its own things out of the browser when it is deleted, and those of whoever moves in go along', async () => {
    const left = () => { const keys = Object.keys(localStorage).filter(k => /^(crm-|theme)/.test(k)).sort().map(k => `${k}=${localStorage.getItem(k)}`); localStorage.clear(); return keys }
    const fill = () => { for (const [key, value] of [['theme', 'dark'], ['crm-drafts', 'first'], ['crm-recent', 'first'], ['crm-drafts-acme2345', 'acme'], ['crm-drafts-zeta6789', 'zeta']]) localStorage.setItem(key, value) }
    fill(); (await from('/w/acme2345/')).forgetHere(['', 'acme2345', 'zeta6789'])
    expect(left()).toEqual(['crm-drafts=first', 'crm-drafts-zeta6789=zeta', 'crm-recent=first', 'theme=dark'])
    fill(); (await from('/')).forgetHere(['', 'acme2345', 'zeta6789'], 'acme2345')
    expect(left()).toEqual(['crm-drafts=acme', 'crm-drafts-zeta6789=zeta', 'theme=dark'])
  })
  it('goes along with every request', async () => {
    await from('/w/acme2345/'); const asked: [string, any][] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { asked.push([url, init.headers]); return Response.json({}) })
    await (await import('../web/src/lib/api')).api.post('/tags', { name: 'VIP' })
    expect(asked).toEqual([['/w/acme2345/api/tags', { 'x-crm': '1', 'x-crm-in': 'acme2345', 'content-type': 'application/json' }]])
  })
})

const THE_LOOK_IS_SHARED_BY_ALL_WORKSPACES = /^(theme|look|look-(own|own-at|dark|light)|-of)$/
const LEADS_AWAY = /^((window|globalThis)\.)?(fetch|open|location\.(assign|replace))$|^xhr\.open$|^(EventSource|Audio)$/
describe('the live line of many tabs', () => {
  it('stays open in the one that is looked at, and never takes all six connections of the browser', async () => {
    vi.stubGlobal('navigator', { locks })
    const { keepLine } = await import('../web/src/lib/place'), open = new Set<string>(), settled = () => new Promise(done => setTimeout(done, 60)), tabs: { name: string; page: EventTarget & { hidden: boolean }; leave: () => void }[] = []
    const see = async (name: string) => { for (const t of tabs) { const hidden = t.name !== name; if (t.page.hidden !== hidden) { t.page.hidden = hidden; t.page.dispatchEvent(new Event('visibilitychange')) } } await settled() }
    const add = async (name: string) => {
      const page = Object.assign(new EventTarget(), { hidden: true })
      tabs.push({ name, page, leave: keepLine(until => new Promise(done => { open.add(name); until.addEventListener('abort', () => { open.delete(name); done() }) }), `crm-live-${name}`, page as never) })
      await see(name)
    }
    for (const name of 'abcd') await add(name)
    expect([...open]).toEqual(['a', 'b', 'c', 'd'])
    for (const name of 'efgh') { await add(name); expect([open.has(name), open.size]).toEqual([true, 4]) }
    for (const name of 'abcdefgh') { await see(name); expect([open.has(name), open.size]).toEqual([true, 4]) }
    for (const t of tabs) t.leave()
    await settled()
    expect(open.size).toBe(0)
  })
})

describe('the code of the client', () => {
  const WEB = path.resolve(import.meta.dirname, '../web/src'), found = { address: [] as string[], pathname: [] as string[], key: [] as string[] }
  const files = fs.readdirSync(WEB, { recursive: true, encoding: 'utf8' }).map(f => f.replaceAll('\\', '/')).filter(f => /\.tsx?$/.test(f) && f !== 'lib/place.ts')
  for (const file of files) {
    const code = fs.readFileSync(path.join(WEB, file), 'utf8'), text = (n: any) => code.slice(n.start, n.end), say = (n: any) => `${file}:${code.slice(0, n.start).split('\n').length} ${text(n).slice(0, 90)}`
    const kept = new Map<string, any>(), router = /\blocation(: \w+)?( =|,| }).*\buseLocation\(\)|\blocation = useLocation\(\)/.test(code)
    const starts = (n: any): string => (n?.type === 'Literal' ? String(n.value) : n?.type === 'TemplateLiteral' ? n.quasis[0].value.cooked : n?.type === 'ConditionalExpression' ? [starts(n.consequent), starts(n.alternate)].find(s => s.startsWith('/')) ?? '' : '')
    const pieces = (n: any, seen = new Set<string>()): string[] => (!n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(x => pieces(x, seen)) : n.type === 'CallExpression' && text(n.callee) === 'own' ? ['own'] : n.type === 'Literal' ? [String(n.value)] : n.type === 'TemplateElement' ? (n.value.cooked ? [n.value.cooked] : [])
      : n.type === 'Identifier' ? (seen.has(n.name) || !kept.has(n.name) ? [] : pieces(kept.get(n.name), seen.add(n.name))) : Object.entries(n).flatMap(([k, v]) => (k === 'test' ? [] : pieces(v, seen))))
    const each = (n: any, see: (n: any, up: any) => void, up?: any): void => { if (Array.isArray(n)) return n.forEach(x => each(x, see, up)); if (!n || typeof n !== 'object') return; if (n.type) see(n, up); Object.values(n).forEach(x => each(x, see, n.type ? n : up)) }
    const { program } = parseSync(file, code)
    each(program, n => { if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) kept.set(n.id.name, n.init); if (n.type === 'ImportSpecifier' && n.local.name === 'PLACE') kept.set('PLACE', { type: 'Literal', value: 'own' }) })
    each(program, (n, up) => {
      const callee = n.type === 'CallExpression' || n.type === 'NewExpression' ? text(n.callee) : ''
      if (/^\/api(\/|$)/.test(starts(n)) && n.type !== 'ConditionalExpression' && !(up?.type === 'CallExpression' && text(up.callee) === 'at')) found.address.push(say(n))
      if (LEADS_AWAY.test(callee) && n.arguments.some((a: any) => starts(a).startsWith('/'))) found.address.push(say(n))
      if (n.type === 'AssignmentExpression' && /\blocation(\.href)?$/.test(text(n.left)) && starts(n.right).startsWith('/')) found.address.push(say(n))
      if (n.type === 'JSXOpeningElement' && /^(a|img|iframe|audio|video|form)$/.test(text(n.name))) for (const a of n.attributes) if (/^(href|src|action)$/.test(a.name?.name) && starts(a.value?.expression ?? a.value).startsWith('/')) found.address.push(say(a))
      if (n.type === 'MemberExpression' && text(n.property) === 'pathname' && (/^(window|globalThis|document)\.location$/.test(text(n.object)) || (text(n.object) === 'location' && !router))) found.pathname.push(say(n))
      if (/^((window|globalThis)\.)?(localStorage|sessionStorage)\.(get|set|remove)Item$|^BroadcastChannel$|^navigator\.locks\.request$/.test(callee)) { const keys = pieces(n.arguments[0]); if (!keys.length || !keys.every(k => k === 'own' || THE_LOOK_IS_SHARED_BY_ALL_WORKSPACES.test(k))) found.key.push(say(n)) }
    })
  }
  it('names every address through at(), so it stays in its workspace', () => { expect(found.address, 'Wrap it in at() from web/src/lib/place.ts').toEqual([]) })
  it('reads where it is through here()', () => { expect(found.pathname, 'Use here() from web/src/lib/place.ts, or useLocation()').toEqual([]) })
  it('keeps nothing in the browser that another workspace would find', () => { expect(found.key, 'Name it through own() from web/src/lib/place.ts').toEqual([]) })
})
