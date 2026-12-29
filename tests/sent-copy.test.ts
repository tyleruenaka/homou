import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, emailEvents, emailSends } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled } from '../server/lib/bus.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { checkCloud, connectCloud, startCloud } from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { checkGoogle, startGoogle } from '../server/providers/google-sync.ts'
import { createContact } from '../server/services/contacts.ts'
import { listMessages } from '../server/services/conversations.ts'
import { saveFile } from '../server/services/files.ts'
import { sendMessage } from '../server/services/messages.ts'
import { FakeCloudflare } from './cloud-fake.ts'
import { FakeGoogle, type FakeAccount, type FakeMail } from './google-fake.ts'

const google = await new FakeGoogle().start(), cloudflare = await new FakeCloudflare().start()
const GMAIL = 'Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)'
const READER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15'
const TRACKED = { workflowId: 'w1', stepId: 's1', tracksOpens: true, tracksClicks: true }
const HTML = '<p>Hello, see <a href="https://example.com/a?x=1&amp;y=2">this</a></p>'
let n = 0

const text = (mail: FakeMail, type: string) => {
  const all = (p: FakeMail['payload']): FakeMail['payload'][] => [p, ...(p.parts ?? []).flatMap(all)]
  return Buffer.from(all(mail.payload).find(p => p.mimeType === type)!.body.data!, 'base64url').toString()
}
function person() {
  const inbox = google.add(`person${++n}@client${n}.test`)
  return { inbox, contact: createContact({ name: `Person ${n}`, email: inbox.email }) }
}
const write = (contactId: string, more: Partial<Parameters<typeof sendMessage>[0]> = {}) => sendMessage({ contactId, channel: 'email', subject: `Subject ${n}`, body: 'Hello', html: HTML, origin: TRACKED, ...more })
const inSent = (to: string) => google.sent().filter(m => !m.labelIds.includes('TRASH') && google.header(m.id, 'To') === to)
const only = (account: FakeAccount) => [...account.mail.values()].at(-1)!
async function openInGmail(mail: FakeMail) {
  for (const [, url] of text(mail, 'text/html').matchAll(/<img\b[^>]*\ssrc="(https?:[^"]+)"/g)) await cloudflare.visit(url, { ua: GMAIL, net: 'Google LLC' })
}
async function clickFirstLink(mail: FakeMail) {
  const url = /<a href="([^"]+)"/.exec(text(mail, 'text/html'))![1].replaceAll('&amp;', '&')
  if (!url.startsWith('https://example.com/')) await cloudflare.visit(url, { ua: READER, net: 'Comcast' })
  return url
}
async function counted(messageId: string) {
  await cloudflare.settled()
  db.update(emailSends).set({ sentAt: Date.now() - 600_000 }).where(eq(emailSends.messageId, messageId)).run()
  const [account] = cloudflare.accounts.values()
  account.databases.values().next().value!.d1.sqlite.prepare('update events set at = at - 60000').run()
  await checkCloud(); await eventsSettled()
  return db.select().from(emailEvents).where(eq(emailEvents.messageId, messageId)).all().filter(e => !e.machine).map(e => e.type).sort()
}

beforeAll(async () => {
  seed()
  useFakeCloudflare(cloudflare.url)
  Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 })
  pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 })
  startCloud(); startGoogle(); stopAll()
  await connectCloud(cloudflare.addToken([cloudflare.addAccount()]))
  await google.connect(app)
})
afterAll(() => { google.stop(); cloudflare.stop() })
beforeEach(() => { google.calm(); vi.restoreAllMocks() })

