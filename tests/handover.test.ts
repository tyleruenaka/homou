import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { eventsSettled, onChanged, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { removeSetting, setAccount } from '../server/lib/settings.ts'
import { SCRIPT, VOICE_FUNCTION } from '../server/providers/twilio-function.ts'
import { joinMp3 } from '../server/lib/mp3.ts'
import { dropOldGreetings } from '../server/providers/twilio-greetings.ts'
import { watchTranscripts } from '../server/providers/twilio-transcripts.ts'
import { watchHandovers } from '../server/providers/twilio-handover.ts'
import { changeState, getState, identityOf, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { sendRingPlans, settingUp } from '../server/providers/twilio-setup.ts'
import { syncNow } from '../server/providers/twilio-sync.ts'
import { lineCalls } from '../server/services/call-list.ts'
import { memberOf, savePerson } from '../server/services/members.ts'
import { NOTICE } from '../shared/calls.ts'
import { FIRST_ID } from '../shared/team.ts'
import { playCalls, type Leg } from './fake-calls.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { ADA, ask, KIM, makeTeam, NOON, put, SAM } from './team-world.ts'

/** Calls from the first ring to the log, with the real script at a Twilio that plays them: handing one over, one's own phone, spoken greetings, and what happens when the script breaks. */
const [MAIN, SAMS, CUSTOMER] = ['+14155550100', '+14155550135', '+16285557001']
let fake: Awaited<ReturnType<typeof startFakeTwilio>>, net: ReturnType<typeof playCalls>
const heard: CrmEvent[] = []
const get = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as T
const all = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as T[]
const say = async (who: string, method: string, path: string, body?: unknown) => { const res = await ask(who, method, path, body); return { ...(await res.json() as any), http: res.status } }
const phone = (who: string, method: string, path: string, body?: unknown) => say(who, method, `/phone${path}`, body)
const at = (number: string) => fake.numbers.find(n => n.phone_number === number)!
const lineOf = (number: string) => getState()!.lines.find(l => l.number === number)!
const browser = (id: string) => `client:${identityOf(getState()!, memberOf(id)!)}`
const logged = (number = CUSTOMER) => all('select c.status, c.direction, c.member_id who, c.duration_sec sec, c.recording_file_id file, p.assigned_id whose from calls c join contacts p on p.id = c.contact_id where ? in (c.from_number, c.to_number)', number)
const settled = async () => { await new Promise(r => setTimeout(r, 60)); await eventsSettled() }
/** A browser picks up and tells the CRM so, the way the screen does. */
async function picks(id: string) {
  const leg = net.pickUp(browser(id)), { callSid: sid, line, from, kind } = leg.params
  if (kind !== 'ask') expect((await phone(id, 'POST', '/calls', { phone: from, direction: 'in', sid, line, answered: true })).http).toBe(200)
  return leg
}
/** Somebody calls in and this person has them on the line. */
async function talking(id: string) {
  await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring: [[id]] })
  const customer = net.callIn(CUSTOMER, MAIN)
  await picks(id); net.pass(30)
  return customer
}
const give = (who: string, call: Leg, to: object, ask = false) => phone(who, 'POST', '/handover', { sid: call.row.sid, to, ask })
/** The talk before it: the browser calls with what it was given, and says which call that is. */
async function asks(who: string, call: Leg, to: object) {
  const { connect, http } = await give(who, call, to, true)
  expect(http).toBe(200)
  const talk = net.connect(browser(who).slice(7), connect)
  await phone(who, 'POST', '/handover/talk', { sid: call.row.sid, talk: talk.row.sid })
  return talk
}
const real = globalThis.fetch
/** Twilio does what it is told at once. Its answer gets here after `meanwhile`, or never. */
function lateAnswer(meanwhile: () => Promise<unknown>, never = false) {
  let once = true
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (once && init?.method === 'POST' && /Calls\/CA/.test(String(url))) { once = false; await meanwhile(); if (never) throw new DOMException('timeout', 'TimeoutError') }
    return res
  }
}
afterEach(() => { globalThis.fetch = real })
/** Somebody only Sam sees, with what he wrote down during the call. */
async function hidden(sid: string, text?: string) {
  const c = get('select id, contact_id from calls where provider_sid = ?', sid)
  sqlite.prepare("update contacts set assigned_id = ?, first_name = 'Hiddenname' where id = ?").run(SAM, c.contact_id)
  if (text) await phone(SAM, 'PATCH', `/calls/${c.id}`, { notes: text, onContact: true })
  return c as { id: string; contact_id: string }
}
/** Sam calls the customer, who picks up. */
async function calling() {
  const out = net.connect(browser(SAM).slice(7), { To: CUSTOMER, CallFrom: MAIN }), sid = out.row.sid, about = { phone: CUSTOMER, direction: 'out', sid, line: MAIN }
  await phone(SAM, 'POST', '/calls', { ...about, answered: false }); const customer = net.pickUp(CUSTOMER)
  await phone(SAM, 'POST', '/calls', { ...about, answered: true }); net.pass(15)
  return { sid, customer }
}
/** Everything has ended a while ago, so the log can be written. */
const written = async () => { await watchHandovers(); await syncNow(); await settled() }

beforeAll(() => { makeTeam(); removeSetting('practice_mode'); onEvent(e => { heard.push(e) }); Object.assign(timing, { buildPoll: 1, lookups: [5, 5], sendTimeout: 300, retry: 1 }) })
beforeEach(async () => {
  fake = await startFakeTwilio(); useFakeTwilio(fake.url); fake.registered = true
  sqlite.exec('savepoint one')
  await phone(FIRST_ID, 'POST', '/connect', { accountSid: SID, authToken: TOKEN })
  for (const n of [MAIN, SAMS]) expect((await phone(FIRST_ID, 'POST', '/use', { sid: fake.addNumber(n, { voice_fallback_url: 'https://example.com/before' }).sid, takeOver: true })).http).toBe(200)
  changeState(s => { for (const l of s.lines) l.readyAt = Date.now() - 600_000 })
  net = playCalls(fake)
  await syncNow(); await settled(); heard.length = 0; fake.requests.length = 0
})
afterEach(async () => { await eventsSettled(); await fake.close(); sqlite.exec('rollback to one; release one') })

