import { TZDate } from '@date-fns/tz'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { activities, calls, contacts, db, messages, settings, tasks } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onEvent, type CrmEvent, eventsSettled } from '../server/lib/bus.ts'
import { removeSetting, setAccount, setSetting } from '../server/lib/settings.ts'
import { opensAt, zonesOf } from '../server/lib/their-time.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { logCall, prepareCall } from '../server/providers/twilio-calls.ts'
import { changeState, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { syncNow } from '../server/providers/twilio-sync.ts'
import { addCalls, checkCalls, holdLine, listCalls, mayCall } from '../server/services/call-list.ts'
import { addResult, listResults, nextWorkday, releaseResults, resultHeld, saveResults, setResult, tellResults } from '../server/services/call-results.ts'
import { noteConsent } from '../server/services/consent.ts'
import { createContact, getContact, updateContact } from '../server/services/contacts.ts'
import { createTask, getTask, listTasks, updateTask } from '../server/services/tasks.ts'
import { FIRST_ID } from '../shared/team.ts'
import { newSitting, queueOf } from '../web/src/features/phone/session.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'

const HOUR = 3_600_000, DAY = 24 * HOUR, LINE = '+14155550199'
const la = (d: number, h: number, min = 0) => new TZDate(2026, 5, d, h, min, 0, 'America/Los_Angeles').getTime()
/** A Wednesday, 10 in the morning in California and 1 in the afternoon in New York. */
const NOW = la(10, 10)
let fake: Awaited<ReturnType<typeof startFakeTwilio>>, n = 0
const events: CrmEvent[] = []
const number = (area = '415') => `+1${area}555${String(1000 + ++n)}`
const person = (extra: Parameters<typeof createContact>[0] = {}) => createContact({ firstName: 'Maya', lastName: `Test${++n}`, phone: number(), ...extra })
const toCall = (contactId: string, dueAt: number | null = la(10, 23, 59)) => createTask({ title: 'Call them', type: 'call', contactId, dueAt })
const row = (taskId: string) => listCalls().find(r => r.taskId === taskId)
const said = (c: { id: string; phone: string | null }, outcome?: string, more = {}) => logCall({ phone: c.phone!, contactId: c.id, direction: 'out', outcome, ...more })
const req = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api/phone${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
async function online() {
  const line = fake.addNumber(LINE)
  await req('POST', '/connect', { accountSid: SID, authToken: TOKEN })
  await req('POST', '/use', { sid: line.sid, takeOver: true })
  changeState(s => { for (const l of s.lines) l.readyAt = Date.now() - 600_000 })
}

beforeAll(() => { seed(); setAccount({ timezone: 'America/Los_Angeles' }); onEvent(e => { events.push(e) }); Object.assign(timing, { buildPoll: 1, retry: 1 }) })
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
  await fake?.close()
  fake = await startFakeTwilio(); useFakeTwilio(fake.url)
  for (const key of ['phone', 'phone_sync', 'practice_mode', 'call_results', 'call_effects']) removeSetting(key)
  db.delete(tasks).run(); db.delete(contacts).run()
  holdLine('a', false); holdLine('b', false)
  await eventsSettled(); events.length = 0
})
afterEach(() => { undoWindow.ms = 0; vi.useRealTimers() })
afterAll(() => fake.close())

