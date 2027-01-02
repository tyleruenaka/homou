import { and, eq, isNull } from 'drizzle-orm'
import type { DomainNews, DomainOffer, DomainOrder, DomainPerson, DomainRow, DomainState, DomainsView, DomainUse } from '../../shared/domains.ts'
import { db, domains, sites } from '../db/index.ts'
import { ownDomain } from '../lib/address.ts'
import { changed, currentActor, runAs } from '../lib/bus.ts'
import { AppError, needs, notFound } from '../lib/errors.ts'
import { normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setQuietly } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { onPush } from '../providers/cloud-hooks.ts'
import { publicPage, queuePush } from '../providers/cloud.ts'
import { attachedTo, CloudflareError, TOKEN_URL } from '../providers/cloud-setup.ts'
import { checkOffers, findOffers, links, mayBuy, orderBody, refusal, register, registration, setAutoRenew, statusOf, type Registration, type Status } from '../providers/registrar.ts'
import { answersAt, askAgain, attach, detach, dnsThere, forwardsAt, keepNames, LEADS, makeZone, mayDns, secure, somethingAt, startScan, takeOver, zoneById, zoneOf, type Home, type Page } from '../providers/site-hosting.ts'
import { notify } from './activity.ts'
import { splitAddress } from './registration-texts.ts'

type Row = typeof domains.$inferSelect
type News = Omit<DomainNews, 'at'>
const SECOND = 1_000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE

const all = () => db.select().from(domains).orderBy(domains.createdAt).all()
const byId = (id: string) => db.select().from(domains).where(eq(domains.id, id)).get()
const byHost = (host: string) => db.select().from(domains).where(eq(domains.host, host)).get()
const rowOf = (id: string) => byId(id) ?? (() => { throw notFound('Domain') })()
const pageNow = (): Page => publicPage() ?? (() => { throw needs('own_domain') })()
const siteFor = (id: string | null) => (id ? db.select({ id: sites.id, live: sites.live }).from(sites).where(and(eq(sites.id, id), isNull(sites.deletedAt))).get() : undefined)

export const resting = () => getSetting<Record<string, Home>>('sites_resting') ?? {}
export function rest(siteId: string, home: Home | null) { const { [siteId]: was, ...others } = resting(); if (was || home) setQuietly('sites_resting', home ? { ...others, [siteId]: home } : others) }
const siteAt = (worker: string) => { const away = resting(); return db.select({ id: sites.id, name: sites.name, live: sites.live }).from(sites).where(isNull(sites.deletedAt)).all().find(s => (s.live ?? away[s.id])?.worker === worker) }

const names = (row: Pick<Row, 'host' | 'www'>) => (row.www ? [`www.${row.host}`, row.host] : [row.host, `www.${row.host}`])
export const hostsOf = (siteId: string): string[] => all().filter(d => d.siteId === siteId && d.state?.state === 'on').map(d => names(d)[0])
export const forwards = (): Record<string, { to: string; keepPath: boolean }> => Object.fromEntries(all().flatMap(d => {
  const [main, other] = names(d)
  return d.siteId ? [[other, { to: `https://${main}`, keepPath: true }]] : d.forward ? [main, other].map(host => [host, { to: d.forward!, keepPath: d.keepPath }]) : []
}))
onPush('forwards', forwards)

const useOf = (row: Row): DomainUse => (row.siteId && siteFor(row.siteId) ? { kind: 'site', siteId: row.siteId } : row.forward ? { kind: 'forward', to: row.forward, keepPath: row.keepPath } : { kind: 'none' })
function shown(row: Row): DomainRow {
  const s = row.state
  return { id: row.id, host: row.host, use: useOf(row), www: row.www, state: s?.state ?? 'idle', text: s?.text ?? '', nameservers: s?.state === 'nameservers' ? s.nameservers ?? [] : [], bought: s?.bought ? { expiresAt: s.expiresAt ?? null, autoRenew: !!s.autoRenew } : null, inUse: s?.inUse ?? null, ...(s?.records?.length && { records: s.records }) }
}

