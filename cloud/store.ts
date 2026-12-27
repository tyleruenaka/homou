/** What the public page keeps, and the helpers every file in this folder shares. It all runs at Cloudflare: no packages, nothing from Node. */
import { TAB_ICON } from '../shared/logo.ts'

export type Statement = { bind(...values: unknown[]): Statement; run(): Promise<{ meta: { changes: number } }>; all<T>(): Promise<{ results: T[] }>; first<T>(): Promise<T | null> }
export type Database = { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<{ meta: { changes: number } }[]> }
export type Env = { DB: Database; /** Only the CRM knows it. */ SYNC_KEY: string; /** Signs counted links. */ SIGN_KEY: string }
export type Ctx = { waitUntil(job: Promise<unknown>): void }

/** The CRM runs these before each upload, so they must be safe to repeat. A `TABLES` list exported from booking.ts is added. */
export const TABLES = [
  'create table if not exists docs (key text primary key, value text not null)',
  // Autoincrement never hands out a number twice, not even after everything was collected.
  "create table if not exists events (n integer primary key autoincrement, kind text not null, token text not null default '', at integer not null, data text not null)",
  'create index if not exists events_token on events (token)',
]

/** Something the CRM pushed with onPush(key, ...). */
export async function getDoc<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('select value from docs where key = ?').bind(key).first<{ value: string }>()
  return row && JSON.parse(row.value)
}
/** Tells the CRM something happened. It arrives at the handler given to onPulled(kind, ...). Use the statement in a batch when it has to go together with something else. */
export const event = (env: Env, kind: string, data: unknown, token = '') => env.DB.prepare('insert into events (kind, token, at, data) values (?, ?, ?, ?)').bind(kind, token, Date.now(), JSON.stringify(data))

let minute = 0
const seen = new Map<string, number>()
/** True once an address asks for `what` more than `max` times a minute. Addresses stay in memory for that minute and are never written down. */
export function tooMany(request: Request, what: string, max: number) {
  const now = Math.floor(Date.now() / 60_000)
  if (now !== minute) { seen.clear(); minute = now }
  const key = `${what} ${request.headers.get('cf-connecting-ip')}`, count = (seen.get(key) ?? 0) + 1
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
