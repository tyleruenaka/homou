import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Give, Who } from '../shared/team.ts'
import type { SettingsPatch, WorkflowBranch, WorkflowStep, WorkflowTrigger } from '../shared/types.ts'
import { fieldsOf, findProblems, newStep, peopleIn, STEPS, stepDef, teamSteps, teamTriggers, triggerDef, TRIGGERS, waitForTeammate } from '../shared/workflows.ts'
import { TEAM_TEMPLATES } from '../shared/workflow-templates.ts'
import { approve, listApprovals } from '../server/ai/approvals.ts'
import { activities, approvals, contactFollowers, contacts, db, emailSends, mailboxes, members, messages, notes, notifications, numbers, opportunities, smartLists, tasks, turns, workflowPeople, workflowRuns, workflowVersions } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, runAs } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { assign } from '../server/services/assign.ts'
import { getContact, updateContact } from '../server/services/contacts.ts'
import { saveSmartList } from '../server/services/lists.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { saveCall, sendMessage } from '../server/services/messages.ts'
import { createOpportunity, listPipelines } from '../server/services/opportunities.ts'
import { addTag, resolveTag } from '../server/services/tags.ts'
import { createTask, updateTask } from '../server/services/tasks.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { checkClock } from '../server/workflows/clock.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople } from '../server/workflows/people.ts'
import { getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { createWorkflow, deleteWorkflow, duplicateWorkflow, publish, saveWorkflow, testWorkflow } from '../server/workflows/store.ts'
import { NO_NAMES, stepLine, stepTitle, triggerText, type Names } from '../web/src/features/workflows/describe.ts'
import { Draft } from '../web/src/features/workflows/draft.ts'
import { at, box, clean, DAY, fakeProvider, goTo, leadOf, MIN, person, run, tick, world, ZONE } from './campaign-world.ts'

const said = vi.hoisted(() => ({ inputs: [] as any[] }))
vi.mock('../server/providers/google-sync.ts', async original => ({ ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id), accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }) }))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample ? real.emailProvider(c) : fakeProvider(id ?? 'main')), providerFor: (m: any, c: any) => (m.channel === 'email' && m.provider !== 'practice' ? fakeProvider(m.mailboxId ?? 'main') : real.providerFor(m, c)) }
})
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
// What a step hands over. Who that is in the end is decided in speaker.ts, which has tests of its own. Here a number is enough to be the one who speaks.
vi.mock('../server/services/messages.ts', async original => { const real = await original<typeof import('../server/services/messages.ts')>(); return { ...real, sendMessage: (i: any) => { said.inputs.push(i); return real.sendMessage(i) } } })
vi.mock('../server/services/speaker.ts', async original => {
  const { numberOf } = await import('../server/services/phone-numbers.ts'), { memberOf } = await import('../server/services/members.ts'), { getContact } = await import('../server/services/contacts.ts')
  const real = await original<typeof import('../server/services/speaker.ts')>()
  return { ...real, speakerFor: (q: any) => {
    if (!q.as) return real.speakerFor(q)
    const { contactId, as } = q
    const p = memberOf(as.kind === 'member' ? as.id : getContact(contactId).assignedId), number = p && numberOf(p.id), say = { name: '', signature: '' }
    return number ? { ...say, memberId: p.id, number, note: null } : as.otherwise === 'skip' ? { skip: `${p?.name ?? 'nobody'} has no number` } : { ...say, memberId: null, note: null }
  } }
})
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** A Monday, 10 in the morning in New York, so everything may go out. */
const START = at(2027, 6, 7, 10), OWNER = 'owner', KIM = 'kim-0000-0000', LEE = 'lee-0000-0000', JO = 'jo-0000-00000'
const settled = async () => { await workflowsSettled(); await eventsSettled(); await workflowsSettled() }
const ALL = { automations: true, bulk: true, give: true }
/** Olive the owner, and Kim, Lee and Jo. */
function team(...who: string[]) {
  db.insert(members).values({ id: OWNER, role: 'owner', status: 'active', short: '0' }).run()
  const names: Record<string, string> = { [KIM]: 'Kim Lee', [LEE]: 'Lee Novak', [JO]: 'Jo Brandt' }
  for (const id of who.length ? who : [KIM, LEE, JO]) db.insert(members).values({ id, name: names[id], email: `${id.slice(0, 3)}@example.com`, role: 'member', status: 'active', short: id.slice(0, 3), rights: ALL, createdAt: Date.now() }).run()
}
const change = (id: string, patch: Partial<typeof members.$inferInsert>) => db.update(members).set(patch).where(eq(members.id, id)).run()
const as = <T>(id: string, fn: () => T): T => runAs({ actor: 'me', depth: 0, by: id, eyes: eyesOf(memberOf(id)!), looks: false }, fn)

beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START)
  clean()
  for (const t of [members, contactFollowers, turns, tasks, approvals, numbers, smartLists]) db.delete(t).run()
  setAccount({ timezone: ZONE, ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', emailSignature: '' }); setSetting('practice_mode', true)
  said.inputs = []
})
afterEach(async () => { await settled(); vi.useRealTimers() })

const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[]): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }) })
const b = (id: string, steps: WorkflowStep[] = []): WorkflowBranch => ({ id, name: id, steps })
/** What a new Assign starts with. */
const ON = { onlyFree: true, deal: true }
const note = (body: string, n = 1) => s(`add_note_${n}`, { body })
const mail = (n = 1, config: Record<string, any> = {}) => s(`send_email_${n}`, { subject: `Hello ${n}`, html: '<p>I am {{user.first_name}}, and {{assigned.first_name | nobody}} looks after you</p>', thread: 'new', ...config })
const on = (type: string, config: Record<string, any> = {}): WorkflowTrigger => ({ id: 't_1', type, config })
const make = (steps: WorkflowStep[], triggers: WorkflowTrigger[] = [], settings: SettingsPatch = {}) => createWorkflow({ name: 'Auto', graph: { triggers, steps }, settings })
const live = (steps: WorkflowStep[], triggers: WorkflowTrigger[] = [], settings: SettingsPatch = {}) => publish(make(steps, triggers, settings).id)
async function put(w: { id: string }, c: { id: string }) { const got = enrollAs(getWorkflow(w.id), { contactId: c.id }, { type: 'manual' }); await settled(); return 'run' in got ? logsOf(got.run.id).map(l => l.detail) : [got.why] }
const whose = (c: { id: string }) => getContact(c.id).assignedId
const bell = () => db.select({ to: notifications.memberId, title: notifications.title, kind: notifications.kind, mail: notifications.mail }).from(notifications).orderBy(sql`rowid`).all()
const share = (...ids: [string, number][]): Give => ({ kind: 'shared', people: ids.map(([id, share]) => ({ id, share })), skipAway: true })
const count = (list: (string | null)[]) => Object.fromEntries([...new Set(list)].map(id => [id, list.filter(x => x === id).length]))

