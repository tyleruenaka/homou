import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeopleInput } from '../shared/campaigns.ts'
import type { WorkflowBranch, WorkflowStep } from '../shared/types.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { lookAt } from '../server/ai/screen.ts'
import { app } from '../server/app.ts'
import { blocklist, calls, contacts, db, emailSends, mailboxes, messages, notifications, tasks, workflowPeople, workflowRuns, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent, runAs } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { bookAppointment, createCalendar, listCalendars } from '../server/services/calendars.ts'
import { createContact, getContact, mergeContacts, setDnd, updateContact } from '../server/services/contacts.ts'
import { countConversations, listConversations, listMessages } from '../server/services/conversations.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { practiceReply, receiveMessage, recoverStuck, saveCall, sendMessage } from '../server/services/messages.ts'
import { setProtection } from '../server/services/protection.ts'
import { sendingToday } from '../server/services/sending-today.ts'
import { addTag, listTags, resolveTag } from '../server/services/tags.ts'
import { listTasks, updateTask } from '../server/services/tasks.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { checkWorkflow } from '../server/workflows/check.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople, listPeople, personsOf, removePeople, updatePeople } from '../server/workflows/people.ts'
import { getRun, getWorkflow, logsOf } from '../server/workflows/runs.ts'
import { counts, createWorkflow, listSummaries, pauseWorkflow, publish, saveWorkflow, summaryOf, unpublish } from '../server/workflows/store.ts'
import { at, box, clean, DAY, fakeProvider, flow, goTo, HOUR, leadOf, local, MIN, person, reply, restart, run, runDays, tick, world, ZONE } from './campaign-world.ts'

/** These are about other things, so they send whatever the time is. */
const ANY_HOUR = { window: null }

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
const START = at(2027, 6, 7, 8), NINE = at(2027, 6, 7, 9)
let calendarId = ''
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer); calendarId = createCalendar({ name: 'Calls', durationMin: 30, intervalMin: 30, minNoticeMin: 0 }).id })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  setSetting('practice_mode', true)
  saveAiSettings({ mode: null, paused: false, problem: null })
  clean()
})
afterEach(async () => { useFakeModel(null); await settled(); vi.useRealTimers() })

