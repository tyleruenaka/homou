import { isDeepStrictEqual } from 'node:util'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import type { ChangeCheck } from '../../shared/campaigns.ts'
import type { Workflow, WorkflowGraph, WorkflowRun, WorkflowStep } from '../../shared/types.ts'
import { db, withDeleted, workflowLogs, workflowRuns } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { atWork, goingRuns, moveRun } from './engine.ts'
import { after, isAhead, locate } from './graph.ts'
import { dropApproval, getRun, getVersion, getWorkflow, isPaced, saveRun, stepTitle, varsOf } from './runs.ts'
import { waitEnd } from './steps.ts'

/** "Make changes live" for the people who are in the middle of an automation: they go on by the new steps from where they stand. So does somebody who was deleted, for when they are brought back. */

/** The step itself when it is still there, or else the next one after it that is. Null: nothing is left for them. */
function standsAt(old: WorkflowGraph, now: WorkflowGraph, stepId: string | null): string | null {
  for (let id = stepId; id; id = after(old, id)) if (locate(now, id)) return id
  return null
}
const sameStep = (a: WorkflowStep, b: WorkflowStep) => isDeepStrictEqual([a.config, !!a.disabled], [b.config, !!b.disabled])
const plays = (w: Workflow, run: WorkflowRun) => ({ settings: w.settings, paced: isPaced(w, run), practice: w.practice })
/** When a wait someone stands at is over now that its days or the sending hours are different. It always counts from when it began. */
function waitAgain(w: Workflow, run: WorkflowRun, step: WorkflowStep) {
  const { state } = varsOf(run), { config } = step
  if (step.type === 'wait' && config.mode === 'duration' && state?.from != null) return waitEnd(plays(w, run), state.from, config.duration)
  if ((step.type === 'wait_reply' || step.type === 'wait_call') && state?.from != null) return waitEnd(plays(w, run), state.from, config.timeout)
  if (step.type === 'wait_until' && state?.since != null) return waitEnd(plays(w, run), state.since, config.timeout)
  return null
}
/** The sending hours changed, so waits in days end at another time. Whoever is paused is looked at when they carry on. */
export const rewait = (workflowId: string) => withDeleted(() => {
  const w = getWorkflow(workflowId)
  for (const run of goingRuns(and(eq(workflowRuns.workflowId, workflowId), eq(workflowRuns.status, 'waiting'), sql`${workflowRuns.resumeAt} is not null and json_extract(${workflowRuns.vars}, '$.state.until') is not null`))) {
    const step = locate(getVersion(run.versionId)!.graph, run.stepId ?? '')?.step, until = step && waitAgain(w, run, step), vars = varsOf(run)
    if (until != null && until !== run.resumeAt) saveRun(run.id, { resumeAt: until, vars: { ...vars, state: { ...vars.state, until } } })
  }
})

/** Puts a run that nothing is working on right now on another version. `finished`: when nothing they still had to do is left, they go on with what is new. */
export function place(run: WorkflowRun, versionId: string, finished: boolean) {
  if (run.status === 'completed') return void (finished && isThrough(run) && goOn(run, versionId))
  const w = getWorkflow(run.workflowId), old = getVersion(run.versionId)!.graph, { graph } = getVersion(versionId)!, vars = varsOf(run)
  const stepId = standsAt(old, graph, run.stepId) ?? (finished ? nextFor(run, graph) : null), step = stepId ? locate(graph, stepId)!.step : null
  if (stepId && stepId === run.stepId && step) {
    const changedStep = !sameStep(step, locate(old, stepId)!.step)
    const until = changedStep && !step.disabled ? waitAgain(w, run, step) : null
    // Anything else that was changed looks at itself again, with what it wrote down so far.
    const again = changedStep && until == null && run.status === 'waiting' && run.turnAt == null && !vars.state?.approvalId && !vars.state?.aiRunId
    saveRun(run.id, {
      versionId, turnAt: run.turnAt, ...(until != null && { resumeAt: until, vars: { ...vars, state: { ...vars.state, until } } }), ...(again && { resumeAt: Date.now() }),
      ...(until != null && step.type === 'wait_until' && { waitFor: { type: 'conditions' as const, filters: step.config.filters } }), ...(until != null && step.type === 'wait_call' && { waitFor: { type: 'call' as const } }), ...(until != null && step.type === 'wait_reply' && { waitFor: { type: 'reply' as const, channel: step.config.channel === '__any' ? 'any' as const : step.config.channel } }),
    })
    return
  }
  // The step they stood at is gone, and with it whatever it was waiting for.
  dropApproval(vars.state)
  const rest = { ...vars, state: undefined, started: undefined, burst: 0 }
  if (!stepId) saveRun(run.id, { versionId, stepId: null, status: 'completed', reason: null, resumeAt: null, waitFor: null, finishedAt: Date.now(), vars: rest })
  else saveRun(run.id, { versionId, stepId, vars: rest, ...(run.status === 'waiting' && { resumeAt: Date.now(), waitFor: { type: 'time' as const } }) })
}

