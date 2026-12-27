import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { app } from '../server/app.ts'
import { appointments, db, files, googleEvents, messages, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { getSetting, setAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { patchState, pointAtFakeGoogle, state } from '../server/providers/google-auth.ts'
import { calendarIdle } from '../server/providers/google-calendar.ts'
import { bringInHistory, historyPending } from '../server/providers/google-mail.ts'
import { checkGoogle, startGoogle } from '../server/providers/google-sync.ts'
import { bookAppointment, createCalendar, deleteAppointment, freeSlots, getAppointment, listCalendars, listGoogleEvents, updateAppointment } from '../server/services/calendars.ts'
import { createContact, findByAddress, setDnd } from '../server/services/contacts.ts'
import { ensureConversation, getConversation, listMessages, updateConversation } from '../server/services/conversations.ts'
import { readFile, saveFile } from '../server/services/files.ts'
import { deliverDue, receiveMessage, retryMessage, sendMessage } from '../server/services/messages.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { APP, FakeGoogle, googleError } from './google-fake.ts'

const fake = await new FakeGoogle().start()
/** An address nothing answers on, like Google with the internet off. */
const gone = await new FakeGoogle().start()
gone.stop()
const FAST = { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 }
const events: CrmEvent[] = []
const DAY = 86_400_000
let n = 0, refused = ''
const person = (name = 'Maya Chen') => createContact({ name, email: `person${++n}@client.test` })
const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
/** The main account, as the screens see it. */
const status = async () => ({ ...await (await req('GET', '/api/google/status')).json(), ...(await (await req('GET', '/api/mailboxes')).json())[0] })
const set = (patch: object) => req('PATCH', '/api/mailboxes/main', patch)
const disconnect = async (deleteMail = false) => { await req('DELETE', `/api/mailboxes/main?deleteMail=${deleteMail}`); return (await req('GET', '/api/google/status')).json() }
/** Email and calendar of the main account. Says how it went. */
async function signIn(answer?: (link: string) => Record<string, string>) { const { state, why } = await fake.signIn(app, { calendar: true }, fake, answer); return why ?? state }
const saveApp = async (body: object) => (await (await req('POST', '/api/google/app', body)).json()) as any
const check = async () => { await eventsSettled(); await calendarIdle(); const problem = await checkGoogle(); await eventsSettled(); return problem }
const mailOf = (contactId: string) => listMessages({ contactId, limit: 200 })

beforeAll(async () => {
  seed(); setAccount({ timezone: 'America/Los_Angeles' })
  pointAtFakeGoogle(fake.url, FAST)
  onEvent(e => { events.push(e) })
  startGoogle(); stopAll()
})
afterAll(() => fake.stop())
beforeEach(async () => { await eventsSettled(); fake.calm(); events.length = 0; fake.calls.length = 0 })

describe('signing in', () => {
  it('takes the app from the file or from two boxes, and says what is wrong with it', async () => {
    const wrong = async (body: object) => (await saveApp(body)).error
    expect((await fake.signIn(app)).says).toMatch(/Set up Google in Settings first/)
    expect(await wrong({ pasted: 'holiday.jpg' })).toMatch(/not the file from Google/)
    expect(await wrong({ clientId: 'nonsense', clientSecret: APP.secret })).toMatch(/not the client ID/)
    expect(await wrong({ clientId: APP.id, clientSecret: APP.id })).toMatch(/client ID again/)
    expect(await wrong({ clientId: APP.id, clientSecret: '' })).toMatch(/secret is missing/)
    expect(await wrong({ clientId: APP.id, clientSecret: 'GOCSPX-****wxyz' })).toMatch(/too short/)
    expect(await wrong({ clientId: '123-abc.apps.googleusercontent.com', clientSecret: APP.secret })).toMatch(/does not know that client ID/)
    expect(await wrong({ clientId: APP.id, clientSecret: 'GOCSPX-wrong-secret-0000' })).toMatch(/did not accept that secret/)
    expect(await status()).toMatchObject({ connected: false, app: { ready: false, clientId: null } })
    // The address may be missing in the file, because it was downloaded before it was added.
    const file = (redirect_uris?: string[]) => JSON.stringify({ web: { client_id: APP.id, project_id: 'my-crm-1', client_secret: APP.secret, redirect_uris } })
    expect(await saveApp({ pasted: file(['https://example.com/x']) })).toMatchObject({ ready: true, clientId: APP.id, personal: false, done: { app: true, address: false, published: null } })
    // Google leaves the list out of the file when no address was added.
    expect((await saveApp({ pasted: file() })).done.address).toBe(false)
    expect(await saveApp({ pasted: file(['http://localhost:4747/api/google/callback']) })).toEqual({ ready: true, clientId: APP.id, personal: false, redirectUri: 'http://localhost:4747/api/google/callback', done: { app: true, address: true, apis: null, published: null } })
    // Copied from the page with a line break in it.
    expect(await saveApp({ clientId: ` ${APP.id}\n`, clientSecret: `${APP.secret.slice(0, 12)}\n${APP.secret.slice(12)}` })).toMatchObject({ ready: true })
  })
  it('explains each way a sign-in can go wrong and saves nothing', async () => {
    expect(await signIn(link => ({ error: 'access_denied', state: fake.approve(link).state }))).toBe('denied')
    expect(await signIn(link => ({ error: 'admin_policy_enforced', state: fake.approve(link).state }))).toBe('admin')
    // A made-up answer says nothing about the sign-in that is still going on.
    expect(await signIn(link => ({ ...fake.approve(link), state: 'forged' }))).toBe('waiting')
    const all = fake.grant
    fake.grant = all.slice(0, 1)
    expect(await signIn()).toBe('unticked')
    fake.grant = all
    fake.trouble(/GET \/calendar/, googleError(403, 'accessNotConfigured'))
    expect(await signIn()).toBe('calendar_off')
    expect(await status()).toMatchObject({ connected: false, app: { ready: true, done: { apis: false } } })
  })
  it('connects, and a link works only once', async () => {
    let used: Record<string, string> = {}
    expect(await signIn(link => (used = fake.approve(link)))).toBe('connected')
    expect(await status()).toMatchObject({ id: 'main', main: true, connected: true, email: 'robin@gmail.com', problem: null, syncMail: true, newContactsFromMail: false, syncCalendar: true, app: { done: { app: true, address: true, apis: true, published: true } } })
    const again = await app.request(`http://localhost:4747/api/google/callback?${new URLSearchParams(used)}`, { headers: { host: 'localhost:4747' } }, { door: 'home' })
    expect(await again.text()).toContain('This did not work yet')
    expect((await status()).problem).toBeNull()
  })
  it('never returns or stores a secret in the clear', async () => {
    const text = JSON.stringify(await status()) + JSON.stringify(db.$client.prepare('select * from settings').all())
    for (const s of [APP.secret, getSetting<any>('google_tokens').refreshToken, getSetting<any>('google_tokens').accessToken]) expect(text).not.toContain(s)
  })
  it('refuses a different account while connected', async () => {
    fake.email = 'other@gmail.com'
    expect(await fake.signIn(app, { account: 'main' }, fake)).toMatchObject({ state: 'failed', why: 'wrong_account', email: 'robin@gmail.com' })
    fake.email = 'robin@gmail.com'
    expect(await fake.signIn(app, { account: 'main' }, fake)).toMatchObject({ state: 'connected', account: 'main' })
    expect((await status()).syncCalendar).toBe(true)
  })
  it('refreshes an expired token once, however many requests need it', async () => {
    await check(); fake.expireTokens(); fake.refreshes = 0
    const c = person()
    const sent = await Promise.all([1, 2, 3, 4].map(i => sendMessage({ contactId: c.id, channel: 'email', subject: `Subject ${i}`, body: 'x' })))
    expect(sent.map(m => m.status)).toEqual(['sent', 'sent', 'sent', 'sent'])
    expect(fake.refreshes).toBe(1)
  })
})

describe('sending', () => {
  it('sends text and HTML with names, emoji, copies and attachments intact', async () => {
    setAccount({ ownerName: 'Robin Muñoz 🎉', emailSignature: 'Robin\nAcme' })
    const c = person('Zoë Ørsted'), data = Buffer.from([0, 255, 13, 10, 13, 10, 200, 45, 45])
    const file = saveFile({ name: 'résumé final.pdf', mime: 'application/pdf', data })
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Héllo 🎉 there', body: 'Hi 🎉 <Zoë>\nLine two', cc: 'a@x.test, "Doe, Jane" <jane@x.test>', bcc: 'hidden@x.test', fileIds: [file.id] })
    expect(m).toMatchObject({ status: 'sent', simulated: false, provider: 'gmail', fromAddress: 'robin@gmail.com' })
    const mail = fake.mail.get(m.providerId!)!
    expect(m.threadId).toBe(mail.threadId)
    expect(m.rfcMessageId).toBe(fake.header(mail.id, 'Message-ID'))
    expect(fake.header(mail.id, 'To')).toBe(c.email)
    expect(fake.header(mail.id, 'Cc')).toContain('"Doe, Jane" <jane@x.test>')
    expect(fake.header(mail.id, 'Bcc')).toBe('hidden@x.test')
    expect(fake.header(mail.id, 'Subject')).toMatch(/^[\x20-\x7e]+$/)
    const [alternatives, attachment] = mail.payload.parts!
    const [text, html] = alternatives.parts!.map(p => Buffer.from(p.body.data!, 'base64url').toString())
    expect(text.replace(/\r/g, '')).toBe('Hi 🎉 <Zoë>\nLine two\n\nRobin\nAcme')
    expect(html).toContain('Hi 🎉 &lt;Zoë&gt;<br>Line two')
    expect(html).toContain('Robin<br>Acme')
    expect(attachment.filename).toBe('résumé final.pdf')
    expect(readFile(m.files[0]).equals(data)).toBe(true)
    setAccount({ emailSignature: '' })
  })
  it('takes a picture in the signature along as a file, because mail apps show none that stands in the text', async () => {
    const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    setAccount({ emailSignature: `<p>Robin <img src="data:image/png;base64,${dot.toString('base64')}" alt="Acme" width="160"></p>` })
    const m = await sendMessage({ contactId: person().id, channel: 'email', subject: 'With a logo', body: 'Hi' }), all = (p: any): any[] => [p, ...(p.parts ?? []).flatMap(all)], parts = all(fake.mail.get(m.providerId!)!.payload)
    const body = (type: string) => Buffer.from(parts.find(p => p.mimeType === type)!.body.data!, 'base64url').toString(), picture = parts.find(p => p.mimeType === 'image/png')!, cid = picture.headers.find((h: any) => h.name.toLowerCase() === 'content-id').value.slice(1, -1)
    expect(body('text/html')).toContain(`<img src="cid:${cid}" alt="Acme" width="160">`); expect(body('text/html')).not.toContain('data:'); expect(body('text/plain').trim()).toBe('Hi\r\n\r\nRobin')
    setAccount({ emailSignature: '' })
  })
  it('keeps a conversation in one Gmail thread', async () => {
    const c = person()
    const first = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Proposal', body: 'One' })
    fake.write(c.email!, 'Looks good', { subject: 'Re: Proposal', threadId: first.threadId!, headers: `In-Reply-To: ${first.rfcMessageId}` })
    await check()
    const reply = mailOf(c.id)[1]
    const second = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Re: Proposal', body: 'Two', threadId: first.threadId! })
    expect(second.threadId).toBe(first.threadId)
    expect(fake.header(second.providerId!, 'In-Reply-To')).toBe(reply.rfcMessageId)
    expect(fake.header(second.providerId!, 'References')).toBe(`${first.rfcMessageId} ${reply.rfcMessageId}`)
    expect((await sendMessage({ contactId: c.id, channel: 'email', subject: 'proposal', body: 'Three' })).threadId).toBe(first.threadId)
    expect((await sendMessage({ contactId: c.id, channel: 'email', subject: 'Lunch', body: 'Four' })).threadId).not.toBe(first.threadId)
  })
  it('starts a new thread when the old one is gone from Gmail', async () => {
    const c = person()
    const first = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Gone', body: 'One' })
    fake.mail.delete(first.providerId!)
    expect(await sendMessage({ contactId: c.id, channel: 'email', subject: 'Gone', body: 'Two' })).toMatchObject({ status: 'sent' })
  })
  for (const rewriteMessageIds of [false, true]) it(`finds a timed-out email in Sent instead of sending it twice${rewriteMessageIds ? ', even when Google replaced its ID' : ''}`, async () => {
    fake.rewriteMessageIds = rewriteMessageIds
    const c = person(), before = fake.sent().length
    fake.trouble(/POST \/upload/, 'act then drop')
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Once', body: 'Only once' })
    fake.rewriteMessageIds = false
    expect(m.status).toBe('sent')
    expect(fake.sent().length).toBe(before + 1)
    expect(m.providerId).toBe(fake.sent().at(-1)!.id)
    await check()
    expect(mailOf(c.id)).toHaveLength(1)
  })
  it('does not repeat a send by itself when Google never answered, and checks Sent before trying again', async () => {
    const c = person(), before = fake.sent().length
    fake.trouble(/POST \/upload/, 'drop')
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Lost', body: 'x' })
    expect(m).toMatchObject({ status: 'failed', error: expect.stringMatching(/not in your Sent folder/) })
    expect(fake.sent().length).toBe(before)
    fake.calls.length = 0
    expect((await retryMessage(m.id)).status).toBe('sent')
    expect(fake.calls[0].query.get('q')).toMatch(/^rfc822msgid:/)
    expect(fake.sent().length).toBe(before + 1)
  })
  it('marks an email as sent when it turns up in Sent after all', async () => {
    const c = person()
    fake.trouble(/POST \/upload/, 'act then drop')
    fake.trouble(/GET \/gmail\/messages/, { status: 500 }, 50)
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Late proof', body: 'x' })
    expect(m).toMatchObject({ status: 'failed', error: expect.stringMatching(/first checks whether it already went out/) })
    fake.calm()
    await check()
    expect(mailOf(c.id)).toMatchObject([{ id: m.id, status: 'sent', error: null }])
  })
  it('waits out a rate limit and says plainly why a bad address failed', async () => {
    const c = person()
    fake.trouble(/POST \/upload/, googleError(429, 'rateLimitExceeded'), 2)
    expect((await sendMessage({ contactId: c.id, channel: 'email', subject: 'Slow', body: 'x' })).status).toBe('sent')
    fake.trouble(/POST \/upload/, googleError(400, 'invalidArgument', 'Invalid To header'))
    expect(await sendMessage({ contactId: c.id, channel: 'email', subject: 'Bad', body: 'x' })).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not accept one of the email addresses/) })
  })
  it('never sends to a sample contact for real', async () => {
    const c = createContact({ name: 'Sample', email: 'sample@example.com', sample: true } as any)
    const before = fake.sent().length
    expect(await sendMessage({ contactId: c.id, channel: 'email', subject: 'x', body: 'x' })).toMatchObject({ simulated: true })
    expect(fake.sent().length).toBe(before)
  })
})

