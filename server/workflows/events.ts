import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { POSITIVE } from '../../shared/campaigns.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { Workflow, WorkflowRun, WorkflowTrigger } from '../../shared/types.ts'
import { ANY_VALUE, onlyEmailsAhead, triggerDef } from '../../shared/workflows.ts'
import { approvals, appointments, calls, contacts, db, emailEvents, emailSends, messages, tasks, withDeleted, workflowRuns, workflows } from '../db/index.ts'
import { NO_START, runAs, type CrmEvent, type EventType } from '../lib/bus.ts'
import { findContact } from '../services/contacts.ts'
import { buildContext } from '../services/context.ts'
import { findOpportunity } from '../services/opportunities.ts'
import { meantFor } from '../services/strangers.ts'
import { isDeleted } from '../services/trash.ts'
import { newPerson } from './boxes.ts'
import { endAtGoal, endRun, enrollAs, goingRuns, isReady, jumpTo, wake } from './engine.ts'
import { ahead, locate } from './graph.ts'
import { endPerson, stillIn } from './people.ts'
import { BECAME_CUSTOMER, changedBy, endAtWait, waitsFor } from './quiet.ts'
import { dealOf, findWorkflow, finish, getRun, getVersion, getWorkflow, GOING, varsOf } from './runs.ts'
import { handWritten, holds } from './team.ts'

const TRIGGER_FOR: Partial<Record<EventType, string | string[]>> = {
  'contact.created': 'contact_created', 'contact.updated': ['contact_changed', 'assigned_changed'], 'message.sent': 'teammate_answered', 'contact.tag_added': 'tag_added', 'contact.tag_removed': 'tag_removed', 'contact.dnd_changed': 'dnd_changed',
  'note.created': 'note_added', 'task.completed': 'task_completed', 'file.added': 'file_added', 'message.received': 'customer_replied', 'message.failed': 'message_failed', 'call.completed': 'call_ended', 'call.result': 'call_ended',
  'opportunity.created': 'opportunity_created', 'opportunity.stage_changed': 'stage_changed', 'opportunity.status_changed': 'status_changed',
  'appointment.booked': 'appointment_booked', 'appointment.status_changed': 'appointment_status', 'appointment.updated': 'appointment_moved',
  'email.opened': 'automation_event', 'email.clicked': 'automation_event', 'email.replied': 'automation_event', 'email.bounced': 'automation_event', 'email.unsubscribed': 'automation_event',
  'form.submitted': 'form_submitted', 'campaign.started': 'automation_event', 'campaign.labelled': 'automation_event', 'campaign.finished': 'automation_event',
}
/** What "What happens" in the trigger about other automations stands for. */
const HAPPENED: Record<string, (e: CrmEvent) => boolean> = {
  started: e => e.type === 'campaign.started', opened: e => e.type === 'email.opened', clicked: e => e.type === 'email.clicked', bounced: e => e.type === 'email.bounced', unsubscribed: e => e.type === 'email.unsubscribed', finished: e => e.type === 'campaign.finished',
  replied: e => e.type === 'email.replied' && !e.data.automatic, // Rules label an answer first and Claude may say it better a moment later. That is still one piece of good news.
  interested: e => e.type === 'campaign.labelled' && POSITIVE.includes(e.data.interest) && !POSITIVE.includes(e.data.before), not_interested: e => e.type === 'campaign.labelled' && e.data.interest === 'not_interested',
}
/** Syncing copies in things that already happened. Only these are news, whoever reports them. */
const ALWAYS_NEWS: EventType[] = ['message.received', 'message.failed', 'call.completed', 'call.result', 'email.opened', 'email.clicked', 'email.replied', 'email.bounced', 'email.unsubscribed']
/** Imports and old messages run at this depth, so that nothing starts because of them. */
const QUIET = 99
const DAY = 86_400_000

