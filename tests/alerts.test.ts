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
const { queryClient, ME } = await import('../web/src/lib/queries'), { useAlerts } = await import('../web/src/features/command/alerts'), { NotificationsMenu } = await import('../web/src/features/command/notifications'), { ProfileSettings } = await import('../web/src/features/settings/profile')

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
it('has a place under My profile for somebody alone: turning it on, choosing what, and one to try', async () => {
  Shown.permission = 'default'; me({ given: { email: false } }); await show(ProfileSettings)
  const press = (name: string) => act(async () => { [...document.querySelectorAll<HTMLElement>('#notices button')].find(b => b.textContent!.startsWith(name))!.click(); await new Promise(r => setTimeout(r, 20)) })
  expect(document.querySelector('#notices')!.textContent).not.toContain('Email me about')
  await press('Turn on'); await press('Show one now'); await press('Show one now'); expect(says()).toEqual(['This is how it looks', 'This is how it looks'])
  await act(async () => { document.querySelector<HTMLElement>('#notices [role=combobox]')!.click(); await new Promise(r => setTimeout(r, 20)) })
  const options = [...document.querySelectorAll<HTMLElement>('[role=option]')]; expect(options.map(o => o.textContent)).toEqual(['Meetings', 'Messages and calls', 'Tasks due', 'Questions', 'Something stopped working'])
  await act(async () => options[2].click())
  expect(saved[0].notices).toMatchObject({ given: { email: false }, task: { computer: false }, message: { computer: true } })
})
