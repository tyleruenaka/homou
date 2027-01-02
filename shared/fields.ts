import { ME } from './conditions.ts'
import type { MemberLite } from './team.ts'
import type { Calendar, CustomField, Operator, PipelineView, Tag } from './types.ts'

export type FieldKind = 'text' | 'longtext' | 'number' | 'money' | 'date' | 'select' | 'multiselect' | 'checkbox' | 'url' | 'email' | 'phone' | 'member'
/** `path` is used both in filters and in merge tags: contact.first_name, {{contact.first_name}}. */
export type FieldDef = { path: string; label: string; kind: FieldKind | 'time'; options?: { value: string; label: string }[]; filterOnly?: boolean; mergeOnly?: boolean; folder?: string }
export type FieldSources = { customFields: CustomField[]; tags: Tag[]; pipelines: PipelineView[]; calendars?: (Pick<Calendar, 'id' | 'name'> & Partial<Pick<Calendar, 'slug' | 'active' | 'booking'>>)[]; team?: MemberLite[]; projects?: { id: string; name: string; archived?: true }[]; segments?: { id: string; name: string; projectName: string | null }[] }

const f = (path: string, label: string, kind: FieldDef['kind'] = 'text', extra: Partial<FieldDef> = {}): FieldDef => ({ path, label, kind, ...extra })
const opts = (...values: string[]) => values.map(v => ({ value: v, label: (v[0].toUpperCase() + v.slice(1)).replaceAll('_', ' ') }))
const custom = (object: CustomField['object'], prefix: string, s: FieldSources) =>
  s.customFields.filter(c => c.object === object).map(c => f(`${prefix}.${c.key}`, c.name, c.type, { ...(c.type === 'member' ? { options: people(s) } : c.options.length ? { options: c.options.map(o => ({ value: o, label: o })) } : {}), ...(c.folder ? { folder: c.folder } : {}) }))
export const byFolder = <T extends { folder?: string | null }>(items: T[]) => [...Map.groupBy(items, i => i.folder ?? '')].sort(([a], [b]) => Number(!!a) - Number(!!b))
/** Whoever is asking first, then everybody. Who left is still found, or an old filter would show an id. */
const people = (s: FieldSources) => [{ value: ME, label: 'Me' }, ...(s.team ?? []).map(p => ({ value: p.id, label: p.status === 'left' ? `${p.name} (left)` : p.name }))]
const others = (s: FieldSources) => (s.team?.length ?? 0) > 1
const assigned = (s: FieldSources, on: string, label: string) => (s.team?.length ? [f(`${on}.assigned_id`, label, 'member', { options: people(s), filterOnly: true })] : [])

