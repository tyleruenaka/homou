import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { sqlite } from '../server/db/index.ts'
import { backupNow, putBack } from '../server/lib/backup.ts'
import { runAs } from '../server/lib/bus.ts'
import { BACKUP_DIR, DATA_DIR } from '../server/lib/paths.ts'
import { removeSetting, setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { startGoogle } from '../server/providers/google-sync.ts'
import { alone, firstPerson, memberOf } from '../server/services/members.ts'
import { codeOf } from '../server/services/sign-in.ts'
import { FakeGoogle } from './google-fake.ts'
import { firstName, nameFromEmail, readPeople, sentence } from '../shared/people.ts'
import { qrCode } from '../shared/qr.ts'
import { FIRST_ID } from '../shared/team.ts'
import Database from 'better-sqlite3'

/** The team and getting in: adding, the link, the password, the six digits, devices, roles, pausing, the log, backups. */
const GOOD = 'purple cactus on tuesdays', BETTER = 'nine wet umbrellas sing'
type Jar = Record<string, string>
/** A browser with cookies of its own. */
function browser(door: 'home' | 'team' = 'team', agent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0') {
  const jar: Jar = {}, port = door === 'home' ? 4747 : 4749
  const go = async (method: string, address: string, body?: unknown, { ip = '203.0.113.5', host = `localhost:${port}`, ...more }: { ip?: string; host?: string; [k: string]: string | undefined } = {}) => {
    const res = await app.request(`http://localhost:${port}/api${address}`, { method, headers: { host, 'user-agent': agent, ...(method !== 'GET' && { 'x-crm': '1', 'content-type': 'application/json' }), cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...more as Record<string, string> }, body: body === undefined ? undefined : JSON.stringify(body) }, { door, incoming: { socket: { remoteAddress: ip } } })
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'), at = pair.indexOf('='); if (/max-age=0/i.test(c)) delete jar[pair.slice(0, at)]; else jar[pair.slice(0, at)] = pair.slice(at + 1) }
    return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) as any }
  }
  return { jar, go, get: (a: string) => go('GET', a), post: (a: string, b: unknown = {}) => go('POST', a, b), patch: (a: string, b: unknown) => go('PATCH', a, b), del: (a: string) => go('DELETE', a) }
}
const PICTURES: [string, string][] = [
  ['Hi', '21 fc22d05e924e7316'], ['otpauth://totp/Acme:kim%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Acme', '37 5cd9fb1f0e6026c0'], [`${'ä'.repeat(60)}end`, '41 d069e8ce81a2ff80'], ['a1'.repeat(65), '41 1be73bba406cd497'],
  ['b2'.repeat(75), '45 71261e7f9f646087'], ['c'.repeat(190), '49 dc2802d9aa90ec86'], ['d'.repeat(229), '53 efc508b8e45e553b'], ['e'.repeat(271), '57 ffaa821eafe3eda9'],
]
const owner = browser('home'), tokenIn = (link: string) => link.split('#')[1]
/** An hour later, for whoever typed their password a while ago. */
const later = (id: string) => sqlite.prepare('update sessions set proved_at = proved_at - 3600000 where member_id = ?').run(id)
const log = () => sqlite.prepare('select what, member_id who, about, detail from audit order by at, rowid').all() as { what: string; who: string | null; about: string | null; detail: string | null }[]
const free = () => sqlite.prepare('delete from sign_in_tries').run()
async function add(name: string, more: object = {}) {
  const { json } = await owner.post('/team', { people: [{ name, email: `${name.toLowerCase()}@example.com` }], ...more })
  return json.added[0].id as string
}
async function join(id: string, password = GOOD, who = browser()) {
  const { json } = await owner.post(`/team/${id}/link`), res = await who.post('/in/accept', { token: tokenIn(json.link), password })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return who
}

beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', () => Promise.reject(new Error('No test reaches the internet')))
  setAccount({ businessName: 'Acme', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', timezone: 'America/Los_Angeles' })
})

