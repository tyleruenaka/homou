import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sqlite } from '../server/db/index.ts'
import { eventsSettled, runAs } from '../server/lib/bus.ts'
import { getAccount, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { contactRecord, getContact } from '../server/services/contacts.ts'
import { giveTo, startTeam } from '../server/services/members.ts'
import { receiveMessage, saveCall } from '../server/services/messages.ts'
import { contactFields } from '../shared/fields.ts'
import { FIRST_ID, type Give, type TeamLogLine } from '../shared/team.ts'
import { ADA, ALL, ask, changeKim, DAY, HOUR, KIM, makeTeam, NOW, put, SAM, SETS, SHARED, WORD, withDigits } from './team-world.ts'

/** What somebody who tried a whole team for a day found, one test for each. */
const get = (q: string, ...v: unknown[]) => sqlite.prepare(q).get(...v) as any, all = (q: string, ...v: unknown[]) => sqlite.prepare(q).all(...v) as any[], pluck = (q: string, ...v: unknown[]) => sqlite.prepare(q).pluck().get(...v) as any
const say = async (who: string, method: string, at: string, body?: unknown) => { const res = await ask(who, method, at, body); return { status: res.status, json: await res.json().catch(() => null) as any } }
const change = (id: string, patch: Record<string, unknown>) => { for (const [k, v] of Object.entries(patch)) sqlite.prepare(`update members set ${k} = ? where id = ?`).run(v && typeof v === 'object' ? JSON.stringify(v) : v, id) }
const bell = (id: string) => all('select title from notifications where member_id = ? and read_at is null order by created_at, rowid', id).map(n => n.title as string).filter(t => !/private notice/.test(t))
const KIMS = '+14155550134'
/** Nobody works at this hour: their only hours are at another time of the day. */
const NOT_NOW = () => { const h = (new Date().getHours() + 6) % 24, at = (n: number) => `${String(n).padStart(2, '0')}:00`; return Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: at(h), end: at(h === 23 ? 24 : h + 1) }]])) }

beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.stubGlobal('fetch', () => Promise.reject(new Error('No test reaches the internet'))); makeTeam('own'); stopAll() })
beforeEach(() => { sqlite.exec('savepoint one') })
afterEach(async () => { await eventsSettled(); sqlite.exec('rollback to one'); sqlite.exec('release one') })

describe('giving things away', () => {
  const task = () => pluck('select assigned_id from tasks where id = ?', SETS.nobody.task)
  const give = (who: string, more = {}) => say(who, 'POST', '/assign', { what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: KIM }, also: true, ...more })
  it('takes the open tasks along that became the owner\'s on the first day', async () => {
    sqlite.prepare('update tasks set assigned_id = ? where id = ?').run(FIRST_ID, SETS.nobody.task)
    const { json } = await give(FIRST_ID)
    expect(task()).toBe(KIM)
    await say(FIRST_ID, 'POST', `/assign/${json.undoId}/undo`)
    expect(task()).toBe(FIRST_ID)
    await give(FIRST_ID, { also: false })
    expect(task()).toBe(FIRST_ID)
  })
  it('and leaves them where they are when somebody without the right to give takes a contact', async () => {
    sqlite.prepare('update tasks set assigned_id = ? where id = ?').run(FIRST_ID, SETS.nobody.task)
    changeKim({ sees: 'open', rights: { ...ALL, give: false } })
    expect((await give(KIM)).status).toBe(200)
    expect([pluck('select assigned_id from contacts where id = ?', SETS.nobody.contact), task()]).toEqual([KIM, FIRST_ID])
  })
  it('lets only one of two people take somebody at the same moment', async () => {
    // Also for somebody who may not give things away: that is not the reason.
    change(SAM, { sees: 'all', rights: { give: false } }); changeKim({ sees: 'all' })
    const take = (id: string) => say(id, 'POST', '/assign', { what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id }, also: true, onlyFree: true })
    expect((await take(KIM)).status).toBe(200)
    expect(await take(SAM)).toMatchObject({ status: 409, json: { code: 'taken', error: 'Kim Lee has it now' } })
    expect(pluck('select assigned_id from contacts where id = ?', SETS.nobody.contact)).toBe(KIM)
    // Pressed twice by the same person, nothing is wrong.
    expect((await take(KIM)).status).toBe(200)
  })
})

