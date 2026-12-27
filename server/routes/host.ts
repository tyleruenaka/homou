import { Hono, type Context, type Next } from 'hono'
import { z } from 'zod'
import { HOST_NAMES, type HostBefore, type HostKey, type HostView } from '../../shared/host.ts'
import { connectVercel, disconnectVercel } from '../host/accounts.ts'
import { copyStream, stored } from '../host/copy.ts'
import * as move from '../host/move.ts'
import { VERSION } from '../host/online.ts'
import { usage } from '../host/usage.ts'
import { ownDomain, teamAddress } from '../lib/address.ts'
import { currentActor } from '../lib/bus.ts'
import { doorOf, visitorOf } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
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

hostRoutes.get('/', async c => {
  if (ONLINE) {
    const address = teamAddress(), name = ownDomain()
    return c.json({
      phase: 'away', online: true, host: { key: ONLINE as HostKey, name: HOST_NAMES[ONLINE as HostKey] }, address, since: null, lines: [], share: null, busy: false, problem: null, version: VERSION, onlineVersion: VERSION,
      cards: [], connected: {}, leftover: false, up: true, runsOn: false, stored: stored(), usage: usage(), domain: name ? { name, works: true, records: [], problem: null } : null,
    } satisfies HostView)
  }
  move.lookThere()
  return c.json(move.view())
})
/** Everything in one file, to keep somewhere else. */
hostRoutes.get('/copy', c => { note('exported', { detail: { text: 'the whole CRM into one file', owners: true } }); const { name, body } = copyStream(); return c.body(body, 200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name}"` }) })
/** The computer that stopped it was not heard from for a while. Only answers what the door lets through, the rest is in host/online.ts. */
hostRoutes.post('/go-on', c => { if (!ONLINE) throw new AppError('This only works online', { status: 404, code: 'not_found' }); return c.json({ ok: true }) })
/** Everything below is about this computer, so it is only for whoever sits at it. */
hostRoutes.use('*', async (c: Context, next: Next) => { if (ONLINE || doorOf(c) !== 'home') throw new AppError('This only works at the computer that put it online', { status: 403, code: 'no_right' }); await next() })
hostRoutes.get('/before', c => { const key = host.safeParse(c.req.query('host')); return c.json({ notes: move.notes(key.success ? key.data : null), signIn: move.signIn() } satisfies HostBefore) })
/** Cloudflare is connected under /cloud, together with the booking page. */
hostRoutes.post('/vercel', async c => { const b = await body(c, z.object({ token, account: z.string().max(200).optional() })), { accounts } = await connectVercel(b.token, b.account); if (!accounts) note('connected', { detail: { name: 'Vercel', owners: true } }); return c.json({ ...move.view(), accounts: accounts ?? null }) })
hostRoutes.delete('/vercel', c => { disconnectVercel(); note('disconnected', { detail: { name: 'Vercel', owners: true } }); return c.json(move.view()) })
hostRoutes.post('/begin', async c => { const to = await body(c, z.object({ host })), now = move.begin(to); finishSetup(); note('moved', { detail: { to: HOST_NAMES[to.host], owners: true } }); return c.json(now) })
/** Null takes it away again. */
hostRoutes.post('/domain', async c => c.json(await move.setDomain((await body(c, z.object({ name: domain.nullable() }))).name)))
hostRoutes.get('/domains', async c => c.json(await move.domains()))
/** Goes on with a copy that was downloaded online. The body is the file. */
hostRoutes.post('/use-copy', async c => {
  assertProved(visitorOf(c))
  if (!c.req.raw.body) throw new AppError('Choose a file first')
  // The online one is gone, and its last copy takes its place.
  if (move.view().phase !== 'here' && !sure.safeParse({ confirm: c.req.query('confirm') }).success) throw new AppError('Type "start here" to confirm')
  await move.goOnWith(c.req.raw.body, currentActor().by, c.req.query('gone') === 'yes')
  return c.json({ ok: true })
})
hostRoutes.post('/again', async c => c.json(await move.tryAgain((await body(c, z.object({ token: token.optional() }))).token)))
hostRoutes.post('/cancel', async c => c.json(await move.cancel()))
hostRoutes.post('/back', c => c.json(move.bringBack(currentActor().by)))
hostRoutes.post('/stay', async c => c.json(await move.leaveOnline()))
hostRoutes.post('/remove', async c => c.json(await move.remove()))
hostRoutes.post('/give-up', async c => { const now = await move.giveUp((await body(c, sure)).gone); note('moved', { detail: { to: null, gone: true, owners: true } }); return c.json(now) })
hostRoutes.post('/way-in', async c => c.json(await move.wayIn()))
