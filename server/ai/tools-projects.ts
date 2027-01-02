import { z } from 'zod'
import { fieldsForMany, type ManyWhat } from '../../shared/fields.ts'
import { conditionGroup } from '../../shared/inputs.ts'
import { NO_PROJECT } from '../../shared/projects.ts'
import { asSeen } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { setPref } from '../lib/settings.ts'
import { findCompany, queryCompanies } from '../services/companies.ts'
import { listContacts } from '../services/contacts.ts'
import { editMany } from '../services/edit-many.ts'
import { findOpportunity, listOpportunities, listPipelines } from '../services/opportunities.ts'
import { createProject, groupsInUse, listProjects, updateProject } from '../services/projects.ts'
import { createSegment, listSegments, updateSegment } from '../services/segments.ts'
import { projectLine, SEGMENT_STATUS, segmentLine } from './context.ts'
import { groupInput, id, own, pick, ref, same, short, who } from './registry.ts'
import { sources } from './screens.ts'
import { MANY, people } from './tools-setup.ts'
import { groups, projectFor, segmentFor, withIds } from './tools.ts'

const name = z.string().trim().min(1).max(200).optional(), text = z.string().max(20_000).optional()
const listed = (parts: (string | false)[]) => { const all = parts.filter(Boolean); return all.length ? `: ${all.join(', ')}` : '' }
const called = (to: string | undefined) => (to ? `, call it "${to}"` : '')

