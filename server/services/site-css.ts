export const minify = (css: string) => css.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => (i % 2 ? part : part.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/ ?([{};,]) ?/g, '$1').replace(/;}/g, '}').replace(/: /g, ':'))).join('').trim()

type Block = { head: string; inside: (string | Block)[] | null }
function read(css: string): Block[] {
  const root: Block = { head: '', inside: [] }, open = [root]
  let from = 0, deep = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i], here = open.at(-1)!.inside!
    if (c === '\\') i++
    else if (c === '"' || c === "'") { for (i++; css[i] !== c && i < css.length; i++) if (css[i] === '\\') i++ }
    else if (c === '(') deep++
    else if (c === ')') deep--
    else if (deep) continue
    else if (c === '{') { const block: Block = { head: css.slice(from, i).trim(), inside: [] }; here.push(block); open.push(block); from = i + 1 }
    else if (c === ';' || c === '}') {
      const line = css.slice(from, i).trim()
      if (line) here.push(open.length === 1 ? { head: line, inside: null } : line)
      if (c === '}' && open.length > 1) open.pop()
      from = i + 1
    }
  }
  return root.inside as Block[]
}
const AROUND = /^@(media|supports|container|layer|starting-style)\b/
function under(parent: string, head: string) {
  const whole = parent.includes(',') ? `:is(${parent})` : parent
  return head.replace(/\\.|&/g, m => (m === '&' ? whole : m)) === head ? `${whole} ${head}` : head.replace(/\\.|&/g, m => (m === '&' ? whole : m))
}
function write(blocks: (string | Block)[], parent: string): string {
  let out = '', lines: string[] = []
  const flush = () => { if (lines.length) out += parent ? `${parent}{${lines.join(';')}}` : `${lines.join(';')};`; lines = [] }
  for (const b of blocks) {
    if (typeof b === 'string') { lines.push(b); continue }
    flush()
    if (!b.inside) out += `${b.head};`
    else if (AROUND.test(b.head)) { const inside = write(b.inside, parent); if (inside) out += `${b.head}{${inside}}` }
    else if (b.head.startsWith('@')) out += `${b.head}{${verbatim(b.inside)}}`
    else out += write(b.inside, parent ? under(parent, b.head) : b.head)
  }
  flush()
  return out
}
const verbatim = (blocks: (string | Block)[]): string => blocks.map(b => (typeof b === 'string' ? `${b};` : `${b.head}{${verbatim(b.inside ?? [])}}`)).join('').replace(/;$/, '')
export const flat = (css: string) => write(read(minify(css)), '')
