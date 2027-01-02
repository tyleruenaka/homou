// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_THEME } from '../shared/site-kit/theme'
import { templateOf } from '../shared/site-kit/templates'
import { DEFAULT_PAGE_SETTINGS, DEFAULT_SITE_SETTINGS, type CheckItem, type SiteView, type SiteVersion, type SiteWish } from '../shared/sites'
import { queryClient } from '../web/src/lib/queries'

const ME = { id: 'owner', name: 'Robin Reed', role: 'owner', sees: 'all', rights: { setup: true }, alone: true, todo: [], team: [] }
const PERSON = { name: 'Robin Reed', organization: 'Acme', email: 'name@example.com', phone: '+14155550123', street: '12 Main St', city: 'Austin', state: 'TX', postal: '78701', country: 'US' }
const offer = (firstCents: number) => ({ name: 'acme-example.com', free: true, firstCents, renewCents: 1252, currency: 'USD' })
const site = (more: Partial<SiteView> = {}): SiteView => ({ id: 's', name: 'Acme', theme: DEFAULT_THEME, header: '', footer: '', settings: DEFAULT_SITE_SETTINGS, live: null, createdAt: 1, updatedAt: 1, url: null, changed: false, pages: [], files: [], facts: { name: 'Acme', legal: 'Acme', phone: '', email: '', address: '', year: '2026' }, hosts: [], ...more })
const LIVE = { at: 1, versionId: 'v', worker: 'w', workerId: 'w', url: 'https://acme.example.workers.dev', hash: 'h', files: 3 }

let root: Root, sent: { method: string; url: string; body: any }[] = [], answers: Record<string, () => Response> = {}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } })
  Object.assign(Element.prototype, { scrollIntoView() {}, scrollTo() {}, hasPointerCapture: () => false, releasePointerCapture() {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  answers = {
    'GET /api/connections': () => Response.json({ phone: { number: null }, ai: {}, google: {} }), 'GET /api/phone/registration': () => Response.json({ sent: { campaign: true }, way: {} }), 'GET /api/connections/needs': () => Response.json({ cloud: 'on' }), 'GET /api/sites': () => Response.json([]), 'GET /api/domains/person': () => Response.json(PERSON), 'GET /api/domains/search': () => Response.json([offer(995), { ...offer(0), name: 'taken-example.com', free: false, why: 'Taken' }]), 'POST /api/domains/check': () => Response.json([offer(995)]),
    'GET /api/domains': () => Response.json({ connected: true, rights: { dns: true, buy: true }, accountUrl: { card: 'https://dash.example.com/card', contact: '', token: '' }, domains: [] }),
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.split('?')[0]
    if (method !== 'GET') sent.push({ method, url, body: init.body ? JSON.parse(init.body as string) : undefined })
    return answers[`${method} ${path}`]?.() ?? Response.json(path === '/api/me' ? ME : path === '/api/account' ? { businessName: 'Acme' } : [])
  })
})
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; queryClient.clear(); sent = []; vi.unstubAllGlobals(); vi.restoreAllMocks() })
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent!).trim() === name)
const see = (name: string) => vi.waitFor(() => { const found = button(name); expect(found, name).toBeTruthy(); return found! }, 20_000)
const click = async (name: string) => { const found = await see(name); await act(async () => found.click()) }
const type = (box: HTMLInputElement, text: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text); box.dispatchEvent(new Event('input', { bubbles: true })) })
const to = (url: string) => sent.filter(s => s.url === url)
async function show(screen: ReactElement, at = '/') {
  queryClient.setQueryData(['me'], ME)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(MemoryRouter, { initialEntries: [at] }, screen))))
}

