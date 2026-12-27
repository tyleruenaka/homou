import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HoldView } from '../shared/views.ts'
import { DEFAULT_SENDING } from '../shared/campaigns.ts'
import { byName } from '../shared/words.ts'
import { runScheduled, saveAgent } from '../server/ai/agents.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { startAi } from '../server/ai/index.ts'
import { app } from '../server/app.ts'
import { activities, agents, aiRuns, db, forgotten, silenced, messages, sqlite, workflowRuns, workflows, withDeleted } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { backupNow, listBackups, putBack } from '../server/lib/backup.ts'
import { changed, eventsSettled, runAs } from '../server/lib/bus.ts'
import { duty } from '../server/lib/duty.ts'
import { doneBefore, holdIn, turnOn } from '../server/lib/hold.ts'
import { BACKUP_DIR, DATA_DIR } from '../server/lib/paths.ts'
import { removeSetting, setSetting } from '../server/lib/settings.ts'
import { every, stopAll } from '../server/lib/ticker.ts'
import { createCompany, updateCompany } from '../server/services/companies.ts'
import { eraseContacts, allContacts, createContact, findByAddress, getContact, updateContact } from '../server/services/contacts.ts'
import { consentFor, consentOf, noteConsent, onAgreed } from '../server/services/consent.ts'
import { createValue } from '../server/services/fields.ts'
import { saveTemplate } from '../server/services/lists.ts'
import { deliverDue, receiveMessage, saveCall, sendMessage } from '../server/services/messages.ts'
import { createOpportunity, updateOpportunity } from '../server/services/opportunities.ts'
import { isStandby, recall, rereadLink, setStandby } from '../server/sync/state.ts'
import { tick, workflowsSettled } from '../server/workflows/engine.ts'
import { startWorkflows } from '../server/workflows/index.ts'
import { addPeople } from '../server/workflows/people.ts'
import { nudge, startSender } from '../server/workflows/sender.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import { contactTargets, guessTargets, readCsv, toCsv, toRow } from '../web/src/features/contacts/csv.ts'
import { phoneText } from '../web/src/lib/format.ts'
import { enroll } from './enroll.ts'

const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
/** These are about other things, so they send whatever the time is. */
const ANY_HOUR = { window: null }

const json = async <T = any>(method: string, path: string, body?: unknown) => (await req(method, path, body)).json() as Promise<T>
let n = 0
const person = (more: Parameters<typeof createContact>[0] = {}) => createContact({ firstName: 'Maya', lastName: `Test${++n}`, phone: `+1415555${String(3000 + n)}`, email: `maya${n}@example.com`, ...more })
// The jobs are started by hand in here, so no timer gets in between.
beforeAll(() => { seed(); setSetting('practice_mode', true); startWorkflows(); startSender(); startAi(); stopAll() })

