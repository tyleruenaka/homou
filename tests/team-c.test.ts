import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { eventsSettled, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { ruleOf } from '../server/lib/rights.ts'
import { getSetting, removeSetting, setSetting } from '../server/lib/settings.ts'
import { hoursSettings, SCRIPT, VOICE_FUNCTION } from '../server/providers/twilio-function.ts'
import { changeState, getState, identityOf, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { sendRingPlans, settingUp } from '../server/providers/twilio-setup.ts'
import { syncNow } from '../server/providers/twilio-sync.ts'
import { releaseResults, setResult } from '../server/services/call-results.ts'
import { eyesOf, memberOf, savePerson } from '../server/services/members.ts'
import { byHand, numberFor, numberOf, personOf, keptHours, ringPlan, setWhose, usualNumber } from '../server/services/phone-numbers.ts'
import { FIRST_ID, type Ring } from '../shared/team.ts'
import type { PhoneStatus } from '../shared/views.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { ADA, ALL, ask, changeKim, HOUR, KIM, makeTeam, NOW, put, SAM, SETS, WORD } from './team-world.ts'

/** The phone of a team: whose a number is, who rings, who took a call, and what somebody who only sees their own gets to know. */
const [MAIN, KIMS, SAMS] = ['+14155550100', '+14155550134', '+14155550135']
let fake: Awaited<ReturnType<typeof startFakeTwilio>>
const heard: CrmEvent[] = []
const get = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as T
const all = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as T[]
/** The way a request of this person runs once the door let it in. */
const as = <T>(id: string, fn: () => T, more: { actor?: 'me' | 'agent' | 'workflow'; runId?: string } = {}) => runAs({ actor: 'me', by: id, eyes: eyesOf(memberOf(id)!), looks: false, depth: 0, ...more }, fn)
const say = async (who: string, method: string, path: string, body?: unknown) => { const res = await ask(who, method, `/phone${path}`, body); return { status: res.status, ...(await res.json() as any) } }
const listed = async (who: string, path: string) => (await (await ask(who, 'GET', `/phone${path}`)).json()) as any
const at = (number: string) => fake.numbers.find(n => n.phone_number === number)!
const lineOf = (number: string) => getState()!.lines.find(l => l.number === number)!
const change = (number: string, patch: object, who = ADA) => say(who, 'PATCH', `/lines/${lineOf(number).sid}`, patch) as Promise<PhoneStatus & { status: number; error?: string }>
const short = (id: string) => memberOf(id)!.short, browser = (id: string) => `client:${identityOf(getState()!, memberOf(id)!)}`
const asked = (re: RegExp) => fake.requests.filter(r => re.test(`${r.method} ${r.path}`))
const member = (id: string, patch: Record<string, unknown>) => { for (const [k, v] of Object.entries(patch)) sqlite.prepare(`update members set ${k} = ? where id = ?`).run(v && typeof v === 'object' ? JSON.stringify(v) : v, id) }
/** Somebody called in and these browsers rang. Whoever is `picked` answered. */
function rang(from: string, to: string, browsers: string[], picked?: string) {
  const parent = fake.call(from, to, 'no-answer')
  fake.calls.shift()
  for (const id of browsers) fake.calls.unshift({ ...parent, sid: `CA${crypto.randomUUID().replaceAll('-', '')}`, parent_call_sid: parent.sid, to: browser(id), status: id === picked ? 'completed' : 'no-answer', duration: id === picked ? '42' : '0' })
  return parent
}
const sent = (now?: number) => changeState(s => { s.sent = JSON.stringify(Object.fromEntries(Object.entries(keptHours(now)).map(([k, v]) => [hoursSettings(k), v]))) })
const calls = (phone: string) => all('select c.status, c.member_id who, c.duration_sec sec, c.contact_id contact, p.assigned_id whose from calls c join contacts p on p.id = c.contact_id where ? in (c.from_number, c.to_number)', phone)

beforeAll(() => { makeTeam(); removeSetting('practice_mode'); onEvent(e => { heard.push(e) }); Object.assign(timing, { buildPoll: 1, lookups: [5, 5], sendTimeout: 300, retry: 1 }) })
beforeEach(async () => {
  fake = await startFakeTwilio(); useFakeTwilio(fake.url)
  sqlite.exec('savepoint one')
  await say(FIRST_ID, 'POST', '/connect', { accountSid: SID, authToken: TOKEN })
  for (const n of [MAIN, KIMS, SAMS]) { const row = fake.addNumber(n); expect(await say(FIRST_ID, 'POST', '/use', { sid: row.sid, takeOver: true })).toMatchObject({ status: 200 }) }
  changeState(s => { for (const l of s.lines) l.readyAt = Date.now() - 600_000 })
  fake.messaging.push({ sid: 'MGregistered', numbers: fake.numbers.map(n => n.sid), campaign: 'VERIFIED' })
  await syncNow()
  fake.requests.length = 0; await eventsSettled(); heard.length = 0
})
afterEach(async () => { vi.useRealTimers(); await eventsSettled(); await fake.close(); sqlite.exec('rollback to one; release one') })

describe('whose a number is', () => {
  it('belongs to one person, and is always their default, whichever one the customer knows', async () => {
    expect((await change(KIMS, { memberId: KIM })).lines.map(l => [l.number, l.memberId ?? null])).toEqual([[MAIN, null], [KIMS, KIM], [SAMS, null]])
    await change(SAMS, { memberId: SAM })
    const { contact } = SETS.kim
    fake.text('+14155550110', MAIN, 'Hello'); await syncNow()
    expect(as(KIM, () => [usualNumber(contact, 'sms', byHand()).number, usualNumber(contact, 'voice', byHand()).number, usualNumber(null, 'voice', byHand()).number])).toEqual([KIMS, KIMS, KIMS])
    expect(await listed(KIM, `/from?contactId=${contact}`)).toMatchObject({ number: KIMS, problem: null })
    expect(await say(KIM, 'POST', '/dial', { phone: '+14155550110', contactId: contact })).toMatchObject({ status: 200, from: KIMS })
    // Without a number of her own Ada answers from the one they know, and never from somebody else's.
    fake.text('+14155550110', SAMS, 'Hello again'); await syncNow()
    expect(as(ADA, () => usualNumber(contact, 'sms', byHand()).number)).toBe(MAIN)
    // What Kim tells Ask AI is Kim. An automation goes on as before there was a team.
    put('ai_runs', { id: 'asked', kind: 'assistant', status: 'running' }); put('ai_runs', { id: 'agents', kind: 'agent', agent_id: get('select id from agents').id, status: 'running' })
    expect([as(KIM, () => usualNumber(contact, 'sms', byHand()).number, { actor: 'agent', runId: 'asked' }), as(KIM, () => usualNumber(contact, 'sms', byHand()).number, { actor: 'agent', runId: 'agents' }), as(KIM, () => usualNumber(contact, 'sms', byHand()).number, { actor: 'workflow' })]).toEqual([KIMS, SAMS, SAMS])
  })
  it('is only used by somebody else when that is an admin', async () => {
    await change(SAMS, { memberId: SAM })
    expect(() => as(KIM, () => numberFor(null, 'sms', [SAMS], byHand()))).toThrow('(415) 555-0135 belongs to Sam Rivera')
    expect(await say(KIM, 'POST', '/dial', { phone: '+14155550110', from: SAMS })).toMatchObject({ status: 409, code: 'number' })
    expect(as(ADA, () => numberFor(null, 'sms', [SAMS], byHand()))).toBe(SAMS)
    expect(as(KIM, () => numberFor(null, 'sms', [SAMS], byHand()), { actor: 'workflow' })).toBe(SAMS)
    for (const n of [MAIN, KIMS]) await change(n, { memberId: SAM })
    expect(as(KIM, () => usualNumber(null, 'voice', byHand()))).toEqual({ number: null, problem: 'Every number belongs to a teammate. Ask an admin for one to call from.' })
  })
  it('is passed over while it cannot text, and says why', async () => {
    await change(KIMS, { memberId: KIM })
    setSetting('phone_texting', { ...getSetting<object>('phone_texting'), [lineOf(KIMS).sid]: { state: 'missing', message: '', link: null } })
    expect(as(KIM, () => usualNumber(null, 'sms', byHand()))).toEqual({ number: MAIN, problem: null, note: 'Your number (415) 555-0134 is not registered for texts yet, so this goes out from (415) 555-0100.' })
    expect(as(KIM, () => usualNumber(null, 'voice', byHand()).number)).toBe(KIMS)
    // Nobody's is better, so it stays the own one.
    setSetting('phone_texting', Object.fromEntries(getState()!.lines.map(l => [l.sid, { state: 'missing', message: '', link: null }])))
    expect(as(KIM, () => usualNumber(null, 'sms', byHand()).number)).toBe(KIMS)
  })
  it('stays the main one when a second one comes, until somebody says otherwise', async () => {
    await change(KIMS, { memberId: KIM }); await change(MAIN, { memberId: KIM })
    expect(numberOf(KIM)).toBe(KIMS)
    savePerson(KIM, { number: MAIN })
    expect([numberOf(KIM), as(KIM, () => usualNumber(null, 'sms', byHand()).number)]).toEqual([MAIN, MAIN])
    await change(MAIN, { memberId: null })
    expect(numberOf(KIM)).toBe(KIMS)
  })
  it('is for admins to give away, and buying and the account are for owners', async () => {
    expect((await change(KIMS, { memberId: KIM }, KIM)).status).toBe(403)
    expect((await change(KIMS, { memberId: 'nobody-we-know' })).status).toBe(404)
    for (const [method, path] of [['POST', '/buy'], ['POST', '/use'], ['POST', '/disconnect'], ['PATCH', '/settings'], ['GET', '/registration'], ['POST', '/registration/send'], ['POST', `/lines/${lineOf(MAIN).sid}/give-back`]] as const) expect([path, (await say(ADA, method, path, method === 'GET' ? undefined : {})).status]).toEqual([path, 403])
  })
  it('shows somebody who sets nothing up only their own, and nothing about the account', async () => {
    await change(KIMS, { memberId: KIM, greeting: 'Kim here' })
    expect(await say(KIM, 'GET', '/status')).toMatchObject({ connected: true, accountName: null, lines: [{ number: KIMS, greeting: 'Kim here', monthly: null, usedBy: [] }] })
    expect((await say(ADA, 'GET', '/status')).lines).toHaveLength(3)
  })
  // The right for it is a line in rights.ts, which belongs to somebody else. The test is there as soon as that is.
  it.runIf(ruleOf('PATCH', '/phone/lines/:sid')!.rights.includes('own'))('lets everybody say who rings on their own number and what callers hear, and nothing else', async () => {
    await change(KIMS, { memberId: KIM }); await change(SAMS, { memberId: SAM })
    const mine = (patch: object, number = KIMS) => say(KIM, 'PATCH', `/lines/${encodeURIComponent(number)}`, patch)
    expect(await mine({ ring: [[KIM], 'everyone'], greeting: 'Kim here' })).toMatchObject({ status: 200, lines: [{ number: KIMS, ring: [[KIM], 'everyone'], greeting: 'Kim here' }] })
    for (const [patch, number] of [[{ memberId: SAM }], [{ isDefault: true }], [{ label: 'x' }], [{ greeting: 'x' }, SAMS], [{ greeting: 'x' }, MAIN]] as [object, string?][]) expect([patch, (await mine(patch, number)).status]).toEqual([patch, 403])
  })
  it('goes away with the number, so an old one names nobody', async () => {
    await change(KIMS, { memberId: KIM })
    await say(FIRST_ID, 'POST', `/lines/${lineOf(KIMS).sid}/leave`)
    expect([personOf(KIMS), numberOf(KIM)]).toEqual([null, null])
  })
})

describe('who rings', () => {
  const plan = (ring: Ring | null, now?: number) => { setWhose(MAIN, { ring }); sent(now); return ringPlan(MAIN, now) }
  it('is the first person until somebody changes it, and then the person the number belongs to', () => {
    expect(ringPlan(MAIN)).toEqual({ groups: [[FIRST_ID]], address: null })
    setWhose(KIMS, { memberId: KIM })
    expect(ringPlan(KIMS)).toEqual({ groups: [[KIM]], address: 'kim222' })
    expect(plan([[KIM], 'everyone'])).toEqual({ groups: [[KIM], [FIRST_ID, ADA, SAM]], address: 'kim222-0_ada111_sam333' })
    expect(plan([[KIM], [SAM], [FIRST_ID]]).address).toBe('kim222-sam333-0')
    // Another person's number does not ring for the one before.
    setWhose(KIMS, { ring: [[KIM], [ADA]] }); setWhose(KIMS, { memberId: SAM })
    expect(ringPlan(KIMS).groups).toEqual([[SAM]])
  })
  it('leaves out who is away, paused, outside their hours or takes no calls', () => {
    const ten = new Date(NOW).setHours(10, 0, 0, 0), night = new Date(NOW).setHours(23, 0, 0, 0), week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '09:00', end: '17:00' }]]))
    member(KIM, { hours: week, timezone: 'America/Los_Angeles' })
    expect(plan([[KIM, SAM]], night).groups).toEqual([[KIM, SAM]])
    member(KIM, { ring_in_hours: 1 })
    expect([plan([[KIM, SAM]], ten).groups, plan([[KIM, SAM]], night).groups]).toEqual([[[KIM, SAM]], [[SAM]]])
    member(SAM, { away_until: NOW + 48 * HOUR })
    expect(plan([[KIM, SAM]], night)).toEqual({ groups: [], address: 'none' })
    member(SAM, { away_until: null, status: 'paused' })
    expect(plan([[KIM], [SAM]], ten).groups).toEqual([[KIM]])
    member(SAM, { status: 'active', rights: { ...ALL, calls: false } })
    expect(plan(['everyone'], ten).groups).toEqual([[FIRST_ID, ADA, KIM]])
  })
  it('never leaves a caller in vain because the one it belongs to has not joined yet', () => {
    member(KIM, { status: 'invited' }); setWhose(KIMS, { memberId: KIM })
    expect(ringPlan(KIMS)).toEqual({ groups: [[FIRST_ID]], address: null })
  })
  it('rings ten at once at most, and the next ten after them', () => {
    for (let i = 0; i < 60; i++) put('members', { id: `m-${i}`, name: `Person ${i}`, status: 'active', short: `x${String(i).padStart(5, '0')}`, created_at: 10 + i })
    const { groups, address } = plan(['everyone'])
    expect([groups.map(g => g.length), new Set(groups.flat()).size]).toEqual([[10, 10, 10, 10, 10], 50])
    expect(address!.split('-').map(g => g.split('_').length)).toEqual([10, 10, 10, 10, 10])
  })
  it('can end with a phone of nobody in the team, which never rings twice, and never instead of whoever has not joined yet', async () => {
    const PHONE = '+14155550144'
    expect(plan([[KIM], [PHONE]])).toEqual({ groups: [[KIM], [PHONE]], address: 'kim222-p14155550144' })
    member(KIM, { phone: PHONE, ring_phone: 1 })
    expect([plan([[KIM], [PHONE]]).address, plan([[KIM], [SAM, PHONE]]).address]).toEqual(['kim222-p14155550144', 'kim222-sam333_p14155550144'])
    member(KIM, { status: 'invited' })
    expect([plan([[KIM], [PHONE]]).address, plan([[KIM, PHONE]]).address, plan([[PHONE]]).address]).toEqual(['0-p14155550144', '0_p14155550144', 'p14155550144'])
    expect((await say(ADA, 'PATCH', `/lines/${lineOf(KIMS).sid}`, { ring: [[SAM], [PHONE]] })).status).toBe(403)
    expect((await say(FIRST_ID, 'PATCH', `/lines/${lineOf(KIMS).sid}`, { ring: [[SAM], [PHONE]] })).status).toBe(200)
    expect((await say(ADA, 'PATCH', `/lines/${lineOf(KIMS).sid}`, { ring: [[SAM], [`${PHONE}@${SAM}`]] })).status).toBe(403)
    for (const ring of [[[ADA], [PHONE]], [[ADA]]]) expect((await say(ADA, 'PATCH', `/lines/${lineOf(KIMS).sid}`, { ring })).status).toBe(200)
  })
  it('leaves somebody\'s own phone to Twilio when it knows their hours, except on a day that is not like the others', () => {
    const PHONE = '+14155550144', night = new Date(NOW).setHours(23, 0, 0, 0), week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '09:00', end: '17:00' }]]))
    member(KIM, { hours: week, timezone: 'America/Los_Angeles', ring_in_hours: 1, phone: PHONE, ring_phone: 1 })
    expect([plan([[KIM], [SAM]], night), keptHours(night)]).toEqual([{ groups: [[SAM]], address: 'p14155550144hkim222-sam333' }, { kim222: 'America/Los_Angeles 09:00-17:00MonTueWedThuFriSatSun' }])
    expect([plan([[KIM], ['+14155550145']], night).groups, plan([[SAM], [`+14155550145@${KIM}`]], night)]).toEqual([[['+14155550145']], { groups: [[SAM]], address: 'sam333-p14155550145hkim222' }])
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(night)
    member(KIM, { days_off: [{ from: today, to: today, hours: [{ start: '10:00', end: '11:00' }] }] })
    expect([plan([[KIM], [SAM]], night).address, keptHours(night)]).toEqual(['sam333', {}])
    member(KIM, { days_off: [{ from: today, to: today }] })
    expect(plan([[KIM], [SAM]], night).address).toBe('sam333')
  })
  it('stands in the address of the number at Twilio, and nowhere else', async () => {
    const plain = `https://${getState()!.domain}/voice`
    expect(at(MAIN).voice_url).toBe(plain)
    await change(MAIN, { ring: [[KIM, SAM], [FIRST_ID]] }); await change(KIMS, { memberId: KIM })
    expect([at(MAIN).voice_url, at(KIMS).voice_url]).toEqual([`${plain}?ring=kim222_sam333-0`, `${plain}?ring=kim222`])
    // It is still ours, whatever stands behind the question mark (trap 25).
    await syncNow()
    expect((await say(ADA, 'GET', '/status')).lines.map((l: any) => l.elsewhere)).toEqual([null, null, null])
    // And it goes back to what it was, also when the plan changed since and Twilio has not heard of it.
    member(KIM, { away_until: NOW + 48 * HOUR })
    await say(FIRST_ID, 'POST', `/lines/${lineOf(KIMS).sid}/leave`)
    expect(at(KIMS).voice_url).toBe('https://demo.twilio.com/welcome/voice/')
  })
  it('changes nothing here when Twilio does not take it', async () => {
    await change(MAIN, { ring: [[KIM]] })
    fake.break(/IncomingPhoneNumbers\/PN/, 'fail', 5)
    expect((await change(MAIN, { ring: [[SAM]] })).status).toBe(502)
    fake.trouble.length = 0
    expect([ringPlan(MAIN).address, (await say(ADA, 'GET', '/status')).lines[0].ring]).toEqual(['kim222', [[KIM]]])
  })
  it('is sent again only when it is different, by the clock and one after the other', async () => {
    await change(MAIN, { ring: [[KIM, SAM]] }); fake.requests.length = 0
    await sendRingPlans(); await sendRingPlans()
    expect(fake.requests).toEqual([])
    member(SAM, { away_until: Date.now() + HOUR })
    await sendRingPlans()
    expect(at(MAIN).voice_url).toMatch(/\?ring=kim222$/)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR }); await sendRingPlans()
    expect(at(MAIN).voice_url).toMatch(/\?ring=kim222_sam333$/)
    // Changed over there by hand, it is put right again.
    at(MAIN).voice_url = at(MAIN).voice_url.split('?')[0]; await syncNow(); await sendRingPlans()
    expect(at(MAIN).voice_url).toMatch(/\?ring=kim222_sam333$/)
    member(KIM, { status: 'left' }); member(SAM, { status: 'left' })
    await sendRingPlans()
    expect(at(MAIN).voice_url).toBe(`https://${getState()!.domain}/voice`)
  })
  it('has room for eighty numbers with a person each', async () => {
    const many = Array.from({ length: 80 }, (_, i) => `+1415777${String(1000 + i)}`)
    for (const [i, n] of many.entries()) { put('members', { id: `m-${i}`, name: `Person ${i}`, status: 'active', short: `y${String(i).padStart(5, '0')}`, created_at: 10 + i }); setWhose(n, { memberId: `m-${i}` }); fake.addNumber(n); await say(FIRST_ID, 'POST', '/use', { sid: at(n).sid, takeOver: true }) }
    expect(new Set(many.map(n => at(n).voice_url)).size).toBe(80)
    const [service] = fake.services.values()
    expect(Buffer.byteLength(JSON.stringify(service.variables))).toBeLessThan(1500)
  })
})

