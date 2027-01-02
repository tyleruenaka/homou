import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import { format } from 'date-fns'
import { z } from 'zod'
import type { Account } from '../../shared/accounts.ts'
import { resultId } from '../../shared/calls.ts'
import { getPath } from '../../shared/conditions.ts'
import { waitsForMeet } from '../../shared/booking.ts'
import { aboutPart, cardLink } from '../../shared/connections.ts'
import { lookUp, needOfTag, needText, NEEDS, type NeedKey, type UseKey } from '../../shared/needs.ts'
import type { Give, SendAs, Speaker, Who } from '../../shared/team.ts'
import type { AiRun, ConditionGroup, WaitFor, Workflow, WorkflowGraph, WorkflowRun, WorkflowSettings, WorkflowStep } from '../../shared/types.ts'
import { ANY_VALUE, durationMs, emailsAList, isSwitchedOn, resultsOf, stepDef, type Duration, type ExtractField, type FieldValue, type KeyValue } from '../../shared/workflows.ts'
import { runAgent } from '../ai/agents.ts'
import { requestApproval } from '../ai/approvals.ts'
import { aiInTrouble, aiSettings, askJson, askText, assertReady, claudeReady } from '../ai/client.ts'
import { describeContact, lastWords } from '../ai/context.ts'
import { research } from '../ai/research.ts'
import { agents, aiRuns, approvals, appointments, calls, conversations, db, files, messages, opportunities, stages, tags, tasks, workflowPeople, workflowRuns } from '../db/index.ts'
import { changed, emit } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, needs } from '../lib/errors.ts'
import { missingTags, render } from '../lib/merge.ts'
import { formatPhone, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { opensAt, zonesOf } from '../lib/their-time.ts'
import { undoWindow } from '../lib/undo.ts'
import { blueboxOn, blueboxSettings } from '../providers/bluebox.ts'
import { startInBluebox } from '../providers/bluebox-calls.ts'
import { goesLater, WAITING } from '../providers/google.ts'
import { homeCalendar } from '../providers/google-calendar.ts'
import { searchStatus } from '../providers/perplexity.ts'
import { logCall } from '../providers/twilio-calls.ts'
import { listAccounts } from '../services/accounts.ts'
import { notify } from '../services/activity.ts'
import { assign, follow, followersOf, unfollow } from '../services/assign.ts'
import { bookingLinks } from '../services/booking.ts'
import { dayEnd, hasTime, listResults, resultHeld, sayResult } from '../services/call-results.ts'
import { bookAppointment, changeHeld, findAppointment, freeSlots, getCalendar, listAppointments, listCalendars, updateAppointment } from '../services/calendars.ts'
import { aiCallHeldBack, heldBack } from '../services/consent.ts'
import { buildContext, inWords } from '../services/context.ts'
import { askedBefore, createContact, DELETED_THEM, findByAddress, findContact, setDnd, silentNumbers } from '../services/contacts.ts'
import { ensureConversation, getMessage, updateConversation } from '../services/conversations.ts'
import { listValues, updateValue } from '../services/fields.ts'
import { getActiveLock, UNTIL_UNLOCKED } from '../services/locks.ts'
import { alone, memberOf, nameOf, who as whom } from '../services/members.ts'
import { sendMessage } from '../services/messages.ts'
import { isThere } from '../services/needs.ts'
import { BLOCKED, blockedAs } from '../services/never-email.ts'
import { createOpportunity, findOpportunity, getPipeline, listOpportunities, moveCanBeUndone, updateOpportunity } from '../services/opportunities.ts'
import { computer, settled } from '../services/pages.ts'
import { checkNumbers } from '../services/phone-numbers.ts'
import { speakerFor } from '../services/speaker.ts'
import { addTag, listTags, removeTag } from '../services/tags.ts'
import { createNote, createTask } from '../services/tasks.ts'
import { nextPerson } from '../services/turns.ts'
import { anybody, comeBack, deleteContacts } from '../services/trash.ts'
import { switchedOff } from './boxes.ts'
import { copies, emailStep, gotAlready, heldBy, messageId, writtenBefore } from './email.ts'
import { enrollAs, isHeld, stopRuns, type Turn } from './engine.ts'
import { setFields, writableFields } from './fields.ts'
import { isAhead, locate } from './graph.ts'
import { admission, endPerson, stillIn } from './people.ts'
import { DAY, dueAfter, HOUR, MINUTE, opening, PRACTICE_DAY } from './plan.ts'
import { alertOnce, clearAlert, dealOf, findPerson, getRun, getWorkflow, saveRun, stepName, varsOf, type Vars } from './runs.ts'
import { answerSince, called, give, holds, names, personFor, toldAbout, yesOf } from './team.ts'
import { rawValue, renderHtml, renderPrompt, toNumber } from './text.ts'
import { clockTime, local, nextBirthday, nextClock, nextOpening, savedDate, sayDuration, sayWhen, shift } from './time.ts'
import { callWebhook, REPEATABLE } from './webhook.ts'

/** One step being run. `state` is what it wrote down on an earlier visit, if it is waiting. */
export type Visit = {
  run: WorkflowRun; w: Workflow; vars: Vars; step: WorkflowStep; config: Record<string, any>; graph: WorkflowGraph; settings: WorkflowSettings
  ctx: Record<string, any>; state: Record<string, any>; now: number; test: boolean
  /** Nothing leaves this computer, and a day takes a minute. */
  practice: boolean
  /** Emails to them go out a few at a time, in the sending hours. */
  paced: boolean
  /** Their turn just came. */
  turn?: Turn
}
type Moves = Partial<Pick<WorkflowRun, 'contactId' | 'opportunityId' | 'appointmentId'>>
/** The step is over. `end` finishes the run and says why. `over`: this person is out, before they got to the end. */
export type Outcome = { detail: string; status?: 'done' | 'skipped'; output?: Record<string, unknown>; branch?: string; goTo?: string; end?: string; over?: { outcome: NonNullable<WorkflowRun['outcome']>; reason: string | null }; run?: Moves; vars?: Partial<Vars> }
/** The step wants to be visited again: at `until`, or when what it waits `for` happens. `turnAt`: they stand in line for an email from then on. `what` completes "Waiting ..." */
export type Hold = { until: number | null; for?: WaitFor; turnAt?: number; what: string; state?: Record<string, any>; testBranch?: string }
/**
 * What a step returns. Anything that changes the CRM or leaves it sits inside `act` or `send`, which a test run never calls.
 * `would` completes "Would ...", and `pretend` lists the changes so that later conditions in a test see them.
 * `plays`: it knows what to do in practice, so it is really called then. `id`: what it sends always has this id. `again`: asking for it a second time is safe.
 */
export type Plan = Outcome | Hold
  | { would: string; output?: Record<string, unknown>; pretend?: Record<string, unknown>; branch?: string; act: () => Outcome | Hold }
  | { would: string; output?: Record<string, unknown>; plays?: boolean; id?: string; again?: boolean; send: (id: string) => Promise<Outcome | Hold> }

export const skip = (detail: string, more: Partial<Outcome> = {}): Outcome => ({ status: 'skipped', detail: `Skipped: ${detail}`, ...more })
export const text = (c: Pick<Visit, 'ctx'>, template: string | undefined) => render(template, c.ctx).trim()
export const short = (s: string, max = 200) => { const flat = s.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max)}...` : flat }
export const firstName = (c: Visit) => c.ctx.contact.first_name || c.ctx.contact.name || 'This contact'
const CHANNEL = { sms: { what: 'text', name: 'texts', address: 'phone number' }, email: { what: 'email', name: 'emails', address: 'email address' } }

// ---- Messages ----

/** More automated messages than this to one person in an hour means something is looping. */
export const MESSAGE_CAP = 10
export function assertUnderCap(contactId: string, name: string) {
  const sent = db.select({ n: count() }).from(messages).where(and(eq(messages.contactId, contactId), eq(messages.direction, 'out'), inArray(messages.channel, ['sms', 'email']), inArray(messages.source, ['workflow', 'agent']), gt(messages.createdAt, Date.now() - HOUR), sql`${messages.status} <> 'failed'`)).get()!.n
  if (sent >= MESSAGE_CAP) throw new AppError(`${name} already got ${sent} automated messages in the last hour, so this was stopped to be safe`, { code: 'message_cap' })
}
/** A tag from a step that never ran would leave a hole in the middle of a message. */
export function assertFilled(c: Visit, ...templates: (string | undefined)[]) {
  const hole = templates.flatMap(t => missingTags(t ?? '', c.ctx)).find(t => t.startsWith('steps.'))
  if (!hole) return
  const from = locate(c.graph, hole.split('.')[1])?.step
  throw new AppError(`It uses the result of "${from ? stepName(from) : hole.split('.')[1]}", and that step gave no result`)
}

// ---- What only the owner can set up ----

const DAYS = 3
/** `waits`: the name of a need, or the tag of a booking link. In practice nothing is ever missing, because nothing really leaves. */
export const isSetUp = (waits: string) => getSetting('practice_mode') === true || (waits.startsWith('booking.') ? !!bookingLinks()[waits.slice(8)] : isThere(waits as NeedKey))
const pageOf = (tag: string) => listCalendars().find(x => x.slug === tag.slice(8))
/** What it waited for is there, so nothing is left of that. */
export function resumed(visit: Visit): Visit {
  const c = visit.state.locked ? { ...visit, state: { ...visit.state, locked: undefined, label: undefined } } : visit, { waits, waitsSince, begins, label, ...state } = c.state
  if (!waits || !isSetUp(waits)) return c
  clearAlert(`waits:${waits}`)
  return { ...c, state }
}
function beginsOf({ run, state, now }: Pick<Visit, 'run' | 'state' | 'now'>): number | null {
  const visit = findAppointment(run.appointmentId), begins: number | null = state.begins ?? null
  return !visit || !isOn(visit) ? begins : begins || visit.startAt > now ? visit.startAt : null
}
/** They wait and go on by themselves once it is there, as with AI. Failing would leave a Retry for every single person. */
export function untilSetUp(c: Visit, waits: string): Outcome | Hold {
  const begins = beginsOf(c), since = c.state.waits === waits ? c.state.waitsSince : c.now
  const page = waits.startsWith('booking.') ? pageOf(waits) : null
  if (page === undefined) throw new AppError(`{{${waits}}} belongs to no appointment type any more. Pick another link in this step`)
  const { name, to } = page ? { name: 'a booking page', to: '/calendar#booking-links' } : lookUp(waits)!, why = page ? `The booking page of "${page.name}" is turned off` : needText(waits as NeedKey)
  if (begins && begins <= c.now) return skip('the appointment began before it could go out')
  // A list has time. Anything else is late by then.
  const until = c.paced ? null : since + DAYS * DAY
  if (until && until <= c.now) throw new AppError(`It waited ${DAYS} days. ${why}`)
  alertOnce(`waits:${waits}`, 7 * DAY, `Automations are waiting for ${name}`, { body: `${why}. They carry on by themselves once it is there.`, link: to! })
  return { until: until && begins ? Math.min(until, begins) : until ?? begins, what: `for ${name}. ${why}`, state: { ...c.state, waits, waitsSince: since, begins, label: `Waiting for ${name}` } }
}
/** For tags that came out blank because of something of yours. Nobody gets a message with nothing behind "Pick a time". Null when there is no such tag. */
export function waitsFor(c: Visit, blank: string[]): Outcome | Hold | null {
  if (c.practice || c.test || findContact(c.run.contactId)?.sample) return null
  const waits = blank.flatMap((tag): string[] => { const need = needOfTag(tag); return need && !isSetUp(need) ? [need] : tag.startsWith('booking.') && !isSetUp(tag) && (!c.paced || pageOf(tag)) ? [tag] : [] })[0]
  return waits ? untilSetUp(c, waits) : null
}
/** A message right after booking would be faster than Google with the link to join. It waits for it, two minutes at most. */
export function waitsForLink(c: Visit, texts: (string | undefined)[]): Hold | null {
  const visit = findAppointment(c.run.appointmentId), since: number = c.state.linkSince ?? c.now
  if (c.practice || c.test || !visit || !waitsForMeet(visit.location) || !homeCalendar(visit.assignedId) || findContact(c.run.contactId)?.sample || c.now - since > 2 * MINUTE || !texts.some(t => /\{\{\s*appointment\.meeting_location\b/.test(t ?? ''))) return null
  return { until: c.now + 3_000, what: 'for the Google Meet link', state: { ...c.state, linkSince: since } }
}
/** Refused because the account it goes through is not connected at all. When it is, something else is wrong, and waiting would not help. */
export const notThere = (err: unknown, through: 'texts' | 'email') => err instanceof AppError && err.code === 'not_connected' && typeof err.data === 'string' && !isSetUp(through)

const isOn = (a: { status: string } | null) => !!a && !['cancelled', 'invalid'].includes(a.status)
/** It had an appointment, and that was deleted since. */
const visitDeleted = ({ vars }: Visit) => !!vars.appointmentId && !vars.snapshot && !findAppointment(vars.appointmentId)
/** Whether a message says something about an appointment. */
export const aboutVisit = (said: (string | undefined)[]) => said.some(t => /\{\{\s*(appointment|calendar)\./.test(t ?? ''))
/** What a message is about went away while it waited: the appointment was deleted, or cancelled. */
export const aboutNothing = (c: Visit, ...said: (string | undefined)[]) => aboutVisit(said) && (visitDeleted(c) || (c.state.visit && !isOn(findAppointment(c.run.appointmentId))))
/** From when on messages may go out: people from a list keep to its sending hours, everyone else to the hours for messages. After its last day a list is paused, so then a day later is as good as any. */
const opens = (c: Visit, at: number) => (c.practice ? at : c.paced ? opening(c.settings.sending!, at) ?? at + DAY : nextOpening(at, c.settings.window))
/** Asking for a yes at 3 am is no better than sending then. Null when messages may go out now. */
export function outOfHours(c: Visit): Outcome | Hold | null {
  const from = opens(c, c.now)
  if (from <= c.now || c.test) return null
  const visit = findAppointment(c.run.appointmentId)
  // Held until then, a reminder would arrive after the appointment has begun.
  if (visit && isOn(visit) && visit.startAt > c.now && visit.startAt <= from) return skip('the appointment starts before messages may go out again')
  return { until: from, what: `until ${sayWhen(from)}, when messages may go out`, state: { ...c.state, aiOff: false, label: undefined, visit: isOn(visit) } }
}
export function whileLocked(c: Visit): Outcome | Hold | null {
  const lock = c.test || !c.run.contactId ? null : getActiveLock(c.run.contactId)
  if (!lock && !c.state.locked) return null
  const begins = beginsOf(c)
  if (begins && begins <= c.now) return skip('the appointment began before it could go out')
  return lock && { until: begins ? Math.min(lock.expiresAt, begins) : lock.expiresAt, what: UNTIL_UNLOCKED, state: { ...c.state, locked: true, begins, label: `Waiting ${UNTIL_UNLOCKED}` } }
}
export const lockedJustNow = (c: Visit): Outcome | Hold => whileLocked(c) ?? { until: c.now, what: UNTIL_UNLOCKED, state: c.state }

/** Whom it asks before it sends. Undefined while you work alone. */
export const asks = (c: Visit) => personFor(c.w, idsOf(c), c.config.askWho) ?? undefined
/**
 * Who a text goes out from, when it is told to send as a person of the team. Null, or nobody in it: the usual way. What waits for a yes keeps the person and the number it
 * was asked with, whoever has the contact by then.
 */
function speaks(c: Visit): { skip: string } | Pick<Speaker, 'memberId' | 'number' | 'note'> | null {
  const as: SendAs | undefined = c.config.sendAs
  if (!as || as.kind === 'usual' || alone()) return null
  const s = speakerFor({ contactId: c.run.contactId, channel: 'sms', as })
  return 'nothing' in s ? null : 'skip' in s ? { skip: s.skip.replace(/, so .*$/, '').replace(/^Nobody/, 'nobody') } : s
}

/** The number they gave when they booked is somebody else's here, and stays there. */
function notTheirs({ run }: Visit) {
  for (const { value } of findAppointment(run.appointmentId)?.answers ?? []) {
    const phone = normalizePhone(value), owner = phone && findByAddress({ phone })
    if (owner && owner.id !== run.contactId) return ` of their own. ${formatPhone(phone)}, which they gave when they booked, belongs to ${owner.name}. If they are the same person, merge them`
  }
  return ''
}
const TRACKED: Record<string, { tracksOpens: boolean; tracksClicks: boolean }> = { opens: { tracksOpens: true, tracksClicks: false }, clicks: { tracksOpens: false, tracksClicks: true }, both: { tracksOpens: true, tracksClicks: true } }
/** Texts, and email steps from before there was a choice of thread and mailbox. Those go out the way they always did. */
function message(visit: Visit, channel: 'sms' | 'email'): Plan {
  const c = resumed(visit), { config, ctx, run } = c, words = CHANNEL[channel], through = channel === 'sms' ? 'texts' : 'email'
  if (c.state.approvalId) return afterApproval(c, channel)
  if (c.vars.mute) return skip('the time it was meant for has passed')
  const email = channel === 'email' && !c.test, got = email ? gotAlready(c) : null
  if (got) return got
  if (ctx.contact[`dnd_${channel}`]) return skip(`${firstName(c)} asked not to get ${words.name}`)
  if (!ctx.contact[channel === 'sms' ? 'phone' : 'email']) return skip(`${firstName(c)} has no ${words.address}${channel === 'sms' ? notTheirs(c) : ''}`)
  const offer = config.about === 'offer', held = channel === 'sms' && !config.approve && run.contactId ? heldBack(run.contactId, undefined, { offer }) : null
  if (held) return skip(held)
  const listed = channel === 'email' && blockedAs(ctx.contact.email)
  if (listed) return skip(`${firstName(c)}: ${BLOCKED[listed].toLowerCase()}`)
  if (aboutNothing(c, config.body, config.subject, config.html)) return skip('the appointment it is about was cancelled')
  const later = whileLocked(visit) ?? outOfHours(c)
  if (later) return later
  const off = channel === 'email' && !c.practice && !c.test && !findContact(run.contactId)?.sample ? switchedOff(run.contactId!, config.mailboxId) : null
  if (off) return heldBy(c, off)
  const before = email ? writtenBefore(c, [config.subject, config.html]) : null
  if (before && ('detail' in before || 'what' in before)) return before

  const speaker = channel === 'sms' ? speaks(c) : null, memberId = speaker && 'memberId' in speaker ? speaker.memberId : null
  if (speaker && 'skip' in speaker) return skip(speaker.skip)
  // "You" in it is whoever it comes from.
  const own = memberId ? { ...ctx, user: buildContext({}, memberId).user } : ctx
  const waits = waitsFor(c, [config.body, config.subject, config.html].flatMap(t => missingTags(t ?? '', own))) ?? waitsForLink(c, [config.body, config.subject, config.html])
  if (waits) return waits
  assertFilled(c, config.body, config.subject, config.html)
  const said = { ...c, ctx: inWords(own) }
  const body = channel === 'sms' ? text(said, config.body) : '', html = channel === 'email' ? renderHtml(config.html, said.ctx) : undefined
  const subject = text(said, config.subject).replace(/\s+/g, ' '), cc = email ? copies(c, findContact(run.contactId)!, text(c, config.cc)) : text(c, config.cc) || undefined
  if (channel === 'sms' ? !body : !html!.replace(/<[^>]+>|&nbsp;/g, '').trim() && !/<img/i.test(html!)) throw new AppError('The message is empty once its merge tags are filled in')
  const shown = channel === 'sms' ? body : `${subject}\n\n${plain(html!)}`
  const fileIds = attached(c)
  const args = { contactId: run.contactId!, fileIds, ...(channel === 'sms' ? { body, ...(offer && { offer }), ...(memberId ? { as: { kind: 'member', id: memberId, otherwise: 'usual' } satisfies SendAs, ...(speaker!.number && { fromNumbers: [speaker!.number] }) } : config.fromNumbers?.length && { fromNumbers: config.fromNumbers }) } : { subject, body: '', html, cc, ...(config.mailboxId && { mailboxId: config.mailboxId }), ...(TRACKED[config.track] && { origin: TRACKED[config.track] }) }) }
  const output = channel === 'sms' ? { body } : { subject }
  if (channel === 'sms' && !memberId) checkNumbers(config.fromNumbers)
  const note = speaker?.note ? `. ${speaker.note}` : ''

  if (config.approve && !c.practice) return {
    would: `ask ${alone() ? 'you' : nameOf(asks(c)!)} before sending this ${words.what}: ${shown}`, output,
    act: () => {
      const approval = requestApproval({ askedId: asks(c), tool: channel === 'sms' ? 'send_sms' : 'send_email', args, title: `${channel === 'sms' ? 'Text' : 'Email'} ${ctx.contact.name}: ${short(channel === 'sms' ? body : subject)}`, contactId: run.contactId })
      return { until: null, what: `for ${yesOf(approval.askedId)} before sending: ${short(shown)}`, state: { approvalId: approval.id, askedId: approval.askedId } }
    },
  }
  return {
    would: `send this ${words.what}: ${shown}`, output, plays: true, ...(channel === 'email' && { id: messageId(run.id, c.step.id, c.vars.laps), again: true }),
    send: async id => {
      if (!c.practice) assertUnderCap(run.contactId!, firstName(c))
      const sent = await (before && 'send' in before ? before.send() : sendMessage({ id, channel, practice: c.practice, ...args })).catch(err => { if (err instanceof AppError && (['not_registered', 'lease_held'].includes(err.code) || notThere(err, through))) return err; throw err })
      if (sent instanceof AppError) return sent.code === 'not_registered' ? skip(sent.message) : sent.code === 'lease_held' ? lockedJustNow(c) : untilSetUp(c, through)
      if (goesLater(sent.error)) return { detail: `${untilItGoes(sent.error)}: ${shown}`, output, vars: { sentAt: sent.createdAt } }
      if (sent.status === 'failed') throw new AppError(sent.error ?? 'It could not be sent')
      return { detail: `Sent ${words.what}${memberId ? ` as ${nameOf(memberId)}` : ''}: ${shown}${sent.simulated ? ' (practice, not really sent)' : ''}${note}`, output, vars: { sentAt: sent.createdAt } }
    },
  }
}
export function attached({ config }: Visit): string[] | undefined {
  const fileIds: string[] | undefined = config.fileIds?.length ? config.fileIds : undefined
  if (fileIds && db.select({ id: files.id }).from(files).where(inArray(files.id, fileIds)).all().length < fileIds.length) throw new AppError('A file it attaches was deleted. Pick another one in this step.')
  return fileIds
}
export const untilItGoes = (said: string | null) => `Waiting for ${said?.includes(WAITING.mailbox) ? 'the mailbox' : 'the connection to Google'}, then this email goes out by itself`
export const plain = (html: string) => html.replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim()

export function afterApproval(c: Visit, channel: 'sms' | 'email'): Outcome | Hold {
  const asked = db.select().from(approvals).where(eq(approvals.id, c.state.approvalId)).get()
  const { what } = CHANNEL[channel]
  if (!asked) return skip('the question about sending it was removed')
  const args = asked.args as { body: string; subject?: string; html?: string }
  const shown = channel === 'sms' ? args.body : args.subject ?? ''
  if (asked.status === 'pending' || (asked.status === 'approved' && asked.result == null && c.now - (asked.decidedAt ?? 0) < 5 * MINUTE)) return { until: null, what: `for ${yesOf(asked.askedId)} before sending: ${short(shown)}`, state: c.state }
  if (asked.status === 'denied') return skip(`${alone() ? 'you' : nameOf(asked.decidedId ?? asked.askedId)} said no to this ${what}`)
  if (asked.status === 'expired') return skip(`nobody said yes to this ${what} in time`)
  const later = goesLater(asked.result)
  if (asked.status === 'failed' && !later) throw new AppError(asked.result ?? 'It could not be sent')
  if (asked.result == null) throw new AppError(MAYBE_SENT)
  return { detail: later ? `${untilItGoes(asked.result)}: ${shown}` : `Sent ${what} after ${alone() ? 'your' : `${nameOf(asked.decidedId ?? asked.askedId)}'s`} yes: ${shown}`, output: channel === 'sms' ? { body: args.body } : { subject: args.subject }, vars: { sentAt: asked.decidedAt ?? c.now } }
}
export const MAYBE_SENT = 'The CRM closed while this was going out, so it may have been sent. Check before you try again.'

// ---- AI ----

/** You have to do something about these. */
const YOURS = ['not_connected', 'ai_paused', 'ai_limit', 'model_gone', 'model_closed']
/** Not a problem with the step: AI is off, out of its limit or unreachable, or the model it uses is gone, so trying again later makes sense. */
const AWAY = [...YOURS, 'ai_busy', 'ai_timeout', 'offline']
const RETRY = 15 * MINUTE, GIVE_UP = 3 * DAY
/** Switched off by the owner, so the moment it is back on is known and waiting out the 15 minutes makes no sense. */
export const aiOff = () => !claudeReady() || aiSettings().paused
/** Calls AI, or says to come back later when it is away. */
async function ask<T>(c: Visit, call: () => Promise<T>): Promise<{ answer: T } | { hold: Hold }> {
  try {
    const answer = await call()
    if (!c.test) clearAlert('ai')
    return { answer }
  } catch (err) {
    if (c.test || !(err instanceof AppError) || !AWAY.includes(err.code)) throw err
    const since = c.state.aiSince ?? c.now
    if (c.now - since > GIVE_UP) throw new AppError(`AI was away for 3 days. ${err.message}`)
    // The AI side already tells the owner about limits and sign-in problems that a company itself reports.
    if (YOURS.includes(err.code) && !aiInTrouble()) alertOnce('ai', 7 * DAY, 'Automations are waiting for AI', { body: `${err.message}. They carry on by themselves once ${/^model_/.test(err.code) ? 'that is done' : 'it is back'}.`.replace('..', '.'), link: NEEDS.ai.to })
    const until = c.now + RETRY
    return { hold: { until, what: `for AI. ${err.message.replace(/\.$/, '')}. Trying again ${sayWhen(until)}`, state: { ...c.state, aiSince: since, aiOff: aiOff(), label: 'Waiting for AI' } } }
  }
}
const idsOf = (c: Visit) => ({ contactId: c.run.contactId, opportunityId: c.run.opportunityId, appointmentId: c.run.appointmentId, messageId: c.vars.messageId })
function aiCall(c: Visit, instructions: string) {
  const about = c.run.contactId ? describeContact(idsOf(c), { conversation: !!c.config.includeConversation, notes: !!c.config.includeNotes }) : ''
  const knowledge = isSwitchedOn(c.config, 'includeKnowledge') && [c.run.contactId ? lastWords(c.run.contactId) : '', String(c.config.prompt ?? '').replace(/\{\{[^}]*\}\}/g, ' ')]
  return { kind: 'workflow' as const, model: c.config.model, contactId: c.run.contactId, knowledge, title: `${getWorkflow(c.run.workflowId).name}: ${stepName(c.step)}`, prompt: [about, instructions].filter(Boolean).join('\n\n') }
}

async function aiWrite(c: Visit): Promise<Plan> {
  const words = Number(c.config.maxWords) || 0
  const call = aiCall(c, `Your task:\n${renderPrompt(c.config.prompt, c.ctx)}\n\nAnswer with only the finished text, ready to use as it is: no introduction, no quotes around it, no notes, no placeholders like [name].${words ? ` Use at most ${words} words.` : ''}`)
  const fallback = text(c, c.config.fallback)
  try {
    const got = await ask(c, () => askText(call))
    if ('hold' in got) return fallback ? { detail: `AI was not available, so your fallback was used: ${fallback}`, output: { text: fallback } } : got.hold
    if (!got.answer.text) throw new AppError('AI gave an empty answer', { code: 'ai_failed' })
    return { detail: `AI wrote: ${got.answer.text}`, output: { text: got.answer.text } }
  } catch (err) {
    if (!fallback || !(err instanceof AppError)) throw err
    return { detail: `AI did not manage, so your fallback was used: ${fallback}`, output: { text: fallback } }
  }
}

async function aiDecide(c: Visit): Promise<Plan> {
  const branches = c.step.branches ?? [], input = renderPrompt(c.config.input, c.ctx)
  const choices = branches.map((b, i) => `${i + 1}. ${b.name}${i === branches.length - 1 ? ' (pick this when none of the others clearly fits)' : `: ${b.description ?? ''}`}`).join('\n')
  const got = await ask(c, () => askJson({
    ...aiCall(c, `Your task:\n${renderPrompt(c.config.prompt, c.ctx)}${input ? `\n\nText to look at:\n${input}` : ''}\n\nPick exactly one:\n${choices}`),
    schema: z.object({ reason: z.string().describe('Why, in one short sentence'), choice: z.number().int().describe('The number of your pick') }),
  }))
  if ('hold' in got) return got.hold
  const { choice, reason } = got.answer.data
  const branch = branches[choice - 1] ?? branches.at(-1)!
  return { detail: `AI picked "${branch.name}": ${reason}`, output: { branch: branch.name, reason }, branch: branch.id }
}

async function aiExtract(c: Visit): Promise<Plan> {
  const defs = writableFields(), wanted = (c.config.fields ?? []) as ExtractField[]
  const shape = Object.fromEntries(wanted.map(f => {
    const def = f.saveTo ? defs.get(f.saveTo) : undefined, kind = def?.kind ?? f.kind ?? 'text'
    const options = def?.options?.map(o => o.value)
    const one = kind === 'number' || kind === 'money' ? z.number() : kind === 'checkbox' ? z.boolean() : options?.length ? z.enum(options as [string, ...string[]]) : z.string()
    return [f.key, (kind === 'multiselect' ? z.array(one) : one).nullable().describe([f.label || def?.label || f.key, f.hint, kind === 'date' && 'as YYYY-MM-DD', 'null if it is not there'].filter(Boolean).join(', '))]
  }))
  const got = await ask(c, () => askJson({ ...aiCall(c, `Find these details. Use only what is really said, and null for anything that is missing or unclear. Never guess.\n\nText to read:\n${renderPrompt(c.config.input, c.ctx)}`), knowledge: false, schema: z.object(shape) }))
  if ('hold' in got) return got.hold
  const found = Object.fromEntries(Object.entries(got.answer.data as Record<string, unknown>).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)))
  const save = Object.fromEntries(wanted.filter(f => f.saveTo && f.key in found).map(f => [f.saveTo!, found[f.key]]))
  const said = wanted.map(f => `${f.label || f.key}: ${f.key in found ? [found[f.key]].flat().join(', ') : 'not found'}`).join('. ')
  if (!Object.keys(save).length) return { detail: `AI found ${said}`, output: found }
  return { would: `save what AI found. ${said}`, output: found, pretend: save, act: () => { setFields(c.run, save); return { detail: `AI found and saved ${said}`, output: found } } }
}

function agentResult(c: Visit, result: AiRun): Outcome | Hold {
  const name = db.select({ name: agents.name }).from(agents).where(eq(agents.id, c.config.agentId)).get()?.name ?? 'The agent'
  if (result.status === 'needs_approval' || result.status === 'running') return { until: null, what: result.status === 'running' ? `for ${name} to finish` : `for your yes to what ${name} wants to do`, state: { ...c.state, label: undefined, aiRunId: result.id } }
  if (result.status === 'failed') throw new AppError(result.error ?? `${name} could not finish`)
  if (result.status === 'skipped') return skip(result.error ?? `${name} did not run`)
  // It may have written to them, so a reply from here on counts as an answer.
  return { detail: `${name}: ${result.output || 'Done'}`, output: { text: result.output ?? '' }, vars: { sentAt: result.createdAt } }
}
async function aiAgent(visit: Visit): Promise<Plan> {
  const c = resumed(visit)
  if (c.state.aiRunId) {
    const run = db.select().from(aiRuns).where(eq(aiRuns.id, c.state.aiRunId)).get()
    return run ? agentResult(c, run) : skip('what the agent was doing was removed')
  }
  const agent = db.select({ tools: agents.tools, model: agents.model }).from(agents).where(eq(agents.id, c.config.agentId)).get(), ready = () => assertReady({ background: true, model: agent?.model })
  const writes = (...modes: string[]) => agent?.tools.some(t => modes.includes(t.mode) && ['send_sms', 'send_email'].includes(t.name)), later = (writes('auto', 'ask') ? whileLocked(visit) : null) ?? (writes('auto') ? outOfHours(c) : null)
  if (later) return later
  const go = async () => {
    const got = await ask(c, async () => {
      // An agent run reports trouble in its result instead of throwing, so whether AI is away is asked separately.
      ready()
      const result = await runAgent(c.config.agentId, { ...idsOf(c), task: renderPrompt(c.config.task, c.ctx) || undefined, depth: c.run.depth, test: c.test || c.practice })
      if (result.status === 'failed' && !result.steps.some(s => s.type === 'tool')) ready()
      return result
    })
    return 'hold' in got ? got.hold : agentResult(c, got.answer)
  }
  return c.test ? go() : { would: '', plays: true, send: go }
}

export type ComputerWait = { why: 'away' | 'signed_out'; goOn: boolean; go?: boolean; account?: string }
export const canGo = ({ why, account, goOn, go }: ComputerWait) => (why === 'signed_out' ? !listAccounts().some(a => a.id === account && a.signedOut) : go ? computer() === 'here' : goOn && settled())
type Trouble = { why: string; at: number; runId: string }
const searchTrouble: Trouble = { why: '', at: 0, runId: '' }, aiTrouble = new Map<string, Trouble>()
function mayTry(trouble: Trouble, run: WorkflowRun): boolean {
  if (Date.now() - trouble.at < RETRY || isHeld(run)) return false
  const ids: string[] = varsOf(run).state!.ids
  if (ids.length && (computer() !== 'here' || !ids.every(id => listAccounts().some(a => a.id === id && !a.signedOut)))) return false
  Object.assign(trouble, { at: Date.now(), runId: run.id })
  return true
}
export function searchBack(run: WorkflowRun): boolean {
  const now = searchStatus()
  if (!now) return varsOf(run).state!.ids.length > 0
  return now.trouble || searchTrouble.why ? mayTry(searchTrouble, run) : true
}
export function aiBack(run: WorkflowRun): boolean {
  const trouble = aiTrouble.get(varsOf(run).state!.ai)
  return !aiOff() && (!trouble || mayTry(trouble, run))
}
export function lineUp(run: WorkflowRun) {
  const vars = varsOf(run), state = vars.state ?? {}, begins = beginsOf({ run, state, now: Date.now() })
  if (begins && begins !== state.begins) saveRun(run.id, { vars: { ...vars, state: { ...state, begins } } })
}

const CUT_OFF = 3
async function aiResearch(c: Visit): Promise<Plan> {
  const { computer: waited, late, broken, tries = 0 } = c.state, { config } = c, ids: string[] = config.accounts ?? [], goOn = isSwitchedOn(config, 'goOn'), model = config.model ?? 'fast'
  const begins = beginsOf(c), state: Visit['state'] = { begins, late, broken }, accounts = listAccounts().filter(a => ids.includes(a.id)), key = searchStatus(), line = `${c.w.id} ${c.step.id} ${model}`, noAi = aiTrouble.get(line)
  const chosen = (trouble?: Trouble) => { if (trouble?.runId !== c.run.id) return c.test; trouble.runId = ''; return true }
  const triesSearch = chosen(searchTrouble), triesAi = chosen(noAi), [you, your] = alone() ? ['you', 'your'] : ['an owner', "the owner's"]
  const forComputer = (computer: ComputerWait, what: string, label: string): Hold => ({ until: begins, what, state: { ...state, computer, label } })
  const away = () => forComputer({ why: 'away', goOn }, `for ${your} computer. It has to be on, with Homou open${goOn ? '' : ', and then somebody has to press Resume'}`, `Waiting for ${your} computer`)
  const signIn = ({ id, name }: Pick<Account, 'id' | 'name'>) => forComputer({ why: 'signed_out', account: id, goOn: true }, `for ${you} to sign in to ${name} again`, `Waiting for ${you} to sign in to ${name}`)
  const forAll = (name: string, message: string, more: object): Hold => ({ until: begins, what: `for ${name}. ${message.replace(/\.$/, '')}`, state: { ...state, ...more, ids, label: `Waiting for ${name}` } })
  const forSearch = (message: string): Hold => {
    if (!key || searchStatus()?.trouble) alertOnce('search', 7 * DAY, 'Automations are waiting for Perplexity', { body: `${aboutPart('search', message).replace(/\.$/, '')}. They carry on by themselves once it works.`, link: NEEDS.search.to })
    return forAll('Perplexity', message, { search: true })
  }
  const forAi = (message: string) => forAll('AI', message, { ai: line })

  if (begins && begins <= c.now) return skip('the appointment began before this could be looked up', { vars: { mute: true } })
  if (ids.some(id => !accounts.some(a => a.id === id))) throw new AppError('An account it uses was removed. Pick another one in this step.')
  const out = accounts.find(a => a.signedOut), at = accounts.length ? computer() : 'here'
  if (out) return signIn(out)
  if (duty.closing || at === 'soon') return { until: c.now + 15_000, what: at === 'soon' ? `for ${your} computer` : 'a moment', state: c.state }
  if (at === 'away' || (accounts.length && waited?.why === 'away' && !canGo({ ...waited, goOn }))) return away()
  if (!key && !ids.length) return c.test ? { detail: 'Would look this up on the web once Perplexity is connected', output: { text: '' } } : forSearch(needs('search').message)
  const noSearch = key && (key.trouble?.message ?? searchTrouble.why)
  if (noSearch && !triesSearch) return forSearch(noSearch)
  if (noAi && !triesAi) return forAi(noAi.why)
  if (tries >= CUT_OFF) throw new AppError('It was cut off three times')

  let paid = false, why = ''
  const brokenOff = () => { state.broken = (broken ?? 0) + 1; if (state.broken >= CUT_OFF) throw new AppError(why) }
  const instead = (err: unknown): Hold => {
    if (c.test || !(err instanceof AppError)) throw err
    why = err.message
    if (err.code === 'stopped' && duty.closing) return { until: Date.now() + 15_000, what: 'a moment', state }
    if (err.code === 'computer_gone') return away()
    if (err.code === 'signed_out') return signIn(accounts.find(a => a.id === err.data)!)
    if (err.data === 'search') {
      if (err.code === 'search_failed') brokenOff()
      Object.assign(searchTrouble, { why: ['not_connected', 'search_credit'].includes(err.code) ? '' : why, at: Date.now() })
      return forSearch(why)
    }
    if (paid && AWAY.includes(err.code) && err.code !== 'ai_timeout') brokenOff()
    if (err.code !== 'ai_timeout') throw err
    if (late) throw new AppError('This took too long, twice. Ask for less, or choose a quicker depth.')
    return { until: Date.now() + MINUTE, what: 'a minute to try again, because this took too long', state: { ...state, late: true } }
  }
  const prompt = renderPrompt(config.prompt, c.ctx), output = renderPrompt(config.output, c.ctx)
  const got = await ask({ ...c, state }, async (): Promise<Outcome | Hold> => {
    try {
      assertReady({ background: true, model })
      saveRun(c.run.id, { vars: { ...c.vars, state: { ...state, tries: tries + 1 } } })
      const { text } = await research({ title: `${c.w.name}: ${stepName(c.step)}`, contactId: c.run.contactId, ctx: c.ctx, prompt, output, accounts, depth: config.depth, model, knowledge: isSwitchedOn(config, 'includeKnowledge'), wanted: () => !duty.closing && getRun(c.run.id)?.status === 'active', onCost: () => { paid = true } })
      searchTrouble.why = ''
      if (key && !searchStatus()?.trouble) clearAlert('search')
      return { detail: `AI found: ${text}`, output: { text } }
    } catch (err) { return instead(err) }
  })
  if (!('hold' in got) || paid) { aiTrouble.delete(line); return 'hold' in got ? got.hold : got.answer }
  if (!aiOff()) aiTrouble.set(line, { why, at: Date.now(), runId: '' })
  return forAi(why)
}

// ---- Deals and appointments ----

/** The deal this workflow is about, or else the one that best fits. */
function dealFor(c: Visit, pipelineId?: string, status: 'open' | 'any' = 'open') {
  const own = findOpportunity(c.run.opportunityId)
  if (own || !c.run.contactId) return own
  const all = listOpportunities({ contactId: c.run.contactId, ...(status === 'open' && { status }) }).sort((a, b) => b.createdAt - a.createdAt)
  return all.find(o => o.pipelineId === pipelineId) ?? all[0] ?? null
}
const stageOf = (pipelineId: string, stageId: string) => {
  const pipeline = getPipeline(pipelineId), index = pipeline.stages.findIndex(s => s.id === stageId)
  if (index < 0) throw new AppError('That stage was deleted. Pick another one in this step.')
  return { pipeline, index, name: pipeline.stages[index].name }
}

// ---- Goals ----

type GoalConfig = { event: 'answered' | 'replied' | 'booked' | 'tag' | 'won' | 'stage'; tagIds?: string[]; stageId?: string; otherwise?: 'wait' | 'continue' | 'end' }
const goalText = (c: Visit) => ({
  answered: 'a teammate answers', replied: 'they reply', booked: 'they book an appointment', won: 'an opportunity is won', stage: 'an opportunity reaches the stage',
  tag: `they get the tag ${listTags().filter(t => c.config.tagIds?.includes(t.id)).map(t => t.name).join(' or ')}`,
})[(c.config as GoalConfig).event]
const newestReply = (contactId: string, since: number, channel?: string) => db.select().from(messages).where(and(eq(messages.contactId, contactId), eq(messages.direction, 'in'), channel && channel !== ANY_VALUE ? eq(messages.channel, channel as 'sms') : inArray(messages.channel, ['sms', 'email']), gt(messages.createdAt, since))).orderBy(desc(messages.createdAt)).limit(1).get()
const JUST_MOVED = 'a moment, because the opportunity was just changed'
function goalReached({ run, config }: Visit) {
  const goal = config as GoalConfig, contactId = run.contactId!, deal = dealOf(run)
  const theirs = deal ? eq(opportunities.id, deal) : eq(opportunities.contactId, contactId)
  const there = (is: SQL | undefined) => { const ids = db.select({ id: opportunities.id }).from(opportunities).where(and(theirs, is)).all().map(o => o.id); return ids.length > 0 && ids.every(moveCanBeUndone) ? 'just' : ids.length > 0 }
  switch (goal.event) {
    case 'answered': return !!answerSince(contactId, run.createdAt)
    case 'replied': return !!newestReply(contactId, run.createdAt)
    case 'booked': return listAppointments({ contactId, upcoming: true }).length > 0 || !!db.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.contactId, contactId), gte(appointments.createdAt, run.createdAt), sql`${appointments.status} not in ('cancelled', 'invalid')`)).get()
    case 'tag': return findContact(contactId)!.tags.some(t => goal.tagIds?.includes(t.id))
    case 'won': return there(and(eq(opportunities.status, 'won'), gte(opportunities.closedAt, run.createdAt)))
    case 'stage': return there(eq(opportunities.stageId, goal.stageId ?? ''))
  }
}
/** Why nobody can reach this goal any more: every tag it names, or its stage, was deleted. */
export function goalLost({ config }: WorkflowStep) {
  const { event, tagIds = [], stageId = '' } = config as GoalConfig
  if (event === 'tag' && !db.select({ id: tags.id }).from(tags).where(inArray(tags.id, tagIds)).get()) return 'The tag it waits for was deleted'
  if (event === 'stage' && !db.select({ id: stages.id }).from(stages).where(eq(stages.id, stageId)).get()) return 'The stage it waits for was deleted'
  return null
}

// ---- Waits ----

/**
 * When a wait that began at `from` is over. People from a list wait whole days until its hours open on that day, everyone else to the minute.
 * It is always worked out from the beginning, so a changed wait or changed hours count for everyone who is in the middle of it.
 */
export function waitEnd({ settings: { sending }, paced, practice }: Pick<Visit, 'settings' | 'paced' | 'practice'>, from: number, d: Duration) {
  if (practice) return from + Math.round(durationMs(d) / DAY * PRACTICE_DAY)
  const days = d.unit === 'days' ? Number(d.amount) : d.unit === 'weeks' ? d.amount * 7 : NaN
  return (paced && sending && Number.isInteger(days) ? dueAfter(sending, from, days) : null) ?? shift(from, d)
}
const TOO_LATE = { continue: {}, skip: { vars: { mute: true } }, end: null }
/** What to do when the time to wait for is already behind us. */
function passed(c: Visit, why: string, choice = (c.config.ifPassed ?? 'continue') as keyof typeof TOO_LATE): Outcome {
  if (choice === 'end') return { detail: `${why}, so the automation ended`, end: why }
  return { detail: choice === 'skip' ? `${why}, so messages are skipped until the next wait` : `${why}, so it carried on`, vars: { mute: choice === 'skip' } }
}
function waitStep(c: Visit): Plan {
  const { config, now, state, run } = c
  if (config.mode === 'duration' || config.mode === 'time') {
    const from: number = state.from ?? now, until: number = state.until != null && (state.from == null || config.mode === 'time') ? state.until : config.mode === 'duration' ? waitEnd(c, from, config.duration) : c.practice ? now + PRACTICE_DAY : nextClock(now, config.time, config.days)
    if (now >= until) return { detail: config.mode === 'duration' ? `Waited ${sayDuration(config.duration)}` : `Waited until ${sayWhen(until, now)}`, vars: { mute: false } }
    return { until, what: `until ${sayWhen(until)}`, state: { until, from } }
  }
  // These follow the record: when the date or the appointment changes, the wait changes with it.
  const before = config.direction !== 'after'
  let moment: number | null, about: string
  if (config.mode === 'appointment') {
    const a = findAppointment(run.appointmentId)
    about = 'the appointment'
    // Changed by hand a moment ago, and Undo would not wake this wait again.
    if (a && changeHeld(a.id)) return { until: now + undoWindow.ms, what: 'a moment, because the appointment was just changed', state: { ...state, follows: true } }
    if (a && !isOn(a) && run.trigger.type !== 'appointment_status') return { detail: 'The appointment was cancelled, so the automation ended', end: 'The appointment was cancelled' }
    moment = a ? (before ? a.startAt : a.endAt) : null
    if (moment == null) return state.until != null || visitDeleted(c) ? { detail: 'The appointment was deleted, so the automation ended', end: 'The appointment was deleted' } : passed(c, 'There is no appointment in this automation')
  } else {
    about = writableFields().get(config.field)?.label ?? 'the date'
    const saved = getPath(c.ctx, config.field)
    moment = config.field === 'contact.date_of_birth' ? nextBirthday(saved, state.from ?? now) : savedDate(saved)
    if (moment == null) return state.until != null ? { detail: `${about} was cleared, so the automation ended`, end: `${about} was cleared` } : passed(c, `${about} is empty`)
    // The dates on a deal are saved as the midnight they begin with, on the clock of the business or of this computer.
    const day = typeof saved === 'number' && [local(saved), new Date(saved)].find(d => !d.getHours() && !d.getMinutes())
    if (day) moment = clockTime(day, '09:00')
  }
  const real = shift(moment, config.offset, before ? -1 : 1), until: number = c.practice ? state.until ?? now + Math.round(Math.max(0, real - now) / DAY * PRACTICE_DAY) : real
  if (now < until) return { until, what: `until ${sayWhen(until)}, ${sayDuration(config.offset)} ${before ? 'before' : 'after'} ${about}`, state: { until, from: state.from ?? now, follows: true } }
  if (state.until == null) return passed(c, `${sayWhen(until, now)} had already passed`)
  // The Mac slept through it. A reminder is pointless once the thing itself has started.
  if (before && now >= moment) return passed(c, `${about} had already started when the CRM was back`, config.ifPassed === 'end' ? 'end' : 'skip')
  return { detail: `Waited until ${sayWhen(until, now)}`, vars: { mute: false } }
}
/** The other way round: for a teammate to get back to them by hand. */
function waitTeammate(c: Visit): Plan {
  const { config, now, state, run } = c, since: number = state.since ?? now, from: number = state.from ?? now, until = waitEnd(c, from, config.timeout)
  const said = c.test ? undefined : answerSince(run.contactId!, since, config.channel)
  if (said) return { detail: `${nameOf(said.memberId)} ${said.channel === 'call' ? 'called' : `answered: ${short(said.body)}`}`, branch: 'replied', output: { body: said.channel === 'call' ? '' : said.body }, vars: { mute: false } }
  if (now >= until) return { detail: `Nobody answered in ${sayDuration(config.timeout)}`, branch: 'timeout', vars: { mute: false } }
  return { until, what: `for a teammate to answer until ${sayWhen(until)}`, state: { teammate: true, since, from, until }, testBranch: 'timeout' }
}
function waitReply(c: Visit): Plan {
  if (c.config.from === 'teammate') return waitTeammate(c)
  const { config, now, state, vars, run } = c
  const since: number = state.since ?? Math.max(vars.sentAt ?? now, vars.seen ?? 0), from: number = state.from ?? now, until: number = state.until != null && state.from == null ? state.until : waitEnd(c, from, config.timeout)
  const reply = c.test ? undefined : newestReply(run.contactId!, since, config.channel)
  if (reply) return { detail: `They replied: ${short(reply.body)}`, branch: 'replied', output: { body: reply.body }, vars: { messageId: reply.id, seen: reply.createdAt, mute: false } }
  if (now >= until) return { detail: `No reply in ${sayDuration(config.timeout)}`, branch: 'timeout', vars: { mute: false } }
  return { until, for: { type: 'reply', channel: config.channel === ANY_VALUE ? 'any' : config.channel }, what: `for a reply until ${sayWhen(until)}`, state: { since, from, until }, testBranch: 'timeout' }
}
/** The call this automation asked for, or the one that was on the list already, so that it did not ask again. */
const callAsked = ({ run }: Visit) => {
  const ours = and(eq(tasks.workflowId, run.workflowId), gte(tasks.createdAt, run.createdAt))
  return db.select().from(tasks).where(and(eq(tasks.contactId, run.contactId!), eq(tasks.type, 'call'), or(ours, isNull(tasks.completedAt), gte(tasks.completedAt, run.createdAt)))).orderBy(desc(sql`${ours}`), desc(tasks.createdAt)).limit(1).get()
}
function waitCall(c: Visit): Plan {
  const { config, now, state, run, step } = c, task = c.test ? undefined : callAsked(c)
  // A call from before was about something else.
  const since: number = state.since ?? Math.min(Math.max(task?.createdAt ?? now, run.createdAt), now), from: number = state.from ?? now, until: number = waitEnd(c, from, config.timeout)
  const paths = step.branches!, last = paths.at(-1)!, hold = (until: number, what: string): Hold => ({ until, for: { type: 'call' }, what, state: { since, from, until }, testBranch: last.id })
  const said = c.test ? [] : db.select().from(calls).where(and(eq(calls.contactId, run.contactId!), gte(calls.startedAt, since), isNotNull(calls.outcome))).orderBy(asc(calls.startedAt)).all()
  // Picked a moment ago, and Undo would not bring them back here.
  if (said.some(k => resultHeld(k.id))) return hold(now + undoWindow.ms + 1_000, 'a moment, because the result was only just picked')
  const results = listResults(), done = (id: string) => results.find(r => r.id === id)?.then !== 'next_day' && results.find(r => r.id === id)?.then !== 'ask'
  for (const k of said.toReversed()) {
    const id = resultId(k.outcome)!, path = paths.slice(0, -1).find(b => resultsOf(b).includes(id))
    // Nobody picked up, so the call is still to be made. Unless there is a path for just that.
    if (path || done(id)) return { detail: `The call: ${sayResult(id)}. Took "${(path ?? last).name}"`, branch: (path ?? last).id, output: { result: sayResult(id) }, vars: { mute: false } }
  }
  if (task?.completedAt && !said.length && now - task.completedAt >= undoWindow.ms) return { detail: `The call was ticked off. Took "${last.name}"`, branch: last.id, vars: { mute: false } }
  if (now >= until) return { detail: `No call in ${sayDuration(config.timeout)}. Took "${last.name}"`, branch: last.id, vars: { mute: false } }
  if (task?.completedAt && !said.length) return hold(now + undoWindow.ms, 'a moment, because the call was only just ticked off')
  return hold(until, `for a call with them until ${sayWhen(until)}`)
}
function waitUntil(c: Visit): Plan {
  const { config, now, state, run } = c
  const since: number = state.since ?? now, until: number = state.until != null && state.since == null ? state.until : waitEnd(c, since, config.timeout)
  const reply = run.contactId && !c.test ? newestReply(run.contactId, since) : undefined
  const ctx = reply ? { ...c.ctx, message: { id: reply.id, body: reply.body, subject: reply.subject, channel: reply.channel } } : c.ctx
  // What they wrote was what it waited for, so it does not count against them any more.
  const used = reply && (config.filters as ConditionGroup).conditions.some(f => f.field.startsWith('message.'))
  const met = holds(c.w, ctx, config.filters), early = met && !c.test && moveCanBeUndone(ctx.opportunity.id)
  if (met && !early) return { detail: 'It became true', branch: 'met', vars: { mute: false, ...(reply && { messageId: reply.id }), ...(used && { seen: reply.createdAt }) } }
  if (now >= until && !early) return { detail: `Not true after ${sayDuration(config.timeout)}`, branch: 'timeout', vars: { mute: false } }
  return { until: early ? now + undoWindow.ms : until, for: { type: 'conditions', filters: config.filters as ConditionGroup }, what: early ? JUST_MOVED : `for the conditions to be true, until ${sayWhen(until)}`, state: { since, until }, testBranch: 'timeout' }
}

export const dripKey = (workflowId: string) => `workflow_drip:${workflowId}`
/** Books this run into the first batch with room and says when that batch goes. */
function dripSlot(c: Visit): number {
  const every = c.config.every as Duration, all = getSetting<Record<string, { at: number; used: number }>>(dripKey(c.run.workflowId)) ?? {}
  const last = all[c.step.id]
  let slot = !last || shift(last.at, every) <= c.now ? { at: c.now, used: 0 } : last
  if (slot.used >= Math.max(1, Number(c.config.batch))) slot = { at: shift(slot.at, every), used: 0 }
  // Batches line up inside the send window, so a night's worth does not go out at once in the morning.
  slot.at = opens(c, slot.at)
  setSetting(dripKey(c.run.workflowId), { ...all, [c.step.id]: { ...slot, used: slot.used + 1 } })
  return slot.at
}

// ---- Data ----

const NUMERIC: Record<string, (a: number, b: number) => number> = { add: (a, b) => a + b, subtract: (a, b) => a - b, multiply: (a, b) => a * b, divide: (a, b) => a / b, round: a => Math.round(a) }
function calculate(c: Visit): unknown {
  const { config, ctx } = c, input = rawValue(config.input, ctx), value = text(c, config.input)
  if (config.operation in NUMERIC) {
    const b = config.operation === 'round' ? 0 : toNumber(rawValue(config.second, ctx))
    if (config.operation === 'divide' && !b) throw new AppError('It cannot divide by zero')
    // Keeps 0.1 + 0.2 at 0.3.
    return Number(NUMERIC[config.operation](toNumber(input), b).toPrecision(12))
  }
  switch (config.operation) {
    case 'uppercase': return value.toUpperCase()
    case 'lowercase': return value.toLowerCase()
    case 'titlecase': return value.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, gap, letter) => gap + letter.toUpperCase())
    case 'first_word': return value.split(/\s+/)[0]
    case 'replace': { const find = render(config.second, ctx); return find ? value.replaceAll(find, () => render(config.third, ctx)) : value }
    case 'currency': { const n = toNumber(input); return n.toLocaleString('en-US', { style: 'currency', currency: getAccount().currency, maximumFractionDigits: n % 1 ? 2 : 0 }) }
    case 'phone': return formatPhone(normalizePhone(value)) || value
    case 'date': case 'add_days': {
      if (!value) return ''
      const at = savedDate(input)
      if (at == null) throw new AppError(`"${value}" is not a date`)
      const day = local(config.operation === 'date' ? at : shift(at, { amount: Math.round(toNumber(rawValue(config.second, ctx))), unit: 'days' }))
      try { return format(day, config.format || 'MMMM d, yyyy') } catch { throw new AppError(`"${config.format}" is not a date format. Try MMMM d, yyyy`) }
    }
    default: return value
  }
}

function webhook(c: Visit): Plan {
  const { config, ctx, run, step } = c
  assertFilled(c, config.url, ...((config.data ?? []) as KeyValue[]).map(d => d.value), ...((config.headers ?? []) as KeyValue[]).map(h => h.value))
  // A tag at the very start may hold the whole address. Anywhere else it is one piece of it.
  let url = String(config.url ?? '').trim().replace(/\{\{[^}]*\}\}/g, (tag, at) => (at === 0 ? text(c, tag) : encodeURIComponent(text(c, tag))))
  const method = config.method ?? 'POST', rows = ((config.data ?? []) as KeyValue[]).filter(d => d.key?.trim())
  const data = Object.fromEntries(rows.map(d => [d.key.trim(), rawValue(d.value, ctx)]))
  let body: string | undefined
  if (method === 'GET') {
    if (rows.length && URL.canParse(url)) { const u = new URL(url); for (const [k, v] of Object.entries(data)) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); url = u.href }
  } else body = JSON.stringify(rows.length ? data : { workflow: { id: run.workflowId, name: getWorkflow(run.workflowId).name }, ...Object.fromEntries(['contact', 'company', 'opportunity', 'appointment', 'message'].filter(k => Object.keys(ctx[k]).length).map(k => [k, ctx[k]])) })
  const headers = { 'user-agent': 'homou-webhook/1.0', ...(body !== undefined && { 'content-type': 'application/json' }), ...Object.fromEntries(((config.headers ?? []) as KeyValue[]).filter(h => h.key?.trim()).map(h => [h.key.trim().toLowerCase(), text(c, h.value).replace(/[\r\n]+/g, ' ')])) }
  const host = URL.canParse(url) ? new URL(url).hostname : url
  return {
    would: `send ${method} to ${url}${body ? ` with ${short(body, 1_000)}` : ''}`, output: { status: 200, body: '(their reply)' },
    send: async () => {
      const reply = await callWebhook({ method, url, headers, body })
      const size = JSON.stringify(reply.body).length
      const output = { status: reply.status, body: size > 50_000 ? JSON.stringify(reply.body).slice(0, 50_000) : reply.body }
      // A workflow that looks at the status code wants to handle errors itself.
      if (reply.status >= 400 && !JSON.stringify(c.graph).includes(`steps.${step.id}.status`)) throw new AppError(`${host} answered with an error (${reply.status}). ${short(typeof reply.body === 'string' ? reply.body.replace(/<[^<>]+>/g, ' ') : JSON.stringify(reply.body))}`.trim())
      return { detail: `${host} answered ${reply.status}`, output }
    },
  }
}
/** Whether running a step again after a crash could repeat something outside the CRM. */
export const cannotRepeat = (step: WorkflowStep) => ['ai_agent', 'ai_call'].includes(step.type) || (step.type === 'webhook' && !REPEATABLE.includes(step.config.method ?? 'POST'))

// ---- The list ----

const tagNames = (ids: string[]) => { const all = listTags(); const found = ids.map(id => all.find(t => t.id === id)).filter(t => t != null); if (!found.length) throw new AppError('The tag it uses was deleted. Pick another one in this step.'); return found }
/** A line in the bell of everybody it is for, and by email for whoever wants to be told of it that way. */
function tell(c: Visit, title: string, body: string): Plan {
  const { run, config } = c, { meant, told } = toldAbout(c.w, idsOf(c), config.to), who = told.length ? names(told) : 'the admins'
  // Whoever does not see the contact hears nothing. It must not get lost because of that.
  const why = told.length ? '' : meant.length ? `. ${names(meant)} ${meant.length > 1 ? 'do' : 'does'} not see this contact` : '. Nobody it is for is here'
  return { would: `notify ${who}: ${title}${body ? `. ${body}` : ''}`, act: () => { notify(title, { to: told.length ? told : { kind: 'admins' }, kind: config.mail ? 'mention' : 'message', ...(!config.mail && { mail: false as const }), about: run.contactId, body: body || undefined, link: run.contactId ? `/contacts/${run.contactId}` : `/workflows/${run.workflowId}` }); return { detail: `Notified ${who}: ${title}${why}` } } }
}
const quoted = (names: string[]) => names.map(n => `"${n}"`).join(', ')
const sayField = (path: string) => writableFields().get(path)?.label ?? path

const EMERGENCY_NUMBERS = new Set(['911', '1911', '933', '988', '112', '999', '000'])
const AI_CALL_CAP = 5
function assertUnderCallCap(contactId: string, name: string) {
  const made = db.select({ n: count() }).from(messages).where(and(eq(messages.contactId, contactId), eq(messages.direction, 'out'), eq(messages.channel, 'call'), inArray(messages.source, ['workflow', 'agent']), gt(messages.createdAt, Date.now() - HOUR), sql`${messages.status} <> 'failed'`)).get()!.n
  if (made >= AI_CALL_CAP) throw new AppError(`${name} already got ${made} automated calls in the last hour, so this was stopped to be safe`, { code: 'message_cap' })
}
function nightThere(c: Visit, phone: string): Outcome | Hold | null {
  const from = opensAt(zonesOf(c.ctx.contact.timezone, phone), c.now), visit = findAppointment(c.run.appointmentId)
  if (from <= c.now || c.test) return null
  if (visit && isOn(visit) && visit.startAt > c.now && visit.startAt <= from) return skip('the appointment starts before it is day where they are')
  return { until: from, what: `until ${sayWhen(from)}, when it is not too early or too late where they are`, state: { ...c.state, label: undefined } }
}
function blueboxCall(visit: Visit): Plan {
  const c = resumed(visit), { config, ctx, run } = c
  if (c.vars.mute) return skip('the time it was meant for has passed')
  if (ctx.contact.dnd_call) return skip(`${firstName(c)} asked not to be called`)
  if (!ctx.contact.phone) return skip(`${firstName(c)} has no phone number${notTheirs(c)}`)
  const phone = normalizePhone(ctx.contact.phone)
  if (!phone) return skip(`${firstName(c)} has no usable phone number`)
  if (silentNumbers('call').has(phone) || askedBefore([phone])?.all || askedBefore([phone])?.call) return skip('somebody at this number asked not to be called')
  if (EMERGENCY_NUMBERS.has(phone.replace(/\D/g, ''))) return skip('emergency numbers cannot be called')
  const practice = c.practice || getSetting('practice_mode') === true
  const held = run.contactId ? aiCallHeldBack(run.contactId, phone, { really: !practice }) : null
  if (held) return skip(held)
  if (aboutNothing(c, config.prompt)) return skip('the appointment it is about was cancelled')
  const later = whileLocked(visit) ?? outOfHours(c) ?? (practice ? null : nightThere(c, phone))
  if (later) return later
  const waits = waitsFor(c, missingTags(config.prompt ?? '', ctx)) ?? waitsForLink(c, [config.prompt])
  if (waits) return waits
  assertFilled(c, config.prompt)
  const prompt = text({ ...c, ctx: inWords(ctx) }, config.prompt)
  if (!prompt) throw new AppError('What the call is about is empty once its merge tags are filled in')
  return {
    would: `have Bluebox call ${firstName(c)}: ${short(prompt)}`,
    plays: true,
    output: { callId: '', status: 'in_progress' },
    send: async () => {
      const sample = !!findContact(run.contactId)?.sample
      if (!practice && (process.env.CRM_HOST || !blueboxOn())) return untilSetUp(c, 'ai_calls')
      if (practice || blueboxSettings().mode === 'Rehearsal') {
        const call = sample && logCall({ phone, contactId: run.contactId, direction: 'out', line: null, answered: true, practice: true })
        return { detail: `Practiced AI call to ${firstName(c)}: ${short(prompt)}`, output: { callId: call ? call.id : '', status: 'completed' } }
      }
      if (sample) return skip(`${firstName(c)} is a sample person with a made-up number`)
      assertUnderCallCap(run.contactId!, firstName(c))
      const started = await startInBluebox({ phone, contactId: run.contactId, practice: false }, { opportunityId: run.opportunityId, appointmentId: run.appointmentId, goal: renderPrompt(config.prompt, ctx), place: `Automation: ${c.w.name}` })
        .catch(err => (err instanceof AppError && /^(bluebox_|not_connected)/.test(err.code) ? err : Promise.reject(err)))
      if (started instanceof AppError) {
        if (started.code === 'not_connected') return untilSetUp(c, 'ai_calls')
        if (started.code === 'bluebox_blocked') return skip('they told Bluebox never to call again')
        if (started.code === 'bluebox_busy') return { until: c.now + MINUTE, what: 'for its turn, because Bluebox makes one call at a time', state: { ...c.state, label: 'Waiting for its turn' } }
        const until = c.now + 5 * MINUTE
        alertOnce('bluebox', DAY, 'Automations are waiting for Bluebox', { body: `${started.message} They carry on by themselves once it answers.`, link: cardLink('bluebox') })
        return { until, what: `for Bluebox until ${sayWhen(until)}. ${started.message}`, state: { ...c.state, label: 'Waiting for Bluebox' } }
      }
      return {
        detail: `${started.live ? 'Called' : 'Asked Bluebox to call'} ${firstName(c)}${started.live ? ' through Bluebox' : ''}: ${short(prompt)}`,
        output: { callId: started.callId ?? started.sid, status: started.live ? 'in_progress' : 'waiting' },
      }
    },
  }
}

export const HANDLERS: Record<string, (c: Visit) => Plan | Promise<Plan>> = {
  send_sms: c => message(c, 'sms'),
  ai_call: blueboxCall,
  send_email: c => (c.config.thread || c.paced || c.settings.email ? emailStep(c) : message(c, 'email')),
  notify_me: c => {
    const title = text(c, c.config.title), body = text(c, c.config.body)
    if (!alone()) return tell(c, title, body)
    return { would: `notify you: ${title}${body ? `. ${body}` : ''}`, act: () => { notify(title, { kind: 'message', body: body || undefined, link: c.run.contactId ? `/contacts/${c.run.contactId}` : `/workflows/${c.run.workflowId}` }); return { detail: `Notified you: ${title}` } } }
  },
  add_comment: visit => {
    const c = resumed(visit), waits = waitsFor(c, missingTags(c.config.body ?? '', c.ctx))
    if (waits) return waits
    assertFilled(c, c.config.body)
    const { meant, told } = alone() || !c.config.names ? { meant: [], told: [] } : toldAbout(c.w, idsOf(c), c.config.names), body = [...told.map(id => `@${nameOf(id)}`), text(c, c.config.body)].join(' ')
    const why = !c.config.names || told.length ? '' : meant.length ? `. ${names(meant)} ${meant.length > 1 ? 'do' : 'does'} not see this contact, so nobody is named` : '. Nobody it names is here'
    return { would: `add this comment: ${body}`, send: async id => { await sendMessage({ id, contactId: c.run.contactId!, channel: 'comment', body, mentionIds: told }); return { detail: `Commented: ${body}${why}` } } }
  },
  update_conversation: c => {
    const [patch, does, did] = ({
      close: [{ status: 'closed' }, 'close', 'Closed'], open: [{ status: 'open', snoozedUntil: null }, 'open', 'Opened'], read: [{ unread: 0 }, 'mark as read', 'Marked as read:'], unread: [{ unread: 1 }, 'mark as unread', 'Marked as unread:'],
      star: [{ starred: true }, 'star', 'Starred'], unstar: [{ starred: false }, 'remove the star from', 'Removed the star from'],
    } as const)[c.config.action as 'close']
    return { would: `${does} the conversation`, act: () => { updateConversation(ensureConversation(c.run.contactId!).id, patch as Partial<typeof conversations.$inferSelect>); return { detail: `${did} the conversation` } } }
  },

  ai_write: aiWrite, ai_decide: aiDecide, ai_extract: aiExtract, ai_agent: aiAgent, ai_research: aiResearch,

  add_tag: c => {
    const tags = tagNames(c.config.tagIds), names = quoted(tags.map(t => t.name))
    return {
      would: `add ${names}`, pretend: { 'contact.tag_ids': [...new Set([...c.ctx.contact.tag_ids, ...tags.map(t => t.id)])], 'contact.tags': [...new Set([...c.ctx.contact.tags, ...tags.map(t => t.name)])] },
      act: () => { for (const t of tags) addTag(c.run.contactId!, t.id); return { detail: `Added ${names}` } },
    }
  },
  remove_tag: c => {
    const tags = tagNames(c.config.tagIds), names = quoted(tags.map(t => t.name))
    return {
      would: `remove ${names}`, pretend: { 'contact.tag_ids': c.ctx.contact.tag_ids.filter((id: string) => !tags.some(t => t.id === id)), 'contact.tags': c.ctx.contact.tags.filter((n: string) => !tags.some(t => t.name === n)) },
      act: () => { for (const t of tags) removeTag(c.run.contactId!, t.id); return { detail: `Removed ${names}` } },
    }
  },
  update_fields: c => {
    const rows = (c.config.values as FieldValue[]).filter(r => r.field), values: Record<string, unknown> = {}, kept: string[] = []
    for (const { field, value } of rows) {
      const v = rawValue(value, c.ctx)
      // Left blank on purpose clears the field. A merge tag that came out blank does not.
      if (String(value ?? '').trim() && (v == null || v === '')) kept.push(sayField(field)); else values[field] = v
    }
    if (!Object.keys(values).length) return skip(`there was nothing to put in ${kept.join(', ')}`)
    const note = kept.length ? `. Left alone because the new value was blank: ${kept.join(', ')}` : ''
    return { would: `set ${Object.entries(values).map(([k, v]) => `${sayField(k)} to "${v}"`).join(', ')}${note}`, pretend: values, act: () => ({ detail: `Updated ${setFields(c.run, values).join(', ')}${note}` }) }
  },
  create_contact: c => {
    const email = text(c, c.config.email), phone = text(c, c.config.phone), name = text(c, c.config.name), keep = !!c.config.switch
    if (!email && !phone && !name) return skip('there was no email, phone or name to look for')
    const found = (email && findByAddress({ email })) || (phone && findByAddress({ phone })) || null
    const move = (id: string): Partial<Outcome> => (keep ? { run: { contactId: id, opportunityId: null, appointmentId: null } } : {})
    if (found) return { detail: `Found ${found.name}`, output: { id: found.id, name: found.name }, ...move(found.id) }
    return {
      would: `add ${name || email || phone} as a new contact`, output: { id: 'new', name: name || email || phone },
      act: () => {
        const gone = (email && anybody({ email })) || (phone && anybody({ phone }))
        const added = gone ? comeBack(gone.id, 'An automation was about to add them again') : createContact({ email: email || undefined, phone: phone || undefined, name: name || undefined, source: 'Automation' })
        return { detail: gone ? `Brought back ${added.name}, who was deleted` : `Added ${added.name}`, output: { id: added.id, name: added.name }, ...move(added.id) }
      },
    }
  },
  add_note: c => { const body = text(c, c.config.body); return { would: `add this note: ${body}`, act: () => { createNote({ contactId: c.run.contactId, opportunityId: c.run.opportunityId, body }); return { detail: `Added note: ${body}` } } } },
  create_task: c => {
    const { config } = c, title = text(c, config.title), by = config.due?.amount != null ? shift(c.now, config.due) : null
    // A call that is due in days is due on that day: at a time of day it would only come up then. And 0 days is today, not already over.
    const dueAt = by && ['days', 'weeks'].includes(config.due.unit) && (config.type === 'call' || !config.due.amount) ? dayEnd(by) : by
    // One call to somebody is enough, however many automations ask for it. One that is planned for later than this is another call.
    const listed = config.type === 'call' && c.run.contactId && !c.test ? db.select({ title: tasks.title, dueAt: tasks.dueAt }).from(tasks).where(and(eq(tasks.type, 'call'), eq(tasks.contactId, c.run.contactId), isNull(tasks.completedAt))).all().find(t => !t.dueAt || !dueAt || t.dueAt <= dueAt) : undefined
    if (listed) return skip(`${firstName(c)} is on ${alone() ? 'your' : 'a'} list of calls already, with "${listed.title}"`)
    const assignedId = (alone() ? config.for && whom(config.for, idsOf(c))[0] : personFor(c.w, idsOf(c), config.for)) ?? undefined, forWhom = assignedId ? ` for ${called(assignedId)}` : ''
    // A day without a time is a day on this computer, wherever the business is.
    const due = !dueAt ? '' : `, due ${hasTime(dueAt) ? sayWhen(dueAt) : format(dueAt, dueAt - c.now < 6 * DAY ? 'EEE' : 'EEE, MMM d')}`
    return {
      would: `add the task "${title}"${forWhom}${due}`,
      act: () => { createTask({ title, description: text(c, config.description) || null, type: config.type, priority: config.priority, dueAt, contactId: c.run.contactId, opportunityId: c.run.opportunityId, assignedId }); return { detail: `Added the task "${title}"${forWhom}${due}` } },
    }
  },
  set_dnd: c => {
    const { channel, on } = c.config as { channel: 'all' | 'sms' | 'email' | 'call'; on: boolean }
    const what = { all: 'anything', sms: 'texts', email: 'emails', call: 'calls' }[channel], each = channel === 'all' ? ['sms', 'email', 'call'] : [channel]
    // "Everything" counts for more than one channel, so they would still not get any.
    if (!on && channel !== 'all' && findContact(c.run.contactId)?.dnd.all) return skip(`everything is turned off for ${firstName(c)}, so ${what} stay off. Pick "Everything" in this step to turn them back on`)
    const dnd = on || channel !== 'all' ? { [channel]: on } : { all: false, sms: false, email: false, call: false }
    return { would: `turn ${what} ${on ? 'off' : 'back on'} for ${firstName(c)}`, pretend: Object.fromEntries(each.map(k => [`contact.dnd_${k}`, on])), act: () => { setDnd(c.run.contactId!, dnd, `An automation turned ${what} ${on ? 'off' : 'back on'}`); return { detail: `Turned ${what} ${on ? 'off' : 'back on'}` } } }
  },
  delete_contact: c => ({
    would: `delete ${c.ctx.contact.name} and end the automation`,
    act: () => { deleteContacts([c.run.contactId!]); return { detail: `Deleted ${c.ctx.contact.name}`, end: DELETED_THEM } },
  }),

  assign: c => {
    const { run, config } = c, contact = findContact(run.contactId)!, to = config.to as Give, person = memberOf(contact.assignedId), has = person && person.status !== 'left' ? person.id : null
    if (config.onlyFree && to.kind !== 'nobody' && has) return skip(`${firstName(c)} is with ${called(has)} already`)
    const whose = to.kind === 'nobody' ? 'nobody' : to.kind === 'member' ? called(to.id) : to.kind === 'shared' ? 'whoever is next' : 'the teammate it names'
    return {
      would: `give them to ${whose}`, output: { name: whose }, pretend: { 'contact.assigned_id': to.kind === 'member' ? to.id : to.kind === 'nobody' ? null : contact.assignedId ?? 'next' },
      act: () => {
        const { id, late } = give(to, `${run.workflowId}/${c.step.id}`, idsOf(c), has)
        if (!id && to.kind !== 'nobody') return skip(to.kind === 'shared' ? 'nobody it shares out to is in the team right now' : 'whoever it is for is not in the team right now')
        if (id === has) return skip(id ? `${firstName(c)} is with ${called(id)} already` : 'nobody has them')
        const hands = id ? { kind: 'member' as const, id } : { kind: 'nobody' as const }, deal = config.deal ? dealFor(c) : null
        assign({ what: 'contacts', ids: [run.contactId!], to: hands })
        // Told from here, so that it is known which automation it was, and that one does not start itself.
        emit('contact.updated', { contactId: run.contactId, data: { fields: ['contact.assigned_id'], from: has, to: id } })
        // Somebody else's deal stays with them.
        if (deal?.status === 'open' && deal.assignedId !== id && (!deal.assignedId || deal.assignedId === has)) assign({ what: 'opportunities', ids: [deal.id], to: hands })
        return id ? { detail: `Gave them to ${called(id)}${late ? '. Nobody is working right now, so it went to whoever is next' : ''}`, output: { id, name: nameOf(id) } } : { detail: 'Nobody has them any more', output: { name: '' } }
      },
    }
  },
  followers: c => {
    const { config } = c, contactId = c.run.contactId!, ids = whom(config.who as Who, idsOf(c)), there = followersOf(contactId).map(f => f.id), some = config.action === 'remove' ? there.filter(id => ids.includes(id)) : ids.filter(id => !there.includes(id) && id !== findContact(contactId)!.assignedId)
    if (!some.length) return skip(config.action === 'remove' ? 'none of them follows this contact' : ids.length ? 'they see this contact already' : 'nobody it is for is in the team right now')
    return config.action === 'remove' ? { would: `take ${names(some)} off the contact`, act: () => { for (const id of some) unfollow(contactId, id); return { detail: `${names(some)} ${some.length > 1 ? 'do' : 'does'} not follow them any more` } } }
      : { would: `let ${names(some)} follow the contact`, act: () => { follow(contactId, some, 'automation'); return { detail: `${names(some)} ${some.length > 1 ? 'follow' : 'follows'} them now` } } }
  },

  create_opportunity: c => {
    const { config, run } = c, { index, name: stage } = stageOf(config.pipelineId, config.stageId)
    const name = text(c, config.name) || c.ctx.contact.name, valueCents = text(c, config.value) ? Math.round(toNumber(rawValue(config.value, c.ctx)) * 100) : undefined
    const open = config.duplicates ? undefined : listOpportunities({ contactId: run.contactId!, pipelineId: config.pipelineId, status: 'open' })[0]
    const shown = open ? open.name : name
    const pretend = { 'opportunity.name': shown, 'opportunity.stage_id': config.stageId, 'opportunity.pipeline_id': config.pipelineId, 'opportunity.stage_name': stage, 'opportunity.status': 'open', ...(valueCents != null && { 'opportunity.value': valueCents / 100 }) }
    if (!open) return { would: `add the opportunity "${name}" in ${stage}`, output: { id: 'new' }, pretend, act: () => { const o = createOpportunity({ contactId: run.contactId, pipelineId: config.pipelineId, stageId: config.stageId, name, valueCents, source: 'Automation', ...((!alone() || config.for) && { assignedId: whom(config.for ?? { kind: 'assigned' }, idsOf(c))[0] ?? null }) }); return { detail: `Added the opportunity "${o.name}" in ${stage}`, output: { id: o.id }, run: { opportunityId: o.id } } } }
    // A deal that is already further along is not pulled back.
    const forward = index > stageOf(config.pipelineId, open.stageId).index
    return {
      would: `update the open opportunity "${open.name}"${forward ? ` and move it to ${stage}` : ''}`, output: { id: open.id }, pretend: { ...pretend, ...(!forward && { 'opportunity.stage_id': open.stageId, 'opportunity.stage_name': open.stageName }) },
      act: () => { if (forward || valueCents != null) updateOpportunity(open.id, { ...(forward && { pipelineId: config.pipelineId, stageId: config.stageId }), ...(valueCents != null && { valueCents }) }); return { detail: `Already had the open opportunity "${open.name}"${forward ? `, moved it to ${stage}` : ', left it in its stage'}`, output: { id: open.id }, run: { opportunityId: open.id } } },
    }
  },
  move_opportunity: c => {
    const { name: stage } = stageOf(c.config.pipelineId, c.config.stageId), deal = dealFor(c, c.config.pipelineId)
    if (!deal) return skip(`${firstName(c)} has no open opportunity`)
    return { would: `move "${deal.name}" to ${stage}`, pretend: { 'opportunity.stage_id': c.config.stageId, 'opportunity.pipeline_id': c.config.pipelineId, 'opportunity.stage_name': stage }, act: () => { updateOpportunity(deal.id, { pipelineId: c.config.pipelineId, stageId: c.config.stageId }); return { detail: `Moved "${deal.name}" to ${stage}`, run: { opportunityId: deal.id } } } }
  },
  opportunity_status: c => {
    const { status } = c.config, deal = dealFor(c, undefined, status === 'open' ? 'any' : 'open')
    if (!deal) return skip(`${firstName(c)} has no ${status === 'open' ? '' : 'open '}opportunity`)
    const lostReason = status === 'lost' ? text(c, c.config.lostReason) || null : null
    return { would: `mark "${deal.name}" as ${status}`, pretend: { 'opportunity.status': status }, act: () => { updateOpportunity(deal.id, { status, ...(lostReason && { lostReason }) }); return { detail: `Marked "${deal.name}" as ${status}`, run: { opportunityId: deal.id } } } }
  },

  book_appointment: c => {
    const calendar = getCalendar(c.config.calendarId), from = shift(c.now, c.config.after)
    const startAt = freeSlots(calendar.id, from, from + calendar.maxDaysAhead * DAY)[0]
    if (!startAt) throw new AppError(`There is no open time on "${calendar.name}"`)
    const time = format(local(startAt), "EEEE, MMMM d 'at' h:mm a")
    return { would: `book ${calendar.name} for ${time}`, output: { time }, act: () => { const a = bookAppointment({ calendarId: calendar.id, contactId: c.run.contactId, opportunityId: c.run.opportunityId, startAt, onlyIfFree: true }); return { detail: `Booked ${calendar.name} for ${time}`, output: { time }, run: { appointmentId: a.id }, vars: { appointmentId: a.id } } } }
  },
  appointment_status_set: c => {
    const { status } = c.config, all = listAppointments({ contactId: c.run.contactId! }).filter(a => !['cancelled', 'invalid'].includes(a.status))
    // Without one in the workflow: what is still to come for confirming or cancelling, what was last for showed or no-show.
    const a = findAppointment(c.run.appointmentId) ?? (status === 'confirmed' || status === 'cancelled' ? all.find(x => x.endAt > c.now) : all.findLast(x => x.startAt <= c.now))
    if (!a) return skip(`${firstName(c)} has no appointment to update`)
    const says = status === 'no_show' ? 'no-show' : status
    return { would: `mark "${a.title}" as ${says}`, pretend: { 'appointment.status': status }, act: () => { updateAppointment(a.id, { status }); return { detail: `Marked "${a.title}" as ${says}`, run: { appointmentId: a.id }, vars: { appointmentId: a.id } } } }
  },

  wait: waitStep, wait_reply: waitReply, wait_call: waitCall, wait_until: waitUntil,
  if_else: c => { const all = c.step.branches!, hit = all.slice(0, -1).find(b => holds(c.w, c.ctx, b.filters)) ?? all.at(-1)!; return { detail: `Took "${hit.name}"`, branch: hit.id } },
  split: c => {
    const all = c.step.branches!
    if (c.config.turns && !c.test) { const id = nextPerson(`${c.w.id}/${c.step.id}`, all.map(b => ({ id: b.id, share: 1 }))), hit = all.find(b => b.id === id)!; return { detail: `Took "${hit.name}", whose turn it was`, branch: hit.id } }
    let left = Math.random() * 100
    const hit = all.find(b => (left -= b.percent ?? 0) < 0) ?? all.at(-1)!
    return { detail: `Took "${hit.name}"`, branch: hit.id }
  },
  goal: c => {
    const what = goalText(c), { otherwise } = c.config as GoalConfig
    if (c.state.jumped) return { detail: `Goal reached (${what}), so it skipped ahead to here`, vars: { mute: false } }
    const got = goalReached(c)
    if (got === 'just' && !c.test) return { until: c.now + undoWindow.ms, what: JUST_MOVED, state: {} }
    if (got) return { detail: `Goal reached: ${what}`, vars: { mute: false } }
    if (otherwise === 'end') return { detail: `Goal not reached (${what}), so the automation ended`, end: 'The goal was not reached' }
    if (otherwise === 'continue') return { detail: `Goal not reached (${what}), so it carried on` }
    return { until: null, what: `until ${what}`, state: { goal: true } }
  },
  drip: c => {
    const batch = `${c.config.batch} every ${sayDuration(c.config.every)}`
    if (c.state.until != null) return c.now >= c.state.until ? { detail: `Let through, ${batch}` } : { until: c.state.until, what: `for its turn at ${sayWhen(c.state.until)}, ${batch}`, state: c.state }
    return { would: `let people through ${batch}`, act: () => { const until = dripSlot(c); return until <= c.now ? { detail: `Let through, ${batch}` } : { until, what: `for its turn at ${sayWhen(until)}, ${batch}`, state: { until } } } }
  },
  go_to: c => {
    const to = locate(c.graph, c.config.stepId)?.step
    // Trying out one step runs it without the rest around it.
    const elsewhere = !to && c.test ? locate(getWorkflow(c.run.workflowId).draft, c.config.stepId)?.step : null
    if (elsewhere) return { detail: `Would go to "${stepName(elsewhere)}"` }
    if (!to) throw new AppError('The step it jumps to was deleted')
    // Waits take no time in a test, so a loop would spin forever.
    if (c.test && !isAhead(c.graph, c.step.id, to.id)) return { detail: `Would go back to "${stepName(to)}" and repeat from there. The test stops here`, end: 'The test stopped where the automation repeats' }
    if ((c.vars.jumps ?? 0) >= 500) throw new AppError('It jumped back 500 times, so it was stopped')
    return { detail: `Went to "${stepName(to)}"`, goTo: to.id, vars: { jumps: (c.vars.jumps ?? 0) + 1, laps: (c.vars.laps ?? 0) + 1 } }
  },
  add_to_workflow: c => {
    const other = getWorkflow(c.config.workflowId), list = other.settings.sending
    return { would: `add ${firstName(c)} to "${other.name}"`, act: () => {
      const label = `"${getWorkflow(c.run.workflowId).name}"`, no = list ? admission(other, c.run.contactId!)(findContact(c.run.contactId)!) : null
      if (no && no.kind !== 'wait') return skip(`not added to "${other.name}". ${no.reason}`)
      // A list that is off or paused keeps them until it goes on.
      if (list && (other.status !== 'published' || no)) {
        if (findPerson(other.id, c.run.contactId)) return skip(`not added to "${other.name}". They are already in it`)
        db.insert(workflowPeople).values({ workflowId: other.id, contactId: c.run.contactId!, source: label }).run()
        return { detail: `Added to the list of "${other.name}"` }
      }
      const got = enrollAs(other, idsOf(c), { type: 'workflow', label: `Added by ${label}` })
      return 'why' in got ? skip(`not added to "${other.name}". ${got.why}`) : { detail: `Added to "${other.name}"` }
    } }
  },
  remove_from_workflow: c => {
    const { scope, workflowId } = c.config, one = scope !== 'others' && scope !== 'campaigns', name = one ? `"${getWorkflow(workflowId).name}"` : scope === 'campaigns' ? 'all email campaigns' : 'all other automations'
    if (one && workflowId === c.run.workflowId) return { detail: 'Left this automation', end: 'It removed itself' }
    const which = (id: string) => (one ? id === workflowId : id !== c.run.workflowId && (scope === 'others' || emailsAList(getWorkflow(id))))
    return { would: `stop ${name} for ${firstName(c)}`, act: () => {
      const why = `Stopped by "${getWorkflow(c.run.workflowId).name}"`, waiting = stillIn(c.run.contactId!).filter(x => !x.p.runId && which(x.w.id))
      for (const { p } of waiting) endPerson(p, 'stopped', why)
      const n = waiting.length + stopRuns(r => r.contactId === c.run.contactId && r.id !== c.run.id && which(r.workflowId), why)
      return n ? { detail: `Stopped ${name}` } : skip(`${firstName(c)} was not in ${one ? name : scope === 'campaigns' ? 'any email campaign' : 'any other automation'}`)
    } }
  },
  end: () => ({ detail: 'Ended here', end: 'Reached an end step' }),

  set_value: c => { const value = calculate(c); return { detail: `Result: ${value === '' ? '(blank)' : value}`, output: { value } } },
  update_custom_value: c => {
    const row = listValues().find(v => v.key === c.config.key)
    if (!row) throw new AppError('The custom value it changes was deleted')
    const value = text(c, c.config.value)
    return { would: `set "${row.name}" to "${value}"`, pretend: { [`custom_values.${row.key}`]: value }, act: () => { updateValue(row.id, { value }); return { detail: `Set "${row.name}" to "${value}"` } } }
  },
  webhook,
}