describe('handing over a call right away', () => {
  it('rings the other one, and from then on it is their call, once in the log', async () => {
    fake.services.values().next().value!.variables.find((v: any) => v.key === 'RECORD_CALLS').value = 'true'
    const customer = await talking(SAM), whose = logged()[0].whose
    expect(await give(SAM, customer, { memberId: KIM })).toMatchObject({ http: 200, state: 'ringing', by: SAM, to: { memberId: KIM } })
    expect([net.ringing(), net.half(browser(SAM)), customer.row.status]).toEqual([[browser(KIM)], undefined, 'in-progress'])
    expect(net.half(browser(KIM)).params).toMatchObject({ kind: 'give', from: CUSTOMER, callSid: customer.row.sid, line: MAIN })
    // Nothing is written down as over while they still talk.
    await syncNow(); expect(logged()).toMatchObject([{ status: 'in_progress', who: SAM }])
    const kims = await picks(KIM)
    expect([net.talksTo(kims), await phone(SAM, 'GET', `/handover?sid=${customer.row.sid}`)]).toMatchObject([CUSTOMER, { state: 'taken', by: KIM, from: SAM }])
    net.pass(60); net.hangUp(kims)
    await written(); await written()
    expect(logged()).toMatchObject([{ status: 'completed', direction: 'in', who: KIM, sec: 90, whose }])
    expect(heard.filter(e => e.type === 'call.completed')).toHaveLength(1)
    // Both parts of it are one recording.
    expect(fake.recordings.map(r => r.duration)).toEqual(['60', '30'])
    expect(get('select name, size from files where id = ?', logged()[0].file)).toMatchObject({ name: 'Call (628) 555-7001.mp3', size: fake.recordings.reduce((sum, r) => sum + `audio ${r.sid}`.length, 0) })
    expect(all("select title, member_id who from activities where type = 'handover'")).toEqual([{ title: `Gave the call to ${memberOf(KIM)!.name}`, who: SAM }])
    expect(await (await ask(SAM, 'GET', `/phone/handover?sid=${customer.row.sid}`)).json()).toBeNull()
  })
  it.each(['in', 'out'])('says once that it is recorded, and writes both parts down as one talk (%s)', async way => {
    await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { record: true, transcripts: true })
    let call: Leg, theirs: Leg
    if (way === 'in') call = theirs = await talking(SAM)
    else {
      call = net.connect(browser(SAM).slice(7), { To: CUSTOMER, CallFrom: MAIN }); theirs = net.pickUp(CUSTOMER)
      await phone(SAM, 'POST', '/calls', { phone: CUSTOMER, direction: 'out', sid: call.row.sid, line: MAIN, answered: true }); net.pass(30)
    }
    expect((await give(SAM, call, { memberId: KIM })).http).toBe(200)
    const kims = await picks(KIM); net.pass(60); net.hangUp(kims)
    expect(theirs.heard.filter(x => x === NOTICE)).toHaveLength(1)
    const [second, first] = fake.recordings, us = way === 'in' ? 2 : 1
    fake.writer.said = { [first.sid]: [[us, 1, 'Sam here. I give you to Kim.'], [3 - us, 4, 'Thanks']], [second.sid]: [[2, 0, 'Kim here.'], [1, 2, 'Hello Kim']] }
    await written(); await written()
    for (const s of [10, 20, 30]) await watchTranscripts(Date.now() + s * 1000)
    expect(get('select transcript from calls where provider_sid = ?', call.row.sid).transcript.split('\n')).toEqual(['[0:01] Us: Sam here. I give you to Kim.', '[0:04] Them: Thanks', '[0:30] Us: Kim here.', '[0:32] Them: Hello Kim'])
  })
  it('brings the customer back when nobody picks up or somebody declines, and then takes a message', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { memberId: KIM })
    net.timeOut(customer)
    expect([net.ringing(), net.half(browser(SAM)).params.kind]).toEqual([[browser(SAM)], 'back'])
    await picks(SAM); net.pass(10)
    expect(logged()).toMatchObject([{ who: SAM, status: 'in_progress' }])
    await give(SAM, customer, { memberId: KIM }); net.decline(browser(KIM))
    expect(net.ringing()).toEqual([browser(SAM)])
    net.timeOut(customer)
    expect(customer.heard.at(-1)).toBe('beep')
    net.leaveMessage(customer, 12)
    await written()
    expect(logged()).toMatchObject([{ status: 'voicemail', who: SAM }])
    expect(get('select name from files where id = ?', logged()[0].file).name).toMatch(/^Voicemail/)
  })
  it('counts as missed when they hang up before anybody took it', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { memberId: KIM }); net.pass(8); net.hangUp(customer)
    await written()
    expect(logged()).toMatchObject([{ status: 'missed' }])
  })
  it('takes back a call that still rings', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { memberId: KIM })
    expect((await phone(SAM, 'POST', '/handover/back', { sid: customer.row.sid })).http).toBe(200)
    expect(net.ringing()).toEqual([browser(SAM)])
    await picks(SAM); expect(net.talksTo(customer)).toBe(browser(SAM))
    // Asked for twice, nobody is torn apart.
    await phone(SAM, 'POST', '/handover/back', { sid: customer.row.sid }); expect(net.talksTo(customer)).toBe(browser(SAM))
  })
  it('stays with whoever picked up when Twilio never said that it did it', async () => {
    const customer = await talking(SAM)
    lateAnswer(async () => { await picks(KIM); net.pass(8) }, true)
    expect(await give(SAM, customer, { memberId: KIM })).toMatchObject({ http: 200, state: 'taken', by: KIM })
    // The same when her browser says so only after Sam was told that it did not work.
    await give(KIM, customer, { memberId: ADA }); await picks(ADA)
    lateAnswer(async () => { net.pickUp(browser(SAM)) }, true)
    expect((await give(ADA, customer, { memberId: SAM })).http).toBe(502)
    await phone(SAM, 'POST', '/calls', { phone: CUSTOMER, direction: 'in', sid: customer.row.sid, line: MAIN, answered: true })
    expect([(await phone(ADA, 'POST', '/handover/back', { sid: customer.row.sid })).code, logged()[0].who, net.talksTo(customer)]).toEqual(['taken', SAM, browser(SAM)])
  })
  it('is Sam\'s again when it comes back after it counted as taken', async () => {
    savePerson(KIM, { phone: '+14155550112', ringPhone: true })
    const customer = await talking(SAM); await give(SAM, customer, { memberId: KIM })
    // Somebody listens to "Press 1" for so long that it looks like a talk, and hangs up.
    const own = net.pickUp('+14155550112'); await watchHandovers(); await watchHandovers(Date.now() + 16_000); expect(logged()[0].who).toBe(KIM)
    net.silence(own); net.timeOut(customer); await picks(SAM)
    expect(logged()[0].who).toBe(SAM)
    expect((await give(SAM, customer, { memberId: ADA })).http).toBe(200)
  })
  it('is not taken back from somebody who has it already', async () => {
    const customer = await talking(SAM); await give(SAM, customer, { memberId: KIM }); await picks(KIM)
    expect(await phone(SAM, 'POST', '/handover/back', { sid: customer.row.sid })).toMatchObject({ http: 409, code: 'taken', error: 'Kim Lee has this call' })
    expect(net.talksTo(customer)).toBe(browser(KIM))
  })
  it('goes on from one to the next', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { memberId: KIM }); await picks(KIM); net.pass(20)
    expect(await give(SAM, customer, { memberId: ADA })).toMatchObject({ http: 409, code: 'taken' })
    expect((await give(KIM, customer, { memberId: ADA })).http).toBe(200)
    const adas = await picks(ADA); net.pass(20); net.hangUp(adas)
    await written()
    expect(logged()).toMatchObject([{ status: 'completed', who: ADA, sec: 70 }])
  })
  it('works for a call that was made here, and leaves it one that was made', async () => {
    const out = net.connect(browser(SAM).slice(7), { To: CUSTOMER, CallFrom: MAIN }), sid = out.row.sid
    await phone(SAM, 'POST', '/calls', { phone: CUSTOMER, direction: 'out', sid, line: MAIN, answered: false })
    const customer = net.pickUp(CUSTOMER)
    await phone(SAM, 'POST', '/calls', { phone: CUSTOMER, direction: 'out', sid, line: MAIN, answered: true }); net.pass(15)
    expect((await phone(SAM, 'POST', '/handover', { sid, to: { memberId: KIM }, ask: false })).http).toBe(200)
    expect([out.row.status, customer.row.status, net.half(browser(KIM)).params.from]).toEqual(['completed', 'in-progress', CUSTOMER])
    await syncNow(); expect(logged()).toMatchObject([{ status: 'in_progress', direction: 'out', who: SAM }])
    const kims = await picks(KIM); net.pass(45); net.hangUp(kims)
    await written()
    expect(logged()).toMatchObject([{ status: 'completed', direction: 'out', who: KIM, sec: 60 }])
  })
})