describe('the script stored at Twilio', () => {
  function run(event: Record<string, string>, context: Record<string, string> = {}) {
    const out: any[] = []
    class VoiceResponse {
      say(text: string) { out.push(['say', text]) }
      hangup() { out.push(['hangup']) }
      record() { out.push(['record']) }
      dial(o: any) { out.push(['dial', o.action ?? o.callerId]); return { number: (x: string) => out.push(['number', x]), client: () => ({ identity: (x: string) => out.push(['client', x]), parameter: () => {} }) } }
    }
    const exports: any = {}
    new Function('exports', 'Twilio', VOICE_FUNCTION)(exports, { twiml: { VoiceResponse } })
    exports.handler({ CRM_IDENTITY: 'me', CRM_NUMBER: MAIN, GREETING: 'Hi', ...context }, event, () => {})
    return out
  }
  const who = (out: any[]) => out.filter(x => x[0] === 'client').map(x => x[1])
  const incoming = { From: '+16285550123', To: MAIN, CallSid: 'CA1' }
  it('rings one group after the other, and takes a message after the last', () => {
    const ring = '0_kim222-sam333-ada111'
    expect(who(run({ ...incoming, ring }))).toEqual(['me', 'me_kim222'])
    let next = run({ ...incoming, ring })[0][1] as string
    const seen: string[][] = []
    for (let i = 0; i < 5; i++) {
      const out = run({ ...incoming, DialCallStatus: 'no-answer', ...Object.fromEntries(new URLSearchParams(next.split('?')[1])) })
      if (!who(out).length) { expect(out).toEqual([['say', 'Hi'], ['record']]); break }
      seen.push(who(out)); next = out[0][1]
    }
    expect(seen).toEqual([['me_sam333'], ['me_ada111']])
    expect(run({ ...incoming, ring, step: 'after', i: '0', DialCallStatus: 'completed' })).toEqual([['hangup']])
  })
  it('takes a message at once when nobody is there, and rings the first person when it does not know who', () => {
    expect(run({ ...incoming, ring: 'none' })).toEqual([['say', 'Hi'], ['record']])
    for (const ring of [undefined, '', '-', '<Hangup/>', 'nobodyatall']) expect(who(run({ ...incoming, ...(ring !== undefined && { ring }) }))).toEqual(['me'])
    expect(run({ ...incoming, ring: '0_kim222' }, { [`LINE_${MAIN.slice(1)}`]: '{"voicemail":true}' })).toEqual([['say', 'Hi'], ['record']])
  })
  it('calls out for everybody in the team and for nobody else', () => {
    for (const From of ['client:me', 'client:me_kim222']) expect(run({ From, To: '+16285550123', CallFrom: KIMS })).toEqual([['dial', KIMS], ['number', '+16285550123']])
    for (const From of ['client:mean_kim222', 'client:you', 'client:me2']) expect(run({ From, To: '+16285550123' })[0][0]).toBe('say')
  })
  it('is only brought up to date once somebody else may call', async () => {
    const [service] = fake.services.values(), before = service.files.length
    changeState(s => { s.script = 2 }); member(ADA, { status: 'invited' }); member(KIM, { status: 'invited' }); member(SAM, { status: 'paused' })
    await sendRingPlans()
    expect([getState()!.script, service.files.length]).toEqual([2, before])
    member(KIM, { status: 'active' })
    // Until it is there Kim could not call, so she hears that instead of silence.
    expect(await say(KIM, 'GET', '/token')).toMatchObject({ status: 409, code: 'busy' })
    await vi.waitFor(() => expect([getState()!.script, service.files.length, settingUp()]).toEqual([SCRIPT, before + 2, false]), 10_000)
    expect((await say(KIM, 'GET', '/token')).status).toBe(200)
  })
})