describe('new contacts that are shared out', () => {
  const turns = (g: Give, n = 4) => Array.from({ length: n }, () => giveTo(g, 'new'))
  const both = (skipAway = true): Give => ({ kind: 'shared', people: [{ id: KIM, share: 1 }, { id: SAM, share: 1 }], skipAway })
  it('still go to somebody at night', () => {
    for (const id of [KIM, SAM]) change(id, { hours: NOT_NOW() })
    expect(turns(both()).sort()).toEqual([KIM, KIM, SAM, SAM].sort())
  })
  it('go to whoever is only off for the night before somebody on holiday, and to that one only when nobody else is left', () => {
    change(KIM, { hours: NOT_NOW() }); change(SAM, { away_until: NOW + 5 * DAY })
    expect(turns(both())).toEqual([KIM, KIM, KIM, KIM])
    change(KIM, { away_until: NOW + 5 * DAY })
    expect(turns(both()).sort()).toEqual([KIM, KIM, SAM, SAM].sort())
    change(KIM, { status: 'paused' }); change(SAM, { status: 'paused' })
    expect(turns(both(), 1)).toEqual([null])
  })
  it('leave out who is away as long as somebody is there', () => {
    change(SAM, { hours: NOT_NOW() })
    expect(turns(both())).toEqual([KIM, KIM, KIM, KIM])
  })
})

describe('somebody is on holiday', () => {
  const text = (from: string, id: string) => receiveMessage({ channel: 'sms', from, to: KIMS, body: 'My roof leaks, please hurry', provider: 'twilio', providerId: id })!
  beforeEach(() => { put('numbers', { number: KIMS, member_id: KIM }); change(KIM, { away_until: NOW + 6 * DAY }); sqlite.exec('delete from notifications') })
  it('and a stranger who texts their number is not theirs, and the owner hears of it', () => {
    const { contactId } = text('+14155550177', 'SM1')
    expect(pluck('select assigned_id from contacts where id = ?', contactId)).toBeNull()
    expect(bell(FIRST_ID)).toEqual([expect.stringContaining('texted you')]); expect(bell(ADA)).toHaveLength(1)
  })
  it('and a stranger goes to whoever new contacts go to', () => {
    setSetting('new_contacts', { to: { kind: 'member', id: SAM }, ownNumber: true })
    expect(pluck('select assigned_id from contacts where id = ?', text('+14155550177', 'SM2').contactId)).toBe(SAM)
    change(KIM, { away_until: null })
    expect(pluck('select assigned_id from contacts where id = ?', text('+14155550178', 'SM3').contactId)).toBe(KIM)
  })
  it('and their own customer who texts or calls in vain is heard by somebody who is there', () => {
    text('+14155550110', 'SM4')
    expect([bell(FIRST_ID).length, bell(ADA).length]).toEqual([1, 1])
    runAs({ actor: 'contact', by: null, depth: 0 }, () => saveCall({ contactId: SETS.kim.contact, direction: 'in', status: 'missed', providerSid: 'CA1', fromNumber: '+14155550110', toNumber: KIMS }))
    expect(bell(FIRST_ID)).toContainEqual(expect.stringContaining('Missed call')); expect(pluck('select assigned_id from contacts where id = ?', SETS.kim.contact)).toBe(KIM)
  })
})

