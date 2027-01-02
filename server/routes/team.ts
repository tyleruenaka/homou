import { Hono, type Context } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { addPeopleInput, giveInput, intoWorkspaceInput, leavingInput, meInput, personInput, pushInput, teamSettingsInput } from '../../shared/inputs.ts'
import { isSecure } from '../lib/address.ts'
import { LOOKING_AS, visitorOf } from '../lib/door.ts'
import { AppError } from '../lib/errors.ts'
import { body, num } from '../lib/http.ts'
import { note, teamLog } from '../services/audit.ts'
import { bringMemberBack, has, leave } from '../services/leave.ts'
import * as logins from '../services/logins.ts'
import { alone, isAdmin, lite, savePerson, team } from '../services/members.ts'
import { addPhone, pushView, removePhone, tryPush } from '../services/push.ts'
import * as people from '../services/team.ts'
import { fromOf } from './in.ts'

const ok = { ok: true }

/** Yourself. For everybody, whatever their role. */
export const meRoutes = new Hono()
meRoutes.get('/', c => { const v = visitorOf(c); return c.json(people.meView(v.person, v.door, v.as)) })
meRoutes.patch('/', async c => {
  const v = visitorOf(c), patch = await body(c, meInput)
  // They sign in with it, and a forgotten password would go there.
  if (patch.email !== undefined && patch.email !== v.person.email) logins.assertProved(v)
  return c.json(people.meView(await people.changeMe(v.person.id, patch), v.door, null))
})
const password = z.string().max(200)
/** They typed their password a moment ago, so what asked for it can go on. For everything that answers `prove`. */
meRoutes.post('/prove', async c => {
  const v = visitorOf(c), typed = (await body(c, z.object({ password: password.optional() }))).password
  // Without one it only says whether it is needed, for what cannot ask by itself, such as the window of Google.
  if (typed === undefined) logins.assertProved(v); else await logins.prove(v, typed, fromOf(c))
  return c.json(ok)
})
meRoutes.post('/password', async c => { await logins.setPassword(visitorOf(c), await body(c, z.object({ old: password.optional(), password })), fromOf(c)); return c.json(ok) })
/** Without `code` it says what the app on the phone needs, with it the code counts from then on, and the answer has the codes for a lost phone. */
meRoutes.post('/code', async c => c.json(await logins.codeApp(visitorOf(c), (await body(c, z.object({ code: z.string().max(20).optional() }))).code)))
meRoutes.delete('/code', async c => { await logins.codeOff(visitorOf(c)); return c.json(ok) })
/** Whoever pays switches it on, and whose phone it is can always switch it off. */
meRoutes.delete('/own-phone', c => { savePerson(visitorOf(c).person.id, { ringPhone: false }); return c.json(ok) })
meRoutes.get('/workspaces', async c => { const v = visitorOf(c); return c.json(await people.workspacesOfPerson((v.as ?? v.person).id, v)) })
meRoutes.get('/devices', async c => c.json(await logins.devices(visitorOf(c))))
/** `others`: everywhere but here. */
meRoutes.delete('/devices/:id', async c => { await logins.endDevice(visitorOf(c), c.req.param('id')); return c.json(ok) })
meRoutes.get('/push', async c => c.json(await pushView(visitorOf(c))))
meRoutes.post('/push', async c => { await addPhone(visitorOf(c), await body(c, pushInput)); return c.json(ok) })
meRoutes.post('/push/test', async c => { await tryPush(visitorOf(c)); return c.json(ok) })
meRoutes.delete('/push/:id', c => { removePhone(visitorOf(c), c.req.param('id')); return c.json(ok) })

