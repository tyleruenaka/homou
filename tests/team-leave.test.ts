import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RULES } from '../server/db/eyes.ts'
import { sqlite } from '../server/db/index.ts'
import { eventsSettled, onEvent, type CrmEvent } from '../server/lib/bus.ts'
import { getSetting } from '../server/lib/settings.ts'
import { senderOf } from '../server/providers/google.ts'
import { countConversations } from '../server/services/conversations.ts'
import { finishLeaving, has, inPlaceOf } from '../server/services/leave.ts'
import { memberOf } from '../server/services/members.ts'
import { ringPlan } from '../server/services/phone-numbers.ts'
import { newSession } from '../server/services/sign-in.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { FIRST_ID, type Leaving } from '../shared/team.ts'
import { ADA, ask, changedRows, changeKim, DAY, HOUR, KIM, makeTeam, NOW, put, SAM, SETS, SHARED, snapshot } from './team-world.ts'

/** Somebody leaves the team: everything they have goes to somebody else in the same moment, nothing goes on in their name, and all of it can be taken back. */
const LINE = '+14155550100', KIMS = '+14155550111'
const get = (q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as any, all = (q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as any[], pluck = (q: string, ...v: unknown[]) => sqlite.prepare(q).pluck().get(...v) as any
const json = (q: string, ...v: unknown[]) => JSON.parse(pluck(q, ...v))
const how = (to: Leaving['to'], more: Partial<Leaving> = {}) => ({ to, ...more })
const SAMS = { kind: 'member', id: SAM } as const
const leave = async (body: object = how(SAMS), as: string = ADA, id = KIM) => { const res = await ask(as, 'POST', `/team/${id}/leave`, body); return { status: res.status, json: await res.json() as any } }
const back = async (as: string = ADA, id = KIM) => { const res = await ask(as, 'POST', `/team/${id}/back`); return { status: res.status, json: await res.json() as any } }
const heard: CrmEvent[] = []

/** Every place there is that can name Kim, filled in. */
function everywhere() {
  const named = (value: unknown) => ({ match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value }] })
  put('custom_fields', { id: 'mgr', object: 'contact', key: 'manager', name: 'Manager', type: 'member' }); put('custom_fields', { id: 'mgr2', object: 'opportunity', key: 'closer', name: 'Closer', type: 'member' }); put('custom_fields', { id: 'mgr3', object: 'company', key: 'closer', name: 'Closer', type: 'member' })
  sqlite.prepare("update contacts set custom = json_object('manager', ?, 'budget', 'x') where id = ?").run(KIM, SETS.nobody.contact)
  sqlite.prepare("update opportunities set custom = json_object('closer', ?) where id = ?").run(KIM, SETS.nobody.deal)
  sqlite.prepare("update companies set custom = json_object('closer', ?) where id = ?").run(KIM, SETS.nobody.company)
  put('contact_followers', { contact_id: SETS.nobody.contact, member_id: KIM, why: 'hand' }); put('contact_followers', { contact_id: SETS.sam.contact, member_id: KIM, why: 'mention' }); put('contact_followers', { contact_id: SETS.kim.contact, member_id: KIM, why: 'task' })
  put('numbers', { number: KIMS, member_id: KIM }); put('numbers', { number: LINE, ring: [[KIM, FIRST_ID], [KIM, `+14155550199@${KIM}`], 'everyone'] })
  sqlite.prepare('update calendars set team = ?, conflict_ids = ?, google_calendar_id = ? where id = ?').run(JSON.stringify({ mode: 'one', people: [{ id: KIM, share: 1, place: 'https://example.com/kims-room' }], shareBy: 'free', assignedFirst: true, assignContact: true, keepPerson: true, guestPicks: false }), JSON.stringify([`${SETS.kim.box}/primary`]), `${SETS.kim.box}/primary`, SHARED.calendar)
  sqlite.prepare('update appointments set location = ? where id = ?').run('https://example.com/kims-room', SETS.kim.meeting)
  sqlite.prepare('update appointments set with_ids = ? where id = ?').run(JSON.stringify([KIM, ADA]), SETS.nobody.meeting)
  const graph = { triggers: [{ id: 't', type: 'teammate_answered', config: { people: [KIM] }, filters: named([KIM]) }], steps: [
    { id: 'assign', type: 'assign', config: { to: { kind: 'shared', people: [{ id: KIM, share: 60 }, { id: ADA, share: 40 }], skipAway: true } } }, { id: 'email', type: 'send_email', config: { subject: 'Hi', html: '<p>Hi</p>', wordingId: 'a' } }, { id: 'tell', type: 'notify', config: { who: { kind: 'members', ids: [KIM] } } },
    { id: 'text', type: 'send_sms', config: { body: 'Hi', sendAs: { kind: 'member', id: KIM, otherwise: 'skip' } } }, { id: 'if', type: 'if_else', config: {}, branches: [{ id: 'yes', name: 'Yes', filters: named([KIM]), steps: [{ id: 'field', type: 'update_contact', config: { fields: [{ field: 'contact.manager', value: KIM }] } }] }, { id: 'no', name: 'No', steps: [] }] },
  ] }
  put('workflows', { id: 'kims', name: "Kim's follow up", status: 'published', draft: graph, settings: { allowReentry: true, email: { sendAs: { kind: 'assigned', otherwise: { id: KIM } } } }, version_id: 'live', member_id: KIM })
  put('workflow_versions', { id: 'live', workflow_id: 'kims', version: 2, graph, settings: {}, member_id: KIM }); put('workflow_versions', { id: 'old', workflow_id: 'kims', version: 1, graph, settings: {}, member_id: KIM })
  sqlite.prepare('update workflow_runs set wait_for = ? where id = ?').run(JSON.stringify({ type: 'conditions', filters: named([KIM]) }), SETS.sam.run)
  put('agents', { id: 'kims', name: "Kim's agent", instructions: 'x', trigger: { type: 'event', event: 'message.received', filters: named([KIM]) }, scope: { sendAs: { kind: 'member', id: KIM, otherwise: 'usual' } }, hand_to: { kind: 'members', ids: [KIM, SAM] }, member_id: KIM, enabled: true })
  put('smart_lists', { id: 'ours', name: "Kim's people", filters: named([KIM]) })
  put('settings', { key: 'new_contacts', value: { to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: true }, ownNumber: true } }); put('settings', { key: 'widget', value: { on: true, newContacts: { kind: 'member', id: KIM } } })
  put('settings', { key: 'to_many', value: { 'many:1': { at: NOW, by: KIM } } })
  put('approvals', { id: 'as-kim', contact_id: SETS.sam.contact, tool: 'send_sms', args: { contactId: SETS.sam.contact, body: 'Hi', as: { kind: 'member', id: KIM, otherwise: 'usual' } }, title: 'Text', asked_id: KIM })
  put('turns', { list_id: 'new', member_id: KIM, given: 4, last_at: 1 })
  // Kim looks after something of Ada's, who is away.
  put('tasks', { id: 'adas', title: "Ada's task", assigned_id: KIM })
  put('assign_log', { id: 'away', at: NOW, why: 'away', from_id: ADA, to_id: KIM, items: { tasks: [['adas', ADA, KIM]] } })
}
/** Every column of every table in which this id stands. */
const names = (id: string) => Object.keys(RULES).flatMap(t => (sqlite.pragma(`table_info(${t})`) as { name: string }[]).flatMap(c => { const n = pluck(`select count(*) from ${t} where instr("${c.name}", ?)`, id); return n ? [`${t}.${c.name}`] : [] })).sort()

beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.stubGlobal('fetch', () => Promise.reject(new Error('No test reaches the internet'))); makeTeam('own'); stopAll(); onEvent(e => { heard.push(e) }) })
beforeEach(() => { sqlite.exec('savepoint one'); heard.length = 0 })
afterEach(async () => { await finishLeaving(); await eventsSettled(); sqlite.exec('rollback to one'); sqlite.exec('release one') })

describe('somebody else in their place', () => {
  const [K, L, J, A] = ['kim', 'lee', 'jo', 'ana'], one = (v: unknown) => inPlaceOf(v, K, [L]), both = (v: unknown) => inPlaceOf(v, K, [L, J]), none = (v: unknown) => inPlaceOf(v, K, [])
  it('works in a step, wherever somebody is named', () => {
    expect([one, both, none].map(f => f({ to: { kind: 'member', id: K } }))).toEqual([{ to: { kind: 'member', id: L } }, { to: { kind: 'shared', people: [{ id: L, share: 1 }, { id: J, share: 1 }], skipAway: true } }, { to: { kind: 'nobody' } }])
    expect([one, both, none].map(f => f({ sendAs: { kind: 'member', id: K, otherwise: 'skip' } }))).toEqual([{ sendAs: { kind: 'member', id: L, otherwise: 'skip' } }, { sendAs: { kind: 'assigned', otherwise: 'skip' } }, { sendAs: { kind: 'usual' } }])
    expect([one, both, none].map(f => f({ kind: 'assigned', otherwise: { id: K } }))).toEqual([{ kind: 'assigned', otherwise: { id: L } }, { kind: 'assigned', otherwise: { id: L } }, { kind: 'assigned', otherwise: 'usual' }])
    expect([one, both, none].map(f => f({ kind: 'members', ids: [K] }))).toEqual([{ kind: 'members', ids: [L] }, { kind: 'members', ids: [L, J] }, { kind: 'admins' }])
    expect(one({ kind: 'members', ids: [L, K] })).toEqual({ kind: 'members', ids: [L] })
  })
  it('keeps shares adding up to a hundred, and everybody the same the same', () => {
    const people = [{ id: K, share: 41, priority: 1 }, { id: A, share: 59 }], sum = (v: { people: { share: number }[] }) => v.people.reduce((n, p) => n + p.share, 0)
    expect(one({ kind: 'shared', people })).toEqual({ kind: 'shared', people: [{ id: A, share: 59 }, { id: L, share: 41, priority: 1 }] })
    expect(both({ kind: 'shared', people }).people).toEqual([{ id: A, share: 59 }, { id: L, share: 21, priority: 1 }, { id: J, share: 20, priority: 1 }])
    expect(none({ kind: 'shared', people })).toEqual({ kind: 'shared', people: [{ id: A, share: 100 }] })
    expect(inPlaceOf({ kind: 'shared', people }, K, [A])).toEqual({ kind: 'shared', people: [{ id: A, share: 100 }] })
    expect([one, both, none].map(f => sum(f({ people: [{ id: K, share: 33 }, { id: A, share: 33 }, { id: L, share: 34 }] })))).toEqual([100, 100, 100])
    expect(one({ kind: 'shared', people: [{ id: K, share: 1 }, { id: L, share: 1 }, { id: A, share: 1 }] }).people).toEqual([{ id: L, share: 1 }, { id: A, share: 1 }])
    expect(none({ kind: 'shared', people: [{ id: K, share: 1 }] })).toEqual({ kind: 'nobody' })
  })
  it('never makes "Kim" into "anybody"', () => {
    const only = { config: { people: [K] }, filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: [K] }] } }
    expect(none(only)).toEqual(only)
    expect(both(only)).toEqual({ config: { people: [L, J] }, filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: [L, J] }] } })
    expect(none({ people: [K, A] })).toEqual({ people: [A] })
  })
})

