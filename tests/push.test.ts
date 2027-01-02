import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { pushInput } from '../shared/inputs.ts'
import { FIRST_ID, wantsNotice } from '../shared/team.ts'
import { db, notifications, sessions } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { duty } from '../server/lib/duty.ts'
import { setAccount } from '../server/lib/settings.ts'
import { notify } from '../server/services/activity.ts'
import { firstPerson, savePerson } from '../server/services/members.ts'
import { sendNotices } from '../server/services/notices.ts'
import { addPhone, encrypt, pushNews, pushView, removePhone, tryPush } from '../server/services/push.ts'

const MIN = 60_000, b64 = (data: Buffer | Uint8Array) => Buffer.from(data).toString('base64url')
let now = Date.parse('2027-03-01T15:00:00Z'), answer = 201, sent: { to: string; headers: Record<string, string>; body: Buffer }[] = []
const visitor = (sessionId: string | null) => ({ person: firstPerson(), as: null, door: 'team' as const, sessionId, still: () => true })
const signIn = (id: string, device = 'Safari on iPhone') => db.insert(sessions).values({ id, memberId: FIRST_ID, createdAt: now, seenAt: now, endsAt: now + 30 * 24 * 60 * MIN, device }).run()
function makePhone(name: string) {
  const keys = createECDH('prime256v1'), auth = Buffer.alloc(16, name)
  keys.generateKeys()
  const read = (body: Buffer) => {
    const salt = body.subarray(0, 16), from = body.subarray(21, 21 + body[20]), sealed = body.subarray(21 + body[20])
    const secret = Buffer.from(hkdfSync('sha256', keys.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), from]), 32))
    const open = createDecipheriv('aes-128-gcm', Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16)), Buffer.from(hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12)))
    open.setAuthTag(sealed.subarray(-16))
    return JSON.parse(Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]).subarray(0, -1).toString())
  }
  return { read, subscription: { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: b64(keys.getPublicKey()), auth: b64(auth) } } }
}

