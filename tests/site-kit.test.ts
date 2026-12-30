import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { compileCss } from '../shared/site-kit/css.ts'
import { PICTURES, pictureSvg } from '../shared/site-kit/pictures.ts'
import { pour, read, renderUse } from '../shared/site-kit/pour.ts'
import { SECTIONS, sectionOf } from '../shared/site-kit/sections/index.ts'
import { layoutFor, reach, speak, type Voice } from '../shared/site-kit/speak.ts'
import { TEMPLATES } from '../shared/site-kit/templates.ts'
import { FONT_PAIRS, PALETTES, themeCss } from '../shared/site-kit/theme.ts'
import { unfilled, withoutUnfilled } from '../shared/site-kit/unfilled.ts'
import { fillFacts } from '../shared/site-kit/facts.ts'
import type { Filling } from '../shared/sites.ts'
import { iconBody } from '../server/services/site-assets.ts'
import { tidyHtml } from '../server/services/site-html.ts'

const parse = (html: string): Element => (parseHTML(`<!doctype html><html><body>${html}</body></html>`) as unknown as { document: Document }).document.body.firstElementChild!
const section = (key: string) => parse(sectionOf(key)!.html)
const icons = (html: string) => [...html.matchAll(/data-icon="([^"]+)"/g)].map(m => m[1])
const pictures = (html: string) => [...html.matchAll(/\/_homou\/pic\/([\w-]+)\.svg/g)].map(m => m[1])

