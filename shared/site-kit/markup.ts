export const INSIDE = `(?:[^>=]+|=\\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$))?)*`
const TAG = new RegExp(`<!--[\\s\\S]*?(?:-->|$)|<(/?[a-z][^\\s/>]*)(${INSIDE})(>?)`, 'gi')
const RAW = ['script', 'style', 'textarea', 'title']
export type Part = { name: string; attrs: string; from: number; to: number; closed: boolean }
export function partsIn(html: string, whole: (name: string) => boolean = () => false): Part[] {
  const ends = Map.groupBy([...html.matchAll(/<\/([a-z][^\s/>]*)\s*>/gi)].reverse(), m => m[1].toLowerCase()), tag = new RegExp(TAG), out: Part[] = []
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    const name = m[1]?.toLowerCase() ?? '', attrs = m[2] ?? '', part = { name, attrs, from: m.index, to: tag.lastIndex, closed: name ? name === 'svg' && attrs.endsWith('/') : m[0].endsWith('-->') }
    if (name && !m[3]) break
    const left = !part.closed && (RAW.includes(name) || whole(name)) ? ends.get(name) : undefined
    while (left?.length && left.at(-1)!.index < part.to) left.pop()
    const end = left?.at(-1)
    if (end) { tag.lastIndex = part.to = end.index + end[0].length; part.closed = true }
    out.push(part)
  }
  return out
}

const LEAF = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr|p|li|dt|dd|t[dhr]|option)?$/
export function depthOf(html: string): number {
  let now = 0, most = 0, drawing = false
  for (const { name, attrs, closed } of partsIn(html)) {
    if (closed || LEAF.test(name.replace('/', '')) || (drawing && attrs.endsWith('/'))) continue
    if (/^\/?(svg|math|foreignobject)$/.test(name)) drawing = /^(svg|math|\/foreignobject)$/.test(name)
    now = name.startsWith('/') ? Math.max(0, now - 1) : now + 1
    most = Math.max(most, now)
  }
  return most
}
export const isDocument = (html: string) => /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*(?:<!doctype\s+html|<html[\s>])/i.test(html)
export const attrOf = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs)?.slice(1).find(v => v !== undefined) ?? null
export function turnParts(html: string, whole: (name: string) => boolean, turn: (part: Part, source: string) => string | null): string {
  let out = '', at = 0
  for (const part of partsIn(html, whole)) { const now = turn(part, html.slice(part.from, part.to)); if (now !== null) { out += html.slice(at, part.from) + now; at = part.to } }
  return out + html.slice(at)
}
export const eachIcon = (html: string, turn: (attrs: string, name: string) => string) => turnParts(html, n => n === 'svg', ({ name, attrs, closed }) => { const icon = name === 'svg' && closed && attrOf(attrs, 'data-icon'); return icon ? turn(attrs.replace(/\/$/, '').trimEnd(), icon) : null })
export const formIdsIn = (html: string) => partsIn(html).flatMap(p => (attrOf(p.attrs, 'data-homou') === 'form' && attrOf(p.attrs, 'data-id')) || [])
