import fs from 'node:fs'
import path from 'node:path'
import { and, eq, gt, inArray, isNull, lt, ne } from 'drizzle-orm'
import { db, links, memberLogins, sessions, signInSteps, signInTries, sqlite } from '../db/index.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { baseOf } from '../../shared/workspaces.ts'
import { teamAddress } from '../lib/address.ts'
import { asCrm, changed } from '../lib/bus.ts'
import type { Visitor } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { ask, others } from '../lib/inside.ts'
import { BASE, DATA_DIR, PORT, WORKSPACE } from '../lib/paths.ts'
import { normalizeEmail } from '../lib/phone.ts'
import { getAccount, getSetting, setQuietly, setSecret } from '../lib/settings.ts'
import { notify } from './activity.ts'
import { note } from './audit.ts'
import { acting, isIn, memberOf, savePerson, team, type Person } from './members.ts'
import { checkCode, checkPassword, fingerprint, hashPassword, knownBrowser, linkWorks, mayHelp, network, newCodeApp, newKnown, newLink, newRecoveryCodes, newSession, newStep, newToken, provedLately, sessionWorks, startTry, stepWorks, takeLink, tryKeys, tryWorked, weakPassword, type Session, type Tries } from './sign-in.ts'

/**
 * Getting in, with the rows it needs. The rules themselves are in sign-in.ts. The tables are closed to everybody, so they are only read during a change, which sees
 * everything, or as the CRM.
 */
export type From = { door: 'home' | 'team'; ip: string | null; device: string | null; /** What the browser kept from the last time somebody signed in with it. */ known?: string }
/** What the browser gets: the session, and a mark that this person signed in here before. */
export type Entry = { token: string; known: string; at?: string }
const MINUTE = 60_000, DAY = 86_400_000

