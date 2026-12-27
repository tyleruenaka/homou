import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { db, members, notifications, sessions, settings, sqlite } from '../server/db/index.ts'
import { asCrm, changed, currentActor, emit, eventsSettled, onEvent, onTopics, runAs } from '../server/lib/bus.ts'
import { getAccount, getPref, removeSetting, setPref, setSetting } from '../server/lib/settings.ts'
import { notify, markSeen, readNotices } from '../server/services/activity.ts'
import { createContact, getContact, listContacts } from '../server/services/contacts.ts'
import { buildContext } from '../server/services/context.ts'
import { alone, assertOwn, eyesOf, firstPerson, forMe, giveTo, inHours, isAway, memberOf, personForNew, savePerson, sharesOf, startTeam, who, whoseOnly } from '../server/services/members.ts'
import { contacts, files } from '../server/db/schema.ts'
import { createTask, getTask, updateTask } from '../server/services/tasks.ts'
import { testEmail } from '../server/workflows/email.ts'
import * as input from '../shared/inputs.ts'
import { FIRST_ID, type CalendarTeam, type Give, type Me, type Ring, type SendAs, type Who } from '../shared/team.ts'
import { ADA, ALL, ask, changeKim, kimsEyes, KIM, makeTeam, NOW, SAM, SETS, SHARED, signIn } from './team-world.ts'