it('has every section once, in the shape everybody relies on', () => {
  expect(new Set(SECTIONS.map(s => s.key)).size).toBe(SECTIONS.length)
  for (const s of SECTIONS) {
    const root = parse(s.html), frame = s.group === 'header' || s.group === 'footer'
    expect([s.key, root.nodeName.toLowerCase(), root.getAttribute('data-section'), root.getAttribute('data-part')]).toEqual([s.key, frame ? s.group : 'section', s.key, frame ? s.group : null])
    expect(root.getAttribute('data-look'), s.key).toMatch(/^(plain|soft|brand|dark)$/)
    expect(s.html, s.key).not.toMatch(/\sstyle=|<script|<style|\sid="(?!ask|contact"|book")/)
    expect(s.html, s.key).not.toMatch(/(?:bg|text|border)-(?:white|black|gray|zinc|slate|red|blue|green|amber|yellow)\b(?!\/)/)
    expect(icons(s.html).filter(name => !iconBody(name)), s.key).toEqual([])
    expect(pictures(s.html).filter(name => !PICTURES.includes(name)), s.key).toEqual([])
    for (const img of root.querySelectorAll('img')) expect(img.hasAttribute('alt') && img.hasAttribute('data-stand-in'), s.key).toBe(true)
    for (const list of root.querySelectorAll('[data-slot="items"]')) expect([...list.children].filter(c => c.getAttribute('data-slot') !== 'item').length, s.key).toBe(0)
    const levels = [...root.querySelectorAll('h1,h2,h3,h4')].map(h => Number(h.nodeName[1]))
    levels.forEach((level, i) => expect(level - (levels[i - 1] ?? 1), `${s.key} skips a heading`).toBeLessThanOrEqual(1))
    if (frame) expect(root.querySelector('[data-homou="menu"]') && root.querySelector('[data-fact="name"]'), s.key).toBeTruthy()
  }
})

it('takes the content out of a section and puts the same content back', () => {
  for (const s of SECTIONS) {
    const root = parse(s.html), before = read(root)
    pour(root, before)
    expect(read(root), s.key).toEqual(before)
  }
})

it('moves the content of every section into every other layout of its group', () => {
  for (const from of SECTIONS) for (const to of SECTIONS) {
    if (from.group !== to.group || from === to) continue
    const fill = read(parse(from.html)), root = parse(to.html)
    pour(root, fill)
    const now = read(root)
    if (fill.title && read(parse(to.html)).title) expect(now.title, `${from.key} to ${to.key}`).toBe(fill.title)
    if (fill.items?.length && now.items) expect(now.items.length, `${from.key} to ${to.key}`).toBe(fill.items.length)
    for (const slot of ['eyebrow', 'text', 'note', 'price'] as const) if (!fill[slot] && !(slot === 'note' && fill.role)) expect(now[slot], `${from.key} to ${to.key} keeps a sample ${slot}`).toBeUndefined()
  }
})

it('adds and removes items by copying one', () => {
  const root = section('hero-form')
  pour(root, { title: 'One', items: [{ title: 'a', icon: 'phone' }, { title: 'b' }, { title: 'c' }, { title: 'd' }, { title: 'e' }] })
  expect([...root.querySelectorAll('[data-slot="item"]')].map(el => el.textContent!.trim())).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect([...root.querySelectorAll('[data-slot="item"] svg')].map(el => el.getAttribute('data-icon'))).toEqual(['phone', 'check', 'check', 'check', 'check'])
  pour(root, { title: 'One', items: [{ title: 'only' }] })
  expect(root.querySelectorAll('[data-slot="item"]').length).toBe(1)
  pour(root, { title: 'One', items: [] })
  expect(root.querySelector('[data-slot="items"]')).toBeNull()
  expect(root.querySelector('[data-homou="form"]')).not.toBeNull()
})

it('does not repeat a special first item, and fills items inside items', () => {
  const root = parse('<section><h2 data-slot="title">T</h2><ul data-slot="items"><li data-slot="item" class="big"><b data-slot="title">1</b></li><li data-slot="item"><b data-slot="title">2</b><ul data-slot="items"><li data-slot="item"><i data-slot="title">x</i></li></ul></li></ul></section>')
  pour(root, { title: 'T', items: [{ title: 'a' }, { title: 'b', items: [{ title: 'p' }, { title: 'q' }] }, { title: 'c', items: [{ title: 'r' }] }] })
  expect([...root.querySelectorAll('.big')].length).toBe(1)
  expect(read(root).items).toEqual([{ title: 'a' }, { title: 'b', items: [{ title: 'p' }, { title: 'q' }] }, { title: 'c', items: [{ title: 'r' }] }])
})

it('keeps drawings in buttons, breaks lines, splits paragraphs and clears what is empty', () => {
  const root = parse('<section><div class="wrap"><h2 data-slot="title">Old<br>title</h2><div data-slot="text"><p class="p">One</p><p class="p">Two</p><p class="p">Three</p></div><div class="row"><svg data-icon="x"></svg><a data-slot="button" href="/a"><span>Go</span><svg data-icon="arrow-right"></svg></a><a data-slot="button2" href="/b">More</a></div></div></section>')
  expect(read(root)).toEqual({ title: 'Old\ntitle', text: 'One\n\nTwo\n\nThree', button: { label: 'Go', href: '/a' }, button2: { label: 'More', href: '/b' } })
  pour(root, { title: 'First\nsecond', text: 'A\n\nB', button: { label: 'Write', href: '/contact' } })
  expect(root.querySelector('h2')!.innerHTML).toBe('First<br>second')
  expect([...root.querySelectorAll('.p')].map(p => p.textContent)).toEqual(['A', 'B'])
  expect([root.querySelector('a')!.textContent, !!root.querySelector('a span + svg')]).toEqual(['Write', true])
  expect(root.querySelector('[data-slot="button2"]')).toBeNull()
  pour(root, { title: 'Alone' })
  expect(root.querySelector('.row')).toBeNull()
  expect(root.querySelector('.wrap')!.children.length).toBe(1)
})

it('writes text as text and never as HTML', () => {
  const root = section('hero-words')
  pour(root, { title: '<img src=x onerror=alert(1)>', text: 'a & b' })
  expect(root.querySelector('img')).toBeNull()
  expect(read(root).title).toBe('<img src=x onerror=alert(1)>')
})

it('knows our phone number and email from any other link', () => {
  const root = section('hero-words'), button = () => root.querySelector('[data-slot="button"]')!
  pour(root, { title: 'T', button: { label: 'Call us', href: 'tel:' } })
  expect([button().getAttribute('data-fact'), read(root).button]).toEqual(['phone', { label: 'Call us', href: 'tel:' }])
  pour(root, { title: 'T', button: { label: 'The other office', href: 'tel:+14155550199' } })
  expect(button().getAttribute('data-fact')).toBeNull()
})

it('puts a logo in place of the name, and carries it to another header', () => {
  const root = section('header-line'), logo = { src: '/media/logo.png', alt: 'Our logo' }
  expect(read(root).image).toBeUndefined()
  pour(root, { image: logo, button: { label: 'Book', href: '/book' } })
  expect(root.querySelectorAll('[data-slot="image"] img').length).toBe(1)
  const other = section('header-middle')
  pour(other, read(root))
  expect([other.querySelector('[data-slot="image"]')!.textContent, read(other).image]).toEqual(['', logo])
  expect([...other.querySelectorAll('[data-slot="button"]')].map(b => b.textContent)).toEqual(['Book', 'Book'])
})

it('marks a stand-in picture, and stops marking it once there is a real one', () => {
  const root = section('hero-split'), img = () => root.querySelector('img')!
  pour(root, { title: 'T', image: { src: '/media/shop.webp', alt: 'Our shop' } })
  expect([img().getAttribute('src'), img().getAttribute('alt'), img().hasAttribute('data-stand-in')]).toEqual(['/media/shop.webp', 'Our shop', false])
  pour(root, { title: 'T', image: { src: '/_homou/pic/hills.svg', alt: '' } })
  expect(img().hasAttribute('data-stand-in')).toBe(true)
})

it('draws every page of every template with nothing of the sample business left', () => {
  const textOf = (html: string) => { const root = parse(html); root.querySelectorAll('[data-fact]').forEach(el => el.remove()); return root.textContent! }
  const links = (fill: Filling = {}): string[] => [fill.button?.href, fill.button2?.href, ...(fill.items ?? []).flatMap(links)].filter(h => h !== undefined)
  expect(TEMPLATES.map(t => t.key)).toEqual(['blank', 'home-services', 'salon', 'restaurant', 'consultant', 'real-estate', 'fitness', 'clinic', 'law', 'photographer'])
  expect(new Set(TEMPLATES.map(t => t.theme.palette)).size).toBe(TEMPLATES.length - 1)
  for (const t of TEMPLATES) {
    const paths = t.pages.map(p => p.path)
    expect(paths[0]).toBe('/')
    for (const use of [t.header, t.footer, ...t.pages.flatMap(p => p.sections)]) {
      const html = renderUse(use, parse), where = `${t.key} ${use.key}`
      expect(textOf(html), where).not.toMatch(/Northside|Hillcrest|Dana|Luis|Amara|Theo\b|Noor/)
      expect(icons(html).filter(name => !iconBody(name)), where).toEqual([])
      expect(pictures(html).filter(name => !PICTURES.includes(name)), where).toEqual([])
      expect(links(read(parse(html))).filter(href => href.startsWith('/') && !paths.includes(href)), where).toEqual([])
      if (use.look) expect(parse(html).getAttribute('data-look')).toBe(use.look)
    }
    for (const p of t.pages) expect(p.sections.flatMap(use => [...parse(renderUse(use, parse)).querySelectorAll('h1')]).length, `${t.key} ${p.path}`).toBe(1)
  }
})

it('draws small pictures in the colors of the site', () => {
  for (const name of PICTURES) for (const { colors } of PALETTES) {
    const svg = pictureSvg(name, colors)
    expect(svg.length, name).toBeLessThan(6_200)
    expect(svg, name).not.toMatch(/NaN|undefined|Infinity/)
    expect(parse(svg).querySelectorAll('script,foreignObject,image').length).toBe(0)
  }
  expect(pictureSvg('hills', PALETTES[0].colors)).not.toBe(pictureSvg('hills', PALETTES[1].colors))
})

it('has a rule for every class in the sections', async () => {
  const words = [...new Set(SECTIONS.flatMap(s => [...s.html.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/))))].filter(w => w && !/^(group|peer)(\/|$)/.test(w))
  const css = (await compileCss(...SECTIONS.map(s => s.html))).replace(/\\/g, '')
  expect(words.filter(w => !css.includes(`.${w}`))).toEqual([])
})