describe('what somebody learns about what they do not see', () => {
  beforeEach(() => {
    const filters = { match: 'all', conditions: [{ field: 'contact.budget', op: 'is', value: 'x' }, { field: 'opportunity.stage_id', op: 'is', value: SHARED.stage }] }
    put('smart_lists', { id: 'sams', name: `${WORD.sam} hot leads`, filters, member_id: SAM }); put('smart_lists', { id: 'ours', name: 'Everybody\'s list', filters })
    put('templates', { id: 'sams', name: `${WORD.sam} words`, channel: 'sms', body: '{{contact.budget}} {{custom_values.offer}}', member_id: SAM })
    put('pipelines', { id: 'spare', name: 'Spare' }); put('stages', { id: 'spare-stage', pipeline_id: 'spare', name: 'New' })
  })
  it('is no name of a teammate\'s own list or template, when a field, a value or a pipeline goes', async () => {
    expect((await say(KIM, 'DELETE', `/values/${SHARED.value}`)).json).toEqual({ usedBy: [] })
    expect((await say(KIM, 'DELETE', `/fields/${SHARED.field}`)).json).toEqual({ usedBy: ['Everybody\'s list'] })
    expect((await say(KIM, 'DELETE', `/pipelines/${SHARED.pipeline}`)).json).toEqual({ usedBy: ['Everybody\'s list'] })
  })
  it('and a deal that went with its pipeline stays its person\'s to bring back', async () => {
    const mine = async (id: string) => (await say(id, 'GET', '/trash')).json.rows.map((r: { id: string }) => r.id)
    expect((await say(KIM, 'DELETE', `/pipelines/${SHARED.pipeline}`)).status).toBe(200)
    expect(await mine(SAM)).toContain(SETS.sam.deal)
    const kims = (await say(KIM, 'GET', '/trash')).json.rows as { id: string; name: string | null }[]
    expect(kims.map(r => r.id)).toContain(SETS.kim.deal)
    expect(kims.map(r => r.id)).not.toContain(SETS.sam.deal); expect(kims.map(r => r.id)).not.toContain(SETS.nobody.deal)
    expect(kims.filter(r => !r.name)).toEqual([])
    expect((await say(SAM, 'POST', '/trash/back', { ids: [SETS.sam.deal] })).json).toEqual({ back: 1 })
    expect(await mine(ADA)).toContain(SETS.nobody.deal)
  })
  it('and nobody has an empty line in what they deleted when they do not see it any more', async () => {
    put('trash', { id: SETS.sam.deal, opportunity_id: SETS.sam.deal, member_id: KIM, deleted_at: NOW })
    const { rows, total, ids } = (await say(KIM, 'GET', '/trash')).json
    expect([rows.map((r: { id: string }) => r.id), total, ids]).toEqual([[SETS.kim.deleted], 1, [SETS.kim.deleted]])
  })
})

describe('the first person', () => {
  const second = () => put('members', { id: 'olaf', name: 'Olaf Other', email: 'olaf@example.com', role: 'owner', status: 'active', short: 'olaf11' })
  it('keeps their email and their password, whatever another owner or an admin tries', async () => {
    second(); sqlite.prepare('update members set role = ? where id = ?').run('owner', ADA)
    setSetting('team_address', 'https://crm.example.com')
    withDigits()
    for (const [method, at, body] of [['PATCH', `/team/${FIRST_ID}`, { email: 'taken@example.com' }], ['POST', `/team/${FIRST_ID}/link`, undefined], ['PATCH', '/account', { ownerEmail: 'taken@example.com' }], ['PATCH', '/account', { ownerName: 'Somebody' }]] as const) expect((await say(ADA, method, at, body)).status, at).toBe(403)
    expect(getAccount()).toMatchObject({ ownerEmail: 'olive@example.com', ownerName: 'Olive Owner' })
    // What belongs to the business is still an admin's to change, and another owner gets their link.
    expect((await say(ADA, 'PATCH', '/account', { businessName: 'Acme 2', ownerName: 'Olive Owner' })).status).toBe(200)
    expect(getAccount().businessName).toBe('Acme 2')
    expect((await say(ADA, 'PATCH', '/team/olaf', { email: 'olaf2@example.com' })).status).toBe(200)
  })
})

describe('the first day of a team', () => {
  it('writes nothing into the log that nobody did, so nobody takes it back', async () => {
    sqlite.exec('delete from assign_log'); sqlite.prepare('update tasks set assigned_id = null').run()
    startTeam()
    expect(pluck('select assigned_id from tasks where id = ?', SETS.nobody.task)).toBe(FIRST_ID)
    expect(((await say(FIRST_ID, 'GET', '/team/log')).json as TeamLogLine[]).filter(l => l.what === 'given')).toEqual([])
  })
})

describe('news by email', () => {
  it('comes for a message or a missed call of their own customer, without anybody switching it on', () => {
    sqlite.exec('delete from notifications')
    receiveMessage({ channel: 'sms', from: '+14155550110', body: 'Are you there?', provider: 'twilio', providerId: 'SM9' })
    expect(all('select member_id, kind, mail from notifications')).toEqual([{ member_id: KIM, kind: 'message', mail: 'due' }])
    change(KIM, { notices: { message: { email: false } } })
    sqlite.exec('delete from notifications')
    receiveMessage({ channel: 'sms', from: '+14155550110', body: 'Hello?', provider: 'twilio', providerId: 'SM10' })
    expect(pluck('select mail from notifications')).toBeNull()
  })
})

