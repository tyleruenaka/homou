import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, like, lt, or, sql } from 'drizzle-orm'
import type { ContactView, FileRow, Message } from '../../shared/types.ts'
import { calls, contacts, conversationMarks, conversations, db, emailSends, messages, withDeleted } from '../db/index.ts'
import { changed, runAs } from '../lib/bus.ts'
import { notify } from '../services/activity.ts'
import { findByAddress, findContact, getContact } from '../services/contacts.ts'
import { readBy, readerOf, unreadFor } from '../services/conversations.ts'
import { noteEvent, noteSent } from '../services/email-log.ts'
import { deleteFile, saveFile } from '../services/files.ts'
import { mailRules } from '../services/mailboxes.ts'
import { alone, team } from '../services/members.ts'
import { asWriter, BOUNCED, failMessage, hasBounced, htmlToText, receiveMessage, retryMessage, tellAlso, toWriter } from '../services/messages.ts'
import { blockedAs } from '../services/never-email.ts'
import { forgetLeftOut, isWarmupCode, isWelcome, learnCodes, leaveOut, saidPerson, staysOut, warmupTalk, wronglyHeld } from '../services/strangers.ts'
import { bringBack } from '../services/trash.ts'
import { findWorkflow, getRun } from '../workflows/runs.ts'
import { nextOpening } from '../workflows/time.ts'
import { accountIds, call, currentAccount, GoogleError, inAccount, isConnected, MAIN, patchState, state, timing, urls } from './google-auth.ts'
import { inThisMailbox, refOf, TRACK_HEADER, WAITING } from './google.ts'
import { decodeWords, domainOf, header, isAutomatic, isBulk, isFreeMail, isMachine, notAPerson, people, personName, pieces, saidName, warmupCodes, type Codes, type Mail, type Part, type Person } from './mail-kind.ts'

const DAY = 86_400_000
const HISTORY_DAYS = 90
const MAX_ATTACHMENT = 20 * 1024 * 1024
const MAX_INLINE_IMAGE = 500 * 1024
/** How long an email waits for Google to come back before it is too late to send by itself. */
const MAX_WAIT = 3 * DAY
const SKIP = ['DRAFT', 'TRASH', 'CHAT']

/** Google hands most text over as UTF-8 whatever the header says, so the header only counts when that does not fit. */
function decodeText(bytes: Buffer, charset = 'utf-8') {
  if (!/^iso-2022/i.test(charset)) try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* not UTF-8 */ }
  try { return new TextDecoder(charset).decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}
const idsIn = (value: string | undefined) => value?.match(/<[^<>]+>/g) ?? []
/** Gmail ignores dots and anything after a plus, so those are the same inbox. */
function inbox(address: string) {
  const [name, domain] = address.toLowerCase().split('@')
  return /^(gmail|googlemail)\.com$/.test(domain) ? `${name.split('+')[0].replaceAll('.', '')}@gmail.com` : `${name}@${domain}`
}
/** Every address of every connected account. Mail between them is a note to yourself, or a tool warming mailboxes up. */
const isMine = (address: string) => accountIds().some(id => inAccount(id, state).ownAddresses.some(own => inbox(own) === inbox(address))) || isTeammate(address)
/** A teammate who writes to the team's mailbox from an address of their own is nobody new. One who is a contact as well comes in like any other. */
const isTeammate = (address: string) => !alone() && team().some(p => p.status !== 'left' && p.email && inbox(p.email) === inbox(address)) && !findPerson(address)
/** The domain of a connected account, so mail through a list there was written to the business itself. */
const isOurDomain = (domain: string) => accountIds().some(id => inAccount(id, state).ownAddresses.some(own => domainOf(own) === domain && !isFreeMail(own)))
/** Someone who is here already. */
function findPerson(address: string): ContactView | null {
  const known = findByAddress({ email: address })
  if (known || !/@(gmail|googlemail)\.com$/.test(address)) return known
  const at = sql`instr(${contacts.email}, '@')`
  return findContact(db.select({ id: contacts.id }).from(contacts).where(and(or(like(contacts.email, '%@gmail.com'), like(contacts.email, '%@googlemail.com')), sql`replace(substr(${contacts.email}, 1, ${at} - 1), '.', '') = ${inbox(address).split('@')[0]}`)).get()?.id)
}
const byGmailId = (id: string) => and(eq(messages.provider, 'gmail'), eq(messages.providerId, refOf(id)))
const isStored = (id: string) => withDeleted(() => db.select({ id: messages.id }).from(messages).where(byGmailId(id)).get()) != null
const FROM_US = and(eq(messages.channel, 'email'), eq(messages.direction, 'out'), eq(messages.provider, 'gmail'))

async function bytesOf(mailId: string, part: Part) {
  const data = part.body?.data ?? (part.body?.attachmentId ? (await call<{ data: string }>(`${urls.gmail}/messages/${mailId}/attachments/${part.body.attachmentId}`)).data : '')
  return Buffer.from(data, 'base64url')
}
const textOf = async (mailId: string, part: Part) => decodeText(await bytesOf(mailId, part), /charset="?([^";]+)/i.exec(header(part, 'Content-Type') ?? '')?.[1])