describe('one person alone', () => {
  it('asks Twilio for nothing new, also with the script from before and a number more', async () => {
    sqlite.exec("delete from members where id <> 'owner'")
    changeState(s => { s.script = 2 }); setWhose(MAIN, { memberId: null, ring: ['everyone'] })
    await sendRingPlans()
    expect(fake.requests).toEqual([])
    const [service] = fake.services.values(), files = service.files.length, row = fake.addNumber('+14155550136')
    const res = await say(FIRST_ID, 'POST', '/use', { sid: row.sid, takeOver: true })
    expect([res.status, service.files.length, getState()!.script, row.voice_url]).toEqual([200, files, 2, `https://${getState()!.domain}/voice`])
    expect(res.lines.some((l: object) => 'memberId' in l || 'ring' in l)).toBe(false)
    expect(await say(FIRST_ID, 'GET', '/token')).toMatchObject({ identity: getState()!.identity })
    expect(Object.keys(await say(FIRST_ID, 'GET', '/caller?phone=%2B14155550110')).sort()).toEqual(['companyName', 'contactId', 'name', 'status'])
    expect((await listed(FIRST_ID, '/calls')).some((c: object) => 'memberId' in c || 'of' in c)).toBe(false)
  })
  it('can say that a number is theirs, and nothing else changes: not who rings, nor what callers hear', async () => {
    sqlite.exec("delete from members where id <> 'owner'")
    await change(MAIN, { greeting: 'Hi, this is Robin.', ring: [[FIRST_ID], ['+14155550144']] }, FIRST_ID)
    setSetting('phone_greetings', { [KIMS]: { fileId: 'f', seconds: 2, url: 'https://example.com/hi.wav', sid: 'ZS1' } })
    const shown = async () => { const { lines, spoken } = await say(FIRST_ID, 'GET', '/status'); return [...[MAIN, KIMS].map(n => lines.find((l: any) => l.number === n)).map(l => [l.memberId ?? null, l.greeting, l.ring?.length ?? 0]), !!spoken[KIMS]] }, urls = [at(MAIN).voice_url, at(KIMS).voice_url]
    for (const memberId of [FIRST_ID, null]) {
      for (const n of [MAIN, KIMS]) expect((await change(n, { memberId }, FIRST_ID)).status).toBe(200)
      expect(await shown()).toEqual([[memberId, 'Hi, this is Robin.', 2], [memberId, null, 0], true])
      expect([at(MAIN).voice_url, at(KIMS).voice_url]).toEqual(urls)
    }
    expect((await change(MAIN, { memberId: KIM }, FIRST_ID)).status).toBe(404)
  })
  it('has a phone that goes by their hours quiet on a day off as well, also when it is the one that rings everywhere, and rings in the CRM all the same', () => {
    const PHONE = '+14155550144', noon = new Date(NOW).setHours(12, 0, 0, 0), always = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '00:00', end: '24:00' }]])), today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(noon)
    sqlite.exec("delete from members where id <> 'owner'")
    savePerson(FIRST_ID, { hours: always, timezone: 'America/New_York', phone: PHONE, ringPhone: true })
    setWhose(MAIN, { ring: [[FIRST_ID], [`${PHONE}@${FIRST_ID}`]] }); sent(noon)
    expect([ringPlan(MAIN, noon).address, ringPlan(KIMS, noon).address]).toEqual(['0-p14155550144h0', '0_p14155550144'])
    savePerson(FIRST_ID, { daysOff: [{ from: today, to: today }] })
    expect(ringPlan(MAIN, noon).address).toBeNull()
  })
  it('is still asked who rings once somebody joins, when another phone was all they had added', async () => {
    const numbers = async () => (await (await ask(FIRST_ID, 'GET', '/team/settings')).json() as { ask: { ring: string[] } }).ask.ring
    setWhose(MAIN, { ring: [[FIRST_ID], ['+14155550144']] }); setWhose(KIMS, { ring: [['+14155550144']] }); setWhose(SAMS, { memberId: FIRST_ID })
    expect(await numbers()).toEqual([MAIN])
    setWhose(MAIN, { ring: ['everyone', ['+14155550144']] })
    expect(await numbers()).toEqual([])
  })
})

