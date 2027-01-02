import { beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { conditionGroup } from '../shared/inputs.ts'
import { saveAgent, startAgent, getAgent } from '../server/ai/agents.ts'
import { TOOLS } from '../server/ai/all-tools.ts'
import { startChat } from '../server/ai/chat.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import type { ModelRequest } from '../server/ai/models.ts'
import { FILTERS, inReach, leanSchema, placed, TOPICS, topicsFor } from '../server/ai/toolbox.ts'
import { seed } from '../server/db/seed.ts'
import { createContact } from '../server/services/contacts.ts'
import { listTemplates } from '../server/services/lists.ts'

beforeAll(() => { seed(); saveAiSettings({ mode: 'signin' }) })
const schemaOf = (name: string) => leanSchema(TOOLS.find(t => t.name === name)!.input)
const sizeOf = (r: ModelRequest) => r.system.length + r.tools!.reduce((n, t) => n + t.name.length + t.description.length + JSON.stringify(leanSchema(t.input)).length, 0)
/** Asks one question and says what Claude was given for it. */
async function given(message: string, script: (r: ModelRequest) => Promise<unknown> = async () => {}, more: Partial<Parameters<typeof startChat>[0]> = {}) {
  let seen: ModelRequest | undefined
  useFakeModel(async r => { if (r.tools?.length) { seen = r; await script(r) } return { text: 'ok' } })
  const run = await startChat({ message, ...more }).finished
  return { r: seen!, names: seen!.tools!.map(t => t.name), run }
}
const call = (r: ModelRequest, name: string, args: unknown) => r.tools!.find(t => t.name === name)!.run(args)

describe('what goes along with a question', () => {
  it('has a place for every tool, and none that is gone', () => {
    const all = TOOLS.map(t => t.name)
    expect([...placed()].filter(n => !all.includes(n))).toEqual([])
    // Only for agents: Ask AI has nothing of its own to share.
    expect(all.filter(n => !placed().has(n))).toEqual(['share'])
  })
  const WEBSITES_AND_FORMS = 7_000, WHAT_IS_DONE_BY_HAND_TOO = 9_000
  it('stays small, also when a question is about several things, with room for the tools of websites and forms', async () => {
    const plain = sizeOf((await given('Hi')).r), much = sizeOf((await given('Compare the reply rate of my campaigns this month in a chart and book a call with everyone who answered')).r)
    expect(plain).toBeLessThan(18_000)
    expect(much).toBeLessThan(32_000)
    expect(TOOLS.reduce((n, t) => n + t.description.length + JSON.stringify(leanSchema(t.input)).length, 0)).toBeLessThan(44_000 + WEBSITES_AND_FORMS + WHAT_IS_DONE_BY_HAND_TOO)
  })
  it('says what filters look like once, and every op there is', async () => {
    const { r } = await given('Text everyone tagged warm lead')
    expect(r.system.split(FILTERS)).toHaveLength(2)
    for (const op of conditionGroup.shape.conditions.element.shape.op.options.filter(o => !o.includes('between'))) expect(FILTERS).toContain(op)
    for (const name of ['find_contacts', 'message_people', 'save_list']) expect(schemaOf(name).properties.filters).toEqual({ type: 'object', description: 'Filters' })
  })
  it('leaves out only what the check afterwards sees anyway', async () => {
    expect(schemaOf('create_task')).toMatchObject({ type: 'object', required: ['title'], properties: { title: { type: 'string' }, priority: { enum: ['none', 'low', 'medium', 'high'] }, contactId: { type: ['string', 'null'] } } })
    expect(schemaOf('label_answer').properties.interest).toMatchObject({ description: 'null takes the label off' })
    expect(schemaOf('save_field').properties).toHaveProperty('options')
    // What the sign-in gives Claude is the same, and lets everything through to that check.
    for (const t of TOOLS) {
      const { instance } = createSdkMcpServer({ name: 'crm', tools: [tool(t.name, t.description, (z.fromJSONSchema(leanSchema(t.input)) as z.ZodObject).shape, async () => ({ content: [] }))] })
      const { tools } = await (instance.server as any)._requestHandlers.get('tools/list')({ method: 'tools/list' }, {})
      expect([t.name, Object.keys(tools[0].inputSchema.properties ?? {}), tools[0].inputSchema.required ?? []]).toEqual([t.name, Object.keys(t.input.shape), leanSchema(t.input).required ?? []])
    }
    const asGiven = z.fromJSONSchema(schemaOf('find_contacts')) as z.ZodObject, filters = { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: 'Austin' }] }
    expect(asGiven.parse({ filters })).toEqual({ filters })
    expect((z.fromJSONSchema(schemaOf('create_contact')) as z.ZodObject).parse({ name: 'A', phone: null, custom: { size: 4 } })).toEqual({ name: 'A', phone: null, custom: { size: 4 } })
  })
})

