import { randomBytes } from 'node:crypto'
import { and, desc, eq, gt, gte, inArray, isNull, lte, notExists, sql } from 'drizzle-orm'
import { resultId } from '../../shared/calls.ts'
import type { EmailEvent, EmailSend } from '../../shared/campaigns.ts'
import type { Call, Message } from '../../shared/types.ts'
import { db, emailEvents, emailSends, forgotten, messages, withDeleted, workflowPeople, workflowRuns } from '../db/index.ts'
import { changed, emit, type EventType } from '../lib/bus.ts'
import { block } from './never-email.ts'

/** Where an email comes from and how it should be watched. Kept in email_sends from the moment it is written. */
export type EmailOrigin = Partial<Pick<EmailSend, 'workflowId' | 'runId' | 'stepId' | 'variantId' | 'paced' | 'tracksOpens' | 'tracksClicks'>>

const row = (messageId: string) => db.select().from(emailSends).where(eq(emailSends.messageId, messageId)).get()

/** Called when an email is written. It only counts once `noteSent` says it went out, so until then sentAt is 0. */
export function rememberOrigin(m: Pick<Message, 'id' | 'contactId' | 'mailboxId' | 'runId' | 'source' | 'memberId'>, origin: EmailOrigin = {}) {
  const run = (m.source === 'workflow' || m.source === 'campaign') && m.runId ? db.select().from(workflowRuns).where(eq(workflowRuns.id, m.runId)).get() : undefined
  db.insert(emailSends).values({ messageId: m.id, token: randomBytes(12).toString('base64url'), contactId: m.contactId, mailboxId: m.mailboxId ?? 'main', memberId: m.memberId, workflowId: run?.workflowId, runId: run?.id, stepId: run?.stepId, ...origin, sentAt: 0 }).onConflictDoNothing().run()
}
/** It went out. Only the first time counts, however often it was tried or found again. From now on this person hears from that mailbox in this automation. */
export function noteSent(messageId: string, practice: boolean, at = Date.now()) {
  const send = db.update(emailSends).set({ sentAt: at, practice }).where(and(eq(emailSends.messageId, messageId), eq(emailSends.sentAt, 0))).returning().get()
  if (!send) return
  const { workflowId, contactId, runId, stepId, mailboxId } = send
  const person = workflowId && contactId ? withDeleted(() => db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, workflowId), eq(workflowPeople.contactId, contactId))).get()) : undefined
  if (person) {
    db.update(workflowPeople).set({ mailboxId, mailboxAt: person.mailboxId === mailboxId ? person.mailboxAt ?? at : at, firstEmailAt: person.firstEmailAt ?? at, lastEmailAt: Math.max(person.lastEmailAt ?? 0, at) }).where(eq(workflowPeople.id, person.id)).run()
    if (!person.firstEmailAt) emit('campaign.started', { contactId, messageId, data: { workflowId, personId: person.id, runId, stepId } })
  }
  changed('workflows', 'emails', 'mailboxes')
}
/** Drafts and planned emails that were thrown away never went out, so nothing is kept about them. */
export const forgetUnsent = (messageIds: string[]) => { if (messageIds.length) db.delete(emailSends).where(and(inArray(emailSends.messageId, messageIds), eq(emailSends.sentAt, 0), isNull(emailSends.bouncedAt))).run() }
/** The same for those that went away with their contact. Runs at the start. */
export const sweepUnsent = () => { db.delete(emailSends).where(and(eq(emailSends.sentAt, 0), notExists(db.select({ one: sql`1` }).from(messages).where(eq(messages.id, emailSends.messageId))))).run() }

const COLUMN = { open: 'openedAt', click: 'clickedAt', reply: 'repliedAt', auto_reply: 'autoRepliedAt', bounce: 'bouncedAt', unsubscribe: 'unsubscribedAt' } as const
const EVENT: Record<EmailEvent['type'], EventType> = { open: 'email.opened', click: 'email.clicked', reply: 'email.replied', auto_reply: 'email.replied', bounce: 'email.bounced', unsubscribe: 'email.unsubscribed' }
/**
 * The one place anything that happens to a sent email is written down. `ref` makes sure the same thing is never counted twice.
 * `hard`: a bounce that will not get better, because the address does not work. `quiet`: an answer nothing else will hear of, because it was filed as
 * older mail or came with the marks of a newsletter.
 */
