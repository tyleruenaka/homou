import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { conversations, db, files, messages, notifications, settings, sqlite } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { FIRST_ID } from '../shared/team.ts'
import { eventsSettled, onChanged, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { DATA_DIR, FILES_DIR } from '../server/lib/paths.ts'
import { forgetLostSecrets, getSetting, removeSetting, setSecret, setSetting } from '../server/lib/settings.ts'
import { google } from '../server/providers/google.ts'
import { createContact, getContact, updateContact } from '../server/services/contacts.ts'
import { countConversations, ensureConversation, getConversation, getMessage, listConversations, listMessages, listScheduled, unreadCount, updateConversation, wakeSnoozed } from '../server/services/conversations.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { getFile, readFile, saveFile, sweepFiles } from '../server/services/files.ts'
import { cancelScheduled, deliver, deliverDue, fillTags, practiceReply, receiveMessage, recoverStuck, retryMessage, saveCall, sendMessage, setDeliveryStatus, updateScheduled } from '../server/services/messages.ts'

const HOUR = 3_600_000
const events: CrmEvent[] = []
let n = 0
const person = (extra: object = {}) => createContact({ name: `Person ${++n}`, phone: `+1415555${3000 + n}`, email: `p${n}@example.com`, ...extra })
const text = (contactId: string, body = 'Hello', extra: object = {}) => sendMessage({ contactId, channel: 'sms', body, ...extra })
const arrives = (from: string, body = 'Hi', extra: object = {}) => receiveMessage({ channel: 'sms', from, body, provider: 'twilio', providerId: crypto.randomUUID(), ...extra })!
const conv = (contactId: string) => getConversation(ensureConversation(contactId).id)
const inView = (view: any, contactId: string) => listConversations({ view }).some(c => c.contactId === contactId)
const alerts = () => db.select().from(notifications).all().map(x => x.title)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })

beforeAll(() => { seed(); onEvent(e => { events.push(e) }) })
beforeEach(async () => { await eventsSettled(); events.length = 0 })
afterEach(() => { vi.restoreAllMocks(); setSetting('practice_mode', true) })

