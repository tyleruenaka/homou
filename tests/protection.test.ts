import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { and, eq, sql } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MailboxView, Protection } from '../shared/campaigns.ts'
import { app } from '../server/app.ts'
import { db, emailSends, mailboxes, notifications } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { eventsSettled, onEvent } from '../server/lib/bus.ts'
import { setAccount, setSetting } from '../server/lib/settings.ts'
import { noteEvent } from '../server/services/email-log.ts'
import { getMailbox, listMailboxes, updateMailbox } from '../server/services/mailboxes.ts'
import { canSendNow, gapFor, limitToday, protection, setProtection } from '../server/services/protection.ts'
import { sendingToday } from '../server/services/sending-today.ts'
import { onAnswer } from '../server/workflows/answers.ts'
import { onCrmEvent } from '../server/workflows/events.ts'
import { dayOf } from '../server/workflows/plan.ts'
import { createWorkflow } from '../server/workflows/store.ts'
import { at, box, clean, edit, fakeProvider, goTo, HOUR, leadOf, make, MIN, person, reload, restart, run, step, store, world, ZONE } from './campaign-world.ts'

vi.mock('../server/providers/google-sync.ts', async original => ({
  ...await original<object>(), refreshMailbox: (id: string) => world.refresh(id),
  accountHealth: (id: string) => ({ connected: !world.offline.has(id), lastSyncAt: null, problem: null }),
}))
vi.mock('../server/providers/index.ts', async original => {
  const real = await original<typeof import('../server/providers/index.ts')>()
  return { ...real, emailProvider: (_c: unknown, id?: string | null) => fakeProvider(id ?? 'main'), providerFor: (m: any) => fakeProvider(m.mailboxId ?? 'main') }
})
vi.mock('../server/services/mail-domains.ts', () => ({ lookUp: async () => true }))

/** A Monday, 8 in the morning in New York. */
const day = (d: number, h = 0, m = 0) => at(2027, 6, d, h, m), START = day(7, 8)
beforeAll(() => { seed(); onEvent(onCrmEvent); onEvent(onAnswer) })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  setAccount({ timezone: ZONE, ownerName: 'Sam Reed' })
  setSetting('practice_mode', true)
  clean()
})
afterEach(async () => { await eventsSettled(); vi.useRealTimers() })

