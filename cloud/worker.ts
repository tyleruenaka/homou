import { booking } from './booking.ts'
import { formFile, forms } from './forms.ts'
import { fromSite, getDoc, page, readJson, same, type Ctx, type Env } from './store.ts'
import { click, open, unsubscribe } from './track.ts'
import { stats, visits, type VisitRules } from './visits.ts'
import { widget } from './widget.ts'

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
const PAGE = 500, AT_ONCE = 2_000_000

/** Where the CRM leaves what the page shows and collects what happened. */
async function sync(request: Request, env: Env, url: URL) {
  if (!(await same(request.headers.get('authorization') ?? '', `Bearer ${env.SYNC_KEY}`))) return json({ error: 'Not allowed' }, 401)
  const route = `${request.method} ${url.pathname}`
  if (route === 'GET /sync/pull') {
    const { results } = await env.DB.prepare('select n, kind, token, at, data from (select *, sum(length(data)) over (order by n) as size from (select * from events where n > ? order by n limit ?)) where size - length(data) < ? order by n').bind(Number(url.searchParams.get('after')) || 0, PAGE, AT_ONCE).all<{ data: string }>()
    return json({ now: Date.now(), events: results.map(r => ({ ...r, data: JSON.parse(r.data) })), more: results.length === PAGE || results.reduce((sum, r) => sum + r.data.length, 0) >= AT_ONCE })
  }
  if (route === 'POST /sync/ack') {
    const body = await readJson<{ ns: number[] }>(request, 1_000_000)
    if (!Array.isArray(body?.ns)) return json({ error: 'Bad request' }, 400)
    const { meta } = await env.DB.prepare('delete from events where n in (select value from json_each(?))').bind(JSON.stringify(body.ns)).run()
    return json({ deleted: meta.changes })
  }
  if (route === 'POST /sync/push') {
    const config = (await readJson<{ config: Record<string, unknown> }>(request, 1_000_000))?.config
    if (!config || typeof config !== 'object') return json({ error: 'Bad request' }, 400)
    const entries = Object.entries(config)
    if (entries.length) await env.DB.batch(entries.map(([key, value]) => value == null ? env.DB.prepare('delete from docs where key = ?').bind(key)
      : env.DB.prepare('insert into docs (key, value) values (?1, ?2) on conflict (key) do update set value = ?2').bind(key, JSON.stringify(value))))
    return json({ saved: entries.length })
  }
  if (route === 'GET /sync/stats') return json(await stats(env, url.searchParams))
  if (url.pathname === '/sync/form-file') return formFile(request, env, url)
  return json({ error: 'Not found' }, 404)
}

type Forwards = Record<string, { to: string; keepPath: boolean }>
async function forward(env: Env, url: URL) {
  const all = await getDoc<Forwards>(env, 'forwards'), found = all?.[url.hostname] ?? all?.[url.hostname.replace(/^www\./, '')]
  if (!found || !URL.canParse(found.to)) return null
  const to = new URL(found.to)
  if (found.keepPath) { to.pathname = `${to.pathname.replace(/\/$/, '')}${url.pathname}`; if (url.search) to.search = url.search }
  return to.hostname === url.hostname ? null : new Response(null, { status: 301, headers: { location: to.href, 'cache-control': 'public, max-age=3600' } })
}

async function route(given: Request, env: Env, ctx: Ctx): Promise<Response> {
  const { request, site } = await fromSite(given, env)
  const url = new URL(request.url), { pathname } = url, reading = request.method === 'GET' || request.method === 'HEAD'
  const [, what, token, n, signature, rest] = pathname.split('/')
  if (!site && !url.hostname.endsWith('.workers.dev')) { const there = await forward(env, url); if (there) return there }
  if (site && reading && !/^\/[fv](\/|$)/.test(pathname)) {
    const home = (await getDoc<VisitRules>(env, 'visits'))?.page
    if (home) return new Response(null, { status: 302, headers: { location: `${home}${pathname}${url.search}`, 'cache-control': 'public, max-age=300' } })
  }
  // "Your account has exceeded D1's free tier daily row write limit." Other limits do not go away at midnight.
  if (what === 'sync') return sync(request, env, url).catch(err => { if (/free tier daily/i.test(String(err))) return json({ error: 'Limit' }, 429); throw err })
  if (what === 'o' && reading && token?.endsWith('.gif') && n === undefined) return open(request, env, ctx, token.slice(0, -4))
  if (what === 'c' && reading && signature && rest === undefined) return click(request, env, ctx, token, n, signature, url.searchParams.get('u'))
  if (what === 'u' && token && n === undefined && (reading || request.method === 'POST')) return unsubscribe(request, env, token)
  if (/^\/b$|^\/(b|m)\/|^\/api\/book(\/|$)/.test(pathname)) {
    const answer = await booking(request, env, ctx)
    if (answer) return answer
  }
  if (/^\/(w\.js|w|w\/.*|join|privacy|terms)$/.test(pathname)) {
    const answer = await widget(request, env)
    if (answer) return answer
  }
  const own = await visits(request, env, ctx, pathname) ?? await forms(request, env, ctx, pathname)
  if (own) return own
  // Whoever checks the address of a business finds the page where people can write to it.
  if (pathname === '/' && reading && (await getDoc<{ on: boolean }>(env, 'widget'))?.on) return new Response(null, { status: 302, headers: { location: '/join', 'cache-control': 'no-store' } })
  if (pathname === '/' && reading) return page('Nothing to see here', '<p>This address is for links in emails and booking pages. Use the link you were sent.</p>')
  return page('Page not found', '<p>Check the link you were sent.</p>', 404)
}

export default {
  fetch: (request: Request, env: Env, ctx: Ctx): Promise<Response> => route(request, env, ctx).catch(err => {
    console.error(String(err))
    return page('Something went wrong', '<p>Try again in a minute.</p>', 500)
  }),
}
