import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import '../server/ai/all-tools.ts'
import { lookAt } from '../server/ai/screen.ts'
import { app } from '../server/app.ts'
import { companies, contacts, db, opportunities, pipelines, projects, segments, settings } from '../server/db/index.ts'
import { onTopics, runAs } from '../server/lib/bus.ts'
import { createCompany, getCompany } from '../server/services/companies.ts'
import { importContacts } from '../server/services/contact-bulk.ts'
import { createContact, getContact, mergeContacts, updateContact } from '../server/services/contacts.ts'
import { saveSmartList } from '../server/services/lists.ts'
import { createOpportunity, createPipeline, getOpportunity, getPipeline, updateOpportunity } from '../server/services/opportunities.ts'
import { asSelected, createProject } from '../server/services/projects.ts'
import { createSegment } from '../server/services/segments.ts'
import { createToken } from '../server/services/tokens.ts'
import { createWorkflow } from '../server/workflows/store.ts'
import { FIRST_ID, type Me } from '../shared/team.ts'
import type { ContactView, OpportunityView } from '../shared/types.ts'

const req = (method: string, path: string, body?: unknown, token?: string) =>
  app.request(`http://localhost:4747${path}`, {
    method,
    headers: {
      host: 'localhost:4747',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method !== 'GET' && method !== 'HEAD' ? { 'x-crm': '1' } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }, { door: 'home' })
const answer = async <T,>(method: string, path: string, body?: unknown) => (await (await req(method, `/api${path}`, body)).json()) as T

beforeAll(() => { createPipeline({ name: 'Sales' }) })
beforeEach(() => {
  db.delete(segments).run()
  db.delete(projects).run()
  db.delete(settings).where(eq(settings.key, 'pref_active_project')).run()
})

describe('Multi-project and multi-segment support', () => {
  it('creates, updates, counts, filters, and deletes projects and segments via REST API', async () => {
    const p1Res = await req('POST', '/api/projects', { name: 'Alpha Compute', domain: 'https://www.alpha-compute.example.com', description: 'GPU cloud' })
    expect(p1Res.status).toBe(201)
    const p1 = await p1Res.json() as { id: string; slug: string; domain: string; status: string }
    expect(p1.slug).toBe('alpha-compute')
    expect(p1.domain).toBe('alpha-compute.example.com')
    expect(p1.status).toBe('active')

    const p2Res = await req('POST', '/api/projects', { name: 'Harbor Health', domain: 'harbor.example.org' })
    expect(p2Res.status).toBe(201)
    const p2 = await p2Res.json() as { id: string; slug: string }

    const pipe1 = createPipeline({ name: 'Alpha Outbound', projectId: p1.id, stages: [{ name: 'Lead' }, { name: 'Demo' }] })
    const pipe2 = createPipeline({ name: 'Harbor Sales', projectId: p2.id, stages: [{ name: 'Lead' }] })

    const s1Res = await req('POST', '/api/segments', {
      name: 'AI Labs',
      projectId: p1.id,
      pipelineId: pipe1.id,
      status: 'active',
      icpSummary: 'Series A-C AI teams training models',
      disqualifiers: 'Agencies and pre-revenue teams',
      demandScore: 88,
      aeoScore: 72,
    })
    expect(s1Res.status).toBe(201)
    const s1 = await s1Res.json() as { id: string; slug: string; status: string; disqualifiers: string; projectName: string; pipelineName: string }
    expect(s1).toMatchObject({
      slug: 'ai-labs',
      status: 'active',
      disqualifiers: 'Agencies and pre-revenue teams',
      projectName: 'Alpha Compute',
      pipelineName: 'Alpha Outbound',
    })

    const s2Res = await req('POST', '/api/segments', {
      name: 'Gaming Studios',
      projectId: p1.id,
      pipelineId: pipe1.id,
      status: 'testing',
      demandScore: 55,
    })
    expect(s2Res.status).toBe(201)
    const s2 = await s2Res.json() as { id: string }

    const co1 = createCompany({ name: 'Tensor Foundry', website: 'https://tensor.example.com', projectId: p1.id, segmentId: s1.id })
    const co2 = createCompany({ name: 'Harbor Clinic', website: 'https://clinic.example.org', projectId: p2.id })
    const ct1 = createContact({ firstName: 'Dana', lastName: 'Kim', email: 'dana-proj@example.com', companyId: co1.id, projectId: p1.id, segmentId: s1.id })
    const ct2 = createContact({ firstName: 'Alex', lastName: 'Rivera', email: 'alex-proj@example.com', companyId: co2.id, projectId: p2.id })
    const opp1 = createOpportunity({ name: 'Tensor Cluster Deal', pipelineId: pipe1.id, stageId: pipe1.stages[0].id, companyId: co1.id, contactId: ct1.id, projectId: p1.id, segmentId: s1.id, valueCents: 250_000 })
    const opp2 = createOpportunity({ name: 'Harbor Annual', pipelineId: pipe2.id, stageId: pipe2.stages[0].id, companyId: co2.id, contactId: ct2.id, projectId: p2.id, valueCents: 100_000 })

    const p1Detail = await (await req('GET', `/api/projects/${p1.id}`)).json() as {
      pipelineCount: number; segmentCount: number; activeSegmentCount: number; companyCount: number; contactCount: number; opportunityCount: number
    }
    expect(p1Detail).toMatchObject({ pipelineCount: 1, segmentCount: 2, activeSegmentCount: 1, companyCount: 1, contactCount: 1, opportunityCount: 1 })

    const p1Companies = await (await req('POST', '/api/companies/query', { projectId: p1.id })).json() as { rows: { id: string }[] }
    expect(p1Companies.rows.map(r => r.id)).toEqual([co1.id])

    const s1Contacts = await (await req('POST', '/api/contacts/query', { projectId: p1.id, segmentId: s1.id })).json() as { rows: { id: string }[] }
    expect(s1Contacts.rows.map(r => r.id)).toEqual([ct1.id])

    const p1Pipelines = await (await req('GET', `/api/pipelines?projectId=${p1.id}`)).json() as { id: string }[]
    expect(p1Pipelines.map(p => p.id)).toEqual([pipe1.id])

    const p1Opps = await (await req('POST', '/api/opportunities/query', { projectId: p1.id, segmentId: s1.id })).json() as { id: string }[]
    expect(p1Opps.map(o => o.id)).toEqual([opp1.id])
    expect(p1Opps.map(o => o.id)).not.toContain(opp2.id)

    const ignRes = await req('POST', `/api/segments/${s2.id}/status`, { status: 'ignored', ignoredReason: 'Long sales cycles' })
    expect(ignRes.status).toBe(200)
    expect(await ignRes.json()).toMatchObject({ status: 'ignored', ignoredReason: 'Long sales cycles' })

    const defaultSegments = await (await req('GET', `/api/segments?projectId=${p1.id}`)).json() as { id: string }[]
    expect(defaultSegments.map(s => s.id)).toEqual([s1.id])

    const allSegments = await (await req('GET', `/api/segments?projectId=${p1.id}&includeIgnored=true`)).json() as { id: string }[]
    expect(allSegments.map(s => s.id).sort()).toEqual([s1.id, s2.id].sort())

    const restoreRes = await req('POST', `/api/segments/${s2.id}/status`, { status: 'active' })
    expect(restoreRes.status).toBe(200)
    expect(await restoreRes.json()).toMatchObject({ status: 'active', ignoredReason: null })

    const delSegment = await req('DELETE', `/api/segments/${s1.id}`)
    expect(delSegment.status).toBe(200)
    expect((await answer<{ id: string }[]>('GET', '/segments?includeIgnored=true')).map(s => s.id)).toEqual([s2.id])
    expect((await req('GET', `/api/segments/${s1.id}`)).status).toBe(404)
    expect(await answer('POST', `/segments/${s1.id}/back`)).toMatchObject({ id: s1.id, companyCount: 1, contactCount: 1, opportunityCount: 1 })

    const delProject = await req('DELETE', `/api/projects/${p1.id}`)
    expect(delProject.status).toBe(200)
    expect((await answer<{ id: string }[]>('GET', '/projects')).map(p => p.id)).toEqual([p2.id])
    expect((await req('GET', `/api/projects/${p1.id}`)).status).toBe(404)
    expect(await answer('GET', `/segments/${s1.id}`)).toMatchObject({ projectName: null })
    expect(await answer('POST', `/projects/${p1.id}/back`)).toMatchObject({ id: p1.id, pipelineCount: 1, segmentCount: 2, companyCount: 1, contactCount: 1, opportunityCount: 1 })
  })

  it('has one way to delete a segment', async () => {
    const { id } = createSegment({ name: 'Dentists' })
    expect((await req('PATCH', `/api/segments/${id}`, { deletedAt: 1, notes: 'Still here' })).status).toBe(200)
    expect(await answer('GET', `/segments/${id}`)).toMatchObject({ notes: 'Still here', deletedAt: null })
  })

  it('tells the screens what there is with who you are, and nothing while there is nothing', async () => {
    const groups = async () => (await answer<Me>('GET', '/me')).groups
    expect(await groups()).toBeUndefined()
    const roofs = createProject({ name: 'Roofs' }), old = createProject({ name: 'Gutters' })
    await req('PATCH', `/api/projects/${old.id}`, { status: 'archived' })
    expect(await groups()).toEqual({ projects: [{ id: old.id, name: 'Gutters', archived: true }, { id: roofs.id, name: 'Roofs' }], segments: false })
    for (const p of [roofs, old]) await req('DELETE', `/api/projects/${p.id}`)
    expect(await groups()).toBeUndefined()
    createSegment({ name: 'Dentists' })
    expect(await groups()).toEqual({ projects: [], segments: true })
  })

  it('keeps the project and the segment of a record together', async () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], homes = createSegment({ name: 'Homes', projectId: roofs.id }), anybody = createSegment({ name: 'Anybody' })
    const ana = createContact({ name: 'Ana' }), where = () => { const { projectId, segmentId } = getContact(ana.id); return [projectId, segmentId] }
    updateContact(ana.id, { segmentId: homes.id }); expect(where()).toEqual([roofs.id, homes.id])
    updateContact(ana.id, { projectId: solar.id }); expect(where()).toEqual([solar.id, null])
    updateContact(ana.id, { segmentId: anybody.id }); expect(where()).toEqual([solar.id, anybody.id])
    updateContact(ana.id, { projectId: null }); expect(where()).toEqual([null, anybody.id])
    expect(await answer('PATCH', `/contacts/${ana.id}`, { projectId: solar.id, segmentId: homes.id })).toMatchObject({ error: 'That segment belongs to another project' })
    for (const wrong of [{ projectId: 'nowhere' }, { segmentId: 'nowhere' }]) expect((await req('PATCH', `/api/contacts/${ana.id}`, wrong)).status).toBe(404)
    const acme = createCompany({ name: 'Acme', segmentId: homes.id }), deal = createOpportunity({ name: 'New roof', segmentId: homes.id })
    expect([getCompany(acme.id).projectId, getOpportunity(deal.id).projectId]).toEqual([roofs.id, roofs.id])
    expect(updateOpportunity(deal.id, { projectId: solar.id })).toMatchObject({ projectId: solar.id, segmentId: null })
    await req('PATCH', `/api/segments/${homes.id}`, { projectId: solar.id })
    expect(getCompany(acme.id)).toMatchObject({ projectId: solar.id, segmentId: homes.id })
  })

  it('gives a segment no project while something in it belongs to another one', async () => {
    const [roofs, solar, old] = ['Roofs', 'Solar', 'Gutters'].map(name => createProject({ name })), anybody = createSegment({ name: 'Anybody' }), segmentId = anybody.id
    const ana = createContact({ name: 'Ana', projectId: roofs.id, segmentId }), bo = createContact({ name: 'Bo', segmentId }), cy = createContact({ name: 'Cy', projectId: old.id, segmentId }), deal = createOpportunity({ name: 'New roof', projectId: roofs.id, segmentId })
    await req('DELETE', `/api/projects/${old.id}`)
    const move = () => answer('PATCH', `/segments/${anybody.id}`, { projectId: solar.id }), where = () => [ana, bo, cy].map(c => getContact(c.id).projectId)
    expect(await move()).toMatchObject({ error: '2 records in this segment belong to another project. Move them or take them out of the segment first.' })
    expect([await answer('GET', `/segments/${anybody.id}`), ...where()]).toEqual([expect.objectContaining({ projectId: null }), roofs.id, null, old.id])
    updateContact(ana.id, { projectId: solar.id })
    expect(await move()).toMatchObject({ error: '1 record in this segment belongs to another project. Move it or take it out of the segment first.' })
    updateOpportunity(deal.id, { segmentId: null })
    expect(await move()).toMatchObject({ projectId: solar.id })
    expect([...where(), getOpportunity(deal.id).projectId]).toEqual([solar.id, solar.id, solar.id, roofs.id])
  })

  it('never takes them apart when two contacts become one', () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], homes = createSegment({ name: 'Homes', projectId: roofs.id })
    const merged = (kept: object, gone: object, take?: string[]) => { const { projectId, segmentId } = mergeContacts(createContact({ name: 'Ana', ...kept }).id, createContact({ name: 'Ana', ...gone }).id, take); return [projectId, segmentId] }
    expect(merged({}, { segmentId: homes.id })).toEqual([roofs.id, homes.id])
    expect(merged({ projectId: roofs.id }, { segmentId: homes.id })).toEqual([roofs.id, homes.id])
    expect(merged({ projectId: solar.id }, { segmentId: homes.id })).toEqual([solar.id, null])
    expect(merged({ segmentId: homes.id }, { projectId: solar.id })).toEqual([roofs.id, homes.id])
    expect(merged({ segmentId: homes.id }, { projectId: solar.id }, ['projectId', 'segmentId'])).toEqual([solar.id, null])
  })

  it('gives an opportunity the project of its contact, whatever its pipeline', () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], ana = createContact({ name: 'Ana', projectId: solar.id })
    const shared = createPipeline({ name: 'Shared' }), own = createPipeline({ name: 'Own', projectId: roofs.id })
    const projectOf = (more: object) => createOpportunity({ contactId: ana.id, ...more }).projectId
    expect([projectOf({ pipelineId: own.id }), projectOf({ pipelineId: shared.id })]).toEqual([solar.id, solar.id])
    expect([projectOf({ pipelineId: shared.id, projectId: roofs.id }), getContact(ana.id).projectId]).toEqual([roofs.id, roofs.id])
  })

  it('puts what you add into the project you are looking at, and nothing that comes in by itself', async () => {
    const roofs = createProject({ name: 'Roofs' }), add = (more: object = {}) => answer<ContactView>('POST', '/contacts', { name: 'Somebody', ...more })
    const byToken = () => runAs({ actor: 'me', by: FIRST_ID, depth: 0, token: { id: 'script', asks: false } }, () => createContact({ name: 'From a script' }))
    await req('PUT', '/api/prefs/active_project', { value: roofs.id })
    const made = await add({ companyName: 'Brand new company' })
    expect([made.projectId, getCompany(made.companyId!).projectId, (await add({ projectId: null })).projectId, byToken().projectId, createContact({ name: 'Wrote by herself' }).projectId]).toEqual([roofs.id, roofs.id, null, null, null])
    const { added } = await answer<{ added: string[] }>('POST', '/contacts/import', { rows: [{ name: 'From a file' }] })
    expect(getContact(added[0]).projectId).toBe(roofs.id)
    expect(getContact(importContacts({ rows: [{ name: 'From elsewhere' }] }).added[0]).projectId).toBeNull()
    expect(getPipeline((await answer<{ id: string }>('POST', '/pipelines', { name: 'Roof jobs' })).id).projectId).toBeNull()
    await req('PATCH', `/api/projects/${roofs.id}`, { status: 'archived' }); expect((await add()).projectId).toBeNull()
    await req('PATCH', `/api/projects/${roofs.id}`, { status: 'active' }); await req('DELETE', `/api/projects/${roofs.id}`); expect((await add()).projectId).toBeNull()
  })

  it('puts a company or a person made along with a record into the project picked for that record', async () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], homes = createSegment({ name: 'Homes', projectId: solar.id }), companyOf = (id: string) => getCompany(getContact(id).companyId!).projectId
    await req('PUT', '/api/prefs/active_project', { value: roofs.id })
    for (const [i, { picked, project }] of [{ picked: {}, project: roofs.id }, { picked: { projectId: solar.id }, project: solar.id }, { picked: { projectId: null }, project: null }, { picked: { segmentId: homes.id }, project: solar.id }].entries()) {
      const ana = await answer<ContactView>('POST', '/contacts', { name: 'Ana', companyName: `Firm ${i}`, ...picked })
      const deal = await answer<OpportunityView>('POST', '/opportunities', { name: 'New roof', contactName: 'Bo', companyName: `Shop ${i}`, ...picked })
      expect([ana.projectId, companyOf(ana.id), deal.projectId, getContact(deal.contactId!).projectId, companyOf(deal.contactId!)]).toEqual([project, project, project, project, project])
    }
    const { added } = await answer<{ added: string[] }>('POST', '/contacts/import', { rows: [{ name: 'Cleo', companyName: 'Yard', projectId: solar.id }] }), dan = createContact({ name: 'Dan' })
    expect((await req('POST', '/api/contacts/many', { ids: [dan.id], values: { 'contact.company_name': 'Barn', 'contact.project_id': solar.id } })).status).toBe(200)
    expect([companyOf(added[0]), companyOf(dan.id)]).toEqual([solar.id, solar.id])
  })

  it('tells Ask AI what the screen shows: the project you look at, and the segment in the address', async () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], homes = createSegment({ name: 'Homes', projectId: roofs.id }), sunny = createSegment({ name: 'Sunny', projectId: solar.id })
    const own = createPipeline({ name: 'Roof jobs', projectId: roofs.id }), other = createPipeline({ name: 'Solar jobs', projectId: solar.id }), names = ['Rita', 'Paul', 'Olga']
    for (const [i, groups] of [{ segmentId: homes.id }, { projectId: roofs.id }, { projectId: null }].entries()) { createContact({ name: names[i], ...groups }); createCompany({ name: `${names[i]} Inc`, ...groups }); createOpportunity({ name: `${names[i]} deal`, pipelineId: own.id, ...groups }) }
    const at = (path: string) => asSelected(() => lookAt(path)), shown = (path: string) => { const { text } = at(path); return names.filter(name => text.includes(name)) }
    await req('PUT', '/api/prefs/opportunities_pipeline', { value: other.id })
    expect([shown('/contacts'), shown(`/contacts?segment=${homes.id}`), lookAt('/opportunities').label]).toEqual([names, ['Rita'], 'Solar jobs pipeline'])
    await req('PUT', '/api/prefs/active_project', { value: roofs.id }); expect(at('/opportunities').label).toBe('Solar jobs pipeline')
    await req('PUT', '/api/prefs/opportunities_pipeline', { value: own.id })
    for (const page of ['/contacts', '/companies', '/opportunities']) {
      expect([page, shown(page), shown(`${page}?segment=${homes.id}`), shown(`${page}?segment=${sunny.id}`)]).toEqual([page, ['Rita', 'Paul'], ['Rita'], ['Rita', 'Paul']])
      expect(at(`${page}?segment=${homes.id}`).text).toContain(`only those in the project "Roofs" (project_id ${roofs.id}) and the segment "Homes" (segment_id ${homes.id})`)
    }
    expect(at('/contacts').text).not.toContain('all contacts')
    expect([at('/opportunities').label, at(`/opportunities?pipeline=${other.id}`).label]).toEqual(['Roof jobs pipeline', 'Solar jobs pipeline'])
  })

  it('changes many at once, and Undo gives each their own back', async () => {
    const [roofs, solar] = [createProject({ name: 'Roofs' }), createProject({ name: 'Solar' })], homes = createSegment({ name: 'Homes', projectId: roofs.id })
    const [ana, bo] = [createContact({ name: 'Ana', projectId: solar.id }), createContact({ name: 'Bo' })], ids = [ana.id, bo.id], where = () => ids.map(id => { const { projectId, segmentId } = getContact(id); return [projectId, segmentId] })
    expect(await answer('POST', '/contacts/many/check', { ids, values: { 'contact.segment_id': homes.id } })).toEqual({ starts: [], goals: [], waits: [] })
    const { was, undo } = await answer<{ was: object[]; undo: string }>('POST', '/contacts/many', { ids, values: { 'contact.segment_id': homes.id } })
    expect(where()).toEqual([[roofs.id, homes.id], [roofs.id, homes.id]])
    await req('POST', '/api/contacts/many', { changes: was, undo })
    expect(where()).toEqual([[solar.id, null], [null, null]])
    const acme = createCompany({ name: 'Acme' }), deal = createOpportunity({ name: 'New roof' })
    for (const [what, field, id] of [['companies', 'company.project_id', acme.id], ['opportunities', 'opportunity.project_id', deal.id]]) expect((await req('POST', `/api/${what}/many`, { ids: [id], values: { [field]: roofs.id } })).status).toBe(200)
    expect([getCompany(acme.id).projectId, getOpportunity(deal.id).projectId]).toEqual([roofs.id, roofs.id])
    await req('POST', '/api/companies/many', { ids: [acme.id], values: { 'company.project_id': null } })
    expect(getCompany(acme.id).projectId).toBeNull()
  })

  it('finds people by project and segment in a saved list, and not by one that was deleted', async () => {
    const roofs = createProject({ name: 'Roofs' }), homes = createSegment({ name: 'Homes', projectId: roofs.id }), mine = createContact({ name: 'In the segment', segmentId: homes.id }), other = createContact({ name: 'In the project', projectId: roofs.id })
    const found = async (field: string, op: string, value?: string[]) => (await answer<{ rows: ContactView[] }>('POST', '/contacts/query', { filters: { match: 'all', conditions: [{ field: 'contact.name', op: 'contains', value: 'In the' }, { field, op, value }] } })).rows.map(c => c.id).sort()
    expect(await found('contact.segment_id', 'includes_any', [homes.id])).toEqual([mine.id])
    expect(await found('contact.project_id', 'includes_any', [roofs.id])).toEqual([mine.id, other.id].sort())
    expect(await found('contact.segment_id', 'is_empty')).toEqual([other.id])
    await req('DELETE', `/api/segments/${homes.id}`); await req('DELETE', `/api/projects/${roofs.id}`)
    expect(await found('contact.project_id', 'is_empty')).toEqual([mine.id, other.id].sort())
    expect(await found('contact.segment_id', 'is_empty')).toEqual([mine.id, other.id].sort())
  })

  it('says what uses a project or a segment, before it is deleted and after', async () => {
    const roofs = createProject({ name: 'Roofs' }), homes = createSegment({ name: 'Homes', projectId: roofs.id }), offices = createSegment({ name: 'Offices' })
    createContact({ name: 'Left out', segmentId: homes.id })
    const without = (field: string, id: string) => ({ match: 'all' as const, conditions: [{ field, op: 'includes_none' as const, value: [id] }] }), noRoofs = without('contact.project_id', roofs.id), noHomes = without('contact.segment_id', homes.id)
    saveSmartList({ name: 'No roofs', filters: noRoofs }); saveSmartList({ name: 'No homes', filters: noHomes })
    createWorkflow({ name: 'Welcome', graph: { triggers: [{ id: 't1', type: 'contact_created', config: {}, filters: noHomes }], steps: [] } })
    expect(await answer('GET', `/projects/${roofs.id}`)).toMatchObject({ listCount: 1, workflowCount: 0 })
    expect(await answer('GET', `/segments/${homes.id}`)).toMatchObject({ listCount: 1, workflowCount: 1 })
    expect(await answer('GET', `/segments/${offices.id}`)).toMatchObject({ listCount: 0, workflowCount: 0 })
    const found = async () => (await answer<{ rows: ContactView[] }>('POST', '/contacts/query', { filters: { match: 'all', conditions: [{ field: 'contact.name', op: 'is', value: 'Left out' }, ...noRoofs.conditions] } })).rows.map(c => c.name)
    await req('PATCH', `/api/projects/${roofs.id}`, { status: 'archived' }); expect(await found()).toEqual([])
    expect(await answer('DELETE', `/segments/${homes.id}`)).toEqual({ ok: true, usedBy: ['No homes', 'Welcome'] })
    expect(await answer('DELETE', `/segments/${offices.id}`)).toEqual({ ok: true, usedBy: [] })
    const { token } = createToken(FIRST_ID, { name: 'MCP' })
    const { result } = await (await req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'homou_projects_segments', arguments: { op: 'delete_project', id: roofs.id } } }, token)).json() as { result: { content: { text: string }[] } }
    expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, usedBy: ['No roofs'] })
    expect(await found()).toEqual(['Left out'])
  })

  it('exposes homou_projects_segments via MCP and fires SSE changed topics on mutations', async () => {
    const seenTopics: string[] = []
    onTopics(topics => { seenTopics.push(...topics) })

    const { token } = createToken(FIRST_ID, { name: 'MCP' })
    const createProj = await (await req('POST', '/api/mcp', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'homou_projects_segments', arguments: { op: 'create_project', data: { name: 'MCP Project', domain: 'mcp.example.com' } } },
    }, token)).json() as any
    expect(createProj.result.isError).toBe(false)
    const proj = JSON.parse(createProj.result.content[0].text) as { id: string; slug: string }
    expect(proj.slug).toBe('mcp-project')

    const createSeg = await (await req('POST', '/api/mcp', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'homou_projects_segments', arguments: { op: 'create_segment', projectId: proj.id, data: { name: 'DevOps Teams', status: 'testing' } } },
    }, token)).json() as any
    expect(createSeg.result.isError).toBe(false)
    const seg = JSON.parse(createSeg.result.content[0].text) as { id: string }

    const activateSeg = await (await req('POST', '/api/mcp', {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'homou_projects_segments', arguments: { op: 'set_segment_status', id: seg.id, status: 'active' } },
    }, token)).json() as any
    expect(activateSeg.result.isError).toBe(false)
    expect(JSON.parse(activateSeg.result.content[0].text).status).toBe('active')

    await new Promise(resolve => setTimeout(resolve, 80))
    expect(seenTopics).toContain('projects')
    expect(seenTopics).toContain('segments')
  })
})
