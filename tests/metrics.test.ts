import { eq } from 'drizzle-orm'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { OPERATORS, contactFields, opportunityFields } from '../shared/fields.ts'
import { change, formatValue, resolveRange, type Query, type WidgetData } from '../shared/metrics.ts'
import type { Condition } from '../shared/types.ts'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import { fromEmails } from '../shared/workflows.ts'
import { activities, agents, aiRuns, appointments, approvals, calls, companies, contacts, contactTags, conversations, customFields, db, emailEvents, emailSends, files, messages, notes, opportunities, tags, tasks, workflowLogs, workflowRuns, workflows, workflowVersions } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { setAccount } from '../server/lib/settings.ts'
import { reportAll, reportOne } from '../server/services/email-report.ts'
import { listCalendars } from '../server/services/calendars.ts'
import { listContacts } from '../server/services/contacts.ts'
import { countConversations } from '../server/services/conversations.ts'
import { createField } from '../server/services/fields.ts'
import { catalogInfo, checkQuery, runQuery, todayIn } from '../server/services/metrics.ts'
import { createPipeline, listOpportunities, listPipelines } from '../server/services/opportunities.ts'
import { overview } from '../server/services/reports.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR, LA = 'America/Los_Angeles', here = Intl.DateTimeFormat().resolvedOptions().timeZone
/** The same "random" numbers every time. */
let state = 7
const rnd = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 }
const pick = <T,>(from: readonly T[]) => from[Math.floor(rnd() * from.length)]
const la = (text: string) => new Date(`${text}${text >= '2026-03-08T02' && text < '2026-11-01T02' ? '-07:00' : '-08:00'}`).getTime()
let n = 0
const id = () => `id${++n}`
const ask = (q: Partial<Query> & { source: string }, range = '2026-04-01..2026-04-30', type: 'table' | 'number' | 'bar' | 'pie' = 'table') => runQuery({ measures: [{ op: 'count' }], ...q }, { range, type })
const table = (d: WidgetData) => Object.fromEntries(d.rows.map(r => [r.label, r.values.length > 1 ? r.values : r.values[0]]))
const person = (v: Partial<typeof contacts.$inferInsert> = {}) => db.insert(contacts).values({ id: id(), firstName: 'P', lastName: String(n), createdAt: la('2026-04-10T12:00'), ...v }).returning().get()
const deal = (v: Partial<typeof opportunities.$inferInsert> = {}) => { const p = listPipelines()[0]; return db.insert(opportunities).values({ id: id(), name: `Deal ${n}`, pipelineId: p.id, stageId: p.stages[0].id, createdAt: la('2026-04-10T12:00'), stageChangedAt: la('2026-04-10T12:00'), ...v }).returning().get() }
const flow = (name: string, steps: any[] = []) => { const w = db.insert(workflows).values({ id: id(), name, draft: { triggers: [], steps }, settings: { allowReentry: true, stopOnResponse: false } }).returning().get(), v = db.insert(workflowVersions).values({ id: id(), workflowId: w.id, version: 1, graph: w.draft, settings: w.settings }).returning().get(); return { ...w, v: v.id } }
const EVERYTHING = [activities, approvals, aiRuns, agents, appointments, calls, emailEvents, emailSends, files, messages, conversations, notes, opportunities, tasks, workflowLogs, workflowRuns, workflows, contactTags, contacts, companies, customFields]

beforeAll(() => { seed(); setAccount({ timezone: LA }); createPipeline({ name: 'Other' }) })
beforeEach(() => { for (const t of EVERYTHING) db.delete(t).run() })

