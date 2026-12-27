import fs from 'node:fs'
import path from 'node:path'
import { eq, getTableName, is, sql } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOOLS } from '../server/ai/all-tools.ts'
import { expireApprovals, listApprovals, requestApproval } from '../server/ai/approvals.ts'
import { addUsage } from '../server/ai/client.ts'
import { useTool, type Session } from '../server/ai/loop.ts'
import { app } from '../server/app.ts'
import * as tables from '../server/db/index.ts'
import { addSampleData, removeSampleData } from '../server/db/sample.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { FILES_DIR } from '../server/lib/paths.ts'
import { getSetting, removeSetting, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { prepareCall, logCall, recentCalls, updateCall } from '../server/providers/twilio-calls.ts'
import { testProvider } from '../server/providers/test.ts'
import { notify } from '../server/services/activity.ts'
import { takeBooking } from '../server/services/booking.ts'
import { checkCalls } from '../server/services/call-list.ts'
import { dayEnd, listResults, releaseResults, setResult } from '../server/services/call-results.ts'
import { bookAppointment, createCalendar, deleteCalendar, freeSlots, listAppointments, listCalendars } from '../server/services/calendars.ts'
import { createCompany, getCompany, listCompanies } from '../server/services/companies.ts'
import { consentFor, noteConsent } from '../server/services/consent.ts'
import { checkMany, findDuplicates, importContacts, importMany, messageMany, stopMany } from '../server/services/contact-bulk.ts'
import { allContacts, createContact, eraseContacts, findByAddress, findContact, findExisting, getContact, listContacts, mergeContacts, setDnd, updateContact } from '../server/services/contacts.ts'
import { ensureConversation, listMessages, updateConversation } from '../server/services/conversations.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { reportOne } from '../server/services/email-report.ts'
import { listFiles, saveFile, sweepFiles } from '../server/services/files.ts'
import { changeMany, deliverMany, listMany, startMany } from '../server/services/many.ts'
import { deliverDue, receiveMessage, saveCall, sendMessage } from '../server/services/messages.ts'
import { blockedAs } from '../server/services/never-email.ts'
import { createOpportunity, createPipeline, deletePipeline, getOpportunity, listOpportunities, listPipelines, savePipeline, updateOpportunity } from '../server/services/opportunities.ts'
import { remind } from '../server/services/reminders.ts'
import { overview } from '../server/services/reports.ts'
import { search } from '../server/services/search.ts'
import { notAContact } from '../server/services/strangers.ts'
import { addTag } from '../server/services/tags.ts'
import { createNote, createTask, listNotes, listTasks } from '../server/services/tasks.ts'
import { anybody, bringBack, deleteCompany, deleteContacts, deletedElsewhere, deleteOpportunity, emptyTrash, emptyWhenDue, eraseDeleted, goesWithDeleted, isDeleted, listDeleted } from '../server/services/trash.ts'
import { takeWidget } from '../server/services/widget.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkClock } from '../server/workflows/clock.ts'
import { tick, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople, startPeople } from '../server/workflows/people.ts'
import { createWorkflow, publish, unpublish } from '../server/workflows/store.ts'
import { DELETED_DAYS } from '../shared/views.ts'
import { byResult } from '../shared/workflows.ts'
import { enroll } from './enroll.ts'

const { activities, aiRuns, appointments, contacts, conversations, db, emailSends, messages, notifications, silenced, trash, withDeleted, workflowPeople, workflowRuns } = tables
const DAY = 86_400_000, HOUR = 3_600_000, MINUTE = 60_000
const events: CrmEvent[] = []
const TABLES = Object.values(tables).filter(t => is(t, SQLiteTable)).map(t => getTableName(t as SQLiteTable)).filter(t => !t.startsWith('sync_'))
/** Everything there is in the database, deleted or not. */
const everything = (without: string[] = []) => withDeleted(() => Object.fromEntries(TABLES.filter(t => !without.includes(t)).map(t => [t, db.all(sql.raw(`select * from "${t}" order by rowid`))])))
const req = async (method: string, at: string, body?: unknown) => {
  const res = await app.request(`http://localhost:4747/api${at}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' })
  const text = await res.text()
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
let n = 0
const person = (more: object = {}) => { n++; return createContact({ firstName: `Pat${n}`, lastName: 'Moss', email: `pat${n}@example.com`, phone: `+1415555${String(1000 + n)}`, ...more }) }
const news = () => db.select().from(notifications).all().map(x => x.title)
const text = (from: string, body: string, more: object = {}) => receiveMessage({ channel: 'sms', from, to: '+14155550100', body, provider: 'twilio', providerId: crypto.randomUUID(), ...more })
const email = (from: string, body: string, more: object = {}) => receiveMessage({ channel: 'email', from, to: 'you@example.com', body, subject: 'Hello', provider: 'gmail', providerId: crypto.randomUUID(), ...more })
const flow = (steps: any[], more: object = {}) => publish(createWorkflow({ name: `Flow ${++n}`, graph: { triggers: [{ id: 't1', type: 'manual', config: {} }], steps }, settings: { allowReentry: false, stopOnResponse: false, window: null, ...more } }).id)
const sms = (body: string) => ({ id: `send_sms_${++n}`, type: 'send_sms', config: { body } }), wait = (days: number) => ({ id: `wait_${++n}`, type: 'wait', config: { mode: 'duration', duration: { amount: days, unit: 'days' } } })

beforeAll(() => { seed(); setSetting('practice_mode', true); onEvent(e => { events.push(e) }); onEvent(onCrmEvent); onEvent(onAnswer); vi.stubGlobal('fetch', () => { throw new Error('No test may reach the internet') }) })
beforeEach(async () => {
  await workflowsSettled()
  eraseContacts(withDeleted(allContacts).map(c => c.id)); await eraseDeleted(listDeleted({ limit: 999 }).ids!)
  for (const t of [tables.companies, tables.opportunities, notifications, silenced, tables.blocklist, tables.workflows, tables.forgotten]) db.delete(t).run()
  setSetting('stays_out', []); events.length = 0
})
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await workflowsSettled() })

/** Another contact with the same address. The CRM does not let you add one, but two computers can, and so could older versions. */
const twin = (c: { phone?: string | null; email?: string | null }, more: object = {}) => getContact(db.insert(contacts).values({ firstName: `Twin${++n}`, phone: c.phone, email: c.email, ...more }).returning().get().id)
/** Words nothing else in here has. */
const MARK = /zyxel|quorra|quibble/i
/** Somebody with something in every corner of the CRM. */
async function known() {
  const company = createCompany({ name: 'Quibbleworks', website: 'https://quibble.example.com' })
  const c = createContact({ firstName: 'Zyxel', lastName: 'Quorra', email: 'zyxel@example.com', phone: '+14155550177', additionalEmails: ['quorra@example.com'], companyId: company.id, custom: { note_to_self: 'Zyxel likes tea' }, tags: ['Fans'] })
  const p = listPipelines()[0], deal = createOpportunity({ name: 'Quorra kitchen', contactId: c.id, companyId: company.id, pipelineId: p.id, stageId: p.stages[0].id, valueCents: 500_00 })
  updateOpportunity(deal.id, { stageId: p.stages[1].id })
  const note = createNote({ contactId: c.id, body: 'Zyxel has a dog' }), task = createTask({ title: 'Call Zyxel', contactId: c.id, dueAt: dayEnd(Date.now()), repeat: { every: 'week', n: 1 } })
  const file = saveFile({ name: 'quorra-plan.txt', data: Buffer.from('Zyxel'), contactId: c.id })
  const cal = listCalendars()[0], meeting = bookAppointment({ calendarId: cal.id, contactId: c.id, startAt: Math.ceil(Date.now() / HOUR) * HOUR + 30 * HOUR, title: 'Zyxel visit' })
  const [out, mail] = [await sendMessage({ contactId: c.id, channel: 'sms', body: 'Hi Zyxel' }), await sendMessage({ contactId: c.id, channel: 'email', subject: 'For Quorra', body: 'Hello Zyxel' })]
  text(c.phone!, 'This is Zyxel'); email('zyxel@example.com', 'Zyxel here again')
  const planned = await sendMessage({ contactId: c.id, channel: 'sms', body: 'Later, Zyxel', scheduledAt: Date.now() + 24 * HOUR })
  const call = saveCall({ contactId: c.id, direction: 'in', status: 'completed', durationSec: 60, transcript: 'Quorra speaking' })
  const ring = createTask({ title: 'Ring Zyxel', type: 'call', contactId: c.id, dueAt: dayEnd(Date.now()) }), many = await messageMany({ ids: [c.id], channel: 'sms', body: 'News for {{contact.first_name}}' })
  setResult(logCall({ phone: c.phone!, contactId: c.id, direction: 'out', outcome: 'answered', notes: 'Quorra likes it', taskId: 'none' }).id, 'no_answer')
  const w = flow([sms('First'), wait(1), sms('Second')]), run = enroll(w.id, { contactId: c.id })!, list = flow([wait(1)]); await addPeople(list.id, { contactIds: [c.id], start: { at: Date.now() + 24 * HOUR } })
  await workflowsSettled()
  const ai = db.insert(aiRuns).values({ kind: 'agent', contactId: c.id, title: 'About Zyxel', prompt: 'Zyxel', output: 'Quorra is nice', status: 'needs_approval', costUsd: 0.5 }).returning().get()
  const asked = requestApproval({ tool: 'send_sms', args: { contactId: c.id, body: 'Zyxel?' }, title: 'Text Zyxel', contactId: c.id, runId: ai.id })
  const conv = ensureConversation(c.id); updateConversation(conv.id, { snoozedUntil: Date.now() + 24 * HOUR })
  await eventsSettled()
  return { c, company, deal, note, task, file, meeting, out, mail, planned, call, ring, many, run, w, list, ai, asked, conv }
}
/** Everything the CRM does by itself, two days later. */
async function twoDaysLater() {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY })
  await deliverDue(); await deliverMany(); remind(); tick(); tick(Date.now() + 1); startPeople(); checkClock(); expireApprovals(); sweepFiles()
  await workflowsSettled()
}

describe('deleted and brought back', () => {
  it('changes nothing about them, and everything is there again exactly as it was', async () => {
    const { c, company, deal } = await known(), before = everything()
    expect(await req('POST', '/contacts/delete', { ids: [c.id] })).toMatchObject({ status: 200, json: { appointments: 1 } })
    await req('DELETE', `/companies/${company.id}`)
    const { trash: _, ...rest } = before
    expect(everything(['trash'])).toEqual(rest)
    expect(listDeleted().rows.map(r => [r.kind, r.name, r.detail, r.actor]).sort()).toEqual([['company', 'Quibbleworks', 'https://quibble.example.com', 'me'], ['contact', 'Zyxel Quorra', 'zyxel@example.com', 'me']])
    expect((await req('POST', '/trash/back', { ids: [c.id, company.id] })).json).toEqual({ back: 2 })
    await workflowsSettled()
    expect(everything()).toEqual(before)
    // One by itself as well, with its own line in the history taken back.
    await req('DELETE', `/opportunities/${deal.id}`)
    expect(listDeleted().rows).toMatchObject([{ kind: 'opportunity', name: 'Quorra kitchen', detail: 'Zyxel Quorra' }])
    bringBack([deal.id])
    expect(everything()).toEqual(before)
  })
  it('is nowhere to be seen meanwhile: no page, no list, no search, no report, no tool of AI', async () => {
    const k = await known(), live = person({ companyId: k.company.id }), ids = [k.c, k.company, k.deal, k.note, k.task, k.file, k.meeting, k.out, k.mail, k.planned, k.call, k.run, k.w, k.list, k.ai, k.asked, k.conv, live, { id: 'main' }].map(x => x.id)
    const gets = [...new Set(app.routes.filter(r => r.method === 'GET' && r.path.startsWith('/api/')).map(r => r.path.slice(4)))].filter(p => !/^\/(events|trash|backups|google\/(callback|open)|host\/copy|knowledge\/github|leads\/(app|downloads)|phone\/token)|\*/.test(p))
    const all = `?${new URLSearchParams({ search: 'zyxel', q: 'zyxel', name: 'Quibbleworks', email: 'zyxel@example.com', phone: '+14155550177', limit: '500', view: 'all', from: new Date(Date.now() - 9 * DAY).toISOString().slice(0, 10), to: new Date(Date.now() + 9 * DAY).toISOString().slice(0, 10) })}`
    const times = `?${new URLSearchParams({ from: String(Date.now() - 9 * DAY), to: String(Date.now() + 9 * DAY) })}`
    const looks: [string, object][] = [
      ['/contacts/query', {}], ['/contacts/query', { search: 'zyxel' }], ['/contacts/pick', { ids: [k.c.id, live.id] }], ['/companies/query', {}], ['/opportunities/query', {}], ['/opportunities/counts', {}], ['/messages/fill', { contactId: k.c.id, texts: ['{{contact.name}}'] }],
      ['/contacts/message/check', { ids: [k.c.id, live.id], channel: 'sms', body: 'Hi {{contact.first_name}}' }], [`/workflows/${k.w.id}/preview`, { contactId: k.c.id }],
      ...['contacts', 'companies', 'opportunities', 'messages', 'calls', 'appointments', 'tasks', 'notes', 'files', 'activity', 'conversations'].map((source): [string, object] => ['/dashboards/run', { type: 'table', range: 'all', query: { source, measures: [{ op: 'count' }], groupBy: { field: source === 'companies' ? 'company.name' : 'contact.name' }, limit: 100 } }]),
    ]
    async function shown() {
      const out = new Set<string>()
      const ask = async (method: string, at: string, body?: object) => { const r = await req(method, at, body); if (MARK.test(r.text)) out.add(`${method} ${at.replace(/[\da-f-]{36}/g, ':id').split('?')[0]}`); return r }
      for (const p of gets) for (const id of p.includes(':') ? ids : ['']) for (const q of ['', all, times]) if (!q || !p.includes(':')) await ask('GET', p.replace(/:\w+/g, id) + q)
      for (const [at, body] of looks) await ask('POST', at, body)
      const args = { search: 'Zyxel', query: 'Zyxel', text: 'Zyxel', name: 'Quibbleworks', contactId: k.c.id, contactIds: [k.c.id], companyId: k.company.id, opportunityId: k.deal.id, id: k.c.id, fileId: k.file.id, workflow: k.w.id, workflowId: k.w.id, runId: k.run.id, limit: 50 }
      for (const t of TOOLS.filter(t => t.risk === 'read' && !/web|page|code|site/.test(t.name))) { const said = await Promise.resolve().then(() => t.run(args)).catch(() => ''); if (MARK.test(String(said))) out.add(`tool ${t.name}`) }
      for (const h of ['zyxel', 'quorra', 'quibble'].flatMap(x => search(x, 20))) out.add(`search ${h.type}`)
      return out
    }
    const before = await shown()
    // Otherwise this would prove nothing.
    expect(before.size).toBeGreaterThan(40)
    for (const what of ['GET /contacts', 'GET /contacts/message/going', 'GET /phone/list', 'GET /phone/calls', 'tool find_scheduled', 'GET /search', 'GET /notifications', 'GET /reports/today', 'GET /workflows/:id/people', 'GET /conversations', 'GET /ai/approvals', 'POST /dashboards/run', 'tool find_contacts', 'search message', 'search file']) expect([...before], what).toContain(what)
    deleteContacts([k.c.id]); deleteCompany(k.company.id)
    // Only whoever types their address into the form for new ones hears that they can come back. That tool repeats what it was asked.
    expect([...await shown()].filter(x => x !== 'tool search_knowledge').sort()).toEqual(['GET /companies/existing', 'GET /contacts/existing'])
    expect(findDuplicates()).toEqual([])
    expect([await req('GET', `/contacts/${k.c.id}`), await req('GET', `/companies/${k.company.id}`)].map(r => [r.status, r.json])).toEqual([[404, { error: 'Contact not found', code: 'not_found', data: { deleted: true } }], [404, { error: 'Company not found', code: 'not_found', data: { deleted: true } }]])
    // Their colleague is still here, only without the company.
    expect(getContact(live.id)).toMatchObject({ companyId: null, companyName: null })
    bringBack([k.company.id])
    expect(getContact(live.id)).toMatchObject({ companyId: k.company.id, companyName: 'Quibbleworks' })
    expect(freeSlots(k.meeting.calendarId, k.meeting.startAt - 9 * DAY, k.meeting.startAt + 9 * DAY).length).toBeGreaterThan(0)
  })
  it('hears nothing and does nothing meanwhile, and goes on afterwards', async () => {
    const send = vi.spyOn(testProvider, 'send'), { c, planned, many, w, run, task, conv } = await known(), theirs = { contactId: c.id }
    deleteContacts([c.id]); send.mockClear(); events.length = 0; db.delete(notifications).run()
    const before = everything(['settings'])
    await twoDaysLater()
    expect([send.mock.calls.length, news()]).toEqual([0, []])
    expect(everything(['settings'])).toEqual(before)
    // Nobody can do anything to them by an old link either.
    for (const act of [() => sendMessage({ ...theirs, channel: 'sms', body: 'x' }), () => updateContact(c.id, { firstName: 'x' }), () => createOpportunity(theirs), () => mergeContacts(person().id, c.id)]) await expect((async () => act())()).rejects.toThrow('Contact not found')
    expect(enroll(w.id, theirs)).toBeNull()

    bringBack([c.id]); await workflowsSettled()
    // What was planned for a time that has passed is not sent late. The automation goes on where it stood.
    for (const id of [planned.id, many.messageIds[0]]) expect(listMessages({ ...theirs, limit: 99 }).find(m => m.id === id)).toMatchObject({ status: 'failed', error: expect.stringContaining('while they were deleted') })
    expect(send).not.toHaveBeenCalled()
    tick(Date.now() + 5); await workflowsSettled()
    expect(send.mock.calls.map(([m]) => m.body)).toEqual(['Second'])
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)).get()!.status).toBe('completed')
    // A task of theirs still repeats, and the conversation comes back from its snooze.
    expect(listTasks({ ...theirs }).find(t => t.id === task.id)!.repeat).toEqual({ every: 'week', n: 1 })
    await deliverDue()
    expect(db.select().from(conversations).where(eq(conversations.id, conv.id)).get()!.snoozedUntil).toBeNull()
  })
  it('says who deleted it, and brings the contact along with a deal', () => {
    const c = person(), deal = createOpportunity({ name: 'Roof', contactId: c.id }), other = createOpportunity({ name: 'Wall', contactId: c.id }), w = createWorkflow({ name: 'Clean up' })
    const version = db.insert(tables.workflowVersions).values({ workflowId: w.id, version: 1, graph: { triggers: [], steps: [] }, settings: w.settings }).returning().get(), run = db.insert(workflowRuns).values({ workflowId: w.id, versionId: version.id }).returning().get()
    runAs({ actor: 'workflow', runId: run.id, depth: 1 }, () => deleteOpportunity(deal.id))
    deleteOpportunity(other.id); deleteContacts([c.id])
    expect(listDeleted({ search: 'roof' }).rows).toMatchObject([{ id: deal.id, actor: 'workflow', byName: 'Clean up', detail: 'Pat' + n + ' Moss' }])
    expect(listDeleted({ search: 'moss' }).total).toBe(3)
    expect(bringBack([deal.id])).toBe(1)
    expect([findContact(c.id)?.id, getOpportunity(deal.id).name, isDeleted(other.id)]).toEqual([c.id, 'Roof', true])
  })
  it('tells Google and the booking page that the time is free, and writes to nobody', async () => {
    const c = person(), a = bookAppointment({ calendarId: listCalendars()[0].id, contactId: c.id, startAt: Date.now() + DAY, source: 'booking' })
    await eventsSettled(); events.length = 0
    expect(deleteContacts([c.id])).toEqual({ appointments: 1 }); await eventsSettled()
    expect(events).toMatchObject([{ type: 'appointment.status_changed', appointmentId: a.id, depth: 99, data: { deleted: true, to: 'cancelled', dnd: { all: true } } }])
    events.length = 0; bringBack([c.id]); await eventsSettled()
    expect(events).toMatchObject([{ type: 'appointment.updated', appointmentId: a.id, depth: 99, data: { quiet: true, moved: false } }])
    expect(listAppointments({ contactId: c.id })).toMatchObject([{ id: a.id, status: a.status }])
  })
})

describe('getting in touch while deleted', () => {
  const gone = (more: object = {}) => { const c = person(more); createNote({ contactId: c.id, body: 'From before' }); deleteContacts([c.id]); db.delete(notifications).run(); return c }
  const isBack = (c: { id: string; email: string | null }, why: string) => {
    expect(findContact(c.id)?.id).toBe(c.id)
    expect(withDeleted(allContacts).filter(x => x.email === c.email)).toHaveLength(1)
    expect(db.select().from(notifications).all().filter(x => /is back$/.test(x.title))).toMatchObject([{ title: `${getContact(c.id).name} is back`, body: `You had deleted them. ${why}, so everything about them is here again.`, link: `/contacts/${c.id}` }])
    expect(db.select().from(activities).where(eq(activities.contactId, c.id)).all().map(a => a.type)).toContain('contact_back')
  }
  it('comes back with a text, an email, a call, a booking, a move or a message on the website', async () => {
    const [a, b, d, e, f, g, h] = Array.from({ length: 7 }, () => gone())
    expect(text(a.phone!, 'Are you there?')).toMatchObject({ contactId: a.id }); isBack(a, 'They texted you')
    db.delete(notifications).run(); expect(email(b.email!, 'Hello?')).toMatchObject({ contactId: b.id }); isBack(b, 'They emailed you')
    db.delete(notifications).run(); logCall({ phone: d.phone!, direction: 'in', sid: 'CA1', answered: true }); isBack(d, 'They called you')
    const booking = (c: typeof a, id = crypto.randomUUID()) => ({ id, rev: 1, calendarId: listCalendars()[0].id, action: 'booked' as const, token: crypto.randomUUID(), startAt: Date.now() + 3 * DAY, endAt: Date.now() + 3 * DAY + HOUR, timezone: 'America/New_York', name: c.name, email: c.email!, answers: [], title: 'Call' })
    db.delete(notifications).run(); await takeBooking(booking(e)); isBack(e, 'They booked a time with you')
    expect(listAppointments({ contactId: e.id })).toHaveLength(1)
    db.delete(notifications).run(); takeWidget({ id: 'w1', name: f.name, phone: '', email: f.email!, message: 'What does it cost?', page: 'https://shop.example.com', own: false, timezone: '', agreed: null } as never, Date.now()); isBack(f, 'They wrote on your website')
    // Found by phone and name, with another address.
    db.delete(notifications).run(); await takeBooking({ ...booking(g), email: 'new@example.com', answers: [{ id: 'phone', label: 'Phone', value: g.phone! }] }).catch(() => {})
    const one = booking(h); await takeBooking(one)
    deleteContacts([h.id]); db.delete(notifications).run()
    await takeBooking({ id: one.id, rev: 2, calendarId: one.calendarId, action: 'moved', startAt: one.startAt + HOUR, endAt: one.endAt + HOUR, timezone: one.timezone })
    isBack(h, 'They moved the time they had booked')
    expect(listAppointments({ contactId: h.id })).toMatchObject([{ startAt: one.startAt + HOUR }])
    // Called off on the page: noted down, and no reason to come back.
    deleteContacts([h.id]); db.delete(notifications).run()
    await takeBooking({ id: one.id, rev: 3, calendarId: one.calendarId, action: 'cancelled', reason: '' })
    expect([findContact(h.id), news()]).toEqual([null, []])
    expect(withDeleted(() => listAppointments({ contactId: h.id }))).toMatchObject([{ status: 'cancelled' }])
  })
  it('keeps what no person wrote just now with them, without a word', () => {
    const c = gone()
    for (const more of [{ history: true }, { direction: 'out', to: c.email, from: 'you@example.com' }, { bulk: true }, { automatic: true, history: true }]) expect(email(c.email!, 'Quiet', more)).toMatchObject({ contactId: c.id })
    expect([findContact(c.id), news(), listContacts().total]).toEqual([null, [], 0])
    bringBack([c.id])
    expect(listMessages({ contactId: c.id }).map(m => m.body)).toEqual(['Quiet', 'Quiet', 'Quiet', 'Quiet'])
    expect(db.select().from(conversations).where(eq(conversations.contactId, c.id)).get()!.unread).toBe(0)
  })
  it('never stores the same message twice', () => {
    const c = person(), m = { providerId: 'SM1', provider: 'twilio' }
    text(c.phone!, 'Hi', m); deleteContacts([c.id])
    expect(text(c.phone!, 'Hi', m)).toBeNull()
    expect(findContact(c.id)).toBeNull()
  })
  it('counts STOP, an unsubscribe and a bounce, and nobody comes back for that', async () => {
    const [a, b, d] = [person(), person(), person()], w = flow([sms('x')])
    noteConsent(a.id, { how: 'you', phone: a.phone!, info: true, marketing: true })
    const sent = await Promise.all([b, d].map(c => sendMessage({ contactId: c.id, channel: 'email', subject: 'Offer', body: 'Hi' })))
    for (const m of sent) db.update(emailSends).set({ workflowId: w.id, practice: false }).where(eq(emailSends.messageId, m.id)).run()
    deleteContacts([a.id, b.id, d.id]); db.delete(notifications).run()
    expect(text(a.phone!, 'Stop')).toMatchObject({ contactId: a.id })
    noteEvent(sent[0].id, { type: 'unsubscribe' }); noteEvent(sent[1].id, { type: 'bounce', hard: true }); await eventsSettled()
    expect([listContacts().total, news()]).toEqual([0, []])
    expect([blockedAs(b.email!), blockedAs(d.email!)]).toEqual(['unsubscribed', 'bounced'])
    bringBack([a.id, b.id, d.id])
    expect([getContact(a.id).dnd, consentFor(a.id, a.phone!)?.state, getContact(a.id).custom.text_consent, getContact(b.id).dnd, getContact(d.id).emailStatus]).toEqual([{ sms: true }, 'stopped', 'none', { email: true }, 'invalid'])
  })
  it('lets nobody call or copy in somebody who asked for silence', async () => {
    const quiet = person({ dnd: { all: true } }), here = person()
    deleteContacts([quiet.id])
    expect(() => prepareCall({ phone: quiet.phone! })).toThrow('asked not to get calls')
    await expect(sendMessage({ contactId: here.id, channel: 'email', subject: 'x', body: 'x', cc: quiet.email! })).rejects.toThrow('asked not to get emails')
    // Without that you can call them, and then they are back.
    const other = person(); deleteContacts([other.id])
    expect(prepareCall({ phone: other.phone! })).toMatchObject({ contactId: null, name: null })
    logCall({ phone: other.phone!, direction: 'out', outcome: 'Talked' })
    expect(findContact(other.id)?.id).toBe(other.id)
  })
  it('counts silence for everybody at the address, deleted or not, also after deleting for good', async () => {
    const send = (contactId: string, more: object = {}) => sendMessage({ contactId, channel: 'sms', body: 'An offer', ...more })
    // There twice, and one of them was deleted for that.
    const extra = person(), kept = twin(extra); deleteContacts([extra.id])
    text(kept.phone!, 'STOP')
    await expect(send(kept.id)).rejects.toThrow('asked not to get texts')
    bringBack([extra.id]); await expect(send(extra.id)).rejects.toThrow('asked not to get texts')
    // The other way round: the one that goes had asked for it. In both orders, because either can be found first.
    for (const quiet of [person({ dnd: { all: true } }), twin(twin({ phone: '+14155550144', email: 'two@example.com' }), { dnd: { all: true } })]) {
      const other = withDeleted(allContacts).find(c => c.phone === quiet.phone && c.id !== quiet.id) ?? twin(quiet)
      deleteContacts([quiet.id])
      await expect(send(other.id)).rejects.toThrow('asked not to get texts')
      expect(() => prepareCall({ phone: other.phone! })).toThrow('asked not to get calls')
      await expect(sendMessage({ contactId: person().id, channel: 'email', subject: 'x', body: 'x', cc: quiet.email! })).rejects.toThrow('asked not to get emails')
      eraseContacts([quiet.id])
      expect(getContact(other.id).dnd).toEqual({ all: true })
      await expect(send(other.id)).rejects.toThrow('asked not to get texts')
    }
  })
  it('keeps what you write down about a call that was going on', () => {
    const c = person(), call = logCall({ phone: c.phone!, contactId: c.id, direction: 'out', sid: 'CA5', answered: true })
    deleteContacts([c.id])
    updateCall(call.id, { notes: 'Wants a quote', onContact: true }); updateCall(call.id, { outcome: 'Talked' })
    expect([isDeleted(c.id), news()]).toEqual([true, []])
    bringBack([c.id])
    expect([listNotes({ contactId: c.id }).map(x => x.body), db.select().from(tables.calls).where(eq(tables.calls.id, call.id)).get()]).toMatchObject([['Wants a quote'], { notes: 'Wants a quote', outcome: 'answered' }])
    // Written down after they were deleted: you called them, so they are back.
    deleteContacts([c.id]); logCall({ phone: c.phone!, contactId: c.id, direction: 'out', notes: 'Second call' })
    expect(listNotes({ contactId: c.id })).toHaveLength(2)
  })
  it('takes nothing back that they agreed to, when they leave the boxes on the website empty', () => {
    const c = gone(); takeWidget({ id: 'w9', name: c.name, phone: c.phone!, email: c.email!, message: 'Hi', page: 'https://shop.example.com', own: false, timezone: '', agreed: { info: false, marketing: false, texts: { info: 'a', marketing: 'b' }, links: {} } } as never, Date.now())
    expect([findContact(c.id)?.id, consentFor(c.id, c.phone!)]).toEqual([c.id, null])
  })
  it('leaves somebody out who is not a contact, until you bring them back yourself', async () => {
    runAs({ actor: 'contact', depth: 0 }, () => text('+14155550188', 'Buy my list'))
    const c = findByAddress({ phone: '+14155550188' })!
    notAContact(c.id); vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 }); await deliverDue()
    expect(text('+14155550188', 'Did you see it?')).toBeNull()
    expect([findContact(c.id), listDeleted().total]).toEqual([null, 1])
    bringBack([c.id])
    expect(text('+14155550188', 'Hello')).toMatchObject({ contactId: c.id })
  })
  it('notices what they wrote on this computer before it heard that they were deleted on the other', () => {
    const [wrote, before, stop, booked] = [person(), person(), person(), person()], at = Date.now()
    text(wrote.phone!, 'Hello', { createdAt: at + 5_000 }); text(before.phone!, 'Hello', { createdAt: at - 5_000 }); text(stop.phone!, 'STOP', { createdAt: at + 5_000 })
    db.update(appointments).set({ createdAt: at + 5_000 }).where(eq(appointments.id, bookAppointment({ calendarId: listCalendars()[0].id, contactId: booked.id, startAt: at + DAY, source: 'booking' }).id)).run()
    const all = [wrote, before, stop, booked].map(c => c.id)
    for (const id of all) db.insert(trash).values({ id, contactId: id, deletedAt: at }).run()
    deletedElsewhere(all)
    expect(all.map(id => !!findContact(id))).toEqual([true, false, false, true])
  })
})

describe('the same address again', () => {
  it('offers to bring the old one back instead of adding a second one', async () => {
    const c = person({ additionalPhones: ['+14155550166'] }), here = person()
    deleteContacts([c.id])
    for (const body of [{ firstName: 'New', email: c.email!.toUpperCase() }, { firstName: 'New', phone: '(415) 555-0166' }]) {
      const r = await req('POST', '/contacts', body)
      expect(r).toMatchObject({ status: 409, json: { code: 'deleted', data: { contactId: c.id, name: c.name } } })
      expect(r.json.error).toMatch(/was deleted. Bring them back/)
    }
    expect(() => updateContact(here.id, { email: c.email })).toThrow('was deleted')
    expect(findExisting({ email: c.email! })).toMatchObject([{ contact: { id: c.id }, match: 'email', deleted: true }])
    expect(findExisting({ email: here.email! })[0]).not.toHaveProperty('deleted')
    expect(findExisting({ name: c.name })).toEqual([])
    expect(anybody({ phone: '+14155550166' })?.id).toBe(c.id)
  })
  it('brings them back in an import, says so, and adds nobody twice', async () => {
    const [a, b] = [person({ jobTitle: 'Baker' }), person()], quiet = person({ dnd: { sms: true } })
    deleteContacts([a.id, b.id, quiet.id])
    const rows = [{ name: a.name, email: a.email!, city: 'Austin' }, { firstName: b.firstName, phone: b.phone! }, { name: 'Someone Else', phone: quiet.phone! }, { name: 'Really New', email: 'really.new@example.com' }, { name: a.name, email: a.email! }]
    const r = importContacts({ rows, updateExisting: true })
    expect(r).toMatchObject({ back: [a.id, b.id], updated: [a.id, b.id], skipped: 0, problems: [{ row: 3, reason: expect.stringMatching(/already belongs to .* who is deleted, so it was left out/) }] })
    expect(r.added).toHaveLength(2)
    expect(getContact(a.id)).toMatchObject({ city: 'Austin', jobTitle: 'Baker' })
    expect(isDeleted(quiet.id)).toBe(true)
    deleteContacts([a.id])
    expect(await importMany({ rows: rows.slice(0, 1), updateExisting: false })).toMatchObject({ back: [a.id], updated: [], added: [], skipped: 0 })
  })
  it('does the same when a list is added to an automation, and never sends anything twice', async () => {
    const w = flow([sms('Hi')]), other = flow([wait(1), sms('Later')]), [through, waiting, fresh] = [person(), person(), person()]
    enroll(w.id, { contactId: through.id }); enroll(other.id, { contactId: waiting.id }); await workflowsSettled()
    deleteContacts([through.id, waiting.id, fresh.id])
    const rows = (c: { phone: string | null }) => [{ firstName: 'x', phone: c.phone! }]
    expect(await addPeople(w.id, { rows: rows(through) })).toMatchObject({ added: 0, back: 0, skipped: [{ reason: 'They have been through it before', count: 1 }] })
    expect(await addPeople(w.id, { rows: rows(fresh) })).toMatchObject({ added: 1, back: 1, contactIds: [fresh.id] })
    expect([isDeleted(through.id), isDeleted(fresh.id)]).toEqual([true, false])
    // Somebody who was in the middle of it is back where they stood.
    expect(await addPeople(other.id, { rows: rows(waiting) })).toMatchObject({ added: 0, back: 1, skipped: [{ reason: 'Already in it', count: 1 }] })
    expect([isDeleted(waiting.id), db.select().from(workflowRuns).where(eq(workflowRuns.contactId, waiting.id)).all().map(r => r.status)]).toEqual([false, ['waiting']])
  })
})

describe('things that are going on', () => {
  it('sends the others theirs when one is deleted in the middle, and nothing to that one', async () => {
    const [a, b, d] = [person(), person(), person()], at = Date.now() + HOUR, sent: string[] = [], real = testProvider.send
    const planned: { id: string }[] = []; for (const c of [a, b, d]) planned.push(await sendMessage({ contactId: c.id, channel: 'sms', body: 'Later', scheduledAt: at }))
    vi.spyOn(testProvider, 'send').mockImplementation(async m => { sent.push(m.contactId); if (m.contactId === a.id) deleteContacts([b.id]); return real(m) })
    vi.useFakeTimers({ toFake: ['Date'], now: at + 1000 }); await deliverDue()
    const states = () => withDeleted(() => planned.map(m => db.select().from(messages).where(eq(messages.id, m.id)).get()!.status))
    expect([sent, states()]).toEqual([[a.id, d.id], ['sent', 'scheduled', 'sent']])
    // Taken back right away, it goes out after all.
    bringBack([b.id]); await deliverDue()
    expect(states()).toEqual(['sent', 'sent', 'sent'])
  })
  it('stops an agent that is working on them, and loses nothing of what it did and cost', async () => {
    const c = person(), step = (name: string) => ({ type: 'tool' as const, name, label: name, input: {}, result: 'ok', status: 'done' as const, at: 1 })
    const run = db.insert(aiRuns).values({ kind: 'agent', contactId: c.id, status: 'running', steps: [step('one'), step('two')], costUsd: 1 }).returning().get()
    deleteContacts([c.id])
    const now = () => withDeleted(() => db.select().from(aiRuns).where(eq(aiRuns.id, run.id)).get()!)
    expect(now()).toMatchObject({ status: 'failed', error: 'Stopped' })
    // Its last look-up was still on the way.
    await useTool({ runId: run.id, agentId: null, contactId: c.id, outside: false, depth: 0, test: false, tools: null, ownerAsked: true } as unknown as Session, TOOLS.find(t => t.risk === 'read')!, {})
    addUsage(run.id, { inputTokens: 1, outputTokens: 1, costUsd: 2, valueUsd: 2 })
    expect([now().steps.length, now().costUsd]).toEqual([3, 3])
  })
  it('lets nobody change or add to what is deleted by a page that was still open', async () => {
    const k = await known(); await eventsSettled(); await workflowsSettled(); deleteContacts([k.c.id]); deleteCompany(k.company.id); await eventsSettled(); await workflowsSettled()
    const ids = [k.c, k.company, k.deal, k.note, k.task, k.file, k.meeting, k.out, k.planned, k.run, k.ai, k.asked, k.conv].map(x => x.id), before = everything(['settings', 'tags'])
    const all = { ids: [k.c.id], contactIds: [k.c.id], contactId: k.c.id, companyId: k.company.id, opportunityId: k.deal.id, body: 'Changed', title: 'Changed', firstName: 'Changed', status: 'closed', unread: 0, starred: true, add: ['Fans'], as: 'lead', on: true }
    const routes = [...new Set(app.routes.filter(r => !['GET', 'ALL'].includes(r.method) && /^\/api\/(contacts|companies|opportunities|tasks|notes|files|appointments|messages|conversations|ai\/(approvals|runs)|workflows\/runs)\/:/.test(r.path)).map(r => `${r.method} ${r.path.slice(4)}`))]
    expect(routes.length).toBeGreaterThan(20)
    for (const [method, at] of routes.map(r => r.split(' '))) for (const id of ids) expect((await req(method, at.replace(/:\w+/g, id), all)).status, `${method} ${at}`).toBeGreaterThanOrEqual(400)
    for (const at of ['/tasks', '/notes', '/appointments', '/messages']) expect((await req('POST', at, { ...all, calendarId: k.meeting.calendarId, startAt: Date.now() + DAY, channel: 'comment' })).status, at).toBeGreaterThanOrEqual(400)
    await eventsSettled(); await workflowsSettled()
    expect(everything(['settings', 'tags'])).toEqual(before)
    expect([goesWithDeleted([k.note.id]), goesWithDeleted([person().id, 'x', "'"])]).toEqual([true, false])
  })
})

describe('the end', () => {
  it('waits until the clock can be trusted', async () => {
    const [due, not] = [person(), person()], at = Date.now()
    deleteContacts([due.id, not.id]); db.update(trash).set({ deletedAt: at - DELETED_DAYS * DAY - 1 }).where(eq(trash.id, due.id)).run()
    const look = (t: number) => emptyWhenDue(t)
    // Just started. Then the clock jumps ahead by two years and is put right again.
    expect([await look(at), await look(at + 700 * DAY), await look(at + 10 * MINUTE)]).toEqual([0, 0, 0])
    expect(listDeleted().total).toBe(2)
    expect(await look(at + 20 * MINUTE)).toBe(1)
    expect(listDeleted().rows.map(r => r.id)).toEqual([not.id])
  })
  it('counts from when it is heard of here, when it was deleted on a computer that was away for a month', () => {
    const [c, fresh] = [person(), person()], at = Date.now()
    for (const [who, ago] of [[c, 31 * DAY], [fresh, HOUR]] as const) db.insert(trash).values({ id: who.id, contactId: who.id, deletedAt: at - ago }).run()
    deletedElsewhere([c.id, fresh.id])
    expect(listDeleted().rows.map(r => [r.id, at - r.deletedAt < MINUTE])).toEqual([[c.id, true], [fresh.id, false]])
  })
  it('takes the lines about them in the bell along', async () => {
    const { c, deal } = await known(), other = person(); text(other.phone!, 'Hello')
    notify('Quorra kitchen is late', { link: `/opportunities?deal=${deal.id}` })
    expect(news().filter(x => MARK.test(x)).length).toBeGreaterThan(1)
    deleteContacts([c.id]); expect(news().filter(x => MARK.test(x))).toEqual([])
    await eraseDeleted([c.id]); expect(news()).toEqual([`${other.name} texted you`])
    const own = createOpportunity({ name: 'Quibble shed', contactId: other.id }); notify('Quibble shed is late', { link: `/opportunities?deal=${own.id}` })
    deleteOpportunity(own.id); await eraseDeleted([own.id]); expect(news()).toEqual([`${other.name} texted you`])
  })
  it('keeps whoever writes while thousands are being deleted for good', async () => {
    const all = importContacts({ rows: Array.from({ length: 250 }, (_, i) => ({ firstName: 'Many', phone: `+1415556${1000 + i}` })) }).added
    deleteContacts(all); const job = eraseDeleted(all); await new Promise(done => setImmediate(done))
    const id = listDeleted({ limit: 1 }).rows[0].id, { phone } = withDeleted(() => getContact(id))
    text(phone!, 'Hello again'); expect(await job).toBe(249)
    expect(listMessages({ contactId: id }).map(m => m.body)).toEqual(['Hello again'])
  })
  it('is for good after 30 days, or at once when asked to, and only for what is in the list', async () => {
    const [old, late, here] = [person(), person(), person()], firm = createCompany({ name: 'Old Firm' }), deal = createOpportunity({ name: 'Old deal', contactId: here.id }), at = Date.now()
    deleteContacts([old.id, late.id]); deleteCompany(firm.id); deleteOpportunity(deal.id)
    db.update(trash).set({ deletedAt: at - DELETED_DAYS * DAY - 1 }).where(sql`${trash.id} in (${old.id}, ${firm.id}, ${deal.id})`).run()
    db.update(trash).set({ deletedAt: at - DELETED_DAYS * DAY + HOUR }).where(eq(trash.id, late.id)).run()
    expect(await emptyTrash()).toBe(3)
    expect(listDeleted().rows.map(r => r.id)).toEqual([late.id])
    expect(withDeleted(() => [findContact(old.id), listCompanies().length, listOpportunities().length])).toEqual([null, 0, 0])
    expect((await req('POST', '/trash/erase', { ids: [here.id, late.id] })).json).toEqual({ erased: 1 })
    expect([findContact(here.id)?.id, withDeleted(() => findContact(late.id))]).toEqual([here.id, null])
    expect(bringBack([old.id, 'nobody'])).toBe(0)
  })
  it('never forgets who asked for silence, whatever way they come in again', async () => {
    const make = () => [person({ dnd: { sms: true } }), person({ dnd: { all: true } }), person(), person({ dnd: { email: true, sms: false }, additionalEmails: [`second${n}@example.com`] })]
    const all = make(), again = all.map(c => ({ firstName: 'Again', email: c.email!, phone: c.phone! }))
    text(all[2].phone!, 'STOP')
    deleteContacts(all.map(c => c.id)); await eraseDeleted(all.map(c => c.id))
    expect(db.select().from(silenced).all()).toHaveLength(9)
    const [a, b] = importContacts({ rows: again.slice(0, 2) }).added.map(getContact), c = createContact(again[2])
    expect([a.dnd, b.dnd, c.dnd]).toEqual([{ sms: true }, { all: true }, { sms: true }])
    expect(db.select().from(activities).where(eq(activities.contactId, a.id)).all().map(x => x.title)).toContain('They had asked for this before you deleted them, and it still counts')
    // By the second address too, also when it is added later, and for somebody who writes first.
    const other = person(); updateContact(other.id, { additionalEmails: all[3].additionalEmails })
    expect(getContact(other.id).dnd).toEqual({ email: true })
    eraseContacts([b.id]); const wrote = text(all[1].phone!, 'Hello')!
    expect(getContact(wrote.contactId).dnd).toEqual({ all: true })
    // Turned back on and deleted again, nothing is left of it.
    setDnd(a.id, { sms: false }); eraseContacts([a.id])
    expect(createContact(again[0]).dnd).toEqual({})
  })
  it('never forgets it because of somebody else with that number, or because an old list knows better', async () => {
    const quiet = person({ dnd: { sms: true } }), other = twin(quiet, { dnd: { email: true } }), said = person(), number = quiet.phone!
    noteConsent(said.id, { how: 'website', phone: said.phone!, info: false, marketing: false })
    eraseContacts([quiet.id, other.id]); eraseContacts([said.id])
    expect(createContact({ firstName: 'Again', phone: number }).dnd).toEqual({ sms: true, email: true })
    eraseContacts([findByAddress({ phone: number })!.id])
    // In a list for an automation, for somebody who is here already and for somebody new.
    const here = createContact({ firstName: 'Here', email: 'here@example.com' }), w = flow([sms('Hi')])
    await addPeople(w.id, { rows: [{ firstName: 'Here', email: 'here@example.com', phone: number }, { firstName: 'New', phone: said.phone! }] }); startPeople(); await workflowsSettled()
    expect(getContact(here.id)).toMatchObject({ phone: number, dnd: { sms: true, email: true } })
    expect(db.select().from(messages).all()).toEqual([])
    // It did not agree to texts back then, whatever a file says now.
    eraseContacts(allContacts().map(c => c.id))
    const [id] = importContacts({ rows: [{ firstName: 'New', phone: said.phone!, texts: { info: true, marketing: true } } as never] }).added
    await expect(sendMessage({ contactId: id, channel: 'sms', body: 'x' })).rejects.toThrow('asked not to get texts')
  })
  it('keeps files until then, and the numbers about what went out', async () => {
    const { c, file, deal } = await known(), day = new Date(Date.now()).toISOString().slice(0, 10), numbers = () => { const { totals, messagesByDay, callsByDay, automations } = overview({ from: new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10), to: new Date(Date.now() + DAY).toISOString().slice(0, 10) }); return { sent: messagesByDay, calls: callsByDay, sentBySelf: automations.messagesSent, cost: automations.aiCostUsd, newDeals: totals.newDeals, people: totals.newContacts } }
    const widget = async () => { const all = await Promise.all(['messages', 'replies', 'calls', 'emails', 'ai_runs', 'contacts', 'conversations'].map(source => req('POST', '/dashboards/run', { type: 'number', range: 'all', query: { source, measures: [{ op: 'count' }] } }))); expect(all.map(r => r.status)).toEqual(Array(7).fill(200)); return all.map(r => r.json.columns[0].total) }
    const before = numbers(), shown = await widget()
    expect([before.sent.reduce((s, d) => s + d.smsOut + d.emailOut, 0), before.cost, day.length]).toEqual([3, 0.5, 10])
    deleteContacts([c.id])
    expect(numbers()).toEqual({ ...before, newDeals: before.newDeals - 1, people: before.people - 1 })
    // What was sent, answered, called and paid for stays. How many people there are does not.
    expect(await widget()).toEqual([...shown.slice(0, 5), shown[5] - 1, shown[6] - 1])
    const at = path.join(FILES_DIR, file.path); fs.utimesSync(at, new Date(0), new Date(0)); sweepFiles()
    expect(fs.existsSync(at)).toBe(true)
    bringBack([c.id])
    expect([listFiles({ contactId: c.id })[0].name, getOpportunity(deal.id).name]).toEqual(['quorra-plan.txt', 'Quorra kitchen'])
  })
})

describe('what changes around them', () => {
  it('keeps a meeting when its type goes', () => {
    const type = createCalendar({ name: 'Visits' }), c = person(), a = bookAppointment({ calendarId: type.id, contactId: c.id, startAt: Date.now() + 3 * DAY })
    deleteContacts([c.id]); deleteCalendar(type.id); bringBack([c.id])
    expect(listAppointments({ contactId: c.id })).toMatchObject([{ id: a.id, calendarId: listCalendars()[0].id }])
  })
  it('brings back a company whose name comes in again, instead of a second one', async () => {
    const [one, two] = [createCompany({ name: 'Acme' }), createCompany({ name: 'Bolt' })], c = person({ companyId: one.id }), w = flow([sms('Hi')])
    deleteCompany(one.id); deleteCompany(two.id)
    importContacts({ rows: [{ name: 'New One', email: 'one@example.com', companyName: 'acme' }] })
    await addPeople(w.id, { rows: [{ name: 'New Two', phone: '+14155550122', companyName: 'BOLT' } as never] })
    expect(listCompanies().map(f => [f.id, f.contactCount]).sort()).toEqual([[one.id, 2], [two.id, 1]].sort())
    expect(getContact(c.id).companyName).toBe('Acme')
  })
  it('does not start an automation over that everybody had been through for real', async () => {
    const w = flow([sms('Hi')]), c = person(); enroll(w.id, { contactId: c.id }); await workflowsSettled()
    deleteContacts([c.id])
    expect(() => publish(w.id, { practice: true })).toThrow('already went through it for real')
  })
  it('keeps the numbers of emails the same, also what the answers meant', async () => {
    const w = flow([{ id: 'mail', type: 'send_email', config: { subject: 'Offer', html: '<p>Hi</p>' } }]), people = [person(), person()]
    for (const c of people) enroll(w.id, { contactId: c.id }); await workflowsSettled()
    db.update(emailSends).set({ mailboxId: 'removed', practice: false }).run(); db.update(messages).set({ fromAddress: 'old@example.com' }).where(eq(messages.channel, 'email')).run()
    for (const m of db.select().from(emailSends).all()) noteEvent(m.messageId, { type: 'reply', at: Date.now(), ref: `message:${m.messageId}` })
    await eventsSettled(); db.update(workflowPeople).set({ interest: 'interested' }).run()
    const before = reportOne(w)
    expect([before.interests, before.mailboxes.map(m => m.email)]).toEqual([[{ interest: 'interested', count: 2 }], ['old@example.com']])
    deleteContacts(people.map(c => c.id))
    expect(reportOne(w)).toEqual(before)
  })
  it('keeps a deleted deal when its stage or pipeline goes', () => {
    const p = createPipeline({ name: 'Short', stages: [{ name: 'A' }, { name: 'B' }] }), other = listPipelines()[0], [a, b, d] = [0, 1, 1].map(i => createOpportunity({ name: `Deal ${i}`, stageId: p.stages[i].id }))
    deleteOpportunity(b.id)
    savePipeline(p.id, { stages: [p.stages[0]], moveTo: { [p.stages[1].id]: p.stages[0].id } })
    deleteOpportunity(d.id); savePipeline(p.id, { stages: [{ name: 'New' }], moveTo: { [p.stages[0].id]: other.stages[0].id } })
    expect(getOpportunity(a.id).stageId).toBe(other.stages[0].id)
    const c = createOpportunity({ name: 'With it', stageId: listPipelines().find(x => x.id === p.id)!.stages[0].id })
    deletePipeline(p.id)
    expect(listDeleted().total).toBe(3)
    bringBack([b.id, c.id, d.id])
    for (const o of [b, c, d]) expect(getOpportunity(o.id)).toMatchObject({ pipelineId: other.id, stageId: other.stages[0].id })
  })
  it('stops for them too when an automation is turned off', async () => {
    const w = flow([wait(1), sms('Too late')]), c = person(), run = enroll(w.id, { contactId: c.id })!
    await workflowsSettled(); deleteContacts([c.id]); unpublish(w.id, true); bringBack([c.id])
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)).get()).toMatchObject({ status: 'removed', reason: 'The automation was turned off' })
  })
  it('writes no more to somebody who answered while their deal was deleted', async () => {
    const w = publish(createWorkflow({ name: `Flow ${++n}`, graph: { triggers: [{ id: 't1', type: 'opportunity_created', config: {} }], steps: [sms('Shall we start?'), wait(1), sms('Just following up')] }, settings: { allowReentry: true, stopOnResponse: true, window: null } }).id)
    const [c, quiet] = [person(), person()], deals = [c, quiet].map(x => createOpportunity({ name: 'Roof', contactId: x.id })); await eventsSettled(); await workflowsSettled()
    expect(listMessages({ contactId: c.id }).map(m => m.body)).toEqual(['Shall we start?'])
    for (const d of deals) deleteOpportunity(d.id)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR }); text(c.phone!, 'Yes, on Monday'); await eventsSettled(); await workflowsSettled()
    bringBack(deals.map(d => d.id)); vi.setSystemTime(Date.now() + 2 * DAY); tick(); tick(Date.now() + 1); await workflowsSettled()
    const said = (id: string) => listMessages({ contactId: id }).map(m => m.body)
    expect([said(c.id), said(quiet.id)]).toEqual([['Shall we start?', 'Yes, on Monday'], ['Shall we start?', 'Just following up']])
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.contactId, c.id)).get()).toMatchObject({ workflowId: w.id, status: 'removed', outcome: 'replied' })
  })
  it('picks up a step that was going on when they were deleted', async () => {
    const w = flow([sms('One'), sms('Two')]), c = person(); let open = () => {}
    const real = testProvider.send, send = vi.spyOn(testProvider, 'send').mockImplementation(async m => { if (m.body === 'One') { deleteContacts([c.id]); await new Promise<void>(done => { open = done }) } return real(m) })
    enroll(w.id, { contactId: c.id }); await vi.waitFor(() => expect(send).toHaveBeenCalled()); open(); await workflowsSettled()
    expect(send).toHaveBeenCalledTimes(1)
    bringBack([c.id]); tick(Date.now() + 100); await workflowsSettled()
    expect(send.mock.calls.map(([m]) => m.body)).toEqual(['One', 'Two'])
    expect(db.select().from(workflowPeople).where(eq(workflowPeople.contactId, c.id)).all()).toHaveLength(1)
  })
  it('moves along when two contacts become one', () => {
    const [keep, other] = [person(), person()], deal = createOpportunity({ name: 'Theirs', contactId: other.id })
    deleteOpportunity(deal.id); mergeContacts(keep.id, other.id); bringBack([deal.id])
    expect(getOpportunity(deal.id).contactId).toBe(keep.id)
  })
  it('takes sample people out for good, also the ones that were deleted by hand', async () => {
    addSampleData()
    const [first] = db.select().from(contacts).where(eq(contacts.sample, true)).all()
    deleteContacts([first.id]); removeSampleData()
    expect([withDeleted(allContacts).length, listDeleted().total]).toEqual([0, 0])
    addSampleData(); removeSampleData()
  })
  it('leaves a chat that asked about them with an answer', () => {
    const c = person(), chat = db.insert(aiRuns).values({ kind: 'assistant', threadId: 'chat', status: 'needs_approval' }).returning().get(), about = db.insert(aiRuns).values({ kind: 'agent', contactId: c.id, status: 'needs_approval' }).returning().get()
    const ask = (runId: string) => requestApproval({ tool: 'send_sms', args: { contactId: c.id, body: 'Hi' }, title: 'Text', contactId: c.id, runId }).id, [inChat, own] = [ask(chat.id), ask(about.id)]
    deleteContacts([c.id])
    expect(listApprovals().find(a => a.id === inChat)).toMatchObject({ status: 'expired', contactId: null })
    expect(listApprovals('pending')).toEqual([])
    bringBack([c.id])
    expect(listApprovals('pending').map(a => a.id)).toEqual([own])
  })
})

describe('texts and emails to many people, calls and their results', () => {
  const NOON = new Date('2027-03-10T12:00:00-08:00').getTime()
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); removeSetting('to_many') })
  afterEach(() => { stopAll(); removeSetting('to_many') })
  /** The clock goes on, with a look every 5 seconds. */
  const pass = async (ms: number) => { for (const end = Date.now() + ms; Date.now() < end;) { vi.setSystemTime(Date.now() + 5_000); await deliverMany() } }
  const mail = (who: { id: string }[], more: object = {}) => messageMany({ ids: who.map(c => c.id), channel: 'email', subject: 'News', body: '', html: '<p>Hello</p>', ...more })
  const ofRun = (id: string) => withDeleted(() => db.select().from(messages).where(eq(messages.runId, id)).orderBy(messages.scheduledAt, sql`rowid`).all())
  /** As if it had gone out for real. */
  const reallySent = (id: string) => { for (const m of ofRun(id)) db.update(emailSends).set({ practice: false, sentAt: Date.now() }).where(eq(emailSends.messageId, m.id)).run() }

  it('leave out whoever is deleted, before and while they go out, and tell how many got it', async () => {
    const people = Array.from({ length: 14 }, () => person()), [first] = people, [last, late] = people.toReversed()
    deleteContacts([first.id])
    expect(checkMany({ ids: people.map(c => c.id), channel: 'email', subject: 'News', body: 'Hi' }).ready).toHaveLength(13)
    const { id, messageIds, skipped } = await mail(people)
    expect([messageIds.length, skipped, ofRun(id).some(m => m.contactId === first.id)]).toEqual([13, [], false])
    await pass(10_000)
    // One who has it and one who does not. Both are away while the others get theirs.
    const had = getContact(ofRun(id).find(m => m.status !== 'scheduled')!.contactId)
    deleteContacts([had.id, last.id])
    expect(listMany()).toMatchObject([{ total: 11 }])
    await pass(30_000)
    expect(ofRun(id).filter(m => m.status === 'scheduled').map(m => m.contactId)).toEqual([last.id])
    expect([listMany(), news()]).toEqual([[], ['Practice: your email would have gone to 12 people']])
    // Back a week later. What went out then does not go out now.
    vi.setSystemTime(Date.now() + 7 * DAY); bringBack([had.id, last.id]); await pass(10_000)
    expect(ofRun(id).find(m => m.contactId === last.id)).toMatchObject({ status: 'failed', error: expect.stringContaining('while they were deleted') })
    expect(ofRun(id).find(m => m.contactId === late.id)!.status).toBe('sent')
  })
  it('go to whoever is back in time, in turn, also after a pause and by Undo', async () => {
    const people = Array.from({ length: 12 }, () => person()), last = people.at(-1)!, { id } = await mail(people)
    await pass(5_000); await changeMany(id, 'pause'); await pass(HOUR)
    deleteContacts([last.id]); await pass(5_000); bringBack([last.id])
    expect(ofRun(id).find(m => m.contactId === last.id)!.status).toBe('scheduled')
    // Away for longer than a moment, but the others are not through either.
    deleteContacts([last.id]); await pass(HOUR); bringBack([last.id])
    await changeMany(id, 'go'); await pass(30_000)
    expect(ofRun(id).map(m => m.status)).toEqual(Array(12).fill('sent'))
    expect(news()).toEqual(['Practice: your email would have gone to 12 people'])
  })
  it('hold up nobody when one is deleted while the others go out, and Undo leaves everything as it was', async () => {
    const people = Array.from({ length: 4 }, () => person()), { id } = await mail(people), third = ofRun(id)[2].contactId, real = testProvider.send
    vi.setSystemTime(Date.now() + 9_000)
    let went = 0; vi.spyOn(testProvider, 'send').mockImplementation(async m => { if (++went === 2) deleteContacts([third]); return real(m) })
    await deliverMany()
    expect(ofRun(id).map(m => m.status)).toEqual(['sent', 'sent', 'scheduled', 'sent'])
    // One that has been due for a while and is held back for the owner, such as after going back to a backup.
    const c = person(), held = await sendMessage({ contactId: c.id, channel: 'sms', body: 'Later', scheduledAt: Date.now() + HOUR })
    vi.setSystemTime(Date.now() + 5 * HOUR); deleteContacts([c.id]); bringBack([c.id])
    expect(listMessages({ contactId: c.id }).find(m => m.id === held.id)!.status).toBe('scheduled')
  })
  it('are stopped for them too', async () => {
    const [a, b, c] = [person(), person(), person()], { id } = await mail([a, b, c])
    deleteContacts([c.id])
    expect(await changeMany(id, 'stop')).toEqual({ stopped: 2 })
    bringBack([c.id]); await pass(30_000)
    expect(ofRun(id)).toEqual([])
    const again = await mail([a, c]); deleteContacts([c.id]); stopMany(again.messageIds); expect(ofRun(again.id)).toEqual([]); bringBack([c.id])
    // The same when the CRM was closed before all of them were written down.
    const half = await mail([a, b]); setSetting('to_many', { [half.id]: { at: Date.now(), state: 'filling' } }); deleteContacts([b.id])
    startMany(); stopAll()
    expect(ofRun(half.id)).toEqual([])
  })
  it('go out once when the same click arrives twice, also with somebody deleted in between', async () => {
    const [a, b] = [person(), person()], id = crypto.randomUUID(), first = await mail([a, b], { id })
    deleteContacts([a.id, b.id])
    expect((await mail([a, b], { id })).messageIds.toSorted()).toEqual(first.messageIds.toSorted())
  })
  it('take "stop" as the answer, an unsubscribe and somebody deleted for good for what they are', async () => {
    const [a, b, d, e] = [person(), person(), person(), person()], { id } = await mail([a, b, d, e])
    await pass(10_000); reallySent(id)
    const of = (c: { id: string }) => ofRun(id).find(m => m.contactId === c.id)!
    const byHand = await sendMessage({ contactId: e.id, channel: 'email', subject: 'Lunch?', body: 'Tomorrow?' }); db.update(messages).set({ threadId: 'lunch' }).where(eq(messages.id, byHand.id)).run()
    deleteContacts([a.id, b.id, d.id, e.id]); db.delete(notifications).run()
    expect(email(a.email!, 'Please stop emailing me.\n\nPat')).toMatchObject({ contactId: a.id })
    noteEvent(of(b).id, { type: 'unsubscribe' }); await eventsSettled()
    expect([listContacts().total, news(), blockedAs(a.email!), blockedAs(b.email!)]).toEqual([0, [], 'unsubscribed', 'unsubscribed'])
    // The same after an email of an automation, which knows what the answer meant once they are back.
    const f = person(), w = flow([wait(1)]); await addPeople(w.id, { contactIds: [f.id] }); startPeople()
    const sent = await sendMessage({ contactId: f.id, channel: 'email', subject: 'Offer', body: 'Hi' }); db.update(emailSends).set({ workflowId: w.id, practice: false }).where(eq(emailSends.messageId, sent.id)).run()
    deleteContacts([f.id]); email(f.email!, 'Unsubscribe'); await eventsSettled()
    expect([findContact(f.id), blockedAs(f.email!)]).toEqual([null, 'unsubscribed'])
    bringBack([f.id]); expect(db.select().from(workflowPeople).where(eq(workflowPeople.contactId, f.id)).get()).toMatchObject({ interest: 'not_interested' })
    // The link in an email they still have works after they are gone for good.
    const theirs = of(d).id; await eraseDeleted([d.id]); expect([blockedAs(d.email!), of(d)]).toEqual([null, undefined])
    noteEvent(theirs, { type: 'unsubscribe' }); expect(blockedAs(d.email!)).toBe('unsubscribed')
    // An answer to what you wrote to one person is for you to read, and so is one that says more than that.
    vi.setSystemTime(Date.now() + 1000)
    expect(email(e.email!, 'Stop', { threadId: 'lunch' })).toMatchObject({ contactId: e.id }); await eventsSettled()
    expect([findContact(e.id)?.id, blockedAs(e.email!)]).toEqual([e.id, null])
    bringBack([a.id]); expect(getContact(a.id).dnd).toEqual({ email: true })
    deleteContacts([a.id]); email(a.email!, 'One more thing: what does it cost?'); expect(findContact(a.id)?.id).toBe(a.id)
  })
  it('hear a no to texts in their own words like STOP, and nobody comes back for that', async () => {
    const c = person(); noteConsent(c.id, { how: 'you', phone: c.phone!, info: true, marketing: true })
    deleteContacts([c.id]); db.delete(notifications).run()
    // What you wrote to them from somewhere else is no answer of theirs, whatever it says.
    text('+14155550100', 'Just say "stop texting me" and I will', { direction: 'out', to: c.phone, history: true }); expect(withDeleted(() => getContact(c.id)).dnd).toEqual({})
    expect(text(c.phone!, 'Please stop texting me')).toMatchObject({ contactId: c.id }); await eventsSettled()
    expect([findContact(c.id), news()]).toEqual([null, []])
    // Their phone is silent for whoever else has it.
    const other = twin({ phone: c.phone })
    expect(checkMany({ ids: [other.id], channel: 'sms', body: 'Hi' })).toMatchObject({ ready: [], optedOut: 1 })
    bringBack([c.id])
    expect([getContact(c.id).dnd, consentFor(c.id, c.phone!)?.state, getContact(c.id).custom.text_consent]).toEqual([{ sms: true }, 'stopped', 'none'])
    // Heard of on a second computer that had deleted them meanwhile, it is no reason to come back either.
    deleteContacts([c.id]); db.update(trash).set({ deletedAt: Date.now() - DAY }).run(); deletedElsewhere([c.id])
    expect(findContact(c.id)).toBeNull()
  })
  it('call nobody at a number that asked for silence or rang today already, whoever was deleted', () => {
    const [quiet, called] = [person({ dnd: { call: true } }), person()], [a, b] = [quiet, called].map(c => twin(c))
    logCall({ phone: called.phone!, contactId: called.id, direction: 'out', outcome: 'answered' })
    deleteContacts([quiet.id, called.id])
    expect(checkCalls([a.id, b.id, quiet.id])).toMatchObject({ ready: [], left: [{ why: 'With the number of somebody who asked not to be called', count: 1 }, { why: 'With a number that was called today already', count: 1 }] })
    expect(recentCalls({ since: Date.now() - HOUR })).toEqual([])
  })
  it('keep what you say about a call with somebody who was deleted during it, and automations hear of it once they are back', async () => {
    const branches = [{ id: 'yes', name: 'Answered', steps: [sms('Good to talk')], filters: byResult(['answered']) }, { id: 'none', name: 'Not reached', steps: [] }]
    const w = flow([{ id: 'ring', type: 'create_task', config: { title: 'Call them', type: 'call' } }, { id: 'heard', type: 'wait_call', config: { timeout: { amount: 9, unit: 'days' } }, branches }]), c = person(), run = enroll(w.id, { contactId: c.id })!
    await workflowsSettled()
    const call = logCall({ phone: c.phone!, contactId: c.id, direction: 'out', sid: 'CA77', answered: true })
    undoWindow.ms = 8_000; deleteContacts([c.id])
    try { updateCall(call.id, { outcome: 'answered' }); releaseResults() } finally { undoWindow.ms = 0 }
    await workflowsSettled()
    expect([listTasks({}).length, isDeleted(c.id), withDeleted(() => db.select().from(workflowRuns).where(eq(workflowRuns.id, run.id)).get())!.status]).toEqual([0, true, 'waiting'])
    vi.setSystemTime(Date.now() + 2 * DAY); events.length = 0; bringBack([c.id]); await eventsSettled(); await workflowsSettled()
    expect(events.filter(e => e.type === 'call.result')).toMatchObject([{ depth: 99, data: { result: 'answered' } }])
    expect(listTasks({ contactId: c.id })).toMatchObject([{ title: 'Call them', completedAt: expect.any(Number) }])
    expect(listMessages({ contactId: c.id }).map(m => m.body)).toContain('Good to talk')
    expect(listResults()).toHaveLength(7)
  })
})

it('shows what is left the same way the database would after deleting for good', async () => {
  const d = (k: number) => Math.floor(Math.random() * k), pick = <T>(list: T[]) => list[d(list.length)]
  for (let round = 0; round < 6; round++) {
    const firms = Array.from({ length: 3 }, () => createCompany({ name: `Firm ${++n}` }).id), people = Array.from({ length: 5 }, () => person({ companyId: d(2) ? pick(firms) : undefined }).id), stage = listPipelines()[0].stages[0].id
    const deals = Array.from({ length: 6 }, () => createOpportunity({ name: `Deal ${++n}`, stageId: stage, contactId: d(3) ? pick(people) : undefined, companyId: d(3) ? undefined : pick(firms) }).id)
    const about = () => ({ contactId: d(2) ? pick(people) : null, companyId: d(3) ? null : pick(firms), opportunityId: d(2) ? null : pick(deals) })
    for (let i = 0; i < 25; i++) { createNote({ ...about(), body: 'x' }); createTask({ ...about(), title: 'x' }); saveFile({ ...about(), name: 'x', data: Buffer.from('x') } as never) }
    for (const id of people) { addTag(id, 'some'); await sendMessage({ contactId: id, channel: 'sms', body: 'x' }); bookAppointment({ calendarId: listCalendars()[0].id, contactId: id, opportunityId: pick(deals), startAt: Date.now() + DAY }) }
    const left = () => Object.fromEntries(['contacts', 'companies', 'opportunities', 'notes', 'tasks', 'files', 'messages', 'conversations', 'contact_tags', 'appointments', 'activities'].map(t => [t, db.all<{ r: number }>(sql.raw(`select rowid r from ${t} order by rowid`)).map(x => x.r)]))
    const gone = [pick(people), pick(firms)]
    deleteContacts([gone[0]]); deleteCompany(gone[1])
    const aside = left()
    await eraseDeleted(gone)
    expect(left()).toEqual(aside)
  }
})
it('is quick with thousands', async () => {
  const ids = importContacts({ rows: Array.from({ length: 5000 }, (_, i) => ({ firstName: 'Many', lastName: `No ${i}`, email: `many${i}@example.com` })) }).added
  const took = async (fn: () => unknown) => { const t = performance.now(); await fn(); return performance.now() - t }
  // A second or two at most on a busy computer. By itself it is about 50 ms.
  expect(await took(() => deleteContacts(ids))).toBeLessThan(5000)
  expect(listContacts().total).toBe(0)
  expect(listDeleted({ limit: 50 })).toMatchObject({ total: 5000, rows: { length: 50 } })
  expect(await took(() => bringBack(ids))).toBeLessThan(5000)
  expect([listContacts().total, getSetting('nothing')]).toEqual([5000, null])
})
