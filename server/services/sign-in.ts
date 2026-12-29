import crypto from 'node:crypto'
import { isIPv4, isIPv6 } from 'node:net'
import type { MemberLite, Role } from '../../shared/team.ts'
import { AppError } from '../lib/errors.ts'

/**
 * What signing in is made of. Rows are handed in, and what comes back is written down right away, with no await in between. Then nothing works
 * twice, however many ask at once. In this order:
 * 1. `startTry`, and save the counts. Before the password is looked at, or a thousand guesses at once would all still be free.
 * 2. `checkPassword`, also when nobody has that email: with null, which takes as long. When it throws (too many at once), nothing was looked at:
 *    `tryWorked(rows, false)`, or a crowd would lock people out who typed nothing wrong. After any wait the rows are read again first.
 * 3. It was right, and they have a code: `tryWorked(rows, false)` and only a step (`newStep`). A code typed there goes the same way: count it with
 *    `startTry` and on the step, then `checkCode`.
 * 4. All of it was right: `tryWorked(rows, true)` and `newSession`.
 */
const MINUTE = 60_000, DAY = 86_400_000
/** Something made with a clock that was ahead must not last longer for it. A few minutes are fine, clocks get corrected. */
const lasts = (endsAt: number, life: number, now: number) => endsAt > now && endsAt <= now + life + 5 * MINUTE

// ---- Tokens ----

export const newToken = () => crypto.randomBytes(32).toString('base64url')
/** All that is kept of a token, so whoever reads the database cannot sign in with it. */
export const fingerprint = (token: string) => crypto.createHash('sha256').update(token).digest('hex')
const same = (a: string, b: string) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && crypto.timingSafeEqual(x, y) }

/** With https the browser itself holds a name like this to one address. http://localhost has none. */
export const cookie = (name: 'crm' | 'crm-step' | 'crm-known', https: boolean) => ({ name: https ? `__Host-${name}` : name, options: { path: '/', httpOnly: true, secure: https, sameSite: 'Lax' } as const })

export type Session = { id: string; memberId: string; createdAt: number; seenAt: number; endsAt: number; provedAt: number | null; device: string | null; ip: string | null }
export function newSession(memberId: string, from: { device: string | null; ip: string | null }, now = Date.now()): { token: string; row: Session } {
  const token = newToken()
  return { token, row: { id: fingerprint(token), memberId, createdAt: now, seenAt: now, endsAt: now + 30 * DAY, provedAt: now, ...from } }
}
export const sessionWorks = (s: Session | undefined, now = Date.now()): s is Session => !!s && lasts(s.endsAt, 30 * DAY, now) && s.seenAt + 14 * DAY > now
/** Whether they typed their password a moment ago. For rights, links, connections and their own password. */
export const provedLately = (s: Session, now = Date.now()) => s.provedAt !== null && lasts(s.provedAt + 15 * MINUTE, 15 * MINUTE, now)

/** The password was right, the code is still to come. */
export type Step = { id: string; memberId: string; kind: 'code'; tries: number; expiresAt: number }
export function newStep(memberId: string, now = Date.now()): { token: string; row: Step } {
  const token = newToken()
  return { token, row: { id: fingerprint(token), memberId, kind: 'code', tries: 0, expiresAt: now + 5 * MINUTE } }
}
export const stepWorks = (s: Step | undefined, now = Date.now()): s is Step => !!s && s.tries < 5 && lasts(s.expiresAt, 5 * MINUTE, now)

// ---- Links ----

