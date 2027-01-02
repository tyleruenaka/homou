import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { eq } from 'drizzle-orm'
import { NO_VALUE_OPERATORS, OPERATOR_LABELS } from '../../shared/conditions.ts'
import { contactFields, fieldsForGroups, opportunityFields, type FieldDef } from '../../shared/fields.ts'
import { fitsProject, NO_PROJECT, shownPipeline } from '../../shared/projects.ts'
import type { ConditionGroup } from '../../shared/types.ts'
import { aiRuns, db } from '../db/index.ts'
import { currentActor } from '../lib/bus.ts'
import { getAccount, getPref } from '../lib/settings.ts'
import { formatPhone } from '../lib/phone.ts'
import { myNumbers } from '../providers/index.ts'
import { findAppointment, listAppointments, listCalendars, listGoogleEvents } from '../services/calendars.ts'
import { getCompany, queryCompanies } from '../services/companies.ts'
import { getContact, listContacts } from '../services/contacts.ts'
import { getConversation, listConversations, listMessages } from '../services/conversations.ts'
import { listFields, listValues } from '../services/fields.ts'
import { listFiles } from '../services/files.ts'
import { listKnowledge } from '../services/knowledge.ts'
import { listSmartLists, listTemplates } from '../services/lists.ts'
import { mailboxEmails } from '../services/mailboxes.ts'
import { acting, alone, firstPerson, memberOf } from '../services/members.ts'
import { needsForAi } from '../services/needs.ts'
import { getOpportunity, listOpportunities, listPipelines } from '../services/opportunities.ts'
import { groupsInUse, listProjects } from '../services/projects.ts'
import { todayView } from '../services/reports.ts'
import { listSegments, segmentNames } from '../services/segments.ts'
import { listTags } from '../services/tags.ts'
import { listNotes, listTasks } from '../services/tasks.ts'
import { widgetView } from '../services/widget.ts'
import { agentView, listAgents, listRuns as agentRuns } from './agents.ts'
import { listApprovals, pendingCount } from './approvals.ts'
import { contactLink, conversationText, describeContact, groupNames, money, plural, projectLine, segmentLine } from './context.ts'
import { short, toMs } from './registry.ts'
import { describe, describeOverlay, type Screen } from './screen.ts'
import { todayText } from './tools.ts'
import { fence, inline, when } from './voice.ts'

/** The screens that belong to no feature of their own. New features describe theirs in tools-<feature>.ts. */

