import { beforeAll, describe, expect, it } from 'vitest'
import { TOOLS } from '../server/ai/all-tools.ts'
import { saveAgent } from '../server/ai/agents.ts'
import { lookAt } from '../server/ai/screen.ts'
import { app } from '../server/app.ts'
import { seed } from '../server/db/seed.ts'
import { toolLacks } from '../server/lib/rights.ts'
import { getPref } from '../server/lib/settings.ts'
import { getCompany, createCompany } from '../server/services/companies.ts'
import { createContact, getContact, listContacts } from '../server/services/contacts.ts'
import { getMessage } from '../server/services/conversations.ts'
import { makeForm } from '../server/services/forms.ts'
import { listKnowledge } from '../server/services/knowledge.ts'
import { sendMessage } from '../server/services/messages.ts'
import { blockedAs } from '../server/services/never-email.ts'
import { createOpportunity, getOpportunity, listPipelines } from '../server/services/opportunities.ts'
import { listProjects } from '../server/services/projects.ts'
import { listSegments } from '../server/services/segments.ts'
import { createNote, listNotes } from '../server/services/tasks.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { SETTINGS_SECTIONS } from '../web/src/features/settings/sections'

beforeAll(() => { seed() })
const tool = (name: string) => TOOLS.find(t => t.name === name)!
const use = async (name: string, args: object) => tool(name).run(tool(name).input.parse(args))
const asks = (name: string, args: object) => !!tool(name).careful?.(tool(name).input.parse(args))
const project = (name: string) => listProjects().find(p => p.name === name)!, segment = (name: string) => listSegments({ includeIgnored: true }).find(s => s.name === name)!

const BY_HAND = 'Only by hand: it is about money, signing in, who may do what, or where the data is'
const REACH: Record<string, string[] | string> = {
  contacts: ['create_contact', 'update_contact', 'change_many', 'tag_people', 'merge_contacts', 'save_addresses'], companies: ['create_company', 'update_company', 'change_many'], opportunities: ['create_opportunity', 'update_opportunity', 'change_many'],
  projects: ['save_project', 'switch_project', 'delete_setup'], segments: ['save_segment', 'delete_setup'], tags: ['save_tag', 'add_tag', 'remove_tag'], fields: ['save_field', 'delete_setup'], values: ['set_custom_value', 'delete_setup'], pipelines: ['save_pipeline', 'delete_setup'], lists: ['save_list', 'delete_setup'],
  tasks: ['create_task', 'update_task', 'repeat_task'], notes: ['add_note', 'change_note', 'delete_record'], files: ['change_file', 'delete_setup'], trash: ['bring_back'], assign: ['assign'],
  conversations: ['update_conversation'], messages: ['send_sms', 'send_email', 'message_people', 'change_scheduled', 'cancel_scheduled'], templates: ['save_template', 'delete_setup'], blocklist: ['never_email'],
  calendars: ['save_calendar', 'set_days_off', 'delete_setup'], appointments: ['book_appointment', 'update_appointment', 'delete_record'], workflows: ['draft_workflow', 'change_workflow', 'set_workflow_settings', 'switch_workflow'], ai: ['create_agent', 'change_agent', 'run_agent'],
  knowledge: ['save_knowledge', 'delete_setup'], dashboards: ['build_dashboard', 'update_dashboard', 'delete_setup'], forms: ['build_form', 'change_form', 'put_form_online', 'take_form_offline', 'delete_setup'], sites: ['create_site', 'write_site_page', 'publish_site', 'take_site_offline', 'delete_setup'],
  widget: ['change_website_chat'], account: ['update_business'], phone: ['set_call_result'],
  ...Object.fromEntries(['accounts', 'backups', 'cloud', 'connections', 'domains', 'google', 'hold', 'host', 'in', 'inside', 'mailboxes', 'me', 'setup', 'supabase', 'team', 'tokens', 'workspaces'].map(what => [what, BY_HAND])),
  leads: 'The owner looks around on those websites, signed in as themselves', locks: 'Keeps AI away from a contact, so AI does not lift it', mcp: 'The door of other AI apps', notifications: 'Read by looking at them', prefs: 'How a screen looks',
}
describe('what the owner does by hand', () => {
  it('has a tool for Ask AI, or a reason why not', () => {
    const areas = [...new Set(app.routes.filter(r => !['GET', 'ALL'].includes(r.method) && r.path.startsWith('/api/')).map(r => r.path.split('/')[2]))]
    expect(areas.filter(a => !(a in REACH))).toEqual([])
    expect(Object.keys(REACH).filter(a => !areas.includes(a))).toEqual([])
    expect(Object.values(REACH).flat().filter((name, _, all) => /^[a-z_]+$/.test(name) && all.includes(name) && !tool(name))).toEqual([])
  })
  it('is on a screen that AI can open and read', () => {
    expect(SETTINGS_SECTIONS.map(s => s.key).filter(key => !lookAt(`/settings/${key}`).text)).toEqual([])
  })
})

