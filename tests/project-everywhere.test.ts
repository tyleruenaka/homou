import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { requestApproval } from '../server/ai/approvals.ts'
import { lookAt } from '../server/ai/screen.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { useTool, type Session } from '../server/ai/loop.ts'
import { app } from '../server/app.ts'
import { IN_PROJECT, RULES } from '../server/db/eyes.ts'
import { inArray } from 'drizzle-orm'
import { saveAgent } from '../server/ai/agents.ts'
import { aiRuns, contacts, db, formAnswers, opportunities } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, runAs } from '../server/lib/bus.ts'
import { goesByProject, ruleOf } from '../server/lib/rights.ts'
import { setPref, setSetting } from '../server/lib/settings.ts'
import { bookAppointment, freeSlots, listCalendars } from '../server/services/calendars.ts'
import { createCompany } from '../server/services/companies.ts'
import { createContact, eraseContacts, getContact, listContacts, updateContact } from '../server/services/contacts.ts'
import { ensureConversation } from '../server/services/conversations.ts'
import { saveFile } from '../server/services/files.ts'
import { makeForm } from '../server/services/forms.ts'
import { receiveMessage, saveCall, sendMessage } from '../server/services/messages.ts'
import { createOpportunity, getOpportunity, listOpportunities, listPipelines, updateOpportunity } from '../server/services/opportunities.ts'
import { createProject, deleteProject, updateProject } from '../server/services/projects.ts'
import { createSegment } from '../server/services/segments.ts'
import { createNote, createTask } from '../server/services/tasks.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { workflowsSettled } from '../server/workflows/engine.ts'
import { addPeople } from '../server/workflows/people.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import { NO_PROJECT } from '../shared/projects.ts'
import { enroll } from './enroll.ts'