/** Runs that got through all of it, with the last step they did. Whoever ended early, on purpose or not, is not one of them. */
const through = (workflowId: string) => db.all<{ id: string; last: string | null }>(sql`select r.id, (select l.step_id from workflow_logs l where l.run_id = r.id and l.status in ('done', 'skipped') order by l.rowid desc limit 1) last
  from workflow_runs r join workflow_people p on p.workflow_id = r.workflow_id and p.run_id = r.id where r.workflow_id = ${workflowId} and r.status = 'completed' and r.outcome is null and r.reason is null`)
/** Those of them for whom there is something new. Nearly always the last step is still there, and then there is no need to look at every run by itself. */
function withMore(workflowId: string, now: WorkflowGraph) {
  const known = new Map<string, boolean>()
  return through(workflowId).filter(({ id, last }) => {
    if (!last) return false
    if (!known.has(last) && locate(now, last)) known.set(last, !!after(now, last))
    return known.get(last) ?? !!nextFor(getRun(id)!, now)
  }).map(r => r.id)
}
const isThrough = (run: WorkflowRun) => run.outcome == null && run.reason == null
/** What comes after the last step they did that is still there. */
function nextFor(run: WorkflowRun, now: WorkflowGraph): string | null {
  const done = db.select({ stepId: workflowLogs.stepId }).from(workflowLogs).where(and(eq(workflowLogs.runId, run.id), inArray(workflowLogs.status, ['done', 'skipped']))).orderBy(desc(sql`rowid`)).all().find(l => locate(now, l.stepId))
  return done ? after(now, done.stepId) : null
}
/** Someone who was through carries on behind that, when there is anything. */
function goOn(run: WorkflowRun, versionId: string) {
  const { graph } = getVersion(versionId)!, now = Date.now(), stepId = nextFor(run, graph)
  if (!stepId) return
  // A wait counts from when they were through, as if it had been there all along.
  const from = ['wait', 'wait_reply', 'wait_call'].includes(locate(graph, stepId)!.step.type) ? { from: run.finishedAt ?? now } : undefined
  db.update(workflowRuns).set({ status: 'waiting', versionId, stepId, resumeAt: now, waitFor: { type: 'time' }, turnAt: null, finishedAt: null, vars: { ...run.vars, state: from, started: undefined, burst: 0 } }).where(eq(workflowRuns.id, run.id)).run()
}

/** Everyone in it goes on by this version. `finished`: also the ones who were through, when there is something new for them. */
export const moveAll = (workflowId: string, versionId: string, finished: boolean) => withDeleted(() => {
  const { graph } = getVersion(versionId)!, before = finished ? withMore(workflowId, graph) : []
  // Nothing changed about the step that most people stand at, so they only change the version, all at once.
  for (const { from, stepId } of db.all<{ from: string; stepId: string }>(sql`select distinct version_id "from", step_id stepId from workflow_runs where workflow_id = ${workflowId} and test = 0 and status = 'waiting' and version_id <> ${versionId} and step_id is not null`)) {
    const was = locate(getVersion(from)!.graph, stepId)?.step, is = locate(graph, stepId)?.step
    if (was && is && sameStep(was, is)) db.run(sql`update workflow_runs set version_id = ${versionId} where workflow_id = ${workflowId} and test = 0 and status = 'waiting' and version_id = ${from} and step_id = ${stepId} and id not in (select value from json_each(${JSON.stringify(atWork())}))`)
  }
  for (const run of goingRuns(and(eq(workflowRuns.workflowId, workflowId), ne(workflowRuns.versionId, versionId)))) moveRun(run, versionId, finished)
  for (const id of before) goOn(getRun(id)!, versionId)
  changed('workflows', 'workflow-runs')
})

/** What "Make changes live" means for the people who are in it. */
export function changesOf(id: string): ChangeCheck {
  const w = getWorkflow(id), now = w.draft, runs = goingRuns(eq(workflowRuns.workflowId, id)), said = (graph: WorkflowGraph, step: WorkflowStep) => stepTitle(locate(now, step.id)?.step ?? step, locate(now, step.id) ? now : graph)
  const gone = new Map<string, ChangeCheck['gone'][number]>(), past = new Map<string, ChangeCheck['past'][number]>()
  for (const [key, some] of Map.groupBy(runs, r => `${r.versionId}\n${r.stepId}`)) {
    const [versionId, stepId] = key.split('\n'), old = getVersion(versionId)!.graph, step = locate(old, stepId)?.step
    if (!step) continue
    const to = standsAt(old, now, stepId)
    if (to !== stepId) { const next = to ? locate(now, to)!.step : null, g = gone.get(stepId) ?? { stepId, name: said(old, step), people: 0, next: next && said(now, next) }; gone.set(stepId, { ...g, people: g.people + some.length }) }
    // What is inside a new step goes without saying.
    const look = (list: WorkflowStep[]) => { for (const s of list) { if (locate(old, s.id)) s.branches?.forEach(b => look(b.steps)); else if (!to || (to !== s.id && !isAhead(now, to, s.id))) { const p = past.get(s.id) ?? { stepId: s.id, name: said(now, s), people: 0 }; past.set(s.id, { ...p, people: p.people + some.length }) } } }
    look(now.steps)
  }
  return { people: runs.length, finished: withMore(id, now).length, gone: [...gone.values()], past: [...past.values()] }
}
