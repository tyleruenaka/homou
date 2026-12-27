import { describe, expect, it } from 'vitest'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import { emailStatusOf, saysEmailStatus } from '../shared/leads.ts'
import type { WorkflowGraph, WorkflowStep } from '../shared/types.ts'
import { emailFields, emailsAList, emailsBefore, emailSteps, findProblems, fromEmails, newStep, onlyEmailsAhead, stepDef, threadOf, TRIGGERS, withWordings, wordingsOf } from '../shared/workflows.ts'

const mail = (id: string, config: Record<string, unknown> = {}): WorkflowStep => ({ id, type: 'send_email', config: { thread: 'reply', subject: '', html: '<p>Hi</p>', ...config } })
const step = (type: string, id = `${type}_1`, config: Record<string, unknown> = {}): WorkflowStep => ({ id, type, config })
const split = (id: string, paths: Record<string, WorkflowStep[]>): WorkflowStep => ({ id, type: 'split', config: {}, branches: Object.entries(paths).map(([name, steps]) => ({ id: name.toLowerCase(), name, percent: 50, steps })) })
const graph = (...steps: WorkflowStep[]): WorkflowGraph => ({ triggers: [], steps })
const before = (g: WorkflowGraph, id: string) => emailsBefore(g, id)

describe('wordings', () => {
  it('reads and writes them, A in the step itself', () => {
    const one = mail('a1', { subject: 'Hello' })
    expect(wordingsOf(one)).toEqual([{ id: 'a', subject: 'Hello', html: '<p>Hi</p>' }])
    const two = withWordings(one, [...wordingsOf(one), { id: 'b', subject: 'Hey', html: '<p>Yo</p>' }])
    expect(two.config).toEqual({ thread: 'reply', subject: 'Hello', html: '<p>Hi</p>', others: [{ id: 'b', subject: 'Hey', html: '<p>Yo</p>' }] })
    expect(wordingsOf(two).map(w => w.id)).toEqual(['a', 'b'])
  })
  it('moves B up with its own id when A is deleted, and leaves the rest of the step alone', () => {
    const two = withWordings(mail('a1', { subject: 'A', cc: 'x@example.com' }), [{ id: 'a', subject: 'A', html: '1' }, { id: 'b', subject: 'B', html: '2' }]), left = withWordings(two, wordingsOf(two).slice(1))
    expect(left.config).toEqual({ thread: 'reply', cc: 'x@example.com', subject: 'B', html: '2', wordingId: 'b' })
    expect(wordingsOf(left)).toEqual([{ id: 'b', subject: 'B', html: '2' }])
  })
})

describe('emails before a step', () => {
  it('goes down a plain list, and names the emails', () => {
    const g = graph(mail('e1'), step('wait'), { ...mail('e2'), name: 'The nudge' }, mail('e3'))
    expect(emailSteps(g).map(e => [e.number, e.name])).toEqual([[1, 'Email 1'], [2, 'The nudge'], [3, 'Email 3']])
    expect(before(g, 'e1')).toEqual({ ids: [], always: false, without: [] })
    expect(before(g, 'e3')).toEqual({ ids: ['e1', 'e2'], always: true, without: [] })
  })
  it('knows which path brings none', () => {
    const g = graph(split('s1', { Yes: [step('create_task')], No: [mail('e1')] }), mail('e2'))
    expect(before(g, 'e2')).toEqual({ ids: ['e1'], always: false, without: ['Yes'] })
    const both = graph(split('s1', { Yes: [mail('e1')], No: [mail('e2')] }), mail('e3'))
    expect(before(both, 'e3')).toEqual({ ids: ['e1', 'e2'], always: true, without: [] })
    // Inside a path only what came before the split counts.
    expect(before(both, 'e2').ids).toEqual([])
    // An email before the split is one on every path.
    expect(before(graph(mail('e0'), ...g.steps), 'e2')).toEqual({ ids: ['e0', 'e1'], always: true, without: [] })
  })
  it('names the path inside a path, and none when no path has an email', () => {
    expect(before(graph(split('s1', { Yes: [split('s2', { Left: [mail('e1')], Right: [] })], No: [] }), mail('e2')), 'e2').without).toEqual(['Right', 'No'])
    expect(before(graph(split('s1', { Yes: [], No: [] }), mail('e1')), 'e1')).toEqual({ ids: [], always: false, without: [] })
  })
  it('leaves out a path that ends', () => {
    const g = graph(split('s1', { Yes: [step('end')], No: [mail('e1')] }), mail('e2'))
    expect(before(g, 'e2')).toEqual({ ids: ['e1'], always: true, without: [] })
  })
  it('leaves out an email that is switched off, and what is inside a split that is', () => {
    expect(before(graph({ ...mail('e1'), disabled: true }, mail('e2')), 'e2').ids).toEqual([])
    expect(before(graph({ ...split('s1', { Yes: [mail('e1')], No: [mail('e2')] }), disabled: true }, mail('e3')), 'e3').ids).toEqual([])
  })
  it('follows a jump back until nothing new turns up', () => {
    const g = graph(step('wait'), mail('e1'), mail('e2'), split('s1', { Again: [step('go_to', 'go_to_1', { stepId: 'wait_1' })], Done: [] }))
    expect(before(g, 'e1')).toEqual({ ids: ['e1', 'e2'], always: false, without: [] })
    expect(before(g, 'e2')).toEqual({ ids: ['e1', 'e2'], always: true, without: [] })
  })
  it('follows a jump ahead', () => {
    const g = graph(split('s1', { Skip: [step('go_to', 'go_to_1', { stepId: 'e2' })], Stay: [] }), mail('e1'), mail('e2'))
    expect(before(g, 'e2')).toMatchObject({ ids: ['e1'], always: false })
  })
  it('follows a jump right into a path that nobody reaches otherwise', () => {
    const jump = (id: string, stepId: string) => step('go_to', id, { stepId })
    const g = graph(mail('e1'), split('s1', { Yes: [jump('j1', 'e2')], No: [jump('j2', 'e3')] }), split('s2', { P: [mail('e2')], Q: [mail('e3')] }), mail('e4'))
    expect(before(g, 'e2')).toEqual({ ids: ['e1'], always: true, without: [] })
    expect(before(g, 'e4')).toEqual({ ids: ['e1', 'e2', 'e3'], always: true, without: [] })
  })
  it('counts on nobody at a goal, because people jump there from anywhere above', () => {
    const g = graph(split('s1', { Yes: [mail('e1'), step('wait', 'wait_1'), step('end')], No: [] }), step('wait', 'wait_2'), step('goal'), mail('e2'))
    expect(before(g, 'e2')).toMatchObject({ ids: ['e1'], always: false })
    expect(before(g, 'e2').without).toContain('Goal')
  })
})

