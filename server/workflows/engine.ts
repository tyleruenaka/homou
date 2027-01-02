import { and, asc, eq, inArray, lte, sql, type SQL } from 'drizzle-orm'
import type { Workflow, WorkflowRun, WorkflowStep } from '../../shared/types.ts'
import { stepDef, triggerDef } from '../../shared/workflows.ts'
import { aiRuns, approvals, db, messages, withDeleted, workflowPeople, workflowRuns } from '../db/index.ts'
import { changed, currentActor, eventsSettled, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError } from '../lib/errors.ts'
import { mailReadSince } from '../providers/email-adapter.ts'
import { connectionStatus } from '../providers/index.ts'
import { findAppointment } from '../services/calendars.ts'
import { findContact } from '../services/contacts.ts'
import { getActiveLock } from '../services/locks.ts'
import { alone, nameOf } from '../services/members.ts'
import { findOpportunity, moveCanBeUndone } from '../services/opportunities.ts'
import { after, enter, isAhead, locate } from './graph.ts'
import { forgetTries } from './email.ts'
import { place } from './live.ts'
import { startPeople } from './people.ts'
import { alertOnce, contextOf, dropApproval, engine, failRun, findPerson, finish, getRun, getVersion, getWorkflow, GOING, isPaced, log, saveRun, setWorkflow, varsOf, wait, type Vars } from './runs.ts'
import { aiBack, aiOff, canGo, cannotRepeat, goalLost, HANDLERS, isSetUp, lineUp, MAYBE_SENT, searchBack, type Hold, type Outcome, type Visit } from './steps.ts'
import { holds, keepers, makerOf } from './team.ts'

export type EnrollIds = { contactId?: string | null; opportunityId?: string | null; appointmentId?: string | null; messageId?: string | null }
export type TriggerInfo = { type: string; label?: string; key?: string }
export type Enrolled = { run: WorkflowRun } | { why: string }

const DAY = 86_400_000
/** Automations that set off automations stop here. */
export const MAX_DEPTH = 5
/** Steps in a row without any waiting. Real workflows stay far below this, loops do not. */
const MAX_BURST = 200

// ---- Starting ----

