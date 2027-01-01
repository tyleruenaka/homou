import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import Sqlite from 'better-sqlite3'
import type { Database, Env, Statement } from '../cloud/store.ts'

/** Cloudflare's database, on top of SQLite. As strict as the real one about what may be bound. */
export function fakeD1(sqlite: Sqlite.Database = new Sqlite(':memory:'), stats: { written: number; full: boolean; more?: number } = { written: 0, full: false }): Database & { sqlite: Sqlite.Database; stats: typeof stats } {
  const count = sqlite.prepare('select total_changes()').pluck(), size = sqlite.prepare('select ((select * from pragma_page_count) - (select * from pragma_freelist_count)) * (select * from pragma_page_size)').pluck()
  const prepare = (sql: string, values: unknown[] = []): Statement & { go(): { results: unknown[]; meta: { changes: number; size_after: number } } } => {
    const go = () => {
      if (stats.full) throw new Error('D1_ERROR: Your account has exceeded D1\'s free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue. See https://developers.cloudflare.com/d1/platform/limits/ for more details.')
      const stmt = sqlite.prepare(sql), args = /\?\d/.test(sql) ? [Object.fromEntries(values.map((v, i) => [i + 1, v]))] : values
      const before = count.get() as number, results = stmt.reader ? stmt.all(...args) : (stmt.run(...args), []), changes = (count.get() as number) - before
      stats.written += changes
      return { results, meta: { changes, size_after: (size.get() as number) + (stats.more ?? 0) } }
    }
    return {
      go,
      bind: (...next) => {
        if (next.length > 100) throw new Error('D1_ERROR: too many SQL variables')
        for (const v of next) if (v === undefined || (typeof v === 'object' && v !== null) || typeof v === 'boolean') throw new Error(`D1_TYPE_ERROR: Type '${typeof v}' not supported`)
        return prepare(sql, next)
      },
      run: async () => go(), all: async () => go() as never, first: async () => (go().results[0] ?? null) as never,
    }
  }
  return { sqlite, stats, prepare: sql => prepare(sql), batch: async list => sqlite.transaction(() => list.map(s => (s as ReturnType<typeof prepare>).go()))() }
}

type Answer = (request: Request) => Promise<Response>
type Worker = { id: string; name: string; tags: string[]; subdomain: { enabled: boolean; previews_enabled?: boolean }; observability?: unknown; versions: Map<string, any>; live?: { answer: Answer; version: any } }
type Dns = { id: string; type: string; name: string; content?: string; priority?: number; proxied?: boolean; meta?: { origin_worker_id: string; read_only: true } }
type Zone = { id: string; name: string; status: 'pending' | 'active' | 'moved'; name_servers: string[]; account: string; records: Dns[]; found: Dns[] | null; settings: Record<string, string> }
type Flow = { state: string; polls: number }
type Manifest = Record<string, { hash: string; size: number }>
type Account = {
  id: string; name: string; subdomain: string | null; verified: boolean; workers: Map<string, Worker>; databases: Map<string, { uuid: string; name: string; d1: ReturnType<typeof fakeD1> }>
  files: Map<string, { body: Buffer; type: string }>; domains: { id: string; hostname: string; service: string; zone_id: string }[]
  card: boolean; agreed: boolean; bought: Map<string, { expires_at: string; auto_renew: boolean; body: any }>; flows: Map<string, Flow>; charged: { name: string; cents: number }[]
}
type Rights = { workers: boolean; d1: boolean; zones: boolean; dns: boolean; settings: boolean; registrar: boolean }
type Visit = { method?: string; ua?: string; net?: string; ip?: string; headers?: Record<string, string>; body?: string }
class Refuse extends Error { status: number; code: number; constructor(status: number, code: number, message: string) { super(message); this.status = status; this.code = code } }