describe('alone', () => {
  it('has the steps, triggers and settings it always had, and says "you"', async () => {
    expect([STEPS.some(x => x.type === 'assign'), STEPS.some(x => x.type === 'followers'), TRIGGERS.some(x => x.type === 'assigned_changed')]).toEqual([false, false, false])
    for (const type of ['send_sms', 'notify_me', 'goal', 'split']) expect(fieldsOf(stepDef(type)!, false)).toBe(stepDef(type)!.config)
    expect([teamSteps(false), teamTriggers(false)].map(l => l.map(d => d.type))).toEqual([['assign'], ['assigned_changed']])
    expect([fieldsOf(stepDef('create_task')!, false).at(-1)!.key, fieldsOf(triggerDef('assigned_changed')!, false).map(f => f.key)]).toEqual(['for', ['to']])
    expect(newStep({ triggers: [], steps: [] }, 'assign', false).config).toEqual({ ...ON, to: { kind: 'member', id: OWNER } })
    expect(newStep({ triggers: [], steps: [] }, 'notify_me').config).toEqual({ type: 'notification', page: 'contact' })
    expect(newStep({ triggers: [], steps: [] }, 'notify_me', true).config).toEqual({ type: 'notification', to: { kind: 'assigned' }, page: 'contact', mail: true })
    expect(newStep({ triggers: [], steps: [] }, 'assign', true).config).toEqual({ ...ON, to: { kind: 'shared', people: 'everyone', skipAway: true } })
    const c = person(), w = live([s('notify_me_1', { title: 'Look' }), s('create_task_1', { title: 'Call them', type: 'todo' })])
    expect(await put(w, c)).toEqual(['Notified you: Look', 'Added the task "Call them"'])
    expect(bell()).toEqual([{ to: null, title: 'Look', kind: 'automation', mail: null }])
    expect(db.select({ a: tasks.assignedId, m: tasks.memberId }).from(tasks).all()).toEqual([{ a: null, m: null }])
    expect([getWorkflow(w.id).memberId, getWorkflow(w.id).editedId, db.select({ m: workflowPeople.memberId }).from(workflowPeople).get()!.m]).toEqual([null, null, null])
  })
  it('gives somebody to you, and whatever listens hears of it, without news in the bell', async () => {
    const me = { kind: 'members', ids: [OWNER] }, c = person(), w = live([s('assign_1', { ...ON, to: { kind: 'member', id: OWNER } }), s('create_task_1', { title: 'Call them', for: me }), s('create_task_2', { title: 'Look' }), s('assign_2', { ...ON, to: { kind: 'member', id: OWNER } })])
    live([s('add_note_1', { body: 'heard' })], [on('assigned_changed', { to: 'somebody' })])
    expect(await put(w, c)).toEqual(['Gave them to you', 'Added the task "Call them" for you', 'Added the task "Look"', expect.stringMatching(/is with you already/)])
    expect([whose(c), db.select({ t: tasks.title, a: tasks.assignedId }).from(tasks).all()]).toEqual([OWNER, [{ t: 'Call them', a: OWNER }, { t: 'Look', a: OWNER }]])
    expect(db.select({ b: notes.body }).from(notes).all()).toEqual([{ b: 'heard' }]); expect(bell()).toEqual([])
  })
})

describe('whose it is', () => {
  it('writes down who made it, who turned it on and who added people', async () => {
    team()
    const c = person({ assignedId: KIM }), w = await as(KIM, async () => { const w = make([note('x')]); publish(w.id); await addPeople(w.id, { contactIds: [c.id] }); return w })
    expect([w.memberId, db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, w.id)).get()!.memberId, db.select().from(workflowPeople).get()!.memberId]).toEqual([KIM, KIM, KIM])
    expect(as(LEE, () => createWorkflow({ name: 'Copy' })).memberId).toBe(LEE)
  })
  it('works for whoever made it, whoever set it off, and reaches everybody', async () => {
    team(); change(KIM, { sees: 'own' })
    const c = person({ assignedId: LEE }), w = as(LEE, () => live([s('create_task_1', { title: 'Call them' })], [on('tag_added')])), tag = resolveTag('hot')
    as(KIM, () => addTag(c.id, tag.id)); await settled()
    expect(db.select({ whose: tasks.assignedId }).from(tasks).all()).toEqual([{ whose: LEE }])
    // Kim's tag set it off, and what it did is put down to whoever made it.
    expect(db.select({ by: activities.memberId }).from(activities).where(eq(activities.actor, 'workflow')).all()).toEqual([{ by: LEE }])
    expect(getWorkflow(w.id).memberId).toBe(LEE)
  })
  it('means its maker by "me", also when somebody else set it off or nobody did', async () => {
    team()
    const mine = { match: 'all' as const, conditions: [{ field: 'contact.assigned_id', op: 'includes_any' as const, value: ['me'] }] }
    as(LEE, () => live([s('if_else_1', {}, [{ ...b('hers', [note('hers')]), filters: mine }, b('none', [note('other', 2)])])], [{ ...on('tag_added'), filters: mine }]))
    const tag = resolveTag('hot'), hers = person({ assignedId: LEE }), kims = person({ assignedId: KIM })
    as(KIM, () => { addTag(hers.id, tag.id); addTag(kims.id, tag.id) }); await settled()
    expect(db.select({ c: workflowRuns.contactId }).from(workflowRuns).all()).toEqual([{ c: hers.id }])
    expect(logsOf(db.select().from(workflowRuns).get()!.id).map(l => l.detail)).toEqual(['Took "hers"', 'Added note: hers'])
  })
  it('says who else changed the steps, and saves nothing then', () => {
    team()
    const w = as(KIM, () => make([note('one')])), graph = (body: string) => ({ triggers: [], steps: [note(body)] }), opened = w.updatedAt
    vi.setSystemTime(START + MIN); const mine = as(KIM, () => saveWorkflow(w.id, { graph: graph('two'), openedAt: opened }))
    vi.setSystemTime(START + 2 * MIN); expect(as(KIM, () => saveWorkflow(w.id, { graph: graph('three'), openedAt: opened })).draft.steps[0].config.body).toBe('three')
    expect(() => as(LEE, () => saveWorkflow(w.id, { graph: graph('four'), openedAt: mine.updatedAt }))).toThrow(expect.objectContaining({ code: 'stale', data: { by: 'Kim Lee', at: START + 2 * MIN } }))
    expect(as(LEE, () => saveWorkflow(w.id, { graph: graph('five'), openedAt: getWorkflow(w.id).updatedAt })).draft.steps[0].config.body).toBe('five')
    // Settings are saved one by one, so the last one counts.
    expect(as(KIM, () => saveWorkflow(w.id, { settings: { stopOnResponse: true }, openedAt: opened })).settings.stopOnResponse).toBe(true)
  })
  it('makes a list of one\'s own everybody\'s once an automation runs for it', () => {
    team()
    const list = as(KIM, () => saveSmartList({ object: 'contact', name: 'Hot', filters: { match: 'all', conditions: [] } }))
    expect(list.memberId).toBe(KIM)
    const w = as(KIM, () => make([note('x')], [on('schedule', { schedule: { every: 'day', time: '09:00' }, smartListId: list.id })]))
    expect(db.select().from(smartLists).where(eq(smartLists.id, list.id)).get()!.memberId).toBeNull()
    expect(as(LEE, () => checkWorkflow(w.id)).problems).toEqual([])
    const later = as(KIM, () => saveSmartList({ object: 'contact', name: 'Later', filters: { match: 'all', conditions: [] } })); as(KIM, () => saveWorkflow(w.id, { graph: { triggers: [on('schedule', { schedule: { every: 'day', time: '09:00' }, smartListId: later.id })], steps: [note('x')] } }))
    expect(db.select().from(smartLists).where(eq(smartLists.id, later.id)).get()!.memberId).toBeNull()
  })
  it('runs a list with "me" in it for its maker', async () => {
    team()
    const list = as(LEE, () => saveSmartList({ object: 'contact', name: 'Mine', filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: ['me'] }] } }))
    as(LEE, () => live([note('x')], [on('schedule', { schedule: { every: 'day', time: '11:00' }, smartListId: list.id })]))
    const hers = person({ type: 'lead', assignedId: LEE }); person({ type: 'lead', assignedId: KIM }); person({ type: 'lead' })
    checkClock(START); vi.setSystemTime(START + 61 * MIN); checkClock(Date.now()); await settled()
    expect(db.select({ c: workflowRuns.contactId }).from(workflowRuns).all()).toEqual([{ c: hers.id }])
  })
  it('shows whoever tries it out only what they may see', async () => {
    team(); change(KIM, { sees: 'own' })
    const c = person({ assignedId: KIM }), w = as(KIM, () => make([s('assign_1', { ...ON, to: share([LEE, 1]), onlyFree: false }), note('{{assigned.name}}')]))
    const run = await as(KIM, () => testWorkflow(w.id, c.id))
    expect(run.logs.map(l => l.detail)).toEqual(['Would give them to whoever is next', 'Would add this note: Kim Lee'])
    expect([whose(c), db.select().from(turns).all()]).toEqual([KIM, []])
    // Neither the name nor that there is somebody.
    const hidden = person({ firstName: 'Secret', email: 'secret@example.org', assignedId: LEE }), look = as(KIM, () => make([s('create_contact_1', { email: 'secret@example.org' })]))
    expect((await as(KIM, () => testWorkflow(look.id, c.id))).logs.map(l => l.detail)).toEqual(['Would add secret@example.org as a new contact'])
    expect((await as(LEE, () => testWorkflow(look.id, c.id))).logs.map(l => l.detail)).toEqual([`Found ${hidden.name}`])
  })
})