describe('buying a domain', () => {
  const buying = async () => { const { DomainWindows } = await import('../web/src/features/sites/buy-domain'); await show(createElement(DomainWindows), '/sites?tab=domains&add=buy&name=acme-example.com') }
  it('sends exactly what was on screen, and nothing before the click', async () => {
    answers['POST /api/domains/buy'] = () => Response.json({ id: 'd', host: 'acme-example.com', use: { kind: 'none' }, www: false, state: 'buying', text: 'Buying', nameservers: [], bought: null, inUse: null }, { status: 201 })
    await buying()
    await see('Buy acme-example.com for $9.95')
    expect(document.body.textContent).toContain('$12.52 a year')
    expect(document.body.textContent).toContain('the money does not come back')
    expect(to('/api/domains/buy')).toEqual([])
    await click('Buy acme-example.com for $9.95')
    expect(to('/api/domains/buy').map(s => s.body)).toEqual([{ name: 'acme-example.com', years: 1, autoRenew: true, person: PERSON, firstCents: 995, renewCents: 1252, currency: 'USD', siteId: null }])
  })
  it('asks again with the new price when it has changed', async () => {
    answers['POST /api/domains/buy'] = () => Response.json({ error: 'The price of acme-example.com has changed.', code: 'price_changed', data: offer(2100) }, { status: 409 })
    await buying()
    await click('Buy acme-example.com for $9.95')
    await see('Buy acme-example.com for $21')
    expect(document.querySelector('[role=alert]')!.textContent).toContain('has changed')
    expect(to('/api/domains/buy')).toHaveLength(1)
  })
  it('leads to the card when there is none', async () => {
    answers['POST /api/domains/buy'] = () => Response.json({ error: 'Your Cloudflare account has no card that works.', code: 'no_card', data: { link: 'https://dash.example.com/pay' } }, { status: 409 })
    await buying()
    await click('Buy acme-example.com for $9.95')
    await vi.waitFor(() => expect(document.querySelector('[role=alert] a')?.getAttribute('href')).toBe('https://dash.example.com/pay'))
  })
  it('says what is missing instead of standing there grey, and buys nothing until it is there', async () => {
    answers['GET /api/domains/person'] = () => Response.json({ ...PERSON, street: '', city: '' })
    answers['GET /api/account'] = () => Response.json({ businessName: 'Acme', address: '12 Main St', website: 'https://acme.example', ownerPhone: '(415) 555-0123' })
    await buying()
    await click('Buy acme-example.com for $9.95')
    expect(document.querySelector('[role=alert]')!.textContent).toBe('Still missing: a city.')
    expect([...document.querySelectorAll<HTMLInputElement>('input[aria-invalid=true]')].map(i => i.labels![0].textContent)).toEqual(['City'])
    expect([...document.querySelectorAll('input')].find(i => i.labels?.[0]?.textContent === 'Street and number')!.value).toBe('12 Main St')
    expect(to('/api/domains/buy')).toEqual([])
  })
  it('puts what was typed for it on the website too, only when asked', async () => {
    answers['GET /api/sites'] = () => Response.json([{ id: 's', name: 'Acme', live: null, url: null, pages: 1, changed: true }])
    answers['GET /api/account'] = () => Response.json({ businessName: 'Acme', address: '', website: '', ownerPhone: '' })
    answers['POST /api/domains/buy'] = () => Response.json({ id: 'd', host: 'acme-example.com', use: { kind: 'site', siteId: 's' }, www: false, state: 'buying', text: 'Buying', nameservers: [], bought: null, inUse: null }, { status: 201 })
    const news = () => to('/api/account').map(s => s.body)
    await buying()
    await click('Buy acme-example.com for $9.95')
    expect(news()).toEqual([{ website: 'https://acme-example.com' }])
    await act(async () => root.unmount()); sent = []; queryClient.clear()
    await buying()
    await see('Buy acme-example.com for $9.95')
    expect(document.body.textContent).toContain('Use this address and phone number on my website too')
    await act(async () => document.querySelector<HTMLElement>('[role=checkbox]')!.click())
    await click('Buy acme-example.com for $9.95')
    expect(news()).toEqual([{ address: '12 Main St, Austin, TX 78701', ownerPhone: PERSON.phone }, { website: 'https://acme-example.com' }])
  })
})