describe('threads', () => {
  it('is what the step says, except for a reply to nothing', () => {
    const g = graph(mail('e1'), mail('e2'), mail('e3', { thread: 'new' }), mail('e4', { thread: undefined }))
    expect(g.steps.map(s => threadOf(g, s))).toEqual(['new', 'reply', 'new', undefined])
  })
  it('asks for a subject only where there is one', () => {
    const said = (...steps: WorkflowStep[]) => findProblems(graph(...steps)).map(p => p.message)
    expect(said(mail('e1'), mail('e2'))).toEqual(['Email 1 has no subject'])
    expect(said(mail('e1', { subject: 'Hi' }), mail('e2'))).toEqual([])
    expect(said(mail('e1', { subject: 'Hi', others: [{ id: 'b', subject: ' ', html: '<p>&nbsp;</p>' }] }))).toEqual(['Email 1, wording B, has no subject', 'Email 1, wording B, has no text'])
    expect(said(mail('e1', { subject: 'Hi', html: '<img src="x">' }))).toEqual([])
    // Made before there was a choice: it always has its own.
    expect(said(mail('e1', { subject: 'Hi' }), mail('e2', { thread: undefined }))).toEqual(['Email 2 has no subject'])
  })
  it('needs nothing that starts it', () => expect(findProblems(graph(mail('e1', { subject: 'Hi' })))).toEqual([]))
})

describe('what is ahead', () => {
  it('sees a text in the rest of its list, around it and on another path', () => {
    const only = (...steps: WorkflowStep[]) => onlyEmailsAhead(graph(...steps), 'e1')
    expect(only(mail('e1'), step('wait'), mail('e2'), step('end'))).toBe(true)
    expect(only(mail('e1'), step('wait'), step('send_sms'))).toBe(false)
    expect(only(mail('e1'), { ...step('send_sms'), disabled: true })).toBe(true)
    expect(only(mail('e1'), split('s1', { Yes: [mail('e2')], No: [step('create_task')] }))).toBe(false)
    expect(only(split('s1', { Yes: [mail('e1')], No: [step('send_sms')] }), mail('e2'))).toBe(true)
    expect(only(split('s1', { Yes: [mail('e1')], No: [] }), step('add_tag'))).toBe(false)
  })
  it('looks at all of it when there is a jump ahead', () => {
    const jump = step('go_to', 'go_to_1', { stepId: 'send_sms_1' })
    expect(onlyEmailsAhead(graph(step('send_sms'), mail('e1'), jump), 'e1')).toBe(false)
    expect(onlyEmailsAhead(graph(mail('e0'), mail('e1'), jump), 'e1')).toBe(true)
  })
})

