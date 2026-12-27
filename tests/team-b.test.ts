import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { asCrm, eventsSettled, onEvent, runAs, type CrmEvent } from '../server/lib/bus.ts'
import { assign, endFollowing, follow, followersOf, letFollowersGo, undoAssign, unfollow } from '../server/services/assign.ts'
import { setSetting } from '../server/lib/settings.ts'
import { undoWindow } from '../server/lib/undo.ts'
import { createContact, updateContact } from '../server/services/contacts.ts'
import { deliverMany } from '../server/services/many.ts'
import { eyesOf, memberOf } from '../server/services/members.ts'
import { releaseMoves } from '../server/services/opportunities.ts'
import { addStranger, isAPerson, staysOut } from '../server/services/strangers.ts'
import * as tasksOf from '../server/services/tasks.ts'
import { FIRST_ID } from '../shared/team.ts'
import { ASSIGNED, contactTargets, guessTargets, readCsv, toCsv, toRow } from '../web/src/features/contacts/csv.ts'
import { understand } from '../web/src/features/tasks/parse.ts'
import { whoseFilter } from '../web/src/features/records/whose.ts'
import { ADA, ask, changeKim, DAY, HOUR, KIM, makeTeam, NOW, put, SAM, SETS, SHARED } from './team-world.ts'