describe('going back to a backup', () => {
  const HOUR = 3_600_000, texts = (id: string) => db.select().from(messages).where(eq(messages.contactId, id)).all().filter(m => m.direction === 'out' && m.status === 'sent').map(m => m.body)
  const flow = (triggers: any[] = [{ id: 't', type: 'manual', config: {} }]) => publish(createWorkflow({ name: `Flow ${++n}`, graph: { triggers, steps: [{ id: 's1', type: 'wait', config: { mode: 'duration', duration: { amount: 1, unit: 'hours' } } }, { id: 's2', type: 'send_sms', config: { body: 'Just following up' } }] }, settings: { allowReentry: true, stopOnResponse: true, window: null } }).id)
  /** As the CRM finds its data when it starts after going back. */
  const wentBack = async (hoursAgo = 24) => { holdIn(sqlite, { name: 'crm-then.db', createdAt: Date.now() - hoursAgo * HOUR }, 'crm-before.db'); changed('settings'); await new Promise(done => setTimeout(done, 60)) }
  const settingIn = (file: string, key: string) => { const d = new Database(file, { readonly: true }); try { const v = d.prepare('select value from settings where key = ?').pluck().get(key) as string | undefined; return v ? JSON.parse(v) : null } finally { d.close() } }
  beforeEach(async () => { eraseContacts(withDeleted(allContacts).map(c => c.id)); for (const t of [workflows, agents]) db.delete(t).run(); removeSetting('went_back'); await new Promise(done => setTimeout(done, 60)) })
  afterEach(() => { stopAll(); vi.useRealTimers() })

  it('puts everything automatic on hold in that backup, and taking it back does not', async () => {
    for (const b of listBackups()) fs.rmSync(path.join(BACKUP_DIR, b.name))
    fs.renameSync(path.join(BACKUP_DIR, await backupNow()), path.join(BACKUP_DIR, 'crm-then.db'))
    const next = path.join(DATA_DIR, 'crm-next.db')
    await putBack('crm-then.db')
    const [before] = listBackups()
    expect(settingIn(next, 'went_back')).toMatchObject({ on: true, undo: before.name, to: listBackups().find(b => b.name === 'crm-then.db')!.createdAt })
    // Whatever starts at a time was done until now, so it does not start again.
    expect(settingIn(next, 'workflow_clock')).toBeGreaterThan(Date.now() - 5_000)
    // The CRM as it is after that start.
    setSetting('went_back', settingIn(next, 'went_back'))
    await new Promise(done => setTimeout(done, 60))
    expect(settingIn(path.join(BACKUP_DIR, before.name), 'went_back')).toBeNull()
    fs.rmSync(next)
    fs.utimesSync(path.join(BACKUP_DIR, before.name), new Date(), new Date(Date.now() - 1000))
    await putBack(before.name)
    expect(settingIn(next, 'went_back')).toBeNull()
    fs.rmSync(next)
    // Any other one is going back again.
    await putBack('crm-then.db')
    expect(settingIn(next, 'went_back')).toMatchObject({ on: true })
    fs.rmSync(next)
  })

  it('sends nothing that was waiting back then until it is turned on again', async () => {
    const c = person(), w = flow()
    enroll(w.id, { contactId: c.id })
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'Planned back then', scheduledAt: Date.now() + 1_000 })
    await workflowsSettled()
    db.update(messages).set({ createdAt: Date.now() - 2 * HOUR }).run()
    await wentBack()
    expect([duty.mine(), duty.here()]).toEqual([true, false])
    expect(await json<HoldView>('GET', '/hold')).toMatchObject({ waiting: { people: 1, messages: 1, campaigns: 0, agents: 0 } })
    db.update(messages).set({ scheduledAt: Date.now() - 1000 }).run()
    // What you plan yourself after going back is no repetition.
    await sendMessage({ contactId: c.id, channel: 'sms', body: 'Written today', scheduledAt: Date.now() + 1 })
    await new Promise(done => setTimeout(done, 5))
    await deliverDue()
    // Added by hand meanwhile: it waits in the workflow with everybody else.
    const other = person(), fast = publish(createWorkflow({ name: 'Fast', settings: ANY_HOUR, graph: { triggers: [{ id: 't', type: 'manual', config: {} }], steps: [{ id: 's', type: 'send_sms', config: { body: 'Hello there' } }] } }).id)
    enroll(fast.id, { contactId: other.id })
    await workflowsSettled()
    expect([texts(c.id), texts(other.id)]).toEqual([['Written today'], []])

    expect((await req('DELETE', '/hold')).status).toBe(200)
    expect([await json('GET', '/hold'), duty.here()]).toEqual([null, true])
    await deliverDue()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * HOUR })
    tick(); await workflowsSettled()
    expect(texts(c.id).sort()).toEqual(['Just following up', 'Planned back then', 'Written today'])
    expect(texts(other.id)).toEqual(['Hello there'])
  })

  it('counts everybody on a list, also who did not start yet, and starts nobody', async () => {
    const people = [person(), person()], list = createWorkflow({ name: 'Spring offer', graph: { triggers: [{ id: 't', type: 'manual', config: {} }], steps: [{ id: 'e', type: 'send_email', config: { subject: 'Hello', html: '<p>Hi</p>' } }] }, settings: { sending: { ...DEFAULT_SENDING, timezone: 'UTC' } } as never })
    await addPeople(list.id, { contactIds: people.map(p => p.id) })
    publish(list.id, { practice: true })
    await wentBack()
    nudge(); await workflowsSettled()
    expect(await json<HoldView>('GET', '/hold')).toMatchObject({ waiting: { people: 2, campaigns: 1, messages: 0, agents: 0 } })
    expect(db.select().from(workflowRuns).all()).toEqual([])
    turnOn()
    nudge(); await workflowsSettled()
    expect(db.select().from(workflowRuns).all()).toHaveLength(2)
  })

  it('stops the jobs that send, and goes on with the ones that only read', async () => {
    const ran: string[] = []
    const sends = every(1e9, 'campaigns', () => ran.push('sends')), reads = every(1e9, 'google', () => ran.push('reads'), { quiet: true })
    await wentBack()
    await sends(); await reads(); nudge()
    expect(ran).toEqual(['reads'])
    turnOn()
    await sends()
    expect(ran).toEqual(['reads', 'sends'])
  })

  it('takes mail that comes in a second time as history: it stops follow-ups and starts nothing', async () => {
    const c = person(), follow = flow(), answer = flow([{ id: 't', type: 'customer_replied', config: {} }]), missed = flow([{ id: 't', type: 'call_ended', config: { status: 'missed' } }])
    const { id } = enroll(follow.id, { contactId: c.id })!
    await workflowsSettled()
    db.update(workflowRuns).set({ vars: { sentAt: Date.now() - 30 * HOUR } }).where(eq(workflowRuns.id, id)).run()
    await wentBack()
    const runs = (w: { id: string }) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).all().map(r => r.status)
    const comes = (at: number) => receiveMessage({ channel: 'sms', from: c.phone!, body: 'Yes please', provider: 'twilio', providerId: crypto.randomUUID(), createdAt: at })
    // Also when it is turned on before all of it is back in.
    turnOn()
    comes(Date.now() - 2 * HOUR)
    saveCall({ contactId: c.id, direction: 'in', status: 'missed', startedAt: Date.now() - 3 * HOUR })
    await workflowsSettled()
    expect([runs(follow), runs(answer), runs(missed)]).toEqual([['removed'], [], []])
    comes(Date.now())
    await workflowsSettled()
    expect(runs(answer)).toEqual(['waiting'])
  })

  it('keeps agents quiet, also about what was due before', async () => {
    const at = Date.now(), c = person()
    saveAiSettings({ mode: 'signin', paused: false, problem: null })
    useFakeModel(async () => ({ text: 'Done' }))
    const answers = saveAgent(null, { name: 'Answers', instructions: 'Answer them', enabled: true, trigger: { type: 'event', event: 'customer_replied' } }), hourly = saveAgent(null, { name: 'Hourly', instructions: 'Look around', enabled: true, trigger: { type: 'schedule', schedule: { every: 'hour' } } })
    db.update(agents).set({ updatedAt: at - 72 * HOUR }).run()
    const runs = (a: { id: string }) => db.select().from(aiRuns).where(eq(aiRuns.agentId, a.id)).all().length
    const writes = async () => { receiveMessage({ channel: 'sms', from: c.phone!, body: 'Are you there?', provider: 'practice', providerId: crypto.randomUUID() }); await eventsSettled() }
    await wentBack(48)
    expect([doneBefore(at - HOUR), doneBefore(at - 72 * HOUR), doneBefore(Date.now() + 1)]).toEqual([true, false, false])
    await writes()
    expect(runs(answers)).toBe(0)
    turnOn()
    // Its last hour came before going back, so that one was done.
    await runScheduled()
    expect(runs(hourly)).toBe(0)
    await writes(); await runScheduled(Date.now() + HOUR)
    expect([runs(answers), runs(hourly)]).toEqual([1, 1])
  })
})

