import { and, asc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { NO_PROJECT } from '../../shared/projects.ts'
import type { Me } from '../../shared/team.ts'
import type { Project, ProjectView } from '../../shared/types.ts'
import { companies, contacts, db, opportunities, pipelines, projects, segments, smartLists, workflows } from '../db/index.ts'
import { changed, currentActor, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getPref } from '../lib/settings.ts'
import { adder } from './assign.ts'
import { normalizeDomain } from './companies.ts'
import { foundIn, inOrder } from './search.ts'

export type ProjectInput = Partial<Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'>>

const HAYSTACK = sql`${projects.name} || ' ' || ${projects.slug} || ' ' || coalesce(${projects.domain}, '') || ' ' || coalesce(${projects.description}, '')`

export function slugify(text: string, fallback = 'project'): string {
  const base = text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return base || fallback
}

function uniqueSlug(base: string, selfId?: string): string {
  const exists = (s: string) => !!db.select({ id: projects.id }).from(projects).where(and(eq(projects.slug, s), selfId ? ne(projects.id, selfId) : undefined)).get()
  if (!exists(base)) return base
  for (let i = 2; i < 500; i++) {
    const candidate = `${base.slice(0, 58)}-${i}`
    if (!exists(candidate)) return candidate
  }
  return `${base.slice(0, 54)}-${Date.now().toString(36)}`
}

export const projectOfDeal = sql<string | null>`iif(${opportunities.contactId} is null, ${opportunities.projectId}, (select of_it.project_id from contacts of_it where of_it.id = ${opportunities.contactId}))`
export const companyIn = (projectId: string) => sql`(${companies.projectId} = ${projectId} or ${companies.id} in (select of_it.company_id from contacts of_it where of_it.project_id = ${projectId}))`
export const usesOf = (group: typeof projects | typeof segments) => new Map(db.all<{ id: string; workflowCount: number; listCount: number }>(sql`select ${group.id} id, (select count(*) from ${workflows} where instr(${workflows.draft}, ${group.id}) > 0) workflowCount, (select count(*) from ${smartLists} where instr(${smartLists.filters}, ${group.id}) > 0) listCount from ${group}`).map(r => [r.id, r]))

function toViews(rows: Project[]): ProjectView[] {
  if (!rows.length) return []
  const pipelineCounts = new Map(db.select({ id: pipelines.projectId, n: sql<number>`count(*)` }).from(pipelines).where(isNotNull(pipelines.projectId)).groupBy(pipelines.projectId).all().map(r => [r.id, r.n]))
  const segmentCounts = new Map(db.select({ id: segments.projectId, total: sql<number>`count(*)`, active: sql<number>`sum(case when ${segments.status} = 'active' then 1 else 0 end)` }).from(segments).where(and(isNotNull(segments.projectId), isNull(segments.deletedAt))).groupBy(segments.projectId).all().map(r => [r.id, r]))
  const companyCounts = new Map(db.all<{ id: string; n: number }>(sql`select project_id id, count(distinct company_id) n from (select project_id, id company_id from companies union all select project_id, company_id from contacts) where project_id is not null and company_id is not null group by 1`).map(r => [r.id, r.n]))
  const contactCounts = new Map(db.select({ id: contacts.projectId, n: sql<number>`count(*)` }).from(contacts).where(isNotNull(contacts.projectId)).groupBy(contacts.projectId).all().map(r => [r.id, r.n]))
  const oppCounts = new Map(db.all<{ id: string | null; n: number }>(sql`select ${projectOfDeal} id, count(*) n from ${opportunities} group by 1`).map(r => [r.id, r.n])), uses = usesOf(projects)

  return rows.map(p => {
    const s = segmentCounts.get(p.id)
    return {
      ...p,
      ...uses.get(p.id)!,
      pipelineCount: pipelineCounts.get(p.id) ?? 0,
      segmentCount: s?.total ?? 0,
      activeSegmentCount: s?.active ?? 0,
      companyCount: companyCounts.get(p.id) ?? 0,
      contactCount: contactCounts.get(p.id) ?? 0,
      opportunityCount: oppCounts.get(p.id) ?? 0,
    }
  })
}

export function groupsInUse(): Me['groups'] {
  const all = db.select({ id: projects.id, name: projects.name, status: projects.status }).from(projects).where(isNull(projects.deletedAt)).orderBy(inOrder(projects.name)).all()
  const some = !!db.select({ id: segments.id }).from(segments).where(isNull(segments.deletedAt)).limit(1).get()
  return all.length || some ? { projects: all.map(({ id, name, status }) => ({ id, name, ...(status === 'archived' && { archived: true as const }) })), segments: some } : undefined
}

export const projectThere = (id: string | null | undefined): string | null => (id && db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), ne(projects.status, 'archived'), isNull(projects.deletedAt))).get()?.id) || null
export function selectedProject(): string | null {
  const saved = getPref<string>('active_project')
  return saved === NO_PROJECT ? (db.select({ id: projects.id }).from(projects).where(and(ne(projects.status, 'archived'), isNull(projects.deletedAt))).limit(1).get() ? NO_PROJECT : null) : projectThere(saved)
}
export const asSelected = <T>(fn: () => T): T => { const project = selectedProject(); return project ? runAs({ ...currentActor(), looks: true, project }, fn) : fn() }
export function chosenProject(): string | null {
  const { actor, token, project } = currentActor()
  return projectThere(project) ?? (actor === 'me' && !token && adder() ? projectThere(getPref<string>('active_project')) : null)
}

