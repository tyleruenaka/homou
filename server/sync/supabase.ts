import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TOKEN_RIGHTS, type Project } from '../../shared/sync.ts'
import { nameFor } from '../../shared/workspaces.ts'
import { DATA } from '../db/update.ts'
import { AppError } from '../lib/errors.ts'
import { otherKey } from '../lib/keys.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { TABLES } from './tables.ts'

/** Raise it whenever setup.sql changes. Connected projects then get the new one by themselves. */
export const VERSION = 5
export const schemaOf = (workspace: string) => (workspace ? `crm_${workspace}` : 'crm')
export const SCHEMA = schemaOf(WORKSPACE), BUCKET = nameFor(WORKSPACE, 'crm-files')
export const TOKEN_PAGE = 'https://supabase.com/dashboard/account/tokens'

export const urls = { api: 'https://api.supabase.com', project: (ref: string) => `https://${ref}.supabase.co` }
export const timing = { requestMs: 60_000, fileMs: 10 * 60_000, lookMs: 2_000, looks: 45 }
/** Tests only: sends every call to a stand-in on this machine and shortens the waits. */
export function useFakeSupabase(base: string, faster: Partial<typeof timing> = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('The stand-in must run on this machine')
  Object.assign(urls, { api: base, project: (ref: string) => `${base}/project/${ref}` })
  Object.assign(timing, faster)
}

const NET = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ETIMEDOUT']
async function reach(url: string, init: RequestInit, timeoutMs = timing.requestMs) {
  try { return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }) } catch (err) {
    const code = String((err as { cause?: { code?: string } }).cause?.code ?? '')
    throw new SupabaseError(code === 'ENOTFOUND' ? 'unknown_host' : 'offline', NET.includes(code) ? code : (err as Error).name)
  }
}

/**
 * offline: no answer. busy: it answers, but not now. paused, restricted, full: what the project is. key: the secret key is not accepted.
 * tables: the CRM's tables or functions are not there. hidden: the schema is not exposed. data: this row is not acceptable. slow: too much at once.
 */
export type Trouble = 'offline' | 'unknown_host' | 'busy' | 'paused' | 'restricted' | 'full' | 'key' | 'tables' | 'hidden' | 'data' | 'slow' | 'failed'
export class SupabaseError extends Error {
  kind: Trouble
  status: number
  constructor(kind: Trouble, message: string, status = 0) { super(message); this.kind = kind; this.status = status }
}

export const isOnline = () => reach(urls.api, { method: 'HEAD' }, 10_000).then(() => true, () => false)

// ---- The project itself, with its own secret key ----

export type Access = { ref: string; key: string; workspace?: string }
/** New secret keys are not JWTs and go on `apikey` only. The old service_role key goes on both. */
const signed = ({ key }: Access): Record<string, string> => ({ apikey: key, ...(key.startsWith('sb_') ? {} : { authorization: `Bearer ${key}` }), 'user-agent': 'homou-sync' })

