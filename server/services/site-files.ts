import { and, eq, isNull, sql } from 'drizzle-orm'
import type { SiteFile } from '../../shared/sites.ts'
import { latin, slug } from '../../shared/slug.ts'
import { db, files, siteFiles, sitePages, sites, siteVersions } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { startOfDay } from '../workflows/plan.ts'
import { deleteFile, getFile, readFile, saveFile } from './files.ts'
import { keepDay } from './sites.ts'

export const LIMITS = { page: 500_000, text: 1_000_000, binary: 20_000_000, files: 500, all: 5_000_000 }
const TEXT: Record<string, string> = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', svg: 'image/svg+xml', xml: 'application/xml', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', webmanifest: 'application/manifest+json', vcf: 'text/vcard', ics: 'text/calendar', vtt: 'text/vtt' }
const BINARY: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf', zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
const endOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? ''
export const mimeOf = (path: string) => TEXT[endOf(path)] ?? BINARY[endOf(path)] ?? 'application/octet-stream'
export const isTextPath = (path: string) => endOf(path) in TEXT

export function touch(siteId: string) {
  const site = db.select({ at: sites.updatedAt }).from(sites).where(and(eq(sites.id, siteId), isNull(sites.deletedAt))).get()
  if (!site) throw notFound('Website')
  if (site.at < startOfDay(Date.now(), getAccount().timezone)) keepDay(siteId)
  db.update(sites).set({ updatedAt: Date.now() }).where(eq(sites.id, siteId)).run()
  changed('sites')
}
export function cleanPath(raw: string): string {
  const parts = latin(raw).replaceAll('\\', '/').split('/').filter(p => p && p !== '.').map(p => p.replace(/[^A-Za-z0-9._~@-]+/g, '-').replace(/^-+|-+$/g, ''))
  const path = `/${parts.join('/')}`
  if (!parts.length || parts.some(p => !p || p === '..') || path.length > 200) throw new AppError('Give this file a name with letters and numbers')
  if (parts[0].toLowerCase() === '_homou') throw new AppError('The folder "_homou" is kept for what every website needs. Pick another name.')
  return path
}
const at = (siteId: string, path: string) => and(eq(siteFiles.siteId, siteId), eq(siteFiles.path, path))
const VIEW = { id: siteFiles.id, siteId: siteFiles.siteId, path: siteFiles.path, mime: siteFiles.mime, size: siteFiles.size, isText: sql<boolean>`${siteFiles.fileId} is null`.mapWith(Boolean), updatedAt: siteFiles.updatedAt }
export const listFiles = (siteId: string): SiteFile[] => db.select(VIEW).from(siteFiles).where(eq(siteFiles.siteId, siteId)).orderBy(siteFiles.path).all()
export const hasFile = (siteId: string, path: string) => !!db.select({ id: siteFiles.id }).from(siteFiles).where(at(siteId, path)).get()
const viewOf = (siteId: string, path: string): SiteFile => db.select(VIEW).from(siteFiles).where(at(siteId, path)).get()!
function rowOf(siteId: string, path: string) {
  const row = db.select().from(siteFiles).where(at(siteId, path)).get()
  if (!row) throw notFound('File')
  return row
}
export const bytesOf = (text: string) => Buffer.byteLength(text)
export function assertRoom(siteId: string, added: number) {
  const { pages } = db.select({ pages: sql<number>`coalesce(sum(length(${sitePages.html})), 0)` }).from(sitePages).where(eq(sitePages.siteId, siteId)).get()!, { text } = db.select({ text: sql<number>`coalesce(sum(length(${siteFiles.text})), 0)` }).from(siteFiles).where(eq(siteFiles.siteId, siteId)).get()!
  if (pages + text + added > LIMITS.all) throw new AppError('The pages and code of one website can be 5 MB together. Take out what you do not need, or put long data in a file you upload.', { status: 413 })
}
function assertFew(siteId: string) {
  if (db.select({ n: sql<number>`count(*)` }).from(siteFiles).where(eq(siteFiles.siteId, siteId)).get()!.n >= LIMITS.files) throw new AppError(`A website can have ${LIMITS.files} files. Delete some you do not use any more.`)
}
export function assertNoPage(siteId: string, path: string) {
  const page = path === '/index.html' ? '/' : path.replace(/(\/index)?\.html$/, '')
  if (path.endsWith('.html') && db.select({ id: sitePages.id }).from(sitePages).where(and(eq(sitePages.siteId, siteId), eq(sitePages.path, page))).get()) throw new AppError('There is a page at this address already')
}

