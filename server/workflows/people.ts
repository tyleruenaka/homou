import { and, desc, eq, inArray, isNotNull, ne, sql, type SQL } from 'drizzle-orm'
import { DEFAULT_EMAIL, DEFAULT_SENDING, ONLY_INTERESTED, openTo, POSITIVE, sendsAs, SPREAD_ONLY, type Activity, type EmailStatus, type Interest, type PeopleImport, type PeopleInput, type PeopleList, type PeopleQuery, type PersonAction, type PersonRow, type PersonStatus, type PersonView, type WorkflowPerson } from '../../shared/campaigns.ts'
import type { Contact, ContactView, Sending, Workflow, WorkflowGraph, WorkflowRun, WorkflowSettings, WorkflowStep } from '../../shared/types.ts'
import { eachStep, emailSteps, wordingLetter, wordingsOf } from '../../shared/workflows.ts'
import { activities, companies, contacts, conversations, db, messages, seesAll, workflowLogs, workflowPeople, workflowRuns, workflows, trash, withDeleted } from '../db/index.ts'
import { changed, currentActor, runAs } from '../lib/bus.ts'
import { inParts } from '../lib/parts.ts'
import { normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { getAccount } from '../lib/settings.ts'
import { FREE_MAIL } from '../providers/mail-kind.ts'
import { chooser, tellNew } from '../services/assign.ts'
import { pickContacts } from '../services/contact-bulk.ts'
import { askedBefore, clean, findContact, getContact, insertContact } from '../services/contacts.ts'
import { getConversation } from '../services/conversations.ts'
import { lockedContactIds, UNTIL_UNLOCKED } from '../services/locks.ts'
import { lookUp } from '../services/mail-domains.ts'
import { listMailboxes } from '../services/mailboxes.ts'
import { acting, can, isHere, memberOf, noRight } from '../services/members.ts'
import { blockedAs, BLOCKED, domainOf } from '../services/never-email.ts'
import { protection } from '../services/protection.ts'
import { bringBack } from '../services/trash.ts'
import { labelPeople } from './answers.ts'
import { listSenders } from './boxes.ts'
import { endRun, enrollAs, goingRuns, retry, revive, skipFailed } from './engine.ts'
import { locate } from './graph.ts'
import { DAY, HOUR, isOpen, MINUTE, opening, startOfDay } from './plan.ts'
import { findWorkflow, getRun, getVersion, getWorkflow, liveGraph, setPerson, setWorkflow, stepTitle, varsOf } from './runs.ts'
import { PERSON_STATUS } from './status.ts'
import { doer, makerOf, yesOf } from './team.ts'
import { sayWhen, shift } from './time.ts'

// ---- Where someone is ----

export { PERSON_STATUS }
const STATUS = sql.raw(PERSON_STATUS)
/** On the list, and may start. */
const TO_START = sql`p.run_id is null and p.left_out is null and p.paused_at is null`
const listOf = (values: string[]) => sql`(select value from json_each(${JSON.stringify(values)}))`

// ---- Who may get something ----

/** What stands for their company: the company itself, and the domain unless anyone can have an address there. */
export const companyKeys = (p: { companyId: string | null; email: string | null }) => { const domain = domainOf(p.email); return [...(p.companyId ? [p.companyId] : []), ...(domain && !FREE_MAIL.test(domain) ? [`@${domain}`] : [])] }
export const sameCompany = (a: { companyId: string | null; email: string | null }, b: { companyId: string | null; email: string | null }) => { const keys = companyKeys(a); return companyKeys(b).some(k => keys.includes(k)) }
export const isAddress = (email: string | null | undefined) => /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>".]{2,}$/.test(email ?? '')
/** Read by a team and not by one person. */
const SHARED = /^(info|information|sales|contact|contactus|hello|hallo|hi|office|admin|administration|support|help|helpdesk|team|mail|email|enquir(y|ies)|inquir(y|ies)|service|services|customerservice|customercare|care|marketing|billing|accounts?|accounting|invoices?|finance|hr|jobs|careers|recruiting|press|media|news|newsletter|reception|frontdesk|bookings?|reservations?|orders?|shop|store|webmaster|postmaster|hostmaster|abuse|no-?reply|general|feedback|kontakt|buero|privacy|legal)@/i

type Known = Pick<ContactView, 'id' | 'email' | 'phone' | 'dnd' | 'type' | 'sample' | 'companyId' | 'emailStatus'>
/** Domains that were looked up, and whether they take email. */
const domains = new Map<string, { ok: boolean; at: number }>()
const lookedUp = (email: string | null) => { const known = domains.get(domainOf(email)); return known && Date.now() - known.at < 7 * DAY ? known.ok : null }
/** Null when nobody can say right now. */
export async function takesMail(email: string): Promise<boolean | null> {
  const known = lookedUp(email)
  if (known != null) return known
  const ok = await lookUp(domainOf(email))
  if (ok != null) domains.set(domainOf(email), { ok, at: Date.now() })
  return ok
}
/** Why no email of an automation goes to this address, or null. `s` is there when it writes to a list. In practice nothing is sent, so there it may be a made-up domain. */
export function addressNo(p: Known, s?: Sending | null, practice = false): string | null {
  if (!p.email) return 'No email address'
  if (!isAddress(p.email)) return 'Not a working email address'
  if (p.dnd.all || p.dnd.email) return 'Asked not to get emails'
  const blocked = blockedAs(p.email)
  if (blocked) return BLOCKED[blocked]
  if (p.emailStatus === 'invalid') return 'Their address does not work'
  if (s && !s.sharedAddresses && SHARED.test(p.email)) return 'A shared address such as info@'
  return !practice && !p.sample && lookedUp(p.email) === false ? `Nothing takes email at ${domainOf(p.email)}` : null
}

/** They wrote last and nobody answered yet. What you wrote yourself in practice does not count for real. */
const answering = (contactId: string, practice: boolean) => {
  const conversation = db.select({ id: conversations.id, at: conversations.lastInboundAt }).from(conversations).where(and(eq(conversations.contactId, contactId), eq(conversations.status, 'open'))).get()
  if (!conversation?.at || !getConversation(conversation.id).waiting) return false
  return practice || !db.select({ simulated: messages.simulated }).from(messages).where(and(eq(messages.conversationId, conversation.id), eq(messages.direction, 'in'), inArray(messages.channel, ['sms', 'email']))).orderBy(desc(messages.createdAt)).limit(1).get()?.simulated
}
/** `person`: it is about them and not their address. `wait`: it can change by itself, so they are looked at again later. */
export type Refusal = { reason: string; kind: 'address' | 'person' | 'wait' }
const once = <T>(fn: () => T) => { let known: { is: T } | undefined; return () => (known ??= { is: fn() }).is }
/** Whom a list may not write to, whatever their address is like. `only` when it is about one person. In what it returns, `first` means they did not get an email in this pass yet. */
export function gate(w: Workflow, only?: string) {
  const s = w.settings.sending
  const busy = once(() => new Map(withDeleted(() => db.all<{ id: string; name: string }>(sql`select p.contact_id id, k.name from workflow_people p join workflow_runs r on r.id = p.run_id join workflows k on k.id = p.workflow_id
    where p.workflow_id <> ${w.id} ${only ? sql`and p.contact_id = ${only}` : sql``} and k.status = 'published' and k.practice = ${Number(w.practice)} and json_type(k.settings, '$.sending') = 'object' and r.status in ('active', 'waiting') and p.last_email_at >= r.created_at`)).map(r => [r.id, r.name])))
  const answered = once(() => new Set(db.select({ companyId: contacts.companyId, email: contacts.email }).from(workflowPeople).innerJoin(contacts, eq(contacts.id, workflowPeople.contactId)).where(and(eq(workflowPeople.workflowId, w.id), sql`${workflowPeople.firstAnswerAt} is not null`, sql`${workflowPeople.contactId} <> ${only ?? ''}`)).all().flatMap(companyKeys)))
  // Hardly anyone on a list ever wrote, so those are found in one go and only they are looked at closely.
  const wrote = once(() => new Set(db.select({ id: conversations.contactId }).from(conversations).where(and(eq(conversations.status, 'open'), isNotNull(conversations.lastInboundAt), only ? eq(conversations.contactId, only) : undefined)).all().map(c => c.id)))
  return (p: Known, first = true): Refusal | null => {
    if (!s) return null
    if (p.type === 'customer' && !s.includeCustomers) return { reason: 'Already a customer', kind: 'person' }
    if (first && !s.includeBusy && busy().has(p.id)) return { reason: `Already in "${busy().get(p.id)}"`, kind: 'person' }
    if (first && s.stopForCompany && companyKeys(p).some(k => answered().has(k))) return { reason: 'Someone at their company already replied', kind: 'person' }
    if (p.id && wrote().has(p.id) && answering(p.id, w.practice || !!p.sample)) return { reason: 'Still waiting for your answer', kind: 'wait' }
    return null
  }
}
/** How its steps reach people. */
export function waysOf(graph: WorkflowGraph) {
  const ways = { email: false, phone: false }
  eachStep(graph.steps, s => { if (s.disabled) return; if (s.type === 'send_email') ways.email = true; if (s.type === 'send_sms' || s.type === 'ai_call' || (s.type === 'create_task' && ['call', 'sms'].includes(s.config.type))) ways.phone = true })
  return ways
}
/** Who can be added at all: whoever its steps can reach, and with a list whom it may write to. */
export function admission(w: Workflow, only?: string) {
  const ways = waysOf(liveGraph(w)), refuse = gate(w, only)
  return (p: Known): Refusal | null => {
    const no = ways.email ? addressNo(p, w.settings.sending, w.practice) : null
    if (ways.phone && !p.phone && (!ways.email || no)) return { reason: ways.email && !p.email ? 'No email address or phone number' : no ?? 'No phone number', kind: 'address' }
    if (no && !ways.phone) return { reason: no, kind: 'address' }
    return ways.email ? refuse(p) : null
  }
}

// ---- Adding ----

/** What an import says about someone, without what is already known about them. */
const BLANKS = ['firstName', 'lastName', 'jobTitle', 'website', 'address1', 'city', 'state', 'postalCode', 'country', 'timezone', 'companyId', 'phone', 'email', 'emailStatus'] as const
const UNSURE: Partial<Record<EmailStatus, string>> = { catch_all: 'Catch-all address', unknown: 'Nobody could check their address' }
/** From this many people on, their emails go out over the day and not all at once. */
const MANY = 11
/** How a hold starts when a tag was blank for someone. */
export const HOLE = 'Blank: '
/** What was blank may have been filled in. If not, they are held again when it is their turn. */
export function resumeHoles(which: SQL | undefined) {
  if (db.update(workflowPeople).set({ pausedAt: null, pausedReason: null }).where(and(which, sql`${workflowPeople.pausedReason} like ${`${HOLE}%`}`)).run().changes) changed('workflows')
}

/** It only spreads the emails out. Nobody is refused, held up or stopped because of it. */
function spreadOut(w: Workflow): WorkflowSettings {
  const { windows, dailyLimit, newPerDay } = protection().defaults, all = listMailboxes().filter(m => m.connected && !m.paused), main = all.find(m => m.main), { email } = w.settings
  const boxes = email?.mailboxes?.length || email?.mailboxTags?.length || sendsAs(email) ? {} : { mailboxes: main ? [main.id] : all.filter(m => openTo(m, makerOf(w))).map(m => m.id) }
  return { ...w.settings, sending: { ...DEFAULT_SENDING, timezone: getAccount().timezone, ...(windows && { windows }), ...(dailyLimit && { dailyLimit }), ...(newPerDay && { newPerDay }), ...SPREAD_ONLY }, email: { ...DEFAULT_EMAIL, ...email, ...boxes } }
}

const PART = 2000
type Adding = { limited: boolean; choose: (() => string | null) | null; batch: WorkflowPerson['batch']; skip: (reason: string, n?: number) => void; unsure: Map<string, EmailStatus>; added: Set<string>; made: string[]; back: number; spread: boolean }
function addSome(workflowId: string, input: PeopleInput, all: Adding, lookOnly: boolean) {
  const { limited, choose, batch, skip, unsure, added, made } = all, { by } = currentActor(), w = findWorkflow(workflowId)
  if (!w) return skip('The automation was deleted', input.contactIds!.length + input.rows!.length)
  const ways = waysOf(liveGraph(w)), refuse = admission(w)
  // Also those who were deleted. Added again they come back, but nobody gets anything a second time because of it.
  const here = new Map(withDeleted(() => db.all<{ contactId: string; id: string; open: number }>(sql`select p.contact_id contactId, p.id, (p.run_id is null and p.left_out is null) or coalesce(r.status in ('active', 'waiting'), 0) open from workflow_people p left join workflow_runs r on r.id = p.run_id where p.workflow_id = ${w.id}`)).map(p => [p.contactId, p]))
  const been = new Set(w.settings.allowReentry ? [] : withDeleted(() => db.select({ id: workflowRuns.contactId }).from(workflowRuns).where(and(eq(workflowRuns.workflowId, w.id), eq(workflowRuns.test, false))).all()).map(r => r.id))

  // First only looked at, because the owner may have to be asked about some of them before anything is saved.
  type New = { vars: Record<string, string>; /** Writes down what is new about them, and returns who they are. */ save: () => string }
  const add: New[] = [], news: (() => void)[] = [], away = new Set(db.select({ id: trash.id }).from(trash).all().map(t => t.id)), back: string[] = []
  const look = (p: Known, vars: Record<string, string>, save: () => string) => {
    if (added.has(p.id)) return skip('Already in it')
    const known = here.get(p.id)
    if (known?.open) {
      if (away.has(p.id)) back.push(p.id)
      // The same list again, maybe with better columns.
      if (Object.keys(vars).length) news.push(() => { db.update(workflowPeople).set({ vars: sql`json_patch(${workflowPeople.vars}, ${JSON.stringify(vars)})` }).where(eq(workflowPeople.id, known.id)).run(); resumeHoles(eq(workflowPeople.id, known.id)) })
      return skip('Already in it')
    }
    if (p.id && been.has(p.id)) return skip('They have been through it before')
    const no = refuse(p)
    if (no) return skip(no.reason)
    const doubt = ways.email && p.email && p.emailStatus ? UNSURE[p.emailStatus] : undefined
    if (doubt && input.unsure === 'leave_out') return skip(doubt)
    if (doubt) unsure.set(p.id || p.email!, p.emailStatus!)
    if (away.has(p.id)) back.push(p.id)
    if (p.id) here.set(p.id, { contactId: p.id, id: known?.id ?? '', open: 1 })
    add.push({ vars, save })
  }
  if (input.contactIds?.length) { const people = pickContacts(input.contactIds), gone = input.contactIds.length - people.length; for (const p of people) look(p, {}, () => p.id); if (gone) skip('Deleted since', gone) }
  if (input.rows?.length) {
    const byEmail = new Map<string, string>(), byPhone = new Map<string, string>(), firms = withDeleted(() => db.select({ id: companies.id, name: companies.name }).from(companies).all()), names = new Map(firms.toSorted((a, b) => Number(away.has(b.id)) - Number(away.has(a.id))).map(x => [x.name.trim().toLowerCase(), x.id])), listed = new Set<string>(), taken = new Set<string>()
    const everybody = withDeleted(() => db.select({ id: contacts.id, email: contacts.email, more: contacts.additionalEmails, phone: contacts.phone, phones: contacts.additionalPhones }).from(contacts).all())
    for (const p of away.size ? everybody.toSorted((a, b) => Number(away.has(a.id)) - Number(away.has(b.id))) : everybody) { for (const e of [p.email, ...p.more]) if (e && !byEmail.has(e)) byEmail.set(e, p.id); for (const x of [p.phone, ...p.phones]) if (x && !byPhone.has(x)) byPhone.set(x, p.id) }
    for (const { vars: given, ...raw } of input.rows) {
      const { type: _type, tags, email: typed, additionalEmails: _e, additionalPhones: _p, phone, companyName, emailStatus = null, ...row } = raw as Partial<Contact> & { name?: string; companyName?: string; tags?: string[] }
      const email = normalizeEmail(typed), vars = Object.fromEntries(Object.entries(given ?? {}).map(([k, v]) => [k.trim(), v.trim()]).filter(([k, v]) => k && v))
      const number = normalizePhone(phone), company = companyName?.trim(), known = (email && byEmail.get(email)) || (ways.phone && !email && number && byPhone.get(number)) || undefined
      if (email && !isAddress(email) && !(ways.phone && number)) { skip('Not a working email address'); continue }
      const values = clean({ ...row, dnd: undefined }), good = email && isAddress(email) ? email : null, free = number && !byPhone.has(number) && !taken.has(number) ? number : null
      if (free) taken.add(free)
      // The name of a company somebody does not see makes no link to it, or they would see it from then on.
      const theirs = company ? names.get(company.toLowerCase()) : undefined, notOurs = !!theirs && !seesAll([theirs])
      const companyId = () => { if (!company || notOurs) return values.companyId ?? null; const key = company.toLowerCase(); if (!names.has(key)) names.set(key, db.insert(companies).values({ name: company }).returning({ id: companies.id }).get().id); const id = names.get(key)!; if (away.delete(id)) bringBack([id]); return id }
      if (known && !seesAll([known])) { skip('Belongs to somebody else in your team'); continue }
      if (known) {
        const p = withDeleted(() => getContact(known)), found: Partial<Contact> = { ...values, phone: free ?? undefined, email: good && !byEmail.has(good) ? good : undefined, emailStatus: good === p.email || !p.email ? emailStatus : undefined }
        const patch: Partial<Contact> = Object.fromEntries(BLANKS.filter(k => !p[k] && found[k]).map(k => [k, found[k]])), asked = patch.email || patch.phone ? askedBefore([patch.email, patch.phone]) : null
        if (asked) patch.dnd = { ...p.dnd, ...asked }
        news.push(() => { const all = { ...patch, ...(!p.companyId && company && !notOurs && { companyId: companyId() }) }; if (Object.keys(all).length) db.update(contacts).set(all).where(eq(contacts.id, known)).run() })
        look({ ...p, ...patch }, vars, () => known)
        continue
      }
      // Twice in the same file is still one person.
      const key = good ?? number
      if (key && listed.has(key)) { skip('Already in it'); continue }
      const before = add.length
      look({ id: '', email: good, phone: free, dnd: askedBefore([good, free]) ?? {}, type: 'cold', sample: false, companyId: (!notOurs && theirs) || null, emailStatus }, vars, () => { const id = insertContact({ ...values, ...(limited ? { assignedId: by } : choose && { assignedId: choose() }), companyId: companyId(), email: good, emailStatus, phone: free, type: 'cold', source: input.source ?? values.source ?? 'Automation' }, tags); made.push(id); return id })
      if (add.length > before) for (const k of [good, number]) if (k) listed.add(k)
    }
  }
  all.spread = ways.email && !!w.settings.sending
  if (lookOnly || (unsure.size && !input.unsure)) return

  const spread = ways.email && !w.settings.sending && (input.spread ?? added.size + add.length >= MANY)
  // Automations stay quiet, as with any other import.
  runAs({ ...currentActor(), depth: 99 }, () => db.transaction(() => {
    if (back.length) bringBack(back)
    for (const write of news) write()
    for (const { vars, save } of add) {
      const contactId = save(), start = { source: input.source ?? 'your contacts', startAt: input.start?.at ?? null, batch, runId: null, leftOut: null, pausedAt: null, pausedReason: null, awayUntil: null }
      db.insert(workflowPeople).values({ workflowId: w.id, contactId, vars, memberId: by, ...start }).onConflictDoUpdate({ target: [workflowPeople.workflowId, workflowPeople.contactId], set: { ...start, vars: sql`json_patch(${workflowPeople.vars}, ${JSON.stringify(vars)})` } }).run()
      added.add(contactId)
    }
    if (add.length) db.update(workflows).set({ finishedAt: null, ...(spread && { settings: spreadOut(w) }) }).where(eq(workflows.id, w.id)).run()
  }))
  all.back += back.length
  all.spread ||= spread
  if (add.length) changed('workflows', 'contacts', 'companies', 'mailboxes')
}
/** Adds people by id or from a file, whether it is on, off or paused. Says who was left out and why. */
export async function addPeople(workflowId: string, input: PeopleInput): Promise<PeopleImport> {
  getWorkflow(workflowId)
  const { eyes } = currentActor(), limited = !!eyes && eyes.sees !== 'all', me = acting(), whose = input.to && !limited ? chooser(input.to) : null, { size, every } = input.start ?? {}, why = new Map<string, number>()
  if (me && input.to && !(input.to.kind === 'member' && input.to.id === me.id) && !can(me, 'give')) throw noRight('give')
  const all: Adding = {
    limited, choose: whose && (() => { const id = whose({ contactId: null, opportunityId: null }); return id && isHere(memberOf(id) ?? { status: 'left' }) ? id : null }),
    batch: size ? { id: crypto.randomUUID(), size, every: every ?? { amount: 1, unit: 'days' } } : null, skip: (reason, n = 1) => { why.set(reason, (why.get(reason) ?? 0) + n) }, unsure: new Map(), added: new Set(), made: [], back: 0, spread: false,
  }
  const people: { id?: string; row?: PersonRow }[] = [...[...new Set(input.contactIds)].map(id => ({ id })), ...(input.rows ?? []).map(row => ({ row }))]
  const go = (unsure: PeopleInput['unsure'], lookOnly = false) => inParts(people, PART, part => addSome(workflowId, { ...input, unsure, contactIds: part.flatMap(p => p.id ?? []), rows: part.flatMap(p => (p.row ? [p.row] : [])) }, all, lookOnly))
  const skipped = () => [...why].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count)
  const lookFirst = !input.unsure && people.length > PART
  await go(input.unsure, lookFirst)
  if (all.unsure.size && !input.unsure) return { added: 0, contactIds: [], skipped: skipped(), spread: all.spread, ask: (['catch_all', 'unknown'] as const).map(status => ({ status, count: [...all.unsure.values()].filter(s => s === status).length })).filter(a => a.count) }
  if (lookFirst) { why.clear(); await go('add') }
  if (whose) tellNew(all.made)
  if (all.added.size) void checkDomains(workflowId)
  return { added: all.added.size, back: all.back, contactIds: [...all.added], skipped: skipped(), spread: all.spread }
}
/** Looks up everyone's domain in the background, a few at a time, so that it is known before anyone is written to. Costs nothing. */
export async function checkDomains(workflowId: string) {
  const waiting = db.all<{ email: string }>(sql`select c.email from workflow_people p join contacts c on c.id = p.contact_id where p.workflow_id = ${workflowId} and ${TO_START} and c.email is not null and not c.sample`)
  const open = [...new Map(waiting.filter(p => lookedUp(p.email) == null).map(p => [domainOf(p.email), p.email])).values()]
  if (!open.length) return
  await Promise.all(Array.from({ length: 8 }, async () => { for (let email = open.pop(); email; email = open.pop()) await takesMail(email) }))
  changed('workflows')
}

