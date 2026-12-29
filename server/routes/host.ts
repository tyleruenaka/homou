import { Hono, type Context, type Next } from 'hono'
import { z } from 'zod'
import { HOST_NAMES, SIZES, type HostBefore, type HostKey, type HostView } from '../../shared/host.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { connectVercel, disconnectVercel } from '../host/accounts.ts'
import { copyStream, stored } from '../host/copy.ts'
import { hostOf } from '../host/index.ts'
import * as memory from '../host/memory.ts'
import * as move from '../host/move.ts'
import { VERSION } from '../host/online.ts'
import { usage } from '../host/usage.ts'
import { home } from '../host/work.ts'
import { ownDomain, teamAddress } from '../lib/address.ts'
import { currentActor } from '../lib/bus.ts'
import { doorOf, visitorOf } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { keeper, others } from '../lib/inside.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { note } from '../services/audit.ts'
import { assertProved } from '../services/logins.ts'
import { finishSetup } from '../services/setup.ts'

/** Running the CRM online, for the owner. What the two sides say to each other is in host/online.ts and never comes through here. */
export const hostRoutes = new Hono()
const ONLINE = process.env.CRM_HOST
const host = z.enum(['cloudflare', 'vercel']), token = z.string().trim().min(1, 'Paste the token first').max(4_000)
/** `gone`: nobody answers there, and the owner says that it was deleted. */
const sure = z.object({ confirm: z.string().refine(t => t.trim().toLowerCase() === 'start here', 'Type "start here" to confirm'), gone: z.boolean().optional() })
const domain = z.string().trim().toLowerCase().transform(t => t.replace(/^https?:\/\//, '').replace(/\/.*$/, '')).pipe(z.string().max(253).regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/, 'That is not a domain. It looks like crm.example.com.'))

const size = z.number().refine(gb => SIZES.some(s => s.gb === gb), 'Choose one of the sizes')
function online(key: HostKey, c: Context): HostView {
  const address = teamAddress(), name = ownDomain(), many = visitorOf(c).person.id === FIRST_ID ? keeper.ids().length + 1 : 1
  return {
    phase: 'away', online: true, host: { key, name: HOST_NAMES[key] }, address, since: null, lines: [], share: null, busy: false, problem: null, version: VERSION, onlineVersion: VERSION,
    cards: [], connected: {}, leftover: false, up: true, runsOn: false, stored: stored(), usage: usage(), domain: name ? { name, works: true, records: [], problem: null } : null, ...(many > 1 && { workspaces: many }), memory: memory.shown(hostOf(key).memory?.own()),
  }
}
hostRoutes.get('/', async c => {
  if (ONLINE) {
    if (!WORKSPACE) memory.lookAt(hostOf(ONLINE as HostKey))
    return c.json(online(ONLINE as HostKey, c))
  }
  move.lookThere()
  return c.json(move.view())
})
export const onlyFirst = async (c: Context, what: string) => { if (visitorOf(c).person.id !== FIRST_ID && (Object.keys(home().others).length || (await others()).length)) throw new AppError(`Only the person who set Homou up can ${what} while there are several workspaces`, { status: 403, code: 'no_right' }) }
/** Everything in one file, to keep somewhere else. */
hostRoutes.get('/copy', async c => {
  await onlyFirst(c, 'download this')
  note('exported', { detail: { text: 'the whole CRM into one file', owners: true } })
  const { name, body } = copyStream()
  return c.body(body, 200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"` })
})
/** The computer that stopped it was not heard from for a while. Only answers what the door lets through, the rest is in host/online.ts. */
hostRoutes.post('/go-on', c => { if (!ONLINE) throw new AppError('This only works online', { status: 404, code: 'not_found' }); if (WORKSPACE && visitorOf(c).person.id !== FIRST_ID) throw new AppError('This is about all workspaces, so only the person who set Homou up can do it here. An owner can do it in the first workspace.', { status: 403, code: 'no_right' }); return c.json({ ok: true }) })
/** Everything below is about this computer, so it is only for whoever sits at it. */
hostRoutes.use('*', async (c: Context, next: Next) => { if (ONLINE ? c.req.path !== '/api/host/memory' : doorOf(c) !== 'home') throw new AppError('This only works at the computer that put it online', { status: 403, code: 'no_right' }); if (WORKSPACE && c.req.path !== '/api/host/use-copy') throw new AppError('All workspaces are hosted together. Do this in the first one.', { status: 409, code: 'first_workspace' }); await next() })
hostRoutes.get('/before', async c => { const key = host.safeParse(c.req.query('host')); return c.json({ notes: await move.allNotes(key.success ? key.data : null), workspaces: keeper.ids().length + 1, signIn: move.signIn() } satisfies HostBefore) })
/** Cloudflare is connected under /cloud, together with the booking page. */
hostRoutes.post('/vercel', async c => { const b = await body(c, z.object({ token, account: z.string().max(200).optional() })), { accounts } = await connectVercel(b.token, b.account); if (!accounts) note('connected', { detail: { name: 'Vercel', owners: true } }); return c.json({ ...move.view(), accounts: accounts ?? null }) })
hostRoutes.delete('/vercel', c => { disconnectVercel(); note('disconnected', { detail: { name: 'Vercel', owners: true } }); return c.json(move.view()) })
hostRoutes.post('/begin', async c => {
  const to = await body(c, z.object({ host, memory: size.optional() })), now = await move.begin(to)
  finishSetup()
  note('moved', { detail: { to: HOST_NAMES[to.host], owners: true } })
  return c.json(now)
})
hostRoutes.post('/memory', async c => {
  if (visitorOf(c).person.id !== FIRST_ID) throw new AppError('Only the person who set Homou up can change its memory, because that changes the bill', { status: 403, code: 'no_right' })
  const { gb } = await body(c, z.object({ gb: size }))
  if (!ONLINE) return c.json(await move.resize(gb))
  await memory.change(hostOf(ONLINE as HostKey), gb)
  return c.json(online(ONLINE as HostKey, c))
})
/** Null takes it away again. */
hostRoutes.post('/domain', async c => c.json(await move.setDomain((await body(c, z.object({ name: domain.nullable() }))).name)))
hostRoutes.get('/domains', async c => c.json(await move.domains()))
/** Goes on with a copy that was downloaded online. The body is the file. */
hostRoutes.post('/use-copy', async c => {
  await onlyFirst(c, 'use a copy')
  assertProved(visitorOf(c))
  if (!c.req.raw.body) throw new AppError('Choose a file first')
  // The online one is gone, and its last copy takes its place.
  if (move.view().phase !== 'here' && !sure.safeParse({ confirm: c.req.query('confirm') }).success) throw new AppError('Type "start here" to confirm')
  await move.goOnWith(c.req.raw.body, currentActor().by, c.req.query('gone') === 'yes')
  return c.json({ ok: true })
})
hostRoutes.post('/again', async c => { const b = await body(c, z.object({ token: token.optional(), plan: z.boolean().optional() })); return c.json(await move.tryAgain(b.token, b.plan)) })
hostRoutes.post('/cancel', async c => c.json(await move.cancel()))
hostRoutes.post('/back', c => c.json(move.bringBack(currentActor().by)))
hostRoutes.post('/stay', async c => c.json(await move.leaveOnline()))
hostRoutes.post('/remove', async c => c.json(await move.remove()))
hostRoutes.post('/give-up', async c => { const now = await move.giveUp((await body(c, sure)).gone); note('moved', { detail: { to: null, gone: true, owners: true } }); return c.json(now) })
hostRoutes.post('/way-in', async c => c.json(await move.wayIn()))
