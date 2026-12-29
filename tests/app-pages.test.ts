import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onSite as serverSite, PRIVATE_PATH, type PageAnswer, type PageJob } from '../shared/accounts.ts'
import type { AppNews } from '../shared/leads.ts'

type Page = string | { to: string } | 'never' | undefined
const hoisted = vi.hoisted(() => ({ dir: '', web: new Map<string, unknown>(), windows: [] as any[], sessions: new Map<string, any>(), views: [] as any[], cookies: [] as string[], own: null as any }))
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Contents extends Emitter {
    dom: JSDOM | null = null; url = ''; loading = false; muted = false; opened: string[] = []; popup: any; session: any; dead = false
    constructor(session: any) { super(); this.session = session }
    show(url: string, html: string) {
      const dom = new JSDOM(html, { url, runScripts: 'outside-only' }), { window } = dom, { prototype } = window.HTMLElement
      Object.defineProperties(prototype, { innerText: { get() { const seen = this.cloneNode(true); for (const e of seen.querySelectorAll('[style*="display: none"]')) e.remove(); return seen.textContent } }, offsetWidth: { get() { return 200 } }, scrollHeight: { get() { return Number(this.dataset.tall ?? 0) } }, clientHeight: { get() { return Number(this.dataset.high ?? 0) } }, clientWidth: { get() { return 100 } } })
      Object.assign(prototype, { checkVisibility(this: Element) { return !this.closest('[hidden], [style*="display: none"]') }, scrollTo(this: Element) { this.insertAdjacentHTML('beforeend', this.getAttribute('data-more') ?? '') } })
      Object.assign(this, { dom, url, loading: false })
      this.emit('dom-ready')
    }
    async loadURL(url: string): Promise<void> {
      this.opened.push(url)
      this.loading = true
      const page = hoisted.web.get(url) as Page
      if (page === 'never') return
      if (typeof page === 'string') return this.show(url, page)
      let stopped = false
      if (page) this.emit('will-redirect', { url: page.to, isMainFrame: true, preventDefault: () => { stopped = true } })
      if (page && !stopped) return this.loadURL(page.to)
      this.loading = false
      this.emit('did-fail-load', {}, page ? -3 : -105, '', url, true)
      throw new Error('not loaded')
    }
    async executeJavaScriptInIsolatedWorld(_world: number, [{ code }]: { code: string }[]) { const said = this.dom!.window.eval(code); return said && JSON.parse(JSON.stringify(said)) }
    isLoadingMainFrame() { return this.loading }
    stop() { this.loading = false }
    setAudioMuted(on: boolean) { this.muted = on }
    setWindowOpenHandler(fn: unknown) { this.popup = fn }
    getURL() { return this.url }
    getTitle() { return '' }
    getZoomFactor() { return 1 }
    isDestroyed() { return this.dead }
    close() { this.dead = true }
    get navigationHistory() { return { canGoBack: () => false, canGoForward: () => false } }
  }
  const newSession = (name: string) => Object.assign(new Emitter(), { name, cleared: 0, flushed: 0, clearData: async function (this: any) { this.cleared++ }, setPermissionRequestHandler(this: any, fn: unknown) { this.asks = fn }, setPermissionCheckHandler(this: any, fn: unknown) { this.checks = fn }, cookies: { flushStore: async () => { hoisted.sessions.get(name).flushed++ }, get: async ({ name }: { name: string }) => hoisted.cookies.filter(c => c === name) } })
  class BrowserWindow {
    webContents: Contents; gone = false; options: any
    constructor(options: any) { this.options = options; this.webContents = new Contents(options.webPreferences.session); hoisted.windows.push(this) }
    static fromWebContents() { return null }
    isDestroyed() { return this.gone }
    destroy() { this.gone = true }
  }
  return {
    app: { getPath: (what: string) => (what === 'userData' ? hoisted.dir : path.join(hoisted.dir, what)) }, dialog: {}, BrowserWindow,
    session: { fromPartition: (name: string) => { if (!hoisted.sessions.has(name)) hoisted.sessions.set(name, newSession(name)); return hoisted.sessions.get(name) } },
    WebContentsView: class { webContents: Contents; constructor({ webPreferences }: any) { this.webContents = new Contents(webPreferences.session); hoisted.views.push(this) } setVisible() {} setBackgroundColor() {} },
    utilityProcess: { fork: () => (hoisted.own = Object.assign(new Emitter(), { pid: 4242, kill() { hoisted.own.emit('exit', 0) } })) },
  }
})
hoisted.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-app-pages-'))
const pages = await import('../desktop/pages.ts'), sites = await import('../desktop/sites.ts'), { isOurs, startServer } = await import('../desktop/server.ts')
const HOME = 'https://www.social.example.com', at = (to: string) => `${HOME}${to}`, SIGN_IN = '<title>Sign in</title><input type="password">'
const crm = { status: 200, jobs: [] as PageJob[], gone: [] as string[], some: true, others: undefined as string[] | undefined, polls: 0, asked: [] as string[], answers: [] as { url: string; headers: any; answer: PageAnswer; at: number }[], open: null as (() => void) | null, room: null as ((id: string) => Promise<Response> | Response) | null }
const news = () => ({ job: crm.jobs.shift() ?? null, gone: crm.gone, some: crm.some, others: crm.others }), told: (AppNews | { outside: string })[] = [], exports: string[] = []
let free = true, begun = 0, count = 0
const says = (url: string, init: RequestInit = {}): Promise<Response> | Response => {
  if (url.endsWith('/health')) return Response.json(hoisted.own ? { ok: true, app: 'homou-crm', pid: 4242 } : {})
  if (init.method === 'POST') { crm.answers.push({ url, headers: init.headers, answer: JSON.parse(String(init.body)), at: Date.now() }); return Response.json({ ok: true }) }
  crm.polls++
  crm.asked.push(url.split('/pages')[1])
  const id = new URL(url).searchParams.get('in')
  if (id && crm.room) return crm.room(id)
  if (crm.status !== 200) return Response.json({ ...news(), some: false }, { status: crm.status })
  return crm.jobs.length || !crm.some ? Response.json(news()) : new Promise(done => { crm.open = () => { crm.open = null; done(Response.json(news(), { status: crm.status })) } })
}
vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => says(url, init))
pages.startPages({ crm: 'http://127.0.0.1:1/api', free: () => free, begins: () => { begun++ } })
sites.startSites({ window: () => ({ contentView: { addChildView() {}, removeChildView() {} } }) as never, place: () => '', ask: async (_place, to) => { exports.push(to); return Response.json({ id: 'file-1' }) }, isCrm: () => false, tell: said => { told.push(said) }, outside: to => { told.push({ outside: to }) }, menu: () => {} })

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms), newAccount = () => `account-made-up-${++count}`
type Ask = { do: 'scroll' } | { do: 'open'; url: string }
async function ask(id: string, what: Ask, run = 'run-1', home = HOME): Promise<PageAnswer> {
  const before = crm.answers.length
  crm.jobs.push({ id: `job-${++count}`, run, account: { id, url: home }, ...what })
  crm.open?.()
  void pages.askForWork()
  for (let i = 0; crm.answers.length === before && i < 700; i++) await pass(100)
  return crm.answers[before]?.answer
}
const open = (id: string, url: string, run?: string) => ask(id, { do: 'open', url }, run), living = () => hoisted.windows.filter(w => !w.gone)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  hoisted.web = new Map<string, Page>([[HOME, '<title>Home</title><p>Hello</p>'], [at('/anna'), '<title>Anna Example</title><p>Runs a bakery</p>'], [at('/login'), SIGN_IN]])
})
afterEach(async () => {
  Object.assign(crm, { status: 503, gone: [], some: true, others: [], jobs: [], room: null }); free = true
  crm.open?.()
  await pass(130_000)
  Object.assign(crm, { status: 200, polls: 0, answers: [], asked: [] })
  Object.assign(hoisted, { windows: [], views: [], cookies: [] })
  told.length = exports.length = begun = 0
  vi.useRealTimers()
})
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(hoisted.dir, { recursive: true, force: true }) })

