import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import type { Segment, SegmentView } from '../../shared/types.ts'
import { companies, contacts, db, opportunities, pipelines, projects, segments } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { chosenProject, projectOfDeal, projectThere, slugify, usesOf } from './projects.ts'
import { foundIn, inOrder } from './search.ts'

export type SegmentInput = Partial<Omit<Segment, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'>>

const HAYSTACK = sql`${segments.name} || ' ' || ${segments.slug} || ' ' || coalesce(${segments.icpSummary}, '') || ' ' || coalesce(${segments.disqualifiers}, '') || ' ' || coalesce(${segments.notes}, '')`
const STATUS_ORDER = sql`case ${segments.status} when 'active' then 0 when 'testing' then 1 when 'paused' then 2 else 3 end`

function toViews(rows: Segment[]): SegmentView[] {
  if (!rows.length) return []
  const projectNames = new Map(db.select({ id: projects.id, name: projects.name }).from(projects).where(isNull(projects.deletedAt)).all().map(r => [r.id, r.name]))
  const pipelineNames = new Map(db.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).all().map(r => [r.id, r.name]))
  const companyCounts = new Map(db.select({ id: companies.segmentId, n: sql<number>`count(*)` }).from(companies).where(isNotNull(companies.segmentId)).groupBy(companies.segmentId).all().map(r => [r.id, r.n]))
  const contactCounts = new Map(db.select({ id: contacts.segmentId, n: sql<number>`count(*)` }).from(contacts).where(isNotNull(contacts.segmentId)).groupBy(contacts.segmentId).all().map(r => [r.id, r.n]))
  const oppCounts = new Map(db.select({ id: opportunities.segmentId, n: sql<number>`count(*)` }).from(opportunities).where(isNotNull(opportunities.segmentId)).groupBy(opportunities.segmentId).all().map(r => [r.id, r.n])), uses = usesOf(segments)

  return rows.map(s => ({
    ...s,
    ...uses.get(s.id)!,
    projectName: s.projectId ? projectNames.get(s.projectId) ?? null : null,
    pipelineName: s.pipelineId ? pipelineNames.get(s.pipelineId) ?? null : null,
    companyCount: companyCounts.get(s.id) ?? 0,
    contactCount: contactCounts.get(s.id) ?? 0,
    opportunityCount: oppCounts.get(s.id) ?? 0,
  }))
}

function assertLinks(input: Pick<SegmentInput, 'projectId' | 'pipelineId'>) {
  if (input.projectId) {
    const p = db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt))).get()
    if (!p) throw notFound('Project')
  }
  if (input.pipelineId) {
    const p = db.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.id, input.pipelineId)).get()
    if (!p) throw notFound('Pipeline')
  }
}

type Groups = { projectId?: string | null; segmentId?: string | null }
export function inGroups<T extends Groups>(input: T, before?: Groups, near: (string | null | undefined)[] = []): T {
  const { projectId, segmentId } = input
  if (before && projectId === undefined && segmentId === undefined) return input
  if (projectId && projectId !== before?.projectId && !db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()) throw notFound('Project')
  const projectOf = (id: string) => db.select({ id: projects.id }).from(segments).leftJoin(projects, and(eq(projects.id, segments.projectId), isNull(projects.deletedAt))).where(eq(segments.id, id)).get()
  const segment = segmentId ? projectOf(segmentId) : null
  if (segmentId && !segment) throw notFound('Segment')
  if (projectId !== undefined) {
    if (segment?.id && segment.id !== projectId) throw new AppError('That segment belongs to another project')
    const left = segmentId === undefined && before?.segmentId ? projectOf(before.segmentId)?.id : null
    return left && left !== projectId ? { ...input, segmentId: null } : input
  }
  if (segment?.id) return { ...input, projectId: segment.id }
  return before ? input : { ...input, projectId: chosenProject() ?? near.map(projectThere).find(Boolean) ?? null }
}
export const projectFor = ({ projectId, segmentId }: Groups) => inGroups({ projectId, segmentId }).projectId

export type SegmentQuery = {
  projectId?: string
  pipelineId?: string
  status?: Segment['status']
  includeIgnored?: boolean
  search?: string
}

export function listSegments(q: SegmentQuery = {}): SegmentView[] {
  const needle = q.search?.trim()
  const where = and(
    isNull(segments.deletedAt),
    q.projectId ? eq(segments.projectId, q.projectId) : undefined,
    q.pipelineId ? eq(segments.pipelineId, q.pipelineId) : undefined,
    q.status ? eq(segments.status, q.status) : q.includeIgnored ? undefined : ne(segments.status, 'ignored'),
    needle ? foundIn(HAYSTACK, needle) : undefined,
  )
  const rows = db.select().from(segments).where(where).orderBy(asc(STATUS_ORDER), inOrder(segments.name)).all()
  return toViews(rows)
}

