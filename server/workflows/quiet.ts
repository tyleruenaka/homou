import { and, eq, gte, inArray, sql } from 'drizzle-orm'
import type { ManyWhat } from '../../shared/fields.ts'
import type { ConditionGroup, Contact, WorkflowRun } from '../../shared/types.ts'
import { db, workflowPeople, workflowRuns } from '../db/index.ts'
import type { CrmEvent } from '../lib/bus.ts'
import { findContact } from '../services/contacts.ts'
import { endRun, goingRuns, revive } from './engine.ts'
import { locate } from './graph.ts'
import { contextOf, getVersion, getWorkflow, setPerson, setWorkflow, varsOf } from './runs.ts'
import { holds } from './team.ts'

export const BECAME_CUSTOMER = 'Became a customer'
const CAME_TRUE = 'What they were waiting for came true when several at once were changed without starting automations, so nothing after it ran'
const CHANGES_TOO: Record<string, string[]> = {
  'contact.company_name': ['company.'], 'contact.company_id': ['contact.company_name', 'company.'],
  'opportunity.stage_id': ['opportunity.pipeline_id', 'opportunity.stage_changed_at'], 'opportunity.status': ['opportunity.closed_at', 'opportunity.lost_reason', 'contact.open_opportunities'],
}
const CHANGED_BY: Partial<Record<CrmEvent['type'], string[]>> = { 'opportunity.stage_changed': ['opportunity.stage_id'], 'opportunity.status_changed': ['opportunity.status'], 'opportunity.updated': ['opportunity.'] }
export const changedBy = (e: CrmEvent) => CHANGED_BY[e.type] ?? e.data.fields ?? []

const given = (ids: string[]) => sql`(select value from json_each(${JSON.stringify(ids)}))`
const runsAbout = (what: ManyWhat, ids: string[]) => ({
  contacts: () => sql`${workflowRuns.contactId} in ${given(ids)}`,
  companies: () => sql`(${workflowRuns.contactId} in (select id from contacts where company_id in ${given(ids)}) or ${workflowRuns.opportunityId} in (select id from opportunities where company_id in ${given(ids)}))`,
  opportunities: () => sql`(${workflowRuns.opportunityId} in ${given(ids)} or ${workflowRuns.contactId} in (select contact_id from opportunities where id in ${given(ids)}))`,
})[what]()

export function waitsFor(run: WorkflowRun, paths: string[]) {
  const all = paths.flatMap(p => [p, ...CHANGES_TOO[p] ?? []])
  return run.waitFor?.type === 'conditions' && run.waitFor.filters.conditions.some(c => all.some(p => (p.endsWith('.') ? c.field.startsWith(p) : c.field === p)))
}
const waitingFor = (what: ManyWhat, ids: string[], paths: string[]) => goingRuns(and(eq(workflowRuns.status, 'waiting'), sql`json_extract(${workflowRuns.waitFor}, '$.type') = 'conditions'`, runsAbout(what, ids))).filter(run => waitsFor(run, paths))
const trueButForTheClock = (run: WorkflowRun, { match, conditions }: ConditionGroup) => holds(getWorkflow(run.workflowId), contextOf(run), { match, conditions: conditions.filter(c => !c.field.startsWith('right_now.')) })
const isTrue = (run: WorkflowRun) => run.waitFor?.type === 'conditions' && trueButForTheClock(run, run.waitFor.filters)
export const endAtWait = (run: WorkflowRun) => endRun(run, 'stopped', CAME_TRUE)

export function changeQuietly<T>(what: ManyWhat, ids: string[], paths: string[], change: () => T): T {
  const waiting = waitingFor(what, ids, paths).filter(run => !isTrue(run)), done = change()
  for (const run of waiting) if (isTrue(run)) endAtWait(run)
  return done
}
export const waitsBy = (what: ManyWhat, ids: string[], paths: string[]) => [...Map.groupBy(waitingFor(what, ids, paths), run => run.workflowId)].map(([id, runs]) => ({ id, name: getWorkflow(id).name, people: new Set(runs.map(run => run.contactId ?? run.opportunityId)).size }))

export type Edit = { at: number; leftBefore: string[] | null; people?: Pick<Contact, 'id' | 'projectId' | 'segmentId'>[] }
const leftAsCustomers = (ids: string[]) => db.select().from(workflowPeople).where(and(eq(workflowPeople.leftOut, BECAME_CUSTOMER), sql`${workflowPeople.contactId} in ${given(ids)}`)).all()
export const startEdit = (ids: string[], toCustomer: boolean): Edit => ({ at: Date.now(), leftBefore: toCustomer ? leftAsCustomers(ids).map(p => p.id) : null })
export function takeBackEnds(what: ManyWhat, ids: string[], { at, leftBefore }: Edit) {
  const isCustomer = (id: string | null) => findContact(id)?.type === 'customer'
  const goOn = (run: WorkflowRun) => {
    if (run.reason === BECAME_CUSTOMER) return !!leftBefore && !isCustomer(run.contactId) && revive(run)
    const filters = locate(getVersion(run.versionId)!.graph, run.stepId!)?.step.config.filters
    if (!filters || trueButForTheClock(run, filters) || !revive(run)) return false
    db.update(workflowRuns).set({ waitFor: { type: 'conditions', filters }, resumeAt: varsOf(run).state?.until ?? Date.now() }).where(eq(workflowRuns.id, run.id)).run()
    return true
  }
  const runs = db.select().from(workflowRuns).where(and(eq(workflowRuns.status, 'removed'), inArray(workflowRuns.reason, [CAME_TRUE, BECAME_CUSTOMER]), gte(workflowRuns.finishedAt, at), runsAbout(what, ids))).all().filter(goOn)
  const people = leftBefore ? leftAsCustomers(ids).filter(p => !leftBefore.includes(p.id) && !isCustomer(p.contactId)) : []
  for (const p of people) setPerson(p.id, { leftOut: null })
  for (const id of new Set([...runs, ...people].map(x => x.workflowId))) setWorkflow(id, { finishedAt: null })
}
