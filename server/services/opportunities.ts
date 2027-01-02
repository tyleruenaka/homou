import { and, asc, desc, eq, inArray, isNotNull, max, or, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { ConditionGroup, Opportunity, OpportunityView, Pipeline, PipelineView, Stage } from '../../shared/types.ts'
import { matches } from '../../shared/conditions.ts'
import { triggerDef } from '../../shared/workflows.ts'
import { activities, companies, contacts, db, files, notes, opportunities, pipelines, stages, tasks, withDeleted, workflowRuns } from '../db/index.ts'
import { asSeen, changed, currentActor, emit, NO_START, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { inParts } from '../lib/parts.ts'
import { formatPhone } from '../lib/phone.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { heldBefore, undoWindow } from '../lib/undo.ts'
import { finish, GOING } from '../workflows/runs.ts'
import { logActivity, logChanges } from './activity.ts'
import { adder, assign, letFollowersGo, tell } from './assign.ts'
import { createContact, findOrCreateCompany, touchContact, typedPerson, updateContact } from './contacts.ts'
import { assertFresh, edited } from './lists.ts'
import { forMe, memberOf, whoseOnly } from './members.ts'
import { projectOfDeal } from './projects.ts'
import { hasWords } from './search.ts'
import { inGroups, projectFor } from './segments.ts'
import { deleteOpportunities } from './trash.ts'

// ---- Pipelines ----
const STALE_DAYS = 7
const staleDays = () => getSetting<Record<string, number | null>>('stage_stale_days') ?? {}
/** Who sees a pipeline and what is in it, by its id. One that is not in here is for everybody. db/eyes.ts reads the same setting. */
const pipelinePeople = () => getSetting<Record<string, string[]>>('pipeline_people') ?? {}
export function listPipelines(q: { projectId?: string } = {}): PipelineView[] {
  const stale = staleDays()
  const people = pipelinePeople(), all = db.select().from(stages).orderBy(asc(stages.position)).all().map(s => ({ ...s, staleDays: s.id in stale ? stale[s.id] : STALE_DAYS }))
  return db.select().from(pipelines).where(q.projectId ? eq(pipelines.projectId, q.projectId) : undefined).orderBy(asc(pipelines.position)).all().map(p => ({ ...p, stages: all.filter(s => s.pipelineId === p.id), ...(people[p.id] && { people: people[p.id] }) }))
}
export function getPipeline(id: string) {
  const row = listPipelines().find(p => p.id === id)
  if (!row) throw notFound('Pipeline')
  return row
}
type StageInput = Pick<Stage, 'name'> & Partial<Stage> & { staleDays?: number | null }
type Db = Pick<typeof db, 'select' | 'update'>
/** Housekeeping, not progress: automations are not told, so tidying up a pipeline never sends anyone a message. Deals that were deleted move too, or the database would take them along with their stage. */
const moveAll = (tx: Db, from: string[], stageId: string) => withDeleted(() => {
  const to = tx.select().from(stages).where(eq(stages.id, stageId)).get()
  if (!to || from.includes(stageId)) throw new AppError('Choose a stage that is staying')
  const last = tx.select({ p: max(opportunities.position) }).from(opportunities).where(eq(opportunities.stageId, stageId)).get()?.p ?? 0
  const rows = tx.select({ id: opportunities.id }).from(opportunities).where(inArray(opportunities.stageId, from)).orderBy(asc(opportunities.position)).all()
  rows.forEach((o, i) => { tx.update(opportunities).set({ stageId, pipelineId: to.pipelineId, position: last + i + 1, stageChangedAt: Date.now() }).where(eq(opportunities.id, o.id)).run() })
})
export function createPipeline(input: Pick<Pipeline, 'name'> & { projectId?: string | null; stages?: StageInput[] }) {
  if (!input.name.trim()) throw new AppError('Pipeline needs a name')
  const row = db.insert(pipelines).values({ name: input.name.trim(), projectId: input.projectId ?? null, position: listPipelines().length }).returning().get()
  return savePipeline(row.id, { stages: input.stages?.length ? input.stages : [{ name: 'New' }] })
}
/** Replaces the pipeline's name and stages. A stage that still holds opportunities needs a place in `moveTo` for them. */
export function savePipeline(id: string, input: { name?: string; projectId?: string | null; position?: number; stages?: StageInput[]; moveTo?: Record<string, string>; /** Null: everybody. */ people?: string[] | null; /** When whoever saves it opened it. */ openedAt?: number }) {
  const before = getPipeline(id)
  assertFresh(before, input.openedAt)
  const stale = staleDays()
  db.transaction(tx => {
    if (input.name !== undefined || input.projectId !== undefined || input.position !== undefined || (input.stages && currentActor().by)) tx.update(pipelines).set({ name: input.name?.trim() || before.name, ...(input.projectId !== undefined ? { projectId: input.projectId } : {}), position: input.position ?? before.position, ...edited() }).where(eq(pipelines.id, id)).run()
    if (!input.stages) return
    if (!input.stages.length) throw new AppError('A pipeline needs at least one stage')
    const keep = new Set(input.stages.map(s => s.id))
    // An unknown id is a deleted stage coming back through Undo, so whatever pointed at it works again.
    const made = input.stages.map((s, position) => {
      const values = { name: s.name.trim() || 'Untitled', color: s.color ?? '#64748B', probability: s.probability ?? 0, position }
      const known = before.stages.find(b => b.id === s.id)
      if (known) tx.update(stages).set(values).where(eq(stages.id, known.id)).run()
      const stageId = known?.id ?? tx.insert(stages).values({ ...values, ...(s.id ? { id: s.id } : {}), pipelineId: id }).returning().get().id
      if (s.staleDays !== undefined) stale[stageId] = s.staleDays
      return stageId
    })
    for (const s of before.stages.filter(s => !keep.has(s.id))) {
      const target = input.moveTo?.[s.id]
      if (target) {
        if (before.stages.some(b => b.id === target) && !keep.has(target)) throw new AppError('Choose a stage that is staying')
        moveAll(tx, [s.id], target)
      }
      const used = tx.select({ n: sql<number>`count(*)` }).from(opportunities).where(eq(opportunities.stageId, s.id)).get()!.n
      if (used) throw new AppError(`Move the ${used} opportunit${used === 1 ? 'y' : 'ies'} out of "${s.name}" before deleting it`)
      // Nobody can see the deleted ones in it. Brought back, they are in the first stage.
      moveAll(tx, [s.id], made[0])
      tx.delete(stages).where(eq(stages.id, s.id)).run()
      delete stale[s.id]
    }
    setSetting('stage_stale_days', stale)
  })
  if (input.people !== undefined) {
    const { [id]: _, ...rest } = pipelinePeople()
    setSetting('pipeline_people', input.people ? { ...rest, [id]: input.people.filter(p => !['left', 'leaving', undefined].includes(memberOf(p)?.status)) } : rest)
    changed('activities', 'notes', 'files', 'tasks', 'reports')
  }
  changed('pipelines', 'opportunities', 'projects', 'segments')
  return getPipeline(id)
}
/** Call before the deals go. The database would delete their workflow runs too, and with them the history and who has already been through. Notes, tasks and files are also on the page of the person or company, and stay there. */
export function letGo(which: SQL) {
  const theirs = db.select({ id: opportunities.id }).from(opportunities).where(which), mine = inArray(workflowRuns.opportunityId, theirs)
  for (const table of [notes, tasks, files] as const) db.update(table as typeof notes).set({ opportunityId: null }).where(and(inArray((table as typeof notes).opportunityId, theirs), or(isNotNull((table as typeof notes).contactId), isNotNull((table as typeof notes).companyId)))).run()
  // These were about the deal itself. Anything else a person is in carries on without it.
  for (const run of db.select().from(workflowRuns).where(and(mine, inArray(workflowRuns.status, [...GOING]))).all())
    if (triggerDef(String(run.trigger.type))?.scopes.includes('opportunity')) finish(run, 'removed', 'The opportunity was deleted')
  db.update(workflowRuns).set({ opportunityId: null }).where(mine).run()
}
/** Deletes the opportunities in it too, unless `moveTo` names a stage in another pipeline for them. Brought back, they are in the first stage of another one. */
export function deletePipeline(id: string, moveTo?: string) {
  if (listPipelines().length <= 1) throw new AppError('Keep at least one pipeline')
  const from = getPipeline(id).stages.map(s => s.id)
  db.transaction(tx => {
    if (!moveTo) deleteOpportunities(tx.select({ id: opportunities.id }).from(opportunities).where(eq(opportunities.pipelineId, id)).all().map(o => o.id))
    moveAll(tx, from, moveTo ?? listPipelines().find(p => p.id !== id && p.stages.length)!.stages[0].id)
    tx.delete(pipelines).where(eq(pipelines.id, id)).run()
  })
  changed('pipelines', 'opportunities', 'contacts', 'companies', 'tasks', 'notes', 'files')
}

// ---- Opportunities ----
export type OpportunityInput = Partial<Omit<Opportunity, 'id' | 'createdAt' | 'updatedAt' | 'stageChangedAt' | 'closedAt'>>
const direct = alias(companies, 'direct_company'), viaContact = alias(companies, 'contact_company')

function query(where?: SQL, page?: { limit?: number; offset?: number }): OpportunityView[] {
  const base = db.select({
    opp: opportunities, first: contacts.firstName, last: contacts.lastName, email: contacts.email, phone: contacts.phone, whose: contacts.assignedId, person: contacts.id, project: contacts.projectId,
    companyId: direct.id, companyName: sql<string | null>`coalesce(${direct.name}, ${viaContact.name})`, stageName: stages.name, stageColor: stages.color, pipelineName: pipelines.name,
  }).from(opportunities)
    .innerJoin(stages, eq(stages.id, opportunities.stageId)).innerJoin(pipelines, eq(pipelines.id, opportunities.pipelineId))
    .leftJoin(contacts, eq(contacts.id, opportunities.contactId)).leftJoin(direct, eq(direct.id, opportunities.companyId)).leftJoin(viaContact, eq(viaContact.id, contacts.companyId))
    .where(where).orderBy(asc(opportunities.position), desc(opportunities.createdAt))
  const rows = page ? base.limit(page.limit ?? -1).offset(page.offset ?? 0).all() : base.all()
  return rows.map(r => ({ ...r.opp, projectId: r.person ? r.project : r.opp.projectId, companyId: r.companyId, contactName: `${r.first ?? ''} ${r.last ?? ''}`.trim() || r.email || formatPhone(r.phone) || null, contactEmail: r.email, contactPhone: r.phone, contactAssignedId: r.whose, companyName: r.companyName, stageName: r.stageName, stageColor: r.stageColor, pipelineName: r.pipelineName }))
}
export type OpportunityQuery = { pipelineId?: string; contactId?: string; companyId?: string; projectId?: string; segmentId?: string; status?: Opportunity['status']; search?: string; filters?: ConditionGroup; who?: string; limit?: number; offset?: number }
export function listOpportunities(q: OpportunityQuery = {}) {
  const needle = q.search?.trim(), filters = forMe(q.filters), where = and(
    q.pipelineId ? eq(opportunities.pipelineId, q.pipelineId) : undefined, q.contactId ? eq(opportunities.contactId, q.contactId) : undefined,
    q.companyId ? sql`(${opportunities.companyId} = ${q.companyId} or ${contacts.companyId} = ${q.companyId})` : undefined, q.projectId ? sql`${projectOfDeal} = ${q.projectId}` : undefined, q.segmentId ? eq(opportunities.segmentId, q.segmentId) : undefined, q.status ? eq(opportunities.status, q.status) : undefined, whoseOnly(opportunities.assignedId, q.who),
  )
  const inSql = !needle && !filters?.conditions.length && (q.limit !== undefined || q.offset !== undefined)
  if (inSql) return query(where, { limit: q.limit, offset: q.offset })
  const there = groupsThere(), rows = query(where).filter(o => (!needle || hasWords(`${o.name} ${o.contactName ?? ''} ${o.companyName ?? ''}`, needle)) && matches({ opportunity: opportunityRecord(o, there) }, filters))
  if (q.limit === undefined && q.offset === undefined) return rows
  const offset = q.offset ?? 0
  return rows.slice(offset, q.limit !== undefined ? offset + q.limit : undefined)
}
export function countOpportunities(q: Pick<OpportunityQuery, 'status' | 'filters' | 'who' | 'projectId' | 'segmentId'> = {}): Record<string, number> {
  const filters = forMe(q.filters)
  if (filters?.conditions.length) {
    return listOpportunities(q).reduce<Record<string, number>>((n, o) => { n[o.pipelineId] = (n[o.pipelineId] ?? 0) + 1; return n }, {})
  }
  const where = and(q.status ? eq(opportunities.status, q.status) : undefined, q.projectId ? sql`${projectOfDeal} = ${q.projectId}` : undefined, q.segmentId ? eq(opportunities.segmentId, q.segmentId) : undefined, whoseOnly(opportunities.assignedId, q.who))
  return Object.fromEntries(
    db.select({ pipelineId: opportunities.pipelineId, n: sql<number>`count(*)` })
      .from(opportunities)
      .where(where)
      .groupBy(opportunities.pipelineId)
      .all()
      .map(r => [r.pipelineId, r.n]),
  )
}
/** Why deals were lost so far, most common first. */
export const lostReasons = () => db.all<{ reason: string }>(sql`select ${opportunities.lostReason} reason from ${opportunities} where ${opportunities.status} = 'lost' and coalesce(${opportunities.lostReason}, '') <> '' group by 1 order by count(*) desc limit 5`).map(r => r.reason)
export const findOpportunity = (id: string | null | undefined) => (id ? query(eq(opportunities.id, id))[0] ?? null : null)
export function getOpportunity(id: string) {
  const row = findOpportunity(id)
  if (!row) throw notFound('Opportunity')
  return row
}
const groupsThere = () => new Set(db.all<{ id: string }>(sql`select id from projects where deleted_at is null union all select id from segments where deleted_at is null`).map(r => r.id))
export function opportunityRecord(o: OpportunityView, there = groupsThere()) {
  const kept = (id: string | null) => (id && there.has(id) ? id : null)
  return {
    assigned_id: o.assignedId, ...o.custom, id: o.id, name: o.name, pipeline_id: o.pipelineId, stage_id: o.stageId, pipeline_name: o.pipelineName, stage_name: o.stageName, status: o.status,
    project_id: kept(o.projectId), segment_id: kept(o.segmentId), value: o.valueCents / 100, source: o.source, lost_reason: o.lostReason, expected_close_at: o.expectedCloseAt, created_at: o.createdAt, stage_changed_at: o.stageChangedAt, closed_at: o.closedAt,
  } as Record<string, any>
}
/** Checks the stage belongs to the pipeline, falling back to the first stage. */
function place(pipelineId: string | undefined, stageId: string | undefined) {
  // Not into a pipeline they do not see.
  const all = asSeen(listPipelines)
  const p = pipelineId ? all.find(x => x.id === pipelineId) : stageId ? all.find(x => x.stages.some(s => s.id === stageId)) : all[0]
  if (!p) throw notFound('Pipeline')
  if (stageId && !p.stages.some(s => s.id === stageId)) throw new AppError('That stage is not in this pipeline')
  return { pipelineId: p.id, stageId: stageId ?? p.stages[0].id }
}

/** `contactName` and `companyName` are for people and companies that are not here yet. They are added along with it. */
export function createOpportunity({ contactName, companyName, ...input }: OpportunityInput & { contactName?: string; companyName?: string }) {
  const spot = place(input.pipelineId, input.stageId), typed = input.name?.trim()
  if (input.contactId && !db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, input.contactId)).get()) throw notFound('Contact')
  if (!typed && !input.contactId && !contactName?.trim()) throw new AppError('Opportunity needs a name')
  // Together, so a person who turns out to be here already does not leave an empty company behind.
  db.transaction(() => {
    if (companyName?.trim()) input.companyId = findOrCreateCompany(companyName.trim(), undefined, projectFor(input))
    if (contactName?.trim()) input.contactId = createContact({ ...typedPerson(contactName.trim()), companyId: input.companyId, projectId: projectFor(input) }).id
  })
  const contact = input.contactId ? db.select().from(contacts).where(eq(contacts.id, input.contactId)).get()! : null
  const top = db.select({ p: sql<number | null>`min(${opportunities.position})` }).from(opportunities).where(eq(opportunities.stageId, spot.stageId)).get()?.p ?? 1
  const name = typed || `${contact!.firstName} ${contact!.lastName}`.trim() || contact!.email || 'New opportunity'
  const status = input.status ?? 'open', { actor, by } = currentActor(), assignedId = input.assignedId === undefined ? adder() ?? contact?.assignedId : input.assignedId
  const row = db.insert(opportunities).values({ ...inGroups(input, undefined, [contact?.projectId]), assignedId, ...spot, name, status, position: input.position ?? top - 1, closedAt: status === 'open' ? null : Date.now() }).returning().get()
  if (input.projectId !== undefined) moveAlong(contact, row.projectId)
  const view = getOpportunity(row.id)
  logActivity({ type: 'opportunity_created', title: `Opportunity added: ${name}`, contactId: row.contactId, companyId: row.companyId, opportunityId: row.id, meta: { stage: view.stageName, pipeline: view.pipelineName } })
  if (row.contactId) { touchContact(row.contactId); letFollowersGo(row.contactId) }
  if (row.assignedId && row.assignedId !== by && actor === 'me' && input.assignedId) tell(row.assignedId, [{ what: 'opportunities', id: row.id, contactId: row.contactId }])
  emit('opportunity.created', { contactId: row.contactId, opportunityId: row.id, data: { pipelineId: row.pipelineId, stageId: row.stageId } })
  changed('opportunities', 'contacts', 'companies', ...(row.projectId ? ['projects'] : []), ...(row.segmentId ? ['segments'] : []))
  return view
}

