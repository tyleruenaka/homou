import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { json } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { addressedTo, isWorkspaceId } from '../../shared/workspaces.ts'
import { isData, pass, passedOn, send } from '../../server/host/front.ts'
import { hasKey, same, WHICH } from '../../server/host/key.ts'
import { isKnown, known } from '../../server/host/known.ts'
import { nowhere } from '../../server/host/page.ts'
import { AGAIN, away, DONE, REPLACED, type Alive, type News, type Order } from './between.ts'

const { env } = process, SECRET = env.HOMOU_DOOR ?? '', ADDRESS = new URL(env.HOMOU_ADDRESS!)
const HOLD = 55_000, PATIENCE = 60_000, LONG = 60_000, SOON = 10_000, MOMENT = 1_000
const isSecret = (said: string | undefined) => SECRET.length > 20 && same(said ?? '', SECRET)
const within = <T>(job: Promise<T>, ms = HOLD): Promise<T | null> => Promise.race([job, sleep(ms, null, { ref: false })])

type Room = { id: string; child: ChildProcess | null; at: number | null; port: PromiseWithResolvers<number>; stage: 'begins' | 'warm' | 'open'; falls: number; mute: number; down: number; stopped: number }
const rooms = new Map<string, Room>(), folderOf = (id: string) => path.join(env.CRM_DATA_DIR!, id && `workspaces/${id}`), opened = Promise.withResolvers<true>(), handed = new Set<ServerResponse>()
let next: string | null = null, leaving: Promise<void> | null = null, left = 0

function open(id: string): Room {
  const there = rooms.get(id), room: Room = there ?? { id, child: null, at: null, port: Promise.withResolvers(), stage: 'begins', falls: 0, mute: 0, down: Date.now(), stopped: 0 }
  if (!there) { rooms.set(id, room); start(room) }
  return room
}
function start(room: Room) {
  if (leaving) return
  room.stopped = 0
  const { id } = room, since = Date.now()
  const child = room.child = spawn(process.execPath, [...(id ? ['--optimize-for-size'] : []), path.join(import.meta.dirname, 'main.ts')], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...env, HOMOU_CHILD: '1', HOMOU_LINE: line, CRM_WORKSPACE: id, CRM_DATA_DIR: folderOf(id) } })
  const tell = (order: Order) => { if (child.connected) child.send(order) }
  child.on('message', ({ port, before, open: ids, stopped }: News) => {
    if (stopped) room.stopped = Date.now()
    if (port) { room.at = port; room.port.resolve(port) }
    if (before) { room.stage = 'warm'; void mayTake(before).then(() => { room.down = Date.now(); if (!leaving) tell({ go: true }) }) }
    if (!ids) return
    room.stage = 'open'
    for (const id of ids) { known.add(id); open(id) }
    if (!id) opened.resolve(true)
  })
  const over = (code: number | null) => {
    Object.assign(room, { child: null, stage: 'begins', mute: 0, ...(room.stage === 'open' && { down: Date.now() }) })
    if (room.at) Object.assign(room, { at: null, port: Promise.withResolvers() })
    if (leaving) return
    if (code === REPLACED && !id) return void leave().then(() => { if (!next) process.exit(0) })
    if (code === DONE && id) { known.delete(id); return void rooms.delete(id) }
    room.falls = code === AGAIN || Date.now() - since > LONG ? 0 : room.falls + 1
    setTimeout(() => start(room), room.falls && Math.min(30_000, 500 * 2 ** room.falls))
  }
  child.on('exit', over)
  child.on('error', err => { console.error('[front]', err); if (!child.pid) over(1) })
}
const leave = () => (leaving ??= (async () => {
  for (const from = Date.now(); Date.now() - from < MOMENT && [...handed].some(res => !res.headersSent); await sleep(10));
  const all = [...rooms.values()].filter(r => r.child)
  for (const { child } of all) if (child!.connected) child!.send({ leave: true } satisfies Order)
  for (; all.some(r => r.child); await sleep(50)) for (const { child, stopped } of all) if (child && stopped && Date.now() - stopped > PATIENCE && all.some(r => r.stopped && !r.child)) child.kill('SIGKILL')
  left = Date.now()
  console.log('[front] all have stopped')
})())