/** Starts one run if the rules allow it, or says why not. */
export function enrollAs(wf: Workflow, ids: EnrollIds, trigger: TriggerInfo, vars: Vars = {}): Enrolled {
  const { contactId = null, opportunityId = null, appointmentId = null, messageId = null } = ids
  if (wf.status !== 'published' || !wf.versionId) return { why: 'It is not turned on' }
  if (wf.practice && trigger.type !== 'manual') return { why: 'It is only being tried out' }
  if (contactId && !findContact(contactId)) return { why: 'The contact was deleted' }
  const depth = currentActor().depth + 1
  if (depth > MAX_DEPTH) {
    alertOnce(`loop:${wf.id}`, DAY, `"${wf.name}" was held back`, { body: `Automations kept setting off other automations, ${MAX_DEPTH} in a row, so this one did not start. Check for automations that trigger each other.`, link: `/workflows/${wf.id}`, to: keepers(wf) })
    return { why: 'Too many automations set each other off' }
  }
  const mine = and(eq(workflowRuns.workflowId, wf.id), eq(workflowRuns.test, false), contactId ? eq(workflowRuns.contactId, contactId) : sql`${workflowRuns.contactId} is null`)
  // Also for a deal that was deleted since, or they would get everything a second time.
  if (trigger.key && withDeleted(() => db.select({ id: workflowRuns.id }).from(workflowRuns).where(and(mine, sql`json_extract(${workflowRuns.trigger}, '$.key') = ${trigger.key}`)).get())) return { why: 'It already ran for this' }
  // Each appointment is its own reason to start, so these always may.
  if (contactId && !trigger.type.startsWith('appointment_')) {
    const before = withDeleted(() => db.select({ status: workflowRuns.status, opportunityId: workflowRuns.opportunityId }).from(workflowRuns).where(mine).all())
    // Another deal is too, next to a run that is about a different one.
    const ownDeal = !!triggerDef(trigger.type)?.scopes.includes('opportunity')
    if (before.some(r => (r.status === 'active' || r.status === 'waiting') && !(ownDeal && r.opportunityId && r.opportunityId !== opportunityId))) return { why: 'They are already in it' }
    if (before.length && !wf.settings.allowReentry) return { why: 'They have been through it before' }
  }
  return { run: insertRun(wf.id, wf.versionId, { ...ids, contactId, opportunityId, appointmentId, messageId }, trigger, { depth, vars }) }
}
export function insertRun(workflowId: string, versionId: string, ids: EnrollIds, trigger: TriggerInfo, o: { depth: number; vars?: Vars; test?: boolean }) {
  const { graph } = getVersion(versionId)!
  // The run and the person it belongs to are one thing, so neither is ever there without the other.
  const run = db.transaction(() => {
    const run = db.insert(workflowRuns).values({
      workflowId, versionId, contactId: ids.contactId, opportunityId: findOpportunity(ids.opportunityId)?.id, appointmentId: findAppointment(ids.appointmentId)?.id,
      stepId: graph.steps[0]?.id ?? null, trigger, depth: o.depth, test: !!o.test, vars: { ...o.vars, messageId: ids.messageId, appointmentId: ids.appointmentId },
    }).returning().get()
    if (run.test || !run.contactId) return run
    db.insert(workflowPeople).values({ workflowId, contactId: run.contactId, runId: run.id, startedAt: run.createdAt, memberId: currentActor().by })
      .onConflictDoUpdate({ target: [workflowPeople.workflowId, workflowPeople.contactId], set: { runId: run.id, startedAt: sql`coalesce(${workflowPeople.startedAt}, ${run.createdAt})`, leftOut: null } }).run()
    if (getWorkflow(workflowId).finishedAt) setWorkflow(workflowId, { finishedAt: null })
    return run
  })
  void advance(run.id)
  return run
}

// ---- Stopping ----

export const goingRuns = (where = sql`1`) => db.select().from(workflowRuns).where(and(inArray(workflowRuns.status, [...GOING]), eq(workflowRuns.test, false), where)).orderBy(asc(workflowRuns.createdAt), sql`rowid`).all()
/** Also for people who were deleted, or they would go on with something that is over once they are brought back. */
export const stopRuns = (which: (run: WorkflowRun) => boolean, reason: string) => withDeleted(() => goingRuns().filter(which).filter(r => finish(r, 'removed', reason)).length)

type Ended = NonNullable<WorkflowRun['outcome']>
/** What still counts after it was over for someone. An answer can turn out to be a bounce or an unsubscribe, never the other way round. */
const WEIGHT: Record<Ended, number> = { stopped: 0, replied: 1, bounced: 2, unsubscribed: 3 }
/** It is over for this person, and why. Says whether that is news. Someone who got everything can still answer, and then that is how it ended. */
export function endRun(run: WorkflowRun, outcome: Ended, reason: string | null): boolean {
  const over = !finish(run, 'removed', reason), latest = getRun(run.id)
  if (!latest || (over && WEIGHT[outcome] <= WEIGHT[latest.outcome ?? 'stopped'])) return false
  db.update(workflowRuns).set({ outcome, reason, ...(latest.status === 'failed' && { status: 'removed' as const }) }).where(eq(workflowRuns.id, run.id)).run()
  changed('workflows', 'workflow-runs')
  return true
}

// ---- Running ----