/** "Chrome on Windows", for the list of devices. */
export function deviceOf(agent: string | undefined): string | null {
  const find = (names: [RegExp, string][]) => names.find(([is]) => is.test(agent ?? ''))?.[1]
  const browser = find([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Electron|Homou/, 'The Homou app'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']])
  const system = find([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/CrOS/, 'Chromebook'], [/Linux/, 'Linux']])
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? null
}

export type Login = typeof memberLogins.$inferSelect
const loginOf = (id: string) => db.select().from(memberLogins).where(eq(memberLogins.memberId, id)).get()
export const saveLogin = (memberId: string, patch: Partial<Login>) => db.insert(memberLogins).values({ memberId, ...patch }).onConflictDoUpdate({ target: memberLogins.memberId, set: patch }).run()
/** Browsers somebody signed in with before are known by a mark only this CRM can make. */
function browserKey(): string {
  const known = getSetting<string>('sign_in_key')
  if (known) return known
  const key = newToken()
  setSecret('sign_in_key', key)
  return key
}

/** One more try, written down before anything is looked at. Throws while it has to wait. Call what comes back when it was right, or when nothing was looked at after all. */
function countTry(keys: string[]) {
  const rows = () => db.select().from(signInTries).where(inArray(signInTries.key, keys)).all(), keep = (all: Tries[]) => { for (const r of all) db.insert(signInTries).values(r).onConflictDoUpdate({ target: signInTries.key, set: r }).run() }
  const { wait, rows: next } = startTry(keys, rows()), minutes = Math.ceil(wait / MINUTE)
  if (wait) throw new AppError(`Too many wrong tries. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.${keys.length > 1 ? ' A browser you signed in with before does not have to wait.' : ''}`, { status: 429, code: 'wait', data: { until: Date.now() + wait } })
  keep(next)
  return (whole: boolean) => keep(tryWorked(rows(), whole))
}
const keysFor = (email: string, person: Pick<Person, 'id'> | null, from: From) => tryKeys(email, from.ip, person && knownBrowser(browserKey(), person.id, from.known))
/** Whether it is theirs. It takes as long when there is no such person. */
async function isTheirs(kept: string | null, typed: string, done: (whole: boolean) => void): Promise<boolean> {
  try { return await checkPassword(typed, kept) } catch (err) { done(false); throw err }
}
const WRONG = () => new AppError('That email and password do not go together', { status: 401, code: 'wrong' })

function keepSession(row: Session) {
  const now = Date.now()
  // Nobody gets in with these any more, so nothing has to be kept of them.
  db.delete(sessions).where(lt(sessions.endsAt, now)).run()
  db.delete(signInSteps).where(lt(signInSteps.expiresAt, now)).run()
  db.delete(signInTries).where(lt(signInTries.at, now - DAY)).run()
  db.insert(sessions).values(row).onConflictDoUpdate({ target: sessions.id, set: row }).run()
  changed('team')
}
type Coming = { row: Session; door: From['door']; spare?: number }
export function letIn({ row, door, spare }: Coming) {
  if (memberOf(row.memberId)?.status !== 'active') throw new AppError('You cannot sign in right now. Ask whoever runs your team.', { status: 403, code: 'paused' })
  keepSession(row)
  note('signed_in', { memberId: row.memberId, door, ip: row.ip, detail: { device: row.device, ...(spare !== undefined && { spare }) } })
}
async function begin(id: string, active: Somebody[], from: From, here: string, spare?: number): Promise<Entry> {
  const { at } = active.find(p => p.at === here) ?? active[0], { token, row } = newSession(id, { device: from.device, ip: from.ip }), coming = { row, door: from.door, spare }
  if (at === WORKSPACE) letIn(coming); else await ask(at, 'people/let-in', coming)
  return { token, known: newKnown(browserKey(), id), ...(at !== here && { at: `${baseOf(at)}/` }) }
}
type Wrong = { id: string | null; door: From['door']; ip: string | null }
export const wrongPassword = ({ id, door, ip }: Wrong) => note('wrong_password', { memberId: id, door, ip })

/** `step`: the password was right, and the six digits are still to come. */
export async function enter(email: string, password: string, from: From, here = WORKSPACE): Promise<Entry | { step: string }> {
  if (WORKSPACE) return ask('', 'people/enter', { email, password, from, here })
  const mail = normalizeEmail(email), found = mail ? await everywhere({ emails: [mail] }, true) : [], person = checkedAt(found) ?? found[0] ?? null, done = countTry(keysFor(email, person, from)), kept = person?.login?.password ?? null
  if (!await isTheirs(kept, password, done)) {
    const wrong: Wrong = { id: person?.id ?? null, door: from.door, ip: from.ip }
    if (person?.at) void ask(person.at, 'people/wrong-password', wrong).catch(() => {}); else wrongPassword(wrong)
    throw WRONG()
  }
  const { id } = person!, all = await everywhere({ ids: [id] }, true), login = all.find(p => p.at === person!.at)?.login, active = all.filter(p => p.status === 'active')
  if (login?.password !== kept) { done(false); throw WRONG() }
  if (!active.length) { done(false); throw new AppError('You cannot sign in right now. Ask whoever runs your team.', { status: 403, code: 'paused' }) }
  // Whoever knows the password must not be the one who sets up the digits. A link does that, and with it they come first.
  if (needsCode() && !login.totp) { done(false); throw new AppError(`A password alone lets nobody in here, and your six digits are not set up yet. ${id === FIRST_ID ? 'Open Homou on the computer the CRM was put online from and choose "Choose a new password". The link there sets up both.' : 'Ask whoever runs your team for a new link. It sets up both.'}`, { status: 403, code: 'no_code' }) }
  if (login.totp) {
    done(false)
    const { token, row } = newStep(id)
    db.insert(signInSteps).values(row).run()
    return { step: token }
  }
  done(true)
  return begin(id, active, from, here)
}
type Typed = { id: string; code: string; door: From['door']; ip: string | null }
export async function takeCode({ id, code, door, ip }: Typed): Promise<{ spare?: number } | null> {
  const login = loginOf(id), right = login && checkCode(login, code)
  if (!right) { note('wrong_code', { memberId: id, door, ip }); return null }
  saveLogin(id, right)
  await tell({ id })
  return 'recovery' in right ? { spare: right.recovery.length } : {}
}
export async function enterCode(step: string | undefined, code: string, from: From, here = WORKSPACE): Promise<Entry> {
  if (WORKSPACE) return ask('', 'people/enter-code', { step, code, from, here })
  const id = fingerprint(step ?? ''), rowNow = () => db.select().from(signInSteps).where(eq(signInSteps.id, id)).get(), who = rowNow()?.memberId, all = who ? await everywhere({ ids: [who] }, true) : [], person = checkedAt(all), active = all.filter(p => p.status === 'active'), row = rowNow()
  if (row?.kind !== 'code' || !stepWorks(row as Parameters<typeof stepWorks>[0]) || !person || !active.length) throw new AppError('That took too long. Type your password once more.', { status: 401, code: 'start_over' })
  const done = countTry(keysFor(person.email ?? '', person, from)), typed: Typed = { id: person.id, code, door: from.door, ip: from.ip }
  db.update(signInSteps).set({ tries: row.tries + 1 }).where(eq(signInSteps.id, id)).run()
  const right = person.at === WORKSPACE ? await takeCode(typed) : await ask<Awaited<ReturnType<typeof takeCode>>>(person.at, 'people/take-code', typed)
  if (!right) throw new AppError('That code is not right. Your app shows a new one every 30 seconds.', { status: 401, code: 'wrong' })
  db.delete(signInSteps).where(eq(signInSteps.id, id)).run()
  done(true)
  return begin(person.id, active, from, here, right.spare)
}
export async function leaveHere(token: string | undefined, ip: string | null) {
  if (!token) return
  const id = fingerprint(token), known = db.select().from(sessions).where(eq(sessions.id, id)).get()
  if (!known && !await bringSession(token, ip)) return
  const memberId = db.delete(sessions).where(eq(sessions.id, id)).returning({ memberId: sessions.memberId }).get()?.memberId
  if (memberId) { note('signed_out', { memberId }); changed('team') }
  await tell({ id: memberId ?? null, end: { only: id } })
}

export type Somebody = Pick<Person, 'id' | 'name' | 'email' | 'phone' | 'timezone' | 'status' | 'leftAt'> & { at: string; login: Login | null }
export type Known = Somebody & { login: Login }
type Asked = { ids?: string[]; emails?: string[] }
const SOON = 5_000
export const whoIs = ({ ids, emails }: Asked): Somebody[] => asCrm(() => team().filter(p => ids?.includes(p.id) || emails?.includes(normalizeEmail(p.email) ?? '')).map(({ id, name, email, phone, timezone, status, leftAt }) => ({ at: WORKSPACE, id, name, email, phone, timezone, status, leftAt, login: loginOf(id) ?? null })))
async function askAll<T>(what: string, body: unknown, quiet = false): Promise<T[]> {
  const all = await others().catch(err => { if (quiet) return []; throw err })
  return (await Promise.all(all.map(at => ask<T | null>(at, `people/${what}`, body, quiet ? SOON : undefined).catch(err => { if (quiet) return null; throw err })))).filter(a => a !== null)
}
export const elsewhere = async (asked: Asked, quiet = false) => (await askAll<Somebody[]>('who', asked, quiet)).flat()
const everywhere = async (asked: Asked, quiet = false) => [...whoIs(asked), ...await elsewhere(asked, quiet)]
const checkedAt = (all: Somebody[]) => all.filter((p): p is Known => isIn(p) && !!p.login?.password).sort((a, b) => (b.login.passwordAt ?? 0) - (a.login.passwordAt ?? 0)).at(0)
export const loginElsewhere = async (id: string) => checkedAt(await elsewhere({ ids: [id] })) ?? null
export async function knownBy(asked: Asked): Promise<Somebody[]> {
  const found = await elsewhere(asked), all = found.length ? await elsewhere({ ids: [...new Set(found.map(p => p.id))] }) : []
  return [...Map.groupBy(all, p => p.id).values()].map(rows => checkedAt(rows) ?? rows.find(isIn) ?? rows.reduce((a, b) => ((b.leftAt ?? 0) > (a.leftAt ?? 0) ? b : a)))
}
export const vouches = async (by: string, id: string) => by === FIRST_ID || (await standings(id, by)).some(s => s.status === 'active' && s.may)

const claims = new Map<string, number>(), CLAIMED_FOR = MINUTE
type Claim = { keys: string[] }
export function claim({ keys }: Claim) {
  if (keys.some(k => (claims.get(k) ?? 0) > Date.now())) throw new AppError('Somebody is adding or changing the same person right now. Try again in a moment.', { status: 409, code: 'busy' })
  for (const k of keys) claims.set(k, Date.now() + CLAIMED_FOR)
}
export const unclaim = ({ keys }: Claim) => { for (const k of keys) claims.delete(k) }
export async function claiming<T>(keys: string[], work: () => Promise<T>): Promise<T> {
  if (!keys.length || (!WORKSPACE && !(await others()).length)) return work()
  if (WORKSPACE) await ask('', 'people/claim', { keys }); else claim({ keys })
  try { return await work() } finally { if (WORKSPACE) await ask('', 'people/unclaim', { keys }).catch(() => {}); else unclaim({ keys }) }
}

type News = { id: string | null; end?: { only: string } | { but: string | null; before: number }; joined?: true; anew?: true; relinked?: true; moved?: true }
type Untold = News & { key: string; to: string | null }
type Heard = News & { login: Login | null; email: string | null }
const UNTOLD = 'held_logins', TAKEN = 'held_logins_taken'
const untold = () => getSetting<Untold[]>(UNTOLD) ?? [], isPlain = (u: Untold) => !(u.end || u.joined || u.anew || u.relinked || u.moved)
export const isUntold = (id: string) => untold().some(u => u.id === id)
const lines = new Map<string, Promise<void>>()
let ends = 0
function passOn(to: string): Promise<void> {
  const mine = (lines.get(to) ?? Promise.resolve()).then(async () => {
    for (let next; (next = untold().find(u => u.to === to));) {
      const { key, to: _, ...news } = next
      await ask(to, 'people/hear', asCrm((): Heard => ({ ...news, login: news.id ? loginOf(news.id) ?? null : null, email: memberOf(news.id)?.email ?? null })), SOON)
      setQuietly(UNTOLD, untold().filter(u => u.key !== key))
    }
  }).catch(() => {})
  lines.set(to, mine)
  return mine
}
export async function tell(news: News, to?: string[]) {
  if (news.end || news.anew) ends++
  const all: (string | null)[] = to ?? await others().catch(() => [null])
  if (!all.length) return
  setQuietly(UNTOLD, [...untold().filter(u => !isPlain(u) || u.id !== news.id || !all.includes(u.to)), ...all.map((at): Untold => ({ ...news, key: newToken(), to: at }))])
  await Promise.all(all.map(at => at !== null && passOn(at)))
}
function newer(login: Login, mine: Login | undefined): Partial<Login> {
  const later = (key: 'passwordAt' | 'totpAt') => (login[key] ?? 0) - (mine?.[key] ?? 0), { password, passwordAt, totp, totpAt, totpLast, recovery } = login
  return {
    ...((!mine || later('passwordAt') > 0) && { password, passwordAt }),
    ...(!mine || later('totpAt') > 0 ? { totp, totpAt, totpLast, recovery } : !later('totpAt') && { totpLast: Math.max(totpLast ?? 0, mine.totpLast ?? 0) || null, recovery: mine.recovery.filter(code => recovery.includes(code)) }),
  }
}
export const hear = ({ id, end, joined, anew, relinked, moved, login, email }: Heard) => db.transaction(() => {
  if (end || anew) ends++
  if (end) db.delete(sessions).where(and(id ? eq(sessions.memberId, id) : undefined, 'only' in end ? eq(sessions.id, end.only) : and(lt(sessions.createdAt, end.before), end.but ? ne(sessions.id, end.but) : undefined))).run()
  const p = memberOf(id)
  if (!p || !isIn(p)) return changed('team')
  if (anew) {
    throwOut(p.id, true)
    savePerson(p.id, { joinedAt: null, ...(p.status === 'active' && { status: 'invited' }) })
  } else {
    const mine = loginOf(p.id), theirs = !!(joined || mine?.password || p.id === FIRST_ID), next = theirs && login ? newer(login, mine) : {}
    if (theirs && (relinked || next.password)) endLinks(p.id)
    if (email && (moved || joined || (theirs && (login?.emailAt ?? 0) >= (mine?.emailAt ?? 0))) && !emailTaken(email, p.id)) {
      if (email !== p.email) savePerson(p.id, { email })
      if (theirs && login) next.emailAt = login.emailAt
    }
    if (Object.keys(next).length) saveLogin(p.id, next)
    if (joined && (p.status === 'invited' || !p.joinedAt)) { savePerson(p.id, { joinedAt: Date.now(), ...(p.status === 'invited' && { status: 'active' }) }); note('joined', { memberId: p.id }) }
  }
  changed('team', 'me')
})
async function takeLogins() {
  const back = getSetting<{ at: number }>('went_back')?.at ?? 0
  if (back <= (getSetting<number>(TAKEN) ?? 0)) return
  const mine = whoIs({ ids: team().filter(isIn).map(p => p.id) }), theirs = await elsewhere({ ids: mine.map(p => p.id) })
  for (const { id } of mine) {
    const there = theirs.filter(t => t.id === id && isIn(t) && t.login?.password)
    for (const { login, email } of there) hear({ id, login, email })
    if (there.length) await tell({ id })
  }
  setQuietly(TAKEN, back)
}
export async function keepInStep() {
  await takeLogins().catch(err => console.error('[logins of other workspaces]', (err as Error).message))
  if (!untold().length) return
  const all = await others()
  setQuietly(UNTOLD, untold().flatMap(u => (u.to === null ? all.map(to => ({ ...u, key: newToken(), to })) : all.includes(u.to) ? [u] : [])))
  await Promise.all(all.map(passOn))
}

function sessionOfToken({ id }: { id: string }): Session | null {
  const row = db.select().from(sessions).where(eq(sessions.id, id)).get()
  return sessionWorks(row) && memberOf(row.memberId)?.status === 'active' ? row : null
}
type Found = { at: string; who: string }
type AboutSession = { row: Session | null; late: Pick<Untold, 'id' | 'end' | 'to'>[] }
export const aboutSession = (session: { id: string }): AboutSession => ({ row: sessionOfToken(session), late: untold().map(({ id, end, to }) => ({ id, end, to })) })
const asked = new Map<string, { until: number; from: string; found: Promise<Found | null> }>(), ASKED_FOR = 10_000, MOST_ASKED = 50, MOST_AT_ALL = 1_000
export async function bringSession(token: string, ip: string | null): Promise<string | null> {
  const id = fingerprint(token), now = Date.now(), from = network(ip)
  for (const [k, a] of asked) if (a.until <= now) asked.delete(k)
  const before = asked.get(id)
  if (before) {
    const known = await before.found, addedSince = known && memberOf(known.who)?.status === 'active' && !asCrm(() => sessionOfToken({ id }))
    if (!addedSince) return known?.at ?? null
  } else if (asked.size >= MOST_AT_ALL || [...asked.values()].filter(a => a.from === from).length >= MOST_ASKED) return null
  const found = asCrm(() => findSession(id))
  asked.set(id, { until: now + ASKED_FOR, from, found })
  return (await found)?.at ?? null
}
async function findSession(id: string, used = true): Promise<Found | null> {
  const before = ends, all = await Promise.all((await others().catch(() => [])).map(async at => ({ at, ...await ask<AboutSession>(at, 'people/session', { id }).catch((): AboutSession => ({ row: null, late: [] })) }))), late = [...untold(), ...all.flatMap(a => a.late)]
  const good = all.find(({ at, row }) => row && !late.some(u => (u.to === at || u.to === null) && (u.id === row.memberId || (u.end && 'only' in u.end && u.end.only === id))))
  if (ends !== before) return findSession(id, used)
  if (!good) return null
  if (memberOf(good.row!.memberId)?.status === 'active') keepSession({ ...good.row!, ...(used && { seenAt: Date.now() }) })
  return { at: `${baseOf(good.at)}/`, who: good.row!.memberId }
}
type Handed = { who: string; ids: string[] }
export async function handOn(who: string) {
  const ids = asCrm(() => db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.memberId, who), gt(sessions.endsAt, Date.now()))).all()).map(s => s.id)
  if (ids.length) await askAll('bring', { who, ids } satisfies Handed, true)
}
export async function bring({ who, ids }: Handed) {
  if (memberOf(who)?.status === 'active') for (const id of ids) if (!sessionOfToken({ id })) await findSession(id, false)
}