// ---- Starting ----

/** So many at a time are ahead of their first email. Whatever comes before it, such as AI or a text, never runs for the whole list at once. */
export const AHEAD = 20
/** People who go right away, per look. */
const AT_ONCE = 200
/** Looked at per automation and look, also when most of them turn out to be left out. */
const MOST = 500
/** People who started and did not get an email yet. Those of a mailbox that is full or paused and those who have to wait until later, such as tomorrow, do not count, so they never hold up the others. */
function ahead(w: Workflow, now: number) {
  const all = db.all<{ box: string | null; n: number }>(sql`select p.mailbox_id box, count(*) n from workflow_runs r join workflow_people p on p.workflow_id = r.workflow_id and p.run_id = r.id
    where r.workflow_id = ${w.id} and r.status in ('active', 'waiting') and r.test = 0 and (r.status = 'active' or r.turn_at <= ${now}) and p.paused_at is null and r.contact_id not in ${lockedContactIds()} and (p.last_email_at is null or p.last_email_at < r.created_at) group by 1`)
  const total = all.reduce((n, g) => n + g.n, 0)
  if (total < AHEAD || w.practice) return total
  const senders = listSenders(w), stuck = (id: string | null) => { const s = id ? senders.get(id) : undefined; return !!id && (!s || !!s.why || !s.left) }
  return total - all.reduce((n, g) => n + (stuck(g.box) ? g.n : 0), 0)
}
/** Whoever is on a list and may start now does, a few at a time when their emails are spread out. Called every few seconds. */
export function startPeople(now = Date.now()) {
  // One automation that has a problem must not keep the others from starting.
  for (const { id } of db.all<{ id: string }>(sql`select w.id from workflows w where w.status = 'published' and exists (select 1 from workflow_people p where p.workflow_id = w.id and ${dueBy(now)})`)) try { startSome(id, now) } catch (err) { console.error('[people]', err) }
}
const dueBy = (now: number) => sql`${TO_START} and (p.start_at is null or p.start_at <= ${now})`
/** How many of a group may still start by now. */
const roomIn = (w: Workflow, group: NonNullable<WorkflowPerson['batch']>, now: number) => group.size - db.get<{ n: number }>(sql`select count(*) n from workflow_people p join workflow_runs r on r.id = p.run_id where p.workflow_id = ${w.id} and json_extract(p.batch, '$.id') = ${group.id} and r.created_at > ${w.practice ? now - MINUTE : shift(now, group.every, -1)}`).n
function startSome(id: string, now: number) {
  const w = getWorkflow(id), due = dueBy(now), s = w.settings.sending, paced = !!s && waysOf(liveGraph(w)).email
  let room = AT_ONCE
  if (paced) {
    if (!w.practice) {
      if (!isOpen(s, now)) return
      room = (s.newPerDay ?? s.dailyLimit) - db.get<{ n: number }>(sql`select count(*) n from workflow_runs where workflow_id = ${id} and test = 0 and created_at >= ${startOfDay(now, s.timezone)} and json_extract("trigger", '$.type') = 'manual'`).n
    }
    if (room > 0) room = Math.min(room, AHEAD - ahead(w, now))
  }
  if (room <= 0) return
  // A few at a time: how many of each group may still start. After a week asleep that is one group and not seven.
  const groups = new Map(db.all<{ id: string; size: number; every: string }>(sql`select distinct json_extract(p.batch, '$.id') id, json_extract(p.batch, '$.size') size, json_extract(p.batch, '$.every') every from workflow_people p where p.workflow_id = ${id} and ${due} and p.batch is not null`)
    .map(g => [g.id, roomIn(w, { ...g, every: JSON.parse(g.every) }, now)]))
  const full = [...groups].flatMap(([g, left]) => (left > 0 ? [] : [g]))
  for (const p of db.all<{ id: string; contactId: string; source: string | null; batch: string | null }>(sql`select p.id, p.contact_id contactId, p.source, json_extract(p.batch, '$.id') batch from workflow_people p where p.workflow_id = ${id} and ${due} ${full.length ? sql`and coalesce(json_extract(p.batch, '$.id'), '') not in ${listOf(full)}` : sql``} order by p.start_at, p.rowid limit ${MOST}`)) {
    if (room <= 0) break
    if (p.batch && !(groups.get(p.batch)! > 0)) continue
    const contact = findContact(p.contactId), no: Refusal | null = !contact ? { reason: 'Deleted since', kind: 'person' } : s && contact.sample && !w.practice ? { reason: 'Made up, from the sample data', kind: 'person' } : admission(w, contact.id)(contact)
    if (no?.kind === 'wait') { setPerson(p.id, { startAt: now + (w.practice ? 20_000 : HOUR) }); continue }
    const got = no ? { why: no.reason } : enrollAs(w, { contactId: p.contactId }, { type: 'manual', label: p.source ? `Added from ${p.source}` : 'Added by hand' })
    if ('why' in got) { setPerson(p.id, { leftOut: got.why }); continue }
    room--
    if (p.batch) groups.set(p.batch, groups.get(p.batch)! - 1)
  }
}

