import { and, eq, sql } from 'drizzle-orm'
import type { ResearchWaiting, WaitingAt } from '../../shared/accounts.ts'
import type { WorkflowRun } from '../../shared/types.ts'
import { workflowRuns } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { listAccounts } from '../services/accounts.ts'
import { computer } from '../services/pages.ts'
import { getRun, getWorkflow, saveRun, varsOf } from './runs.ts'
import { goingRuns, notPaused } from './engine.ts'
import { canGo, type ComputerWait } from './steps.ts'

type Waiting = { run: WorkflowRun; wait: ComputerWait }
type Crowd = { at: WaitingAt[]; people: number }
const HOUR = 3_600_000
let went: Crowd & { since: number; left: Pick<WorkflowRun, 'id' | 'stepId'>[] } | null = null

const waiting = (): Waiting[] => goingRuns(and(eq(workflowRuns.status, 'waiting'), sql`json_extract(${workflowRuns.vars}, '$.state.computer') is not null`, notPaused)).map(run => ({ run, wait: varsOf(run).state!.computer }))
const peopleIn = (some: Waiting[]) => new Set(some.map(({ run }) => run.contactId ?? run.id)).size
function crowd(some: Waiting[]): Crowd {
  const at = [...Map.groupBy(some, ({ run }) => `${run.workflowId} ${run.stepId}`).values()].map(here => { const { workflowId, stepId } = here[0].run; return { workflowId, stepId: stepId!, name: getWorkflow(workflowId).name, people: peopleIn(here) } })
  return { at: at.sort((a, b) => b.people - a.people), people: peopleIn(some) }
}

export function letGo() {
  if (!duty.here()) return
  const ready = waiting().filter(({ wait }) => canGo(wait)), byItself = ready.filter(({ wait }) => wait.why === 'away' && wait.goOn)
  if (byItself.length) went = { ...crowd(byItself), since: Date.now(), left: byItself.map(({ run: { id, stepId } }) => ({ id, stepId })) }
  for (const { run } of ready) saveRun(run.id, { resumeAt: Date.now() })
}
export function resumeResearch(): number {
  const all = waiting().filter(({ wait }) => needsYes(wait))
  for (const { run, wait } of all) saveRun(run.id, { resumeAt: Date.now(), vars: { ...run.vars, state: { ...varsOf(run).state, computer: { ...wait, go: true } } } })
  changed('accounts')
  return peopleIn(all)
}
const isStillThere = ({ id, stepId }: Pick<WorkflowRun, 'id' | 'stepId'>) => { const now = getRun(id); return now?.stepId === stepId && (now.status === 'active' || (now.status === 'waiting' && now.resumeAt != null && now.resumeAt <= Date.now())) }
const needsYes = ({ why, goOn, go }: ComputerWait) => why === 'away' && !goOn && !go

export function waitingResearch(): ResearchWaiting | null {
  const all = waiting(), out = listAccounts().find(a => a.signedOut && all.some(({ wait }) => wait.account === a.id))
  if (out) return { why: 'signed_out', account: { id: out.id, name: out.name }, ...crowd(all.filter(({ wait }) => wait.account === out.id)) }
  const now = computer(), away = all.filter(({ wait }) => wait.why === 'away'), stuck = away.filter(({ wait }) => needsYes(wait))
  if (now === 'here' && duty.here() && stuck.length) return { why: 'resume', ...crowd(stuck) }
  if (now === 'away' && away.length) return { why: 'away', ...crowd(away) }
  while (went?.left.length && !isStillThere(went.left[0])) went.left.shift()
  return went?.left.length && Date.now() - went.since < HOUR ? { why: 'going', at: went.at, people: went.people } : null
}