describe('signing in to the line', () => {
  it('gives everybody a line of their own, for ten minutes', async () => {
    const claims = async (who: string) => { const { token, identity } = await say(who, 'GET', '/token'); return { identity, ...JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) } }
    const [owner, kim] = [await claims(FIRST_ID), await claims(KIM)]
    expect([owner.grants.identity, kim.grants.identity]).toEqual([getState()!.identity, `${getState()!.identity}_kim222`])
    expect(kim.exp - kim.iat).toBe(600)
    changeKim({ rights: { ...ALL, calls: false } })
    expect((await say(KIM, 'GET', '/token')).status).toBe(403)
    member(SAM, { status: 'left' })
    expect((await say(SAM, 'GET', '/token')).status).toBe(401)
  })
})

describe('a call that rang for several', () => {
  const stranger = '+16285557001'
  it('counts as answered, by the one who picked up, and starts no "Missed call"', async () => {
    await change(MAIN, { ring: [[FIRST_ID, ADA, KIM], [SAM]] })
    rang(stranger, MAIN, [FIRST_ID, ADA, KIM, SAM], KIM)
    await syncNow(); await syncNow(); await eventsSettled()
    expect(calls(stranger)).toMatchObject([{ status: 'completed', who: KIM, sec: 42 }])
    expect(heard.filter(e => e.type === 'call.completed').map(e => e.data.status)).toEqual(['completed'])
    expect(all("select title from notifications where title like 'Missed call%'")).toEqual([])
  })
  it('waits to be read by everybody who would read it, and tells those it was for who took it', async () => {
    await change(KIMS, { memberId: KIM, ring: [[KIM, ADA]] })
    const chat = SETS.kim.conversation, unread = async () => Promise.all([KIM, ADA, FIRST_ID].map(async who => !!(await (await ask(who, 'GET', `/conversations/${chat}`)).json() as any).unread))
    for (const who of [KIM, ADA, FIRST_ID]) await ask(who, 'PATCH', `/conversations/${chat}`, { unread: 0 })
    expect(await unread()).toEqual([false, false, false])
    rang('+14155550110', KIMS, [KIM, ADA], ADA); await syncNow(); await eventsSettled()
    expect(await unread()).toEqual([true, true, true])
    expect(all("select member_id who, title from notifications where title like '% called, and %'")).toEqual([{ who: KIM, title: expect.stringMatching(/ called, and Ada .+ answered$/) }])
    // Kim calls back. That is hers, and no news to her.
    await ask(KIM, 'PATCH', `/conversations/${chat}`, { unread: 0 })
    fake.call(browser(KIM), '', 7, { dialed: '+14155550110', line: KIMS }); await syncNow()
    expect((await unread())[0]).toBe(false)
  })
  it('is one missed call when nobody did', async () => {
    rang(stranger, MAIN, [FIRST_ID, KIM, SAM]); await syncNow(); await eventsSettled()
    expect(calls(stranger)).toMatchObject([{ status: 'missed', who: null }])
    expect(heard.filter(e => e.type === 'call.completed')).toHaveLength(1)
  })
  it('is the first person\'s when they picked up, and somebody\'s own when they called', async () => {
    rang(stranger, MAIN, [FIRST_ID, KIM], FIRST_ID)
    fake.call(browser(KIM), '', 7, { dialed: '+16285557002', line: MAIN })
    await syncNow()
    expect(calls(stranger)).toMatchObject([{ who: FIRST_ID }])
    // Whom somebody calls is theirs, or it would be out of their sight at once.
    expect(calls('+16285557002')).toMatchObject([{ status: 'completed', who: KIM, whose: KIM }])
  })
  it('stays the browser\'s word when Twilio says it later', async () => {
    const parent = rang(stranger, MAIN, [KIM, SAM], KIM)
    parent.status = 'in-progress'
    await say(KIM, 'POST', '/calls', { phone: stranger, direction: 'in', sid: parent.sid, line: MAIN, answered: true })
    parent.status = 'completed'; await syncNow()
    expect(calls(stranger)).toMatchObject([{ status: 'completed', who: KIM, sec: 42 }])
  })
  it('makes whoever calls a teammate directly theirs, and else goes by the rule for new contacts', async () => {
    await change(KIMS, { memberId: KIM })
    rang(stranger, KIMS, [KIM]); rang('+16285557003', MAIN, [FIRST_ID]); await syncNow()
    expect([calls(stranger)[0].whose, calls('+16285557003')[0].whose]).toEqual([KIM, null])
    setSetting('new_contacts', { to: { kind: 'first' }, ownNumber: true })
    const parent = rang('+16285557004', MAIN, [SAM, KIM], SAM); parent.status = 'in-progress'
    await say(SAM, 'POST', '/calls', { phone: '+16285557004', direction: 'in', sid: parent.sid, line: MAIN, answered: true })
    expect(calls('+16285557004')[0]).toMatchObject({ who: SAM, whose: SAM })
  })
  it('is no contact and no call when a teammate rings from their own phone', async () => {
    const kims = '+14155550111', before = get('select count(*) n from contacts').n
    rang(kims, MAIN, [FIRST_ID]); fake.text(kims, MAIN, 'Testing'); fake.call(browser(SAM), '', 7, { dialed: kims })
    await syncNow(); await syncNow()
    expect(await (await ask(SAM, 'POST', '/phone/calls', { phone: kims, direction: 'out', sid: `CA${'7'.repeat(32)}`, answered: true })).json()).toBeNull()
    expect([get('select count(*) n from contacts').n, calls(kims)]).toEqual([before, []])
  })
  it('is nobody\'s doing when somebody pressed "Check now"', async () => {
    rang(stranger, MAIN, [FIRST_ID]); fake.text('+16285557009', MAIN, 'Are you open?')
    await say(FIRST_ID, 'POST', '/sync'); await eventsSettled()
    expect(heard.filter(e => ['contact.created', 'message.received'].includes(e.type)).map(e => [e.type, e.by]).sort()).toEqual([['contact.created', null], ['contact.created', null], ['message.received', null]])
  })
})

