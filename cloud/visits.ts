import type { FormDoc } from '../shared/forms.ts'
import type { VisitSource } from '../shared/sites.ts'
import { daysOver, room, SHARE } from './share.ts'
import { getDoc, networkOf, readJson, tooMany, visitorOf, type Ctx, type Env } from './store.ts'

export { VISIT_TABLES } from './store.ts'
export type VisitRules = { timezone: string; page: string | null }
export type Told = Partial<Pick<VisitSource, 'landing' | 'referrer' | 'source' | 'medium' | 'tag' | 'term' | 'content' | 'click' | 'pages' | 'page'>>
export type Beacon = { p?: string; v?: boolean; s?: number; g?: string[]; f?: string; came?: Told; touch?: boolean }

const MINUTE = 60_000, AWAY = 30 * MINUTE, NOW = 5 * MINUTE, KEEP_DAYS = 396, GOALS = 10, PATHS = 1_000, NAMES = 50, PAGES = 100
const BOT = /(?<!cu)bot\b|bot[/;_-]|crawl|spider|slurp|scrap|headless|phantom|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|preview|facebookexternalhit|whatsapp\/|curl|wget|python|java\/|okhttp|axios|node-fetch|undici|go-http|libwww|ahrefs|semrush|dataprovider|google-|googleother|mediapartners/i
const GOAL = /^(call|text|email|chat|booking|book|form:[\w-]{1,40})$/, STEP = /^(view|start|sent|seconds|step:[\w-]{1,40})$/, FORM = /^[\w-]{1,40}$/
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\p{C}/gu, '').trim().slice(0, max) : '')
const whole = (v: unknown, max: number) => (typeof v === 'number' && v > 0 ? Math.min(max, Math.round(v)) : 0)

