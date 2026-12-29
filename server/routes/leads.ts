import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { PageNews } from '../../shared/accounts.ts'
import type { AppInfo } from '../../shared/leads.ts'
import { askPages } from '../host/move.ts'
import { home } from '../host/work.ts'
import { duty } from '../lib/duty.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { ask, keeper } from '../lib/inside.ts'
import { ROOT } from '../lib/paths.ts'
import { MAX_FILE_BYTES, tooLarge } from '../services/files.ts'
import * as leads from '../services/leads.ts'
import { answerJob, nextJob, pageAnswer } from '../services/pages.ts'
import { appNeeds, sitesOfAll } from '../services/workspaces.ts'

export const leadsRoutes = new Hono()
const r = leadsRoutes

r.get('/sites', c => c.json(leads.listSites()))
r.put('/sites', async c => c.json(leads.saveSites((await body(c, leads.sitesInput)).sites)))
r.get('/sites/check', async c => c.json(await leads.checkSite(c.req.query('url') ?? '')))
r.get('/frame/:id', c => {
  const { html, policy } = leads.framePage(leads.getSite(c.req.param('id')))
  c.header('Content-Security-Policy', policy)
  return c.html(html)
})

r.get('/files', c => c.json(leads.listExports()))
r.post('/files', async c => {
  if (Number(c.req.header('content-length') ?? 0) > MAX_FILE_BYTES) throw tooLarge()
  return c.json(leads.keepExport({ name: c.req.query('name') || 'leads.csv', data: Buffer.from(await c.req.arrayBuffer()), site: c.req.query('site') }))
})
r.patch('/files/:id', async c => { leads.markExport(c.req.param('id'), (await body(c, z.object({ seen: z.boolean() }))).seen); return c.json({ ok: true }) })
r.delete('/files/:id', c => { leads.deleteExport(c.req.param('id')); return c.json({ ok: true }) })

r.get('/downloads', c => c.json(leads.downloadsWatch()))
r.post('/downloads', async c => c.json(await leads.watchDownloads((await body(c, z.object({ on: z.boolean() }))).on)))

/** The downloaded app is the CRM itself, so there is no other one to offer. */
const mac = process.platform === 'darwin' && !process.env.CRM_APP
/** One that was made before the program was called Homou still works. */
const built = () => (mac ? ['Homou.app', 'CRM.app'].map(name => path.join(ROOT, name)).find(app => fs.existsSync(app)) : undefined)
r.get('/app', async c => c.json({ mac, built: !!built(), inApp: !!process.env.CRM_APP, ...await appNeeds() } satisfies AppInfo))
r.get('/app/sites', async c => c.json(await sitesOfAll()))
r.post('/app/open', async c => {
  const app = built()
  if (!app) throw new AppError('The Mac app is not there yet')
  await new Promise<void>((done, fail) => execFile('/usr/bin/open', [app], err => (err ? fail(new AppError('The Mac app did not open. Try opening it in Finder.')) : done())))
  return c.json({ ok: true })
})
const isOnline = () => home().phase === 'away'
function whose(c: Context): string {
  const id = c.req.query('in') ?? ''
  if (id && !(isOnline() ? Object.keys(home().others) : keeper.ids()).includes(id)) throw notFound('Workspace')
  return id
}
r.get('/app/pages', async c => {
  if (!isOnline() && (duty.closing || duty.asleep())) throw new AppError('Your CRM is not on this computer right now', { status: 503, code: 'away' })
  const { signal } = c.req.raw, id = whose(c), now = c.req.query('now') !== undefined
  if (isOnline()) return c.json(await askPages(`GET pages${now ? '?now' : ''}`, signal, { id }))
  return c.json(id ? await ask<PageNews>(id, 'pages', {}, 60_000, signal) : await nextJob(signal, now))
})
r.post('/app/pages/:id', async c => {
  const id = c.req.param('id'), workspace = whose(c), answer = await body(c, pageAnswer)
  if (isOnline()) await askPages(`POST pages/${encodeURIComponent(id)}`, c.req.raw.signal, { id: workspace, json: answer })
  else if (workspace) await ask(workspace, 'page', { id, answer })
  else answerJob(id, answer)
  return c.json({ ok: true })
})