describe('sending', () => {
  it('sends once when the same request arrives twice', async () => {
    const c = person(), id = crypto.randomUUID()
    const [a, b] = await Promise.all([text(c.id, 'Hi', { id }), text(c.id, 'Hi', { id })])
    expect([a.id, b.id]).toEqual([id, id])
    expect(await text(c.id, 'Hi', { id })).toMatchObject({ id, status: 'sent' })
    await eventsSettled()
    expect(events.filter(e => e.type === 'message.sent')).toHaveLength(1)
    expect(listMessages({ contactId: c.id })).toHaveLength(1)
  })
  it('keeps nothing when the message cannot be sent at all', async () => {
    const c = person()
    await expect(text(c.id, 'x', { fileIds: ['nope'] })).rejects.toThrow(/File not found/)
    await expect(text(c.id, 'x', { to: '12' })).rejects.toThrow(/not a valid phone/)
    await expect(sendMessage({ contactId: c.id, channel: 'email', body: 'x', cc: 'ok@example.com, nonsense' })).rejects.toThrow(/"nonsense" is not an email/)
    setSetting('practice_mode', false)
    await expect(text(c.id)).rejects.toMatchObject({ code: 'not_connected', data: 'phone' })
    await expect(sendMessage({ contactId: c.id, channel: 'email', body: 'x' })).rejects.toMatchObject({ code: 'not_connected', data: 'google' })
    expect(listMessages({ contactId: c.id })).toHaveLength(0)
  })
  it('answers a text on the number it came from', async () => {
    const c = person({ additionalPhones: ['+14155550777'] })
    expect((await text(c.id)).toAddress).toBe(c.phone)
    arrives('+14155550777')
    expect((await text(c.id)).toAddress).toBe('+14155550777')
    expect((await text(c.id, 'x', { to: c.phone! })).toAddress).toBe(c.phone)
    updateContact(c.id, { additionalPhones: [] })
    expect((await text(c.id)).toAddress).toBe(c.phone)
  })
  it('sends to a person who is not connected only as practice for sample people', async () => {
    const c = person({ sample: true })
    setSetting('practice_mode', false)
    expect(await text(c.id)).toMatchObject({ status: 'sent', simulated: true })
  })
  it('still needs a reply after a failed send, and sends again on retry', async () => {
    const c = person()
    arrives(c.phone!)
    const m = await text(c.id, 'x [fail]')
    expect(m).toMatchObject({ status: 'failed', error: 'Practice failure' })
    expect(conv(c.id).lastOutboundAt).toBeNull()
    expect(inView('needs_reply', c.id)).toBe(true)
    expect(listConversations({ view: 'open' }).find(x => x.contactId === c.id)!.lastFailed).toBe(true)
    db.update(messages).set({ body: 'x' }).where(eq(messages.id, m.id)).run()
    expect(await retryMessage(m.id)).toMatchObject({ status: 'sent', error: null })
    expect(inView('needs_reply', c.id)).toBe(false)
    expect(listMessages({ contactId: c.id })).toHaveLength(2)
    await expect(retryMessage(m.id)).rejects.toThrow(/Only failed/)
  })
  it('flags what was mid-send when the app closed instead of sending it again', async () => {
    const c = person()
    const m = await text(c.id)
    db.update(messages).set({ status: 'sending' }).where(eq(messages.id, m.id)).run()
    recoverStuck()
    expect(getMessage(m.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/Check whether it arrived/) })
    expect(alerts()).toContain(`Your text to ${c.name} was not sent`)
  })
  it('ignores late or repeated delivery updates', async () => {
    const c = person(), m = await text(c.id)
    setDeliveryStatus('practice', m.providerId!, 'failed', 'Unreachable')
    setDeliveryStatus('practice', m.providerId!, 'sent')
    expect(getMessage(m.id)).toMatchObject({ status: 'failed', error: 'Unreachable' })
    setDeliveryStatus('practice', m.providerId!, 'delivered')
    setDeliveryStatus('practice', m.providerId!, 'failed')
    expect(getMessage(m.id)).toMatchObject({ status: 'delivered', error: null })
  })
  it('applies do not disturb to whoever is at the address', async () => {
    const c = person({ dnd: { email: true } }), blocked = person({ dnd: { all: true } })
    const mail = (to: string | undefined, subject: string) => sendMessage({ contactId: c.id, channel: 'email', body: 'x', to, subject })
    await expect(mail(undefined, 'Hi')).rejects.toMatchObject({ code: 'dnd' })
    await expect(mail('unknown@example.com', 'Hi')).rejects.toMatchObject({ code: 'dnd' })
    await expect(mail(blocked.email!, 'Fwd: Hi')).rejects.toMatchObject({ code: 'dnd' })
    expect(await mail('colleague@example.com', 'Fwd: Hi')).toMatchObject({ status: 'sent', toAddress: 'colleague@example.com' })
  })
  it('applies it to everyone who gets a copy too', async () => {
    const c = person(), blocked = person({ dnd: { email: true } }), other = person()
    const mail = (extra: object) => sendMessage({ contactId: c.id, channel: 'email', body: 'x', subject: 'Hi', ...extra })
    await expect(mail({ cc: `a@x.test, "Doe, Jo" <${blocked.email!.toUpperCase()}>` })).rejects.toThrow(`${blocked.name} asked not to get emails`)
    await expect(mail({ bcc: blocked.email })).rejects.toMatchObject({ code: 'dnd' })
    const m = await mail({ cc: other.email, bcc: 'nobody@x.test', scheduledAt: Date.now() + 5 })
    updateContact(other.id, { dnd: { all: true } })
    await wait(10); await deliverDue()
    expect(getMessage(m.id)).toMatchObject({ status: 'failed', error: `${other.name} asked not to get emails` })
  })
})

