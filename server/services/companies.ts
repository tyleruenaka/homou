import { and, eq, getTableColumns, inArray, isNotNull, sql } from 'drizzle-orm'
import type { Company, CompanyView } from '../../shared/types.ts'
import { activities, companies, contacts, db, files, notes, opportunities, tasks, withDeleted } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { logActivity, logChanges } from './activity.ts'
import { adder, assign, tell } from './assign.ts'
import { team, whoseOnly } from './members.ts'
import { arrange, fold, foundIn, inOrder } from './search.ts'
import { companyIn } from './projects.ts'
import { inGroups } from './segments.ts'

export type CompanyInput = Partial<Omit<Company, 'id' | 'createdAt' | 'updatedAt'>>

/** People and open deals per company. A deal without a company of its own counts for the company of its contact. */
function toViews(rows: Company[]): CompanyView[] {
  const few = rows.length <= 500 ? inArray(contacts.companyId, rows.map(r => r.id)) : undefined
  const counts = new Map(db.select({ id: contacts.companyId, n: sql<number>`count(*)` }).from(contacts).where(few).groupBy(contacts.companyId).all().map(r => [r.id, r.n])), open = openValues()
  return rows.map(c => ({ ...c, contactCount: counts.get(c.id) ?? 0, openValueCents: open.get(c.id) ?? 0 }))
}
const openValues = () => new Map(db.select({ id: sql<string | null>`coalesce(${opportunities.companyId}, ${contacts.companyId})`, n: sql<number>`sum(${opportunities.valueCents})` }).from(opportunities).leftJoin(contacts, eq(contacts.id, opportunities.contactId)).where(eq(opportunities.status, 'open')).groupBy(sql`1`).all().map(r => [r.id, r.n]))
/** Only here because of a list of cold leads: everyone there is one, and there is no deal. */
const COLD = sql`exists (select 1 from ${contacts} where ${contacts.companyId} = ${companies.id}) and not exists (select 1 from ${contacts} where ${contacts.companyId} = ${companies.id} and ${contacts.type} <> 'cold')
  and ${companies.id} not in (select coalesce(${opportunities.companyId}, ${contacts.companyId}, '') from ${opportunities} left join ${contacts} on ${contacts.id} = ${opportunities.contactId})`
const HAYSTACK = sql`${companies.name} || ' ' || coalesce(${companies.website}, '') || ' ' || coalesce(${companies.industry}, '')`
const COLUMNS = getTableColumns(companies)

