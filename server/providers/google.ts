import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm'
import MailComposer from 'nodemailer/lib/mail-composer'
import type { Message } from '../../shared/types.ts'
import { db, mailboxes, messages } from '../db/index.ts'
import { getAccount } from '../lib/settings.ts'
import type { Outgoing } from '../services/email-dress.ts'
import { filePath } from '../services/files.ts'
import { memberOf } from '../services/members.ts'
import { call, currentAccount, GoogleError, inAccount, isConnected, MAIN, state, timing, urls } from './google-auth.ts'
import type { MessageProvider, SendResult } from './index.ts'

/** Emails that failed for one of these reasons go out by themselves once Google can be reached. */
export const WAITING = {
  sign_in: 'Google needs you to sign in again. This email goes out by itself once you do.',
  offline: 'No connection to Google. This email goes out by itself once you are back online.',
}
/** Our own copy of the Message-ID, because Google may replace the real one. */
export const TRACK_HEADER = 'X-CRM-ID'
/** Put together, an email needs several times its size in memory, and an object at Cloudflare has 128 MB for everything. */
const MAX_BYTES = (process.env.CRM_HOST === 'cloudflare' ? 25 : 35) * 1024 * 1024

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const asHtml = (s: string) => escape(s).replace(/\r?\n/g, '<br>')
const asText = (s: string) => s.replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim()
const plainSubject = (s: string | null) => (s ?? '').replace(/^(\s*(re|fwd?|aw)\s*:)+/i, '').trim().toLowerCase()

export function inbox(address: string) {
  const [name, domain] = address.toLowerCase().split('@')
  return /^(gmail|googlemail)\.com$/.test(domain) ? `${name.split('+')[0].replaceAll('.', '')}@gmail.com` : `${name}@${domain}`
}
/** Emails of the current mailbox. Messages leave it blank for the main one. */
export const inThisMailbox = () => sql`coalesce(${messages.mailboxId}, ${MAIN}) = ${currentAccount()}`
/** An ID from Gmail as messages keep it. Google only promises that it is unique within one mailbox. */
export const refOf = (gmailId: string) => (currentAccount() === MAIN ? gmailId : `${currentAccount()}/${gmailId}`)

/** The Gmail thread this belongs to: the one asked for, or the latest with the same subject. Oldest message first. */
function threadOf(m: Message) {
  const mail = and(eq(messages.contactId, m.contactId), eq(messages.provider, 'gmail'), ne(messages.id, m.id), ne(messages.status, 'failed'))
  const subject = plainSubject(m.subject)
  const threadId = m.threadId ?? (subject === '(no subject)' ? null : db.select().from(messages).where(and(mail, inThisMailbox())).orderBy(desc(messages.createdAt)).limit(200).all().find(o => o.threadId && plainSubject(o.subject) === subject)?.threadId)
  if (!threadId) return null
  const earlier = db.select().from(messages).where(and(mail, eq(messages.threadId, threadId))).orderBy(asc(messages.createdAt)).all()
  // From another mailbox it starts a thread of its own in Gmail. The references still keep it together for the person who gets it.
  const here = earlier.some(e => (e.mailboxId ?? MAIN) === currentAccount())
  return earlier.length ? { threadId: here ? threadId : undefined, references: earlier.map(e => e.rfcMessageId).filter(r => r != null) } : null
}

/**
 * The name and signature people see. `memberId`: whose words it is, or else whoever the mailbox belongs to. What is set on a mailbox comes first, but only for its own person
 * and on the team's: nobody signs with a colleague's name. Null for the mailbox: only what the person has.
 */
