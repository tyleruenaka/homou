import { addBusinessDays, set, startOfDay } from 'date-fns'
import { and, eq, gte, isNull, lte, or, sql } from 'drizzle-orm'
import { ALWAYS_ON, resultId, resultName, RESULTS, type CallResult, type Resulted, type Then } from '../../shared/calls.ts'
import type { Call, Task } from '../../shared/types.ts'
import { eachStep, resultsOf } from '../../shared/workflows.ts'
import { activities, calls, db, messages, seesAll, tasks, workflows } from '../db/index.ts'
import { changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { undoWindow } from '../lib/undo.ts'
import { adder } from './assign.ts'
import { findContact, setDnd } from './contacts.ts'
import { noteAnswer, takeBackAnswer } from './email-log.ts'
import { saveCall } from './messages.ts'
import { createTask, deleteTask, updateTask } from './tasks.ts'

// ---- The list ----

const LIST = 'call_results'
type Kept = Pick<CallResult, 'id' | 'name' | 'then' | 'off' | 'gone'>
/** Every result in your order, also the hidden ones and your own that were removed. */
export function listResults(): CallResult[] {
  const all = (getSetting<Kept[]>(LIST) ?? []).flatMap((k): CallResult[] => { const own = RESULTS.find(r => r.id === k.id); return own ? [{ ...own, ...(k.off && !ALWAYS_ON.includes(k.id) && { off: true }) }] : k.name ? [{ ...k, own: true }] : [] })
  return [...all, ...RESULTS.filter(r => !all.some(x => x.id === r.id))]
}
const save = (all: CallResult[]) => { setSetting(LIST, all.map(({ own: _, ...r }): Kept => r)); changed('calls'); return listResults() }
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const taken = (name: string, all: CallResult[], but?: string) => { if (all.some(r => !r.gone && r.id !== but && same(r.name, name))) throw new AppError(`There is a result called "${name.trim()}" already`) }
/** One that was removed before comes back with its old calls. */
export function addResult(name: string, then: Then): CallResult {
  const all = listResults(), before = all.find(r => r.gone && same(r.name, name))
  taken(name, all)
  const row: CallResult = { id: before?.id ?? `own_${crypto.randomUUID().slice(0, 8)}`, name: name.trim(), then, own: true }
  save([...all.filter(r => r !== before), row])
  return row
}
/** The automations that start with one of these, or go on by it. */
const usersOf = (ids: string[]) => db.select({ name: workflows.name, draft: workflows.draft }).from(workflows).all().filter(({ draft }) => {
  const used = draft.triggers.flatMap(t => (t.config.status === 'picked' ? t.config.results ?? [] : []) as string[])
  eachStep(draft.steps, s => { if (s.type === 'wait_call') used.push(...(s.branches ?? []).flatMap(resultsOf)) })
  return used.some(id => ids.includes(id))
}).map(w => w.name)
/** The whole list in its new order. One of your own that is left out is removed, and what it was called stays with the old calls. `usedBy`: who still waits for one that nobody can pick any more. */
export function saveResults(next: { id: string; name: string; then: Then; off?: boolean }[]): { results: CallResult[]; usedBy: string[] } {
  const all = listResults(), kept = next.map((n): CallResult => {
    const now = all.find(r => r.id === n.id)
    if (!now) throw notFound('Result')
    if (n.off && ALWAYS_ON.includes(n.id)) throw new AppError(`"${now.name}" is always there, because going through a list of calls needs it`)
    return now.own ? { ...now, name: n.name.trim(), then: n.then, off: n.off, gone: undefined } : { ...now, off: n.off }
  })
  for (const r of kept) if (r.own) taken(r.name, kept, r.id)
  const left = all.filter(r => !next.some(n => n.id === r.id)), lost = [...left.filter(r => r.own && !r.gone), ...kept.filter(r => r.off && !all.find(x => x.id === r.id)!.off)]
  return { results: save([...kept, ...left.map(r => (r.own ? { ...r, gone: true } : r))]), usedBy: lost.length ? usersOf(lost.map(r => r.id)) : [] }
}

// ---- What a result does ----

type Standing = Pick<Task, 'dueAt' | 'completedAt'>
/** What a result changed, so that another one, or none, can put it back first. `told`: automations have heard of it. */
type Effect = { result: string; at: number; /** The day and time that was chosen. */ when?: number; tasks: { id: string; from: Standing; to: Standing }[]; made?: string; dnd?: true; told?: true; /** The teammate who said it. */ by?: string }
const EFFECTS = 'call_effects', KEEP = 100
const effects = () => getSetting<Record<string, Effect>>(EFFECTS) ?? {}
function setEffect(callId: string, effect: Effect | null) {
  const { [callId]: _, ...rest } = effects()
  setSetting(EFFECTS, Object.fromEntries([...Object.entries(rest).sort(([, a], [, b]) => b.at - a.at).slice(0, KEEP - 1), ...(effect ? [[callId, effect] as const] : [])]))
}

const taskOf = (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).get()
/** A task without a time is due at 11:59 pm. */
export const hasTime = (at: number) => { const d = new Date(at); return !(d.getHours() === 23 && d.getMinutes() === 59) }
export const dayEnd = (at: number) => set(at, { hours: 23, minutes: 59, seconds: 0, milliseconds: 0 }).getTime()
/** The same time of day, if it had one. */
export function nextWorkday(from: number | null, now = Date.now()) {
  const day = addBusinessDays(startOfDay(now), 1), at = from && hasTime(from) ? new Date(from) : null
  return at ? set(day, { hours: at.getHours(), minutes: at.getMinutes() }).getTime() : dayEnd(day.getTime())
}
/** The open calls to somebody that this call was about, also one that was planned for the next working day. Not one that came later: how a call of last week went says nothing about it. Whoever wants no calls gets none of the later ones either, whoever would have made them. Otherwise a teammate's list stays as it is. */
const openCalls = ({ contactId, startedAt, memberId }: Call, taskId: string | undefined, all: boolean) => db.select().from(tasks).where(and(eq(tasks.contactId, contactId), eq(tasks.type, 'call'), isNull(tasks.completedAt), all ? undefined : or(taskId ? eq(tasks.id, taskId) : undefined, and(whoseCall(memberId), lte(tasks.createdAt, startedAt), or(isNull(tasks.dueAt), lte(tasks.dueAt, nextWorkday(null))))))).all()

/** Theirs and nobody's. Without a team it is all of them. */
const whoseCall = (memberId: string | null) => { const who = memberId ?? currentActor().by; return who ? or(eq(tasks.assignedId, who), isNull(tasks.assignedId)) : undefined }

function takeBack(call: Call, e: Effect | undefined) {
  if (!e) return
  for (const { id, from, to } of e.tasks) { const now = taskOf(id); if (!now || now.dueAt !== to.dueAt || now.completedAt !== to.completedAt) continue
    updateTask(id, from)
    // It was never done, so the timeline does not say so either.
    if (to.completedAt) db.delete(activities).where(and(eq(activities.contactId, call.contactId), eq(activities.type, 'task_completed'), eq(activities.title, `Task done: ${now.title}`), gte(activities.createdAt, to.completedAt))).run()
  }
  if (e.made && taskOf(e.made)) deleteTask(e.made)
  if (e.dnd && findContact(call.contactId)?.dnd.call) setDnd(call.contactId, { call: false }, 'Calls turned back on')
}
function act(call: Call, r: CallResult, taskId: string | undefined, at: number | undefined): Effect {
  const no = r.id === 'do_not_call', contact = findContact(call.contactId), again = r.then !== 'done', now = Date.now()
  const moved = openCalls(call, taskId, no).map(t => {
    const to: Standing = again ? { dueAt: at ?? nextWorkday(t.dueAt, now), completedAt: null } : { dueAt: t.dueAt, completedAt: now }
    updateTask(t.id, to)
    return { id: t.id, from: { dueAt: t.dueAt, completedAt: t.completedAt }, to }
  })
  // Called without a task, and there is a day to call again. That has to be written down somewhere.
  const made = r.then === 'ask' && at && !moved.length ? createTask({ title: `Call ${contact?.name ?? ''} back`.replace('  ', ' '), type: 'call', contactId: call.contactId, dueAt: at, assignedId: call.memberId ?? adder() }).id : undefined
  const dnd = no && !!contact && !contact.dnd.call && !contact.dnd.all
  if (dnd) setDnd(call.contactId, { call: true }, 'Asked not to be called')
  const { by } = currentActor()
  return { result: r.id, at: now, ...(by && { by }), ...(at && { when: at }), tasks: moved, ...(made && { made }), ...(dnd && { dnd }) }
}

/** For a call made on another phone, only the owner knows whether anybody picked up. */
export const picked = (result: string | null | undefined): Call['status'] => (resultId(result) === 'no_answer' ? 'no_answer' : 'completed')
/** Says how a call went, corrects that, or takes it back with null. `at`: when to call again. */
export function setResult(callId: string, saved: string | null, { taskId, at }: { taskId?: string; at?: number } = {}): Resulted {
  const call = db.select().from(calls).where(eq(calls.id, callId)).get(), before = effects()[callId], wanted = resultId(saved), result = wanted ? listResults().find(r => r.id === wanted) : null
  if (!call) throw notFound('Call')
  if (wanted && !result) throw new AppError('That result is not on your list any more. Choose another one')
  const row = db.transaction(() => {
    takeBack(call, before)
    const next = saveCall({ id: callId, contactId: call.contactId, direction: call.direction, outcome: wanted, ...(!call.providerSid && { status: picked(wanted) }) })
    // A machine that picked up counts as a call at the phone company. You know better.
    const was = resultId(call.outcome) === 'no_answer', is = wanted === 'no_answer'
    if (call.providerSid && call.direction === 'out' && call.status === 'completed' && was !== is) { if (is) takeBackAnswer(call); else noteAnswer(db.select().from(messages).where(eq(messages.id, call.messageId)).get()!, undefined, next) }
    db.update(activities).set({ meta: sql`json_set(${activities.meta}, '$.result', ${wanted})` }).where(and(eq(activities.contactId, call.contactId), eq(activities.type, 'call'), sql`json_extract(${activities.meta}, '$.callId') = ${callId}`)).run()
    setEffect(callId, result ? act(call, result, taskId, at) : null)
    return next
  })
  hold(callId)
  changed('calls', 'activities', 'messages')
  const now = effects()[callId]
  return { ...row, before: { outcome: resultId(call.outcome), at: before?.when }, tasks: (now ? [...now.tasks.map(t => t.id), ...(now.made ? [now.made] : [])] : before?.tasks.map(t => t.id) ?? [])
    // One of a teammate's that nobody may call any more is their business.
    .flatMap(id => taskOf(id) ?? []).filter(t => seesAll([t.id])).map(({ id, title, dueAt, completedAt }) => ({ id, title, dueAt, completedAt })) }
}

// ---- Automations hear of it once it has stood a few seconds ----

const held = new Map<string, NodeJS.Timeout>()
/** It can still be undone, so nothing may go on because of it yet. */
export const resultHeld = (callId: string) => held.has(callId)
function tell(callId: string) {
  clearTimeout(held.get(callId))
  held.delete(callId)
  const e = effects()[callId], call = db.select().from(calls).where(eq(calls.id, callId)).get()
  if (!e || e.told || !call) return
  setEffect(callId, { ...e, told: true })
  // Also after a restart it is known who said so.
  runAs({ ...currentActor(), by: e.by ?? null }, () => emit('call.result', { contactId: call.contactId, messageId: call.messageId, data: { callId, direction: call.direction, result: e.result } }))
}
function hold(callId: string) {
  const ctx = currentActor(), wait = ctx.actor === 'me' ? undoWindow.ms : 0
  clearTimeout(held.get(callId))
  held.delete(callId)
  if (!effects()[callId]) return
  if (wait) held.set(callId, setTimeout(() => runAs({ actor: 'me', depth: 0 }, () => tell(callId)), wait)); else runAs(ctx, () => tell(callId))
}
/** For when the CRM closes: nothing that was said may be forgotten. */
export const releaseResults = () => { for (const id of [...held.keys()]) tell(id) }
/** And for when it could not close properly. */
export const tellResults = () => { for (const [id, e] of Object.entries(effects())) if (!e.told && !held.has(id)) tell(id) }

export const sayResult = (saved: string | null | undefined) => resultName(listResults(), saved)