describe('asking first', () => {
  it('lets the two talk while the customer hears music, and nobody has to pick up twice', async () => {
    const customer = await talking(SAM), talk = await asks(SAM, customer, { memberId: KIM })
    expect([customer.heard.at(-1), net.half(browser(KIM)).params.kind, net.ringing()]).toEqual(['music', 'ask', [browser(KIM)]])
    expect((await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).code).toBe('gone')
    const kims = await picks(KIM); net.pass(20)
    expect([net.talksTo(talk), net.talksTo(customer)]).toEqual([browser(KIM), undefined])
    // The talk is nobody's call.
    await syncNow(); expect(all('select id from calls where provider_sid = ?', talk.row.sid)).toEqual([])
    expect(await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).toMatchObject({ http: 200, state: 'taken', by: KIM })
    expect([net.talksTo(customer), talk.row.status, kims.row.status]).toEqual([browser(KIM), 'completed', 'in-progress'])
    net.pass(40); net.hangUp(kims)
    expect(customer.row.status).toBe('completed')
    await written()
    expect(logged()).toMatchObject([{ status: 'completed', who: KIM, sec: 90 }])
    expect([fake.queues, all('select id from calls where provider_sid = ?', talk.row.sid)]).toEqual([[], []])
  })
  it('brings the customer back when the other one declines or hangs up', async () => {
    const customer = await talking(SAM), talk = await asks(SAM, customer, { memberId: KIM })
    net.decline(browser(KIM))
    expect([talk.row.status, customer.queue?.name]).toEqual(['no-answer', customer.row.sid])
    await phone(SAM, 'POST', '/handover/back', { sid: customer.row.sid })
    await picks(SAM)
    expect(net.talksTo(customer)).toBe(browser(SAM))
  })
  it('brings them back also when the browser of whoever asked is gone, and then takes a message', async () => {
    const customer = await talking(SAM), talk = await asks(SAM, customer, { memberId: KIM })
    await picks(KIM); net.pass(10); net.hangUp(talk)
    expect(customer.queue).toBeTruthy()
    await watchHandovers()
    expect(net.ringing()).toEqual([browser(SAM)])
    net.timeOut(customer); expect(customer.heard.at(-1)).toBe('beep')
  })
  it('brings them back when the browser never called at all', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { memberId: KIM }, true)
    await watchHandovers(); expect(net.ringing()).toEqual([])
    await watchHandovers(Date.now() + 21_000); expect(net.ringing()).toEqual([browser(SAM)])
  })
  it('lets nobody wait for ever while the CRM is closed', async () => {
    const customer = await talking(SAM)
    await asks(SAM, customer, { memberId: KIM })
    net.waits(customer, 150); expect(customer.queue).toBeTruthy()
    net.waits(customer, 300); expect([customer.queue, net.ringing().includes(browser(SAM))]).toEqual([undefined, true])
  })
  it('does not tear them apart when the answer of Twilio got lost', async () => {
    const customer = await talking(SAM)
    await asks(SAM, customer, { memberId: KIM }); await picks(KIM)
    fake.break(/POST .*\/Calls\/CA/, 'lose')
    expect(await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).toMatchObject({ http: 200, state: 'taken', by: KIM })
    expect(net.talksTo(customer)).toBe(browser(KIM))
  })
  it('leaves the customer with whoever got them, however late the answer of Twilio is', async () => {
    const customer = await talking(SAM), look = async () => { for (let i = 0; i < 3; i++) await watchHandovers() }
    await asks(SAM, customer, { memberId: KIM }); await picks(KIM); net.pass(10)
    lateAnswer(look, true)
    expect((await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).state).toBe('taken')
    await watchHandovers(Date.now() + 60_000); expect(net.talksTo(customer)).toBe(browser(KIM))
    await phone(KIM, 'POST', '/calls', { phone: CUSTOMER, direction: 'in', sid: customer.row.sid, line: MAIN, answered: true })
    await asks(KIM, customer, { memberId: ADA }); await picks(ADA)
    // For a moment the two are apart already, and the customer still stands in the queue.
    lateAnswer(async () => { const [q] = fake.queues; q.current_size++; await look(); q.current_size-- })
    await phone(KIM, 'POST', '/handover/now', { sid: customer.row.sid })
    expect(net.talksTo(customer)).toBe(browser(ADA))
  })
  it('leaves the customer with Sam when they came back by themselves', async () => {
    const customer = await talking(SAM), talk = await asks(SAM, customer, { memberId: KIM }); await picks(KIM)
    net.waits(customer, 300); net.pickUp(browser(SAM)); net.hangUp(talk)
    // His browser has not said so yet.
    await watchHandovers(); expect(net.talksTo(customer)).toBe(browser(SAM))
  })
  it('waits for Twilio to know the talk that has just begun', async () => {
    const customer = await talking(SAM), { connect } = await give(SAM, customer, { memberId: KIM }, true), talk = net.connect(browser(SAM).slice(7), connect)
    let missing = 2
    globalThis.fetch = async (url, init) => (String(url).endsWith(`/Calls/${talk.row.sid}.json`) && missing-- > 0 ? new Response('{"code":20404}', { status: 404 }) : real(url, init))
    expect((await phone(SAM, 'POST', '/handover/talk', { sid: customer.row.sid, talk: talk.row.sid })).http).toBe(200)
    await picks(KIM); await watchHandovers(Date.now() + 21_000)
    expect((await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).state).toBe('taken')
  })
  it('gives nobody a customer who hung up while they waited, and that is no missed call', async () => {
    const customer = await talking(SAM); net.pass(200); const talk = await asks(SAM, customer, { memberId: KIM }); await picks(KIM); net.pass(20); net.hangUp(customer)
    expect(await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).toMatchObject({ http: 409, code: 'over', error: 'They hung up already' })
    // The two can go on talking, and Sam's window hears at once that nobody waits any more.
    expect([net.talksTo(talk), await (await ask(SAM, 'GET', `/phone/handover?sid=${customer.row.sid}`)).json()]).toEqual([browser(KIM), null])
    await watchHandovers(); await watchHandovers(Date.now() + 60_000); await settled()
    expect(logged()).toMatchObject([{ status: 'completed', who: SAM, sec: 250 }])
    expect(heard.filter(e => e.type === 'call.completed').map(e => e.data?.status)).toEqual(['completed'])
    expect([all("select title from activities where type = 'handover'"), all("select title from notifications where title like 'Missed call%'")]).toEqual([[], []])
  })
  it('can be tried again when Twilio never heard of it', async () => {
    const customer = await talking(SAM)
    await asks(SAM, customer, { memberId: KIM }); await picks(KIM)
    fake.break(/POST .*\/Calls\/CA/, 'drop')
    expect((await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).http).toBe(502)
    expect(customer.queue).toBeTruthy()
    expect((await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })).state).toBe('taken')
    expect(net.talksTo(customer)).toBe(browser(KIM))
  })
  it('takes nobody else\'s call for the talk before it', async () => {
    const customer = await talking(SAM), adas = net.connect(browser(ADA).slice(7), { To: '+16285557002', CallFrom: MAIN })
    await give(SAM, customer, { memberId: KIM }, true)
    expect((await phone(SAM, 'POST', '/handover/talk', { sid: customer.row.sid, talk: adas.row.sid })).http).toBe(404)
  })
})

