// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PAGE_SETTINGS, DEFAULT_SITE_SETTINGS, type Facts, type SitePage, type SiteView } from '../shared/sites.ts'
import { SECTIONS } from '../shared/site-kit/sections/index.ts'
import { DEFAULT_THEME } from '../shared/site-kit/theme.ts'
import { ALIGN, backOf, closest, COLUMNS, isHidden, setBack, setHidden, setValue, SIZE, valueOf } from '../web/src/features/sites/editor/classes.ts'
import { Draft } from '../web/src/features/sites/editor/draft.ts'
import { linkTo } from '../web/src/features/sites/editor/link-picker'
import { chunksOf, closed, neat, nodesOf, piecesOf, reveal, withFacts, type Def } from '../web/src/features/sites/editor/html.ts'
import { pageAt, socialLinks } from '../web/src/features/sites/editor/social'
import { siteKey } from '../web/src/features/sites/data.ts'
import { queryClient } from '../web/src/lib/queries.ts'

const FACTS: Facts = { name: 'Acme', legal: 'Acme LLC', phone: '(415) 555-0123', email: 'name@example.com', address: '120 Example Street', year: '2026' }
const kinds = (def: Def): string[] => [def.kind ?? '', ...(def.components ?? []).flatMap(kinds)].filter(Boolean)
const bare = (def: Def): unknown => (def.type === 'textnode' ? def.content!.trim() : { ...def, content: def.content?.replace(/\s+/g, ' ').trim(), components: def.components?.map(bare) })