describe('what somebody types', () => {
  it('makes people of addresses, names and pasted lists', () => {
    expect(readPeople('kim.lee@example.com')).toEqual([{ email: 'kim.lee@example.com', name: 'Kim Lee' }])
    expect(readPeople('Jo Brandt <JO@example.com>, lee_novak+crm@example.com;\n"Ana Costa" ana@example.com\nTheo Marsh\n\n')).toEqual([{ email: 'jo@example.com', name: 'Jo Brandt' }, { email: 'lee_novak+crm@example.com', name: 'Lee Novak' }, { email: 'ana@example.com', name: 'Ana Costa' }, { name: 'Theo Marsh' }])
    expect(readPeople('a@example.com b@example.com')).toHaveLength(2)
    expect(readPeople('not@an address')).toEqual([])
    expect(nameFromEmail('42@example.com')).toBe('42@example.com')
    expect(firstName('Kim Lee')).toBe('Kim')
  })
  it('says in one sentence what they may do', () => {
    expect(sentence('Kim', false, { role: 'member', sees: 'all', rights: ['write', 'calls', 'ai', 'reports', 'give'] })).toBe("Kim sees everyone's contacts and can write, call, use AI, see reports and give things to teammates, but not delete, export or change settings.")
    expect(sentence('Kim', false, { role: 'member', sees: 'own', rights: ['calls', 'reports'] })).toBe('Kim sees only their own contacts and can see reports, but not write to anybody or change anything.')
    expect(sentence('They', true, { role: 'admin', sees: 'all', rights: [] })).toBe('They see everything and may do everything, except connect accounts and make other admins.')
  })
})

describe('the first teammate', () => {
  it('is there at once, with no link while nobody else can open the CRM', async () => {
    expect((await owner.get('/me')).json).toMatchObject({ alone: true, hasPassword: false })
    const { json } = await owner.post('/team', { people: [{ email: 'Kim.Lee@example.com' }, { email: 'olive@example.com' }, { email: 'kim.lee@example.com' }] })
    expect(json).toEqual({ added: [{ id: expect.any(String), link: null }], known: ['olive@example.com', 'kim.lee@example.com'] })
    expect(memberOf(json.added[0].id)).toMatchObject({ name: 'Kim Lee', email: 'kim.lee@example.com', status: 'invited', role: 'member', sees: 'all', rights: {}, short: expect.stringMatching(/^[a-z0-9]{6}$/) })
    expect((await owner.get('/me')).json).toMatchObject({ alone: false, team: [{ id: FIRST_ID }, { name: 'Kim Lee', status: 'invited' }] })
  })
  it('leaves no trace when the invitation is taken back', async () => {
    const kim = (await owner.get('/team')).json[1].id
    expect((await owner.del(`/team/${kim}/link`)).json).toEqual({ ok: true, removed: true })
    expect(alone()).toBe(true)
    expect((await owner.get('/me')).json).toMatchObject({ alone: true, team: [] })
  })
  it('stays when something is theirs already', async () => {
    const id = await add('Sam')
    sqlite.prepare("insert into contacts (id, first_name, assigned_id, created_at, updated_at) values ('c1', 'Maya', ?, 1, 1)").run(id)
    expect(await owner.del(`/team/${id}/link`)).toMatchObject({ status: 409, json: { code: 'has_things' } })
    sqlite.prepare("update contacts set assigned_id = null, custom = json_object('x', ?)").run(id)
    expect((await owner.del(`/team/${id}/link`)).status).toBe(409)
    sqlite.prepare('delete from contacts').run()
    expect((await owner.del(`/team/${id}/link`)).status).toBe(200)
  })
})