export type Standing = { at: string; name: string; status: Person['status'] | null; role: Person['role'] | null; may: boolean; asker: 'admin' | 'in' | null }
export function standingOf({ id, by }: { id: string; by: string }): Standing {
  const them = memberOf(id), me = memberOf(by), there = them && isIn(them) ? them : null
  return { at: WORKSPACE, name: getAccount().businessName, status: there?.status ?? null, role: there?.role ?? null, may: mayHelp(there ?? undefined, me ?? undefined) && (id !== FIRST_ID || by === FIRST_ID), asker: me?.status !== 'active' ? null : me.role === 'member' ? 'in' : 'admin' }
}
export const standings = (id: string, by: string, quiet = false) => askAll<Standing>('standing', { id, by }, quiet)
export async function assertEverywhere(them: Person, by: Person): Promise<string[]> {
  const all = (await standings(them.id, by.id)).filter(p => p.status)
  if (all.some(p => !p.may && p.status !== 'invited')) throw new AppError(them.status === 'invited' ? `${them.name} was added to another workspace too. Only somebody who is an admin in all of them can do this.` : `${them.name} is in another workspace too, and changes this under My profile. Otherwise only somebody who is an admin in all of them can.`, { status: 403, code: 'no_right' })
  return all.filter(p => p.may).map(p => p.at)
}

