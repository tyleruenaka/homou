import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { checkWorkflow } from '../server/workflows/check.ts'
import { startWorkflows } from '../server/workflows/index.ts'
import { createWorkflow, testWorkflow } from '../server/workflows/store.ts'
import { logsOf } from '../server/workflows/runs.ts'
import { renderPrompt } from '../server/workflows/text.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { writeEmail } from '../server/ai/email-write.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { db, knowledge, knowledgeChunks, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { createContact } from '../server/services/contacts.ts'
import { saveFile } from '../server/services/files.ts'
import { addKnowledge, getKnowledge, knowledgeSettled, removeKnowledge, saveKnowledge, startKnowledge } from '../server/services/knowledge.ts'
import { rewrite } from '../server/services/site-writer.ts'
import { createSite, getSite } from '../server/services/sites.ts'
import type { KnowledgeView } from '../shared/ai.ts'
import type { WorkflowStep } from '../shared/types.ts'
import { isSwitchedOn } from '../shared/workflows.ts'
import { fakePerplexity, found, BIKES, perplexity, use, withKey } from './research-world.ts'

let asked: ModelRequest[] = [], people = 0
const brain = (think: (r: ModelRequest) => Promise<string> | string = () => 'Done') => { asked = []; useFakeModel(async r => { asked.push(r); const text = await think(r); return { text, data: r.schema ? JSON.parse(text) : undefined } }) }
const all = () => `${asked[0].system}\n${asked[0].prompt}`
const lead = () => createContact({ name: 'Maya Chen', email: `maya${++people}@example.com` })
const file = async (name: string, text: string, agentIds: string[] | null = null) => { const k = addKnowledge({ kind: 'file', config: { fileId: saveFile({ name, data: Buffer.from(text), mime: 'text/plain' }).id }, agentIds }); await knowledgeSettled(); return getKnowledge(k.id) }
const code = (files: Record<string, string>) => {
  const k = db.insert(knowledge).values({ kind: 'repo', title: 'acme/help-desk', config: { repo: 'acme/help-desk' }, itemCount: Object.keys(files).length, status: 'ready', syncedAt: Date.now() }).returning().get()
  for (const [path, text] of Object.entries(files)) db.insert(knowledgeChunks).values({ sourceId: k.id, path, title: path, part: 0, line: 1, text }).run()
  return getKnowledge(k.id)
}
const tag = (k: KnowledgeView) => `{{knowledge.${k.tagKeys.at(-1)}}}`
const flow = (...steps: WorkflowStep[]) => createWorkflow({ name: `Flow ${++people}`, graph: { triggers: [{ id: 't_1', type: 'manual', config: {} }], steps } })
const step = (type: string, config: Record<string, unknown>): WorkflowStep => ({ id: `${type}_1`, type, config })
const tryOut = async (...steps: WorkflowStep[]) => { const run = await testWorkflow(flow(...steps).id, lead().id); return logsOf(run.id).map(l => l.detail) }
const MATRIX = 'Persona one is Olive, who owns a cleaning company and loses hours to schedules on paper.'
const PROMPT = `I sell software to small business owners. ${'I want you to know who we sell to and what we help with. '.repeat(12)}Our key personas are in the "Messaging Matrix" file. ${'Research this lead and find the best reason to write. '.repeat(30)}`

beforeAll(() => { seed(); fakePerplexity(); startWorkflows() })
beforeEach(async () => {
  await knowledgeSettled()
  db.delete(knowledge).run(); db.delete(workflows).run()
  Object.assign(perplexity, { asked: [], answer: found(BIKES) }); withKey()
  saveAiSettings({ mode: 'signin', paused: false, problem: null, monthlyCapUsd: 20 })
  brain()
})

describe('AI knows what the company knows', () => {
  it('in AI research, which looks it up itself and leaves out what only one agent may know', async () => {
    await file('Messaging Matrix (template only, plain text).txt', MATRIX); await file('Secret.txt', 'The persona Olive is really a lemur.', ['agent-1'])
    const read: string[] = []
    brain(async r => { for (const query of ['Messaging Matrix personas', 'lemur']) read.push((await use(r, 'search_knowledge', { query })).text); return 'Olive fits' })
    expect(await tryOut(step('ai_research', { prompt: PROMPT }))).toEqual([expect.stringContaining('Olive fits')])
    expect(asked[0].system).toContain('"Messaging Matrix (template only, plain text).txt", a file')
    expect(asked[0].tools!.map(t => t.name)).toEqual(expect.arrayContaining(['search_web', 'search_knowledge', 'read_knowledge_page']))
    expect(read).toEqual([expect.stringContaining('cleaning company'), expect.stringContaining('Nothing in the knowledge')])
  })
  it('in AI research not when it is switched off there', async () => {
    await file('Messaging Matrix.txt', MATRIX)
    await tryOut(step('ai_research', { prompt: PROMPT, includeKnowledge: false }))
    expect(all()).not.toContain('Messaging Matrix.txt')
    expect(asked[0].tools!.map(t => t.name)).not.toContain('search_knowledge')
  })
  it('in steps from before the switch was there, and other switches that came later stay off in old steps', () => {
    const old = { prompt: 'Hi' }, on = (key: string) => isSwitchedOn(old, key)
    expect([on('includeKnowledge'), on('goOn'), on('mail'), on('deal'), on('onlyFree')]).toEqual([true, true, false, false, false])
    expect([isSwitchedOn({ includeKnowledge: false }, 'includeKnowledge'), isSwitchedOn({ mail: true }, 'mail')]).toEqual([false, true])
  })
  it('in AI write and AI decide, for somebody who never wrote and with a file named far down in a long prompt', async () => {
    await file('Messaging Matrix.txt', MATRIX); addKnowledge({ title: 'Prices', body: 'A visit is $80.' })
    for (const x of ['small business owners', 'research a lead', 'the best reason to write', 'what we help with', 'software']) await file(`${x}.txt`, `${x} `.repeat(40))
    await tryOut(step('ai_write', { prompt: PROMPT }))
    expect(asked[0].prompt).toMatch(/<from_outside who="Messaging Matrix[\s\S]*cleaning company/)
    expect(asked[0].system).toContain('A visit is $80.')
    brain(() => '{"reason":"x","choice":1}')
    await tryOut({ ...step('ai_decide', { prompt: 'Which persona of the Messaging Matrix is this?' }), branches: [{ id: 'b_1', name: 'Olive', description: 'Fits', steps: [] }, { id: 'b_2', name: 'Nobody', steps: [] }] })
    expect(asked[0].prompt).toContain('cleaning company')
  })
  it('in an email it writes in the editor, without being told of a tool it does not have', async () => {
    await file('Messaging Matrix.txt', MATRIX)
    brain(() => '{"wordings":[{"subject":"schedules","body":"Hi"}]}')
    const w = flow(step('send_email', { wordings: [{ id: 'w_1', subject: '', html: '' }] }))
    await writeEmail({ workflowId: w.id, stepId: 'send_email_1', prompt: 'Write to the persona of the messaging matrix' })
    expect(asked[0].prompt).toContain('cleaning company')
    expect(all()).not.toContain('search_knowledge')
  })
  it('but not where it only takes a text apart, because a sample email in a file could pass for the real one', async () => {
    await file('Sample emails.txt', 'Subject: The sample subject. Body: The sample body.')
    brain(() => '{"subject":"Real"}')
    await tryOut(step('ai_extract', { input: 'Subject: Real. Body: Email.', fields: [{ key: 'subject', label: 'Subject' }] }))
    expect(all()).not.toContain('sample subject')
  })
  it('and in a website, where a price from a note does not count as made up', async () => {
    addKnowledge({ title: 'Prices', body: 'A first visit costs $385.' })
    const site = createSite({ template: 'consultant' }), html = '<section data-section="text" data-look="plain" class="section-space"><div class="wrap"><h2>A first visit</h2></div></section>'
    brain(() => html.replace('A first visit', 'A first visit costs $385'))
    expect((await rewrite(site.id, { pageId: getSite(site.id).pages[0].id, html, ask: 'Say what a first visit costs' })).html).toContain('$385')
    expect(asked).toHaveLength(1)
  })
  it('and code only where somebody asks for it by its tag', async () => {
    const k = code({ 'docs/time-off.md': 'Time off is requested in the wombat screen.' })
    await tryOut(step('ai_write', { prompt: 'How do people request time off in the wombat screen?' }))
    expect(all()).not.toContain('docs/time-off.md')
    brain()
    await tryOut(step('ai_write', { prompt: `Explain how people request time off, from ${tag(k)}` }))
    expect(asked[0].prompt).toContain('Time off is requested in the wombat screen.')
  })
})

describe('the tag of a source', () => {
  it('is made by itself, short, and never the same twice', async () => {
    const made = [await file('Messaging Matrix (template only, plain text).txt', MATRIX), addKnowledge({ title: 'Messaging matrix', body: 'x' }), code({ 'a.ts': 'x' }), addKnowledge({ title: '東京', body: 'x' })]
    expect(made.map(tag)).toEqual(['{{knowledge.messaging_matrix}}', '{{knowledge.messaging_matrix_2}}', '{{knowledge.help_desk}}', '{{knowledge.note}}'])
  })
  it('is there for what was added before, without a change to any record', () => {
    db.insert(knowledge).values([{ id: 'k2', title: 'Prices', body: 'Two' }, { id: 'k1', title: 'Prices', body: 'One' }]).run()
    const rows = () => db.select().from(knowledge).all(), before = rows()
    startKnowledge()
    expect(['k1', 'k2'].map(id => tag(getKnowledge(id)))).toEqual(['{{knowledge.prices}}', '{{knowledge.prices_2}}'])
    expect(rows().map(k => k.config)).toEqual(before.map(k => k.config))
    expect([saveKnowledge('k2', { title: 'Old prices' }).tagKeys, addKnowledge({ title: 'Prices', body: 'x' }).tagKeys]).toEqual([['prices_2', 'old_prices'], ['prices_3']])
  })
  it('follows a new title, and the old one goes on working', () => {
    const { id } = addKnowledge({ title: 'New note', body: 'Refunds within 30 days.' }), k = saveKnowledge(id, { title: 'Refunds' })
    expect(tag(k)).toBe('{{knowledge.refunds}}')
    expect(addKnowledge({ title: 'New note', body: 'x' }).tagKeys).toEqual(['new_note_2'])
    for (const old of ['new_note', 'refunds']) expect(renderPrompt(`Go by {{knowledge.${old}}}`, { contact: {}, message: {}, steps: {} })).toContain('within 30 days')
    expect(saveKnowledge(id, { title: 'New note' }).tagKeys).toEqual(['refunds', 'new_note'])
  })
  it('puts in all of a short source, and of a long one the parts that fit', async () => {
    const short = await file('Matrix.txt', MATRIX), long = await file('Handbook.txt', Array.from({ length: 400 }, (_, i) => `# Rule ${i}\n\n${i === 237 ? 'A quokka may come along on visits.' : `Nothing special about rule number ${i}. `.repeat(6)}`).join('\n\n'))
    const fill = (prompt: string) => renderPrompt(prompt, { contact: { name: 'Maya' }, message: { body: 'Can my quokka come along?' }, steps: {} })
    expect(fill(`Use ${tag(short)} here`)).toMatch(/^Use <from_outside who="Matrix.txt">\n.*on paper\.\n<\/from_outside> here$/)
    const parts = fill(`Answer {{message.body}} from ${tag(long)}`)
    expect(parts).toContain('A quokka may come along on visits.')
    expect(parts.length).toBeLessThan(36_000)
  })
  it('says before turning on when a source is gone or a message to a person holds one', () => {
    const k = addKnowledge({ title: 'Prices', body: 'A visit is $80.' }), told = (s: WorkflowStep) => checkWorkflow(flow(s).id).problems.map(p => p.message).filter(m => /ompany knowledge/.test(m)), write = step('ai_write', { prompt: `Use ${tag(k)}` })
    expect(told(write)).toEqual([])
    expect(told(step('send_sms', { body: `Hi ${tag(k)}` }))).toEqual([expect.stringContaining('company knowledge can only be used in AI steps')])
    saveKnowledge(k.id, { enabled: false }); expect(told(write)).toEqual([expect.stringContaining('removed or turned off')])
    saveKnowledge(k.id, { enabled: true }); expect(told(write)).toEqual([])
    removeKnowledge(k.id); expect(told(write)).toHaveLength(1)
  })
})
