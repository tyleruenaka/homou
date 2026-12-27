import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { WorkflowBranch, WorkflowGraph, WorkflowStep } from '../shared/types.ts'
import { eachStep } from '../shared/workflows.ts'
import { saveAiSettings } from '../server/ai/client.ts'
import { listApprovals } from '../server/ai/approvals.ts'
import { db, emailSends, mailboxes, workflowRuns } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { changesOf } from '../server/workflows/check.ts'
import { workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople, updatePeople } from '../server/workflows/people.ts'
import { getWorkflow, getRun, logsOf } from '../server/workflows/runs.ts'
import { publish, saveWorkflow } from '../server/workflows/store.ts'
import { at, box, clean, DAY, dice, fakeProvider, flow, goTo, HOUR, leadOf, MIN, person, run, runDays, world, ZONE } from './campaign-world.ts'

/** "Make changes live" while people are in the middle of it. */
vi.mock('../server/providers/google-sync.ts', async original => ({
  ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id),
  accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }),
}))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample || !db.select().from(mailboxes).all().length ? real.emailProvider(c as { sample: boolean }) : fakeProvider(id ?? 'main')), providerFor: (m: any, c: any) => (c.sample || m.provider === 'practice' || m.channel === 'sms' ? real.providerFor(m, c) : fakeProvider(m.mailboxId ?? 'main')) }
})
const page = vi.hoisted(() => ({ on: true }))
vi.mock('../server/providers/cloud.ts', async original => ({ ...await original<object>(), cloudReady: () => page.on, cloudUrl: () => (page.on ? 'https://page.example.com' : null), signKey: () => Buffer.alloc(32) }))
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async (domain: string) => !world.noMail.has(domain) }))
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

/** A Monday, 8 in the morning in New York. */
const START = at(2027, 6, 7, 8)
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  setSetting('practice_mode', true)
  saveAiSettings({ mode: null, paused: false, problem: null })
  clean()
})
afterEach(async () => { await settled(); vi.useRealTimers() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }
const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[]): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }) })
const b = (id: string, steps: WorkflowStep[] = [], more: Partial<WorkflowBranch> = {}): WorkflowBranch => ({ id, name: id, steps, ...more })
const mail = (n: number, config: Record<string, any> = {}) => s(`send_email_${n}`, { subject: `Subject ${n}`, html: `<p>Email ${n} for {{firstName}}</p>`, thread: 'new', ...config })
const pause = (amount: number, unit = 'days', n = 1) => s(`wait_${n}`, { mode: 'duration', duration: { amount, unit } })

const note = (n: number) => s(`add_note_${n}`, { body: `n${n}` })
const start = async (steps: WorkflowStep[], n: number, settings: Parameters<typeof flow>[1] = {}) => { const people = Array.from({ length: n }, () => person()), w = flow(steps, settings); await addPeople(w.id, { contactIds: people.map(p => p.id) }); return { w: publish(w.id), people } }
const live = (w: { id: string }, steps: WorkflowStep[], how: Parameters<typeof publish>[1] = { people: 'move' }) => { saveWorkflow(w.id, { graph: { triggers: [], steps } }); return publish(w.id, how) }
/** Asleep for a while, and then a few minutes awake. */
const later = async (ms: number) => { await goTo(Date.now() + ms); for (let i = 0; i < 4; i++) await goTo(Date.now() + MIN) }
const said = (c: { id: string }) => world.sent.filter(x => x.contactId === c.id).map(x => x.body.slice(0, 7))
beforeEach(() => { box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 }) })

