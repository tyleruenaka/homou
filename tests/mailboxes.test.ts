import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { MailboxView } from '../shared/campaigns.ts'
import { fromEmails } from '../shared/workflows.ts'
import { app } from '../server/app.ts'
import { contacts, conversations, db, emailEvents, emailSends, mailboxes, messages, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { getSetting, removeSetting, setAccount } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { accountIds, currentAccount, inAccount, patchState, pointAtFakeGoogle, state } from '../server/providers/google-auth.ts'
import { checkGoogle, refreshMailbox, startGoogle } from '../server/providers/google-sync.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { createWorkflow, deleteWorkflow } from '../server/workflows/store.ts'
import { createContact, findByAddress } from '../server/services/contacts.ts'
import { ensureConversation, getConversation, listMessages } from '../server/services/conversations.ts'
import { pace, resumeInboxChecks } from '../server/services/inbox-check.ts'
import { dns, listMailboxes, mailboxEmails } from '../server/services/mailboxes.ts'
import { deliverDue, recoverStuck, retryMessage, sendMessage } from '../server/services/messages.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { APP, FakeGoogle, googleError, type FakeAccount } from './google-fake.ts'

const DAY = 86_400_000, FAST = { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 }
const fake = await new FakeGoogle().start(), gone = await new FakeGoogle().start()
gone.stop()
const ann = fake.add('ann@work-one.test'), bob = fake.add('bob@work-two.test')
const events: CrmEvent[] = []
let n = 0, A = '', B = ''
const person = (email = `lead${++n}@client.test`) => createContact({ name: 'Maya Chen', email, type: 'cold' })
const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const json = async (method: string, path: string, body?: unknown) => (await req(method, path, body)).json()
const list = (): Promise<MailboxView[]> => json('GET', '/mailboxes')
/** Adds a mailbox, or signs `account` in again. Says how it went. */
const connect = async (who: FakeAccount, account?: string) => { const { state, why } = await fake.signIn(app, account ? { account } : {}, who); return why ?? state }
const check = async (...ids: string[]) => { await eventsSettled(); const problems = []; for (const id of ids.length ? ids : accountIds()) problems.push(await inAccount(id, checkGoogle)); await eventsSettled(); return problems }
const mailOf = (contactId: string) => listMessages({ contactId, limit: 200 })
const campaign = (contactId: string, mailboxId: string, extra: object = {}) => runAs({ actor: 'campaign', depth: 0 }, () => sendMessage({ contactId, channel: 'email', mailboxId, subject: 'Quick question', body: 'Hi', origin: { workflowId: 'c1', stepId: 's1', variantId: 'v1', paced: true }, ...extra }))
/** An automation for a list, with one email. */
const listOf = (name: string, mailbox: string, subject = 'Hi', html = 'x') => createWorkflow({ name, list: true, graph: { triggers: [], steps: fromEmails([{ id: 's', waitDays: 0, wordings: [{ id: 'v', subject, html }] }]) }, settings: { email: { mailboxes: [mailbox] } } })
const sendOf = (id: string) => db.select().from(emailSends).where(eq(emailSends.messageId, id)).get()!
const reported = (type: string) => events.filter(e => e.type === type)
const people = () => db.select().from(contacts).all().length
/** A notice from a mail server that an email did not arrive. */
const bounce = (box: FakeAccount, lines: { headers?: string[]; report?: string; original?: string; from?: string; subject?: string; text?: string }, opts: { threadId?: string; at?: number } = {}) => box.deliver([
  `From: ${lines.from ?? 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>'}`, `To: ${box.email}`, `Subject: ${lines.subject ?? 'Delivery Status Notification (Failure)'}`, ...lines.headers ?? [], 'Content-Type: multipart/report; boundary="r"; report-type=delivery-status', '',
  '--r', 'Content-Type: text/plain; charset=utf-8', '', lines.text ?? 'Your message was not delivered.', ...(lines.report ? ['--r', 'Content-Type: message/delivery-status', '', lines.report] : []), ...(lines.original ? ['--r', 'Content-Type: text/rfc822-headers', '', lines.original] : []), '--r--'].join('\n'), opts)

beforeAll(() => {
  seed(); setAccount({ timezone: 'America/Los_Angeles', ownerName: 'Robin Muñoz', emailSignature: 'Robin\nAcme' })
  pointAtFakeGoogle(fake.url, FAST)
  const records: Record<string, string[]> = {
    'work-one.test': ['google-site-verification=1', 'v=spf1 include:mail.work-one.test ~all'], 'mail.work-one.test': ['v=spf1 include:_spf.google.com ~all'], 'google._domainkey.work-one.test': ['v=DKIM1; k=rsa; p=MIIB'], '_dmarc.work-one.test': ['v=DMARC1; p=none'],
    'work-two.test': ['v=spf1 include:other.test -all'], 'google._domainkey.work-two.test': ['v=DKIM1; k=rsa; p='],
  }
  const none = () => { throw Object.assign(new Error('none'), { code: 'ENOTFOUND' }) }
  dns.txt = async name => records[name] ?? none()
  dns.mx = async name => (name === 'work-one.test' || name === 'work-two.test' ? [{ exchange: 'smtp.google.com', priority: 1 }] : none())
  onEvent(e => { events.push(e) }); onEvent(onAnswer)
  startGoogle(); stopAll()
})
afterAll(() => fake.stop())
beforeEach(async () => { await eventsSettled(); for (const a of fake.accounts) a.calm(); events.length = 0; fake.calls.length = 0 })

describe('adding mailboxes', () => {
  it('asks for the Google app first', async () => {
    expect(await json('GET', '/mailboxes')).toEqual([])
    expect((await fake.signIn(app, {}, ann)).says).toMatch(/Set up Google in Settings first/)
    await fake.setUp(app)
    expect(await json('GET', '/google/status')).toMatchObject({ connected: false, app: { ready: true, clientId: APP.id } })
    expect(JSON.stringify(db.select().from(settings).all())).not.toContain(APP.secret)
  })
  it('connects the main account and two mailboxes with the same app, each with its own sign-in', async () => {
    expect(await fake.connect(app)).toMatchObject({ state: 'connected', account: 'main' })
    const asked: URL[] = [], note = (who: FakeAccount) => (link: string) => { asked.push(new URL(link)); return fake.approve(link, who) }
    for (const who of [ann, bob]) expect(await fake.signIn(app, {}, who, note(who))).toMatchObject({ state: 'connected', email: who.email, says: `${who.email} is connected` })
    expect(asked[0].searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.modify')
    expect(asked[0].searchParams.get('prompt')).toContain('select_account')
    const all = await list()
    expect(all.map(m => [m.email, m.main, m.connected, m.problem, m.sentToday, m.limitToday])).toEqual([['robin@gmail.com', true, true, null, 0, 5], ['ann@work-one.test', false, true, null, 0, 5], ['bob@work-two.test', false, true, null, 0, 5]])
    ;[, A, B] = all.map(m => m.id)
    expect(accountIds()[0]).toBe('main')
    expect(new Set(accountIds())).toEqual(new Set(['main', A, B]))
    expect([getSetting<any>('google').email, getSetting<any>(`google:${A}`).email, getSetting<any>(`google:${B}`).email]).toEqual(['robin@gmail.com', 'ann@work-one.test', 'bob@work-two.test'])
  })
  it('says what went wrong and changes nothing', async () => {
    const before = db.select().from(settings).all().length
    expect(await fake.signIn(app, {}, ann, link => ({ error: 'access_denied', state: new URL(link).searchParams.get('state')! }))).toMatchObject({ state: 'failed', why: 'denied' })
    expect(await connect(bob, A)).toBe('wrong_account')
    ann.grant = ['openid']
    expect(await connect(ann, A)).toBe('unticked')
    ann.grant = null
    expect((await fake.signIn(app, { account: 'made-up' })).says).toMatch(/not found/)
    expect(db.select().from(settings).all().length).toBe(before)
    expect((await list()).map(m => m.problem)).toEqual([null, null, null])
    // Signing in again is the same mailbox, not another one.
    expect(await connect(ann, A)).toBe('connected')
    expect(await connect(ann)).toBe('connected')
    // The same for the main account, which keeps its calendar although only email was asked for.
    expect(await connect(fake)).toBe('connected')
    expect((await list()).map(m => [m.id, m.syncCalendar])).toEqual([['main', true], [A, false], [B, false]])
  })
  it('keeps two things at once apart', async () => {
    const seen = await Promise.all([A, 'main', B].map(id => inAccount(id, async () => { await new Promise(r => setTimeout(r, 2)); return [currentAccount(), state().email] })))
    expect(seen).toEqual([[A, 'ann@work-one.test'], ['main', 'robin@gmail.com'], [B, 'bob@work-two.test']])
  })
  it('looks up what other mail servers look at, and keeps the last answer without internet', async () => {
    const one = await json('POST', `/mailboxes/${A}/check`)
    expect(one).toMatchObject({ health: 'good', healthNote: null, dns: { spf: true, dkim: true, dmarc: true, mx: true } })
    expect(await json('POST', `/mailboxes/${B}/check`)).toMatchObject({ health: 'bad', healthNote: expect.stringMatching(/work-two\.test does not say yet that Google may send/), dns: { spf: false, dkim: false, dmarc: false, mx: true } })
    expect(await json('POST', '/mailboxes/main/check')).toMatchObject({ health: 'good' })
    const { txt } = dns
    dns.txt = async () => { throw Object.assign(new Error('off'), { code: 'ETIMEOUT' }) }
    expect(await json('POST', `/mailboxes/${A}/check`)).toMatchObject({ dns: one.dns })
    dns.txt = txt
  })
})

describe('sending', () => {
  it('goes out from the mailbox it was written for, with its own name and signature', async () => {
    await json('PATCH', `/mailboxes/${B}`, { name: 'Bob from Acme', signature: 'Bob' })
    const c = person(), m = await campaign(c.id, B)
    expect(m).toMatchObject({ status: 'sent', mailboxId: B, fromAddress: 'bob@work-two.test', simulated: false })
    expect([fake.sent().length, ann.sent().length, bob.sent().length]).toEqual([0, 0, 1])
    expect(new Set(fake.calls.map(x => x.email))).toEqual(new Set(['bob@work-two.test']))
    const [mail] = bob.sent()
    expect(bob.header(mail.id, 'From')).toBe('Bob from Acme <bob@work-two.test>')
    expect(mail.raw).toContain('Bob')
    expect(mail.raw).not.toContain('Robin')
    expect(m.providerId).toBe(`${B}/${mail.id}`)
    // Without its own name and signature it uses the ones from the settings. An empty signature is none.
    await campaign(person().id, A)
    expect(ann.header(ann.sent()[0].id, 'From')).toContain('=?UTF-8?')
    expect(ann.sent()[0].raw).toContain('Acme')
    await json('PATCH', `/mailboxes/${A}`, { signature: '' })
    await campaign(person().id, A)
    expect(ann.sent()[1].raw).not.toContain('Acme')
  })
  it('keeps a follow-up in the same thread, and starts one of its own in another mailbox', async () => {
    const c = person(), one = await campaign(c.id, B), two = await campaign(c.id, B, { subject: 'Re: Quick question', threadId: one.threadId })
    expect(two.threadId).toBe(one.threadId)
    expect(bob.header(two.providerId!.split('/')[1], 'In-Reply-To')).toBe(one.rfcMessageId)
    const three = await campaign(c.id, A, { subject: 'Re: Quick question', threadId: one.threadId })
    expect(three.status).toBe('sent')
    expect(ann.header(three.providerId!.split('/')[1], 'References')).toBe(`${one.rfcMessageId} ${two.rfcMessageId}`)
  })
  it('answers a person from the mailbox they know', async () => {
    const c = person(), hand = (extra = {}) => sendMessage({ contactId: c.id, channel: 'email', subject: 'Hi', body: 'x', ...extra })
    expect(await hand()).toMatchObject({ mailboxId: null, fromAddress: 'robin@gmail.com' })
    const m = await campaign(c.id, B)
    expect(await hand()).toMatchObject({ fromAddress: 'bob@work-two.test' })
    bob.write(c.email!, 'Tell me more', { subject: 'Re: Quick question', threadId: m.threadId!, headers: `In-Reply-To: ${m.rfcMessageId}` })
    await check()
    await hand({ mailboxId: 'main', subject: 'From main' })
    expect(await hand({ subject: 'Re: Quick question' })).toMatchObject({ mailboxId: B, threadId: m.threadId, fromAddress: 'bob@work-two.test' })
    expect(await hand({ mailboxId: A })).toMatchObject({ mailboxId: A, fromAddress: 'ann@work-one.test' })
    // Asking for the thread that is in the main mailbox answers from there.
    const inMain = mailOf(c.id).find(x => x.subject === 'From main')!
    expect(await hand({ threadId: inMain.threadId, subject: 'Re: From main' })).toMatchObject({ mailboxId: null, threadId: inMain.threadId })
  })
  it('never turns into practice or another address when its mailbox is gone', async () => {
    const c = person()
    await expect(campaign(c.id, 'nope')).rejects.toThrow(/not connected any more/)
    expect(mailOf(c.id)).toHaveLength(0)
    expect(await sendMessage({ contactId: c.id, channel: 'email', mailboxId: 'nope', practice: true, subject: 'x', body: 'x' })).toMatchObject({ simulated: true, status: 'sent' })
  })
  it('counts an email once that only later turns out to have gone out', async () => {
    const c = person()
    bob.trouble(/POST \/upload/, 'act then drop'); bob.trouble(/GET \/gmail\/messages/, { status: 500 }, 50)
    const m = await campaign(c.id, B)
    expect([m.status, sendOf(m.id).sentAt]).toEqual(['failed', 0])
    bob.calm(); await check(); await check()
    expect(mailOf(c.id)).toMatchObject([{ id: m.id, status: 'sent' }])
    const { sentAt } = sendOf(m.id)
    expect(sentAt).toBeGreaterThan(0)
    // The same after the CRM was closed in the middle of it.
    const d = await campaign(person().id, B)
    db.update(messages).set({ status: 'sending', providerId: null }).where(eq(messages.id, d.id)).run(); db.update(emailSends).set({ sentAt: 0 }).where(eq(emailSends.messageId, d.id)).run()
    inAccount(B, () => patchState({ historyId: String(Number(state().historyId) - 1) }))
    recoverStuck(); await check()
    expect(mailOf(d.contactId)[0].status).toBe('sent')
    expect(sendOf(d.id).sentAt).toBeGreaterThan(0)
  })
})

describe('answers', () => {
  it('counts an answer once, for the email it answers', async () => {
    const c = person(), one = await campaign(c.id, B), two = await campaign(c.id, B, { subject: 'Re: Quick question', threadId: one.threadId })
    bob.write(c.email!, 'Yes', { subject: 'Re: Quick question', threadId: one.threadId!, headers: `In-Reply-To: ${one.rfcMessageId}\nReferences: ${one.rfcMessageId}` })
    await check(); await check()
    expect([sendOf(one.id).repliedAt, sendOf(two.id).repliedAt]).toEqual([expect.any(Number), null])
    expect(reported('email.replied')).toMatchObject([{ contactId: c.id, data: { sendId: one.id, automatic: false, workflowId: 'c1' } }])
    expect(reported('message.received')).toHaveLength(1)
    expect(mailOf(c.id).at(-1)).toMatchObject({ direction: 'in', mailboxId: B, body: 'Yes' })
  })
  it('gives an answer from another address to the person we wrote to', async () => {
    const c = person(), m = await campaign(c.id, B), before = people()
    bob.write('Maya <maya.private@else.test>', 'Writing from my other address', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` })
    bob.write('Assistant <pa@client.test>', 'She is out this week', { subject: 'Re: Quick question', threadId: m.threadId! })
    await check()
    expect(mailOf(c.id).slice(1)).toMatchObject([{ fromAddress: 'maya.private@else.test', direction: 'in' }, { fromAddress: 'pa@client.test', direction: 'in' }])
    expect(sendOf(m.id).repliedAt).not.toBeNull()
    expect(people()).toBe(before)
    // Someone who is here in their own right keeps their own conversation, and the answer still counts for the email.
    const other = person(), d = person(), sent = await campaign(d.id, B)
    bob.write(other.email!, 'I am the right person for this', { subject: 'Re: Quick question', headers: `In-Reply-To: ${sent.rfcMessageId}` })
    await check()
    expect(mailOf(other.id)).toHaveLength(1)
    expect(sendOf(sent.id).repliedAt).not.toBeNull()
  })
  it('finds an answer that Gmail put in spam, and leaves the rest there', async () => {
    const c = person(), m = await campaign(c.id, B), labels = ['SPAM', 'UNREAD']
    bob.write(c.email!, 'Junk', { subject: 'You won', labels }); bob.write(c.email!, 'Same thread, but it names nothing', { threadId: m.threadId!, labels })
    const { id } = bob.write(c.email!, 'Interested', { subject: 'Re: Quick question', labels, headers: `In-Reply-To: ${m.rfcMessageId}` })
    await check()
    expect(mailOf(c.id).map(x => x.body)).toEqual(['Hi', 'Interested'])
    expect(sendOf(m.id).repliedAt).not.toBeNull()
    bob.relabel(id, ['INBOX'], ['SPAM']); await check()
    expect(mailOf(c.id)).toHaveLength(2)
  })
  it('stores an email once that reached two of our mailboxes, with the one that wrote to them', async () => {
    const c = person(), m = await campaign(c.id, B), headers = `In-Reply-To: ${m.rfcMessageId}\nMessage-ID: <both-${n}@client.test>\nCc: ann@work-one.test`
    const raw = (subject = 'Re: Quick question') => `From: ${c.email}\nTo: bob@work-two.test\nSubject: ${subject}\n${headers}\nContent-Type: text/plain\n\nHello both`
    ann.deliver(raw()); await check(A)
    expect(mailOf(c.id).at(-1)).toMatchObject({ mailboxId: A })
    const { id } = bob.deliver(raw(), { threadId: m.threadId! }); await check(B); await check()
    expect(mailOf(c.id)).toHaveLength(2)
    expect(mailOf(c.id).at(-1)).toMatchObject({ mailboxId: B, providerId: `${B}/${id}`, threadId: m.threadId })
    expect(reported('email.replied')).toHaveLength(1)
    expect(getConversation(ensureConversation(c.id).id).unread).toBe(1)
  })
  it('keeps automatic answers apart from real ones, in any language', async () => {
    const cases: [headers: string, subject: string][] = [
      ['Auto-Submitted: auto-replied', 'Re: Quick question'], ['X-Autoreply: yes', 'Re: Quick question'], ['X-Autorespond: out', 'Re: Quick question'], ['Precedence: auto_reply', 'Re: Quick question'],
      ...['Automatic reply: Quick question', 'Out of Office Re: Quick question', 'Abwesenheitsnotiz: Quick question', 'Réponse automatique : Quick question', 'Respuesta automática: Quick question', 'Risposta automatica: Quick question', 'Automatisch antwoord: Quick question', 'Autosvar: Quick question', '自动回复: Quick question', '自動返信: Quick question']
        .map((subject): [string, string] => ['X-Note: none', `=?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`]),
    ]
    for (const [headers, subject] of cases) {
      const c = person(), m = await campaign(c.id, B)
      bob.write(c.email!, 'I am away', { subject, threadId: m.threadId!, headers: `${headers}\nIn-Reply-To: ${m.rfcMessageId}` })
      await check(B)
      expect([subject, sendOf(m.id).repliedAt, sendOf(m.id).autoRepliedAt]).toEqual([subject, null, expect.any(Number)])
      expect(mailOf(c.id)).toHaveLength(2)
      expect(getConversation(ensureConversation(c.id).id)).toMatchObject({ unread: 0, lastInboundAt: null })
      // And then the person answers after all.
      bob.write(c.email!, 'Back now', { subject: 'Re: Quick question', threadId: m.threadId!, headers: `In-Reply-To: ${m.rfcMessageId}` })
      await check(B)
      expect(sendOf(m.id).repliedAt).not.toBeNull()
    }
    expect(reported('message.received')).toHaveLength(cases.length)
  })
  it('takes a person who answers an email about being away for a person', async () => {
    const c = person(), m = await campaign(c.id, B, { subject: 'Out of office cover' })
    bob.write(c.email!, 'Yes please', { subject: 'Re: Out of office cover', threadId: m.threadId!, headers: 'Auto-Submitted: no' })
    bob.write(c.email!, 'And one more thing', { subject: 'Out of office cover', threadId: m.threadId! })
    await check()
    expect(sendOf(m.id)).toMatchObject({ repliedAt: expect.any(Number), autoRepliedAt: null })
  })
  it('leaves out warm-up mail, strangers and our own mailboxes', async () => {
    const before = [people(), db.select().from(conversations).all().length, db.select().from(messages).all().length, db.select().from(emailEvents).all().length]
    bob.write('stranger@warmup.test', 'Great chat, talk soon\n\nA6MQJAQ', { subject: 'Lunch plans | A6MQJAQ' })
    bob.write('ann@work-one.test', 'Sounds lovely', { subject: 'Weekend | 7XK2' })
    ann.write('ann@work-one.test', 'Sounds lovely', { to: 'bob@work-two.test', subject: 'Weekend | 7XK2', labels: ['SENT'] })
    ann.write('ann@work-one.test', 'Nice\n\nA6MQJAQ', { to: 'stranger@warmup.test', subject: 'Re: Lunch | A6MQJAQ', labels: ['SENT'] })
    fake.write('bob@work-two.test', 'Hello main', { subject: 'Hello' })
    bounce(bob, { headers: ['X-Failed-Recipients: stranger@warmup.test', 'In-Reply-To: <unknown@warmup.test>'], report: 'Action: failed\nStatus: 5.1.1' })
    bob.write('auto@warmup.test', 'Away', { subject: 'Automatic reply: Weekend', headers: 'Auto-Submitted: auto-replied' })
    await check()
    expect([people(), db.select().from(conversations).all().length, db.select().from(messages).all().length, db.select().from(emailEvents).all().length]).toEqual(before)
    expect(events).toHaveLength(0)
  })
  it('lets you try a campaign on your own address', async () => {
    const me = person('robin@gmail.com'), m = await campaign(me.id, B)
    await check()
    const arrived = [...fake.mail.values()].at(-1)!
    expect(fake.header(arrived.id, 'From')).toContain('bob@work-two.test')
    expect(mailOf(me.id)).toHaveLength(1)
    fake.write('robin@gmail.com', 'It works', { to: 'bob@work-two.test', subject: 'Re: Quick question', labels: ['SENT'], headers: `In-Reply-To: ${m.rfcMessageId}` })
    bob.write('robin@gmail.com', 'It works', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` })
    await check(); await check()
    expect(mailOf(me.id).map(x => [x.direction, x.body])).toEqual([['out', 'Hi'], ['in', 'It works']])
    expect(sendOf(m.id).repliedAt).not.toBeNull()
  })
  it('still sees answers to campaigns when the main account keeps its own email out', async () => {
    await json('PATCH', '/mailboxes/main', { syncMail: false })
    const c = person(), m = await campaign(c.id, 'main')
    expect(m).toMatchObject({ mailboxId: null, fromAddress: 'robin@gmail.com' })
    fake.write(c.email!, 'Something private', { subject: 'Dinner' })
    fake.write(c.email!, 'Yes', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` })
    await check()
    expect(mailOf(c.id).map(x => x.body)).toEqual(['Hi', 'Yes'])
    await json('PATCH', '/mailboxes/main', { syncMail: true })
    await check()
  })
  it('takes an unsubscribe email as a no and does not show it', async () => {
    const c = person(), m = await campaign(c.id, B), { token } = sendOf(m.id)
    bob.write(c.email!, '', { subject: `unsubscribe ${token}` }); bob.write('relay@mail.test', '', { subject: `Unsubscribe ${token}` })
    bob.write(c.email!, 'Please take me off', { subject: 'unsubscribe' })
    await check(); await check()
    expect(sendOf(m.id).unsubscribedAt).not.toBeNull()
    expect(reported('email.unsubscribed')).toMatchObject([{ contactId: c.id, data: { sendId: m.id } }])
    // Without the token it is an ordinary answer.
    expect(mailOf(c.id).slice(1).map(x => x.body)).toEqual(['Please take me off'])
  })
})

describe('emails that come back', () => {
  it('finds the exact email, says whether the address is bad, and counts it once', async () => {
    const c = person(), one = await campaign(c.id, B), two = await campaign(c.id, B, { subject: 'Re: Quick question', threadId: one.threadId })
    const report = `Reporting-MTA: dns; googlemail.com\n\nFinal-Recipient: rfc822; ${c.email}\nAction: failed\nStatus: 5.1.1`
    bounce(bob, { headers: [`X-Failed-Recipients: ${c.email}`, `In-Reply-To: ${two.rfcMessageId}`, `References: ${two.rfcMessageId}`], report }, { threadId: one.threadId! })
    bounce(bob, { headers: [`X-Failed-Recipients: ${c.email}`, `In-Reply-To: ${two.rfcMessageId}`], report }, { threadId: one.threadId! })
    await check(); await check()
    expect([sendOf(one.id).bouncedAt, sendOf(two.id).bouncedAt]).toEqual([null, expect.any(Number)])
    expect(mailOf(c.id).map(m => m.status)).toEqual(['sent', 'failed'])
    expect(reported('email.bounced')).toMatchObject([{ data: { sendId: two.id, hard: true, detail: 'That email address does not exist.' } }])
    expect(db.select().from(notifications).all().filter(x => /bounced/.test(x.title))).toHaveLength(0)
  })
  it('finds it hours later by the address, from any mail server, and by the copied headers', async () => {
    const [a, b, d] = [person(), person(), person()], [first, second, third] = [await campaign(a.id, B), await campaign(b.id, B), await campaign(d.id, B)], later = Date.now() + 9 * 3_600_000
    await campaign(person().id, B)
    bounce(bob, { from: 'postmaster@client.test', subject: 'Undeliverable: Quick question', report: `Final-Recipient: rfc822;${a.email}\nAction: failed\nStatus: 5.2.2` }, { at: later })
    bounce(bob, { from: 'MicrosoftExchange329@client.test', subject: 'Message blocked', report: 'Action: failed\nStatus: 5.7.1', original: `Received: by x\nX-CRM-ID: ${second.rfcMessageId}\nSubject: Quick question` }, { at: later })
    // Not a report at all, only words. The policy talk is in the copy of our own email and is not the reason.
    bob.deliver(`From: MAILER-DAEMON@old.test\nTo: bob@work-two.test\nSubject: Undelivered Mail Returned to Sender\nX-Failed-Recipients: ${d.email}\nContent-Type: multipart/mixed; boundary="r"\n\n--r\nContent-Type: text/plain\n\nUnknown user\n--r\nContent-Type: message/rfc822\n\nMessage-ID: ${third.rfcMessageId}\nSubject: Our spam policy\n\nblocked\n--r--`, { at: later })
    await check()
    expect([first, second, third].map(m => db.select().from(messages).where(eq(messages.id, m.id)).get()!.error)).toEqual(['This email bounced. Their mailbox is full.', 'This email bounced. Their mail server refused it.', 'This email bounced. That email address does not exist.'])
    expect(reported('email.bounced').map(e => [e.data.sendId, e.data.hard])).toEqual([[first.id, false], [second.id, false], [third.id, true]])
  })
  it('does not count a delay, or a colleague it was passed on to', async () => {
    const c = person(), m = await campaign(c.id, B)
    bounce(bob, { subject: 'Delivery Status Notification (Delay)', headers: [`In-Reply-To: ${m.rfcMessageId}`], report: `Final-Recipient: rfc822; ${c.email}\nAction: delayed\nStatus: 4.4.1` })
    bounce(bob, { headers: [`In-Reply-To: ${m.rfcMessageId}`], report: 'Final-Recipient: rfc822; forwarded@else.test\nAction: failed\nStatus: 5.1.1' })
    await check()
    expect(sendOf(m.id).bouncedAt).toBeNull()
    expect(mailOf(c.id)[0].status).toBe('sent')
  })
  it('knows an email went out when it comes back, and sends it anew when asked', async () => {
    const c = person()
    bob.trouble(/POST \/upload/, 'act then drop'); bob.trouble(/GET \/gmail\/messages/, { status: 500 }, 50)
    const m = await campaign(c.id, B)
    expect(m.status).toBe('failed')
    bob.calm()
    const id = bob.header(bob.sent().at(-1)!.id, 'Message-ID')
    bounce(bob, { headers: [`In-Reply-To: ${id}`], report: 'Action: failed\nStatus: 5.1.1' })
    await check()
    expect(mailOf(c.id)).toMatchObject([{ status: 'failed', error: expect.stringMatching(/bounced/) }])
    expect(sendOf(m.id)).toMatchObject({ sentAt: expect.any(Number), bouncedAt: expect.any(Number) })
    expect(sendOf(m.id).sentAt).toBeGreaterThan(0)
    const before = bob.sent().length
    expect((await retryMessage(m.id)).status).toBe('sent')
    expect(bob.sent().length).toBe(before + 1)
    db.update(messages).set({ status: 'failed', error: 'This email came back. Their mailbox is full.' }).where(eq(messages.id, m.id)).run()
    expect((await retryMessage(m.id)).status).toBe('sent')
    expect(bob.sent().length).toBe(before + 2)
  })
})

describe('trouble with one mailbox', () => {
  it('does not stop the others', async () => {
    const c = person(), d = person(), one = await campaign(c.id, A), two = await campaign(d.id, B)
    ann.revoked = true; ann.expireTokens()
    ann.write(c.email!, 'to Ann', { subject: 'Re: Quick question', headers: `In-Reply-To: ${one.rfcMessageId}` }); bob.write(d.email!, 'to Bob', { subject: 'Re: Quick question', headers: `In-Reply-To: ${two.rfcMessageId}` })
    expect(await check('main', A, B)).toEqual([null, 'sign_in', null])
    expect([mailOf(c.id).length, mailOf(d.id).length]).toEqual([1, 2])
    const [main, annBox, bobBox] = await list()
    expect([main.problem, annBox.problem, annBox.fix, bobBox.problem]).toEqual([null, expect.stringMatching(/sign in again/), 'sign_in', null])
    expect(db.select().from(notifications).all().filter(x => /sign in again/.test(x.title))).toMatchObject([{ title: 'ann@work-one.test needs you to sign in again', link: `/workflows?tab=mailboxes&box=${A}` }])
    // What is written meanwhile waits, but not for someone who answered before it could go out.
    const quiet = person(), held = await campaign(quiet.id, A), late = await campaign(c.id, A, { subject: 'Re: Quick question', threadId: one.threadId })
    expect([held.error, late.error]).toEqual([expect.stringMatching(/goes out by itself/), expect.stringMatching(/goes out by itself/)])
    ann.write(c.email!, 'one more', { subject: 'Re: Quick question', headers: `In-Reply-To: ${one.rfcMessageId}` })
    const sent = [ann.sent().length, bob.sent().length]
    await check(B)
    expect(await connect(ann, A)).toBe('connected')
    await check(); await check()
    expect([ann.sent().length, bob.sent().length]).toEqual([sent[0] + 1, sent[1]])
    expect(mailOf(quiet.id)[0].status).toBe('sent')
    expect(mailOf(c.id).map(m => [m.direction, m.status])).toEqual([['out', 'sent'], ['in', 'received'], ['out', 'failed'], ['in', 'received']])
    expect(sendOf(late.id).sentAt).toBe(0)
  })
  it('does not wait for a slow one', async () => {
    const d = person()
    ann.trouble(/GET \/gmail\/profile/, googleError(503, 'backendError'), 3)
    const slow = inAccount(A, checkGoogle)
    bob.write(d.email!, 'quick', {})
    await check(B)
    expect(mailOf(d.id)).toHaveLength(1)
    await slow
  })
  it('reads a mailbox before a follow-up, and refuses when it cannot', async () => {
    const c = person(), m = await campaign(c.id, B)
    await check(B); fake.calls.length = 0
    await refreshMailbox(B, 60_000)
    expect(fake.calls).toHaveLength(0)
    bob.write(c.email!, 'Yes', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` })
    await Promise.all([refreshMailbox(B, 0), refreshMailbox(B, 0)])
    expect(sendOf(m.id).repliedAt).not.toBeNull()
    pointAtFakeGoogle(gone.url)
    // Not 0: read within the same millisecond, it would be fresh enough.
    await expect(refreshMailbox(B, -1)).rejects.toThrow(/Could not reach Google/)
    pointAtFakeGoogle(fake.url, FAST)
    await check()
  })
  it('asks once for a new secret when Google no longer takes it, for all of them', async () => {
    const before = db.select().from(notifications).all().length, wasSecret = APP.secret, changeTo = (secret: string) => { fake.secrets.set(APP.id, secret); return { id: APP.id, secret } }
    const fresh = changeTo('GOCSPX-replaced-secret-22222')
    ann.expireTokens(); bob.expireTokens()
    expect(await check(A, B)).toEqual(['wrong_secret', 'wrong_secret'])
    expect(await json('GET', '/google/status')).toMatchObject({ connected: true, app: { ready: false, clientId: APP.id } })
    expect(db.select().from(notifications).all().length).toBe(before + 1)
    expect(await (await fake.setUp(app, fresh)).json()).toMatchObject({ ready: true })
    expect(await check()).toEqual([null, null, null])
    await fake.setUp(app, changeTo(wasSecret))
  })
})

