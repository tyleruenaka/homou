import { createHmac } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TABLES, type Env } from '../cloud/store.ts'
import { SHARE } from '../cloud/share.ts'
import { addUp, sourceOf, stats, VISIT_TABLES, visitOf, type Beacon } from '../cloud/visits.ts'
import page from '../cloud/worker.ts'
import { needsNotice, siteScript, type ScriptOptions } from '../shared/site-kit/script.ts'
import { db, forms } from '../server/db/index.ts'
import { setAccount } from '../server/lib/settings.ts'
import { connectCloud, publicPage } from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { forgetStats, formCounts, siteStats } from '../server/services/site-stats.ts'
import { addDay } from '../shared/metrics.ts'
import { FakeCloudflare, fakeD1 } from './cloud-fake.ts'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const NOON = Date.parse('2026-12-01T20:00:00Z'), MINUTE = 60_000, DAY = 86_400_000

type Who = { ip?: string; ua?: string; site?: string; headers?: Record<string, string>; method?: string; city?: string }
let env: Env & { DB: ReturnType<typeof fakeD1> }, jobs: Promise<unknown>[]
const signedFor = (site: string) => createHmac('sha256', 'sign-key').update(`site:${site}`).digest('base64url')
async function ask(url: string, init: RequestInit = {}) {
  const res = await page.fetch(new Request(url, init), env, { waitUntil: p => { jobs.push(p) } })
  await Promise.all(jobs.splice(0))
  return res
}
const beacon = (body: Beacon | string, { ip = '198.51.100.7', ua = CHROME, site = 'one', headers = {}, method = 'POST', city = 'São Paulo' }: Who = {}) => ask('https://acme.example/v', {
  method, headers: { 'user-agent': ua, 'x-homou-site': site, 'x-homou-key': signedFor(site), 'x-homou-visitor': encodeURIComponent(JSON.stringify({ ip, country: 'BR', region: 'São Paulo', city })), ...headers }, ...(method === 'POST' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
})
const view = (p: string, who?: Who, came: Beacon['came'] = {}) => beacon({ p, v: true, came }, who)
const table = (name: string) => env.DB.sqlite.prepare(`select * from ${name}`).all() as any[]
const push = (config: object) => ask('https://go.test.workers.dev/sync/push', { method: 'POST', headers: { authorization: 'Bearer sync-key' }, body: JSON.stringify({ config }) })

let day = 0
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON + day++ * DAY })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  env = { DB: fakeD1(), SYNC_KEY: 'sync-key', SIGN_KEY: 'sign-key' }
  jobs = []
  for (const sql of [...TABLES, ...VISIT_TABLES]) env.DB.sqlite.exec(sql)
  await push({ visits: { timezone: 'America/Los_Angeles', page: 'https://go.test.workers.dev' } })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