const useGmail = (send: (m: any) => any = () => ({ providerId: crypto.randomUUID(), threadId: 'new' })) => {
  vi.spyOn(google, 'connected').mockReturnValue(true)
  vi.spyOn(google, 'from').mockReturnValue('me@example.com')
  return vi.spyOn(google, 'send').mockImplementation(async m => send(m))
}
describe('email', () => {
  it('hands the provider the thread, copies and files to send', async () => {
    const c = person(), send = useGmail()
    const file = saveFile({ name: 'a.pdf', data: Buffer.from('x') })
    await sendMessage({ contactId: c.id, channel: 'email', body: '', html: '<p>Hi<br>there</p>', subject: ' Re: Pricing ', threadId: 'g-1', cc: 'cc@example.com', fileIds: [file.id] })
    expect(send.mock.lastCall![0]).toMatchObject({ threadId: 'g-1', subject: 'Re: Pricing', body: 'Hi\nthere', cc: 'cc@example.com', toAddress: c.email, files: [{ id: file.id }] })
  })
  it('sends a reply that is only a file without taking the quoted email as its words', async () => {
    const c = person(), file = saveFile({ name: 'b.pdf', data: Buffer.from('x') })
    useGmail()
    expect(await sendMessage({ contactId: c.id, channel: 'email', body: ' ', html: '<div class="gmail_quote">Old words</div>', subject: 'Re: Hi', fileIds: [file.id] })).toMatchObject({ status: 'sent', body: '' })
  })
  it('finds an email by its thread or its id without reading through all of them', () => {
    const how = sqlite.prepare("explain query plan select * from messages where +provider = 'gmail' and (thread_id = ? or rfc_message_id in (?, ?)) order by created_at desc").all('t', 'a', 'b') as { detail: string }[]
    expect(how.map(x => x.detail).filter(d => /messages/.test(d))).toEqual([expect.stringMatching(/^SEARCH messages USING INDEX messages_thread /), expect.stringMatching(/^SEARCH messages USING INDEX messages_rfc /)])
  })
  it('keeps one copy when syncing sees the sent email first', async () => {
    const c = person()
    useGmail(() => {
      receiveMessage({ channel: 'email', direction: 'out', from: 'me@example.com', to: c.email!, body: 'x', provider: 'gmail', providerId: 'race-1', threadId: 't' })
      return { providerId: 'race-1', threadId: 't' }
    })
    const m = await sendMessage({ contactId: c.id, channel: 'email', body: 'x', subject: 'Race' })
    expect(m.status).toBe('sent')
    expect(listMessages({ contactId: c.id }).map(x => x.id)).toEqual([m.id])
  })
})

describe('scheduled messages', () => {
  it('can be listed, changed and cancelled without losing the attachment', async () => {
    const c = person()
    const file = saveFile({ name: 'a.pdf', data: Buffer.from('x'), contactId: c.id }), second = saveFile({ name: 'b.pdf', data: Buffer.from('y'), contactId: c.id })
    const m = await text(c.id, 'Later', { scheduledAt: Date.now() + HOUR, fileIds: [file.id] })
    expect(listScheduled(c.id)).toMatchObject([{ id: m.id, contactName: c.name, files: [{ id: file.id }] }])
    const at = Date.now() + 2 * HOUR
    expect(await updateScheduled(m.id, { body: 'Changed', scheduledAt: at, fileIds: [second.id] })).toMatchObject({ body: 'Changed', scheduledAt: at, status: 'scheduled', files: [{ id: second.id }] })
    await expect(updateScheduled(m.id, { body: ' ' })).rejects.toThrow(/empty/)
    cancelScheduled(m.id)
    expect(getFile(second.id).messageId).toBeNull()
    expect(db.select().from(files).where(eq(files.contactId, c.id)).all()).toHaveLength(2)
    expect(listScheduled(c.id)).toEqual([])
    await expect(updateScheduled(m.id, { body: 'x' })).rejects.toThrow(/no longer scheduled/)
  })
  it('sends now when moved to a time that has passed', async () => {
    const m = await text(person().id, 'Now please', { scheduledAt: Date.now() + HOUR })
    expect(await updateScheduled(m.id, { scheduledAt: Date.now() })).toMatchObject({ status: 'sent' })
  })
  it('sends when due, but not hours late, and says so', async () => {
    const c = person(), late = person()
    const a = await text(c.id, 'On time', { scheduledAt: Date.now() + 5 }), b = await text(late.id, 'Good morning', { scheduledAt: Date.now() + HOUR })
    db.update(messages).set({ scheduledAt: Date.now() - 5 * HOUR }).where(eq(messages.id, b.id)).run()
    await wait(10)
    await deliverDue()
    expect(getMessage(a.id).status).toBe('sent')
    expect(getMessage(b.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/asleep/) })
    expect(alerts()).toContain(`Your text to ${late.name} was not sent`)
    expect(await retryMessage(b.id)).toMatchObject({ status: 'sent' })
  })
  it('says it once when many were missed', async () => {
    const many = await Promise.all(Array.from({ length: 5 }, () => text(person().id, 'Hi', { scheduledAt: Date.now() + HOUR })))
    db.update(messages).set({ scheduledAt: Date.now() - 5 * HOUR }).where(eq(messages.status, 'scheduled')).run()
    const before = alerts().length
    await deliverDue()
    expect(alerts().slice(before)).toEqual(['5 planned messages were not sent'])
    expect(many.map(m => getMessage(m.id).status)).toEqual(Array(5).fill('failed'))
  })
  it('does not ask you to answer STOP', () => {
    const c = person()
    arrives(c.phone!, 'STOP')
    expect([inView('open', c.id), inView('unread', c.id), inView('needs_reply', c.id)]).toEqual([true, true, false])
    arrives(c.phone!, 'Can you call me instead?')
    expect(inView('needs_reply', c.id)).toBe(true)
  })
  it('checks do not disturb again at send time', async () => {
    const c = person(), m = await text(c.id, 'Later', { scheduledAt: Date.now() + 5 })
    updateContact(c.id, { dnd: { sms: true } })
    await wait(10)
    await deliverDue()
    expect(getMessage(m.id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/asked not to get texts/) })
  })
})

