import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import * as booking from '../../cloud/booking.ts'
import { COMPATIBLE, type Built } from '../../cloud/build.ts'
import { FORM_TABLES } from '../../cloud/forms.ts'
import { TABLES } from '../../cloud/store.ts'
import { AppError } from '../lib/errors.ts'
import { idBefore } from '../lib/gone.ts'
import { WORKSPACE } from '../lib/paths.ts'

const API = 'https://api.cloudflare.com/client/v4'
const FOR_DOMAINS = [...['zone', 'dns', 'zone_settings'].map(key => ({ key, type: 'edit' })), { key: 'registrar_domains', type: 'admin' }]
const PERMISSIONS = [{ key: 'workers_scripts', type: 'edit' }, { key: 'd1', type: 'edit' }, { key: 'account_settings', type: 'read' }, ...FOR_DOMAINS]
/** Cloudflare's own page for a new token, with the name and the permissions filled in. */
export const TOKEN_URL = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify(PERMISSIONS))}&accountId=*&zoneId=all&name=${encodeURIComponent('Homou')}`
/** Marks what belongs to the CRM, so nothing else in the account is ever touched. */
export const own = () => { const id = WORKSPACE || idBefore(); return id ? `-${id}` : '' }
const tag = () => `crm-public-page${own()}`
/** The first word of the address people see. The next one is only used when something else in the account already has it. */
const names = () => ['go', 'page', 'crm-page', 'crm-public-page'].map(name => name + own())

export const timing = { retry: 500, request: 30_000, /** For whole programs. */ upload: 300_000, look: 2_000, looks: 30, push: 1_500, refresh: 8_000 }
let rewrite = (url: string) => url
/** Tests only: sends everything for Cloudflare and for the public page to a stand-in on this computer. */
export function useFakeCloudflare(base: string) {
  if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('The stand-in must run on this computer')
  rewrite = url => url.replace(/^https:\/\/api\.cloudflare\.com/, `${base}/api`).replace(/^https:\/\/([\w-]+\.[\w-]+)\.workers\.dev/, `${base}/page/$1`).replace(/^https:\/\/([\w.-]+)/, `${base}/host/$1`)
}

type Kind = 'token' | 'permission' | 'offline' | 'gone' | 'email' | 'busy' | 'refused'
const WORDS: Record<Kind, string> = {
  token: 'Cloudflare does not accept this token. Copy the whole token again, or make a new one.',
  permission: 'This token is missing a permission. Make a new one from the link, and leave the permissions the way they are.',
  offline: 'Could not reach Cloudflare. Check your internet connection and try again.',
  gone: 'Cloudflare cannot find that any more. Try again. If it says so once more, disconnect Cloudflare under Connections and connect it again.',
  email: 'Cloudflare wants you to confirm your email address first. Open the email they sent you, click the link in it, then connect again.',
  busy: 'Cloudflare is busy. Wait a minute and try again.',
  refused: 'Cloudflare did not take this. Try again in a few minutes. If it says so once more, the details are in the server log.',
}
const FULL = 'Your Cloudflare account has reached a limit of its plan. Delete what you do not need under "Workers & Pages" there, or choose a bigger plan, then try again.'
export class CloudflareError extends AppError {
  kind: Kind
  /** Cloudflare's own number for it. */
  number: number
  /** Its own words, which are for programmers. */
  said: string
  answer: number
  constructor(kind: Kind, said = '', number = 0, answer = 0) {
    super(kind === 'refused' && /exceeded|reached.*limit/i.test(said) ? FULL : kind === 'permission' && said ? WORDS.permission.replace('a permission', `the permission ${said}`) : WORDS[kind], { status: 502, code: `cloudflare_${kind}` })
    this.kind = kind
    this.number = number
    this.said = said
    this.answer = answer
  }
}

/** What a request needs, by its name on the page where the token is made. */
const RIGHTS: [RegExp, string][] = [[/\/d1\//, 'D1 (Edit)'], [/\/workers\//, 'Workers Scripts (Edit)'], [/\/registrar\//, 'Registrar: Domains (Admin)'], [/^\/zones\/[^/]+\/dns_records/, 'DNS (Edit)'], [/^\/zones\/[^/]+\/settings/, 'Zone Settings (Edit)'], [/^\/zones/, 'Zone (Edit)']]
export const rightFor = (path: string) => RIGHTS.find(([at]) => at.test(path))?.[1] ?? 'Account Settings (Read)'
const saysMore = (path: string, message: string) => path.includes('/registrar/') && !!message && !/authenticat|authoriz|permission|token|forbidden|access denied/i.test(message)
export async function cloudflare<T>(token: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData
  for (let attempt = 0; ; attempt++) {
    const again = method === 'GET' && attempt < 2
    let res: Response
    try {
      res = await fetch(rewrite(`${API}${path}`), { method, headers: { authorization: `Bearer ${token}`, ...(body && !form ? { 'content-type': 'application/json' } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(form ? timing.upload : timing.request) })
    } catch {
      if (again) { await sleep(timing.retry * 2 ** attempt); continue }
      throw new CloudflareError('offline')
    }
    const json = await res.json().catch(() => null) as { success: boolean; result: T; errors?: { code: number; message: string }[] } | null
    if (res.ok && json?.success !== false) return (json?.result ?? null) as T
    if (again && (res.status === 429 || res.status >= 500)) { await sleep(timing.retry * 2 ** attempt); continue }
    const { code = 0, message = '' } = json?.errors?.[0] ?? {}
    // 10034 is Cloudflare's own number for an address that is not confirmed yet. It comes with a 403 like a missing permission does.
    if (code === 10034 || /verif\w* (your |an? )?email|verified email/i.test(message)) throw new CloudflareError('email')
    // The list of accounts is the first thing asked for, and every working token may read it.
    if ((res.status === 401 || res.status === 403 || [1000, 6003, 6111, 9106, 9109, 10000].includes(code)) && res.status !== 404 && !saysMore(path, message)) throw path.startsWith('/accounts?') ? new CloudflareError('token') : new CloudflareError('permission', rightFor(path))
    if (res.status !== 404) console.error('[cloudflare]', method, path, res.status, code, message)
    throw new CloudflareError(res.status === 404 ? 'gone' : res.status === 429 ? 'busy' : 'refused', message.slice(0, 200), code, res.status)
  }
}
export const orNull = <T>(job: Promise<T>) => job.catch(err => { if (err instanceof CloudflareError && err.kind === 'gone') return null; throw err })

export type Place = { accountId: string; accountName: string; workerId: string; workerName: string; databaseId: string; url: string }
export type Keys = { /** Signs counted links. Never changes, because emails that are out already carry the signatures. */ signKey: string; syncKey: string }
export const newKeys = (): Keys => ({ signKey: randomBytes(32).toString('base64url'), syncKey: randomBytes(32).toString('base64url') })

type Account = { id: string; name: string }
export async function findAccount(token: string, wanted?: string): Promise<Account> {
  const accounts = (await cloudflare<Account[]>(token, 'GET', '/accounts?per_page=50')) ?? []
  const found = accounts.find(a => a.id === wanted) ?? (accounts.length === 1 ? accounts[0] : null)
  if (found) return found
  if (!accounts.length) throw new CloudflareError('permission', 'Account Settings (Read)')
  throw new AppError('This token works for more than one Cloudflare account. Which one should the page live in?', { status: 409, code: 'which_account', data: accounts.map(a => ({ id: a.id, name: a.name })) })
}

/** The account's own part of the address. Cloudflare hands each name out only once in the world. */
export async function subdomain(token: string, accountId: string, wish: string) {
  const path = `/accounts/${accountId}/workers/subdomain`
  // An account without one is answered with an error, and which one is not written down anywhere.
  const have = await cloudflare<{ subdomain?: string } | null>(token, 'GET', path).catch(err => { if (err instanceof CloudflareError && (err.kind === 'gone' || err.kind === 'refused')) return null; throw err })
  if (have?.subdomain) return { name: have.subdomain, isNew: false }
  const more = () => randomBytes(3).toString('hex')
  for (const name of [...(wish ? [wish, `${wish}-${more()}`] : []), `page-${more()}`, `page-${more()}`]) {
    try { return { name: (await cloudflare<{ subdomain?: string }>(token, 'PUT', path, { subdomain: name }))?.subdomain ?? name, isNew: true } } catch (err) { if (!(err instanceof CloudflareError) || err.kind !== 'refused') throw err }
  }
  throw new AppError('Cloudflare did not give your account a web address. Open "Workers & Pages" in Cloudflare once, then connect again.', { status: 502, code: 'no_address' })
}

type Worker = { id: string; name: string; tags?: string[]; subdomain?: { enabled?: boolean } }
async function ensureWorker(token: string, accountId: string, known?: Partial<Place>): Promise<Worker> {
  const path = `/accounts/${accountId}/workers/workers`, reachable = { enabled: true, previews_enabled: false }
  for (const name of new Set([...(known?.workerName ? [known.workerName] : []), ...names()])) {
    const found = await orNull(cloudflare<Worker>(token, 'GET', `${path}/${name}`))
    if (found && found.id !== known?.workerId && !found.tags?.includes(tag())) continue
    if (found) return found.subdomain?.enabled ? found : cloudflare(token, 'PATCH', `${path}/${found.id}`, { subdomain: reachable })
    // Logs would keep the addresses of people who open an email.
    return cloudflare(token, 'POST', path, { name, tags: [tag()], subdomain: reachable, observability: { enabled: false } })
  }
  throw new AppError(`Your Cloudflare account already has Workers called ${names().join(', ')}. Rename one of them, then connect again.`, { status: 409, code: 'name_taken' })
}

/** Everything the page needs at Cloudflare. Finds what is there from an earlier try, so it can always be repeated. */
export async function preparePlace(token: string, account: Account, wish: string, known?: Partial<Place>): Promise<Place & { isNew: boolean }> {
  // Looked at first, so a token that may not do everything leaves nothing half done.
  const databases = `/accounts/${account.id}/d1/database`, found = (await cloudflare<{ uuid: string; name: string }[]>(token, 'GET', `${databases}?name=${tag()}`))?.find(d => d.name === tag())
  const address = await subdomain(token, account.id, wish)
  const worker = await ensureWorker(token, account.id, known?.accountId === account.id ? known : undefined)
  const databaseId = (found ?? await cloudflare<{ uuid: string }>(token, 'POST', databases, { name: tag() })).uuid
  return { accountId: account.id, accountName: account.name, databaseId, workerId: worker.id, workerName: worker.name, url: `https://${worker.name}.${address.name}.workers.dev`, isNew: address.isNew }
}