describe('who may', () => {
  it('is an admin, never about an owner, and nobody removes themselves', async () => {
    expect((await leave(undefined, SAM)).status).toBe(403)
    expect((await leave(undefined, ADA, ADA)).status).toBe(403)
    expect((await leave(undefined, ADA, FIRST_ID)).status).toBe(403)
    sqlite.prepare("update members set role = 'admin' where id = ?").run(SAM)
    expect((await leave(how({ kind: 'nobody' }), ADA, SAM)).status).toBe(403)
    expect((await leave(how({ kind: 'nobody' }), FIRST_ID, SAM)).status).toBe(200)
    expect((await back(ADA, SAM)).status).toBe(403)
    expect((await back(FIRST_ID, SAM)).status).toBe(200)
  })
  it('has typed their password a short while ago', async () => {
    sqlite.prepare('update sessions set proved_at = proved_at - 3600000 where member_id = ?').run(ADA)
    expect(await leave()).toMatchObject({ status: 403, json: { code: 'prove' } })
    expect(memberOf(KIM)!.status).toBe('active')
  })
  it('cannot give anything to somebody who is not here, and then nothing has happened', async () => {
    const before = snapshot()
    for (const to of [{ kind: 'member', id: KIM }, { kind: 'member', id: 'nobody-by-this-id' }, { kind: 'shared', people: [{ id: KIM, share: 1 }], skipAway: false }]) expect((await leave(how(to as Leaving['to']))).status, JSON.stringify(to)).toBeGreaterThan(399)
    expect(changedRows(before, snapshot(), true)).toEqual([])
    expect((await ask(KIM, 'GET', '/me')).status).toBe(200)
  })
})