describe('somebody who may only look', () => {
  beforeEach(() => changeKim({ sees: 'all', rights: { ...ALL, write: false } }))
  it('reads everything they see and changes nothing', async () => {
    expect((await say(KIM, 'POST', '/contacts/query', {})).status).toBe(200)
    const no = { status: 403, json: { error: 'You need the right "Write and change things" for this. Ask an admin.', code: 'no_right' } }
    for (const [method, at, body] of [['PATCH', `/contacts/${SETS.kim.contact}`, { jobTitle: 'x' }], ['POST', '/messages', { contactId: SETS.kim.contact, channel: 'sms', body: 'Hi' }], ['PATCH', `/conversations/${SETS.kim.conversation}`, { status: 'closed' }], ['POST', '/assign', { what: 'contacts', ids: [SETS.nobody.contact], to: { kind: 'member', id: KIM } }]] as const) expect(await say(KIM, method, at, body), at).toEqual(no)
    expect((await say(KIM, 'POST', '/phone/dial', { phone: '+14155550110' })).status).toBe(403)
  })
  it('still has read marks, a bell, a profile and a picture of their own, and calls ring at nobody\'s who cannot take them', async () => {
    expect((await say(KIM, 'PATCH', `/conversations/${SETS.kim.conversation}`, { unread: 0 })).status).toBe(200)
    expect((await say(KIM, 'PATCH', '/me', { title: 'Accountant' })).status).toBe(200)
    const up = (q: string) => ask(KIM, 'POST', `/files?name=me.png${q}`, new TextEncoder().encode('x'), { 'content-type': 'image/png' })
    expect([(await up('&folder=Profile%20pictures')).status, (await up('')).status, (await up(`&folder=Profile%20pictures&contactId=${SETS.kim.contact}`)).status]).toEqual([200, 403, 403])
    const me = (await say(KIM, 'GET', '/me')).json
    expect(me.rights).toMatchObject({ write: false, calls: false, delete: false, reports: true, ai: true })
  })
  it('takes the old picture away for good when they change or remove theirs, and touches no other file', async () => {
    const up = async (who: string, folder: string) => (await (await ask(who, 'POST', `/files?name=me.png&folder=${encodeURIComponent(folder)}`, new TextEncoder().encode('x'), { 'content-type': 'image/png' })).json()).id as string
    const wear = async (photoId: string | null) => expect((await say(KIM, 'PATCH', '/me', { photoId })).status).toBe(200), there = (id: string) => ask(SAM, 'GET', `/files/${id}/content`).then(r => r.status)
    const [first, second, sams] = [await up(KIM, 'Profile pictures'), await up(KIM, 'Profile pictures'), await up(SAM, 'Profile pictures')], other = await up(KIM, 'Ask AI')
    sqlite.prepare("update files set folder = 'Brochures' where id = ?").run(other)
    await wear(first); await wear(first); await say(KIM, 'PATCH', '/me', { title: 'Accountant' }); expect(await there(first)).toBe(200)
    await wear(second); expect([await there(first), await there(second)]).toEqual([404, 200])
    await wear(null); expect(await there(second)).toBe(404)
    await wear(sams); await wear(other); await wear(null); expect([await there(sams), await there(other)]).toEqual([200, 200])
    expect((await say(KIM, 'DELETE', `/files/${other}`)).status).toBe(403)
  })
  it('gets nothing that is shared out between everybody', () => {
    expect(Array.from({ length: 6 }, () => giveTo({ kind: 'shared', people: 'everyone', skipAway: false }, 'all'))).not.toContain(KIM)
  })
  it('has everything back as it was when an admin lets them write again', async () => {
    changeKim({ rights: { export: true, give: false, write: false } })
    expect((await say(ADA, 'PATCH', `/team/${KIM}`, { rights: { write: true } })).json.rights).toMatchObject({ write: true, calls: true, export: true, give: false })
  })
})