/** What a new version may say, from Cloudflare's own description of its API. */
const VERSION = ['main_module', 'modules', 'bindings', 'compatibility_date', 'compatibility_flags', 'annotations', 'limits', 'placement', 'usage_model', 'assets']
const HANDLING = { html_handling: ['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none'], not_found_handling: ['none', '404-page', 'single-page-application'] }
const fits = (pattern: string, value: string) => new RegExp(`^${pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(value)
const page = (at: string) => new Response(null, { status: 307, headers: { location: at } })
function assetAt(files: Manifest, path: string): string | Response | null {
  const has = (p: string) => Object.hasOwn(files, p)
  if (has(path)) return path.endsWith('/index.html') ? page(path.slice(0, -10)) : path.endsWith('.html') ? page(path.slice(0, -5)) : path
  if (path.endsWith('/')) return has(`${path}index.html`) ? `${path}index.html` : has(`${path.slice(0, -1)}.html`) ? page(path.slice(0, -1)) : null
  return has(`${path}.html`) ? `${path}.html` : has(`${path}/index.html`) ? page(`${path}/`) : null
}
function headersFor(rules: string, url: URL, headers: Headers) {
  let on = false
  for (const line of rules.split('\n').filter(l => l.trim())) {
    if (!/^\s/.test(line)) { on = line.startsWith('https://') ? fits(line, `https://${url.host}${url.pathname}`) : fits(line, url.pathname); continue }
    const [name, ...value] = line.trim().split(':')
    if (!value.length) throw new Error(`Expected a colon-separated header pair: ${line}`)
    if (on) headers.set(name, value.join(':').trim())
  }
}
/** A stand-in for the parts of Cloudflare the CRM uses. It runs the real page code the CRM uploads. */
export class FakeCloudflare {
  accounts = new Map<string, Account>()
  /** What each token may do. */
  tokens = new Map<string, { accounts: string[] } & Rights>()
  zones = new Map<string, Zone>()
  elsewhere = new Map<string, Omit<Dns, 'id'>[]>()
  prices: Record<string, { first: string; renew: string; tier?: string; taken?: boolean }> = {}
  buying: { polls: number; ends: 'succeeded' | 'failed' | 'action_required' | 'blocked'; answers: 'late' | 'cut' | 'now' } = { polls: 0, ends: 'succeeded', answers: 'now' }
  notReady = new Set<string>()
  private sessions = new Map<string, { account: string; manifest: Manifest; open: Set<string> }>()
  taken = new Set<string>()
  calls: { method: string; path: string; body: any }[] = []
  stats = { written: 0, full: false }
  /** Requests to the page itself fail like this. 'drop' cuts the line, 'forget' does the work and then cuts it. */
  trouble: ((path: string) => number | 'drop' | 'forget' | null) | null = null
  apiTrouble: ((key: string) => number | 'drop' | null) | null = null
  /** The clock at Cloudflare compared to this one. */
  private jobs: Promise<unknown>[] = []
  private dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-cloudflare-'))
  private answering = new Set<Promise<void>>()
  private server = http.createServer((req, res) => { const job: Promise<void> = this.answer(req, res).finally(() => this.answering.delete(job)); this.answering.add(job) })
  url = ''