export function senderOf(mailboxId: string | null, memberId?: string | null) {
  const box = mailboxId ? db.select().from(mailboxes).where(eq(mailboxes.id, mailboxId)).get() : undefined, account = getAccount(), person = memberOf(memberId ?? box?.memberId)
  // Nothing goes out in the name of somebody who left, also not one of theirs that is sent again.
  if (person?.status === 'left' || person?.status === 'leaving') return { name: account.businessName || account.ownerName, replyTo: box?.replyTo ?? undefined, signature: '' }
  const own = !box?.memberId || box.memberId === person?.id ? box : undefined
  const signature = inAccount(MAIN, state).signatureFromCrm ? (person ? person.signature ?? '' : account.emailSignature) : ''
  return { name: own?.name.trim() || (person ? person.name || account.businessName : account.ownerName), replyTo: box?.replyTo ?? undefined, signature: (own?.signature ?? signature).trim() }
}
async function compose(m: Outgoing, messageId: string, references: string[]) {
  // News for a teammate comes from the CRM and not from a person.
  const { name, signature, replyTo } = m.headers?.['Auto-Submitted'] ? { name: getAccount().businessName || 'Homou', signature: '', replyTo: undefined } : senderOf(currentAccount(), m.memberId)
  // Mail apps show no picture that stands in the text itself. So a logo under the signature goes along as a file, and the text names it.
  const pictures: { cid: string; contentType: string; content: Buffer }[] = []
  const htmlSignature = !/<[a-z][^>]*>/i.test(signature) ? asHtml(signature) : signature.replace(/ src="data:(image\/[\w.+-]+);base64,([^"]+)"/g, (_, contentType: string, data: string) => ` src="cid:${pictures[pictures.push({ cid: `picture-${pictures.length}.${messageId.slice(1, -1)}`, contentType, content: Buffer.from(data, 'base64') }) - 1].cid}"`)
  const mail = new MailComposer({
    from: { name, address: state().email! }, replyTo, to: m.toAddress!, cc: m.cc ?? undefined, bcc: m.bcc ?? undefined, subject: m.subject ?? '',
    text: [m.body, signature && asText(signature), m.footer?.text].filter(Boolean).join('\n\n'),
    html: m.textOnly ? undefined : `${m.html ?? `<div>${asHtml(m.body)}</div>`}${signature && `<br><div>${htmlSignature}</div>`}${m.footer?.html ?? ''}`,
    messageId, inReplyTo: references.at(-1), references: references.slice(-20), headers: { ...m.headers, [TRACK_HEADER]: messageId },
    attachments: [...m.files.map(f => ({ filename: f.name, contentType: f.mime, path: filePath(f) })), ...pictures],
  }).compile()
  // Google reads hidden recipients from this header and takes it out before delivery.
  mail.keepBcc = true
  return mail.build()
}

type GmailMessage = { id: string; threadId: string; payload?: { headers?: { name: string; value: string }[] } }
const header = (m: GmailMessage, name: string) => m.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value
const headersOf = (id: string) => call<GmailMessage>(`${urls.gmail}/messages/${id}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=${TRACK_HEADER}`)

/** Looks in Sent for an email that may or may not have gone out. By who got it, because hundreds may have left since. */
async function findSent(messageId: string, to: string, since: number): Promise<GmailMessage | null> {
  const search = (q: string) => call<{ messages?: { id: string }[] }>(`${urls.gmail}/messages?${new URLSearchParams({ q, maxResults: '100' })}`)
  const exact = (await search(`rfc822msgid:${messageId.slice(1, -1)} in:sent`)).messages?.[0]
  if (exact) return headersOf(exact.id)
  for (const { id } of (await search(`in:sent to:${to} after:${Math.floor(since / 1000) - 300}`)).messages ?? []) {
    const found = await headersOf(id)
    if (header(found, TRACK_HEADER) === messageId) return found
  }
  return null
}
const sentResult = (m: GmailMessage, fallback: string): SendResult => ({ providerId: refOf(m.id), threadId: m.threadId, rfcMessageId: header(m, 'Message-ID') ?? fallback })

function upload(to: 'messages' | 'messages/send', mime: Buffer, threadId?: string) {
  const edge = `crm-${crypto.randomUUID()}`
  // Handed over in pieces. Put together it would be in memory once more, and a large one is too much for some hosts.
  const parts = [Buffer.from(`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ threadId })}\r\n--${edge}\r\nContent-Type: message/rfc822\r\n\r\n`), mime, Buffer.from(`\r\n--${edge}--\r\n`)]
  return call<GmailMessage>(`${urls.gmailUpload}/${to}?uploadType=multipart`, { method: 'POST', raw: { type: `multipart/related; boundary="${edge}"`, parts }, timeoutMs: timing.sendMs, once: true })
}