it('compiles class names with signs in them, also after a browser wrote the HTML', async () => {
  const css = await compileCss('<p class="[&amp;_a]:underline [&amp;&gt;svg]:size-5 aria-[current=page]:hidden">')
  for (const rule of ['text-decoration-line: underline', 'calc(var(--spacing) * 5)', '[aria-current="page"]']) expect(css).toContain(rule)
})

it('gives every heading font its own cut', () => {
  const css = (heading: string) => themeCss({ palette: 'ocean', colors: PALETTES[0].colors, fonts: { heading, body: 'inter' }, corners: 'soft', spacing: 'normal' })
  for (const { heading } of FONT_PAIRS) expect(css(heading)).toMatch(/--site-heading-weight:\d+;--site-heading-tracking:-[\d.]+em;--site-heading-scale:[\d.]+;/)
})

it('shows no drawing twice on a page of a template', () => {
  for (const t of TEMPLATES) for (const p of t.pages) { const all = p.sections.flatMap(use => pictures(renderUse(use, parse))); expect(all.filter((name, i) => all.indexOf(name) !== i), `${t.key} ${p.path}`).toEqual([]) }
})

it('keeps a way to call or the main button in sight on phones, in every header', () => {
  const FACTS = { name: 'Acme', legal: 'Acme', phone: '(415) 555-0123', email: 'name@example.com', address: '', year: '2026' }, hides = (el: Element | null): boolean => !!el && (/(^|\s)hidden(\s|$)/.test(el.getAttribute('class') ?? '') || hides(el.parentElement))
  for (const s of SECTIONS.filter(s => s.group === 'header')) for (const phone of [FACTS.phone, '']) {
    const root = parse(`<div>${s.html}</div>`), menu = root.querySelector('details[data-menu]')!
    fillFacts(root, { ...FACTS, phone }, { drop: true })
    const seen = [...root.querySelectorAll('[data-fact="phone"],[data-slot="button"]')].filter(el => !menu.contains(el) && (!hides(el) || (/first:inline-flex/.test(el.getAttribute('class')!) && !el.previousElementSibling) || (!phone && /:not\(:has\(\[data-fact=phone\]\)\)/.test(el.getAttribute('class')!))))
    expect(seen.map(el => el.getAttribute('data-fact') ?? el.getAttribute('data-slot')), `${s.key} ${phone}`).toEqual([phone ? 'phone' : 'button'])
    expect(root.querySelector('nav[data-homou="menu"]:not(details nav)')!.closest('.lg\\:flex,.lg\\:block'), s.key).toBeTruthy()
  }
})

