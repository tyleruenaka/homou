// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { RESULTS } from '../shared/calls.ts'
import { ConfirmProvider } from '../web/src/components/app/confirm'
import { usePhoneStatus } from '../web/src/features/settings/phone'
import { NumberSheet } from '../web/src/features/settings/phone-number'
import { MyNumbers, PhoneNumbers } from '../web/src/features/settings/phone-numbers'
import { ProfileSettings } from '../web/src/features/settings/profile'
import { ME, queryClient } from '../web/src/lib/queries'
import { RIGHTS, type Me } from '../shared/team.ts'

let root: Root | undefined
/** Requests that nobody has answered yet, by address. */
const open = new Map<string, (body: unknown) => void>()
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', (url: string) => new Promise(done => { open.set(String(url).replace(/.*\/api/, ''), body => done(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))) }))
})
afterEach(async () => { await act(async () => root?.unmount()); queryClient.clear() })
const answer = (at: string, body: unknown) => act(async () => { open.get(at)!(body); await new Promise(r => setTimeout(r, 20)) })

it('shows the results of calls only together with the numbers, so nothing is pushed down', async () => {
  const box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root!.render(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queryClient }, createElement(ConfirmProvider, null, createElement(PhoneNumbers))))))
  expect(open.has('/phone/status')).toBe(true)
  expect(box.textContent).not.toContain('How calls went')
  await answer('/phone/status', { connected: false, accountName: null, lines: [], numbers: [] })
  expect(box.textContent).toMatch(/Phone numbers come from Twilio.*How calls went/s)
  if (open.has('/phone/results')) await answer('/phone/results', RESULTS)
  expect(box.textContent).toContain('Do not call')
})

it('lets an owner pick their number on My profile, and a member only see it', async () => {
  const person = (id: string, name: string) => ({ id, name, email: `${id}@example.com`, status: 'active', role: 'member', numbers: [], mailboxes: [] })
  const line = (sid: string, number: string, memberId: string | null) => ({ sid, number, label: null, sms: true, voice: true, memberId, isDefault: memberId === null, ring: null, texting: { state: 'registered' }, monthly: null, usedBy: [], greeting: null, toVoicemail: false, record: false, notice: '', transcripts: false, gone: false, elsewhere: null })
  const page = async (role: string) => {
    queryClient.setQueryData(ME.queryKey, { ...person('kim', 'Kim Lee'), role, sees: 'all', number: null, hours: null, rights: { ...Object.fromEntries(Object.keys(RIGHTS).map(r => [r, true])), calls: false }, alone: false, team: [person('kim', 'Kim Lee'), person('sam', 'Sam Rivera')], door: 'home', online: false, lookingAs: null } as unknown as Me)
    queryClient.setQueryData(['connections', 'phone'], { connected: true, accountName: 'Studio', lines: [line('PN1', '+14155550100', null), line('PN2', '+14155550101', 'sam')], numbers: [], spoken: {}, greeting: '' })
    const box = document.body.appendChild(document.createElement('div'))
    root = createRoot(box)
    await act(async () => root!.render(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queryClient }, createElement(ConfirmProvider, null, createElement(MyNumbers))))))
    return box
  }
  const own = await page('owner')
  expect(own.textContent).toContain('Assigned to you')
  const picker = own.querySelector<HTMLElement>('[aria-label="Assigned number"]')!
  await act(async () => { picker.click(); await new Promise(r => setTimeout(r, 20)) })
  expect([...document.querySelectorAll('[role=option]')].map(o => o.textContent)).toEqual([expect.stringContaining('555-0100'), "(415) 555-0101Sam's now"])
  await act(async () => root?.unmount())
  const member = await page('member')
  expect(member.textContent).toContain('An admin can give you one of your own'); expect(member.querySelector('[aria-label="Assigned number"]')).toBeNull()
})

const LINE = { sid: 'PN1', number: '+14155550100', label: null, sms: true, voice: true, isDefault: true, ring: null, texting: { state: 'registered' }, monthly: null, usedBy: [], greeting: 'Hi', toVoicemail: false, record: false, notice: '', transcripts: false, gone: false, elsewhere: null }
const alone = (more: object = {}) => queryClient.setQueryData(ME.queryKey, { id: 'owner', name: 'Robin Park', color: '#2563EB', email: null, phone: '+14155550123', status: 'active', role: 'owner', sees: 'all', numbers: [], mailboxes: [], hours: null, daysOff: [], notices: {}, ringPhone: false, ringInHours: false, signature: '', rights: Object.fromEntries(Object.keys(RIGHTS).map(r => [r, true])), alone: true, team: [], door: 'home', online: false, lookingAs: null, ...more } as unknown as Me)
const draw = async (what: Parameters<typeof createElement>[0], at = '/') => { const box = document.body.appendChild(document.createElement('div')); root = createRoot(box); await act(async () => root!.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(QueryClientProvider, { client: queryClient }, createElement(ConfirmProvider, null, createElement(what)))))); return box }
const pause = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
const press = async (el: HTMLElement) => { await act(async () => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); el.click() }); await pause() }
const combobox = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=combobox]')].find(b => b.getAttribute('aria-label') === name || document.querySelector(`label[for="${CSS.escape(b.id)}"]`)?.textContent === name)!
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]

