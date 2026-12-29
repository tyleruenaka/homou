import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import Papa from 'papaparse'
import { z } from 'zod'
import type { DownloadsWatch, LeadExport, LeadSite, SiteCheck } from '../../shared/leads.ts'
import type { FileRow } from '../../shared/types.ts'
import { blocklist, contacts, db, workflowPeople, workflows } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { ask, others } from '../lib/inside.ts'
import { PORT } from '../lib/paths.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { markSeen, notify } from './activity.ts'
import { namesFor } from './never-email.ts'
import { deleteFile, getFile, listFiles, MAX_FILE_BYTES, readFile, saveFile, tooLarge } from './files.ts'

// ---- Platforms ----

const SITES = 'lead_sites'
export const listSites = (): LeadSite[] => getSetting<LeadSite[]>(SITES) ?? []
export const sitesInput = z.object({ sites: z.array(z.object({ id: z.string().regex(/^[\w-]{1,64}$/), name: z.string().trim().min(1, 'Give it a name').max(60), url: z.string().trim().min(1, 'Type its address').max(2000) })).max(30, 'That is more than 30 platforms') })
const webPort = Number(process.env.CRM_WEB_PORT ?? 4748)
/** The whole address, from what someone types: "app.apollo.io" is enough. */
export function siteAddress(typed: string): string {
  const text = typed.trim(), full = /^https?:\/\//i.test(text) ? text : /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(text) ? `http://${text}` : `https://${text}`
  const url = /\s/.test(text) || (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^https?:/i.test(text) && !/^[^/:]+:\d+(\/|$)/.test(text)) ? null : URL.parse(full), local = !!url && ['localhost', '127.0.0.1'].includes(url.hostname)
  if (!url || url.username || url.password || (!url.hostname.includes('.') && !local)) throw new AppError(`"${text.slice(0, 100)}" is not a web address. It should look like app.example.com`)
  if (local && [PORT, webPort].includes(Number(url.port))) throw new AppError('That is the address of the CRM itself')
  return url.href
}
export function saveSites(sites: LeadSite[]): LeadSite[] {
  const clean = [...new Map(sites.map(s => [s.id, { id: s.id, name: s.name, url: siteAddress(s.url) }])).values()]
  setSetting(SITES, clean)
  changed('leads')
  return clean
}
export function getSite(id: string) {
  const site = listSites().find(s => s.id === id)
  if (!site) throw notFound('Platform')
  return site
}

/** Whether a page with these headers lets the CRM show it. A frame-ancestors rule beats X-Frame-Options, as it does in a browser. */
export function letsUsFrame(headers: Headers, self = `localhost:${PORT}`): boolean {
  const rules = (headers.get('content-security-policy') ?? '').split(',').flatMap(policy => policy.split(';').map(d => d.trim().toLowerCase().split(/\s+/)).filter(([name]) => name === 'frame-ancestors').slice(0, 1))
  const us = (source: string) => source === '*' || source === 'http:' || [self, 'localhost:*'].includes(source.replace(/^http:\/\//, ''))
  if (rules.length) return rules.every(([, ...sources]) => sources.some(us))
  return !(headers.get('x-frame-options') ?? '').toLowerCase().split(',').some(v => ['deny', 'sameorigin'].includes(v.trim()))
}
/** Only asks. What a site forbids stays forbidden. */
export async function checkSite(typed: string): Promise<SiteCheck> {
  const url = siteAddress(typed), host = new URL(url).hostname
  let res: Response
  try { res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: 'text/html' } }) } catch { return { embeddable: false, reason: `${host} did not answer` } }
  void res.body?.cancel().catch(() => {})
  if (!letsUsFrame(res.headers)) return { embeddable: false, reason: `${host} does not let itself be shown inside another page` }
  return res.ok ? { embeddable: true } : { embeddable: false, reason: `${host} only answers to a window of its own` }
}
const escape = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
/** An empty page around a platform that allows it. It has rules of its own, so the CRM's stay as strict as they are, and the platform cannot send the CRM anywhere. */
export function framePage(site: LeadSite) {
  const url = new URL(site.url)
  return {
    policy: `default-src 'none'; frame-src https:${url.protocol === 'http:' ? ` ${url.origin}` : ''}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(site.name)}</title><style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}body{overflow:hidden}</style></head><body><iframe src="${escape(site.url)}" title="${escape(site.name)}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals" allow="clipboard-write"></iframe></body></html>`,
  }
}

// ---- Exports ----