describe('asking the CRM for a page to read', () => {
  it('reads it in the sign-in of the account, sends it back and asks again at once', async () => {
    const id = newAccount()
    expect(await open(id, at('/anna'))).toEqual({ url: at('/anna'), title: 'Anna Example', text: 'Runs a bakery', links: [], signedOut: false })
    expect(crm.answers[0]).toMatchObject({ url: `http://127.0.0.1:1/api/leads/app/pages/job-${count}`, headers: { 'x-crm': '1', 'content-type': 'application/json' } })
    await pass(0)
    expect([crm.polls, begun, pages.atWork(), hoisted.windows[0].webContents.session.name]).toEqual([2, 1, true, `persist:${id}`])
    await pass(301_000)
    expect(pages.atWork()).toBe(false)
  })
  it('asks once at a time, and waits for the next beat when the CRM says no', async () => {
    void pages.askForWork(); void pages.askForWork(); await pass(0)
    expect(crm.polls).toBe(1)
    crm.status = 503; crm.open?.(); await pass(90_000)
    expect(crm.polls).toBe(1)
    void pages.askForWork(); await pass(0)
    expect(crm.polls).toBe(2)
  })
  it('asks once a minute without an account, and at once after somebody signed in', async () => {
    crm.some = false
    for (let i = 0; i < 11; i++) { void pages.askForWork(); await pass(5_000) }
    expect(crm.polls).toBe(1)
    await pass(6_000); void pages.askForWork(); await pass(0)
    expect(crm.polls).toBe(2)
    pages.askSoon(); await pass(0)
    expect(crm.polls).toBe(3)
    void pages.askForWork(); await pass(0)
    expect(crm.polls).toBe(4)
  })
  it('does not ask while the app starts or quits', async () => {
    free = false
    void pages.askForWork(); await pass(0)
    expect(crm.polls).toBe(0)
  })
  it('asks only its own CRM', async () => {
    const folder = { root: hoisted.dir, port: 1, node: null, dev: false, notes: hoisted.dir }, whole = { ...folder, data: hoisted.dir }
    expect([isOurs(folder, null), isOurs(folder, { pid: 1 }), isOurs(folder, { pid: 1, inApp: true }), isOurs(whole, { pid: 1 }), isOurs(whole, { pid: 4242 })]).toEqual([false, true, false, false, false])
    expect(await startServer(whole, () => {})).toBeNull()
    expect([isOurs(whole, { pid: 1 }), isOurs(whole, { pid: 4242 })]).toEqual([false, true])
    hoisted.own.kill(); hoisted.own = null
  })
})

