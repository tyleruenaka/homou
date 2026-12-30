import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TABLES as BOOKING_TABLES } from '../cloud/booking.ts'
import { FORM_TABLES } from '../cloud/forms.ts'
import { SHARE } from '../cloud/share.ts'
import { networkOf, TABLES, type Env } from '../cloud/store.ts'
import page from '../cloud/worker.ts'
import type { FormDoc } from '../shared/forms.ts'
import { fakeD1 } from './cloud-fake.ts'

const PLAN = 100_000, MINUTE = 60_000, HOUR = 60 * MINUTE, MB = 1024 * 1024, PIECE = 524_288
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1'
const doc = (more: Partial<FormDoc> = {}): FormDoc => ({
  id: 'f1', name: 'Quote', kind: 'form', business: 'Acme', legal: 'Acme LLC', texts: null, privacyUrl: '', termsUrl: '', closed: '', rev: 'r1',
  content: { steps: [{ id: 's1', fields: [{ id: 'name', type: 'name', label: 'Name' }, { id: 'pic', type: 'file', label: 'Photo', many: true }] }], one: false, button: 'Send', ends: [{ id: 'e1', title: 'Thanks', text: '' }], look: { color: '#2563eb', corners: 'soft', theme: 'auto', labels: 'above' }, progress: true, showScore: false }, ...more,
})
let env: Env & { DB: ReturnType<typeof fakeD1> }, jobs: Promise<unknown>[], today = 0
type Who = { ip?: string; ua?: string; site?: string }
async function ask(path: string, body?: string, { ip = '198.51.100.7', ua = PHONE, site }: Who = {}) {
  const on = site && { 'x-homou-site': site, 'x-homou-key': createHmac('sha256', 'sign').update(`site:${site}`).digest('base64url'), 'x-homou-visitor': encodeURIComponent(JSON.stringify({ ip, country: 'US', region: 'Texas', city: 'Austin' })) }
  const res = await page.fetch(new Request(`https://go.test.workers.dev${path}`, { method: body === undefined ? 'GET' : 'POST', body, headers: { 'user-agent': ua, 'cf-connecting-ip': ip, ...on } }), env, { waitUntil: p => { jobs.push(p) } })
  await Promise.all(jobs.splice(0))
  return res
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const n = (sql: string) => env.DB.sqlite.prepare(sql).pluck().get() as number
const ticket = async () => ((await (await ask('/f/f1/start')).json()) as { ticket: string }).ticket
const piece = (t: string, size: number, at = 0, { id = crypto.randomUUID() as string, of = Math.ceil(size / PIECE), length = Math.ceil(Math.min(PIECE, size - at * PIECE) / 3) * 4, ip = '198.51.100.7' } = {}) => ask('/f/f1/file', `${JSON.stringify({ id, field: 'pic', name: 'a.jpg', mime: 'image/jpeg', size, n: at, of, ticket: t })}\n${'A'.repeat(length)}`, { ip }).then(r => r.status)
const answer = (t: string, ip: string, answers: object = { name: 'Anna Lee' }) => ask('/f/f1', JSON.stringify({ id: crypto.randomUUID(), ticket: t, extra: '', answers }), { ip })
const see = (p: string, who: Who, more: object = { v: true }) => ask('/v', JSON.stringify({ p, ...more }), { site: 'one', ...who })
const unsubscribe = (token = 'a-token-of-an-email') => ask(`/u/${token}`, '').then(r => r.status)
const address = (i: number) => `203.0.${Math.floor(i / 250)}.${i % 250}`

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-01T00:10:00Z') + today++ * 24 * HOUR })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  env = { DB: fakeD1(), SYNC_KEY: 'sync', SIGN_KEY: 'sign' }
  jobs = []
  for (const sql of [...TABLES, ...BOOKING_TABLES, ...FORM_TABLES]) env.DB.sqlite.exec(sql)
  const put = env.DB.sqlite.prepare('insert into docs values (?, ?)')
  put.run('form:f1', JSON.stringify(doc()))
  put.run('visits', JSON.stringify({ timezone: 'UTC', page: 'https://go.test.workers.dev' }))
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('files in a form', () => {
  it('are as big as they say, piece by piece', async () => {
    const t = await ticket(), id = crypto.randomUUID()
    expect([await piece(t, 0, 0, { of: 20, length: 700_000 }), await piece(t, 1, 0, { length: 700_000 }), await piece(t, 10 * MB, 0, { length: 4 }), await piece(t, 2_000, 0, { of: 20 })]).toEqual([400, 400, 400, 400])
    expect(await ask('/f/f1/file', `${JSON.stringify({ id, field: 'pic', name: 'a', mime: '', size: 3, n: 0, of: 1, ticket: t })}\n€€€€`).then(r => r.status)).toBe(400)
    expect([await piece(t, 600_000, 0, { id }), await piece(t, MB, 1, { id }), await piece(t, 600_000, 1, { id }), await piece(t, 600_000, 1, { id })]).toEqual([200, 400, 200, 200])
    expect(n('select sum(length(data)) from form_pieces')).toBe(800_004)
  })
  it('never fill the database, so unsubscribing goes on', async () => {
    const t = await ticket()
    let refused = 0
    for (let i = 0; i < 400; i++) { if (i % 100 === 0) later(MINUTE); if (await piece(t, 10 * MB, 0) !== 200) refused++ }
    expect(refused).toBeGreaterThan(380)
    env.DB.stats.more = 301 * MB
    expect([await piece(await ticket(), 2_000, 0, { ip: '203.0.113.9' }), (await answer(t, '203.0.113.9')).status]).toEqual([400, 200])
    env.DB.stats.more = 401 * MB
    expect([(await answer(t, '203.0.113.9')).status, await unsubscribe()]).toEqual([503, 200])
  })
  it('that nobody sent do not stand in the way of others', async () => {
    const t = await ticket()
    for (let i = 0; i < 30; i++) await piece(t, 10 * MB, 0, { length: 4 })
    for (let i = 0; i < 8; i++) await piece(t, 10 * MB, 0)
    expect(await piece(t, 2_000, 0, { ip: '203.0.113.9' })).toBe(200)
    later(20 * MINUTE)
    env.DB.stats.more = 300 * MB - n('select sum(length(data)) from form_pieces')
    const before = n('select count(*) from form_files')
    await piece(await ticket(), 2_000, 0, { ip: '203.0.113.10' })
    expect([before, n('select count(*) from form_files'), n('select count(*) from form_pieces')]).toEqual([before, 1, 1])
  })
})

describe('a form with a limit', () => {
  it('counts only its own answers, and takes no more than that', async () => {
    env.DB.sqlite.prepare('update docs set value = ? where key = ?').run(JSON.stringify(doc({ limit: 2 })), 'form:f1')
    const asked: string[] = [], prepare = env.DB.prepare
    env.DB.prepare = sql => { asked.push(sql); return prepare(sql) }
    const t = await ticket()
    for (let i = 0; i < 20; i++) await ask('/f/f1')
    expect(asked.filter(sql => /count\(\*\)/.test(sql)).length).toBeLessThanOrEqual(1)
    later(3_000)
    expect([(await answer(t, '203.0.113.1')).status, (await answer(t, '203.0.113.2')).status, (await answer(t, '203.0.113.3')).status, n("select count(*) from events where kind = 'form'")]).toEqual([200, 200, 410, 2])
    for (const sql of new Set(asked)) if (/from events/.test(sql)) for (const { detail } of env.DB.sqlite.prepare(`explain query plan ${sql}`).all(Object.fromEntries([1, 2, 3, 4, 5].map(i => [i, 1])), ...(/\?\d/.test(sql) ? [] : Array(sql.split('?').length - 1).fill(1))) as { detail: string }[]) expect(detail, sql).not.toMatch(/^SCAN events/)
  })
})

describe('visitors', () => {
  it('are counted all day, whatever one stranger makes up', async () => {
    for (let i = 0; i < 130; i++) { if (i % 65 === 0) later(MINUTE); await see('/', {}, { g: Array.from({ length: 300 }, (_, k) => `form:abc-${i}-${k}`) }) }
    expect(n('select count(*) from visit_goals')).toBe(0)
    for (let i = 0; i < 2_500; i++) { if (i % 119 === 0) later(MINUTE); await see(`/${i}`, { ua: `${PHONE} ${i}` }, { v: true, g: ['call', 'text', 'email', 'chat', 'booking', 'book'] }) }
    const before = n('select count(*) from visits')
    for (let i = 0; i < 20; i++) await see('/', { ip: address(i) })
    expect(n('select count(*) from visits') - before).toBe(20)
  })
})

describe('an address', () => {
  it('is a whole network when it is one of the long ones, however it is written', () => {
    const of = (ip: string) => networkOf(new Request('https://go.test', { headers: { 'cf-connecting-ip': ip } }))
    expect(['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::9', '2001:db8::1', '2001:db8::ffff:0:1', '2001:db8:0:0:1::2', '198.51.100.7'].map(of)).toEqual(['2001:db8:1:2', '2001:db8:1:2', '2001:db8:0:0', '2001:db8:0:0', '2001:db8:0:0', '198.51.100.7'])
  })
  it('that was refused costs next to nothing, until the next hour', async () => {
    const t = await ticket()
    later(3_000)
    const tries = async (count: number) => { const all: number[] = []; for (let i = 0; i < count; i++) { if (i % 15 === 0) later(MINUTE); all.push((await answer(t, '2001:db8::' + (i + 1).toString(16))).status) } return all }
    expect((await tries(45)).filter(s => s === 200)).toHaveLength(40)
    const { written } = env.DB.stats
    expect(new Set(await tries(45))).toEqual(new Set([429]))
    expect(env.DB.stats.written - written).toBeLessThan(20)
    later(HOUR)
    expect(await tries(1)).toEqual([200])
  })
})

describe('a stranger with a hundred addresses', () => {
  it('leaves enough of the day for the CRM, and never gets more than a fixed part for forms and visits', async () => {
    const t = await ticket(), before = 1_500, start = env.DB.sqlite.prepare('insert into day_use values (?, ?, ?)')
    later(3_000)
    for (const [what, [all]] of Object.entries(SHARE)) start.run(new Date().toISOString().slice(0, 10), what, all - before - (what === 'opens' ? SHARE.visits[0] - before : 0))
    const { written } = env.DB.stats
    for (let i = 0; i < 6_000; i++) {
      if (i % 1_000 === 0) later(20 * MINUTE)
      const ip = address(i % 100), id = String(i).padStart(12, '0')
      if (i % 5 === 0) await see(`/${i}`, { ip, ua: `${PHONE} ${i}` }, { v: true, g: ['call', 'text', 'email', 'chat', 'booking', 'book', 'form:f1'] })
      else if (i % 5 === 1) await answer(t, ip)
      else if (i % 5 === 2) await ask(`/o/made-up-${id}.gif`, undefined, { ip })
      else if (i % 5 === 3) await piece(t, 2_000, 0, { ip })
      else await ask(`/u/made-up-${id}`, '', { ip })
    }
    expect(env.DB.stats.written - written).toBeLessThan(4 * before)
    const used = Object.fromEntries((env.DB.sqlite.prepare("select who, used from day_use where instr(who, ' ') = 0").all() as { who: string; used: number }[]).map(u => [u.who, u.used])), left = (what: keyof typeof SHARE) => SHARE[what][0] - used[what]
    for (const what of ['forms', 'unsubscribe'] as const) { expect(left(what), what).toBeGreaterThanOrEqual(0); expect(left(what), what).toBeLessThan(60) }
    expect(used.visits + used.opens).toBeLessThanOrEqual(62_000)
    expect(used.visits + used.forms).toBeLessThanOrEqual(62_000)
    expect(used.visits + used.opens + used.forms + SHARE.chat[0] + SHARE.booking[0] + used.unsubscribe).toBeLessThan(PLAN)
    expect([(await answer(t, '192.0.2.1')).status, await piece(t, 2_000, 0, { ip: '192.0.2.1' })]).toEqual([503, 400])
    later(24 * HOUR)
    const fresh = await ticket()
    later(3_000)
    expect([(await answer(fresh, '192.0.2.1')).status, await unsubscribe()]).toEqual([200, 200])
  })
})
