import { room } from './share.ts'
import { escape, getDoc, page, signed, tooMany, type Ctx, type Env } from './store.ts'

const TOKEN = /^[\w-]{12,40}$/
/** One email can only leave this many marks before the CRM comes to collect them, and all emails together only so many. */
const PER_EMAIL = 40, ALTOGETHER = 20_000
const KEEP_DAYS = 90
const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0))

/** Opens and clicks nobody collected for three months. Bookings and unsubscribes wait for as long as it takes. Only looks at the oldest, to stay cheap. */
export const cleanUp = (env: Env) => env.DB.prepare("delete from events where n < (select min(n) from events) + 1000 and kind in ('open', 'click') and at < ?").bind(Date.now() - KEEP_DAYS * 86_400_000).run()

/** Writes down what happened, when, the kind of program and the name of its network. Nothing about who it was. */
async function note(request: Request, env: Env, kind: 'open' | 'click', token: string, link?: number) {
  // Nobody reads an email with a HEAD request.
  if (request.method === 'HEAD' || tooMany(request, 'track', 300) || !(await room(env, request, 'opens', 4))) return
  const h = request.headers, cf = (request as { cf?: { asOrganization?: string } }).cf
  const data = { link, ua: (h.get('user-agent') ?? '').slice(0, 200), net: (cf?.asOrganization ?? '').slice(0, 80), pre: /prefetch|preview/i.test(`${h.get('purpose')} ${h.get('sec-purpose')} ${h.get('x-purpose')} ${h.get('x-moz')}`) || undefined }
  await env.DB.prepare(`insert into events (kind, token, at, data) select ?1, ?2, ?3, ?4
    where (select count(*) from events where token = ?2) < ${PER_EMAIL} and coalesce((select max(n) from events) - (select min(n) from events), 0) < ${ALTOGETHER}`).bind(kind, token, Date.now(), JSON.stringify(data)).run()
  if (Math.random() < 0.01) await cleanUp(env)
}
/** Counting never gets in the way of the reader. */
const quietly = (ctx: Ctx, job: Promise<unknown>) => ctx.waitUntil(job.catch(err => console.error(String(err))))

export function open(request: Request, env: Env, ctx: Ctx, token: string) {
  if (TOKEN.test(token)) quietly(ctx, note(request, env, 'open', token))
  return new Response(request.method === 'HEAD' ? null : GIF, { headers: { 'content-type': 'image/gif', 'content-length': String(GIF.length), 'cache-control': 'no-store, no-cache, private, max-age=0', pragma: 'no-cache', 'x-robots-tag': 'noindex' } })
}

/** What the CRM signs for a counted link. */
export const linkText = (token: string, n: number | string, url: string) => `${token}\n${n}\n${url}`
/** Only goes where the CRM said this very link goes, so nobody can use it to send people somewhere else. */
export async function click(request: Request, env: Env, ctx: Ctx, token: string, n: string, signature: string, url: string | null) {
  if (!url || !TOKEN.test(token) || !/^\d{1,3}$/.test(n) || !/^https?:\/\//i.test(url) || !(await signed(env, linkText(token, n, url), signature))) return page('This link is not complete', '<p>Go back to the email and click it again.</p>', 400)
  quietly(ctx, note(request, env, 'click', token, Number(n)))
  return new Response(null, { status: 302, headers: { location: new URL(url).href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' } })
}

export async function unsubscribe(request: Request, env: Env, token: string) {
  if (!TOKEN.test(token)) return page('This link is not complete', '<p>Go back to the email and click it again.</p>', 400)
  if (request.method === 'POST') {
    if (tooMany(request, 'unsubscribe', 60)) return page('Too many tries', '<p>Wait a minute and try again.</p>', 429)
    const sorry = () => page('That did not work', '<p>Reply to the email with the word "stop" instead, and you will not hear from us again.</p>', 503)
    try {
      if (!(await room(env, request, 'unsubscribe', 4))) return sorry()
      await env.DB.prepare("insert into events (kind, token, at, data) select 'unsubscribe', ?1, ?2, '{}' where not exists (select 1 from events where token = ?1 and kind = 'unsubscribe')").bind(token, Date.now()).run()
    } catch (err) {
      console.error(String(err))
      return sorry()
    }
    return page('You are unsubscribed', '<p>You will not get these emails any more.</p>')
  }
  const from = (await getDoc<{ name?: string }>(env, 'page').catch(() => null))?.name
  return page('Stop getting these emails?', `<p>${from ? `${escape(from)} will not email you again.` : 'We will not email you again.'}</p><form method="post"><button>Unsubscribe</button></form>`)
}
