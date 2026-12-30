import { createHash, createHmac, randomBytes } from 'node:crypto'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { buildPage, COMPATIBLE, type Built } from '../../cloud/build.ts'
import type { SiteData } from '../../cloud/site.ts'
import type { DnsNote } from '../../shared/domains.ts'
import type { SiteRedirect } from '../../shared/sites.ts'
import { slug } from '../../shared/slug.ts'
import { AppError } from '../lib/errors.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { bytesOf, type SiteAsset } from '../services/site-build.ts'
import { attachedTo, cloudflare, CloudflareError, letGo, openPublic, orNull, timing, type Keys, type Place } from './cloud-setup.ts'

export type Page = Keys & Place & { token: string }
export type Home = { account: string; worker: string; workerId: string; url: string }
export type Hosted = Home & { mark: string }

const OWN = WORKSPACE && `-${WORKSPACE}`, TAG = `homou-site${OWN}`, tagOf = (siteId: string) => `homou-site-${siteId}`
const FILES = 20_000, BIGGEST = 25 * 1024 * 1024, AT_ONCE = 8 * 1024 * 1024
const HEADERS = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Strict-Transport-Security: max-age=31536000
/_homou/fonts/*
  Cache-Control: public, max-age=2592000
/_homou/site.css
  Cache-Control: public, max-age=300, stale-while-revalidate=604800
/_homou/site.js
  Cache-Control: public, max-age=300, stale-while-revalidate=604800
/media/*
  Cache-Control: public, max-age=3600, stale-while-revalidate=604800
`
let program: Built | undefined
const built = () => (program ??= buildPage(path.join(import.meta.dirname, '../../cloud/site.ts')))
const digest = (...parts: (string | Buffer)[]) => { const hash = createHash('sha256'); for (const part of parts) hash.update(part).update('\0'); return hash.digest('hex').slice(0, 32) }

type Worker = { id: string; name: string; tags?: string[]; subdomain?: { enabled?: boolean } }
const workers = (account: string) => `/accounts/${account}/workers`
const findWorker = (page: Page, by: string) => orNull(cloudflare<Worker>(page.token, 'GET', `${workers(page.accountId)}/workers/${by}`))
export const isOurs = async (page: Page, name: string) => name === page.workerName || !!(await findWorker(page, name))?.tags?.includes(TAG)

export const workerFor = (wish: string) => { const name = slug(wish, 30); if (!name) throw new AppError('Use letters, numbers and dashes for the address', { code: 'invalid' }); return `${name}${OWN}` }
export async function makeHome(page: Page, siteId: string, name: string, wish?: string): Promise<Home> {
  const reachable = { enabled: true, previews_enabled: false }, all = `${workers(page.accountId)}/workers`, first = `${slug(name, 30) || `site-${siteId.slice(0, 8)}`}${OWN}`
  const homeOf = ({ id, name }: Worker): Home => ({ account: page.accountId, worker: name, workerId: id, url: `https://${name}.${new URL(page.url).hostname.split('.').slice(1).join('.')}` })
  for (const wanted of wish ? [workerFor(wish)] : [...(OWN ? [] : ['www']), first, ...[2, 3, 4, 5].map(n => `${first}-${n}`), `${first}-${randomBytes(3).toString('hex')}`]) {
    const there = await findWorker(page, wanted)
    if (there && !there.tags?.includes(tagOf(siteId))) continue
    if (there) return homeOf(there.subdomain?.enabled ? there : await cloudflare<Worker>(page.token, 'PATCH', `${all}/${there.id}`, { subdomain: reachable }))
    const made = await cloudflare<Worker>(page.token, 'POST', all, { name: wanted, tags: [TAG, tagOf(siteId)], subdomain: reachable, observability: { enabled: false } }).catch(err => { if (err instanceof CloudflareError && err.answer === 409) return null; throw err })
    if (made) return homeOf(made)
  }
  throw new AppError(wish ? `Something else in your Cloudflare account has the name ${workerFor(wish)} already. Pick another one.` : `Your Cloudflare account already has several Workers called ${first}. Give this website another name, then try again.`, { status: 409, code: 'name_taken' })
}

type Upload = { path: string; hash: string; type: string; size: number; asset: SiteAsset }
const ready = (assets: Map<string, SiteAsset>): Upload[] => [...assets].map(([path, asset]) => ({ path, asset, type: asset.type, ...(asset.body === undefined ? { hash: digest(asset.type, asset.hash), size: asset.size } : { hash: digest(asset.type, asset.body), size: Buffer.byteLength(asset.body) }) })).sort((a, b) => (a.path < b.path ? -1 : 1))
function checkSizes(files: Upload[]) {
  const big = files.find(f => f.size > BIGGEST)
  if (big) throw new AppError(`${big.path} is ${Math.ceil(big.size / 1024 / 1024)} MB, and a file on a website can be 25 MB at most. Make it smaller, or put a video on YouTube or Vimeo and show it from there.`, { code: 'too_big' })
  if (files.length > FILES) throw new AppError(`This website has ${files.length.toLocaleString('en-US')} files, and Cloudflare takes 20,000 at most.`, { code: 'too_big' })
}
async function sendFiles(page: Page, worker: string, files: Upload[]): Promise<string> {
  const byHash = new Map(files.map(f => [f.hash, f]))
  const inParts = (group: string[]) => group.reduce<{ hashes: string[]; size: number }[]>((parts, hash) => { const last = parts.at(-1), { size } = byHash.get(hash)!; if (last && last.size + size <= AT_ONCE) { last.hashes.push(hash); last.size += size } else parts.push({ hashes: [hash], size }); return parts }, [])
  const { jwt, buckets } = await cloudflare<{ jwt: string; buckets?: string[][] }>(page.token, 'POST', `${workers(page.accountId)}/scripts/${worker}/assets-upload-session`, { manifest: Object.fromEntries(files.map(f => [f.path, { hash: f.hash, size: f.size }])) })
  let done = jwt
  for (const { hashes } of (buckets ?? []).flatMap(inParts)) {
    const form = new FormData()
    for (const hash of hashes) { const f = byHash.get(hash)!; form.append(hash, new File([bytesOf(f.asset).toString('base64')], hash, { type: f.type }), hash) }
    done = (await cloudflare<{ jwt?: string } | null>(jwt, 'POST', `${workers(page.accountId)}/assets/upload?base64=true`, form))?.jwt ?? done
  }
  return done
}

const markAt = (url: string) => openPublic(`${url}/_homou/here`).then(async r => (r.status === 200 ? (await r.text()).trim() : ''), () => '')
const withoutCode = (files: Upload[]) => [...new Set(files.filter(f => f.path.startsWith('/_homou/')).map(f => { const [, , first, more] = f.path.split('/'); return `!/_homou/${first}${more === undefined ? '' : '/*'}` }))]
export type Wish = { siteId: string; assets: Map<string, SiteAsset>; redirects: SiteRedirect[]; hasDomain: boolean; before?: string; away?: boolean }

export async function putSite(page: Page, home: Home, { siteId, assets, redirects, hasDomain, before, away }: Wish): Promise<Hosted> {
  const files = ready(assets), code = built(), { worker, workerId, url } = home
  checkSizes(files)
  const mark = digest(code.hash, page.workerId, page.workerName, url, String(hasDomain), HEADERS, JSON.stringify(redirects), JSON.stringify(files.map(f => [f.path, f.hash])))
  if (before === mark && await markAt(url) === mark) return { ...home, mark }
  const data: SiteData = { id: siteId, mark, redirects, away }, asking = [...new Set(redirects.filter(r => r.from.includes('?')).map(r => r.from.split('?')[0]))].slice(0, 80), base64 = (text: string) => Buffer.from(text).toString('base64'), script = 'application/javascript+module'
  const jwt = await sendFiles(page, worker, files)
  const version = await cloudflare<{ id: string }>(page.token, 'POST', `${workers(page.accountId)}/workers/${workerId}/versions`, {
    main_module: 'main.js', compatibility_date: COMPATIBLE, annotations: { 'workers/tag': mark },
    modules: [
      { name: 'main.js', content_type: script, content_base64: base64(`import { site } from './${code.main}'\nexport default site(${JSON.stringify(data)})\n`) },
      ...code.modules.map(m => ({ name: m.name, content_type: script, content_base64: base64(m.code) })),
      { name: '_headers', content_type: 'text/plain', content_base64: base64(`${HEADERS}${hasDomain ? `${url}/*\n  X-Robots-Tag: noindex\n` : ''}`) },
    ],
    assets: { jwt, config: { html_handling: 'auto-trailing-slash', not_found_handling: 'none', run_worker_first: ['/_homou/*', ...asking, ...withoutCode(files)] } },
    bindings: [{ type: 'assets', name: 'ASSETS' }, { type: 'service', name: 'PAGE', service: page.workerName }, { type: 'secret_text', name: 'SITE_KEY', text: createHmac('sha256', page.signKey).update(`site:${siteId}`).digest('base64url') }],
  })
  await cloudflare(page.token, 'POST', `${workers(page.accountId)}/scripts/${worker}/deployments`, { strategy: 'percentage', versions: [{ percentage: 100, version_id: version.id }] })
  return { ...home, mark }
}

export async function waitFor({ url, mark }: Hosted, isNew: boolean) {
  if (isNew) await sleep(timing.look * 2)
  for (let look = 0; look < 10; look++) {
    if (await markAt(url) === mark) return true
    await sleep(timing.look)
  }
  return false
}
export const answersAt = async (host: string) => /^[\da-f]{32}$/.test(await markAt(`https://${host}`))
export const forwardsAt = (host: string, to: string) => openPublic(`https://${host}/`).then(r => r.status >= 300 && r.status < 400 && URL.canParse(r.headers.get('location') ?? '') && new URL(r.headers.get('location')!).host === new URL(to).host, () => false)

export async function removeSite(page: Page, { worker, workerId }: Pick<Home, 'worker' | 'workerId'>) {
  await letGo(page.token, page.accountId, await attachedTo(page.token, page.accountId, { service: worker }))
  await orNull(cloudflare(page.token, 'DELETE', `${workers(page.accountId)}/workers/${workerId}`))
}

export type Zone = { id: string; name: string; status: 'initializing' | 'pending' | 'active' | 'moved'; name_servers?: string[] }
type Dns = { id: string; type: string; name: string; content?: string; data?: unknown; priority?: number; ttl?: number; proxied?: boolean; meta?: { origin_worker_id?: string; read_only?: boolean } }
const byName = (page: Page, name: string) => cloudflare<Zone[] | null>(page.token, 'GET', `/zones?${new URLSearchParams({ 'account.id': page.accountId, name })}`).then(found => found?.find(z => z.name === name) ?? null)
const ends = (host: string) => { const parts = host.split('.'); return parts.slice(0, -1).map((_, i) => parts.slice(i).join('.')) }
export const zoneById = (page: Page, id: string) => orNull(cloudflare<Zone>(page.token, 'GET', `/zones/${id}`)).catch(err => { if (err instanceof CloudflareError && err.kind === 'permission') return null; throw err })
export async function zoneOf(page: Page, host: string): Promise<Zone | null> {
  for (const name of ends(host)) { const zone = await byName(page, name); if (zone) return zone }
  return null
}
const NOT_A_ROOT = 1099, NOT_REGISTERED = 1049
export async function makeZone(page: Page, host: string): Promise<Zone> {
  for (const name of ends(host)) try {
    const zone = await cloudflare<Zone>(page.token, 'POST', '/zones', { name, account: { id: page.accountId }, type: 'full' })
    await secure(page, zone)
    return zone
  } catch (err) {
    if (!(err instanceof CloudflareError) || err.kind !== 'refused') throw err
    if (err.number === NOT_REGISTERED || /not (a )?registered/i.test(err.said)) throw new AppError(`Nobody has registered ${name} yet. Check the spelling, or buy it here.`, { code: 'not_registered' })
    if (err.number !== NOT_A_ROOT && !/root domain|subdomain/i.test(err.said)) throw new AppError(`Cloudflare did not take ${name}. It says: ${err.said}`, { status: 502, code: 'cloudflare_refused' })
  }
  throw new AppError(`Cloudflare did not take ${host}. Check the spelling.`, { code: 'not_registered' })
}
export const secure = (page: Page, zone: Zone) => cloudflare(page.token, 'PATCH', `/zones/${zone.id}/settings/always_use_https`, { value: 'on' }).catch(err => { if (!(err instanceof CloudflareError)) throw err })

const dns = (zone: Zone) => `/zones/${zone.id}/dns_records`
export const LEADS = /^(A|AAAA|CNAME)$/, somethingAt = (host: string) => `There is a website at ${host} now`
export const startScan = (page: Page, zone: Zone) => cloudflare(page.token, 'POST', `${dns(zone)}/scan/trigger`)
export const askAgain = (page: Page, zone: Zone) => cloudflare(page.token, 'PUT', `/zones/${zone.id}/activation_check`).catch(err => { if (!(err instanceof CloudflareError)) throw err })
export async function takeOver(page: Page, zone: Zone): Promise<string[]> {
  const found = (await orNull(cloudflare<Dns[]>(page.token, 'GET', `${dns(zone)}/scan/review`)) ?? []).filter(r => r.type !== 'SOA' && !(r.type === 'NS' && r.name === zone.name)), left: string[] = []
  const accept = (some: Dns[]) => cloudflare(page.token, 'POST', `${dns(zone)}/scan/review`, { accepts: some.map(({ type, name, content, data, priority }) => ({ type, name, ttl: 1, ...(content !== undefined && { content }), ...(data !== undefined && { data }), ...(priority !== undefined && { priority }), ...(LEADS.test(type) && { proxied: false }) })), rejects: [] })
  const refused = (err: unknown) => { if (!(err instanceof CloudflareError) || err.kind !== 'refused') throw err; return true }
  if (found.length && await accept(found).then(() => false, refused)) for (const r of found) if (await accept([r]).then(() => false, refused)) left.push(`${r.type} ${r.name}`)
  return left
}
const brief = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}...` : text)
export async function dnsThere(page: Page, zone: Zone): Promise<{ records: DnsNote[]; mail: boolean }> {
  const all = await cloudflare<Dns[]>(page.token, 'GET', `${dns(zone)}?per_page=100`) ?? []
  return { records: all.map(r => ({ type: r.type, name: r.name, value: brief([r.type === 'MX' && r.priority, r.content].filter(v => v !== undefined && v !== false).join(' ')) })), mail: all.some(r => r.type === 'MX') }
}

async function inTheWay(page: Page, zone: Zone, host: string) {
  const all = await cloudflare<Dns[]>(page.token, 'GET', `${dns(zone)}?${new URLSearchParams({ name: host, per_page: '100' })}`) ?? []
  return all.filter(r => r.name === host && LEADS.test(r.type) && !r.meta?.origin_worker_id && !r.meta?.read_only)
}
export async function keepNames(page: Page, zone: Zone, host: string): Promise<{ mail: boolean; server: string | null }> {
  const there = await inTheWay(page, zone, host), all = (filter: Record<string, string>) => cloudflare<Dns[]>(page.token, 'GET', `${dns(zone)}?${new URLSearchParams({ ...filter, per_page: '100' })}`).then(found => found ?? [])
  const led = there.length ? (await all({ content: host })).filter(r => !r.meta?.read_only && (r.type === 'MX' || (r.type === 'CNAME' && r.name !== `www.${host}`))) : []
  if (!led.length) return { mail: false, server: null }
  const name = `mail-server.${host}`, had = await all({ name }), same = (a: Dns, b: Dns) => a.type === b.type && a.content === b.content
  if (had.some(h => !there.some(t => same(t, h)))) throw new AppError(`Email or other names of ${host} lead to the website that is there now, and ${name} is used for something else. Rename that at Cloudflare first, then try again.`, { status: 409, code: 'mail_there' })
  const own = `mail.${host}`, ends = [host, name, ...led.filter(r => r.type === 'CNAME').map(r => r.name)], mail = (await all({ type: 'MX' })).some(r => ends.includes(r.content!)), server = mail && (await all({ name: own })).length ? own : null
  for (const r of there) if (!had.some(h => same(h, r))) await cloudflare(page.token, 'POST', dns(zone), { type: r.type, name, content: r.content, ttl: 1, proxied: false })
  for (const { id, type, name: of, priority, ttl = 1, proxied } of led) await cloudflare(page.token, 'PATCH', `${dns(zone)}/${id}`, { type, name: of, content: name, ttl, ...(priority !== undefined && { priority }), ...(type === 'CNAME' && { proxied: !!proxied }) })
  return { mail, server }
}
const HAS_WORKER = 100116, HAS_RECORDS = 100117
export async function attach(page: Page, zone: Zone, host: string, service: string, replace: boolean): Promise<string | null> {
  const [had] = await attachedTo(page.token, page.accountId, { hostname: host })
  if (had?.service === service) return null
  if (had && !replace && !(await isOurs(page, had.service))) return `${host} leads to your Worker "${had.service}" now`
  if (!had) {
    const there = await inTheWay(page, zone, host).catch(err => { if (!replace && err instanceof CloudflareError && err.kind === 'permission') return []; throw err })
    if (there.length && !replace) return somethingAt(host)
    for (const r of there) await orNull(cloudflare(page.token, 'DELETE', `${dns(zone)}/${r.id}`))
  }
  try {
    await cloudflare(page.token, 'PUT', `${workers(page.accountId)}/domains`, { hostname: host, service, zone_id: zone.id, zone_name: zone.name, enabled: true, previews_enabled: false, ...(had && { override_existing_origin: true }) })
    return null
  } catch (err) {
    if (err instanceof CloudflareError && err.kind === 'refused' && (err.number === HAS_RECORDS || err.number === HAS_WORKER || /dns|record/i.test(err.said))) return err.number === HAS_WORKER ? `${host} leads to another Worker of yours now` : somethingAt(host)
    throw err
  }
}
export async function detach(page: Page, hosts: string[]) {
  for (const hostname of hosts) {
    const found = await attachedTo(page.token, page.accountId, { hostname }), ours: typeof found = []
    for (const d of found) if (await isOurs(page, d.service)) ours.push(d)
    await letGo(page.token, page.accountId, ours)
  }
}
export const mayDns = async (page: Page) => {
  try {
    const [zone] = await cloudflare<Zone[]>(page.token, 'GET', `/zones?${new URLSearchParams({ 'account.id': page.accountId, per_page: '5' })}`) ?? []
    if (zone) await cloudflare(page.token, 'GET', `${dns(zone)}?per_page=1`)
    return true
  } catch (err) { if (err instanceof CloudflareError && (err.kind === 'permission' || err.kind === 'token')) return false; throw err }
}