describe('the hidden page', () => {
  it('is never seen or heard, and opens, asks and downloads nothing', async () => {
    const id = newAccount()
    await open(id, at('/anna'))
    const [{ options, webContents: page }] = hoisted.windows, { session } = page, stopped = vi.fn(), answer = vi.fn()
    expect(options).toMatchObject({ show: false, focusable: false, width: 1280, height: 900, webPreferences: { disableDialogs: true, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } })
    expect([page.muted, page.popup({ url: at('/anna') })]).toEqual([true, { action: 'deny' }])
    session.emit('will-download', { preventDefault: stopped }, {}, page)
    expect([stopped.mock.calls.length, told, exports]).toEqual([1, [], []])
    for (const what of ['clipboard-sanitized-write', 'media', 'fullscreen', 'geolocation']) { session.asks(page, what, answer); expect(session.checks(page, what)).toBe(false) }
    expect(answer.mock.calls).toEqual([[false], [false], [false], [false]])
  })
  it('cannot print, which would stop the whole app with a dialog', async () => {
    await open(newAccount(), at('/anna'))
    const window = { print: () => 'a dialog' }, worlds: (() => void)[] = []
    new Function('require', fs.readFileSync(hoisted.windows[0].options.webPreferences.preload, 'utf8'))(() => ({ contextBridge: { executeInMainWorld: ({ func }: { func: () => void }) => { worlds.push(func) } } }))
    new Function('window', `(${worlds[0]})()`)(window)
    expect(window.print()).toBeUndefined()
  })
  it('stays one per run and account, and closes two minutes after its last page', async () => {
    const [one, two] = [newAccount(), newAccount()]
    await open(one, at('/anna')); await open(one, HOME)
    expect(living()).toHaveLength(1)
    await open(two, at('/anna')); await open(one, at('/anna'), 'run-2')
    expect(living().map(w => w.webContents.session.name)).toEqual([`persist:${one}`, `persist:${two}`, `persist:${one}`])
    await pass(100_000); await open(one, HOME); await pass(100_000)
    expect(living()).toHaveLength(1)
    await pass(21_000)
    expect(living()).toHaveLength(0)
  })
  it('scrolls the page and its biggest part, and gives what is there then', async () => {
    const id = newAccount()
    hoisted.web.set(at('/feed'), '<body data-more="<p>More of the page</p>"><div data-tall="900" data-high="300" data-more="<p>More of the part</p>" style="overflow-y:auto">Part</div><ul data-tall="900" data-high="90" data-more="<li>Small</li>" style="overflow-y:auto"></ul></body>')
    expect(await open(id, at('/feed'))).toMatchObject({ text: 'Part' })
    expect(await ask(id, { do: 'scroll' })).toMatchObject({ text: 'PartMore of the partMore of the page' })
  })
  it('has nothing to scroll before a page of that account is open', async () => {
    const id = newAccount()
    await open(newAccount(), at('/anna'))
    expect(await ask(id, { do: 'scroll' })).toEqual({ problem: 'No page of this account is open' })
    await open(id, at('/anna'))
    expect(await ask(id, { do: 'scroll' }, 'run-2')).toEqual({ problem: 'No page of this account is open' })
  })
  it('waits until the words on the page stand still, ten seconds at the most', async () => {
    const id = newAccount(), started = Date.now(), answer = open(id, at('/anna'))
    await pass(1_500); hoisted.windows[0].webContents.dom.window.document.body.append(' in Oakland')
    expect(await answer).toMatchObject({ text: 'Runs a bakery in Oakland' })
    expect(crm.answers[0].at - started).toBeLessThan(5_000)
    const from = Date.now(), restless = open(id, at('/anna'))
    for (let i = 0; i < 40; i++) { hoisted.windows[0].webContents.dom.window.document.body.append('.'); await pass(300) }
    expect(await restless).toHaveProperty('text')
    expect(Math.round((crm.answers[1].at - from) / 1000)).toBe(10)
  })
  it('gives 40,000 characters and 150 links at the most, the start of a page and the end after scrolling', async () => {
    const id = newAccount()
    hoisted.web.set(at('/long'), Array.from({ length: 5_000 }, (_, i) => `<a href="/p/${i}">Person ${i}, </a>`).join(''))
    const [top, end] = [await open(id, at('/long')), await ask(id, { do: 'scroll' })] as Extract<PageAnswer, { url: string }>[]
    expect([top.text.length, top.links.length, top.links[0]]).toEqual([40_000, 150, { text: 'Person 0,', url: at('/p/0') }])
    expect([end.text.length, end.text.slice(-13), end.links.length, end.links.at(-1)]).toEqual([40_000, 'Person 4999, ', 150, { text: 'Person 4999,', url: at('/p/4999') }])
  })
  it('passes on links people can see, each once', async () => {
    hoisted.web.set(at('/links'), '<a href="/a#top">One</a><a href="/a">Again</a><a href="/app#/two">Two</a><a hidden href="/b">Unseen</a><a href="/c"></a><a href="mailto:name@example.com">Mail</a>')
    expect(await open(newAccount(), at('/links'))).toMatchObject({ links: [{ text: 'One', url: at('/a') }, { text: 'Two', url: at('/app#/two') }] })
  })
  it('gives up on a page that never comes after 20 seconds, and on one that hangs after 40', async () => {
    const id = newAccount(), started = Date.now()
    hoisted.web.set(at('/never'), 'never')
    expect(await open(id, at('/never'))).toEqual({ problem: 'That page did not load' })
    expect(Math.round((Date.now() - started) / 1000)).toBe(20)
    expect(await open(id, at('/nowhere'))).toEqual({ problem: 'That page did not load' })
    const from = Date.now(), answer = open(id, at('/anna'))
    await pass(300); living()[0].webContents.executeJavaScriptInIsolatedWorld = () => new Promise(() => {})
    expect(await answer).toEqual({ problem: 'That page did not load' })
    expect([Math.round((Date.now() - from) / 1000), living()]).toEqual([40, []])
  })
})

