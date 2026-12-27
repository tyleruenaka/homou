// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { FIRST_ID } from '../shared/team.ts'
import { PhoneProvider } from '../web/src/features/phone/phone-provider'
import { apart, howOf, withPhone } from '../web/src/features/settings/who-rings'
import { queryClient } from '../web/src/lib/queries'

/** What a teammate sees and hears when somebody calls. */
class Line extends EventEmitter { parameters = { From: '+14155550120' }; customParameters = new Map([['callSid', `CA${'1'.repeat(32)}`], ['line', '+14155550100']]); accept() { this.emit('accept') } reject() { this.emit('reject') } ignore() {} }
let ring: (line: Line) => void, silent: boolean, enabled: boolean
const sound = { start: vi.fn(), stop: vi.fn() }
vi.mock('../web/src/features/phone/use-line', () => ({ useLine: (on: boolean, quiet: boolean, onRing: (line: Line) => void) => { enabled = on; silent = quiet; ring = onRing; return { online: true, open: { current: null } } }, checkMicrophone: async () => {}, explain: () => '' }))
vi.mock('../web/src/features/phone/ringtone', () => ({ useRingtone: () => sound }))

const person = (id: string, name: string) => ({ id, name, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null })
const team = [person('lee', 'Lee Novak'), person('kim', 'Kim Lee'), person(FIRST_ID, 'Ana Costa')]
let caller: object | null, me: object, root: Root, box: HTMLElement
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} } }) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  sound.start.mockClear(); sound.stop.mockClear()
  me = { id: 'lee', role: 'member', alone: false, team, rights: { calls: true }, number: null }
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url === '/api/me' ? me : url === '/api/connections' ? { phone: { connected: true, number: '+14155550100', numbers: [] }, google: {} } : url.startsWith('/api/phone/caller') ? caller : url === '/api/phone/calls' ? { id: 'k', contactId: null } : []), { headers: { 'content-type': 'application/json' } }))
  box = document.body.appendChild(document.createElement('div'))
})
afterEach(async () => { await act(async () => root.unmount()); box.remove(); queryClient.clear(); vi.useRealTimers(); vi.unstubAllGlobals() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
async function rings() {
  root = createRoot(box)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(PhoneProvider, null, null)))) }); await pass(50)
  const line = new Line()
  await act(async () => { ring(line) }); await pass(100)
  return line
}

it('gives the contact\'s own teammate eight seconds first, and says so meanwhile', async () => {
  caller = { contactId: 'c', name: 'Maya Chen', companyName: null, of: 'kim', first: false }
  await rings()
  expect([silent, enabled, box.textContent]).toEqual([true, true, expect.stringMatching(/Maya Chen.*Kim is asked first/)])
  expect(sound.start).not.toHaveBeenCalled()
  await pass(8_000)
  expect(sound.start).toHaveBeenCalledTimes(1)
  expect(box.textContent).toMatch(/Kim's contact/)
})
it('stays silent when Kim picked up in time', async () => {
  caller = { contactId: 'c', name: 'Maya Chen', companyName: null, of: 'kim', first: false }
  const line = await rings()
  await act(async () => { line.emit('cancel') }); await pass(9_000)
  expect([sound.start.mock.calls.length, box.querySelector('[aria-label=Phone]')]).toEqual([0, null])
})
it('rings at once for everybody else, and names nobody Lee does not see', async () => {
  caller = { contactId: null, name: null, companyName: null, of: 'kim', first: true }
  const line = await rings()
  expect(sound.start).toHaveBeenCalledTimes(1)
  expect(box.textContent).toMatch(/A contact of Kim's/)
  await act(async () => { line.accept() }); await pass(50)
  expect(sound.stop).toHaveBeenCalled()
  expect(box.querySelector('a[href^="/contacts/"]')).toBeNull()
})
it('leaves the ringing to the line itself for somebody who works alone, and takes no calls without the right', async () => {
  caller = null; me = { id: FIRST_ID, role: 'owner', alone: true, team: [], rights: { calls: true } }
  await rings()
  expect([silent, enabled, sound.start.mock.calls.length]).toEqual([false, true, 0])
  await act(async () => root.unmount()); queryClient.clear()
  me = { id: 'lee', role: 'member', alone: false, team, rights: { calls: false } }
  await rings()
  expect(enabled).toBe(false)
})
it('calls a plan by the name it was chosen under', () => {
  const of = (ring: (string[] | 'everyone')[] | null, memberId: string | null = null, toVoicemail = false) => howOf({ ring, memberId, toVoicemail }, memberId ?? FIRST_ID)
  expect([of(null), of(['everyone']), of([['kim', 'lee']]), of([['kim'], ['lee']]), of([['kim'], 'everyone'], 'kim'), of([['kim'], ['lee'], ['jo']], 'kim'), of([['kim']], null, true)]).toEqual(['one', 'together', 'together', 'turns', 'then', 'turns', 'voicemail'])
  expect([of([[FIRST_ID], ['+14155550144']]), of([[FIRST_ID, '+14155550144']]), of(['everyone', ['+14155550144']]), of([['kim'], 'everyone', ['+14155550144']], 'kim'), of([['+14155550144']])]).toEqual(['one', 'one', 'together', 'then', 'phone'])
})
it('takes the other phone out of a plan and puts it back in the same place', () => {
  const PHONE = '+14155550144', plans = [[['kim'], [PHONE]], [['kim', PHONE], ['lee']], ['everyone', [PHONE]], [[PHONE]]] as (string[] | 'everyone')[][]
  expect(plans.map(p => apart(p).when)).toEqual(['after', 'with', 'after', 'only'])
  for (const p of plans) { const { people, phone, when } = apart(p); expect(withPhone(people ?? [['kim']], phone!, when)).toEqual(p) }
  expect(withPhone(['everyone'], PHONE, 'with')).toEqual(['everyone', [PHONE]])
  expect(withPhone([['a'], ['b'], ['c'], ['d'], ['e']], PHONE, 'after')).toHaveLength(5)
})