// ---- Changing them ----

const peopleOf = (workflowId: string, ids: string[]) => db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, workflowId), sql`${workflowPeople.id} in ${listOf(ids)}`)).all()
const GOING = ['active', 'waiting']
/** Holds, carries on, ends or labels them. Says for how many that was news. */
export function updatePeople(workflowId: string, { ids, action, interest }: { ids: string[]; action?: PersonAction; interest?: Interest | null }): number {
  getWorkflow(workflowId)
  const labelled = interest === undefined ? 0 : labelPeople(workflowId, ids, interest)
  if (!action) return labelled
  let n = 0
  db.transaction(() => {
    for (const p of peopleOf(workflowId, ids)) {
      const run = p.runId ? getRun(p.runId) : undefined, going = !!run && GOING.includes(run.status), open = going || (!p.runId && !p.leftOut)
      if (action === 'pause') { if (!open || (p.pausedAt && !p.pausedReason)) continue; setPerson(p.id, { pausedAt: Date.now(), pausedReason: null }) }
      else if (action === 'stop') {
        if (!open) continue
        setPerson(p.id, { pausedAt: null, pausedReason: null, ...(!going && { leftOut: `${doer()} stopped it` }) })
        if (going) endAll(p, 'stopped', `${doer()} stopped it`)
      } else if (action === 'skip') { if (run?.status !== 'failed') continue; skipFailed(run.id) }
      else if (p.pausedAt && open) setPerson(p.id, { pausedAt: null, pausedReason: null })
      else if (p.leftOut) setPerson(p.id, { leftOut: null, startAt: null })
      // Whoever unsubscribed or bounced stays out, whatever is clicked.
      else if (run?.status === 'failed') void retry(run.id)
      else if (run?.status !== 'removed' || run.outcome === 'bounced' || run.outcome === 'unsubscribed' || !revive(run)) continue
      n++
    }
    if (n && (action === 'resume' || action === 'skip')) setWorkflow(workflowId, { finishedAt: null })
  })
  if (n) changed('workflows', 'workflow-runs')
  return n + labelled
}
/** Takes them out, as if they had never been in it. What they got still counts. */
export function removePeople(workflowId: string, ids: string[]): number {
  getWorkflow(workflowId)
  const people = peopleOf(workflowId, ids)
  db.transaction(() => {
    for (const p of people) endAll(p, 'stopped', `${doer()} took them out`)
    db.delete(workflowPeople).where(and(eq(workflowPeople.workflowId, workflowId), sql`${workflowPeople.id} in ${listOf(ids)}`)).run()
  })
  changed('workflows', 'workflow-runs')
  return people.length
}