let known: { token: string; at: number; dns: boolean; buy: boolean } | null = null
async function rights(page: Page): Promise<{ dns: boolean; buy: boolean }> {
  const before = known?.token === page.token ? known : null
  if (before && Date.now() - before.at < (before.dns && before.buy ? 10 * MINUTE : 3 * SECOND)) return before
  const [dns, buy] = await Promise.all([mayDns(page), mayBuy(page)]).catch(err => { if (err instanceof CloudflareError) return [before?.dns ?? true, before?.buy ?? true]; throw err })
  known = { token: page.token, at: Date.now(), dns, buy }
  return known
}
export async function domainsView(): Promise<DomainsView> {
  const page = publicPage(), able = page ? await rights(page) : { dns: false, buy: false }
  return { connected: !!page, rights: { dns: able.dns, buy: able.buy }, accountUrl: page && { ...links(page.accountId), token: TOKEN_URL }, domains: all().map(shown) }
}

const NAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/
const strip = (typed: string) => typed.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '')
function hostFrom(typed: string): string {
  const host = strip(typed)
  if (/[^\x20-\x7e]/.test(host)) throw new AppError('Cloudflare only takes domains with the letters a to z, numbers and dashes', { code: 'invalid' })
  if (!NAME.test(host)) throw new AppError('Type a domain such as example.com', { code: 'invalid' })
  return host
}

const asked = <T>(page: Page, job: Promise<T>) => job.catch(err => { throw err instanceof CloudflareError ? refusal(err, page.accountId) : err })
export async function searchDomains(typed: string): Promise<DomainOffer[]> {
  const page = pageNow(), q = strip(typed).slice(0, 100)
  if (!q) return []
  const exact = NAME.test(q) ? q : NAME.test(`${q.replace(/[^a-z0-9-]+/g, '')}.com`) ? `${q.replace(/[^a-z0-9-]+/g, '')}.com` : null
  const [first, ideas] = await asked(page, Promise.all([exact ? checkOffers(page, [exact]) : [], findOffers(page, q)]))
  return [...first, ...ideas.filter(o => o.name !== exact && o.free)]
}
export const checkDomains = (typed: string[]) => { const page = pageNow(); return asked(page, checkOffers(page, [...new Set(typed.map(hostFrom))].slice(0, 20))) }
export function domainPerson(): DomainPerson {
  const a = getAccount(), { street = '', suite = '', city = '', state = '', postal = '', addressCountry = '' } = splitAddress(a.address)
  return { name: a.ownerName, organization: a.businessName, email: a.ownerEmail, phone: normalizePhone(a.ownerPhone) ?? a.ownerPhone, street: [street, suite].filter(Boolean).join(', '), city, state, postal, country: addressCountry || 'US' }
}

const due = new Map<string, { state: DomainState; wait: number; at: number }>()
const WAIT: Record<DomainState, [first: number, most: number]> = { buying: [5 * SECOND, MINUTE], certificate: [10 * SECOND, 5 * MINUTE], nameservers: [10 * SECOND, 10 * MINUTE], confirm_email: [5 * MINUTE, HOUR], problem: [10 * MINUTE, 6 * HOUR], idle: [24 * HOUR, 24 * HOUR], on: [24 * HOUR, 24 * HOUR] }
function lookLater(id: string, state: DomainState) {
  const [first, most] = WAIT[state], last = due.get(id), wait = last?.state === state ? Math.min(last.wait * 2, most) : first
  due.set(id, { state, wait, at: Date.now() + wait })
}
const TELLS: Partial<Record<DomainState, (host: string) => string>> = { on: host => `${host} works now`, confirm_email: host => `Confirm your email for ${host}`, problem: host => `${host} needs you` }
function save(row: Row, news: News): Row {
  const was = row.state, state: DomainNews = { ...was, inUse: null, ...news, at: was?.state === news.state ? was.at : Date.now() }
  if (JSON.stringify(state) === JSON.stringify(was)) return row
  db.update(domains).set({ state }).where(eq(domains.id, row.id)).run()
  const title = was && was.state !== state.state && currentActor().actor === 'sync' && (state.state === 'nameservers' ? was.state === 'on' && `${row.host} does not lead to Cloudflare any more` : TELLS[state.state]?.(row.host))
  if (title) notify(title, { body: state.text, link: '/sites?tab=domains' })
  changed('domains', 'sites')
  return { ...row, state }
}