describe('what time it is for them', () => {
  it('goes by their time zone, then their number, then yours', () => {
    expect(zonesOf('Europe/Berlin', '+14155550100')).toEqual(['Europe/Berlin'])
    expect(zonesOf('Nowhere/Land', '+12125550100')).toEqual(['America/New_York'])
    expect(zonesOf(null, '+442079460000')).toEqual(['Europe/London'])
    // The newest ones go with the older code of the same place.
    for (const [old, young] of [['718', '465'], ['334', '483'], ['713', '621'], ['423', '729'], ['970', '748'], ['418', '273']]) expect(zonesOf(null, `+1${young}5550100`), young).toEqual(zonesOf(null, `+1${old}5550100`))
    expect([zonesOf(null, '+18005550100'), zonesOf(null, null)]).toEqual([['America/Los_Angeles'], ['America/Los_Angeles']])
  })
  it('is open from 8 to 9 there, also around a clock change and where an area has two clocks', () => {
    const there = (at: number, zone: string) => new TZDate(at, zone).toISOString().slice(11, 16)
    for (const zone of ['America/New_York', 'America/Chicago', 'Pacific/Honolulu', 'Asia/Kolkata', 'Australia/Sydney']) for (const start of [NOW, Date.parse('2026-03-08T04:00:00Z'), Date.parse('2026-11-01T04:00:00Z')]) for (let at = start; at < start + 2 * DAY; at += 1_700_000) {
      const open = opensAt([zone], at), h = Number(there(open, zone).slice(0, 2))
      expect(h >= 8 && h < 21, `${zone} ${there(open, zone)}`).toBe(true)
      expect(open === at || there(open, zone) === '08:00').toBe(true)
    }
    // Florida's 850 is half Eastern, half Central: 8:30 in the east is too early in the west.
    const zones = zonesOf(null, '+18505550100'), at = Date.parse('2026-06-10T12:30:00Z')
    expect([zones, new Date(opensAt(zones, at)).toISOString()]).toEqual([['America/New_York', 'America/Chicago'], '2026-06-10T13:00:00.000Z'])
  })
})