describe('projects and segments', () => {
  it('are made, looked up and given to one record by name', async () => {
    await use('save_project', { name: 'Marketing', website: 'https://www.example.com/start' }); await use('save_project', { name: 'General' })
    await use('save_segment', { name: 'Dentists', projectId: 'marketing', status: 'on_hold', whoTheyAre: 'Two to ten people' })
    expect([project('Marketing').domain, segment('Dentists')]).toEqual(['example.com', expect.objectContaining({ projectId: project('Marketing').id, status: 'paused', icpSummary: 'Two to ten people' })])
    expect(await use('list_options', { kind: 'projects' })).toContain(`Marketing (projectId ${project('Marketing').id})`)
    expect(await use('list_options', { kind: 'segments' })).toContain('Dentists')
    const maya = createContact({ name: 'Maya Chen' }), acme = createCompany({ name: 'Acme' }), deal = createOpportunity({ name: 'Kitchen', stageId: listPipelines()[0].stages[0].id })
    await use('update_contact', { contactId: maya.id, segmentId: 'Dentists' }); await use('update_company', { companyId: acme.id, projectId: 'General' }); await use('update_opportunity', { opportunityId: deal.id, projectId: project('General').id })
    expect(getContact(maya.id)).toMatchObject({ projectId: project('Marketing').id, segmentId: segment('Dentists').id })
    expect([getCompany(acme.id).projectId, getOpportunity(deal.id).projectId]).toEqual(Array(2).fill(project('General').id))
    expect(await use('get_contact', { contactId: maya.id })).toContain('in the project Marketing, in the segment Dentists')
    expect([await use('find_companies', { projectId: 'General' }), await use('find_opportunities', { projectId: 'General' })]).toEqual([expect.stringContaining('Acme'), expect.stringContaining('Kitchen')])
    await use('update_contact', { contactId: maya.id, projectId: null })
    expect(getContact(maya.id)).toMatchObject({ projectId: null, segmentId: null })
  })
  it('say what there is when the name is wrong, and which one when two have it', async () => {
    const maya = listContacts({ search: 'Maya Chen' }).rows[0]
    await expect(use('update_contact', { contactId: maya.id, projectId: 'Sales' })).rejects.toThrow('There is no project called "Sales". There is: General, Marketing')
    await expect(use('save_project', { name: 'MARKETING' })).rejects.toThrow('already')
    await use('save_segment', { name: 'Dentists', projectId: 'General' })
    await expect(use('update_contact', { contactId: maya.id, segmentId: 'Dentists' })).rejects.toThrow('Several segments are called "Dentists"')
    await use('update_contact', { contactId: maya.id, projectId: 'General', segmentId: 'Dentists' })
    expect(getContact(maya.id).segmentId).toBe(listSegments({ projectId: project('General').id })[0].id)
    await use('delete_setup', { type: 'segment', id: getContact(maya.id).segmentId! })
  })
  it('can be the only one in view, archived and deleted, and what was in it stays', async () => {
    await use('switch_project', { projectId: 'Marketing' }); expect(getPref('active_project')).toBe(project('Marketing').id)
    await use('switch_project', { projectId: null }); expect(getPref('active_project')).toBeNull()
    await use('save_project', { projectId: 'General', archived: true }); expect(project('General').status).toBe('archived')
    await expect(use('switch_project', { projectId: 'General' })).rejects.toThrow('archived')
    expect(await use('delete_setup', { type: 'project', id: 'General' })).toContain('What is in it stays: 1 contact, 1 company, 1 opportunity')
    expect(project('General')).toBeUndefined()
  })
})

