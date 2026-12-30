import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { isRtl, type SitePage, type SiteTheme, type SiteView } from '@shared/sites'
import { siteCompiler, wordsOf } from '@shared/site-kit/css'
import { pictureSvg } from '@shared/site-kit/pictures'
import { fontFaces, themeCss } from '@shared/site-kit/theme'
import { Skeleton } from '@/components/ui/skeleton'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../data'
import type { Draft } from './draft'
import { elementOf, withFacts } from './html'

const QUIET = `html{overflow:hidden}body{pointer-events:none;user-select:none}header[data-part]{position:relative!important}[data-homou]:empty{display:grid;min-height:14rem;border-radius:var(--site-radius);background:repeating-linear-gradient(var(--site-border) 0 2.75rem,transparent 2.75rem 4rem)}`
let ready: Promise<(html: string) => string> | undefined
const styles = () => (ready ??= siteCompiler().then(build => { let css = build([]); return html => (css = build(wordsOf(html))) }))

export function drawn(html: string, site: SiteView, theme: SiteTheme): string {
  const found = elementOf(html), el = found && withFacts(found, site.facts) as HTMLElement
  if (!el) return ''
  for (const nav of el.querySelectorAll('nav[data-homou=menu]')) nav.replaceChildren(...site.pages.filter((p: SitePage) => p.settings.inMenu).map(p => { const a = document.createElement('a'); a.className = nav.getAttribute('data-link-class') ?? ''; a.textContent = p.name; return a }))
  for (const img of el.querySelectorAll('img')) { const src = img.getAttribute('src') ?? '', pic = /^\/_homou\/pic\/([\w-]+)/.exec(src); img.removeAttribute('loading'); if (pic) img.setAttribute('src', `data:image/svg+xml,${encodeURIComponent(pictureSvg(pic[1], theme.colors))}`); else if (src.startsWith('/')) img.setAttribute('src', mediaUrl(site.id, src)) }
  return el.outerHTML
}
export const useTheme = (draft: Draft) => useSyncExternalStore(draft.subscribe, () => draft.doc.theme)

export function SectionPreview({ html: given, site, theme, wide = 1200, most = 220, className }: { html: string | (() => string); site: SiteView; theme: SiteTheme; wide?: number; most?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null), [seen, setSeen] = useState(false), [width, setWidth] = useState(0), [height, setHeight] = useState(0), [css, setCss] = useState(''), scale = width / wide, html = !seen ? '' : typeof given === 'string' ? given : given()
  useEffect(() => { const look = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting)) { setSeen(true); look.disconnect() } }, { rootMargin: '300px' }); look.observe(box.current!); return () => look.disconnect() }, [])
  useLayoutEffect(() => { const size = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0)); size.observe(box.current!); return () => size.disconnect() }, [])
  useEffect(() => { let here = true; if (html) void styles().then(make => { if (here) setCss(make(html)) }); return () => { here = false } }, [html])
  const doc = useMemo(() => css && `<!DOCTYPE html><html dir="${isRtl(site.settings.language) ? 'rtl' : 'ltr'}"><head><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><style>${css}</style><style>${fontFaces(theme, at('/api/sites/fonts'))}${themeCss(theme)}${QUIET}</style></head><body>${drawn(html, site, theme)}</body></html>`, [css, html, theme, site])
  const shown = height * scale
  return (
    <div ref={box} aria-hidden className={cn('relative w-full overflow-hidden rounded-md border bg-white', className)} style={{ height: height ? Math.min(shown, most) : 110 }}>
      {doc && width > 0 && <iframe title="" tabIndex={-1} srcDoc={doc} sandbox="allow-same-origin" scrolling="no" onLoad={e => { const body = e.currentTarget.contentDocument?.body; setHeight(Math.max(60, body?.firstElementChild?.getBoundingClientRect().height ?? 0)) }} style={{ width: wide, height: Math.max(height, 700), transform: `scale(${scale})` }} className="pointer-events-none absolute top-0 left-0 origin-top-left border-0" />}
      {!height && <Skeleton className="absolute inset-0 rounded-none" />}
    </div>
  )
}