describe('receiving', () => {
  it('stores new mail from people in the CRM, once, and ignores everyone else', async () => {
    const c = person()
    fake.write(`"Chen, Maya" <${c.email!.toUpperCase()}>`, 'Héllo 🎉\n\nOn Mon, Dec 1, 2026 at 9:00 AM Robin <robin@gmail.com> wrote:\n> old text', { subject: '=?UTF-8?B?UXVlc3Rpw7Nu?= =?UTF-8?Q?_two?=' })
    fake.write('stranger@else.test', 'Buy this')
    fake.write(c.email!, 'junk', { labels: ['SPAM'] }); fake.write(c.email!, 'bin', { labels: ['TRASH'] }); fake.write(c.email!, 'chat', { labels: ['CHAT'] })
    fake.write('robin@gmail.com', 'draft', { to: c.email!, labels: ['DRAFT'] })
    fake.write('robin@gmail.com', 'note to self', { to: 'Robin@acme.test', labels: ['SENT', 'INBOX', 'UNREAD'] })
    await check(); await check()
    expect(mailOf(c.id)).toMatchObject([{ direction: 'in', status: 'received', body: 'Héllo 🎉', subject: 'Questión two', provider: 'gmail', html: expect.stringContaining('old text') }])
    expect(findByAddress({ email: 'stranger@else.test' })).toBeNull()
    expect(findByAddress({ email: 'robin@acme.test' })).toBeNull()
    expect(getConversation(ensureConversation(c.id).id).unread).toBe(1)
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(1)
  })
  it('shows mail written in Gmail itself, and does not repeat what the CRM sent', async () => {
    const c = person()
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'From CRM', body: 'x' })
    fake.write('Robin <robin@acme.test>', 'From my phone', { to: `someone@else.test, ${c.email}`, labels: ['SENT'], subject: 'Typed in Gmail' })
    await check()
    expect(mailOf(c.id).map(x => [x.subject, x.direction, x.source, x.status])).toEqual([['From CRM', 'out', 'me', 'sent'], ['Typed in Gmail', 'out', 'sync', 'sent']])
    expect(mailOf(c.id)[1]).toMatchObject({ toAddress: c.email, cc: 'someone@else.test' })
    expect(m.status).toBe('sent')
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(0)
  })
  it('does not add a copy when mail is checked while the CRM is still sending', async () => {
    const c = person()
    fake.trouble(/GET \/gmail\/messages\/m/, { status: 503 }, 1)
    const [m] = await Promise.all([sendMessage({ contactId: c.id, channel: 'email', subject: 'Race', body: 'x' }), (async () => { for (let i = 0; i < 8; i++) await checkGoogle() })()])
    await check()
    expect(mailOf(c.id)).toMatchObject([{ id: m.id, status: 'sent' }])
  })
  it('keeps attachments and pictures, and leaves out huge files', async () => {
    const c = person(), png = Buffer.from('fake png').toString('base64')
    const mail = fake.deliver([`From: ${c.email}`, 'To: robin@gmail.com', 'Subject: Files', 'Content-Type: multipart/mixed; boundary="b"', '', '--b', 'Content-Type: text/html; charset=utf-8', '', '<p>See</p><img src="cid:pic1">',
      '--b', 'Content-Type: image/png', 'Content-ID: <pic1>', 'Content-Disposition: inline; filename="pic.png"', 'Content-Transfer-Encoding: base64', '', png,
      '--b', 'Content-Type: text/csv', 'Content-Disposition: attachment; filename="list.csv"', '', 'a,b', '--b', 'Content-Type: video/mp4', 'Content-Disposition: attachment; filename="big.mp4"', '', 'x', '--b--'].join('\n'))
    mail.payload.parts![3].body.size = 25 * 1048576
    await check()
    const [m] = mailOf(c.id)
    expect(m.html).toContain(`src="data:image/png;base64,${png}"`)
    expect(m.files.map(f => [f.name, readFile(f).toString()])).toEqual([['list.csv', 'a,b']])
    expect(m.body).toContain('big.mp4 (25 MB) is too big')
  })
  it('saves pictures that are too big for the text of the email as files', async () => {
    const c = person(), big = 'x'.repeat(600 * 1024)
    const part = (headers: string[], body: string) => ['--b', 'Content-Type: image/jpeg', ...headers, '', body]
    fake.deliver([`From: ${c.email}`, 'To: robin@gmail.com', 'Subject: Leak', 'Content-Type: multipart/related; boundary="b"', '', '--b', 'Content-Type: text/html', '', '<p>The leak</p><img src="cid:a"><img src="cid:b">',
      ...part(['Content-ID: <a>', 'Content-Disposition: inline; filename="IMG_1.jpg"'], big), ...part(['Content-ID: <b>'], big), ...part(['Content-ID: <c>'], 'not shown anywhere'), '--b--'].join('\n'))
    await check()
    const [m] = mailOf(c.id)
    expect(m.files.map(f => [f.name, f.size]).sort()).toEqual([['IMG_1.jpg', big.length], ['Picture.jpeg', big.length]])
    expect(m.html).not.toContain('data:')
  })
  it('is not held up by an email made to be slow to read', async () => {
    const c = person(), size = 100 * 1024, html = (body: string) => fake.deliver(`From: ${c.email}\nTo: robin@gmail.com\nSubject: Odd\nContent-Type: text/html\n\n${body}`)
    html('<'.repeat(size)); html('<style'.repeat(size / 5)); html('<p>Hi</p><STYLE type="text/css">p{}</STYLE ><p>there</p>')
    fake.write(c.email!, `Log\n${'From: a\n'.repeat(size / 5)}end`)
    fake.write('stranger@else.test', 'x', { headers: `Cc: =?${'a'.repeat(size)}` })
    fake.write('mailer-daemon@else.test', 'x', { headers: `X-Failed-Recipients: a@b.test\nReferences: ${'<'.repeat(size)}` })
    let longest = 0, last = performance.now()
    const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }, 5)
    await check()
    clearInterval(timer)
    expect(longest).toBeLessThan(500)
    expect(mailOf(c.id)).toHaveLength(4)
    expect(mailOf(c.id)[2].body).toBe('Hi\nthere')
  })
  it('drops what is quoted from Outlook', async () => {
    const c = person()
    fake.write(c.email!, 'Works for me\r\n\r\nFrom: Robin <robin@gmail.com>\r\nSent: Monday, December 1, 2026\r\nTo: Maya\r\n\r\nOld words')
    await check()
    expect(mailOf(c.id)[0].body).toBe('Works for me')
  })
  it('reads old text encodings', async () => {
    const c = person()
    fake.deliver(`From: ${c.email}\nTo: robin@gmail.com\nSubject: =?iso-8859-1?Q?Caf=E9?=\nContent-Type: text/plain; charset="iso-8859-1"\nContent-Transfer-Encoding: quoted-printable\n\nCaf=E9 at 3=80?`)
    await check()
    expect(mailOf(c.id)[0]).toMatchObject({ subject: 'Café' })
    expect(mailOf(c.id)[0].body).toMatch(/^Café at 3/)
  })
  it('adds new people only when asked, and never for newsletters', async () => {
    await set({ newContactsFromMail: true })
    fake.write('Nina New <nina@fresh.test>', 'Hi, can we talk?')
    fake.write('Deals <deals@shop.test>', 'Sale', { headers: 'List-Unsubscribe: <https://shop.test/u>' })
    fake.write('no-reply@bank.test', 'Statement')
    await check()
    expect(findByAddress({ email: 'nina@fresh.test' })).toMatchObject({ name: 'Nina New', source: 'Email' })
    expect(findByAddress({ email: 'deals@shop.test' })).toBeNull()
    expect(findByAddress({ email: 'no-reply@bank.test' })).toBeNull()
    await set({ newContactsFromMail: false })
  })
  it('files an out-of-office reply without setting off automations', async () => {
    const c = person()
    fake.write(c.email!, 'I am away', { headers: 'Auto-Submitted: auto-replied' })
    await check()
    expect(mailOf(c.id)).toHaveLength(1)
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(0)
  })
  it('shows a newsletter from someone in the CRM, but does not take it for an answer', async () => {
    const c = person(), received = () => events.filter(e => e.type === 'message.received').length
    fake.write(c.email!, 'Winter sale', { headers: 'List-Unsubscribe: <https://shop.test/u>\nPrecedence: bulk' })
    fake.write(c.email!, 'Spring sale', { headers: 'List-Unsubscribe: <https://shop.test/u>' })
    await check()
    expect(mailOf(c.id)).toHaveLength(2)
    expect(getConversation(ensureConversation(c.id).id).unread).toBe(2)
    expect(received()).toBe(0)
    // Gmail's tabs are a guess, so they do not make a personal email a newsletter.
    fake.write(c.email!, 'Here is my invoice', { labels: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES'] })
    await check()
    expect(received()).toBe(1)
  })
  it('goes by date when the change list has expired, without missing or repeating anything', async () => {
    const c = person()
    fake.write(c.email!, 'before')
    await check()
    for (let i = 0; i < 6; i++) fake.write(c.email!, `while asleep ${i}`, { at: Date.now() + i })
    fake.forgetHistory(); fake.write(c.email!, 'after', { at: Date.now() + 9 })
    await check()
    expect(mailOf(c.id).map(m => m.body)).toEqual(['before', ...[0, 1, 2, 3, 4, 5].map(i => `while asleep ${i}`), 'after'])
    fake.oldestHistory = 0
  })
  it('picks up where it stopped after an interruption', async () => {
    const c = person()
    for (let i = 0; i < 4; i++) fake.write(c.email!, `part ${i}`)
    const second = [...fake.mail.keys()].at(-3)!
    fake.trouble(new RegExp(`GET /gmail/messages/${second}$`), { status: 500 }, 5)
    expect(await check()).toBe('offline')
    expect(mailOf(c.id)).toHaveLength(1)
    expect(await check()).toBeNull()
    expect(mailOf(c.id).map(m => m.body)).toEqual(['part 0', 'part 1', 'part 2', 'part 3'])
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(4)
  })
  it('catches up on more than Google hands out in a minute, also when nearly all of it is from strangers', async () => {
    const c = person()
    for (let i = 0; i < 130; i++) fake.write(`stranger${i}@else.test`, 'Not for the CRM')
    fake.write(c.email!, 'After the holidays')
    fake.minuteMs = 400
    pointAtFakeGoogle(fake.url, { ...FAST, minuteMs: 400 })
    try { expect(await check()).toBeNull() } finally { fake.minuteMs = 0; pointAtFakeGoogle(fake.url, FAST) }
    expect(mailOf(c.id).map(m => m.body)).toEqual(['After the holidays'])
  })
  it('keeps read and unread the same in both places', async () => {
    const c = person(), a = fake.write(c.email!, 'one'), b = fake.write(c.email!, 'two'), seen = fake.write(c.email!, 'three', { labels: ['INBOX'] })
    await check()
    const id = ensureConversation(c.id).id
    expect(getConversation(id).unread).toBe(2)
    fake.relabel(a.id, [], ['UNREAD'])
    await check()
    expect(getConversation(id).unread).toBe(1)
    updateConversation(id, { unread: 0 })
    await check(); await check()
    expect(fake.mail.get(b.id)!.labelIds).not.toContain('UNREAD')
    expect(seen.labelIds).toEqual(['INBOX'])
    fake.write(c.email!, 'four')
    await check()
    expect(getConversation(id).unread).toBe(1)
  })
  it('leaves a newer text unread when an older email is read in Gmail', async () => {
    const c = createContact({ name: 'Both Ways', email: `person${++n}@client.test`, phone: '+14155550142' }), id = ensureConversation(c.id).id
    const unread = () => getConversation(id).unread, text = (extra = {}) => receiveMessage({ channel: 'sms', from: c.phone!, body: 'Call me', provider: 'twilio', providerId: crypto.randomUUID(), ...extra })
    const readInGmail = async (...mails: { id: string }[]) => { for (const m of mails) fake.relabel(m.id, [], ['UNREAD']); await check() }
    // Read here, then a text came in, then the email was opened in Gmail too.
    const a = fake.write(c.email!, 'one'); await check()
    updateConversation(id, { unread: 0 }); text()
    await readInGmail(a)
    expect(unread()).toBe(1)
    // The same with a newer email after the text, both opened at once.
    updateConversation(id, { unread: 0 }); await check()
    const b = fake.write(c.email!, 'two'); await check()
    updateConversation(id, { unread: 0 }); text()
    const d = fake.write(c.email!, 'three'); await check()
    expect(unread()).toBe(2)
    await readInGmail(b, d)
    expect(unread()).toBe(1)
    // Still unread here: each one comes off, in any order, and old texts that are filed later do not count.
    updateConversation(id, { unread: 0 }); await check()
    const e = fake.write(c.email!, 'four'), f = fake.write(c.email!, 'five'); await check()
    text({ history: true, createdAt: Date.now() - DAY })
    await readInGmail(f)
    expect(unread()).toBe(1)
    await readInGmail(e)
    expect(unread()).toBe(0)
  })
})