const DAY = 86_400_000
/** At the computer itself. */
const home = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, env: object = { door: 'home' }) =>
  app.request(`http://localhost:4747${path}`, { method, headers: { host: 'localhost:4747', ...(method !== 'GET' && { 'x-crm': '1', 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env)
const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>

describe('alone', () => {
  it('asks nobody who they are, and says so', async () => {
    expect(alone()).toBe(true)
    const me = await json(home('GET', '/api/me')) as Me
    expect(me).toMatchObject({ id: FIRST_ID, role: 'owner', alone: true, team: [], door: 'home', online: false, lookingAs: null })
    expect((await home('GET', '/api/contacts')).status).toBe(200)
    // Nothing is written because somebody looked.
    expect(sqlite.prepare('select count(*) from members').pluck().get()).toBe(0)
  })
  it('knows no person behind anything, and filters nothing', async () => {
    const c = createContact({ firstName: 'Ava' })
    expect(c.assignedId).toBeNull()
    expect(sqlite.prepare('select member_id from activities where contact_id = ?').pluck().get(c.id)).toBeNull()
    expect(currentActor()).toEqual({ actor: 'me', depth: 0, by: null, eyes: null, looks: false })
    notify('Something happened')
    expect(db.select().from(notifications).all()).toMatchObject([{ title: 'Something happened', memberId: null, kind: 'trouble', mail: null }])
    expect(buildContext({ contactId: c.id })).not.toHaveProperty('assigned')
    db.delete(contacts).run(); db.delete(notifications).run(); db.delete(settings).run()
  })
  it('refuses a request that somebody passed on, because then nobody sits here', async () => {
    for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'x-forwarded-host', 'cf-connecting-ip']) expect((await home('GET', '/api/contacts', undefined, { [h]: '203.0.113.7' })).status, h).toBe(403)
  })
  it('lets nobody in when it is not said which door it is, and knows its own names only', async () => {
    expect((await home('GET', '/api/contacts', undefined, {}, {})).status).toBe(403)
    expect((await home('GET', '/api/contacts', undefined, { host: 'localhost:4749' }, {})).status).toBe(401)
    expect((await home('GET', '/api/contacts', undefined, { host: 'crm.example.com' })).status).toBe(403)
    expect((await home('GET', '/api/contacts', undefined, { host: 'localhost:4749' })).status).toBe(403)
  })
})

describe('with a team', () => {
  beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); makeTeam() })

  it('takes the first person at the computer as who they are, and everybody else by their sign-in', async () => {
    expect(await json(home('GET', '/api/me'))).toMatchObject({ id: FIRST_ID, name: 'Olive Owner', email: 'olive@example.com', alone: false, door: 'home', team: [{ id: FIRST_ID }, { id: ADA }, { id: KIM }, { id: SAM }] })
    expect(await json(ask(KIM, 'GET', '/me'))).toMatchObject({ id: KIM, name: 'Kim Lee', role: 'member', door: 'team', team: [{ id: KIM }, { id: FIRST_ID }, { id: ADA }, { id: SAM }] })
    expect((await ask(null, 'GET', '/me')).status).toBe(401)
    // The other port is no way around it, whatever the browser sends along.
    expect((await ask(null, 'GET', '/me', undefined, { host: 'localhost:4747' })).status).toBe(403)
    expect((await ask(KIM, 'GET', '/me', undefined, { host: 'evil.example.com' })).status).toBe(403)
    expect((await ask(KIM, 'POST', '/notes', { body: 'x' }, { origin: 'https://evil.example.com' })).status).toBe(403)
    expect((await ask(KIM, 'POST', '/notes', { body: 'x' }, { 'x-crm': '0' })).status).toBe(403)
  })
  it('is not fooled by how an address is written', async () => {
    const { contact } = SETS.sam
    for (const at of [`/contacts/${contact}`, `/contacts/${contact.replace('0', '%30')}`, `/contacts/${contact}?x=1`]) expect((await ask(KIM, 'GET', at)).status, at).toBe(404)
    for (const at of [`//contacts/${contact}`, `/contacts/${contact}/`, `/CONTACTS/${contact}`, `/contacts%2F${contact}`]) expect([401, 403, 404], at).toContain((await ask(KIM, 'GET', at)).status)
    expect((await ask(KIM, 'HEAD', `/contacts/${contact}`)).status).toBe(404)
    expect((await ask(KIM, 'HEAD', '/backups')).status).toBe(403)
  })
  it('hears at the next request that a sign-in ended, somebody was paused or lost a right', async () => {
    const at = () => ask(KIM, 'GET', '/dashboards').then(r => r.status)
    expect(await at()).toBe(200)
    changeKim({ rights: { reports: false } }); expect(await at()).toBe(403); changeKim({ rights: ALL })
    changeKim({ status: 'paused' }); expect(await at()).toBe(401); changeKim({ status: 'active' })
    const mine = db.select().from(sessions).where(eq(sessions.memberId, KIM)).get()!
    db.update(sessions).set({ endsAt: Date.now() - 1 }).where(eq(sessions.id, mine.id)).run(); expect(await at()).toBe(401)
    db.update(sessions).set({ endsAt: mine.endsAt }).where(eq(sessions.id, mine.id)).run(); expect(await at()).toBe(200)
  })
  it('asks at the computer itself too, once the CRM has an address of its own', async () => {
    setSetting('team_address', 'https://crm.example.com')
    expect((await home('GET', '/api/me')).status).toBe(401)
    const secure = { host: 'crm.example.com', cookie: `__Host-crm=${signIn(KIM)}` }
    expect((await ask(null, 'GET', '/me', undefined, secure)).status).toBe(200)
    expect((await ask(null, 'GET', '/me', undefined, { host: 'crm.example.com', cookie: secure.cookie.replace('__Host-crm', 'crm') })).status).toBe(401)
    expect(await json(ask(null, 'GET', '/me', undefined, secure))).toMatchObject({ online: true })
    removeSetting('team_address')
    expect((await home('GET', '/api/me')).status).toBe(200)
  })

  it('asks for a right where one route does several things', async () => {
    const no = async (path: string, body: unknown, method = 'PATCH') => (await ask(KIM, method, path, body)).status
    changeKim({ rights: { ...ALL, give: false, bulk: false, delete: false }, sees: 'all' })
    expect(await no(`/contacts/${SETS.kim.contact}`, { assignedId: SAM })).toBe(403)
    expect(await no(`/contacts/${SETS.kim.contact}`, { assignedId: null })).toBe(403)
    expect(await no(`/contacts/${SETS.kim.contact}`, { assignedId: KIM })).toBe(200)
    expect(await no('/tasks/many', { changes: [{ id: SETS.kim.task, assignedId: SAM }] }, 'POST')).toBe(403)
    expect(await no('/contacts/import', { rows: [{ name: 'A', assignedId: SAM }] }, 'POST')).toBe(403)
    expect(await no('/contacts/tags', { ids: Array.from({ length: 26 }, (_, i) => `x${i}`), add: ['a'] }, 'POST')).toBe(403)
    for (const what of ['contacts', 'companies', 'opportunities']) for (const list of [{ ids: Array.from({ length: 26 }, (_, i) => `x${i}`), values: {} }, { changes: Array.from({ length: 26 }, (_, i) => ({ id: `x${i}` })) }]) expect(await no(`/${what}/many`, list, 'POST')).toBe(403)
    expect(await no('/contacts/many', { ids: [SETS.kim.contact], values: { 'contact.city': 'Oakland' } }, 'POST')).toBe(200)
    expect(await no(`/mailboxes/${SETS.kim.box}?deleteMail=true`, {}, 'DELETE')).toBe(403)
    expect(await no(`/mailboxes/${SETS.kim.box}`, { main: true })).toBe(403)
    expect(await no(`/mailboxes/${SETS.sam.box}`, { name: 'x' })).toBe(403)
    expect((await ask(ADA, 'PATCH', `/mailboxes/${SETS.sam.box}`, { name: 'x' })).status).toBe(403)
    expect((await ask(KIM, 'GET', `/google/open?tag=a&account=${SETS.sam.box}`)).status).toBe(403)
    // Somebody else's calendar would show through the times that are taken.
    const team = (people: unknown) => ({ mode: 'shared', people, shareBy: 'free', assignedFirst: true, assignContact: true, keepPerson: true, guestPicks: false })
    expect(await no(`/calendars/${SHARED.calendar}`, { conflictIds: [SETS.sam.googleCalendar] })).toBe(403)
    expect(await no(`/calendars/${SHARED.calendar}`, { googleCalendarId: SETS.sam.googleCalendar })).toBe(403)
    expect(await no(`/calendars/${SHARED.calendar}`, { team: team('everyone') })).toBe(403)
    expect(await no(`/calendars/${SHARED.calendar}`, { team: team([{ id: SAM, share: 1 }]) })).toBe(403)
    expect(await no(`/calendars/${SHARED.calendar}`, { team: team([{ id: KIM, share: 1 }]), conflictIds: [SETS.kim.googleCalendar, 'main/primary'] })).toBe(200)
    db.run('update calendars set team = null, conflict_ids = null')
    // A booking page of her own she makes herself. Any other type, or one with somebody else, is part of the setup.
    changeKim({ rights: {} })
    expect(await no('/calendars', { name: 'Talk to Kim', team: { ...team([{ id: KIM, share: 1 }]), mode: 'one' } }, 'POST')).toBe(200)
    expect([await no('/calendars', { name: 'x' }, 'POST'), await no('/calendars', { name: 'x', team: { ...team([{ id: SAM, share: 1 }]), mode: 'one' } }, 'POST'), await no('/calendars', { name: 'x', team: team([{ id: KIM, share: 1 }]) }, 'POST')]).toEqual([403, 403, 403])
    db.run("delete from calendars where name = 'Talk to Kim'")
    // A yes is hers to give. That the agent never asks anybody again is not.
    expect(await no(`/ai/approvals/${SETS.kim.question}/approve`, { always: true }, 'POST')).toBe(403)
    changeKim({ rights: ALL, sees: 'own' })
  })
  it('keeps somebody\'s own mailbox from admins and owners, also when several are changed at once', async () => {
    const paused = () => sqlite.prepare('select id from mailboxes where paused').pluck().all(), many = async (who: string, ...ids: string[]) => (await ask(who, 'PATCH', '/mailboxes', { ids, patch: { paused: true } })).status
    expect([await many(ADA, SETS.sam.box), await many(FIRST_ID, 'main', SETS.sam.box), await many(KIM, SETS.kim.box)]).toEqual([403, 403, 403]); expect(paused()).toEqual([])
    expect(await many(ADA, 'main')).toBe(200); expect(paused()).toEqual(['main'])
    db.run('update mailboxes set paused = 0')
  })
  it('takes a contact out of a company they only see by way of it, and puts it back', async () => {
    const lee = createContact({ name: 'Lee', companyName: 'Seen through Lee', assignedId: KIM }), many = (body: unknown) => ask(KIM, 'POST', '/contacts/many', body)
    const { was } = await json(many({ ids: [lee.id], values: { 'contact.company_name': null } }))
    expect(getContact(lee.id).companyId).toBeNull()
    expect((await many({ changes: [{ id: lee.id, companyId: lee.companyId }] })).status).toBe(404)
    expect((await many({ changes: was })).status).toBe(200)
    expect(getContact(lee.id).companyId).toBe(lee.companyId)
    const once = await json(many({ ids: [lee.id], values: { 'contact.company_name': 'One' } })), twice = await json(many({ ids: [lee.id], values: { 'contact.company_name': 'Two' } }))
    for (const { was } of [twice, once]) expect((await many({ changes: was })).status).toBe(200)
    expect(getContact(lee.id).companyId).toBe(lee.companyId)
    db.update(contacts).set({ companyId: null }).where(eq(contacts.id, lee.id)).run()
    expect((await many({ changes: was })).status).toBe(404)
    expect(getContact(lee.id).companyId).toBeNull()
    db.delete(contacts).where(eq(contacts.id, lee.id)).run()
  })
  it('gives nothing to somebody who left, or who never was', async () => {
    sqlite.prepare("update members set status = 'left' where id = ?").run(SAM)
    for (const assignedId of [SAM, 'nobody-there']) for (const [path, body] of [[`/contacts/${SETS.kim.contact}`, { assignedId }], [`/tasks/${SETS.kim.task}`, { assignedId }]] as const) expect((await ask(KIM, 'PATCH', path, body)).status, assignedId).toBe(404)
    sqlite.prepare("update members set status = 'active' where id = ?").run(SAM)
    expect(getContact(SETS.kim.contact).assignedId).toBe(KIM)
  })
  it('brings a deleted list back to whoever had it', async () => {
    const lists = async (who: string) => (await json(ask(who, 'GET', '/lists')) as { id: string }[]).map(l => l.id), filters = { match: 'all', conditions: [] }
    changeKim({ rights: {} })
    const { id } = await json(ask(KIM, 'POST', '/lists', { object: 'contact', name: 'Mine', filters })), back = { id, object: 'contact', name: 'Mine', filters }
    for (const more of [{}, { shared: false }]) {
      expect((await ask(KIM, 'DELETE', `/lists/${id}`)).status).toBe(200)
      expect(await json(ask(KIM, 'POST', '/lists', { ...back, ...more }))).toMatchObject({ id, memberId: KIM })
      expect([await lists(KIM), await lists(SAM), await lists(FIRST_ID)].map(l => l.includes(id))).toEqual([true, false, false])
    }
    // It is no way to take one over that is there.
    expect((await ask(SAM, 'POST', '/lists', { ...back, name: 'Taken' })).status).toBe(404)
    expect((await ask(FIRST_ID, 'DELETE', `/lists/${id}`)).status).toBe(404)
    // What was everybody's is that again.
    const ours = await json(ask(ADA, 'POST', '/lists', { object: 'contact', name: 'Ours', filters, shared: true }))
    await ask(ADA, 'DELETE', `/lists/${ours.id}`); await ask(ADA, 'POST', '/lists', { id: ours.id, object: 'contact', name: 'Ours', filters, shared: true })
    expect((await lists(SAM)).includes(ours.id)).toBe(true); expect((await ask(KIM, 'POST', '/lists', { id: ours.id, name: 'Taken' })).status).toBe(403)
    db.run("delete from smart_lists where name in ('Mine', 'Ours')"); changeKim({ rights: ALL })
  })
  it('says who follows a contact, to whoever sees the contact', async () => {
    sqlite.prepare("insert into contact_followers (contact_id, member_id, why, ends_at, created_at) values (?, ?, 'task', ?, 1)").run(SETS.kim.contact, SAM, NOW + DAY)
    changeKim({ rights: { give: false } })
    expect(await json(ask(KIM, 'GET', `/contacts/${SETS.kim.contact}/followers`))).toEqual([{ id: SAM, why: 'task', endsAt: NOW + DAY }])
    expect((await ask(KIM, 'GET', `/contacts/${SETS.sam.contact}/followers`)).status).toBe(404)
    db.run('delete from contact_followers'); changeKim({ rights: ALL })
  })
  it('fills a test email with somebody they see, because it goes to whatever address they type in', () => {
    const to = 'somewhere@example.com', test = (by: string) => runAs({ actor: 'me', by, eyes: eyesOf(memberOf(by)!), looks: false, depth: 0 }, () => testEmail(SHARED.workflow, { stepId: SHARED.step, wordingId: 'a', to })).message.subject
    expect([test(KIM), test(SAM)]).toEqual(['Hello Kimmarker', 'Hello Sammarker'])
  })
  it('says neither the name nor the id of somebody they do not see, also when a change is refused because of them', async () => {
    const res = await ask(KIM, 'POST', '/contacts', { name: 'New', email: 'sammarker@example.com' }), text = await res.text()
    expect(res.status).toBe(409)
    expect(text).toMatch(/in the CRM already, with Sam Rivera/)
    expect(text).not.toMatch(/Sammarker|00000000-/)
  })
  it('shows it through the eyes of somebody else, and changes nothing meanwhile', async () => {
    const look = await ask(ADA, 'POST', `/team/${KIM}/look`), cookie = `crm=${signIn(ADA)}; ${look.headers.get('set-cookie')!.split(';')[0]}`, as = (method: string, path: string, body?: unknown) => ask(null, method, path, body, { cookie })
    expect(await json(as('GET', '/me'))).toMatchObject({ id: KIM, lookingAs: { id: KIM, name: 'Kim Lee' } })
    expect((await as('GET', `/contacts/${SETS.sam.contact}`)).status).toBe(404)
    expect((await as('GET', `/contacts/${SETS.kim.contact}`)).status).toBe(200)
    expect(await json(as('GET', '/notifications'))).toEqual([]); expect(await json(as('GET', '/ai/threads'))).toEqual([])
    expect((await json(as('GET', '/lists'))).map((l: { id: string }) => l.id)).not.toContain(SETS.kim.list)
    for (const [method, path, body] of [['POST', '/notes', { body: 'x' }], ['PATCH', '/me', { title: 'x' }], ['POST', '/ai/chat', { message: 'x' }], ['GET', '/phone/token'], ['GET', '/google/open?tag=a']] as const) expect((await as(method, path, body)).status, path).toBe(409)
    expect((await as('DELETE', '/team/look')).status).toBe(200)
    // Never towards somebody who sees more, also with a cookie made by hand.
    expect(await json(ask(KIM, 'GET', '/me', undefined, { cookie: `crm=${signIn(KIM)}; crm-as=${FIRST_ID}` }))).toMatchObject({ id: KIM, lookingAs: null })
    expect((await ask(ADA, 'POST', `/team/${FIRST_ID}/look`)).status).toBe(403)
    expect((await ask(KIM, 'POST', `/team/${SAM}/look`)).status).toBe(403)
  })
  it('shows members the names of the others and nothing more', async () => {
    const kims = await json(ask(KIM, 'GET', '/team')), adas = await json(ask(ADA, 'GET', '/team'))
    expect(Object.keys(kims[0]).sort()).toEqual(['away', 'awayUntil', 'color', 'id', 'name', 'photoId', 'status'])
    expect(adas.find((p: { id: string }) => p.id === SAM)).toMatchObject({ email: 'sam@example.com', role: 'member', sees: 'own', mailboxes: [SETS.sam.box], todo: ['calls', 'hours', 'photo'] })
    expect(await json(ask(KIM, 'GET', '/account'))).toMatchObject({ businessName: 'Acme', ownerEmail: '', ownerPhone: '', dataDir: '' })
  })
  it('shows everybody the logo, which only admins change', async () => {
    const logo = `data:image/png;base64,${Buffer.from('a small picture').toString('base64')}`, set = async (who: string, value: string) => (await ask(who, 'PATCH', '/account', { logo: value })).status, seen = async (who: string) => (await json(ask(who, 'GET', '/account'))).logo
    expect(await seen(KIM)).toBe(''); expect(await set(KIM, logo)).toBe(403)
    expect(await set(ADA, logo)).toBe(200); expect(await seen(KIM)).toBe(logo)
    expect(JSON.stringify(getAccount())).not.toContain(logo)
    for (const no of ['https://example.com/logo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,"><b>', `data:image/png;base64,${'A'.repeat(80_000)}`]) expect(await set(ADA, no), no.slice(0, 40)).toBe(400)
    expect(await seen(KIM)).toBe(logo); expect(await set(ADA, '')).toBe(200); expect(await seen(KIM)).toBe('')
  })
  it('shows the picture of everybody to somebody with no rights who only sees their own, and lets them add theirs', async () => {
    changeKim({ rights: Object.fromEntries(Object.keys(ALL).map(r => [r, false])) })
    const add = async (who: string) => { const { id } = await json(ask(who, 'POST', '/files?name=me.png&folder=Profile%20pictures', new Uint8Array([137, 80, 78, 71]), { 'content-type': 'image/png' })); expect((await ask(who, 'PATCH', '/me', { photoId: id })).status).toBe(200); return id as string }
    const mine = await add(KIM), sams = await add(SAM), boss = await add(FIRST_ID)
    for (const id of [mine, sams, boss]) { const r = await ask(KIM, 'GET', `/files/${id}/content`); expect([r.status, r.headers.get('content-type')]).toEqual([200, 'image/png']) }
    expect((await json(ask(KIM, 'GET', '/me'))).team).toEqual(expect.arrayContaining([expect.objectContaining({ id: FIRST_ID, photoId: boss }), expect.objectContaining({ id: SAM, photoId: sams })]))
    changeKim({ rights: ALL }); for (const id of [KIM, SAM, FIRST_ID]) savePerson(id, { photoId: null })
    db.delete(files).run()
  })
  it('lets everybody change themselves, and nobody somebody else that way', async () => {
    expect(await json(ask(KIM, 'PATCH', '/me', { phone: '(415) 555-0177', title: 'Sales', role: 'owner', sees: 'all', rights: { delete: true }, id: SAM, status: 'left' }))).toMatchObject({ id: KIM, phone: '+14155550177', title: 'Sales', role: 'member', sees: 'own' })
    expect((await ask(KIM, 'PATCH', '/me', { email: 'Sam@Example.com' })).status).toBe(409)
    expect((await ask(KIM, 'PATCH', '/me', { email: 'olive@example.com' })).status).toBe(409)
    // An owner agreed to pay for calls to the number from before.
    savePerson(KIM, { ringPhone: true }); await ask(KIM, 'PATCH', '/me', { phone: '+14155550178' })
    expect(memberOf(KIM)!.ringPhone).toBe(false)
    // The first person's stand in the settings, where everything else reads them.
    expect(await json(home('PATCH', '/api/me', { name: 'Olive O.' }))).toMatchObject({ name: 'Olive O.' })
    expect(await json(home('GET', '/api/account'))).toMatchObject({ ownerName: 'Olive O.' })
  })

  it('carries along who did it, and never what they see', async () => {
    const heard: unknown[] = [], told: unknown[] = [], eyes = kimsEyes()
    onEvent(e => { heard.push([e.type, e.by, currentActor()]) }); onTopics(() => { told.push(currentActor()) })
    runAs({ actor: 'me', by: KIM, eyes, looks: true, depth: 0 }, () => {
      emit('note.created', { data: {} }); changed('notes')
      expect(asCrm(() => currentActor())).toEqual({ actor: 'me', by: KIM, eyes: null, looks: false, depth: 0, runId: undefined })
      // Work done for a run belongs to nobody's run, but still to the same person.
      expect(runAs({ actor: 'sync', depth: 99 }, () => currentActor())).toEqual({ actor: 'sync', by: KIM, eyes, looks: true, depth: 99 })
    })
    await eventsSettled(); await new Promise(done => setTimeout(done, 80))
    expect(heard).toEqual([['note.created', KIM, expect.objectContaining({ by: KIM, eyes: null, looks: false })]])
    expect(told.length).toBeGreaterThan(0)
    for (const ctx of told) expect(ctx).toMatchObject({ by: null, eyes: null, looks: false })
  })
  it('mixes nobody up who asks at the same moment', async () => {
    const people = [[KIM, SETS.kim], [SAM, SETS.sam]] as const
    await Promise.all(Array.from({ length: 60 }, async (_, i) => {
      const [who, theirs] = people[i % 2], rows = (await json(ask(who, 'POST', '/contacts/query', {}))).rows as { id: string }[]
      expect(rows.map(r => r.id)).toEqual([theirs.contact])
    }))
  })
  it('gives everybody saved choices of their own', () => {
    const as = <T,>(by: string | null, fn: () => T) => runAs({ actor: 'me', by, depth: 0 }, fn)
    as(null, () => setPref('files_view', 'grid')); as(KIM, () => setPref('files_view', 'list')); as(KIM, () => setPref('file_folders', ['Shared'])); as(KIM, () => setPref('automation_folders', ['Sales']))
    expect([as(null, () => getPref('files_view')), as(FIRST_ID, () => getPref('files_view')), as(KIM, () => getPref('files_view')), as(SAM, () => getPref('files_view')), as(SAM, () => getPref('file_folders')), as(SAM, () => getPref('automation_folders'))]).toEqual(['grid', 'grid', 'list', null, ['Shared'], ['Sales']])
  })
  it('tells every open tab when the names of the folders change, and not of a choice of one person', async () => {
    const heard: string[] = [], pause = () => new Promise(done => setTimeout(done, 80))
    onTopics(topics => { heard.push(...topics) })
    await pause(); heard.length = 0
    setPref('files_view', 'list'); await pause(); expect(heard).not.toContain('prefs')
    setPref('automation_folders', ['Sales', 'Care']); await pause(); expect(heard).toContain('prefs')
  })
  it('puts news in the bell of whom it is for', () => {
    db.delete(notifications).run()
    const bells = () => Object.fromEntries([FIRST_ID, ADA, KIM, SAM].map(id => [id, db.select().from(notifications).where(eq(notifications.memberId, id)).all().map(n => n.title)]).filter(([, l]) => l.length))
    notify('A mailbox stopped'); expect(bells()).toEqual({ [FIRST_ID]: ['A mailbox stopped'], [ADA]: ['A mailbox stopped'] })
    db.delete(notifications).run()
    // Only who sees them hears of them, however they are named.
    notify('Wrote', { to: { kind: 'everyone' }, about: SETS.sam.contact, kind: 'message' }); expect(Object.keys(bells())).toEqual([FIRST_ID, ADA, SAM])
    db.delete(notifications).run()
    notify('Yours', { to: { kind: 'assigned' }, about: SETS.kim.contact, kind: 'given', link: '/contacts/x' }); expect(bells()).toEqual({ [KIM]: ['Yours'] })
    expect(db.select().from(notifications).get()).toMatchObject({ kind: 'given', mail: 'due' })
    runAs({ actor: 'me', by: KIM, depth: 0 }, () => notify('You gave it to yourself', { to: [KIM], kind: 'given' })); expect(bells()).toEqual({ [KIM]: ['Yours'] })
    runAs({ actor: 'me', by: KIM, depth: 0 }, () => notify('Your text was not sent', { to: [KIM], kind: 'trouble' })); expect(bells()[KIM]).toHaveLength(2)
    // Three lines each before they become one, for each person by themselves.
    for (let i = 0; i < 5; i++) notify(`Person ${i} texted you`, { to: [SAM], kind: 'message', group: 'messages', link: `/conversations/${i}`, who: `Person ${i}` })
    expect(bells()[SAM]).toEqual(['5 people wrote to you'])
    runAs({ actor: 'me', by: SAM, depth: 0 }, () => markSeen('/contacts/x')); expect(db.select().from(notifications).where(eq(notifications.link, '/contacts/x')).get()!.readAt).toBeNull()
    runAs({ actor: 'me', by: KIM, depth: 0 }, () => readNotices()); expect(db.select().from(notifications).all().filter(n => n.readAt).map(n => n.memberId)).toEqual([KIM, KIM])
  })
})

