// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { FIRST_ID } from '../shared/team.ts'
import { Dialer } from '../web/src/features/phone/dialer'
import { PhoneProvider, usePhone } from '../web/src/features/phone/phone-provider'
import { queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/phone/use-line', () => ({ useLine: () => ({ online: true, open: { current: null } }), checkMicrophone: async () => {}, explain: () => '' }))
vi.mock('../web/src/features/phone/ringtone', () => ({ useRingtone: () => ({ start() {}, stop() {} }) }))

/** The call log of the dialer: playing a recording, reading it, and how it goes on when something is missing. The server and the sound are stand-ins. */
const LINE = '+14155550100', NOW = Date.now()
const person = (id: string, name: string) => ({ id, name, color: '#000000', photoId: null, status: 'active', away: false, awayUntil: null })
const call = (more: object = {}) => ({ id: 'c1', contactId: 'maya', name: 'Maya Chen', phone: '+14155550120', direction: 'in', status: 'completed', startedAt: NOW - 3_600_000, durationSec: 60, outcome: null, notes: null, line: LINE, ...more })
let root: Root, me: object, log: any[], open: any, asked: string[]
/** What becomes of each time somebody presses play. */
let plays: ('ok' | 'fails')[], sounds: Sound[]
class Sound extends EventTarget {
  src: string; currentTime = 0; duration = NaN; playbackRate = 1
  constructor(src: string) { super(); this.src = src; sounds.push(this) }
  async play() { this.dispatchEvent(new Event('play')); if (plays.shift() === 'fails') { this.dispatchEvent(new Event('error')); throw new DOMException('no source', 'NotSupportedError') } }
  // A browser says so a moment later.
  pause() { setTimeout(() => this.dispatchEvent(new Event('pause'))) }
}
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, Audio: Sound })
  Object.assign(Element.prototype, { scrollIntoView() {} })
})
beforeEach(() => {
  me = { id: FIRST_ID, role: 'owner', alone: true, team: [], rights: { calls: true }, number: null }; log = [call()]; open = {}; asked = []; plays = []; sounds = []
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace('/api', ''); asked.push(path)
    if (path === '/me') return Response.json(me)
    if (path === '/connections') return Response.json({ phone: { connected: true, number: LINE, numbers: [{ number: LINE, label: null, sms: true, voice: true, problem: null, recorded: true }] }, google: {} })
    if (path.startsWith('/phone/calls/')) return Response.json(open)
    if (path.startsWith('/phone/calls')) { const q = new URLSearchParams(path.split('?')[1]), from = q.get('before') ? log.findIndex(c => c.id === q.get('before')) + 1 : 0, limit = Number(q.get('limit') ?? 30); return Response.json(log.slice(from, from + (limit > 1_000 ? 30 : limit))) }
    return Response.json(path === '/prefs' ? {} : /^\/contacts/.test(path) ? { rows: [], total: 0 } : [])
  })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); vi.unstubAllGlobals() })