/** Records with people: whose they are, who follows, and what that lets somebody see. */
const get = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as T
const all = <T = Record<string, any>>(q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as T[]
/** The way a request of this person runs once the door let it in. */
const as = <T>(id: string, fn: () => T) => runAs({ actor: 'me', by: id, eyes: eyesOf(memberOf(id)!), looks: false, depth: 0 }, fn)
const person = (table: string, id: string) => get<{ assigned_id: string | null }>(`select assigned_id from ${table} where id = ?`, id).assigned_id
const news = (id: string) => all<{ title: string; link: string }>("select title, link from notifications where kind = 'given' and member_id = ? order by created_at", id)
const heard: CrmEvent[] = []
const ok = async (res: Response | Promise<Response>) => { const r = await res; expect(r.status, await r.clone().text()).toBe(200); return r.json() }

beforeAll(() => { makeTeam(); onEvent(e => { heard.push(e) }) })
beforeEach(() => { sqlite.exec('savepoint one'); heard.length = 0 })
afterEach(async () => { await eventsSettled(); sqlite.exec('rollback to one; release one') })

describe('giving things to somebody', () => {
  it('changes whose they are, writes it down once, and tells whoever got them', () => {
    const { kim, nobody } = SETS
    const done = as(ADA, () => assign({ what: 'contacts', ids: [kim.contact, nobody.contact], to: { kind: 'member', id: SAM } }))
    expect(done).toMatchObject({ given: { [SAM]: 2 }, gone: false })
    expect([person('contacts', kim.contact), person('contacts', nobody.contact)]).toEqual([SAM, SAM])
    expect(news(SAM)).toEqual([{ title: 'Ada Admin gave you 2 contacts', link: '/contacts' }])
    expect(get("select title, member_id, meta from activities where type = 'assigned' and contact_id = ?", kim.contact)).toMatchObject({ title: 'Given to Sam Rivera', member_id: ADA })
    expect(JSON.parse(get('select items from assign_log').items)).toEqual({ contacts: [[kim.contact, KIM, SAM], [nobody.contact, null, SAM]] })
    expect(news(ADA)).toEqual([])
  })
  it('names the one thing it is, and says nothing about what somebody gives to themselves', () => {
    as(ADA, () => assign({ what: 'opportunities', ids: [SETS.kim.deal], to: { kind: 'member', id: SAM } }))
    as(ADA, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: ADA } }))
    asCrm(() => runAs({ actor: 'workflow', by: null, depth: 0 }, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: SAM } })))
    expect(news(SAM)).toEqual([{ title: 'Ada Admin gave you the opportunity "Kimmarker deal"', link: `/opportunities?deal=${SETS.kim.deal}` }, { title: 'Freemarker Person is yours now', link: `/contacts/${SETS.nobody.contact}` }])
    expect(news(ADA)).toEqual([])
  })
  it('shares out exactly the way the window said, first from the top', async () => {
    const ids = Array.from({ length: 41 }, (_, i) => put('contacts', { id: `c-${i}`, first_name: `C${i}` })), people = [FIRST_ID, KIM, SAM].map(id => ({ id, share: 1 }))
    const body = { what: 'contacts', ids, to: { kind: 'shared', people, skipAway: false } }
    const said = await ok(ask(ADA, 'POST', '/assign/check', body))
    expect(said.given).toEqual({ [FIRST_ID]: 14, [KIM]: 14, [SAM]: 13 })
    expect((await ok(ask(ADA, 'POST', '/assign', body))).given).toEqual(said.given)
    expect(all("select assigned_id id, count(*) n from contacts where id like 'c-%' group by 1 order by 2 desc, 1")).toEqual([{ id: KIM, n: 14 }, { id: FIRST_ID, n: 14 }, { id: SAM, n: 13 }].sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1)))
    // In percent, and without whoever is away.
    sqlite.prepare('update members set away_until = ? where id = ?').run(NOW + DAY, SAM)
    const some = (skipAway: boolean) => as(ADA, () => assign({ what: 'contacts', ids: ids.slice(0, 40), to: { kind: 'shared', people: [{ id: KIM, share: 70 }, { id: SAM, share: 30 }], skipAway } })).given
    expect([some(false), some(true)]).toEqual([{ [KIM]: 28, [SAM]: 12 }, { [KIM]: 40 }])
    expect((await ok(ask(ADA, 'POST', '/assign/check', { ...body, to: { kind: 'shared', people: 'everyone', skipAway: false } }))).given).toEqual({ [FIRST_ID]: 11, [ADA]: 10, [KIM]: 10, [SAM]: 10 })
  })
  it('takes the open deals and tasks along that had the same person, and nothing else', () => {
    const { kim } = SETS, other = put('tasks', { id: 'sams', title: 'Sam does this', contact_id: kim.contact, assigned_id: SAM })
    as(ADA, () => assign({ what: 'contacts', ids: [kim.contact], to: { kind: 'member', id: FIRST_ID }, also: true }))
    expect([person('opportunities', kim.deal), person('tasks', kim.task), person('tasks', other)]).toEqual([FIRST_ID, FIRST_ID, SAM])
    // Lost and done stay with whoever did it.
    expect(all("select assigned_id id from opportunities where status = 'lost' and contact_id = ? union all select assigned_id from tasks where completed_at is not null and contact_id = ?", kim.contact, kim.contact)).toEqual([{ id: KIM }, { id: KIM }])
  })
  it('a conversation is its contact', () => {
    as(ADA, () => assign({ what: 'conversations', ids: [SETS.nobody.conversation], to: { kind: 'member', id: KIM } }))
    expect(person('contacts', SETS.nobody.contact)).toBe(KIM)
  })
  it('starts no automation by itself, only when told to', async () => {
    as(ADA, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: KIM } }))
    as(ADA, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: SAM }, automations: true }))
    await eventsSettled()
    expect(heard.filter(e => e.type === 'contact.updated').map(e => [e.depth, e.data])).toEqual([[99, { from: null, to: KIM, fields: ['contact.assigned_id'] }], [0, { from: KIM, to: SAM, fields: ['contact.assigned_id'] }]])
    const graph = { triggers: [{ id: 't', type: 'contact_changed', config: { fields: ['contact.assigned_id'] } }], steps: [] }
    put('workflows', { id: 'w', name: 'Welcome', status: 'published', draft: graph, settings: {}, version_id: 'v' }); put('workflow_versions', { id: 'v', workflow_id: 'w', version: 1, graph, settings: {} })
    const ids = [SETS.kim.contact, SETS.nobody.contact, SETS.sam.contact]
    expect((await ok(ask(ADA, 'POST', '/assign/check', { what: 'contacts', ids, to: { kind: 'member', id: SAM } }))).automations).toEqual([{ id: 'w', name: 'Welcome', people: 1 }])
  })
  it('nobody without the right gives away, or takes from somebody else', async () => {
    changeKim({ rights: { give: false }, sees: 'all' })
    expect((await ask(KIM, 'POST', '/assign', { what: 'contacts', ids: [SETS.kim.contact], to: { kind: 'member', id: SAM } })).status).toBe(403)
    expect(() => as(KIM, () => assign({ what: 'contacts', ids: [SETS.sam.contact], to: { kind: 'member', id: KIM } }))).toThrow(/Give things to teammates/)
    // What is nobody's, she may take.
    expect(as(KIM, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: KIM } })).given).toEqual({ [KIM]: 1 })
  })
  it('says when whoever gave it away does not see it any more, and who sees more than before', () => {
    expect(as(KIM, () => assign({ what: 'contacts', ids: [SETS.kim.contact], to: { kind: 'member', id: ADA } }))).toMatchObject({ gone: false, opened: {} })
    // Her own task and deal are still open there, so she follows. Without them she is out.
    sqlite.exec(`update tasks set assigned_id = '${ADA}' where contact_id = '${SETS.kim.contact}'; update opportunities set assigned_id = '${ADA}' where contact_id = '${SETS.kim.contact}'; update appointments set assigned_id = '${ADA}' where contact_id = '${SETS.kim.contact}'; update contacts set assigned_id = '${KIM}' where id = '${SETS.kim.contact}'; delete from contact_followers`)
    expect(as(KIM, () => assign({ what: 'contacts', ids: [SETS.kim.contact], to: { kind: 'member', id: ADA } }))).toMatchObject({ gone: true })
    expect(as(ADA, () => assign({ what: 'tasks', ids: [SETS.sam.task], to: { kind: 'member', id: KIM } }))).toMatchObject({ opened: { [KIM]: 1 } })
    expect(as(ADA, () => assign({ what: 'tasks', ids: [SETS.nobody.task], to: { kind: 'member', id: FIRST_ID } }))).toMatchObject({ opened: {} })
  })
  it('can be taken back for what nobody changed since', () => {
    const { kim, nobody } = SETS, ids = [kim.contact, nobody.contact]
    const { undoId } = as(ADA, () => assign({ what: 'contacts', ids, to: { kind: 'member', id: SAM } }))
    as(ADA, () => assign({ what: 'contacts', ids: [nobody.contact], to: { kind: 'member', id: FIRST_ID } }))
    expect(() => as(KIM, () => undoAssign(undoId!))).toThrow(/admin/)
    expect(as(ADA, () => undoAssign(undoId!))).toEqual({ back: 1, left: 1 })
    expect([person('contacts', kim.contact), person('contacts', nobody.contact)]).toEqual([KIM, FIRST_ID])
    // Right away, so nothing is left of it.
    expect([news(SAM), all("select title from activities where type = 'assigned' and contact_id = ?", kim.contact)]).toEqual([[], []])
    expect(() => as(ADA, () => undoAssign(undoId!))).toThrow(/not found/)
  })
  it('what somebody finished while a teammate was away stays with them', () => {
    const { kim } = SETS, { undoId } = as(ADA, () => assign({ what: 'tasks', ids: [kim.task, kim.loose], to: { kind: 'member', id: SAM }, awayId: KIM }))
    expect(get('select why, from_id, to_id from assign_log')).toEqual({ why: 'away', from_id: KIM, to_id: SAM })
    sqlite.prepare('update tasks set completed_at = ? where id = ?').run(NOW, kim.loose)
    expect(as(ADA, () => undoAssign(undoId!))).toEqual({ back: 1, left: 1 })
    expect([person('tasks', kim.task), person('tasks', kim.loose)]).toEqual([KIM, SAM])
  })
  it('never gives anything to somebody who is paused or gone', () => {
    for (const status of ['paused', 'left']) { changeKim({ status }); expect(() => as(ADA, () => assign({ what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: KIM } }))).toThrow(/not in your team right now/) }
    expect(person('contacts', SETS.nobody.contact)).toBe(null)
  })
  it('ten thousand at once', () => {
    sqlite.exec("with recursive n(i) as (select 1 union all select i + 1 from n where i < 10000) insert into contacts (id, first_name, created_at, updated_at) select 'many-' || i, 'M', 0, 0 from n")
    const ids = Array.from({ length: 10_000 }, (_, i) => `many-${i + 1}`), at = performance.now()
    as(ADA, () => assign({ what: 'contacts', ids, to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: false }, also: true }))
    expect(performance.now() - at).toBeLessThan(8_000)
    expect(get("select count(*) n from contacts where assigned_id = ? and id like 'many-%'", KIM)).toEqual({ n: 5000 })
  })
})

