import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, gte, isNotNull, lt, ne } from 'drizzle-orm'
import { isOwn } from '../../shared/campaigns.ts'
import { MY_ACCOUNT } from '../../shared/connections.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { db, mailboxes, settings } from '../db/index.ts'
import { forHere, teamAddress } from '../lib/address.ts'
import { changed, currentActor, runAs } from '../lib/bus.ts'
import { AppError, notConnected } from '../lib/errors.ts'
import { usedElsewhere } from '../lib/inside.ts'
import { PORT } from '../lib/paths.ts'
import { getSetting, removeSetting, setQuietly, setSecret, setSetting } from '../lib/settings.ts'
import { notify } from '../services/activity.ts'
import { alone, memberOf } from '../services/members.ts'
import { fingerprint } from '../services/sign-in.ts'
import type { GoogleAppView, SignInView } from '../../shared/views.ts'

/** Where Google sends the browser back to. The owner enters exactly this in their Google app. */
export const REDIRECT_URI = `http://localhost:${PORT}/api/google/callback`
/** The same for whoever opens the CRM from another computer. The owner enters this one there too, once. Null while nobody can. */
export const teamRedirect = () => { const at = teamAddress(); return at && `${new URL(at).origin}/api/google/callback` }
/** Where a sign-in was begun: `door` as in lib/door.ts, and `browser`, a secret only that browser has, so nobody can have a colleague finish theirs. */
export type Began = { door: 'home' | 'team'; browser?: string }
export const redirectFor = (door: Began['door']) => (door === 'team' && teamRedirect()) || REDIRECT_URI
const scope = (name: string) => `https://www.googleapis.com/auth/${name}`
const GMAIL = scope('gmail.modify'), EVENTS = scope('calendar.events')
/** Lets the CRM list the other calendars. Without it only the main one shows. */
export const CALENDAR_LIST = scope('calendar.calendarlist.readonly')
/** An account that only sends and receives email is asked for nothing but Gmail. */
const scopesFor = (calendar: boolean) => (calendar ? [GMAIL, EVENTS, CALENDAR_LIST] : [GMAIL])

export const urls = {
  signIn: 'https://accounts.google.com/o/oauth2/v2/auth',
  oauth: 'https://oauth2.googleapis.com',
  gmail: 'https://gmail.googleapis.com/gmail/v1/users/me',
  gmailUpload: 'https://gmail.googleapis.com/upload/gmail/v1/users/me',
  calendar: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
  calendars: 'https://www.googleapis.com/calendar/v3/calendars',
  calendarList: 'https://www.googleapis.com/calendar/v3/users/me/calendarList',
}
export const timing = { retryMs: 500, requestMs: 30_000, sendMs: 120_000, lookupMs: 2_000, paceMs: 250, minuteMs: 60_000 }
/** Tests only: sends every Google call to a stand-in on this machine and shortens the waits. */
export function pointAtFakeGoogle(base: string, faster: Partial<typeof timing> = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('The stand-in must run on this machine')
  Object.assign(urls, { signIn: `${base}/auth`, oauth: base, gmail: `${base}/gmail`, gmailUpload: `${base}/upload`, calendar: `${base}/calendar`, calendars: `${base}/calendars`, calendarList: `${base}/calendarList` })
  Object.assign(timing, { minuteMs: 0 }, faster)
}

