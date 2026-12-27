import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SENDING, ONLY_INTERESTED } from '../shared/campaigns.ts'
import type { WorkflowGraph, WorkflowStep } from '../shared/types.ts'
import { useFakeModel } from '../server/ai/client.ts'
import { TOOLS } from '../server/ai/registry.ts'
import '../server/ai/all-tools.ts'
import { appointments, db, emailSends, messages, tasks, workflowLogs, workflowPeople, workflowRuns, workflows, workflowVersions } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount } from '../server/lib/settings.ts'
import { logCall, updateCall } from '../server/providers/twilio-calls.ts'
import { automationStats } from '../server/services/automation-stats.ts'
import { mergeContacts } from '../server/services/contacts.ts'
import { ensureConversation } from '../server/services/conversations.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { reportOne } from '../server/services/email-report.ts'
import { practiceReply, receiveMessage } from '../server/services/messages.ts'
import { runQuery } from '../server/services/metrics.ts'
import { onAnswer, setInterest } from '../server/workflows/answers.ts'
import { endRun, enrollAs, workflowsSettled } from '../server/workflows/engine.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { addPeople, listPeople, personsOf, updatePeople } from '../server/workflows/people.ts'
import { finish, getRun, getWorkflow } from '../server/workflows/runs.ts'
import { counts, summaryOf } from '../server/workflows/store.ts'
import { at, clean, DAY, HOUR, person, ZONE } from './campaign-world.ts'

/** Numbers that say the same thing on two screens are the same number, however it came about. Everything here happens through the services that write it down. */
const NOW = at(2027, 6, 30, 12)
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); setAccount({ timezone: ZONE }); clean(); for (const t of [appointments, tasks]) db.delete(t).run() })
afterEach(async () => { useFakeModel(null); await settled(); vi.useRealTimers() })
const settled = async () => { await workflowsSettled(); await eventsSettled() }

let n = 0
const step = (id: string, type: string, config: Record<string, unknown> = {}, more: Partial<WorkflowStep> = {}): WorkflowStep => ({ id, type, config, ...more })
const GRAPH: WorkflowGraph = { triggers: [], steps: [step('text', 'send_sms', { body: 'Hello' }), step('mail', 'send_email', { subject: 'Hi', html: '<p>x</p>', thread: 'new' }), step('call', 'create_task', { title: 'Call', type: 'call' }), step('hold', 'wait', { mode: 'duration', duration: { amount: 30, unit: 'days' } })] }
function flow({ list = true, practice = false, graph = GRAPH, again = true, stop = false }: { list?: boolean; practice?: boolean; graph?: WorkflowGraph; again?: boolean; stop?: boolean } = {}) {
  const settings = { allowReentry: again, stopOnResponse: stop, ...(list && { sending: { ...DEFAULT_SENDING, timezone: ZONE } }) }, w = db.insert(workflows).values({ name: `Flow ${++n}`, draft: graph, settings, practice, status: 'published' }).returning().get()
  const v = db.insert(workflowVersions).values({ workflowId: w.id, version: 1, graph, settings }).returning().get()
  return db.update(workflows).set({ versionId: v.id }).where(eq(workflows.id, w.id)).returning().get()
}
type W = ReturnType<typeof flow>
const run = (w: W, contactId: string, ms: number, more: Partial<typeof workflowRuns.$inferInsert> = {}) => db.insert(workflowRuns).values({ workflowId: w.id, versionId: w.versionId!, contactId, status: 'waiting', stepId: 'hold', trigger: { type: 'manual' }, createdAt: ms, ...more }).returning().get()
const enter = (w: W, contactId: string, ms: number | null, more: Partial<typeof workflowPeople.$inferInsert> = {}, how: Partial<typeof workflowRuns.$inferInsert> = {}) => db.insert(workflowPeople).values({ workflowId: w.id, contactId, source: 'a.csv', startedAt: ms, runId: ms == null ? null : run(w, contactId, ms, how).id, ...more }).returning().get()
const out = (w: W | null, contactId: string, channel: 'sms' | 'email', ms: number, more: Partial<typeof messages.$inferInsert> = {}) => db.insert(messages).values({ id: `n${++n}`, conversationId: ensureConversation(contactId).id, contactId, channel, direction: 'out', status: 'sent', source: 'workflow', body: 'x', subject: 'Hi', rfcMessageId: `<n${n}@example.com>`, provider: channel === 'sms' ? 'twilio' : 'gmail', providerId: `p${n}`, workflowId: w?.id, stepId: w && (channel === 'sms' ? 'text' : 'mail'), createdAt: ms, ...more }).returning().get()
function mail(w: W, contactId: string, ms: number, more: Partial<typeof emailSends.$inferInsert> = {}) {
  const m = out(w, contactId, 'email', ms)
  db.insert(emailSends).values({ messageId: m.id, token: m.id, contactId, workflowId: w.id, stepId: 'mail', variantId: 'a', mailboxId: 'main', sentAt: ms, practice: w.practice, ...more }).run()
  db.update(workflowPeople).set({ firstEmailAt: ms, lastEmailAt: ms }).where(eq(workflowPeople.contactId, contactId)).run()
  return m
}
const hears = async (contactId: string, channel: 'sms' | 'email', body = 'Tell me more', more: Partial<Parameters<typeof receiveMessage>[0]> = {}) => { const m = receiveMessage({ channel, contactId, from: 'x', body, provider: channel === 'sms' ? 'twilio' : 'gmail', providerId: `in${++n}`, createdAt: Date.now(), ...more }); await settled(); return m! }
const personOf = (w: W, contactId: string) => db.select().from(workflowPeople).where(eq(workflowPeople.contactId, contactId)).all().find(p => p.workflowId === w.id)!
/** The same share, as the list shows it and as the Stats tab does. */
const shares = (w: W) => { const s = automationStats(w.id), one = summaryOf(w.id); return { list: one.answered, stats: s.people.reached ? s.people.answered / s.people.reached : null } }

