import { Resolver } from 'node:dns/promises'
import { TZDate } from '@date-fns/tz'
import { startOfDay } from 'date-fns'
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { boxesOf, type DnsHealth, type Mailbox, type MailboxView } from '../../shared/campaigns.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { Workflow } from '../../shared/types.ts'
import type { GoogleAppView } from '../../shared/views.ts'
import { db, emailSends, mailboxes, messages, workflows } from '../db/index.ts'
import { asCrm, changed } from '../lib/bus.ts'
import { firstMidnight } from '../lib/day.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { accountIds, inAccount, isConnected, isSomebodys, MAIN, mainAccount, patchState, saveApp, startSignIn, state, toPerson, type Began } from '../providers/google-auth.ts'
import { accountHealth, checkGoogle, checkSoon, disconnectAccount, googleConnected, useAccountFor } from '../providers/google-sync.ts'
import { sayWhen } from '../workflows/time.ts'
import { notify } from './activity.ts'
import { note } from './audit.ts'
import { sweepUnsent } from './email-log.ts'
import { acting, alone, isAdmin, isHere, memberOf } from './members.ts'
import { limitToday, protection, REAL, tooManyBack } from './protection.ts'

const DAY = 86_400_000

/** Removed mailboxes by address, so that adding one again carries on with its numbers and settings. */
const removed = () => getSetting<Record<string, Mailbox>>('old_mailboxes') ?? {}
/** The address of every mailbox there is or was, by id. Reports outlive a mailbox. */
export const mailboxEmails = () => new Map([...Object.values(removed()), ...db.select().from(mailboxes).all()].map(m => [m.id, m.email]))

/** `memberId`: whose it is, when somebody just signed in with it. */
function remember(id: string, memberId?: string | null) {
  const email = inAccount(id, state).email!, { [email]: before, ...others } = removed()
  // Every new one only brings in people who are here, until somebody says otherwise. Everybody who sees a contact reads the email with them, so a teammate's own does not reach back either.
  db.insert(mailboxes).values({ ...before, knownOnly: true, id, email, ...(memberId !== undefined && { memberId, othersSend: before?.memberId === memberId && before.othersSend }), ...(isTeammate(memberId) && { importDays: 0 }) })
    // While somebody works alone, one that was only for automations can become their own that way.
    .onConflictDoUpdate({ target: mailboxes.id, set: { email, ...(memberId && alone() && { memberId }) } }).run()
  if (before) setSetting('old_mailboxes', others)
  if (wanted().includes(email)) setWanted(wanted())
  changed('mailboxes')
}
const isTeammate = (memberId: string | null | undefined) => !!memberId && memberId !== FIRST_ID
/** Somebody alone never said whose an account is, so it goes by what it is used for (isOwn). Before that changes it is written down, and the account stays where they found it. */
function keepPlace(...ids: string[]) {
  if (alone()) for (const id of ids) if (isSomebodys(id)) db.update(mailboxes).set({ memberId: FIRST_ID }).where(eq(mailboxes.id, id)).run(); else inAccount(id, () => patchState({ shared: true }))
}
function forget(id: string) {
  const row = db.delete(mailboxes).where(eq(mailboxes.id, id)).returning().get()
  if (row) setSetting('old_mailboxes', { ...removed(), [row.email]: row })
  changed('mailboxes')
}

/** The mailboxes an automation sends from. A list without one picked goes out from the main one. */
const usedBy = ({ settings: { email, sending } }: Pick<Workflow, 'settings'>, all: Pick<Mailbox, 'id' | 'tags'>[]) => { const picked = boxesOf(email, all); return picked.length || email?.mailboxTags?.length || !sending ? picked : [mainAccount()] }