export type ProblemCode = 'denied' | 'admin' | 'internal' | 'personal' | 'address' | 'browser' | 'expired' | 'unticked' | 'wrong_secret' | 'wrong_account' | 'gmail_off' | 'calendar_off' | 'sign_in' | 'offline' | 'busy' | 'failed' | 'taken' | 'elsewhere'
/** Google's own names for why it does not let someone in. */
const REFUSALS: Record<string, ProblemCode> = {
  access_denied: 'denied', admin_policy_enforced: 'admin', access_not_configured: 'admin', org_internal: 'internal', client_user_mismatch: 'personal', redirect_uri_mismatch: 'address', disallowed_useragent: 'browser',
}
export type GoogleState = {
  /** The client ID it signed in with. A sign-in only works with the one it was made for. */
  signedWith: string | null
  /** Google ends this sign-in by itself then, because the app is not published yet. */
  endsAt: number | null
  /** When somebody last signed in, so a sign-in that ends after exactly a week can be told from others. */
  signedInAt?: number
  /** What Google was given permission for. */
  scopes: string[]
  email: string | null
  /** The address plus every "send as" address, so mail to yourself can be told apart. */
  ownAddresses: string[]
  connectedAt: number
  problem: ProblemCode | null
  syncMail: boolean
  newContactsFromMail: boolean
  /** Just connected, and nobody has said yet whose emails come in. Until then only those of people who are here. */
  asksWhose: boolean
  /** When the answer was everybody. What strangers wrote between connecting and that is older mail. */
  answeredAt: number
  /** It stood with the inboxes of the business before its calendar was switched on or it became the main one. */
  shared: boolean
  /** Its calendar counts too. */
  syncCalendar: boolean
  /** These two are kept with the main one, and count for every account. */
  signatureFromCrm: boolean
  inviteGuests: boolean
  /** Where Gmail's change list was last read up to. */
  historyId: string | null
  mailCheckedAt: number
  /** The last contact, by when they were added, whose older mail was brought in. */
  historyDoneTo: [createdAt: number, id: string]
  /** Older mail from people who are not in the CRM: how many days of it were asked for, and how far it is in. */
  imported: { days: number; at: number } | null
  /** Mail that arrived unread, to keep "read" the same in both places. */
  unreadIds: string[]
  /** Marked as unread here, and Gmail has to hear of it. */
  toUnread: string[]
  calendarToken: string | null
  calendarReadAt: number
  /** Appointment changes Google has not been told about yet. Google does not email the guests about a `quiet` one, and does about a `tell` one, whatever is set. `calendar`: the google_calendars row a deleted event was in. */
  outbox: { key: string; id: string; deletedEventId?: string; calendar?: string; quiet?: boolean; tell?: boolean; /** It happens somewhere else now, whatever Google has. */ place?: boolean }[]
}
const CLEAN: GoogleState = {
  signedWith: null, endsAt: null, scopes: [], email: null, ownAddresses: [], connectedAt: 0, problem: null,
  syncMail: true, newContactsFromMail: false, asksWhose: false, answeredAt: 0, shared: false, syncCalendar: true, signatureFromCrm: true, inviteGuests: false,
  historyId: null, mailCheckedAt: 0, historyDoneTo: [0, ''], imported: null, unreadIds: [], toUnread: [], calendarToken: null, calendarReadAt: 0, outbox: [],
}

/** Runs fn for one connected Google account. Everything below reads and changes only that account. "main" is the first one that came with a calendar. */
const account = new AsyncLocalStorage<string>()
export const MAIN = 'main'
export const inAccount = <T>(id: string, fn: () => T): T => account.run(id, fn)
export const currentAccount = () => account.getStore() ?? MAIN
const mine = (name: string) => (currentAccount() === MAIN ? name : `${name}:${currentAccount()}`)
/** Every connected account, the main one first. */
export const accountIds = (): string[] => db.select({ key: settings.key }).from(settings).where(and(gte(settings.key, 'google_tokens'), lt(settings.key, 'google_tokent'))).all()
  .map(row => row.key.split(':')[1] ?? MAIN).sort((a, b) => Number(b === MAIN) - Number(a === MAIN))

export const state = (): GoogleState => ({ ...CLEAN, ...(currentAccount() !== MAIN && { syncCalendar: false }), ...getSetting<Partial<GoogleState>>(mine('google')) })
/** How far it has read. Saved several times a minute. */
const PLACE: (keyof GoogleState)[] = ['historyId', 'mailCheckedAt', 'calendarToken', 'calendarReadAt', 'unreadIds', 'toUnread']
export function patchState(patch: Partial<GoogleState>) {
  if ((Object.keys(patch) as (keyof GoogleState)[]).every(k => PLACE.includes(k))) return setQuietly(mine('google'), { ...state(), ...patch })
  setSetting(mine('google'), { ...state(), ...patch })
  changed('google', 'mailboxes', ...('problem' in patch ? ['me'] : []))
}

type Tokens = { refreshToken: string; accessToken: string; expiresAt: number }
const tokens = () => getSetting<Tokens>(mine('google_tokens'))
export const isConnected = () => tokens() != null
/** Mailboxes that belong to a teammate and not to the first person. They are never the main one. */
export const teammates = () => new Set(db.select({ id: mailboxes.id }).from(mailboxes).where(and(isNotNull(mailboxes.memberId), ne(mailboxes.memberId, FIRST_ID))).all().map(m => m.id))
/** The account everyday email goes out from: the one that was chosen, or else the first. */
export function mainAccount(): string {
  const others = teammates(), ids = accountIds().filter(id => !others.has(id)), chosen = getSetting<string>('main_account')
  if (chosen && ids.includes(chosen)) return chosen
  return ids.includes(MAIN) || !ids.length ? MAIN : ids.reduce((a, b) => (inAccount(b, state).connectedAt < inAccount(a, state).connectedAt ? b : a))
}
/** Whether Google lets the CRM into the calendar of the current account. Old sign-ins did not note what was allowed, but then it always was. */
export const calendarAllowed = () => { const { scopes } = state(); return isConnected() && (scopes.length ? scopes.includes(EVENTS) : currentAccount() === MAIN) }
export const usesCalendar = () => calendarAllowed() && state().syncCalendar
/** The accounts whose calendar counts. */
export const calendarAccounts = () => accountIds().filter(id => inAccount(id, usesCalendar))

// ---- The Google app ----