const moveAlong = (contact: { id: string; projectId: string | null } | null | undefined, projectId: string | null | undefined) => { if (contact && projectId !== undefined && projectId !== contact.projectId) updateContact(contact.id, { projectId }) }
/** Dropping a card between two others halves the gap each time. When the gap gets too small to split, the stage is renumbered. */
export function spreadOut(stageId: string) {
  if (!db.get(sql`select 1 from (select position - lag(position) over (order by position) gap from opportunities where stage_id = ${stageId}) where gap <= 1e-6`)) return
  const rows = db.select({ id: opportunities.id }).from(opportunities).where(eq(opportunities.stageId, stageId)).orderBy(asc(opportunities.position), desc(opportunities.createdAt)).all()
  db.transaction(tx => rows.forEach((o, i) => { tx.update(opportunities).set({ position: i + 1 }).where(eq(opportunities.id, o.id)).run() }))
}

// ---- Moves made by hand ----

type Held = Pick<Opportunity, 'stageId' | 'stageChangedAt' | 'status' | 'closedAt'> & { by: string | null; put: Record<string, number>; timer?: NodeJS.Timeout; back?: boolean; activityIds: string[] }
const held = new Map<string, Held>(), kept = heldBefore<Pick<Held, 'stageId' | 'status' | 'by' | 'put'>>('held_moves')
export const moveCanBeUndone = (id: string | undefined) => !!id && held.has(id)