export const teamRoutes = new Hono()
teamRoutes.get('/', c => { const all = alone() ? [] : team(); return c.json(isAdmin(visitorOf(c).as ?? visitorOf(c).person) ? all.map(people.viewOf) : all.map(lite)) })
/** Whoever asks, once they typed their password again when that was a while ago. */
const proved = (c: Context) => { const v = visitorOf(c); logins.assertProved(v); return v.person }
teamRoutes.post('/', async c => c.json(await people.addPeople(await body(c, addPeopleInput), proved(c))))
teamRoutes.get('/settings', c => c.json(people.teamSettings()))
teamRoutes.patch('/settings', async c => c.json(people.saveTeamSettings(await body(c, teamSettingsInput))))
teamRoutes.post('/take-unassigned', c => c.json(people.takeUnassigned(visitorOf(c).person) ?? ok))
teamRoutes.get('/log', c => { const v = visitorOf(c); return c.json(teamLog({ who: c.req.query('who'), what: c.req.query('what'), before: num(c, 'before'), owner: (v.as ?? v.person).role === 'owner' })) })
/** Back to yourself. */
teamRoutes.delete('/look', c => { deleteCookie(c, LOOKING_AS, { path: '/' }); return c.json(ok) })
teamRoutes.post('/:id/look', c => {
  const p = people.personOr404(c.req.param('id')), { person } = visitorOf(c)
  if (!((person.role === 'owner' && p.role !== 'owner') || (person.role === 'admin' && p.role === 'member'))) throw new AppError('You can only do this with somebody whose role is smaller than yours', { status: 403, code: 'no_right' })
  setCookie(c, LOOKING_AS, p.id, { path: '/', httpOnly: true, sameSite: 'Lax', secure: isSecure(c) })
  note('looked_as', { about: p.id })
  return c.json(ok)
})
teamRoutes.patch('/:id', async c => c.json(await people.changePerson(c.req.param('id'), await body(c, personInput), proved(c))))
teamRoutes.get('/:id/workspaces', async c => c.json(await people.workspacesOfPerson(people.personOr404(c.req.param('id')).id, visitorOf(c))))
teamRoutes.post('/:id/workspaces', async c => { proved(c); return c.json(await people.addToWorkspace(c.req.param('id'), await body(c, intoWorkspaceInput), visitorOf(c))) })
teamRoutes.post('/:id/link', async c => c.json(await people.newLinkFor(c.req.param('id'), proved(c))))
/** Emails a link that was just made. */
teamRoutes.post('/:id/link/email', async c => { await people.mailLink(c.req.param('id'), (await body(c, z.object({ link: z.string().max(500) }))).link, visitorOf(c).person); return c.json(ok) })
/** `removed`: they never joined and had nothing, so nothing is left of them. */
teamRoutes.delete('/:id/link', c => c.json({ ok: true, removed: people.endLink(c.req.param('id'), proved(c)).gone }))
teamRoutes.post('/:id/not-them', async c => c.json(await people.notThem(c.req.param('id'), proved(c))))
teamRoutes.post('/:id/pause', async c => { const id = c.req.param('id'); await logins.handOn(id); return c.json(people.pause(id, true, visitorOf(c).person)) })
teamRoutes.post('/:id/resume', c => c.json(people.pause(c.req.param('id'), false, visitorOf(c).person)))
/** Somebody is away: what waits for them, giving it to others, and giving it back. */
teamRoutes.get('/:id/cover', c => c.json(people.coverOf(c.req.param('id'))))
teamRoutes.post('/:id/cover', async c => c.json(people.coverFor(c.req.param('id'), (await body(c, z.object({ to: giveInput }))).to)))
teamRoutes.delete('/:id/cover', c => c.json(people.endCover(c.req.param('id'))))
teamRoutes.get('/:id/has', c => c.json(has(people.personOr404(c.req.param('id')).id)))
teamRoutes.post('/:id/leave', async c => { const by = proved(c), id = c.req.param('id'), how = await body(c, leavingInput); await logins.handOn(id); return c.json(leave(id, how, by)) })
teamRoutes.post('/:id/back', async c => { const by = proved(c), id = c.req.param('id'); return c.json(bringMemberBack(id, by, await logins.loginElsewhere(id))) })