function troubleOf(status: number, code: string): Trouble {
  if (status === 540) return 'paused'
  if (status === 402) return 'restricted'
  if (code === '25006' || code === '53100') return 'full'
  if (code === '57014' || status === 413 || status === 544) return 'slow'
  if (code === 'PGRST106') return 'hidden'
  if (code === 'PGRST202' || code === '3F000' || code === '42P01' || code === '42883') return 'tables'
  if (status === 401 || status === 403) return 'key'
  if (/^(22|23|P0|54)/.test(code)) return 'data'
  if (status === 429 || status >= 500 || code.startsWith('PGRST0') || /^(08|40|53|55|57)/.test(code)) return 'busy'
  return 'failed'
}
/** Calls one of the functions from setup.sql, and says which version of the data this CRM works with. Supabase goes by that. */
export async function rpc<T>(access: Access, name: string, p: object | undefined): Promise<T> {
  const given = p && { data: DATA, ...p }, { workspace = WORKSPACE } = access, direct = !workspace || name === 'sync_renew'
  const res = await reach(`${urls.project(access.ref)}/rest/v1/rpc/${direct ? name : 'sync_in'}`, { method: 'POST', headers: { ...signed(access), 'content-type': 'application/json', 'content-profile': 'crm', 'accept-profile': 'crm' }, body: JSON.stringify({ p: direct ? given : { workspace, name, p: given } }) })
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { /* a page from the gateway */ }
  if (res.ok) return json as T
  throw new SupabaseError(troubleOf(res.status, String(json?.code ?? '')), String(json?.message ?? `HTTP ${res.status}`), res.status)
}
export async function readRows<T>(access: Access, table: string, columns: string[], like: Record<string, string> = {}): Promise<T[]> {
  if (WORKSPACE) return rpc<T[]>(access, 'sync_rows', { table, like })
  const query = [`select=${columns}`, ...Object.entries(like).map(([k, v]) => `${k}=eq.${v}`)].join('&')
  const res = await reach(`${urls.project(access.ref)}/rest/v1/${table}?${query}`, { headers: { ...signed(access), 'accept-profile': 'crm' } }), json = await res.json().catch(() => null)
  if (res.ok) return json
  throw new SupabaseError(troubleOf(res.status, String(json?.code ?? '')), String(json?.message ?? `HTTP ${res.status}`), res.status)
}
const bucketOf = ({ workspace }: Access) => (workspace === undefined ? BUCKET : nameFor(workspace, 'crm-files'))
const object = (access: Access, file: string) => `${urls.project(access.ref)}/storage/v1/object/${bucketOf(access)}${file && `/${encodeURIComponent(file)}`}`
/** Whether Storage wants the key a second time, the way Supabase's own library sends it. The docs only promise `apikey`. */
let twice = false
async function storage(access: Access, url: string, init: RequestInit): Promise<Response> {
  const res = await reach(url, { ...init, headers: { ...signed(access), ...(twice && { authorization: `Bearer ${access.key}` }), ...init.headers } }, timing.fileMs)
  if (res.ok) return res
  if (!twice && access.key.startsWith('sb_') && [400, 401, 403].includes(res.status) && /authorization|jwt|jws/i.test(await res.clone().text())) { twice = true; return storage(access, url, init) }
  const { statusCode, error, message, code } = await res.json().catch(() => ({})) as Record<string, string>, status = Number(statusCode) || res.status
  if (status === 413 || code === 'EntityTooLarge' || error === 'Payload too large') throw new SupabaseError('slow', 'too big', 413)
  throw new SupabaseError(status === 404 ? 'failed' : troubleOf(status, ''), message ?? `HTTP ${status}`, status)
}
export const upload = async (access: Access, name: string, file: string, mime: string) => { await storage(access, object(access, name), { method: 'POST', headers: { 'content-type': mime, 'x-upsert': 'true' }, body: await fs.openAsBlob(file) }) }
/** False when it is not there. */
export async function download(access: Access, name: string, file: string) {
  let res: Response
  try { res = await storage(access, object(access, name), { method: 'GET' }) } catch (err) { if (err instanceof SupabaseError && err.status === 404) return false; throw err }
  // Written next to it first, so half a file is never taken for a whole one.
  await fs.promises.writeFile(`${file}.part`, Buffer.from(await res.arrayBuffer()), { mode: 0o600 })
  await fs.promises.rename(`${file}.part`, file)
  return true
}
export const listObjects = async (access: Access, offset: number) => await (await storage(access, `${urls.project(access.ref)}/storage/v1/object/list/${bucketOf(access)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: '', limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }) })).json() as { name: string; created_at: string }[]
export const removeObjects = async (access: Access, names: string[]) => { await storage(access, object(access, ''), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: names }) }) }

// ---- The account, with the token that is pasted once ----

const allowed = (how: string) => new Intl.ListFormat('en').format(TOKEN_RIGHTS.filter(r => r[1] === how).map(r => r[0]))
/** What each step needs, in the words of the page where the token is made. */
const RIGHTS = `It needs ${allowed('Read and write')} with "Read and write", and ${allowed('Read only')} with "Read only".`
export const cleanToken = (input: string) => {
  const token = /sbp_[\w-]{20,}/.exec(input)?.[0]
  if (!token) {
    const text = input.trim(), other = otherKey(text)
    throw new AppError(/^(sb_(secret|publishable)_|eyJ)/.test(text) ? 'That is a key of one project. The CRM needs an access token, which starts with sbp_.' : /^sbp_/.test(text) ? 'That is only the first part of the token. Copy all of it.'
      : other ? `${other} The one from Supabase starts with sbp_.` : 'That does not look like a Supabase access token. It is one long word that starts with sbp_.', { code: 'invalid' })
  }
  return token
}
async function manage<T>(token: string, method: string, route: string, body?: unknown, right = ''): Promise<T> {
  let res: Response
  for (let attempt = 0; ; attempt++) {
    try { res = await reach(`${urls.api}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'user-agent': 'homou-sync', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }) }
    catch { throw new AppError('Could not reach Supabase. Check your internet connection and try again.', { status: 502, code: 'offline' }) }
    if (res.status !== 429 || attempt >= 2) break
    await new Promise(resolve => setTimeout(resolve, Math.min(20, Number(res.headers.get('retry-after')) || 5) * timing.lookMs / 2))
  }
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { /* a page from the gateway */ }
  if (res.ok) return json as T
  const said = String(json?.message ?? json?.error ?? '')
  if (res.status === 401) throw new AppError('Supabase does not accept this token. Make a new one and copy all of it.', { status: 502, code: 'supabase_token' })
  if (res.status === 403) throw new AppError(`This token may not ${right || 'do that'}. ${RIGHTS} Make a new one like that.`, { status: 502, code: 'supabase_rights' })
  if (res.status === 429) throw new AppError('Supabase asked us to slow down. Wait a minute and try again.', { status: 502, code: 'busy' })
  throw new AppError(res.status >= 500 && !said ? 'Supabase has a problem right now. Try again in a few minutes.' : said || `Supabase answered with an error (${res.status}).`, { status: 502, code: 'supabase', data: said })
}
export const sql = <T = Record<string, any>>(token: string, ref: string, query: string) => manage<T[]>(token, 'POST', `/v1/projects/${ref}/database/query`, { query }, 'use the database')

