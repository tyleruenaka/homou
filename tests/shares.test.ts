import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { EmailSettings, WorkflowBranch, WorkflowStep } from '../shared/types.ts'
import { saveAiSettings } from '../server/ai/client.ts'
import { app } from '../server/app.ts'
import { db, mailboxes, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { dealer, letGo } from '../server/workflows/boxes.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { getWorkflow } from '../server/workflows/runs.ts'
import { createWorkflow, publish, saveWorkflow, summaryOf } from '../server/workflows/store.ts'
import { at, box, clean, dice, fakeProvider, flow, HOUR, leadOf, MIN, person, run, runDays, world, ZONE } from './campaign-world.ts'

/** From which mailbox a person gets the emails of an automation: taking turns, or by set shares. */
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

const boxesFor = (w: { id: string }) => db.all<{ box: string | null; n: number }>(sql`select mailbox_id box, count(*) n from workflow_people where workflow_id = ${w.id} group by 1 order by 2 desc`)
const firsts = () => world.sent.filter(x => x.body.startsWith('Email 1')), by = (list: { mailbox: string }[]) => Object.fromEntries([...Map.groupBy(list, x => x.mailbox)].map(([id, x]) => [id, x.length]))
const list = async (steps: WorkflowStep[], n: number, shares: Record<string, number> | null, settings: Parameters<typeof flow>[1] = {}) => { const people = Array.from({ length: n }, () => person()), w = flow(steps, { ...settings, email: { mailboxes: ['a', 'b', 'c'], shares, ...settings.email } }); await addPeople(w.id, { contactIds: people.map(p => p.id) }); return { people, w: publish(w.id) } }

it('gives 50/30/20 as 5, 3 and 2 in every ten, and any split exactly at every hundred', () => {
  for (const id of ['a', 'b', 'c']) box(id)
  const split = (shares: Record<string, number>, n: number) => { const w = { ...flow([mail(1)]), settings: { ...flow([mail(1)]).settings, email: { shares, sharesSince: 0 } } } as ReturnType<typeof flow>, next = dealer(w, Object.keys(shares)); return Array.from({ length: n }, () => next()!) }
  const tens = split({ a: 50, b: 30, c: 20 }, 100)
  for (let i = 0; i < 100; i += 10) expect(['a', 'b', 'c'].map(id => tens.slice(i, i + 10).filter(x => x === id).length)).toEqual([5, 3, 2])
  const roll = dice(5)
  for (let round = 0; round < 200; round++) {
    const ids = Array.from({ length: 2 + Math.floor(roll() * 5) }, (_, i) => `m${i}`), shares: Record<string, number> = {}
    let left = 100
    ids.forEach((id, i) => { shares[id] = i === ids.length - 1 ? left : Math.floor(roll() * (left + 1)); left -= shares[id] })
    const got = split(shares, 300), seen: Record<string, number> = Object.fromEntries(ids.map(id => [id, 0]))
    got.forEach((id, i) => {
      seen[id]++
      for (const x of ids) expect(Math.abs(seen[x] - shares[x] * (i + 1) / 100), `${JSON.stringify(shares)} at ${i + 1}`).toBeLessThan(1.6)
      if ((i + 1) % 100 === 0) for (const x of ids) expect(seen[x]).toBe(shares[x] * (i + 1) / 100)
    })
  }
})
it('never moves people of a full or paused mailbox, and says how many wait for it', async () => {
  box('a', { gapMin: 1, dailyLimit: 5 }); box('b', { gapMin: 1 }); box('c', { gapMin: 1 })
  const { w } = await list([mail(1), pause(1), mail(2, { thread: 'reply' })], 60, { a: 50, b: 30, c: 20 })
  await run(at(2027, 6, 7, 12), MIN)
  // The busiest one stops at its limit. The others go on with their own people, and nobody new goes to a because it is free or not.
  expect(by(firsts()).a).toBe(5); expect(by(firsts()).b).toBeGreaterThanOrEqual(18)
  expect(boxesFor(w)).toEqual([{ box: 'a', n: 30 }, { box: 'b', n: 18 }, { box: 'c', n: 12 }])
  expect(summaryOf(w.id).holdUp).toMatchObject({ text: '25 people wait for a@send.example.com, which has sent all it may today', mailboxId: 'a', action: 'share_out' })
  db.update(mailboxes).set({ paused: true }).where(eq(mailboxes.id, 'a')).run()
  await runDays(2, 10 * MIN)
  expect(by(firsts()).a).toBe(5)
  expect(summaryOf(w.id).holdUp).toMatchObject({ text: '30 people wait for a@send.example.com, which is paused', mailboxId: 'a', action: 'share_out' })
  // "Share them over the others": everyone it still has, also those it already wrote to, and in the thread they know.
  expect(letGo(w.id, 'a')).toBe(30)
  expect(boxesFor(w).map(x => x.box).sort()).toEqual(['b', 'c'])
  await runDays(4, 10 * MIN)
  const moved = world.sent.filter(x => x.mailbox === 'a').map(x => x.contactId)
  for (const id of moved) { const [, second] = world.sent.filter(x => x.contactId === id); expect(second.mailbox).not.toBe('a'); expect(second.subject).toBe('Re: Subject 1') }
  expect(world.sent.length).toBe(120)
  await expect((async () => letGo(flow([mail(1)], { email: { mailboxes: ['b'] } }).id, 'b'))()).rejects.toThrow('None of its other mailboxes')
})
it('counts only people who get an email: paths without one and drop-outs leave no hole', async () => {
  for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
  const half = s('split_1', {}, [b('writes', [mail(1)], { percent: 50 }), b('calls', [s('add_note_1', { body: 'x' })], { percent: 50 })])
  const { w } = await list([half], 200, { a: 50, b: 30, c: 20 }, { sending: { dailyLimit: 1000 } })
  await run(at(2027, 6, 7, 15), MIN)
  const n = world.sent.length, got = by(world.sent)
  expect(n).toBeGreaterThan(70)
  for (const [id, share] of [['a', 0.5], ['b', 0.3], ['c', 0.2]] as const) expect(Math.abs(got[id] - n * share)).toBeLessThanOrEqual(1.5)
  expect(boxesFor(w)[0].box).toBeNull()
  // Dealt a mailbox and out before the first email: the next one takes that place.
  clean(); vi.setSystemTime(START); for (const id of ['a', 'b']) box(id, { gapMin: 1, gapExtra: 0 })
  const x = await list([mail(1)], 100, { a: 60, b: 40 }, { email: { mailboxes: ['a', 'b'] }, sending: { dailyLimit: 1000 } }), quit = x.people.filter((_, i) => i % 4 === 1)
  for (const p of quit) db.run(sql`insert into blocklist (id, value, reason, created_at) values (${p.id}, ${p.email}, 'manual', 1)`)
  db.update(mailboxes).set({ dailyLimit: 100 }).run(); await run(at(2027, 6, 7, 12), MIN)
  expect(by(world.sent)).toEqual({ a: 45, b: 30 })
}, 120_000)
it('lets a mailbox that is taken out finish its people, and deals the rest again from now', async () => {
  for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1, gapExtra: 0, dailyLimit: 10 })
  const { w, people } = await list([mail(1), pause(1), mail(2, { thread: 'reply' })], 60, { a: 50, b: 50 }, { email: { mailboxes: ['a', 'b'] } })
  await run(at(2027, 6, 7, 12), MIN)
  expect(by(firsts())).toEqual({ a: 10, b: 10 })
  const wrote = world.sent.filter(x => x.mailbox === 'a').map(x => x.contactId)
  saveWorkflow(w.id, { settings: { email: { mailboxes: ['b', 'c'], shares: { b: 20, c: 80 } } } })
  // Everyone in line has a new one at once.
  const inLine = people.filter(p => leadOf(w.id, p.id).where.startsWith('In line') && !leadOf(w.id, p.id).firstEmailAt)
  expect(inLine.length).toBeGreaterThan(5); expect(inLine.every(p => ['b', 'c'].includes(leadOf(w.id, p.id).mailboxId!))).toBe(true)
  await runDays(5, 10 * MIN)
  for (const id of wrote) expect(world.sent.filter(x => x.contactId === id).map(x => x.mailbox)).toEqual(['a', 'a'])
  const later = firsts().slice(20)
  expect(later.some(x => x.mailbox === 'a')).toBe(false)
  expect(by(later).c / later.length).toBeGreaterThan(0.7); expect(by(later).c / later.length).toBeLessThan(0.9)
})
it('asks for shares that name exactly its mailboxes, and warns when one takes much longer', async () => {
  box('a', { dailyLimit: 2 }); box('b', { dailyLimit: 30 }); box('c')
  const { w } = await list([mail(1)], 100, { a: 50, b: 50 }, { email: { mailboxes: ['a', 'b'] } })
  expect(checkWorkflow(w.id).warnings.map(x => x.message)).toContainEqual(expect.stringMatching(/^a@send.example.com needs about 3\d days for its share, the other \d$/))
  for (const email of [{ shares: { a: 50, c: 50 } }, { shares: { a: 100 } }, { mailboxes: ['a'] }] as Partial<EmailSettings>[]) expect(() => saveWorkflow(w.id, { settings: { email } })).toThrow('Give every mailbox it sends from a share')
  saveWorkflow(w.id, { settings: { email: { mailboxes: ['a'], shares: null } } })
  expect(getWorkflow(w.id).settings.email).toMatchObject({ mailboxes: ['a'], shares: null, sharesSince: Date.now() })
  const r = await app.request(`http://localhost:4747/api/workflows/${w.id}/mailboxes/b/let-go`, { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1' } }, { door: 'home' })
  expect(await r.json()).toEqual({ people: 0 })
})
it('shares out people a trigger brings the same way, and holds them when theirs cannot send', async () => {
  for (const id of ['a', 'b']) box(id)
  const make = (shares: Record<string, number> | null) => publish(createWorkflow({ name: 'Welcome', graph: { triggers: [], steps: [mail(1), pause(1), mail(2, { thread: 'reply' })] }, settings: { email: { mailboxes: ['a', 'b'], shares } } }).id), start = async (w: ReturnType<typeof make>, n: number) => { const all = Array.from({ length: n }, () => person()); for (const p of all) { enrollAs(w, { contactId: p.id }, { type: 'contact_created' }); await settled() } return all }
  const even = make(null); await start(even, 10); expect(by(world.sent)).toEqual({ a: 5, b: 5 })
  world.sent.length = 0; const split = make({ a: 70, b: 30 }); const [first] = await start(split, 10); expect(by(world.sent)).toEqual({ a: 7, b: 3 })
  const theirs = world.sent.find(x => x.contactId === first.id)!.mailbox; expect(theirs).toBe('a')
  db.update(mailboxes).set({ paused: true }).where(eq(mailboxes.id, 'a')).run()
  await run(Date.now() + 26 * HOUR, 30 * MIN)
  expect(world.sent.filter(x => x.contactId === first.id)).toHaveLength(1)
  expect(leadOf(split.id, first.id)).toMatchObject({ status: 'active', where: 'Waits for a@send.example.com, which is paused' })
  expect(db.select().from(notifications).all().filter(x => x.title.includes('waits for a@send.example.com'))).toHaveLength(2) // one for each automation
  letGo(split.id, 'a'); await run(Date.now() + 5 * MIN, MIN)
  expect(world.sent.filter(x => x.contactId === first.id).map(x => x.mailbox)).toEqual(['a', 'b'])
})
