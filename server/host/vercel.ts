import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { AppError } from '../lib/errors.ts'
import { otherKey } from '../lib/keys.ts'
import { ROOT, WORKSPACE } from '../lib/paths.ts'
import { aMonth, SIZES } from '../../shared/host.ts'
import { access, link } from '../sync/state.ts'
import { rpc, SupabaseError, urls } from '../sync/supabase.ts'
import { program } from './program.ts'
import { NOT_CLEARED, type Host, type Made, type Plan } from './types.ts'

/**
 * The CRM on the owner's own Vercel account, with its data in their own Supabase. One project is made there and nothing else is looked at. In it: a door (host/vercel/door),
 * which finds, starts and looks after one small machine, and that machine, which runs the CRM as it is (host/vercel/main.ts). docs/SERVICES.md says why it is like this.
 */
/** Tests put a stand-in on this computer here. */
export const where = { api: 'https://api.vercel.com', site: (domain: string) => `https://${domain}`, image: 'vcr.vercel.com/vercel/sandbox/node:24' }
export const timing = { look: 2_000, build: 6 * 60_000, start: 4 * 60_000, request: 60_000 }
const APP = '/homou-app-', PIECES = 'crm-online', OURS = /^crm-online(?:-([a-z0-9]{8}))?$/

class VercelError extends AppError { constructor(message: string, status: number, code: string) { super(message, { status: 502, code }); this.at = status } at: number }
type Call = <T>(method: string, route: string, body?: unknown, query?: string) => Promise<T>
/** Everything goes to the one account that was chosen. */
const asking = (token: string, account: string): Call => async <T>(method: string, route: string, body?: unknown, query = '') => {
  const raw = Buffer.isBuffer(body)
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(`${where.api}${route}?${account && `teamId=${encodeURIComponent(account)}`}${query}`, {
        method, headers: { authorization: `Bearer ${token}`, ...(raw ? { 'content-type': 'application/octet-stream', 'x-vercel-digest': createHash('sha1').update(body).digest('hex') } : body ? { 'content-type': 'application/json' } : {}) },
        body: raw ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(raw ? 10 * 60_000 : timing.request),
      })
    } catch {
      if (method === 'GET' && attempt < 3) { await sleep(timing.look); continue }
      throw new VercelError('Could not reach Vercel. Check your internet connection and try again.', 0, 'offline')
    }
    const said = await res.json().catch(() => null) as (T & { error?: { code?: string; message?: string } }) | null
    if (res.ok) return said as T
    if ((res.status === 429 || res.status >= 500) && (method === 'GET' || raw) && attempt < 3) { await sleep(timing.look * 2 ** attempt); continue }
    if (res.status !== 404) console.error('[vercel]', method, route, res.status, said?.error?.code, said?.error?.message)
    throw new VercelError(res.status === 401 || (res.status === 403 && said?.error?.code === 'forbidden' && !account) ? 'Vercel does not accept this token. Copy the whole token again, or make a new one.'
      : res.status === 403 ? 'This token may not do that in this account. Make a new one, and choose your team and "All Projects" as its scope.'
      : res.status === 402 ? 'Vercel wants something paid first. Open Billing in your Vercel account, then try again.'
      : res.status === 429 ? 'Vercel asked us to slow down. Wait a minute and try again.'
      : 'Vercel did not take this. Try again in a few minutes. If it says so once more, the details are in the server log.', res.status, said?.error?.code ?? 'vercel')
  }
}
const orNull = <T>(job: Promise<T>) => job.catch(err => { if (err instanceof VercelError && err.at === 404) return null; throw err })

// ---- Supabase ----

