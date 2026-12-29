import path from 'node:path'
import Sqlite from 'better-sqlite3'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPPED, USED_UP } from '../host/cloudflare/limits.ts'
import type { Cursor, Place } from '../host/cloudflare/place.ts'
import { FREE, nextFreeDay, whenFree } from '../shared/host.ts'

const NOON = Date.UTC(2026, 11, 26, 12)
afterEach(() => { vi.useRealTimers() })

describe('counting a free day', () => {
  let real: InstanceType<typeof Sqlite>, saves = 0, measured = 0, place: Place
  const cost = (rowsRead: number, rowsWritten = 0) => place.meter!('', { rowsRead, rowsWritten } as Cursor)
  async function start() {
    vi.resetModules()
    const exec = (sql: string, ...values: unknown[]) => { if (/^insert or replace into host_usage/.test(sql)) saves++; const s = real.prepare(sql), rows = s.reader ? s.all(...values) : (s.run(...values), []); return { toArray: () => rows, rowsRead: 0, rowsWritten: 0 } }
    place = { storage: { sql: { exec }, sync: async () => {} }, meter: () => { measured++ } } as unknown as Place
    vi.stubGlobal('__place', place)
    return await import('../host/cloudflare/usage.ts')
  }
  beforeEach(() => { real = new Sqlite(':memory:'); saves = 0; vi.useFakeTimers({ toFake: ['Date'], now: NOON }); vi.stubEnv('CRM_PLAN', 'free') })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); real.close() })

  it('says how close the closest limit is, and when the next day starts', async () => {
    const { again, usage } = await start(), was = measured
    expect(usage()).toEqual({ share: 0, until: Date.UTC(2026, 11, 27) })
    cost(FREE.read / 4)
    expect(usage()!.share).toBe(0.25)
    cost(0, FREE.written / 2)
    expect(usage()!.share).toBe(0.5)
    for (let i = 0; i < FREE.requests * 0.6; i++) again()
    expect(usage()!.share).toBe(0.6)
    expect(measured).toBeGreaterThan(was + 1)
  })
  it('counts an alarm as a request and as the row it was', async () => {
    const { again } = await start()
    for (let i = 0; i < 1000; i++) again(1)
    expect(real.prepare('select written, requests from host_usage').get()).toEqual({ written: 1000, requests: 1000 })
  })
  it('goes on counting after a new start, and hardly writes for that', async () => {
    const { again } = await start()
    for (let i = 0; i < 10_000; i++) { cost(100); again() }
    expect(saves).toBeLessThanOrEqual(20)
    expect((await start()).usage()!.share).toBeGreaterThanOrEqual(0.09)
  })
  it('starts from nothing at midnight UTC', async () => {
    const { again, usage } = await start()
    cost(FREE.read * 0.9); again()
    vi.setSystemTime(Date.UTC(2026, 11, 27))
    expect(usage()).toEqual({ share: 0, until: Date.UTC(2026, 11, 28) })
    again()
    expect(usage()!.share).toBeLessThan(0.001)
    expect(real.prepare('select read from host_usage order by day limit 1').pluck().get()).toBe(FREE.read * 0.9)
  })
  it('adds up what all workspaces used, and only the first one says it', async () => {
    const { counted, countOthers, usage } = await start()
    cost(FREE.read / 4)
    expect(counted()).toMatchObject({ read: FREE.read / 4 })
    countOthers([{ read: FREE.read / 2, written: 0, requests: 0 }, null, { read: 0, written: FREE.written / 10, requests: 0 }])
    expect(usage()!.share).toBe(0.75)
    countOthers([])
    expect(usage()!.share).toBe(0.25)
    vi.stubEnv('CRM_WORKSPACE', 'bbbbbbbb')
    expect(usage()).toBeNull()
  })
  it('says nothing on the paid plan, also when it only shows by how far it goes', async () => {
    vi.stubEnv('CRM_PLAN', 'paid')
    expect((await start()).usage()).toBeNull()
    vi.stubEnv('CRM_PLAN', 'free')
    const { again, usage } = await start()
    cost(FREE.read * 1.2); again()
    expect(usage()!.share).toBe(1)
    cost(FREE.read); again()
    expect(usage()).toBeNull()
    vi.setSystemTime(NOON + 86_400_000)
    expect((await start()).usage()).toBeNull()
    vi.setSystemTime(NOON + 8 * 86_400_000)
    expect((await start()).usage()).toMatchObject({ share: 0 })
  })
  it('keeps the CRM going when it cannot save', async () => {
    const { again } = await start()
    place.storage.sql.exec = () => { throw new Error('Exceeded allowed rows written in Durable Objects free tier.') }
    cost(FREE.read / 2)
    expect(() => again()).not.toThrow()
  })
})

