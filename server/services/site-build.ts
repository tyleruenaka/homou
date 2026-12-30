import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { FORM_CSS } from '../../shared/form-kit/render.ts'
import { FORM_SCRIPT } from '../../shared/form-kit/script.ts'
import type { FormDoc } from '../../shared/forms.ts'
import { fillFacts as put, takeOut } from '../../shared/site-kit/facts.ts'
import { needsNotice, siteScript } from '../../shared/site-kit/script.ts'
import { siteCompiler, wordsOf } from '../../shared/site-kit/css.ts'
import { withoutUnfilled } from '../../shared/site-kit/unfilled.ts'
import { fontFaces, fontOf, fontsOf, themeCss } from '../../shared/site-kit/theme.ts'
import { isRtl, type Facts, type PageSettings, type SiteContent, type SitePage, type VersionFile } from '../../shared/sites.ts'
import { inkOn, type WidgetDoc } from '../../shared/widget.ts'
import { db, files } from '../db/index.ts'
import * as shelf from '../host/shelf.ts'
import { normalizePhone } from '../lib/phone.ts'
import { getFile, readFile } from './files.ts'
import { fontFile, pictureFile, pictureSize } from './site-assets.ts'
import { flat, minify } from './site-css.ts'
import { embedHtml, escape, type EmbedOptions } from './site-embeds.ts'
import { bodyOf, htmlOf } from './site-html.ts'
import { legalDoc, widgetSettings } from './widget.ts'

export { takeOut } from '../../shared/site-kit/facts.ts'
export { embedHtml } from './site-embeds.ts'
export { compactHtml, parse, tidyHtml } from './site-html.ts'

export type SiteAsset = { type: string; body: string | Buffer; fileId?: undefined } | { type: string; fileId: string; hash: string; size: number; body?: undefined }
export const bytesOf = (asset: SiteAsset): Buffer => (asset.fileId ? readFile(getFile(asset.fileId)) : Buffer.from(asset.body as string))
export type BuiltSite = Map<string, SiteAsset> & { missing: string[] }
export type BuildOptions = { origin: string; siteId: string; facts: Facts; forms: (id: string) => FormDoc | null; page: string | null; preview?: boolean }
type Page = SiteContent['pages'][number]
type Ground = { content: SiteContent; o: BuildOptions; legal: () => WidgetDoc; sizes: Map<string, [number, number] | null>; pics: Set<string>; forms: Set<string>; needsScript: boolean }

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', xml: 'application/xml; charset=utf-8', txt: 'text/plain; charset=utf-8' }
const short = (text: string | Buffer) => createHash('sha256').update(text).digest('hex').slice(0, 10)

const dial = (phone: string) => normalizePhone(phone) ?? phone.replace(/[^\d+]/g, '')
export const fillFacts = (root: Element, facts: Facts, drop: boolean) => put(root, facts, { drop, dial })

const embedsOf = (g: Ground, page: Page, dark: boolean): EmbedOptions => ({ ...g.o, color: g.content.theme.colors.brand, legal: g.legal, pages: g.content.pages, path: page.path, dark, look: g.o.preview ? 'preview' : undefined, links: linksOf(g.content), settings: g.content.settings })
export const linksOf = (content: Pick<SiteContent, 'pages'>) => ({ privacy: content.pages.find(p => p.html.includes('data-homou="privacy"'))?.path ?? '/privacy', terms: content.pages.find(p => p.html.includes('data-homou="terms"'))?.path ?? '/terms' })
const isNight = (el: Element, g: Ground) => { const look = el.closest('[data-look]')?.getAttribute('data-look') ?? 'plain', { paper, brand } = g.content.theme.colors; return look === 'dark' || inkOn(look === 'brand' ? brand : paper) === '#ffffff' }