const LINK = { invite: 7 * DAY, reset: DAY }
export type Link = { kind: keyof typeof LINK; tokenHash: string; memberId: string; byId: string; createdAt: number; expiresAt: number; usedAt: number | null; revokedAt: number | null }
export function newLink(kind: Link['kind'], memberId: string, byId: string, now = Date.now()): { token: string; row: Link } {
  const token = newToken()
  return { token, row: { kind, tokenHash: fingerprint(token), memberId, byId, createdAt: now, expiresAt: now + LINK[kind], usedAt: null, revokedAt: null } }
}
type Standing = { role: Role; status: MemberLite['status'] }
export const mayHelp = (person: Pick<Standing, 'role'> | undefined, by: Standing | undefined) => by?.status === 'active' && (by.role === 'owner' || (by.role === 'admin' && person?.role === 'member'))
/** Uses nothing up. `by` made the link, and must still be here and still be allowed to give that role. */
export const linkWorks = (link: Link | undefined, person: Standing | undefined, by: Standing | undefined, now = Date.now()): link is Link =>
  !!link && link.usedAt === null && link.revokedAt === null && lasts(link.expiresAt, LINK[link.kind], now)
  && person?.status === (link.kind === 'invite' ? 'invited' : 'active') && mayHelp(person, by)
/** Uses it up. One statement, so of two at the same moment only one gets it. After `linkWorks`, in the same transaction. `get` is the database. */
export const takeLink = (get: (sql: string, ...values: (string | number)[]) => unknown, token: string, now = Date.now()) =>
  !!get('update links set used_at = ? where token_hash = ? and used_at is null and revoked_at is null and expires_at > ? returning token_hash', now, fingerprint(token), now)

// ---- Password ----

const COST = { N: 2 ** 15, r: 8, p: 3 }
let running = 0
const line: (() => void)[] = []
/** Two at a time, because each takes 32 MB and a processor. Whoever is done hands their place on. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running < 2) running++
  else if (line.length < 20) await new Promise<void>(go => { line.push(go) })
  else throw new AppError('Too many are signing in right now. Try again in a moment.', { status: 503, code: 'busy' })
  try { return await work() } finally { const next = line.shift(); if (next) next(); else running-- }
}
/** The same letters are written in two ways by different keyboards. */
const scrypt = (password: string, salt: Buffer, cost: typeof COST) => inTurn(() => new Promise<Buffer>((done, fail) => {
  crypto.scrypt(password.normalize('NFKC'), salt, 32, { ...cost, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? fail(err) : done(key)))
}))
const written = (cost: typeof COST, salt: Buffer, key: Buffer) => ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64url'), key.toString('base64url')].join('$')
const NOBODY = written(COST, Buffer.alloc(16), Buffer.alloc(32))

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16)
  return written(COST, salt, await scrypt(password, salt, COST))
}
/** Null for somebody who is not there or has no password: the same work, and never right. */
export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const [, N, r, p, salt, key] = (stored ?? NOBODY).split('$')
  const got = await scrypt(password, Buffer.from(salt, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) })
  return crypto.timingSafeEqual(got, Buffer.from(key, 'base64url')) && stored !== null
}

