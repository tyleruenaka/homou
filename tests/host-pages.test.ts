import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { PageNews } from '../shared/accounts.ts'
import { makeWorld, programAt, type World } from './host-world.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-pages-'))
let w: World | undefined
afterEach(async () => { await w?.end(); w = undefined }, 60_000)
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

it('passes pages from the online CRM on to the app at the computer it came from, and never keeps it from stopping', async () => {
  const program = programAt(path.join(dir, 'program'), '1.0.0'), found = path.join(dir, 'answer.json'), LINKED = { id: 'account-linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com/' }, url = `${LINKED.url}in/ava`
  fs.appendFileSync(path.join(program, 'server/services/pages.ts'), `
if (process.env.CRM_HOST) { const { writeFileSync } = await import('node:fs'), look = setInterval(() => { if (polls && listAccounts()[0].name === 'Ask now') { clearInterval(look); void askPage({ run: 'one', account: ${JSON.stringify(LINKED)}, do: 'open', url: '${url}' }, new AbortController().signal).then(a => writeFileSync(${JSON.stringify(found)}, JSON.stringify(a))) } }, 50) }`)
  w = await makeWorld(path.join(dir, 'world'), { people: 5, texts: 0 }, { program, env: { QUIET: '5000' } })
  const at = '/leads/app/pages', poll = () => w!.ask<PageNews>('GET', at)
  await w.start()
  await w.lock()
  expect((await w.ask('POST', '/accounts', LINKED)).status).toBe(200)
  await w.begin()
  await w.until('away')
  const olive = await w.visitor(true), first = poll()
  expect((await olive('GET', '/api/accounts')).body).toMatchObject([LINKED])
  expect((await olive('GET', `/api${at}`)).status).toBe(403)
  expect((await olive('GET', '/api/host/pages')).status).toBeGreaterThanOrEqual(400)
  expect((await fetch(`${w.address}/api/host/pages`, { headers: { authorization: `Bearer ${'x'.repeat(43)}` } })).status).toBe(401)
  await olive('POST', '/api/accounts', { ...LINKED, name: 'Ask now' })
  const { status, body: { job, ...news } } = await first
  expect([status, news, job]).toEqual([200, { gone: [], some: true, others: [] }, { id: expect.any(String), run: 'one', account: LINKED, do: 'open', url }])
  const answer = { url, title: 'Ava', text: 'Owner', links: [], signedOut: false }
  expect(await w.ask('POST', `${at}/${job!.id}`, answer)).toEqual({ status: 200, body: { ok: true } })
  await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(found, 'utf8'))).toEqual(answer), 5_000)

  await w.company('wrong', { wrong: { down: 1 } })
  const asked = Date.now()
  expect(await poll()).toMatchObject({ status: 503, body: { code: 'away' } })
  expect(Date.now() - asked).toBeLessThan(2_000)

  const { env } = JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8')) as { env: Record<string, string> }
  const there = async (method: string, to: string) => await (await fetch(`${w!.address}/api/host/${to}`, { method, headers: { authorization: `Bearer ${env.CRM_HOST_KEY}` }, body: method === 'POST' ? '{}' : undefined })).json() as { phase: string }
  const open = poll(), stops = Date.now()
  await sleep(300)
  await there('POST', 'update')
  await vi.waitFor(async () => expect((await there('GET', 'state')).phase).toBe('paused'), { timeout: 20_000, interval: 100 })
  expect(Date.now() - stops).toBeLessThan(20_000)
  let refused = 0
  for (const from = Date.now(); Date.now() - from < 15_000; await sleep(200)) { const res = await poll(); if (res.status === 200) break; refused++; expect(res.body).toMatchObject({ code: 'away' }) }
  expect(refused).toBeGreaterThan(3)
  expect((await there('GET', 'state')).phase).toBe('working')
  await w.ask('POST', '/host/back', {})
  await w.until('here')
  await open
  expect((await w.ask('GET', '/accounts')).body).toMatchObject([{ id: LINKED.id, name: 'Ask now' }])
}, 180_000)

