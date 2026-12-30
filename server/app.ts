import fs from 'node:fs'
import path from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { noRoom } from './db/update.ts'
import { missedSince, onChanged, upTo } from './lib/bus.ts'
import { isHost, isSecure } from './lib/address.ts'
import { door, doorOf, visitorOf } from './lib/door.ts'
import { duty } from './lib/duty.ts'
import { AppError } from './lib/errors.ts'
import { BASE, ROOT, WORKSPACE } from './lib/paths.ts'
import { accountsRoutes } from './routes/accounts.ts'
import { aiRoutes } from './routes/ai.ts'
import { blocklistRoutes } from './routes/blocklist.ts'
import { cloudRoutes } from './routes/cloud.ts'
import { connectionsRoutes } from './routes/connections.ts'
import { crm } from './routes/crm.ts'
import { dashboardsRoutes } from './routes/dashboards.ts'
import { domainsRoutes } from './routes/domains.ts'
import { formsRoutes } from './routes/forms.ts'
import { googleRoutes } from './routes/google.ts'
import { hostRoutes } from './routes/host.ts'
import { inRoutes } from './routes/in.ts'
import { insideRoutes } from './routes/inside.ts'
import { knowledgeRoutes } from './routes/knowledge.ts'
import { leadsRoutes } from './routes/leads.ts'
import { modelsRoutes, signedInAt } from './routes/models.ts'
import { mailboxesRoutes } from './routes/mailboxes.ts'
import { phoneRoutes } from './routes/phone.ts'
import { registrationRoutes } from './routes/registration.ts'
import { reportsRoutes } from './routes/reports.ts'
import { setupRoutes } from './routes/setup.ts'
import { sitePreview } from './routes/site-preview.ts'
import { sitesRoutes } from './routes/sites.ts'
import { syncRoutes } from './routes/sync.ts'
import { meRoutes, teamRoutes } from './routes/team.ts'
import { widgetRoutes } from './routes/widget.ts'
import { workflowsRoutes } from './routes/workflows.ts'
import { workspacesRoutes } from './routes/workspaces.ts'
import { setupView } from './services/setup.ts'
import { goesWithDeleted } from './services/trash.ts'

const DIST = path.join(ROOT, 'dist')
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https:", "font-src 'self' data:",
  "connect-src 'self' https://*.twilio.com wss://*.twilio.com", "media-src 'self' blob: https://*.twilio.com", "frame-src 'self' blob:", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ')

export const app = new Hono()

/**
 * Whoever sits at this computer does not sign in, because the server only listens here. A team signs in at a door of its own (lib/door.ts). These checks stop other
 * websites open in the same browser from reaching either: the Host check blocks DNS tricks, and the rest block cross-site requests.
 */