/** Made by the owner at Google, once, for every account. `personal`: it only lets in the account that made it. The rest is what is known to be right at Google. */
type SavedApp = { clientId: string; personal?: boolean; address?: boolean; /** The address for other computers that Google knows. */ team?: string; apis?: boolean; published?: boolean }
type App = SavedApp & { secret: string | null }
const APP = 'google_app', APP_SECRET = 'google_app_secret', OLD_APPS = 'google_old_apps', FIRST_SECRET = 'google_secret'
/** Older copies of the CRM had one app for the main account, which was personal, and another one for the mailboxes. */
const firstId = () => (getSetting(FIRST_SECRET) != null || inAccount(MAIN, isConnected) ? getSetting<{ clientId?: string }>('google')?.clientId : undefined)
/** The one in use, then those that some accounts are still signed in with. */
function apps(): App[] {
  const now = getSetting<SavedApp>(APP), first = firstId()
  return [
    ...(now ? [{ ...now, secret: getSetting<string>(APP_SECRET) }] : []), ...(first ? [{ clientId: first, personal: true, secret: getSetting<string>(FIRST_SECRET) }] : []),
    ...Object.entries(getSetting<Record<string, string>>(OLD_APPS) ?? {}).map(([clientId, secret]) => ({ clientId, secret })),
  ]
}
export const googleApp = (): App | null => apps()[0] ?? null
/** The app the current account signed in with. */
const myApp = () => { const id = state().signedWith ?? firstId() ?? googleApp()?.clientId; return apps().find(a => a.clientId === id) }
const noteApp = (known: Partial<SavedApp>) => { const app = getSetting<SavedApp>(APP); if (app && Object.entries(known).some(([k, v]) => app[k as keyof SavedApp] !== v)) { setSetting(APP, { ...app, ...known }); changed('google') } }
function forgetSecret(clientId: string) {
  if (getSetting<SavedApp>(APP)?.clientId === clientId) return removeSetting(APP_SECRET)
  const { [clientId]: old, ...others } = getSetting<Record<string, string>>(OLD_APPS) ?? {}
  if (old) setSecret(OLD_APPS, others); else removeSetting(FIRST_SECRET)
}
/** Lets go of what no account is signed in with any more. */
function forgetOldApps() {
  if (!getSetting(APP)) return
  const used = new Set(accountIds().map(id => inAccount(id, () => myApp()?.clientId))), old = Object.entries(getSetting<Record<string, string>>(OLD_APPS) ?? {}), left = old.filter(([id]) => used.has(id))
  if (left.length < old.length) left.length ? setSecret(OLD_APPS, Object.fromEntries(left)) : removeSetting(OLD_APPS)
  if (getSetting(FIRST_SECRET) != null && !used.has(firstId())) removeSetting(FIRST_SECRET)
}