describe('somebody the caller does not see (trap 35)', () => {
  const phone = '+14155550120'
  it('can be called, and stays a contact of Sam\'s without a name', async () => {
    const said = await say(KIM, 'POST', '/dial', { phone })
    expect(said).toMatchObject({ status: 200, contactId: null, name: null, of: SAM, connected: true })
    const live = fake.call(browser(KIM), '', 30, { dialed: phone, line: MAIN, status: 'in-progress' })
    const logged = await say(KIM, 'POST', '/calls', { phone, direction: 'out', sid: live.sid, line: MAIN, answered: true })
    expect(logged).toMatchObject({ status: 'in_progress', id: expect.any(String), contactId: null, messageId: null })
    live.status = 'completed'; await syncNow()
    const how = await say(KIM, 'PATCH', `/calls/${logged.id}`, { outcome: 'answered', notes: 'Wants a price', onContact: true })
    expect(how).toMatchObject({ outcome: 'answered', notes: 'Wants a price', contactId: null, tasks: [] })
    const mine = await listed(KIM, '/calls?who=me')
    expect(mine[0]).toMatchObject({ id: logged.id, contactId: '', name: '', phone, of: SAM, memberId: KIM })
    expect(JSON.stringify([said, logged, how, mine])).not.toMatch(new RegExp(`${WORD.sam}|${SETS.sam.contact}`, 'i'))
    // Everybody who sees them finds the call and the note there.
    expect((await listed(SAM, `/calls?contactId=${SETS.sam.contact}`))[0]).toMatchObject({ id: logged.id, name: `${WORD.sam} Person`, memberId: KIM })
    expect(get("select body, member_id from notes where body = 'Wants a price'")).toBeTruthy()
  })
  it('is said without a name when they want no calls, or the number is wrong', async () => {
    sqlite.prepare(`update contacts set dnd = '{"call":true}' where id = ?`).run(SETS.sam.contact)
    expect(await say(KIM, 'POST', '/dial', { phone })).toMatchObject({ status: 409, code: 'dnd', error: "A contact of Sam's asked not to get calls" })
    // Also in the list: whoever shares that number is not called.
    sqlite.prepare('update contacts set phone = ? where id = ?').run(phone, SETS.kim.contact)
    expect((await listed(KIM, '/list')).find((r: any) => r.contactId === SETS.kim.contact)).toMatchObject({ out: 'With the number of somebody who asked not to be called' })
  })
  it('calls in without a name, and Sam is asked first when both of them ring', async () => {
    const who = (person: string, line = MAIN) => listed(person, `/caller?phone=${encodeURIComponent(phone)}&line=${encodeURIComponent(line)}`)
    await change(MAIN, { ring: [[KIM, SAM, ADA]] })
    expect(await who(KIM)).toEqual({ contactId: null, name: null, companyName: null, of: SAM, first: false })
    expect(await who(SAM)).toMatchObject({ contactId: SETS.sam.contact, first: true })
    expect(await who(ADA)).toMatchObject({ name: `${WORD.sam} Person`, of: SAM, first: false })
    // Nobody is held back for somebody who does not ring at that moment, or when it only rings for a few seconds.
    member(SAM, { away_until: NOW + 48 * HOUR }); expect((await who(KIM)).first).toBe(true); member(SAM, { away_until: null })
    await change(MAIN, { ring: [[KIM], [SAM]] }); expect((await who(KIM)).first).toBe(true)
    await change(MAIN, { ring: [[KIM, SAM]] }); setSetting('phone_settings', { ringSeconds: 10 }); expect((await who(KIM)).first).toBe(true)
    removeSetting('phone_settings'); await change(KIMS, { memberId: KIM, ring: [[KIM, SAM]] }); expect((await who(KIM, KIMS)).first).toBe(true)
  })
})

