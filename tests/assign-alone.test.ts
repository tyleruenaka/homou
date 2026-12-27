// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveAgent } from '../server/ai/agents.ts'
import { listApprovals } from '../server/ai/approvals.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { findTool } from '../server/ai/all-tools.ts'
import { startAi } from '../server/ai/index.ts'
import { app } from '../server/app.ts'
import { agents, aiRuns, appointments, companies, contacts, customFields, db, notifications, opportunities, sqlite, tasks } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { ne } from 'drizzle-orm'
import { eventsSettled, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { bookAppointment, getAppointment, listCalendars } from '../server/services/calendars.ts'
import { createContact, getContact } from '../server/services/contacts.ts'
import { startTeam } from '../server/services/members.ts'
import { setAccount } from '../server/lib/settings.ts'
import { runQuery } from '../server/services/metrics.ts'
import { createOpportunity, getOpportunity, listPipelines } from '../server/services/opportunities.ts'
import { createTask } from '../server/services/tasks.ts'
import { FIRST_ID, RIGHTS, type Me } from '../shared/team.ts'
import type { Query } from '../shared/metrics.ts'
import type { OpportunityView } from '../shared/types.ts'
import { DealCard } from '../web/src/features/opportunities/deal-card'
import { AssignFace, openAssign } from '../web/src/features/records/assign'
import { ME, queryClient } from '../web/src/lib/queries'

const events: CrmEvent[] = []
beforeAll(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); seed(); startAi(); onEvent(e => { events.push(e) }) })
beforeEach(async () => { await eventsSettled(); events.length = 0; for (const t of [notifications, tasks, appointments, opportunities, contacts, companies, customFields]) db.delete(t).run() })
const ask = async (method: string, path: string, body?: unknown) => { const r = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) }, { door: 'home' }); return { status: r.status, json: await r.json() } }
const give = (what: string, ids: string[], id: string | null, more = {}) => ask('POST', '/assign', { what, ids, to: id ? { kind: 'member', id } : { kind: 'nobody' }, ...more })
const meet = (contactId: string) => bookAppointment({ calendarId: listCalendars()[0].id, contactId, startAt: Date.now() + 3 * 86_400_000 })