describe('followers', () => {
  const sees = async (contact: string) => (await ask(KIM, 'GET', `/contacts/${contact}`)).status === 200
  it('a deal, a task or a meeting lets somebody see the contact, until 7 days after it is over', async () => {
    const { nobody } = SETS
    expect(await sees(nobody.contact)).toBe(false)
    as(ADA, () => assign({ what: 'tasks', ids: [nobody.task], to: { kind: 'member', id: KIM } }))
    expect(await sees(nobody.contact)).toBe(true)
    expect(followersOf(nobody.contact)).toEqual([{ id: KIM, why: 'task', endsAt: null }])
    sqlite.prepare('update tasks set completed_at = ? where id = ?').run(NOW, nobody.task)
    letFollowersGo(nobody.contact)
    const [{ endsAt }] = followersOf(nobody.contact)
    expect(endsAt! - Date.now()).toBeGreaterThan(6.9 * DAY)
    endFollowing(); expect(await sees(nobody.contact)).toBe(true)
    endFollowing(endsAt!); expect(await sees(nobody.contact)).toBe(false)
  })
  it('stays while something else is open, and starts over when there is something new', () => {
    const { nobody } = SETS
    as(ADA, () => { assign({ what: 'tasks', ids: [nobody.task], to: { kind: 'member', id: KIM } }); assign({ what: 'opportunities', ids: [nobody.deal], to: { kind: 'member', id: KIM } }) })
    as(ADA, () => assign({ what: 'tasks', ids: [nobody.task], to: { kind: 'nobody' } }))
    expect(followersOf(nobody.contact)).toEqual([{ id: KIM, why: 'deal', endsAt: null }])
    as(ADA, () => assign({ what: 'opportunities', ids: [nobody.deal], to: { kind: 'nobody' } }))
    expect(followersOf(nobody.contact)[0].endsAt).toBeTruthy()
    as(ADA, () => assign({ what: 'appointments', ids: [nobody.meeting], to: { kind: 'member', id: KIM } }))
    expect(followersOf(nobody.contact)).toEqual([{ id: KIM, why: 'meeting', endsAt: null }])
  })
  it('a meeting is over by itself', () => {
    const { nobody } = SETS
    put('appointments', { id: 'both', calendar_id: SHARED.calendar, contact_id: nobody.contact, title: 'Both', start_at: Date.now(), end_at: Date.now() + HOUR, with_ids: [KIM] })
    letFollowersGo(nobody.contact)
    endFollowing(); expect(followersOf(nobody.contact)).toEqual([{ id: KIM, why: 'meeting', endsAt: null }])
    sqlite.exec("update appointments set end_at = 1 where id = 'both'")
    endFollowing(); expect(followersOf(nobody.contact)[0].endsAt).toBeTruthy()
  })
  it('by hand it stays, whatever else there is', () => {
    const { sam } = SETS
    follow(sam.contact, [KIM], 'task'); follow(sam.contact, [KIM]); follow(sam.contact, [KIM], 'mention'); follow(sam.contact, [KIM], 'deal')
    expect(followersOf(sam.contact)).toEqual([{ id: KIM, why: 'hand', endsAt: null }])
    letFollowersGo(sam.contact)
    expect(followersOf(sam.contact)).toEqual([{ id: KIM, why: 'hand', endsAt: null }])
    unfollow(sam.contact, KIM)
    expect(followersOf(sam.contact)).toEqual([])
  })
  it('nobody is taken off a contact they still have something open with, or their task would lead nowhere', () => {
    as(ADA, () => assign({ what: 'tasks', ids: [SETS.nobody.task], to: { kind: 'member', id: KIM } }))
    expect(() => unfollow(SETS.nobody.contact, KIM)).toThrow('Kim Lee still has an open task with them. Give that to somebody else first.')
  })
  it('whoever sees everybody anyway is only on the list when somebody put them there', () => {
    as(ADA, () => assign({ what: 'tasks', ids: [SETS.nobody.task], to: { kind: 'member', id: ADA } }))
    expect(followersOf(SETS.nobody.contact)).toEqual([])
    follow(SETS.nobody.contact, [ADA])
    expect(followersOf(SETS.nobody.contact).map(f => f.id)).toEqual([ADA])
  })
  it('whoever gives a contact away and still has a deal there keeps seeing it', () => {
    as(KIM, () => assign({ what: 'contacts', ids: [SETS.kim.contact], to: { kind: 'member', id: SAM } }))
    expect(followersOf(SETS.kim.contact).map(f => [f.id, f.why])).toEqual([[KIM, 'task']])
  })
  it('go through the door', async () => {
    await ok(ask(ADA, 'POST', `/contacts/${SETS.sam.contact}/followers`, { ids: [KIM] }))
    expect(await sees(SETS.sam.contact)).toBe(true)
    expect(await ok(ask(KIM, 'GET', `/contacts/${SETS.sam.contact}/followers`))).toEqual([{ id: KIM, why: 'hand', endsAt: null }])
    await ok(ask(ADA, 'DELETE', `/contacts/${SETS.sam.contact}/followers/${KIM}`))
    expect(await sees(SETS.sam.contact)).toBe(false)
  })
})

