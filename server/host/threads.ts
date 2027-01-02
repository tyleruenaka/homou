import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { isWorkspaceId } from '../../shared/workspaces.ts'
import type { Door } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { DOORS, PORT, TEAM_PORT } from '../lib/paths.ts'
import { masterKey } from '../lib/seal.ts'
import { patience } from '../start.ts'
import { starting } from './front.ts'
import { HALF, WORKSPACES } from './work.ts'

type Ports = Partial<Record<Door, number>>
export type News = { ports?: Ports; team?: boolean }
export type Order = { stop?: true; rest?: true; doorProblem?: string | null }
type Room = { worker: Worker | null; ports: Ports | null; open: PromiseWithResolvers<void>; shut: boolean; said: string; team: boolean; falls: number; made: boolean; leaving: boolean }

const SHUT = 78, PATIENCE = 10_000, LONG = 60_000, LATE = 25_000, GOODBYE = 1_000
const rooms = new Map<string, Room>()
const heard = { opened: (_id: string) => {}, team: () => {} }
let doorProblem: string | null = null

const why = (room: Room, door: Door = 'home') => new AppError(door === 'home' && room.said.trim() || 'The computer it runs on says why.', { status: 503, code: 'workspace_shut' })
const roomFor = (made: boolean): Room => ({ worker: null, ports: null, open: Promise.withResolvers(), shut: false, said: '', team: false, falls: 0, made, leaving: false })

function start(id: string, room: Room) {
  const since = Date.now()
  const worker = room.worker = new Worker(new URL('../index.ts', import.meta.url), { stderr: true, env: { ...process.env, CRM_WORKSPACE: id, CRM_DATA_DIR: path.join(WORKSPACES, id), CRM_MASTER_KEY: masterKey(), CRM_PORT: String(PORT), CRM_TEAM_PORT: String(TEAM_PORT), CRM_DOORS: DOORS.join() } })
  room.said = ''
  worker.stderr.on('data', text => { process.stderr.write(text); room.said = `${room.said}${text}`.slice(-2_000) })
  worker.on('error', err => console.error(`[workspace ${id}]`, err))
  worker.on('message', ({ ports, team }: News) => {
    if (ports) { room.ports = ports; worker.postMessage({ doorProblem } satisfies Order); room.open.resolve(); heard.opened(id) }
    if (team !== undefined && team !== room.team) { room.team = team; heard.team() }
  })
  worker.on('exit', code => {
    room.worker = null
    if (room.ports) { room.ports = null; room.open = Promise.withResolvers() }
    if (room.leaving) return
    if (code === SHUT) { room.shut = true; return void setImmediate(() => { room.open.promise.catch(() => {}); room.open.reject(why(room)) }) }
    room.falls = !code || Date.now() - since > LONG ? 0 : room.falls + 1
    setTimeout(() => { if (!room.leaving) start(id, room) }, code && Math.min(500 * 2 ** room.falls, 300_000))
  })
  return worker
}
const stop = (room: Room, order: Order = { stop: true }) => new Promise<void>(done => {
  room.leaving = true
  const { worker } = room, late = setTimeout(() => void worker?.terminate(), order.rest ? patience.message + LATE : LATE)
  const gone = () => { clearTimeout(late); done() }
  if (!worker) return gone()
  worker.once('exit', gone)
  worker.postMessage(order)
})

function takeAway(dir: string, maxRetries: number) {
  const inside = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name !== HALF) : []
  for (const name of [...inside, HALF, '']) fs.rmSync(path.join(dir, name), { recursive: true, force: true, maxRetries, retryDelay: 200 })
}

export function openAll(on: typeof heard) {
  Object.assign(heard, on)
  for (const id of fs.existsSync(WORKSPACES) ? fs.readdirSync(WORKSPACES).filter(isWorkspaceId).sort() : []) {
    const dir = path.join(WORKSPACES, id)
    if (rooms.has(id)) continue
    try {
      const inside = fs.readdirSync(dir)
      if (!inside.length || inside.includes(HALF)) { takeAway(dir, 3); continue }
    } catch (err) { console.error(`[workspace ${id}] It was never finished and could not be taken away.`, err); continue }
    const room = roomFor(true)
    rooms.set(id, room)
    start(id, room)
  }
}
export const closeAll = () => Promise.all([...rooms.values()].map(room => stop(room)))
export async function rest() {
  await Promise.all([...rooms.values()].map(room => stop(room, { rest: true })))
  rooms.clear()
}
export const busy = () => [...rooms.values()].some(r => !r.made)
export const ids = () => [...rooms].filter(([, r]) => r.made).map(([id]) => id)
export const haveTeam = () => [...rooms.values()].some(r => r.team)
export function sayDoorProblem(problem: string | null) {
  doorProblem = problem
  for (const { worker } of rooms.values()) worker?.postMessage({ doorProblem } satisfies Order)
}

export async function make(id: string, begin: () => Promise<unknown>) {
  const dir = path.join(WORKSPACES, id), room = roomFor(false)
  if (fs.existsSync(dir)) throw new AppError('This workspace is here already', { status: 409, code: 'exists' })
  rooms.set(id, room)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, HALF), '')
    const worker = start(id, room)
    await Promise.race([room.open.promise, new Promise((_, fail) => worker.once('exit', () => fail(new AppError('The new workspace did not start, so it was taken away again. Try once more.', { status: 500, code: 'not_made' })))), sleep(LONG, null, { ref: false }).then(() => { throw new AppError('The new workspace took too long to start, so it was taken away again. Try once more.', { status: 500, code: 'not_made' }) })])
    await begin()
    fs.rmSync(path.join(dir, HALF))
    room.made = true
  } catch (err) {
    room.leaving = true
    await room.worker?.terminate()
    rooms.delete(id)
    takeAway(dir, 10)
    throw err
  }
}

export async function remove(id: string) {
  const room = rooms.get(id), dir = path.join(WORKSPACES, id)
  if (!room) return
  rooms.delete(id)
  fs.writeFileSync(path.join(dir, HALF), '')
  await sleep(GOODBYE)
  await stop(room, { rest: true })
  takeAway(dir, 10)
  heard.team()
}

export function find(id: string, door: Door): Promise<number> | null {
  const room = rooms.get(id), port = () => { const at = room!.ports?.[door]; if (!at) throw starting(); return at }
  if (!room) return null
  if (room.shut) return Promise.reject(why(room, door))
  if (room.ports) return (async () => port())()
  return Promise.race([room.open.promise, sleep(PATIENCE, null, { ref: false })]).then(port, () => { throw why(room, door) })
}
