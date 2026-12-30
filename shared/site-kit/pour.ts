import type { Filling, SectionUse } from '../sites.ts'
import { sectionOf } from './sections/index.ts'

const isItem = (el: Element) => el.getAttribute('data-slot') === 'item'
const isSvg = (el: Node) => el.nodeName.toLowerCase() === 'svg'
const own = (root: Element, slot: string) => { const holder = isItem(root) ? root : null; return [...root.querySelectorAll(`[data-slot="${slot}"]`)].filter(el => (el.parentElement?.closest('[data-slot="item"]') ?? null) === holder) }
const itemsIn = (list: Element) => [...list.children].filter(isItem)
const OURS: Record<string, string> = { phone: 'tel:', email: 'mailto:' }
const paragraphs = (el: Element) => (el.nodeName === 'P' ? [] : [...el.children].filter(c => c.nodeName === 'P'))

function drop(el: Element, root: Element) {
  let gone = el
  for (let up = el.parentElement; up && up !== root && !isItem(up); up = up.parentElement) {
    if ([...up.childNodes].some(n => n !== gone && (n.textContent?.trim() || (n.nodeType === 1 && ((n as Element).matches('img,input,iframe,video,form,[data-slot],[data-homou]') || (n as Element).querySelector('img,input,iframe,video,form,[data-slot],[data-homou]')))))) break
    gone = up
  }
  gone.remove()
}

function wordsOf(node: Node): string {
  if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ')
  if (node.nodeType !== 1 || isSvg(node)) return ''
  if (node.nodeName === 'BR') return '\n'
  const parts = paragraphs(node as Element)
  return parts.length ? parts.map(p => wordsOf(p).trim()).join('\n\n') : [...node.childNodes].map(wordsOf).join('')
}
const readWords = (el: Element) => wordsOf(el).replace(/(?<! ) *\n */g, '\n').trim()

function setWords(el: Element, text: string): void {
  const parts = paragraphs(el), doc = el.ownerDocument
  if (parts.length) {
    const blocks = text.split(/\n\s*\n/).map(t => t.trim()).filter(Boolean)
    blocks.forEach((block, i) => {
      const p = parts[i] ?? parts.at(-1)!.cloneNode(true) as Element
      if (!parts[i]) { [...el.children].at(-1)!.after(p) }
      setWords(p, block)
    })
    return parts.slice(blocks.length).forEach(p => p.remove())
  }
  const said = [...el.childNodes].filter(n => n.nodeName === 'BR' || (!isSvg(n) && n.textContent?.trim()))
  if (said.length === 1 && said[0].nodeType === 1 && said[0].nodeName !== 'BR') return setWords(said[0] as Element, text)
  const nodes = text.split('\n').flatMap((t, i) => (i ? [doc.createElement('br'), doc.createTextNode(t)] : [doc.createTextNode(t)]))
  if (said.length) { (said[0] as ChildNode).before(...nodes); said.forEach(n => (n as ChildNode).remove()) } else el.append(...nodes)
}

function setLink(el: Element, { label, href }: { label: string; href: string }) {
  setWords(el, label)
  el.setAttribute('href', href)
  const fact = /^tel:(\+14155550123)?$/.test(href) ? 'phone' : /^mailto:(name@example\.com)?$/.test(href) ? 'email' : null
  if (fact) el.setAttribute('data-fact', fact)
  else el.removeAttribute('data-fact')
}

function setImage(el: Element, { src, alt }: { src: string; alt: string }) {
  let img = el
  if (el.nodeName !== 'IMG') { img = el.ownerDocument.createElement('img'); img.setAttribute('class', 'h-10 w-auto'); el.replaceChildren(img) }
  img.setAttribute('src', src)
  img.setAttribute('alt', alt)
  if (src.startsWith('/_homou/pic/')) img.setAttribute('data-stand-in', '')
  else img.removeAttribute('data-stand-in')
}

