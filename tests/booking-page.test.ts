import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { bookingHtml, embedScript, type BookedView, type PageData } from '../cloud/booking-page.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR
const today = new Date(new Date().toDateString()).getTime(), at = (day: number, hour: number) => today + day * DAY + hour * HOUR
const booked: BookedView = { token: 'a'.repeat(22), startAt: at(9, 10), endAt: at(9, 11), waiting: false, state: 'on', place: 'https://meet.google.com/abc-defg-hij', canMove: true, canCancel: true, url: 'https://go.test/m/x', again: '/b/intro' }
const data = (more: Partial<PageData>): PageData => ({ mode: 'manage', api: '/m/x', business: 'Acme', name: 'Intro', description: '', minutes: 60, place: 'google_meet', placeText: '', fields: [], thanks: '', redirectUrl: '', autoConfirm: true, confirms: 'google', timezone: 'UTC', times: null, booking: booked, ...more })
const open: JSDOM[] = []
/** The real page with its real script. `answer` is what the server says. */
function visit(d: PageData, answer: (path: string, body?: any) => unknown = () => ({})) {
  const told: any[] = []
  const page = new JSDOM(bookingHtml(d, 'n'), {
    runScripts: 'dangerously', url: 'https://go.test/m/x',
    beforeParse(w) { Object.assign(w, { matchMedia: () => ({ matches: false }), scrollTo() {}, ResizeObserver: class { observe: () => void; constructor(seen: () => void) { this.observe = seen } }, postMessage: (m: any) => told.push(m.homou), fetch: async (path: string, init: { body?: string }) => ({ ok: true, json: async () => answer(path, init.body && JSON.parse(init.body)) }) }); Object.defineProperty(w.crypto, 'randomUUID', { value: undefined }) },
  })
  open.push(page)
  const { document } = page.window
  const text = () => document.getElementById('step')!.textContent!, press = async (name: string) => { [...document.querySelectorAll<HTMLElement>('#step button')].find(b => b.textContent === name || b.dataset.day === name)!.click(); for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r)) }
  return { document, text, press, told, address: () => page.window.location.href, links: () => [...document.querySelectorAll('#step dd a')].map(a => a.getAttribute('href')) }
}
afterEach(() => { for (const p of open.splice(0)) p.window.close() })

