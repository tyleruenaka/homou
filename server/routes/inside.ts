import { Hono, type Context } from 'hono'
import type { PageAnswer } from '../../shared/accounts.ts'
import type { HostKey } from '../../shared/host.ts'
import { toldBy } from '../host/move.ts'
import { counted } from '../host/usage.ts'
import { asCrm } from '../lib/bus.ts'
import { isInside, PASS, type Uses } from '../lib/inside.ts'
import { accountIds, inAccount, state } from '../providers/google-auth.ts'
import { getState } from '../providers/twilio-api.ts'
import { downloadsWatch, listSites, watchDownloads } from '../services/leads.ts'
import { mayGo, remove, takeOver } from '../services/delete-workspace.ts'
import { answerJob, nextJob } from '../services/pages.ts'
import { madeForTexts } from '../services/registration.ts'
import { takeDown } from '../services/take-down.ts'
import { about, addWorkspace, allIds, appNeeds, begin, listAll, takeAddress, type Beginning } from '../services/workspaces.ts'
import { follow, isUsed, workOnThis, type FromFirst } from '../services/sync.ts'
import { insidePeople } from './inside-people.ts'

export const insideRoutes = new Hono()
const ok = { ok: true }, nothing = (c: Context) => c.json({ error: 'Not found', code: 'not_found' }, 404)

insideRoutes.use('*', async (c, next) => { if (!isInside(c.req.header(PASS))) return nothing(c); await asCrm(next) })
insideRoutes.post('/ids', c => c.json(allIds()))
insideRoutes.post('/about', async c => c.json(about((await c.req.json<{ for: string }>()).for)))
insideRoutes.post('/list', async c => { const b = await c.req.json<{ for: string; all?: true }>(); return c.json(await listAll(b.for, b.all)) })
insideRoutes.post('/add', async c => c.json(await addWorkspace((await c.req.json<{ name: string }>()).name)))
insideRoutes.post('/may-go', async c => c.json(await mayGo()))
insideRoutes.post('/remove', async c => { await remove(await c.req.json<Parameters<typeof remove>[0]>()); return c.json(ok) })
insideRoutes.post('/used', async c => c.json({ used: await isUsed() }))
insideRoutes.post('/take-down', async c => { await takeDown(true); return c.json(ok) })
insideRoutes.post('/take-over', async c => { await takeOver(await c.req.json<Parameters<typeof takeOver>[0]>()); return c.json(ok) })
insideRoutes.post('/begin', async c => { begin(await c.req.json<Beginning>()); return c.json(ok) })
insideRoutes.post('/address', async c => { takeAddress((await c.req.json<{ address: string | null }>()).address); return c.json(ok) })
insideRoutes.post('/notes', async c => c.json(toldBy((await c.req.json<{ host: HostKey | null }>()).host)))
insideRoutes.post('/usage', c => c.json(counted()))
insideRoutes.post('/needs', async c => c.json(await appNeeds()))
insideRoutes.post('/uses', c => c.json({ voice: getState()?.domain ?? null, mail: accountIds().flatMap(id => inAccount(id, state).email ?? []), sites: listSites().map(s => s.id), registration: madeForTexts() } satisfies Uses))
insideRoutes.post('/pages', async c => c.json(await nextJob(c.req.raw.signal)))
insideRoutes.post('/page', async c => { const { id, answer } = await c.req.json<{ id: string; answer: PageAnswer }>(); answerJob(id, answer); return c.json(ok) })
insideRoutes.post('/downloads-off', async c => { if (downloadsWatch().on) await watchDownloads(false); return c.json(ok) })
insideRoutes.post('/supabase', async c => { await follow(await c.req.json<FromFirst>()); return c.json(ok) })
insideRoutes.post('/supabase-work', async c => { await workOnThis((await c.req.json<{ here: boolean }>()).here); return c.json(ok) })
insideRoutes.route('/people', insidePeople)
insideRoutes.all('*', nothing)