/** The runs being worked on right now. */
const busy = new Map<string, Promise<void>>()
const jobs = new Set<Promise<unknown>>()
/** Goals reached while a run was in the middle of a step. It jumps as soon as that step is done. */
const reached = new Map<string, string>()
/** Runs that go on by newer steps as soon as the step they are in the middle of is done, and by which version. */
const moving = new Map<string, { versionId: string; finished: boolean }>()
/** Runs that something is working on right now. */
export const atWork = () => [...busy.keys()]
/** Puts a run on another version, now or when its step is done. Never under a step that is running, because the next one it knows may be gone. */
export const moveRun = (run: WorkflowRun, versionId: string, finished: boolean) => { if (busy.has(run.id)) moving.set(run.id, { versionId, finished }); else place(run, versionId, finished) }
/** The mailbox whose turn it is, for a run that was just called up. `done` tells the sender what came of it. */
export type Turn = { box: { id: string; email: string }; at: number; done: (result: TurnResult) => void }
/** `sent`: an email went out. `next`: not to this person, so look at the next one. `enough`: nothing more from this mailbox for now. */
export type TurnResult = 'sent' | 'next' | 'enough'
const turns = new Map<string, Turn>()
/** Calls up someone who stands in line. Taking the place in line is one step in the database, so whoever answered or was stopped meanwhile is not there any more. */
export async function giveTurn(runId: string, box: Turn['box']): Promise<TurnResult> {
  const at = busy.has(runId) ? null : getRun(runId)?.turnAt
  if (!at) return 'next'
  if (!db.update(workflowRuns).set({ status: 'active', turnAt: null }).where(and(eq(workflowRuns.id, runId), eq(workflowRuns.status, 'waiting'), lte(workflowRuns.turnAt, Date.now()))).run().changes) return 'next'
  return new Promise(resolve => {
    turns.set(runId, { box, at, done: resolve })
    // Whatever happens, the sender gets an answer. Usually long before this, because what comes after the email is none of its business.
    void advance(runId).finally(() => { turns.delete(runId); resolve('next') })
  })
}

/** Lets a few through at a time. */
function gate(size: number) {
  let used = 0
  const queue: (() => void)[] = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (used >= size) await new Promise<void>(resolve => queue.push(resolve)); else used++
    try { return await fn() } finally { const next = queue.shift(); if (next) next(); else used-- }
  }
}
// One place at Claude stays free for the owner.
let aiGate = gate(2), sendGate = gate(3), researchGate = gate(1)
const open = <T>(fn: () => Promise<T>) => fn()

/** One step at a time across all runs, with room for clicks and pages in between. Thousands of runs at once would freeze the app otherwise. */
const line: (() => void)[] = []
const myTurn = () => new Promise<void>(resolve => { if (line.push(resolve) === 1) setImmediate(serve) })
function serve() {
  line.shift()?.()
  if (line.length) setImmediate(serve)
}

/** Runs steps until the run waits or ends. Never rejects. */
export function advance(id: string): Promise<void> {
  const going = busy.get(id)
  if (going) return going
  const job = track((async () => {
    // Whoever started this gets to finish first.
    try { do await myTurn(); while (await visit(id)) }
    catch (err) {
      console.error('[workflow]', err)
      const run = getRun(id)
      if (run) finish(run, 'failed', 'Something unexpected went wrong. The details are in the server log.')
    } finally {
      const goal = reached.get(id), move = moving.get(id)
      busy.delete(id); reached.delete(id); moving.delete(id)
      // Reached while its last step was running, and that step ended in a wait.
      const run = goal || move ? getRun(id) : undefined
      if (goal && run?.status === 'waiting' && canReach(run, goal)) jumpTo(run, goal)
      if (move && (run?.status === 'waiting' || run?.status === 'completed')) moveRun(getRun(id)!, move.versionId, move.finished)
    }
  })())
  busy.set(id, job)
  return job
}
function track(job: Promise<void>) {
  jobs.add(job)
  void job.finally(() => jobs.delete(job))
  return job
}
/** Resolves once nothing is running any more, events included. */
export async function workflowsSettled() {
  do { await Promise.all(jobs); await eventsSettled() } while (jobs.size)
}