/** Puts the page as it ships with this CRM online. */
/** `secrets`: more of them besides the keys, by the name the page reads them under. */
export async function upload(token: string, place: Place, keys: Keys, built: Built, secrets: Record<string, string> = {}) {
  const account = `/accounts/${place.accountId}`
  await cloudflare(token, 'POST', `${account}/d1/database/${place.databaseId}/query`, { sql: [...TABLES, ...FORM_TABLES, ...('TABLES' in booking ? booking.TABLES as string[] : [])].join(';\n') })
  const version = await cloudflare<{ id: string }>(token, 'POST', `${account}/workers/workers/${place.workerId}/versions`, {
    main_module: built.main, compatibility_date: COMPATIBLE, annotations: { 'workers/tag': built.hash },
    modules: built.modules.map(m => ({ name: m.name, content_type: 'application/javascript+module', content_base64: Buffer.from(m.code).toString('base64') })),
    bindings: [{ type: 'd1', name: 'DB', database_id: place.databaseId }, { type: 'secret_text', name: 'SYNC_KEY', text: keys.syncKey }, { type: 'secret_text', name: 'SIGN_KEY', text: keys.signKey }, ...Object.entries(secrets).map(([name, text]) => ({ type: 'secret_text', name, text }))],
  })
  await cloudflare(token, 'POST', `${account}/workers/scripts/${place.workerName}/deployments`, { strategy: 'percentage', versions: [{ percentage: 100, version_id: version.id }] })
}
export type Attached = { id: string; hostname: string; service: string }
export const attachedTo = (token: string, account: string, query: { service?: string; hostname?: string }) => cloudflare<Attached[] | null>(token, 'GET', `/accounts/${account}/workers/domains?${new URLSearchParams(query)}`).then(found => (found ?? []).filter(d => (query.service ?? d.service) === d.service && (query.hostname ?? d.hostname) === d.hostname))
export async function letGo(token: string, account: string, found: Attached[]) { for (const { id } of found) await orNull(cloudflare(token, 'DELETE', `/accounts/${account}/workers/domains/${id}`)) }
export async function takeDown(token: string, place: Place) {
  await letGo(token, place.accountId, await attachedTo(token, place.accountId, { service: place.workerName }))
  await orNull(cloudflare(token, 'DELETE', `/accounts/${place.accountId}/workers/workers/${place.workerId}?force=true`))
  await orNull(cloudflare(token, 'DELETE', `/accounts/${place.accountId}/d1/database/${place.databaseId}`))
}