describe('dates', () => {
  it('knows the presets and what to hold them against', () => {
    const of = (range: string, today = '2026-12-24') => { const p = resolveRange(range, today)!; return [p.from, p.to, p.before.from, p.before.to] }
    expect(of('7d')).toEqual(['2026-12-18', '2026-12-24', '2026-12-11', '2026-12-17'])
    expect(of('30d')).toEqual(['2026-11-25', '2026-12-24', '2026-10-26', '2026-11-24'])
    expect(of('quarter')).toEqual(['2026-10-01', '2026-12-24', '2026-07-01', '2026-09-24'])
    expect(of('last_quarter')).toEqual(['2026-07-01', '2026-09-30', '2026-04-01', '2026-06-30'])
    expect(of('last_month', '2026-03-31')).toEqual(['2026-02-01', '2026-02-28', '2026-01-01', '2026-01-31'])
    // There is no February 31, so the whole month counts.
    expect(of('month', '2026-03-31')).toEqual(['2026-03-01', '2026-03-31', '2026-02-01', '2026-02-28'])
    expect(of('week')).toEqual(['2026-12-20', '2026-12-24', '2026-12-13', '2026-12-17'])
    expect(of('last_week')).toEqual(['2026-12-13', '2026-12-19', '2026-12-06', '2026-12-12'])
    expect(of('year')).toEqual(['2026-01-01', '2026-12-24', '2025-01-01', '2025-12-24'])
    expect(of('2026-04-11..2026-04-20')).toEqual(['2026-04-11', '2026-04-20', '2026-04-01', '2026-04-10'])
    expect(resolveRange('2026-04-20..2026-04-11', '2026-12-24')).toBeNull()
  })
  it('puts everything on its local day, also when the clocks change', () => {
    // March 8, 2026 has 23 hours in Los Angeles. Midnight is 08:00 UTC before it and 07:00 after.
    for (const at of [Date.UTC(2026, 2, 8, 7, 59), Date.UTC(2026, 2, 8, 8, 0), Date.UTC(2026, 2, 9, 6, 59), Date.UTC(2026, 2, 9, 7, 0), Date.UTC(2026, 2, 10, 7, 0)]) person({ createdAt: at })
    const byDay = ask({ source: 'contacts', groupBy: { field: 'date', by: 'day' } }, '2026-03-06..2026-03-10')
    expect(byDay.rows.map(r => [r.key, r.values[0]])).toEqual([['2026-03-06', 0], ['2026-03-07', 1], ['2026-03-08', 2], ['2026-03-09', 1], ['2026-03-10', 1]])
    expect(byDay.columns[0].total).toBe(5)
    const hours = ask({ source: 'contacts', groupBy: { field: 'date', by: 'hour' } }, '2026-03-06..2026-03-10')
    expect(hours.rows).toHaveLength(24)
    expect(Object.fromEntries(hours.rows.filter(r => r.values[0]).map(r => [r.label, r.values[0]]))).toEqual({ '12 AM': 3, '11 PM': 2 })
    expect(table(ask({ source: 'contacts', groupBy: { field: 'date', by: 'weekday' } }, '2026-03-06..2026-03-10'))).toEqual({ Mon: 1, Tue: 1, Wed: 0, Thu: 0, Fri: 0, Sat: 1, Sun: 2 })
  })
  it('makes weeks, months and quarters', () => {
    for (const day of ['2026-01-31', '2026-02-01', '2026-03-31', '2026-04-01', '2026-06-30', '2026-07-01']) person({ createdAt: la(`${day}T23:30`) })
    const by = (b: 'week' | 'month' | 'quarter', range = '2026-01-15..2026-07-10') => ask({ source: 'contacts', groupBy: { field: 'date', by: b } }, range).rows
    expect(by('month').map(r => r.values[0])).toEqual([1, 1, 1, 1, 0, 1, 1])
    expect(by('quarter').map(r => [r.label, r.values[0]])).toEqual([['Q1 2026', 3], ['Q2', 2], ['Q3', 1]])
    const weeks = by('week', '2026-01-29..2026-02-10')
    expect(weeks.map(r => [r.key, r.title, r.values[0]])).toEqual([['2026-01-25', expect.stringMatching(/^Jan 29.* to Jan 31/), 1], ['2026-02-01', expect.stringMatching(/^Feb 1.* to Feb 7/), 1], ['2026-02-08', expect.stringMatching(/^Feb 8.* to Feb 10/), 0]])
  })
  it('picks a step that fits the range, and finds the ends of all time by itself', () => {
    person({ createdAt: la('2024-02-10T12:00') }); person({ createdAt: la('2026-04-10T12:00') })
    const all = ask({ source: 'contacts', groupBy: { field: 'date' } }, 'all')
    expect([all.rows.length, all.rows[0].key, all.rows.at(-1)!.key, all.columns[0].total]).toEqual([27, '2024-02-01', '2026-04-01', 2])
    expect(ask({ source: 'contacts', groupBy: { field: 'date' } }).group).toBe('Day')
    expect(ask({ source: 'contacts', groupBy: { field: 'date' } }, '2026-01-01..2026-04-30').group).toBe('Week')
    expect(ask({ source: 'contacts', groupBy: { field: 'date', by: 'day' } }, '2024-01-01..2026-04-30').group).toBe('Week')
  })
  it('groups by a date that is only a day, such as a birthday', () => {
    person({ dateOfBirth: '1961-05-02' }); person({ dateOfBirth: '1961-05-30' }); person({ dateOfBirth: '1962-01-01' }); person()
    expect(ask({ source: 'contacts', groupBy: { field: 'contact.date_of_birth', by: 'month' } }).rows.filter(r => r.values[0]).map(r => [r.key, r.values[0]])).toEqual([['1961-05-01', 2], ['1962-01-01', 1]])
  })
})

/** A few hundred records of everything that Reports counts, spread over the spring. */
function world() {
  const all = listPipelines(), start = la('2026-02-20T00:00'), when = () => start + Math.floor(rnd() * 80 * DAY), cal = listCalendars()[0], w = flow('Welcome')
  const who = Array.from({ length: 120 }, () => person({ source: pick(['Website', 'website', ' Referral ', 'Google', null, '']), type: pick(['lead', 'customer', 'cold']), createdAt: when() }))
  for (let i = 0; i < 160; i++) {
    const p = pick(all), status = pick(['open', 'won', 'won', 'lost', 'abandoned'] as const), createdAt = when(), stage = pick(p.stages)
    const o = deal({ pipelineId: p.id, stageId: stage.id, status, createdAt, valueCents: Math.floor(rnd() * 900_000), closedAt: status === 'open' ? null : createdAt + Math.floor(rnd() * 20 * DAY), source: pick(['Google', 'google', null, '  ']), contactId: pick([pick(who).id, null]), lostReason: status === 'lost' ? pick(['Price', null, ' Price', 'Timing']) : null })
    if (rnd() < 0.5) db.insert(activities).values({ type: 'stage_changed', title: 'x', opportunityId: o.id, meta: { from: pick(p.stages).id, to: stage.id }, createdAt: createdAt + HOUR }).run()
  }
  const talks = new Map(who.map(c => [c.id, db.insert(conversations).values({ id: id(), contactId: c.id }).returning().get().id]))
  for (let i = 0; i < 700; i++) {
    const c = pick(who), direction = pick(['in', 'out'] as const), source = direction === 'in' ? 'contact' : pick(['me', 'me', 'workflow', 'agent', 'campaign'] as const), channel = pick(['sms', 'email', 'comment'] as const), at = when()
    const m = db.insert(messages).values({ id: id(), conversationId: talks.get(c.id)!, contactId: c.id, channel, direction, source, status: direction === 'in' ? 'received' : pick(['sent', 'delivered', 'failed', 'scheduled']), createdAt: at }).returning().get()
    if (channel !== 'comment' && (source === 'workflow' || source === 'campaign' || source === 'agent')) db.insert(activities).values({ type: `${channel}_sent`, title: 'x', contactId: c.id, actor: source, meta: { messageId: m.id }, createdAt: at }).run()
  }
  for (let i = 0; i < 120; i++) { const c = pick(who), at = when(), direction = pick(['in', 'out'] as const), m = db.insert(messages).values({ id: id(), conversationId: talks.get(c.id)!, contactId: c.id, channel: 'call', direction, status: 'received', createdAt: at }).returning().get(); db.insert(calls).values({ messageId: m.id, contactId: c.id, direction, status: pick(direction === 'in' ? ['completed', 'missed', 'voicemail', 'ringing'] as const : ['completed', 'no_answer', 'busy', 'in_progress'] as const), startedAt: at, durationSec: Math.floor(rnd() * 900) }).run() }
  for (let i = 0; i < 90; i++) db.insert(appointments).values({ calendarId: cal.id, contactId: pick(who).id, title: 'x', startAt: when(), endAt: 0, status: pick(['confirmed', 'showed', 'no_show', 'cancelled', 'invalid']) }).run()
  for (let i = 0; i < 90; i++) db.insert(tasks).values({ title: 'x', createdAt: when(), dueAt: pick([null, when()]), completedAt: pick([null, when()]) }).run()
  for (let i = 0; i < 90; i++) db.insert(workflowRuns).values({ workflowId: w.id, versionId: w.v, contactId: pick(who).id, status: pick(['completed', 'failed', 'waiting']), test: rnd() < 0.2, createdAt: when() }).run()
  for (let i = 0; i < 90; i++) db.insert(aiRuns).values({ kind: pick(['assistant', 'agent', 'reply']), status: 'done', costUsd: Math.round(rnd() * 100) / 100, createdAt: when() }).run()
  return who
}