describe('emails as steps', () => {
  it('puts days between them, and answers in the same thread when there is no subject', () => {
    const steps = fromEmails([
      { waitDays: 5, wordings: [{ subject: 'One', html: '1' }, { subject: 'Uno', html: '1b' }] }, { waitDays: 3, wordings: [{ subject: '', html: '2' }] },
      { id: 'mine', waitDays: 0, wordings: [{ id: 'x', subject: 'New', html: '3' }] }, { waitDays: 1, thread: 'reply', wordings: [{ subject: 'Not used', html: '4' }] },
    ])
    expect(steps.map(s => s.id)).toEqual(['send_email_1', 'wait_1', 'send_email_2', 'mine', 'wait_2', 'send_email_3'])
    expect(steps.filter(s => s.type === 'wait').map(s => s.config.duration)).toEqual([{ amount: 3, unit: 'days' }, { amount: 1, unit: 'days' }])
    expect(emailSteps(graph(...steps)).map(e => e.step.config.thread)).toEqual(['new', 'reply', 'new', 'reply'])
    expect(wordingsOf(steps[0]).map(w => [w.id, w.subject])).toEqual([['a', 'One'], ['b', 'Uno']])
    expect(wordingsOf(steps[3])).toEqual([{ id: 'x', subject: 'New', html: '3' }])
    expect(findProblems(graph(...steps))).toEqual([])
  })
  it('is an email campaign with pacing and an email', () => {
    const settings = { allowReentry: false, stopOnResponse: true }, sending = { ...DEFAULT_SENDING, timezone: 'UTC' }
    expect(emailsAList({ settings: { ...settings, sending }, draft: graph(mail('e1')) })).toBe(true)
    expect(emailsAList({ settings: { ...settings, sending }, draft: graph(step('send_sms')) })).toBe(false)
    expect(emailsAList({ settings: { ...settings, sending: null }, draft: graph(mail('e1')) })).toBe(false)
  })
  it('offers what became of the emails before it', () => {
    const g = graph(mail('e1'), step('if_else'), mail('e2'))
    expect(emailFields(g, 'if_else_1').map(f => [f.path, f.label, f.kind])).toEqual([['emails.e1.opened', 'They opened Email 1', 'checkbox'], ['emails.e1.clicked', 'They clicked a link in Email 1', 'checkbox'], ['emails.e1.answered', 'They replied to Email 1', 'checkbox'], ['emails.e1.sent', 'They got Email 1', 'checkbox']])
    expect(emailFields(g, 'e1')).toEqual([])
  })
})

it('offers no trigger that is only kept for old automations, and starts a new email in its own thread', () => {
  expect(TRIGGERS.filter(t => t.hidden).map(t => t.type)).toEqual(['manual'])
  expect(newStep(graph(), 'send_email').config).toEqual({ thread: 'new', approve: false })
  expect(['add_to_campaign', 'stop_campaign'].map(stepDef)).toEqual([undefined, undefined])
})

describe('what a lead file says about an address', () => {
  it('knows the columns', () => {
    expect(['Email Status', 'Verification Status', 'Email Confidence', 'Primary Email Catch-all Status', 'Catch-all', 'email_verification', 'ZeroBounce Status', 'Email Verified'].map(saysEmailStatus)).toEqual(Array(8).fill(true))
    expect(['Email', 'Status', 'Secondary Email Status', 'Email Verified At', 'Primary Email Verification Source', 'Phone Status', 'Company Email Status', 'Lead Status'].map(saysEmailStatus)).toEqual(Array(8).fill(false))
  })
  it.each([
    [{ 'Email Status': 'Verified' }, 'valid'], [{ 'Email Status': 'Unverified' }, 'unknown'], [{ 'Email Status': 'Extrapolated' }, 'unknown'], [{ 'Email Status': 'INVALID' }, 'invalid'], [{ 'Verification Status': 'accept_all' }, 'catch_all'], [{ 'Email Status': 'catchall' }, 'catch_all'],
    [{ 'Email Status': 'Verified', 'Primary Email Catch-all Status': 'Catch-all' }, 'catch_all'], [{ 'Email Status': 'Verified', 'Primary Email Catch-all Status': 'Not Catch-all' }, 'valid'], [{ 'Catch-all': 'true' }, 'catch_all'], [{ 'Catch-all': 'false' }, null],
    [{ 'Email Status': 'Verified', 'Email Confidence': '0.4' }, 'valid'], [{ 'Email Confidence': '0.97' }, 'valid'], [{ 'Email Confidence': '62%' }, 'unknown'], [{ 'Email Status': '' }, null], [{ 'Email Status': 'do_not_mail' }, 'invalid'], [{ Status: 'invalid' }, null],
  ])('%j is %s', (row, status) => expect(emailStatusOf(row as Record<string, string>)).toBe(status))
})
