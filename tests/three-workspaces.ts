import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { serve, type ServerType } from '@hono/node-server'
import Database from 'better-sqlite3'
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest'

const KEY = process.env.CRM_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')
const { app } = await import('../server/app.ts'), { sqlite } = await import('../server/db/index.ts'), { inside, keeper } = await import('../server/lib/inside.ts'), { setAccount } = await import('../server/lib/settings.ts')
const { keepInStep } = await import('../server/services/logins.ts'), { codeOf } = await import('../server/services/sign-in.ts')

export const B = 'bbbbbbbb', C = 'cccccccc', GOOD = 'purple cactus on tuesdays', BETTER = 'nine wet umbrellas sing', THIRD = 'seven slow turtles paint'
export type Place = '' | typeof B | typeof C
export type Any = any
const ROOT = path.resolve(import.meta.dirname, '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-one-login-')), url = (file: string) => JSON.stringify(pathToFileURL(path.join(ROOT, file)).href)
const PROGRAM = `
  const { serve } = await import('@hono/node-server'), { app } = await import(${url('server/app.ts')}), { inside } = await import(${url('server/lib/inside.ts')}), { keepInStep } = await import(${url('server/services/logins.ts')})
  inside.reach = (to, request) => fetch(new Request(process.env.FRONT + '/' + (to || 'first') + new URL(request.url).pathname, request))
  const server = serve({ port: 0, hostname: '127.0.0.1', fetch: async request => {
    const at = new URL(request.url), headers = new Headers(request.headers), door = headers.get('x-door') ?? 'home'
    if (at.pathname === '/keep-in-step') { await keepInStep(); return new Response('ok') }
    headers.set('host', door === 'home' ? 'localhost:4747' : 'localhost:4749')
    return app.fetch(new Request(request, { headers }), { door, incoming: { socket: { remoteAddress: headers.get('x-from') } } })
  } }, at => console.log('port ' + at.port))
`
export const down = new Set<string>(), asked: string[] = [], bases: Record<string, Database.Database> = { '': sqlite }
const ports: Record<string, number> = {}, children: ChildProcess[] = []
let front: ServerType
async function reach(to: string, pathname: string, headers: Record<string, string>, body: string): Promise<Response> {
  asked.push(`${to || 'first'} ${pathname.replace('/api/inside/', '')}`)
  if (down.has(to)) throw new Error('It is down')
  const sent = { method: 'POST', headers: { ...headers, host: 'localhost:4747' }, body }
  return to ? fetch(`http://127.0.0.1:${ports[to]}${pathname}`, sent) : app.request(`http://localhost:4747${pathname}`, sent, { door: 'home' })
}
const headersOf = (request: Request) => Object.fromEntries([...request.headers].filter(([k]) => k === 'content-type' || k.startsWith('x-')))
beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  inside.reach = async (to, request) => reach(to, new URL(request.url).pathname, headersOf(request), await request.text())
  front = serve({ port: 0, hostname: '127.0.0.1', fetch: async request => { const [, to, ...rest] = new URL(request.url).pathname.split('/'); return reach(to === 'first' ? '' : to, `/${rest.join('/')}`, headersOf(request), await request.text()).catch(() => Response.json({ code: 'workspace_shut', error: 'It is down' }, { status: 503 })) } })
  await new Promise(done => front.once('listening', done))
  const FRONT = `http://127.0.0.1:${(front.address() as AddressInfo).port}`
  await Promise.all([B, C].map(async id => {
    const at = path.join(dir, id), child = spawn(process.execPath, ['--input-type=module', '-e', PROGRAM], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CRM_DB_MEMORY: '', CRM_DATA_DIR: at, CRM_WORKSPACE: id, CRM_MASTER_KEY: KEY, FRONT } })
    children.push(child)
    ports[id] = Number(await new Promise<string>((done, fail) => { child.stdout!.on('data', text => { const port = /port (\d+)/.exec(String(text)); if (port) done(port[1]) }); child.once('exit', () => fail(new Error(`${id} did not start`))) }))
    bases[id] = new Database(path.join(at, 'crm.db'))
  }))
  setAccount({ businessName: 'Acme', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', timezone: 'America/Los_Angeles' })
  for (const [id, name] of [[B, 'Bakery'], [C, 'Circus']] as const) bases[id].prepare(`insert into settings (key, value, secret, updated_at) values ('account', ?, 0, 1) on conflict (key) do update set value = excluded.value`).run(JSON.stringify({ businessName: name, ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', timezone: 'America/Los_Angeles' }))
  keeper.ids = () => [B, C]
}, 120_000)
afterAll(async () => {
  for (const id of [B, C]) bases[id]?.close()
  await Promise.all(children.map(c => new Promise(done => { c.once('exit', done); c.kill('SIGKILL') })))
  front.close()
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})
afterEach(() => { down.clear(); for (const db of Object.values(bases)) db.exec('delete from sign_in_tries') })

export function browser(door: 'home' | 'team' = 'team', from = '203.0.113.5') {
  const jar: Record<string, string> = {}
  const go = async (place: Place, method: string, address: string, body?: unknown, more: Record<string, string> = {}) => {
    const port = door === 'home' ? 4747 : 4749, headers = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0', ...(method !== 'GET' && { 'x-crm': '1', 'content-type': 'application/json' }), cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...more }, sent = { method, body: body === undefined ? undefined : JSON.stringify(body) }
    const res = place ? await fetch(`http://127.0.0.1:${ports[place]}/api${address}`, { ...sent, headers: { ...headers, 'x-door': door, 'x-from': from } }) : await app.request(`http://localhost:${port}/api${address}`, { ...sent, headers: { ...headers, host: `localhost:${port}` } }, { door, incoming: { socket: { remoteAddress: from } } })
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'), at = pair.indexOf('='); if (/max-age=0/i.test(c)) delete jar[pair.slice(0, at)]; else jar[pair.slice(0, at)] = pair.slice(at + 1) }
    return { status: res.status, json: await res.json().catch(() => null) as Any }
  }
  return { jar, go, get: (p: Place, a: string) => go(p, 'GET', a), post: (p: Place, a: string, b: unknown = {}) => go(p, 'POST', a, b), patch: (p: Place, a: string, b: unknown) => go(p, 'PATCH', a, b), del: (p: Place, a: string) => go(p, 'DELETE', a) }
}
export type Browser = ReturnType<typeof browser>
export const olive = browser('home'), ALL: Place[] = ['', B, C], tokenIn = (link: string) => link.split('#')[1]
export const one = (p: Place, sql: string, ...values: unknown[]) => bases[p].prepare(sql).get(...values) as Any, run = (p: Place, sql: string, ...values: unknown[]) => bases[p].prepare(sql).run(...values)
export const statusOf = (p: Place, id: string) => one(p, 'select status from members where id = ?', id)?.status as string | undefined, passwordOf = (p: Place, id: string) => one(p, 'select password from member_logins where member_id = ?', id)?.password as string | undefined
export const sessionsOf = (p: Place, id: string) => bases[p].prepare('select id from sessions where member_id = ?').pluck().all(id) as string[]
export const codeNow = (secret: string) => codeOf(secret, Math.floor(Date.now() / 30_000)), keep = (p: Place) => (p ? fetch(`http://127.0.0.1:${ports[p]}/keep-in-step`) : keepInStep())

export async function add(p: Place, name: string, more: object = {}, who = olive) {
  const { status, json } = await who.post(p, '/team', { people: [{ email: `${name}@example.com` }], ...more })
  expect(status, JSON.stringify(json)).toBe(200)
  return json.added[0] as { id: string; link: string | null }
}
export async function also(from: Place, to: Place, id: string, more: object = {}, who = olive) {
  const { status, json } = await who.post(from, `/team/${id}/workspaces`, { workspace: to, ...more })
  expect([status, json.link]).toEqual([200, null])
  expect(statusOf(to, id)).toBe('active')
}
export async function join(p: Place, name: string, more: object = {}, password = GOOD) {
  const { id } = await add(p, name, more), who = browser(), { json: { link } } = await olive.post(p, `/team/${id}/link`)
  expect(await who.post(p, '/in/accept', { token: tokenIn(link), password })).toMatchObject({ status: 200, json: { ok: true } })
  return { id, who }
}
export async function signIn(p: Place, name: string, password = GOOD) {
  const who = browser(), res = await who.post(p, '/in/password', { email: `${name}@example.com`, password })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return { who, said: res.json }
}