const canReach = (run: WorkflowRun, goal: string) => !!run.stepId && (goal === run.stepId || isAhead(getVersion(run.versionId)!.graph, run.stepId, goal))
/** It is paused, or this person is. Whatever just began still finishes. */
export const isHeld = (run: WorkflowRun) => !run.test && (getWorkflow(run.workflowId).status === 'paused' || findPerson(run.workflowId, run.contactId)?.pausedAt != null)
const park = (id: string) => { saveRun(id, { status: 'waiting', resumeAt: Date.now(), waitFor: { type: 'time' } }); return false }
async function visit(id: string): Promise<boolean> {
  let run = getRun(id)
  if (run?.status !== 'active') return false
  const move = moving.get(id)
  moving.delete(id)
  if (move) { place(run, move.versionId, move.finished); run = getRun(id); if (run?.status !== 'active') return false }
  // Another computer runs the workflows. It carries on with this one as soon as it hears of it.
  if (!duty.here() && !run.test) { db.update(workflowRuns).set({ status: 'waiting', resumeAt: Date.now(), waitFor: { type: 'time' } }).where(and(eq(workflowRuns.id, id), eq(workflowRuns.status, 'active'))).run(); return false }
  const { graph } = getVersion(run.versionId)!
  const goal = reached.get(id)
  reached.delete(id)
  if (goal && canReach(run, goal)) return standAtGoal(run, goal)
  // Step and what it wrote down stay, so it goes on exactly here.
  if (isHeld(run)) return park(id)
  const step = run.stepId ? locate(graph, run.stepId)?.step : null
  if (!step) { finish(run, 'completed', null); return false }
  const def = stepDef(step.type)
  if (step.type === 'ai_research' && !run.test) lineUp(run)
  return (step.type === 'ai_research' ? run.test ? open : researchGate : def?.ai ? aiGate : def?.outbound || step.type === 'webhook' ? sendGate : open)(async () => {
    await myTurn()
    if (moving.has(id) || reached.has(id) || (!run.test && !duty.here())) return true
    // It works for whoever made it, whoever set it off, and reaches everybody. Trying one out only shows what the person who does it may see.
    const { by, eyes } = currentActor(), whose = run.test ? { by, eyes, looks: true } : { by: alone() ? null : makerOf(getWorkflow(run.workflowId)), eyes: null, looks: false }
    return runAs({ actor: 'workflow', runId: id, depth: run.depth, ...whose }, () => runStep(id, step)).finally(() => { if (step.config.accounts?.length) changed('accounts') })
  })
}

function visitOf(run: WorkflowRun, step: WorkflowStep, turn?: Turn): Visit {
  const w = getWorkflow(run.workflowId), vars = varsOf(run)
  return { run, w, vars, step, graph: getVersion(run.versionId)!.graph, settings: w.settings, config: step.config, ctx: contextOf(run), state: vars.state ?? {}, now: Date.now(), test: run.test, practice: w.practice && !run.test, paced: !run.test && isPaced(w, run), turn }
}
async function runStep(id: string, step: WorkflowStep): Promise<boolean> {
  // Read again: it may have been stopped while it stood in line.
  const run = getRun(id)
  if (run?.status !== 'active') return false
  if (isHeld(run)) return park(id)
  const turn = turns.get(id)
  turns.delete(id)
  // It was called up for an email, and that step is not where it stands any more.
  if (step.type !== 'send_email') turn?.done('next')
  const visit = visitOf(run, step, turn), { vars, graph } = visit
  if (step.disabled) return moveOn(visit, { status: 'skipped', detail: 'Skipped: this step is turned off' })
  if (stepDef(step.type)?.needs?.includes('contact') && !run.contactId) return moveOn(visit, { status: 'skipped', detail: 'Skipped: there is no contact in this automation' })
  try {
    if ((vars.burst ?? 0) >= MAX_BURST) throw new AppError(`It ran ${MAX_BURST} steps in a row without waiting, so it was stopped. Check it for a loop.`)
    const handler = HANDLERS[step.type]
    if (!handler) throw new AppError(`This version of the CRM does not know the step "${step.type}"`)
    const plan = await handler(visit)
    if (!('would' in plan)) return settle(visit, plan)
    // In practice emails and texts are written down as if they had gone out. Everything else only says what it would do.
    if (run.test || (visit.practice && !('send' in plan && plan.plays))) return moveOn(visit, { detail: `Would ${plan.would}`, output: plan.output, vars: { pretend: { ...vars.pretend, ...('pretend' in plan ? plan.pretend : {}) } } })
    if ('send' in plan) {
      const started = { stepId: step.id, at: Date.now(), id: plan.id ?? crypto.randomUUID(), ...(plan.again && { again: true }) }
      if (!saveRun(id, { vars: { ...vars, started } })) return false
      return settle(visit, await plan.send(started.id))
    }
    // The change and the fact that it was made are saved together, so a crash can never leave one without the other.
    return db.transaction(() => {
      if (getRun(id)?.status !== 'active') return false
      // Caught in here on purpose: whatever the step did manage stays, and so do the events about it.
      try { return settle(visit, plan.act()) } catch (err) { return fail(visit, err) }
    })
  } catch (err) { return fail(visit, err) }
}