type Numbers = { today: number; sent: number; contacted: number; replied: number; bounced: number }
/** Emails of automations that really went out, per mailbox: today, ever, and in the last 30 days. */
function numbers(today: number) {
  const recent = sql`${emailSends.sentAt} > ${Date.now() - 30 * DAY}`
  const rows = db.select({
    id: emailSends.mailboxId, today: sql<number>`coalesce(sum(${emailSends.sentAt} >= ${today}), 0)`, sent: sql<number>`coalesce(sum(${recent}), 0)`,
    contacted: sql<number>`count(distinct case when ${recent} then ${emailSends.contactId} end)`, replied: sql<number>`count(distinct case when ${recent} and ${emailSends.repliedAt} is not null then ${emailSends.contactId} end)`, bounced: sql<number>`coalesce(sum(${recent} and ${emailSends.bouncedAt} is not null), 0)`,
  }).from(emailSends).where(and(isNotNull(emailSends.workflowId), gt(emailSends.sentAt, 0), eq(emailSends.practice, false))).groupBy(emailSends.mailboxId).all()
  return new Map(rows.map(({ id, ...n }) => [id, n]))
}

const domainOf = (email: string) => email.split('@')[1]
/** Whether emails from here are likely to arrive, with the one thing most worth knowing. One or two that came back say nothing yet. */
function healthOf({ email, dns }: Mailbox, n: Numbers): Pick<MailboxView, 'health' | 'healthNote'> {
  const domain = domainOf(email), back = n.bounced >= 3 ? n.bounced / n.sent : 0, percent = `${Math.round(back * 100)}%`, most = protection().bounceLimit / 100
  const found: [MailboxView['health'], unknown, string][] = [
    ['bad', back > most, `${percent} of its emails bounced. Pause it and check the addresses on your lists.`],
    ['bad', dns && !dns.mx, `Replies cannot reach ${domain}, because it is not set up to receive email.`],
    ['bad', dns && !dns.spf, `${domain} does not say yet that Google may send its email, so a lot of it lands in spam.`],
    ['bad', dns && !dns.dkim, `Emails from ${domain} are not signed yet, so a lot of them land in spam.`],
    ['watch', back > Math.min(0.02, most / 2), `${percent} of its emails bounced. Under ${Math.min(2, protection().bounceLimit / 2)}% is healthy.`],
    ['watch', dns && !dns.dmarc, `${domain} has no DMARC record. Gmail and Outlook expect one from senders like you.`],
    ['watch', n.contacted >= 100 && n.replied / n.contacted < 0.01, 'Hardly anyone replies. The emails may be landing in spam, or need another wording.'],
  ]
  const [health, , healthNote] = found.find(([, is]) => is) ?? ['good', true, null]
  return { health, healthNote }
}