describe('Assign', () => {
  const people = (n: number) => Array.from({ length: n }, () => person())
  async function give(to: Give, n: number, config: Record<string, any> = {}) { const w = live([s('assign_1', { ...ON, to, ...config })]), all = people(n); for (const c of all) await put(w, c); return { w, all, got: all.map(whose) } }

  it('gives everybody in turn, and by percent exactly at a hundred', async () => {
    team()
    expect(count((await give(share([KIM, 1], [LEE, 1], [JO, 1]), 9)).got)).toEqual({ [KIM]: 3, [LEE]: 3, [JO]: 3 })
    expect(count((await give(share([KIM, 50], [LEE, 30], [JO, 20]), 100)).got)).toEqual({ [KIM]: 50, [LEE]: 30, [JO]: 20 })
  })
  it('"Everybody in the team" takes in who is new, and leaves out who left, is away or was never here', async () => {
    team(KIM, LEE); change(LEE, { awayUntil: START + DAY })
    const w = live([s('assign_1', { ...ON, to: { kind: 'shared', people: 'everyone', skipAway: true } })]), go = async (n: number) => { const all = people(n); for (const c of all) await put(w, c); return count(all.map(whose)) }
    expect(await go(4)).toEqual({ [OWNER]: 2, [KIM]: 2 })
    db.insert(members).values([{ id: JO, name: 'Jo Brandt', status: 'active', short: 'jo' }, { id: 'new', name: 'Not Here', status: 'invited', short: 'new' }]).run(); change(KIM, { status: 'left' })
    expect(await go(6)).toEqual({ [OWNER]: 3, [JO]: 3 })
  })
  it('leaves nobody without a person when all of them are away', async () => {
    team(KIM, LEE); for (const id of [KIM, LEE]) change(id, { hours: { mon: [{ start: '13:00', end: '17:00' }] }, timezone: ZONE })
    const c = person(), w = live([s('assign_1', { ...ON, to: share([KIM, 1], [LEE, 1]) })])
    expect(await put(w, c)).toEqual(['Gave them to Kim Lee. Nobody is working right now, so it went to whoever is next'])
    const w2 = live([s('assign_1', { ...ON, to: { kind: 'member', id: JO } })])
    expect(await put(w2, person())).toEqual(['Skipped: whoever it is for is not in the team right now'])
  })
  it('leaves people with whoever has them, or gives them to somebody else and never to the same one', async () => {
    team(KIM, LEE)
    const c = person({ assignedId: KIM })
    expect(await put(live([s('assign_1', { ...ON, to: share([KIM, 1], [LEE, 1]) })]), c)).toEqual([`Skipped: ${c.firstName} is with Kim Lee already`])
    const next = live([s('assign_1', { ...ON, to: share([KIM, 1], [LEE, 1]), onlyFree: false })]), was: (string | null)[] = []
    for (let i = 0; i < 4; i++) { await put(next, c); was.push(whose(c)) }
    expect(was).toEqual([LEE, KIM, LEE, KIM])
    expect(await put(live([s('assign_1', { ...ON, to: { kind: 'nobody' } })]), c)).toEqual(['Nobody has them any more'])
    expect(whose(c)).toBeNull()
  })
  it('takes their open opportunity along, but not one that somebody else has', async () => {
    team()
    const [p] = listPipelines(), deal = (contactId: string, assignedId: string | null) => createOpportunity({ contactId, pipelineId: p.id, stageId: p.stages[0].id, name: 'Deal', assignedId: assignedId ?? undefined }), of = (id: string) => db.select().from(opportunities).where(eq(opportunities.id, id)).get()!.assignedId
    const free = person(), taken = person(), left = person(), a = deal(free.id, null), b = deal(taken.id, JO), c = deal(left.id, null)
    const w = live([s('assign_1', { ...ON, to: { kind: 'member', id: KIM } })])
    await put(w, free); await put(w, taken); await put(live([s('assign_1', { ...ON, to: { kind: 'member', id: KIM }, deal: false })]), left)
    expect([of(a.id), of(b.id), of(c.id), whose(left)]).toEqual([KIM, JO, null, KIM])
  })
  it('starts others that listen for it, and never itself', async () => {
    team()
    const w = live([s('assign_1', { ...ON, to: share([KIM, 1], [LEE, 1]), onlyFree: false })], [on('tag_added'), { ...on('assigned_changed', { to: '__any' }), id: 't_2' }]), other = live([note('{{assigned.name}}')], [on('assigned_changed', { to: 'somebody', people: [KIM] })])
    const c = person(); addTag(c.id, resolveTag('hot').id); await settled()
    expect(whose(c)).toBe(KIM)
    const runs = (id: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)).all()
    expect([runs(w.id).length, runs(other.id).map(r => logsOf(r.id)[0].detail)]).toEqual([1, ['Added note: Kim Lee']])
  })
  it('counts anew when shares were changed, and forgets the turns of one that is deleted', async () => {
    team(KIM, LEE)
    const { w } = await give(share([KIM, 90], [LEE, 10]), 20)
    saveWorkflow(w.id, { graph: { triggers: [], steps: [s('assign_1', { ...ON, to: share([KIM, 50], [LEE, 50]) })] } }); publish(w.id)
    const more = people(10); for (const c of more) await put(w, c)
    expect(count(more.map(whose))).toEqual({ [KIM]: 5, [LEE]: 5 })
    deleteWorkflow(w.id)
    expect(db.select().from(turns).all()).toEqual([])
  })
  it('cannot be turned on with nobody in it, or with shares that do not add up', () => {
    const wrong = (to: Give) => findProblems({ triggers: [], steps: [s('assign_1', { ...ON, to })] }).map(p => p.message)
    expect(wrong({ kind: 'shared', people: [], skipAway: true })).toEqual(['Assign: "Assign to" is empty'])
    expect(wrong(share([KIM, 50], [LEE, 30]))).toEqual(['Assign: the shares add up to 80, not to 100'])
    expect([wrong(share([KIM, 1], [LEE, 1])), wrong({ kind: 'nobody' }), wrong({ kind: 'member', id: '' })]).toEqual([[], [], ['Assign: "Assign to" is empty']])
  })
  it('splits even turns down the paths', async () => {
    team()
    const w = live([s('split_1', { turns: true }, [{ ...b('A', [note('A')]), percent: 90 }, { ...b('B', [note('B', 2)]), percent: 10 }])]), took: (string | null)[] = []
    for (const c of people(6)) took.push((await put(w, c))[1])
    expect(took).toEqual(['A', 'B', 'A', 'B', 'A', 'B'].map(x => `Added note: ${x}`))
  })
  it('lets teammates follow, and takes them away again', async () => {
    team(); change(KIM, { sees: 'own' })
    const c = person({ assignedId: LEE }), who: Who = { kind: 'members', ids: [KIM, LEE] }
    expect(await put(live([s('followers_1', { action: 'add', who })]), c)).toEqual(['Kim Lee follows them now'])
    expect(db.select({ id: contactFollowers.memberId, why: contactFollowers.why }).from(contactFollowers).all()).toEqual([{ id: KIM, why: 'automation' }])
    expect(await put(live([s('followers_1', { action: 'remove', who })]), c)).toEqual(['Kim Lee does not follow them any more'])
    expect(db.select().from(contactFollowers).all()).toEqual([])
  })
})

