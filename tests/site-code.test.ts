import { describe, expect, it } from 'vitest'
import type { SiteFile } from '../shared/sites.ts'
import { SECTIONS } from '../shared/site-kit/sections/index.ts'
import { compactHtml, tidyHtml } from '../server/services/site-html.ts'
import { beautify } from '../web/src/features/sites/code/beautify.ts'
import { valueAt } from '../web/src/features/sites/code/complete.ts'
import { changesBetween, diffLines, hunksOf, rowsOf } from '../web/src/features/sites/code/diff.ts'
import { elementAround } from '../web/src/features/sites/code/element.ts'
import { cleaned, treeOf } from '../web/src/features/sites/code/files.ts'
import { tight } from '../web/src/features/sites/code/icons.ts'

const applied = (text: string, changes: ReturnType<typeof changesBetween>) => { let out = '', at = 0; for (const c of changes) { out += text.slice(at, c.from) + c.insert; at = c.to } return out + text.slice(at) }
const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

describe('the code of a website', () => {
  it('turns one text into another with small changes, so the cursor stays where it is', () => {
    const before = 'one\ntwo\nthree\nfour\n'
    for (const after of ['', before, 'one\nthree\nfour\n', 'zero\none\ntwo\nthree\nfour', 'one\ntwo and more\nthree\nfive\n', 'nothing alike']) {
      expect(applied(before, changesBetween(before, after))).toBe(after)
      expect(diffLines(before, after).filter(l => l.kind !== 'out').map(l => l.text).join('')).toBe(after)
    }
    expect(changesBetween(before, 'one\ntwo and more\nthree\nfour\n')).toEqual([{ from: 7, to: 7, insert: ' and more' }])
  })
  it('shows what AI would change, word by word, and leaves out what stays', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `<p>Line ${i}</p>\n`), [first, last] = hunksOf(rowsOf(diffLines(lines.join(''), lines.with(15, '<p>Row 15</p>\n').join(''))))
    expect(first.skipped).toBe(12)
    expect(first.rows.filter(r => r.kind !== 'same').map(r => r.parts.filter(p => p.loud).map(p => p.text))).toEqual([['Line'], ['Row']])
    expect(last).toEqual({ skipped: 11, rows: [] })
  })
  it('keeps the drawings of icons out of the way, and the server puts exactly the same ones back', () => {
    for (const { key, html } of SECTIONS) { const full = tidyHtml(html); expect(tight(full), key).toBe(compactHtml(full)); expect(tidyHtml(tight(full)), key).toBe(full) }
    for (const own of ['<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>', '<script>const a = \'<svg data-icon="phone" fill="none"><path/></svg>\'</script>', '<!-- <svg data-icon="x"><path/></svg> -->']) expect(tight(own)).toBe(own)
    expect(tight('<svg data-icon="phone"/><p>stays</p><svg data-icon="mail" class="[&>path]:x"><path/></svg>')).toBe('<svg data-icon="phone"></svg><p>stays</p><svg data-icon="mail" class="[&>path]:x"></svg>')
  })
  it('formats without changing a word, and a second time changes nothing', () => {
    for (const { key, html } of SECTIONS) { const once = beautify(tight(html), 'html'); expect(words(once), key).toBe(words(html)); expect(beautify(once, 'html'), key).toBe(once) }
  })
  it('knows which part of a page is meant by a selection', () => {
    const page = '<section>\n  <h1>Title</h1>\n  <p>One <b>two</b></p>\n</section>\n\n<section id="b"></section>\n', cut = (from: string, to = from) => { const found = elementAround(page, page.indexOf(from), page.indexOf(to) + to.length); return found && [page.slice(found.from, found.to), found.one] }
    expect(cut('two')).toEqual(['<b>two</b>', true])
    expect(cut('Title', 'One')).toEqual([page.slice(0, page.indexOf('\n\n')), true])
    expect(cut('Title', 'id="b"')).toEqual([page.trimEnd(), false])
    expect(elementAround(page, 5, 5)).toBeNull()
  })
  it('knows which value is being written', () => {
    expect(valueAt('<div class="a"><p class="mt-2 text-pr')).toMatchObject({ name: 'class', value: 'mt-2 text-pr' })
    expect(valueAt('<div data-homou="form" data-id="')).toMatchObject({ name: 'data-id', value: '', tag: 'div data-homou="form" ' })
    expect(valueAt('<p class="a">text')).toBeNull()
  })
  it('lists files as folders first, and cleans up what is typed', () => {
    const files = ['/z.txt', '/css/b.css', '/css/deep/a.css', '/a10.js', '/a2.js'].map(path => ({ path }) as SiteFile)
    expect(treeOf(files).map(n => `${' '.repeat(n.depth)}${n.name}`)).toEqual(['css', ' deep', '  a.css', ' b.css', 'a2.js', 'a10.js', 'z.txt'])
    expect(cleaned('css/My Stylé.css')).toBe('/css/My-Style.css')
  })
})