it.each([[false, ['Open your tokens at Cloudflare', 'Click the pencil next to "Account policy"', 'Click the pencil next to "Zone policy"', 'Choose "Continue to summary", then "Update token"']], [true, ['Open your tokens at Cloudflare', 'Click the pencil next to "Account policy"', 'Choose "Continue to summary", then "Update token"']]])('says what to tick at Cloudflare before it can buy, and nothing that is ticked already (%s)', async (dns, steps) => {
  answers['GET /api/domains'] = () => Response.json({ connected: true, rights: { dns, buy: false }, accountUrl: { card: 'https://dash.example.com/card', contact: 'https://dash.example.com/contact', token: '' }, domains: [] })
  const { DomainWindows } = await import('../web/src/features/sites/buy-domain')
  await show(createElement(DomainWindows), '/sites?tab=domains&add=buy')
  await vi.waitFor(() => expect([...document.querySelectorAll('ol > li p.font-medium')].map(p => p.textContent)).toEqual(steps))
  expect(document.querySelector('a[href="https://dash.example.com/contact"]')).toBeTruthy()
})

it('forwards to the website by itself, says that it takes the place of what is there, and does not ask again', async () => {
  const row = { id: 'main', host: 'acme-example.com', use: { kind: 'site', siteId: 's' }, www: true, state: 'on', text: '', nameservers: [], bought: null, inUse: null }, old = { ...row, id: 'old', host: 'old-example.com', use: { kind: 'none' }, www: false }
  answers['GET /api/domains'] = () => Response.json({ connected: true, rights: { dns: true, buy: true }, accountUrl: { card: '', contact: '', token: '' }, domains: [row] })
  answers['POST /api/domains'] = () => Response.json(old, { status: 201 })
  answers['PATCH /api/domains/old'] = () => Response.json(old)
  const { DomainWindows } = await import('../web/src/features/sites/buy-domain')
  await show(createElement(DomainWindows), '/sites?tab=domains&add=forward')
  const from = await vi.waitFor(() => { const found = document.querySelector<HTMLInputElement>('[placeholder="old-example.com"]'); expect(found).toBeTruthy(); return found! })
  expect(document.querySelector<HTMLInputElement>('[placeholder="example.com"]')!.value).toBe('www.acme-example.com')
  await type(from, 'https://www.old-example.com/')
  expect(document.body.textContent).toContain('If there is a website at old-example.com now, this takes its place. Email there keeps working.')
  await click('Forward it')
  await vi.waitFor(() => expect(to('/api/domains/old').map(s => s.body)).toEqual([{ use: { kind: 'forward', to: 'www.acme-example.com', keepPath: true }, replace: true }]))
})

