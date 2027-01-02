import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hostAsk, moveIn } from '../host/cloudflare/tests/move-in.ts'
import { here, start, tools, type Running } from '../host/cloudflare/tests/start.ts'
import { world } from '../host/cloudflare/tests/world.ts'
import { FILES_DIR } from '../server/lib/paths.ts'
import type { PageNews } from '../shared/accounts.ts'
import type { HostKey } from '../shared/host.ts'
import type { WorkspaceView } from '../shared/workspaces.ts'
import { freePort } from './host-world.ts'
import { digest, laterVersion, wholeWorld, type WholeWorld } from './whole-world.ts'

const B = 'bbbbbbbb', WORKER = path.resolve(import.meta.dirname, '../host/cloudflare/tests/worker.ts')
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))

describe.skipIf(!here)('several workspaces in one Worker', () => {
  let w: Awaited<ReturnType<typeof world>>, crm: Running, me: Awaited<ReturnType<typeof w.signIn>>, third = '', port = 0
  const data = () => path.join(w.folder, 'object'), at = (id: string) => (id ? `/w/${id}` : '')
  const go = async (o: Partial<Parameters<typeof start>[0]> = {}) => { await crm?.stop(); crm = await start({ port, data: data(), outside: w.outside, ...o, bindings: { CRM_PLAN: 'paid', ...o.bindings } }) }
  const objects = () => fs.readdirSync(data(), { recursive: true, encoding: 'utf8' }).filter(f => /[\da-f]{64}\.sqlite$/.test(f)).length
  const sql = async (id: string, q: string) => { const r = await crm.call('POST', `${at(id)}/__sql`, q); if (r.status !== 200) throw new Error(r.text); return r.json }
  const signIn = async () => { me = await w.signIn({ ...crm, call: (method, to, ...rest) => crm.call(method, to.replace(/^\/api(\/w\/[^/]+)/, '$1/api'), ...rest) }) }
  const count = async (id: string) => (await crm.call('GET', `${at(id)}/__count`)).json, state = async (id: string) => (await hostAsk(crm, id)('GET', 'state', undefined, { 'x-homou-beside': '1' })).json
  const phases = async (...ids: string[]) => (await Promise.all(ids.map(state))).map(s => s.phase)
  const ids = async () => (await me('GET', '/workspaces')).json.map((x: WorkspaceView) => x.id)
  const total = async (id: string) => (await me('GET', `${at(id)}/contacts?limit=1`)).json.total
  const cron = async () => (await crm.flare.getWorker()).scheduled({ cron: '*/15 * * * *' })
  const later = async (ms: number) => (await tools()).make({ worker: WORKER, minify: false, plugins: [{ name: 'shorter', setup(b: any) { b.onLoad({ filter: /server\/host\/online\.ts$/ }, (a: { path: string }) => ({ loader: 'ts', contents: fs.readFileSync(a.path, 'utf8').replace('ms: 10 * 60_000', `ms: ${ms}`).replaceAll('import.meta.dirname', '"/app/server/host"').replaceAll('import.meta.url', '"file:///app/server/host/online.ts"') })) } }] })

  beforeAll(async () => {
    w = await world({ people: 60 })
    port = await freePort()
    await go()
    await moveIn(crm, w.sqlite, FILES_DIR)
    await signIn()
  }, 120_000)
  afterAll(async () => { await crm?.stop(); await w?.stop() })

  it('goes on after the update with a copy from before there were several, and tells the computer of none', async () => {
    await sql('', `update host_state set value = json_remove(value, '$.workspaces') where key = 'note'`)
    await go()
    expect(await state('')).toMatchObject({ phase: 'working' })
    expect((await state('')).workspaces).toBeUndefined()
    expect([await total(''), await ids(), objects()]).toEqual([60, [''], 1])
    expect(await sql('', `select count(*) n from sqlite_master where name = 'host_me'`)).toEqual([{ n: 0 }])
  }, 60_000)

  it('makes no object for an address that nobody has, whoever asks and however often', async () => {
    const page = await crm.call('GET', '/w/zzzzzzzz/contacts'), api = await crm.call('GET', '/w/zzzzzzzz/api/me')
    expect([page.status, page.text]).toEqual([404, expect.stringContaining('There is no workspace at this address')])
    expect([api.status, api.json.code]).toEqual([404, 'not_found'])
    expect((await crm.call('GET', '/w/zzzzzzzz/api/host/state', undefined, { authorization: 'Bearer nobody', 'x-homou-workspace': 'zzzzzzzz' })).status).toBe(404)
    expect((await crm.call('GET', '/api/host/state', undefined, { authorization: 'Bearer nobody', 'x-homou-workspace': 'zzzzzzzz' })).status).toBe(401)
    expect((await hostAsk(crm, 'not-an-id')('GET', 'state')).status).toBe(404)
    const { asked } = await count(''), many = Array.from({ length: 60 }, (_, i) => `made${1000 + i}`), from = Date.now()
    expect(new Set((await Promise.all(many.map(id => crm.call('GET', `/w/${id}/`)))).map(r => r.status))).toEqual(new Set([404]))
    expect(Date.now() - from).toBeLessThan(6_000)
    expect((await count('')).asked - asked).toBeLessThanOrEqual(2)
    expect(objects()).toBe(1)
  }, 30_000)

  it('refuses another one on the free plan, and says what to do', async () => {
    await go({ bindings: { CRM_PLAN: 'free' } })
    expect(await me('POST', '/workspaces', { name: 'Too many' })).toMatchObject({ status: 409, json: { code: 'no_room', error: expect.stringContaining('$5 a month') } })
    expect([objects(), await ids()]).toEqual([1, ['']])
    await go()
  }, 60_000)

  it('adds one from the menu, empty and open at once, with the login, the clock and the address of the first', async () => {
    const made = await me('POST', '/workspaces', { name: 'Harbor Cafe' })
    expect([made.status, made.json]).toEqual([200, { id: expect.stringMatching(/^[a-z0-9]{8}$/) }])
    third = made.json.id
    expect((await crm.call('GET', `/w/${third}/`)).text).toContain('data-door="team"')
    expect((await crm.call('GET', `/w/${third}/api/contacts`)).status).toBe(401)
    expect([await total(third), await total(''), await ids()]).toEqual([0, 60, ['', third]])
    expect(await sql(third, `select value from settings where key = 'team_address'`)).toEqual([{ value: JSON.stringify(`${crm.base}/w/${third}`) }])
    expect((await state('')).workspaces).toEqual([third])
    expect((await me('POST', `/w/${third}/contacts`, { firstName: 'Ava', email: 'ava@client.test' })).status).toBe(200)
    expect([await total(third), await total('')]).toEqual([1, 60])
    expect(await crm.call('POST', `/w/${third}/api/contacts`, { firstName: 'Ben' }, { 'x-crm-in': '' })).toMatchObject({ status: 409, json: { code: 'other_workspace' } })
    expect((await crm.call('POST', `/w/${third}/api/inside/about`, { for: 'owner' }, { 'x-homou-inside': 'x'.repeat(43) })).status).toBe(404)
  }, 60_000)

  it('has two in one program, and each knows which one it is and what time it is there', async () => {
    await me('PATCH', `/w/${third}/account`, { timezone: 'Asia/Tokyo' })
    await go()
    const due = async (id: string) => (await me('POST', `${at(id)}/tasks`, { title: 'Water the plants', repeat: { every: 'day', n: 1 } })).json.dueAt as number
    const [a, b, a2] = [await due(''), await due(third), await due('')], time = (t: number, timeZone: string) => new Date(t).toLocaleTimeString('en-US', { timeZone })
    expect([time(a, 'America/Los_Angeles'), time(b, 'Asia/Tokyo'), a2 === a]).toEqual(['11:59:00 PM', '11:59:00 PM', true])
    const [first, second] = [await count(''), await count(third)]
    expect(second.isolate).toBe(first.isolate)
    for (const id of ['', third]) expect((await me('GET', `${at(id)}/workspaces`)).json.find((x: WorkspaceView) => x.here).id).toBe(id)
  }, 60_000)

  it('reads pages for two at once, and each gets its own', async () => {
    const page = (word: string) => `<!doctype html><html><head><title>${word}</title></head><body><main><h1>${word}</h1><p>${`Everything about ${word} is in here. `.repeat(4_000)}</p></main></body></html>`, words = ['chairs', 'boats']
    for (const word of words) { w.pages[`https://${word}.example.com/about`] = page(word); w.pages[`https://${word}.example.com/robots.txt`] = 'User-agent: *' }
    const read = async (id: string, word: string) => {
      const { json } = await me('POST', `${at(id)}/knowledge`, { kind: 'link', config: { url: `https://${word}.example.com/about` } })
      await expect.poll(async () => (await sql(id, `select status from knowledge where id = '${json.id}'`))[0]?.status, { timeout: 30_000, interval: 100 }).toBe('ready')
      return (await sql(id, `select title from knowledge where id = '${json.id}' union all select distinct substr(text, instr(text, 'about '), 12) from knowledge_chunks where source_id = '${json.id}' and text like '%about %'`)).map((r: { title: string }) => r.title).join(' ')
    }
    const [first, second] = await Promise.all([read('', 'chairs'), read(third, 'boats')])
    expect([first, second].map(text => words.filter(word => text.includes(word)))).toEqual([['chairs'], ['boats']])
  }, 60_000)

  it('is still the same one when its alarm brings it back and nobody named it', async () => {
    const before = (await count(third)).since
    await crm.call('POST', `/w/${third}/__end`).catch(() => {})
    await sleep(35_000)
    const now = await count(third)
    expect(now.since).toBeGreaterThan(before)
    expect(now.since).toBeLessThan(Date.now() - 1_000)
    expect((await me('GET', `/w/${third}/workspaces`)).json.find((x: WorkspaceView) => x.here).id).toBe(third)
  }, 60_000)

  it('is visited by the schedule like the first', async () => {
    await crm.call('POST', `/w/${third}/__lost`).catch(() => {})
    await sleep(1_500)
    await cron()
    const woken = Date.now()
    await sleep(1_500)
    expect((await count(third)).since).toBeLessThanOrEqual(woken)
    expect((await crm.call('GET', `/w/${third}/__alarm`)).json).toBeGreaterThan(woken)
  }, 30_000)

  it('takes one away again that was cut off while it was made', async () => {
    await hostAsk(crm, B)('POST', 'new', { address: crm.base })
    await sql('', `update host_state set value = json_insert(value, '$.workspaces[#]', json('{"id":"${B}","made":false}')) where key = 'note'`)
    expect(await phases(B)).toEqual(['working'])
    await go()
    await expect.poll(async () => (await sql('', `select json_extract(value, '$.workspaces') w from host_state where key = 'note'`))[0].w, { timeout: 20_000 }).toBe(JSON.stringify([{ id: third, made: true }]))
    expect(await phases(B)).toEqual(['empty'])
    expect((await crm.call('GET', `/w/${B}/`)).status).toBe(404)
    expect(await ids()).toEqual(['', third])
  }, 60_000)

  it('tells all of them of another address, and the old one leads there', async () => {
    for (const id of ['', third]) expect((await hostAsk(crm, id)('POST', 'address', { address: 'https://crm.example.com' })).status).toBe(200)
    expect(await sql(third, `select value from settings where key = 'team_address'`)).toEqual([{ value: `"https://crm.example.com/w/${third}"` }])
    const old = await crm.flare.dispatchFetch(`${crm.base}/w/${third}/contacts?x=1`, { redirect: 'manual' })
    expect([old.status, old.headers.get('location')]).toEqual([307, `https://crm.example.com/w/${third}/contacts?x=1`])
    for (const id of ['', third]) await hostAsk(crm, id)('POST', 'address', { address: crm.base })
    expect(await total(third)).toBe(1)
  }, 30_000)

  it('stays closed as long as the first is closed, and goes on with it when the owner says so', async () => {
    await go({ built: await later(3_000) })
    const all = ['', third], paused = async () => { for (const id of all) await hostAsk(crm, id)('POST', 'pause', {}); await expect.poll(() => phases(...all), { timeout: 60_000 }).toEqual(['paused', 'paused']) }
    await paused()
    expect((await me('GET', `/w/${third}/me`)).status).toBe(503)
    await sleep(3_500)
    expect((await crm.call('GET', `/w/${third}/`)).status).toBe(200)
    expect(await phases(...all)).toEqual(['paused', 'paused'])
    expect((await me('POST', `/w/${third}/host/go-on`, {})).status).toBe(200)
    await expect.poll(() => phases(...all), { timeout: 20_000 }).toEqual(['working', 'working'])

    await paused()
    await sleep(3_500)
    expect((await me('POST', '/host/go-on', {})).status).toBe(200)
    await expect.poll(() => phases(...all), { timeout: 20_000 }).toEqual(['working', 'working'])

    await paused()
    const { since } = await state('')
    await hostAsk(crm)('POST', 'pause', { give: 'home', since })
    await sleep(3_500)
    expect((await me('POST', `/w/${third}/host/go-on`, {})).status).toBe(409)
    expect(await phases(...all)).toEqual(['given', 'paused'])
  }, 180_000)
})