describe('who, and whose', () => {
  const kim = () => memberOf(KIM)!
  it('finds whom something is for, without who left', () => {
    const ids = { contactId: SETS.kim.contact, opportunityId: SETS.sam.deal, appointmentId: SETS.kim.meeting }
    expect(who({ kind: 'assigned' }, ids)).toEqual([KIM]); expect(who({ kind: 'deal' }, ids)).toEqual([SAM]); expect(who({ kind: 'host' }, ids)).toEqual([KIM]); expect(who({ kind: 'admins' })).toEqual([FIRST_ID, ADA])
    expect(who({ kind: 'members', ids: [SAM, 'gone', KIM, KIM] })).toEqual([KIM, SAM]); expect(who({ kind: 'followers' }, ids)).toEqual([])
    changeKim({ status: 'left' })
    expect(who({ kind: 'assigned' }, ids)).toEqual([]); expect(who({ kind: 'everyone' })).toEqual([FIRST_ID, ADA, SAM]); expect(sharesOf('everyone').map(s => s.id)).toEqual([FIRST_ID, ADA, SAM])
    changeKim({ status: 'active' })
  })
  it('knows days off and hours in the time zone of the person', () => {
    const tokyo = { ...kim(), timezone: 'Asia/Tokyo', daysOff: [{ from: '2026-12-25', to: '2026-12-25' }], hours: { fri: [{ start: '09:00', end: '17:00' }] } }, at = (iso: string) => Date.parse(iso)
    // Still the 24th in London, already the 25th there.
    expect([isAway(tokyo, at('2026-12-24T16:00Z')), isAway(tokyo, at('2026-12-24T14:00Z')), isAway(tokyo, at('2026-12-25T16:00Z'))]).toEqual([true, false, false])
    expect([inHours(tokyo, at('2026-12-25T01:00Z')), inHours(tokyo, at('2026-12-24T23:00Z')), inHours(tokyo, at('2026-12-25T08:00Z'))]).toEqual([true, false, false])
    expect([isAway({ ...kim(), awayUntil: Date.now() + DAY }), isAway(kim()), inHours(kim())]).toEqual([true, false, true])
  })
  it('gives things to one, to several in turn, or to whoever a field names', () => {
    expect(giveTo({ kind: 'member', id: KIM }, 'a')).toBe(KIM); expect(giveTo({ kind: 'member', id: 'gone' }, 'a')).toBeNull(); expect(giveTo({ kind: 'nobody' }, 'a')).toBeNull()
    const six = () => Array.from({ length: 6 }, () => giveTo({ kind: 'shared', people: 'everyone', skipAway: true }, 'b')).sort()
    changeKim({ away_until: Date.now() + DAY }); expect(six()).toEqual([FIRST_ID, FIRST_ID, ADA, ADA, SAM, SAM].sort()); changeKim({ away_until: null })
    sqlite.prepare("insert into custom_fields (id, object, key, name, type, created_at) values ('manager', 'contact', 'manager', 'Manager', 'member', 1)").run()
    db.update(contacts).set({ custom: { manager: SAM } }).where(eq(contacts.id, SETS.kim.contact)).run()
    expect(giveTo({ kind: 'field', path: 'contact.manager' }, 'c', { contactId: SETS.kim.contact })).toBe(SAM)
  })
  it('knows whose somebody new is', () => {
    expect(personForNew()).toBeNull(); expect(personForNew(KIM)).toBe(KIM)
    setSetting('new_contacts', { to: { kind: 'member', id: SAM }, ownNumber: false })
    expect(personForNew(KIM)).toBe(SAM)
    setSetting('new_contacts', { to: { kind: 'first' }, ownNumber: true })
    expect([personForNew(), personForNew(KIM), personForNew(null, { to: { kind: 'member', id: ADA }, ownNumber: true })]).toEqual([null, KIM, ADA])
    removeSetting('new_contacts')
  })
  it('puts who asks in the place of "me", and only where a person is meant', () => {
    const filters = { match: 'all' as const, conditions: [{ field: 'contact.assigned_id', op: 'includes_any' as const, value: ['me', SAM] }, { field: 'contact.manager', op: 'includes_any' as const, value: ['me'] }, { field: 'contact.first_name', op: 'is' as const, value: 'me' }] }
    expect(runAs({ actor: 'me', by: KIM, depth: 0 }, () => forMe(filters))!.conditions.map(c => c.value)).toEqual([[KIM, SAM], [KIM], 'me'])
    const mine = (by: string, extra = {}) => runAs({ actor: 'me', by, depth: 0 }, () => listContacts({ filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: ['me'] }] }, ...extra })).ids
    expect([mine(KIM), mine(SAM)]).toEqual([[SETS.kim.contact], [SETS.sam.contact]])
    expect(whoseOnly(contacts.assignedId, undefined)).toBeUndefined()
    expect(['me', 'none', 'both', SAM].map(w => runAs({ actor: 'me', by: KIM, depth: 0 }, () => listContacts({ who: w })).ids.sort())).toEqual([[SETS.kim.contact], [SETS.nobody.contact], [SETS.kim.contact, SETS.nobody.contact].sort(), [SETS.sam.contact]])
  })
  it('fills in the person of a contact and of a meeting', () => {
    const { assigned, host } = buildContext({ appointmentId: SETS.kim.meeting })
    expect(assigned).toMatchObject({ name: 'Kim Lee', first_name: 'Kim', email: 'kim@example.com', title: 'Sales' }); expect(host).toMatchObject({ name: 'Kim Lee' })
    expect(buildContext({}, KIM).user).toMatchObject({ first_name: 'Kim' }); expect(buildContext({}).user).toMatchObject({ first_name: 'Olive' })
    expect(buildContext({ contactId: SETS.nobody.contact }).assigned).toEqual({})
  })
  it('lets everybody change their own list, and what is everybody\'s only with the right', () => {
    const as = (rights: object) => { changeKim({ rights }); return (memberId: string | null) => { try { runAs({ actor: 'me', by: KIM, eyes: eyesOf(kim()), depth: 0 }, () => assertOwn({ memberId })); return true } catch { return false } } }
    expect([KIM, null, SAM].map(as({}))).toEqual([true, false, false]); expect([KIM, null, SAM].map(as({ setup: true }))).toEqual([true, true, false]); changeKim({ rights: ALL })
    assertOwn({ memberId: SAM })
  })
})

