import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { json } from 'node:stream/consumers'
import { pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { start as startObject, type Running } from '../host/cloudflare/tests/start.ts'
import { codeOf } from '../server/services/sign-in.ts'
import type { HostKey, HostView } from '../shared/host.ts'
import { FakeCloudflare } from './cloud-fake.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { APP, FakeGoogle } from './google-fake.ts'
import { FakeHosting, type Script } from './host-cloudflare-fake.ts'
import { freePort, PASSWORD } from './host-world.ts'
import { FakeSupabase } from './supabase-fake.ts'
import { FakeVercel } from './vercel-fake.ts'

/**
 * Everything a CRM needs from the outside, on this computer, under the real addresses: Google, Twilio, Anthropic, Supabase, Cloudflare with the booking page and the CRM in
 * its own runtime, and Vercel with the machine that runs what was sent up. The computer of the owner is a real program that knows nothing of all this (whole-net.ts).
 */
const ROOT = path.resolve(import.meta.dirname, '..'), real = globalThis.fetch
type Any = any
const HOP = /^(host|connection|keep-alive|content-length|transfer-encoding|accept-encoding|expect|mf-.*)$/i
const GOOGLE: [RegExp, string][] = [[/^oauth2\.googleapis\.com/, ''], [/^gmail\.googleapis\.com\/gmail\/v1\/users\/me/, '/gmail'], [/^gmail\.googleapis\.com\/upload\/gmail\/v1\/users\/me/, '/upload'], [/^www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events/, '/calendar'], [/^www\.googleapis\.com\/calendar\/v3\/calendars/, '/calendars'], [/^www\.googleapis\.com\/calendar\/v3\/users\/me\/calendarList/, '/calendarList'], [/^www\.googleapis\.com\/calendar\/v3\/freeBusy/, '/freeBusy']]

/** A copy of the program as a later version. Its update makes the table of the people anew, which is what once took everything along, and changes one of them. */
export async function laterVersion(folder: string, version: string) {
  for (const part of ['server', 'shared', 'cloud', 'host', 'scripts', 'dist', 'tests', 'package.json']) fs.cpSync(path.join(ROOT, part), path.join(folder, part), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(folder, 'node_modules'), 'junction')
  const about = path.join(folder, 'package.json'), at = path.join(folder, 'server/db/migrations'), journal = path.join(at, 'meta/_journal.json'), j = JSON.parse(fs.readFileSync(journal, 'utf8')), last = j.entries.at(-1), cut = '--> statement-breakpoint'
  fs.writeFileSync(about, JSON.stringify({ ...JSON.parse(fs.readFileSync(about, 'utf8')), version }))
  const { default: Database } = await import('better-sqlite3'), { STEPS, take } = await import('../server/db/update.ts'), db = new Database(':memory:')
  take(db, STEPS)
  const { sql } = db.prepare(`select sql from sqlite_master where name = 'contacts'`).get() as { sql: string }, extra = db.prepare(`select sql from sqlite_master where tbl_name = 'contacts' and type in ('index', 'trigger') and sql is not null`).pluck().all() as string[]
  db.close()
  j.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1_000, tag: '9999_later' })
  fs.writeFileSync(journal, JSON.stringify(j))
  fs.writeFileSync(path.join(at, '9999_later.sql'), [sql.replace(/create table\s+[`"]?contacts[`"]?/i, 'CREATE TABLE `__new_contacts`'), 'INSERT INTO __new_contacts SELECT * FROM contacts', 'DROP TABLE contacts', 'ALTER TABLE __new_contacts RENAME TO contacts', 'ALTER TABLE contacts ADD later text', ...extra, `UPDATE contacts SET job_title = 'Changed by the update' WHERE email = 'anna@client.test'`].join(`;\n${cut}\n`))
  return folder
}

export async function wholeWorld(dir: string, host: HostKey, fill: Record<string, number> = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const google = await new FakeGoogle().start(), twilio = await startFakeTwilio(), pages = await new FakeCloudflare().start(), hosting = await new FakeHosting().start(), supabase = await new FakeSupabase().start(), project = await supabase.addProject('Example Studio'), vercel = await new FakeVercel(path.join(dir, 'vercel')).start()
  twilio.registered = true
  const line = twilio.addNumber('+14155550199'), account = pages.addAccount('Example Studio'), cloudToken = pages.addToken([account])
  // One account and one token for both, the page and the CRM.
  Object.assign(hosting, { account: { id: account.id, name: account.name }, token: cloudToken, plan: 'free' })
  const claude = http.createServer((req, res) => void (async () => {
    if (req.method === 'GET') { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); return void res.end('{"data":[]}') }
    const asked = await json(req) as Any, [heard] = [asked.messages.at(-1).content].flat(), looks = asked.tools?.some((t: Any) => t.name === 'open_account_page') && (heard.type === 'tool_result' ? 'done' : 'now')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const say = (e: { type: string } & Record<string, unknown>) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    say({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
    if (looks === 'now') {
      say({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'open_account_page', input: {} } })
      say({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ account: 'LinkedIn', url: 'https://www.linkedin.com/in/ava' }) } })
      say({ type: 'content_block_stop', index: 0 }); say({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }); say({ type: 'message_stop' })
      return void res.end()
    }
    say({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    if (looks) say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `It says: ${heard.content}` } })
    else for (const word of ['One ', 'word ', 'after ', 'the ', 'other.']) { say({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } }); await sleep(400) }
    say({ type: 'content_block_stop', index: 0 }); say({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }); say({ type: 'message_stop' })
    res.end()
  })())
  await new Promise<void>(done => claude.listen(0, '127.0.0.1', done))

  // ---- The internet ----

  let object: Running | null = null, script: Script | null = null
  const unknown: string[] = []
  const forward = async (request: Request, to: string, more: Record<string, string> = {}): Promise<Response> => {
    const headers = new Headers([...request.headers].filter(([k]) => !HOP.test(k) && k !== 'x-internet'))
    for (const [k, v] of Object.entries(more)) headers.set(k, v)
    const res = await real(to, { method: request.method, headers, body: request.body, duplex: 'half', redirect: 'manual', signal: request.signal } as RequestInit)
    return new Response(res.body, { status: res.status, headers: [...res.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding|connection)$/.test(k)) })
  }
  const sub = () => account.subdomain
  /** What is there without the CRM being asked, the way Cloudflare does it. */
  const screen = (pathname: string) => { const f = script?.screens[pathname], had = f && hosting.files.get(f.hash); return had && new Response(new Uint8Array(had.body), { headers: { 'content-type': had.type } }) }
  /** `from`: the Worker that asks, when it is one. */
  async function internet(request: Request, from?: Script): Promise<Response> {
    const url = new URL(request.url), { host, pathname, search } = url, at = `${host}${pathname}`
    for (const [re, to] of GOOGLE) if (re.test(at)) return forward(request, google.url + at.replace(re, to) + search)
    if (host.endsWith('.twilio.com')) return forward(request, `${twilio.url}/${host.split('.')[0]}${pathname}${search}`)
    if (host === 'api.anthropic.com') return forward(request, `http://127.0.0.1:${(claude.address() as AddressInfo).port}${pathname}`)
    if (host === 'api.supabase.com') return forward(request, supabase.url + pathname + search)
    if (host.endsWith('.supabase.co')) return forward(request, `${supabase.url}/project/${host.split('.')[0]}${pathname}${search}`)
    if (host === 'api.vercel.com') return forward(request, vercel.api + pathname + search)
    if (host === 'api.cloudflare.com') {
      hosting.subdomain = sub()
      const [, , what, name] = /\/accounts\/([^/]+)\/workers\/([^/]+)\/?([^/]*)/.exec(pathname) ?? []
      const ours = pathname.endsWith('/zones') || ['domains', 'assets'].includes(what) || (what === 'scripts' && !pathname.endsWith('/deployments')) || (what === 'workers' && [...hosting.scripts.values()].some(s => [s.name, s.id].includes(name)))
      return forward(request, `${ours ? hosting.url : pages.url}/api${pathname}${search}`)
    }
    if (host.endsWith('.vercel.app') || (host !== 'example.com' && vercel.mine()?.domains.some(d => d.name === host) && vercel.dns.has(host))) return vercel.mine()?.domains.some(d => d.name === host) ? forward(request, vercel.site + pathname + search, { 'x-internet': host }) : new Response('DEPLOYMENT_NOT_FOUND', { status: 404 })
    const [name] = host.split('.'), its = host.endsWith(`.${sub()}.workers.dev`), taken = hosting.domains.find(d => d.hostname === host)
    // developers.cloudflare.com/workers/observability/errors: a Worker does not get to another one of the same address, unless it asks the way everybody does.
    if (its && from && !from.metadata.compatibility_flags.includes('global_fetch_strictly_public')) return new Response('error code: 1042', { status: 404 })
    if ((its && hosting.scripts.has(name)) || taken) {
      const still = screen(pathname)
      if (still) return still
      if (!object) return new Response('error code: 1101', { status: 500 })
      const headers = Object.fromEntries([...request.headers].filter(([k]) => !HOP.test(k) && k !== 'x-internet')), base = new URL(object.base)
      // fetch would say another host than the one that was asked for.
      return new Promise<Response>((done, fail) => {
        const ask = http.request({ hostname: base.hostname, port: base.port, path: pathname + search, method: request.method, signal: request.signal, headers: { ...headers, host, 'cf-connecting-ip': '203.0.113.9', 'mf-original-url': request.url } }, res => {
          const back = new Headers()
          for (let i = 0; i < res.rawHeaders.length; i += 2) if (!/^(transfer-encoding|connection|content-length)$/i.test(res.rawHeaders[i])) back.append(res.rawHeaders[i], res.rawHeaders[i + 1])
          done(new Response([204, 304].includes(res.statusCode!) ? null : Readable.toWeb(res) as ReadableStream, { status: res.statusCode, headers: back }))
        }).on('error', fail)
        if (request.body) Readable.fromWeb(request.body as Any).on('error', fail).pipe(ask); else ask.end()
      })
    }
    if (its) return pages.visit(request.url, { method: request.method, body: request.body ? await request.text() : undefined, headers: Object.fromEntries([...request.headers].filter(([k]) => !HOP.test(k))) })
    unknown.push(`${request.method} ${request.url}`)
    return new Response('There is nobody by that name', { status: 530 })
  }
  // What was sent up runs, in the place where the one before it was.
  hosting.run = async s => {
    script = s
    await object?.stop()
    const bindings = Object.fromEntries(s.metadata.bindings.filter((b: { text?: string }) => b.text !== undefined).map((b: { name: string; text: string }) => [b.name, b.text]))
    object = await startObject({ port: await freePort(), data: path.join(dir, 'object'), outside: request => internet(request, s), bindings, built: { compatible: s.metadata.compatibility_date, flags: s.metadata.compatibility_flags, modules: [...s.modules].map(([name, code]) => ({ name, code })) } })
  }
  const line1 = http.createServer((req, res) => void (async () => {
    const gone = new AbortController(), has = !['GET', 'HEAD'].includes(req.method!)
    res.on('close', () => gone.abort())
    try {
      const answer = await internet(new Request(`https://${req.headers['x-internet']}${req.url}`, { method: req.method, headers: Object.entries(req.headers).filter(([k]) => !HOP.test(k)).map(([k, v]) => [k, String(v)] as [string, string]), body: has ? Readable.toWeb(req) as ReadableStream : undefined, duplex: 'half', redirect: 'manual', signal: gone.signal } as RequestInit))
      res.writeHead(answer.status, { ...Object.fromEntries([...answer.headers].filter(([k]) => k !== 'set-cookie')), ...(answer.headers.getSetCookie().length && { 'set-cookie': answer.headers.getSetCookie() }) })
      if (answer.body) Readable.fromWeb(answer.body as Any).on('error', () => res.destroy()).pipe(res); else res.end()
    } catch (err) { if (gone.signal.aborted) return; console.error('[internet]', req.method, req.headers['x-internet'], req.url, err); res.destroy() }
  })())
  await new Promise<void>(done => line1.listen(0, '127.0.0.1', done))
  const INTERNET = `http://127.0.0.1:${(line1.address() as AddressInfo).port}`
  // The door of Vercel runs in here.
  globalThis.fetch = (to, init) => { const url = new URL(to instanceof Request ? to.url : String(to)); return ['localhost', '127.0.0.1'].includes(url.hostname) ? real(to, init) : internet(new Request(to, { ...init, ...(init?.body ? { duplex: 'half' } : {}) } as RequestInit)) }
  vercel.unpack = true
  vercel.more = { INTERNET, CRM_UNDO_MS: '0', NODE_OPTIONS: `--import ${pathToFileURL(path.join(ROOT, 'tests/whole-net.ts'))}` }

  // ---- The computer ----

  const data = path.join(dir, 'data'), port = await freePort(), log = path.join(dir, 'home.log'), { PATH, HOME, TMPDIR } = process.env, base = { PATH, HOME, TMPDIR, CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_UNDO_MS: '0', TZ: 'America/Los_Angeles' } as unknown as NodeJS.ProcessEnv
  execFileSync(process.execPath, ['tests/host-fill.ts', JSON.stringify({ people: 120, big: 3_000_000, ...fill, bare: 1 })], { cwd: ROOT, env: base })
  google.browserPort = port
  let home: ChildProcess | null = null, program = ROOT
  const secrets = new Map<string, string>()
  const need = (r: { status: number; body: Any }) => { if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body }
  /** As the stand-in for Google asks an app that runs in here. */
  const app = { request: (to: string, init: RequestInit = {}) => real(to.replace('//localhost:4747', `//localhost:${port}`), { ...init, headers: { ...init.headers as object, host: `localhost:${port}` }, redirect: 'manual' }) } as Any
  const w = {
    google, twilio, pages, hosting, supabase, project, vercel, unknown, dir, data, port, internet, PASSWORD, cloudToken, secrets, object: () => object,
    async start(from = program) {
      program = from
      const mine = home = spawn(process.execPath, ['--import', './tests/whole-net.ts', 'server/index.ts'], { cwd: program, stdio: ['ignore', fs.openSync(log, 'a'), fs.openSync(log, 'a')], env: { ...base, INTERNET } })
      await w.wait(async () => { if (mine.exitCode !== null) throw new Error('ended'); return (await real(`http://127.0.0.1:${port}/api/health`)).ok }, 'the CRM starts', 40_000)
    },
    async kill(signal: NodeJS.Signals = 'SIGKILL') { const mine = home; home = null; if (!mine || mine.exitCode !== null || mine.signalCode) return; await new Promise<void>(done => { mine.once('exit', () => done()); mine.kill(signal) }) },
    async ask<T = Any>(method: string, to: string, body?: unknown): Promise<T> {
      const res = await real(`http://localhost:${port}/api${to}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return need({ status: res.status, body: await res.json().catch(() => null) }) as T
    },
    log: () => fs.readFileSync(log, 'utf8').slice(-4_000) + (host === 'vercel' ? vercel.logs() : ''),
    async wait(right: () => unknown, what: string, ms = 90_000) {
      let why: unknown
      for (const from = Date.now(); Date.now() - from < ms; await sleep(100)) try { if (await right()) return } catch (err) { why = err }
      throw new Error(`Never: ${what}. ${why instanceof Error ? why.message : ''}\n${w.log()}`)
    },
    view: () => w.ask<HostView>('GET', '/host'),
    async until(phase: HostView['phase'], ms = 240_000) {
      let problem: string | null = null
      await w.wait(async () => { const v = await w.view(); problem = v.busy ? null : v.problem; return problem || (v.phase === phase && !v.busy) }, `the move is at "${phase}"`, ms)
      if (problem) throw new Error(`${problem}\n${w.log()}`)
    },
    /** Everything the owner connects before there is any talk of going online, through the same routes as the screens. */
    async connect() {
      await google.setUp(app)
      const box = await google.signIn(app, { calendar: true }, google)
      if (box.state !== 'connected') throw new Error(JSON.stringify(box))
      await w.ask('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN })
      await w.ask('POST', '/phone/use', { sid: line.sid, takeOver: true })
      await w.ask('POST', '/cloud/connect', { token: cloudToken })
      await w.wait(async () => { const s = await w.ask('GET', '/cloud/status'); return s.connected && !s.starting && !s.problem }, 'the booking page')
      await w.ask('POST', '/ai/connect', { mode: 'key', key: `sk-ant-${'madeupkey'.repeat(6)}` })
      // At Vercel it holds the data, at Cloudflare it is a second copy that somebody may want.
      await w.ask('POST', '/supabase/connect', { token: supabase.addToken(), ref: project.ref })
      await w.wait(async () => (await w.ask('GET', '/supabase/status')).phase === 'live', 'Supabase is in step')
      if (host === 'vercel') await w.ask('POST', '/host/vercel', { token: 'vcp_goodtokengoodtoken1234' })
    },
    /** The owner's way to sign in. */
    async lock() {
      await w.ask('POST', '/me/password', { password: PASSWORD })
      const { secret } = await w.ask('POST', '/me/code', {})
      secrets.set('olive@example.com', secret)
      await w.ask('POST', '/me/code', { code: codeOf(secret, Math.floor(Date.now() / 30_000) - 1) })
    },
    /** A browser somewhere else. Knows its cookies and nothing more. */
    browser(at: string) {
      const jar = new Map<string, string>()
      const go = async (method: string, to: string, body?: unknown, headers: Record<string, string> = {}) => {
        const raw = body instanceof Uint8Array, url = to.startsWith('https://') ? to : at + to
        const res = await internet(new Request(url, { method, redirect: 'manual', headers: { 'x-crm': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...headers }, body: raw ? body as Uint8Array<ArrayBuffer> : body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(100_000) }))
        for (const c of res.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!; jar.set(k, v) }
        if (/event-stream/.test(res.headers.get('content-type') ?? '')) return { status: res.status, body: null as Any, bytes: Buffer.alloc(0), headers: res.headers, stream: res.body as unknown as AsyncIterable<Uint8Array> }
        const bytes = Buffer.from(await res.arrayBuffer()), text = bytes.toString()
        return { status: res.status, body: ((): Any => { try { return JSON.parse(text) } catch { return text } })(), bytes, headers: res.headers, stream: null }
      }
      const must = async (method: string, to: string, body?: unknown) => need(await go(method, `/api${to}`, body))
      return Object.assign(must, {
        go, jar,
        async signIn(email = 'olive@example.com', password = PASSWORD) {
          for (let i = 0; ; i++) {
            const first = await go('POST', '/api/in/password', { email, password })
            if (first.status === 200 && !first.body.code) return
            const then = first.status === 200 ? await go('POST', '/api/in/code', { code: codeOf(secrets.get(email)!, Math.floor(Date.now() / 30_000) + (i % 2)) }) : first
            if (then.status === 200) return
            if (i > 20) throw new Error(`Signing in: ${then.status} ${JSON.stringify(then.body)}`)
            await sleep(4_000)
          }
        },
      })
    },
    /** What the page for customers knows, the way its own script reads it. */
    pageData: (html: string) => JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/s.exec(html)![1]) as Any,
    sent: (body: string) => twilio.messages.filter(m => m.direction !== 'inbound' && m.body === body).length,
    mailed: (subject: string) => google.sent().filter(m => google.header(m.id, 'Subject') === subject).length,
    async end() {
      await w.kill(); await object?.stop(); globalThis.fetch = real
      await vercel.stop(); await supabase.stop(); google.stop(); await twilio.close(); pages.stop(); hosting.stop()
      for (const s of [line1, claude]) { s.closeAllConnections(); s.close() }
    },
  }
  return w
}
export type WholeWorld = Awaited<ReturnType<typeof wholeWorld>>
export const digest = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
export { APP }