describe('what somebody adds', () => {
  it.each(['/notes', '/tasks'])('POST %s says who it was', async path => {
    const row = await ok(ask(KIM, 'POST', path, { title: 'New', body: 'New', contactId: SETS.kim.contact }))
    expect(row.memberId).toBe(KIM)
  })
  it.each(['/files?name=a.txt', '/leads/files?name=a.csv'])('POST %s says who it was', async path => {
    const row = await ok(ask(KIM, 'POST', path, new TextEncoder().encode('First name,Email\nNew,new@example.com\n')))
    expect(row.memberId).toBe(KIM)
  })
  it('is theirs, unless they pick somebody, and that person hears of it', async () => {
    const contact = await ok(ask(ADA, 'POST', '/contacts', { name: 'First Person' })), given = await ok(ask(ADA, 'POST', '/contacts', { name: 'Second Person', assignedId: SAM }))
    expect([contact.assignedId, given.assignedId]).toEqual([ADA, SAM])
    expect(news(SAM)).toEqual([{ title: 'Ada Admin gave you Second Person', link: `/contacts/${given.id}` }])
    expect((await ok(ask(KIM, 'POST', '/companies', { name: 'New Works' }))).assignedId).toBe(KIM)
    const task = await ok(ask(ADA, 'POST', '/tasks', { title: 'Call back', assignedId: KIM, contactId: SETS.sam.contact }))
    expect([task.assignedId, task.memberId, news(KIM)]).toEqual([KIM, ADA, [{ title: 'Ada Admin gave you the task "Call back"', link: `/tasks?open=${task.id}` }]])
    // It would lead nowhere if she did not see who it is about.
    expect((await ask(KIM, 'GET', `/contacts/${SETS.sam.contact}`)).status).toBe(200)
  })
  it('a deal goes to whoever adds it, also when somebody else has the contact', async () => {
    const deal = async (contactId: string | undefined, name = 'Deal') => (await ok(ask(ADA, 'POST', '/opportunities', { name, contactId, stageId: SHARED.stage }))).assignedId
    expect([await deal(SETS.kim.contact), await deal(SETS.nobody.contact), await deal(undefined)]).toEqual([ADA, ADA, ADA])
  })
  it('by an automation it is for whoever has the contact, and nobody else', () => {
    const { createTask } = tasksOf, made = (contactId: string) => runAs({ actor: 'workflow', by: ADA, depth: 1 }, () => createTask({ title: 'x', contactId })).assignedId
    expect([made(SETS.kim.contact), made(SETS.nobody.contact)]).toEqual([KIM, null])
  })
  it('a task that repeats stays with its person, and its ticking off is no news', async () => {
    const task = await ok(ask(ADA, 'POST', '/tasks', { title: 'Every week', assignedId: KIM, repeat: { every: 'week', n: 1 } })), before = news(KIM).length
    await ok(ask(ADA, 'PATCH', `/tasks/${task.id}`, { completedAt: NOW }))
    expect(all("select assigned_id a from tasks where title = 'Every week'")).toEqual([{ a: KIM }, { a: KIM }])
    expect(news(KIM)).toHaveLength(before)
  })
  it('changing the person in place is the same as giving it away', async () => {
    for (const [path, id, table] of [['contacts', SETS.nobody.contact, 'contacts'], ['companies', SETS.nobody.company, 'companies'], ['opportunities', SETS.nobody.deal, 'opportunities'], ['tasks', SETS.nobody.task, 'tasks']]) {
      await ok(ask(ADA, 'PATCH', `/${path}/${id}`, { assignedId: SAM }))
      expect(person(table, id)).toBe(SAM)
    }
    expect(news(SAM)).toHaveLength(4)
    // One line in the timeline, and not a second one that says a field was changed.
    expect(all('select type from activities where contact_id = ? and created_at >= ?', SETS.nobody.contact, NOW).filter(a => a.type === 'contact_updated')).toEqual([])
  })
  it('whoever may not give things away can take what is nobody\'s, and nothing from a colleague', async () => {
    changeKim({ sees: 'open', rights: { give: false } })
    await ok(ask(KIM, 'PATCH', `/contacts/${SETS.nobody.contact}`, { assignedId: KIM }))
    expect(person('contacts', SETS.nobody.contact)).toBe(KIM)
    follow(SETS.sam.contact, [KIM])
    expect((await ask(KIM, 'PATCH', `/contacts/${SETS.sam.contact}`, { assignedId: KIM })).status).toBe(403)
  })
  it('finishing, moving and deleting a deal or a task ends what somebody only saw because of it', async () => {
    const ends = () => followersOf(SETS.nobody.contact).map(f => !!f.endsAt)
    as(ADA, () => assign({ what: 'tasks', ids: [SETS.nobody.task], to: { kind: 'member', id: KIM } }))
    await ok(ask(ADA, 'PATCH', `/tasks/${SETS.nobody.task}`, { completedAt: NOW })); expect(ends()).toEqual([true])
    await ok(ask(ADA, 'PATCH', `/tasks/${SETS.nobody.task}`, { completedAt: null })); expect(ends()).toEqual([false])
    await ok(ask(ADA, 'DELETE', `/tasks/${SETS.nobody.task}`)); expect(ends()).toEqual([true])
    as(ADA, () => assign({ what: 'opportunities', ids: [SETS.nobody.deal], to: { kind: 'member', id: KIM } })); expect(ends()).toEqual([false])
    await ok(ask(ADA, 'PATCH', `/opportunities/${SETS.nobody.deal}`, { status: 'won' })); expect(ends()).toEqual([true])
    await ok(ask(ADA, 'PATCH', `/opportunities/${SETS.nobody.deal}`, { status: 'open' })); expect(ends()).toEqual([false])
    await ok(ask(ADA, 'DELETE', `/opportunities/${SETS.nobody.deal}`)); expect(ends()).toEqual([true])
    await ok(ask(ADA, 'POST', '/trash/back', { ids: [SETS.nobody.deal] })); expect(ends()).toEqual([false])
  })
  it('a deal that is moved is the doing of whoever moved it, also after the seconds for Undo (trap 2)', async () => {
    const was = undoWindow.ms
    undoWindow.ms = 60_000
    try {
      await ok(ask(ADA, 'PATCH', `/opportunities/${SETS.kim.deal}`, { stageId: SHARED.later }))
      releaseMoves()
      await eventsSettled()
      expect(heard.filter(e => e.type === 'opportunity.stage_changed').map(e => [e.actor, e.by])).toEqual([['me', ADA]])
    } finally { undoWindow.ms = was }
  })
})

