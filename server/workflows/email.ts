import { createHash } from 'node:crypto'
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import { DEFAULT_EMAIL, sendsAs, type EmailPreview, type Wording } from '../../shared/campaigns.ts'
import type { ContactView, EmailSettings, MessageView, Workflow, WorkflowGraph, WorkflowRun, WorkflowStep } from '../../shared/types.ts'
import { isLink } from '../../shared/needs.ts'
import { emailsBefore, emailSteps, onlyEmailsAhead, outputsBefore, startsWithEmail, threadOf, wordingsOf } from '../../shared/workflows.ts'
import { requestApproval } from '../ai/approvals.ts'
import { db, emailSends, files, messages, workflowPeople, workflowRuns } from '../db/index.ts'
import { asSeen, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { senderOf, WAITING } from '../providers/google.ts'
import { emailProvider } from '../providers/index.ts'
import { findAppointment } from '../services/calendars.ts'
import { everybodyAt, findContact } from '../services/contacts.ts'
import { buildContext, inWords } from '../services/context.ts'
import { optOut } from '../services/email-dress.ts'
import { forgetUnsent } from '../services/email-log.ts'
import { isBlank, tagsIn, write, type Reader, type Written } from '../services/email-text.ts'
import { getFile, onItsWay } from '../services/files.ts'
import { listMailboxes, restMailbox } from '../services/mailboxes.ts'
import { alone, nameOf } from '../services/members.ts'
import { deliver, retryMessage, sendMessage } from '../services/messages.ts'
import { blockedAs, BLOCKED } from '../services/never-email.ts'
import { canSendNow, companyFull, plainText, resting } from '../services/protection.ts'
import { getAccount } from '../lib/settings.ts'
import { boxFor, dealTo, listSenders, switchedOff, theirBox } from './boxes.ts'
import { locate } from './graph.ts'
import { addressNo, companyKeys, gate, HOLE, isAddress, tagInWords, takesMail } from './people.ts'
import { HOUR, isOpen, MINUTE, pickWording, startOfDay, usable } from './plan.ts'
import { alertOnce, findPerson, getWorkflow, setPerson } from './runs.ts'
import { aboutNothing, aboutVisit, afterApproval, asks, assertFilled, assertUnderCap, attached, firstName, goesLater, LATER, notThere, outOfHours, plain, resumed, short, skip, text, untilSetUp, waitsFor, waitsForLink, type Hold, type Outcome, type Plan, type Visit } from './steps.ts'
import { keepers, yesOf } from './team.ts'
import { sayWhen } from './time.ts'

// ---- What it says ----

/** One email per person, step and lap, ever: whatever crashes in between, asking for the same id again never sends a second one. */
export function messageId(runId: string, stepId: string, laps = 0) {
  const h = createHash('sha256').update(`${runId}:${stepId}:${laps}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}
export const lookOf = (w: Pick<Workflow, 'settings'>): EmailSettings => ({ ...DEFAULT_EMAIL, ...w.settings.email })
/** "You" in an email is whoever the mailbox belongs to. `memberId`: it goes out as this teammate. */
function readerOf(ctx: Record<string, any>, vars: Record<string, string>, mailboxId?: string, email?: string, memberId?: string | null): Reader {
  const who = memberId ? buildContext({}, memberId).user : null, said = inWords(ctx)
  const name: string = who ? listMailboxes().find(m => m.id === mailboxId)?.name.trim() || who.name : mailboxId ? senderOf(mailboxId).name : ''
  return { ctx: { ...said, user: { ...said.user, ...who, ...(name && { name, first_name: name.split(' ')[0] }), ...(email?.includes('@') && { email }) } }, vars }
}
const seedOf = (stepId: string, contactId: string) => `${contactId}:${stepId}`
const replyTo = (subject: string) => `Re: ${subject.replace(/^(\s*re\s*:)+\s*/i, '')}`
/** The last email this run really got out, whatever step or path that was. One that came back was never read. */
const lastOf = (run: Pick<WorkflowRun, 'id'>) => db.select({ subject: messages.subject, threadId: messages.threadId, at: emailSends.sentAt }).from(messages).innerJoin(emailSends, eq(emailSends.messageId, messages.id))
  .where(and(eq(messages.runId, run.id), eq(messages.channel, 'email'), eq(messages.direction, 'out'), sql`${emailSends.sentAt} > 0`, isNull(emailSends.bouncedAt))).orderBy(desc(emailSends.sentAt), sql`${emailSends}.rowid desc`).limit(1).get()
/** Nothing went out yet, but an email from them started this: that one, or else the last one there was. Whoever was put in by hand has to have written, or it would land in a thread about something else. */
const startedWith = (c: Visit) => (startsWithEmail(c.graph) ? db.select({ subject: messages.subject, threadId: messages.threadId, at: messages.createdAt }).from(messages)
  .where(and(eq(messages.contactId, c.run.contactId!), eq(messages.channel, 'email'), sql`${messages.status} not in ('failed', 'scheduled')`, ['manual', 'workflow'].includes(String(c.run.trigger.type)) ? eq(messages.direction, 'in') : undefined)).orderBy(desc(eq(messages.id, c.vars.messageId ?? '')), desc(messages.createdAt)).limit(1).get() : undefined)

// ---- Standing in line ----

const SOON = 20_000
/** In line for an email from `at` on. `note` is why it takes longer than their place in line. */
const line = (c: Visit, at: number, what: string, note?: string): Hold => ({ until: null, for: { type: 'turn' }, turnAt: at, what, state: note ? { note } : {} })
function inLine(c: Visit): Hold {
  const person = findPerson(c.w.id, c.run.contactId)!
  dealTo(c.w, person)
  const last = lastOf(c.run)?.at
  return line(c, Math.max(c.now, last ? last + (c.practice ? MINUTE / 4 : HOUR) : 0, person.awayUntil ?? 0), 'for its turn')
}
/** This email cannot reach them. A text or a call later on still can, and without one it is over for them. */
const cannot = (c: Visit, reason: string, outcome: 'stopped' | 'bounced' = 'stopped'): Outcome =>
  onlyEmailsAhead(c.graph, c.step.id) ? { status: 'skipped', detail: `Skipped: ${reason[0].toLowerCase()}${reason.slice(1)}`, over: { outcome, reason } } : skip(`${reason[0].toLowerCase()}${reason.slice(1)}`)
const out = (outcome: NonNullable<NonNullable<Outcome['over']>['outcome']>, reason: string | null, detail: string): Outcome => ({ status: 'skipped', detail, over: { outcome, reason } })

/** What already came of the emails to this person. Usually long dealt with. This is for when the CRM closed in the very moment it heard of it. */
function heardAlready(c: Visit): Outcome | null {
  const had = db.select({ reply: emailSends.repliedAt, bounce: emailSends.bouncedAt, stop: emailSends.unsubscribedAt }).from(emailSends).where(and(eq(emailSends.contactId, c.run.contactId!), eq(emailSends.workflowId, c.w.id), eq(emailSends.practice, c.practice), sql`${emailSends.sentAt} > 0`)).all()
  const since = c.run.createdAt
  if (had.some(s => s.stop && s.stop >= since)) return out('unsubscribed', 'They unsubscribed', 'They unsubscribed')
  if (had.some(s => s.bounce && s.bounce >= since)) return cannot(c, 'An email to them bounced before', 'bounced')
  // What an earlier step already used, or from before the owner let them carry on, does not count against them.
  if (c.settings.stopOnResponse && had.some(s => s.reply && s.reply > Math.max(c.vars.seen ?? 0, since))) return out('replied', 'They replied', 'They replied')
  return null
}

// ---- One email ----

/** Copies that may go out: nobody who asked for no emails or is on the never-email list. A mistyped one is left out, because the person it is for did nothing wrong. */
export function copies(c: Visit, contact: ContactView, ...lists: (string[] | string | undefined)[]) {
  const all = [...new Set(lists.flat().flatMap(l => (l ?? '').split(',')).map(a => a.trim()).filter(Boolean))], bare = (a: string) => (/<([^<>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase()
  return all.filter(a => { const address = bare(a); return isAddress(address) && address !== contact.email && !blockedAs(address) && !everybodyAt({ email: address }).some(who => who.dnd.all || who.dnd.email) }).join(', ') || undefined
}
/** The next email of an automation: as a new one or as an answer to the last, from whichever mailbox the person belongs to, now or when it is their turn. */
export async function emailStep(visit: Visit): Promise<Plan> {
  const c = resumed(visit), { config, run, w, step, graph } = c, look = lookOf(w)
  if (c.state.approvalId) return afterApproval(c, 'email')
  if (c.vars.mute) return skip('the time it was meant for has passed')
  const contact = findContact(run.contactId)!, waits = c.paced && !(config.approve && !c.practice), box = c.turn?.box
  const texts = [config.subject, config.html, ...wordingsOf(step).flatMap(x => [x.subject, x.html])]
  if (aboutNothing(c, ...texts)) return skip('the appointment it is about was cancelled')
  const over = c.test ? null : gotAlready(c) ?? heardAlready(c)
  if (over) return over
  const no = addressNo(contact, waits ? w.settings.sending : null, c.practice) ?? (box && !c.practice && !contact.sample && await takesMail(contact.email!) === false ? `Nothing takes email at ${contact.email!.split('@')[1]}` : null)
  if (no) return c.test ? skip(no.toLowerCase()) : cannot(c, no, no === BLOCKED.bounced ? 'bounced' : 'stopped')
  // As a person of the team. Whoever got an email from one of them keeps hearing from that one.
  const known = c.test ? undefined : findPerson(w.id, contact.id), as = known?.firstEmailAt && known.mailboxId ? null : theirBox(w, contact.id)
  if (as && 'skip' in as) return skip(as.skip)
  if (waits) {
    if (!box) return inLine(c)
    const refused = refusedNow(c, contact)
    if (refused) return refused
    // It may have stood behind slow ones since it was called up. By now the hours can be over, or its mailbox full.
    const mine = c.practice ? null : listMailboxes().find(m => m.id === box.id)
    if (!c.practice && !(mine && isOpen(w.settings.sending!, Date.now()) && canSendNow(mine, Date.now(), w.settings.sending).ok)) { c.turn!.done('enough'); return line(c, c.now, 'for its turn') }
  } else {
    const later = outOfHours(c)
    if (later) return later
  }

  // Null: made before there was a choice, so Google puts it with the last one that has the same subject.
  const thread = threadOf(graph, step) ?? null, mine = thread === 'reply' && !c.test ? lastOf(run) : undefined, theirs = thread === 'reply' && !mine ? startedWith(c) : undefined, earlier = mine ?? theirs
  if (thread === 'reply' && !c.test && !earlier) return skip('there is no earlier email to reply to')
  // Their email is answered from the mailbox they wrote to.
  const from = box ?? (c.test || theirs ? undefined : boxFor(w, contact.id, contact.sample || c.practice))
  if (from && 'skip' in from) return skip(from.skip)
  if (from && 'wait' in from) return heldBy(c, from.wait)
  const memberId = !sendsAs(look) || theirs ? null : as ? as.memberId : listMailboxes().find(m => m.id === from?.id)?.memberId, note = as?.why && !c.test && from?.id ? `. ${as.why[0].toUpperCase()}${as.why.slice(1)}, so it went out from ${listMailboxes().find(m => m.id === from.id)?.email ?? 'the usual mailbox'}` : ''
  const off = theirs && !box && !c.practice && !contact.sample ? switchedOff(contact.id) : null
  if (off) return heldBy(c, off)
  const before = c.test ? null : writtenBefore(c, texts, box)
  if (before && ('detail' in before || 'what' in before)) return before
  const old = before && 'send' in before ? before : null

  const all = wordingsOf(step), able = all.filter(x => usable(x) && !w.wordingsOff.includes(`${step.id}/${x.id}`))
  if (!able.length) return skip(all.some(usable) ? 'every wording of this email is switched off' : 'this email has no text')
  // One that is written and still waits for another try has its wording already, so it counts too.
  const sent = db.select({ n: sql<number>`count(*)` }).from(emailSends).where(and(eq(emailSends.workflowId, w.id), eq(emailSends.stepId, step.id), or(eq(emailSends.practice, c.practice), eq(emailSends.sentAt, 0)))).get()!.n
  const wording = (before && 'wordingId' in before && able.find(x => x.id === before.wordingId)) || pickWording(step.id, able, c.test ? 0 : sent)!
  assertFilled(c, wording.subject, wording.html)
  // What a reply has for a subject is not used, so a tag in there that is blank does no harm.
  const mail = write(thread === 'reply' ? { ...wording, subject: '' } : wording, readerOf(c.ctx, c.ctx.lead, from?.id, box?.email, memberId), seedOf(step.id, contact.id)), missing = mail.missing.filter(tag => !c.practice || !isLink(tag)), empty = !mail.text && !/<img/i.test(mail.html)
  // In practice a link of yours that is not there yet stays blank, so the rest can be tried.
  const later = waitsFor(c, missing) ?? waitsForLink(c, [wording.subject, wording.html])
  if (later) return later
  const subject = thread === 'reply' ? replyTo(earlier?.subject ?? subjectBefore(c) ?? '') : mail.subject
  if (waits && (missing.length || empty || !subject)) {
    // Nobody from a list gets an email with a hole in it. Filled in, they are back in line right where they were.
    setPerson(findPerson(w.id, contact.id)!.id, { pausedAt: Date.now(), pausedReason: `${HOLE}${missing.join(', ') || (empty ? 'the whole email' : 'the subject')}` })
    return line(c, c.now, `until ${missing.map(tagInWords).join(', ') || 'the email'} is filled in`)
  }
  if (empty) throw new AppError('The message is empty once its merge tags are filled in')

  const shown = `${subject}\n\n${plain(mail.html)}`, output = { subject }, fileIds = attached(c)
  // Written now it would only be planned, so everyone after them would be called up too, and all of it would leave at once when the file is here.
  if (waits && fileIds?.some(id => onItsWay(getFile(id)))) return line(c, c.now + 5 * MINUTE, 'for its attachment', 'Waits for its attachment, which is still on its way from another computer')
  const args = {
    contactId: contact.id, subject, body: mail.text, html: mail.html, cc: copies(c, contact, text(c, config.cc), look.cc), bcc: copies(c, contact, look.bcc), fileIds, mailboxId: from?.id,
    threadId: thread === 'new' ? '' : earlier?.threadId ?? undefined, origin: { variantId: wording.id, paced: waits, tracksOpens: look.trackOpens, tracksClicks: look.trackClicks },
  }
  if (config.approve && !c.practice) return {
    would: `ask ${alone() ? 'you' : nameOf(asks(c)!)} before sending this email: ${shown}`, output,
    act: () => { const asked = requestApproval({ askedId: asks(c), tool: 'send_email', args, title: `Email ${contact.name}: ${short(subject)}`, contactId: contact.id }); return { until: null, what: `for ${yesOf(asked.askedId)} before sending: ${short(shown)}`, state: { approvalId: asked.id, askedId: asked.askedId } } },
  }
  return {
    would: `send this email: ${shown}`, output, plays: true, id: messageId(run.id, step.id, c.vars.laps), again: true,
    send: id => goOut(c, shown, note, output, () => (old ? old.send() : sendMessage({ id, channel: 'email', practice: c.practice, ...args }))),
  }
}
const THEIR_SUBJECT = '[the subject of their email]'
/** In a test nothing went out, so a reply shows the subject of the email that would have come before it. */
function subjectBefore(c: Visit) {
  const ids = emailsBefore(c.graph, c.step.id).ids
  return ids.map(id => c.vars.steps?.[id]?.subject as string | undefined).findLast(s => s) ?? (ids.length || !startsWithEmail(c.graph) ? wordingsOf(locate(c.graph, ids.at(-1) ?? '')?.step ?? c.step)[0].subject : THEIR_SUBJECT)
}

/** Why someone whose turn it is gets nothing now, or nothing any more. */
function refusedNow(c: Visit, contact: ContactView): Outcome | Hold | null {
  const { w, run } = c, sending = w.settings.sending!, person = findPerson(w.id, contact.id)!
  if (contact.sample && !c.practice) return out('stopped', 'Made up, from the sample data', 'Skipped: made up, from the sample data')
  const no = gate(w, contact.id)(contact, !person.lastEmailAt || person.lastEmailAt < run.createdAt)
  if (no?.kind === 'wait') return line(c, c.now + (c.practice ? SOON : HOUR), 'because they wrote last and nobody answered yet', no.reason)
  if (no) return out('stopped', no.reason, `Skipped: ${no.reason}`)
  const most = c.practice ? null : companyFull(contact.id, companyKeys(contact), c.now, { workflowId: w.id, most: sending.perCompanyDay })
  return most ? line(c, startOfDay(c.now, getAccount().timezone, 1), 'until tomorrow', `Waits until tomorrow. ${most === 1 ? 'Someone' : `${most} people`} at their company got an email today`) : null
}
/** The mailbox they know cannot send. They wait for it, because an answer to another one would look odd. */
export function heldBy(c: Visit, box: string): Hold {
  alertOnce(`box:${c.w.id}:${box}`, 24 * HOUR, `"${c.w.name}" waits for ${box}`, { body: 'People who got an email from there hear from it again. Put it right under Mailboxes, or let them go on from another one in the settings of the automation.', link: `/workflows/${c.w.id}?tab=settings`, to: [...keepers(c.w), ...listMailboxes().filter(m => m.memberId && box.startsWith(`${m.email},`)).map(m => m.memberId!)] })
  const until = c.now + 15 * MINUTE
  return { until, what: `for ${box}. Trying again ${sayWhen(until)}`, state: { ...c.state, label: undefined, box } }
}

/** This very email went out on an earlier try. */
export function gotAlready(c: Visit): Outcome | null {
  const known = db.select({ status: messages.status, subject: messages.subject, at: messages.createdAt }).from(messages).where(eq(messages.id, messageId(c.run.id, c.step.id, c.vars.laps))).get()
  // Also one that was only found in Sent after the CRM had closed. So this is when we last wrote to them, and an answer to it counts.
  return known && ['sent', 'delivered'].includes(known.status) ? skip('they already got this email', { output: { subject: known.subject }, vars: { sentAt: Math.max(c.vars.sentAt ?? 0, known.at) } }) : null
}
/** This very email was written on an earlier try. It keeps its words, and goes out from the mailbox it was written for or not at all. `texts`: what the step says. */
export function writtenBefore(c: Visit, texts: (string | undefined)[], box?: { id: string }): Hold | Outcome | { send: () => Promise<MessageView> } | { wordingId: string | null } | null {
  const id = messageId(c.run.id, c.step.id, c.vars.laps), before = db.select().from(messages).where(eq(messages.id, id)).get()
  if (!before) return null
  const own = before.mailboxId ?? 'main', tried = !!before.rfcMessageId, visit = findAppointment(c.run.appointmentId)
  // The CRM was closed for a while in the middle of it.
  if (aboutVisit(texts) && visit && visit.startAt > before.createdAt && visit.startAt <= c.now) return skip('the appointment began before it could go out')
  // Gmail never saw it, so it is simply written again, from whoever has the turn. With the wording it had, or the split between them would tip over.
  if (!tried && before.status === 'failed') {
    const wordingId = db.select({ id: emailSends.variantId }).from(emailSends).where(eq(emailSends.messageId, id)).get()?.id ?? null
    db.update(files).set({ messageId: null }).where(eq(files.messageId, id)).run()
    db.delete(messages).where(eq(messages.id, id)).run()
    forgetUnsent([id])
    return { wordingId }
  }
  if (box && own !== box.id && before.provider !== 'practice') {
    // Only its own mailbox can tell whether that try worked after all, so nobody else may send it again.
    const s = listSenders(c.w).get(own)
    if (!s) return cannot(c, 'This email may have gone out from a mailbox that was removed since')
    setPerson(findPerson(c.w.id, c.run.contactId)!.id, { mailboxId: own })
    return s.why ? line(c, c.now + HOUR, `for ${s.email}`, `Waits for ${s.email}, which ${s.why}`) : line(c, c.now, 'for its turn')
  }
  return { send: () => (before.status === 'failed' ? retryMessage(id) : deliver(id)) }
}

// ---- After it went out, or did not ----

/** How often the email of a run was tried in a row, since the CRM started. */
const tries = new Map<string, number>()
export const forgetTries = (runId: string) => { tries.delete(runId) }
const TOO_MANY = /too many emails/i, GMAIL_OFF = /turned off in your Google project/i, REFUSED = /did not accept one of the email addresses|is not an email address/i, MAILBOX_OFF = /not connected|connection dropped|did not answer/i

async function goOut(c: Visit, shown: string, note: string, output: Record<string, unknown>, send: () => Promise<MessageView>): Promise<Outcome | Hold> {
  const { run, turn } = c, contactId = run.contactId!
  if (!turn && !c.practice) assertUnderCap(contactId, firstName(c))
  if (turn) { const person = findPerson(c.w.id, contactId)!; if (person.mailboxId !== turn.box.id) setPerson(person.id, { mailboxId: turn.box.id, mailboxAt: Date.now() }) }
  let m: MessageView | undefined, error = ''
  try { m = await (turn ? runAs({ actor: 'campaign', runId: run.id, depth: run.depth }, send) : send()) } catch (err) {
    if (!(err instanceof AppError)) throw err
    // A message that was refused before it was written. Without a turn that is the same trouble as ever.
    if (!turn && notThere(err, 'email')) return untilSetUp(c, 'email')
    if (!turn) throw err
    error = err.message
  }
  if (m && m.status !== 'failed') {
    tries.delete(run.id)
    turn?.done('sent')
    return { detail: `Sent email: ${shown}${m.simulated ? ' (practice, not really sent)' : ''}${note}`, output, vars: { sentAt: m.createdAt } }
  }
  error ||= m?.error ?? ''
  if (turn) return putBack(c, error, messageId(run.id, c.step.id, c.vars.laps))
  if (m && goesLater(error)) return { detail: `${LATER}: ${shown}`, output, vars: { sentAt: m.createdAt } }
  if (REFUSED.test(error)) return cannot(c, 'Gmail does not take their address')
  throw new AppError(error || 'It could not be sent')
}
/** It did not go out in its turn. Either the mailbox is the trouble, and then nobody loses their place, or it is this person. */
function putBack(c: Visit, error: string, id: string): Outcome | Hold {
  const { run, w } = c, turn = c.turn!, waiting = Object.values(WAITING).some(why => error.includes(why)), refused = TOO_MANY.test(error) || GMAIL_OFF.test(error), person = findPerson(w.id, run.contactId)
  // This try or an earlier one may have worked after all, and then what is written stays.
  const tried = !!db.select({ id: messages.rfcMessageId }).from(messages).where(eq(messages.id, id)).get()?.id
  // Google never took it, so it is written again when its time comes, from any mailbox. Left here, it would go out by itself at any hour as soon as Google is back.
  if (!tried && (waiting || refused)) { db.update(files).set({ messageId: null }).where(eq(files.messageId, id)).run(); db.delete(messages).where(and(eq(messages.id, id), eq(messages.status, 'failed'))).run(); forgetUnsent([id]) }
  else if (waiting) db.update(messages).set({ error: 'The mailbox could not be reached. It is tried again by itself.' }).where(eq(messages.id, id)).run()
  if (waiting || refused || MAILBOX_OFF.test(error)) {
    if (TOO_MANY.test(error)) restMailbox(turn.box.id)
    else resting.set(turn.box.id, Date.now() + (refused ? 2 * HOUR : 10 * MINUTE))
    // With set shares they are its people, whatever happens. Otherwise someone new goes to whoever is free.
    // The same when it goes out as a person of the team: nobody else ever takes theirs.
    if (person && !w.settings.email?.shares && !sendsAs(w.settings.email) && (!person.lastEmailAt || person.lastEmailAt < run.createdAt)) setPerson(person.id, { mailboxId: null, mailboxAt: null })
    turn.done('enough')
    return line(c, Date.now(), `because ${turn.box.email} could not send. ${error}`)
  }
  const n = (tries.get(run.id) ?? 0) + 1
  tries.set(run.id, n)
  if (REFUSED.test(error)) return cannot(c, 'Gmail does not take their address')
  if (n >= 3) throw new AppError(`Could not be sent. ${error}`)
  return line(c, Date.now() + (c.practice ? SOON : n * HOUR), `to try it again. ${error}`, `Did not go out. ${error}`)
}

// ---- Looking at it before it goes out ----

const SOMEONE = { first_name: 'Alex', last_name: 'Morgan', name: 'Alex Morgan', email: 'alex@example.com', phone: '(415) 555-0100', company_name: 'Example Company', job_title: 'Owner', website: 'example.com', city: 'Denver', state: 'CO', country: 'United States' }
/** `personId` is a row of workflow_people. Without one it is whoever is next, or an example. `mailboxId`: as it would go out from there. Left out, it is one the automation uses. */
export type EmailAsk = { stepId: string; wordingId: string; personId?: string; mailboxId?: string }
function draft(workflowId: string, { stepId, wordingId, personId, mailboxId }: EmailAsk) {
  const w = getWorkflow(workflowId), step = emailSteps(w.draft).find(e => e.step.id === stepId)?.step, wording = step && wordingsOf(step).find(x => x.id === wordingId)
  if (!wording) throw notFound('Email')
  const stillIn = sql`((${workflowPeople.runId} is null and ${workflowPeople.leftOut} is null) or ${workflowRuns.status} in ('active', 'waiting'))`
  // Also for a test email, which goes to whatever address somebody types in.
  const person = asSeen(() => db.select({ p: workflowPeople, run: workflowRuns }).from(workflowPeople).leftJoin(workflowRuns, eq(workflowRuns.id, workflowPeople.runId))
    .where(and(eq(workflowPeople.workflowId, w.id), personId ? eq(workflowPeople.id, personId) : stillIn)).orderBy(workflowPeople.createdAt, sql`${workflowPeople}.rowid`).limit(1).get())
  const senders = [...listSenders(w).values()], theirs = theirBox(w, person?.p.contactId ?? ''), box = senders.find(s => s.id === (mailboxId ?? person?.p.mailboxId ?? (theirs && 'id' in theirs ? theirs.id : undefined))) ?? senders.find(s => s.chosen && !s.why) ?? senders.find(s => s.chosen) ?? senders.find(s => s.id === 'main') ?? senders[0]
  // What AI and other steps before it will bring is only known once somebody gets there.
  const soon: Record<string, Record<string, unknown>> = {}, form: Record<string, string> = {}
  for (const { path, label } of outputsBefore(w.draft, stepId)) { const [kind, id, key] = path.split('.'); if (kind === 'form') form[id] = `[${label}]`; else (soon[id] ??= {})[key] = `[${label.split(': ').at(-1)}]` }
  const contact = findContact(person?.p.contactId), base = readerOf({ ...buildContext({ contactId: contact?.id }), form, steps: { ...soon, ...(person?.run?.vars.steps as object | undefined) }, lead: person?.p.vars ?? {} }, person?.p.vars ?? {}, box?.id, box?.email, sendsAs(w.settings.email) && listMailboxes().find(m => m.id === box?.id)?.memberId)
  const fill = (x: Wording, s: WorkflowStep): Written => {
    // Nobody is in it yet, so an example takes their place and shows which columns are still to come.
    const reader: Reader = contact ? base : { ...base, ctx: { ...base.ctx, contact: SOMEONE } }
    if (!contact) reader.vars = Object.fromEntries(tagsIn(`${x.subject}\n${x.html}`).filter(t => isBlank(reader, t)).map(t => [t.replace(/^lead\./i, ''), `[${t.split('.').at(-1)!.replaceAll('_', ' ')}]`]))
    return write(x, reader, seedOf(s.id, contact?.id ?? 'example'))
  }
  const reply = threadOf(w.draft, step) === 'reply', mail = fill(reply ? { ...wording, subject: '' } : wording, step), answers = reply ? (person?.run && lastOf(person.run)?.subject) || firstSubject(w.draft, step.id, fill) || (startsWithEmail(w.draft) ? THEIR_SUBJECT : null) : null
  if (answers) mail.subject = replyTo(answers)
  const look = lookOf(w), { name, signature } = senderOf(box?.id ?? 'main'), footer = optOut(look, 'preview'), address = box?.email ?? ''
  return { w, look, step, box, mail, answers, signature, footer, from: name && address ? `${name} <${address}>` : address || name, to: contact ? `${contact.name} <${contact.email ?? 'no email address'}>` : `${SOMEONE.name} <${SOMEONE.email}>`, first: !emailsBefore(w.draft, stepId).always }
}
/** The subject the thread began with, for someone who did not get anything yet. */
function firstSubject(graph: WorkflowGraph, stepId: string, fill: (x: Wording, s: WorkflowStep) => Written): string | null {
  const { ids } = emailsBefore(graph, stepId), all = emailSteps(graph).filter(e => ids.includes(e.step.id) && threadOf(graph, e.step) !== 'reply'), last = all.at(-1)?.step, x = last && wordingsOf(last).find(usable)
  return x ? fill(x, last).subject || null : null
}
/** An email of the draft as this person will read it, signature and last line included. */
export function previewStep(workflowId: string, ask: EmailAsk): EmailPreview {
  const { mail, answers, signature, footer, from, to } = draft(workflowId, ask), isPlain = !/<[a-z][^>]*>/i.test(signature), asText = signature.replace(/<br\s*\/?>|<\/(p|div)>/gi, '\n').replace(/<[^<>]+>/g, '').trim()
  return {
    subject: mail.subject, missing: mail.missing, from, to, answers,
    html: [mail.html, signature && `<br><div>${isPlain ? signature.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>') : signature}</div>`, footer?.html].filter(Boolean).join(''), text: [mail.text, asText, footer?.text].filter(Boolean).join('\n\n'),
  }
}
/** One email of the draft to an address of the owner. It belongs to nobody, so unlike everything else it does not go through sendMessage: it would show up in a conversation and count. */
export function testEmail(workflowId: string, { to, ...ask }: EmailAsk & { to: string }) {
  if (!isAddress(to.trim())) throw new AppError(`"${to}" is not an email address`)
  const { box, mail, footer, look, first } = draft(workflowId, ask), id = box?.id ?? 'main', provider = emailProvider({ sample: false }, id)
  const message = {
    id: crypto.randomUUID(), conversationId: '', contactId: '', channel: 'email' as const, direction: 'out' as const, status: 'sending' as const, subject: mail.subject || '(no subject)', body: mail.text, html: mail.html, fromAddress: null, toAddress: to.trim(), cc: null, bcc: null, provider: provider.name, providerId: null,
    threadId: '', rfcMessageId: null, error: null, source: 'me' as const, runId: null, mailboxId: id === 'main' ? null : id, workflowId: null, stepId: null, memberId: null, mentionIds: null, offer: false, simulated: false, scheduledAt: null, createdAt: Date.now(), call: null, files: [],
    footer, textOnly: plainText(look, first),
  }
  return { provider, message }
}
export async function testStep(workflowId: string, ask: EmailAsk & { to: string }): Promise<{ ok: true; simulated: boolean }> {
  const { provider, message } = testEmail(workflowId, ask)
  try { return { ok: true, simulated: !!(await provider.send(message)).simulated } } catch (err) { throw new AppError((err as Error).message.replace(/ This email goes out by itself.*$/, ''), { status: 502, code: 'not_sent' }) }
}