beforeAll(() => { seed(); setAccount({ ownerName: 'Robin Reed', timezone: 'UTC' }) })
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: now += 60 * MIN })
  vi.stubGlobal('fetch', async (to: string, init: { headers: Record<string, string>; body: Uint8Array }) => { sent.push({ to, headers: init.headers, body: Buffer.from(init.body) }); return new Response(null, { status: answer }) })
  db.delete(notifications).run(); db.delete(sessions).run(); savePerson(FIRST_ID, { notices: {} })
  await pushNews(); answer = 201; sent = []
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('locks a message the way RFC 8291 shows it in its example', async () => {
  const as = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', raw = Buffer.from(as, 'base64url')
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) }, P256 = { name: 'ECDH', namedCurve: 'P-256' }
  const own = { publicKey: await crypto.subtle.importKey('jwk', jwk, P256, true, []), privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, P256, true, ['deriveBits']) }
  const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }
  expect(b64(await encrypt('When I grow up, I want to be a watermelon', keys, own, new Uint8Array(Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url')))))
    .toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN')
})

it('reaches the phone with what stands under the bell, signed with the key the phone was given', async () => {
  const phone = makePhone('one'); signIn('s1')
  await addPhone(visitor('s1'), phone.subscription)
  now += MIN; vi.setSystemTime(now)
  notify('Maya Chen texted you', { kind: 'message', body: 'See you at 3', link: '/conversations/7' }); await pushNews(); await pushNews()
  expect(sent.map(s => [s.to, phone.read(s.body)])).toEqual([[phone.subscription.endpoint, { id: db.select().from(notifications).get()!.id, title: 'Maya Chen texted you', body: 'See you at 3', link: '/conversations/7' }]])
  const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(sent[0].headers.authorization)!, [head, claims, signature] = token.split('.'), ECDSA = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }, bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'))
  expect(key).toBe((await pushView(visitor('s1'))).key)
  expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({ aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: 'https://homou.io' })
  expect(await crypto.subtle.verify(ECDSA, await crypto.subtle.importKey('raw', bytes(key), ECDSA, false, ['verify']), bytes(signature), new TextEncoder().encode(`${head}.${claims}`))).toBe(true)
  expect(sent[0].headers).toMatchObject({ ttl: '86400', urgency: 'high', 'content-encoding': 'aes128gcm' })
})

it('leaves out what is not chosen for push, and what was there before the phone', async () => {
  notify('From before', { kind: 'message' }); now += MIN; vi.setSystemTime(now); await pushNews()
  const phone = makePhone('two'); signIn('s2'); await addPhone(visitor('s2'), phone.subscription); await pushNews()
  savePerson(FIRST_ID, { notices: { message: { computer: false }, task: { crm: false, computer: true } } })
  now += MIN; vi.setSystemTime(now)
  notify('Ava texted you', { kind: 'message' }); notify('Missed call from Ava', { kind: 'call' }); notify('Due now: Call Ava', { kind: 'task' }); notify('Your OK is needed', { kind: 'question' })
  await pushNews()
  expect(sent.map(s => phone.read(s.body).title).sort()).toEqual(['Due now: Call Ava', 'Your OK is needed'])
})

it('stops with the sign-in, when it is turned off, when the phone is gone, and while the CRM is somewhere else or on hold', async () => {
  const say = async () => { sent = []; now += MIN; vi.setSystemTime(now); notify(`News ${now}`); await pushNews(); return sent.map(s => s.to.split('/').at(-1)).sort() }
  for (const id of ['a', 'b', 'c']) { signIn(id); await addPhone(visitor(id), makePhone(id).subscription) }
  expect((await pushView(visitor('b'))).phones).toEqual(['a', 'b', 'c'].map(id => ({ id, device: 'Safari on iPhone', here: id === 'b' })))
  expect(await say()).toEqual(['a', 'b', 'c'])
  db.delete(sessions).run(); signIn('b'); signIn('c'); expect(await say()).toEqual(['b', 'c'])
  removePhone(visitor('b'), 'b'); expect(await say()).toEqual(['c'])
  for (const why of ['asleep', 'held'] as const) { const spy = vi.spyOn(duty, why).mockReturnValue(true); expect(await say()).toEqual([]); spy.mockRestore() }
  const mine = vi.spyOn(duty, 'mine').mockReturnValue(false); expect(await say()).toEqual(['c']); mine.mockRestore()
  expect(await say()).toEqual(['c'])
  answer = 410; expect(await say()).toEqual(['c']); expect(await say()).toEqual([])
  expect((await pushView(visitor('c'))).phones).toEqual([])
})

it('also brings what another computer wrote down earlier, or with a clock that runs ahead, and each line once', async () => {
  const phone = makePhone('two-computers'); signIn('s3'); await addPhone(visitor('s3'), phone.subscription)
  const comes = async (title: string, createdAt: number) => { db.insert(notifications).values({ title, kind: 'message', createdAt }).run(); await pushNews() }
  now += MIN; vi.setSystemTime(now)
  await comes('Here', now); await comes('Came late', now - 30_000); await comes('Runs ahead', now + 5 * MIN); await comes('Here again', now + 1); await comes('From last week', now - 7 * 24 * 60 * MIN)
  now += 2 * MIN; vi.setSystemTime(now); await pushNews()
  expect(sent.map(s => phone.read(s.body).title)).toEqual(['Here', 'Came late', 'Runs ahead', 'Here again'])
})

it('stays off when it was turned off from another device, until the phone itself turns it on again', async () => {
  const { subscription } = makePhone('far'), on = async () => (await pushView(visitor('far'))).phones.length
  signIn('far'); await addPhone(visitor('far'), subscription); removePhone(visitor('home'), 'far')
  await addPhone(visitor('far'), { ...subscription, again: true }); expect(await on()).toBe(0)
  await addPhone(visitor('far'), subscription); expect(await on()).toBe(1)
  signIn('later'); await addPhone(visitor('later'), { ...subscription, again: true }); expect((await pushView(visitor('later'))).phones.map(p => p.id)).toEqual(['later'])
})

it('tries one on the phone it is asked from, and says so when that does not work', async () => {
  const phone = makePhone('try'); signIn('t')
  await expect(tryPush(visitor('t'))).rejects.toThrow('Turn notifications on for this phone first')
  await expect(addPhone(visitor(null), phone.subscription)).rejects.toThrow('sign in there first')
  await addPhone(visitor('t'), phone.subscription); await tryPush(visitor('t'))
  expect(phone.read(sent[0].body).title).toBe('This is how it looks')
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  answer = 403; await expect(tryPush(visitor('t'))).rejects.toThrow('did not go out')
  error.mockRestore()
})

it('only sends to the push services of browsers', () => {
  const { keys } = makePhone('x').subscription, takes = (endpoint: string) => pushInput.safeParse({ endpoint, keys }).success
  for (const host of ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'wns2-by3p.notify.windows.com']) expect(takes(`https://${host}/x`)).toBe(true)
  for (const other of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://push.apple.com.example.com/x', 'https://evilpush.apple.com.example.com', 'https://notpush.apple.com/x', 'nothing']) expect(takes(other)).toBe(false)
})

it('goes by what was chosen for messages and meetings until the finer kinds are chosen', () => {
  expect(wantsNotice({ message: { email: false } }, 'call', 'email', false)).toBe(false)
  expect(wantsNotice({ message: { email: false }, call: { email: true } }, 'call', 'email', false)).toBe(true)
  expect(wantsNotice({ meeting: { computer: false } }, 'soon', 'computer', true)).toBe(false)
  expect(wantsNotice({ message: { crm: false } }, 'form', 'computer', true)).toBe(false)
  expect([wantsNotice({ message: { email: false } }, 'automation', 'email', false), wantsNotice({ mention: { email: false } }, 'automation', 'email', false), wantsNotice({ message: { crm: false } }, 'automation', 'crm', false)]).toEqual([true, false, false])
  expect([wantsNotice({}, 'message', 'email', true), wantsNotice({}, 'message', 'email', false), wantsNotice({}, 'message', 'text', false)]).toEqual([false, true, false])
})

it('tells somebody alone about their day only once they choose it', async () => {
  const { createTask } = await import('../server/services/tasks.ts'), titles = () => db.select().from(notifications).all().map(n => n.title)
  vi.setSystemTime(now = Date.parse('2027-03-03T08:30:00Z'))
  createTask({ title: 'Call Maya', dueAt: now + 60 * MIN })
  await sendNotices(now); expect(titles()).toEqual([])
  savePerson(FIRST_ID, { notices: { summary: { crm: true } } })
  await sendNotices(now); await sendNotices(now + MIN); expect(titles()).toEqual(['Today: 1 task'])
})
