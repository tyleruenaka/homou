import { asc, eq, sql } from 'drizzle-orm'
import type { CustomField, CustomValue } from '../../shared/types.ts'
import { contactFields, companyFields, opportunityFields, type FieldSources } from '../../shared/fields.ts'
import { agents, companies, contacts, customFields, customValues, db, opportunities, smartLists, templates, workflows, withDeleted } from '../db/index.ts'
import { asSeen, changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { inOrder } from './search.ts'

export const slug = (name: string) => name.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)

export const listFields = (object?: CustomField['object']) =>
  db.select().from(customFields).where(object ? eq(customFields.object, object) : undefined).orderBy(asc(customFields.object), asc(customFields.position)).all()

/** A name like "東京" has no latin letters to make a tag of, but it is still a name. */
const keyFor = (name: string) => slug(name) || (name.trim() && `field_${crypto.randomUUID().slice(0, 8)}`)
/** What every record already has under these names, so a field called "ID" would never be read. */
const TAKEN = ['id', 'phone_raw', 'assigned_id', 'follower_ids']

const NONE: FieldSources = { customFields: [], tags: [], pipelines: [] }
const BUILT_IN = { contact: contactFields(NONE), company: companyFields(NONE), opportunity: opportunityFields(NONE) }

export function createField(input: Pick<CustomField, 'object' | 'name'> & Partial<CustomField>) {
  const named = input.key || keyFor(input.name), key = TAKEN.includes(named) ? `${named}_field` : named
  if (!key) throw new AppError('Field needs a name')
  // By what it is called on screen too: "Birthday" is kept under another name, and nobody needs two of them.
  if (BUILT_IN[input.object].some(f => f.path === `${input.object}.${key}` || (!input.key && f.label.toLowerCase() === input.name.trim().toLowerCase()))) throw new AppError(`"${input.name}" is already a built-in field`)
  const existing = listFields(input.object)
  if (existing.some(f => f.key === key)) throw new AppError(`A field called "${input.name}" already exists`)
  const row = db.insert(customFields).values({ ...input, key, position: input.position ?? existing.length }).returning().get()
  changed('fields')
  return row
}
/** The key never changes, so tags already used in templates keep working after a rename. */
export function updateField(id: string, input: Partial<Pick<CustomField, 'name' | 'type' | 'options' | 'position' | 'folder'>> & { renames?: Record<string, string> }) {
  const { renames, ...patch } = input
  const row = Object.keys(patch).length ? db.update(customFields).set(patch).where(eq(customFields.id, id)).returning().get() : db.select().from(customFields).where(eq(customFields.id, id)).get()
  if (!row) throw notFound('Field')
  if (renames && Object.keys(renames).length) renameOptions(row, renames)
  changed('fields')
  return row
}
/** Where conditions and workflow steps are saved, as JSON. */
export const RULES = [['smart_lists', 'filters'], ['workflows', 'draft'], ['workflow_versions', 'graph'], ['workflow_runs', 'wait_for'], ['agents', 'trigger']].map(([table, column]) => ({ table: sql.identifier(table), column: sql.identifier(column) }))
/** A renamed choice is renamed on every record that has it, also a deleted one, and in every rule about it, so nothing is left with a choice that no longer exists. */
function renameOptions({ object, key, type }: CustomField, renames: Record<string, string>) {
  const table = { contact: contacts, company: companies, opportunity: opportunities }[object] as typeof contacts
  // Conditions and workflow steps do not mind capitals, so neither does this.
  const names = new Map(Object.entries(renames).map(([was, now]) => [was.trim().toLowerCase(), now]))
  const swap = (v: unknown) => (typeof v === 'string' ? names.get(v.trim().toLowerCase()) ?? v : v)
  // Conditions and the "Update fields" step both save { field, value }. The step writes several choices as "Gold, Silver".
  const swapAll = (v: unknown) => (Array.isArray(v) ? v.map(swap) : type === 'multiselect' && typeof v === 'string' ? v.split(',').map(x => swap(x.trim())).join(', ') : swap(v))
  const inRule = (_: string, v: any) => (v?.field === `${object}.${key}` ? { ...v, value: swapAll(v.value) } : v)
  db.transaction(tx => withDeleted(() => {
    for (const r of tx.select({ id: table.id, custom: table.custom }).from(table).where(sql`json_extract(${table.custom}, ${`$."${key}"`}) is not null`).all()) {
      const was = r.custom[key], now = Array.isArray(was) ? was.map(swap) : swap(was)
      if (JSON.stringify(was) !== JSON.stringify(now)) tx.update(table).set({ custom: { ...r.custom, [key]: now } }).where(eq(table.id, r.id)).run()
    }
    for (const { table, column } of RULES) for (const r of tx.all<{ id: string; rule: string }>(sql`select id, ${column} rule from ${table} where instr(${column}, ${`"${object}.${key}"`}) > 0`))
      tx.run(sql`update ${table} set ${column} = ${JSON.stringify(JSON.parse(r.rule, inRule))} where id = ${r.id}`)
  }))
  changed({ contact: 'contacts', company: 'companies', opportunity: 'opportunities' }[object], 'lists', 'workflows', 'agents')
}
export function orderFields(ids: string[], folders: Record<string, string | null | undefined> = {}) {
  db.transaction(tx => ids.forEach((id, position) => tx.update(customFields).set({ position, folder: folders[id] }).where(eq(customFields.id, id)).run()))
  changed('fields')
}
/** Names of the lists, workflows, agents and templates that use a field, a value, or a pipeline or stage by its id, so deleting one of theirs is never a surprise. Behind a change, ask it in `asSeen`: a list or a template can be somebody's own. */
export function usersOf(...paths: string[]) {
  const uses = new RegExp(`\\b(${paths.map(p => p.replace('.', '\\.')).join('|')})\\b`)
  return [
    ...db.select({ name: smartLists.name, text: sql<string>`${smartLists.filters}` }).from(smartLists).all(), ...db.select({ name: workflows.name, text: sql<string>`${workflows.draft}` }).from(workflows).all(),
    ...db.select({ name: agents.name, text: sql<string>`${agents.trigger}` }).from(agents).all(),
    ...db.select({ name: templates.name, text: sql<string>`coalesce(${templates.subject}, '') || ' ' || ${templates.body}` }).from(templates).all(),
  ].filter(r => uses.test(r.text)).map(r => r.name)
}
export function deleteField(id: string) {
  const row = db.delete(customFields).where(eq(customFields.id, id)).returning().get()
  changed('fields')
  return { usedBy: row ? asSeen(() => usersOf(`${row.object}.${row.key}`)) : [] }
}

export const listValues = () => db.select().from(customValues).orderBy(inOrder(customValues.name)).all()
export function createValue(input: Pick<CustomValue, 'name'> & Partial<CustomValue>) {
  const key = keyFor(input.key || input.name)
  if (!key) throw new AppError('Custom value needs a name')
  if (listValues().some(v => v.key === key)) throw new AppError(`A custom value called "${input.name}" already exists`)
  const row = db.insert(customValues).values({ name: input.name, key, value: input.value ?? '' }).returning().get()
  changed('values')
  return row
}
export function updateValue(id: string, patch: Partial<Pick<CustomValue, 'name' | 'value'>>) {
  const row = db.update(customValues).set(patch).where(eq(customValues.id, id)).returning().get()
  if (!row) throw notFound('Custom value')
  changed('values')
  return row
}
export function deleteValue(id: string) {
  const row = db.delete(customValues).where(eq(customValues.id, id)).returning().get()
  changed('values')
  return { usedBy: row ? asSeen(() => usersOf(`custom_values.${row.key}`)) : [] }
}
