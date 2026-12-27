import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SENDING, POSITIVE, type EmailStats, type Interest } from '../shared/campaigns.ts'
import type { WorkflowGraph, WorkflowStep } from '../shared/types.ts'
import { appointments, calls, contacts, db, emailEvents, emailSends, mailboxes, messages, opportunities, tasks, workflowPeople, workflowRuns, workflows } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { getAccount, setAccount, setSetting } from '../server/lib/settings.ts'
import { logCall, updateCall } from '../server/providers/twilio-calls.ts'
import { automationStats } from '../server/services/automation-stats.ts'
import { bookAppointment, listCalendars, updateAppointment } from '../server/services/calendars.ts'
import { mergeContacts } from '../server/services/contacts.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { NO_STATS, reportAll } from '../server/services/email-report.ts'
import { practiceReply, receiveMessage } from '../server/services/messages.ts'
import { runQuery } from '../server/services/metrics.ts'
import { createOpportunity, listPipelines, updateOpportunity } from '../server/services/opportunities.ts'
import { updateTask } from '../server/services/tasks.ts'
import { labelPeople, onAnswer } from '../server/workflows/answers.ts'
import { enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople, listPeople, personsOf, removePeople, updatePeople } from '../server/workflows/people.ts'
import { getWorkflow } from '../server/workflows/runs.ts'
import { counts, createWorkflow, listSummaries, publish, saveWorkflow } from '../server/workflows/store.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { at, box, clean, DAY, dice, fakeProvider, goTo, HOUR, MIN, person, world, ZONE } from './campaign-world.ts'

/** Weeks of everything at once, through the services that really write it down. Then every screen has to say the same, and the same as a count that was kept on the side. */
vi.mock('../server/providers/google-sync.ts', async original => ({ ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id), accountHealth: () => ({ connected: true, lastSyncAt: null, problem: null }) }))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>(), phone = { name: 'twilio', connected: () => true, from: () => '+14155550100', send: async () => ({ providerId: crypto.randomUUID() }) }
  return { ...real, myNumbers: () => [{ number: '+14155550100', label: null, sms: true, voice: true, memberId: null }], smsProvider: (c: { sample: boolean }) => (c.sample ? real.smsProvider(c) : phone), emailProvider: (c: { sample: boolean }, id?: string | null) => (c.sample ? real.emailProvider(c) : fakeProvider(id ?? 'a')), providerFor: (m: { channel: string; mailboxId: string | null; provider: string }, c: never) => (m.provider === 'practice' ? real.providerFor(m as never, c) : m.channel === 'sms' ? phone : fakeProvider(m.mailboxId ?? 'a')) }
})
vi.mock('../server/services/phone-numbers.ts', async original => ({ ...await original<object>(), numberFor: () => '+14155550100', usualNumber: () => ({ number: '+14155550100', problem: null }) }))
vi.mock('../server/providers/cloud.ts', async original => ({ ...await original<object>(), cloudReady: () => true, cloudUrl: () => 'https://page.example.com', signKey: () => Buffer.alloc(32) }))
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))
vi.setConfig({ testTimeout: 280_000, hookTimeout: 60_000 })

beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2027, 3, 8)); setAccount({ timezone: ZONE, ownerName: 'Sam Reed' }); setSetting('practice_mode', true); clean(); for (const t of [appointments, tasks]) db.delete(t).run() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }
afterEach(async () => { await settled(); vi.useRealTimers() })

