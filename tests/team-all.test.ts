import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import type { ModelRequest } from '../server/ai/models.ts'
import { draftWorkflow } from '../server/ai/workflow-draft.ts'
import { app } from '../server/app.ts'
import { audit, db, notifications, sqlite, trash } from '../server/db/index.ts'
import { runAs } from '../server/lib/bus.ts'
import { RULES } from '../server/lib/rights.ts'
import { setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { notify } from '../server/services/activity.ts'
import { sendNotices } from '../server/services/notices.ts'
import { FIRST_ID, type TeamLogLine } from '../shared/team.ts'
import type { WorkflowGraph } from '../shared/types.ts'
import { FakeGoogle } from './google-fake.ts'
import { ADA, ask, DAY, KIM, makeTeam, NOW, put, SAM, SETS, SHARED, WORD } from './team-world.ts'

/** What only works once all parts of a team are together: the password before an account is connected, what the log says, AI with the steps for a team, and the jobs behind it. */
beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  makeTeam()
})
afterAll(() => { useFakeModel(null); vi.restoreAllMocks() })

const provedAt = (id: string, at: number) => sqlite.prepare('update sessions set proved_at = ? where member_id = ?').run(at, id)
const code = async (res: Response) => ((await res.json().catch(() => null)) as { code?: string } | null)?.code
const log = async () => (await (await ask(FIRST_ID, 'GET', '/team/log')).json()) as TeamLogLine[]
const said = async () => (await log()).map(l => [l.who?.id, l.what, l.detail?.text ?? l.detail?.name])

describe('connecting and disconnecting an account', () => {
  const routes = RULES.filter(r => r.mark === 'prove').map(r => [r.method, r.path.replace(/\*$/, '').replace(/^(\/ai\/companies)$/, '$1/openai/connect').replace(':company', 'openai')] as const)
  it.each(routes)('%s %s asks for the password again at the door for the team', async (method, at) => {
    const who = at.startsWith('/mailboxes') ? KIM : FIRST_ID
    provedAt(who, NOW - 60 * 60_000)
    const res = await ask(who, method === '*' ? 'POST' : method, at.replace(':id', SETS.kim.box), ['DELETE', 'GET'].includes(method) ? undefined : {})
    expect([res.status, await code(res)]).toEqual([403, 'prove'])
    provedAt(who, Date.now())
  })
  it('covers every account there is', () => {
    const all = routes.map(([method, at]) => `${method} ${at}`).join(' ')
    for (const part of ['supabase/connect', 'supabase/disconnect', 'cloud/connect', 'cloud/disconnect', 'google/app', 'phone/connect', 'phone/disconnect', 'github/connect', 'github/disconnect', 'search/connect', 'search/disconnect', 'ai/connect', 'ai/disconnect', 'DELETE /mailboxes', '/ai/companies']) expect(all).toContain(part)
  })
  it('says so in the window of Google, which cannot ask, and the page asks before it opens', async () => {
    provedAt(KIM, NOW - 60 * 60_000)
    expect(await code(await ask(KIM, 'POST', '/me/prove'))).toBe('prove')
    const page = await ask(KIM, 'GET', '/google/open?tag=t&mine=true')
    expect([page.status, await page.text()]).toEqual([200, expect.stringContaining('Type your password once more')])
    provedAt(KIM, Date.now())
    expect((await ask(KIM, 'POST', '/me/prove')).status).toBe(200)
  })
  it('never asks at the computer itself', async () => {
    const res = await app.request('http://localhost:4747/api/knowledge/github/disconnect', { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: '{}' }, { door: 'home' })
    expect(res.status).toBe(200)
  })
})