/** `status` 0 means it could not be reached at all. */
export class PageError extends Error { status: number; constructor(status: number) { super(status ? `Your address at Cloudflare answered with error ${status}` : 'Your address at Cloudflare could not be reached'); this.status = status } }
/** Talks to the page itself. Cloudflare turns away programs that do not say what they are. */
export async function askPage<T>(place: { url: string }, keys: { syncKey: string }, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(rewrite(`${place.url}${path}`), { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${keys.syncKey}`, 'user-agent': 'homou-public-page-sync/1.0', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timing.request) })
  } catch { throw new PageError(0) }
  if (!res.ok) throw new PageError(res.status)
  return res.json().catch(() => { throw new PageError(502) }) as Promise<T>
}
/** Opens an address of the page the way anyone out there does, without a key. */
export async function visitPage(place: { url: string }, path: string, body?: unknown): Promise<Response> {
  try {
    return await fetch(rewrite(`${place.url}${path}`), { method: body ? 'POST' : 'GET', headers: { 'user-agent': 'homou-public-page-test/1.0', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timing.request) })
  } catch { throw new PageError(0) }
}
export const openPublic = (url: string, redirect: 'follow' | 'manual' = 'manual') => fetch(rewrite(url), { redirect, headers: { 'user-agent': 'homou-public-page-test/1.0' }, signal: AbortSignal.timeout(timing.request) })
