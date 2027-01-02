import { gt, inArray } from 'drizzle-orm'
import type { z } from 'zod'
import type { pushInput } from '../../shared/inputs.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { PushView } from '../../shared/views.ts'
import { db, notifications, sessions } from '../db/index.ts'
import { asCrm, changed, onTopics } from '../lib/bus.ts'
import type { Visitor } from '../lib/door.ts'
import { duty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { getSetting, setSecret } from '../lib/settings.ts'
import { memberOf, wants } from './members.ts'
import { sessionWorks } from './sign-in.ts'

type Phone = Pick<z.infer<typeof pushInput>, 'endpoint' | 'keys'> & { sessionId: string; memberId: string }
type Push = { publicKey: string; privateKey: JsonWebKey; phones: Phone[]; off?: string[] }
type News = Pick<typeof notifications.$inferSelect, 'id' | 'title' | 'body' | 'link'>

const SETTING = 'push', { subtle } = crypto
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }, ECDSA = { name: 'ECDSA', namedCurve: 'P-256' }
const HOUR = 3_600_000, MOST_OFF = 50, LOOKS_BACK = 600_000, DAY_IN_SECONDS = 86_400, RECORD_SIZE = 4096, LAST_RECORD = 2
const bytes = (base64url: string) => new Uint8Array(Buffer.from(base64url, 'base64url'))
const text = (words: string) => new Uint8Array(Buffer.from(words))
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts))
const base64url = (data: ArrayBuffer | Uint8Array) => Buffer.from(data as Uint8Array).toString('base64url')

async function hkdf(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const key = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}
export const newKeys = async () => await subtle.generateKey(ECDH, true, ['deriveBits']) as CryptoKeyPair
export async function encrypt(plain: string, keys: Phone['keys'], own: CryptoKeyPair, salt: Uint8Array<ArrayBuffer>) {
  const theirs = bytes(keys.p256dh), mine = new Uint8Array(await subtle.exportKey('raw', own.publicKey))
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', theirs, ECDH, false, []) }, own.privateKey, 256))
  const secret = await hkdf(shared, bytes(keys.auth), join(text('WebPush: info\0'), theirs, mine), 32)
  const key = await subtle.importKey('raw', await hkdf(secret, salt, text('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt'])
  const iv = await hkdf(secret, salt, text('Content-Encoding: nonce\0'), 12), size = Buffer.alloc(4)
  size.writeUInt32BE(RECORD_SIZE)
  return join(salt, size, Uint8Array.of(mine.length), mine, new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, join(text(plain), Uint8Array.of(LAST_RECORD)))))
}

