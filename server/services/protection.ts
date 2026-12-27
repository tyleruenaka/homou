import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm'
import { DEFAULT_PROTECTION, type Mailbox, type MailboxView, type Protection } from '../../shared/campaigns.ts'
import type { EmailSettings, Sending } from '../../shared/types.ts'
import { db, emailSends } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { sayWhen } from '../workflows/time.ts'
import { gapAfter, startOfDay } from '../workflows/plan.ts'

/**
 * Every rule about how much may go out and from where. Whatever sends to many people asks here before each email, and the
 * screens show what it answers. Every limit is a ceiling, so the lowest one wins.
 */

const KEY = 'protection'
export const protection = (): Protection => ({ ...DEFAULT_PROTECTION, ...getSetting<Partial<Protection>>(KEY) })
export function setProtection(patch: Partial<Protection>): Protection {
  setSetting(KEY, { ...protection(), ...patch })
  changed('mailboxes', 'workflows')
  return protection()
}

/** Emails of automations that really went out. */
export const REAL = and(isNotNull(emailSends.workflowId), eq(emailSends.practice, false), sql`${emailSends.sentAt} > 0`)
/** The last email of a mailbox before a moment. Asked for every mailbox and day it sent on, so each is only put together once. */
const lastSent = (which = REAL) => db.select({ id: emailSends.messageId, at: emailSends.sentAt }).from(emailSends).where(and(eq(emailSends.mailboxId, sql.placeholder('id')), which, lt(emailSends.sentAt, sql.placeholder('before')))).orderBy(desc(emailSends.sentAt)).limit(1).prepare()
const lastOfAny = lastSent(), lastToList = lastSent(and(REAL, eq(emailSends.paced, true)))

// ---- One mailbox ----

/** Days before today on which it sent to people from a list. One welcome email a day is no practice for that. A break changes nothing: it goes on where it was, also after it was removed and added again. */
function daysSent(id: string, most: number, now: number) {
  const { timezone } = getAccount()
  let n = 0
  for (let day = startOfDay(now, timezone); n < most; n++) {
    const last = lastToList.get({ id, before: day })
    if (!last) break
    day = startOfDay(last.at, timezone)
  }
  return n
}
/** The most emails of automations it may send today. A slow start grows only by days on which it really sent. */
export function limitToday(m: Pick<Mailbox, 'id' | 'dailyLimit' | 'rampUp' | 'rampStart' | 'rampStep'>, now = Date.now()) {
  if (!m.rampUp || m.rampStart >= m.dailyLimit) return m.dailyLimit
  return Math.min(m.dailyLimit, m.rampStart + m.rampStep * daysSent(m.id, Math.ceil((m.dailyLimit - m.rampStart) / m.rampStep), now))
}
/** The minutes between two emails that an automation has for itself. What it leaves out is the mailbox's. */
type Pace = Pick<Sending, 'gapMin' | 'gapRandom'>
/** How long to wait after this email: the least there has to be, and something extra that is different every time. The longer one of mailbox and automation. */
export const gapFor = (m: Pick<Mailbox, 'gapMin' | 'gapExtra'>, lastId: string, own?: Pace | null) => Math.max(gapAfter(lastId, m.gapMin, m.gapExtra), own && (own.gapMin != null || own.gapRandom != null) ? gapAfter(lastId, own.gapMin ?? m.gapMin, own.gapRandom ?? m.gapExtra) : 0)
/** Mailboxes that get a short break, because they could not be reached. */
export const resting = new Map<string, number>()
/** From when on it may send the next one, as far as the time between two emails and breaks go. */
export function freeAt(m: Pick<Mailbox, 'id' | 'gapMin' | 'gapExtra' | 'restUntil'>, own?: Pace | null) {
  // Not one from the future: the clock of the computer was wrong then, and the mailbox would rest until that day comes.
  const last = lastOfAny.get({ id: m.id, before: Date.now() + 1 })
  return Math.max(last ? last.at + gapFor(m, last.id, own) : 0, m.restUntil ?? 0, resting.get(m.id) ?? 0)
}
type Known = Mailbox & Pick<MailboxView, 'connected' | 'fix'>
/** What keeps it from sending until someone does something about it, to follow after "which". */
export const stopped = (m: Pick<Known, 'connected' | 'paused' | 'pausedReason' | 'fix'>) =>
  !m.connected ? 'is not connected any more' : m.paused ? (m.pausedReason ? 'paused itself, because too many of its emails bounced' : 'is paused') : m.fix === 'sign_in' ? 'needs you to sign in again' : m.fix ? 'has a problem you can fix under Mailboxes' : null
/** Whether this mailbox may send an email of an automation right now. If not, `why` follows after "which", and `until` is when that ends by itself. `own` is the pace of the automation. */
export function canSendNow(m: Known & Pick<MailboxView, 'sentToday' | 'limitToday'>, now = Date.now(), own?: Pace | null): { ok: boolean; why: string | null; until: number | null } {
  const no = (why: string, until: number | null = null) => ({ ok: false, why, until })
  const stop = stopped(m)
  if (stop) return no(stop)
  if ((m.restUntil ?? 0) > now) return no(`rests until ${sayWhen(m.restUntil!, now)}, because Google says it sent too much`, m.restUntil)
  if (m.sentToday >= m.limitToday) return no(`has sent all it may today`, startOfDay(now, getAccount().timezone, 1))
  const free = freeAt(m, own)
  return free > now ? no((resting.get(m.id) ?? 0) > now ? 'could not be reached just now' : 'waits a few minutes between two emails', free) : { ok: true, why: null, until: null }
}

// ---- Everything ----

/** Too many of these came back to go on. One or two of a handful say nothing yet. `own` is the limit of the automation, in percent. */
export const tooManyBack = ({ sent, back }: { sent: number; back: number }, own?: number | null) => { const { bounceLimit, bounceAfter } = protection(); return sent >= bounceAfter && back / sent > (own ?? bounceLimit) / 100 }
/**
 * Whether as many others at someone's company as may already got an email from an automation today. `keys` is what stands for the company: its id, and
 * its domain as "@example.com". Counts over all automations, or only over `own` when that one has a limit for itself. Says how many may, or null.
 */
export function companyFull(contactId: string, keys: string[], now = Date.now(), own?: { workflowId: string; most: number | null }): number | null {
  // 0 is no limit for this automation, whatever counts for all of them.
  const most = own?.most ?? protection().perCompany
  if (!most || !keys.length) return null
  const list = sql`(select value from json_each(${JSON.stringify(keys)}))`
  const { n } = db.get<{ n: number }>(sql`select count(distinct s.contact_id) n from email_sends s join all_contacts c on c.id = s.contact_id
    where ${own?.most != null ? sql`s.workflow_id = ${own.workflowId}` : sql`s.workflow_id is not null`} and s.practice = 0 and s.sent_at >= ${startOfDay(now, getAccount().timezone)} and s.contact_id <> ${contactId} and (c.company_id in ${list} or substr(c.email, instr(c.email, '@')) in ${list})`)
  return n >= most ? most : null
}
/** Whether this email goes out without any formatting. */
export const plainText = ({ textOnly }: Pick<EmailSettings, 'textOnly'>, first: boolean) => textOnly === 'all' || (first && (textOnly === 'first' || protection().firstPlain))