// ---- Links ----

/** Whom a link is for, as long as it works. Nothing is used up. */
function linkFor(token: string) {
  const link = db.select().from(links).where(eq(links.tokenHash, fingerprint(token))).get(), person = memberOf(link?.memberId), by = memberOf(link?.byId)
  if (linkWorks(link, person ?? undefined, by ?? undefined)) return { link, person: person!, by: by! }
  throw used(by)
}
const used = (by: Person | null) => new AppError(`This link does not work any more. Ask ${by?.name || 'whoever sent it to you'} for a new one.`, { status: 410, code: 'used', data: { by: by?.name || null } })
async function linkAnywhere(token: string) {
  const { person, by } = linkFor(token), all = (await standings(person.id, by.id)).filter(p => p.status)
  if (all.some(p => !p.may && p.status !== 'invited')) throw used(by)
  return { person, to: all.filter(p => p.may).map(p => p.at) }
}
/** `email`: what they sign in with from then on. Null: nobody said yet, so they do. */
export async function lookAtLink(token: string, session?: string) {
  const { link: { kind }, person: { id } } = linkFor(token), has = kind === 'invite' && !!await loginElsewhere(id)
  if (!has) await linkAnywhere(token)
  const signedIn = has && !!session && await whose(session) === id, { person, by } = linkFor(token)
  return { kind, name: person.name, business: getAccount().businessName, email: person.email, ...(has && { has, signedIn, by: by.name || null }) }
}
/** Whether this email is somebody's already, the first person's included. */
export const emailTaken = (email: string, but?: string) => team().some(p => p.id !== but && normalizeEmail(p.email) === email)
export async function assertNobodys(id: string, email: string | null | undefined, why = 'Somebody else signs in with that email address already') {
  const mail = normalizeEmail(email)
  if (!mail || mail === normalizeEmail(memberOf(id)?.email)) return
  const done = countTry([`asks:${acting()?.id ?? id}`])
  if ((await elsewhere({ emails: [mail] })).some(p => p.id !== id)) throw new AppError(why, { status: 409, code: 'duplicate' })
  done(false)
}
export async function tellEmail(id: string, to?: string[]) {
  db.update(memberLogins).set({ emailAt: Date.now() }).where(eq(memberLogins.memberId, id)).run()
  await tell({ id, ...(to && { moved: true }) }, to)
}