describe('counting visits', () => {
  it('makes one visit of several pages, and another one after a long break', async () => {
    expect((await view('/', {}, { referrer: 'www.google.com', tag: 'Spring' })).status).toBe(204)
    later(MINUTE)
    await beacon({ p: '/', s: 42 })
    await view('/pricing.html?x=1')
    await view('/')
    await beacon({ p: '/', g: ['call', 'call', 'nonsense'] })
    expect(table('visits')).toMatchObject([{ site: 'one', day: '2026-12-01', n: 1, views: 3, goals: 1, pages: '/\n/pricing', source: 'Google', tag: 'Spring', place: 'São Paulo', country: 'BR', device: 'Computer', browser: 'Chrome' }])
    expect(table('visit_pages')).toMatchObject([{ path: '/', views: 2, visits: 1, seconds: 42 }, { path: '/pricing', views: 1, visits: 1 }])
    expect(table('visit_goals')).toMatchObject([{ name: 'call', count: 1 }])
    later(31 * MINUTE)
    await view('/')
    expect(table('visits').map(v => v.n)).toEqual([1, 2])
  })
  it('never writes down who it was, and nobody is the same person on the next day', async () => {
    await view('/')
    const first = table('visits')[0].visitor
    expect(JSON.stringify([table('visits'), table('visit_salts')])).not.toContain('198.51.100.7')
    later(DAY)
    await view('/')
    const all = table('visits')
    expect(all).toHaveLength(2)
    expect(all.filter(v => v.visitor === first)).toHaveLength(1)
    expect(table('visit_salts')).toHaveLength(1)
  })
  it('keeps the sites apart, and counts nobody for a site that is not signed', async () => {
    await view('/')
    await view('/', { site: 'two' })
    await beacon({ p: '/', v: true }, { site: 'three', headers: { 'x-homou-key': signedFor('one') } })
    await beacon({ p: '/', v: true }, { headers: { 'x-homou-key': '' } })
    expect(table('visits').map(v => v.site)).toEqual(['one', 'two'])
    expect(new Set(table('visits').map(v => v.visitor)).size).toBe(2)
  })
  it('leaves out machines, looks ahead, other methods and broken messages', async () => {
    for (const ua of ['', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'curl/8.4.0', 'Mozilla/5.0 HeadlessChrome/120', 'facebookexternalhit/1.1']) await view('/', { ua })
    await view('/', { headers: { 'sec-purpose': 'prefetch;prerender' } })
    for (const body of ['', 'null', '[]', '{"p":5,"v":true}', '{"p":"//","g":"call"}', 'x'.repeat(5_000)]) expect((await beacon(body)).status).toBe(204)
    expect((await beacon('', { method: 'HEAD' })).status).toBe(405)
    expect((await beacon('', { method: 'GET' })).status).toBe(405)
    expect(table('visits')).toEqual([])
    await view('/', { ua: 'Mozilla/5.0 (Linux; Android 14; CUBOT KINGKONG) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' })
    expect(table('visits')).toMatchObject([{ device: 'Phone' }])
  })
  it('stops at its share of what the database may write in a day, and says on which day', async () => {
    env.DB.sqlite.prepare('insert into day_use values (?, ?, ?)').run(new Date().toISOString().slice(0, 10), 'visits', SHARE.visits[0] - 60)
    for (let i = 0; i < 80; i++) await view('/', { ip: `198.51.100.${i}` })
    expect(table('visits').length).toBeGreaterThan(10)
    expect(table('visits').length).toBeLessThan(40)
    expect((await stats(env, new URLSearchParams({ site: 'one', from: '2026-12-01', to: '2027-01-30' })) as { over: string[] }).over).toHaveLength(1)
  })
  it('adds a day up once it is over, with the same numbers as before, and lets go of what is older than 13 months', async () => {
    const put = env.DB.sqlite.prepare('insert into visit_pages values (?, ?, ?, 1, 1, 1)'), first = new Date(Date.now() - 8 * 3_600_000).toISOString().slice(0, 10)
    put.run('one', '2025-01-01', '/'); put.run('one', '2026-06-01', '/'); put.run('two', '2025-01-01', '/')
    await view('/', {}, { referrer: 'www.google.com', tag: 'Spring' })
    await beacon({ p: '/', s: 42 })
    await view('/about')
    await view('/', { ip: '203.0.113.5', ua: IPHONE, city: 'Austin' })
    const numbers = async () => { const { live: _, ...rest } = await stats(env, new URLSearchParams({ site: 'one', since: '2026-11-01', from: '2026-11-01', to: '2027-12-31' })) as Record<string, unknown>; return rest }, before = await numbers()
    expect([table('visits').length, table('visit_days').length]).toEqual([2, 0])
    expect(before).toMatchObject({ days: [{ day: first, visitors: 2, visits: 2, views: 3, seconds: 42, bounced: 1 }], sources: [{ name: 'Direct', visits: 1 }, { name: 'Google', visits: 1 }], tags: [{ name: 'Spring', visits: 1 }] })
    later(DAY)
    await addUp(env, 'one', new Date(Date.parse(first) + DAY).toISOString().slice(0, 10))
    expect([table('visits').length, table('visit_days').length]).toEqual([0, 1])
    expect(await numbers()).toEqual(before)
    await view('/', { ip: '203.0.113.5', ua: IPHONE, city: 'Austin' })
    expect(await numbers()).toMatchObject({ days: [{ day: first, visits: 2 }, { visits: 1 }], cities: [{ name: 'Austin', country: 'BR', visits: 2 }, { name: 'São Paulo', visits: 1 }] })
    expect(table('visit_pages').filter(p => p.day < '2026-11-01').map(p => [p.site, p.day])).toEqual([['one', '2026-06-01'], ['two', '2025-01-01']])
  })
  it('counts what happens to a form that is online, wherever it is shown', async () => {
    await push({ 'form:f1': { id: 'f1', content: { steps: [{ id: 'a', fields: [] }] } } })
    const form = (body: object) => ask('https://go.test.workers.dev/v', { method: 'POST', headers: { 'user-agent': IPHONE, 'cf-connecting-ip': '198.51.100.9' }, body: JSON.stringify(body) })
    await form({ f: 'f1', g: ['view'] })
    await form({ f: 'f1', g: ['start', 'step:a', 'step:a', 'step:made-up', 'wrong'] })
    await form({ f: 'f1', g: ['sent'], s: 31 })
    await form({ f: 'unknown', g: ['view'] })
    expect(Object.fromEntries(table('visit_goals').map(g => [`${g.site} ${g.name}`, g.count]))).toEqual({ 'form:f1 view': 1, 'form:f1 start': 1, 'form:f1 step:a': 1, 'form:f1 sent': 1, 'form:f1 seconds': 31 })
    expect(table('visits')).toEqual([])
  })
  it('adds everything up for the CRM, and only for the CRM', async () => {
    await view('/', {}, { source: 'newsletter', medium: 'email' })
    await view('/about')
    await view('/', { ip: '203.0.113.5', ua: IPHONE, city: '' }, { click: 'gclid=abc' })
    const today = new Date(Date.now() - 8 * 3_600_000).toISOString().slice(0, 10), path = `/sync/stats?site=one&since=2026-11-01&from=${today}&to=${today}`
    expect((await ask(`https://go.test.workers.dev${path}`)).status).toBe(401)
    const a = await (await ask(`https://go.test.workers.dev${path}`, { headers: { authorization: 'Bearer sync-key' } })).json() as Record<string, any>
    expect(a.days).toMatchObject([{ day: today, visitors: 2, visits: 2, views: 3, bounced: 1 }])
    expect(a.sources).toEqual([{ name: 'Google ads', visits: 1 }, { name: 'Newsletter', visits: 1 }])
    expect(a.pages).toMatchObject([{ name: '/', visits: 2 }, { name: '/about', visits: 1 }])
    expect(a.cities).toEqual([{ name: 'São Paulo', country: 'BR', visits: 1 }])
    expect(a.live).toHaveLength(2)
    later(6 * MINUTE)
    expect(((await stats(env, new URLSearchParams({ site: 'one' }))) as { live: unknown[] }).live).toEqual([])
  })
})