export function noteEvent(messageId: string, e: { type: EmailEvent['type']; at?: number; machine?: boolean; url?: string; detail?: string; hard?: boolean; ref?: string; replyId?: string; quiet?: boolean }) {
  db.transaction(() => {
    const send = row(messageId), at = e.at ?? Date.now()
    if (!send) return
    const ref = e.ref ?? (e.at ? [e.type, messageId, e.at, e.url].join(':') : undefined)
    if (!db.insert(emailEvents).values({ messageId, type: e.type, at, machine: !!e.machine, url: e.url, detail: e.detail, ref }).onConflictDoNothing().run().changes) return
    // Nothing happens to an email that never left, so this is proof that it did, even if Google went quiet while it was sent.
    if (!send.sentAt) noteSent(messageId, send.practice, Math.min(at, withDeleted(() => db.select({ at: messages.createdAt }).from(messages).where(eq(messages.id, messageId)).get())?.at ?? at))
    if (e.machine) return
    const column = COLUMN[e.type], first = send[column] == null
    if (first || at < send[column]!) db.update(emailSends).set({ [column]: at }).where(eq(emailSends.messageId, messageId)).run()
    // In the same breath, so that closing the CRM right now cannot lose it. Everything else about it follows from the event.
    if (e.type === 'unsubscribe') { const to = sentTo(messageId); if (to) block([to], 'unsubscribed') }
    changed('workflows', 'emails', 'mailboxes', ...(first && e.type === 'open' ? ['messages', 'conversations'] : []))
    if (first || e.type === 'reply' || e.type === 'auto_reply') emit(EVENT[e.type], { contactId: send.contactId, messageId: e.replyId ?? messageId, data: { sendId: messageId, first, automatic: e.type === 'auto_reply', url: e.url, detail: e.detail, hard: e.hard, quiet: e.quiet, workflowId: send.workflowId, runId: send.runId, stepId: send.stepId, variantId: send.variantId } })
  })
}

/** Where an email went. Of a contact that was deleted since, only that is kept. */
export const sentTo = (messageId: string) => withDeleted(() => db.select({ to: messages.toAddress }).from(messages).where(eq(messages.id, messageId)).get())?.to ?? db.get<{ to: string } | undefined>(sql`select substr(sid, ${`mail:${messageId}:`.length + 1}) "to" from ${forgotten} where sid like ${`mail:${messageId}:%`}`)?.to
/** Called before contacts are deleted: whoever unsubscribes from an email they still have must stay out, also when the next file brings them in again. */
export const keepAddresses = (contactId: string) => { db.run(sql`insert or ignore into ${forgotten} select 'mail:' || s.message_id || ':' || m.to_address from email_sends s join messages m on m.id = s.message_id where s.contact_id = ${contactId} and (s.workflow_id is not null or m.run_id like 'many:%') and s.sent_at > 0 and not s.practice and m.to_address is not null`) }

const RECENT = 30 * 86_400_000
/**
 * The email this message answers: the one it names (`answers`, closest first), else the last one we sent in that thread, else the
 * last one that person got. `loose` off leaves out that last guess.
 */
export function answeredBy(m: Pick<Message, 'contactId' | 'threadId' | 'createdAt'> & Partial<Pick<Message, 'mailboxId' | 'simulated'>>, answers: string[] = [], loose = true): EmailSend | undefined {
  const newest = [desc(emailSends.sentAt), desc(sql`${emailSends}.rowid`)]
  const named = answers.length ? db.select({ id: messages.rfcMessageId, send: emailSends }).from(messages).leftJoin(emailSends, eq(emailSends.messageId, messages.id)).where(and(eq(messages.direction, 'out'), inArray(messages.rfcMessageId, answers))).all() : []
  // It names an email you wrote in Gmail yourself, so it is not about one of ours.
  if (named.length) return answers.map(a => named.find(n => n.id === a)?.send).find(s => s) ?? undefined
  const inThread = m.threadId ? db.select({ send: emailSends }).from(emailSends).innerJoin(messages, eq(messages.id, emailSends.messageId))
    .where(and(eq(messages.threadId, m.threadId), eq(sql`coalesce(${messages.mailboxId}, 'main')`, m.mailboxId ?? 'main'), gt(emailSends.sentAt, 0), lte(emailSends.sentAt, m.createdAt + 60_000))).orderBy(...newest).limit(1).get()?.send : undefined
  return inThread ?? (loose ? db.select().from(emailSends).where(and(eq(emailSends.contactId, m.contactId), eq(emailSends.practice, !!m.simulated), gte(emailSends.sentAt, m.createdAt - RECENT), lte(emailSends.sentAt, m.createdAt))).orderBy(...newest).limit(1).get() : undefined)
}
/** Called for every email that comes in from someone we wrote to. A newsletter only counts when it names one of our emails. Returns the email it answers. */
export function noteReply(m: Message, automatic: boolean, answers: string[] = [], bulk = false, history = false): EmailSend | undefined {
  const send = answeredBy(m, answers, automatic || !bulk)
  if (send) noteEvent(send.messageId, { type: automatic ? 'auto_reply' : 'reply', at: m.createdAt, ref: `message:${m.id}`, replyId: m.id, quiet: bulk || history })
  return send
}