describe('the day a team begins', () => {
  it('makes what is open the first person\'s, and leaves contacts and what is done alone', () => {
    db.run("delete from members where id <> 'owner'")
    const c = createContact({ firstName: 'Una' }), open = createTask({ title: 'Open', contactId: c.id }), done = createTask({ title: 'Done' })
    updateTask(done.id, { completedAt: NOW })
    const was = getTask(open.id).updatedAt
    expect(alone()).toBe(true)
    db.transaction(() => { startTeam(); db.insert(members).values({ name: 'New One', short: 'new111' }).run() })
    expect(alone()).toBe(false)
    expect([getTask(open.id).assignedId, getTask(done.id).assignedId, getContact(c.id).assignedId]).toEqual([FIRST_ID, null, null])
    expect(getTask(open.id).updatedAt).toBe(was)
    expect(sqlite.prepare("select member_id, others_send from mailboxes where id = 'main'").get()).toEqual({ member_id: FIRST_ID, others_send: 0 })
    // Nobody gave them away, so nobody can take that back.
    expect(sqlite.prepare('select count(*) from assign_log').pluck().get()).toBe(0)
    startTeam({ mainMailbox: 'team' })
    expect(sqlite.prepare("select member_id, others_send from mailboxes where id = 'main'").get()).toEqual({ member_id: null, others_send: 1 })
    expect(firstPerson()).toMatchObject({ id: FIRST_ID, short: '0', role: 'owner' })
    db.delete(members).where(eq(members.name, 'New One')).run()
    expect(alone()).toBe(true)
  })
})