const ask = (url: string, to: string, init: RequestInit = {}, ms = 4_000) => fetch(`${url}/_homou/${to}`, { ...init, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(ms) })
const aliveAt = (url: string, ms?: number) => ask(url, 'alive', {}, ms).then(async r => (r.ok ? await r.json() as Alive : null), () => null)
const look = async ({ at }: Room, ms = 3_000) => (at ? aliveAt(`http://127.0.0.1:${at}`, ms) : null)
const isStillIt = async ({ at }: Room) => !!at && ask(`http://127.0.0.1:${at}`, 'mine', {}, 10_000).then(r => r.ok, () => false)

const gone = new Map<string, Promise<void>>()
async function mayTake(url: string) {
  const first = rooms.get('')!, since = Date.now()
  if (first.stage === 'warm') for (const id of (await aliveAt(url))?.workspaces ?? []) open(id)
  while (!leaving && Date.now() - since < PATIENCE && [...rooms.values()].some(r => r.child && r.stage === 'begins')) await sleep(100)
  while (!leaving && first.stage !== 'warm' && !(first.stage === 'open' && await isStillIt(first))) await sleep(500)
  if (leaving) return
  if (!gone.has(url)) gone.set(url, hasLeft(url))
  await gone.get(url)
}
async function hasLeft(url: string) {
  const say = () => ask(url, 'leave', { method: 'POST', body: JSON.stringify({ url: env.HOMOU_URL }) }, 240_000).then(r => r.ok, () => false)
  for (let asked = say(), missed = 0; ;) {
    const done = await Promise.race([asked, sleep(2_000, null)])
    if (done) return
    if (await aliveAt(url)) missed = 0; else if (++missed >= 3) break
    if (done === false) { await sleep(2_000); asked = say() }
  }
  console.log('[front] the one before does not answer')
  setTimeout(() => gone.delete(url), PATIENCE).unref()
}