const WAITS = 'It is connected by itself as soon as the website is online.', SOON = 'Your website is offline. People who come here see that you will be back soon, and how to reach you.'
const READY = 'Cloudflare is getting the address ready. This usually takes a few minutes.'
const BUYING = 'Cloudflare is buying it. This usually takes less than a minute.'
const lacks = (right: string) => `Your Cloudflare token needs the permission "${right}". Edit it at Cloudflare under "API tokens": click the pencil next to the policy and tick it there. Then choose "Continue to summary" and "Update token". The token itself stays the same.`
const termsOf = (r: Registration | null | undefined) => (r ? { ...(r.expires_at && { expiresAt: Date.parse(r.expires_at) }), ...(r.auto_renew !== undefined && { autoRenew: r.auto_renew }) } : {})

async function afterOrder(row: Row, page: Page, status: Status | null): Promise<Row | null> {
  const wait = (state: DomainState, text: string) => { save(row, { state, text }); return null }
  if (!status) {
    const there = await registration(page, row.host)
    if (there) return save(row, { state: 'certificate', text: READY, bought: true, ...termsOf(there) })
    return Date.now() - (row.state?.at ?? 0) < 3 * MINUTE ? null : wait('problem', 'Cloudflare knows nothing about this order, so nothing was bought. You can try again.')
  }
  switch (status.state) {
    case 'succeeded': return save(row, { state: 'certificate', text: READY, bought: true, ...termsOf(status.context?.registration ?? await registration(page, row.host)) })
    case 'failed': return wait('problem', `It could not be bought, and you did not pay for it.${status.error?.message ? ` The answer was: ${status.error.message}` : ''} You can try again.`)
    case 'action_required': return wait('confirm_email', status.context?.action && !/email/.test(status.context.action) ? 'Cloudflare needs something from you before this goes on. Open your domains at Cloudflare to see what.' : `Open the email that went to ${status.context?.confirmation_sent_to ?? 'your address'} and click the link in it. After that it goes on by itself.`)
    case 'blocked': return wait('buying', 'Names with this ending can take a few hours. There is nothing for you to do.')
    default: return wait('buying', BUYING)
  }
}

