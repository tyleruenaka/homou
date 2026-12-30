import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { buildPage, type Built } from '../../cloud/build.ts'
import { liveCalendar, onPush, receivers, sources, type Pulled } from './cloud-hooks.ts'
import type { CloudStatus } from '../../shared/booking.ts'
import type { EmailSend } from '../../shared/campaigns.ts'
import { whenFree } from '../../shared/host.ts'
import { contacts, db, emailSends, sites } from '../db/index.ts'
import { ownDomain, teamAddress } from '../lib/address.ts'
import { changed, onEvent, runAs, tabsOpen } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, needs } from '../lib/errors.ts'
import { otherKey } from '../lib/keys.ts'
import { getAccount, getSetting, removeSetting, setSecret, setSetting } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { setDnd } from '../services/contacts.ts'
import { noteEvent } from '../services/email-log.ts'
import { judge, SETTLED, type Hit } from './cloud-judge.ts'
import { askPage, CloudflareError, findAccount, newKeys, PageError, preparePlace, takeDown, timing, TOKEN_URL, upload, type Keys, type Place } from './cloud-setup.ts'

export { onPulled, onPush, type Pulled } from './cloud-hooks.ts'

/**
 * Without a token nothing new uses the page. As long as there is an address it is still online, for the links in emails
 * that are out already, and what happens there is still collected.
 */
type State = Keys & Partial<Place> & { token?: string; /** The version that is online. */ hash?: string; /** The first time the address answered. */ liveAt?: number; /** See setWorkerSecret. */ secrets?: Record<string, string> }
type Online = Keys & Place & Pick<State, 'token' | 'hash' | 'liveAt' | 'secrets'>
const state = () => getSetting<State>('cloud')
const online = () => { const s = state(); return s?.url ? s as Online : null }
const patch = (p: Partial<State>) => setSecret('cloud', { ...state(), ...p })

let built: Built | undefined
const shipped = () => (built ??= buildPage())
const HOUR = 3_600_000
const live = { lastSyncAt: null as number | null, triedAt: 0, failures: 0, /** Why it cannot be reached. */ problem: null as string | null, /** Something that was collected could not be saved here. */ stuck: false, installProblem: null as string | null, needsToken: false, installTriedAt: { update: 0, repair: 0 }, pushed: new Map<string, string>(), recent: [] as Hit[] }
const forget = () => Object.assign(live, { failures: 0, problem: null, stuck: false, installProblem: null, needsToken: false, installTriedAt: { update: 0, repair: 0 }, pushed: new Map(), recent: [] })

/** The public page on Cloudflare, without a slash at the end. Null while it is not connected or not answering for the first time yet. */
export const ownUrl = (): string | null => { const s = online(); return s?.token && s.liveAt ? s.url : null }
/** The same, or the page of the computer that does the sending. */
export const cloudUrl = (): string | null => { const reach = duty.mine() ? null : duty.reach(); return reach ? reach.page : ownUrl() }
/** For links customers see. Once the CRM runs online under a domain of its own, everything has that one address, and it leads on to the page (host/online.ts). */
export const customerAddress = () => (process.env.CRM_HOST && ownUrl() && ownDomain() ? teamAddress() : cloudUrl())
export const cloudReady = () => cloudUrl() !== null
/** Where the page is and its keys, for "Test it" in the settings. Null while it is not connected. */
export const publicPage = () => { const s = online(); return s?.token ? { ...s, token: s.token } : null }
export const signKey = () => state()?.signKey ?? null

export function cloudStatus(): CloudStatus {
  const s = state()
  const starting = !!s?.token && !s.liveAt
  const problem = !s?.token ? null : live.installProblem ?? (starting ? null : live.problem ?? (live.stuck ? 'Something that happened on your page could not be saved here yet. It is kept there and tried again by itself.' : null))
  return { connected: !!s?.token, url: s?.url ?? null, lastSyncAt: live.lastSyncAt, problem, needsToken: !!s?.token && live.needsToken, starting, version: s?.hash ?? null, tokenUrl: TOKEN_URL, calendarLive: liveCalendar.on() }
}

// ---- Collecting what happened ----