describe('to another number', () => {
  const OTHER = '+12125550188'
  it('goes to whoever presses 1 there, and an answering machine never gets the customer', async () => {
    const customer = await talking(SAM)
    await give(SAM, customer, { phone: '(212) 555-0188' })
    const machine = net.pickUp(OTHER)
    expect([machine.heard, net.talksTo(customer)]).toEqual([['Press 1 to take a call from 6 2 8 5 5 5 7 0 0 1.'], undefined])
    net.pass(8); net.silence(machine)
    expect(net.ringing()).toEqual([browser(SAM)])
    await picks(SAM); net.pass(5)
    await give(SAM, customer, { phone: OTHER })
    const person = net.pickUp(OTHER); net.pass(4); net.press(person, '1')
    expect(net.talksTo(customer)).toBe(OTHER)
    net.pass(30); net.hangUp(person)
    await written()
    // Whoever gave it away has it in the log, because the number is nobody's here.
    expect(logged()).toMatchObject([{ status: 'completed', who: SAM }])
    expect(logged(OTHER)).toEqual([])
  })
  it('is not taken back from somebody who picked up there', async () => {
    const customer = await talking(SAM), view = () => phone(SAM, 'GET', `/handover?sid=${customer.row.sid}`)
    await give(SAM, customer, { phone: OTHER }); await watchHandovers(); expect((await view()).picked).toBeUndefined()
    const person = net.pickUp(OTHER); net.press(person, '1'); await watchHandovers()
    // Whether somebody pressed 1 or a machine is talking is not known yet.
    expect(await view()).toMatchObject({ state: 'ringing', picked: true })
    expect(await phone(SAM, 'POST', '/handover/back', { sid: customer.row.sid })).toMatchObject({ http: 409, code: 'taken', error: expect.stringMatching(/picked up/) })
    expect(net.talksTo(customer)).toBe(OTHER)
    net.hangUp(person); await written(); await picks(SAM).catch(() => {})
  })
  it('stays out of the log when the browser was closed before it said which call the talk is', async () => {
    const customer = await talking(SAM), { connect } = await give(SAM, customer, { phone: OTHER }, true), talk = net.connect(browser(SAM).slice(7), connect)
    net.pickUp(OTHER); net.pass(6); net.hangUp(talk)
    await syncNow(); await settled(); await watchHandovers(Date.now() + 21_000)
    expect([logged(OTHER), net.ringing()]).toEqual([[], [browser(SAM)]])
  })
  it('does not ask for a 1 when somebody is asked first', async () => {
    const customer = await talking(SAM), talk = await asks(SAM, customer, { phone: OTHER })
    net.pickUp(OTHER)
    expect([net.talksTo(talk), fake.calls.find(c => c.to === OTHER)!.from]).toEqual([OTHER, MAIN])
    await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })
    expect(net.talksTo(customer)).toBe(OTHER)
    net.pass(20); net.hangUp(customer); await written()
    expect([logged(), logged(OTHER)]).toMatchObject([[{ status: 'completed', who: SAM }], []])
  })
  it('can be asked first during a call that was made here too, and it stays one call with one recording', async () => {
    await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { record: true })
    const { sid, customer } = await calling(), out = net.legs.find(l => l.row.sid === sid)!, talk = await asks(SAM, out, { phone: OTHER })
    expect([out.row.status, customer.row.status, customer.heard.at(-1), net.ringing()]).toEqual(['completed', 'in-progress', 'music', [OTHER]])
    const person = net.pickUp(OTHER); net.pass(20)
    expect([net.talksTo(talk), net.talksTo(customer)]).toEqual([OTHER, undefined])
    expect(await phone(SAM, 'POST', '/handover/now', { sid })).toMatchObject({ http: 200, state: 'taken' })
    expect([net.talksTo(customer), talk.row.status]).toEqual([OTHER, 'completed'])
    net.pass(25); net.hangUp(person)
    expect(customer.row.status).toBe('completed')
    await written(); await written()
    expect([logged(), logged(OTHER), fake.queues]).toMatchObject([[{ status: 'completed', direction: 'out', who: SAM, sec: 60 }], [], []])
    expect(fake.recordings.map(r => r.duration)).toEqual(['25', '15'])
    expect(get('select size from files where id = ?', logged()[0].file).size).toBe(fake.recordings.reduce((sum, r) => sum + `audio ${r.sid}`.length, 0))
  })
  it('brings back whom we called when the other one does not pick up', async () => {
    const { sid, customer } = await calling(), out = net.legs.find(l => l.row.sid === sid)!, talk = await asks(SAM, out, { phone: OTHER })
    net.decline(OTHER); expect([talk.row.status, customer.queue?.name]).toEqual(['no-answer', sid])
    expect((await phone(SAM, 'POST', '/handover/back', { sid })).http).toBe(200)
    net.pickUp(browser(SAM)); expect(net.talksTo(customer)).toBe(browser(SAM))
    net.pass(10); net.hangUp(customer); await written()
    expect(logged()).toMatchObject([{ status: 'completed', direction: 'out', who: SAM, sec: 25 }])
  })
  it('never to a number that costs more, one of our own, or the customer', async () => {
    const customer = await talking(SAM), before = customer.row.status
    for (const phone of ['+19005550123', '+442079460123', '+18765550123', MAIN, CUSTOMER, 'nonsense', '']) expect((await give(SAM, customer, { phone })).http).toBe(400)
    for (const memberId of [SAM, 'nobody']) expect((await give(SAM, customer, { memberId })).http).toBe(400)
    expect([customer.row.status, net.talksTo(customer)]).toEqual([before, browser(SAM)])
  })
})

describe('a contact the other one does not see', () => {
  it('comes without what was written about them, and that stays with the contact', async () => {
    const customer = await talking(SAM), c = await hidden(customer.row.sid, 'Owes 9,000'), written = () => all('select body, member_id who from notes where contact_id = ? order by rowid', c.contact_id)
    await give(SAM, customer, { memberId: KIM })
    const { callSid: sid, line, from } = net.pickUp(browser(KIM)).params, got = await phone(KIM, 'POST', '/calls', { phone: from, direction: 'in', sid, line, answered: true })
    expect(got).toMatchObject({ http: 200, contactId: null, notes: null })
    expect(await (await ask(KIM, 'GET', '/phone/calls')).text()).not.toContain('Owes')
    // What she writes is hers, next to what he wrote.
    expect(await phone(KIM, 'PATCH', `/calls/${c.id}`, { notes: 'Wants a call on Monday', onContact: true })).toMatchObject({ http: 200, notes: 'Wants a call on Monday' })
    expect(written()).toEqual([{ body: 'Owes 9,000', who: SAM }, { body: 'Wants a call on Monday', who: KIM }])
  })
  it('keeps what was only written on the call so far', async () => {
    const customer = await talking(SAM), c = await hidden(customer.row.sid)
    await asks(SAM, customer, { memberId: KIM }); await phone(SAM, 'PATCH', `/calls/${c.id}`, { notes: 'Owes 9,000' }); await picks(KIM); await phone(SAM, 'POST', '/handover/now', { sid: customer.row.sid })
    expect([all('select body, member_id who from notes where contact_id = ?', c.contact_id), get('select notes from calls where id = ?', c.id).notes]).toEqual([[{ body: 'Owes 9,000', who: SAM }], null])
  })
  it('comes with it when they see each other\'s contacts', async () => {
    const customer = await talking(SAM), { id } = get('select id from calls where provider_sid = ?', customer.row.sid)
    await phone(SAM, 'PATCH', `/calls/${id}`, { notes: 'Wants the big plan', onContact: true }); await give(SAM, customer, { memberId: ADA })
    const { callSid: sid, line, from } = net.pickUp(browser(ADA)).params
    expect(await phone(ADA, 'POST', '/calls', { phone: from, direction: 'in', sid, line, answered: true })).toMatchObject({ http: 200, notes: 'Wants the big plan' })
  })
  it('has no name in the news either', async () => {
    const { sid, customer } = await calling(); const { contact_id } = await hidden(sid), news = (id: string) => all("select title, link from notifications where member_id = ? and title like 'Nobody took%'", id)
    const nobody = async (from: string, to: string) => { await phone(from, 'POST', '/handover', { sid, to: { memberId: to }, ask: false }); net.timeOut(customer); net.timeOut(customer); net.leaveMessage(customer, 9); await watchHandovers(); await watchHandovers(Date.now() + 60_000); await settled() }
    await phone(SAM, 'POST', '/handover', { sid, to: { memberId: KIM }, ask: false }); await picks(KIM); net.pass(5)
    await nobody(KIM, ADA)
    expect(news(KIM)).toEqual([{ title: 'Nobody took the call with a contact of Sam\'s, and they left a message', link: null }])
    sqlite.prepare('delete from calls').run()
    const next = await calling(); await phone(SAM, 'POST', '/handover', { sid: next.sid, to: { memberId: ADA }, ask: false }); net.timeOut(next.customer); net.timeOut(next.customer); net.hangUp(next.customer); await watchHandovers(Date.now() + 60_000); await settled()
    expect(news(SAM)).toEqual([{ title: expect.stringMatching(/^Nobody took the call with Hiddenname/), link: `/contacts/${contact_id}` }])
  })
})