// ---- The table ----

const NEXT = sql`max(coalesce(r.turn_at, r.resume_at, p.start_at, 0), coalesce(p.away_until, 0))`
/** The + keeps SQLite on the few emails of each person. Without it, it walks through the whole automation for every one of them. */
const MINE = sql`s.contact_id = p.contact_id and +s.workflow_id = p.workflow_id and s.practice = k.practice and s.sent_at > 0`
const happened = (type: 'open' | 'click') => sql`(select count(*) from email_sends s join email_events e on e.message_id = s.message_id where ${MINE} and +e.type = ${type} and not e.machine)`
const COLUMNS: Record<string, SQL> = {
  name: sql`lower(trim(c.first_name || ' ' || c.last_name))`, email: sql`c.email`, company: sql`lower(o.name)`, companyName: sql`lower(o.name)`, jobTitle: sql`lower(c.job_title)`, status: STATUS, where: sql`r.step_id`, nextAt: sql`nullif(${NEXT}, 0)`, next: sql`nullif(${NEXT}, 0)`,
  interest: sql`p.interest`, answer: sql`coalesce(p.last_answer_at, p.interest_at)`, lastAnswerAt: sql`p.last_answer_at`, lastEmailAt: sql`p.last_email_at`, startedAt: sql`p.started_at`, createdAt: sql`p.created_at`, opens: sql`opens`, clicks: sql`clicks`, emails: sql`emails`, mailbox: sql`p.mailbox_id`, mailboxEmail: sql`p.mailbox_id`,
}
const STATUSES: PersonStatus[] = ['waiting', 'active', 'paused', 'replied', 'done', 'bounced', 'unsubscribed', 'stopped', 'failed']
const shows = (what: string) => (what === 'answered' ? sql`p.first_answer_at is not null` : what === 'interested' ? sql`p.interest in ${listOf(POSITIVE)}` : what === ONLY_INTERESTED ? sql`p.interest = 'interested'` : STATUSES.includes(what as PersonStatus) ? sql`${STATUS} = ${what}` : sql`p.interest = ${what}`)
const FROM = sql`from workflow_people p join workflows k on k.id = p.workflow_id join contacts c on c.id = p.contact_id left join companies o on o.id = c.company_id left join workflow_runs r on r.id = p.run_id`