describe('many at once', () => {
  it('get a project, a source or a field of your own, and past 25 only after a yes', async () => {
    const people = Array.from({ length: 30 }, (_, i) => createContact({ name: `Person ${i}` })), ids = people.map(p => p.id), values = { 'contact.project_id': 'Marketing', 'contact.source': 'Fair' }
    expect([asks('change_many', { what: 'contacts', ids, values }), asks('change_many', { what: 'contacts', ids: ids.slice(0, 25), values })]).toEqual([true, false])
    expect(tool('change_many').title({ what: 'contacts', ids, values })).toBe('Set project to "Marketing" and source to "Fair" for 30 contacts')
    expect(await use('change_many', { what: 'contacts', ids, values })).toBe('Done. 30 of 30 changed')
    expect(getContact(ids[29])).toMatchObject({ projectId: project('Marketing').id, source: 'Fair' })
    expect(await use('find_contacts', { filters: { match: 'all', conditions: [{ field: 'contact.project_id', op: 'includes_any', value: ['Marketing'] }] } })).toMatch(/^30 found/)
    await use('change_many', { what: 'opportunities', all: true, values: { 'opportunity.stage_id': listPipelines()[0].stages[1].name } })
    expect(getOpportunity((await use('find_opportunities', {})).match(/deal=([\w-]+)/)![1]).stageId).toBe(listPipelines()[0].stages[1].id)
  })
  it('never guess whom or what is meant', async () => {
    await expect(use('change_many', { what: 'contacts', values: { 'contact.source': 'Fair' } })).rejects.toThrow('Say which contacts with one of these, and only one: ids, list, filters, all')
    const marketing = { match: 'all', conditions: [{ field: 'contact.project_id', op: 'includes_any', value: ['Marketing'] }] }
    await expect(use('change_many', { what: 'contacts', all: true, filters: marketing, values: { 'contact.source': 'Fair' } })).rejects.toThrow('only one')
    await expect(use('change_many', { what: 'companies', filters: marketing, values: { 'company.city': 'Austin' } })).rejects.toThrow('only one: ids, all')
    await expect(use('change_many', { what: 'contacts', all: true, values: { 'contact.email': 'a@example.com' } })).rejects.toThrow('cannot be changed for several at once')
    await expect(use('change_many', { what: 'companies', ids: ['nobody'], values: { 'company.city': 'Austin' } })).rejects.toThrow('Nothing fits that')
  })
})