describe('says the same as the overview report', { timeout: 30_000 }, () => {
  const range = '2026-04-01..2026-04-20', days = { from: '2026-04-01', to: '2026-04-20' }
  it('for every total, and for the period before', () => {
    world()
    for (const pipelineId of [undefined, listPipelines()[0].id]) {
      const { totals, previous } = overview({ ...days, pipelineId }), filters = pipelineId ? { match: 'all' as const, conditions: [{ field: 'opportunity.pipeline_id', op: 'is' as const, value: pipelineId }] } : undefined
      const number = (source: string, metric: string) => { const c = ask({ source, measures: [{ metric }], ...(source === 'opportunities' ? { filters } : {}) }, range, 'number').columns[0]; return [c.total, c.before] }
      const pairs = { newContacts: ['contacts', 'contacts'], newDeals: ['opportunities', 'new'], wonDeals: ['opportunities', 'won'], lostDeals: ['opportunities', 'lost'], wonValueCents: ['opportunities', 'won_value'], openValueCents: ['opportunities', 'open_value'], winRate: ['opportunities', 'win_rate'] } as const
      for (const [key, [source, metric]] of Object.entries(pairs)) expect([key, ...number(source, metric)]).toEqual([key, totals[key as keyof typeof pairs], previous[key as keyof typeof pairs]])
      expect(totals.wonDeals).toBeGreaterThan(3)
      expect(number('opportunities', 'forecast').map(v => Math.round(v!))).toEqual([totals.forecastCents, previous.forecastCents])
      expect(number('opportunities', 'days_to_win')[0]).toBeCloseTo(totals.avgDaysToWin!, 6)
      expect(number('replies', 'reply_time').map(v => Math.round(v!))).toEqual([totals.replyMinutes, previous.replyMinutes])
    }
  })
  it('for what happens per day', () => {
    world()
    const r = overview(days), daily = (q: Partial<Query> & { source: string }) => ask({ ...q, groupBy: { field: 'date', by: 'day' } }, range).rows
    expect(daily({ source: 'contacts' }).map(x => x.values[0])).toEqual(r.contactsByDay.map(d => d.count))
    expect(daily({ source: 'opportunities', measures: [{ metric: 'won_value' }] }).map(x => x.values[0])).toEqual(r.wonByDay.map(d => d.valueCents))
    const text = (channel: string) => ({ match: 'all' as const, conditions: [{ field: 'message.channel', op: 'is' as const, value: channel }] })
    expect(daily({ source: 'messages', measures: [{ metric: 'received', where: text('sms') }, { metric: 'sent', where: text('sms') }, { metric: 'received', where: text('email') }, { metric: 'sent', where: text('email') }] }).map(x => x.values)).toEqual(r.messagesByDay.map(d => [d.smsIn, d.smsOut, d.emailIn, d.emailOut]))
    expect(daily({ source: 'calls', measures: [{ metric: 'answered' }, { metric: 'missed' }] }).map(x => x.values)).toEqual(r.callsByDay.map(d => [d.answered, d.missed]))
  })
  it('for sources, lost reasons, stages, appointments, tasks and automation', () => {
    world()
    const r = overview(days), low = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]))
    expect(low(table(ask({ source: 'contacts', groupBy: { field: 'contact.source' } }, range)))).toEqual(Object.fromEntries(r.sources.filter(s => s.contacts).map(s => [s.source.toLowerCase(), s.contacts])))
    expect(low(table(ask({ source: 'opportunities', measures: [{ metric: 'won' }, { metric: 'won_value' }], groupBy: { field: 'opportunity.lead_source' } }, range)))).toEqual(Object.fromEntries(r.sources.filter(s => s.won).map(s => [s.source.toLowerCase(), [s.won, s.wonValueCents]])))
    expect(table(ask({ source: 'opportunities', measures: [{ metric: 'lost' }], groupBy: { field: 'opportunity.lost_reason' } }, range))).toEqual(Object.fromEntries(r.lostReasons.map(x => [x.reason, x.count])))
    const reached = ask({ source: 'opportunities', measures: [{ metric: 'new' }], groupBy: { field: 'opportunity.stages_reached' }, limit: 100 }, range)
    expect(reached.rows.map(x => [x.key, x.values[0]])).toEqual(r.funnel.filter(f => reached.rows.some(x => x.key === f.stageId)).map(f => [f.stageId, f.reached]))
    expect(reached.rows.reduce((sum, x) => sum + x.values[0]!, 0)).toBe(r.funnel.reduce((sum, f) => sum + f.reached, 0))
    expect(ask({ source: 'appointments', measures: ['appointments', 'showed', 'no_show', 'cancelled'].map(metric => ({ metric })) }, range).columns.map(c => c.total)).toEqual(Object.values(r.appointments))
    expect(ask({ source: 'tasks', measures: [{ metric: 'done' }, { metric: 'overdue' }] }, range).columns.map(c => c.total)).toEqual([r.tasks.done, r.tasks.overdue])
    const one = (source: string, metric: string) => ask({ source, measures: [{ metric }] }, range).columns[0].total
    expect([one('workflow_runs', 'runs'), one('ai_runs', 'runs'), one('activity', 'sent_for_you')]).toEqual([r.automations.workflowRuns, r.automations.aiRuns, r.automations.messagesSent])
    expect(one('ai_runs', 'cost')).toBeCloseTo(r.automations.aiCostUsd, 8)
  })
  it('and leaves out cold leads, unless the type is what it is about', () => {
    person(); person({ type: 'cold' }); person({ type: 'customer' })
    const get = (metric: string) => ask({ source: 'contacts', measures: [{ metric }] }).columns[0].total
    expect([get('contacts'), get('customers'), get('customer_rate')]).toEqual([2, 1, 0.5])
    expect(table(ask({ source: 'contacts', groupBy: { field: 'contact.type' } }))).toEqual({ Lead: 1, Customer: 1, 'Cold lead': 1 })
  })
  it('and the same as the inbox about who is waiting', () => {
    world()
    for (const c of db.select().from(conversations).all()) { const theirs = db.select().from(messages).all().filter(m => m.conversationId === c.id && m.channel !== 'comment'), inbound = theirs.filter(m => m.direction === 'in' && m.channel !== 'call'); if (theirs.length) db.update(conversations).set({ lastMessageAt: Math.max(...theirs.map(m => m.createdAt)), lastInboundAt: inbound.length ? Math.max(...inbound.map(m => m.createdAt)) : null, snoozedUntil: rnd() < 0.2 ? Date.now() + DAY : null, status: rnd() < 0.2 ? 'closed' : 'open' }).where(eq(conversations.id, c.id)).run() }
    const waiting = countConversations().needs_reply
    expect(waiting).toBeGreaterThan(5)
    expect(ask({ source: 'conversations', measures: [{ metric: 'needs_reply' }] }, range).columns[0].total).toBe(waiting)
  })
})