type Store = { url: string; key: string }
const NEED = 'Vercel runs the app, and your data lives in your own Supabase. Connect Supabase first, under Data and backup.'
/** The project that is connected under Data and backup. */
function connected(): Store & { region?: string } {
  const to = access(), l = link()
  if (!to || !l) throw new AppError(NEED, { status: 409, code: 'needs_supabase', data: { link: '/settings/connections#supabase' } })
  if (l.apart || l.phase === 'down') throw new AppError('Supabase is not in step with this computer yet. Look under Data and backup, then try again.', { status: 409, code: 'supabase' })
  return { url: urls.project(to.ref), key: to.key, region: l.region }
}
const signed = (s: Store) => ({ apikey: s.key, authorization: `Bearer ${s.key}`, 'content-type': 'application/json', 'user-agent': 'homou-sync' })
async function storage(s: Store, method: string, route: string, body?: unknown): Promise<Response> {
  const send = (headers: Record<string, string>) => fetch(`${s.url}/storage/v1/${route}`, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timing.request) })
  // The new keys go on one header only. Some projects want both, see sync/supabase.ts.
  const { authorization, ...one } = signed(s), res = await send(s.key.startsWith('sb_') ? one : { ...one, authorization })
  return s.key.startsWith('sb_') && [400, 401, 403].includes(res.status) && /authorization|jwt|jws/i.test(await res.clone().text()) ? send({ ...one, authorization }) : res
}
const noStore = () => new AppError('Supabase does not answer properly right now. Try again in a minute.', { status: 502, code: 'supabase' })
type Note = { url: string; free: boolean }
async function noteOf(): Promise<Note | null> {
  try { const there = await rpc<{ value: string } | null>(access()!, 'sync_online', { n: -1 }); return there && JSON.parse(there.value) as Note } catch (err) {
    if (!(err instanceof SupabaseError)) throw err
    throw err.kind === 'tables' ? new AppError('Supabase is just getting the parts this version needs. Try again in a minute.', { status: 502, code: 'supabase' }) : noStore()
  }
}
/** A place for the pieces of the database, that nobody else can read. */
async function bucket(s: Store) {
  const res = await storage(s, 'POST', 'bucket', { id: PIECES, name: PIECES, public: false })
  if (!res.ok && !/already exists|duplicate/i.test(await res.text())) throw new AppError('Supabase did not let the CRM make a place for its files. Try again in a minute.', { status: 502, code: 'supabase' })
}
/** Takes away what an online copy kept there. */
async function clear(s: Store): Promise<boolean> {
  const all = await storage(s, 'GET', 'bucket')
  if (!all.ok) return false
  let done = true
  for (const { id } of await all.json() as { id: string }[]) { const ours = OURS.exec(id); if (ours) done = await clearOne(s, id, ours[1]) && done }
  return done
}
async function clearOne(s: Store, pieces: string, workspace?: string): Promise<boolean> {
  for (const folder of ['db', 'log', 'files', 'backups']) for (;;) {
    const res = await storage(s, 'POST', `object/list/${pieces}`, { prefix: folder, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } })
    if (!res.ok) return false
    const names = (await res.json() as { name: string }[]).map(o => `${folder}/${o.name}`)
    if (!names.length) break
    if (!(await storage(s, 'DELETE', `object/${pieces}`, { prefixes: names })).ok) return false
  }
  const { ok, status } = await fetch(`${s.url}/rest/v1/rpc/${workspace ? 'sync_in' : 'sync_online_end'}`, { method: 'POST', headers: { ...(s.key.startsWith('sb_') ? (({ authorization: _, ...one }) => one)(signed(s)) : signed(s)), 'content-profile': 'crm' }, body: JSON.stringify({ p: workspace ? { workspace, name: 'sync_online_end', p: {} } : {} }), signal: AbortSignal.timeout(timing.request) })
  return ok || status === 404
}