async function ahead(given: Row, page: Page, byHand: boolean): Promise<void> {
  let row = given
  const [main, other] = names(row), replace = !!row.state?.replace
  if (row.order && !row.state?.bought) {
    const bought = await afterOrder(row, page, await statusOf(page, row.host))
    if (!bought) return
    row = bought
  }
  const say = (news: News) => { row = save(row, news) }, isBought = !!row.state?.bought
  let zone = (row.zoneId ? await zoneById(page, row.zoneId) : null) ?? await zoneOf(page, row.host)
  if (!zone) {
    if (isBought && Date.now() - row.state!.at < 2 * MINUTE) return
    if (isBought && !(await registration(page, row.host))) return say({ state: 'problem', text: `${row.host} is in another Cloudflare account. Connect that account again, or move the domain to this one.` })
    zone = await makeZone(page, row.host)
    if (!isBought) say({ state: 'nameservers', text: READY, copied: false })
  } else if (isBought && !row.zoneId) await secure(page, zone)
  if (row.zoneId !== zone.id) { db.update(domains).set({ zoneId: zone.id }).where(eq(domains.id, row.id)).run(); row = { ...row, zoneId: zone.id } }
  if (zone.status !== 'active') {
    if (isBought) return say({ state: 'certificate', text: 'It is yours. Cloudflare is getting it ready.' })
    if (row.state?.copied === false) { await startScan(page, zone); say({ ...row.state, state: 'nameservers', copied: true }) }
    else if (byHand) await askAgain(page, zone)
    const left = row.state?.copied ? await takeOver(page, zone) : [], { records, mail } = await dnsThere(page, zone)
    if (row.state?.copied && !records.length && Date.now() - row.state.at < MINUTE) return say({ state: 'nameservers', nameservers: [], text: 'One moment. The settings your domain has now are being copied first, so your email keeps working.' })
    const copied = left.length ? `These DNS records could not be copied, so add them at Cloudflare yourself first: ${left.join(', ')}.` : mail ? `${records.length} DNS records were found and copied. Cloudflare only finds the common ones, so compare them with the ones you have now, above all names with _domainkey (they keep your email out of spam) and names such as shop.${zone.name}. Add what is missing at Cloudflare before you change the nameservers.` : `No DNS records for email were found. If you get email at ${zone.name}, compare the records at Cloudflare with the ones you have now before you do this.`
    const taken = !replace && (row.siteId || row.forward) && [main, other].find(host => records.some(r => r.name === host && LEADS.test(r.type)))
    return say({ state: 'nameservers', nameservers: zone.name_servers ?? [], records, inUse: taken ? somethingAt(taken) : null, text: `Sign in where you bought ${zone.name}, and put these names in place of the nameservers there. It takes a few minutes, sometimes up to a day, and goes on here by itself. ${copied}` })
  }
  if (zone.name === row.host && row.state?.state !== 'certificate' && (await rights(page)).buy) {
    const there = await registration(page, row.host)
    if (there) row = save(row, { ...(row.state ?? { state: 'idle', text: '' }), bought: true, ...termsOf(there) })
  }
  const site = siteFor(row.siteId), live = site?.live ?? null
  if (!live && !row.forward) {
    const [there] = site ? await attachedTo(page.token, page.accountId, { hostname: main }) : [], shows = there && siteAt(there.service)
    return say({ state: 'idle', text: !site ? 'It is ready. Choose what it leads to.' : !shows ? WAITS : shows.id === site.id ? SOON : `This website is not online yet, so ${main} still shows "${shows.name}". It changes by itself as soon as you publish.` })
  }
  const blocked: Record<string, string> = {}
  for (const [host, service] of [[main, live ? live.worker : page.workerName], ...(zone.name === row.host ? [[other, page.workerName]] : [])]) {
    const kept = replace && host === row.host && await keepNames(page, zone, host)
    if (kept && kept.mail) notify(`Email at ${host} goes on`, { body: `It runs on your old web server, so keep that one. If a mail app uses ${host} as its server, ${kept.server ? `change that to ${kept.server}` : 'ask the company that has your email for another name'}.`, link: '/sites?tab=domains' })
    const what = await attach(page, zone, host, service, replace)
    if (what) blocked[host] = what
  }
  const inUse = blocked[main] ?? blocked[other] ?? null
  if (blocked[main]) return say({ state: 'problem', inUse, text: `${inUse}. Replace it, and ${row.host} leads to ${live ? 'your website' : row.forward} from then on. Email there keeps working.` })
  const works = row.state?.state === 'on' || (live ? await answersAt(main) : await forwardsAt(main, row.forward!))
  const late = row.state?.state === 'certificate' && Date.now() - row.state.at > HOUR
  say(works ? { state: 'on', inUse, replace: undefined, text: live ? 'It leads to your website.' : `It leads to ${row.forward}.` } : { state: 'certificate', inUse, text: late ? 'This is taking longer than usual. Cloudflare sometimes needs up to a day. There is nothing for you to do.' : READY })
}

const lines = new Map<string, Promise<unknown>>()
export function oneAtATime<T>(id: string, job: () => Promise<T>): Promise<T> {
  const next = (lines.get(id) ?? Promise.resolve()).catch(() => {}).then(job)
  lines.set(id, next)
  void next.catch(() => {}).finally(() => { if (lines.get(id) === next) lines.delete(id) })
  return next
}
const step = (id: string, { byHand = false } = {}) => oneAtATime(id, async () => {
  const row = byId(id), page = publicPage()
  if (!row || !page) return
  try { await ahead(row, page, byHand) } catch (err) {
    if (!(err instanceof AppError)) throw err
    if (err instanceof CloudflareError && ['offline', 'busy', 'token'].includes(err.kind)) { if (byHand) throw err; return }
    save(byId(id) ?? row, { ...(byId(id) ?? row).state, state: 'problem', text: err instanceof CloudflareError && err.kind === 'permission' ? lacks(err.said) : err.message })
  } finally { const now = byId(id); if (now) lookLater(id, now.state?.state ?? 'idle') }
})

