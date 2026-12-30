import beautifier from 'js-beautify'
import type { Facts } from '@shared/sites'
import { factText, fillFacts } from '@shared/site-kit/facts'
import { turnParts } from '@shared/site-kit/markup'
import type { Embed, Kind } from './types'

const HOLDS = /^(script|style|iframe|object|canvas|noscript|audio)$/, isCode = (name: string) => HOLDS.test(name) || /^[a-z][a-z0-9]*-/.test(name)
const hide = (html: string) => turnParts(html, isCode, ({ name, closed }, code) => ((closed && isCode(name)) || /^(link|meta|base|embed)$/.test(name) ? `<template data-code="${encodeURIComponent(code)}"></template>` : null))
const KEPT = /^(style|src|srcset|poster|on\w+)$/
export const keptAs = (name: string, value = '') => (KEPT.test(name) || /^\s*(javascript|data):/i.test(value) ? `data-kept-${name}` : name)
const PLAIN: Record<string, string> = { '&amp;': '&', '&gt;': '>', '&lt;': '<' }
const readable = (html: string) => html.replace(/ class="[^"]*"/g, all => all.replace(/&(?:amp|gt|lt);/g, sign => PLAIN[sign]))
export const reveal = (html: string) => readable(html).replace(/<template data-code="([^"]*)"[^>]*><\/template>/g, (_, code) => decodeURIComponent(code)).replace(/ data-kept-([a-z]+)="/g, ' $1="')

export const neat = (html: string) => reveal(beautifier.html(html, { indent_size: 2, preserve_newlines: true, max_preserve_newlines: 2, wrap_line_length: 0, extra_liners: [], content_unformatted: ['pre', 'textarea'] })).trim()

export type Def = { type: string; tagName?: string; kind?: Kind | null; attributes?: Record<string, string>; classes?: string[]; content?: string; components?: Def[]; void?: boolean }
export type Chunk = { source: string; def: Def; gap?: string }

const INLINE = 'a b i u s em strong br span small sub sup code mark abbr time cite q kbd svg'.split(' ')
const WORDS = 'a button p h1 h2 h3 h4 h5 h6 blockquote figcaption label dt dd td th'.split(' ')
const VOID = 'area br col hr img input source track wbr'.split(' ')
const tagOf = (el: Element) => el.tagName.toLowerCase()
const inlineOnly = (el: Element): boolean => [...el.children].every(c => tagOf(c) === 'svg' || (INLINE.includes(tagOf(c)) && !c.hasAttribute('data-homou') && inlineOnly(c)))
const ownWords = (el: Element) => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim())
function hasWords(el: Element) {
  const tag = tagOf(el)
  if (!inlineOnly(el)) return false
  if (ownWords(el)) return true
  if (tag === 'a' || tag === 'button') return !!el.textContent!.trim()
  return (WORDS.includes(tag) || (['span', 'div', 'li', 'summary'].includes(tag) && !!el.textContent!.trim())) && ![...el.children].some(c => tagOf(c) === 'svg' || c.hasAttribute('data-slot') || c.className)
}
const isSocial = (el: Element) => { const links = [...el.querySelectorAll('a')]; return links.length > 0 && links.every(a => a.querySelector('[data-icon^="social:"]')) && !el.querySelector('img,[data-homou]') && !el.textContent!.trim() }
const LIKE_BUTTON = /(^|\s)(bg-|border(\s|$|-))/, PADDED = /(^|\s)p[xy]?-/
const LIKE_BOX = /(^|\s)(bg-(?!transparent|clip)|border(\s|$)|shadow)/
export function kindFor(el: Element, top: boolean): Kind | null {
  const tag = tagOf(el), classes = el.getAttribute('class') ?? '', slot = el.getAttribute('data-slot'), part = el.getAttribute('data-part')
  if (part === 'header' || part === 'footer') return part
  if (tag !== 'a' && isSocial(el)) return el.parentElement && isSocial(el.parentElement) ? null : 'social'
  if (el.hasAttribute('data-code')) return 'code'
  if (el.hasAttribute('data-homou')) return el.getAttribute('data-homou') as Embed
  if (top && tag !== 'img' && !hasWords(el)) return 'section'
  if (tag === 'img' || tag === 'picture' || tag === 'video') return 'image'
  if (tag === 'svg') return 'icon'
  if (tag === 'hr') return 'line'
  if (hasWords(el)) return tag === 'a' || tag === 'button' ? (LIKE_BUTTON.test(classes) && PADDED.test(classes) ? 'button' : 'link') : /^h[1-6]$/.test(tag) ? 'title' : 'text'
  if (slot === 'item') return 'item'
  if (slot === 'items') return 'list'
  if (!el.childNodes.length) return null
  return tag === 'a' ? 'link' : LIKE_BOX.test(classes) || el.hasAttribute('data-look') ? 'box' : null
}