const KNOWN: [name: string, medium: string, match: RegExp][] = [
  ['ChatGPT', 'ai', /chatgpt|openai/], ['Perplexity', 'ai', /perplexity/], ['Claude', 'ai', /\bclaude\b/], ['Gemini', 'ai', /\bgemini\b/], ['Copilot', 'ai', /\bcopilot\b/],
  ['Newsletter', 'email', /news-?letter/], ['Email', 'email', /^mail\.|mail\.(google|yahoo|proton)|outlook\.|android\.gm\b|^e-?mail$/],
  ['Google', 'search', /(^|\.)google\.|^google$|^adwords$|googlequicksearchbox/], ['Bing', 'search', /(^|\.)bing\.com$|^bing$/], ['DuckDuckGo', 'search', /duckduckgo/], ['Yahoo', 'search', /(^|\.)yahoo\.|^yahoo$/], ['Brave', 'search', /^search\.brave/], ['Ecosia', 'search', /ecosia/],
  ['Instagram', 'social', /instagram|^ig$/], ['Facebook', 'social', /facebook|^fb$|^m\.me$|^meta$/], ['X', 'social', /^t\.co$|(^|\.)(x|twitter)\.com$|^(x|twitter)$/], ['LinkedIn', 'social', /linkedin|^lnkd\.in$/], ['YouTube', 'social', /youtube|^youtu\.be$/], ['TikTok', 'social', /tiktok/],
  ['Pinterest', 'social', /pinterest/], ['Reddit', 'social', /reddit/], ['Threads', 'social', /^(l\.)?threads(\.(net|com))?$/], ['Nextdoor', 'social', /nextdoor/], ['WhatsApp', 'social', /whatsapp|^wa\.me$/], ['Yelp', 'social', /(^|\.)yelp\.|^yelp$/],
]
const INSIDE: [RegExp, string][] = [[/Instagram/, 'instagram'], [/FBA[NV]|FB_IAB/, 'facebook'], [/musical_ly|BytedanceWebview|TikTok/, 'tiktok'], [/LinkedInApp/, 'linkedin'], [/Pinterest\//, 'pinterest'], [/\bGSA\//, 'google']]
const ADS: Record<string, string> = { gclid: 'google', gbraid: 'google', wbraid: 'google', msclkid: 'bing', ttclid: 'tiktok' }
const PAID = /^(cpc|ppc|cpm|cpv|ads?|display|retargeting|paid\b.*|paid_.*)$/i

export function sourceOf(came: Told, ua = ''): { source: string; medium: string } {
  const said = text(came.source, 60), medium = text(came.medium, 60), referrer = text(came.referrer, 200).toLowerCase(), click = text(came.click, 20).split('=')[0]
  const from = said.toLowerCase() || ADS[click] || (referrer ? referrer.replace(/^www\./, '') : click === 'fbclid' ? 'facebook' : INSIDE.find(([match]) => match.test(ua))?.[1] ?? '')
  if (!from && /mail/i.test(medium)) return { source: 'Newsletter', medium }
  if (!from) return { source: 'Direct', medium: medium || 'direct' }
  const known = KNOWN.find(([, , match]) => match.test(from)), paid = !!ADS[click] || PAID.test(medium)
  const name = /^e-?mail$/i.test(medium) && known?.[1] !== 'email' ? 'Newsletter' : known?.[0] ?? (said || from)
  return { source: paid ? `${name} ads` : name, medium: medium || (paid ? 'ad' : known?.[1] ?? 'link') }
}
export function deviceOf(ua: string, touch = false) {
  const device = /iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) || (touch && /Macintosh/.test(ua)) ? 'Tablet' : /Mobi|iPhone|iPod|Android/i.test(ua) ? 'Phone' : 'Computer'
  const browser = ([[/Instagram/, 'Instagram app'], [/FBA[NV]|FB_IAB/, 'Facebook app'], [/musical_ly|BytedanceWebview/, 'TikTok app'], [/\bGSA\//, 'Google app'], [/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']] as [RegExp, string][]).find(([match]) => match.test(ua))?.[1] ?? 'Other'
  return { device, browser }
}
const placeOf = ({ city, region, country }: { city: string; region: string; country: string }) => (city ? [city, ['US', 'CA', 'AU'].includes(country) ? region : ''].filter(Boolean).join(', ') : '')
const pathOf = (v: unknown) => { const path = text(v, 300).split(/[?#]/)[0].replace(/(\/index)?\.html$/, '').replace(/(.)\/+$/, '$1'); return path.startsWith('/') ? path.slice(0, 200) : path === '' && typeof v === 'string' ? '/' : '' }
export function visitOf(request: Request, given: unknown): VisitSource | null {
  if (!given || typeof given !== 'object' || Array.isArray(given)) return null
  const came = given as Told, ua = request.headers.get('user-agent') ?? '', { country, city } = visitorOf(request)
  const page = text(came.page, 500).split(/[?#]/)[0]
  return { page: /^https?:\/\//i.test(page) ? page : '', landing: pathOf(came.landing), referrer: text(came.referrer, 200), ...sourceOf(came, ua), tag: text(came.tag, 100), term: text(came.term, 100), content: text(came.content, 100), click: text(came.click, 300), country, city, device: deviceOf(ua).device, pages: whole(came.pages, 1_000) || 1 }
}

const kept = new Map<string, { at: number; value: unknown }>()
export async function remembered<T>(key: string, minutes: number, get: () => Promise<T>): Promise<T> {
  const known = kept.get(key)
  if (known && Date.now() - known.at < minutes * MINUTE) return known.value as T
  if (kept.size > 200) kept.clear()
  const value = await get()
  kept.set(key, { at: Date.now(), value })
  return value
}
const dayIn = (timezone: string, at = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
const today = async (env: Env) => dayIn((await remembered('rules', 5, () => getDoc<VisitRules>(env, 'visits')))?.timezone || 'UTC')
const saltOf = (env: Env, day: string) => remembered(`salt ${day}`, 60 * 24, async () => {
  const fresh = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
  await env.DB.batch([env.DB.prepare('insert into visit_salts (day, salt) values (?, ?) on conflict do nothing').bind(day, fresh), env.DB.prepare('delete from visit_salts where day < ?').bind(day)])
  return (await env.DB.prepare('select salt from visit_salts where day = ?').bind(day).first<{ salt: string }>())!.salt
})
async function fingerprint(salt: string, site: string, network: string, ua: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode([salt, site, network, ua].join('\n')))
  return btoa(String.fromCharCode(...new Uint8Array(hash).slice(0, 9))).replace(/\+/g, '-').replace(/\//g, '_')
}

const KINDS = { source: 'source', tag: 'tag', country: 'country', place: 'place || char(10) || country', device: 'device', browser: 'browser' }
export async function addUp(env: Env, site: string, today: string) {
  const late = await env.DB.prepare('select day from visits where site = ? and day < ? order by day limit 1').bind(site, today).first<{ day: string }>()
  if (!late) return
  const { n } = (await env.DB.prepare('select (select count(*) from visits where site = ?1 and day = ?2) + (select count(*) from visit_pages where site = ?1 and day = ?2) as n').bind(site, late.day).first<{ n: number }>())!
  if (!(await room(env, null, 'visits', Math.min(n * 7, n + 700, SHARE.visits[0] / 2)))) return
  const old = new Date(Date.parse(late.day) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10), on = (sql: string, day = late.day) => env.DB.prepare(sql).bind(site, day)
  await env.DB.batch([
    on(`insert into visit_days (site, day, visitors, visits, views, seconds, bounced) select site, day, count(distinct visitor), count(*), sum(views), (select coalesce(sum(seconds), 0) from visit_pages where site = ?1 and day = ?2), sum(views < 2 and goals = 0) from visits where site = ?1 and day = ?2
      on conflict (site, day) do update set visitors = visitors + excluded.visitors, visits = visits + excluded.visits, views = views + excluded.views, seconds = excluded.seconds, bounced = bounced + excluded.bounced`),
    ...Object.entries(KINDS).map(([kind, name]) => on(`insert into visit_names (site, kind, day, name, visits) select site, '${kind}', day, ${name}, count(*) from visits where site = ?1 and day = ?2 and ${kind} != '' group by 4 order by 5 desc limit ${NAMES} on conflict (site, kind, day, name) do update set visits = visits + excluded.visits`)),
    on(`delete from visit_pages where site = ?1 and day = ?2 and path not in (select path from visit_pages where site = ?1 and day = ?2 order by visits desc, views desc limit ${PAGES})`),
    on('delete from visits where site = ?1 and day = ?2'),
    ...['visit_days', 'visit_pages', 'visit_goals'].map(table => on(`delete from ${table} where site = ?1 and day < ?2`, old)),
    on(`delete from visit_names where site = ?1 and kind in ('${Object.keys(KINDS).join("', '")}') and day < ?2`, old),
  ])
}
const count = (env: Env, site: string, day: string, name: string, n = 1) => env.DB.prepare('insert into visit_goals (site, day, name, count) values (?1, ?2, ?3, ?4) on conflict (site, day, name) do update set count = count + ?4').bind(site, day, name, n)
const stepsOf = (env: Env, form: string) => remembered(`form ${form}`, 5, async () => (await getDoc<FormDoc>(env, `form:${form}`))?.content.steps.flatMap(s => [s.id, ...s.fields.map(f => f.id)]) ?? null)

async function countForm(request: Request, env: Env, form: string, b: Beacon) {
  const names = [...new Set(b.g ?? [])].filter(g => STEP.test(g) && g !== 'seconds').slice(0, GOALS), seconds = whole(b.s, 7_200)
  if (!(names.length || seconds) || !(await room(env, request, 'visits', names.length + (seconds ? 1 : 0)))) return
  const steps = await stepsOf(env, form), day = await today(env)
  if (!steps) return
  await env.DB.batch([...names.filter(name => !name.startsWith('step:') || steps.includes(name.slice(5))).map(name => count(env, `form:${form}`, day, name)), ...(seconds ? [count(env, `form:${form}`, day, 'seconds', seconds)] : [])])
  if (Math.random() < 0.01) await env.DB.prepare('delete from visit_goals where site = ? and day < ?').bind(`form:${form}`, new Date(Date.parse(day) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)).run()
}
const paths = { day: '', known: new Map<string, Set<string>>() }
function mayKeep(site: string, day: string, path: string) {
  if (paths.day !== day) Object.assign(paths, { day, known: new Map() })
  const known = paths.known.get(site) ?? new Set<string>()
  paths.known.set(site, known)
  return known.has(path) || (known.size < PATHS && !!known.add(path))
}
async function countVisit(request: Request, env: Env, site: string, b: Beacon) {
  const path = pathOf(b.p), asked = [...new Set(b.g ?? [])].filter(g => GOAL.test(g)).slice(0, GOALS), seconds = whole(b.s, 1_800), view = b.v === true, did = view || asked.length > 0
  if (!path || !(did || seconds) || !(await room(env, request, 'visits', asked.length + (did ? 1 : 0) + (view || seconds ? 1 : 0)))) return
  const goals = (await Promise.all(asked.map(async g => (!g.startsWith('form:') || await stepsOf(env, g.slice(5)) ? [g] : [])))).flat()
  const ua = request.headers.get('user-agent') ?? '', who = visitorOf(request), now = Date.now(), day = await today(env)
  const jobs = goals.map(g => count(env, site, day, g)), look = (isNew: boolean) => { if ((view || seconds) && mayKeep(site, day, path)) jobs.push(env.DB.prepare('insert into visit_pages (site, day, path, views, visits, seconds) values (?1, ?2, ?3, ?4, ?5, ?6) on conflict (site, day, path) do update set views = views + ?4, visits = visits + ?5, seconds = seconds + ?6').bind(site, day, path, view ? 1 : 0, isNew ? 1 : 0, seconds)) }
  if (view || goals.length) {
    const visitor = await fingerprint(await saltOf(env, day), site, networkOf(request), ua)
    const last = await env.DB.prepare('select n, seen, pages from visits where site = ? and day = ? and visitor = ? order by n desc limit 1').bind(site, day, visitor).first<{ n: number; seen: number; pages: string }>()
    const on = last && (!view || last.seen > now - AWAY) ? last : null, before = on?.pages.split('\n') ?? [], isNew = view && !before.includes(path)
    look(isNew)
    if (on) jobs.push(env.DB.prepare('update visits set seen = ?5, views = views + ?6, goals = goals + ?7, pages = ?8, page = ?9 where site = ?1 and day = ?2 and visitor = ?3 and n = ?4').bind(site, day, visitor, on.n, now, view ? 1 : 0, goals.length, isNew && on.pages.length < 1_500 ? [...before, path].join('\n') : on.pages, path))
    else if (view) {
      const came = b.came ?? {}, { source, medium } = sourceOf(came, ua), { device, browser } = deviceOf(ua, b.touch === true)
      jobs.push(env.DB.prepare('insert into visits (site, day, visitor, n, at, seen, views, goals, pages, page, source, medium, tag, referrer, country, place, device, browser) values (?1, ?2, ?3, ?4, ?5, ?5, 1, ?6, ?7, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) on conflict (site, day, visitor, n) do update set views = views + 1, seen = ?5').bind(site, day, visitor, (last?.n ?? 0) + 1, now, goals.length, path, source, medium, text(came.tag, 100), text(came.referrer, 200), who.country, placeOf(who), device, browser))
    }
  } else look(false)
  if (jobs.length) await env.DB.batch(jobs)
  if (Math.random() < 0.01) await addUp(env, site, day)
}

export async function visits(request: Request, env: Env, ctx: Ctx, path: string): Promise<Response | null> {
  if (path !== '/v') return null
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  const h = request.headers, done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } }), ua = h.get('user-agent') ?? ''
  if (!ua || BOT.test(ua) || /prefetch|prerender|preview/i.test(`${h.get('purpose')} ${h.get('sec-purpose')} ${h.get('x-purpose')} ${h.get('x-moz')}`) || tooMany(request, 'visit', 120)) return done
  const b = await readJson<Beacon>(request, 4_000), site = h.get('x-homou-site')
  if (!b || typeof b !== 'object' || Array.isArray(b) || (b.g !== undefined && !Array.isArray(b.g))) return done
  const job = typeof b.f === 'string' && FORM.test(b.f) ? countForm(request, env, b.f, b) : site ? countVisit(request, env, site, b) : null
  if (job) ctx.waitUntil(job.catch(err => console.error(String(err))))
  return done
}

const DAY = /^\d{4}-\d\d-\d\d$/
export async function stats(env: Env, q: URLSearchParams) {
  const all = <T>(sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).all<T>().then(r => r.results)
  const site = q.get('site') ?? '', form = q.get('form'), [since, from, to] = ['since', 'from', 'to'].map(k => { const v = q.get(k) ?? ''; return DAY.test(v) ? v : '' })
  if (form) return { names: from && to ? await all('select name, sum(count) as count from visit_goals where site = ? and day between ? and ? group by name', `form:${form}`, from, to) : [] }
  const now = await today(env), live = await all('select page, source, country, place, device, at from visits where site = ? and day = ? and seen > ? order by seen desc limit 500', site, now, Date.now() - NOW)
  if (!from || !to) return { live }
  await addUp(env, site, now)
  const by = (kind: keyof typeof KINDS, max: number) => all<{ name: string; visits: number }>(`select name, sum(visits) as visits from (select name, visits from visit_names where site = ?1 and kind = '${kind}' and day between ?2 and ?3
    union all select ${KINDS[kind]}, 1 from visits where site = ?1 and day between ?2 and ?3 and ${kind} != '') group by name order by visits desc, name limit ${max}`, site, from, to)
  const [days, goalDays, goals, pages, sources, tags, countries, places, devices, browsers, over] = await Promise.all([
    all(`select day, visitors, visits, views, seconds, bounced from visit_days where site = ?1 and day between ?2 and ?3
      union all select day, count(distinct visitor), count(*), sum(views), (select coalesce(sum(seconds), 0) from visit_pages p where p.site = ?1 and p.day = v.day), sum(views < 2 and goals = 0) from visits v where site = ?1 and day between ?2 and ?3 group by day`, site, since || from, to),
    all('select day, sum(count) as goals from visit_goals where site = ? and day between ? and ? group by day', site, since || from, to),
    all('select name, sum(count) as count from visit_goals where site = ? and day between ? and ? group by name order by count desc limit 100', site, from, to),
    all('select path as name, sum(views) as views, sum(visits) as visits, sum(seconds) as seconds from visit_pages where site = ? and day between ? and ? group by path order by visits desc, views desc limit 100', site, from, to),
    by('source', 50), by('tag', 50), by('country', 50), by('place', 50), by('device', 5), by('browser', 12),
    all<{ day: string }>(daysOver('day between ? and ?'), from, to),
  ])
  const cities = places.map(p => { const [name, country] = p.name.split('\n'); return { name, country, visits: p.visits } })
  return { live, days, goalDays, goals, pages, sources, tags, countries, cities, devices, browsers, over: over.map(o => o.day) }
}