export function listPeople(workflowId: string, q: PeopleQuery = {}): PeopleList {
  const w = getWorkflow(workflowId), words = (q.search ?? '').toLowerCase().split(/\s+/).filter(Boolean), shown = q.show?.split(',').filter(Boolean) ?? []
  const where = sql`where p.workflow_id = ${w.id} ${q.ids ? sql`and p.id in ${listOf(q.ids)}` : sql``} ${shown.length ? sql`and (${sql.join(shown.map(shows), sql` or `)})` : sql``} ${q.at ? sql`and (r.step_id = ${q.at} and r.status = 'failed' or exists (select 1 from workflow_runs x where x.contact_id = p.contact_id and +x.workflow_id = p.workflow_id and x.step_id = ${q.at} and x.status in ('active', 'waiting') and not x.test))` : sql``}
    ${sql.join(words.map(x => sql`and instr(lower(c.first_name || ' ' || c.last_name || ' ' || coalesce(c.email, '') || ' ' || coalesce(c.phone, '') || ' ' || coalesce(o.name, '')), ${x}) > 0`), sql` `)}`
  const by = COLUMNS[q.sort ?? ''] ?? COLUMNS.createdAt, down = q.dir ? q.dir === 'desc' : !q.sort
  const found = db.all<{ id: string; status: PersonStatus; companyName: string | null; opens: number; clicks: number; emails: number; conversationId: string | null; next: number | null }>(sql`select p.id, ${STATUS} status, o.name companyName, nullif(${NEXT}, 0) next, ${happened('open')} opens, ${happened('click')} clicks,
      (select count(*) from email_sends s where ${MINE}) emails, (select id from conversations where contact_id = p.contact_id) conversationId ${FROM} ${where} order by ${by} is null, ${by} ${down ? sql`desc` : sql`asc`}, p.rowid limit ${q.limit ?? 100} offset ${q.offset ?? 0}`)
  const counts: Record<string, number> = { all: 0, answered: 0, interested: 0 }, add = (key: string, n: number) => { counts[key] = (counts[key] ?? 0) + n }
  for (const g of db.all<{ status: PersonStatus; interest: Interest | null; answered: number; n: number }>(sql`select ${STATUS} status, p.interest, p.first_answer_at is not null answered, count(*) n from workflow_people p left join workflow_runs r on r.id = p.run_id where p.workflow_id = ${w.id} group by 1, 2, 3`)) {
    add('all', g.n); add(g.status, g.n)
    if (g.answered) add('answered', g.n)
    if (g.interest && POSITIVE.includes(g.interest)) add('interested', g.n)
    if (g.interest) add(g.interest === 'interested' ? ONLY_INTERESTED : g.interest, g.n)
  }
  const full = new Map(db.select({ p: workflowPeople, c: contacts, r: workflowRuns }).from(workflowPeople).innerJoin(contacts, eq(contacts.id, workflowPeople.contactId)).leftJoin(workflowRuns, eq(workflowRuns.id, workflowPeople.runId)).where(sql`${workflowPeople.id} in ${listOf(found.map(f => f.id))}`).all().map(r => [r.p.id, r])), say = teller(w)
  return {
    total: db.get<{ n: number }>(sql`select count(*) n ${FROM} ${where}`).n, counts,
    rows: found.map(({ id, status, companyName, next, ...more }): PersonView => {
      const { p, c, r } = full.get(id)!
      return { ...p, ...more, status, workflowName: w.name, ...say(p, r, status, next), contact: { id: c.id, name: `${c.firstName} ${c.lastName}`.trim() || c.email || c.phone || 'Unnamed', email: c.email, phone: c.phone, companyName, jobTitle: c.jobTitle, emailStatus: c.emailStatus } }
    }),
  }
}
/** What a tag is called in a sentence: "contact.first_name" and "firstName" are "first name". */
export const tagInWords = (tag: string) => `${/^assigned\./.test(tag) ? 'assigned person: ' : ''}${tag.split('.').at(-1)!.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase()}`
const skippedBy = db.select({ detail: workflowLogs.detail }).from(workflowLogs).where(and(eq(workflowLogs.runId, sql.placeholder('runId')), eq(workflowLogs.status, 'skipped'), inArray(workflowLogs.type, ['send_sms', 'send_email', 'ai_call']))).orderBy(desc(workflowLogs.createdAt)).limit(1).prepare()
/** For somebody who is through without ever getting a message: what kept it from them. */
const whyNothing = (runId: string) => skippedBy.get({ runId })?.detail?.replace(/^Skipped: (.)/, (_, x: string) => x.toUpperCase()) ?? null
/** Says where people are, for as many of one automation as are on screen. */
function teller(w: Workflow) {
  const graphs = new Map<string, { graph: WorkflowGraph; emails: ReturnType<typeof emailSteps> }>(), senders = once(() => listSenders(w)), locked = once(() => new Set(db.all<{ id: string }>(sql`select id from contacts where id in ${lockedContactIds()}`).map(c => c.id))), s = w.settings.sending
  const of = (versionId: string) => graphs.get(versionId) ?? graphs.set(versionId, (graph => ({ graph, emails: emailSteps(graph) }))(getVersion(versionId)!.graph)).get(versionId)!
  const groups = new Map<string, boolean>(), full = (g: NonNullable<WorkflowPerson['batch']>) => groups.get(g.id) ?? groups.set(g.id, roomIn(w, g, Date.now()) <= 0).get(g.id)!
  const hours = (at: number | null) => (at && s && !w.practice ? opening(s, Math.max(at, Date.now())) ?? at : at)
  return (p: WorkflowPerson, run: WorkflowRun | null, status: PersonStatus, next: number | null): Pick<PersonView, 'where' | 'note' | 'stepId' | 'nextAt' | 'mailboxEmail'> => {
    const box = p.mailboxId ? senders().get(p.mailboxId) : undefined, base = { stepId: null, nextAt: null, note: null, mailboxEmail: box?.email ?? null }
    const blank = p.pausedReason?.startsWith(HOLE) ? p.pausedReason.slice(HOLE.length).split(', ').map(tagInWords).join(', ') : null, hold = blank ? `On hold: ${blank} is blank` : 'On hold'
    if (!run) {
      if (p.leftOut) return { ...base, where: 'Never started', note: p.leftOut }
      if (p.pausedAt) return { ...base, where: hold, note: p.pausedReason }
      if (w.status !== 'published') return { ...base, where: w.status === 'paused' ? 'Starts when you carry on' : 'Starts when you turn it on' }
      const at = hours(Math.max(next ?? 0, Date.now()))!
      return { ...base, nextAt: at, where: at > Date.now() + MINUTE ? `Starts ${sayWhen(at)}` : p.batch && full(p.batch) ? 'Starts with a later group' : s && !w.practice ? 'In line to start' : 'Starts soon' }
    }
    const { graph, emails } = of(run.versionId), step = run.stepId ? locate(graph, run.stepId)?.step : undefined, at = { ...base, stepId: run.stepId }
    if (status === 'failed') return { ...at, where: `Failed: ${run.reason ?? 'something went wrong'}`, note: run.reason }
    if (!GOING.includes(run.status)) return { ...base, where: { replied: 'Replied', bounced: 'Their email bounced', unsubscribed: 'Unsubscribed', done: 'Went through all of it' }[status as string] ?? 'Stopped', note: run.reason && !['They replied', 'They answered'].includes(run.reason) ? run.reason : status === 'done' && !varsOf(run).sentAt ? whyNothing(run.id) : null }
    if (status === 'paused') return { ...at, where: hold, note: p.pausedReason }
    const { state } = varsOf(run), name = step ? stepTitle(step, graph, emails) : 'The end', inLine = run.turnAt != null, away = (p.awayUntil ?? 0) > Date.now()
    if (inLine && locked().has(p.contactId)) return { ...at, where: `Waiting ${UNTIL_UNLOCKED}` }
    const stuck = inLine && !w.practice && p.mailboxId && box?.why !== null ? `Waits for ${box ? `${box.email}, which ${box.why}` : 'a mailbox that was removed'}` : state?.box ? `Waits for ${state.box}` : null
    const note = stuck ?? (away ? (w.practice ? 'Away for now' : `Away until ${new Date(p.awayUntil! - DAY / 2).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: s?.timezone ?? getAccount().timezone })}`) : state?.note ?? null)
    // They go on as soon as it is there, so the time of the next look means nothing.
    if (!stuck && state?.label) return { ...at, note, where: state.label }
    return { ...at, note, nextAt: next ? (inLine || away ? hours(next) : next) : null, where: stuck ?? (state?.approvalId ? `Waits for ${yesOf(state.askedId)} to ${name}` : inLine ? `In line for ${name}` : name) }
  }
}

