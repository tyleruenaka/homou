import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { activities, calls, contacts, db, files, messages, notes, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { removeSetting, setSetting } from '../server/lib/settings.ts'
import { VOICE_FUNCTION } from '../server/providers/twilio-function.ts'
import { changeState, defaultLine, getState, readyState, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { syncNow, tick } from '../server/providers/twilio-sync.ts'
import { createContact, findByAddress, getContact, updateContact } from '../server/services/contacts.ts'
import { listMessages } from '../server/services/conversations.ts'
import { saveFile } from '../server/services/files.ts'
import { deliverDue, recoverStuck, retryMessage, sendMessage } from '../server/services/messages.ts'
import { notAContact } from '../server/services/strangers.ts'
import { deleteContacts, bringBack } from '../server/services/trash.ts'
import { SID, TOKEN, startFakeTwilio } from './fake-twilio.ts'

const LINE = '+14155550199'
let fake: Awaited<ReturnType<typeof startFakeTwilio>>
let n = 0
const person = () => `+1628555${String(2000 + ++n)}`
const events: CrmEvent[] = []
const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747/api/phone${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const call = async (method: string, path: string, body?: unknown) => { const res = await req(method, path, body); return { status: res.status, ...(await res.json() as any) } }
const asked = (re: RegExp) => fake.requests.filter(r => re.test(`${r.method} ${r.path}`))

beforeAll(() => { seed(); onEvent(e => { events.push(e) }); Object.assign(timing, { buildPoll: 1, lookups: [5, 5], sendTimeout: 300, retry: 1 }) })
beforeEach(async () => {
  await fake?.close()
  for (const key of ['phone', 'phone_pictures', 'phone_sync', 'phone_texting', 'phone_settings', 'practice_mode']) removeSetting(key)
  fake = await startFakeTwilio()
  useFakeTwilio(fake.url)
  await eventsSettled(); events.length = 0
})
afterAll(() => fake.close())

/** A connected line, as most tests need it. `registered`: US carriers take its texts. */
async function online(extra = {}, registered = true) {
  const number = fake.addNumber(LINE, extra)
  await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
  const status = await call('POST', '/use', { sid: number.sid, takeOver: true })
  expect(status).toMatchObject({ status: 200, connected: true })
  if (registered) fake.messaging.push({ sid: 'MGregistered', numbers: [number.sid], campaign: 'VERIFIED' })
  changeState(s => { for (const l of s.lines) l.readyAt = Date.now() - 600_000 }) // Connected ten minutes ago, so calls can have ended since.
  await syncNow()
  fake.requests.length = 0
  return number
}

describe('connecting', () => {
  it('swaps the auth token for a key and never keeps the token', async () => {
    fake.addNumber(LINE)
    const status = await call('POST', '/connect', { accountSid: ` ${SID} `, authToken: TOKEN })
    expect(status).toMatchObject({ connected: false, accountName: 'Robin Studio', number: null, numbers: [{ phoneNumber: LINE, sms: true, voice: true, usedBy: null }] })
    const stored = db.select().from(settings).where(eq(settings.key, 'phone')).get()!
    expect(stored.secret).toBe(true)
    expect(JSON.stringify(getState())).not.toContain(TOKEN)
    expect(JSON.stringify(status)).not.toMatch(/secret-|SK0|bbbb/)
    expect(asked(/IncomingPhoneNumbers/).every(r => r.user.startsWith('SK'))).toBe(true)
  })
  it('explains a wrong token, a mixed-up id and a trial account, and saves nothing', async () => {
    expect((await call('POST', '/connect', { accountSid: SID, authToken: 'c'.repeat(32) })).error).toMatch(/did not accept that pair/)
    expect((await call('POST', '/connect', { accountSid: `SK${'1'.repeat(32)}`, authToken: TOKEN })).error).toMatch(/starts with AC/)
    fake.account.type = 'Trial'
    expect(await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })).toMatchObject({ status: 409, code: 'trial', data: { link: expect.stringContaining('twilio.com') } })
    expect(getState()).toBeNull()
    expect(fake.keys.size).toBe(0)
  })
  it('sets the number up, then disconnecting puts every old setting back', async () => {
    const number = await online()
    const { domain, appSid } = getState()!
    expect(number).toMatchObject({ voice_url: `https://${domain}/voice`, sms_url: '' })
    const [service] = [...fake.services.values()]
    expect(service.deployed).toBe(true)
    expect(service.files[0]).toContain('exports.handler')
    expect(service.files[0]).toMatch(/name="Visibility"\r\n\r\nprotected/)
    expect(Object.fromEntries(service.variables.map((v: any) => [v.key, v.value]))).toMatchObject({ CRM_NUMBER: LINE, RECORD_CALLS: 'false', RING_SECONDS: '20' })
    expect(fake.apps.get(appSid!)!.VoiceUrl).toBe(`https://${domain}/voice`)
    expect(await call('POST', '/disconnect', {})).toMatchObject({ connected: false, accountName: null, number: null })
    expect(number).toMatchObject({ voice_url: 'https://demo.twilio.com/welcome/voice/', sms_url: 'https://demo.twilio.com/welcome/sms/reply/' })
    expect([fake.services.size, fake.apps.size, getState()]).toEqual([0, 0, null])
    expect(fake.numbers).toHaveLength(1)
  })
  it('asks before taking a number from another tool, and restores it afterwards', async () => {
    const was = { voice_url: 'https://services.leadconnectorhq.com/voice', sms_url: 'https://services.leadconnectorhq.com/sms', voice_application_sid: 'APold', trunk_sid: 'TKold' }
    const number = fake.addNumber(LINE, was)
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    expect(await call('POST', '/use', { sid: number.sid })).toMatchObject({ status: 409, code: 'number_in_use', data: { usedBy: 'GoHighLevel' } })
    expect(number).toMatchObject(was)
    expect(fake.services.size).toBe(0)
    await call('POST', '/use', { sid: number.sid, takeOver: true })
    expect(number).toMatchObject({ voice_application_sid: '', trunk_sid: '', sms_url: was.sms_url })
    await call('POST', '/disconnect', {})
    expect(number).toMatchObject(was)
  })
  it('leaves the number alone on disconnect when somebody pointed it elsewhere since', async () => {
    const number = await online()
    number.voice_url = 'https://new-tool.example.com'
    await call('POST', '/disconnect', {})
    expect(number.voice_url).toBe('https://new-tool.example.com')
  })
  it.each([/serverless\/v1\/Services$/, /Versions$/, /\/Builds$/, /Status$/, /\/Environments$/, /Variables$/, /Deployments$/, /Applications\.json$/, /POST .*IncomingPhoneNumbers\/PN/])('rolls everything back when setup breaks at %s', async step => {
    const number = fake.addNumber(LINE, { voice_url: 'https://old.example.com/voice' })
    const before = { ...number }
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    fake.break(step, 'fail', 3)
    expect((await call('POST', '/use', { sid: number.sid, takeOver: true })).status).toBeGreaterThanOrEqual(400)
    expect(number).toEqual(before)
    expect([fake.services.size, fake.apps.size, readyState()]).toEqual([0, 0, null])
    fake.trouble.length = 0
    expect(await call('POST', '/use', { sid: number.sid, takeOver: true })).toMatchObject({ connected: true, number: LINE })
  })
  it('restores the number even when the answer to the last step got lost', async () => {
    const number = fake.addNumber(LINE, { voice_url: 'https://old.example.com/voice' })
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    fake.break(/POST .*IncomingPhoneNumbers\/PN/, 'lose')
    expect((await call('POST', '/use', { sid: number.sid, takeOver: true })).status).toBe(502)
    expect(number.voice_url).toBe('https://old.example.com/voice')
  })
  it('keeps trying to undo in the background when the undo fails too', async () => {
    const number = fake.addNumber(LINE, { voice_url: 'https://old.example.com/voice' })
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    fake.break(/POST .*IncomingPhoneNumbers\/PN/, 'lose', 2) // The change and the first undo.
    fake.break(/DELETE/, 'fail', 1)
    await call('POST', '/use', { sid: number.sid, takeOver: true })
    expect((await call('GET', '/status')).problem).toMatch(/keeps trying/)
    fake.trouble.length = 0
    await tick(Date.now() + 10 * 60_000)
    expect(number.voice_url).toBe('https://old.example.com/voice')
    expect(fake.services.size).toBe(0)
    expect(await call('GET', '/status')).toMatchObject({ problem: null, accountName: 'Robin Studio' })
  })
  const monthly = { amount: 1.15, currency: 'USD' }, buy = (price = monthly) => call('POST', '/buy', { phoneNumber: '+16285550142', monthly: price })
  it('buys only through the buy route, for the price that was shown, and never twice', async () => {
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    const res = await req('GET', '/available?areaCode=628')
    expect(await res.json()).toEqual(expect.arrayContaining([{ phoneNumber: '+16285550142', label: 'San Francisco, CA', sms: true, voice: true, monthly }]))
    expect((await call('GET', '/available?areaCode=12')).error).toMatch(/3 digits/)
    expect(asked(/POST .*IncomingPhoneNumbers\.json/)).toHaveLength(0)
    expect(await buy({ amount: 1, currency: 'USD' })).toMatchObject({ status: 409, code: 'search_again' })
    fake.break(/POST .*IncomingPhoneNumbers\.json/, 'drop')
    expect(await buy()).toMatchObject({ status: 502, error: expect.stringMatching(/was not bought/) })
    expect([fake.numbers.length, asked(/POST .*IncomingPhoneNumbers\.json/).length]).toEqual([0, 1])
    fake.break(/POST .*IncomingPhoneNumbers\.json/, 'lose')
    const both = await Promise.all([buy(), buy()])
    expect(both.map(r => r.status).sort()).toEqual([200, 409])
    expect(await buy()).toMatchObject({ status: 409, code: 'already_here' })
    expect([fake.numbers.length, asked(/POST .*IncomingPhoneNumbers\.json/).length]).toEqual([1, 2])
    expect(defaultLine()?.number).toBe('+16285550142')
  })
  it('says the number is owned when setup fails right after buying it', async () => {
    await call('POST', '/connect', { accountSid: SID, authToken: TOKEN })
    await req('GET', '/available?areaCode=628')
    fake.break(/\/Builds$/, 'fail')
    expect((await buy()).error).toMatch(/is yours.*not pay twice/)
    expect((await call('GET', '/status')).numbers).toMatchObject([{ phoneNumber: '+16285550142', usedBy: null }])
  })
  it('can forget a line whose key was deleted at Twilio', async () => {
    await online()
    fake.keys.clear()
    expect(await call('POST', '/disconnect', {})).toMatchObject({ status: 502, code: 'cannot_restore' })
    expect(readyState()).not.toBeNull()
    expect(await call('POST', '/disconnect', { force: true })).toMatchObject({ connected: false, accountName: null })
  })
  it('changes the greeting and the ring time without a new setup', async () => {
    await online()
    expect(await call('PATCH', '/settings', { voicemailGreeting: 'Hi, this is Robin.', ringSeconds: 30 })).toMatchObject({ voicemailGreeting: 'Hi, this is Robin.', ringSeconds: 30 })
    const [service] = [...fake.services.values()]
    expect(Object.fromEntries(service.variables.map((v: any) => [v.key, v.value]))).toMatchObject({ GREETING: 'Hi, this is Robin.', RING_SECONDS: '30' })
    expect(asked(/Builds/)).toHaveLength(0)
    expect((await call('PATCH', '/settings', { voicemailGreeting: 'é'.repeat(300) })).status).toBe(400)
  })
  it('reports where US texting registration stands', async () => {
    const number = await online({}, false)
    const texting = async () => (await call('GET', '/status')).lines[0].texting
    expect(await texting()).toMatchObject({ state: 'missing', link: '/settings/phone/registration' })
    fake.messaging.push({ sid: 'MGother', numbers: ['PNx'], campaign: 'VERIFIED' }, { sid: 'MGmine', numbers: [number.sid], campaign: 'IN_PROGRESS' })
    await call('POST', '/sync', {})
    expect(await texting()).toMatchObject({ state: 'waiting', message: expect.stringMatching(/^Registration in review/) })
    Object.assign(fake.messaging[1], { campaign: 'FAILED', errors: [{ description: 'The website does not work.' }] })
    await call('POST', '/sync', {})
    expect(await texting()).toMatchObject({ state: 'refused', message: expect.stringMatching(/website does not work/) })
    fake.messaging[1].campaign = 'VERIFIED'
    await call('POST', '/sync', {})
    // Only a text that arrived shows that carriers have it.
    expect(await texting()).toMatchObject({ state: 'setting_up', message: expect.stringMatching(/^Carriers are setting it up/) })
    fake.text(LINE, '+13125550147', 'Hi', { direction: 'outbound-api', status: 'delivered' })
    await call('POST', '/sync', {})
    expect(await texting()).toMatchObject({ state: 'registered', message: 'Registered for texts.', link: null })
  })
  it('signs a browser token that only the key can make', async () => {
    expect((await call('GET', '/token')).code).toBe('not_connected')
    await online()
    const { token, identity } = await call('GET', '/token')
    const [head, claims] = token.split('.').slice(0, 2).map((p: string) => JSON.parse(Buffer.from(p, 'base64url').toString()))
    expect(head).toEqual({ typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' })
    expect(claims).toMatchObject({ sub: SID, iss: getState()!.keySid, grants: { identity, voice: { incoming: { allow: true }, outgoing: { application_sid: getState()!.appSid } } } })
  })
})

describe('texts', () => {
  it('sends, then follows the delivery state', async () => {
    await online()
    const c = createContact({ name: 'Ana Text', phone: person() })
    const sent = await sendMessage({ contactId: c.id, channel: 'sms', body: 'Hello Ana' })
    expect(sent).toMatchObject({ status: 'sent', provider: 'twilio', fromAddress: LINE, providerId: fake.messages[0].sid })
    expect(fake.messages[0]).toMatchObject({ from: LINE, to: c.phone, body: 'Hello Ana' })
    fake.messages[0].status = 'delivered'
    await syncNow()
    expect(listMessages({ contactId: c.id })[0].status).toBe('delivered')
  })
  it('explains a carrier block and a plain refusal', async () => {
    await online()
    const c = createContact({ name: 'Bo Block', phone: person() })
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'one' })
    Object.assign(fake.messages[0], { status: 'undelivered', error_code: 30034 })
    await syncNow()
    expect(listMessages({ contactId: c.id })[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/not registered.*Settings, Phone numbers/) })
    fake.break(/POST .*Messages/, 21614)
    expect(await sendMessage({ contactId: c.id, channel: 'sms', body: 'two' })).toMatchObject({ status: 'failed', error: expect.stringMatching(/landline/) })
  })
  it('finds a text whose answer got lost instead of sending it twice', async () => {
    await online()
    const c = createContact({ name: 'Cy Lost', phone: person() })
    fake.break(/POST .*Messages/, 'lose')
    expect(await sendMessage({ contactId: c.id, channel: 'sms', body: 'only once' })).toMatchObject({ status: 'sent', providerId: fake.messages[0].sid, error: null })
    expect(asked(/POST .*Messages/)).toHaveLength(1)
    await syncNow()
    expect(listMessages({ contactId: c.id })).toHaveLength(1)
  })
  it('marks a text as checking, and looks again before a second try', async () => {
    await online()
    const c = createContact({ name: 'Di Unsure', phone: person() })
    fake.break(/POST .*Messages/, 'lose')
    fake.break(/GET .*Messages/, 'fail', Infinity)
    const lookups = timing.lookups = Array<number>(10_000).fill(5)
    const sending = sendMessage({ contactId: c.id, channel: 'sms', body: 'maybe' })
    await vi.waitFor(() => {
      expect(asked(/GET .*Messages/).length).toBeGreaterThan(5)
      expect(listMessages({ contactId: c.id })[0]).toMatchObject({ status: 'sending', error: expect.stringMatching(/Checking/) })
    }, 10_000).finally(() => { lookups.length = 0 })
    const m = await sending
    timing.lookups = [5, 5]; fake.trouble.length = 0
    expect(m).toMatchObject({ status: 'failed', error: expect.stringMatching(/cannot go out twice/) })
    expect(await retryMessage(m.id)).toMatchObject({ status: 'sent', providerId: fake.messages[0].sid })
    expect(asked(/POST .*Messages/)).toHaveLength(1)
  })
  it('recovers a text that was going out when the CRM closed', async () => {
    await online()
    const c = createContact({ name: 'Ed Crash', phone: person() })
    const m = await sendMessage({ contactId: c.id, channel: 'sms', body: 'before the crash' })
    db.update(messages).set({ status: 'sending', providerId: null }).where(eq(messages.id, m.id)).run()
    recoverStuck()
    await syncNow()
    expect(listMessages({ contactId: c.id })).toMatchObject([{ id: m.id, status: 'sent', providerId: fake.messages[0].sid, error: null }])
  })
  it('looks before a second try also when the CRM was closed in between', async () => {
    await online()
    const c = createContact({ name: 'Eve Restart', phone: person() }), m = await sendMessage({ contactId: c.id, channel: 'sms', body: 'my reminder' })
    // It never heard that this one went out, and nothing that only lives in memory is left.
    const forget = () => db.update(messages).set({ status: 'failed', providerId: null, error: 'Twilio did not answer' }).where(eq(messages.id, m.id)).run()
    forget()
    expect(await retryMessage(m.id)).toMatchObject({ status: 'sent', providerId: fake.messages[0].sid })
    expect(asked(/POST .*Messages/)).toHaveLength(1)
    // Twilio had it and it never arrived, so this time it does go out.
    forget(); Object.assign(fake.messages[0], { status: 'undelivered', error_code: 30003 })
    await retryMessage(m.id)
    expect(asked(/POST .*Messages/)).toHaveLength(2)
  })
  it('does not mistake a failed first try for a new text', async () => {
    await online()
    const c = createContact({ name: 'Fi Retry', phone: person() })
    const m = await sendMessage({ contactId: c.id, channel: 'sms', body: 'again' })
    Object.assign(fake.messages[0], { status: 'failed', error_code: 30003 })
    await syncNow()
    await retryMessage(m.id)
    await syncNow()
    expect(listMessages({ contactId: c.id })).toHaveLength(1)
  })
  it('never turns a real text into practice, or a practice one into a real one', async () => {
    setSetting('practice_mode', true)
    const c = createContact({ name: 'Hal Later', phone: person() }), later = () => ({ contactId: c.id, channel: 'sms' as const, scheduledAt: Date.now() + 5 })
    const status = (id: string) => { const m = listMessages({ contactId: c.id }).find(m => m.id === id)!; return [m.status, m.simulated] }
    const due = async () => { await new Promise(r => setTimeout(r, 10)); await deliverDue() }
    const practice = await sendMessage({ ...later(), body: 'just testing' })
    await online()
    await due()
    expect(status(practice.id)).toEqual(['sent', true])
    const real = await sendMessage({ ...later(), body: 'for real' })
    await call('POST', '/disconnect', {})
    await due()
    expect(status(real.id)).toEqual(['failed', false])
    expect(db.select().from(notifications).all().at(-1)).toMatchObject({ title: 'Your text to Hal Later was not sent', body: expect.stringMatching(/Connect Twilio/) })
    expect(fake.messages).toHaveLength(0)
  })
  it('brings in new texts once, adds unknown people, and only automates new ones', async () => {
    const friend = createContact({ name: 'Gil Known', phone: person() }), stranger = person(), old = person()
    fake.text(friend.phone!, LINE, 'from last week', { date_created: new Date(Date.now() - 7 * 86_400_000).toUTCString() })
    fake.text(old, LINE, 'old stranger', { date_created: new Date(Date.now() - 7 * 86_400_000).toUTCString() })
    await online()
    await eventsSettled()
    expect(listMessages({ contactId: friend.id })).toMatchObject([{ body: 'from last week', direction: 'in' }])
    expect(findByAddress({ phone: old })).toBeNull()
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(0)
    fake.text(stranger, LINE, 'Hi, saw your site')
    await syncNow(); await syncNow()
    await eventsSettled()
    const c = findByAddress({ phone: stranger })!
    expect(listMessages({ contactId: c.id })).toHaveLength(1)
    expect(events.filter(e => e.type === 'message.received').map(e => e.contactId)).toEqual([c.id])
  })
  it('reads every page of a burst, and asks once when nothing is new', async () => {
    await online()
    db.update(messages).set({ status: 'delivered' }).where(eq(messages.direction, 'out')).run()
    const from = person(), now = Date.now()
    await tick(now)
    for (let i = 0; i < 130; i++) fake.text(from, LINE, `burst ${i}`)
    fake.requests.length = 0
    await tick(now + 31_000)
    expect(asked(/Messages\.json/).map(r => r.query.get('PageSize'))).toEqual(['50', '50', '50'])
    expect(listMessages({ contactId: findByAddress({ phone: from })!.id, limit: 500 })).toHaveLength(130)
    fake.requests.length = 0
    await tick(now + 62_000 - 1_000)
    expect(asked(/Messages\.json/)).toHaveLength(1)
  })
  it('checks everything again after sleep', async () => {
    await online()
    const now = Date.now()
    await tick(now)
    fake.requests.length = 0
    await tick(now + 5_000)
    expect(asked(/./)).toHaveLength(0) // No tab open, so it waits 30 seconds.
    await tick(now + 3 * 3_600_000)
    expect(asked(/Messages\.json/).map(r => r.query.get('PageSize'))).toEqual(['200', '200'])
  })
  it('leaves out the texts and calls of somebody who is not a contact', async () => {
    await online()
    const from = person()
    fake.text(from, LINE, 'Buy my list'); await syncNow()
    const c = findByAddress({ phone: from })!
    expect(c).toMatchObject({ type: 'other', source: 'Text message' })
    notAContact(c.id); await deliverDue()
    fake.text(from, LINE, 'Did you see it?'); fake.call(from, LINE, 95); fake.call(person(), LINE, 95)
    await syncNow()
    expect(findByAddress({ phone: from })).toBeNull()
    expect(findByAddress({ phone: `+1628555${2000 + n}` })).toMatchObject({ type: 'other', source: 'Call' })
    // Brought back they are welcome, and what was left out stays out.
    expect(() => createContact({ name: 'By Hand', phone: from })).toThrow('was deleted. Bring them back')
    bringBack([c.id])
    fake.text(from, LINE, 'Hello again'); await syncNow()
    expect(listMessages({ contactId: c.id }).map(m => m.body)).toEqual(['Buy my list', 'Hello again'])
  })
  it('does not bring a deleted person back from texts and calls that are still in the list', async () => {
    await online()
    db.update(messages).set({ status: 'delivered' }).where(eq(messages.direction, 'out')).run()
    const from = person(), caller = person()
    for (let i = 0; i < 60; i++) fake.text(from, LINE, `Hi ${i}`)
    fake.call(caller, LINE, 95)
    await syncNow()
    const [c, d] = [from, caller].map(phone => findByAddress({ phone })!)
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'Hello' })
    deleteContacts([c.id, d.id])
    await eventsSettled(); events.length = 0
    const now = Date.now()
    await tick(now)
    fake.requests.length = 0
    await tick(now + 31_000)
    // Texts that went with them count as known, so a quick look stops at the first page.
    expect(asked(/Messages\.json/)).toHaveLength(1)
    await eventsSettled()
    expect([from, caller].map(phone => findByAddress({ phone }))).toEqual([null, null])
    expect(events).toEqual([])
    // Writing again is news, and brings back everything there was.
    fake.text(from, LINE, 'Me again')
    await syncNow()
    expect(findByAddress({ phone: from })!.id).toBe(c.id)
    const said = listMessages({ contactId: c.id, limit: 500 }).map(m => m.body)
    expect([said.length, said.includes('Me again')]).toEqual([62, true])
    expect(findByAddress({ phone: caller })).toBeNull()
  })
  it('keeps STOP and START in step', async () => {
    await online()
    const c = createContact({ name: 'Hal Stop', phone: person() })
    fake.text(c.phone!, LINE, 'STOP')
    await syncNow()
    expect(getContact(c.id).dnd.sms).toBe(true)
    await expect(sendMessage({ contactId: c.id, channel: 'sms', body: 'hey' })).rejects.toThrow(/asked not to get texts/)
    fake.text(c.phone!, LINE, 'Start')
    await syncNow()
    expect(getContact(c.id).dnd.sms).toBe(false)
    fake.break(/POST .*Messages/, 21610)
    expect(await sendMessage({ contactId: c.id, channel: 'sms', body: 'hey' })).toMatchObject({ status: 'failed', error: expect.stringMatching(/replied STOP/) })
    expect(getContact(c.id).dnd.sms).toBe(true)
  })
  it('saves pictures that come in, and tries a slow one again', async () => {
    await online()
    const from = person()
    const row = fake.text(from, LINE, '', { num_media: '2' })
    fake.media[row.sid] = [{ mime: 'image/jpeg', data: 'first' }, { mime: 'image/png', data: 'second' }]
    fake.break(/Media\/1$/, 'fail', 1)
    await syncNow()
    const c = findByAddress({ phone: from })!
    expect(listMessages({ contactId: c.id })[0].files.map(f => f.name)).toEqual(['Picture 1.jpg'])
    await syncNow()
    expect(listMessages({ contactId: c.id })[0].files.map(f => [f.name, f.mime])).toEqual([['Picture 1.jpg', 'image/jpeg'], ['Picture 2.png', 'image/png']])
  })
  it('sends a picture through Twilio hosting and takes it down later', async () => {
    await online()
    const c = createContact({ name: 'Ivy Picture', phone: person() })
    const image = saveFile({ name: 'logo.png', mime: 'image/png', data: Buffer.from('png') }), pdf = saveFile({ name: 'a.pdf', mime: 'application/pdf', data: Buffer.from('pdf') })
    expect((await sendMessage({ contactId: c.id, channel: 'sms', body: '', fileIds: [pdf.id] })).error).toMatch(/JPG, PNG or GIF/)
    expect(await sendMessage({ contactId: c.id, channel: 'sms', body: 'look', fileIds: [image.id] })).toMatchObject({ status: 'sent' })
    expect(fake.messages[0].media[0]).toMatch(/^https:\/\/crm-pictures-.*\.twil\.io\/.*\.png$/)
    expect(fake.services.size).toBe(2)
    db.update(settings).set({ value: [{ sid: [...fake.services.keys()][1], at: Date.now() - 2 * 3_600_000 }] }).where(eq(settings.key, 'phone_pictures')).run()
    await syncNow()
    expect(fake.services.size).toBe(1)
    expect(readyState()).not.toBeNull()
  })
  it('keeps texts from short codes', async () => {
    await online()
    fake.text('72404', LINE, 'Your code is 1234')
    fake.text('72404', LINE, 'Your code is 9876')
    await syncNow()
    const rows = db.select().from(contacts).where(eq(contacts.firstName, 'Short code 72404')).all()
    expect(rows).toHaveLength(1)
    expect(listMessages({ contactId: rows[0].id })).toHaveLength(2)
  })
  it('says so when Twilio stops accepting the key, and clears it once it works again', async () => {
    await online()
    const saved = new Map(fake.keys)
    fake.keys.clear()
    await expect(syncNow()).rejects.toThrow()
    expect((await call('GET', '/status')).problem).toMatch(/connect it again/)
    fake.keys = saved
    await syncNow()
    expect((await call('GET', '/status')).problem).toBeNull()
  })
})

