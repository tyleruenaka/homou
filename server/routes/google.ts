import { randomBytes } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { SignInView } from '../../shared/views.ts'
import { isSecure } from '../lib/address.ts'
import { changed } from '../lib/bus.ts'
import { visitorOf } from '../lib/door.ts'
import { AppError, notConnected } from '../lib/errors.ts'
import { body } from '../lib/http.ts'
import { BASE, WORKSPACE } from '../lib/paths.ts'
import { accountIds, addressAdded, describeProblem, finishSignIn, handedBy, handOver, inAccount, signInView, takeOver, type Began } from '../providers/google-auth.ts'
import { checkGoogle, googleStatus, updateGoogleSettings } from '../providers/google-sync.ts'
import { assertProved } from '../services/logins.ts'
import { connectAccount, saveGoogleApp } from '../services/mailboxes.ts'
import { newToken } from '../services/sign-in.ts'

/** What the Google window shows at the end. The screen that opened it tells the rest, so it closes itself. */
function done(c: Context, title: string, text: string, next?: { href: string; label: string }) {
  const nonce = randomBytes(16).toString('base64'), escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  c.header('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`)
  return c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style nonce="${nonce}">
:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-content:center;gap:6px;padding:24px;box-sizing:border-box;text-align:center;font:15px/1.5 ui-sans-serif,system-ui,sans-serif}h1{margin:0;font-size:17px;font-weight:600}p{margin:0;opacity:.65;max-width:24rem}a{justify-self:center;margin-top:14px;padding:9px 18px;border-radius:8px;background:CanvasText;color:Canvas;text-decoration:none;font-weight:500}
</style><body><h1>${escape(title)}</h1><p>${escape(text)}</p>${next ? `<a href="${escape(next.href).replace(/"/g, '&quot;')}">${escape(next.label)}</a>` : `<script nonce="${nonce}">setTimeout(() => close(), 700)</script>`}</body></html>`)
}
const outcome = (c: Context, v: SignInView) => (v.state === 'connected' ? done(c, `${v.email} is connected`, 'You can close this window and go back to the CRM.') : done(c, 'This did not work yet', 'Close this window and go back to the CRM. It says what to do next.'))

export const googleRoutes = new Hono()
googleRoutes.get('/status', c => c.json(googleStatus(visitorOf(c).door)))
googleRoutes.post('/app', async c => c.json(await saveGoogleApp(await body(c, z.object({ pasted: z.string().max(20_000), clientId: z.string().max(5_000), clientSecret: z.string().max(5_000), personal: z.boolean() }).partial()), visitorOf(c).door)))
/** The owner added the outside address at Google. */
googleRoutes.post('/address', c => { addressAdded(); return c.json(googleStatus(visitorOf(c).door)) })
/** What tells the browser a sign-in was begun in from any other. With https the browser itself holds a name like this to one address. */
const browserCookie = (c: Context) => `${isSecure(c) ? '__Host-' : ''}crm-google${WORKSPACE && `-${WORKSPACE}`}`
function mark(c: Context): string {
  const browser = newToken()
  setCookie(c, browserCookie(c), browser, { path: '/', httpOnly: true, secure: isSecure(c), sameSite: 'Lax', maxAge: 15 * 60 })
  return browser
}
/** Where a sign-in at Google begins. It only goes on in the same browser. */
export function began(c: Context): Began {
  const { door } = visitorOf(c)
  return { door, browser: door === 'team' ? mark(c) : undefined }
}
/**
 * Opened in a window of its own. `tag` is any name, and `GET /google/open/:tag` says how that sign-in goes. `mine`: it is for whoever asks and not for the team. At the
 * computer itself there is no cookie: the desktop app begins there and comes back in the ordinary browser.
 */
function open(c: Context): string {
  const { tag, account, email, calendar, mine } = c.req.query()
  assertProved(visitorOf(c))
  return connectAccount({ tag: String(tag), account: account || undefined, email: email || undefined, calendar: calendar === 'true', mine: mine === 'true', began: began(c) })
}
googleRoutes.get('/open', c => {
  try { return c.redirect(open(c)) } catch (err) {
    if (err instanceof AppError) return done(c, 'This did not work yet', err.message)
    throw err
  }
})
/** The same for the desktop app while the CRM runs online: a page for the ordinary browser, where nobody is signed in. */
googleRoutes.post('/open', c => c.json({ url: handOver(open(c)) }))
/** Says whose sign-in it is first. Otherwise somebody could be sent a link that puts their mailbox into the name of another. */
googleRoutes.get('/go', c => {
  const ticket = c.req.query('ticket') ?? '', who = handedBy(ticket), late = () => done(c, 'This link is not good any more', 'Go back to Homou and start again there.', { href: `${BASE}/`, label: 'Open Homou' })
  if (!who) return late()
  if (c.req.query('yes') !== '1') return done(c, 'Connect a Google account to Homou', `It is connected for ${who.name}. Go on only if you just started this in Homou yourself.`, { href: `${BASE}/api/google/go?ticket=${encodeURIComponent(ticket)}&yes=1`, label: 'Go on to Google' })
  const url = takeOver(ticket, mark(c))
  return url ? c.redirect(url) : late()
})
googleRoutes.get('/open/:tag', c => c.json(signInView(c.req.param('tag'))))
googleRoutes.get('/callback', async c => {
  const result = await finishSignIn({ code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') }, getCookie(c, browserCookie(c)))
  return typeof result === 'string' ? c.redirect(result) : outcome(c, result)
})
googleRoutes.patch('/settings', async c => {
  updateGoogleSettings(await body(c, z.object({ signatureFromCrm: z.boolean(), inviteGuests: z.boolean() }).partial()))
  return c.json(googleStatus(visitorOf(c).door))
})
googleRoutes.post('/sync', async c => {
  const ids = accountIds()
  if (!ids.length) throw notConnected('google')
  const problems = (await Promise.all(ids.map(id => inAccount(id, async () => { const problem = await checkGoogle(); return problem && describeProblem(problem).message })))).filter(Boolean)
  changed('mailboxes')
  if (problems.length) throw new AppError(problems[0]!, { status: 502, code: 'google' })
  return c.json({ ok: true })
})
