import { describe, expect, it, vi } from 'vitest'
import { nowFields } from '../shared/fields.ts'
import type { Workflow, WorkflowGraph, WorkflowStep } from '../shared/types.ts'
import { eachStep, fromEmails, newStep, newTrigger } from '../shared/workflows.ts'
import { WORKFLOW_TEMPLATES } from '../shared/workflow-templates.ts'
import { cardText, conditionText, filterText, NO_NAMES, scheduleText, stepLine, stepTitle, triggerText, whenText, withEmails, type Names } from '../web/src/features/workflows/describe.ts'
import { Draft } from '../web/src/features/workflows/draft.ts'
import { compare, find, freshCopy, insertStep, lastEmails, moveStep, problemsOf, removeStep, updateStep } from '../web/src/features/workflows/graph.ts'
import { layoutGraph, neighbour, neighbourLine } from '../web/src/features/workflows/layout.ts'

const EMPTY: WorkflowGraph = { triggers: [], steps: [] }
const step = (type: string, id: string, config = {}): WorkflowStep => ({ ...newStep(EMPTY, type), id, config })
/** text_1, an if/else with a text and an AI step in its first path, then a wait. */
function sample(): WorkflowGraph {
  const split = newStep(EMPTY, 'if_else')
  split.branches![0].steps = [step('ai_write', 'ai_write_1', { prompt: 'Hi' }), step('send_sms', 'send_sms_2', { body: '{{steps.ai_write_1.text}}' })]
  return { triggers: [{ ...newTrigger('contact_created'), id: 't_a' }], steps: [step('send_sms', 'send_sms_1', { body: 'Hello' }), split, step('wait', 'wait_1', { mode: 'duration', duration: { amount: 1, unit: 'days' } })] }
}
const ids = (g: WorkflowGraph) => { const out: string[] = []; eachStep(g.steps, s => { out.push(s.id) }); return out }
const inside = (g: WorkflowGraph) => ({ parent: 'if_else_1', branch: g.steps.find(s => s.id === 'if_else_1')!.branches![0].id })