/** Drops the copy of earlier emails that mail apps put under a reply. */
function withoutQuote(text: string) {
  const at = text.search(/^(On .{5,200}?\s?wrote:|-{2,}\s?Original Message\s?-{2,}|_{20,}\r?\nFrom:|From: [^\n]+\nSent: [^\n]+)\s*$/ms)
  const kept = at > 0 ? text.slice(0, at).trim() : ''
  return kept || text.trim()
}

const isFile = (p: Part) => !!p.filename || !p.mimeType.startsWith('text/')
async function readText(mail: Mail) {
  const all = pieces(mail.payload), plain = all.find(p => p.mimeType === 'text/plain' && !isFile(p)), rich = all.find(p => p.mimeType === 'text/html' && !isFile(p))
  const html = rich && await textOf(mail.id, rich)
  return { html, text: plain ? await textOf(mail.id, plain) : htmlToText(html ?? '') }
}
/** The files are only read here. They are saved in the same breath as the email, so they never lie around as nobody's, where the whole team could open them. */
async function readContent(mail: Mail, { html, text }: { html?: string; text: string }) {
  const files: Parameters<typeof saveFile>[0][] = [], left: string[] = []
  for (const p of pieces(mail.payload).filter(isFile)) {
    if (!p.body?.attachmentId && !p.body?.data) continue
    const size = p.body.size ?? 0, cid = header(p, 'Content-ID')?.replace(/^<|>$/g, '')
    const inside = !!cid && p.mimeType.startsWith('image/') && !!html?.includes(`cid:${cid}`)
    if (inside && size <= MAX_INLINE_IMAGE) {
      // Small pictures inside the email are kept in its text. The frame that shows it cannot load them any other way.
      html = html!.replaceAll(`cid:${cid}`, `data:${p.mimeType};base64,${(await bytesOf(mail.id, p)).toString('base64')}`)
    } else if (size > MAX_ATTACHMENT) left.push(`[${p.filename || 'Attachment'} (${Math.round(size / 1048576)} MB) is too big to copy here. Open it in Gmail.]`)
    else if (p.filename || inside) files.push({ name: p.filename ? decodeWords(p.filename) : `Picture.${p.mimeType.split('/')[1]}`, mime: p.mimeType, data: await bytesOf(mail.id, p) })
  }
  const body = withoutQuote(text)
  return { body: [body, ...left].join('\n\n'), html: html ?? (body !== text.trim() ? `<pre style="white-space:pre-wrap;font:inherit">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>` : undefined), files }
}

const answers = (mail: Mail) => [...new Set([...idsIn(header(mail.payload, 'In-Reply-To')), ...idsIn(header(mail.payload, 'References')).toReversed()])].slice(0, 100)
/**
 * What is here already that has to do with an email: itself, what it answers, and its thread. Also with people who were deleted. Asked once per email. The plus keeps SQLite
 * on the indexes for threads and message ids, instead of reading through everything from Gmail. `after` only looks at what was stored since.
 */
const related = (messageIds: string[], threadId: string, after = 0) => withDeleted(() => db.select().from(messages).where(and(
  sql`+${messages.provider} = 'gmail'`, after ? sql`${messages}.rowid > ${after}` : undefined, or(eq(messages.threadId, threadId), messageIds.length ? inArray(messages.rfcMessageId, messageIds) : undefined),
)).orderBy(desc(messages.createdAt)).all())
const lastRow = () => db.get<{ n: number | null }>(sql`select max(rowid) n from ${messages}`)?.n ?? 0