const DAY = 86_400_000, HOUR = 3_600_000
const req = async (method: string, at: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.request(`http://localhost:4747/api${at}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', ...headers, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }), text = await res.text()
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
const choose = (project: string | null) => req('PUT', '/prefs/active_project', { value: project })
const flow = (id: string) => publish(createWorkflow({ name: `Flow ${id}`, graph: { triggers: [{ id: 't1', type: 'manual', config: {} }], steps: [{ id: `${id}_1`, type: 'send_sms', config: { body: 'First' } }, { id: `${id}_2`, type: 'wait', config: { mode: 'duration', duration: { amount: 1, unit: 'days' } } }] as any[] }, settings: { allowReentry: false, stopOnResponse: false, window: null } }).id)
let n = 0, shared: ReturnType<typeof flow>
async function somebody(name: string, projectId: string | null) {
  const word = name.toLowerCase(), phone = `+1415555${1700 + ++n}`, company = createCompany({ name: `${name}works` })
  const c = createContact({ firstName: name, lastName: 'Moss', email: `${word}@example.com`, phone, companyId: company.id, projectId, tags: ['Fans'], custom: { note_to_self: `${name} likes tea` } })
  const p = listPipelines()[0], deal = createOpportunity({ name: `${name} kitchen`, contactId: c.id, pipelineId: p.id, stageId: p.stages[0].id, valueCents: 500_00 })
  createNote({ contactId: c.id, body: `${name} has a dog` }); createTask({ title: `Call ${name}`, contactId: c.id, dueAt: Date.now() + HOUR, type: 'call' }); saveFile({ name: `${word}-plan.txt`, data: Buffer.from(name), contactId: c.id })
  const meeting = bookAppointment({ calendarId: listCalendars()[0].id, contactId: c.id, startAt: Math.ceil(Date.now() / HOUR) * HOUR + (30 + n * 3) * HOUR, title: `${name} visit` })
  await sendMessage({ contactId: c.id, channel: 'email', subject: `For ${name}`, body: `Hello ${name}` }); await sendMessage({ contactId: c.id, channel: 'sms', body: `Later, ${name}`, scheduledAt: Date.now() + DAY })
  receiveMessage({ channel: 'sms', from: phone, to: '+14155550100', body: `This is ${name}`, provider: 'twilio', providerId: crypto.randomUUID() })
  saveCall({ contactId: c.id, direction: 'in', status: 'completed', durationSec: 60, transcript: `${name} speaking` })
  enroll(shared.id, { contactId: c.id }); await addPeople(flow(`f${n}`).id, { contactIds: [c.id], start: { at: Date.now() + DAY } })
  const run = db.insert(aiRuns).values({ kind: 'agent', contactId: c.id, title: `About ${name}`, prompt: name, output: `${name} is nice`, status: 'needs_approval', costUsd: 0.5 }).returning().get()
  requestApproval({ tool: 'send_sms', args: { contactId: c.id, body: `${name}?` }, title: `Text ${name}`, contactId: c.id, runId: run.id })
  await workflowsSettled(); await eventsSettled()
  return { c: getContact(c.id), company, deal, meeting, conversation: ensureConversation(c.id) }
}
type Who = Awaited<ReturnType<typeof somebody>>
let marketing: string, general: string, mirella: Who, gustavo: Who, nadine: Who
beforeAll(async () => {
  seed(); setSetting('practice_mode', true); vi.stubGlobal('fetch', () => { throw new Error('No test may reach the internet') })
  shared = flow('shared'); marketing = createProject({ name: 'Marketing' }).id; general = createProject({ name: 'General' }).id
  mirella = await somebody('Mirella', marketing); gustavo = await somebody('Gustavo', general); nadine = await somebody('Nadine', null)
  createTask({ title: 'Buy stamps', dueAt: Date.now() + HOUR })
}, 60_000)
afterAll(() => { vi.unstubAllGlobals() })

const EVERYBODY: Record<string, string> = {
  'set up, and no people': '/account /accounts /accounts/waiting /ai/agents/templates /ai/models /ai/status /ai/tools /blocklist /calendars /calendars/:id/preview /calendars/:id/reminders /calendars/google /calendars/google/access /calendars/rules /cloud/status /connections /connections/cards /connections/needs /dashboards /dashboards/:id /dashboards/catalog /domains /domains/person /domains/search /fields /forms/:id /forms/:id/preview /forms/templates /google/callback /google/go /google/open /google/open/:tag /google/status /knowledge /knowledge/:id/page /knowledge/:id/pages /knowledge/github /knowledge/github/folders /knowledge/github/repos /knowledge/search /mailboxes /mailboxes/from /mailboxes/protection /mailboxes/today /mailboxes/wanted /me /me/devices /me/push /me/workspaces /opportunities/lost-reasons /phone/available /phone/blocked /phone/bluebox /phone/countries /phone/from /phone/lines/:sid/uses /phone/owned /phone/registration /phone/registration/carriers /phone/results /phone/status /phone/token /pipelines /prefs /projects /projects/:id /segments /segments/:id /setup /sites /sites/:id /sites/:id/check /sites/:id/export /sites/:id/file /sites/:id/fillers /sites/:id/media/* /sites/:id/stats /sites/:id/versions /sites/fonts/:file /sites/icons /sites/library /sites/pic/:file /sites/scan /speaker /stages/:id/uses /tags /team /team/log /team/settings /templates /tokens /values /widget /widget/preview /workspaces /workflows/:id/check /sites/:id/embed /sites/:id/preview /leads/app /leads/app/pages /leads/app/sites /leads/downloads /leads/files /leads/frame/:id /leads/sites /leads/sites/check',
  'the whole CRM, or it would not add up': '/backups /events /events/stream /health /hold /host /host/before /host/copy /host/domains /supabase/compare /supabase/sql /supabase/status /team/:id/cover /team/:id/has /team/:id/workspaces /workspaces/leaving /trash /mcp /contacts/message/going /locks',
  'has to know everybody, or somebody is added or booked twice': '/calendars/:id/slots /calendars/:id/why /contacts/existing /contacts/duplicates /companies/existing /conversations/left-out /phone/caller /phone/handover /phone/handover/who /workflows/:id/changes',
  'about what was asked for by its id': '/ai/approvals/:id /ai/brief/:contactId /ai/runs/:id /appointments/:id /appointments/:id/link /appointments/:id/news /calendars/:id/link /contacts/:id/conversation /contacts/:id/followers /files/:id/content /messages/:id /phone/bluebox/calls/:sid /phone/calls/:id /phone/recordings/:callId /widget/ai-call-consent/:contactId /widget/consent/:contactId /workflows/contact/:contactId /workflows/runs/:runId /workflows/source/:recordId /mailboxes/:id/mail /contacts/pick /contacts/many/check /companies/many/check /opportunities/many/check /contacts/message/check /messages/fill /phone/list/check /workflows/:id/preview /assign/check',
  'their own': '/ai/threads /ai/threads/:id /notifications /appointments/google',
}
const reads = [...new Map(app.routes.filter(r => r.path.startsWith('/api/') && r.method !== 'ALL' && (r.method === 'GET' || ruleOf(r.method, r.path.slice(4))?.mark === 'look')).map(r => [`${r.method} ${r.path}`, [r.method, r.path.slice(4)] as const])).values()]
const byProject = reads.filter(([method, path]) => goesByProject(method, path))

describe('the selected project', () => {
  it('is decided for everything the app reads, and for every table', () => {
    const told = new Set(Object.values(EVERYBODY).flatMap(list => list.split(' ')))
    expect(reads.filter(([method, path]) => !goesByProject(method, path) && !told.has(path)).map(r => r.join(' '))).toEqual([])
    expect(byProject.filter(([, path]) => told.has(path))).toEqual([]); expect(byProject.length).toBeGreaterThan(50)
    expect(Object.keys(IN_PROJECT).sort()).toEqual(Object.keys(RULES).sort())
  })

  async function seen(words: string[]) {
    const ask = `?${new URLSearchParams({ view: 'all', limit: '500', path: '/contacts', from: new Date(Date.now() - 9 * DAY).toISOString().slice(0, 10), to: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10) })}`, times = `?${new URLSearchParams({ from: String(Date.now() - 9 * DAY), to: String(Date.now() + 30 * DAY) })}`
    const out: Record<string, string[]> = {}
    const note = (route: string, said: string) => { for (const w of words) if (new RegExp(w, 'i').test(said)) (out[w] ??= []).push(route) }
    for (const [method, path] of byProject) {
      const at = path.replace(':id', path.startsWith('/workflows') ? shared.id : 'x')
      if (method === 'GET') { if (!/^\/(contacts|companies|opportunities|conversations)\/:id$/.test(path)) for (const q of ['', ask, times, ...(path === '/search' ? words.map(w => `?q=${w}`) : []), ...(path === '/ai/screen' ? ['/', '/conversations', '/companies', '/opportunities', '/calendar', '/tasks'].map(p => `?path=${p}`) : [])]) note(`GET ${path}`, (await req('GET', at + q)).text) }
      else if (path === '/dashboards/run') for (const [source, field] of [['contacts', 'contact.name'], ['companies', 'company.name'], ['opportunities', 'contact.name'], ['messages', 'contact.name'], ['calls', 'contact.name'], ['appointments', 'contact.name'], ['tasks', 'contact.name'], ['notes', 'contact.name'], ['activity', 'contact.name'], ['conversations', 'contact.name']]) note(`run ${source}`, (await req('POST', path, { type: 'table', range: 'all', query: { source, measures: [{ op: 'count' }], groupBy: { field }, limit: 100 } })).text)
      else note(`POST ${path}`, (await req('POST', at, {})).text)
    }
    return Object.fromEntries(Object.entries(out).map(([w, routes]) => [w, [...new Set(routes)].sort()]))
  }
  it('leaves only its people on every screen, and "No project" only those without one', async () => {
    const all = ['Mirella', 'Gustavo', 'Nadine']
    await choose(null); const before = await seen(all)
    expect(before.Mirella.length).toBeGreaterThan(25); expect(before.Gustavo).toEqual(before.Mirella); expect(before.Nadine).toEqual(before.Mirella)
    for (const [project, name] of [[marketing, 'Mirella'], [general, 'Gustavo'], [NO_PROJECT, 'Nadine']] as const) { await choose(project); expect(await seen(all), name).toEqual({ [name]: before[name] }) }
    await choose(null)
  }, 120_000)
  it('still shows everything that is set up, and what is about nobody', async () => {
    await choose(marketing)
    const names = async (at: string) => (await req('GET', at)).json.map((x: { name?: string; title?: string }) => x.name ?? x.title)
    expect([await names('/workflows'), await names('/pipelines'), await names('/calendars')].map(x => x.length)).toEqual([4, listPipelines().length, listCalendars().length])
    expect((await names('/tasks')).filter((t: string) => t === 'Buy stamps' || /Gustavo|Nadine/.test(t))).toEqual(['Buy stamps'])
    await choose(null)
  })
  it('counts only its people: unread, in an automation, on Home', async () => {
    const counts = async () => [(await req('GET', '/conversations/unread')).json.count, (await req('GET', `/workflows/${shared.id}/people`)).json.total ?? (await req('GET', `/workflows/${shared.id}/people`)).json.rows.length, (await req('GET', '/ai/approvals/count')).json.count, (await req('GET', '/reports/today')).json.counts.openDeals]
    await choose(null); expect(await counts()).toEqual([3, 3, 3, 3])
    await choose(marketing); expect(await counts()).toEqual([1, 1, 1, 1]); await choose(NO_PROJECT); expect(await counts()).toEqual([1, 1, 1, 1]); await choose(null)
  })
  it('tells whoever turns something on or deletes it how many there really are', async () => {
    await choose(marketing)
    const ofOne = (await req('GET', `/workflows/${shared.id}`)).json, inList = (await req('GET', '/workflows')).json.find((w: { id: string }) => w.id === shared.id)
    for (const w of [ofOne, inList]) expect([w.people.total, w.shown.people.total]).toEqual([3, 1])
    const all = async (project = '') => (await req('GET', `/opportunities?pipelineId=${listPipelines()[0].id}${project}`)).json.length
    expect([await all(), await all('&project=all')]).toEqual([1, 3])
    const { startAt } = gustavo.meeting, at = `/appointments?from=${startAt - HOUR}&to=${startAt + HOUR}`
    expect([(await req('GET', at)).json.length, (await req('GET', `${at}&project=all`)).json.length]).toEqual([0, 1])
    await choose(null); expect((await req('GET', `/workflows/${shared.id}`)).json.shown).toBeUndefined()
  })
  it('tells an agent\'s whole spending and everybody it missed, and every duplicate', async () => {
    const bot = saveAgent(null, { name: 'Bot', instructions: 'x', enabled: true })
    for (const who of [mirella, gustavo]) db.insert(aiRuns).values({ kind: 'agent', agentId: bot.id, contactId: who.c.id, title: 'x', prompt: 'x', status: 'done', valueUsd: 2 }).run()
    const twin = db.insert(contacts).values({ firstName: 'Mirella', lastName: 'Moss', email: 'mirella@example.com', projectId: general }).returning().get()
    await choose(marketing)
    expect((await req('GET', '/ai/agents')).json.find((a: { id: string }) => a.id === bot.id)).toMatchObject({ runsThisMonth: 2, spentThisMonthUsd: 4 })
    expect((await req('GET', '/contacts/duplicates')).text).toContain(twin.id)
    eraseContacts([twin.id]); await choose(null)
  })
  it('leaves a company out when whoever was in the project is deleted', async () => {
    const firm = createCompany({ name: 'Leftworks' }), lena = createContact({ name: 'Lena', projectId: marketing, companyId: firm.id }), shows = async () => (await req('POST', '/companies/query', { limit: 100 })).text.includes('Leftworks')
    await choose(marketing); expect(await shows()).toBe(true); deleteContacts([lena.id]); expect(await shows()).toBe(false)
    await choose(NO_PROJECT); expect(await shows()).toBe(true); eraseContacts([lena.id]); await choose(null)
  })
  it('opens anybody who is asked for directly, and never hides anybody from what has to know everybody', async () => {
    await choose(marketing)
    for (const at of [`/contacts/${gustavo.c.id}`, `/conversations/${gustavo.conversation.id}`, `/messages?contactId=${gustavo.c.id}`, `/tasks?contactId=${gustavo.c.id}`, `/opportunities/${gustavo.deal.id}`, `/companies/${gustavo.company.id}`]) { const r = await req('GET', at); expect([at, r.status, /Gustavo/i.test(r.text)]).toEqual([at, 200, true]) }
    expect((await req('GET', '/contacts/existing?email=gustavo@example.com')).text).toContain('Gustavo')
    expect((await req('POST', '/contacts', { name: 'Again', email: 'gustavo@example.com' })).status).toBe(409)
    const { startAt, calendarId } = gustavo.meeting, free = (await req('GET', `/calendars/${calendarId}/slots?from=${startAt}&to=${startAt}`)).text
    expect(freeSlots(calendarId, startAt, startAt)).toEqual([]); expect(free).not.toContain(String(startAt))
    await choose(null)
  })
  it('counts for the screens only: not for another app, not for what the CRM does by itself', async () => {
    await choose(marketing)
    const { json } = await req('POST', '/tokens', { name: 'Script', scopes: ['*'] })
    expect((await req('GET', '/contacts?limit=50', undefined, { authorization: `Bearer ${json.secret ?? json.token}` })).text).toContain('Gustavo')
    expect(listContacts().total).toBe(3)
    await choose(null)
  })
  it('is let go of when it is archived or deleted', async () => {
    const solar = createProject({ name: 'Solar' }), total = async () => (await req('POST', '/contacts/query', {})).json.total
    await choose(solar.id); expect(await total()).toBe(0)
    updateProject(solar.id, { status: 'archived' }); expect(await total()).toBe(3)
    updateProject(solar.id, { status: 'active' }); expect(await total()).toBe(0); deleteProject(solar.id); expect(await total()).toBe(3)
    await choose(null)
  })
  it('counts somebody in a deleted project as having none', async () => {
    const solar = createProject({ name: 'Solar' }); updateContact(nadine.c.id, { projectId: solar.id }); deleteProject(solar.id)
    await choose(NO_PROJECT); expect((await req('POST', '/contacts/query', {})).text).toContain('Nadine')
    updateContact(nadine.c.id, { projectId: null }); await choose(null)
  })
})

describe('an opportunity', () => {
  it('is in the project of its contact, whichever of the two is changed', async () => {
    expect(getOpportunity(gustavo.deal.id).projectId).toBe(general)
    updateContact(gustavo.c.id, { projectId: marketing }); expect(getOpportunity(gustavo.deal.id).projectId).toBe(marketing)
    await choose(marketing); expect((await req('POST', '/opportunities/query', {})).text).toContain('Gustavo kitchen'); await choose(null)
    updateOpportunity(gustavo.deal.id, { projectId: general }); expect(getContact(gustavo.c.id).projectId).toBe(general)
    expect(listOpportunities({ projectId: general }).map(o => o.id)).toEqual([gustavo.deal.id])
    expect((await req('GET', `/projects/${general}`)).json).toMatchObject({ contactCount: 1, opportunityCount: 1 })
  })
  it('brings its contact back with Undo, with the segment the contact had', async () => {
    const here = createSegment({ name: 'Here', projectId: general }), there = createSegment({ name: 'There', projectId: marketing }), ana = createContact({ name: 'Ana Two', projectId: general, segmentId: here.id })
    const deals = ['One', 'Two'].map(name => createOpportunity({ name, contactId: ana.id }).id), now = () => { const { projectId, segmentId } = getContact(ana.id); return [projectId, segmentId] }
    for (const values of [{ 'opportunity.segment_id': there.id }, { 'opportunity.project_id': marketing }]) {
      const { was, undo } = (await req('POST', '/opportunities/many', { ids: deals, values })).json; expect(now()).toEqual([marketing, null])
      await req('POST', '/opportunities/many', { changes: was, undo }); expect(now()).toEqual([general, here.id])
    }
    eraseContacts([ana.id])
  })
  it('added with a segment of another project leaves its contact where it was, and without its contact stays in the same project', () => {
    const there = createSegment({ name: 'Elsewhere', projectId: marketing }), bo = createContact({ name: 'Bo', projectId: general }), deal = createOpportunity({ name: 'Bo deal', contactId: bo.id, segmentId: there.id })
    expect(getContact(bo.id).projectId).toBe(general)
    const own = createOpportunity({ name: 'Bo second', contactId: bo.id }); updateContact(bo.id, { projectId: marketing })
    expect(updateOpportunity(own.id, { contactId: null }).projectId).toBe(marketing)
    eraseContacts([bo.id]); db.delete(opportunities).where(inArray(opportunities.id, [deal.id, own.id])).run()
  })
  it('without a contact has a project of its own', async () => {
    const roof = createOpportunity({ name: 'Loose roof', projectId: general }); expect(getOpportunity(roof.id).projectId).toBe(general)
    await choose(marketing); expect((await req('POST', '/opportunities/query', {})).text).not.toContain('Loose roof')
    await choose(general); expect((await req('POST', '/opportunities/query', {})).text).toContain('Loose roof'); await choose(null)
  })
})

describe('Ask AI', () => {
  const session = (project: string | null): Session => ({ runId: db.insert(aiRuns).values({ kind: 'assistant', title: 'Test', prompt: 'x', status: 'running' }).returning().get().id, agentId: null, contactId: null, by: null, project, outside: false, depth: 0, test: false, tools: null, ownerAsked: true } as unknown as Session)
  const use = (s: Session, name: string, args: object) => useTool(s, TOOLS.find(t => t.name === name)!, args).then(r => r.text)
  it('looks up and changes only the people of the selected project, unless it names a person or a project', async () => {
    const s = session(marketing), everyone = { match: 'all', conditions: [{ field: 'contact.type', op: 'includes_any', value: ['lead'] }] }
    expect(await use(s, 'find_contacts', {})).toMatch(/^1 found[\s\S]*Mirella/)
    expect(await use(s, 'get_contact', { contactId: gustavo.c.id })).toContain('Gustavo')
    expect(await use(s, 'find_companies', { projectId: 'General' })).toContain('Gustavoworks')
    expect(await use(s, 'change_many', { what: 'contacts', all: true, values: { 'contact.source': 'Fair' } })).toBe('Done. 1 of 1 changed')
    expect(await use(s, 'tag_people', { filters: everyone, add: ['Here'] })).toContain('1 of 1 people changed')
    expect([mirella, gustavo, nadine].map(x => getContact(x.c.id).source)).toEqual(['Fair', null, null])
    expect(await use(session(null), 'find_contacts', {})).toMatch(/^3 found/)
  })
  it('says how many answers go with a form, whoever wrote them', async () => {
    const form = makeForm({ kind: 'form', name: 'Lead form' })
    for (const who of [mirella, gustavo, nadine]) db.insert(formAnswers).values({ formId: form.id, contactId: who.c.id, answers: [] }).run()
    expect(runAs({ actor: 'agent', depth: 1, by: null, project: marketing }, () => TOOLS.find(t => t.name === 'delete_setup')!.title({ type: 'form', id: 'Lead form' }))).toContain('and its 3 answers')
  })
  it('puts somebody it adds into it', async () => {
    await use(session(marketing), 'create_contact', { name: 'Added Here' })
    expect(listContacts({ search: 'Added Here' }).rows[0].projectId).toBe(marketing)
  })
  it('keeps to it after a yes that comes later', async () => {
    const many = Array.from({ length: 30 }, (_, i) => createContact({ name: `Extra ${i}`, projectId: marketing })), s = session(marketing)
    expect(await use(s, 'change_many', { what: 'contacts', all: true, values: { 'contact.city': 'Austin' } })).toContain('Not done yet')
    const waiting = (await req('GET', '/ai/approvals?status=pending')).json.find((a: { tool: string }) => a.tool === 'change_many')
    expect(waiting.title).toBe('Set city to "Austin" for 32 contacts')
    expect((await req('POST', `/ai/approvals/${waiting.id}/approve`, {})).json.result).toBe('Done. 32 of 32 changed')
    expect([getContact(many[0].id).city, getContact(gustavo.c.id).city, getContact(nadine.c.id).city]).toEqual(['Austin', null, null])
  })
  it('hears which project the screen shows', () => {
    setPref('active_project', null)
    const at = (project: string | null) => runAs({ actor: 'me', depth: 0, by: null, looks: !!project, project }, () => lookAt('/companies').text)
    expect(at(general)).toContain(`only those in the project "General" (project_id ${general})`); expect(at(NO_PROJECT)).toContain('only those in no project'); expect(at(null)).not.toContain('only those')
  })
})