describe('waiting for a teammate', () => {
  const five = { amount: 5, unit: 'minutes' }, wait = () => s('wait_reply_1', { from: 'teammate', timeout: five }, [b('replied', [note('answered')]), b('timeout', [note('nobody', 2)])])
  const write = (id: string, c: { id: string }) => as(id, () => sendMessage({ contactId: c.id, channel: 'sms', body: 'Hi, it is me' }))
  const after = async (w: { id: string }, c: { id: string }) => { await settled(); return logsOf(db.select().from(workflowRuns).where(sql`workflow_id = ${w.id} and contact_id = ${c.id}`).get()!.id).at(-1)!.detail }

  it('goes on as soon as one of them wrote or called, and only then', async () => {
    team()
    const w = live([wait()]), a = person({ phone: '+14155550140' }), c = person({ phone: '+14155550141' })
    await put(w, a); await put(w, c)
    // What an automation sends is no answer.
    await put(live([s('send_sms_1', { body: 'Automatic' })]), a)
    expect(await after(w, a)).toMatch(/^Waiting for a teammate to answer until/)
    vi.setSystemTime(START + MIN); await write(KIM, a); await settled()
    expect(await after(w, a)).toBe('Added note: answered')
    vi.setSystemTime(START + 2 * MIN); as(KIM, () => saveCall({ contactId: c.id, direction: 'out', status: 'no_answer', startedAt: Date.now() }))
    expect(await after(w, c)).toBe('Added note: answered')
  })
  it('goes the other way when nobody did', async () => {
    team()
    const w = live([wait()]), c = person({ phone: '+14155550142' }); await put(w, c)
    await goTo(START + 4 * MIN); expect(await after(w, c)).toMatch(/^Waiting/)
    await goTo(START + 6 * MIN); expect(await after(w, c)).toBe('Added note: nobody')
  })
  it('is a goal too, and a trigger with who, where and which words', async () => {
    team()
    const c = person({ phone: '+14155550143' }), goal = live([s('wait_1', { mode: 'duration', duration: { amount: 9, unit: 'days' } }), s('goal_1', { event: 'answered', otherwise: 'wait' }), note('there')])
    const start = (config: Record<string, any>) => live([note('x')], [on('teammate_answered', config)]), hits = [start({}), start({ people: [KIM], channel: 'sms', contains: 'it is me' })], miss = [start({ people: [LEE] }), start({ channel: 'email' }), start({ contains: 'price' })]
    await put(goal, c); await put(live([s('send_sms_1', { body: 'it is me' })]), c)
    const started = () => [...hits, ...miss].map(w => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().length)
    expect(started()).toEqual([0, 0, 0, 0, 0])
    const m = await write(KIM, c); db.update(messages).set({ memberId: KIM }).where(eq(messages.id, m.id)).run(); await settled()
    expect([started(), await after(goal, c)]).toEqual([[1, 1, 0, 0, 0], 'Added note: there'])
  })
  it('shares out a new lead and gives it to the next one, with the ready-made one', async () => {
    team(KIM, LEE)
    const { graph, settings, name } = TEAM_TEMPLATES[0], w = publish(createWorkflow({ name, graph, settings }).id)
    const c = as(OWNER, () => person({ type: 'lead', phone: '+14155550144' })); db.update(contacts).set({ assignedId: null }).where(eq(contacts.id, c.id)).run(); await put(w, c)
    const first = whose(c); expect(first).not.toBeNull()
    await goTo(START + 6 * MIN); await settled()
    expect(whose(c)).not.toBe(first)
    expect(bell().filter(n => n.to === whose(c) && n.kind === 'automation').map(n => n.title)).toEqual([`${c.name} is yours now`])
    expect(waitForTeammate({ triggers: [], steps: [] }).branches!.map(b => b.name)).toEqual(['Answered', 'No answer'])
  })
})

