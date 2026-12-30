import { createHash } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import { PAGES } from '../../shared/site-kit/plain.ts'
import { pour, read, renderUse } from '../../shared/site-kit/pour.ts'
import { depthOf, formIdsIn } from '../../shared/site-kit/markup.ts'
import { SECTIONS, sectionOf } from '../../shared/site-kit/sections/index.ts'
import { layoutFor, speak } from '../../shared/site-kit/speak.ts'
import { TEMPLATES, templateOf } from '../../shared/site-kit/templates.ts'
import { FONTS } from '../../shared/site-kit/theme.ts'
import { tradeNamed } from '../../shared/site-kit/trades.ts'
import { slug } from '../../shared/slug.ts'
import { DEFAULT_PAGE_SETTINGS, DEFAULT_SITE_SETTINGS, type Facts, type PageSettings, type SectionInfo, type SectionUse, type Site, type SiteContent, type SiteLive, type SitePage, type SiteRedirect, type SiteRow, type SiteTemplate, type SiteTheme, type SiteVersion, type SiteView, type TemplatePage, type VersionWhy } from '../../shared/sites.ts'
import { db, files, siteFiles, sitePages, sites, siteVersions } from '../db/index.ts'
import { changed } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { getAccount } from '../lib/settings.ts'
import { defaultLine } from '../providers/twilio-api.ts'
import { assertRoom, bytesOf, dropBytes, hasFile, LIMITS, linkTurner, listFiles, relink, touch } from './site-files.ts'
import { bookingOf, listCalendars } from './calendars.ts'
import { hostsOf } from './domains.ts'
import { listForms, makeForm } from './forms.ts'
import { fillFacts } from './site-build.ts'
import { bodyOf, isDocument, parse, takeDocument, tidyHtml } from './site-html.ts'
import { widgetSettings } from './widget.ts'

export { mediaOf, moveFile, readText, removeFile, uploadTo, writeText } from './site-files.ts'