describe('older mail', () => {
  const importAll = async () => { while (historyPending()) await bringInHistory(() => false) }
  it('brings in 90 days for people already here, quietly, and for people added later', async () => {
    await importAll()
    const emails = ['old1@client.test', 'old2@client.test']
    for (const e of emails) {
      fake.write(e, 'long ago', { at: Date.now() - 120 * DAY }); fake.write(e, 'last month', { at: Date.now() - 30 * DAY })
      fake.write('robin@gmail.com', 'my answer', { to: e, labels: ['SENT'], at: Date.now() - 29 * DAY })
    }
    await check()
    const c = createContact({ name: 'Old One', email: emails[0] })
    await eventsSettled(); events.length = 0
    expect((await status()).importing).toBe(true)
    await importAll(); await importAll()
    expect(mailOf(c.id).map(m => [m.body, m.direction])).toEqual([['last month', 'in'], ['my answer', 'out']])
    expect(getConversation(ensureConversation(c.id).id).unread).toBe(0)
    expect(findByAddress({ email: emails[1] })).toBeNull()
    await eventsSettled()
    expect(events).toHaveLength(0)
    expect((await status()).importing).toBe(false)
  })
  it('brings in mail from while the switch was off without setting off automations', async () => {
    await importAll()
    const c = person()
    await importAll()
    await set({ syncMail: false })
    fake.write(c.email!, 'while off', { at: Date.now() - 2 * 3_600_000 })
    await check()
    expect(mailOf(c.id)).toHaveLength(0)
    await set({ syncMail: true })
    await check(); await importAll()
    fake.write(c.email!, 'after')
    await check()
    expect(mailOf(c.id).map(m => m.body)).toEqual(['while off', 'after'])
    expect(events.filter(e => e.type === 'message.received')).toHaveLength(1)
  })
  it('leaves mail that came after they were added to the normal check', async () => {
    const c = person()
    await new Promise(r => setTimeout(r, 5))
    fake.write(c.email!, 'brand new')
    await importAll()
    expect(mailOf(c.id)).toHaveLength(0)
    await check()
    expect(getConversation(ensureConversation(c.id).id).unread).toBe(1)
  })
  it('does not skip anyone when many are added in the same moment', async () => {
    const now = Date.now(), made = Array.from({ length: 40 }, () => createContact({ name: 'Bulk', email: `bulk${++n}@client.test`, createdAt: now } as any))
    for (const c of made) fake.write(c.email!, 'old', { at: now - DAY })
    await importAll()
    expect(made.filter(c => mailOf(c.id).length === 1)).toHaveLength(40)
  })
})