describe('what somebody does not see', () => {
  it('an address that a colleague has says so without a name (trap 5)', async () => {
    const at = { email: 'sammarker@example.com' }, said = async (who: string, body: object) => { const r = await ask(who, 'POST', '/contacts', body); return [r.status, await r.json()] }
    expect(await said(KIM, { name: 'New', ...at })).toEqual([409, { error: 'That email is in the CRM already, with Sam Rivera. Ask them or an admin.', code: 'taken' }])
    expect(await said(KIM, { name: 'New', phone: '(415) 555-0130' })).toEqual([409, { error: 'That phone number is in the CRM already, but not with you. Ask an admin.', code: 'taken' }])
    expect(await said(KIM, { name: 'New', email: 'gone.sammarker@example.com' })).toEqual([409, { error: 'Somebody with that email was deleted. Ask an admin to bring them back.', code: 'taken' }])
    expect((await said(ADA, { name: 'New', ...at }))[1]).toMatchObject({ code: 'duplicate', error: 'Sammarker Person already has that email' })
  })
  it('a company of a colleague gets no link. They get one of their own, and whoever has the other one hears of it', async () => {
    const typed = async () => (await ok(ask(KIM, 'PATCH', `/contacts/${SETS.kim.contact}`, { companyName: 'sammarker works' }))).companyId
    const own = await typed()
    expect(own).not.toBe(SETS.sam.company)
    expect(await typed()).toBe(own)
    expect(all("select title, link from notifications where member_id = ? and title like '%second%'", SAM)).toEqual([{ title: 'Kim Lee added a second "sammarker works"', link: `/companies/${SETS.sam.company}` }])
    // Whoever sees it gets the one that is there.
    expect((await ok(ask(ADA, 'PATCH', `/contacts/${SETS.nobody.contact}`, { companyName: 'SAMMARKER works' }))).companyId).toBe(SETS.sam.company)
  })
  it('an import leaves them alone, counts them and names nobody', async () => {
    const rows = [{ name: 'Other Name', email: 'sammarker@example.com' }, { name: 'Another', email: 'kimmarker@example.com', jobTitle: 'Boss' }, { name: 'Mixed', email: 'kimmarker@example.com', phone: '(415) 555-0120' }, { name: 'Brand New', email: 'brand@example.com' }, { name: 'Gone', email: 'gone.sammarker@example.com' }]
    const done = await ok(ask(KIM, 'POST', '/contacts/import', { rows, updateExisting: true }))
    expect(done).toMatchObject({ taken: 2, updated: [SETS.kim.contact] })
    expect(JSON.stringify(done)).not.toMatch(/sammarker/i)
    expect(done.added).toHaveLength(1)
    expect(person('contacts', done.added[0])).toBe(KIM)
    expect(get('select first_name from contacts where id = ?', SETS.sam.contact)).toEqual({ first_name: 'Sammarker' })
    expect(get('select count(*) n from trash where id = ?', SETS.sam.deleted)).toEqual({ n: 1 })
  })
  it('email that was left out of a colleague\'s mailbox is for them alone', async () => {
    const left = async (who: string) => (await ok(ask(who, 'GET', '/conversations/left-out'))).list.length
    expect([await left(SAM), await left(KIM), await left(ADA), await left(FIRST_ID)]).toEqual([1, 0, 0, 0])
    expect((await ask(KIM, 'POST', '/conversations/left-out/person', { id: `${SETS.sam.box}/g1` })).status).toBeGreaterThanOrEqual(400)
    expect(() => as(ADA, () => isAPerson(`${SETS.sam.box}/g1`))).toThrow(/not on the list/)
    sqlite.prepare('update mailboxes set others_send = 1 where id = ?').run(SETS.sam.box)
    expect(await left(KIM)).toBe(1)
  })
  it('without the right to export nobody gets a whole list in one go', async () => {
    for (let i = 0; i < 250; i++) put('contacts', { id: `x-${i}`, first_name: `X${i}`, assigned_id: KIM })
    const ids = Array.from({ length: 250 }, (_, i) => `x-${i}`), list = async () => (await ok(ask(KIM, 'POST', '/contacts/query', { limit: 500 }))).rows.length, whole = async () => (await ok(ask(KIM, 'POST', '/contacts/pick', { ids }))).filter((c: object) => 'firstName' in c).length
    expect([await list(), await whole(), (await ask(KIM, 'POST', '/contacts/pick', { ids, consent: true })).status]).toEqual([251, 250, 200])
    changeKim({ rights: {} })
    expect([await list(), await whole(), (await ask(KIM, 'POST', '/contacts/pick', { ids, consent: true })).status]).toEqual([200, 200, 403])
  })
})