describe('what stands in the way', () => {
  it('is said, and the call goes on as it was', async () => {
    const customer = await talking(SAM)
    fake.break(/POST .*\/Calls\/CA/, 21220)
    expect(await give(SAM, customer, { memberId: KIM })).toMatchObject({ http: 409, code: 'over' })
    expect(net.talksTo(customer)).toBe(browser(SAM))
    expect((await give(KIM, customer, { memberId: ADA })).http).toBe(409)
    expect((await give(SAM, customer, { memberId: KIM })).http).toBe(200)
  })
  it('an older script goes on answering calls, and is brought up to date the first time this is used', async () => {
    changeState(s => { s.script = 3 })
    const customer = await talking(SAM)
    changeState(s => { s.script = 3 })
    expect(await give(SAM, customer, { memberId: KIM })).toMatchObject({ http: 409, code: 'busy', error: expect.stringMatching(/getting ready/) })
    expect(net.talksTo(customer)).toBe(browser(SAM))
    await vi.waitFor(() => expect([getState()!.script, settingUp()]).toEqual([SCRIPT, false]), 10_000)
    expect((await give(SAM, customer, { memberId: KIM })).http).toBe(200)
  })
  it('knows who can answer right now', async () => {
    const list = async () => Object.fromEntries(((await (await ask(SAM, 'GET', '/phone/handover/who')).json()) as any[]).map(p => [p.id, p.can])), off = onChanged(() => {}, KIM)
    expect(await list()).toMatchObject({ [KIM]: 'here', [ADA]: 'closed' })
    await phone(KIM, 'POST', '/line', { tab: 'a', on: true }); savePerson(ADA, { ringPhone: true, phone: '+14155550177' })
    expect(await list()).toMatchObject({ [KIM]: 'busy', [ADA]: 'phone' })
    await phone(KIM, 'POST', '/line', { tab: 'a', on: false }); savePerson(ADA, { awayUntil: Date.now() + 60_000 }); off()
    expect(await list()).toMatchObject({ [KIM]: 'closed', [ADA]: 'away' })
    expect(SAM in await list()).toBe(false)
  })
})

describe('one\'s own phone', () => {
  const SAMS_PHONE = '+14155550121', owner = (id: string, patch: object) => say(FIRST_ID, 'PATCH', `/team/${id}`, patch)
  beforeEach(async () => { savePerson(SAM, { phone: SAMS_PHONE }); await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring: [[SAM]] }); expect((await owner(SAM, { ringPhone: true })).http).toBe(200); await sendRingPlans() })
  it('rings next to the browser, asks for a 1, and shows the number of the CRM', async () => {
    const customer = net.callIn(CUSTOMER, MAIN)
    expect(net.ringing()).toEqual([browser(SAM), SAMS_PHONE])
    const own = net.pickUp(SAMS_PHONE)
    expect([own.row.from, own.heard, net.talksTo(customer)]).toEqual([MAIN, ['Press 1 to take a call from 6 2 8 5 5 5 7 0 0 1.'], undefined])
    net.pass(3); net.press(own, '1'); expect(net.talksTo(customer)).toBe(SAMS_PHONE)
    net.pass(50); net.hangUp(customer); await written()
    expect(logged()).toMatchObject([{ status: 'completed', who: SAM, sec: 50 }])
    expect(JSON.stringify([customer.heard, customer.row])).not.toContain(SAMS_PHONE.slice(2))
  })
  it('does not take the call when its voicemail picks up: the browser rings once more, and then the CRM takes a message', async () => {
    const customer = net.callIn(CUSTOMER, MAIN), machine = net.pickUp(SAMS_PHONE)
    net.pass(9); net.silence(machine)
    // The worst case: Twilio stopped ringing the browser when the phone picked up.
    expect(net.ringing()).toEqual([browser(SAM)])
    net.timeOut(customer); expect(customer.heard.at(-1)).toBe('beep')
    net.pass(2); net.hangUp(customer); await written()
    expect(logged()).toMatchObject([{ status: 'missed', who: null }])
  })
  it('goes on to the next one when it was the last to ring', async () => {
    await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring: [[SAM], [KIM]] })
    expect(at(MAIN).voice_url).toMatch(/ring=sam333_p14155550121-kim222$/)
    const customer = net.callIn(CUSTOMER, MAIN); net.silence(net.pickUp(SAMS_PHONE)); net.timeOut(customer)
    expect(net.ringing()).toEqual([browser(KIM)])
  })
  it('does not keep the phone of somebody else from ringing when it is off', async () => {
    const KIMS_PHONE = '+14155550111', now = () => net.ringing().toSorted()
    savePerson(KIM, { phone: KIMS_PHONE, ringPhone: true }); await phone(ADA, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring: [[SAM, KIM]] }); await sendRingPlans()
    for (const [off, on] of [[SAMS_PHONE, KIMS_PHONE], [KIMS_PHONE, SAMS_PHONE]]) {
      const customer = net.callIn(CUSTOMER, MAIN); expect(now()).toEqual([SAMS_PHONE, KIMS_PHONE, browser(SAM), browser(KIM)].toSorted())
      // Its voicemail picks up at once, and again when it rings again.
      for (let i = 0; i < 2 && net.ringing().includes(off); i++) { net.pass(2); net.silence(net.pickUp(off)) }
      expect(now()).toEqual([on, browser(SAM), browser(KIM)].toSorted())
      net.press(net.pickUp(on), '1'); expect(net.talksTo(customer)).toBe(on); net.hangUp(customer)
    }
    // Both are off. In the end only the browsers ring, and then the caller leaves a message.
    const customer = net.callIn(CUSTOMER, MAIN)
    for (let i = 0; i < 9 && net.ringing().some(x => x.startsWith('+')); i++) net.silence(net.pickUp(net.ringing().find(x => x.startsWith('+'))!))
    expect(now()).toEqual([browser(SAM), browser(KIM)].toSorted()); net.timeOut(customer); expect(customer.heard.at(-1)).toBe('beep')
  })
  it('is an owner\'s to switch on, their own to switch off, and off again with another number', async () => {
    expect((await say(ADA, 'PATCH', `/team/${KIM}`, { ringPhone: true })).http).toBe(403)
    for (const [patch, error] of [[{ phone: '+442079460123' }, /US and Canada/], [{ phone: '+18095550123' }, /US and Canada/], [{ phone: MAIN }, /CRM itself/]] as const) expect(await owner(KIM, { ...patch, ringPhone: true })).toMatchObject({ http: 400, error: expect.stringMatching(error) })
    expect((await say(SAM, 'DELETE', '/me/own-phone')).http).toBe(200); await sendRingPlans()
    expect([memberOf(SAM)!.ringPhone, at(MAIN).voice_url]).toEqual([false, expect.stringMatching(/ring=sam333$/)])
    await owner(SAM, { ringPhone: true }); await say(SAM, 'PATCH', '/me', { phone: '+14155550112' }); await sendRingPlans()
    expect(at(MAIN).voice_url).toMatch(/ring=sam333$/)
  })
  it('gets a call that is handed over too', async () => {
    await owner(SAM, { ringPhone: false }); savePerson(KIM, { phone: '+14155550112', ringPhone: true })
    const customer = await talking(SAM); await give(SAM, customer, { memberId: KIM })
    expect(net.ringing()).toEqual([browser(KIM), '+14155550112'])
    net.press(net.pickUp('+14155550112'), '1'); net.pass(1)
    await watchHandovers(); expect((await phone(SAM, 'GET', `/handover?sid=${customer.row.sid}`)).state).toBe('ringing')
    await watchHandovers(Date.now() + 16_000); expect(await phone(SAM, 'GET', `/handover?sid=${customer.row.sid}`)).toMatchObject({ state: 'taken', by: KIM })
    net.pass(40); net.hangUp(customer); await watchHandovers(Date.now() + 60_000)
    expect(logged()).toMatchObject([{ status: 'completed', who: KIM, sec: 71 }])
  })
})