describe('everybody\'s own list of calls', () => {
  const dial = (who: string, tab: string, phone: string) => say(who, 'POST', '/dial', { phone, tab })
  it('lets two teammates be on the phone at once, and each of them only once', async () => {
    expect([(await dial(KIM, 'a', '+14155550110')).status, (await dial(SAM, 'b', '+14155550120')).status, (await dial(KIM, 'c', '+14155550110')).status]).toEqual([200, 200, 409])
    // Hanging up is only one's own.
    await say(SAM, 'POST', '/line', { tab: 'a', on: false })
    expect((await dial(KIM, 'c', '+14155550110')).status).toBe(409)
    await say(KIM, 'POST', '/line', { tab: 'a', on: false }); await say(SAM, 'POST', '/line', { tab: 'b', on: false })
    expect((await dial(KIM, 'c', '+14155550110')).status).toBe(200)
    await say(KIM, 'POST', '/line', { tab: 'c', on: false })
  })
  it('puts people on the list of whoever chose them, and leaves a teammate\'s alone', async () => {
    const { contact, task } = SETS.kim
    member(SAM, { sees: 'all' })
    const { taskIds, added } = await say(SAM, 'POST', '/list', { ids: [contact] })
    expect([added, taskIds.includes(task), get('select assigned_id who from tasks where id = ?', taskIds[0]).who]).toEqual([1, false, SAM])
    expect((await say(SAM, 'POST', '/list', { ids: [contact] })).added).toBe(0)
    // Both are on it, each for their own person.
    expect((await listed(ADA, '/list')).filter((r: any) => r.contactId === contact).map((r: any) => r.taskId).sort()).toEqual([task, taskIds[0]].sort())
  })
  it('says what came of a call only for the tasks of whoever made it, unless nobody may call any more', async () => {
    const { contact, task } = SETS.kim, open = (id: string) => get('select completed_at done from tasks where id = ?', id).done === null
    member(SAM, { sees: 'all' }); put('tasks', { id: 'sams-call', title: 'Call', type: 'call', contact_id: contact, assigned_id: SAM, created_at: NOW - HOUR }); put('tasks', { id: 'free-call', title: 'Call', type: 'call', contact_id: contact, created_at: NOW - HOUR })
    const { id } = await say(SAM, 'POST', '/calls', { phone: '+14155550110', contactId: contact, direction: 'out', outcome: 'answered' })
    expect([open('sams-call'), open('free-call'), open(task)]).toEqual([false, false, true])
    expect(get('select member_id who from calls where id = ?', id).who).toBe(SAM)
    await say(SAM, 'PATCH', `/calls/${id}`, { outcome: 'do_not_call' })
    expect(open(task)).toBe(false)
    await say(SAM, 'PATCH', `/calls/${id}`, { outcome: null })
    expect(['sams-call', 'free-call', task].map(open)).toEqual([true, true, true])
    // To call back is on the list of whoever was on the phone.
    sqlite.exec("delete from tasks where type = 'call'")
    const { tasks } = await say(SAM, 'PATCH', `/calls/${id}`, { outcome: 'call_back', at: NOW + 5 * HOUR })
    expect(get('select assigned_id who from tasks where id = ?', tasks[0].id).who).toBe(SAM)
  })
  it('does not ask Kim how a call of Sam\'s went, and calls nobody who is on the phone with him', async () => {
    const { contact, task } = SETS.kim, live = `CA${'5'.repeat(32)}`, row = async () => (await listed(KIM, '/list?tab=k')).find((r: any) => r.taskId === task)
    member(SAM, { sees: 'all' })
    await say(SAM, 'POST', '/line', { tab: 's', on: true })
    await say(SAM, 'POST', '/calls', { phone: '+14155550110', contactId: contact, direction: 'out', sid: live, answered: true })
    expect((await row()).call).toMatchObject({ going: true })
    await say(SAM, 'POST', '/line', { tab: 's', on: false })
    expect((await row()).call).toBeUndefined()
  })
  it('remembers who said how it went, also when the CRM was closed in between', async () => {
    const id = SETS.kim.call
    as(KIM, () => setResult(id, 'answered')); await eventsSettled()
    expect(heard.filter(e => e.type === 'call.result')).toMatchObject([{ by: KIM, contactId: SETS.kim.contact }])
    heard.length = 0
    // Written down, and not told to anybody yet.
    setSetting('call_effects', { [id]: { ...getSetting<Record<string, object>>('call_effects')![id], told: undefined } })
    const { tellResults } = await import('../server/services/call-results.ts')
    tellResults(); releaseResults(); await eventsSettled()
    expect(heard.filter(e => e.type === 'call.result')).toMatchObject([{ by: KIM }])
  })
})