describe('who comes in by themselves', () => {
  const comes = (phone: string, direct?: string) => asCrm(() => runAs({ actor: 'sync', by: null, depth: 0 }, () => addStranger({ phone, source: 'Text message', direct }, true))).assignedId
  it('goes to whom it says under Settings, Team', () => {
    expect(comes('+14155550141')).toBe(null)
    setSetting('new_contacts', { to: { kind: 'member', id: SAM }, ownNumber: true })
    expect([comes('+14155550142'), comes('+14155550143', KIM)]).toEqual([SAM, KIM])
    setSetting('new_contacts', { to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: false }, ownNumber: false })
    // One turn for each of them, and not two.
    expect([4, 5, 6, 7].map(n => comes(`+1415555015${n}`, KIM))).toEqual([KIM, SAM, KIM, SAM])
  })
  it('somebody who works here is no stranger (trap 27)', () => {
    expect([staysOut('+14155550111'), staysOut('kim@example.com'), staysOut('olive@example.com'), staysOut('+14155550999')]).toEqual([true, true, true, false])
  })
})

describe('somebody new', () => {
  it('is news for whoever gets them from a teammate, and not when nobody gave them', async () => {
    const news = () => sqlite.prepare("select title from notifications where member_id = ? and title like '%Newcomer%'").pluck().all(ADA)
    runAs({ actor: 'me', by: null, depth: 0 }, () => createContact({ name: 'Newcomer One', email: 'one@newcomer.test', assignedId: ADA }))
    const late = runAs({ actor: 'contact', by: null, depth: 0 }, () => { const { id } = createContact({ name: 'Newcomer Three', email: 'three@newcomer.test', assignedId: null }); updateContact(id, { assignedId: ADA }); return id })
    expect(news()).toEqual([])
    runAs({ actor: 'workflow', by: null, depth: 0 }, () => { updateContact(late, { assignedId: null }); updateContact(late, { assignedId: ADA }) })
    expect(news()).toEqual(['Newcomer Three is yours now'])
    runAs({ actor: 'me', by: FIRST_ID, depth: 0 }, () => createContact({ name: 'Newcomer Two', email: 'two@newcomer.test', assignedId: ADA }))
    expect(news()).toHaveLength(2)
  })
})

describe('the timeline', () => {
  it('can be read for one teammate. What is from before there was a team is the first person\'s', async () => {
    const at = `/activities?contactId=${SETS.kim.contact}`
    put('activities', { id: 'old-line', type: 'x', title: 'Old', contact_id: SETS.kim.contact, actor: 'me' }); put('activities', { id: 'auto-line', type: 'x', title: 'Auto', contact_id: SETS.kim.contact, actor: 'workflow' })
    await ok(ask(ADA, 'POST', '/notes', { body: 'x', contactId: SETS.kim.contact }))
    const by = async (id: string) => (await ok(ask(ADA, 'GET', `${at}&by=${id}`))).map((a: any) => a.title)
    expect([await by(ADA), await by(FIRST_ID), await by(SAM)]).toEqual([['Note added'], ['Old'], []])
  })
})