describe('publishing', () => {
  const STOP: CheckItem = { key: 'empty', level: 'stop', title: 'The home page is empty', text: 'Add a section to it first.' }
  const open = async (view: SiteView) => { const { PublishButton } = await import('../web/src/features/sites/publish'); await show(createElement(PublishButton, { site: view })) }
  const inWindow = (name: string) => vi.waitFor(() => { const found = [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(b => b.textContent!.trim() === name); expect(found, name).toBeTruthy(); return found! })
  it('waits while something has to be fixed first', async () => {
    answers['GET /api/sites/s/check'] = () => Response.json([STOP])
    await open(site())
    await click('Publish')
    await vi.waitFor(() => expect(document.body.textContent).toContain(STOP.title))
    expect((await inWindow('Publish')).disabled).toBe(true)
  })
  it('puts it online with one click when only small things are left', async () => {
    answers['GET /api/sites/s/check'] = () => Response.json([{ ...STOP, level: 'warn' }])
    answers['POST /api/sites/s/publish'] = () => Response.json(site({ live: LIVE, url: LIVE.url }))
    await open(site())
    await click('Publish')
    await vi.waitFor(async () => expect((await inWindow('Publish')).disabled).toBe(false))
    await act(async () => (await inWindow('Publish')).click())
    await vi.waitFor(() => expect(to('/api/sites/s/publish')).toHaveLength(1))
  })
  it('sends changes right away once it is online, and says so when there are none', async () => {
    answers['POST /api/sites/s/publish'] = () => Response.json(site({ live: LIVE, url: LIVE.url }))
    await open(site({ live: LIVE, url: LIVE.url, changed: true }))
    await click('Publish changes')
    expect(to('/api/sites/s/publish')).toHaveLength(1)
    await act(async () => root.unmount())
    await open(site({ live: LIVE, url: LIVE.url }))
    await see('Online')
    expect(button('Publish')).toBeUndefined()
  })
})

it('never shows the pages of today as an older version', async () => {
  const { HistoryDialog } = await import('../web/src/features/sites/history'), VERSION: SiteVersion = { id: 'v', siteId: 's', name: '', why: 'published', createdAt: 1, live: true }
  answers['GET /api/sites/s/versions'] = () => Response.json([VERSION])
  answers['POST /api/sites/s/preview'] = () => Response.json({ url: '/site-preview/now/' })
  await show(createElement(HistoryDialog, { site: site(), open: true, onOpenChange: () => {} }))
  await vi.waitFor(() => expect(to('/api/sites/s/preview')).toHaveLength(1))
  await vi.waitFor(() => expect(document.body.textContent).toContain('Undo brings back what you have now'))
  expect(document.querySelector('iframe')).toBeNull()
})

it('takes the domain you have as your website in the details, when none is there yet', async () => {
  const row = { id: 'd', host: 'acme-example.com', use: { kind: 'site', siteId: 's' }, www: false, state: 'idle', text: '', nameservers: [], bought: null, inUse: null }
  answers['GET /api/account'] = () => Response.json({ businessName: 'Acme', website: '' })
  answers['GET /api/sites'] = () => Response.json([{ id: 's', name: 'Acme', live: null, url: null, pages: 1, changed: true }])
  answers['POST /api/domains'] = answers['PATCH /api/domains/d'] = () => Response.json(row)
  const { DomainWindows } = await import('../web/src/features/sites/buy-domain'), { useAccount } = await import('../web/src/lib/queries'), Known = () => { useAccount(); return null }
  await show(createElement('div', null, createElement(Known), createElement(DomainWindows)), '/sites?tab=domains&add=own&site=s')
  await type(await vi.waitFor(() => { const found = document.querySelector<HTMLInputElement>('[placeholder="example.com"]'); expect(found).toBeTruthy(); return found! }), 'acme-example.com')
  await click('Go on')
  await vi.waitFor(() => expect(to('/api/account').map(s => s.body)).toEqual([{ website: 'https://acme-example.com' }]))
  expect(to('/api/domains/d')[0].body).toEqual({ use: { kind: 'site', siteId: 's' }, replace: true })
})

describe('what the publish window says', () => {
  const page = (html: string): SiteView['pages'][number] => ({ id: 'p', siteId: 's', path: '/', name: 'Home', html, settings: DEFAULT_PAGE_SETTINGS, position: 0, updatedAt: 1 })
  const open = async (view: SiteView, button: string) => { const { PublishButton } = await import('../web/src/features/sites/publish'), { ConfirmProvider } = await import('../web/src/components/app/confirm'), { Toaster } = await import('../web/src/components/ui/sonner'); await show(createElement(ConfirmProvider, null, createElement(PublishButton, { site: view }), createElement(Toaster))); await click(button) }
  const said = (text: string) => vi.waitFor(() => expect(document.body.textContent).toContain(text))
  it('names what visitors will not see, shows what matters and folds the rest away', async () => {
    answers['GET /api/sites/s/check'] = () => Response.json([{ key: 'fill:p', level: 'warn', title: 'Something is still missing on "Home"', text: '' }, { key: 'examples', level: 'warn', title: 'Home still has example text', text: '' }, { key: 'pictures', level: 'warn', title: 'Home still has stand-in pictures', text: '' }])
    await open(site({ pages: [page('<section data-section="services"><ul data-slot="items"><li data-slot="item"><h3 data-slot="title">Bread</h3><p data-slot="price">$00</p></li></ul></section>')] }), 'Publish')
    await said('One place is not shown to visitors until you fill it in: prices.')
    expect(document.querySelector('a[href="/sites/s?walk=1"]')!.textContent).toBe('Fill it in')
    await said('Home still has example text')
    expect(document.body.textContent).toContain('1 more thing you could improve')
    expect(document.body.textContent).not.toMatch(/stand-in pictures|Something is still missing/)
  })
  it('shows the free address before it is taken, and takes another one', async () => {
    answers['GET /api/sites/s/check'] = () => Response.json([])
    answers['GET /api/cloud/status'] = () => Response.json({ connected: true, url: 'https://go.acme.workers.dev' })
    answers['GET /api/sites'] = () => Response.json([{ id: 'other', name: 'Other', live: { ...LIVE, worker: 'www' }, url: 'https://www.acme.workers.dev', pages: 1, changed: false }])
    answers['POST /api/sites/s/publish'] = () => Response.json(site({ live: LIVE, url: LIVE.url }))
    await open(site({ name: 'Acme Plumbing' }), 'Publish')
    await said('acme-plumbing.acme.workers.dev')
    await click('Change the address')
    await type(document.querySelector<HTMLInputElement>('[aria-label="First part of the address"]')!, 'Acme Pipes')
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(b => b.textContent === 'Publish')!.click())
    await vi.waitFor(() => expect(to('/api/sites/s/publish').map(s => s.body)).toEqual([{ name: 'acme-pipes' }]))
  })
  it('takes a website offline right there, with a way back', async () => {
    answers['GET /api/sites/s/check'] = () => Response.json([])
    answers['POST /api/sites/s/offline'] = () => Response.json(site())
    answers['POST /api/sites/s/publish'] = () => Response.json(site({ live: LIVE, url: LIVE.url }))
    await open(site({ live: LIVE, url: LIVE.url }), 'Online')
    await click('Take offline')
    await act(async () => (await vi.waitFor(() => { const sure = [...document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].find(b => b.textContent === 'Take offline'); expect(sure).toBeTruthy(); return sure! })).click())
    await vi.waitFor(() => expect(to('/api/sites/s/offline')).toHaveLength(1))
    await click('Put it back online')
    expect(to('/api/sites/s/publish')).toHaveLength(1)
  })
})