/** Every connected account, the one for everyday email first. What went out today counts for everybody, whoever asks. */
export const listMailboxes = (): MailboxView[] => asCrm(allMailboxes)
function allMailboxes(): MailboxView[] {
  // Connected before there were mailboxes.
  if (inAccount(MAIN, isConnected) && !db.select().from(mailboxes).where(eq(mailboxes.id, MAIN)).get()) remember(MAIN)
  const { timezone } = getAccount(), today = firstMidnight(startOfDay(new TZDate(Date.now(), timezone)).getTime(), timezone), all = numbers(today)
  const others = new Map(db.select({ id: emailSends.mailboxId, n: sql<number>`count(*)` }).from(emailSends).where(and(isNull(emailSends.workflowId), eq(emailSends.practice, false), gte(emailSends.sentAt, today))).groupBy(emailSends.mailboxId).all().map(o => [o.id, o.n]))
  const main = mainAccount()
  const rows = db.select().from(mailboxes).orderBy(sql`${mailboxes.id} <> ${main}`, mailboxes.createdAt, mailboxes.email).all()
  const inUse = db.select({ settings: workflows.settings }).from(workflows).all().flatMap(w => usedBy(w, rows))
  return rows.map(m => {
    const n = all.get(m.id) ?? { today: 0, sent: 0, contacted: 0, replied: 0, bounced: 0 }, { problem: trouble, ...now } = accountHealth(m.id)
    // Its sign-in was lost, for example with a backup that was put back without its key.
    const problem = now.connected ? trouble : { message: 'This mailbox is not connected any more. Sign in again to go on.', fix: 'sign_in' as const }
    return {
      ...m, ...now, main: m.id === main, problem: problem?.message ?? null, fix: problem?.fix ?? null,
      sentToday: n.today, limitToday: limitToday(m), otherToday: others.get(m.id) ?? 0, answersLost: !!m.replyTo && !accountFor(m.replyTo),
      stats30d: { sent: n.sent, replied: n.replied, bounced: n.bounced }, ...healthOf(m, n), automations: inUse.filter(id => id === m.id).length,
    }
  })
}
export function getMailbox(id: string): MailboxView {
  const found = listMailboxes().find(m => m.id === id)
  if (!found) throw notFound('Mailbox')
  return found
}
/** The connected account that gets what is sent to this address. */
export function accountFor(address: string): string | null {
  const plain = (a: string) => a.toLowerCase().replace(/\+[^@]*(?=@)/, ''), at = plain(address)
  return db.select({ id: mailboxes.id, email: mailboxes.email }).from(mailboxes).all().find(m => (plain(m.email) === at || inAccount(m.id, state).ownAddresses.some(own => plain(own) === at)) && accountHealth(m.id).connected)?.id ?? null
}
export type MailboxPatch = Partial<Pick<Mailbox, 'name' | 'signature' | 'paused' | 'dailyLimit' | 'rampUp' | 'rampStart' | 'rampStep' | 'gapMin' | 'gapExtra' | 'tags' | 'replyTo' | 'skipWords' | 'knownOnly' | 'importDays' | 'memberId' | 'othersSend'> & Pick<MailboxView, 'main' | 'syncMail' | 'newContactsFromMail' | 'syncCalendar'>>
export function updateMailbox(id: string, { main, syncMail, newContactsFromMail, syncCalendar, ...values }: MailboxPatch): MailboxView {
  const before = getMailbox(id), patch: Partial<Mailbox> = { ...values, ...(values.replyTo?.toLowerCase() === before.email && { replyTo: null }) }
  // Written in another case it is still the same tag, and automations go by it.
  if (patch.tags) { const known = db.select({ tags: mailboxes.tags }).from(mailboxes).all().flatMap(m => m.tags); patch.tags = patch.tags.map(t => known.find(k => k.toLowerCase() === t.toLowerCase()) ?? t) }
  // Switched by hand, so it is not the CRM's doing any more. Carrying on also ends a rest, and what came back before does not count again.
  if (patch.paused !== undefined) Object.assign(patch, { pausedReason: null, ...(!patch.paused && { restUntil: null, ...(before.pausedReason && { bouncesFrom: Date.now() }) }) })
  // Two names for one switch.
  if (values.knownOnly !== undefined) newContactsFromMail = !values.knownOnly
  if (main) keepPlace(id, mainAccount()); else if (syncCalendar !== undefined) keepPlace(id)
  const uses = Object.fromEntries(Object.entries({ syncMail, newContactsFromMail, syncCalendar }).filter(([, v]) => v !== undefined))
  if (Object.keys(uses).length) inAccount(id, () => useAccountFor(uses))
  if (values.memberId !== undefined && values.memberId !== before.memberId) {
    const person = memberOf(values.memberId)
    if (values.memberId && !(person && isHere(person))) throw new AppError('This person is not in your team any more. Pick somebody else.', { status: 404, code: 'not_found' })
    if (before.main && isTeammate(values.memberId)) throw new AppError('This is the main mailbox. Make another one the main one first.', { status: 409 })
    // Whether others may send from it is up to whoever has it now.
    patch.othersSend = values.othersSend ?? false
  }
  if (main && isTeammate(patch.memberId === undefined ? before.memberId : patch.memberId)) throw new AppError('Only yours or the team\'s can be the main one.', { status: 409 })
  if (main) {
    // The rule for whose emails come in stands in another place for the main one. It stays what it was, for this one and for the one before it.
    const rules = [mainAccount(), id].map(box => [box, mailRules(box).everyone] as const)
    setSetting('main_account', id)
    for (const [box, everyone] of rules) { inAccount(box, () => patchState({ newContactsFromMail: everyone })); db.update(mailboxes).set({ knownOnly: !everyone }).where(eq(mailboxes.id, box)).run() }
  }
  if (Object.keys(patch).length) db.update(mailboxes).set(patch).where(eq(mailboxes.id, id)).run()
  changed('mailboxes', 'calendars', 'google')
  return getMailbox(id)
}
/** The same change for many. Their other tags stay as they are. */
export function updateMailboxes(ids: string[], { addTags = [], removeTags = [], ...patch }: Omit<MailboxPatch, 'tags' | 'main'> & { addTags?: string[]; removeTags?: string[] }): MailboxView[] {
  const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase()
  db.transaction(() => {
    for (const id of new Set(ids)) {
      const { tags } = getMailbox(id), kept = tags.filter(t => !removeTags.some(same(t)))
      updateMailbox(id, { ...patch, ...((addTags.length || removeTags.length) && { tags: [...kept, ...addTags.filter(t => !kept.some(same(t)))] }) })
    }
  })
  return listMailboxes()
}