it('hands pages of another workspace to the app at home, and each knows by itself whether the app is there', async () => {
  const program = programAt(path.join(dir, 'several'), '1.0.0'), at = '/leads/app/pages', said = (what: string, id: string) => { try { return JSON.parse(fs.readFileSync(path.join(dir, `${what}-${id}`), 'utf8')) } catch { return null } }
  fs.appendFileSync(path.join(program, 'server/services/pages.ts'), `
const { writeFileSync } = await import('node:fs'), say = (what, text) => writeFileSync(${JSON.stringify(dir + path.sep)} + what + '-' + WORKSPACE, JSON.stringify(text))
let asked = false, was = ''
setInterval(() => { if (was !== computer()) say('computer', was = computer()); const [account] = listAccounts(); if (asked || account?.name !== 'Ask now') return; asked = true; void askPage({ run: 'one', account: { id: account.id, url: account.url }, do: 'open', url: account.url + 'in/ava' }, new AbortController().signal).then(a => say('answer', a)) }, 50)`)
  w = await makeWorld(path.join(dir, 'home'), { people: 1, texts: 0 }, { program })
  await w.start()
  const id = await w.another('Bakery', { people: 1 }), account = (place: string) => ({ id: `account-${place || 'first'}-linkedin`, name: 'LinkedIn', url: 'https://www.linkedin.com/' }), app = new AbortController()
  const poll = async (more: string, signal?: AbortSignal) => { const res = await fetch(`http://localhost:${w!.port}/api${at}${more}`, { signal }); return { status: res.status, body: await res.json() as PageNews } }
  for (const place of ['', id]) expect((await w.ask('POST', '/accounts', account(place), place)).status).toBe(200)
  for (const [mine, other] of [['', id], [id, '']]) expect(await w.ask('POST', '/accounts', account(mine), other)).toMatchObject({ status: 400, body: { error: 'That account belongs to another workspace' } })
  expect(await poll('?now')).toEqual({ status: 200, body: { job: null, gone: [], some: true, others: [id] } })
  for (const nobody of ['zzzzzzzz', '../host']) expect([(await poll(`?in=${nobody}`)).status, (await w.ask('POST', `${at}/one?in=${nobody}`, { problem: 'none' })).status]).toEqual([404, 404])

  const first = poll('', app.signal).catch(() => null), other = poll(`?in=${id}`)
  await vi.waitFor(() => expect(said('computer', id)).toBe('here'), 5_000)
  await w.ask('POST', '/accounts', { ...account(id), name: 'Ask now' }, id)
  const { job, ...news } = (await other).body, answer = { url: `${account(id).url}in/ava`, title: 'Ava', text: 'Baker', links: [], signedOut: false }
  expect([news, job]).toEqual([{ gone: [], some: true }, { id: expect.any(String), run: 'one', account: { id: account(id).id, url: account(id).url }, do: 'open', url: answer.url }])
  await w.ask('POST', `${at}/${job!.id}`, { problem: 'the wrong place' })
  expect(await w.ask('POST', `${at}/${job!.id}?in=${id}`, answer)).toEqual({ status: 200, body: { ok: true } })
  await vi.waitFor(() => expect(said('answer', id)).toEqual(answer), 5_000)

  const gone = new AbortController(), last = poll(`?in=${id}`, gone.signal).catch(() => null)
  await sleep(500)
  gone.abort(); await last
  await vi.waitFor(() => expect(said('computer', id)).toBe('away'), { timeout: 20_000, interval: 100 })
  expect([said('computer', ''), said('answer', '')]).toEqual(['here', null])
  app.abort(); await first
}, 90_000)

it('gives Try it the long way in at Vercel, like everything AI writes', async () => {
  vi.stubEnv('HOMOU_DOOR', 'secret')
  vi.stubGlobal('fetch', async () => Response.json({ url: 'https://machine.example.com' }))
  const { default: door } = await import('../host/vercel/door/middleware.js' as string) as { default: (request: Request) => Promise<Response> }
  const to = async (method: string, at: string) => (await door(new Request(`https://crm.example.com${at}`, { method }))).headers.get('x-middleware-rewrite')
  const long = 'https://crm.example.com/api/homou-door?do=pass'
  expect([await to('POST', '/api/workflows/one/test'), await to('POST', '/w/bbbbbbbb/api/workflows/one/test'), await to('POST', '/api/ai/chat')]).toEqual([long, long, long])
  for (const [method, at] of [['GET', '/api/workflows/one/test'], ['POST', '/api/workflows/one/test-email'], ['POST', '/api/workflows/one/people'], ['GET', '/api/host/pages']]) expect(await to(method, at), at).toBe(`https://machine.example.com${at}`)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('goes on with the machine it knows at Vercel while Supabase does not answer', async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubEnv('HOMOU_DOOR', 'secret')
  let code = ''
  vi.stubGlobal('fetch', async () => (code ? Response.json({ code }, { status: 500 }) : Response.json({ url: 'https://machine.example.com' })))
  try {
    const { default: door } = await import('../host/vercel/door/middleware.js' as string) as { default: (request: Request) => Promise<Response> }
    const to = async () => { const res = await door(new Request('https://crm.example.com/api/me')); await sleep(0); vi.setSystemTime(Date.now() + 16_000); return res.headers.get('x-middleware-rewrite') ?? res.status }
    expect(await to()).toBe('https://machine.example.com/api/me')
    code = 'supabase'
    expect([await to(), await to()]).toEqual(['https://machine.example.com/api/me', 'https://machine.example.com/api/me'])
    code = 'door'
    expect(await to()).toBe(503)
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

it('starts no machine at Vercel when the CRM went home while the door was still asking', async () => {
  vi.stubEnv('HOMOU_DOOR', 'secret')
  vi.stubEnv('HOMOU_SUPABASE', '{"url":"https://supabase.example.com","key":"key"}')
  const asked: string[] = []
  let home = false
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.endsWith('/sync_online')) return Response.json({ n: 1, value: JSON.stringify({ epoch: 1, box: 'homou-1', url: 'https://machine.example.com', home }) })
    if (url.endsWith('/_homou/alive')) { home = true; return new Response(null, { status: 502 }) }
    return Response.json({ sandboxes: [] })
  })
  try {
    const { default: { fetch: door } } = await import('../host/vercel/door/api/homou-door.js' as string) as { default: { fetch: (request: Request) => Promise<Response> } }
    expect((await door(new Request('https://crm.example.com/api/homou-door?do=home', { method: 'POST', headers: { authorization: 'Bearer secret' } }))).status).toBe(503)
    expect(asked).toContain('GET /_homou/alive')
    expect(asked.filter(a => a.includes('/sandboxes'))).toEqual([])
  } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs() }
}, 20_000)
