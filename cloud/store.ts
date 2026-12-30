/** What the public page keeps, and the helpers every file in this folder shares. It all runs at Cloudflare: no packages, nothing from Node. */
import { TAB_ICON } from '../shared/logo.ts'

type Done = { meta: { changes: number; size_after: number } }
export type Statement = { bind(...values: unknown[]): Statement; run(): Promise<Done>; all<T>(): Promise<Done & { results: T[] }>; first<T>(): Promise<T | null> }
export type Database = { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<Done[]> }
export type Env = { DB: Database; /** Only the CRM knows it. */ SYNC_KEY: string; /** Signs counted links. */ SIGN_KEY: string }
export type Ctx = { waitUntil(job: Promise<unknown>): void }

export const VISIT_TABLES = [
  'create table if not exists visits (site text not null, day text not null, visitor text not null, n integer not null, at integer not null, seen integer not null, views integer not null, goals integer not null, pages text not null, page text not null, source text not null, medium text not null, tag text not null, referrer text not null, country text not null, place text not null, device text not null, browser text not null, primary key (site, day, visitor, n)) without rowid',
  'create table if not exists visit_pages (site text not null, day text not null, path text not null, views integer not null, visits integer not null, seconds integer not null, primary key (site, day, path)) without rowid',
  'create table if not exists visit_goals (site text not null, day text not null, name text not null, count integer not null, primary key (site, day, name)) without rowid',
  'create table if not exists visit_days (site text not null, day text not null, visitors integer not null, visits integer not null, views integer not null, seconds integer not null, bounced integer not null, primary key (site, day)) without rowid',
  'create table if not exists visit_names (site text not null, kind text not null, day text not null, name text not null, visits integer not null, primary key (site, kind, day, name)) without rowid',
  'create table if not exists visit_salts (day text primary key, salt text not null) without rowid',
]
/** The CRM runs these before each upload, so they must be safe to repeat. A `TABLES` list exported from booking.ts is added. */
export const TABLES = [
  'create table if not exists docs (key text primary key, value text not null)',
  // Autoincrement never hands out a number twice, not even after everything was collected.
  "create table if not exists events (n integer primary key autoincrement, kind text not null, token text not null default '', at integer not null, data text not null)",
  'create index if not exists events_token on events (token)',
  "create index if not exists events_form on events (json_extract(data, '$.formId')) where kind = 'form'",
  "create index if not exists events_widget on events (kind) where kind = 'widget'",
  'create table if not exists day_use (day text not null, who text not null, used integer not null, primary key (day, who)) without rowid',
  ...VISIT_TABLES,
]

/** Something the CRM pushed with onPush(key, ...). */
export async function getDoc<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('select value from docs where key = ?').bind(key).first<{ value: string }>()
  return row && JSON.parse(row.value)
}
/** Tells the CRM something happened. It arrives at the handler given to onPulled(kind, ...). Use the statement in a batch when it has to go together with something else. */
export const event = (env: Env, kind: string, data: unknown, token = '') => env.DB.prepare('insert into events (kind, token, at, data) values (?, ?, ?, ?)').bind(kind, token, Date.now(), JSON.stringify(data))

export function networkOf(request: Request) {
  const ip = request.headers.get('cf-connecting-ip') ?? '', [start, end] = ip.split('::')
  return ip.includes(':') ? [...start.split(':'), ...(end === undefined ? [] : ['0', '0', '0', '0'])].slice(0, 4).join(':') : ip
}
let minute = 0
const seen = new Map<string, number>()
/** True once an address asks for `what` more than `max` times a minute. Addresses stay in memory for that minute and are never written down. */
export function tooMany(request: Request, what: string, max: number) {
  const now = Math.floor(Date.now() / 60_000)
  if (now !== minute) { seen.clear(); minute = now }
  const key = `${what} ${networkOf(request)}`, count = (seen.get(key) ?? 0) + 1
  seen.set(key, count)
  return count > max
}

const bytes = (s: string) => new TextEncoder().encode(s)
/** Takes the same time wherever the two differ. */
export async function same(a: string, b: string) {
  const [x, y] = (await Promise.all([a, b].map(s => crypto.subtle.digest('SHA-256', bytes(s))))).map(d => new Uint8Array(d))
  return x.reduce((diff, byte, i) => diff | (byte ^ y[i]), 0) === 0
}
export async function signed(env: Env, text: string, signature: string) {
  let raw: Uint8Array<ArrayBuffer>
  try { raw = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)) } catch { return false }
  const key = await crypto.subtle.importKey('raw', bytes(env.SIGN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  return crypto.subtle.verify('HMAC', key, raw, bytes(text))
}
export type Visitor = { ip: string; country: string; region: string; city: string }
export const siteText = (site: string) => `site:${site}`
export async function fromSite(request: Request, env: Env): Promise<{ request: Request; site: string | null }> {
  const { headers: h } = request, site = h.get('x-homou-site'), key = h.get('x-homou-key')
  if (!site && !key && !h.has('x-homou-visitor')) return { request, site: null }
  const ours = !!site && !!key && await signed(env, siteText(site), key), headers = new Headers(h)
  headers.delete('x-homou-key')
  if (!ours) { headers.delete('x-homou-site'); headers.delete('x-homou-visitor') }
  const visitor = ours && visitorOf(request)
  if (visitor && visitor.ip) headers.set('cf-connecting-ip', visitor.ip)
  return { request: new Request(request, { headers }), site: ours ? site : null }
}
export function visitorOf(request: Request): Visitor {
  const cf = (request as { cf?: Partial<Visitor> }).cf, text = (v: unknown, max = 80) => (typeof v === 'string' ? v.slice(0, max) : '')
  let told: Partial<Visitor> = {}
  try { told = JSON.parse(decodeURIComponent(request.headers.get('x-homou-visitor') ?? 'null')) ?? cf ?? {} } catch {}
  return { ip: text(told.ip) || request.headers.get('cf-connecting-ip') || '', country: text(told.country, 2), region: text(told.region), city: text(told.city) }
}
/** The body as JSON, or null when it is not or is longer than `max` characters. */
export async function readJson<T>(request: Request, max: number): Promise<T | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null
  const text = await request.text()
  if (text.length > max) return null
  try { return JSON.parse(text) } catch { return null }
}

export const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** The logo of Homou in the browser tab, on every page here. The page itself is the owner's and says nothing of it. */
export const ICON = `<link rel="icon" href="${TAB_ICON}">`
export type Theme = 'light' | 'dark' | 'auto'
export const SCHEME = { light: 'light', dark: 'dark', auto: 'light dark' }
export const page = (title: string, body = '', status = 200, embed?: Theme) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>${ICON}<style>
:root{color-scheme:${SCHEME[embed ?? 'auto']}}*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;font:16px/1.5 system-ui,sans-serif;background:light-dark(#fff,#111);color:light-dark(#18181b,#f4f4f5)}
main{max-width:24rem;text-align:center}h1{margin:0 0 8px;font-size:20px;line-height:1.3;font-weight:600;text-wrap:balance}p{margin:0;color:light-dark(#62626b,#a1a1aa);text-wrap:pretty}form{margin:24px 0 0}
button{font:inherit;font-weight:500;padding:10px 20px;border:0;border-radius:8px;background:light-dark(#18181b,#f4f4f5);color:light-dark(#fff,#18181b);cursor:pointer}button:hover{opacity:.88}button:focus-visible{outline:3px solid #3b82f6;outline-offset:2px}
</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`, {
  status,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'content-security-policy': `default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors ${embed ? '*' : "'none'"}` },
})