describe('numbers and limits', () => {
  it('starts slowly and counts only campaign emails that really went out', async () => {
    db.delete(emailSends).run()
    await campaign(person().id, B); await campaign(person().id, B); await sendMessage({ contactId: person().id, channel: 'email', mailboxId: B, subject: 'By hand', body: 'x' }); await campaign(person().id, B, { practice: true })
    const box = () => listMailboxes().find(m => m.id === B)!
    expect(box()).toMatchObject({ sentToday: 2, otherToday: 1, limitToday: 5, stats30d: { sent: 2, replied: 0, bounced: 0 } })
    const old = (await campaign(person().id, B)).id
    // One day of sending so far, however long ago it was.
    db.update(emailSends).set({ sentAt: Date.now() - 4 * DAY }).where(eq(emailSends.messageId, old)).run()
    expect(box()).toMatchObject({ sentToday: 2, limitToday: 8 })
    db.update(emailSends).set({ sentAt: Date.now() - 60 * DAY }).where(eq(emailSends.messageId, old)).run()
    expect(box()).toMatchObject({ limitToday: 8, stats30d: { sent: 2 } })
    expect(await json('PATCH', `/mailboxes/${B}`, { dailyLimit: 3 })).toMatchObject({ limitToday: 3 })
    expect(await json('PATCH', `/mailboxes/${B}`, { dailyLimit: 40, rampUp: false, gapMin: 5, paused: true })).toMatchObject({ limitToday: 40, gapMin: 5, paused: true })
    expect((await req('PATCH', `/mailboxes/${B}`, { dailyLimit: 0 })).status).toBe(400)
    expect((await req('PATCH', '/mailboxes/nope', { name: 'x' })).status).toBe(404)
  })
  it('warns when a lot comes back', async () => {
    const base = { contactId: 'x', mailboxId: A, workflowId: 'c9', sentAt: Date.now() - DAY }, row = (i: number, extra = {}) => ({ ...base, messageId: `h${i}`, token: `h${i}`, contactId: `p${i}`, ...extra })
    db.insert(emailSends).values(Array.from({ length: 100 }, (_, i) => row(i, i < 3 ? { bouncedAt: 1 } : i < 10 ? { repliedAt: 1 } : {}))).run()
    const box = () => listMailboxes().find(m => m.id === A)!
    expect(box()).toMatchObject({ health: 'watch', healthNote: expect.stringMatching(/^3% of its emails bounced/), stats30d: { sent: 100, replied: 7, bounced: 3 } })
    db.update(emailSends).set({ bouncedAt: 1 }).where(eq(emailSends.mailboxId, A)).run()
    expect(box()).toMatchObject({ health: 'bad' })
    db.update(emailSends).set({ bouncedAt: null, repliedAt: null }).where(eq(emailSends.mailboxId, A)).run()
    expect(box()).toMatchObject({ health: 'watch', healthNote: expect.stringMatching(/Hardly anyone replies/) })
  })
})