describe('where they come from', () => {
  const from = (came: Beacon['came'], ua?: string) => { const { source, medium } = sourceOf(came!, ua); return `${source}, ${medium}` }
  it('is named the way people know it', () => {
    expect(from({})).toBe('Direct, direct')
    expect(from({ referrer: 'www.google.co.uk' })).toBe('Google, search')
    expect(from({ referrer: 'l.facebook.com' })).toBe('Facebook, social')
    expect(from({ referrer: 't.co' })).toBe('X, social')
    expect(from({ referrer: 'chatgpt.com', source: 'chatgpt.com' })).toBe('ChatGPT, ai')
    expect(from({ referrer: 'gemini.google.com' })).toBe('Gemini, ai')
    expect(from({ referrer: 'mail.google.com' })).toBe('Email, email')
    expect(from({ source: 'mailchimp', medium: 'email' })).toBe('Newsletter, email')
    expect(from({ referrer: 'www.friend.example' })).toBe('friend.example, link')
    expect(from({ source: 'Flyer March' })).toBe('Flyer March, link')
    expect(from({}, `${IPHONE} Instagram 300.0`)).toBe('Instagram, social')
  })
  it('tells ads from everything else, and a link shared on Facebook is no ad', () => {
    expect(from({ referrer: 'www.google.com', click: 'gclid=1' })).toBe('Google ads, ad')
    expect(from({ click: 'msclkid=1' })).toBe('Bing ads, ad')
    expect(from({ source: 'fb', medium: 'paid_social' })).toBe('Facebook ads, paid_social')
    expect(from({ source: 'google', medium: 'cpc' })).toBe('Google ads, cpc')
    expect(from({ click: 'fbclid=1' })).toBe('Facebook, social')
  })
  it('goes along with a form', () => {
    const request = new Request('https://acme.example/f/1', { headers: { 'user-agent': IPHONE, 'x-homou-visitor': encodeURIComponent(JSON.stringify({ ip: '198.51.100.7', country: 'US', region: 'Texas', city: 'Austin' })) } })
    expect(visitOf(request, { page: 'https://acme.example/contact?email=name@example.com', landing: '/', click: 'gclid=abc', tag: 'Spring', pages: 3 })).toEqual({ page: 'https://acme.example/contact', landing: '/', referrer: '', source: 'Google ads', medium: 'ad', tag: 'Spring', term: '', content: '', click: 'gclid=abc', country: 'US', city: 'Austin', device: 'Phone', pages: 3 })
    expect(visitOf(request, 'x')).toBeNull()
  })
})