describe('bounces', () => {
  const bounce = (to: string, original: string, threadId: string, report: string, subject = 'Delivery Status Notification (Failure)') => fake.deliver([
    'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>', 'To: robin@gmail.com', `Subject: ${subject}`, `X-Failed-Recipients: ${to}`, `In-Reply-To: ${original}`, 'Content-Type: multipart/report; boundary="r"; report-type=delivery-status', '',
    '--r', 'Content-Type: text/plain; charset=utf-8', '', 'Address not found', '--r', 'Content-Type: message/delivery-status', '', report, '--r--'].join('\n'), { threadId })
  it('marks the original as failed, says why, and really sends again on retry', async () => {
    const c = person()
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Bounce me', body: 'x' })
    bounce(c.email!, m.rfcMessageId!, m.threadId!, 'Action: failed\nStatus: 5.1.1')
    await check()
    expect(mailOf(c.id)).toMatchObject([{ id: m.id, status: 'failed', error: 'This email bounced. That email address does not exist.' }])
    expect(findByAddress({ email: 'mailer-daemon@googlemail.com' })).toBeNull()
    expect(events.map(e => e.type)).toContain('message.failed')
    expect(db.select().from(notifications).all().at(-1)!.title).toBe(`Your email to ${c.name} bounced`)
    const before = fake.sent().length
    expect((await retryMessage(m.id)).status).toBe('sent')
    expect(fake.sent().length).toBe(before + 1)
    await check()
    expect(mailOf(c.id)).toHaveLength(1)
  })
  it('does not call a delay or a bounced copy a failure', async () => {
    const c = person()
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Slow server', body: 'x', cc: 'copy@x.test' })
    bounce(c.email!, m.rfcMessageId!, m.threadId!, 'Action: delayed\nStatus: 4.4.1', 'Delivery Status Notification (Delay)')
    bounce('copy@x.test', m.rfcMessageId!, m.threadId!, 'Action: failed\nStatus: 5.1.1')
    await check()
    expect(mailOf(c.id)[0].status).toBe('sent')
    expect(db.select().from(notifications).all().at(-1)!.title).toBe('Your email to copy@x.test bounced')
  })
})