describe('the share who answered', () => {
  it('leaves out whoever never started, in the list as in the stats', () => {
    const w = flow(), d = NOW - 5 * DAY
    enter(w, person().id, d, { firstAnswerAt: d + DAY }); enter(w, person().id, d)
    for (let i = 0; i < 6; i++) enter(w, person().id, null, { leftOut: 'Already a customer' })
    enter(w, person().id, null, { pausedAt: d })
    expect(shares(w)).toEqual({ list: 1 / 2, stats: 1 / 2 })
  })
  it('counts someone as reached who got a text and is in line for an email, or goes through it again', () => {
    const w = flow(), d = NOW - 5 * DAY, [texted, fresh, again, readded] = [person(), person(), person(), person()], line = { stepId: 'mail', turnAt: NOW + DAY }
    enter(w, texted.id, d, { firstAnswerAt: d + HOUR }, line); out(w, texted.id, 'sms', d)
    enter(w, fresh.id, d, {}, line); out(null, fresh.id, 'sms', d)
    enter(w, again.id, NOW - 9 * DAY, { firstEmailAt: NOW - 9 * DAY, lastEmailAt: NOW - 9 * DAY }, { ...line, createdAt: NOW - DAY })
    enter(w, readded.id, NOW - 9 * DAY, { runId: null, firstEmailAt: NOW - 9 * DAY, lastEmailAt: NOW - 9 * DAY })
    expect(automationStats(w.id).people).toMatchObject({ people: 4, reached: 3, answered: 1 })
    expect(shares(w)).toEqual({ list: 1 / 3, stats: 1 / 3 })
  })
})