describe('what the public page does for sites and domains', () => {
  it('leads a domain on to another one', async () => {
    await push({ forwards: { 'old.example': { to: 'https://new.example', keepPath: true }, 'short.example': { to: 'https://new.example/offer', keepPath: false }, 'loop.example': { to: 'https://loop.example/a', keepPath: true } } })
    const to = async (url: string) => { const res = await ask(url); return [res.status, res.headers.get('location')] }
    expect(await to('https://old.example/a/b?c=d')).toEqual([301, 'https://new.example/a/b?c=d'])
    expect(await to('https://www.old.example/')).toEqual([301, 'https://new.example/'])
    expect(await to('https://short.example/a?b=c')).toEqual([301, 'https://new.example/offer'])
    expect((await to('https://loop.example/a'))[0]).toBe(404)
    expect((await to('https://other.example/a'))[0]).toBe(404)
    expect((await to('https://old.workers.dev/a'))[0]).toBe(404)
  })
  it('sends the chat and booking pages of a site to the public page itself', async () => {
    const site = { 'x-homou-site': 'one', 'x-homou-key': signedFor('one') }
    const res = await ask('https://acme.example/b/call/embed.js?theme=dark', { headers: site })
    expect([res.status, res.headers.get('location')]).toEqual([302, 'https://go.test.workers.dev/b/call/embed.js?theme=dark'])
    expect((await ask('https://acme.example/sync/pull', { headers: { ...site, 'x-homou-key': 'x' } })).status).toBe(401)
  })
})