/** The words in shared/inputs.ts and the types in shared/team.ts say the same, or a builder would send what the server refuses. */
describe('what may be sent', () => {
  it('fits the types', () => {
    const team = { mode: 'shared', people: 'everyone', shareBy: 'even', assignedFirst: true, assignContact: false, keepPerson: true, guestPicks: false } satisfies CalendarTeam
    expect(input.calendarTeam.parse(team)).toEqual(team)
    for (const to of [{ kind: 'member', id: KIM }, { kind: 'shared', people: 'everyone', skipAway: true }, { kind: 'shared', people: [{ id: KIM, share: 1 }], skipAway: false }, { kind: 'field', path: 'contact.manager' }, { kind: 'nobody' }] satisfies Give[]) expect(input.giveInput.parse(to)).toEqual(to)
    for (const as of [{ kind: 'usual' }, { kind: 'assigned', otherwise: { id: KIM } }, { kind: 'member', id: KIM, otherwise: 'skip' }] satisfies SendAs[]) expect(input.sendAsInput.parse(as)).toEqual(as)
    for (const w of [{ kind: 'admins' }, { kind: 'members', ids: [KIM] }, { kind: 'field', path: 'x' }] satisfies Who[]) expect(input.whoInput.parse(w)).toEqual(w)
    for (const ring of [['everyone'], [[KIM], [SAM, ADA]], null] satisfies (Ring | null)[]) expect(input.ringInput.parse(ring)).toEqual(ring)
    expect(() => input.ringInput.parse([Array(11).fill(KIM)])).toThrow()
    expect(input.addPeopleInput.parse({ people: [{ email: 'Kim.Lee@Example.com' }] })).toEqual({ people: [{ email: 'kim.lee@example.com' }], role: 'member', sees: 'all' })
    expect(() => input.addPeopleInput.parse({ people: [{}] })).toThrow(/name or an email/)
    // Nobody slips a role, a status or an id into what they say about themselves.
    expect(input.meInput.parse({ role: 'owner', status: 'left', id: 'x', sees: 'all', rights: {}, ringPhone: true, aiCapUsd: 1 })).toEqual({})
  })
})