const saved = () => getSetting<Push>(SETTING)
async function push(): Promise<Push> {
  if (saved()) return saved()!
  const keys = await newKeys(), made = { publicKey: base64url(await subtle.exportKey('raw', keys.publicKey)), privateKey: await subtle.exportKey('jwk', keys.privateKey), phones: [] }
  if (!saved()) setSecret(SETTING, made)
  return saved()!
}
const passes = new Map<string, { pass: string; until: number }>()
async function passFor(origin: string, { publicKey, privateKey }: Push) {
  const now = Date.now(), had = passes.get(origin + publicKey)
  if (had && had.until > now) return had.pass
  const part = (value: object) => base64url(text(JSON.stringify(value)))
  const said = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: origin, exp: Math.floor((now + 12 * HOUR) / 1000), sub: 'https://homou.io' })}`
  const { kty, crv, x, y, d } = privateKey, key = await subtle.importKey('jwk', { kty, crv, x, y, d }, ECDSA, false, ['sign'])
  const pass = `vapid t=${said}.${base64url(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(said)))}, k=${publicKey}`
  passes.set(origin + publicKey, { pass, until: now + 6 * HOUR })
  return pass
}

const sessionsOf = (phones: Phone[]) => asCrm(() => new Map(db.select().from(sessions).where(inArray(sessions.id, phones.map(p => p.sessionId))).all().filter(s => sessionWorks(s)).map(s => [s.id, s])))
function keep(change: (phones: Phone[]) => Phone[], off = saved()!.off) {
  const now = saved()!, signedIn = sessionsOf(now.phones)
  setSecret(SETTING, { ...now, off, phones: change(now.phones.filter(p => signedIn.has(p.sessionId))) })
  changed('me')
}
export async function pushView({ person, sessionId }: Visitor): Promise<PushView> {
  const { publicKey, phones } = await push(), signedIn = sessionsOf(phones)
  return { key: publicKey, phones: phones.filter(p => p.memberId === person.id && signedIn.has(p.sessionId)).map(p => ({ id: p.sessionId, device: signedIn.get(p.sessionId)!.device, here: p.sessionId === sessionId })) }
}
export async function addPhone({ person, sessionId }: Visitor, { endpoint, keys, again }: z.infer<typeof pushInput>) {
  if (!sessionId) throw new AppError('Open the CRM on your phone and sign in there first')
  const { off = [], phones } = await push()
  if (again && off.includes(endpoint)) return
  if (!phones.length) unseen()
  keep(phones => [...phones.filter(p => p.sessionId !== sessionId && p.endpoint !== endpoint), { endpoint, keys, sessionId, memberId: person.id }], off.filter(e => e !== endpoint))
}
export function removePhone({ person }: Visitor, sessionId: string) {
  const phone = saved()?.phones.find(p => p.sessionId === sessionId && p.memberId === person.id)
  if (phone) keep(phones => phones.filter(p => p.endpoint !== phone.endpoint), [...saved()!.off ?? [], phone.endpoint].slice(-MOST_OFF))
}

async function send(phone: Phone, { id, title, body, link }: News) {
  const words = JSON.stringify({ id, title: title.slice(0, 150), body: body?.slice(0, 300), link }), { origin, hostname } = new URL(phone.endpoint)
  const answer = await fetch(phone.endpoint, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000), body: await encrypt(words, phone.keys, await newKeys(), crypto.getRandomValues(new Uint8Array(16))),
    headers: { authorization: await passFor(origin, await push()), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(DAY_IN_SECONDS), urgency: 'high' },
  })
  if ([404, 410].includes(answer.status)) return keep(phones => phones.filter(p => p.endpoint !== phone.endpoint))
  if (!answer.ok) throw new Error(`${hostname} answered ${answer.status}: ${(await answer.text()).slice(0, 200)}`)
}
export async function tryPush({ person, sessionId }: Visitor) {
  const phone = saved()?.phones.find(p => p.sessionId === sessionId && p.memberId === person.id)
  if (!phone) throw new AppError('Turn notifications on for this phone first')
  await send(phone, { id: 'test', title: 'This is how it looks', body: 'A tap brings you to what it is about.', link: '/settings/notifications' }).catch(err => {
    console.error('[push]', (err as Error).message)
    throw new AppError('The notification did not go out. Turn it off and on again on this phone, then try once more.', { status: 502, code: 'push' })
  })
}

const lineOf = (n: typeof notifications.$inferSelect) => `${n.id} ${n.createdAt}`
let seen = new Set<string>()
function unseen() {
  const lately = db.select().from(notifications).where(gt(notifications.createdAt, Date.now() - LOOKS_BACK)).orderBy(notifications.createdAt).all(), fresh = lately.filter(n => !seen.has(lineOf(n)))
  seen = new Set(lately.map(lineOf))
  return fresh.filter(n => !n.readAt || n.readAt <= n.createdAt)
}
export async function pushNews() {
  const phones = saved()?.phones ?? [], news = phones.length ? unseen() : []
  if (!news.length || duty.asleep() || duty.held()) return
  const signedIn = sessionsOf(phones)
  await Promise.all(news.flatMap(n => {
    const person = memberOf(n.memberId ?? FIRST_ID)
    if (person?.status !== 'active' || !wants(person, n.kind ?? 'trouble', 'computer')) return []
    return phones.filter(p => p.memberId === person.id && signedIn.has(p.sessionId)).map(p => send(p, n).catch(err => console.error('[push]', (err as Error).message)))
  }))
}
export function startPush() {
  unseen()
  onTopics(topics => { if (topics.includes('notifications')) void pushNews() })
}