describe('triggers that ask who', () => {
  it('tell a task of Kim\'s from one of Lee\'s, and who ticked it off', async () => {
    team()
    const c = person(), start = (config: Record<string, any>) => live([note('x')], [on('task_completed', config)]), all = [start({}), start({ whose: [KIM] }), start({ whose: [LEE] }), start({ by: [LEE] }), start({ by: [KIM] })]
    const t = createTask({ title: 'Do it', contactId: c.id, assignedId: KIM }); as(LEE, () => updateTask(t.id, { completedAt: Date.now() }))
    await new Promise(r => setTimeout(r, 50)); await settled(); vi.setSystemTime(START + 5 * MIN); checkClock(Date.now()); await settled()
    expect(all.map(w => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().length)).toEqual([1, 1, 0, 1, 0])
  })
  it('hear when a contact is given away, but not when it was given without starting anything', async () => {
    team()
    const start = (config: Record<string, any>) => live([note('x')], [on('assigned_changed', config)]), all = [start({ to: '__any' }), start({ to: 'somebody', people: [LEE] }), start({ to: 'nobody' })], runs = () => all.map(w => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().length)
    const c = person(), d = person({ assignedId: KIM })
    assign({ what: 'contacts', ids: [c.id], to: { kind: 'member', id: LEE } }); await settled(); expect(runs()).toEqual([0, 0, 0])
    assign({ what: 'contacts', ids: [c.id], to: { kind: 'member', id: KIM }, automations: true }); await settled(); expect(runs()).toEqual([1, 0, 0])
    assign({ what: 'contacts', ids: [d.id], to: { kind: 'nobody' }, automations: true }); await settled(); expect(runs()).toEqual([2, 0, 1])
    updateContact(d.id, { city: 'Denver' }); await settled(); expect(runs()).toEqual([2, 0, 1])
  })
})

describe('a comment of an automation', () => {
  it('names the assigned person or somebody chosen, who hears of it, and says so when they cannot be named', async () => {
    team()
    const say = (names?: Who) => live([s('add_comment_1', { body: 'Call {{contact.first_name}} today', ...(names && { names }) })]), c = person({ assignedId: KIM }), said = () => db.select().from(messages).where(and(eq(messages.contactId, c.id), eq(messages.channel, 'comment'))).all().map(m => [m.body, m.mentionIds])
    await put(say({ kind: 'assigned' }), c)
    expect(said()).toEqual([[`@Kim Lee Call ${c.firstName} today`, [KIM]]])
    expect(bell().filter(n => n.kind === 'mention')).toEqual([{ to: KIM, title: `An automation mentioned you: ${c.name}`, kind: 'mention', mail: 'due' }])
    change(LEE, { sees: 'own' })
    expect(await put(say({ kind: 'members', ids: [LEE] }), c)).toEqual([`Commented: Call ${c.firstName} today. ${memberOf(LEE)!.name} does not see this contact, so nobody is named`])
    expect(await put(say(), c)).toEqual([`Commented: Call ${c.firstName} today`])
    expect(bell().filter(n => n.kind === 'mention')).toHaveLength(1)
  })
})

describe('Notify and whom something is for', () => {
  const tell = (to?: Who, more: Record<string, any> = {}) => live([s('notify_me_1', { title: 'New lead', ...(to && { to }), ...more })])
  it('tells the assigned person, by email too unless that is off, and nobody else', async () => {
    team()
    const c = person({ assignedId: KIM })
    expect(await put(tell({ kind: 'assigned' }, { mail: true }), c)).toEqual(['Notified Kim Lee: New lead'])
    await put(tell({ kind: 'members', ids: [LEE, JO] }), c)
    expect(bell()).toEqual([{ to: KIM, title: 'New lead', kind: 'automation', mail: 'due' }, ...[JO, LEE].map(to => ({ to, title: 'New lead', kind: 'automation', mail: null }))])
  })
  it('tells whoever made it when it is from before the team', async () => {
    team()
    const old = tell(), hers = as(LEE, () => tell()), c = person({ assignedId: KIM })
    await put(old, c); await put(hers, c)
    expect(bell().map(n => n.to)).toEqual([OWNER, LEE])
  })
  it('never gets lost: with nobody there, or somebody who does not see the contact, the admins hear it', async () => {
    team(); change(KIM, { sees: 'own' }); change(JO, { role: 'admin' })
    expect(await put(tell({ kind: 'assigned' }), person())).toEqual(['Notified the admins: New lead. Nobody it is for is here'])
    expect(await put(tell({ kind: 'members', ids: [KIM] }), person({ assignedId: LEE }))).toEqual(['Notified the admins: New lead. Kim Lee does not see this contact'])
    expect(bell().map(n => n.to)).toEqual([OWNER, JO, OWNER, JO])
  })
  it('gives a task to the assigned person, the one that was picked, or whoever made the automation', async () => {
    team()
    const task = (more = {}) => as(LEE, () => live([s('create_task_1', { title: 'Call', ...more })])), last = () => db.select().from(tasks).orderBy(sql`rowid desc`).limit(1).get()!.assignedId
    expect(await put(task(), person({ assignedId: KIM }))).toEqual(['Added the task "Call" for Kim Lee']); expect(last()).toBe(KIM)
    await put(task({ for: { kind: 'members', ids: [JO] } }), person({ assignedId: KIM })); expect(last()).toBe(JO)
    await put(task(), person()); expect(last()).toBe(LEE)
  })
  it('gives a new opportunity to the assigned person', async () => {
    team()
    const [p] = listPipelines(), w = live([s('create_opportunity_1', { pipelineId: p.id, stageId: p.stages[0].id })])
    await put(w, person({ assignedId: KIM })); await put(w, person())
    expect(db.select({ a: opportunities.assignedId }).from(opportunities).all().map(o => o.a)).toEqual([KIM, null])
  })
  it('tells whoever made it and the admins that it stopped, without a name they do not see', async () => {
    team(); change(KIM, { sees: 'own' })
    const w = as(KIM, () => live([s('add_tag_1', { tagIds: [resolveTag('gone soon').id] }), s('webhook_1', { url: 'not a link' })])), c = person({ assignedId: LEE }), mine = person({ assignedId: KIM })
    await put(w, c); setSetting('workflow_alerts', null); await put(w, mine)
    const news = bell().filter(n => /stopped/.test(n.title))
    expect(news.map(n => [n.to, n.title.includes(c.name)])).toEqual([[OWNER, true], [OWNER, false], [KIM, false]])
  })
  it('knows everybody a step names', () => {
    expect(peopleIn({ to: share([KIM, 1], [LEE, 1]) })).toEqual([KIM, LEE])
    expect(peopleIn({ to: { kind: 'members', ids: [JO] }, sendAs: { kind: 'assigned', otherwise: { id: KIM } }, for: { kind: 'members', ids: [LEE] }, whose: [JO] }).sort()).toEqual([JO, JO, KIM, LEE].sort())
    team(); change(LEE, { status: 'left' })
    expect(checkWorkflow(make([s('assign_1', { ...ON, to: share([KIM, 1], [LEE, 1]) })]).id).warnings.map(p => p.message)).toContain('"Assign" still names Lee Novak, who is not in the team any more')
  })
})