function fail({ run, step }: Visit, err: unknown) {
  const latest = getRun(run.id)
  // The contact or the workflow was deleted meanwhile, and the run went with it.
  if (!latest) return false
  if (!(err instanceof AppError)) console.error('[workflow]', err)
  failRun(latest, step, err instanceof AppError ? err.message : 'Something unexpected went wrong. The details are in the server log.')
  return false
}
function settle(visit: Visit, result: Outcome | Hold): boolean {
  if (!('what' in result)) return moveOn(visit, result)
  const { run, vars, step } = visit
  if (run.test) return moveOn(visit, { detail: `Would wait ${result.what}`, branch: result.testBranch })
  if (wait(run, { ...vars, state: result.state ?? {}, started: undefined, burst: 0 }, result.until, result.for, result.turnAt)) log(run, step, 'waiting', `Waiting ${result.what}`, result.state?.approvalId && { approvalId: result.state.approvalId })
  else dropApproval(result.state)
  return false
}
/** Logs what the step did and points the run at the next one, or ends it. */
function moveOn({ run, vars, step, graph }: Pick<Visit, 'run' | 'vars' | 'step' | 'graph'>, r: Outcome): boolean {
  // Which path someone took is for counting, not something later steps can use.
  log(run, step, r.status ?? 'done', r.detail, r.branch ? { ...r.output, path: r.branch } : r.output)
  if (r.over) { endRun(run, r.over.outcome, r.over.reason); return false }
  // It carries on with somebody else, who is in it from here on.
  const other = r.run?.contactId
  if (other && other !== run.contactId && !run.test) db.insert(workflowPeople).values({ workflowId: run.workflowId, contactId: other, runId: run.id, startedAt: Date.now() }).onConflictDoUpdate({ target: [workflowPeople.workflowId, workflowPeople.contactId], set: { runId: run.id, startedAt: sql`coalesce(${workflowPeople.startedAt}, ${Date.now()})`, leftOut: null } }).run()
  const next = r.goTo ?? (r.branch ? enter(graph, step, r.branch) : after(graph, step.id))
  const done = r.end !== undefined || !next
  const saved = saveRun(run.id, {
    ...r.run, stepId: done ? null : next, resumeAt: null, waitFor: null,
    vars: { ...vars, ...r.vars, steps: r.output ? { ...vars.steps, [step.id]: r.output } : vars.steps, state: undefined, started: undefined, burst: (vars.burst ?? 0) + 1 },
    ...(done && { status: 'completed' as const, reason: r.end ?? null, finishedAt: Date.now() }),
  })
  return saved && !done
}

// ---- Waking up ----

