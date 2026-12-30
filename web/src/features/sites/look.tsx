import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FORM_CSS, formHtml } from '@shared/form-kit/render'
import { siteCompiler, wordsOf } from '@shared/site-kit/css'
import { fillFacts } from '@shared/site-kit/facts'
import { pictureSvg } from '@shared/site-kit/pictures'
import { renderUse } from '@shared/site-kit/pour'
import { fontFaces, themeCss } from '@shared/site-kit/theme'
import { formOf, wishedTemplate } from '@shared/site-kit/wish'
import type { Facts, SiteTemplate, SiteTheme, SiteWish } from '@shared/sites'
import { api, qs } from '@/lib/api'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { Framed, PageBones, useSeen } from './thumb'

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!

const CALENDAR = `<div class="flex justify-center"><div class="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground"><p class="font-medium">Pick a day</p><div class="mt-5 grid grid-cols-7 gap-2 text-center text-sm">${Array.from({ length: 35 }, (_, i) => `<span class="grid aspect-square place-items-center rounded-lg ${i === 16 ? 'bg-primary text-primary-foreground' : i % 7 > 4 || i < 8 ? 'text-muted-foreground' : 'bg-muted'}">${i > 1 && i < 33 ? i - 1 : ''}</span>`).join('')}</div></div></div>`
const MAP = '<div class="h-full min-h-80 w-full rounded-lg bg-muted"></div>'
const formFor = (wish: SiteWish, business: string) => { const { name, content } = formOf(wish); return formHtml({ id: 'look', name, kind: 'form', content, business, legal: business, texts: null, privacyUrl: '', termsUrl: '', closed: '', rev: '' }, { api: '', mode: 'preview' }) }

export function lookOf(from: SiteTemplate, wish: SiteWish, facts: Facts, calendar: boolean): string {
  const root = document.createElement('div'), template = wishedTemplate(from, wish, { facts, calendar }), home = template.pages.find(p => p.path === '/')!
  root.innerHTML = [template.header, ...home.sections, template.footer].map(use => renderUse(use, parse)).join('')
  fillFacts(root, facts, { drop: true })
  for (const el of root.querySelectorAll('[data-homou]')) switch (el.getAttribute('data-homou')) {
    case 'menu': { const pages = template.pages.filter(p => p.settings?.inMenu !== false), last = el.getAttribute('data-button-class'); el.replaceChildren(...pages.map((p, i) => Object.assign(document.createElement('a'), { className: (last && i && i === pages.length - 1 ? last : el.getAttribute('data-link-class')) ?? '', textContent: p.name }))); break }
    case 'form': el.innerHTML = formFor(wish, facts.name); break
    case 'booking': el.innerHTML = CALENDAR; break
    default: el.innerHTML = MAP
  }
  for (const img of root.querySelectorAll('img[data-stand-in]')) { img.setAttribute('data-name', /\/pic\/([\w-]+)/.exec(img.getAttribute('src') ?? '')?.[1] ?? ''); img.removeAttribute('loading'); img.setAttribute('src', 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>') }
  return root.innerHTML
}
const DRAWN = Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
const iconNames = (html: string) => [...html.matchAll(/data-icon="([^"]+)"/g)].map(m => m[1])
export function useIcons(looks: string[]) {
  const names = [...new Set(looks.flatMap(iconNames))].sort(), { data } = useQuery({ queryKey: ['site-icons', names], queryFn: () => api.get<{ name: string; body: string }[]>(`/sites/icons${qs({ names: names.join(',') })}`), enabled: names.length > 0, placeholderData: keepPreviousData })
  return useMemo(() => new Map(data?.map(i => [i.name, i.body])), [data])
}
export function withIcons(html: string, icons: Map<string, string>): string {
  if (!icons.size) return html
  const root = document.createElement('div')
  root.innerHTML = html
  for (const svg of root.querySelectorAll('svg[data-icon]')) { svg.innerHTML = icons.get(svg.getAttribute('data-icon')!) ?? ''; for (const [key, value] of DRAWN) if (!svg.hasAttribute(key)) svg.setAttribute(key, value) }
  return root.innerHTML
}

let ready: Promise<(html: string) => string> | undefined
const styles = () => (ready ??= siteCompiler().then(build => html => build(wordsOf(html))))
const STILL = 'html{overflow:hidden}body{pointer-events:none;user-select:none}header[data-part]{position:relative!important}.hf-many .hf-step~.hf-step{display:none}'
const APPEAR = (n: number) => `@keyframes come{from{opacity:0;transform:translateY(40px)}}@keyframes breathe{50%{opacity:.45}}body>*{animation:come .7s cubic-bezier(.2,.7,.2,1) both}${Array.from({ length: n }, (_, i) => `body>*:nth-child(${i + 1}){animation-delay:${(i * 0.9).toFixed(1)}s}`).join('')}`
const bars = (slot: string, share: number, wait: number) => `[data-slot=${slot}]{color:transparent!important;background:repeating-linear-gradient(color-mix(in oklab,var(--site-foreground) ${share}%,transparent) 0 .7em,transparent .7em 1lh);animation:breathe 1.8s ease-in-out ${wait}s infinite}`, UNWRITTEN = bars('title', 16, 0) + bars('text', 9, 0.3)

export type Making = 'words' | 'plain'
export function LookPreview({ html, theme, wide = 1280, making, scroll, className }: { html: string; theme: SiteTheme; wide?: number; making?: Making; scroll?: boolean; className?: string }) {
  const { box, seen } = useSeen(), [css, setCss] = useState(''), [loaded, setLoaded] = useState(false), frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => { let here = true; if (seen) void styles().then(make => { if (here) setCss(make(html)) }); return () => { here = false } }, [seen, html])
  const doc = useMemo(() => css && `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${FORM_CSS}</style><style data-theme></style><style>${scroll ? 'body{user-select:none}a,button,input,textarea,select{pointer-events:none}' : STILL}${making ? APPEAR((html.match(/<(section|header|footer)[\s>]/g) ?? []).length) : ''}${making === 'words' ? UNWRITTEN : ''}</style></head><body>${html}</body></html>`, [css, html, making, scroll])
  const dress = () => { const inside = frame.current?.contentDocument, style = inside?.querySelector('style[data-theme]'); if (!inside || !style) return; style.textContent = fontFaces(theme, at('/api/sites/fonts')) + themeCss(theme); for (const img of inside.querySelectorAll<HTMLImageElement>('img[data-name]')) img.src = `data:image/svg+xml,${encodeURIComponent(pictureSvg(img.dataset.name!, theme.colors))}` }
  useLayoutEffect(dress, [theme, loaded])
  return (
    <div ref={box} className={cn('relative overflow-hidden bg-background', className)}>
      {!loaded && <PageBones />}
      {doc && <Framed wide={wide} className="absolute inset-0">{style => <iframe ref={frame} title="" aria-hidden={!scroll} tabIndex={-1} srcDoc={doc} sandbox="allow-same-origin" style={style} onLoad={() => { dress(); setLoaded(true) }} className={cn('border-0 bg-white', !scroll && 'pointer-events-none', !loaded && 'invisible')} />}</Framed>}
    </div>
  )
}
