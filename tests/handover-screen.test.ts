// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { RESULTS } from '../shared/calls.ts'
import { FIRST_ID } from '../shared/team.ts'
import { PhoneProvider } from '../web/src/features/phone/phone-provider'
import { queryClient } from '../web/src/lib/queries'

/** Both windows of a call that is handed over: what they show, and which half of the call they keep. */
const CALL = `CA${'1'.repeat(32)}`, TALK = `CA${'2'.repeat(32)}`
class Line extends EventEmitter {
  state = 'pending'; parameters: Record<string, string>; customParameters: Map<string, string>
  constructor(params: Record<string, string> = {}, sid = 'CAleg') { super(); this.parameters = { From: '+14155550100', CallSid: sid }; this.customParameters = new Map(Object.entries(params)) }
  status() { return this.state }
  accept() { this.state = 'open'; this.emit('accept') }
  reject() { this.over('reject') } ignore() { this.state = 'closed'; ignored++ }
  disconnect() { if (this.state !== 'closed') { hungUp.push(this); this.over('disconnect') } }
  over(how: string) { this.state = 'closed'; this.emit(how) }
  mute() {} isMuted() { return false } sendDigits() {}
}
let record = false, ring: (line: Line) => void, ignored = 0, hungUp: Line[] = [], talk: Line | undefined, device: { connect: (o: { params: object }) => Promise<Line> }
vi.mock('../web/src/features/phone/use-line', () => ({ useLine: (_on: boolean, _quiet: boolean, onRing: (line: Line) => void) => { ring = onRing; return { online: true, open: { current: async () => device } } }, checkMicrophone: async () => {}, explain: () => 'It did not work' }))
vi.mock('../web/src/features/phone/ringtone', () => ({ useRingtone: () => ({ start: () => {}, stop: () => {} }) }))

const person = (id: string, name: string) => ({ id, name, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null })
const team = [person('sam', 'Sam Rivera'), person('kim', 'Kim Lee'), person('lee', 'Lee Novak')]
let free: string[], me: object, state: object | null, refuse: Record<string, [number, object]>, asked: { method: string; path: string; body: any }[], notes: string | null, root: Root, box: HTMLElement
const to = (path: string) => asked.filter(a => a.method === 'POST' && a.path === `/phone/${path}`).map(a => a.body)
function answer(method: string, path: string, body: any): [number, unknown] {
  if (refuse[path]) return refuse[path]
  if (path === '/me') return [200, me]
  if (path === '/connections') return [200, { phone: { connected: true, number: '+14155550100', numbers: record ? [{ number: '+14155550100', voice: true, sms: true, recorded: true }] : [] }, google: {} }]
  if (path === '/phone/results') return [200, RESULTS]
  if (path.startsWith('/phone/caller')) return [200, { contactId: 'c', name: 'Maya Chen', companyName: null, of: 'lee', first: false }]
  if (path === '/phone/handover/who') return [200, ['kim', 'lee'].map(id => ({ id, can: free.includes(id) ? 'here' : 'busy' }))]
  if (path.startsWith('/phone/handover?')) return [200, state]
  if (method === 'POST' && path === '/phone/handover') return [200, { state: 'x', ...(body.ask && { connect: { kind: 'ask', ring: 'kim222' } }) }]
  if (method === 'POST' && path === '/phone/calls') return [200, { id: 'k', contactId: 'c', notes }]
  return [200, {}]
}
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} unobserve() {} } }) })
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  me = { id: 'sam', role: 'member', alone: false, team, rights: { calls: true }, number: null }; state = null; free = ['kim']; refuse = {}; asked = []; ignored = 0; hungUp = []; talk = undefined; notes = null; record = false
  device = { connect: async ({ params }) => { asked.push({ method: 'CONNECT', path: '', body: params }); return talk = new Line({}, TALK) } }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => { const path = url.replace('/api', ''), method = init.method ?? 'GET', body = init.body ? JSON.parse(String(init.body)) : undefined; asked.push({ method, path, body }); const [status, json] = answer(method, path, body); return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } }) })
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box)
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(PhoneProvider, null, null)))) }); await pass(50)
})
afterEach(async () => { await act(async () => root.unmount()); box.remove(); queryClient.clear(); vi.useRealTimers(); vi.unstubAllGlobals() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = (name: string | RegExp) => [...box.querySelectorAll<HTMLButtonElement>('button')].find(b => { const said = b.textContent!.trim(); return typeof name === 'string' ? said === name : name.test(said) })
const click = async (name: string | RegExp) => { const b = button(name); expect(b, `${name} in ${box.textContent}`).toBeTruthy(); await act(async () => { b!.click() }); await pass(50) }
const title = () => box.querySelector('header [role=status]')?.textContent
const comes = async (params: Record<string, string> = {}) => { const line = new Line({ callSid: CALL, line: '+14155550100', from: '+14155550120', ...params }); await act(async () => { ring(line) }); await pass(50); return line }
const news = async (next: object | null) => { state = next; await act(async () => { await queryClient.invalidateQueries({ queryKey: ['handover'] }) }); await pass(50) }
/** Maya is on the line. */
async function talking() { const line = await comes(); await click('Answer'); return line }
const type = async (label: string, text: string) => { const el = box.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!; await act(async () => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })) }); await pass(20) }