const link = (id: string) => `/workflows?tab=mailboxes&box=${id}`
/** An email came back. Too many of them and the mailbox stops by itself, before Google thinks less of it. The owner hears of it once. */
export function checkBounces(id: string) {
  const all = db.select().from(mailboxes).all(), m = all.find(x => x.id === id)
  if (!m || m.paused) return
  // Without an automation that uses it nothing goes out anyway.
  if (!db.select({ settings: workflows.settings }).from(workflows).where(and(eq(workflows.status, 'published'), eq(workflows.practice, false))).all().some(w => usedBy(w, all).includes(id))) return
  const n = db.select({ sent: sql<number>`count(*)`, back: sql<number>`count(${emailSends.bouncedAt})` }).from(emailSends).where(and(eq(emailSends.mailboxId, id), REAL, gt(emailSends.sentAt, Math.max(m.bouncesFrom ?? 0, Date.now() - 30 * DAY)))).get()!
  if (!tooManyBack(n)) return
  const said = `${n.back} of its ${n.sent} emails bounced`
  db.update(mailboxes).set({ paused: true, pausedReason: `Paused itself, because ${said}. Check the addresses on your lists before you carry on.` }).where(eq(mailboxes.id, id)).run()
  changed('mailboxes', 'workflows')
  notify('A mailbox paused itself', { body: `${m.email}: ${said}. More of them would hurt its name as a sender. Check the addresses on your lists, then switch it on again.`, link: link(id), ...toPerson(id) })
}
/** The owner looked at what came back and carries on, so only later ones count. */
export const forgiveBounces = (ids: string[]) => { if (ids.length) db.update(mailboxes).set({ bouncesFrom: Date.now() }).where(inArray(mailboxes.id, ids)).run() }

/** Google keeps a sender out for up to a day. Trying every now and then is how to find out when it is over. */
const REST = 2 * 3_600_000
/** Google said it sent too much. It goes on by itself, and the owner hears of it once, however long it takes. */
export function restMailbox(id: string) {
  const m = db.select().from(mailboxes).where(eq(mailboxes.id, id)).get(), until = Date.now() + REST
  if (!m) return
  db.update(mailboxes).set({ restUntil: until }).where(eq(mailboxes.id, id)).run()
  changed('mailboxes', 'workflows')
  if ((m.restUntil ?? 0) < Date.now() - DAY) notify('Google wants a mailbox to slow down', { body: `${m.email} sent as much as Google allows for now. The next try is ${sayWhen(until)}, and it goes on by itself. If this happens again, lower how many it may send a day.`, link: link(id), ...toPerson(id) })
}
export async function removeMailbox(id: string, deleteMail: boolean) {
  const { email } = getMailbox(id)
  await disconnectAccount(id, deleteMail)
  forget(id)
  note('disconnected', { detail: { name: email } })
}

