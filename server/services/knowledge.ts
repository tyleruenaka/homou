import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { KnowledgeHit, KnowledgeView } from '../../shared/ai.ts'
import type { Knowledge, KnowledgeConfig } from '../../shared/types.ts'
import { db, knowledge, knowledgeChunks as chunks, sqlite } from '../db/index.ts'
import { fence, inline } from '../lib/ai-hooks.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { latest, readRepo, repoName } from '../providers/github.ts'
import { fileName, getRobots, getSitemap, getWeb, sameSite, takeApart, textAddress, webAddress, whyNot, type Robots, type WebReply } from '../providers/web.ts'
import { slug } from './fields.ts'
import { getFile, readFile } from './files.ts'
import { inOrder } from './search.ts'

/**
 * What AI can look up. A source belongs to the whole company (`agentIds` null) or to some agents. An empty list means nobody,
 * which is how a source is removed: it is put back by giving it its agents again, and gone for good a day later.
 */
export const MAX_PAGES = 300
const MAX_REPO_FILES = 4000
const MAX_TEXT = 4_000_000
const DAY = 86_400_000

const agentIds = z.array(z.string().min(1).max(64)).max(200).nullable()
export const knowledgeInput = z.object({
  kind: z.enum(['note', 'link', 'file', 'repo']), title: z.string().trim().min(1).max(300), body: z.string().max(100_000), enabled: z.boolean(), agentIds,
  config: z.object({ url: z.string().trim().max(2000), pages: z.boolean(), fileId: z.string().max(64), repo: z.string().max(200), folders: z.array(z.string().trim().min(1).max(300)).max(50) }).partial(),
}).partial()
type Input = z.infer<typeof knowledgeInput>

// ---- The list ----

const get = (id: string) => { const row = db.select().from(knowledge).where(eq(knowledge.id, id)).get(); if (!row) throw notFound('Source'); return row }
const progress = new Map<string, { done: number; total: number | null }>()
const view = (k: Knowledge, tags = tagKeysById()): KnowledgeView => ({ ...k, tagKeys: tags.get(k.id) ?? [], progress: k.status === 'working' ? progress.get(k.id) ?? { done: 0, total: null } : null })
const removed = (k: Knowledge) => k.agentIds?.length === 0
const all = () => db.select().from(knowledge).orderBy(inOrder(knowledge.title)).all().filter(k => !removed(k))
/** With an agent: its own sources and the company's. */
export const listKnowledge = (agentId?: string, tags = tagKeysById()): KnowledgeView[] => all().filter(k => !agentId || !k.agentIds || k.agentIds.includes(agentId)).map(k => view(k, tags))
export const getKnowledge = (id: string) => view(get(id))