const wait = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
async function show(what = createElement(Dialer, { online: true, refused: null, onType() {}, onLeave() {} }) as ReactElement) {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, what))))
  await wait()
}
const button = (name: string) => [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
const click = async (name: string) => { expect(button(name), `${name} in ${document.body.textContent}`).toBeTruthy(); await act(async () => button(name)!.click()); await wait() }

it('says who of the team spoke, also on a call from before there was one', async () => {
  me = { ...me, id: 'jo', role: 'admin', alone: false, team: [person('jo', 'Jo Park'), person(FIRST_ID, 'Robin Hale'), person('kim', 'Kim Lee')] }
  const transcript = '[0:01] Them: Is this Robin?\n[0:03] Us: It is, this is Robin.'
  log = [call({ recordingFileId: 'f1', written: true })]
  open = { id: 'c1', transcript, memberId: null }; await show(); await click('Transcript and notes')
  for (const [memberId, who] of [[null, 'Robin'], ['kim', 'Kim'], ['jo', 'You']]) {
    open = { ...open, memberId }; await act(async () => { await queryClient.invalidateQueries({ queryKey: ['calls'] }) }); await wait()
    expect([...document.querySelectorAll('ol li span.font-medium')].map(s => s.textContent)).toEqual(['Maya Chen', who])
  }
})
it('plays a recording at the next click when it did not load once', async () => {
  log = [call({ recordingFileId: 'f1' })]; plays = ['fails', 'ok']
  await show(); await click('Play the recording')
  expect([!!button('Play the recording'), sounds.length]).toEqual([true, 1])
  await click('Play the recording')
  expect([!!button('Pause'), sounds.length]).toEqual([true, 2])
  // The connection goes in the middle, and it goes on from there.
  await act(async () => { sounds[1].currentTime = 12; sounds[1].dispatchEvent(new Event('timeupdate')); sounds[1].dispatchEvent(new Event('error')) })
  await click('Play the recording')
  expect([!!button('Pause'), sounds.length, sounds[2].currentTime]).toEqual([true, 3, 12])
})
it('shows all the calls there were, a bit more each time', async () => {
  log = Array.from({ length: 1_120 }, (_, i) => call({ id: `c${i}`, name: `Caller ${i}`, startedAt: NOW - i * 60_000 }))
  await show()
  const lines = () => document.querySelectorAll('[cmdk-item]').length
  expect(lines()).toBe(50)
  for (let n = 100; button('Show older calls') && n < 1_300; n += 50) { await act(async () => button('Show older calls')!.click()); await wait(5); expect(lines()).toBe(Math.min(n, log.length)) }
  expect(document.body.textContent).toContain('Caller 1119')
}, 60_000)
it('says that a recording is on its way, for as long as one can still come', async () => {
  const opened = async (more: object) => {
    log = [call({ startedAt: Date.now() - 90_000, ...more })]; await act(async () => { await queryClient.invalidateQueries({ queryKey: ['calls'] }) }); await wait()
    if (button('Transcript and notes')) await click('Transcript and notes')
    const said = /The recording is on its way/.test(document.body.textContent!); if (button('Close')) await click('Close'); return said
  }
  await show()
  expect(await opened({})).toBe(true)
  // Not answered, here already, deleted, long ago, never talked, or on a number that is not recorded.
  for (const not of [{ status: 'missed' }, { recordingFileId: 'f1' }, { recordingFileId: '' }, { startedAt: NOW - 3_600_000 }, { durationSec: 0 }, { status: 'in_progress' }, { line: '+14155550199' }, { line: null }]) expect([not, await opened(not)]).toEqual([not, false])
})
it('opens under its button, and the same button closes it', async () => {
  const Top = () => { const { openDialer } = usePhone(); return createElement('div', { 'data-top-buttons': '', ref: (el: HTMLElement | null) => { if (el) el.getBoundingClientRect = () => ({ bottom: 40, right: innerWidth - 12 }) as DOMRect } }, createElement('button', { onClick: openDialer }, 'Phone button')) }
  await show(createElement(PhoneProvider, null, createElement(Top)))
  const box = () => document.querySelector<HTMLElement>('[aria-label=Phone]')
  await click('Phone button'); expect([box()!.style.top, box()!.style.right]).toEqual(['48px', '12px'])
  await click('Phone button'); expect(box()).toBeNull()
  await click('Phone button'); expect(box()).not.toBeNull()
})
it('calls through Twilio while Bluebox is only there to practice, and the other way when you say so', async () => {
  const was = fetch, sent: any[] = []
  let mode = 'Rehearsal'
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/phone/bluebox') return Response.json({ on: true, here: true, mode, problem: null })
    if (url === '/api/connections') return Response.json({ phone: { connected: true, bluebox: mode !== 'Rehearsal', number: LINE, numbers: [{ number: LINE, label: null, sms: true, voice: true, problem: null }] }, google: {} })
    if (url === '/api/phone/dial') { sent.push(JSON.parse(String(init!.body))); return Response.json({ error: 'Not now' }, { status: 409 }) }
    return was(url)
  })
  const call = async () => { await act(async () => document.querySelector<HTMLElement>('[cmdk-item]')!.click()); await wait(); return sent.at(-1).provider }
  const dialer = createElement(PhoneProvider, null, createElement(Dialer, { online: true, refused: null, onType() {}, onLeave() {} })), fresh = async () => { await act(async () => { await queryClient.invalidateQueries() }); await wait() }
  await show(dialer)
  expect(await call()).toBe('twilio')
  mode = 'MacContinuity'; await fresh()
  expect([document.body.textContent, await call()]).toEqual([expect.stringContaining('One click starts the AI call.'), 'bluebox'])
  await click('Use your number')
  expect(await call()).toBe('twilio')
  mode = 'Rehearsal'; await fresh()
  await click('Use Bluebox')
  expect([document.body.textContent, await call()]).toEqual([expect.stringContaining('Nobody is really called.'), 'bluebox'])
  mode = 'MacContinuity'; await fresh()
  expect(await call()).toBe('bluebox')
})