const PRIVATE: Record<string, string> = {
  'LinkedIn': '<aside id="msg-overlay" class="msg-overlay-container-reflow"><div class="msg-overlay-list-bubble"><a href="/in/ben">Ben</a> SECRET</div></aside>',
  'a chat at LinkedIn': '<div class="msg-overlay-conversation-bubble msg-overlay-conversation-bubble--is-active">SECRET</div>',
  'Facebook': '<div data-pagelet="ChatTab"><a href="/ben">Ben</a> SECRET</div><div role="dialog" aria-label="Messenger">SECRET</div><div role="dialog" aria-label="Notifications">SECRET</div>',
  'the list of chats at Facebook': '<div role="grid" aria-label="Chats"><span>SECRET</span></div><a href="/messages/t/123/">Ben: SECRET</a>',
  'Instagram': '<div data-pagelet="IGDChatTabsRootContentOffMsys">Messages SECRET</div><a href="/direct/t/123/">Ben SECRET</a>',
  'X': '<div data-testid="DMDrawer">SECRET</div><div data-testid="chat-drawer-root">SECRET</div><div data-testid="xchatEmbedDrawer">SECRET</div>',
  'any other site': '<section aria-label="Notifications alt+T">SECRET</section><div role="log">SECRET</div><div role="complementary" aria-label="Chat with us">SECRET</div>',
}
describe('what somebody wrote to you', () => {
  for (const [site, boxes] of Object.entries(PRIVATE)) it(`is left out of the text and the links: ${site}`, async () => {
    const id = newAccount()
    hoisted.web.set(at('/anna'), `<p>Runs a bakery</p>${boxes}<a href="/anna/posts">Posts</a>`)
    const seen = await open(id, at('/anna'))
    expect(seen).toMatchObject({ text: 'Runs a bakeryPosts', links: [{ text: 'Posts', url: at('/anna/posts') }] })
    hoisted.windows[0].webContents.dom.window.document.body.insertAdjacentHTML('beforeend', boxes)
    expect(JSON.stringify(await ask(id, { do: 'scroll' }))).not.toContain('SECRET')
  })
  it('takes nothing else along', async () => {
    const page = '<main><section aria-label="Chatham House posts">Posts of a company</section><div role="list" aria-label="Message from the founder">We bake</div><a href="/company/chatham-house">Chatham House</a><a href="/in/mailchimp">Mailchimp</a><p aria-label="Messages">Words</p></main>'
    hoisted.web.set(at('/anna'), page)
    expect(await open(newAccount(), at('/anna'))).toMatchObject({ text: 'Posts of a companyWe bakeChatham HouseMailchimpWords', links: [{ text: 'Chatham House' }, { text: 'Mailchimp' }] })
  })
  it('stays on the page somebody signs in on', async () => {
    const id = newAccount()
    hoisted.web.set(HOME, '<p>Hello</p><div data-pagelet="ChatTab">Ben</div>')
    sites.openSite(id, HOME); await pass(0)
    expect(await pages.signedIn(id)).toMatchObject({ in: true })
    expect(hoisted.views[0].webContents.dom.window.document.querySelector('[style]')).toBeNull()
    sites.closeSite(id)
  })
})

