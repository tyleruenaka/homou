import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BlueboxSettings, BlueboxStatus } from '../../shared/calls.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { AppError, needs } from '../lib/errors.ts'
import { getSetting, setSetting } from '../lib/settings.ts'

type Policy = { asksFirst: boolean; neverAgain: string[] }
type Row = { callId: string; destination: string; mode: string; status: string; turnCount: number }
export type Turn = { speaker: string; text: string; timestamp: string }
export type Snapshot = { policy: Policy; voice: { voices: { voiceId: string; name: string; active: boolean }[] }; call: { calls: Row[] }; metadata: { transcripts: Record<string, Turn[]>; preparedCalls: Record<string, { command: string }> } }

const USUAL: BlueboxSettings = { url: 'http://127.0.0.1:4290', mode: 'Rehearsal', voice: null }
const ON_THIS_COMPUTER = /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/
const OFF = 'Bluebox is not running on this computer. Start it, then try again.'
const LOCKED = 'The CRM cannot read the key of Bluebox. Get the newest Bluebox and start it on this computer, as the same user as the CRM.'
const OLD = 'This Bluebox is too old for the CRM. Get the newest one and start it on this computer, then try again.'
const HANGING_UP = 15_000, ASKING = 240_000
const consoleKey = () => fs.readFile(path.join(process.env.BLUEBOX_DATA_DIR || path.join(os.homedir(), '.bluebox'), 'console-key'), 'utf8').then(key => key.trim(), () => '')
const locked = () => new AppError(LOCKED, { status: 502, code: 'bluebox_locked' })

const saved = () => (process.env.CRM_HOST ? null : getSetting<BlueboxSettings>('bluebox'))
export const blueboxOn = () => !!saved()
export const blueboxHere = () => blueboxOn() && !!currentActor().atThisComputer
export function blueboxSettings(): BlueboxSettings {
  const s = saved()
  if (!s) throw needs('bluebox')
  return s
}
export const consoleOf = ({ url }: Pick<BlueboxSettings, 'url'>) => `${url}/console`

async function ask<T>(url: string, to: string, body?: object, wait = 5_000): Promise<T> {
  const key = to.startsWith('/api/console/') ? await consoleKey() : null
  if (key === '') { await ask(url, '/health'); throw locked() }
  const res = await fetch(url + to, { ...(body && { method: 'POST', body: JSON.stringify(body) }), headers: { 'content-type': 'application/json', ...(key && { 'x-bluebox-console': key }) }, redirect: 'error', signal: AbortSignal.timeout(wait) })
    .catch(() => { throw new AppError(OFF, { status: 502, code: 'bluebox_off' }) })
  if (res.status === 401) throw locked()
  const said = await res.json().catch(() => null) as T & { message?: string; error?: string } | null
  if (!res.ok || !said) throw new AppError(said?.message ? `Bluebox says: ${said.message}` : 'Bluebox gave an answer the CRM does not understand. Update Bluebox, then try again.', { status: 502, code: res.status < 400 || res.status > 499 ? 'bluebox_unclear' : said?.error === 'audio_lease_busy' ? 'bluebox_busy' : 'bluebox' })
  return said
}
export const saidNo = (err: unknown) => err instanceof AppError && ['bluebox', 'bluebox_busy', 'bluebox_locked'].includes(err.code)
export async function lookIn(url = blueboxSettings().url) {
  const found = await ask<Snapshot>(url, '/api/console/snapshot')
  if (!found.policy?.neverAgain) throw new AppError(OLD, { status: 502, code: 'bluebox_old' })
  return found
}
export const tellBluebox = (action: 'prepareCall' | 'approveAndDial' | 'killCall', payload: object) => ask<Snapshot>(blueboxSettings().url, '/api/console/action', { action, payload }, { prepareCall: undefined, approveAndDial: ASKING, killCall: HANGING_UP }[action])

let known: Pick<BlueboxStatus, 'running' | 'problem'> = { running: true, problem: null }
export const blueboxNow = () => ({ ...blueboxSettings(), ...known })
export async function blueboxStatus(): Promise<BlueboxStatus> {
  const s = saved(), here = !process.env.CRM_HOST && !!currentActor().atThisComputer
  if (!s) return { ...USUAL, on: false, here, running: false, problem: null, voices: [] }
  const was = known, found = await lookIn().catch((err: AppError) => err)
  known = found instanceof Error ? { running: false, problem: found.message } : { running: true, problem: null }
  if (known.problem !== was.problem) changed('connections')
  return { ...s, ...known, on: true, here, voices: found instanceof Error ? [] : found.voice.voices.filter(v => v.active).map(v => ({ id: v.voiceId, name: v.name })) }
}

export async function connectBluebox(address = USUAL.url) {
  if (process.env.CRM_HOST || !currentActor().atThisComputer) throw new AppError('Bluebox only works at the computer your CRM runs on. Connect it there.', { status: 409, code: 'not_here' })
  const url = address.trim().replace(/\/$/, '').toLowerCase()
  if (!ON_THIS_COMPUTER.test(url) || !URL.canParse(url)) throw new AppError(`Bluebox has to run on this computer. Its address looks like ${USUAL.url}`, { code: 'invalid_url' })
  const { service } = await ask<{ service?: string }>(url, '/health')
  if (service !== 'bluebox') throw new AppError('Something else answers at that address, and not Bluebox.', { status: 409, code: 'not_bluebox' })
  await lookIn(url)
  setSetting('bluebox', { ...USUAL, ...saved(), url })
}
export const changeBluebox = (patch: Partial<Omit<BlueboxSettings, 'url'>>) => setSetting('bluebox', { ...blueboxSettings(), ...patch })