const buying = new Set<string>()
const money = (cents: number | null, currency: string) => (cents === null ? 'not known' : new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100))
export async function buyDomain(input: DomainOrder): Promise<DomainRow> {
  if (currentActor().actor !== 'me') throw new AppError('A domain costs money, so only you can buy one, with your own click', { status: 403, code: 'by_hand' })
  const page = pageNow(), host = hostFrom(input.name), order: DomainOrder = { ...input, name: host, siteId: siteFor(input.siteId)?.id ?? null }, body = orderBody(order)
  if (byHost(host)?.state?.bought) return shown(byHost(host)!)
  if (buying.has(host)) throw new AppError('It is being bought right now', { status: 409, code: 'buying' })
  buying.add(host)
  try {
    const had = byHost(host)
    if (had?.order) {
      const status = await asked(page, statusOf(page, host))
      if (status ? status.state !== 'failed' : had.state?.state === 'buying' || await asked(page, registration(page, host))) { await step(had.id, { byHand: true }); return shown(rowOf(had.id)) }
    }
    const [offer] = await asked(page, checkOffers(page, [host]))
    if (!offer.free) throw new AppError(offer.why === 'Taken' ? `Somebody else has ${host} already. Pick another one.` : `${host} cannot be bought here. ${offer.why}.`, { status: 409, code: 'taken', data: offer })
    if (offer.firstCents !== order.firstCents || offer.renewCents !== order.renewCents || offer.currency !== order.currency) throw new AppError(`The price of ${host} has changed. It is ${money(offer.firstCents, offer.currency)} now, and then ${money(offer.renewCents, offer.currency)} a year.`, { status: 409, code: 'price_changed', data: offer })
    const state: DomainNews = { state: 'buying', text: BUYING, at: Date.now() }, values = { order, siteId: order.siteId ?? had?.siteId ?? null, state }
    const row = had ? db.update(domains).set(values).where(eq(domains.id, had.id)).returning().get() : db.insert(domains).values({ host, www: false, keepPath: true, ...values }).returning().get()
    lookLater(row.id, 'buying')
    queuePush()
    changed('domains')
    try { await afterOrder(row, page, await register(page, body)) } catch (err) {
      if (!(err instanceof CloudflareError)) throw err
      if (err.kind === 'offline' || err.answer >= 500) return shown(rowOf(row.id))
      const why = refusal(err, page.accountId)
      if (had) save(row, { ...state, state: 'problem', text: why.message })
      else { db.delete(domains).where(eq(domains.id, row.id)).run(); changed('domains') }
      throw why
    }
    const now = rowOf(row.id)
    if (now.state!.bought) await step(row.id)
    else lookLater(row.id, now.state!.state)
    return shown(rowOf(row.id))
  } finally { buying.delete(host) }
}

const notOurs = (host: string) => { const own = ownDomain(); if (own && [host, `www.${host}`].includes(own)) throw new AppError(`Your CRM itself is at ${own}. Use another domain, or a name in front of it such as site.${host}.`, { status: 409, code: 'own_crm' }) }
export async function addDomain(typed: string): Promise<DomainRow> {
  pageNow()
  const host = hostFrom(typed), had = byHost(host)
  if (had) return shown(had)
  const { id } = db.insert(domains).values({ host, www: false, keepPath: true }).returning().get()
  await step(id, { byHand: true }).catch(err => { db.delete(domains).where(eq(domains.id, id)).run(); throw err })
  const row = rowOf(id)
  if (!row.zoneId) { db.delete(domains).where(eq(domains.id, id)).run(); changed('domains'); throw new AppError(row.state?.text ?? 'Cloudflare did not take this domain. Try again in a few minutes.', { status: 409, code: 'not_added' }) }
  return shown(row)
}