describe('several workspaces', () => {
  const B = 'bbbbbbbb', C = 'cccccccc', open: (() => void)[] = [], nothing = () => new Promise<Response>(done => { open.push(() => done(Response.json({}, { status: 503 }))) }), said = (job: PageJob | null, more = {}) => Response.json({ job, gone: [], some: true, ...more })
  const job = (id: string, account: string, url: string): PageJob => ({ id, run: 'run-1', account: { id: account, url: HOME }, do: 'open', url })
  afterEach(() => { for (const end of open.splice(0)) end() })
  it('hears of the others at once, and has one line open to each', async () => {
    crm.others = [B, C]
    crm.room = nothing
    pages.askForWork(); await pass(0)
    crm.open?.(); await pass(0)
    pages.askForWork(); await pass(0)
    expect(crm.asked.toSorted()).toEqual(['', '', `?in=${B}`, `?in=${C}`])
  })
  it('sends each answer where its page was asked for, and opens one page after the other', async () => {
    const [mine, theirs] = [newAccount(), newAccount()], jobs = [job('job-b', theirs, at('/anna'))]
    crm.others = [B]
    crm.room = () => { const next = jobs.shift(); return next ? said(next) : nothing() }
    crm.jobs.push(job('job-a', mine, HOME))
    pages.askForWork()
    for (let i = 0; crm.answers.length < 2 && i < 300; i++) { await pass(100); expect(hoisted.windows.filter(w => w.webContents.loading).length).toBeLessThan(2) }
    expect(crm.answers.map(a => [a.url.split('/pages/')[1], a.answer])).toEqual([['job-a', expect.objectContaining({ title: 'Home' })], [`job-b?in=${B}`, expect.objectContaining({ title: 'Anna Example' })]])
    expect(crm.answers[1].at - crm.answers[0].at).toBeGreaterThan(1_900)
    expect(living().map(w => w.webContents.session.name)).toEqual([`persist:${mine}`, `persist:${theirs}`])
  })
  it('goes on with the others while one has no account, and stops with one that is gone', async () => {
    crm.others = [B, C]; crm.some = false
    await pass(200_000)
    crm.room = id => (id === B ? said(null, { some: false }) : Response.json({ code: 'not_found' }, { status: 404 }))
    pages.askForWork(); await pass(0)
    const { length } = crm.asked
    for (let i = 0; i < 6; i++) { pages.askForWork(); await pass(5_000) }
    expect(crm.asked.slice(length)).toEqual(Array(6).fill(`?in=${C}`))
    crm.others = []; await pass(31_000); pages.askForWork(); await pass(0)
    crm.asked.length = 0
    pages.askSoon(); await pass(0)
    expect(crm.asked).toEqual([''])
  })
})