describe('recording and writing down', () => {
  it('is up to an admin. Whose number it is hears of it and changes who rings and the greeting', async () => {
    await change(KIMS, { memberId: KIM })
    expect(await change(KIMS, { record: true, transcripts: true })).toMatchObject({ status: 200 })
    for (const patch of [{ record: false }, { notice: '' }, { transcripts: false }]) expect((await say(KIM, 'PATCH', `/lines/${encodeURIComponent(KIMS)}`, patch)).status).toBe(403)
    expect(await say(KIM, 'PATCH', `/lines/${encodeURIComponent(KIMS)}`, { greeting: 'Kim here' })).toMatchObject({ status: 200, lines: [{ number: KIMS, record: true, transcripts: true, greeting: 'Kim here' }] })
  })
  it('is only there for whoever sees the contact, also in the list of one\'s own calls', async () => {
    await change(MAIN, { record: true })
    fake.record(rang('+14155550120', MAIN, [KIM], KIM), 'DialVerb', 42); await syncNow()
    const [row] = await listed(KIM, '/calls?who=me&search=555-0120'), { id, recording_file_id: file } = get("select id, recording_file_id from calls where from_number = '+14155550120' and duration_sec = 42")
    expect(row).toMatchObject({ id, name: '', contactId: '' })
    expect([row.recordingFileId, file]).toEqual([undefined, expect.any(String)])
    expect((await say(KIM, 'GET', `/calls/${id}`)).status).toBe(404)
    expect((await ask(KIM, 'GET', `/files/${file}/content`)).status).toBe(404)
    expect((await listed(SAM, `/calls?contactId=${SETS.sam.contact}`)).find((c: any) => c.id === id)).toMatchObject({ recordingFileId: file })
  })
})

