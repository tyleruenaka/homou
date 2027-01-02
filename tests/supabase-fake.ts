import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { PGlite, types } from '@electric-sql/pglite'

type Right = 'projects:read' | 'projects:write' | 'organizations:read' | 'database:write' | 'secrets:read' | 'secrets:reveal' | 'rest:write'
const ALL: Right[] = ['projects:read', 'projects:write', 'organizations:read', 'database:write', 'secrets:read', 'secrets:reveal', 'rest:write']
type Project = { ref: string; name: string; region: string; status: string; organization_slug: string; created_at: string; db: PGlite; schemas: string; known: string; secret: string; publishable: string; legacy: string; objects: Map<string, { data: Buffer; mime: string; at: number }>; pass?: string }
type Call = { method: string; path: string; headers: http.IncomingHttpHeaders; body: string }

const word = (n: number, letters = 'abcdefghijklmnopqrstuvwxyz') => [...randomBytes(n)].map(b => letters[b % letters.length]).join('')
/** Like a project at Supabase: the person who sets it up is not a superuser, and three roles come in through the API. */
const BASE = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create role project_owner createrole createdb bypassrls;
  grant anon, authenticated, service_role to project_owner;
  grant create on database postgres to project_owner;
  grant all on schema public to project_owner; grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  create schema storage; grant usage on schema storage to project_owner, service_role;
  create table storage.buckets (id text primary key, name text not null, public boolean default false);
  grant all on storage.buckets to project_owner, service_role;`

/** A stand-in for Supabase on this machine: the account side, the Data API and Storage. The SQL runs in a real Postgres. */
export class FakeSupabase {
  projects = new Map<string, Project>()
  organizations = [{ id: 'acme', slug: 'acme', name: 'Acme' }]
  tokens = new Map<string, Right[]>()
  calls: Call[] = []
  /** Answers like this instead. 'drop' cuts the line, 'forget' does the work and then cuts it. */
  trouble: ((path: string, call: Call) => number | 'drop' | 'forget' | { status: number; code: string; message?: string } | null) | null = null
  maxFile = 50 * 1024 * 1024
  /** Storage insists on the Authorization header too. */
  storageWantsBoth = false
  /** Changes what the Data API answers. */
  reword: ((call: Call, value: any) => unknown) | null = null
  /** Looks at the Data API needs before it notices a new schema. */
  slowToNotice = 0
  url = ''
  // On a slow computer a connection would be closed in the very moment it is used again.
  private server = Object.assign(http.createServer((req, res) => void this.answer(req, res)), { keepAliveTimeout: 0 })

  async start(port = 0) {
    await new Promise<void>(r => this.server.listen(port, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }
  async stop() { this.server.closeAllConnections(); this.server.close(); for (const p of this.projects.values()) await p.db.close() }

  async addProject(name = 'My project', opts: Partial<Pick<Project, 'status' | 'region' | 'organization_slug' | 'ref'>> = {}) {
    const db = new PGlite({ parsers: { [types.INT8]: Number } })
    await db.exec(BASE)
    const p: Project = {
      ref: word(20), name, region: 'us-east-1', status: 'ACTIVE_HEALTHY', organization_slug: 'acme', created_at: new Date().toISOString(), db, schemas: 'public,graphql_public', known: 'public,graphql_public',
      secret: `sb_secret_${word(30)}`, publishable: `sb_publishable_${word(30)}`, legacy: `eyJ${word(20)}.eyJ${word(40)}.${word(30)}`, objects: new Map(), ...opts,
    }
    this.projects.set(p.ref, p)
    return p
  }
  addToken(rights: Right[] = ALL) { const token = `sbp_${word(40, 'abcdef0123456789')}`; this.tokens.set(token, rights); return token }
  /** By hand, like in the table editor. */
  byHand = async <T = any>(p: Project, sql: string, values: unknown[] = []) => (await p.db.transaction(async tx => { await tx.exec('set local role project_owner'); return tx.query<T>(sql, values) })).rows
  as = async <T = any>(p: Project, role: string, sql: string) => (await p.db.transaction(async tx => { await tx.exec(`set local role ${role}`); return tx.query<T>(sql) })).rows
  count = (match: RegExp) => this.calls.filter(c => match.test(`${c.method} ${c.path}`)).length

  private async answer(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = []
    // Whoever asked may be gone in the middle of it.
    try { for await (const c of req) chunks.push(c as Buffer) } catch { return }
    const raw = Buffer.concat(chunks), path = req.url!, call = { method: req.method!, path, headers: req.headers, body: raw.toString('utf8') }
    this.calls.push(call)
    const send = (status: number, value?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(value === undefined ? undefined : JSON.stringify(value)) }
    const wrong = this.trouble?.(path, call)
    if (wrong === 'drop') return void req.socket.destroy()
    if (typeof wrong === 'number') return send(wrong, { message: `HTTP ${wrong}` })
    if (wrong && typeof wrong === 'object') return send(wrong.status, { code: wrong.code, message: wrong.message ?? wrong.code })
    try {
      const reply = path.startsWith('/project/') ? await this.project(path, call, raw) : await this.account(path, call)
      if (wrong === 'forget') return void req.socket.destroy()
      if (Buffer.isBuffer(reply.value)) { res.writeHead(reply.status, { 'content-type': 'application/octet-stream' }); return void res.end(reply.value) }
      send(reply.status, this.reword && path.includes('/rpc/') ? this.reword(call, reply.value) : reply.value)
    } catch (err) { console.error('[fake supabase]', err); send(500, { message: String((err as Error).message) }) }
  }

  // ---- api.supabase.com ----
  private async account(path: string, { method, headers, body }: Call): Promise<{ status: number; value?: unknown }> {
    if (method === 'HEAD') return { status: 200 }
    const rights = this.tokens.get(headers.authorization?.replace('Bearer ', '') ?? '')
    if (!rights) return { status: 401, value: { message: 'Unauthorized' } }
    const may = (r: Right) => rights.includes(r), no = { status: 403, value: { message: 'Forbidden resource' } }
    const shown = (p: Project) => ({ id: p.ref, ref: p.ref, name: p.name, region: p.region, status: p.status, organization_id: p.organization_slug, organization_slug: p.organization_slug, created_at: p.created_at })
    if (path === '/v1/organizations') return may('organizations:read') ? { status: 200, value: this.organizations } : no
    if (path === '/v1/projects' && method === 'GET') return may('projects:read') ? { status: 200, value: [...this.projects.values()].map(shown) } : no
    if (path === '/v1/projects') {
      if (!may('projects:write')) return no
      const input = JSON.parse(body)
      if ([...this.projects.values()].filter(p => p.organization_slug === input.organization_slug && p.status !== 'INACTIVE').length >= 9) return { status: 400, value: { message: 'The following organization members have reached their maximum limits for the number of active free projects' } }
      const p = await this.addProject(input.name, { status: 'COMING_UP', organization_slug: input.organization_slug, region: 'us-east-1' })
      p.pass = input.db_pass
      setTimeout(() => { p.status = 'ACTIVE_HEALTHY' }, 3_000).unref()
      return { status: 201, value: shown(p) }
    }
    const [, ref, rest] = /^\/v1\/projects\/([a-z]{20})\/(.+)$/.exec(path) ?? [], p = this.projects.get(ref)
    if (!p) return { status: 404, value: { message: 'Not found' } }
    if (rest === 'database/query') {
      if (!may('database:write')) return no
      try { const out = await p.db.transaction(async tx => { await tx.exec('set local role project_owner'); return tx.exec(JSON.parse(body).query) }); return { status: 201, value: out.at(-1)?.rows ?? [] } } catch (err) { return { status: 400, value: { message: `Failed to run sql query: ERROR: ${(err as Error).message}` } } }
    }
    if (rest.startsWith('api-keys')) {
      if (!may('secrets:read')) return no
      const reveal = rest.includes('reveal=true') && may('secrets:reveal'), hide = (k: string) => (reveal ? k : `${k.slice(0, 15)}··········`)
      return { status: 200, value: [{ name: 'anon', type: 'legacy', api_key: p.legacy.replace('eyJ', 'eyJa') }, { name: 'service_role', type: 'legacy', api_key: hide(p.legacy) }, { name: 'default', type: 'publishable', api_key: p.publishable }, ...(p.secret ? [{ name: 'default', type: 'secret', api_key: hide(p.secret) }] : [])] }
    }
    if (rest === 'postgrest') {
      if (!may('rest:write')) return no
      if (method === 'PATCH') { const patch = JSON.parse(body); if (Object.keys(patch).join() !== 'db_schema') throw new Error('Only the schemas may change'); p.schemas = patch.db_schema; if (!this.slowToNotice) p.known = p.schemas }
      return { status: 200, value: { db_schema: p.schemas, max_rows: 1000, db_extra_search_path: 'public, extensions' } }
    }
    return { status: 404, value: { message: 'Not found' } }
  }

  // ---- <ref>.supabase.co ----
  private async project(path: string, { method, headers, body }: Call, raw: Buffer): Promise<{ status: number; value?: unknown }> {
    const [, ref, rest] = /^\/project\/([a-z]{20})\/(.+)$/.exec(path)!, p = this.projects.get(ref)
    if (!p) return { status: 404, value: { message: 'no such project' } }
    if (p.status === 'INACTIVE') return { status: 540, value: { message: 'Project is paused' } }
    const key = headers.apikey, bearer = headers.authorization?.replace('Bearer ', '')
    // The gateway takes a new key on `apikey` only, and refuses one that comes from a browser.
    const role = key === p.secret && !!p.secret ? 'service_role' : key === p.legacy && bearer === p.legacy ? 'service_role' : key === p.publishable ? 'anon' : null
    if (this.storageWantsBoth && rest.startsWith('storage/') && !bearer) return { status: 400, value: { statusCode: '403', error: 'Unauthorized', message: 'headers must have required property \'authorization\'' } }
    if (!role || (key === p.secret && ((bearer && !this.storageWantsBoth) || /mozilla/i.test(headers['user-agent'] ?? '')))) return { status: 401, value: { message: 'Invalid API key' } }
    if (rest.startsWith('storage/v1/')) return this.storage(p, role, method, rest.slice(11), headers, raw)
    if (this.slowToNotice && p.known !== p.schemas && --this.slowToNotice === 0) p.known = p.schemas
    const schema = String(headers[method === 'GET' ? 'accept-profile' : 'content-profile'] ?? p.known.split(',')[0])
    if (!p.known.split(',').includes(schema)) return { status: 406, value: { code: 'PGRST106', message: `Invalid schema: ${schema}` } }
    const [, fn] = /^rest\/v1\/rpc\/(\w+)$/.exec(rest) ?? [], [, table] = /^rest\/v1\/(\w+)/.exec(rest) ?? []
    try {
      const rows = await p.db.transaction(async tx => {
        await tx.exec(`set local role ${role}`)
        if (!fn) return (await tx.query(`select * from "${schema}"."${table}"`)).rows
        const args = body ? JSON.parse(body) : {}
        return (await tx.query<{ out: unknown }>('p' in args ? `select "${schema}"."${fn}"(p => $1::jsonb) as out` : `select "${schema}"."${fn}"() as out`, 'p' in args ? [JSON.stringify(args.p)] : [])).rows[0].out
      })
      return rows === '' || rows == null ? { status: 204 } : { status: 200, value: rows }
    } catch (err) {
      const { code = 'XX000', message } = err as { code?: string; message: string }
      if (code === '42883') return { status: 404, value: { code: 'PGRST202', message: `Could not find the function ${schema}.${fn}` } }
      return { status: code === '42501' ? (role === 'anon' ? 401 : 403) : code.startsWith('22') ? 400 : code.startsWith('23') ? 409 : code === '3F000' || code === '42P01' ? 404 : code === '57014' ? 500 : 400, value: { code, message } }
    }
  }
  others = new Map<string, Map<string, Buffer>>()
  private other(p: Project, bucket: string, method: string, name: string | undefined, headers: http.IncomingHttpHeaders, raw: Buffer): { status: number; value?: unknown } {
    const key = `${p.ref}/${bucket}`, all = this.others.get(key) ?? this.others.set(key, new Map()).get(key)!
    if (method === 'DELETE') { for (const n of JSON.parse(raw.toString()).prefixes) all.delete(n); return { status: 200, value: [] } }
    if (method === 'GET') { const o = all.get(name!); return o ? { status: 200, value: o } : { status: 400, value: { statusCode: '404', error: 'not_found', message: 'Object not found' } } }
    if (!name) { const { prefix, offset, limit } = JSON.parse(raw.toString()), folder = prefix && `${prefix}/`; return { status: 200, value: [...all.keys()].filter(n => n.startsWith(folder)).sort().slice(offset, offset + limit).map(n => ({ name: n.slice(folder.length) })) } }
    if (raw.length > this.maxFile) return { status: 400, value: { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' } }
    if (all.has(name) && headers['x-upsert'] !== 'true') return { status: 400, value: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } }
    all.set(name, raw)
    return { status: 200, value: { Key: `${bucket}/${name}` } }
  }
  private async storage(p: Project, role: string, method: string, rest: string, headers: http.IncomingHttpHeaders, raw: Buffer): Promise<{ status: number; value?: unknown }> {
    if (role !== 'service_role') return { status: 400, value: { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' } }
    if (rest === 'bucket' && method === 'GET') return { status: 200, value: (await p.db.query('select id, name, public from storage.buckets order by id')).rows }
    if (rest === 'bucket') {
      const { id } = JSON.parse(raw.toString())
      if ((await p.db.query('select 1 from storage.buckets where id = $1', [id])).rows.length) return { status: 400, value: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } }
      await p.db.query('insert into storage.buckets (id, name) values ($1, $1)', [id])
      return { status: 200, value: { name: id } }
    }
    const [, bucket, name] = /^object\/(?:list\/)?([\w-]+)(?:\/(.+))?$/.exec(rest) ?? []
    if (!(await p.db.query('select 1 from storage.buckets where id = $1', [bucket])).rows.length) return { status: 400, value: { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' } }
    // The one the tests look into keeps its plain names. A folder of another one shows what is in it, without the name of the folder.
    if (bucket !== 'crm-files') return this.other(p, bucket, method, name && decodeURIComponent(name), headers, raw)
    if (rest.startsWith('object/list/')) { const { offset, limit } = JSON.parse(raw.toString()); return { status: 200, value: [...p.objects].sort(([a], [b]) => (a < b ? -1 : 1)).slice(offset, offset + limit).map(([name, o]) => ({ name, created_at: new Date(o.at).toISOString(), metadata: { size: o.data.length } })) } }
    if (method === 'DELETE') { for (const n of JSON.parse(raw.toString()).prefixes) p.objects.delete(n); return { status: 200, value: [] } }
    if (method === 'GET') { const o = p.objects.get(decodeURIComponent(name)); return o ? { status: 200, value: o.data } : { status: 400, value: { statusCode: '404', error: 'not_found', message: 'Object not found' } } }
    if (raw.length > this.maxFile) return { status: 400, value: { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' } }
    if (p.objects.has(decodeURIComponent(name)) && headers['x-upsert'] !== 'true') return { status: 400, value: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } }
    p.objects.set(decodeURIComponent(name), { data: raw, mime: String(headers['content-type']), at: Date.now() })
    return { status: 200, value: { Key: `${bucket}/${name}` } }
  }
}