function raise(title: Element) {
  const h1 = title.ownerDocument.createElement('h1')
  for (const { name, value } of [...title.attributes]) h1.setAttribute(name, value)
  h1.append(...title.childNodes)
  title.replaceWith(h1)
}

export function pour(root: Element, fill: Filling): void {
  if (fill.top) own(root, 'title').filter(el => /^H[2-6]$/.test(el.nodeName)).forEach(raise)
  const inItem = isItem(root), has = (slot: string) => own(root, slot).length > 0
  const words = {
    eyebrow: fill.eyebrow, text: fill.text, price: fill.price,
    title: fill.title ?? (has('name') ? undefined : fill.name), name: fill.name ?? (has('title') ? undefined : fill.title),
    note: fill.note ?? (has('role') ? undefined : fill.role), role: fill.role ?? (has('note') ? undefined : fill.note),
  }
  for (const [slot, text] of Object.entries(words)) for (const el of own(root, slot)) {
    if (text?.trim()) setWords(el, text.trim())
    else if (inItem || slot !== 'title') drop(el, root)
  }
  for (const slot of ['button', 'button2'] as const) for (const el of own(root, slot)) if (fill[slot]?.label) setLink(el, fill[slot]); else drop(el, root)
  if (fill.image) {
    for (const el of own(root, 'image')) setImage(el, fill.image)
    if (!inItem) for (const el of root.querySelectorAll('img[data-stand-in]:not([data-slot])')) setImage(el, { src: '/_homou/pic/paper.svg', alt: '' })
  }
  if (fill.icon || inItem) for (const el of own(root, 'icon')) if (fill.icon !== el.getAttribute('data-icon')) { el.setAttribute('data-icon', fill.icon ?? 'check'); el.replaceChildren() }
  const [list] = own(root, 'items'), given = fill.items, items = list ? itemsIn(list) : []
  if (!given || !items.length) return
  if (!given.length) return drop(list, root)
  const fresh = items.map(el => el.cloneNode(true) as Element), kind = (el: Element) => el.getAttribute('class')
  const from = fresh.length > 1 && !fresh.slice(1).some(el => kind(el) === kind(fresh[0])) ? 1 : 0
  given.forEach((one, i) => {
    const el = items[i] ?? fresh[from + ((i - from) % (fresh.length - from))].cloneNode(true) as Element
    if (!items[i]) itemsIn(list).at(-1)!.after(el)
    pour(el, one)
  })
  items.slice(given.length).forEach(el => el.remove())
}

export function read(root: Element): Filling {
  const fill: Filling = {}
  for (const slot of ['eyebrow', 'title', 'text', 'price', 'note', 'name', 'role'] as const) { const [el] = own(root, slot), text = el && readWords(el); if (text) fill[slot] = text }
  if (own(root, 'title')[0]?.nodeName === 'H1') fill.top = true
  for (const slot of ['button', 'button2'] as const) { const [el] = own(root, slot); if (el) fill[slot] = { label: readWords(el), href: OURS[el.getAttribute('data-fact') ?? ''] ?? el.getAttribute('href') ?? '' } }
  const [holder] = own(root, 'image'), img = holder?.nodeName === 'IMG' ? holder : holder?.querySelector('img')
  if (img) fill.image = { src: img.getAttribute('src') ?? '', alt: img.getAttribute('alt') ?? '' }
  const icon = own(root, 'icon')[0]?.getAttribute('data-icon')
  if (icon) fill.icon = icon
  const [list] = own(root, 'items')
  if (list) fill.items = itemsIn(list).map(read)
  return fill
}

export function renderUse(use: SectionUse, parse: (html: string) => Element): string {
  const section = sectionOf(use.key)
  if (!section) throw new Error(`There is no section "${use.key}"`)
  const root = parse(section.html)
  if (use.look) root.setAttribute('data-look', use.look)
  if (use.fill) pour(root, use.fill)
  return root.outerHTML
}
