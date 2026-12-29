import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { HostView } from '../shared/host.ts'
import { codeOf } from '../server/services/sign-in.ts'

/** A computer with a filled CRM, a company to put it online at, and somebody who counts what arrives. All of it real programs on this computer, so they can be killed. */
const ROOT = path.resolve(import.meta.dirname, '..')
const isFree = (port: number) => new Promise<boolean>(done => { const s = net.createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true))) })
export async function freePort(): Promise<number> {
  const port = 10_000 + Math.floor(Math.random() * 20_000), free = await Promise.all([port, port + 2].map(isFree))
  return free.every(Boolean) ? port : freePort()
}
type Pack = { parts: number; whole?: boolean; next: unknown } | null
export const PASSWORD = 'violet harbor teapot 7'

/** A version of the program in a folder of its own, with one more change to the data when `sql` is given. */
export function programAt(folder: string, version: string, sql: Record<string, string> = {}): string {
  for (const part of ['server', 'shared', 'cloud', 'package.json']) fs.cpSync(path.join(ROOT, part), path.join(folder, part), { recursive: true })
  fs.mkdirSync(path.join(folder, 'tests'))
  for (const f of fs.readdirSync(path.join(ROOT, 'tests')).filter(f => /^host-(fake|sink|fill|serve)/.test(f))) fs.copyFileSync(path.join(ROOT, 'tests', f), path.join(folder, 'tests', f))
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(folder, 'node_modules'), 'junction')
  const file = path.join(folder, 'package.json'), journal = path.join(folder, 'server/db/migrations/meta/_journal.json'), j = JSON.parse(fs.readFileSync(journal, 'utf8')) as { entries: { idx: number; when: number; tag: string }[] }
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version }))
  for (const [tag, text] of Object.entries(sql)) { const last = j.entries.at(-1)!; j.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1_000, tag }); fs.writeFileSync(path.join(folder, `server/db/migrations/${tag}.sql`), text) }
  fs.writeFileSync(journal, JSON.stringify(j))
  return folder
}