describe('the hours kept at Twilio', () => {
  const SAMS_PHONE = '+14155550121', OTHER = '+14155550144', HOURS = /POST .*Variables/, daily = (end: string) => Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '09:00', end }]])), week = daily('17:00')
  const plan = (ring: unknown) => phone(FIRST_ID, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring }), asked = () => at(MAIN).voice_url.split('?ring=')[1]
  const kept = () => [...fake.services.values()].flatMap(s => s.variables).map((v: any) => v.key).filter(k => k.startsWith('HOURS_')).sort()
  const loose = () => fake.numbers.flatMap(n => [...n.voice_url.matchAll(/p\d+h([a-z0-9]+)/g)].map(m => `HOURS_${m[1]}`)).filter(h => !kept().includes(h))
  const seen: string[] = []
  const night = (on = true) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + (on ? 9 : -9) * 3_600_000 }), phones = () => { const c = net.callIn(CUSTOMER, MAIN), all = net.ringing(); net.hangUp(c); return all.filter(x => x.startsWith('+')) }
  beforeEach(async () => {
    seen.length = 0
    for (const id of [SAM, KIM]) savePerson(id, { timezone: NOON, hours: week, ringInHours: true })
    savePerson(SAM, { phone: SAMS_PHONE, ringPhone: true }); savePerson(KIM, { phone: '+14155550111' })
    globalThis.fetch = async (url, init) => { try { return await real(url, init) } finally { seen.push(...loose()) } }
  })
  afterEach(() => { vi.useRealTimers() })
  it('are there before a number names them, and go after the last one that does', async () => {
    await plan([[SAM]]); await sendRingPlans(); expect([asked(), kept()]).toEqual(['sam333_p14155550121hsam333', ['HOURS_sam333']])
    await plan([[SAM], [`${OTHER}@${KIM}`]]); expect([asked(), kept()]).toEqual(['sam333_p14155550121hsam333-p14155550144hkim222', ['HOURS_kim222', 'HOURS_sam333']])
    savePerson(SAM, { ringInHours: false }); await sendRingPlans(); expect([asked(), kept()]).toEqual(['sam333_p14155550121-p14155550144hkim222', ['HOURS_kim222']])
    savePerson(SAM, { ringInHours: true }); await sendRingPlans(); expect([asked(), kept()]).toEqual(['sam333_p14155550121hsam333-p14155550144hkim222', ['HOURS_kim222', 'HOURS_sam333']])
    savePerson(SAM, { ringPhone: false }); fake.break(/POST .*IncomingPhoneNumbers\/PN/, 'fail', 2); await sendRingPlans(); expect(kept()).toEqual(['HOURS_kim222', 'HOURS_sam333'])
    fake.trouble.length = 0; await sendRingPlans(); expect([asked(), kept()]).toEqual(['sam333-p14155550144hkim222', ['HOURS_kim222']])
    await plan([[SAM]]); expect([asked(), kept(), seen]).toEqual(['sam333', [], []])
  })
  it('have the CRM decide for as long as Twilio does not take them', async () => {
    savePerson(SAM, { ringPhone: false }); await plan([[SAM]]); savePerson(SAM, { ringPhone: true })
    fake.break(HOURS, 'fail', 1_000)
    await sendRingPlans().catch(() => {}); expect([asked(), phones()]).toEqual(['sam333_p14155550121', [SAMS_PHONE]])
    night(); await sendRingPlans().catch(() => {}); expect([asked(), phones()]).toEqual(['none', []])
    fake.trouble.length = 0; await sendRingPlans(); await sendRingPlans(); expect([asked(), phones()]).toEqual(['p14155550121hsam333', []])
    night(false); await sendRingPlans(); expect([phones(), seen]).toEqual([[SAMS_PHONE], []])
    fake.break(HOURS, 'fail', 1_000); savePerson(SAM, { hours: daily('10:00') }); await sendRingPlans().catch(() => {}); expect([asked(), phones()]).toEqual(['none', []])
  })
  it('ring before and after a lunch break, in the time zone of the business without one of their own', async () => {
    setAccount({ timezone: 'America/New_York' })
    savePerson(SAM, { timezone: null, hours: { mon: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '17:00' }] } })
    await plan([[SAM]]); await sendRingPlans()
    const theirs = [...fake.services.values()].flatMap(s => s.variables).find((v: any) => v.key === 'HOURS_sam333').value
    expect(theirs).toBe('America/New_York 09:00-12:00Mon 13:00-17:00Mon')
    const ringsAt = (time: string) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(`2027-01-04T${time}:00-05:00`) }); return phones() }
    expect(['10:00', '12:30', '14:00'].map(ringsAt)).toEqual([[SAMS_PHONE], [], [SAMS_PHONE]])
  })
  it('are sent again when nobody knows whether they got there', async () => {
    await plan([[SAM]]); await sendRingPlans(); const theirs = () => [...fake.services.values()].flatMap(s => s.variables).find((v: any) => v.key === 'HOURS_sam333').value
    fake.break(HOURS, 'lose'); savePerson(SAM, { hours: daily('10:00') }); expect((await phone(FIRST_ID, 'PATCH', '/settings', { ringSeconds: 20 })).http).not.toBe(200); expect(theirs()).toMatch(/09:00-10:00/)
    savePerson(SAM, { hours: week }); await sendRingPlans(); expect([theirs(), asked(), seen]).toEqual([expect.stringMatching(/09:00-17:00/), 'sam333_p14155550121hsam333', []])
  })
  it('are put right when a number took an address and the answer got lost', async () => {
    savePerson(SAM, { ringPhone: false }); await plan([[SAM]])
    fake.break(/POST .*IncomingPhoneNumbers\/PN/, 'lose', 2); expect((await plan([[SAM], [`${OTHER}@${KIM}`]])).http).toBe(502)
    fake.trouble.length = 0; await sendRingPlans(); await sendRingPlans(); expect([asked(), kept()]).toEqual(['sam333', []])
  })
  it('come in while there is room next to the greetings, and the CRM decides for the rest, without asking again and again', async () => {
    const many = Array.from({ length: 5 }, (_, i) => `+1415555016${i}`), team = Array.from({ length: 10 }, (_, i) => `m-${i}`); savePerson(SAM, { ringPhone: false })
    for (const n of many) { await phone(FIRST_ID, 'POST', '/use', { sid: fake.addNumber(n).sid, takeOver: true }); expect((await phone(ADA, 'PATCH', `/lines/${lineOf(n).sid}`, { greeting: 'a'.repeat(400) })).http).toBe(200) }
    for (const [i, id] of team.entries()) { put('members', { id, name: `Person ${i}`, status: 'active', short: `x0000${i}`, created_at: 10 + i }); savePerson(id, { timezone: NOON, hours: week, phone: `+1415555017${i}`, ringPhone: true, ringInHours: true }) }
    await plan([team.slice(0, 4), team.slice(4)]).catch(() => {}); await sendRingPlans().catch(() => {}); await sendRingPlans().catch(() => {})
    expect(kept().length).toBeGreaterThan(0); expect(kept().length).toBeLessThan(10)
    expect(phones()).toEqual(team.slice(0, 4).map((_, i) => `+1415555017${i}`))
    fake.requests.length = 0; await sendRingPlans(); expect(fake.requests).toEqual([])
    night(); await sendRingPlans(); expect([phones(), seen]).toEqual([[], []])
    expect(asked().match(/h/g)).toHaveLength(kept().length)
    night(false); const before = kept(); savePerson(team[0], { ringPhone: false }); await sendRingPlans(); await sendRingPlans(); expect([kept().length, kept().includes(before[0]), seen]).toEqual([before.length, false, []])
  })
})