function announce(o: OpportunityView, from: Pick<Opportunity, 'stageId' | 'status'>, put: Held['put'] = {}) {
  const link = { contactId: o.contactId, opportunityId: o.id }, ctx = currentActor(), as = (to: string, tell: () => void) => runAs({ ...ctx, depth: put[to] ?? ctx.depth }, tell)
  if (o.stageId !== from.stageId) as(o.stageId, () => emit('opportunity.stage_changed', { ...link, data: { from: from.stageId, to: o.stageId, pipelineId: o.pipelineId } }))
  if (o.status !== from.status) as(o.status, () => emit('opportunity.status_changed', { ...link, data: { from: from.status, to: o.status } }))
}
function release(id: string) {
  const from = held.get(id), o = findOpportunity(id)
  if (from?.back) return
  held.delete(id)
  kept.keep(id, null)
  // The move of whoever made it, even when an automation or somebody else is what made it final.
  if (from && o) runAs({ actor: 'me', by: from.by, depth: 0 }, () => announce(o, from, from.put))
}
function countDown(ids: string[], ms: number) {
  const timer = setTimeout(() => void inParts(ids, 200, part => { for (const id of part) if (held.get(id)?.timer === timer) release(id) }), ms)
  for (const id of ids) held.get(id)!.timer = timer
}
export async function asOneMove<T>(ids: string[], back: boolean, work: () => Promise<T>) {
  const each = (fn: (from: Held, id: string) => void) => db.transaction(() => { for (const id of ids) { const from = held.get(id); if (from) fn(from, id) } })
  each((from, id) => { from.timer = undefined; if (back) { from.back = true; kept.keep(id, null) } })
  try { return await work() } finally {
    if (back) each((from, id) => { from.back = false; writeDown(id, from) })
    const left = ids.filter(id => held.has(id))
    if (left.length) countDown(left, undoWindow.ms * 4 / 3)
  }
}
const writeDown = (id: string, { stageId, status, by, put }: Held) => kept.keep(id, { stageId, status, by, put })
/** For when the CRM closes: nothing that was moved may be forgotten. */
export const releaseMoves = () => { for (const id of [...held.keys()]) release(id) }
/** And for when it could not close properly: what was held then counts now. */
export function tellMoves() { for (const [id, from] of Object.entries(kept.all())) if (!held.has(id)) { held.set(id, { stageChangedAt: 0, closedAt: null, activityIds: [], ...from }); release(id) } }

