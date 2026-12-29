import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { front, starting } from '../server/host/front.ts'
import type { WorkspaceView } from '../shared/workspaces.ts'
import { freePort } from './host-world.ts'

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-workspaces-'))), data = path.join(dir, 'data'), home = path.join(dir, 'home'), claude = path.join(home, '.local/bin/claude'), sabotage = path.join(dir, 'sabotage.mjs')
const isFree = (port: number) => new Promise<boolean>(done => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); done(false) }); s.on('error', () => done(true)) })
let port = 0, server: ChildProcess, second = '', said = ''

async function start() {
  said = ''
  const mine = server = spawn(process.execPath, ['--import', String(pathToFileURL(sabotage)), 'server/index.ts'], { cwd: path.resolve(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home, USERPROFILE: home, SHELL: '/bin/sh', VITEST: '', CRM_APP: '1', CRM_DB_MEMORY: '', CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_TEAM_PORT: String(port + 2) } })
  await new Promise<void>((done, fail) => { mine.stdout!.on('data', d => { said += d; if (/is running/.test(said)) done() }); mine.stderr!.on('data', d => { said += d }); mine.once('exit', () => fail(new Error(said))) })
}
const stop = async () => { const ended = new Promise(done => server.once('exit', done)); server.kill('SIGTERM'); return ended }
const at = (id: string, address = '/', door = port) => `http://localhost:${door}${id && `/w/${id}`}${address}`
const ask = async (id: string, method: string, address: string, body?: unknown, headers: Record<string, string> = {}) => { const res = await fetch(at(id, `/api${address}`), { method, headers: { 'x-crm': '1', 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: await res.json() as any } }
const names = async (id: string) => ((await ask(id, 'POST', '/contacts/query', {})).body.rows as { firstName: string }[]).map(c => c.firstName).sort()
const file = (id: string) => path.join(data, id && `workspaces/${id}`, 'crm.db')
const inside = <T>(id: string, job: (db: Database.Database) => T): T => { const db = new Database(file(id)); try { return job(db) } finally { db.close() } }
const setting = (id: string, key: string) => inside(id, db => JSON.parse(db.prepare('select value from settings where key = ?').pluck().get(key) as string ?? 'null'))
const put = (id: string, key: string, value: unknown) => inside(id, db => db.prepare('insert into settings (key, value, secret, updated_at) values (?, ?, 0, 0) on conflict (key) do update set value = excluded.value').run(key, JSON.stringify(value)))

beforeAll(async () => {
  fs.mkdirSync(path.dirname(claude), { recursive: true })
  fs.mkdirSync(path.join(home, 'Downloads'))
  fs.writeFileSync(claude, `#!/bin/sh\necho "$@" >> ${dir}/claude.log\nexit 1\n`, { mode: 0o755 })
  fs.writeFileSync(sabotage, `import fs from 'node:fs'
const id = process.env.CRM_WORKSPACE, when = (name, what) => { if (fs.existsSync(${JSON.stringify(`${dir}/`)} + name)) { fs.rmSync(${JSON.stringify(`${dir}/`)} + name); what() } }
if (id) { when('broken', () => process.exit(1)); setInterval(() => when('crash', () => { throw new Error('sabotage') }), 50).unref() }`)
  port = await freePort()
  await start()
}, 60_000)
afterAll(async () => { if (server.exitCode === null && server.signalCode === null) await stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

describe('the front door', () => {
  const listen = (s: http.Server) => new Promise<number>(done => { s.listen(0, '127.0.0.1', () => done((s.address() as AddressInfo).port)) })
  const got: { url: string; host: string; body: string }[] = [], left: string[] = [], closed = { port: 0 }
  const room = http.createServer((req, res) => {
    let body = ''
    if (req.url === '/no') { res.writeHead(413).end('too large'); return void setTimeout(() => req.socket.destroy(), 50) }
    req.on('data', d => { body += d }).on('end', () => {
      got.push({ url: req.url!, host: req.headers.host!, body })
      if (req.url === '/open') { res.on('close', () => left.push(req.url!)); res.write('first'); return }
      res.writeHead(201, { 'set-cookie': ['a=1', 'b=2'], 'x-own': 'yes' }).end(`room ${req.method}`)
    })
  })
  let door = '', open = (_port: number) => {}
  const later = new Promise<number>(done => { open = done })
  const outer = http.createServer(front((_req, res) => { res.end('mine') }, id => ({ aaaaaaaa: () => Promise.resolve((room.address() as AddressInfo).port), bbbbbbbb: () => later, cccccccc: () => Promise.reject(starting()), dddddddd: () => Promise.resolve(closed.port) } as Record<string, () => Promise<number>>)[id]?.() ?? null))
  beforeAll(async () => { closed.port = await freePort(); await listen(room); door = `http://127.0.0.1:${await listen(outer)}` })
  afterAll(() => { for (const s of [room, outer]) { s.closeAllConnections(); s.close() } })

  it('takes only the workspace off the address, and leaves everything else as it is', async () => {
    expect(await (await fetch(`${door}/api/me?x=/w/aaaaaaaa/`)).text()).toBe('mine')
    const res = await fetch(`${door}/w/aaaaaaaa/api/files?name=a%20b`, { method: 'PUT', body: 'hello' })
    expect([res.status, res.headers.getSetCookie(), res.headers.get('x-own'), await res.text()]).toEqual([201, ['a=1', 'b=2'], 'yes', 'room PUT'])
    expect((await fetch(`${door}/api/google/callback?code=1&state=aaaaaaaa.secret`)).status).toBe(201)
    expect((await fetch(`${door}/w/aaaaaaaa`)).status).toBe(201)
    expect(got).toEqual([{ url: '/api/files?name=a%20b', host: door.slice(7), body: 'hello' }, { url: '/api/google/callback?code=1&state=aaaaaaaa.secret', host: door.slice(7), body: '' }, { url: '/', host: door.slice(7), body: '' }])
  })
  it('lets go of the line inside when the browser leaves', async () => {
    const leave = new AbortController(), res = await fetch(`${door}/w/aaaaaaaa/open`, { signal: leave.signal })
    expect(new TextDecoder().decode((await res.body!.getReader().read()).value)).toBe('first')
    leave.abort()
    await expect.poll(() => left).toEqual(['/open'])
  })
  it('gives the answer to an upload that is refused, and takes the rest of it, so the browser does not wait', async () => {
    const line = net.connect(Number(door.split(':')[2]), '127.0.0.1'), size = 30_000_000, heard: string[] = []
    line.on('data', d => heard.push(String(d)))
    line.write(`POST /w/aaaaaaaa/no HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${size}\r\n\r\nx`)
    await expect.poll(() => heard.join()).toContain('413')
    line.write(Buffer.alloc(size - 1))
    line.write('GET /w/aaaaaaaa/ HTTP/1.1\r\nHost: localhost\r\n\r\n')
    await expect.poll(() => heard.join(), { timeout: 4_000 }).toContain('HTTP/1.1 201')
    line.destroy()
  })
  it('answers a request that asks for something only one line can do', async () => {
    const answer = await new Promise<string>((done, fail) => { const line = net.connect(Number(door.split(':')[2]), '127.0.0.1', () => line.write('GET /w/aaaaaaaa/ HTTP/1.1\r\nHost: localhost\r\nTrailer: x\r\nTE: trailers\r\nConnection: close\r\n\r\n')); line.once('data', d => { done(String(d)); line.destroy() }).on('error', fail) })
    expect(answer).toMatch(/^HTTP\/1\.1 201 /)
  }, 10_000)
  it('waits for one that is starting, and otherwise shows a page that tries again', async () => {
    const waits = fetch(`${door}/w/bbbbbbbb/`)
    open((room.address() as AddressInfo).port)
    expect((await waits).status).toBe(201)
    for (const id of ['cccccccc', 'dddddddd']) {
      const page = await fetch(`${door}/w/${id}/contacts`, { headers: { accept: 'text/html' } }), json = await fetch(`${door}/w/${id}/api/me`, { method: 'POST', body: 'x' })
      expect([page.status, page.headers.get('retry-after'), await page.text()]).toEqual([503, '3', expect.stringContaining('http-equiv="refresh"')])
      expect([json.status, await json.json()]).toEqual([503, { error: 'This workspace is starting. It opens by itself in a moment.', code: 'workspace_away' }])
    }
  })
})

describe('a second workspace on this computer', () => {
  it('is not there before somebody adds one', async () => {
    expect((await ask('', 'GET', '/workspaces')).body).toEqual([{ id: '', name: '', logo: '', people: 1, unread: 0, here: true }])
    expect(fs.existsSync(path.join(data, 'workspaces'))).toBe(false)
  })
  it('is made with a name, and knows whose it is', async () => {
    await ask('', 'PATCH', '/account', { businessName: 'Northwind', ownerName: 'Robin Park', ownerEmail: 'robin@example.com', currency: 'EUR', aboutBusiness: 'We make chairs' })
    inside('', db => db.prepare(`insert into member_logins (member_id, password, totp, recovery) values ('owner', 'made-up', 'SECRET', '["one"]')`).run())
    expect((await ask('', 'POST', '/workspaces', { name: '  ' })).status).toBe(400)
    expect((await ask('', 'POST', '/workspaces', { name: 'a'.repeat(101) })).status).toBe(400)
    const { status, body } = await ask('', 'POST', '/workspaces', { name: '  Harbor Cafe ' })
    expect([status, body]).toEqual([200, { id: expect.stringMatching(/^[a-z0-9]{8}$/) }])
    second = body.id
    expect((await ask('', 'GET', '/workspaces')).body).toMatchObject([{ id: '', name: 'Northwind', here: true }, { id: second, name: 'Harbor Cafe', here: false }])
    expect((await ask(second, 'GET', '/workspaces')).body).toMatchObject([{ id: '', name: 'Northwind', here: false }, { id: second, name: 'Harbor Cafe', people: 1, here: true }])
    expect((await ask(second, 'GET', '/account')).body).toMatchObject({ businessName: 'Harbor Cafe', ownerName: 'Robin Park', ownerEmail: 'robin@example.com', currency: 'EUR', aboutBusiness: '' })
    expect(inside(second, db => db.prepare('select member_id, password, totp, recovery from member_logins').all())).toEqual([{ member_id: 'owner', password: 'made-up', totp: 'SECRET', recovery: '["one"]' }])
    expect((await ask(second, 'GET', '/setup')).body.pending).toBe(false)
    expect(fs.existsSync(path.join(path.dirname(file(second)), 'half-made'))).toBe(false)
    if (process.platform !== 'win32') expect(fs.statSync(path.dirname(file(second))).mode & 0o777).toBe(0o700)
  })
  it('starts with nothing connected', async () => {
    const { connected } = (await ask(second, 'GET', '/setup')).body as { connected: Record<string, boolean> }
    expect(Object.values(connected).some(Boolean)).toBe(false)
    expect((await ask(second, 'GET', '/ai/status')).body).toMatchObject({ connected: false, mode: null })
  })
  it('has people of its own, whichever door they come through', async () => {
    await ask('', 'POST', '/contacts', { firstName: 'Ava', email: 'same@example.com' })
    await ask(second, 'POST', '/contacts', { firstName: 'Ben', email: 'same@example.com' })
    expect([await names(''), await names(second)]).toEqual([['Ava'], ['Ben']])
  })
  it('hears only its own news, over a line that stays open', async () => {
    const lines = await Promise.all(['', second].map(async id => {
      const leave = new AbortController(), res = await fetch(at(id, '/api/events'), { signal: leave.signal }), got = { text: '' }
      void (async () => { for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) got.text += chunk })().catch(() => {})
      return { got, leave }
    }))
    await expect.poll(() => lines.every(l => l.got.text.includes('event: ping'))).toBe(true)
    await ask(second, 'POST', '/contacts', { firstName: 'Cleo' })
    await ask(second, 'PUT', '/leads/sites', { sites: [] })
    await expect.poll(() => lines[1].got.text).toContain('"leads"')
    expect(lines[0].got.text).not.toContain('"leads"')
    for (const l of lines) l.leave.abort()
  })
  it('carries a big file through whole', async () => {
    const bytes = Buffer.alloc(8_000_000, 'homou'), row = await (await fetch(at(second, '/api/files?name=big.bin'), { method: 'POST', headers: { 'x-crm': '1' }, body: bytes })).json() as { id: string }
    expect(bytes.equals(Buffer.from(await (await fetch(at(second, `/api/files/${row.id}/content`))).arrayBuffer()))).toBe(true)
    expect((await ask('', 'GET', '/files')).body).toEqual([])
  })
  it('refuses a change from a page of the other one', async () => {
    expect(await ask(second, 'POST', '/contacts', { firstName: 'Dora' }, { 'x-crm-in': '' })).toMatchObject({ status: 409, body: { code: 'other_workspace' } })
    expect(await ask('', 'POST', '/contacts', { firstName: 'Dora' }, { 'x-crm-in': second })).toMatchObject({ status: 409 })
    expect((await ask(second, 'POST', '/contacts', { firstName: 'Dora' }, { 'x-crm-in': second })).status).toBe(200)
    expect([await names(''), await names(second)]).toEqual([['Ava'], ['Ben', 'Cleo', 'Dora']])
  })
  it('says so at an address that nobody has', async () => {
    const page = await fetch(at('zzzzzzzz', '/contacts'), { headers: { accept: 'text/html' } })
    expect([page.status, page.headers.get('content-type'), await page.text()]).toEqual([404, 'text/html; charset=utf-8', expect.stringContaining('<a href="/">')])
    expect(await ask('zzzzzzzz', 'GET', '/me')).toMatchObject({ status: 404, body: { code: 'not_found' } })
  })
  it('keeps the line between workspaces private', async () => {
    for (const id of ['', second]) for (const what of ['ids', 'about', 'uses', 'nothing']) for (const pass of ['x', 'é']) expect(await ask(id, 'POST', `/inside/${what}`, {}, { 'x-homou-inside': pass.repeat(43) })).toEqual({ status: 404, body: { error: 'Not found', code: 'not_found' } })
  })
  it('gets its sign-ins back at the one address Google and the AI companies know', async () => {
    const page = await (await fetch(at('', `/api/google/go?ticket=${second}.nothing`))).text()
    expect(page).toContain(`href="/w/${second}/"`)
    expect(await (await fetch(at('', `/auth/callback?state=${second}.nothing`))).text()).toContain('from an earlier try')
  })
  it('opens the door for the team when only this one has teammates', async () => {
    expect(await isFree(port + 2)).toBe(true)
    expect((await ask(second, 'POST', '/team', { people: [{ name: 'Kim Lee', email: 'kim@example.com' }] })).status).toBe(200)
    await expect.poll(async () => await isFree(port + 2)).toBe(false)
    const res = await fetch(at(second, '/api/contacts/none', port + 2))
    expect([res.status, (await res.json() as { code: string }).code]).toEqual([401, 'signed_out'])
  })
  it('adds up what the app shows, and knows every platform somebody is signed in to', async () => {
    for (const [id, site] of [['', 'one'], [second, 'two']]) await ask(id, 'PUT', '/leads/sites', { sites: [{ id: site, name: site, url: `${site}.example.com` }] })
    expect((await ask('', 'GET', '/leads/app/sites')).body).toEqual(['one', 'two'])
    for (const id of ['', second]) inside(id, db => db.exec(`insert into conversations (id, contact_id, unread, last_message_at, created_at) select 'v', id, 1, 1, 1 from contacts where email = 'same@example.com'`))
    expect((await ask('', 'GET', '/leads/app')).body.unread).toBe(2)
    expect((await ask(second, 'GET', '/leads/app')).body.unread).toBe(1)
    expect((await ask('', 'GET', '/workspaces')).body.map((w: WorkspaceView) => w.unread)).toEqual([1, 1])
  })
  it('watches the Downloads folder in one of them at a time', async () => {
    const on = async () => [(await ask('', 'GET', '/leads/downloads')).body.on, (await ask(second, 'GET', '/leads/downloads')).body.on]
    await ask('', 'POST', '/leads/downloads', { on: true })
    expect(await on()).toEqual([true, false])
    await ask(second, 'POST', '/leads/downloads', { on: true })
    expect(await on()).toEqual([false, true])
    await ask('', 'POST', '/leads/downloads', { on: false })
    expect(await on()).toEqual([false, true])
  })
  it.skipIf(process.platform === 'win32')('lets go of Claude in one without signing the computer out', async () => {
    for (const id of ['', second]) put(id, 'ai', { mode: 'signin' })
    expect((await ask(second, 'GET', '/ai/status')).body).toMatchObject({ connected: true, mode: 'signin' })
    expect((await ask(second, 'DELETE', '/ai/companies/claude')).status).toBe(200)
    expect([setting('', 'ai').mode, setting(second, 'ai').mode]).toEqual(['signin', null])
    expect((await ask('', 'GET', '/ai/status')).body).toMatchObject({ connected: true, mode: 'signin' })
    const log = path.join(dir, 'claude.log')
    expect(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').not.toMatch(/log\s?out/)
  })
})

describe('when something happens to one of them', () => {
  it('goes back to a backup alone, and opens again by itself', async () => {
    const { name } = (await ask(second, 'POST', '/backups', {})).body, before = (await ask('', 'GET', '/health')).body, was = (await ask(second, 'GET', '/health')).body
    await ask(second, 'POST', '/contacts', { firstName: 'Eve' })
    expect((await ask(second, 'POST', `/backups/${name}/restore`)).body).toEqual({ startsAgain: true })
    await expect.poll(async () => (await ask(second, 'GET', '/health')).body.since ?? was.since, { timeout: 30_000 }).not.toBe(was.since)
    expect(await names(second)).toEqual(['Ben', 'Cleo', 'Dora'])
    expect((await ask('', 'GET', '/health')).body).toEqual(before)
  })
  it('starts again when it crashed, and the other one goes on meanwhile', async () => {
    const was = (await ask(second, 'GET', '/health')).body.since
    fs.writeFileSync(path.join(dir, 'crash'), '')
    await expect.poll(() => said).toContain('sabotage')
    expect(await names('')).toEqual(['Ava'])
    await expect.poll(async () => (await ask(second, 'GET', '/health')).body.since ?? was, { timeout: 30_000 }).not.toBe(was)
    expect(await names(second)).toEqual(['Ben', 'Cleo', 'Dora'])
  })
  it('takes a new one away again when it does not start', async () => {
    fs.writeFileSync(path.join(dir, 'broken'), '')
    expect(await ask('', 'POST', '/workspaces', { name: 'Never' })).toMatchObject({ status: 500, body: { code: 'not_made', error: expect.stringContaining('taken away again') } })
    expect(fs.readdirSync(path.join(data, 'workspaces'))).toEqual([second])
    expect((await ask('', 'GET', '/workspaces')).body).toHaveLength(2)
  })
  it('adds another one from the second', async () => {
    const { body } = await ask(second, 'POST', '/workspaces', { name: 'Third' })
    expect((await ask(body.id, 'GET', '/workspaces')).body.map((w: WorkspaceView) => w.name)).toEqual(['Northwind', 'Harbor Cafe', 'Third'])
    expect(await names(body.id)).toEqual([])
  })
  it('ends all of them with one signal, and leaves nothing behind', async () => {
    const all = () => ['', ...fs.readdirSync(path.join(data, 'workspaces'))]
    if (process.platform === 'win32') { await stop(); for (const id of all()) inside(id, db => db.pragma('user_version')); return }
    inside(second, db => db.exec(`insert into messages (id, conversation_id, contact_id, channel, direction, status, body, source, created_at) select 'm', 'v', contact_id, 'email', 'out', 'sending', 'Hello', 'me', ${Date.now()} from conversations`))
    let ended = false
    const code = stop().finally(() => { ended = true })
    await new Promise(done => setTimeout(done, 1_000))
    expect(ended).toBe(false)
    inside(second, db => db.exec(`update messages set status = 'sent' where id = 'm'`))
    expect(await code).toBe(0)
    expect([await isFree(port), await isFree(port + 2)]).toEqual([true, true])
    for (const id of all()) expect(fs.existsSync(`${file(id)}-wal`), id).toBe(false)
  })
  it('opens the others while one cannot be opened, and says why', async () => {
    const half = path.join(data, 'workspaces/half0000')
    fs.mkdirSync(half)
    fs.writeFileSync(path.join(half, 'half-made'), '')
    const stuck = path.join(data, 'workspaces/half1111'), empty = path.join(data, 'workspaces/half2222')
    for (const at of [path.join(stuck, 'files'), empty]) fs.mkdirSync(at, { recursive: true })
    for (const name of ['half-made', 'files/a']) fs.writeFileSync(path.join(stuck, name), '')
    fs.chmodSync(path.join(stuck, 'files'), 0o500)
    inside('', db => db.exec("insert into members (id, name, email, color, role, sees, status, short, created_at, updated_at) values ('m1', 'Lee Park', 'lee@example.com', '#000000', 'member', 'all', 'invited', 'aaaaaa', 1, 1)"))
    fs.copyFileSync(file(second), path.join(dir, 'whole.db'))
    fs.writeFileSync(file(second), 'this is not a database, whatever its name says. '.repeat(100))
    try { await start() } finally { if (fs.existsSync(stuck)) fs.chmodSync(path.join(stuck, 'files'), 0o700) }
    expect([half, empty].map(at => fs.existsSync(at))).toEqual([false, false])
    const strangers = new Set<string>(), stranger = () => fetch(at(second, '/api/me', port + 2)).then(async res => { strangers.add(await res.text()) }, () => {})
    await expect.poll(async () => { await Promise.all(Array.from({ length: 5 }, stranger)); return [...strangers].join() }, { timeout: 30_000 }).toContain('workspace_shut')
    expect([...strangers].join()).not.toContain(dir)
    await expect.poll(async () => (await ask(second, 'GET', '/health')).body.code, { timeout: 30_000 }).toBe('workspace_shut')
    const page = await fetch(at(second, '/'), { headers: { accept: 'text/html' } })
    expect([page.status, await page.text()]).toEqual([503, expect.stringContaining('is damaged and cannot be opened')])
    expect((await ask('', 'GET', '/workspaces')).body.map((w: WorkspaceView) => w.name)).toEqual(['Northwind', 'Third'])
    expect((await ask('', 'GET', '/leads/app/sites'))).toMatchObject({ status: 503, body: { error: 'One of your workspaces does not answer. Try again in a moment.' } })
    expect(await names('')).toEqual(['Ava'])
    await stop()
    fs.copyFileSync(path.join(dir, 'whole.db'), file(second))
  })
  it('takes the sign-ins of the others right after going back, before an old password counts again', async () => {
    const login = (id: string, password: string, at: number) => inside(id, db => {
      db.exec("insert or ignore into members (id, name, email, color, role, sees, status, short, created_at, updated_at) values ('m2', 'Ida Moss', 'ida@example.com', '#000000', 'member', 'all', 'active', 'bbbbbb', 1, 1)")
      db.prepare("insert into member_logins (member_id, password, password_at, recovery) values ('m2', ?, ?, '[]')").run(password, at)
    })
    login('', 'old', 5); login(second, 'new', 9)
    put('', 'went_back', { at: 7, to: 1, undo: '', on: false })
    await start()
    await expect.poll(() => inside('', db => db.prepare("select password from member_logins where member_id = 'm2'").pluck().get()), { timeout: 40_000 }).toBe('new')
    await stop()
  })
  it('hears of the outside address of the first one', async () => {
    put('', 'team_address', 'https://crm.example.com')
    await start()
    await expect.poll(() => setting(second, 'team_address'), { timeout: 30_000 }).toBe(`https://crm.example.com/w/${second}`)
    expect(fs.readdirSync(path.join(data, 'workspaces')).filter(id => id.startsWith('half'))).toEqual([])
  })
})