own({
  name: 'save_project', label: 'Make or change a project', group: 'Set up', risk: 'write', description: 'Makes a project, renames it, changes its website or what it is, or archives it or brings it back. What is in it stays.',
  input: z.object({ projectId: ref('Project').optional().describe('Id or name. Leave out for a new one'), name, website: z.string().max(500).optional(), about: text, archived: z.boolean().optional() }),
  title: a => (a.projectId ? `${a.archived ? 'Archive' : a.archived === false ? 'Bring back' : 'Change'} the project "${projectFor(a.projectId).name}"${called(a.name)}` : `Make the project "${a.name ?? ''}"`) + listed([a.website !== undefined && `website to "${a.website}"`, a.about !== undefined && 'what it is']),
  run: ({ projectId, name, website, about, archived }) => {
    const patch = { ...(name && { name }), ...(website !== undefined && { domain: website }), ...(about !== undefined && { description: about }), ...(archived !== undefined && { status: archived ? 'archived' as const : 'active' as const }) }
    if (!projectId && name && listProjects().some(p => same(p.name, name))) throw new AppError(`There is a project called "${name}" already`)
    return `Saved ${projectLine(projectId ? updateProject(projectFor(projectId).id, patch) : createProject(patch))}. It is under [Projects](/settings/projects)`
  },
})
const STATUS = { active: 'active', testing: 'testing', on_hold: 'paused', not_now: 'ignored' } as const
const moves = (a: { segmentId?: string; projectId?: string | null }) => { const s = a.segmentId && a.projectId ? segmentFor(a.segmentId) : null; return s && s.projectId !== projectFor(a.projectId!).id ? s.contactCount + s.companyCount + s.opportunityCount : 0 }
own({
  name: 'save_segment', label: 'Make or change a segment', group: 'Set up', risk: 'write', description: 'Makes a segment, which is one kind of customer, or changes it. Moving it to another project takes everything in it along. The status is only a label.',
  input: z.object({ segmentId: ref('Segment').optional().describe('Id or name. Leave out for a new one'), name, projectId: groupInput.projectId, pipelineId: ref('Pipeline').nullish(), status: z.enum(Object.keys(STATUS) as [keyof typeof STATUS]).optional(), whyNotNow: z.string().max(500).optional(), whoTheyAre: text, whoDoesNotFit: text, notes: text }),
  careful: a => moves(a) > MANY,
  title: a => `${a.segmentId ? `Change the segment "${segmentFor(a.segmentId).name}"${called(a.name)}` : `Make the segment "${a.name ?? ''}"`}${a.projectId ? ` in the project "${projectFor(a.projectId).name}"` : a.projectId === null ? ' in no project' : ''}${moves(a) ? `, with the ${moves(a)} records in it` : ''}${listed([a.status ? `status to "${SEGMENT_STATUS[STATUS[a.status]]}"` : false, a.pipelineId !== undefined && (a.pipelineId ? `pipeline to "${pick(asSeen(listPipelines), a.pipelineId, 'pipeline').name}"` : 'no pipeline'), a.whyNotNow !== undefined && `why not now to "${short(a.whyNotNow, 80)}"`, a.whoTheyAre !== undefined && 'who they are', a.whoDoesNotFit !== undefined && 'who does not fit', a.notes !== undefined && 'notes'])}`,
  run: ({ segmentId, name, projectId, pipelineId, status, whyNotNow, whoTheyAre, whoDoesNotFit, notes }) => {
    const patch = {
      ...(name && { name }), ...groups({ projectId }), ...(pipelineId !== undefined && { pipelineId: pipelineId && pick(asSeen(listPipelines), pipelineId, 'pipeline').id }), ...(status && { status: STATUS[status] }),
      ...(whyNotNow !== undefined && { ignoredReason: whyNotNow }), ...(whoTheyAre !== undefined && { icpSummary: whoTheyAre }), ...(whoDoesNotFit !== undefined && { disqualifiers: whoDoesNotFit }), ...(notes !== undefined && { notes }),
    }
    if (!segmentId && name && listSegments({ includeIgnored: true }).some(s => same(s.name, name) && s.projectId === (patch.projectId ?? null))) throw new AppError(`There is a segment called "${name}" there already`)
    return `Saved ${segmentLine(segmentId ? updateSegment(segmentFor(segmentId).id, patch) : createSegment(patch))}. It is under [Segments](/settings/segments)`
  },
})
own({
  name: 'switch_project', label: 'Look at one project', group: 'Set up', risk: 'write', available: () => !!groupsInUse()?.projects.length, description: 'Shows the owner only the people of one project on every screen, like the menu at the top left, or everybody again with null.',
  input: z.object({ projectId: ref('Project').nullable().describe('Id or name, or "none" for people without a project') }), title: a => (a.projectId === NO_PROJECT ? 'Show only people without a project' : a.projectId ? `Show only the project "${projectFor(a.projectId).name}"` : 'Show all projects'),
  run: a => {
    const none = a.projectId === NO_PROJECT, project = a.projectId && !none ? projectFor(a.projectId) : null
    if (project?.status === 'archived') throw new AppError(`"${project.name}" is archived. Bring it back first`)
    setPref('active_project', none ? NO_PROJECT : project?.id ?? null)
    return none ? 'Every screen shows only people without a project now' : project ? `Every screen shows only "${project.name}" now` : 'Every screen shows all projects now'
  },
})