describe('the page while the CRM cannot answer', () => {
  type Object = { fetch(r: Request): Promise<Response> }
  let worker: { default: { fetch(r: Request, env: unknown): Promise<Response> }; Crm: new (ctx: unknown, env: unknown) => Object }, fails: Error | null
  beforeAll(async () => {
    const STUBS: Record<string, string> = {
      'cloudflare:workers': 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }', 'crm:files': 'export default {}', 'crm:reader': '',
      'crm:program': 'export default place => ({ mark() {}, goBack() {}, bringUpToDate() {}, running: () => false, again() {}, online: async () => ({ fetch: request => globalThis.crmBehind(place, request) }) })',
    }
    const { outputFiles } = await build({ entryPoints: [path.resolve(import.meta.dirname, '../host/cloudflare/worker.ts')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'es2024', plugins: [{ name: 'stubs', setup(b) {
      b.onResolve({ filter: /^(crm|cloudflare):/ }, a => ({ path: a.path, namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: STUBS[a.path] }))
    } }] })
    worker = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
  })
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  const ask = (at: string, object: Object = { fetch: async () => { throw fails } }) => worker.default.fetch(new Request(`https://crm.example.com${at}`), { CRM: { getByName: () => object } })

  it('looks like Homou, loads nothing from anywhere, and has the time without any script', async () => {
    fails = new Error('Exceeded allowed rows read in Durable Objects free tier.')
    const res = await ask('/contacts'), html = await res.text(), policy = res.headers.get('content-security-policy')!
    expect([res.status, res.headers.get('content-type')]).toEqual([503, 'text/html; charset=utf-8'])
    expect(html).toContain('aria-label="Homou"')
    expect(html).toContain('at midnight UTC')
    expect(html.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|\ssrc=/)
    expect(policy).toContain(`script-src 'nonce-${/<script nonce="([^"]+)"/.exec(html)![1]}'`)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(60)
    expect(await (await ask('/contacts')).text()).not.toBe(html)
  })
  it('says the time of whoever looks at it', async () => {
    fails = new Error(USED_UP)
    const { window } = new JSDOM(await (await ask('/')).text(), { runScripts: 'dangerously' }), when = whenFree(nextFreeDay(Date.now() - 300_000))
    expect(window.document.querySelector('h1')!.textContent).toBe(`Your CRM is back ${when}`)
    expect(window.document.title).toBe(`Your CRM is back ${when}`)
    expect(when).toMatch(/^(tomorrow )?at [45]:00\sPM$/)
    window.close()
  })
  it('tells a screen that is open until when, and says something else when it is something else', async () => {
    fails = new Error(USED_UP)
    expect(await (await ask('/api/contacts')).json()).toMatchObject({ code: 'used_up', data: { until: nextFreeDay(Date.now() - 300_000) } })
    fails = new Error('Durable Object exceeded its CPU time limit and was reset.')
    expect(await (await ask('/api/contacts')).json()).toMatchObject({ code: 'host_away', error: expect.stringMatching(/starting/) })
    const inAnother = { fetch: async () => { throw fails }, workspaces: async () => ['aaaaaaaa'] }
    expect(await (await ask('/w/aaaaaaaa/api/contacts', inAnother)).json()).toMatchObject({ code: 'host_away' })
    expect(await (await ask('/w/aaaaaaaa/contacts', inAnother)).text()).toContain('Your CRM is starting')
    const starting = await ask('/')
    expect([starting.headers.get('retry-after'), await starting.text()]).toEqual(['5', expect.stringMatching(/http-equiv="refresh" content="5".*Your CRM is starting/)])
    fails = new Error('Exceeded the account\'s spending cap for Durable Objects.')
    expect(await (await ask('/')).text()).toContain(CAPPED)
  })
  it('does not show half a CRM while the object still runs, and lets it try again after a minute', async () => {
    let here: { usedUpAt?: number }, begun: Promise<void>
    vi.stubGlobal('crmBehind', (place: typeof here) => { here = place; return new Response('the CRM') })
    const crm = new worker.Crm({ storage: { sql: { exec: () => ({ toArray: () => [{ foreign_keys: 1 }] }) }, sync: async () => {}, setAlarm: async () => {} }, blockConcurrencyWhile: (fn: () => Promise<void>) => (begun = fn()) }, {})
    await begun!
    expect(await (await ask('/', crm)).text()).toBe('the CRM')
    vi.useFakeTimers({ toFake: ['Date'] })
    here!.usedUpAt = Date.now()
    expect(await (await ask('/', crm)).text()).toContain('Your CRM is back')
    expect(await (await ask('/api/host/state', crm)).text()).toBe('the CRM')
    vi.setSystemTime(Date.now() + 61_000)
    expect(await (await ask('/', crm)).text()).toBe('the CRM')
    vi.unstubAllGlobals()
  })
})