describe('which tools come along', () => {
  const about = (message: string, path?: string, used: string[] = []) => topicsFor({ said: [message], path, used })
  it('goes by the question', () => {
    const wants: [string, string][] = [
      ['How many new leads came in this week?', 'run_report'], ['Which campaign gets the most replies?', 'workflow_stats'], ['Write a cold email campaign for dentists', 'write_emails'], ['Build me a dashboard about sales', 'build_dashboard'],
      ['Write an automation that welcomes new leads', 'draft_workflow'], ['Pause the outreach to dentists', 'switch_workflow'], ['Send 60% from the first mailbox', 'set_workflow_settings'], ['When someone books, text them the address', 'draft_workflow'], ['Make an agent that answers new leads', 'create_agent'], ['When am I free on Thursday?', 'free_times'], ['Move the appointment with Maya to 3 pm', 'update_appointment'],
      ['Tag everyone in Austin as local', 'tag_people'], ['Delete this contact', 'delete_record'], ['Add a stage before Won', 'save_pipeline'], ['Rename the tag vip to gold', 'save_tag'], ['Read the contract from Acme', 'read_file'], ['What happened with Maya last month?', 'get_activity'],
      ['Snooze this until Monday', 'update_conversation'], ['Which companies have gone quiet?', 'find_companies'], ['Send Maya my booking link', 'get_booking_link'], ['Take next Friday off', 'set_days_off'], ['Merge these two contacts', 'merge_contacts'], ['Build a website for my bakery', 'create_site'], ['Make the home page friendlier', 'change_site_file'], ['Add a form for quote requests', 'build_form'], ['Is my site ready for A2P?', 'scan_website'], ['Do not text Tom any more', 'set_do_not_disturb'],
      ['Set the project to Marketing for all 73 contacts', 'change_many'], ['Make a project called Roofs', 'save_project'], ['Add a segment for dentists', 'save_segment'], ['Show me only the Marketing project', 'switch_project'], ['Set the source of every contact to Fair', 'change_many'], ['Bring back the contact I deleted', 'bring_back'], ['Find duplicates', 'find_duplicates'],
      ['Maya has another email', 'save_addresses'], ['Move the planned text to Friday', 'change_scheduled'], ['Never email anybody at acme.com', 'never_email'], ['Write our prices into the company knowledge', 'save_knowledge'], ['Change the greeting of my website chat', 'change_website_chat'], ['Rename this file', 'change_file'], ['Fix the typo in that note', 'change_note'], ['Take the quote form offline', 'take_form_offline'],
    ]
    const missed = wants.filter(([q, name]) => !inReach(about(q))({ name })).map(([q, name]) => `${q}: ${name}`)
    expect(missed).toEqual([])
    expect(about('Hi')).toEqual([])
    expect(about('What is the capital of France?')).toEqual([])
  })
  it('goes by the screen and by what the chat was about', () => {
    expect(about('Make the second one shorter', '/workflows/x')).toEqual(['automations'])
    expect(about('And now make it blue', undefined, ['build_dashboard'])).toEqual(['dashboards'])
    expect(topicsFor({ said: ['yes do it', 'Switch on the welcome automation'], used: [] })).toEqual(['automations'])
    expect(about('How many campaign emails, meetings, companies, files, agents, tags and automations are there?')).toHaveLength(4)
  })
})

describe('the rest', () => {
  it('is one step away, and follows the same rules', async () => {
    const c = createContact({ name: 'Maya Chen', phone: '+14155550196' }), said: string[] = []
    const { names, run } = await given('Please save something for me', async r => {
      const got = await call(r, 'more_tools', { topics: ['setup', 'delete'] })
      said.push(got.text)
      said.push((await call(r, 'use_tool', { name: 'save_template', input: { name: 'Hello', channel: 'sms', body: 'Hi there' } })).text)
      said.push((await call(r, 'use_tool', { name: 'delete_record', input: { type: 'contact', id: c.id } })).text)
      said.push((await call(r, 'use_tool', { name: 'save_template', input: { body: '' } })).text)
      said.push((await call(r, 'use_tool', { name: 'read_password', input: {} })).text)
      said.push((await call(r, 'more_tools', { topics: ['nothing'] })).text)
    })
    expect(names).toEqual(expect.arrayContaining(['more_tools', 'use_tool', 'find_contacts']))
    expect(names).not.toContain('save_template')
    expect(said[0]).toMatch(/save_template: Writes or changes.*\ninput: \{"type":"object"/)
    expect(said[0]).toContain('delete_record')
    expect(said[0]).not.toContain('run_report')
    expect(listTemplates().find(t => t.name === 'Hello')!.body).toBe('Hi there')
    expect(said[2]).toContain('Not done yet')
    expect(said[4]).toContain('There is no tool "read_password"')
    expect(said[5]).toContain('topics')
    // Shown and remembered as the tool it was, and not as the way it was reached.
    expect(run.steps.flatMap(s => (s.type === 'tool' ? [`${s.name}:${s.status}`] : []))).toEqual(['save_template:done', 'delete_record:waiting', 'save_template:failed'])
  })
  it('is not there for an agent, which has exactly what it was given', async () => {
    let names: string[] = []
    useFakeModel(async r => { names = r.tools!.map(t => t.name); return { text: 'ok' } })
    const a = getAgent(saveAgent(null, { name: 'Bot', instructions: 'Help.', tools: [{ name: 'send_sms', mode: 'ask' }] }).id)
    await startAgent(a, { contactId: null, why: 'Test.', outside: false, depth: 0, byHand: true }).finished
    expect(names).toContain('send_sms')
    expect(names).not.toContain('use_tool')
    expect(names).not.toContain('more_tools')
    expect(Object.values(TOPICS).flatMap(t => t.tools).filter(n => names.includes(n) && TOOLS.find(t => t.name === n)!.risk !== 'read')).toEqual([])
  })
})
