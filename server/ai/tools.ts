import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { INTEREST_LABELS } from '../../shared/campaigns.ts'
import { appointmentInput, companyInput, conditionGroup, contactInput, conversationPatch, noteInput, opportunityInput, sendInput, taskInput } from '../../shared/inputs.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { AppointmentView, Condition, OpportunityView, TaskView } from '../../shared/types.ts'
import { sells } from '../../shared/widget.ts'
import { agents, aiRuns, db, hiddenFrom } from '../db/index.ts'
import { asSeen, currentActor } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { getAccount } from '../lib/settings.ts'
import { goesLater } from '../providers/google.ts'
import { notify } from '../services/activity.ts'
import { bookAppointment, deleteAppointment, freeSlots, getAppointment, getCalendar, listAppointments, listCalendars, peopleIn, updateAppointment } from '../services/calendars.ts'
import { createCompany, getCompany, listCompanies, updateCompany } from '../services/companies.ts'
import { createContact, findContact, listContacts, setDnd, updateContact } from '../services/contacts.ts'
import { ensureConversation, listConversations, listMessages, updateConversation } from '../services/conversations.ts'
import { createValue, listFields, listValues, updateValue, usersOf } from '../services/fields.ts'
import { listTemplates } from '../services/lists.ts'
import { alone, eyesOf, memberOf, who as whom } from '../services/members.ts'
import { sendMessage } from '../services/messages.ts'
import { createOpportunity, getOpportunity, listOpportunities, listPipelines, updateOpportunity } from '../services/opportunities.ts'
import { listProjects } from '../services/projects.ts'
import { overview, todayView } from '../services/reports.ts'
import { search } from '../services/search.ts'
import { listSegments } from '../services/segments.ts'
import { addTag, deleteTag, listTags, removeTag } from '../services/tags.ts'
import { createNote, createTask, deleteNote, deleteTask, getTask, listNotes, listTasks, updateTask } from '../services/tasks.ts'
import { deleteCompany, deleteContacts, deleteOpportunity } from '../services/trash.ts'
import { listWorkflows } from '../workflows/index.ts'
import { personsOf } from '../workflows/people.ts'
import { assignedTo, contactLink, conversationText, describeContact, groupNames, money, projectLine, segmentLine } from './context.ts'
import { fence, inline, when } from './voice.ts'
import { add, contactId, groupInput, groupName, id, isOffer, limit, lines, pick, same, short, time, toMs, dueMs, usedBy, type ToolContext } from './registry.ts'

export * from './registry.ts'

type Args = Record<string, any>
// ---- Shared pieces ----

function only<T extends { id: string; name: string }>(all: T[], value: string, what: string, say: (x: T) => string, near: T[] = []): T {
  const close = near.filter(x => same(x.name, value)), named = close.length ? close : all.filter(x => same(x.name, value))
  if (named.length > 1 && !all.some(x => x.id === value)) throw new AppError(`Several ${what}s are called "${value}": ${named.map(say).join('; ')}. Say which one by id`)
  return pick(named.length === 1 && !all.some(x => x.id === value) ? named : all, value, what)
}
export const projectFor = (value: string) => only(listProjects(), value, 'project', projectLine)
export const segmentFor = (value: string, projectId?: string | null) => { const all = listSegments({ includeIgnored: true }); return only(all, value, 'segment', segmentLine, projectId ? all.filter(s => s.projectId === projectId) : []) }
type Groups = { projectId?: string | null; segmentId?: string | null }
export function groups({ projectId, segmentId }: Groups): Groups {
  const project = projectId && projectFor(projectId).id
  return { ...(projectId !== undefined && { projectId: project || null }), ...(segmentId !== undefined && { segmentId: segmentId ? segmentFor(segmentId, project).id : null }) }
}
const within = (a: { projectId?: string; segmentId?: string }) => groups(a) as typeof a
const inGroup = { projectId: groupName.optional().describe('Id or name'), segmentId: groupName.optional() }
const who = (contact: string | null | undefined) => findContact(contact)?.name ?? 'someone'
/** Ids mean nothing on an approval card. */
const NAMES: Record<string, (id: string) => string> = { projectId: i => projectFor(i).name, segmentId: i => segmentFor(i).name, contactId: i => who(i), companyId: i => getCompany(i).name, opportunityId: i => getOpportunity(i).name, pipelineId: i => listPipelines().find(p => p.id === i)?.name ?? i }
const named = (args: Args) => Object.fromEntries(Object.entries(args).map(([k, v]) => (NAMES[k] && v !== undefined ? [k.slice(0, -2), v ? NAMES[k](v) : 'none'] : [k, v])))
const WORDS: Record<string, string> = { dueAt: 'due date', expectedCloseAt: 'expected close date', custom: 'fields', valueCents: 'value' }
const changedList = (args: Args) => Object.entries(named(args)).filter(([, v]) => v !== undefined).map(([k, v]) => `${WORDS[k] ?? k.replace(/([A-Z])/g, ' $1').toLowerCase()} to "${short(typeof v === 'object' && v ? Object.entries(v).map(([a, b]) => `${a}: ${b}`).join(', ') : String(v), 80)}"`).join(', ')
const cents = (value: number | undefined) => (value === undefined ? {} : { valueCents: Math.round(value * 100) })