/** Keeps the Google app, and lets everyone who was waiting for its secret go on. */
export async function saveGoogleApp(...how: Parameters<typeof saveApp>): Promise<GoogleAppView> {
  const saved = await saveApp(...how)
  for (const id of accountIds()) inAccount(id, checkSoon)
  return saved
}
/**
 * The Google page where an account signs in: `account` again, `email` picked already, or whoever is picked there. It becomes the mailbox of whoever signs in when they say it is
 * theirs (`mine`, from My profile) or are no admin, and else the team's. Nobody connects one for somebody else.
 */
export function connectAccount({ mine, ...input }: { tag: string; account?: string; email?: string; calendar?: boolean; mine?: boolean; began?: Began }) {
  const me = alone() ? null : acting(), whose = mine || (me && !isAdmin(me)) ? me?.id ?? FIRST_ID : null, own = isTeammate(whose)
  if (input.account && input.calendar) keepPlace(input.account)
  return startSignIn({
    ...input, email: input.account ? getMailbox(input.account).email : input.email?.trim().toLowerCase(), calendar: input.calendar || (own && !input.account),
    // The first one with a calendar gets the place that an older copy of the CRM knows as the main one. Never a teammate's.
    slotFor: address => {
      const here = db.select().from(mailboxes).where(eq(mailboxes.email, address)).get(), known = here ?? removed()[address], free = !accountIds().includes(MAIN)
      if (me && here && here.memberId !== me.id && !(here.memberId === null && !whose)) return null
      return known && (known.id !== MAIN || !free) ? known.id : input.calendar && free && !own ? MAIN : crypto.randomUUID()
    },
    connected: (id, news) => { remember(id, me ? whose : whose ?? undefined); googleConnected(news); if (news.isNew) note('connected', { detail: { name: getMailbox(id).email } }); void lookUp(id) },
  })
}

/**
 * Which email a mailbox brings in. The main account only brings in people who are here, unless its own switch says otherwise. When none was
 * chosen, everyday email goes out from the first mailbox, but that one is still there for automations.
 */
export function mailRules(id: string): { everyone: boolean; skipWords: string[]; importDays: number; /** Also what they wrote with people here before it was connected. Not from a teammate's own: nobody else is meant to read that. */ older: boolean } {
  const m = db.select().from(mailboxes).where(eq(mailboxes.id, id)).get(), main = id === MAIN || id === getSetting('main_account')
  return { everyone: main ? inAccount(id, state).newContactsFromMail : !m?.knownOnly, skipWords: m?.skipWords ?? [], importDays: main ? 0 : m?.importDays ?? 0, older: !isTeammate(m?.memberId) }
}

/** Addresses that still have to be connected, from a list the owner pasted. */
export const wanted = () => getSetting<string[]>('wanted_mailboxes') ?? []
export function setWanted(emails: string[]): string[] {
  const here = new Set(db.select({ email: mailboxes.email }).from(mailboxes).all().map(m => m.email))
  setSetting('wanted_mailboxes', [...new Set(emails.map(e => e.trim().toLowerCase()))].filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !here.has(e)))
  changed('mailboxes')
  return wanted()
}