describe('calls', () => {
  const callsOf = (contactId: string) => db.select().from(calls).where(eq(calls.contactId, contactId)).all()
  it('logs answered, missed and voicemail calls with the recording', async () => {
    await online()
    const [a, b, v] = [person(), person(), person()]
    fake.call(a, LINE, 95)
    fake.call(b, LINE, 'no-answer')
    fake.record(fake.call(v, LINE, 'no-answer'), 'RecordVerb', 12, 'Please call me back')
    await syncNow(); await syncNow()
    await eventsSettled()
    const of = (p: string) => callsOf(findByAddress({ phone: p })!.id)
    expect(of(a)).toMatchObject([{ direction: 'in', status: 'completed', durationSec: 95 }])
    expect(of(b)).toMatchObject([{ status: 'missed', durationSec: 0 }])
    expect(of(v)).toMatchObject([{ status: 'voicemail', durationSec: 12, transcript: 'Please call me back' }])
    expect(events.filter(e => e.type === 'call.completed')).toHaveLength(3)
    expect(events.some(e => e.type === 'file.added' && e.depth === 0)).toBe(false)
    expect(db.select().from(notifications).all().map(x => x.title).filter(t => /^(Missed call|Voicemail) from/.test(t))).toHaveLength(2)
    const res = await req('GET', `/recordings/${of(v)[0].id}`)
    expect(res.status).toBe(302)
    const audio = await app.request(`http://localhost:4747${res.headers.get('location')}`, { headers: { host: 'localhost:4747' } }, { door: 'home' })
    expect([audio.headers.get('content-type'), await audio.text()]).toEqual(['audio/mpeg', expect.stringMatching(/^audio RE/)])
  })
  it('waits a moment for the voicemail before calling it missed', async () => {
    await online()
    const from = person(), now = new Date().toUTCString()
    const row = fake.call(from, LINE, 'no-answer', { start_time: now, end_time: now })
    await syncNow()
    expect(findByAddress({ phone: from })).toBeNull()
    fake.record(row, 'RecordVerb', 5)
    await syncNow()
    expect(callsOf(findByAddress({ phone: from })!.id)[0].status).toBe('voicemail')
  })
  it('follows a browser call from ringing to its real ending, once', async () => {
    await online()
    const c = createContact({ name: 'Jo Call', phone: person() })
    const target = await call('POST', '/dial', { phone: c.phone, contactId: c.id })
    expect(target).toMatchObject({ phone: c.phone, name: 'Jo Call', connected: true })
    const live = fake.call(`client:${getState()!.identity}`, '', 'busy', { dialed: c.phone, status: 'ringing' })
    const logged = await call('POST', '/calls', { phone: c.phone, contactId: c.id, direction: 'out', sid: live.sid })
    await syncNow()
    expect(callsOf(c.id)).toMatchObject([{ id: logged.id, status: 'ringing' }])
    live.status = 'completed'
    await syncNow(); await syncNow()
    await eventsSettled()
    expect(callsOf(c.id)).toMatchObject([{ id: logged.id, status: 'busy', fromNumber: LINE, toNumber: c.phone }])
    expect(events.filter(e => e.type === 'call.completed')).toHaveLength(1)
    expect((await call('POST', '/calls', { phone: c.phone, contactId: c.id, direction: 'out', sid: live.sid, answered: true })).direction).toBe('out')
    expect(callsOf(c.id)[0].status).toBe('busy')
  })
  it('groups hidden callers under one contact', async () => {
    await online()
    fake.call('+266696687', LINE, 'no-answer'); fake.call('anonymous', LINE, 'no-answer')
    await syncNow()
    const rows = db.select().from(contacts).where(eq(contacts.firstName, 'Unknown caller')).all()
    expect(rows).toHaveLength(1)
    expect(callsOf(rows[0].id)).toHaveLength(2)
  })
  it('refuses emergency numbers, bad numbers, other countries, samples and do not disturb', async () => {
    for (const phone of ['911', '9-1-1', '112']) expect(await call('POST', '/dial', { phone })).toMatchObject({ code: 'emergency', error: expect.stringMatching(/normal phone/) })
    expect((await call('POST', '/dial', { phone: '12' })).error).toMatch(/not a full phone number/)
    expect(await call('POST', '/dial', { phone: '+442079460750' })).toMatchObject({ connected: false })
    const c = createContact({ name: 'Kit Quiet', phone: person() })
    updateContact(c.id, { dnd: { call: true } })
    expect(await call('POST', '/dial', { phone: c.phone })).toMatchObject({ code: 'dnd' })
    const s = createContact({ name: 'Sam Sample', phone: person(), sample: true })
    // Without a line it is practice, and with one there is nobody to call.
    expect(await call('POST', '/dial', { phone: s.phone })).toMatchObject({ practice: true, connected: false })
    await online()
    expect(await call('POST', '/dial', { phone: s.phone })).toMatchObject({ code: 'sample' })
    expect((await call('POST', '/dial', { phone: '+442079460750' })).error).toMatch(/US and Canada/)
  })
  it('logs a call made on another phone and keeps its notes on the contact', async () => {
    const c = createContact({ name: 'Lou Mobile', phone: person() })
    const logged = await call('POST', '/calls', { phone: c.phone, contactId: c.id, direction: 'out', outcome: 'No answer', notes: 'Try Friday' })
    expect(logged).toMatchObject({ status: 'no_answer', outcome: 'no_answer', notes: 'Try Friday' })
    await call('PATCH', `/calls/${logged.id}`, { notes: 'Try Friday after 2', onContact: true })
    expect(db.select().from(notes).where(eq(notes.contactId, c.id)).all().map(x => x.body)).toEqual(['Try Friday after 2'])
    const recent = await (await req('GET', '/calls')).json() as any[]
    expect(recent[0]).toMatchObject({ contactId: c.id, name: 'Lou Mobile', phone: c.phone })
    expect(await call('GET', `/caller?phone=${encodeURIComponent(c.phone!)}`)).toMatchObject({ contactId: c.id, name: 'Lou Mobile' })
  })
  it('counts a call made on another phone as answered only when someone picked up, also when that is corrected later', async () => {
    const c = createContact({ name: 'Vic Voicemail', phone: person() })
    const said = () => db.select().from(activities).where(and(eq(activities.contactId, c.id), eq(activities.type, 'call'))).all().map(a => a.title)
    const logged = await call('POST', '/calls', { phone: c.phone, contactId: c.id, direction: 'out', outcome: 'Left a voicemail' })
    // The words from before results had ids of their own still mean what they meant.
    expect(logged).toMatchObject({ status: 'no_answer', outcome: 'no_answer' })
    expect(await call('PATCH', `/calls/${logged.id}`, { outcome: 'Talked' })).toMatchObject({ status: 'completed', outcome: 'answered' })
    expect([said(), callsOf(c.id).length]).toEqual([['Outgoing call'], 1])
    await call('PATCH', `/calls/${logged.id}`, { outcome: 'No answer' })
    expect(said()).toEqual(['No answer'])
  })
  it('keeps a recorded call on this computer', async () => {
    await online()
    const from = person()
    fake.record(fake.call(from, LINE, 30), 'DialVerb', 30)
    await syncNow()
    const [row] = callsOf(findByAddress({ phone: from })!.id)
    expect(db.select().from(files).where(eq(files.id, row.recordingFileId!)).get()).toMatchObject({ mime: 'audio/mpeg', folder: 'Calls', contactId: row.contactId })
  })
})