/** Every automation one person is or was in, the ones they are still in first. */
export function personsOf(contactId: string): PersonView[] {
  const rows = db.all<{ id: string; workflowId: string }>(sql`select p.id, p.workflow_id workflowId from workflow_people p left join workflow_runs r on r.id = p.run_id where p.contact_id = ${contactId} order by ${STATUS} in ('waiting', 'active', 'paused') desc, coalesce(p.started_at, p.created_at) desc, p.rowid desc`)
  return rows.flatMap(({ id, workflowId }) => listPeople(workflowId, { ids: [id] }).rows)
}

// ---- What happened ----

const NOTE = 'campaign_note'
/** Something the CRM did by itself. Shows in the activity of the automation. */
export const addNote = (workflowId: string, title: string) => { db.insert(activities).values({ type: NOTE, title, actor: 'campaign', meta: { workflowId } }).run(); changed('workflows', 'activities') }
export type ActivityQuery = { type?: string; before?: number; limit?: number; personId?: string }
/** What happened to its emails, newest first. */
export function listActivity(workflowId: string, { type, before = Number.MAX_SAFE_INTEGER, limit = 50, personId }: ActivityQuery = {}): Activity[] {
  const w = getWorkflow(workflowId), most = Math.min(limit, 500), kinds = type?.split(','), wanted = (kind: string) => !kinds || kinds.includes(kind)
  const mine = sql`s.workflow_id = ${w.id} and s.practice = ${Number(w.practice)} and s.sent_at > 0 ${personId ? sql`and s.contact_id = (select contact_id from workflow_people where id = ${personId})` : sql``}`
  const parts = [
    wanted('sent') && sql`select * from (select s.message_id id, 'sent' type, s.sent_at at, s.contact_id contactId, s.step_id stepId, s.variant_id variantId, null url, 0 machine, null detail, null ref from email_sends s where ${mine} and s.sent_at < ${before} order by s.sent_at desc limit ${most})`,
    (!kinds || kinds.some(k => k !== 'sent' && k !== 'note')) && sql`select * from (select e.id, e.type, e.at, s.contact_id contactId, s.step_id stepId, s.variant_id variantId, e.url, e.machine, e.detail, e.ref from email_sends s join email_events e on e.message_id = s.message_id where ${mine} and e.at < ${before} ${kinds ? sql`and e.type in ${listOf(kinds)}` : sql``} order by e.at desc limit ${most})`,
    wanted('note') && !personId && sql`select * from (select id, 'note' type, created_at at, null contactId, null stepId, null variantId, null url, 0 machine, title detail, null ref from activities where type = ${NOTE} and json_extract(meta, '$.workflowId') = ${w.id} and created_at < ${before} order by created_at desc limit ${most})`,
  ].filter(p => p !== false)
  if (!parts.length) return []
  const found = db.all<{ id: string; type: Activity['type']; at: number; contactId: string | null; stepId: string | null; variantId: string | null; url: string | null; machine: number; detail: string | null; ref: string | null }>(sql`select * from (${sql.join(parts, sql` union all `)}) order by at desc, id limit ${most}`)
  const said = found.flatMap(f => (f.ref?.startsWith('message:') ? [f.ref.slice(8)] : []))
  const who = new Map(db.select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName, email: contacts.email, conversationId: conversations.id }).from(contacts).leftJoin(conversations, eq(conversations.contactId, contacts.id)).where(sql`${contacts.id} in ${listOf([...new Set(found.flatMap(f => f.contactId ?? []))])}`).all().map(p => [p.id, p]))
  const answers = new Map(db.select({ id: messages.id, body: messages.body }).from(messages).where(sql`${messages.id} in ${listOf(said)}`).all().map(m => [`message:${m.id}`, m.body.replace(/\s+/g, ' ').trim().slice(0, 200)]))
  // An email that was changed since is still that email, and one that was deleted is only known by what is live.
  const emails = [...emailSteps(w.draft), ...emailSteps(liveGraph(w))]
  return found.map(({ contactId, stepId, variantId, machine, ref, ...f }) => {
    const p = who.get(contactId ?? ''), email = emails.find(e => e.step.id === stepId), all = email ? wordingsOf(email.step) : [], variant = all.findIndex(v => v.id === variantId)
    return { ...f, machine: !!machine, contactId: p ? contactId : null, name: p ? `${p.first} ${p.last}`.trim() || p.email || 'Unnamed' : contactId ? 'Deleted contact' : w.name, email: p?.email ?? null, step: email?.name ?? null, variant: variant < 0 || all.length < 2 ? null : wordingLetter(variant), detail: f.detail ?? answers.get(ref ?? '') ?? null, conversationId: p?.conversationId ?? null }
  })
}

