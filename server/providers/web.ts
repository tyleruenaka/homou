import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { Worker } from 'node:worker_threads'
import zlib from 'node:zlib'
import { AppError } from '../lib/errors.ts'
import { isPublicAddress } from '../workflows/address.ts'
import type { PdfFile, WebPage } from './page-reader.ts'
import type { SiteFacts } from './site-reader.ts'

/** Reads public web pages for the knowledge section: only asks, never sends anything, and never reaches this computer or its network. */
const NAME = 'Homou-Reader'
const AGENT = `Mozilla/5.0 (compatible; ${NAME}/1.0)`
const TIMEOUT = 20_000
const MAX_REDIRECTS = 5
export const MAX_BYTES = 25 * 1024 * 1024

const refuse = (host: string) => new AppError(`${host} is on a private network. Only pages on the public internet can be read.`, { code: 'blocked' })
/** Checks every address the name points to, and the connection then uses exactly the ones that were checked. */
const lookup: net.LookupFunction = (hostname, options, done) => {
  dns.lookup(hostname, { ...options, all: true }, (err, found) => {
    if (err) return done(err, '', 4)
    if (!found.length || found.some(a => !isPublicAddress(a.address))) return done(refuse(hostname), '', 4)
    if (options.all) done(null, found)
    else done(null, found[0].address, found[0].family)
  })
}
/** The address as it will be asked for. Throws when it is not one on the public internet. */
export function webAddress(input: string): URL {
  const text = input.trim(), full = /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/:]+:\d+(\/|$)/.test(text) ? text : `https://${text}`
  const url = URL.canParse(full) ? new URL(full) : null
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || (!url.hostname.includes('.') && !net.isIP(url.hostname.replace(/^\[|\]$/g, '')))) throw new AppError(`"${text.slice(0, 200)}" is not a web address. It should look like https://example.com/help`)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  // A plain IP address never goes through the lookup above, so it is checked here.
  if (net.isIP(host) ? !isPublicAddress(host) : /(^|\.)localhost\.?$/i.test(host)) throw refuse(host)
  url.hash = ''
  return url
}