describe('on screen', () => {
  const team = [{ id: 'o', name: 'Sam Rivera', status: 'active' as const }, { id: 'k', name: 'Kim Lee', status: 'active' as const }, { id: 'p', name: 'Kim Park', status: 'active' as const }, { id: 'l', name: 'Lee Novak', status: 'invited' as const }, { id: 'g', name: 'Gus Gone', status: 'left' as const }]
  it('"@lee" in a new task says whose it is, and goes out of the words', () => {
    const now = new Date(2026, 11, 25, 9), read = (text: string, hand = {}) => { const { title, assignedId } = understand(text, hand, {}, now, team); return [title, assignedId] }
    expect(read('call Maya tomorrow 3pm @lee')).toEqual(['Call Maya', 'l'])
    expect(understand('call Maya tomorrow 3pm @lee', {}, {}, now, team)).toMatchObject({ who: 'Maya', type: 'call' })
    expect(read('@Kim Park send the invoice')).toEqual(['Send the invoice', 'p'])
    // There are two of them, nobody of that name, or somebody who is gone: it stays as it was typed.
    for (const text of ['Ask @kim', 'Ask @robin', 'Ask @gus', 'Mail info@lee.example.com']) expect(read(text)).toEqual([text, undefined])
    expect(read('Ask @lee', { assignedId: 'k' })).toEqual(['Ask', 'k'])
    expect(understand('Ask @lee', {}, {}, now)).not.toHaveProperty('assignedId')
  })
  it('a file with an "Owner" column finds the place for it, and an export brings it back', () => {
    const sheet = readCsv('Name,Email,Owner\nAva Stone,ava@example.com,Kim Lee\n')
    expect(guessTargets(sheet, contactTargets([], true))).toEqual(['name', 'email', ASSIGNED])
    // Alone nobody is asked about it.
    expect(guessTargets(sheet, contactTargets([]))).toEqual(['name', 'email', null])
    expect(toRow(sheet.rows[0], ['name', 'email', ASSIGNED], contactTargets([], true))).toEqual({ name: 'Ava Stone', email: 'ava@example.com', assignedTo: 'Kim Lee' })
    const c = { firstName: 'Ava', lastName: 'Stone', additionalEmails: [], additionalPhones: [], tags: [], dnd: {}, custom: {}, createdAt: 0, assignedId: 'k' } as never
    expect(toCsv([c], [], team)).toMatch(/Assigned to.*\r\n.*Kim Lee/)
    expect(toCsv([c], [])).not.toMatch(/Assigned to/)
  })
  it('"whose" can be kept as a filter of a list', () => {
    expect(whoseFilter('contact.assigned_id', 'me')).toEqual([{ field: 'contact.assigned_id', op: 'includes_any', value: ['me'] }])
    expect(whoseFilter('contact.assigned_id', 'none')).toEqual([{ field: 'contact.assigned_id', op: 'is_empty', value: undefined }])
    expect([whoseFilter('contact.assigned_id', undefined), whoseFilter('contact.assigned_id', 'both')]).toEqual([[], []])
  })
})

describe('importing', () => {
  const rows = (n: number, more = {}) => Array.from({ length: n }, (_, i) => ({ name: `Row ${i}`, email: `row${i}@example.com`, ...more }))
  it('gives new people to whom it says, and each of them hears of it once', async () => {
    const done = await ok(ask(ADA, 'POST', '/contacts/import', { rows: rows(1201), to: { kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway: false } }))
    expect(done.added).toHaveLength(1201)
    expect([news(KIM), news(SAM)].map(n => n.map(x => x.title))).toEqual([['Ada Admin gave you 601 contacts'], ['Ada Admin gave you 600 contacts']])
  })
  it('a person in the file wins, also for somebody who is here already', async () => {
    await ok(ask(ADA, 'POST', '/contacts/import', { rows: [{ name: 'Row A', email: 'a@example.com', assignedId: SAM }, { name: 'Row B', email: 'b@example.com' }, { name: 'Kimmarker', email: 'kimmarker@example.com', assignedId: SAM }], updateExisting: true, to: { kind: 'nobody' } }))
    expect(all("select email, assigned_id a from contacts where email in ('a@example.com', 'b@example.com', 'kimmarker@example.com') order by email")).toEqual([{ email: 'a@example.com', a: SAM }, { email: 'b@example.com', a: null }, { email: 'kimmarker@example.com', a: SAM }])
  })
  it('without the right to give, only for oneself', async () => {
    changeKim({ rights: { import: true, give: false } })
    expect((await ask(KIM, 'POST', '/contacts/import', { rows: rows(1), to: { kind: 'member', id: SAM } })).status).toBe(403)
    expect((await ask(KIM, 'POST', '/contacts/import', { rows: rows(1), to: { kind: 'member', id: KIM } })).status).toBe(200)
  })
  it('into an automation too, whoever else they see', async () => {
    changeKim({ sees: 'all', rights: { import: true, give: false, bulk: true } })
    const into = async (to: object) => (await ask(KIM, 'POST', `/workflows/${SHARED.workflow}/people`, { rows: rows(1), to })).status
    expect([await into({ kind: 'member', id: SAM }), await into({ kind: 'nobody' }), await into({ kind: 'member', id: KIM })]).toEqual([403, 403, 200])
  })
})