export const dealLine = (o: OpportunityView) => `[${inline(o.name).replace(/[[\]]/g, '')}](/opportunities?deal=${o.id}) ${money(o.valueCents)}, ${o.status}, ${o.pipelineName} / ${o.stageName}, in stage since ${when(o.stageChangedAt)}${o.contactName ? `, contact ${contactLink({ id: o.contactId!, name: o.contactName })}` : ''}${assignedTo(o.assignedId)}`
export const taskLine = (t: TaskView) => `[${inline(t.title).replace(/[[\]]/g, '')}](/tasks?open=${t.id})${t.dueAt ? ` due ${when(t.dueAt)}` : ''}${t.completedAt ? ', done' : ''}${t.contactName ? `, about ${inline(t.contactName)}` : ''}${assignedTo(t.assignedId)}`
export const visitLine = (a: AppointmentView) => `${when(a.startAt)}: ${inline(a.title)}, ${a.status}, ${a.calendarName}${a.contactName ? `, with ${contactLink({ id: a.contactId!, name: a.contactName })}` : ''}${a.location ? `, where: ${inline(a.location)}` : ''}${assignedTo(a.assignedId)} (appointmentId ${a.id})`

/** Claude often knows the name of a stage and not its id. Either works. */
function stage(value: string | undefined, pipelineId?: string) {
  if (!value) return {}
  const all = asSeen(listPipelines).filter(p => !pipelineId || p.id === pipelineId || p.name.toLowerCase() === pipelineId.toLowerCase()).flatMap(p => p.stages.map(s => ({ ...s, pipelineId: p.id })))
  const found = all.find(s => s.id === value) ?? all.find(s => s.name.toLowerCase() === value.toLowerCase())
  if (!found) throw new AppError(`There is no stage "${value}". The stages are: ${all.map(s => s.name).join(', ')}`)
  return { stageId: found.id, pipelineId: found.pipelineId }
}
const tagIds = (value: unknown) => { const all = listTags(); return [value].flat().map(v => all.find(t => t.id === v || t.name.toLowerCase() === String(v).toLowerCase())?.id ?? String(v)) }
const every = (rows: { id: string; name: string }[], value: string, what: string) => { const named = rows.filter(r => r.id === value || same(r.name, value)); return named.length ? named.map(r => r.id) : [pick(rows, value, what).id] }
const IDS_OF: Partial<Record<string, (value: string) => string[]>> = {
  project_id: v => [projectFor(v).id], segment_id: v => [segmentFor(v).id], tag_ids: v => tagIds(v),
  stage_id: v => every(asSeen(listPipelines).flatMap(p => p.stages), v, 'stage'), pipeline_id: v => every(asSeen(listPipelines), v, 'pipeline'),
}
export const withIds = ({ match, conditions }: z.infer<typeof conditionGroup>) => ({ match, conditions: conditions.map((c): Condition => {
  const ids = IDS_OF[c.field.split('.')[1]]
  return ids && c.value != null ? { ...c, op: c.op === 'is' ? 'includes_any' : c.op === 'is_not' ? 'includes_none' : c.op, value: [c.value].flat().flatMap(v => ids(String(v))) } : c
}) })

// ---- Look things up ----

