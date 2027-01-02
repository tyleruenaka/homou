import { format } from 'date-fns'
import { and, count, desc, eq, gte, or } from 'drizzle-orm'
import { z } from 'zod'
import { accountInput, calendarInput, conditionGroup, day, fieldInput, remindersInput, sendInput, tagInput, taskInput } from '../../shared/inputs.ts'
import { AGENT_EVENTS } from '../../shared/ai.ts'
import type { AgentToolSetting, AgentTrigger, Availability, ToolMode } from '../../shared/types.ts'
import { sells } from '../../shared/widget.ts'
import { activities, contacts, db } from '../db/index.ts'
import { asSeen } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { formatPhone, normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { setAccount } from '../lib/settings.ts'
import { createCalendar, deleteCalendar, getBookingRules, listCalendars, saveBookingRules, updateCalendar } from '../services/calendars.ts'
import { checkMany, findDuplicates, messageMany } from '../services/contact-bulk.ts'
import { findContact, getContact, listContacts, mergeContacts, updateContact } from '../services/contacts.ts'
import { getMessage, listScheduled } from '../services/conversations.ts'
import { listMany } from '../services/many.ts'
import { block, hashOf, listBlocked, unblock } from '../services/never-email.ts'
import { createField, deleteField, deleteValue, listFields, listValues, updateField } from '../services/fields.ts'
import { deleteFile, getFile, listFiles, updateFile } from '../services/files.ts'
import { deleteDashboard, listDashboards } from '../services/dashboards.ts'
import { deleteForm, listForms } from '../services/forms.ts'
import { removeKnowledge } from '../services/knowledge.ts'
import { deleteSmartList, deleteTemplate, listSmartLists, listTemplates, saveSmartList, saveTemplate } from '../services/lists.ts'
import { cancelScheduled, updateScheduled } from '../services/messages.ts'
import { EVENTS } from '../services/metric-sources.ts'
import { createPipeline, deletePipeline, listOpportunities, listPipelines, savePipeline } from '../services/opportunities.ts'
import { deleteProject } from '../services/projects.ts'
import { hasWords } from '../services/search.ts'
import { deleteSegment } from '../services/segments.ts'
import { dropSite } from '../services/site-publish.ts'
import { listSites } from '../services/sites.ts'
import { listTags, mergeTag, resolveTag, tagMany, updateTag } from '../services/tags.ts'
import { getTask, listNotes, updateNote, updateTask } from '../services/tasks.ts'
import { bringBack, listDeleted } from '../services/trash.ts'
import { saveWidget, widgetInput } from '../services/widget.ts'
import { setReminders } from '../workflows/booking-reminders.ts'
import { sayDuration } from '../workflows/time.ts'
import { deleteWorkflow, listWorkflows } from '../workflows/store.ts'
import { agentInput, deleteAgent, draftAgent, getAgent, listAgents, saveAgent, startAgent } from './agents.ts'
import { fileText } from './attach.ts'
import { contactLink, held } from './context.ts'
import { contactId, findTool, groupInput, id, isOffer, lines, own, pick, ref, same, short, time, toMs, who } from './registry.ts'
import { agentText, filterText } from './screens.ts'
import { isGone, isScreen, lookAt } from './screen.ts'
import { source } from './tools-knowledge.ts'
import { groups, projectFor, segmentFor, users, withIds } from './tools.ts'
import { fence, inline, when } from './voice.ts'

/** How the CRM itself is set up, and work on many records at once. Only Ask AI has these, because there the owner is right there to see it. */

export const link = (name: string, to: string) => `[${inline(name).replace(/[[\]]/g, '')}](${to})`
const color = tagInput.shape.color.describe('Like #7A5AF8')
/** A list or a template of a teammate's own is not known here, not even by its name. */
const myLists = () => asSeen(() => listSmartLists('contact')), myTemplates = () => asSeen(() => listTemplates())
export const flow = (value: string) => pick(listWorkflows(), value, 'automation')
/** Templates and signatures for email are kept as simple HTML. */
const asHtml = (text: string) => (/<(p|br|div|a|ul|table)\b/i.test(text) ? text : text.trim().split(/\n{2,}/).map(p => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`).join(''))

own({
  name: 'open_screen', label: 'Open a screen', group: 'Set up', risk: 'read',
  description: 'Takes the owner to a screen when they ask to see, open or go to something. Addresses: / (home), /contacts, /companies, /conversations?view=needs_reply, /opportunities?deal=<id>, /calendar?date=2026-03-04, /tasks?open=<id>, /leads (find leads), /workflows (automations; its tabs are ?tab=email-stats, ?tab=mailboxes and ?tab=never-email), /workflows/new, /agents, /review (waiting for a yes), /reports?range=30d (or month, last_month, year), /sites (websites, with ?tab=domains to buy or connect a domain), /sites/<id>?view=code (or visitors, settings), /sites/new, /forms, /forms/<id>, /files?open=<id>, /settings/<profile (name, signature, own email and calendar), business, team, connections, phone, appearance, tags, segments, projects, fields, values, pipelines, calendars, widget (website chat), templates, ai, knowledge, api-mcp or data>. Add /<id> for one contact, company, automation, agent or dashboard (/reports/<id>). Contact lists: /contacts?list=<id>.',
  input: z.object({ path: z.string().min(1).max(2000) }), title: a => `Open ${lookAt(a.path).label || a.path}`,
  run: ({ path }) => { if (!isScreen(path) || isGone(path) || (!/^\/chat/.test(path) && !lookAt(path).text)) throw new AppError('There is no such screen, or that record is gone'); return 'It is open on the screen now.' },
})

// ---- Many people at once ----

type Who = { contactIds?: string[]; list?: string; filters?: z.infer<typeof conditionGroup> }
export const people = ({ contactIds, list, filters }: Who): string[] => asSeen(() => {
  if (contactIds?.length) return [...new Set(contactIds)].filter(i => findContact(i))
  if (list) { const l = pick(myLists(), list, 'contact list'); return listContacts({ filters: l.filters, limit: 0 }).ids }
  if (filters?.conditions.length) return listContacts({ filters: withIds(filters), limit: 0 }).ids
  throw new AppError('Say who: contactIds, a list or filters')
})
const crowd = (w: Who) => { const all = people(w); if (!all.length) throw new AppError('Nobody fits that'); return all.length === 1 ? findContact(all[0])!.name : `${all.length.toLocaleString('en-US')} people` }
/** Past this many a mistake is a lot of work to put right, also because tags can start automations. */
export const MANY = 25

own({
  name: 'tag_people', label: 'Tag many people', group: 'Contacts', risk: 'write', description: 'Adds or removes tags for many contacts at once.', input: z.object({ ...who, add: z.array(z.string().min(1).max(100)).max(20).optional(), remove: z.array(z.string().min(1).max(100)).max(20).optional() }),
  careful: a => people(a).length > MANY,
  title: a => `Change the tags of ${crowd(a)}: ${[a.add?.length && `add ${a.add.map(t => `"${t}"`).join(', ')}`, a.remove?.length && `remove ${a.remove.map(t => `"${t}"`).join(', ')}`].filter(Boolean).join(' and ') || 'nothing'}`,
  run: a => { const all = people(a), changed = new Set([...(a.add ?? []).flatMap(t => tagMany(all, t, true)), ...(a.remove ?? []).flatMap(t => tagMany(all, t, false))]); return `Done. ${changed.size} of ${all.length} people changed` },
})
own({
  name: 'message_people', label: 'Text or email many people', group: 'Reach people', risk: 'outbound', description: 'Sends one text or email to many contacts. {{contact.first_name}} and other merge tags are filled in. Who cannot be reached is left out. For cold email use an automation for a list of people.',
  input: z.object({ ...who, channel: z.enum(['sms', 'email']), subject: z.string().max(300).optional(), body: z.string().min(1).max(20_000), offer: isOffer }),
  title: a => {
    const all = people(a), c = checkMany({ ids: all, channel: a.channel, subject: a.subject, body: a.body, offer: a.offer || sells(a.body) }), out = c.optedOut + c.noAddress + c.notAgreed + c.blocked + c.wrong + c.same
    if (a.channel === 'email' && !a.subject) throw new AppError('An email needs a subject')
    if (!c.ready.length) throw new AppError('None of them can be reached that way')
    return `${a.channel === 'sms' ? 'Text' : 'Email'} ${c.ready.length} ${c.ready.length === 1 ? 'person' : 'people'}${out ? ` (${out} cannot be reached)` : ''}${a.subject ? `, "${short(a.subject, 100)}"` : ''}`
  },
  run: async a => { const { messageIds, skipped } = await messageMany({ ids: people(a), channel: a.channel, subject: a.subject, body: a.body, offer: a.offer || sells(a.body), ...(a.channel === 'email' ? { html: asHtml(a.body) } : {}) }); return `${messageIds.length} on their way${skipped.length ? `. Left out: ${skipped.slice(0, 10).map(s => `${inline(s.name, 60)} (${s.reason})`).join(', ')}` : ''}` },
})
own({
  name: 'merge_contacts', label: 'Merge two contacts', group: 'Cannot be undone', risk: 'destructive', description: 'Makes one contact out of two that are the same person. Everything moves to the first.', input: z.object({ keepId: contactId, otherId: contactId }),
  title: a => `Merge ${getContact(a.otherId).name} into ${getContact(a.keepId).name}`, run: a => `Merged. Everything is on ${contactLink(mergeContacts(a.keepId, a.otherId))}`,
})

own({
  name: 'find_duplicates', label: 'Find duplicates', group: 'Look up', risk: 'read', description: 'Contacts that look like the same person, for merge_contacts.', input: z.object({}), title: () => 'Find duplicates',
  run: () => lines(findDuplicates().map(g => `${inline(g.reason)}: ${g.contacts.map(c => `${contactLink(c)} (${[formatPhone(c.phone), inline(c.email, 80), `added ${when(c.createdAt)}`].filter(Boolean).join(', ')})`).join(' and ')}`), 'Nobody is there twice.', 30),
})
own({
  name: 'save_addresses', label: 'Add another email or phone number', group: 'Contacts', risk: 'write', description: 'Adds more email addresses or phone numbers to a contact, or takes some of these off. The main ones change with update_contact.', input: z.object({ contactId, add: z.array(z.string().min(3).max(320)).max(20).optional(), remove: z.array(z.string().min(3).max(320)).max(20).optional() }),
  title: a => `Change the other addresses of ${getContact(a.contactId).name}: ${[a.add?.length && `add ${a.add.join(', ')}`, a.remove?.length && `take off ${a.remove.join(', ')}`].filter(Boolean).join(' and ') || 'nothing'}`,
  run: ({ contactId: c, add = [], remove = [] }) => {
    const { name, additionalEmails, additionalPhones } = getContact(c), email = (v: string) => v.includes('@'), off = remove.map(v => (email(v) ? normalizeEmail(v) : normalizePhone(v)))
    const not = remove.filter((_, i) => ![...additionalEmails, ...additionalPhones].includes(off[i] ?? ''))
    if (not.length) throw new AppError(`Not among the other addresses of ${name}: ${not.join(', ')}. The main ones change with update_contact`)
    const now = updateContact(c, { additionalEmails: [...additionalEmails.filter(v => !off.includes(v)), ...add.filter(email)], additionalPhones: [...additionalPhones.filter(v => !off.includes(v)), ...add.filter(v => !email(v))] })
    return `${contactLink(now)} has ${[now.email, ...now.additionalEmails, ...[now.phone, ...now.additionalPhones].map(formatPhone)].filter(Boolean).join(', ') || 'no address now'}`
  },
})
own({
  name: 'never_email', label: 'Change the never-email list', group: 'Reach people', risk: 'write', description: 'Puts email addresses or whole domains on the list that no automation and no agent writes to, or takes them off.', input: z.object({ add: z.array(z.string().min(3).max(320)).max(500).optional(), remove: z.array(z.string().min(3).max(320)).max(100).optional() }),
  careful: a => !!a.remove?.length,
  title: a => [a.add?.length && `Never email ${short(a.add.join(', '))}`, a.remove?.length && `Allow emails to ${short(a.remove.join(', '))} again`].filter(Boolean).join('. ') || 'Change nothing',
  run: ({ add = [], remove = [] }) => {
    const all = remove.length ? listBlocked() : [], off = remove.map(v => all.find(b => same(b.value, v) || b.value === hashOf(v)) ?? v), missing = off.filter(b => typeof b === 'string')
    if (missing.length) throw new AppError(`Not on the list: ${missing.join(', ')}`)
    for (const b of off) if (typeof b !== 'string') unblock(b.id)
    if (add.length) block(add)
    return 'Saved. The list is under [Never email](/workflows?tab=never-email)'
  },
})
const WENT = (value: string) => asSeen(() => {
  const named = listDeleted({ search: value, limit: 20 }).rows, exact = named.filter(r => same(r.name, value)), all = named.length ? named : listDeleted({ limit: 1000 }).rows.filter(r => r.id === value)
  const one = exact.length === 1 ? exact : all
  if (one.length !== 1) throw new AppError(one.length ? `Several fit. Say which by id: ${one.map(r => `${inline(r.name, 80)}, ${r.kind}${r.detail ? `, ${inline(r.detail, 80)}` : ''}, deleted ${when(r.deletedAt)} (id ${r.id})`).join('; ')}` : `Nothing called "${value}" was deleted in the last 30 days`)
  return one[0]
})
own({
  name: 'bring_back', label: 'Bring back what was deleted', group: 'Contacts', risk: 'write', description: 'Brings back a contact, company or opportunity that was deleted in the last 30 days, with everything about it.', input: z.object({ record: z.string().min(2).max(200).describe('Its name, email or id') }),
  title: a => { const r = WENT(a.record); return `Bring back the ${r.kind} ${r.name}` }, run: a => { const r = WENT(a.record); bringBack([r.id]); return `Back: [${inline(r.name).replace(/[[\]]/g, '')}](${{ contact: `/contacts/${r.id}`, company: `/companies/${r.id}`, opportunity: `/opportunities?deal=${r.id}` }[r.kind]})` },
})

// ---- Looking things up ----

own({
  name: 'list_notes', label: 'Read notes', group: 'Look up', risk: 'read', description: 'Notes on a contact, company or opportunity, or all notes with some words in them, newest first.',
  input: z.object({ contactId: contactId.optional(), companyId: id.optional(), opportunityId: id.optional(), search: z.string().max(200).optional() }), title: a => (a.contactId ? `Read the notes on ${findContact(a.contactId)?.name ?? 'a contact'}` : a.search ? `Look for notes about "${a.search}"` : 'Read notes'),
  run: ({ search, ...q }) => lines(listNotes(q).filter(n => !search || hasWords(n.body, search)).map(n => `${when(n.createdAt)}${n.contactId ? ` about ${contactLink({ id: n.contactId, name: n.contactName ?? 'a contact' })}` : ''} (noteId ${n.id})\n${fence('a note on file', n.body, 1500)}`), 'No notes.', 20),
})
own({
  name: 'find_files', label: 'Find files', group: 'Look up', risk: 'read', description: 'Files in the CRM by name, folder, or the contact, company or opportunity they belong to, newest first.',
  input: z.object({ search: z.string().max(200).optional(), folder: z.string().max(200).optional(), contactId: contactId.optional(), companyId: id.optional(), opportunityId: id.optional() }), title: a => `Find files${a.search ? ` called "${a.search}"` : a.contactId ? ` of ${findContact(a.contactId)?.name ?? 'a contact'}` : ''}`,
  run: ({ search, folder, ...q }) => lines(listFiles(q).filter(f => (!search || hasWords(f.name, search)) && (!folder || same(f.folder ?? 'General', folder))).map(f => `${link(f.name, `/files?open=${f.id}`)} ${f.folder ?? (f.messageId ? 'from a message' : 'General')}, ${when(f.createdAt)}, ${Math.max(1, Math.round(f.size / 1024))} KB (fileId ${f.id})`), 'No files.', 40),
})
own({
  name: 'read_file', label: 'Read a file', group: 'Look up', risk: 'read', description: 'The words in a PDF, Word, CSV or text file. Long files come in parts: ask again with from.', input: z.object({ fileId: id, from: z.number().int().min(0).optional().describe('Start at this character') }),
  title: a => `Read the file "${getFile(a.fileId).name}"`,
  run: async ({ fileId, from = 0 }) => { const f = getFile(fileId), text = await fileText(f), part = text.slice(from, from + 30_000); return part ? `${fence(f.name, part, 30_000)}${from + part.length < text.length ? `\n(This is up to character ${from + part.length} of ${text.length}.)` : ''}` : text ? 'That is past the end of it.' : 'There is no text in it, so it is probably a scan or only pictures. You can look at it yourself once the owner adds it to this chat with the paperclip.' },
})
own({
  name: 'get_activity', label: 'See what happened', group: 'Look up', risk: 'read', description: 'What was done and by whom (the owner, an automation, an agent or a contact), newest first. For one contact, company or opportunity, or for everything.',
  input: z.object({ contactId: contactId.optional(), companyId: id.optional(), opportunityId: id.optional(), days: z.number().int().min(1).max(365).optional(), by: z.enum(['me', 'workflow', 'agent', 'contact', 'campaign']).optional() }), title: a => `See what happened${a.contactId ? ` with ${findContact(a.contactId)?.name ?? 'a contact'}` : ''}${a.days ? ` in the last ${a.days === 1 ? 'day' : `${a.days} days`}` : ''}`,
  run: a => {
    const about = and(a.contactId ? eq(activities.contactId, a.contactId) : undefined, a.companyId ? or(eq(activities.companyId, a.companyId), eq(contacts.companyId, a.companyId)) : undefined, a.opportunityId ? eq(activities.opportunityId, a.opportunityId) : undefined, a.by ? eq(activities.actor, a.by) : undefined, a.days ? gte(activities.createdAt, Date.now() - a.days * 86_400_000) : undefined)
    const mine = eq(contacts.id, activities.contactId), latest = db.select({ at: activities.createdAt, by: activities.actor, title: activities.title, first: contacts.firstName, last: contacts.lastName }).from(activities).leftJoin(contacts, mine).where(about).orderBy(desc(activities.createdAt)).limit(40).all()
    // Fifty texts in a row would push everything else out of the list, so all of it is counted first.
    const kinds = db.select({ by: activities.actor, type: activities.type, n: count() }).from(activities).leftJoin(contacts, mine).where(about).groupBy(activities.actor, activities.type).orderBy(desc(count())).all()
    const total = kinds.reduce((n, k) => n + k.n, 0), who = (by: string) => ({ me: 'the owner', agent: 'AI', sync: 'a sync', workflow: 'automations', campaign: 'email campaigns' })[by] ?? by
    if (!total) return 'Nothing happened.'
    const counts = [...Map.groupBy(kinds, k => k.by)].map(([by, all]) => `- ${who(by)}: ${all.map(k => `${k.n} times ${(EVENTS[k.type] ?? k.type.replaceAll('_', ' ')).toLowerCase()}`).join(', ')}`)
    return `${total} things in all, by who did them:\n${counts.join('\n')}\n\n${total > latest.length ? `The latest ${latest.length}` : 'One by one'}:\n${fence('the history in the CRM', latest.map(r => `- ${when(r.at)}, ${who(r.by)}${r.first || r.last ? `, ${r.first} ${r.last}` : ''}: ${short(r.title, 160)}`).join('\n'), 9000)}`
  },
})
own({
  name: 'find_scheduled', label: 'List planned messages', group: 'Look up', risk: 'read', description: 'Texts and emails that are planned but have not gone out yet.', input: z.object({ contactId: contactId.optional() }), title: () => 'List planned messages',
  run: a => lines([...(a.contactId ? [] : listMany().map(m => `${m.paused ? 'Paused' : 'Going out'}, one ${m.channel === 'sms' ? 'text' : 'email'} to ${m.total} people, ${m.left} still to go: ${short(m.text, 200)}`)), ...listScheduled(a.contactId).map(m => `${when(m.scheduledAt)}, ${m.channel === 'sms' ? 'text' : 'email'} to ${contactLink({ id: m.contactId, name: m.contactName })}: ${short(m.subject || m.body, 200)} (messageId ${m.id})`)], 'Nothing is planned.'),
})
own({
  name: 'cancel_scheduled', label: 'Cancel a planned message', group: 'Conversations', risk: 'write', description: 'Takes back a text or email that has not gone out yet.', input: z.object({ messageId: id }),
  title: a => { const m = getMessage(a.messageId); return `Cancel the ${m.channel === 'sms' ? 'text' : 'email'} to ${findContact(m.contactId)?.name ?? 'someone'}: ${short(m.subject || m.body, 120)}` }, run: a => { cancelScheduled(a.messageId); return 'Cancelled. It will not go out' },
})
own({
  name: 'change_scheduled', label: 'Change a planned message', group: 'Conversations', risk: 'outbound', description: 'Moves a text or email that has not gone out yet to another time, or writes it anew, in plain text.', input: z.object({ messageId: id, sendAt: time.optional(), subject: z.string().min(1).max(300).optional(), body: z.string().min(1).max(20_000).optional() }),
  title: a => { const m = getMessage(a.messageId); return `Change the ${m.channel === 'sms' ? 'text' : 'email'} to ${findContact(m.contactId)?.name ?? 'someone'}: ${[a.sendAt && `send it on ${when(toMs(a.sendAt))}`, a.subject && `subject "${short(a.subject, 100)}"`, a.body && `"${short(a.body)}"`].filter(Boolean).join(', ') || 'nothing'}` },
  run: async ({ messageId, sendAt, subject, body }) => {
    const at = sendAt ? toMs(sendAt) : undefined, { channel } = getMessage(messageId)
    if (at && at <= Date.now()) throw new AppError('That time is over already')
    const m = await updateScheduled(messageId, { ...(at && { scheduledAt: at }), ...(subject && { subject }), ...(body && { body, ...(channel === 'email' && { html: asHtml(body) }) }) })
    return `It goes out on ${when(m.scheduledAt)}`
  },
})
const noteFor = (noteId: string) => { const n = asSeen(() => listNotes()).find(x => x.id === noteId); if (!n) throw new AppError('Note not found', { status: 404, code: 'not_found' }); return n }
own({
  name: 'change_note', label: 'Change a note', group: 'Notes and tasks', risk: 'write', description: 'Changes the words of a note, or pins it to the top. Read it with list_notes first and send the whole new text.', input: z.object({ noteId: id, body: z.string().min(1).max(20_000).optional(), pinned: z.boolean().optional() }),
  title: a => `Change the note "${short(noteFor(a.noteId).body, 60)}"${a.body ? `: ${short(a.body)}` : a.pinned === undefined ? '' : a.pinned ? ': pin it' : ': take the pin off'}`, run: ({ noteId, ...a }) => { updateNote(noteFor(noteId).id, a); return 'Note changed' },
})
own({
  name: 'change_file', label: 'Rename or move a file', group: 'Set up', risk: 'write', description: 'Renames a file, puts it in a folder, or files it with a contact, company or opportunity.', input: z.object({ fileId: id, name: z.string().min(1).max(300).optional(), folder: z.string().max(200).optional().describe('Empty takes it out'), contactId: contactId.optional(), companyId: id.optional(), opportunityId: id.optional() }),
  title: ({ fileId, name, folder, ...to }) => `Change the file "${getFile(fileId).name}": ${[name && `call it "${name}"`, folder !== undefined && (folder.trim() ? `put it in the folder "${folder.trim()}"` : 'take it out of its folder'), to.contactId && `file it with ${getContact(to.contactId).name}`, (to.companyId || to.opportunityId) && 'file it with a record'].filter(Boolean).join(', ') || 'nothing'}`,
  run: ({ fileId, folder, ...a }) => { const f = updateFile(getFile(fileId).id, { ...a, ...(folder === undefined ? {} : { folder: folder.trim() || null }) }); return `Saved ${link(f.name, `/files?open=${f.id}`)}` },
})
own({
  name: 'repeat_task', label: 'Repeat a task', group: 'Notes and tasks', risk: 'write', description: 'Makes a task come back by itself after it is done, or stops that. Create the task first.', input: z.object({ taskId: id, every: z.enum(['day', 'weekday', 'week', 'month', 'year', 'never']), n: z.number().int().min(1).max(52).optional().describe('2 with week is every two weeks') }),
  title: a => (a.every === 'never' ? `Stop repeating "${getTask(a.taskId).title}"` : `Repeat "${getTask(a.taskId).title}" every ${a.n && a.n > 1 ? `${a.n} ${a.every}s` : a.every}`),
  run: a => { updateTask(a.taskId, { repeat: a.every === 'never' ? null : taskInput.shape.repeat.parse({ every: a.every, n: a.n ?? 1 }) }); return 'Done' },
})

// ---- Agents ----

const bot = (value: string) => pick(listAgents(), value, 'agent')
const toolNames = z.array(z.string().max(60)).max(60)
const startsInput = z.object({ when: z.enum(['by_hand', 'schedule', ...AGENT_EVENTS]), every: z.enum(['hour', 'day', 'week', 'month']).optional(), time: z.string().max(5).optional().describe('HH:MM, 24 hours'), day: day.optional(), dayOfMonth: z.number().int().min(1).max(31).optional(), weekdaysOnly: z.boolean().optional() })
function startsWhen({ when: on, every = 'day', time = '09:00', ...more }: z.infer<typeof startsInput>, was: AgentTrigger) {
  const wish = on === 'by_hand' ? { type: 'manual' } : on === 'schedule' ? { type: 'schedule', schedule: { every, ...(every !== 'hour' && { time }), ...(every === 'week' && { day: more.day ?? 'mon' }), ...(every === 'month' && { dayOfMonth: more.dayOfMonth ?? 1 }), ...(more.weekdaysOnly && { weekdaysOnly: true }) } } : was.type === 'event' && was.event === on ? was : { type: 'event', event: on }
  const made = agentInput.shape.trigger.unwrap().safeParse(wish)
  if (!made.success) throw new AppError(`"${time}" is not a time. Write it like 08:30`)
  return made.data
}
const saysWhen = (t: AgentTrigger) => (t.type === 'manual' ? 'start it only by hand' : t.type === 'event' ? `start it on ${t.event.replaceAll('_', ' ')}` : `start it every ${t.schedule.every}${t.schedule.day ? ` on ${DAYS[t.schedule.day]}` : t.schedule.dayOfMonth ? ` on day ${t.schedule.dayOfMonth}` : ''}${t.schedule.time ? ` at ${t.schedule.time}` : ''}`)
/** What an agent may do after a change, tool by tool. */
function allowed(a: { byItself?: string[]; askFirst?: string[]; never?: string[] }) {
  const all = ([['auto', a.byItself], ['ask', a.askFirst], ['off', a.never]] as [ToolMode, string[] | undefined][]).flatMap(([mode, names]) => (names ?? []).map((name): AgentToolSetting => ({ name, mode })))
  for (const { name } of all) if (!findTool(name) || findTool(name)!.ownerOnly) throw new AppError(`No agent can have "${name}"`)
  return all
}
own({
  name: 'get_agents', label: 'Look at agents', group: 'Look up', risk: 'read', description: 'All AI agents, or everything about one: its instructions, when it starts, what it may do and its latest runs.', input: z.object({ agentId: ref('Agent').optional() }), title: a => (a.agentId ? `Read the agent "${bot(a.agentId).name}"` : 'List agents'),
  run: a => (a.agentId ? agentText(bot(a.agentId).id) : lines(listAgents().map(x => `${link(x.name, `/agents/${x.id}`)} ${x.enabled ? 'on' : 'off'}, ${x.runsThisMonth} runs this month. ${inline(x.description, 200)}`), 'No agents yet.')),
})
own({
  name: 'create_agent', label: 'Make an agent', group: 'AI agents', risk: 'write', description: 'Makes an AI agent from a description and saves it switched off. Pass on everything that was asked for. Takes up to a minute.', input: z.object({ description: z.string().min(5).max(5000) }), title: a => `Make an agent: ${short(a.description, 160)}`,
  run: async a => { const { name, description, instructions, model, tools, trigger } = await draftAgent(a.description), made = saveAgent(null, { name, description, instructions, model, tools, trigger: trigger as Parameters<typeof saveAgent>[1]['trigger'], enabled: false }); return `Made the agent ${link(made.name, `/agents/${made.id}`)}. It is switched off. Its instructions:\n${short(made.instructions, 1500)}` },
})
own({
  name: 'change_agent', label: 'Change an agent', group: 'AI agents', risk: 'write', description: 'Changes an agent, when it starts, or switches it on or off. byItself, askFirst and never take tool names. Read it with get_agents first, and send the whole new instructions, not only the change.',
  input: z.object({ agentId: ref('Agent'), name: z.string().min(1).max(200).optional(), description: z.string().max(2000).optional(), instructions: z.string().max(20_000).optional(), model: z.enum(['fast', 'smart', 'best']).optional(), enabled: z.boolean().optional(), monthlyCapUsd: z.number().min(0).max(1000).optional(), starts: startsInput.optional(), byItself: toolNames.optional(), askFirst: toolNames.optional(), never: toolNames.optional() }),
  // What an agent may do, and anything about one that is at work, only changes with a yes.
  careful: a => { const { agentId, enabled, ...rest } = a, only = Object.values(rest).every(v => v === undefined); return !!enabled || !!a.byItself || !!a.askFirst || !!a.never || a.monthlyCapUsd !== undefined || (bot(agentId).enabled && !only) },
  title: a => {
    const x = bot(a.agentId), said = (names: string[] | undefined, how: string) => names?.length && `${names.map(n => findTool(n)?.label.toLowerCase() ?? n).join(', ')} ${how}`
    allowed(a)
    return `Change the agent "${x.name}": ${[a.enabled !== undefined && `switch it ${a.enabled ? 'on' : 'off'}`, a.name && `call it "${a.name}"`, a.starts && saysWhen(startsWhen(a.starts, x.trigger)), a.model && `use the ${a.model} model`, a.monthlyCapUsd !== undefined && `limit it to $${a.monthlyCapUsd} a month`, said(a.byItself, 'without asking'), said(a.askFirst, 'only after asking'), said(a.never, 'never'), a.description !== undefined && 'new description', a.instructions && 'new instructions'].filter(Boolean).join('; ') || 'nothing'}`
  },
  run: ({ agentId, byItself, askFirst, never, starts, ...patch }) => {
    const x = bot(agentId), set = allowed({ byItself, askFirst, never })
    const saved = saveAgent(x.id, { ...patch, ...(starts && { trigger: startsWhen(starts, x.trigger) }), ...(set.length ? { tools: [...x.tools.filter(t => !set.some(s => s.name === t.name)), ...set] } : {}) })
    return `Changed ${link(saved.name, `/agents/${saved.id}`)}. It is ${saved.enabled ? 'on' : 'off'}`
  },
})
own({
  name: 'run_agent', label: 'Start an agent', group: 'AI agents', risk: 'outbound', description: 'Starts an agent now, for one contact or for a task. It works by its own rules, so it may message people it is allowed to message.', input: z.object({ agentId: ref('Agent'), contactId: contactId.optional(), task: z.string().max(5000).optional() }),
  title: a => `Start the agent "${bot(a.agentId).name}"${a.contactId ? ` for ${findContact(a.contactId)?.name ?? 'a contact'}` : ''}${a.task ? `: ${short(a.task, 160)}` : ''}`,
  run: a => { if (a.contactId) getContact(a.contactId); const x = getAgent(bot(a.agentId).id), { run } = startAgent(x, { contactId: a.contactId, task: a.task, byHand: true, outside: false, depth: 1, why: 'The owner started you from the chat.' }); return `Started. ${link(x.name, `/agents/${x.id}?tab=runs&run=${run.id}`)} is working on it` },
})

// ---- Words the CRM uses again and again ----

own({
  name: 'save_template', label: 'Save a template', group: 'Set up', risk: 'write', description: 'Writes or changes a text or email template, in plain text. {{contact.first_name}}, {{contact.company_name}}, {{user.first_name}} and {{location.name}} are filled in when it is used.',
  input: z.object({ templateId: ref('Template').optional().describe('Leave out for a new one'), name: z.string().min(1).max(200).optional(), channel: sendInput.shape.channel.exclude(['comment']).optional(), subject: z.string().max(300).optional(), body: z.string().min(1).max(20_000).optional() }),
  title: a => (a.templateId ? `Change the template "${pick(myTemplates(), a.templateId, 'template').name}"${a.name ? `, call it "${a.name}"` : ''}` : `Save the ${a.channel === 'email' ? 'email' : 'text'} template "${a.name ?? 'New template'}"`),
  run: ({ templateId, ...a }) => { const old = templateId ? pick(myTemplates(), templateId, 'template') : null, channel = old?.channel ?? a.channel ?? 'sms', t = saveTemplate({ ...(old ? { id: old.id } : { name: a.name ?? 'New template', channel }), ...(a.name ? { name: a.name } : {}), ...(a.subject !== undefined ? { subject: a.subject } : {}), ...(a.body ? { body: channel === 'email' ? asHtml(a.body) : a.body } : {}) }); return `Saved ${link(t.name, `/settings/templates?template=${t.id}`)}` },
})
const TEXTS: Record<string, string> = { businessName: 'your business name', ownerName: 'your name', website: 'your website', address: 'your address', emailSignature: 'your email signature', aboutBusiness: 'the text about your business', aiVoice: 'how AI writes', timezone: 'your time zone', currency: 'your currency' }
own({
  name: 'update_business', label: 'Change your business details', group: 'Set up', risk: 'write', description: 'Changes what the CRM knows about the business. aboutBusiness is what every AI reads, aiVoice how AI writes. Send the whole new text.',
  input: z.object({ businessName: z.string().max(200), ownerName: z.string().max(200), website: z.string().max(300), address: z.string().max(500), emailSignature: z.string().max(5000), aboutBusiness: z.string().max(20_000), aiVoice: z.string().max(5000) }).partial().extend(accountInput.pick({ timezone: true, currency: true }).partial().shape),
  // All of it goes out to people or into every AI prompt.
  careful: () => true, title: a => `Change ${Object.keys(a).map(k => TEXTS[k]).join(' and ') || 'nothing'}`, run: a => { setAccount(a); return `Saved. It is under ${a.ownerName ?? a.emailSignature ? '[My profile](/settings/profile)' : '[Your business](/settings/business)'}` },
})
own({
  name: 'save_tag', label: 'Make or change a tag', group: 'Set up', risk: 'write', description: 'Makes a tag, renames it, gives it a color or description, or merges it into another one, which moves everyone over.', input: z.object({ tag: z.string().min(1).max(100).describe('Its name now, or the name of a new one'), newName: z.string().min(1).max(100).optional(), color, description: z.string().max(300).optional(), mergeInto: z.string().min(1).max(100).optional() }),
  careful: a => !!a.mergeInto,
  title: a => (a.mergeInto ? `Merge the tag "${pick(listTags(), a.tag, 'tag').name}" into "${pick(listTags(), a.mergeInto, 'tag').name}"` : `${listTags().some(t => same(t.name, a.tag) || t.id === a.tag) ? 'Change' : 'Make'} the tag "${a.tag}"${a.newName ? `, call it "${a.newName}"` : ''}`),
  run: a => {
    if (a.mergeInto) { mergeTag(pick(listTags(), a.tag, 'tag').id, pick(listTags(), a.mergeInto, 'tag').id); return 'Merged' }
    const t = resolveTag(a.tag), patch = { ...(a.newName ? { name: a.newName } : {}), ...(a.color ? { color: a.color } : {}), ...(a.description !== undefined ? { description: a.description } : {}) }
    return `Saved the tag "${Object.keys(patch).length ? updateTag(t.id, patch).name : t.name}"`
  },
})

// ---- Pipelines, fields, lists and calendars ----

const stageInput = z.object({ name: z.string().min(1).max(100), was: z.string().max(100).optional().describe('Its name now, when you rename it'), chance: z.number().int().min(0).max(100).optional().describe('How likely a deal in it is won, in percent. The forecast uses it, so give every stage of a new pipeline one'), color, staleDays: z.number().int().min(1).max(365).optional().describe('Days without a move before a deal counts as quiet') })
type StageChange = z.infer<typeof stageInput>
const pipe = (value: string) => pick(asSeen(listPipelines), value, 'pipeline')
const dropped = (p: ReturnType<typeof pipe>, stages: StageChange[]) => p.stages.filter(s => !stages.some(n => same(n.was ?? n.name, s.name)))
own({
  name: 'save_pipeline', label: 'Make or change a pipeline', group: 'Set up', risk: 'write', description: 'Makes a pipeline, renames it, or sets its stages. stages is the whole list in order: a stage that is not in it is removed, and its deals go where moveTo says.',
  input: z.object({ pipelineId: ref('Pipeline').optional().describe('Leave out for a new one'), name: z.string().min(1).max(200).optional(), projectId: groupInput.projectId, stages: z.array(stageInput).min(1).max(30).optional(), moveTo: z.string().max(100).optional().describe('Name of the stage that takes the deals of removed stages') }),
  careful: a => !!a.pipelineId && !!a.stages && dropped(pipe(a.pipelineId), a.stages).length > 0,
  title: a => {
    const p = a.pipelineId ? pipe(a.pipelineId) : null, gone = p && a.stages ? dropped(p, a.stages) : []
    return `${p ? `Change the pipeline "${p.name}"${a.name ? `, call it "${a.name}"` : ''}` : `Make the pipeline "${a.name ?? 'New pipeline'}"`}${a.projectId === undefined ? '' : a.projectId ? ` in the project "${projectFor(a.projectId).name}"` : ' in no project'}${a.stages ? `: ${a.stages.map(s => s.name).join(' > ')}` : ''}${gone.length ? `. Removes ${gone.map(s => `"${s.name}"`).join(', ')}${a.moveTo ? ` and moves their deals to "${a.moveTo}"` : ''}` : ''}`
  },
  run: a => {
    const p = a.pipelineId ? pipe(a.pipelineId) : null, to = groups({ projectId: a.projectId })
    const stages = a.stages?.map(s => { const old = p?.stages.find(x => same(x.name, s.was ?? s.name)); return { ...(old ? { id: old.id } : {}), name: s.name, color: s.color ?? old?.color, probability: s.chance ?? old?.probability, ...(s.staleDays ? { staleDays: s.staleDays } : {}) } })
    const target = a.moveTo && p?.stages.find(s => same(s.name, a.moveTo!))
    const saved = p ? savePipeline(p.id, { name: a.name, ...to, stages, ...(target ? { moveTo: Object.fromEntries(dropped(p, a.stages ?? []).map(s => [s.id, target.id])) } : {}) }) : createPipeline({ name: a.name ?? 'New pipeline', ...to, stages })
    return `Saved ${link(saved.name, `/opportunities?pipeline=${saved.id}`)}: ${saved.stages.map(s => s.name).join(' > ')}`
  },
})
const field = (value: string) => { const f = listFields().find(x => x.id === value || `${x.object}.${x.key}` === value || same(x.name, value)); if (!f) throw new AppError(`There is no field "${value}". There is: ${listFields().map(x => `${x.object}.${x.key}`).join(', ')}`); return f }
own({
  name: 'save_field', label: 'Make or change a field', group: 'Set up', risk: 'write', description: 'Makes a custom field on contacts, companies or opportunities, or renames one, changes its choices or puts it in a folder.', input: z.object({ field: z.string().max(200).optional().describe('Leave out for a new one. Otherwise like contact.industry'), object: fieldInput.shape.object.optional(), name: z.string().min(1).max(200).optional(), type: fieldInput.shape.type.exclude(['member']).optional(), options: fieldInput.shape.options.optional().describe('The choices, for select and multiselect'), folder: z.string().max(80).optional().describe('The folder it is shown in. Empty takes it out') }),
  title: a => (a.field ? `Change the field "${field(a.field).name}"${a.name ? `, call it "${a.name}"` : ''}${a.options ? `, choices: ${a.options.join(', ')}` : ''}${a.folder === undefined ? '' : a.folder.trim() ? `, in the folder "${a.folder.trim()}"` : ', in no folder'}` : `Add the ${a.object ?? 'contact'} field "${a.name ?? ''}"${a.options?.length ? `: ${a.options.join(', ')}` : ''}${a.folder?.trim() ? ` in the folder "${a.folder.trim()}"` : ''}`),
  run: a => {
    const { field: at, object = 'contact', name, type, options } = a, was = at ? field(at) : null, wish = a.folder?.trim()
    const folder = wish === undefined ? undefined : listFields(was?.object ?? object).find(x => x.folder && same(x.folder, wish))?.folder ?? (wish || null)
    if (was) { const f = updateField(was.id, { ...(name ? { name } : {}), ...(options ? { options } : {}), ...(folder === undefined ? {} : { folder }) }); return `Saved "${f.name}"` }
    if (!name) throw new AppError('The field needs a name')
    const f = createField({ object, name, type: type ?? (options?.length ? 'select' : 'text'), options: options ?? [], folder })
    return `Added the field "${f.name}" (${f.object}.${f.key})`
  },
})
own({
  name: 'save_list', label: 'Save a contact list', group: 'Set up', risk: 'write', description: 'Saves a list of contacts that keeps itself up to date from filters, or changes one. The filters are the same as in find_contacts.', input: z.object({ list: ref('List').optional().describe('Leave out for a new one'), name: z.string().min(1).max(200).optional(), filters: conditionGroup.optional() }),
  title: a => `${a.list ? `Change the list "${pick(myLists(), a.list, 'contact list').name}"${a.name ? `, call it "${a.name}"` : ''}` : `Save the list "${a.name ?? 'New list'}"`}${a.filters ? `: ${filterText(withIds(a.filters), 'contact')}` : ''}`,
  run: a => { const old = a.list ? pick(myLists(), a.list, 'contact list') : null, l = saveSmartList({ ...(old ? { id: old.id } : { object: 'contact', name: a.name ?? 'New list' }), ...(a.name ? { name: a.name } : {}), ...(a.filters ? { filters: withIds(a.filters) } : {}) }); return `Saved ${link(l.name, `/contacts?list=${l.id}`)} with ${asSeen(() => listContacts({ filters: l.filters, limit: 0 }).total)} people in it` },
})
const hours = z.partialRecord(day, z.string().max(100)).describe('Open hours per day, like { "mon": "09:00-12:00, 13:00-17:00", "sat": "closed" }. Days you leave out stay as they are')
function openHours(given: Partial<Record<string, string>>): Availability {
  return Object.fromEntries(Object.entries(given).map(([d, text]) => [d, /closed|^\s*$/i.test(text!) ? [] : text!.split(',').map(span => { const m = /^\s*(\d{1,2}:\d{2})\s*(?:-|to)\s*(\d{1,2}:\d{2})\s*$/.exec(span); if (!m) throw new AppError(`"${span.trim()}" are not hours. Write them like 09:00-17:00`); return { start: m[1].padStart(5, '0'), end: m[2].padStart(5, '0') } })]))
}
const DAYS: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
const SAY: Record<string, (v: unknown) => string> = {
  durationMin: v => `${v} minutes`, intervalMin: v => `a start every ${v} minutes`, bufferBeforeMin: v => `${v} minutes free before`, bufferAfterMin: v => `${v} minutes free after`, minNoticeMin: v => `${v} minutes notice`, maxDaysAhead: v => `up to ${v} days ahead`,
  locationType: v => ({ google_meet: 'on Google Meet', phone: 'by phone' })[String(v)] ?? 'at a place', locationValue: v => String(v), description: () => 'new description', active: v => (v ? 'switched on' : 'switched off'), bookingPage: v => `booking page ${v ? 'on' : 'off'}`,
  reminders: v => { const { on, channel, before } = v as z.infer<typeof remindersInput>; return on === false ? 'no reminders' : `reminders${channel ? ` by ${{ sms: 'text', email: 'email', both: 'text and email' }[channel]}` : ''}${before ? `, ${before.map(sayDuration).join(' and ')} before` : ''}` },
}
own({
  name: 'save_calendar', label: 'Make or change a calendar', group: 'Set up', risk: 'write', description: 'Makes a calendar that people can be booked into, or changes its name, length, open hours, breaks, notice or place, switches it or its booking page on or off, or sets who is reminded before.',
  input: calendarInput.pick({ name: true, description: true, durationMin: true, intervalMin: true, bufferBeforeMin: true, bufferAfterMin: true, minNoticeMin: true, maxDaysAhead: true, locationType: true, locationValue: true, active: true }).extend({ calendarId: ref('Calendar').optional().describe('Leave out for a new one'), hours: hours.optional(), bookingPage: z.boolean().optional(), reminders: remindersInput.optional() }),
  careful: a => !!a.bookingPage || (!!a.reminders && a.reminders.on !== false),
  title: ({ calendarId, name, hours: h, ...rest }) => `${calendarId ? `Change the calendar "${pick(listCalendars(), calendarId, 'calendar').name}"${name ? `, call it "${name}"` : ''}` : `Make the calendar "${name ?? 'New calendar'}"`}${[...Object.entries(rest).filter(([, v]) => v !== undefined).map(([k, v]) => SAY[k](v)), ...Object.entries(h ?? {}).map(([d, t]) => `${DAYS[d]} ${t}`)].map((x, i) => `${i ? ', ' : ': '}${x}`).join('')}`,
  run: ({ calendarId, hours: h, bookingPage, reminders, ...rest }) => {
    const old = calendarId ? pick(listCalendars(), calendarId, 'calendar') : null, open = h && { availability: { ...(old?.availability ?? {}), ...openHours(h) } }, a = { ...rest, ...(bookingPage !== undefined && { booking: { on: bookingPage } }) }
    const c = old ? updateCalendar(old.id, { ...a, ...open }) : createCalendar({ ...a, ...open, name: a.name ?? 'New calendar' })
    if (reminders) setReminders(c.id, reminders)
    return `Saved the calendar "${c.name}" (calendarId ${c.id}). It is under [Calendars](/settings/calendars)`
  },
})
const dayText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
own({
  name: 'set_days_off', label: 'Set days off', group: 'Set up', risk: 'write', description: 'Days on which nobody can book, such as a holiday. Appointments that are already there stay.', input: z.object({ from: dayText, to: dayText.optional(), label: z.string().max(100).optional(), remove: z.boolean().optional().describe('True opens those days again') }),
  title: a => { const say = (d: string) => format(new Date(`${d}T12:00`), 'MMM d'); return `${a.remove ? 'Open again' : 'Take off'} ${say(a.from)}${a.to && a.to !== a.from ? ` to ${say(a.to)}` : ''}${a.label ? `, ${a.label}` : ''}` },
  run: ({ from, to = from, label, remove }) => {
    if (to < from) throw new AppError('The last day must be after the first')
    const { daysOff } = getBookingRules()
    saveBookingRules({ daysOff: remove ? daysOff.filter(d => d.to < from || d.from > to) : [...daysOff, { from, to, ...(label ? { label } : {}) }].sort((x, y) => x.from.localeCompare(y.from)) })
    return remove ? 'Those days are open again' : 'Nobody can book on those days'
  },
})

own({
  name: 'change_website_chat', label: 'Change the website chat', group: 'Set up', risk: 'write', careful: () => true, description: 'Changes the chat on the owner\'s website: on or off, its words, color, side, and what it asks for. The open screen /settings/widget says what it is now.',
  input: widgetInput.pick({ on: true, greeting: true, intro: true, thanks: true, color: true, side: true, theme: true, phone: true, email: true }), title: a => `Change the website chat: ${Object.entries(a).map(([k, v]) => (k === 'on' ? (v ? 'switch it on' : 'switch it off') : `${k} to "${short(String(v), 120)}"`)).join(', ') || 'nothing'}`,
  run: a => { const { settings } = saveWidget(a); return `Saved. The chat is ${settings.on ? 'on' : 'off'}. It is under [Website chat](/settings/widget)` },
})

// ---- Taking things away ----

const tables = {
  workflow: { say: (v: string) => { const w = flow(v); return `the automation "${w.name}"${w.status === 'published' ? ', which is on now' : ''}` }, remove: (v: string) => deleteWorkflow(flow(v).id) },
  agent: { say: (v: string) => `the agent "${bot(v).name}" and everything it did`, remove: (v: string) => deleteAgent(bot(v).id) },
  template: { say: (v: string) => `the template "${pick(myTemplates(), v, 'template').name}"`, remove: (v: string) => deleteTemplate(pick(myTemplates(), v, 'template').id) },
  list: { say: (v: string) => { const l = pick(myLists(), v, 'contact list'); return `the list "${l.name}"${users(l.id)}. The people in it stay` }, remove: (v: string) => deleteSmartList(pick(myLists(), v, 'contact list').id) },
  field: { say: (v: string) => { const f = field(v); return `the field "${f.name}" and what is in it everywhere${users(`${f.object}.${f.key}`)}` }, remove: (v: string) => { deleteField(field(v).id) } },
  custom_value: { say: (v: string) => { const x = pick(listValues(), v, 'custom value'); return `the custom value "${x.name}"${users(`custom_values.${x.key}`)}` }, remove: (v: string) => { deleteValue(pick(listValues(), v, 'custom value').id) } },
  pipeline: { say: (v: string) => { const p = pipe(v), n = listOpportunities({ pipelineId: p.id }).length; return `the pipeline "${p.name}"${n ? ` and the ${n} ${n === 1 ? 'opportunity' : 'opportunities'} in it` : ''}${users(p.id, ...p.stages.map(s => s.id))}` }, remove: (v: string) => deletePipeline(pipe(v).id) },
  calendar: { say: (v: string) => `the calendar "${pick(listCalendars(), v, 'calendar').name}" and its past appointments`, remove: (v: string) => deleteCalendar(pick(listCalendars(), v, 'calendar').id) },
  project: { say: (v: string) => { const p = projectFor(v); return `the project "${p.name}"${users(p.id)}. What is in it stays: ${held(p)}` }, remove: (v: string) => deleteProject(projectFor(v).id) },
  segment: { say: (v: string) => { const s = segmentFor(v); return `the segment "${s.name}"${users(s.id)}. What is in it stays: ${held(s)}` }, remove: (v: string) => deleteSegment(segmentFor(v).id) },
  dashboard: { say: (v: string) => `the dashboard "${pick(asSeen(listDashboards), v, 'dashboard').name}"`, remove: (v: string) => deleteDashboard(pick(asSeen(listDashboards), v, 'dashboard').id) },
  form: { say: (v: string) => { const f = pick(asSeen(listForms), v, 'form'); return `the form "${f.name}"${f.live ? ', which is online' : ''}${f.answers ? `, and its ${f.answers} answers` : ''}` }, remove: (v: string) => deleteForm(pick(asSeen(listForms), v, 'form').id) },
  website: { say: (v: string) => { const s = pick(asSeen(listSites), v, 'website'); return `the website "${s.name}"${s.url ? `, which is online at ${s.url}` : ''}` }, remove: (v: string) => dropSite(pick(asSeen(listSites), v, 'website').id) },
  knowledge: { say: (v: string) => `"${source(v).name}" from Company knowledge`, remove: (v: string) => removeKnowledge(source(v).id) },
  file: { say: (v: string) => `the file "${getFile(v).name}"`, remove: (v: string) => deleteFile(v) },
}
own({
  name: 'delete_setup', label: 'Delete part of the setup', group: 'Cannot be undone', risk: 'destructive', description: 'Deletes part of the setup, a website, a form, a file or something AI knows for good. The owner always confirms.', input: z.object({ type: z.enum(Object.keys(tables) as [keyof typeof tables]).describe('workflow is an automation'), id: ref('Its') }),
  title: a => `Delete ${tables[a.type].say(a.id)}`, run: async a => { const said = tables[a.type].say(a.id); await tables[a.type].remove(a.id); return `Deleted ${said}` },
})