function firstTitle(kind: Knowledge['kind'], { url, fileId, repo }: KnowledgeConfig) {
  if (kind === 'link') { const u = webAddress(url ?? ''); return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}` }
  return kind === 'file' ? getFile(fileId ?? '').name : kind === 'repo' ? repo ?? '' : 'New note'
}
/** Says what is wrong with a new source before anything is saved. */
function checked(kind: Knowledge['kind'], config: KnowledgeConfig): KnowledgeConfig {
  if (kind === 'link') return { url: webAddress(config.url ?? '').href, pages: !!config.pages }
  if (kind === 'file') { const file = getFile(config.fileId ?? ''); if (!READS.test(file.name)) throw new AppError(NOT_READABLE); return { fileId: file.id } }
  if (kind === 'repo') { if (!config.repo) throw new AppError('Choose a repository from the list'); return { repo: repoName(config.repo), folders: config.folders ?? [] } }
  return {}
}
type Named = Pick<Knowledge, 'kind' | 'title'>
function freeKey({ kind, title }: Named, taken: Set<string>) {
  const name = kind === 'repo' ? title.split('/').at(-1)! : (kind === 'file' ? title.replace(/\.\w+$/, '') : title).replace(/\([^)]*\)/g, ''), base = slug(name) || slug(title) || kind
  for (let n = 1; ; n++) { const key = n > 1 ? `${base}_${n}` : base; if (!taken.has(key)) return key }
}
function tagKeysById() {
  const rows = db.select().from(knowledge).all().sort((a, b) => (a.id < b.id ? -1 : 1)), taken = new Set(rows.flatMap(k => k.config.tagKeys ?? []))
  return new Map(rows.map(k => { const keys = k.config.tagKeys ?? [freeKey(k, taken)]; for (const key of keys) taken.add(key); return [k.id, keys] }))
}
function keysAfter(named: Named, id?: string) {
  const all = tagKeysById(), own = id ? all.get(id) ?? [] : [], key = freeKey(named, new Set([...all].flatMap(([of, keys]) => (of === id ? [] : keys))))
  return [...own.filter(k => k !== key), key]
}
export function addKnowledge({ kind = 'note', title, body = '', enabled = true, agentIds = null, config = {} }: Input): KnowledgeView {
  const clean = checked(kind, config), name = title || firstTitle(kind, clean)
  if (kind === 'note' && !title) throw new AppError('Give it a title')
  if (agentIds && !agentIds.length) agentIds = null
  const same = kind === 'note' ? undefined : all().find(k => k.kind === kind && k.config.url === clean.url && k.config.fileId === clean.fileId && k.config.repo === clean.repo && JSON.stringify(k.config.folders ?? []) === JSON.stringify(clean.folders ?? []) && !!k.config.pages === !!clean.pages)
  // Reading the same thing twice would only fill the answers with doubles. Whoever may use it is what changes.
  if (same?.status === 'failed') start(same.id)
  if (same) return saveKnowledge(same.id, { enabled: true, agentIds: agentIds && same.agentIds ? [...new Set([...same.agentIds, ...agentIds])] : null })
  const row = db.insert(knowledge).values({ kind, title: name, body: kind === 'note' ? body : '', enabled, agentIds, config: { ...clean, tagKeys: keysAfter({ kind, title: name }) }, status: kind === 'note' ? 'ready' : 'working' }).returning().get()
  if (kind === 'note') saveNote(row); else start(row.id)
  changed('knowledge')
  return getKnowledge(row.id)
}
export function saveKnowledge(id: string, { title, body, enabled, agentIds, config }: Input): KnowledgeView {
  const before = get(id)
  const next = config && before.kind !== 'note' ? { ...before.config, ...checked(before.kind, { ...before.config, ...config }), commit: undefined } : undefined
  const row = db.update(knowledge).set({ title, enabled, agentIds, ...(before.kind === 'note' ? { body } : {}), config: title && title !== before.title ? { ...next ?? before.config, tagKeys: keysAfter({ kind: before.kind, title }, id) } : next }).where(eq(knowledge.id, id)).returning().get()
  if (row.kind === 'note' && (title !== undefined || body !== undefined)) saveNote(row)
  // Put back after it was removed halfway.
  if (next || (row.status === 'working' && !going.has(id) && !removed(row))) start(id)
  changed('knowledge')
  return getKnowledge(id)
}
export function removeKnowledge(id: string): KnowledgeView {
  going.get(id)?.abort()
  const row = db.update(knowledge).set({ agentIds: [] }).where(eq(knowledge.id, id)).returning().get()
  if (!row) throw notFound('Source')
  changed('knowledge')
  return view(row)
}
export function syncKnowledge(id: string): KnowledgeView {
  if (get(id).kind !== 'note' && !going.has(id)) start(id)
  return getKnowledge(id)
}
/** A deleted agent takes what only it knew with it. */
export function forgetAgent(agentId: string) {
  for (const k of all()) if (k.agentIds?.includes(agentId)) db.update(knowledge).set({ agentIds: k.agentIds.filter(a => a !== agentId) }).where(eq(knowledge.id, k.id)).run()
  changed('knowledge')
}
function clearOut(now: number) {
  for (const k of db.select().from(knowledge).all()) if (removed(k) && now - k.updatedAt > DAY) { db.delete(chunks).where(eq(chunks.sourceId, k.id)).run(); db.delete(knowledge).where(eq(knowledge.id, k.id)).run(); removeSetting(seenKey(k.id)) }
}

// ---- Pieces ----

const PIECE = 1200
/** Cuts a text where it takes a breath: at a heading, else a paragraph, else a sentence. */
export function cut(text: string, size = PIECE): string[] {
  const out: string[] = []
  let now = ''
  const push = () => { if (now.trim()) out.push(now.trim()); now = '' }
  for (const block of text.split(/\n{2,}|\n(?=#{1,6} )/)) {
    if (/^#{1,6} /.test(block) && now.length > size / 3) push()
    if (now && now.length + block.length > size) push()
    if (block.length <= size) { now += `${now && '\n\n'}${block}`; continue }
    for (const part of block.match(new RegExp(`[\\s\\S]{1,${size}}(?=\\n|$)|[\\s\\S]{1,${size}}[.!?](?=\\s)|[\\s\\S]{1,${size}}(?=\\s)|[\\s\\S]{1,${size}}`, 'g')) ?? []) { if (now && now.length + part.length > size) push(); now += now ? `\n${part.trim()}` : part.trim() }
  }
  push()
  return out
}
const LINES = 60
/** Code is cut at an empty line where there is one, and keeps the number of its first line. */
export function cutCode(text: string): { line: number; text: string }[] {
  const lines = text.split('\n').map(l => (l.length > 500 ? `${l.slice(0, 500)} ...` : l)), out: { line: number; text: string }[] = []
  for (let from = 0; from < lines.length;) {
    let to = Math.min(from + LINES, lines.length)
    if (to < lines.length) for (let i = to; i > from + LINES / 2; i--) if (!lines[i - 1].trim()) { to = i; break }
    const part = lines.slice(from, to).join('\n')
    out.push({ line: from + 1, text: part })
    from = to
  }
  return out
}
type Piece = { line?: number; text: string }
/** Puts one page in place of what was there. A page that says the same as before is left alone. */
function savePage(sourceId: string, path: string, title: string, pieces: Piece[]) {
  const here = and(eq(chunks.sourceId, sourceId), eq(chunks.path, path))
  const old = db.select({ title: chunks.title, text: chunks.text }).from(chunks).where(here).orderBy(asc(chunks.part)).all()
  if (old.length === pieces.length && old.every((c, i) => c.text === pieces[i].text && c.title === title)) return false
  db.transaction(tx => {
    if (old.length) tx.delete(chunks).where(here).run()
    pieces.forEach((p, part) => tx.insert(chunks).values({ sourceId, path, title, part, line: p.line, text: p.text }).run())
  })
  return true
}
const saveNote = (k: Knowledge) => {
  if (k.body.trim()) savePage(k.id, '', k.title, cut(k.body).map(text => ({ text }))); else db.delete(chunks).where(eq(chunks.sourceId, k.id)).run()
  db.update(knowledge).set({ status: 'ready', error: null, itemCount: 1, syncedAt: Date.now() }).where(eq(knowledge.id, k.id)).run()
}
const pathsOf = (sourceId: string) => db.selectDistinct({ path: chunks.path }).from(chunks).where(eq(chunks.sourceId, sourceId)).all().map(c => c.path)
function dropPages(sourceId: string, paths: string[]) {
  for (let i = 0; i < paths.length; i += 500) db.delete(chunks).where(and(eq(chunks.sourceId, sourceId), inArray(chunks.path, paths.slice(i, i + 500)))).run()
}

// ---- Reading, in the background ----

type Job = { id: string; config: KnowledgeConfig; title: string; stop: AbortSignal; step: (done: number, total: number | null) => void }
/** `note` is something the owner should know although it worked. */
type Done = { items: number; config?: Partial<KnowledgeConfig>; title?: string; note?: string }
const going = new Map<string, AbortController>(), line: string[] = []
const AT_ONCE = 2
/** Set by tests, which have no time to be polite. */
export const pace = { ms: 700 }

function start(id: string) {
  going.get(id)?.abort()
  const stop = new AbortController()
  going.set(id, stop)
  progress.delete(id)
  db.update(knowledge).set({ status: 'working', error: null }).where(eq(knowledge.id, id)).run()
  changed('knowledge')
  if (!line.includes(id)) line.push(id)
  void next()
}
let working = 0
const idle = new Set<() => void>()
/** Resolves once nothing is being read. */
export const knowledgeSettled = () => new Promise<void>(resolve => { if (!working && !line.length) resolve(); else idle.add(resolve) })
async function next() {
  if (working >= AT_ONCE) return
  const id = line.shift()
  if (!id) { if (!working) { for (const f of idle) f(); idle.clear() } return }
  working++
  try { await read(id) } finally { working--; void next() }
}
async function read(id: string) {
  const stop = going.get(id)
  if (!stop || stop.signal.aborted) return
  const k = db.select().from(knowledge).where(eq(knowledge.id, id)).get()
  if (!k || removed(k)) return void going.delete(id)
  let told = 0
  const step = (done: number, total: number | null) => { progress.set(id, { done, total }); if (Date.now() - told > 700) { told = Date.now(); changed('knowledge') } }
  const save = (patch: Partial<Knowledge>) => { if (going.get(id) === stop) db.update(knowledge).set(patch).where(eq(knowledge.id, id)).run() }
  try {
    const job = { id, config: k.config, title: k.title, stop: stop.signal, step }
    const done = await (k.kind === 'link' ? readLink(job) : k.kind === 'file' ? readFileSource(job) : readRepoSource(job))
    const now = get(id), title = done.title && now.title === firstTitle(k.kind, k.config) ? done.title.slice(0, 300) : undefined
    save({ status: 'ready', error: done.note ?? null, itemCount: done.items, syncedAt: Date.now(), title, ...((done.config || title) && { config: { ...now.config, ...done.config, ...(title && { tagKeys: keysAfter({ kind: k.kind, title }, id) }) } }) })
  } catch (err) {
    if (stop.signal.aborted) return
    if (!(err instanceof AppError)) console.error('[knowledge]', err instanceof Error ? err.message : err)
    save({ status: 'failed', error: err instanceof AppError ? err.message : 'Something went wrong while reading this. Try again.', itemCount: pathsOf(id).length })
  } finally {
    if (going.get(id) === stop) { going.delete(id); progress.delete(id) }
    changed('knowledge')
  }
}

/** When a page was last changed according to the site, so an unchanged one is not sent again. */
const seenKey = (id: string) => `knowledge_seen:${id}`
type Seen = Record<string, { etag?: string; modified?: string }>
/** Goes up when pages are read in a better way. What an older one took from a page is then fetched once more, also when the page itself did not change. */
const READER = 2
const NOT_PAGES = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|m?js|json|xml|rss|atom|zip|t?gz|dmg|exe|mp[34]|mov|webm|wav|woff2?|ttf|csv|xlsx?|pptx?|docx?|ics)$|\/(llms(-full)?|robots|humans)\.txt$/i
/** The same page written two ways is one page. */
const keyOf = (u: URL) => `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/(index\.html?)?$/, '')}${u.search}`
const folderOf = (u: URL) => u.pathname.replace(/[^/]*\.(html?|php|aspx?|jsp|md|txt|pdf)$/i, '').replace(/\/$/, '')
/** Parts of an address that only say in which language or version a page is. */
const LANGUAGE = /^(ar|bg|bn|ca|cs|da|de|el|en|es|et|fa|fi|fr|he|hi|hr|hu|id|it|ja|ko|lt|lv|ms|nb|nl|no|pl|pt|ro|ru|sk|sl|sr|sv|th|tr|uk|ur|vi|zh)([-_][a-z]{2,4})?$/i, VERSION = /^(v?\d+\.(\d+|x)(\.(\d+|x))?|latest|stable|next|canary|nightly)$/i
const says = (part: string) => LANGUAGE.test(part) || VERSION.test(part)
/** Newest first, with what is not released yet at the end. */
const age = (version = '') => (/^(latest|stable)$/i.test(version) || !version ? -1e9 : /^\d|^v\d/i.test(version) ? -version.replace(/^v/i, '').split('.').reduce((n, x, i) => n + (Number(x) || 0) / 1000 ** i, 0) : 1)
/** Documentation is often there once per version, and a help center once per language. One of each is enough, or old answers and translations take the place of the rest. `have` is what is there already. */
export function withoutCopies(list: URL[], folder: string, have: Set<string>): URL[] {
  const rows = list.map(u => {
    const parts = u.pathname.slice(folder.length + 1).split('/'), last = parts.findLastIndex(says), language = parts.find(p => LANGUAGE.test(p))
    return { u, plain: keyOf(new URL(`${folder}/${parts.filter(p => !says(p)).join('/')}${u.search}`, u)), inside: parts.slice(0, last + 1).join('/'), deeper: parts.slice(last + 1).some(Boolean), version: parts.find(p => VERSION.test(p)), foreign: !!language && !/^en/i.test(language) }
  }).toSorted((a, b) => Number(a.foreign) - Number(b.foreign) || age(a.version) - age(b.version))
  const copies = new Set<string>()
  const first = rows.filter(r => {
    // The start of a version or language goes the way of the pages in it. "/changelog/2.4" has none, so it is a page of its own.
    if (!r.deeper) return true
    if (have.has(r.plain)) { copies.add(r.inside); return false }
    have.add(r.plain)
    return true
  })
  return first.filter(r => !copies.has(r.inside) || (r.deeper && !r.version)).map(r => r.u)
}

async function readLink({ id, config, stop, step }: Job): Promise<Done> {
  const last = getSetting<{ reader?: number; pages?: Seen }>(seenKey(id)), seen = last?.reader === READER ? last.pages ?? {} : {}, now: Seen = {}, before = new Set(pathsOf(id))
  const given = webAddress(config.url ?? ''), text = textAddress(given)
  let site = given, robots: Robots = await getRobots(site, stop)
  const rest = () => sleep(Math.max(pace.ms, robots.delayMs), undefined, { signal: stop })
  const fresh = (path: string) => (before.has(path) && seen[path] ? { ...(seen[path].etag ? { 'if-none-match': seen[path].etag } : {}), ...(seen[path].modified ? { 'if-modified-since': seen[path].modified } : {}) } : {})
  /** Reads one page into its place. Gives back the pages it links to, or null when nothing changed. */
  const take = async (reply: WebReply) => {
    const path = reply.url.href
    const { etag, 'last-modified': modified } = reply.headers
    if (etag || modified) now[path] = { etag, modified }
    // Some sites hand out a PDF without saying that it is one.
    const kind = /pdf/.test(reply.type) || reply.body.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : /html/.test(reply.type) || !reply.type ? 'html' : /csv/.test(reply.type) ? 'table' : /text\/plain|markdown/.test(reply.type) ? 'text' : null
    if (!kind) throw new AppError('There is no text at this address, only a file the CRM cannot read')
    const file = fileName(reply) ?? (reply.url.pathname.split('/').at(-1) || path), whole = (text: string) => cut(text.slice(0, MAX_TEXT)).map(t => ({ text: t }))
    let title = file, pieces: Piece[], links: string[] = []
    if (kind === 'pdf') { const pdf = await takeApart({ what: 'pdf', data: reply.body }); title = pdf.title ?? file; pieces = whole(pdf.pages.join('\n\n')) }
    else if (kind === 'html') { const page = await takeApart({ what: 'html', data: reply.body, type: reply.type, url: reply.url.href }); title = page.title === reply.url.hostname ? fileName(reply) ?? page.title : page.title; pieces = whole(page.text); links = page.links }
    else pieces = kind === 'table' ? cutTable(reply.body.toString('utf8').slice(0, MAX_TEXT)) : whole(reply.body.toString('utf8').trim())
    if (!pieces.length) throw new AppError('There is no text on this page', { code: 'no_text' })
    stop.throwIfAborted()
    savePage(id, path, title, pieces)
    return { path, title, links }
  }
  if (!robots.allows(text)) throw new AppError(`${site.hostname} asks programs not to read this page. Paste the text as a note instead.`)
  const first = await getWeb(text, config.pages ? {} : fresh(site.href), stop), problem = first.status === 304 ? null : whyNot(first, text)
  if (problem) throw new AppError(problem)
  // Kept under the address people know, and not the one it was fetched from.
  if (text !== given) first.url = given
  if (!sameSite(first.url, site)) robots = await getRobots(first.url, stop)
  site = first.url
  if (first.status === 304) return { items: before.size }
  if (!config.pages) {
    const page = await take(first)
    dropPages(id, [...before].filter(p => p !== page.path))
    setSetting(seenKey(id), { reader: READER, pages: now })
    return { items: 1, title: page.title }
  }

  // Everything below the address that was given: /help and /help/start both cover /help/....
  let folder = folderOf(site)
  const asked = folderOf(given)
  // Sent on from there to a page further down. What was asked for still counts, in the language and version it picked.
  if (sameSite(site, given) && folder.startsWith(`${asked}/`)) { const more = folder.slice(asked.length + 1).split('/'); folder = [asked, ...more.slice(0, more.findLastIndex(says) + 1)].join('/') }
  const below = (u: URL) => sameSite(u, site) && (u.pathname === folder || u.pathname.startsWith(`${folder}/`)) && !NOT_PAGES.test(u.pathname)
  const known = new Set<string>(), todo: URL[] = [], later: URL[] = []
  const add = (href: string) => {
    let u: URL
    try { u = webAddress(href) } catch { return }
    // The same list sorted another way is not a new page, and such links never end.
    if (u.search && !site.search) return
    const key = keyOf(u)
    if (known.has(key) || !below(u) || !robots.allows(u)) return
    known.add(key)
    ;(u.pathname.slice(folder.length + 1).split('/').some(says) ? later : todo).push(u)
  }
  known.add(keyOf(site))
  for (const u of await getSitemap(site, robots.sitemaps, stop)) add(u)
  const mapped = todo.length + later.length > 0, unique = () => { todo.push(...withoutCopies(later.splice(0), folder, known)) }
  // Without a list of its own, the pages from last time and the links on each page show the way.
  if (mapped) unique(); else for (const p of before) add(p)
  const kept = new Set<string>(), total = () => Math.min(MAX_PAGES, todo.length + 1)
  let title = '', failed = 0, stopped = '', reason = '', around = false
  const keep = async (reply: WebReply) => { const page = await take(reply); kept.add(page.path); title ||= page.title; around ||= page.links.some(l => { const u = new URL(l); return sameSite(u, site) && !below(u) }); if (!mapped) page.links.forEach(add) }
  // The address itself may have nothing to read, while the pages below it do.
  try { await keep(first) } catch (err) { if (!(err instanceof AppError)) throw err; reason = err.message }
  step(kept.size, total())
  for (let i = 0; kept.size + failed < MAX_PAGES; i++) {
    if (i >= todo.length) unique()
    if (i >= todo.length) break
    await rest()
    const url = todo[i]
    try {
      const reply = await getWeb(url, fresh(url.href), stop)
      if (reply.status === 304) { kept.add(url.href); now[url.href] = seen[url.href] } else if (reply.status === 429) { stopped = `${site.hostname} asked us to slow down, so only a part was read. The rest follows tomorrow.`; break } else if (whyNot(reply, url)) { if (reply.status >= 500 && before.has(url.href)) kept.add(url.href); else failed++ } else if (below(reply.url) && !kept.has(reply.url.href)) await keep(reply)
    } catch (err) {
      if (stop.aborted) throw err
      // One page that cannot be taken apart must not cost all the others.
      if (!(err instanceof AppError)) console.error('[knowledge]', url.hostname, err instanceof Error ? err.message : err)
      reason ||= err instanceof AppError ? err.message : ''
      // Out of reach for a moment is no reason to forget what it said.
      if (err instanceof AppError && err.code === 'unreachable' && before.has(url.href)) kept.add(url.href); else failed++
    }
    step(kept.size, total())
  }
  if (!kept.size) throw new AppError(reason || 'There was nothing to read below this address', { code: 'no_text' })
  if (!stopped) dropPages(id, [...before].filter(p => !kept.has(p)))
  setSetting(seenKey(id), { reader: READER, pages: now })
  const notes = [stopped, !stopped && todo.length >= MAX_PAGES && `It has more pages than this. The first ${MAX_PAGES} were read. Add a link to a smaller part of the site if something is missing.`, failed > 0 && `${failed} ${failed === 1 ? 'page' : 'pages'} could not be read`,
    kept.size === 1 && !failed && around && folder && text === given && `There are no pages below this address, so only this one was read. For more, add a shorter one, such as ${site.host}${folder.slice(0, folder.lastIndexOf('/'))}`]
  return { items: stopped ? pathsOf(id).length : kept.size, title, note: notes.filter(Boolean).join('. ') || undefined }
}

const READS = /\.(pdf|docx|txt|text|md|markdown|csv|tsv|html?)$/i
const NOT_READABLE = 'The CRM can read PDF, Word (docx), text, Markdown and CSV files. Save it as one of those, or paste the text as a note.'
async function readFileSource({ id, config, step }: Job): Promise<Done> {
  let file: ReturnType<typeof getFile>
  try { file = getFile(config.fileId ?? '') } catch { throw new AppError('This file was deleted from Files. What was read before is still used.') }
  const ext = file.name.split('.').at(-1)!.toLowerCase(), data = readFile(file)
  const pages = new Map<string, Piece[]>(), whole = (text: string) => pages.set(file.name, cut(text.slice(0, MAX_TEXT)).map(t => ({ text: t })))
  if (ext === 'pdf') (await takeApart({ what: 'pdf', data })).pages.forEach((text, i) => { if (text) pages.set(`page ${i + 1}`, cut(text).map(t => ({ text: t }))) })
  else if (ext === 'docx') whole(await takeApart({ what: 'docx', data }))
  else if (ext === 'csv' || ext === 'tsv') pages.set(file.name, cutTable(data.toString('utf8').slice(0, MAX_TEXT)))
  else if (/^html?$/.test(ext)) whole((await takeApart({ what: 'html', data, type: 'text/html', url: 'https://file.invalid/' })).text)
  else {
    if (data.subarray(0, 8000).includes(0)) throw new AppError(NOT_READABLE)
    whole(data.toString('utf8'))
  }
  if (![...pages.values()].some(p => p.length)) throw new AppError('This file is empty')
  let done = 0
  for (const [path, pieces] of pages) { savePage(id, path, file.name, pieces); step(++done, pages.size) }
  dropPages(id, pathsOf(id).filter(p => !pages.has(p)))
  return { items: pages.size }
}
/** Each piece of a table starts with the names of its columns, or the numbers in it mean nothing. */
function cutTable(text: string): Piece[] {
  const [head = '', ...rows] = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(r => r.trim()), out: Piece[] = []
  let now = head
  for (const row of rows) { if (now !== head && now.length + row.length > PIECE) { out.push({ text: now }); now = head } now += `\n${row.slice(0, 4000)}` }
  if (now.trim()) out.push({ text: now })
  return out
}

async function readRepoSource({ id, config, stop, step }: Job): Promise<Done> {
  const { branch, commit } = await latest(config.repo ?? '', stop), before = new Set(pathsOf(id))
  if (commit === config.commit && before.size) return { items: before.size, config: { branch } }
  const kept = new Set<string>(), count = { skipped: 0 }
  let full = false
  for await (const { file, text } of readRepo(config.repo!, commit, config.folders, count, stop)) {
    stop.throwIfAborted()
    if (!text.trim()) continue
    if (kept.size >= MAX_REPO_FILES) { full = true; break }
    savePage(id, file, file.split('/').at(-1)!, cutCode(text))
    kept.add(file)
    step(kept.size, null)
    // Lets everything else on this computer get a turn.
    if (kept.size % 25 === 0) await new Promise(resolve => setImmediate(resolve))
  }
  if (!kept.size) throw new AppError(config.folders?.length ? 'There is no code to read in those folders' : 'There is no code to read in this repository')
  dropPages(id, [...before].filter(p => !kept.has(p)))
  return { items: kept.size, config: { branch, commit, skipped: count.skipped }, note: full ? `It has more files than this. The first ${MAX_REPO_FILES.toLocaleString('en-US')} were read. Choose only the folders that matter.` : undefined }
}

/** Once a day everything that can change is looked at again. */
export function refreshDue(now = Date.now()) {
  for (const k of all()) if ((k.kind === 'link' || k.kind === 'repo') && k.enabled && k.status !== 'working' && now - Math.max(k.syncedAt ?? 0, k.updatedAt) >= DAY) start(k.id)
  clearOut(now)
}
const cutUp = () => new Set(db.selectDistinct({ id: chunks.sourceId }).from(chunks).all().map(c => c.id))
export function startKnowledge() {
  // Closed in the middle of reading, or written before notes could be searched.
  const done = cutUp()
  for (const k of all()) if (k.kind === 'note') { if (k.body.trim() && !done.has(k.id)) saveNote(k) } else if (k.status === 'working') start(k.id)
  void every(3_600_000, 'knowledge refresh', () => refreshDue(), { everywhere: true })()
}
/** Sources that came from another computer. What was read there stayed there, so each one is read once here too. */
export function readHere(ids?: string[]) {
  const done = cutUp()
  for (const k of all()) if ((!ids || ids.includes(k.id)) && !going.has(k.id)) { if (k.kind === 'note') saveNote(k); else if (!done.has(k.id)) start(k.id) }
}

// ---- Finding things ----

const LITTLE = new Set('a an and are as at be but by can could did do does for from get had has have how i if in into is it its me my not of on or our out should so than that the their them then there these they this to us was we were what when where which who why will with would you your'.split(' '))
const wordsOf = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])]
/** Any of the words may fit, and a page that has more of them comes first. The start of a word is enough: "cancel" finds "cancellation". */
function matchFor(question: string) {
  const words = wordsOf(question).slice(0, 40), telling = words.filter(w => !LITTLE.has(w) && (w.length > 1 || /\d/.test(w)))
  const use = telling.length ? telling : words
  // People say "reset password", code says resetPassword or reset_password.
  const joined = use.slice(0, -1).flatMap((w, i) => [`${w}${use[i + 1]}`, `${w}_${use[i + 1]}`])
  return [...use, ...joined].map(w => `"${w}"${w.length > 3 ? '*' : ''}`).join(' OR ')
}
type Scope = { /** Only what this agent may know. Left out: everything. */ agentId?: string | null; /** Only what the whole company shares. */ companyOnly?: boolean; only?: 'text' | 'code'; sourceId?: string }
const within = ({ agentId, companyOnly, only, sourceId }: Scope) => all().filter(k => k.enabled && (!sourceId || k.id === sourceId) && (!k.agentIds || (!companyOnly && (!agentId || k.agentIds.includes(agentId)))) && (!only || (only === 'code') === (k.kind === 'repo')))
type Row = { id: number; sourceId: string; path: string; title: string; part: number; line: number | null; text: string }
const COLUMNS = 'c.id, c.source_id as sourceId, c.path, c.title, c.part, c.line, c.text'
const MOST = 5
/** What people run into is in the code itself. Its tests and old database changes use the same words, so those come last. */
const BESIDE = /(^|\/)(tests?|__tests__|specs?|fixtures|migrations)\/|\.(test|spec)\.\w+$/i

/** The best pieces for a question. A text comes with what stands right before and after it. */
export function searchKnowledge(query: string, { limit = 6, ...scope }: Scope & { limit?: number } = {}): KnowledgeHit[] {
  const sources = new Map(within(scope).map(k => [k.id, k])), match = matchFor(query)
  if (!sources.size || !match) return []
  const ids = JSON.stringify([...sources.keys()]), { first, last } = sqlite.prepare('select min(id) first, max(id) last from knowledge_chunks where source_id in (select value from json_each(?))').get(ids) as { first: number | null; last: number | null }
  if (first === null) return []
  const found = sqlite.prepare(`select ${COLUMNS} from knowledge_fts f join knowledge_chunks c on c.id = f.rowid where knowledge_fts match ? and f.rowid between ? and ? and c.source_id in (select value from json_each(?)) order by bm25(knowledge_fts, 6.0, 3.0, 1.0) limit 40`).all(match, first, last, ids) as Row[]
  const beside = (r: Row) => Number(sources.get(r.sourceId)!.kind === 'repo' && BESIDE.test(r.path))
  found.sort((a, b) => beside(a) - beside(b))
  const taken = new Map<string, Set<number>>(), out: KnowledgeHit[] = []
  for (const hit of found) {
    if (out.length >= limit) break
    const page = `${hit.sourceId} ${hit.path}`, used = taken.get(page) ?? new Set<number>()
    if (used.has(hit.part)) continue
    // Pieces on the same page that also fit and touch this one belong to the same answer.
    const near = new Set(found.filter(h => h.sourceId === hit.sourceId && h.path === hit.path).map(h => h.part))
    // A piece of code is long enough by itself, and there is read_code for the rest of the file.
    const around = sources.get(hit.sourceId)!.kind === 'repo' ? 0 : 1
    let from = hit.part - around, to = hit.part + around
    while (near.has(from - 1) && to - from + 1 < MOST) from--
    while (near.has(to + 1) && to - from + 1 < MOST) to++
    const rows = (sqlite.prepare(`select ${COLUMNS} from knowledge_chunks c where source_id = ? and path = ? and part between ? and ? order by part`).all(hit.sourceId, hit.path, from, to) as Row[]).filter(r => !used.has(r.part))
    for (const r of rows) used.add(r.part)
    taken.set(page, used)
    const k = sources.get(hit.sourceId)!
    out.push({ sourceId: k.id, source: k.title, kind: k.kind, path: hit.path, title: hit.title, line: rows[0].line, text: rows.map(r => r.text).join(k.kind === 'repo' ? '\n' : '\n\n') })
  }
  return out
}

export function listPages(id: string, search = '') {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  get(id)
  const rows = db.select({ path: chunks.path, title: sql<string>`max(${chunks.title})`, size: sql<number>`sum(length(${chunks.text}))` }).from(chunks).where(eq(chunks.sourceId, id)).groupBy(chunks.path).orderBy(asc(sql`min(${chunks.id})`)).all()
  return rows.filter(r => words.every(w => `${r.path} ${r.title}`.toLowerCase().includes(w)))
}
export function getPage(id: string, path: string) {
  const { kind } = get(id), rows = db.select().from(chunks).where(and(eq(chunks.sourceId, id), eq(chunks.path, path))).orderBy(asc(chunks.part)).all()
  if (!rows.length) throw notFound('Page')
  return { path, title: rows[0].title, text: rows.map(r => r.text).join(kind === 'repo' ? '\n' : '\n\n') }
}
/** A page by its address or its name, the way a search result says it. */
export function findPage(name: string, scope: Scope) {
  const sources = within(scope), wanted = name.trim().toLowerCase(), pages = sources.flatMap(k => listPages(k.id).map(p => ({ ...p, k })))
  const hit = pages.find(p => p.path.toLowerCase() === wanted) ?? pages.find(p => p.title.toLowerCase() === wanted || p.k.title.toLowerCase() === wanted) ?? pages.find(p => p.path.toLowerCase().endsWith(`/${wanted}`))
  return hit ? { source: hit.k, ...getPage(hit.k.id, hit.path) } : null
}
/** Whether this agent, or anyone, has code to look at. */
export const hasRepo = (agentId?: string | null) => within({ agentId, only: 'code' }).length > 0
export const companyHas = (only: 'text' | 'code') => within({ companyOnly: true, only }).length > 0
/** Whether a text names a file of a repository this agent reads. */
export function namesCode(text: string, agentId: string) {
  const names = [...new Set(text.split(/[\s"'`<>()[\]{},;:|]+/).map(w => w.replace(/^[./]+|[.!?]+$/g, '')).filter(w => w.length < 300 && /\.[a-z][a-z\d]{0,9}$/i.test(w)))].slice(0, 50)
  if (!names.length) return false
  const repos = within({ agentId, only: 'code' }).map(k => k.id)
  return repos.length > 0 && names.some(n => !!sqlite.prepare(`select 1 from knowledge_chunks where source_id in (select value from json_each(?)) and (path = ? or substr(path, -length(?)) = ?) limit 1`).get(JSON.stringify(repos), n, `/${n}`, `/${n}`))
}