/** What the other side said, whether another try could work, in the order they are looked for. */
const BOUNCE_REASONS: [pattern: RegExp, reason: string, hard: boolean][] = [
  [/\b5\.1\.[0136]\b|does ?n.t exist|does not exist|address not found|no such (user|recipient|mailbox)|user unknown|unknown (user|recipient)|invalid (recipient|mailbox)|couldn.t be found|recipient (address )?rejected: (access|user|undeliverable)/i, 'That email address does not exist.', true],
  [/\b5\.(1\.2|4\.4)\b|domain (name )?(not found|does ?n.t exist)|host (or domain name )?not found|no mx/i, 'Nothing takes email at that domain.', true],
  [/\b[45]\.2\.2\b|mailbox (is )?full|over ?quota|quota exceeded|out of storage/i, 'Their mailbox is full.', false],
  [/\b5\.7\.|blocked|spam|policy|refused|rejected/i, 'Their mail server refused it.', false],
  [/\b4\.\d+\.\d+/, 'Their mail server did not take it.', false],
]
const DAEMON = /^(mailer-daemon|postmaster)@/
const BOUNCE_SUBJECT = /^\s*(undeliver(ed|able)|delivery status notification \(failure\)|mail delivery (failed|failure|subsystem)|delivery (failed|failure|has failed)|returned mail|failure notice|message not delivered|unzustellbar|non remis|no se (pudo|puede) entregar|mancata consegna|onbestelbaar|não entregue)/i
/** Handles "delivery failed" notices, also ones that come hours later or from another mail server. Returns false when this is an ordinary email. */
async function handleBounce(mail: Mail, history: boolean) {
  const { payload } = mail, at = Number(mail.internalDate), told = people(payload, 'X-Failed-Recipients')
  const report = /report-type="?delivery-status/i.test(header(payload, 'Content-Type') ?? '')
  if (!report && !(DAEMON.test(people(payload, 'From')[0]?.address ?? '') && (told.length || BOUNCE_SUBJECT.test(header(payload, 'Subject') ?? '')))) return false
  const nested = (p: Part): Part[] => [p, ...(p.parts ?? []).flatMap(nested)], parts = nested(payload)
  const read = (from: Part[], types: RegExp) => Promise.all(from.filter(p => types.test(p.mimeType)).map(p => textOf(mail.id, p)))
  const said = await read(pieces(payload), /^(text\/(plain|html)|message\/(global-)?delivery-status)$/), copied = (await read(parts, /^(text\/rfc822-headers|message\/(global|rfc822)(-headers)?)$/)).join('\n')
  const text = [header(payload, 'Subject') ?? '', ...parts.flatMap(p => p.headers ?? []).filter(h => /^(action|status|(final|original)-recipient|diagnostic-code)$/i.test(h.name)).map(h => `${h.name}: ${h.value}`), ...said].join('\n')
  if (!/^Action:\s*failed/im.test(text) && (/^Action:\s*(delayed|delivered|relayed)/im.test(text) || /\(Delay\)|not yet been delivered/i.test(text))) return true
  const failed = [...new Set([...told.map(p => p.address), ...[...text.matchAll(/^(?:Final|Original)-Recipient:\s*[\w-]+;\s*<?([^\s<>;@]+@[^\s<>;@]+)>?\s*$/gim)].map(m => m[1].toLowerCase())])]
  const refs = [...new Set([...parts.flatMap(p => ['In-Reply-To', 'References', 'Message-ID', TRACK_HEADER].flatMap(n => idsIn(header(p, n)))), ...[...copied.matchAll(/^(?:Message-ID|X-CRM-ID):\s*(<[^<>\s]+>)/gim)].map(m => m[1])])].slice(0, 100)
  // The email it names. Failing that the last one to that address, or in that thread, that is not known to have failed.
  const last = (where: ReturnType<typeof and>) => db.select().from(messages).where(and(FROM_US, inArray(messages.status, ['sent', 'delivered']), lt(messages.createdAt, at + 60_000), gt(messages.createdAt, at - 7 * DAY), inThisMailbox(), where)).orderBy(desc(messages.createdAt)).limit(1).get()
  const original = withDeleted(() => (refs.length ? db.select().from(messages).where(and(FROM_US, inArray(messages.rfcMessageId, refs))).orderBy(desc(messages.createdAt)).limit(1).get() : undefined)
    ?? (failed.length ? last(inArray(messages.toAddress, failed)) : undefined) ?? last(eq(messages.threadId, mail.threadId)))
  if (!original || history) return true
  const [, reason, hard] = BOUNCE_REASONS.find(([pattern]) => pattern.test(text)) ?? [null, 'It could not be delivered.', true]
  // Only a copy came back, or it was passed on to an address that does not work. The person it was for got it.
  const other = failed.length && !failed.some(a => inbox(a) === inbox(original.toAddress ?? '')) ? failed.join(', ') : null
  if (!other) {
    noteEvent(original.id, { type: 'bounce', at, detail: reason, hard, ref: `bounce:${refOf(mail.id)}` })
    if (hasBounced(original.error)) return true
    failMessage(original.id, `${BOUNCED} ${reason}`, false)
  }
  const to = findContact(original.contactId)
  if (original.source !== 'campaign' && to) notify(`Your email to ${other ?? to.name} bounced`, { body: reason, link: `/conversations/${original.conversationId}`, ...toWriter(original) })
  return true
}

/** The unsubscribe button of a mail app sends an email with the token in the subject. */
function handleUnsubscribe(mail: Mail) {
  const token = /^\s*unsubscribe[\s:]+([\w-]{10,64})\s*$/i.exec(header(mail.payload, 'Subject') ?? '')?.[1]
  const send = token && db.select().from(emailSends).where(eq(emailSends.token, token)).get()
  if (send) noteEvent(send.messageId, { type: 'unsubscribe', at: Number(mail.internalDate), ref: `unsubscribe:${refOf(mail.id)}` })
  return !!send
}

/** Who wrote it. A group address of the business passes on what people write to it under its own name. */
function writerOf(payload: Part): Person | undefined {
  const [from] = people(payload, 'From')
  if (!from || !isOurDomain(domainOf(from.address)) || isMine(from.address) || header(payload, 'List-Id') == null) return from
  const real = [...people(payload, 'X-Original-From'), ...people(payload, 'X-Original-Sender'), ...people(payload, 'Reply-To')].find(p => !isOurDomain(domainOf(p.address)))
  return real ? { name: real.name || from.name, address: real.address } : from
}

