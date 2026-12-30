import type { Facts, Filling, SectionInfo } from '../sites.ts'
import { fillFacts, takeOut } from './facts.ts'
import { ALTS, nameIn, pictureFor } from './fit.ts'
import { LABELS, PLAIN } from './plain.ts'
import { pour, read } from './pour.ts'
import { sectionOf } from './sections/index.ts'
import { templateOf } from './templates.ts'
import { tradeNamed } from './trades.ts'
import { drawingsOf, forTitles, iconFor, plainWords, served } from './wish.ts'

export type Voice = { header: string; footer: string; pages: { path: string; html: string }[]; trade?: string | null; services?: string[]; page?: string }
type Parse = (html: string) => Element
type Ground = { sections: Element[]; pages: { path: string; root: Element }[]; drawings: Map<string, string>; popup?: string }

const inBrowser: Parse = html => new DOMParser().parseFromString(html, 'text/html').body.firstElementChild!
const OWN = ['proof-results', 'proof-logos', 'proof-badges', 'proof-before-after', 'pricing-one', 'content-picture', 'content-video', 'content-bar'], TOGETHER: Record<string, string> = { 'proof-reviews': 'reviews', 'proof-quote': 'reviews', 'pricing-plans': 'plans', 'pricing-two': 'plans', 'pricing-list': 'services', 'services-prices': 'services', 'contact-map': 'hours', 'contact-hours': 'hours', 'content-map': 'hours' }
const familyOf = (key: string) => TOGETHER[key] ?? (OWN.includes(key) ? key : sectionOf(key)?.group)
const keyOf = (el: Element) => el.getAttribute('data-section') ?? ''

const known = new WeakMap<Voice['pages'], Ground>()
function groundOf(site: Voice, parse: Parse): Ground {
  const before = known.get(site.pages)
  if (before) return before
  const pages = site.pages.map(p => ({ path: p.path, root: parse(`<div>${p.html}</div>`) })), frame = [site.header, site.footer].filter(Boolean).map(html => parse(`<div>${html}</div>`)), roots = [...pages.map(p => p.root), ...frame]
  const ground: Ground = { pages, sections: roots.flatMap(r => [...r.querySelectorAll('[data-section]')]), drawings: drawingsIn(roots), popup: roots.flatMap(r => [...r.querySelectorAll('a[href^="#form-"]')])[0]?.getAttribute('href') ?? undefined }
  known.set(site.pages, ground)
  return ground
}
const picturesIn = (root: Element) => [...root.querySelectorAll('img')].flatMap(img => nameIn(img.getAttribute('src') ?? '') ?? [])
const drawingsIn = (roots: Element[]) => new Map(roots.flatMap(r => [...r.querySelectorAll('svg[data-icon]')]).filter(svg => svg.children.length).map(svg => [svg.getAttribute('data-icon')!, svg.innerHTML]))

const like = (a?: Filling, b?: Filling) => !!a && !!b && (b.title || b.name ? !!(a.title || a.name) : !b.image || !!a.image)
function wordsFor(key: string, sample: Filling, ground: Ground, { trade, services }: Voice): Filling {
  const family = familyOf(key), there = ground.sections.filter(el => familyOf(keyOf(el)) === family).map(read), same = there.find(f => !sample.items || like(f.items?.[0], sample.items[0])) ?? there[0], fresh = plainWords(sample, PLAIN[key] ?? PLAIN[sectionOf(key)?.group ?? ''] ?? {})
  const offers = services?.filter(s => s.trim()).length ? services : tradeNamed(trade)?.offers, listed = family === 'services' || key === 'hero-services', prices = key === 'services-prices' || key === 'pricing-list'
  const base = listed && offers && fresh.items ? served({ key, fill: fresh }, offers.slice(0, 8)).fill! : fresh
  if (!same) return base
  const { top: _, items, ...said } = same, taken = like(items?.[0], sample.items?.[0]) ? items : base.items
  const whole = (one: Filling, n: number): Filling => { const usual = sample.items![n % sample.items!.length], { button } = base.items?.[n % base.items.length] ?? {}; return { ...(usual.image && { image: usual.image }), ...(usual.icon && { icon: iconFor(one.title ?? '') }), ...(button && { button }), ...(prices && { price: '$00' }), ...one } }
  return { ...base, ...said, ...(sample.image && !said.image && { image: sample.image }), ...(taken && { items: taken === items ? taken.map(whole) : taken }) }
}

