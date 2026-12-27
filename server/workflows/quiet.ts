import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import type { ManyWhat } from '../../shared/fields.ts'
import type { WorkflowRun } from '../../shared/types.ts'
import { activities, db, workflowPeople, workflowRuns } from '../db/index.ts'
import { findContact } from '../services/contacts.ts'
import { endRun, goingRuns, isReady, revive } from './engine.ts'
import { locate } from './graph.ts'
import { contextOf, getVersion, getWorkflow, setPerson, setWorkflow } from './runs.ts'
import { holds } from './team.ts'

export const BECAME_CUSTOMER = 'Became a customer'
const CAME_TRUE = 'What they were waiting for came true when several at once were changed without starting automations, so nothing after it ran'
const CHANGES_TOO: Record<string, string[]> = {
  'contact.company_name': ['company.'], 'contact.company_id': ['contact.company_name', 'company.'],
  'opportunity.stage_id': ['opportunity.pipeline_id', 'opportunity.stage_changed_at'], 'opportunity.status': ['opportunity.closed_at', 'opportunity.lost_reason', 'contact.open_opportunities'],
}
const given = (ids: string[]) => sql`(select value from json_each(${JSON.stringify(ids)}))`
const CONTACTS = { contacts: given, companies: (ids: string[]) => sql`(select id from contacts where company_id in ${given(ids)})`, opportunities: (ids: string[]) => sql`(select contact_id from opportunities where id in ${given(ids)})` }

export function waitsFor(run: WorkflowRun, paths: string[]) {
  const all = paths.flatMap(p => [p, ...CHANGES_TOO[p] ?? []])
  return run.waitFor?.type === 'conditions' && run.waitFor.filters.conditions.some(c => all.some(p => (p.endsWith('.') ? c.field.startsWith(p) : c.field === p)))
}
const waitingFor = (what: ManyWhat, ids: string[], paths: string[]) => goingRuns(and(eq(workflowRuns.status, 'waiting'), sql`json_extract(${workflowRuns.waitFor}, '$.type') = 'conditions'`,
  sql`(${workflowRuns.contactId} in ${CONTACTS[what](ids)}${what === 'opportunities' ? sql` or ${workflowRuns.opportunityId} in ${given(ids)}` : sql``})`)).filter(run => waitsFor(run, paths))
export const endAtWait = (run: WorkflowRun) => endRun(run, 'stopped', CAME_TRUE)

export function changeQuietly<T>(what: ManyWhat, ids: string[], paths: string[], change: () => T): T {
  const waiting = waitingFor(what, ids, paths).filter(run => !isReady(run)), done = change()
  for (const run of waiting) if (isReady(run)) endAtWait(run)
  return done
}
export const waitsBy = (what: ManyWhat, ids: string[], paths: string[]) => [...Map.groupBy(waitingFor(what, ids, paths), run => run.workflowId)].map(([id, runs]) => ({ id, name: getWorkflow(id).name, people: new Set(runs.map(run => run.contactId)).size }))

export function endsToTakeBack(what: ManyWhat, ids: string[]) {
  const since = Date.now() - 5 * 60_000, them = CONTACTS[what](ids)
  const became = new Set(what === 'contacts' ? db.select({ id: activities.contactId }).from(activities).where(and(eq(activities.type, 'contact_updated'), gt(activities.createdAt, since), sql`json_extract(${activities.meta}, '$.changes.type.to') = 'customer'`, sql`${activities.contactId} in ${them}`)).all().map(a => a.id) : [])
  const isBack = (id: string | null) => became.has(id) && findContact(id)?.type !== 'customer'
  return () => {
    const runs = db.select().from(workflowRuns).where(and(eq(workflowRuns.status, 'removed'), inArray(workflowRuns.reason, [CAME_TRUE, BECAME_CUSTOMER]), gt(workflowRuns.finishedAt, since), sql`${workflowRuns.contactId} in ${them}`)).all()
      .filter(run => (run.reason === BECAME_CUSTOMER ? isBack(run.contactId) : !holds(getWorkflow(run.workflowId), contextOf(run), locate(getVersion(run.versionId)!.graph, run.stepId!)?.step.config.filters)) && revive(run))
    const people = became.size ? db.select().from(workflowPeople).where(and(eq(workflowPeople.leftOut, BECAME_CUSTOMER), sql`${workflowPeople.contactId} in ${them}`)).all().filter(p => isBack(p.contactId)) : []
    for (const p of people) setPerson(p.id, { leftOut: null })
    for (const id of new Set([...runs, ...people].map(x => x.workflowId))) setWorkflow(id, { finishedAt: null })
  }
}