describe('what the list says', () => {
  it('is the same as the first tile behind it when there are only emails, and nothing when it writes to nobody', () => {
    const d = NOW - 5 * DAY, mails = flow({ graph: { triggers: [], steps: [GRAPH.steps[1], GRAPH.steps[3]] } }), tags = flow({ list: false, graph: { triggers: [], steps: [step('tag', 'add_tag', { tagIds: [] })] } })
    for (let i = 0; i < 4; i++) { const p = person(); enter(mails, p.id, d); const m = mail(mails, p.id, d); if (!i) noteEvent(m.id, { type: 'reply', at: d + DAY }) }
    enter(mails, person().id, d, {}, { status: 'removed', reason: 'Already a customer' }); enter(tags, person().id, d, {}, { status: 'completed' })
    const { replied, contacted } = automationStats(mails.id).email!.totals
    expect([summaryOf(mails.id).answered, replied / contacted, summaryOf(tags.id).answered]).toEqual([1 / 4, 1 / 4, null])
  })
  it('never has more people through than there were, without saying who was left out', () => {
    const w = flow(), d = NOW - 5 * DAY
    enter(w, person().id, d, {}, { status: 'completed' }); enter(w, person().id, d, {}, { status: 'failed' }); for (let i = 0; i < 5; i++) enter(w, person().id, null, { leftOut: 'Already a customer' })
    const { now, people } = automationStats(w.id)
    expect([people.people, now.over, now.leftOut, now.over - now.leftOut]).toEqual([2, 7, 5, 2])
  })
  it('opens exactly the people a label was counted for', () => {
    const w = flow(), d = NOW - 5 * DAY
    for (const interest of ['interested', 'meeting', 'question', 'question', 'later'] as const) { const p = person(); enter(w, p.id, d, { interest, interestAt: d }); noteEvent(mail(w, p.id, d).id, { type: 'reply', at: d + HOUR }) }
    for (const { interest, count } of automationStats(w.id).email!.interests) expect([interest, listPeople(w.id, { show: interest === 'interested' ? ONLY_INTERESTED : interest! }).total]).toEqual([interest, count])
    expect(listPeople(w.id, { show: 'interested' }).total).toBe(automationStats(w.id).people.interested)
  })
})

describe('who answered', () => {
  it('is never someone the owner answered for in practice, in an automation that is real', async () => {
    const w = flow(), play = flow({ practice: true }), a = person(), b = person(), d = NOW - DAY
    enter(w, a.id, d); out(w, a.id, 'sms', d); enter(play, a.id, d); out(play, a.id, 'sms', d + HOUR, { simulated: true })
    await practiceReply({ contactId: a.id, channel: 'sms', body: 'Yes please' })
    expect([w, play].map(x => { const s = automationStats(x.id); return [s.people.answered, s.texts[0].answered] })).toEqual([[0, 0], [1, 1]])
    // And the other way round: a real answer belongs to the real text, also when something was played since.
    enter(w, b.id, d, { phone: undefined } as object); out(w, b.id, 'sms', d); enter(play, b.id, d); out(play, b.id, 'sms', d + HOUR, { simulated: true })
    await hears(b.id, 'sms')
    expect([w, play].map(x => { const s = automationStats(x.id); return [s.people.answered, s.texts[0].answered] })).toEqual([[1, 1], [1, 1]])
  })
  it('is the one who got the email, when a colleague answers it', async () => {
    const w = flow(), a = person(), colleague = person(), d = NOW - DAY
    enter(w, a.id, d); enter(w, colleague.id, d); const m = mail(w, a.id, d); mail(w, colleague.id, d + HOUR)
    await hears(colleague.id, 'email', 'We are interested, tell me more', { answers: [m.rfcMessageId!] })
    const s = automationStats(w.id)
    expect([s.email!.totals.replied, s.people.answered, s.email!.totals.positive, s.people.interested]).toEqual([1, 1, 1, 1])
    expect([personOf(w, a.id), personOf(w, colleague.id)].map(p => [!!p.firstAnswerAt, p.interest])).toEqual([[true, 'interested'], [false, null]])
  })
  it('follows a call whose outcome was corrected later', async () => {
    const w = flow({ list: false }), a = person({ phone: '+14155550123' }), d = NOW - DAY
    enter(w, a.id, d); db.insert(tasks).values({ title: 'Call', type: 'call', contactId: a.id, source: 'workflow', workflowId: w.id, stepId: 'call', createdAt: d }).run()
    const k = logCall({ phone: a.phone!, contactId: a.id, direction: 'out', outcome: 'No answer' }), got = () => { const s = automationStats(w.id); return [s.calls[0].called, s.calls[0].reached, s.people.answered] }
    expect(got()).toEqual([1, 0, 0])
    updateCall(k.id, { outcome: 'Talked' }); expect(got()).toEqual([1, 1, 1])
    updateCall(k.id, { outcome: 'Left a voicemail' }); expect(got()).toEqual([1, 0, 0])
  })
})