// ---- What goes into every prompt ----

const SHORT = 6000, ROOM = 24_000
const pages = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const about = (k: Knowledge) => `"${inline(k.title, 120)}", ${k.kind === 'link' ? pages(k.itemCount, 'web page', 'web pages') : k.kind === 'file' ? 'a file' : k.kind === 'repo' ? `the code in ${inline(k.config.repo)}` : 'a note'}`
/** Short notes in full while there is room. Everything else by name, to be looked up. */
function split(list: Knowledge[]) {
  let room = ROOM
  const full: string[] = [], rest: Knowledge[] = []
  for (const k of list) {
    if (k.kind !== 'note') { if (k.itemCount) rest.push(k); continue }
    if (!k.body.trim()) continue
    if (k.body.length > SHORT || k.body.length > room) { rest.push(k); continue }
    room -= k.body.length
    full.push(`## ${k.title}\n${k.body}`)
  }
  return { full, rest }
}
function textOf(head: string, list: Knowledge[]) {
  const { full, rest } = split(list), texts = rest.filter(k => k.kind !== 'repo'), code = rest.filter(k => k.kind === 'repo')
  return [
    full.length && `${head}:\n\n${full.join('\n\n')}`,
    texts.length && `${full.length ? 'There is more' : head}. Look it up with search_knowledge before you say you do not know:\n${texts.map(k => `- ${about(k)}`).join('\n')}`,
    code.length && `You can also look at how things really work, with search_code:\n${code.map(k => `- ${about(k)}`).join('\n')}`,
  ].filter(Boolean).join('\n\n')
}
/** For everyone who writes or answers in the name of the business. */
export const companyKnowledge = () => textOf('What you know about the business', within({ companyOnly: true }))
/** Only for this agent. */
export const agentKnowledge = (agentId: string) => textOf('What you know for this job', all().filter(k => k.enabled && k.agentIds?.includes(agentId)))
/** For a prompt without tools: the notes, and what fits the question from everything else the company shares. */
export function knowledgeFor(...questions: (string | undefined)[]) {
  const { full, rest } = split(within({ companyOnly: true, only: 'text' })), looked = new Set(rest.map(k => k.id)), asked = questions.flatMap(q => (q?.trim() ? [q] : []))
  const titleWords = new Set(rest.flatMap(k => wordsOf(k.title)).filter(w => !LITTLE.has(w)))
  const hits = looked.size ? asked.flatMap(q => searchKnowledge([...wordsOf(q).filter(w => titleWords.has(w)), q.slice(0, 1000)].join(' '), { companyOnly: true, only: 'text', limit: 8 }).filter(h => looked.has(h.sourceId)).slice(0, Math.ceil(4 / asked.length))) : []
  const found = [...new Map(hits.map(h => [h.text, hitText(h)])).values()]
  return { notes: full.length ? `What you know about the business:\n\n${full.join('\n\n')}` : '', found: found.length ? `From the business's own pages and files, picked because they may help:\n${found.join('\n')}` : '' }
}
const WHOLE = 30_000, MOST_PIECES = 100
export function sourceOfTag(key: string) { const tags = tagKeysById(); return within({ companyOnly: true }).find(k => tags.get(k.id)!.includes(key)) }
export function taggedKnowledge(key: string, question: string) {
  const k = sourceOfTag(key)
  if (!k) return ''
  const rows = db.select().from(chunks).where(eq(chunks.sourceId, k.id)).limit(MOST_PIECES).all().sort((a, b) => a.id - b.id), text = rows.map((r, i) => `${k.kind === 'repo' && r.path !== rows[i - 1]?.path ? `${r.path}\n` : ''}${r.text}`).join('\n\n')
  if (rows.length < MOST_PIECES && text.length <= WHOLE) return text && (k.kind === 'note' ? `## ${k.title}\n${text}\n` : fence(k.title, text, WHOLE))
  return `Parts of "${inline(k.title)}":\n${searchKnowledge(question, { sourceId: k.id, limit: 5 }).map(hitText).join('\n') || '(Nothing in it fits this.)'}\n`
}
/** Pages and files can hold words of others, so they are fenced. What the owner wrote down is not. */
export const hitText = (h: KnowledgeHit) => (h.kind === 'note' ? `## ${h.source}\n${h.text}` : fence(`${h.source === h.title ? '' : `${h.source}, `}${h.title}${h.path && h.path !== h.title ? ` (${h.path}${h.line ? `, from line ${h.line}` : ''})` : ''}`, h.text, 7000))