export const segmentNames = () => db.select({ id: segments.id, name: segments.name, projectName: projects.name }).from(segments).leftJoin(projects, and(eq(projects.id, segments.projectId), isNull(projects.deletedAt))).where(isNull(segments.deletedAt)).orderBy(inOrder(segments.name)).all()

export function getSegment(id: string): SegmentView {
  const row = db.select().from(segments).where(and(eq(segments.id, id), isNull(segments.deletedAt))).get()
  if (!row) throw notFound('Segment')
  return toViews([row])[0]
}

export function createSegment(input: SegmentInput): SegmentView {
  const name = input.name?.trim()
  if (!name) throw new AppError('Segment needs a name')
  assertLinks(input)
  const slug = input.slug?.trim() ? slugify(input.slug, 'segment') : slugify(name, 'segment')
  const status = input.status ?? 'testing'
  const row = db.insert(segments).values({
    projectId: input.projectId ?? null,
    pipelineId: input.pipelineId ?? null,
    slug,
    name,
    status,
    ignoredReason: status === 'ignored' ? (input.ignoredReason?.trim() || null) : null,
    icpSummary: input.icpSummary?.trim() || null,
    disqualifiers: input.disqualifiers?.trim() || null,
    demandScore: input.demandScore ?? null,
    aeoScore: input.aeoScore ?? null,
    notes: input.notes?.trim() || null,
  }).returning().get()
  changed('segments', 'projects', 'me')
  return getSegment(row.id)
}

export function updateSegment(id: string, input: SegmentInput): SegmentView {
  const before = getSegment(id)
  assertLinks(input)
  const values: Partial<Segment> = {}
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new AppError('Segment needs a name')
    values.name = name
  }
  if (input.slug !== undefined) values.slug = slugify(input.slug, 'segment')
  if (input.projectId !== undefined) values.projectId = input.projectId ?? null
  if (input.pipelineId !== undefined) values.pipelineId = input.pipelineId ?? null
  if (input.status !== undefined) {
    values.status = input.status
    if (input.status !== 'ignored' && input.ignoredReason === undefined) values.ignoredReason = null
  }
  if (input.ignoredReason !== undefined) values.ignoredReason = input.ignoredReason?.trim() || null
  if (input.icpSummary !== undefined) values.icpSummary = input.icpSummary?.trim() || null
  if (input.disqualifiers !== undefined) values.disqualifiers = input.disqualifiers?.trim() || null
  if (input.demandScore !== undefined) values.demandScore = input.demandScore ?? null
  if (input.aeoScore !== undefined) values.aeoScore = input.aeoScore ?? null
  if (input.notes !== undefined) values.notes = input.notes?.trim() || null
  const moved = values.projectId && values.projectId !== before.projectId ? values.projectId : null
  if (moved) {
    const elsewhere = db.select({ id: projects.id }).from(projects).where(and(isNull(projects.deletedAt), ne(projects.id, moved), before.projectId ? ne(projects.id, before.projectId) : undefined))
    const n = [contacts, companies, opportunities].reduce((sum, table) => sum + db.select({ n: sql<number>`count(*)` }).from(table as typeof contacts).where(and(eq(table.segmentId, id), sql`${table === opportunities ? projectOfDeal : table.projectId} in ${elsewhere}`)).get()!.n, 0)
    if (n) throw new AppError(n === 1 ? '1 record in this segment belongs to another project. Move it or take it out of the segment first.' : `${n} records in this segment belong to another project. Move them or take them out of the segment first.`)
  }
  if (Object.keys(values).length) {
    db.transaction(tx => {
      tx.update(segments).set(values).where(eq(segments.id, id)).run()
      if (moved) for (const table of [contacts, companies, opportunities] as const) tx.update(table as typeof contacts).set({ projectId: moved }).where(eq(table.segmentId, id)).run()
    })
    changed('segments', 'projects', ...(moved ? ['contacts', 'companies', 'opportunities'] : []))
  }
  return getSegment(id)
}

export function setSegmentStatus(id: string, input: { status: Segment['status']; ignoredReason?: string | null }): SegmentView {
  const before = getSegment(id)
  const ignoredReason = input.status === 'ignored'
    ? (input.ignoredReason !== undefined ? input.ignoredReason?.trim() || null : before.ignoredReason)
    : null
  db.update(segments).set({ status: input.status, ignoredReason }).where(eq(segments.id, id)).run()
  changed('segments', 'projects')
  return getSegment(id)
}

function setAway(id: string, deletedAt: number | null) {
  const { changes } = db.update(segments).set({ deletedAt }).where(eq(segments.id, id)).run()
  if (!changes) throw notFound('Segment')
  changed('segments', 'projects', 'companies', 'contacts', 'opportunities', 'me')
}
export function deleteSegment(id: string): void { getSegment(id); setAway(id, Date.now()) }
export function bringBackSegment(id: string): SegmentView { setAway(id, null); return getSegment(id) }