export function wake(id: string) {
  if (db.update(workflowRuns).set({ status: 'active' }).where(and(eq(workflowRuns.id, id), eq(workflowRuns.status, 'waiting'))).run().changes) return advance(id)
}
const lastHeard = (contactId: string | null) => db.select({ at: sql<number>`coalesce(max(${messages.createdAt}), 0)` }).from(messages).where(and(eq(messages.contactId, contactId ?? ''), eq(messages.direction, 'in'))).get()!.at
function standAtGoal(run: WorkflowRun, goalId: string) {
  dropApproval(varsOf(run).state)
  // Whatever they said up to now is what brought them here, so it does not count against them any more.
  return saveRun(run.id, { status: 'active', stepId: goalId, resumeAt: null, waitFor: null, vars: { ...varsOf(run), state: { jumped: true }, started: undefined, burst: 0, seen: Math.max(Date.now(), lastHeard(run.contactId)) } })
}
/** Moves a run ahead to a goal that was just reached. A run in the middle of a step finishes that step first. */
export function jumpTo(run: WorkflowRun, goalId: string) {
  if (busy.has(run.id)) reached.set(run.id, goalId)
  else if (standAtGoal(run, goalId)) void advance(run.id)
}
export function endAtGoal(run: WorkflowRun, goalId: string) {
  const { step } = locate(getVersion(run.versionId)!.graph, goalId)!
  if (!finish(run, 'completed', 'They got to the goal when several at once were changed without starting automations, so nothing after it ran')) return
  db.update(workflowRuns).set({ outcome: 'stopped' }).where(eq(workflowRuns.id, run.id)).run()
  log(run, step, 'done', 'Goal reached when several at once were changed without starting automations, so it ended here')
}

/** Whether a run that waits for something other than the clock can carry on. */
export function isReady(run: WorkflowRun): boolean {
  const state = varsOf(run).state ?? {}
  if (run.waitFor?.type === 'conditions') { const ctx = contextOf(run); return !moveCanBeUndone(ctx.opportunity.id) && holds(getWorkflow(run.workflowId), ctx, run.waitFor.filters) }
  if (state.approvalId) return db.select({ status: approvals.status }).from(approvals).where(eq(approvals.id, state.approvalId)).get()?.status !== 'pending'
  if (state.aiRunId) return !['running', 'needs_approval'].includes(db.select({ status: aiRuns.status }).from(aiRuns).where(eq(aiRuns.id, state.aiRunId)).get()?.status ?? '')
  if (state.locked) return !getActiveLock(run.contactId!)
  if (state.waits) return isSetUp(state.waits)
  if (state.computer) return canGo(state.computer)
  if (state.search) return searchBack(run)
  if (state.ai) return aiBack(run)
  if (state.aiOff) return !aiOff()
  return false
}

/** Different people side by side, one person's runs one after another in the order they were due. */
function inLanes(runs: WorkflowRun[]) {
  const lanes = Map.groupBy(runs, r => r.contactId ?? r.id)
  for (const lane of lanes.values()) void track((async () => { for (const run of lane) { const going = advance(run.id); if (!run.stepId?.startsWith('ai_research')) await going } })())
}

/** Goals that wait for a tag or stage that is gone, and since when. A deleted stage can still come back through Undo. */
const lost = new Map<string, number>()
const LOST_FOR = 5 * 60_000
function checkGoals(waiting: WorkflowRun[], now: number) {
  for (const [key, runs] of Map.groupBy(waiting.filter(r => varsOf(r).state?.goal), r => `${r.versionId}:${r.stepId}`)) {
    const { step } = locate(getVersion(runs[0].versionId)!.graph, runs[0].stepId!)!, why = goalLost(step)
    if (!why) lost.delete(key)
    else if (!lost.has(key)) lost.set(key, now)
    else if (now - lost.get(key)! >= LOST_FOR) for (const run of runs) failRun(run, step, why)
  }
}

export const notPaused = and(sql`not exists (select 1 from workflows w where w.id = ${workflowRuns.workflowId} and w.status = 'paused')`,
  sql`not exists (select 1 from workflow_people p where p.workflow_id = ${workflowRuns.workflowId} and p.contact_id = ${workflowRuns.contactId} and p.paused_at is not null)`)