export type WebReply = { status: number; url: URL; type: string; headers: http.IncomingHttpHeaders; body: Buffer }
function once(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<WebReply> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, { method: 'GET', headers: { 'user-agent': AGENT, accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5', 'accept-language': 'en', 'accept-encoding': 'gzip, br', ...headers }, lookup, signal, agent: false }, res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => { chunks.push(chunk); size += chunk.length; if (size > MAX_BYTES) req.destroy(new AppError('This is over 25 MB, which is too much to read')) })
      res.on('end', () => {
        try { resolve({ status: res.statusCode ?? 0, url, type: (res.headers['content-type'] ?? '').toLowerCase(), headers: res.headers, body: unpack(Buffer.concat(chunks), res.headers['content-encoding']) }) } catch { reject(new AppError('The page could not be unpacked')) }
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}
function unpack(body: Buffer, encoding = '') {
  const limit = { maxOutputLength: MAX_BYTES * 2 }
  return !body.length ? body : /gzip/i.test(encoding) ? zlib.gunzipSync(body, limit) : /br/i.test(encoding) ? zlib.brotliDecompressSync(body, limit) : /deflate/i.test(encoding) ? zlib.inflateSync(body, limit) : body
}
/** Gets one address, following redirects. Every hop is checked again. */
export async function getWeb(address: string | URL, headers: Record<string, string> = {}, stop?: AbortSignal): Promise<WebReply> {
  let url = webAddress(String(address))
  const slow = AbortSignal.timeout(TIMEOUT)
  try {
    for (let hops = 0; ; hops++) {
      const reply = await once(url, headers, stop ? AbortSignal.any([stop, slow]) : slow)
      if (![301, 302, 303, 307, 308].includes(reply.status) || !reply.headers.location) return reply
      if (hops >= MAX_REDIRECTS) throw new AppError(`${url.hostname} keeps sending us from one page to the next`)
      url = webAddress(new URL(reply.headers.location, url).href)
    }
  } catch (err) {
    if (err instanceof AppError || stop?.aborted) throw err
    const code = (err as NodeJS.ErrnoException).code ?? ''
    throw new AppError(slow.aborted ? `${url.hostname} did not answer in time` : code === 'ENOTFOUND' ? `There is no website at ${url.hostname}` : /CERT|SSL|TLS/i.test(code) ? `${url.hostname} has a problem with its security certificate, so it was not read` : `${url.hostname} could not be reached`, { code: 'unreachable' })
  }
}

/** Google draws its documents with a script. The same document can also be had as text, at an address of its own. */
const AS_TEXT: Record<string, string> = { document: 'export?format=html', spreadsheets: 'export?format=csv', presentation: 'export/txt' }
export function textAddress(u: URL): URL {
  const [, what, id] = /^\/(document|spreadsheets|presentation)\/d\/([\w-]{20,})/.exec(u.pathname) ?? [], sheet = u.searchParams.get('gid')
  return u.hostname === 'docs.google.com' && id ? new URL(`/${what}/d/${id}/${AS_TEXT[what]}${what === 'spreadsheets' && sheet ? `&gid=${encodeURIComponent(sheet)}` : ''}`, u) : u
}
/** The name a site gives to a file it hands out, without its ending. */
export function fileName({ headers }: Pick<WebReply, 'headers'>): string | null {
  const said = headers['content-disposition'] ?? '', long = /filename\*=(?:utf-8|iso-8859-1)''([^;]+)/i.exec(said)?.[1], name = long ?? /filename="?([^";]+)/i.exec(said)?.[1]
  try { return (long ? decodeURIComponent(long) : name ?? '').replace(/\.\w{1,5}$/, '').trim() || null } catch { return null }
}

// ---- What a site allows ----

export type Robots = { allows: (url: URL) => boolean; delayMs: number; sitemaps: string[] }
/** The rules for every reader in a robots.txt. The longest rule that fits wins, and a tie is a yes. */
export function parseRobots(text: string): Robots {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay?: number }[] = [], sitemaps: string[] = []
  let open = false
  for (const line of text.split(/\r?\n/)) {
    const said = line.split('#')[0], colon = said.indexOf(':'), key = said.slice(0, Math.max(0, colon)).trim(), value = said.slice(colon + 1).trim()
    const group = groups.at(-1)
    if (/^user-agent$/i.test(key)) {
      if (open && group) group.agents.push(value.toLowerCase()); else groups.push({ agents: [value.toLowerCase()], rules: [] })
      open = true
      continue
    }
    if (/^sitemap$/i.test(key)) { if (value) sitemaps.push(value); continue }
    if (!key || !group) continue
    open = false
    if (/^(dis)?allow$/i.test(key) && value) group.rules.push({ allow: /^allow$/i.test(key), path: value })
    if (/^crawl-delay$/i.test(key)) group.delay = Number(value) || 0
  }
  const own = groups.filter(g => g.agents.some(a => a && a !== '*' && NAME.toLowerCase().includes(a))), mine = own.length ? own : groups.filter(g => g.agents.includes('*'))
  const rules = mine.flatMap(g => g.rules)
  const fits = (rule: string, path: string) => {
    const end = rule.endsWith('$'), parts = (end ? rule.slice(0, -1) : rule).split('*')
    let at = parts[0].length
    if (!path.startsWith(parts[0])) return false
    for (const part of parts.slice(1)) { const next = path.indexOf(part, at); if (next < 0) return false; at = next + part.length }
    return !end || at === path.length || (parts.length > 1 && path.endsWith(parts.at(-1)!))
  }
  return {
    allows: url => { const path = url.pathname + url.search, best = rules.filter(r => fits(r.path, path)).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0]; return best?.allow ?? true },
    delayMs: Math.min(10, Math.max(0, ...mine.map(g => g.delay ?? 0))) * 1000, sitemaps,
  }
}
export async function getRobots(site: URL, stop?: AbortSignal): Promise<Robots> {
  const reply = await getWeb(new URL('/robots.txt', site), {}, stop)
  if (reply.status >= 500) throw new AppError(`${site.hostname} is having trouble right now. Try again later.`)
  // A site that answers every address with its home page has no rules either.
  return parseRobots(reply.status === 200 && !/html/.test(reply.type) ? reply.body.toString('utf8').slice(0, 500_000) : '')
}