it('offers who can answer right now, and nobody else', async () => {
  await talking(); expect(button('Ask first')).toBeUndefined()
  await click('Hand over')
  expect([button(/^KL?.*Kim Lee/)?.disabled, button(/Lee Novak/)?.disabled, button(/Lee Novak/)?.textContent]).toEqual([false, true, expect.stringMatching(/On a call/)])
  // Only Kim is there, so it can only be her. With a second one it has to be said.
  expect([button('Ask Kim first')!.disabled, button('Hand over now')!.disabled]).toEqual([false, false])
  free = ['kim', 'lee']; await pass(5_100)
  expect([button('Ask first')!.disabled, button('Hand over now')!.disabled]).toEqual([true, true])
})
it('gives the call away, says how it stands, and lets Twilio end this half', async () => {
  const line = await talking()
  await type('Notes', 'Wants the big plan'); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'ringing', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; await click('Hand over now')
  // What was written goes first, because afterwards the call may be out of sight.
  const order = asked.filter(a => a.method === 'PATCH' || a.path === '/phone/handover'); expect(order.map(a => a.method)).toEqual(['PATCH', 'POST'])
  expect([order[0].body, order[1].body]).toEqual([{ notes: 'Wants the big plan', onContact: true }, { sid: CALL, to: { memberId: 'kim' }, ask: false }])
  expect([title(), hungUp.length]).toEqual(['Handed over', 0])
  await act(async () => line.over('disconnect')); expect(box.textContent).toMatch(/It rings for Kim/)
  // Kim says how it went, not Sam.
  expect([button('Answered') ?? button(/^Spoke|^Talked/), box.querySelector('[data-call-notes]')]).toEqual([undefined, null])
  await news({ ...state, state: 'taken', by: 'kim' }); expect(box.textContent).toMatch(/Kim has Maya on the line/)
  await pass(1_000); expect(asked.filter(a => a.method === 'PATCH')).toHaveLength(1)
})
it('rings here again when nobody took it, with everything that was there', async () => {
  const line = await talking(); await type('Notes', 'Wants the big plan'); await click('Hand over'); await click(/Kim Lee/); await click('Hand over now'); line.over('disconnect')
  const again = await comes({ kind: 'back' })
  expect([title(), box.textContent]).toEqual(['Your call is back', expect.stringMatching(/Maya Chen/)])
  await click('Answer')
  expect([again.state, title(), box.querySelector<HTMLTextAreaElement>('[data-call-notes]')!.value]).toEqual(['open', 'On a call', 'Wants the big plan'])
  expect(to('calls').at(-1)).toMatchObject({ sid: CALL, answered: true })
})
it('shows what Kim wrote down when she hands the call back, and not only what Sam had written', async () => {
  const line = await talking(); await type('Notes', 'Wants the big plan'); await click('Hand over'); await click(/Kim Lee/); await click('Hand over now'); line.over('disconnect')
  notes = 'Wants the big plan, from Monday on'; await comes({ kind: 'give' }); await click('Answer')
  expect(box.querySelector<HTMLTextAreaElement>('[data-call-notes]')!.value).toBe('Wants the big plan, from Monday on')
})
it('asks first: the browser talks with Kim, then she gets the customer', async () => {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; await click('Ask Kim first')
  // Not before the first half is over, because a browser has one call at a time.
  expect(asked.some(a => a.method === 'CONNECT')).toBe(false)
  await act(async () => line.over('disconnect')); await pass(20)
  expect([asked.find(a => a.method === 'CONNECT')!.body, title(), button('Give to Kim')!.disabled]).toEqual([{ kind: 'ask', ring: 'kim222' }, 'Calling Kim', true])
  await act(async () => { talk!.emit('ringing') }); await pass(20); expect(to('handover/talk')).toEqual([{ sid: CALL, talk: TALK }])
  await act(async () => talk!.accept()); expect([title(), box.textContent]).toEqual(['Talking to Kim', expect.stringMatching(/Maya hears music/)])
  await click('Give to Kim')
  expect([to('handover/now'), title(), to('handover/back')]).toEqual([[{ sid: CALL }], 'Handed over', []])
  await act(async () => talk!.over('disconnect')); await pass(50)
  expect([title(), to('handover/back'), hungUp.length]).toEqual(['Handed over', [], 0])
})
/** Sam asks Kim, and she picks up unless `ringing`. */
async function asking({ ringing = false } = {}) {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; await click('Ask Kim first'); await act(async () => line.over('disconnect')); await pass(20)
  await act(async () => { talk!.emit('ringing') }); if (!ringing) await act(async () => talk!.accept())
  await pass(20)
}
it('says that the customer hung up while they waited, and offers nobody any more', async () => {
  await asking(); expect(box.textContent).toMatch(/Maya hears music/)
  await news(null)
  expect([box.textContent, button('Give to Kim'), button('Back to Maya')]).toEqual([expect.stringMatching(/Maya hung up while waiting/), undefined, undefined])
  expect(box.textContent).not.toMatch(/hears music/)
  // The two can still talk. After that Sam says how it went with Maya.
  expect([title(), talk!.state]).toEqual(['Talking to Kim', 'open'])
  await click('Hang up'); expect([title(), to('handover/back'), box.querySelector('[data-call-notes]')]).toEqual(['Call ended', [], expect.anything()])
})
it('says which call the talk is until the CRM has heard it, and gives the customer away only then', async () => {
  refuse = { '/phone/handover/talk': [502, { error: 'Twilio did not answer. Try again in a minute.', code: 'twilio' }] }
  await asking(); await click('Give to Kim')
  expect(to('handover/now')).toEqual([])
  refuse = {}; await pass(2_000)
  const order = asked.map(a => a.path).filter(p => /handover\/(talk|now)/.test(p)); expect(order.slice(-2)).toEqual(['/phone/handover/talk', '/phone/handover/now'])
  expect(title()).toBe('Handed over')
  const said = to('handover/talk').length; await pass(10_000); expect(to('handover/talk')).toHaveLength(said)
})
it('goes back to who has the call when it cannot be taken back any more', async () => {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'ringing', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; await click('Hand over now'); await act(async () => line.over('disconnect')); await pass(50)
  refuse = { '/phone/handover/back': [409, { error: 'Kim Lee has this call', code: 'taken' }] }; state = { ...state, state: 'taken', by: 'kim' }
  await click('Take back'); await news(state)
  expect([title(), box.textContent, button('Done')]).toEqual(['Handed over', expect.stringMatching(/Kim has Maya on the line/), expect.anything()])
  // Sam is free again.
  await comes({ callSid: `CA${'9'.repeat(32)}` }); expect([ignored, title()]).toEqual([0, 'Incoming call'])
})
it('does not wait for a customer whom Kim has after all', async () => {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'ringing', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; await click('Hand over now'); await act(async () => line.over('disconnect')); await pass(50)
  await click('Take back'); expect(title()).toBe('Getting them back')
  await news({ ...state, state: 'taken', by: 'kim' }); expect([title(), box.textContent]).toEqual(['Handed over', expect.stringMatching(/Kim has Maya on the line/)])
})
it('does not offer to take it back from a phone that was picked up', async () => {
  const line = await talking(); await click('Hand over'); await type('Name or number', '(212) 555-0188'); state = { sid: CALL, state: 'ringing', by: 'sam', from: 'sam', to: { phone: '+12125550188' } }; await click('Hand over now'); await act(async () => line.over('disconnect')); await pass(50)
  expect(button('Take back')).toBeTruthy()
  await news({ ...state, picked: true })
  expect([button('Take back'), box.textContent]).toEqual([undefined, expect.stringMatching(/picked up. If they do not take the call, Maya comes back to you/)])
})
it('says that a call is recorded also after it was handed over', async () => {
  record = true; me = { ...me, id: 'kim', team: [team[1], team[0], team[2]] }; await act(async () => { await queryClient.invalidateQueries() }); await pass(50)
  state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: { memberId: 'kim' } }
  // The talk before it is not.
  await comes({ kind: 'ask' }); await click('Answer'); await pass(50); expect(box.textContent).not.toMatch(/Recording/)
  await news({ ...state, state: 'taken', by: 'kim' }); expect(box.textContent).toMatch(/Recording/)
  await click('Hang up'); await click('Done')
  await comes({ kind: 'give' }); await click('Answer'); await pass(50); expect(box.textContent).toMatch(/Recording/)
})
it('has the customer back at once when Kim says no, without a click', async () => {
  state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: {} }
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); await click('Ask Kim first'); await act(async () => line.over('disconnect')); await pass(20)
  await act(async () => talk!.over('disconnect')); await pass(20)
  expect([to('handover/back'), title()]).toEqual([[{ sid: CALL }], 'Getting them back'])
  const again = await comes({ kind: 'back' })
  expect([again.state, title(), ignored]).toEqual(['open', 'On a call', 0])
  await act(async () => again.over('disconnect')); expect(title()).toBe('Call ended')
})
it('has them back also when they waited too long while the two still talk', async () => {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); await click('Ask Kim first'); await act(async () => line.over('disconnect')); await pass(20); await act(async () => talk!.accept())
  const again = await comes({ kind: 'back' })
  expect([again.state, talk!.state, title(), to('handover/back')]).toEqual(['open', 'closed', 'On a call', []])
  // Anybody else who calls meanwhile is turned away as always.
  await comes({ callSid: `CA${'9'.repeat(32)}` }); expect(ignored).toBe(1)
})
it('stays on the line when it could not be handed over', async () => {
  refuse = { '/phone/handover': [409, { error: 'Kim cannot take calls', code: 'x' }] }
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); await click('Hand over now')
  expect([title(), line.state]).toEqual(['On a call', 'open'])
  await act(async () => line.over('disconnect')); expect(title()).toBe('Call ended')
})
it('does not wait for somebody who hung up meanwhile', async () => {
  const line = await talking(); await click('Hand over'); await click(/Kim Lee/); state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: {} }; await click('Ask Kim first'); await act(async () => line.over('disconnect')); await pass(20)
  await act(async () => talk!.over('disconnect')); await pass(20)
  await news(null); expect(title()).toBe('Call ended')
})
it('shows Kim who asks, and that the customer is hers now', async () => {
  me = { ...me, id: 'kim', team: [team[1], team[0], team[2]] }; await act(async () => { await queryClient.invalidateQueries() }); await pass(50)
  state = { sid: CALL, state: 'asking', by: 'sam', from: 'sam', to: { memberId: 'kim' } }; notes = 'Wants the big plan'
  const line = await comes({ kind: 'ask' })
  // It rings at once, although she is Lee's contact.
  expect([title(), box.textContent]).toEqual(['Sam wants to hand you a call', expect.not.stringMatching(/is asked first/)])
  await click('Answer')
  expect([title(), button('Hand over'), to('calls')]).toEqual(['Talking to Sam', undefined, []])
  await news({ ...state, state: 'taken', by: 'kim' })
  expect([title(), to('calls'), box.querySelector<HTMLTextAreaElement>('[data-call-notes]')!.value]).toEqual(['On a call', [expect.objectContaining({ sid: CALL, answered: true })], 'Wants the big plan'])
  await act(async () => line.over('disconnect')); expect([title(), button('Done')]).toEqual(['Call ended', expect.anything()])
})
it('leaves nothing on Kim\'s screen when Sam keeps the call', async () => {
  me = { ...me, id: 'kim', team: [team[1], team[0], team[2]] }; await act(async () => { await queryClient.invalidateQueries() }); await pass(50)
  const line = await comes({ kind: 'ask' }); await click('Answer'); await act(async () => line.over('disconnect'))
  expect(box.querySelector('[aria-label=Phone]')).toBeNull()
})
it('lets somebody who works alone hand over to a number', async () => {
  me = { id: FIRST_ID, role: 'owner', alone: true, team: [], rights: { calls: true } }; await act(async () => { await queryClient.invalidateQueries() }); await pass(50)
  await talking(); await click('Hand over'); await type('Name or number', '(212) 555-0188')
  expect(box.textContent).toMatch(/press 1/); await click('Hand over now')
  expect(to('handover')).toEqual([{ sid: CALL, to: { phone: '(212) 555-0188' }, ask: false }])
  // Nobody else here says how it went.
  expect(box.querySelector('[data-call-notes]')).toBeTruthy()
})
it('says on the computer who is calling while nobody looks at the CRM', async () => {
  const shown: string[] = []
  vi.stubGlobal('Notification', class { static permission = 'granted'; constructor(title: string) { shown.push(title) } close() {} }); const looks = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await comes(); await pass(10_000)
  expect(shown).toEqual(['Maya Chen is calling']); looks.mockRestore()
})
