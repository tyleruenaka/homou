import { and, eq, like } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import { app } from '../server/app.ts'
import { activities, agents, companies, contacts, db, notes, opportunities, settings, sqlite, tasks, workflowPeople, workflowRuns } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { emit, eventsSettled, NO_START, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { createCompany, getCompany } from '../server/services/companies.ts'
import { createContact, getContact } from '../server/services/contacts.ts'
import { createField } from '../server/services/fields.ts'
import { receiveMessage } from '../server/services/messages.ts'
import { createOpportunity, createPipeline, getOpportunity, listPipelines, releaseMoves, tellMoves, updateOpportunity } from '../server/services/opportunities.ts'
import { addTag, resolveTag } from '../server/services/tags.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { tick, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import { enroll } from './enroll.ts'

const events: CrmEvent[] = []
beforeAll(() => {
  seed(); onEvent(onCrmEvent); onEvent(e => { events.push(e) })
  createField({ object: 'contact', name: 'Tier', type: 'select', options: ['Gold', 'Silver'] })
  createField({ object: 'company', name: 'Renewal', type: 'date' })
  createField({ object: 'opportunity', name: 'Seats', type: 'number' })
})
beforeEach(async () => { await eventsSettled(); events.length = 0 })
const post = async (path: string, body: unknown) => { const r = await app.request(`http://localhost:4747/api${path}`, { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }, { door: 'home' }); return { status: r.status, json: await r.json() as any } }
const patch = async (path: string, body: unknown) => (await app.request(`http://localhost:4747/api${path}`, { method: 'PATCH', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }, { door: 'home' })).status
const lines = (on: 'contactId' | 'companyId' | 'opportunityId', id: string) => db.select().from(activities).where(eq(activities[on], id)).all().map(a => a.type)

describe('one field on many', () => {
  it('changes contacts, leaves out who has it or is gone, and Undo gives each their own back', async () => {
    const [ana, bo, cy, gone] = [createContact({ name: 'Ana', city: 'Reno', custom: { tier: 'Gold' } }), createContact({ name: 'Bo' }), createContact({ name: 'Cy', city: 'Oakland', custom: { tier: 'Silver', text_consent: 'all' } }), createContact({ name: 'Gone' })]
    deleteContacts([gone.id])
    const ids = [ana.id, bo.id, cy.id, gone.id, ana.id], city = (await post('/contacts/many', { ids, values: { 'contact.city': ' Oakland ' } })).json.was
    expect(city).toEqual([{ id: ana.id, city: 'Reno' }, { id: bo.id, city: null }])
    const tier = (await post('/contacts/many', { ids, values: { 'contact.tier': 'silver' } })).json.was
    expect([ana, bo, cy].map(c => [getContact(c.id).city, getContact(c.id).custom.tier])).toEqual([['Oakland', 'Silver'], ['Oakland', 'Silver'], ['Oakland', 'Silver']])
    const emptied = (await post('/contacts/many', { ids, values: { 'contact.city': null } })).json.was
    expect(getContact(cy.id).city).toBeNull()
    for (const changes of [emptied, tier, city]) expect((await post('/contacts/many', { changes })).status).toBe(200)
    expect([ana, bo, cy].map(c => [getContact(c.id).city, getContact(c.id).custom])).toEqual([['Reno', { tier: 'Gold' }], [null, {}], ['Oakland', { tier: 'Silver', text_consent: 'all' }]])
    expect(lines('contactId', ana.id)).toEqual(['contact_created'])
  })
  it('puts them all with one company, also with one of two that share a name', async () => {
    const a = createContact({ name: 'A', companyName: 'Before' }), b = createContact({ name: 'B' }), [, second] = [createCompany({ name: 'Twin' }), createCompany({ name: 'Twin' })]
    const { was } = (await post('/contacts/many', { ids: [a.id, b.id], values: { 'contact.company_id': second.id } })).json
    expect([a, b].map(c => getContact(c.id).companyId)).toEqual([second.id, second.id])
    await post('/contacts/many', { ids: [a.id, b.id], values: { 'contact.company_name': 'Brand new' } })
    expect(getContact(a.id).companyId).toBe(getContact(b.id).companyId)
    await post('/contacts/many', { changes: was })
    expect([a, b].map(c => getContact(c.id).companyName)).toEqual(['Before', null])
    expect((await post('/contacts/many', { ids: [a.id], values: { 'contact.company_id': 'nobody' } })).status).toBe(404)
  })
  it('changes nobody when the value is wrong, or the field is not for many', async () => {
    const a = createContact({ name: 'A', email: 'a@example.com' }), o = createOpportunity({ name: 'O' }), no = async (what: string, id: string, values: object) => (await post(`/${what}/many`, { ids: [id], values })).status
    for (const values of [{ 'contact.tier': 'Bronze' }, { 'contact.type': null }, { 'contact.email': 'b@example.com' }, { 'contact.name': 'B' }, { 'contact.text_consent': 'all' }, { 'company.city': 'Reno' }, { 'contact.city': 'Reno', 'contact.date_of_birth': 'someday' }, {}]) expect([values, await no('contacts', a.id, values)]).toEqual([values, 400])
    for (const values of [{ 'opportunity.status': '' }, { 'opportunity.value': 'lots' }, { 'opportunity.value': -5 }, { 'opportunity.created_at': 1 }]) expect(await no('opportunities', o.id, values)).toBe(400)
    await post('/contacts/many', { changes: [{ id: a.id, city: 'Reno', email: 'b@example.com', dnd: { all: true }, custom: { text_consent: 'all', gone: 'x' } }] })
    const { city, email, dnd, custom } = getContact(a.id)
    expect({ city, email, dnd, custom }).toEqual({ city: 'Reno', email: 'a@example.com', dnd: {}, custom: {} })
  })
  it('refuses what changing one alone would refuse too', async () => {
    const a = createContact({ name: 'A', city: 'Reno' }), o = createOpportunity({ name: 'O', valueCents: 500 }), long = 'x'.repeat(501), no = async (what: string, id: string, values: object) => (await post(`/${what}/many`, { ids: [id], values })).status
    for (const path of ['contact.city', 'contact.company_name']) expect(await no('contacts', a.id, { [path]: long })).toBe(400)
    for (const values of [{ 'opportunity.value': '1e999' }, { 'opportunity.expected_close_at': '1799-01-01' }]) expect(await no('opportunities', o.id, values)).toBe(400)
    expect([getContact(a.id).city, getContact(a.id).companyId, getOpportunity(o.id).valueCents]).toEqual(['Reno', null, 500])
    expect(db.select().from(companies).all().filter(c => c.name === long)).toEqual([])
  })
  it('changes companies and opportunities the same way', async () => {
    const [x, y] = [createCompany({ name: 'X', industry: 'Law' }), createCompany({ name: 'Y' })], [o, p] = [createOpportunity({ name: 'O', valueCents: 500 }), createOpportunity({ name: 'P' })]
    const c = [(await post('/companies/many', { ids: [x.id, y.id], values: { 'company.industry': 'Health' } })).json.was, (await post('/companies/many', { ids: [x.id, y.id], values: { 'company.renewal': '2027-03-04' } })).json.was]
    expect([x, y].map(r => [getCompany(r.id).industry, getCompany(r.id).custom.renewal])).toEqual([['Health', '2027-03-04'], ['Health', '2027-03-04']])
    const d = [(await post('/opportunities/many', { ids: [o.id, p.id], values: { 'opportunity.value': '$1,200' } })).json.was, (await post('/opportunities/many', { ids: [o.id, p.id], values: { 'opportunity.seats': '7' } })).json.was]
    expect([o, p].map(r => [getOpportunity(r.id).valueCents, getOpportunity(r.id).custom.seats])).toEqual([[120_000, 7], [120_000, 7]])
    for (const changes of c.toReversed()) await post('/companies/many', { changes })
    for (const changes of d.toReversed()) await post('/opportunities/many', { changes })
    expect([getCompany(x.id).industry, getCompany(y.id).industry, getCompany(x.id).custom]).toEqual(['Law', null, {}])
    expect([getOpportunity(o.id).valueCents, getOpportunity(p.id).valueCents, getOpportunity(o.id).custom.seats ?? null]).toEqual([500, 0, null])
    expect([lines('companyId', x.id), lines('opportunityId', o.id)]).toEqual([['company_created'], ['opportunity_created']])
  })
})

describe('automations and a change to many', () => {
  const stages = () => listPipelines()[0].stages.map(s => s.id), runs = (id: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)).all()
  const flow = (name: string, type: string, config: object, steps: any[] = [{ id: 'n', type: 'add_note', config: { body: 'Heard' } }]) => publish(createWorkflow({ name, graph: { triggers: [{ id: 't', type, config }], steps }, settings: { allowReentry: true, stopOnResponse: false, window: null } }).id).id
  const settle = async (ms = 0) => { await new Promise(resolve => setTimeout(resolve, ms)); await eventsSettled(); await workflowsSettled() }
  const told = () => events.filter(e => /_changed$/.test(e.type)).map(e => [e.data.from, e.data.to, e.depth])
  afterEach(() => { undoWindow.ms = 0 })

  it('starts them only when asked to, and says before which ones', async () => {
    const city = flow('City', 'contact_changed', { fields: ['contact.city'] }), any = flow('Anything', 'contact_changed', {}), other = flow('Source', 'contact_changed', { fields: ['contact.source'] }), ids = [createContact({ name: 'A' }).id, createContact({ name: 'B' }).id]
    const starts = async (values: object) => (await post('/contacts/many/check', { ids: [], values })).json.starts.map((s: any) => s.name).sort()
    expect([await starts({ 'contact.city': null }), await starts({ 'contact.source': null })]).toEqual([['Anything', 'City'], ['Anything', 'Source']])
    const { was } = (await post('/contacts/many', { ids, values: { 'contact.city': 'Reno' } })).json
    await settle()
    expect([city, any, other].map(id => runs(id).length)).toEqual([0, 0, 0])
    await post('/contacts/many', { ids, values: { 'contact.city': 'Fresno' }, automations: true })
    await settle()
    expect([city, any, other].map(id => runs(id).length)).toEqual([2, 2, 0])
    await post('/contacts/many', { changes: was })
    await settle()
    expect(runs(city).length).toBe(2)
  })
  it('names what listens for a move by where it comes from and goes to, agents too', async () => {
    const s = stages(), [o] = [createOpportunity({ name: 'O', stageId: s[0] })]
    flow('To the third', 'stage_changed', { stageId: s[2] }); flow('Second to third', 'stage_changed', { stageId: s[2], fromStageId: s[1] }); flow('Won', 'status_changed', { status: 'won' })
    db.insert(agents).values({ name: 'Closer', instructions: 'Help', enabled: true, trigger: { type: 'event', event: 'status_changed' } } as typeof agents.$inferInsert).run()
    const starts = async (values: object) => (await post('/opportunities/many/check', { ids: [o.id], values })).json.starts.map((x: any) => x.name).sort()
    expect([await starts({ 'opportunity.stage_id': s[2] }), await starts({ 'opportunity.stage_id': s[0] }), await starts({ 'opportunity.status': 'won' }), await starts({ 'opportunity.status': 'open' }), await starts({ 'opportunity.value': 5 })]).toEqual([['To the third'], [], ['Closer', 'Won'], [], []])
    db.delete(agents).run()
  })
  it('never tells them of a move that was taken back, and puts the place and the reason back', async () => {
    undoWindow.ms = 60
    const s = stages(), a = createOpportunity({ name: 'A', stageId: s[0] }), b = createOpportunity({ name: 'B', stageId: s[1] }), ids = [a.id, b.id]
    updateOpportunity(b.id, { status: 'lost', lostReason: 'Price' }); await settle(100); events.length = 0
    const moved = (await post('/opportunities/many', { ids, values: { 'opportunity.stage_id': s[2] }, automations: true })).json.was, won = (await post('/opportunities/many', { ids, values: { 'opportunity.status': 'won' }, automations: true })).json.was
    expect([getOpportunity(b.id).status, getOpportunity(b.id).lostReason, getOpportunity(b.id).stageId]).toEqual(['won', null, s[2]])
    events.length = 0
    await post('/opportunities/many', { changes: won }); await post('/opportunities/many', { changes: moved })
    await settle(120)
    expect(told()).toEqual([])
    expect([a, b].map(o => { const { stageId, position, status, lostReason } = getOpportunity(o.id); return { stageId, position, status, lostReason } })).toEqual([{ stageId: s[0], position: a.position, status: 'open', lostReason: null }, { stageId: s[1], position: b.position, status: 'lost', lostReason: 'Price' }])
  })
  it('says so also when the few seconds are over, and tells of an earlier move by hand', async () => {
    undoWindow.ms = 40
    const s = stages(), a = createOpportunity({ name: 'A', stageId: s[0] })
    updateOpportunity(a.id, { stageId: s[1] })
    await post('/opportunities/many', { ids: [a.id], values: { 'opportunity.stage_id': s[2] } })
    await settle(90)
    expect(told()).toEqual([[s[0], s[1], 0], [s[1], s[2], 98]])
  })
  it('makes room between the places of a stage once at the end, however many come back', async () => {
    const s = createPipeline({ name: 'Room', stages: ['One', 'Two', 'Three'].map(name => ({ name })) }).stages.map(x => x.id), ids = Array.from({ length: 60 }, (_, i) => createOpportunity({ name: `Room ${i}`, stageId: s[0], position: i + 1 }).id), late = createOpportunity({ name: 'Late', stageId: s[2] })
    const { was } = (await post('/opportunities/many', { ids, values: { 'opportunity.stage_id': s[1] } })).json
    updateOpportunity(late.id, { stageId: s[0] })
    sqlite.exec('create temp table placed (id text); create temp trigger placed after update of position on main.opportunities begin insert into placed values (new.id); end')
    await post('/opportunities/many', { changes: was })
    const placed = sqlite.prepare('select count(*) from placed').pluck().get()
    sqlite.exec('drop trigger temp.placed; drop table temp.placed')
    const there = db.select({ id: opportunities.id, position: opportunities.position }).from(opportunities).where(eq(opportunities.stageId, s[0])).orderBy(opportunities.position).all()
    expect([placed, there.map(o => o.position), there.map(o => o.id).filter(id => id !== late.id)]).toEqual([121, Array.from({ length: 61 }, (_, i) => i + 1), ids])
  })
  it('counts the seconds of Undo from the end of the whole edit, however long it takes', async () => {
    const s = stages(), ids = Array.from({ length: 900 }, (_, i) => createOpportunity({ name: `Many ${i}`, stageId: s[0] }).id), held = () => db.select().from(settings).where(like(settings.key, 'held_moves%')).all().length
    await settle(); events.length = 0; undoWindow.ms = 200
    const { was } = (await post('/opportunities/many', { ids, values: { 'opportunity.stage_id': s[2] }, automations: true })).json
    await settle(20)
    expect([was.length, told().length, held()]).toEqual([900, 0, 900])
    const back = post('/opportunities/many', { changes: was })
    while (getOpportunity(ids[0]).stageId !== s[0]) await new Promise(resolve => setImmediate(resolve))
    expect(getOpportunity(ids[899]).stageId).toBe(s[2])
    releaseMoves(); tellMoves()
    await back; await settle(400)
    expect([told(), held(), new Set(ids.map(id => getOpportunity(id).stageId))]).toEqual([[], 0, new Set([s[0]])])
  })
  it('tells of all of them once the seconds are over, also when the program ended before', async () => {
    const s = stages(), ids = Array.from({ length: 450 }, (_, i) => createOpportunity({ name: `More ${i}`, stageId: s[0] }).id), move = (to: string) => post('/opportunities/many', { ids, values: { 'opportunity.stage_id': to }, automations: true })
    await settle(); events.length = 0; undoWindow.ms = 60
    await move(s[1]); await vi.waitFor(() => expect(told()).toHaveLength(450), 5_000); await settle(50)
    expect([told().length, new Set(told().map(String))]).toEqual([450, new Set([String([s[0], s[1], 0])])])
    undoWindow.ms = 60_000; await move(s[2])
    const written = db.select().from(settings).where(like(settings.key, 'held_moves%')).all()
    releaseMoves(); await settle(); events.length = 0
    db.insert(settings).values(written).run(); tellMoves(); await settle()
    expect([told().length, new Set(told().map(String))]).toEqual([450, new Set([String([s[1], s[2], 0])])])
    tellMoves(); await settle()
    expect(told()).toHaveLength(450)
  })
  it('brings the closing date and the days in the stage back, also when the seconds are over, and only the real ones', async () => {
    const s = stages(), [a, b] = [createOpportunity({ name: 'A', stageId: s[0], status: 'won' }), createOpportunity({ name: 'B', stageId: s[0], status: 'won' })], ids = [a.id, b.id], dates = (id: string) => { const o = getOpportunity(id); return [o.closedAt, o.stageChangedAt] }
    const old = (id: string, closedAt: number, stageChangedAt: number) => db.update(opportunities).set({ closedAt, stageChangedAt }).where(eq(opportunities.id, id)).run(), change = async (path: string, value: string) => (await post('/opportunities/many', { ids, values: { [path]: value } })).json.was
    old(a.id, 1_000, 2_000); old(b.id, 3_000, 4_000)
    const lost = await change('opportunity.status', 'lost'), moved = await change('opportunity.stage_id', s[1])
    expect(dates(a.id).every(at => at! > 10_000)).toBe(true)
    await post('/opportunities/many', { changes: moved }); await post('/opportunities/many', { changes: lost })
    expect(ids.map(dates)).toEqual([[1_000, 2_000], [3_000, 4_000]])
    const [again, other] = await change('opportunity.status', 'lost')
    await post('/opportunities/many', { changes: [{ ...other, id: a.id }, { ...again, id: b.id, dates: 'made up', closedAt: 5, stageChangedAt: 5 }] })
    for (const id of ids) expect(dates(id)[0]).toBeGreaterThan(10_000)
    expect(await patch(`/opportunities/${a.id}`, { status: 'lost', closedAt: 5, stageChangedAt: 5 })).toBe(200)
    expect(dates(a.id).includes(5)).toBe(false)
    for (const path of ['opportunity.closed_at', 'opportunity.stage_changed_at']) expect((await post('/opportunities/many', { ids, values: { [path]: 5 } })).status).toBe(400)
  })
  it('is over at the goal for whoever is in one, and only goes on when it is ticked', async () => {
    const s = stages(), wait = { id: 'w', type: 'wait', config: { mode: 'duration', duration: { amount: 5, unit: 'days' } } }, after = { id: 'n', type: 'add_note', config: { body: 'Thanks' } }, goal = (config: object) => [wait, { id: 'g', type: 'goal', config: { otherwise: 'wait', ...config } }, after]
    const won = flow('Won follow up', 'manual', {}, goal({ event: 'won' })), third = flow('Third stage', 'manual', {}, goal({ event: 'stage', stageId: s[2] })), own = flow('Own deal', 'opportunity_created', {}, goal({ event: 'won' }))
    const people = ['Ana', 'Bo', 'Cy'].map(name => { const c = createContact({ name }), o = createOpportunity({ name, contactId: c.id, stageId: s[0] }); for (const id of [won, third]) enroll(id, { contactId: c.id, opportunityId: o.id }); return { c: c.id, o: o.id } }), said = (id: string) => db.select().from(notes).where(eq(notes.contactId, id)).all().filter(n => n.body === 'Thanks').length
    await settle()
    const more = createOpportunity({ name: 'Another', contactId: people[0].c, stageId: s[0] }); await settle()
    const [ana, bo, cy] = people, check = async (ids: string[], values: object) => (await post('/opportunities/many/check', { ids, values })).json
    const names = (r: any) => ({ starts: r.starts.map((x: any) => x.name).filter((n: string) => ['Won follow up', 'Third stage', 'Own deal'].includes(n)), goals: r.goals.map((x: any) => [x.name, x.people]).sort() })
    expect(names(await check([ana.o, bo.o, cy.o], { 'opportunity.status': 'won' }))).toEqual({ starts: [], goals: [['Own deal', 3], ['Won follow up', 3]] })
    expect(names(await check([ana.o, bo.o], { 'opportunity.stage_id': s[2] })).goals).toEqual([['Third stage', 2]])
    expect(names(await check([ana.o], { 'opportunity.status': 'lost' })).goals).toEqual([])
    await post('/opportunities/many', { ids: [ana.o, bo.o], values: { 'opportunity.status': 'won' } }); await settle()
    const of = (id: string, contactId: string) => runs(id).filter(r => r.contactId === contactId)
    for (const p of [ana, bo]) expect([of(won, p.c)[0], said(p.c)]).toMatchObject([{ status: 'completed', outcome: 'stopped', reason: expect.stringMatching(/goal.*several at once/i) }, 0])
    expect(of(own, ana.c).map(r => [r.opportunityId === more.id, r.status])).toEqual(expect.arrayContaining([[false, 'completed'], [true, 'waiting']]))
    expect([ana, cy].map(p => of(third, p.c)[0].status)).toEqual(['waiting', 'waiting'])
    await post('/opportunities/many', { ids: [cy.o], values: { 'opportunity.status': 'won' }, automations: true }); await settle()
    expect([of(won, cy.c)[0], said(cy.c)]).toMatchObject([{ status: 'completed', outcome: null, reason: null }, 2])
    updateOpportunity(bo.o, { stageId: s[2] }); await settle()
    expect([of(third, bo.c)[0], said(bo.c)]).toMatchObject([{ status: 'completed', reason: null }, 1])
  })
  it('keeps what was not ticked quiet when a record of it is also moved by hand, and the other way round', async () => {
    const s = stages(), of = (id: string) => events.filter(e => /_changed$/.test(e.type) && e.opportunityId === id).map(e => [e.data.from, e.data.to, e.depth]), many = async (ids: string[], values: object, automations = false) => (await post('/opportunities/many', { ids, values, automations })).json.was
    const [a, b, c, d] = ['A', 'B', 'C', 'D'].map(name => createOpportunity({ name, stageId: s[0] }).id)
    await settle(); events.length = 0; undoWindow.ms = 60
    await many([a], { 'opportunity.status': 'won' }); updateOpportunity(a, { stageId: s[1] })
    await many([b], { 'opportunity.stage_id': s[1] }); updateOpportunity(b, { stageId: s[2] }); updateOpportunity(b, { stageId: s[1] })
    await many([c], { 'opportunity.stage_id': s[1] }); updateOpportunity(c, { stageId: s[2] })
    const moved = await many([d], { 'opportunity.stage_id': s[1] }, true), won = await many([d], { 'opportunity.status': 'won' })
    await post('/opportunities/many', { changes: won }); await post('/opportunities/many', { changes: moved })
    await settle(150)
    expect([a, b, c, d].map(of)).toEqual([[[s[0], s[1], 0], ['open', 'won', NO_START]], [[s[0], s[1], NO_START]], [[s[0], s[2], 0]], []])
  })
  it('tells of a move by hand that comes in the middle of a quiet change', async () => {
    const s = stages(), ids = Array.from({ length: 450 }, (_, i) => createOpportunity({ name: `Late ${i}`, stageId: s[0] }).id), last = ids.at(-1)!
    await settle(); events.length = 0; undoWindow.ms = 600
    const going = post('/opportunities/many', { ids, values: { 'opportunity.stage_id': s[2] } })
    while (getOpportunity(ids[0]).stageId !== s[2]) await new Promise(resolve => setImmediate(resolve))
    updateOpportunity(last, { stageId: s[1] })
    await going; await vi.waitFor(() => expect(told()).toHaveLength(451), 20_000)
    expect(events.filter(e => e.type === 'opportunity.stage_changed' && e.opportunityId === last).map(e => [e.data.from, e.data.to, e.depth])).toEqual([[s[0], s[1], 0], [s[1], s[2], NO_START]])
    expect(told().filter(t => t[2] === 0)).toHaveLength(1)
  })
  it('takes the locked dates only for the stage and the status they belong to', async () => {
    const s = stages(), [a, b] = [createOpportunity({ name: 'A', stageId: s[0], status: 'lost' }).id, createOpportunity({ name: 'B', stageId: s[0] }).id]
    db.update(opportunities).set({ closedAt: 1_000, stageChangedAt: 2_000 }).where(eq(opportunities.id, a)).run()
    const [wasA] = (await post('/opportunities/many', { ids: [a], values: { 'opportunity.status': 'open' } })).json.was, [wasB] = (await post('/opportunities/many', { ids: [b], values: { 'opportunity.status': 'lost' } })).json.was
    await post('/opportunities/many', { changes: [{ id: a, status: 'won', stageId: s[1], dates: wasA.dates }, { id: b, status: 'won', dates: wasB.dates }] })
    for (const id of [a, b]) expect(getOpportunity(id).closedAt).toBeGreaterThan(10_000)
    expect(getOpportunity(a).stageChangedAt).toBeGreaterThan(10_000)
  })
  it('takes the locked dates only for a few minutes', async () => {
    const o = createOpportunity({ name: 'O' }).id, change = async (body: object) => (await post('/opportunities/many', body)).json.was
    await change({ ids: [o], values: { 'opportunity.status': 'won' } })
    db.update(opportunities).set({ closedAt: 1_000 }).where(eq(opportunities.id, o)).run()
    const was = await change({ ids: [o], values: { 'opportunity.status': 'open' } })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 })
    try { await change({ changes: was }) } finally { vi.useRealTimers() }
    expect(getOpportunity(o)).toMatchObject({ status: 'won', closedAt: expect.toSatisfy((at: number) => at > 10_000) })
  })
  it('lets nobody go on by a move that can still be taken back', async () => {
    const s = stages(), days = { amount: 5, unit: 'days' }, after = { id: 'n', type: 'add_note', config: { body: 'Thanks' } }, said = (id: string) => db.select().from(notes).where(eq(notes.contactId, id)).all().filter(n => n.body === 'Thanks').length
    const goal = flow('Arrives just then', 'manual', {}, [{ id: 'w', type: 'wait', config: { mode: 'duration', duration: days } }, { id: 'g', type: 'goal', config: { event: 'won', otherwise: 'wait' } }, after])
    const until = flow('Until won', 'opportunity_created', {}, [{ id: 'u', type: 'wait_until', config: { filters: { match: 'all', conditions: [{ field: 'opportunity.status', op: 'is', value: 'won' }] }, timeout: days }, branches: [{ id: 'met', name: 'Yes', steps: [after] }, { id: 'timeout', name: 'No', steps: [] }] }])
    const c = createContact({ name: 'Ana' }).id, o = createOpportunity({ name: 'Ana', contactId: c, stageId: s[0] }).id
    enroll(goal, { contactId: c }); await settle()
    const won = async (automations?: boolean) => (await post('/opportunities/many', { ids: [o], values: { 'opportunity.status': 'won' }, automations })).json.was, run = (id: string) => runs(id)[0]
    expect([goal, until].map(id => run(id).status)).toEqual(['waiting', 'waiting'])
    undoWindow.ms = 300
    const was = await won(true)
    const { vars } = run(goal)
    db.update(workflowRuns).set({ resumeAt: 1, vars: { ...vars, state: { ...(vars as any).state, from: 1, until: 1 } } }).where(eq(workflowRuns.id, run(goal).id)).run()
    tick(Date.now() + 120_000); await settle()
    await post('/opportunities/many', { changes: was }); await settle(500)
    expect([run(goal), run(until)].map(r => r.status)).toEqual(['waiting', 'waiting'])
    expect(said(c)).toBe(0)
    tick(Date.now() + 240_000); await settle()
    expect([run(goal).stepId, run(goal).status, said(c)]).toEqual(['g', 'waiting', 0])
    await won(); tick(Date.now() + 360_000); await settle(500)
    expect(run(goal)).toMatchObject({ status: 'completed', outcome: 'stopped' })
  })
  it('does not forget what somebody wrote while their opportunity can still be taken back', async () => {
    const id = flow('Until yes', 'opportunity_created', {}, [{ id: 'u', type: 'wait_until', config: { filters: { match: 'all', conditions: [{ field: 'message.body', op: 'contains', value: 'yes' }] }, timeout: { amount: 5, unit: 'days' } }, branches: [{ id: 'met', name: 'Yes', steps: [] }, { id: 'timeout', name: 'No', steps: [] }] }])
    const c = createContact({ name: 'Bo', phone: '+14155550177' }), o = createOpportunity({ name: 'Bo', contactId: c.id }).id
    await settle(); undoWindow.ms = 100
    await post('/opportunities/many', { ids: [o], values: { 'opportunity.status': 'lost' } })
    receiveMessage({ channel: 'sms', from: c.phone!, body: 'Oh yes', provider: 'practice', providerId: crypto.randomUUID() })
    await settle(20)
    expect(runs(id)[0].status).toBe('waiting')
    await settle(200); tick(Date.now() + 480_000); await settle()
    expect(runs(id)[0]).toMatchObject({ status: 'completed', vars: { messageId: expect.any(String) } })
  })
  it('ends at a wait that comes true by it, says before for how many, and Undo lets them go on', async () => {
    const after = { id: 'n', type: 'add_note', config: { body: 'Welcome aboard' } }, until = (name: string, field: string, op: string, value: unknown, from = 'contact_created') => flow(name, from, {}, [{ id: 'u', type: 'wait_until', config: { filters: { match: 'all', conditions: [{ field, op, value }] }, timeout: { amount: 5, unit: 'days' } }, branches: [{ id: 'met', name: 'Yes', steps: [after] }, { id: 'timeout', name: 'No', steps: [] }] }])
    const typed = until('Is a customer', 'contact.type', 'includes_any', ['customer']), firm = until('Is in health', 'company.industry', 'is', 'Health'), won = until('Has won', 'opportunity.status', 'includes_any', ['won'], 'opportunity_created')
    const co = createCompany({ name: 'Harbor' }).id, people = ['Ana', 'Bo', 'Cy'].map(name => createContact({ name, companyId: co }).id), deals = people.map(contactId => createOpportunity({ name: 'Deal', contactId }).id), said = () => db.select().from(notes).all().filter(n => n.body === 'Welcome aboard').length
    await settle()
    const states = (id: string) => runs(id).map(r => r.status), check = async (what: string, ids: string[], values: object) => (await post(`/${what}/many/check`, { ids, values })).json.waits.filter((w: any) => [typed, firm, won].includes(w.id)).map((w: any) => [w.name, w.people]), minute = async (n: number) => { tick(Date.now() + n * 120_000); await settle() }
    expect([await check('contacts', people.slice(0, 2), { 'contact.type': null }), await check('contacts', people, { 'contact.city': null }), await check('companies', [co], { 'company.industry': null }), await check('opportunities', deals, { 'opportunity.status': 'won' })]).toEqual([[['Is a customer', 2]], [], [['Is in health', 3]], [['Has won', 3]]])
    const { was, undo } = (await post('/contacts/many', { ids: people.slice(0, 2), values: { 'contact.type': 'customer' } })).json
    await settle(); await minute(1)
    expect([states(typed), said()]).toEqual([['removed', 'removed', 'waiting'], 0])
    expect(runs(typed)[0]).toMatchObject({ outcome: 'stopped', reason: expect.stringMatching(/several at once/) })
    await post('/contacts/many', { ids: people, values: { 'contact.city': 'Reno' } }).then(r => post('/contacts/many', { changes: r.json.was, undo: r.json.undo })); await settle()
    expect(states(typed)).toEqual(['removed', 'removed', 'waiting'])
    await post('/contacts/many', { changes: was, undo }); await settle(); await minute(2)
    expect([states(typed), said()]).toEqual([['waiting', 'waiting', 'waiting'], 0])
    await post('/companies/many', { ids: [co], values: { 'company.industry': 'Health' } }); await minute(3)
    expect([states(firm), said()]).toEqual([['removed', 'removed', 'removed'], 0])
    undoWindow.ms = 60
    await post('/opportunities/many', { ids: deals, values: { 'opportunity.status': 'won' } }); await settle(200); await minute(4)
    expect([states(won), said()]).toEqual([['removed', 'removed', 'removed'], 0])
    await post('/contacts/many', { ids: people, values: { 'contact.type': 'customer' }, automations: true }); await settle()
    expect([states(typed), said()]).toEqual([['completed', 'completed', 'completed'], 3])
  })
  it('ends nobody too few and nobody too many, whatever they wait for and whoever does the work', async () => {
    const until = (name: string, conditions: object[], from = 'contact_created') => flow(name, from, {}, [{ id: 'u', type: 'wait_until', config: { filters: { match: 'all', conditions }, timeout: { amount: 5, unit: 'days' } }, branches: [{ id: 'met', name: 'Yes', steps: [{ id: 'n', type: 'create_task', config: { title: 'Went on' } }] }, { id: 'timeout', name: 'No', steps: [] }] }])
    const is = (field: string, value: unknown, op = 'is') => ({ field, op, value }), s = stages(), other = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].filter((_, i) => i !== new Date().getDay() && i !== (new Date().getDay() + 1) % 7 && i !== (new Date().getDay() + 6) % 7)
    const change = async (what: string, ids: string[], values: object) => (await post(`/${what}/many`, { ids, values })).json, undo = async (what: string, { was, undo }: any) => { await post(`/${what}/many`, { changes: was, undo }); await settle() }
    const typed = until('Customer only', [is('contact.type', ['customer'], 'includes_any')]), fair = until('Fair by day', [is('contact.source', 'Fair'), is('right_now.weekday', other, 'includes_any')]), health = until('Company of the deal', [is('company.industry', 'Health')], 'opportunity_created'), big = until('Big in the second stage', [is('opportunity.stage_id', [s[1]], 'includes_any'), is('opportunity.value', 500, 'gte')], 'opportunity_created')
    const state = (id: string) => runs(id).map(r => r.status), tasksOf = () => db.select().from(tasks).all().filter(t => t.title === 'Went on').length
    const di = createContact({ name: 'Di' }).id, co = createCompany({ name: 'Harbor' }).id; await settle()
    const alone = createOpportunity({ name: 'Nobody yet', stageId: s[0] }).id, theirs = createOpportunity({ name: 'Theirs', companyId: co, contactId: di, stageId: s[0] }).id; await settle()
    undoWindow.ms = 6_000
    await change('opportunities', [alone], { 'opportunity.stage_id': s[1] }); await change('opportunities', [alone], { 'opportunity.value': '900' })
    expect(runs(big).find(r => r.opportunityId === alone)!.status).toBe('removed')
    await change('companies', [co], { 'company.industry': 'Health' })
    expect(runs(health).find(r => r.opportunityId === theirs)!.status).toBe('removed')
    await change('contacts', [di], { 'contact.source': 'Fair' }); expect(state(fair)).toEqual(['removed'])
    const first = await change('contacts', [di], { 'contact.type': 'customer' }); await undo('contacts', first)
    expect(runs(typed)[0]).toMatchObject({ status: 'waiting', waitFor: { type: 'conditions' }, resumeAt: expect.toSatisfy((at: number) => at > Date.now() + 86_400_000) })
    await change('contacts', [di], { 'contact.type': 'customer' }); expect(state(typed)).toEqual(['removed'])
    await patch(`/contacts/${di}`, { type: 'other' }); await settle(); await new Promise(r => setTimeout(r, 5))
    await undo('contacts', await change('contacts', [di], { 'contact.city': 'Reno' })); expect(state(typed)).toEqual(['removed'])
    const ed = createContact({ name: 'Ed' }).id; await settle()
    db.update(contacts).set({ type: 'customer' }).where(eq(contacts.id, ed)).run()
    runAs({ actor: 'me', depth: NO_START }, () => emit('contact.updated', { contactId: ed, data: { fields: ['contact.type'] } })); await settle(); tick(Date.now() + 900_000); await settle()
    expect([state(typed), tasksOf()]).toEqual([['removed', 'removed'], 0])
  })
  it('puts whoever left a list as a customer back on it with Undo, also who had not started', async () => {
    const list = createWorkflow({ name: 'Cold emails', graph: { triggers: [], steps: [{ id: 'w', type: 'wait', config: { mode: 'duration', duration: { amount: 5, unit: 'days' } } }] }, settings: { allowReentry: false, sending: { ...DEFAULT_SENDING, timezone: 'UTC' } } as any }).id
    publish(list)
    const [ana, bo, cy] = ['Ana', 'Bo', 'Cy'].map(name => createContact({ name, type: 'cold' }).id), person = (id: string) => db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, list), eq(workflowPeople.contactId, id))).get()!
    enroll(list, { contactId: ana }); await settle()
    db.insert(workflowPeople).values([{ workflowId: list, contactId: bo, startAt: Date.now() + 9e8 }, { workflowId: list, contactId: cy, leftOut: 'Became a customer' }]).run()
    const { was, undo } = (await post('/contacts/many', { ids: [ana, bo, cy], values: { 'contact.type': 'customer' } })).json; await settle()
    expect([runs(list)[0].reason, person(bo).leftOut]).toEqual(['Became a customer', 'Became a customer'])
    await post('/contacts/many', { changes: was, undo }); await settle()
    expect([runs(list)[0].status, person(bo).leftOut, person(cy).leftOut]).toEqual(['waiting', null, 'Became a customer'])
  })
  it('ends there for any kind of goal and record', async () => {
    const c = createContact({ name: 'Tagged' }), tag = resolveTag('VIP'), id = flow('Tag goal', 'manual', {}, [{ id: 'w', type: 'wait', config: { mode: 'duration', duration: { amount: 5, unit: 'days' } } }, { id: 'g', type: 'goal', config: { event: 'tag', tagIds: [tag.id], otherwise: 'wait' } }, { id: 'n', type: 'add_note', config: { body: 'Thanks' } }])
    enroll(id, { contactId: c.id }); await settle()
    runAs({ actor: 'me', depth: NO_START }, () => addTag(c.id, tag.id)); await settle()
    expect([runs(id)[0], db.select().from(notes).where(eq(notes.contactId, c.id)).all()]).toMatchObject([{ status: 'completed', outcome: 'stopped' }, []])
  })
})