async function send(m: Outgoing): Promise<SendResult> {
  const { email } = state()
  if (m.fromAddress && m.fromAddress !== email) {
    db.update(messages).set({ fromAddress: email }).where(eq(messages.id, m.id)).run()
    throw new Error(`This was written to go out from ${m.fromAddress}, which is not the Google account here any more. Retry to send it from ${email}.`)
  }
  // An ID from an earlier try means that try may have worked, so look before sending again.
  if (m.rfcMessageId) {
    const found = await findSent(m.rfcMessageId, m.toAddress!, m.createdAt - 30 * 86_400_000)
    if (found) return sentResult(found, m.rfcMessageId)
  }
  const messageId = m.rfcMessageId ?? `<${crypto.randomUUID()}@${state().email!.split('@')[1]}>`
  const thread = threadOf(m)
  const mime = await compose(m, messageId, thread?.references ?? [])
  if (mime.length > MAX_BYTES) throw new Error('The attachments are too big. Gmail takes up to 25 MB per email.')

  const post = (threadId?: string) => upload('messages/send', mime, threadId)
  const startedAt = Date.now()
  let sent: GmailMessage
  try {
    db.update(messages).set({ rfcMessageId: messageId }).where(eq(messages.id, m.id)).run()
    sent = await post(thread?.threadId).catch(err => {
      // A thread from another account or one deleted in Gmail. Google refused, so nothing went out yet.
      if (thread?.threadId && err.code === 'gone') return post()
      throw err
    })
  } catch (err) {
    if (!(err instanceof GoogleError) || err.code !== 'dropped') {
      // Google said no or never heard of it. Only an email that may have left keeps its ID, because the ID is what says so.
      if (!m.rfcMessageId) db.update(messages).set({ rfcMessageId: null }).where(eq(messages.id, m.id)).run()
      throw err
    }
    for (let look = 0; look < 3; look++) {
      await sleep(timing.lookupMs * (look + 1))
      const found = await findSent(messageId, m.toAddress!, startedAt)
      if (found) return sentResult(found, messageId)
    }
    throw new Error('Google did not answer, and the email is not in your Sent folder. It is safe to send it again.')
  }
  return sentResult(await headersOf(sent.id).catch(() => sent), messageId)
}

async function untrackSentCopy(m: Outgoing, sent: SendResult): Promise<SendResult> {
  const own = state().ownAddresses.map(inbox)
  const toSelf = [m.toAddress, m.cc, m.bcc].join(' ').match(/[^\s<>,;"]+@[^\s<>,;"]+/g)?.some(address => own.includes(inbox(address)))
  if (toSelf || !m.untracked) return sent
  let kept = sent
  try {
    const copy = await upload('messages', await compose({ ...m, ...m.untracked }, sent.rfcMessageId!, threadOf(m)?.references ?? []), sent.threadId)
    kept = { ...sent, providerId: refOf(copy.id), threadId: copy.threadId }
    await call(`${urls.gmail}/messages/${sent.providerId.split('/').at(-1)}/trash`, { method: 'POST' })
  } catch (err) { console.error('[google mail] the copy in Sent still counts opens:', (err as Error).message) }
  return kept
}

function plainError(err: unknown) {
  if (!(err instanceof GoogleError)) return err
  if (err.code === 'sign_in' || err.code === 'wrong_secret' || err.code === 'unticked') return new Error(WAITING.sign_in)
  if (err.code === 'offline') return new Error(WAITING.offline)
  if (err.code === 'dropped') return new Error('The connection dropped while sending. When you send it again, the CRM first checks whether it already went out.')
  if (err.code === 'busy') return new Error('Gmail says too many emails were sent for now. Try again later.')
  if (err.code === 'gmail_off') return new Error('Gmail is turned off in your Google project. Open Settings, Connections to fix it.')
  return new Error(/recipient|address|to header/i.test(err.message) ? 'Gmail did not accept one of the email addresses. Check them and try again.' : `Gmail refused this email: ${err.message}`)
}

/** One connected mailbox. Stays connected while signed out, so mail waits here and is never sent as practice by mistake. */
export const mailbox = (id: string): MessageProvider => ({
  name: 'gmail',
  connected: () => inAccount(id, isConnected),
  from: () => inAccount(id, state).email,
  send: m => inAccount(id, async () => untrackSentCopy(m, await send(m))).catch(err => { throw plainError(err) }),
})
export const google = mailbox(MAIN)