describe('the guided start', () => {
  const start = async (account: object) => {
    answers['GET /api/account'] = () => Response.json({ businessName: 'Acme', aboutBusiness: '', address: '', website: '', ownerPhone: '', ownerEmail: 'name@example.com', ...account })
    answers['GET /api/prefs/new_site'] = () => Response.json({ value: null })
    const { default: NewSite } = await import('../web/src/pages/new-site'), { SidebarProvider } = await import('../web/src/components/ui/sidebar')
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    await show(createElement(SidebarProvider, null, createElement(NewSite)), '/sites/new?step=2')
    return vi.waitFor(() => { const found = document.querySelector<HTMLInputElement>('input[type=tel]'); expect(found).toBeTruthy(); return found! }, 20_000)
  }
  const step = () => document.querySelector('[aria-current=step]')!.textContent
  it('asks for the number under "Call me", keeps it in the details, and stays while it is wrong', async () => {
    const box = await start({})
    expect(document.body.textContent).toContain('the button says "Write to us" instead')
    answers['PATCH /api/me'] = () => Response.json({ error: '"12" is not a valid phone number' }, { status: 400 })
    await type(box, '12')
    await click('Next')
    await vi.waitFor(() => expect(document.querySelector('[role=alert]')?.textContent).toContain('not a valid phone number'))
    expect(step()).toContain('What visitors do')
    answers['PATCH /api/me'] = () => Response.json(ME)
    await type(box, '4155550123')
    await click('Next')
    await vi.waitFor(() => expect(step()).toContain('What you offer'))
    expect(to('/api/me').at(-1)!.body).toEqual({ phone: '4155550123' })
  })
  it('asks for the address under "Come by"', async () => {
    await start({})
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role=radio]')].at(-1)!.click())
    await type(document.querySelector<HTMLInputElement>('[autocomplete=street-address]')!, '12 Main St, Austin, TX 78701')
    await click('Next')
    await vi.waitFor(() => expect(to('/api/account').map(s => s.body)).toEqual([{ address: '12 Main St, Austin, TX 78701' }]))
  })
})