export function listProjects(q: { status?: Project['status']; search?: string } = {}): ProjectView[] {
  const needle = q.search?.trim()
  const where = and(
    isNull(projects.deletedAt),
    q.status ? eq(projects.status, q.status) : undefined,
    needle ? foundIn(HAYSTACK, needle) : undefined,
  )
  const rows = db.select().from(projects).where(where).orderBy(asc(projects.status), inOrder(projects.name)).all()
  return toViews(rows)
}

export function getProject(id: string): ProjectView {
  const row = db.select().from(projects).where(and(eq(projects.id, id), isNull(projects.deletedAt))).get()
  if (!row) throw notFound('Project')
  return toViews([row])[0]
}

export function createProject(input: ProjectInput): ProjectView {
  const name = input.name?.trim()
  if (!name) throw new AppError('Project needs a name')
  const explicitSlug = input.slug?.trim() ? slugify(input.slug) : null
  if (explicitSlug) {
    const dup = db.select({ id: projects.id }).from(projects).where(eq(projects.slug, explicitSlug)).get()
    if (dup) throw new AppError(`A project with slug "${explicitSlug}" already exists`, { status: 409, code: 'duplicate' })
  }
  const slug = explicitSlug ?? uniqueSlug(slugify(name))
  const row = db.insert(projects).values({
    slug,
    name,
    domain: input.domain !== undefined ? normalizeDomain(input.domain) : null,
    description: input.description?.trim() || null,
    status: input.status ?? 'active',
  }).returning().get()
  changed('projects', 'me')
  return getProject(row.id)
}

export function updateProject(id: string, input: ProjectInput): ProjectView {
  const before = getProject(id)
  const values: Partial<Project> = {}
  if (input.name !== undefined) {
    const name = input.name.trim()
    if (!name) throw new AppError('Project needs a name')
    values.name = name
  }
  if (input.slug !== undefined) {
    const slug = slugify(input.slug)
    const dup = db.select({ id: projects.id }).from(projects).where(and(eq(projects.slug, slug), ne(projects.id, id))).get()
    if (dup) throw new AppError(`A project with slug "${slug}" already exists`, { status: 409, code: 'duplicate' })
    values.slug = slug
  }
  if (input.domain !== undefined) values.domain = normalizeDomain(input.domain)
  if (input.description !== undefined) values.description = input.description?.trim() || null
  if (input.status !== undefined) values.status = input.status
  if (Object.keys(values).length) {
    db.update(projects).set(values).where(eq(projects.id, id)).run()
    changed('projects', 'me', ...(values.name !== undefined && values.name !== before.name ? ['segments', 'pipelines'] : []))
  }
  return getProject(id)
}

function setAway(id: string, deletedAt: number | null) {
  const { changes } = db.update(projects).set({ deletedAt }).where(eq(projects.id, id)).run()
  if (!changes) throw notFound('Project')
  changed('projects', 'segments', 'pipelines', 'companies', 'contacts', 'opportunities', 'me')
}
export function deleteProject(id: string): void { getProject(id); setAway(id, Date.now()) }
export function bringBackProject(id: string): ProjectView { setAway(id, null); return getProject(id) }
