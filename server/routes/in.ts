import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { clientIp, isSecure } from '../lib/address.ts'
import { doorOf } from '../lib/door.ts'
import { notFound } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { acceptLink, deviceOf, enter, enterCode, joinSignedIn, leaveHere, lookAtLink, writeWayBack, type Entry, type From } from '../services/logins.ts'
import { cookie } from '../services/sign-in.ts'

/** Before anybody is signed in. The only routes besides /health and Google's way back that answer without that. The steps are in services/sign-in.ts. */
export const inRoutes = new Hono()
const token = z.string().min(20).max(100), password = z.string().max(200), DAY = 86_400
const kept = (c: Context, name: Parameters<typeof cookie>[0]) => getCookie(c, cookie(name, isSecure(c)).name)
/** `seconds` 0 takes it away again. */
function keep(c: Context, name: Parameters<typeof cookie>[0], value: string, seconds: number) {
  const { name: called, options } = cookie(name, isSecure(c))
  if (seconds) setCookie(c, called, value, { ...options, maxAge: seconds }); else deleteCookie(c, called, options)
}
/** Where somebody comes from, for the list of devices, the log and the count of wrong tries. */
export const fromOf = (c: Context): From => ({ door: doorOf(c), ip: clientIp(c), device: deviceOf(c.req.header('user-agent')), known: kept(c, 'crm-known') })
function letIn(c: Context, entry: Entry) {
  keep(c, 'crm', entry.token, 30 * DAY)
  keep(c, 'crm-known', entry.known, 365 * DAY)
  keep(c, 'crm-step', '', 0)
  return c.json({ ok: true, ...(entry.at && { at: entry.at }) })
}
/** `code`: true when the six digits are still to come. */
inRoutes.post('/password', async c => {
  const { email, password: typed } = await body(c, z.object({ email: z.string().max(320), password })), got = await enter(email, typed, fromOf(c))
  if ('token' in got) return letIn(c, got)
  keep(c, 'crm-step', got.step, 5 * 60)
  return c.json({ code: true })
})
inRoutes.post('/code', async c => letIn(c, await enterCode(kept(c, 'crm-step'), (await body(c, z.object({ code: z.string().max(40) }))).code, fromOf(c))))
/** Whom a link is for, without using it up. */
inRoutes.post('/link', async c => c.json(await lookAtLink((await body(c, z.object({ token }))).token, kept(c, 'crm'))))
inRoutes.post('/accept', async c => {
  const b = await body(c, z.object({ token, password: password.optional(), email: z.string().trim().max(320).pipe(z.email('That is not an email address')).optional() }))
  if (b.password !== undefined) return letIn(c, await acceptLink(b.token, b.password, b.email, fromOf(c)))
  await joinSignedIn(b.token, kept(c, 'crm'), fromOf(c))
  return c.json({ ok: true })
})
/** At the computer itself: writes a file into the folder with the data that opens a page for a new password. */
inRoutes.post('/lost', c => { if (doorOf(c) !== 'home') throw notFound('Page'); return c.json({ file: writeWayBack() }) })
inRoutes.post('/out', async c => {
  await leaveHere(kept(c, 'crm'), clientIp(c))
  keep(c, 'crm', '', 0)
  // Drafts, recent searches and pictures of contacts are not left behind on a computer somebody shares.
  c.header('Clear-Site-Data', '"cache", "storage"')
  return c.json({ ok: true })
})