describe('the timeline of companies and opportunities', () => {
  type Line = { type: string; title: string; actor: string; meta: { changes?: Record<string, { from: unknown; to: unknown }> } }
  const lines = async (where: string) => (await json<Line[]>('GET', `/activities?${where}`)).filter(a => a.type.endsWith('_updated'))
  it('says what was changed on a company, several quick changes as one line', async () => {
    const co = createCompany({ name: 'Harbor Dental', website: 'harbor.example' })
    updateCompany(co.id, { phone: '(415) 555-0123' })
    updateCompany(co.id, { address1: '1 Main St', custom: { size: 'Small' } })
    updateCompany(co.id, { address1: '2 Main St' })
    expect(await lines(`companyId=${co.id}`)).toMatchObject([{ type: 'company_updated', title: 'Company updated', actor: 'me', meta: { changes: { phone: { from: null, to: '+14155550123' }, address1: { from: null, to: '2 Main St' }, size: { from: null, to: 'Small' } } } }])
    // Nothing really changed.
    updateCompany(co.id, { address1: '2 Main St' })
    expect(await lines(`companyId=${co.id}`)).toHaveLength(1)
    // Somebody else did it, or it was a while ago.
    runAs({ actor: 'agent', depth: 0 }, () => updateCompany(co.id, { industry: 'Health' }))
    updateCompany(co.id, { industry: 'Dental' })
    expect((await lines(`companyId=${co.id}`)).map(l => l.actor).sort()).toEqual(['agent', 'me'])
    db.update(activities).set({ createdAt: Date.now() - 3_600_000 }).run()
    updateCompany(co.id, { name: 'Harbor Dental Group' })
    expect(await lines(`companyId=${co.id}`)).toHaveLength(3)
  })
  it('does the same for the value, the closing date and the name of an opportunity', async () => {
    const c = person(), o = createOpportunity({ name: 'New chairs', contactId: c.id, valueCents: 100_000 }), close = Date.now() + 86_400_000
    updateOpportunity(o.id, { valueCents: 250_000 })
    updateOpportunity(o.id, { expectedCloseAt: close })
    updateOpportunity(o.id, { name: 'Six new chairs', valueCents: 300_000 })
    const [line, ...more] = await lines(`opportunityId=${o.id}`)
    expect(more).toEqual([])
    expect(line).toMatchObject({ type: 'opportunity_updated', title: 'Opportunity updated: Six new chairs', meta: { changes: { value: { from: 1000, to: 3000 }, expected_close_at: { from: null, to: close }, name: { from: 'New chairs', to: 'Six new chairs' } } } })
    expect(await lines(`contactId=${c.id}`)).toHaveLength(1)
    // Back to how it was, as Undo does, is no change.
    updateOpportunity(o.id, { name: 'New chairs', valueCents: 100_000, expectedCloseAt: null })
    expect(await lines(`opportunityId=${o.id}`)).toEqual([])
    updateOpportunity(o.id, { position: 7 })
    expect(await lines(`opportunityId=${o.id}`)).toEqual([])
  })
  it('puts quick changes to a person on one line too', async () => {
    const c = person()
    updateContact(c.id, { city: 'Oakland' }); updateContact(c.id, { jobTitle: 'Owner' }); updateContact(c.id, { city: 'Berkeley' })
    expect(await lines(`contactId=${c.id}`)).toMatchObject([{ meta: { changes: { city: { from: null, to: 'Berkeley' }, job_title: { from: null, to: 'Owner' } } } }])
  })
})

