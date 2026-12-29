import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { UtilityProcess } from 'electron'

/**
 * Starts and stops the CRM itself, in a process of its own, so a page or a window can never take it down. The downloaded app has everything
 * inside and runs it with the node of the app. An app that is only the window of a CRM in a folder uses the computer's own node.
 */
export type Setup = { /** The folder of the CRM. */ root: string; port: number; /** Where the downloaded app keeps the data. A CRM in a folder has it there. */ data?: string; /** The node that built the app. */ node: string | null; /** The screens come from somewhere else, while someone works on them. */ dev: boolean; /** Where the app keeps its own notes. */ notes: string }
/** What went wrong, for the starting screen. `command` is for Terminal. */
export type Trouble = { title: string; text: string; command?: string; link?: { label: string; url: string }; log?: boolean; /** Another CRM runs on this computer already. */ other?: boolean; /** It can be closed from here. */ close?: boolean }

const run = promisify(execFile)
const OLDEST = 24
let child: ChildProcess | null = null, own: UtilityProcess | null = null
/** One the app started before it was forced to close. */
let adopted: number | null = null
let stopping = false
const logFile = (s: Setup) => path.join(s.notes, 'server.log'), noteFile = (s: Setup) => path.join(s.notes, 'server.json')

/** By number: the name can also lead to another program on this computer that has the same port. */
export const addressOf = (port: number) => `http://127.0.0.1:${port}`
/** The CRM that answers there, under its name of now or the one from before: "homou-crm", "open-crm". `pid` and `inApp` say which one, when there are two on this computer. */
export async function isUp(port: number): Promise<{ pid?: number; inApp?: boolean } | null> {
  try { const res = await fetch(`${addressOf(port)}/api/health`, { signal: AbortSignal.timeout(2_000) }), said = await res.json() as { ok?: boolean; app?: string; pid?: number; inApp?: boolean }; return res.ok && said.ok === true && /crm/i.test(said.app ?? '') ? said : null } catch { return null }
}
const isOwn = (up: { pid?: number } | null) => !!own?.pid && up?.pid === own.pid
export const isOurs = (s: Setup, up: { pid?: number; inApp?: boolean } | null) => !!up && (s.data ? isOwn(up) : !up.inApp)
/** Without room for a file nothing works, and the system would not even say why. Null when all is well. */
export function cannotWrite(dir: string): string | null {
  const file = path.join(dir, 'room')
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, Buffer.alloc(1_000_000)); return null }
  catch (err) { return (err as { code?: string }).code === 'ENOSPC' ? 'The disk of this computer is full. Make some room, then try again. What you have in the CRM is still there.' : `It may not write to its own folder, ${dir}. Allow that, then try again.` }
  finally { try { fs.rmSync(file, { force: true }) } catch { /* it was never there */ } }
}
/** For what the app only remembers. When it cannot be kept, it forgets. */
export const keep = (file: string, text: string) => { try { fs.writeFileSync(file, text) } catch { /* no room */ } }
const works = async (node: string) => { try { return Number((await run(node, ['--version'], { timeout: 5_000 })).stdout.trim().replace(/^v/, '').split('.')[0]) } catch { return 0 } }
/** An app opened from the Dock does not know where Terminal finds its programs, so this looks in the usual places. */
async function findNode(first: string | null): Promise<{ node: string | null; old: boolean }> {
  const home = process.env.HOME ?? '', inside = (dir: string, rest: string) => { try { return fs.readdirSync(dir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map(v => path.join(dir, v, rest)) } catch { return [] } }
  const asked = async () => { try { return (await run(process.env.SHELL || '/bin/zsh', ['-ilc', 'command -v node'], { timeout: 8_000 })).stdout.trim().split('\n').at(-1) ?? '' } catch { return '' } }
  let old = false
  const fits = async (file: string) => { if (!path.isAbsolute(file) || !fs.existsSync(file)) return false; const major = await works(file); if (major && major < OLDEST) old = true; return major >= OLDEST }
  for (const file of [first ?? '', '/opt/homebrew/bin/node', '/usr/local/bin/node', path.join(home, '.volta/bin/node'), ...inside(path.join(home, '.nvm/versions/node'), 'bin/node'), ...inside(path.join(home, '.local/share/fnm/node-versions'), 'installation/bin/node')]) if (await fits(file)) return { node: file, old }
  const file = await asked()
  return { node: await fits(file) ? file : null, old }
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
/** Whether that process is a CRM server and not something that got the same number since. */
const isServer = async (pid: number) => alive(pid) && /server\/index\.ts/.test(await run('/bin/ps', ['-p', String(pid), '-o', 'command=']).then(r => r.stdout, () => ''))
/** The number of a CRM that was started from a folder. One from before does not say it, but the system knows. When an app started it, that app would only start it again. */
export async function otherServer(port: number): Promise<number | null> {
  const of = async (what: string, ...args: string[]) => run(what, args, { timeout: 5_000 }).then(r => r.stdout.trim(), () => '')
  const pid = (await isUp(port))?.pid ?? Number(await of('/usr/sbin/lsof', '-nPt', `-iTCP:${port}`, '-sTCP:LISTEN'))
  return pid && await isServer(pid) && !/\.app\/Contents\/MacOS\//.test(await of('/bin/ps', '-o', 'command=', '-p', await of('/bin/ps', '-o', 'ppid=', '-p', String(pid)))) ? pid : null
}
/** Closes it like Ctrl C in its window does, so it finishes what it is doing. False when it stays. */
export async function closeOther(port: number): Promise<boolean> {
  const pid = await otherServer(port)
  if (pid) process.kill(pid, 'SIGTERM')
  for (let i = 0; i < 150 && pid && alive(pid); i++) await sleep(100)
  return !await isUp(port)
}
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

/** Makes sure the CRM runs. Null when it does. */
export async function startServer(s: Setup, onGone: (ranFor: number, code: number | null) => void): Promise<Trouble | null> {
  stopping = false
  const other = { title: 'The CRM is already running', text: 'It was started without this app, and has data of its own. Close that one, then try again.', link: { label: 'Open that one', url: `http://localhost:${s.port}` }, other: true }
  if (s.data) {
    if (own) { if (isOwn(await isUp(s.port))) return null; own.kill(); while (own) await sleep(100) }
    // Its own server ends with the app, so this is somebody else's.
    if (await isUp(s.port)) return { ...other, close: !!await otherServer(s.port) }
    const blocked = cannotWrite(s.notes)
    if (blocked) return { title: 'Homou could not start', text: blocked }
    const { utilityProcess } = await import('electron')
    fs.writeFileSync(logFile(s), '', { mode: 0o600 })
    const mine = own = utilityProcess.fork(path.join(s.root, 'desktop/serve.ts'), [], { serviceName: 'Homou', stdio: 'ignore', cwd: process.resourcesPath, env: { ...process.env, CRM_PORT: String(s.port), CRM_DATA_DIR: s.data, CRM_LOG: logFile(s), CRM_APP: '1' } as Record<string, string> })
    return watch(s, () => mine.kill(), ended => mine.on('exit', code => { if (own === mine) own = null; ended(code) }), onGone, other)
  }
  if ((await isUp(s.port))?.inApp) return { ...other, text: 'It is the one you downloaded, and has data of its own. Quit that one, then try again.' }
  const left = (() => { try { return JSON.parse(fs.readFileSync(noteFile(s), 'utf8')) as { pid: number; stopping?: boolean } } catch { return null } })()
  if (left && await isServer(left.pid)) {
    // Closed a moment ago and still putting things away.
    if (left.stopping) for (let i = 0; i < 50 && alive(left.pid); i++) await sleep(100)
    else if (await isUp(s.port)) { adopted = left.pid; return null }
  }
  if (await isUp(s.port)) return null

  const inTerminal = (what: string) => `cd ${quote(s.root)} && ${what}`
  if (!fs.existsSync(path.join(s.root, 'server/index.ts'))) return { title: 'The CRM folder is not where it was', text: `This app was made for the folder ${s.root}. Move the folder back, or make the app again from the new place: open Terminal in the CRM folder and run npm run app.` }
  const { node, old } = await findNode(s.node)
  if (!node) return { title: old ? 'Node is too old' : 'Node is missing', text: `The CRM runs on Node, a free program. Install version ${OLDEST} or newer, then try again.`, link: { label: 'Get Node', url: 'https://nodejs.org/en/download' } }
  if (!fs.existsSync(path.join(s.root, 'node_modules/better-sqlite3'))) return { title: 'One step is left', text: 'The parts the CRM is made of are not installed yet. Open Terminal, paste this line and press Return. When it is done, try again.', command: inTerminal('npm install && npm run build') }
  if (!s.dev && !fs.existsSync(path.join(s.root, 'dist/index.html'))) return { title: 'One step is left', text: 'The screens are not prepared yet. Open Terminal, paste this line and press Return. When it is done, try again.', command: inTerminal('npm run build') }

  const log = fs.openSync(logFile(s), 'w', 0o600)
  const { ELECTRON_RUN_AS_NODE: _, NODE_OPTIONS: __, ...env } = process.env
  const mine = child = spawn(node, ['server/index.ts'], { cwd: s.root, env: { ...env, PATH: [path.dirname(node), env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'].join(':'), CRM_PORT: String(s.port) }, stdio: ['ignore', log, log] })
  fs.closeSync(log)
  if (mine.pid) keep(noteFile(s), JSON.stringify({ pid: mine.pid }))
  return watch(s, () => mine.kill(), ended => { const end = (how?: number | null | Error) => { if (child === mine) child = null; ended(typeof how === 'number' ? how : null) }; mine.on('exit', end).on('error', end) }, onGone)
}
/** Waits until it answers, or says why it does not. */
async function watch(s: Setup, kill: () => void, hear: (ended: (code: number | null) => void) => void, onGone: (ranFor: number, code: number | null) => void, other?: Trouble): Promise<Trouble | null> {
  const at = Date.now(), said = () => { try { return fs.readFileSync(logFile(s), 'utf8') } catch { return '' } }
  let gone = false, ready = false, code: number | null = null
  hear(how => { if (gone) return; gone = true; code = how; if (ready && !stopping) onGone(Date.now() - at, how) })
  // The app for Intel takes a minute the first time on a Mac with an Apple chip. An update of a lot of data can take longer still, and cutting it off would only make it start over.
  const updating = () => /Updating your data(?![^]*Your data is up to date)/.test(said())
  for (let i = 0; (i < 900 || updating()) && !gone; i++) {
    // Another CRM can have started in the same moment and been quicker.
    const up = await isUp(s.port)
    if (up && (!s.data || isOwn(up))) { ready = !gone; if (ready) return null }
    await sleep(200)
  }
  if (!gone) kill()
  const words = said()
  // The server stops with this number when what it says last is meant for whoever reads it here.
  if (code === 78) return { title: 'Homou was not started', text: words.replace(/^(?:Updating|Your data is).*$/gm, '').trim().replace(/\s*\n+\s*/g, ' ') }
  if (gone && other && await isUp(s.port)) return other
  if (/already in use/i.test(words)) return { title: `Something else is using port ${s.port}`, text: 'The CRM needs it. Quit the other program, or restart your computer, then try again.' }
  if (!s.data && /NODE_MODULE_VERSION|better_sqlite3\.node|ERR_DLOPEN/i.test(words)) return { title: 'Node was updated', text: 'One part of the CRM has to be fitted to the new version. Open Terminal, paste this line and press Return. When it is done, try again.', command: `cd ${quote(s.root)} && npm rebuild better-sqlite3` }
  return { title: 'Homou did not start', text: 'Try again. If that does not help, the details say what went wrong.', log: true }
}
export const logOf = (s: Setup) => logFile(s)

/** Stops it only if this app started it. It puts its things away by itself. Only the one inside the app ends together with the app, so that one is waited for. */
export function stopServer(s: Setup): Promise<void> {
  stopping = true
  const mine = own
  if (mine) return new Promise(done => {
    // It hangs, and would not hear a polite word.
    const late = setTimeout(() => { try { process.kill(mine.pid!, 'SIGKILL') } catch { /* it just went */ } }, 30_000)
    mine.once('exit', () => { clearTimeout(late); done() })
    mine.postMessage('stop')
  })
  const pid = child?.pid ?? adopted
  if (pid && alive(pid)) {
    keep(noteFile(s), JSON.stringify({ pid, stopping: true }))
    process.kill(pid, 'SIGTERM')
  }
  return Promise.resolve()
}
/** Whether the app has to wait for its own server before it can go. */
export const hasOwn = () => !!own
