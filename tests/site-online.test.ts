import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import { eq } from 'drizzle-orm'
import { JSDOM } from 'jsdom'
import { bookingHtml, type PageData } from '../cloud/booking-page.ts'
import { leadsTo } from '../cloud/site.ts'
import type { DomainOffer, DomainOrder, DomainRow, DomainsView } from '../shared/domains.ts'
import type { SiteView } from '../shared/sites.ts'
import { FakeCloudflare } from './cloud-fake.ts'

const { contacts, db, domains, formAnswers, notifications, siteVersions } = await import('../server/db/index.ts')
const { app } = await import('../server/app.ts')
const { runAs } = await import('../server/lib/bus.ts')
const { setAccount } = await import('../server/lib/settings.ts')
const cloud = await import('../server/providers/cloud.ts')
const { rightFor, timing, useFakeCloudflare } = await import('../server/providers/cloud-setup.ts')
const { addPage, createSite, facts, getSite, updatePage, updateSite, uploadTo } = await import('../server/services/sites.ts')
const { formOffline, getForm, makeForm, publishForm, startForms, updateForm } = await import('../server/services/forms.ts')
const { saveWidget } = await import('../server/services/widget.ts')
const { buyDomain, followDomains } = await import('../server/services/domains.ts')
const { dropSite, publishSite, refreshLive, startSites, takeOffline } = await import('../server/services/site-publish.ts')
const { useFontsFrom } = await import('../server/services/site-assets.ts')

const ask = async <T = any>(method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) }, { door: 'home' }); return { status: res.status, body: await res.json() as T } }
const until = async (fn: () => unknown) => { for (let i = 0; i < 300; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 10)) } throw new Error('It never happened') }
const text = async (url: string) => (await fake.visit(url)).text()

let fake: FakeCloudflare, account: ReturnType<FakeCloudflare['addAccount']>, token = ''
beforeAll(async () => {
  fake = await new FakeCloudflare().start()
  useFakeCloudflare(fake.url)
  Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 5, refresh: 5, request: 2_000 })
  setAccount({ businessName: 'Acme Studio', ownerName: 'Robin Reed', ownerEmail: 'robin@example.com', ownerPhone: '+14155550123', address: '12 Main St, Austin, TX 78701' })
  account = fake.addAccount('Acme')
  token = fake.addToken([account])
  startForms()
  startSites()
})
afterAll(() => fake.stop())
beforeEach(() => { fake.buying = { polls: 0, ends: 'succeeded', answers: 'now' }; fake.apiTrouble = null; fake.notReady.clear() })

const home = (html: string) => `<section data-section="text" data-look="plain" class="section-space"><div class="wrap"><h1>${html}</h1></div></section>`
async function siteWith(name: string, title: string): Promise<SiteView> {
  const site = createSite({ name })
  updatePage(site.id, site.pages.find(p => p.path === '/')!.id, { html: home(title) })
  return getSite(site.id)
}
const person = { name: 'Robin Reed', organization: 'Acme Studio', email: 'robin@example.com', phone: '(415) 555-0123', street: '12 Main St', city: 'Austin', state: 'TX', postal: '78701', country: 'US' }
const orderFor = (name: string, more: Partial<DomainOrder> = {}): DomainOrder => ({ name, years: 1, autoRenew: true, person, firstCents: 1044, renewCents: 1044, currency: 'USD', siteId: null, ...more })

describe('without Cloudflare', () => {
  it('says what is missing, and shows an empty list of domains', async () => {
    const site = await siteWith('Early', 'Too early')
    expect((await ask('POST', `/sites/${site.id}/publish`)).body).toMatchObject({ code: 'not_connected', data: 'websites' })
    expect((await ask('GET', '/domains')).body).toEqual({ connected: false, rights: { dns: false, buy: false }, accountUrl: null, domains: [] })
    expect((await ask('POST', '/domains/buy', orderFor('early-example.com'))).body).toMatchObject({ code: 'not_connected', data: 'own_domain' })
  })
})