describe('what is only a place to fill in', () => {
  const left = (html: string) => { const root = parse(`<main>${html}<section><p>The next one</p></section></main>`), what = unfilled(root).map(u => u.what), n = withoutUnfilled(root); expect(n).toBe(what.length); expect(unfilled(root)).toEqual([]); return { what, root, gone: root.children.length === 1 } }
  const of = (key: string, fill?: Filling) => left(renderUse({ key, fill }, parse))
  it('takes a whole section when nothing real is left in it', () => {
    expect(['proof-reviews', 'proof-quote', 'proof-logos', 'proof-results', 'proof-before-after', 'gallery-projects', 'team-portraits', 'team-list', 'team-lead', 'content-video'].filter(key => !of(key).gone)).toEqual([])
    expect(of('proof-reviews').what).toEqual(Array(6).fill('review'))
    expect(of('proof-results').what).toEqual(Array(3).fill('number'))
  })
  it('keeps what is real, and takes only the rest', () => {
    const { root, what } = of('proof-reviews', { title: 'What people say', items: [{ text: 'They came on time and left the hall cleaner than before.', name: 'Ann' }, { text: 'Add a real review from a customer.', name: 'Customer name' }] })
    expect([what, root.querySelectorAll('blockquote').length, root.querySelector('blockquote')!.textContent]).toEqual([['review'], 1, 'They came on time and left the hall cleaner than before.'])
    const prices = of('pricing-list', { title: 'Our prices', items: [{ title: 'Cut', price: '$40' }, { title: 'Color', price: '$00' }] }).root
    expect([[...prices.querySelectorAll('[data-slot="price"]')].map(p => p.textContent), prices.querySelectorAll('li').length]).toEqual([['$40'], 2])
    expect(of('pricing-plans').root.querySelector('[data-slot="note"]')).toBeNull()
    const hours = of('contact-hours', { title: 'When we are here', items: [{ title: 'Saturday', note: '9 am to 2 pm' }, { title: 'Sunday', note: 'Your hours' }] }).root
    expect([...hours.querySelectorAll('li')].map(li => li.textContent!.trim())).toEqual(['Saturday9 am to 2 pm'])
    const letter = of('about-letter').root
    expect([letter.querySelector('[data-slot="name"]'), letter.querySelectorAll('[data-slot="text"] p').length]).toEqual([null, 3])
    expect(of('hero-proof').root.querySelector('h1,figure')!.nodeName).toBe('H1')
    expect(of('hero-split').what).toEqual([])
  })
  it('leaves a picture of theirs, a long text and the only title of a page', () => {
    const real = of('gallery-projects', { title: 'Our work', items: [{ title: 'Name of the first job', text: 'Say in one line what you did there.', image: { src: '/media/one.webp', alt: '' } }] }).root
    expect([real.querySelectorAll('img').length, real.querySelector('h3')]).toEqual([1, null])
    expect(of('team-portraits', { title: 'Us', text: 'We are two sisters who took over the shop from our mother. She still comes in on Fridays, tastes everything and tells us what she would have done in another way.', items: [{ name: 'Name', role: 'What they do' }] }).gone).toBe(false)
    const only = parse(`<main>${renderUse({ key: 'team-list', fill: { top: true, title: 'Our team', items: [{ name: 'Name' }] } }, parse)}</main>`)
    withoutUnfilled(only)
    expect([only.querySelector('h1')!.textContent, only.querySelector('li')]).toEqual(['Our team', null])
  })
  it('does not take the word Name in a form for a person', () => {
    expect(unfilled(parse('<main><div data-homou="form"><label>Name</label></div><section><label>Name</label></section></main>'))).toEqual([])
  })
})