export const FOLDER = 'Lead exports'
export type Sheet = { columns: string[]; /** The email addresses of each person. */ people: string[][]; named: boolean }
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/, PHONE = /^\+?[\d\s().-]{10,20}$/
/** Excel often saves accents the old Windows way, which is not valid UTF-8. */
function decode(data: Buffer) {
  if (data[0] === 0xff) return new TextDecoder('utf-16le').decode(data)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return new TextDecoder('windows-1252').decode(data) }
}
/** Counts the way both imports do, so a number never changes on the way there. */
export function readPeople(data: Buffer): Sheet {
  const all = Papa.parse<string[]>(decode(data).replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' }).data.map(r => r.map(c => c.trim()))
  const headless = !!all[0]?.some(c => EMAIL.test(c) || (PHONE.test(c) && /\d{7}/.test(c.replace(/\D/g, '')))), rows = headless ? all : all.slice(1)
  const width = Math.max(0, ...all.slice(0, 50).map(r => r.length)), columns = Array.from({ length: width }, (_, i) => (!headless && all[0]?.[i]) || `Column ${i + 1}`)
  // Most platforms also write down whose list it is. That address is in every row and is nobody on it.
  const different = columns.map((h, i) => { const found = rows.flatMap(r => (EMAIL.test(r[i] ?? '') ? [r[i].toLowerCase()] : [])); return /owner|sender|assigned/i.test(h) || (rows.length > 2 && new Set(found).size === 1 && found.length > 1) ? 0 : found.length })
  const mails = columns.flatMap((_, i) => (different[i] ? [i] : [])), heads = columns.map(h => h.toLowerCase().replace(/[^a-z]/g, ''))
  const named = heads.some(h => /^(person|contact|lead)?(first|last|full)?name$/.test(h)) && heads.some(h => /title|company|organi[sz]ation|phone|mobile|linkedin|email/.test(h))
  return { columns, named, people: rows.map(r => [...new Set(mails.flatMap(i => (EMAIL.test(r[i] ?? '') ? [r[i].toLowerCase()] : [])))]) }
}
export const looksLikePeople = (s: Sheet) => s.people.length > 0 && (s.named || s.people.some(p => p.length > 0))

/** What was found in a file. Files never change, so each is only read once. */
const sheets = new Map<string, Sheet>()
const sheetOf = (f: FileRow) => { let s = sheets.get(f.id); if (!s) { try { s = readPeople(readFile(f)) } catch { s = { columns: [], people: [], named: false } } sheets.set(f.id, s) } return s }
const NOTES = 'lead_exports'
type Note = { site?: string | null; seen?: boolean }
const notesOf = () => getSetting<Record<string, Note>>(NOTES) ?? {}
const exportsOf = () => listFiles().filter(f => f.folder === FOLDER)
function note(id: string, patch: Note) {
  const known = new Set(exportsOf().map(f => f.id)), all = notesOf()
  setSetting(NOTES, Object.fromEntries(Object.entries({ ...all, [id]: { ...all[id], ...patch } }).filter(([k]) => known.has(k))))
  changed('leads')
}

/** Keeps a file with people in it. The same file a second time only brings back the first one. */
export function keepExport(input: { name: string; data: Buffer; site?: string | null }): FileRow {
  if (input.data.length > MAX_FILE_BYTES) throw tooLarge()
  const same = exportsOf().find(f => f.size === input.data.length && readFile(f).equals(input.data))
  if (same) { note(same.id, { seen: false }); return same }
  if (!looksLikePeople(readPeople(input.data))) throw new AppError('There are no people in that file', { status: 422, code: 'not_people' })
  const row = saveFile({ name: input.name, mime: 'text/csv', data: input.data, folder: FOLDER })
  note(row.id, { site: input.site && listSites().some(s => s.id === input.site) ? input.site : null, seen: false })
  return row
}
export function markExport(id: string, seen: boolean) {
  getFile(id)
  note(id, { seen })
  if (seen) markSeen(linkTo(id))
}
export function deleteExport(id: string) {
  if (getFile(id).folder !== FOLDER) throw notFound('File')
  deleteFile(id)
  sheets.delete(id)
  markSeen(linkTo(id))
  changed('leads')
}
const linkTo = (fileId: string) => `/leads?exports=${fileId}`

/** The latest exports, with what became of the people in them. */
export function listExports(max = 60): LeadExport[] {
  const files = exportsOf().slice(0, max)
  if (!files.length) return []
  const notes = notesOf(), names = new Map(listSites().map(s => [s.id, s.name])), blocks = new Set(db.select({ value: blocklist.value }).from(blocklist).all().map(b => b.value))
  const known = new Map<string, { id: string; at: number; no: boolean }>()
  for (const c of db.select({ id: contacts.id, email: contacts.email, more: contacts.additionalEmails, at: contacts.createdAt, dnd: contacts.dnd }).from(contacts).all()) for (const e of [c.email, ...c.more]) if (e && !known.has(e)) known.set(e, { id: c.id, at: c.at, no: !!(c.dnd.all || c.dnd.email) })
  const joined = Map.groupBy(db.select({ contactId: workflowPeople.contactId, at: workflowPeople.createdAt, id: workflows.id, name: workflows.name }).from(workflowPeople).innerJoin(workflows, eq(workflows.id, workflowPeople.workflowId)).orderBy(sql`${workflows.createdAt} desc`).all(), l => l.contactId)
  return files.map(f => {
    const { columns, people } = sheetOf(f), into = new Map<string, { id: string; name: string; count: number }>(), counted = new Set<string>()
    let here = 0, added = 0, blocked = 0
    for (const emails of people) {
      const c = emails.map(e => known.get(e)).find(x => x)
      if (c?.no || emails.some(e => namesFor(e).some(n => blocks.has(n)))) blocked++
      if (!c) continue
      here++
      if (counted.has(c.id)) continue
      counted.add(c.id)
      if (c.at >= f.createdAt) added++
      for (const l of joined.get(c.id) ?? []) if (l.at >= f.createdAt) { const to = into.get(l.id) ?? { id: l.id, name: l.name, count: 0 }; to.count++; into.set(l.id, to) }
    }
    const n = notes[f.id]
    return { ...f, rows: people.length, columns, site: names.get(n?.site ?? '') ?? null, here, added, blocked, automations: [...into.values()].sort((a, b) => b.count - a.count), seen: n?.seen ?? true }
  })
}

// ---- The Downloads folder ----

const WATCH = 'lead_downloads'
const downloads = () => path.join(os.homedir(), 'Downloads')
let problem: DownloadsWatch['problem'] = null
/** How big a file was the last time. One that still grows is left alone until it is done. */
const sizes = new Map<string, number>()
const say = (next: typeof problem) => { if (next !== problem) { problem = next; changed('leads') } }
export const downloadsWatch = (): DownloadsWatch => { const on = !!getSetting<{ on: boolean }>(WATCH)?.on; return { on, folder: '~/Downloads', problem: on ? problem : null } }
export async function watchDownloads(on: boolean): Promise<DownloadsWatch> {
  if (on) for (const id of await others()) await ask(id, 'downloads-off')
  setSetting(WATCH, { on, since: Date.now() })
  sizes.clear()
  problem = null
  if (on) {
    // macOS asks the owner the first time, and answers only then.
    const first = lookInDownloads()
    if (await Promise.race([first.then(() => false), sleep(1_500, true)])) say('asking')
  }
  changed('leads')
  return downloadsWatch()
}
let looking = false
/** Looks at the names in the folder, and opens only CSV files that came in since this was turned on. */
export async function lookInDownloads() {
  const watch = getSetting<{ on: boolean; since: number }>(WATCH)
  if (!watch?.on || looking) return
  looking = true
  try {
    const dir = downloads()
    let names: string[]
    try { names = await fs.promises.readdir(dir) } catch (err) { return say(['EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException).code ?? '') ? 'blocked' : 'missing') }
    say(null)
    const fresh = (await Promise.all(names.filter(n => /\.csv$/i.test(n) && !n.startsWith('.')).map(async name => { const s = await fs.promises.lstat(path.join(dir, name)).catch(() => null); return s?.isFile() ? [{ name, size: s.size, at: Math.max(s.mtimeMs, s.birthtimeMs) }] : [] }))).flat().filter(f => f.at > watch.since && f.size > 0 && f.size <= MAX_FILE_BYTES).sort((a, b) => a.at - b.at)
    for (const f of fresh) {
      if (sizes.get(f.name) !== f.size) { sizes.set(f.name, f.size); continue }
      const data = await fs.promises.readFile(path.join(dir, f.name)).catch(() => null)
      // Turned off, or on again, in the meantime.
      if (getSetting<{ since: number }>(WATCH)?.since !== watch.since) return
      if (!data) continue
      watch.since = f.at
      setSetting(WATCH, watch)
      sizes.delete(f.name)
      try {
        const row = keepExport({ name: f.name, data }), n = sheetOf(row).people.length
        notify(`${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'} from ${f.name}`, { body: 'Found in your Downloads folder. Add them to an automation or to your contacts.', link: linkTo(row.id) })
      } catch (err) { if (!(err instanceof AppError)) throw err }
    }
  } finally { looking = false }
}
