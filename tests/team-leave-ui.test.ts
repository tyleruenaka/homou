// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { FIRST_ID } from '../shared/team.ts'
import { bringBack, LeaveWindow } from '../web/src/features/team/leave'
import { ME, queryClient } from '../web/src/lib/queries'

/** What the window for taking somebody out presets, says and sends. */
const person = (id: string, name: string) => ({ id, name, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null, role: 'member', numbers: id === 'kim' ? ['+14155550134'] : [], mailboxes: id === 'kim' ? ['kims'] : [] })
const team = [person(FIRST_ID, 'Sam Rivera'), person('kim', 'Kim Park'), person('lee', 'Lee Novak')], NOTHING = { contacts: 0, companies: 0, opportunities: 0, tasks: 0, appointments: 0, waiting: 0, messages: 0, numbers: 0, mailboxes: 0, automations: 0, agents: 0, calendars: 0 }
let has: object, sent: [string, any][], answer: object, root: Root, box: HTMLElement
const closed = vi.fn(), onLink = vi.fn()
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} } }); Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false, releasePointerCapture() {} }) })
beforeEach(() => {
  sent = []; answer = { clashes: 0 }; closed.mockClear(); onLink.mockClear()
  has = { ...NOTHING, contacts: 214, opportunities: 12, tasks: 9, appointments: 4, messages: 3, numbers: 1, mailboxes: 1, automations: 2 }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { sent.push([url, init.body ? JSON.parse(String(init.body)) : null]); return new Response(JSON.stringify(url.endsWith('/link') ? { link: 'http://localhost/join#x' } : answer)) }
    return new Response(JSON.stringify(url === '/api/me' ? { ...team[0], role: 'owner', alone: false, team, rights: {} } : url === '/api/team' ? team : url.endsWith('/has') ? has : url === '/api/mailboxes' ? [{ id: 'kims', email: 'kim@example.com', memberId: 'kim' }] : url === '/api/prefs' ? {} : []))
  })
  box = document.body.appendChild(document.createElement('div'))
})
afterEach(async () => { await act(async () => root?.unmount()); box.remove(); queryClient.clear(); vi.unstubAllGlobals() })
const wait = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)) })
const button = (name: RegExp) => [...document.querySelectorAll<HTMLElement>('button, [role=option], [role=menuitemradio]')].find(b => name.test(b.getAttribute('aria-label') ?? b.textContent ?? ''))!
const click = async (name: RegExp) => { const b = button(name); await act(async () => { b.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); b.click() }); await wait() }
const said = () => document.querySelector('[role=dialog]')!.textContent!
async function show() { await queryClient.fetchQuery(ME); root = createRoot(box); await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(LeaveWindow, { id: 'kim', onClose: closed, onLink })))) }); await wait() }

it('has everything chosen already, so it is one click', async () => {
  await show()
  for (const line of [/Give Kim's things toNobody/, /214 contactsUnassigned/, /12 open opportunities, 9 tasksUnassigned/, /4 upcoming meetingsUnassigned/, /3 planned messagesGo out\(/, /\(415\) 555-0134Everybody's/, /kim@example\.comKept for the team/, /2 automationsYou/]) expect(said()).toMatch(line)
  await click(/^Remove Kim$/)
  expect(sent).toEqual([['/api/team/kim/leave', { to: { kind: 'nobody' }, split: { named: { kind: 'member', id: FIRST_ID } }, mailbox: 'keep', messages: 'send' }]])
  expect(closed).toHaveBeenCalledTimes(1)
})
it('goes along with another person, and one line can go to somebody else', async () => {
  await show()
  await click(/^Give Kim's things to/)
  expect([...document.querySelectorAll('[role=option]')].map(o => o.textContent)).toEqual(['SRYou', 'LNLee Novak'])
  await click(/Lee Novak/)
  expect(said()).toMatch(/214 contactsLee.*Go out from Lee.*Kept for Lee/)
  await click(/^Meetings: Lee/); await click(/You$/)
  await click(/^Remove Kim$/)
  expect(sent[0][1]).toMatchObject({ to: { kind: 'member', id: 'lee' }, split: { appointments: { kind: 'member', id: FIRST_ID } } })
})
it('gives everything to one person, and back to nobody, except for what goes on by itself', async () => {
  await show()
  await click(/^Give Kim's things to/); await click(/^SRYou$/)
  expect(said()).toMatch(/214 contactsYou.*4 upcoming meetingsYou.*Go out from you.*555-0134You.*Kept for you.*2 automationsYou/)
  await click(/^Give Kim's things to/); await click(/^Nobody$/)
  expect(said()).toMatch(/214 contactsUnassigned.*4 upcoming meetingsUnassigned.*2 automationsYou/)
})
it('asks nothing when there is nothing to hand over', async () => {
  has = NOTHING; team[1] = { ...team[1], numbers: [], mailboxes: [] }
  await show()
  expect(said()).not.toMatch(/things to/)
  await click(/^Remove Kim$/)
  expect(sent).toHaveLength(1)
})
it('brings somebody back, with a new link only when they need one', async () => {
  const kim = team[1] as any
  answer = { back: 30, left: 0, link: false }
  await bringBack(kim, { onLink })
  expect([sent.map(s => s[0]), onLink.mock.calls.length]).toEqual([['/api/team/kim/back'], 0])
  answer = { back: 30, left: 2, link: true }
  await bringBack(kim, { onLink }); await wait()
  expect(sent.map(s => s[0])).toEqual(['/api/team/kim/back', '/api/team/kim/back', '/api/team/kim/link'])
  expect(onLink).toHaveBeenCalledWith(expect.objectContaining({ id: 'kim', status: 'invited' }), 'http://localhost/join#x')
})