describe('the script stored at Twilio', () => {
  /** Records what the script asks for, the way Twilio's own library would build it. */
  function runScript(event: Record<string, string>, context: Record<string, string> = {}) {
    const out: any[] = []
    class VoiceResponse {
      say(text: string) { out.push(['say', text]) }
      hangup() { out.push(['hangup']) }
      record(o: any) { out.push(['record', o]) }
      dial(o: any) { out.push(['dial', o]); return { number: (x: string) => out.push(['number', x]), client: () => ({ identity: (x: string) => out.push(['client', x]), parameter: (x: any) => out.push(['parameter', x]) }) } }
    }
    const exports: any = {}
    new Function('exports', 'Twilio', VOICE_FUNCTION)(exports, { twiml: { VoiceResponse } })
    let ended = false
    exports.handler({ CRM_IDENTITY: 'crm_me', CRM_NUMBER: LINE, RING_SECONDS: '25', ...context }, event, () => { ended = true })
    expect(ended).toBe(true)
    return out
  }
  it('rings the CRM first, then takes a message', () => {
    expect(runScript({ From: '+14155550123', To: LINE, CallSid: 'CA1' })).toEqual([['dial', expect.objectContaining({ timeout: 25, record: 'do-not-record', action: '/voice?step=after&line=%2B14155550199&i=0' })], ['client', 'crm_me'], ['parameter', { name: 'callSid', value: 'CA1' }], ['parameter', { name: 'line', value: LINE }], ['parameter', { name: 'from', value: '+14155550123' }]])
    expect(runScript({ step: 'after', DialCallStatus: 'no-answer' }, { GREETING: 'Hi' })).toEqual([['say', 'Hi'], ['record', expect.objectContaining({ action: '/voice?step=done' })]])
    expect(runScript({ step: 'after', DialCallStatus: 'completed' })).toEqual([['hangup']])
    expect(runScript({ step: 'done' })).toEqual([['hangup']])
  })
  it('only calls US and Canada numbers, and only for the CRM', () => {
    expect(runScript({ From: 'client:crm_me', To: '+14155550123' }, { RECORD_CALLS: 'true' })).toEqual([['dial', expect.objectContaining({ callerId: LINE, record: 'record-from-answer-dual' })], ['number', '+14155550123']])
    for (const [From, To] of [['client:crm_me', '911'], ['client:crm_me', '+19005550123'], ['client:crm_me', '+442079460750'], ['client:other', '+14155550123']]) expect(runScript({ From, To })[0][0]).toBe('say')
  })
})