describe('lists of names', () => {
  const NUMBERED = ['Part 10', 'part 2', 'Part 1', 'Part 11'], ordered = ['Part 1', 'part 2', 'Part 10', 'Part 11']
  const ours = (rows: { name?: string; title?: string }[]) => rows.map(r => r.name ?? r.title!).filter(name => /^part /i.test(name))
  it('go 1, 2, 10, 11', async () => {
    const c = person({ tags: NUMBERED })
    for (const name of NUMBERED) { createValue({ name }); saveTemplate({ name, channel: 'sms', body: 'Hi' }); createCompany({ name }); await req('POST', '/knowledge', { kind: 'note', title: name, body: 'Something to know' }) }
    expect(ours(await json('GET', '/tags'))).toEqual(ordered)
    expect(ours(getContact(c.id).tags)).toEqual(ordered)
    expect(ours(await json('GET', '/values'))).toEqual(ordered)
    expect(ours(await json('GET', '/templates'))).toEqual(ordered)
    expect(ours(await json('GET', '/knowledge'))).toEqual(ordered)
    expect(ours(await json('GET', '/companies?search=part&limit=50'))).toEqual(ordered)
    expect(ours((await json('POST', '/companies/query', {})).rows)).toEqual(ordered)
    // Also for the ones just added on screen, and where numbers are long or start with a zero.
    expect(['v10', 'V9', 'Émile', 'emil 007', 'emil 6', 'eve'].sort(byName)).toEqual(['emil 6', 'emil 007', 'Émile', 'eve', 'V9', 'v10'])
  })
})