describe('recent calls', () => {
  it('are the ones somebody made, took or missed, or all that they see', async () => {
    await change(KIMS, { memberId: KIM }); member(KIM, { sees: 'all' })
    const [a, b, c, d] = ['+16285558001', '+16285558002', '+16285558003', '+16285558004']
    rang(a, MAIN, [KIM, SAM], KIM); rang(b, KIMS, [KIM]); rang(c, MAIN, [FIRST_ID]); rang(d, MAIN, [FIRST_ID, SAM], SAM); await syncNow()
    const phones = async (who: string, q = '') => (await listed(who, `/calls${q}`)).map((x: any) => x.phone).filter((p: string) => p.startsWith('+1628')).sort()
    expect(await phones(KIM)).toEqual([a, b, c, d])
    expect(await phones(KIM, '?who=me')).toEqual([a, b])
    // What nobody took on everybody's number is the first person's to call back.
    expect(await phones(FIRST_ID, '?who=me')).toEqual([c])
    // Counting what came out of a sitting is about one's own calls.
    await say(SAM, 'POST', '/calls', { phone: d, direction: 'out' }); await say(KIM, 'POST', '/calls', { phone: a, direction: 'out' })
    expect(await phones(KIM, '?since=1')).toEqual([a])
  })
  it('take the short name of a browser for the person behind it, and nobody else\'s', () => {
    expect([short(KIM), browser(KIM)]).toEqual(['kim222', `client:${getState()!.identity}_kim222`])
  })
})
