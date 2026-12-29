import { Hono } from 'hono'
import { z } from 'zod'
import { AppError } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { note } from '../services/audit.ts'
import * as sync from '../services/sync.ts'
import { onlyFirst } from './host.ts'

export const syncRoutes = new Hono()
const token = z.string().trim().min(1, 'Paste the token first').max(2_000)
const ref = z.string().regex(/^[a-z]{20}$/, 'Pick a project')
const keep = z.enum(['theirs', 'mine'])
/** What is on the other side is replaced, so this has to be typed out. */
const sure = <T extends { keep?: 'theirs' | 'mine'; confirm?: string }>(v: T) => v.keep !== 'mine' || v.confirm?.trim().toLowerCase() === 'replace'
const typed = { path: ['confirm'], message: 'Type "replace" to confirm' }

for (const path of ['/projects', '/projects/new', '/look', '/connect', '/token', '/disconnect']) syncRoutes.post(path, async (c, next) => {
  if (WORKSPACE) throw new AppError('All workspaces share one Supabase, which is connected in the first workspace.', { status: 409, code: 'shared' })
  await onlyFirst(c, 'change this')
  return next()
})
if (!WORKSPACE) syncRoutes.post('/choose', async (c, next) => { await onlyFirst(c, 'choose this'); return next() })
syncRoutes.get('/status', c => c.json(sync.status()))
syncRoutes.post('/projects', async c => c.json(await sync.projects((await body(c, z.object({ token }))).token)))
syncRoutes.post('/projects/new', async c => c.json(await sync.newProject(await body(c, z.object({ token, name: z.string().trim().min(1, 'Give it a name').max(100), organization: z.string().regex(/^[\w-]+$/), region: z.enum(['americas', 'emea', 'apac']) })))))
syncRoutes.post('/look', async c => { const b = await body(c, z.object({ token, ref })); return c.json(await sync.look(b.token, b.ref)) })
syncRoutes.get('/sql', c => c.text(sync.setupText()))
syncRoutes.post('/connect', async c => { const now = await sync.connect(await body(c, z.object({ token, ref, keep: keep.optional(), confirm: z.string().optional() }).refine(sure, typed))); note('connected', { detail: { name: 'Supabase' } }); return c.json(now) })
syncRoutes.post('/token', async c => c.json(await sync.renew((await body(c, z.object({ token }))).token)))
syncRoutes.get('/compare', async c => c.json(await sync.compare()))
syncRoutes.post('/choose', async c => c.json(await sync.choose((await body(c, z.object({ keep, confirm: z.string().optional() }).refine(sure, typed))).keep)))
syncRoutes.post('/sync', async c => c.json(await sync.syncByHand()))
syncRoutes.post('/work', async c => c.json(await sync.workOnThis((await body(c, z.object({ here: z.boolean().default(true) }))).here)))
syncRoutes.post('/disconnect', async c => { const now = await sync.disconnect(); note('disconnected', { detail: { name: 'Supabase' } }); return c.json(now) })
