// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ list: [] as { path: string; body?: any }[], answer: async (): Promise<any> => ({ text: 'We build kitchens.' }) }))
vi.mock('@/lib/api', async original => ({ ...await original<object>(), api: { get: () => new Promise(() => {}), patch: async (path: string, body: any) => { calls.list.push({ path, body }); return {} }, post: async (path: string, body: any) => { calls.list.push({ path, body }); return calls.answer() }, put: async () => ({}) } }))
const { queryClient } = await import('../web/src/lib/queries'), { BusinessSettings } = await import('../web/src/features/settings/business'), { default: SetupPage } = await import('../web/src/pages/setup'), { SetupBar } = await import('../web/src/features/setup/first-run'), { hostNext } = await import('../web/src/features/settings/online-next')

let root: Root
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, EventSource: class { addEventListener() {} close() {} } }); Object.assign(navigator, { locks: { request: () => new Promise(() => {}) } }); Element.prototype.scrollIntoView = () => {}; Element.prototype.scrollTo = () => {} })
beforeEach(() => { calls.list.length = 0; calls.answer = async () => ({ text: 'We build kitchens.' }) })
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; queryClient.clear() })
const rest = () => new Promise(r => setTimeout(r, 40)), account = { ownerName: '', ownerEmail: '', businessName: '', website: '', address: '', timezone: 'UTC', currency: 'USD', aboutBusiness: '', aiVoice: '' }
async function show(what: ReactElement, mine: Partial<typeof account> = {}, connected = true, at = '/') {
  queryClient.setQueryData(['settings', 'account'], { ...account, ...mine }); queryClient.setQueryData(['connections'], { ai: { connected } })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => { root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, what))); await rest() })
}
const text = () => document.body.textContent!, button = (name: string) => [...document.querySelectorAll<HTMLElement>('button')].find(b => b.textContent === name)
const press = (name: string) => act(async () => { button(name)!.click(); await rest() })
const type = (id: string, value: string) => act(async () => { const box = document.getElementById(id) as HTMLInputElement; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value); box.dispatchEvent(new Event('input', { bubbles: true })); await rest() })

describe('Write with AI under Your business', () => {
  it('writes it from the website, with a way back to what was there', async () => {
    await show(createElement(BusinessSettings), { website: 'example.com', aboutBusiness: 'Mine.' })
    await press('Write with AI')
    expect(calls.list).toEqual([{ path: '/ai/about', body: { website: 'example.com', text: 'Mine.' } }, { path: '/account', body: { aboutBusiness: 'We build kitchens.' } }])
    await press('Write with AI'); await press('Back to mine')
    expect(calls.list.at(-1)).toEqual({ path: '/account', body: { aboutBusiness: 'Mine.' } })
    expect(button('Back to mine')).toBeUndefined()
  })
  it('has a way back to a changed text of AI too', async () => {
    await show(createElement(BusinessSettings), { website: 'example.com', aboutBusiness: 'Mine.' })
    await press('Write with AI'); await act(async () => { queryClient.setQueryData(['settings', 'account'], { ...account, website: 'example.com', aboutBusiness: 'We build large kitchens.' }); await rest() })
    await press('Back to mine'); expect(calls.list.at(-1)!.body).toEqual({ aboutBusiness: 'Mine.' })
    await press('Back to mine'); expect(calls.list.at(-1)!.body).toEqual({ aboutBusiness: 'We build large kitchens.' })
  })
  it('leaves alone what was written meanwhile', async () => {
    let done = (_: object) => {}
    calls.answer = () => new Promise(r => { done = r })
    await show(createElement(BusinessSettings), { website: 'example.com' })
    await press('Write with AI')
    await act(async () => { queryClient.setQueryData(['settings', 'account'], { ...account, website: 'example.com', aboutBusiness: 'Typed.' }); await rest(); done({ text: 'We build kitchens.' }); await rest() })
    expect(calls.list.map(c => c.path)).toEqual(['/ai/about'])
  })
  it('asks for the website first, and puts the cursor there', async () => {
    await show(createElement(BusinessSettings))
    await press('Write with AI')
    expect(calls.list).toEqual([]); expect(text()).toContain('Add your website first')
    expect(document.activeElement).toBe(document.querySelector('#website input'))
  })
  it('says why a website could not be read, and what to connect without an AI', async () => {
    calls.answer = async () => { throw Object.assign(new Error('There is no website at example.com.'), { code: 'unreadable' }) }
    await show(createElement(BusinessSettings), { website: 'example.com', aboutBusiness: 'Mine.' })
    await press('Write with AI'); expect(text()).toContain('There is no website at example.com.'); expect(calls.list).toHaveLength(1)
    await act(async () => root.unmount()); document.body.innerHTML = ''; calls.list.length = 0
    await show(createElement(BusinessSettings), { website: 'example.com' }, false)
    await press('Write with AI'); expect(button('Connect an AI')).toBeDefined(); expect(calls.list).toEqual([])
  })
})