describe('filters mean the same as everywhere else in the CRM', () => {
  it('for contacts and opportunities, whatever the condition', () => {
    setAccount({ timezone: here })
    const NOW = Date.now(), mk = (name: string, type: any, options: string[] = [], object: 'contact' | 'opportunity' = 'contact') => createField({ object, name, type, options })
    mk('Budget', 'money'); mk('Seats', 'number'); mk('Renewal', 'date'); mk('Plan', 'select', ['Free', 'Pro']); mk('Colors', 'multiselect', ['Red', 'Blue', 'Green']); mk('Vip', 'checkbox'); mk('Mobile', 'phone'); mk('Region', 'text', [], 'opportunity')
    const tag = ['hot', 'cold lead'].map(name => db.insert(tags).values({ id: id(), name: `${name} ${id()}` }).returning().get()), firm = ['Acme', 'Ümlaut GmbH'].map(name => db.insert(companies).values({ id: id(), name }).returning().get()), p = listPipelines()[0]
    const some = <T,>(v: T) => (rnd() < 0.3 ? null : v), about = () => NOW + Math.floor((rnd() - 0.6) * 40) * DAY - Math.floor(rnd() * DAY), day = (t: number) => todayIn(here, t)
    for (let i = 0; i < 90; i++) {
      const c = person({ firstName: pick(['Ana', 'ana ', 'Élodie', 'Bob', '']), lastName: pick(['Smith', 'O’Neil', '']), email: some(pick(['a@x.test', 'B@x.test'])), phone: some(`+1415555${1000 + i}`), companyId: some(pick(firm).id), city: some(pick(['Paris', ' paris', 'Zürich', 'New York'])), source: pick([null, '', 'Google', 'google ads', '2024']), type: pick(['lead', 'customer', 'cold', 'other']), createdAt: about(), lastActivityAt: some(about()), dateOfBirth: some(`19${70 + (i % 30)}-${day(about()).slice(5)}`), dnd: pick([{}, { all: true }, { sms: true }, { email: false }]),
        custom: { budget: some(Math.floor(rnd() * 500)), seats: some(pick([1, 5, 10.5])), renewal: some(rnd() < 0.5 ? day(about()) : new Date(`${day(about())}T00:00`).getTime()), plan: some(pick(['Free', 'Pro'])), colors: some(pick([['Red'], ['Red', 'Blue'], []])), vip: some(rnd() < 0.5), mobile: some(pick(['(415) 555-0000', '+44 20 7946 0958'])) } })
      for (const t of tag) if (rnd() < 0.4) db.insert(contactTags).values({ contactId: c.id, tagId: t.id }).run()
      if (rnd() < 0.7) db.insert(conversations).values({ contactId: c.id, lastInboundAt: some(about()), lastOutboundAt: some(about()) }).run()
      if (rnd() < 0.7) deal({ contactId: c.id, status: pick(['open', 'won', 'lost']), stageId: pick(p.stages).id, valueCents: pick([0, 10_050, 500_000]), source: pick([null, 'Google', 'Ads']), expectedCloseAt: some(new Date(`${day(about())}T00:00`).getTime() + pick([0, 5 * HOUR])), closedAt: some(about()), createdAt: about(), lostReason: some(pick(['Price', 'price'])), custom: { region: some(pick(['West', 'east'])) } })
    }
    const sources = { customFields: db.select().from(customFields).all(), tags: db.select().from(tags).all(), pipelines: listPipelines() }
    const texts = ['ana', 'Ana', 'ÉLODIE', 'smith', 'paris', 'Zürich', 'google', 'price', 'acme', '2024', 'a@x.test', '4155551010', '(415) 555-1010', '020 7946 0958', 'west', 'x']
    let checked = 0, matched = 0
    for (const [source, fields, count] of [['contacts', contactFields(sources), (f: any) => listContacts({ filters: f }).total], ['opportunities', opportunityFields(sources), (f: any) => listOpportunities({ filters: f }).length]] as const) {
      for (const f of fields.filter(x => !x.mergeOnly && x.kind !== 'time')) for (const op of OPERATORS[f.kind]) for (let i = 0; i < 4; i++) {
        const value = f.options?.length ? [pick(f.options).value, pick(f.options).value] : f.kind === 'number' || f.kind === 'money' ? pick([0, 1, 5, 100.5, 250]) : f.kind === 'date' ? (op.endsWith('_days') ? pick([0, 1, 7, 20]) : pick([NOW - 3 * DAY, new Date(`${day(NOW - 5 * DAY)}T00:00`).getTime(), day(NOW - 8 * DAY)])) : pick(texts)
        const condition: Condition = { field: f.path, op, value }, filters = { match: 'all' as const, conditions: [condition] }
        const mine = runQuery({ source, measures: [{ op: 'count', dateField: 'any' }], filters }).columns[0].total
        expect({ condition, n: mine }).toEqual({ condition, n: count(filters) })
        checked++; if (mine) matched++
      }
    }
    expect(checked).toBeGreaterThan(500)
    expect(matched).toBeGreaterThan(250)
    const either = { match: 'any' as const, conditions: [{ field: 'contact.city', op: 'is' as const, value: 'paris' }, { field: 'contact.vip', op: 'is_true' as const }, { field: 'contact.tag_ids', op: 'includes_all' as const, value: tag.map(t => t.id) }] }
    expect(runQuery({ source: 'contacts', measures: [{ op: 'count', dateField: 'any' }], filters: either }).columns[0].total).toBe(listContacts({ filters: either }).total)
    setAccount({ timezone: LA })
  }, 30_000)
  it('ignores a condition that is still being filled in', () => {
    person(); person({ city: 'Paris' })
    expect(ask({ source: 'contacts', filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: '' }, { field: 'contact.tag_ids', op: 'includes_any', value: [] }] } }).columns[0].total).toBe(2)
  })
})