const inLine = (n: Node | null) => n?.nodeType === 1 && [...INLINE, 'img', 'button'].includes(tagOf(n as Element))
function toDef(node: Node, top: boolean): Def | null {
  if (node.nodeType === 3) return node.textContent!.trim() ? { type: 'textnode', content: node.textContent! } : [node.previousSibling, node.nextSibling].every(inLine) ? { type: 'textnode', content: ' ' } : null
  if (node.nodeType === 8) return { type: 'comment', content: node.textContent! }
  if (node.nodeType !== 1) return null
  const el = node as Element, tag = tagOf(el), kind = kindFor(el, top), attributes: Record<string, string> = {}
  if (el.hasAttribute('data-own')) return { type: 'piece', tagName: 'template', kind: 'code', attributes: { 'data-code': encodeURIComponent(reveal(el.outerHTML)) }, classes: [...el.classList] }
  for (const a of el.attributes) if (a.name !== 'class') attributes[keptAs(a.name, a.value)] = a.value
  const def: Def = { type: tag === 'svg' ? 'drawing' : 'piece', tagName: tag, kind, attributes, classes: el.getAttribute('class')?.split(/\s+/).filter(Boolean) ?? [], ...(VOID.includes(tag) && { void: true }) }
  if (kind === 'code' || tag === 'svg' || el.hasAttribute('data-homou')) return { ...def, content: el.innerHTML }
  if (hasWords(el) && kind !== 'section') return { ...def, content: el.innerHTML }
  return { ...def, components: [...el.childNodes].flatMap(n => toDef(n, false) ?? []) }
}
export const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const quote = (text: string) => escape(text).replace(/"/g, '&quot;')

export function nodesOf(html: string): Node[] {
  const holder = document.createElement('template')
  holder.innerHTML = hide(html)
  return [...holder.content.childNodes].filter(n => n.nodeType !== 3 || n.textContent!.trim())
}
const sourceOf = (n: Node) => reveal(n.nodeType === 1 ? (n as Element).outerHTML : n.nodeType === 8 ? `<!--${n.textContent}-->` : escape(n.textContent!))
export const isFact = (el: Element, facts: Facts) => { const said = factText(el, facts); return said === null || said === el.textContent }
export function withFacts(node: Node, facts: Facts): Node {
  if (node.nodeType !== 1) return node
  const holder = node.ownerDocument!.createElement('div')
  holder.append(node.cloneNode(true))
  for (const el of holder.querySelectorAll('*')) for (const { name, value } of [...el.attributes]) if (/^on\w+$/.test(name)) { el.removeAttribute(name); el.setAttribute(keptAs(name), value) }
  fillFacts(holder, facts)
  const made = holder.firstChild!
  made.remove()
  return made
}
const gapOf = (n: Node) => (n.previousSibling?.nodeType === 3 ? n.previousSibling.textContent! : '')
export const chunksOf = (html: string, facts: Facts): Chunk[] => nodesOf(html).map(n => ({ source: sourceOf(n), gap: gapOf(n), def: toDef(withFacts(n, facts), true)! }))
export const piecesOf = (html: string, facts: Facts): Chunk[] => nodesOf(html).flatMap(n => { const def = toDef(withFacts(n, facts), false); return def ? [{ source: '', def }] : [] })
export function closed(code: string): string {
  const holder = document.createElement('template')
  holder.innerHTML = code
  return holder.innerHTML
}
export const elementOf = (html: string) => nodesOf(html).find(n => n.nodeType === 1) as HTMLElement | undefined
export const same = (a: string, b: string) => a === b || squeeze(a) === squeeze(b)
const squeeze = (html: string) => html.replace(/\s+/g, ' ').replace(/> </g, '><').trim()
export const wordsIn = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent!.replace(/\s+/g, ' ').trim()