describe('leaving', () => {
  it('counts what somebody has', async () => {
    everywhere()
    expect(await (await ask(ADA, 'GET', `/team/${KIM}/has`)).json()).toEqual({ contacts: 1, companies: 1, opportunities: 1, tasks: 3, appointments: 2, waiting: 2, messages: 1, numbers: 2, mailboxes: 1, automations: 1, agents: 1, calendars: 1 })
    expect((await ask(SAM, 'GET', `/team/${KIM}/has`)).status).toBe(403)
  })
  it('ends every sign-in at once, and with it whatever they had open', async () => {
    const { row } = newSession(KIM, { device: null, ip: null }); put('sessions', { id: row.id, member_id: KIM, seen_at: 1, ends_at: NOW + DAY }); put('links', { id: 'l', kind: 'reset', token_hash: 'x', member_id: KIM, by_id: ADA, expires_at: NOW + DAY })
    expect((await ask(KIM, 'GET', '/contacts')).status).toBe(200)
    expect(await leave()).toEqual({ status: 200, json: { clashes: 0 } })
    expect((await ask(KIM, 'GET', '/contacts')).status).toBe(401)
    expect(pluck('select count(*) from sessions where member_id = ?', KIM)).toBe(0)
    expect(pluck("select revoked_at from links where id = 'l'")).toBeGreaterThan(0)
  })
  it('leaves nobody behind who still names them, except for what they did', async () => {
    everywhere()
    expect((await leave()).status).toBe(200); await finishLeaving()
    expect(memberOf(KIM)).toMatchObject({ status: 'left', leaving: null })
    // What is on this list is their past, or theirs alone. The same as in tests/net.test.ts.
    expect(names(KIM).filter(c => !/^(tasks|appointments|messages|notes|calls|files|activities|ai_runs|ai_threads|smart_lists|dashboards|templates|workflow_versions|workflow_people|email_sends|notifications|trash|conversation_marks|audit)\.member_id$/.test(c))).toEqual([
      'activities.meta', 'assign_log.from_id', 'assign_log.items', 'assign_log.to_id', 'audit.about', 'members.id', 'opportunities.assigned_id', 'settings.key', 'tasks.assigned_id', 'workflow_versions.graph',
    ])
    // Only the lost deal, the task that is done, and the old version nobody is in.
    expect(all('select status from opportunities where assigned_id = ?', KIM)).toEqual([{ status: 'lost' }])
    expect(pluck('select count(*) from tasks where assigned_id = ? and completed_at is null', KIM)).toBe(0)
    expect(all("select id from workflow_versions where instr(graph, ?)", KIM)).toEqual([{ id: 'old' }])
  })
  it('puts one person into every place', async () => {
    everywhere(); await leave(); await finishLeaving()
    const s = SETS.kim
    expect([['contacts', s.contact], ['companies', s.company], ['opportunities', s.deal], ['tasks', s.task], ['tasks', s.loose], ['appointments', s.meeting], ['contacts', s.deleted]].map(([t, id]) => pluck(`select assigned_id from main.${t} where id = ?`, id))).toEqual(Array(7).fill(SAM))
    // Their own room is not Sam's, so it is where the type says.
    expect(get('select location, with_ids from appointments where id = ?', s.meeting)).toEqual({ location: 'Google Meet', with_ids: '[]' })
    expect(json('select with_ids from appointments where id = ?', SETS.nobody.meeting)).toEqual([SAM, ADA])
    expect(all('select contact_id, why from contact_followers where member_id = ? order by why', SAM)).toEqual([{ contact_id: SETS.nobody.contact, why: 'hand' }])
    expect([get('select * from numbers where number = ?', KIMS), json('select ring from numbers where number = ?', LINE)]).toMatchObject([{ member_id: SAM }, [[SAM, FIRST_ID], [SAM, `+14155550199@${SAM}`], 'everyone']])
    expect(get('select team, conflict_ids, google_calendar_id from calendars where id = ?', SHARED.calendar)).toMatchObject({ team: expect.stringContaining(`"mode":"one","people":[{"id":"${SAM}","share":1}]`), conflict_ids: null, google_calendar_id: null })
    const [draft, live, settings] = [json("select draft from workflows where id = 'kims'"), json("select graph from workflow_versions where id = 'live'"), json("select settings from workflows where id = 'kims'")]
    expect(live).toEqual(draft)
    expect(draft.triggers[0]).toMatchObject({ config: { people: [SAM] }, filters: { conditions: [{ value: [SAM] }] } })
    expect(draft.steps.map((x: any) => x.config)).toEqual([{ to: { kind: 'shared', people: [{ id: ADA, share: 40 }, { id: SAM, share: 60 }], skipAway: true } }, { subject: 'Hi', html: '<p>Hi</p>', wordingId: 'a' }, { who: { kind: 'members', ids: [SAM] } }, { body: 'Hi', sendAs: { kind: 'member', id: SAM, otherwise: 'skip' } }, {}])
    expect(draft.steps[4].branches[0]).toMatchObject({ filters: { conditions: [{ value: [SAM] }] }, steps: [{ config: { fields: [{ value: SAM }] } }] })
    expect([settings.email.sendAs, get("select member_id, edited_id from workflows where id = 'kims'")]).toEqual([{ kind: 'assigned', otherwise: { id: SAM } }, { member_id: SAM, edited_id: ADA }])
    expect(get("select member_id, hand_to, scope, enabled from agents where id = 'kims'")).toEqual({ member_id: SAM, hand_to: JSON.stringify({ kind: 'members', ids: [SAM] }), scope: JSON.stringify({ sendAs: { kind: 'member', id: SAM, otherwise: 'usual' } }), enabled: 1 })
    expect([getSetting('new_contacts'), getSetting('widget'), getSetting('to_many')]).toEqual([{ to: { kind: 'shared', people: [{ id: SAM, share: 1 }], skipAway: true }, ownNumber: true }, { on: true, newContacts: { kind: 'member', id: SAM } }, { 'many:1': { at: NOW, by: SAM } }])
    expect([json('select custom from contacts where id = ?', SETS.nobody.contact), json('select custom from opportunities where id = ?', SETS.nobody.deal)]).toEqual([{ manager: SAM, budget: 'x' }, { closer: SAM }])
    expect(get("select asked_id, args from approvals where id = 'as-kim'")).toEqual({ asked_id: SAM, args: expect.stringContaining(`"as":{"kind":"member","id":"${SAM}"`) })
    expect(get('select member_id, name, signature from mailboxes where id = ?', s.box)).toEqual({ member_id: SAM, name: '', signature: null })
    // The message that waits goes out from Sam, who has the contact now.
    expect(get('select member_id, status from messages where id = ?', s.planned)).toEqual({ member_id: SAM, status: 'scheduled' })
  })
  it('sets no automation off, and tells whoever got it once', async () => {
    everywhere(); await leave()
    await eventsSettled()
    expect(heard.filter(e => e.type.endsWith('.updated')).map(e => e.depth).every(d => d === 99)).toBe(true)
    expect(all("select title, body, kind from notifications where member_id = ? and kind = 'given'", SAM)).toEqual([{ kind: 'given', title: 'Kim Lee left the team. What Kim had is yours now', body: '1 contact, 1 company, 1 opportunity, 3 tasks and 1 meeting. 1 phone number. 1 automation, 1 AI agent and 1 appointment type' }])
    expect(all("select what, about, member_id from audit where what = 'left'")).toEqual([{ what: 'left', about: KIM, member_id: ADA }])
  })
  it('gives back to whoever is away what they looked after, from whoever has it now', async () => {
    everywhere(); await leave()
    expect(pluck("select assigned_id from tasks where id = 'adas'")).toBe(SAM)
    expect(await (await ask(FIRST_ID, 'DELETE', `/team/${ADA}/cover`)).json()).toEqual({ back: 1, left: 0 })
    expect(pluck("select assigned_id from tasks where id = 'adas'")).toBe(ADA)
  })
  it('leaves only what waited for them as new, not everything they ever read', async () => {
    const inbox = (n: number, at: number, read: number | null) => { const c = `c${n}`; put('contacts', { id: c, first_name: c, assigned_id: KIM }); put('conversations', { id: `t${n}`, contact_id: c, unread: 1, last_message_at: at, last_inbound_at: at }); if (read) put('conversation_marks', { conversation_id: `t${n}`, member_id: KIM, read_at: read }) }
    changeKim({ joined_at: NOW - 30 * DAY }); sqlite.prepare('update members set joined_at = ? where id = ?').run(NOW - 60 * DAY, SAM)
    inbox(1, NOW - 40 * DAY, null); inbox(2, NOW - 10 * DAY, NOW - 9 * DAY); inbox(3, NOW - 2 * DAY, NOW - 9 * DAY); inbox(4, NOW - 2 * DAY, null); inbox(5, NOW - 2 * DAY, NOW)
    put('conversation_marks', { conversation_id: 't5', member_id: SAM, read_at: 0 })
    const unread = async (who: string) => ((await (await ask(who, 'GET', '/conversations?view=unread&who=me')).json()) as { id: string }[]).map(c => c.id).filter(x => /^t\d$/.test(x)).sort(), theirs = await unread(KIM)
    expect(theirs).toEqual(['t3', 't4'])
    await leave()
    expect(await unread(SAM)).toEqual(['t3', 't4', 't5'])
    await back()
    await leave(how({ kind: 'member', id: FIRST_ID }))
    expect(await unread(FIRST_ID)).toEqual(['t3', 't4'])
  })
  it('stops what they had asked AI', async () => {
    put('ai_runs', { id: 'mine', kind: 'assistant', thread_id: 'x', status: 'needs_approval', member_id: KIM, steps: [] }); put('approvals', { id: 'q', run_id: 'mine', tool: 'send_sms', args: { contactId: SETS.kim.contact, body: 'Hi' }, title: 'Text' })
    const { agentRun, question } = SETS.kim
    put('settings', { key: `ai_held:${agentRun}`, value: { runId: agentRun, by: KIM, who: KIM, prompt: 'x', from: 0 } })
    await leave(); await eventsSettled()
    // An agent they set off goes on for whoever has the contact.
    expect([get('select status, member_id from ai_runs where id = ?', agentRun), get('select status, asked_id from approvals where id = ?', question), getSetting(`ai_held:${agentRun}`)]).toEqual([{ status: 'needs_approval', member_id: SAM }, { status: 'pending', asked_id: SAM }, { runId: agentRun, by: SAM, who: SAM, prompt: 'x', from: 0 }])
    expect(get("select status, result from approvals where id = 'q'")).toEqual({ status: 'expired', result: 'Kim Lee left the team' })
    expect(pluck("select status from ai_runs where id = 'mine'")).toBe('failed')
  })
  it('never signs an email with their name again', async () => {
    changeKim({ signature: 'Best, Kim' })
    expect(senderOf(SETS.kim.box, KIM).name).toBe('kim')
    await leave()
    expect([senderOf(SETS.kim.box, KIM), senderOf(null, KIM)]).toEqual([{ name: 'Acme', signature: '' }, { name: 'Acme', signature: '' }])
    await finishLeaving()
    expect(senderOf(SETS.kim.box, SAM).name).toBe('Sam Rivera')
  })
})

