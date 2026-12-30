import type { SiteRedirect } from '../shared/sites.ts'
import type { Visitor } from './store.ts'

type Fetcher = { fetch(request: Request): Promise<Response> }
export type SiteEnv = { ASSETS: Fetcher; PAGE: Fetcher; SITE_KEY: string }
export type SiteData = { id: string; mark: string; redirects: SiteRedirect[]; away?: boolean }

const OWN = '/_homou', HERE = `${OWN}/here`
const encoded = (path: string) => { try { return new URL(path, 'https://site.invalid').pathname.toLowerCase() } catch { return path } }
const pathOf = (path: string) => encoded(path).replace(/(.)\/+$/, '$1')

export function leadsTo(redirects: SiteRedirect[], url: URL): string | null {
  const path = pathOf(url.pathname), rules = redirects.map(({ from, to }) => { const [at, asked] = from.split(/\?(.*)/s); return { at, to, start: encoded(at.slice(0, -1)), open: at.endsWith('*'), asked: [...new URLSearchParams(asked)] } })
    .filter(r => r.asked.every(([name, value]) => url.searchParams.getAll(name).some(v => v === value || value === '*'))).sort((a, b) => b.asked.length - a.asked.length)
  const exact = rules.find(r => !r.open && pathOf(r.at) === path), found = exact ?? rules.filter(r => r.open && `${path}/`.startsWith(r.start)).sort((a, b) => b.at.length - a.at.length)[0]
  if (!found) return null
  const rest = exact ? '' : url.pathname.slice(found.start.length).replace(/^\/+/, ''), more = new URLSearchParams(url.search)
  for (const [name] of found.asked) more.delete(name)
  try {
    const target = new URL(found.to.replace('*', () => rest), url.origin)
    if (!target.search) target.search = found.asked.length ? String(more) : url.search
    return target.href === url.href || (found.to.startsWith('/') && target.origin !== url.origin) ? null : target.href
  } catch { return null }
}

function passOn(request: Request & { cf?: Record<string, unknown> }, url: URL, data: SiteData, key: string): Request {
  const headers = new Headers(request.headers), cf = request.cf ?? {}, text = (name: string) => String(cf[name] ?? '')
  const visitor: Visitor = { ip: headers.get('cf-connecting-ip') ?? '', country: text('country'), region: text('region'), city: text('city') }
  headers.set('x-homou-site', data.id)
  headers.set('x-homou-key', key)
  headers.set('x-homou-visitor', encodeURIComponent(JSON.stringify(visitor)))
  return new Request(`${url.origin}${url.pathname.slice(OWN.length)}${url.search}`, { method: request.method, headers, body: request.body, redirect: 'manual', duplex: 'half' } as RequestInit)
}

const plain = (text: string, status: number) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })

export const site = (data: SiteData) => ({
  async fetch(request: Request, env: SiteEnv): Promise<Response> {
    const url = new URL(request.url), reading = request.method === 'GET' || request.method === 'HEAD'
    if (url.protocol === 'http:') { url.protocol = 'https:'; return new Response(null, { status: reading ? 301 : 308, headers: { location: url.href } }) }
    if (url.pathname === HERE) return plain(data.mark, 200)
    if (url.pathname.startsWith(`${OWN}/`)) return url.pathname.startsWith(`${OWN}/sync`) ? plain('Not found', 404) : env.PAGE.fetch(passOn(request, url, data, env.SITE_KEY)).catch(() => plain('This does not work right now. Try again in a few minutes.', 503))
    const asking = reading ? data.redirects.filter(r => r.from.includes('?')) : [], first = leadsTo(asking, url), there = asking.length && !first ? await env.ASSETS.fetch(request) : null
    if (there && there.status !== 404) return there
    const location = first ?? (reading ? leadsTo(data.redirects, url) : null)
    if (location) return new Response(null, { status: 301, headers: { location, 'cache-control': 'public, max-age=3600' } })
    const lost = await env.ASSETS.fetch(new Request(`${url.origin}/404`)), status = data.away ? 503 : 404
    return lost.ok ? new Response(lost.body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(data.away && { 'retry-after': '86400' }) } }) : plain('Page not found', 404)
  },
})