let lastTick = 0, holdUntil = 0, awakeSince = 0, lastLook = 0
/** Right after waking up the first look for mail often finds no internet yet, and the next one is minutes away. Nobody waits longer than this for a mailbox that cannot be read. */
const READ_WITHIN = 10 * 60_000
/** Called every few seconds: resumes the runs whose time has come. */
export function tick(now = Date.now()) {
  // After starting up or sleeping, replies that arrived meanwhile should be in before anyone gets "just following up".
  if (Math.abs(now - lastTick) > 60_000) { const { phone, google } = connectionStatus(); holdUntil = phone.connected || google.connected ? now + 90_000 : 0; awakeSince = now; lastLook = 0 }
  lastTick = now
  if (now < holdUntil || (now < awakeSince + READ_WITHIN && !mailReadSince(awakeSince))) return
  startPeople(now)
  const due = db.select().from(workflowRuns).where(and(eq(workflowRuns.status, 'waiting'), lte(workflowRuns.resumeAt, now), notPaused)).orderBy(asc(workflowRuns.resumeAt), asc(workflowRuns.createdAt), sql`rowid`).all()
  for (const run of due) db.update(workflowRuns).set({ status: 'active' }).where(eq(workflowRuns.id, run.id)).run()
  inLanes(due)
  if (now - lastLook < 60_000) return
  lastLook = now
  // Events cover nearly all of these. This is for conditions about time, and for anything decided while the CRM was closed. Whoever stands in line or waits for a time cannot be ready before.
  const waiting = goingRuns(and(eq(workflowRuns.status, 'waiting'), sql`${workflowRuns.turnAt} is null and (${workflowRuns.resumeAt} is null or json_extract(${workflowRuns.waitFor}, '$.type') = 'conditions' or json_extract(${workflowRuns.vars}, '$.state.aiOff') or json_extract(${workflowRuns.vars}, '$.state.locked') or json_extract(${workflowRuns.vars}, '$.state.waits') is not null or (${workflowRuns.resumeAt} > ${now} and json_extract(${workflowRuns.vars}, '$.state.begins') is not null))`))
  void track((async () => {
    // With room for clicks and pages in between, because there can be thousands.
    for (let i = 0; i < waiting.length; i += 50) { if (i) await new Promise(resolve => setImmediate(resolve)); for (const run of waiting.slice(i, i + 50)) if (isReady(run)) void wake(run.id) }
  })())
  checkGoals(waiting, now)
}
/** Only for tests: as if the CRM had just started. What was going on is forgotten, and recoverRuns finds it in the database. */
export function restart() { for (const all of [busy, jobs, reached, moving, turns, lost]) all.clear(); aiGate = gate(2); sendGate = gate(3); researchGate = gate(1); line.length = 0; lastTick = holdUntil = awakeSince = lastLook = 0 }

/**
 * Picks up after a restart, and with `which` for somebody who was deleted in the middle of a step and is back. Anything that was on its way out when the CRM closed is never sent again:
 * either it is known to have gone, or the run stops and says it may have.
 */