describe('choices', () => {
  it('shares everything out, and a deal, a task and a meeting go along with their contact', async () => {
    for (let i = 0; i < 9; i++) { put('contacts', { id: `s${i}`, first_name: `S${i}`, assigned_id: KIM }); put('tasks', { id: `st${i}`, title: 'x', contact_id: `s${i}`, assigned_id: KIM }); put('opportunities', { id: `so${i}`, name: 'x', contact_id: `s${i}`, pipeline_id: SHARED.pipeline, stage_id: SHARED.stage, assigned_id: KIM }) }
    put('numbers', { number: KIMS, member_id: KIM })
    await leave(how({ kind: 'shared', people: [{ id: SAM, share: 1 }, { id: ADA, share: 1 }], skipAway: false })); await finishLeaving()
    const count = Object.fromEntries(all('select assigned_id id, count(*) n from contacts where assigned_id is not null and (id like ? or id = ?) group by 1', 's_', SETS.kim.contact).map(r => [r.id, r.n]))
    expect(count).toEqual({ [SAM]: 5, [ADA]: 5 })
    expect(pluck('select count(*) from tasks t join contacts c on c.id = t.contact_id where t.id like ? and t.assigned_id is not c.assigned_id', 'st_')).toBe(0)
    expect(pluck('select count(*) from opportunities t join contacts c on c.id = t.contact_id where t.id like ? and t.assigned_id is not c.assigned_id', 'so_')).toBe(0)
    // One number for two people: everybody may use it, and it rings with both.
    expect(get('select member_id, ring from numbers where number = ?', KIMS)).toEqual({ member_id: null, ring: JSON.stringify([[SAM, ADA]]) })
    expect(pluck('select member_id from mailboxes where id = ?', SETS.kim.box)).toBeNull()
  })
  it('gives one kind to somebody else', async () => {
    everywhere()
    await leave(how(SAMS, { split: { appointments: { kind: 'member', id: ADA }, numbers: { kind: 'nobody' }, named: { kind: 'member', id: FIRST_ID } } }))
    expect([pluck('select assigned_id from contacts where id = ?', SETS.kim.contact), pluck('select assigned_id from appointments where id = ?', SETS.kim.meeting), pluck('select member_id from numbers where number = ?', KIMS), pluck("select member_id from workflows where id = 'kims'")]).toEqual([SAM, ADA, null, FIRST_ID])
    expect(all("select member_id, body from notifications where kind = 'given' and created_at >= ? order by body", NOW)).toEqual([{ member_id: FIRST_ID, body: '1 automation, 1 AI agent and 1 appointment type' }, { member_id: SAM, body: '1 contact, 1 company, 1 opportunity and 3 tasks' }])
  })
  it('gives it to nobody, and then nothing starts for everybody', async () => {
    everywhere(); await leave(how({ kind: 'nobody' })); await finishLeaving()
    expect(pluck('select assigned_id from contacts where id = ?', SETS.kim.contact)).toBeNull()
    const { triggers, steps } = json("select draft from workflows where id = 'kims'")
    // The name stays where an empty list would mean anybody.
    expect(triggers[0]).toMatchObject({ config: { people: [KIM] }, filters: { conditions: [{ value: [KIM] }] } })
    expect(steps[0].config.to.people).toEqual([{ id: ADA, share: 100 }])
    expect([steps[2].config.who, steps[3].config.sendAs]).toEqual([{ kind: 'admins' }, { kind: 'usual' }])
    expect(pluck('select team from calendars where id = ?', SHARED.calendar)).toBeNull()
    expect(json('select ring from numbers where number = ?', LINE)).toEqual([[FIRST_ID], [`+14155550199@${FIRST_ID}`], 'everyone'])
  })
  it('leaves everything without anybody when nothing is chosen, and nothing stops because of it', async () => {
    everywhere()
    const s = SETS.kim, whose = () => [['contacts', s.contact], ['companies', s.company], ['opportunities', s.deal], ['tasks', s.task], ['tasks', s.loose], ['appointments', s.meeting]].map(([t, id]) => pluck(`select assigned_id from ${t} where id = ?`, id))
    expect(await leave({})).toEqual({ status: 200, json: { clashes: 0 } }); await finishLeaving(); await eventsSettled()
    expect(whose()).toEqual(Array(6).fill(null))
    expect(names(KIM).filter(c => /assigned_id|with_ids|numbers|agents|calendars|approvals/.test(c))).toEqual(['agents.trigger', 'opportunities.assigned_id', 'tasks.assigned_id'])
    expect(get('select status, start_at from appointments where id = ?', s.meeting)).toMatchObject({ status: 'confirmed', start_at: NOW + 2 * HOUR })
    expect(ringPlan(KIMS).groups).toEqual([[FIRST_ID]])
    expect([pluck("select status from workflows where id = 'kims'"), pluck("select enabled from agents where id = 'kims'"), pluck('select status from messages where id = ?', s.planned), pluck("select status from approvals where id = 'as-kim'")]).toEqual(['published', 1, 'scheduled', 'pending'])
    expect(all("select member_id, title, body from notifications where title like 'A meeting of%'")).toEqual([{ member_id: FIRST_ID, title: 'A meeting of Kim Lee has nobody now', body: 'Kim Lee left the team. Give it to somebody. Until then you are the one who is reminded.' }])
    expect((await back()).json).toMatchObject({ left: 0 })
    expect(whose()).toEqual(Array(6).fill(KIM))
  })
  it('has the first person ring in their place, when only another phone would be left', async () => {
    put('numbers', { number: KIMS, member_id: KIM, ring: [[KIM], ['+14155550144']] })
    await leave(how({ kind: 'nobody' })); await finishLeaving()
    expect(get('select member_id, ring from numbers where number = ?', KIMS)).toEqual({ member_id: null, ring: JSON.stringify([[FIRST_ID], ['+14155550144']]) })
  })
  it('stops planned messages without losing them', async () => {
    await leave(how(SAMS, { messages: 'stop' }))
    expect(get('select status, error, body from messages where id = ?', SETS.kim.planned)).toEqual({ status: 'failed', error: 'Kim Lee left the team before this went out.', body: 'Kimmarker planned' })
    expect((await back()).json).toMatchObject({ left: 0 })
    expect(get('select status, member_id from messages where id = ?', SETS.kim.planned)).toEqual({ status: 'scheduled', member_id: KIM })
  })
  it('pauses a message to many people instead of ending it halfway', async () => {
    put('settings', { key: 'to_many', value: { 'many:1': { at: NOW, by: KIM } } }); sqlite.prepare("update messages set run_id = 'many:1' where id = ?").run(SETS.kim.planned)
    await leave(how(SAMS, { messages: 'stop' }))
    expect([getSetting('to_many'), get('select status, member_id from messages where id = ?', SETS.kim.planned)]).toEqual([{ 'many:1': { at: NOW, by: SAM, state: 'paused', why: 'Kim Lee left the team' } }, { status: 'scheduled', member_id: SAM }])
  })
  it('ends the connection of the mailbox when told to', async () => {
    await leave(how(SAMS, { mailbox: 'disconnect' })); await finishLeaving()
    expect(get('select * from mailboxes where id = ?', SETS.kim.box)).toBeUndefined()
    expect(getSetting(`google_tokens:${SETS.kim.box}`)).toBeNull()
    expect(memberOf(KIM)!.status).toBe('left')
  })
})