describe('redirects inside a website', () => {
  const to = (path: string) => leadsTo([{ from: '/old', to: '/new' }, { from: '/blog/*', to: '/news/*' }, { from: '/blog/first', to: 'https://example.org/first' }, { from: '/shop/*', to: '/' }, { from: '/any/*', to: '/*' }, { from: '/loop', to: '/loop' }], new URL(`https://acme.example${path}`))
  it('takes the exact one first, then the longest start', () => {
    expect([to('/old'), to('/OLD/'), to('/old?a=1'), to('/blog/first'), to('/blog/second/part'), to('/blog'), to('/shop/shoes'), to('/nothing'), to('/loop')]).toEqual(['https://acme.example/new', 'https://acme.example/new', 'https://acme.example/new?a=1', 'https://example.org/first', 'https://acme.example/news/second/part', 'https://acme.example/news/', 'https://acme.example/', null, null])
  })
  it('looks at what comes after a question mark when the old address has it', () => {
    const shop = (path: string) => leadsTo([{ from: '/shop?cat=1', to: '/roofs' }, { from: '/shop?cat=2', to: '/floors' }, { from: '/shop?cat=2&size=big', to: '/big-floors' }, { from: '/?page_id=12', to: '/about' }, { from: '/list?tag=*', to: '/list' }], new URL(`https://acme.example${path}`))
    expect(['/shop?cat=1', '/shop/?utm_source=mail&cat=1', '/shop?cat=2', '/shop?size=big&cat=2', '/shop', '/shop?cat=3', '/?page_id=12', '/?page_id=1', '/', '/list?tag=red', '/list'].map(shop)).toEqual([
      'https://acme.example/roofs', 'https://acme.example/roofs?utm_source=mail', 'https://acme.example/floors', 'https://acme.example/big-floors', null, null, 'https://acme.example/about', null, null, 'https://acme.example/list', null,
    ])
  })
  it('never leads to a website that somebody wrote into the address', () => {
    expect(to('/any//evil.example/x')).toBe('https://acme.example/evil.example/x')
    expect(to('/any/%5C%5Cevil.example')).toMatch(/^https:\/\/acme\.example\//)
  })
})

describe('putting a website online', () => {
  let site: SiteView, form = ''
  beforeAll(async () => {
    await cloud.connectCloud(token)
    expect(cloud.cloudReady()).toBe(true)
    site = await siteWith('Acme Plumbing', 'Welcome to Acme')
    form = makeForm({ kind: 'form', name: 'Ask us' }).id
    addPage(site.id, { name: 'Contact', path: '/contact', html: `<section data-section="form" data-look="plain" class="section-space"><div class="wrap"><h1>Contact</h1><div data-homou="form" data-id="${form}"></div></div></section>` })
    uploadTo(site.id, { path: '/media/leaf.svg', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), mime: 'image/svg+xml' })
    updateSite(site.id, { settings: { redirects: [{ from: '/kontakt', to: '/contact' }] } as never })
  })

  it('makes one Worker for it that is marked as ours and keeps no logs', async () => {
    const { status, body } = await ask<SiteView>('POST', `/sites/${site.id}/publish`)
    expect([status, body.changed]).toEqual([200, false])
    expect(body.live).toMatchObject({ worker: 'www', account: account.id })
    expect(body.url).toBe(`https://www.${account.subdomain}.workers.dev`)
    const worker = [...account.workers.values()].find(w => w.name === 'www')!
    expect(worker.tags).toEqual(['homou-site', `homou-site-${site.id}`])
    expect(worker.observability).toEqual({ enabled: false })
    expect(worker.live!.version.assets.config).toMatchObject({ html_handling: 'auto-trailing-slash', not_found_handling: 'none' })
    expect(worker.live!.version.assets.config.run_worker_first).toEqual(expect.arrayContaining(['/_homou/*', '!/_homou/site.css']))
  })
  it('shows its pages, files, redirects and the page for what is not there', async () => {
    const { url } = getSite(site.id)
    expect(await text(`${url}/`)).toContain('Welcome to Acme')
    expect(await text(`${url}/`)).toContain(`<link rel="canonical" href="${url}/">`)
    expect(await text(`${url}/contact`)).toContain('<form')
    const page = await fake.visit(`${url}/`)
    expect([page.headers.get('x-content-type-options'), page.headers.get('strict-transport-security'), page.headers.get('x-robots-tag')]).toEqual(['nosniff', 'max-age=31536000', null])
    expect((await fake.visit(`${url}/media/leaf.svg`)).headers.get('content-type')).toBe('image/svg+xml')
    expect((await fake.visit(`${url}/_homou/site.css`)).headers.get('content-type')).toContain('text/css')
    const moved = await fake.visit(`${url}/kontakt?from=mail`)
    expect([moved.status, moved.headers.get('location')]).toEqual([301, `${url}/contact?from=mail`])
    const lost = await fake.visit(`${url}/nowhere`)
    expect([lost.status, lost.headers.get('cache-control')]).toEqual([404, 'no-store'])
    expect(await lost.text()).toContain('</html>')
    const plain = await fake.visit(`${url!.replace('https:', 'http:')}/nowhere?a=1`)
    expect([plain.status, plain.headers.get('location')]).toEqual([301, `${url}/nowhere?a=1`])
  })
  it('puts a form on it online too, and takes what people send', async () => {
    const { url } = getSite(site.id)
    expect((await fake.visit(`${url}/_homou/sync/pull`)).status).toBe(404)
    const at = `${url}/_homou/f/${form}`, fields = getForm(form).content.steps.flatMap(s => s.fields), values: Record<string, string> = { name: 'Sam Example', email: 'sam@example.com', longtext: 'How much is it?', text: 'Hello' }
    await until(async () => (await fake.visit(`${at}/start`)).status === 200)
    const { ticket } = await (await fake.visit(`${at}/start`)).json() as { ticket: string }, answers = Object.fromEntries(fields.filter(f => values[f.type]).map(f => [f.id, values[f.type]]))
    await new Promise(r => setTimeout(r, 2_100))
    const sent = await fake.visit(at, { method: 'POST', headers: { 'content-type': 'application/json', 'x-homou-site': 'another', 'x-homou-visitor': '%7B%22country%22%3A%22XX%22%7D' }, body: JSON.stringify({ id: randomUUID(), ticket, answers, info: false, marketing: false, seconds: 9, visit: { page: `${url}/contact`, landing: '/', pages: 2 } }) })
    expect(await sent.json()).toMatchObject({ ok: true })
    const plain = await fake.visit(at, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', referer: `${url}/contact` }, body: new URLSearchParams({ ticket, ...Object.fromEntries(Object.entries(answers).map(([id, v]) => [`a_${id}`, v === 'sam@example.com' ? 'alex@example.com' : v])) }).toString() })
    expect(plain.status).toBe(200)
    await cloud.checkCloud()
    const people = db.select().from(formAnswers).where(eq(formAnswers.formId, form)).all()
    expect(people.map(a => [a.visit!.page, a.visit!.country, a.visit!.city])).toEqual([[`${url}/contact`, 'US', 'Austin'], [`${url}/contact`, 'US', 'Austin']])
    expect(db.select().from(contacts).all().map(c => c.email).sort()).toEqual(expect.arrayContaining(['alex@example.com', 'sam@example.com']))
  })
  it('sends only what changed the next time', async () => {
    const sent = () => fake.calls.filter(c => c.path.endsWith('/assets/upload')).length, before = sent(), files = account.files.size, versions = db.select().from(siteVersions).where(eq(siteVersions.siteId, site.id)).all().length
    await ask('POST', `/sites/${site.id}/publish`)
    expect([sent(), account.files.size, db.select().from(siteVersions).where(eq(siteVersions.siteId, site.id)).all().length]).toEqual([before, files, versions])
    updatePage(site.id, site.pages.find(p => p.path === '/')!.id, { html: home('Welcome back') })
    expect(getSite(site.id).changed).toBe(true)
    await ask('POST', `/sites/${site.id}/publish`)
    expect(account.files.size).toBe(files + 1)
    expect(await text(`${getSite(site.id).url}/`)).toContain('Welcome back')
    expect([...account.workers.values()].filter(w => w.tags.includes(`homou-site-${site.id}`))).toHaveLength(1)
  })
  it('leaves what is online alone when something goes wrong', async () => {
    updatePage(site.id, site.pages.find(p => p.path === '/')!.id, { html: home('Half done') })
    const versions = getSite(site.id).live!.versionId
    fake.apiTrouble = key => (/versions$/.test(key) ? 500 : null)
    const { status, body } = await ask('POST', `/sites/${site.id}/publish`)
    expect(status).toBe(502)
    expect(body.error).toMatch(/What was online before is still online\.$/)
    fake.apiTrouble = null
    expect(await text(`${getSite(site.id).live!.url}/`)).toContain('Welcome back')
    expect(getSite(site.id).live!.versionId).toBe(versions)
    expect((await ask('POST', `/sites/${site.id}/publish`)).status).toBe(200)
  })
  it('keeps its fonts online when they cannot be fetched again', async () => {
    const fonts = createServer((_, res) => res.end('wOF2 made for this test')).listen(0, '127.0.0.1')
    await new Promise(r => fonts.once('listening', r))
    useFontsFrom(`http://127.0.0.1:${(fonts.address() as AddressInfo).port}`)
    try {
      const own = await siteWith('Fonts', 'With a font'), { live } = (await ask<SiteView>('POST', `/sites/${own.id}/publish`)).body, at = `${live!.url}/_homou/fonts/${own.theme.fonts.body}.woff2`
      expect(await text(at)).toContain('wOF2')
      useFontsFrom('http://127.0.0.1:9')
      setAccount({ ownerPhone: '+14155550177' })
      await new Promise(r => setTimeout(r, 200))
      expect(await text(at)).toContain('wOF2')
      expect(getSite(own.id).live).toMatchObject({ mark: live!.mark })
    } finally { useFontsFrom(''); fonts.close(); setAccount({ ownerPhone: '+14155550123' }) }
  })
  it('sends a new phone number to the version that is online, and not what is still being written', async () => {
    updatePage(site.id, site.pages.find(p => p.path === '/')!.id, { html: home('Online now. <a data-fact="phone" href="tel:">Call</a>') })
    await ask('POST', `/sites/${site.id}/publish`)
    updatePage(site.id, site.pages.find(p => p.path === '/')!.id, { html: home('A draft') })
    const at = getSite(site.id).live!.at
    setAccount({ ownerPhone: '+14155550188' })
    expect(facts().phone).toContain('555-0188')
    await until(async () => (await text(`${getSite(site.id).live!.url}/`)).includes('555-0188'))
    expect(await text(`${getSite(site.id).live!.url}/`)).not.toContain('A draft')
    expect(getSite(site.id)).toMatchObject({ changed: true, live: { at } })
    await new Promise(r => setTimeout(r, 60))
    const calls = fake.count(/versions$/)
    refreshLive()
    await new Promise(r => setTimeout(r, 100))
    expect(fake.count(/versions$/)).toBe(calls)
  })
  it('refuses what is not ready, and says why', async () => {
    const empty = await siteWith('Not ready', 'Soon')
    updatePage(empty.id, empty.pages[0].id, { html: '<section data-section="form" data-look="plain" class="section-space"><div class="wrap"><h1>Ask</h1><div data-homou="form" data-id=""></div></div></section>' })
    const { status, body } = await ask('POST', `/sites/${empty.id}/publish`)
    expect([status, body.code, body.error]).toEqual([409, 'not_ready', 'There is a place for a form, but none is picked. Pick a form, or take it out.'])
    expect(getSite(empty.id).live).toBeNull()
  })
  it('puts a Worker back that somebody deleted by hand', async () => {
    const { live } = getSite(site.id)
    account.workers.delete(live!.workerId)
    expect((await ask('POST', `/sites/${site.id}/publish`)).status).toBe(200)
    expect(getSite(site.id).live!.workerId).not.toBe(live!.workerId)
    expect(await text(`${getSite(site.id).url}/`)).toContain('A draft')
  })
  it('does not take a name that something else has', async () => {
    account.workers.set('x', { id: 'x', name: 'garden', tags: [], subdomain: { enabled: true }, versions: new Map() })
    const garden = await siteWith('Garden', 'Roses')
    expect((await ask<SiteView>('POST', `/sites/${garden.id}/publish`)).body.live!.worker).toBe('garden-2')
    expect((await ask<SiteView>('POST', `/sites/${garden.id}/offline`)).body).toMatchObject({ live: null, url: null })
    expect([...account.workers.values()].map(w => w.name)).toEqual(expect.not.arrayContaining(['garden-2']))
    expect([...account.workers.values()].map(w => w.name)).toContain('garden')
  })
  it('leads from the form to the own privacy policy and terms, also when they are written by hand', async () => {
    const own = await siteWith('Own words', 'Ours'), asks = makeForm({ kind: 'form', template: 'contact', name: 'Own words' }), page = (path: string) => getSite(own.id).pages.find(p => p.path === path)!
    updateForm(asks.id, { content: { ...asks.content, steps: asks.content.steps.map(s => ({ ...s, fields: [...s.fields, { id: 'texts', type: 'consent' as const, label: 'Text messages' }] })) } })
    for (const path of ['/privacy', '/terms']) updatePage(own.id, page(path).id, { html: home('Our own words') })
    updatePage(own.id, page('/').id, { html: `${home('Ask')}<div data-homou="form" data-id="${asks.id}"></div>` })
    const { body } = await ask<SiteView>('POST', `/sites/${own.id}/publish`), html = await text(`${body.url}/`)
    expect(html).toContain(`href="${body.url}/privacy"`)
    expect(html).toContain(`href="${body.url}/terms"`)
  })
  it('leads old addresses with a question mark to their page, also when there is a page without it', async () => {
    const shop = await siteWith('Old shop', 'All of it')
    addPage(shop.id, { name: 'Roofs', path: '/roofs', html: home('Roofs') })
    addPage(shop.id, { name: 'About', path: '/about', html: home('About') })
    updateSite(shop.id, { settings: { redirects: [{ from: '/?page_id=12', to: '/about' }, { from: '/about?cat=1', to: '/roofs' }] } as never })
    const { url } = await publishSite(shop.id), to = async (path: string) => { const r = await fake.visit(`${url}${path}`); return r.headers.get('location') ?? r.status }
    expect([await to('/?page_id=12'), await to('/about?cat=1'), await to('/?page_id=1'), await to('/about'), await to('/nothing')]).toEqual([`${url}/about`, `${url}/roofs`, 200, 200, 404])
    expect((await fake.visit(`${url}/`)).headers.get('x-content-type-options')).toBe('nosniff')
  })
  it('reads a picture only when Cloudflare asks for it, a few at a time', async () => {
    const many = await siteWith('Gallery', 'Pictures'), add = (n: number, size: number) => uploadTo(many.id, { path: `/media/${n}.png`, data: Buffer.alloc(size, n), mime: 'image/png' }), MB = 1024 * 1024
    for (let n = 1; n < 13; n++) add(n, 2 * MB)
    const read = vi.spyOn(fs, 'readFileSync'), reads = () => read.mock.calls.filter(([p]) => /[\\/]files[\\/]/.test(String(p))).length, uploads = () => fake.calls.filter(c => c.path.endsWith('/assets/upload')), before = uploads().length
    const { url } = await publishSite(many.id)
    expect(reads()).toBe(12)
    expect(Math.max(...uploads().slice(before).map(c => [...(c.body as FormData)].reduce((sum, [, f]) => sum + (f as File).size, 0)))).toBeLessThan(11.5 * MB)
    expect(Buffer.from(await (await fake.visit(`${url}/media/3.png`)).arrayBuffer()).equals(Buffer.alloc(2 * MB, 3))).toBe(true)
    read.mockClear()
    await publishSite(many.id)
    refreshLive(many.id)
    await new Promise(r => setTimeout(r, 60))
    expect(reads()).toBe(0)
    add(9, 100)
    await publishSite(many.id)
    expect(reads()).toBe(1)
    read.mockRestore()
  })
  it('tells a website that is online when the chat or the legal texts change', async () => {
    const chatty = await siteWith('Chatty', 'Hello'), page = async (path: string) => text(`${getSite(chatty.id).url}${path}`)
    saveWidget({ on: true })
    await publishSite(chatty.id)
    expect(await page('/')).toContain(`/w.js" data-color="${chatty.theme.colors.brand}"`)
    saveWidget({ topics: 'zebra crossings' })
    await until(async () => (await page('/terms')).includes('zebra crossings'))
    saveWidget({ on: false })
    await until(async () => !(await page('/')).includes('/w.js'))
    expect(getSite(chatty.id).changed).toBe(false)
  })
  it('gives the chat and the calendar the color of the website', async () => {
    const chat = (tag: string) => {
      const { window } = new JSDOM('<body></body>', { runScripts: 'dangerously', url: 'https://acme.example/', beforeParse(w) { Object.assign(w, { matchMedia: () => ({ matches: false, addEventListener() {} }) }) } })
      const el = window.document.createElement('script')
      if (tag) el.setAttribute('data-color', tag)
      el.textContent = code
      window.document.body.append(el)
      const { style } = window.document.querySelector('crm-chat')!.shadowRoot!.querySelector('.wrap') as HTMLElement
      return [style.getPropertyValue('--c'), style.getPropertyValue('--ink')]
    }
    saveWidget({ on: true, color: '#2563eb' })
    await until(async () => (await text(`${cloud.cloudUrl()}/w.js`)).includes('#2563eb'))
    const code = await text(`${cloud.cloudUrl()}/w.js`)
    expect([chat(''), chat('#FDE047'), chat('14532d'), chat('red;}')]).toEqual([['#2563eb', '#ffffff'], ['#FDE047', '#000000'], ['#14532d', '#ffffff'], ['#2563eb', '#ffffff']])
    saveWidget({ on: false })
    const frame = (color: string, embed: 'light' | 'dark') => /:root\{--ink:(#\w+);--on-ink:(#\w+)\}<\/style>/.exec(bookingHtml({ mode: 'book', api: '/b/x', business: 'Acme', name: 'Visit', description: '', minutes: 30, place: 'none', placeText: '', fields: [], times: null, color, embed } as unknown as PageData, 'n'))?.slice(1)
    expect([frame('#ea580c', 'light'), frame('#0f172a', 'light'), frame('#0f172a', 'dark'), frame('#fafafa', 'light')]).toEqual([['#ea580c', '#000000'], ['#0f172a', '#ffffff'], undefined, undefined])
  })
  it('leaves a form offline that somebody took offline by hand', async () => {
    const asks = makeForm({ kind: 'form', template: 'contact', name: 'By hand' }), own = await siteWith('With a form', 'Ask')
    updatePage(own.id, own.pages.find(p => p.path === '/')!.id, { html: `${home('Ask')}<div data-homou="form" data-id="${asks.id}"></div>` })
    await publishSite(own.id)
    expect(getForm(asks.id).live).toBeTruthy()
    formOffline(asks.id)
    updateSite(own.id, { settings: { description: 'Something new' } as never })
    await publishSite(own.id)
    expect(getForm(asks.id).live).toBeNull()
    expect(await text(`${getSite(own.id).url}/`)).not.toContain('<form')
    expect((await ask('GET', `/sites/${own.id}/check`)).body).toContainEqual(expect.objectContaining({ level: 'warn', title: 'The form "By hand" is offline, so it is not on your website', to: `/forms/${asks.id}` }))
    publishForm(asks.id)
    await until(async () => (await text(`${getSite(own.id).url}/`)).includes('<form'))
  })
  it('takes the address people want, and can change it later', async () => {
    const wished = await siteWith('A very long name for a small shop', 'Corner'), { body } = await ask<SiteView>('POST', `/sites/${wished.id}/publish`, { name: 'Corner Shop' })
    expect(body.url).toBe(`https://corner-shop.${account.subdomain}.workers.dev`)
    const taken = await ask('POST', `/sites/${wished.id}/publish`, { name: 'www' })
    expect([taken.status, taken.body.code]).toEqual([409, 'name_taken'])
    expect((await ask('POST', `/sites/${wished.id}/publish`, { name: '!' })).status).toBe(400)
    expect((await ask<SiteView>('POST', `/sites/${wished.id}/publish`)).body.live!.worker).toBe('corner-shop')
    expect((await ask<SiteView>('POST', `/sites/${wished.id}/publish`, { name: 'corner' })).body.live!.worker).toBe('corner')
    expect(await text(`https://corner.${account.subdomain}.workers.dev/`)).toContain('Corner')
    expect([...account.workers.values()].map(w => w.name)).not.toContain('corner-shop')
  })
  it('waits with deleting until it is online, and takes it down then', async () => {
    const gone = await siteWith('Short life', 'Bye'), putting = publishSite(gone.id)
    expect((await ask('DELETE', `/sites/${gone.id}`)).status).toBe(200)
    await putting
    expect([...account.workers.values()].some(w => w.tags.includes(`homou-site-${gone.id}`))).toBe(false)
    expect((await ask('GET', `/sites/${gone.id}`)).status).toBe(404)
  })
  it('keeps the page for forms while a website needs it', async () => {
    await expect(cloud.disconnectCloud(true)).rejects.toThrow('Take the website offline first')
  })
})

describe('buying a domain', () => {
  const row = (host: string) => db.select().from(domains).where(eq(domains.host, host)).get()!
  const look = async (host: string) => (await ask<DomainRow>('POST', `/domains/${row(host).id}/look`)).body
  it('finds names with their price in cents', async () => {
    fake.prices = { 'acme.com': { first: '10.44', renew: '10.44', taken: true }, 'acme.ai': { first: '70.00', renew: '75.50' }, 'acme.org': { first: '4000.00', renew: '12.00', tier: 'premium' } }
    const { body } = await ask<DomainOffer[]>('GET', '/domains/search?q=acme')
    expect(body[0]).toMatchObject({ name: 'acme.com', free: false, why: 'Taken' })
    expect(body.find(o => o.name === 'acme.net')).toEqual({ name: 'acme.net', free: true, firstCents: 1044, renewCents: 1044, currency: 'USD' })
    expect(body.find(o => o.name === 'acme.ai')).toMatchObject({ firstCents: 14_550, renewCents: 7_550, years: 2 })
    expect(body.map(o => o.name)).not.toContain('acme.org')
    expect((await ask<DomainOffer[]>('POST', '/domains/check', { names: ['acme.org', 'acme.us'] })).body.map(o => o.free)).toEqual([false, false])
    expect((await ask('GET', '/domains/person')).body).toEqual({ ...person, phone: '+14155550188' })
  })
  it('buys it once, with the details written the way Cloudflare wants them, and puts the website on it', async () => {
    const site = await siteWith('Bakery', 'Fresh bread')
    await ask('POST', `/sites/${site.id}/publish`)
    fake.buying = { polls: 2, ends: 'succeeded', answers: 'late' }
    const [first, second] = await Promise.all([ask('POST', '/domains/buy', orderFor('bakery-example.com', { siteId: site.id })), ask('POST', '/domains/buy', orderFor('bakery-example.com', { siteId: site.id }))])
    expect([first.status, second.status].sort()).toEqual([201, 409])
    expect((first.status === 201 ? first : second).body).toMatchObject({ host: 'bakery-example.com', state: 'buying', use: { kind: 'site', siteId: site.id } })
    expect(account.bought.get('bakery-example.com')!.body).toMatchObject({ years: 1, auto_renew: true, privacy_mode: 'redaction', contacts: { registrant: { phone: '+1.4155550123', postal_info: { name: 'Robin Reed', address: { postal_code: '78701', country_code: 'US' } } } } })
    expect((await ask('POST', '/domains/buy', orderFor('bakery-example.com'))).body.state).toBe('buying')
    expect((await ask('DELETE', `/domains/${row('bakery-example.com').id}`)).status).toBe(409)
    fake.notReady.add('bakery-example.com')
    await until(async () => (await look('bakery-example.com')).state === 'certificate')
    expect(account.charged.filter(c => c.name === 'bakery-example.com')).toEqual([{ name: 'bakery-example.com', cents: 1044 }])
    fake.notReady.clear()
    expect(await look('bakery-example.com')).toMatchObject({ state: 'on', inUse: null, bought: { autoRenew: true, expiresAt: Date.parse('2027-12-29T00:00:00Z') } })
    expect(fake.zone('bakery-example.com')!.settings).toEqual({ always_use_https: 'on' })
    expect((await ask('POST', '/domains/buy', orderFor('bakery-example.com'))).body.state).toBe('on')
    expect(fake.count(/POST .*\/registrar\/registrations$/)).toBe(1)

    expect(await text('https://bakery-example.com/')).toContain('Fresh bread')
    await until(async () => (await text('https://bakery-example.com/')).includes('<link rel="canonical" href="https://bakery-example.com/">'))
    expect((await fake.visit(`${getSite(site.id).live!.url}/`)).headers.get('x-robots-tag')).toBe('noindex')
    expect((await fake.visit('https://bakery-example.com/')).headers.get('x-robots-tag')).toBeNull()
    await until(async () => (await fake.visit('https://www.bakery-example.com/menu?a=1')).headers.get('location') === 'https://bakery-example.com/menu?a=1')
  })
  it('asks again when the price is not what was shown, and buys nothing', async () => {
    fake.prices['dear-example.com'] = { first: '99.00', renew: '99.00' }
    const { status, body } = await ask('POST', '/domains/buy', orderFor('dear-example.com'))
    expect([status, body.code, body.data.firstCents]).toEqual([409, 'price_changed', 9_900])
    expect([row('dear-example.com'), account.bought.has('dear-example.com')]).toEqual([undefined, false])
  })
  it('says in plain words what Cloudflare wants first', async () => {
    account.card = false
    expect((await ask('POST', '/domains/buy', orderFor('card-example.com'))).body).toMatchObject({ code: 'no_card', data: { link: `https://dash.cloudflare.com/${account.id}/billing/payment-info` } })
    Object.assign(account, { card: true, agreed: false })
    expect((await ask('POST', '/domains/buy', orderFor('card-example.com'))).body).toMatchObject({ code: 'agreement', data: { link: `https://dash.cloudflare.com/${account.id}/domains/registrations` } })
    account.agreed = true
    fake.prices['taken-example.com'] = { first: '10.44', renew: '10.44', taken: true }
    expect((await ask('POST', '/domains/buy', orderFor('taken-example.com'))).body.code).toBe('taken')
    expect((await ask('POST', '/domains/buy', orderFor('card-example.com', { person: { ...person, name: 'Robin' } }))).body.error).toBe('Add your first and last name')
    expect(row('card-example.com')).toBeUndefined()
  })
  it('looks what became of an order when the answer never came, and does not order twice', async () => {
    fake.buying = { polls: 1, ends: 'succeeded', answers: 'cut' }
    expect((await ask('POST', '/domains/buy', orderFor('cut-example.com'))).body.state).toBe('buying')
    fake.buying.answers = 'now'
    await ask('POST', '/domains/buy', orderFor('cut-example.com'))
    await until(async () => (await look('cut-example.com')).state === 'idle')
    expect(account.charged.filter(c => c.name === 'cut-example.com')).toHaveLength(1)
  })
  it('stops and tells the owner when they have to confirm their email, then goes on', async () => {
    fake.buying.ends = 'action_required'
    const { body } = await ask<DomainRow>('POST', '/domains/buy', orderFor('mail-example.com'))
    expect(body).toMatchObject({ state: 'confirm_email' })
    expect(body.text).toContain('n***@example.com')
    const asked = () => fake.count(/mail-example\.com\/registration-status$/), before = asked()
    await followDomains()
    await followDomains()
    expect(asked()).toBe(before)
    fake.buying.ends = 'succeeded'
    account.flows.get('mail-example.com')!.state = 'in_progress'
    expect((await look('mail-example.com')).state).toBe('idle')
  })
  it('says when it did not work, and can be tried again', async () => {
    fake.buying.ends = 'failed'
    const { body } = await ask<DomainRow>('POST', '/domains/buy', orderFor('bad-example.com'))
    expect(body).toMatchObject({ state: 'problem', bought: null })
    expect(body.text).toContain('Registry rejected the request.')
    fake.buying.ends = 'succeeded'
    expect((await ask<DomainRow>('POST', '/domains/buy', orderFor('bad-example.com'))).body).toMatchObject({ state: 'idle', bought: { autoRenew: true } })
    expect((await ask<DomainRow>('PATCH', `/domains/${row('bad-example.com').id}`, { autoRenew: false })).body.bought!.autoRenew).toBe(false)
    expect(account.bought.get('bad-example.com')!.auto_renew).toBe(false)
  })
  it('is never done by AI or an automation', async () => {
    for (const actor of ['agent', 'workflow'] as const) await expect(runAs({ actor, depth: 0 }, () => buyDomain(orderFor('robot-example.com')))).rejects.toThrow('only you can buy one')
    expect(row('robot-example.com')).toBeUndefined()
  })
})

describe('a domain from somewhere else', () => {
  let id = '', site: SiteView
  it('copies the DNS records first and names the nameservers', async () => {
    site = await siteWith('Florist', 'Flowers')
    await ask('POST', `/sites/${site.id}/publish`)
    fake.elsewhere.set('florist-example.com', [{ type: 'A', name: 'florist-example.com', content: '203.0.113.9' }, { type: 'CNAME', name: 'www.florist-example.com', content: 'florist-example.com' }, { type: 'MX', name: 'florist-example.com', content: 'mail.example.net', priority: 10 }, { type: 'TXT', name: 'florist-example.com', content: 'v=spf1 -all' }])
    const { status, body } = await ask<DomainRow>('POST', '/domains', { host: 'https://www.Florist-Example.com/about' })
    expect(status).toBe(201)
    expect(body).toMatchObject({ host: 'florist-example.com', state: 'nameservers', nameservers: ['ada.ns.example.net', 'bob.ns.example.net'], bought: null })
    expect(body.text).toContain('4 DNS records were found and copied. Cloudflare only finds the common ones, so compare them')
    expect(body.records).toEqual([{ type: 'A', name: 'florist-example.com', value: '203.0.113.9' }, { type: 'CNAME', name: 'www.florist-example.com', value: 'florist-example.com' }, { type: 'MX', name: 'florist-example.com', value: '10 mail.example.net' }, { type: 'TXT', name: 'florist-example.com', value: 'v=spf1 -all' }])
    expect(fake.zone('florist-example.com')!.records.map(r => [r.type, r.proxied])).toEqual([['A', false], ['CNAME', false], ['MX', undefined], ['TXT', undefined]])
    id = body.id
    expect((await ask('POST', '/domains', { host: 'nobody-has-example.com' })).body.error).toContain('Nobody has registered')
    expect((await ask('POST', '/domains', { host: 'no domain' })).body.error).toContain('such as example.com')
    expect((await ask('GET', '/domains')).body.domains.map((d: DomainRow) => d.host)).not.toContain('nobody-has-example.com')
  })
  it('says what is there already, and only replaces it when asked to', async () => {
    fake.zone('florist-example.com')!.status = 'active'
    const { body } = await ask<DomainRow>('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId: site.id } })
    expect(body).toMatchObject({ state: 'problem' })
    expect(body.inUse).toBe('There is a website at florist-example.com now')
    expect(body.text).toContain('Email there keeps working.')
    expect(fake.zone('florist-example.com')!.records).toHaveLength(4)
    const now = (await ask<DomainRow>('PATCH', `/domains/${id}`, { replace: true })).body
    expect(now).toMatchObject({ state: 'on', inUse: null })
    expect(fake.zone('florist-example.com')!.records.map(r => r.type).sort()).toEqual(['AAAA', 'AAAA', 'MX', 'TXT'])
    expect(await text('https://florist-example.com/')).toContain('Flowers')
    expect(getSite(site.id)).toMatchObject({ url: 'https://florist-example.com', hosts: ['florist-example.com'] })
  })
  it('can have www in front', async () => {
    expect((await ask<DomainRow>('PATCH', `/domains/${id}`, { www: true })).body).toMatchObject({ www: true, state: 'on' })
    expect(await text('https://www.florist-example.com/')).toContain('Flowers')
    await until(async () => (await fake.visit('https://florist-example.com/a')).headers.get('location') === 'https://www.florist-example.com/a')
    expect(getSite(site.id).url).toBe('https://www.florist-example.com')
  })
  it('forwards a whole domain', async () => {
    fake.addZone(account, 'old-example.com')
    const added = (await ask<DomainRow>('POST', '/domains', { host: 'old-example.com' })).body
    expect(added.state).toBe('idle')
    expect((await ask('PATCH', `/domains/${added.id}`, { use: { kind: 'forward', to: 'https://www.old-example.com/x', keepPath: true } })).status).toBe(400)
    await ask('PATCH', `/domains/${added.id}`, { use: { kind: 'forward', to: 'florist-example.com/shop', keepPath: false } })
    await until(async () => (await ask<DomainRow>('POST', `/domains/${added.id}/look`)).body.state === 'on')
    for (const host of ['old-example.com', 'www.old-example.com']) { const gone = await fake.visit(`https://${host}/a/b?c=1`); expect([gone.status, gone.headers.get('location')]).toEqual([301, 'https://florist-example.com/shop']) }
    await ask('DELETE', `/domains/${added.id}`)
    expect(account.domains.map(d => d.hostname)).not.toContain('old-example.com')
    expect(fake.zone('old-example.com')).toBeTruthy()
  })
  it('never sends people round in circles', async () => {
    const names = ['round-one.com', 'round-two.com', 'round-three.com']
    for (const name of names) fake.addZone(account, name)
    const [one, two, three] = await Promise.all(names.map(async host => (await ask<DomainRow>('POST', '/domains', { host })).body.id)), lead = (id: string, to: string) => ask<{ error?: string }>('PATCH', `/domains/${id}`, { use: { kind: 'forward', to, keepPath: true } })
    expect([(await lead(one, 'round-two.com')).status, (await lead(two, 'https://www.round-three.com/shop')).status]).toEqual([200, 200])
    expect(await lead(three, 'www.round-one.com')).toMatchObject({ status: 400, body: { error: 'round-one.com leads back to round-three.com, so nobody would ever arrive. Pick another address.' } })
    expect((await lead(two, 'round-one.com')).status).toBe(400)
    expect((await lead(three, 'florist-example.com')).status).toBe(200)
    expect((await lead(one, 'round-three.com')).status).toBe(200)
  })
  it('goes on by itself after a restart, and tells the owner', async () => {
    fake.elsewhere.set('later-example.com', [])
    const later = (await ask<DomainRow>('POST', '/domains', { host: 'later-example.com' })).body
    await ask('PATCH', `/domains/${later.id}`, { use: { kind: 'site', siteId: site.id } })
    fake.zone('later-example.com')!.status = 'active'
    const clock = Date.now
    Date.now = () => clock() + 3_600_000
    try { await followDomains() } finally { Date.now = clock }
    expect(db.select().from(domains).where(eq(domains.id, later.id)).get()!.state!.state).toBe('on')
    expect(db.select().from(notifications).all().map(n => n.title)).toContain('later-example.com works now')
  })
  it('asks right away about the website that is there, and only once', async () => {
    fake.elsewhere.set('moving-example.com', [{ type: 'A', name: 'moving-example.com', content: '192.0.2.1' }, { type: 'MX', name: 'moving-example.com', content: 'mail.example.net', priority: 10 }])
    const { body } = await ask<DomainRow>('POST', '/domains', { host: 'moving-example.com' }), look = async () => (await ask<DomainRow>('POST', `/domains/${body.id}/look`)).body
    expect(body.inUse).toBeNull()
    const asked = (await ask<DomainRow>('PATCH', `/domains/${body.id}`, { use: { kind: 'forward', to: 'florist-example.com', keepPath: true } })).body
    expect(asked).toMatchObject({ state: 'nameservers', inUse: 'There is a website at moving-example.com now' })
    expect((await ask<DomainRow>('PATCH', `/domains/${body.id}`, { replace: true })).body).toMatchObject({ state: 'nameservers', inUse: null })
    expect((await look()).inUse).toBeNull()
    fake.zone('moving-example.com')!.status = 'active'
    await until(async () => (await look()).state === 'on')
    expect(fake.zone('moving-example.com')!.records.map(r => r.type).sort()).toEqual(['AAAA', 'AAAA', 'MX'])
    await ask('PATCH', `/domains/${body.id}`, { use: { kind: 'none' } })
    fake.zone('moving-example.com')!.records.push({ id: 'mine', type: 'A', name: 'moving-example.com', content: '192.0.2.9' })
    expect((await ask<DomainRow>('PATCH', `/domains/${body.id}`, { use: { kind: 'site', siteId: site.id } })).body).toMatchObject({ state: 'problem', inUse: 'There is a website at moving-example.com now' })
    await ask('DELETE', `/domains/${body.id}`)
  })
  it('keeps the email that runs on the same server as the old website', async () => {
    const host = 'mailbox-example.com', left = () => fake.zone(host)!.records.filter(r => !r.meta?.read_only).map(r => `${r.type} ${r.name} ${r.content}${r.proxied ? ' proxied' : ''}`).sort()
    fake.elsewhere.set(host, [{ type: 'A', name: host, content: '203.0.113.9' }, { type: 'AAAA', name: host, content: '2001:db8::9' }, { type: 'MX', name: host, content: host, priority: 0 }, { type: 'CNAME', name: `mail.${host}`, content: host }, { type: 'CNAME', name: `www.${host}`, content: host }, { type: 'TXT', name: host, content: 'v=spf1 +a +mx ~all' }])
    const { id } = (await ask<DomainRow>('POST', '/domains', { host })).body, before = left()
    fake.zone(host)!.status = 'active'
    expect((await ask<DomainRow>('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId: site.id } })).body.state).toBe('problem')
    expect(left()).toEqual(before)
    expect((await ask<DomainRow>('PATCH', `/domains/${id}`, { replace: true })).body).toMatchObject({ state: 'on', inUse: null })
    expect(left()).toEqual([`A mail-server.${host} 203.0.113.9`, `AAAA mail-server.${host} 2001:db8::9`, `CNAME mail.${host} mail-server.${host}`, `MX ${host} mail-server.${host}`, `TXT ${host} v=spf1 +a +mx ~all`])
    expect(fake.zone(host)!.records.find(r => r.type === 'MX')).toMatchObject({ priority: 0 })
    expect(db.select().from(notifications).all().filter(n => n.title === `Email at ${host} goes on`).map(n => n.body)).toEqual([`It runs on your old web server, so keep that one. If a mail app uses ${host} as its server, change that to mail.${host}.`])
    await ask('DELETE', `/domains/${id}`)
  })
  it('says nothing about the old server when the email is somewhere else', async () => {
    const host = 'workspace-example.com', zone = fake.addZone(account, host)
    zone.records.push(...[{ type: 'A', name: host, content: '203.0.113.9' }, { type: 'CNAME', name: `ftp.${host}`, content: host }, { type: 'CNAME', name: `blog.${host}`, content: `www.${host}` }, { type: 'CNAME', name: `www.${host}`, content: host }, { type: 'MX', name: host, content: 'smtp.example.net', priority: 1 }].map((r, i) => ({ id: `space${i}`, ...r })) as never[])
    const { id } = (await ask<DomainRow>('POST', '/domains', { host })).body
    expect((await ask<DomainRow>('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId: site.id }, replace: true })).body.state).toBe('on')
    expect(zone.records.filter(r => !r.meta?.read_only).map(r => `${r.type} ${r.name} ${r.content}`).sort()).toEqual([`A mail-server.${host} 203.0.113.9`, `CNAME blog.${host} www.${host}`, `CNAME ftp.${host} mail-server.${host}`, `MX ${host} smtp.example.net`])
    expect(db.select().from(notifications).all().filter(n => n.title.includes(host) && n.title.startsWith('Email'))).toEqual([])
    await ask('DELETE', `/domains/${id}`)
  })
  it('takes nothing away while the email cannot be moved', async () => {
    const host = 'busy-example.com', zone = fake.addZone(account, host), add = (...some: object[]) => zone.records.push(...some.map((r, i) => ({ id: `busy${i}`, ...r })) as never[])
    add({ type: 'A', name: host, content: '203.0.113.9' }, { type: 'MX', name: host, content: host, priority: 0 }, { type: 'A', name: `mail-server.${host}`, content: '198.51.100.7' })
    const { id } = (await ask<DomainRow>('POST', '/domains', { host })).body, before = structuredClone(zone.records)
    const { body } = await ask<DomainRow>('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId: site.id }, replace: true })
    expect(body.text).toContain(`mail-server.${host} is used for something else`)
    expect(zone.records).toEqual(before)
    await ask('DELETE', `/domains/${id}`)
  })
  it('says which website a domain still shows until the new one is online', async () => {
    fake.addZone(account, 'switch-example.com')
    const old = await siteWith('Beta', 'The old one'), next = await siteWith('Gamma', 'The new one')
    await publishSite(old.id)
    const { id } = (await ask<DomainRow>('POST', '/domains', { host: 'switch-example.com' })).body, use = async (siteId: string) => (await ask<DomainRow>('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId } })).body
    expect((await use(next.id)).text).toBe('It is connected by itself as soon as the website is online.')
    expect((await use(old.id)).state).toBe('on')
    expect(await use(next.id)).toMatchObject({ state: 'idle', text: 'This website is not online yet, so switch-example.com still shows "Beta". It changes by itself as soon as you publish.' })
    expect(await text('https://switch-example.com/')).toContain('The old one')
    await publishSite(next.id)
    expect(await text('https://switch-example.com/')).toContain('The new one')
    expect((await ask<DomainsView>('GET', '/domains')).body.domains.find(d => d.id === id)!.state).toBe('on')
  })
  it('shows a page with the phone number while the website is offline, and keeps the domain', async () => {
    const { live } = getSite(site.id), { body } = await ask<SiteView>('POST', `/sites/${site.id}/offline`)
    expect(body).toMatchObject({ live: null, url: null, hosts: [] })
    for (const path of ['/', '/contact']) {
      const away = await fake.visit(`https://www.florist-example.com${path}`), html = await away.text()
      expect([away.status, away.headers.get('retry-after')]).toEqual([503, '86400'])
      for (const part of ['We will be back soon', 'Acme Studio', 'href="tel:+14155550188"', 'href="mailto:robin@example.com"']) expect(html).toContain(part)
      expect(html).not.toContain('Flowers')
    }
    expect((await fake.visit('https://www.florist-example.com/_homou/site.css')).status).toBe(200)
    expect((await ask<DomainsView>('GET', '/domains')).body.domains.find(d => d.id === id)).toMatchObject({ state: 'idle', use: { kind: 'site', siteId: site.id }, text: expect.stringContaining('back soon') })
    await ask('POST', `/sites/${site.id}/publish`)
    expect(getSite(site.id)).toMatchObject({ url: 'https://www.florist-example.com', live: { workerId: live!.workerId } })
    expect(await text('https://www.florist-example.com/')).toContain('Flowers')
  })
  it('takes that page down too when the website is deleted', async () => {
    fake.addZone(account, 'closing-example.com')
    const closing = await siteWith('Closing', 'Nearly done')
    await publishSite(closing.id)
    const { id } = (await ask<DomainRow>('POST', '/domains', { host: 'closing-example.com' })).body
    await ask('PATCH', `/domains/${id}`, { use: { kind: 'site', siteId: closing.id } })
    await takeOffline(closing.id)
    expect((await fake.visit('https://closing-example.com/')).status).toBe(503)
    await dropSite(closing.id)
    expect([...account.workers.values()].some(w => w.tags.includes(`homou-site-${closing.id}`))).toBe(false)
    expect(account.domains.map(d => d.hostname)).not.toContain('closing-example.com')
    await followDomains()
    expect((await ask<DomainsView>('GET', '/domains')).body.domains.find(d => d.id === id)).toMatchObject({ state: 'idle', use: { kind: 'none' }, text: 'It is ready. Choose what it leads to.' })
  })
})

describe('what the token may do', () => {
  it('names the permission that is missing', () => {
    expect(['/accounts/a/d1/database', '/accounts/a/workers/domains', '/zones?name=x', '/zones/z/dns_records', '/zones/z/settings/always_use_https', '/accounts/a/registrar/domain-check', '/accounts'].map(rightFor)).toEqual(['D1 (Edit)', 'Workers Scripts (Edit)', 'Zone (Edit)', 'DNS (Edit)', 'Zone Settings (Edit)', 'Registrar: Domains (Admin)', 'Account Settings (Read)'])
  })
  it('goes on working with a token from before there were websites, and says what to add', async () => {
    const old = fake.addToken([account], { dns: false, settings: false, registrar: false })
    await cloud.connectCloud(old)
    expect((await ask<DomainsView>('GET', '/domains')).body).toMatchObject({ connected: true, rights: { dns: false, buy: false } })
    expect((await ask('GET', '/domains/search?q=acme')).body).toMatchObject({ code: 'no_right' })
    const site = await siteWith('Old token', 'Still works')
    expect((await ask('POST', `/sites/${site.id}/publish`)).status).toBe(200)
    fake.elsewhere.set('right-example.com', [])
    const { body } = await ask<DomainRow>('POST', '/domains', { host: 'right-example.com' })
    expect(body.state).toBe('problem')
    expect(body.text).toContain('"DNS (Edit)"')
    await cloud.connectCloud(token)
    expect((await ask<DomainRow>('POST', `/domains/${body.id}/look`)).body.state).toBe('nameservers')
  })
})

describe('another Cloudflare account', () => {
  it('takes the websites along, and says where the old copy is', async () => {
    const other = fake.addAccount('Second'), site = await siteWith('Moving', 'On the move')
    await ask('POST', `/sites/${site.id}/publish`)
    const before = getSite(site.id).live!
    await cloud.connectCloud(fake.addToken([other]), other.id)
    await until(() => getSite(site.id).live!.account === other.id)
    expect(await text(`${getSite(site.id).url}/`)).toContain('On the move')
    expect(getSite(site.id).live).toMatchObject({ versionId: before.versionId, at: before.at })
    await until(() => db.select().from(notifications).all().some(n => n.title === 'Moving is in your new Cloudflare account now' && n.body!.includes(before.worker)))
  })
})