describe('two contacts made into one', () => {
  it('keeps the label and the answers together', async () => {
    const w = flow(), [keep, other] = [person(), person()], d = NOW - 3 * DAY
    enter(w, keep.id, d); enter(w, other.id, d); const a = mail(w, keep.id, d), b = mail(w, other.id, d)
    await hears(other.id, 'email', 'Tell me more', { answers: [b.rfcMessageId!] }); await hears(keep.id, 'email', 'Not interested, thanks', { answers: [a.rfcMessageId!] })
    const before = automationStats(w.id)
    expect([before.people.interested, before.email!.totals.positive]).toEqual([1, 1])
    mergeContacts(keep.id, other.id)
    const s = automationStats(w.id)
    expect(s.email!.totals).toMatchObject({ contacted: 1, sent: 2, replied: 1 })
    expect(s.email!.totals.positive).toBe(s.people.interested)
    expect(s.email!.interests).toEqual([{ interest: personOf(w, keep.id).interest, count: 1 }])
  })
  it('is over for the one who had been through it, also when the kept one was still on the list', () => {
    const w = flow({ again: false }), [keep, other] = [person(), person()], d = NOW - 3 * DAY
    enter(w, keep.id, null); enter(w, other.id, d, { firstAnswerAt: d + HOUR }, { status: 'completed', finishedAt: d + DAY }); mail(w, other.id, d)
    mergeContacts(keep.id, other.id)
    expect(automationStats(w.id)).toMatchObject({ now: { waiting: 0, going: 0, over: 1 }, people: { people: 1, reached: 1, answered: 1 } })
    expect(personsOf(keep.id)[0].status).toBe('done')
  })
  it('remembers a label that was set by hand', async () => {
    const w = flow(), [keep, other] = [person(), person()], d = NOW - 3 * DAY
    enter(w, keep.id, d); const p = enter(w, other.id, d); const b = mail(w, other.id, d)
    setInterest(p, 'later')
    mergeContacts(keep.id, other.id)
    await hears(keep.id, 'email', 'Tell me more', { answers: [b.rfcMessageId!] })
    expect(personOf(w, keep.id).interest).toBe('later')
  })
})

describe('where they are', () => {
  it('says as many failed as it shows', () => {
    const w = flow(), a = person(), b = person(), d = NOW - 3 * DAY
    run(w, a.id, d, { status: 'failed', stepId: 'text' }); enter(w, a.id, d + DAY, {}, { status: 'completed' }); enter(w, b.id, d, {}, { status: 'failed', stepId: 'text' })
    const failed = listPeople(w.id, { show: 'failed' }).total
    expect([summaryOf(w.id).failedRuns, automationStats(w.id).now.failed, counts(w.id).text.failed]).toEqual([failed, failed, failed])
  })
  it('is still in it while another run of theirs goes on', () => {
    const w = flow({ list: false }), a = person(), d = NOW - 3 * DAY
    run(w, a.id, d); const p = enter(w, a.id, d + DAY)
    finish(getRun(p.runId!)!, 'completed', null)
    const one = summaryOf(w.id)
    expect([automationStats(w.id).now.going, one.people.going, one.activeRuns, listPeople(w.id, { at: 'hold' }).total, counts(w.id).hold.waiting]).toEqual([1, 1, 1, 1, 1])
    endRun(getRun(personOf(w, a.id).runId!)!, 'stopped', 'You stopped it')
    expect([automationStats(w.id).now, summaryOf(w.id).activeRuns]).toMatchObject([{ going: 0, over: 1 }, 0])
  })
  it('is one person with two appointments, who is stopped once', () => {
    const w = flow({ list: false }), a = person(), d = NOW - 3 * DAY
    run(w, a.id, d); run(w, a.id, d, { stepId: 'text' }); const p = enter(w, a.id, d + DAY)
    expect([summaryOf(w.id).activeRuns, counts(w.id).hold.waiting, listPeople(w.id, { at: 'hold' }).total, counts(w.id).text.waiting, listPeople(w.id, { at: 'text' }).total]).toEqual([1, 1, 1, 1, 1])
    updatePeople(w.id, { ids: [p.id], action: 'stop' })
    expect([automationStats(w.id).now, summaryOf(w.id).activeRuns, personsOf(a.id)[0].status]).toMatchObject([{ going: 0, over: 1 }, 0, 'stopped'])
  })
  it('counts a step that somebody did three times once, on its card as in the stats', () => {
    const branches = [{ id: 'yes', name: 'Yes', steps: [] }, { id: 'none', name: 'No', steps: [] }], w = flow({ graph: { triggers: [], steps: [step('ask', 'if_else', {}, { branches })] } }), [a, b] = [person(), person()], d = NOW - 3 * DAY
    const did = (runId: string, path: string) => db.insert(workflowLogs).values({ runId, workflowId: w.id, stepId: 'ask', type: 'if_else', name: 'ask', status: 'done', output: { path } }).run()
    const one = run(w, a.id, d); did(one.id, 'none'); did(one.id, 'none'); did(one.id, 'none'); did(run(w, b.id, d).id, 'yes')
    const [{ done, paths }] = automationStats(w.id).other, card = counts(w.id).ask
    expect(card).toMatchObject({ done, paths: Object.fromEntries(paths.map(p => [p.id, p.runs])) })
  })
  it('counts the day someone gets in through the list, whatever brought them', async () => {
    const w = flow({ again: true }), a = person()
    await addPeople(w.id, { contactIds: [a.id] })
    expect('run' in enrollAs(getWorkflow(w.id), { contactId: a.id }, { type: 'manual' })).toBe(true)
    expect(automationStats(w.id).people.people).toBe(1)
  })
})

