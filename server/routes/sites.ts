import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { DEFAULT_THEME } from '../../shared/site-kit/theme.ts'
import type { SiteColors } from '../../shared/sites.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { body, num } from '../lib/http.ts'
import { acting, can } from '../services/members.ts'
import { findIcons, fontFile, iconsNamed, pictureFile } from '../services/site-assets.ts'
import { LIMITS } from '../services/site-files.ts'
import { canvasEmbed, previewUrl } from '../services/site-preview.ts'
import { dropSite, publishSite, takeOffline } from '../services/site-publish.ts'
import { checkSite } from '../services/site-ready.ts'
import { fixScan, lastScan, scanSite, scanUrl } from '../services/site-scan.ts'
import { siteStats } from '../services/site-stats.ts'
import { rewrite, writeSite } from '../services/site-writer.ts'
import { importZip, siteZip } from '../services/site-zip.ts'
import * as sites from '../services/sites.ts'

export const sitesRoutes = new Hono()
const ok = { ok: true }, id = (c: Context) => c.req.param('id')!
const raw = async (c: Context, tooBig = 'This file is too big. Up to 20 MB works.') => {
  if (Number(c.req.header('content-length') ?? 0) > LIMITS.binary * 2) throw new AppError(tooBig, { status: 413 })
  return Buffer.from(await c.req.arrayBuffer())
}