it('has somebody alone choose whose a number is and on which phone it rings, on its own page', async () => {
  alone(); queryClient.setQueryData(['connections', 'phone'], { connected: true, accountName: 'Studio', lines: [LINE], numbers: [], spoken: {}, voicemailGreeting: 'Hello', ringSeconds: 20 })
  const sent: [string, any][] = [], waiting = fetch
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => { if (init?.method === 'PATCH') sent.push([String(url).replace(/.*\/api/, ''), JSON.parse(String(init.body))]); return (waiting as any)(url, init) })
  await draw(() => createElement(NumberSheet, { status: usePhoneStatus().data! }), '/settings/phone?number=14155550100')
  await press(combobox('Assigned to'))
  expect(document.querySelector('[data-radix-popper-content-wrapper]')!.textContent).toMatch(/You.*Everybody/)
  await press(options().find(o => o.textContent?.includes('You'))!)
  expect(sent).toEqual([['/phone/lines/PN1', { memberId: 'owner' }]])
  await answer('/phone/lines/PN1', { ...queryClient.getQueryData<object>(['connections', 'phone']), lines: [{ ...LINE, memberId: 'owner' }] })
  expect(combobox('Assigned to').textContent).toContain('You')
  await press(combobox('Calls'))
  expect(options().map(o => o.textContent)).toEqual(['Ring here', 'Ring here and on another phone', 'Ring here, then another phone', 'Only ring another phone', 'Straight to voicemail'])
  await press(options()[2]!)
  expect(sent.at(-1)).toEqual(['/phone/lines/%2B14155550100', { ring: [['owner'], ['+14155550123']] }])
  await answer('/phone/lines/%2B14155550100', { ...queryClient.getQueryData<object>(['connections', 'phone']), lines: [{ ...LINE, ring: [['owner'], ['+14155550123']] }] })
  const hours = () => document.querySelector<HTMLElement>('[role=switch]')!, theirs = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri'].map(d => [d, [{ start: '09:00', end: '17:00' }]]))
  expect(document.querySelector(`label[for="${CSS.escape(hours().id)}"]`)!.textContent).toBe('Only in my hours')
  expect(hours().getAttribute('aria-checked')).toBe('false'); expect(document.body.textContent).toContain('at any time of day')
  await press(hours())
  expect(sent.at(-1)).toEqual(['/me', { hours: theirs }])
  await answer('/me', { ...queryClient.getQueryData<object>(ME.queryKey), hours: theirs })
  expect(sent.at(-1)).toEqual(['/phone/lines/%2B14155550100', { ring: [['owner'], ['+14155550123@owner']] }])
  expect(hours().getAttribute('aria-checked')).toBe('true'); expect(document.body.textContent).toContain('Outside of them that phone stays quiet')
  await answer('/phone/lines/%2B14155550100', { ...queryClient.getQueryData<object>(['connections', 'phone']), lines: [{ ...LINE, ring: [['owner'], ['+14155550123@owner']] }] })
  await press(hours())
  expect(sent.at(-1)).toEqual(['/phone/lines/%2B14155550100', { ring: [['owner'], ['+14155550123']] }])
  await answer('/phone/lines/%2B14155550100', { ...queryClient.getQueryData<object>(['connections', 'phone']), lines: [{ ...LINE, ring: [['owner'], ['+14155550123']] }] })
  expect(hours().getAttribute('aria-checked')).toBe('false')
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Twilio is not there' }), { status: 502, headers: { 'content-type': 'application/json' } }))
  await press(combobox('Calls')); await press(options()[0]!)
  expect(combobox('Calls').textContent).toBe('Ring here, then another phone')
  vi.stubGlobal('fetch', waiting)
})
it('has no empty group for calls on My profile while you work alone, also when the CRM is online', async () => {
  alone({ online: true })
  const box = await draw(ProfileSettings, '/settings/profile')
  expect(box.textContent).toContain('Working hours')
  expect(box.querySelector('#calls')).toBeNull()
})