describe('what the CRM shows of it', () => {
  let fake: FakeCloudflare
  const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const went = (body: object, ip = '198.51.100.7') => {
    const { url, signKey } = publicPage()!
    return fake.visit(`${url}/v`, { method: 'POST', body: JSON.stringify(body), ua: IPHONE, ip, headers: { 'x-homou-site': 'one', 'x-homou-key': createHmac('sha256', signKey).update('site:one').digest('base64url'), 'x-homou-visitor': encodeURIComponent(JSON.stringify({ ip, country: 'DE', region: 'Bayern', city: 'München' })) } })
  }
  beforeAll(async () => {
    fake = await new FakeCloudflare().start()
    useFakeCloudflare(fake.url)
    Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 })
    setAccount({ businessName: 'Acme', timezone: 'America/Los_Angeles' })
    db.insert(forms).values({ id: 'f1', name: 'Contact', kind: 'form', content: {} as never, settings: {} as never }).run()
  })
  beforeEach(() => { vi.useRealTimers(); forgetStats(); fake.trouble = null })
  afterAll(() => { fake.stop() })

  it('says what is missing, and asks for real dates', async () => {
    await expect(siteStats('one', TODAY, TODAY)).rejects.toMatchObject({ code: 'not_connected', data: 'websites' })
    await expect(siteStats('one', 'yesterday', TODAY)).rejects.toThrow('Pick a first and a last day')
  })
  it('puts it in words, day by day, next to the time before', async () => {
    await connectCloud(fake.addToken([fake.addAccount()]))
    const { url, signKey } = publicPage()!, there = await fake.visit(`${url}/b/call?embed=light`, { headers: { 'x-homou-site': 'one', 'x-homou-key': createHmac('sha256', signKey).update('site:one').digest('base64url') } })
    expect([there.status, there.headers.get('location')]).toEqual([302, `${url}/b/call?embed=light`])
    const store = fake.accounts.values().next().value!.databases.values().next().value!.d1.sqlite
    for (const id of ['f1', 'gone']) store.prepare('insert into docs values (?, ?)').run(`form:${id}`, JSON.stringify({ content: { steps: [] } }))
    await went({ p: '/', v: true, came: { referrer: 'www.google.com' } })
    await went({ p: '/', g: ['call', 'form:f1', 'form:gone', 'form:made-up'], s: 40 })
    await went({ p: '/about', v: true }, '203.0.113.9')
    const s = await siteStats('one', addDay(TODAY, -6), TODAY)
    expect(s).toMatchObject({ visitors: 2, visits: 2, views: 2, seconds: 20, bounce: 0.5, goals: 3, now: 2, before: { visitors: 0, visits: 0, bounce: 0 } })
    expect(s.days).toHaveLength(7)
    expect(s.days.at(-1)).toEqual({ day: TODAY, visitors: 2, views: 2, goals: 3 })
    expect(s.countries).toEqual([{ name: 'Germany', visits: 2, share: 1 }])
    expect(s.cities[0].name).toBe('München, Germany')
    expect(s.goalList).toEqual(expect.arrayContaining([{ name: 'Clicked to call you', count: 1 }, { name: 'Sent the form "Contact"', count: 1, to: '/forms/f1' }, { name: 'Sent a form you deleted', count: 1 }]))
    expect(s.live).toContainEqual(expect.objectContaining({ page: '/about', source: 'Direct', place: 'München, Germany', device: 'Phone' }))
    expect((await siteStats('one', addDay(TODAY, -13), addDay(TODAY, -7))).before.visits).toBe(0)
    expect((await siteStats('one', addDay(TODAY, -5_000), TODAY)).days).toHaveLength(396)
    expect(await formCounts('f1', TODAY, TODAY)).toEqual({})
    store.prepare("update visits set day = ? where page = '/about'").run(addDay(TODAY, -380))
    forgetStats()
    expect((await siteStats('one', addDay(TODAY, -364), TODAY)).before.visits).toBe(0)
    expect((await siteStats('one', addDay(TODAY, -100), TODAY)).visits).toBe(1)
  })
  it('remembers an answer for a minute, and says in plain words when Cloudflare is away', async () => {
    await siteStats('one', TODAY, TODAY)
    fake.trouble = () => 'drop'
    expect((await siteStats('one', TODAY, TODAY)).visits).toBe(1)
    forgetStats()
    await expect(siteStats('one', TODAY, TODAY)).rejects.toThrow('Could not reach your page at Cloudflare')
    fake.trouble = () => 429
    await expect(siteStats('one', TODAY, TODAY)).rejects.toThrow("Cloudflare's free limit for today is used up")
  })
})

