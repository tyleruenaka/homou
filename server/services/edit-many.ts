import { sql } from 'drizzle-orm'
import { fieldsForMany, NEVER_EMPTY, type ManyWhat } from '../../shared/fields.ts'
import { companyInput, contactInput, opportunityInput } from '../../shared/inputs.ts'
import { db, opportunities } from '../db/index.ts'
import { ai } from '../lib/ai-hooks.ts'
import { asCrm, currentActor, NO_START, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { checked } from '../lib/http.ts'
import { inParts } from '../lib/parts.ts'
import { seal, unseal } from '../lib/seal.ts'
import { goalsBy, heardBy, type Told } from '../workflows/events.ts'
import { patchesFrom } from '../workflows/fields.ts'
import { changeQuietly, endsToTakeBack, waitsBy } from '../workflows/quiet.ts'
import { changeCompany, findCompany } from './companies.ts'
import { findContact, findOrCreateCompany, updateContact } from './contacts.ts'
import { listFields } from './fields.ts'
import { asOneMove, findOpportunity, listPipelines, spreadOut, updateOpportunity } from './opportunities.ts'
import { listTags } from './tags.ts'

type Patch = Record<string, any>
type Input = { ids?: string[]; values?: Record<string, unknown>; changes?: ({ id: string } & Patch)[]; automations?: boolean }
const KINDS: Record<ManyWhat, { object: 'contact' | 'company' | 'opportunity'; find: (id: string) => Patch | null; save: (id: string, patch: Patch, dates: Patch) => unknown; input: typeof contactInput | typeof companyInput | typeof opportunityInput }> = {
  contacts: { object: 'contact', find: findContact, save: (id, patch) => updateContact(id, patch), input: contactInput },
  companies: { object: 'company', find: findCompany, save: changeCompany, input: companyInput },
  opportunities: { object: 'opportunity', find: findOpportunity, save: updateOpportunity, input: opportunityInput },
}
const MORE: Record<string, string> = { 'contact.company_id': 'companyId', 'opportunity.stage_id': 'stageId', 'opportunity.lost_reason': 'lostReason' }
const ALONG: Record<string, string> = { stageId: 'position', status: 'lostReason' }
const UNDO_FOR = 5 * 60_000, fresh = (at: number) => at > Date.now() - UNDO_FOR
const lockDates = (o: Patch) => seal(JSON.stringify([o.id, o.stageId, o.stageChangedAt, o.status, o.closedAt, Date.now()]))
function datesOf(id: string, patch: Patch, locked?: string): Patch {
  try { const [of, stageId, stageChangedAt, status, closedAt, at] = JSON.parse(unseal(locked!)); return of === id && fresh(at) ? { ...(patch.stageId === stageId && { stageChangedAt }), ...(patch.status === status && { closedAt }) } : {} } catch { return {} }
}

function patchFor(what: ManyWhat, values: Record<string, unknown>): Patch {
  const { object } = KINDS[what], may = fieldsForMany(what, { customFields: listFields(), tags: listTags(), pipelines: listPipelines() }), plain: Record<string, unknown> = {}
  let patch: Patch = {}
  for (const [path, value] of Object.entries(values)) {
    const field = may.find(f => f.path === path), more = path.startsWith(`${object}.`) && MORE[path]
    if (!field && !more) throw new AppError('This cannot be changed for several at once')
    if (NEVER_EMPTY.includes(path) && !value) throw new AppError(`${field!.label} cannot be empty`)
    if (more) patch[more] = value ? String(value) : null
    else plain[path] = value
  }
  Object.assign(patch, patchesFrom(plain).patches[object])
  if (patch.valueCents < 0) throw new AppError('The value cannot be less than nothing')
  patch = checked(KINDS[what].input, patch)
  if (patch.companyId && !findCompany(patch.companyId)) throw notFound('Company')
  if (patch.companyName !== undefined) { patch.companyId = patch.companyName ? findOrCreateCompany(patch.companyName) : null; delete patch.companyName }
  if (!Object.keys(patch).length) throw new AppError('Choose a field first')
  return patch
}
const hiddenCompanies = new Map<string, { id: string; at: number }>(), HIDDEN_COMPANY = 'left'
function hiddenBefore(key: string) { const was = hiddenCompanies.get(key); hiddenCompanies.delete(key); return was && fresh(was.at) ? was.id : undefined }
const pick = (row: Patch, keys: string[]) => Object.fromEntries(keys.map(k => [k, row[k] ?? null]))
const nowOf = (row: Patch, patch: Patch) => { const now = pick(row, Object.keys(patch)); return patch.custom ? { ...now, custom: pick(row.custom, Object.keys(patch.custom)) } : now }

export async function editMany(what: ManyWhat, input: Input): Promise<{ was: Patch[] }> {
  const { object, find, save } = KINDS[what], own = new Set(listFields().filter(f => f.object === object).map(f => f.key)), actor = currentActor(), depth = input.automations ? actor.depth : NO_START
  const one = input.changes ? null : patchFor(what, input.values ?? {}), list = input.changes ?? [...new Set(input.ids)].map(id => ({ id, ...one }))
  const paths = one && !input.automations ? Object.keys(input.values!) : []
  const change = () => inParts(list, 200, part => db.transaction(() => changeQuietly(what, part.map(r => r.id), paths, () => part.flatMap(({ id, dates, ...patch }: Patch) => {
    const row = find(id)
    if (!row) return []
    if (patch.custom) patch.custom = Object.fromEntries(Object.entries(patch.custom).filter(([k]) => own.has(k)))
    if (patch.companyId === HIDDEN_COMPANY && !(patch.companyId = hiddenBefore(`${actor.by} ${id}`))) throw notFound('Company')
    const now = nowOf(row, patch)
    if (JSON.stringify(now) === JSON.stringify(patch)) return []
    save(id, patch, datesOf(id, patch, dates))
    return [{ id, ...pick(row, Object.keys(patch).flatMap(k => ALONG[k] ?? [])), ...now, ...((patch.stageId || patch.status) && { dates: lockDates(row) }) }]
  }))))
  const takeBack = one ? null : endsToTakeBack(what, list.map(r => r.id))
  const was: Patch[] = (await runAs({ ...actor, depth }, () => (what === 'opportunities' ? asOneMove(list.map(o => o.id), !one, change) : change()))).flat()
  if (what === 'opportunities') for (const id of new Set(list.flatMap((o: Patch) => (o.position === undefined ? [] : o.stageId ?? [])))) spreadOut(id)
  if (what === 'contacts' && actor.eyes && actor.eyes.sees !== 'all') for (const w of was) if (w.companyId) { if (one) hiddenCompanies.set(`${actor.by} ${w.id}`, { id: w.companyId, at: Date.now() }); w.companyId = HIDDEN_COMPANY }
  for (const [key, { at }] of hiddenCompanies) if (!fresh(at)) hiddenCompanies.delete(key)
  if (takeBack) asCrm(takeBack)
  return { was }
}

export function wouldStart(what: ManyWhat, { ids = [], values = {} }: Input): { starts: { id: string; name: string }[]; goals: { id: string; name: string; people: number }[]; waits: { id: string; name: string; people: number }[] } {
  const { 'opportunity.stage_id': stage, 'opportunity.status': status } = values
  const pipelineId = stage ? listPipelines().find(p => p.stages.some(s => s.id === stage))?.id : undefined
  const deals = stage || status ? db.all<{ id: string; contactId: string | null; stageId: string; status: string }>(sql`select id, contact_id contactId, stage_id stageId, status from ${opportunities} where id in (select value from json_each(${JSON.stringify(ids)}))`) : []
  const moves = (o: typeof deals[number]): Told[] => { const link = { contactId: o.contactId, opportunityId: o.id }; return [...(stage && stage !== o.stageId ? [{ ...link, type: 'opportunity.stage_changed' as const, data: { from: o.stageId, to: stage, pipelineId } }] : []), ...(status && status !== o.status ? [{ ...link, type: 'opportunity.status_changed' as const, data: { from: o.status, to: status } }] : [])] }
  const events: Told[] = what === 'contacts' ? [{ type: 'contact.updated', data: { fields: Object.keys(values).map(p => p.replace('company_id', 'company_name')) } }] : [...new Map(deals.map(o => [`${o.stageId} ${o.status}`, o])).values()].flatMap(moves)
  return { starts: [...new Map(events.flatMap(e => [...heardBy(e), ...ai.hearing(e.type)]).map(({ id, name }) => [id, { id, name }])).values()], goals: asCrm(() => goalsBy(deals.flatMap(moves))), waits: asCrm(() => waitsBy(what, ids, Object.keys(values))) }
}