const READY = ['ACTIVE_HEALTHY'], ASLEEP = ['INACTIVE', 'PAUSING', 'PAUSE_FAILED'], COMING = ['COMING_UP', 'RESTORING', 'RESTARTING', 'UPGRADING', 'RESIZING', 'PROMOTING', 'RIGHTSIZING', 'UNKNOWN']
type RawProject = { ref: string; name: string; region: string; status: string; organization_slug: string; created_at: string }
const asProject = (p: RawProject, orgs: Map<string, string>): Project => ({
  ref: p.ref, name: p.name, region: p.region, organization: orgs.get(p.organization_slug) ?? '', createdAt: Date.parse(p.created_at) || 0,
  state: READY.includes(p.status) ? 'ready' : ASLEEP.includes(p.status) ? 'paused' : COMING.includes(p.status) ? 'starting' : 'broken',
})
export async function listProjects(token: string) {
  // The names of organizations are nice to have. A token without that right can still pick a project.
  const [projects, orgs] = await Promise.all([manage<RawProject[]>(token, 'GET', '/v1/projects', undefined, 'see your projects'), manage<{ slug: string; name: string }[]>(token, 'GET', '/v1/organizations').catch(() => null)])
  const names = new Map((orgs ?? []).map(o => [o.slug, o.name]))
  return { projects: projects.map(p => asProject(p, names)).sort((a, b) => Number(b.state === 'ready') - Number(a.state === 'ready') || b.createdAt - a.createdAt), organizations: orgs?.map(o => ({ slug: o.slug, name: o.name })) ?? null }
}
/** The database password is made up here and thrown away: nothing needs it, and a new one can be set in Supabase at any time. */
export async function createProject(token: string, input: { name: string; organization: string; region: 'americas' | 'emea' | 'apac' }) {
  const p = await manage<RawProject>(token, 'POST', '/v1/projects', { name: input.name, organization_slug: input.organization, db_pass: randomBytes(32).toString('base64url'), region_selection: { type: 'smartGroup', code: input.region } }, 'make projects')
  return asProject(p, new Map())
}