const isHit = (e: Pulled) => e.kind === 'open' || e.kind === 'click'
/** Saves everything new, then lets go of it on the page. In that order, so a crash in between can only bring it again. Returns whether all of it could be saved. */
async function collect(s: Online) {
  const got: Pulled[] = []
  let ahead = 0
  for (let more = true; more;) {
    const answer = await askPage<{ now: number; events: Pulled[]; more: boolean }>(s, s, `/sync/pull?after=${got.at(-1)?.n ?? 0}`)
    got.push(...answer.events)
    more = answer.more
    ahead = Date.now() - answer.now
  }
  // Saved here, but the page was never told.
  const done = new Set(getSetting<number[]>('cloud_done') ?? [])
  const fresh = got.filter(e => !done.has(e.n)), here = Date.now() - ahead
  // A clock that is off would make every email look opened too soon or too late.
  const at = (e: Pulled) => (Math.abs(ahead) > 5_000 ? e.at + ahead : e.at)

  const emails = new Map<string, EmailSend | undefined>()
  const emailOf = (token: string) => { if (!emails.has(token)) emails.set(token, db.select().from(emailSends).where(eq(emailSends.token, token)).get()); return emails.get(token) }
  const hits = fresh.filter(isHit).map((e): Hit => ({ link: undefined, ua: '', net: '', ...e.data, n: e.n, kind: e.kind, token: e.token, at: at(e) }))
  const known = new Set(hits.map(h => h.n))
  live.recent = live.recent.filter(h => !known.has(h.n) && Date.now() - h.at < 120_000)
  const verdicts = judge([...live.recent, ...hits], token => { const send = emailOf(token); return send && { sentAt: send.sentAt, links: send.links.length } })
  live.recent.push(...hits)

  let allSaved = true
  for (const e of fresh) {
    // What just happened may be the start of a scanner's burst, so it waits for the next round.
    if (isHit(e) && here - e.at < SETTLED) continue
    try {
      await runAs({ actor: 'contact', depth: 0 }, async () => {
        if (isHit(e) || e.kind === 'unsubscribe') {
          const send = emailOf(e.token), reason = verdicts.get(e.n)
          if (send) noteEvent(send.messageId, { type: e.kind as 'open', at: at(e), machine: !!reason, detail: reason ?? undefined, url: e.data.link === undefined ? undefined : send.links[e.data.link], ref: `cloud:${s.databaseId}:${e.n}` })
        } else {
          const receive = receivers.get(e.kind)
          if (!receive) throw new Error(`nothing here takes "${e.kind}"`)
          await receive({ ...e, at: at(e) })
        }
      })
      done.add(e.n)
      // The same email event is never stored twice, so only the others need this straight away.
      if (!isHit(e)) setSetting('cloud_done', [...done])
    } catch (err) {
      allSaved = false
      console.error(`[public page] could not save ${e.kind} ${e.n}:`, err instanceof Error ? err.message : err)
    }
  }
  if (done.size) {
    setSetting('cloud_done', [...done])
    await askPage(s, s, '/sync/ack', { ns: [...done] })
    removeSetting('cloud_done')
  }
  return allSaved
}

const PART = 900_000
/** Sends only what is different from last time. */
async function push(s: Online) {
  const news = new Map<string, string>()
  for (const [key, make] of sources) try {
    const value = JSON.stringify(make() ?? null)
    if (live.pushed.get(key) !== value) news.set(key, value)
  } catch (err) { console.error(`[public page] could not prepare "${key}":`, err instanceof Error ? err.message : err) }
  const parts: [string, string][][] = []
  let room = 0
  for (const entry of news) {
    const size = entry[0].length + entry[1].length + 10
    if (size > room) { parts.push([]); room = PART }
    parts.at(-1)!.push(entry)
    room -= size
  }
  for (const part of parts) {
    await askPage(s, s, '/sync/push', { config: Object.fromEntries(part.map(([key, value]) => [key, JSON.parse(value)])) })
    for (const [key, value] of part) live.pushed.set(key, value)
  }
}

/** The name people see on the unsubscribe page. */
onPush('page', () => ({ name: getAccount().businessName || getAccount().ownerName }))

// ---- Keeping it online ----

