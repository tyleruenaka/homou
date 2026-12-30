import { parseHTML } from 'linkedom'
import { attrOf, eachIcon, partsIn } from '../../shared/site-kit/markup.ts'
import { closestIcon, iconBody } from './site-assets.ts'

export { isDocument } from '../../shared/site-kit/markup.ts'

const DRAWN: [string, string][] = [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]

export function tidyHtml(html: string): string {
  const guessed = new Map<string, string>(), guess = (given: string) => { if (!guessed.has(given)) guessed.set(given, guessed.size < 40 ? closestIcon(given.slice(0, 40)) : 'circle'); return guessed.get(given)! }
  return eachIcon(html, (attrs, given) => {
    const name = iconBody(given) ? given : guess(given), all = name === given ? attrs : attrs.replace(/(\sdata-icon\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/i, (_, key: string) => `${key}"${name}"`)
    return `<svg${all}${DRAWN.filter(([key]) => attrOf(all, key) === null).map(([key, value]) => ` ${key}="${value}"`).join('')}>${iconBody(name)}</svg>`
  })
}
export const compactHtml = (html: string) => eachIcon(html, attrs => `<svg${DRAWN.reduce((all, [key, value]) => all.replace(` ${key}="${value}"`, ''), attrs)}></svg>`)

export const bodyOf = (html: string): HTMLElement => (parseHTML(`<!doctype html><html><head></head><body>${html}</body></html>`) as unknown as { document: Document }).document.body
export const parse = (html: string): Element => { const root = bodyOf(html).firstElementChild; if (!root) throw new Error('There is no element in this HTML'); return root }

const CODED = /&(#|[a-z][a-z0-9]*(?![a-z0-9=]))/i
export function htmlOf(root: Element): string {
  const coded = [...root.querySelectorAll('*')].flatMap(el => [...el.attributes].filter(a => CODED.test(a.value)).map(a => [a, a.value] as const))
  for (const [a, value] of coded) a.value = value.replaceAll('&', '&amp;')
  const html = root.innerHTML
  for (const [a, value] of coded) a.value = value
  return html
}

export type Written = { html: string; title?: string; description?: string; shareImage?: string; head?: string; frame?: false }
const piecesOf = (html: string) => partsIn(html, n => n === 'noscript').filter(p => /^(meta|link|base)$/.test(p.name) || (p.closed && /^(script|style|title|noscript)?$/.test(p.name)))
const plain = (html: string) => bodyOf(html).textContent!.replace(/\s+/g, ' ').trim()
export function takeDocument(source: string): Written {
  const all = partsIn(source), at = all.findIndex(p => p.name === 'body'), body = all[at], first = (name: string) => (body ? all.slice(0, at) : all).find(p => p.name === name)
  const opened = first('html'), shut = first('/head'), start = opened?.to ?? (/^[\s\S]*?<!doctype[^>]*>?/i.exec(source)?.[0].length ?? 0)
  let bare = start
  if (!shut && !body) for (const p of piecesOf(source.slice(start))) { if (source.slice(bare, start + p.from).trim()) break; bare = start + p.to }
  const head = source.slice(first('head')?.to ?? start, (shut ?? body)?.from ?? bare), rest = source.slice(body?.to ?? shut?.to ?? bare)
  const closing = rest.toLowerCase().lastIndexOf('</body'), end = closing >= 0 ? closing : rest.toLowerCase().lastIndexOf('</html'), out: Written = { html: (end >= 0 ? rest.slice(0, end) : rest).trim() }, kept: string[] = []
  for (const { name: tag, attrs, from, to } of piecesOf(head)) {
    const piece = head.slice(from, to), attr = (name: string) => attrOf(attrs, name), name = (attr('name') ?? attr('property') ?? '').toLowerCase(), content = () => plain(attr('content') ?? '')
    if (tag === 'title') out.title = plain(piece.replace(/^<title[^>]*>|<\/title\s*>$/gi, ''))
    else if (name === 'description') out.description = content()
    else if (name === 'og:image') out.shareImage = content()
    else if (tag === 'meta' && (/^(viewport|generator|twitter:(card|title|description|image)|og:(title|description|url|type|site_name))$/.test(name) || attr('charset') !== null || /^content-type$/i.test(attr('http-equiv') ?? ''))) continue
    else if (attr('rel')?.toLowerCase() === 'canonical' || (attr('href') ?? attr('src') ?? '').startsWith('/_homou/')) continue
    else kept.push(piece)
  }
  if (kept.length) out.head = kept.join('\n')
  const outer = (opened?.attrs ?? '').replace(/\s(?:lang|xmlns|prefix)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '').trim(), notes = all.filter(p => !p.name && p.closed && p.to <= start).map(p => source.slice(p.from, p.to))
  for (const more of [body?.attrs.trim(), outer]) if (more) out.html = `<div ${more}>\n${out.html}\n</div>`
  if (notes.length) out.html = `${notes.join('\n')}\n${out.html}`
  if (/<(header|footer)\b/i.test(out.html)) out.frame = false
  return out
}