describe('a data folder that is not complete', () => {
  it('forgets secrets nobody can read, and stops practice mode from swallowing real messages', async () => {
    const broken = (key: string) => { setSecret(key, 'x'); db.update(settings).set({ value: Buffer.alloc(40).toString('base64') }).where(eq(settings.key, key)).run() }
    setSecret('ai_key', 'fine')
    forgetLostSecrets()
    expect([getSetting('ai_key'), getSetting('practice_mode'), alerts().filter(t => /^Connect/.test(t))]).toEqual(['fine', true, []])
    for (const key of ['phone', 'google_tokens', 'google_secret']) broken(key)
    const off = async () => expect(await (await req('GET', '/connections')).json()).toMatchObject({ phone: { connected: false }, google: { connected: false } })
    // One that nobody can open counts as not connected right away, and nothing stops because of it.
    await off()
    forgetLostSecrets(); forgetLostSecrets()
    await off()
    expect(getSetting('ai_key')).toBe('fine')
    expect(alerts().filter(t => /^Connect/.test(t))).toEqual(['Connect Twilio and Google again'])
    await expect(text(person().id)).rejects.toMatchObject({ code: 'not_connected' })
    setSetting('ai', { mode: 'key', keyHint: '1234', paused: true }); broken('ai_key')
    forgetLostSecrets()
    expect(await (await req('GET', '/connections')).json()).toMatchObject({ claude: { connected: false } })
    expect(getSetting('ai')).toMatchObject({ paused: true })
    removeSetting('ai')
    for (const key of ['search_key', 'search_trouble', 'ai_key_perplexity']) broken(key)
    forgetLostSecrets()
    expect(alerts()).toContain('Connect Perplexity again')
    expect([getSetting('search_key'), getSetting('search_trouble')]).toEqual([null, null])
    removeSetting('ai_companies')
  })
  it('keeps files it does not know for 30 days, and brings them back with their row', () => {
    const removed = path.join(DATA_DIR, 'files-removed'), old = (file: string, days: number) => { const at = new Date(Date.now() - days * 24 * HOUR); fs.utimesSync(file, at, at) }
    const [known, lost, fresh] = ['known', 'lost', 'fresh'].map(name => saveFile({ name, data: Buffer.from(name) }))
    for (const f of [known, lost]) old(path.join(FILES_DIR, f.path), 100)
    db.delete(files).where(eq(files.id, lost.id)).run(); db.delete(files).where(eq(files.id, fresh.id)).run()
    sweepFiles()
    expect([known, lost, fresh].map(f => fs.existsSync(path.join(FILES_DIR, f.path)))).toEqual([true, false, true])
    old(path.join(removed, lost.path), 29); sweepFiles()
    // The right database is back.
    db.insert(files).values(lost).run(); sweepFiles()
    expect(readFile(lost).toString()).toBe('lost')
    db.delete(files).where(eq(files.id, lost.id)).run()
    old(path.join(FILES_DIR, lost.path), 1); sweepFiles()
    old(path.join(removed, lost.path), 31); sweepFiles()
    expect(fs.readdirSync(removed)).toEqual([])
  })
})