function drawPart(html: string, g: Ground, page: Page, isMain: boolean, times: Map<string, number>): Element {
  const root = bodyOf(html)
  fillFacts(root, g.o.facts, true)
  withoutUnfilled(root)
  if (isRtl(g.content.settings.language)) for (const el of root.querySelectorAll('[data-fact="phone"],[data-fact="address"]')) el.setAttribute('dir', 'auto')
  for (const el of root.querySelectorAll('[data-homou]')) {
    const kind = el.getAttribute('data-homou')!, attrs = Object.fromEntries([...el.attributes].filter(a => a.name.startsWith('data-')).map(a => [a.name.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), a.value]))
    const n = (times.get(attrs.id) ?? 0) + 1, inside = embedHtml(kind, attrs, { ...embedsOf(g, page, isNight(el, g)), n })
    if (!inside) { takeOut(el); continue }
    el.innerHTML = inside
    if (kind === 'form' && attrs.id) { g.forms.add(attrs.id); times.set(attrs.id, n) }
    if (kind === 'form' || kind === 'booking') g.needsScript = true
  }
  let first = isMain
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '', pic = /^\/_homou\/pic\/([\w-]+)\.svg$/.exec(src)?.[1], size = pic ? [1200, 900] : g.sizes.get(src)
    if (pic) g.pics.add(pic)
    img.removeAttribute('data-stand-in')
    if (!img.hasAttribute('alt')) img.setAttribute('alt', '')
    if (size && !img.hasAttribute('width') && !img.hasAttribute('height')) { img.setAttribute('width', String(size[0])); img.setAttribute('height', String(size[1])) }
    if (first || !isMain) img.removeAttribute('loading')
    else if (!img.hasAttribute('loading')) img.setAttribute('loading', 'lazy')
    if (first) img.setAttribute('fetchpriority', 'high')
    if (!img.hasAttribute('decoding')) img.setAttribute('decoding', 'async')
    first = false
  }
  for (const a of root.querySelectorAll('a[target="_blank"]:not([rel])')) a.setAttribute('rel', 'noopener')
  return root
}

const popups = (html: string) => [...new Set([...html.matchAll(/\shref="#form-([\w-]+)"/g)].map(m => m[1]))]
const summary = (main: Element) => { const text = [...main.querySelectorAll('p')].filter(p => !p.closest('[data-homou="form"],[data-slot="item"],details,li,figure,address')).map(p => p.textContent!.replace(/\s+/g, ' ').trim()).find(t => t.length > 50) ?? ''; return text.length > 160 ? `${text.slice(0, 157).replace(/\s\S*$/, '')}...` : text }
const once = (...codes: string[]) => [...new Set(codes.map(c => c.trim()).filter(Boolean))].join('\n')
export const fileOf = (path: string) => (path === '/' ? '/index.html' : `${path}.html`)
const inJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

function headOf(g: Ground, page: Page, about: string, sheet: string, script: string) {
  const { content: { settings: s, theme }, o: { origin, facts, page: online, preview } } = g, p = page.settings, home = page.path === '/', name = s.title || facts.name
  const title = p.title || (home ? name : name ? `${page.name} | ${name}` : page.name) || page.name, description = p.description || (home && s.description) || about || s.description, address = origin && origin + page.path
  const absolute = (path: string) => (path.startsWith('/') ? origin && origin + path : path), share = absolute(p.shareImage || s.shareImage), hidden = s.hidden || p.hidden || page.path === '/404'
  const meta = (key: 'name' | 'property', of: string, value: string) => (value ? `<meta ${key}="${of}" content="${escape(value)}">` : '')
  const business = home && facts.name && { '@context': 'https://schema.org', '@type': 'LocalBusiness', name: facts.name, ...(origin && { url: `${origin}/` }), ...(facts.phone && { telephone: dial(facts.phone) }), ...(facts.email && { email: facts.email }), ...(facts.address && { address: facts.address }), ...(share && { image: share }) }
  const icon = s.favicon || '/_homou/icon.svg'
  return [
    '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', `<title>${escape(title)}</title>`,
    meta('name', 'description', description), hidden ? '<meta name="robots" content="noindex">' : address && `<link rel="canonical" href="${escape(address)}">`, meta('name', 'google-site-verification', s.searchConsole), meta('name', 'theme-color', theme.colors.paper),
    meta('property', 'og:type', 'website'), meta('property', 'og:title', title), meta('property', 'og:description', description), meta('property', 'og:url', address), meta('property', 'og:site_name', name), meta('property', 'og:image', share), meta('name', 'twitter:card', share ? 'summary_large_image' : 'summary'),
    `<link rel="icon" href="${escape(icon)}"${icon.endsWith('.svg') ? ' type="image/svg+xml"' : ''}>`,
    ...(p.ownStyles ? [] : [...fontsOf(theme).map(key => `<link rel="preload" href="/_homou/fonts/${key}.woff2" as="font" type="font/woff2" crossorigin>`), `<link rel="stylesheet" href="${sheet}">`]),
    business && `<script type="application/ld+json">${inJson(business)}</script>`, script && `<script src="${script}" defer></script>`,
    s.chat && online && widgetSettings().on && `<script src="${online}/w.js" data-color="${theme.colors.brand}" async></script>`, once(s.head, p.head),
  ].filter(Boolean).join('\n') + (preview ? '\n<meta name="robots" content="noindex">' : '')
}