/** For the owner: the second address, and whether Google knows it. */
export const teamUri = () => { const url = teamRedirect(); return !url ? null : { url, works: getSetting<SavedApp>(APP)?.team === url } }
/** The owner says that they added it at Google. Nobody can ask Google for that. */
export const addressAdded = () => { const team = teamRedirect(); if (team) noteApp({ team }) }
export function appView(door: Began['door'] = 'home'): GoogleAppView {
  const app = googleApp(), redirectUri = redirectFor(door), there = redirectUri === REDIRECT_URI ? app?.address : app?.team === redirectUri || (app?.address === undefined ? undefined : false)
  return {
    ready: !!app?.secret, clientId: app?.clientId ?? null, personal: !!app?.personal, redirectUri,
    done: { app: !!app?.secret, address: there ?? null, apis: app?.apis ?? null, published: app?.published ?? null },
  }
}
type AppFile = { web?: AppFile; installed?: AppFile; client_id?: string; client_secret?: string; project_id?: string; redirect_uris?: string[] }
/** Keeps the app once Google knows it. `pasted` is the downloaded file, or whatever was copied from Google's page. */
export async function saveApp(input: { pasted?: string; clientId?: string; clientSecret?: string; personal?: boolean }, door?: Began['door']): Promise<GoogleAppView> {
  const all = [input.pasted ?? '', ...[input.clientId, input.clientSecret].map(v => v?.replace(/\s/g, '') ?? '')].join(' '), clientId = /\d+-\w+\.apps\.googleusercontent\.com/.exec(all)?.[0], secret = /GOCSPX-[\w-]*/.exec(all)?.[0]
  let file: AppFile | undefined
  try { const json: AppFile = JSON.parse(input.pasted ?? ''); file = json.web ?? json.installed } catch { /* not the file */ }
  if (/"type"\s*:\s*"service_account"/.test(input.pasted ?? '')) throw new AppError('That is the file of a service account, which cannot sign anyone in. Make a client of the type Web application and bring its file.')
  if (!clientId) throw new AppError(input.pasted ? 'That is not the file from Google. Its name starts with client_secret_ and ends with .json.' : 'That is not the client ID. It ends with .apps.googleusercontent.com.')
  if (!secret) throw new AppError(input.clientSecret?.includes('.apps.googleusercontent.com') ? 'That is the client ID again. The secret starts with GOCSPX-.' : 'The client secret is missing. It starts with GOCSPX-.')
  if (secret.length < 16) throw new AppError('That secret looks too short. Google shows it in full only once. If it is gone, open the client, choose Add secret and copy the new one.')
  await tryApp(clientId, secret)
  const before = googleApp(), same = before?.clientId === clientId
  // Accounts that signed in with the one before go on with it until they sign in again.
  if (before && !same && before.secret && getSetting(APP)) setSecret(OLD_APPS, { ...getSetting<Record<string, string>>(OLD_APPS), [before.clientId]: before.secret })
  const team = file?.redirect_uris?.find(u => u === teamRedirect())
  const personal = input.personal ?? (/^personal-mode-app/.test(file?.project_id ?? '') || (same && before.personal))
  setSetting(APP, { ...(same && getSetting<SavedApp>(APP)), clientId, personal: personal || undefined, ...(file && { address: !!file.redirect_uris?.some(u => u === REDIRECT_URI || u === 'http://localhost') }), ...(team && { team }) } satisfies SavedApp)
  setSecret(APP_SECRET, secret)
  forgetOldApps()
  for (const id of accountIds()) inAccount(id, () => { if (state().problem === 'wrong_secret') patchState({ problem: null }) })
  changed('google', 'mailboxes')
  return appView(door)
}
/** Google answers a sign-in that cannot work differently when it does not know the app. Without internet that comes out at the first real one. */
async function tryApp(client_id: string, client_secret: string) {
  let json: { error?: string; error_description?: string }
  try {
    json = await (await fetch(`${urls.oauth}/token`, { method: 'POST', signal: AbortSignal.timeout(timing.requestMs), body: new URLSearchParams({ client_id, client_secret, grant_type: 'authorization_code', code: 'only-a-check', redirect_uri: REDIRECT_URI }) })).json()
  } catch { return }
  if (json.error === 'deleted_client') throw new AppError('That app was deleted at Google. Make a new one, or restore it there.')
  if (json.error === 'invalid_client') throw new AppError(/not found/i.test(json.error_description ?? '') ? 'Google does not know that client ID. If you just made it, wait a minute and try again.' : 'Google did not accept that secret. Copy the whole secret, or make a new one with Add secret.')
}

export class GoogleError extends Error {
  code: ProblemCode | 'dropped' | 'rejected' | 'gone'
  status: number
  constructor(code: GoogleError['code'], message: string, status = 0) { super(message); this.code = code; this.status = status }
}
/** True when the request can not have reached Google. */
function neverLeft(err: unknown) {
  const code = String((err as { cause?: { code?: string } }).cause?.code ?? '')
  return ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
}
const offline = () => new GoogleError('offline', 'Could not reach Google')

type TokenAnswer = { access_token: string; expires_in: number; refresh_token?: string; /** Only when Google ends the sign-in by itself. */ refresh_token_expires_in?: number; scope?: string }
async function askForToken(app: App, params: Record<string, string>) {
  let res: Response, json: any
  try {
    res = await fetch(`${urls.oauth}/token`, { method: 'POST', signal: AbortSignal.timeout(timing.requestMs), body: new URLSearchParams({ client_id: app.clientId, client_secret: app.secret ?? '', ...params }) })
    json = await res.json()
  } catch { throw offline() }
  if (res.ok) return json as TokenAnswer
  if (json.error === 'invalid_client' || json.error === 'deleted_client') {
    // Signing in again is enough when it was made with an app that is not used any more.
    const inUse = googleApp()?.clientId === app.clientId
    forgetSecret(app.clientId)
    throw new GoogleError(inUse ? 'wrong_secret' : 'sign_in', json.error)
  }
  if (json.error === 'invalid_grant' || json.error === 'unauthorized_client') throw new GoogleError('sign_in', json.error)
  throw new GoogleError(REFUSALS[json.error] ?? (res.status >= 500 || res.status === 429 ? 'busy' : 'failed'), json.error ?? `HTTP ${res.status}`)
}