const screens = path.resolve(import.meta.dirname, '../dist/index.html'), built = fs.existsSync(screens) && fs.readFileSync(screens, 'utf8').includes('/assets/')

const CAN: Record<HostKey, boolean> = { cloudflare: here && built, vercel: built && process.platform !== 'win32' }

describe.each(['cloudflare', 'vercel'] as const)('the whole way with three workspaces at %s', host => void describe.skipIf(!CAN[host])('there, at work, and back', () => {
  const film = Buffer.from(Array.from({ length: 3_500_000 }, (_, i) => (i * 13) % 251)), ids: string[] = ['']
  let w: WholeWorld, olive: ReturnType<WholeWorld['browser']>, dir = '', address = '', filmId = ''
  const at = (id: string, to = '') => `${id && `/w/${id}`}/api${to}`, file = (id: string) => path.join(dir, 'data', id && `workspaces/${id}`, 'crm.db')
  const home = async (id: string, method: string, to: string, body?: unknown) => { const res = await fetch(`http://localhost:${w.port}${at(id, to)}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), json = await res.json(); if (!res.ok) throw new Error(`${method} ${to} ${res.status} ${JSON.stringify(json)}`); return json }
  const there = async (id: string, method: string, to: string, body?: unknown) => { const { status, body: said } = await olive.go(method, at(id, to), body); if (status >= 300) throw new Error(`${method} ${at(id, to)} ${status} ${JSON.stringify(said)}`); return said }
  const totals = (ask: typeof home) => Promise.all(ids.map(async id => (await ask(id, 'GET', '/contacts?limit=1')).total as number))
  const objects = () => (host === 'vercel' ? fs.readdirSync(path.join(w.vercel.box(w.vercel.history.at(-1)!).dir, 'workspaces')).length + 1 : fs.readdirSync(path.join(dir, 'object'), { recursive: true, encoding: 'utf8' }).filter(f => /[\da-f]{64}\.sqlite$/.test(f)).length)
  const rows = (id: string) => { const db = new Database(file(id), { readonly: true }); try { return Object.fromEntries(['contacts', 'conversations', 'messages', 'opportunities', 'tasks', 'files', 'notes', 'pipelines', 'stages', 'tags'].map(t => [t, db.prepare(`select * from ${t} order by id`).all()])) } finally { db.close() } }
  const inStep = (ask: typeof home) => w.wait(async () => (await Promise.all(ids.map(id => ask(id, 'GET', '/supabase/status')))).every(s => { if (s.problem) throw new Error(s.problem.message); return s.phase === 'live' && !s.waiting && !s.update }), 'Supabase is in step')
  const kept = async (name: string) => Promise.all(ids.map(async id => (await w.supabase.byHand(w.project, `select count(*)::int n from crm${id && `_${id}`}.contacts where first_name = '${name}'`))[0].n as number))
  const before: Record<string, ReturnType<typeof rows>> = {}
  let people: number[]

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), `crm-whole-several-${host}-`))
    w = await wholeWorld(dir, host, { people: 60, texts: 0, big: 1_200_000 })
    await w.start()
    await w.ask('POST', '/cloud/connect', { token: w.cloudToken })
    await w.wait(async () => { const s = await w.ask('GET', '/cloud/status'); return s.connected && !s.starting && !s.problem }, 'the booking page')
    await w.lock()
    for (const [name, zone] of [['Harbor Cafe', 'Europe/Berlin'], ['Third', 'Asia/Tokyo']]) {
      const { id } = await home('', 'POST', '/workspaces', { name })
      ids.push(id)
      await home(id, 'PATCH', '/account', { timezone: zone })
      for (let i = 0; i < ids.length * 4; i++) await home(id, 'POST', '/contacts', { firstName: `${name} ${i}` })
    }
    filmId = (await (await fetch(`http://localhost:${w.port}${at(ids[1], '/files?name=film.mp4')}`, { method: 'POST', headers: { 'x-crm': '1' }, body: film })).json() as { id: string }).id
    await w.ask('POST', '/supabase/connect', { token: w.supabase.addToken(), ref: w.project.ref })
    await inStep(home)
    if (host === 'vercel') await w.ask('POST', '/host/vercel', { token: 'vcp_goodtokengoodtoken1234' })
    for (const id of ids) before[id] = rows(id)
    people = await totals(home)
    expect(people.slice(1)).toEqual([8, 12])
  }, 240_000)
  afterAll(async () => { await w?.end(); fs.rmSync(dir, { recursive: true, force: true }) })

  it('goes, and stops at the free plan of Cloudflare before anything moves', async () => {
    expect((await w.ask('GET', '/host/before?host=cloudflare')).notes).toContainEqual({ key: 'several', text: expect.stringContaining('$5 a month') })
    expect((await w.ask('GET', '/host/before?host=vercel')).notes.filter((n: { stop?: boolean }) => n.stop)).toEqual([])
    await w.ask('POST', '/host/begin', { host })
    if (host === 'cloudflare') {
      await w.wait(async () => { const v = await w.view(); return !v.busy && v.problem }, 'it says why')
      expect(await w.view()).toMatchObject({ phase: 'making', problem: expect.stringMatching(/room for one workspace, and you have 3.*Workers Paid.*everything stays as it is/) })
      expect(await totals(home)).toEqual(people)
      w.hosting.plan = 'paid'
      await w.ask('POST', '/host/again', {})
    }
    await w.until('away')
    address = (await w.view()).address!
    expect(objects()).toBe(3)
  }, 300_000)

  it('opens each under an address of its own after one sign-in, with everything in it', async () => {
    olive = w.browser(address)
    await olive.signIn()
    expect((await there('', 'GET', '/workspaces')).map((x: WorkspaceView) => [x.id, x.name])).toEqual([['', 'Example Studio'], [ids[1], 'Harbor Cafe'], [ids[2], 'Third']])
    expect(await totals(there)).toEqual(people)
    expect(digest((await olive.go('GET', at(ids[1], `/files/${filmId}/content`))).bytes)).toBe(digest(film))
    for (const id of ids) expect((await olive.go('GET', `${id && `/w/${id}`}/`)).body).toContain('data-door="team"')
    const due = async (id: string) => (await there(id, 'POST', '/tasks', { title: 'Water the plants', repeat: { every: 'day', n: 1 } })).dueAt as number
    expect((await Promise.all(ids.map(due))).map((t, i) => new Date(t).toLocaleTimeString('en-US', { timeZone: ['America/Los_Angeles', 'Europe/Berlin', 'Asia/Tokyo'][i] }))).toEqual(Array(3).fill('11:59:00 PM'))
    const stranger = w.browser(address)
    expect((await stranger.go('GET', '/w/zzzzzzzz/contacts')).status).toBe(404)
    expect((await stranger.go('GET', at(ids[1], '/contacts'))).status).toBe(401)
    expect(objects()).toBe(3)
    for (const id of ids) await there(id, 'POST', '/contacts', { firstName: 'Made online' })
    expect(await there(ids[1], 'GET', '/host')).toMatchObject({ online: true, address: `${address}/w/${ids[1]}`, usage: null })
    expect((await fetch(`http://localhost:${w.port}/w/${ids[1]}/contacts`, { redirect: 'manual' })).headers.get('location')).toBe(`${address}/w/${ids[1]}/contacts`)
  }, 120_000)

  it('adds a fourth there', async () => {
    const { id } = await there(ids[2], 'POST', '/workspaces', { name: 'Born online' })
    ids.push(id)
    await there(id, 'POST', '/contacts', { firstName: 'Cleo' })
    expect(objects()).toBe(4)
    expect((await there(id, 'GET', '/workspaces')).map((x: WorkspaceView) => x.name)).toEqual(['Example Studio', 'Harbor Cafe', 'Third', 'Born online'])
  }, 60_000)

  it('looks things up in the signed-in sites of each, one line for each from the app at home', async () => {
    const accounts = Object.fromEntries(ids.map(id => [id, `account-${id || 'first'}-linkedin`])), jobs: string[] = [], app = new AbortController(), pages = '/leads/app/pages'
    const step = { id: 'ai_research_1', type: 'ai_research', config: { prompt: 'Look up {{contact.first_name}}', accounts: [] as string[] } }
    const begin = async (id: string) => {
      await olive.go('POST', at(id, '/ai/connect'), { mode: 'key', key: `sk-ant-${'madeupkey'.repeat(6)}` })
      await there(id, 'POST', '/accounts', { id: accounts[id], name: 'LinkedIn', url: 'https://www.linkedin.com' })
      const flow = await there(id, 'POST', '/workflows', { name: 'Look up', graph: { triggers: [{ id: 't_1', type: 'manual', config: {} }], steps: [{ ...step, config: { ...step.config, accounts: [accounts[id]] } }] } }), { rows: [person] } = await there(id, 'GET', '/contacts?limit=1')
      return { flow: flow.id as string, person: person.id as string }
    }
    const flows = Object.fromEntries(await Promise.all(ids.map(async id => [id, await begin(id)] as const)))
    const line = async (id: string) => { while (!app.signal.aborted) {
      const { job } = await (await fetch(`http://localhost:${w.port}/api${pages}${id && `?in=${id}`}`, { signal: app.signal })).json() as PageNews
      if (!job || job.do !== 'open') continue
      jobs.push(`${id} ${job.account.id}`)
      await home('', 'POST', `${pages}/${job.id}${id && `?in=${id}`}`, { url: job.url, title: 'Ava', text: `Ava, seen with ${job.account.id}`, links: [], signedOut: false })
    } }
    const { others } = await home('', 'GET', `${pages}?now`)
    expect(others).toEqual(ids.slice(1))
    await expect(home('', 'GET', `${pages}?in=zzzzzzzz`)).rejects.toThrow('404')
    await expect(home('', 'POST', `${pages}/one?in=zzzzzzzz`, { problem: 'none' })).rejects.toThrow('404')
    expect(objects()).toBe(4)
    for (const id of ['', ...others]) void line(id).catch(() => {})
    await sleep(1_000)
    const tried = await Promise.all(ids.map(id => there(id, 'POST', `/workflows/${flows[id].flow}/test`, { contactId: flows[id].person })))
    app.abort()
    ids.forEach((id, i) => expect([tried[i].status, tried[i].logs[0].detail]).toEqual(['completed', expect.stringContaining(`Ava, seen with ${accounts[id]}`)]))
    expect(jobs.toSorted()).toEqual(ids.map(id => `${id} ${accounts[id]}`).toSorted())
  }, 120_000)

  it('takes what is in Supabase when that is the answer, and nobody is signed out', async () => {
    await inStep(there)
    const was = await totals(there)
    if (host === 'vercel') return void expect((await olive.go('POST', '/api/supabase/disconnect')).body.code).toBe('in_use')
    await there('', 'POST', '/supabase/disconnect')
    await w.wait(async () => (await Promise.all(ids.map(id => there(id, 'GET', '/supabase/status')))).every(s => !s.project), 'all are disconnected')
    for (const id of ids) await there(id, 'POST', '/contacts', { firstName: 'Only here' })
    await there('', 'POST', '/supabase/connect', { token: w.supabase.addToken(), ref: w.project.ref, keep: 'theirs' })
    await inStep(there)
    expect([await totals(there), await kept('Only here')]).toEqual([was, [0, 0, 0, 0]])
  }, 120_000)

  it('leads all of them to a domain of their own', async () => {
    w.vercel.dns.add('crm.example.com')
    await w.ask('POST', '/host/domain', { name: 'crm.example.com' })
    await w.wait(async () => (await w.view()).domain?.works, 'the domain works')
    const old = await w.browser(address).go('GET', `/w/${ids[3]}/contacts`)
    expect([old.status, old.headers.get('location')]).toEqual([307, `https://crm.example.com/w/${ids[3]}/contacts`])
    olive = w.browser('https://crm.example.com')
    await olive.signIn()
    for (const id of ids) expect((await there(id, 'GET', '/host')).address).toBe(`https://crm.example.com${id && `/w/${id}`}`)
  }, 120_000)

  it('gets the next version in all of them, with everybody still signed in', async () => {
    const was = await totals(there)
    await w.kill('SIGTERM')
    await w.start(await laterVersion(path.join(dir, 'later'), '99.0.0'))
    await w.wait(async () => { const v = await w.view(); if (v.problem && !v.busy) throw new Error(v.problem); return v.phase === 'away' && !v.busy && v.onlineVersion === '99.0.0' }, 'the new version online', 240_000)
    await w.wait(async () => { expect(await totals(there)).toEqual(was); return true }, 'all of them are open again')
    expect((await w.view()).workspaces).toBe(4)
    for (const id of ids) await there(id, 'POST', '/contacts', { firstName: 'After the update' })
    await inStep(there)
    expect([await kept('Made online'), await kept('After the update')]).toEqual([[1, 1, 1, 0], [1, 1, 1, 1]])
  }, 400_000)

  it('deletes one there with all it had, but never the first, which everything runs through', async () => {
    const [, , third] = ids, had = await totals(there)
    expect((await there('', 'GET', '/workspaces/leaving')).stop.text).toContain('Bring it back to your computer first')
    expect(await olive.go('POST', at('', '/workspaces/delete'), { confirm: 'Example Studio' })).toMatchObject({ status: 409, body: { code: 'in_use' } })
    await there(third, 'POST', '/backups', {})
    expect(await there(third, 'POST', '/workspaces/delete', { confirm: 'Third' })).toEqual({ startsAgain: null, heir: null })
    ids.splice(2, 1); people.splice(2, 1); had.splice(2, 1)
    expect((await there('', 'GET', '/workspaces')).map((x: WorkspaceView) => x.name)).toEqual(['Example Studio', 'Harbor Cafe', 'Born online'])
    await w.wait(async () => (await olive.go('GET', `/w/${third}/contacts`)).status === 404, 'its address leads nowhere', 60_000)
    expect(await w.supabase.byHand(w.project, `select count(*)::int n from crm_${third}.contacts`)).toEqual([{ n: 0 }])
    if (host === 'vercel') await w.wait(() => [...w.supabase.others].every(([bucket, all]) => !bucket.endsWith(third) || !all.size), 'nothing of it is left in Supabase', 90_000)
    await there('', 'POST', '/supabase/sync', {})
    expect(await totals(there)).toEqual(had)
    expect((await there('', 'GET', '/workspaces')).map((x: WorkspaceView) => x.id)).toEqual(ids)
    expect(fs.existsSync(file(third))).toBe(true)
  }, 200_000)

  it('brings all of them home, the one from there too, with every row as it was', async () => {
    const was = await totals(there)
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    await w.wait(async () => { expect(await totals(home)).toEqual(was); return true }, 'all of them are open at home')
    expect(was).toEqual([...people.map(n => n + 2), 2])
    await w.wait(() => fs.readdirSync(path.join(dir, 'data/workspaces')).sort().join() === ids.slice(1).sort().join(), 'the deleted one is gone at home too')
    for (const id of ids.filter(id => before[id])) {
      const after = rows(id)
      for (const [t, list] of Object.entries(before[id])) expect((after[t] as { id: string; later?: null }[]).filter(r => (list as { id: string }[]).some(x => x.id === r.id)).map(({ later: _, ...r }) => r), `${id} ${t}`).toEqual(list)
      expect(after.tasks).toHaveLength(before[id].tasks.length + 1)
    }
    const back = await fetch(`http://localhost:${w.port}${at(ids[1], `/files/${filmId}/content`)}`)
    expect(digest(new Uint8Array(await back.arrayBuffer()))).toBe(digest(film))
    await w.wait(async () => { expect(await olive.go('GET', `/w/${ids[1]}/`)).toMatchObject({ status: 503, body: expect.stringContaining('not here any more') }); return true }, 'the page says so', 30_000)
    expect(await w.ask('POST', '/host/remove', {})).toMatchObject({ leftover: false })
    expect([w.hosting.scripts.size, w.vercel.projects.size, w.vercel.boxes.size, [...w.supabase.others].filter(([bucket, all]) => /crm-online/.test(bucket) && all.size)]).toEqual([0, 0, 0, []])
  }, 300_000)
}))