describe('the setup on a plain page', () => {
  const page = async (mine: Partial<typeof account> = {}, connected = true, at = '/setup') => { queryClient.setQueryData(['settings', 'setup'], { pending: true, pipeline: 'sales', pipelines: [{ key: 'sales', name: 'Sales', description: 'Leads', stages: [] }], connected: {} }); await show(createElement(SetupPage), mine, connected, at) }
  const wrong = () => [...document.querySelectorAll('[role=alert]')].map(e => e.textContent)
  it('cannot be skipped without an email', async () => {
    await page(); await press('Skip setup')
    expect(wrong()).toEqual(['Add your email to go on']); expect(document.activeElement!.id).toBe('setup-email'); expect(calls.list).toEqual([])
  })
  it('leads back to the email from any step', async () => {
    await page({}, true, '/setup?step=start'); await press('Skip setup')
    expect(wrong()).toEqual(['Add your email to go on']); expect(document.activeElement!.id).toBe('setup-email'); expect(calls.list).toEqual([])
  })
  it('keeps what was typed when one leaves to connect an AI, and does not go on to the next question', async () => {
    await page({ website: 'example.com' }, false, '/setup?step=about')
    await act(async () => { const box = document.querySelector('textarea')!; box.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'We keep books.'); box.dispatchEvent(new Event('input', { bubbles: true })); await rest(); box.blur(); await rest() })
    expect(calls.list).toEqual([{ path: '/account', body: { aboutBusiness: 'We keep books.' } }])
    await press('Write with AI'); await press('Connect an AI')
    expect(text()).not.toContain('How do you want to start?')
  })
  it('goes on with an email and a website, or with none', async () => {
    await page(); await press('Continue')
    expect(wrong()).toEqual(['Add your email to go on', 'Add your website, or say that you have none'])
    await type('setup-email', 'robin@example'); await press('Continue'); expect(wrong()[0]).toBe('That is not an email address')
    await type('setup-email', 'robin@example.com'); await act(async () => { document.querySelector<HTMLElement>('[role=checkbox]')!.click(); await rest() })
    expect(wrong()).toEqual([])
    await press('Continue')
    expect(calls.list).toEqual([{ path: '/account', body: { ownerEmail: 'robin@example.com' } }]); expect(text()).toContain('What should it keep track of?')
  })
  it('still knows after a reload that there is no website', async () => {
    await page({ ownerEmail: 'robin@example.com' }, true, '/setup?step=pipeline')
    await press('Back'); await press('Continue')
    expect(wrong()).toEqual([]); expect(text()).toContain('What should it keep track of?')
  })
  it('is where the bar above the other screens leads back to, at the same step', async () => {
    await page({ ownerEmail: 'robin@example.com' }, true, '/setup?step=connect')
    await act(async () => root.unmount()); document.body.innerHTML = ''
    await show(createElement(SetupBar))
    expect(document.querySelector('a')!.getAttribute('href')).toBe('/setup?step=connect')
  })
  it('has the move ready at the end when it should run at Cloudflare', async () => {
    queryClient.setQueryData(['prefs'], { opening: { host: 'cloudflare' } })
    const again = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
    await page({ ownerEmail: 'robin@example.com' }, true, '/setup?step=start'); await press('Skip setup')
    expect([calls.list.at(-1)!.path, hostNext.get()]).toEqual(['/setup/finish', 'cloudflare'])
    hostNext.set(null); again.mockRestore()
  })
})