const MAX_SITEMAPS = 25
/** Every page the site lists about itself. Empty when it lists none. */
export async function getSitemap(site: URL, listed: string[], stop?: AbortSignal): Promise<string[]> {
  const todo = [...new Set([...listed, new URL('/sitemap.xml', site).href])], pages = new Set<string>()
  for (let i = 0; i < todo.length && i < MAX_SITEMAPS && pages.size < 50_000; i++) {
    const reply = await getWeb(todo[i], {}, stop).catch(err => { if (stop?.aborted) throw err; return null })
    if (reply?.status !== 200) continue
    const xml = (reply.body[0] === 0x1f && reply.body[1] === 0x8b ? unpack(reply.body, 'gzip') : reply.body).toString('utf8')
    const found = [...xml.matchAll(/<loc>(?:\s*<!\[CDATA\[)?([^<\]]*)/gi)].map(m => m[1].trim().replaceAll('&amp;', '&'))
    if (/<sitemapindex[\s>]/i.test(xml)) todo.push(...found.filter(u => URL.canParse(u) && !todo.includes(u) && sameSite(new URL(u), site)))
    else for (const u of found) pages.add(u)
  }
  return [...pages]
}
const bare = (host: string) => host.replace(/^www\./, '')
export const sameSite = (a: URL, b: URL) => bare(a.host) === bare(b.host)

// ---- Taking pages apart ----

type Job = { what: 'html' | 'site'; data: Uint8Array; type: string; url: string } | { what: 'pdf' | 'docx'; data: Uint8Array }
type Answer<J extends Job> = J extends { what: 'html' } ? WebPage : J extends { what: 'site' } ? SiteFacts : J extends { what: 'pdf' } ? PdfFile : string
const TAKES_TOO_LONG = 20_000, REST = 60_000
let reader: Worker | null = null, resting: NodeJS.Timeout | undefined, line: Promise<unknown> = Promise.resolve()
const close = () => { void reader?.terminate(); reader = null }
function open() {
  const fresh = new Worker(new URL('./page-reader.ts', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 1024 } })
  // One that falls over while nobody waits for it is simply replaced the next time.
  return fresh.on('error', () => {}).on('exit', () => { if (reader === fresh) reader = null })
}
/** Happens beside the server, so a big page never holds up the screens and a hostile one is stopped after a while. One at a time. */
export function takeApart<J extends Job>(job: J): Promise<Answer<J>> {
  const turn = line.then(() => new Promise<Answer<J>>((resolve, reject) => {
    clearTimeout(resting)
    const mine = reader ??= open()
    const done = (finish: () => void) => { clearTimeout(late); mine.off('message', hear).off('error', fail).off('exit', fail); resting = setTimeout(close, REST); resting.unref(); finish() }
    const hear = (m: { answer?: unknown; error?: string; code?: string }) => ('answer' in m || m.error) && done(() => (m.error ? reject(new AppError(m.error, { code: m.code })) : resolve(m.answer as Answer<J>)))
    const fail = () => done(() => { close(); reject(new AppError('This page is too big or too tangled to read', { code: 'unreadable' })) })
    const late = setTimeout(fail, TAKES_TOO_LONG)
    mine.on('message', hear).on('error', fail).on('exit', fail)
    mine.unref()
    mine.postMessage(job)
  }))
  line = turn.catch(() => {})
  return turn
}

const SIGN_IN = /^(accounts\.google\.com|login\.|sso\.)|\/(log-?in|sign-?in|sso)(\/|\.|$)/i
/** Why a page could not be read, or null when it could. `asked`: the address before it sent us on. */
export function whyNot({ status, headers, url }: WebReply, asked: URL = url): string | null {
  // A page behind a sign-in often answers with the sign-in page, as if all is well.
  if (status === 200 && SIGN_IN.test(url.hostname + url.pathname) && !SIGN_IN.test(asked.hostname + asked.pathname)) return 'This page is only for people who are signed in or let in. Share it with everyone who has the link, or paste the text as a note instead.'
  if (status === 200) return null
  if (headers['cf-mitigated']) return `${url.hostname} only lets people read this page, not programs. Paste the text as a note instead.`
  if (status === 401 || status === 403 || status === 407) return 'This page is only for people who are signed in or let in. Paste the text as a note instead.'
  if (status === 404 || status === 410) return 'There is no page at this address'
  if (status === 429) return `${url.hostname} asks us to slow down. Try again later.`
  if (status >= 500) return `${url.hostname} is having trouble right now. Try again later.`
  return `${url.hostname} answered with an error (${status})`
}