describe('texts as a person of the team', () => {
  const text = (sendAs: any, more = {}) => live([s('send_sms_1', { body: 'I am {{user.first_name}}', sendAs, ...more })])
  beforeEach(() => { team(); db.insert(numbers).values({ number: '+14155550199', memberId: KIM }).run() })
  it('go out from their number and in their name', async () => {
    const c = person({ phone: '+14155550150', assignedId: KIM })
    expect((await put(text({ kind: 'assigned', otherwise: 'usual' }), c))[0]).toMatch(/^Sent text as Kim Lee: I am Kim/)
    expect(said.inputs.at(-1)).toMatchObject({ body: 'I am Kim', fromNumbers: ['+14155550199'], as: { kind: 'member', id: KIM } })
  })
  it('go out the usual way when there is nobody, or not at all', async () => {
    const c = person({ phone: '+14155550151' })
    expect((await put(text({ kind: 'assigned', otherwise: 'usual' }), c))[0]).toMatch(/^Sent text: I am Olive/)
    expect(said.inputs.at(-1)).not.toHaveProperty('as')
    expect(await put(text({ kind: 'assigned', otherwise: 'skip' }), c)).toEqual(['Skipped: nobody has no number'])
  })
  it('ask the right one first, and go out from who the question named, whoever has the contact by then', async () => {
    const c = person({ phone: '+14155550152', assignedId: KIM }), w = text({ kind: 'assigned', otherwise: 'usual' }, { approve: true })
    expect((await put(w, c))[0]).toBe('Waiting for Kim Lee to say yes before sending: I am Kim')
    const [asked] = listApprovals('pending'); expect(asked).toMatchObject({ askedId: KIM, args: { fromNumbers: ['+14155550199'], as: { kind: 'member', id: KIM } } })
    assign({ what: 'contacts', ids: [c.id], to: { kind: 'member', id: LEE } })
    await approve(asked.id); await settled()
    expect(said.inputs.at(-1)).toMatchObject({ body: 'I am Kim', as: { kind: 'member', id: KIM } })
  })
})