describe('while you work alone', () => {
  it('nothing is anybody\'s until somebody says so, and then it is yours, with Undo and without news', async () => {
    const [ana, bo] = ['Ana', 'Bo'].map(name => createContact({ name })), deal = createOpportunity({ contactId: ana.id, name: 'Site' }), task = createTask({ title: 'Call', contactId: ana.id })
    expect([ana.assignedId, deal.assignedId, task.assignedId, meet(ana.id).assignedId]).toEqual([null, null, null, null])
    const { json } = await give('contacts', [ana.id, bo.id], FIRST_ID, { also: true })
    expect(json.given).toEqual({ [FIRST_ID]: 2 })
    expect([getContact(bo.id).assignedId, getOpportunity(deal.id).assignedId, db.select().from(tasks).get()!.assignedId]).toEqual([FIRST_ID, FIRST_ID, FIRST_ID])
    expect(db.select().from(notifications).all()).toEqual([])
    const names = async (who: string) => (await ask('POST', '/contacts/query', { who })).json.rows.map((c: { firstName: string }) => c.firstName).sort()
    createContact({ name: 'Cy' }); expect([await names('me'), await names('none')]).toEqual([['Ana', 'Bo'], ['Cy']])
    expect([createOpportunity({ contactId: ana.id, name: 'More' }).assignedId, createTask({ title: 'Write', contactId: ana.id }).assignedId]).toEqual([FIRST_ID, FIRST_ID])
    await ask('POST', `/assign/${json.undoId}/undo`)
    expect([getContact(ana.id).assignedId, getOpportunity(deal.id).assignedId]).toEqual([null, null])
  })
  it('is yours when you add it yourself, and nobody\'s when somebody gets in touch or an automation adds it', async () => {
    const whose = async (path: string, body: object) => (await ask('POST', path, body)).json.assignedId, ana = (await ask('POST', '/contacts', { name: 'Ana', assignedId: null })).json
    expect(ana.assignedId).toBeNull()
    expect([await whose('/contacts', { name: 'Bo' }), await whose('/companies', { name: 'Northwind' }), await whose('/opportunities', { contactId: ana.id, name: 'Site' }), await whose('/tasks', { title: 'Call', contactId: ana.id }), await whose('/appointments', { calendarId: listCalendars()[0].id, contactId: ana.id, startAt: Date.now() + 3 * 86_400_000 })]).toEqual(Array(5).fill(FIRST_ID))
    const by = (actor: 'contact' | 'workflow' | 'sync') => runAs({ actor, depth: 0 }, () => createContact({ name: actor }).assignedId)
    expect([by('contact'), by('workflow'), by('sync'), createContact({ name: 'In the background' }).assignedId]).toEqual([null, null, null, null])
  })
  it('is yours when you call somebody new, put them on the list of calls or type a company along', async () => {
    const whose = (table: typeof tasks | typeof contacts | typeof companies) => db.select({ a: table.assignedId }).from(table).all().map(r => r.a)
    await ask('POST', '/phone/calls', { phone: '+14155550123', direction: 'out', outcome: 'call_back', at: Date.now() + 86_400_000 })
    expect([whose(contacts), whose(tasks)]).toEqual([[FIRST_ID], [FIRST_ID]])
    db.delete(tasks).run(); await ask('POST', '/phone/list', { ids: db.select({ id: contacts.id }).from(contacts).all().map(c => c.id) }); expect(whose(tasks)).toEqual([FIRST_ID])
    await ask('POST', '/opportunities', { name: 'Site', contactName: 'Ana', companyName: 'Northwind' }); expect(whose(companies)).toEqual([FIRST_ID])
    db.delete(companies).run(); await ask('POST', '/contacts/import', { rows: [{ name: 'Bo', companyName: 'Acme' }], to: { kind: 'nobody' } }); expect(whose(companies)).toEqual([null])
    const cy = createContact({ name: 'Cy', email: 'cy@example.com' }); await ask('POST', '/contacts/import', { rows: [{ name: 'Cy', email: 'cy@example.com', companyName: 'Harbor' }], updateExisting: true, to: { kind: 'nobody' } })
    expect([getContact(cy.id).companyName, whose(companies)]).toEqual(['Harbor', [null, null]])
  })
  it('gives something to you with Ask AI, also when you never gave a name', async () => {
    setAccount({ ownerName: '' })
    const ana = createContact({ name: 'Ana Lee' }), tool = findTool('assign')!, args = { what: 'contacts' as const, ids: [ana.id], to: ['me'] }
    expect([tool.title(args), await runAs({ actor: 'me', by: null, depth: 0 }, () => tool.run(args))]).toEqual(['Give Ana Lee to you', 'Done. You got 1'])
  })
  it('is nobody\'s when an agent adds it by itself, also after your yes, and yours when you started the agent', async () => {
    saveAiSettings({ mode: 'signin', paused: false, monthlyCapUsd: 20, disclosure: '', problem: null })
    useFakeModel(async r => { await r.tools?.find(t => t.name === 'create_task')?.run({ title: 'Look' }); return { text: 'Done.', costUsd: 0, inputTokens: 0, outputTokens: 0 } as never })
    const make = (mode: 'auto' | 'ask') => saveAgent(null, { name: 'Bot', instructions: 'Help.', enabled: true, trigger: { type: 'event', event: 'contact_created' }, tools: [{ name: 'create_task', mode }] }).id, whose = () => db.select().from(tasks).all().map(t => t.assignedId)
    const over = async () => { await eventsSettled(); await vi.waitFor(() => expect(db.select().from(aiRuns).all().map(r => r.status)).not.toContain('running')) }
    const id = make('auto'); await ask('POST', '/contacts', { name: 'Ana' }); await over(); expect(whose()).toEqual([null])
    db.delete(tasks).run(); await ask('POST', `/ai/agents/${id}/run`, {}); await over(); expect(whose()).toEqual([FIRST_ID])
    db.delete(tasks).run(); db.delete(agents).run(); make('ask'); await ask('POST', '/contacts', { name: 'Bo' }); await over()
    await ask('POST', `/ai/approvals/${listApprovals()[0].id}/approve`, {}); await over(); expect(whose()).toEqual([null])
    db.delete(agents).run()
  })
  it('asks whose the people of a list for an automation are, and leaves the ones that were here alone', async () => {
    const here = createContact({ name: 'Ana', email: 'ana@example.com' }), rows = [{ name: 'Ana', email: 'ana@example.com' }, { name: 'Bo', email: 'bo@example.com' }], whose = () => db.select({ n: contacts.firstName, a: contacts.assignedId }).from(contacts).orderBy(contacts.firstName).all().map(c => c.a)
    const into = async (to?: object) => ask('POST', `/workflows/${(await ask('POST', '/workflows', { name: 'Outreach' })).json.id}/people`, { rows, unsure: 'add', ...(to && { to }) })
    await into({ kind: 'nobody' }); expect(whose()).toEqual([null, null])
    db.delete(contacts).where(ne(contacts.id, here.id)).run(); await into(); expect(whose()).toEqual([null, FIRST_ID])
  })
  it('an appointment was your time already, so Google and the guest hear nothing', async () => {
    const a = meet(createContact({ name: 'Ana' }).id); await eventsSettled(); events.length = 0
    await give('appointments', [a.id], FIRST_ID); expect(getAppointment(a.id).assignedId).toBe(FIRST_ID)
    await ask('PATCH', `/appointments/${a.id}`, { assignedId: null }); await eventsSettled()
    expect(getAppointment(a.id).assignedId).toBeNull(); expect(events.filter(e => e.type === 'appointment.updated')).toEqual([])
  })
  it('a file says whose they are, and there are fields for a teammate', async () => {
    const rows = [{ name: 'Ana', email: 'ana@example.com', assignedId: FIRST_ID }, { name: 'Bo', email: 'bo@example.com' }], whose = () => db.select({ n: contacts.firstName, a: contacts.assignedId }).from(contacts).orderBy(contacts.firstName).all().map(c => c.a)
    await ask('POST', '/contacts/import', { rows }); expect(whose()).toEqual([FIRST_ID, FIRST_ID])
    db.delete(contacts).run(); await ask('POST', '/contacts/import', { rows, to: { kind: 'nobody' } }); expect(whose()).toEqual([FIRST_ID, null])
    expect((await ask('POST', '/fields', { object: 'contact', name: 'Account manager', type: 'member', options: [] })).status).toBe(200)
  })
  it('a dashboard says who has how many, also for somebody who never said their name', () => {
    setAccount({ ownerName: '' }); createContact({ name: 'Ana', assignedId: FIRST_ID }); createContact({ name: 'Bo' })
    expect(runQuery({ source: 'contacts', measures: [{ op: 'count' }], groupBy: { field: 'contact.assigned_id' } } as Query, { range: 'all' }).rows.map(r => r.label).sort()).toEqual(['Unassigned', 'You'])
  })
  it('a team that begins changes nothing of it, and takes what was your time for yours', () => {
    const mine = createContact({ name: 'Ana', assignedId: FIRST_ID }), nobodys = createContact({ name: 'Bo' }), deal = createOpportunity({ contactId: nobodys.id, name: 'Site' }), a = meet(nobodys.id); createTask({ title: 'Call' })
    sqlite.exec('savepoint t'); startTeam()
    expect([mine.id, nobodys.id].map(id => getContact(id).assignedId)).toEqual([FIRST_ID, null]); expect(getOpportunity(deal.id).assignedId).toBeNull()
    expect([db.select().from(tasks).get()!.assignedId, getAppointment(a.id).assignedId]).toEqual([FIRST_ID, FIRST_ID])
    sqlite.exec('rollback to t; release t')
  })
})