/** What the timeline tells about, besides the stage and the status, which have lines of their own. */
const details = (o: Opportunity) => ({ ...o.custom, name: o.name, value: o.valueCents / 100, expected_close_at: o.expectedCloseAt, source: o.source })
export function updateOpportunity(id: string, { assignedId, ...input }: OpportunityInput, many?: Partial<Pick<Opportunity, 'stageChangedAt' | 'closedAt'>>) {
  const { actor, by, depth } = currentActor(), byHand = actor === 'me' && undoWindow.ms > 0
  if (!byHand) release(id)
  const before = getOpportunity(id)
  const values: Partial<Opportunity> = { ...(input.contactId === null && before.contactId && { projectId: before.projectId }), ...inGroups(input, before) }
  if (input.name !== undefined && !input.name.trim()) throw new AppError('Opportunity needs a name')
  if (input.custom) values.custom = { ...before.custom, ...input.custom }
  if (input.pipelineId || input.stageId) Object.assign(values, place(input.pipelineId ?? (input.stageId ? undefined : before.pipelineId), input.stageId))
  const stageMoved = values.stageId && values.stageId !== before.stageId
  const statusMoved = values.status && values.status !== before.status
  if (stageMoved) {
    values.stageChangedAt = many?.stageChangedAt ?? Date.now()
    values.position ??= (db.select({ p: max(opportunities.position) }).from(opportunities).where(eq(opportunities.stageId, values.stageId!)).get()?.p ?? 0) + 1
  }
  if (statusMoved) {
    values.closedAt = values.status === 'open' ? null : many?.closedAt !== undefined ? many.closedAt : Date.now()
    if (values.status !== 'lost') values.lostReason = null
  }
  const moved = stageMoved || statusMoved, to = [stageMoved && values.stageId, statusMoved && values.status].filter(v => !!v) as string[], past = held.get(id)
  if (past && many && !past.back && depth === NO_START && ((stageMoved && before.stageId !== past.stageId && past.put[before.stageId] < depth) || (statusMoved && before.status !== past.status && past.put[before.status] < depth))) release(id)
  const first = held.get(id)
  if (first && stageMoved && values.stageId === first.stageId) values.stageChangedAt = first.stageChangedAt
  if (first && statusMoved && values.status === first.status) values.closedAt = first.closedAt
  if (Object.keys(values).length) db.update(opportunities).set(values).where(eq(opportunities.id, id)).run()
  const personId = values.contactId === undefined ? before.contactId : values.contactId
  if (values.projectId !== undefined && personId) moveAlong(db.select({ id: contacts.id, projectId: contacts.projectId }).from(contacts).where(eq(contacts.id, personId)).get(), values.projectId)
  if (assignedId !== undefined) assign({ what: 'opportunities', ids: [id], to: assignedId ? { kind: 'member', id: assignedId } : { kind: 'nobody' } })
  if (input.position !== undefined && !many) spreadOut(values.stageId ?? before.stageId)
  const after = getOpportunity(id)
  const link = { contactId: after.contactId, opportunityId: id }
  const logged: string[] = []
  logChanges({ type: 'opportunity_updated', title: `Opportunity updated: ${after.name}`, ...link, companyId: after.companyId }, details(before), details(after))
  if (stageMoved) {
    logged.push(logActivity({ type: 'stage_changed', title: `${after.name}: ${before.stageName} → ${after.stageName}`, ...link, companyId: after.companyId, meta: { from: before.stageId, to: after.stageId, pipelineId: after.pipelineId } }).id)
  }
  if (statusMoved) {
    logged.push(logActivity({ type: 'status_changed', title: `${after.name} marked ${after.status}`, ...link, companyId: after.companyId, meta: { from: before.status, to: after.status, lostReason: after.lostReason, valueCents: after.valueCents } }).id)
  }
  if (moved && !byHand) announce(after, before)
  if (moved && byHand) {
    const from: Held = first ?? { stageId: before.stageId, stageChangedAt: before.stageChangedAt, status: before.status, closedAt: before.closedAt, by, put: {}, activityIds: [] }
    from.timer = undefined
    from.by = by
    for (const v of to) if (!(v in from.put) || (many && !from.back)) from.put[v] = depth
    from.activityIds.push(...logged)
    if (after.stageId === from.stageId && after.status === from.status) {
      held.delete(id)
      kept.keep(id, null)
      db.delete(activities).where(inArray(activities.id, from.activityIds)).run()
      changed('activities')
    } else {
      held.set(id, from)
      writeDown(id, from)
      if (!many) countDown([id], undoWindow.ms)
    }
  }
  if (!stageMoved && !statusMoved && Object.keys(input).some(k => k !== 'position')) emit('opportunity.updated', { ...link, data: { fields: Object.keys(input) } })
  if (after.contactId && (stageMoved || statusMoved)) touchContact(after.contactId)
  for (const contactId of new Set([before.contactId, after.contactId])) if (contactId && (statusMoved || after.contactId !== before.contactId)) letFollowersGo(contactId)
  changed('opportunities', 'contacts', 'companies', ...(after.name !== before.name ? ['tasks'] : []), ...(after.projectId !== before.projectId ? ['projects'] : []), ...(after.segmentId !== before.segmentId ? ['segments'] : []))
  return after
}
/** For good. Whatever deletes an opportunity uses deleteOpportunity in trash.ts instead. */
export function eraseOpportunity(id: string) {
  db.transaction(tx => {
    letGo(eq(opportunities.id, id))
    tx.delete(opportunities).where(eq(opportunities.id, id)).run()
  })
  changed('trash', 'opportunities', 'contacts', 'companies', 'tasks', 'notes', 'files')
}