function target(row: Row, to: string): string {
  const typed = to.trim(), full = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`
  if (!URL.canParse(full) || !new URL(full).hostname.includes('.')) throw new AppError('Type a web address such as example.com/shop', { code: 'invalid' })
  const others = all().filter(d => d.id !== row.id), first = new URL(full).hostname
  for (let at = first, hops = 0; at && hops <= others.length; hops++) {
    if (names(row).includes(at)) throw new AppError(hops ? `${strip(first)} leads back to ${row.host}, so nobody would ever arrive. Pick another address.` : 'A domain cannot lead to itself', { code: 'invalid' })
    const next = others.find(d => !d.siteId && names(d).includes(at))?.forward
    at = next ? new URL(next).hostname : ''
  }
  return new URL(full).href.replace(/\/$/, '')
}
export async function changeDomain(id: string, { use, www, autoRenew, replace = false }: { use?: DomainUse; www?: boolean; autoRenew?: boolean; replace?: boolean }): Promise<DomainRow> {
  const page = pageNow(), row = rowOf(id)
  if (autoRenew !== undefined && autoRenew !== row.state?.autoRenew) {
    if (!row.state?.bought) throw new AppError(`${row.host} was not bought at Cloudflare. Change this where you bought it.`, { code: 'elsewhere' })
    await asked(page, setAutoRenew(page, row.host, autoRenew))
    save(row, { ...row.state, autoRenew })
  }
  if (use === undefined && www === undefined && !replace) return shown(rowOf(id))
  if (use && use.kind !== 'none') notOurs(row.host)
  if (use?.kind === 'site' && !siteFor(use.siteId)) throw notFound('Website')
  const next = { siteId: use ? (use.kind === 'site' ? use.siteId : null) : row.siteId, forward: use ? (use.kind === 'forward' ? target(row, use.to) : null) : row.forward, keepPath: use?.kind === 'forward' ? use.keepPath : row.keepPath, www: www ?? row.www }
  const isOther = next.siteId !== row.siteId || next.forward !== row.forward || next.www !== row.www, state = rowOf(id).state
  db.update(domains).set({ ...next, ...(isOther && state?.state === 'on' && { state: { ...state, state: 'certificate' as const, text: READY, at: Date.now() } }) }).where(eq(domains.id, id)).run()
  if (use?.kind === 'none') await asked(page, detach(page, names(row)))
  const now = rowOf(id).state
  if (now && (replace || use?.kind === 'none')) save(rowOf(id), { ...now, replace: replace || undefined })
  queuePush()
  changed('domains', 'sites')
  await step(id, { byHand: true })
  return shown(rowOf(id))
}
export async function lookAtDomain(id: string): Promise<DomainRow> {
  rowOf(id)
  pageNow()
  due.delete(id)
  await step(id, { byHand: true })
  return shown(rowOf(id))
}
export async function forgetDomain(id: string) {
  const row = rowOf(id), page = publicPage()
  if (row.order && !row.state?.bought && ['buying', 'confirm_email'].includes(row.state?.state ?? '')) throw new AppError(`${row.host} is being bought right now. Wait until that is done.`, { status: 409, code: 'buying' })
  if (page) await asked(page, detach(page, names(row)))
  else if (row.state?.state === 'on') throw needs('own_domain')
  db.delete(domains).where(eq(domains.id, id)).run()
  due.delete(id)
  queuePush()
  changed('domains', 'sites')
}

export async function connectDomains(siteId: string, isNew: boolean) { for (const row of all()) if (row.siteId === siteId && (isNew || row.state?.state !== 'on')) await step(row.id) }
export async function looseDomains(siteId: string, page: Page) {
  for (const row of all()) if (row.siteId === siteId && row.zoneId && ['on', 'certificate', 'problem'].includes(row.state?.state ?? '')) await oneAtATime(row.id, async () => {
    await detach(page, names(row))
    save(row, { ...row.state, state: 'idle', text: WAITS })
  })
}
export const lookSoon = () => { for (const row of all()) if (row.siteId && row.state?.state === 'idle') due.delete(row.id) }
let seen = ''
export async function followDomains() {
  const page = publicPage()
  if (!page) return
  const here = `${page.accountId} ${page.workerId}`
  if (seen && seen !== here) due.clear()
  seen = here
  for (const row of all()) if ((due.get(row.id)?.at ?? 0) <= Date.now()) await runAs({ actor: 'sync', by: null, depth: 0 }, () => step(row.id))
}
export const startDomains = () => every(5 * SECOND, 'domains', followDomains, { quiet: true })()