describe('a reply-to address', () => {
  it('goes along with every email, warns when nobody would see the answers, and counts them when somebody does', async () => {
    db.update(mailboxes).set({ paused: false }).run()
    expect(await json('PATCH', `/mailboxes/${A}`, { replyTo: 'help@elsewhere.test' })).toMatchObject({ answersLost: true })
    const c1 = listOf('Reply to', A)
    expect(checkWorkflow(c1.id).warnings.map(w => w.message)).toContain('Replies to ann@work-one.test go to help@elsewhere.test, which is not connected here. Nobody counts them, and people who reply still get the follow-ups')
    // The other mailbox does not bring its own mail in and never sent a campaign. Its answers to this one still count.
    await json('PATCH', `/mailboxes/${B}`, { syncMail: false }); db.delete(emailSends).where(eq(emailSends.mailboxId, B)).run()
    expect(await json('PATCH', `/mailboxes/${A}`, { replyTo: 'bob+sales@work-two.test' })).toMatchObject({ answersLost: false })
    expect(checkWorkflow(c1.id).warnings.some(w => /Replies to/.test(w.message))).toBe(false)
    const c = person(), m = await campaign(c.id, A)
    expect(ann.header(ann.sent().at(-1)!.id, 'Reply-To')).toBe('bob+sales@work-two.test')
    await check()
    bob.write(c.email!, 'Tell me more', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` })
    bob.write('stranger@client.test', 'Something else')
    await check()
    expect(sendOf(m.id).repliedAt).toBeGreaterThan(0)
    expect(findByAddress({ email: 'stranger@client.test' })).toBeNull()
    await json('PATCH', `/mailboxes/${A}`, { replyTo: null }); await json('PATCH', `/mailboxes/${B}`, { syncMail: true })
    await campaign(person().id, A)
    expect(ann.header(ann.sent().at(-1)!.id, 'Reply-To')).toBeUndefined()
    deleteWorkflow(c1.id)
  })
})

describe('the inbox check', () => {
  const landed = () => Object.fromEntries((listMailboxes().find(m => m.id === A)!.inboxCheck?.results ?? []).map(r => [r.email, r.where]))
  const until = async (done: () => boolean) => { for (let i = 0; i < 300 && !done(); i++) await new Promise(r => setTimeout(r, 10)) }
  it('sends the chosen email for real to the other mailboxes, says where each landed, and is counted nowhere', async () => {
    Object.assign(pace, { firstMs: 5, mostMs: 20, giveUpMs: 400 })
    const c = listOf('Look', A, 'A question for {{company.name | you}}', '<p>Hello there</p>'), ask = { workflowId: c.id, stepId: 's', wordingId: 'v' }
    await check(); await eventsSettled()
    const counts = () => [people(), db.select().from(messages).all().length, db.select().from(emailSends).all().length, db.select().from(emailEvents).all().length, db.select().from(conversations).all().length, listMailboxes().map(m => [m.sentToday, m.stats30d.sent])]
    const before = counts()
    fake.lands = ['SPAM', 'UNREAD']; bob.lands = ['INBOX', 'CATEGORY_PROMOTIONS', 'UNREAD']
    const started = await json('POST', `/mailboxes/${A}/inbox-check`, ask) as MailboxView
    expect(started.inboxCheck).toMatchObject({ today: 1, subject: 'A question for you', results: [{ where: 'waiting' }, { where: 'waiting' }] })
    const mail = ann.sent().at(-1)!
    expect([ann.header(mail.id, 'From'), ann.header(mail.id, 'Subject')]).toEqual([expect.stringContaining('ann@work-one.test'), 'A question for you'])
    await until(() => !Object.values(landed()).includes('waiting'))
    expect(landed()).toEqual({ 'robin@gmail.com': 'spam', 'bob@work-two.test': 'promotions' })
    await check(); await eventsSettled()
    expect(counts()).toEqual(before)

    fake.lands = ['INBOX', 'CATEGORY_PERSONAL', 'UNREAD']; bob.lands = ['CATEGORY_UPDATES', 'INBOX']
    await json('POST', `/mailboxes/${A}/inbox-check`, ask); await until(() => !Object.values(landed()).includes('waiting'))
    expect(landed()).toEqual({ 'robin@gmail.com': 'inbox', 'bob@work-two.test': 'other' })
    // One never arrives. The CRM is closed meanwhile and goes on looking when it is back.
    fake.neighbors = []; ann.neighbors = [bob]; bob.lands = ['INBOX', 'UNREAD']
    await json('POST', `/mailboxes/${A}/inbox-check`, ask); resumeInboxChecks()
    await until(() => !Object.values(landed()).includes('waiting'))
    expect(landed()).toEqual({ 'robin@gmail.com': 'missing', 'bob@work-two.test': 'inbox' })
    const enough = await req('POST', `/mailboxes/${A}/inbox-check`, ask)
    expect([enough.status, (await enough.json()).error]).toEqual([429, '3 checks a day are enough for one mailbox. Try again tomorrow.'])
    expect(ann.sent().filter(m => ann.header(m.id, 'Subject') === 'A question for you')).toHaveLength(6)
    await check(); await eventsSettled()
    expect(counts()).toEqual(before)
    // Tomorrow it starts over.
    db.update(mailboxes).set({ inboxCheck: { ...listMailboxes().find(m => m.id === A)!.inboxCheck!, at: Date.now() - DAY - 1000 } }).where(eq(mailboxes.id, A)).run()
    expect((await req('POST', `/mailboxes/${A}/inbox-check`, ask)).status).toBe(200)
    await until(() => !Object.values(landed()).includes('waiting'))
    for (const a of fake.accounts) { a.neighbors = fake.accounts.filter(b => b !== a); a.lands = ['INBOX', 'UNREAD'] }
    deleteWorkflow(c.id)
  })
  it('counts no check that never went out, and says why', async () => {
    const c = listOf('Look', B, 'Hi', '<p>Hello</p>'), ask = { workflowId: c.id, stepId: 's', wordingId: 'v' }
    bob.trouble(/upload/, googleError(400, 'failedPrecondition', 'Mail service not enabled'), 10)
    const failed = await req('POST', `/mailboxes/${B}/inbox-check`, ask)
    expect([failed.status, (await failed.json()).error]).toEqual([502, 'Gmail refused this email: Mail service not enabled'])
    expect(listMailboxes().find(m => m.id === B)!.inboxCheck).toBeNull()
    bob.calm()
    expect((await req('POST', `/mailboxes/${B}/inbox-check`, { ...ask, stepId: 'gone' })).status).toBe(404)
    deleteWorkflow(c.id)
  })
})

describe('removing a mailbox', () => {
  it('signs it out, keeps its numbers, and carries on when it is added again', async () => {
    expect((await req('DELETE', '/mailboxes/nope')).status).toBe(404)
    // Two days of sending so far, one of them weeks ago.
    db.insert(emailSends).values([40, 3].map(d => ({ messageId: `d${d}`, token: `d${d}`, contactId: `d${d}`, mailboxId: B, workflowId: 'c9', paced: true, sentAt: Date.now() - d * DAY }))).run()
    expect(await json('PATCH', `/mailboxes/${B}`, { rampUp: true, rampStart: 4, rampStep: 6, tags: ['Cold'] })).toMatchObject({ limitToday: 16 })
    const c = person(), m = await campaign(c.id, B), later = await campaign(c.id, B, { scheduledAt: Date.now() + 5 })
    expect(await json('DELETE', `/mailboxes/${B}`)).toEqual({ ok: true })
    expect(bob.revoked).toBe(true)
    expect(accountIds()).toEqual(['main', A])
    expect(db.select().from(settings).all().some(s => s.key.includes(B))).toBe(false)
    expect((await list()).map(x => x.id)).toEqual(['main', A])
    expect(sendOf(m.id).sentAt).toBeGreaterThan(0)
    expect(mailboxEmails().get(B)).toBe('bob@work-two.test')
    await new Promise(r => setTimeout(r, 10)); await deliverDue()
    expect(mailOf(c.id).find(x => x.id === later.id)).toMatchObject({ status: 'failed', simulated: false, error: expect.stringMatching(/not connected any more/) })
    // A person who only knew that mailbox is written to from the main one now.
    expect(await sendMessage({ contactId: c.id, channel: 'email', subject: 'Hi', body: 'x' })).toMatchObject({ mailboxId: null, status: 'sent' })
    expect(await connect(bob)).toBe('connected')
    expect((await list()).at(-1)).toMatchObject({ id: B, name: 'Bob from Acme', dailyLimit: 40, limitToday: 16, tags: ['Cold'], stats30d: { sent: 2 } })
  })
  it('leaves the others alone when the main account is disconnected', async () => {
    const c = person(), m = await campaign(c.id, B)
    bob.write(c.email!, 'Yes', { subject: 'Re: Quick question', headers: `In-Reply-To: ${m.rfcMessageId}` }); fake.write(c.email!, 'to main', {})
    await check()
    expect(mailOf(c.id)).toHaveLength(3)
    await json('DELETE', '/mailboxes/main?deleteMail=true')
    expect(mailOf(c.id).map(x => x.body)).toEqual(['Hi', 'Yes'])
    expect((await list()).map(x => x.id)).toEqual([A, B])
    expect(await check()).toEqual([null, null])
    expect(await campaign(person().id, B)).toMatchObject({ status: 'sent' })
    expect(await fake.connect(app)).toMatchObject({ state: 'connected', account: 'main' })
    expect(await check()).toEqual([null, null, null])
    fake.expireTokens()
    expect(await check('main')).toEqual([null])
    expect((await list()).map(x => x.id)).toEqual(['main', A, B])
  })
  it('asks to sign in again when a sign-in was lost, and stays the same mailbox', async () => {
    removeSetting(`google_tokens:${A}`)
    expect((await list()).find(m => m.id === A)).toMatchObject({ connected: false, fix: 'sign_in', problem: expect.stringMatching(/not connected any more/) })
    expect(await connect(ann, A)).toBe('connected')
    expect((await list()).find(m => m.id === A)).toMatchObject({ connected: true, problem: null })
  })
  it('brings a deleted person back when they answer, with everything there was', async () => {
    const c = person(), m = await campaign(c.id, B), before = people()
    deleteContacts([c.id])
    expect(people()).toBe(before - 1)
    bob.write(c.email!, 'Yes', { subject: 'Re: Quick question', threadId: m.threadId!, headers: `In-Reply-To: ${m.rfcMessageId}` })
    await check()
    expect(findByAddress({ email: c.email! })!.id).toBe(c.id)
    expect(people()).toBe(before)
    expect(sendOf(m.id)).toMatchObject({ contactId: c.id, repliedAt: expect.any(Number) })
  })
})

it('has a row for every mailbox', () => { expect(db.select().from(mailboxes).all().map(m => m.id).sort()).toEqual([A, B, 'main'].sort()) })