describe('an answer in somebody\'s inbox', () => {
  it('is labelled by whoever has that person, and only the label: the rest belongs to the automation', async () => {
    const member = { rights: {}, sees: 'own' }
    for (const [k, v] of Object.entries(member)) sqlite.prepare(`update members set ${k} = ? where id = ?`).run(typeof v === 'object' ? JSON.stringify(v) : v, KIM)
    const at = `/workflows/${SHARED.workflow}/people/update`, label = (id: string, more = {}) => ask(KIM, 'POST', at, { ids: [id], interest: 'interested', ...more })
    expect((await label(SETS.kim.person)).status).toBe(200)
    expect(sqlite.prepare('select interest from workflow_people where id = ?').pluck().get(SETS.kim.person)).toBe('interested')
    expect((await label(SETS.sam.person)).status).toBe(404)
    expect((await label(SETS.kim.person, { action: 'stop' })).status).toBe(403)
    expect((await ask(KIM, 'POST', at, { ids: [SETS.kim.person], action: 'stop' })).status).toBe(403)
  })
})

describe('the log', () => {
  it('says who deleted, erased, exported, connected and disconnected something, and how much', async () => {
    db.delete(audit).run()
    await ask(FIRST_ID, 'POST', '/knowledge/github/disconnect', {})
    await ask(SAM, 'POST', '/contacts/pick', { ids: [SETS.sam.contact], consent: true })
    // Only looking at them, such as for a bulk change, takes nothing away.
    await ask(SAM, 'POST', '/contacts/pick', { ids: [SETS.sam.contact] })
    await ask(SAM, 'POST', '/contacts/delete', { ids: [SETS.sam.contact] })
    expect((await ask(ADA, 'POST', '/trash/erase', { ids: [SETS.sam.contact] })).status).toBe(200)
    expect(await said()).toEqual([[ADA, 'erased', '1 contact'], [SAM, 'deleted', '1 contact'], [SAM, 'exported', '1 contact'], [FIRST_ID, 'disconnected', 'GitHub']])
    expect(JSON.stringify(await log())).not.toContain(WORD.sam)
  })
  it('leaves out what the CRM or an automation did', async () => {
    db.delete(audit).run()
    const { deleteContacts } = await import('../server/services/trash.ts')
    runAs({ actor: 'workflow', by: KIM, depth: 0 }, () => deleteContacts([SETS.nobody.contact]))
    expect(db.select().from(trash).where(eq(trash.id, SETS.nobody.contact)).get()).toBeTruthy()
    expect(await said()).toEqual([])
  })
})

