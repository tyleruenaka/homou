import { randomBytes } from 'node:crypto'
import { and, desc, eq, lte, or, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { decodeCsv } from '../../shared/csv.ts'
import * as input from '../../shared/inputs.ts'
import { FIRST_ID } from '../../shared/team.ts'
import type { ActivityView } from '../../shared/types.ts'
import { activities, contacts, db, notifications } from '../db/index.ts'
import { addSampleData, removeSampleData, sampleLoaded } from '../db/sample.ts'
import { backupNow, listBackups, putBack } from '../lib/backup.ts'
import { asSeen, changed, currentActor } from '../lib/bus.ts'
import { visitorOf } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { holdView, turnOn } from '../lib/hold.ts'
import { body, num } from '../lib/http.ts'
import { inParts } from '../lib/parts.ts'
import { DATA_DIR } from '../lib/paths.ts'
import { normalizeEmail, normalizePhone, tidyPhone } from '../lib/phone.ts'
import { allPrefs, FOLDER_PREFS, getAccount, getSetting, setAccount, setPref, setSetting } from '../lib/settings.ts'
import { connectionStatus } from '../providers/index.ts'
import { bringBack } from '../providers/google-sync.ts'
import { readNotices } from '../services/activity.ts'
import { assign, checkAssign, follow, followersOf, undoAssign, unfollow } from '../services/assign.ts'
import { note } from '../services/audit.ts'
import { calendarAccess, googleCalendarList, switchCalendar } from '../providers/google-calendar.ts'
import { bookingLink, bookingPreview, manageUrl, newsFor, newsInput, tellGuest } from '../services/booking.ts'
import { getReminders, setReminders } from '../workflows/booking-reminders.ts'
import * as cal from '../services/calendars.ts'
import * as companies from '../services/companies.ts'
import * as bulk from '../services/contact-bulk.ts'
import * as people from '../services/contacts.ts'
import * as csv from '../services/csv.ts'
import { editMany, wouldStart } from '../services/edit-many.ts'
import * as conv from '../services/conversations.ts'
import * as fields from '../services/fields.ts'
import * as shelf from '../host/shelf.ts'
import * as files from '../services/files.ts'
import * as lists from '../services/lists.ts'
import { assertNobodys, tellEmail } from '../services/logins.ts'
import { changeMany, listMany } from '../services/many.ts'
import * as msg from '../services/messages.ts'
import * as opps from '../services/opportunities.ts'
import { acting, alone, can, nameOf, noRight } from '../services/members.ts'
import { search } from '../services/search.ts'
import { speakerFor } from '../services/speaker.ts'
import * as strangers from '../services/strangers.ts'
import * as tags from '../services/tags.ts'
import * as tasks from '../services/tasks.ts'
import * as trash from '../services/trash.ts'

const ok = { ok: true }
/** A list or a template is for whoever makes it, unless it is shared. While you work alone everything is everybody's, so nothing is hidden from the first teammate. */
const forWhom = <T extends { shared?: boolean }>({ shared, ...rest }: T) => ({ ...rest, ...(shared !== undefined && { memberId: shared ? null : currentActor().by }) })
const ids = z.object({ ids: z.array(z.string()).min(1).max(100_000) })
/** Without the right to export, nobody gets a whole list in one go. That slows somebody down and does not stop them. */
const mayExport = () => { const me = acting(); return !me || can(me, 'export') }
const PAGE = 200
const paged = <T extends { limit?: number }>(q: T) => (mayExport() ? q : { ...q, limit: Math.min(q.limit ?? PAGE, PAGE) })
export const crm = new Hono()
const q = (c: { req: { query: (k: string) => string | undefined } }, ...keys: string[]) => Object.fromEntries(keys.map(k => [k, c.req.query(k)]).filter(([, v]) => v)) as Record<string, any>

/** An old link to something that was deleted offers to bring it back. */
function orDeleted<T>(id: string, get: (id: string) => T) {
  try { return get(id) } catch (err) { throw err instanceof AppError && err.code === 'not_found' && trash.isDeleted(id) ? new AppError(err.message, { status: 404, code: 'not_found', data: { deleted: true } }) : err }
}

// Deleted. For 30 days it can come back
crm.get('/trash', c => c.json(trash.listDeleted({ search: c.req.query('search'), limit: num(c, 'limit'), offset: num(c, 'offset') })))
crm.post('/trash/back', async c => c.json({ back: trash.bringBack((await body(c, ids)).ids) }))
crm.post('/trash/erase', async c => c.json({ erased: await trash.eraseDeleted((await body(c, ids)).ids) }))

// Whose things are, and who a message goes out from
crm.post('/assign/check', async c => c.json(checkAssign(await body(c, input.assignInput))))
crm.post('/assign', async c => c.json(assign(await body(c, input.assignInput))))
crm.post('/assign/:id/undo', c => c.json(undoAssign(c.req.param('id'))))
crm.get('/contacts/:id/followers', c => c.json(followersOf(people.getContact(c.req.param('id')).id)))
crm.post('/contacts/:id/followers', async c => { follow(c.req.param('id'), (await body(c, z.object({ ids: z.array(z.string()).min(1).max(20) }))).ids); return c.json(ok) })
crm.delete('/contacts/:id/followers/:memberId', c => { unfollow(c.req.param('id'), c.req.param('memberId')); return c.json(ok) })
crm.get('/speaker', c => { const { contactId = null, channel, picked, threadId } = q(c, 'contactId', 'channel', 'picked', 'threadId'); return c.json(speakerFor({ contactId, channel: z.enum(['sms', 'email', 'voice']).catch('sms').parse(channel), picked, threadId })) })

// Contacts
// Only the first page says who else is in the list. For tens of thousands of people that is most of the answer.
crm.post('/contacts/query', async c => { const q = paged(await body(c, input.contactQuery.extend({ cold: z.enum(['only', 'last']).optional() }))), { ids, ...rest } = people.listContacts(q); return c.json(q.offset ? rest : { ...rest, ids }) })
/** For picking someone. Cold leads only show up once a name is typed, after everyone else. */
crm.get('/contacts', c => { const s = q(c, 'search', 'companyId', 'projectId', 'segmentId'), { ids: _, ...rest } = people.listContacts({ ...s, ...(s.search?.trim() ? { cold: 'last' as const } : {}), limit: num(c, 'limit') ?? 50 }); return c.json(rest) })
crm.get('/contacts/cold', c => c.json({ count: people.countCold() }))
crm.post('/contacts/type', async c => { const b = await body(c, ids.extend({ from: input.contactInput.shape.type.unwrap(), to: input.contactInput.shape.type.unwrap() })); return c.json({ changed: (await inParts(b.ids, 500, part => bulk.changeType(part, b.from, b.to))).flat() }) })
crm.post('/contacts', async c => c.json(people.createContact(await body(c, input.contactInput))))
crm.get('/contacts/existing', c => c.json(people.findExisting(q(c, 'email', 'phone', 'name'))))
// The screen shows the first hundred. A messy list can have thousands.
crm.get('/contacts/duplicates', c => { const groups = bulk.findDuplicates(); return c.json({ total: groups.length, groups: groups.slice(0, 100) }) })
crm.post('/contacts/duplicates/dismiss', async c => { const b = await body(c, ids.extend({ back: z.boolean().optional() })); bulk.dismissDuplicates(b.ids, b.back); return c.json(ok) })
crm.post('/contacts/pick', async c => {
  const b = await body(c, ids.extend({ consent: z.boolean().optional() })), may = mayExport()
  // With what they agreed to it is for a file.
  if (b.consent && !may) throw noRight('export')
  const people = bulk.pickContacts(b.ids)
  if (b.consent && acting()) note('exported', { memberId: visitorOf(c).person.id, detail: { text: `${people.length.toLocaleString('en-US')} ${people.length === 1 ? 'contact' : 'contacts'}` } })
  return c.json(b.consent ? bulk.withConsent(people) : may ? people : people.map((p, i) => (i < PAGE ? p : { id: p.id })))
})
crm.post('/contacts/import', async c => c.json(await bulk.importMany(await body(c, z.object({ rows: z.array(input.importRow).min(1).max(50_000, 'That file has more than 50,000 people. Split it into smaller ones and import them one after the other.'), tags: z.array(z.string()), updateExisting: z.boolean(), source: z.string().max(100), to: input.giveInput }).partial({ tags: true, updateExisting: true, source: true, to: true })))))
crm.post('/contacts/import-csv', async c => {
  const isJsonBody = /^application\/json/i.test(c.req.header('content-type') ?? '')
  if (isJsonBody) {
    const b = await body(c, z.object({ csv: z.string().min(1), tags: z.array(z.string()).optional(), updateExisting: z.boolean().optional(), source: z.string().max(100).optional() }))
    return c.json(await csv.importContactsCsv(b.csv, { tags: b.tags, updateExisting: b.updateExisting, source: b.source }))
  }
  const tagsList = c.req.query('tags')?.split(',').map(t => t.trim()).filter(Boolean)
  return c.json(await csv.importContactsCsv(decodeCsv(await c.req.arrayBuffer()), { tags: tagsList, updateExisting: c.req.query('updateExisting') === 'true', source: c.req.query('source') }))
})
crm.get('/contacts/export.csv', async c => {
  c.header('Content-Type', 'text/csv; charset=utf-8')
  c.header('Content-Disposition', 'attachment; filename="contacts.csv"')
  return c.body(await csv.exportContactsCsv({ search: c.req.query('search'), companyId: c.req.query('companyId'), projectId: c.req.query('projectId'), segmentId: c.req.query('segmentId'), who: c.req.query('who') }))
})
const many = ids.extend({ channel: z.enum(['sms', 'email']), subject: z.string().max(500).optional(), body: z.string().max(20_000), html: z.string().max(500_000).optional(), fromNumbers: z.array(z.string().max(20)).max(100).optional(), offer: z.boolean().optional() })
crm.post('/contacts/message/check', async c => c.json(bulk.checkMany(await body(c, many))))
crm.post('/contacts/message', async c => c.json(await bulk.messageMany(await body(c, many.extend({ id: z.uuid().optional() })))))
crm.get('/contacts/message/going', c => c.json(listMany()))
crm.post('/contacts/message/going/:id', async c => c.json(await changeMany(c.req.param('id'), (await body(c, z.object({ do: z.enum(['pause', 'go', 'stop']) }))).do)))
crm.post('/contacts/message/stop', async c => c.json({ stopped: bulk.stopMany((await body(c, ids)).ids) }))
crm.get('/contacts/:id', c => c.json(orDeleted(c.req.param('id'), people.getContact)))
crm.patch('/contacts/:id', async c => c.json(people.updateContact(c.req.param('id'), await body(c, input.contactInput))))
crm.post('/contacts/delete', async c => c.json(trash.deleteContacts((await body(c, ids)).ids)))
crm.post('/contacts/tags', async c => {
  const b = await body(c, ids.extend({ add: z.array(z.string()).default([]), remove: z.array(z.string()).default([]) }))
  const touched = new Set<string>()
  for (const [names, on] of [[b.add, true], [b.remove, false]] as const) for (const name of names) for (const some of await inParts(b.ids, 500, part => tags.tagMany(part, name, on))) for (const id of some) touched.add(id)
  return c.json({ changed: [...touched] })
})
crm.post('/contacts/many', async c => c.json(await editMany('contacts', await body(c, input.manyContacts))))
crm.post('/contacts/many/check', async c => c.json(wouldStart('contacts', await body(c, input.manyContacts))))
crm.post('/contacts/:id/merge', async c => { const b = await body(c, z.object({ otherId: z.string(), take: z.array(z.string()).optional() })); return c.json(people.mergeContacts(c.req.param('id'), b.otherId, b.take)) })
crm.get('/contacts/:id/conversation', c => c.json(conv.getConversation(conv.ensureConversation(c.req.param('id')).id)))

// Companies
crm.post('/companies/query', async c => { const q = paged(await body(c, input.contactQuery.pick({ search: true, sort: true, dir: true, limit: true, offset: true, projectId: true, segmentId: true }).extend({ cold: z.boolean().optional(), who: input.whose.optional() }))), { ids, ...rest } = companies.queryCompanies(q); return c.json(q.offset ? rest : { ...rest, ids }) })
crm.post('/companies/import-csv', async c => {
  const isJsonBody = /^application\/json/i.test(c.req.header('content-type') ?? '')
  if (isJsonBody) {
    const b = await body(c, z.object({ csv: z.string().min(1), updateExisting: z.boolean().optional() }))
    return c.json(await csv.importCompaniesCsv(b.csv, { updateExisting: b.updateExisting }))
  }
  return c.json(await csv.importCompaniesCsv(decodeCsv(await c.req.arrayBuffer()), { updateExisting: c.req.query('updateExisting') === 'true' }))
})
crm.get('/companies/export.csv', async c => {
  c.header('Content-Type', 'text/csv; charset=utf-8')
  c.header('Content-Disposition', 'attachment; filename="companies.csv"')
  return c.body(await csv.exportCompaniesCsv({ search: c.req.query('search'), projectId: c.req.query('projectId'), segmentId: c.req.query('segmentId') }))
})
crm.get('/companies', c => c.json(companies.listCompanies({ ...q(c, 'search', 'projectId', 'segmentId'), limit: num(c, 'limit') })))
crm.get('/companies/existing', c => c.json(companies.findExistingCompanies(q(c, 'name', 'website', 'domain'))))
crm.post('/companies', async c => c.json(companies.createCompany(await body(c, input.companyInput))))
crm.post('/companies/many', async c => c.json(await editMany('companies', await body(c, input.manyCompanies))))
crm.post('/companies/many/check', async c => c.json(wouldStart('companies', await body(c, input.manyCompanies))))
crm.get('/companies/:id', c => c.json(orDeleted(c.req.param('id'), companies.getCompany)))
crm.patch('/companies/:id', async c => c.json(companies.updateCompany(c.req.param('id'), await body(c, input.companyInput))))
crm.delete('/companies/:id', c => { trash.deleteCompany(c.req.param('id')); return c.json(ok) })

// Tags, custom fields, custom values
crm.get('/tags', c => c.json(tags.listTags()))
crm.post('/tags', async c => { const b = await body(c, input.tagInput); const t = tags.resolveTag(b.name ?? ''); return c.json(b.color || b.description ? tags.updateTag(t.id, b) : t) })
crm.patch('/tags/:id', async c => c.json(tags.updateTag(c.req.param('id'), (await body(c, input.tagInput)) as object)))
crm.post('/tags/:id/merge', async c => { tags.mergeTag(c.req.param('id'), (await body(c, z.object({ intoId: z.string() }))).intoId); return c.json(ok) })
crm.delete('/tags/:id', c => { tags.deleteTag(c.req.param('id')); return c.json(ok) })
crm.get('/fields', c => c.json(fields.listFields()))
crm.post('/fields', async c => c.json(fields.createField(await body(c, input.fieldInput.partial({ type: true, options: true, position: true })))))
crm.post('/fields/order', async c => { const b = await body(c, ids.extend({ folders: z.record(z.string(), input.fieldInput.shape.folder).optional() })); fields.orderFields(b.ids, b.folders); return c.json(ok) })
crm.patch('/fields/:id', async c => c.json(fields.updateField(c.req.param('id'), await body(c, input.fieldInput.omit({ object: true, key: true }).partial().extend({ renames: z.record(z.string(), z.string()).optional() })))))
crm.delete('/fields/:id', c => c.json(fields.deleteField(c.req.param('id'))))
crm.get('/values', c => c.json(fields.listValues()))
crm.post('/values', async c => c.json(fields.createValue(await body(c, input.valueInput.partial({ value: true })))))
crm.patch('/values/:id', async c => c.json(fields.updateValue(c.req.param('id'), await body(c, input.valueInput.omit({ key: true }).partial()))))
crm.delete('/values/:id', c => c.json(fields.deleteValue(c.req.param('id'))))

// Pipelines and opportunities
crm.get('/pipelines', c => c.json(opps.listPipelines(q(c, 'projectId'))))
crm.post('/pipelines', async c => c.json(opps.createPipeline(await body(c, input.pipelineInput.required({ name: true })))))
crm.patch('/pipelines/:id', async c => c.json(opps.savePipeline(c.req.param('id'), await body(c, input.pipelineInput))))
crm.delete('/pipelines/:id', c => {
  const id = c.req.param('id'), ids = [id, ...opps.getPipeline(id).stages.map(s => s.id)]
  opps.deletePipeline(id, c.req.query('moveTo'))
  return c.json({ usedBy: asSeen(() => fields.usersOf(...ids)) })
})
crm.get('/stages/:id/uses', c => c.json({ usedBy: fields.usersOf(c.req.param('id')) }))
crm.post('/opportunities/query', async c => c.json(opps.listOpportunities(await body(c, input.opportunityQuery))))
crm.get('/opportunities', c => c.json(opps.listOpportunities({ ...q(c, 'pipelineId', 'contactId', 'companyId', 'projectId', 'segmentId', 'status', 'search', 'who'), limit: num(c, 'limit'), offset: num(c, 'offset') })))
crm.post('/opportunities/counts', async c => c.json(opps.countOpportunities(await body(c, z.object({ status: z.enum(['open', 'won', 'lost', 'abandoned']), filters: input.conditionGroup, who: input.whose, projectId: z.string().min(1).max(64), segmentId: z.string().min(1).max(64) }).partial()))))
crm.get('/opportunities/lost-reasons', c => c.json(opps.lostReasons()))
crm.post('/opportunities', async c => c.json(opps.createOpportunity(await body(c, input.opportunityInput.extend({ contactName: z.string().max(500).optional(), companyName: z.string().max(500).optional() })))))
crm.post('/opportunities/many', async c => c.json(await editMany('opportunities', await body(c, input.manyOpportunities))))
crm.post('/opportunities/many/check', async c => c.json(wouldStart('opportunities', await body(c, input.manyOpportunities))))
crm.get('/opportunities/:id', c => c.json(orDeleted(c.req.param('id'), opps.getOpportunity)))
crm.patch('/opportunities/:id', async c => c.json(opps.updateOpportunity(c.req.param('id'), await body(c, input.opportunityInput))))
crm.delete('/opportunities/:id', c => { trash.deleteOpportunity(c.req.param('id')); return c.json(ok) })

// Tasks and notes
crm.get('/tasks', c => { const done = c.req.query('done'); return c.json(tasks.listTasks({ ...q(c, 'contactId', 'companyId', 'opportunityId', 'who'), done: done === undefined ? undefined : done === 'true' })) })
crm.post('/tasks', async c => c.json(tasks.createTask(await body(c, input.taskInput))))
crm.post('/tasks/many', async c => c.json(tasks.updateTasks((await body(c, input.taskChanges)).changes)))
crm.post('/tasks/delete', async c => { tasks.deleteTasks((await body(c, ids)).ids); return c.json(ok) })
crm.patch('/tasks/:id', async c => c.json(tasks.updateTask(c.req.param('id'), await body(c, input.taskInput))))
crm.delete('/tasks/:id', c => { tasks.deleteTask(c.req.param('id')); return c.json(ok) })
crm.get('/notes', c => c.json(tasks.listNotes(q(c, 'contactId', 'companyId', 'opportunityId'))))
crm.post('/notes', async c => c.json(tasks.createNote(await body(c, input.noteInput))))
crm.patch('/notes/:id', async c => c.json(tasks.updateNote(c.req.param('id'), await body(c, input.noteInput))))
crm.delete('/notes/:id', c => { tasks.deleteNote(c.req.param('id')); return c.json(ok) })

// Files. Sent as a raw body with the name in the query, so large files do not need multipart parsing.
crm.get('/files', c => c.json(files.listFiles(q(c, 'contactId', 'companyId', 'opportunityId'))))
crm.post('/files', async c => {
  if (Number(c.req.header('content-length') ?? 0) > files.MAX_FILE_BYTES) throw files.tooLarge()
  const data = Buffer.from(await c.req.arrayBuffer())
  return c.json(files.saveFile({ name: c.req.query('name') || 'file', mime: c.req.header('content-type'), data, ...q(c, 'contactId', 'companyId', 'opportunityId', 'folder') }))
})
crm.patch('/files/:id', async c => c.json(files.updateFile(c.req.param('id'), await body(c, input.fileInput))))
crm.delete('/files/:id', c => { files.deleteFile(c.req.param('id')); return c.json(ok) })
const INLINE = /^(image\/(png|jpe?g|gif|webp|avif)|application\/pdf|audio\/[\w.+-]+|video\/(mp4|webm|quicktime))$/
crm.get('/files/:id/content', c => {
  const row = files.getFile(c.req.param('id'))
  const inline = INLINE.test(row.mime) && !c.req.query('download')
  c.header('Content-Type', inline ? row.mime : 'application/octet-stream')
  c.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`)
  c.header('Content-Security-Policy', row.mime === 'application/pdf' ? "frame-ancestors 'self'" : "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
  // The browser asks each time, so nobody opens it from there after signing out. A file never changes, so the answer is mostly that it has the right one.
  c.header('Cache-Control', 'private, no-cache')
  c.header('ETag', `"${row.id}"`)
  if (c.req.header('if-none-match')?.includes(row.id)) return c.body(null, 304)
  // A file that is not here says why.
  const size = shelf.size(row.path) ?? files.readFile(row).length
  // Audio players need byte ranges to be able to skip around.
  const range = /^bytes=(\d+)-(\d*)$/.exec(c.req.header('range') ?? '')
  c.header('Accept-Ranges', 'bytes')
  if (!range) { c.header('Content-Length', String(size)); return c.body(files.pieces(row, 0, size)) }
  const start = Number(range[1]), end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1)
  if (start > end) return c.body(null, 416)
  c.header('Content-Range', `bytes ${start}-${end}/${size}`)
  c.header('Content-Length', String(end + 1 - start))
  return c.body(files.pieces(row, start, end + 1), 206)
})

// Conversations and messages
crm.get('/conversations', c => c.json(conv.listConversations({ ...q(c, 'view', 'channel', 'number', 'mailbox', 'search', 'who', 'tag', 'follower', 'mention', 'direction', 'outbound', 'call'), limit: num(c, 'limit') })))
crm.get('/conversations/left-out', c => c.json(strangers.leftOut()))
crm.post('/conversations/left-out/person', async c => c.json(await bringBack((await body(c, z.object({ id: z.string() }))).id)))
crm.get('/conversations/counts', c => c.json(conv.countConversations(c.req.query('who'))))
crm.get('/conversations/unread', c => c.json({ count: conv.unreadCount(c.req.query('who')) }))
crm.get('/conversations/:id', c => c.json(conv.getConversation(c.req.param('id'))))
crm.post('/conversations/:id/keep', async c => { strangers.keepStranger(conv.getConversation(c.req.param('id')).contactId, (await body(c, z.object({ as: z.enum(['lead', 'other']) }))).as); return c.json(ok) })
crm.post('/conversations/:id/not-a-contact', c => { strangers.notAContact(conv.getConversation(c.req.param('id')).contactId); return c.json(ok) })
crm.delete('/conversations/:id/not-a-contact', c => { strangers.keepAfterAll(conv.getConversation(c.req.param('id')).contactId); return c.json(ok) })
crm.patch('/conversations/:id', async c => c.json(conv.updateConversation(c.req.param('id'), await body(c, input.conversationPatch))))
crm.get('/messages', c => c.json(conv.listMessages({ ...q(c, 'conversationId', 'contactId'), before: num(c, 'before'), limit: num(c, 'limit'), threads: true })))
crm.post('/messages', async c => c.json(await msg.sendMessage(await body(c, input.sendInput))))
crm.post('/messages/practice-reply', async c => c.json(await msg.practiceReply(await body(c, z.object({ contactId: z.string(), channel: z.enum(['sms', 'email']), body: z.string().trim().min(1, 'Write something first').max(20_000) })))))
crm.post('/messages/:id/retry', async c => c.json(await msg.retryMessage(c.req.param('id'))))
crm.get('/messages/scheduled', c => c.json(conv.listScheduled(c.req.query('contactId'))))
crm.patch('/messages/:id', async c => c.json(msg.updateComment(c.req.param('id'), await body(c, input.sendInput.pick({ body: true, mentionIds: true, again: true })))))
crm.delete('/messages/:id', c => { msg.deleteComment(c.req.param('id')); return c.json(ok) })
crm.get('/messages/:id', c => c.json(conv.getMessage(c.req.param('id'))))
crm.post('/messages/fill', async c => { const b = await body(c, z.object({ contactId: z.string().optional(), texts: z.array(z.string().max(500_000)).max(5), html: z.boolean().optional() })); return c.json(msg.fillTags(b.contactId, b.texts, b.html)) })
crm.patch('/messages/:id/scheduled', async c => c.json(await msg.updateScheduled(c.req.param('id'), await body(c, input.sendInput.pick({ body: true, subject: true, html: true, cc: true, bcc: true, fileIds: true, scheduledAt: true }).partial()))))
crm.delete('/messages/:id/scheduled', c => { msg.cancelScheduled(c.req.param('id')); return c.json(ok) })
crm.get('/templates', c => c.json(lists.listTemplates(q(c, 'channel').channel)))
crm.post('/templates', async c => c.json(lists.saveTemplate(forWhom(await body(c, input.templateInput)))))
crm.patch('/templates/:id', async c => c.json(lists.saveTemplate({ ...forWhom(await body(c, input.templateInput)), id: c.req.param('id') })))
crm.delete('/templates/:id', c => { lists.deleteTemplate(c.req.param('id')); return c.json(ok) })

// Calendars and appointments
crm.get('/calendars', c => c.json(cal.listCalendars()))
crm.post('/calendars', async c => c.json(cal.createCalendar(await body(c, input.calendarInput.required({ name: true })))))
crm.patch('/calendars/rules', async c => { cal.saveBookingRules(await body(c, input.bookingRulesInput)); return c.json(ok) })
crm.get('/calendars/google', c => c.json(googleCalendarList()))
/** `all`: Google may tell us about every calendar. Otherwise signing in again adds that permission. */
crm.get('/calendars/google/access', c => c.json(calendarAccess()))
crm.patch('/calendars/google/:id', async c => c.json(switchCalendar(c.req.param('id'), (await body(c, z.object({ on: z.boolean() }))).on)))
crm.patch('/calendars/:id', async c => c.json(cal.updateCalendar(c.req.param('id'), await body(c, input.calendarInput))))
crm.delete('/calendars/:id', c => { cal.deleteCalendar(c.req.param('id')); return c.json(ok) })
crm.get('/calendars/rules', c => c.json(cal.getBookingRules()))
crm.get('/calendars/:id/reminders', c => c.json(getReminders(c.req.param('id'))))
crm.patch('/calendars/:id/reminders', async c => c.json(setReminders(c.req.param('id'), await body(c, input.remindersInput))))
crm.get('/calendars/:id/link', c => { const contactId = c.req.query('contactId'); return c.json(bookingLink(cal.getCalendar(c.req.param('id')), contactId ? people.getContact(contactId) : null)) })
/** The public page as it looks right now. It works without any connection, and nothing in it is sent. */
crm.get('/calendars/:id/preview', c => {
  const nonce = randomBytes(16).toString('base64url')
  c.header('Content-Security-Policy', `sandbox allow-scripts allow-popups allow-forms; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`)
  return c.html(bookingPreview(cal.getCalendar(c.req.param('id')), c.req.query('show'), nonce))
})
crm.get('/calendars/:id/slots', c => c.json(cal.freeSlots(c.req.param('id'), num(c, 'from') ?? Date.now(), num(c, 'to') ?? Date.now() + 14 * 86_400_000, c.req.query('ignore'), c.req.query('who'))))
/** Why a time is not offered, person by person. */
crm.get('/calendars/:id/why', c => c.json(cal.whyTaken(c.req.param('id'), num(c, 'at') ?? Date.now())))
crm.get('/appointments', c => c.json(cal.listAppointments({ ...q(c, 'contactId', 'calendarId', 'who'), from: num(c, 'from'), to: num(c, 'to'), upcoming: c.req.query('upcoming') === 'true' })))
crm.get('/appointments/google', c => c.json(cal.listGoogleEvents(num(c, 'from') ?? 0, num(c, 'to') ?? 0)))
/** Where the person moves or cancels it themselves. */
/** What to tell them when the owner moves or cancels it. Null when somebody else does, or nobody can. */
crm.get('/appointments/:id/news', c => c.json(newsFor(c.req.param('id'), { startAt: num(c, 'startAt'), cancelled: c.req.query('cancelled') === 'true' })))
crm.post('/appointments/:id/tell', async c => { const { simulated } = await tellGuest(c.req.param('id'), await body(c, newsInput)); return c.json({ ok: true, simulated }) })
crm.get('/appointments/:id/link', c => c.json({ url: manageUrl(cal.getAppointment(c.req.param('id'))) }))
crm.get('/appointments/:id', c => c.json(cal.getAppointment(c.req.param('id'))))
crm.post('/appointments', async c => c.json(cal.bookAppointment(await body(c, input.appointmentInput.required({ calendarId: true, startAt: true }).extend({ onlyIfFree: z.boolean().optional() })))))
crm.patch('/appointments/:id', async c => c.json(cal.updateAppointment(c.req.param('id'), await body(c, input.appointmentInput))))
crm.delete('/appointments/:id', c => { cal.deleteAppointment(c.req.param('id')); return c.json(ok) })

// Lists, timeline, search, notifications
crm.get('/lists', c => c.json(lists.listSmartLists(q(c, 'object').object)))
/** With `id` it is one that was just deleted, coming back through Undo. */
crm.post('/lists', async c => c.json(lists.saveSmartList(forWhom(await body(c, input.smartListInput.extend({ id: z.uuid().optional() }))))))
crm.post('/lists/order', async c => { lists.orderSmartLists((await body(c, ids)).ids); return c.json(ok) })
crm.patch('/lists/:id', async c => c.json(lists.saveSmartList({ ...forWhom(await body(c, input.smartListInput)), id: c.req.param('id') })))
crm.delete('/lists/:id', c => { lists.deleteSmartList(c.req.param('id')); return c.json(ok) })
crm.get('/activities', c => {
  const f = q(c, 'contactId', 'companyId', 'opportunityId', 'by', 'hand'), before = num(c, 'before')
  const rows = db.select({ a: activities, first: contacts.firstName, last: contacts.lastName, email: contacts.email }).from(activities).leftJoin(contacts, eq(contacts.id, activities.contactId))
    .where(and(f.hand ? eq(activities.actor, 'me') : undefined, before ? lte(activities.createdAt, before) : undefined, f.by ? sql`coalesce(${activities.memberId}, iif(${activities.actor} = 'me', ${FIRST_ID}, '')) = ${f.by}` : undefined, f.contactId ? eq(activities.contactId, f.contactId) : undefined, f.companyId ? or(eq(activities.companyId, f.companyId), eq(contacts.companyId, f.companyId)) : undefined, f.opportunityId ? eq(activities.opportunityId, f.opportunityId) : undefined))
    .orderBy(desc(activities.createdAt), desc(sql`${activities}.rowid`)).limit(Math.min(num(c, 'limit') ?? 100, 10_000)).offset(num(c, 'skip') ?? 0).all()
  return c.json(rows.map((r): ActivityView => ({ ...r.a, contactName: `${r.first ?? ''} ${r.last ?? ''}`.trim() || r.email })))
})
crm.get('/search', c => c.json(search(c.req.query('q') ?? '')))
crm.get('/notifications', c => c.json(db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(50).all()))
crm.post('/notifications/read', async c => { readNotices((await body(c, z.object({ id: z.string().optional() }))).id); return c.json(ok) })

// Account
crm.get('/connections', c => c.json(connectionStatus()))
crm.get('/account', c => {
  // Where the data lies on that computer, and the first person's own address and phone, are nobody else's business.
  const { role } = visitorOf(c).person, account = getAccount(), theirs = { ownerEmail: '', ownerPhone: '', emailSignature: '' }
  return c.json({ ...account, ...(role === 'member' && theirs), logo: getSetting<string>('logo') ?? '', practiceMode: getSetting('practice_mode') === true, sampleLoaded: sampleLoaded(), primaryCalendarId: getSetting<string>('primary_calendar'), dataDir: role === 'owner' ? DATA_DIR : '' })
})
crm.patch('/account', async c => {
  const { logo, ...patch } = await body(c, input.accountInput), was = getAccount(), owner = visitorOf(c).person.role === 'owner'
  if (visitorOf(c).apiToken && patch.ownerEmail !== undefined && patch.ownerEmail !== was.ownerEmail) throw new AppError('No API token can do this. Do it yourself in Homou.', { status: 403, code: 'no_right' })
  // With a team these are the first person's own, who signs in with that email. Registering for texts fills them in when they are empty.
  if (!alone() && (['ownerName', 'ownerEmail', 'ownerPhone', 'emailSignature'] as const).some(k => patch[k] !== undefined && patch[k] !== was[k] && (was[k] || !owner))) throw new AppError(`${nameOf(null) || 'The first person'} changes this under My profile`, { status: 403, code: 'no_right' })
  // Both can be put into messages to customers.
  if (patch.ownerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.ownerEmail.trim())) throw new AppError(`"${patch.ownerEmail}" is not an email address`)
  if (patch.ownerPhone && !normalizePhone(patch.ownerPhone)) throw new AppError(`"${patch.ownerPhone}" is not a valid phone number`)
  if (patch.ownerPhone) patch.ownerPhone = tidyPhone(patch.ownerPhone)
  const mine = visitorOf(c).person.id === FIRST_ID && patch.ownerEmail !== undefined && patch.ownerEmail !== was.ownerEmail
  if (mine) await assertNobodys(FIRST_ID, normalizeEmail(patch.ownerEmail))
  if (logo !== undefined) setSetting('logo', logo)
  setAccount(patch)
  if (mine) await tellEmail(FIRST_ID)
  return c.json(ok)
})
crm.post('/account/practice', async c => { setSetting('practice_mode', (await body(c, z.object({ on: z.boolean() }))).on); return c.json(ok) })
// All or nothing: a half-loaded set could not be removed again.
crm.post('/account/sample', c => { db.transaction(() => addSampleData()); changed('settings'); return c.json(ok) })
crm.delete('/account/sample', c => { removeSampleData(); changed('settings'); return c.json(ok) })
crm.get('/backups', c => c.json(listBackups()))
crm.post('/backups', async c => c.json({ name: await backupNow() }))
crm.post('/backups/:name/restore', async c => {
  const done = await putBack(c.req.param('name'))
  // Ends the way it does when you close it, once the answer has left.
  setTimeout(() => process.emit('SIGTERM'), 100)
  return c.json(done)
})
/** Automations wait after going back to a backup, until the owner turns them on again. */
crm.get('/hold', c => c.json(holdView()))
crm.delete('/hold', c => { turnOn(); return c.json(ok) })
/** Per-screen choices such as columns and board settings, kept with the data so they never reset. */
crm.get('/prefs', c => c.json(allPrefs()))
crm.put('/prefs/:key', async c => { const key = c.req.param('key'); setPref(key, (await body(c, z.object({ value: FOLDER_PREFS.includes(key) ? input.folderNames : z.unknown() }))).value); return c.json(ok) })