/** Next to the database, because every change waits until it is there. */
const NEAR: Record<string, string> = { 'us-east-1': 'iad1', 'us-east-2': 'cle1', 'us-west-1': 'sfo1', 'us-west-2': 'pdx1', 'ca-central-1': 'yul1', 'sa-east-1': 'gru1', 'eu-west-1': 'dub1', 'eu-west-2': 'lhr1', 'eu-west-3': 'cdg1', 'eu-central-1': 'fra1', 'eu-central-2': 'fra1', 'eu-north-1': 'arn1', 'ap-south-1': 'bom1', 'ap-southeast-1': 'sin1', 'ap-southeast-2': 'syd1', 'ap-northeast-1': 'hnd1', 'ap-northeast-2': 'icn1' }
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
export const regionFor = (supabase?: string, tz = zone()) => NEAR[supabase ?? ''] ?? (/^(Europe|Africa)\//.test(tz) ? 'fra1' : /^Asia\//.test(tz) ? 'sin1' : /^(Australia|Pacific\/Auckland)/.test(tz) ? 'syd1' : 'iad1')

// ---- The project ----

type Project = { id: string; name: string; paused?: boolean; env?: { key: string; value?: string }[] }
type Deployment = { id: string; readyState: string; errorMessage?: string }
type Look = { region?: string; now: { epoch: number; version: string; box: string; memory?: number } | null; next?: { box: string; memory: number; trouble: string | null } | null; alive: { version: string; open: boolean; trouble: string | null } | null; door: string }
type No = { error?: string; code?: string; status?: number; memory?: number } | null
const nth = (box: string) => Number(box.split('-')[1])
const knock = (address: string, secret: string, what: string, method = 'GET') => fetch(`${address}/api/homou-door?do=${what}`, { method, headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(timing.request) }).then(async res => ({ ok: res.ok, said: await res.json() as unknown })).catch(() => null)
/** Asks the door. Only this computer and the door itself know the word. */
async function door<T>(address: string, secret: string, what: string, method = 'GET'): Promise<T | null> {
  const res = await knock(address, secret, what, method)
  return res?.ok ? res.said as T : null
}
async function startNext(address: string, secret: string, gb?: number, seen?: string): Promise<string | null> {
  const said = (await knock(address, secret, `renew${gb ? `&memory=${gb}` : ''}${seen === undefined ? '' : `&seen=${seen}`}`, 'POST'))?.said as No & { box?: string }
  if (said?.code === 'busy') throw new AppError(`A machine with ${said.memory} GB is already starting at Vercel. Try again in a few minutes.`, { status: 409, code: 'busy' })
  if (said?.code === 'supabase') throw noStore()
  if (![400, 402, 403, 422].includes(said?.status ?? 0)) return said?.box ?? null
  console.error('[vercel]', 'door', said!.status, said!.error)
  throw new AppError(`Vercel does not give your CRM a machine${gb ? ` with ${gb} GB` : ''}${said!.status === 402 ? ', because your plan there is used up or something has to be paid' : '. Your plan there may not go that far'}. Look under Usage and Billing at Vercel.`, { status: 502, code: 'vercel' })
}
const { env } = process, doorOf = (made?: Made): [address: string, secret: string] => (made ? [made.parts.address, made.parts.door] : [env.HOMOU_ADDRESS!, env.HOMOU_DOOR!])
const memory: Host['memory'] = {
  own: () => ({ gb: Number(env.HOMOU_MEMORY), region: env.HOMOU_REGION! }),
  async look(made) {
    const look = await door<Look>(...doorOf(made), 'state')
    if (!look?.now?.memory) throw new Error('The door does not say how much memory there is')
    return { gb: look.now.memory, region: look.region!, machine: nth(look.now.box), next: look.next && { gb: look.next.memory, machine: nth(look.next.box), trouble: look.next.trouble } }
  },
  async change(gb, made) {
    const at = doorOf(made), res = await knock(...at, 'state'), look = res?.ok ? res.said as Look : null
    if ((res?.said as No)?.code === 'supabase') throw noStore()
    if (!look?.now) throw new AppError('Vercel does not answer properly right now, so nothing has changed. Try again in a minute.', { status: 502, code: 'vercel' })
    if (!look.now.memory) throw new AppError('Your online CRM needs the version of this app first. Update it, then change its memory.', { status: 409, code: 'version' })
    const has = look.now.memory, now = { gb: has, region: look.region! }
    if (has === gb && !look.next) return { ...now, next: null }
    const box = await startNext(...at, gb).catch((err: AppError) => { throw err.code === 'busy' ? err : new AppError(`${err.message} Nothing has changed${look.alive ? `, your CRM goes on with ${has} GB` : ''}.`, err) })
    if (!box) throw new AppError(`Vercel does not answer properly right now. Look here again in a minute. If no machine with ${gb} GB is starting then, try once more.`, { status: 502, code: 'vercel' })
    return { ...now, next: { gb, machine: nth(box), trouble: null } }
  },
}
const secretOf = (hostKey: string, what: string) => createHash('sha256').update(`${what}:${hostKey}`).digest('hex')
const DOOR = path.join(ROOT, 'host/vercel/door')

async function put(plan: Plan, say: (line: string) => void, keep: (parts: Record<string, string>) => void) {
  const parts = { ...plan.parts }, note = (more: Record<string, string>) => { Object.assign(parts, more); keep({ ...parts }) }
  const call = asking(plan.token, plan.account), secret = secretOf(plan.hostKey, 'door'), mark = secretOf(plan.hostKey, 'mark').slice(0, 24), supabase = connected()
  if (parts.begun && parts.supabase && (JSON.parse(parts.supabase) as Store).url !== supabase.url) throw new AppError('The copy that is still at Vercel keeps its data in another Supabase project than the one that is connected now. Remove that copy first, then host your CRM again.', { status: 409, code: 'leftover' })
  if (!parts.begun) {
    const there = await noteOf()
    // Somebody else's copy that is still running would lose its database.
    if (there && !there.free && await fetch(`${there.url}/_homou/alive`, { signal: AbortSignal.timeout(10_000) }).then(r => r.headers.has('x-homou'), () => false)) throw new AppError('Another CRM that runs online keeps its data in this Supabase project already. Connect a project of its own to this one.', { status: 409, code: 'taken' })
    await bucket(supabase)
    if (!await clear(supabase)) throw noStore()
    note({ begun: '1', region: regionFor(supabase.region) })
  }
  note({ supabase: JSON.stringify({ url: supabase.url, key: supabase.key }), door: secret, ...(plan.anew && { wanted: '' }) })

  if (!parts.project) {
    say('Making a project of its own at Vercel')
    // The end of the name is only ours, so none of your other projects is touched, and one from a try that was cut off is found again.
    const name = `${plan.name.slice(0, 40)}-${mark.slice(0, 5)}`
    let project: Project
    try {
      project = await call<Project>('POST', '/v11/projects', { name, framework: null, serverlessFunctionRegion: parts.region, oidcTokenConfig: { enabled: true, issuerMode: 'team' }, environmentVariables: [{ key: 'HOMOU_MARK', value: mark, type: 'plain', target: ['production'] }] })
    } catch (err) {
      if (!(err instanceof VercelError) || err.at !== 409) throw err
      project = await call<Project>('GET', `/v9/projects/${name}`)
      if (project.env?.find(e => e.key === 'HOMOU_MARK')?.value !== mark) throw new AppError(`Your Vercel account already has a project called "${name}" that belongs to something else. Rename it there, then try again.`, { status: 409, code: 'name_taken' })
    }
    note({ project: project.id })
  }
  // The CRM has a sign-in of its own. Vercel's would stand in front of it, and only people of your Vercel team would get in.
  await call('PATCH', `/v9/projects/${parts.project}`, { ssoProtection: null })
  if (!parts.address) {
    const { domains } = await call<{ domains: { name: string; redirect?: string | null }[] }>('GET', `/v9/projects/${parts.project}/domains`), first = domains.find(d => !d.redirect && d.name.endsWith('.vercel.app'))
    if (!first) throw new AppError('Vercel did not give the project a web address. Try again in a minute.', { status: 502, code: 'no_address' })
    note({ address: where.site(first.name) })
  }

  say('Sending the CRM up')
  const { file, sum } = await program(), app = `${APP}${sum.slice(0, 16)}.tgz`
  const env = {
    CRM_HOST_KEY: plan.hostKey, CRM_MASTER_KEY: plan.masterKey, HOMOU_DOOR: secret, CRON_SECRET: secretOf(plan.hostKey, 'cron'), HOMOU_SUPABASE: parts.supabase,
    HOMOU_REGION: parts.region, HOMOU_ZONE: zone(), HOMOU_VERSION: plan.version, HOMOU_APP: `${app}#${sum}`, HOMOU_IMAGE: where.image, HOMOU_ADDRESS: parts.address,
    ...(where.api !== 'https://api.vercel.com' && { HOMOU_API: where.api }),
  }
  const doorFiles = ['vercel.json', 'package.json', 'middleware.js', 'api/homou-door.js'].map(name => ({ file: name, encoding: 'utf-8', data: fs.readFileSync(path.join(DOOR, name), 'utf8') }))
  // What is up there already, so that a second try does not begin anew.
  const wanted = createHash('sha256').update(JSON.stringify([env, doorFiles])).digest('hex')
  if (parts.wanted !== wanted) {
    await call('POST', `/v10/projects/${parts.project}/env`, Object.entries({ ...env, HOMOU_DOORS: wanted.slice(0, 16) }).map(([key, value]) => ({ key, value, type: /^CRM_|SUPABASE/.test(key) ? 'sensitive' : 'encrypted', target: ['production'] })), '&upsert=true')
    await call('POST', '/v2/files', file)
    const made = await call<Deployment>('POST', '/v13/deployments', {
      name: 'homou', project: parts.project, target: 'production', projectSettings: { framework: null }, meta: { homou: plan.version },
      files: [...doorFiles, { file: `public${app}`, sha: createHash('sha1').update(file).digest('hex'), size: file.length }],
    }, '&skipAutoDetectionConfirmation=1')
    note({ deployment: made.id, wanted, box: '' })
  }
  say('Vercel is putting it together')
  for (const from = Date.now(); ; await sleep(timing.look)) {
    const d = await call<Deployment>('GET', `/v13/deployments/${parts.deployment}`)
    if (d.readyState === 'READY') break
    if (['ERROR', 'CANCELED', 'BLOCKED'].includes(d.readyState)) { note({ wanted: '' }); console.error('[vercel]', d.id, d.readyState, d.errorMessage); throw new AppError('Vercel could not put it together. Try again. If it says so once more, the details are in the server log.', { status: 502, code: 'vercel' }) }
    if (Date.now() - from > timing.build) throw new AppError('Vercel is taking very long. Try again in a few minutes, it goes on where it stopped.', { status: 504, code: 'slow' })
  }

  say('Starting it')
  // They are counted. One that fell over in its first moments is followed by the next, which is just as good.
  const right = (l: Look | null) => l?.door === wanted.slice(0, 16), patience = timing.look * 10
  let look: Look | null = null, asked = 0
  for (const from = Date.now(); ; await sleep(timing.look)) {
    look = await door<Look>(parts.address, secret, 'state')
    const came = !!look?.now && !!parts.box && nth(look.now.box) >= nth(parts.box)
    if (came && look!.alive?.open && look!.alive.version === plan.version && look!.now!.memory === (plan.memory ?? look!.now!.memory)) break
    // The address leads to the new door a moment after it is ready. Asked again while the machine is not the CRM yet, in case it is gone already.
    if (look && right(look) && (!asked || (Date.now() - asked > patience && (!came || look.alive?.open)))) {
      const box = await startNext(parts.address, secret, plan.memory, look.now?.box ?? '').catch((err: AppError) => { if (['busy', 'supabase'].includes(err.code) || Date.now() - from < patience) return null; throw err })
      if (box) { note({ box }); asked = Date.now() }
    }
    if (Date.now() - from > timing.start) throw new AppError(look?.alive?.trouble ?? 'It is up at Vercel, but the CRM has not started there yet. Try again in a few minutes, it goes on where it stopped.', { status: 504, code: 'slow' })
  }
  return { address: parts.address, parts }
}

async function status(made: Made) {
  const project = await orNull(asking(made.token, made.account)<Project>('GET', `/v9/projects/${made.parts.project}`))
  if (!project) return { up: false, note: 'The project is not in your Vercel account any more.' }
  if (project.paused) return { up: false, note: 'Vercel has paused the project, which happens when a spending limit is reached. Open it at Vercel and resume it. Your CRM is back a minute later.' }
  // The door is there, and starts a machine for whoever asks. Vercel may not let it.
  const said = (await knock(...doorOf(made), 'where'))?.said as No
  if (said?.code === 'supabase') return { up: false, note: 'Supabase does not answer properly right now, and your online CRM keeps its data there. Nothing in it is lost. Look at your project at Supabase, or wait a few minutes.' }
  if (said?.code !== 'door') return { up: true }
  console.error('[vercel]', 'door', said.status, said.error)
  return { up: false, note: said.status === 402 ? 'Vercel does not start your CRM, because your plan there is used up or something has to be paid. A Pro trial lasts for nine days of it at most. Look under Usage and Billing at Vercel. Your CRM is back a minute later.' : 'Your CRM does not start at Vercel right now. Look at its project there, or try again in a few minutes. The details are in the server log.' }
}
/** The door stops the machine and starts no other one. A project that never got that far has none. */
async function rest(made: Made) { if (made.parts.deployment && !(await door<{ home: boolean }>(...doorOf(made), 'home', 'POST'))?.home) throw new VercelError('The copy at Vercel does not answer, or still has something to do', 0, 'offline') }

async function remove(made: Made) {
  const { parts } = made, { project, supabase } = parts, call = asking(made.token, made.account)
  if (project) {
    // First of all nothing new may start in there.
    await orNull(call('POST', `/v1/projects/${project}/pause`))
    for (let left = 1, tries = 0; left && tries < 20; tries++) {
      const { sandboxes } = await orNull(call<{ sandboxes: { name: string }[] }>('GET', '/v2/sandboxes', undefined, `&project=${project}&limit=50`)) ?? { sandboxes: [] }
      left = sandboxes.length
      for (const s of sandboxes) await orNull(call('DELETE', `/v2/sandboxes/${encodeURIComponent(s.name)}`, undefined, `&projectId=${project}`))
    }
    await orNull(call('DELETE', `/v9/projects/${project}`))
  }
  for (const key of Object.keys(parts)) if (key !== 'supabase') delete parts[key]
  if (!supabase) return
  const saved = JSON.parse(supabase) as Store, to = access(), keys = new Set([saved.key, ...(to && urls.project(to.ref) === saved.url ? [to.key] : [])])
  for (const key of keys) if (await clear({ ...saved, key }).catch((err: { cause?: { code?: string } }) => err.cause?.code === 'ENOTFOUND')) return
  throw new AppError('Nothing runs at Vercel any more, but what the online copy kept in your Supabase is still there, because Supabase did not let this computer delete it. Check that Supabase is connected here, then choose "Remove it" once more.', { status: 502, code: NOT_CLEARED })
}

type Named = { name: string; apexName: string; verified: boolean; verification?: { type: string; domain: string; value: string }[] }
type Ways = { misconfigured: boolean; recommendedIPv4?: { rank: number; value: string[] }[]; recommendedCNAME?: { rank: number; value: string }[] }
/** Puts the domain on the project and says which records are still missing where its DNS is looked after. */
async function domain(made: Made, name: string) {
  const call = asking(made.token, made.account), at = `/v9/projects/${made.parts.project}/domains/${name}`
  let d = await orNull(call<Named>('GET', at))
  try { d ??= await call<Named>('POST', `/v10/projects/${made.parts.project}/domains`, { name }) } catch (err) {
    if (!(err instanceof VercelError) || ![400, 403, 409].includes(err.at)) throw err
    return { works: false, records: [], problem: err.at === 400 ? `${name} is not a domain Vercel can use. Look for a typing mistake.` : `${name} is already used by another project at Vercel. Take it off there first, or choose another name.` }
  }
  // Somebody at Vercel has the domain already, so it wants to see that it is yours.
  if (!d.verified) d = { ...d, ...await call<Named>('POST', `${at}/verify`).catch(() => ({})) }
  const ways = await call<Ways>('GET', `/v6/domains/${name}/config`, undefined, `&projectIdOrName=${made.parts.project}`), first = <T>(all?: { rank: number; value: T }[]) => all?.toSorted((a, b) => a.rank - b.rank)[0]?.value
  // As the page of a registrar wants it: only what stands in front of the domain.
  const front = (full: string) => (full === d.apexName ? '@' : full.replace(`.${d.apexName}`, '')), ip = first(ways.recommendedIPv4)?.[0], cname = first(ways.recommendedCNAME)?.replace(/\.$/, '')
  const records = [
    ...(d.verified ? [] : (d.verification ?? []).map(v => ({ type: v.type, name: front(v.domain), value: v.value }))),
    ...(!ways.misconfigured ? [] : name === d.apexName ? (ip ? [{ type: 'A', name: '@', value: ip }] : []) : cname ? [{ type: 'CNAME', name: front(name), value: cname }] : []),
  ]
  return { works: d.verified && !ways.misconfigured, records }
}
async function noDomain(made: Made, name: string) { await orNull(asking(made.token, made.account)('DELETE', `/v9/projects/${made.parts.project}/domains/${name}`)) }

export const vercel: Host = {
  key: 'vercel',
  card: {
    key: 'vercel', name: 'Vercel',
    get memory() { const l = link(); return { region: l && regionFor(l.region) } },
    get price() { const { region } = this.memory!, from = aMonth(SIZES[0].gb, region); return region ? `Starts at about ${from} a month at Vercel with ${SIZES[0].gb} GB of memory, their Pro plan included (estimate)` : `From about ${from} a month at Vercel, depending on your region, with their Pro plan included (estimate)` },
    facts: [
      'Vercel runs the app, and your data is in your own Supabase.',
      'It needs the Pro plan of Vercel. A Pro trial is not enough: with it your CRM stops after nine days at most.',
      'The app runs day and night, and its memory is most of what you pay. Vercel\'s Pro plan is in the estimates below. It comes with about $20 of usage a month, and if your other projects use that up already, you pay about $20 more.',
      'The free plan of Supabase is enough to start. It holds 500 MB of data and 1 GB of files.',
      'The app runs on one machine at Vercel, and all your workspaces share it. The more you have, the more memory it needs. You can change that at any time.',
      'Every night the app starts anew, which takes a few seconds.',
      'Whoever can open your Vercel or Supabase account can read everything in your CRM.',
    ],
    tokenUrl: 'https://vercel.com/account/settings/tokens',
    tokenSteps: ['Open Vercel and name the token Homou.', 'Under Scope choose your team on the Pro plan, then "All Projects". A trial is not enough.', 'Choose how long it works. After that your CRM goes on, and this computer asks for a new one when it has an update.', 'Choose Create, copy the token and paste it here.'],
    tokenHint: 'vcp_...',
  },
  async check(token) {
    const other = otherKey(token)
    if (other || !/^[\w-]{20,}$/.test(token)) throw new AppError(`${other ?? 'That does not look like a Vercel token.'} Copy the whole token from Vercel.`, { code: 'invalid' })
    const { teams } = await asking(token, '')<{ teams: { id: string; name: string | null; slug: string; billing?: { plan: string } }[] }>('GET', '/v2/teams', undefined, 'limit=100')
    const able = teams.filter(t => t.billing?.plan !== 'hobby')
    if (!able.length) return { accounts: [], problem: teams.length ? 'This account is on the free plan of Vercel. It is only for personal use, and stops the app after 45 minutes. Change to Pro at Vercel, then try again. A Pro trial is not enough, it stops the app after nine days at most.' : 'This token cannot see a team. Make a new one, and choose your team as its scope.' }
    return { accounts: able.map(t => ({ id: t.id, name: t.name ?? t.slug })) }
  },
  put, status, remove, rest, domain, noDomain,
  memory,
  lacks: () => { const l = link(); return !WORKSPACE || (l && !l.apart && l.phase !== 'down') ? null : 'Its data is not in your Supabase yet. That happens by itself within a few minutes. Then try again.' },
}
