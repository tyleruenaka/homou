// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { PhoneProvider, usePhone, type DialTarget } from '../web/src/features/phone/phone-provider'
import { queryClient } from '../web/src/lib/queries'

vi.mock('../web/src/features/phone/use-line', () => ({ useLine: () => ({ online: true, open: { current: null } }), checkMicrophone: async () => {}, explain: () => '' }))
vi.mock('../web/src/features/phone/ringtone', () => ({ useRingtone: () => ({ start() {}, stop() {} }) }))

let root: Root, bluebox: any, twilioConnected = false, dialed: any[] = [], checked: any[] = [], refuse: string | null = null, slow = 0
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
})
beforeEach(() => {
  twilioConnected = false
  bluebox = { on: true, here: true, running: true, mode: 'MacContinuity', url: 'http://127.0.0.1:4290', voice: null, problem: null, voices: [] }
  dialed = []; checked = []; refuse = null; slow = 0
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = url.replace('/api', ''), body = init?.body ? JSON.parse(String(init.body)) : undefined
    if (path === '/me') return Response.json({ id: 'owner', role: 'owner', alone: true, team: [], rights: { calls: true } })
    if (path === '/connections') return Response.json({ phone: { connected: twilioConnected, bluebox: !!bluebox?.on && bluebox.mode !== 'Rehearsal' }, google: {} })
    if (path === '/phone/bluebox') { await new Promise(r => setTimeout(r, slow)); return Response.json(bluebox) }
    if (path === '/phone/dial') {
      if (body.check) { checked.push(body); return refuse ? Response.json({ error: refuse, code: 'dnd' }, { status: 409 }) : Response.json({ phone: body.phone, contactId: body.contactId, name: 'Maya Chen', connected: true, practice: bluebox.mode === 'Rehearsal', provider: 'bluebox', from: null }) }
      dialed.push(body)
      if (body.provider === 'bluebox') return Response.json({ phone: body.phone, contactId: body.contactId, name: 'Maya Chen', connected: true, practice: bluebox.mode === 'Rehearsal', provider: 'bluebox', from: null, approve: { sid: 'call-999-1', url: 'http://127.0.0.1:4290/console', note: null, unlisted: false, live: true, callId: 'c_999' } })
      return Response.json({ phone: body.phone, contactId: body.contactId, name: 'Maya Chen', connected: twilioConnected, practice: false, provider: twilioConnected ? 'twilio' : null, from: twilioConnected ? '+14155550199' : null })
    }
    if (path.startsWith('/phone/bluebox/calls/')) return Response.json({ state: 'live', since: Date.now(), note: null, call: { id: 'c_999', status: 'in_progress', startedAt: Date.now(), durationSec: 0, contactId: 'maya' } })
    return Response.json(path === '/needs' ? {} : [])
  })
})
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear(); vi.unstubAllGlobals() })
const wait = (ms = 40) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)
const click = async (text: string) => { expect(button(text), `${text} in ${document.body.textContent}`).toBeTruthy(); await act(async () => button(text)!.click()); await wait() }

async function mount(target: DialTarget) {
  const Trigger = () => { const { call } = usePhone(); return createElement('button', { type: 'button', onClick: () => call(target) }, 'Call lead') }
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(PhoneProvider, null, createElement(Trigger))))))
  await wait()
}

it('shows a one-click Call through Bluebox button in the Call pop-up and starts directly with context', async () => {
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen', taskId: 't_1', opportunityId: 'o_1', place: 'Task' })
  await click('Call lead')
  expect([dialed, checked]).toEqual([[], [expect.objectContaining({ phone: '+14155550120', contactId: 'maya', provider: 'bluebox', check: true })]])
  expect(document.body.textContent).toContain('Call Maya Chen')
  expect(document.body.textContent).toContain('Call through Bluebox')
  expect(document.body.textContent).toContain('Call from my phone')

  await click('Call through Bluebox')
  expect(dialed).toHaveLength(1)
  expect(dialed[0]).toMatchObject({ phone: '+14155550120', contactId: 'maya', provider: 'bluebox', context: { taskId: 't_1', opportunityId: 'o_1', place: 'Task' } })
  expect(document.querySelector('code')).toBeNull()
  expect(document.body.textContent).toContain('The call goes on in Bluebox. Hang up there.')
})

it('asks how to call also when Call is clicked before it is known that Bluebox is there', async () => {
  slow = 200
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen' })
  await click('Call lead')
  await wait(300)
  expect([dialed, checked.length, !!button('Call through Bluebox')]).toEqual([[], 1, true])
})

it('offers no way to call somebody who asked not to be called', async () => {
  refuse = 'Maya Chen asked not to be called'
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen' })
  await click('Call lead')
  expect([checked.length, dialed, button('Call through Bluebox'), document.querySelector('a[href^="tel:"]')]).toEqual([1, [], undefined, null])
})

it('shows Call with Twilio alongside Call through Bluebox when both are connected', async () => {
  twilioConnected = true
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen' })
  await click('Call lead')
  expect(button('Call through Bluebox')).toBeTruthy()
  expect(button('Call with Twilio')).toBeTruthy()
  await click('Call with Twilio')
  expect(dialed).toHaveLength(1)
  expect(dialed[0]).toMatchObject({ phone: '+14155550120', provider: 'twilio' })
})

it('disables Call through Bluebox and explains why when Bluebox has a problem', async () => {
  bluebox.problem = 'Bluebox is not running on this computer. Start it, then try again.'
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen' })
  await click('Call lead')
  expect(button('Call through Bluebox')!.disabled).toBe(true)
  expect(document.body.textContent).toContain('Bluebox is not running on this computer.')
})

it('keeps the original Call pop-up without Bluebox when Bluebox is not connected', async () => {
  bluebox = { on: false, here: true, running: false, mode: 'Rehearsal', url: 'http://127.0.0.1:4290', voice: null, problem: null, voices: [] }
  await mount({ phone: '+14155550120', contactId: 'maya', name: 'Maya Chen' })
  await click('Call lead')
  expect(dialed).toHaveLength(1)
  expect(button('Call through Bluebox')).toBeUndefined()
  expect(document.body.textContent).toContain('Call from my phone')
})