const HOLDS: Record<string, RegExp> = { '/services': /^(services|pricing)/, '/offer': /^(pricing|services)/, '/treatments': /^(services|pricing)/, '/prices': /^(pricing|services-prices)/, '/menu': /^(pricing|services)/, '/about': /^about/, '/work': /^gallery/, '/homes': /^gallery/, '/team': /^team/, '/people': /^team/, '/book': /^booking/ }
function pageFor(path: string, { pages }: Ground): string | null {
  if (pages.some(p => p.path === path)) return path
  const find = HOLDS[path], page = find && (pages.find(p => p.path !== '/' && find.test(keyOf(p.root.querySelector('[data-section]') ?? p.root))) ?? pages.find(p => p.path !== '/' && [...p.root.querySelectorAll('[data-section]')].some(s => find.test(keyOf(s)))))
  return page?.path ?? null
}
function contactOn({ pages, popup }: Ground, facts: Facts): string {
  for (const kind of ['form', 'booking', 'map']) {
    const page = pages.find(p => p.path !== '/' && p.root.querySelector(`[data-homou="${kind}"]`)) ?? pages.find(p => p.root.querySelector(`[data-homou="${kind}"]`)), id = page?.root.querySelector(`[data-homou="${kind}"]`)!.closest('[id]')?.id
    if (page && kind !== 'map') return page.path === '/' && id ? `/#${id}` : page.path
    if (page) return popup ?? (page.path === '/' && id ? `/#${id}` : page.path)
  }
  return popup ?? (facts.email || !facts.phone ? 'mailto:' : 'tel:')
}
function lead(root: Element, ground: Ground, facts: Facts) {
  for (const a of root.querySelectorAll('a[href^="/"]')) {
    const href = a.getAttribute('href')!, path = /^[^?#]*/.exec(href)![0].replace(/(.)\/$/, '$1')
    if (path === '/' || path.startsWith('/_homou') || ['/privacy', '/terms'].includes(path) || a.hasAttribute('data-fact') || ground.pages.some(p => p.path === path)) continue
    const other = pageFor(path, ground)
    if (!other && a.getAttribute('data-slot') === 'button2') { takeOut(a); continue }
    const to = other ?? contactOn(ground, facts)
    a.setAttribute('href', to)
    if (/^(tel|mailto):/.test(to)) a.setAttribute('data-fact', to === 'tel:' ? 'phone' : 'email')
  }
}

export function layoutFor(key: string, site: Voice, parse: Parse = inBrowser): string {
  const ground = groundOf(site, parse), other = forTitles(key, new Set(ground.sections.map(keyOf)))
  return other === key || wordsFor(key, read(parse(sectionOf(key)!.html)), ground, site).items?.some(i => i.text) ? key : other
}
export const reach = (site: Voice, facts: Facts, parse: Parse = inBrowser) => contactOn(groundOf(site, parse), facts)

export function speak(section: SectionInfo, site: Voice, facts: Facts, parse: Parse = inBrowser): string {
  const root = parse(section.html), ground = groundOf(site, parse), sample = read(root), own = drawingsIn([root]), said = wordsFor(section.key, sample, ground, site)
  pour(root, said)
  for (const holder of root.querySelectorAll('[data-homou]')) { const same = ground.sections.flatMap(s => [...s.querySelectorAll(`[data-homou="${holder.getAttribute('data-homou')}"]`)])[0]; for (const name of ['data-id', 'data-address']) if (same?.getAttribute(name) && holder.hasAttribute(name)) holder.setAttribute(name, same.getAttribute(name)!) }
  lead(root, ground, facts)
  const used = new Set(ground.pages.flatMap(p => (!site.page || p.path === site.page ? picturesIn(p.root) : []))), like = templateOf(tradeNamed(site.trade)?.template ?? ''), liked = like ? drawingsOf(like).map(([name]) => name) : []
  for (const img of root.querySelectorAll('img')) {
    const name = nameIn(img.getAttribute('src') ?? ''), item = img.closest('[data-slot="item"]'), alt = img.getAttribute('alt') ?? ''
    if (!name && img.getAttribute('src')) continue
    const fit = pictureFor(item ? item.querySelector('[data-slot="title"]')?.textContent ?? '' : said.title ?? '', used, liked)
    img.setAttribute('src', `/_homou/pic/${fit}.svg`)
    img.setAttribute('data-stand-in', '')
    if (!/portrait|^Logo/.test(alt)) img.setAttribute('alt', ALTS[fit])
  }
  const drawing = (name: string) => own.get(name) ?? ground.drawings.get(name)
  if (own.size) for (const svg of root.querySelectorAll('svg[data-icon]')) if (!svg.children.length) svg.innerHTML = drawing(svg.getAttribute('data-icon')!) ?? drawing('check') ?? [...own.values()][0]
  fillFacts(root, facts)
  return root.outerHTML
}