it('puts people who stood at a deleted step on the next one that is still there', async () => {
  const { w, people: [c] } = await start([mail(1), pause(3), note(1), mail(2), pause(2, 'days', 2), mail(3)], 1)
  await run(at(2027, 6, 7, 10), MIN)
  saveWorkflow(w.id, { graph: { triggers: [], steps: [mail(1), mail(2), note(5), pause(2, 'days', 2), mail(3), mail(9)] } })
  expect(changesOf(w.id)).toEqual({ people: 1, finished: 0, gone: [{ stepId: 'wait_1', name: 'Wait 3 days', people: 1, next: 'Email 2' }], past: [] })
  publish(w.id, { people: 'move' })
  expect(leadOf(w.id, c.id)).toMatchObject({ stepId: 'send_email_2', status: 'active' })
  // An hour after the first one at the earliest.
  await run(at(2027, 6, 7, 12), MIN); expect(said(c)).toEqual(['Email 1', 'Email 2']); expect(world.sent[1].at - world.sent[0].at).toBeGreaterThanOrEqual(HOUR)
  await runDays(4, 10 * MIN); expect(said(c)).toEqual(['Email 1', 'Email 2', 'Email 3', 'Email 9'])
})
it('counts a changed wait from when it began, and leaves people on the old steps when told to', async () => {
  const steps = [mail(1), pause(3), mail(2)], { w, people: [c] } = await start(steps, 1)
  await run(at(2027, 6, 7, 10), MIN)
  expect(leadOf(w.id, c.id).nextAt).toBe(at(2027, 6, 10, 9))
  live(w, [mail(1), pause(4), mail(2)], {}); expect(leadOf(w.id, c.id).nextAt).toBe(at(2027, 6, 10, 9))
  publish(w.id, { people: 'move' }); expect(leadOf(w.id, c.id).nextAt).toBe(at(2027, 6, 11, 9))
  await runDays(1, 10 * MIN); live(w, [mail(1), pause(1), mail(2)]); expect(leadOf(w.id, c.id).nextAt).toBe(at(2027, 6, 8, 9))
  await run(at(2027, 6, 8, 10), MIN); expect(said(c)).toEqual(['Email 1', 'Email 2'])
})
it('does not send people back to a step that was added before them, and says how many are past it', async () => {
  const { w, people } = await start([mail(1), pause(1), mail(2), pause(3, 'days', 2), mail(3)], 3)
  await run(at(2027, 6, 7, 10), MIN); await runDays(2, 10 * MIN)
  saveWorkflow(w.id, { graph: { triggers: [], steps: [mail(1), pause(1), note(1), mail(8), mail(2), pause(3, 'days', 2), mail(3)] } })
  expect(changesOf(w.id)).toMatchObject({ people: 3, gone: [], past: [{ stepId: 'add_note_1', people: 3 }, { stepId: 'send_email_8', name: 'Email 2', people: 3 }] })
  // A new question is one thing, whatever is on its paths.
  const opened = { match: 'all' as const, conditions: [{ field: 'emails.send_email_1.opened', op: 'is_true' as const }] }, asked = { graph: { triggers: [], steps: [mail(1), pause(1), s('if_else_1', {}, [b('yes', [note(3), note(4)], { filters: opened }), b('none')]), mail(2), pause(3, 'days', 2), mail(3)] } }, then = getWorkflow(w.id).draft
  saveWorkflow(w.id, asked); expect(changesOf(w.id).past).toEqual([{ stepId: 'if_else_1', name: 'Did they open Email 1?', people: 3 }]); saveWorkflow(w.id, { graph: then })
  publish(w.id, { people: 'move' }); await runDays(4, 10 * MIN)
  for (const c of people) expect(said(c)).toEqual(['Email 1', 'Email 2', 'Email 3'])
})
it('brings people who were through to what was added at the end, only when asked, and nobody who left early', async () => {
  const steps = [mail(1), pause(1), mail(2)], { w, people: [c, gone] } = await start(steps, 2)
  await run(at(2027, 6, 7, 10), MIN); updatePeople(w.id, { ids: [leadOf(w.id, gone.id).id], action: 'stop' }); await runDays(2, 10 * MIN)
  const more = [...steps, pause(2, 'days', 2), mail(3)]
  saveWorkflow(w.id, { graph: { triggers: [], steps: more } }); expect(changesOf(w.id)).toMatchObject({ people: 0, finished: 1 })
  publish(w.id, { people: 'move' }); await runDays(4, 10 * MIN); expect(said(c)).toHaveLength(2)
  publish(w.id, { people: 'move', finished: true }); await runDays(2, 10 * MIN)
  expect(said(c)).toEqual(['Email 1', 'Email 2', 'Email 3']); expect(said(gone)).toEqual(['Email 1'])
})
it('withdraws a question about a step that is gone', async () => {
  const c = person(), w = publish(flow([s('send_sms_1', { body: 'May I?', approve: true }), note(1)]).id); const d = person({ phone: '+14155550142' }); await addPeople(w.id, { contactIds: [d.id] }); void c
  await goTo(at(2027, 6, 7, 10)); expect(listApprovals('pending')).toHaveLength(1)
  live(w, [note(1)]); expect(listApprovals('pending')).toEqual([]); await goTo(at(2027, 6, 7, 10, 1)); expect(leadOf(w.id, d.id).status).toBe('done')
})
it('waits for an email that is on its way before it moves anyone', async () => {
  const { w, people: [c] } = await start([mail(1), pause(1), mail(2)], 1); await goTo(at(2027, 6, 7, 9))
  let done = false; world.fail = () => { if (!done) { done = true; live(w, [mail(1), pause(2, 'days', 3), mail(4)], { people: 'move', finished: true }) } return null }
  await run(at(2027, 6, 7, 9, 5), MIN)
  expect(said(c)).toEqual(['Email 1']); expect(leadOf(w.id, c.id)).toMatchObject({ stepId: 'wait_3', nextAt: at(2027, 6, 9, 9) })
  await runDays(3, 10 * MIN); expect(said(c)).toEqual(['Email 1', 'Email 4'])
  // Also when it was their last one, and something new comes behind it.
  const x = await start([mail(1)], 1); done = false; world.fail = () => { if (!done) { done = true; live(x.w, [mail(1), pause(1), mail(5)], { people: 'move', finished: true }) } return null }
  await run(Date.now() + 10 * HOUR, MIN); await runDays(2, 10 * MIN); expect(said(x.people[0])).toEqual(['Email 1', 'Email 5'])
  // Everything they still had to do is gone, and nobody said they should go on.
  world.fail = () => null; vi.setSystemTime(at(2027, 6, 14, 1)); const y = await start([mail(1), pause(1), mail(2)], 1); await run(Date.now() + 10 * HOUR, 5 * MIN); live(y.w, [mail(1), pause(2, 'days', 3), mail(4)]); expect(leadOf(y.w.id, y.people[0].id).status).toBe('done')
})
it('follows new sending hours at once, for everyone who waits', async () => {
  const { w, people: [c] } = await start([mail(1), pause(1), mail(2)], 1); await run(at(2027, 6, 7, 10), MIN)
  saveWorkflow(w.id, { settings: { sending: { windows: [{ days: ['thu'], start: '15:00', end: '16:00' }] } } })
  expect(leadOf(w.id, c.id).nextAt).toBe(at(2027, 6, 10, 15))
})
it('keeps everybody in one piece through 300 random changes', async () => {
  const roll = dice(23), pick = <T>(all: T[]) => all[Math.floor(roll() * all.length)]
  let n = 0
  const make = (depth = 0): WorkflowStep => { n++; const r = roll(); return r < 0.4 ? mail(n, { thread: roll() < 0.4 ? 'reply' : 'new' }) : r < 0.7 ? pause(1 + Math.floor(roll() * 2), 'days', n) : r < 0.85 || depth > 1 ? note(n) : s(`split_${n}`, {}, [b(`x${n}`, some(depth + 1), { percent: 50 }), b(`y${n}`, some(depth + 1), { percent: 50 })]) }
  const some = (depth = 0) => Array.from({ length: 1 + Math.floor(roll() * 3) }, () => make(depth))
  const change = (g: WorkflowStep[]) => {
    const steps = structuredClone(g), lists: WorkflowStep[][] = [steps]; eachStep(steps, x => { for (const y of x.branches ?? []) lists.push(y.steps) })
    for (let i = 0; i < 1 + roll() * 3; i++) { const l = pick(lists), k = Math.floor(roll() * (l.length + 1)), r = roll(); if (r < 0.4) l.splice(k, 0, make(1)); else if (r < 0.75 && l.length) l.splice(Math.min(k, l.length - 1), 1); else if (l.length > 1) l.push(l.shift()!); else for (const x of l) if (x.type === 'wait') x.config = { ...x.config, duration: { amount: 1 + Math.floor(roll() * 3), unit: 'days' } } }
    return steps.length ? steps : [note(++n)]
  }
  db.update(mailboxes).set({ gapMin: 1, dailyLimit: 500 }).run()
  vi.spyOn(console, 'error')
  for (let round = 0; round < 60; round++) {
    let steps: WorkflowStep[] = [mail(++n), ...some(), ...some()]
    const { w, people } = await start(steps, 3, { sending: { dailyLimit: 1000, windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], start: '00:00', end: '24:00' }] } })
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < 5; i++) await later(roll() < 0.5 ? 3 * HOUR : 5 * MIN)
      steps = change(steps); live(w, steps, { people: 'move', finished: roll() < 0.5 })
    }
    for (let i = 0; i < 60; i++) await later(7 * HOUR)
    const runs = db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all()
    // Everyone is through, on the newest steps, and got every email once at most.
    expect(runs.map(r => [r.status, r.reason]), JSON.stringify(steps)).toEqual(Array(people.length).fill(['completed', null]))
    const sent = db.select({ who: emailSends.contactId, step: emailSends.stepId }).from(emailSends).where(and(eq(emailSends.workflowId, w.id), sql`sent_at > 0`)).all().map(x => `${x.who} ${x.step}`)
    expect(new Set(sent).size).toBe(sent.length)
    db.run(sql`delete from messages`); db.run(sql`delete from email_sends`); db.run(sql`delete from workflows`)
  }
  expect(console.error).not.toHaveBeenCalled(); vi.restoreAllMocks()
}, 900_000)
