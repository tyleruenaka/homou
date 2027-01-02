import { and, eq, getTableColumns, inArray, isNotNull, like, ne, or, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { POSITIVE } from '../../shared/campaigns.ts'
import type { ConditionGroup, Contact, ContactView, Conversation, Dnd, Tag } from '../../shared/types.ts'
import { matches } from '../../shared/conditions.ts'
import { byName } from '../../shared/words.ts'
import { triggerDef } from '../../shared/workflows.ts'
import { activities, appointments, companies, contacts, contactTags, conversations, db, emailSends, files, formAnswers, forgotten, messages, calls, notes, opportunities, projects, segments, settings, silenced, tags, tasks, aiRuns, approvals, withDeleted, workflowPeople, workflowRuns, seesAll, contactFollowers } from '../db/index.ts'
import { ai } from '../lib/ai-hooks.ts'
import { changed, currentActor, emit, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { byHundreds } from '../lib/parts.ts'
import { normalizeEmail, normalizePhone, formatPhone } from '../lib/phone.ts'
import { finish, GOING } from '../workflows/runs.ts'
import { logActivity, logChanges, logMany, notify } from './activity.ts'
import { adder, assign, follow, letFollowersGo, tell } from './assign.ts'
import { refreshAiCallConsent, refreshConsent } from './consent.ts'
import { keepAddresses } from './email-log.ts'
import { moveLock } from './locks.ts'
import { forMe, nameOf, personForNew, team, whoseOnly } from './members.ts'
import { letGo } from './opportunities.ts'
import { chosenProject } from './projects.ts'
import { arrange, foundIn, inOrder } from './search.ts'
import { inGroups, projectFor } from './segments.ts'
import { addTag, removeTag } from './tags.ts'
import { bringBack } from './trash.ts'

export type ContactInput = Partial<Omit<Contact, 'id' | 'createdAt' | 'updatedAt' | 'brief' | 'lastActivityAt'>> & { name?: string; companyName?: string; tags?: string[] }

const fullName = (c: Contact) => `${c.firstName} ${c.lastName}`.trim() || c.email || formatPhone(c.phone) || 'Unnamed'

function toViews(rows: { contact: Contact; companyName: string | null }[]): ContactView[] {
  const byContact = new Map<string, Tag[]>()
  const ids = rows.map(r => r.contact.id)
  const tagRows = ids.length > 500 || !ids.length
    ? db.select({ contactId: contactTags.contactId, tag: tags }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).orderBy(inOrder(tags.name)).all()
    : db.select({ contactId: contactTags.contactId, tag: tags }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(inArray(contactTags.contactId, ids)).orderBy(inOrder(tags.name)).all()
  for (const { contactId, tag } of tagRows) byContact.set(contactId, [...(byContact.get(contactId) ?? []), tag])
  // A company that is deleted, and may come back, is not theirs right now.
  return rows.map(r => ({ ...r.contact, companyId: r.companyName == null ? null : r.contact.companyId, name: fullName(r.contact), companyName: r.companyName, tags: byContact.get(r.contact.id) ?? [] }))
}
const base = () => db.select({ contact: contacts, companyName: companies.name }).from(contacts).leftJoin(companies, eq(companies.id, contacts.companyId))

export function getContact(id: string): ContactView {
  const row = base().where(eq(contacts.id, id)).get()
  if (!row) throw notFound('Contact')
  return toViews([row])[0]
}
export const findContact = (id: string | null | undefined) => (id ? toViews(base().where(eq(contacts.id, id)).all())[0] ?? null : null)
export const contactsById = (ids: string[]) => new Map(toViews(ids.length ? base().where(inArray(contacts.id, ids)).all() : []).map(c => [c.id, c]))
export const allContacts = () => toViews(base().all())

/** Everything filters and merge tags can read about a contact, under GHL's names. */
export function contactRecord(c: ContactView, stats?: Stats) {
  const conv = stats ?? contactStats([c.id]).get(c.id)
  return {
    assigned_id: c.assignedId, follower_ids: conv?.followerIds ?? [], ...c.custom,
    id: c.id, name: c.name, first_name: c.firstName, last_name: c.lastName, email: c.email, phone: formatPhone(c.phone), phone_raw: c.phone,
    company_name: c.companyName, job_title: c.jobTitle, type: c.type, source: c.source, website: c.website,
    address1: c.address1, city: c.city, state: c.state, postal_code: c.postalCode, country: c.country,
    full_address: [c.address1, c.city, [c.state, c.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    timezone: c.timezone, date_of_birth: c.dateOfBirth, tags: c.tags.map(t => t.name), tag_ids: c.tags.map(t => t.id),
    dnd_sms: !!(c.dnd.all || c.dnd.sms), dnd_email: !!(c.dnd.all || c.dnd.email), dnd_call: !!(c.dnd.all || c.dnd.call),
    created_at: c.createdAt, last_activity_at: c.lastActivityAt,
    last_inbound_at: conv?.lastInboundAt ?? null, last_outbound_at: conv?.lastOutboundAt ?? null, open_opportunities: conv?.openOpportunities ?? 0,
  } as Record<string, any>
}
type Stats = { lastInboundAt: number | null; lastOutboundAt: number | null; openOpportunities: number; followerIds?: string[] }
export const NO_STATS: Stats = { lastInboundAt: null, lastOutboundAt: null, openOpportunities: 0 }
export function contactStats(ids?: string[]) {
  const out = new Map<string, Stats>()
  const get = (id: string) => out.get(id) ?? out.set(id, { ...NO_STATS }).get(id)!
  const few = ids && ids.length <= 500
  for (const r of db.select({ id: conversations.contactId, i: conversations.lastInboundAt, o: conversations.lastOutboundAt }).from(conversations).where(few ? inArray(conversations.contactId, ids) : undefined).all()) Object.assign(get(r.id), { lastInboundAt: r.i, lastOutboundAt: r.o })
  for (const r of db.select({ id: opportunities.contactId, n: sql<number>`count(*)` }).from(opportunities).where(sql`${opportunities.status} = 'open'${few ? sql` and ${inArray(opportunities.contactId, ids)}` : sql``}`).groupBy(opportunities.contactId).all()) if (r.id) get(r.id).openOpportunities = r.n
  for (const r of db.select({ id: contactFollowers.contactId, who: contactFollowers.memberId }).from(contactFollowers).where(few ? inArray(contactFollowers.contactId, ids) : undefined).all()) { const s = get(r.id); s.followerIds = [...s.followerIds ?? [], r.who] }
  return out
}

// ---- Lists ----

const NAME = sql`coalesce(nullif(trim(${contacts.firstName} || ' ' || ${contacts.lastName}), ''), nullif(${contacts.email}, ''), phone_text(${contacts.phone}), 'Unnamed')`
const more = (column: typeof contacts.additionalEmails) => sql`(case ${column} when '[]' then '' else (select group_concat(value, ' ') from json_each(${column})) end)`
const HAYSTACK = sql`${NAME} || ' ' || coalesce(${contacts.email}, '') || ' ' || ${more(contacts.additionalEmails)} || ' ' || coalesce(${companies.name}, '')`
/** One of your own fields, as JSON, because it can be anything. */
const own = (key: string) => (key.includes('"') ? sql`(select json_quote(value) from json_each(${contacts.custom}) where key = ${key})` : sql`${contacts.custom} -> ${`$."${key}"`}`)
const parse = (v: any) => (v == null ? null : JSON.parse(v))
const yes = (v: unknown) => v === 1
const blocked = (channel: string) => ({ at: sql`coalesce(json_extract(${contacts.dnd}, '$.all') or json_extract(${contacts.dnd}, ${`$.${channel}`}), 0)`, read: yes })
/** Where a filter finds what contactRecord calls these. Reading only that keeps a list of tens of thousands quick. A name that is not here is one of your own fields. */
const FILTERED: Record<string, { at: SQL | SQLiteColumn; read?: (v: unknown) => unknown }> = {
  id: { at: contacts.id }, assigned_id: { at: contacts.assignedId }, name: { at: NAME }, first_name: { at: contacts.firstName }, last_name: { at: contacts.lastName }, email: { at: contacts.email },
  // Filters compare digits, so the way it is shown makes no difference.
  phone: { at: contacts.phone }, phone_raw: { at: contacts.phone }, company_name: { at: companies.name }, job_title: { at: contacts.jobTitle }, type: { at: contacts.type }, source: { at: contacts.source }, website: { at: contacts.website },
  address1: { at: contacts.address1 }, city: { at: contacts.city }, state: { at: contacts.state }, postal_code: { at: contacts.postalCode }, country: { at: contacts.country },
  full_address: { at: sql`concat_ws(', ', nullif(${contacts.address1}, ''), nullif(${contacts.city}, ''), nullif(concat_ws(' ', nullif(${contacts.state}, ''), nullif(${contacts.postalCode}, '')), ''))` },
  timezone: { at: contacts.timezone }, date_of_birth: { at: contacts.dateOfBirth }, dnd_sms: blocked('sms'), dnd_email: blocked('email'), dnd_call: blocked('call'), created_at: { at: contacts.createdAt }, last_activity_at: { at: contacts.lastActivityAt },
  last_inbound_at: { at: sql`(select ${conversations.lastInboundAt} from ${conversations} where ${conversations.contactId} = ${contacts.id})` }, last_outbound_at: { at: sql`(select ${conversations.lastOutboundAt} from ${conversations} where ${conversations.contactId} = ${contacts.id})` },
  follower_ids: { at: sql`(select json_group_array(member_id) from ${contactFollowers} where ${contactFollowers.contactId} = ${contacts.id})`, read: v => JSON.parse(v as string) },
  project_id: { at: sql`(select id from ${projects} where id = ${contacts.projectId} and deleted_at is null)` }, segment_id: { at: sql`(select id from ${segments} where id = ${contacts.segmentId} and deleted_at is null)` },
  open_opportunities: { at: sql`(select count(*) from ${opportunities} where ${opportunities.contactId} = ${contacts.id} and ${opportunities.status} = 'open')` },
}
const COLUMNS = getTableColumns(contacts)

/** Tag ids or names per person, all at once. */
function tagsByContact<K extends 'id' | 'name'>(what: K, byName = false) {
  const out = new Map<string, string[]>()
  for (const r of db.all<{ c: string; t: string }>(sql`select ${contactTags.contactId} c, ${tags[what]} t from ${contactTags} join ${tags} on ${tags.id} = ${contactTags.tagId}${byName ? sql` order by ${inOrder(tags.name)}` : sql``}`)) { const list = out.get(r.c); if (list) list.push(r.t); else out.set(r.c, [r.t]) }
  return out
}

export type ContactQuery = {
  search?: string; filters?: ConditionGroup; sort?: string; dir?: 'asc' | 'desc'; limit?: number; offset?: number; companyId?: string; projectId?: string; segmentId?: string; /** Whose: see `whose` in shared/inputs.ts. */ who?: string
  /** People who are only here because an automation writes to them. They are left out, unless the filters ask about the type or it is about one company. `last` lists them after everyone else. */
  cold?: 'only' | 'last'
}
/** `cold` is how many cold leads match too but were left out. */
export function listContacts(q: ContactQuery = {}) {
  const filters = forMe(q.filters), conditions = filters?.conditions ?? [], paths = [...new Set(conditions.map(c => c.field))].map(f => f.split('.'))
  const cold = q.cold ?? (q.companyId ? 'last' : paths.some(([on, key]) => on === 'contact' && key === 'type') ? 'with' : 'out')
  const keys = [...new Set(paths.filter(([on, key]) => on === 'contact' && key).map(([, key]) => key))], read = keys.filter(k => k !== 'tag_ids' && k !== 'tags')
  const needle = q.search?.trim(), digits = needle && !/\p{L}/u.test(needle) ? needle.replace(/\D/g, '') : ''
  const newest = !q.sort || (q.sort === 'createdAt' && q.dir === 'desc')
  const sortBy = newest || q.sort === 'tags' ? null : q.sort === 'name' ? NAME : q.sort === 'companyName' ? sql`${companies.name}` : q.sort!.startsWith('custom.') ? own(q.sort!.slice(7)) : COLUMNS[q.sort as keyof typeof COLUMNS] ?? null
  const where = and(
    q.companyId ? eq(contacts.companyId, q.companyId) : undefined, q.projectId ? eq(contacts.projectId, q.projectId) : undefined, q.segmentId ? eq(contacts.segmentId, q.segmentId) : undefined, whoseOnly(contacts.assignedId, q.who), cold === 'only' ? eq(contacts.type, 'cold') : undefined,
    needle ? or(foundIn(HAYSTACK, needle), digits.length >= 3 ? sql`instr(coalesce(${contacts.phone}, '') || ' ' || ${contacts.additionalPhones}, ${digits}) > 0` : undefined) : undefined,
  )
  // Only what is asked about is read here. The rows on screen are looked up in full afterwards.
  let rows = db.all<Record<string, any>>(sql`select ${contacts.id} id, ${contacts.createdAt} made, ${contacts}.rowid nr, ${contacts.type} = 'cold' cold${sortBy ? sql`, ${sortBy} v` : sql``}${sql.join(read.map((k, i) => sql`, ${FILTERED[k]?.at ?? own(k)} ${sql.raw(`f${i}`)}`))}
    from ${contacts}${needle || read.length || q.sort === 'companyName' ? sql` left join ${companies} on ${companies.id} = ${contacts.companyId}` : sql``}${where ? sql` where ${where}` : sql``}`).sort((a, b) => b.made - a.made || a.nr - b.nr)
  if (conditions.length) {
    const ids = keys.includes('tag_ids') ? tagsByContact('id') : null, names = keys.includes('tags') ? tagsByContact('name', true) : null
    rows = rows.filter(r => {
      const contact: Record<string, unknown> = {}
      read.forEach((k, i) => { const f = FILTERED[k]; contact[k] = f ? f.read ? f.read(r[`f${i}`]) : r[`f${i}`] : parse(r[`f${i}`]) })
      if (ids) contact.tag_ids = ids.get(r.id) ?? []
      if (names) contact.tags = names.get(r.id) ?? []
      return matches({ contact }, filters)
    })
  }
  const all = rows.length
  if (cold === 'out') rows = rows.filter(r => !r.cold)
  const left = all - rows.length
  if (q.sort && !newest) {
    const names = q.sort === 'tags' ? tagsByContact('name') : null, custom = q.sort.startsWith('custom.'), whose = q.sort === 'assignedId' ? new Map(team().map(p => [p.id, p.name])) : null
    if (whose) for (const r of rows) r.v = whose.get(r.v)
    if (names || custom) for (const r of rows) r.v = names ? names.get(r.id)?.sort(byName).join(', ') : parse(r.v)
    rows = arrange(rows, q.dir)
  }
  if (cold === 'last') rows = [...rows.filter(r => !r.cold), ...rows.filter(r => r.cold)]
  const ids = rows.map(r => r.id as string), offset = q.offset ?? 0, page = ids.slice(offset, offset + (q.limit ?? 50)), views = contactsById(page)
  return { total: ids.length, ids, rows: page.map(id => views.get(id)!), cold: left }
}
export const countCold = () => db.select({ n: sql<number>`count(*)` }).from(contacts).where(eq(contacts.type, 'cold')).get()!.n

type Address = { email?: string | null; phone?: string | null }
function idsAt(address: Address) {
  const email = normalizeEmail(address.email), phone = normalizePhone(address.phone)
  if (!email && !phone) return null
  const [first, more, typed] = email ? [contacts.email, contacts.additionalEmails, email] : [contacts.phone, contacts.additionalPhones, phone]
  // In two halves, so that both find their index. Together they read everybody, for each message that comes in.
  return db.select({ id: contacts.id }).from(contacts).where(sql`${contacts.id} in (select id from ${contacts} where ${first} = ${typed} union all select id from ${contacts} where ${more} <> '[]' and exists (select 1 from json_each(${more}) where value = ${typed}))`)
}
export const findByAddress = (address: Address): ContactView | null => findContact(idsAt(address)?.get()?.id)
/** Everybody who has this address, also who was deleted. A family shares a number, and somebody can be here twice until one of them is deleted. What any of them asked for counts for all. */
export const everybodyAt = (address: Address): ContactView[] => withDeleted(() => [...contactsById(idsAt(address)?.all().map(c => c.id) ?? []).values()])

/** Every number that somebody who wants no calls or no texts can be reached at, also somebody who was deleted. The wish belongs to the phone, whoever else is written down with it. */
export function silentNumbers(channel: 'sms' | 'call'): Set<string> {
  const no = withDeleted(() => db.select({ phone: contacts.phone, more: contacts.additionalPhones }).from(contacts).where(sql`json_extract(${contacts.dnd}, '$.all') or json_extract(${contacts.dnd}, ${`$.${channel}`})`).all())
  return new Set(no.flatMap(c => [c.phone, ...c.more]).filter(p => p != null))
}

/** People who may already be this person: the same email or phone, or exactly the same full name. `deleted`: they can be brought back instead of adding them again. */
export function findExisting(q: { email?: string; phone?: string; name?: string }) {
  const out = new Map<string, { contact: ContactView; match: 'email' | 'phone' | 'name'; deleted?: true }>()
  for (const match of ['email', 'phone'] as const) { const at = { [match]: q[match] }, here = q[match] ? findByAddress(at) : null, c = here ?? (q[match] ? withDeleted(() => findByAddress(at)) : null); if (c && !out.has(c.id)) out.set(c.id, { contact: c, match, ...(!here && { deleted: true }) }) }
  const name = q.name?.trim().replace(/\s+/g, ' ')
  if (name?.includes(' ')) for (const contact of toViews(base().where(sql`lower(${contacts.firstName} || ' ' || ${contacts.lastName}) = lower(${name})`).limit(3).all())) if (!out.has(contact.id)) out.set(contact.id, { contact, match: 'name' })
  return [...out.values()]
}

export function clean(input: ContactInput) {
  const { name, companyName, tags: _tags, ...rest } = input
  const values: Partial<Contact> = { ...rest }
  if (name !== undefined && input.firstName === undefined && input.lastName === undefined) {
    const [first = '', ...others] = name.trim().split(/\s+/)
    Object.assign(values, { firstName: first, lastName: others.join(' ') })
  }
  if (input.email !== undefined) {
    values.email = normalizeEmail(input.email)
    if (values.email && !/^\S+@\S+$/.test(values.email)) throw new AppError(`"${input.email}" is not a valid email address`)
  }
  if (input.phone !== undefined) {
    values.phone = normalizePhone(input.phone)
    if (input.phone && !values.phone) throw new AppError(`"${input.phone}" is not a valid phone number`)
  }
  const extras = (given: string[], normal: (v: string) => string | null, what: string) => [...new Set(given.map(v => { const n = normal(v); if (!n) throw new AppError(`"${v}" is not a valid ${what}`); return n }))]
  if (input.additionalEmails) values.additionalEmails = extras(input.additionalEmails, v => (/^\S+@\S+$/.test(v.trim()) ? normalizeEmail(v) : null), 'email address')
  if (input.additionalPhones) values.additionalPhones = extras(input.additionalPhones, normalizePhone, 'phone number')
  if (companyName !== undefined) values.companyId = companyName.trim() ? findOrCreateCompany(companyName.trim(), undefined, projectFor(input)) : null
  if (values.custom) { const { text_consent: _, ai_call_consent: __, ...custom } = values.custom; values.custom = custom }
  for (const [k, v] of Object.entries(values)) if (v === '' && k !== 'firstName' && k !== 'lastName') (values as any)[k] = null
  return values
}
/** No address is there twice. When the main one is taken off, the next one moves up, so somebody with a second address can still be written to. */
function lineUp(values: Partial<Contact>, before?: Contact) {
  for (const [main, more] of [['email', 'additionalEmails'], ['phone', 'additionalPhones']] as const) {
    if (values[main] === undefined && values[more] === undefined) continue
    const [first = null, ...rest] = new Set([values[main] === undefined ? before?.[main] : values[main], ...(values[more] ?? before?.[more] ?? [])].filter(a => a != null))
    Object.assign(values, { [main]: first, [more]: rest })
  }
  return values
}
export function findOrCreateCompany(name: string, assignedId = currentActor().depth < 99 ? adder() : null, projectId = chosenProject()) {
  const find = () => db.select({ id: companies.id, assignedId: companies.assignedId }).from(companies).where(sql`lower(${companies.name}) = lower(${name})`).all(), all = find(), seen = (rows: typeof all) => rows.find(c => seesAll([c.id])), here = seen(all), found = here ?? seen(withDeleted(find))
  // One that was deleted comes back, or there would be two of them as soon as somebody brings it back.
  if (found && !here) bringBack([found.id])
  if (found) return found.id
  const { by, depth } = currentActor(), [hidden] = all
  // A link to one they do not see would show it to them, and a word about it would give it away. So they get one of their own, and whoever has the other one can put the two together.
  if (hidden && depth < 99) notify(`${nameOf(by)} added a second "${name}"`, { to: hidden.assignedId ? [hidden.assignedId] : undefined, body: 'They do not see the one that is here already. Look whether the two belong together.', link: `/companies/${hidden.id}` })
  changed('companies')
  return db.insert(companies).values({ name, assignedId, projectId }).returning({ id: companies.id }).get().id
}
function assertUnique(emails: (string | null | undefined)[], phones: (string | null | undefined)[], selfId?: string) {
  for (const address of [...emails.map(email => ({ email })), ...phones.map(phone => ({ phone }))]) {
    const what = 'email' in address ? 'email' : 'phone number', other = findByAddress(address)
    // Not even a name, or typing an address would be enough to find out who has it.
    if (other && other.id !== selfId && !seesAll([other.id])) throw new AppError(other.assignedId ? `That ${what} is in the CRM already, with ${nameOf(other.assignedId)}. Ask them or an admin.` : `That ${what} is in the CRM already, but not with you. Ask an admin.`, { status: 409, code: 'taken' })
    if (other && other.id !== selfId) throw new AppError(`${other.name} already has that ${what}`, { status: 409, code: 'duplicate', data: { contactId: other.id } })
    // Two of them would be left once the old one is brought back.
    const gone = other ? null : withDeleted(() => findByAddress(address))
    if (gone && !seesAll([gone.id])) throw new AppError(`Somebody with that ${what} was deleted. Ask an admin to bring them back.`, { status: 409, code: 'taken' })
    if (gone) throw new AppError(`${gone.name} has that ${what} and was deleted. Bring them back, with everything you had about them. It is under Settings, Data`, { status: 409, code: 'deleted', data: { contactId: gone.id, name: gone.name, what } })
  }
}

/** What someone typed to find a person, as the start of a new one. */
export const typedPerson = (text: string): ContactInput => (text.includes('@') ? { email: text } : /^[\d\s()+.-]{7,}$/.test(text) ? { phone: text } : { name: text })
/** Whose somebody new is. Whoever adds them has them, and for the rest it says so under Settings, Team. `direct`: the teammate whose own number or mailbox they used. */
const whoseNew = (direct?: string | null) => adder() ?? personForNew(direct)
/** `direct`: the teammate whose own number or mailbox they used, when they got in touch. */
export function createContact(input: ContactInput, direct?: string | null): ContactView {
  const values = lineUp(clean(input))
  if (!values.firstName && !values.lastName && !values.email && !values.phone) throw new AppError('Add a name, email or phone number')
  assertUnique([values.email, ...(values.additionalEmails ?? [])], [values.phone, ...(values.additionalPhones ?? [])])
  return db.transaction(() => {
    const id = insertContact(values, input.tags, direct), { actor, by } = currentActor()
    if (values.assignedId && values.assignedId !== by && actor === 'me') tell(values.assignedId, [{ what: 'contacts', id, contactId: id }])
    return getContact(id)
  })
}
/** What somebody asked for before they were deleted for good, by the addresses they had. It still counts when they are brought in again. */
export function askedBefore(addresses: (string | null | undefined)[]): Dnd | null {
  const asked = db.select({ dnd: silenced.dnd }).from(silenced).where(sql`${silenced.address} in (select value from json_each(${JSON.stringify(addresses.filter(a => a))}))`).all()
  return asked.length ? Object.assign({}, ...asked.map(a => a.dnd)) : null
}
const addressesOf = (c: Partial<Contact>) => [c.email, ...(c.additionalEmails ?? []), c.phone, ...(c.additionalPhones ?? [])]
const ASKED = 'They had asked for this before you deleted them, and it still counts'
/** For callers that already cleaned the values and checked for duplicates. */
export function insertContact(values: Partial<Contact>, tagNames: string[] = [], direct?: string | null) {
  const asked = askedBefore(addressesOf(values))
  const row = db.insert(contacts).values({ ...inGroups(values), assignedId: values.assignedId === undefined ? whoseNew(direct) : values.assignedId, ...(asked && { dnd: { ...values.dnd, ...asked } }), lastActivityAt: Date.now() }).returning().get()
  logActivity({ type: 'contact_created', title: 'Contact added', contactId: row.id, meta: { source: row.source } })
  if (asked) logActivity({ type: 'dnd', title: ASKED, contactId: row.id, meta: { dnd: row.dnd } })
  for (const t of tagNames) addTag(row.id, t)
  emit('contact.created', { contactId: row.id, data: {} })
  changed('contacts', ...(row.companyId ? ['companies'] : []), ...(row.projectId ? ['projects'] : []), ...(row.segmentId ? ['segments'] : []))
  return row.id
}

/**
 * Many new people from a file, for callers that already cleaned the values and checked for duplicates. The same lines in the timeline as one by one, many times quicker.
 * Nothing is announced: nobody has a workflow going yet, and a file never starts one.
 */
export function insertContacts(people: { id: string; values: Partial<Contact>; tags: Tag[] }[]) {
  const silent = people.flatMap(p => { const asked = askedBefore(addressesOf(p.values)); if (!asked) return []; p.values = { ...p.values, dnd: { ...p.values.dnd, ...asked } }; return [p] })
  const now = Date.now(), projectId = chosenProject(), pairs = people.flatMap(p => [...new Map(p.tags.map(t => [t.id, t])).values()].map(tag => ({ contactId: p.id, tag })))
  byHundreds(people, some => db.insert(contacts).values(some.map(p => ({ ...(p.values.projectId || p.values.segmentId ? inGroups(p.values) : { projectId, ...p.values }), id: p.id, lastActivityAt: now }))).run())
  byHundreds(pairs, some => db.insert(contactTags).values(some.map(p => ({ contactId: p.contactId, tagId: p.tag.id }))).run())
  logMany([
    ...people.map(p => ({ type: 'contact_created', title: 'Contact added', contactId: p.id, meta: { source: p.values.source ?? null } })),
    ...silent.map(p => ({ type: 'dnd', title: ASKED, contactId: p.id, meta: { dnd: p.values.dnd } })),
    ...pairs.map(p => ({ type: 'tag_added', title: `Tag added: ${p.tag.name}`, contactId: p.contactId, meta: { tagId: p.tag.id } })),
  ])
  if (people.length) changed('contacts', 'companies', 'tags')
}

/** Everything besides contacts and conversations that shows people by name. */
const NAMED_IN = ['opportunities', 'tasks', 'appointments', 'calls', 'activities', 'approvals', 'ai-runs', 'workflow-runs']
const DND_WORDS = { sms: 'texts', email: 'emails', call: 'calls' }
function dndTitle(was: Record<string, any>, now: Record<string, any>) {
  const turned = (on: boolean) => Object.entries(DND_WORDS).filter(([k]) => was[`dnd_${k}`] !== on && now[`dnd_${k}`] === on).map(([, word]) => word).join(', ').replace(/, (\w+)$/, ' and $1')
  const off = turned(true), back = turned(false)
  const text = [off && `${off} turned off`, back && `${back} turned back on`].filter(Boolean).join(', ')
  return text[0].toUpperCase() + text.slice(1)
}
/** `dndReason` is what the timeline says when do not disturb changes. Without it, it says what was turned off or on. */
export function updateContact(id: string, { assignedId, ...input }: ContactInput, dndReason?: string): ContactView {
  const before = getContact(id)
  const values = lineUp(inGroups(clean(input), before), before)
  if (values.custom) {
    values.custom = { ...before.custom, ...values.custom }
    for (const [k, v] of Object.entries(values.custom)) if (v == null || v === '') delete values.custom[k]
  }
  const added = (now: (string | null | undefined)[], was: (string | null)[]) => now.filter(v => !was.includes(v ?? null))
  const emails = added([values.email, ...(values.additionalEmails ?? [])], [before.email, ...before.additionalEmails]), phones = added([values.phone, ...(values.additionalPhones ?? [])], [before.phone, ...before.additionalPhones])
  assertUnique(emails, phones, id)
  const asked = askedBefore([...emails, ...phones])
  if (asked) values.dnd = { ...before.dnd, ...values.dnd, ...asked }
  // What was known about the old address says nothing about a new one.
  if (values.email !== undefined && values.email !== before.email && values.emailStatus === undefined) values.emailStatus = null
  if (Object.keys(values).length) db.update(contacts).set(values).where(eq(contacts.id, id)).run()
  if (input.tags) {
    const wanted = new Set(input.tags)
    for (const t of before.tags) if (!wanted.has(t.id) && !wanted.has(t.name)) removeTag(id, t.id)
    for (const t of wanted) addTag(id, t)
  }
  if (assignedId !== undefined) assign({ what: 'contacts', ids: [id], to: assignedId ? { kind: 'member', id: assignedId } : { kind: 'nobody' } })
  const after = getContact(id)
  // How many deals there are and when they last wrote is not compared, so nobody has to look it up.
  const was = contactRecord(before, NO_STATS), now = contactRecord(after, NO_STATS)
  const fields = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(k => !/^(tags|tag_ids|last_|open_|assigned_id|follower_ids)/.test(k) && JSON.stringify(was[k] ?? null) !== JSON.stringify(now[k] ?? null))
  const dndChanged = fields.some(k => k.startsWith('dnd_'))
  const changedFields = fields.filter(k => !k.startsWith('dnd_'))
  if (changedFields.length) {
    const only = (r: Record<string, any>) => Object.fromEntries(changedFields.map(k => [k, r[k]]))
    logChanges({ type: 'contact_updated', title: 'Contact updated', contactId: id }, only(was), only(now))
    emit('contact.updated', { contactId: id, data: { fields: changedFields.map(k => `contact.${k}`) } })
  }
  if (dndChanged) {
    logActivity({ type: 'dnd', title: dndReason ?? dndTitle(was, now), contactId: id, meta: { dnd: after.dnd } })
    emit('contact.dnd_changed', { contactId: id, data: { dnd: after.dnd } })
  }
  readdress(id, [before.phone, ...before.additionalPhones], [after.phone, ...after.additionalPhones])
  readdress(id, [before.email, ...before.additionalEmails], [after.email, ...after.additionalEmails])
  changed('contacts', 'conversations', ...(after.companyId !== before.companyId ? ['companies', 'tasks'] : []), ...(after.projectId !== before.projectId ? ['projects', 'companies', 'messages', 'notes', 'files', 'workflows', 'agents', 'forms', 'lists', ...NAMED_IN] : []), ...(after.segmentId !== before.segmentId ? ['segments'] : []), ...(changedFields.some(k => ['name', 'email', 'phone'].includes(k)) ? NAMED_IN : []))
  return after
}
/** Messages still waiting, or failed and maybe tried again, go to the main address when theirs was corrected or taken off. One sent to somewhere else on purpose stays as it is. */
function readdress(contactId: string, was: (string | null)[], now: (string | null)[]) {
  const gone = was.filter(a => a != null && !now.includes(a)) as string[]
  if (!now[0] || !gone.length) return
  const { changes } = db.update(messages).set({ toAddress: now[0] }).where(and(eq(messages.contactId, contactId), inArray(messages.toAddress, gone), inArray(messages.status, ['scheduled', 'failed']))).run()
  if (changes) changed('messages')
}

export function setDnd(id: string, dnd: Dnd, reason?: string) {
  const before = getContact(id)
  updateContact(id, { dnd: { ...before.dnd, ...dnd } }, reason)
}
export function touchContact(id: string, at = Date.now()) {
  db.update(contacts).set({ lastActivityAt: sql`max(coalesce(${contacts.lastActivityAt}, 0), ${at})` }).where(eq(contacts.id, id)).run()
}
/** Do not disturb outlives them, as nothing but their addresses. Turned off again before they were deleted, nothing is left of it. Whoever else has the same address gets it, so that it still counts there. */
function keepSilence(ids: string[]) {
  const said = new Map<string, Dnd>(), declined = new Set<string>(), listed = (list: string[]) => sql`(select value from json_each(${JSON.stringify(list)}))`
  // Several of them can share an address. One who asked for silence counts for all.
  for (const c of db.select().from(contacts).where(sql`${contacts.id} in ${listed(ids)}`).all()) if (!c.sample) for (const address of addressesOf(c)) if (address) {
    const dnd = said.get(address) ?? {}
    for (const [k, on] of Object.entries(c.dnd) as [keyof Dnd, boolean][]) dnd[k] ||= on
    said.set(address, dnd)
    // Asked and did not agree. With that forgotten, a yes in some old list would count.
    if (address.startsWith('+') && c.custom.text_consent === 'none') declined.add(address)
  }
  const quiet = new Map<string, Dnd>()
  for (const [address, now] of said) {
    const asked = Object.fromEntries(Object.entries({ ...askedBefore([address]), ...now }).filter(([, on]) => on)) as Dnd, dnd = declined.has(address) ? { ...asked, sms: true } : asked
    if (Object.keys(dnd).length) db.insert(silenced).values({ address, dnd, at: Date.now() }).onConflictDoUpdate({ target: silenced.address, set: { dnd, at: Date.now() } }).run()
    else db.delete(silenced).where(eq(silenced.address, address)).run()
    if (Object.keys(asked).length) quiet.set(address, asked)
  }
  if (!quiet.size) return
  const list = listed([...quiet.keys()]), more = (column: typeof contacts.additionalEmails | typeof contacts.additionalPhones) => sql`exists (select 1 from json_each(${column}) where value in ${list})`
  for (const c of db.select().from(contacts).where(sql`${contacts.id} not in ${listed(ids)} and (${contacts.email} in ${list} or ${contacts.phone} in ${list} or ${more(contacts.additionalEmails)} or ${more(contacts.additionalPhones)})`).all()) {
    const asked: Dnd = Object.assign({}, ...addressesOf(c).map(a => quiet.get(a ?? '')))
    if (Object.keys(asked).some(k => !c.dnd[k as keyof Dnd])) setDnd(c.id, asked, 'Asked for by somebody with the same address or number, whom you deleted')
  }
}
/** For good, with everything that belongs to them. Whatever deletes somebody uses deleteContacts in trash.ts instead, so that they can come back. */
export function eraseContacts(ids: string[]) {
  ai.closeQuestionsAbout(ids)
  // At this depth automations stay quiet. There is nobody left for them to write to.
  runAs({ ...currentActor(), depth: 99 }, () => withDeleted(() => db.transaction(tx => {
    keepSilence(ids)
    // Most people have none, and looking for each of them takes most of the time.
    const dealing = new Set(tx.selectDistinct({ id: opportunities.contactId }).from(opportunities).all().map(r => r.id))
    for (const id of ids) {
      // The plus keeps SQLite on the contact's few messages. It would rather go through every text there is.
      tx.run(sql`insert or ignore into ${forgotten} select provider_id from ${messages} where contact_id = ${id} and +provider = 'twilio' and provider_id is not null
        union select provider_sid from ${calls} where contact_id = ${id} and provider_sid is not null`)
      keepAddresses(id)
      // What an automation did when it deleted them stays in its history.
      tx.update(workflowRuns).set({ contactId: null, opportunityId: null }).where(and(eq(workflowRuns.contactId, id), eq(workflowRuns.reason, DELETED_THEM))).run()
      // A deal that was someone else's before may still be in one of their runs.
      tx.delete(workflowRuns).where(eq(workflowRuns.contactId, id)).run()
      if (dealing.has(id)) letGo(eq(opportunities.contactId, id))
      tx.delete(contacts).where(eq(contacts.id, id)).run()
    }
  })))
  changed('trash', 'contacts', 'conversations', 'messages', 'notes', 'files', 'companies', 'tags', 'workflows', 'agents', ...NAMED_IN)
}
/** How a run ends that deleted its contact. */
export const DELETED_THEM = 'The contact was deleted'

const MERGE_FIELDS = ['firstName', 'lastName', 'companyId', 'jobTitle', 'type', 'source', 'website', 'address1', 'city', 'state', 'postalCode', 'country', 'timezone', 'dateOfBirth'] as const
/**
 * Moves everything from `otherId` onto `keepId`, fills blanks, then removes the other contact.
 * `take` names fields where the other contact's value wins, such as "jobTitle", "email" or "custom.industry". Every email and phone is kept.
 */
export function mergeContacts(keepId: string, otherId: string, take: string[] = []): ContactView {
  if (keepId === otherId) throw new AppError('Pick two different contacts')
  const keep = getContact(keepId), other = getContact(otherId)
  db.transaction(tx => {
    const target = tx.select().from(conversations).where(eq(conversations.contactId, keepId)).get()
    const source = tx.select().from(conversations).where(eq(conversations.contactId, otherId)).get()
    if (source && !target) tx.update(conversations).set({ contactId: keepId }).where(eq(conversations.id, source.id)).run()
    if (source && target) {
      tx.update(messages).set({ conversationId: target.id }).where(eq(messages.conversationId, source.id)).run()
      const newest = (source.lastMessageAt ?? 0) > (target.lastMessageAt ?? 0) ? source : target
      const later = (a: number | null, b: number | null) => Math.max(a ?? 0, b ?? 0) || null
      tx.update(conversations).set({ ...mergedState(target, source), unread: source.unread + target.unread, lastMessageAt: newest.lastMessageAt, lastPreview: newest.lastPreview, lastChannel: newest.lastChannel, lastDirection: newest.lastDirection, lastInboundAt: later(source.lastInboundAt, target.lastInboundAt), lastOutboundAt: later(source.lastOutboundAt, target.lastOutboundAt) }).where(eq(conversations.id, target.id)).run()
    }
    // Someone who was in the same automation twice stays in it once, as the one who is further along: whoever got an email, or else the one that is kept. Someone who had been through it does not start over.
    const inBoth = tx.select().from(workflowPeople).where(eq(workflowPeople.contactId, otherId)).all().flatMap(theirs => { const mine = tx.select().from(workflowPeople).where(and(eq(workflowPeople.contactId, keepId), eq(workflowPeople.workflowId, theirs.workflowId))).get(); return mine ? [{ mine, theirs }] : [] })
    const going = (contactId: string) => tx.select().from(workflowRuns).where(and(eq(workflowRuns.contactId, contactId), eq(workflowRuns.test, false), inArray(workflowRuns.status, [...GOING]))).all()
    const kept = going(keepId), isGoing = (runId: string | null, runs: typeof kept) => runs.some(r => r.id === runId), others = going(otherId)
    // It was over for one of them after it had written to them. The other one would only get all of it again.
    const over = new Set(tx.all<{ id: string }>(sql`select r.id from workflow_runs r join workflows w on w.id = r.workflow_id where r.contact_id in (${keepId}, ${otherId}) and r.test = 0 and r.status not in ('active', 'waiting') and json_extract(r.vars, '$.sentAt') is not null and not coalesce(json_extract(w.settings, '$.allowReentry'), 0)`).map(r => r.id)), wasThrough = (p: typeof workflowPeople.$inferSelect) => over.has(p.runId ?? '')
    const further = new Map(inBoth.map(({ mine, theirs }) => [mine.workflowId, wasThrough(mine) ? mine : wasThrough(theirs) ? theirs : (isGoing(theirs.runId, others) && (!isGoing(mine.runId, kept) || (!!theirs.lastEmailAt && !mine.lastEmailAt))) || (!mine.runId && theirs.runId) ? theirs : mine]))
    // Two runs of one workflow would send everything twice. As when one starts, each appointment and each deal may have its own.
    for (const run of others) {
      const type = String(run.trigger.type), ownDeal = !!triggerDef(type)?.scopes.includes('opportunity')
      const twin = kept.find(k => k.workflowId === run.workflowId && !(ownDeal && k.opportunityId && k.opportunityId !== run.opportunityId))
      if (!twin || type.startsWith('appointment_')) continue
      finish(further.get(run.workflowId)?.runId === run.id ? twin : run, 'removed', `Merged with ${keep.name}, who was already in it`)
    }
    for (const run of [...kept, ...others]) if (!String(run.trigger.type).startsWith('appointment_') && over.has(further.get(run.workflowId)?.runId ?? '')) finish(run, 'removed', `Merged with ${keep.name}, who had been through it before`)
    for (const { mine, theirs } of inBoth) {
      const ahead = further.get(mine.workflowId)!, first = (k: 'startedAt' | 'firstEmailAt' | 'firstAnswerAt') => (mine[k] && theirs[k] ? Math.min(mine[k], theirs[k]) : mine[k] ?? theirs[k]), last = (k: 'lastEmailAt' | 'lastAnswerAt') => Math.max(mine[k] ?? 0, theirs[k] ?? 0) || null
      const { runId, leftOut, pausedAt, pausedReason, mailboxId, mailboxAt, awayUntil } = ahead
      // What their newest answer meant, on every email that was answered.
      const { interest, interestAt } = theirs.interest && (!mine.interest || (theirs.interestAt ?? 0) > (mine.interestAt ?? 0)) ? theirs : mine
      tx.update(emailSends).set({ positive: !!interest && POSITIVE.includes(interest) }).where(and(eq(emailSends.workflowId, mine.workflowId), inArray(emailSends.contactId, [keepId, otherId]), isNotNull(emailSends.repliedAt))).run()
      tx.update(activities).set({ meta: sql`replace(${activities.meta}, ${theirs.id}, ${mine.id})` }).where(and(eq(activities.contactId, otherId), sql`json_extract(${activities.meta}, '$.personId') = ${theirs.id}`)).run()
      tx.update(workflowPeople).set({ runId, leftOut, pausedAt, pausedReason, mailboxId, mailboxAt, awayUntil, source: mine.source ?? theirs.source, vars: { ...theirs.vars, ...mine.vars }, startedAt: first('startedAt'), firstEmailAt: first('firstEmailAt'), firstAnswerAt: first('firstAnswerAt'), lastEmailAt: last('lastEmailAt'), lastAnswerAt: last('lastAnswerAt'), interest, interestAt }).where(eq(workflowPeople.id, mine.id)).run()
    }
    // Not addTag: they do not get these tags now, so nothing may start because of it.
    tx.run(sql`insert or ignore into ${contactTags} (contact_id, tag_id) select ${keepId}, tag_id from ${contactTags} where contact_id = ${otherId}`)
    // What waits for a yes goes to the kept contact, and so does an agent that carries on after it. A question about deleting the other one was never about them.
    tx.update(approvals).set({ args: sql`replace(${approvals.args}, ${otherId}, ${keepId})` }).where(and(eq(approvals.contactId, otherId), ne(approvals.tool, 'delete_record'))).run()
    tx.update(settings).set({ value: sql`replace(${settings.value}, ${otherId}, ${keepId})` }).where(like(settings.key, 'ai_held:%')).run()
    for (const table of [messages, calls, notes, tasks, files, opportunities, appointments, activities, aiRuns, approvals, workflowRuns, formAnswers] as const)
      tx.update(table as typeof notes).set({ contactId: keepId }).where(eq((table as typeof notes).contactId, otherId)).run()
    // Whoever had the other one, or followed them, still sees who is left.
    tx.run(sql`update or ignore ${contactFollowers} set contact_id = ${keepId} where contact_id = ${otherId}`)
    // Email numbers and automations follow the person.
    tx.update(emailSends).set({ contactId: keepId }).where(eq(emailSends.contactId, otherId)).run()
    tx.run(sql`update or ignore ${workflowPeople} set contact_id = ${keepId} where contact_id = ${otherId}`)
    // The tags, deals and messages that came along may be the goal someone was waiting at, so those runs look again at the next tick.
    tx.update(workflowRuns).set({ resumeAt: Date.now() }).where(and(eq(workflowRuns.contactId, keepId), eq(workflowRuns.status, 'waiting'), sql`json_extract(${workflowRuns.vars}, '$.state.goal')`)).run()
    moveLock(otherId, keepId)
    tx.delete(contacts).where(eq(contacts.id, otherId)).run()
    const patch: Record<string, unknown> = {}
    // Whoever is called Madonna has no last name to bring along, and must not get the old one.
    for (const k of MERGE_FIELDS) if ((!keep[k] || take.includes(k)) && (other[k] || (k === 'lastName' && take.includes(k) && other.firstName))) patch[k] = other[k]
    const emails = [take.includes('email') ? other.email : null, keep.email, ...keep.additionalEmails, other.email, ...other.additionalEmails].filter(e => e != null)
    const phones = [take.includes('phone') ? other.phone : null, keep.phone, ...keep.additionalPhones, other.phone, ...other.additionalPhones].filter(p => p != null)
    const [email = null, ...additionalEmails] = new Set(emails), [phone = null, ...additionalPhones] = new Set(phones)
    // A "do not contact" on either record must survive the merge.
    const dnd = { all: !!(keep.dnd.all || other.dnd.all), sms: !!(keep.dnd.sms || other.dnd.sms), email: !!(keep.dnd.email || other.dnd.email), call: !!(keep.dnd.call || other.dnd.call) }
    const custom = { ...other.custom, ...keep.custom, ...Object.fromEntries(Object.entries(other.custom).filter(([k]) => take.includes(`custom.${k}`))) }
    const aiMode = other.aiMode === 'off' ? 'off' : keep.aiMode
    const lastActivityAt = Math.max(keep.lastActivityAt ?? 0, other.lastActivityAt ?? 0) || null
    // Removing the sample people must never take a real one along.
    const sample = keep.sample && other.sample
    const { projectId, segmentId } = take.includes('projectId') || take.includes('segmentId') || (!keep.segmentId && (!keep.projectId || keep.projectId === other.projectId)) ? other : keep
    const assignedId = keep.assignedId ?? other.assignedId
    if (other.assignedId && other.assignedId !== assignedId) follow(keepId, [other.assignedId])
    tx.update(contacts).set({ ...patch, projectId, segmentId, assignedId, email, phone, additionalEmails, additionalPhones, dnd, custom, aiMode, sample, lastActivityAt, createdAt: Math.min(keep.createdAt, other.createdAt) }).where(eq(contacts.id, keepId)).run()
  })
  logActivity({ type: 'contact_merged', title: `Merged with ${other.name}`, contactId: keepId })
  refreshConsent(keepId)
  refreshAiCallConsent(keepId)
  letFollowersGo(keepId)
  changed('contacts', 'conversations', 'messages', 'notes', 'files', 'companies', 'tags', 'workflows', 'agents', 'projects', 'segments', 'locks', ...NAMED_IN)
  return getContact(keepId)
}
/** Whatever still needs an answer in either conversation stays in sight. One without messages was only ever looked at. */
function mergedState(target: Conversation, source: Conversation): Pick<Conversation, 'status' | 'snoozedUntil' | 'starred'> {
  const used = [target, source].filter(c => c.lastMessageAt), open = used.filter(c => c.status === 'open')
  return {
    status: open.length ? 'open' : used.length ? 'closed' : target.status, starred: target.starred || source.starred,
    snoozedUntil: open.length && open.every(c => c.snoozedUntil) ? Math.min(...open.map(c => c.snoozedUntil!)) : null,
  }
}