it('counts an open of the person who got it, and none of the owner looking in Sent', async () => {
  const { contact, inbox } = person(), m = await write(contact.id)
  const mine = inSent(inbox.email)
  expect(mine).toHaveLength(1)
  await openInGmail(mine[0])
  expect(await clickFirstLink(mine[0])).toBe('https://example.com/a?x=1&y=2')
  expect(await counted(m.id)).toEqual([])

  await openInGmail(only(inbox)); await clickFirstLink(only(inbox))
  expect(await counted(m.id)).toEqual(['click', 'open'])
})
it('leaves nothing that counts in either half of the Sent copy, and everything else as it went out', async () => {
  const { contact, inbox } = person(), data = Buffer.from([0, 255, 13, 10, 200])
  const m = await write(contact.id, { body: 'See https://example.com/a', cc: '"Doe, Jane" <jane@x.test>', bcc: 'hidden@x.test', fileIds: [saveFile({ name: 'plan.pdf', mime: 'application/pdf', data }).id] })
  const [mine] = inSent(inbox.email), theirs = only(inbox), header = (name: string) => google.header(mine.id, name)
  expect(text(theirs, 'text/html')).toMatch(/\/o\/[\w-]+\.gif/); expect(text(theirs, 'text/plain')).toContain('/c/')
  for (const type of ['text/html', 'text/plain']) expect(text(mine, type)).not.toMatch(/\/o\/[\w-]+\.gif|\/c\/[\w-]+\//)
  expect(text(mine, 'text/html')).toContain(HTML)
  expect(text(mine, 'text/plain')).toContain('See https://example.com/a')
  expect([header('Message-ID'), header('Subject'), header('Bcc')]).toEqual([inbox.header(theirs.id, 'Message-ID'), inbox.header(theirs.id, 'Subject'), 'hidden@x.test'])
  expect(header('Cc')).toContain('jane@x.test')
  expect(mine.raw).toContain('plan.pdf')
  expect(m).toMatchObject({ status: 'sent', providerId: mine.id, threadId: mine.threadId, rfcMessageId: header('Message-ID') })
})
it('sends it once, and the CRM neither doubles it nor takes it for deleted', async () => {
  const { contact, inbox } = person()
  await write(contact.id)
  expect(await checkGoogle()).toBeNull()
  await eventsSettled()
  expect(inbox.mail.size).toBe(1)
  expect(listMessages({ contactId: contact.id, limit: 50 })).toMatchObject([{ status: 'sent', error: null }])
})
it('keeps answers and follow-ups in the thread of the Sent copy', async () => {
  const { contact, inbox } = person(), first = await write(contact.id)
  google.write(inbox.email, 'Tell me more', { subject: `Re: ${first.subject}`, threadId: first.threadId!, headers: `In-Reply-To: ${first.rfcMessageId}` })
  expect(await checkGoogle()).toBeNull()
  const second = await write(contact.id, { subject: `Re: ${first.subject}`, threadId: first.threadId! })
  expect(second.threadId).toBe(first.threadId)
  expect(inSent(inbox.email).map(m => m.threadId)).toEqual([first.threadId, first.threadId])
  expect(google.header(second.providerId!, 'References')).toContain(first.rfcMessageId!)
})
it('works when Google gave the email another ID', async () => {
  google.rewriteMessageIds = true
  const { contact, inbox } = person(), m = await write(contact.id)
  google.rewriteMessageIds = false
  expect(inSent(inbox.email).map(x => google.header(x.id, 'Message-ID'))).toEqual([inbox.header(only(inbox).id, 'Message-ID')])
  expect(m.rfcMessageId).toBe(inbox.header(only(inbox).id, 'Message-ID'))
  expect(await checkGoogle()).toBeNull()
  expect(listMessages({ contactId: contact.id, limit: 50 })).toHaveLength(1)
})
it('leaves an email to yourself alone, because there is only one of it', async () => {
  const contact = createContact({ name: 'Me', email: google.email }), before = google.count(/trash/)
  const m = await write(contact.id)
  expect(google.count(/trash/)).toBe(before)
  expect(google.mail.get(m.providerId!)!.labelIds).toContain('INBOX')
})
it('leaves an email without tracking as Gmail filed it', async () => {
  const { contact } = person(), before = google.count(/POST \/upload/)
  await write(contact.id, { origin: undefined })
  expect(google.count(/POST \/upload/)).toBe(before + 1)
})
it('has it sent all the same when Gmail does not take the copy, or keeps the first one', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const match of [/POST \/upload\/messages$/, /\/trash$/]) {
    const { contact, inbox } = person()
    google.trouble(match, { status: 500 }, 20)
    const m = await write(contact.id)
    google.calm()
    expect(await checkGoogle()).toBeNull()
    expect(inbox.mail.size).toBe(1)
    expect(listMessages({ contactId: contact.id, limit: 50 })).toMatchObject([{ id: m.id, status: 'sent', error: null }])
  }
})
it('cleans the Sent copy too when the line went dead while sending', async () => {
  const { contact, inbox } = person()
  google.trouble(/POST \/upload\/messages\/send/, 'act then drop')
  expect((await write(contact.id)).status).toBe('sent')
  expect(inbox.mail.size).toBe(1)
  expect(inSent(inbox.email)).toHaveLength(1)
  expect(text(inSent(inbox.email)[0], 'text/html')).not.toMatch(/\.gif/)
})
it('goes on with the Sent copy when another workspace with the same Gmail sent it, and this one looked in between', async () => {
  const { contact } = person(), copy = (body: string) => google.deliver(`From: ${google.email}\nTo: ${contact.email}\nSubject: Two copies\nMessage-ID: <two-copies@mail.test>\n\n${body}`, { labels: ['SENT'] })
  const first = copy('Tracked')
  expect(await checkGoogle()).toBeNull()
  const second = copy('Clean')
  google.relabel(first.id, ['TRASH'], [])
  expect(await checkGoogle()).toBeNull()
  expect(listMessages({ contactId: contact.id, limit: 50 })).toMatchObject([{ status: 'sent', error: null, providerId: second.id }])
})
