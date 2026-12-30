import { htmlLanguage } from '@codemirror/lang-html'

type Part = { from: number; to: number; one: boolean }
export function elementAround(text: string, from: number, to: number): Part | null {
  if (from === to) return null
  while (from < to && /\s/.test(text[from])) from++
  while (to > from && /\s/.test(text[to - 1])) to--
  const top = htmlLanguage.parser.parse(text).topNode
  const parts: { from: number; to: number }[] = []
  for (let node = top.firstChild; node; node = node.nextSibling) if (node.name === 'Element' && node.to > from && node.from < to) parts.push(node)
  if (parts.length !== 1) return parts.length ? { from: parts[0].from, to: parts.at(-1)!.to, one: false } : null
  let best = top.resolveInner(from, 1)
  while (best.parent && !(best.name === 'Element' && best.from <= from && best.to >= to)) best = best.parent
  return best.name === 'Element' ? { from: best.from, to: best.to, one: true } : { from: parts[0].from, to: parts[0].to, one: true }
}
