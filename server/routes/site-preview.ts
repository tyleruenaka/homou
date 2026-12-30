import { Hono } from 'hono'
import { turnParts } from '../../shared/site-kit/markup.ts'
import { AppError } from '../lib/errors.ts'
import { BASE } from '../lib/paths.ts'
import { bytesOf, type SiteAsset } from '../services/site-build.ts'
import { previewFiles, shownBy } from '../services/site-preview.ts'

export const sitePreview = new Hono()
const OVER = '<!doctype html><meta charset="utf-8"><title>Preview</title><body style="font:16px/1.5 system-ui;display:grid;place-items:center;min-height:90vh;text-align:center"><p>This preview is over. Go back to your website and open it again.</p>'
const inside = (base: string, text: string) => text
  .replace(/(\s(?:href|src|action|poster|data-src)\s*=\s*["']?)\/(?!\/)/gi, (_, before: string) => `${before}${base}`)
  .replace(/(\ssrcset\s*=\s*)("[^"]*"|'[^']*')/gi, (_, before: string, value: string) => before + value.replace(/(["',]\s*)\/(?!\/)/g, (_, edge: string) => edge + base))
const EACH = 2_500_000, ALL = 15_000_000
function carried(files: Map<string, SiteAsset>, html: string) {
  let room = ALL
  const known = new Map<string, string | null>()
  const data = (at: string): string | null => {
    const path = decodeURI(at.replace(/[?#].*$/, ''))
    if (known.has(path)) return known.get(path)!
    const file = files.get(path), size = !file ? 0 : file.body === undefined ? file.size : file.body.length
    known.set(path, null)
    if (!file || /^text\/html/.test(file.type) || size > EACH || size > room) return null
    room -= size
    const uri = `data:${file.type.replace(/;\s*/g, ';')};base64,${(typeof file.body === 'string' && /^text\/css/.test(file.type) ? Buffer.from(inside(file.body)) : bytesOf(file)).toString('base64')}`
    known.set(path, uri)
    return uri
  }
  const inside = (css: string) => css.replace(/(\burl\(\s*["']?|@import\s+["'])(\/(?!\/)[^"')\s]+)/gi, (all, before: string, at: string) => { const uri = data(at); return uri ? before + uri : all })
  return inside(html.replace(/<link\b[^<>]*>/gi, tag => (/\srel="?preload/i.test(tag) ? '' : tag)).replace(/(<(?:link|script|img|source|video|audio)\b[^<>]*?\s(?:href|src|poster)\s*=\s*["']?)(\/(?!\/)[^"'\s>]+)/gi, (all, before: string, at: string) => { const uri = data(at); return uri ? before + uri : all }))
}
const KEEP_PLACE = "<script>addEventListener('message',function(e){if(e.data&&e.data.homou==='scroll')scrollTo(0,e.data.top)});addEventListener('scroll',function(){parent.postMessage({homou:'scroll',top:scrollY},'*')},{passive:true})</script>"
const withPlace = (html: string) => { const at = html.lastIndexOf('</body>'); return at < 0 ? html : html.slice(0, at) + KEEP_PLACE + html.slice(at) }
const inCss = (base: string, text: string) => text.replace(/(\burl\(\s*["']?|@import\s+["'])\/(?!\/)/gi, (_, before: string) => before + base)

sitePreview.get('/:token/*', async c => {
  const token = c.req.param('token'), shown = shownBy(token), at = c.req.path.indexOf(token) + token.length
  c.header('Content-Security-Policy', "sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'self'")
  c.header('Cross-Origin-Resource-Policy', 'cross-origin')
  c.header('Access-Control-Allow-Origin', '*')
  c.header('Cache-Control', 'no-store')
  const path = decodeURI(c.req.path.slice(at)), page = !/\.[a-z0-9]+$/i.test(path) || path.endsWith('.html')
  const files = shown && await previewFiles(shown, page).catch(err => { if (err instanceof AppError) return null; throw err })
  if (!files) return c.html(OVER, 410)
  const found = [path, `${path.replace(/\/$/, '')}.html`, `${path.replace(/\/$/, '')}/index.html`].find(p => files.has(p)), file = files.get(found ?? '/404.html')
  if (!file || (!found && !page)) return c.body(null, 404)
  const base = `${BASE}${c.req.path.slice(0, at)}/`, { body, type } = file
  c.header('Content-Type', /javascript/.test(type) && c.req.header('sec-fetch-site') !== 'cross-site' ? 'text/plain; charset=utf-8' : type)
  const text = typeof body === 'string' ? /^text\/html/.test(type) ? (shown.small ? String : withPlace)(inCss(base, inside(base, carried(files, shown.small ? turnParts(body, () => false, p => (p.name === 'script' && p.closed ? '' : null)) : body)))) : /^text\/css/.test(type) ? inCss(base, body) : body : new Uint8Array(bytesOf(file))
  return c.body(text, found ? 200 : 404)
})