export const publishedWorkflows = () => db.select().from(workflows).where(eq(workflows.status, 'published')).all().map(wf => ({ wf, version: getVersion(wf.versionId!)! }))
/** By version, what its triggers listen to. That stays the same for as long as a version is there, so it is read once and not for every single event. */
const listensTo = new Map<string, Set<string>>()
const live = db.select({ id: workflows.id, versionId: workflows.versionId }).from(workflows).where(eq(workflows.status, 'published')).prepare()
/** The published automations with a trigger that this event may set off. */
const listening = (type: EventType) => { const types = [TRIGGER_FOR[type] ?? []].flat(); return live.all().filter(w => { let on = listensTo.get(w.versionId!); if (!on) listensTo.set(w.versionId!, on = new Set(getVersion(w.versionId!)!.graph.triggers.map(t => t.type))); return types.some(t => on.has(t)) }).map(w => getWorkflow(w.id)) }
const any = (value: unknown) => value == null || value === '' || value === ANY_VALUE
const picked = (wanted: unknown, actual: unknown) => any(wanted) || wanted === actual
const pickedFrom = (wanted: string[] | undefined, actual: string[]) => !wanted?.length || actual.some(a => wanted.includes(a))

/** Whom the meeting is with, and who did it. The guest is nobody of the team. */
function teammates(config: Record<string, any>, e: CrmEvent) {
  if (!config.whose?.length && !config.by?.length) return true
  const a = db.select({ id: appointments.assignedId, more: appointments.withIds }).from(appointments).where(eq(appointments.id, e.appointmentId ?? '')).get(), record = e.data.record
  return pickedFrom(config.whose, [a?.id ?? record?.assigned_id ?? FIRST_ID, ...a?.more ?? []]) && pickedFrom(config.by, e.actor === 'contact' ? [] : [e.by ?? FIRST_ID])
}