type How = {
  /** Older mail is stored quietly: nothing starts because of it and nothing counts as unread. */
  quiet?: boolean
  /** Only with people who are here, and only when this says so. */
  only?: (contact: ContactView, at: number) => boolean
  /** An earlier email in the thread of one that just came in, which is what `contact` is in. */
  thread?: { contact: ContactView; before: number }
  /** The owner said that a person wrote it, or it turned out not to be warm-up mail. */
  wanted?: 'person' | 'cleared'
  /** What the list called them. */
  name?: string
}
/** Why an email from or to somebody who may not be here is left out, or null when it comes in. Whoever is here always comes in, unless the owner told the mailbox to skip what it says. */
function whyNot(mail: Mail, who: Person, isKnown: boolean, skipWords: string[], read: { html?: string; text: string }, codes: Codes | null): Pick<Parameters<typeof leaveOut>[0], 'why' | 'detail' | 'held' | 'codes'> | null {
  if (saidPerson(who.address)) return null
  if (!isKnown && staysOut(who.address)) return { why: 'not_contact' }
  const said = `${header(mail.payload, 'Subject') ?? ''}\n${read.text}\n${read.html ?? ''}`.toLowerCase(), word = skipWords.find(w => w.trim() && said.includes(w.trim().toLowerCase()))
  if (word) return isWarmupCode(word) ? { why: 'warmup' } : { why: 'word', detail: word }
  if (isKnown) return null
  const talk = codes && warmupTalk(mail.threadId, who.address)
  if (talk) return { why: 'warmup', held: talk.held, codes: talk.codes }
  if (codes?.sure.some(c => !isWelcome(c))) return { why: 'warmup', held: true }
  return notAPerson(mail, who, isOurDomain)
}

/** Google allows a mailbox 6,000 units a minute, and a whole email costs 60. The rest is for sending and for looking what is new. */
const READS_A_MINUTE = 70
const reads = new Map<string, number[]>()
/** Resolves when this mailbox may read another whole email. */
async function turnToRead() {
  const id = currentAccount(), recent = () => (reads.get(id) ?? []).filter(at => Date.now() - at < timing.minuteMs)
  // In short steps, so that disconnecting never waits for it.
  for (let last = recent(); last.length >= READS_A_MINUTE && isConnected(); last = recent()) await sleep(Math.min(1_000, timing.minuteMs - (Date.now() - last.at(-READS_A_MINUTE)!) + 1))
  reads.set(id, [...recent(), Date.now()])
}