const without = (raw: string[], names: RegExp) => raw.filter((_, i) => !names.test(raw[i - (i % 2)]))
const said = (req: IncomingMessage, name: string) => req.headers[name] as string | undefined
function fromOutside(req: IncomingMessage, id: string | null) {
  const door = isSecret(said(req, 'x-homou-door')), ip = door ? said(req, 'x-homou-ip') : said(req, 'x-forwarded-for')?.split(',').at(-1)?.trim()
  return [...without(passedOn(req.rawHeaders), /^(host|forwarded|x-real-ip|x-(homou|forwarded|vercel)-.*)$/i), 'host', (door && said(req, 'x-homou-host')) || ADDRESS.host, ...(ip ? ['x-homou-ip', ip] : []), ...(id ? [WHICH, id] : [])]
}
async function isUp(room: Room) {
  while (room.stage !== 'open' && !leaving && Date.now() - room.down < SOON) await sleep(100)
  return room.stage === 'open'
}
async function bring(req: IncomingMessage, res: ServerResponse, id: string, to: string, headers: string[]) {
  const port = leaving && !rooms.get(id)?.child ? null : open(id).at ?? await within(open(id).port.promise)
  if (!port) return send(res, away(isData(req)))
  if (res.destroyed) return
  handed.add(res)
  res.on('close', () => handed.delete(res))
  pass(req, res, { host: '127.0.0.1', port, path: to }, headers)
}
async function passOn(req: IncomingMessage, res: ServerResponse) {
  const { protocol, hostname, port, host } = new URL(next!)
  for (const since = Date.now(); Date.now() - since < PATIENCE && !res.destroyed; await sleep(300)) if (await aliveAt(next!, 3_000)) return pass(req, res, { protocol, host: hostname, port, path: req.url }, [...without(passedOn(req.rawHeaders), /^host$/i), 'host', host])
  await send(res, away(isData(req)))
}
async function machine(req: IncomingMessage, res: ServerResponse) {
  const [, what] = req.url!.split('/_homou/'), [name, file = ''] = what.split('/'), id = said(req, WHICH) ?? ''
  if (!isSecret(said(req, 'authorization')?.slice(7)) || (id && !isWorkspaceId(id))) return send(res, new Response(null, { status: 404, headers: { 'x-homou': '1' } }))
  if (`${req.method} ${name}` === 'GET alive') {
    const all = await Promise.all([...rooms.values()].map(async room => ({ room, says: await look(room) }))), [{ says: first }] = all, needs = all.map(({ says }) => says?.needed ?? null)
    if (next ? all.some(({ room, says }) => room.child && !says) : !first) return send(res, away(true))
    return send(res, Response.json({ box: env.HOMOU_BOX, version: env.HOMOU_VERSION, ...first, open: !leaving && !!first?.open, needed: needs.includes(true) || (needs.includes(null) ? null : false), workspaces: [...rooms.keys()].filter(Boolean), left: left && Date.now() - left }))
  }
  if (`${req.method} ${name}` === 'POST leave') {
    next = (await json(req) as { url: string }).url
    await leave()
    return send(res, Response.json({ left: true }))
  }
  const from = path.join(folderOf(id), 'files', path.basename(decodeURIComponent(file)))
  if (`${req.method} ${name}` !== 'GET file' || !file || !fs.existsSync(from)) return send(res, new Response(null, { status: 404 }))
  fs.createReadStream(from).on('error', () => res.destroy()).pipe(res)
}
async function visit(req: IncomingMessage, res: ServerResponse) {
  const address = req.url!
  if (address.startsWith('/_homou/')) return machine(req, res)
  if (leaving) return await within(leaving.then(() => true)) && next ? passOn(req, res) : send(res, away(isData(req)))
  const key = address.startsWith('/api/host/') && hasKey(said(req, 'authorization'), env.CRM_HOST_KEY ?? ''), { id, path: to } = key ? { id: said(req, WHICH) ?? '', path: address } : addressedTo(address)
  if (id && !(key ? isWorkspaceId(id) : await isThere(id))) return send(res, nowhere(isData(req)))
  if (id && !isData(req) && !await isUp(open(id))) return send(res, away(false))
  return bring(req, res, id, to, fromOutside(req, key ? id : null))
}
async function isThere(id: string) {
  if (!known.has(id) && !await within(opened.promise)) throw new Error('It does not open')
  return isKnown(id, async () => { const all = (await look(rooms.get('')!))?.workspaces; if (!all) throw new Error('The first one does not answer'); return all })
}
async function beside(req: IncomingMessage, res: ServerResponse) {
  const [, to, address] = /^\/(first|[a-z0-9]{8})(\/api\/(?:inside|host)\/.+)$/.exec(req.url!) ?? []
  if (!to) return send(res, nowhere(true))
  const id = to === 'first' ? '' : to
  if (address.startsWith('/api/inside/') && (!id || known.has(id)) && !await isUp(open(id))) return send(res, away(true))
  return bring(req, res, id, address, [...without(passedOn(req.rawHeaders), /^(host|x-homou-host)$/i), 'host', said(req, 'x-homou-host') ?? ''])
}
const listen = (job: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>, port: number, host: string) => new Promise<string>(done => {
  const server = http.createServer((req, res) => void job(req, res).catch(err => { console.error('[front]', err); void send(res, away(isData(req))) }))
  server.on('error', err => { console.error('[front]', err); process.exit(1) }).listen(port, host, () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
})

async function listenTo(room: Room) {
  if (!room.id || room.stage !== 'open') return
  room.mute = await look(room, 5_000) ? 0 : room.mute + 1
  if (room.mute >= 3) room.child?.kill('SIGKILL')
}

process.on('uncaughtException', err => console.error('[front]', err))
setInterval(() => { for (const room of rooms.values()) void listenTo(room) }, 10_000)
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, () => void leave().then(() => process.exit(0)))
const line = await listen(beside, 0, '127.0.0.1')
open('')
await listen(visit, Number(env.HOMOU_PORT ?? 3000), env.HOMOU_LISTEN ?? '0.0.0.0')