export const tableList = () => ({ tables: TABLES.map(t => ({ name: t.name, pk: t.pk, columns: t.columns, parents: t.parents, uniques: t.uniques, quiet: t.quiet })) })
/** The functions, and the few tables they need for themselves. */
export function setupSql(workspace = WORKSPACE) {
  const file = fs.readFileSync(path.join(import.meta.dirname, 'setup.sql'), 'utf8'), sql = workspace ? file.replaceAll(/\bcrm\b/g, schemaOf(workspace)).replaceAll('74610001', String(parseInt(workspace, 36))) : file
  return sql.replaceAll('/*VERSION*/0', String(VERSION)).replace('/*FUNCTIONS*/', [...new Set([...file.matchAll(/create or replace function crm\.(\w+)/g)].map(m => m[1]))].join())
}
/** What Supabase keeps of the key for renewing the functions. Nobody gets the key back from it. */
const checksum = (secret: string) => createHash('sha256').update(secret).digest('hex')
export const newSecret = () => randomBytes(32).toString('base64url')
const quoted = (value: unknown) => `$crm$${JSON.stringify(value)}$crm$::jsonb`
/** All of it at once, so a line that fails leaves nothing behind. A project that has the tables already keeps them as they are: the CRM brings those up to date itself, together with what is in them. */
export const wholeSetup = (secret?: string, workspace = WORKSPACE) => `${setupSql(workspace)}\nselect ${schemaOf(workspace)}.sync_upgrade(${quoted({ fresh: true, data: DATA, ...tableList() })});\n${secret ? `insert into ${schemaOf(workspace)}._keys (hash) values ('${checksum(secret)}') on conflict do nothing;\n` : ''}insert into storage.buckets (id, name, public) values ('${nameFor(workspace, 'crm-files')}', '${nameFor(workspace, 'crm-files')}', false) on conflict (id) do nothing;`

