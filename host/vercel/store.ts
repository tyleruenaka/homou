import { setTimeout as sleep } from 'node:timers/promises'
import { WORKSPACE } from '../../server/lib/paths.ts'
import { nameFor } from '../../shared/workspaces.ts'

/**
 * The owner's Supabase, as the place where the online copy keeps its database: one note (crm._online in setup.sql) that says which copy is the one, and the
 * pieces it names, in a private Storage bucket of their own. Files of the CRM go where the CRM keeps them in Supabase anyway.
 */
const { url, key } = JSON.parse(process.env.HOMOU_SUPABASE ?? '{}') as { url: string; key: string }
export const PIECES = nameFor(WORKSPACE, 'crm-online'), FILES = nameFor(WORKSPACE, 'crm-files')
// From before keep.ts makes everything that leaves wait for what is saved here.
const real = globalThis.fetch
/** Storage may want the key a second time, see server/sync/supabase.ts. */
const signed = { apikey: key, 'user-agent': 'homou-online' }, both = { ...signed, authorization: `Bearer ${key}` }

/** Why nothing gets through right now, in plain words. Null: it does. */
export const trouble: { now: string | null } = { now: null }
const WORDS: Record<number, string> = { 540: 'Your Supabase project is paused. Open it in Supabase and choose Resume project.', 402: 'Supabase has limited this project, because it went over its plan or a bill is open.', 401: 'Supabase does not accept the saved key any more.', 403: 'Supabase does not accept the saved key any more.' }

/** Again and again until it is through. Giving up would mean going on with something that is not saved. */
async function ask(path: string, init: RequestInit & { ms?: number }, maybe?: 'gone' | 'large' | 'there'): Promise<Response> {
  for (let wait = 100; ; wait = Math.min(wait * 2, 10_000)) {
    let why: string
    try {
      const res = await real(url + path, { ...init, headers: { ...(path.startsWith('/storage') && !key.startsWith('sb_') ? both : key.startsWith('sb_') ? signed : both), ...init.headers }, signal: AbortSignal.timeout(init.ms ?? 30_000) })
      if (res.ok) { trouble.now = null; return res }
      const said = await res.text(), none = res.status === 404 || /"statusCode":"404"/.test(said)
      if (none && maybe === 'gone') { trouble.now = null; return new Response(null, { status: 404 }) }
      if (maybe === 'large' && (res.status === 413 || /"statusCode":"413"|EntityTooLarge/.test(said))) return new Response(null, { status: 413 })
      if (maybe === 'there' && /already exists|duplicate/i.test(said)) return new Response(null)
      why = none ? 'The tables of the CRM are not in your Supabase project any more.' : WORDS[res.status] ?? (/53100|25006|read-only/.test(said) ? 'Your Supabase project is full.' : `Supabase answers with ${res.status}.`)
      console.error('[store]', path.slice(0, 80), res.status, said.slice(0, 200))
    } catch (err) { why = 'Supabase does not answer.'; console.error('[store]', path.slice(0, 80), (err as Error).name, String((err as { cause?: Error }).cause?.message ?? (err as Error).message).slice(0, 120)) }
    if (wait > 800) trouble.now = why
    await sleep(wait)
  }
}
const rpc = async (name: string, p: object) => await (await ask(`/rest/v1/rpc/${WORKSPACE ? 'sync_in' : name}`, { method: 'POST', ms: 15_000, headers: { 'content-type': 'application/json', 'content-profile': 'crm', 'accept-profile': 'crm' }, body: JSON.stringify({ p: WORKSPACE ? { workspace: WORKSPACE, name, p } : p }) })).json().catch(() => null) as unknown

/** `value` is null when it is still the one with this number. Null: there is none yet. */
export const read = async (known = -1) => await rpc('sync_online', { n: known }) as { n: number; value: string | null } | null
/** False: it is another one by now. After a break nobody knows, so whoever asks looks afterwards. */
export const swap = async (n: number, value: string) => await rpc('sync_online_swap', { n, value }) === true

export async function makePlace() { if (WORKSPACE) await ask('/storage/v1/bucket', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: PIECES, name: PIECES, public: false }) }, 'there') }
const at = (bucket: string, name: string) => `/storage/v1/object/${bucket}/${name.split('/').map(encodeURIComponent).join('/')}`
/** False: Supabase does not take one as large as that. */
export const put = async (bucket: string, name: string, bytes: Uint8Array) => (await ask(at(bucket, name), { method: 'POST', ms: 120_000, headers: { 'content-type': 'application/octet-stream', 'x-upsert': 'true' }, body: bytes as Uint8Array<ArrayBuffer> }, bucket === FILES ? 'large' : undefined)).ok
export async function get(bucket: string, name: string): Promise<Buffer | null> {
  const res = await ask(at(bucket, name), { method: 'GET', ms: 120_000 }, 'gone')
  return res.status === 404 ? null : Buffer.from(await res.arrayBuffer())
}
export async function del(names: string[]) {
  for (let i = 0; i < names.length; i += 100) await ask(`/storage/v1/object/${PIECES}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: names.slice(i, i + 100) }) }, 'gone')
}
export async function clear() {
  for (const folder of ['db', 'log', 'files', 'backups']) await del((await list(folder)).map(({ name }) => `${folder}/${name}`))
  await rpc('sync_online_end', {})
}
type Listed = { name: string; created_at: string }
export async function list(folder: string): Promise<Listed[]> {
  const out: Listed[] = []
  for (;;) {
    const some = await (await ask(`/storage/v1/object/list/${PIECES}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: folder, limit: 1000, offset: out.length, sortBy: { column: 'name', order: 'asc' } }) })).json() as Listed[]
    out.push(...some)
    if (some.length < 1000) return out
  }
}
