import { unzipSync, zipSync, type Zippable } from 'fflate'
import { and, eq } from 'drizzle-orm'
import { DEFAULT_PAGE_SETTINGS, type PageSettings, type SiteView } from '../../shared/sites.ts'
import { slug } from '../../shared/slug.ts'
import { db, sitePages } from '../db/index.ts'
import { AppError } from '../lib/errors.ts'
import { cleanPath, hasFile, isTextPath, LIMITS, mimeOf, removeFile, uploadTo, writeText } from './site-files.ts'
import { bytesOf } from './site-build.ts'
import { isDocument, takeDocument } from './site-html.ts'
import { exportSite } from './site-preview.ts'
import { addPage, getSite, pagesOf, saveVersion, siteOf, updatePage } from './sites.ts'

const MOST = 200_000_000
const bad = (why: string) => new AppError(why, { code: 'bad_zip' })
function open(data: Buffer): Map<string, Uint8Array> {
  let size = 0, count = 0
  const all = (() => {
    try {
      return unzipSync(new Uint8Array(data), { filter: f => {
        if (f.name.endsWith('/') || /(^|\/)(__MACOSX|\.git|node_modules)\/|(^|\/)(\.DS_Store|Thumbs\.db)$/i.test(f.name)) return false
        size += f.originalSize
        if (++count > LIMITS.files || size > MOST) throw bad(`A website can have ${LIMITS.files} files, and 200 MB in all`)
        return true
      } })
    } catch (err) { throw err instanceof AppError ? err : bad('This ZIP file could not be opened. Make a new one and try again.') }
  })()
  const names = Object.keys(all), top = names[0]?.split('/')[0], wrapped = names.length > 0 && names.every(n => n.startsWith(`${top}/`)) && !names.some(n => n === top)
  return new Map(names.map(n => [`/${wrapped ? n.slice(top.length + 1) : n}`, all[n]]))
}
const pagePath = (file: string) => file.toLowerCase().replace(/\.html?$/, '').replace(/\/index$/, '') || '/'

export async function importZip(siteId: string, data: Buffer): Promise<SiteView> {
  siteOf(siteId)
  const all = [...open(data)], isOurs = all.some(([name]) => name === '/_homou/site.css'), files = all.filter(([name]) => !name.startsWith('/_homou/') && !(isOurs && ['/404.html', '/robots.txt', '/sitemap.xml'].includes(name))), text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')
  if (!files.length) throw bad('This ZIP file is empty. Pick another one.')
  const written = files.filter(([name]) => /\.html?$/i.test(name)), big = written.find(([, bytes]) => bytes.length > LIMITS.text)
  if (big) throw new AppError(`${big[0].slice(1)} is too big for a page. Take the pictures out of it and put them into the ZIP as files.`, { status: 413 })
  const docs = new Map(written.filter(([, bytes]) => isDocument(text(bytes))).map(([name, bytes]) => [name, text(bytes)])), moved = new Map<string, string>()
  for (const [name] of files) moved.set(name, docs.has(name) ? pagePath(name) : cleanPath(name))
  const lead = (from: string) => (whole: string, before: string, link: string, after: string) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?|$)/i.test(link)) return whole
    const [, path, rest] = /^([^?#]*)(.*)$/s.exec(link)!, full = (() => { try { return decodeURIComponent(new URL(path, `http://x${from.split('/').map(encodeURIComponent).join('/')}`).pathname) } catch { return null } })()
    const to = full && (moved.get(full) ?? moved.get(`${full.replace(/\/$/, '')}/index.html`) ?? moved.get(`${full}.html`))
    return to ? `${before}${to}${rest}${after}` : whole
  }
  const inHtml = (from: string, html: string) => html.replace(/(\s(?:href|src|action|poster)\s*=\s*["'])([^"']*)(["'])/gi, lead(from)).replace(/(\ssrcset\s*=\s*["'])([^"']*)(["'])/gi, (_, a: string, set: string, z: string) => a + set.split(',').map(one => one.replace(/^(\s*)(\S+)(.*)$/s, lead(from))).join(',') + z).replace(/(\burl\(\s*["']?)([^"')]+)(["']?)/gi, lead(from))
  saveVersion(siteId, 'hand', 'Before the import')
  for (const [name, bytes] of files) {
    const path = moved.get(name)!, body = Buffer.from(bytes)
    if (docs.has(name) || !body.length) continue
    if (isTextPath(path)) { const code = text(bytes); writeText(siteId, path, /\.css$/i.test(path) ? code.replace(/(\burl\(\s*["']?|@import\s+["'])([^"')]+)(["']?)/gi, lead(name)) : code); continue }
    if (hasFile(siteId, path)) removeFile(siteId, path)
    uploadTo(siteId, { data: body, path, mime: mimeOf(path) })
  }
  const here = new Map(pagesOf(siteId).map(p => [p.path, p]))
  for (const [name, source] of [...docs].sort(([a], [b]) => a.length - b.length)) {
    const path = moved.get(name)!, { title = '', description = '', shareImage, head = '', html, frame } = takeDocument(inHtml(name, isOurs ? source.replace(/<script type="application\/ld\+json">[^<]*<\/script>/, '') : source)), old = here.get(path), ownStyles = /<style|rel=["']?stylesheet/i.test(head)
    const settings: Partial<PageSettings> = { ...DEFAULT_PAGE_SETTINGS, title: title.slice(0, 300), description: description.slice(0, 500), head, frame: frame ?? !ownStyles, ...(shareImage?.startsWith('https://') && { shareImage }), ...(ownStyles && { ownStyles }) }
    const label = title.split(/\s[|\u2013\u2014-]\s/)[0].trim().slice(0, 60) || path.split('/').at(-1)!.replaceAll('-', ' ') || 'Home'
    if (old) updatePage(siteId, old.id, { html }); else here.set(path, addPage(siteId, { name: label, path, html }))
    db.update(sitePages).set({ settings: { ...DEFAULT_PAGE_SETTINGS, ...settings, inMenu: old?.settings.inMenu ?? !path.slice(1).includes('/') } }).where(and(eq(sitePages.siteId, siteId), eq(sitePages.id, here.get(path)!.id))).run()
  }
  return getSite(siteId)
}

export async function siteZip(siteId: string): Promise<{ name: string; data: Uint8Array }> {
  const files: Zippable = {}, { name, updatedAt } = siteOf(siteId)
  for (const [path, asset] of await exportSite(siteId)) files[path.slice(1)] = [new Uint8Array(bytesOf(asset)), { level: /\.(woff2|png|jpe?g|webp|avif|gif|mp4|webm|zip)$/i.test(path) ? 0 : 6 }]
  return { name: `${slug(name) || 'website'}.zip`, data: zipSync(files, { mtime: updatedAt }) }
}