const WHAT = { contacts: 'contact', companies: 'company', opportunities: 'opportunity' } as const
type Which = { what: ManyWhat; ids?: string[]; list?: string; filters?: z.infer<typeof conditionGroup>; all?: boolean }
const WAYS: Record<ManyWhat, string[]> = { contacts: ['ids', 'list', 'filters', 'all'], companies: ['ids', 'all'], opportunities: ['ids', 'filters', 'all'] }
const which = ({ what, ids, list, filters, all }: Which): string[] => asSeen(() => {
  const given = Object.entries({ ids: ids?.length, list, filters: filters?.conditions.length, all }).filter(([, v]) => v).map(([k]) => k)
  if (given.length !== 1 || !WAYS[what].includes(given[0])) throw new AppError(`Say which ${what} with one of these, and only one: ${WAYS[what].join(', ')}`)
  if (what === 'contacts') return all ? listContacts({ limit: 0 }).ids : people({ contactIds: ids, list, filters })
  if (what === 'companies') return all ? queryCompanies({ limit: 0 }).ids : [...new Set(ids)].filter(findCompany)
  return ids?.length ? [...new Set(ids)].filter(findOpportunity) : listOpportunities({ filters: filters && withIds(filters) }).map(o => o.id)
})
function stageFor(value: string, ids: string[]) {
  const chosen = new Set(ids), theirs = new Set(asSeen(() => listOpportunities()).filter(o => chosen.has(o.id)).map(o => o.pipelineId)), all = asSeen(listPipelines), exact = all.flatMap(p => p.stages).find(s => s.id === value)
  const named = all.filter(p => theirs.size !== 1 || theirs.has(p.id)).flatMap(p => p.stages.filter(s => same(s.name, value)).map(s => ({ ...s, pipeline: p.name })))
  if (!exact && named.length !== 1) throw new AppError(named.length ? `Several pipelines have a stage "${value}": ${named.map(s => `${s.pipeline} (stageId ${s.id})`).join(', ')}. Say which one by id` : `There is no stage "${value}" in ${theirs.size === 1 ? 'their pipeline' : 'any pipeline'}`)
  return (exact ?? named[0]).id
}
function found(w: Which) {
  const ids = which(w)
  if (!ids.length) throw new AppError('Nothing fits that')
  return ids
}
function wanted(what: ManyWhat, values: Record<string, unknown>, ids: string[]) {
  const fields = fieldsForMany(what, sources()), on = WHAT[what]
  if (!Object.keys(values).length) throw new AppError('Say what to set')
  return Object.entries(values).map(([at, value]) => {
    const path = at.startsWith(`${on}.`) ? at : `${on}.${at}`, field = fields.find(f => f.path === path), named = groupInput.projectId.safeParse(value).data
    if (!field) throw new AppError(`"${at}" cannot be changed for several at once. What can: ${fields.map(f => f.path).join(', ')}`)
    const to = !named ? value : path === `${on}.project_id` ? projectFor(named).id : path === `${on}.segment_id` ? segmentFor(named).id : path === 'opportunity.stage_id' ? stageFor(named, ids) : value
    return { path, to, said: `${field.label.toLowerCase()} to ${to == null || to === '' ? 'nothing' : `"${short([to].flat().map(v => field.options?.find(o => o.value === v)?.label ?? String(v)).join(', '), 80)}"`}` }
  })
}
own({
  name: 'change_many', label: 'Change many at once', group: 'Contacts', risk: 'write', description: 'Sets fields of many contacts, companies or opportunities at once, such as their project, segment, source, stage or a custom field. Say which ones in one way: ids, list, filters or all. Automations do not start because of it. Tags have tag_people.',
  input: z.object({
    what: z.enum(Object.keys(WHAT) as [ManyWhat]), ids: z.array(id).max(5000).optional(), list: who.list, filters: conditionGroup.optional().describe('Of contacts, or of opportunities with opportunity.stage_id, pipeline_id, status or project_id'), all: z.boolean().optional().describe('Every one there is, without cold leads'),
    values: z.record(z.string().max(200), z.unknown()).describe('By field, like {"contact.project_id":"Marketing"}. null empties it'),
  }),
  careful: a => found(a).length > MANY,
  title: a => { const ids = found(a), n = ids.length; return `Set ${wanted(a.what, a.values, ids).map(v => v.said).join(' and ')} for ${n.toLocaleString('en-US')} ${n === 1 ? WHAT[a.what] : a.what}` },
  run: async a => {
    const ids = found(a), { was } = await editMany(a.what, { ids, values: Object.fromEntries(wanted(a.what, a.values, ids).map(v => [v.path, v.to])) })
    return `Done. ${was.length} of ${ids.length} changed${was.length < ids.length ? ', the others had it already' : ''}`
  },
})