/** Turns one Gmail message into a CRM message, or leaves it alone. Returns when it was written, or nothing when it is not there or here already. */
async function bringIn(id: string, how: How = {}): Promise<number | undefined> {
  if (isStored(id)) return
  let mail: Mail
  await turnToRead()
  try { mail = await call(`${urls.gmail}/messages/${id}?format=full`) } catch (err) {
    if (err instanceof GoogleError && err.code === 'gone') return
    throw err
  }
  const { payload } = mail, labels = mail.labelIds ?? [], at = Number(mail.internalDate), quiet = !!(how.quiet || how.only || how.thread)
  if (labels.some(l => SKIP.includes(l)) || (how.thread && at >= how.thread.before)) return at
  const from = writerOf(payload), to = people(payload, 'To'), cc = people(payload, 'Cc')
  if (!from) return at
  const sent = labels.includes('SENT'), spam = labels.includes('SPAM'), refs = answers(mail), rfcMessageId = header(payload, 'Message-ID'), ids = [rfcMessageId, header(payload, TRACK_HEADER)].filter(v => v != null)
  if (!sent && handleUnsubscribe(mail)) return at
  const seenTo = lastRow(), here = related([...ids, ...refs], mail.threadId), inThread = here.filter(m => m.threadId === mail.threadId && (m.mailboxId ?? MAIN) === currentAccount())
  // The email this one answers: the one it names, or else the last one we wrote in the same thread.
  const original = refs.map(r => here.find(m => m.direction === 'out' && m.rfcMessageId === r)).find(m => m) ?? (spam ? undefined : inThread.find(m => m.direction === 'out'))
  // Real answers end up in spam now and then. Only who got our email can name it.
  if (spam && !original && how.wanted !== 'person') return at
  if (!sent && await handleBounce(mail, quiet)) return at
  // Mail from yourself that is not in Sent is a scheduled email or a list sending you your own copy. The one exception is
  // answering an email the CRM sent to one of your own addresses, which is how a campaign gets tried out.
  if (!sent && isMine(from.address) && !(original && inbox(original.toAddress ?? '') === inbox(from.address))) return at
  const others = sent ? [...to, ...cc, ...people(payload, 'Bcc')].filter(p => !isMine(p.address)) : [from]
  if (!others.length) return at

  const ours = sent ? here.find(m => m.direction === 'out' && ids.includes(m.rfcMessageId!)) : undefined
  if (ours) {
    // Sent by the CRM. If that attempt was marked failed because Google went quiet, this proves it went out.
    if (ours.status === 'failed' && !hasBounced(ours.error)) {
      db.update(messages).set({ status: 'sent', error: null, provider: 'gmail', providerId: refOf(id), threadId: mail.threadId, rfcMessageId }).where(eq(messages.id, ours.id)).run()
      noteSent(ours.id, false, at)
      changed('messages', 'conversations')
    }
    return at
  }
  // The owner does not want this mailbox's email here, but answers to what the CRM sent from it still count.
  if (!state().syncMail && !how.wanted && (sent || !original)) return at

  const automatic = !sent && isAutomatic(mail, original?.subject), bulk = automatic || isBulk(payload, isOurDomain) || isMachine(from.address)
  const { everyone, skipWords } = mailRules(currentAccount())
  const known = others.map(p => ({ ...p, contact: findPerson(p.address) })).find(p => p.contact)
  // An answer from another address, like a work alias or a colleague, belongs to the person who was written to. Where only people who are
  // here come in, so does what others add to a thread with one of them.
  const contact = known?.contact ?? findContact(original?.contactId) ?? how.thread?.contact ?? (everyone || bulk ? null : findContact(inThread[0]?.contactId))
  // Somebody who was deleted. What they write now brings them back, and what is older is kept with them (receiveMessage).
  const gone = contact || quiet ? null : withDeleted(() => others.map(p => findPerson(p.address)).find(c => c) ?? findContact(original?.contactId))
  if (!contact && !gone && !how.wanted && (how.only || !everyone)) return at
  if (how.only && !how.only(contact!, at)) return at
  // The same email can reach two of our mailboxes. It stays with the one that wrote to them.
  const twin = (all: Message[]) => {
    const found = rfcMessageId && all.find(m => m.rfcMessageId === rfcMessageId && m.direction === (sent ? 'out' : 'in') && (m.mailboxId ?? MAIN) !== currentAccount())
    if (found && original && (original.mailboxId ?? MAIN) === currentAccount() && found.mailboxId !== original.mailboxId) db.update(messages).set({ mailboxId: original.mailboxId, providerId: refOf(id), threadId: mail.threadId }).where(eq(messages.id, found.id)).run()
    if (found && !sent && !quiet && !automatic) tellAlso(found, currentAccount())
    return !!found
  }
  if (twin(here)) return at
  const read = await readText(mail), subject = header(payload, 'Subject') ?? ''
  // Of the people we wrote to, the first one that someone reads.
  const person = known ?? others.find(p => !isMachine(p.address)) ?? others[0], codes = contact ? { sure: [], maybe: [] } : warmupCodes(subject, withoutQuote(read.text), person)
  if ((!original || (gone && staysOut(person.address))) && how.wanted !== 'person') {
    const why = whyNot(mail, person, !!contact, skipWords, read, how.wanted ? null : codes)
    if (why) {
      leaveOut({ mailbox: currentAccount(), gmailId: id, threadId: mail.threadId, rfcId: rfcMessageId, from: person.address, name: personName(person.name, person.address) || person.name, subject, at, sent, ...why, ...(why.why === 'warmup' && { codes: [...new Set([...codes.sure, ...codes.maybe, ...why.codes ?? []])] }) })
      if (why.why === 'warmup') await learnCodes(codes)
      return at
    }
  }
  const { files: parts, ...content } = await readContent(mail, read), files: FileRow[] = []
  let saved: ReturnType<typeof receiveMessage> = null
  // Nothing in here waits for anything, so nobody can look in between.
  try {
    if (twin(related(ids, mail.threadId, seenTo))) return at
    for (const f of parts) files.push(saveFile(f))
    saved = receiveMessage({
      channel: 'email', provider: 'gmail', providerId: refOf(id), threadId: mail.threadId, rfcMessageId, createdAt: at, direction: sent ? 'out' : 'in', contactId: contact?.id ?? gone?.id, mailboxId: currentAccount() === MAIN ? undefined : currentAccount(),
      from: from.address, name: saidPerson(person.address) ? saidName(how.name || person.name, person.address) : personName(person.name, person.address), to: sent ? person.address : to[0]?.address, subject: subject || '(no subject)',
      cc: [...to, ...cc].map(p => p.address).filter(a => a !== (sent ? person.address : to[0]?.address)).join(', ') || undefined,
      // Out-of-office replies are kept, but must not set off automations or an endless back and forth.
      history: quiet || automatic, automatic, bulk, answers: refs, files, ...content,
    })
  } finally { if (!saved) for (const f of files) deleteFile(f.id) }
  if (!saved) return at
  forgetLeftOut(currentAccount(), id)
  if (codes.maybe.length) await learnCodes(codes)
  // They answered something that is not here, such as what a colleague of theirs wrote first.
  if (!inThread.length && !how.thread && refs.length) await bringInThread(mail.threadId, saved.contactId, at)
  if (sent || quiet || automatic) return at
  if (labels.includes('UNREAD')) patchState({ unreadIds: [...state().unreadIds, id].slice(-300) })
  else markRead(id, state().unreadIds)
  return at
}
/** The emails that came before, so that a conversation between several people is here from its start. */
async function bringInThread(threadId: string, contactId: string, before: number) {
  const contact = findContact(contactId)
  if (!contact) return
  let found: { messages?: { id: string }[] }
  try { found = await call(`${urls.gmail}/threads/${threadId}?format=minimal`) } catch (err) {
    if (err instanceof GoogleError && err.code === 'gone') return
    throw err
  }
  for (const { id } of (found.messages ?? []).slice(-50)) await tryBringIn(id, { thread: { contact, before } })
}
/** The owner picked an email from the list of what was left out. */
export async function bringInPerson(gmailId: string, name: string) {
  await bringIn(gmailId, { wanted: 'person', name })
  const here = withDeleted(() => db.select({ conversationId: messages.conversationId, contactId: messages.contactId }).from(messages).where(byGmailId(gmailId)).get())
  // It was here already, with somebody who was deleted.
  if (here) { bringBack([here.contactId]); forgetLeftOut(currentAccount(), gmailId) }
  return here?.conversationId
}
/**
 * Read in Gmail, so take it off the unread count here. Only when it is still in that count: after it was read here, the
 * count is about what came later. `unreadIds` are the emails nobody has read yet.
 */