describe('the script on every site', () => {
  const OPTIONS: ScriptOptions = { api: '/_homou', site: 'one', stats: true, cookies: false, ids: { googleAnalytics: '', tagManager: '', metaPixel: '' } }
  function open(html: string, { url = 'https://acme.example/', referrer = 'https://www.google.com/', ...opts }: Partial<ScriptOptions> & { url?: string; referrer?: string } = {}, before?: (w: any) => void, wire: string | null = null) {
    const sent: any[] = [], dom = new JSDOM(`<!doctype html><html><head></head><body>${html}</body></html>`, { url, referrer, runScripts: 'outside-only', pretendToBeVisual: true, beforeParse(w) {
      Object.assign(w, { matchMedia: () => ({ matches: false }) })
      Object.assign(w.HTMLDialogElement.prototype, { showModal(this: HTMLDialogElement) { this.setAttribute('open', '') }, close(this: HTMLDialogElement) { this.removeAttribute('open') } })
      Object.assign(w.Element.prototype, { scrollIntoView() {} })
      Object.defineProperty(w.navigator, 'sendBeacon', { configurable: true, value: (to: string, body: string) => { sent.push({ to, ...JSON.parse(body) }); return true } })
      before?.(w)
    } })
    dom.window.eval(siteScript({ ...OPTIONS, ...opts }, wire))
    const click = (selector: string) => dom.window.document.querySelector(selector)!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }))
    return { dom, sent, click, w: dom.window as any, d: dom.window.document }
  }
  const ready = () => new Promise(go => setTimeout(go, 20))
  const hidden = (w: any, on: boolean) => { Object.defineProperty(w.document, 'visibilityState', { value: on ? 'hidden' : 'visible', configurable: true }); w.document.dispatchEvent(new w.Event('visibilitychange')) }

  it('is small, needs nothing from outside and leaves one name behind', async () => {
    const code = siteScript(OPTIONS)
    expect(code.length).toBeLessThan(12_000)
    expect(code).not.toMatch(/\/\*|^\s*\/\//m)
    const before = Object.keys(new JSDOM('', { runScripts: 'outside-only', pretendToBeVisual: true }).window), { w } = open('')
    await ready()
    expect(Object.keys(w).filter(k => !before.includes(k) && k !== 'matchMedia')).toEqual(['__homou'])
  })
  it('tells once where they came from, how long they looked and what they did', async () => {
    vi.useRealTimers()
    const { sent, click, w } = open('<a id="tel" href="tel:+14155550123">Call</a><a id="mail" href="mailto:name@example.com">Write</a>', { url: 'https://acme.example/a?utm_campaign=Spring&gclid=abc' })
    await ready()
    expect(sent).toMatchObject([{ to: '/_homou/v', p: '/a', v: true, came: { landing: '/a', referrer: 'www.google.com', tag: 'Spring', click: 'gclid=abc', pages: 1 } }])
    click('#tel'); click('#tel'); click('#mail')
    expect(sent.slice(1).map(s => s.g)).toEqual([['call'], ['email']])
    const now = w.Date.now
    w.Date.now = () => now() + 30_000
    hidden(w, true)
    expect(sent.at(-1)).toMatchObject({ p: '/a', s: 30 })
    w.Date.now = () => now() + 90_000
    hidden(w, false)
    w.Date.now = () => now() + 990_000
    hidden(w, true)
    expect(sent.at(-1)).toMatchObject({ s: 60 })
    expect(JSON.parse(w.sessionStorage.getItem('homou'))).toMatchObject({ landing: '/a', pages: 1 })
    expect(w.document.cookie + w.localStorage.length).toBe('0')
  })
  it('keeps where they came from on the next page', async () => {
    const { sent } = open('', { url: 'https://acme.example/b', referrer: 'https://acme.example/a' }, w => w.sessionStorage.setItem('homou', JSON.stringify({ landing: '/a', referrer: 'www.google.com', source: '', medium: '', tag: '', term: '', content: '', click: '', pages: 1 })))
    await ready()
    expect(sent[0].came).toMatchObject({ landing: '/a', referrer: 'www.google.com', pages: 2 })
  })
  it('counts nothing when statistics are off', async () => {
    const { sent, click } = open('<a href="tel:1">Call</a>', { stats: false })
    await ready()
    click('a')
    expect(sent).toEqual([])
  })
  it('opens a form in a window, and keeps what was typed', async () => {
    const wired = 'function(root){(window.wired=window.wired||[]).push(root.nodeName)}'
    const { click, d, w } = open('<a id="go" href="#form-f1">Ask</a><template data-form="f1"><h2>Get a quote</h2><form><input name="name"></form></template>', {}, undefined, wired)
    await ready()
    click('#go')
    const box = d.querySelector('dialog')!
    expect([box.open, box.getAttribute('aria-label'), d.activeElement!.getAttribute('name')]).toEqual([true, 'Get a quote', 'name'])
    expect(w.wired).toEqual(['#document', 'DIV'])
    box.querySelector('input')!.value = 'Robin'
    click('.homou-close')
    expect(box.open).toBe(false)
    click('#go')
    expect([d.querySelectorAll('dialog').length, box.querySelector('input')!.value]).toEqual([1, 'Robin'])
  })
  it('opens a form that is not on the page in a frame, and hears when it was sent or a time was booked', async () => {
    const { d, w, sent } = open('<iframe id="booking" class="homou-frame w-full"></iframe><iframe id="other"></iframe>', { url: 'https://acme.example/#form-f2' })
    await ready()
    const frame = d.querySelector<HTMLIFrameElement>('dialog .homou-frame')!
    expect(frame.getAttribute('src')).toBe('/_homou/f/f2?embed=light&homou_page=https%3A%2F%2Facme.example%2F')
    const says = (homou: object, source: Window | null) => w.dispatchEvent(new w.MessageEvent('message', { data: { homou }, source }))
    says({ height: 333 }, frame.contentWindow)
    says({ form: 'f2', what: 'sent' }, frame.contentWindow)
    says({ booked: true }, d.querySelector<HTMLIFrameElement>('#booking')!.contentWindow)
    says({ booked: true }, w)
    says({ height: 444 }, d.querySelector<HTMLIFrameElement>('#booking')!.contentWindow)
    says({ height: 555 }, d.querySelector<HTMLIFrameElement>('#other')!.contentWindow)
    expect([frame, ...d.querySelectorAll('iframe')].map(f => f.style.height).slice(0, 3)).toEqual(['333px', '444px', ''])
    expect(sent.slice(1).map(s => s.g)).toEqual([['form:f2'], ['book']])
  })
  it('opens the chat that is on the page', async () => {
    const { click, d, sent } = open('<a href="#chat">Chat</a><script src="https://go.test.workers.dev/w.js"></script>')
    await ready()
    const host = d.createElement('crm-chat'), root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<button class="open" aria-expanded="false"></button>'
    root.querySelector('button')!.addEventListener('click', e => (e.target as Element).setAttribute('aria-expanded', 'true'))
    d.documentElement.append(host)
    click('a')
    expect(root.querySelector('button')!.getAttribute('aria-expanded')).toBe('true')
    expect(sent.at(-1).g).toEqual(['chat'])
  })
  it('loads Google and Meta only after a yes, and remembers a no', async () => {
    const ids = { googleAnalytics: 'G-EXAMPLE1', tagManager: 'GTM-EXAMPLE', metaPixel: '1234567890' }, loaded = (d: Document) => [...d.querySelectorAll('script[src]')].map(s => new URL((s as HTMLScriptElement).src).pathname)
    const no = open('<a href="/privacy">Privacy</a>', { cookies: true, ids })
    await ready()
    expect(no.d.querySelector('.homou-cookies a')!.getAttribute('href')).toBe('https://acme.example/privacy')
    expect(loaded(no.d)).toEqual([])
    no.click('.homou-cookies button')
    expect([no.d.querySelector('.homou-cookies'), loaded(no.d), no.w.localStorage.getItem('homou-cookies')]).toEqual([null, [], 'no'])
    const yes = open('', { cookies: true, ids })
    await ready()
    yes.click('.homou-cookies button:last-child')
    expect(loaded(yes.d)).toEqual(['/gtag/js', '/gtm.js', '/en_US/fbevents.js'])
    expect(yes.w.fbq.queue.map((q: ArrayLike<unknown>) => q[0])).toEqual(['init', 'track'])
    const told = open('', { cookies: true, ids }, w => w.localStorage.setItem('homou-cookies', 'no'))
    await ready()
    expect([told.d.querySelector('.homou-cookies'), loaded(told.d)]).toEqual([null, []])
    const asked = open('', { cookies: false, ids: { ...ids, googleAnalytics: 'x"><script>' } }, w => Object.defineProperty(w.navigator, 'globalPrivacyControl', { value: true }))
    await ready()
    expect(loaded(asked.d)).toEqual([])
  })
  it('never breaks a page', async () => {
    const { w, d } = open('<p>Hello</p>', {}, w => {
      for (const name of ['sessionStorage', 'localStorage']) Object.defineProperty(w, name, { get() { throw new Error('denied') } })
      Object.defineProperty(w.navigator, 'sendBeacon', { value: () => { throw new Error('denied') } })
    }, 'function(){throw new Error("broken")}')
    await ready()
    expect([w.__homou, d.body.textContent]).toEqual([1, 'Hello'])
  })
  it('asks only when there is something to ask', () => {
    const none = { googleAnalytics: '', tagManager: '', metaPixel: '' }
    expect([needsNotice({ cookieNotice: 'auto', ...none }), needsNotice({ cookieNotice: 'auto', ...none, metaPixel: '1' }), needsNotice({ cookieNotice: 'off', ...none, metaPixel: '1' }), needsNotice({ cookieNotice: 'on', ...none })]).toEqual([false, true, false, true])
  })
})
