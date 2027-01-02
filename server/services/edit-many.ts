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
import { changeQuietly, startEdit, takeBackEnds, waitsBy, type Edit } from '../workflows/quiet.ts'
import { changeCompany, findCompany } from './companies.ts'
import { findContact, findOrCreateCompany, updateContact } from './contacts.ts'
import { listFields } from './fields.ts'
import { asOneMove, findOpportunity, listPipelines, spreadOut, updateOpportunity } from './opportunities.ts'
import { projectFor } from './segments.ts'
import { listTags } from './tags.ts'

type Patch = Record<string, any>
type Input = { ids?: string[]; values?: Record<string, unknown>; changes?: ({ id: string } & Patch)[]; undo?: string; automations?: boolean }
const KINDS: Record<ManyWhat, { object: 'contact' | 'company' | 'opportunity'; find: (id: string) => Patch | null; save: (id: string, patch: Patch, dates: Patch) => unknown; input: typeof contactInput | typeof companyInput | typeof opportunityInput }> = {
  contacts: { object: 'contact', find: findContact, save: (id, patch) => updateContact(id, patch), input: contactInput },
  companies: { object: 'company', find: findCompany, save: changeCompany, input: companyInput },
  opportunities: { object: 'opportunity', find: findOpportunity, save: updateOpportunity, input: opportunityInput },
}
const MORE: Record<string, string> = { ...Object.fromEntries(['contact', 'company', 'opportunity'].flatMap(on => [[`${on}.project_id`, 'projectId'], [`${on}.segment_id`, 'segmentId']])), 'contact.company_id': 'companyId', 'opportunity.stage_id': 'stageId', 'opportunity.lost_reason': 'lostReason' }
const ALONG: Record<string, string> = { stageId: 'position', status: 'lostReason', projectId: 'segmentId', segmentId: 'projectId' }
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
  if (patch.companyName !== undefined) { patch.companyId = patch.companyName ? findOrCreateCompany(patch.companyName, undefined, projectFor(patch)) : null; delete patch.companyName }
  if (!Object.keys(patch).length) throw new AppError('Choose a field first')
  return patch
}
function editOf(undo?: string): Edit | null { try { const edit: Edit = JSON.parse(unseal(undo!)); return fresh(edit.at) ? edit : null } catch { return null } }
const hiddenCompanies = new Map<string, { id: string; at: number }>(), HIDDEN_COMPANY = 'left'
const pick = (row: Patch, keys: string[]) => Object.fromEntries(keys.map(k => [k, row[k] ?? null]))
const nowOf = (row: Patch, patch: Patch) => { const now = pick(row, Object.keys(patch)); return patch.custom ? { ...now, custom: pick(row.custom, Object.keys(patch.custom)) } : now }