export type CompanyQuery = { search?: string; sort?: string; dir?: 'asc' | 'desc'; limit?: number; offset?: number; /** The ones that are only here because of cold leads. They are left out otherwise. */ cold?: boolean; who?: string; projectId?: string; segmentId?: string }
/** `cold` is how many such companies match too but were left out. */
export function queryCompanies(q: CompanyQuery = {}) {
  const needle = q.search?.trim(), where = and(needle ? foundIn(HAYSTACK, needle) : undefined, whoseOnly(companies.assignedId, q.who), q.projectId ? companyIn(q.projectId) : undefined, q.segmentId ? eq(companies.segmentId, q.segmentId) : undefined), sort = q.sort ?? 'name', custom = sort.startsWith('custom.')
  const value = sort === 'openValueCents' ? null : sort === 'contactCount' ? sql`(select count(*) from ${contacts} where ${contacts.companyId} = ${companies.id})` : custom ? sql`${companies.custom} -> ${`$."${sort.slice(7).replaceAll('"', '')}"`}` : COLUMNS[sort as keyof typeof COLUMNS] ?? null
  const open = sort === 'openValueCents' ? openValues() : null
  const all = db.all<{ id: string; cold: number; v?: any }>(sql`select ${companies.id} id, ${COLD} cold${value ? sql`, ${value} v` : sql``} from ${companies}${where ? sql` where ${where}` : sql``} order by ${inOrder(companies.name)}, ${companies}.rowid`)
  const rows = all.filter(r => !!r.cold === !!q.cold)
  // Nobody there or no open deal counts as blank, so those stay at the bottom.
  const whose = sort === 'assignedId' ? new Map(team().map(p => [p.id, p.name])) : null
  for (const r of rows) r.v = whose ? whose.get(r.v) : open ? open.get(r.id) || null : custom ? r.v && JSON.parse(r.v) : r.v || null
  const ids = arrange(rows, q.dir).map(r => r.id), offset = q.offset ?? 0
  return { total: ids.length, ids, rows: companiesById(ids.slice(offset, offset + (q.limit ?? 50))), cold: q.cold ? 0 : all.length - rows.length }
}
/** In the order asked for. */
function companiesById(ids: string[]) {
  const found = new Map(toViews(ids.length ? db.select().from(companies).where(inArray(companies.id, ids)).all() : []).map(c => [c.id, c]))
  return ids.map(id => found.get(id)).filter(c => c != null)
}
export function listCompanies(q: { search?: string; limit?: number; projectId?: string; segmentId?: string } = {}): CompanyView[] {
  const needle = q.search?.trim()
  const where = and(needle ? foundIn(HAYSTACK, needle) : undefined, q.projectId ? companyIn(q.projectId) : undefined, q.segmentId ? eq(companies.segmentId, q.segmentId) : undefined)
  return toViews(db.select().from(companies).where(where).orderBy(...(q.limit ? [COLD] : []), inOrder(companies.name)).limit(q.limit ?? -1).all())
}
export function getCompany(id: string): CompanyView {
  const row = findCompany(id)
  if (!row) throw notFound('Company')
  return toViews([row])[0]
}
export const normalizeDomain = (url: string | null | undefined): string | null => {
  const bare = url?.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0]?.replace(/\.+$/, '') ?? ''
  return bare || null
}
const SHARED_SITES = /(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com|threads\.net|linkedin\.com|twitter\.com|x\.com|tiktok\.com|youtube\.com|youtu\.be|pinterest\.com|whatsapp\.com|wa\.me|t\.me|linktr\.ee|beacons\.ai|google\.com|goo\.gl|g\.page|yelp\.com|nextdoor\.com|tripadvisor\.com|etsy\.com|ebay\.com|amazon\.com|github\.com|medium\.com|calendly\.com|gmail\.com|googlemail\.com|yahoo\.com|outlook\.com|hotmail\.com|live\.com|icloud\.com|aol\.com)$/
export const ownDomain = (url: string | null | undefined) => { const site = normalizeDomain(url); return site?.includes('.') && !SHARED_SITES.test(site) ? site : null }
const plainName = (name: string) => fold(name.trim().replace(/\s+/g, ' '))
export function findExistingCompanies(q: { name?: string; website?: string; domain?: string }): (CompanyView & { deleted?: true })[] {
  const name = q.name?.trim() && plainName(q.name), site = normalizeDomain(q.domain ?? q.website)
  if (!name && !site) return []
  const like = () => companiesById(db.all<{ id: string; name: string; domain: string | null; website: string | null }>(sql`select ${companies.id} id, fold(${companies.name}) name, ${companies.domain} domain, ${companies.website} website from ${companies}`).filter(c => (name && c.name === name) || (site && (c.domain === site || normalizeDomain(c.website) === site))).map(c => c.id).slice(0, 3))
  const here = like()
  return here.length ? here : withDeleted(like).map(c => ({ ...c, deleted: true as const }))
}
/** Just the company, without counting its people and deals. Mass messages look one up for every person. */
export const findCompany = (id: string | null | undefined): Company | null => (id ? db.select().from(companies).where(eq(companies.id, id)).get() ?? null : null)
function clean(input: CompanyInput) {
  const values = { ...input }
  if (input.name !== undefined && !input.name?.trim()) throw new AppError('Company needs a name')
  if (input.domain !== undefined) values.domain = normalizeDomain(input.domain)
  else if (input.website !== undefined) values.domain = ownDomain(input.website)
  if (input.email !== undefined) {
    values.email = normalizeEmail(input.email)
    if (values.email && !/^\S+@\S+$/.test(values.email)) throw new AppError(`"${input.email}" is not a valid email address`)
  }
  if (input.phone !== undefined) values.phone = normalizePhone(input.phone) ?? (input.phone || null)
  return values
}
export function addCompany(input: CompanyInput): Company {
  if (!input.name) throw new AppError('Company needs a name')
  const { actor, by } = currentActor(), row = db.insert(companies).values({ assignedId: adder(), ...inGroups(clean(input)), name: input.name.trim() }).returning().get()
  logActivity({ type: 'company_created', title: 'Company added', companyId: row.id })
  if (row.assignedId && row.assignedId !== by && actor === 'me') tell(row.assignedId, [{ what: 'companies', id: row.id, contactId: null }])
  changed('companies', ...(row.projectId ? ['projects'] : []), ...(row.segmentId ? ['segments'] : []))
  return row
}
export const createCompany = (input: CompanyInput) => getCompany(addCompany(input).id)
type Known = { id: string; name: string; site: string | null }
const letters = (name: string) => plainName(name).replace(/[^\p{L}\p{N}]/gu, '')
const sameFirm = (a: string, b: string) => { const [x, y] = [letters(a), letters(b)]; return x.includes(y) || y.includes(x) }
export function knownCompanies() {
  const names = new Map<string, Known[]>(), sites = new Map<string, Known[]>()
  const put = (map: typeof names, key: string, c: Known) => map.set(key, [...(map.get(key) ?? []).filter(k => k.id !== c.id), c])
  const learn = ({ id, name, domain, website }: Pick<Company, 'id' | 'name' | 'domain' | 'website'>) => { const c = { id, name, site: ownDomain(domain) ?? ownDomain(website) }; put(names, plainName(name), c); if (c.site) put(sites, c.site, c) }
  for (const c of db.select({ id: companies.id, name: companies.name, domain: companies.domain, website: companies.website }).from(companies).all()) learn(c)
  const find = (name: string, site: string | null): Known[] => { const named = names.get(plainName(name)) ?? []; return [...(site ? named.filter(c => c.site === site) : []), ...named, ...(site ? sites.get(site) ?? [] : []).filter(c => sameFirm(c.name, name))] }
  return { learn, find }
}
/** What the timeline tells about, under the names contacts use for the same things. */
const details = (c: Company) => ({ ...c.custom, name: c.name, website: c.website, phone: c.phone, email: c.email, industry: c.industry, description: c.description, address1: c.address1, city: c.city, state: c.state, postal_code: c.postalCode, country: c.country })
export function updateCompany(id: string, input: CompanyInput) { changeCompany(id, input); return getCompany(id) }
export function changeCompany(id: string, { assignedId, ...input }: CompanyInput) {
  const before = findCompany(id)
  if (!before) throw notFound('Company')
  const values = inGroups(clean(input), before)
  if (input.custom) values.custom = Object.fromEntries(Object.entries({ ...before.custom, ...input.custom }).filter(([, v]) => v != null && v !== ''))
  if (Object.keys(values).length) db.update(companies).set(values).where(eq(companies.id, id)).run()
  if (assignedId !== undefined) assign({ what: 'companies', ids: [id], to: assignedId ? { kind: 'member', id: assignedId } : { kind: 'nobody' } })
  const after = findCompany(id)!
  logChanges({ type: 'company_updated', title: 'Company updated', companyId: id }, details(before), details(after))
  changed('companies', 'contacts', ...(values.name !== undefined && values.name !== before.name ? ['conversations', 'opportunities', 'tasks'] : []), ...(after.projectId !== before.projectId ? ['projects'] : []), ...(after.segmentId !== before.segmentId ? ['segments'] : []))
  return after
}
/** For good. Whatever deletes a company uses deleteCompany in trash.ts instead. */
export function eraseCompany(id: string) {
  db.transaction(tx => {
    // What is also about one of its people stays with them.
    for (const table of [activities, notes, tasks, files] as const) tx.update(table as typeof notes).set({ companyId: null }).where(and(eq((table as typeof notes).companyId, id), isNotNull((table as typeof notes).contactId))).run()
    tx.delete(companies).where(eq(companies.id, id)).run()
  })
  changed('trash', 'companies', 'contacts', 'conversations', 'opportunities', 'tasks', 'notes', 'files')
}
export function companyRecord(c: Company) {
  return { assigned_id: c.assignedId, ...c.custom, id: c.id, name: c.name, website: c.website, phone: c.phone, email: c.email, industry: c.industry, city: c.city, state: c.state, created_at: c.createdAt } as Record<string, any>
}
