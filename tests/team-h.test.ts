import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dashboard, Query, WidgetData } from '../shared/metrics.ts'
import { TEAM_TEMPLATE } from '../shared/dashboard-templates.ts'
import { FIRST_ID } from '../shared/team.ts'
import { app } from '../server/app.ts'
import { db, members, notifications, sqlite } from '../server/db/index.ts'
import { asCrm, eventsSettled, runAs } from '../server/lib/bus.ts'
import { setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { notify } from '../server/services/activity.ts'
import { automationStats } from '../server/services/automation-stats.ts'
import { mailOf, sendNotices } from '../server/services/notices.ts'
import { catalogInfo, runQuery } from '../server/services/metrics.ts'
import { remind } from '../server/services/reminders.ts'
import { overview, todayView } from '../server/services/reports.ts'
import { changeState, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'
import { ADA, ALL, ask, DAY, HOUR, KIM, kimsEyes, makeTeam, NOW, put, SAM, SETS, SHARED, WORD } from './team-world.ts'

/** What letter H of the team functions has to hold: news to the right person, numbers for each of them, Home, and whose a dashboard is. */
const MIN = 60_000
const get = async <T = any>(who: string, at: string) => (await (await ask(who, 'GET', at)).json()) as T
const bell = (who: string | null) => db.select().from(notifications).all().filter(n => n.memberId === who).map(n => n.title)
/** Null stays null, for what somebody has not set. */
const changeKim = (patch: Record<string, unknown>) => { for (const [k, v] of Object.entries(patch)) sqlite.prepare(`update members set ${k} = ? where id = ?`).run(v && typeof v === 'object' ? JSON.stringify(v) : v, KIM) }
const back = async (fn: () => unknown) => { sqlite.exec('savepoint h'); try { await fn(); await eventsSettled() } finally { sqlite.exec('rollback to h; release h') } }

describe('alone', () => {
  it('one line in the bell, no email and no page about teammates, and of the fields only whose something is', async () => {
    put('contacts', { id: 'c', first_name: 'Maya', last_name: 'Chen' }); put('calendars', { id: 'cal', name: 'Demo', slug: 'solo', availability: {} })
    put('tasks', { id: 't', title: 'Call Maya', due_at: NOW + MIN }); put('appointments', { id: 'a', calendar_id: 'cal', contact_id: 'c', title: 'Demo', start_at: NOW + 11 * MIN, end_at: NOW + HOUR })
    remind(NOW); remind(NOW + MIN)
    expect(db.select().from(notifications).all().map(n => [n.title.replace(/ at .*/, ''), n.memberId, n.kind, n.mail])).toEqual([['Due now: Call Maya', null, 'task', null], ['Demo starts', null, 'meeting', null]])
    await sendNotices(NOW + 2 * MIN)
    expect(db.select().from(notifications).all()).toHaveLength(2)
    expect(catalogInfo().some(s => s.key === 'team')).toBe(false)
    expect([...new Set(catalogInfo().flatMap(s => s.fields.map(f => f.path)).filter(p => /(assigned|member|decided|follower)_ids?$/.test(p)))].sort()).toEqual(['company.assigned_id', 'contact.assigned_id', 'opportunity.assigned_id', 'task.assigned_id'])
    expect(catalogInfo().find(s => s.key === 'messages')!.fields.find(f => f.path === 'message.sent_by')!.options![0]).toEqual({ value: 'me', label: 'You' })
    const w = put('workflows', { id: 'solo', name: 'Solo', draft: { triggers: [], steps: [] }, settings: {} })
    expect(automationStats(w)).not.toHaveProperty('teammates')
    // Somebody typing it into the address of a page gets the same as without.
    const home = async (q: string) => (await (await app.request(`http://localhost:4747/api/reports/today${q}`, { headers: { host: 'localhost:4747' } }, { door: 'home' })).json()) as Record<string, unknown>
    expect(await home('?who=none')).toEqual(await home(''))
    for (const t of ['notifications', 'tasks', 'appointments', 'workflows', 'contacts', 'calendars', 'settings']) sqlite.exec(`delete from ${t}`)
  })
})

describe('with a team', () => {
  beforeAll(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); makeTeam(); db.delete(notifications).run() })
  beforeEach(() => { changeKim({ sees: 'own', rights: ALL, notices: {}, hours: null, days_off: [], away_until: null, status: 'active', timezone: null }) })

  describe('news', () => {
    it('goes to whoever it is about: a task to its person, a meeting to whom it is with, in the time of each', () => back(() => {
      const at = NOW + 40 * DAY
      put('tasks', { id: 'k', title: 'Kim calls', due_at: at, assigned_id: KIM, contact_id: SETS.sam.contact }); put('tasks', { id: 's', title: 'Sam wrote it down', due_at: at, member_id: SAM }); put('tasks', { id: 'o', title: 'Nobody\'s', due_at: at })
      changeKim({ timezone: 'America/New_York' })
      put('appointments', { id: 'm', calendar_id: SHARED.calendar, contact_id: SETS.kim.contact, title: 'Demo', start_at: at + 9.5 * MIN, end_at: at + HOUR, assigned_id: SAM, with_ids: [KIM] })
      vi.useFakeTimers({ toFake: ['Date'], now: at })
      try { remind(at - MIN); db.delete(notifications).run(); remind(at + 1); remind(at + 2) } finally { vi.useRealTimers() }
      const [kims, sams] = [bell(KIM), bell(SAM)], hour = (t: string) => Number(/at (\d+):/.exec(t)![1])
      expect(kims).toEqual(['Due now: Kim calls', expect.stringMatching(/^Demo starts at/)]); expect(sams).toEqual(['Due now: Sam wrote it down', expect.stringMatching(/^Demo starts at/)])
      expect((hour(kims[1]) - hour(sams[1]) + 12) % 12).toBe(3)
      expect(bell(FIRST_ID)).toEqual(['Due now: Nobody\'s']); expect(bell(ADA)).toEqual([])
    }))
    it('tells each of them once a day, when they begin, what is due and whom they meet', () => back(async () => {
      // A Wednesday at 9:30 in Los Angeles.
      const at = Date.parse('2027-06-09T16:30:00Z'), day = (h: number) => at + (h - 9.5) * HOUR
      for (const t of ['tasks', 'appointments', 'notifications']) sqlite.exec(`delete from ${t}`)
      put('tasks', { id: 'a', title: 'Late one', due_at: day(-20), assigned_id: KIM }); put('tasks', { id: 'b', title: 'Today', due_at: day(15), assigned_id: KIM }); put('tasks', { id: 'c', title: 'Tomorrow', due_at: day(40), assigned_id: KIM }); put('tasks', { id: 'd', title: 'Done', due_at: day(10), completed_at: at, assigned_id: KIM })
      put('appointments', { id: 'm', calendar_id: SHARED.calendar, contact_id: SETS.kim.contact, title: 'Demo', start_at: day(14), end_at: day(15), assigned_id: KIM }); put('appointments', { id: 'x', calendar_id: SHARED.calendar, contact_id: SETS.kim.contact, title: 'Off', start_at: day(14), end_at: day(15), assigned_id: KIM, status: 'cancelled' })
      changeKim({ hours: { wed: [{ start: '09:00', end: '17:00' }] } })
      const said = () => db.select().from(notifications).where(eq(notifications.kind, 'summary')).all().map(n => [n.memberId, n.title, n.body, n.mail])
      await sendNotices(day(8.9)); expect(said()).toEqual([])
      await sendNotices(at); await sendNotices(at + HOUR)
      expect(said()).toEqual([[KIM, 'Today: 1 meeting and 2 tasks, 1 late', '2:00 PM Demo, Kimmarker Person · Late one (late) · Today', 'due']])
      // Not on a day without hours, not while away, and not when the computer only wakes up in the afternoon.
      for (const [patch, when] of [[{ hours: { thu: [{ start: '09:00', end: '17:00' }] } }, at + 7 * DAY], [{ hours: null, away_until: at + 20 * DAY }, at + 7 * DAY], [{ hours: null, away_until: null }, at + 7 * DAY + 5 * HOUR]] as const) { db.delete(notifications).run(); changeKim(patch); await sendNotices(when); expect(said().filter(s => s[0] === KIM)).toEqual([]) }
    }))
    it('is only marked as read in the bell of whoever reads it (trap 4)', () => back(async () => {
      notify('For both', { to: [KIM, SAM], kind: 'given' })
      await ask(KIM, 'POST', '/notifications/read', {})
      expect(db.select().from(notifications).all().filter(n => n.title === 'For both').map(n => [n.memberId, !!n.readAt])).toEqual(expect.arrayContaining([[KIM, true], [SAM, false]]))
    }))
    it('about a message leaves the bells of the others once one of them answers it or takes that person', () => back(async () => {
      changeKim({ sees: 'open' }); sqlite.prepare("update members set sees = 'open' where id = ?").run(SAM)
      const talk = SETS.nobody.conversation, tell = () => { db.delete(notifications).run(); runAs({ actor: 'contact', depth: 0 }, () => notify('Ava texted you', { to: { kind: 'everyone' }, kind: 'message', about: SETS.nobody.contact, link: `/conversations/${talk}` })); db.update(notifications).set({ createdAt: NOW }).run() }
      const who = () => db.select().from(notifications).all().filter(n => n.kind === 'message').map(n => n.memberId).sort(), all = [KIM, SAM, ADA, FIRST_ID].sort()
      const out = (id: string, source: string) => put('messages', { id, contact_id: SETS.nobody.contact, conversation_id: talk, channel: 'sms', direction: 'out', status: 'sent', body: 'Hi', source, member_id: SAM, created_at: NOW + MIN })
      tell(); await sendNotices(NOW + MIN); expect(who()).toEqual(all)
      // An automation that writes is no answer.
      out('auto', 'workflow'); await sendNotices(NOW + 2 * MIN); expect(who()).toEqual(all)
      out('hand', 'me'); await sendNotices(NOW + 2 * MIN); expect(who()).toEqual([SAM])
      sqlite.exec("delete from messages where id in ('auto', 'hand')")
      tell(); put('assign_log', { id: 'took', at: NOW + MIN, by_id: KIM, to_id: KIM, items: { contacts: [[SETS.nobody.contact, null, KIM]] } })
      await sendNotices(NOW + 2 * MIN); expect(who()).toEqual([KIM])
      sqlite.prepare("update members set sees = 'own' where id = ?").run(SAM)
    }))
    it('can be anything somebody typed, and is only text in the email', () => {
      const { subject, body, html } = mailOf([{ title: 'Maya <b>Chen</b>\nBcc: x@example.com', body: '<img src=x onerror=alert(1)> · 2', link: '/contacts/1' }, { title: 'Second', body: null, link: null }])
      expect(subject).toBe('Maya <b>Chen</b> Bcc: x@example.com, and 1 more')
      expect(html).not.toMatch(/<img|<b>Chen/)
      // Nobody else can open the CRM yet, so a link would lead nowhere.
      expect(`${body}${html}`).not.toMatch(/http|href/)
      setSetting('team_address', 'https://crm.example.com')
      expect(mailOf([{ title: 'Ava', body: null, link: '/contacts/1' }]).html).toContain('href="https://crm.example.com/contacts/1"')
      setSetting('team_address', null)
    })
  })

  describe('numbers', () => {
    const total = (source: string, who: string | undefined, more: Partial<Query> = {}, by: string | null = null) => runAs({ actor: 'me', by, depth: 0 }, () => runQuery({ source, measures: [{ op: 'count' }], ...more }, { range: 'all', who }).columns[0].total)
    const per = (metric: string, by: string | null = null, eyes = false) => runAs({ actor: 'me', by, eyes: eyes ? kimsEyes() : null, looks: eyes, depth: 0 }, () => Object.fromEntries(runQuery({ source: 'team', measures: [{ metric }], groupBy: { field: 'team.member_id' } }, { range: 'all' }).rows.map(r => [r.key, r.values[0]])))
    it('count work for who did it and results for whose they are, and what was before the team for the first person', () => back(() => {
      const text = (id: string, member: string | null, source = 'me') => put('messages', { id, contact_id: SETS.sam.contact, conversation_id: SETS.sam.conversation, channel: 'sms', direction: 'out', status: 'sent', body: 'Hi', source, member_id: member, created_at: NOW - 30 * MIN })
      text('k', KIM); text('old', null); text('auto', KIM, 'workflow')
      put('opportunities', { id: 'won', name: 'Big one', contact_id: SETS.sam.contact, pipeline_id: SHARED.pipeline, stage_id: SHARED.stage, status: 'won', closed_at: NOW, value_cents: 50_000, assigned_id: SAM })
      put('opportunities', { id: 'free', name: 'Free one', pipeline_id: SHARED.pipeline, stage_id: SHARED.stage, status: 'won', closed_at: NOW, value_cents: 100 })
      put('messages', { id: 'mc', contact_id: SETS.kim.contact, conversation_id: SETS.kim.conversation, channel: 'call', direction: 'out', status: 'sent', body: '', created_at: NOW }); put('calls', { id: 'c1', message_id: 'mc', contact_id: SETS.kim.contact, direction: 'out', status: 'completed', member_id: KIM, started_at: NOW })
      // Kim wrote to Sam's contact. It is her work, and the win stays his.
      expect(per('texts')).toEqual({ [KIM]: 1, [FIRST_ID]: 1 })
      expect(per('won_value')).toEqual({ [SAM]: 50_000, null: 100 })
      // The three missed calls in this world are nobody's work.
      expect(per('calls')).toEqual({ [KIM]: 1 })
      expect(per('answers')).toEqual({ [KIM]: 1 })
      // By herself she only counts what she sees.
      expect(per('texts', KIM, true)).toEqual({}); expect(per('won_value', KIM, true)).toEqual({}); expect(per('calls', KIM, true)).toEqual({ [KIM]: 1 })
    }))
    it('can be asked for one teammate, for nobody and for "me", whatever is counted', () => {
      expect(['contacts', 'opportunities', 'tasks', 'emails', 'messages'].map(s => [total(s, undefined), total(s, KIM), total(s, 'none'), total(s, 'me', {}, SAM), total(s, 'both', {}, SAM)])).toEqual([[3, 1, 1, 1, 2], [6, 2, 2, 2, 4], [9, 3, 2, 3, 5], [3, 1, 1, 1, 2], [6, 2, 1, 2, 3]])
      const mine: Partial<Query> = { filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: ['me'] }] } }
      expect([total('contacts', undefined, mine, KIM), total('contacts', undefined, mine)]).toEqual([1, 0])
      expect(total('contacts', undefined, { filters: { match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'is', value: 'Kim Lee' }] } })).toBe(1)
      // Every kind of thing knows whom it counts for.
      for (const s of catalogInfo()) expect([s.key, typeof total(s.key, KIM), typeof total(s.key, 'none')]).toEqual([s.key, 'number', 'number'])
    })
    it('lead to the same list, narrowed to that person', () => {
      const link = (who?: string) => runQuery({ source: 'contacts', measures: [{ metric: 'contacts' }] }, { range: '30d', type: 'number', who }).columns[0].link
      expect(decodeURIComponent(link(KIM)!)).toContain(`"contact.assigned_id","op":"includes_any","value":["${KIM}"]`)
      expect(decodeURIComponent(link()!)).not.toContain('assigned_id'); expect(link('both')).toBeUndefined()
    })
    it('of the overview are the same for one teammate as when there was nobody else', () => {
      const days = { from: '2020-01-01', to: '2024-12-31' }, now = { from: new Date(NOW - 30 * DAY).toISOString().slice(0, 10), to: new Date(NOW + DAY).toISOString().slice(0, 10) }
      const all = overview(now), kims = overview({ ...now, who: KIM }), nobodys = overview({ ...now, who: 'none' }), sams = overview({ ...now, who: SAM })
      for (const key of ['newContacts', 'newDeals', 'lostDeals', 'openValueCents'] as const) expect([key, kims.totals[key]! + nobodys.totals[key]! + sams.totals[key]!]).toEqual([key, all.totals[key]])
      expect([all, kims, nobodys, sams].map(r => [r.tasks.done, r.sources.length, r.lostReasons.length, r.automations.aiRuns])).toEqual([[3, 3, 3, 9], [1, 1, 1, 3], [0, 1, 1, 0], [1, 1, 1, 3]])
      expect(kims.messagesByDay.reduce((n, d) => n + d.smsIn + d.emailOut, 0)).toBe(2)
      expect(overview({ ...days, who: KIM }).totals.newContacts).toBe(0)
    })
    it('of an automation are told by teammate: whose people, who answered, and in whose name it went out', () => {
      const { teammates } = automationStats(SHARED.workflow)
      expect(teammates!.map(t => [t.memberId, t.people, t.answered, t.sent])).toEqual([[KIM, 1, 1, 1], [SAM, 1, 1, 1], [null, 1, 1, 0]])
      expect(runAs({ actor: 'me', by: KIM, eyes: kimsEyes(), looks: true, depth: 0 }, () => automationStats(SHARED.workflow).teammates!.map(t => t.memberId))).toEqual([KIM])
    })
    it('open what is behind them, and never name somebody hidden', () => back(async () => {
      put('messages', { id: 'k', contact_id: SETS.sam.contact, conversation_id: SETS.sam.conversation, channel: 'sms', direction: 'out', status: 'sent', body: 'Hi', source: 'me', member_id: KIM, created_at: NOW - 30 * MIN })
      put('messages', { id: 'mc', contact_id: SETS.sam.contact, conversation_id: SETS.sam.conversation, channel: 'call', direction: 'out', status: 'sent', body: '', created_at: NOW }); put('calls', { id: 'c1', message_id: 'mc', contact_id: SETS.sam.contact, direction: 'out', status: 'completed', member_id: KIM, started_at: NOW })
      expect(await get(FIRST_ID, `/dashboards/work?member=${KIM}&what=sms&range=30d`)).toMatchObject([{ title: 'Sammarker Person', link: `/conversations/${SETS.sam.conversation}` }])
      // A call she made is hers, also when the contact is not.
      expect(await get(KIM, `/dashboards/work?member=${KIM}&what=call&range=30d`)).toMatchObject([{ title: null, link: null }])
      expect(await get(FIRST_ID, `/dashboards/work?member=${KIM}&what=task&range=30d`)).toMatchObject([{ title: 'Kimmarker done task', about: 'Kimmarker Person', link: expect.stringMatching(/^\/tasks\?open=/) }])
      // What she did still counts when that person was deleted, and there is nothing left to open.
      put('messages', { id: 'gone', contact_id: SETS.sam.deleted, conversation_id: put('conversations', { id: 'gonetalk', contact_id: SETS.sam.deleted }), channel: 'sms', direction: 'out', status: 'sent', body: 'Hi', source: 'me', member_id: KIM, created_at: NOW })
      expect((await get(FIRST_ID, `/dashboards/work?member=${KIM}&what=sms&range=30d`))[0]).toMatchObject({ title: null, link: null })
      expect(await get(FIRST_ID, `/dashboards/work?member=${KIM}&what=${encodeURIComponent("call' or 1=1 --")}`)).toEqual([])
    }))
  })

  describe('Home', () => {
    const ids = (rows: { id: string }[]) => rows.map(r => r.id).sort()
    it('shows somebody their own, and with it who waits and is nobody\'s', async () => {
      changeKim({ sees: 'open' })
      const mine = await get(KIM, '/reports/today?who=me'), all = await get(FIRST_ID, '/reports/today'), nobodys = await get(FIRST_ID, '/reports/today?who=none'), sams = await get(FIRST_ID, `/reports/today?who=${SAM}`)
      expect(ids(mine.waiting)).toEqual([SETS.kim.conversation, SETS.nobody.conversation]); expect(mine.waitingTotal).toBe(2)
      expect([ids(mine.stalled), mine.counts.openDeals, mine.counts.newContacts7d]).toEqual([[SETS.kim.deal], 1, 1])
      expect([ids(all.waiting), all.counts.openDeals]).toEqual([[SETS.kim.conversation, SETS.sam.conversation, SETS.nobody.conversation], 3])
      expect([ids(nobodys.waiting), ids(sams.waiting), sams.counts.openDeals]).toEqual([[SETS.nobody.conversation], [SETS.sam.conversation], 1])
    })
    it('has a meeting on the day of everybody it is with, and one without a person on the first one\'s', () => back(() => {
      sqlite.exec('delete from appointments')
      const at = new Date(NOW).setHours(12, 0, 0, 0), day = (who: string) => ids(todayView(NOW, 'America/Los_Angeles', who).appointments)
      put('appointments', { id: 'both', calendar_id: SHARED.calendar, title: 'Demo', start_at: at, end_at: at + HOUR, assigned_id: SAM, with_ids: [KIM] }); put('appointments', { id: 'old', calendar_id: SHARED.calendar, title: 'Old', start_at: at, end_at: at + HOUR })
      expect([day(KIM), day(SAM), day(ADA), day(FIRST_ID), day('none')]).toEqual([['both'], ['both'], [], ['old'], []])
    }))
    it('goes by what each of them has read and put aside', () => back(() => {
      const home = (by: string) => runAs({ actor: 'me', by, depth: 0 }, () => todayView(NOW, undefined, KIM).waiting)
      put('conversation_marks', { conversation_id: SETS.kim.conversation, member_id: KIM, read_at: NOW, snoozed_until: NOW + HOUR })
      expect(home(KIM)).toEqual([]); expect(home(ADA)).toMatchObject([{ unread: 1, snoozedUntil: null }])
      sqlite.prepare('update conversation_marks set snoozed_until = null').run()
      expect(home(KIM)).toMatchObject([{ unread: 0 }])
      // For the first person that stands in the conversation itself.
      sqlite.prepare('update conversations set snoozed_until = ? where id = ?').run(NOW + HOUR, SETS.kim.conversation)
      expect(home(FIRST_ID)).toEqual([]); expect(home(ADA)).toHaveLength(1)
    }))
    it('lists no more people than anybody gets through, and still says how many there are', () => back(() => {
      for (let i = 0; i < 400; i++) { put('contacts', { id: `m${i}`, first_name: `M${i}` }); put('conversations', { id: `v${i}`, contact_id: `m${i}`, unread: 1, last_inbound_at: NOW - i * MIN, last_message_at: NOW, last_channel: 'sms' }); put('messages', { id: `w${i}`, contact_id: `m${i}`, conversation_id: `v${i}`, channel: 'sms', direction: 'in', status: 'received', body: 'Hi', created_at: NOW - i * MIN }) }
      const t = todayView(NOW)
      expect([t.waiting.length, t.waitingTotal]).toEqual([300, 403])
      expect(t.waiting[0].id).toBe('v399')
      // Who wants no texts does not wait for one.
      sqlite.prepare(`update contacts set dnd = '{"sms":true}' where id like 'm%'`).run()
      expect(todayView(NOW).waitingTotal).toBe(3)
    }))
    it('has a short list of what a teammate still has to do, and the owner keeps the whole one', async () => {
      const kims = (await get(KIM, '/reports/today')).setup, owners = (await get(FIRST_ID, '/reports/today')).setup
      expect(kims.map((s: { key: string }) => s.key)).toEqual(['hours', 'photo'])
      expect(owners.map((s: { key: string }) => s.key)).toContain('texts')
      await ask(KIM, 'PUT', '/prefs/own_setup_dismissed', { value: true })
      expect((await get(KIM, '/reports/today')).setup).toEqual([]); expect((await get(SAM, '/reports/today')).setup).not.toEqual([])
      expect((await get(FIRST_ID, '/reports/today')).setup).not.toEqual([])
    })
  })

  describe('dashboards', () => {
    const make = async (who: string, input: object = {}) => (await (await ask(who, 'POST', '/dashboards', { name: 'Page', ...input })).json()) as Dashboard
    const names = async (who: string) => (await get<Dashboard[]>(who, '/dashboards')).map(d => d.name)
    it('are for whoever makes them until they are shared, and then changed with the right to set things up', () => back(async () => {
      changeKim({ rights: {} })
      const d = await make(KIM, { name: 'Kims page' })
      expect(d.memberId).toBe(KIM); expect(await names(FIRST_ID)).not.toContain('Kims page'); expect(await names(KIM)).toContain('Kims page')
      expect((await ask(SAM, 'GET', `/dashboards/${d.id}`)).status).toBe(404)
      expect(await (await ask(KIM, 'PATCH', `/dashboards/${d.id}`, { shared: true })).json()).toMatchObject({ memberId: null })
      expect(await names(SAM)).toContain('Kims page')
      expect((await ask(KIM, 'PATCH', `/dashboards/${d.id}`, { name: 'x' })).status).toBe(403)
      expect((await ask(ADA, 'PATCH', `/dashboards/${d.id}`, { name: 'Ours' })).status).toBe(200)
      // A copy of what everybody has is one's own again.
      expect(await (await ask(KIM, 'POST', `/dashboards/${d.id}/duplicate`)).json()).toMatchObject({ name: 'Ours copy', memberId: KIM })
      // Undo of a delete brings it back for everybody.
      const { id, name, widgets } = d
      await ask(ADA, 'DELETE', `/dashboards/${id}`)
      expect(await (await ask(ADA, 'POST', '/dashboards', { id, name, widgets, shared: true })).json()).toMatchObject({ id, memberId: null })
    }))
    it('stay in the order each of them chose', () => back(async () => {
      sqlite.exec('delete from dashboards')
      const ours = await make(FIRST_ID, { name: 'Ours', shared: true }), a = await make(KIM, { name: 'A' }), b = await make(KIM, { name: 'B' }), sams = await make(SAM, { name: 'Sams' })
      changeKim({ rights: {} })
      await ask(KIM, 'POST', '/dashboards/order', { ids: [b.id, a.id, ours.id] })
      const at = Object.fromEntries((sqlite.prepare('select id, position from dashboards').all() as { id: string; position: number }[]).map(d => [d.id, d.position]))
      expect([at[b.id], at[a.id], at[ours.id], at[sams.id]]).toEqual([0, 1, ours.position, sams.position])
    }))
    it('ask before somebody writes over what a teammate just changed', () => back(async () => {
      const w = (title: string) => ({ title, type: 'text', text: 'x' }), d = await make(FIRST_ID, { shared: true, widgets: [w('One')] }), opened = Date.now()
      await new Promise(r => setTimeout(r, 3))
      expect((await ask(ADA, 'PATCH', `/dashboards/${d.id}`, { widgets: [w('Two')], openedAt: opened })).status).toBe(200)
      const res = await ask(FIRST_ID, 'PATCH', `/dashboards/${d.id}`, { widgets: [w('Three')], openedAt: opened })
      expect([res.status, await res.json()]).toMatchObject([409, { code: 'stale', data: { by: 'Ada Admin' } }])
      // One's own change is no reason to ask, and a new name takes nothing from anybody.
      expect((await ask(ADA, 'PATCH', `/dashboards/${d.id}`, { widgets: [w('Four')], openedAt: opened })).status).toBe(200)
      expect((await ask(FIRST_ID, 'PATCH', `/dashboards/${d.id}`, { name: 'Other', openedAt: opened })).status).toBe(200)
    }))
    it('have a ready one that compares teammates, and any of them can be looked at for one person', () => back(async () => {
      const d = await make(FIRST_ID, { name: TEAM_TEMPLATE.name, widgets: TEAM_TEMPLATE.widgets, shared: true }), data = await get<Record<string, WidgetData>>(FIRST_ID, `/dashboards/${d.id}/data?range=30d`)
      expect(Object.values(data).filter(x => x.error)).toEqual([])
      const table = data[d.widgets[4].id]
      expect([table.people, table.columns.map(c => c.label)]).toEqual([true, ['Calls', 'Texts', 'Emails', 'Answers', 'Usual reply time', 'Meetings', 'Won', 'Won value']])
      const contacts = await make(FIRST_ID, { widgets: [{ title: '', type: 'number', query: { source: 'contacts', measures: [{ op: 'count' }] } }], shared: true }), count = async (as: string, who = '') => Object.values(await get<Record<string, WidgetData>>(as, `/dashboards/${contacts.id}/data?range=all${who}`))[0].columns[0].total
      expect(await Promise.all([count(FIRST_ID), count(FIRST_ID, `&who=${KIM}`), count(FIRST_ID, '&who=none'), count(KIM)])).toEqual([3, 1, 1, 1])
    }))
    it('are changed by AI under the same rule', () => back(async () => {
      const d = await make(FIRST_ID, { name: 'Ours', shared: true })
      changeKim({ rights: {} })
      expect((await ask(KIM, 'POST', '/ai/action', { tool: 'update_dashboard', args: { dashboardId: d.id, name: 'Mine' } })).status).toBe(403)
      expect(asCrm(() => sqlite.prepare('select name from dashboards where id = ?').pluck().get(d.id))).toBe('Ours')
      // By a wrong name it lists what there is, and not what is somebody else's.
      const said = await (await ask(KIM, 'POST', '/ai/action', { tool: 'update_dashboard', args: { dashboardId: 'Nothing', name: 'Mine' } })).text()
      expect(said).toContain('Ours'); expect(said).not.toContain(WORD.sam)
    }))
  })

  describe('news by email', () => {
    let fake: FakeGoogle
    // The next hour each time, so nobody is held back by what they got before.
    let now = NOW + 10 * DAY
    const inbox = () => fake.calls.filter(c => /messages\/send/.test(c.path)).length
    const sent = () => [...fake.mail.values()].map(m => { const h = (n: string) => m.payload.headers!.find(x => x.name.toLowerCase() === n)?.value; return [h('to'), h('subject')] })
    const states = () => db.select().from(notifications).all().map(n => n.mail)
    const news = (title: string, more: object = {}, to = [KIM]) => runAs({ actor: 'workflow', depth: 0 }, () => { notify(title, { to, kind: 'given', ...more }); db.update(notifications).set({ createdAt: now }).where(eq(notifications.title, title)).run() })
    beforeAll(async () => {
      fake = await new FakeGoogle('info@example.com').start()
      pointAtFakeGoogle(fake.url, { retryMs: 2, requestMs: 3000, sendMs: 3000, lookupMs: 2, paceMs: 0 })
      await fake.setUp(app); expect(await fake.signIn(app)).toMatchObject({ state: 'connected' }); stopAll()
      setSetting('summaries_told', null)
    })
    afterAll(() => { fake.stop() })
    beforeEach(() => { db.delete(notifications).run(); sqlite.exec('delete from tasks; delete from appointments'); fake.mail.clear(); fake.calls.length = 0; fake.calm(); now += HOUR })

    it('brings the reports somebody chose when their Monday begins, with last week\'s numbers and only of whom they see', async () => {
      changeKim({ sees: 'own', timezone: 'America/New_York', hours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ start: '10:00', end: '16:00' }]])) })
      // The Monday after the next one, eight in the morning in New York.
      const monday = (() => { const d = new Date(now); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7)); d.setUTCHours(13, 0, 0, 0); return d.getTime() })(), id = '11111111-0000-4000-8000-0000000000aa', hidden = '11111111-0000-4000-8000-0000000000ab'
      const count = { type: 'number', w: 3, h: 2, query: { source: 'contacts', measures: [{ op: 'count' }] } }, bySource = { type: 'table', w: 6, h: 5, query: { source: 'contacts', measures: [{ op: 'count', label: 'People' }], groupBy: { field: 'contact.first_name' } } }
      put('dashboards', { id, name: 'Sales <b>', widgets: [{ id: 'a', title: 'New people', ...count }, { id: 'b', title: 'Who', ...bySource }] }); put('dashboards', { id: hidden, name: `${WORD.sam} page`, widgets: [{ id: 'a', title: 'x', ...count }] })
      // Last week goes by the clock of this computer.
      sqlite.prepare('update contacts set created_at = ?').run(Date.now() - (new Date().getDay() + 3) * DAY)
      expect((await ask(KIM, 'PUT', '/prefs/report_mail', { value: [id, hidden, 'gone'] })).status).toBe(200)
      // It is Sam's alone since.
      sqlite.prepare('update dashboards set member_id = ? where id = ?').run(SAM, hidden)
      await sendNotices(monday - 3 * DAY); await sendNotices(monday); expect(sent()).toEqual([])
      await sendNotices(monday + 2 * HOUR); await sendNotices(monday + 3 * HOUR)
      expect(sent()).toEqual([['kim@example.com', 'Last week: Sales <b>']])
      const [mail] = [...fake.mail.values()], read = (p: any): string => (p.body?.data ? Buffer.from(p.body.data, 'base64url').toString() : '') + (p.parts ?? []).map(read).join('\n'), text = read(mail.payload)
      expect(text).toContain('New people'); expect(text).toContain(WORD.kim); expect(text).toContain('Only people you see are counted'); expect(text).toContain('Sales &lt;b&gt;')
      expect(text).not.toContain(WORD.sam); expect(text).not.toContain(WORD.nobody)
      await sendNotices(monday + 7 * DAY + 2 * HOUR); expect(sent()).toHaveLength(2)
      await ask(KIM, 'PUT', '/prefs/report_mail', { value: [] }); await sendNotices(monday + 14 * DAY + 2 * HOUR); expect(sent()).toHaveLength(2)
      changeKim({ timezone: null, hours: null }); now = monday + 15 * DAY
    })
    it('comes as one, once, from the main mailbox, and belongs to no contact', async () => {
      const before = sqlite.prepare('select count(*) from messages').pluck().get()
      news('Sam gave you 24 contacts'); news('Lee mentioned you: Maya Chen')
      await sendNotices(now + 1); await sendNotices(now + MIN)
      expect(sent()).toEqual([['kim@example.com', 'Sam gave you 24 contacts, and 1 more']])
      expect(states()).toEqual(['sent', 'sent'])
      expect(sqlite.prepare('select count(*) from messages').pluck().get()).toBe(before)
      // Something new a minute later waits, so nobody gets one after the other.
      now += 2 * MIN; news('And another'); await sendNotices(now)
      expect(sent()).toHaveLength(1)
      await sendNotices(now + 5 * MIN)
      expect(sent()).toHaveLength(2)
    })
    it('leaves out what was read, what is not chosen, and whoever cannot be written to', async () => {
      news('Read already'); db.update(notifications).set({ readAt: now + 1 }).run()
      news('Ava texted you', { kind: 'message', link: '/conversations/1' })
      changeKim({ notices: { given: { email: false } } }); news('Not chosen')
      changeKim({ notices: {}, status: 'invited' }); news('Was never here')
      await sendNotices(now + 1)
      changeKim({ status: 'active' })
      expect(sent()).toEqual([])
      // Old news is no news, such as after a week without a mailbox.
      await sendNotices(now + 2 * DAY); expect(sent()).toEqual([])
    })
    it('also reaches whoever wants it by email and not under the bell', async () => {
      news('Only by email'); db.update(notifications).set({ readAt: now }).run()
      await sendNotices(now + 1); expect(sent()).toHaveLength(1)
    })
    it('goes to a phone only when that was switched on, from a number of the CRM, and once', async () => {
      const twilio = await startFakeTwilio()
      useFakeTwilio(twilio.url)
      try {
        await ask(FIRST_ID, 'POST', '/phone/connect', { accountSid: SID, authToken: TOKEN }); await ask(FIRST_ID, 'POST', '/phone/use', { sid: twilio.addNumber('+14155550199').sid, takeOver: true })
        changeState(s => { for (const l of s.lines) l.readyAt = 1 })
        const texts = () => twilio.messages.map(m => [m.to, m.from, m.body])
        await sendNotices(now); now += MIN; news('Sam gave you Ava'); await sendNotices(now + 1)
        expect(texts()).toEqual([])
        changeKim({ notices: { given: { text: true } } }); now += MIN; news('Sam gave you Bo'); news('Sam gave you Cy'); await sendNotices(now + 1); await sendNotices(now + 2)
        expect(texts()).toEqual([['+14155550111', '+14155550199', 'Sam gave you Bo, and 1 more']])
      } finally { await twilio.close() }
    })
    it('waits for whoever has the CRM open, and goes when they do not look', async () => {
      const seen = (at: number) => sqlite.prepare('update sessions set seen_at = ? where member_id = ?').run(at, KIM)
      seen(now); news('Sam gave you Ava')
      await sendNotices(now + MIN); expect(sent()).toEqual([])
      seen(now + 5 * MIN); await sendNotices(now + 5 * MIN); expect(sent()).toHaveLength(1)
      seen(NOW)
    })
    it('never goes to everybody about somebody who is nobody\'s', async () => {
      changeKim({ sees: 'open', notices: { message: { email: true } } }); sqlite.prepare("update members set sees = 'open', notices = ? where id = ?").run(JSON.stringify({ message: { email: true } }), SAM)
      const free = { kind: 'message', about: SETS.nobody.contact, link: `/conversations/${SETS.nobody.conversation}` }
      news('Ava texted you', free, [KIM, SAM])
      expect(bell(KIM)).toEqual(['Ava texted you'])
      await sendNotices(now + 1); expect(sent()).toEqual([])
      // On her own number it is only her who hears of it, and one that is hers is hers.
      now += HOUR; db.delete(notifications).run(); news('Bo texted you', free); await sendNotices(now + 1)
      now += HOUR; news('Kimmarker texted you', { ...free, about: SETS.kim.contact, link: `/conversations/${SETS.kim.conversation}` }); await sendNotices(now + 1)
      expect(sent().map(s => s[1])).toEqual(['Bo texted you', 'Kimmarker texted you'])
      sqlite.prepare("update members set sees = 'own', notices = '{}' where id = ?").run(SAM)
    })
    it('is not lost without a connection, and never comes twice when Google breaks off', async () => {
      news('Offline')
      const url = fake.url
      pointAtFakeGoogle('http://127.0.0.1:59999', { retryMs: 1, requestMs: 300 }); await sendNotices(now + 1); pointAtFakeGoogle(url, { retryMs: 2, requestMs: 3000 })
      expect([states(), inbox()]).toEqual([['due'], 0])
      await sendNotices(now + 6 * MIN)
      expect([states(), sent().length]).toEqual([['sent'], 1])
    })
  })
})