describe('the card of an opportunity', () => {
  afterEach(() => { document.body.innerHTML = '' })
  const alone = (give = true) => queryClient.setQueryData(ME.queryKey, { id: FIRST_ID, name: 'Robin Park', color: '#2563EB', photoId: null, status: 'active', role: 'owner', sees: 'all', alone: true, team: [], rights: Object.fromEntries(Object.keys(RIGHTS).map(r => [r, r !== 'give' || give])) } as unknown as Me)
  const face = async (deal: Partial<OpportunityView>, give = true) => {
    alone(give)
    const c = createContact({ name: 'Ana' }), stage = { ...listPipelines()[0].stages[0], staleDays: null }, o = { ...createOpportunity({ contactId: c.id, name: 'Site' }), ...deal }, root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(DealCard, { deal: o, ctx: { show: ['contact'], stage, customFields: [], money: String } }))))
    const b = document.querySelector<HTMLElement>('[title]')!, said = [b.title, b.textContent, b.className.includes('opacity-50')]
    await act(async () => root.unmount()); document.body.innerHTML = ''
    return said
  }
  it('shows whose it is, or paler whose the contact is, or an empty face', async () => {
    expect(await face({ assignedId: FIRST_ID })).toEqual(['Robin Park', 'RP', false])
    expect(await face({ contactAssignedId: FIRST_ID })).toEqual(['The contact is assigned to Robin Park, this opportunity to nobody', 'RP', true])
    expect(await face({})).toEqual(['Unassigned', '', true])
    expect(await face({}, false)).toEqual(['Unassigned', 'Unassigned', true])
  })
  it('has the focus on the face again after the key A opened the list and Esc closed it', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); Element.prototype.scrollIntoView = () => {}; vi.stubGlobal('fetch', async () => new Response('[]', { headers: { 'content-type': 'application/json' } }))
    alone(); const root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(AssignFace, { things: { what: 'opportunities', ids: ['o1'], name: 'Site' }, value: null, name: 'card:o1' }))))
    await act(async () => openAssign('card:o1')); expect(document.querySelectorAll('[role=option]')).toHaveLength(1)
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) }); await act(() => new Promise(done => setTimeout(done, 20)))
    expect([document.querySelectorAll('[role=option]').length, document.activeElement!.getAttribute('aria-label')]).toEqual([0, 'Unassigned. Assign'])
    await act(async () => root.unmount()); vi.unstubAllGlobals()
  })
  it('knows whose the contact is', () => {
    const c = createContact({ name: 'Ana', assignedId: FIRST_ID }), o = createOpportunity({ contactId: c.id, name: 'Site', assignedId: null })
    expect([o.assignedId, o.contactAssignedId]).toEqual([null, FIRST_ID])
  })
})