describe('grouping', () => {
  it('counts someone with two tags in both, and does not count them twice in the total', () => {
    const [a, b] = ['one', 'two'].map(name => db.insert(tags).values({ id: id(), name: `${name}-${id()}` }).returning().get()), [x, y] = [person(), person()]
    person()
    db.insert(contactTags).values([{ contactId: x.id, tagId: a.id }, { contactId: x.id, tagId: b.id }, { contactId: y.id, tagId: a.id }]).run()
    const d = ask({ source: 'contacts', groupBy: { field: 'contact.tag_ids' } })
    expect(table(d)).toEqual({ [a.name]: 2, [b.name]: 1, 'No tags': 1 })
    expect(d.columns[0].total).toBe(3)
    expect(d.about).toContain('several rows')
    // Too many to show: the rest is not added up, because that would count people twice.
    const top = ask({ source: 'contacts', groupBy: { field: 'contact.tag_ids' }, limit: 1 }, undefined, 'bar')
    expect([top.rows.map(r => r.label), top.about.includes('Shows 1 of 3.')]).toEqual([[a.name], true])
  })
  it('adds up what does not fit as "Other", with real rates and not an average of rates', () => {
    const sale = (source: string, won: number, lost: number) => { for (let i = 0; i < won + lost; i++) deal({ source, status: i < won ? 'won' : 'lost', closedAt: la('2026-04-12T12:00'), valueCents: 1000 }) }
    sale('A', 5, 5); sale('B', 4, 2); sale('C', 1, 0); sale('D', 1, 3); sale('E', 0, 1)
    const d = ask({ source: 'opportunities', measures: [{ metric: 'won' }, { metric: 'win_rate' }, { metric: 'won_value' }], groupBy: { field: 'opportunity.source' }, limit: 2 })
    expect(table(d)).toEqual({ A: [5, 0.5, 5000], B: [4, 4 / 6, 4000], Other: [2, 2 / 6, 2000] })
    expect(d.rows.at(-1)).toMatchObject({ other: true, title: '3 more' })
    // One row too many is simply shown.
    expect(ask({ source: 'opportunities', measures: [{ metric: 'won' }], groupBy: { field: 'opportunity.source' }, limit: 3 }).rows.map(r => r.label)).toEqual(['A', 'B', 'C', 'D'])
  })
  it('splits into series, five at most and the rest together, that add up to the total', () => {
    for (const [i, city] of ['a', 'b', 'c', 'd', 'e', 'f', 'g'].entries()) for (let k = 0; k <= i; k++) person({ city, createdAt: la(`2026-04-0${1 + (k % 3)}T12:00`) })
    const d = ask({ source: 'contacts', groupBy: { field: 'date' }, splitBy: 'contact.city' }, '2026-04-01..2026-04-03')
    expect(d.columns.map(c => [c.label, c.total])).toEqual([['g', 7], ['f', 6], ['e', 5], ['d', 4], ['c', 3], ['Other', 3]])
    expect(d.rows.map(r => r.values.reduce((a, b) => a! + b!, 0))).toEqual([12, 9, 7])
  })
  it('compares with the period before, day by day and name by name', () => {
    person({ source: 'Web', createdAt: la('2026-04-02T12:00') }); person({ source: 'Web', createdAt: la('2026-04-03T12:00') }); person({ source: 'Ads', createdAt: la('2026-04-03T12:00') }); person({ source: 'Web', createdAt: la('2026-03-31T12:00') })
    const byDay = ask({ source: 'contacts', groupBy: { field: 'date' }, compare: true }, '2026-04-02..2026-04-04')
    expect(byDay.rows.map(r => [r.values[0], r.before![0]])).toEqual([[1, 0], [2, 1], [0, 0]])
    const bySource = ask({ source: 'contacts', groupBy: { field: 'contact.source' }, compare: true }, '2026-04-02..2026-04-04')
    expect(bySource.rows.map(r => [r.label, r.values[0], r.before![0]])).toEqual([['Web', 2, 1], ['Ads', 1, 0]])
    expect(bySource.columns[0]).toMatchObject({ total: 3, before: 1 })
  })
  it('keeps stages in their order, shows the empty ones, and drops a pipeline name everything shares', () => {
    const p = listPipelines()[0]
    deal({ stageId: p.stages[2].id }); deal({ stageId: p.stages[0].id }); deal({ stageId: p.stages[2].id })
    const d = ask({ source: 'opportunities', groupBy: { field: 'opportunity.stage_id' }, limit: 100 })
    expect(d.rows.map(r => r.label)).toEqual(p.stages.map(s => s.name))
    expect(d.rows.slice(0, 3).map(r => r.values[0])).toEqual([1, 0, 2])
  })
  it('gives numbers a small line over the range, without gaps for days with nothing', () => {
    person({ createdAt: la('2026-04-02T12:00') })
    expect(ask({ source: 'contacts' }, '2026-04-01..2026-04-04', 'number').trend).toEqual([0, 1, 0, 0])
  })
})

