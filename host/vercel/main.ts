import { setTimeout as sleep } from 'node:timers/promises'
import { same, WHICH } from '../../server/host/key.ts'
import { wantsData } from '../../server/host/page.ts'
import type { Reach } from '../../server/lib/inside.ts'
import { AGAIN, away, DONE, REPLACED, type News, type Order } from './between.ts'

/**
 * What runs at Vercel: the CRM in one small machine (a Sandbox) with an address of its own, started by the door (door/api/homou-door.js). The machine and its
 * disk may be gone at any moment, so keep.ts holds everything in the owner's Supabase. The program that is started looks after a second one, which is the CRM.
 */
const env = process.env, SECRET = env.HOMOU_DOOR ?? '', ADDRESS = new URL(env.HOMOU_ADDRESS!), ME = { box: env.HOMOU_BOX!, url: env.HOMOU_URL!, version: env.HOMOU_VERSION!, memory: Number(env.HOMOU_MEMORY), fromHome: env.HOMOU_FROM_HOME! }
const WORKSPACE = env.CRM_WORKSPACE ?? ''
if (env.HOMOU_CHILD) await run()
else await import('./front.ts')

async function run() {
  const [{ serve }, { gate }, { begin, end, Gone, inBackground, keepBackups, note, saved, stats, stillMine }, { trouble }] = await Promise.all([import('@hono/node-server'), import('./gate.ts'), import('./keep.ts'), import('./store.ts')])
  const real = globalThis.fetch, inner = { authorization: `Bearer ${SECRET}`, [WHICH]: WORKSPACE }, tell = (news: News) => { if (process.connected) process.send!(news) }
  const fail = (err: unknown): never => { console.error('[main]', err instanceof Gone ? 'another copy is the CRM now' : err); process.exit(err instanceof Gone ? REPLACED : 1) }
  process.on('unhandledRejection', err => { if (err instanceof Gone) fail(err); console.error('[unhandled]', err) })
  process.on('uncaughtException', err => { if (stopped) console.log('[late]', err.message); else fail(err) })

  // Whatever leaves waits for what was written before it, and asks once more whether this is still the CRM.
  gate(async () => {
    try {
      await saved()
      // An answer that is old by now, because this program stood still in between, is worth nothing. Nobody takes over within five seconds.
      for (let asked = 0; Date.now() - asked > 5_000;) { asked = Date.now(); await stillMine() }
    } catch (err) { fail(err) }
  })

  type Crm = { fetch(request: Request, env?: object): Response | Promise<Response>; stop(): Promise<void>; needed(): boolean; workspaces(): string[] }
  const opened = Promise.withResolvers<void>()
  let crm: Crm | null = null, opening: Promise<Crm> | null = null, stopped = false, leaving: Promise<void> | null = null, go = () => {}
  const within = <T,>(job: Promise<T>, ms: number) => Promise.race([job.then(() => true), sleep(ms, false, { ref: false })])

  /** Stops, saves the last word and lets somebody else be the CRM. */
  const leave = () => (leaving ??= (async () => {
    if (!opening) return
    await (await opening).stop()
    stopped = true
    tell({ stopped: true })
    await end()
    console.log('[main] has stopped', JSON.stringify(stats))
  })().catch(fail))
  const restart = () => void leave().then(() => process.exit(!WORKSPACE || crm?.needed() ? AGAIN : DONE))

  async function inside(request: Request, url: URL): Promise<Response> {
    const what = `${request.method} ${url.pathname.slice('/_homou/'.length).split('/')[0]}`
    if (what === 'GET alive') return Response.json({ by: note().by, epoch: note().epoch, version: ME.version, box: ME.box, open: !!crm && !leaving, needed: crm ? crm.needed() : null, trouble: trouble.now, workspaces: crm?.workspaces() ?? null, ...stats })
    if (what === 'GET mine') { await stillMine(); return Response.json({ mine: true }) }
    return new Response(null, { status: 404 })
  }
  const notSaved = () => Response.json({ error: `${trouble.now ?? 'Supabase does not answer.'} What you just did is not saved yet. The CRM keeps trying.`, code: 'not_saved' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  async function answer(request: Request, bindings: object): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/_homou/')) return SECRET.length > 20 && same(request.headers.get('authorization') ?? '', inner.authorization) ? inside(request, url) : new Response(null, { status: 404 })
    const data = wantsData(url.pathname, request.headers.get('accept'))
    if (!await within(opened.promise, 55_000)) return away(data, trouble.now)
    if (stopped) return away(data)
    const res = await crm!.fetch(new Request(`${ADDRESS.protocol}//${url.host}${url.pathname}${url.search}`, { method: request.method, headers: request.headers, body: request.body, signal: request.signal, duplex: 'half' } as RequestInit), bindings)
    if (request.method === 'GET' || request.method === 'HEAD') return res
    // Files of a copy that is coming in arrive in many pieces, and are counted at its end.
    const part = /^\d+$/.test(request.headers.get('x-part') ?? '')
    if (!await within(saved(!part), 25_000)) return notSaved()
    if (!res.body || !/event-stream/.test(res.headers.get('content-type') ?? '')) return res
    // An answer that is still being written tells of things that were just done.
    return new Response(res.body.pipeThrough(new TransformStream({ transform: async (chunk, out) => { await saved(); out.enqueue(chunk) } })), res)
  }
  serve({ port: 0, hostname: '127.0.0.1', fetch: (request, bindings) => answer(request, bindings).catch(err => { if (err instanceof Gone) fail(err); console.error('[main]', err); return away(true, 'Something went wrong. Try again in a moment.') }) }, ({ port }) => tell({ port }))
  process.on('message', (order: Order) => { if (order.go) go(); if (order.leave) void leave().then(() => process.exit(DONE)) })
  process.on('disconnect', () => void leave().then(() => process.exit(DONE)))

  const ask = (url: string, to: string, init: RequestInit, ms: number) => real(`${url}/_homou/${to}`, { ...init, headers: { ...inner, 'content-type': 'application/json' }, signal: AbortSignal.timeout(ms) })
  const alive = (url: string) => ask(url, 'alive', {}, 4_000).then(r => r.ok, () => false)
  await begin(ME, {
    // From a machine that does not answer, one try is enough.
    file: async url => { let there = await alive(url); return async name => { if (!there) return null; try { const res = await ask(url, `file/${encodeURIComponent(name)}`, {}, 30_000); return res.ok ? Buffer.from(await res.arrayBuffer()) : null } catch { there = false; return null } } },
    leave: url => new Promise<void>(done => { go = done; tell({ before: url }) }),
  }).catch(async err => {
    // Long enough for the owner's computer to read why.
    if (!(err instanceof Gone)) { trouble.now = (err as Error).message; await sleep(20_000) }
    fail(err)
  })

  const { online } = await import('../../server/host/online.ts')
  const reach: Reach = (id, request) => { const { host, pathname } = new URL(request.url); request.headers.set('x-homou-host', host); return fetch(new Request(`${env.HOMOU_LINE}/${id || 'first'}${pathname}`, request)) }
  opening = online({
    restart, reach, unsaved: () => trouble.now, prepare: async id => (await import('../../server/services/sync.ts')).makeRoom(id),
  })
  crm = await opening
  // What the start itself changed, such as an update of the data, is up before anybody sees it.
  await saved().catch(fail)
  inBackground()
  opened.resolve()
  tell({ open: crm.workspaces() })
  console.log(`[main] open, version ${ME.version}`)
  void keepBackups().catch(err => console.error('[backups]', err))
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, restart)
}