sitesRoutes.get('/', c => c.json(sites.listSites()))
const asMade = <T extends { id: string }>(site: T) => { sites.saveVersion(site.id, 'hand', 'As it was made'); return site }
sitesRoutes.post('/', async c => c.json(asMade(sites.createSite(await body(c, sites.siteInput))), 201))
sitesRoutes.get('/library', c => c.json(sites.library()))
sitesRoutes.get('/icons', c => { const names = c.req.query('names'); return c.json(names ? iconsNamed(names.split(',').slice(0, 200)) : findIcons(c.req.query('q') ?? '', Math.min(num(c, 'limit') || 60, 300))) })
sitesRoutes.get('/fonts/:file', async c => {
  const data = await fontFile(c.req.param('file').replace(/\.woff2$/, ''))
  return data ? c.body(new Uint8Array(data), 200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=604800' }) : c.body(null, 404)
})
sitesRoutes.get('/pic/:file', c => {
  const colors = Object.fromEntries(Object.entries(DEFAULT_THEME.colors).map(([key, value]) => { const given = `#${(c.req.query(key) ?? '').replace('#', '')}`; return [key, /^#[0-9a-f]{6}$/i.test(given) ? given : value] })) as SiteColors
  const svg = pictureFile(c.req.param('file').replace(/\.svg$/, ''), colors)
  if (!svg) throw notFound('Picture')
  return c.body(svg, 200, { 'Content-Type': 'image/svg+xml', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'", 'Cache-Control': 'private, max-age=86400' })
})

sitesRoutes.get('/scan', c => c.json(lastScan()))
sitesRoutes.post('/scan', async c => { const { url } = await body(c, z.object({ url: z.string().trim().min(1, 'Which website? Type its address.').max(500) })); return c.json(await scanUrl(url)) })
const wish = z.object({ name: z.string().trim().max(200), about: z.string().trim().max(5_000), place: z.string().trim().max(300), goal: z.enum(['call', 'book', 'quote', 'order', 'visit']), services: z.array(z.string().trim().max(200)).max(30), from: z.string().trim().max(500), template: z.string().max(100), theme: sites.themeInput.optional() })
sitesRoutes.post('/write', async c => { const input = await body(c, wish); return c.json(asMade(await writeSite(input)), 201) })

sitesRoutes.get('/:id', c => c.json(sites.getSite(id(c))))
sitesRoutes.patch('/:id', async c => c.json(sites.updateSite(id(c), await body(c, sites.sitePatch))))
sitesRoutes.delete('/:id', async c => { await dropSite(id(c)); return c.json(ok) })
sitesRoutes.post('/:id/back', c => c.json(sites.bringBackSite(id(c))))
sitesRoutes.post('/:id/copy', c => c.json(sites.copySite(id(c)), 201))

sitesRoutes.post('/:id/pages', async c => c.json(sites.addPage(id(c), await body(c, sites.pageInput)), 201))
sitesRoutes.post('/:id/pages/back', async c => c.json(sites.bringBackPage(id(c), await body(c, sites.pageBack)), 201))
sitesRoutes.post('/:id/pages/order', async c => { sites.orderPages(id(c), (await body(c, z.object({ ids: z.array(z.string().max(64)).max(500) }))).ids); return c.json(ok) })
sitesRoutes.patch('/:id/pages/:pageId', async c => c.json(sites.updatePage(id(c), c.req.param('pageId'), await body(c, sites.pagePatch))))
sitesRoutes.delete('/:id/pages/:pageId', c => { sites.deletePage(id(c), c.req.param('pageId')); return c.json(ok) })

const wanted = (c: Context) => { const path = c.req.query('path'); if (!path) throw new AppError('Which file? Its path is missing.'); return path }
sitesRoutes.get('/:id/file', c => c.json({ path: wanted(c), text: sites.readText(id(c), wanted(c)) }))
sitesRoutes.put('/:id/file', async c => { const { path, text } = await body(c, z.object({ path: z.string().max(300), text: z.string() })); return c.json(sites.writeText(id(c), path, text)) })
sitesRoutes.delete('/:id/file', c => { sites.removeFile(id(c), wanted(c)); return c.json(ok) })
sitesRoutes.post('/:id/file/move', async c => { const { from, to } = await body(c, z.object({ from: z.string().max(300), to: z.string().max(300) })); return c.json(sites.moveFile(id(c), from, to)) })
sitesRoutes.post('/:id/upload', async c => c.json(sites.uploadTo(id(c), { data: await raw(c), path: c.req.query('path'), name: c.req.query('name'), mime: c.req.header('content-type') }), 201))
sitesRoutes.get('/:id/media/*', c => {
  const path = decodeURIComponent(c.req.path.slice(c.req.path.indexOf('/media/') + 6)), { mime, tag, data } = sites.mediaOf(id(c), path)
  c.header('Content-Type', /^(image|font|audio|video)\/|^(text\/css|application\/pdf)$/.test(mime) ? mime : 'text/plain; charset=utf-8')
  c.header('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'")
  c.header('Cache-Control', 'private, no-cache')
  c.header('ETag', `"${tag}"`)
  return c.req.header('if-none-match')?.includes(tag) ? c.body(null, 304) : c.body(new Uint8Array(data()))
})

sitesRoutes.post('/:id/import', async c => c.json(await importZip(id(c), await raw(c, 'A website can have up to 40 MB of files'))))
sitesRoutes.get('/:id/export', async c => { const { name, data } = await siteZip(id(c)); return c.body(new Uint8Array(data), 200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}"` }) })

sitesRoutes.get('/:id/versions', c => c.json(sites.listVersions(id(c))))
sitesRoutes.post('/:id/versions', async c => { const { name } = await body(c, z.object({ name: z.string().trim().max(200).optional() })), made = sites.saveVersion(id(c), 'hand', name || undefined); return c.json(sites.listVersions(id(c)).find(v => v.id === made)!, 201) })
sitesRoutes.post('/:id/versions/:versionId/restore', c => c.json(sites.restoreVersion(id(c), c.req.param('versionId'))))

sitesRoutes.post('/:id/embed', async c => { const { kind, attrs } = await body(c, z.object({ kind: z.enum(['form', 'booking', 'menu', 'map', 'video', 'privacy', 'terms']), attrs: z.record(z.string(), z.string().max(2_000)).default({}) })); return c.json({ html: canvasEmbed(id(c), kind, attrs) }) })
sitesRoutes.post('/:id/preview', async c => { const { versionId, small } = await body(c, z.object({ versionId: z.string().max(64).optional(), small: z.boolean().optional() })); return c.json({ url: previewUrl({ siteId: id(c), versionId, small }), versionId }) })
sitesRoutes.get('/:id/fillers', c => { const me = acting(); return c.json(sites.fillersOf(id(c), !me || can(me, 'setup'))) })
sitesRoutes.get('/:id/check', c => c.json(checkSite(id(c))))
sitesRoutes.post('/:id/publish', async c => c.json(await publishSite(id(c), await body(c, z.object({ name: z.string().trim().max(63).optional() })))))
sitesRoutes.post('/:id/offline', async c => c.json(await takeOffline(id(c))))
sitesRoutes.get('/:id/stats', async c => {
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined), at = (back: number) => new Date(Date.now() - back * 86_400_000).toLocaleDateString('en-CA')
  return c.json(await siteStats(id(c), day.parse(c.req.query('from')) ?? at(29), day.parse(c.req.query('to')) ?? at(0)))
})
sitesRoutes.post('/:id/scan', async c => c.json(await scanSite(id(c))))
sitesRoutes.post('/:id/scan/fix', async c => { const { key } = await body(c, z.object({ key: z.string().max(100) })); return c.json(await fixScan(id(c), key)) })
sitesRoutes.post('/:id/write', async c => { const input = await body(c, z.object({ pageId: z.string().max(64), html: z.string().max(LIMITS.page), ask: z.string().trim().min(1, 'Say what should change').max(5_000), whole: z.boolean().optional() })); return c.json(await rewrite(id(c), input)) })