describe('an automation from a sentence, with a team', () => {
  let asked: ModelRequest[] = []
  const claude = (answer: object) => { asked = []; useFakeModel(async r => { asked.push(r); return { text: JSON.stringify(answer) } }) }
  const step = (g: WorkflowGraph, type: string) => g.steps.find(s => s.type === type)!
  beforeAll(() => { saveAiSettings({ mode: 'key', paused: false, monthlyCapUsd: 1000, problem: null }) })
  it('hears of the team, and knows them by name', async () => {
    claude({ name: 'Share out', triggers: [{ type: 'contact_created', config: {} }], steps: [
      { id: 'assign_1', type: 'assign', config: { to: { kind: 'shared', people: [{ id: 'Kim Lee', share: 1 }, { id: SAM, share: 1 }] } } },
      { id: 'wait_reply_1', type: 'wait_reply', config: { from: 'teammate', timeout: { amount: 5, unit: 'minutes' } }, branches: [{ id: 'replied', steps: [] }, { id: 'timeout', steps: [{ id: 'notify_me_1', type: 'notify_me', config: { title: 'Nobody answered', to: { kind: 'admins' } } }] }] },
      { id: 'send_sms_1', type: 'send_sms', config: { body: 'Hi', sendAs: { kind: 'assigned', otherwise: 'skip' } } },
    ] })
    const { graph, notes } = await draftWorkflow({ prompt: 'Share new leads between Kim and Sam' })
    expect(notes).toBe('')
    expect(asked[0].system).toMatch(/- assign: /); expect(asked[0].prompt).toMatch(new RegExp(`Teammates: .*Kim Lee \\(id ${KIM}\\)`))
    expect(step(graph, 'assign').config).toMatchObject({ to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: true }, onlyFree: true })
    expect(step(graph, 'wait_reply').config).toMatchObject({ from: 'teammate', timeout: { amount: 5, unit: 'minutes' } })
    expect(step(graph, 'wait_reply').branches![1].steps[0].config.to).toEqual({ kind: 'admins' })
    expect(step(graph, 'send_sms').config.sendAs).toEqual({ kind: 'assigned', otherwise: 'skip' })
  })
  it('says when it was given somebody who is not here, and never gives everybody\'s contacts to somebody else instead', async () => {
    claude({ name: 'x', triggers: [], steps: [{ id: 'assign_1', type: 'assign', config: { to: { kind: 'member', id: 'Robin' } } }] })
    await draftWorkflow({ prompt: 'Give them to Robin' })
    expect(asked[1].prompt).toContain('There is no teammate called "Robin"')
  })
  it('keeps what nobody asked to change, also what was never chosen', async () => {
    const graph = { triggers: [], steps: [{ id: 'notify_me_1', type: 'notify_me', config: { title: 'New lead' } }, { id: 'send_sms_1', type: 'send_sms', config: { body: 'Hi', askWho: { kind: 'members', ids: [SAM] }, approve: true } }, { id: 'assign_1', type: 'assign', config: { to: { kind: 'field', path: 'call.answered_by' } } }] } as WorkflowGraph
    claude({ name: 'x', triggers: [], steps: [{ id: 'notify_me_1', type: 'notify_me', config: { title: 'New lead!' } }, { id: 'send_sms_1', type: 'send_sms', config: { body: 'Hello', approve: true } }, { id: 'assign_1', type: 'assign', config: { to: { kind: 'field', path: 'call.answered_by' } } }] })
    const next = (await draftWorkflow({ prompt: 'Friendlier', graph })).graph
    expect(step(next, 'notify_me').config).not.toHaveProperty('to')
    expect(step(next, 'send_sms').config).toMatchObject({ body: 'Hello', askWho: { kind: 'members', ids: [SAM] } })
    expect(step(next, 'assign').config.to).toEqual({ kind: 'field', path: 'call.answered_by' })
  })
})

describe('news', () => {
  it('that somebody does not want under the bell is read there from the start, and still goes by email', async () => {
    const google = await new FakeGoogle('info@example.com').start()
    try {
      pointAtFakeGoogle(google.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 })
      await google.setUp(app); expect(await google.signIn(app)).toMatchObject({ state: 'connected' }); stopAll()
      // Without it the summary of the day would be the news.
      setSetting('summaries_told', Object.fromEntries([FIRST_ID, ADA, KIM, SAM].flatMap(id => [-1, 0, 1].map(() => [id, new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })]))))
      db.delete(notifications).run()
      put('members', { id: 'lee', name: 'Lee Park', email: 'lee@example.com', role: 'member', sees: 'all', status: 'active', short: 'lee444', created_at: 4, notices: { given: { crm: false, email: true } } })
      runAs({ actor: 'me', by: SAM, depth: 0 }, () => notify('Sam gave you 3 contacts', { to: ['lee', KIM], kind: 'given' }))
      expect(db.select().from(notifications).all().map(n => [n.memberId, n.readAt !== null, n.mail]).sort()).toEqual([[KIM, false, 'due'], ['lee', true, 'due']])
      await sendNotices(Date.now() + 6 * 60_000)
      const mails = google.sent().map(m => [google.header(m.id, 'To'), google.header(m.id, 'From')])
      expect(mails.map(([to]) => to).sort()).toEqual(['kim@example.com', 'lee@example.com'])
      // From the business and not in the name of the first person.
      for (const [, from] of mails) expect(from).toBe('Acme <info@example.com>')
      expect(google.sent().map(m => m.raw).join()).not.toMatch(/Olive/)
    } finally { google.stop() }
  }, 30_000)
})