/** What people try first. Years, rows of keys and the like are found below. */
const COMMON = ['password', 'passwort', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'letmein', 'welcome', 'iloveyou', 'admin', 'administrator', 'login', 'secret', 'changeme', 'default', 'master', 'monkey', 'dragon', 'sunshine', 'princess', 'football', 'baseball', 'basketball', 'superman', 'batman', 'starwars', 'pokemon', 'shadow', 'michael', 'jordan', 'jennifer', 'trustno', 'whatever', 'freedom', 'summer', 'winter', 'spring', 'autumn', 'monday', 'january', 'google', 'computer', 'internet', 'samsung', 'unbelievable', 'liverpool', 'manchester', 'arsenal', 'chelsea', 'barcelona', 'charlie', 'thomas', 'daniel', 'andrew', 'joshua', 'jessica', 'ashley', 'nicole', 'michelle', 'hunter', 'soccer', 'hockey', 'pepper', 'cheese', 'chocolate', 'butterfly', 'flower', 'forever', 'friends', 'family', 'hello', 'america', 'london', 'christmas', 'mustang', 'ferrari', 'mercedes', 'angel', 'killer', 'babygirl', '1q2w3e4r5t6y', '1q2w3e4r', '1qaz2wsx3edc', '1qaz2wsx', 'zaq12wsx', 'qazwsxedc', 'qazwsx', 'q1w2e3r4']
const KEYS = ['abcdefghijklmnopqrstuvwxyz', '01234567890', 'qwertyuiop', 'qwertzuiop', 'azertyuiop', 'asdfghjkl', 'zxcvbnm'].flatMap(row => [row, [...row].reverse().join('')])
/** Why this password is no good, in words for the screen. Null: fine. `about`: their name, email and business. */
export function weakPassword(password: string, about: (string | null | undefined)[] = []): string | null {
  const text = password.normalize('NFKC'), length = [...text].length
  if (length < 12) return 'Use at least 12 characters'
  if (length > 200) return 'Use at most 200 characters'
  const theirs = about.flatMap(a => (a ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(w => w.length > 2)
  // Take out everything that is easy to guess, then something has to be left.
  let left = text.toLowerCase()
  for (const word of [...theirs, ...COMMON].sort((a, b) => b.length - a.length)) left = left.replaceAll(word, ' ')
  for (const row of KEYS) for (let n = row.length; n > 2; n--) for (let i = 0; i + n <= row.length; i++) left = left.replaceAll(row.slice(i, i + n), ' ')
  if (new Set(left.match(/[\p{L}\p{N}]/gu)).size >= 5) return null
  return theirs.some(w => text.toLowerCase().includes(w)) ? 'Leave out your name, your email and your business' : 'This is easy to guess. A few words that do not belong together work well.'
}

// ---- The six digits ----

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const toLetters = (bytes: Buffer) => [...bytes].map(b => b.toString(2).padStart(8, '0')).join('').match(/.{5}/g)!.map(five => LETTERS[parseInt(five, 2)]).join('')
const toBytes = (letters: string) => Buffer.from([...letters].map(l => LETTERS.indexOf(l).toString(2).padStart(5, '0')).join('').match(/.{8}/g)!.map(eight => parseInt(eight, 2)))
/** For the app on their phone: to type in, and as the address inside the picture. */
export function newCodeApp(business: string, email: string) {
  const secret = toLetters(crypto.randomBytes(20)), name = encodeURIComponent(business)
  return { secret, link: `otpauth://totp/${name}:${encodeURIComponent(email)}?secret=${secret}&issuer=${name}` }
}
/** The code of one half minute, counted from 1970 (RFC 6238). */
export function codeOf(secret: string, step: number) {
  const at = Buffer.alloc(8)
  at.writeBigUInt64BE(BigInt(step))
  const hash = crypto.createHmac('sha1', toBytes(secret)).update(at).digest()
  return String((hash.readUInt32BE(hash[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
const plain = (code: string) => code.replace(/[\s-]/g, '').toLowerCase()
/** Eight for a lost phone. Shown once, and only their fingerprints are kept. */
export function newRecoveryCodes() {
  const codes = Array.from({ length: 8 }, () => toLetters(crypto.randomBytes(10)).toLowerCase().match(/.{4}/g)!.join('-'))
  return { codes, kept: codes.map(c => fingerprint(plain(c))) }
}
/** The six digits or a recovery code. Gives back what to save, and then the same one never works again. Null: wrong. */
export function checkCode(row: { totp: string | null; totpLast: number | null; recovery: string[] }, typed: string, now = Date.now()): { totpLast: number } | { recovery: string[] } | null {
  const code = plain(typed), step = Math.floor(now / 30_000)
  if (!row.totp) return null
  if (/^\d{6}$/.test(code)) {
    // A phone may be half a minute off.
    const found = [step - 1, step, step + 1].find(s => s > (row.totpLast ?? 0) && same(codeOf(row.totp!, s), code))
    return found ? { totpLast: found } : null
  }
  const mark = fingerprint(code)
  return row.recovery.includes(mark) ? { recovery: row.recovery.filter(r => r !== mark) } : null
}

// ---- Wrong tries ----

const WINDOW = 15 * MINUTE
export type Tries = { key: string; count: number; until: number | null; at: number }
/** A whole home or office counts as one. With IPv6 each of them has a network of its own, the first four groups. */
export function network(ip: string | null | undefined): string {
  const text = (ip ?? '').replace(/%.*$/, '')
  if (!isIPv6(text)) return isIPv4(text) ? text : 'unknown'
  const [head, tail] = new URL(`http://[${text}]`).hostname.slice(1, -1).split('::').map(half => half.split(':').filter(Boolean))
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head
  // An IPv4 address in the dress of an IPv6 one.
  if (groups.slice(0, 6).join() === '0,0,0,0,0,ffff') return groups.slice(6).flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 255] }).join('.')
  return groups.slice(0, 4).join(':')
}
const signed = (key: string, memberId: string, id: string) => crypto.createHmac('sha256', key).update(`${memberId}.${id}`).digest('base64url')
/** For a browser that signed in, to keep. Signed with a key of this CRM, or anybody could make one up and start counting anew. */
export const newKnown = (key: string, memberId: string) => { const id = newToken(); return `${id}.${signed(key, memberId, id)}` }
/** Which browser this is, when this person signed in with it before. */
export function knownBrowser(key: string, memberId: string, kept: string | undefined): string | null {
  const [id, mark] = (kept ?? '').split('.')
  return id && mark && same(mark, signed(key, memberId, id)) ? id : null
}
/** What a try counts for. A browser they signed in with before has a count of its own, so nobody can lock a colleague out. */
export const tryKeys = (email: string, ip: string | null | undefined, browser: string | null) =>
  browser ? [`browser:${fingerprint(browser)}`] : [`person:${fingerprint(email.trim().toLowerCase())}`, `address:${network(ip)}`]

const isAddress = (key: string) => key.startsWith('address:')
/** From here on every try costs 15 minutes, so counting further would only make it take longer until it is forgotten. */
const MOST = 9
/**
 * One more try. Either all counts go up, or it has to wait and none does. A person or browser: 5, then after 1, 2, 4, 8 and 15 minutes. Every quiet
 * quarter of an hour takes one back. Not all of them, or whoever pauses after every five gets 450 a day instead of about 100. An address: 20 in 15
 * minutes. `rows`: what is there for these keys. A row from a clock that was ahead does not count.
 */
export function startTry(keys: string[], rows: Tries[], now = Date.now()): { wait: number; rows: Tries[] } {
  const old = keys.map(key => {
    const row = rows.find(r => r.key === key), quiet = row ? (now - Math.max(row.at, row.until ?? 0)) / WINDOW : 0
    const count = !row || quiet < -1 ? 0 : quiet < 1 ? row.count : isAddress(key) ? 0 : row.count - Math.floor(quiet)
    return row && count > 0 ? { ...row, count } : { key, count: 0, until: null, at: now }
  })
  const wait = Math.max(0, ...old.map(r => (isAddress(r.key) ? (r.count < 20 ? 0 : r.at + WINDOW - now) : (r.until ?? 0) - now)))
  if (wait) return { wait, rows: [] }
  return { wait, rows: old.map(r => { if (isAddress(r.key)) return { ...r, count: r.count + 1 }; const count = Math.min(MOST, r.count + 1); return { ...r, count, at: now, until: count < 5 ? null : now + Math.min(WINDOW, 2 ** (count - 5) * MINUTE) } }) }
}
/**
 * It was right, so this one try does not count. Only a whole sign-in, with the code, forgets the wrong ones before it: whoever knows just the password
 * could guess codes for ever. An address never forgets them: somebody could sign in as themselves between guesses at others.
 */
export const tryWorked = (rows: Tries[], whole: boolean): Tries[] => rows.map(r => ({ ...r, count: whole && !isAddress(r.key) ? 0 : Math.max(0, r.count - 1), until: null }))