describe('who is on the list', () => {
  it('leaves out whoever said no, has no number or a wrong one, and never the same number twice', async () => {
    await online()
    const ok = person(), no = person({ dnd: { call: true } }), all = person({ dnd: { all: true } }), none = person({ phone: null }), far = person({ phone: '+442079460750' }), made = person({ sample: true }), twin = person({ phone: number('212') })
    db.update(contacts).set({ phone: ok.phone }).where(eq(contacts.id, twin.id)).run()
    const made7 = [ok, no, all, none, far, made, twin].map(c => toCall(c.id)), why = made7.map(t => row(t.id)!.out)
    expect(why).toEqual([undefined, 'Asked not to be called', 'Asked not to be called', 'Without a phone number', 'With a number outside the US and Canada, which your line cannot call', 'Made up, from the sample data', undefined])
    for (const t of made7.slice(1, 6)) expect(() => mayCall(t.id)).toThrow()
    // Which of two people with one phone is called depends on who is chosen, and in which order.
    const order = made7.map(t => t.id), q = (ids: string[], only: string[] | null = null) => queueOf(listCalls(), ids, newSitting({ only }), NOW)
    expect([q(order).ready.map(r => r.contactId), q(order).out.at(-1)]).toEqual([[ok.id], expect.objectContaining({ contactId: twin.id, out: 'With the same number as somebody else on the list' })])
    expect(q(order, [order[6]]).ready.map(r => r.contactId)).toEqual([twin.id]); expect(checkCalls([twin.id]).ready).toEqual([twin.id])
    expect(checkCalls([ok, no, all, none, far, made, twin].map(c => c.id))).toMatchObject({ ready: [ok.id], left: [{ why: 'Asked not to be called', count: 2 }, { count: 1 }, { count: 1 }, { count: 1 }, { count: 1 }] })
    // After the first one was called, the other one with that number is still not.
    said(ok, 'answered')
    expect(row(made7[6].id)!.out).toBe('With a number that was called today already')
  })
  it('has somebody once while you work alone, also with an old task that is nobody\'s', () => {
    const c = person(), mine = toCall(c.id), old = toCall(c.id, la(9, 9))
    db.update(tasks).set({ assignedId: FIRST_ID }).where(eq(tasks.id, mine.id)).run(); db.update(tasks).set({ assignedId: null }).where(eq(tasks.id, old.id)).run()
    expect(listCalls().map(r => [r.taskId, r.contactId])).toEqual([[old.id, c.id]])
  })
  it('does not call a number for somebody else when its owner asked for no calls', async () => {
    await online()
    const a = person(), b = person(), other = number(); db.update(contacts).set({ phone: a.phone }).where(eq(contacts.id, b.id)).run()
    const t = toCall(b.id); said(a, 'do_not_call'); vi.setSystemTime(la(11, 10))
    expect([row(t.id)!.out, checkCalls([b.id]).ready]).toEqual(['With the number of somebody who asked not to be called', []])
    updateContact(b.id, { phone: other }); expect(row(t.id)).toMatchObject({ phone: other, out: undefined })
  })
  it('makes people wait while it is night where they are, and refuses to call them then', () => {
    vi.setSystemTime(la(10, 19)) // 10 in the evening in New York, 4 in the afternoon in Honolulu.
    const east = person({ phone: number('212') }), island = person({ phone: number('808') }), moved = person({ phone: number('212'), timezone: 'America/Los_Angeles' })
    const [e, i, m] = [east, island, moved].map(c => toCall(c.id))
    expect([row(e.id)!.opensAt, row(i.id)!.opensAt, row(m.id)!.opensAt]).toEqual([la(11, 5), 0, 0])
    expect(() => prepareCall({ phone: east.phone!, taskId: e.id })).toThrow(/too early or too late to call Maya .* It is 10:00 PM there/)
    // By hand it is up to you.
    expect(prepareCall({ phone: east.phone! }).contactId).toBe(east.id)
    expect(checkCalls([east.id, island.id]).wait).toEqual({ count: 1, first: la(11, 5) })
    vi.setSystemTime(la(11, 5)); expect(mayCall(e.id).phone).toBe(east.phone)
    // Half past eight in the east of Florida. It says the clock that is in the way.
    vi.setSystemTime(la(11, 5, 30)); const two = person({ phone: number('850') }), w = toCall(two.id); expect(() => mayCall(w.id)).toThrow(/It is 7:30 AM there/)
  })
  it('puts chosen people on the list once, whatever is clicked twice', async () => {
    const [a, b, c] = [person(), person(), person({ dnd: { call: true } })], there = toCall(a.id, la(20, 12))
    const [one, two] = await Promise.all([addCalls([a.id, b.id, c.id, b.id]), addCalls([a.id, b.id, c.id])])
    expect(one).toMatchObject({ added: 1, taskIds: [there.id, expect.any(String)] })
    expect(two).toEqual({ taskIds: one.taskIds, added: 0 })
    expect(listTasks({ done: false })).toHaveLength(2)
    await expect(addCalls([c.id])).rejects.toThrow('None of them can be called')
  })
  it('says who has a yes to texts on record, and nothing about calls', () => {
    const yes = person(), never = person()
    noteConsent(yes.id, { how: 'you', phone: yes.phone!, info: true, marketing: false, note: 'At the fair' })
    expect([checkCalls([yes.id, never.id]), checkCalls([yes.id, never.id], true)]).toMatchObject([{ ready: [yes.id, never.id], unasked: 1 }, { ready: [yes.id], unasked: 1 }])
  })
  it('shows a call that nobody said anything about yet, and does not call them again by itself', async () => {
    await online()
    const c = person(), d = person(), t = toCall(c.id), u = toCall(d.id), sid = `CA${'1'.repeat(32)}`
    vi.setSystemTime(NOW + 60_000)
    // The tab was closed in the middle of this one. The other one called in, and they talked.
    logCall({ phone: c.phone!, contactId: c.id, direction: 'out', sid }); logCall({ phone: d.phone!, contactId: d.id, direction: 'in' })
    expect([row(t.id)!.call, row(u.id)!.call]).toMatchObject([{ direction: 'out' }, { direction: 'in' }])
    expect(() => prepareCall({ phone: c.phone!, taskId: t.id })).toThrow(/Say how that went first/)
    expect(prepareCall({ phone: c.phone!, taskId: t.id, again: true }).phone).toBe(c.phone)
    setResult(row(t.id)!.call!.id, 'answered')
    expect(row(t.id)).toBeUndefined()
    expect(() => prepareCall({ phone: c.phone!, taskId: t.id })).toThrow('This call is done already')
  })
  it('still asks the next morning about a call whose window was closed, and does not dial again', async () => {
    await online()
    const c = person(), t = toCall(c.id), before = person(); vi.setSystemTime(la(10, 17)); said(before)
    logCall({ phone: c.phone!, contactId: c.id, direction: 'out', sid: `CA${'3'.repeat(32)}`, answered: true })
    vi.setSystemTime(la(11, 9)); const u = toCall(before.id)
    expect(row(t.id)!.call).toMatchObject({ startedAt: la(10, 17), going: false }); expect(() => mayCall(t.id)).toThrow(/Say how that went first/)
    // One from before the task was there is another story.
    expect(row(u.id)!.call).toBeUndefined()
  })
  it('plans later calls for later', () => {
    const c = person(), d = person(), e = person(), at3 = toCall(c.id, la(10, 15)), tomorrow = toCall(d.id, la(11, 23, 59)), old = toCall(e.id, la(3, 9))
    expect([row(at3.id)!.planned, row(tomorrow.id)!.planned, row(old.id)!.planned]).toEqual([la(10, 15), la(11, 0), undefined])
  })
})

