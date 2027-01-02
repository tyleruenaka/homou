// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Notification as Line } from '../shared/types'

const { posted, told, saved } = vi.hoisted(() => ({ posted: [] as unknown[], told: [] as string[], saved: [] as any[] }))
vi.mock('@/lib/api', async original => ({ ...await original<object>(), api: { get: () => new Promise(() => {}), post: async (_: string, body: unknown) => { posted.push(body) }, patch: async (_: string, body: unknown) => { saved.push(body); return new Promise(() => {}) } } }))
Object.assign(window, { crmApp: { listen: () => {}, send: async (c: { do: string }) => { told.push(c.do) } } })
const { queryClient, ME, NEED_STATES } = await import('../web/src/lib/queries'), { useAlerts } = await import('../web/src/features/command/alerts'), { NotificationsMenu } = await import('../web/src/features/command/notifications'), { NotificationSettings } = await import('../web/src/features/settings/notifications')

class Shown {
  static permission = 'granted'; static all: Shown[] = []
  static requestPermission = async () => (Shown.permission = 'granted')
  onclick?: () => void; open = true; title: string; tag?: string
  constructor(title: string, { tag }: NotificationOptions = {}) { this.title = title; this.tag = tag; Shown.all.push(this) }
  close() { this.open = false }
}
let root: Root, focus = false, otherTab = false, at = ''
const heard: string[] = [], channels = new Set<Channel>()
class Channel {
  onmessage?: (e: { data: string }) => void; name: string
  constructor(name: string) { this.name = name; channels.add(this) }
  postMessage(data: string) { if (this.name !== 'crm-looking') return; heard.push(data); for (const c of channels) if (c !== this && c.name === this.name) c.onmessage?.({ data }); if (data === 'who' && otherTab) this.onmessage?.({ data: 'me' }) }
  close() { channels.delete(this) }
}
vi.stubGlobal('BroadcastChannel', Channel)
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, Notification: Shown, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
Object.assign(window, { Notification: Shown }); Element.prototype.scrollIntoView = () => {}
const later = globalThis.setTimeout
vi.stubGlobal('setTimeout', (fn: () => void, ms?: number) => later(fn, ms === 500 ? 5 : ms))
vi.spyOn(document, 'hasFocus').mockImplementation(() => focus)
vi.spyOn(window, 'focus').mockImplementation(() => {})

const line = (id: string, createdAt: number, more: Partial<Line> = {}) => ({ id, title: `${id} texted you`, body: 'Hello', link: `/conversations/${id}`, kind: 'message', memberId: null, mail: null, readAt: null, createdAt, ...more }) as Line
const news = (...lines: Line[]) => act(async () => { queryClient.setQueryData(['notifications'], lines); do await new Promise(r => later(r, 5)); while (channels.size > 1) })
const says = () => Shown.all.filter(a => a.open).map(a => a.title)
const me = (notices = {}) => queryClient.setQueryData(ME.queryKey, { id: 'owner', name: 'Robin Reed', email: null, signature: '', role: 'owner', alone: true, online: false, lookingAs: null, team: [], rights: {}, daysOff: [], notices } as never)
const Tab = () => { useAlerts(); at = useLocation().pathname; return createElement(NotificationsMenu) }
const show = (what: () => React.ReactNode) => act(async () => { root = createRoot(document.body.appendChild(document.createElement('div'))); root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, null, createElement(what)))) })
beforeEach(async () => { focus = otherTab = false; Shown.permission = 'granted'; Shown.all = []; posted.length = told.length = saved.length = heard.length = 0; me() })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear() })