const wish = () => (getAccount().businessName || getAccount().ownerName).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/-(llc|inc|ltd|gmbh|corp|co)-?$/, '').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '')
async function install(token: string, account: { id: string; name: string }) {
  const before = state(), { isNew, ...place } = await preparePlace(token, account, wish(), before ?? undefined)
  const keys: Keys = before?.signKey ? { signKey: before.signKey, syncKey: before.syncKey } : newKeys()
  await upload(token, place, keys, shipped(), before?.secrets)
  // Another database counts from one again.
  if (before?.databaseId !== place.databaseId) removeSetting('cloud_done')
  live.pushed.clear()
  setSecret('cloud', { ...keys, ...place, token, secrets: before?.secrets, hash: shipped().hash, liveAt: before?.url === place.url ? before.liveAt : undefined })
  return isNew
}
/** Gives the page a secret of its own, which it reads as env[name]. Null takes it away. It is kept here too, because every upload has to bring it along. */
export async function setWorkerSecret(name: string, value: string | null) {
  const s = online()
  if (!s?.token) throw needs('cloud')
  const { [name]: _, ...others } = s.secrets ?? {}, secrets = value === null ? others : { ...others, [name]: value }
  await upload(s.token, s, s, shipped(), secrets)
  patch({ secrets, hash: shipped().hash })
}
export const hasWorkerSecret = (name: string) => !!online()?.token && !!state()?.secrets?.[name]
/** Puts a newer page up or the lost one back, with the saved token. Whatever is there keeps working when this fails. */
async function reinstall(s: Online, why: 'update' | 'repair') {
  if (!s.token || Date.now() - live.installTriedAt[why] < HOUR) return
  live.installTriedAt[why] = Date.now()
  try {
    await install(s.token, { id: s.accountId, name: s.accountName })
    Object.assign(live, { installProblem: null, needsToken: false })
  } catch (err) {
    if (err instanceof CloudflareError && err.kind === 'offline') { live.installTriedAt[why] = 0; return }
    console.error('[public page] could not update:', (err as Error).message)
    live.needsToken = err instanceof CloudflareError && (err.kind === 'token' || err.kind === 'permission')
    live.installProblem = live.needsToken ? 'Cloudflare does not accept the saved token any more, so your page cannot be updated. Paste a new one.' : `Your page could not be updated. ${(err as Error).message}`
  }
}

const pageProblem = (status: number) => status === 0 ? 'Could not reach your address at Cloudflare. Check your internet connection. Nothing is lost, it is collected as soon as you are back.'
  : status === 429 ? `Cloudflare's free limit for today is used up. It starts again ${whenFree()}, and nothing costs money.`
  : status === 401 || status === 404 ? 'Your address at Cloudflare is not there any more. The CRM puts it back by itself.' : 'Your address at Cloudflare has a problem right now. Nothing is lost, and the CRM keeps trying.'

async function check() {
  const s = online()
  if (!s) return
  live.triedAt = Date.now()
  try {
    if (s.token && s.hash !== shipped().hash) await reinstall(s, 'update')
    live.stuck = !(await collect(online() ?? s))
    await push(online() ?? s)
    live.failures = 0
    live.problem = null
    live.lastSyncAt = Date.now()
    // It works, and there is nothing newer to put up, so an earlier try that failed does not matter any more.
    if (online()?.hash === shipped().hash) Object.assign(live, { installProblem: null, needsToken: false })
    if (!online()?.liveAt && online()) patch({ liveAt: Date.now() })
  } catch (err) {
    if (!(err instanceof PageError)) throw err
    live.failures++
    // One missed check, like right after the Mac wakes up, is not worth a warning.
    if (live.failures > 1 || err.status) live.problem = pageProblem(err.status)
    // Deleted by hand at Cloudflare, or its database was.
    if (s.liveAt && (err.status === 401 || err.status === 404 || (err.status === 500 && live.failures > 2))) await reinstall(s, 'repair')
  }
  changed('cloud')
}
let checking: Promise<void> | null = null, next: Promise<void> | null = null
/** Always a check that starts after the call. One that is running may already be past what the caller is waiting for, so everyone who asks meanwhile shares the next one. */
export function checkCloud(): Promise<void> {
  if (!checking) return (checking = check().finally(() => { checking = null }))
  return (next ??= checking.catch(() => {}).then(() => { next = null; return checkCloud() }))
}

let soon: NodeJS.Timeout | undefined
/** Something the public page shows has changed, so it is sent there within seconds. */
export function queuePush() {
  soon ??= setTimeout(() => {
    soon = undefined
    if (online() && duty.mine()) checkCloud().catch(err => console.error('[public page]', err))
  }, timing.push).unref()
}