const s = (id: string, type: string, config: Record<string, unknown> = {}, more: Partial<WorkflowStep> = {}): WorkflowStep => ({ id, type, config, ...more })
const wait = (id: string, amount: number, unit = 'days') => s(id, 'wait', { mode: 'duration', duration: { amount, unit } })
const graph = (first: WorkflowStep[] = []): WorkflowGraph => ({ triggers: [], steps: [
  ...first, s('mail_1', 'send_email', { subject: 'One', html: '<p>A</p>', wordingId: 'a', others: [{ id: 'b', subject: 'Two', html: '<p>B</p>' }], thread: 'new' }), wait('wait_1', 1),
  s('ask', 'if_else', {}, { branches: [{ id: 'yes', name: 'Yes', filters: { match: 'all', conditions: [{ field: 'emails.mail_1.opened', op: 'is_true' }] }, steps: [s('call', 'create_task', { title: 'Call them', type: 'call' })] }, { id: 'none', name: 'No', steps: [s('text', 'send_sms', { body: 'Hello' })] }] }),
  wait('wait_2', 2), s('mail_2', 'send_email', { html: '<p>C</p>', thread: 'reply' }), wait('wait_3', 2), s('todo', 'create_task', { title: 'Look them up', type: 'todo' }),
] })
const EMAIL = { trackOpens: true, trackClicks: true, textOnly: 'off' as const, mailboxes: ['a', 'b'] }
const sending = (more = {}) => ({ ...DEFAULT_SENDING, timezone: getAccount().timezone, windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as never[], start: '00:00', end: '23:59' }], dailyLimit: 500, includeBusy: true, stopForCompany: false, pauseOnBounces: false, ...more })
const real = (played: boolean) => (m: { simulated: boolean }) => m.simulated === played