export type About = { epoch: string; version: number; /** The version of the data. Not there before version 2 of the functions, and null until someone wrote it down. */ data?: number | null; updating?: boolean; /** How many tables are there. Not said before version 3. */ tables?: number; people: number; rows: number; computers: { name: string; seenAt: number }[] }
/** Looks without changing anything: is the name free, and is there a CRM in it already? */
export async function lookInside(token: string, ref: string): Promise<{ taken: boolean; about: About | null; openBucket: boolean; others: { id: string; about: About }[] }> {
  const [row] = await sql(token, ref, `select to_regnamespace('crm') is not null as schema, to_regclass('crm._meta') is not null as ours, to_regproc('crm.sync_about') is not null as about,
    exists (select 1 from pg_class where relnamespace = to_regnamespace('crm')) as used, exists (select 1 from storage.buckets where id = '${BUCKET}' and public) as open_bucket,
    (select coalesce(json_agg(nspname order by nspname), '[]') from pg_namespace where case when nspname ~ '^crm_[a-z0-9]{8}$' and has_schema_privilege(oid, 'usage') then to_regclass(nspname || '._meta') is not null and to_regproc(nspname || '.sync_about') is not null else false end) as others`)
  if (!row) throw new AppError('Supabase did not answer as expected. Try again.', { status: 502, code: 'supabase' })
  const about = row.ours && row.about ? (await sql<{ about: About }>(token, ref, 'select crm.sync_about() as about'))[0].about : null
  const places = row.others as string[], abouts = places.length ? (await sql<{ all: About[] }>(token, ref, `select json_build_array(${places.map(p => `${p}.sync_about()`)}) as "all"`))[0].all : []
  return { taken: row.schema && row.used && !row.ours, about, openBucket: row.open_bucket, others: places.map((p, i) => ({ id: p.slice(-8), about: abouts[i] })) }
}
export const emptyOut = (token: string, ref: string, workspace: string) => sql(token, ref, `select ${schemaOf(workspace)}.sync_reset(${quoted({ data: DATA })})`)
/** Adds "crm" to the schemas the Data API answers for. Whatever else is on that list stays. */
async function expose(token: string, ref: string) {
  const { db_schema } = await manage<{ db_schema: string }>(token, 'GET', `/v1/projects/${ref}/postgrest`, undefined, 'read the Data API settings')
  const list = db_schema.split(',').map(s => s.trim()).filter(Boolean)
  if (!list.includes('crm')) await manage(token, 'PATCH', `/v1/projects/${ref}/postgrest`, { db_schema: [...list, 'crm'].join(',') }, 'change the Data API settings')
}
export async function secretKey(token: string, ref: string): Promise<string> {
  const keys = await manage<{ name: string; type?: string | null; api_key?: string | null }[]>(token, 'GET', `/v1/projects/${ref}/api-keys?reveal=true`, undefined, 'read the secret key of this project')
  // Without the right to see secrets, the middle of a key comes back as dots.
  const whole = (k?: string | null) => !!k && /^[\w.-]{20,}$/.test(k)
  const key = keys.find(k => k.type === 'secret' && whole(k.api_key)) ?? keys.find(k => k.name === 'service_role' && whole(k.api_key))
  if (!key) throw new AppError(keys.some(k => k.type === 'secret' || k.name === 'service_role') ? `This token may not see the secret key of this project. ${RIGHTS} Make a new one like that.` : 'This project has no secret key. Make one in Supabase under Settings, API Keys, then try again.', { status: 502, code: 'supabase_rights' })
  return key.api_key!
}
/** Makes or repairs everything in the project, and returns once its Data API knows about it. */
export async function setUp(token: string, ref: string, secret: string): Promise<Access> {
  const access = { ref, key: await secretKey(token, ref) }
  try { await sql(token, ref, wholeSetup(secret)) } catch (err) {
    if (err instanceof AppError && /crm_newer/.test(String(err.data))) throw new AppError(NEWER, { status: 409, code: 'newer' })
    if (err instanceof AppError && /crm_taken/.test(String(err.data))) throw new AppError(TAKEN, { status: 409, code: 'taken' })
    throw err
  }
  await expose(token, ref)
  for (let look = 0; ; look++) {
    try { await rpc<About>(access, 'sync_about', undefined); return access } catch (err) {
      if (!(err instanceof SupabaseError)) throw err
      // The Data API takes a moment to notice what is new.
      if (look >= timing.looks || !['hidden', 'tables', 'busy', 'offline', 'unknown_host', 'key'].includes(err.kind)) throw new AppError(`The tables are there, but Supabase does not let the CRM use them yet. ${err.kind === 'key' ? 'It does not accept the secret key.' : 'Try again in a minute.'}`, { status: 502, code: 'supabase' })
    }
    await new Promise(resolve => setTimeout(resolve, timing.lookMs))
  }
}
export const TAKEN = 'This project already has a schema called "crm" that belongs to something else. The CRM leaves it alone. Pick another project.'
export const NEWER = 'This project is already used with a newer version of the CRM. Update the CRM on this computer first.'
export const PUBLIC_BUCKET = `This project already has a Storage bucket called "${BUCKET}" that anyone can read. Make it private in Supabase or pick another project.`