it('says where a fix of the texting check landed: in the form, and online already', async () => {
  const { ScanView } = await import('../web/src/features/sites/scan'), { Toaster } = await import('../web/src/components/ui/sonner')
  answers['POST /api/sites/s/scan'] = () => Response.json({ url: '', siteId: 's', at: 1, pages: 1, ai: false, items: [{ key: 'boxes', group: 'form', state: 'fix', title: 'Nobody is asked about texts', why: 'They look for it.', code: '30925', canFix: true }] })
  answers['POST /api/sites/s/scan/fix'] = () => Response.json(site())
  answers['GET /api/forms'] = () => Response.json([{ id: 'f', name: 'Quote', live: true, sites: [{ id: 's', name: 'Acme' }] }, { id: 'g', name: 'Other', live: true, sites: [] }])
  await show(createElement('div', null, createElement(ScanView, { siteId: 's' }), createElement(Toaster)))
  await see('Fix it for me')
  expect(document.body.textContent).not.toContain('30925')
  await click('Fix it for me')
  await see('Open the form')
  expect(document.body.textContent).toContain('The boxes for texts are in your form now, also where it is online already. You can take them out there.')
  expect(document.body.textContent).not.toContain('history')
})

describe('the looks to pick from', () => {
  const WISH: SiteWish = { name: 'Acme Plumbing', about: 'We fix leaks and drains. Family business since 2009.', place: 'Austin', goal: 'quote', services: ['Leaks', 'Drains'], from: '', template: 'home-services' }
  it('show what was typed, as text and never as code', async () => {
    const { lookOf } = await import('../web/src/features/sites/look'), page = document.createElement('div')
    page.innerHTML = lookOf(templateOf('home-services')!, { ...WISH, services: ['Leaks', '<img src=x onerror=alert(1)>'] }, { ...site().facts, name: WISH.name }, false)
    expect(page.querySelector('h1')!.textContent).toBe('We fix leaks and drains in Austin')
    expect(page.querySelector('[data-section^=services]')!.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(page.querySelector('[onerror]')).toBeNull()
    expect(page.querySelector('[data-part=header] [data-slot=button]')!.textContent).toContain('Get a quote')
    expect(page.querySelector('form')).toBeTruthy()
  })
  it('start with the one for this kind of business', async () => {
    const { offersFor, tradeOf } = await import('../shared/site-kit/trades')
    expect([tradeOf('We are plumbers'), tradeOf('Yoga for beginners'), tradeOf('Family dentist'), tradeOf('Wedding photos'), tradeOf('Something else')].map(t => t?.template)).toEqual(['home-services', 'fitness', 'clinic', 'photographer', undefined])
    expect(offersFor('Something else').length).toBeGreaterThan(2)
    const { TEMPLATES } = await import('../shared/site-kit/templates')
    for (const about of ['plumber', 'barber', 'bakery', 'realtor', 'gym', 'dentist', 'lawyer', 'photographer', 'coach']) expect(TEMPLATES.map(t => t.key), about).toContain(tradeOf(about)!.template)
  })
})

it('"Go there" knows which section holds what is missing', async () => {
  const { whereIs } = await import('../web/src/features/sites/publish'), html = '<section><h1>Hello</h1><a href="/gone">See</a></section><section><div data-homou="form" data-id=""></div></section><section><img data-stand-in src="/_homou/pic/house.svg"></section>'
  const here = site({ pages: [{ id: 'p', siteId: 's', path: '/', name: 'Home', html, settings: DEFAULT_PAGE_SETTINGS, position: 0, updatedAt: 1 }] }), item = (key: string, pageId = 'p'): CheckItem => ({ key, level: 'warn', title: '', text: '', pageId })
  expect([item('form:'), item('pictures'), item('examples'), item('form:gone'), item('pictures', 'other'), item('link:/gone')].map(i => whereIs(i, here))).toEqual(['2', '3', undefined, undefined, undefined, '1'])
})