app.use('*', async (c, next) => {
  const way = doorOf(c)
  if (!isHost(way, c.req.header('host'))) return c.text('Forbidden', 403)
  const isApi = c.req.path.startsWith('/api/')
  const fromGoogle = c.req.path === '/api/google/callback' && c.req.method === 'GET'
  if (isApi && !fromGoogle) {
    if (['cross-site', 'same-site'].includes(c.req.header('sec-fetch-site') ?? '')) return c.text('Forbidden', 403)
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin')
      if (c.req.header('x-crm') !== '1' || (origin && (!isHost(way, origin.replace(/^https?:\/\//, '')) || (isSecure(c) && !origin.startsWith('https:'))))) return c.text('Forbidden', 403)
      if ((c.req.header('x-crm-in') ?? WORKSPACE) !== WORKSPACE) return c.json({ error: 'This page belongs to another of your workspaces. Load it again, then try once more.', code: 'other_workspace' }, 409)
    }
  }
  await next()
  const to = BASE && c.res.headers.get('location')
  if (to && /^\/(?!\/)/.test(to) && !to.startsWith(`${BASE}/`)) c.header('Location', BASE + to)
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Referrer-Policy', 'no-referrer')
  if (!c.res.headers.has('Cross-Origin-Resource-Policy')) c.header('Cross-Origin-Resource-Policy', 'same-origin')
  if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', CSP)
  if (isApi && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
})

app.onError((err, c) => {
  if (err instanceof AppError) return c.json({ error: err.message, code: err.code, data: err.data }, err.status as 400)
  console.error(err)
  if (noRoom(err)) return c.json({ error: 'The disk of this computer is full, so that was not saved. Make some room, then try again.', code: 'disk_full' }, 507)
  return c.json({ error: 'Something went wrong. The details are in the server log.', code: 'internal' }, 500)
})

const api = new Hono(), started = Date.now()
api.route('/inside', insideRoutes)
/** The CRM is somewhere else, or on its way (host/work.ts). What is here is old by then, so nothing is shown and nothing changed, only how the move goes. */
api.use('*', async (c, next) => {
  if (/^\/api\/(health|host|in|leads\/app)(\/|$)/.test(c.req.path) || (c.req.path === '/api/me' && c.req.method === 'GET') || c.req.path === '/api/me/prove') return next()
  if (duty.closing || duty.asleep()) return c.json({ error: process.env.CRM_HOST ? 'Your CRM is stopped right now' : 'Your CRM is not on this computer right now', code: 'away' }, 503)
  if (c.req.method === 'GET') return next()
  // One that has begun is brought to its end first (start.ts).
  duty.busy++
  try { await next() } finally { duty.busy-- }
})
/** Who it is, whether they may and whether they see it. In front of everything, or a route would be open. */
api.use('*', door)
/** `since` tells one start from the next, `pid` and `inApp` one CRM on this computer from another. An older app or start file only knows a CRM whose name ends in "crm", so this one does. */
api.get('/health', c => c.json({ ok: true, app: 'homou-crm', since: started, pid: process.pid, inApp: !!process.env.CRM_APP }))
/** Live updates: tells open tabs which kinds of data changed. */
api.get('/events', c => streamSSE(c, async stream => {
  // Looking at it as somebody else, nobody can be called.
  const { still, person, as } = visitorOf(c), missed = missedSince(c.req.header('last-event-id'))
  const off = onChanged(topics => { void stream.writeSSE({ id: upTo(), data: JSON.stringify(topics) }) }, as ? undefined : person.id)
  stream.onAbort(off)
  // Some hosts cut a line after two minutes, and the browser is back at once. It then goes on where it stopped, instead of asking for everything again.
  await stream.writeSSE({ id: upTo(), event: missed ? 'on' : 'anew', data: JSON.stringify(missed ?? []) })
  // After a restart a browser waits three seconds before it tries again, unless told otherwise.
  while (!stream.aborted && still()) { await stream.writeSSE({ id: upTo(), event: 'ping', data: '', retry: 1_000 }); await stream.sleep(25_000) }
  off()
}))
/** A page that was open before can still ask to change what is deleted. Every question leaves that out by itself, a change does not, so it ends here. What you write down about a call is kept in any case. */
api.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && !/^\/api\/(trash|phone\/calls)\//.test(c.req.path) && goesWithDeleted(c.req.path.split('/').slice(3))) throw new AppError('This was deleted. You can bring it back under Settings, Data', { status: 404, code: 'not_found', data: { deleted: true } })
  await next()
})
api.route('/', crm)
api.route('/me', meRoutes)
api.route('/team', teamRoutes)
api.route('/workspaces', workspacesRoutes)
api.route('/in', inRoutes)
api.route('/google', googleRoutes)
api.route('/phone/registration', registrationRoutes)
api.route('/phone', phoneRoutes)
api.route('/workflows', workflowsRoutes)
api.route('/ai', aiRoutes)
api.route('/ai', modelsRoutes)
api.route('/reports', reportsRoutes)
api.route('/blocklist', blocklistRoutes)
api.route('/mailboxes', mailboxesRoutes)
api.route('/cloud', cloudRoutes)
api.route('/host', hostRoutes)
api.route('/dashboards', dashboardsRoutes)
api.route('/knowledge', knowledgeRoutes)
api.route('/leads', leadsRoutes)
api.route('/accounts', accountsRoutes)
api.route('/setup', setupRoutes)
api.route('/widget', widgetRoutes)
api.route('/sites', sitesRoutes)
api.route('/domains', domainsRoutes)
api.route('/forms', formsRoutes)
api.route('/supabase', syncRoutes)
api.route('/connections', connectionsRoutes)
api.all('*', c => c.json({ error: 'Not found', code: 'not_found' }, 404))
app.route('/api', api)
app.route('/site-preview', sitePreview)
app.get('/auth/callback', (c, next) => (doorOf(c) === 'home' ? signedInAt(c) : next()))

app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable') })
/** A new copy starts dark, with the first picture of its opening, before the page knows anything. */
const page = (c: Context) => {
  const file = path.join(DIST, 'index.html')
  if (!fs.existsSync(file)) return c.text('Run "npm run build" first.', 503)
  c.header('Cache-Control', 'no-cache')
  let html = fs.readFileSync(file, 'utf8')
  if (duty.asleep() || duty.closing) html = html.replace('<html ', '<html data-away ')
  // Whoever comes in here may have to sign in first, so the page asks who it is before anything else (web/src/lib/queries.ts).
  if (doorOf(c) === 'team') return c.html(html.replace('<html ', '<html data-door="team" '))
  return c.html(c.req.path === '/' && setupView().pending ? html.replace('<html ', '<html data-opening="first" ') : html)
}
app.get('/', page)
app.use('*', serveStatic({ root: path.relative(process.cwd(), DIST) || '.' }))
app.get('/assets/*', c => c.text('Not found', 404, { 'Cache-Control': 'no-store' }))
app.get('*', page)