/** Remembers that only the owner can fix this, and says so once. */
export function needsOwner(code: ProblemCode) {
  const { problem, email } = state(), app = myApp()?.clientId
  if (problem === code) return
  // One secret serves every account, so one alert is enough for all of them.
  const known = code === 'wrong_secret' && accountIds().some(id => inAccount(id, () => state().problem === code && myApp()?.clientId === app))
  // Google does not have to say beforehand that it ends every sign-in of an unpublished app after 7 days. The day it happens says it as well.
  const lasted = Date.now() - (state().signedInAt ?? 0), aWeek = code === 'sign_in' && lasted > 6.9 * 86_400_000 && lasted < 8 * 86_400_000
  if (aWeek) noteApp({ published: false })
  patchState({ problem: code, ...(aWeek && { endsAt: Date.now() }) })
  if (known) return
  if (code === 'wrong_secret') notify('Google needs a new secret from you', { body: 'Email and calendar are paused until then.', link: '/settings/connections#google' })
  else if (code === 'sign_in') notify(`${email} needs you to sign in again`, { group: 'sign_in', who: email ?? '', body: usesCalendar() ? 'Its email and calendar are paused until you do.' : 'Its email is paused until you do.', ...toPerson(), link: standsAt() })
}
const whoseIs = (id: string) => db.select({ id: mailboxes.memberId }).from(mailboxes).where(eq(mailboxes.id, id)).get()?.id ?? null
/** Whose mailbox the current one is hears of it. The team's is for whoever looks after the team. */
export const toPerson = (id = currentAccount()) => { const whose = whoseIs(id); return whose ? { to: [whose] } : {} }
/** Whether it stands under somebody's My profile, and not with the inboxes of the business. */
export const isSomebodys = (id = currentAccount()) => { const memberId = whoseIs(id); return isOwn({ memberId, main: id === mainAccount(), syncCalendar: inAccount(id, usesCalendar), shared: inAccount(id, state).shared }, { id: memberId ?? FIRST_ID, alone: alone() }) }
/** Where the current one is signed in again. Not every admin can open Connections, but the mailboxes. */
const standsAt = () => (isSomebodys() ? MY_ACCOUNT : `/workflows?tab=mailboxes&box=${currentAccount()}`)

const refreshing = new Map<string, Promise<string>>()
async function refresh(old: Tokens) {
  try {
    const app = myApp()
    if (!app?.secret) throw new GoogleError(app && app.clientId === googleApp()?.clientId ? 'wrong_secret' : 'sign_in', 'Made for a Google app that is gone')
    const fresh = await askForToken(app, { grant_type: 'refresh_token', refresh_token: old.refreshToken })
    // Signing out or in while this was on its way wins.
    if (tokens()?.refreshToken !== old.refreshToken) throw notConnected('google')
    setSecret(mine('google_tokens'), { refreshToken: fresh.refresh_token ?? old.refreshToken, accessToken: fresh.access_token, expiresAt: Date.now() + fresh.expires_in * 1000 })
    return fresh.access_token
  } catch (err) {
    if (err instanceof GoogleError && (err.code === 'sign_in' || err.code === 'wrong_secret') && tokens()?.refreshToken === old.refreshToken) needsOwner(err.code)
    throw err
  }
}
async function accessToken(rejected?: string) {
  const current = tokens()
  if (!current) throw notConnected('google')
  const { problem } = state()
  if (problem === 'sign_in' || problem === 'wrong_secret') throw new GoogleError(problem, 'Signed out')
  if (current.accessToken !== rejected && current.expiresAt > Date.now() + 60_000) return current.accessToken
  const id = currentAccount()
  if (!refreshing.has(id)) refreshing.set(id, refresh(current).finally(() => refreshing.delete(id)))
  return refreshing.get(id)!
}

async function explain(res: Response, url: string) {
  const { error } = await res.json().catch(() => ({})) as { error?: { message?: string; status?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } }
  const reasons = [error?.status, ...(error?.errors ?? []).map(e => e.reason), ...(error?.details ?? []).map(d => d.reason)].join(' ')
  const message = error?.message ?? `HTTP ${res.status}`
  const code = res.status === 429 || /rateLimitExceeded|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED|RATE_LIMIT/i.test(reasons) ? 'busy'
    : /accessNotConfigured|SERVICE_DISABLED/.test(reasons) ? (url.startsWith(urls.gmail) || url.startsWith(urls.gmailUpload) ? 'gmail_off' : 'calendar_off')
    : /insufficientPermissions|SCOPE_INSUFFICIENT/.test(reasons) ? 'unticked'
    : res.status === 404 || res.status === 410 ? 'gone'
    : res.status >= 500 ? 'dropped' : 'rejected'
  return new GoogleError(code, message, res.status)
}

