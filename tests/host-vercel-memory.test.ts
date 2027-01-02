import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { aMonth, goodFor, outgrown, SIZES, sizeFor, type HostView } from '../shared/host.ts'
import { change, lookAt, shown } from '../server/host/memory.ts'
import type { Host, Size } from '../server/host/types.ts'
import { regionFor, vercel, where } from '../server/host/vercel.ts'
import { vercelWorld, type VercelWorld } from './vercel-world.ts'

const screens = path.resolve(import.meta.dirname, '../dist/index.html')
let w: VercelWorld, olive: Awaited<ReturnType<VercelWorld['visitor']>>, dir = '', made = false
const note = async () => (await w.note())!, box = async () => (await note()).box as string, last = () => w.vercel.sizes[w.vercel.history.at(-1)!]
const inside = () => w.wait(async () => { for (let i = 0; i < 4; i++) if ((await olive('GET', '/api/me')).status !== 200) return false; return true }, 'the way in')
const has = async (gb: number) => { await w.wait(async () => { const n = await note(); return n.memory === gb && w.vercel.sizes[n.box] === gb && !n.free }, `a machine with ${gb} GB`); await inside() }
const another = async (than: string) => { await w.wait(async () => (await box()) !== than, `another machine than ${than}`); await inside() }
const atHome = (gb: number) => w.ask<HostView & { code?: string; error?: string }>('POST', '/host/memory', { gb }), online = (gb: number) => olive('POST', '/api/host/memory', { gb })
const people = async () => (await olive('GET', '/api/contacts?limit=1')).body.total as number
const seen = async () => (await w.view()).memory
const call = async (to: string, body?: object) => (await fetch(`${w.vercel.api}${to}?teamId=team_pro`, { method: body ? 'POST' : 'DELETE', headers: { authorization: `Bearer ${[...w.vercel.tokens][0]}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json() as any
const make = (name: string, env: object = {}) => call('/v4/sandboxes', { name, image: 'vcr.vercel.com/vercel/sandbox/node:24', resources: { vcpus: 1, memory: 2048 }, ports: [3000], timeout: 1_000, env })

describe('the sizes', () => {
  it('leave no number of workspaces out, and more than the largest is recommended for stop nobody', () => {
    const [small, large] = SIZES, says = (gb: number, to: number) => `${gb} GB of memory is recommended for up to ${to}. With more, Homou gets slow, and with many more it can stop for everybody. ${large.gb} GB is the largest size here`
    expect([SIZES.length, small.gb, large.gb, small.from, large.from]).toEqual([2, 2, 4, 1, small.to + 1])
    for (const s of SIZES) { expect(goodFor(s)).toBe(`${s.from} to ${s.to} workspaces`); for (const n of [s.from, s.to]) expect([sizeFor(n), outgrown(s.gb, n)]).toEqual([s.gb, null]) }
    expect(sizeFor(large.to + 30)).toBe(large.gb)
    expect(outgrown(small.gb, large.from)).toBe(`You have ${large.from} workspaces, and ${says(small.gb, small.to)} and is recommended for up to ${large.to}.`)
    expect(outgrown(large.gb, large.to + 1)).toBe(`You have ${large.to + 1} workspaces, and ${says(large.gb, large.to)}.`)
    expect(outgrown(small.gb, large.from, true)).toBe(`With this one you have ${large.from} workspaces, and the ${says(small.gb, small.to).replace('of memory', 'of memory your CRM has at Vercel')} and is recommended for up to ${large.to}. You can change it at any time under Connections, Vercel.`)
  })
  it('have one estimate where the region is known, and otherwise from the cheapest to the dearest', () => {
    expect([aMonth(2, 'iad1'), aMonth(4, 'iad1'), aMonth(4, 'fra1'), aMonth(4, 'gru1'), aMonth(2)]).toEqual(['$34', '$65', '$93', '$112', '$34 to $58'])
    for (const place of ['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-central-2', 'eu-north-1', 'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2', undefined]) expect(aMonth(2, regionFor(place)), place).toMatch(/^\$\d+$/)
  })
  it('are not offered by an online copy from before they were there', async () => {
    const door = http.createServer((q, r) => { expect(q.method).toBe('GET'); r.end(JSON.stringify({ door: 'x', now: { epoch: 3, version: '1.0.0', box: 'homou-3', since: 1 }, alive: null })) })
    await new Promise<void>(done => door.listen(0, '127.0.0.1', done))
    const copy = { token: '', account: '', address: '', parts: { address: `http://127.0.0.1:${(door.address() as AddressInfo).port}`, door: 'x' }, more: {} }
    try {
      await expect(vercel.memory!.change(4, copy)).rejects.toThrow(/needs the version of this app first/)
      await expect(vercel.memory!.look(copy)).rejects.toThrow()
    } finally { door.close(); door.closeAllConnections() }
  })
  it('that did not come are named for an hour, and one that came and was changed elsewhere is not', async () => {
    let now: Size = { gb: 2, region: 'iad1', machine: 7, next: null }
    const host = { memory: { own: () => now, look: async () => now, change: async (gb: number) => ({ ...now, next: { gb, machine: now.machine! + 1, trouble: null } }) } } as unknown as Host
    const learn = async () => { vi.advanceTimersByTime(20_000); lookAt(host); await vi.advanceTimersByTimeAsync(1); return shown(now) }
    vi.useFakeTimers()
    try {
      await change(host, 4)
      expect(await learn()).toEqual({ gb: 2, region: 'iad1', next: null, problem: 'The machine with 4 GB did not come. It stopped before it could take over. Nothing has changed. Try again in a few minutes.' })
      vi.advanceTimersByTime(60 * 60_000)
      expect(shown(now)!.problem).toBeNull()
      await change(host, 4)
      now = { ...now, machine: 9 }
      expect(await learn()).toMatchObject({ gb: 2, next: null, problem: null })
    } finally { vi.useRealTimers() }
  })
})