describe('one call at a time', () => {
  it('lets one window call and refuses every other one until it is over or gone', async () => {
    await online()
    const c = person(), d = person(), dial = (tab: string, who = c) => req('POST', '/dial', { phone: who.phone, tab })
    const [one, two] = await Promise.all([dial('a'), dial('b', d)])
    expect([one.status, two.status, two.body.code]).toEqual([200, 409, 'busy'])
    vi.setSystemTime(Date.now() + 60_000); await req('POST', '/line', { tab: 'a', on: true })
    vi.setSystemTime(Date.now() + 60_000); expect((await dial('b')).status).toBe(409)
    // The list says that this one is on the phone, instead of asking how it went.
    const t = toCall(c.id); logCall({ phone: c.phone!, contactId: c.id, direction: 'out', sid: `CA${'2'.repeat(32)}`, answered: true }); expect(row(t.id)!.call!.going).toBe(true)
    // The window it goes on in is not another one.
    expect((await req('GET', '/list?tab=a')).body.find((r: any) => r.taskId === t.id).call.going).toBe(false)
    // Somebody else cannot end it either.
    await req('POST', '/line', { tab: 'b', on: false }); expect((await dial('b')).status).toBe(409)
    await req('POST', '/line', { tab: 'a', on: false }); expect((await dial('b')).status).toBe(200)
    // A window that died in the middle holds nobody up for long.
    vi.setSystemTime(Date.now() + 91_000); expect((await dial('a')).status).toBe(200)
  })
  it('dials nobody in practice and says so', async () => {
    setSetting('practice_mode', true)
    const c = person(), t = toCall(c.id)
    expect((await req('POST', '/dial', { phone: c.phone, taskId: t.id, tab: 'a' })).body).toMatchObject({ practice: true, connected: false, from: null })
    const { body } = await req('POST', '/calls', { phone: c.phone, contactId: c.id, direction: 'out', practice: true, answered: true })
    expect(db.select().from(messages).where(eq(messages.id, body.messageId)).get()).toMatchObject({ simulated: true, provider: 'practice' })
    expect(fake.requests).toHaveLength(0)
  })
})