/** The mailbox of a teammate, the main one when there are several. Null: none of their own. */
export function mailboxOf(memberId: string): { id: string; email: string } | null {
  const theirs = db.select({ id: mailboxes.id, email: mailboxes.email }).from(mailboxes).where(eq(mailboxes.memberId, memberId)).orderBy(mailboxes.createdAt, mailboxes.email).all(), main = memberOf(memberId)?.mailboxId
  return theirs.find(m => m.id === main) ?? theirs[0] ?? null
}
/** The mailbox somebody knows, in this thread or at all: the one they wrote to, or the one you wrote to them from since. Failing that the one any other email went out from. */
export function knownBox(contactId: string, threadId?: string): string | undefined {
  const last = (any: boolean) => db.select({ id: sql<string>`coalesce(${messages.mailboxId}, ${MAIN})` }).from(messages)
    .where(and(eq(messages.contactId, contactId), eq(messages.channel, 'email'), eq(messages.provider, 'gmail'), ne(messages.status, 'failed'), threadId ? eq(messages.threadId, threadId) : undefined, any ? undefined : or(eq(messages.direction, 'in'), eq(messages.source, 'me'))))
    .orderBy(desc(messages.createdAt)).limit(1).get()?.id
  return last(false) ?? last(true)
}
/** Which mailbox an email to someone starts from. In a thread, only that thread counts. Someone new gets it from the one for everyday email. */
export function senderFor(contactId: string, threadId?: string): { id: string } {
  const id = (threadId && knownBox(contactId, threadId)) || knownBox(contactId)
  return { id: id && inAccount(id, isConnected) ? id : mainAccount() }
}

const resolver = new Resolver({ timeout: 3_000, tries: 2 })
/** Tests answer these themselves. */
export const dns = { txt: async (name: string) => (await resolver.resolveTxt(name)).map(parts => parts.join('')), mx: (name: string) => resolver.resolveMx(name) }
const orNone = (err: { code?: string }) => { if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') return []; throw err }
/** Many domains name Google through a record of their provider, so that is followed too. */
async function allowsGoogle(name: string, depth = 0): Promise<boolean> {
  const spf = (await dns.txt(name).catch(orNone)).find(r => /^v=spf1\b/i.test(r)) ?? ''
  if (/\b_spf\.google\.com\b/i.test(spf)) return true
  for (const [, next] of depth < 3 ? spf.matchAll(/\b(?:include:|redirect=)(\S+)/gi) : []) if (await allowsGoogle(next, depth + 1)) return true
  return false
}
/** What other mail servers look up before they trust a sender. Null when nobody answers, like without internet. */
async function readDns(domain: string): Promise<DnsHealth | null> {
  if (/^(gmail|googlemail)\.com$/.test(domain)) return { checkedAt: Date.now(), spf: true, dkim: true, dmarc: true, mx: true }
  const has = async (name: string, pattern: RegExp) => (await dns.txt(name).catch(orNone)).some(r => pattern.test(r))
  try {
    const [spf, dkim, dmarc, mx] = await Promise.all([allowsGoogle(domain), has(`google._domainkey.${domain}`, /\bp=[\w+/]/), has(`_dmarc.${domain}`, /^v=DMARC1\b/i), dns.mx(domain).catch(orNone)])
    return { checkedAt: Date.now(), spf, dkim, dmarc, mx: mx.length > 0 }
  } catch { return null }
}
/** Looks up SPF, DKIM, DMARC and MX. Without internet the last result stays. */
export async function lookUp(id: string): Promise<void> {
  const row = db.select().from(mailboxes).where(eq(mailboxes.id, id)).get(), found = row && await readDns(domainOf(row.email))
  if (!found) return
  db.update(mailboxes).set({ dns: found }).where(eq(mailboxes.id, id)).run()
  changed('mailboxes')
}
export async function checkMailbox(id: string): Promise<MailboxView> {
  getMailbox(id)
  await Promise.all([lookUp(id), inAccount(id, checkGoogle)])
  return getMailbox(id)
}

export function startMailboxes() {
  sweepUnsent()
  void every(3_600_000, 'mailbox health', async () => { for (const m of listMailboxes()) if ((m.dns?.checkedAt ?? 0) < Date.now() - DAY) await lookUp(m.id) }, { quiet: true })()
}