describe('what the canvas makes of a page', () => {
  it('knows every ready-made section, and writing it neatly changes nothing about it', () => {
    for (const { key, html, group } of SECTIONS) {
      const [chunk, ...more] = chunksOf(html, FACTS)
      expect(more, key).toHaveLength(0)
      expect(chunk.def.kind, key).toBe(group === 'header' || group === 'footer' ? group : 'section')
      expect(kinds(chunk.def).length, key).toBeGreaterThan(1)
      expect(bare(chunksOf(neat(html), FACTS)[0].def), key).toEqual(bare(chunk.def))
    }
  })
  it('keeps scripts, styles and own elements byte for byte', () => {
    const code = [`<script type="module">\n  if (1 < 2 && "a</b>") { x = '<b>' }\n</script>`, '<style>.a > b:is(.c,.d){color:var(--x)}</style>', `<my-map data-a='{"x":1}'><p>in  it</p></my-map>`, '<iframe src="https://example.com/?a=1&b=2"></iframe>']
    const chunks = chunksOf(code.join('\n'), FACTS)
    expect(chunks.map(c => c.source)).toEqual(code)
    expect(chunks.map(c => c.def.kind)).toEqual(['code', 'code', 'code', 'code'])
    expect(neat('<p><svg data-icon="x"><path d="M1 1"></path></svg> Hi</p>')).toContain('<path d="M1 1">')
    expect(neat(`<section><template data-code="${encodeURIComponent(code[0])}"></template></section>`)).toContain(code[0])
  })
  it('keeps own code in one box, as it was pasted, and closes what was left open', () => {
    const code = `<div data-own="" class="mt-6"><div id="reviews"></div>\n<script src="https://widget.example.com/w.js" async=""></script></div>`, [{ source, def }] = chunksOf(`<section data-section="x"><div class="wrap">${code}</div></section>`, FACTS)
    expect(source).toContain(code)
    expect(kinds(def)).toEqual(['section', 'code'])
    const [box] = piecesOf(code, FACTS)
    expect(reveal(`<template data-code="${box.def.attributes!['data-code']}" class="mt-6"></template>`)).toBe(code)
    expect(closed('<p>Hi<script>a<b')).toBe('<p>Hi<script>a<b</script></p>')
  })
  it('sees a row of social links as one thing, and turns a name into its address', () => {
    const row = socialLinks([{ name: 'social:facebook', body: '<path d="M1 1"/>' }, { name: 'social:tiktok', body: '<path d="M1 1"/>' }]), footer = `<footer data-part="footer"><div class="wrap"><p>Acme</p>${row}<a href="/">Home</a></div></footer>`
    expect(kinds(chunksOf(footer, FACTS)[0].def)).toEqual(['footer', 'text', 'social', 'link', 'icon', 'link', 'icon', 'link'])
    expect(kinds(piecesOf(row, FACTS)[0].def)[0]).toBe('social')
    expect([pageAt('facebook', 'acme'), pageAt('tiktok', '@acme'), pageAt('x', 'https://x.com/acme'), pageAt('yelp', 'yelp.com/biz/acme'), pageAt('whatsapp', '+1 (415) 555-0123'), pageAt('instagram', ' ')]).toEqual(['https://www.facebook.com/acme', 'https://www.tiktok.com/@acme', 'https://x.com/acme', 'https://yelp.com/biz/acme', 'https://wa.me/14155550123', 'https://www.instagram.com/'])
  })
  it('leaves classes with signs in them readable for Tailwind', () => {
    const html = '<section class="[&>svg]:size-5 [&_a]:underline"><p class="[&>b]:font-bold">Hi <b>you</b></p></section>'
    expect(chunksOf(html, FACTS)[0].source).toBe(html)
    expect(neat('<p class="[&amp;&gt;b]:font-bold">Hi</p>')).toBe('<p class="[&>b]:font-bold">Hi</p>')
  })
  it('takes any small piece, also words without a class', () => {
    expect(piecesOf('<span>Only words</span>', FACTS).map(c => [c.def.kind, c.def.content])).toEqual([['text', 'Only words']])
    expect(piecesOf('<a href="/">Link</a><img src="/media/a.webp">', FACTS).map(c => c.def.kind)).toEqual(['link', 'image'])
  })
  it('keeps what could run out of the way, and puts it back', () => {
    const [{ def }] = chunksOf('<section onclick="go()" style="color:red"><img src="/media/a.webp" onerror="go()"></section>', FACTS)
    expect(def.attributes).toEqual({ 'data-kept-onclick': 'go()', 'data-kept-style': 'color:red' })
    expect(reveal('<section data-kept-onclick="go()" data-kept-style="color:red">')).toBe('<section onclick="go()" style="color:red">')
  })
  it('never lets a page into the CRM itself, also not what stands in a text or a drawing', () => {
    const html = '<section><p>Hi <b onclick="go()">you</b></p><svg viewBox="0 0 9 9"><image href="x" onerror="go()"></image></svg><details open="" ontoggle="go()"><summary>More</summary><img src="x" onerror="go()"></details></section>', copy = withFacts(nodesOf(html)[0], FACTS), [{ source, def }] = chunksOf(html, FACTS)
    expect(copy.ownerDocument!.defaultView).toBeNull()
    expect(JSON.stringify(def)).not.toMatch(/[\s"]on\w+\W{1,3}go/)
    expect(def.components!.slice(0, 2).map(c => reveal(c.content!))).toEqual(['Hi <b onclick="go()">you</b>', '<image href="x" onerror="go()"></image>'])
    expect(source).toBe(html)
  })
  it('takes 500 KB of tags that never end', () => {
    for (const piece of ['<style ', '<my-map ', '<!--', '<link ']) { const from = performance.now(); nodesOf(piece.repeat(500_000 / piece.length)); expect(performance.now() - from, piece).toBeLessThan(8_000) }
  })
  it('shows your own details, and leaves what is saved alone', () => {
    const [{ source, def }] = chunksOf('<section><a data-fact="phone" href="tel:1">(415) 555-0100</a><a data-fact="phone" href="tel:1">Call us</a></section>', FACTS)
    expect(def.components!.map(c => c.content)).toEqual(['(415) 555-0123', 'Call us'])
    expect(source).toContain('>(415) 555-0100<')
  })
})

describe('classes', () => {
  it('changes only phones on a phone and only computers on a computer', () => {
    expect(setValue('text-left font-bold', ALIGN, 'text-center', 'phone')).toBe('font-bold text-center md:text-left')
    expect(setValue('grid-cols-1 md:grid-cols-3 gap-4', COLUMNS, 'grid-cols-4', 'computer')).toBe('gap-4 grid-cols-1 md:grid-cols-4')
    expect(setValue('text-lg', SIZE, 'text-6xl', 'computer')).toBe('text-4xl md:text-6xl')
    expect(setValue('text-[2.75rem] sm:text-6xl', SIZE, 'text-xl', 'computer')).toBe('text-xl')
    expect(valueOf('grid-cols-1 sm:grid-cols-2 lg:grid-cols-4', COLUMNS, 'computer')).toBe('grid-cols-4')
    expect(valueOf('grid-cols-1 sm:grid-cols-2 lg:grid-cols-4', COLUMNS, 'phone')).toBe('grid-cols-1')
    expect(closest('text-[2.75rem]', SIZE.options)).toBe('text-4xl')
  })
  it('puts a picture behind a section and takes it away again', () => {
    const classes = setBack('section-space', { src: '/media/my_shop.webp', dark: 50 })
    expect(backOf(classes)).toEqual({ src: '/media/my_shop.webp', dark: 50 })
    expect(setBack(classes, null)).toBe('section-space')
    expect(isHidden(setHidden('p-4', 'phone', true), 'phone')).toBe(true)
    expect(setHidden(setHidden('p-4', 'phone', true), 'phone', false)).toBe('p-4')
  })
})

describe('links', () => {
  it('follow the phone number and the email of the business, and nothing else', () => {
    expect([linkTo('tel:4155550123', FACTS), linkTo('mailto:name@example.com', FACTS), linkTo('tel:4155550199', FACTS), linkTo('/about', FACTS), linkTo('', FACTS)].map(l => [l.href, l['data-fact']])).toEqual([['tel:4155550123', 'phone'], ['mailto:name@example.com', 'email'], ['tel:4155550199', null], ['/about', null], [null, null]])
  })
})

describe('saving', () => {
  const page = { id: 'p1', siteId: 's1', path: '/', name: 'Home', html: '<p>one</p>', settings: DEFAULT_PAGE_SETTINGS, position: 0, updatedAt: 10 } as SitePage
  const site = { id: 's1', name: 'Acme', theme: DEFAULT_THEME, header: '<header>h</header>', footer: '', settings: DEFAULT_SITE_SETTINGS, pages: [page], files: [], facts: FACTS } as unknown as SiteView
  const answer = (body: unknown, status = 200) => Response.json(body, { status })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('saves by itself, one request at a time, and never loses what is typed meanwhile', async () => {
    vi.useFakeTimers()
    const sent: string[] = [], open: (() => void)[] = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => { const { html } = JSON.parse(String(init.body)); sent.push(html); await new Promise<void>(done => open.push(done)); return answer({ ...page, html, updatedAt: 10 + sent.length }) })
    const draft = new Draft(site, page)
    draft.edit({ html: '<p>two</p>' }, 'text')
    await vi.advanceTimersByTimeAsync(700)
    draft.edit({ html: '<p>three</p>' }, 'text')
    await vi.advanceTimersByTimeAsync(700)
    expect(sent).toEqual(['<p>two</p>'])
    open.shift()!()
    await vi.advanceTimersByTimeAsync(10)
    expect(sent).toEqual(['<p>two</p>', '<p>three</p>'])
    open.shift()!()
    await vi.advanceTimersByTimeAsync(10)
    expect(draft.state.save).toBe('saved')
    draft.undo()
    expect(draft.doc.html).toBe('<p>one</p>')
  })
  it('asks which one counts when the page was changed somewhere else', async () => {
    const theirs = { ...page, html: '<p>theirs</p>', updatedAt: 20 }, asked: number[] = []
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => { const { html, openedAt } = JSON.parse(String(init.body)); asked.push(openedAt); return openedAt < 20 ? answer({ error: 'Changed', code: 'stale', data: { page: theirs } }, 409) : answer({ ...page, html, updatedAt: 30 }) })
    const draft = new Draft(site, page)
    draft.edit({ html: '<p>mine</p>' })
    await expect(draft.flush()).rejects.toThrow()
    expect(draft.state.stale?.html).toBe('<p>theirs</p>')
    await draft.keepMine()
    expect([asked, draft.state.save, draft.doc.html]).toEqual([[10, 20], 'saved', '<p>mine</p>'])
  })
  it('tries again by itself while the CRM does not answer', async () => {
    vi.useFakeTimers()
    let there = false
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => { if (!there) throw new TypeError('no answer'); return answer({ ...page, html: JSON.parse(String(init.body)).html, updatedAt: 20 }) })
    const draft = new Draft(site, page)
    draft.edit({ html: '<p>two</p>' })
    await vi.advanceTimersByTimeAsync(700)
    expect(draft.state.save).toBe('failed')
    there = true
    await vi.advanceTimersByTimeAsync(5000)
    expect([draft.state.save, draft.unsaved]).toEqual(['saved', false])
  })
  it('takes a new section and the form that comes into it as one step back', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => answer({ ...page, html: JSON.parse(String(init.body)).html, updatedAt: 20 }))
    const draft = new Draft(site, page)
    draft.edit({ html: '<p>one</p><div data-homou="form" data-id=""></div>' }, 'fill:1')
    await vi.advanceTimersByTimeAsync(4000)
    draft.edit({ html: '<p>one</p><div data-homou="form" data-id="f1"></div>' }, 'fill:1')
    draft.undo()
    expect([draft.doc.html, draft.state.canUndo]).toEqual(['<p>one</p>', false])
  })
  it('goes on typing in the footer while the server puts icons in, and takes it back step by step', async () => {
    vi.useFakeTimers()
    const stored = { ...site, footer: '<footer><p>old</p><svg data-icon="x"></svg></footer>', updatedAt: 10 }, tidy = (html: string) => html.replace(/(<svg data-icon="x">)[^<]*/, '$1drawn')
    let now = { ...stored, footer: tidy(stored.footer) }
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) => { const { footer } = JSON.parse(String(init.body)); await new Promise<void>(done => setTimeout(done, 150)); now = { ...now, footer: tidy(footer), updatedAt: now.updatedAt + 1 }; return answer(now) })
    queryClient.setQueryData(siteKey('s1'), now)
    const draft = new Draft(now, page), shown: string[] = [], words = (text: string) => `<footer><p>${text}</p><svg data-icon="x"></svg></footer>`, off = queryClient.getQueryCache().subscribe(() => { setTimeout(() => { const next = queryClient.getQueryData<SiteView>(siteKey('s1'))!; draft.adopt(next, next.pages[0]) }, 0) })
    draft.show = doc => shown.push(doc.footer)
    for (const text of ['F', 'First', 'First words', 'First words and', 'First words and the rest']) { draft.edit({ footer: words(text) }, text === 'F' ? 'one' : text); await vi.advanceTimersByTimeAsync(700) }
    await vi.advanceTimersByTimeAsync(3000)
    expect([shown, now.footer, draft.state.save]).toEqual([[], tidy(words('First words and the rest')), 'saved'])
    for (let i = 0; i < 5; i++) { draft.undo(); await vi.advanceTimersByTimeAsync(1500) }
    expect([draft.doc.footer, draft.state.canUndo, now.footer]).toEqual([tidy(stored.footer), false, tidy(stored.footer)])
    queryClient.setQueryData(siteKey('s1'), { ...now, footer: '<footer>from another tab</footer>', updatedAt: now.updatedAt + 1 })
    await vi.advanceTimersByTimeAsync(10)
    expect(draft.doc.footer).toBe('<footer>from another tab</footer>')
    off()
  })
  it('takes over what AI or another tab changed, and Undo brings yours back', () => {
    const draft = new Draft(site, page), shown: string[] = []
    draft.show = doc => shown.push(doc.html)
    draft.adopt(site, { ...page, html: '<p>AI</p>', updatedAt: 20 })
    expect(shown).toEqual(['<p>AI</p>'])
    draft.undo()
    expect(draft.doc.html).toBe('<p>one</p>')
  })
})