export const contactFields = (s: FieldSources): FieldDef[] => [
  f('contact.name', 'Full name'), f('contact.first_name', 'First name'), f('contact.last_name', 'Last name'),
  f('contact.email', 'Email', 'email'), f('contact.phone', 'Phone', 'phone'),
  f('contact.company_name', 'Company'), f('contact.job_title', 'Job title'),
  f('contact.type', 'Type', 'select', { options: [...opts('lead', 'customer'), { value: 'cold', label: 'Cold lead' }, ...opts('other')] }),
  f('contact.tag_ids', 'Tags', 'multiselect', { options: s.tags.map(t => ({ value: t.id, label: t.name })), filterOnly: true }),
  f('contact.tags', 'Tags', 'text', { mergeOnly: true }),
  f('contact.source', 'Source'), f('contact.website', 'Website', 'url'),
  f('contact.address1', 'Street address'), f('contact.city', 'City'), f('contact.state', 'State'), f('contact.postal_code', 'Postal code'), f('contact.country', 'Country'),
  f('contact.full_address', 'Full address', 'text', { mergeOnly: true }),
  f('contact.timezone', 'Timezone'), f('contact.date_of_birth', 'Birthday', 'date'),
  f('contact.dnd_sms', 'Do not text', 'checkbox', { filterOnly: true }), f('contact.dnd_email', 'Do not email', 'checkbox', { filterOnly: true }), f('contact.dnd_call', 'Do not call', 'checkbox', { filterOnly: true }),
  f('contact.text_consent', 'Agreed to texts', 'select', { options: [{ value: 'all', label: 'Information and marketing' }, { value: 'info', label: 'Information only' }, { value: 'marketing', label: 'Marketing only' }, { value: 'none', label: 'Did not agree' }], filterOnly: true }),
  f('contact.ai_call_consent', 'Agreed to AI calls', 'select', { options: [{ value: 'yes', label: 'Agreed' }, { value: 'none', label: 'Did not agree' }], filterOnly: true }),
  f('contact.created_at', 'Added on', 'date'), f('contact.last_activity_at', 'Last activity', 'date'),
  f('contact.last_inbound_at', 'Last heard from', 'date', { filterOnly: true }), f('contact.last_outbound_at', 'Last contacted', 'date', { filterOnly: true }),
  f('contact.open_opportunities', 'Open opportunities', 'number', { filterOnly: true }),
  ...assigned(s, 'contact', 'Assigned to'), ...(others(s) ? [f('contact.follower_ids', 'Followers', 'member', { options: people(s), filterOnly: true })] : []), ...custom('contact', 'contact', s),
]
export const companyFields = (s: FieldSources): FieldDef[] => [
  f('company.name', 'Company name'), f('company.website', 'Company website', 'url'), f('company.phone', 'Company phone', 'phone'), f('company.email', 'Company email', 'email'),
  f('company.industry', 'Company industry'), f('company.city', 'Company city'), f('company.state', 'Company state'), f('company.created_at', 'Company added on', 'date'),
  ...assigned(s, 'company', 'Company assigned to'), ...custom('company', 'company', s),
]
export const opportunityFields = (s: FieldSources): FieldDef[] => [
  f('opportunity.name', 'Opportunity name'),
  f('opportunity.pipeline_id', 'Pipeline', 'select', { options: s.pipelines.map(p => ({ value: p.id, label: p.name })), filterOnly: true }),
  f('opportunity.stage_id', 'Stage', 'select', { options: s.pipelines.flatMap(p => p.stages.map(st => ({ value: st.id, label: `${p.name}: ${st.name}` }))), filterOnly: true }),
  f('opportunity.pipeline_name', 'Pipeline', 'text', { mergeOnly: true }), f('opportunity.stage_name', 'Stage', 'text', { mergeOnly: true }),
  f('opportunity.status', 'Opportunity status', 'select', { options: opts('open', 'won', 'lost', 'abandoned') }),
  f('opportunity.value', 'Opportunity value', 'money'), f('opportunity.source', 'Opportunity source'),
  f('opportunity.expected_close_at', 'Expected close', 'date'), f('opportunity.created_at', 'Opportunity created', 'date'), f('opportunity.stage_changed_at', 'Stage changed', 'date', { filterOnly: true }),
  f('opportunity.closed_at', 'Closed on', 'date', { filterOnly: true }), f('opportunity.lost_reason', 'Lost reason', 'text', { filterOnly: true }),
  ...assigned(s, 'opportunity', 'Opportunity assigned to'), ...custom('opportunity', 'opportunity', s),
]
export const fieldsForGroups = (on: 'contact' | 'company' | 'opportunity', s: FieldSources): FieldDef[] => [
  ...(s.projects?.length ? [f(`${on}.project_id`, 'Project', 'select', { options: s.projects.map(p => ({ value: p.id, label: p.archived ? `${p.name} (archived)` : p.name })), filterOnly: true })] : []),
  ...(s.segments?.length ? [f(`${on}.segment_id`, 'Segment', 'select', { options: s.segments.map(g => ({ value: g.id, label: g.projectName ? `${g.projectName}: ${g.name}` : g.name })), filterOnly: true })] : []),
]
const OF_ONE = ['contact.name', 'contact.first_name', 'contact.last_name', 'contact.email', 'contact.phone', 'contact.created_at', 'contact.last_activity_at', 'company.name', 'company.email', 'company.phone', 'company.created_at', 'opportunity.name', 'opportunity.created_at']
const LISTS = { contacts: contactFields, companies: companyFields, opportunities: opportunityFields }, ONE = { contacts: 'contact', companies: 'company', opportunities: 'opportunity' } as const
export type ManyWhat = keyof typeof LISTS
export const fieldsForMany = (what: ManyWhat, s: FieldSources) => [...LISTS[what](s).filter(f => f.path === 'opportunity.stage_id' || (!f.filterOnly && !f.mergeOnly && !OF_ONE.includes(f.path))), ...fieldsForGroups(ONE[what], s)]
export const NEVER_EMPTY = ['contact.type', 'opportunity.stage_id', 'opportunity.status']
export const appointmentFields = (s: FieldSources): FieldDef[] => [
  f('appointment.title', 'Appointment title'),
  f('appointment.calendar_id', 'Calendar', 'select', { options: (s.calendars ?? []).map(c => ({ value: c.id, label: c.name })), filterOnly: true }),
  f('appointment.status', 'Appointment status', 'select', { options: opts('unconfirmed', 'confirmed', 'showed', 'no_show', 'cancelled', 'invalid') }),
  f('appointment.start_time', 'Appointment start', 'date'), f('appointment.only_start_date', 'Appointment date', 'text', { mergeOnly: true }), f('appointment.only_start_time', 'Appointment time', 'text', { mergeOnly: true }),
  f('appointment.guest_date', 'Appointment date, on their clock', 'text', { mergeOnly: true }), f('appointment.guest_time', 'Appointment time, on their clock', 'text', { mergeOnly: true }),
  f('appointment.meeting_location', 'Meeting location', 'text', { mergeOnly: true }), f('calendar.name', 'Calendar name', 'text', { mergeOnly: true }),
  f('appointment.manage_link', 'Link to move or cancel', 'url', { mergeOnly: true }), f('appointment.answers', 'Answers from the booking page', 'longtext', { mergeOnly: true }),
  ...(others(s) ? assigned(s, 'appointment', 'Appointment with') : []),
]
/** The link to every booking page that is on. */
export const bookingFields = (s: FieldSources): FieldDef[] => (s.calendars ?? []).filter(c => c.slug && c.active && c.booking?.on).map(c => f(`booking.${c.slug}`, `Booking link: ${c.name}`, 'url', { mergeOnly: true }))
export const messageFields: FieldDef[] = [
  f('message.body', 'Message text'), f('message.subject', 'Message subject'),
  f('message.channel', 'Message channel', 'select', { options: [{ value: 'sms', label: 'Text' }, { value: 'email', label: 'Email' }, { value: 'call', label: 'Call' }] }),
]
export const formFields: FieldDef[] = [
  f('form.answers', 'Answers in the form', 'longtext'), f('form.name', 'Form'), f('form.result', 'Result of the form'), f('form.score', 'Score in the form', 'number'), f('form.page', 'Page with the form'),
]
/** The moment a workflow looks, in the account's timezone. */
export const nowFields: FieldDef[] = [
  f('right_now.clock', 'Time of day', 'time', { filterOnly: true }),
  f('right_now.weekday', 'Day of the week', 'select', { options: [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']].map(([value, label]) => ({ value, label })), filterOnly: true }),
]
const person = (on: string, label: string): FieldDef[] => [
  f(`${on}.name`, label, 'text', { mergeOnly: true }), f(`${on}.first_name`, `${label}: first name`, 'text', { mergeOnly: true }), f(`${on}.email`, `${label}: email`, 'email', { mergeOnly: true }), f(`${on}.phone`, `${label}: own phone`, 'phone', { mergeOnly: true }),
  f(`${on}.number`, `${label}: number`, 'phone', { mergeOnly: true }), f(`${on}.title`, `${label}: job title`, 'text', { mergeOnly: true }), f(`${on}.signature`, `${label}: signature`, 'longtext', { mergeOnly: true }), f(`${on}.booking_link`, `${label}: booking link`, 'url', { mergeOnly: true }),
]
/** The contact's teammate. Only with a team. */
export const assignedFields = (s: FieldSources): FieldDef[] => (others(s) ? person('assigned', 'Assigned person') : [])
/** The teammate a meeting is with. Only with a team. */
export const hostFields = (s: FieldSources): FieldDef[] => (others(s) ? person('host', 'Person of the meeting') : [])
export const knowledgeFields = ({ knowledge = [] }: { knowledge?: { title: string; enabled: boolean; agentIds: string[] | null; tagKeys: string[] }[] }, every = false): FieldDef[] =>
  knowledge.filter(s => !s.agentIds && (every || s.enabled)).flatMap(s => (every ? s.tagKeys : s.tagKeys.slice(-1)).map(key => ({ path: `knowledge.${key}`, label: s.title, kind: 'text' })))
export const accountFields: FieldDef[] = [
  f('user.name', 'Your name', 'text', { mergeOnly: true }), f('user.first_name', 'Your first name', 'text', { mergeOnly: true }), f('user.email', 'Your email', 'email', { mergeOnly: true }), f('user.phone', 'Your phone', 'phone', { mergeOnly: true }),
  f('location.name', 'Business name', 'text', { mergeOnly: true }), f('location.website', 'Business website', 'url', { mergeOnly: true }), f('location.address', 'Business address', 'text', { mergeOnly: true }),
  f('right_now.day_of_week', 'Today: weekday', 'text', { mergeOnly: true }), f('right_now.date', 'Today: date', 'text', { mergeOnly: true }), f('right_now.time', 'Right now: time', 'text', { mergeOnly: true }),
]

export const OPERATORS: Record<FieldDef['kind'], Operator[]> = {
  text: ['is', 'is_not', 'contains', 'not_contains', 'starts_with', 'is_empty', 'is_not_empty'],
  longtext: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  url: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
  email: ['is', 'is_not', 'contains', 'not_contains', 'is_empty', 'is_not_empty'],
  phone: ['is', 'is_not', 'contains', 'starts_with', 'is_empty', 'is_not_empty'],
  number: ['is', 'is_not', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'],
  money: ['is', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'],
  date: ['in_last_days', 'not_in_last_days', 'in_next_days', 'before', 'after', 'is_empty', 'is_not_empty'],
  select: ['includes_any', 'includes_none', 'is_empty', 'is_not_empty'],
  member: ['includes_any', 'includes_none', 'is_empty', 'is_not_empty'],
  multiselect: ['includes_any', 'includes_all', 'includes_none', 'is_empty', 'is_not_empty'],
  checkbox: ['is_true', 'is_false'],
  time: ['between', 'not_between'],
}