describe('how it went', () => {
  const due = (id: string) => { const t = getTask(id); return [t.dueAt, !!t.completedAt] }
  it('finishes the call, moves it, or asks when, and every one of them can be undone', () => {
    const today = la(10, 23, 59)
    const cases: [string, number | undefined, unknown[]][] = [
      ['answered', undefined, [today, true]], ['no_answer', undefined, [la(11, 23, 59), false]], ['no_answer', la(12, 23, 59), [la(12, 23, 59), false]], ['call_back', la(10, 16), [la(10, 16), false]],
      ['meeting_booked', undefined, [today, true]], ['not_interested', undefined, [today, true]], ['wrong_number', undefined, [today, true]], ['do_not_call', undefined, [today, true]],
    ]
    for (const [result, at, now] of cases) {
      const c = person(), t = toCall(c.id), k = said(c, result, { taskId: t.id, at })
      expect(due(t.id), result).toEqual(now)
      expect(getContact(c.id).dnd.call ?? false, result).toBe(result === 'do_not_call')
      setResult(k.id, null)
      expect([due(t.id), getContact(c.id).dnd.call ?? false, row(t.id)?.out], result).toEqual([[today, false], false, undefined])
    }
  })
  it('puts back what the first one did when it is corrected', () => {
    const c = person(), t = toCall(c.id, la(10, 9)), k = said(c, 'do_not_call')
    setResult(k.id, 'no_answer')
    // The same time of day, on the next working day.
    expect([due(t.id), getContact(c.id).dnd.call]).toEqual([[la(11, 9), false], false])
    setResult(k.id, 'answered'); expect(due(t.id)).toEqual([la(10, 9), true])
    expect(db.select().from(activities).where(eq(activities.contactId, c.id)).all().filter(a => a.type === 'task_completed')).toHaveLength(1)
    // What you changed yourself since stays.
    updateTask(t.id, { completedAt: null, dueAt: la(15, 9) }); setResult(k.id, null)
    expect(due(t.id)).toEqual([la(15, 9), false])
  })
  it('knows the weekend', () => {
    expect(nextWorkday(null, la(12, 17))).toBe(la(15, 23, 59))
    expect(nextWorkday(la(12, 14, 30), la(13, 8))).toBe(la(15, 14, 30))
  })
  it('never calls a wrong number again for that person, but another one of theirs', () => {
    const c = person(), other = number('212'), k = said(c, 'wrong_number')
    expect(() => prepareCall({ phone: c.phone!, contactId: c.id })).toThrow(/marked as a wrong number/)
    expect(checkCalls([c.id]).left).toEqual([{ why: 'With a wrong number', count: 1 }])
    updateContact(c.id, { additionalPhones: [other] })
    expect(row(toCall(c.id).id)).toMatchObject({ phone: other, out: undefined })
    setResult(k.id, 'answered')
    expect(prepareCall({ phone: c.phone!, contactId: c.id }).phone).toBe(c.phone)
  })
  it('leaves a call for next month alone, unless they want no calls at all', () => {
    const c = person(), later = toCall(c.id, la(30, 12)), now = toCall(c.id)
    const k = said(c, 'answered'); expect([due(now.id)[1], due(later.id)[1]]).toEqual([true, false])
    setResult(k.id, 'do_not_call'); expect([due(now.id)[1], due(later.id)[1]]).toEqual([true, true])
  })
  it('leaves a call alone that was asked for after this one', () => {
    vi.setSystemTime(la(1, 10)); const c = person(), old = said(c)
    vi.setSystemTime(NOW); const t = toCall(c.id)
    setResult(old.id, 'answered'); expect(due(t.id)).toEqual([la(10, 23, 59), false])
    setResult(old.id, 'do_not_call'); expect(due(t.id)[1]).toBe(true)
  })
  it('goes back to the time that was agreed on when a correction is undone', async () => {
    const c = person(), t = toCall(c.id), k = said(c, 'call_back', { at: la(15, 15) })
    const { body } = await req('PATCH', `/calls/${k.id}`, { outcome: 'answered' }); expect(due(t.id)[1]).toBe(true)
    await req('PATCH', `/calls/${k.id}`, body.before); expect(due(t.id)).toEqual([la(15, 15), false])
  })
  it('makes a task when somebody without one wants to be called back, and takes it away with Undo', () => {
    const c = person(), k = said(c, 'call_back', { at: la(10, 16) })
    expect(listTasks({ contactId: c.id })).toMatchObject([{ type: 'call', dueAt: la(10, 16), title: expect.stringMatching(/^Call Maya .* back$/) }])
    setResult(k.id, null); expect(listTasks({ contactId: c.id })).toHaveLength(0)
  })
  it('tells automations after the seconds for Undo, once, and also after a crash in between', async () => {
    const heard = async () => { await eventsSettled(); return events.filter(e => e.type === 'call.result').map(e => e.data.result) }
    undoWindow.ms = 60_000
    const c = person(), k = said(c, 'answered')
    expect([await heard(), resultHeld(k.id)]).toEqual([[], true])
    setResult(k.id, null); releaseResults(); expect(await heard()).toEqual([])
    setResult(k.id, 'meeting_booked'); releaseResults(); releaseResults(); expect(await heard()).toEqual(['meeting_booked'])
    tellResults(); expect(await heard()).toEqual(['meeting_booked'])
    // Killed: what was said is still there, and nobody has heard of it.
    const d = person(), j = said(d, 'answered'), kept = db.select().from(settings).where(eq(settings.key, 'call_effects')).get()!.value
    setResult(j.id, null); setSetting('call_effects', kept); tellResults()
    expect(await heard()).toEqual(['meeting_booked', 'answered'])
  })
  it('counts a machine as nobody, whatever the phone company says, and shows the result in the history', async () => {
    await online()
    const c = person(), sid = fake.call(`client:${(await req('GET', '/token')).body.identity}`, c.phone!, 12, { dialed: c.phone }).sid
    await syncNow()
    const k = db.select().from(calls).where(eq(calls.providerSid, sid)).get()!
    expect(k.status).toBe('completed')
    setResult(k.id, 'no_answer')
    expect(db.select().from(activities).where(eq(activities.contactId, c.id)).all().find(a => a.type === 'call')!.meta).toMatchObject({ result: 'no_answer' })
    expect((await req('GET', `/calls?contactId=${c.id}`)).body).toMatchObject([{ outcome: 'no_answer', status: 'completed' }])
  })
})