it('shows what is new, and not what was there already', async () => {
  await news(line('Ann', 1)); await show(Tab); expect(says()).toEqual([])
  await news(line('Ben', 2), line('Ann', 1)); expect(says()).toEqual(['Ben texted you'])
})
it('stays quiet while you look at the CRM, also in another tab', async () => {
  await news(line('Ann', 1)); await show(Tab)
  focus = true; await news(line('Ben', 2), line('Ann', 1)); expect(says()).toEqual([])
  focus = false; otherTab = true; await news(line('Cid', 3), line('Ben', 2)); expect(says()).toEqual([])
  otherTab = false; await news(line('Dee', 4), line('Cid', 3)); expect(says()).toEqual(['Dee texted you'])
})
it('tells another tab that asks whether somebody looks at this one, also when they are in an email or a website on it', async () => {
  await show(Tab); const other = new Channel('crm-looking')
  other.postMessage('who'); expect(heard).toEqual(['who'])
  focus = true; window.dispatchEvent(new Event('blur')); other.postMessage('who'); expect(heard).toEqual(['who', 'who', 'me'])
  other.close()
})
it('leaves nothing behind when the same person writes twice at once', async () => {
  await news(line('Ann', 1)); await show(Tab)
  await act(async () => { queryClient.setQueryData(['notifications'], [line('Ben', 2)]) }); await news(line('Ben', 3), line('Cid', 2))
  expect(Shown.all.map(a => a.tag)).toEqual(['Ben 3', 'Cid 2'])
})
it('is heard again when the same person writes once more, and is gone once it was read', async () => {
  await news(line('Ann', 1)); await show(Tab)
  await news(line('Ben', 2)); await news(line('Ben', 3))
  expect(Shown.all.map(a => a.tag)).toEqual(['Ben 2', 'Ben 3']); expect(says()).toHaveLength(1)
  await news(line('Ben', 3, { readAt: 4 })); expect(says()).toEqual([])
})
it('leaves out what was switched off, which still stands under the bell', async () => {
  me({ message: { computer: false } }); await news(line('Ann', 1)); await show(Tab)
  await news(line('Your OK', 3, { kind: 'question' }), line('Ben', 2)); expect(says()).toEqual(['Your OK texted you'])
  expect(document.querySelector('[aria-label="Notifications, 3 new"], [aria-label="Notifications, 2 new"]')).not.toBeNull()
})
it('goes by what is wanted under the bell until somebody chooses for the computer', async () => {
  const quiet = (createdAt: number) => line('Ben', createdAt, { readAt: createdAt })
  me({ message: { crm: false } }); await news(line('Ann', 1)); await show(Tab); await news(quiet(2)); expect(says()).toEqual([])
  await act(async () => me({ message: { crm: false, computer: true } })); await news(quiet(3)); expect(says()).toEqual(['Ben texted you'])
})
it('opens what it is about with a click, marks it as read and brings back the window of the app', async () => {
  await news(line('Ann', 1)); await show(Tab); await news(line('Ben', 2))
  await act(async () => Shown.all[0].onclick!())
  expect(at).toBe('/conversations/Ben'); expect(posted).toEqual([{ id: 'Ben' }]); expect(told).toContain('show'); expect(says()).toEqual([])
})
it('says so in the bell when the browser blocks them', async () => {
  Shown.permission = 'denied'; await news(line('Ann', 1)); await show(Tab)
  await act(async () => document.querySelector<HTMLElement>('button')!.click())
  expect(document.body.textContent).toContain('Your browser blocks alerts for this page')
  await news(line('Ben', 2)); expect(Shown.all).toEqual([])
})
it('has a screen of its own in the settings: turning it on, one to try, and a box for each kind and way', async () => {
  Shown.permission = 'default'; me({ message: { email: false } }); await show(NotificationSettings)
  const press = (name: string) => act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent!.startsWith(name))!.click(); await new Promise(r => setTimeout(r, 20)) })
  const box = (name: string) => document.querySelector<HTMLElement>(`[role=checkbox][aria-label="${name}"]`)
  await press('Turn on'); await press('Send a test'); await press('Send a test'); expect(says()).toEqual(['This is how it looks', 'This is how it looks'])
  expect([...document.querySelectorAll('thead th')].map(h => h.textContent)).toEqual(['Notification', 'In-app', 'Push', 'Email', 'SMS'])
  expect(box('Somebody mentions you, Push')).toBeNull(); expect(box('Something is assigned to you, Push')).toBeNull()
  const row = (label: string) => ['In-app', 'Push', 'Email', 'SMS'].map(way => box(`${label}, ${way}`)!.getAttribute('aria-checked'))
  expect(row('Missed calls and voicemail')).toEqual(['true', 'true', 'false', 'false']); expect(row('Daily summary')).toEqual(['false', 'false', 'false', 'false'])
  await act(async () => { box('New messages and replies, Push')!.click(); await new Promise(r => setTimeout(r, 20)) })
  expect(saved[0].notices).toEqual({ message: { email: false, computer: false } }); expect(row('Missed calls and voicemail')).toEqual(['true', 'false', 'false', 'false'])
  queryClient.setQueryData(NEED_STATES.queryKey, { google: 'off', your_email: 'on' } as never)
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  await act(async () => { box('A task is due, Email')!.click(); await new Promise(r => setTimeout(r, 20)) }); expect(saved).toHaveLength(1)
})
it('shows mentions and what is assigned only in a team, with email on for what comes by email until somebody changes it', async () => {
  me(); queryClient.setQueryData(ME.queryKey, old => old && { ...old, alone: false }); await show(NotificationSettings)
  const on = (name: string) => document.querySelector(`[aria-label="${name}"]`)!.getAttribute('aria-checked')
  expect([on('Somebody mentions you, Email'), on('Something is assigned to you, Email'), on('A task is due, Email'), on('Somebody mentions you, SMS')]).toEqual(['true', 'true', 'false', 'false'])
})