const req = (method: string, path: string, body?: unknown) => app.request(`http://localhost:4747/api/mailboxes${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const people = (n: number, more: Parameters<typeof person>[0] = {}) => Array.from({ length: n }, () => person(more))
const news = () => db.select().from(notifications).all()
const on = (d: number) => world.sent.filter(s => dayOf(s.at, ZONE) === `2027-06-${String(d).padStart(2, '0')}`)
const back = async (id: string) => { noteEvent(id, { type: 'bounce', at: Date.now(), detail: 'That email address does not exist.', hard: true }); await eventsSettled() }

describe('one mailbox', { timeout: 60_000 }, () => {
  it('leaves the minutes that were set between two emails, plus an extra that is different every time', async () => {
    box('a', { gapMin: 10, gapExtra: 0, dailyLimit: 200 }); box('b', { gapMin: 10, gapExtra: 20, dailyLimit: 200 })
    await make([step('one', 0)], people(80), { dailyLimit: 500 })
    await run(day(7, 17), MIN)
    const gaps = (id: string) => { const mine = world.sent.filter(s => s.mailbox === id); return mine.slice(1).map((s, i) => (s.at - mine[i].at) / MIN) }
    const even = gaps('a'), mixed = gaps('b')
    expect(even.length).toBeGreaterThan(20); expect(mixed.length).toBeGreaterThan(8)
    expect(Math.min(...even)).toBeGreaterThanOrEqual(10); expect(Math.max(...even)).toBeLessThanOrEqual(12)
    expect(Math.min(...mixed)).toBeGreaterThanOrEqual(10); expect(Math.max(...mixed)).toBeGreaterThan(18); expect(Math.max(...mixed)).toBeLessThanOrEqual(32)
    expect(new Set(mixed).size).toBeGreaterThan(4)
    expect(gapFor({ gapMin: 9, gapExtra: 0 }, 'x')).toBe(9 * MIN)
  })
  it('starts as low as was set, and grows only after days on which it sent', async () => {
    box('a', { gapMin: 1, gapExtra: 0, rampUp: true, rampStart: 2, rampStep: 4, dailyLimit: 9 })
    await make([step('one', 0)], people(60))
    const whole = async (d: number) => { await goTo(day(d, 8, 50)); await run(day(d, 10), MIN) }
    await whole(7); await whole(8)
    // Switched off for two days. It goes on where it was, not where the calendar is.
    updateMailbox('a', { paused: true }); await whole(9); await whole(10)
    updateMailbox('a', { paused: false }); await whole(11)
    expect([7, 8, 9, 10, 11].map(d => on(d).length)).toEqual([2, 6, 0, 0, 9])
    const m = getMailbox('a')
    vi.setSystemTime(day(14, 8))
    // Weeks later, with another start and step: three days of sending so far.
    expect(limitToday({ ...m, rampStart: 3, rampStep: 2, dailyLimit: 50 })).toBe(9)
    expect(limitToday({ ...m, rampStart: 3, rampStep: 2, dailyLimit: 50 }, day(28))).toBe(9)
    expect(limitToday({ ...m, rampUp: false, dailyLimit: 50 })).toBe(50)
    expect(limitToday({ ...m, rampStart: 20, dailyLimit: 9 })).toBe(9)
  })
  it('pauses by itself when too many of its emails come back, says so once, and leaves the others alone', async () => {
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 }); box('b', { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
    const c = await make([step('one', 0)], people(400), { dailyLimit: 1000, pauseOnBounces: false })
    setProtection({ bounceAfter: 20, bounceLimit: 10 })
    await run(day(7, 9, 50), MIN)
    const mine = () => world.sent.filter(s => s.mailbox === 'a'), sent = mine().length
    expect(sent).toBeGreaterThan(20)
    const most = Math.floor(sent / 10)
    for (let i = 0; i < most; i++) await back(mine()[i].id)
    expect(getMailbox('a')).toMatchObject({ paused: false, pausedReason: null })
    await back(mine()[most].id)
    expect(getMailbox('a')).toMatchObject({ paused: true, pausedReason: `Paused itself, because ${most + 1} of its ${sent} emails bounced. Check the addresses on your lists before you carry on.` })
    expect(news()).toMatchObject([{ title: 'A mailbox paused itself', body: expect.stringMatching(/^a@send\.example\.com: \d of its \d+ emails bounced\./), link: '/workflows?tab=mailboxes&box=a' }])
    await back(mine()[most + 1].id)
    expect(news()).toHaveLength(1)
    const [had, others] = [sent, world.sent.length - sent]
    await run(day(7, 10, 30), MIN)
    expect(mine()).toHaveLength(had); expect(world.sent.length - had).toBeGreaterThan(others + 10)
    expect(reload(c).status).toBe('active')
    // Carrying on: what came back before does not count again.
    expect(await (await req('PATCH', '/a', { paused: false })).json()).toMatchObject({ paused: false, pausedReason: null })
    await back(mine()[most + 2].id)
    expect(getMailbox('a').paused).toBe(false)
    await run(day(7, 10, 40), MIN)
    expect(mine().length).toBeGreaterThan(had)
  })
  it('does not pause as well when its only automation was just paused for the same emails', async () => {
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
    const c = await make([step('one', 0)], people(90))
    await run(day(7, 10), MIN)
    for (const s of world.sent.slice(0, 5)) await back(s.id)
    expect(reload(c)).toMatchObject({ status: 'paused', pausedReason: expect.stringMatching(/^Too many emails bounced/) })
    expect(getMailbox('a').paused).toBe(false)
    expect(news().map(n => n.title)).toEqual([`"${c.name}" was paused`])
    // You carry on anyway. One more that comes back does not stop the mailbox for the old ones.
    store.launchCampaign(c.id)
    await back(world.sent[6].id)
    expect([reload(c).status, getMailbox('a').paused]).toEqual(['active', false])
  })
  it('rests when Google says it sent too much, tells you once, and goes on by itself', async () => {
    box('a', { gapMin: 1, gapExtra: 0 })
    const c = await make([step('one', 0)], people(20))
    let refuse = true, tries = 0
    world.fail = () => { if (refuse) tries++; return refuse ? 'Gmail says too many emails were sent for now. Try again later.' : null }
    await run(day(7, 9, 30), MIN)
    expect(tries).toBe(1)
    expect(getMailbox('a')).toMatchObject({ paused: false, restUntil: expect.any(Number) })
    expect(canSendNow(getMailbox('a'))).toMatchObject({ ok: false, why: expect.stringMatching(/^rests until Mon 11:0\d AM, because Google says/), until: getMailbox('a').restUntil })
    expect(store.summaryOf(c.id).holdUp).toMatch(/^Google says a@send\.example\.com sent too much\. Tries again Mon 11:0\d AM$/)
    expect(sendingToday()).toMatch(/^a@send\.example\.com rests until 11:0\d AM, because Google says it sent too much\.$/)
    // Also after the CRM was started again.
    restart()
    await run(day(7, 14), 5 * MIN)
    expect(tries).toBe(3)
    expect(news()).toMatchObject([{ title: 'Google wants a mailbox to slow down', body: expect.stringMatching(/^a@send\.example\.com sent as much as Google allows for now\. The next try is Mon 11:0\d AM, and it goes on by itself/) }])
    refuse = false
    await run(day(7, 16), 5 * MIN)
    expect(world.sent.length).toBeGreaterThan(5)
    // You do not want to wait: switching it on again ends the rest.
    db.update(mailboxes).set({ restUntil: Date.now() + 5 * HOUR }).run()
    const had = world.sent.length
    await run(Date.now() + 10 * MIN, MIN)
    expect(world.sent).toHaveLength(had)
    await req('PATCH', '/a', { paused: false })
    await run(Date.now() + 10 * MIN, MIN)
    expect(world.sent.length).toBeGreaterThan(had)
  })
  it('says in plain words why it cannot send', async () => {
    box('a', { dailyLimit: 1 })
    const why = () => canSendNow(getMailbox('a')).why
    expect(why()).toBeNull()
    updateMailbox('a', { paused: true }); expect(why()).toBe('is paused')
    updateMailbox('a', { paused: false }); world.offline.add('a'); expect(why()).toBe('is not connected any more'); world.offline.clear()
    await make([step('one', 0)], people(3)); await run(day(7, 9, 2), MIN)
    expect(canSendNow(getMailbox('a'))).toEqual({ ok: false, why: 'has sent all it may today', until: day(8) })
    updateMailbox('a', { dailyLimit: 30 })
    expect(canSendNow(getMailbox('a'))).toMatchObject({ why: 'waits a few minutes between two emails', until: expect.any(Number) })
    expect(canSendNow({ ...getMailbox('a'), fix: 'sign_in' }).why).toBe('needs you to sign in again')
  })
  it('sends nothing when it is switched off while the answers are being read', async () => {
    box('a', { gapMin: 1, gapExtra: 0 })
    await make([step('one', 0), step('two', 1)], people(1))
    await run(day(7, 9, 10), MIN)
    world.refresh = async () => { updateMailbox('a', { paused: true }) }
    await goTo(day(8, 8, 50)); await run(day(8, 9, 30), MIN)
    expect(world.sent).toHaveLength(1)
  })
})

describe('tags', { timeout: 60_000 }, () => {
  it('sends from every mailbox with the tag, also from one that gets it later, and not from one that lost it', async () => {
    for (const id of ['a', 'b', 'c']) box(id, { gapMin: 1, gapExtra: 0, tags: id === 'a' ? ['Cold'] : [] })
    const c = await make([step('one', 0)], people(60), { mailboxTags: ['Cold'] }, { mailboxIds: [] }), from = () => [...new Set(world.sent.map(s => s.mailbox))].sort()
    await run(day(7, 9, 20), MIN)
    expect(from()).toEqual(['a'])
    expect(listMailboxes().map(m => m.automations)).toEqual([1, 0, 0])
    expect(await (await req('PATCH', '', { ids: ['b', 'c'], patch: { addTags: ['cold'] } })).json()).toHaveLength(3)
    // The same tag in another case is another one only for the CRM, so the way it is written already counts.
    expect(getMailbox('b').tags).toEqual(['Cold'])
    await req('PATCH', '', { ids: ['c'], patch: { removeTags: ['COLD'] } })
    world.sent.length = 0
    await run(day(7, 9, 50), MIN)
    expect(from()).toEqual(['a', 'b'])
    await req('PATCH', '/a', { tags: [] }); await req('PATCH', '/b', { tags: [] })
    world.sent.length = 0
    await run(day(7, 10, 20), MIN)
    expect(world.sent).toEqual([])
    expect(store.summaryOf(c.id).holdUp).toBe('No mailbox is picked')
    // Nor from the one for everyday email, which nobody picked for this.
    box('main', { gapMin: 1, gapExtra: 0 })
    await run(day(7, 10, 50), MIN)
    expect(world.sent).toEqual([])
  })
})

it('keeps the rhythm of the mailboxes an older copy already had', () => {
  const old = new Database(':memory:'), folder = path.join(import.meta.dirname, '../server/db/migrations')
  for (const f of fs.readdirSync(folder).filter(f => /^000[0-5]_.*\.sql$/.test(f)).sort()) {
    if (f.startsWith('0005')) for (const gap of [1, 8, 15, 240]) old.prepare('insert into mailboxes (id, email, gap_min, created_at) values (?, ?, ?, 1)').run(`m${gap}`, `m${gap}@one.example`, gap)
    old.exec(fs.readFileSync(path.join(folder, f), 'utf8').replaceAll('--> statement-breakpoint', ''))
  }
  expect(old.prepare('select gap_min, gap_extra, ramp_start, ramp_step, tags, skip_words, known_only, import_days, paused from mailboxes order by gap_min').raw().all()).toEqual([[1, 1], [8, 4], [15, 8], [240, 120]].map(gap => [...gap, 5, 3, '[]', '[]', 0, 0, 0]))
})

describe('many at once', () => {
  it('changes only what was changed, for the ones that were picked', async () => {
    box('a', { dailyLimit: 10, tags: ['x'] }); box('b', { dailyLimit: 20, tags: ['y'] }); box('c')
    const all = await (await req('PATCH', '', { ids: ['a', 'b'], patch: { gapMin: 12, gapExtra: 3, rampUp: true, rampStart: 4, rampStep: 2, addTags: ['new'], removeTags: ['y'] } })).json() as MailboxView[]
    expect(all.map(m => [m.id, m.dailyLimit, m.gapMin, m.gapExtra, m.limitToday, m.tags])).toEqual([['a', 10, 12, 3, 4, ['x', 'new']], ['b', 20, 12, 3, 4, ['new']], ['c', 30, 8, 4, 30, []]])
    // All or none.
    expect((await req('PATCH', '', { ids: ['a', 'gone'], patch: { gapMin: 50 } })).status).toBe(404)
    expect(getMailbox('a').gapMin).toBe(12)
    for (const patch of [{ gapMin: 0 }, { gapExtra: -1 }, { rampStep: 0 }, { rampStart: 0 }, { dailyLimit: 501 }, { replyTo: 'nobody' }, { importDays: 7 }, { skipWords: ['a'] }]) expect([patch, (await req('PATCH', '', { ids: ['a'], patch })).status]).toEqual([patch, 400])
    expect(await (await req('PATCH', '/a', { skipWords: ['zx-91', 'ZX-91'], knownOnly: true, importDays: 30, replyTo: ' Help@Send.Example.com ' })).json()).toMatchObject({ skipWords: ['zx-91'], knownOnly: true, importDays: 30, replyTo: 'help@send.example.com' })
    expect(await (await req('PATCH', '/a', { replyTo: '' })).json()).toMatchObject({ replyTo: null })
    expect(await (await req('PATCH', '/a', { replyTo: 'a@send.example.com' })).json()).toMatchObject({ replyTo: null })
  })
})

describe('for everything', { timeout: 60_000 }, () => {
  it('keeps to the bounce limit and to how many emails it takes', async () => {
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
    const c = await make([step('one', 0)], people(100), { dailyLimit: 200 })
    await run(day(7, 10), MIN)
    const sent = world.sent.length
    expect(sent).toBeGreaterThan(45)
    setProtection({ bounceLimit: 20 })
    for (const s of world.sent.slice(0, 6)) await back(s.id)
    expect([reload(c).status, getMailbox('a').health]).toEqual(['active', 'watch'])
    setProtection({ bounceLimit: 5, bounceAfter: sent + 1 })
    await back(world.sent[6].id)
    expect(reload(c).status).toBe('active')
    setProtection({ bounceAfter: 40 })
    await back(world.sent[7].id)
    expect(reload(c)).toMatchObject({ status: 'paused', pausedReason: `Too many emails bounced, 8 of ${sent}. Check the addresses before you carry on` })
    expect(getMailbox('a').health).toBe('bad')
  })
  it('writes to no more people at one company a day than was set, over all automations', async () => {
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 200 })
    const team = Array.from({ length: 7 }, (_, i) => person({ email: `m${i}@bigfirm.example` })), free = Array.from({ length: 4 }, (_, i) => person({ email: `f${i}@gmail.com` }))
    const one = await make([step('one', 0), step('two', 1)], [...team.slice(0, 4), ...free]), two = await make([step('one', 0)], team.slice(4))
    const whole = async (d: number) => { await goTo(day(d, 8, 50)); await run(day(d, 11), MIN) }, firm = (d: number) => new Set(on(d).filter(s => s.to.endsWith('bigfirm.example')).map(s => s.to))
    await whole(7)
    expect(firm(7).size).toBe(2)
    expect(on(7).filter(s => s.to.endsWith('gmail.com'))).toHaveLength(4)
    const waits = [...team.slice(0, 4).map(p => leadOf(one.id, p.id)), ...team.slice(4).map(p => leadOf(two.id, p.id))].filter(l => l.reason)
    expect(waits).toHaveLength(5)
    expect(waits[0]).toMatchObject({ status: 'waiting', nextAt: day(8, 9), reason: 'Waits until tomorrow. 2 people at their company got an email today' })
    await whole(8); await whole(9)
    expect([firm(8).size, firm(9).size]).toEqual([2, 2])
    // Without a limit everyone who is left gets theirs.
    setProtection({ perCompany: null })
    await whole(10)
    expect(firm(10).size).toBeGreaterThan(2)
    const got = db.select({ n: sql<number>`count(distinct ${emailSends.contactId})` }).from(emailSends).where(and(eq(emailSends.practice, false), sql`${emailSends.sentAt} > 0`)).get()!.n
    expect(got).toBe(11)
  })
  it('sends the first email as plain text whatever the automation says', async () => {
    box('a', { gapMin: 1, gapExtra: 0 })
    const seen: [string, boolean][] = []
    world.fail = m => { seen.push([m.subject!, !!m.textOnly]); return null }
    await make([step('one', 0, '<p><b>Hi</b></p>', 'Before'), step('two', 1)], people(1), { textOnly: 'off' })
    await run(day(7, 9, 5), MIN)
    setProtection({ firstPlain: true })
    await make([step('one', 0, '<p><b>Hi</b></p>', 'After'), step('two', 1)], people(1), { textOnly: 'off' })
    await run(day(7, 9, 20), MIN); await goTo(day(8, 8, 50)); await run(day(8, 9, 30), MIN)
    expect(seen).toEqual([['Before', false], ['After', true], ['Re: Before', false], ['Re: After', false]])
  })
  it('gives new lists what was set, and leaves the ones that are here alone', async () => {
    const old = store.createCampaign({ name: 'Old' }), windows = [{ days: ['tue', 'thu'], start: '10:00', end: '15:00' }, { days: ['fri'], start: '09:00', end: '11:30' }]
    expect(await (await req('PATCH', '/protection', { defaults: { windows, dailyLimit: 25, newPerDay: 10, trackOpens: true } })).json()).toMatchObject({ bounceLimit: 5, defaults: { dailyLimit: 25 } })
    expect(store.createCampaign({ name: 'New' }).workflow.settings).toMatchObject({ sending: { windows, dailyLimit: 25, newPerDay: 10 }, email: { trackOpens: true, trackClicks: false } })
    expect(store.createCampaign({ name: 'Own', settings: { dailyLimit: 7 } }).settings).toMatchObject({ dailyLimit: 7, newPerDay: 10 })
    expect(store.summaryOf(old.id).settings).toMatchObject({ dailyLimit: 100, start: '09:00' })
    // One that starts with something that happens has no list, so it has no pace either.
    expect(createWorkflow({ name: 'Welcome' }).settings.sending ?? null).toBeNull()
  })
  it('is saved through the screens, and refuses numbers that make no sense', async () => {
    const get = async () => await (await req('GET', '/protection')).json() as Protection
    expect(await get()).toEqual({ bounceLimit: 5, bounceAfter: 40, perCompany: 2, firstPlain: false, defaults: {} })
    await req('PATCH', '/protection', { bounceLimit: 3 }); await req('PATCH', '/protection', { perCompany: null, firstPlain: true })
    expect(await get()).toMatchObject({ bounceLimit: 3, bounceAfter: 40, perCompany: null, firstPlain: true })
    for (const patch of [{ bounceLimit: 0 }, { bounceLimit: 51 }, { bounceAfter: 5 }, { perCompany: 0 }, { defaults: { dailyLimit: 0 } }]) expect([patch, (await req('PATCH', '/protection', patch)).status]).toEqual([patch, 400])
    expect(protection()).toMatchObject({ bounceLimit: 3 })
  })
  it('says in one sentence what holds things back today', async () => {
    expect(sendingToday()).toBe('')
    box('a', { gapMin: 1, gapExtra: 0, dailyLimit: 3 }); box('b', { gapMin: 1, gapExtra: 0, rampUp: true, rampStart: 1, rampStep: 5, dailyLimit: 40 })
    expect(sendingToday()).toBe('Up to 4 emails today from 2 mailboxes, one at a time and minutes apart.')
    const c = await make([step('one', 0)], people(30))
    await run(day(7, 9, 1), MIN)
    expect(on(7).filter(s => s.mailbox === 'b')).toHaveLength(1)
    expect(sendingToday()).toBe(`1 of 2 mailboxes is full for today. Up to ${4 - on(7).length} more ${on(7).length === 3 ? 'goes' : 'go'} out today, and up to 9 tomorrow from 9:00 AM.`)
    await run(day(7, 10), MIN)
    expect(on(7)).toHaveLength(4)
    expect(sendingToday()).toBe('All 2 mailboxes are full for today. Up to 9 more go out tomorrow from 9:00 AM.')
    edit(c.id, { settings: { days: ['thu'], start: '10:30', newPerDay: 2 } })
    expect(sendingToday()).toBe('All 2 mailboxes are full for today. Up to 2 more go out on Thursday from 10:30 AM.')
    // With hardly anybody left, what goes out today does not come again tomorrow.
    edit(c.id, { settings: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '09:00', newPerDay: null } })
    const left = store.listLeads(c.id, { limit: 500 }).rows.filter(l => !l.lastSentAt).map(l => l.id)
    expect(left).toHaveLength(26)
    store.setLeads(c.id, left.slice(2), 'paused')
    updateMailbox('a', { dailyLimit: 10 })
    expect(sendingToday()).toBe('1 of 2 mailboxes is full for today. Up to 2 more go out today.')
    updateMailbox('a', { dailyLimit: 3 })
    store.pauseCampaign(c.id)
    expect(await (await req('GET', '/today')).json()).toEqual({ text: 'All 2 mailboxes are full for today.' })
    for (const m of listMailboxes()) updateMailbox(m.id, { paused: true })
    expect(sendingToday()).toBe('No mailbox can send to a list right now.')
  })
})