describe('emails as a person of the team', () => {
  const ASSIGNED: SettingsPatch = { email: { sendAs: { kind: 'assigned', otherwise: 'usual' } } }, SKIP: SettingsPatch = { email: { sendAs: { kind: 'assigned', otherwise: 'skip' } } }
  const list = async (settings: SettingsPatch, people: { id: string }[], steps = [mail()]) => { const w = createWorkflow({ name: 'List', list: true, graph: { triggers: [], steps }, settings: { ...settings, sending: { timezone: ZONE } } }); await addPeople(w.id, { contactIds: people.map(p => p.id) }); return publish(w.id) }
  const from = (c: { id: string }) => world.sent.filter(m => m.contactId === c.id).map(m => m.mailbox)
  beforeEach(() => { setSetting('practice_mode', false); team(); box('main', { name: '' }); box('kims', { memberId: KIM, name: '' }); box('lees', { memberId: LEE, name: '' }); box('shared') })

  it('come from the mailbox of whoever has them, in their name, and from the main one for whoever has nobody', async () => {
    const a = person({ assignedId: KIM }), b = person({ assignedId: LEE }), c = person({ assignedId: JO }), d = person()
    const w = live([mail()], [], ASSIGNED), log = await Promise.all([a, b, c, d].map(x => put(w, x)))
    expect([a, b, c, d].map(from)).toEqual([['kims'], ['lees'], ['main'], ['main']])
    expect(world.sent.find(m => m.contactId === a.id)!.body).toContain('I am Kim, and Kim looks after you')
    expect(log[0][0]).toMatch(/^Sent email: Hello 1/)
    expect(log[2][0]).toMatch(/Jo Brandt has no mailbox, so it went out from main@send\.example\.com$/)
  })
  it('do the same for a list, one after another, and nobody stands in line for ever', async () => {
    const all = [KIM, LEE, KIM, JO, null].map(assignedId => person({ assignedId }))
    await list(ASSIGNED, all); await run(START + 60 * MIN)
    expect(all.map(from)).toEqual([['kims'], ['lees'], ['kims'], ['main'], ['main']])
  })
  it('skip whoever has nobody, when that was chosen, and then it is over for them', async () => {
    const a = person({ assignedId: KIM }), b = person(), w = await list(SKIP, [a, b]); await run(START + 60 * MIN)
    expect([from(a), from(b)]).toEqual([['kims'], []])
    expect(leadOf(w.id, b.id)).toMatchObject({ status: 'done', where: 'Went through all of it', note: 'Nobody has them' })
  })
  it('stay with that mailbox for all emails, and follow the new person only before the first one', async () => {
    const a = person({ assignedId: KIM }), b = person({ assignedId: KIM }), pause = s('wait_1', { mode: 'duration', duration: { amount: 1, unit: 'days' } })
    await list(ASSIGNED, [a], [mail(1), pause, mail(2)]); await run(START + 20 * MIN)
    // B stands in line for Kim's mailbox, which is paused, when Lee gets them.
    db.update(mailboxes).set({ paused: true }).where(eq(mailboxes.id, 'kims')).run()
    const w = await list(ASSIGNED, [b]); await run(START + 40 * MIN); expect(from(b)).toEqual([])
    for (const c of [a, b]) assign({ what: 'contacts', ids: [c.id], to: { kind: 'member', id: LEE } })
    await settled(); await run(START + 80 * MIN); expect([from(b), leadOf(w.id, b.id).mailboxEmail]).toEqual([['lees'], 'lees@send.example.com'])
    db.update(mailboxes).set({ paused: false }).where(eq(mailboxes.id, 'kims')).run()
    await run(START + DAY + 60 * MIN, 10 * MIN); expect(from(a)).toEqual(['kims', 'kims'])
  })
  it('wait for that mailbox when it has trouble, and are served again afterwards (trap 34)', async () => {
    const a = person({ assignedId: KIM }), w = await list(ASSIGNED, [a])
    world.fail = m => (db.select().from(messages).where(eq(messages.id, m.id)).get()?.mailboxId === 'kims' ? 'Too many emails were sent from this account' : null)
    await run(START + 30 * MIN); expect(from(a)).toEqual([])
    expect(leadOf(w.id, a.id).mailboxEmail).toBe('kims@send.example.com')
    world.fail = () => null; await run(START + 2 * DAY, 20 * MIN); expect(from(a)).toEqual(['kims'])
  })
  it('play it in practice from the right one', async () => {
    const a = person({ assignedId: KIM }), b = person({ assignedId: LEE }), w = createWorkflow({ name: 'Try', list: true, graph: { triggers: [], steps: [mail()] }, settings: { ...ASSIGNED, sending: { timezone: ZONE } } }); await addPeople(w.id, { contactIds: [a.id, b.id] }); publish(w.id, { practice: true })
    for (let i = 0; i < 5; i++) await tick()
    expect([a, b].map(c => leadOf(w.id, c.id).mailboxEmail)).toEqual(['kims@send.example.com', 'lees@send.example.com'])
    expect(world.sent).toEqual([])
  })
  it('switch over for whoever still waits, and nobody is left behind', async () => {
    const a = person({ assignedId: KIM }), b = person(), w = await list({ email: { mailboxes: ['shared'] } }, [a, b]); db.update(mailboxes).set({ paused: true }).where(eq(mailboxes.id, 'shared')).run()
    await run(START + 10 * MIN); expect(world.sent).toEqual([])
    saveWorkflow(w.id, { settings: { email: { sendAs: { kind: 'assigned', otherwise: 'skip' } } } }); await run(START + 40 * MIN)
    expect([from(a), from(b), leadOf(w.id, b.id).status]).toEqual([['kims'], [], 'done'])
  })
  it('keep the person of a question that waits for a yes', async () => {
    const a = person({ assignedId: KIM }), w = live([mail(1, { approve: true, askWho: { kind: 'members', ids: [JO] } })], [], ASSIGNED)
    expect((await put(w, a))[0]).toMatch(/^Waiting for Jo Brandt to say yes/)
    expect(leadOf(w.id, a.id).where).toBe('Waits for Jo Brandt to say yes to Email 1')
    expect(listApprovals('pending')[0]).toMatchObject({ askedId: JO, args: { mailboxId: 'kims' } })
  })
  it('say before it is turned on who has nobody to come from', async () => {
    const all = [KIM, JO, null].map(assignedId => person({ assignedId })), of = async (settings: SettingsPatch) => { const w = createWorkflow({ name: 'C', list: true, graph: { triggers: [], steps: [mail()] }, settings: { ...settings, sending: { timezone: ZONE } } }); await addPeople(w.id, { contactIds: all.map(p => p.id) }); return checkWorkflow(w.id) }
    expect((await of(ASSIGNED)).warnings.map(p => p.message)).toContain('2 of 3 people are with nobody, or with somebody who has no mailbox. They hear from main@send.example.com')
    expect((await of(SKIP)).warnings.map(p => p.message)).toContain('2 of 3 people are with nobody, or with somebody who has no mailbox. They get no email')
    expect((await of({ email: { sendAs: { kind: 'member', id: JO, otherwise: 'skip' } } })).problems.map(p => p.message)).toContain('Jo Brandt has no mailbox, so nobody would get this email')
    // The tag is blank for whoever has nobody, and for nobody else.
    const tagged = createWorkflow({ name: 'T', list: true, graph: { triggers: [], steps: [mail(1, { html: '<p>{{assigned.first_name}}</p>' })] }, settings: { ...ASSIGNED, sending: { timezone: ZONE } } }); await addPeople(tagged.id, { contactIds: all.map(p => p.id) })
    expect(checkWorkflow(tagged.id).warnings.map(p => p.message)).toContain('Assigned person: first name is blank for 1 person. They wait until it is filled in. In the email you can give it a word to use instead')
  })
  it('never take a mailbox or a name that is somebody else\'s, unless an admin says so', () => {
    const kim = (settings: SettingsPatch, steps: WorkflowStep[] = [mail()]) => () => as(KIM, () => createWorkflow({ name: 'K', graph: { triggers: [], steps }, settings }))
    expect(kim({ email: { mailboxes: ['lees'] } })).toThrow('Only an admin can have it send from lees@send.example.com')
    expect(kim({ email: { sendAs: { kind: 'member', id: LEE, otherwise: 'usual' } } })).toThrow('Only an admin can have it send as Lee Novak')
    expect(kim({}, [s('send_sms_1', { body: 'x', sendAs: { kind: 'member', id: LEE, otherwise: 'usual' } })])).toThrow('Only an admin can have it send as Lee Novak')
    for (const fine of [{ mailboxes: ['kims', 'shared'] }, { sendAs: { kind: 'member' as const, id: KIM, otherwise: 'usual' as const } }, ASSIGNED.email!]) expect(kim({ email: fine })).not.toThrow()
    // Somebody else's automation, and a copy of it, go on sending from where they did.
    const lees = as(LEE, () => createWorkflow({ name: 'L', settings: { email: { mailboxes: ['lees'] } } })); expect(as(KIM, () => duplicateWorkflow(lees.id))).toMatchObject({ memberId: KIM, settings: { email: { mailboxes: ['lees'] } } })
    expect(() => as(KIM, () => saveWorkflow(lees.id, { settings: { stopOnResponse: true } }))).not.toThrow()
    change(KIM, { role: 'admin' }); expect(kim({ email: { mailboxes: ['lees'] } })).not.toThrow()
    // A new list starts with the mailboxes that are there for it, and never with a colleague's.
    expect(as(OWNER, () => createWorkflow({ name: 'O', list: true })).settings.email!.mailboxes!.toSorted()).toEqual(['main', 'shared'])
  })
  it('add people from a file without a word about whom they do not see', async () => {
    change(KIM, { sees: 'own' })
    const hidden = person({ assignedId: LEE, email: 'hidden@example.org' }), w = as(KIM, () => make([mail()]))
    expect(await as(KIM, () => addPeople(w.id, { rows: [{ email: 'hidden@example.org', city: 'Denver' }, { email: 'fresh@example.org', name: 'Fresh One' }] }))).toMatchObject({ added: 1, skipped: [{ reason: 'Belongs to somebody else in your team', count: 1 }] })
    expect([getContact(hidden.id).city, db.select({ a: contacts.assignedId }).from(contacts).where(eq(contacts.email, 'fresh@example.org')).get()!.a]).toEqual([null, KIM])
  })
  const file = (n: number, more: object = {}) => Array.from({ length: n }, (_, i) => ({ firstName: `Lead ${i}`, email: `lead${i}@file${i}.example`, ...more })), inIt = () => db.select({ id: workflowPeople.contactId }).from(workflowPeople).all().length
  it('share out a long file as one, and everybody else gets a turn in between', async () => {
    const w = make([mail()]), seen = new Set<number>()
    let on = true; const others = () => { seen.add(inIt()); if (on) setImmediate(others) }; setImmediate(others)
    const r = await as(OWNER, () => addPeople(w.id, { rows: [...file(4099), ...file(1)], to: share([KIM, 1], [LEE, 1], [JO, 1]) })); on = false
    expect([...seen]).toEqual(expect.arrayContaining([0, 2000, 4000]))
    expect([r.added, new Set(r.contactIds).size, r.skipped, r.spread, inIt()]).toEqual([4099, 4099, [{ reason: 'Already in it', count: 1 }], true, 4099])
    expect(count(db.select({ a: contacts.assignedId }).from(contacts).all().map(c => c.a))).toEqual({ [KIM]: 1367, [LEE]: 1366, [JO]: 1366 })
    expect(bell().map(n => [n.to, n.title]).sort()).toEqual([[JO, 'Olive Owner gave you 1,366 contacts'], [KIM, 'Olive Owner gave you 1,367 contacts'], [LEE, 'Olive Owner gave you 1,366 contacts']])
  })
  it('ask about addresses nobody could check before anybody of a long file is added', async () => {
    const w = make([mail()]), known = person({ email: 'lead3@file3.example', emailStatus: 'unknown' }), rows = [...file(2100), ...file(1, { email: 'any@catch.example', emailStatus: 'catch_all' }), ...file(4)], add = (more: object = {}) => as(OWNER, () => addPeople(w.id, { rows, to: share([KIM, 1]), ...more }))
    expect(await add()).toMatchObject({ added: 0, contactIds: [], ask: [{ status: 'catch_all', count: 1 }, { status: 'unknown', count: 1 }] })
    expect([inIt(), db.select().from(contacts).all().map(c => c.id), bell()]).toEqual([0, [known.id], []])
    expect(await add({ unsure: 'leave_out' })).toMatchObject({ added: 2099, skipped: [{ reason: 'Already in it', count: 3 }, { reason: 'Nobody could check their address', count: 2 }, { reason: 'Catch-all address', count: 1 }] })
  })
  it('go on when somebody leaves or the automation is deleted while a long file is added', async () => {
    const a = make([note('x')]), left = as(OWNER, () => addPeople(a.id, { rows: file(2050), to: { kind: 'member', id: KIM }, unsure: 'add' }))
    change(KIM, { status: 'left' })
    expect([(await left).added, count(db.select({ a: contacts.assignedId }).from(contacts).all().map(c => c.a))]).toEqual([2050, { [KIM]: 2000, null: 50 }])
    const b = make([note('x')]), gone = as(OWNER, () => addPeople(b.id, { rows: file(2050, { lastName: 'Two' }).map(p => ({ ...p, email: `b${p.email}` })), to: { kind: 'member', id: LEE }, unsure: 'add' }))
    deleteWorkflow(b.id)
    expect(await gone).toMatchObject({ added: 2000, skipped: [{ reason: 'The automation was deleted', count: 50 }] })
    expect(bell().map(n => [n.to, n.title])).toEqual([[LEE, 'Olive Owner gave you 2,000 contacts']])
    await expect(as(OWNER, () => addPeople(b.id, { rows: file(1) }))).rejects.toThrow()
  })
  it('count what each of them sent', async () => { const a = person({ assignedId: KIM }); await put(live([mail()], [], ASSIGNED), a); expect(db.select({ box: emailSends.mailboxId }).from(emailSends).all()).toEqual([{ box: 'kims' }]) })
})

