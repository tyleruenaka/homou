import { createHmac } from 'node:crypto'
import { same } from '../host/key.ts'
import { AppError } from './errors.ts'
import { PORT, WORKSPACE } from './paths.ts'
import { masterKey } from './seal.ts'

const PASS = 'x-homou-inside', pass = createHmac('sha256', Buffer.from(masterKey(), 'base64')).update('inside').digest('base64url')

export type Reach = (workspace: string, request: Request) => Promise<Response>
export const inside: { reach: Reach | null } = { reach: null }

export const isInside = (said: string | undefined) => same(said ?? '', pass)
export { PASS }

const away = () => new AppError('One of your workspaces does not answer. Try again in a moment.', { status: 503, code: 'workspace_away' })

export async function ask<T>(workspace: string, what: string, body: unknown = {}, patience = 20_000, stop?: AbortSignal): Promise<T> {
  if (!inside.reach) throw away()
  const request = new Request(`http://localhost:${PORT}/api/inside/${what}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-crm': '1', [PASS]: pass }, body: JSON.stringify(body), signal: AbortSignal.any([AbortSignal.timeout(patience), ...(stop ? [stop] : [])]) })
  const said = inside.reach(workspace, request).then(async res => ({ res, json: await res.json().catch(() => null) as (T & { error?: string; code?: string; data?: unknown }) | null })), late = Promise.withResolvers<never>(), timer = setTimeout(() => late.reject(away()), patience)
  const { res, json } = await Promise.race([said, late.promise]).catch(() => { throw away() }).finally(() => clearTimeout(timer))
  if (!res.ok) throw json?.error && !/^workspace_/.test(json.code ?? '') ? new AppError(json.error, { status: res.status, code: json.code, data: json.data }) : away()
  return json as T
}

export type Keeper = { ids: () => string[]; make: (id: string, begin: () => Promise<unknown>) => Promise<void>; remove: (id: string) => Promise<void>; busy: () => boolean; rest: () => Promise<unknown>; wake: () => void }
export const keeper: Keeper = { ids: () => [], busy: () => false, rest: async () => {}, wake: () => {}, make: async () => { throw away() }, remove: async () => { throw away() } }
export const others = async (): Promise<string[]> => (WORKSPACE ? (await ask<string[]>('', 'ids')).filter(id => id !== WORKSPACE) : keeper.ids())

export type Uses = { voice: string | null; mail: string[]; sites: string[]; registration: string[] }
export const usedElsewhere = async () => Promise.all((await others()).map(id => ask<Uses>(id, 'uses')))