export function readText(siteId: string, path: string): string {
  const row = rowOf(siteId, path)
  if (row.text === null) throw new AppError('This file is not text, so it cannot be opened here')
  return row.text
}
export function writeText(siteId: string, rawPath: string, text: string): SiteFile {
  const path = cleanPath(rawPath), size = bytesOf(text), old = db.select().from(siteFiles).where(at(siteId, path)).get()
  if (endOf(path) in BINARY || old?.fileId) throw new AppError('This kind of file cannot be written as text. Upload it instead.')
  if (size > LIMITS.text) throw new AppError('A code file can be up to 1 MB', { status: 413 })
  if (!old) { assertFew(siteId); assertNoPage(siteId, path) }
  assertRoom(siteId, size - (old?.size ?? 0))
  touch(siteId)
  if (old) db.update(siteFiles).set({ text, size }).where(eq(siteFiles.id, old.id)).run()
  else db.insert(siteFiles).values({ siteId, path, mime: TEXT[endOf(path)] ?? 'text/plain', text, size }).run()
  return viewOf(siteId, path)
}
export function uploadTo(siteId: string, input: { data: Buffer; path?: string; name?: string; mime?: string }): SiteFile {
  const { data } = input, given = input.name ?? '', end = endOf(given) || Object.entries({ ...TEXT, ...BINARY }).find(([, mime]) => mime === input.mime?.split(';')[0])?.[0]
  const wanted = cleanPath(input.path || `/media/${slug(given.replace(/\.[^.]+$/, '')) || 'file'}${end ? `.${end}` : ''}`)
  if (!data.length) throw new AppError('This file is empty. Pick another one.')
  if (data.length > LIMITS.binary) throw new AppError('Files on a website can be up to 20 MB. For a long video, put it on YouTube and add the link.', { status: 413 })
  assertFew(siteId)
  let path = wanted
  for (let n = 2; hasFile(siteId, path); n++) path = wanted.replace(/(\.[^./]+)?$/, end => `-${n}${end}`)
  if (isTextPath(path)) return writeText(siteId, path, data.toString('utf8').replace(/^﻿/, ''))
  touch(siteId)
  const mime = BINARY[endOf(path)] ?? 'application/octet-stream', file = saveFile({ name: path.split('/').at(-1)!, mime, data, folder: 'Websites' })
  db.insert(siteFiles).values({ siteId, path, mime, fileId: file.id, size: data.length }).run()
  return viewOf(siteId, path)
}
export function dropBytes(ids: (string | null)[]) {
  for (const id of new Set(ids)) {
    if (!id || db.select({ id: siteFiles.id }).from(siteFiles).where(eq(siteFiles.fileId, id)).get() || db.select({ id: siteVersions.id }).from(siteVersions).where(sql`instr(${siteVersions.content}, ${id})`).get()) continue
    if (db.select({ id: files.id }).from(files).where(eq(files.id, id)).get()) deleteFile(id)
  }
}
export function removeFile(siteId: string, path: string) {
  const row = rowOf(siteId, path)
  touch(siteId)
  db.delete(siteFiles).where(eq(siteFiles.id, row.id)).run()
  dropBytes([row.fileId])
}
export function moveFile(siteId: string, from: string, rawTo: string): SiteFile {
  const row = rowOf(siteId, from), to = cleanPath(rawTo)
  if (to === from) return viewOf(siteId, from)
  if (hasFile(siteId, to)) throw new AppError('There is a file with this name already')
  if (isTextPath(to) === !!row.fileId) throw new AppError('Keep the same kind of ending, such as .css or .png')
  assertNoPage(siteId, to)
  touch(siteId)
  db.transaction(() => { db.update(siteFiles).set({ path: to, mime: mimeOf(to) }).where(eq(siteFiles.id, row.id)).run(); relink(siteId, from, to, 'file') })
  return viewOf(siteId, to)
}
export function mediaOf(siteId: string, path: string): { mime: string; tag: string; data: () => Buffer } {
  const row = rowOf(siteId, path)
  return { mime: row.mime, tag: `${row.id}-${row.updatedAt}`, data: () => (row.fileId ? readFile(getFile(row.fileId)) : Buffer.from(row.text ?? '')) }
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function linkTurner(from: string, to: string, kind: 'page' | 'file') {
  const find = kind === 'page' ? new RegExp(`(\\s(?:href|action|data-url)\\s*=\\s*["']?)${literal(from)}(?=/?["'#?\\s>])`, 'gi') : new RegExp(`(["'(,\\s=])${literal(from)}(?=["')#?,\\s>])`, 'g')
  return (text: string) => text.replace(find, (_, before: string) => before + to)
}
export function relink(siteId: string, from: string, to: string, kind: 'page' | 'file') {
  const turn = linkTurner(from, to, kind), same = (v: string) => (v === from ? to : v), site = db.select().from(sites).where(eq(sites.id, siteId)).get()!, { settings: s } = site
  db.update(sites).set({ header: turn(site.header), footer: turn(site.footer), settings: { ...s, head: turn(s.head), bodyEnd: turn(s.bodyEnd), favicon: same(s.favicon), shareImage: same(s.shareImage) } }).where(eq(sites.id, siteId)).run()
  for (const page of db.select().from(sitePages).where(eq(sitePages.siteId, siteId)).all()) {
    const p = page.settings, html = turn(page.html), settings = { ...p, head: turn(p.head), bodyEnd: turn(p.bodyEnd), shareImage: same(p.shareImage) }
    if (html !== page.html || JSON.stringify(settings) !== JSON.stringify(p)) db.update(sitePages).set({ html, settings, updatedAt: Math.max(Date.now(), page.updatedAt + 1) }).where(eq(sitePages.id, page.id)).run()
  }
  for (const file of db.select().from(siteFiles).where(and(eq(siteFiles.siteId, siteId), isNull(siteFiles.fileId))).all()) {
    const text = turn(file.text ?? '')
    if (text !== file.text) db.update(siteFiles).set({ text, size: bytesOf(text) }).where(eq(siteFiles.id, file.id)).run()
  }
}