describe('people who write from a mail server address', () => {
  it('keeps their email and does not take it for a failed delivery', async () => {
    const c = createContact({ name: 'Small Biz', email: 'postmaster@smallbiz.test' })
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Your delivery', body: 'It is on its way' })
    fake.write(c.email!, 'Great, thank you!', { subject: 'Re: Your delivery', threadId: m.threadId!, headers: `In-Reply-To: ${m.rfcMessageId}` })
    fake.write(c.email!, 'When does it come?', { subject: 'Delivery date for our order?' })
    await check()
    expect(mailOf(c.id).map(x => [x.direction, x.status])).toEqual([['out', 'sent'], ['in', 'received'], ['in', 'received']])
  })
  it('never adds one as a new contact', async () => {
    await set({ newContactsFromMail: true })
    fake.write('postmaster@else.test', 'Your message was not taken', { subject: 'Undeliverable: Hello' })
    await check()
    expect(findByAddress({ email: 'postmaster@else.test' })).toBeNull()
    await set({ newContactsFromMail: false })
  })
})

describe('when Google is out of reach', () => {
  it('holds email while signed out and sends it once after signing in again', async () => {
    fake.revoked = true; fake.expireTokens()
    const c = person(), before = fake.sent().length
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Hold on', body: 'x' })
    expect(m).toMatchObject({ status: 'failed', provider: 'gmail', simulated: false, error: expect.stringMatching(/goes out by itself once you do/) })
    expect(await status()).toMatchObject({ connected: true, fix: 'sign_in', problem: expect.stringMatching(/Google needs you to sign in again/) })
    expect((await req('POST', '/api/google/sync')).status).toBe(502)
    fake.refreshes = 0
    await check(); await check()
    expect(fake.refreshes).toBe(0)
    expect(db.select().from(notifications).all().filter(x => /sign in again/.test(x.title))).toHaveLength(1)
    expect(await signIn()).toBe('connected')
    await check()
    expect(fake.sent().length).toBe(before + 1)
    expect(mailOf(c.id)).toMatchObject([{ status: 'sent' }])
    expect((await status()).problem).toBeNull()
  })
  it('holds email while offline, warns only if it lasts, and catches up', async () => {
    const c = person()
    fake.write(c.email!, 'sent while you were offline')
    pointAtFakeGoogle(gone.url)
    const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Offline', body: 'x' })
    const old = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Too old', body: 'x' })
    db.update(messages).set({ createdAt: Date.now() - 5 * DAY }).where(eq(messages.id, old.id)).run()
    expect(m.error).toMatch(/once you are back online/)
    expect(await check()).toBe('offline')
    expect((await status()).problem).toBeNull()
    await check()
    expect((await status()).problem).toMatch(/Could not reach Google/)
    pointAtFakeGoogle(fake.url, FAST)
    expect(await check()).toBeNull()
    const after = Object.fromEntries(mailOf(c.id).map(x => [x.subject, [x.status, x.error]]))
    expect(after).toMatchObject({ Offline: ['sent', null], Hello: ['received', null], 'Too old': ['failed', expect.stringMatching(/waited too long/)] })
  })
})