const whose = async (session: string) => asCrm(() => sessionOfToken({ id: fingerprint(session) }))?.memberId ?? (await asCrm(() => findSession(fingerprint(session))))?.who
function joined(now: Person, by: Person, from: From) {
  note('joined', { memberId: now.id, door: from.door, ip: from.ip, detail: { device: from.device, link: true } })
  if (by.id !== now.id) notify(`${now.name} joined your team`, { to: [by.id], body: [from.device, 'If that was somebody else, say so in their details.'].filter(Boolean).join('. '), link: `/settings/team?person=${now.id}` })
}
export async function joinSignedIn(token: string, session: string | undefined, from: From) {
  const { person: { id }, link: { kind } } = linkFor(token), them = kind === 'invite' ? await loginElsewhere(id) : null
  if (!them) throw new AppError('Choose a password')
  const who = session && await whose(session)
  if (!who) throw new AppError('Sign in to join', { status: 401, code: 'sign_in' })
  if (who !== id) throw new AppError('This invitation is for somebody else. Sign in with the email address it was sent to.', { status: 403, code: 'other' })
  db.transaction(() => {
    const { person, by } = linkFor(token), { login, name, email, phone, timezone } = them
    if (!takeLink((sql, ...values) => sqlite.prepare(sql).get(...values), token)) throw used(by)
    saveLogin(id, login)
    joined(savePerson(id, { status: 'active', joinedAt: Date.now(), name, phone: person.phone ?? phone, timezone: person.timezone ?? timezone, ...(email && !emailTaken(email, id) && { email }) }), by, from)
  })
}
export async function acceptLink(token: string, password: string, typed: string | undefined, from: From): Promise<Entry> {
  const { person } = linkFor(token), email = person.email ?? normalizeEmail(typed)
  return claiming([person.id, ...(email ? [email] : [])], () => takeUp(token, password, email, from))
}
async function takeUp(token: string, password: string, email: string | null, from: From): Promise<Entry> {
  const { person: before } = linkFor(token)
  if (!email) throw new AppError('Type your email. You sign in with it from now on.')
  if (emailTaken(email, before.id)) throw new AppError('Somebody in this team has that email address already', { status: 409, code: 'duplicate' })
  if (!before.email) await assertNobodys(before.id, email, 'Somebody signs in with that email address already. If that is you, ask whoever sent you the link to add you with it.')
  const weak = weakPassword(password, [before.name, email, getAccount().businessName])
  if (weak) throw new AppError(weak, { code: 'weak' })
  const hash = await hashPassword(password), first = linkFor(token).link.kind === 'invite'
  if (first && await loginElsewhere(before.id)) throw new AppError('You have a login already. Load this page again and sign in with it.', { status: 409, code: 'has_login' })
  const { to } = await linkAnywhere(token), at = Date.now()
  const entry = db.transaction(() => {
    // Meanwhile it may have been used or taken back.
    const { person, by } = linkFor(token)
    if (!takeLink((sql, ...values) => sqlite.prepare(sql).get(...values), token)) throw used(by)
    fs.rmSync(WAY_BACK, { force: true })
    // Whoever needs a new password may have lost the phone too.
    saveLogin(person.id, { password: hash, passwordAt: Date.now(), totp: null, totpAt: Date.now(), totpLast: null, recovery: [], ...(!person.email && { emailAt: Date.now() }) })
    db.delete(sessions).where(eq(sessions.memberId, person.id)).run()
    const now = savePerson(person.id, { ...(!person.email && { email }), ...(first && { status: 'active' as const, joinedAt: Date.now() }) })
    if (first) joined(now, by, from); else note('password_changed', { memberId: now.id, door: from.door, ip: from.ip, detail: { device: from.device, link: true } })
    const { token: mine, row } = newSession(now.id, { device: from.device, ip: from.ip })
    keepSession(row)
    return { token: mine, known: newKnown(browserKey(), now.id) }
  })
  await tell({ id: before.id, end: { but: null, before: at }, ...(first && { joined: true }) }, to)
  return entry
}