const markRead = (gmailId: string, unreadIds: string[]) => withDeleted(() => {
  const row = db.select({ conversationId: messages.conversationId, createdAt: messages.createdAt, place: sql<number>`${messages}.rowid` }).from(messages).where(byGmailId(gmailId)).get()
  if (!row) return
  const who = readerOf(currentAccount())
  // They have no count, only up to when they have read.
  if (who) { readBy(row.conversationId, who, row.createdAt); return changed('conversations') }
  const later = db.select({ n: count() }).from(messages).leftJoin(calls, eq(calls.messageId, messages.id)).where(and(
    eq(messages.conversationId, row.conversationId), eq(messages.direction, 'in'), gte(messages.createdAt, row.createdAt), sql`${messages}.rowid > ${row.place}`,
    or(eq(messages.channel, 'sms'), inArray(calls.status, ['missed', 'voicemail']), and(eq(messages.provider, 'gmail'), inArray(messages.providerId, unreadIds.map(refOf)))),
  )).get()!.n
  db.update(conversations).set({ unread: sql`${conversations.unread} - 1` }).where(and(eq(conversations.id, row.conversationId), gt(conversations.unread, later))).run()
  changed('conversations')
})

type Labels = { message: { id: string }; labelIds: string[] }[]
type HistoryPage = {
  historyId: string; nextPageToken?: string
  history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[]; messagesDeleted?: { message: { id: string } }[]; labelsAdded?: Labels; labelsRemoved?: Labels }[]
}
const GONE = 'Deleted in Gmail', SPAM = 'Marked as spam in Gmail'
/** `read`: read there, or marked as unread. `gone`: what became of one that is here, or null when it was put back. The last thing that happened counts. */
async function changesSince(start: string) {
  const ids = new Set<string>(), read = new Map<string, boolean>(), gone = new Map<string, string | null>()
  for (let pageToken: string | undefined = ''; pageToken !== undefined;) {
    const page: HistoryPage = await call(`${urls.gmail}/history?${new URLSearchParams([['startHistoryId', start], ['maxResults', '500'], ...['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved'].map(t => ['historyTypes', t]), ...(pageToken ? [['pageToken', pageToken]] : [])])}`)
    for (const h of page.history ?? []) {
      for (const { message } of h.messagesAdded ?? []) if (!message.labelIds?.some(l => SKIP.includes(l))) ids.add(message.id)
      for (const { message, labelIds } of h.labelsAdded ?? []) {
        if (labelIds.includes('SENT')) ids.add(message.id)
        if (labelIds.includes('UNREAD')) read.set(message.id, false)
        if (labelIds.includes('TRASH')) gone.set(message.id, GONE)
        else if (labelIds.includes('SPAM')) gone.set(message.id, SPAM)
      }
      for (const { message, labelIds } of h.labelsRemoved ?? []) {
        if (labelIds.includes('SPAM') || labelIds.includes('TRASH')) { ids.add(message.id); gone.set(message.id, null) }
        if (labelIds.includes('UNREAD')) read.set(message.id, true)
      }
      for (const { message } of h.messagesDeleted ?? []) gone.set(message.id, GONE)
    }
    pageToken = page.nextPageToken
  }
  return { ids: [...ids], read, gone }
}
async function search(q: string) {
  const ids: string[] = []
  for (let pageToken: string | undefined = ''; pageToken !== undefined;) {
    const page: { messages?: { id: string }[]; nextPageToken?: string } = await call(`${urls.gmail}/messages?${new URLSearchParams({ q, maxResults: '500', ...(pageToken && { pageToken }) })}`)
    ids.push(...(page.messages ?? []).map(m => m.id))
    pageToken = page.nextPageToken
  }
  return ids.reverse()
}
const seconds = (ms: number) => Math.floor(ms / 1000)
/** How often each email could not be read, by its ID here. */
const failures = new Map<string, number>()
/** One email that cannot be read must not hold up the rest, so it is skipped. Trouble with Google itself stops the round. */
async function tryBringIn(id: string, how?: How) {
  try { return await bringIn(id, how) } catch (err) {
    const tries = (failures.get(refOf(id)) ?? 0) + 1
    failures.set(refOf(id), tries)
    if (!isConnected() || (err instanceof GoogleError && err.code !== 'rejected' && !(err.code === 'dropped' && tries >= 5))) throw err
    console.error('[google mail] skipped a message:', (err as Error).message)
  }
}