  async start(port = 0) {
    fs.writeFileSync(path.join(this.dir, 'package.json'), '{"type":"module"}')
    await new Promise<void>(r => this.server.listen(port, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }
  async stop() { this.server.closeAllConnections(); this.server.close(); await Promise.allSettled(this.answering); fs.rmSync(this.dir, { recursive: true, force: true }) }

  addAccount(name = 'Test account', opts: Partial<Pick<Account, 'subdomain' | 'verified'>> = {}) {
    const account: Account = { id: randomUUID().replaceAll('-', ''), name, subdomain: null, verified: true, workers: new Map(), databases: new Map(), files: new Map(), domains: [], card: true, agreed: true, bought: new Map(), flows: new Map(), charged: [], ...opts }
    this.accounts.set(account.id, account)
    return account
  }
  addToken(accounts: Account[], rights: Partial<Rights> = {}) {
    const token = `cfut_${`${randomUUID()}${randomUUID()}`.replaceAll('-', '').slice(0, 48)}`
    this.tokens.set(token, { accounts: accounts.map(a => a.id), workers: true, d1: true, zones: true, dns: true, settings: true, registrar: true, ...rights })
    return token
  }
  addZone(account: Account, name: string, status: Zone['status'] = 'active', records: Omit<Dns, 'id'>[] = []) {
    const zone: Zone = { id: randomUUID().replaceAll('-', ''), name, status, name_servers: ['ada.ns.example.net', 'bob.ns.example.net'], account: account.id, records: records.map(r => ({ id: randomUUID().replaceAll('-', ''), ...r })), found: null, settings: {} }
    this.zones.set(zone.id, zone)
    return zone
  }
  zone(name: string) { return [...this.zones.values()].find(z => z.name === name) }
  count(match: RegExp) { return this.calls.filter(c => match.test(`${c.method} ${c.path}`)).length }

  private worker(host: string) {
    if (!host.endsWith('.workers.dev')) {
      for (const a of this.accounts.values()) { const d = a.domains.find(d => d.hostname === host && this.zones.get(d.zone_id)?.status === 'active'); if (d && !this.notReady.has(host)) return [...a.workers.values()].find(w => w.name === d.service) }
      return undefined
    }
    const [name, sub] = host.split('.')
    const account = [...this.accounts.values()].find(a => a.subdomain === sub), worker = account && [...account.workers.values()].find(w => w.name === name)
    return worker?.subdomain.enabled ? worker : undefined
  }
  /** Someone out there opens an address of the page. */
  async visit(url: string, v: Visit = {}): Promise<Response> {
    const { protocol, host, pathname, search } = new URL(url), worker = this.worker(host)
    if (!worker?.live) return new Response('There is nothing here yet', { status: 404 })
    const request = new Request(`${protocol}//${host}${pathname}${search}`, { method: v.method ?? 'GET', body: v.body, headers: { 'user-agent': v.ua ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15', 'cf-connecting-ip': v.ip ?? '203.0.113.7', ...v.headers } })
    Object.assign(request, { cf: { asOrganization: v.net ?? 'Comcast Cable', country: 'US', region: 'Texas', city: 'Austin' } })
    const res = await worker.live.answer(request)
    await this.settled()
    return res
  }
  async settled() { await Promise.all(this.jobs.splice(0)) }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString(), url = new URL(req.url!, this.url), method = req.method!
    if (url.pathname.startsWith('/page/') || url.pathname.startsWith('/host/')) {
      const [, kind, host, ...rest] = url.pathname.split('/'), trouble = this.trouble?.(`/${rest.join('/')}`)
      if (trouble === 'drop') return void req.socket.destroy()
      if (typeof trouble === 'number') return void res.writeHead(trouble).end('error')
      if (kind === 'host' && !this.worker(host)) return void req.socket.destroy()
      const answer = await this.visit(`https://${host}${kind === 'page' ? '.workers.dev' : ''}/${rest.join('/')}${url.search}`, { method, body: text || undefined, ua: String(req.headers['user-agent'] ?? ''), headers: Object.fromEntries(['authorization', 'content-type'].flatMap(h => (req.headers[h] ? [[h, String(req.headers[h])]] : []))) })
      if (trouble === 'forget') return void req.socket.destroy()
      return void res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()))
    }
    const at = url.pathname.replace('/api/client/v4', ''), type = String(req.headers['content-type'] ?? ''), body = type.startsWith('multipart/') ? await new Response(new Uint8Array(Buffer.concat(chunks)), { headers: { 'content-type': type } }).formData() : text ? JSON.parse(text) : undefined
    this.calls.push({ method, path: at, body })
    const trouble = this.apiTrouble?.(`${method} ${at}`)
    if (trouble === 'drop') return void req.socket.destroy()
    let status = 200, out: unknown
    try {
      if (typeof trouble === 'number') throw new Refuse(trouble, 0, 'Internal error')
      out = { success: true, errors: [], messages: [], result: await this.api(String(req.headers.authorization ?? '').replace('Bearer ', ''), method, at, url.searchParams, body) }
      if (this.buying.answers === 'cut' && method === 'POST' && at.endsWith('/registrar/registrations')) return void req.socket.destroy()
    } catch (err) {
      if (!(err instanceof Refuse)) throw err
      status = err.status
      out = { success: false, errors: [{ code: err.code, message: err.message }], messages: [], result: null }
    }
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(out))
  }

  private async api(token: string, method: string, at: string, query: URLSearchParams, body: any): Promise<unknown> {
    if (method === 'POST' && at.endsWith('/workers/assets/upload')) return this.takeFiles(token, query, body as FormData)
    const rights = this.tokens.get(token)
    if (!rights) throw new Refuse(at === '/accounts' ? 401 : 403, 10000, 'Authentication error')
    if (at === '/accounts') return rights.accounts.map(id => ({ id, name: this.accounts.get(id)!.name }))
    if (at.startsWith('/zones')) return this.zonesApi(rights, method, at, query, body)
    const [, , accountId, area, ...rest] = at.split('/'), account = this.accounts.get(accountId)
    if (!account || !rights.accounts.includes(accountId) || !(area === 'd1' ? rights.d1 : area === 'registrar' ? rights.registrar : rights.workers)) throw new Refuse(403, 10000, 'Authentication error')
    if (area === 'registrar') return this.registrarApi(account, method, rest, query, body)
    const key = `${method} ${area}/${rest.map((part, i) => (/^[0-9a-f-]{32,36}$/.test(part) || (rest[0] === 'workers' && i === 1) || (rest[0] === 'scripts' && i === 1) ? ':id' : part)).join('/')}`
    const findWorker = () => account.workers.get(rest[1]) ?? [...account.workers.values()].find(w => w.name === rest[1]) ?? (() => { throw new Refuse(404, 10007, 'This Worker does not exist on your account.') })()
    const shown = ({ versions: _v, live: _l, ...w }: Worker) => w
    switch (key) {
      case 'GET d1/database': return [...account.databases.values()].filter(d => d.name.includes(query.get('name') ?? '')).map(({ uuid, name }) => ({ uuid, name }))
      case 'POST d1/database': {
        if ([...account.databases.values()].some(d => d.name === body.name)) throw new Refuse(400, 7502, `Database with name '${body.name}' already exists`)
        const made = { uuid: randomUUID(), name: body.name as string, d1: fakeD1(undefined, this.stats) }
        account.databases.set(made.uuid, made)
        return { uuid: made.uuid, name: made.name }
      }
      case 'POST d1/database/:id/query': { const d = account.databases.get(rest[1]); if (!d) throw new Refuse(404, 7404, 'The database could not be found'); d.d1.sqlite.exec(body.sql); return [{ success: true, results: [] }] }
      case 'DELETE d1/database/:id': if (!account.databases.delete(rest[1])) throw new Refuse(404, 7404, 'The database could not be found'); return null
      case 'GET workers/subdomain': if (!account.subdomain) throw new Refuse(404, 10007, 'You do not have a workers.dev subdomain.'); return { subdomain: account.subdomain }
      case 'PUT workers/subdomain': {
        if (!account.verified) throw new Refuse(403, 10034, 'You need a verified email address to use Workers. Please verify your email address and try again.')
        if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(body.subdomain)) throw new Refuse(400, 10016, 'Invalid subdomain')
        if (this.taken.has(body.subdomain)) throw new Refuse(409, 10032, 'Subdomain is unavailable, please try another subdomain')
        this.taken.add(body.subdomain)
        return { subdomain: account.subdomain = body.subdomain }
      }
      case 'GET workers/workers/:id': return shown(findWorker())
      case 'POST workers/workers': {
        if ([...account.workers.values()].some(w => w.name === body.name)) throw new Refuse(409, 10040, 'A Worker with this name already exists')
        const made: Worker = { id: randomUUID().replaceAll('-', ''), tags: [], subdomain: { enabled: false }, ...body, versions: new Map() }
        account.workers.set(made.id, made)
        return shown(made)
      }
      case 'PATCH workers/workers/:id': return shown(Object.assign(findWorker(), body))
      case 'DELETE workers/workers/:id': {
        const worker = findWorker()
        if (account.domains.some(d => d.service === worker.name) || (query.get('force') !== 'true' && [...account.workers.values()].some(w => w.live?.version.bindings?.some((b: any) => b.type === 'service' && b.service === worker.name)))) throw new Refuse(400, 10035, 'This Worker is still in use')
        account.workers.delete(worker.id)
        return null
      }
      case 'POST workers/scripts/:id/assets-upload-session': {
        findWorker()
        for (const [p, f] of Object.entries(body.manifest as Manifest)) if (!p.startsWith('/') || !/^([\da-f]{2}){1,16}$/.test(f.hash)) throw new Refuse(400, 10304, `Invalid asset ${p}`)
        const open = [...new Set(Object.values(body.manifest as Manifest).map(f => f.hash))].filter(h => !account.files.has(h)), jwt = `jwt-${randomUUID()}`, half = Math.ceil(open.length / 2)
        this.sessions.set(jwt, { account: account.id, manifest: body.manifest, open: new Set(open) })
        return { jwt, buckets: [open.slice(0, half), open.slice(half)].filter(b => b.length) }
      }
      case 'GET workers/domains': return account.domains.filter(d => (!query.has('hostname') || d.hostname === query.get('hostname')) && (!query.has('service') || d.service === query.get('service')))
      case 'PUT workers/domains': {
        const had = account.domains.find(d => d.hostname === body.hostname), zone = this.zones.get(body.zone_id), worker = [...account.workers.values()].find(w => w.name === body.service)
        if (body.enabled !== true || body.previews_enabled !== false || zone?.name !== body.zone_name || zone?.account !== account.id) throw new Refuse(400, 10021, 'Invalid domain')
        if (zone!.status !== 'active') throw new Refuse(400, 100115, 'The zone is not active')
        if (!worker) throw new Refuse(404, 10007, 'This Worker does not exist on your account.')
        if (had && had.service !== body.service && !body.override_existing_origin) throw new Refuse(409, 100116, 'Hostname is already in use by another Worker')
        if (!had && zone!.records.some(r => r.name === body.hostname && ['A', 'AAAA', 'CNAME'].includes(r.type))) throw new Refuse(409, 100117, 'Hostname already has externally managed DNS records (A, CNAME, etc).')
        if (had) { had.service = body.service; return had }
        const made = { id: randomUUID().replaceAll('-', ''), hostname: body.hostname as string, service: body.service as string, zone_id: zone!.id }
        account.domains.push(made)
        zone!.records.push({ id: made.id, type: 'AAAA', name: made.hostname, content: '100::', proxied: true, meta: { origin_worker_id: worker.id, read_only: true } })
        return made
      }
      case 'DELETE workers/domains/:id': {
        const gone = account.domains.find(d => d.id === rest[1])
        if (!gone) throw new Refuse(404, 100114, 'Domain not found')
        account.domains = account.domains.filter(d => d !== gone)
        for (const z of this.zones.values()) z.records = z.records.filter(r => r.id !== gone.id)
        return null
      }
      case 'POST workers/workers/:id/versions': {
        const worker = findWorker(), id = randomUUID()
        if (!body.modules.some((m: any) => m.name === body.main_module)) throw new Refuse(400, 10021, 'No such module')
        for (const [what, names] of [[body, VERSION], [body.annotations ?? {}, ['workers/message', 'workers/tag']]] as [object, string[]][]) for (const k of Object.keys(what)) if (!names.includes(k)) throw new Refuse(400, 10021, `Unknown field ${k}`)
        for (const b of body.bindings) if (b.type === 'secret_text' && Buffer.byteLength(b.text) > 5_000) throw new Refuse(400, 10021, 'A variable may have 5 KB at most')
        for (const b of body.bindings) if (b.type === 'd1' && !account.databases.has(b.database_id)) throw new Refuse(400, 10181, 'D1 binding needs a valid database_id')
        for (const b of body.bindings) if (b.type === 'service' && ![...account.workers.values()].some(w => w.name === b.service)) throw new Refuse(400, 10143, `Could not resolve service binding '${b.name}'`)
        for (const b of body.bindings) if (!['d1', 'secret_text', 'plain_text', 'service', 'assets'].includes(b.type) || (b.type === 'assets' && !body.assets)) throw new Refuse(400, 10021, `Bad binding ${b.type}`)
        if (body.assets) {
          const session = this.sessions.get(body.assets.jwt), { run_worker_first: first, ...config } = body.assets.config ?? {}
          if (!session || session.open.size) throw new Refuse(400, 10304, 'The files are not complete')
          for (const [k, v] of Object.entries(config)) if (!(HANDLING as Record<string, string[]>)[k]?.includes(v as string)) throw new Refuse(400, 10021, `Bad config ${k}`)
          if (Array.isArray(first) && (first.length > 100 || !first.some((p: string) => p.startsWith('/')) || first.some((p: string) => !/^!?\//.test(p)))) throw new Refuse(400, 10021, 'Bad rules in run_worker_first')
          body.assets.manifest = session.manifest
        }
        worker.versions.set(id, body)
        return { id, number: worker.versions.size }
      }
      case 'POST workers/scripts/:id/deployments': {
        const worker = findWorker(), { version_id, percentage } = body.versions[0], version = worker.versions.get(version_id)
        if (!version || percentage !== 100 || body.strategy !== 'percentage') throw new Refuse(400, 10220, 'Invalid deployment')
        const dir = path.join(this.dir, version_id)
        fs.mkdirSync(dir)
        for (const m of version.modules) { if (m.name === '_headers' && m.content_type === 'text/plain') continue; if (m.content_type !== 'application/javascript+module') throw new Refuse(400, 10021, 'Bad content type'); fs.writeFileSync(path.join(dir, m.name), Buffer.from(m.content_base64, 'base64')) }
        const code = (await import(/* @vite-ignore */ pathToFileURL(path.join(dir, version.main_module)).href)).default
        const rules = version.modules.find((m: any) => m.name === '_headers'), files = version.assets?.manifest as Manifest | undefined
        const asset = async (request: Request): Promise<Response | null> => {
          const url = new URL(request.url), at = files && assetAt(files, decodeURI(url.pathname))
          if (at instanceof Response) return at
          if (!files || !at) return null
          const { body, type } = account.files.get(files[at].hash)!, headers = new Headers({ 'content-type': type, 'cache-control': 'public, max-age=0, must-revalidate', etag: `"${files[at].hash}"` })
          if (rules) headersFor(Buffer.from(rules.content_base64, 'base64').toString(), url, headers)
          return request.headers.get('if-none-match') === headers.get('etag') ? new Response(null, { status: 304, headers }) : new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { headers })
        }
        const env = Object.fromEntries(version.bindings.map((b: any) => [b.name, b.type === 'd1' ? account.databases.get(b.database_id)!.d1
          : b.type === 'assets' ? { fetch: async (r: Request) => await asset(r) ?? new Response(null, { status: 404 }) }
          : b.type === 'service' ? { fetch: (r: Request) => { const other = [...account.workers.values()].find(w => w.name === b.service); if (!other?.live) throw new Error('The other Worker is gone'); return other.live.answer(r) } } : b.text])) as unknown as Env
        const first: string[] = Array.isArray(version.assets?.config?.run_worker_first) ? version.assets.config.run_worker_first : []
        worker.live = { version, answer: async request => {
          const { pathname } = new URL(request.url), toCode = first.some(p => p[0] !== '!' && fits(p, pathname)) && !first.some(p => p[0] === '!' && fits(p.slice(1), pathname))
          return (!toCode && ['GET', 'HEAD'].includes(request.method) && await asset(request)) || code.fetch(request, env, { waitUntil: (p: Promise<unknown>) => { this.jobs.push(p) } })
        } }
        return { id: randomUUID() }
      }
    }
    throw new Refuse(404, 7000, `No route for ${key}`)
  }
  private async takeFiles(jwt: string, query: URLSearchParams, form: FormData) {
    const s = this.sessions.get(jwt)
    if (!s || query.get('base64') !== 'true') throw new Refuse(403, 10000, 'Authentication error')
    for (const [hash, part] of form as unknown as Iterable<[string, File]>) {
      if (!s.open.delete(hash)) throw new Refuse(400, 10304, 'Nobody asked for this file')
      this.accounts.get(s.account)!.files.set(hash, { body: Buffer.from(await part.text(), 'base64'), type: part.type })
    }
    return s.open.size ? {} : { jwt }
  }
  private zonesApi(rights: { accounts: string[] } & Rights, method: string, at: string, query: URLSearchParams, body: any): unknown {
    const [, , id, area, sub, more] = at.split('/'), no = () => new Refuse(403, 10000, 'Authentication error'), zone = id ? this.zones.get(id) : undefined, shown = ({ records: _, found: __, settings: ___, account, ...z }: Zone) => ({ ...z, account: { id: account } })
    if (!(area === 'dns_records' ? rights.dns : area === 'settings' ? rights.settings : rights.zones)) throw no()
    if (!id && Number(query.get('per_page') ?? 5) < 5) throw new Refuse(400, 6003, 'per_page must be at least 5')
    if (!id && method === 'GET') return [...this.zones.values()].filter(z => rights.accounts.includes(z.account) && z.account === query.get('account.id') && (!query.has('name') || z.name === query.get('name')) && (!query.has('status') || z.status === query.get('status'))).map(shown)
    if (!id && method === 'POST') {
      const account = this.accounts.get(body.account?.id)
      if (!account || !rights.accounts.includes(account.id) || body.type !== 'full') throw no()
      if (body.name.split('.').length > 2) throw new Refuse(400, 1099, 'Please ensure you are providing the root domain and not any subdomains')
      if (!this.elsewhere.has(body.name)) throw new Refuse(400, 1049, `${body.name} is not a registered domain`)
      if (this.zone(body.name)?.account === account.id) throw new Refuse(400, 1061, `${body.name} already exists`)
      return shown(this.addZone(account, body.name, 'pending'))
    }
    if (!zone || !rights.accounts.includes(zone.account)) throw new Refuse(404, 1001, 'Invalid zone identifier')
    switch (`${method} ${area ?? ''}${sub ? (sub === 'scan' ? `/scan/${more}` : '/:id') : ''}`) {
      case 'GET ': return shown(zone)
      case 'PUT activation_check': return { id: zone.id }
      case 'PATCH settings/:id': zone.settings[sub] = body.value; return { id: sub, value: body.value }
      case 'GET dns_records': return zone.records.filter(r => (!query.has('name') || r.name === query.get('name')) && (!query.has('content') || r.content === query.get('content')) && (!query.has('type') || r.type === query.get('type')))
      case 'POST dns_records': {
        if (zone.records.some(r => r.name === body.name && (r.type === 'CNAME' || body.type === 'CNAME'))) throw new Refuse(400, 81053, 'An A, AAAA, or CNAME record with that host already exists.')
        const record = { ...body, id: randomUUID().replaceAll('-', '') }
        zone.records.push(record)
        return record
      }
      case 'PATCH dns_records/:id': {
        const record = zone.records.find(r => r.id === sub)
        if (!record || record.meta?.read_only) throw new Refuse(400, 1043, 'This record cannot be changed')
        return Object.assign(record, body)
      }
      case 'DELETE dns_records/:id': {
        const record = zone.records.find(r => r.id === sub)
        if (!record || record.meta?.read_only) throw new Refuse(400, 1043, 'This record cannot be deleted')
        zone.records = zone.records.filter(r => r !== record)
        return { id: sub }
      }
      case 'POST dns_records/scan/trigger': zone.found = (this.elsewhere.get(zone.name) ?? []).map(r => ({ id: randomUUID().replaceAll('-', ''), proxied: true, ...r })); return null
      case 'GET dns_records/scan/review': return zone.found ?? []
      case 'POST dns_records/scan/review': {
        for (const r of body.accepts) if (!r.type || !r.name || !(r.ttl === 1 || r.ttl >= 60)) throw new Refuse(400, 1004, 'DNS Validation Error')
        zone.records.push(...body.accepts.map((r: Dns) => ({ ...r, id: randomUUID().replaceAll('-', '') })))
        zone.found = []
        return { accepts: body.accepts, rejects: [] }
      }
    }
    throw new Refuse(404, 7000, `No route for ${method} ${at}`)
  }
  private registrarApi(account: Account, method: string, [what, name, more]: string[], query: URLSearchParams, body: any): unknown {
    const offer = (n: string) => {
      const { first = '10.44', renew = '10.44', tier = 'standard', taken = false } = this.prices[n] ?? {}, gone = taken || this.elsewhere.has(n) || [...this.accounts.values()].some(a => a.bought.has(n))
      return gone ? { name: n, registrable: false, reason: 'domain_unavailable' } : tier === 'premium' ? { name: n, registrable: false, tier, reason: 'domain_premium', pricing: { currency: 'USD', registration_cost: first, renewal_cost: renew } } : { name: n, registrable: true, tier, pricing: { currency: 'USD', registration_cost: first, renewal_cost: renew } }
    }
    const finish = (n: string) => {
      const flow = account.flows.get(n)!, order = account.bought.get(n)
      if (flow.state !== 'in_progress' && flow.state !== 'pending') return
      if (flow.polls-- > 0) return
      flow.state = this.buying.ends
      if (flow.state === 'failed') account.bought.delete(n)
      if (flow.state !== 'succeeded' || !order) return
      account.charged.push({ name: n, cents: Math.round(Number(offerOf.get(n)!) * 100) })
      this.addZone(account, n)
    }
    const offerOf = this.agreedPrices, status = (n: string) => {
      const flow = account.flows.get(n)!, b = account.bought.get(n)
      return { domain_name: n, state: flow.state, completed: ['succeeded', 'failed'].includes(flow.state), created_at: '', updated_at: '', links: { self: '' }, context: flow.state === 'action_required' ? { action: 'registrant_email_confirmation_pending', confirmation_sent_to: 'n***@example.com' } : flow.state === 'succeeded' ? { registration: { status: 'active', expires_at: b!.expires_at, auto_renew: b!.auto_renew } } : {}, error: flow.state === 'failed' ? { code: 'registry_rejected', message: 'Registry rejected the request.' } : null }
    }
    switch (`${method} ${what}${name ? '/:name' : ''}${more ? `/${more}` : ''}`) {
      case 'GET domain-search': { const word = query.get('q')!.replace(/[^a-z0-9-]/g, '').replace(/(com|net)$/, ''); return { domains: ['com', 'net', 'org', 'ai', 'us'].map(end => offer(`${word}.${end}`)) } }
      case 'POST domain-check': if (!body.domains?.length || body.domains.length > 20) throw new Refuse(400, 1000, 'Between 1 and 20 domains'); return { domains: body.domains.map(offer) }
      case 'GET registrations': return [...account.bought].map(([n, b]) => ({ domain_name: n, ...b }))
      case 'POST registrations': {
        const n = body.domain_name as string, who = body.contacts?.registrant
        if (!account.agreed) throw new Refuse(403, 1010, 'You must accept the Domain Registration Agreement first')
        if (!account.card) throw new Refuse(402, 1011, 'No valid default payment method on this account')
        if (!/^\+\d{1,3}\.\d{4,14}$/.test(who?.phone ?? '') || /[^\x20-\x7e]/.test(JSON.stringify(who)) || !who.postal_info?.address?.country_code) throw new Refuse(400, 1012, 'Invalid registrant contact')
        if (['pending', 'in_progress', 'action_required', 'blocked'].includes(account.flows.get(n)?.state ?? '')) throw new Refuse(409, 1013, 'A registration for this domain is in progress')
        if (!offer(n).registrable) throw new Refuse(409, 1014, 'This domain is not available')
        offerOf.set(n, String(Number(offer(n).pricing!.registration_cost) * body.years))
        account.bought.set(n, { expires_at: '2027-12-29T00:00:00Z', auto_renew: !!body.auto_renew, body })
        account.flows.set(n, { state: 'in_progress', polls: this.buying.polls })
        if (this.buying.answers !== 'late') finish(n)
        return status(n)
      }
      case 'GET registrations/:name/registration-status': if (!account.flows.has(name)) throw new Refuse(404, 10000, `No workflow found for ${name}`); finish(name); return status(name)
      case 'GET registrations/:name': { const b = account.bought.get(name); if (!b || account.flows.get(name)?.state !== 'succeeded') throw new Refuse(404, 1015, 'Registration not found'); return { domain_name: name, status: 'active', expires_at: b.expires_at, auto_renew: b.auto_renew } }
      case 'PATCH registrations/:name': { const b = account.bought.get(name); if (!b) throw new Refuse(404, 1015, 'Registration not found'); b.auto_renew = body.auto_renew; return { state: 'succeeded', completed: true } }
    }
    throw new Refuse(404, 7000, `No route for ${method} registrar/${what}`)
  }
  private agreedPrices = new Map<string, string>()
}
