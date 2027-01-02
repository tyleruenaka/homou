import type { ContactView, MessageView, ProjectView, SegmentView } from '../../shared/types.ts'
import { formatPhone } from '../lib/phone.ts'
import { sayResult } from '../services/call-results.ts'
import { listAppointments, findAppointment } from '../services/calendars.ts'
import { heldBack } from '../services/consent.ts'
import { findContact } from '../services/contacts.ts'
import type { ContextIds } from '../services/context.ts'
import { listMessages } from '../services/conversations.ts'
import { alone, nameOf } from '../services/members.ts'
import { listFields } from '../services/fields.ts'
import { neverEmail } from '../services/never-email.ts'
import { findOpportunity, listOpportunities } from '../services/opportunities.ts'
import { groupsInUse } from '../services/projects.ts'
import { segmentNames } from '../services/segments.ts'
import { listNotes, listTasks } from '../services/tasks.ts'
import { getAccount } from '../lib/settings.ts'
import { fence, inline, when } from './voice.ts'

export type ContextParts = { conversation?: boolean; notes?: boolean }

export const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: getAccount().currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100)
export const contactLink = (c: { id: string; name: string }) => `[${inline(c.name).replace(/[[\]]/g, '')}](/contacts/${c.id})`

export function groupNames({ projectId, segmentId }: { projectId: string | null; segmentId: string | null }) {
  const project = projectId && groupsInUse()?.projects.find(p => p.id === projectId), segment = segmentId && segmentNames().find(s => s.id === segmentId)
  return [project && `in the project ${inline(project.name)}`, segment && `in the segment ${inline(segment.name)}`].filter(Boolean).map(x => `, ${x}`).join('')
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
export const held = (x: ProjectView | SegmentView) => [plural(x.contactCount, 'contact'), plural(x.companyCount, 'company', 'companies'), plural(x.opportunityCount, 'opportunity', 'opportunities')].join(', ')
export const projectLine = (p: ProjectView) => `${inline(p.name)} (projectId ${p.id})${p.status === 'archived' ? ', archived' : ''}: ${held(p)}${p.domain ? `, ${inline(p.domain)}` : ''}${p.description ? `. ${inline(p.description, 200)}` : ''}`
export const segmentLine = (s: SegmentView) => `${inline(s.name)} (segmentId ${s.id})${s.projectName ? ` of the project ${inline(s.projectName)}` : ''}, ${SEGMENT_STATUS[s.status]}: ${held(s)}${s.icpSummary ? `. Who they are: ${inline(s.icpSummary, 300)}` : ''}${s.disqualifiers ? `. Who does not fit: ${inline(s.disqualifiers, 300)}` : ''}${s.notes ? `. Notes: ${inline(s.notes, 300)}` : ''}`
export const SEGMENT_STATUS = { active: 'active', testing: 'testing', paused: 'on hold', ignored: 'not now' } as const
export const assignedTo = (id: string | null) => (id ? `, assigned to ${inline(nameOf(id)) || 'you'}` : alone() ? '' : ', unassigned')

/** One line per message, oldest first. What they wrote is fenced, what the business wrote is not. */
export function conversationText(messages: MessageView[], name: string) {
  return messages.map(m => {
    const kind = { sms: 'Text', email: 'Email', call: 'Call', comment: 'Internal comment (they cannot see it)' }[m.channel]
    if (m.channel === 'call') return `[${when(m.createdAt)}] ${m.direction === 'in' ? `${inline(name)} called` : `You called ${inline(name)}`}: ${m.call?.status ?? 'unknown'}${m.call?.outcome ? `, result: ${inline(sayResult(m.call.outcome))}` : ''}${m.call?.durationSec ? `, ${Math.ceil(m.call.durationSec / 60)} min` : ''}${m.call?.notes ? `. Call notes: ${inline(m.call.notes, 1000)}` : ''}${m.call?.transcript ? `\n${fence(`call with ${name}`, m.call.transcript, 6000)}` : ''}`
    const files = m.files.length ? `\nAttached: ${m.files.map(f => f.name).join(', ')}` : ''
    if (m.direction === 'in') return `[${when(m.createdAt)}] ${kind} from ${inline(name)}:\n${fence(name, `${m.subject ? `Subject: ${m.subject}\n` : ''}${m.body}${files}`)}`
    return `[${m.status === 'scheduled' ? `Scheduled for ${when(m.scheduledAt)}` : when(m.createdAt)}] ${kind} from ${m.source === 'me' || m.source === 'sync' ? 'the owner' : `the owner's ${m.source}`}${m.status === 'failed' ? ' (failed to send)' : ''}: ${m.subject ? `${inline(m.subject)}. ` : ''}${inline(m.body, 1200)}${inline(files)}`
  }).join('\n')
}

/** Plain text about a contact for a prompt. Text written by outsiders is fenced and labelled as data. */
export function describeContact(ids: ContextIds, parts: ContextParts = {}): string {
  const appointment = findAppointment(ids.appointmentId), opportunity = findOpportunity(ids.opportunityId ?? appointment?.opportunityId)
  const c = findContact(ids.contactId ?? opportunity?.contactId ?? appointment?.contactId)
  const deal = (o: NonNullable<typeof opportunity>) => `${inline(o.name)}: ${money(o.valueCents)}, ${o.status}, ${o.pipelineName} / ${o.stageName}, in this stage since ${when(o.stageChangedAt)}${groupNames(o)} (opportunityId ${o.id})`
  const visit = (a: NonNullable<typeof appointment>) => `${inline(a.title)}: ${when(a.startAt)}, ${a.status}, ${a.calendarName} (appointmentId ${a.id})`
  return [
    c && describePerson(c),
    opportunity && `This is about the opportunity ${deal(opportunity)}`,
    appointment && `This is about the appointment ${visit(appointment)}${appointment.notes ? `\n${fence('appointment notes', appointment.notes)}` : ''}`,
    c && list('Opportunities', listOpportunities({ contactId: c.id }).filter(o => o.id !== opportunity?.id).slice(0, 10).map(deal)),
    c && list('Upcoming appointments', listAppointments({ contactId: c.id, upcoming: true }).filter(a => a.id !== appointment?.id).slice(0, 5).map(visit)),
    c && list('Open tasks', listTasks({ contactId: c.id, done: false }).slice(0, 10).map(t => `${inline(t.title)}${t.dueAt ? `, due ${when(t.dueAt)}` : ''} (taskId ${t.id})`)),
    // Notes can come from an import or hold pasted messages, so they count as outside text too.
    c && parts.notes && list('Notes', listNotes({ contactId: c.id }).slice(0, 10).map(n => `${when(n.createdAt)}\n${fence('a note on file', n.body, 1500)}`)),
    c && parts.conversation && `Conversation so far, oldest first:\n${conversationText(listMessages({ contactId: c.id, limit: 30 }), c.name) || 'Nothing yet.'}`,
  ].filter(Boolean).join('\n\n')
}
export const lastWords = (contactId: string) => listMessages({ contactId, limit: 30 }).findLast(m => m.direction === 'in' && m.channel !== 'call')?.body
const list = (title: string, lines: string[]) => (lines.length ? `${title}:\n${lines.map(l => `- ${l}`).join('\n')}` : '')

/** Which texts do not go out by themselves. */
function textsWait(contactId: string) {
  const [info, offer] = [false, true].map(offer => !!heldBack(contactId, undefined, { offer }))
  return info && offer ? 'They did not agree to automated texts. Write an email if you can. A text waits for the owner to say yes.'
    : info ? 'They agreed to offers by text, but not to reminders and answers. Those wait for the owner to say yes.' : offer && 'They agreed to reminders and answers by text, but not to offers. A text that offers something waits for the owner to say yes.'
}
function describePerson(c: ContactView) {
  const no = (['all', 'sms', 'email', 'call'] as const).filter(k => c.dnd[k]).map(k => ({ all: 'contact them at all', sms: 'text', email: 'email', call: 'call' })[k])
  const fields = listFields('contact').filter(f => c.custom[f.key] != null && c.custom[f.key] !== '').map(f => `${f.name}: ${inline(c.custom[f.key], 500)}`)
  const details = [c.jobTitle && `Job: ${c.jobTitle}`, c.companyName && `Company: ${c.companyName}`, (c.city || c.state) && `Place: ${[c.city, c.state].filter(Boolean).join(', ')}`, c.source && `Came from: ${c.source}`, ...fields].filter(Boolean)
  return [
    `Contact: ${contactLink(c)} (contactId ${c.id}), ${c.type}, added ${when(c.createdAt)}${groupNames(c)}${assignedTo(c.assignedId)}`,
    `Phone: ${formatPhone(c.phone) || 'none'}. Email: ${inline(c.email) || 'none'}.`,
    c.tags.length && `Tags: ${c.tags.map(t => inline(t.name)).join(', ')}`,
    no.length && `They asked you not to ${no.join(' or ')}.`,
    !no.length && c.phone && textsWait(c.id),
    !no.length && c.email && neverEmail(c.id, c.email) && 'Their address is on the never-email list. An email waits for the owner to say yes.',
    details.length && fence('details on file, some typed in by them', details.join('\n')),
  ].filter(Boolean).join('\n')
}