/**
 * The first person lost the password. Nobody else can give them a link, but whoever can open the folder with the data has all of it anyway. So the way in is a file in
 * there, and only the door of this computer writes it (routes/in.ts). `scripts/sign-in-link.mjs` prints the same link, for a server without such a door.
 */
export function linkForFirst(address = `http://localhost:${PORT}${BASE}`): string {
  endLinks(FIRST_ID)
  const { token, row } = newLink('reset', FIRST_ID, FIRST_ID)
  db.insert(links).values(row).run()
  note('link_made', { memberId: FIRST_ID, about: FIRST_ID })
  return `${address}/join#${token}`
}
const WAY_BACK = path.join(DATA_DIR, 'sign-in-again.html')
export function writeWayBack(): string {
  fs.writeFileSync(WAY_BACK, `<!doctype html><meta charset="utf-8"><title>Sign in again</title><meta http-equiv="refresh" content="0;url=${linkForFirst()}">`, { mode: 0o600 })
  return WAY_BACK
}

// ---- Yourself ----

const askAgain = () => new AppError('Type your password once more', { status: 403, code: 'prove' })
/** Whoever sits at the computer itself has not signed in, and nothing more can be asked of them. */
const atHome = (v: Visitor) => v.sessionId === null
const sessionOf = (v: Visitor) => asCrm(() => db.select().from(sessions).where(eq(sessions.id, v.sessionId!)).get())
/** For what somebody could do quickly at a computer that was left open: roles, links, the password itself. The screen asks and tries again. */
export function assertProved(v: Visitor) {
  if (atHome(v)) return
  const session = sessionOf(v)
  if (!session || !provedLately(session)) throw askAgain()
}
type Proving = { id: string; password: string; from: From }
export async function isPassword({ id, password, from }: Proving): Promise<boolean> {
  if (WORKSPACE) return ask('', 'people/is-password', { id, password, from })
  const all = await everywhere({ ids: [id] }, true), person = checkedAt(all) ?? all[0] ?? null, done = countTry(keysFor(person?.email ?? '', person, from)), right = await isTheirs(person?.login?.password ?? null, password, done)
  if (right) done(false)
  return right
}
export async function prove(v: Visitor, password: string, from: From) {
  if (atHome(v)) return
  const kept = loginOf(v.person.id)?.password
  if (!await isPassword({ id: v.person.id, password, from }) || kept !== loginOf(v.person.id)?.password) { note('wrong_password', { memberId: v.person.id, door: from.door, ip: from.ip }); throw new AppError('That is not your password', { status: 401, code: 'wrong' }) }
  db.update(sessions).set({ provedAt: Date.now() }).where(eq(sessions.id, v.sessionId!)).run()
}
const about = (p: Person) => [p.name, p.email, getAccount().businessName]
export async function setPassword(v: Visitor, { old, password }: { old?: string; password: string }, from: From) {
  if (old !== undefined) await prove(v, old, from)
  assertProved(v)
  if (!v.person.email) throw new AppError('Add your email first. You sign in with it.')
  const weak = weakPassword(password, about(v.person))
  if (weak) throw new AppError(weak, { code: 'weak' })
  saveLogin(v.person.id, { password: await hashPassword(password), passwordAt: Date.now() })
  const end = endOthers(v)
  note('password_changed', { memberId: v.person.id })
  changed('me', 'team')
  await tell({ id: v.person.id, end })
}
/** Whether somebody could sign in at all. */
export const hasPassword = (id: string) => asCrm(() => !!loginOf(id)?.password)
export const hasCode = (id: string) => asCrm(() => !!loginOf(id)?.totp)
/** Once the CRM can be opened from other computers, signing in takes the six digits too, for everybody. */
export const needsCode = () => !!teamAddress()