describe('what the whole team has as one saved choice', () => {
  const keep = async (who: string, key: string, value: unknown) => (await say(who, 'PUT', `/prefs/${key}`, { value })).status, seen = async () => (await say(FIRST_ID, 'GET', '/prefs')).json
  it('is changed only by whoever has the right it belongs to, however the address is written', async () => {
    changeKim({ rights: { ...ALL, automations: false } })
    expect([await keep(KIM, 'automation_folders', ['A']), await keep(KIM, 'automation%5Ffolders', ['A']), await keep(KIM, '%61utomation_folders', ['A']), await keep(KIM, 'file_folders', ['Brochures']), await keep(KIM, 'setup_dismissed', true)]).toEqual([403, 403, 403, 200, 403])
    changeKim({ rights: { ...ALL, write: false } })
    expect([await keep(KIM, 'automation_folders', []), await keep(KIM, 'file_folders', []), await keep(KIM, 'files_view', 'list'), await keep(KIM, 'own_setup_dismissed', true), await keep(KIM, 'constructor', 1)]).toEqual([403, 403, 200, 200, 200])
    changeKim({ rights: ALL })
    expect([await keep(KIM, 'automation_folders', ['Sales']), await keep(ADA, 'setup_dismissed', true), await keep(FIRST_ID, 'setup_dismissed', true)]).toEqual([200, 403, 200])
    expect(await seen()).toMatchObject({ automation_folders: ['Sales'], file_folders: ['Brochures'], setup_dismissed: true })
  })
  it('takes only names as folders, and shows none for something else that is there already', async () => {
    for (const key of ['automation_folders', 'file_folders']) {
      for (const no of [5, null, 'Sales', { a: 1 }, [5], ['Sales', null], [''], ['x'.repeat(501)]]) expect(await keep(FIRST_ID, key, no), JSON.stringify(no).slice(0, 40)).toBe(400)
      setSetting(`pref_${key}`, 5); expect((await seen())[key]).toEqual([])
      setSetting(`pref_${key}`, ['Sales', null, 5, 'Care']); expect((await seen())[key]).toEqual(['Sales', 'Care'])
    }
  })
})

describe('a comment', () => {
  const write = async (who: string, body: object) => (await say(who, 'POST', '/messages', { contactId: SETS.kim.contact, channel: 'comment', body: 'Clal them', ...body })).json as { id: string }
  const kept = (id: string) => get('select body, mention_ids, error from messages where id = ?', id)
  it('is put right by whoever wrote it, says so, and tells whoever is named in it for the first time', async () => {
    sqlite.exec('delete from notifications')
    const { id } = await write(KIM, {})
    expect((await say(KIM, 'PATCH', `/messages/${id}`, { body: 'Call them, @Ada', mentionIds: [ADA] })).json).toMatchObject({ body: 'Call them, @Ada', mentionIds: [ADA], error: 'Edited', memberId: KIM })
    expect(bell(ADA)).toEqual(['Kim Lee mentioned you: Kimmarker Person'])
    // Named already, so there is nothing new.
    await say(KIM, 'PATCH', `/messages/${id}`, { body: 'Call them today, @Ada', mentionIds: [ADA] })
    expect(bell(ADA)).toHaveLength(1)
    expect((await say(KIM, 'PATCH', `/messages/${id}`, { body: 'x @Sam', mentionIds: [SAM] })).json).toMatchObject({ code: 'not_seen' })
    expect((await say(KIM, 'PATCH', `/messages/${id}`, { body: ' ' })).status).toBe(400)
    expect(kept(id)).toMatchObject({ body: 'Call them today, @Ada' })
  })
  it('is nobody else\'s to change, and an admin may take it away', async () => {
    changeKim({ sees: 'all' }); change(SAM, { sees: 'all' })
    const { id } = await write(KIM, {}), other = await write(KIM, {})
    for (const who of [SAM, ADA, FIRST_ID]) expect((await say(who, 'PATCH', `/messages/${id}`, { body: 'Mine' })).status, who).toBe(403)
    expect((await say(SAM, 'DELETE', `/messages/${id}`)).status).toBe(403)
    expect([(await say(ADA, 'DELETE', `/messages/${id}`)).status, (await say(KIM, 'DELETE', `/messages/${other.id}`)).status, kept(id), kept(other.id)]).toEqual([200, 200, undefined, undefined])
  })
  it('and nothing that went out to a customer can be changed that way', async () => {
    sqlite.prepare('update messages set member_id = ? where id = ?').run(KIM, SETS.kim.email)
    for (const who of [KIM, FIRST_ID]) expect([(await say(who, 'PATCH', `/messages/${SETS.kim.email}`, { body: 'x' })).status >= 400, (await say(who, 'DELETE', `/messages/${SETS.kim.email}`)).status >= 400]).toEqual([true, true])
    expect(pluck('select count(*) from messages where id = ?', SETS.kim.email)).toBe(1)
  })
})