/** Whole words, so "price" does not match "priceless". */
function mentions(phrases: string, said: string) {
  const wanted = phrases.split(',').map(p => p.trim()).filter(Boolean)
  return !wanted.length || wanted.some(p => new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(p).replace(/(\\x20|\s)+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').test(said))
}

const wroteAt = (messageId: string | null | undefined) => db.select({ at: messages.createdAt }).from(messages).where(eq(messages.id, messageId ?? '')).get()?.at ?? 0
function fits(t: WorkflowTrigger, e: CrmEvent, since: number): boolean {
  const { config } = t, { data } = e
  if (!meantFor(e, t.filters)) return false
  switch (t.type) {
    case 'contact_changed': return pickedFrom(config.fields, data.fields)
    case 'assigned_changed': {
      if (!data.fields?.includes('contact.assigned_id')) return false
      const to: string | null = data.to !== undefined ? data.to : db.select({ id: contacts.assignedId }).from(contacts).where(eq(contacts.id, e.contactId ?? '')).get()?.id ?? null
      return any(config.to) || (config.to === 'nobody' ? !to : !!to && pickedFrom(config.people, [to]))
    }
    case 'teammate_answered': { const m = handWritten(e.messageId); return !!m && pickedFrom(config.people, [m.memberId ?? FIRST_ID]) && picked(config.channel, m.channel) && mentions(config.contains ?? '', `${m.subject ?? ''}\n${m.body}`) }
    case 'task_completed': return pickedFrom(config.by, [e.by ?? FIRST_ID]) && pickedFrom(config.whose, [db.select({ id: tasks.assignedId }).from(tasks).where(eq(tasks.id, data.taskId ?? '')).get()?.id ?? FIRST_ID])
    case 'tag_added': case 'tag_removed': return pickedFrom(config.tagIds, [data.tagId])
    // Messages can come in late too. One from days ago is history, and answering it now would look odd.
    case 'customer_replied': return wroteAt(e.messageId) > Date.now() - DAY && picked(config.channel, data.channel) && mentions(config.contains ?? '', `${data.subject ?? ''}\n${data.body ?? ''}`)
    case 'message_failed': return picked(config.channel, data.channel)
    // What only happened in practice sets off nothing.
    case 'automation_event': {
      const from = findWorkflow(data.workflowId)
      // Opening an email from somebody one does not know is no reason to hear more from them. That has to be wanted.
      if (from?.settings.sending && any(config.workflowId) && !config.lists && ['opened', 'clicked'].includes(config.what)) return false
      return !!data.workflowId && !from?.practice && picked(config.workflowId, data.workflowId) && !!HAPPENED[config.what]?.(e) && (e.type !== 'email.replied' || wroteAt(e.messageId) > Date.now() - DAY)
      && (config.what !== 'clicked' || !config.contains?.trim() || String(data.url ?? '').toLowerCase().includes(config.contains.trim().toLowerCase()))
    }
    case 'call_ended': {
      // The call itself is one thing, what you say about it another. A trigger waits for one of the two.
      if (e.type === 'call.result') return config.status === 'picked' && picked(config.direction, data.direction) && pickedFrom(config.results, [data.result])
      if (config.status === 'picked') return false
      // Calls made while the CRM was closed come in later. Days-old ones are history.
      const startedAt = db.select({ at: calls.startedAt }).from(calls).where(eq(calls.id, data.callId)).get()?.at ?? 0
      if (startedAt < since || startedAt < Date.now() - DAY) return false
      const result = config.status === 'missed' ? ['missed', 'voicemail'] : config.status === 'no_answer' ? ['no_answer', 'busy'] : [config.status]
      return picked(config.direction, data.direction) && (any(config.status) || result.includes(data.status))
    }
    case 'opportunity_created': return picked(config.pipelineId, data.pipelineId) && picked(config.stageId, data.stageId)
    case 'stage_changed': return picked(config.pipelineId, data.pipelineId) && picked(config.stageId, data.to) && picked(config.fromStageId, data.from)
    case 'status_changed': return picked(config.status, data.to) && (any(config.pipelineId) || findOpportunity(e.opportunityId)?.pipelineId === config.pipelineId)
    case 'form_submitted': return picked(config.formId, data.formId) && picked(config.endId, data.end) && [config.scoreFrom, config.scoreTo].every((n, i) => n == null || n === '' || (data.score !== null && (i ? data.score <= n : data.score >= n)))
    case 'appointment_booked': return picked(config.calendarId, data.calendarId) && teammates(config, e)
    case 'appointment_status': return picked(config.status, data.to) && picked(config.calendarId, data.calendarId) && teammates(config, e)
    case 'appointment_moved': return data.moved && picked(config.calendarId, data.calendarId) && teammates(config, e)
    default: return true
  }
}

export const heardBy = (e: Pick<CrmEvent, 'type' | 'data' | 'opportunityId'>) => listening(e.type).filter(w => !w.practice && getVersion(w.versionId!)!.graph.triggers.some(t => [TRIGGER_FOR[e.type]!].flat().includes(t.type) && fits({ ...t, filters: undefined }, { actor: 'me', by: null, depth: 0, ...e }, 0)))

/** Everything the engine does when something happens in the CRM. First the runs that are already going, then new ones. */
export function onCrmEvent(e: CrmEvent) {
  if (e.type === 'approval.decided') return approvalDecided(e.data.approvalId)
  const news = e.depth < QUIET && (e.actor !== 'sync' || ALWAYS_NEWS.includes(e.type))
  const restarted = e.contactId ? toldRuns(e, news) : new Set<string>()
  if (e.contactId) { toldWaiting(e); toldAway(e) }
  if (e.type === 'contact.updated' && e.data.fields?.includes('contact.assigned_id')) newPerson(e.contactId!)
  if (news && e.depth < NO_START && TRIGGER_FOR[e.type]) startRuns(e, restarted)
}

function approvalDecided(id: string) {
  const aiRunId = db.select({ runId: approvals.runId }).from(approvals).where(eq(approvals.id, id)).get()?.runId
  for (const run of goingRuns(eq(workflowRuns.status, 'waiting'))) { const { state } = varsOf(run); if (state?.approvalId === id || (aiRunId && state?.aiRunId === aiRunId && isReady(run))) void wake(run.id) }
}

// ---- When it is over for someone ----

/** An answer: what someone wrote, on any channel. One that was filed as older mail or a newsletter only counts when it names one of our emails. */
const isAnswer = (e: CrmEvent) => e.type === 'message.received' || (e.type === 'email.replied' && !!e.data.quiet && !e.data.automatic)
/** The automation whose email this answers, or null when it was written by hand or answers nothing. */
const answeredIn = (e: CrmEvent): Workflow | null => {
  const id = e.type === 'email.replied' ? e.data.workflowId : db.select({ id: emailSends.workflowId }).from(emailEvents).innerJoin(emailSends, eq(emailSends.messageId, emailEvents.messageId)).where(eq(emailEvents.ref, `message:${e.messageId}`)).get()?.id
  return (id && findWorkflow(id)) || null
}
/** Whether this answer ends it for someone in this automation, and how. */
function endsWith(e: CrmEvent, w: Workflow, wroteToThem: boolean): { outcome: 'replied' | 'stopped'; reason: string } | null {
  if (!w.settings.stopOnResponse) return null
  const list = !!w.settings.sending, by = list ? answeredIn(e) : null
  // Somebody who answers one list has nothing to hear from another any more, also when that one did not get to them yet.
  if (by && by.id !== w.id && by.practice === w.practice && by.settings.sending) return { outcome: 'stopped', reason: `Replied to "${by.name}"` }
  return wroteToThem ? { outcome: 'replied', reason: !list || by ? 'They replied' : e.data.channel === 'sms' ? 'They texted you' : 'They wrote to you' } : null
}
/** They got in touch, or were ruled out, in some other way than writing back. Only for lists: a reminder has nothing to do with it. */
function ruledOut(e: CrmEvent, w: Workflow, wroteToThem: boolean, onlyEmails: boolean): { outcome: 'replied' | 'stopped'; reason: string } | null {
  const s = w.settings.sending, stop = (reason: string) => ({ outcome: 'stopped' as const, reason })
  if (!s) return null
  switch (e.type) {
    case 'call.completed': return e.data.direction === 'in' && w.settings.stopOnResponse && wroteToThem ? { outcome: 'replied', reason: 'They called you' } : null
    case 'appointment.booked': return (db.select({ at: appointments.startAt }).from(appointments).where(eq(appointments.id, e.appointmentId ?? '')).get()?.at ?? 0) > Date.now() ? stop('Booked a meeting') : null
    case 'contact.dnd_changed': return e.data.dnd?.all || (e.data.dnd?.email && onlyEmails) ? stop('Asked not to get emails') : null
    case 'contact.updated': return !s.includeCustomers && e.data.fields?.includes('contact.type') && findContact(e.contactId)?.type === 'customer' ? stop(BECAME_CUSTOMER) : null
    case 'campaign.labelled': return e.data.workflowId === w.id && e.data.interest === 'not_interested' ? stop('Not interested') : null
    default: return null
  }
}
/** The same for people who are on a list and did not start yet. */
function toldWaiting(e: CrmEvent) {
  if (!isAnswer(e) && !['appointment.booked', 'contact.dnd_changed', 'contact.updated'].includes(e.type)) return
  for (const { p, w } of stillIn(e.contactId!)) {
    if (p.runId) continue
    const over = isAnswer(e) ? endsWith(e, w, false) : ruledOut(e, w, false, true)
    if (over) endPerson(p, over.outcome, over.reason)
  }
}

/** A deal that was deleted can come back, and its automation goes on with it. It must not follow up on somebody who has answered since. A step that waits for an answer finds it by itself. */
function toldAway(e: CrmEvent) {
  if (isAnswer(e)) withDeleted(() => {
    for (const run of goingRuns(eq(workflowRuns.contactId, e.contactId!))) {
      if (!run.opportunityId || !isDeleted(run.opportunityId) || run.waitFor?.type === 'reply' || (e.data.quiet && wroteAt(e.messageId) < run.createdAt)) continue
      const ends = endsWith(e, getWorkflow(run.workflowId), !!varsOf(run).sentAt)
      if (ends) endRun(run, ends.outcome, ends.reason)
    }
  })
}

const runsOf = db.select().from(workflowRuns).where(and(eq(workflowRuns.contactId, sql.placeholder('contactId')), inArray(workflowRuns.status, [...GOING]), eq(workflowRuns.test, false))).orderBy(asc(workflowRuns.createdAt), sql`rowid`).prepare()
/** Passes the event to this person's runs. Returns the workflows that start over because of it. */
function toldRuns(e: CrmEvent, news: boolean) {
  const over = new Map<string, WorkflowRun>()
  const gone = e.type === 'appointment.status_changed' && ['cancelled', 'invalid'].includes(e.data.to), moved = e.type === 'appointment.updated' && e.data.moved
  for (const run of runsOf.all({ contactId: e.contactId! })) {
    const { state, sentAt, seen, appointmentId } = varsOf(run), { graph } = getVersion(run.versionId)!, w = getWorkflow(run.workflowId)
    if (!run.stepId) continue
    const goal = news && e.runId !== run.id ? goalAhead(run, e) : null
    if (goal) { if (e.depth < NO_START) jumpTo(run, goal); else endAtGoal(run, goal); continue }

    const about = !!e.appointmentId && (run.appointmentId ?? appointmentId) === e.appointmentId
    if (about && (moved || gone)) {
      if (run.waitFor?.type === 'conditions' && isReady(run)) { void wake(run.id); continue }
      const from = String(run.trigger.type), atAppointment = !!state?.follows && locate(graph, run.stepId)?.step.config.mode === 'appointment'
      const reminding = from === 'appointment_booked' || from === 'appointment_moved' || (from === 'appointment_status' && atAppointment)
      if (reminding && gone) { finish(run, 'removed', 'The appointment was cancelled'); continue }
      // When Google moved it, or the workflow is off, the wait below follows the new time instead.
      if (reminding && news && db.select().from(workflows).where(eq(workflows.id, run.workflowId)).get()?.status === 'published') { finish(run, 'removed', 'The appointment was moved, so this started over'); over.set(run.workflowId, run); continue }
    }
    // Older mail that is only filed now can be from before this run.
    const replied = isAnswer(e) && !(e.data.quiet && wroteAt(e.messageId) < run.createdAt)
    const answered = replied && run.waitFor?.type === 'reply' && ['any', undefined, e.data.channel ?? 'email'].includes(run.waitFor.channel)
    // The call itself says little. How it went does, or that the task was ticked off without any.
    if (run.status === 'waiting' && run.waitFor?.type === 'call' && (e.type === 'call.result' || e.type === 'task.completed')) { void wake(run.id); continue }
    if (run.status === 'waiting' && (answered || (run.waitFor?.type === 'conditions' && ready(run, e)))) { if (e.depth === NO_START && waitsFor(run, changedBy(e))) endAtWait(run); else void wake(run.id); continue }
    // A teammate got back to them.
    if (run.status === 'waiting' && state?.teammate && teammateDid(e)) { void wake(run.id); continue }
    // What a step of its own did is never a reason to stop, nor is an answer that a step was waiting for.
    const used = e.type === 'campaign.labelled' && !!e.messageId && wroteAt(e.messageId) <= (seen ?? 0), onlyEmails = onlyEmailsAhead(graph, run.stepId) && !['send_sms', 'ai_call', 'create_task', 'ai_agent'].includes(locate(graph, run.stepId)?.step.type ?? '')
    const ends = replied ? endsWith(e, w, !!sentAt) : e.runId !== run.id && !used ? ruledOut(e, w, !!sentAt, onlyEmails) : null
    if (ends) endRun(run, ends.outcome, ends.reason)
    else if (state?.follows) void wake(run.id)
  }
  const again = new Set<string>()
  for (const [id, run] of over) {
    const wf = db.select().from(workflows).where(eq(workflows.id, id)).get()!
    // A workflow that also starts on "Appointment moved" is started by that trigger.
    if (triggered(wf, e)) continue
    enrollAs(wf, { ...e, opportunityId: e.opportunityId ?? run.opportunityId }, { type: String(run.trigger.type), label: 'Appointment moved' })
    again.add(id)
  }
  return again
}
const teammateDid = (e: Pick<CrmEvent, 'type' | 'data' | 'messageId'>) => (e.type === 'message.sent' ? !!handWritten(e.messageId) : e.type === 'call.completed' && e.data.direction === 'out')
/** Conditions about the message look at the one that just came in. */
const ready = (run: WorkflowRun, e: CrmEvent) => isReady(run) || (e.type === 'message.received' && run.waitFor?.type === 'conditions' && holds(getWorkflow(run.workflowId), buildContext({ ...run, messageId: e.messageId }), run.waitFor.filters))

export type Told = Pick<CrmEvent, 'type' | 'data' | 'contactId' | 'opportunityId' | 'messageId'>
const aboutOther = (run: WorkflowRun, e: Told) => { const deal = dealOf(run); return !!deal && e.type.startsWith('opportunity.') && e.opportunityId !== deal }
/** Goals inside a split further on do not count: which way this person goes there is not decided yet. */
function goalAhead(run: WorkflowRun, e: Told): string | null {
  return aboutOther(run, e) ? null : ahead(getVersion(run.versionId)!.graph, run.stepId!).find(s => {
    if (s.type !== 'goal' || s.disabled) return false
    const { event, tagIds, stageId } = s.config
    return event === 'answered' ? teammateDid(e) : event === 'replied' ? e.type === 'message.received' : event === 'booked' ? e.type === 'appointment.booked' : event === 'tag' ? e.type === 'contact.tag_added' && tagIds?.includes(e.data.tagId)
      : event === 'won' ? e.type === 'opportunity.status_changed' && e.data.to === 'won' : event === 'stage' && ((e.type === 'opportunity.stage_changed' && e.data.to === stageId) || (e.type === 'opportunity.created' && e.data.stageId === stageId))
  })?.id ?? null
}

export function goalsBy(moves: Told[]) {
  const by = Map.groupBy(moves.filter(e => e.contactId), e => e.contactId!), found = new Map<string, Set<string>>(), known = new Map<string, boolean>()
  for (const run of by.size ? goingRuns(sql`${workflowRuns.contactId} in (select value from json_each(${JSON.stringify([...by.keys()])}))`) : []) {
    const gets = (e: Told) => { const key = `${run.versionId} ${run.stepId} ${e.type} ${e.data.to}`; if (!known.has(key)) known.set(key, !!goalAhead(run, e)); return known.get(key) }
    if (run.stepId && by.get(run.contactId!)!.some(e => !aboutOther(run, e) && gets(e))) found.set(run.workflowId, (found.get(run.workflowId) ?? new Set()).add(run.contactId!))
  }
  return [...found].map(([id, people]) => ({ id, name: getWorkflow(id).name, people: people.size }))
}

/** The trigger of this workflow that the event sets off, if any. */
function triggered(wf: Workflow, e: CrmEvent): WorkflowTrigger | undefined {
  const types = [TRIGGER_FOR[e.type] ?? []].flat()
  // Most triggers need someone to start for. An opportunity may stand on its own.
  if (!types.length || (!e.contactId && !e.opportunityId)) return
  const version = getVersion(wf.versionId!)!
  return version.graph.triggers.find(t => types.includes(t.type) && fits(t, e, version.createdAt) && holds(wf, { ...buildContext(e), ...e.data.snapshot }, t.filters))
}
/** An answer nobody has said yes to yet makes way for one that also covers what they wrote since. */
function dropDraft(wf: Workflow, e: CrmEvent) {
  if (!wf.settings.allowReentry) return
  const going = goingRuns(and(eq(workflowRuns.workflowId, wf.id), eq(workflowRuns.contactId, e.contactId!)))
  const unanswered = (run: WorkflowRun) => { const { state, sentAt } = varsOf(run); return run.status === 'waiting' && run.trigger.type === 'customer_replied' && !!state?.approvalId && !isReady(run) && !sentAt }
  // Any other run of theirs keeps a new one from starting, and then the old answer is better than none.
  if (going.every(unanswered)) for (const run of going) finish(run, 'removed', 'They wrote again')
}
function startRuns(e: CrmEvent, skip: Set<string>) {
  const cause = e.runId ? getRun(e.runId) : undefined
  // A text that bounces minutes later still belongs to the run that sent it.
  const sender = e.type === 'message.failed' && e.messageId ? getRun(db.select({ runId: messages.runId }).from(messages).where(eq(messages.id, e.messageId)).get()?.runId ?? '') : undefined
  const { record, calendarName } = e.data
  const snapshot = e.data.deleted && record ? { appointment: record, calendar: { name: calendarName } } : e.data.snapshot
  if (snapshot) e = { ...e, data: { ...e.data, snapshot } }
  for (const wf of listening(e.type)) {
    // What a run does itself never starts the same workflow for the same person again.
    if (skip.has(wf.id) || [cause, sender].some(r => r?.workflowId === wf.id && r.contactId === e.contactId)) continue
    const t = triggered(wf, e)
    // What happens to its own emails is never a reason to start it.
    if (t?.type === 'automation_event' && e.data.workflowId === wf.id) continue
    if (t?.type === 'customer_replied') dropDraft(wf, e)
    if (t) runAs({ actor: e.actor, runId: e.runId, depth: Math.max(e.depth, sender?.depth ?? 0) }, () => enrollAs(wf, e, { type: t.type, label: triggerDef(t.type)?.label, ...(e.type === 'call.result' && { key: `call:${e.data.callId}` }) }, snapshot ? { snapshot } : {}))
  }
}