/** Without a code: what the app on the phone needs, kept for a quarter of an hour. With one it counts from then on. */
export async function codeApp(v: Visitor, code: string | undefined): Promise<{ secret: string; link: string } | { codes: string[] }> {
  assertProved(v)
  const id = `setup:${v.person.id}`
  if (code === undefined) {
    const app = newCodeApp(getAccount().businessName || 'Homou', v.person.email ?? v.person.name), row = { data: { secret: app.secret }, expiresAt: Date.now() + 15 * MINUTE }
    db.insert(signInSteps).values({ id, memberId: v.person.id, kind: 'code', ...row }).onConflictDoUpdate({ target: signInSteps.id, set: row }).run()
    return app
  }
  const row = db.select().from(signInSteps).where(and(eq(signInSteps.id, id), gt(signInSteps.expiresAt, Date.now()))).get(), totp = (row?.data as { secret: string } | undefined)?.secret
  if (!totp) throw new AppError('That took too long. Start again.', { code: 'start_over' })
  const right = checkCode({ totp, totpLast: null, recovery: [] }, code)
  if (!right) throw new AppError('That code is not right. Your app shows a new one every 30 seconds.', { code: 'wrong' })
  const { codes, kept } = newRecoveryCodes()
  saveLogin(v.person.id, { totp, totpAt: Date.now(), recovery: kept, ...right })
  db.delete(signInSteps).where(eq(signInSteps.id, id)).run()
  note('code_on', { memberId: v.person.id })
  changed('me', 'team')
  await tell({ id: v.person.id })
  return { codes }
}
export async function codeOff(v: Visitor) {
  assertProved(v)
  if (needsCode()) throw new AppError('Everybody needs the code while the CRM can be opened from other computers')
  saveLogin(v.person.id, { totp: null, totpAt: Date.now(), totpLast: null, recovery: [] })
  note('code_off', { memberId: v.person.id })
  changed('me', 'team')
  await tell({ id: v.person.id })
}