describe('your own results', () => {
  const seven = ['Answered', 'No answer', 'Call back', 'Meeting booked', 'Not interested', 'Wrong number', 'Do not call']
  it('starts with the seven, in this order', () => { expect(listResults().map(r => r.name)).toEqual(seven) })
  it('adds, renames, sorts, hides and removes, and old calls keep their name', async () => {
    const quote = (await req('POST', '/results', { name: 'Asked for a quote', then: 'next_day' })).body, c = person(), t = toCall(c.id), k = said(c, quote.id)
    expect(getTask(t.id).dueAt).toBe(la(11, 23, 59))
    expect((await req('POST', '/results', { name: 'answered', then: 'done' })).body.error).toMatch(/already/)
    const all = listResults(), turned = [all.at(-1)!, ...all.slice(0, -1)].map(r => ({ ...r, name: r.own ? 'Wants a quote' : 'Hello', off: r.id === 'meeting_booked' }))
    const { body } = await req('PATCH', '/results', { results: turned })
    expect(body.results.map((r: any) => r.name)).toEqual(['Wants a quote', ...seven])
    expect(body.results.find((r: any) => r.id === 'meeting_booked').off).toBe(true)
    expect((await req('PATCH', '/results', { results: turned.map(r => ({ ...r, off: r.id === 'no_answer' })) })).body.error).toMatch(/always there/)
    await req('PATCH', '/results', { results: turned.slice(1) })
    expect(listResults().find(r => r.id === quote.id)).toMatchObject({ name: 'Wants a quote', gone: true })
    expect(db.select().from(calls).where(eq(calls.id, k.id)).get()!.outcome).toBe(quote.id)
    // The same name again is the same result.
    expect(addResult('wants a quote', 'done').id).toBe(quote.id)
    expect(() => said(person(), 'nonsense')).toThrow(/not on your list/)
  })
})
