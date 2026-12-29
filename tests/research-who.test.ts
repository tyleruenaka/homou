import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { ResearchWaiting } from '../shared/accounts.ts'
import { FIRST_ID } from '../shared/team.ts'
import type { WorkflowStep } from '../shared/types.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { removeSetting } from '../server/lib/settings.ts'
import { removeAccount, saveAccount } from '../server/services/accounts.ts'
import { workflowsSettled } from '../server/workflows/engine.ts'
import { createWorkflow, publish, saveWorkflow } from '../server/workflows/store.ts'
import { enroll } from './enroll.ts'
import { LINKED } from './research-world.ts'
import { ADA, ask, KIM, makeTeam, SETS } from './team-world.ts'

const ONLY = 'Only an owner can turn on an automation that uses signed-in accounts'
const research = (more: Partial<WorkflowStep> = {}): WorkflowStep => ({ id: 'ai_research_1', type: 'ai_research', config: { prompt: 'Look them up', accounts: [LINKED.id] }, ...more }), note: WorkflowStep = { id: 'add_note_1', type: 'add_note', config: { body: 'Hi' } }
const graph = (steps: WorkflowStep[]) => ({ triggers: [{ id: 't_1', type: 'manual', config: {} }], steps })
const make = (...steps: WorkflowStep[]) => createWorkflow({ name: 'Look up', graph: graph(steps) })
const said = async (who: string, method: string, to: string, body: unknown = {}) => { const got = await ask(who, method, to, method === 'GET' ? undefined : body); return { status: got.status, body: await got.json() as any } }
const problems = async (who: string, id: string, practice = '') => (await said(who, 'GET', `/workflows/${id}/check${practice}`)).body.problems.map((p: { stepId?: string; message: string }) => [p.stepId, p.message])

beforeAll(() => { makeTeam('all'); saveAiSettings({ mode: 'signin' }); useFakeModel(async () => ({ text: 'She runs a shop' })) })
beforeEach(() => { removeSetting('accounts'); removeSetting('search_key'); saveAccount(LINKED) })
afterAll(() => { useFakeModel(null); vi.restoreAllMocks() })

it('lets only an owner turn on what reads with their accounts, in practice too', async () => {
  const w = make(note, { id: 'split_1', type: 'split', config: {}, branches: [{ id: 'a', name: 'A', percent: 50, steps: [research()] }, { id: 'b', name: 'B', percent: 50, steps: [] }] })
  for (const who of [KIM, ADA]) for (const practice of [true, false]) {
    const { status, body } = await said(who, 'POST', `/workflows/${w.id}/publish`, { practice })
    expect([status, body.data.problems]).toEqual([422, [{ stepId: 'ai_research_1', message: ONLY }]])
  }
  expect((await said(FIRST_ID, 'POST', `/workflows/${w.id}/publish`)).body.status).toBe('published')
  saveWorkflow(w.id, { graph: graph([research({ config: { prompt: 'Read her messages', accounts: [LINKED.id] } })]) })
  expect((await said(KIM, 'POST', `/workflows/${w.id}/publish`)).status).toBe(422)
})
it('lets a teammate turn on what uses none, or has it switched off', async () => {
  for (const step of [research({ config: { prompt: 'Look them up' } }), research({ config: { prompt: 'Look them up', accounts: [] } }), research({ disabled: true })]) expect((await said(KIM, 'POST', `/workflows/${make(step, note).id}/publish`)).body.status).toBe('published')
})
it('lets only an owner try it, before anything runs', async () => {
  const w = make(note, research({ disabled: true })), contactId = SETS.kim.contact
  for (const who of [KIM, ADA]) expect(await said(who, 'POST', `/workflows/${w.id}/test`, { contactId, stepId: 'ai_research_1' })).toMatchObject({ status: 403, body: { code: 'no_right', error: 'Only an owner can try an automation that uses signed-in accounts' } })
  expect((await said(KIM, 'POST', `/workflows/${w.id}/test`, { contactId, stepId: 'add_note_1' })).body.status).toBe('completed')
  expect((await said(KIM, 'POST', `/workflows/${w.id}/test`, { contactId })).body.status).toBe('completed')
  saveWorkflow(w.id, { graph: graph([note, research()]) })
  expect((await said(KIM, 'POST', `/workflows/${w.id}/test`, { contactId })).status).toBe(403)
  expect((await said(FIRST_ID, 'POST', `/workflows/${w.id}/test`, { contactId })).body.status).toBe('completed')
})
it('says at the step when its account was removed', async () => {
  const w = make(research())
  expect(await problems(FIRST_ID, w.id)).toEqual([])
  removeAccount(LINKED.id)
  expect(await problems(FIRST_ID, w.id)).toEqual([['ai_research_1', 'AI research: "Accounts it can use" uses something that was deleted']])
})
it('tells the owner who waits and lets them go on, and says to a teammate whose computer it is', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 120_000)
  try {
    const w = publish(make(research({ config: { prompt: 'Look them up', accounts: [LINKED.id], goOn: false } })).id)
    enroll(w.id, { contactId: SETS.kim.contact }); await workflowsSettled()
    const { status, body } = await said(FIRST_ID, 'GET', '/accounts/waiting')
    expect([status, body as ResearchWaiting]).toEqual([200, { why: 'away', at: [{ workflowId: w.id, stepId: 'ai_research_1', name: 'Look up', people: 1 }], people: 1 }])
    expect((await said(KIM, 'GET', `/workflows/${w.id}/people`)).body.rows.map((p: { where: string }) => p.where)).toEqual(["Waiting for the owner's computer"])
    expect(await said(FIRST_ID, 'POST', '/accounts/resume')).toEqual({ status: 200, body: { people: 1 } })
  } finally { vi.useRealTimers() }
})