export async function editMany(what: ManyWhat, input: Input): Promise<{ was: Patch[]; undo: string }> {
  const { object, find, save } = KINDS[what], own = new Set(listFields().filter(f => f.object === object).map(f => f.key)), actor = currentActor(), depth = input.automations ? actor.depth : NO_START
  const one = input.changes ? null : patchFor(what, input.values ?? {}), list = input.changes ?? [...new Set(input.ids)].map(id => ({ id, ...one }))
  const paths = one && !input.automations ? Object.keys(input.values!) : [], ids = list.map(r => r.id), edit = startEdit(ids, one?.type === 'customer'), used: string[] = []
  if (what === 'opportunities' && one && (one.projectId !== undefined || one.segmentId)) edit.people = db.all(sql`select distinct c.id, c.project_id projectId, c.segment_id segmentId from contacts c join ${opportunities} o on o.contact_id = c.id where o.id in (select value from json_each(${JSON.stringify(ids)}))`)
  const change = () => inParts(list, 200, part => db.transaction(() => changeQuietly(what, part.map(r => r.id), paths, () => part.flatMap(({ id, dates, ...patch }: Patch) => {
    const row = find(id)
    if (!row) return []
    if (patch.custom) patch.custom = Object.fromEntries(Object.entries(patch.custom).filter(([k]) => own.has(k)))
    if (patch.companyId?.startsWith(HIDDEN_COMPANY)) {
      const key = `${actor.by} ${id} ${patch.companyId}`, before = hiddenCompanies.get(key)
      if (!before || !fresh(before.at)) throw notFound('Company')
      patch.companyId = before.id
      used.push(key)
    }
    const now = nowOf(row, patch)
    if (JSON.stringify(now) === JSON.stringify(patch)) return []
    save(id, patch, datesOf(id, patch, dates))
    return [{ id, ...pick(row, Object.keys(patch).flatMap(k => ALONG[k] ?? [])), ...now, ...((patch.stageId || patch.status) && { dates: lockDates(row) }) }]
  }))))
  const was: Patch[] = (await runAs({ ...actor, depth }, () => (what === 'opportunities' ? asOneMove(ids, !one, change) : change()))).flat()
  if (what === 'opportunities') for (const id of new Set(list.flatMap((o: Patch) => (o.position === undefined ? [] : o.stageId ?? [])))) spreadOut(id)
  if (what === 'contacts' && actor.eyes && actor.eyes.sees !== 'all') for (const w of was) if (w.companyId) { const hidden = `${HIDDEN_COMPANY} ${edit.at}`; if (one) hiddenCompanies.set(`${actor.by} ${w.id} ${hidden}`, { id: w.companyId, at: Date.now() }); w.companyId = hidden }
  for (const key of used) hiddenCompanies.delete(key)
  for (const [key, { at }] of hiddenCompanies) if (!fresh(at)) hiddenCompanies.delete(key)
  const undone = one ? null : editOf(input.undo)
  if (undone) asCrm(() => takeBackEnds(what, ids, undone))
  for (const { id, ...groups } of undone?.people ?? []) if (findContact(id)) runAs({ ...actor, depth: NO_START }, () => updateContact(id, groups))
  return { was, undo: seal(JSON.stringify(edit)) }
}

export function wouldStart(what: ManyWhat, { ids = [], values = {} }: Input): { starts: { id: string; name: string }[]; goals: { id: string; name: string; people: number }[]; waits: { id: string; name: string; people: number }[] } {
  const { 'opportunity.stage_id': stage, 'opportunity.status': status } = values
  const pipelineId = stage ? listPipelines().find(p => p.stages.some(s => s.id === stage))?.id : undefined
  const deals = stage || status ? db.all<{ id: string; contactId: string | null; stageId: string; status: string }>(sql`select id, contact_id contactId, stage_id stageId, status from ${opportunities} where id in (select value from json_each(${JSON.stringify(ids)}))`) : []
  const moves = (o: typeof deals[number]): Told[] => { const link = { contactId: o.contactId, opportunityId: o.id }; return [...(stage && stage !== o.stageId ? [{ ...link, type: 'opportunity.stage_changed' as const, data: { from: o.stageId, to: stage, pipelineId } }] : []), ...(status && status !== o.status ? [{ ...link, type: 'opportunity.status_changed' as const, data: { from: o.status, to: status } }] : [])] }
  const told = Object.keys(values).filter(p => !/\.(project|segment)_id$/.test(p))
  const events: Told[] = what === 'contacts' ? (told.length ? [{ type: 'contact.updated', data: { fields: told.map(p => p.replace('company_id', 'company_name')) } }] : []) : [...new Map(deals.map(o => [`${o.stageId} ${o.status}`, o])).values()].flatMap(moves)
  return { starts: [...new Map(events.flatMap(e => [...heardBy(e), ...ai.hearing(e.type)]).map(({ id, name }) => [id, { id, name }])).values()], goals: asCrm(() => goalsBy(deals.flatMap(moves))), waits: asCrm(() => waitsBy(what, ids, Object.keys(values))) }
}