export async function makeWorld(dir: string, fill: Record<string, number>, { program = ROOT, env: more = {} }: { program?: string; /** SUPABASE, QUIET, PACE and FULL, see host-sink.ts. */ env?: Record<string, string> } = {}) {
  const data = path.join(dir, 'data'), port = await freePort(), at = await freePort(), arrived: { id: string; from: string; at: number }[] = [], log = path.join(dir, 'home.log')
  const { PATH, HOME, TMPDIR } = process.env, base = { PATH, HOME, TMPDIR, CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_UNDO_MS: '0', TZ: 'America/Los_Angeles' } as unknown as NodeJS.ProcessEnv
  const sink = http.createServer((req, res) => { req.resume(); req.on('end', async () => { arrived.push({ id: req.url!.slice(1), from: String(req.headers.from), at: Date.now() }); await sleep(world.hold); res.end('ok') }) })
  await new Promise<void>(done => sink.listen(0, '127.0.0.1', done))
  const SINK = `http://127.0.0.1:${(sink.address() as net.AddressInfo).port}`
  const { ids } = JSON.parse(execFileSync(process.execPath, ['tests/host-fill.ts', JSON.stringify(fill)], { cwd: program, env: base }).toString().trim().split('\n').at(-1)!) as { ids: string[] }
  const company = spawn(process.execPath, ['tests/host-company.ts', String(at), path.join(dir, 'company')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], env: { PATH, HOME, TMPDIR, SINK, ...more } as unknown as NodeJS.ProcessEnv })
  await new Promise<void>(done => company.stdout!.once('data', () => done()))
  let home: ChildProcess | null = null, secret = ''
  const world = {
    dir, data, port, ids, arrived, /** How long the way to somebody takes. */ hold: 0, log, address: `http://localhost:${at}`, program,
    async start() {
      const mine = home = spawn(process.execPath, ['--import', './tests/host-sink.ts', '--import', './tests/host-fake.ts', 'server/index.ts'], { cwd: world.program, stdio: ['ignore', fs.openSync(log, 'a'), fs.openSync(log, 'a')], env: { ...base, ...more, SINK, COMPANY: `http://localhost:${at}/__cf`, FROM: 'home', FAKE_HOST: String(at) } })
      // On Windows a program cannot start itself again. There the app does it (desktop/), or whoever started it.
      if (process.platform === 'win32') mine.once('exit', code => { if (code === 0 && home === mine) void world.start() })
      for (let i = 0; i < 400; i++) { if (mine.exitCode !== null) throw new Error(`The CRM did not start:\n${fs.readFileSync(log, 'utf8').slice(-2000)}`); try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return } catch { /* not yet */ } await sleep(50) }
      throw new Error('The CRM does not answer')
    },
    /** Hard, like a computer that loses its power. */
    async kill(signal: NodeJS.Signals = 'SIGKILL') { const mine = home; home = null; if (!mine || mine.exitCode !== null || mine.signalCode) return; await new Promise<void>(done => { mine.once('exit', () => done()); mine.kill(signal) }) },
    alive: () => !!home && home.exitCode === null && !home.signalCode,
    async ask<T = any>(method: string, to: string, body?: unknown, id = ''): Promise<{ status: number; body: T }> {
      const res = await fetch(`http://localhost:${port}${id && `/w/${id}`}/api${to}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: res.status, body: await res.json().catch(() => null) as T }
    },
    async company(what: string, body: object = {}) { return await (await fetch(`${world.address}/__company/${what}`, { method: 'POST', body: JSON.stringify(body) })).json() as any },
    note: () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'online.json'), 'utf8')) as { phase: string; pack: Pack; others?: Record<string, { pack: Pack }>; problem: string | null } } catch { return { phase: 'here', pack: null, others: {}, problem: null } } },
    /** The owner sets how to sign in, the way the page does it. */
    async lock() {
      const set = await world.ask('POST', '/me/password', { password: PASSWORD })
      if (set.status !== 200) throw new Error(JSON.stringify(set.body))
      secret = (await world.ask('POST', '/me/code', {})).body.secret
      const on = await world.ask('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) - 1) })
      if (on.status !== 200) throw new Error(JSON.stringify(on.body))
    },
    begin: () => world.ask<HostView>('POST', '/host/begin', { host: 'cloudflare' }),
    async another(name: string, { people = 20, texts = 0, from = 0, every = 1_000, big = 0 } = {}) {
      const must = async (method: string, to: string, body: unknown, id = '') => { const r = await world.ask(method, to, body, id); if (r.status !== 200) throw new Error(`${method} ${to} ${JSON.stringify(r)}`); return r.body }
      const { id } = await must('POST', '/workspaces', { name }) as { id: string }, start = Date.now()
      for (let i = 0; i < people; i++) {
        const c = await must('POST', '/contacts', { firstName: `${name} ${i}`, phone: `+1415556${1000 + i}` }, id)
        if (i < texts) await must('POST', '/messages', { contactId: c.id, channel: 'sms', body: `Planned ${name} ${i}`, scheduledAt: Math.max(start + 1_000, start + from + i * every) }, id)
      }
      if (big) await fetch(`http://localhost:${port}/w/${id}/api/files?name=large.bin`, { method: 'POST', headers: { 'x-crm': '1' }, body: Buffer.from(Array.from({ length: big }, (_, i) => (i * 17 + (i >> 8)) & 255)) })
      return id
    },
    /** Waits for the move to be somewhere, or says where it stands. */
    async until(phase: string, ms = 60_000) {
      let last = ''
      for (const from = Date.now(); Date.now() - from < ms; await sleep(40)) { const n = world.note(); last = JSON.stringify(n); if (n.phase === phase && (phase !== 'here' || world.alive() && (await world.ask('GET', '/host').catch(() => null))?.body?.phase === 'here')) return }
      throw new Error(`It is not at "${phase}": ${last}\n${fs.readFileSync(log, 'utf8').slice(-3000)}\n${fs.existsSync(path.join(dir, 'company/online.log')) ? fs.readFileSync(path.join(dir, 'company/online.log'), 'utf8').slice(-3000) : ''}`)
    },
    /** Somebody on another computer. Signs in with password and code when asked to, and keeps the cookies. */
    async visitor(signIn = false) {
      const jar = new Map<string, string>()
      const go = async (method: string, to: string, body?: unknown) => {
        const res = await fetch(`${world.address}${to}`, { method, redirect: 'manual', headers: { 'x-crm': '1', 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body === undefined ? undefined : JSON.stringify(body) })
        for (const c of res.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!; jar.set(k, v) }
        const bytes = Buffer.from(await res.arrayBuffer()), text = bytes.toString()
        return { status: res.status, bytes, body: ((): any => { try { return JSON.parse(text) } catch { return text } })() }
      }
      if (signIn) {
        const first = await go('POST', '/api/in/password', { email: 'olive@example.com', password: PASSWORD })
        if (first.status !== 200 || !first.body.code) throw new Error(`Password: ${JSON.stringify(first)}`)
        for (let i = 0; ; i++) { const then = await go('POST', '/api/in/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) + (i % 2)) }); if (then.status === 200) break; if (i > 40) throw new Error(`Code: ${JSON.stringify(then)}`); await sleep(1_000) }
      }
      return Object.assign(go, { cookie: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ') })
    },
    async end() { await world.kill(); company.kill('SIGTERM'); await new Promise(done => company.once('exit', done)); sink.close(); sink.closeAllConnections() },
  }
  return world
}
export type World = Awaited<ReturnType<typeof makeWorld>>