function isDue() {
  const s = online()
  if (!s) return false
  const wait = s.token && !s.liveAt ? 10_000 : live.failures ? Math.min(15_000 * 4 ** (live.failures - 1), 600_000) : tabsOpen() ? 60_000 : 300_000
  return Date.now() - live.triedAt >= wait
}
export function startCloud() {
  onEvent(e => {
    if (e.type !== 'email.unsubscribed' || !e.contactId || !db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, e.contactId)).get()) return
    setDnd(e.contactId, { email: true }, 'Unsubscribed. Emails turned off')
  })
  // Checked often but run rarely, so waking the Mac up catches up within seconds.
  void every(5_000, 'public page', () => (isDue() ? checkCloud() : undefined), { quiet: true })()
}

// ---- Connecting ----

export async function connectCloud(input: string, accountId?: string) {
  // Cloudflare shows the token twice, the second time inside a command.
  const token = /Bearer\s+([\w-]{20,})/i.exec(input)?.[1] ?? input.trim()
  const other = otherKey(token, 'a Cloudflare token', 'a Cloudflare Global API Key'), short = /^cf(?:ut|at)_(\w*)$/.exec(token)
  // Until 2026 the Global API Key was 37 digits and letters a to f, and tokens were 40 of anything.
  if (/^cfk_/.test(token) || /^[0-9a-f]{37}$/.test(token)) throw new AppError('That is your Global API Key, which can do everything in your Cloudflare account. The CRM only takes a token with the few rights it needs. The link makes one.', { code: 'invalid' })
  if (short && short[1].length < 40) throw new AppError('That is only the first part of the token. Copy all of it.', { code: 'invalid' })
  if (other || !/^[\w-]{20,}$/.test(token)) throw new AppError(other ? `${other} The one from Cloudflare starts with cfut_.` : 'That does not look like a Cloudflare token. It is one long word of letters and numbers.', { code: 'invalid' })
  const account = await findAccount(token, accountId ?? state()?.accountId), before = online()
  // Moving to another account is fine, but not by accident: the links in emails that are out lead to the page that is there now.
  if (before && !accountId && before.accountId !== account.id) throw new AppError(`This token is for another Cloudflare account. Your page is in "${before.accountName}", and emails you already sent lead there. Paste a token from that account, or make a new page in this one:`, { status: 409, code: 'which_account', data: [account] })
  forget()
  // A brand-new address needs a moment. Asking too early would make this computer remember that it does not exist.
  if (await install(token, account)) await sleep(timing.look * 3)
  for (let look = 0; look < timing.looks; look++) {
    await checkCloud()
    if (cloudReady()) break
    await sleep(timing.look)
  }
  changed('cloud', 'domains')
  return cloudStatus()
}

/** The page itself stays unless `remove` is set, because emails that are out already point at it. */
export async function disconnectCloud(remove: boolean) {
  const s = online()
  if (!s) return cloudStatus()
  if (!remove) patch({ token: undefined })
  else {
    if (!s.token) throw new AppError('Connect again first. The CRM needs a token to take the page down.', { status: 409, code: 'not_connected' })
    const site = db.select({ name: sites.name }).from(sites).where(and(isNotNull(sites.live), isNull(sites.deletedAt))).get()
    if (site) throw new AppError(`Your website "${site.name}" is online and needs this page for its forms. Take the website offline first, or disconnect without taking the page down.`, { status: 409, code: 'in_use' })
    await checkCloud().catch(() => {})
    await takeDown(s.token, s).catch(err => {
      if (err instanceof CloudflareError && (err.kind === 'token' || err.kind === 'permission')) throw new AppError(`Cloudflare does not accept the saved token any more. Disconnect without taking the page down, then delete the Worker "${s.workerName}" in Cloudflare.`, { status: 502, code: 'cloudflare_token' })
      throw err
    })
    // The signature is kept: with it, old links work again if the page ever comes back.
    setSecret('cloud', { signKey: s.signKey, syncKey: s.syncKey })
    removeSetting('cloud_done')
    live.lastSyncAt = null
  }
  forget()
  changed('cloud', 'domains')
  return cloudStatus()
}
