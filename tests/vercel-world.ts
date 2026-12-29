import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { HostView } from '../shared/host.ts'
import { codeOf } from '../server/services/sign-in.ts'
import { freePort, PASSWORD } from './host-world.ts'
import { FakeSupabase } from './supabase-fake.ts'
import { FakeVercel } from './vercel-fake.ts'

/** A computer with a filled CRM, its Supabase, a Vercel account and somebody who counts what arrives. The CRM is a real program in both places. */
const ROOT = path.resolve(import.meta.dirname, '..')
export async function vercelWorld(dir: string, fill: Record<string, number>, more: Record<string, string> = {}) {
  const arrived: { id: string; from: string; at: number }[] = [], port = await freePort(), log = path.join(dir, 'home.log'), data = path.join(dir, 'data')
  const sink = http.createServer((req, res) => { req.resume(); req.on('end', async () => { if (req.url!.startsWith('/about/')) { world.about(req.url!.slice(7)); return void res.end() } arrived.push({ id: req.url!.slice(1), from: String(req.headers.from), at: Date.now() }); await sleep(world.hold); res.end('ok') }) })
  await new Promise<void>(done => sink.listen(0, '127.0.0.1', done))
  const SINK = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`, supabase = await new FakeSupabase().start(), project = await supabase.addProject('Example Studio'), vercel = await new FakeVercel(path.join(dir, 'vercel')).start()
  // Claude, writing slowly: a word every `pause` ms.
  const claude = http.createServer((req, res) => { req.resume(); req.on('end', async () => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end('{"data":[]}') }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const say = (e: { type: string } & Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`), text = (t: string) => say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })
    say({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
    say({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    for (const word of ['One ', 'word ', 'after ', 'the ', 'other.']) { text(word); await sleep(400) }
    say({ type: 'content_block_stop', index: 0 }); say({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }); say({ type: 'message_stop' })
    res.end()
  }) })
  await new Promise<void>(done => claude.listen(0, '127.0.0.1', done))
  vercel.more = { SINK, FAKE_CLAUDE: `http://127.0.0.1:${(claude.address() as AddressInfo).port}`, CRM_UNDO_MS: '0', FAKE_SUPABASE: supabase.url, NODE_OPTIONS: `--import ${path.join(ROOT, 'tests/vercel-box.ts')}`, ...more }
  const { PATH, HOME, TMPDIR } = process.env, base = { PATH, HOME, TMPDIR, CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_UNDO_MS: '0', TZ: 'America/Los_Angeles' } as unknown as NodeJS.ProcessEnv
  const { ids } = JSON.parse(execFileSync(process.execPath, ['tests/host-fill.ts', JSON.stringify(fill)], { cwd: ROOT, env: base }).toString().trim().split('\n').at(-1)!) as { ids: string[] }
  let home: ChildProcess | null = null, secret = ''
  const world = {
    supabase, project, vercel, arrived, ids, /** Where the program of the computer is. */ program: ROOT, hold: 0, /** A message is about to leave. */ about: (_id: string) => {}, data, /** Of the computer, for its next start. */ env: base,
    async start() {
      const mine = home = spawn(process.execPath, ['--import', './tests/host-sink.ts', '--import', './tests/vercel-home.ts', 'server/index.ts'], { cwd: world.program, stdio: ['ignore', fs.openSync(log, 'a'), fs.openSync(log, 'a')], env: { ...base, SINK, FROM: 'home', FAKE_VERCEL: vercel.api, FAKE_SITE: vercel.site, FAKE_SUPABASE: supabase.url } })
      for (let i = 0; i < 600; i++) { if (mine.exitCode !== null) break; try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return } catch { /* not yet */ } await sleep(50) }
      throw new Error(`The CRM did not start:\n${world.log()}`)
    },
    async kill(signal: NodeJS.Signals = 'SIGKILL') { const mine = home; home = null; if (!mine || mine.exitCode !== null || mine.signalCode) return; await new Promise<void>(done => { mine.once('exit', () => done()); mine.kill(signal) }) },
    log: () => fs.readFileSync(log, 'utf8').slice(-3000),
    async ask<T = any>(method: string, to: string, body?: unknown, id = ''): Promise<{ status: number; body: T }> {
      const res = await fetch(`http://localhost:${port}${id && `/w/${id}`}/api${to}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: res.status, body: await res.json().catch(() => null) as T }
    },
    async connect(...ids: string[]) {
      const done = await world.ask('POST', '/supabase/connect', { token: supabase.addToken(), ref: project.ref })
      if (done.status !== 200) throw new Error(JSON.stringify(done.body))
      for (const id of ['', ...ids]) await world.wait(async () => (await world.ask('GET', '/supabase/status', undefined, id)).body.phase === 'live', 'Supabase is in step')
    },
    async lock() {
      await world.ask('POST', '/me/password', { password: PASSWORD })
      secret = (await world.ask('POST', '/me/code', {})).body.secret
      const on = await world.ask('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) - 1) })
      if (on.status !== 200) throw new Error(JSON.stringify(on.body))
    },
    async another(name: string, { people = 20, texts = 0, from = 0, every = 1_000, big = 0 } = {}) {
      const must = async (method: string, to: string, body: unknown, id = '') => { const r = await world.ask(method, to, body, id); if (r.status !== 200) throw new Error(`${method} ${to} ${JSON.stringify(r)}`); return r.body }
      const { id } = await must('POST', '/workspaces', { name }) as { id: string }, start = Date.now(), planned: string[] = []
      for (let i = 0; i < people; i++) {
        const c = await must('POST', '/contacts', { firstName: `${name} ${i}`, phone: `+1415556${1000 + i}` }, id)
        if (i < texts) planned.push((await must('POST', '/messages', { contactId: c.id, channel: 'sms', body: `Planned ${name} ${i}`, scheduledAt: Math.max(start + 1_000, start + from + i * every) }, id)).id)
      }
      if (big) await fetch(`http://localhost:${port}/w/${id}/api/files?name=large.bin`, { method: 'POST', headers: { 'x-crm': '1' }, body: Buffer.from(Array.from({ length: big }, (_, i) => (i * 17 + (i >> 8)) & 255)) })
      return { id, planned }
    },
    vercelToken: (token = [...vercel.tokens][0]) => world.ask('POST', '/host/vercel', { token }),
    async begin(memory?: number) { await world.vercelToken(); return world.ask<HostView>('POST', '/host/begin', { host: 'vercel', memory }) },
    renew: (more = '') => { const { HOMOU_DOOR } = vercel.mine()!.env; return fetch(`${vercel.site}/api/homou-door?do=renew${more}`, { method: 'POST', headers: { authorization: `Bearer ${HOMOU_DOOR}` } }) },
    view: async () => (await world.ask<HostView>('GET', '/host')).body,
    async wait(right: () => unknown, what: string, ms = 90_000) {
      for (const from = Date.now(); Date.now() - from < ms; await sleep(60)) if (await Promise.resolve(right()).catch(() => false)) return
      throw new Error(`Never: ${what}\n${JSON.stringify(await world.view().catch(() => null))}\n${world.log()}\n${vercel.logs()}`)
    },
    async until(phase: HostView['phase']) {
      let problem: string | null = null
      await world.wait(async () => { const v = await world.view(); problem = v.busy ? null : v.problem; return problem || (v.phase === phase && !v.busy) }, `the move is at "${phase}"`)
      if (problem) throw new Error(`${problem}\n${world.log()}\n${vercel.logs()}`)
    },
    async visitor(signIn = true) {
      const jar = new Map<string, string>()
      const go = async (method: string, to: string, body?: unknown, raw?: Uint8Array) => {
        const res = await fetch(`${vercel.site}${to}`, { method, redirect: 'manual', headers: { 'x-crm': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: raw ? raw as Uint8Array<ArrayBuffer> : body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(100_000) }).catch(() => null)
        if (!res) return { status: 0, body: null as any, res: null }
        for (const c of res.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!; jar.set(k, v) }
        if (/event-stream/.test(res.headers.get('content-type') ?? '')) return { status: res.status, body: null as any, res }
        const text = await res.text().catch(() => '')
        return { status: res.status, body: ((): any => { try { return JSON.parse(text) } catch { return text } })(), res }
      }
      // Every code counts once and five wrong ones are too many, so whoever signs in right after somebody else begins again with the next code.
      for (let i = 0; signIn; i++) {
        const first = await go('POST', '/api/in/password', { email: 'olive@example.com', password: PASSWORD })
        if (first.status !== 200 || !first.body.code) { if (i < 20 && first.status !== 401) { await sleep(3_000); continue } throw new Error(`Password: ${first.status} ${JSON.stringify(first.body)}`) }
        const then = await go('POST', '/api/in/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) + (i % 2)) })
        if (then.status === 200) break
        if (i > 20) throw new Error(`Code: ${JSON.stringify(then.body)}`)
        await sleep(4_000)
      }
      return go
    },
    /** The note in Supabase, the way the door reads it. */
    note: async (id = '') => { const [row] = await supabase.byHand(project, `select n, value from ${id ? `crm_${id}` : 'crm'}._online`); return row ? { n: Number(row.n), ...JSON.parse(row.value) } : null },
    async end() { await world.kill(); await vercel.stop(); await supabase.stop(); for (const s of [sink, claude]) { s.closeAllConnections(); s.close() } },
  }
  return world
}
export type VercelWorld = Awaited<ReturnType<typeof vercelWorld>>