describe.skipIf(process.platform === 'win32')('the memory at Vercel', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-vercel-memory-'))
    if (!fs.existsSync(screens)) { fs.mkdirSync(path.dirname(screens), { recursive: true }); fs.writeFileSync(screens, '<html lang="en"></html>'); made = true }
    w = await vercelWorld(dir, { people: 60 })
    await w.start()
    await w.lock()
    await w.connect()
  }, 120_000)
  afterEach(() => { w.supabase.trouble = null; Object.assign(w.vercel, { most: 4, bootMs: 0, late: null, refuse: {}, wrong: {} }) })
  afterAll(async () => { await w?.end(); if (made) fs.rmSync(path.dirname(screens), { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }) })

  it('costs nothing when the owner stays here before the first machine came, or when none was given', async () => {
    const stay = async () => { expect((await w.ask('POST', '/host/cancel', {})).body).toMatchObject({ phase: 'here', leftover: true }); await w.wait(async () => !(await w.view()).runsOn, 'it is switched off', 20_000); expect([w.vercel.boxes.size, await w.note(), await w.vercel.cron()]).toEqual([0, null, { nothing: true }]) }
    w.vercel.most = 2
    expect((await w.begin(4)).status).toBe(200)
    await w.wait(async () => /^Vercel does not give your CRM a machine with 4 GB\. .*Look under Usage and Billing/.test((await w.view()).problem ?? ''), 'it says why')
    await stay()
    w.vercel.most = 4
    w.vercel.bootMs = 3_600_000
    expect((await w.begin(4)).status).toBe(200)
    await w.wait(() => w.vercel.boxes.size, 'the first machine is on its way')
    w.vercel.refuse['GET /v2/sandboxes'] = [402, 'payment_required', 'Something has to be paid']
    await w.wait(async () => { const v = await w.view(); return v.problem && !v.busy }, 'it stands still')
    delete w.vercel.refuse['GET /v2/sandboxes']
    await stay()
    w.vercel.bootMs = 0
  }, 180_000)

  it('is what was picked before the move, also when that is cut off', async () => {
    for (const memory of [3, 8, 16]) expect(await w.ask('POST', '/host/begin', { host: 'vercel', memory })).toMatchObject({ status: 400 })
    expect((await w.ask('GET', '/host/before?host=vercel')).body).toMatchObject({ workspaces: 1 })
    expect((await w.begin(4)).status).toBe(200)
    await w.wait(async () => (await w.view()).phase === 'making' && w.vercel.projects.size, 'it has begun')
    await w.kill()
    await w.start()
    await w.until('away')
    olive = await w.visitor()
    await has(4)
    expect(Object.values(w.vercel.sizes)).toEqual([4])
    const { region } = (await seen())!
    expect(region).toBe(w.vercel.mine()!.env.HOMOU_REGION)
    expect((await olive('GET', '/api/host')).body.memory).toEqual({ gb: 4, region, next: null, problem: null })
    expect((await olive('GET', '/api/connections/cards')).body.find((c: { key: string }) => c.key === 'vercel').costs).toBe(`About ${aMonth(4, region)} a month (estimate)`)
  }, 180_000)

  it('stays the same at night and after a crash', async () => {
    const was = await box()
    await w.renew()
    await another(was)
    const now = await box()
    w.vercel.signal(now, 'SIGKILL')
    await w.vercel.cron()
    await another(now)
    expect(new Set(Object.values(w.vercel.sizes))).toEqual(new Set([4]))
  }, 180_000)

  it('is changed from the computer while everybody goes on working', async () => {
    const was = await box(), before = await people(), answers: number[] = []
    let on = true
    onTestFinished(() => { on = false })
    const saving = (async () => { for (let i = 0; on; i++) { answers.push((await olive('POST', '/api/contacts', { firstName: `Busy ${i}` })).status); await new Promise(r => setTimeout(r, 150)) } })()
    w.vercel.bootMs = 2_500
    expect(await atHome(2)).toMatchObject({ status: 200, body: { memory: { gb: 4, next: 2, problem: null } } })
    await w.wait(async () => (await olive('GET', '/api/host')).body.memory.next === 2, 'the online CRM says it too')
    expect(await online(4)).toMatchObject({ status: 409, body: { code: 'busy', error: 'A machine with 2 GB is already starting at Vercel. Try again in a few minutes.' } })
    await has(2)
    on = false
    await saving
    w.vercel.bootMs = 0
    expect([answers.filter(s => s !== 200), await people(), (await box()) !== was]).toEqual([[], before + answers.length, true])
    await w.wait(async () => { const m = await seen(); return m!.gb === 2 && !m!.next && !m!.problem }, 'the computer knows')
    const now = await box()
    await w.renew()
    await another(now)
    expect([last(), (await note()).memory]).toEqual([2, 2])
  }, 180_000)

  it('stays as it is when Vercel says no or Supabase is away, and says which of them it was', async () => {
    const was = await box(), { length } = w.vercel.history, { env } = w.vercel.mine()!
    w.vercel.most = 2
    for (const ask of [atHome, online]) expect(await ask(4)).toMatchObject({ status: 502, body: { error: 'Vercel does not give your CRM a machine with 4 GB. Your plan there may not go that far. Look under Usage and Billing at Vercel. Nothing has changed, your CRM goes on with 2 GB.' } })
    w.vercel.refuse['POST /v4/sandboxes'] = [402, 'payment_required', 'Sandbox usage limit reached']
    expect((await atHome(4)).body.error).toMatch(/used up or something has to be paid.*Nothing has changed, your CRM goes on with 2 GB\.$/)
    delete w.vercel.refuse['POST /v4/sandboxes']
    w.vercel.most = 4
    w.supabase.trouble = (p, call) => (/rpc\/sync_online$/.test(p) && call.body.includes('-1') ? 503 : null)
    for (const ask of [atHome, online]) expect(await ask(4)).toMatchObject({ status: 502, body: { error: 'Supabase does not answer properly right now. Try again in a minute.' } })
    const copy = { token: 'vcp_goodtokengoodtoken1234', account: 'team_pro', address: '', parts: { project: w.vercel.mine()!.id, address: w.vercel.site, door: env.HOMOU_DOOR }, more: {} }, { api } = where
    where.api = w.vercel.api
    try { expect(await vercel.status(copy)).toMatchObject({ up: false, note: expect.stringMatching(/^Supabase does not answer/) }) } finally { where.api = api }
    w.supabase.trouble = null
    for (const gb of ['0', '3', '8', 'x']) expect((await w.renew(`&memory=${gb}`)).status).toBe(400)
    expect([await box(), w.vercel.history.length, (await note()).memory, await seen()]).toEqual([was, length, 2, expect.objectContaining({ gb: 2, next: null, problem: null })])
    expect((await olive('GET', '/api/me')).status).toBe(200)
  }, 60_000)

  it('is changed online by the first person with their password, and the computer is not surprised', async () => {
    expect((await atHome(4)).status).toBe(200)
    await has(4)
    const { length } = w.vercel.history
    expect((await fetch(`${w.vercel.site}/api/host/memory`, { method: 'POST', headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: '{"gb":2}' })).status).toBe(401)
    for (const gb of [5, 8]) expect((await online(gb)).status).toBe(400)
    expect((await online(4)).status).toBe(200)
    expect(w.vercel.history).toHaveLength(length)
    expect((await online(2)).body).toMatchObject({ online: true, memory: { gb: 4, next: 2, problem: null } })
    await has(2)
    expect((await olive('GET', '/api/host')).body.memory).toMatchObject({ gb: 2, next: null, problem: null })
    const said: unknown[] = []
    await w.wait(async () => { const m = (await seen())!; said.push(m.problem); return m.gb === 2 && !m.next && said.length > 20 }, 'the computer knows')
    expect(new Set(said)).toEqual(new Set([null]))
  }, 180_000)

  it('waits when the change of the night is on its way, and takes nothing away from it', async () => {
    const was = await box()
    w.vercel.bootMs = 3_000
    await w.renew()
    const coming = w.vercel.history.at(-1)!
    expect(await atHome(4)).toMatchObject({ status: 409, body: { code: 'busy', error: 'A machine with 2 GB is already starting at Vercel. Try again in a few minutes.' } })
    expect([w.vercel.history.at(-1), w.vercel.boxes.has(coming)]).toEqual([coming, true])
    await another(was)
    w.vercel.bootMs = 0
    expect([await box(), last()]).toEqual([coming, 2])
    expect((await atHome(4)).status).toBe(200)
    await has(4)
  }, 180_000)

  it('comes also when the CRM falls meanwhile and is back by itself', async () => {
    const { box: was, epoch } = await note(), said: unknown[] = []
    w.vercel.bootMs = 8_000
    expect((await atHome(2)).status).toBe(200)
    process.kill(Number(fs.readFileSync(path.join(w.vercel.box(was).dir, 'pid'), 'utf8')), 'SIGKILL')
    await w.wait(async () => (await note()).epoch > epoch, 'it is back')
    expect(await box()).toBe(was)
    await w.wait(async () => { const m = (await seen())!; said.push(m.problem); return m.gb === 2 }, 'the new size')
    expect(new Set(said)).toEqual(new Set([null]))
    w.vercel.bootMs = 0
    await has(2)
  }, 180_000)

  it('comes also when Vercel lost what starts it', async () => {
    w.vercel.wrong['POST /v2/sandboxes/sessions/*/cmd'] = 1
    expect(await atHome(4)).toMatchObject({ status: 502, body: { error: expect.stringContaining('Look here again in a minute') } })
    expect((await seen())!.gb).toBe(2)
    await w.vercel.cron()
    await has(4)
  }, 180_000)

  it('says so when the new machine does not come, and goes on with the old one', async () => {
    const was = await box()
    w.vercel.bootMs = 60_000
    expect((await atHome(2)).body.memory).toMatchObject({ gb: 4, next: 2 })
    w.vercel.boxes.delete(w.vercel.history.at(-1)!)
    await w.wait(async () => (await seen())!.problem, 'it says so')
    expect(await seen()).toMatchObject({ gb: 4, next: null, problem: 'The machine with 2 GB did not come. It stopped before it could take over. Nothing has changed. Try again in a few minutes.' })
    w.vercel.bootMs = 0
    await w.vercel.cron()
    w.supabase.trouble = (p, call) => (call.method === 'GET' && p.includes('/object/crm-online/') ? 503 : null)
    expect((await atHome(2)).body.memory).toMatchObject({ next: 2, problem: null })
    const name = w.vercel.history.at(-1)!, { child } = w.vercel.box(name)
    await w.wait(async () => (await (await fetch(`${w.vercel.site}/api/homou-door?do=state`, { headers: { authorization: `Bearer ${w.vercel.mine()!.env.HOMOU_DOOR}` } })).json() as { next: { trouble: string | null } | null }).next?.trouble, 'it says what it waits for')
    await new Promise(r => setTimeout(r, 5_000))
    await seen()
    await new Promise(r => setTimeout(r, 1_000))
    w.vercel.boxes.delete(name)
    process.kill(-child!.pid!, 'SIGKILL')
    await w.wait(async () => /^The machine with 2 GB did not come\. Supabase answers with 503\. Nothing has changed\./.test((await seen())!.problem ?? ''), 'it says why')
    w.supabase.trouble = null
    expect([await box(), (await olive('GET', '/api/me')).status]).toEqual([was, 200])
    expect((await atHome(2)).body.memory).toMatchObject({ next: 2, problem: null })
    await has(2)
  }, 180_000)

  it('is changed from the computer when the online CRM does not answer, also when the door has begun another machine of the old size', async () => {
    const was = await box(), before = await people()
    w.vercel.bootMs = 3_600_000
    w.vercel.signal(was, 'SIGSTOP')
    expect(await w.vercel.cron()).toHaveProperty('starts')
    const own = w.vercel.history.at(-1)!
    expect([own !== was, last()]).toEqual([true, 2])
    w.vercel.most = 2
    expect((await atHome(4)).body.error).toMatch(/Look under Usage and Billing at Vercel\. Nothing has changed\.$/)
    expect(w.vercel.boxes.has(own)).toBe(true)
    w.vercel.most = 4
    w.vercel.bootMs = 0
    expect((await atHome(4)).body.memory).toMatchObject({ gb: 2, next: 4 })
    expect(w.vercel.boxes.has(own)).toBe(false)
    await has(4)
    w.vercel.signal(was, 'SIGKILL')
    expect([await people(), last()]).toEqual([before, 4])
  }, 180_000)

  it('never pays for more than the machine that runs, the next one and the one before, however often it falls', async () => {
    const old = async () => { for (const name of w.vercel.boxes.keys()) if (name !== now) await call(`/v2/sandboxes/${name}`); for (const n of [1, 2]) await make(`homou-${n}`); await w.supabase.byHand(w.project, `update crm._online set value = jsonb_set(value::jsonb, '{since}', to_jsonb(${Date.now()}::bigint))::text where one`) }, all = () => [...w.vercel.boxes.keys()].sort(), now = await box()
    await old()
    expect(await w.vercel.cron()).toEqual({ fine: true })
    expect(all()).toEqual([now, 'homou-2'].sort())
    await old()
    w.vercel.signal(now, 'SIGKILL')
    const { starts } = await w.vercel.cron()
    expect(all()).toEqual([now, 'homou-2', starts].sort())
    await another(now)
  }, 180_000)

  it('is two gigabytes where nobody ever chose', async () => {
    const was = await box()
    w.vercel.signal(was, 'SIGKILL')
    await w.supabase.byHand(w.project, `update crm._online set value = (value::jsonb - 'memory')::text where one`)
    await w.vercel.cron()
    await another(was)
    expect([last(), (await note()).memory]).toEqual([2, 2])
  }, 120_000)

  it('leaves no machine behind when the CRM goes home while another one is on its way', async () => {
    const { env } = w.vercel.box(await box())
    w.vercel.bootMs = 60_000
    expect((await atHome(4)).status).toBe(200)
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    await w.wait(async () => { const v = await w.view(); return v.leftover && !v.runsOn && w.vercel.boxes.size === 0 }, 'no machine is left')
    w.vercel.bootMs = 0
    const late = await make('homou-9000', { ...env, HOMOU_BOX: 'homou-9000' }), { n } = await note()
    await call(`/v2/sandboxes/sessions/${late.session.id}/cmd`, { command: 'node', args: [], env: { HOMOU_URL: late.routes[0].url } })
    await w.wait(() => !w.vercel.boxes.has('homou-9000') || w.vercel.box('homou-9000').child?.exitCode === 0, 'one that wakes up late goes away')
    expect(await note()).toMatchObject({ n, home: true, memory: 2 })
    expect(await w.vercel.cron()).toEqual({ home: true })
    w.vercel.boxes.delete('homou-9000')
  }, 240_000)

  it('is asked anew when the CRM is hosted again, and never more than what was picked last', async () => {
    const { length } = w.vercel.history
    w.supabase.trouble = (p, call) => (/sync_online_swap$/.test(p) && call.body.includes('\\"home\\":true') ? 503 : null)
    w.vercel.bootMs = 1_500
    w.vercel.late = async () => w.vercel.history.length > length && w.wait(async () => (await note()).memory === 4, 'the first machine has taken over')
    expect((await w.begin(4)).status).toBe(200)
    await w.wait(async () => (await note()).memory === 4, 'the first machine runs')
    Object.assign(w.vercel, { bootMs: 0, late: null })
    expect((await w.ask('POST', '/host/cancel', {})).body.phase).toBe('here')
    expect((await w.begin()).status).toBe(200)
    await w.until('away')
    w.supabase.trouble = null
    olive = await w.visitor()
    await has(2)
    expect(w.vercel.history.slice(length).map(name => w.vercel.sizes[name])).toEqual([4, 2])
  }, 240_000)

  it('is not asked for a copy that keeps its data in another Supabase project, before that one is removed', async () => {
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    await w.wait(async () => !(await w.view()).runsOn, 'it is switched off')
    const { length } = w.vercel.history, other = await w.supabase.addProject('Another')
    Object.assign(other, { region: 'sa-east-1' })
    expect((await w.ask('POST', '/supabase/disconnect', {})).status).toBe(200)
    expect((await w.ask('POST', '/supabase/connect', { token: w.supabase.addToken(), ref: other.ref })).status).toBe(200)
    await w.wait(async () => (await w.ask('GET', '/supabase/status')).body.phase === 'live', 'the other one is in step')
    expect((await w.begin(4)).status).toBe(200)
    await w.wait(async () => /keeps its data in another Supabase project.*Remove that copy first/.test((await w.view()).problem ?? ''), 'it says so')
    expect(w.vercel.history).toHaveLength(length)
    expect((await w.ask('POST', '/host/cancel', {})).body.phase).toBe('here')
    expect((await w.ask('POST', '/host/remove', {})).status).toBe(200)
    expect(await w.note()).toBeNull()
    expect((await w.begin(4)).status).toBe(200)
    await w.until('away')
    expect(w.vercel.mine()!.env.HOMOU_REGION).toBe('gru1')
  }, 240_000)
})
