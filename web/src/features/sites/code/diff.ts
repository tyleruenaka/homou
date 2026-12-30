export type Line = { kind: 'same' | 'out' | 'in'; text: string }
export type Change = { from: number; to: number; insert: string }
const MOST = 2000
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const as = (kind: Line['kind'], lines: string[]): Line[] => lines.map(text => ({ kind, text }))

function shortest(a: string[], b: string[]): Line[] {
  const mid = Math.min(MOST, a.length + b.length) + 1, best = new Int32Array(2 * mid + 1), steps: Int32Array[] = []
  for (let d = 0; d < mid; d++) {
    steps.push(best.slice(mid - d - 1, mid + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && best[mid + k - 1] < best[mid + k + 1]) ? best[mid + k + 1] : best[mid + k - 1] + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      best[mid + k] = x
      if (x < a.length || x - k < b.length) continue
      const out: Line[] = []
      for (let y = x - k; d >= 0; d--) {
        const was = steps[d], at = (i: number) => was[i + d + 1], here = x - y, from = here === -d || (here !== d && at(here - 1) < at(here + 1)) ? here + 1 : here - 1, left = d ? at(from) : 0, up = d ? left - from : 0
        while (x > left && y > up && (d === 0 || x > left + (from < here ? 1 : 0))) { out.push({ kind: 'same', text: a[--x] }); y-- }
        if (!d) break
        out.push(from < here ? { kind: 'out', text: a[--x] } : { kind: 'in', text: b[--y] })
      }
      return out.reverse()
    }
  }
  return [...as('out', a), ...as('in', b)]
}

export function diffLines(before: string, after: string): Line[] {
  const a = linesOf(before), b = linesOf(after)
  let top = 0, end = 0
  while (top < a.length && top < b.length && a[top] === b[top]) top++
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return [...as('same', a.slice(0, top)), ...shortest(a.slice(top, a.length - end), b.slice(top, b.length - end)), ...as('same', a.slice(a.length - end))]
}

export function changesBetween(before: string, after: string): Change[] {
  const out: Change[] = []
  let at = 0, open: Change | null = null
  for (const { kind, text } of diffLines(before, after)) {
    if (kind === 'same') { at += text.length; open = null; continue }
    if (!open) out.push(open = { from: at, to: at, insert: '' })
    if (kind === 'in') open.insert += text
    else open.to = at += text.length
  }
  for (const c of out) {
    const was = before.slice(c.from, c.to), most = Math.min(was.length, c.insert.length)
    let top = 0, end = 0
    while (top < most && was[top] === c.insert[top]) top++
    while (end < most - top && was[was.length - 1 - end] === c.insert[c.insert.length - 1 - end]) end++
    c.from += top; c.to -= end; c.insert = c.insert.slice(top, c.insert.length - end)
  }
  return out
}

export type Row = { kind: Line['kind']; parts: { text: string; loud: boolean }[] }
const wordsOf = (text: string) => text.match(/\s+|[\w-]+|[^\w\s-]/g) ?? []
const likeness = (a: string, b: string) => { const x = wordsOf(a.trim()), y = wordsOf(b.trim()); return (shortest(x, y).filter(p => p.kind === 'same').length * 2) / Math.max(1, x.length + y.length) }
const loudly = (pieces: Line[], kind: 'out' | 'in'): Row['parts'] => pieces.filter(p => p.kind === 'same' || p.kind === kind).reduce<Row['parts']>((all, p) => { const loud = p.kind !== 'same', last = all.at(-1); if (last?.loud === loud) last.text += p.text; else all.push({ text: p.text, loud }); return all }, [])
export function rowsOf(lines: Line[]): Row[] {
  const plain = (l: Line): Row => ({ kind: l.kind, parts: [{ text: l.text, loud: false }] }), out: Row[] = []
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind === 'same') { out.push(plain(lines[i++])); continue }
    const some: Line[] = []
    while (i < lines.length && lines[i].kind !== 'same') some.push(lines[i++])
    const olds = some.filter(l => l.kind === 'out'), news = some.filter(l => l.kind === 'in'), like = olds.length * news.length > MOST ? olds.map(() => []) : olds.map(o => news.map(n => likeness(o.text, n.text)))
    let next = 0
    for (const [i, old] of olds.entries()) {
      const at = like[i].findIndex((v, n) => n >= next && v > 0.6 && v === Math.max(...like[i].slice(next)) && like.slice(i + 1).every(later => later[n] <= v))
      if (at < 0) { out.push(plain(old)); continue }
      out.push(...news.slice(next, at).map(plain))
      const pieces = shortest(wordsOf(old.text), wordsOf(news[at].text))
      out.push({ kind: 'out', parts: loudly(pieces, 'out') }, { kind: 'in', parts: loudly(pieces, 'in') })
      next = at + 1
    }
    out.push(...news.slice(next).map(plain))
  }
  return out
}

export type Hunk = { skipped: number; rows: Row[] }
export function hunksOf(rows: Row[], around = 3): Hunk[] {
  const near = rows.map(() => false), out: Hunk[] = []
  rows.forEach((r, i) => { if (r.kind !== 'same') for (let n = Math.max(0, i - around); n <= Math.min(rows.length - 1, i + around); n++) near[n] = true })
  let skipped = 0, open = false
  rows.forEach((r, i) => {
    if (!near[i]) { skipped++; open = false; return }
    if (!open) { out.push({ skipped, rows: [] }); skipped = 0; open = true }
    out.at(-1)!.rows.push(r)
  })
  if (skipped) out.push({ skipped, rows: [] })
  return out
}