const settled = async () => { await workflowsSettled(); await eventsSettled() }
const s = (id: string, config: Record<string, any> = {}, branches?: WorkflowBranch[]): WorkflowStep => ({ id, type: id.replace(/_\d+$/, ''), config, ...(branches && { branches }) })
const b = (id: string, steps: WorkflowStep[] = [], conditions?: { field: string; op: string; value?: unknown }[]): WorkflowBranch => ({ id, name: id, steps, ...(conditions && { filters: { match: 'all', conditions } }) } as WorkflowBranch)
const mail = (n: number, config: Record<string, any> = {}) => s(`send_email_${n}`, { subject: `Subject ${n}`, html: `<p>Email ${n} for {{firstName}}</p>`, thread: 'new', ...config })
const pause = (amount: number, unit = 'days', n = 1) => s(`wait_${n}`, { mode: 'duration', duration: { amount, unit } })
const text = (body: string, n = 1) => s(`send_sms_${n}`, { body })
let p = 100
const reachable = (more = {}) => person({ phone: `+1415555${String(++p).padStart(4, '0')}`, ...more })
/** Turned on with these people on its list. */
async function on(steps: WorkflowStep[], people: { id: string }[], settings: Parameters<typeof flow>[1] = {}, triggers: Parameters<typeof flow>[2] = [], how: Parameters<typeof publish>[1] = {}, input: PeopleInput = {}) {
  const w = flow(steps, settings, triggers)
  if (people.length) { const got = await addPeople(w.id, { contactIds: people.map(x => x.id), source: 'leads.csv', ...input }); if (got.added !== people.length) throw new Error(JSON.stringify(got)) }
  return publish(w.id, how)
}
const said = (contactId: string) => world.sent.filter(x => x.contactId === contactId).map(x => x.body.split(' ').slice(0, 2).join(' '))
const status = (w: { id: string }, c: { id: string }) => { const l = leadOf(w.id, c.id); return [l.status, l.note] }
const lines = (w: { id: string }, c: { id: string }) => logsOf(leadOf(w.id, c.id).runId!).map(l => l.detail)
const textsTo = (c: { id: string }) => listMessages({ contactId: c.id }).filter(m => m.channel === 'sms' && m.direction === 'out').map(m => m.body)
const texted = (c: { id: string; phone: string | null }, body: string) => receiveMessage({ channel: 'sms', from: c.phone!, body, provider: 'practice', providerId: crypto.randomUUID(), createdAt: Date.now() })
const rowsOf = (w: { id: string }) => db.select().from(emailSends).where(eq(emailSends.workflowId, w.id)).all()
const req = async (method: string, path: string, body?: unknown) => { const r = await app.request(`http://localhost:4747/api/workflows${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: r.status, body: await r.json() as any } }
const opened = async (contactId: string, n = 0) => { noteEvent(world.sent.filter(x => x.contactId === contactId)[n].id, { type: 'open' }); await settled() }

// ---- Emails with everything else in between ----

describe('a list with more than emails', () => {
  it('goes through email, wait, opened or not, call task, text, AI, tag and goal', async () => {
    box('a', { gapMin: 1 }); saveAiSettings({ mode: 'signin' }); useFakeModel(async () => ({ text: 'a line from AI' }))
    const tag = resolveTag('warm'), [yes, no] = [reachable(), reachable()]
    const w = await on([
      s('ai_write_1', { prompt: 'x' }), mail(1, { html: '<p>Email 1 {{steps.ai_write_1.text}}</p>' }), pause(2),
      s('if_else_1', {}, [b('opened', [s('create_task_1', { title: 'Call {{contact.first_name}}', type: 'call' }), s('add_tag_1', { tagIds: [tag.id] })], [{ field: 'emails.send_email_1.opened', op: 'is_true' }]), b('none', [mail(2, { thread: 'reply', subject: '' })])]),
      pause(1, 'days', 2), text('Hello {{contact.first_name}}'), s('goal_1', { event: 'replied', otherwise: 'wait' }), s('add_note_1', { body: 'They answered' }),
    ], [yes, no], { email: { trackOpens: true, textOnly: 'off' } })
    await run(at(2027, 6, 7, 10), MIN)
    expect(world.sent.map(x => [x.contactId, x.body])).toEqual([[yes.id, 'Email 1 a line from AI'], [no.id, 'Email 1 a line from AI']])
    await opened(yes.id)
    // Two calendar days later, when the hours open.
    await runDays(3, 5 * MIN)
    expect(listTasks({ contactId: yes.id })).toMatchObject([{ title: `Call ${yes.firstName}`, type: 'call', workflowId: w.id, stepId: 'create_task_1' }])
    expect(getContact(yes.id).tags.map(t => t.name)).toEqual(['warm'])
    expect(said(no.id)).toEqual(['Email 1', 'Email 2']); expect(said(yes.id)).toEqual(['Email 1'])
    await runDays(1, 5 * MIN)
    expect([textsTo(yes), textsTo(no)]).toEqual([[`Hello ${yes.firstName}`], [`Hello ${no.firstName}`]])
    expect(db.select().from(messages).where(eq(messages.channel, 'sms')).all().every(m => m.workflowId === w.id && m.stepId === 'send_sms_1')).toBe(true)
    // Texts keep to the sending hours of the list.
    for (const m of db.select().from(messages).where(eq(messages.channel, 'sms')).all()) expect(local(m.createdAt).getHours()).toBeGreaterThanOrEqual(9)
    texted(yes, 'Yes, call me'); await settled()
    expect(status(w, yes)).toEqual(['done', null])
    expect(status(w, no)[0]).toBe('active')
    expect(counts(w.id).if_else_1).toMatchObject({ done: 2, paths: { opened: 1, none: 1 } })
  })
  it('gives someone a trigger brings everything right away, while a list waits in line', async () => {
    box('a', { gapMin: 8, dailyLimit: 200 })
    const list = Array.from({ length: 200 }, () => person()), w = await on([mail(1), pause(3), mail(2)], list, {}, [{ id: 't1', type: 'tag_added', config: {} }])
    saveWorkflow(w.id, { settings: ANY_HOUR })
    await run(at(2027, 6, 7, 9, 10), MIN)
    expect(world.sent.length).toBeLessThanOrEqual(2)
    // At night, and on a day without any sending hours.
    vi.setSystemTime(at(2027, 6, 12, 22)); const lead = person(), before = Date.now()
    db.run(sql`insert into contact_tags (contact_id, tag_id) select ${lead.id}, id from tags limit 0`)
    enrollAs(getWorkflow(w.id), { contactId: lead.id }, { type: 'tag_added', label: 'Tag added' }); await settled()
    expect(world.sent.at(-1)).toMatchObject({ contactId: lead.id, at: before })
    expect(rowsOf(w).find(x => x.contactId === lead.id)).toMatchObject({ paced: false })
    expect(rowsOf(w).filter(x => x.contactId !== lead.id).every(x => x.paced)).toBe(true)
    // Three times 24 hours, not three calendar days.
    expect(getRun(leadOf(w.id, lead.id).runId!)!.resumeAt).toBe(before + 3 * DAY)
  })
  it('lets only a few ahead of their first email, so AI never runs for the whole list at once', async () => {
    for (const id of ['a', 'b']) box(id, { gapMin: 1, dailyLimit: 50 })
    saveAiSettings({ mode: 'signin' })
    let asked = 0; useFakeModel(async () => { asked++; return { text: 'x' } })
    for (let k = 0; k < 10; k++) db.insert(contacts).values(Array.from({ length: 500 }, (_, i) => ({ id: `c${k * 500 + i}`, firstName: 'N', email: `n@many${k * 500 + i}.example`, type: 'cold' as const }))).run()
    const w = await on([s('ai_write_1', { prompt: 'x' }), mail(1, { html: '<p>{{steps.ai_write_1.text}} x</p>' })], Array.from({ length: 5_000 }, (_, i) => ({ id: `c${i}` })), { sending: { newPerDay: null, dailyLimit: 1000 } })
    vi.setSystemTime(NINE); await tick()
    expect(asked).toBe(20)
    await run(at(2027, 6, 7, 9, 20), MIN)
    // Somebody new starts for everyone who got theirs.
    expect(world.sent.length).toBeGreaterThan(5); expect(asked - world.sent.length).toBeGreaterThanOrEqual(18); expect(asked - world.sent.length).toBeLessThanOrEqual(20)
    const ticks = Array.from({ length: 5 }, () => { const t = performance.now(); summaryOf(w.id); return performance.now() - t })
    expect(Math.min(...ticks)).toBeLessThan(200)
    const { startPeople } = await import('../server/workflows/people.ts'), looks = Array.from({ length: 5 }, () => { const t = performance.now(); startPeople(); return performance.now() - t })
    expect(Math.min(...looks)).toBeLessThan(50)
    expect((await req('GET', `/${w.id}/people?limit=50`)).body).toMatchObject({ total: 5_000 })
    // One by one they would take a while to delete.
    db.delete(workflowRuns).run(); db.delete(contacts).run()
  })
  it('sends every lap of a loop once, also after one that failed was tried again', async () => {
    box('a', { gapMin: 1 })
    const c = person(), w = await on([mail(1), pause(1), s('if_else_1', {}, [b('more', [s('go_to_1', { stepId: 'send_email_1' })], [{ field: 'contact.city', op: 'is_empty' }]), b('none')])], [c])
    await run(at(2027, 6, 7, 9, 10), MIN); await runDays(2, 10 * MIN)
    expect(world.sent).toHaveLength(2)
    world.fail = () => 'Gmail refused this email: strange'
    await runDays(1, 10 * MIN)
    expect(status(w, c)).toEqual(['failed', 'Could not be sent. Gmail refused this email: strange'])
    world.fail = () => null
    expect(updatePeople(w.id, { ids: [leadOf(w.id, c.id).id], action: 'resume' })).toBe(1)
    await runDays(1, 10 * MIN)
    expect(world.sent).toHaveLength(3)
    expect(new Set(world.sent.map(x => x.id)).size).toBe(3)
  })
  it('goes on behind an email that cannot reach someone, and ends when only emails are left', async () => {
    box('a', { gapMin: 1 })
    const [none, blocked, dead] = [reachable({ email: undefined }), reachable(), reachable()]
    world.noMail.add(dead.email!.split('@')[1]); const w = await on([mail(1), pause(1), s('create_task_1', { title: 'Call', type: 'call' }), mail(2)], [none, blocked, dead]); db.insert(blocklist).values({ value: blocked.email! }).run()
    await run(at(2027, 6, 7, 10), MIN); await runDays(2, 10 * MIN)
    expect(world.sent).toEqual([])
    for (const c of [none, blocked, dead]) expect(listTasks({ contactId: c.id })).toHaveLength(1)
    expect([none, blocked, dead].map(c => status(w, c))).toEqual([['stopped', 'No email address'], ['stopped', 'On your never-email list'], ['stopped', `Nothing takes email at ${dead.email!.split('@')[1]}`]])
  })
  it('skips the emails after a bounce and still calls', async () => {
    box('a', { gapMin: 1 })
    const c = reachable(), w = await on([mail(1), pause(1), mail(2), s('create_task_1', { title: 'Call', type: 'call' })], [c])
    await run(at(2027, 6, 7, 10), MIN)
    noteEvent(world.sent[0].id, { type: 'bounce', detail: 'That email address does not exist.', hard: true }); await settled()
    expect(getContact(c.id).emailStatus).toBe('invalid')
    await runDays(2, 10 * MIN)
    expect(world.sent).toHaveLength(1); expect(listTasks({ contactId: c.id })).toHaveLength(1)
    expect(lines(w, c)).toContain('Skipped: an email to them bounced before')
  })
})

// ---- When someone answers ----

describe('answers', () => {
  const goal = [mail(1), pause(2), mail(2), s('goal_1', { event: 'replied', otherwise: 'end' }), s('add_note_1', { body: 'x' }), pause(1, 'days', 2), mail(3)]
  it('lets a goal win over stopping and over "Not interested", and an unsubscribe end it anyway', async () => {
    box('a', { gapMin: 1 })
    const [no, stop] = [person(), person()], w = await on(goal, [no, stop])
    await run(at(2027, 6, 7, 10), MIN)
    const [first, second] = [no, stop].map(c => world.sent.find(x => x.contactId === c.id)!)
    await reply(first, 'Not interested, thanks'); await settled()
    expect(leadOf(w.id, no.id)).toMatchObject({ status: 'active', stepId: 'wait_2', interest: 'not_interested' })
    await reply(second, 'Please remove me from your list'); await settled()
    expect(status(w, stop)[0]).toBe('unsubscribed')
    // Nobody hears more while they wait for the owner.
    vi.setSystemTime(Date.now() + MIN); await sendMessage({ contactId: no.id, channel: 'sms', body: 'x', to: '+14155550199' }).catch(() => {}); await sendMessage({ contactId: no.id, channel: 'email', subject: 'x', body: 'All right' })
    await runDays(2, 10 * MIN)
    // Email 2 was skipped, because the goal comes after it.
    expect([said(no.id), said(stop.id)]).toEqual([['Email 1', 'All right', 'Email 3'], ['Email 1']])
  })
  it('uses an answer for the step that waits for it, and the next one stops it', async () => {
    box('a', { gapMin: 1 })
    const c = person(), w = await on([mail(1), s('wait_reply_1', { timeout: { amount: 3, unit: 'days' } }, [b('replied', [s('add_note_1', { body: 'got it' }), pause(1), mail(2)]), b('timeout')])], [c])
    await run(at(2027, 6, 7, 10), MIN)
    await reply(world.sent[0], 'Hm, who are you?'); await settled()
    expect(leadOf(w.id, c.id)).toMatchObject({ status: 'active', stepId: 'wait_1' })
    await sendMessage({ contactId: c.id, channel: 'email', subject: 'x', body: 'Sam' })
    await runDays(1, 10 * MIN); await run(at(2027, 6, 8, 10), MIN)
    expect(said(c.id)).toEqual(['Email 1', 'Sam', 'Email 2'])
    // They had got everything, and answered after all.
    expect(status(w, c)[0]).toBe('done')
    await reply(world.sent[2], 'Ah'); await settled()
    expect(status(w, c)[0]).toBe('replied')
  })
  it('is not ended by what its own steps do', async () => {
    box('a', { gapMin: 1 })
    const c = person(), w = await on([mail(1), s('book_appointment_1', { calendarId, after: { amount: 1, unit: 'days' } }), s('update_fields_1', { values: [{ field: 'contact.type', value: 'customer' }] }), s('set_dnd_1', { channel: 'sms', on: true }), pause(1), s('add_note_1', { body: 'still here' })], [c])
    await run(at(2027, 6, 7, 10), MIN); await runDays(2, 10 * MIN)
    expect(getContact(c.id).type).toBe('customer')
    expect(status(w, c)).toEqual(['done', null])
    // Somebody else doing the same is a reason.
    const d = person(), v = await on([mail(1), pause(5), mail(2)], [d]); await run(Date.now() + 2 * HOUR, 5 * MIN); await runDays(1, 10 * MIN)
    bookAppointment({ calendarId: listCalendars()[0].id, contactId: d.id, startAt: Date.now() + 3 * DAY }); await settled()
    expect(status(v, d)).toEqual(['stopped', 'Booked a meeting'])
  })
  it('writes down who answered, whatever way they took', async () => {
    box('a', { gapMin: 1 })
    const [mails, texts, picks, own] = [reachable(), reachable(), reachable(), reachable()], w = await on([mail(1), text('Hi'), s('create_task_1', { title: 'Call', type: 'call' }), pause(9)], [mails, texts, picks, own], { stopOnResponse: false })
    await run(at(2027, 6, 7, 11), MIN)
    // No phone is connected here, so the texts were only played. An answer to those would not count.
    db.update(messages).set({ simulated: false }).where(eq(messages.channel, 'sms')).run()
    const first = (c: { id: string }) => leadOf(w.id, c.id).firstAnswerAt
    await reply(world.sent.find(x => x.contactId === mails.id)!, 'Yes')
    texted(texts, 'STOP'); expect(first(texts)).toBeNull()
    texted(texts, 'Sorry, yes'); await settled()
    const call = (c: { id: string; phone: string | null }, more: Partial<typeof calls.$inferInsert> = {}) => saveCall({ contactId: c.id, direction: 'out', status: 'completed', startedAt: Date.now(), ...more })
    call(picks, { status: 'no_answer' }); expect(first(picks)).toBeNull()
    call(picks); await settled()
    // The last text was one the owner wrote, so the answer is theirs.
    vi.setSystemTime(Date.now() + MIN); await sendMessage({ contactId: own.id, channel: 'sms', body: 'Me again' }); db.update(messages).set({ simulated: false }).where(eq(messages.channel, 'sms')).run(); vi.setSystemTime(Date.now() + MIN); texted(own, 'Hi you'); await settled()
    expect([mails, texts, picks, own].map(c => !!first(c))).toEqual([true, true, true, false])
    expect(listPeople(w.id, { show: 'answered' }).rows.map(r => r.contactId).sort()).toEqual([mails.id, texts.id, picks.id].sort())
    // A call long after the task was ticked off is about something else.
    const late = reachable(), v = await on([mail(1), s('create_task_1', { title: 'Call', type: 'call' }), pause(9)], [late]); await run(Date.now() + HOUR, 2 * MIN)
    updateTask(listTasks({ contactId: late.id })[0].id, { completedAt: Date.now() }); vi.setSystemTime(Date.now() + 2 * HOUR); call(late); await settled()
    expect(leadOf(v.id, late.id).firstAnswerAt).toBeNull()
  })
  it('ends a list for someone who answers another one, or something the owner wrote', async () => {
    box('a', { gapMin: 1 })
    const [both, hand] = [person(), person()], one = await on([mail(1), pause(3), mail(2)], [both, hand]), two = await on([mail(1), pause(3), mail(2)], [both], { sending: { includeBusy: true, startDate: '2027-06-09' } })
    await run(at(2027, 6, 7, 10), MIN)
    await reply(world.sent.find(x => x.contactId === both.id)!, 'Yes'); await settled()
    expect([status(one, both)[0], status(two, both)]).toEqual(['replied', ['stopped', `Replied to "${one.name}"`]])
    vi.setSystemTime(Date.now() + MIN); await sendMessage({ contactId: hand.id, channel: 'email', subject: 'Lunch', body: 'Tomorrow?', mailboxId: 'a' }); vi.setSystemTime(Date.now() + MIN)
    await reply(world.sent.at(-1)!, 'Sure'); await settled()
    expect(status(one, hand)).toEqual(['replied', 'They wrote to you'])
  })
  it('stops a list, not a reminder, for a call, a customer and do not disturb', async () => {
    box('a', { gapMin: 1 })
    const all = [reachable(), reachable(), reachable()], [calls_, buys, quiet] = all, w = await on([mail(1), pause(3), mail(2)], all), reminder = publish(createWorkflow({ name: 'Reminder', settings: ANY_HOUR, graph: { triggers: [], steps: [text('Hi'), pause(3), text('Again', 2)] } }).id)
    for (const c of all) enrollAs(reminder, { contactId: c.id }, { type: 'manual' })
    await run(at(2027, 6, 7, 10), MIN)
    saveCall({ contactId: calls_.id, direction: 'in', status: 'missed', startedAt: Date.now() }); updateContact(buys.id, { type: 'customer' }); setDnd(quiet.id, { email: true }); await settled()
    expect(all.map(c => status(w, c))).toEqual([['replied', 'They called you'], ['stopped', 'Became a customer'], ['stopped', 'Asked not to get emails']])
    expect(all.map(c => status(reminder, c)[0])).toEqual(['active', 'active', 'active'])
  })
  it('counts an answer that was filed quietly, and one to an automation without a list', async () => {
    box('a', { gapMin: 1 })
    const [c, d] = [person(), person()], w = await on([mail(1), pause(1), mail(2)], [c]), plain = publish(createWorkflow({ name: 'Welcome', settings: { stopOnResponse: true }, graph: { triggers: [], steps: [mail(1), pause(1), mail(2)] } }).id)
    enrollAs(plain, { contactId: d.id }, { type: 'manual' })
    await run(at(2027, 6, 7, 10), MIN)
    await reply(world.sent.find(x => x.contactId === c.id)!, 'Yes, tell me more', { bulk: true }); await settled()
    expect(status(w, c)[0]).toBe('replied')
    await reply(world.sent.find(x => x.contactId === d.id)!, 'Tell me more'); await settled()
    expect(leadOf(plain.id, d.id)).toMatchObject({ status: 'replied', interest: 'interested' })
    // Rules label it, and nobody is told that a welcome email did well.
    expect(db.select().from(notifications).all().map(x => x.title)).toContain(`${c.name} is interested`)
    expect(db.select().from(notifications).all().map(x => x.title)).not.toContain(`${d.name} is interested`)
  })
})

// ---- Starting, holding, stopping ----

describe('people on the list', () => {
  it('starts one group a day, and after a week asleep still only one', async () => {
    box('a', { gapMin: 1, dailyLimit: 100 })
    const w = await on([mail(1)], Array.from({ length: 12 }, () => person()), {}, [], {}, { start: { size: 3, every: { amount: 1, unit: 'days' } } }), days = () => Map.groupBy(world.sent, x => local(x.at).getDate())
    await run(at(2027, 6, 7, 12), 2 * MIN); expect(world.sent).toHaveLength(3)
    const waiting = () => new Set(listPeople(w.id, { show: 'waiting' }).rows.map(r => r.where))
    expect(waiting()).toEqual(new Set(['Starts with a later group']))
    vi.setSystemTime(at(2027, 6, 8, 11)); expect(waiting()).toEqual(new Set(['In line to start'])); vi.setSystemTime(at(2027, 6, 7, 12))
    await runDays(1, 10 * MIN); await run(at(2027, 6, 8, 12), 2 * MIN); expect(world.sent).toHaveLength(6)
    vi.setSystemTime(at(2027, 6, 16, 10)); await run(at(2027, 6, 16, 16), 2 * MIN)
    expect([...days()].map(([d, x]) => [d, x.length])).toEqual([[7, 3], [8, 3], [16, 3]])
    expect(summaryOf(w.id).people).toMatchObject({ total: 12, waiting: 3 })
  })
  it('starts at the time that was picked, on or off a list', async () => {
    box('a', { gapMin: 1 })
    const w = await on([mail(1)], [person()], {}, [], {}, { start: { at: at(2027, 6, 9, 14) } }), texts = publish(createWorkflow({ name: 'Texts', settings: ANY_HOUR, graph: { triggers: [], steps: [text('Hi')] } }).id), c = reachable()
    await addPeople(texts.id, { contactIds: [c.id], start: { at: at(2027, 6, 9, 3) } })
    expect(leadOf(w.id, db.select().from(workflowPeople).all()[0].contactId)).toMatchObject({ status: 'waiting', where: 'Starts Wed 2:00 PM', nextAt: at(2027, 6, 9, 14) })
    await runDays(2, 10 * MIN); expect([world.sent.length, textsTo(c).length]).toEqual([0, 0])
    await goTo(at(2027, 6, 9, 3)); expect(textsTo(c)).toHaveLength(1)
    await run(at(2027, 6, 9, 13, 50), 10 * MIN); expect(world.sent).toHaveLength(0)
    await run(at(2027, 6, 9, 14, 10), MIN); expect(world.sent).toHaveLength(1)
  })
  it('holds people, automations and goals where they are, and carries on from there', async () => {
    box('a', { gapMin: 1 })
    const [one, two] = [reachable(), reachable()], w = await on([mail(1), pause(1), text('Then a text'), s('goal_1', { event: 'replied', otherwise: 'wait' }), text('After', 2)], [one, two], { stopOnResponse: false })
    await run(at(2027, 6, 7, 10), MIN)
    updatePeople(w.id, { ids: [leadOf(w.id, one.id).id], action: 'pause' })
    await runDays(2, 10 * MIN)
    expect([textsTo(one).length, textsTo(two).length]).toEqual([0, 1])
    expect(leadOf(w.id, one.id)).toMatchObject({ status: 'paused', where: 'On hold' })
    pauseWorkflow(w.id); expect(summaryOf(w.id).status).toBe('paused')
    // An answer reaches the goal during the pause. It is there when it carries on.
    texted(two, 'Yes'); await settled(); await runDays(1, 10 * MIN)
    expect(textsTo(two)).toHaveLength(1)
    updatePeople(w.id, { ids: [leadOf(w.id, one.id).id], action: 'resume' })
    expect(checkWorkflow(w.id).due).toEqual({ texts: 2, tasks: 0, other: 0 })
    publish(w.id); vi.setSystemTime(at(2027, 6, 10, 10)); await tick()
    expect([textsTo(one), textsTo(two)]).toEqual([['Then a text'], ['Then a text', 'After']])
  })
  it('takes out the people who are in it and leaves the ones who did not start', async () => {
    box('a', { gapMin: 1, dailyLimit: 2 })
    const people = Array.from({ length: 30 }, () => person()), w = await on([mail(1), pause(1), mail(2)], people)
    await run(at(2027, 6, 7, 10), MIN)
    const before = summaryOf(w.id).people
    unpublish(w.id, true)
    const now = listPeople(w.id, { limit: 100 })
    expect(now.counts.stopped).toBeGreaterThan(0)
    expect(now.rows.filter(r => !r.runId && r.status === 'waiting').every(r => r.where === 'Starts when you turn it on')).toBe(true)
    expect(now.total).toBe(before.total)
    await runDays(2, 10 * MIN); expect(world.sent).toHaveLength(2)
    // Turned off and left to finish, nobody new starts and those in it get the rest.
    const x = await on([mail(1), pause(1), mail(2)], [person(), person()], { sending: { newPerDay: 1 } }); await run(Date.now() + 10 * HOUR, 5 * MIN); await runDays(1, 10 * MIN)
    const got = rowsOf(x).length; unpublish(x.id, false); await runDays(4, 10 * MIN)
    expect(rowsOf(x).length).toBe(got + 1)
  })
  it('counts who may be added by what the steps need', async () => {
    const [both, phone, email, neither] = [reachable(), reachable({ email: undefined }), person(), createContact({ firstName: 'Nobody' })], ids = [both, phone, email, neither].map(c => c.id)
    const into = async (steps: WorkflowStep[], list = false) => { const w = createWorkflow({ name: 'x', ...(list && { list }), graph: { triggers: [], steps } } as Parameters<typeof createWorkflow>[0]), r = await addPeople(w.id, { contactIds: ids }); return [r.added, Object.fromEntries(r.skipped.map(x => [x.reason, x.count]))] }
    expect(await into([mail(1)])).toEqual([2, { 'No email address': 2 }])
    expect(await into([text('x')])).toEqual([2, { 'No phone number': 2 }])
    expect(await into([s('create_task_1', { title: 'Call', type: 'call' })])).toEqual([2, { 'No phone number': 2 }])
    expect(await into([mail(1), text('x')], true)).toEqual([3, { 'No email address or phone number': 1 }])
    expect(await into([s('add_note_1', { body: 'x' })])).toEqual([4, {}])
  })
  it('finds people of a file by email, or else by phone', async () => {
    const known = reachable(), w = createWorkflow({ name: 'x', settings: ANY_HOUR, graph: { triggers: [], steps: [text('x'), mail(1)] } })
    const got = await addPeople(w.id, { source: 'a.csv', rows: [{ firstName: 'Zed', phone: known.phone!, jobTitle: 'Boss' }, { firstName: 'New', phone: '(415) 555-0177' }, { firstName: 'New too', phone: '(415) 555-0177' }, { firstName: 'Gone' }] })
    expect([got.added, got.skipped, got.contactIds[0]]).toEqual([2, [{ reason: 'Already in it', count: 1 }, { reason: 'No email address or phone number', count: 1 }], known.id])
    expect(getContact(known.id)).toMatchObject({ firstName: known.firstName, jobTitle: 'Boss' })
  })
  it('asks once about addresses nobody could check, and never writes to one that does not work', async () => {
    box('a', { gapMin: 1 })
    const rows = (['valid', 'catch_all', 'catch_all', 'unknown', 'invalid', null] as const).map((emailStatus, i) => ({ firstName: `F${i}`, email: `f${i}@list${i}.example`, emailStatus })), w = flow([mail(1)])
    expect(await addPeople(w.id, { rows })).toMatchObject({ added: 0, ask: [{ status: 'catch_all', count: 2 }, { status: 'unknown', count: 1 }], skipped: [{ reason: 'Their address does not work', count: 1 }] })
    expect([db.select().from(workflowPeople).all().length, db.select().from(contacts).all().length]).toEqual([0, 0])
    expect(await addPeople(w.id, { rows, unsure: 'leave_out' })).toMatchObject({ added: 2, skipped: [{ reason: 'Catch-all address', count: 2 }, { reason: 'Nobody could check their address', count: 1 }, { reason: 'Their address does not work', count: 1 }] })
    expect(await addPeople(w.id, { rows, unsure: 'add' })).toMatchObject({ added: 3 })
    expect(listPeople(w.id).rows.map(r => r.contact.emailStatus).sort()).toEqual(['catch_all', 'catch_all', 'unknown', 'valid', null].sort())
    // A new address is a new start.
    const bad = person({ emailStatus: 'invalid' }); updateContact(bad.id, { email: 'better@list.example' }); expect(getContact(bad.id).emailStatus).toBeNull()
  })
  it('may be gone through again when that is allowed, from the same mailbox', async () => {
    for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1 })
    const c = person(), w = await on([mail(1)], [c], { allowReentry: true }); await run(at(2027, 6, 7, 10), MIN)
    expect((await addPeople(w.id, { contactIds: [c.id] })).added).toBe(1)
    expect(leadOf(w.id, c.id).status).toBe('waiting')
    await run(at(2027, 6, 7, 12), MIN)
    expect(world.sent).toHaveLength(2); expect(new Set(world.sent.map(x => x.mailbox)).size).toBe(1)
    saveWorkflow(w.id, { settings: { allowReentry: false } })
    expect((await addPeople(w.id, { contactIds: [c.id] })).skipped).toEqual([{ reason: 'They have been through it before', count: 1 }])
  })
  it('keeps the one who is further along when two people turn out to be one', async () => {
    box('a', { gapMin: 1 })
    const [keep, other] = [person(), person()], w = await on([mail(1), pause(1), mail(2)], [other]); await run(at(2027, 6, 7, 10), MIN)
    await addPeople(w.id, { contactIds: [keep.id] })
    mergeContacts(keep.id, other.id); await settled(); await runDays(2, 10 * MIN)
    expect(leadOf(w.id, keep.id)).toMatchObject({ status: 'done', leftOut: null, mailboxId: 'a', emails: 2 }); expect(listPeople(w.id).total).toBe(1)
    expect(world.sent.map(x => x.body.slice(0, 7))).toEqual(['Email 1', 'Email 2'])
  })
  it('can be taken out, and shows everywhere they are', async () => {
    box('a', { gapMin: 1 })
    const c = person(), one = await on([mail(1), pause(1), mail(2)], [c]), two = await on([mail(1)], [c], { sending: { includeBusy: true } }); await run(at(2027, 6, 7, 12), MIN)
    expect(personsOf(c.id).map(x => [x.workflowName, x.status])).toEqual([[one.name, 'active'], [two.name, 'done']])
    expect(removePeople(one.id, [leadOf(one.id, c.id).id])).toBe(1)
    expect((await req('GET', `/contact/${c.id}`)).body).toHaveLength(1)
    await runDays(2, 10 * MIN); expect(rowsOf(one)).toHaveLength(1)
  })
})

// ---- Every setting does something ----

describe('settings', () => {
  it('goes into a folder without counting as changed, and a copy of it lies there too', async () => {
    box('a')
    const w = await on([mail(1)], [person()]), before = summaryOf(w.id)
    vi.setSystemTime(START + HOUR)
    expect((await req('PATCH', `/${w.id}`, { folder: ' Sales ' })).body.folder).toBe('Sales')
    expect(summaryOf(w.id)).toMatchObject({ folder: 'Sales', updatedAt: before.updatedAt, hasUnpublishedChanges: false })
    expect((await req('POST', `/${w.id}/duplicate`)).body.folder).toBe('Sales')
    expect(lookAt('/workflows?folder=Sales').text).toContain('Automations in the folder "Sales": 2.')
    expect((await req('POST', '', { name: 'Started in a folder', folder: 'Care' })).body.folder).toBe('Care')
    await req('PATCH', `/${w.id}`, { name: 'Another name' }); expect(getWorkflow(w.id).folder).toBe('Sales')
    await req('PATCH', `/${w.id}`, { folder: null }); expect(getWorkflow(w.id).folder).toBeNull()
  })
  it('sends in several stretches of the day, and waits end when the next one opens', async () => {
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
    const windows = [{ days: ['mon' as const, 'tue' as const], start: '09:00', end: '09:20' }, { days: ['mon' as const], start: '14:00', end: '14:20' }, { days: ['mon' as const], start: '14:10', end: '14:30' }]
    await on([mail(1)], Array.from({ length: 80 }, () => person()), { sending: { windows, dailyLimit: 500 } })
    await run(at(2027, 6, 8, 18), MIN)
    const times = world.sent.map(x => { const d = local(x.at); return d.getHours() * 60 + d.getMinutes() })
    expect(times.length).toBeGreaterThan(40)
    expect(times.every(t => (t >= 540 && t < 560) || (t >= 840 && t < 870))).toBe(true)
    expect(times.some(t => t >= 860)).toBe(true)
  })
  it('keeps its own minutes between two emails when those are longer', async () => {
    box('a', { gapMin: 2, gapExtra: 0 })
    const gaps = () => world.sent.slice(1).map((x, i) => (x.at - world.sent[i].at) / MIN)
    await on([mail(1)], Array.from({ length: 10 }, () => person()), { sending: { gapMin: 10, gapRandom: 5 } })
    await run(at(2027, 6, 7, 12), MIN)
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(10); expect(Math.max(...gaps())).toBeLessThanOrEqual(16); expect(new Set(gaps()).size).toBeGreaterThan(1)
    // Shorter than the mailbox's, so the mailbox's counts.
    clean(); vi.setSystemTime(START); box('a', { gapMin: 9, gapExtra: 0 }); await on([mail(1)], Array.from({ length: 4 }, () => person()), { sending: { gapMin: 1, gapRandom: 0 } })
    await run(at(2027, 6, 7, 11), MIN)
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(9)
  })
  it('writes to so many people of one company a day, by its own limit or the one for all', async () => {
    const at_ = (n: number) => Array.from({ length: n }, (_, i) => person({ email: `x${i}${Math.random().toString(36).slice(2)}@acme.example` }))
    for (const [own, general, most] of [[3, 2, 3], [null, 2, 2], [0, 1, 6], [null, null, 6]] as const) {
      clean(); vi.setSystemTime(START); box('a', { gapMin: 1 }); setProtection({ perCompany: general })
      const w = await on([mail(1)], at_(6), { sending: { perCompanyDay: own } })
      await run(at(2027, 6, 7, 16), 2 * MIN)
      expect([own, general, world.sent.length]).toEqual([own, general, most])
      if (most < 6) expect(listPeople(w.id).rows.map(r => r.note)).toContain(`Waits until tomorrow. ${most} people at their company got an email today`)
    }
    // Over all of them, or only over this one.
    clean(); vi.setSystemTime(START); box('a', { gapMin: 1 }); setProtection({ perCompany: 1 }); const [x, y] = at_(2)
    await on([mail(1)], [x]); await run(at(2027, 6, 7, 9, 30), MIN); await on([mail(1)], [y]); await run(at(2027, 6, 7, 11), MIN); expect(world.sent).toHaveLength(1)
    const z = at_(1); await on([mail(1)], z, { sending: { perCompanyDay: 1 } }); await run(at(2027, 6, 7, 12), MIN); expect(said(z[0].id)).toHaveLength(1)
  })
  it('pauses at its own bounce limit', async () => {
    box('a', { gapMin: 1, dailyLimit: 200 }); setProtection({ bounceAfter: 10, bounceLimit: 50 })
    const w = await on([mail(1)], Array.from({ length: 20 }, () => person()), { sending: { bounceLimit: 5 } }); await run(at(2027, 6, 7, 12), MIN)
    for (const x of world.sent.slice(0, 2)) { noteEvent(x.id, { type: 'bounce', hard: true }); await settled() }
    expect(getWorkflow(w.id)).toMatchObject({ status: 'paused', pausedReason: 'Too many emails bounced, 2 of 20. Check the addresses before you carry on' })
    db.update(workflows).set({ pausedReason: 'Too many emails came back, 2 of 20. Check the addresses before you carry on' }).where(eq(workflows.id, w.id)).run(); publish(w.id)
    noteEvent(world.sent[2].id, { type: 'bounce', hard: true }); await settled(); expect(getWorkflow(w.id).status).toBe('published')
  })
  it('puts Cc and Bcc on every email, without anyone who asked for none', async () => {
    box('a', { gapMin: 1 }); const quiet = person(); setDnd(quiet.id, { email: true }); db.insert(blocklist).values({ value: 'never.example' }).run()
    const c = person(); await on([mail(1, { cc: 'Boss <boss@acme.example>' }), pause(1), mail(2, { thread: 'reply' })], [c], { email: { cc: ['team@mine.example', quiet.email!, c.email!], bcc: ['log@mine.example', 'x@never.example'] } })
    await run(at(2027, 6, 7, 10), MIN); await runDays(2, 10 * MIN)
    expect(world.sent.map(x => [x.cc, x.bcc])).toEqual([['Boss <boss@acme.example>, team@mine.example', 'log@mine.example'], ['team@mine.example', 'log@mine.example']])
  })
  it('has the unsubscribe button of mail apps, unless it is switched off', async () => {
    box('a', { gapMin: 1 }); await on([mail(1)], [person()]); await run(at(2027, 6, 7, 10), MIN); await on([mail(1)], [person()], { email: { optOutHeader: false } }); await run(at(2027, 6, 7, 11), MIN)
    expect(world.sent.map(x => 'List-Unsubscribe' in x.headers)).toEqual([true, false])
  })
  it('leaves out addresses that a whole team reads, unless told otherwise', async () => {
    const people = ['info@one.example', 'Sales@two.example', 'jane@three.example'].map(email => person({ email })), ids = people.map(x => x.id)
    expect(await addPeople(flow([mail(1)]).id, { contactIds: ids })).toMatchObject({ added: 1, skipped: [{ reason: 'A shared address such as info@', count: 2 }] })
    expect((await addPeople(flow([mail(1)], { sending: { sharedAddresses: true } }).id, { contactIds: ids })).added).toBe(3)
  })
  it('sends from every mailbox with a tag, also from one that gets it later', async () => {
    box('a', { gapMin: 1, tags: ['cold'] }); box('b', { gapMin: 1 }); box('c', { gapMin: 1 })
    await on([mail(1)], Array.from({ length: 30 }, () => person()), { email: { mailboxes: [], mailboxTags: ['cold'] } })
    await run(at(2027, 6, 7, 9, 10), MIN); expect(new Set(world.sent.map(x => x.mailbox))).toEqual(new Set(['a']))
    db.update(mailboxes).set({ tags: ['cold'] }).where(eq(mailboxes.id, 'c')).run()
    await run(at(2027, 6, 7, 9, 30), MIN); expect(new Set(world.sent.map(x => x.mailbox))).toEqual(new Set(['a', 'c']))
  })
  it('writes from the mailbox people know when none is picked, and to someone new from the main one', async () => {
    box('main', { gapMin: 1 }); box('b', { gapMin: 1 })
    const [knows, fresh] = [person(), person()]; await sendMessage({ contactId: knows.id, channel: 'email', subject: 'Hi', body: 'Hand-typed', mailboxId: 'b' }); await sendMessage({ contactId: fresh.id, channel: 'email', subject: 'Hi', body: 'x', mailboxId: 'main' }); db.delete(messages).where(eq(messages.contactId, fresh.id)).run()
    const w = await on([mail(1)], [knows, fresh], { email: { mailboxes: [] } }); await run(at(2027, 6, 7, 10), MIN)
    expect(rowsOf(w).map(x => [x.contactId, x.mailboxId])).toEqual(expect.arrayContaining([[knows.id, 'b'], [fresh.id, 'main']]))
  })
  it('spreads emails to customers in an automation that never had a list, and refuses nobody', async () => {
    box('a', { gapMin: 5 })
    const old = publish(createWorkflow({ name: 'News', settings: ANY_HOUR, graph: { triggers: [{ id: 't', type: 'contact_created', config: {} }], steps: [s('send_email_1', { subject: 'News for {{contact.first_name}}', html: '<p>Hello</p>' })] } }).id), people = Array.from({ length: 50 }, (_, i) => person({ type: 'customer', email: `c${i}@same.example` })); await settled(); world.sent.length = 0
    db.delete(workflowRuns).run(); db.delete(workflowPeople).run()
    expect(await addPeople(old.id, { contactIds: people.map(x => x.id) })).toMatchObject({ added: 50, skipped: [], spread: true })
    expect(getWorkflow(old.id).settings).toMatchObject({ email: { mailboxes: ['a'], optOut: 'none' }, sending: { includeCustomers: true, stopForCompany: false, sharedAddresses: true, perCompanyDay: 0 } })
    await run(at(2027, 6, 7, 10), MIN)
    expect(world.sent.length).toBeGreaterThan(5); expect(world.sent.length).toBeLessThan(15)
    expect(world.sent[0]).toMatchObject({ subject: expect.stringMatching(/^News for/), body: 'Hello' })
    // Ten or fewer just go.
    unpublish(old.id, true)
    const few = Array.from({ length: 3 }, () => person()), w = publish(createWorkflow({ name: 'Few', settings: ANY_HOUR, graph: { triggers: [], steps: [mail(1)] } }).id)
    expect((await addPeople(w.id, { contactIds: few.map(x => x.id) })).spread).toBe(false)
    vi.setSystemTime(at(2027, 6, 7, 23)); await tick(); expect(few.map(x => said(x.id).length)).toEqual([1, 1, 1])
  })
  it('keeps a wording off that an open builder still has, and cannot lose its pace while people are in it', async () => {
    box('a')
    const steps = [mail(1, { others: [{ id: 'b', subject: 'B', html: '<p>B</p>' }] })], w = await on(steps, [person()])
    saveWorkflow(w.id, { wordingsOff: ['send_email_1/b'] }); saveWorkflow(w.id, { graph: { triggers: [], steps } })
    expect(getWorkflow(w.id).wordingsOff).toEqual(['send_email_1/b'])
    expect(() => saveWorkflow(w.id, { settings: { sending: null } })).toThrow('People are still in it')
    expect((await req('PATCH', `/${w.id}`, { settings: { email: { shares: { a: 90 } } } })).body.error).toBe('The shares add up to 90, not to 100')
    expect((await req('PATCH', `/${w.id}`, { settings: { email: { shares: { a: 50, b: 50 } } } })).status).toBe(400)
  })
  it('names the limit that holds it back, and when it goes on', async () => {
    for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1, dailyLimit: 2 })
    const w = await on([mail(1)], Array.from({ length: 20 }, () => person()))
    await run(at(2027, 6, 7, 11), MIN)
    expect(summaryOf(w.id).holdUp).toEqual({ text: 'All 3 mailboxes are full for today. 6 more go out Tue 9:00 AM', calm: true })
    expect(sendingToday()).toBe('All 3 mailboxes are full for today. Up to 6 more go out tomorrow from 9:00 AM.')
    db.update(mailboxes).set({ paused: true }).where(eq(mailboxes.id, 'a')).run(); db.update(mailboxes).set({ paused: true }).where(sql`id in ('b', 'c')`).run()
    expect(summaryOf(w.id).holdUp?.text).toBe('None of its mailboxes can send right now')
  })
})

// ---- What sets off what ----

describe('"Something in an automation"', () => {
  const listen = (what: string, workflowId = '', more = {}) => publish(createWorkflow({ name: `On ${what}`, settings: ANY_HOUR, graph: { triggers: [{ id: 't', type: 'automation_event', config: { what, workflowId, ...more } }], steps: [s('add_note_1', { body: what })] } }).id)
  it('starts on everything that happens, once, and never by itself', async () => {
    box('a', { gapMin: 1 })
    const all = ['started', 'opened', 'clicked', 'replied', 'interested', 'not_interested', 'bounced', 'unsubscribed', 'finished'].map(what => [what, listen(what, '', { lists: true })] as const), pricing = listen('clicked', '', { contains: 'pricing', lists: true })
    // Whoever texts people because they opened an email must not text a cold list without having asked for it.
    const unasked = [listen('opened'), listen('clicked')]
    const [good, no, back, quiet] = Array.from({ length: 4 }, () => person()), w = await on([mail(1)], [good, no, back, quiet]), chosen = listen('opened', w.id), started = (id: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)).all().map(r => r.contactId)
    await run(at(2027, 6, 7, 10), MIN)
    const of = (c: { id: string }) => world.sent.find(x => x.contactId === c.id)!
    noteEvent(of(good).id, { type: 'open' }); noteEvent(of(good).id, { type: 'open' }); noteEvent(of(good).id, { type: 'open', machine: true }); noteEvent(of(good).id, { type: 'click', url: 'https://example.com/pricing' }); noteEvent(of(no).id, { type: 'click', url: 'https://example.com/other' })
    await settled(); await reply(of(good), 'Sounds great, tell me more'); await reply(of(no), 'Not interested'); noteEvent(of(back).id, { type: 'bounce', hard: true }); await settled(); noteEvent(of(quiet).id, { type: 'unsubscribe' }); await settled()
    const got = Object.fromEntries(all.map(([what, x]) => [what, started(x.id)]))
    expect(got).toMatchObject({ opened: [good.id], replied: expect.arrayContaining([good.id, no.id]), interested: [good.id], not_interested: [no.id], bounced: [back.id], unsubscribed: [quiet.id], finished: [] })
    expect(got.started).toHaveLength(4); expect(got.clicked).toHaveLength(2); expect(started(pricing.id)).toEqual([good.id])
    expect([...unasked, chosen].map(x => started(x.id))).toEqual([[], [], [good.id]])
    // Three days of silence later. Someone who answered is not silent.
    const silent = person(); await addPeople(w.id, { contactIds: [silent.id] }); await run(at(2027, 6, 7, 12), MIN); await runDays(4, 10 * MIN)
    expect(started(all[8][1].id)).toEqual([silent.id])
  })
  it('never starts itself, nor from anything that was only played', async () => {
    box('a', { gapMin: 1 })
    const own = await on([mail(1)], [person()], {}, [{ id: 't', type: 'automation_event', config: { what: 'opened' } }]); await run(at(2027, 6, 7, 10), MIN)
    const c = world.sent[0].contactId; await opened(c); await opened(c)
    expect(db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, own.id)).all()).toHaveLength(1)
    const other = listen('started'), played = await on([mail(1)], [person()], {}, [], { practice: true }); await run(Date.now() + 5 * MIN, 15_000)
    expect([rowsOf(played).length, db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, other.id)).all().length]).toEqual([1, 0])
  })
  it('adds people to a list from another automation, also while that one is off', async () => {
    box('a', { gapMin: 1 })
    const list = flow([mail(1), pause(1), mail(2)]), feeder = publish(createWorkflow({ name: 'Feeder', settings: ANY_HOUR, graph: { triggers: [], steps: [s('add_to_workflow_1', { workflowId: list.id }), s('add_note_1', { body: 'x' })] } }).id), [early, late, buyer] = [person(), person(), person({ type: 'customer' })]
    for (const c of [early, buyer]) enrollAs(feeder, { contactId: c.id }, { type: 'manual' }); await settled()
    expect(leadOf(list.id, early.id)).toMatchObject({ status: 'waiting', runId: null, source: '"Feeder"' })
    expect(lines(feeder, buyer)[0]).toBe(`Skipped: not added to "${list.name}". Already a customer`)
    publish(list.id); await run(at(2027, 6, 7, 10), MIN); enrollAs(feeder, { contactId: late.id }, { type: 'manual' }); await settled()
    expect(world.sent.map(x => x.contactId)).toEqual([early.id])
    expect(leadOf(list.id, late.id).status).toBe('waiting')
    await run(at(2027, 6, 7, 11), MIN); expect(rowsOf(list).map(x => x.paced)).toEqual([true, true])
  })
})

// ---- Trying it out ----

describe('practice', () => {
  it('takes a made-up address for good', async () => {
    const c = person(); world.noMail.add(c.email!.split('@')[1]); const w = await on([mail(1)], [c], {}, [], { practice: true }); await run(Date.now() + 2 * MIN, 15_000)
    expect(listMessages({ contactId: c.id })).toHaveLength(1); expect(status(w, c)[0]).toBe('done')
  })
  it('plays emails, texts and waits, and only says what everything else would do', async () => {
    box('a', { gapMin: 1 }); saveAiSettings({ mode: 'signin' }); useFakeModel(async () => ({ text: 'from AI' }))
    const c = reachable(), tag = resolveTag('played'), v = listTags().length, steps = [s('ai_write_1', { prompt: 'x' }), mail(1, { html: '<p>Hi {{steps.ai_write_1.text}}</p>', approve: true }), pause(3), s('add_tag_1', { tagIds: [tag.id] }), s('if_else_1', {}, [b('tagged', [text('Tagged')], [{ field: 'contact.tag_ids', op: 'includes_any', value: [tag.id] }]), b('none')]), s('create_task_1', { title: 'Call', type: 'call' }), mail(2, { thread: 'reply' })]
    const w = await on(steps, [c], {}, [{ id: 't', type: 'contact_created', config: {} }], { practice: true })
    // A real new contact does not start something that is only being tried out.
    const real = person(); await run(at(2027, 6, 7, 8, 6), 15_000)
    expect([world.sent.length, personsOf(real.id).length]).toEqual([0, 0])
    expect(listMessages({ contactId: c.id }).map(m => [m.channel, m.subject, m.body, m.simulated])).toEqual([['email', 'Subject 1', 'Hi from AI', true], ['sms', null, 'Tagged', true], ['email', 'Re: Subject 1', `Email 2 for ${c.firstName}`, true]])
    expect([getContact(c.id).tags.length, listTasks({ contactId: c.id }).length, listTags().length]).toEqual([0, 0, v])
    expect(lines(w, c)).toEqual(expect.arrayContaining(['Would add "played"', 'Took "tagged"', expect.stringMatching(/^Would add the task "Call"/)]))
    await practiceReply({ contactId: c.id, channel: 'email', body: 'stop' }); await settled()
    expect([status(w, c)[0], getContact(c.id).dnd.email, db.select().from(blocklist).all().length]).toEqual(['unsubscribed', true, 1])
    // For real everybody starts over, and nobody pays for what was only played.
    const now = publish(w.id, { practice: false })
    expect([now.practice, db.select().from(workflowRuns).all().length, leadOf(w.id, c.id).status, getContact(c.id).dnd.email ?? false, db.select().from(blocklist).all().length]).toEqual([false, 0, 'waiting', false, 0])
    const empty = await on([mail(1)], [], {}, []); expect(() => publish(empty.id, { practice: true })).not.toThrow()
    await run(at(2027, 6, 7, 10), MIN); expect(world.sent).toHaveLength(0) // it asks before the first email now
    expect(() => publish(w.id, { practice: true })).toThrow('already went through it for real')
  })
})

it('waits for your answer to a question, and not to someone who asked to be left alone', async () => {
  box('a', { gapMin: 1 }); box('b', { gapMin: 1 })
  const asks = person(), stops = person(), w = await on([mail(1)], [asks, stops]); await run(NINE + 10 * MIN)
  for (const [c, body] of [[asks, 'What does it cost?'], [stops, 'stop']] as const) await reply(world.sent.find(x => x.contactId === c.id)!, body)
  await settled()
  const waits = () => listConversations({ view: 'needs_reply' }).map(c => c.contactId)
  expect([status(w, stops)[0], waits(), countConversations().needs_reply]).toEqual(['unsubscribed', [asks.id], 1])
  vi.setSystemTime(Date.now() + HOUR)
  await reply(world.sent.find(x => x.contactId === stops.id)!, 'Sorry, one more thing. Can you call me?')
  expect(waits().sort()).toEqual([asks.id, stops.id].sort())
})

// ---- Trouble ----

describe('when the CRM closes', () => {
  it('sends every email once, wherever it was', async () => {
    for (const where of ['in line', 'called up', 'before Gmail', 'after Gmail', 'before the next step'] as const) {
      clean(); vi.setSystemTime(START); box('a', { gapMin: 1 })
      const c = person(), w = await on([mail(1), pause(1), mail(2, { thread: 'reply' })], [c]); await goTo(NINE)
      const id = leadOf(w.id, c.id).runId!, set = (patch: Partial<typeof workflowRuns.$inferInsert>) => db.update(workflowRuns).set(patch).where(eq(workflowRuns.id, id)).run()
      if (where === 'called up') set({ status: 'active', turnAt: null })
      if (where === 'before Gmail' || where === 'after Gmail') { vi.setSystemTime(NINE + 2 * MIN); world.crash = where === 'before Gmail' ? 'before' : 'after'; void tick(); await new Promise(r => setTimeout(r, 60)); expect(getRun(id)!.status).toBe('active'); world.crash = null }
      if (where === 'before the next step') { await goTo(NINE + 2 * MIN); expect(world.sent).toHaveLength(1); set({ status: 'active', stepId: 'send_email_1', resumeAt: null, vars: { started: { stepId: 'send_email_1', at: Date.now(), id: world.sent[0].id, again: true } } }) }
      recoverStuck(); restart()
      await run(at(2027, 6, 7, 12), MIN); await runDays(2, 10 * MIN)
      expect([where, said(c.id)]).toEqual([where, ['Email 1', 'Email 2']])
      expect([rowsOf(w).filter(x => x.sentAt).length, status(w, c)[0]]).toEqual([2, 'done'])
    }
  })
  /** Starts for whoever gets this tag, without a list and without turns. */
  const onTag = (steps: WorkflowStep[]) => { const tag = resolveTag('cut off'), w = createWorkflow({ name: 'Tagged', graph: { triggers: [{ id: 't1', type: 'tag_added', config: { tagIds: [tag.id] } }], steps }, settings: { window: null } }); publish(w.id); return { w, join: (c: { id: string }) => addTag(c.id, tag.id) } }
  const closes = async (where: 'before' | 'after', begin: () => unknown) => {
    world.crash = where; begin(); await vi.waitFor(() => expect(db.select().from(messages).where(eq(messages.status, 'sending')).all()).toHaveLength(1)); await new Promise(r => setTimeout(r, 30)); world.crash = null
  }
  const opens = () => { recoverStuck(); restart() }
  it('tries an email that a trigger started again, and it goes out once', async () => {
    // One step from before there was a choice of thread, which goes another way.
    for (const config of [{}, { thread: undefined }]) for (const where of ['before', 'after'] as const) {
      clean(); vi.setSystemTime(START); box('a', { gapMin: 1 })
      const { w, join } = onTag([mail(1, config), text('Then')]), c = reachable()
      await closes(where, () => join(c)); opens()
      // Google gets a moment to file it.
      expect([getRun(leadOf(w.id, c.id).runId!)!.status, textsTo(c)]).toEqual(['waiting', []])
      await run(START + 5 * MIN, MIN)
      expect([config, where, said(c.id), textsTo(c), status(w, c)[0]]).toEqual([config, where, ['Email 1'], ['Then'], 'done'])
      expect(rowsOf(w).filter(x => x.sentAt)).toHaveLength(1)
      expect(db.select().from(notifications).all().filter(x => /stopped for/.test(x.title))).toEqual([])
    }
  })
  it('sends no reminder a second time to somebody whose appointment began while it was closed', async () => {
    box('a', { gapMin: 1 }); const c = person(), a = bookAppointment({ calendarId, contactId: c.id, startAt: START + 2 * HOUR }), { w } = onTag([mail(1, { html: '<p>Email 1 at {{appointment.guest_time}}</p>' }), mail(2)])
    await closes('before', () => enrollAs(getWorkflow(w.id), { contactId: c.id, appointmentId: a.id }, { type: 'appointment_booked' }))
    vi.setSystemTime(START + 3 * HOUR); opens(); await run(START + 3 * HOUR + 5 * MIN, MIN)
    // What says nothing about it still goes out.
    expect([said(c.id), lines(w, c)[0]]).toEqual([['Email 2'], 'Skipped: the appointment began before it could go out'])
  })
  it('lets an email that is on its way finish when a goal is reached meanwhile, and goes on from the goal', async () => {
    box('a', { gapMin: 1 })
    const c = reachable(), w = await on([mail(1), pause(1), text('Never'), s('goal_1', { event: 'replied', otherwise: 'wait' }), mail(2, { thread: 'reply' })], [c]); await goTo(NINE)
    world.fail = () => { runAs({ actor: 'sync', depth: 0 }, () => texted(c, 'Hello?')); return null }
    await goTo(NINE + 2 * MIN); world.fail = () => null
    expect(world.sent).toHaveLength(1)
    expect(leadOf(w.id, c.id).stepId).toBe('send_email_2')
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'Hi' }); await run(NINE + 3 * HOUR, 2 * MIN)
    expect(world.sent.map(x => x.subject)).toEqual(['Subject 1', 'Re: Subject 1'])
    expect(textsTo(c)).toEqual(['Hi'])
  })
  it('shows it all in the list', async () => {
    box('a', { gapMin: 1 }); const w = await on([mail(1), pause(1), mail(2)], [person(), person(), person()], { email: { trackOpens: true, textOnly: 'off' } }); await run(at(2027, 6, 7, 10), MIN)
    noteEvent(world.sent[0].id, { type: 'open' }); await reply(world.sent[1], 'Yes'); await settled()
    expect(listSummaries().find(x => x.id === w.id)).toMatchObject({ campaign: true, people: { total: 3, waiting: 0, going: 2, over: 1 }, answered: 1 / 3, nextSendAt: at(2027, 6, 8, 9), holdUp: null, hasUnpublishedChanges: false })
    expect(db.select().from(tasks).all()).toEqual([])
  })
})
