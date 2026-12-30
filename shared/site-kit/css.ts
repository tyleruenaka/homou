import { compile } from 'tailwindcss'
import { TAILWIND_FILES } from './tailwind-files.ts'
import { TAILWIND_SOURCE } from './theme.ts'

const WORD = /[^\s"'`<>=\\;]+/g, CLASSES = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const plain = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]!)
export const wordsOf = (...sources: string[]) => [...new Set(sources.flatMap(s => [...(s.match(WORD) ?? []), ...[...s.matchAll(CLASSES)].flatMap(m => plain(m[1] ?? m[2]).split(/\s+/))]))].filter(w => w && w.length < 200)
export async function siteCompiler() {
  const { build } = await compile(TAILWIND_SOURCE, { base: '/', loadStylesheet: async id => ({ path: id, base: '/', content: TAILWIND_FILES[id.split('/')[1]] ?? '' }) })
  return build
}
export async function compileCss(...sources: string[]) { return (await siteCompiler())(wordsOf(...sources)) }