/** The CRM keeps its copy of what was deleted in Gmail, and says so. */
function noteGone(gone: Map<string, string | null>) {
  let some = false
  for (const [id, note] of gone) if (db.update(messages).set({ error: note }).where(and(byGmailId(id), inArray(messages.status, ['received', 'sent', 'delivered']))).run().changes) some = true
  if (some) changed('messages')
}
/** Marked as unread in Gmail after it was read. */
function markUnread(id: string) {
  const row = db.select({ conversationId: messages.conversationId }).from(messages).where(and(byGmailId(id), eq(messages.direction, 'in'))).get()
  const who = readerOf(currentAccount())
  if (row && who) unreadFor(row.conversationId, who)
  else if (row) db.update(conversations).set({ unread: sql`${conversations.unread} + 1` }).where(eq(conversations.id, row.conversationId)).run()
  if (row) changed('conversations')
  return !!row
}
/** Which of these Gmail ids were read here, by whoever the mailbox belongs to. */
function readHere(ids: string[]) {
  const who = readerOf(currentAccount()), these = and(eq(messages.provider, 'gmail'), inArray(messages.providerId, ids.map(refOf)))
  if (!ids.length) return new Set<string | null>()
  return new Set((who ? db.select({ id: messages.providerId }).from(messages).innerJoin(conversationMarks, and(eq(conversationMarks.conversationId, messages.conversationId), eq(conversationMarks.memberId, who))).where(and(these, gte(conversationMarks.readAt, messages.createdAt)))
    : db.select({ id: messages.providerId }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(and(these, eq(conversations.unread, 0)))).all().map(r => r.id))
}
const relabel = (ids: string[], change: { addLabelIds?: string[]; removeLabelIds?: string[] }) => call(`${urls.gmail}/messages/batchModify`, { method: 'POST', body: { ids, ...change } })

/** Everything new since last time. The place is only moved forward once it is all in, so an interruption loses nothing. */
export async function syncMail(historyId: string) {
  const { historyId: last, mailCheckedAt } = state(), startedAt = Date.now()
  let ids: string[] = [], read = new Map<string, boolean>(), gone = new Map<string, string | null>()
  if (last !== historyId) {
    const changes = last ? await changesSince(last).catch(err => { if (err.code === 'gone') return null; throw err }) : null
    // Google only keeps its change list for about a week. After a longer break, go by date.
    if (changes) ({ ids, read, gone } = changes)
    else ids = await search(`after:${seconds(mailCheckedAt - 3_600_000)} -in:chats -in:drafts`)
  }
  for (const id of ids) await tryBringIn(id)
  for (const id of wronglyHeld()) { await tryBringIn(id, { wanted: 'cleared' }); forgetLeftOut(currentAccount(), id) }
  noteGone(gone)
  const before = state().unreadIds, left = before.filter(id => !read.get(id))
  // Newest first, so what came later is already taken off the count.
  for (const id of before.toReversed()) if (read.get(id)) markRead(id, left)
  const again = [...read].filter(([id, isRead]) => !isRead && !before.includes(id) && markUnread(id)).map(([id]) => id)
  const quiet = readHere(before), tell = before.filter(id => quiet.has(refOf(id)) && !read.get(id))
  if (tell.length) await relabel(tell, { removeLabelIds: ['UNREAD'] })
  // Marked as unread here, unless it was read again since.
  const { toUnread } = state(), calm = readHere(toUnread), mark = toUnread.filter(id => !calm.has(refOf(id)))
  if (mark.length) await relabel(mark, { addLabelIds: ['UNREAD'] })
  // Saved only when something moved, or now and then so a long break has a recent date to go by.
  if (last !== historyId || tell.length || toUnread.length || startedAt - mailCheckedAt > 600_000) {
    patchState({ historyId, mailCheckedAt: startedAt, toUnread: state().toUnread.filter(id => !toUnread.includes(id)), unreadIds: [...new Set([...state().unreadIds.filter(id => !read.get(id) && !tell.includes(id)), ...again, ...mark])].slice(-300) })
  }
}

function waitingForHistory() {
  if (!mailRules(currentAccount()).older) return []
  const [at, id] = state().historyDoneTo
  return db.select().from(contacts).where(and(sql`(${contacts.createdAt}, ${contacts.id}) > (${at}, ${id})`, eq(contacts.sample, false), isNotNull(contacts.email)))
    .orderBy(asc(contacts.createdAt), asc(contacts.id)).limit(15).all()
}
/** Older mail from everyone that is not all in yet: from before this mailbox was added, when that was asked for, and from the time until somebody said that everybody's comes in. */
function olderFromEveryone() {
  const { connectedAt, answeredAt, imported } = state(), { everyone, importDays: days } = mailRules(currentAccount()), until = Math.max(connectedAt, answeredAt)
  if (!everyone || (!days && until === connectedAt)) return null
  const from = imported && imported.days >= days ? imported.at : connectedAt - days * DAY
  return from < until ? { days, from, until } : null
}
export const historyPending = () => state().syncMail && (waitingForHistory().length > 0 || !!olderFromEveryone())
/** Brings in the last 90 days for the next few people, including anyone added to the CRM later. Slow on purpose, to stay inside Google's limits. */
export async function bringInHistory(stopped: () => boolean) {
  const { connectedAt } = state(), batch = waitingForHistory()
  if (!batch.length) return bringInEveryone(stopped)
  const since = Date.now() - HISTORY_DAYS * DAY
  // Mail that arrives after someone was added is new mail, and syncMail takes care of it.
  const isOld = (c: { createdAt: number }, at: number) => at < Math.max(connectedAt, c.createdAt)
  const until = Math.max(connectedAt, ...batch.map(c => c.createdAt))
  const addresses = batch.flatMap(c => [c.email!, ...c.additionalEmails]).filter(a => !isMine(a))
  if (addresses.length) {
    const ids = await search(`{${addresses.flatMap(a => [`from:${a}`, `to:${a}`, `cc:${a}`]).join(' ')}} after:${seconds(since)} before:${seconds(until) + 1} -in:chats -in:drafts`)
    for (const id of ids) {
      if (stopped()) return
      if (isStored(id)) continue
      await tryBringIn(id, { only: isOld })
      await sleep(timing.paceMs)
    }
  }
  const last = batch.at(-1)!
  patchState({ historyDoneTo: [last.createdAt, last.id] })
}

/** Older mail from people who are not here. They become contacts too, and nothing starts because of them. */
async function bringInEveryone(stopped: () => boolean) {
  const older = olderFromEveryone()
  if (!older) return
  const { days, from, until } = older, ids = await search(`after:${seconds(from)} before:${seconds(until) + 1} -in:chats -in:drafts`)
  for (const [i, id] of ids.entries()) {
    if (stopped()) return
    if (isStored(id)) continue
    const at = await runAs({ actor: 'sync', depth: 99 }, () => tryBringIn(id, { quiet: true }))
    if (at && i % 25 === 24) patchState({ imported: { days, at } })
    await sleep(timing.paceMs)
  }
  patchState({ imported: { days, at: until } })
}

/** Why an email that waited must not go out by itself any more. What happened while Google was away counts, as it would have before. */
function tooLate(m: Message): string | null {
  if (Date.now() - m.createdAt > MAX_WAIT) return 'This waited too long to go out by itself. Send it again if it still matters.'
  const w = m.workflowId ? findWorkflow(m.workflowId) : undefined
  if ((m.source === 'campaign' || w?.settings.stopOnResponse) && db.get<{ n: number }>(sql`select exists (select 1 from messages a where a.contact_id = ${m.contactId} and a.direction = 'in' and a.created_at > ${m.createdAt} and not exists (select 1 from email_events e where e.ref = 'message:' || a.id and e.type = 'auto_reply')) n`).n) return 'They replied before this could go out, so it was held back.'
  if (!m.workflowId) return null
  if (blockedAs(m.toAddress ?? '')) return 'They are on your never-email list now, so it was held back.'
  return m.runId && (getRun(m.runId)?.status ?? 'removed') === 'removed' ? 'The automation was over for them before this could go out, so it was held back.' : null
}
/** Sends the emails that were held back while Google could not be reached. */
export async function sendWaiting() {
  const held = db.select().from(messages).where(and(eq(messages.channel, 'email'), eq(messages.provider, 'gmail'), inThisMailbox(), eq(messages.status, 'failed'), inArray(messages.error, Object.values(WAITING)))).orderBy(asc(messages.createdAt)).all()
  for (const m of held) {
    const why = tooLate(m), w = m.workflowId ? findWorkflow(m.workflowId) : undefined
    if (why) db.update(messages).set({ error: why }).where(eq(messages.id, m.id)).run()
    // It goes on waiting while its automation is paused or keeps to hours that are not now.
    else if (w && (w.status === 'paused' || nextOpening(Date.now(), w.settings.window) > Date.now())) continue
    else await runAs(asWriter(m), () => retryMessage(m.id))
  }
  if (held.length) changed('messages')
}