const lost = (): Page => ({
  id: '404', path: '/404', name: 'Page not found', position: 0, settings: { title: '', description: '', shareImage: '', hidden: true, inMenu: false, frame: true, head: '', bodyEnd: '' } satisfies PageSettings,
  html: '<section data-section="missing" data-look="plain" class="section-space-lg"><div class="wrap-narrow text-center"><p class="text-sm font-medium text-muted-foreground">404</p><h1 class="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">This page does not exist</h1><p class="mt-5 text-lg text-muted-foreground">The address may have changed, or there is a typo in it.</p><a href="/" class="mt-8 inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3.5 font-medium text-primary-foreground transition-opacity hover:opacity-85">Go to the home page</a></div></section>',
})
const letter = (name: string, brand: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${brand}"/><text x="32" y="33" fill="${inkOn(brand)}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="38" font-weight="700" text-anchor="middle" dominant-baseline="central">${escape([...name.trim()][0]?.toUpperCase() ?? '')}</text></svg>`

const measured = new Map<string, [number, number] | null>()
function kept({ fileId, mime }: VersionFile) {
  const row = db.select({ name: files.path, size: files.size }).from(files).where(eq(files.id, fileId!)).get()
  if (!row || shelf.size(row.name) === null) return null
  if (mime.startsWith('image/') && !measured.has(fileId!)) measured.set(fileId!, pictureSize(shelf.read(row.name, 0, 262_144)))
  return { type: mime, fileId: fileId!, hash: createHash('sha256').update(`${mime} ${fileId}`).digest('hex').slice(0, 32), size: row.size }
}

export async function buildSite(content: SiteContent, given: BuildOptions): Promise<BuiltSite> {
  const { theme, settings } = content, name = given.facts.name || settings.title, o = { ...given, facts: { ...given.facts, name, legal: given.facts.legal || name } }, out = new Map<string, SiteAsset>(), sizes: Ground['sizes'] = new Map()
  let doc: WidgetDoc | undefined
  const g: Ground = { content, o, legal: () => (doc ??= legalDoc(!o.preview)), sizes, pics: new Set(), forms: new Set(), needsScript: false }
  for (const file of content.files) {
    const there = file.fileId ? kept(file) : { type: /^(text\/|application\/(json|xml))/.test(file.mime) ? `${file.mime}; charset=utf-8` : file.mime, body: file.text ?? '' }
    if (!there) continue
    if (file.fileId) sizes.set(file.path, measured.get(file.fileId) ?? null)
    out.set(file.path, there)
  }

  const pages = [...content.pages].sort((a, b) => a.position - b.position), all = pages.some(p => p.path === '/404') ? pages : [...pages, lost()]
  const drawn = all.map(page => {
    const times = new Map<string, number>(), main = drawPart(page.html, g, page, true, times), frame = page.settings.frame, parts = [frame ? htmlOf(drawPart(content.header, g, page, false, times)) : '', htmlOf(main), frame ? htmlOf(drawPart(content.footer, g, page, false, times)) : '']
    const boxes = popups(parts.join('')).map(id => { const html = embedHtml('form', { id }, { ...embedsOf(g, page, false), popup: true }); if (html) { g.forms.add(id); g.needsScript = true } return html && `<template data-form="${id}">${html}</template>` }).filter(Boolean)
    const tag = main.querySelector('main') ? 'div' : 'main'
    return { page, about: summary(main), body: [frame && '<a href="#main" class="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">Skip to content</a>', parts[0], frame ? `<${tag} id="main">\n${parts[1]}\n</${tag}>` : parts[1], parts[2], ...boxes].filter(Boolean).join('\n') }
  })

  const build = await siteCompiler(), code = content.files.filter(f => /\.(html?|m?js)$/.test(f.path)).map(f => f.text ?? '')
  const css = [fontFaces(theme, '/_homou/fonts'), themeCss(theme), flat(build(wordsOf(...drawn.map(d => d.body), ...code))), g.forms.size ? minify(FORM_CSS) : ''].join('')
  out.set('/_homou/site.css', { type: TYPES.css, body: css })
  const { googleAnalytics, tagManager, metaPixel } = settings, notice = needsNotice(settings), counts = settings.stats && !o.preview
  let script = ''
  if (counts || g.needsScript || notice || googleAnalytics || tagManager || metaPixel || drawn.some(d => d.body.includes('"#chat"'))) {
    script = siteScript({ api: '/_homou', site: o.siteId, stats: counts, cookies: notice, ids: { googleAnalytics, tagManager, metaPixel } }, g.forms.size ? FORM_SCRIPT : null)
    out.set('/_homou/site.js', { type: TYPES.js, body: script })
  }
  for (const { page, about, body } of drawn) {
    const head = headOf(g, page, about, `/_homou/site.css?v=${short(css)}`, script && `/_homou/site.js?v=${short(script)}`), end = once(settings.bodyEnd, page.settings.bodyEnd), at = fileOf(page.path)
    if (!out.has(at)) out.set(at, { type: TYPES.html, body: `<!doctype html>\n<html lang="${escape(settings.language || 'en')}"${isRtl(settings.language) ? ' dir="rtl"' : ''}${page.path === '/404' ? ' data-missing' : ''}>\n<head>\n${head}\n</head>\n<body>\n${body}${end && `\n${end}`}\n</body>\n</html>\n` })
  }

  const missing: string[] = []
  for (const key of fontsOf(theme)) { const data = await fontFile(key); if (data) out.set(`/_homou/fonts/${key}.woff2`, { type: 'font/woff2', body: data }); else missing.push(fontOf(key).name) }
  for (const name of g.pics) { const svg = pictureFile(name, theme.colors); if (svg) out.set(`/_homou/pic/${name}.svg`, { type: TYPES.svg, body: svg }) }
  if (!settings.favicon) out.set('/_homou/icon.svg', { type: TYPES.svg, body: letter(name, theme.colors.brand) })
  const seen = settings.hidden ? [] : pages.filter(p => !p.settings.hidden && p.path !== '/404')
  if (o.origin && !settings.hidden && !out.has('/sitemap.xml')) out.set('/sitemap.xml', { type: TYPES.xml, body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${seen.map(p => `<url><loc>${escape(o.origin + p.path)}</loc></url>`).join('\n')}\n</urlset>\n` })
  if (!out.has('/robots.txt')) out.set('/robots.txt', { type: TYPES.txt, body: `User-agent: *\nAllow: /\n${o.origin && !settings.hidden ? `\nSitemap: ${o.origin}/sitemap.xml\n` : ''}` })
  return Object.assign(out, { missing })
}
export type { SitePage }
