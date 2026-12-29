import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppInfo } from '../../shared/leads.ts'
import { AppError } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { ROOT } from '../lib/paths.ts'
import { MAX_FILE_BYTES, tooLarge } from '../services/files.ts'
import * as leads from '../services/leads.ts'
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
