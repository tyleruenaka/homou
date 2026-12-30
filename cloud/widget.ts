import type { WidgetDoc, WidgetEvent, WidgetPicture } from '../shared/widget.ts'
import { clean, EMAIL, isPhone, newTicket, sealOf, ticketAge, tooManyTries, wordsIn } from './booking.ts'
import { privacyHtml, termsHtml } from './legal.ts'
import { room } from './share.ts'
import { getDoc, page, readJson, tooMany, type Env } from './store.ts'
import { chatScript, joinHtml, type FormData as ChatData, type Links } from './widget-page.ts'

const DAY = 86_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** One connection can send this many an hour, and all together leave only so many here before the CRM comes to collect them. */
const PER_HOUR = 20, ALTOGETHER = 3_000
const TICKET = 'chat'

// Websites on any address may ask. Nothing here knows who is asking, so there is nothing to give away.
const OPEN = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'x-content-type-options': 'nosniff' }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { ...OPEN, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
const problem = (error: string, status = 400, more: object = {}) => json({ error, ...more }, status)
const ODD = 'Something in the form did not look right. Reload the page and try again.'

const linksOf = (doc: WidgetDoc, origin: string): Links => ({ privacy: doc.privacyUrl || `${origin}/privacy`, terms: doc.termsUrl || `${origin}/terms` })
async function chatData(env: Env, doc: WidgetDoc, origin: string, mode: ChatData['mode']): Promise<ChatData> {
  const { business, color, ink, side, theme, greeting, intro, thanks, texts, phone, email } = doc, links = linksOf(doc, origin)
  return { mode, api: origin, business, color, ink, side, theme, greeting, intro, thanks, texts, phone, email, links, picture: doc.picture && `${origin}/w/picture/${doc.picture}`, seal: await sealOf(env, texts, links) }
}

async function script(env: Env, doc: WidgetDoc | null, origin: string) {
  const code = doc?.on ? chatScript(await chatData(env, doc, origin, 'chat')) : '/* The chat is switched off. */'
  return new Response(code, { headers: { ...OPEN, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300, stale-while-revalidate=3600' } })
}
async function picture(env: Env, version: string) {
  const [doc, p] = await Promise.all([getDoc<WidgetDoc>(env, 'widget'), getDoc<WidgetPicture>(env, 'widget_picture')])
  if (!p || doc?.picture !== version) return new Response(null, { status: 404, headers: OPEN })
  return new Response(Uint8Array.from(atob(p.data), c => c.charCodeAt(0)), { headers: { ...OPEN, 'content-type': p.type, 'cache-control': 'public, max-age=31536000, immutable', 'content-security-policy': "default-src 'none'" } })
}

/** Only where it was. What comes after a question mark can say who somebody is. */
function pageOf(given: unknown, request: Request) {
  const from = request.headers.get('origin'), sure = from && URL.canParse(from) ? new URL(from).origin : null
  if (typeof given !== 'string' || !URL.canParse(given)) return sure ?? ''
  const { origin, pathname, protocol } = new URL(given)
  return !/^https?:$/.test(protocol) || (sure && sure !== origin) ? sure ?? '' : `${origin}${pathname}`.slice(0, 500)
}
const zone = (v: unknown) => { try { return typeof v === 'string' && v ? new Intl.DateTimeFormat('en-US', { timeZone: v }).resolvedOptions().timeZone : '' } catch { return '' } }

async function receive(env: Env, request: Request, doc: WidgetDoc, given: Record<string, unknown> | null, own: boolean): Promise<Response> {
  if (!given || typeof given !== 'object' || Array.isArray(given) || given.extra) return problem(ODD)
  const age = await ticketAge(env, TICKET, given.ticket)
  if (age === null || age > DAY / 2) return problem('This page was open for a long time. Try again.', 409, { code: 'stale', ticket: await newTicket(env, TICKET) })
  if (age < 2_000) return problem('That was very fast. Try again.', 409, { code: 'stale', ticket: given.ticket })
  const words = await wordsIn(env, given), id = String(given.id)
  if (!words || !UUID.test(id)) return problem(ODD)

  const name = clean(given.name, 120), message = clean(given.message, 3_000, true), errors: Record<string, string> = {}
  const phone = doc.phone === 'off' ? '' : clean(given.phone, 40), email = doc.email === 'off' ? '' : clean(given.email, 254).toLowerCase()
  const ticked = (v: unknown) => doc.phone !== 'off' && (v === 'yes' || v === true), info = ticked(given.info), marketing = ticked(given.marketing)
  if (!name) errors.name = 'Fill in your name'
  else if (/:\/\/|www\.|\.[a-z]{2,}\//i.test(name)) errors.name = 'Only your name, without links'
  if (phone ? !isPhone(phone) : doc.phone === 'required') errors.phone = phone ? 'Add the area code, or start with + and the country code' : 'Fill in your phone number'
  else if (!phone && (info || marketing)) errors.phone = 'Add your phone number to get texts'
  if (email ? !EMAIL.test(email) : doc.email === 'required') errors.email = email ? 'This does not look like an email address' : 'Fill in your email'
  if (!phone && !email && !errors.phone && !errors.email) errors[doc.email === 'off' ? 'phone' : 'email'] = 'Add an email or a phone number, so we can answer'
  if (!message && !info && !marketing) errors.message = 'Write a message'
  if (Object.keys(errors).length) return problem('Check the fields that are marked.', 422, { errors })
  if (!(await room(env, request, 'chat', 8)) || await tooManyTries(request, env, 'chat', PER_HOUR)) return problem('Too many messages from your connection. Wait an hour, or contact us another way.', 429)

  const yes = info || marketing, h = request.headers
  const news: WidgetEvent = {
    id, name, phone, email, message, own, page: own ? `${new URL(request.url).origin}/join` : pageOf(given.page, request), timezone: zone(given.timezone),
    agreed: phone ? { info, marketing, ...words, ...(yes && { ip: h.get('cf-connecting-ip') ?? '', browser: clean(h.get('user-agent'), 200) }) } : null,
  }
  // The same one again means that our answer got lost on the way.
  const { meta } = await env.DB.prepare(`insert into events (kind, token, at, data) select 'widget', ?1, ?2, ?3
    where not exists (select 1 from events where token = ?1 and kind = 'widget') and (select count(*) from events where kind = 'widget') < ${ALTOGETHER}`).bind(id, Date.now(), JSON.stringify(news)).run()
  if (!meta.changes && !(await env.DB.prepare("select 1 as here from events where token = ? and kind = 'widget'").bind(id).first())) return problem(`We cannot take messages here right now.${doc.contact.email ? ` Write to ${doc.contact.email} instead.` : ''}`, 503)
  return json({ ok: true })
}

const nonce = () => crypto.randomUUID().replaceAll('-', '')
const html = (request: Request, body: string, n: string, more = '') => new Response(request.method === 'HEAD' ? null : body, { headers: {
  'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-content-type-options': 'nosniff', 'cross-origin-opener-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': `default-src 'none'; img-src 'self' data:; style-src 'nonce-${n}'; base-uri 'none'; frame-ancestors 'none'; ${more}`,
} })
const closed = () => page('This page is not open', '<p>Check the link, or ask the person who sent it for a new one.</p>', 404)

/** The chat, its page /join, and the privacy policy and terms. Null is "page not found". */
export async function widget(request: Request, env: Env): Promise<Response | null> {
  const { pathname, origin } = new URL(request.url), reading = request.method === 'GET' || request.method === 'HEAD', posting = request.method === 'POST'
  const chat = pathname === '/w' || pathname.startsWith('/w/')
  if (request.method === 'OPTIONS' && chat) return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } })
  if (!reading && !posting) return null
  if (tooMany(request, posting ? 'chat' : 'chat look', posting ? 15 : 240)) return chat ? problem('Too many messages. Wait a minute and try again.', 429) : page('Too many visits', '<p>Wait a minute and try again.</p>', 429)
  if (reading && pathname.startsWith('/w/picture/')) return picture(env, pathname.slice(11))
  if (reading && pathname === '/w/start') return json({ ticket: await newTicket(env, TICKET) })
  const doc = await getDoc<WidgetDoc>(env, 'widget')
  if (reading && pathname === '/w.js') return script(env, doc, origin)
  if (posting && pathname === '/w') return doc?.on ? receive(env, request, doc, await readJson(request, 20_000), false) : problem('This chat is not open any more.', 404)
  if (pathname === '/join') {
    if (!doc?.on) return closed()
    if (posting) {
      // Sent by the browser itself, where no script runs.
      if (!/urlencoded/.test(request.headers.get('content-type') ?? '')) return receive(env, request, doc, await readJson(request, 20_000), true)
      const text = await request.text(), answer = await receive(env, request, doc, text.length > 60_000 ? null : { ...Object.fromEntries(new URLSearchParams(text)) }, true)
      if (answer.ok) return page('Thank you', `<p>${doc.thanks ? doc.thanks.replace(/&/g, '&amp;').replace(/</g, '&lt;') : 'We got it.'}</p>`)
      const said = await answer.json() as { error: string; errors?: Record<string, string> }
      return page(said.error.replace(/\.$/, ''), `<p>${Object.values(said.errors ?? {}).join('. ')}</p><p>Go back and try again.</p>`, answer.status)
    }
    const n = nonce(), data = { ...await chatData(env, doc, origin, 'page'), id: crypto.randomUUID(), ticket: await newTicket(env, TICKET) }
    return html(request, joinHtml(data, { legal: doc.legal, ...doc.contact }, n), n, `script-src 'nonce-${n}'; connect-src 'self'; form-action 'self'`)
  }
  if (reading && doc && (pathname === '/privacy' || pathname === '/terms')) {
    const theirs = pathname === '/privacy' ? doc.privacyUrl : doc.termsUrl, n = nonce()
    return theirs ? new Response(null, { status: 302, headers: { location: theirs, 'cache-control': 'no-store' } }) : html(request, (pathname === '/privacy' ? privacyHtml : termsHtml)(doc, linksOf(doc, origin), n), n)
  }
  return null
}