type Device = { id: string; device: string | null; seenAt: number }
export const devicesOf = ({ id }: { id: string }): Device[] => asCrm(() => db.select().from(sessions).where(and(eq(sessions.memberId, id), gt(sessions.endsAt, Date.now()), gt(sessions.seenAt, Date.now() - 14 * DAY))).all().map(s => ({ id: s.id, device: s.device, seenAt: s.seenAt })))
export async function devices(v: Visitor) {
  const mine = { id: v.person.id }, all = [...devicesOf(mine), ...(await askAll<Device[]>('devices', mine, true)).flat()].sort((a, b) => b.seenAt - a.seenAt)
  return [...new Map(all.toReversed().map(d => [d.id, d])).values()].toReversed().map(d => ({ ...d, here: d.id === v.sessionId }))
}
/** Every other place somebody is signed in. */
function endOthers(v: Visitor) { const end = { but: v.sessionId, before: Date.now() + 1 }; db.delete(sessions).where(and(eq(sessions.memberId, v.person.id), v.sessionId ? ne(sessions.id, v.sessionId) : undefined)).run(); return end }
export async function endDevice(v: Visitor, id: string) {
  const end = id === 'others' ? endOthers(v) : { only: id }
  if ('only' in end) db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.memberId, v.person.id))).run()
  note('signed_out', { memberId: v.person.id, detail: { device: true } })
  changed('me', 'team')
  await tell({ id: v.person.id, end })
}

/** Out everywhere at once. `forGood`: the password goes too, so only a new link lets them in. */
export function throwOut(id: string, forGood = false) {
  db.delete(sessions).where(eq(sessions.memberId, id)).run()
  db.delete(signInSteps).where(eq(signInSteps.memberId, id)).run()
  if (forGood) { db.delete(memberLogins).where(eq(memberLogins.memberId, id)).run(); endLinks(id) }
}
export const endLinks = (id: string) => db.update(links).set({ revokedAt: Date.now() }).where(and(eq(links.memberId, id), isNull(links.usedAt), isNull(links.revokedAt))).run().changes