describe('two of the same person', () => {
  it('the kept one keeps its person, and the other person goes on seeing them', async () => {
    await ok(ask(ADA, 'POST', `/contacts/${SETS.kim.contact}/merge`, { otherId: SETS.sam.contact }))
    expect(person('contacts', SETS.kim.contact)).toBe(KIM)
    expect(followersOf(SETS.kim.contact)).toMatchObject([{ id: SAM, why: 'hand', endsAt: null }])
    await ok(ask(ADA, 'POST', `/contacts/${SETS.nobody.contact}/merge`, { otherId: SETS.kim.contact }))
    expect(person('contacts', SETS.nobody.contact)).toBe(KIM)
    expect(followersOf(SETS.nobody.contact).map(f => f.id)).toEqual([SAM])
  })
})

describe('deleted', () => {
  it('says who deleted it and whose it was. Somebody only sees what they deleted themselves', async () => {
    await ok(ask(KIM, 'POST', '/contacts/delete', { ids: [SETS.kim.contact] }))
    const rows = async (who: string) => (await ok(ask(who, 'GET', '/trash'))).rows
    expect((await rows(KIM)).map((r: any) => r.id).sort()).toEqual([SETS.kim.contact, SETS.kim.deleted].sort())
    expect((await rows(ADA)).find((r: any) => r.id === SETS.kim.contact)).toMatchObject({ memberId: KIM, assignedId: KIM, actor: 'me' })
    expect((await ask(SAM, 'POST', '/trash/back', { ids: [SETS.kim.contact] })).status).toBe(404)
    await ok(ask(KIM, 'POST', '/trash/back', { ids: [SETS.kim.contact] }))
    expect(person('contacts', SETS.kim.contact)).toBe(KIM)
  })
})

describe('messages to many', () => {
  const start = async (who: string) => (await ok(ask(who, 'POST', '/contacts/message', { ids: [SETS.kim.contact], channel: 'sms', body: 'Hello {{contact.first_name}}, {{assigned.first_name}} here' }))).id as string
  it('each belongs to whoever sends it: they see and stop it, and an admin too', async () => {
    const id = await start(KIM), going = async (who: string) => (await ok(ask(who, 'GET', '/contacts/message/going'))).map((m: any) => [m.id, m.memberId])
    expect([await going(KIM), await going(SAM), await going(ADA)]).toEqual([[[id, KIM]], [], [[id, KIM]]])
    changeKim({ sees: 'all' }); sqlite.prepare("update members set sees = 'all' where id = ?").run(SAM)
    const no = await ask(SAM, 'POST', `/contacts/message/going/${id}`, { do: 'stop' })
    expect([no.status, (await no.json() as any).error]).toEqual([403, 'Kim Lee is sending this. Ask them or an admin.'])
    await ok(ask(ADA, 'POST', `/contacts/message/going/${id}`, { do: 'pause' })); await ok(ask(ADA, 'POST', `/contacts/message/going/${id}`, { do: 'go' }))
    expect((await ok(ask(KIM, 'POST', `/contacts/message/going/${id}`, { do: 'stop' }))).stopped).toBe(1)
  })
  it('names the person of each contact, and tells whoever sent it how it went (trap 26)', async () => {
    const id = await start(ADA)
    expect(get('select body from messages where run_id = ?', id).body).toMatch(/^Hello Kimmarker, Kim here/)
    const said = await ok(ask(ADA, 'POST', '/contacts/message/check', { ids: [SETS.kim.contact, SETS.nobody.contact], channel: 'sms', body: 'Hi from {{assigned.first_name}}' }))
    expect([said.example.body, said.blanks]).toEqual([expect.stringMatching(/^Hi from Kim/), [{ tag: 'assigned.first_name', count: 1 }]])
    await deliverMany(Date.now() + 60_000)
    expect(all("select member_id from notifications where title like '%went out%' or title like 'Practice:%'")).toEqual([{ member_id: ADA }])
  })
})

describe('saving something as a whole', () => {
  it('asks first when a teammate changed it since it was opened', async () => {
    const at = Date.now() - 1, stages = [{ id: SHARED.stage, name: 'New' }, { id: SHARED.later, name: 'Later' }]
    await ok(ask(ADA, 'PATCH', `/pipelines/${SHARED.pipeline}`, { stages, openedAt: at }))
    // Herself in another window is no reason.
    await ok(ask(ADA, 'PATCH', `/pipelines/${SHARED.pipeline}`, { stages, openedAt: at }))
    const no = await ask(FIRST_ID, 'PATCH', `/pipelines/${SHARED.pipeline}`, { stages, openedAt: at })
    expect([no.status, await no.json()]).toMatchObject([409, { code: 'stale', data: { by: 'Ada Admin' } }])
    await ok(ask(FIRST_ID, 'PATCH', `/pipelines/${SHARED.pipeline}`, { stages }))
    put('templates', { id: 'ours', name: 'Ours', channel: 'sms', body: 'Hi' })
    await ok(ask(ADA, 'PATCH', '/templates/ours', { body: 'Hello', openedAt: at }))
    expect((await ask(FIRST_ID, 'PATCH', '/templates/ours', { body: 'Hey', openedAt: at })).status).toBe(409)
  })
})

describe('notes', () => {
  it('whoever is named with @ hears of it, when they see what it is about', async () => {
    await ok(ask(ADA, 'POST', '/notes', { body: 'Can you look at this, @Kim?', contactId: SETS.kim.contact, mentionIds: [KIM, SAM] }))
    expect(all("select member_id, title, link from notifications where kind = 'mention'")).toEqual([{ member_id: KIM, title: 'Ada Admin mentioned you: Kimmarker Person', link: `/contacts/${SETS.kim.contact}` }])
  })
})