describe('every source', () => {
  it('answers all of its own numbers and can group, add up and filter by all of its fields', () => {
    world()
    for (const s of catalogInfo()) {
      for (const m of s.metrics) expect(ask({ source: s.key, measures: [{ metric: m.key }] }, 'all', 'number').columns).toHaveLength(1)
      for (const f of s.fields) {
        if (f.group) ask({ source: s.key, groupBy: { field: f.path } }, 'all', 'bar')
        if (f.number) ask({ source: s.key, measures: [{ op: 'sum', field: f.path }, { op: 'median', field: f.path }, { op: 'max', field: f.path }] })
        ask({ source: s.key, filters: { match: 'all', conditions: [{ field: f.path, op: f.kind === 'checkbox' ? 'is_true' : 'is_not_empty' }] } })
      }
    }
  }, 30_000)
  it('says exactly what the stats of the emails say, for the totals, the period before, every day, step, wording and mailbox', () => {
    const settings = { sending: { ...DEFAULT_SENDING, timezone: 'UTC' } } as any, steps = ['s1', 's2'].map((id, i) => ({ id, waitDays: i * 3, variants: ['a', 'b'].map(v => ({ id: v, subject: i ? '' : `Hi ${v}`, html: '' })) }))
    const make = (cid: string, name: string, practice = false) => db.insert(workflows).values({ id: cid, name, settings, draft: { triggers: [], steps: fromEmails(steps.map(x => ({ id: x.id, waitDays: x.waitDays, wordings: x.variants }))) }, practice }).returning().get()
    const [k1, k2, trial] = [make('k1', 'Agencies'), make('k2', 'Law firms'), make('k3', 'Trial run', true)], start = la('2026-03-05T00:00'), when = () => start + Math.floor(rnd() * 55 * DAY)
    for (let i = 0; i < 500; i++) {
      const messageId = id(), sentAt = when(), c = pick([k1.id, k1.id, k2.id, trial.id, 'deleted', null]), positive = rnd() < 0.5
      db.insert(emailSends).values({ messageId, token: messageId, contactId: `p${Math.floor(rnd() * 90)}`, workflowId: c, stepId: pick(['s1', 's2']), variantId: pick(['a', 'b']), mailboxId: pick(['main', 'mb2']), sentAt: rnd() < 0.05 ? 0 : sentAt, practice: c === trial.id, positive, tracksOpens: rnd() < 0.7, tracksClicks: rnd() < 0.4 }).run()
      for (let k = 0; k < 3; k++) if (rnd() < 0.4) db.insert(emailEvents).values({ messageId, type: pick(['open', 'open', 'click', 'reply', 'auto_reply', 'bounce', 'unsubscribe']), at: sentAt + Math.floor(rnd() * 20 * DAY), machine: rnd() < 0.15, ref: id() }).run()
    }
    const range = '2026-04-01..2026-04-20', dates = { from: '2026-04-01', to: '2026-04-20' }, keys = ['contacted', 'sent', 'opened', 'clicked', 'replied', 'positive', 'bounced', 'unsubscribed'] as const, measures = keys.map(metric => ({ metric }))
    const pickOf = (x: Record<(typeof keys)[number], number>) => keys.map(k => x[k]), real = { match: 'all' as const, conditions: [{ field: 'email.kind', op: 'is' as const, value: 'campaign' }] }, one = { match: 'all' as const, conditions: [{ field: 'email.workflow_id', op: 'is' as const, value: 'agencies' }] }
    for (const [report, filters] of [[reportAll(dates), real], [reportOne(k1, dates), one]] as const) {
      const d = ask({ source: 'emails', measures, filters, compare: true }, range)
      expect(d.columns.map(c => c.total)).toEqual(pickOf(report.totals)); expect(d.columns.map(c => c.before)).toEqual(pickOf(report.previous)); expect(report.totals.replied).toBeGreaterThan(5)
      const days = ask({ source: 'emails', measures, filters, groupBy: { field: 'date', by: 'day' } }, range)
      expect(days.rows.map(r => r.values)).toEqual(report.byDay.map(pickOf))
      expect(table(ask({ source: 'emails', measures, filters, groupBy: { field: 'email.mailbox_id' } }, range))).toEqual(Object.fromEntries(report.mailboxes.map(m => [m.mailboxId === 'main' ? 'Main mailbox' : m.email, pickOf(m)])))
      expect(report.mailboxes.find(m => m.mailboxId === 'mb2')!.email).toBe('A mailbox that was removed')
      const rates = ask({ source: 'emails', measures: ['open_rate', 'click_rate', 'reply_rate', 'bounce_rate'].map(metric => ({ metric })), filters }, range).columns.map(c => c.total)
      // Opens and clicks are out of the people whose emails count them.
      expect(report.totals.openable).toBeLessThan(report.totals.contacted); expect(report.totals.clickable).toBeLessThan(report.totals.openable)
      expect(rates).toEqual([report.totals.opened / report.totals.openable, report.totals.clicked / report.totals.clickable, report.totals.replied / report.totals.contacted, report.totals.bounced / report.totals.sent])
    }
    const by = ask({ source: 'emails', measures, filters: one, groupBy: { field: 'email.step' } }, range), wordings = ask({ source: 'emails', measures, filters: one, groupBy: { field: 'email.wording' } }, range), r = reportOne(k1, dates)
    expect(by.rows.map(x => [x.label, x.values])).toEqual(r.steps.map(x => [x.name, pickOf(x)]))
    expect(wordings.rows.map(x => x.values)).toEqual(r.steps.flatMap(x => x.variants.map(pickOf)))
    expect(wordings.rows.map(x => x.label)).toEqual(['Email 1A, Hi a', 'Email 1B, Hi b', 'Email 2A', 'Email 2B'])
    expect(ask({ source: 'emails', groupBy: { field: 'email.workflow_id' }, filters: real }, range).rows.map(x => x.link).sort()).toEqual(['/workflows/k1', '/workflows/k2'])
    // Every email that went out, also from workflows, and none that was only practice.
    expect(ask({ source: 'emails' }, 'all').columns[0].total).toBe(db.select().from(emailSends).all().filter(x => x.sentAt > 0 && !x.practice).length)
  })
  it('workflow steps say which one fails most, without tests, and lead to the people it failed for', () => {
    const c = person(), w = flow('Follow up'), run = (test = false) => db.insert(workflowRuns).values({ workflowId: w.id, versionId: w.v, contactId: c.id, status: 'failed', test, createdAt: la('2026-04-10T12:00') }).returning().get(), step = (runId: string, stepId: string, name: string, status: 'done' | 'failed' | 'waiting') => db.insert(workflowLogs).values({ runId, workflowId: w.id, stepId, type: 'send_sms', name, status, createdAt: la('2026-04-10T12:00') }).run()
    const a = run(), b = run(), t = run(true)
    step(a.id, 'send_1', 'Say hi', 'done'); step(b.id, 'send_1', 'Say hi', 'failed'); step(a.id, 'send_2', 'Say hi', 'failed'); step(b.id, 'send_2', 'Say hi', 'failed'); step(t.id, 'send_1', 'Say hi', 'failed'); step(a.id, 'wait_1', 'Wait', 'waiting')
    const d = ask({ source: 'workflow_steps', measures: [{ metric: 'failed' }, { metric: 'failure_rate' }, { metric: 'done' }], groupBy: { field: 'step.name' } })
    expect(d.rows.map(r => [r.label, r.values, r.links?.[0] ?? r.link])).toEqual([['Say hi', [2, 1, 0], `/workflows/${w.id}?tab=people&at=send_2&show=failed`], ['Say hi', [1, 0.5, 1], `/workflows/${w.id}?tab=people&at=send_1&show=failed`]])
    expect(ask({ source: 'workflow_steps', groupBy: { field: 'step.status' } }).columns[0].total).toBe(5)
    // An automation in practice is no part of it.
    db.update(workflows).set({ practice: true }).where(eq(workflows.id, w.id)).run()
    expect([ask({ source: 'workflow_steps', groupBy: { field: 'step.status' } }).columns[0].total, ask({ source: 'workflow_runs' }).columns[0].total, overview({ from: '2026-04-01', to: '2026-04-20' }).automations.workflowRuns]).toEqual([0, 0, 0])
  })
  it('messages leave out failed and scheduled ones, unless that is the question', () => {
    const c = person(), talk = db.insert(conversations).values({ contactId: c.id }).returning().get(), say = (v: Partial<typeof messages.$inferInsert>) => db.insert(messages).values({ conversationId: talk.id, contactId: c.id, channel: 'sms', direction: 'out', status: 'sent', createdAt: la('2026-04-10T12:00'), ...v }).run()
    say({}); say({ status: 'failed' }); say({ status: 'scheduled' }); say({ direction: 'in', status: 'received', source: 'contact' }); say({ channel: 'comment' })
    expect(ask({ source: 'messages', measures: [{ metric: 'sent' }, { metric: 'failed' }, { metric: 'messages' }] }).columns.map(x => x.total)).toEqual([1, 1, 2])
    expect(table(ask({ source: 'messages', groupBy: { field: 'message.status' } }))).toEqual({ Sent: 1, Failed: 1, Scheduled: 1, Received: 1 })
    // A new message counts straight away, although they are read from a copy.
    say({})
    expect(ask({ source: 'messages', measures: [{ metric: 'sent' }] }).columns[0].total).toBe(2)
  })
  it('credits messages and runs to their agent', () => {
    const a = db.insert(agents).values({ id: 'bot', name: 'Reply bot' }).returning().get(), c = person(), talk = db.insert(conversations).values({ contactId: c.id }).returning().get(), run = db.insert(aiRuns).values({ kind: 'agent', agentId: a.id, status: 'done', valueUsd: 0.25, createdAt: la('2026-04-10T12:00') }).returning().get()
    db.insert(messages).values({ conversationId: talk.id, contactId: c.id, channel: 'sms', direction: 'out', status: 'sent', source: 'agent', runId: run.id, createdAt: la('2026-04-10T12:00') }).run()
    expect(ask({ source: 'messages', groupBy: { field: 'message.agent_id' } }).rows.map(r => [r.label, r.values[0], r.link])).toEqual([['Reply bot', 1, '/agents/bot']])
    expect(table(ask({ source: 'ai_runs', measures: [{ metric: 'agent_runs' }, { metric: 'value' }], groupBy: { field: 'ai.agent_id' } }))).toEqual({ 'Reply bot': [1, 0.25] })
  })
  it('custom fields can be counted, grouped and added up', () => {
    createField({ object: 'contact', name: 'Plan size', type: 'money' }); createField({ object: 'contact', name: 'Tier', type: 'select', options: ['Gold', 'Silver'], folder: 'Plan' })
    expect(catalogInfo().find(s => s.key === 'contacts')!.fields.filter(f => f.folder).map(f => [f.path, f.folder])).toEqual([['contact.tier', 'Plan']])
    person({ custom: { plan_size: 12.5, tier: 'Gold' } }); person({ custom: { plan_size: 7.5, tier: 'gold' } }); person({ custom: { tier: 'Silver' } }); person()
    const d = ask({ source: 'contacts', measures: [{ op: 'sum', field: 'contact.plan_size' }, { op: 'count' }], groupBy: { field: 'contact.tier' } })
    expect(table(d)).toEqual({ Gold: [2000, 2], Silver: [0, 1], 'No tier': [0, 1] })
    expect(formatValue(d.columns[0].total, d.columns[0].format)).toBe('$20')
  })
})