describe('staying where it may be', () => {
  const ADDRESSES = [HOME, 'https://social.example.com/a', 'https://uk.social.example.com/a', 'http://www.social.example.com', 'https://example.com', 'https://notsocial.example.com', 'https://social.example.com.example.org', 'https://example.org/social.example.com', 'about:blank']
  it('takes the same addresses for the site as the server does', () => {
    for (const account of [HOME, 'https://social.example.com', 'https://app.example.com']) for (const address of ADDRESSES) expect([address, pages.onSite(address, account)]).toEqual([address, serverSite(address, account)])
    expect(ADDRESSES.filter(address => pages.onSite(address, HOME))).toHaveLength(3)
  })
  it('takes the same addresses for signing out as the server does', () => {
    for (const to of ['/logout', '/log-out', '/signout', '/sign-out/', '/m/logout/', '/accounts/logout', '/Logout']) expect([to, pages.signsOut(at(to)), PRIVATE_PATH.test(to)]).toEqual([to, true, true])
    for (const to of ['/', '/anna', '/blog/logout-pages', '/logouts']) expect([to, pages.signsOut(at(to)), PRIVATE_PATH.test(to)]).toEqual([to, false, false])
    for (const to of ['/logout.php', '/sign-out.aspx']) expect([to, pages.signsOut(at(to)), PRIVATE_PATH.test(to)]).toEqual([to, true, true])
    for (const to of ['/settings.html', '/inbox.php', '/messages.do']) expect([to, PRIVATE_PATH.test(to)]).toEqual([to, true])
    for (const to of ['/in/mailchimp', '/company/chatham-house', '/company/direct-line-group', '/in/security-expert']) expect([to, PRIVATE_PATH.test(to)]).toEqual([to, false])
  })
  it('opens no other site, nothing that signs out and no sign-in page', async () => {
    const id = newAccount()
    for (const url of ['https://example.org/', 'http://www.social.example.com/', at('/logout'), at('/login')]) expect(await open(id, url)).toEqual({ problem: 'That page cannot be opened' })
    expect(await open('lead-made-up-1', HOME)).toEqual({ problem: 'That page cannot be opened' })
    expect(hoisted.windows).toEqual([])
  })
  it('stops a page or a redirect that goes there by itself', async () => {
    const id = newAccount()
    await open(id, at('/anna'))
    const [{ webContents: page }] = hoisted.windows, goes = (what: string, url: string, isMainFrame = true) => { let stopped = false; page.emit(what, { url, isMainFrame, preventDefault: () => { stopped = true } }); return stopped }
    for (const what of ['will-navigate', 'will-redirect']) expect([what, goes(what, 'https://example.org/'), goes(what, at('/logout')), goes(what, at('/anna')), goes(what, 'https://ads.example.org/', false)]).toEqual([what, true, true, false, false])
    hoisted.web.set(at('/away'), { to: 'https://example.org/' }).set(at('/out'), { to: at('/logout') })
    expect(await open(id, at('/away'))).toEqual({ problem: 'That page cannot be read with this account' })
    expect(await open(id, at('/out'))).toEqual({ problem: 'That page did not load' })
    expect(hoisted.windows.flatMap(w => w.webContents.opened).filter((url: string) => /logout|example\.org/.test(url))).toEqual([])
  })
})