it('rings phones in the US and Canada only, here and in the script', () => {
  // Bahamas, Barbados, Bermuda, Jamaica, the Dominican Republic and so on also begin with +1. American Samoa costs as much as they do, and Puerto Rico as much as the rest of the US.
  const far = [242, 246, 264, 268, 284, 345, 441, 473, 649, 658, 664, 684, 721, 758, 767, 784, 809, 829, 849, 868, 869, 876, 900], near = [212, 415, 416, 604, 787, 800, 808, 867, 888, 907, 939]
  const rings = (code: number) => { let out: string[] = []; const e: any = {}; class V { say() {} play() {} record() {} hangup() {} dial() { return { number: (_: object, to: string) => { out.push(to) }, client: () => ({ identity() {}, parameter() {} }) } } } new Function('exports', 'Twilio', VOICE_FUNCTION)(e, { twiml: { VoiceResponse: V } }); e.handler({ CRM_IDENTITY: 'crm_x' }, { From: CUSTOMER, To: MAIN, ring: `p1${code}5550123` }, () => {}); return out.length === 1 }
  expect([far, near].map(codes => codes.map(c => [lineCalls(`+1${c}5550123`), rings(c)]))).toEqual([far.map(() => [false, false]), near.map(() => [true, true])])
})
it('keeps the greeting of somebody who left for as long as they can be brought back, and then takes it off Twilio', async () => {
  const wav = Buffer.alloc(44 + 24_000); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 24_000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(24_000, 40)
  const there = () => [[...fake.services.values()].filter(s => /greeting/.test(s.name)).length, get("select count(*) n from files where folder = 'Greetings'").n]
  const { id } = await say(SAM, 'POST', '/files?name=Greeting.wav&folder=Greetings', wav); expect((await phone(SAM, 'PUT', `/greetings/${SAM}`, { fileId: id })).http).toBe(200)
  await dropOldGreetings(Date.now() + 40 * 86_400_000); expect(there()).toEqual([1, 1])
  savePerson(SAM, { status: 'left', leftAt: Date.now() })
  await dropOldGreetings(Date.now() + 29 * 86_400_000); expect(there()).toEqual([1, 1])
  await dropOldGreetings(Date.now() + 31 * 86_400_000); expect(there()).toEqual([0, 0])
})
it('makes one recording of several, without what says how long each of them was', () => {
  // Frames of 32 kbit/s at 22,050 Hz are 104 bytes long.
  const frame = (fill: number, name = '') => { const b = Buffer.alloc(104, fill); b.set([0xff, 0xf3, 0x40, 0xc0]); b.write(name, 13); return b }
  const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5])
  expect(joinMp3([Buffer.concat([tag, frame(0, 'Info'), frame(1), frame(2)]), Buffer.concat([frame(0, 'Xing'), frame(3)]), frame(4)])).toEqual(Buffer.concat([frame(1), frame(2), frame(3), frame(4)]))
  expect(joinMp3([tag])).toBe(tag)
})

/** A second and a half of silence, the way the browser makes it. */
function wav(seconds = 1.5, rate = 8_000): Buffer<ArrayBuffer> {
  const n = Math.round(seconds * rate) * 2, b = Buffer.alloc(44 + n)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40)
  return b
}
describe('a greeting in one\'s own voice', () => {
  const upload = async (who: string, data = wav()) => ((await (await ask(who, 'POST', '/files?name=Greeting.wav&folder=Greetings', data)).json()) as { id: string }).id
  const speak = async (who: string, key: string, data?: Buffer<ArrayBuffer>) => phone(who, 'PUT', `/greetings/${encodeURIComponent(key)}`, { fileId: await upload(who, data) })
  /** What a caller hears when nobody picks up. */
  const hears = (number: string) => { const c = net.callIn(`+1628555${String(7100 + net.legs.length)}`, number); while (c.dial) net.timeOut(c); return c.heard[0] }
  it('is played before the beep, for a number, for the numbers of a person and for all of them', async () => {
    expect(hears(MAIN)).toMatch(/^Sorry we missed you/)
    expect(await speak(FIRST_ID, 'all')).toMatchObject({ http: 200, spoken: { all: { seconds: 2 } } })
    const everybodys = hears(MAIN)
    expect([everybodys, hears(SAMS)]).toEqual([expect.stringMatching(/^https:\/\/crm-greeting-.*\.wav$/), everybodys])
    await phone(ADA, 'PATCH', `/lines/${lineOf(SAMS).sid}`, { memberId: SAM, greeting: 'You reached Sam.' })
    expect(hears(SAMS)).toBe('You reached Sam.')
    expect((await speak(SAM, SAM)).http).toBe(200)
    const sams = hears(SAMS)
    expect([sams === everybodys, sams, hears(MAIN)]).toEqual([false, expect.stringMatching(/\.wav$/), everybodys])
    await speak(SAM, SAMS); expect(hears(SAMS)).not.toBe(sams)
    // Back to what is written, one after the other, and nothing is left over at Twilio.
    for (const key of [SAMS, SAM, 'all']) expect((await phone(FIRST_ID, 'DELETE', `/greetings/${encodeURIComponent(key)}`)).http).toBe(200)
    expect([hears(SAMS), hears(MAIN)]).toEqual(['You reached Sam.', expect.stringMatching(/^Sorry/)])
    expect([[...fake.services.values()].filter(s => /greeting/.test(s.name)).length, get("select count(*) n from files where folder = 'Greetings'").n]).toEqual([0, 0])
  })
  it('goes with its person when the number gets another one', async () => {
    await phone(ADA, 'PATCH', `/lines/${lineOf(SAMS).sid}`, { memberId: SAM }); await speak(SAM, SAM)
    expect(hears(SAMS)).toMatch(/\.wav$/)
    await phone(ADA, 'PATCH', `/lines/${lineOf(SAMS).sid}`, { memberId: KIM }); await sendRingPlans()
    expect(hears(SAMS)).toMatch(/^Sorry/)
  })
  it('of the number itself stays with whoever had it, written or spoken, also when they leave the team, and is back when they are', async () => {
    const give = (memberId: string | null, more = {}) => phone(ADA, 'PATCH', `/lines/${lineOf(SAMS).sid}`, { memberId, ...more }), shown = async () => { const { lines, spoken } = await phone(ADA, 'GET', '/status'); return [lines.find((l: any) => l.number === SAMS).greeting, !!spoken[SAMS]] }
    const greetingsThere = () => [...fake.services.values()].filter(s => /greeting/.test(s.name)).length
    // Written while it was everybody's, or by the one person there was.
    await give(null, { greeting: 'Hi, this is Robin.' }); await give(SAM)
    expect([hears(SAMS), await shown()]).toEqual([expect.stringMatching(/^Sorry/), [null, false]])
    await give(SAM, { greeting: 'Hi, this is Sam.' }); expect(hears(SAMS)).toBe('Hi, this is Sam.')
    for (const next of [KIM, null]) { await give(next); expect([hears(SAMS), await shown()]).toEqual([expect.stringMatching(/^Sorry/), [null, false]]) }
    await give(SAM); expect([(await speak(SAM, SAMS)).http, hears(SAMS), await shown()]).toEqual([200, expect.stringMatching(/\.wav$/), ['Hi, this is Sam.', true]])
    await give(KIM); expect([hears(SAMS), await shown()]).toEqual([expect.stringMatching(/^Sorry/), [null, false]])
    // Given back by mistake or not, it is theirs.
    await give(SAM); expect(hears(SAMS)).toMatch(/\.wav$/)
    expect((await say(ADA, 'POST', `/team/${SAM}/leave`, { to: { kind: 'member', id: KIM } })).http).toBe(200); await sendRingPlans()
    expect([get('select member_id from numbers where number = ?', SAMS).member_id, hears(SAMS), greetingsThere()]).toEqual([KIM, expect.stringMatching(/^Sorry/), 1])
    expect((await say(ADA, 'POST', `/team/${SAM}/back`)).http).toBe(200); await sendRingPlans()
    expect(hears(SAMS)).toMatch(/\.wav$/)
    // Nobody can bring them back any more, so their voice goes too.
    savePerson(SAM, { status: 'left', leftAt: Date.now() }); await dropOldGreetings(Date.now() + 31 * 86_400_000)
    expect(greetingsThere()).toBe(0)
  })
  it('is everybody\'s own to change, and what is for all is the owner\'s', async () => {
    expect([(await speak(SAM, KIM)).http, (await speak(SAM, MAIN)).http, (await speak(ADA, 'all')).http, (await speak(ADA, KIM)).http]).toEqual([403, 403, 403, 200])
  })
  it('stays as it was when Twilio fails or the file is no recording', async () => {
    await speak(FIRST_ID, 'all'); const before = hears(MAIN), services = fake.services.size
    for (const data of [Buffer.from('hello'), wav(0.2), wav(130), wav(2, 44_100)]) expect((await speak(FIRST_ID, 'all', data)).http).toBe(400)
    fake.break(/POST .*Variables/, 'fail')
    expect((await speak(FIRST_ID, 'all')).http).toBe(502)
    expect([hears(MAIN), fake.services.size]).toEqual([before, services])
  })
})

