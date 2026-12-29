import { and, asc, desc, eq, exists, getTableColumns, inArray, isNotNull, isNull, lte, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { FIRST_ID } from '../../shared/team.ts'
import type { Channel, Conversation, ConversationView, MessageView } from '../../shared/types.ts'
import { agents, aiRuns, calls, contacts, conversationMarks, conversations, db, emailSends, files, mailboxes, messages, workflowPeople, workflowRuns, workflows } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { notFound } from '../lib/errors.ts'
import { markSeen, notify } from './activity.ts'
import { inAccount, isConnected, MAIN, patchState, state } from '../providers/google-auth.ts'
import { writings } from '../providers/twilio-transcripts.ts'
import { contactsById, findByAddress, getContact } from './contacts.ts'
import { alone, isHere, memberOf, whoseOnly } from './members.ts'
import { foundIn } from './search.ts'
import { writing } from './speaker.ts'
import { isStranger, leavingIds } from './strangers.ts'

export function ensureConversation(contactId: string): Conversation {
  const found = db.select().from(conversations).where(eq(conversations.contactId, contactId)).get()
  if (found) return found
  getContact(contactId)
  return db.insert(conversations).values({ contactId }).returning().get()
}

// ---- Read and put aside, for each person ----

/** What the first person has read and put aside stands in the conversation itself. The others have marks of their own. Null: the first person. */
const markOwner = (memberId: string | null | undefined) => (memberId && memberId !== FIRST_ID ? memberId : null)
/** `readAt` 0: marked as unread by hand. Whoever has no mark yet starts on the day they joined. */
const BY_HAND = 0
const since = (memberId: string) => { const p = memberOf(memberId); return p?.joinedAt ?? p?.createdAt ?? 0 }
/** `unread` and `snoozed_until` of a conversation, the way this person has them. */
function mine(memberId = currentActor().by): { unread: SQL<number>; snoozedUntil: SQL<number | null> } {
  const id = markOwner(memberId)
  if (!id) return { unread: sql<number>`${conversations.unread}`, snoozedUntil: sql<number | null>`${conversations.snoozedUntil}` }
  // Asked for once and not twice: this is counted for every conversation, each time something comes in.
  const mark = (column: SQL) => sql`(select ${column} from conversation_marks k where k.conversation_id = conversations.id and k.member_id = ${id})`, newer = (than: SQL) => sql`(conversations.status = 'open' and coalesce(conversations.last_inbound_at, 0) > ${than})`
  // Closed is for everybody, so nothing in there waits to be read.
  return { unread: sql<number>`coalesce(${mark(sql`k.read_at = ${BY_HAND} or ${newer(sql`k.read_at`)}`)}, ${newer(sql`${since(id)}`)})`, snoozedUntil: sql<number | null>`${mark(sql`k.snoozed_until`)}` }
}
function setMark(conversationId: string, memberId: string, patch: { readAt?: number; snoozedUntil?: number | null }) {
  db.insert(conversationMarks).values({ conversationId, memberId, readAt: Date.now(), ...patch }).onConflictDoUpdate({ target: [conversationMarks.memberId, conversationMarks.conversationId], set: patch }).run()
}
/** Somebody has read it, here or in their mail app. `upTo`: only what came until then. */
export function readBy(conversationId: string, memberId: string | null, upTo = Date.now()) {
  const id = markOwner(memberId)
  if (!id) db.update(conversations).set({ unread: 0 }).where(eq(conversations.id, conversationId)).run()
  else setMark(conversationId, id, { readAt: Math.max(upTo, db.select({ at: conversationMarks.readAt }).from(conversationMarks).where(and(eq(conversationMarks.conversationId, conversationId), eq(conversationMarks.memberId, id))).get()?.at ?? 0) })
}
/** These contacts are somebody else's from now on. What the one before has read or put aside is so for them too, and what still waits is new for them. */
export function readLike(from: string, to: string, contactIds: string[]) {
  const these = sql`contact_id in (select value from json_each(${JSON.stringify(contactIds)}))`, read = sql`coalesce((select k.read_at from conversation_marks k where k.conversation_id = conversations.id and k.member_id = ${from}), ${since(from)})`, aside = sql`(select k.snoozed_until from conversation_marks k where k.conversation_id = conversations.id and k.member_id = ${from})`
  if (!markOwner(to)) return void db.run(sql`update conversations set unread = iif(status <> 'open' or ${read} <> ${BY_HAND} and ${read} >= coalesce(last_inbound_at, 0), 0, max(unread, 1)), snoozed_until = coalesce(snoozed_until, ${aside}) where ${these} and last_inbound_at is not null`)
  db.run(sql`insert into conversation_marks (conversation_id, member_id, read_at, snoozed_until) select id, ${to}, ${read}, ${aside} from conversations where ${these}
    on conflict (member_id, conversation_id) do update set read_at = iif(min(conversation_marks.read_at, excluded.read_at) = ${BY_HAND}, ${BY_HAND}, max(conversation_marks.read_at, excluded.read_at)), snoozed_until = coalesce(conversation_marks.snoozed_until, excluded.snoozed_until)`)
}
export const unreadFor = (conversationId: string, memberId: string) => setMark(conversationId, memberId, { readAt: BY_HAND })
/** They wrote again: new for everybody, and back for whoever put it aside. An email can come in long after it was written. */
export const newsFor = (conversationId: string, at: number) => { db.update(conversationMarks).set({ readAt: sql`min(${conversationMarks.readAt}, ${at - 1})`, snoozedUntil: null }).where(eq(conversationMarks.conversationId, conversationId)).run() }

/** When you or an AI agent last answered. A workflow's automatic reply does not count unless you said yes to it, and neither does a call nobody picked up or what went to many at once. */
const answeredAt = sql`coalesce((select max(m.created_at) from messages m left join calls c on c.message_id = m.id where m.conversation_id = conversations.id
  and (c.status = 'completed' or (m.direction = 'out' and m.channel in ('sms', 'email') and (m.source <> 'workflow' or m.id in (select id from approvals)) and coalesce(m.run_id, '') not like 'many:%' and m.status in ('sending', 'sent', 'delivered')))), 0)`
/** They wrote last. Asking not to be emailed again waits for no answer, just as STOP by text does not. */
const waits = sql`(${conversations.lastInboundAt} > ${answeredAt} and not exists (select 1 from messages m join email_events e on e.ref = 'unsubscribe:' || m.id where m.conversation_id = conversations.id and m.created_at = ${conversations.lastInboundAt}))`
/** The first thing nobody has answered yet. */
const waitingSince = sql<number>`(select min(m.created_at) from messages m where m.conversation_id = conversations.id and m.direction = 'in' and m.channel <> 'comment' and m.created_at > ${answeredAt})`
const latest = sql<number | null>`nullif(max(coalesce(${conversations.lastMessageAt}, 0), coalesce(${conversations.lastOutboundAt}, 0)), 0)`
const VIEWS = ['open', 'unread', 'needs_reply', 'starred', 'snoozed', 'closed', 'all'] as const
export type ConversationViewName = (typeof VIEWS)[number]
function inView(view: ConversationViewName) {
  // The same for ten seconds, so that several open tabs ask the same question. What was snoozed comes back by itself in any case (wakeSnoozed).
  const now = Math.ceil(Date.now() / 10_000) * 10_000, { unread, snoozedUntil } = mine()
  const open = and(eq(conversations.status, 'open'), sql`coalesce(${snoozedUntil}, 0) <= ${now}`), written = isNotNull(conversations.lastMessageAt)
  return {
    open: and(written, open), unread: and(sql`${unread} > 0`, open), needs_reply: and(written, open, waits), starred: eq(conversations.starred, true),
    snoozed: and(written, eq(conversations.status, 'open'), sql`${snoozedUntil} > ${now}`), closed: and(written, eq(conversations.status, 'closed')), all: sql`${latest} is not null`,
  }[view]
}
/** People of an automation that emails a list. */
const ofLists = sql`json_type(${workflows.settings}, '$.sending') = 'object'`
/** The email campaign each of these people answered last. */
function answeredCampaigns(contactIds: string[]) {
  const rows = contactIds.length ? db.select({ contactId: workflowPeople.contactId, personId: workflowPeople.id, interest: workflowPeople.interest, id: workflows.id, name: workflows.name }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId)).where(and(inArray(workflowPeople.contactId, contactIds), isNotNull(workflowPeople.lastAnswerAt), ofLists)).orderBy(asc(workflowPeople.lastAnswerAt)).all() : []
  return new Map(rows.map(({ contactId, ...campaign }) => [contactId, campaign]))
}
/** The channel `campaign` is everyone who answered an email campaign. */
export type ConversationQuery = { view?: ConversationViewName; channel?: Channel | 'campaign'; /** Only people who texted or called with this one of your phone numbers. */ number?: string; /** The connected mailbox its emails came in to or went out from. */ mailbox?: string; search?: string; limit?: number; /** Whose contacts. */ who?: string; /** Id of a tag they have. */ tag?: string; follower?: string; mention?: string; direction?: 'in' | 'out'; outbound?: 'hand' | 'auto'; call?: 'answered' | 'missed' | 'voicemail' | 'no_answer' | 'busy' | 'failed' }
const whoseContacts = (who?: string) => { const only = whoseOnly(contacts.assignedId, who); return only && sql`exists (select 1 from ${contacts} where ${contacts.id} = ${conversations.contactId} and ${only})` }
const memberId = (id: string) => (id === 'me' ? currentActor().by ?? FIRST_ID : id)
const followedBy = (follower: string) => sql`${conversations.contactId} in (select contact_id from contact_followers where member_id = ${memberId(follower)})`
const naming = (mention: string) => sql`(${conversations.id} in (select conversation_id from messages where instr(mention_ids, ${memberId(mention)})) or ${conversations.contactId} in (select contact_id from notes where instr(mention_ids, ${memberId(mention)})))`
const OUTBOUND = new Map([['hand', sql`in ('me', 'sync')`], ['auto', sql`not in ('me', 'sync')`]])
const sentBy = (how: string) => OUTBOUND.has(how) ? sql`(select m.source from messages m where m.conversation_id = conversations.id and m.direction = 'out' and m.channel in ('sms', 'email') and m.status <> 'scheduled' order by m.created_at desc, m.rowid desc limit 1) ${OUTBOUND.get(how)}` : undefined
const CALLS = new Map([
  ['answered', sql`c.status = 'completed'`], ['missed', sql`c.direction = 'in' and c.status in ('missed', 'no_answer', 'busy', 'canceled')`], ['voicemail', sql`c.status = 'voicemail'`],
  ['no_answer', sql`c.direction = 'out' and c.status in ('no_answer', 'canceled')`], ['busy', sql`c.direction = 'out' and c.status = 'busy'`], ['failed', sql`c.status = 'failed'`],
])
const lastCall = (how: string) => CALLS.has(how) ? sql`(select ${CALLS.get(how)} from calls c where c.contact_id = conversations.contact_id order by c.started_at desc, c.rowid desc limit 1)` : undefined
const withTag = (tag?: string) => (tag ? sql`${conversations.contactId} in (select contact_id from contact_tags where tag_id = ${tag})` : undefined)
/** People the owner just said are not contacts are only here until Undo is over. */
const staying = () => { const ids = leavingIds(); return ids.length ? notInArray(conversations.contactId, ids) : undefined }
const through = (mailbox: string) => exists(db.select({ one: sql`1` }).from(messages).where(and(eq(messages.conversationId, conversations.id), eq(messages.provider, 'gmail'), eq(sql`coalesce(${messages.mailboxId}, ${MAIN})`, mailbox))))
const withNumber = (number: string) => sql`${conversations.id} in (select conversation_id from ${messages} where channel = 'sms' and provider = 'twilio' and ${number} in (from_address, to_address) union select m.conversation_id from ${calls} c join ${messages} m on m.id = c.message_id where ${number} in (c.from_number, c.to_number))`
/** What was said in it, or who it is with: name, company, address or number, also as people write it. */
function mentions(typed: string) {
  const text = typed.toLowerCase(), digits = /^[\d\s()+.-]+$/.test(text) ? text.replace(/\D/g, '') : ''
  return sql`(${conversations.id} in (select conversation_id from messages where instr(lower(body), ${text}) > 0 or instr(lower(coalesce(subject, '')), ${text}) > 0)
    or ${conversations.contactId} in (select c.id from contacts c left join companies co on co.id = c.company_id where ${foundIn(sql`c.first_name || ' ' || c.last_name || ' ' || coalesce(c.email, '') || ' ' || c.additional_emails || ' ' || coalesce(c.phone, '') || ' ' || coalesce(co.name, '')`, text)}
      ${digits.length >= 3 ? sql`or instr(coalesce(c.phone, '') || ' ' || c.additional_phones, ${digits}) > 0` : sql``}))`
}
export function listConversations(q: ConversationQuery = {}): ConversationView[] {
  const last = (what: SQL) => sql<number>`coalesce((select ${what} from messages m left join email_sends s on s.message_id = m.id where m.conversation_id = conversations.id and m.channel <> 'comment' and m.status <> 'scheduled' order by m.created_at desc, m.rowid desc limit 1), 0)`
  // Whose words the last ones were. What an automation or an agent sent is nobody's.
  const lastMemberId = sql<string | null>`iif(last_direction = 'out', (select iif(m.source in ('me', 'sync'), coalesce(m.member_id, ${FIRST_ID}), null) from messages m where m.conversation_id = conversations.id and m.direction = 'out' and m.channel <> 'comment' and m.status <> 'scheduled' order by m.created_at desc, m.rowid desc limit 1), null)`
  const typed = q.search?.trim(), view = q.view ?? 'open'
  const at = view === 'all' || view === 'starred' ? latest : view === 'unread' ? sql<number | null>`coalesce(${conversations.lastMessageAt}, ${conversations.lastOutboundAt})` : conversations.lastMessageAt
  const rows = db.select({ conversation: { ...getTableColumns(conversations), ...mine(), lastMessageAt: at }, lastFailed: last(sql`m.status = 'failed'`), lastOpened: last(sql`s.opened_at is not null`), ...(view === 'needs_reply' && { waitingSince }), ...(!alone() && { lastMemberId }) }).from(conversations).where(and(inView(view), q.channel === 'campaign' ? inArray(conversations.contactId, db.select({ id: workflowPeople.contactId }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId)).where(and(isNotNull(workflowPeople.lastAnswerAt), ofLists))) : q.channel ? eq(conversations.lastChannel, q.channel) : undefined, q.number ? withNumber(q.number) : undefined, q.mailbox ? through(q.mailbox) : undefined, typed ? mentions(typed) : undefined, withTag(q.tag), q.direction === 'in' || q.direction === 'out' ? eq(conversations.lastDirection, q.direction) : undefined, q.outbound ? sentBy(q.outbound) : undefined, q.call ? lastCall(q.call) : undefined, q.follower ? followedBy(q.follower) : undefined, q.mention ? naming(q.mention) : undefined, q.follower || q.mention ? undefined : whoseContacts(q.who), staying()))
    // Whoever has waited longest comes first, as on Home.
    .orderBy(view === 'needs_reply' ? asc(waitingSince) : desc(at)).limit(q.limit ?? 200).all()
  const people = contactsById(rows.map(r => r.conversation.contactId)), answered = answeredCampaigns([...people.keys()])
  return rows.map(({ conversation: c, lastFailed, lastOpened, ...more }) => ({ ...c, ...more, lastFailed: !!lastFailed, lastOpened: !!lastOpened, contact: people.get(c.contactId)!, campaign: answered.get(c.contactId) }))
}
export function getConversation(id: string): ConversationView {
  const row = db.select({ conversation: { ...getTableColumns(conversations), ...mine() }, waiting: sql<number>`coalesce(${waits}, 0)` }).from(conversations).where(eq(conversations.id, id)).get()
  if (!row) throw notFound('Conversation')
  const contact = getContact(row.conversation.contactId)
  return { ...row.conversation, waiting: !!row.waiting, contact, campaign: answeredCampaigns([contact.id]).get(contact.id), stranger: isStranger(contact) }
}
/** How many conversations each inbox view holds. `mail`: some of it is email that came in from a connected mailbox, and not only made-up ones. */
export function countConversations(who?: string): Record<ConversationViewName, number> & { mail: boolean } {
  const columns = Object.fromEntries(VIEWS.map(v => [v, sql<number>`coalesce(sum(${inView(v)}), 0)`])) as Record<ConversationViewName, ReturnType<typeof sql<number>>>
  const mail = !!db.select({ id: messages.id }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(and(eq(messages.provider, 'gmail'), eq(messages.direction, 'in'), whoseContacts(who))).limit(1).get()
  return { ...db.select(columns).from(conversations).where(and(whoseContacts(who), staying())).get()!, mail }
}
export const unreadCount = (who?: string) => db.select({ n: sql<number>`count(*)` }).from(conversations).where(and(inView('unread'), whoseContacts(who), staying())).get()!.n

export function updateConversation(id: string, patch: Partial<Pick<Conversation, 'status' | 'starred' | 'snoozedUntil' | 'unread'>>) {
  const before = db.select().from(conversations).where(eq(conversations.id, id)).get()
  if (!before) throw notFound('Conversation')
  // Closing something means it is dealt with, and snoozing it means it is not.
  const { unread, snoozedUntil, ...forAll } = { ...(patch.status === 'closed' ? { unread: 0, snoozedUntil: null } : patch.snoozedUntil ? { status: 'open' as const } : {}), ...patch }
  // An automation puts it in front of whoever the contact belongs to.
  const person = alone() ? null : writing() ?? memberOf(getContact(before.contactId).assignedId), who = markOwner(person && isHere(person) ? person.id : null), was = asSeenBy(id, who)
  const own = { ...(unread !== undefined && { unread }), ...(snoozedUntil !== undefined && { snoozedUntil }) }, all = who ? forAll : { ...forAll, ...own }
  if (Object.keys(all).length) db.update(conversations).set(all).where(eq(conversations.id, id)).run()
  if (who && Object.keys(own).length) setMark(id, who, { ...(unread !== undefined && { readAt: unread ? BY_HAND : Date.now() }), ...(snoozedUntil !== undefined && { snoozedUntil }) })
  const row = asSeenBy(id, who)
  if (!row.unread) markSeen(`/conversations/${id}`)
  else if (!was.unread) unreadInGmail(id, who)
  changed('conversations')
  return row
}
const asSeenBy = (id: string, who: string | null) => db.select({ ...getTableColumns(conversations), ...mine(who) }).from(conversations).where(eq(conversations.id, id)).get()!

/** Marked as unread here, so the last email they sent becomes unread in Gmail too, unless a text or a call came after it. Only in one's own mailbox. */
function unreadInGmail(id: string, who: string | null) {
  const last = db.select().from(messages).where(and(eq(messages.conversationId, id), eq(messages.direction, 'in'))).orderBy(desc(messages.createdAt), desc(sql`${messages}.rowid`)).limit(1).get()
  if (last?.provider !== 'gmail' || !last.providerId || readerOf(last.mailboxId) !== who) return
  const gmailId = last.providerId.split('/').at(-1)!
  inAccount(last.mailboxId ?? MAIN, () => { if (isConnected() && !state().unreadIds.includes(gmailId)) patchState({ toUnread: [...new Set([...state().toUnread, gmailId])].slice(-50) }) })
}
/** Whose reading counts for a mailbox: its person's, and for the team's the first one's. Null: the first person. */
export const readerOf = (mailboxId: string | null) => markOwner(db.select({ id: mailboxes.memberId }).from(mailboxes).where(eq(mailboxes.id, mailboxId ?? MAIN)).get()?.id)

/** Brings back conversations whose snooze is over, marked unread so they are noticed. */
export function wakeSnoozed() {
  const now = Date.now(), ids = db.select({ id: conversations.id }).from(conversations).where(lte(conversations.snoozedUntil, now)).all().map(c => c.id)
  const due = ids.length ? db.update(conversations).set({ snoozedUntil: null, unread: sql`max(${conversations.unread}, 1)` }).where(inArray(conversations.id, ids)).returning().all() : []
  const theirs = db.select({ who: conversationMarks.memberId, conversation: conversations }).from(conversationMarks).innerJoin(conversations, eq(conversations.id, conversationMarks.conversationId)).where(lte(conversationMarks.snoozedUntil, now)).all()
  for (const { who, conversation } of theirs) setMark(conversation.id, who, { readAt: BY_HAND, snoozedUntil: null })
  for (const { who, conversation: c } of [...due.map(conversation => ({ who: FIRST_ID, conversation })), ...theirs]) notify(`${getContact(c.contactId).name} is back in your inbox`, { body: c.lastPreview ?? undefined, link: `/conversations/${c.id}`, to: [who], kind: 'message', about: c.contactId })
  if (due.length || theirs.length) changed('conversations')
}

/** The workflow or agent behind each run, by run id. */
function senders(runIds: string[]) {
  if (!runIds.length) return new Map<string, MessageView['sentBy']>()
  const flows = db.select({ run: workflowRuns.id, id: workflows.id, name: workflows.name }).from(workflowRuns).innerJoin(workflows, eq(workflows.id, workflowRuns.workflowId)).where(inArray(workflowRuns.id, runIds)).all()
  const bots = db.select({ run: aiRuns.id, kind: aiRuns.kind, id: agents.id, name: agents.name }).from(aiRuns).leftJoin(agents, eq(agents.id, aiRuns.agentId)).where(inArray(aiRuns.id, runIds)).all()
  return new Map<string, MessageView['sentBy']>([
    ...flows.map(f => [f.run, { name: f.name, link: `/workflows/${f.id}?tab=people&run=${f.run}` }] as const),
    ...bots.map(b => [b.run, b.name ? { name: b.name, link: `/agents/${b.id}?tab=runs&run=${b.run}` } : b.kind === 'assistant' ? { name: 'Ask AI', link: null } : undefined] as const),
  ])
}
/** `contactId`: whose conversation it is. An email that somebody else wrote, such as a colleague of theirs, says who. */
export function withDetails(rows: (typeof messages.$inferSelect)[], contactId?: string): MessageView[] {
  const ids = rows.map(r => r.id)
  if (!ids.length) return []
  const writing = rows.some(r => r.channel === 'call') ? writings() : {}
  const callRows = new Map(db.select().from(calls).where(inArray(calls.messageId, ids)).all().map(c => [c.messageId, { ...c, ...(writing[c.id] && { writing: writing[c.id] }) }]))
  const fileRows = db.select().from(files).where(inArray(files.messageId, ids)).all()
  const opened = new Map(db.select({ id: emailSends.messageId, at: emailSends.openedAt }).from(emailSends).where(inArray(emailSends.messageId, ids)).all().map(s => [s.id, s.at]))
  const by = senders(rows.flatMap(r => r.runId ?? []))
  const about = contactId && rows.some(r => r.channel === 'email') ? getContact(contactId) : null, theirs = about && [about.email, ...about.additionalEmails], names = new Map<string, MessageView['writer']>()
  const writer = (m: (typeof rows)[number]) => {
    const other = m.channel === 'email' && (m.direction === 'in' ? m.fromAddress : m.contactId === contactId ? null : m.toAddress)
    if (!theirs || !other || theirs.includes(other)) return
    if (!names.has(other)) { const known = findByAddress({ email: other }); names.set(other, { name: known?.name ?? other, contactId: known?.id ?? null }) }
    return names.get(other)
  }
  return rows.map(m => ({ ...m, call: callRows.get(m.id) ?? null, files: fileRows.filter(f => f.messageId === m.id), openedAt: opened.get(m.id), sentBy: by.get(m.runId ?? ''), writer: writer(m) }))
}
/** Emails that others here wrote or got in the same threads as this person. Each is kept with one of them, and seen with all. */
function sameThreads(contactId: string) {
  const mail = db.select({ box: messages.mailboxId, thread: messages.threadId, from: messages.fromAddress, to: messages.toAddress, cc: messages.cc }).from(messages).where(and(eq(messages.contactId, contactId), eq(messages.provider, 'gmail'), isNotNull(messages.threadId))).all()
  const addresses = new Set(mail.flatMap(m => [m.from, m.to, ...(m.cc?.split(', ') ?? [])]).filter(a => a != null))
  const others = [...new Set([...addresses].slice(0, 300).map(email => findByAddress({ email })?.id).filter(id => id != null && id !== contactId))] as string[]
  if (!others.length) return []
  const threads = new Set(mail.map(m => `${m.box}/${m.thread}`))
  return db.select({ id: messages.id, box: messages.mailboxId, thread: messages.threadId }).from(messages).where(and(inArray(messages.contactId, others), eq(messages.provider, 'gmail'), isNotNull(messages.threadId))).all().filter(m => threads.has(`${m.box}/${m.thread}`)).map(m => m.id)
}
/** Oldest first. `before` pages back through history. `threads` adds what others wrote in the email threads this person is in, for people to read. AI and automations only go by what this person got and wrote. */
export function listMessages(q: { conversationId?: string; contactId?: string; before?: number; limit?: number; threads?: boolean }): MessageView[] {
  const others = q.threads && q.contactId ? sameThreads(q.contactId) : []
  const rows = db.select().from(messages).where(and(
    q.conversationId ? eq(messages.conversationId, q.conversationId) : undefined, q.contactId ? or(eq(messages.contactId, q.contactId), others.length ? inArray(messages.id, others) : undefined) : undefined,
    q.before ? sql`${messages.createdAt} < ${q.before}` : undefined,
  )).orderBy(desc(messages.createdAt), desc(sql`${messages}.rowid`)).limit(q.limit ?? 60).all()
  // Synced messages can share a timestamp. Keep them on one page, or paging by time would skip some.
  const oldest = rows.at(-1)
  if (oldest && rows.length === (q.limit ?? 60)) rows.push(...db.select().from(messages).where(and(or(eq(messages.conversationId, oldest.conversationId), others.length ? inArray(messages.id, others) : undefined), eq(messages.createdAt, oldest.createdAt), notInArray(messages.id, rows.map(r => r.id)))).orderBy(desc(sql`${messages}.rowid`)).all())
  return withDetails(rows.reverse(), q.contactId)
}
export function getMessage(id: string): MessageView {
  const row = db.select().from(messages).where(eq(messages.id, id)).get()
  if (!row) throw notFound('Message')
  return withDetails([row])[0]
}
/** Messages waiting to go out, soonest first. */
/** Without a contact, messages to many people are left out: those are in listMany (many.ts). */
export function listScheduled(contactId?: string): (MessageView & { contactName: string })[] {
  const rows = withDetails(db.select().from(messages).where(and(eq(messages.status, 'scheduled'), contactId ? eq(messages.contactId, contactId) : sql`coalesce(${messages.runId}, '') not like 'many:%'`)).orderBy(asc(messages.scheduledAt)).all())
  const people = contactsById([...new Set(rows.map(r => r.contactId))])
  return rows.map(r => ({ ...r, contactName: people.get(r.contactId)!.name }))
}
