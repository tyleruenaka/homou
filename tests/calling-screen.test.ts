// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { RESULTS, type BlueboxCall, type CallRow } from '../shared/calls.ts'
import type { TaskView } from '../shared/types.ts'
import { CallThrough } from '../web/src/features/phone/call-through'
import { PhoneProvider } from '../web/src/features/phone/phone-provider'
import { begin } from '../web/src/features/phone/session'
import { queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/contacts/contact-panel', () => ({ ContactPanel: () => null }))
vi.mock('../web/src/features/phone/use-line', () => ({ useLine: () => ({ online: true, open: { current: null } }), checkMicrophone: async () => { throw new Error('No microphone') }, explain: () => 'It did not work' }))

const SEC = 1000, HOUR = 3_600_000
/** The server, as far as this screen knows it. */
let rows: CallRow[], line: { connected: boolean; practice: boolean }, asked: { method: string; path: string; body: any }[], refuse: Record<string, string>, bluebox: BlueboxCall | null = null, n = 0
const person = (name: string, more: Partial<CallRow> = {}): CallRow => ({ taskId: `t_${name}`, contactId: `c_${name}`, name: `${name} Test`, phone: `+1415555${1000 + ++n}`, opensAt: 0, zone: 'America/Los_Angeles', agreed: true, practice: true, ...more })
const to = (method: string, path: string) => asked.filter(a => a.method === method && a.path.startsWith(path)), dialed = () => to('POST', '/phone/dial').filter(a => !refuse[a.body.taskId]).map(a => a.body.taskId)
function answer(method: string, path: string, body: any): [number, unknown] {
  if (path.startsWith('/phone/list')) return [200, rows]
  if (path === '/phone/results') return [200, RESULTS]
  if (path === '/me') return [200, { id: 'owner', alone: true, team: [], rights: { calls: true } }]
  if (path === '/connections') return [200, { phone: { connected: line.connected, bluebox: !!bluebox }, google: {} }]
  if (path === '/phone/bluebox/calls/call-1234-1') return [200, method === 'DELETE' ? { ok: true } : bluebox]
  if (path === '/phone/dial') return refuse[body.taskId] ? [409, { error: 'Left out', code: refuse[body.taskId] }] : [200, { phone: body.phone, contactId: body.contactId, name: null, from: null, ...line, ...(bluebox && { connected: true, provider: 'bluebox', approve: { sid: 'call-1234-1', url: 'http://127.0.0.1:4290/console', note: null, unlisted: line.practice, live: bluebox.state === 'live' } }) }]
  if (path.startsWith('/phone/calls?since')) return [200, dialed().map(id => ({ id: `k_${id}`, contactId: id, outcome: 'answered' }))]
  if (method === 'POST' && path === '/phone/calls') return [200, { id: `k_${body.contactId}`, contactId: body.contactId }]
  if (method === 'PATCH') { rows = rows.filter(r => r.taskId !== body.taskId); return [200, { id: path.split('/').at(-1), contactId: 'c', tasks: [{ id: body.taskId, title: 'Call', dueAt: Date.now(), completedAt: Date.now() }], before: { outcome: null } }] }
  return [200, []]
}
let box: HTMLElement, root: Root
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const key = (key: string, repeat = false) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })); await vi.advanceTimersByTimeAsync(50) })
const who = () => box.querySelector('h2')?.textContent, timer = () => box.querySelector('[role=timer]')?.textContent, button = (name: string) => [...box.querySelectorAll('button')].find(b => b.textContent!.startsWith(name))
const fresh = () => act(async () => { await queryClient.invalidateQueries(); await vi.advanceTimersByTimeAsync(50) })
async function open(some: CallRow[]) {
  rows = some; begin()
  const tasks = some.map(r => ({ id: r.taskId, title: `Call ${r.name}`, type: 'call' }) as TaskView)
  root = createRoot(box)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(PhoneProvider, null, createElement(CallThrough, { tasks, stamp: 1, onExit: () => {} }))))) })
  for (let i = 0; i < 20 && !who(); i++) await pass(20)
}
/** From dialing to "How did it go?". */
const talk = async () => { await key('Enter'); await pass(3 * SEC); await key('h') }

beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} } }) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  rows = []; line = { connected: false, practice: true }; asked = []; refuse = {}; bluebox = null
  sessionStorage.clear(); queryClient.clear(); box = document.body.appendChild(document.createElement('div'))
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => { const path = url.replace('/api', ''), body = init.body ? JSON.parse(String(init.body)) : undefined; asked.push({ method: init.method ?? 'GET', path, body }); const [status, json] = answer(init.method ?? 'GET', path, body); return new Response(JSON.stringify(json), { status }) })
})
afterEach(() => { act(() => root.unmount()); box.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('calls one after another by itself, and each of them once', async () => {
  await open([person('Ann'), person('Ben')])
  await pass(9 * SEC); expect(dialed()).toEqual(['t_Ann'])
  await pass(3 * SEC); await key('h'); await key('1'); await pass(9 * SEC)
  expect([dialed(), who()]).toEqual([['t_Ann', 't_Ben'], 'Ben Test'])
})
it('takes a key that is held down as one press, and hanging up twice as once', async () => {
  await open([person('Ann'), person('Ben'), person('Cat')])
  await key('s'); for (let i = 0; i < 20; i++) await key('s', true)
  expect(who()).toBe('Ben Test')
  await talk(); await key('h'); await pass(SEC)
  expect([to('POST', '/phone/calls').length, !!button('2No answer')]).toEqual([1, true])
})
it('stays paused once you paused it, also after a call by hand', async () => {
  await open([person('Ann'), person('Ben')])
  await key('p'); await talk(); await key('1'); await pass(20 * SEC)
  expect([dialed(), who(), timer()]).toEqual([['t_Ann'], 'Ben Test', 'Paused'])
  await key('p'); await pass(9 * SEC); expect(dialed()).toEqual(['t_Ann', 't_Ben'])
})
it('goes through the ones you skipped by itself, also when you had paused before', async () => {
  await open([person('Ann'), person('Ben')])
  await key('p'); await key('s'); await key('s'); await act(async () => { button('Call the 2 you skipped')!.click(); await vi.advanceTimersByTimeAsync(50) })
  await pass(12 * SEC); await key('h'); await key('1'); await pass(9 * SEC); expect(dialed()).toEqual(['t_Ann', 't_Ben'])
})
it('asks about a call of yesterday before anybody is dialed', async () => {
  await open([person('Ann', { call: { id: 'k1', startedAt: new Date().setHours(17, 0) - 24 * HOUR, direction: 'out', going: false } })])
  await pass(20 * SEC); expect(box.textContent).toContain('You called Ann yesterday at 5:00 PM. How did it go?')
  await key('2'); expect([dialed(), to('PATCH', '/phone/calls/k1')[0].body]).toEqual([[], { outcome: 'no_answer', taskId: 't_Ann' }])
})
it('dials nobody by itself whose time comes after the list has ended', async () => {
  await open([person('Ann'), person('Ben', { opensAt: Date.now() + HOUR })])
  await talk(); await key('1'); expect(box.textContent).toContain('That was everyone for now')
  await pass(HOUR + 60 * SEC)
  expect([who(), timer(), dialed()]).toEqual(['Ben Test', 'Paused', ['t_Ann']])
})
it('dials nobody after the computer slept in the middle of the seconds', async () => {
  await open([person('Ann')]); await pass(3 * SEC)
  vi.setSystemTime(Date.now() + 9 * HOUR); await pass(20 * SEC)
  expect([timer(), dialed()]).toEqual(['Paused', []])
})
it('goes on with the next one when somebody said no a moment ago', async () => {
  await open([person('Ann'), person('Ben')]); refuse.t_Ann = 'left_out'; rows = [{ ...rows[0], out: 'Asked not to be called' }, rows[1]]
  await pass(9 * SEC); expect(who()).toBe('Ben Test')
  await pass(9 * SEC); expect(dialed()).toEqual(['t_Ben'])
})
it('keeps the right person on the screen when their task is ticked off during the call', async () => {
  await open([person('Ann'), person('Ben')])
  await key('Enter'); await pass(3 * SEC); rows = rows.slice(1); await fresh()
  expect(who()).toBe('Ann Test')
  await key('h'); await key('1'); expect(to('PATCH', '/phone/calls').at(-1)!.body).toMatchObject({ outcome: 'answered', taskId: 't_Ann' })
  expect(who()).toBe('Ben Test')
})
it('has a way on without a microphone, and gives the line free', async () => {
  line = { connected: true, practice: false }
  await open([person('Ann', { practice: false }), person('Ben', { practice: false })]); await key('Enter'); await pass(SEC)
  expect(box.textContent).toContain('No microphone'); expect([button('End')!.disabled, to('POST', '/phone/line').at(-1)!.body.on]).toEqual([false, false])
  await key('s'); await pass(20 * SEC); expect([who(), timer(), dialed()]).toEqual(['Ben Test', 'Paused', ['t_Ann']])
})
it('does not call by itself without a number of its own', async () => {
  line = { connected: false, practice: false }
  await open([person('Ann', { practice: false })]); await pass(30 * SEC)
  expect([dialed(), timer()]).toEqual([[], expect.stringMatching(/from your own phone/)])
})
it('starts the call directly in Bluebox without a terminal command, and goes on to the next one only after that call', async () => {
  const call = { id: 'k_Ann', contactId: 'c_Ann', status: 'in_progress' as const, startedAt: Date.now(), durationSec: 0 }
  line = { connected: false, practice: false }; bluebox = { state: 'waiting', since: null, note: null, call: null }
  await open([person('Ann', { practice: false }), person('Ben', { practice: false })])
  await key('Enter'); await pass(60 * SEC)
  expect([dialed(), box.textContent]).toEqual([['t_Ann'], expect.stringContaining('Starting the call in Bluebox.')])
  expect(box.querySelector('a[href="http://127.0.0.1:4290/console"]')?.textContent).toBe('Open Bluebox')
  expect(box.querySelector('code')).toBeNull()
  bluebox = { state: 'live', since: Date.now(), note: null, call }; await fresh()
  expect(box.textContent).toContain('The call goes on in Bluebox. Hang up there.')
  bluebox = { state: 'over', since: null, note: null, call: { ...call, status: 'completed', durationSec: 65 } }; await fresh()
  expect(box.textContent).toContain('Talked for 1:05')
  await key('1'); await pass(9 * SEC)
  expect(to('PATCH', '/phone/calls/k_Ann').at(-1)!.body).toMatchObject({ outcome: 'answered', taskId: 't_Ann' })
  expect(dialed()).toEqual(['t_Ann', 't_Ben'])
})
it('asks nothing after practice with somebody real, keeps no notes of it, and goes on with a click', async () => {
  bluebox = { state: 'waiting', since: null, note: null, call: null }
  await open([person('Ann'), person('Ben')])
  await key('Enter')
  expect([box.textContent, box.querySelector('code')]).toEqual([expect.stringContaining('Nobody is really called, and nothing is kept of it here.'), null])
  bluebox = { state: 'live', since: Date.now(), note: null, call: null }; await fresh(); await key('s')
  expect([who(), box.querySelector('[data-call-notes]')]).toEqual(['Ann Test', null])
  bluebox = { state: 'gone', since: null, note: null, call: null }; await fresh()
  expect(box.textContent).toContain('nothing is kept of it here')
  await key('1'); expect([who(), !!button('1Answered')]).toEqual(['Ann Test', false])
  await key('s'); await pass(20 * SEC)
  expect([who(), timer(), dialed()]).toEqual(['Ben Test', 'Paused', ['t_Ann']])
  expect([to('POST', '/phone/calls'), to('PATCH', '/phone/calls')]).toEqual([[], []])
})
it('takes a call back that has not started yet, and hangs up none that goes on in Bluebox', async () => {
  line = { connected: false, practice: false }; bluebox = { state: 'waiting', since: null, note: null, call: null }
  await open([person('Ann', { practice: false })])
  await key('Enter'); await key('h')
  expect([to('DELETE', '/phone/bluebox/calls/').length, who(), !!button('Call Ann')]).toEqual([1, 'Ann Test', true])
  await key('Enter')
  bluebox = { state: 'live', since: Date.now(), note: null, call: null }; await fresh(); await key('h')
  expect([to('DELETE', '/phone/bluebox/calls/').length, box.textContent]).toEqual([1, expect.stringContaining('Hang up there.')])
})
it('shows any problem in Bluebox while waiting, and clears it when resolved', async () => {
  line = { connected: false, practice: false }; bluebox = { state: 'waiting', since: null, note: null, call: null }
  await open([person('Ann', { practice: false })])
  await key('Enter')
  expect(box.querySelector('code')).toBeNull()
  bluebox = { ...bluebox, note: 'Bluebox has stopped every call.' }; await fresh()
  expect(box.textContent).toContain('Bluebox has stopped every call.')
  bluebox = { ...bluebox, note: null }; await fresh()
  expect(box.textContent).not.toContain('Bluebox has stopped every call.')
})
it('tries a call again the way it went before', async () => {
  const call = { id: 'k_Ann', contactId: 'c_Ann', status: 'failed' as const, startedAt: Date.now(), durationSec: 0 }
  bluebox = { state: 'over', since: null, note: null, call }
  await open([person('Ann')])
  await key('Enter'); await pass(SEC)
  expect(box.textContent).toContain('Bluebox could not put the call through')
  await act(async () => { button('Try again')!.click(); await vi.advanceTimersByTimeAsync(50) })
  expect(to('POST', '/phone/dial').map(a => a.body.provider)).toEqual(['bluebox', 'bluebox'])
})
it('stops the list when calls go another way from now on, also in the middle of one, and goes on after a click', async () => {
  const call = { id: 'k_Ann', contactId: 'c_Ann', status: 'completed' as const, startedAt: Date.now(), durationSec: 5 }
  line = { connected: true, practice: false }; bluebox = { state: 'waiting', since: null, note: null, call: null }
  await open([person('Ann', { practice: false }), person('Ben', { practice: false }), person('Cat', { practice: false })])
  await pass(9 * SEC); expect(dialed()).toEqual(['t_Ann'])
  bluebox = { state: 'over', since: null, note: null, call }; await fresh()
  bluebox = null; await fresh(); await key('1'); await pass(60 * SEC)
  expect([dialed(), who(), timer()]).toEqual([['t_Ann'], 'Ben Test', 'Paused'])
  await key('p'); await pass(9 * SEC)
  expect(to('POST', '/phone/dial').map(a => [a.body.taskId, a.body.provider])).toEqual([['t_Ann', 'bluebox'], ['t_Ben', undefined]])
})