describe('the booking page in the browser', () => {
  it('has a link to join while it is on, and none once it is cancelled', async () => {
    const p = visit(data({}), () => ({ booking: { ...booked, state: 'cancelled', canMove: false, canCancel: false } }))
    expect(p.links()).toEqual([booked.place])
    await p.press('Cancel it')
    expect(p.links()).toEqual([])
    await p.press('Cancel appointment')
    expect(p.text()).toContain('This appointment is cancelled')
    expect(p.links()).toEqual([])
    expect(p.text()).toContain('Google Meet')
  })
  it('says where this one is, not where its type usually is', () => {
    for (const [place, said] of [['12 Harbor Street', '12 Harbor Street'], ['Phone call', 'Phone call'], ['https://example.zoom.us/j/1', 'Online'], ['Google Meet', 'Google Meet'], [booked.place, 'Google Meet']]) {
      const p = visit(data({ place: 'phone', booking: { ...booked, place } }))
      expect(p.document.querySelector('.facts')!.textContent, place).toContain(said)
      if (said !== 'Phone call') expect(p.document.body.querySelector('.facts')!.textContent, place).not.toContain('Phone call')
    }
    const nowhere = visit(data({ booking: { ...booked, place: '' } }))
    expect([nowhere.document.querySelector('.facts')!.textContent, nowhere.text()].join()).not.toContain('Google Meet')
  })
  it('starts moving at the day it is on now, not at the first open one', async () => {
    const p = visit(data({}), () => ({ slots: [1, 2, 8, 10, 11].map(d => at(d, 14)), from: 0, until: Number.MAX_SAFE_INTEGER }))
    await p.press('Move it')
    const day = p.document.querySelector<HTMLElement>('[data-day][aria-pressed=true]')!.dataset.day
    expect(day).toBe(new Date(at(10, 14)).toLocaleDateString('en-CA'))
  })
  it('asks once when the times do not load, and again only when told to', async () => {
    let asked = 0, broken = true
    const p = visit(data({}), () => { asked++; return broken ? null : { slots: [at(9, 14)], from: 0, until: Number.MAX_SAFE_INTEGER } })
    await p.press('Move it')
    for (let i = 0; i < 50; i++) await new Promise(r => setTimeout(r))
    expect(asked).toBe(1)
    expect(p.document.querySelector('[role=alert]')!.textContent).toContain('Something went wrong')
    broken = false
    await p.press('Try again')
    expect(asked).toBe(2)
    expect(p.document.querySelector('[role=alert]')).toBeNull()
    expect(p.document.querySelectorAll('.time')).toHaveLength(1)
  })
  it('shows the times of a day in the month it is on', async () => {
    const slots = [at(1, 9), at(40, 10), at(40, 11)], p = visit(data({ mode: 'book', booking: undefined, times: { slots, from: 0, until: Number.MAX_SAFE_INTEGER } }))
    const list = () => [...p.document.querySelectorAll('.time')].length
    expect(list()).toBe(1)
    while (!p.document.querySelector(`[data-day="${new Date(at(40, 10)).toLocaleDateString('en-CA')}"]`)) p.document.getElementById('next')!.click()
    expect(list()).toBe(2)
  })
  it('only promises an email when somebody can send one', () => {
    const request = (confirms: PageData['confirms']) => visit(data({ autoConfirm: false, confirms, booking: { ...booked, waiting: true, place: '' } })).text()
    expect(request('google')).toContain('You hear from us by email once it is on.')
    expect(request(null)).toContain('This page shows when it is on.')
    expect(request(null)).not.toContain('email')
  })
  const bookedNow = async (more: Partial<PageData>) => {
    const p = visit(data({ mode: 'book', api: '/b/intro', booking: undefined, guest: { name: 'Anna Lee', email: 'name@example.com' }, times: { slots: [at(1, 9)], from: 0, until: Number.MAX_SAFE_INTEGER }, ...more }), () => ({ booking: booked }))
    p.document.querySelector<HTMLElement>('.time')!.click()
    await p.press('Book it')
    return p
  }
  it('tells the website around it how high it is, where to look and where to go next', async () => {
    const p = await bookedNow({ embed: 'light', redirectUrl: 'https://example.com/thanks' })
    expect(p.text()).toContain('You are booked')
    expect(p.told[0]).toEqual({ height: 0 })
    expect(p.told).toContainEqual({ height: 0, show: 0 })
    expect(p.told.at(-1)).toEqual({ go: 'https://example.com/thanks' })
    expect(p.address()).toBe('https://go.test/m/x')
    const plain = await bookedNow({})
    expect(plain.told).toEqual([])
    expect(plain.address()).toBe(`https://go.test/m/${booked.token}`)
  })
  it('takes the visitor back to the calendar when somebody else was faster', async () => {
    const p = visit(data({ mode: 'book', api: '/b/intro', booking: undefined, embed: 'light', guest: { name: 'Anna Lee', email: 'name@example.com' }, times: { slots: [at(1, 9)], from: 0, until: Number.MAX_SAFE_INTEGER } }), () => ({ ok: false, code: 'taken', error: 'That time was just taken.', slots: [at(2, 9)], until: Number.MAX_SAFE_INTEGER }))
    expect(p.told).toEqual([{ height: 0 }])
    p.document.querySelector<HTMLElement>('.time')!.click()
    p.told.length = 0
    await p.press('Book it')
    expect(p.text()).toContain('That time was just taken.')
    expect(p.told).toEqual([{ height: 0, show: 0 }])
  })
  it('stays inside the website when someone cancels and books again', () => {
    const again = (more: Partial<PageData>) => visit(data({ booking: { ...booked, state: 'cancelled' }, ...more })).document.querySelector('#step a.main')!.getAttribute('href')
    expect(again({ embed: 'dark' })).toBe('/b/intro?embed=dark')
    expect(again({})).toBe('/b/intro')
  })
  it('has the colors the website asked for', () => {
    const dark = (more: Partial<PageData>) => /@media ([^{]+)\{:root\{color-scheme:dark/.exec(bookingHtml(data(more), 'n'))![1]
    expect([dark({ embed: 'light' }), dark({ embed: 'dark' }), dark({ embed: 'auto' }), dark({})]).toEqual(['not all', 'all', '(prefers-color-scheme:dark)', '(prefers-color-scheme:dark)'])
  })
})

describe('the line for another website', () => {
  it('puts the page where the line stands, as high as the page says, and listens to nobody else', () => {
    const page = new JSDOM(`<p>Book a time</p><script>${embedScript('https://go.test/b/intro', 'dark')}</script><p>See you</p>`, { runScripts: 'dangerously', url: 'https://shop.test/' })
    open.push(page)
    const { document, MessageEvent } = page.window, frame = document.querySelector('iframe')!
    const says = (height: number, source: Window | null) => { page.window.dispatchEvent(new MessageEvent('message', { data: { homou: { height } }, source })); return frame.style.height }
    expect([frame.previousElementSibling!.tagName, frame.nextElementSibling!.textContent, frame.src]).toEqual(['SCRIPT', 'See you', 'https://go.test/b/intro?embed=dark'])
    expect([says(700, frame.contentWindow), says(90, page.window as unknown as Window)]).toEqual(['700px', '700px'])
  })
})