/** In New York the clocks go forward in the middle of it. In Havana they go back at midnight, so one night has it twice. */
const PLACES = [[ZONE, at(2027, 3, 8, 8), '2027-03-10', '2027-03-14', '2027-03-17'], ['America/Havana', at(2027, 11, 1, 8), '2027-11-03', '2027-11-07', '2027-11-10'], ['Asia/Kolkata', at(2027, 6, 7, 8), '2027-06-09', '2027-06-10', '2027-06-16']] as const
it.each([1, 2, 3])('says the same everywhere, whatever happened (%i)', async seedNr => {
  const [zone, START, first, night, last] = PLACES[seedNr % 3]
  setAccount({ timezone: zone }); vi.setSystemTime(START)
  const roll = dice(seedNr * 7919), pick = <T>(list: T[]) => list[Math.floor(roll() * list.length)]
  for (const id of ['a', 'b']) box(id, { dailyLimit: 500, gapMin: 0, gapExtra: 0 })
  const make = (name: string, list: boolean, more = {}, first: WorkflowStep[] = []) => createWorkflow({ name, graph: graph(first), settings: { allowReentry: true, email: EMAIL, sending: list ? sending(more) : null, stopOnResponse: roll() < 0.5 } })
  const flows = [make('Campaign', true), make('Text first', true, {}, [s('hello', 'send_sms', { body: 'Hi' })]), make('Welcome', false), make('Played', true)], played = flows[3].id
  // Every appointment starts it once more, so someone can be in it twice at a time.
  const visits = createWorkflow({ name: 'Visits', graph: { triggers: [{ id: 't', type: 'appointment_booked', config: {} }], steps: [s('text', 'send_sms', { body: 'See you' }), wait('wait_1', 3), s('text_2', 'send_sms', { body: 'Soon' })] }, settings: { stopOnResponse: false } })
  flows.push(visits)
  const people = Array.from({ length: 50 }, (_, i) => person({ phone: `+1415555${String(1000 + i)}` }).id), here = () => db.select({ id: contacts.id }).from(contacts).all().map(c => c.id).filter(id => people.includes(id))
  const gone = new Set<string>()
  for (const w of flows) await addPeople(w.id, { contactIds: people.filter(() => roll() < 0.6) })
  for (const w of flows) publish(w.id, { practice: w.id === played })

  // ---- Kept on the side: who answered which automation, worked out from the definitions at the moment it happens ----
  let answers: { w: string; who: string; at: number; call?: string }[] = []
  const answered = (w: string | null | undefined, who: string, call?: string) => { if (w && db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, w), eq(workflowPeople.contactId, who))).get()) answers.push({ w, who, at: Date.now(), call }) }
  /** By text or phone: whoever texted them last in 30 days, or else emailed them last. */
  const lastTo = (who: string, sim = false) => {
    const texts = db.select().from(messages).where(eq(messages.contactId, who)).all().filter(m => m.channel === 'sms' && m.direction === 'out' && ['sent', 'delivered'].includes(m.status) && real(sim)(m) && m.createdAt <= Date.now()).sort((a, b) => a.createdAt - b.createdAt)
    if (texts.length) return texts.at(-1)!.workflowId
    return db.select().from(emailSends).where(eq(emailSends.contactId, who)).all().filter(e => e.sentAt > 0 && e.practice === sim && e.sentAt <= Date.now()).sort((a, b) => a.sentAt - b.sentAt).at(-1)?.workflowId
  }
  const openCall = (who: string) => db.select().from(tasks).where(eq(tasks.contactId, who)).all().filter(t => t.type === 'call' && t.workflowId && t.createdAt <= Date.now() && (!t.completedAt || t.completedAt >= Date.now() - HOUR)).sort((a, b) => a.createdAt - b.createdAt).at(-1)?.workflowId

  const doing: Record<string, (who: string) => unknown> = {
    writes: async who => {
      const got = db.select().from(emailSends).where(and(eq(emailSends.contactId, who), sql`sent_at > 0 and not practice`)).all()
      if (!got.length) return
      const e = pick(got), colleague = roll() < 0.2 ? pick(here()) : who, auto = roll() < 0.15
      if (!auto) answered(e.workflowId, who)
      receiveMessage({ channel: 'email', from: 'x@example.com', contactId: colleague, body: pick(['Tell me more', 'Not interested', 'Who are you?', 'ok', 'Please unsubscribe me']), provider: 'gmail', providerId: crypto.randomUUID(), answers: [`<${e.messageId}@example.com>`], automatic: auto, createdAt: Date.now() })
    },
    texts: who => { const stop = roll() < 0.1; if (!stop) answered(lastTo(who), who); receiveMessage({ channel: 'sms', from: '+14155550000', contactId: who, body: stop ? 'STOP' : 'Sure', provider: 'twilio', providerId: crypto.randomUUID(), createdAt: Date.now() }) },
    plays: async who => { const last = db.select().from(messages).where(eq(messages.contactId, who)).all().filter(m => m.channel === 'sms' && m.direction === 'out').sort((a, b) => a.createdAt - b.createdAt).at(-1); if (!last?.simulated || db.select().from(messages).where(and(eq(messages.contactId, who), eq(messages.createdAt, last.createdAt))).all().some(m => !m.simulated)) return; const w = lastTo(who, true); if (w === played) answered(w, who); await practiceReply({ contactId: who, channel: 'sms', body: 'Yes' }) },
    calls: who => { const outcome = pick(['Talked', 'No answer']), w = openCall(who), k = logCall({ phone: '+14155550001', contactId: who, direction: 'out', outcome }); if (outcome === 'Talked') answered(w, who, k.id); known.push({ id: k.id, who, w, at: Date.now() }) },
    corrects: () => {
      const k = known.length ? pick(known) : null, row = k && db.select().from(calls).where(eq(calls.id, k.id)).get()
      if (!row || row.startedAt !== k.at) return
      const talked = row.status !== 'completed'
      if (!talked) answers = answers.filter(a => a.call !== row.id)
      else if (k.w && db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, k.w), eq(workflowPeople.contactId, row.contactId))).get()) answers.push({ w: k.w, who: row.contactId, at: row.startedAt, call: row.id })
      updateCall(row.id, { outcome: talked ? 'Talked' : 'No answer' })
    },
    rings: who => { answered(lastTo(who), who); logCall({ phone: '+14155550001', contactId: who, direction: 'in', outcome: 'Talked' }) },
    opens: who => { const got = db.select().from(emailSends).where(and(eq(emailSends.contactId, who), sql`sent_at > 0`)).all(); if (got.length) noteEvent(pick(got).messageId, { type: pick(['open', 'open', 'click', 'bounce'] as const), at: Date.now(), machine: roll() < 0.2, hard: false }) },
    ticks: () => { const open = db.select().from(tasks).all().filter(t => !t.completedAt); if (open.length) updateTask(pick(open).id, { completedAt: Date.now() }) },
    labels: who => { const p = db.select().from(workflowPeople).where(eq(workflowPeople.contactId, who)).all(); if (p.length) { const one = pick(p); labelPeople(one.workflowId, [one.id], pick(['interested', 'later', 'meeting', null] as (Interest | null)[])) } },
    sells: who => { const p = listPipelines()[0], o = createOpportunity({ name: 'Deal', contactId: who, pipelineId: p.id, stageId: p.stages[0].id, valueCents: Math.ceil(roll() * 90) * 100 }); if (roll() < 0.5) updateOpportunity(o.id, { status: 'won' }) },
    books: who => { const v = bookAppointment({ calendarId: listCalendars()[0].id, contactId: who, startAt: Date.now() + Math.ceil(roll() * 400) * HOUR, force: true } as never); if (roll() < 0.3) updateAppointment(v.id, { status: 'cancelled' }) },
    merges: who => { const other = pick(here()); if (other === who || roll() < 0.8) return; mergeContacts(who, other); for (const a of answers) if (a.who === other) a.who = who; for (const k of known) if (k.who === other) k.who = who; for (const w of flows) if (gone.has(`${w.id}/${other}`)) gone.add(`${w.id}/${who}`) },
    deletes: who => { if (roll() < 0.93) return; deleteContacts([who]); answers = answers.filter(a => a.who !== who) },
    leaves: who => { if (roll() < 0.8) return; const w = pick(flows), p = db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, w.id), eq(workflowPeople.contactId, who))).get(); if (p) { removePeople(w.id, [p.id]); gone.add(`${w.id}/${who}`); answers = answers.filter(a => a.w !== w.id || a.who !== who) } },
    changes: who => { const w = pick(flows), p = db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, w.id), eq(workflowPeople.contactId, who))).get(); if (p) updatePeople(w.id, { ids: [p.id], action: pick(['pause', 'resume', 'resume', 'stop'] as const) }) },
    enters: async who => { const w = pick(flows); if (gone.has(`${w.id}/${who}`)) return; if (roll() < 0.5) await addPeople(w.id, { contactIds: [who] }); else enrollAs(getWorkflow(w.id), { contactId: who }, { type: 'manual' }) },
  }
  const known: { id: string; who: string; w: string | null | undefined; at: number }[] = [], did = new Map<string, number>()
  for (let i = 0; i < 130; i++) {
    await goTo(START + i * 2.5 * HOUR)
    for (let k = 0; k < 3; k++) {
      const [name, act] = pick(Object.entries(doing)), all = here()
      if (!all.length) break
      vi.setSystemTime(Date.now() + MIN)
      did.set(name, (did.get(name) ?? 0) + 1)
      await act(pick(all)); await settled()
    }
    // A wording is switched off, and later a step and a wording are deleted while people stand there.
    if (i === 50) saveWorkflow(flows[0].id, { wordingsOff: ['mail_1/a'] })
    if (i === 80) for (const w of [flows[0], flows[2]]) {
      const now = getWorkflow(w.id).draft, steps = now.steps.filter(x => x.id !== 'mail_2').map(x => (x.id === 'mail_1' ? { ...x, config: { ...x.config, subject: 'Two', html: '<p>B</p>', wordingId: 'b', others: [] } } : x))
      saveWorkflow(w.id, { graph: { ...now, steps }, ...(w === flows[0] && { wordingsOff: [] }) }); publish(w.id, { people: 'move' }); await settled()
    }
  }
  vi.setSystemTime(Date.now() + DAY)

  // ---- Every screen, against each other and against the side ----
  const dateIn = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
  /** Looked for, a quarter of an hour at a time: the first moment that the calendar on the wall says so. */
  const day = (d: string, plus = 0) => { const wanted = new Date(Date.parse(d) + plus * DAY).toISOString().slice(0, 10); let t = Date.parse(wanted) - DAY; while (dateIn.format(t) !== wanted) t += 15 * MIN; return t }, sends = db.select().from(emailSends).all().filter(e => e.sentAt > 0), happened = db.select().from(emailEvents).all().filter(e => !e.machine)
  const mail = (which: string[], from = -Infinity, to = Infinity) => {
    const mine = sends.filter(e => which.includes(e.workflowId!) && e.practice === (which[0] === played)), inside = (t: number) => t >= from && t < to, who = (list: typeof mine) => new Set(list.map(e => e.contactId)).size
    const had = (type: string) => mine.filter(e => happened.some(h => h.messageId === e.messageId && h.type === type && inside(h.at))), out = mine.filter(e => inside(e.sentAt))
    return { contacted: who(out), sent: out.length, openable: who(out.filter(e => e.tracksOpens)), opened: who(had('open')), clicked: who(had('click')), replied: who(had('reply')), autoReplied: who(had('auto_reply')), bounced: had('bounce').length, unsubscribed: who(had('unsubscribe')) }
  }
  for (const range of [undefined, { from: night, to: night }, { from: first, to: last }]) for (const w of flows) {
    const [from, to] = range ? [day(range.from), day(range.to, 1)] : [-Infinity, Infinity], st = automationStats(w.id, range), email = st.email ?? { ...reportAll({}, 'all'), totals: NO_STATS, steps: [], mailboxes: [], byDay: [], interests: [] }, name = w.name, isPlayed = w.id === played
    expect(email.totals, name).toMatchObject(mail([w.id], from, to))
    const firsts = new Map<string, number>()
    for (const a of answers) if (a.w === w.id) firsts.set(a.who, Math.min(firsts.get(a.who) ?? Infinity, a.at))
    expect([name, st.people.answered]).toEqual([name, [...firsts.values()].filter(t => t >= from && t < to).length])
    // The parts add up to the whole.
    const add = (list: EmailStats[], key: keyof EmailStats) => list.reduce((n, x) => n + x[key], 0)
    for (const parts of [email.steps, email.mailboxes, email.steps.flatMap(x => x.variants as EmailStats[])]) for (const key of ['sent', 'bounced', 'wonCents', 'opportunityCents'] as const) expect(add(parts, key), `${name} ${key}`).toBe(email.totals[key])
    if (range) for (const key of ['sent', 'contacted', 'opened', 'clicked', 'replied', 'positive', 'bounced', 'unsubscribed'] as const) expect(email.byDay.reduce((n, d) => n + d[key], 0), `${name} ${key}`).toBe(email.totals[key])
    expect([...email.steps, ...st.texts, ...st.calls].reduce((n, x) => n + x.wonCents, 0)).toBe(st.people.wonCents)
    // The same label on the person and on the emails they answered.
    expect(email.interests.filter(x => x.interest && POSITIVE.includes(x.interest)).reduce((n, x) => n + x.count, 0), `${name} interested`).toBe(new Set(sends.filter(e => e.workflowId === w.id && e.practice === isPlayed && e.positive && db.select().from(workflowPeople).where(and(eq(workflowPeople.workflowId, w.id), eq(workflowPeople.contactId, e.contactId!))).get() && happened.some(h => h.messageId === e.messageId && h.type === 'reply' && h.at >= from && h.at < to)).map(e => e.contactId)).size)
    if (!isPlayed) {
      const ask = (source: string, field: string, metrics: string[]) => runQuery({ source, measures: metrics.map(metric => ({ metric })), filters: { match: 'all', conditions: [{ field, op: 'is', value: name }] } }, { range: range ? `${range.from}..${range.to}` : 'all', type: 'table' }).columns.map(c => c.total), t = email.totals
      expect(ask('emails', 'email.workflow_id', ['contacted', 'sent', 'opened', 'clicked', 'replied', 'positive', 'bounced', 'unsubscribed'])).toEqual([t.contacted, t.sent, t.opened, t.clicked, t.replied, t.positive, t.bounced, t.unsubscribed])
      expect(ask('automation_people', 'person.workflow_id', ['started', 'answered', 'interested'])).toEqual([st.people.people, st.people.answered, st.people.interested])
      expect(ask('automation_results', 'result.workflow_id', ['opportunities', 'opportunity_value', 'meetings', 'won', 'won_value'])).toEqual([st.people.opportunities, st.people.opportunityCents, st.people.meetings, st.people.won, st.people.wonCents])
    }
    if (range) continue
    const one = listSummaries().find(x => x.id === w.id)!, list = listPeople(w.id, { limit: 500 }), n = (key: string) => list.counts[key] ?? 0, cards = counts(w.id)
    expect({ total: one.people.total, waiting: one.people.waiting, going: one.people.going, over: one.people.over, failed: one.failedRuns, leftOut: st.now.leftOut }).toEqual({ total: list.total, ...st.now })
    expect([one.answered, one.opened]).toEqual([st.people.reached ? st.people.answered / st.people.reached : null, email.totals.openable ? email.totals.opened / email.totals.openable : null])
    expect(st.people.answered).toBeLessThanOrEqual(st.people.reached)
    expect([n('all'), n('answered'), n('interested'), n('failed'), n('waiting')]).toEqual([list.total, st.people.answered, st.people.interested, st.now.failed, st.now.waiting])
    for (const show of ['answered', 'interested', 'waiting', 'active', 'paused', 'done', 'replied', 'stopped', 'bounced', 'unsubscribed', 'failed', 'later', 'only_interested']) expect([show, listPeople(w.id, { show }).total]).toEqual([show, n(show)])
    if (w !== visits) expect(Object.values(cards).reduce((sum, x) => sum + x.waiting, 0)).toBe(one.activeRuns)
    for (const [stepId, card] of Object.entries(cards)) expect([stepId, listPeople(w.id, { at: stepId }).total]).toEqual([stepId, card.waiting + card.failed])
    for (const o of st.other) { expect([o.stepId, cards[o.stepId]?.done ?? 0, cards[o.stepId]?.waiting ?? 0]).toEqual([o.stepId, o.done, o.here]); for (const p of o.paths) expect(cards[o.stepId]?.paths?.[p.id] ?? 0).toBe(p.runs) }
    for (const row of list.rows) {
      expect([row.status, ['active', 'waiting', 'paused'].includes(row.status)]).toEqual([row.status, !row.runId ? !row.leftOut : db.select().from(workflowRuns).where(and(eq(workflowRuns.workflowId, w.id), eq(workflowRuns.contactId, row.contactId))).all().some(r => r.status === 'waiting')])
      const mine = sends.filter(e => e.workflowId === w.id && e.contactId === row.contactId && e.practice === isPlayed), of = (type: string) => happened.filter(h => h.type === type && mine.some(e => e.messageId === h.messageId)).length; expect([row.emails, row.opens, row.clicks]).toEqual([mine.length, of('open'), of('click')]) }
  }
  // All of them together: everyone once, and nothing that was only played.
  for (const range of [undefined, { from: first, to: last }]) for (const [kind, which] of [['campaigns', flows.slice(0, 2)], ['all', flows.filter(w => w.id !== played)]] as const) {
    const [from, to] = range ? [day(range.from), day(range.to, 1)] : [-Infinity, Infinity]
    expect(reportAll(range, kind).totals, kind).toMatchObject(mail(which.map(w => w.id), from, to))
  }
  // On the contact it reads as in the automation.
  for (const id of here()) for (const p of personsOf(id)) expect(p).toEqual(listPeople(p.workflowId, { ids: [p.id] }).rows[0])
  expect(db.select().from(workflowRuns).all().filter(r => r.status === 'active')).toEqual([])
  expect([answers.length > 15, sends.length > 30, did.size]).toEqual([true, true, Object.keys(doing).length])
})