describe('links to what is behind a number', () => {
  const listed = (link: string) => { const params = new URL(link, 'http://x').searchParams; return { params, filters: params.get('filters') ? JSON.parse(params.get('filters')!) : undefined } }
  it('open exactly the same people and deals', () => {
    setAccount({ timezone: here })
    world()
    const people = ask({ source: 'contacts', groupBy: { field: 'contact.source' } })
    for (const r of people.rows) expect([r.label, listContacts({ filters: listed(r.link!).filters }).total]).toEqual([r.label, r.values[0]])
    const weeks = ask({ source: 'contacts', groupBy: { field: 'date', by: 'week' } })
    for (const r of weeks.rows) expect([r.title, listContacts({ filters: listed(r.link!).filters }).total]).toEqual([r.title, r.values[0]])
    const p = listPipelines()[0], won = ask({ source: 'opportunities', measures: [{ metric: 'won' }], filters: { match: 'all', conditions: [{ field: 'opportunity.pipeline_id', op: 'is', value: p.name }] }, groupBy: { field: 'opportunity.lost_reason' } })
    const { params, filters } = listed(won.columns[0].link!)
    expect(listOpportunities({ pipelineId: params.get('pipeline')!, status: params.get('status') as 'won', filters }).length).toBe(won.columns[0].total)
    setAccount({ timezone: LA })
  })
  it('are left out where there is no such list', () => {
    person()
    // A share is not a list, a rest is not one filter, and several pipelines do not fit on one screen.
    expect(ask({ source: 'contacts', measures: [{ metric: 'customer_rate' }] }).columns[0].link).toBeUndefined()
    expect(ask({ source: 'opportunities', measures: [{ metric: 'won' }] }).columns[0].link).toBeUndefined()
    expect(ask({ source: 'contacts', filters: { match: 'all', conditions: [{ field: 'company.industry', op: 'is', value: 'Law' }] } }).columns[0].link).toBeUndefined()
    expect(ask({ source: 'conversations', measures: [{ metric: 'needs_reply' }] }).columns[0].link).toBe('/conversations?view=needs_reply')
  })
})