describe('the link', () => {
  let kim = '', link = ''
  it('says who it is for and uses nothing up', async () => {
    kim = await add('Kim')
    link = (await owner.post(`/team/${kim}/link`)).json.link
    expect(link).toMatch(/^http:\/\/localhost:4749\/join#[\w-]{43}$/)
    for (let i = 0; i < 3; i++) expect((await browser().post('/in/link', { token: tokenIn(link) })).json).toEqual({ kind: 'invite', name: 'Kim', business: 'Acme', email: 'kim@example.com' })
    // Only a fingerprint is kept, and nothing ever says it again.
    expect(JSON.stringify([sqlite.prepare('select * from links').all(), log(), (await owner.get('/team')).json, (await owner.get('/team/log')).json])).not.toContain(tokenIn(link))
  })
  it('takes no password that is easy to guess, and still works afterwards', async () => {
    for (const password of ['short', 'password1234', 'kimkimkimkim', 'acme acme acme']) expect((await browser().post('/in/accept', { token: tokenIn(link), password })).status, password).toBe(400)
  })
  it('lets one in when two use it at the same moment', async () => {
    const both = await Promise.all([browser(), browser()].map(b => b.post('/in/accept', { token: tokenIn(link), password: GOOD })))
    expect(both.map(r => r.status).sort()).toEqual([200, 410])
    expect(memberOf(kim)).toMatchObject({ status: 'active', joinedAt: expect.any(Number) })
    expect(await browser().post('/in/link', { token: tokenIn(link) })).toMatchObject({ status: 410, json: { code: 'used', data: { by: 'Olive Owner' } } })
  })
  it('tells whoever made it, with the browser', () => {
    expect(sqlite.prepare("select title, body, member_id who, link from notifications where title like 'Kim joined%'").get()).toMatchObject({ who: FIRST_ID, link: `/settings/team?person=${kim}`, body: expect.stringContaining('Chrome on Windows') })
  })
  it('ends when a new one is made, when it is old, and when whoever made it may not any more', async () => {
    const lee = await add('Lee'), first = (await owner.post(`/team/${lee}/link`)).json.link, second = (await owner.post(`/team/${lee}/link`)).json.link, works = async (l: string) => (await browser().post('/in/link', { token: tokenIn(l) })).status
    expect([await works(first), await works(second)]).toEqual([410, 200])
    sqlite.prepare('update links set expires_at = ? where used_at is null').run(Date.now() - 1)
    expect(await works(second)).toBe(410)
    // An admin made it, and is none any more.
    const ada = await add('Ada', { role: 'admin' }), adas = await join(ada), third = (await adas.post(`/team/${lee}/link`)).json.link
    expect(await works(third)).toBe(200)
    await owner.patch(`/team/${ada}`, { role: 'member' })
    expect(await works(third)).toBe(410)
    for (const id of [lee, ada]) sqlite.prepare("update members set status = 'left' where id = ?").run(id)
  })
  it('asks for an email when nobody gave one, and takes none that is taken', async () => {
    const { json } = await owner.post('/team', { people: [{ name: 'Theo Marsh' }] }), id = json.added[0].id, token = tokenIn((await owner.post(`/team/${id}/link`)).json.link), theo = browser()
    expect((await theo.post('/in/link', { token })).json.email).toBeNull()
    expect((await theo.post('/in/accept', { token, password: GOOD })).status).toBe(400)
    expect((await theo.post('/in/accept', { token, password: GOOD, email: 'KIM@example.com' })).json.code).toBe('duplicate')
    expect((await theo.post('/in/accept', { token, password: GOOD, email: 'theo@example.com' })).status).toBe(200)
    expect((await theo.get('/me')).json).toMatchObject({ name: 'Theo Marsh', email: 'theo@example.com', door: 'team' })
  })
  it('is only in the address the CRM knows, whatever the browser says', async () => {
    const id = await add('Nina')
    setSetting('team_address', 'https://crm.example.com')
    const made = await runAs({ actor: 'me', by: FIRST_ID, eyes: null, looks: false, depth: 0 }, async () => (await import('../server/services/team.ts')).newLinkFor(id, firstPerson()))
    expect(made.link).toMatch(/^https:\/\/crm\.example\.com\/join#/)
    removeSetting('team_address')
    await owner.del(`/team/${id}/link`)
  })
})

describe('signing in', () => {
  let kim = ''
  it('lets nobody in with a wrong, missing or empty password, and says the same for an email nobody has', async () => {
    kim = (await owner.get('/team')).json.find((p: { name: string }) => p.name === 'Kim').id
    const b = browser(), said = new Set<string>()
    for (const [email, password] of [['kim@example.com', 'wrong'], ['kim@example.com', ''], ['nobody@example.com', GOOD], ['olive@example.com', ''], ['', '']]) { const r = await b.post('/in/password', { email, password }); expect(r.status).toBe(401); said.add(r.json.error) }
    expect(said.size).toBe(1)
    expect((await b.get('/me')).status).toBe(401)
    free()
  })
  it('lets somebody in, on any spelling of the email, and out again', async () => {
    const b = browser()
    expect((await b.post('/in/password', { email: ' Kim@Example.com ', password: GOOD })).json).toEqual({ ok: true })
    expect((await b.get('/me')).json).toMatchObject({ id: kim, door: 'team', hasPassword: true })
    const out = await b.post('/in/out')
    expect(out.headers.get('clear-site-data')).toBe('"cache", "storage"')
    expect((await b.get('/me')).status).toBe(401)
  })
  it('makes whoever guesses wait, and not the person in the browser they always use', async () => {
    const hers = browser(), guess = browser()
    await hers.post('/in/password', { email: 'kim@example.com', password: GOOD })
    await hers.post('/in/out')
    const got: number[] = []
    for (let i = 0; i < 7; i++) got.push((await guess.go('POST', '/in/password', { email: 'kim@example.com', password: 'x' }, { ip: `198.51.100.${i}` })).status)
    expect(got).toEqual([401, 401, 401, 401, 401, 429, 429])
    expect(await guess.post('/in/password', { email: 'kim@example.com', password: GOOD })).toMatchObject({ status: 429, json: { code: 'wait', data: { until: expect.any(Number) } } })
    expect((await hers.post('/in/password', { email: 'kim@example.com', password: GOOD })).status).toBe(200)
    free()
  })
  it('counts an address the network says, never one that was sent along', async () => {
    const got: number[] = []
    for (let i = 0; i < 21; i++) got.push((await browser().go('POST', '/in/password', { email: `person${i}@example.com`, password: 'x' }, { ip: '198.51.100.77', 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `10.0.0.${i}` })).status)
    expect(got.at(-1)).toBe(429)
    free()
  }, 120_000)
  it('asks for the six digits when somebody has them, each only once', async () => {
    const b = await signedIn('kim@example.com'), { secret } = (await b.post('/me/code')).json, now = () => codeOf(secret, Math.floor(Date.now() / 30_000))
    expect((await b.post('/me/code', { code: '000000' })).status).toBe(400)
    const { codes } = (await b.post('/me/code', { code: now() })).json
    expect(codes).toHaveLength(8)
    const other = browser()
    expect((await other.post('/in/password', { email: 'kim@example.com', password: GOOD })).json).toEqual({ code: true })
    // Half a sign-in opens nothing.
    expect((await other.get('/me')).status).toBe(401)
    expect((await other.go('GET', '/me', undefined, { cookie: `crm=${other.jar['crm-step']}` })).status).toBe(401)
    expect((await other.post('/in/code', { code: '123456' })).status).toBe(401)
    // The one that switched it on was used.
    expect((await other.post('/in/code', { code: now() })).status).toBe(401)
    expect((await other.post('/in/code', { code: codes[0] })).status).toBe(200)
    expect((await other.get('/me')).json.twoStep).toBe(true)
    const third = browser()
    await third.post('/in/password', { email: 'kim@example.com', password: GOOD })
    expect((await third.post('/in/code', { code: codes[0] })).status).toBe(401)
    for (let i = 0; i < 3; i++) await third.post('/in/code', { code: '123456' })
    free()
    await third.post('/in/code', { code: '123456' })
    expect((await third.post('/in/code', { code: codes[1] })).json.code).toBe('start_over')
    free()
    expect((await b.del('/me/code')).status).toBe(200)
  })
  it('asks once more for the password when that was a while ago', async () => {
    const b = await signedIn('kim@example.com')
    later(kim)
    for (const [method, address, body] of [['POST', '/me/password', { password: BETTER }], ['POST', '/me/code', {}], ['PATCH', '/me', { email: 'k@example.com' }]] as const) expect(await b.go(method, address, body), address).toMatchObject({ status: 403, json: { code: 'prove' } })
    expect((await b.patch('/me', { title: 'Sales' })).status).toBe(200)
    expect((await b.post('/me/prove', { password: 'wrong' })).status).toBe(401)
    expect((await b.post('/me/prove', { password: GOOD })).status).toBe(200)
    expect((await b.post('/me/code')).status).toBe(200)
    free()
  })
  it('signs out everywhere else with a new password', async () => {
    const one = await signedIn('kim@example.com'), two = await signedIn('kim@example.com')
    const { json: devices } = await one.get('/me/devices')
    expect(devices.filter((d: { here: boolean }) => d.here)).toEqual([{ id: expect.any(String), device: 'Chrome on Windows', seenAt: expect.any(Number), here: true }])
    expect((await one.post('/me/password', { password: 'kim kim kim kim' })).json.code).toBe('weak')
    expect((await one.post('/me/password', { password: BETTER })).status).toBe(200)
    expect([(await one.get('/me')).status, (await two.get('/me')).status]).toEqual([200, 401])
    expect((await browser().post('/in/password', { email: 'kim@example.com', password: GOOD })).status).toBe(401)
    const three = await signedIn('kim@example.com', BETTER), other = (await one.get('/me/devices')).json.find((d: { here: boolean }) => !d.here)
    await one.del(`/me/devices/${other.id}`)
    expect((await three.get('/me')).status).toBe(401)
    free()
  })
  it('gives a new password with a link, and forgets the lost phone', async () => {
    const b = await signedIn('kim@example.com', BETTER), { secret } = (await b.post('/me/code')).json
    await b.post('/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000)) })
    const again = await join(kim, GOOD)
    expect((await b.get('/me')).status).toBe(401)
    expect((await again.get('/me')).json).toMatchObject({ id: kim, twoStep: false })
  })
  it('lets the first person in from elsewhere once there is a password, set at the computer itself', async () => {
    expect((await browser().post('/in/password', { email: 'olive@example.com', password: GOOD })).status).toBe(401)
    expect((await owner.post('/me/password', { password: GOOD })).status).toBe(200)
    const b = await signedIn('olive@example.com')
    expect((await b.get('/me')).json).toMatchObject({ id: FIRST_ID, role: 'owner', door: 'team' })
    // With an outside address the computer itself asks too.
    setSetting('team_address', 'https://crm.example.com')
    expect((await browser('home').get('/me')).status).toBe(401)
    // Whoever has only the password gets nowhere, and least of all to where the six digits are set up.
    expect(await browser().post('/in/password', { email: 'olive@example.com', password: GOOD })).toMatchObject({ status: 403, json: { code: 'no_code', error: expect.stringContaining('Choose a new password') } })
    expect(await browser().post('/in/password', { email: 'kim@example.com', password: GOOD })).toMatchObject({ status: 403, json: { code: 'no_code' } })
    expect((await b.get('/contacts')).status).toBe(403)
    // Lost it: only the computer itself writes a file with a way back in, and nothing of it is said to whoever asks.
    expect((await browser().post('/in/lost')).status).toBe(404)
    const wayBack = async () => /join#([\w-]{43})/.exec(fs.readFileSync((await browser('home').post('/in/lost')).json.file, 'utf8'))![1]
    const { json: { file } } = await browser('home').post('/in/lost'), token = await wayBack(), here = browser('home')
    expect((await here.post('/in/accept', { token, password: BETTER })).status).toBe(200)
    expect(fs.existsSync(file)).toBe(false)
    expect((await b.get('/me')).status).toBe(401)
    // With the link in, and still nothing to see before the digits are set up.
    expect((await here.get('/me')).json).toMatchObject({ id: FIRST_ID, online: true, twoStep: false })
    for (const to of ['/contacts', '/team', '/host/copy', '/events', '/me/devices']) expect(await here.get(to), to).toMatchObject({ status: 403, json: { code: 'no_code' } })
    expect((await here.post('/me/password', { password: GOOD })).status).toBe(403)
    const { secret } = (await here.post('/me/code')).json, { codes } = (await here.post('/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000)) })).json
    expect((await here.get('/contacts')).status).toBe(200)
    expect((await here.get('/connections/needs')).json.way_in).toBe('on')
    expect((await here.del('/me/code')).status).toBe(400)
    const outside = browser(), at = { host: 'crm.example.com' }
    // Somebody between here and there could write a page under the same name without https.
    expect((await outside.go('POST', '/in/password', { email: 'olive@example.com', password: BETTER }, { ...at, origin: 'http://crm.example.com' })).status).toBe(403)
    expect((await outside.go('POST', '/in/password', { email: 'olive@example.com', password: BETTER }, { ...at, origin: 'https://crm.example.com' })).json).toEqual({ code: true })
    const res = await outside.go('POST', '/in/code', { code: codes[0] }, at)
    expect(res.headers.getSetCookie().find(c => c.startsWith('__Host-crm='))).toMatch(/Secure/i)
    // The tests below know the old password and no digits.
    await browser('home').post('/in/accept', { token: await wayBack(), password: GOOD })
    removeSetting('team_address')
  })
})
async function signedIn(email: string, password = GOOD) {
  const b = browser(), res = await b.post('/in/password', { email, password })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return b
}

describe('who may change whom', () => {
  let kim = '', ada = '', adas: ReturnType<typeof browser>
  beforeAll(async () => { kim = (await owner.get('/team')).json.find((p: { name: string }) => p.name === 'Kim').id; ada = await owner.post('/team', { people: [{ name: 'Ada Two', email: 'ada2@example.com' }], role: 'admin' }).then(r => r.json.added[0].id); adas = await join(ada) })
  it('leaves owners and admins to owners', async () => {
    for (const [address, body] of [[`/team/${kim}`, { role: 'admin' }], [`/team/${kim}`, { role: 'owner' }], [`/team/${FIRST_ID}`, { title: 'x' }], [`/team/${ada}`, { role: 'owner' }], [`/team/${ada}`, { sees: 'own' }], [`/team/${kim}`, { ringPhone: true }], [`/team/${kim}`, { aiCapUsd: 5 }]] as const) expect((await adas.patch(address, body)).status, `${address} ${JSON.stringify(body)}`).toBe(403)
    expect((await adas.post('/team', { people: [{ name: 'X' }], role: 'admin' })).status).toBe(403)
    expect((await adas.post(`/team/${FIRST_ID}/link`)).status).toBe(403)
    expect((await adas.post(`/team/${FIRST_ID}/pause`)).status).toBe(403)
    expect((await adas.patch(`/team/${kim}`, { sees: 'own', rights: { delete: true, calls: false, ai: true } })).status).toBe(200)
    expect(memberOf(kim)).toMatchObject({ role: 'member', sees: 'own', rights: { delete: true, calls: false } })
  })
  it('keeps the first person what they are', async () => {
    const second = await owner.post('/team', { people: [{ name: 'Otto', email: 'otto@example.com' }], role: 'owner' }).then(r => r.json.added[0].id), ottos = await join(second)
    for (const body of [{ role: 'member' }, { rights: {} }]) expect((await ottos.patch(`/team/${FIRST_ID}`, body)).status).toBe(403)
    expect((await ottos.post(`/team/${FIRST_ID}/pause`)).status).toBe(403)
    expect((await owner.patch(`/team/${second}`, { role: 'admin' })).status).toBe(200)
    // Read anew for every request.
    expect((await ottos.patch(`/team/${ada}`, { sees: 'own' })).status).toBe(403)
    sqlite.prepare("update members set status = 'left' where id = ?").run(second)
    expect((await ottos.get('/me')).status).toBe(401)
  })
  it('gives nobody a say about themselves, and nothing that was slipped in', async () => {
    const kims = await signedIn('kim@example.com')
    await kims.patch('/me', { title: 'Boss', role: 'owner', sees: 'all', rights: { export: true }, status: 'active', id: FIRST_ID, ringPhone: true })
    expect(memberOf(kim)).toMatchObject({ title: 'Boss', role: 'member', sees: 'own', ringPhone: false })
    expect(memberOf(kim)!.rights.export).toBeUndefined()
    expect((await kims.patch(`/team/${kim}`, { role: 'admin' })).status).toBe(403)
    expect((await kims.patch('/me', { mailboxId: 'main', number: null })).status).toBe(404)
  })
  it('asks an admin for the password again, and nobody who sits at the computer', async () => {
    later(ada)
    expect((await adas.post(`/team/${kim}/link`)).json.code).toBe('prove')
    expect((await adas.patch(`/team/${kim}`, { sees: 'open' })).json.code).toBe('prove')
    await adas.post('/me/prove', { password: GOOD })
    expect((await adas.patch(`/team/${kim}`, { sees: 'open' })).status).toBe(200)
  })
  it('signs out whoever is paused, and lets them back in with what they had', async () => {
    const kims = await signedIn('kim@example.com')
    expect((await owner.post(`/team/${kim}/pause`)).json.status).toBe('paused')
    expect((await kims.get('/me')).status).toBe(401)
    expect((await browser().post('/in/password', { email: 'kim@example.com', password: GOOD })).json.code).toBe('paused')
    expect((await owner.post(`/team/${kim}/resume`)).json).toMatchObject({ status: 'active', sees: 'open' })
    // Not by a page that was still open somewhere.
    expect((await kims.get('/me')).status).toBe(401)
    await signedIn('kim@example.com')
  })
  it('throws out whoever used somebody else\'s link', async () => {
    const stranger = await signedIn('kim@example.com'), { json } = await owner.post(`/team/${kim}/not-them`)
    expect((await stranger.get('/me')).status).toBe(401)
    expect((await browser().post('/in/password', { email: 'kim@example.com', password: GOOD })).status).toBe(401)
    expect((await browser().post('/in/accept', { token: tokenIn(json.link), password: BETTER })).status).toBe(200)
    free()
  })
  it('writes it all down, for admins', async () => {
    const all = (await owner.get('/team/log')).json as { what: string; who: { name: string } | null; about: string | null; detail: any }[]
    for (const what of ['added', 'link_made', 'link_ended', 'joined', 'wrong_password', 'wrong_code', 'signed_in', 'signed_out', 'password_changed', 'code_on', 'code_off', 'changed', 'paused', 'resumed', 'not_me']) expect(all.map(l => l.what), what).toContain(what)
    expect(all.find(l => l.what === 'changed' && l.about === kim && l.detail.sees?.to === 'own')).toMatchObject({ who: { name: 'Ada Two' }, detail: { sees: { from: 'all', to: 'own' } } })
    // Nobody here tried with that one.
    expect(all.some(l => l.what === 'wrong_password' && l.who === null)).toBe(true)
    expect((await owner.get(`/team/log?who=${ada}&what=changed`)).json.every((l: { who: { id: string }; what: string }) => l.who.id === ada && l.what === 'changed')).toBe(true)
    expect(JSON.stringify(all)).not.toMatch(/purple cactus|nine wet/)
    const kims = await signedIn('kim@example.com', BETTER)
    expect((await kims.get('/team/log')).status).toBe(403)
  })
  it('lists what was handed over, with a way to take it back', async () => {
    const put = sqlite.prepare('insert into assign_log (id, at, by_id, why, from_id, to_id, items, undone_at) values (?, ?, ?, ?, ?, ?, ?, ?)')
    put.run('a1', Date.now(), ada, 'hand', null, kim, JSON.stringify({ contacts: [['x', null, kim], ['y', null, kim]], tasks: [['z', null, kim]] }), null); put.run('a2', Date.now() - 40 * 86_400_000, FIRST_ID, 'hand', null, kim, '{}', null)
    const lines = (await owner.get('/team/log?what=given')).json
    expect(lines.find((l: { id: string }) => l.id === 'a1')).toMatchObject({ what: 'given', about: kim, who: { name: 'Ada Two' }, detail: { counts: { contacts: 2, tasks: 1 } }, undoId: 'a1' })
    expect(lines.find((l: { id: string }) => l.id === 'a2').undoId).toBeUndefined()
    sqlite.prepare('delete from assign_log').run()
  })
})

describe('somebody is away', () => {
  it('gives what cannot wait to somebody else, and back what is not finished', async () => {
    const all = (await owner.get('/team')).json, kim = all.find((p: { name: string }) => p.name === 'Kim').id, ada = all.find((p: { name: string }) => p.name === 'Ada Two').id, DAY = 86_400_000, now = Date.now()
    const task = sqlite.prepare('insert into tasks (id, title, assigned_id, due_at, created_at, updated_at) values (?, ?, ?, ?, 1, 1)')
    task.run('t1', 'Soon', kim, now + DAY); task.run('t2', 'Soon too', kim, now - DAY); task.run('t3', 'When she is back', kim, now + 20 * DAY)
    expect((await owner.patch(`/team/${kim}`, { awayUntil: now + 5 * DAY })).json).toMatchObject({ away: true })
    expect((await owner.get(`/team/${kim}/cover`)).json).toEqual({ waiting: { appointments: 0, tasks: 2, contacts: 0 }, given: 0 })
    expect((await owner.post(`/team/${kim}/cover`, { to: { kind: 'member', id: ada } })).json).toEqual({ waiting: { appointments: 0, tasks: 0, contacts: 0 }, given: 1 })
    const whose = () => Object.fromEntries((sqlite.prepare('select id, assigned_id who from tasks').all() as { id: string; who: string }[]).map(r => [r.id, r.who]))
    expect(whose()).toEqual({ t1: ada, t2: ada, t3: kim })
    sqlite.prepare("update tasks set completed_at = ? where id = 't2'").run(now)
    await owner.patch(`/team/${kim}`, { awayUntil: null })
    expect((await owner.del(`/team/${kim}/cover`)).json).toEqual({ back: 1, left: 1 })
    expect(whose()).toEqual({ t1: kim, t2: ada, t3: kim })
    expect((await owner.get(`/team/${kim}/cover`)).json.given).toBe(0)
    sqlite.prepare('delete from tasks').run()
  })
})

describe('the picture for the code app', () => {
  /** These were read back with the reader of a Mac, for every size from 1 to 10. */
  it('is the one that a phone could read', () => {
    const print = (text: string) => { const rows = qrCode(text)!; return `${rows.length} ${createHash('sha256').update(rows.map(r => r.map(Number).join('')).join()).digest('hex').slice(0, 16)}` }
    expect(PICTURES.map(([text]) => print(text))).toEqual(PICTURES.map(([, known]) => known))
    expect(qrCode('f'.repeat(272))).toBeNull()
  })
})

describe('emailing the link', () => {
  it('needs a mailbox, a link that works, and the person it is for', async () => {
    const id = await add('Jo'), { link } = (await owner.post(`/team/${id}/link`)).json
    expect((await owner.post(`/team/${id}/link/email`, { link })).json.code).toBe('not_connected')
    expect((await owner.post(`/team/${id}/link/email`, { link: `${link}x` })).json.code).toBe('used')
    const other = await add('Lo')
    expect((await owner.post(`/team/${other}/link/email`, { link })).json.code).toBe('used')
    for (const p of [id, other]) await owner.del(`/team/${p}/link`)
  })
  it('goes out from the main mailbox, to them and nobody else, and never becomes a conversation', async () => {
    vi.unstubAllGlobals()
    const google = await new FakeGoogle().start()
    try {
      pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3_000, sendMs: 3_000, lookupMs: 2, paceMs: 0 })
      startGoogle(); stopAll()
      expect(await google.connect(app)).toMatchObject({ state: 'connected' })
      const id = await add('Jo'), { link } = (await owner.post(`/team/${id}/link`)).json, before = sqlite.prepare('select count(*) from messages').pluck().get(), sent = google.sent().length
      expect((await owner.post(`/team/${id}/link/email`, { link })).status).toBe(200)
      const [mail, ...rest] = google.sent().slice(sent)
      expect(rest).toEqual([])
      expect(google.header(mail.id, 'To')).toBe('jo@example.com')
      expect(google.header(mail.id, 'Subject')).toBe('Olive Owner invited you to Acme')
      expect(JSON.stringify(mail)).toContain(tokenIn(link).slice(0, 20))
      expect(sqlite.prepare('select count(*) from messages').pluck().get()).toBe(before)
      // It still works, because sending it is not a new link.
      expect((await browser().post('/in/link', { token: tokenIn(link) })).status).toBe(200)
      // Somebody who signs in here hears of a new email at the old one. Whoever never came in has nothing to lose yet.
      const mails = () => google.sent().slice(sent + 1).map(m => [google.header(m.id, 'To'), google.header(m.id, 'Subject')])
      await owner.patch(`/team/${id}`, { email: 'jo2@example.com' })
      const pat = await add('Pat'), pats = await join(pat)
      await owner.patch(`/team/${pat}`, { email: 'pat2@example.com', title: 'Sales' })
      await vi.waitFor(() => expect(mails()).toEqual([['pat@example.com', 'Your email to sign in was changed']]))
      expect(sqlite.prepare("select title, body, mail from notifications where member_id = ? and title like 'You sign in%'").get(pat)).toEqual({ title: 'You sign in with pat2@example.com now', body: 'Olive Owner changed it. It was pat@example.com.', mail: null })
      await pats.patch('/me', { email: 'pat3@example.com' }); await pats.patch('/me', { title: 'Boss' })
      await vi.waitFor(() => expect(mails()).toHaveLength(2))
      expect(mails()[1][0]).toBe('pat2@example.com'); expect(sqlite.prepare('select count(*) from messages').pluck().get()).toBe(before)
      await owner.del(`/team/${id}/link`)
    } finally { google.stop() }
  })
  it('and without a mailbox an email can still be changed', async () => {
    const id = await add('Rae'), rae = await join(id)
    expect((await rae.patch('/me', { email: 'rae2@example.com' })).status).toBe(200)
    expect(memberOf(id)!.email).toBe('rae2@example.com')
  })
})

describe('a backup', () => {
  it('has no password, session or link in it, not even in a corner of the file', async () => {
    const hash = sqlite.prepare('select password from member_logins where password is not null limit 1').pluck().get() as string, session = sqlite.prepare('select id from sessions limit 1').pluck().get() as string
    expect([hash, session].every(x => x.length > 40)).toBe(true)
    const bytes = fs.readFileSync(path.join(BACKUP_DIR, await backupNow()))
    expect([bytes.includes(hash), bytes.includes(session)]).toEqual([false, false])
    expect(bytes.includes('Ada Two')).toBe(true)
  })
  it('brings nobody back who left, and keeps whoever joined and what they may do', async () => {
    const ada = (await owner.get('/team')).json.find((p: { name: string }) => p.name === 'Ada Two').id, name = await backupNow()
    fs.renameSync(path.join(BACKUP_DIR, name), path.join(BACKUP_DIR, 'crm-then.db'))
    sqlite.prepare("update members set status = 'leaving', role = 'member' where id = ?").run(ada)
    const nina = await add('Nina')
    setSetting('held_logins', [{ id: nina, key: 'k', to: 'bbbbbbbb', end: { but: null, before: 1 } }])
    await putBack('crm-then.db')
    const next = new Database(path.join(DATA_DIR, 'crm-next.db'))
    expect(JSON.parse(next.prepare("select value from settings where key = 'held_logins'").pluck().get() as string)).toMatchObject([{ id: nina, to: 'bbbbbbbb' }])
    removeSetting('held_logins')
    expect(next.prepare('select status, role from members where id = ?').get(ada)).toEqual({ status: 'left', role: 'member' })
    expect(next.prepare('select name from members where id = ?').get(nina)).toEqual({ name: 'Nina' })
    expect(next.prepare('select count(*) from member_logins where password is not null').pluck().get()).toBeGreaterThan(0)
    next.close()
  })
})