describe('inbox views', () => {
  it('needs a reply until a person or AI answers', async () => {
    const c = person()
    arrives(c.phone!)
    await runAs({ actor: 'workflow', depth: 1 }, () => text(c.id, 'We got your message'))
    expect(inView('needs_reply', c.id)).toBe(true)
    await runAs({ actor: 'agent', depth: 1 }, () => text(c.id, 'Yes, it does'))
    expect(inView('needs_reply', c.id)).toBe(false)
    const caller = person()
    saveCall({ contactId: caller.id, direction: 'in', providerSid: 'in-1', status: 'missed' })
    expect(inView('needs_reply', caller.id)).toBe(true)
    saveCall({ contactId: caller.id, direction: 'out', providerSid: 'out-1', status: 'no_answer', startedAt: Date.now() + 5 })
    expect(inView('needs_reply', caller.id)).toBe(true)
    saveCall({ contactId: caller.id, direction: 'out', providerSid: 'out-2', status: 'completed', startedAt: Date.now() + 10 })
    expect(inView('needs_reply', caller.id)).toBe(false)
  })
  it('counts match the lists', () => {
    const { mail: _, ...counts } = countConversations()
    for (const [view, count] of Object.entries(counts)) expect(listConversations({ view: view as any, limit: 1000 })).toHaveLength(count)
    expect(unreadCount()).toBe(counts.unread)
  })
  it('clears unread when you answer, close or call', async () => {
    const [a, b] = [person(), person()]
    for (const c of [a, b]) arrives(c.phone!)
    await text(a.id)
    expect(conv(a.id).unread).toBe(0)
    updateConversation(conv(b.id).id, { status: 'closed' })
    expect(conv(b.id)).toMatchObject({ status: 'closed', unread: 0 })
    arrives(b.phone!)
    expect(conv(b.id)).toMatchObject({ status: 'open', unread: 1 })
  })
  it('a question stays unread and to be answered when what goes out was not written for it', async () => {
    const [a, b] = [person(), person()], state = (c: typeof a) => [conv(c.id).unread, inView('needs_reply', c.id)]
    // Planned in the evening. They write at night, and in the morning it goes out.
    const planned = await sendMessage({ contactId: a.id, channel: 'sms', body: 'See you at ten', scheduledAt: Date.now() + HOUR })
    db.update(messages).set({ createdAt: Date.now() - HOUR }).where(eq(messages.id, planned.id)).run()
    arrives(a.phone!, 'I am sick, can we move it?')
    await deliver(planned.id)
    expect(conv(a.id).unread).toBe(1)
    // One text to many people is no answer to any of them.
    arrives(b.phone!, 'What time do you close?')
    await runAs({ actor: 'me', runId: 'many:1', depth: 0 }, () => sendMessage({ contactId: b.id, channel: 'sms', body: 'Our summer sale starts' }))
    expect(state(b)).toEqual([1, true])
    await text(b.id)
    expect(state(b)).toEqual([0, false])
  })
  it('does not reopen a closed conversation when old mail is synced', () => {
    const c = person()
    arrives(c.phone!)
    updateConversation(conv(c.id).id, { status: 'closed' })
    receiveMessage({ channel: 'email', from: c.email!, body: 'old', provider: 'gmail', providerId: crypto.randomUUID(), history: true, createdAt: Date.now() - 1e9 })
    expect(conv(c.id)).toMatchObject({ status: 'closed', lastPreview: 'Hi' })
  })
  it('takes the notice out of the bell once the conversation is read', () => {
    db.delete(notifications).run()
    const [a, b] = [person(), person()]
    arrives(a.phone!); arrives(b.phone!)
    const fresh = (contactId: string) => db.select().from(notifications).all().filter(x => x.link === `/conversations/${conv(contactId).id}` && !x.readAt).length
    updateConversation(conv(a.id).id, { unread: 0 })
    expect([fresh(a.id), fresh(b.id)]).toEqual([0, 1])
  })
  it('hides snoozed conversations and brings them back unread', () => {
    const c = person()
    arrives(c.phone!)
    const { id } = conv(c.id)
    updateConversation(id, { unread: 0, snoozedUntil: Date.now() + HOUR })
    expect([inView('open', c.id), inView('snoozed', c.id)]).toEqual([false, true])
    wakeSnoozed()
    expect(inView('snoozed', c.id)).toBe(true)
    db.update(conversations).set({ snoozedUntil: Date.now() - 1 }).where(eq(conversations.id, id)).run()
    wakeSnoozed()
    expect(conv(c.id)).toMatchObject({ snoozedUntil: null, unread: 1 })
    expect(alerts()).toContain(`${c.name} is back in your inbox`)
  })
  it('finds people by message text, name and phone however it is typed', () => {
    const c = person({ name: 'Zelda Quill', phone: '+14155557788' })
    arrives(c.phone!, 'the purple umbrella')
    for (const search of ['purple umb', 'zelda', '(415) 555-7788']) expect(listConversations({ view: 'all', search }).map(x => x.contactId)).toContain(c.id)
    expect(listConversations({ view: 'all', search: 'zzz nobody' })).toEqual([])
  })
  const campaign = (contactId: string) => runAs({ actor: 'campaign', depth: 0 }, () => sendMessage({ contactId, channel: 'email', subject: 'News', body: 'Our news' }))
  const where = (contactId: string) => (['open', 'unread', 'all', 'starred'] as const).filter(view => inView(view, contactId))
  const counted = () => { const { mail: _, ...counts } = countConversations(); for (const [view, count] of Object.entries(counts)) expect(listConversations({ view: view as any, limit: 1000 })).toHaveLength(count) }
  it('has a campaign email nobody answered under All, and under Starred once starred', async () => {
    const c = person()
    await campaign(c.id)
    expect(where(c.id)).toEqual(['all'])
    const row = () => listConversations({ view: 'all' }).find(x => x.contactId === c.id)!
    expect([row().lastMessageAt, row().lastPreview]).toEqual([row().lastOutboundAt, expect.stringContaining('News')])
    expect(row().lastMessageAt).toBeGreaterThan(0)
    const { id } = conv(c.id)
    updateConversation(id, { unread: 1 })
    expect(where(c.id)).toEqual(['unread', 'all'])
    expect(listConversations({ view: 'unread' }).find(x => x.contactId === c.id)!.lastMessageAt).toBe(row().lastOutboundAt)
    updateConversation(id, { unread: 0, starred: true })
    expect(where(c.id)).toEqual(['all', 'starred'])
    expect(listConversations({ view: 'starred' }).find(x => x.contactId === c.id)!.lastMessageAt).toBe(row().lastOutboundAt)
    counted()
    updateConversation(id, { status: 'closed' })
    expect(where(c.id)).toEqual(['all', 'starred'])
    updateConversation(id, { snoozedUntil: Date.now() + HOUR })
    expect(where(c.id)).toEqual(['all', 'starred'])
    counted()
  })
  it('says that the last email was opened, by a person and not by a machine, until something newer is said', async () => {
    const c = person(), first = await campaign(c.id), heard: string[] = []
    const row = () => listConversations({ view: 'all' }).find(x => x.contactId === c.id)!.lastOpened, opened = () => listMessages({ contactId: c.id }).map(m => m.openedAt ?? null)
    noteEvent(first.id, { type: 'open', at: 5000, machine: true })
    expect([row(), opened()]).toEqual([false, [null]])
    await wait(80)
    const off = onChanged(topics => { heard.push(...topics) })
    noteEvent(first.id, { type: 'open', at: 6000 })
    await wait(80); off()
    expect([row(), opened()]).toEqual([true, [6000]])
    expect(heard).toEqual(expect.arrayContaining(['messages', 'conversations']))
    await campaign(c.id)
    expect([row(), opened()]).toEqual([false, [6000, null]])
  })
  it('moves somebody up in All for an automated email, and not in Unread', async () => {
    const [a, b] = [person(), person()], order = (view: 'all' | 'unread') => listConversations({ view }).map(x => x.contactId).filter(id => id === a.id || id === b.id)
    arrives(a.phone!, 'first', { createdAt: Date.now() - 2 * HOUR })
    arrives(b.phone!, 'second', { createdAt: Date.now() - HOUR })
    await campaign(a.id)
    expect([order('all'), order('unread')]).toEqual([[a.id, b.id], [b.id, a.id]])
  })
  it('filters by who wrote last, how the last one went out, the last call, who follows and who is named', async () => {
    const [wrote, byHand, auto, missed, unanswered] = [person(), person(), person(), person(), person()], ids = [wrote, byHand, auto, missed, unanswered].map(c => c.id)
    const found = (q: Parameters<typeof listConversations>[0]) => listConversations({ view: 'all', limit: 1000, ...q }).map(x => x.contactId).filter(id => ids.includes(id)).sort()
    const these = (...people: { id: string }[]) => people.map(c => c.id).sort()
    arrives(wrote.phone!)
    await text(byHand.id)
    await text(auto.id)
    await campaign(auto.id)
    saveCall({ contactId: missed.id, direction: 'in', providerSid: 'f-1', status: 'completed', startedAt: Date.now() - HOUR })
    saveCall({ contactId: missed.id, direction: 'in', providerSid: 'f-2', status: 'missed' })
    saveCall({ contactId: unanswered.id, direction: 'out', providerSid: 'f-3', status: 'no_answer' })
    expect(found({ direction: 'in' })).toEqual(these(wrote, missed))
    expect(found({ direction: 'out' })).toEqual(these(byHand, auto, unanswered))
    expect(found({ outbound: 'hand' })).toEqual(these(byHand))
    expect(found({ outbound: 'auto' })).toEqual(these(auto))
    expect(found({ call: 'missed' })).toEqual(these(missed))
    expect(found({ call: 'no_answer' })).toEqual(these(unanswered))
    expect([found({ call: 'answered' }), found({ call: 'busy' })]).toEqual([[], []])
    expect(found({ call: 'nonsense' as never, outbound: 'toString' as never, direction: 'x' as never })).toEqual(these(wrote, byHand, auto, missed, unanswered))
    sqlite.prepare("insert into contact_followers (contact_id, member_id, why, created_at) values (?, ?, 'hand', ?)").run(byHand.id, FIRST_ID, Date.now())
    const note = await sendMessage({ contactId: wrote.id, channel: 'comment', body: '@you look' })
    db.update(messages).set({ mentionIds: [FIRST_ID] }).where(eq(messages.id, note.id)).run()
    expect([found({ follower: 'me' }), found({ follower: FIRST_ID }), found({ mention: 'me' }), found({ follower: 'me', mention: 'me' })]).toEqual([these(byHand), these(byHand), these(wrote), []])
  })
})