describe('questions that make no sense', () => {
  const why = (q: any) => { try { checkQuery(q); return 'fine' } catch (err) { return (err as Error).message } }
  it('say what would work', () => {
    expect(why({ source: 'contact', measures: [{ op: 'count' }] })).toMatch(/There is no source "contact"\. Did you mean "contacts"/)
    expect(why({ source: 'opportunities', measures: [{ op: 'count' }], groupBy: { field: 'stage_name' } })).toMatch(/There is no field on opportunities "stage_name"\. Did you mean .*"opportunity\.stage_id"/)
    expect(why({ source: 'emails', measures: [{ metric: 'replies' }] })).toMatch(/Did you mean .*("replied"|"reply_rate")/)
    expect(why({ source: 'contacts', measures: [{ op: 'sum', field: 'contact.city' }] })).toMatch(/needs a number.*contact\.open_opportunities/)
    expect(why({ source: 'opportunities', measures: [{ metric: 'open_value' }], groupBy: { field: 'date' } })).toMatch(/cannot be shown over time/)
    expect(why({ source: 'contacts', measures: [{ op: 'count' }], groupBy: { field: 'contact.city', by: 'week' } })).toMatch(/only for dates/)
    expect(why({ source: 'contacts', measures: [{ op: 'count' }, { metric: 'customers' }], splitBy: 'contact.type' })).toMatch(/one number at a time/)
    expect(why({ source: 'contacts', measures: [{ op: 'count' }], range: 'last tuesday' })).toMatch(/is not a range/)
    expect(why({ source: 'opportunities', measures: [{ op: 'count' }], filters: { match: 'all', conditions: [{ field: 'opportunity.status', op: 'is', value: 'closed' }] } })).toMatch(/no choice "closed"\. Choices: Open, Won, Lost, Abandoned/)
    expect(why({ source: 'contacts', measures: [] })).toMatch(/what to count/)
  })
  it('never let a name reach the database', () => {
    person({ city: "x'; drop table contacts; --" })
    expect(why({ source: 'contacts', measures: [{ op: 'count' }], groupBy: { field: "contact.city'; drop table contacts" } })).toMatch(/There is no field/)
    expect(ask({ source: 'contacts', filters: { match: 'all', conditions: [{ field: 'contact.city', op: 'is', value: "x'; drop table contacts; --" }] }, groupBy: { field: 'contact.city' }, limit: 1 }).rows).toHaveLength(1)
    createField({ object: 'contact', name: "It's", type: 'text', key: "it's" })
    expect(ask({ source: 'contacts', groupBy: { field: "contact.it's" } }).rows[0].label).toBe("No it's")
  })
  it('swap names for what is stored', () => {
    const q = checkQuery({ source: 'opportunities', measures: [{ op: 'count' }], filters: { match: 'all', conditions: [{ field: 'opportunity.stage_id', op: 'is', value: listPipelines()[0].stages[1].name }] } })
    expect(q.filters!.conditions[0].value).toContain(listPipelines()[0].stages[1].id)
  })
})

it('reads numbers out the way people do', () => {
  expect([[0.034, 'percent'], [0.4, 'percent'], [421_500, 'money'], [1999, 'money'], [0.0123, 'usd'], [45, 'seconds'], [150, 'seconds'], [90, 'minutes'], [3000, 'minutes'], [1, 'days'], [12.4, 'days'], [1234.56, 'number']].map(([v, f]) => formatValue(v as number, f as any))).toEqual(['3.4%', '40%', '$4,215', '$19.99', '$0.012', '45 sec', '3 min', '1.5 hours', '2.1 days', '1 day', '12 days', '1,234.6'])
  expect([change(12, 10, 'number'), change(50, 10, 'number'), change(0.34, 0.3, 'percent'), change(5, 0, 'number'), change(3, 3, 'number')]).toEqual([{ text: '20%', up: true }, { text: '5x', up: true }, { text: '4 pts', up: true }, null, null])
})