const list = (rows: string[], none: string, max = 25) => (rows.length ? rows.slice(0, max).map(r => `- ${r}`).join('\n') + (rows.length > max ? `\n(${rows.length - max} more, not listed here)` : '') : none)
const link = (name: string, to: string) => `[${inline(name).replace(/[[\]]/g, '')}](${to})`
const day = (ms: number) => format(new TZDate(ms, getAccount().timezone), 'yyyy-MM-dd')
/** A name from outside may end up in a suggested question, so only what a name is made of stays. */
const nameOf = (text: string) => inline(text, 60).replace(/[^\p{L}\p{N} .'&-]/gu, '').trim().split(' ').slice(0, 5).join(' ')

// ---- Filters in words ----

const parse = (text: string | null): ConditionGroup | undefined => { try { const g = JSON.parse(text ?? ''); return Array.isArray(g?.conditions) ? g : undefined } catch { return undefined } }
/** Leaves out rows that are still being filled in, like the screens do. */
const finished = (g: ConditionGroup | undefined): ConditionGroup | undefined => g && { ...g, conditions: g.conditions.filter(c => NO_VALUE_OPERATORS.includes(c.op) || (Array.isArray(c.value) ? c.value.length : c.value != null && c.value !== '')) }
export const sources = () => ({ customFields: listFields(), tags: listTags(), pipelines: listPipelines(), calendars: listCalendars(), projects: groupsInUse()?.projects, segments: segmentNames() })
export function filterText(group: ConditionGroup | undefined, object: 'contact' | 'opportunity', more: FieldDef[] = []) {
  if (!group?.conditions.length) return ''
  const all = sources(), fields = [...more, ...(object === 'contact' ? contactFields(all) : opportunityFields(all)), ...fieldsForGroups(object, all)]
  return group.conditions.map(c => {
    const f = fields.find(x => x.path === c.field), said = [c.value].flat().map(v => f?.options?.find(o => o.value === v)?.label ?? String(v)).join(', ')
    return `${f?.label ?? c.field} ${OPERATOR_LABELS[c.op]}${NO_VALUE_OPERATORS.includes(c.op) ? '' : ` ${inline(said)}`}`
  }).join(group.match === 'any' ? ' or ' : ' and ')
}

function groupsShown(query: URLSearchParams) {
  const { looks, project: selected } = currentActor(), projects = groupsInUse()?.projects ?? [], project = looks ? projects.find(p => p.id === selected) : undefined, asked = query.get('segment')
  const segment = asked ? listSegments({ includeIgnored: true }).find(s => s.id === asked && fitsProject(s, project?.id, projects)) : undefined
  const names = [looks && selected === NO_PROJECT && 'no project', project && `the project "${inline(project.name, 60)}" (project_id ${project.id})`, segment && `the segment "${inline(segment.name, 60)}" (segment_id ${segment.id})`].filter(Boolean).join(' and ')
  return { only: { segmentId: segment?.id }, within: names && `only those in ${names}` }
}

// ---- Home and chat ----

/** Questions about what is really going on today, the most useful first. */
export function todayIdeas(): string[] {
  const t = todayView(), out: string[] = [], now = Date.now()
  const waiting = t.waiting[0], next = t.appointments.find(a => a.startAt > now && a.contactName), late = t.tasks.filter(x => x.dueAt! < now), quiet = t.stalled[0], review = pendingCount()
  if (waiting && nameOf(waiting.contact.name)) out.push(`Write a reply to ${nameOf(waiting.contact.name)}`)
  if (next) out.push(`Get me ready for my ${format(new TZDate(next.startAt, getAccount().timezone), 'h:mm a')} with ${nameOf(next.contactName!)}`)
  if (late.length) out.push(late.length === 1 ? 'Help me with the task that is late' : `Which of my ${late.length} late tasks matter most?`)
  if (quiet && nameOf(quiet.contactName ?? quiet.name)) out.push(`What should I do next about ${nameOf(quiet.contactName ?? quiet.name)}?`)
  if (review) out.push(`What is waiting for my OK?`)
  return [...out, 'What should I do first today?', 'How is this month compared with last month?', 'Write an automation that follows up with new leads'].slice(0, 4)
}
describe('/', () => ({ label: 'Home', text: `Home, the overview of today.\n\n${todayText()}`, ideas: todayIdeas().slice(0, 3) }))
describe('/chat', () => ({ label: 'Ask AI', text: '', ideas: todayIdeas() }))
describe('/chat/:id', () => ({ label: 'Ask AI', text: '' }))

// ---- People ----

function person(id: string, extra: { messages?: number; notes?: boolean; where: string }): Screen {
  const c = getContact(id), said = extra.messages ? listMessages({ contactId: id, limit: extra.messages }) : []
  return {
    label: c.name, contactId: id, text: [`${extra.where} ${contactLink(c)}.`, describeContact({ contactId: id }, { notes: extra.notes }), said.length && `The latest messages, oldest first:\n${conversationText(said, c.name)}`].filter(Boolean).join('\n\n'),
    ideas: [`Where do things stand with ${nameOf(c.firstName || c.name)}?`, `Write a follow-up to ${nameOf(c.firstName || c.name)}`, `Remind me to call ${nameOf(c.firstName || c.name)} tomorrow`],
  }
}
const VIEWS = ['unread', 'all', 'starred', 'needs_reply'] as const
const LAST = new Map(Object.entries({
  'direction=in': 'where they wrote last', 'direction=out': 'where the last message went out', 'outbound=hand': 'where the last text or email out was sent by hand', 'outbound=auto': 'where the last text or email out was automated',
  'call=answered': 'where the last call was answered', 'call=missed': 'where the last call was missed', 'call=voicemail': 'where the last call went to voicemail', 'call=no_answer': 'where the last call got no answer', 'call=busy': 'where the last call was busy', 'call=failed': 'where the last call failed',
}))
function inbox(query: URLSearchParams, max: number) {
  const view = VIEWS.find(v => v === query.get('view')) ?? 'unread', channel = (['sms', 'email', 'call', 'campaign'] as const).find(c => c === query.get('channel')), get = (key: string) => query.get(key) ?? undefined
  const search = get('q'), number = get('number'), mailbox = get('mailbox'), tag = get('tag'), follower = get('follower'), mention = get('mention')
  const rows = listConversations({ view, channel, number, mailbox, search, tag, follower, mention, direction: get('direction') as 'in', outbound: get('outbound') as 'hand', call: get('call') as 'missed', limit: 200 })
  const member = (id: string) => (id === 'me' ? 'you' : inline(memberOf(id)?.name ?? 'somebody gone', 60))
  const narrowed = [`the "${view.replace('_', ' ')}" view`, channel && `only ${{ sms: 'texts', email: 'emails', call: 'calls', campaign: 'people who replied to an email campaign' }[channel]}`, ...['direction', 'outbound', 'call'].map(key => LAST.get(`${key}=${query.get(key)}`)),
    follower && `followed by ${member(follower)}`, mention && `naming ${member(mention)}`, tag && `tagged ${inline(listTags().find(t => t.id === tag)?.name ?? 'with a tag that is gone', 30)}`,
    number && `only your number ${inline(number, 20)}`, mailbox && `only your mailbox ${mailboxEmails().get(mailbox) ?? 'that is gone'}`, search && `searching for "${inline(search)}"`].filter(Boolean).join(', ')
  return `Conversations, ${narrowed}: ${rows.length === 200 ? '200 or more' : rows.length}.\n${list(rows.map(c => `${contactLink(c.contact)} ${when(c.lastMessageAt)}${c.unread ? ', unread' : ''}${channel === 'campaign' && c.campaign ? `, replied to "${inline(c.campaign.name, 60)}"` : ''}, last from ${c.lastDirection === 'in' ? 'them' : 'you'}: "${inline(c.lastPreview, 110)}"`), 'None.', max)}`
}
describe('/conversations', (_, query) => ({ label: 'Conversations', text: inbox(query, 20), ideas: ['Who is waiting for a reply?', 'Which of these are most urgent?', 'Write a reply to whoever has waited longest'] }))
describe('/conversations/:id', ({ id }, query) => {
  const c = getConversation(id), first = nameOf(c.contact.firstName || c.contact.name)
  const s = person(c.contactId, { where: `The conversation with`, messages: 14, notes: false })
  return { ...s, text: `${s.text}\n\nIn the list beside it: ${inbox(query, 5)}`, ideas: ['Sum up this conversation', `Write a reply to ${first}`, `What should I do next with ${first}?`] }
})
describe('/contacts', (_, query) => {
  const saved = listSmartLists('contact').find(l => l.id === query.get('list')), filters = finished(parse(query.get('filters')) ?? saved?.filters), search = query.get('q') ?? undefined
  const [by, dir] = query.get('sort')?.split(':') ?? (saved?.sort ? [saved.sort.by, saved.sort.dir] : ['createdAt', 'desc'])
  const { only, within } = groupsShown(query), cold = query.get('list') === 'cold', { total, rows } = listContacts({ ...only, search, filters, sort: by, dir: dir === 'desc' ? 'desc' : 'asc', limit: 25, ...(cold && { cold: 'only' as const }) }), said = filterText(filters, 'contact')
  const name = [cold ? 'cold leads, people who are only here because an automation writes to them' : saved ? `the list "${inline(saved.name)}"` : !within && 'all contacts', within].filter(Boolean).join(', ')
  const text = `Contacts, ${name}${said ? `, filtered on: ${said}` : ''}${search ? `, searching for "${inline(search)}"` : ''}. ${plural(total, 'person', 'people')}${total > rows.length ? `, the first ${rows.length} are` : ''}:\n${list(rows.map(c => [contactLink(c), c.type, inline(c.companyName, 50), c.tags.map(t => inline(t.name, 30)).join('/'), c.lastActivityAt && `last active ${when(c.lastActivityAt)}`].filter(Boolean).join(', ')), 'Nobody.')}`
  const open = query.get('open')
  if (open) { const s = person(open, { where: 'Open in a side panel over the contact list:', messages: 6, notes: true }); return { ...s, text: `${s.text}\n\nBehind it: contacts, ${name}, ${total} in total.` } }
  return { label: cold ? 'Cold leads' : saved?.name ?? (said || search ? `Contacts, ${plural(total, 'match', 'matches')}` : 'Contacts'), text, ideas: said || search || saved ? ['What do these people have in common?', 'Who in this list should I contact first?', 'Tag everyone in this list'] : ['Who have I not talked to in 30 days?', 'Which new leads came in this week?', 'Who has no phone number?'] }
})
describeOverlay('contact', id => person(id, { where: 'Open in a side panel:', messages: 6, notes: true }))
describe('/contacts/:id', ({ id }) => person(id, { where: 'The page of', messages: 10, notes: true }))
describe('/companies', (_, query) => {
  const { only, within } = groupsShown(query), search = query.get('q') ?? undefined, cold = query.get('list') === 'cold', saved = getPref<{ by: string; dir: 'asc' | 'desc' }>('company_sort'), { total, rows, cold: others } = queryCompanies({ ...only, search, cold, sort: saved?.by, dir: saved?.dir, limit: 25 })
  return { label: 'Companies', text: `Companies${cold ? ' that are only here because of cold leads' : ''}${within && `, ${within}`}${search ? `, searching for "${inline(search)}"` : ''}: ${total}${total > rows.length ? `, the first ${rows.length} are` : ''}.${others ? ` ${others} more are only here because of cold leads, and left out.` : ''}\n${list(rows.map(c => `${link(c.name, `/companies/${c.id}`)} ${[inline(c.industry, 40), plural(c.contactCount, 'contact'), `${money(c.openValueCents)} open`].filter(Boolean).join(', ')}`), 'None yet.')}`, ideas: ['Which company is worth the most to us?', 'Which companies have gone quiet?'] }
})
function company(id: string, where: string): Screen {
  const c = getCompany(id), people = listContacts({ companyId: id, limit: 30 }), notes = listNotes({ companyId: id }).slice(0, 5)
  return {
    label: c.name, ideas: [`Where do things stand with ${nameOf(c.name)}?`, `Who should I talk to at ${nameOf(c.name)}?`],
    text: [
      `${where} the company ${link(c.name, `/companies/${c.id}`)} (companyId ${c.id}). ${[inline(c.industry), inline(c.website), [c.city, c.state].filter(Boolean).map(v => inline(v)).join(', '), `${money(c.openValueCents)} in open opportunities`].filter(Boolean).join('. ')}${groupNames(c)}.`,
      c.description && fence('the company description', c.description, 1000), `People:\n${list(people.rows.map(p => `${contactLink(p)}${p.jobTitle ? `, ${inline(p.jobTitle, 60)}` : ''}`), 'Nobody yet.')}`,
      `Opportunities:\n${list(listOpportunities({ companyId: id }).map(o => `${link(o.name, `/opportunities?deal=${o.id}`)} ${money(o.valueCents)}, ${o.status}, ${o.stageName}`), 'None.', 15)}`,
      notes.length && `Notes:\n${notes.map(n => fence('a note on file', n.body, 500)).join('\n')}`,
    ].filter(Boolean).join('\n\n'),
  }
}
describe('/companies/:id', ({ id }) => company(id, 'The page of'))
describeOverlay('company', id => company(id, 'Open in a side panel:'))

// ---- Selling ----

describe('/opportunities', (_, query) => {
  const { only, within } = groupsShown(query), p = shownPipeline(listPipelines(), { asked: query.get('pipeline'), saved: getPref('opportunities_pipeline') })
  if (!p) return { label: 'Opportunities', text: 'Opportunities. There is no pipeline yet.' }
  const status = (['won', 'lost', 'abandoned', 'open'] as const).find(s => s === query.get('status')), filters = finished(parse(query.get('filters'))), search = query.get('q') ?? undefined, said = filterText(filters, 'opportunity')
  const rows = listOpportunities({ ...only, pipelineId: p.id, status: query.get('status') === 'all' ? undefined : status ?? 'open', filters, search }), now = Date.now()
  const stages = p.stages.map(s => { const here = rows.filter(o => o.stageId === s.id); return `${s.name} (stageId ${s.id}): ${here.length}, ${money(here.reduce((n, o) => n + o.valueCents, 0))}` })
  const deals = rows.toSorted((a, b) => b.valueCents - a.valueCents).map(o => `${link(o.name, `/opportunities?deal=${o.id}`)} ${money(o.valueCents)}, ${o.stageName} for ${plural(Math.floor((now - o.stageChangedAt) / 86_400_000), 'day')}${o.contactName ? `, ${inline(o.contactName, 60)}` : ''}`)
  return {
    label: `${p.name} pipeline`, ideas: ['Which opportunities are stuck?', 'What is most likely to close this month?', 'Which open opportunities have no task?'],
    text: `Opportunities in the pipeline "${p.name}" (pipelineId ${p.id}), ${query.get('status') === 'all' ? 'every status' : status ?? 'open'}${within && `, ${within}`}${said ? `, filtered on: ${said}` : ''}${search ? `, searching for "${inline(search)}"` : ''}: ${rows.length} worth ${money(rows.reduce((n, o) => n + o.valueCents, 0))}.\n\nStages:\n${list(stages, '')}\n\nBiggest first:\n${list(deals, 'None.', 30)}`,
  }
})
describeOverlay('deal', id => {
  const o = getOpportunity(id), notes = listNotes({ opportunityId: id }).slice(0, 5), tasks = listTasks({ opportunityId: id, done: false }), first = nameOf(o.contactName ?? '')
  return {
    label: o.name, contactId: o.contactId, ideas: ['What is holding this opportunity up?', first ? `Write a check-in to ${first} to move this forward` : 'What should happen next here?', 'Remind me to follow up on this tomorrow'],
    text: [`Open in a side panel: the opportunity ${link(o.name, `/opportunities?deal=${o.id}`)}.`, describeContact({ opportunityId: id }, { notes: true }) || `${money(o.valueCents)}, ${o.status}, ${o.pipelineName} / ${o.stageName} (opportunityId ${o.id})`, tasks.length && `Open tasks for it:\n${list(tasks.map(t => inline(t.title)), '')}`, notes.length && `Notes on it:\n${notes.map(n => fence('a note on file', n.body, 500)).join('\n')}`, o.contactId && `The latest messages, oldest first:\n${conversationText(listMessages({ contactId: o.contactId, limit: 6 }), o.contactName ?? 'the contact')}`].filter(Boolean).join('\n\n'),
  }
})

// ---- Calendar and tasks ----

describe('/calendar', (_, query) => {
  const { timezone } = getAccount(), view = getPref<string>('calendar_view') ?? 'timeGridWeek'
  const open = findAppointment(query.get('appointment'))
  const at = new TZDate(toMs(query.get('date') ?? '') || open?.startAt || Date.now(), timezone), y = at.getFullYear(), m = at.getMonth(), d = at.getDate()
  const [from, to] = (view === 'dayGridMonth' ? [new TZDate(y, m, 1, timezone), new TZDate(y, m + 1, 1, timezone)] : view === 'timeGridDay' ? [new TZDate(y, m, d, timezone), new TZDate(y, m, d + 1, timezone)] : [new TZDate(y, m, d - at.getDay(), timezone), new TZDate(y, m, d - at.getDay() + 7, timezone)]).map(x => x.getTime())
  const visits = listAppointments({ from, to }), other = listGoogleEvents(from, to)
  const span = view === 'timeGridDay' ? format(at, 'EEEE, MMMM d') : `${format(new TZDate(from, timezone), 'MMM d')} to ${format(new TZDate(to - 1, timezone), 'MMM d, yyyy')}`
  return {
    label: open ? open.title : `Calendar, ${span}`, contactId: open?.contactId, ideas: open ? ['Get me ready for this appointment', 'Move this to later this week', 'Write a reminder text for this'] : ['What does this week look like?', 'Who am I meeting next, and what should I know?', 'When am I free on Thursday?'],
    text: [
      open && `Open: the appointment "${inline(open.title)}" (appointmentId ${open.id}).\n${describeContact({ appointmentId: open.id }, { notes: true })}`,
      `The calendar, ${span}.\nAppointments:\n${list(visits.map(a => `${when(a.startAt)}: ${inline(a.title)}, ${a.status}, ${inline(a.calendarName)} (appointmentId ${a.id})`), 'None.', 40)}`,
      other.length && `From Google Calendar:\n${list(other.map(g => `${g.allDay ? `All day ${day(g.startAt)}` : when(g.startAt)}: ${inline(g.title, 100)}`), '')}`,
    ].filter(Boolean).join('\n\n'),
  }
})
describe('/tasks', (_, query) => {
  const type = query.get('type'), priority = query.get('priority'), words = query.get('q')?.toLowerCase(), now = Date.now()
  const rows = listTasks({ done: false }).filter(t => (!type || t.type === type) && (!priority || t.priority === priority) && (!words || t.title.toLowerCase().includes(words))), late = rows.filter(t => t.dueAt && t.dueAt < now)
  const open = query.get('open') ? listTasks().find(t => t.id === query.get('open')) : undefined
  const line = (t: (typeof rows)[number]) => `${link(t.title, `/tasks?open=${t.id}`)}${t.dueAt ? `, due ${when(t.dueAt)}` : ''}${t.priority !== 'none' ? `, ${t.priority} priority` : ''}${t.contactName ? `, about ${inline(t.contactName, 60)}` : ''}`
  return {
    label: open?.title ?? 'Tasks', contactId: open?.contactId, ideas: open ? ['Help me get this done', 'Move this to tomorrow'] : late.length ? ['Which late tasks matter most?', 'Move everything that is late to tomorrow', 'What should I do first?'] : ['What should I do first?', 'Who did I promise something to?', 'What is due this week?'],
    text: `${open ? `Open: the task ${line(open)}.${open.description ? `\n${fence('the task', open.description, 1000)}` : ''}\n\n` : ''}Open tasks${[type && `of type ${inline(type)}`, priority && `with ${inline(priority)} priority`, words && `with "${inline(words)}"`].filter(Boolean).map(x => `, ${x}`).join('')}: ${rows.length}, ${late.length} of them late.\n${list(rows.map(line), 'Nothing to do.', 40)}`,
  }
})

// ---- Agents ----

export function agentText(id: string) {
  const a = agentView(id), runs = agentRuns({ agentId: id, limit: 5 })
  return [
    `The AI agent ${link(a.name, `/agents/${id}`)} (agentId ${id}) is switched ${a.enabled ? 'on' : 'off'}. ${inline(a.description, 400)}`, `It starts ${a.trigger.type === 'manual' ? 'by hand' : a.trigger.type === 'event' ? `on ${a.trigger.event.replaceAll('_', ' ')}` : `every ${a.trigger.schedule.every}${a.trigger.schedule.time ? ` at ${a.trigger.schedule.time}` : ''}`}. ${plural(a.runsThisMonth, 'run')} this month, ${a.pendingApprovals} waiting for a yes.`,
    `Its instructions, written by the owner:\n${a.instructions.slice(0, 3000) || 'None yet.'}`, `What it may do: ${a.tools.filter(t => t.mode !== 'off').map(t => `${t.name} (${t.mode === 'auto' ? 'by itself' : 'asks first'})`).join(', ') || 'only look things up'}`,
    `Latest runs:\n${list(runs.map(r => `${when(r.createdAt)}, ${r.status.replace('_', ' ')}: ${inline(r.output || r.error, 200)}`), 'None yet.')}`,
  ].join('\n\n')
}
describe('/agents', () => ({ label: 'AI Agents', ideas: ['Make an agent that answers new leads', 'What did my agents do this week?', 'Which agent should I set up first?'], text: `AI agents:\n${list(listAgents().map(a => `${link(a.name, `/agents/${a.id}`)} ${a.enabled ? 'on' : 'off'}, ${plural(a.runsThisMonth, 'run')} this month${a.pendingApprovals ? `, ${a.pendingApprovals} waiting for a yes` : ''}. ${inline(a.description, 150)}`), 'None yet.')}` }))
describe('/agents/:id', ({ id }, query) => ({ label: agentView(id).name, text: [runText(query.get('run')), agentText(id)].filter(Boolean).join('\n\n'), ideas: ['Make these instructions better', 'What did this agent do lately?', 'What should this agent not do by itself?'] }))
/** The run that lies open over an agent or a request. */
function runText(id: string | null) {
  const r = id ? db.select().from(aiRuns).where(eq(aiRuns.id, id)).get() : undefined
  return r && `Open in a side panel: one run, ${when(r.createdAt)}, ${r.status.replace('_', ' ')}.\n${list(r.steps.map(s => (s.type === 'text' ? inline(s.text, 300) : `${inline(s.label, 200)}: ${s.status}, ${inline(s.result, 300)}`)), 'No steps.', 20)}${r.output || r.error ? `\nIt ended with: ${inline(r.output || r.error, 1000)}` : ''}`
}
const decided = () => `What the owner answered lately:\n${list(listApprovals(undefined, 40).filter(a => a.status !== 'pending').map(a => `${when(a.decidedAt)}, ${a.status}: ${inline(a.title, 300)}`), 'Nothing yet.')}`
describe('/review', (_, query) => { const rows = listApprovals('pending'); return { label: 'For review', ideas: rows.length ? ['Which of these should I look at first?', 'Is there anything here I should not send?'] : ['What did my automations send this week?'], text: `${[runText(query.get('run')), query.get('tab') === 'history' && decided()].filter(Boolean).map(x => `${x}\n\n`).join('')}Waiting for the owner's yes: ${rows.length}. Only the owner can say yes or no, on this screen.\n${list(rows.map(a => fence('something AI wants to do', `${a.title}${a.agentName ? ` (asked by ${a.agentName})` : ''}${a.stale ? ', but they have written again since' : ''}`, 400)), 'Nothing.', 15)}` } })

// ---- Numbers, files and settings ----

describe('/files', (_, query) => {
  const folder = query.get('folder'), words = query.get('q')?.toLowerCase(), folderOf = (f: { messageId: string | null; folder: string | null }) => (f.messageId ? 'From messages' : f.folder ?? 'General')
  const all = listFiles(), rows = all.filter(f => (!folder || folderOf(f) === folder) && (!words || f.name.toLowerCase().includes(words))), open = all.find(f => f.id === query.get('open'))
  return { label: open?.name ?? (folder ? `Files in ${folder}` : 'Files'), ideas: open ? ['Sum up this file', 'What are the key points in here?'] : ['Find the latest contract', 'Which files came from customers this month?'], text: `Files${folder ? ` in the folder "${inline(folder)}"` : ''}: ${rows.length}.${open ? ` Open: "${inline(open.name)}" (fileId ${open.id}).` : ''}\n${list(rows.map(f => `"${inline(f.name)}", ${folderOf(f)}, ${when(f.createdAt)} (fileId ${f.id})`), 'None.')}` }
})

const SETTINGS: Record<string, [name: string, text: () => string, ideas?: string[]]> = {
  business: ['Your business', () => { const a = getAccount(); return `Name: ${a.businessName || 'empty'}\nWebsite: ${a.website || 'empty'}\nTime zone: ${a.timezone}\nAbout the business:\n${a.aboutBusiness || 'empty'}\nHow AI should write:\n${a.aiVoice || 'empty'}` }, ['Write the "about your business" text with me']],
  profile: ['My profile', () => { const p = acting() ?? firstPerson(); return `Name: ${p.name || 'empty'}\nEmail: ${p.email ?? 'empty'}\nPhone: ${p.phone ?? 'empty'}\nEmail signature:\n${p.signature?.replace(/ src="data:[^"]+"/g, '') || 'empty'}` }, ['Make my email signature better']],
  notifications: ['Notifications', () => 'What you are told about, and whether it comes in the app, as a push notification, by email or by SMS. It only changes on this screen.', ['How do I get notifications on my phone?']],
  connections: ['Connections', needsForAi, ['What do I need to connect first?', 'What works without Twilio?']],
  phone: ['Phone numbers', () => list(myNumbers().map((n, i) => `${formatPhone(n.number)}${n.label ? ` (${inline(n.label)})` : ''}${i ? '' : ', the default one'}: ${[n.sms && 'texts', n.voice && 'calls'].filter(Boolean).join(' and ')}${n.problem ? `. ${n.problem}` : ''}`), 'None yet.') + '\nOnly the owner can buy a number or give one back, on this screen.', ['Which number should be my default?', 'What does registering for texts mean?']],
  team: ['Team', () => 'Everyone who works in this CRM. list_team says who. Inviting somebody and what they may do only change on this screen, by hand.', ['Who has the most open work?']],
  appearance: ['Appearance', () => 'Light or dark, the glass look and the background. They only change on this screen.'],
  tags: ['Tags', () => list(listTags().map(t => `${inline(t.name)}: ${plural(t.contactCount, 'contact')}${t.workflowCount ? `, used in ${plural(t.workflowCount, 'automation')}` : ''}`), 'None yet.', 80), ['Which tags are never used?', 'Which tags mean the same thing?']],
  segments: ['Segments', () => list(listSegments({ includeIgnored: true }).map(segmentLine), 'None yet.', 60), ['Which segment brings in the most?', 'Help me describe who fits this segment']],
  projects: ['Projects', () => list(listProjects().map(projectLine), 'None yet.', 60), ['What is going on in each project?', 'Put everybody tagged VIP in a project']],
  fields: ['Fields', () => list(listFields().map(f => `${f.object}: ${inline(f.name)}, ${f.type}${f.options.length ? `, one of ${f.options.map(o => inline(o, 60)).join(' | ')}` : ''}${f.folder ? `, in the folder "${inline(f.folder)}"` : ''}`), 'None yet.', 80), ['Which fields should I add?']],
  values: ['Custom values', () => list(listValues().map(v => `${inline(v.name)} ({{custom_values.${v.key}}}): ${short(inline(v.value, 300), 200)}`), 'None yet.', 60), ['What are custom values good for?']],
  pipelines: ['Pipelines', () => list(listPipelines().map(p => `${p.name} (pipelineId ${p.id}): ${p.stages.map(s => `${s.name} ${s.probability}%`).join(' > ')}`), 'None yet.'), ['Are these stages a good fit for how I sell?', 'Add a stage before "Won"']],
  calendars: ['Calendars', () => list(listCalendars().map(c => `${inline(c.name)} (calendarId ${c.id}), ${c.durationMin} min, ${c.active ? 'on' : 'off'}. Hours: ${Object.entries(c.availability).map(([d, spans]) => `${d} ${spans!.map(s => `${s.start} to ${s.end}`).join(' and ')}`).join(', ') || 'none'}`), 'None yet.'), ['Change my hours on Friday to 9 to 1', 'Add a 15 minute call']],
  widget: ['Website chat', () => { const w = widgetView(); return `The chat on the owner's website is ${w.settings.on ? 'on' : 'off'}. Greeting: "${inline(w.settings.greeting, 120)}" Below it: "${inline(w.settings.intro, 300)}" After somebody wrote: "${inline(w.settings.thanks, 300)}" Own page: ${w.links?.join ?? 'not online yet'}. ${plural(w.agreed, 'person', 'people')} agreed to texts.${w.check?.items.length ? `\nLast look at ${w.check.url}:\n${list(w.check.items.map(i => `${i.title}${i.fix ? `. ${i.fix}` : ''}`), '')}` : ''}` }, ['What do phone carriers want to see on my website?', 'Write a friendlier greeting for my chat']],
  templates: ['Templates', () => list(listTemplates().map(t => `${inline(t.name)} (${t.channel}): ${short(inline(t.body, 400), 200)}`), 'None yet.', 40), ['Write a template for a first follow-up', 'Which templates should I have?']],
  ai: ['AI', () => 'Which model does what, what it may cost, and the switch that pauses AI. Only the owner can change these, on this screen.', ['Which model is best for what?']],
  'api-mcp': ['API & MCP', () => 'Lets another AI app or a script work with the CRM. Access is only given on this screen, by hand.', ['What can I connect here?']],
  knowledge: ['Company knowledge', () => `Notes, pages, files and code that every agent may use. search_knowledge reads it.\n${list(listKnowledge().map(k => `"${inline(k.title)}", ${{ note: 'a note', link: 'a web page', file: 'a file', repo: 'code' }[k.kind]}${k.agentIds ? ', only for some agents' : ''}${k.enabled ? '' : ', switched off'}`), 'Nothing yet.', 60)}`, ['What is missing in what we wrote down?']],
  data: ['Data', () => 'Practice mode, sample data and backups. Only the owner can change these, on this screen.', ['What does practice mode do?']],
}
const settings = (key: string, query: URLSearchParams): Screen | null => {
  const s = SETTINGS[key], open = key === 'templates' ? listTemplates().find(t => t.id === query.get('template')) : undefined
  return s ? { label: open?.name ?? s[0], text: `Settings, ${s[0]}.\n${open ? `Open: the template "${inline(open.name)}" (templateId ${open.id}).\n${open.subject ? `Subject: ${open.subject}\n` : ''}${open.body.slice(0, 3000)}\n\n` : ''}${s[1]()}`, ideas: open ? ['Make this template better', 'Make this shorter'] : key === 'profile' && !alone() ? undefined : s[2] } : null
}
describe('/settings', (_, query) => settings('business', query))
describe('/settings/:section', ({ section }, query) => settings(section, query))