describe('a copy without Supabase', () => {
  it('does not read the database for every event to know that it works here', () => {
    expect(duty.mine()).toBe(true)
    const reads = vi.spyOn(db, 'select')
    for (let i = 0; i < 5; i++) duty.here()
    expect(reads).not.toHaveBeenCalled()
    setStandby(true)
    expect([duty.mine(), isStandby(), recall('standby')]).toEqual([false, true, true])
    setStandby(false)
    expect([duty.mine(), isStandby(), recall('standby')]).toEqual([true, false, null])
    reads.mockRestore()
    // Put back together with everything else in a change that failed.
    expect(() => db.transaction(() => { setStandby(true); throw new Error('no') })).toThrow('no')
    rereadLink()
    expect(isStandby()).toBe(false)
  })
})

describe('who agreed to texts, in a file', () => {
  const DAY = 86_400_000, at = new Date(2026, 4, 3, 14, 25).getTime()
  const exported = async (ids: string[]) => toCsv(await json('POST', '/contacts/pick', { ids, consent: true }) as never, [])
  const read = (csv: string) => { const sheet = readCsv(csv), targets = contactTargets([]), map = guessTargets(sheet, targets), lost: string[] = []; return { rows: sheet.rows.map(r => toRow(r, map, targets, [], (t, v) => lost.push(`${t.label}: ${v}`))), lost, map } }
  const bring = (csv: string) => json('POST', '/contacts/import', { rows: read(csv).rows, updateExisting: true, source: 'Import' })
  const state = (id: string, phone?: string) => { const c = phone ? consentFor(id, phone) : consentOf(id); return c && [c.state, c.info, c.marketing, c.at] }
  const byMail = (email: string) => findByAddress({ email })!.id

  it('says which kind, when, where and for which number, and what is blocked, and comes back the same', async () => {
    const people = {
      both: { info: true, marketing: true, how: 'website' as const, page: 'https://example.com/contact' }, info: { info: true, marketing: false, how: 'you' as const, note: 'Said yes on the phone' },
      market: { info: false, marketing: true, how: 'join' as const, page: 'https://example.com/join' }, no: { info: false, marketing: false, how: 'booking' as const, page: 'https://example.com/b/intro' },
    }
    const made = Object.entries(people).map(([key, r]) => { const c = person({ firstName: key }); noteConsent(c.id, { ...r, phone: c.phone!, at }); return c })
    const stopped = person({ firstName: 'stopped' }), never = person({ firstName: 'never', dnd: { email: true } })
    noteConsent(stopped.id, { info: true, marketing: true, how: 'website', page: 'https://example.com', phone: stopped.phone!, at })
    receiveMessage({ channel: 'sms', from: stopped.phone!, body: 'STOP', provider: 'twilio', providerId: crypto.randomUUID(), createdAt: at + DAY })
    await eventsSettled()
    const all = [...made, stopped, never], csv = await exported(all.map(c => c.id)), sheet = readCsv(csv), col = (name: string) => sheet.rows.map(r => r[sheet.headers.indexOf(name)])
    expect(col('Agreed to texts')).toEqual(['Information and marketing', 'Information only', 'Marketing only', 'Did not agree', 'Texted STOP', ''])
    expect(col('When asked about texts')).toEqual([...Array(4).fill('2026-05-03 14:25'), '2026-05-04 14:25', ''])
    expect(col('Where asked about texts')).toEqual(['https://example.com/contact', 'Said yes on the phone', 'https://example.com/join', 'https://example.com/b/intro', '', ''])
    expect(col('Number asked about texts')[0]).toBe(phoneText(made[0].phone))
    expect(col('Do not contact')).toEqual(['', '', '', '', 'text', 'email'])
    const before = all.map(c => state(c.id))

    // Into an empty CRM.
    eraseContacts(all.map(c => c.id))
    db.delete(forgotten).run(); db.delete(silenced).run()
    expect(read(csv).lost).toEqual([])
    expect(await bring(csv)).toMatchObject({ problems: [] })
    const back = all.map(c => byMail(c.email!))
    expect(back.map(id => state(id))).toEqual(before)
    expect(consentOf(back[0])).toMatchObject({ note: 'https://example.com/contact', how: 'you' })
    expect(getContact(back[4]).dnd.sms).toBe(true)
    expect(getContact(back[1]).custom.text_consent).toBe('info')
    // The same file again adds nothing.
    const lines = db.select().from(activities).where(eq(activities.type, 'text_consent')).all().length
    await bring(csv)
    expect(db.select().from(activities).where(eq(activities.type, 'text_consent')).all()).toHaveLength(lines)
    const texts = (s: typeof sheet) => s.rows.map(r => r.filter((_, i) => /texts|contact$/.test(s.headers[i])))
    expect(texts(readCsv(await exported(back)))).toEqual(texts(sheet))
  })
  it('never makes a yes of a no', async () => {
    const no = person(), stop = person(), info = person(), dnd = person({ dnd: { sms: true } }), other = person({ additionalPhones: ['+14155559999'] }), blank = person()
    noteConsent(no.id, { info: false, marketing: false, how: 'website', phone: no.phone!, at })
    noteConsent(info.id, { info: true, marketing: false, how: 'website', phone: info.phone!, at })
    receiveMessage({ channel: 'sms', from: stop.phone!, body: 'STOP', provider: 'twilio', providerId: crypto.randomUUID(), createdAt: at })
    noteConsent(other.id, { info: false, marketing: false, how: 'website', phone: '+14155559999', at })
    await eventsSettled()
    const line = (c: { email: string | null }, says: string, when = '2026-06-01 10:00', phone = '') => `${c.email},${says},${when},A list,${phone},no`
    const HEAD = 'Email,Agreed to texts,When asked about texts,Where asked about texts,Number asked about texts,Do not contact\n'
    await bring(HEAD + [line(no, 'Information and marketing'), line(stop, 'yes'), line(info, 'Information and marketing'), line(dnd, 'yes'), line(other, 'yes', '', '(415) 555-9999'), line(blank, 'maybe')].join('\n'))
    expect([no, stop, info].map(c => state(c.id)?.slice(0, 3))).toEqual([['no', false, false], ['stopped', false, false], ['yes', true, false]])
    expect(getContact(dnd.id).dnd.sms).toBe(true)
    expect(getContact(stop.id).dnd.sms).toBe(true)
    expect(state(other.id, '+14155559999')?.[0]).toBe('no')
    expect(state(blank.id)).toBeNull()
    expect(read(HEAD + line(blank, 'maybe')).lost).toEqual(['Agreed to texts: maybe'])
    // Nor by way of the field that filters read.
    await json('POST', '/contacts/import', { rows: [{ email: no.email, custom: { text_consent: 'all' } }, { email: 'fresh@example.com', custom: { text_consent: 'all' } }], updateExisting: true })
    expect([getContact(no.id), getContact(byMail('fresh@example.com'))].map(c => c.custom.text_consent)).toEqual(['none', undefined])
    // A no in the file counts, when it is the later word.
    await bring(HEAD + line(info, 'Did not agree', '2026-04-01 10:00'))
    expect(getContact(info.id).dnd.sms).toBeFalsy()
    await bring(HEAD + line(info, 'Did not agree', '2026-07-01 10:00'))
    expect(getContact(info.id).dnd.sms).toBe(true)
  })
  it('does not tell anybody, and only believes a number they have', async () => {
    const told = vi.fn(), c = person()
    onAgreed(told)
    await bring(`Email,Phone,Agreed to texts,Number asked about texts\nnew@example.com,(415) 555-7001,yes,\n${c.email},,yes,(415) 555-7002`)
    await eventsSettled()
    expect(told).not.toHaveBeenCalled()
    expect(state(byMail('new@example.com'))?.slice(0, 3)).toEqual(['yes', true, false])
    expect(state(c.id)).toBeNull()
  })
})
