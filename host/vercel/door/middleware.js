// In front of everything: sends each request on to the machine the CRM runs in right now. Answers and uploads go through as they come, nothing is kept here.
export const config = { runtime: 'nodejs', matcher: ['/((?!api/homou-door|homou-app-).*)'] }

const SECRET = process.env.HOMOU_DOOR
let known = null
/** Asked again after a while, because the machine changes about once a day. Everybody who comes meanwhile waits for the same answer. */
function where(origin) {
  if (known && known.until > Date.now()) return known.said
  const before = known?.said
  known = { until: Date.now() + 60_000, said: fetch(new URL('/api/homou-door?do=where', origin), { headers: { authorization: `Bearer ${SECRET}` }, signal: AbortSignal.timeout(20_000) }).then(async r => (r.ok ? r.json() : { stuck: true, ...((await r.json().catch(() => ({}))).code === 'supabase' && await before) })).catch(() => ({})) }
  const mine = known
  void mine.said.then(({ url, home }) => { mine.until = Date.now() + (url || home ? 15_000 : 500) })
  return mine.said
}
const headers = { 'cache-control': 'no-store', 'retry-after': '3' }
const page = (title, text, more = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">${more}<title>${title}</title><style>body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0 24px;text-align:center}h1{font-size:18px;margin:0 0 6px}p{margin:0;opacity:.65}</style><main><h1>${title}</h1><p>${text}</p></main></html>`
const STARTING = page('One moment', 'The CRM is starting. This page comes back by itself.', '<meta http-equiv="refresh" content="3">')
const STUCK = page('This CRM cannot start right now', 'Nothing is lost. Its owner sees why on the computer it was put online from. This page looks again by itself.', '<meta http-equiv="refresh" content="15">')
// The same words as in server/host/online.ts.
const GONE = page('This CRM is not here any more', 'It runs on the computer of its owner again.')

export default async function door(request) {
  const at = new URL(request.url), { url, home, stuck } = await where(at.origin), path = at.pathname.replace(/^\/w\/[^/]+(?=\/)/, ''), isData = path.startsWith('/api/')
  if (!url) return isData ? Response.json({ error: home ? 'This CRM is not here any more. It runs on the computer of its owner again.' : 'The CRM is starting. One moment.', code: 'away' }, { status: 503, headers }) : new Response(home ? GONE : stuck ? STUCK : STARTING, { status: 503, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } })
  const inner = new Headers(request.headers)
  // Written here and nowhere else, so nobody can say that he is somebody else.
  for (const name of [...inner.keys()]) if ((name.startsWith('x-homou-') && !(name === 'x-homou-workspace' && at.pathname.startsWith('/api/host/'))) || name === 'host' || name === 'connection') inner.delete(name)
  inner.set('x-homou-door', SECRET)
  inner.set('x-homou-host', at.host)
  inner.set('x-homou-ip', request.headers.get('x-real-ip') ?? '')
  // What AI writes can take longer than the two minutes a request may be passed on for, so it goes through the function.
  const long = request.method === 'POST' && /^\/api\/(ai\/|workflows\/[^/]+\/test$)/.test(path)
  if (long) inner.set('x-homou-to', url + at.pathname + at.search)
  const out = new Headers({ 'x-middleware-rewrite': long ? new URL('/api/homou-door?do=pass', at.origin).href : url + at.pathname + at.search })
  for (const [name, value] of inner) out.set(`x-middleware-request-${name}`, value)
  out.set('x-middleware-override-headers', [...inner.keys()].join(','))
  return new Response(null, { headers: out })
}