describe('calendar', () => {
  const eventOf = (id: string) => fake.events.get(getAppointment(id).googleEventId!)!
  const calendarId = () => listCalendars()[0].id
  const book = async (extra: object = {}) => { const a = bookAppointment({ calendarId: calendarId(), contactId: person().id, startAt: Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * DAY + n * 3_600_000, ...extra }); await eventsSettled(); await calendarIdle(); return getAppointment(a.id) }

  it('creates, moves and cancels the Google event without emailing anyone', async () => {
    const a = await book()
    expect(a).toMatchObject({ googleEventId: expect.stringMatching(/^crm/), location: 'https://meet.google.com/abc-defg-hij', syncError: null })
    expect(eventOf(a.id)).toMatchObject({ summary: a.title, start: { dateTime: new Date(a.startAt).toISOString(), timeZone: 'America/Los_Angeles' } })
    expect(eventOf(a.id).attendees).toBeUndefined()
    updateAppointment(a.id, { startAt: a.startAt + 3_600_000, title: 'Moved' })
    await eventsSettled(); await calendarIdle()
    expect(eventOf(a.id)).toMatchObject({ summary: 'Moved', start: { dateTime: new Date(a.startAt + 3_600_000).toISOString() }, end: { dateTime: new Date(a.endAt + 3_600_000).toISOString() } })
    updateAppointment(a.id, { status: 'cancelled' })
    await eventsSettled(); await calendarIdle()
    expect(eventOf(a.id).status).toBe('cancelled')
    updateAppointment(a.id, { status: 'confirmed' })
    await eventsSettled(); await calendarIdle()
    expect(eventOf(a.id).status).toBe('confirmed')
    const b = await book()
    deleteAppointment(b.id)
    await eventsSettled(); await calendarIdle()
    expect(fake.events.get(b.googleEventId!)!.status).toBe('cancelled')
    expect(fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET').every(c => c.query.get('sendUpdates') === 'none')).toBe(true)
  })
  it('takes the appointments of a deleted contact out of Google, and starts nothing', async () => {
    const a = await book()
    events.length = 0
    deleteContacts([a.contactId!])
    await eventsSettled(); await calendarIdle()
    expect(fake.events.get(a.googleEventId!)!.status).toBe('cancelled')
    expect(events.every(e => e.depth === 99)).toBe(true)
    patchState({ calendarToken: null }); await check()
    expect(listGoogleEvents(a.startAt, a.endAt)).toEqual([])
  })
  it('does not go back and forth over the same change', async () => {
    const a = await book({ location: 'Cafe', notes: 'Bring <samples> & price list\nThanks' })
    await check()
    fake.calls.length = 0; events.length = 0
    await check(); await check()
    expect(fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET')).toHaveLength(0)
    expect(events).toHaveLength(0)
    expect(getAppointment(a.id)).toMatchObject({ startAt: a.startAt, location: 'Cafe', notes: 'Bring <samples> & price list\nThanks' })
  })
  it('follows changes made in Google', async () => {
    const a = await book()
    await check(); fake.calls.length = 0; events.length = 0
    fake.putEvent({ id: a.googleEventId!, summary: 'New name', start: { dateTime: new Date(a.startAt + DAY).toISOString() }, end: { dateTime: new Date(a.endAt + DAY).toISOString() } })
    await check()
    expect(getAppointment(a.id)).toMatchObject({ title: 'New name', startAt: a.startAt + DAY, endAt: a.endAt + DAY })
    expect(events).toMatchObject([{ type: 'appointment.updated', actor: 'sync', data: { moved: true } }])
    fake.putEvent({ id: a.googleEventId!, status: 'cancelled' })
    await check()
    expect(getAppointment(a.id).status).toBe('cancelled')
    expect(fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET')).toHaveLength(0)
  })
  it('keeps an edit made here when Google still has the older copy', async () => {
    const a = await book()
    await check()
    fake.putEvent({ id: a.googleEventId!, summary: 'Changed in Google' })
    fake.trouble(/PATCH \/calendar/, googleError(503, 'backendError'), 5)
    updateAppointment(a.id, { title: 'Changed here' })
    await eventsSettled(); await calendarIdle()
    expect(state().outbox).toHaveLength(1)
    await check()
    expect(getAppointment(a.id).title).toBe('Changed here')
    expect(eventOf(a.id).summary).toBe('Changed here')
    expect(state().outbox).toHaveLength(0)
  })
  it('keeps an edit made here in the moment Google is being read', async () => {
    const a = await book()
    await check()
    fake.putEvent({ id: a.googleEventId!, summary: 'Changed in Google' })
    fake.onCall = key => { if (key === 'GET /calendar') { fake.onCall = null; updateAppointment(a.id, { title: 'Changed here' }) } }
    await check(); await check()
    expect(getAppointment(a.id).title).toBe('Changed here')
    expect(eventOf(a.id).summary).toBe('Changed here')
  })
  it('waits with a change that can still be undone, and does not take back the older copy meanwhile', async () => {
    const a = await book(), writes = () => fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET').length
    await check(); fake.calls.length = 0
    undoWindow.ms = 60_000
    try {
      for (const [patch, back] of [[{ startAt: a.startAt + DAY }, { startAt: a.startAt }], [{ status: 'cancelled' }, { status: 'confirmed' }]] as const) {
        updateAppointment(a.id, patch)
        // Google tells us about this event again while the change is held.
        fake.putEvent({ id: a.googleEventId!, colorId: '5' } as any)
        await check()
        expect(getAppointment(a.id)).toMatchObject(patch)
        expect(writes()).toBe(0)
        updateAppointment(a.id, back)
        await check(); await check()
        expect(eventOf(a.id)).toMatchObject({ status: 'confirmed', start: { dateTime: new Date(a.startAt).toISOString() } })
        fake.calls.length = 0
      }
      undoWindow.ms = 20
      updateAppointment(a.id, { startAt: a.startAt + DAY })
      await new Promise(r => setTimeout(r, 60)); await check()
      expect(eventOf(a.id).start.dateTime).toBe(new Date(a.startAt + DAY).toISOString())
      updateAppointment(a.id, { status: 'cancelled' })
      deleteAppointment(a.id); await check()
      expect(fake.events.get(a.googleEventId!)!.status).toBe('cancelled')
    } finally { undoWindow.ms = 0 }
  })
  it('creates one event even when Google does not answer the first time', async () => {
    const before = fake.events.size
    fake.trouble(/POST \/calendar/, 'act then drop')
    const a = await book()
    expect(fake.events.size).toBe(before + 1)
    expect(a.googleEventId).toBe(`crm${a.id.replaceAll('-', '')}`)
  })
  it('shows a refusal on the appointment', async () => {
    fake.trouble(/POST \/calendar/, googleError(400, 'invalid', 'Nope'))
    const a = await book()
    refused = a.id
    expect(a.syncError).toMatch(/did not accept this: Nope/)
    expect(state().outbox).toHaveLength(0)
  })
  it('invites the person only when that is switched on', async () => {
    await req('PATCH', '/api/google/settings', { inviteGuests: true })
    const a = await book()
    expect(eventOf(a.id).attendees).toMatchObject([{ email: expect.stringContaining('@client.test') }])
    expect(fake.calls.find(c => c.method === 'POST' && c.path === '/calendar')!.query.get('sendUpdates')).toBe('all')
    const quiet = createContact({ name: 'Quiet', email: 'quiet@client.test', dnd: { email: true } })
    expect(eventOf((await book({ contactId: quiet.id })).id).attendees).toBeUndefined()
    await req('PATCH', '/api/google/settings', { inviteGuests: false })
  })
  it('keeps notes on your own event, and away from anyone who is invited', async () => {
    const change = async (id: string, patch: object) => { updateAppointment(id, patch); await eventsSettled(); await calendarIdle() }
    const writes = () => fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET')
    const a = await book({ notes: 'Difficult client' }), guest = { attendees: [{ email: 'robin@gmail.com', self: true }, { email: 'maya@client.test' }] }
    await check()
    expect(eventOf(a.id).description).toBe('Difficult client')
    // Invited in Google: the notes come out quietly and stay here.
    await req('PATCH', '/api/google/settings', { inviteGuests: true })
    fake.putEvent({ id: a.googleEventId!, ...guest }); fake.calls.length = 0
    await check()
    expect(eventOf(a.id).description).toBe('')
    expect(writes().map(c => [c.method, c.query.get('sendUpdates')])).toEqual([['PATCH', 'none']])
    await change(a.id, { notes: 'Owes $300' }); await check()
    expect(eventOf(a.id).description).toBe('')
    // What is written for the guest in Google is not ours: it does not come in, and it is not wiped.
    fake.putEvent({ id: a.googleEventId!, description: 'Agenda' })
    await check(); await change(a.id, { startAt: a.startAt + 3_600_000 }); await check()
    expect(eventOf(a.id).description).toBe('Agenda')
    expect(getAppointment(a.id).notes).toBe('Owes $300')
    // Invited from here, and the guest leaves again: the empty description does not wipe the notes, they go back in.
    const b = await book({ notes: 'Do not go below $900' })
    expect(eventOf(b.id)).toMatchObject({ description: '', attendees: [{ email: expect.stringContaining('@client.test') }] })
    fake.putEvent({ id: b.googleEventId!, attendees: undefined })
    await check()
    expect(getAppointment(b.id).notes).toBe('Do not go below $900')
    expect(eventOf(b.id).description).toBe('Do not go below $900')
    // On your own event, whatever Google says still counts, also when it goes back to what it was.
    for (const description of ['Changed there', 'Do not go below $900', '']) {
      fake.putEvent({ id: b.googleEventId!, description })
      await check()
      expect(getAppointment(b.id).notes ?? '').toBe(description)
    }
    await req('PATCH', '/api/google/settings', { inviteGuests: false })
  })
  it('takes the notes out when they changed here before the new guest was seen, and when they were typed in Google', async () => {
    const guest = { attendees: [{ email: 'maya@client.test' }] }
    const a = await book({ notes: 'Difficult client' }), b = await book()
    await check()
    fake.putEvent({ id: a.googleEventId!, ...guest })
    updateAppointment(a.id, { notes: 'Owes $300' })
    await check()
    expect(eventOf(a.id).description).toBe('')
    fake.putEvent({ id: b.googleEventId!, description: 'Typed in Google' })
    await check()
    expect(getAppointment(b.id).notes).toBe('Typed in Google')
    fake.putEvent({ id: b.googleEventId!, ...guest })
    await check()
    expect(eventOf(b.id).description).toBe('')
    expect(getAppointment(b.id).notes).toBe('Typed in Google')
  })
  it('never loses notes or what was written for the guest when guests come and go', async () => {
    const guest = { attendees: [{ email: 'maya@client.test' }] }, left = { attendees: undefined }
    const put = async (id: string, change: object) => { fake.putEvent({ id: getAppointment(id).googleEventId!, ...change }); await check() }
    // Notes added while the guest is there come back into the event when they leave.
    const a = await book({ notes: '' })
    await put(a.id, guest)
    updateAppointment(a.id, { notes: 'Door code 4711' }); await check()
    expect(eventOf(a.id).description).toBe('')
    await put(a.id, left)
    expect([getAppointment(a.id).notes, eventOf(a.id).description]).toEqual(['Door code 4711', 'Door code 4711'])
    // An agenda written for the guest joins the notes once, instead of replacing them.
    await put(a.id, guest); await put(a.id, { description: 'Agenda' })
    await put(a.id, left); await put(a.id, { colorId: '5' })
    expect([getAppointment(a.id).notes, eventOf(a.id).description]).toEqual(['Door code 4711\n\nAgenda', 'Door code 4711\n\nAgenda'])
    // Invited and typed under the notes in one go: only our part comes out.
    const b = await book({ notes: 'Owes $300\nDoor 4711' })
    await put(b.id, { ...guest, description: 'Owes $300<br>Door 4711<br>Parking is out back' })
    expect([getAppointment(b.id).notes, eventOf(b.id).description]).toEqual(['Owes $300\nDoor 4711', 'Parking is out back'])
    // An event without the mark is from before there was one, so it can only hold notes.
    const c = await book({ notes: 'Old' })
    delete eventOf(c.id).extendedProperties
    fake.putEvent({ id: c.googleEventId!, ...guest }); updateAppointment(c.id, { notes: 'New' }); await check()
    expect(eventOf(c.id).description).toBe('')
  })
  it('has Google email nobody who asked not to get emails after being invited', async () => {
    await req('PATCH', '/api/google/settings', { inviteGuests: true })
    const told = () => fake.calls.filter(c => c.path.startsWith('/calendar') && c.method !== 'GET').map(c => `${c.method} ${c.query.get('sendUpdates')}`)
    const idle = async () => { await eventsSettled(); await calendarIdle() }
    const guests = [person(), person(), person()], [a, b, c] = [await book({ contactId: guests[0].id }), await book({ contactId: guests[1].id }), await book({ contactId: guests[2].id })]
    for (const g of guests) setDnd(g.id, { all: true })
    fake.calls.length = 0
    updateAppointment(a.id, { startAt: a.startAt + 3_600_000 }); await idle()
    updateAppointment(a.id, { status: 'cancelled' }); await idle()
    deleteAppointment(b.id); await idle()
    deleteContacts([guests[2].id]); await idle()
    expect(told()).toEqual(['PATCH none', 'DELETE none', 'DELETE none', 'DELETE none'])
    expect(fake.events.get(c.googleEventId!)!.status).toBe('cancelled')
    fake.calls.length = 0
    const d = await book()
    // Your notes are not theirs to hear about. A new title is.
    updateAppointment(d.id, { notes: 'Owes $300' }); await idle()
    updateAppointment(d.id, { title: 'Site visit' }); await idle()
    deleteAppointment(d.id); await idle()
    expect(told()).toEqual(['POST all', 'PATCH none', 'PATCH all', 'DELETE all'])
    await req('PATCH', '/api/google/settings', { inviteGuests: false })
  })
  it('blocks booking with busy Google events, all-day and repeating ones included', async () => {
    const open = [{ start: '00:00', end: '24:00' }]
    const cal = createCalendar({ name: 'Any time', durationMin: 60, intervalMin: 60, availability: { sun: open, mon: open, tue: open, wed: open, thu: open, fri: open, sat: open } })
    // Midnight in Los Angeles, two weeks out and free of anything booked above.
    const day = new Date(Date.now() + 40 * DAY).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }), next = new Date(Date.parse(day) + DAY).toISOString().slice(0, 10)
    const from = freeSlots(cal.id, Date.parse(day), Date.parse(day) + 3 * DAY).find(s => new Date(s).toLocaleString('sv', { timeZone: 'America/Los_Angeles' }) === `${day} 00:00:00`)!
    const free = () => freeSlots(cal.id, from, from + DAY - 1).length
    const all = free(), when = (h: number, len = 1) => ({ start: { dateTime: new Date(from + h * 3_600_000).toISOString() }, end: { dateTime: new Date(from + (h + len) * 3_600_000).toISOString() } })
    fake.putEvent({ id: 'dentist', summary: 'Dentist', ...when(10) }); fake.putEvent({ id: 'standup_1', recurringEventId: 'standup', summary: 'Standup', ...when(12) }); fake.putEvent({ id: 'standup_2', recurringEventId: 'standup', summary: 'Standup', ...when(14) })
    fake.putEvent({ id: 'freebie', summary: 'Maybe', transparency: 'transparent', ...when(16) }); fake.putEvent({ id: 'nope', summary: 'Declined', attendees: [{ email: 'robin@gmail.com', self: true, responseStatus: 'declined' }], ...when(18) })
    await check()
    expect(free()).toBe(all - 3)
    expect(listGoogleEvents(from, from + DAY).map(e => e.title).sort()).toEqual(['Declined', 'Dentist', 'Maybe', 'Standup', 'Standup'])
    fake.putEvent({ id: 'dentist', status: 'cancelled' }); fake.putEvent({ id: 'standup', status: 'cancelled' })
    await check()
    expect(free()).toBe(all)
    fake.putEvent({ id: 'vacation', summary: 'Away', start: { date: day }, end: { date: next } })
    await check()
    expect(free()).toBe(0)
    expect(listGoogleEvents(from, from + 1)).toMatchObject([{ title: 'Away', allDay: true, startAt: from }])
  })
  it('reads everything again when the bookmark expired, and notices what was deleted meanwhile', async () => {
    const a = await book(), b = await book()
    fake.putEvent({ id: 'stale', summary: 'Stale', start: { dateTime: new Date(Date.now() + DAY).toISOString() }, end: { dateTime: new Date(Date.now() + DAY + 1e6).toISOString() } })
    await check()
    fake.putEvent({ id: 'stale', status: 'cancelled' }); fake.putEvent({ id: a.googleEventId!, status: 'cancelled' })
    fake.forgetSync()
    await check()
    expect(db.select().from(googleEvents).where(eq(googleEvents.id, 'stale')).get()).toBeUndefined()
    expect(getAppointment(a.id).status).toBe('cancelled')
    expect(getAppointment(b.id).status).toBe('confirmed')
  })
  it('leaves sample people out of Google', async () => {
    const c = createContact({ name: 'Sample Two', email: 'sample2@example.com', sample: true } as any), before = fake.events.size
    await book({ contactId: c.id })
    expect(fake.events.size).toBe(before)
  })
  it('keeps mail working when only the calendar is broken', async () => {
    const c = person()
    fake.write(c.email!, 'still here')
    fake.trouble(/GET \/calendar/, googleError(403, 'accessNotConfigured'), 9)
    expect(await check()).toBe('calendar_off')
    expect(mailOf(c.id)).toHaveLength(1)
    expect(await status()).toMatchObject({ fix: { url: expect.stringContaining('calendar-json.googleapis.com') } })
    fake.calm()
    expect(await check()).toBeNull()
    expect((await status()).problem).toBeNull()
  })
})

describe('disconnecting', () => {
  it('takes back the access and can delete what came from Gmail, but not what you sent from here', async () => {
    const c = person(), a = bookAppointment({ calendarId: listCalendars()[0].id, contactId: c.id, startAt: Date.now() + 9 * DAY })
    await sendMessage({ contactId: c.id, channel: 'email', subject: 'Mine', body: 'I wrote this here' })
    fake.deliver([`From: ${c.email}`, 'To: robin@gmail.com', 'Subject: Theirs', 'Content-Type: multipart/mixed; boundary="b"', '', '--b', 'Content-Type: text/plain', '', 'They wrote this', '--b', 'Content-Type: text/csv', 'Content-Disposition: attachment; filename="x.csv"', '', 'a', '--b--'].join('\n'))
    await check()
    const theirs = mailOf(c.id)[1], eventId = getAppointment(a.id).googleEventId!
    expect((await (await req('GET', '/api/mailboxes/main/mail')).json()).count).toBeGreaterThan(10)
    const after = await disconnect(true)
    expect(after).toMatchObject({ connected: false, email: null, app: { ready: true }, syncCalendar: false })
    expect(fake.revoked).toBe(true)
    expect(getSetting('google_tokens')).toBeNull()
    expect(mailOf(c.id).map(m => m.subject)).toEqual(['Mine'])
    expect(db.select().from(files).where(eq(files.id, theirs.files[0].id)).get()).toBeUndefined()
    expect(getConversation(ensureConversation(c.id).id)).toMatchObject({ lastDirection: 'out', lastInboundAt: null, unread: 0 })
    expect(db.select().from(googleEvents).all()).toHaveLength(0)
    expect(getAppointment(a.id)).toMatchObject({ status: 'confirmed', googleEventId: null })

    // Coming back finds the same Google event again instead of making a second one, and what changed here wins.
    updateAppointment(a.id, { title: 'Renamed while away' })
    const known = new Set(fake.events.keys())
    expect(await signIn()).toBe('connected')
    await check()
    expect(getAppointment(a.id).googleEventId).toBe(eventId)
    expect(fake.events.get(eventId)).toMatchObject({ summary: 'Renamed while away', status: 'confirmed' })
    // The one Google refused earlier gets another chance. Nothing else is new.
    expect([...fake.events.keys()].filter(id => !known.has(id))).toEqual([`crm${refused.replaceAll('-', '')}`])
  })
  it('switching the calendar off clears it, and on again brings it back', async () => {
    fake.putEvent({ id: 'gym', summary: 'Gym', start: { dateTime: new Date(Date.now() + DAY).toISOString() }, end: { dateTime: new Date(Date.now() + DAY + 1e6).toISOString() } })
    await check()
    expect(db.select().from(googleEvents).all().length).toBeGreaterThan(0)
    await set({ syncCalendar: false })
    await calendarIdle(); await check()
    expect(db.select().from(googleEvents).all()).toHaveLength(0)
    await set({ syncCalendar: true })
    await check()
    expect(db.select().from(googleEvents).all().length).toBeGreaterThan(0)
    expect(db.select().from(appointments).all().filter(a => a.status === 'confirmed' && a.googleEventId).length).toBeGreaterThan(0)
  })
  it('never turns a real email into practice, or a practice one into a real one', async () => {
    setSetting('practice_mode', true)
    const c = person(), later = { contactId: c.id, channel: 'email' as const, body: 'x', scheduledAt: Date.now() + 5 }, before = fake.sent().length
    const real = await sendMessage({ ...later, subject: 'Real' })
    await disconnect()
    const practice = await sendMessage({ ...later, subject: 'Only a test' })
    await new Promise(r => setTimeout(r, 10)); await deliverDue()
    const now = (id: string) => mailOf(c.id).find(m => m.id === id)
    expect(now(real.id)).toMatchObject({ status: 'failed', simulated: false, error: expect.stringMatching(/Connect Google/) })
    expect(now(practice.id)).toMatchObject({ status: 'sent', simulated: true })
    expect(db.select().from(notifications).all().at(-1)!.title).toBe(`Your email to ${c.name} was not sent`)
    const waiting = await sendMessage({ ...later, subject: 'Another test' })
    expect(await signIn()).toBe('connected')
    await check(); await deliverDue()
    expect(now(waiting.id)).toMatchObject({ status: 'sent', simulated: true, provider: 'practice' })
    expect(fake.sent().length).toBe(before)
    expect(await retryMessage(real.id)).toMatchObject({ status: 'sent', simulated: false })
    expect(fake.sent().length).toBe(before + 1)
  })
  it('does not send what was waiting from another Google account, until you say so', async () => {
    const c = person(), before = fake.sent().length
    fake.revoked = true; fake.expireTokens()
    const held = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Held', body: 'x' }), planned = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Planned', body: 'x', scheduledAt: Date.now() + 5 })
    expect(held.error).toMatch(/goes out by itself/)
    await disconnect()
    fake.email = 'other@gmail.com'
    expect(await signIn()).toBe('connected')
    await check(); await deliverDue(); await check()
    expect(fake.sent().length).toBe(before)
    for (const m of mailOf(c.id)) expect(m).toMatchObject({ status: 'failed', error: expect.stringMatching(/go out from robin@gmail.com.*Retry to send it from other@gmail.com/) })
    expect(await retryMessage(held.id)).toMatchObject({ status: 'sent', fromAddress: 'other@gmail.com' })
    expect(await retryMessage(planned.id)).toMatchObject({ status: 'sent', fromAddress: 'other@gmail.com' })
    fake.email = 'robin@gmail.com'
  })
  it('falls back to asking for a connection', async () => {
    await disconnect()
    setSetting('practice_mode', false)
    const c = person()
    await expect(sendMessage({ contactId: c.id, channel: 'email', subject: 'x', body: 'x' })).rejects.toThrow(/Connect Google/)
    expect(await checkGoogle()).toBeNull()
    patchState({})
  })
})
