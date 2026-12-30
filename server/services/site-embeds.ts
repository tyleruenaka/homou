import { legalDate, privacyWords, termsWords } from '../../cloud/legal.ts'
import { FORM_CSS, formHtml } from '../../shared/form-kit/render.ts'
import type { FormDoc } from '../../shared/forms.ts'
import type { Facts, SitePage, SiteSettings } from '../../shared/sites.ts'
import type { WidgetDoc } from '../../shared/widget.ts'
import { iconBody } from './site-assets.ts'

export type EmbedOptions = {
  facts: Facts; forms: (id: string) => FormDoc | null; page: string | null; origin: string; legal: () => WidgetDoc
  pages: Pick<SitePage, 'path' | 'name' | 'settings'>[]; path?: string; dark?: boolean; color?: string; look?: 'preview' | 'canvas'; popup?: boolean; n?: number
  links: { privacy: string; terms: string }; settings: SiteSettings
}
export const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const WORDS = 'text-base text-muted-foreground [&>:first-child]:mt-0 [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground [&_li]:mt-2 [&_p]:mt-4 [&_strong]:text-foreground [&_ul]:mt-4 [&_ul]:list-disc [&_ul]:pl-6 [&_.key]:mt-6 [&_.key]:rounded-lg [&_.key]:border [&_.key]:border-border [&_.key]:p-5'
const place = (icon: string, title: string, text = '', size = 'min-h-48') => `<div class="grid ${size} w-full place-items-center rounded-lg border border-dashed border-border bg-muted p-6 text-center"><div><svg class="mx-auto size-7 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconBody(icon)}</svg><p class="mt-3 font-medium">${escape(title)}</p>${text && `<p class="mt-1 text-sm text-muted-foreground">${escape(text)}</p>`}</div></div>`
const FRAME = 'block w-full rounded-lg border-0'

export function videoOf(url: string): { kind: 'youtube' | 'vimeo' | 'file'; id: string } | null {
  const youtube = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/.exec(url)?.[1], vimeo = /vimeo\.com\/(?:video\/)?(\d{6,12})/.exec(url)?.[1]
  return youtube ? { kind: 'youtube', id: youtube } : vimeo ? { kind: 'vimeo', id: vimeo } : /^(\/|https:\/\/)[^\s"<>]+\.(mp4|webm|mov)(\?|$)/i.test(url) ? { kind: 'file', id: url } : null
}
function video(url: string, o: EmbedOptions) {
  const v = videoOf(url)
  if (!v) return o.look ? place('video', url ? 'This video cannot be shown' : 'Add a video', 'Paste a link from YouTube or Vimeo.', 'aspect-video') : ''
  if (v.kind === 'file') return `<video src="${escape(v.id)}" controls playsinline preload="metadata" class="aspect-video w-full rounded-lg bg-black"></video>`
  if (o.look === 'canvas') return v.kind === 'youtube' ? `<img src="https://i.ytimg.com/vi/${v.id}/hqdefault.jpg" alt="" class="aspect-video w-full rounded-lg object-cover">` : place('video', 'Your video from Vimeo', '', 'aspect-video')
  return `<iframe src="${v.kind === 'youtube' ? `https://www.youtube-nocookie.com/embed/${v.id}?rel=0` : `https://player.vimeo.com/video/${v.id}?dnt=1`}" title="Video" loading="lazy" allow="accelerometer; autoplay; encrypted-media; fullscreen; gyroscope; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" class="aspect-video ${FRAME}"></iframe>`
}
function map(given: string, o: EmbedOptions) {
  const address = given || o.facts.address
  if (!address) return o.look ? place('map-pin', 'Add an address', 'The map shows where you are.', 'min-h-80') : ''
  if (o.look === 'canvas') return place('map-pin', address, 'The map shows up here on your website.', 'min-h-80')
  return `<iframe src="https://www.google.com/maps?q=${encodeURIComponent(address)}&amp;output=embed" title="Map: ${escape(address)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" class="min-h-80 ${FRAME}"></iframe>`
}
function form(id: string, o: EmbedOptions) {
  const doc = id ? o.forms(id) : null
  if (!doc) return o.look ? place('clipboard-list', id ? 'This form is gone' : 'Pick a form', id ? 'Pick another one, or take this out.' : 'It shows up here.') : ''
  return `${o.look === 'canvas' ? `<style>${FORM_CSS}</style>` : ''}${formHtml(doc, { api: '/_homou', mode: o.look ? 'preview' : o.popup ? 'popup' : 'inline', popup: o.popup, n: o.n })}`
}
function booking(slug: string, o: EmbedOptions) {
  if (!slug) return o.look ? place('calendar', 'Pick a calendar', 'People then book a time right here.') : ''
  if (o.look === 'canvas') return place('calendar-check', 'Your calendar', 'People pick a time here.', 'min-h-96')
  if (!o.page) return o.look ? place('calendar', 'Your calendar', 'It shows up once your website is online.', 'min-h-96') : ''
  return `<iframe src="${o.look ? o.page : '/_homou'}/b/${encodeURIComponent(slug)}?embed=${o.dark ? 'dark' : 'light'}${o.color ? `&amp;color=${o.color.slice(1)}` : ''}" title="Book a time" loading="lazy" class="homou-frame ${FRAME} h-[36rem]"></iframe>`
}
const menu = (attrs: Record<string, string>, o: EmbedOptions) => o.pages.filter(p => p.settings.inMenu).map((p, i, all) => {
  const classes = i === all.length - 1 && all.length > 1 && attrs.buttonClass ? attrs.buttonClass : attrs.linkClass
  return `<a href="${escape(p.path)}"${classes ? ` class="${escape(classes)}"` : ''}${p.path === o.path ? ' aria-current="page"' : ''}>${escape(p.name)}</a>`
}).join('')
function collected({ stats, cookieNotice, googleAnalytics, tagManager, metaPixel }: SiteSettings) {
  const who = [(googleAnalytics || tagManager) && 'Google', metaPixel && 'Meta'].filter(Boolean).join(' and ')
  return [
    ...(stats ? ['How our website is used: which pages are opened, which website or ad people come from, roughly where they are and what kind of device they have. We count this without cookies and do not keep internet addresses for it.'] : []),
    ...(who ? [`${cookieNotice === 'off' ? 'Tools' : 'If you accept cookies, tools'} from ${who} show us how people use our website and whether our ads work. They set cookies for that.`] : []),
  ]
}
function legal(kind: 'privacy' | 'terms', o: EmbedOptions) {
  const own = o.legal(), doc = { ...own, business: own.business || o.facts.name, legal: own.legal || o.facts.legal, contact: { ...own.contact, phone: own.contact.phone && o.facts.phone, website: o.origin || own.contact.website } }
  if (!doc.legal && o.look) return place('scale', 'Add the name of your business first', 'It is under Settings, Your business.')
  return `<div class="${WORDS}"><p>${escape(doc.legal)}, last updated ${legalDate(doc)}</p>${kind === 'privacy' ? privacyWords(doc, o.links, collected(o.settings)) : termsWords(doc, o.links)}</div>`
}

export function embedHtml(kind: string, attrs: Record<string, string>, o: EmbedOptions): string {
  switch (kind) {
    case 'form': return form(attrs.id ?? '', o)
    case 'booking': return booking(attrs.id ?? '', o)
    case 'menu': return menu(attrs, o)
    case 'map': return map(attrs.address ?? '', o)
    case 'video': return video(attrs.url ?? '', o)
    case 'privacy': case 'terms': return legal(kind, o)
    default: return ''
  }
}