const HOUR = 3_600_000
/**
 * Writes down that someone got in touch because of an automation. An email belongs to the one it answers. A text or a call belongs to whoever texted
 * them last, or else emailed them last, in the 30 days before, and to nobody when that was the owner. A call the owner made counts for the call task
 * it was for. What the owner only played counts for what was only played, and the other way round. Called in the same breath as the message or call is stored.
 */
export function noteAnswer(m: Pick<Message, 'contactId' | 'channel' | 'createdAt' | 'simulated'>, send?: EmailSend, call?: Pick<Call, 'direction' | 'status' | 'startedAt' | 'outcome'>) {
  // A colleague's answer belongs to whoever got the email, as it does in the email numbers.
  const at = call?.startedAt ?? m.createdAt, contactId = send?.contactId ?? m.contactId, played = Number(send?.practice ?? m.simulated), last = (found: { id: string | null } | undefined) => found?.id
  let workflowId: string | null | undefined
  if (m.channel === 'email') workflowId = send?.workflowId
  else if (call?.direction === 'out') {
    // A machine that picked up is nobody, once you said so.
    if (call.status !== 'completed' || resultId(call.outcome) === 'no_answer') return
    workflowId = last(db.get(sql`select workflow_id id from tasks where contact_id = ${contactId} and type = 'call' and workflow_id is not null and created_at <= ${at} and (completed_at is null or completed_at >= ${at - HOUR}) order by created_at desc, rowid desc limit 1`))
  } else {
    const text = db.get<{ id: string | null } | undefined>(sql`select workflow_id id from messages where contact_id = ${contactId} and channel = 'sms' and direction = 'out' and status in ('sent', 'delivered') and simulated = ${played} and created_at <= ${at} and created_at > ${at - RECENT} order by created_at desc, rowid desc limit 1`)
    workflowId = last(text ?? db.get(sql`select workflow_id id from email_sends where contact_id = ${contactId} and practice = ${played} and sent_at > ${at - RECENT} and sent_at <= ${at} order by sent_at desc, rowid desc limit 1`))
  }
  if (!workflowId) return
  if (db.update(workflowPeople).set({ firstAnswerAt: sql`min(coalesce(${workflowPeople.firstAnswerAt}, ${at}), ${at})`, lastAnswerAt: sql`max(coalesce(${workflowPeople.lastAnswerAt}, 0), ${at})` }).where(and(eq(workflowPeople.workflowId, workflowId), eq(workflowPeople.contactId, contactId), sql`exists (select 1 from workflows w where w.id = ${workflowId} and w.practice = ${played})`)).run().changes) changed('workflows')
}
/** Nobody picked up after all. If that call was the only answer, there was none. */
export function takeBackAnswer({ contactId, startedAt: at }: Pick<Call, 'contactId' | 'startedAt'>) {
  const { firstAnswerAt: first, lastAnswerAt: last } = workflowPeople
  if (db.update(workflowPeople).set({ firstAnswerAt: sql`nullif(iif(${first} = ${at}, ${last}, ${first}), ${at})`, lastAnswerAt: sql`nullif(iif(${last} = ${at}, ${first}, ${last}), ${at})` }).where(and(eq(workflowPeople.contactId, contactId), sql`${at} in (${first}, ${last})`)).run().changes) changed('workflows')
}
