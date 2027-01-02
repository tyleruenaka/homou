import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { TABLES, type Env } from '../cloud/store.ts'
import { cleanUp } from '../cloud/track.ts'
import page from '../cloud/worker.ts'
import { FakeCloudflare, fakeD1 } from './cloud-fake.ts'

const { db, emailEvents, emailSends, messages } = await import('../server/db/index.ts')
const { app } = await import('../server/app.ts')
const { eventsSettled, onEvent } = await import('../server/lib/bus.ts')
const { getSetting, setAccount, setSetting } = await import('../server/lib/settings.ts')
const { createContact, getContact } = await import('../server/services/contacts.ts')
const { sendMessage } = await import('../server/services/messages.ts')
const { dress } = await import('../server/services/email-dress.ts')
const cloud = await import('../server/providers/cloud.ts')
const { timing, useFakeCloudflare, TOKEN_URL } = await import('../server/providers/cloud-setup.ts')
const { judge } = await import('../server/providers/cloud-judge.ts')
type Hit = Parameters<typeof judge>[0][number]

const post = async (path: string, body: unknown = {}) => { const res = await app.request(`http://localhost:4747/api/cloud${path}`, { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15'
const GMAIL = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)'
const MINUTE = 60_000

let fake: FakeCloudflare
beforeAll(async () => {
  fake = await new FakeCloudflare().start()
  useFakeCloudflare(fake.url)
  Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 })
  setSetting('practice_mode', true)
  setAccount({ businessName: 'Acme & Söhne LLC' })
  cloud.startCloud()
})
afterAll(() => fake.stop())
beforeEach(() => { fake.trouble = null; fake.apiTrouble = null; fake.stats.full = false; vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('the page by itself', () => {
  const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(), SYNC_KEY: 'sync-key', SIGN_KEY: 'sign-key' }
  for (const sql of TABLES) env.DB.sqlite.exec(sql)
  const jobs: Promise<unknown>[] = []
  const ask = async (path: string, init: RequestInit & { net?: string } = {}) => {
    const request = new Request(`https://go.test.workers.dev${path}`, { ...init, headers: { 'user-agent': SAFARI, 'cf-connecting-ip': crypto.randomUUID(), ...init.headers } })
    Object.assign(request, { cf: { asOrganization: init.net ?? 'Comcast' } })
    const res = await page.fetch(request, env, { waitUntil: p => { jobs.push(p) } })
    await Promise.all(jobs.splice(0))
    return res
  }
  const key = { authorization: 'Bearer sync-key' }
  const rows = () => env.DB.sqlite.prepare('select * from events order by n').all() as { n: number; kind: string; token: string; data: string }[]
  const TOKEN = 'abcdefghijklmnop'

  it('answers with a picture nobody keeps, and writes down no address', async () => {
    const res = await ask(`/o/${TOKEN}.gif`, { headers: { 'cf-connecting-ip': '198.51.100.77', 'user-agent': 'x'.repeat(5_000) } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/gif')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 6).toString()).toBe('GIF89a')
    const [row] = rows()
    expect(row).toMatchObject({ kind: 'open', token: TOKEN })
    expect(row.data).not.toContain('198.51.100.77')
    expect(row.data.length).toBeLessThan(400)
    await ask(`/o/${TOKEN}.gif`, { method: 'HEAD' })
    await ask('/o/short.gif')
    await ask(`/o/${'x'.repeat(3000)}.gif`)
    expect(rows()).toHaveLength(1)
  })
  it('stops writing down an email that is opened over and over', async () => {
    for (let i = 0; i < 60; i++) await ask('/o/floodfloodfloodf.gif')
    expect(rows().filter(r => r.token === 'floodfloodfloodf')).toHaveLength(40)
  })
  it('stops counting for an address that asks too often, but still shows the picture', async () => {
    const before = rows().length
    let last: Response | undefined
    for (let i = 0; i < 400; i++) last = await ask(`/o/busybusybusy${String(i).padStart(4, '0')}.gif`, { headers: { 'cf-connecting-ip': '198.51.100.1' } })
    expect(last!.status).toBe(200)
    expect(rows().length - before).toBe(300)
  })
  it('never sends anyone to an address the CRM did not sign', async () => {
    const { createHmac } = await import('node:crypto')
    const url = 'https://acme.com/a?b=1&c=ü', sig = (text: string, secret = 'sign-key') => createHmac('sha256', secret).update(text).digest('base64url')
    const good = sig(`${TOKEN}\n0\n${url}`), before = rows().length
    const res = await ask(`/c/${TOKEN}/0/${good}?u=${encodeURIComponent(url)}`)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(new URL(url).href)
    expect(rows().length).toBe(before + 1)
    const refused = [
      `/c/${TOKEN}/0/${good}?u=${encodeURIComponent('https://evil.com/')}`, `/c/${TOKEN}/1/${good}?u=${encodeURIComponent(url)}`, `/c/bbcdefghijklmnop/0/${good}?u=${encodeURIComponent(url)}`,
      `/c/${TOKEN}/0/${sig(`${TOKEN}\n0\n${url}`, 'other')}?u=${encodeURIComponent(url)}`, `/c/${TOKEN}/0/${good.slice(0, -2)}?u=${encodeURIComponent(url)}`, `/c/${TOKEN}/0/%00%ff?u=${encodeURIComponent(url)}`, `/c/${TOKEN}/0/x?u=//evil.com`, `/c/${TOKEN}/0/${good}`,
      `/c/${TOKEN}/0/${sig(`${TOKEN}\n0\njavascript:alert(1)`)}?u=${encodeURIComponent('javascript:alert(1)')}`,
    ]
    for (const path of refused) {
      const no = await ask(path)
      expect([no.status, no.headers.get('location')], path).toEqual([400, null])
      expect(await no.text()).not.toContain('evil.com')
    }
    expect(rows().length).toBe(before + 1)
  })
  it('asks before it unsubscribes, and takes one click from a mail app', async () => {
    const form = await ask('/u/unsubunsubunsubu')
    expect(await form.text()).toContain('<form method="post">')
    expect(form.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(rows().some(r => r.kind === 'unsubscribe')).toBe(false)
    for (let i = 0; i < 3; i++) expect((await ask('/u/unsubunsubunsubu', { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(200)
    expect(rows().filter(r => r.kind === 'unsubscribe')).toHaveLength(1)
  })
  it('says so when an unsubscribe could not be saved', async () => {
    const DB = env.DB
    env.DB = fakeD1(DB.sqlite, { written: 0, full: true })
    const res = await ask('/u/nosavenosavenosa', { method: 'POST' })
    env.DB = DB
    expect(res.status).toBe(503)
    expect(await res.text()).toContain('Reply to the email')
  })
  it('only calls it the limit for today when that is what it is', async () => {
    const failing = (message: string) => page.fetch(new Request('https://go.test.workers.dev/sync/pull', { headers: key }), { ...env, DB: { prepare: () => { throw new Error(message) }, batch: async () => [] } }, { waitUntil() {} })
    expect((await failing("D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.")).status).toBe(429)
    expect((await failing("D1_ERROR: D1 DB exceeded its CPU time limit and was reset.")).status).toBe(500)
    expect((await failing('D1_ERROR: Exceeded maximum DB size.')).status).toBe(500)
  })
  it('only lets the CRM in', async () => {
    for (const authorization of ['', 'Bearer', 'Bearer sync-keY', 'sync-key']) expect((await ask('/sync/pull', { headers: { authorization } })).status).toBe(401)
    expect((await ask('/sync/push', { method: 'POST', body: '{"config":{"page":{"name":"x"}}}' })).status).toBe(401)
    expect((await ask('/sync/push', { method: 'POST', body: `{"config":{"a":"${'x'.repeat(1_000_001)}"}}`, headers: key })).status).toBe(400)
  })
  it('keeps documents, and shows the name on the unsubscribe page without letting it be markup', async () => {
    await ask('/sync/push', { method: 'POST', headers: key, body: JSON.stringify({ config: { page: { name: '<b>Acme</b>' }, gone: null } }) })
    const html = await (await ask('/u/unsubunsubunsubu')).text()
    expect(html).toContain('&lt;b&gt;Acme&lt;/b&gt;')
    expect(html).not.toContain('<b>Acme')
  })
  it('hands out what happened in order, and lets go only of what was collected', async () => {
    const all = (await (await ask('/sync/pull?after=0', { headers: key })).json() as any).events.map((e: any) => e.n)
    expect(all).toEqual([...all].sort((a, b) => a - b))
    const ns = all.filter((n: number) => n !== all[0])
    await ask('/sync/ack', { method: 'POST', headers: key, body: JSON.stringify({ ns }) })
    expect(rows().map(r => r.n)).toEqual([all[0]])
    await ask('/sync/ack', { method: 'POST', headers: key, body: JSON.stringify({ ns: [all[0]] }) })
    await ask(`/o/${TOKEN}.gif`)
    expect(rows()[0].n).toBeGreaterThan(Math.max(...all))
  })
  it('forgets old opens, never bookings or unsubscribes', async () => {
    env.DB.sqlite.exec("delete from events; insert into events (kind, at, data) values ('open', 1, '{}'), ('unsubscribe', 1, '{}'), ('booking', 1, '{}')")
    await cleanUp(env)
    expect(rows().map(r => r.kind)).toEqual(['unsubscribe', 'booking'])
  })
  it('has a page for everything else', async () => {
    expect((await ask('/')).status).toBe(200)
    for (const path of ['/nothing', '/o/', '/c/x', '/api/other', '/sync/none']) expect((await ask(path)).status, path).toBeGreaterThanOrEqual(400)
  })
})

describe('telling people from machines', () => {
  let n = 0
  const hit = (over: Partial<Hit> = {}): Hit => ({ n: ++n, kind: 'open', token: 'one', at: 10 * MINUTE, ua: SAFARI, net: 'Comcast Cable', ...over })
  const email = () => ({ sentAt: 1, links: 3 })
  const alone = (over: Partial<Hit>, sentAt = 1) => { const h = hit(over); return judge([h], () => ({ sentAt, links: 3 })).get(h.n) }

  it('counts people', () => {
    expect(alone({})).toBeNull()
    expect(alone({ ua: GMAIL, net: 'Google LLC' })).toBeNull()
    expect(alone({ ua: 'YahooMailProxy; https://help.yahoo.com/kb/yahoo-mail-proxy-SLN28749.html', net: 'Yahoo' })).toBeNull()
    expect(alone({ ua: 'Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 10.0; WOW64; Trident/7.0; Microsoft Outlook 16.0.4266; ms-office; MSOffice 16)' })).toBeNull()
    expect(alone({ ua: 'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 50) AppleWebKit/537.36 Chrome/129.0 Mobile Safari/537.36' })).toBeNull()
    expect(alone({ kind: 'click', link: 0 })).toBeNull()
    // Apple's private relay, and Google's own internet line for homes.
    expect(alone({ kind: 'click', link: 0, net: 'Akamai Technologies' })).toBeNull()
    expect(alone({ kind: 'click', link: 0, net: 'Google Fiber Inc.' })).toBeNull()
    // Outlook on the web shows pictures through Microsoft.
    expect(alone({ net: 'Microsoft Corporation' })).toBeNull()
  })
  it.each([
    ['Apple Mail', { ua: 'Mozilla/5.0', net: 'Apple Inc.' }], ['Barracuda', { net: 'Barracuda Networks, Inc.' }], ['Proofpoint', { net: 'Proofpoint, Inc.' }], ['Mimecast', { net: 'Mimecast Services Limited' }],
    ['Safe Links', { kind: 'click', link: 0, net: 'Microsoft Corporation' }], ['Google checking links', { kind: 'click', link: 0, net: 'Google LLC' }], ['a scanner on rented computers', { net: 'Amazon.com, Inc.' }],
    ['a chat preview', { kind: 'click', link: 0, ua: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' }], ['a script', { ua: 'python-requests/2.32' }], ['nobody at all', { ua: '' }], ['looking ahead', { pre: true }],
  ] as [string, Partial<Hit>][])('leaves out %s', (_, over) => { expect(alone(over)).toEqual(expect.any(String)) })
  it('leaves out what comes seconds after sending, even through Gmail', () => {
    expect(alone({ at: 103_000, ua: GMAIL }, 100_000)).toMatch(/too soon/i)
    expect(alone({ at: 99_000 }, 100_000)).toMatch(/too soon/i)
    expect(alone({ at: 130_000 }, 100_000)).toBeNull()
    expect(alone({ at: 160_000, net: 'Microsoft Corporation' }, 100_000)).toMatch(/Microsoft/)
  })
  it('leaves out someone who opens every link at once, and their open with it', () => {
    const at = 10 * MINUTE, hits = [hit({ at: at - 500 }), ...[0, 1, 2].map(link => hit({ kind: 'click', link, at: at + link * 300 }))]
    expect([...judge(hits, email).values()].every(Boolean)).toBe(true)
    const person = [hit({ at }), hit({ kind: 'click', link: 0, at }), hit({ kind: 'click', link: 1, at: at + 2_000 }), hit({ kind: 'click', link: 2, at: at + MINUTE })]
    expect([...judge(person, email).values()]).toEqual([null, null, null, null])
    // One link is all there is, so clicking it proves nothing.
    const only = hit({ kind: 'click', link: 0 })
    expect(judge([only], () => ({ sentAt: 1, links: 1 })).get(only.n)).toBeNull()
  })
  it('leaves out one network going through many emails at once, but not Gmail readers', () => {
    const pile = (ua: string, count: number, gap: number) => Array.from({ length: count }, (_, i) => hit({ token: `t${i}`, at: 10 * MINUTE + i * gap, ua }))
    const many = pile(SAFARI, 8, 200)
    expect([...judge(many, email).values()].filter(Boolean)).toHaveLength(8)
    expect([...judge(pile(GMAIL, 50, 10), email).values()].filter(Boolean)).toHaveLength(0)
    expect([...judge(pile(SAFARI, 4, 10), email).values()].filter(Boolean)).toHaveLength(0)
    expect([...judge(pile(SAFARI, 8, 20_000), email).values()].filter(Boolean)).toHaveLength(0)
  })
  it('stays quick with a flood', () => {
    const flood = Array.from({ length: 50_000 }, (_, i) => hit({ token: `t${i % 5_000}`, at: 10 * MINUTE + (i % 7) }))
    const started = performance.now()
    judge(flood, email)
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})

describe('connecting', () => {
  it('fills in the right permissions at Cloudflare', () => {
    const p = new URL(TOKEN_URL).searchParams
    expect(JSON.parse(p.get('permissionGroupKeys')!)).toEqual([{ key: 'workers_scripts', type: 'edit' }, { key: 'd1', type: 'edit' }, { key: 'account_settings', type: 'read' }, ...['zone', 'dns', 'zone_settings'].map(key => ({ key, type: 'edit' })), { key: 'registrar_domains', type: 'admin' }])
    expect([p.get('accountId'), p.get('zoneId'), p.get('name')]).toEqual(['*', 'all', 'Homou'])
  })
  it('says in plain words what is wrong with a token', async () => {
    const account = fake.addAccount('Rights')
    expect((await post('/connect', { token: 'nope' })).body.error).toMatch(/does not look like a Cloudflare token/)
    expect((await post('/connect', { token: 'x'.repeat(40) })).body.error).toMatch(/does not accept this token/)
    for (const rights of [{ d1: false }, { workers: false }]) expect((await post('/connect', { token: fake.addToken([account], rights) })).body).toMatchObject({ code: 'cloudflare_permission', error: expect.stringMatching(rights.d1 === false ? /missing the permission D1 \(Edit\)/ : /missing the permission Workers Scripts \(Edit\)/) })
    account.verified = false
    expect((await post('/connect', { token: fake.addToken([account]) })).body.error).toMatch(/confirm your email/)
    fake.apiTrouble = () => 'drop'
    expect((await post('/connect', { token: fake.addToken([account]) })).body.error).toMatch(/internet connection/)
    expect(cloud.cloudStatus()).toMatchObject({ connected: false, url: null, problem: null })
    expect([account.workers.size, account.databases.size]).toEqual([0, 0])
    expect(cloud.cloudReady()).toBe(false)
  })
  it('asks which account when there are several, and leaves other Workers alone', async () => {
    const [one, two] = [fake.addAccount('First'), fake.addAccount('Second', { subdomain: 'second' })], token = fake.addToken([one, two])
    two.workers.set('theirs', { id: 'theirs', name: 'go', tags: [], subdomain: { enabled: true }, versions: new Map() })
    const asked = await post('/connect', { token })
    expect(asked).toMatchObject({ status: 409, body: { code: 'which_account', data: [{ id: one.id, name: 'First' }, { id: two.id, name: 'Second' }] } })
    const done = await post('/connect', { token, accountId: two.id })
    expect(done.body).toMatchObject({ connected: true, url: 'https://page.second.workers.dev', problem: null })
    expect(two.workers.get('theirs')).toMatchObject({ versions: new Map(), name: 'go' })
    expect((await post('/disconnect', { remove: true })).body).toMatchObject({ connected: false, url: null })
    expect([...two.workers.values()].map(w => w.name)).toEqual(['go'])
    expect(two.databases.size).toBe(0)
  })
  it('puts the page online from one pasted token, with an address from the business name', async () => {
    const account = fake.addAccount('Acme')
    fake.taken.add('acme-sohne')
    // Cloudflare also shows the token inside a command, and that gets copied too.
    const token = fake.addToken([account]), { status, body } = await post('/connect', { token: `curl "https://api.cloudflare.com/client/v4/user/tokens/verify" -H "Authorization: Bearer ${token}"` })
    expect(status).toBe(200)
    expect(body.connected).toBe(true)
    expect(body.url).toMatch(/^https:\/\/go\.acme-sohne-[0-9a-f]{6}\.workers\.dev$/)
    expect(body.lastSyncAt).toEqual(expect.any(Number))
    expect(JSON.stringify(body)).not.toContain(token)
    const [worker] = account.workers.values()
    expect(worker).toMatchObject({ observability: { enabled: false }, subdomain: { enabled: true, previews_enabled: false } })
    const row = db.query.settings.findFirst({ where: (t, { eq }) => eq(t.key, 'cloud') }).sync()!
    expect(row.secret).toBe(true)
    expect(JSON.stringify(row.value)).not.toContain(token)
    expect(await (await fake.visit(`${body.url}/u/abcdefghijklmnop`)).text()).toContain('Acme &amp; Söhne LLC will not email you again')
  })
  it('changes nothing when it is connected again', async () => {
    const { url } = cloud.cloudStatus(), account = [...fake.accounts.values()].at(-1)!, key = cloud.signKey()
    expect((await post('/connect', { token: fake.addToken([account]) })).body.url).toBe(url)
    expect([account.workers.size, account.databases.size, cloud.signKey()]).toEqual([1, 1, key])
  })
})

describe('collecting', () => {
  const heard: any[] = []
  onEvent(e => { if (e.type.startsWith('email.')) heard.push({ type: e.type, actor: e.actor, ...e.data }) })
  let count = 0
  /** An email from a campaign that went out ten minutes ago. */
  async function sent(minutesAgo = 10) {
    const contact = createContact({ name: `Person ${++count}`, email: `person${count}@example.com` })
    const m = await sendMessage({ contactId: contact.id, channel: 'email', subject: 'Hi', body: 'Hello', html: '<p>Hello <a href="https://acme.com/a">one</a> and <a href="https://acme.com/b?x=1&amp;y=2">two</a></p>', origin: { workflowId: 'w1', stepId: 's1', tracksOpens: true, tracksClicks: true } })
    const out = dress(m)
    db.update(emailSends).set({ sentAt: Date.now() - minutesAgo * MINUTE }).where(eq(emailSends.messageId, m.id)).run()
    const { token } = db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()!
    return { id: m.id, contactId: contact.id, token, pixel: /<img src="([^"]+)"/.exec(out.html!)![1], links: [...out.html!.matchAll(/href="([^"]+)"/g)].map(x => x[1]), out }
  }
  const send = (id: string) => db.select().from(emailSends).where(eq(emailSends.messageId, id)).get()!
  const events = (id: string) => db.select().from(emailEvents).where(eq(emailEvents.messageId, id)).all()
  /** Time passes at Cloudflare, so what was noted is old enough to be judged. */
  const store = () => [...fake.accounts.values()].at(-1)!.databases.values().next().value!.d1.sqlite
  const later = (seconds = 60) => { store().prepare('update events set at = at - ?').run(seconds * 1000) }
  const waiting = () => (store().prepare('select count(*) as n from events').get() as { n: number }).n

  it('counts an open and a click once, however often they are collected', async () => {
    const mail = await sent()
    await fake.visit(mail.pixel, { ua: GMAIL, net: 'Google LLC' })
    expect((await fake.visit(mail.links[1])).headers.get('location')).toBe('https://acme.com/b?x=1&y=2')
    later()
    // The page did its part, but the answer never arrived.
    fake.trouble = path => (path === '/sync/ack' ? 'drop' : null)
    await cloud.checkCloud()
    expect(send(mail.id)).toMatchObject({ openedAt: expect.any(Number), clickedAt: expect.any(Number) })
    expect(waiting()).toBe(2)
    fake.trouble = null
    await cloud.checkCloud()
    await cloud.checkCloud()
    expect(waiting()).toBe(0)
    expect(events(mail.id).map(e => [e.type, e.machine, e.url]).sort()).toEqual([['click', false, 'https://acme.com/b?x=1&y=2'], ['open', false, null]])
    await eventsSettled()
    expect(heard.filter(h => h.sendId === mail.id).map(h => [h.type, h.first, h.actor, h.stepId])).toEqual([['email.opened', true, 'contact', 's1'], ['email.clicked', true, 'contact', 's1']])
  })
  it('waits a moment before it judges, so a scanner that opens every link is caught', async () => {
    const mail = await sent()
    await fake.visit(mail.links[0])
    await cloud.checkCloud()
    expect(events(mail.id)).toHaveLength(0)
    await fake.visit(mail.links[1])
    await fake.visit(mail.pixel)
    later()
    await cloud.checkCloud()
    expect(events(mail.id).every(e => e.machine && e.detail)).toBe(true)
    expect(events(mail.id)).toHaveLength(3)
    expect(send(mail.id)).toMatchObject({ openedAt: null, clickedAt: null })
    await eventsSettled()
    expect(heard.some(h => h.sendId === mail.id)).toBe(false)
  })
  it('catches up after days without the Mac, with the times things really happened', async () => {
    const mails = await Promise.all(Array.from({ length: 12 }, () => sent(5 * 24 * 60)))
    for (const [i, m] of mails.entries()) { await fake.visit(m.pixel, { ip: `10.0.0.${i}`, net: `Home ${i}` }); await fake.visit(m.pixel, { ip: `10.0.0.${i}`, net: `Home ${i}` }) }
    later(3 * 24 * 3600)
    fake.trouble = () => 'drop'
    await cloud.checkCloud()
    await cloud.checkCloud()
    expect(cloud.cloudStatus()).toMatchObject({ connected: true, problem: expect.stringMatching(/Nothing is lost/) })
    fake.trouble = null
    await cloud.checkCloud()
    expect(cloud.cloudStatus().problem).toBeNull()
    for (const m of mails) { expect(events(m.id)).toHaveLength(2); expect(Math.abs(Date.now() - 3 * 24 * 3600_000 - send(m.id).openedAt!)).toBeLessThan(MINUTE) }
  })
  it('collects more than fits in one answer', async () => {
    const mail = await sent(), DB = store()
    const add = DB.prepare("insert into events (kind, token, at, data) values ('open', ?, ?, ?)")
    DB.transaction(() => { for (let i = 0; i < 1_203; i++) add.run(mail.token, Date.now() - 200_000 + i, JSON.stringify({ ua: SAFARI, net: 'Comcast' })) })()
    await cloud.checkCloud()
    expect(events(mail.id)).toHaveLength(1_203)
    expect(waiting()).toBe(0)
  })
  it('collects long answers a few at a time, so that they are never too much for the page', async () => {
    const DB = store(), add = DB.prepare("insert into events (kind, at, data) values ('long', ?, ?)"), got: number[] = [], pulls = { n: 0 }
    cloud.onPulled<{ i: number }>('long', async item => { got.push(item.data.i) })
    for (let i = 0; i < 30; i++) add.run(Date.now(), JSON.stringify({ i, text: 'x'.repeat(190_000) }))
    fake.trouble = path => { if (path.startsWith('/sync/pull')) pulls.n++; return null }
    await cloud.checkCloud()
    fake.trouble = null
    expect([got, waiting(), pulls.n]).toEqual([Array.from({ length: 30 }, (_, i) => i), 0, 3])
  })
  it('turns emails off for someone who unsubscribes with one click', async () => {
    const mail = await sent()
    expect(mail.out.headers!['List-Unsubscribe']).toContain(`<${cloud.cloudUrl()}/u/${mail.token}>`)
    expect((await fake.visit(`${cloud.cloudUrl()}/u/${mail.token}`, { method: 'POST', body: 'List-Unsubscribe=One-Click' })).status).toBe(200)
    await cloud.checkCloud()
    await eventsSettled()
    expect(send(mail.id).unsubscribedAt).toEqual(expect.any(Number))
    expect(getContact(mail.contactId).dnd.email).toBe(true)
    await expect(sendMessage({ contactId: mail.contactId, channel: 'email', subject: 'Again', body: 'Hi' })).rejects.toThrow(/asked not to get emails/)
  })
  it('gives others what is theirs, and keeps it on the page until they have it', async () => {
    const DB = store(), got: any[] = []
    DB.prepare("insert into events (kind, at, data) values ('visit', ?, ?)").run(Date.now(), '{"who":"Ann"}')
    await cloud.checkCloud()
    expect(waiting()).toBe(1)
    let broken = true
    cloud.onPulled<{ who: string }>('visit', async item => { if (broken) throw new Error('not now'); got.push(item.data.who) })
    await cloud.checkCloud()
    expect([waiting(), got]).toEqual([1, []])
    expect(cloud.cloudStatus().problem).toMatch(/tried again by itself/)
    broken = false
    // Saved here, and the page never hears of it. It must not arrive twice.
    fake.trouble = path => (path === '/sync/ack' ? 503 : null)
    await cloud.checkCloud()
    expect(getSetting('cloud_done')).toHaveLength(1)
    fake.trouble = null
    await cloud.checkCloud()
    await cloud.checkCloud()
    expect([waiting(), got, getSetting('cloud_done')]).toEqual([0, ['Ann'], null])
    expect(cloud.cloudStatus().problem).toBeNull()
  })
  it('does not settle for a check that was already past it', async () => {
    const mail = await sent()
    let arrived = false
    // The answer to the running check is on its way when someone unsubscribes.
    fake.trouble = path => { if (path === '/sync/push' && !arrived) { arrived = true; void fake.visit(`${cloud.cloudUrl()}/u/${mail.token}`, { method: 'POST' }) } return null }
    cloud.onPush('again', () => Math.random())
    const running = cloud.checkCloud()
    await vi.waitFor(() => expect(arrived).toBe(true))
    await Promise.all([running, cloud.checkCloud(), cloud.checkCloud()])
    expect(send(mail.id).unsubscribedAt).toEqual(expect.any(Number))
    cloud.onPush('again', () => null)
  })
  it('sends changes within moments, and only what changed', async () => {
    let doc: unknown = { a: 1 }
    cloud.onPush('test', () => doc)
    const docs = () => { const rows = store().prepare('select key, value from docs').all() as { key: string; value: string }[]; return Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)])) }
    cloud.queuePush()
    await vi.waitFor(() => expect(docs().test).toEqual({ a: 1 }))
    const written = fake.stats.written
    await cloud.checkCloud()
    expect(fake.stats.written).toBe(written)
    doc = null
    cloud.queuePush()
    await vi.waitFor(() => expect(docs()).not.toHaveProperty('test'))
  })
  it('sends a lot at once in parts, so nothing is too long for the page', async () => {
    const big = ['big-1', 'big-2', 'big-3']
    for (const key of big) cloud.onPush(key, () => 'x'.repeat(400_000))
    await cloud.checkCloud()
    expect(cloud.cloudStatus().problem).toBeNull()
    expect(store().prepare("select count(*) n from docs where key like 'big-%' and length(value) > 400000").get()).toEqual({ n: 3 })
    for (const key of big) cloud.onPush(key, () => null)
    await cloud.checkCloud()
  })
})

describe('staying online', () => {
  const account = () => [...fake.accounts.values()].at(-1)!
  it('goes out again when the page that ships with the CRM is a newer one', async () => {
    const [worker] = account().workers.values(), before = worker.versions.size, { setSecret } = await import('../server/lib/settings.ts')
    await cloud.checkCloud()
    expect(worker.versions.size).toBe(before)
    setSecret('cloud', { ...getSetting<object>('cloud'), hash: 'an older one' })
    await cloud.checkCloud()
    expect(worker.versions.size).toBe(before + 1)
    expect(cloud.cloudStatus()).toMatchObject({ problem: null, version: expect.not.stringMatching('older') })
  })
  it('keeps the links of sent emails working after disconnecting, and still hears about unsubscribes', async () => {
    const contact = createContact({ name: 'Late Reader', email: 'late@example.com' })
    const m = await sendMessage({ contactId: contact.id, channel: 'email', subject: 'Hi', body: 'x', html: '<a href="https://acme.com/z">z</a>', origin: { workflowId: 'w1', stepId: 's1', tracksClicks: true } })
    const link = /href="([^"]+)"/.exec(dress(m).html!)![1], { token } = db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()!, url = cloud.cloudUrl()!
    expect((await post('/disconnect')).body).toMatchObject({ connected: false, url })
    expect(cloud.cloudReady()).toBe(false)
    expect(dress(db.select().from(messages).where(eq(messages.id, m.id)).get() as never).html).toBe('<a href="https://acme.com/z">z</a>')
    expect((await fake.visit(link)).headers.get('location')).toBe('https://acme.com/z')
    await fake.visit(`${url}/u/${token}`, { method: 'POST' })
    await cloud.checkCloud()
    await eventsSettled()
    expect(getContact(contact.id).dnd.email).toBe(true)
    expect((await post('/disconnect', { remove: true })).body.error).toMatch(/Connect again first/)
  })
  it('comes back at the same address with links that still fit', async () => {
    const before = cloud.cloudStatus().url, key = cloud.signKey(), token = fake.addToken([account()])
    expect((await post('/connect', { token })).body).toMatchObject({ connected: true, url: before })
    expect((await post('/disconnect', { remove: true })).body).toMatchObject({ connected: false, url: null })
    expect((await post('/connect', { token })).body).toMatchObject({ connected: true, url: before })
    expect(cloud.signKey()).toBe(key)
  })
  it('puts the page back when it was deleted at Cloudflare', async () => {
    account().workers.clear()
    await cloud.checkCloud()
    expect(account().workers.size).toBe(1)
    await cloud.checkCloud()
    expect(cloud.cloudStatus()).toMatchObject({ connected: true, problem: null })
  })
  it('names the free limit, and forgets about it the next day', async () => {
    await post('/connect', { token: fake.addToken([account()]) })
    fake.stats.full = true
    await cloud.checkCloud()
    expect(cloud.cloudStatus().problem).toMatch(/free limit for today/)
    fake.stats.full = false
    // Trouble that lasts makes the CRM try to put the page up again, which fails too.
    fake.trouble = () => 500
    fake.apiTrouble = () => 500
    for (let i = 0; i < 4; i++) await cloud.checkCloud()
    expect(cloud.cloudStatus().problem).toMatch(/could not be updated/)
    fake.trouble = null
    fake.apiTrouble = null
    await cloud.checkCloud()
    expect(cloud.cloudStatus()).toMatchObject({ connected: true, problem: null })
  })
  it('does not use a new address before it answers', async () => {
    const other = fake.addAccount('New'), token = fake.addToken([other])
    await post('/disconnect', { remove: true })
    fake.trouble = () => 'drop'
    expect((await post('/connect', { token })).body).toMatchObject({ connected: true, starting: true, problem: null })
    expect(cloud.cloudUrl()).toBeNull()
    fake.trouble = null
    await cloud.checkCloud()
    expect(cloud.cloudStatus()).toMatchObject({ starting: false, problem: null })
    expect(cloud.cloudUrl()).toMatch(/^https:/)
  })
  it('says so when the saved token stops working, and goes on collecting', async () => {
    const { setSecret } = await import('../server/lib/settings.ts')
    await post('/connect', { token: fake.addToken([account()]) })
    fake.tokens.clear()
    setSecret('cloud', { ...getSetting<object>('cloud'), hash: 'an older one' })
    await cloud.checkCloud()
    expect(cloud.cloudStatus()).toMatchObject({ connected: true, problem: expect.stringMatching(/Paste a new one/) })
    expect(cloud.cloudReady()).toBe(true)
    expect(Date.now() - cloud.cloudStatus().lastSyncAt!).toBeLessThan(5_000)
  })
})