describe('bringing somebody back', () => {
  /** Without what is written down about it, and what is read. */
  const rows = () => { const s = snapshot(); for (const k of [...s.keys()]) if (/^(audit|assign_log|activities|notifications|members|conversation_marks|turns|contact_followers|sessions|links) /.test(k)) s.delete(k); return new Map([...s].map(([k, v]) => [k, v.replace(/"(updated_at|edited_at)":\d+/g, '')])) }
  it('puts all of it back the way it was, at once or after everything was done', async () => {
    everywhere()
    const before = rows(), followed = all('select contact_id, why, created_at from contact_followers where member_id = ? order by contact_id', KIM)
    for (const done of [false, true]) {
      await leave(); if (done) await finishLeaving()
      expect(changedRows(before, rows()).length).toBeGreaterThan(20)
      expect((await back()).json).toMatchObject({ left: 0, link: true })
      expect(changedRows(before, rows(), true)).toEqual([])
      expect(all('select contact_id, why, created_at from contact_followers where member_id = ? order by contact_id', KIM)).toEqual(followed)
      expect(all('select contact_id from contact_followers where member_id = ?', SAM)).toEqual([])
      expect(memberOf(KIM)).toMatchObject({ status: 'invited', leftAt: null, leaving: null })
      changeKim({ status: 'active' })
    }
  })
  it('leaves alone what somebody changed since', async () => {
    everywhere(); await leave(); await finishLeaving()
    sqlite.prepare('update contacts set assigned_id = ? where id = ?').run(ADA, SETS.kim.contact); sqlite.prepare("update workflows set draft = json_set(draft, '$.steps[0].config.to.people[0].share', 41) where id = 'kims'").run()
    sqlite.prepare('update tasks set completed_at = ? where id = ?').run(NOW, SETS.kim.task); sqlite.prepare("update messages set status = 'sent' where id = ?").run(SETS.kim.planned)
    const { json: said } = await back()
    expect(said.left).toBe(4)
    expect([pluck('select assigned_id from contacts where id = ?', SETS.kim.contact), pluck('select assigned_id from tasks where id = ?', SETS.kim.task), pluck('select assigned_id from opportunities where id = ?', SETS.kim.deal), pluck('select member_id from messages where id = ?', SETS.kim.planned)]).toEqual([ADA, SAM, KIM, SAM])
    expect(json("select draft from workflows where id = 'kims'").steps[0].config.to.people[0].share).toBe(41)
  })
  it('lets them in with the password they had for ten minutes, and after that with a new link', async () => {
    put('member_logins', { member_id: KIM, password: 'hash' })
    await leave(); await finishLeaving()
    expect(pluck('select count(*) from member_logins where member_id = ?', KIM)).toBe(1)
    expect((await back()).json).toMatchObject({ link: false })
    expect(memberOf(KIM)!.status).toBe('active')
    await leave(); await finishLeaving(Date.now() + 11 * 60_000)
    expect(pluck('select count(*) from member_logins where member_id = ?', KIM)).toBe(0)
    expect((await back()).json).toMatchObject({ link: true })
    expect((await ask(ADA, 'POST', `/team/${KIM}/link`)).status).toBe(200)
  })
  it('works for thirty days, and after that they come back without their things', async () => {
    await leave(); await finishLeaving()
    sqlite.prepare("update assign_log set at = at - ? where why = 'leaving'").run(31 * DAY)
    expect((await back()).json).toEqual({ back: 0, left: 0, link: true })
    expect(pluck('select assigned_id from contacts where id = ?', SETS.kim.contact)).toBe(SAM)
    expect(await back()).toMatchObject({ status: 400 })
  })
  it('stands in the log as one line, and only the person comes back, not the line', async () => {
    await leave()
    const [line] = await (await ask(ADA, 'GET', '/team/log?what=given')).json() as any[]
    expect(line).toMatchObject({ what: 'given', about: SAM, detail: { why: 'leaving', fromId: KIM, counts: { contacts: 1, opportunities: 1, tasks: 2, appointments: 1 } } })
    expect(line.undoId).toBeUndefined()
    const { status, json: said } = await (async () => { const r = await ask(ADA, 'POST', `/assign/${line.id}/undo`); return { status: r.status, json: await r.json() as any } })()
    expect([status, said.error]).toEqual([409, expect.stringContaining('Bring them back')])
  })
})
describe('somebody is ill', () => {
  const wrote = async (contactId: string) => { const { receiveMessage } = await import('../server/services/messages.ts'); receiveMessage({ channel: 'sms', from: '+14155550110', contactId, to: LINE, body: 'Are you there?', provider: 'twilio', providerId: `SM${Math.random()}` }); await eventsSettled() }
  const heardBy = () => all("select member_id from notifications where title like 'Kimmarker Person texted%' order by member_id").map(n => n.member_id)
  it('and whoever looks after their things hears of their customers, or else the admins', async () => {
    await wrote(SETS.kim.contact)
    expect(heardBy()).toEqual([KIM])
    changeKim({ away_until: NOW + 3 * DAY }); sqlite.exec('delete from notifications')
    await wrote(SETS.kim.contact)
    expect(heardBy()).toEqual([ADA, KIM, FIRST_ID])
    sqlite.exec('delete from notifications')
    expect((await ask(ADA, 'POST', `/team/${KIM}/cover`, { to: SAMS })).status).toBe(200)
    // Sam has what cannot wait. Of somebody else of Kim's Sam hears when Sam may see them, and else the admins do.
    put('contacts', { id: 'other', first_name: 'Kimmarker', last_name: 'Person', assigned_id: KIM, phone: '+14155550119' }); sqlite.exec('delete from notifications')
    await wrote('other')
    expect(heardBy()).toEqual([ADA, KIM, FIRST_ID])
    sqlite.exec('delete from notifications'); sqlite.prepare("update members set sees = 'all' where id = ?").run(SAM)
    await wrote('other')
    expect(heardBy()).toEqual([KIM, SAM])
    // Shared out between two, both of them do.
    await ask(ADA, 'DELETE', `/team/${KIM}/cover`); sqlite.exec('delete from notifications')
    expect((await ask(ADA, 'POST', `/team/${KIM}/cover`, { to: { kind: 'shared', people: [{ id: SAM, share: 1 }, { id: ADA, share: 1 }], skipAway: true } })).status).toBe(200)
    sqlite.exec('delete from notifications'); put('contacts', { id: 'third', first_name: 'Kimmarker', last_name: 'Person', assigned_id: KIM, phone: '+14155550118' })
    await wrote('third')
    expect(heardBy()).toEqual([ADA, KIM, SAM])
  })
  it('and once they are back, whoever gave things away is told that they can go back', async () => {
    changeKim({ away_until: NOW + DAY })
    await ask(ADA, 'POST', `/team/${KIM}/cover`, { to: SAMS })
    await finishLeaving(NOW + HOUR)
    const told = () => all("select member_id, link from notifications where title = 'Kim is back'")
    expect(told()).toEqual([])
    await finishLeaving(NOW + 2 * DAY); await finishLeaving(NOW + 2 * DAY)
    expect(told()).toEqual([{ member_id: ADA, link: `/settings/team?person=${KIM}` }])
    expect((await (await ask(ADA, 'DELETE', `/team/${KIM}/cover`)).json() as any).back).toBeGreaterThan(0)
  })
})
it('says when a meeting is at a time when its new person has another one', async () => {
  sqlite.prepare('update appointments set start_at = ?, end_at = ? where id in (?, ?)').run(NOW + DAY, NOW + DAY + HOUR, SETS.kim.meeting, SETS.sam.meeting)
  expect((await leave()).json).toEqual({ clashes: 1 })
  expect(pluck("select body from notifications where kind = 'given' and member_id = ?", SAM)).toContain('1 meeting is at a time when you have another one')
})
it('nobody can be given anything who left, and their name stays', async () => {
  await leave(); await finishLeaving()
  expect((await ask(ADA, 'POST', '/assign', { what: 'contacts', ids: [SETS.sam.contact], to: { kind: 'member', id: KIM } })).status).toBe(404)
  expect((await (await ask(ADA, 'GET', '/me')).json() as any).team.at(-1)).toMatchObject({ id: KIM, name: 'Kim Lee', status: 'left' })
  expect(countConversations(KIM).all).toBe(0)
  expect(has(KIM)).toMatchObject({ contacts: 0, opportunities: 0, tasks: 0, messages: 0 })
})