describe('days', () => {
  it('adds up on the night the clocks go back at midnight', () => {
    setAccount({ timezone: 'America/Havana' })
    const w = flow(), a = person(), b = person(), night = Date.UTC(2026, 10, 1, 4, 30) // 0:30 on November 1st, for the first time.
    enter(w, a.id, night - 9 * DAY); mail(w, a.id, night, { tracksOpens: true }); enter(w, b.id, night); mail(w, b.id, night - DAY)
    const day = (d: string) => ({ from: d, to: d }), r = reportOne(getWorkflow(w.id), { from: '2026-10-31', to: '2026-11-01' })
    expect(r.byDay.map(d => [d.day, d.sent])).toEqual([['2026-10-31', 1], ['2026-11-01', 1]])
    expect(['2026-10-31', '2026-11-01'].map(d => reportOne(getWorkflow(w.id), day(d)).totals.sent)).toEqual([1, 1])
    const ask = (range: string) => runQuery({ source: 'emails', measures: [{ metric: 'sent' }], groupBy: { field: 'date', by: 'day' } }, { range, type: 'line' })
    expect(ask('2026-10-31..2026-11-01').rows.map(x => x.values[0])).toEqual([1, 1])
    const one = ask('2026-10-31..2026-10-31'); expect([one.columns[0].total, one.rows.map(x => x.values[0])]).toEqual([1, [1]])
  })
})

describe('what AI says', () => {
  it('never says that more than everybody answered', async () => {
    const w = flow(), d = NOW - 20 * DAY, crowd = Array.from({ length: 5 }, () => person())
    for (const p of crowd) { enter(w, p.id, d); const m = mail(w, p.id, d, { tracksOpens: true }); noteEvent(m.id, { type: 'reply', at: NOW - DAY }); noteEvent(m.id, { type: 'open', at: NOW - DAY }) }
    const late = person(); enter(w, late.id, NOW - DAY); mail(w, late.id, NOW - DAY, { tracksOpens: true })
    const tool = TOOLS.find(t => t.name === 'workflow_stats')!
    for (const args of [{ workflowId: w.id, range: '7d' }, { range: '7d' }]) {
      const said = String(await tool.run(args as never, {} as never))
      expect(said).toContain('5 replied')
      for (const [, share] of said.matchAll(/([\d.]+)%/g)) expect(Number(share)).toBeLessThanOrEqual(100)
    }
  })
})