describe('signed out', () => {
  const LEAVES = { 'a password field': SIGN_IN, 'an address to sign in': { to: at('/uas/login') }, 'another site': { to: 'https://sso.example.org/' } }
  for (const [how, page] of Object.entries(LEAVES)) it(`is only said when the start of the account asks too: ${how}`, async () => {
    const id = newAccount()
    hoisted.web.set(at('/uas/login'), '<p>Who are you?</p>').set(at('/anna'), page)
    expect(await open(id, at('/anna'))).toEqual({ problem: 'That page cannot be read with this account' })
    expect(await ask(id, { do: 'scroll' })).toEqual({ problem: 'No page of this account is open' })
    hoisted.web.set(HOME, page)
    expect(await open(id, at('/anna'))).toMatchObject({ signedOut: true })
    expect(living()).toEqual([])
  })
  const OUT: Record<string, { home: string; members: string; cookie: string; shows: Page }> = {
    LinkedIn: { home: 'https://www.linkedin.com', members: 'https://www.linkedin.com/feed/', cookie: 'li_at', shows: { to: 'https://www.linkedin.com/login/' } },
    X: { home: 'https://x.com', members: 'https://x.com/home', cookie: 'auth_token', shows: { to: 'https://x.com/' } },
    Instagram: { home: 'https://www.instagram.com', members: 'https://www.instagram.com/', cookie: 'sessionid', shows: SIGN_IN },
    Facebook: { home: 'https://www.facebook.com', members: 'https://www.facebook.com/', cookie: 'c_user', shows: SIGN_IN },
  }
  for (const [site, { home, members, cookie, shows }] of Object.entries(OUT)) it(`is noticed at ${site}, which shows everybody a part of the page`, async () => {
    const id = newAccount(), url = `${home}/anna`, look = () => ask(id, { do: 'open', url }, 'run-1', home), opened = () => hoisted.windows.flatMap(w => w.webContents.opened)
    hoisted.web.set(url, '<p>Runs a bakery</p>').set('https://x.com/', '<p>Join today</p>').set('https://www.linkedin.com/login/', '<p>Welcome back</p>').set(members, shows)
    expect(await look()).toMatchObject({ signedOut: true, text: '' })
    expect(opened()).not.toContain(url)
    hoisted.cookies = [cookie]; hoisted.windows = []
    expect(await look()).toMatchObject({ signedOut: false, text: 'Runs a bakery' })
    expect(opened()).toEqual([url])
    hoisted.cookies = []; hoisted.web.set(members, '<p>What is new</p>')
    expect(await look()).toMatchObject({ signedOut: false, text: 'Runs a bakery' })
  })
  it('is known at such a site before somebody has signed in there', async () => {
    const id = newAccount(), home = 'https://x.com'
    hoisted.web.set(home, '<p>Join today</p>')
    sites.openSite(id, home); await pass(0)
    expect(await pages.signedIn(id)).toEqual({ in: false, url: home })
    hoisted.cookies = ['auth_token']
    expect(await pages.signedIn(id)).toEqual({ in: true, url: home })
    sites.closeSite(id)
  })
  it('is not said for a password field nobody sees', async () => {
    hoisted.web.set(at('/anna'), '<p>Runs a bakery</p><div hidden><input type="password"></div>')
    expect(await open(newAccount(), at('/anna'))).toMatchObject({ signedOut: false })
  })
  it('knows in the window for signing in whether somebody is through, and keeps the sign-in on disk', async () => {
    const id = newAccount()
    hoisted.web.set(HOME, { to: at('/login') })
    sites.openSite(id, HOME); await pass(0)
    expect(await pages.signedIn(id)).toEqual({ in: false, url: HOME })
    hoisted.views[0].webContents.show('https://sso.example.org/choose', '<p>Choose an account</p>')
    expect(await pages.signedIn(id)).toEqual({ in: false, url: 'https://sso.example.org' })
    hoisted.views[0].webContents.show(at('/feed?new=1'), '<p>Hello</p>')
    expect(await pages.signedIn(id)).toEqual({ in: true, url: HOME })
    expect(hoisted.sessions.get(`persist:${id}`).flushed).toBe(3)
    sites.closeSite(id)
    expect(hoisted.views[0].webContents.dead).toBe(true)
    await expect(pages.signedIn(id)).rejects.toThrow('not open')
  })
  it('saves a list that is downloaded there like any file, and brings none of it into the CRM', async () => {
    const id = newAccount(), item = () => Object.assign(new EventEmitter(), { getFilename: () => 'people.csv', getMimeType: () => 'text/csv', setSavePath: vi.fn((to: string) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, 'Name') }) }), [mine, lead] = [item(), item()]
    sites.openSite(id, HOME); sites.openSite('platform', HOME)
    hoisted.sessions.get(`persist:${id}`).emit('will-download', {}, mine, hoisted.views[0].webContents)
    hoisted.sessions.get('persist:lead-platform').emit('will-download', {}, lead, hoisted.views[1].webContents)
    expect([mine, lead].map(i => path.dirname(i.setSavePath.mock.calls[0][0]))).toEqual([path.join(hoisted.dir, 'downloads'), path.join(hoisted.dir, 'temp')])
    lead.emit('done', {}, 'completed'); await pass(0)
    expect(exports).toEqual(['/leads/files?name=people.csv&site=platform'])
    sites.closeOthers([])
  })
})