describe('opportunities many at once', () => {
  const where = (field: string, op: string, value?: unknown) => ({ match: 'all', conditions: [{ field: `opportunity.${field}`, op, ...(value !== undefined && { value }) }] })
  it('are told apart by project, stage and pipeline, by name', async () => {
    const [sales] = listPipelines(), [first, second] = sales.stages
    await use('save_pipeline', { name: 'Second', stages: [{ name: first.name }, { name: second.name }] }); await use('save_project', { name: 'Solar' })
    const other = listPipelines().find(p => p.name === 'Second')!, make = (name: string, stageId: string, projectId?: string) => createOpportunity({ name, stageId, projectId }).id
    const inSolar = make('In Solar', first.id, project('Solar').id), free = make('Free', second.id), elsewhere = make('Elsewhere', other.stages[0].id)
    const fits = async (filters: object) => (await use('change_many', { what: 'opportunities', filters, values: { 'opportunity.source': crypto.randomUUID() } })).match(/of (\d+)/)![1]
    const all = (await use('find_opportunities', {})).match(/^\d+/)![0]
    expect([await fits(where('project_id', 'includes_any', ['Solar'])), await fits(where('project_id', 'is', 'Solar')), Number(await fits(where('project_id', 'is_empty')))]).toEqual(['1', '1', Number(all) - 1])
    expect(getOpportunity(inSolar).projectId).toBe(project('Solar').id)
    expect(Number(await fits(where('stage_id', 'includes_none', [first.name])))).toBe(Number(all) - 2)
    expect(await fits(where('pipeline_id', 'is', 'second'))).toBe('1')
    await expect(fits(where('stage_id', 'is', 'No such stage'))).rejects.toThrow('There is no stage called')
    await use('change_many', { what: 'opportunities', ids: [elsewhere], values: { 'opportunity.stage_id': second.name } }); expect(getOpportunity(elsewhere)).toMatchObject({ pipelineId: other.id, stageId: other.stages[1].id })
    await expect(use('change_many', { what: 'opportunities', ids: [elsewhere, free], values: { 'opportunity.stage_id': first.name } })).rejects.toThrow('Several pipelines have a stage')
  })
})

describe('what an agent and a teammate get of it', () => {
  it('is the name of a segment, and not what you wrote about it', async () => {
    await use('save_segment', { name: 'Gyms', notes: 'They haggle', whoDoesNotFit: 'Chains' })
    expect(await use('list_options', { kind: 'segments' })).toContain('They haggle')
    const agent = await tool('list_options').run({ kind: 'segments' }, { agentId: 'bot' }); expect(agent).toContain('Gyms'); expect(agent).not.toMatch(/haggle|Chains/)
  })
  it('is a change to their own notes', () => {
    const kim = { id: 'kim', role: 'member', rights: { write: true } } as unknown as Parameters<typeof toolLacks>[0], note = createNote({ body: 'Of the first person' })
    expect([toolLacks(kim, 'change_note', {}), toolLacks(kim, 'change_note', { noteId: note.id })]).toEqual([null, 'admin'])
  })
})

describe('what a card says before a yes', () => {
  it('names everything that changes', async () => {
    const maya = listContacts({ search: 'Maya Chen' }).rows[0], title = (name: string, args: object) => tool(name).title(args)
    expect(title('save_project', { projectId: 'Solar', website: 'solar.example', about: 'Panels' })).toBe('Change the project "Solar": website to "solar.example", what it is')
    expect(title('save_segment', { segmentId: 'Gyms', projectId: null, status: 'not_now', notes: 'x' })).toBe('Change the segment "Gyms" in no project: status to "not now", notes')
    expect(title('update_conversation', { contactId: maya.id, status: 'closed', unread: false })).toBe('Change the conversation with Maya Chen: close, mark as read')
    expect(title('update_conversation', { contactId: maya.id, unread: true })).toBe('Mark the conversation with Maya Chen as unread')
    expect(title('update_conversation', { contactId: maya.id, status: 'closed' })).toBe('Close the conversation with Maya Chen')
  })
})