describe('on screen', () => {
  const called: Record<string, string> = { [OWNER]: 'you', [KIM]: 'Kim', [LEE]: 'Lee', [JO]: 'Jo' }, names: Names = { ...NO_NAMES, person: id => called[id] ?? '' }, none = { triggers: [], steps: [] }
  const line = (id: string, config: Record<string, any>) => { const step = s(id, config); return `${stepTitle(step, none, names)}: ${stepLine(step, none, names)}` }
  it('says in names who gets it, who is told and what it waits for', () => {
    expect(line('assign_1', { to: share([KIM, 50], [LEE, 30], [JO, 20]) })).toBe('Assign: Kim 50%, Lee 30%, Jo 20%')
    expect(line('assign_1', { to: share([KIM, 1], [LEE, 1], [JO, 1]) })).toBe('Assign: Kim, Lee and Jo in turn')
    expect(line('assign_1', { to: share([OWNER, 1], [KIM, 1], [LEE, 1], [JO, 1]) })).toBe('Assign: 4 teammates in turn')
    expect(line('assign_1', { to: { kind: 'member', id: OWNER } })).toBe('Assign: You')
    expect(line('assign_1', { to: { kind: 'member', id: 'gone' } })).toBe('Assign: Somebody who left')
    expect(line('notify_me_1', { title: 'x', to: { kind: 'assigned' } })).toBe('Internal notification: The assigned person')
    expect(line('notify_me_1', { title: 'Look here' })).toBe('Internal notification: Look here')
    expect(line('wait_reply_1', { from: 'teammate', timeout: { amount: 5, unit: 'minutes' } })).toBe('Wait for a teammate: An answer, or 5 minutes')
    expect(line('followers_1', { action: 'add', who: { kind: 'members', ids: [OWNER, JO] } })).toBe('Followers: Add you and Jo')
    expect([triggerText(on('assigned_changed', { to: 'somebody', people: [KIM, OWNER] }), names), triggerText(on('assigned_changed', { to: 'nobody' }), names), triggerText(on('teammate_answered', { channel: 'sms', contains: 'price' }), names), triggerText(on('task_completed', { whose: [KIM], by: [LEE] }), names), triggerText(on('task_completed'), names)])
      .toEqual(['A contact is given to Kim or you', 'A contact has nobody any more', 'A teammate texts a contact and says "price"', 'A task of Kim for a contact is done by Lee', 'A task for a contact is done'])
  })
  it('saves nothing over what a teammate changed, until somebody says what counts', async () => {
    const wf = (body: string, updatedAt: number) => ({ id: 'w', name: 'W', updatedAt, draft: { triggers: [], steps: [note(body)] } }) as unknown as Parameters<Draft['take']>[0], sent: any[] = []
    const d = new Draft(wf('one', 5), async p => { sent.push(p.openedAt); throw Object.assign(new Error('Changed'), { code: 'stale', data: { by: 'Sam', at: 9 } }) })
    d.edit(() => wf('mine', 0).draft); await expect(d.flush()).rejects.toThrow('Changed')
    d.edit(() => wf('mine too', 0).draft); await expect(d.flush()).rejects.toThrow('Sam changed the steps')
    expect([sent, d.state.stale, d.graph.steps[0].config.body]).toEqual([[5], { by: 'Sam', at: 9 }, 'mine too'])
    d.take(wf('theirs', 9)); expect([d.state.stale, d.state.save, d.unsaved, d.graph.steps[0].config.body]).toEqual([undefined, 'saved', false, 'theirs'])
    d.undo(); expect(d.graph.steps[0].config.body).toBe('mine too')
  })
})