const DAY = 86_400_000, VERSIONS = 30
const short = z.string().trim().max(300), code = z.string().max(200_000), picture = z.string().trim().max(500).regex(/^(\/[^\s"<>]*|https:\/\/[^\s"<>]+)?$/, 'Pick a picture, or paste an address that starts with https://')
const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'Pick a color'), font = z.enum(FONTS.map(f => f.key) as [string, ...string[]], 'Pick a font from the list')
const pasted = (find: RegExp, why: string) => z.string().trim().max(2_000).transform((v, ctx) => { const id = v && (find.exec(v)?.[0] ?? null); if (id === null) ctx.addIssue({ code: 'custom', message: why }); return id ?? '' })
export const themeInput: z.ZodType<SiteTheme> = z.object({ palette: short, colors: z.object({ brand: color, accent: color, ink: color, paper: color, soft: color }), fonts: z.object({ heading: font, body: font }), corners: z.enum(['sharp', 'soft', 'round']), spacing: z.enum(['snug', 'normal', 'airy']) })
const target = z.string().trim().max(500).regex(/^(\/(?!\/)|https?:\/\/|mailto:|tel:)[^\s"<>]*$/, 'A redirect goes to a page such as /about, or to a URL that starts with https://')
export const siteSettingsInput = z.object({
  title: short, description: z.string().trim().max(500), language: z.string().trim().regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/, 'Type a language code such as en or es'), favicon: picture, shareImage: picture, hidden: z.boolean(), chat: z.boolean(), stats: z.boolean(), cookieNotice: z.enum(['auto', 'on', 'off']),
  redirects: z.array(z.object({ from: z.string().trim().max(300).transform(v => `/${v.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, '')}`).refine(v => v !== '/' && !/[\s"<>]/.test(v), 'Type the old URL like /old-page'), to: target })).max(500),
  head: code, bodyEnd: code,
  googleAnalytics: pasted(/\bG-[A-Z0-9]{4,}\b/, 'A Google Analytics ID starts with G-'), tagManager: pasted(/\bGTM-[A-Z0-9]{4,}\b/, 'A Google Tag Manager ID starts with GTM-'), metaPixel: pasted(/\b\d{8,20}\b/, 'A Meta Pixel ID is a long number'), searchConsole: pasted(/(?<=content=["'])[^"']+|^[\w-]{20,100}$/, 'Paste the tag that Google Search Console shows you'),
}).partial()
export const pageSettingsInput = z.object({ title: short, description: z.string().trim().max(500), shareImage: picture, hidden: z.boolean(), inMenu: z.boolean(), frame: z.boolean(), ownStyles: z.boolean(), head: code, bodyEnd: code }).partial()
const html = z.string()
export const siteInput = z.object({ name: short, template: short, theme: themeInput }).partial()
export const sitePatch = z.object({ name: short.min(1, 'Give your website a name'), theme: themeInput, header: html, footer: html, settings: siteSettingsInput }).partial()
export const pageInput = z.object({ name: short.min(1, 'Give the page a name'), path: short, html, from: short, kind: short, settings: pageSettingsInput }).partial({ path: true, html: true, from: true, kind: true, settings: true })
export const pageBack = z.object({ page: z.object({ id: z.string().regex(/^[\w-]{1,64}$/), path: short, name: short, html, settings: pageSettingsInput, position: z.number().int().min(0) }) })
export const pagePatch = z.object({ name: short.min(1, 'Give the page a name'), path: short, html, settings: pageSettingsInput, openedAt: z.number().int() }).partial()

export function facts(): Facts {
  const a = getAccount(), number = duty.mine() ? defaultLine()?.number : duty.reach()?.phone, name = a.businessName || a.ownerName
  return { name, legal: widgetSettings().legalName || a.businessName || name, phone: formatPhone(number || a.ownerPhone) || a.ownerPhone, email: a.ownerEmail, address: a.address.replace(/\s*\n\s*/g, ', '), year: String(new Date().getFullYear()) }
}

type Row = typeof sites.$inferSelect
const siteFrom = ({ scan: _, deletedAt: __, ...row }: Row): Site => ({ ...row, settings: { ...DEFAULT_SITE_SETTINGS, ...row.settings } })
const pageFrom = ({ createdAt: _, ...row }: typeof sitePages.$inferSelect): SitePage => ({ ...row, settings: { ...DEFAULT_PAGE_SETTINGS, ...row.settings } })
export function siteOf(id: string): Site {
  const row = db.select().from(sites).where(and(eq(sites.id, id), isNull(sites.deletedAt))).get()
  if (!row) throw notFound('Website')
  return siteFrom(row)
}
export const pagesOf = (siteId: string): SitePage[] => db.select().from(sitePages).where(eq(sitePages.siteId, siteId)).orderBy(asc(sitePages.position), asc(sitePages.createdAt)).all().map(pageFrom)
function pageOf(siteId: string, pageId: string): SitePage {
  const row = db.select().from(sitePages).where(and(eq(sitePages.id, pageId), eq(sitePages.siteId, siteId))).get()
  if (!row) throw notFound('Page')
  return pageFrom(row)
}
export function contentOf(siteId: string): SiteContent {
  const { theme, header, footer, settings } = siteOf(siteId)
  return {
    theme, header, footer, settings, pages: pagesOf(siteId).map(({ siteId: _, updatedAt: __, ...page }) => page),
    files: db.select().from(siteFiles).where(eq(siteFiles.siteId, siteId)).orderBy(asc(siteFiles.path)).all().map(f => ({ path: f.path, mime: f.mime, ...(f.fileId ? { fileId: f.fileId } : { text: f.text ?? '' }) })),
  }
}
export const hashOf = (content: unknown) => createHash('sha256').update(JSON.stringify(content, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))).digest('hex').slice(0, 32)

const addressOf = (site: Pick<Site, 'live'>, hosts: string[]) => (site.live ? (hosts[0] ? `https://${hosts[0]}` : site.live.url) : null)
const isChanged = (site: Pick<Site, 'id' | 'live'>) => !!site.live && hashOf(contentOf(site.id)) !== site.live.hash

export function listSites(): SiteRow[] {
  const count = new Map(db.select({ id: sitePages.siteId, n: sql<number>`count(*)` }).from(sitePages).groupBy(sitePages.siteId).all().map(r => [r.id, r.n]))
  return db.select({ id: sites.id, name: sites.name, live: sites.live, createdAt: sites.createdAt, updatedAt: sites.updatedAt }).from(sites).where(isNull(sites.deletedAt)).orderBy(desc(sites.updatedAt)).all()
    .map(s => ({ ...s, url: addressOf(s, hostsOf(s.id)), pages: count.get(s.id) ?? 0, changed: isChanged(s) }))
}
export function getSite(id: string): SiteView {
  const site = siteOf(id), hosts = hostsOf(id)
  return { ...site, url: addressOf(site, hosts), hosts, changed: isChanged(site), pages: pagesOf(id), files: listFiles(id), facts: facts() }
}

export function ownName(root: Element, name: string) {
  for (const el of root.querySelectorAll('[data-fact="name"]')) { el.removeAttribute('data-fact'); el.textContent = name }
}
export function formNamed(name: string, template: string) {
  const { id } = listForms().find(f => f.kind === 'form' && f.name === name) ?? makeForm({ kind: 'form', template, name })
  return { id, name }
}
const openCalendar = () => { const all = listCalendars().filter(c => c.active); return all.find(c => bookingOf(c).on) ?? all[0] }
export function fillersOf(siteId: string, make = true): { form: { id: string; name: string } | null; calendar: { slug: string; name: string } | null } {
  const { header, footer, pages } = contentOf(siteId), forms = listForms(), used = [...pages.map(p => p.html), header, footer].flatMap(formIdsIn).map(id => forms.find(f => f.id === id)).find(Boolean) ?? forms.find(f => f.kind === 'form' && f.name === 'Contact'), calendar = openCalendar()
  return { form: used ? { id: used.id, name: used.name } : make ? formNamed('Contact', 'contact') : null, calendar: calendar ? { slug: calendar.slug, name: calendar.name } : null }
}
type Fill = { form: () => string; name: string }
const WITH: Fill = { form: () => formNamed('Contact', 'contact').id, name: '' }
const connected = (html: string, form: Fill['form']) => html.replace(/(data-homou="(form|booking)" data-id=")"/g, (_, start: string, kind: string) => `${start}${kind === 'form' ? form() : openCalendar()?.slug ?? ''}"`)
function drawn(use: SectionUse, { form, name } = WITH): string {
  const root = bodyOf(renderUse(use, parse)), about = facts()
  if (name && name !== about.name) ownName(root, name)
  fillFacts(root, about, false)
  return connected(tidyHtml(root.innerHTML), form)
}

let shelf: { sections: SectionInfo[]; templates: Pick<SiteTemplate, 'key' | 'name' | 'description' | 'icon' | 'theme'>[] } | null = null
export const library = () => (shelf ??= { sections: SECTIONS.map(s => ({ ...s, html: tidyHtml(s.html) })), templates: TEMPLATES.map(({ key, name, description, icon, theme }) => ({ key, name, description, icon, theme })) })

const LEGAL = { privacy: { path: '/privacy', name: 'Privacy policy' }, terms: { path: '/terms', name: 'Terms' } } as const
const legalPage = (kind: keyof typeof LEGAL) => ({ ...LEGAL[kind], settings: { ...DEFAULT_PAGE_SETTINGS, inMenu: false }, html: `<section data-section="${kind}" data-look="plain" class="section-space">\n  <div class="wrap-narrow">\n    <h1 class="text-4xl font-semibold tracking-tight sm:text-5xl">${LEGAL[kind].name}</h1>\n    <div data-homou="${kind}" class="mt-8"></div>\n  </div>\n</section>` })
const blankPage = (name: string) => `<section data-section="text" data-look="plain" class="section-space">\n  <div class="wrap-narrow">\n    <h1 data-slot="title" class="text-4xl font-semibold tracking-tight sm:text-5xl">${name.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</h1>\n    <p data-slot="text" class="mt-6 text-lg text-muted-foreground">Say what this page is about.</p>\n  </div>\n</section>`

export function createSite(input: z.infer<typeof siteInput> = {}, made?: Fill & { template: SiteTemplate; description: string }): SiteView {
  const template = made?.template ?? templateOf(input.template || 'blank'), draw = (use: SectionUse) => drawn(use, made)
  if (!template) throw notFound('Template')
  const pages = [...template.pages.map(p => ({ path: p.path, name: p.name, html: p.sections.map(draw).join('\n\n'), settings: { ...DEFAULT_PAGE_SETTINGS, ...p.settings } })), ...(['privacy', 'terms'] as const).filter(k => !template.pages.some(p => p.path === LEGAL[k].path)).map(legalPage)]
  const id = db.transaction(tx => {
    const { id } = tx.insert(sites).values({ name: input.name || getAccount().businessName || 'My website', theme: input.theme ?? template.theme, header: draw(template.header), footer: draw(template.footer), settings: { ...DEFAULT_SITE_SETTINGS, title: input.name ?? '', description: made?.description ?? '' } }).returning().get()
    pages.forEach((page, position) => tx.insert(sitePages).values({ ...page, siteId: id, position }).run())
    return id
  })
  changed('sites')
  return getSite(id)
}
export function updateSite(id: string, patch: z.infer<typeof sitePatch>): SiteView {
  const site = siteOf(id), { settings, header, footer, ...rest } = patch
  for (const part of [header, footer]) if (part) { if (bytesOf(part) > LIMITS.page) throw new AppError('The header and the footer of a website can be up to 500 KB each', { status: 413 }); assertFlat(part) }
  touch(id)
  db.update(sites).set({ ...rest, ...(header !== undefined && { header: tidyHtml(header) }), ...(footer !== undefined && { footer: tidyHtml(footer) }), settings: { ...site.settings, ...settings } }).where(eq(sites.id, id)).run()
  return getSite(id)
}
export function deleteSite(id: string) {
  siteOf(id)
  const old = db.select({ id: sites.id }).from(sites).where(and(isNotNull(sites.deletedAt), lt(sites.deletedAt, Date.now() - 30 * DAY))).all().map(s => s.id)
  if (old.length) {
    const bytes = db.select({ id: siteFiles.fileId }).from(siteFiles).where(inArray(siteFiles.siteId, old)).all().map(f => f.id)
    db.delete(sites).where(inArray(sites.id, old)).run()
    dropBytes(bytes)
  }
  db.update(sites).set({ deletedAt: Date.now() }).where(eq(sites.id, id)).run()
  changed('sites', 'domains')
}
export function bringBackSite(id: string): SiteView {
  db.update(sites).set({ deletedAt: null }).where(eq(sites.id, id)).run()
  changed('sites', 'domains')
  return getSite(id)
}
export function copySite(id: string): SiteView {
  const { name } = siteOf(id), content = contentOf(id)
  const copy = db.transaction(tx => {
    const { id: to } = tx.insert(sites).values({ name: `${name} copy`, theme: content.theme, header: content.header, footer: content.footer, settings: content.settings }).returning().get()
    for (const { id: _, ...page } of content.pages) tx.insert(sitePages).values({ ...page, siteId: to }).run()
    for (const f of tx.select().from(siteFiles).where(eq(siteFiles.siteId, id)).all()) tx.insert(siteFiles).values({ siteId: to, path: f.path, mime: f.mime, text: f.text, fileId: f.fileId, size: f.size }).run()
    return to
  })
  changed('sites')
  return getSite(copy)
}
export function setLive(id: string, live: SiteLive | null) {
  db.update(sites).set({ live, updatedAt: siteOf(id).updatedAt }).where(eq(sites.id, id)).run()
  changed('sites')
}

function pathFor(given = ''): string | null {
  const said = given.replace(/^https?:\/\/[^/]+/, ''), path = `/${said.split('/').map(part => slug(part.trim().replace(/\.html?$/i, ''), 120)).filter(Boolean).join('/')}`.slice(0, 120)
  if (path === '/') return /[^/\s]/.test(said) ? null : '/'
  return path === '/index' ? '/index-page' : path
}
const isTaken = (siteId: string, path: string, own?: string) => db.select({ id: sitePages.id }).from(sitePages).where(and(eq(sitePages.siteId, siteId), eq(sitePages.path, path))).all().some(p => p.id !== own) || hasFile(siteId, `${path}.html`)
function freePath(siteId: string, wanted: string) {
  let path = wanted
  for (let n = 2; isTaken(siteId, path); n++) path = `${wanted}-${n}`
  return path
}
const taken = () => new AppError('Another page has this address already. Pick a different one.', { status: 409, code: 'taken' })

function assertFlat(html: string) { if (depthOf(html) > 5_000) throw new AppError('There are too many boxes inside each other in this HTML. Check that every tag is closed.') }
function checkHtml(siteId: string, source: string, before = 0): { html: string; settings: Partial<PageSettings> } {
  const { html, title, description, shareImage, head, frame } = isDocument(source) ? takeDocument(source) : { html: source } as ReturnType<typeof takeDocument>, clean = tidyHtml(html), size = bytesOf(clean)
  if (size > LIMITS.page) throw new AppError('A page can be up to 500 KB. Upload pictures as files instead of putting them into the page.', { status: 413 })
  if (size > before) assertRoom(siteId, size - before)
  assertFlat(clean)
  return { html: clean, settings: { ...(title && { title: title.slice(0, 300) }), ...(description && { description: description.slice(0, 500) }), ...(shareImage && picture.safeParse(shareImage).success && { shareImage }), ...(head && { head }), ...(frame === false && { frame }) } }
}
function sampleOf({ settings: { trade } }: Site, kind: string | undefined) {
  if (!kind) return
  const [page, key] = kind.split('/').reverse(), path = `/${page}`, own = tradeNamed(trade)?.template
  return (key ? TEMPLATES.filter(t => t.key === key) : TEMPLATES.toSorted((a, b) => Number(b.key === own) - Number(a.key === own))).flatMap(t => t.pages).find(p => p.path === path || (!key && PAGES[p.path]?.[0] === path))
}
function spoken(siteId: string, path: string, sections: SectionUse[], title?: string): string {
  const { header, footer, settings: { trade, offers }, pages } = contentOf(siteId), about = facts(), form = () => fillersOf(siteId).form!.id
  return sections.reduce((html, { key, look, fill }) => {
    const voice = { header, footer, pages: [...pages, { path, html }], trade, services: offers, page: path }, root = parse(speak(sectionOf(layoutFor(key, voice, parse))!, voice, about, parse))
    if (look) root.setAttribute('data-look', look)
    if (fill?.top) pour(root, { ...read(root), top: true, ...(title && { title }) })
    fillFacts(root, about, false)
    return `${html}${html && '\n\n'}${connected(tidyHtml(root.outerHTML), form)}`
  }, '')
}
function madePage(site: Site, input: z.infer<typeof pageInput>, path: string, sample?: TemplatePage): { html: string; settings?: Partial<PageSettings> } {
  if (input.from) { const p = pageOf(site.id, input.from); return { html: p.html, settings: { ...p.settings, title: '' } } }
  return sample ? { html: spoken(site.id, path, sample.sections, sample.name === input.name ? undefined : input.name), settings: sample.settings } : { html: input.html === undefined ? blankPage(input.name) : connected(input.html, () => fillersOf(site.id).form!.id) }
}
export function addPage(siteId: string, input: z.infer<typeof pageInput>): SitePage {
  const site = siteOf(siteId), legal = input.kind === 'privacy' || input.kind === 'terms' ? legalPage(input.kind) : null, known = legal && pagesOf(siteId).find(p => p.path === legal.path)
  if (known) return known
  const sample = input.from || legal ? undefined : sampleOf(site, input.kind), given = input.path && pathFor(input.path), suggested = legal?.path ?? (sample?.name === input.name ? sample.path : undefined)
  if (given && (given === '/' || isTaken(siteId, given))) throw taken()
  const path = given || freePath(siteId, [suggested, pathFor(input.name), sample?.path].find(p => p && p !== '/') ?? '/page'), made = legal ?? madePage(site, input, path, sample), { html, settings } = checkHtml(siteId, made.html), position = Math.max(-1, ...pagesOf(siteId).map(p => p.position)) + 1
  return putPage(site, { path, name: input.name, html, settings: { ...DEFAULT_PAGE_SETTINGS, ...made.settings, ...settings, ...input.settings }, position })
}
export function bringBackPage(siteId: string, { page }: z.infer<typeof pageBack>): SitePage {
  const site = siteOf(siteId), there = db.select({ siteId: sitePages.siteId }).from(sitePages).where(eq(sitePages.id, page.id)).get()
  if (there) return pageOf(siteId, page.id)
  return putPage(site, { ...page, path: freePath(siteId, pathFor(page.path) ?? '/page'), html: checkHtml(siteId, page.html).html, settings: { ...DEFAULT_PAGE_SETTINGS, ...page.settings } })
}
function putPage({ id: siteId, settings: s }: Site, page: Omit<typeof sitePages.$inferInsert, 'siteId'>): SitePage {
  touch(siteId)
  const id = db.transaction(tx => {
    if (s.redirects.some(r => r.from === page.path)) tx.update(sites).set({ settings: { ...s, redirects: s.redirects.filter(r => r.from !== page.path) } }).where(eq(sites.id, siteId)).run()
    return tx.insert(sitePages).values({ ...page, siteId }).returning().get().id
  })
  return pageOf(siteId, id)
}
export function updatePage(siteId: string, pageId: string, patch: z.infer<typeof pagePatch>): SitePage {
  const page = pageOf(siteId, pageId), { settings: s } = siteOf(siteId), written = patch.html === undefined ? null : checkHtml(siteId, patch.html, bytesOf(page.html))
  if (written && patch.openedAt !== undefined && patch.openedAt < page.updatedAt && written.html !== page.html) throw new AppError('This page was changed somewhere else since you opened it.', { status: 409, code: 'stale', data: { page } })
  const path = patch.path === undefined || patch.path === page.path ? page.path : pathFor(patch.path) ?? page.path
  if (path !== page.path && (page.path === '/' || path === '/')) throw new AppError(page.path === '/' ? 'The home page is always at the address of your website itself' : 'Your website has a home page already')
  if (path !== page.path && isTaken(siteId, path, pageId)) throw taken()
  touch(siteId)
  db.transaction(tx => {
    const news = written && written.html !== page.html
    tx.update(sitePages).set({ ...(patch.name && { name: patch.name }), path, ...(written && { html: written.html }), settings: { ...page.settings, ...written?.settings, ...patch.settings }, updatedAt: news ? Math.max(Date.now(), page.updatedAt + 1) : page.updatedAt }).where(eq(sitePages.id, pageId)).run()
    if (path === page.path) return
    const redirects = [...s.redirects.filter(r => r.from !== path && r.from !== page.path).map(r => ({ ...r, to: linkTurner(page.path, path, 'page')(` href="${r.to}"`).slice(7, -1) })), { from: page.path, to: path }]
    tx.update(sites).set({ settings: { ...s, redirects } }).where(eq(sites.id, siteId)).run()
    relink(siteId, page.path, path, 'page')
  })
  return pageOf(siteId, pageId)
}
export function deletePage(siteId: string, pageId: string) {
  if (pageOf(siteId, pageId).path === '/') throw new AppError('A website needs its home page. You can change everything on it instead.')
  touch(siteId)
  db.delete(sitePages).where(eq(sitePages.id, pageId)).run()
}
export function orderPages(siteId: string, ids: string[]) {
  touch(siteId)
  db.transaction(tx => ids.forEach((id, position) => tx.update(sitePages).set({ position, updatedAt: sql`${sitePages.updatedAt}` }).where(and(eq(sitePages.id, id), eq(sitePages.siteId, siteId))).run()))
}

export function listVersions(siteId: string): SiteVersion[] {
  const { live } = siteOf(siteId)
  return db.select({ id: siteVersions.id, siteId: siteVersions.siteId, name: siteVersions.name, why: siteVersions.why, createdAt: siteVersions.createdAt }).from(siteVersions).where(eq(siteVersions.siteId, siteId)).orderBy(desc(siteVersions.createdAt), desc(siteVersions.id)).all().map(v => ({ ...v, live: v.id === live?.versionId }))
}
export function versionOf(siteId: string, versionId: string): SiteContent {
  const row = db.select({ content: siteVersions.content }).from(siteVersions).where(and(eq(siteVersions.id, versionId), eq(siteVersions.siteId, siteId))).get()
  if (!row) throw notFound('Version')
  return row.content
}
const DAY_BEFORE = 'Before the first change of the day'
export const keepDay = (siteId: string) => { saveVersion(siteId, 'hand', DAY_BEFORE) }
export function saveVersion(siteId: string, why: VersionWhy, name = '', keep?: string): string {
  const content = contentOf(siteId), all = listVersions(siteId)
  if (all[0] && (!name || name === DAY_BEFORE) && why !== 'published' && hashOf(versionOf(siteId, all[0].id)) === hashOf(content)) return all[0].id
  const { id } = db.insert(siteVersions).values({ siteId, why, name, content, createdAt: Math.max(Date.now(), (all[0]?.createdAt ?? 0) + 1) }).returning().get()
  const free = all.filter(v => !v.live && v.id !== keep), old = free.slice(Math.max(0, VERSIONS - 1 - (all.length - free.length)))
  if (old.length) {
    const bytes = old.flatMap(v => versionOf(siteId, v.id).files.map(f => f.fileId ?? null))
    db.delete(siteVersions).where(inArray(siteVersions.id, old.map(v => v.id))).run()
    dropBytes(bytes)
  }
  changed('sites')
  return id
}
function stillLeading(siteId: string, { pages, settings }: SiteContent): SiteRedirect[] {
  const { live } = siteOf(siteId), online = live && versionOf(siteId, live.versionId), there = new Set([...pages.map(p => p.path), ...settings.redirects.map(r => r.from)])
  if (!online) return settings.redirects
  const now = (to: string) => { const [, path, rest] = /^([^?#]*)(.*)$/s.exec(to)!, was = online.pages.find(p => p.path === path); return was ? pages.filter(p => p.id === was.id).map(p => p.path + rest) : there.has(path) || !path.startsWith('/') ? [to] : [] }
  return [...settings.redirects, ...[...online.pages.map(p => ({ from: p.path, to: p.path })), ...online.settings.redirects].filter(r => !there.has(r.from)).flatMap(({ from, to }) => now(to).map(to => ({ from, to })))]
}
export function restoreVersion(siteId: string, versionId: string): SiteView {
  const content = versionOf(siteId, versionId), redirects = stillLeading(siteId, content)
  saveVersion(siteId, 'restored', '', versionId)
  putContent(siteId, { ...content, settings: { ...content.settings, redirects } })
  return getSite(siteId)
}
export function putContent(siteId: string, { theme, header, footer, settings, pages, files: put }: SiteContent) {
  touch(siteId)
  db.transaction(tx => {
    const here = new Map(pagesOf(siteId).map(p => [p.id, p])), sizes = new Map(put.flatMap(f => { const row = f.fileId && db.select({ size: files.size }).from(files).where(eq(files.id, f.fileId)).get(); return row ? [[f.fileId!, row.size] as const] : [] })), stamp = Date.now()
    tx.update(sites).set({ theme, header, footer, settings }).where(eq(sites.id, siteId)).run()
    tx.delete(sitePages).where(eq(sitePages.siteId, siteId)).run()
    for (const page of pages) tx.insert(sitePages).values({ ...page, siteId, updatedAt: Math.max(stamp, (here.get(page.id)?.updatedAt ?? 0) + 1) }).run()
    tx.delete(siteFiles).where(eq(siteFiles.siteId, siteId)).run()
    for (const f of put) if (!f.fileId || sizes.has(f.fileId)) tx.insert(siteFiles).values({ siteId, path: f.path, mime: f.mime, text: f.fileId ? null : f.text ?? '', fileId: f.fileId ?? null, size: f.fileId ? sizes.get(f.fileId)! : bytesOf(f.text ?? '') }).run()
  })
}