type CallOptions = { method?: string; body?: unknown; raw?: { type: string; parts: Buffer[] }; timeoutMs?: number; token?: string; once?: boolean }
/** One Google request. Waits out rate limits and hiccups, except that `once` never repeats a request Google may already have acted on. */
export async function call<T = any>(url: string, { method = 'GET', body, raw, timeoutMs = timing.requestMs, token, once }: CallOptions = {}): Promise<T> {
  let rejected: string | undefined
  for (let attempt = 0; ; attempt++) {
    const bearer = token ?? await accessToken(rejected)
    let wait = timing.retryMs * 2 ** attempt * (1 + Math.random() / 2), problem: GoogleError
    try {
      const res = await fetch(url, {
        method, signal: AbortSignal.timeout(timeoutMs),
        headers: { authorization: `Bearer ${bearer}`, ...(raw ? { 'content-type': raw.type } : body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: raw ? new Blob(raw.parts as Uint8Array<ArrayBuffer>[]) : body === undefined ? undefined : JSON.stringify(body),
      })
      if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T
      if (res.status === 401 && !token && !rejected) { rejected = bearer; continue }
      problem = await explain(res, url)
      if (res.status === 401) problem.code = 'sign_in'
      wait = Math.max(wait, Number(res.headers.get('retry-after') ?? 0) * 1000)
    } catch (err) {
      problem = neverLeft(err) ? offline() : new GoogleError('dropped', 'The connection dropped')
    }
    const again = problem.code === 'busy' || (problem.code === 'dropped' && !once)
    if (!again || attempt >= 4 || wait > 30_000) {
      if (!token && ['sign_in', 'unticked', 'gmail_off', 'calendar_off'].includes(problem.code)) needsOwner(problem.code as ProblemCode)
      throw problem
    }
    await sleep(wait)
  }
}

type Attempt = { app: App; verifier: string; until: number; /** Whoever began it. It goes on in their name. */ by: string | null; redirectUri: string; browser: string | null; done: (t: TokenAnswer, app: App) => Promise<string | SignInView>; failed: (why: ProblemCode) => string | SignInView }
const attempts = new Map<string, Attempt>()
/** The Google page to open for signing in. `done` and `failed` run when Google sends the browser back, and return the page to go to, or how it went. */
export function signInLink({ scopes, hint, prompt = 'consent', began = { door: 'home' }, done, failed }: Pick<Attempt, 'done' | 'failed'> & { scopes: string[]; hint?: string | null; prompt?: string; began?: Began }) {
  const app = googleApp()
  if (!app?.secret) throw new AppError('Set up Google in Settings first', { status: 409, code: 'not_connected', data: 'google' })
  const id = forHere(randomBytes(24).toString('base64url')), verifier = randomBytes(48).toString('base64url'), redirectUri = redirectFor(began.door)
  for (const [key, a] of attempts) if (a.until < Date.now()) attempts.delete(key)
  attempts.set(id, { app, done, failed, verifier, until: Date.now() + 15 * 60_000, by: currentActor().by, redirectUri, browser: began.browser ? fingerprint(began.browser) : null })
  return `${urls.signIn}?${new URLSearchParams({
    client_id: app.clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '), access_type: 'offline', prompt, state: id,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...(hint && { login_hint: hint }),
  })}`
}
/** Sign-ins begun in the desktop app while the CRM runs online. Google only opens in the ordinary browser, and nobody is signed in there. */
const handed = new Map<string, { id: string; url: string; by: string | null; until: number }>()
/** The page to open in that browser. Its secret is good once, for a few minutes. */
export function handOver(url: string): string {
  const ticket = forHere(randomBytes(32).toString('base64url'))
  for (const [key, h] of handed) if (h.until < Date.now()) handed.delete(key)
  handed.set(fingerprint(ticket), { id: new URL(url).searchParams.get('state')!, url, by: currentActor().by, until: Date.now() + 3 * 60_000 })
  return `/api/google/go?ticket=${ticket}`
}
/** Whose sign-in it is. Null: too late, or used already. */
export function handedBy(ticket: string): { name: string } | null {
  const h = handed.get(fingerprint(ticket)), who = h?.by ? memberOf(h.by) : null
  return h && h.until > Date.now() && attempts.has(h.id) && who?.status === 'active' ? { name: who.name } : null
}
/** From here on it belongs to the browser with this secret, and only that one can finish it. */
export function takeOver(ticket: string, browser: string): string | null {
  if (!handedBy(ticket)) return null
  const key = fingerprint(ticket), { id, url } = handed.get(key)!
  handed.delete(key)
  attempts.get(id)!.browser = fingerprint(browser)
  return url
}
/** Google sends the browser back here, whatever the sign-in was for. A link works only once. `browser`: the secret this browser was given at the start. */
export async function finishSignIn(query: { code?: string; state?: string; error?: string }, browser?: string): Promise<string | SignInView> {
  const attempt = attempts.get(query.state ?? '')
  attempts.delete(query.state ?? '')
  if (!attempt) return { state: 'failed', account: null, email: null, why: 'expired' }
  try {
    if (attempt.until < Date.now() || (attempt.by && memberOf(attempt.by)?.status !== 'active')) throw new GoogleError('expired', 'Too late')
    // Somebody was sent the link of a colleague. Their mailbox would end up with that one.
    if (attempt.browser && attempt.browser !== fingerprint(browser ?? '')) throw new GoogleError('elsewhere', 'Another browser')
    if (query.error) throw new GoogleError(REFUSALS[query.error] ?? 'failed', query.error)
    const answer = await askForToken(attempt.app, { grant_type: 'authorization_code', code: query.code ?? '', redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier })
      .catch(err => { throw err.code === 'sign_in' ? new GoogleError('expired', err.message) : err })
    const went = await runAs({ actor: 'me', by: attempt.by, depth: 0 }, () => attempt.done(answer, attempt.app))
    noteApp(attempt.redirectUri === REDIRECT_URI ? { address: true } : { team: attempt.redirectUri })
    return went
  } catch (err) {
    const code = err instanceof GoogleError ? err.code : 'failed'
    if (!(err instanceof GoogleError)) console.error('[google sign-in]', err)
    return attempt.failed(code === 'dropped' ? 'offline' : code === 'rejected' || code === 'gone' ? 'failed' : code)
  }
}

/** How each sign-in went, by the name the screen that opened it gave it. The Google page is in a window of its own, so that screen has to ask. */
const signIns = new Map<string, SignInView>()
export const signInView = (tag: string): SignInView => signIns.get(tag) ?? { state: 'waiting', account: null, email: null, why: null }
type SignIn = {
  tag: string
  /** This one has to sign in again. Left out, it is whoever is picked at Google. */
  account?: string
  /** Picked at Google already. */
  email?: string
  /** Ask for its calendar too. */
  calendar?: boolean
  began?: Began
  /** Which account an address is, new or not. Null: it belongs to somebody else here. */
  slotFor: (email: string) => string | null
  /** Runs in that account. */
  connected: (id: string, news: { isNew: boolean; newCalendar: boolean }) => void
}
/** The Google page where an account signs in. */
export function startSignIn({ tag, account: again, email: wanted, began, slotFor, connected, ...input }: SignIn) {
  const known = again ?? accountIds().find(id => inAccount(id, state).email === wanted), before = known ? inAccount(known, state) : null, calendar = input.calendar || !!before?.syncCalendar
  const note = (view: SignInView) => { signIns.set(tag, view); if (signIns.size > 200) signIns.delete(signIns.keys().next().value!); changed('google'); return view }
  const hint = before?.email ?? wanted, expected = again && hint
  return signInLink({
    scopes: scopesFor(calendar), hint, began, prompt: hint ? 'consent' : 'consent select_account',
    failed: why => {
      if (why === 'gmail_off' || why === 'calendar_off') noteApp({ apis: false })
      return note({ state: 'failed', account: again ?? null, email: hint ?? null, why })
    },
    done: async (t, app) => {
      const { emailAddress } = await call<{ emailAddress: string }>(`${urls.gmail}/profile`, { token: t.access_token }), email = emailAddress.toLowerCase()
      if (expected && email !== expected) throw new GoogleError('wrong_account', email)
      const id = again ?? slotFor(email)
      if (!id) throw new GoogleError('taken', email)
      return inAccount(id, async () => {
        const had = usesCalendar(), isNew = await keepAccount(t, app, calendar)
        connected(id, { isNew, newCalendar: !had && usesCalendar() })
        return note({ state: 'connected', account: id, email, why: null })
      })
    },
  })
}
/** Checks what Google gave and saves it for the current account. Nothing is saved unless everything works. True when it is a new connection. */
async function keepAccount(t: TokenAnswer, app: App, calendar: boolean) {
  const granted = (t.scope ?? '').split(' ')
  if (!granted.includes(GMAIL) || (calendar && !granted.includes(EVENTS))) throw new GoogleError('unticked', 'Missing permission')
  const token = t.access_token
  const profile = await call<{ emailAddress: string; historyId: string }>(`${urls.gmail}/profile`, { token })
  if (calendar) await call(`${urls.calendar}?maxResults=1`, { token })
  const email = profile.emailAddress.toLowerCase(), isNew = !isConnected(), { problem, email: before } = state()
  // Not only on the card, because a week from now everything that sends email would stop. Said once, until it is published.
  if (t.refresh_token_expires_in && googleApp()?.published !== false) notify('Publish your Google app', { body: `Until you do, Google signs every account out after 7 days, ${email} on ${new Date(Date.now() + t.refresh_token_expires_in * 1000).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. Publish it, then sign in once more.`, link: '/settings/connections#google' })
  noteApp({ published: !t.refresh_token_expires_in, address: true, ...(calendar && { apis: true }) })
  // Picked once more while adding others. The sign-in it has reaches further, so that one stays.
  if (!problem && usesCalendar() && !granted.includes(EVENTS)) return false
  const refreshToken = t.refresh_token ?? tokens()?.refreshToken
  if (!refreshToken) throw new GoogleError('failed', 'No refresh token')
  // Aliases only help to spot mail to yourself, so carry on without them.
  const aliases = await call<{ sendAs?: { sendAsEmail: string }[] }>(`${urls.gmail}/settings/sendAs`, { token }).catch(() => null)
  setSecret(mine('google_tokens'), { refreshToken, accessToken: token, expiresAt: Date.now() + t.expires_in * 1000 })
  patchState({
    signedWith: app.clientId, signedInAt: Date.now(), endsAt: t.refresh_token_expires_in ? Date.now() + t.refresh_token_expires_in * 1000 : null, scopes: granted, email, problem: null, ownAddresses: [...new Set([email, ...(aliases?.sendAs ?? []).map(a => a.sendAsEmail.toLowerCase())])],
    ...(calendar && { syncCalendar: true }), ...(isNew && email !== before && { asksWhose: true, newContactsFromMail: false }), ...(isNew && { connectedAt: Date.now(), historyId: profile.historyId, mailCheckedAt: Date.now(), historyDoneTo: [0, ''] as GoogleState['historyDoneTo'], unreadIds: [], calendarToken: null }),
  })
  forgetOldApps()
  return isNew
}

/** Takes the access back at Google, then forgets it here. Works offline too: the tokens are gone either way. */
export async function signOut() {
  const current = tokens(), { email } = state()
  removeSetting(mine('google_tokens'))
  if (currentAccount() === MAIN) {
    const { syncMail, newContactsFromMail, syncCalendar, signatureFromCrm, inviteGuests, outbox } = state(), { clientId } = getSetting<{ clientId?: string }>('google') ?? {}
    setSetting('google', { clientId, syncMail, newContactsFromMail, syncCalendar, signatureFromCrm, inviteGuests, outbox })
  } else removeSetting(mine('google'))
  changed('google', 'mailboxes', 'me')
  forgetOldApps()
  const shared = current && await usedElsewhere().then(all => all.some(u => !!email && u.mail.includes(email)), () => true)
  if (current && !shared) await fetch(`${urls.oauth}/revoke`, { method: 'POST', signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ token: current.refreshToken }) }).catch(() => {})
}