describe('when something is wrong with the script', () => {
  const calling = (scripts: Record<string, string>) => { net = playCalls(fake, { scripts: { '/message': 'exports.handler = (c, e, cb) => { const t = new Twilio.twiml.VoiceResponse(); t.say("second"); t.record({ action: "/message?step=done" }); cb(null, t) }', ...scripts } }); return net.callIn(CUSTOMER, MAIN) }
  it('a caller gets to leave a message, whatever it is', () => {
    expect([at(MAIN).voice_fallback_url, at(MAIN).voice_fallback_method]).toEqual([`https://${getState()!.domain}/message`, 'POST'])
    // Something in it breaks: it takes the message itself. It does not even start, or is not there: Twilio asks the second address.
    expect(calling({ '/voice': VOICE_FUNCTION.replace('const run = function (context, event, twiml) {', '$& if (!event.step) nonsense.here();') }).heard).toEqual([expect.stringMatching(/^Sorry/), 'beep'])
    for (const broken of ['this is no script', 'exports.handler = () => { throw new Error("no") }', '']) expect(calling({ '/voice': broken }).heard).toEqual(['second', 'beep'])
  })
  it('the number gets its old second address back', async () => {
    const row = at(MAIN)
    await phone(FIRST_ID, 'POST', `/lines/${lineOf(MAIN).sid}/leave`)
    // Twilio's demo had none, so there is nothing to go back to but what stood there.
    expect([row.voice_url, row.voice_fallback_url]).toEqual(['https://demo.twilio.com/welcome/voice/', 'https://example.com/before'])
  })
})

describe('one person alone', () => {
  beforeEach(async () => { sqlite.exec("delete from members where id <> 'owner'"); savePerson(FIRST_ID, { phone: '+14155550123' }) })
  it('has a greeting and their own phone as well, and an older script is brought up to date for it', async () => {
    changeState(s => { s.script = 3 }); await sendRingPlans(); expect(fake.requests).toEqual([])
    expect((await say(FIRST_ID, 'PATCH', `/team/${FIRST_ID}`, { ringPhone: true })).http).toBe(200); await sendRingPlans()
    expect([getState()!.script, at(MAIN).voice_url]).toEqual([SCRIPT, expect.stringMatching(/\?ring=0_p14155550123$/)])
    const customer = net.callIn(CUSTOMER, MAIN); net.press(net.pickUp('+14155550123'), '1'); net.pass(20); net.hangUp(customer); await written()
    expect(logged()).toMatchObject([{ status: 'completed', who: null, sec: 20 }])
    await say(FIRST_ID, 'PATCH', `/team/${FIRST_ID}`, { ringPhone: false }); await sendRingPlans()
    expect(at(MAIN).voice_url).toBe(`https://${getState()!.domain}/voice`)
  })
  const OTHER = '+14155550144', plan = (ring: unknown) => phone(FIRST_ID, 'PATCH', `/lines/${lineOf(MAIN).sid}`, { ring }), asked = () => at(MAIN).voice_url.split('?ring=')[1]
  it('can have calls ring here and then on another phone, and an older script is brought up to date for it', async () => {
    changeState(s => { s.script = 6 })
    expect(await plan([[FIRST_ID], [OTHER]])).toMatchObject({ http: 200, lines: expect.arrayContaining([expect.objectContaining({ number: MAIN, ring: [[FIRST_ID], [OTHER]] })]) })
    expect([getState()!.script, asked()]).toEqual([SCRIPT, '0-p14155550144'])
    const customer = net.callIn(CUSTOMER, MAIN)
    expect(net.ringing()).toEqual([browser(FIRST_ID)])
    net.timeOut(customer); expect(net.ringing()).toEqual([OTHER])
    const other = net.pickUp(OTHER); expect([other.row.from, other.heard[0], net.talksTo(customer)]).toEqual([MAIN, expect.stringMatching(/^Press 1/), undefined])
    net.press(other, '1'); expect(net.talksTo(customer)).toBe(OTHER)
    net.pass(20); net.hangUp(customer); await written()
    expect(logged()).toMatchObject([{ status: 'completed', who: null, sec: 20 }])
  })
  it('can have only another phone ring, whose voicemail does not get the caller', async () => {
    await plan([[OTHER]]); expect(asked()).toBe('p14155550144')
    const customer = net.callIn(CUSTOMER, MAIN); expect(net.ringing()).toEqual([OTHER])
    net.silence(net.pickUp(OTHER)); if (net.ringing().length) net.timeOut(customer)
    expect(customer.heard.at(-1)).toBe('beep')
  })
  it('has the other phone ring only in their hours, and Twilio knows them, so it is right with the computer off', async () => {
    const day = [{ start: '09:00', end: '17:00' }], there = () => [...fake.services.values()].flatMap(s => s.variables).find((v: any) => v.key === 'HOURS_0')?.value, MINE = `${OTHER}@${FIRST_ID}`
    await say(FIRST_ID, 'PATCH', '/me', { timezone: 'America/New_York', hours: { mon: day, tue: day } })
    await plan([[FIRST_ID, OTHER]]); expect([asked(), there()]).toEqual(['0_p14155550144', undefined])
    await plan([[FIRST_ID, MINE]]); expect([asked(), there()]).toEqual(['0_p14155550144h0', 'America/New_York 09:00-17:00MonTue'])
    const rings = (at: string) => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) }); try { const c = net.callIn(CUSTOMER, MAIN), who = net.ringing(); net.hangUp(c); return who } finally { vi.useRealTimers() } }
    expect(['2026-12-07T14:00Z', '2026-12-07T21:59Z', '2026-12-07T22:00Z', '2026-12-09T17:00Z'].map(rings)).toEqual([[browser(FIRST_ID), OTHER], [browser(FIRST_ID), OTHER], [browser(FIRST_ID)], [browser(FIRST_ID)]])
    await plan([[MINE]]); expect(rings('2026-12-07T23:00Z')).toEqual([])
    await say(FIRST_ID, 'PATCH', '/me', { hours: { wed: day } }); await sendRingPlans(); expect(there()).toBe('America/New_York 09:00-17:00Wed')
    await plan(null); expect(there()).toBeUndefined()
  })
  it('takes no phone abroad, none of its own numbers and no half one', async () => {
    for (const [to, error] of [['+442079460123', /US and Canada/], [MAIN, /CRM itself/], ['+1415', /whole phone number/]] as const) expect(await plan([[FIRST_ID, to]])).toMatchObject({ http: 400, error: expect.stringMatching(error) })
    expect(at(MAIN).voice_url).toBe(`https://${getState()!.domain}/voice`)
  })
})