describe('accounts that were removed', () => {
  const folder = (id: string) => path.join(hoisted.dir, 'Partitions', id), keep = (id: string) => { fs.mkdirSync(folder(id), { recursive: true }); return id }
  it('loses its sign-in, and no other account does', async () => {
    const [used, before, other, missing] = [newAccount(), keep(newAccount()), keep(newAccount()), newAccount()]
    keep('lead-platform')
    await open(used, at('/anna')); await open(missing, at('/anna'))
    crm.gone = [used, before, 'lead-platform', '../Partitions', `${before}/../${other}`]
    crm.open?.(); await pass(0)
    expect([used, missing].map(id => hoisted.sessions.get(`persist:${id}`).cleared)).toEqual([1, 0])
    expect(living().map(w => w.webContents.session.name)).toEqual([`persist:${missing}`])
    expect([before, other, 'lead-platform'].map(id => fs.existsSync(folder(id)))).toEqual([false, true, true])
    crm.open?.(); await pass(0)
    expect(hoisted.sessions.get(`persist:${used}`).cleared).toBe(1)
  })
  it('is emptied at once when somebody does not go through with a new one, and again when it is removed later', async () => {
    const id = newAccount(), other = newAccount()
    sites.openSite(id, HOME); sites.openSite(other, HOME)
    const { session } = hoisted.views[0].webContents
    await sites.forget(id)
    expect([session.cleared, hoisted.views.map(v => v.webContents.dead), hoisted.sessions.get(`persist:${other}`).cleared]).toEqual([1, [true, false], 0])
    sites.openSite(id, HOME); await sites.forget(id)
    expect(session.cleared).toBe(2)
    crm.gone = [id]
    pages.askForWork(); await pass(0); crm.open?.(); await pass(0); crm.open?.(); await pass(0)
    expect(session.cleared).toBe(3)
    sites.closeOthers([])
  })
  it('hears of it only from an answer that is one', async () => {
    const id = keep(newAccount())
    Object.assign(crm, { status: 503, gone: [id] })
    void pages.askForWork(); await pass(0)
    expect([crm.polls, fs.existsSync(folder(id))]).toEqual([1, true])
    crm.status = 200; crm.some = false; await pass(60_000)
    void pages.askForWork(); await pass(0)
    expect(fs.existsSync(folder(id))).toBe(false)
  })
})

describe('what the app is made of', () => {
  const read = (file: string) => fs.readFileSync(path.join(import.meta.dirname, '../desktop', file), 'utf8')
  it('has every file its parts ask for in the app that is made from a folder', () => {
    const list = [...read('build.ts').match(/for \(const file of \[(.*?)\]\)/)![1].matchAll(/'([^']+)'/g)].map(m => m[1]), parts = list.filter(f => /\.(ts|cjs)$/.test(f))
    const wants = parts.flatMap(f => [...read(f).matchAll(/^import (?!type\b).*from '\.\/([^']+)'|import\.meta\.dirname, '([\w.-]+\.cjs)'/gm)].map(m => m[1] ?? m[2]))
    expect(wants).toEqual(expect.arrayContaining(['pages.ts', 'quiet.cjs', 'preload.cjs']))
    expect(wants.filter(f => !list.includes(f))).toEqual([])
    for (const f of parts) expect([f, read(f).match(/^import (?!type\b).*from '\.\.\/.*$/m)]).toEqual([f, null])
  })
  it.each(['darwin', 'win32', 'linux'])('tells the page that it can sign in to accounts: %s', platform => {
    const shown: Record<string, unknown> = {}, electron = { contextBridge: { exposeInMainWorld: (name: string, what: unknown) => { shown[name] = what } }, ipcRenderer: {} }
    new Function('require', 'location', 'process', read('preload.cjs'))((name: string) => (name === 'electron' ? electron : createRequire(import.meta.url)(name)), { protocol: 'http:' }, { ...process, platform, getSystemVersion: () => '10.0.26100' })
    expect(shown.crmApp).toMatchObject({ accounts: true })
  })
})