/** A page of the Google console, for the project of the app. A client ID starts with the number of its project. */
const consoleLink = (path: string) => { const project = googleApp()?.clientId.split('-')[0]; return `https://console.cloud.google.com/${path}${project ? `?project=${project}` : ''}` }
export function describeProblem(code: ProblemCode): { message: string; fix: 'sign_in' | { label: string; url: string } | null; quiet?: true } {
  switch (code) {
    case 'sign_in': return { message: (state().endsAt ?? Infinity) < Date.now() + 3_600_000 ? 'Google signed it out after 7 days, because your Google app is not published yet. Publish it first, then sign in again.' : 'Google needs you to sign in again. Emails you send now wait here and go out once you do.', fix: 'sign_in' }
    case 'denied': return { message: 'Google was not given permission. Sign in again and choose Allow.', fix: 'sign_in' }
    case 'admin': return { message: 'The administrator of this Workspace has to allow your Google app first.', fix: { label: 'Open Google Admin', url: 'https://admin.google.com/ac/owl' } }
    case 'internal': return { message: 'Your Google app only lets in the Workspace it was made in. Change it to External on the Audience page.', fix: { label: 'Open Audience', url: consoleLink('auth/audience') } }
    case 'personal': return { message: 'Your Google app only lets in the account that made it. Other accounts need an app that is open to everyone.', fix: null }
    case 'address': return { message: 'Your Google app does not know the address of the CRM yet. Add it to the client.', fix: { label: 'Open client', url: consoleLink('auth/clients') } }
    case 'browser': return { message: 'Google only lets people sign in from an ordinary browser window.', fix: 'sign_in' }
    case 'expired': return { message: 'That sign-in took too long or was already used. Sign in again.', fix: 'sign_in' }
    case 'unticked': return { message: 'A permission box was left unticked. Sign in again and tick every box.', fix: 'sign_in' }
    case 'wrong_secret': return { message: 'Google needs a new secret for your Google app. Paste it in Settings, Connections.', fix: null }
    case 'wrong_account': return { message: `That was a different account. Sign in as ${state().email}.`, fix: 'sign_in' }
    case 'gmail_off': return { message: 'Gmail is turned off in your Google project. Turn it on, wait a minute, then try again.', fix: { label: 'Turn on Gmail', url: consoleLink('apis/library/gmail.googleapis.com') } }
    case 'calendar_off': return { message: 'Google Calendar is turned off in your Google project. Turn it on, wait a minute, then try again.', fix: { label: 'Turn on Calendar', url: consoleLink('apis/library/calendar-json.googleapis.com') } }
    case 'taken': return { message: 'That mailbox is connected here already, and belongs to somebody else.', fix: null }
    case 'elsewhere': return { message: 'This sign-in was started in another browser. Start it again in this one.', fix: 'sign_in' }
    case 'offline': return { message: 'Could not reach Google. Check your internet. Everything catches up by itself.', fix: null, quiet: true }
    case 'busy': return { message: 'Google asked the CRM to slow down. It tries again by itself.', fix: null, quiet: true }
    case 'failed': return { message: 'Google answered with an error. The CRM tries again by itself.', fix: null, quiet: true }
  }
}