describe('editing the tree', () => {
  it('moves a step within its list, into a branch and out again', () => {
    const g = sample()
    expect(ids(moveStep(g, 'send_sms_1', { parent: null, branch: null, index: 3 }))).toEqual(['if_else_1', 'ai_write_1', 'send_sms_2', 'wait_1', 'send_sms_1'])
    const nested = moveStep(g, 'wait_1', { ...inside(g), index: 1 })
    expect(ids(nested)).toEqual(['send_sms_1', 'if_else_1', 'ai_write_1', 'wait_1', 'send_sms_2'])
    expect(ids(moveStep(nested, 'wait_1', { parent: null, branch: null, index: 0 }))).toEqual(['wait_1', 'send_sms_1', 'if_else_1', 'ai_write_1', 'send_sms_2'])
  })
  it('never moves a step into itself, and dropping it where it was changes nothing', () => {
    const g = sample()
    expect(moveStep(g, 'if_else_1', { ...inside(g), index: 0 })).toBe(g)
    expect(moveStep(g, 'if_else_1', { parent: null, branch: null, index: 1 })).toBe(g)
    expect(moveStep(g, 'if_else_1', { parent: null, branch: null, index: 2 })).toBe(g)
  })
  it('keeps untouched steps as the same object', () => {
    const g = sample(), next = updateStep(g, 'send_sms_2', s => ({ ...s, name: 'New' }))
    expect(find(next, 'send_sms_2')!.step.name).toBe('New')
    expect(next.steps[0]).toBe(g.steps[0])
    expect(next.steps[1]).not.toBe(g.steps[1])
    expect(find(g, 'send_sms_2')!.step.name).toBeUndefined()
  })
  it('copies with new ids, and what points inside the copy follows', () => {
    const g = sample(), copy = freshCopy(g, g.steps[1]), next = insertStep(g, { parent: null, branch: null, index: 2 }, copy)
    expect(new Set(ids(next)).size).toBe(ids(next).length)
    expect(copy.branches![0].steps[1].config.body).toBe('{{steps.ai_write_2.text}}')
    expect(copy.branches![0].id).not.toBe(g.steps[1].branches![0].id)
    expect(copy.branches!.at(-1)!.id).toBe('none')
  })
  it('points out results of steps that are gone', () => {
    const g = sample()
    expect(problemsOf(g).some(p => p.stepId === 'send_sms_2')).toBe(false)
    expect(problemsOf(removeStep(g, 'ai_write_1'))).toContainEqual({ stepId: 'send_sms_2', message: 'Send text: uses the result of a step that is no longer here' })
  })
  it('a copied question about an email in the copy follows it, and one about a deleted email is pointed out', () => {
    const mail = step('send_email', 'send_email_1', { subject: 'Hi', html: '<p>x</p>' }), asks = { ...newStep(EMPTY, 'if_else') }
    asks.branches = [{ id: 'b_1', name: 'Yes', filters: { match: 'all', conditions: [{ field: 'emails.send_email_1.opened', op: 'is_true' }] }, steps: [] }, { id: 'none', name: 'No', steps: [] }]
    const around = { ...newStep(EMPTY, 'split'), branches: [{ id: 'b_2', name: 'Path A', percent: 100, steps: [mail, asks] }] }, g: WorkflowGraph = { triggers: [], steps: [around] }, copy = freshCopy(g, around)
    expect(copy.branches![0].steps[1].branches![0].filters!.conditions[0].field).toBe('emails.send_email_2.opened')
    expect(problemsOf(g).some(p => p.message.includes('no longer here'))).toBe(false)
    expect(problemsOf(removeStep(g, 'send_email_1'))).toContainEqual({ stepId: 'if_else_1', message: 'If / else: asks about an email that is no longer here' })
  })
  it('knows which email a reply answers', () => {
    const mail = (id: string) => step('send_email', id, { subject: 'x', html: 'x' }), wait = (id: string) => step('wait', id), fork = (...paths: WorkflowStep[][]) => ({ ...newStep(EMPTY, 'split'), id: 'fork', branches: paths.map((steps, i) => ({ id: `b${i}`, name: `${i}`, steps })) })
    const before = (steps: WorkflowStep[], id = 'last') => lastEmails({ triggers: [], steps }, id)
    expect(before([mail('a'), wait('w'), mail('b'), mail('last')])).toEqual(['b'])
    expect(before([mail('a'), fork([mail('b')], [wait('w')]), mail('last')])).toEqual(['a', 'b'])
    expect(before([mail('a'), fork([mail('b')], [mail('c')]), mail('last')])).toEqual(['b', 'c'])
    expect(before([mail('a'), fork([mail('b'), step('end', 'e')], []), mail('last')])).toEqual(['a'])
    expect(before([wait('w'), mail('last')])).toEqual([])
    // Going back up brings the emails below along, and a goal can be reached from anywhere above it.
    expect(before([mail('a'), mail('last'), mail('c'), step('go_to', 'g', { stepId: 'last' })])).toEqual(['a', 'c'])
    expect(before([mail('a'), mail('b'), step('goal', 'g'), mail('last')])).toEqual(['a', 'b'])
  })
  it('points out conditions that were left half made', () => {
    const g = sample(), half = { match: 'all' as const, conditions: [{ field: 'contact.type', op: 'includes_any' as const, value: [] }] }
    const next = { ...updateStep(g, 'if_else_1', s => ({ ...s, branches: s.branches!.map((b, i) => (i ? b : { ...b, filters: half })) })), triggers: [{ ...g.triggers[0], filters: half }] }
    expect(problemsOf(next).filter(p => p.message.includes('no value yet')).map(p => p.stepId ?? p.triggerId)).toEqual(['t_a', 'if_else_1'])
    expect(problemsOf({ ...g, triggers: [{ ...g.triggers[0], filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is_empty' }] } }] }).some(p => p.triggerId)).toBe(false)
  })
  it('says what a rewrite changed', () => {
    const g = sample()
    const after = insertStep(updateStep(removeStep(g, 'wait_1'), 'send_sms_1', s => ({ ...s, config: { body: 'Hey' } })), { ...inside(g), index: 0 }, step('add_tag', 'add_tag_1', { tagIds: [] }))
    expect(compare(g, after)).toEqual({ added: ['add_tag_1'], changed: ['send_sms_1'], removed: ['Wait'] })
    const same = updateStep(g, 'ai_write_1', s => ({ ...s, config: { fallback: '', includeNotes: true, prompt: s.config.prompt } }))
    expect(compare(g, same).changed).toEqual([])
  })
})

describe('layout', () => {
  const overlaps = (g: WorkflowGraph) => {
    const { boxes } = layoutGraph(g)
    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).map(b => `${a.id} on ${b.id}`))
  }
  it('never puts two things on top of each other, however deep', () => {
    let g = sample()
    for (let i = 0; i < 6; i++) g = insertStep(g, { ...inside(g), index: 1 }, freshCopy(g, g.steps[1]))
    expect(ids(g).length).toBeGreaterThan(60)
    expect(overlaps(g)).toEqual([])
    for (const t of WORKFLOW_TEMPLATES) expect(overlaps(t.graph)).toEqual([])
  })
  it('has a place to add before, between and after every step, and none after an end', () => {
    const adds = (g: WorkflowGraph) => layoutGraph(g).boxes.filter(b => b.kind === 'add').length
    expect(adds(sample())).toBe(4 + 3 + 1)
    expect(adds({ triggers: [], steps: [step('end', 'end_1')] })).toBe(1)
    expect(adds(EMPTY)).toBe(1)
  })
  it('always has a place for people, and next to what starts it when there is a list too', () => {
    const kinds = (g: WorkflowGraph, people = false) => layoutGraph(g, people).boxes.filter(b => b.kind === 'people' || b.kind === 'trigger').map(b => b.kind)
    expect(kinds(EMPTY)).toEqual(['people'])
    expect(kinds(sample())).toEqual(['trigger'])
    expect(kinds(sample(), true)).toEqual(['people', 'trigger'])
    expect(overlaps({ ...sample(), triggers: [newTrigger('contact_created'), newTrigger('note_added')] })).toEqual([])
  })
  it('only shows the "+" at the end and in empty paths until the mouse is near', () => {
    const loud = layoutGraph(sample()).boxes.filter(b => b.kind === 'add' && !b.quiet).map(b => b.id)
    expect(loud).toEqual(['add:if_else_1:none:0', 'add:::3'])
  })
  it('goes line by line through the list, also into the paths', () => {
    const g = sample(), order = ['t_a', 'send_sms_1', 'if_else_1', 'ai_write_1', 'send_sms_2', 'wait_1']
    expect(order.map(id => neighbourLine(g, id, 'ArrowDown'))).toEqual([...order.slice(1), null])
    expect(neighbourLine(g, 'wait_1', 'ArrowUp')).toBe('send_sms_2')
    expect(neighbourLine(g, null, 'ArrowDown')).toBe('t_a')
  })
  it('walks between cards with the arrow keys', () => {
    const l = layoutGraph(sample())
    expect(neighbour(l, null, 'ArrowDown')).toBe('t_a')
    expect(neighbour(l, 't_a', 'ArrowDown')).toBe('send_sms_1')
    expect(neighbour(l, 'if_else_1', 'ArrowDown')).toBe('ai_write_1')
    expect(neighbour(l, 'send_sms_2', 'ArrowDown')).toBe('wait_1')
    expect(neighbour(l, 'wait_1', 'ArrowDown')).toBeNull()
  })
})

describe('plain words', () => {
  const names: Names = { ...NO_NAMES, field: path => ({ 'contact.first_name': { path, label: 'First name', kind: 'text' as const }, 'contact.type': { path, label: 'Type', kind: 'select' as const, options: [{ value: 'lead', label: 'Lead' }] } })[path] }
  const on = (type: string, config = {}) => triggerText({ ...newTrigger(type), config: { ...newTrigger(type).config, ...config } }, names)
  it('says what starts a workflow', () => {
    expect(on('customer_replied', { channel: 'sms', contains: 'price, demo' })).toBe('Someone texts you and says "price" or "demo"')
    expect(on('call_ended', { direction: 'in', status: 'missed' })).toBe('You miss a call')
    expect(on('schedule', { schedule: { every: 'week', day: 'fri', time: '17:30' } })).toBe('Every Friday at 5:30 PM')
    expect(on('stale_opportunity')).toBe('An opportunity sits in one stage for 7 days')
    expect(scheduleText({ every: 'day', time: '00:00', weekdaysOnly: true })).toBe('Every weekday at 12:00 AM')
  })
  it('says what a step does, with merge tags by name', () => {
    const g = sample()
    expect(stepLine(step('send_sms', 'x', { body: 'Hi {{contact.first_name | there}}, thanks' }), g, names)).toBe('Hi [First name], thanks')
    expect(stepLine(find(g, 'send_sms_2')!.step, g, names)).toBe('[AI text]')
    expect(stepLine(g.steps[2], g, names)).toBe('1 day')
    expect(conditionText({ field: 'contact.type', op: 'includes_any', value: ['lead'] }, names)).toBe('Type is Lead')
    expect(conditionText({ field: 'right_now.clock', op: 'not_between', value: { start: '09:00', end: '17:30' } }, { ...NO_NAMES, field: path => nowFields.find(f => f.path === path) })).toBe('Time of day is outside 9:00 AM to 5:30 PM')
    expect(stepLine(step('update_fields', 'x', { values: [{ field: 'contact.type', value: 'lead' }, { field: 'contact.first_name', value: '' }] }), g, names)).toBe('Set Type to Lead and clear First name')
  })
  it('names emails by their place, waits by their length and questions by what they ask', () => {
    const emails = fromEmails([{ waitDays: 0, wordings: [{ subject: 'quick question', html: '<p>Hi</p>' }] }, { waitDays: 3, wordings: [{ subject: '', html: '<p>Just checking</p>' }] }, { waitDays: 2, thread: 'reply', wordings: [{ subject: '', html: '' }] }])
    const asks = { ...newStep(EMPTY, 'if_else'), branches: [{ id: 'b', name: 'Yes', filters: { match: 'all' as const, conditions: [{ field: `emails.${emails[0].id}.clicked`, op: 'is_true' as const }] }, steps: [] }, { id: 'none', name: 'No', steps: [] }] }
    const g: WorkflowGraph = { triggers: [], steps: [...emails, asks] }, n = withEmails(NO_NAMES, g), said = (s: WorkflowStep) => { const { title, parts, todo } = cardText(s, g, n); return [title, parts.map(p => p.text).join(''), !!todo] }
    expect(g.steps.map(said)).toEqual([['Email 1', 'quick question', false], ['Wait 3 days', '', false], ['Email 2', 'Same thread, Just checking', false], ['Wait 2 days', '', false], ['Email 3', 'Same thread, still empty', true], ['Did they click a link in Email 1?', '', false]])
    expect(stepTitle({ ...emails[0], name: 'Hello' }, g, n)).toBe('Hello')
    // Words that take turns: the card shows the first ones, never the way it is written.
    const turns = { ...emails[0], config: { ...emails[0].config, subject: '{{RANDOM | tool sprawl at {{contact.company_name}} | quick question}}' } }
    expect(stepLine(turns, { triggers: [], steps: [turns] }, NO_NAMES)).toMatch(/^tool sprawl at [^|{}]+$/)
    expect(conditionText({ field: `emails.${emails[0].id}.opened`, op: 'is_false' }, n)).toBe('They did not open Email 1')
    expect(conditionText({ field: 'emails.gone.opened', op: 'is_true' }, n)).toBe('Something about a deleted email')
    expect(stepTitle(step('create_task', 'x', { type: 'call' }), g, n)).toBe('Call task')
  })
  it('has no loose ends: nothing deleted in quotes, no small print on a yes or no, no capitals in the middle', () => {
    expect(triggerText({ ...newTrigger('automation_event'), config: { workflowId: 'gone', what: 'replied' } }, NO_NAMES)).toBe('Someone in a deleted automation replies')
    const names: Names = { ...NO_NAMES, field: path => ({ 'contact.type': { path, label: 'Type', kind: 'select', group: '' }, 'contact.last_inbound_at': { path, label: 'Last heard from', kind: 'date', group: '' } } as never)[path] }
    expect(filterText({ match: 'all', conditions: [{ field: 'contact.type', op: 'is_empty' }, { field: 'contact.last_inbound_at', op: 'is_empty' }] }, names)).toBe('Type is empty and last heard from is empty')
    const ask = (n: number) => ({ ...newStep({ triggers: [], steps: [] }, 'if_else'), name: 'Did they open an email?', branches: Array.from({ length: n }, (_, i) => ({ id: `${i}`, name: `${i}`, steps: [] })) })
    expect([ask(2), ask(3)].map(s => cardText(s, { triggers: [], steps: [s] }, NO_NAMES).parts.length)).toEqual([0, 1])
  })
  it('says when it starts, in the middle of a line', () => {
    expect(['contact_created', 'customer_replied', 'birthday', 'opportunity_created'].map(t => whenText(newTrigger(t), names))).toEqual(['When a contact is added', 'When someone texts or emails you', 'When it is someone\'s birthday, at 9:00 AM', 'When an opportunity is added'])
    expect(whenText({ ...newTrigger('birthday'), config: { daysBefore: 2, time: '09:00' } }, names)).toBe('2 days before a birthday, at 9:00 AM')
  })
  it('has words for every step and trigger in the templates', () => {
    for (const t of WORKFLOW_TEMPLATES) { for (const x of t.graph.triggers) expect(triggerText(x, names)).toMatch(/^[A-Z].{8}/); eachStep(t.graph.steps, s => { expect(stepLine(s, t.graph, names)).toBeTruthy() }) }
  })
})

describe('saving', () => {
  const wf = (draft: WorkflowGraph, updatedAt = 1) => ({ id: 'w', name: 'Test', draft, settings: {}, updatedAt }) as Workflow
  it('waits for a pause, saves once, and undoes typing as one change', async () => {
    vi.useFakeTimers()
    const sent: unknown[] = [], d = new Draft(wf(sample()), async p => { sent.push(p); return wf(p.graph!, 2) })
    for (const body of ['H', 'He', 'Hey']) d.edit(g => updateStep(g, 'send_sms_1', s => ({ ...s, config: { body } })), 'send_sms_1.body')
    expect(d.state.save).toBe('saving')
    await vi.advanceTimersByTimeAsync(700)
    expect(sent).toHaveLength(1)
    expect(d.state.save).toBe('saved')
    d.undo()
    expect(find(d.graph, 'send_sms_1')!.step.config.body).toBe('Hello')
    d.redo()
    expect(find(d.graph, 'send_sms_1')!.step.config.body).toBe('Hey')
    vi.useRealTimers()
  })
  it('saves in between while someone keeps typing, so the preview keeps up', async () => {
    vi.useFakeTimers()
    let sent = 0
    const d = new Draft(wf(sample()), async p => { sent++; return wf(p.graph!, sent) })
    for (let i = 0; i < 20; i++) { d.edit(g => updateStep(g, 'send_sms_1', s => ({ ...s, config: { body: 'x'.repeat(i + 1) } })), 'send_sms_1.body'); await vi.advanceTimersByTimeAsync(150) }
    expect(sent).toBeGreaterThanOrEqual(2)
    expect(sent).toBeLessThanOrEqual(3)
    await vi.advanceTimersByTimeAsync(500)
    d.undo()
    expect(find(d.graph, 'send_sms_1')!.step.config.body).toBe('Hello')
    vi.useRealTimers()
  })
  it('keeps what could not be saved and tries again', async () => {
    let broken = true
    const sent: any[] = [], d = new Draft(wf(sample()), async p => { if (broken) throw new Error('No'); sent.push(p); return wf(sample(), 2) })
    d.setName('Renamed')
    await expect(d.flush()).rejects.toThrow('No')
    expect(d.state.save).toBe('failed')
    broken = false
    d.edit(g => removeStep(g, 'wait_1'))
    await d.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].name).toBe('Renamed')
    expect(ids(sent[0].graph)).not.toContain('wait_1')
  })
  it('takes over a change made elsewhere, but never over unsaved work', async () => {
    const d = new Draft(wf(sample()), async p => wf(p.graph!, 5))
    d.adopt(wf(EMPTY, 2))
    expect(d.graph).toEqual(EMPTY)
    d.edit(() => sample())
    d.adopt(wf(EMPTY, 9))
    expect(d.graph.steps).toHaveLength(3)
    await d.flush()
    d.adopt(wf(EMPTY, 4))
    expect(d.graph.steps).toHaveLength(3)
  })
})