describe('a section in the voice of the website', () => {
  const FACTS = { name: 'Butter Lane Bakery', legal: 'Butter Lane Bakery', phone: '(415) 555-0123', email: 'name@example.com', address: '1 Example Street, Austin, TX', year: '2026' }, draw = (...uses: [string, Filling?][]) => tidyHtml(uses.map(([key, fill]) => renderUse({ key, fill }, parse)).join('\n'))
  const OURS: Filling = { title: 'What we bake', items: [{ title: 'Rye bread', text: 'Dark and sour.' }, { title: 'Lemon cake', text: 'For Sundays.' }] }
  const site: Voice = { header: '', footer: '', page: '/', trade: 'bakery', services: ['Fresh bread', 'Cakes to order'], pages: [
    { path: '/', html: draw(['hero-split', { top: true, title: 'Bread from down the street', image: { src: '/_homou/pic/table.svg', alt: '' } }], ['services-list', OURS]) }, { path: '/visit', html: draw(['form-side', { title: 'Tell us when you are coming' }]).replace('data-homou="form" data-id=""', 'data-homou="form" data-id="f1"') },
  ] }
  const said = (key: string, of = site) => parse(speak({ ...sectionOf(key)!, html: tidyHtml(sectionOf(key)!.html) }, of, FACTS, parse))
  it('never speaks of another trade, and links only to what is there', () => {
    for (const s of SECTIONS) {
      const root = said(s.key)
      expect(root.textContent, s.key).not.toMatch(/House clean|repairs|Painting|Garden|gutter|Northside|your home|the job|ladder/i)
      for (const a of root.querySelectorAll('a[href]')) expect(a.getAttribute('href'), s.key).toMatch(/^(\/|\/visit|\/privacy|\/terms|#chat|(tel|mailto):.+|https:.+)$/)
      expect([...root.querySelectorAll('svg')].filter(svg => !svg.children.length).length, s.key).toBe(0)
      const titles = (read(root).items ?? []).flatMap(i => i.title ?? [])
      expect(new Set(titles).size, s.key).toBe(titles.length)
      expect(pictures(root.outerHTML), s.key).not.toContain('table')
      expect(new Set(pictures(root.outerHTML)).size, s.key).toBe(pictures(root.outerHTML).length)
    }
  })
  it('takes over what stands there, and else the offers', () => {
    expect(read(said('services-prices')).items).toMatchObject([{ title: 'Rye bread', text: 'Dark and sour.', price: '$00' }, { title: 'Lemon cake', price: '$00' }])
    expect(read(said('services-rows')).items).toMatchObject([{ title: 'Rye bread', text: 'Dark and sour.', button: { href: '/visit' } }, { title: 'Lemon cake' }])
    expect(said('services-rows').querySelectorAll('img').length).toBe(2)
    expect(said('form-picture').querySelector('[data-homou="form"]')!.getAttribute('data-id')).toBe('f1')
    expect(said('hero-type').querySelector('h1')!.textContent).toBe('Bread from down the street')
    const bare = { ...site, pages: [{ path: '/', html: draw(['hero-words', { title: 'Hello' }]) }] }
    expect(read(said('services-rows', bare)).items!.map(i => i.title)).toEqual(['Fresh bread', 'Cakes to order'])
    expect(read(said('services-rows', { ...bare, services: [] })).items![0].title).toBe('Fresh bread')
    expect(read(said('services-rows', { ...bare, services: [], trade: '' })).items![0].title).toBe('Your first service')
  })
  it('picks a layout that needs no texts when there are none', () => {
    const bare = { ...site, pages: [{ path: '/', html: draw(['services-icons', { title: 'What we do', items: [{ title: 'Fresh bread' }] }]) }] }
    expect([layoutFor('services-rows', bare, parse), layoutFor('services-rows', site, parse), layoutFor('faq-side', bare, parse)]).toEqual(['services-list', 'services-rows', 'faq-side'])
  })
  it('leads to the form, a popup or an email', () => {
    expect(reach(site, FACTS, parse)).toBe('/visit')
    const to = (...pages: Voice['pages']) => said('cta-line', { ...site, pages }).querySelector('a')!.getAttribute('href')
    expect(to({ path: '/', html: draw(['form-side']) })).toBe('/#contact')
    expect(to({ path: '/', html: '<section><a href="#form-f2">Order</a></section>' })).toBe('#form-f2')
    expect(to({ path: '/', html: '<section><p>Hello</p></section>' })).toBe('mailto:name@example.com')
    expect(to({ path: '/contact', html: '<section><p>Hello</p></section>' })).toBe('/contact')
  })
})