describe('the rest of what had no tool', () => {
  it('brings back what was deleted, and finds and settles a second address', async () => {
    const tom = createContact({ name: 'Tom Reed', email: 'tom@example.com' })
    deleteContacts([tom.id]); await use('bring_back', { record: 'Tom Reed' }); expect(getContact(tom.id).name).toBe('Tom Reed')
    await expect(use('bring_back', { record: 'Nobody Here' })).rejects.toThrow('Nothing called "Nobody Here"')
    await use('save_addresses', { contactId: tom.id, add: ['tom.two@example.com'] }); expect(getContact(tom.id).additionalEmails).toEqual(['tom.two@example.com'])
    await expect(use('save_addresses', { contactId: tom.id, remove: ['tom@example.com'] })).rejects.toThrow('The main ones change with update_contact')
    await use('save_addresses', { contactId: tom.id, remove: ['Tom.Two@example.com'] }); expect(getContact(tom.id).additionalEmails).toEqual([])
    createContact({ name: 'Tom Reed', phone: '+14155550170' }); expect(await use('find_duplicates', {})).toContain('Tom Reed')
  })
  it('changes a planned message only for later, and a note', async () => {
    const ana = createContact({ name: 'Ana Ruiz', email: 'ana@example.com' }), m = await sendMessage({ contactId: ana.id, channel: 'email', subject: 'Hi', body: 'Old', scheduledAt: Date.now() + 86_400_000 })
    expect(tool('change_scheduled').risk).toBe('outbound')
    await use('change_scheduled', { messageId: m.id, sendAt: '2099-05-01T09:00', body: 'New & better' }); expect(getMessage(m.id)).toMatchObject({ status: 'scheduled', body: 'New & better', html: '<p>New &amp; better</p>' })
    await expect(use('change_scheduled', { messageId: m.id, sendAt: '2020-01-01T09:00' })).rejects.toThrow('over already')
    const note = createNote({ contactId: ana.id, body: 'Likes tea' }); await use('change_note', { noteId: note.id, body: 'Likes green tea', pinned: true })
    expect(listNotes({ contactId: ana.id })[0]).toMatchObject({ body: 'Likes green tea', pinned: true })
  })
  it('asks before it lets emails out again, tells every AI something, shows something in public or takes it away', async () => {
    await use('never_email', { add: ['acme.example'] }); expect(blockedAs('a@acme.example')).toBe('manual')
    expect([asks('never_email', { add: ['a.example'] }), asks('never_email', { remove: ['acme.example'] })]).toEqual([false, true])
    await use('never_email', { remove: ['ACME.example'] }); expect(blockedAs('a@acme.example')).toBeNull()
    await use('save_knowledge', { title: 'Prices', text: 'A visit is $90.' }); await use('save_knowledge', { source: 'prices', text: 'A visit is $95.' }); expect(listKnowledge().find(k => k.title === 'Prices')!.body).toBe('A visit is $95.')
    const form = makeForm({ kind: 'form', name: 'Quote' })
    expect(await use('list_forms', { formId: 'Quote', answers: true })).toContain('Nobody yet.')
    expect([asks('save_knowledge', { title: 'x' }), asks('change_website_chat', { greeting: 'Hi' }), asks('take_form_offline', { formId: form.id }), asks('save_calendar', { name: 'Intro', bookingPage: true }), asks('save_calendar', { name: 'Intro', reminders: { on: true } }), asks('save_calendar', { name: 'Intro' })]).toEqual([true, true, true, true, true, false])
    expect(TOOLS.find(t => t.name === 'delete_setup')!.risk).toBe('destructive')
    await use('delete_setup', { type: 'form', id: 'Quote' }); await use('delete_setup', { type: 'knowledge', id: 'Prices' }); expect(listKnowledge().some(k => k.title === 'Prices')).toBe(false)
  })
  it('sets when an agent starts', async () => {
    const bot = saveAgent(null, { name: 'Helper', instructions: 'x' }), starts = (wish: object) => use('change_agent', { agentId: 'Helper', starts: wish }).then(() => lookAt(`/agents/${bot.id}`).text)
    expect(await starts({ when: 'schedule', every: 'week', day: 'fri', time: '08:30' })).toContain('It starts every week at 08:30')
    expect(await starts({ when: 'customer_replied' })).toContain('It starts on customer replied')
    await expect(starts({ when: 'schedule', time: '8 am' })).rejects.toThrow('is not a time')
  })
})