describe('finding what somebody helps with', () => {
  const inbox = async (who: string, q: string) => (await say(who, 'GET', `/conversations?view=all&${q}`)).json.map((c: { id: string }) => c.id).sort()
  beforeEach(async () => {
    changeKim({ sees: 'all' })
    put('contact_followers', { contact_id: SETS.sam.contact, member_id: KIM, why: 'hand' })
    await say(ADA, 'POST', '/messages', { contactId: SETS.nobody.contact, channel: 'comment', body: '@Kim look', mentionIds: [KIM] })
  })
  it('in the inbox: where I am named, what I follow, and a tag, whosever contacts they are', async () => {
    expect(await inbox(KIM, 'about=following&who=me')).toEqual([SETS.sam.conversation])
    expect(await inbox(KIM, 'about=mentions&who=me')).toEqual([SETS.nobody.conversation])
    put('notes', { id: 'n1', contact_id: SETS.sam.contact, body: '@Kim', member_id: SAM, mention_ids: [KIM] })
    expect(await inbox(KIM, 'about=mentions')).toEqual([SETS.sam.conversation, SETS.nobody.conversation].sort())
    expect(await inbox(ADA, 'about=mentions')).toEqual([])
    sqlite.prepare('delete from contact_tags where contact_id <> ?').run(SETS.kim.contact)
    expect(await inbox(ADA, `tag=${SHARED.tag}`)).toEqual([SETS.kim.conversation]); expect(await inbox(ADA, `tag=${SHARED.otherTag}`)).toEqual([])
  })
  it('in a list of contacts, also with "me", and in the conditions of an automation', async () => {
    const list = async (who: string, op: string, value?: unknown) => (await say(who, 'POST', '/contacts/query', { filters: { match: 'all', conditions: [{ field: 'contact.follower_ids', op, value }] } })).json.rows.map((c: { id: string }) => c.id)
    expect(await list(KIM, 'includes_any', ['me'])).toEqual([SETS.sam.contact]); expect(await list(ADA, 'includes_any', ['me'])).toEqual([]); expect(await list(ADA, 'includes_any', [KIM])).toEqual([SETS.sam.contact])
    expect(await list(ADA, 'is_empty')).not.toContain(SETS.sam.contact)
    expect(contactRecord(getContact(SETS.sam.contact)).follower_ids).toEqual([KIM])
    expect(contactFields({ customFields: [], tags: [], pipelines: [] }).some(f => f.path === 'contact.follower_ids')).toBe(false)
  })
})

describe('who waits for an answer', () => {
  it('is listed by who has waited longest, and says since when', async () => {
    // Sam's customer wrote three hours ago and again just now. Kim's only an hour ago, and nobody's was answered.
    const wrote = (s: typeof SETS.kim, id: string, at: number) => { put('messages', { id, conversation_id: s.conversation, contact_id: s.contact, channel: 'sms', direction: 'in', status: 'received', body: 'x', created_at: at }); sqlite.prepare('update conversations set last_inbound_at = max(last_inbound_at, ?), last_message_at = ? where id = ?').run(at, at, s.conversation) }
    sqlite.exec("delete from messages where channel = 'call' or direction = 'out'")
    wrote(SETS.sam, 'w1', NOW - 3 * HOUR); wrote(SETS.sam, 'w2', NOW)
    put('messages', { id: 'answer', conversation_id: SETS.nobody.conversation, contact_id: SETS.nobody.contact, channel: 'sms', direction: 'out', status: 'sent', source: 'me', body: 'x', created_at: NOW })
    const rows = (await say(ADA, 'GET', '/conversations?view=needs_reply')).json as { id: string; waitingSince: number }[]
    expect(rows.map(r => [r.id, r.waitingSince])).toEqual([[SETS.sam.conversation, NOW - 3 * HOUR], [SETS.kim.conversation, NOW - HOUR]])
    expect((await say(ADA, 'GET', '/conversations?view=open')).json[0]).not.toHaveProperty('waitingSince')
  })
})
