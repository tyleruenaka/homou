import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { freePort } from './host-world.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
type Project = { id: string; name: string; teamId: string; paused: boolean; ssoProtection: unknown; env: Record<string, string>; plain: Record<string, string>; domains: { name: string; redirect: string | null }[] }
type Box = { name: string; session: string; commands: number; env: Record<string, string>; createdAt: number; status: string; url: string; port: number; held: net.Server; child: ChildProcess | null; log: string; dir: string; resources: { vcpus: number; memory: number } }
type Fetch = (request: Request) => Promise<Response>

/**
 * A stand-in for Vercel on this machine: the API with one account, the edge that runs the real door (host/vercel/door), and machines that are real programs, so they can be
 * killed and frozen. It answers the way https://openapi.vercel.sh says. Machines run host/vercel/main.ts from this folder, after the program was looked at the way they do it.
 */
export class FakeVercel {
  teams = [{ id: 'team_pro', slug: 'example-studio', name: 'Example Studio', billing: { plan: 'pro' } }, { id: 'team_free', slug: 'olive', name: 'Olive', billing: { plan: 'hobby' } }]
  tokens = new Set(['vcp_goodtokengoodtoken1234'])
  projects = new Map<string, Project>()
  files = new Map<string, Buffer>()
  deployments: { id: string; project: string; readyState: string; files: Map<string, Buffer>; env: Record<string, string>; at: number }[] = []
  boxes = new Map<string, Box>()
  /** Every machine there ever was. */
  history: string[] = []
  sizes: Record<string, number> = {}
  most = 4
  calls: string[] = []
  /** Goes wrong as often as this. `forget`: does it and loses the answer. */
  wrong: Record<string, number> = {}
  /** What Vercel says no to, with its number and words, such as when a plan is used up. */
  refuse: Record<string, [status: number, code: string, message: string]> = {}
  buildMs = 100
  bootMs = 0
  late: (() => Promise<unknown>) | null = null
  /** Domains whose DNS leads here, that somebody at Vercel has already, and that another project of this account has. */
  dns = new Set<string>(); claimed = new Set<string>(); taken = new Set<string>()
  /** Where the machines find the program. */
  program = ROOT
  /** What the machines get besides. */
  more: Record<string, string> = {}
  /** The machines run what was sent up, and not a folder of this computer. */
  unpack = false
  api = ''
  site = ''
  dir: string
  private live: { id: string; project: string; instances: { middleware: Fetch; config: { matcher: string[] }; door: Fetch }[]; files: Map<string, Buffer> } | null = null
  private turn = 0
  private servers = [http.createServer((q, r) => void this.answer(q, r)), http.createServer((q, r) => void this.edge(q, r))]
  constructor(dir: string) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }) }
  async start() {
    for (const s of this.servers) await new Promise<void>(r => s.listen(0, '127.0.0.1', r))
    const [api, site] = this.servers.map(s => (s.address() as AddressInfo).port)
    this.api = `http://127.0.0.1:${api}`
    this.site = `http://localhost:${site}`
    return this
  }
  async stop() { for (const b of this.boxes.values()) await this.end(b); for (const s of this.servers) { s.closeAllConnections(); s.close() } }
  /** What runs once a minute. */
  cron = async () => { const p = this.mine()!, res = await fetch(`${this.site}/api/homou-door`, { headers: { authorization: `Bearer ${p.env.CRON_SECRET}` } }); return await res.json() as Record<string, unknown> }
  /** The project that is live. */
  mine = () => this.projects.get(this.live?.project ?? '')
  box = (name: string) => this.boxes.get(name)!
  logs = () => [...fs.readdirSync(this.dir)].filter(n => n.endsWith('.log')).map(n => `== ${n}\n${fs.readFileSync(path.join(this.dir, n), 'utf8').slice(-4000)}`).join('\n')
  /** The whole machine at once: the program that looks after the other one, and that one. */
  signal(name: string, signal: NodeJS.Signals) { const b = this.box(name); try { process.kill(-b.child!.pid!, signal) } catch { /* gone */ } }
  private async end(b: Box) { b.status = 'stopped'; b.held.close(); const c = b.child; if (c && c.exitCode === null && !c.signalCode) { const gone = new Promise(r => c.once('exit', r)); this.signal(b.name, 'SIGKILL'); await gone } fs.rmSync(b.dir, { recursive: true, force: true }) }

  // ---- api.vercel.com ----
  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    try { for await (const c of req) chunks.push(c as Buffer) } catch { return }
    const raw = Buffer.concat(chunks), url = new URL(req.url!, this.api), route = url.pathname, method = req.method!, team = url.searchParams.get('teamId')
    this.calls.push(`${method} ${route}`)
    const say = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }, no = (status: number, code: string, message: string) => say(status, { error: { code, message } })
    const key = `${method} ${route.replace(/(prj|dpl|sbs)_\w+|homou-\d+/g, '*')}`, forget = this.wrong[`forget ${key}`] > 0 && !!this.wrong[`forget ${key}`]--
    if (this.wrong[key] > 0 && this.wrong[key]--) return no(500, 'internal_server_error', 'Something went wrong')
    if (this.refuse[key]) return no(...this.refuse[key])
    const token = req.headers.authorization?.replace('Bearer ', '') ?? '', pass = [...this.projects.values()].find(p => token === this.passFor(p))
    if (!this.tokens.has(token) && !pass) return no(403, 'forbidden', 'Not authorized')
    const body = req.headers['content-type'] === 'application/json' && raw.length ? JSON.parse(raw.toString()) : null
    const done = (value: unknown, status = 200) => (forget ? void req.socket.destroy() : say(status, value))
    if (route === '/v2/teams') return done({ teams: this.teams, pagination: {} })
    if (!team || !this.teams.some(t => t.id === team)) return no(403, 'forbidden', 'You do not have access to this team')
    if (route === '/v2/files') { const sha = createHash('sha1').update(raw).digest('hex'); if (sha !== req.headers['x-vercel-digest']) return no(400, 'bad_request', 'The digest is wrong'); this.files.set(sha, raw); return done({ urls: [] }) }
    if (route === '/v11/projects' && method === 'POST') {
      if ([...this.projects.values()].some(p => p.name === body.name && p.teamId === team)) return no(409, 'conflict', 'A project with this name already exists')
      if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(body.name)) return no(400, 'bad_request', 'Bad name')
      const id = `prj_${createHash('sha1').update(body.name).digest('hex').slice(0, 20)}`, vars = Object.fromEntries((body.environmentVariables ?? []).map((e: any) => [e.key, e.value]))
      this.projects.set(id, { id, name: body.name, teamId: team, paused: false, ssoProtection: { deploymentType: 'all_except_custom_domains' }, env: { ...vars }, plain: { ...vars }, domains: [{ name: `${body.name}.vercel.app`, redirect: null }] })
      return done(this.shown(this.projects.get(id)!))
    }
    const [, idOrName, rest = ''] = /^\/v\d+\/projects\/([^/]+)(\/.*)?$/.exec(route) ?? []
    if (idOrName) {
      const p = this.projects.get(idOrName) ?? [...this.projects.values()].find(x => x.name === idOrName)
      if (!p || p.teamId !== team) return no(404, 'not_found', 'Project not found')
      if (rest === '/domains' && method === 'GET') return done({ domains: p.domains, pagination: {} })
      const [, domain, verify] = /^\/domains\/([^/]+)(\/verify)?$/.exec(rest) ?? [], named = (name: string) => { const apexName = name.split('.').slice(-2).join('.'), open = this.claimed.has(name); return { name, apexName, projectId: p.id, verified: !open, ...(open && { verification: [{ type: 'TXT', domain: `_vercel.${apexName}`, value: `vc-domain-verify=${name},abc`, reason: 'pending_domain_verification' }] }) } }
      if (rest === '/domains' && method === 'POST') {
        if (this.taken.has(body.name)) return no(409, 'domain_already_in_use', `Cannot add ${body.name} since it's already in use by one of your projects`)
        p.domains.push({ name: body.name, redirect: null })
        return done(named(body.name))
      }
      if (domain && !p.domains.some(d => d.name === domain)) return no(404, 'not_found', 'The domain is not assigned to this project')
      if (domain && method === 'DELETE') { p.domains = p.domains.filter(d => d.name !== domain); return done({}) }
      if (domain && verify && this.claimed.has(domain)) return no(400, 'missing_txt_record', 'Domain is missing the TXT record')
      if (domain) return done(named(domain))
      if (rest === '/env' && method === 'POST') { for (const e of body) p.env[e.key] = e.value; return done({ created: body, failed: [] }, 201) }
      if (rest === '/pause') { p.paused = true; return done({}) }
      if (rest) return no(404, 'not_found', 'Not found')
      if (method === 'GET') return done(this.shown(p))
      if (method === 'PATCH') { Object.assign(p, body); return done(this.shown(p)) }
      if (method === 'DELETE') { this.projects.delete(p.id); this.live = null; res.writeHead(204); return void res.end() }
    }
    const [, asked] = /^\/v6\/domains\/([^/]+)\/config$/.exec(route) ?? []
    if (asked) return done({ configuredBy: null, misconfigured: !this.dns.has(asked), acceptedChallenges: [], recommendedIPv4: [{ rank: 2, value: ['76.76.21.21'] }, { rank: 1, value: ['216.198.79.1'] }], recommendedCNAME: [{ rank: 1, value: 'x1.vercel-dns-017.com.' }] })
    if (route === '/v13/deployments' && method === 'POST') {
      const p = this.projects.get(body.project), files = new Map<string, Buffer>()
      if (!p) return no(404, 'not_found', 'Project not found')
      for (const f of body.files) { const data = f.sha ? this.files.get(f.sha) : Buffer.from(f.data, f.encoding ?? 'utf-8'); if (!data) return no(400, 'missing_files', 'Missing files'); files.set(f.file, data) }
      const d = { id: `dpl_${this.deployments.length + 1}`, project: p.id, readyState: 'BUILDING', files, env: { ...p.env }, at: Date.now() }
      this.deployments.push(d)
      setTimeout(() => void this.goLive(d), this.buildMs)
      return done(d.id && { id: d.id, readyState: d.readyState })
    }
    const [, deployment] = /^\/v13\/deployments\/(\w+)$/.exec(route) ?? []
    if (deployment) { const d = this.deployments.find(x => x.id === deployment); return d ? done({ id: d.id, readyState: d.readyState }) : no(404, 'not_found', 'Deployment not found') }
    return this.machines(method, route, url, body, pass ?? this.mine(), done, no)
  }
  private shown = (p: Project) => ({ id: p.id, name: p.name, paused: p.paused, env: Object.keys(p.env).map(k => ({ key: k, ...(p.plain[k] && { value: p.plain[k] }), type: p.plain[k] ? 'plain' : 'encrypted' })) })
  private passFor = (p: Project) => `x.${Buffer.from(JSON.stringify({ owner_id: p.teamId, project_id: p.id })).toString('base64url')}.y`

  private async machines(method: string, route: string, url: URL, body: any, p: Project | undefined, done: (v: unknown, s?: number) => void, no: (s: number, c: string, m: string) => void) {
    const shown = (b: Box) => ({ name: b.name, status: b.status, createdAt: b.createdAt, currentSessionId: b.session, ...b.resources }), running = (b: Box) => ({ id: b.session, status: b.status, ...b.resources })
    if (route === '/v2/sandboxes' && method === 'GET') { const all = [...this.boxes.values()].filter(b => b.name.startsWith(url.searchParams.get('namePrefix') ?? '')); return done({ sandboxes: all.map(shown), pagination: {} }) }
    if (route === '/v4/sandboxes' && method === 'POST') {
      if (p?.paused) return no(402, 'project_paused', 'The project is paused, so new sandbox sessions cannot start in it')
      if (this.boxes.has(body.name)) return no(409, 'conflict', 'A sandbox with this name already exists')
      const { vcpus, memory } = body.resources
      if (body.timeout > 86_400_000 || memory !== vcpus * 2048 || ![1, 2].includes(vcpus) || !/^vcr\.vercel\.com\/vercel\/sandbox\/node:\d+$/.test(body.image)) return no(400, 'bad_request', 'Bad request')
      if (memory > this.most * 1024) return no(403, 'forbidden', 'Your plan does not allow this many vCPUs')
      const port = await freePort(), b: Box = { name: body.name, session: `sbs_${body.name.replace('-', '')}x${this.history.length}`, commands: 0, env: body.env, createdAt: Date.now(), status: 'running', url: `http://127.0.0.1:${port}`, port, held: net.createServer(s => s.destroy()).listen(port, '127.0.0.1'), child: null, log: path.join(this.dir, `${body.name}.log`), dir: path.join(this.dir, body.name), resources: { vcpus, memory } }
      this.boxes.set(b.name, b)
      this.history.push(b.name)
      this.sizes[b.name] = memory / 1024
      return done({ sandbox: shown(b), session: running(b), routes: [{ port: 3000, subdomain: 'x', url: b.url }] })
    }
    const [, session] = /^\/v2\/sandboxes\/sessions\/(\w+)\/cmd$/.exec(route) ?? []
    if (session) { const b = [...this.boxes.values()].find(x => x.session === session); if (!b) return no(404, 'not_found', 'Not found'); if (method === 'GET') return done({ commands: Array.from({ length: b.commands }, (_, i) => ({ id: `cmd_${i}` })) }); if (b.commands++) return done({ command: { id: 'cmd_2', exitCode: null } }); await this.boot(b, body); return done({ command: { id: 'cmd_1', exitCode: null } }) }
    const [, name] = /^\/v2\/sandboxes\/([\w-]+)$/.exec(route) ?? [], b = this.boxes.get(name)
    if (!b) return no(404, 'not_found', 'Sandbox not found')
    if (method === 'DELETE') { await this.end(b); this.boxes.delete(name); return done({ sandbox: shown(b) }) }
    return done({ sandbox: shown(b), session: running(b), routes: [{ port: 3000, subdomain: 'x', url: b.url }] })
  }
  private async boot(b: Box, cmd: { command: string; args: string[]; env: Record<string, string> }) {
    const [url, sum] = b.env.HOMOU_APP.split('#'), file = Buffer.from(await (await fetch(url)).arrayBuffer())
    if (cmd.command !== 'node' || createHash('sha256').update(file).digest('hex') !== sum) throw new Error('The program is not the right one')
    const { PATH, HOME, TMPDIR } = process.env, out = fs.openSync(b.log, 'a'), cwd = this.unpack ? this.unpacked(file, sum) : this.program
    const go = async () => { await new Promise(r => b.held.close(r)); b.child = spawn(process.execPath, ['host/vercel/main.ts'], { cwd, detached: true, stdio: ['ignore', out, out], env: { PATH, HOME, TMPDIR, TZ: 'UTC', ...b.env, ...cmd.env, ...this.more, CRM_DATA_DIR: b.dir, HOMOU_PORT: String(b.port), HOMOU_LISTEN: '127.0.0.1' } as unknown as NodeJS.ProcessEnv }) }
    if (this.bootMs) setTimeout(() => { if (this.boxes.get(b.name) === b) void go() }, this.bootMs); else await go()
  }

  /** The database in there is for Linux. This computer needs its own. */
  private unpacked(file: Buffer, sum: string) {
    const at = path.join(this.dir, sum.slice(0, 16)), own = `node_modules/better-sqlite3/prebuilds/${process.platform}-${process.arch}.node`
    if (fs.existsSync(at)) return at
    fs.mkdirSync(at)
    execFileSync('tar', ['xzf', '-', '-C', at], { input: file })
    fs.copyFileSync(path.join(ROOT, own), path.join(at, own))
    return at
  }

  // ---- name.vercel.app ----
  private async goLive(d: (typeof this.deployments)[number]) {
    const dir = path.join(this.dir, d.id), before = { ...process.env }
    for (const [name, data] of d.files) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), data) }
    Object.assign(process.env, d.env, { VERCEL_URL: 'x' })
    // Several of each, none of which knows about the others.
    const instances = await Promise.all([1, 2].map(async n => {
      const m = await import(`${pathToFileURL(path.join(dir, 'middleware.js')).href}?${n}`), f = await import(`${pathToFileURL(path.join(dir, 'api/homou-door.js')).href}?${n}`)
      return { middleware: m.default as Fetch, config: m.config, door: f.default.fetch as Fetch }
    }))
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k]
    this.live = { id: d.id, project: d.project, instances, files: d.files }
    d.readyState = 'READY'
  }
  private async edge(req: http.IncomingMessage, res: http.ServerResponse) {
    const end = async (r: Response) => { res.writeHead(r.status, { ...Object.fromEntries([...r.headers].filter(([k]) => !/^(content-encoding|transfer-encoding|content-length|set-cookie)$/.test(k))), ...(r.headers.getSetCookie().length && { 'set-cookie': r.headers.getSetCookie() }) }); if (r.body) Readable.fromWeb(r.body as any).on('error', () => res.destroy()).pipe(res); else res.end() }
    if (!this.live) { res.writeHead(404); return void res.end('DEPLOYMENT_NOT_FOUND') }
    const p = this.mine(), site = req.headers['x-internet'] ? `https://${req.headers['x-internet']}` : this.site, url = new URL(req.url!, site), one = this.live.instances[this.turn++ % this.live.instances.length], leave = new AbortController()
    res.on('close', () => leave.abort())
    if (p?.paused) { res.writeHead(503); return void res.end('DEPLOYMENT_PAUSED') }
    const headers = new Headers(Object.entries(req.headers).flatMap(([k, v]) => (v === undefined || k.startsWith('x-middleware') || k === 'x-internet' ? [] : [[k, Array.isArray(v) ? v.join(', ') : v] as [string, string]])))
    headers.set('x-real-ip', '203.0.113.9')
    headers.set('x-forwarded-for', '203.0.113.9')
    const upload = ['GET', 'HEAD'].includes(req.method!) ? undefined : Readable.toWeb(req) as ReadableStream
    const run = async (to: URL, h: Headers) => {
      // A function takes 4.5 MB at most.
      let size = 0
      const bodyIn = upload?.pipeThrough(new TransformStream({ transform: (c, out) => { size += c.length; if (size > 4_500_000) throw new Error('FUNCTION_PAYLOAD_TOO_LARGE'); out.enqueue(c) } }))
      h.set('x-vercel-oidc-token', this.passFor(p!))
      return one.door(new Request(to, { method: req.method, headers: h, body: bodyIn, duplex: 'half', signal: leave.signal } as RequestInit))
    }
    try {
      const still = this.live.files.get(`public${url.pathname}`)
      if (still) { res.writeHead(200); return void res.end(still) }
      if (url.pathname === '/api/homou-door') { const said = await run(url, headers); if (url.search === '?do=state') await this.late?.(); return await end(said) }
      const said = await one.middleware(new Request(url, { method: req.method, headers })), to = said.headers.get('x-middleware-rewrite')
      if (!to) return await end(said)
      const inner = new Headers()
      for (const name of said.headers.get('x-middleware-override-headers')!.split(',')) inner.set(name, said.headers.get(`x-middleware-request-${name}`)!)
      if (to.startsWith(site)) return await end(await run(new URL(to), inner))
      for (const h of ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding']) inner.delete(h)
      return await end(await fetch(to, { method: req.method, headers: inner, body: upload, duplex: 'half', redirect: 'manual', signal: leave.signal } as RequestInit))
    } catch (err) { if (!res.headersSent) { res.writeHead(502); res.end('ROUTER_EXTERNAL_TARGET_ERROR') } else res.destroy(); if (!leave.signal.aborted && !/fetch failed/.test(String(err))) console.error('[fake vercel]', err) }
  }
}