describe('history and templates', () => {
  it('pages back without skipping messages that share a time', () => {
    const c = person(), at = Date.now() - HOUR
    for (let i = 0; i < 9; i++) arrives(c.phone!, `m${i}`, { createdAt: at + Math.floor(i / 3) })
    const last = listMessages({ contactId: c.id, limit: 4 })
    expect(last.map(m => m.body)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7', 'm8'])
    expect(listMessages({ contactId: c.id, limit: 4, before: last[0].createdAt }).map(m => m.body)).toEqual(['m0', 'm1', 'm2'])
  })
  it('fills tags, escapes them in email and reports the blank ones', () => {
    const c = person({ name: 'Ann <b>Lee' })
    expect(fillTags(c.id, ['Hi {{contact.first_name}} {{contact.last_name}}, {{contact.city}}{{contact.state | there}}'])).toEqual({ texts: ['Hi Ann <b>Lee, there'], missing: ['contact.city'] })
    expect(fillTags(c.id, ['<p>{{contact.last_name}}</p>'], true).texts).toEqual(['<p>&lt;b&gt;Lee</p>'])
    // A sender picks their own name. Filling a template and then sending it must not fill a tag in there.
    const sly = createContact({ name: '{{contact.email}}', email: 'sly@x.test' })
    const [once] = fillTags(sly.id, ['Hi {{contact.first_name}}']).texts
    expect(fillTags(sly.id, [once]).texts).toEqual(['Hi { {contact.email}}'])
  })
  it('reads HTML-only mail as text', () => {
    const c = person()
    const m = receiveMessage({ channel: 'email', from: c.email!, body: '', html: '<style>p{}</style><p>It&#39;s &#x201C;done&#x201D;&nbsp;&amp; shipped</p><p>Bye</p>', provider: 'gmail', providerId: crypto.randomUUID() })!
    expect(m.body).toBe('It\'s “done” & shipped\nBye')
  })
  it('serves the inbox routes', async () => {
    const c = person(), id = crypto.randomUUID()
    expect(await (await req('POST', '/messages', { id, contactId: c.id, channel: 'sms', body: 'Later', scheduledAt: Date.now() + HOUR })).json()).toMatchObject({ id, status: 'scheduled' })
    expect(await (await req('PATCH', `/messages/${id}/scheduled`, { body: 'New' })).json()).toMatchObject({ body: 'New' })
    expect(await (await req('GET', `/messages/scheduled?contactId=${c.id}`)).json()).toHaveLength(1)
    expect(await (await req('GET', `/messages/${id}`)).json()).toMatchObject({ id, body: 'New' })
    expect((await req('DELETE', `/messages/${id}/scheduled`)).status).toBe(200)
    expect(await (await req('GET', '/conversations/counts')).json()).toMatchObject({ open: expect.any(Number), needs_reply: expect.any(Number) })
    expect(await (await req('POST', '/messages/fill', { contactId: c.id, texts: ['{{contact.first_name}}'] })).json()).toEqual({ texts: ['Person'], missing: [] })
    expect(getContact(c.id).name).toBe(c.name)
  })
})

describe('practice replies', () => {
  it('react like a real message, are marked as practice, and are refused once a real line is connected', async () => {
    setSetting('practice_mode', true)
    const c = createContact({ name: 'Pia Practice', phone: '+14155550933', email: 'pia@practice.example.com' })
    const seen: string[] = []
    onEvent(e => { if (e.contactId === c.id && e.type === 'message.received') seen.push(e.data.body) })
    expect(await practiceReply({ contactId: c.id, channel: 'sms', body: 'Yes, call me' })).toMatchObject({ direction: 'in', simulated: true, channel: 'sms', fromAddress: '+14155550933' })
    await eventsSettled()
    expect(seen).toEqual(['Yes, call me'])
    setSetting('practice_mode', false)
    await expect(practiceReply({ contactId: c.id, channel: 'email', body: 'Hi' })).rejects.toThrow()
    setSetting('practice_mode', true)
  })
  it('stay in the thread of the email they answer, as the next one to them does', async () => {
    const c = person(), first = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Quote', body: 'Here it is', threadId: '' })
    const second = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Re: Quote', body: 'Any thoughts?', threadId: first.threadId! })
    const answer = await practiceReply({ contactId: c.id, channel: 'email', body: 'Looks good' })
    expect(first.threadId).toBeTruthy()
    expect([second.threadId, answer.threadId]).toEqual([first.threadId, first.threadId])
  })
  it('answer an email that was still waiting for Undo, not the other way round', async () => {
    const c = person()
    await sendMessage({ contactId: c.id, channel: 'email', subject: 'Quote', body: 'Here it is', scheduledAt: Date.now() + 8000 })
    await sendMessage({ contactId: c.id, channel: 'email', subject: 'Later', body: 'Next week', scheduledAt: Date.now() + HOUR })
    await practiceReply({ contactId: c.id, channel: 'email', body: 'Looks good' })
    expect(listMessages({ contactId: c.id }).filter(m => m.status !== 'scheduled').map(m => m.body)).toEqual(['Here it is', 'Looks good'])
    expect(inView('needs_reply', c.id)).toBe(true)
  })
})