/** People of this automation who are still in it, or on the list. For what the engine has to tell all of them. */
export const stillIn = (contactId: string) => db.select({ p: workflowPeople, w: workflows }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId)).leftJoin(workflowRuns, eq(workflowRuns.id, workflowPeople.runId))
  .where(and(eq(workflowPeople.contactId, contactId), sql`((${workflowPeople.runId} is null and ${workflowPeople.leftOut} is null) or ${workflowRuns.status} in ('active', 'waiting'))`)).all()
/** Every run of theirs ends, because each appointment has one of its own. The one they are known by comes last and stays that. */
function endAll(p: WorkflowPerson, outcome: NonNullable<WorkflowRun['outcome']>, reason: string) {
  const run = p.runId ? getRun(p.runId) : undefined
  if (!run) return false
  for (const r of goingRuns(and(eq(workflowRuns.workflowId, p.workflowId), eq(workflowRuns.contactId, p.contactId), ne(workflowRuns.id, run.id)))) endRun(r, outcome, reason)
  return endRun(run, outcome, reason)
}
/** Over for someone, whether they had started or not. Says whether that is news. */
export function endPerson(p: WorkflowPerson, outcome: NonNullable<WorkflowRun['outcome']>, reason: string) {
  if (p.runId) return endAll(p, outcome, reason)
  if (p.leftOut) return false
  setPerson(p.id, { leftOut: reason })
  return true
}