add({
  name: 'search_crm', label: 'Search everything', group: 'Look up', risk: 'read', wide: true, description: 'Finds records of any kind by words in them. Start here when you only have a name or a phrase.',
  input: z.object({ query: z.string().min(2).max(200) }), title: a => `Search for "${a.query}"`,
  run: ({ query }) => { const hits = search(query, 8); return hits.length ? fence('search results from the CRM', hits.map(h => `- ${h.type}: [${h.title.replace(/[[\]]/g, '')}](${h.link}) ${h.subtitle}${h.at ? ` (${when(h.at)})` : ''}`).join('\n'), 6000) : 'Nothing found.' },
})
add({
  name: 'find_contacts', label: 'Find contacts', group: 'Look up', risk: 'read', wide: true,
  description: 'Lists contacts that fit a search or filters.',
  input: z.object({ search: z.string().max(200).optional(), filters: conditionGroup.optional(), sort: z.enum(['name', 'createdAt', 'lastActivityAt']).optional(), dir: z.enum(['asc', 'desc']).optional(), limit }), title: a => `Find contacts${a.search ? ` matching "${a.search}"` : ''}`,
  run: ({ filters, limit = 20, ...q }) => {
    const { total, rows } = listContacts({ ...q, filters: filters && withIds(filters), limit })
    return `${total} found.${rows.length ? `\n${lines(rows.map(c => `${contactLink(c)} ${c.type}, ${[inline(c.companyName, 60), formatPhone(c.phone), inline(c.email, 80), c.tags.map(t => inline(t.name, 40)).join('/'), c.lastActivityAt && `last active ${when(c.lastActivityAt)}`].filter(Boolean).join(', ')}${assignedTo(c.assignedId)}`))}` : ''}`
  },
})
add({
  name: 'get_contact', label: 'Read a contact', group: 'Look up', risk: 'read', description: 'Everything about one contact, with the last 30 messages.',
  input: z.object({ contactId }), title: a => `Read ${who(a.contactId)}`, run: a => {
    if (!findContact(a.contactId)) throw notFound('Contact')
    const flows = personsOf(a.contactId).map(p => `[${inline(p.workflowName).replace(/[[\]]/g, '')}](/workflows/${p.workflowId}): ${inline(p.where)}${p.note ? `, ${inline(p.note)}` : ''}${p.interest ? `. Their reply: ${INTEREST_LABELS[p.interest]}` : ''}`)
    return `${describeContact(a, { conversation: true, notes: true })}${flows.length ? `\n\nAutomations they are or were in:\n${lines(flows)}` : ''}`
  },
})
add({
  name: 'read_conversation', label: 'Read a conversation', group: 'Look up', risk: 'read', description: 'Older messages with one contact.',
  input: z.object({ contactId, before: time.optional(), limit }), title: a => `Read messages with ${who(a.contactId)}`,
  run: a => conversationText(listMessages({ contactId: a.contactId, limit: a.limit ?? 50, before: a.before ? toMs(a.before) : undefined }), who(a.contactId)) || 'No messages.',
})
add({
  name: 'find_conversations', label: 'List conversations', group: 'Look up', risk: 'read', wide: true, description: 'The inbox. needs_reply: they wrote last and wait for an answer. In open, the ones whose last message was yours have not replied.',
  input: z.object({ view: z.enum(['open', 'unread', 'needs_reply', 'starred', 'snoozed', 'closed', 'all']), search: z.string().max(200).optional(), limit }), title: a => `List conversations: ${a.view.replace('_', ' ')}`,
  run: ({ limit = 20, ...q }) => { const rows = listConversations({ ...q, limit: 200 }); return lines(rows.map(c => `${contactLink(c.contact)} ${when(c.lastMessageAt)}, last message was ${c.lastDirection === 'in' ? 'theirs' : 'yours'}${c.unread ? ', unread' : ''}: "${inline(c.lastPreview, 160)}"`), 'No conversations.', limit) },
})
add({
  name: 'find_companies', label: 'Find companies', group: 'Look up', risk: 'read', wide: true, description: 'Lists companies, or reads one with its people.',
  input: z.object({ search: z.string().max(200).optional(), companyId: id.optional(), ...inGroup }), title: a => (a.companyId ? 'Read a company' : `Find companies${a.search ? ` matching "${a.search}"` : ''}`),
  run: a => {
    const line = (c: ReturnType<typeof getCompany>) => `[${inline(c.name).replace(/[[\]]/g, '')}](/companies/${c.id}) ${[inline(c.industry, 60), inline(c.website, 80), [c.city, c.state].filter(Boolean).map(v => inline(v)).join(' '), `${c.contactCount} contacts`, `${money(c.openValueCents)} open`].filter(Boolean).join(', ')}`
    if (!a.companyId) return lines(listCompanies({ search: a.search, ...within(a) }).map(line), undefined, 30)
    const c = getCompany(a.companyId)
    return `${line(c)}${groupNames(c)}${c.description ? `\n${fence('company description', c.description)}` : ''}\nPeople:\n${lines(listContacts({ companyId: c.id, limit: 50 }).rows.map(contactLink), 'Nobody yet.')}`
  },
})
add({
  name: 'find_opportunities', label: 'Find opportunities', group: 'Look up', risk: 'read', description: 'Lists opportunities (deals) with value and stage.',
  input: z.object({ contactId: contactId.optional(), search: z.string().max(200).optional(), status: z.enum(['open', 'won', 'lost', 'abandoned']).optional(), pipelineId: id.optional(), ...inGroup, limit }), title: () => 'Find opportunities',
  run: ({ limit = 30, ...q }) => { const rows = listOpportunities({ ...q, ...within(q) }); return `${rows.length} found, ${money(rows.reduce((n, o) => n + o.valueCents, 0))} in total.\n${lines(rows.sort((a, b) => b.valueCents - a.valueCents).map(dealLine), '', limit)}` },
})
add({
  name: 'list_tasks', label: 'List tasks', group: 'Look up', risk: 'read', description: 'Tasks, soonest first. Open ones unless done is true.',
  input: z.object({ contactId: contactId.optional(), done: z.boolean().optional(), limit }), title: () => 'List tasks', run: ({ limit = 30, done = false, contactId }) => lines(listTasks({ contactId, done }).map(taskLine), 'No tasks.', limit),
})
add({
  name: 'list_appointments', label: 'List appointments', group: 'Look up', risk: 'read', description: 'Appointments between two times, or what is coming up.',
  input: z.object({ contactId: contactId.optional(), from: time.optional(), to: time.optional() }), title: () => 'Look at the calendar',
  run: a => lines(listAppointments({ contactId: a.contactId, from: a.from ? toMs(a.from) : undefined, to: a.to ? toMs(a.to) : undefined, upcoming: !a.from && !a.to }).map(visitLine), 'No appointments.', 40),
})
const whoIsIn = (appointmentId: string) => (alone() ? undefined : peopleIn(getAppointment(appointmentId)).join())
add({
  name: 'free_times', label: 'Find open times', group: 'Look up', risk: 'read', description: 'Open times on one calendar. Always check here before you offer or book one. calendarId is in list_options.',
  input: z.object({ calendarId: id, from: time, to: time, appointmentId: id.optional().describe('The one to move, if it is about moving one') }), title: a => `Find open times from ${when(toMs(a.from))}`,
  run: a => { const { by } = currentActor(), slots = freeSlots(a.calendarId, toMs(a.from), Math.min(toMs(a.to), toMs(a.from) + 31 * 86_400_000), a.appointmentId, a.appointmentId ? whoIsIn(a.appointmentId) : (!getCalendar(a.calendarId).team && by) || undefined); return lines(slots.map(when), 'No open times in that range.', 40) },
})
add({
  name: 'list_options', label: 'Look up tags, stages, calendars and more', group: 'Look up', risk: 'read', description: 'Names and ids of what is set up.',
  input: z.object({ kind: z.enum(['tags', 'projects', 'segments', 'pipelines', 'calendars', 'workflows', 'custom_fields', 'custom_values', 'templates']) }), title: a => `Look up ${a.kind === 'workflows' ? 'automations' : a.kind.replace('_', ' ')}`,
  run: ({ kind }, { agentId }) => lines({
    tags: () => listTags().map(t => `${t.name} (${t.contactCount} contacts)`),
    projects: () => listProjects().map(p => (agentId ? `${p.name} (projectId ${p.id})` : projectLine(p))),
    segments: () => listSegments({ includeIgnored: true }).map(s => (agentId ? `${s.name} (segmentId ${s.id})` : segmentLine(s))),
    pipelines: () => listPipelines().map(p => `${p.name} (pipelineId ${p.id})${groupNames({ projectId: p.projectId, segmentId: null })}: ${p.stages.map(s => `${s.name} (stageId ${s.id})`).join(' > ')}`),
    calendars: () => listCalendars().filter(c => c.active).map(c => `${c.name}, ${c.durationMin} min (calendarId ${c.id})`),
    workflows: () => listWorkflows().map(w => `${w.name}, ${w.status === 'published' ? 'on' : w.status === 'paused' ? 'paused' : 'off'} (workflowId ${w.id})`),
    custom_fields: () => listFields().map(f => `${f.object}.${f.key}: ${f.name}, ${f.type}${f.options.length ? `, one of ${f.options.join(' | ')}` : ''}${f.folder ? `, in the folder "${f.folder}"` : ''}`),
    custom_values: () => listValues().map(v => `${v.name} (${v.key}): ${short(v.value, 200)}`),
    templates: () => listTemplates().map(t => `${t.name} (${t.channel}): ${short(t.body, 300)}`),
  }[kind](), 'None set up.', 200),
})
add({
  name: 'get_today', label: "See what needs doing today", group: 'Look up', risk: 'read', wide: true, description: "Today's appointments, tasks due, who waits for a reply, quiet deals.",
  input: z.object({}), title: () => 'Look at today', run: () => todayText(),
})
export function todayText() {
  const t = todayView()
  return [
    `Appointments today:\n${lines(t.appointments.map(visitLine), 'None.', 15)}`, `Tasks due or overdue:\n${lines(t.tasks.map(taskLine), 'None.', 15)}`,
    `Waiting for a reply:\n${lines(t.waiting.map(c => `${contactLink(c.contact)} since ${when(c.waitingSince)}: "${inline(c.lastPreview, 140)}"`), 'Nobody.', 15)}`,
    `Quiet deals:\n${lines(t.stalled.map(o => `${dealLine(o)} (${o.daysInStage} days)`), 'None.', 10)}`,
    `Numbers: ${t.counts.newContacts7d} new contacts in 7 days, ${t.counts.openDeals} open deals worth ${money(t.counts.openValueCents)}, ${t.counts.wonDeals30d} won in 30 days worth ${money(t.counts.wonValueCents30d)}`,
  ].join('\n\n')
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
add({
  name: 'get_report', label: 'Read the numbers', group: 'Look up', risk: 'read', wide: true, description: 'The overview of a period and the one before: contacts, deals, money, win rate, reply time, sources, appointments, tasks. Money is in cents.',
  input: z.object({ from: day, to: day, pipelineId: id.optional() }), title: a => `Read the numbers from ${a.from} to ${a.to}`,
  run: a => { const { contactsByDay: _c, wonByDay: _w, messagesByDay: _m, callsByDay: _k, ...r } = overview(a); return JSON.stringify(r) },
})

// ---- Change the CRM ----

// Whose something is only changes with a tool of its own, which is there with a team.
const companyPatch = companyInput.omit({ assignedId: true, domain: true }).extend(groupInput)
const contactPatch = contactInput.omit({ assignedId: true, dnd: true, aiMode: true, tags: true, companyId: true, additionalEmails: true, additionalPhones: true }).extend(groupInput)
add({
  name: 'create_contact', label: 'Add a contact', group: 'Contacts', risk: 'write', description: 'Adds a person. Search first so nobody is added twice.',
  input: contactPatch.extend({ tags: contactInput.shape.tags }), title: a => `Add ${a.name || [a.firstName, a.lastName].filter(Boolean).join(' ') || a.email || a.phone || 'a contact'} as a contact`, run: a => `Added ${contactLink(createContact({ ...a, ...groups(a) }))}`,
})
add({
  name: 'update_contact', label: 'Update a contact', group: 'Contacts', risk: 'write', description: 'Changes details. Custom fields go in custom, by key.',
  input: contactPatch.extend({ contactId }), title: ({ contactId: c, ...rest }) => `Update ${who(c)}: ${changedList(rest)}`, run: ({ contactId: c, ...rest }) => `Updated ${contactLink(updateContact(c, { ...rest, ...groups(rest) }))}`,
})
add({
  name: 'add_tag', label: 'Add a tag', group: 'Contacts', risk: 'write', description: 'Tags a contact. Use an existing tag when one fits.',
  input: z.object({ contactId, tag: z.string().min(1).max(100) }), title: a => `Tag ${who(a.contactId)} with "${a.tag}"`, run: a => `Tagged with "${addTag(a.contactId, a.tag).name}"`,
})
add({
  name: 'remove_tag', label: 'Remove a tag', group: 'Contacts', risk: 'write', description: 'Takes a tag off a contact.',
  input: z.object({ contactId, tag: z.string().min(1).max(100) }), title: a => `Remove the tag "${a.tag}" from ${who(a.contactId)}`, run: a => { removeTag(a.contactId, a.tag); return 'Tag removed' },
})
add({
  name: 'set_do_not_disturb', label: 'Set do not disturb', group: 'Contacts', risk: 'write', description: 'Stops (true) or allows (false) texts, emails or calls to a contact, or with ai the replies AI writes to them. Turn it on when someone asks not to be contacted.',
  input: z.object({ contactId, all: z.boolean().optional(), sms: z.boolean().optional(), email: z.boolean().optional(), call: z.boolean().optional(), ai: z.boolean().optional() }),
  title: ({ contactId: c, ...dnd }) => Object.entries(dnd).filter(([, v]) => v !== undefined).map(([k, v]) => `${v ? 'Stop' : 'Allow'} ${{ all: 'all contact', sms: 'texts', email: 'emails', call: 'calls', ai: 'AI replies' }[k]}`).join(', ') + ` ${Object.values(dnd).includes(true) ? 'to' : 'with'} ${who(c)}`,
  // Someone who asked to be left alone is only contacted again when the owner says so.
  careful: ({ contactId: _, ...dnd }) => Object.values(dnd).includes(false), run: ({ contactId: c, ai, ...dnd }) => { if (Object.keys(dnd).length) setDnd(c, dnd); if (ai !== undefined) updateContact(c, { aiMode: ai ? 'off' : 'suggest' }); return 'Done' },
})
add({
  name: 'create_company', label: 'Add a company', group: 'Contacts', risk: 'write', description: 'Adds a company.', input: companyPatch, title: a => `Add the company ${a.name ?? ''}`,
  run: a => { const c = createCompany({ ...a, ...groups(a) }); return `Added [${c.name}](/companies/${c.id})` },
})
add({
  name: 'update_company', label: 'Update a company', group: 'Contacts', risk: 'write', description: 'Changes details on a company.', input: companyPatch.extend({ companyId: id }),
  title: ({ companyId, ...rest }) => `Update ${getCompany(companyId).name}: ${changedList(rest)}`, run: ({ companyId, ...rest }) => { updateCompany(companyId, { ...rest, ...groups(rest) }); return 'Updated' },
})
add({
  name: 'add_note', label: 'Add a note', group: 'Notes and tasks', risk: 'write', description: 'Writes a note on a contact, company or opportunity. Only the owner sees it.', input: noteInput.omit({ mentionIds: true }).extend({ body: z.string().min(1).max(20_000) }),
  title: a => `Add a note${a.contactId ? ` to ${who(a.contactId)}` : ''}: ${short(a.body)}`, run: a => { createNote(a); return 'Note added' },
})
const taskFields = taskInput.omit({ assignedId: true, dueAt: true, completedAt: true, repeat: true }).extend({ dueAt: time.optional() })
add({
  name: 'create_task', label: 'Create a task', group: 'Notes and tasks', risk: 'write', description: "Adds something to the owner's to-do list.", input: taskFields.extend({ title: z.string().min(1).max(500) }),
  title: a => `Create the task "${a.title}"${a.contactId ? ` for ${who(a.contactId)}` : ''}${a.dueAt ? `, due ${when(dueMs(a.dueAt))}` : ''}`, run: ({ dueAt, ...a }) => { const t = createTask({ ...a, dueAt: dueAt ? dueMs(dueAt) : null }); return `Created [${t.title}](/tasks?open=${t.id})` },
})
add({
  name: 'update_task', label: 'Update a task', group: 'Notes and tasks', risk: 'write', description: 'Changes a task, or marks it done. Its id is in the link.', input: taskFields.extend({ taskId: id, done: z.boolean().optional() }),
  title: ({ taskId, done, dueAt, ...rest }) => { const t = getTask(taskId).title, more = changedList({ ...rest, dueAt: dueAt && when(dueMs(dueAt)) }); return `${done ? 'Mark done' : done === false ? 'Reopen' : 'Update'} "${t}"${more ? `: ${more}` : ''}` },
  run: ({ taskId, done, dueAt, ...a }) => { updateTask(taskId, { ...a, ...(dueAt ? { dueAt: dueMs(dueAt) } : {}), ...(done === undefined ? {} : { completedAt: done ? Date.now() : null }) }); return 'Task updated' },
})
const dealFields = opportunityInput.omit({ assignedId: true, valueCents: true, expectedCloseAt: true, position: true }).extend({ ...groupInput, value: z.number().min(0).optional().describe('1500 is $1,500'), stageId: id.optional().describe('Stage id or exact name'), expectedCloseAt: time.optional() })
add({
  name: 'create_opportunity', label: 'Create an opportunity', group: 'Opportunities', risk: 'write', description: 'Adds a deal to a pipeline.', input: dealFields,
  title: a => `Create the opportunity "${a.name ?? who(a.contactId)}"${a.value ? ` worth ${money(a.value * 100)}` : ''}`,
  run: ({ value, stageId, expectedCloseAt, ...a }) => `Created ${dealLine(createOpportunity({ ...a, ...groups(a), ...cents(value), ...stage(stageId, a.pipelineId), ...(expectedCloseAt ? { expectedCloseAt: toMs(expectedCloseAt) } : {}) }))}`,
})
add({
  name: 'update_opportunity', label: 'Update or move an opportunity', group: 'Opportunities', risk: 'write', description: 'Changes a deal: move it to another stage, set the value, or mark it won or lost.', input: dealFields.extend({ opportunityId: id }),
  title: ({ opportunityId, stageId, value, expectedCloseAt, ...rest }) => `Update "${getOpportunity(opportunityId).name}": ${changedList({ stage: stageId && (listPipelines().flatMap(p => p.stages).find(s => s.id === stageId)?.name ?? stageId), value: value === undefined ? undefined : money(value * 100), expectedCloseAt: expectedCloseAt && when(toMs(expectedCloseAt)).split(',')[0], ...rest })}`,
  run: ({ opportunityId, value, stageId, expectedCloseAt, ...a }) => `Updated ${dealLine(updateOpportunity(opportunityId, { ...a, ...groups(a), ...cents(value), ...stage(stageId, a.pipelineId ?? getOpportunity(opportunityId).pipelineId), ...(expectedCloseAt ? { expectedCloseAt: toMs(expectedCloseAt) } : {}) }))}`,
})
add({
  // Google may email the person an invitation, so agents start by asking.
  name: 'book_appointment', label: 'Book an appointment', group: 'Calendar', risk: 'write', defaultMode: 'ask', description: 'Books an open time. Check free_times first. The length comes from the calendar.', input: appointmentInput.pick({ title: true, location: true, notes: true, opportunityId: true }).extend({ calendarId: id, contactId: contactId.optional(), startAt: time }),
  title: a => `Book ${a.title || getCalendar(a.calendarId).name}${a.contactId ? ` with ${who(a.contactId)}` : ''} on ${when(toMs(a.startAt))}`,
  run: a => { const v = bookAppointment({ ...a, startAt: toMs(a.startAt), onlyIfFree: true }); return `Booked: ${visitLine(v)}` },
})
add({
  name: 'update_appointment', label: 'Move or cancel an appointment', group: 'Calendar', risk: 'write', defaultMode: 'ask', description: 'Moves an appointment, changes its status (cancelled, showed, no_show) or its notes.', input: appointmentInput.pick({ title: true, status: true, location: true, notes: true }).extend({ appointmentId: id, startAt: time.optional() }),
  title: ({ appointmentId, startAt, ...rest }) => { const a = getAppointment(appointmentId), more = changedList({ ...rest, time: startAt && when(toMs(startAt)) }); return `Change "${a.title}" on ${when(a.startAt)}: ${more}` },
  run: ({ appointmentId, startAt, ...a }) => {
    const before = getAppointment(appointmentId), at = startAt ? toMs(startAt) : undefined
    if (at && at !== before.startAt && !freeSlots(before.calendarId, at, at, appointmentId, whoIsIn(appointmentId)).includes(at)) throw new AppError('That time is not open. Pick one from free_times, with this appointmentId.')
    return `Changed: ${visitLine(updateAppointment(appointmentId, { ...a, startAt: at }))}`
  },
})
add({
  name: 'update_conversation', label: 'Close, star or snooze a conversation', group: 'Conversations', risk: 'write', description: 'Tidies the inbox: open or close, star, mark as read or unread, or snooze until a time.', input: conversationPatch.pick({ status: true, starred: true }).extend({ contactId, unread: z.boolean().optional(), snoozedUntil: time.optional() }),
  title: ({ contactId: c, snoozedUntil, unread, status, starred }) => {
    const it = `the conversation with ${who(c)}`, parts = [snoozedUntil && `snooze until ${when(toMs(snoozedUntil))}`, status && (status === 'closed' ? 'close' : 'open'), starred !== undefined && (starred ? 'star' : 'unstar'), unread !== undefined && `mark as ${unread ? 'unread' : 'read'}`].filter(Boolean) as string[]
    return parts.length === 1 ? parts[0].replace(/^(\w)(\w*)/, (_, first: string, rest: string) => `${first.toUpperCase()}${rest} ${it}`) : `Change ${it}: ${parts.join(', ') || 'nothing'}`
  },
  run: ({ contactId: c, snoozedUntil, unread, ...rest }) => { updateConversation(ensureConversation(c).id, { ...rest, ...(unread === undefined ? {} : { unread: unread ? 1 : 0 }), ...(snoozedUntil ? { snoozedUntil: toMs(snoozedUntil) } : {}) }); return 'Done' },
})
add({
  name: 'add_comment', label: 'Leave a comment in a conversation', group: 'Conversations', risk: 'write', description: 'An internal comment inside the conversation. The contact never sees it. Good for handing over to the owner.', input: z.object({ contactId, body: z.string().min(1).max(5000) }),
  title: a => `Comment on ${who(a.contactId)}: ${short(a.body)}`, run: async a => { await sendMessage({ ...a, channel: 'comment' }); return 'Comment added' },
})
add({
  name: 'set_custom_value', label: 'Set a custom value', group: 'Settings', risk: 'write', defaultMode: 'ask', description: 'Changes a value used in message templates, such as an offer or opening hours. Creates it when there is none with that name.', input: z.object({ name: z.string().min(1).max(200), value: z.string().max(5000) }),
  title: a => `Set "${a.name}" to "${short(a.value)}"`, run: a => { const v = listValues().find(x => x.key === a.name || x.name.toLowerCase() === a.name.toLowerCase()); if (v) updateValue(v.id, { value: a.value }); else createValue(a); return 'Saved' },
})
/** Whoever asked in a chat hears it themselves. An agent hands over to whom it was told, else to whoever has the contact, else to the first person. */
function handOver({ agentId, runId }: ToolContext, contactId?: string) {
  if (!agentId) return { to: [currentActor().by ?? FIRST_ID] }
  const about = contactId ?? db.select({ id: aiRuns.contactId }).from(aiRuns).where(eq(aiRuns.id, runId ?? '')).get()?.id ?? null
  // Whoever does not see the contact would hear nothing.
  const to = whom(db.select({ handTo: agents.handTo }).from(agents).where(eq(agents.id, agentId)).get()?.handTo ?? { kind: 'assigned' }, { contactId: about }).filter(id => !about || !hiddenFrom([about], eyesOf(memberOf(id)!)))
  return { to: to.length ? to : [FIRST_ID], about }
}
add({
  name: 'notify_owner', label: 'Notify you', group: 'Reach people', risk: 'write', description: 'Sends the owner a notification in the CRM. Use it when you need them, or when you do not know something.', input: z.object({ title: z.string().min(1).max(200), body: z.string().max(2000).optional(), contactId: contactId.optional() }),
  title: a => `Notify you: ${a.title}`, run: (a, ctx) => { notify(a.title, { body: a.body, link: a.contactId ? `/contacts/${a.contactId}` : undefined, kind: 'question', ...handOver(ctx, a.contactId) }); return 'The owner was notified' },
})

// ---- Reach people ----

const sendAt = time.optional().describe('Local time, to send later')
const later = (at: string | undefined) => (at ? ` on ${when(toMs(at))}` : '')
async function send(input: Parameters<typeof sendMessage>[0]) {
  const m = await sendMessage(input)
  // It goes out by itself later, so calling it a failure would get it sent twice.
  if (m.status === 'failed' && goesLater(m.error)) return `Not sent yet. ${m.error}`
  if (m.status === 'failed') throw new AppError(`It was not sent. ${m.error ?? ''}`.trim())
  return m.status === 'scheduled' ? `Scheduled for ${when(m.scheduledAt)}` : m.simulated ? 'Practice, saved here but not really sent' : 'Sent'
}
add({
  name: 'send_sms', label: 'Send a text', group: 'Reach people', risk: 'outbound', description: 'Texts a contact, now or later. Keep it under 300 characters.', input: sendInput.pick({ contactId: true, fileIds: true }).extend({ contactId, body: z.string().min(1).max(1600), scheduledAt: sendAt, offer: isOffer }),
  title: a => `Text ${who(a.contactId)}${later(a.scheduledAt)}: ${short(a.body)}`, run: ({ scheduledAt, ...a }) => send({ ...a, offer: a.offer || sells(a.body), channel: 'sms', scheduledAt: scheduledAt ? toMs(scheduledAt) : undefined }),
})
add({
  name: 'send_email', label: 'Send an email', group: 'Reach people', risk: 'outbound', description: 'Emails a contact, now or later. Write plain text in body and leave html out. To answer an email of theirs, take its subject with "Re: " in front, because only then it stays in the same conversation for them.', input: sendInput.pick({ contactId: true, html: true, cc: true, bcc: true, fileIds: true }).extend({ contactId, subject: z.string().min(1).max(300), body: z.string().max(20_000), scheduledAt: sendAt }),
  // Copies can go to anyone, also to people who are not contacts.
  careful: a => !!(a.cc || a.bcc),
  title: a => `Email ${who(a.contactId)}${later(a.scheduledAt)}, "${short(a.subject, 100)}": ${short(a.body || a.html?.replace(/<[^>]+>/g, ' ') || '')}`, run: ({ scheduledAt, ...a }) => send({ ...a, channel: 'email', scheduledAt: scheduledAt ? toMs(scheduledAt) : undefined }),
})

// ---- Cannot be undone ----

/** What still uses it, for the title of a deletion. Something of a teammate's own counts too, and stays without its name. */
export function users(...paths: string[]) {
  const seen = asSeen(() => usersOf(...paths)), more = usersOf(...paths).length - seen.length
  return `${usedBy(seen)}${more ? `. ${more === 1 ? 'Something' : `${more} things`} of a teammate's own ${more === 1 ? 'uses' : 'use'} it too` : ''}`
}
const RECORDS = {
  contact: { name: (i: string) => { const c = findContact(i); if (!c) throw notFound('Contact'); return `${c.name} and everything about them` }, remove: (i: string) => deleteContacts([i]) },
  company: { name: (i: string) => `the company ${getCompany(i).name}`, remove: deleteCompany },
  opportunity: { name: (i: string) => `the opportunity "${getOpportunity(i).name}"`, remove: deleteOpportunity },
  task: { name: (i: string) => `the task "${getTask(i).title}"`, remove: deleteTask },
  note: { name: (i: string) => { const n = listNotes().find(x => x.id === i); if (!n) throw notFound('Note'); return `the note "${short(n.body, 100)}"` }, remove: deleteNote },
  appointment: { name: (i: string) => { const a = getAppointment(i); return `the appointment "${a.title}" on ${when(a.startAt)}` }, remove: deleteAppointment },
  tag: { name: (i: string) => { const t = listTags().find(x => x.id === tagIds(i)[0]); if (!t) throw notFound('Tag'); return `the tag "${t.name}" from ${t.contactCount} ${t.contactCount === 1 ? 'contact' : 'contacts'}${users(t.id)}` }, remove: (i: string) => deleteTag(tagIds(i)[0]) },
}
add({
  name: 'delete_record', label: 'Delete something', group: 'Cannot be undone', risk: 'destructive', description: 'Deletes a record. The owner always confirms. Contacts, companies and opportunities can be brought back for 30 days under Settings, Data. Everything else is gone for good.', input: z.object({ type: z.enum(['contact', 'company', 'opportunity', 'task', 'note', 'appointment', 'tag']), id }),
  title: a => `Delete ${RECORDS[a.type].name(a.id)}`, run: a => { const name = RECORDS[a.type].name(a.id); RECORDS[a.type].remove(a.id); return `Deleted ${name}` },
})