export function recoverRuns(which?: SQL) {
  for (const run of db.select().from(workflowRuns).where(and(eq(workflowRuns.status, 'active'), which)).orderBy(asc(workflowRuns.createdAt), sql`rowid`).all()) {
    if (busy.has(run.id)) continue
    if (run.test) { finish(run, 'removed', 'The CRM closed during this test'); continue }
    const { graph } = getVersion(run.versionId)!, vars = varsOf(run), { started } = vars
    const step = started && started.stepId === run.stepId ? locate(graph, started.stepId)?.step : null
    if (started && step) {
      const sent = db.select().from(messages).where(eq(messages.id, started.id)).get()
      // An email is tried again, and someone from a list goes back in line for that. If it was written already, the next try looks in Sent first, where Google gets a moment to file it.
      if (started.again && !(sent && ['sent', 'delivered'].includes(sent.status))) {
        const w = getWorkflow(run.workflowId), at = sent && !w.practice ? Date.now() + 2 * 60_000 : started.at, rest = { ...vars, started: undefined }
        if (isPaced(w, run)) wait(run, rest, null, { type: 'turn' }, at); else wait(run, rest, at)
        continue
      }
      if (sent && sent.status !== 'sent' && sent.status !== 'delivered') { failRun(run, step, sent.status === 'failed' && sent.error && !/^The CRM closed/.test(sent.error) ? sent.error : MAYBE_SENT); continue }
      if (cannotRepeat(step)) { failRun(run, step, step.type === 'webhook' ? 'The CRM closed while this was going out, so it may have been delivered. Check before you try again.' : step.type === 'ai_call' ? 'The CRM closed while this call was starting, so they may have been called. Look in Bluebox before you try again.' : 'The CRM closed while the agent was working, so it may be half done. Check before you try again.'); continue }
      if (sent) moveOn({ run, vars, step, graph }, {
        detail: sent.channel === 'comment' ? `Commented: ${sent.body}` : sent.channel === 'sms' ? `Sent text: ${sent.body}` : `Sent email: ${sent.subject}`,
        output: sent.channel === 'sms' ? { body: sent.body } : sent.channel === 'email' ? { subject: sent.subject } : undefined, vars: sent.channel === 'comment' ? {} : { sentAt: sent.createdAt },
      })
    }
    // The rest line up with everything else that is due, so people get things in the right order.
    db.update(workflowRuns).set({ status: 'waiting', resumeAt: run.createdAt, waitFor: { type: 'time' } }).where(and(eq(workflowRuns.id, run.id), eq(workflowRuns.status, 'active'))).run()
  }
}

engine.recover = recoverRuns

/** Starts a failed run again at the step that failed. */
export function retry(id: string) {
  const run = getRun(id)
  if (run?.status !== 'failed' || run.test) throw new AppError('Only a run that failed can be tried again')
  forgetTries(id)
  db.update(workflowRuns).set({ status: 'active', reason: null, finishedAt: null, vars: { ...varsOf(run), state: undefined, started: undefined, burst: 0, jumps: 0 } }).where(eq(workflowRuns.id, id)).run()
  return advance(id)
}
/** Goes on behind the step that failed. */
export function skipFailed(id: string) {
  const run = getRun(id), graph = run && getVersion(run.versionId)!.graph, step = run?.stepId ? locate(graph!, run.stepId)?.step : undefined
  if (run?.status !== 'failed' || !step) throw new AppError('Only a step that failed can be skipped')
  const next = after(graph!, step.id)
  log(run, step, 'skipped', alone() ? 'Skipped by you' : `Skipped by ${nameOf(currentActor().by)}`)
  db.update(workflowRuns).set({ stepId: next, reason: null, ...(next ? { status: 'active' as const, finishedAt: null } : { status: 'completed' as const }), vars: { ...varsOf(run), state: undefined, started: undefined, burst: 0, jumps: 0 } }).where(eq(workflowRuns.id, id)).run()
  if (next) void advance(id)
}
/** Carries on with someone it was over for, right where they stood. Only what they say from now on counts. Says whether that worked. */
export function revive(run: WorkflowRun): boolean {
  const step = run.stepId ? locate(getVersion(run.versionId)!.graph, run.stepId)?.step : undefined
  if (run.status !== 'removed' || !step) return false
  const vars = varsOf(run), now = Date.now(), asked = vars.state?.approvalId || vars.state?.aiRunId, inLine = step.type === 'send_email' && isPaced(getWorkflow(run.workflowId), run)
  db.update(workflowRuns).set({ status: 'waiting', reason: null, outcome: null, finishedAt: null, vars: { ...vars, state: asked ? undefined : vars.state, started: undefined, seen: Math.max(now, lastHeard(run.contactId)) }, ...(inLine ? { waitFor: { type: 'turn' as const }, turnAt: now, resumeAt: null } : { waitFor: { type: 'time' as const }, turnAt: null, resumeAt: now }) }).where(eq(workflowRuns.id, run.id)).run()
  return true
}
