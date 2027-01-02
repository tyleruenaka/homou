import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { parentPort } from 'node:worker_threads'
import { serve, type ServerType } from '@hono/node-server'
import { baseOf } from '../shared/workspaces.ts'
import { app } from './app.ts'
import { sqlite } from './db/index.ts'
import { seed } from './db/seed.ts'
import { front } from './host/front.ts'
import { goOn, shown } from './host/move.ts'
import * as threads from './host/threads.ts'
import { home, isAway, whenAwake } from './host/work.ts'
import { isHost, teamAddress } from './lib/address.ts'
import { finishPutBack } from './lib/backup.ts'
import { changed, eventsSettled, onTopics } from './lib/bus.ts'
import type { Door } from './lib/door.ts'
import { AppError } from './lib/errors.ts'
import { idBefore } from './lib/gone.ts'
import { inside, keeper, type Keeper } from './lib/inside.ts'
import { DOORS, PORT, TEAM_PORT, WORKSPACE } from './lib/paths.ts'
import { forgetLostSecrets } from './lib/settings.ts'
import { every, stopAll } from './lib/ticker.ts'
import { isHere, team } from './services/members.ts'
import { lastSync } from './services/sync.ts'
import { teamDoor } from './services/team.ts'
import { tellAddress } from './services/workspaces.ts'
import { goingOut, release, standStill, startWork } from './start.ts'

seed()
inside.reach = (workspace, request) => fetch(`http://127.0.0.1:${PORT}${baseOf(workspace)}${new URL(request.url).pathname}`, request)
function find(id: string, door: Door, address = '') {
  const { phase, others } = home()
  return !isAway() ? threads.find(id, door) ?? (id === idBefore() && address.startsWith('/w/') ? { to: '', id: '' } : null) : phase === 'away' ? { to: shown() } : others[id] ? { to: null } : null
}
/** Which door somebody came through is decided by the port and by nothing they send. */
const open = (door: Door, port: number, ready?: (at: AddressInfo) => void) => serve({
  fetch: (request, env) => app.fetch(request, { ...env, door }), port, hostname: '127.0.0.1',
  ...(!WORKSPACE && { createServer: ((options: object, mine: Parameters<typeof front>[0]) => createServer(options, front(mine, (id, req) => (isHost(door, req.headers.host) ? find(id, door, req.url) : null)))) as typeof createServer }),
}, ready)
const hasTeam = () => team().slice(1).some(isHere)
/** The team has a door of its own, and only while there is somebody besides the first person. */
let second: ServerType | null = null
function sayProblem(problem: string | null) { teamDoor.problem = problem; threads.sayDoorProblem(problem) }
function lookAfterTeamDoor() {
  if (WORKSPACE) return parentPort!.postMessage({ team: hasTeam() } satisfies threads.News)
  if (!hasTeam() && !threads.haveTeam()) { second?.close(); second = null; if (teamDoor.problem) sayProblem(null) }
  else if (!second) {
    const mine = second = open('team', TEAM_PORT, () => { if (teamDoor.problem) sayProblem(null) })
    // The CRM goes on without it, and says so under Settings, Team.
    mine.on('error', (err: NodeJS.ErrnoException) => { sayProblem(err.code === 'EADDRINUSE' ? `Something else on this computer uses port ${TEAM_PORT}, so teammates cannot sign in.` : err.message); if (second === mine) second = null })
  }
}
function begin() {
  whenAwake(() => {
    forgetLostSecrets()
    startWork()
    if (DOORS.includes('home') && DOORS.includes('team')) {
      onTopics(topics => { if (topics.includes('team')) lookAfterTeamDoor() })
      void every(60_000, 'door for the team', lookAfterTeamDoor, { everywhere: true })()
    }
  })
}
const make: Keeper['make'] = async (id, fill) => {
  if (home().phase !== 'here') throw new AppError('Your CRM is about to go online. Add the workspace once it is there.', { status: 409, code: 'moving' })
  await threads.make(id, fill)
}
const servers: ServerType[] = []
if (WORKSPACE) {
  const ports = Object.fromEntries(await Promise.all(DOORS.map(door => new Promise<[string, number]>(done => { servers.push(open(door as Door, 0, at => done([door, at.port]))) }))))
  begin()
  parentPort!.on('message', ({ stop, rest, doorProblem }: threads.Order) => { if (doorProblem !== undefined) teamDoor.problem = doorProblem; if (rest) { changed('moved'); void standStill().then(end) } else if (stop) void end() })
  parentPort!.postMessage({ ports } satisfies threads.News)
} else {
  // Only once the port is ours. Started a second time by mistake, it would take whatever the first one is sending right now for left over from a crash.
  const server = open(DOORS.includes('home') ? 'home' : 'team', PORT, () => {
    const wake = () => threads.openAll({ opened: id => void tellAddress([id]), team: lookAfterTeamDoor })
    Object.assign(keeper, { ids: threads.ids, make, remove: threads.remove, busy: threads.busy, rest: threads.rest, wake } satisfies Keeper)
    whenAwake(wake)
    begin()
    goOn()
    let address = teamAddress()
    onTopics(topics => { if (topics.includes('settings') && address !== (address = teamAddress())) void tellAddress() })
    console.log(`Homou is running at http://localhost:${PORT}`)
  })
  servers.push(server)
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. The CRM may already be running: http://localhost:${PORT}` : err)
    process.exit(1)
  })
}
process.on('unhandledRejection', err => console.error('[unhandled]', err))
let ending = false
async function end() {
  if (ending) return
  ending = true
  stopAll()
  for (const s of [...servers, second]) s?.close()
  const since = Date.now() - 60_000, sent = async () => { for (let i = 0; i < 100 && goingOut.get(since); i++) await sleep(200) }
  await Promise.all([threads.closeAll(), sent()])
  release()
  await Promise.race([eventsSettled().then(lastSync), new Promise(resolve => setTimeout(resolve, 2_000))])
  sqlite.close()
  finishPutBack()
  process.exit(0)
}
// Closing the Terminal window it runs in hangs up.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void end())
