import { describe, expect, it } from 'vitest'
import { getForm } from '../server/services/forms.ts'
import { iconBody } from '../server/services/site-assets.ts'
import { bodyOf, parse } from '../server/services/site-html.ts'
import { startSite } from '../server/services/site-writer.ts'
import { factText, fillFacts } from '../shared/site-kit/facts.ts'
import { PICTURES } from '../shared/site-kit/pictures.ts'
import { PAGES, PLAIN } from '../shared/site-kit/plain.ts'
import { renderUse } from '../shared/site-kit/pour.ts'
import { SECTIONS } from '../shared/site-kit/sections/index.ts'
import { TEMPLATES, templateOf } from '../shared/site-kit/templates.ts'
import { offersFor, tradeNamed, tradeOf } from '../shared/site-kit/trades.ts'
import { formOf, headline, iconFor, wishedTemplate } from '../shared/site-kit/wish.ts'
import type { Facts, Filling, SectionUse, SiteGoal, SiteTemplate, SiteWish } from '../shared/sites.ts'

const FACTS: Facts = { name: 'Acme Plumbing', legal: 'Acme Plumbing LLC', phone: '(415) 555-0123', email: 'name@example.com', address: '1 Example Street, Austin, TX', year: '2026' }
const WISH: SiteWish = { name: 'Acme Plumbing', about: 'We fix leaks, drains and water heaters for homes in Austin. We are three plumbers who like old houses and answer every question.', place: 'Austin, TX', goal: 'quote', services: ['Leaks', 'Drain cleaning', 'Water heaters'], from: '', template: '' }
const wished = (key: string, more: Partial<SiteWish> = {}, ground = {}) => wishedTemplate(templateOf(key)!, { ...WISH, ...more, template: key }, { facts: FACTS, calendar: true, ...ground })
const said = (fill: Filling = {}): string[] => [fill.eyebrow, fill.title, fill.text, fill.note, fill.name, fill.role, fill.button?.label, fill.button2?.label, ...(fill.items ?? []).flatMap(said)].filter(t => t !== undefined)
const saidIn = (t: SiteTemplate) => [t.header, t.footer, ...t.pages.flatMap(p => p.sections)].flatMap(use => said(use.fill))
const LOOKS = TEMPLATES.filter(t => t.key !== 'blank'), home = (t: SiteTemplate) => t.pages.find(p => p.path === '/')!

describe('the first words', () => {
  it('names the place once', () => {
    expect(headline({ about: 'We clean homes in Austin.', services: [], place: 'Austin, TX' }).title).toBe('We clean homes in Austin')
    expect(headline({ about: 'We fix leaks and drains. Since 2009.', services: [], place: 'Austin, TX' })).toEqual({ title: 'We fix leaks and drains in Austin, TX', rest: 'Since 2009.' })
    expect(headline({ about: 'Leaking tap?', services: [], place: 'Austin' }).title).toBe('Leaking tap?')
    expect(headline({ about: 'We help people everywhere', services: [], place: 'online only' }).title).toBe('We help people everywhere')
    expect(headline({ about: '', services: ['Drain cleaning in Austin', 'Leaks'], place: 'Austin, TX' }).title).toBe('Drain cleaning in Austin and leaks')
    for (const { key } of LOOKS) { const words = said(home(wished(key)).sections[0].fill).join(' '); expect(words.match(/Austin/g), key).toHaveLength(1) }
  })
  it('says where it is when nobody said it yet', () => {
    for (const { key } of LOOKS) expect(said(home(wished(key, { about: 'We fix leaks, drains and water heaters, and we like old houses with a history of their own. Ask us anything.' })).sections[0].fill).join(' '), key).toContain('Austin, TX')
  })
})

describe('a look that was made for another trade', () => {
  const plain = new Set(['Not sure which one you need? We help you choose.', 'Ask us about it', 'What we do', ...Object.values(PLAIN).flatMap(said)])
  it('keeps its design and none of its words', () => {
    for (const template of LOOKS) {
      const trade = template.key === 'home-services' ? { about: 'We are a small law office. We help families and shops.', services: ['Contracts', 'Wills'] } : {}, own = new Set([...saidIn(template), ...SECTIONS.flatMap(s => [...bodyOf(s.html).querySelectorAll('[data-slot]')].map(el => el.textContent!.trim()))].filter(t => t.length > 14 && !plain.has(t) && !/^Add a real review|^What you did/.test(t)))
      const made = wished(template.key, trade)
      expect(saidIn(made).filter(t => own.has(t)), template.key).toEqual([])
      expect(made.pages.map(p => p.sections.map(s => [s.key, s.look])), template.key).toEqual(expect.arrayContaining([template.pages.at(-1)!.sections.map(s => [s.key, s.look])]))
      expect(made.theme).toEqual(template.theme)
      for (const use of [made.header, made.footer, ...made.pages.flatMap(p => p.sections)]) for (const text of [...bodyOf(renderUse(use, parse)).querySelectorAll('[data-slot="title"],[data-slot="text"]')].map(el => el.textContent!.trim())) expect(own.has(text), `${template.key} ${use.key}: ${text}`).toBe(false)
    }
  })
  it('gets pages and pictures that fit', () => {
    const made = wished('restaurant')
    expect(made.pages.map(p => [p.path, p.name])).toEqual([['/', 'Home'], ['/prices', 'Prices'], ['/contact', 'Contact']])
    expect(JSON.stringify([made.header, made.footer, made.pages])).not.toMatch(/\/pic\/(table|still)\.svg|\/menu|\/visit|utensils/)
    expect(LOOKS.flatMap(t => t.pages).filter(p => !PAGES[p.path])).toEqual([])
  })
  it('keeps the words of the look when it was made for them, or when nothing was said', () => {
    expect(saidIn(wished('home-services'))).toContain('What has been on your list the longest?')
    expect(saidIn(wished('salon', { about: '', services: [], place: '' }))).toContain('We listen first')
  })
})

it('puts their own words where the look tells who they are', () => {
  for (const key of ['home-services', 'real-estate', 'photographer']) expect(saidIn(wished(key)), key).toContain(WISH.about)
})

it('leads every button to a page, a section or a form that is there', () => {
  for (const { key } of TEMPLATES) for (const goal of ['call', 'book', 'quote', 'order', 'visit'] as SiteGoal[]) for (const about of [WISH.about, 'We photograph weddings.', '']) for (const calendar of [true, false]) {
    const made = wished(key, { goal, about }, { calendar }), paths = made.pages.map(p => p.path), where = `${key} ${goal} ${calendar} ${about}`
    expect(new Set(paths).size, where).toBe(paths.length)
    const pages = made.pages.map(p => ({ path: p.path, root: bodyOf([made.header, ...p.sections, made.footer].map(use => renderUse(use, parse)).join('')) }))
    for (const { path, root } of pages) {
      expect(root.querySelectorAll('h1').length, where).toBe(1)
      if (!calendar) expect(root.querySelector('[data-homou="booking"]'), where).toBeNull()
      for (const a of root.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href')!, [to, hash] = href.split('#')
        if (/^(tel|mailto):|^https:\/\/www\.(facebook|instagram|google)\.com\/$/.test(href) || (a.hasAttribute('data-fact')) || ['/privacy', '/terms'].includes(href)) continue
        const target = pages.find(p => p.path === (to || path))
        expect(target && (!hash || target.root.querySelector(`#${hash}`)), `${where} ${path}: ${href}`).toBeTruthy()
      }
    }
  }
})

const BAKERY: Partial<SiteWish> = { name: 'Butter Lane Bakery', about: 'We bake sourdough bread and birthday cakes. Everything is made by hand every morning, and we like to talk about flour.', services: ['Fresh bread', 'Cakes to order', 'Pastries'] }
const htmlOf = (use: SectionUse) => renderUse(use, parse), drawings = (html: string) => [...html.matchAll(/\/pic\/([\w-]+)\.svg/g)].map(m => m[1])

describe('a website without AI', () => {
  it('shows services without a text in a layout that needs none', () => {
    for (const { key } of LOOKS) for (const about of [WISH.about, BAKERY.about!, 'We are a small law office.', 'We take photos.', '']) {
      const uses = wished(key, { about }).pages.flatMap(p => p.sections)
      expect(uses.filter(u => /^services-(bento|rows|tabs|featured|numbers)$/.test(u.key)), key).toEqual([])
      const served = uses.map(u => u.key).filter(k => /^services-(icons|list)$/.test(k))
      expect(new Set(served).size, `${key} ${served.join(' ')}`).toBe(served.length)
    }
    expect(wished('home-services', { services: [] }).pages[0].sections.map(u => u.key)).toContain('services-bento')
  })
  it('says a sentence about the business once on a page', () => {
    for (const { key } of LOOKS) for (const more of [{}, BAKERY]) {
      const made = wished(key, more), about = more.about ?? WISH.about, sentences = about.split(/(?<=\.) /).map(t => t.replace(/\.$/, ''))
      for (const p of made.pages) { const text = said({ items: [made.header, ...p.sections, made.footer].map(u => u.fill ?? {}) }).join(' '); for (const one of sentences) expect(text.split(one).length - 1, `${key} ${p.path}: ${one}`).toBeLessThan(2) }
    }
    expect(said(wished('law').footer.fill)).toContain('Leaks, drain cleaning and water heaters in Austin, TX.')
  })
  it('shows no drawing twice on a page, and one that fits', () => {
    for (const { key } of LOOKS) for (const more of [{}, BAKERY, { about: 'We take photos of weddings.', services: ['Weddings', 'Portraits', 'Families', 'Events'] }, { about: 'Flowers', services: ['One', 'Two'] }, { about: '', services: [] }]) for (const p of wished(key, more).pages) {
      const all = drawings(p.sections.map(htmlOf).join(''))
      expect(all.filter((name, i) => all.indexOf(name) !== i), `${key} ${p.path} ${more.about ?? ''}`).toEqual([])
    }
  })
  it('calls the food page by its name, and shows the pages at the top on a computer', () => {
    expect(wished('restaurant', { about: 'A small restaurant', services: [] }).pages.map(p => p.name)).toEqual(['Home', 'Our menu', 'Visit'])
    for (const { header } of TEMPLATES) expect([...bodyOf(htmlOf(header)).querySelectorAll('nav[data-homou="menu"]')].filter(nav => !nav.closest('details')), header.key).toHaveLength(1)
  })
})

describe('the form', () => {
  const asked = (more: Partial<SiteWish>) => { const { template, content } = formOf({ ...WISH, ...more }); return [template, content.steps.flatMap(s => s.fields.map(f => f.id))] as const }, options = (more: Partial<SiteWish>) => formOf({ ...WISH, ...more }).content.steps.flatMap(s => s.fields).find(f => f.options)!.options!.map(o => o.label)
  it('asks what the trade needs to know', () => {
    expect(asked(BAKERY)).toEqual(['order', ['need', 'what', 'day', 'time', 'how', 'address', 'name', 'phone', 'email', 'note']])
    expect(asked({ about: 'A small restaurant with an open kitchen', goal: 'visit' })[0]).toBe('reservation')
    expect(asked({ about: 'We take photos of weddings', goal: 'quote' })[0]).toBe('booking-request')
    expect(asked({ about: 'We are a small law office', goal: 'quote', services: [] })).toEqual(['quote', ['details', 'when', 'budget', 'first_name', 'last_name', 'email', 'phone']])
    expect(asked({ goal: 'order', about: 'A flower shop' })[0]).toBe('order')
    expect(options({})).toEqual(WISH.services)
    expect(options(BAKERY)).toEqual(BAKERY.services)
  })
  it('is asked for in words that fit it, in every look', () => {
    for (const { key } of LOOKS) for (const more of [BAKERY, {}, { about: 'We take photos of weddings.' }, { about: 'A restaurant with a view', services: [] }]) for (const goal of ['call', 'book', 'quote', 'order', 'visit'] as SiteGoal[]) {
      const made = wished(key, { ...more, goal }, { calendar: false }), { template } = formOf({ ...WISH, ...more, goal }), words = made.pages.flatMap(p => p.sections).filter(u => /^form-/.test(u.key)).flatMap(u => [u.fill?.title, u.fill?.text]).join(' '), all = saidIn(made).join(' ')
      if (/when you are coming|how many you are|which day suits/i.test(words)) expect(['reservation', 'booking-request'], `${key} ${goal}: ${words}`).toContain(template)
      if (template !== 'reservation') expect(all, `${key} ${goal}`).not.toMatch(/reserve|table reservation/i)
    }
  })
  it('is made with the website, which keeps its trade and offers', () => {
    const { settings, pages } = startSite({ ...WISH, ...BAKERY, goal: 'order', template: 'restaurant' }), id = /data-homou="form" data-id="([^"]+)"/.exec(pages.map(p => p.html).join(''))![1], form = getForm(id)
    expect([settings.trade, settings.offers, form.name, form.content.steps[0].fields[0].options!.map(o => o.label)]).toEqual(['bakery', BAKERY.services, 'Order', BAKERY.services])
    expect(tradeNamed(settings.trade)!.offers).toEqual(offersFor(BAKERY.about!))
    const other = startSite({ ...WISH, ...BAKERY, services: ['Rolls', 'Pies'], goal: 'order', template: 'restaurant' })
    expect(other.pages.map(p => p.html).join('')).not.toContain(id)
  })
})

it('claims nothing that nobody confirmed', () => {
  const CLAIMS = /insur(ed|ance) on|\binsured|licen[sc]ed|certified|working day|same (person|day|team|morning)|\bfree\b(?! afternoon|\.|\?)|costs nothing|no obligation|owe us nothing|fixed price|price is fixed|in writing|guarantee|\b\d+ ?(am|pm|minutes?|hours?|years?|baths|bedrooms)\b|\bwithin (a|one|two)\b|award|excuses|our own team|for generations|every customer/i
  const texts = [...SECTIONS.map(s => [s.key, s.html]), ...TEMPLATES.flatMap(t => [t.header, t.footer, ...t.pages.flatMap(p => p.sections)].map(use => [`${t.key} ${use.key}`, renderUse(use, parse)])), ...Object.entries(PLAIN).map(([key, fill]) => [key, said(fill).join('<br>')])]
  for (const [key, html] of texts) for (const el of bodyOf(html).querySelectorAll('*')) if (!el.children.length) expect(CLAIMS.exec(el.textContent!)?.[0], `${key}: ${el.textContent!.trim()}`).toBeUndefined()
})

it('knows icons and pictures that exist', () => {
  for (const t of LOOKS) for (const about of [WISH.about, 'We bake bread.']) { const json = JSON.stringify(wished(t.key, { about })); expect([...json.matchAll(/"icon":"([^"]+)"/g)].map(m => m[1]).filter(name => !iconBody(name))).toEqual([]); expect([...json.matchAll(/\/pic\/([\w-]+)\.svg/g)].map(m => m[1]).filter(name => !PICTURES.includes(name))).toEqual([]) }
  const names = ['Emergency calls', 'Drain cleaning', 'Lighting', 'Heating repair', 'Air conditioning', 'Roof repair', 'Deep cleaning', 'Interior painting', 'Lawn care', 'Doors', 'Catering', 'Baths', 'Flooring', 'Moving', 'Haircuts', 'Facials', 'Coffee', 'Pastries', 'Weddings', 'Portraits', 'Gift cards', 'Yoga', 'Whitening', 'Check-ups', 'Families', 'Contracts', 'Divorce', 'Payroll', 'Rentals', 'Strategy', 'Workshops', 'Coaching', 'Events', 'Prints', 'Car wax', 'Dog walks', 'Software', 'Something else']
  expect(names.map(iconFor).filter(name => !iconBody(name))).toEqual([])
  expect(tradeOf('A flower shop on Main Street')).toBeNull()
  expect(tradeOf('An Italian restaurant with an open kitchen')!.template).toBe('restaurant')
})

describe('the details of the business in a text', () => {
  const words = (html: string, about = FACTS) => { const root = bodyOf(html), el = root.querySelector('[data-fact]')!, now = factText(el, about); fillFacts(root, about); return [now, el.textContent, el.getAttribute('href')] }
  it('take the place of an older value, and leave other words alone', () => {
    expect(words('<a data-fact="phone" href="tel:1">Call us</a>')).toEqual([null, 'Call us', 'tel:4155550123'])
    expect(words('<a data-fact="phone" href="">Call (212) 555-0100 now</a>')).toEqual(['Call (415) 555-0123 now', 'Call (415) 555-0123 now', 'tel:4155550123'])
    expect(words('<a data-fact="phone" href=""></a>').slice(0, 2)).toEqual([FACTS.phone, FACTS.phone])
    expect(words('<a data-fact="email" href="">Write to us</a>')).toEqual([null, 'Write to us', 'mailto:name@example.com'])
    expect(words('<a data-fact="address" href="">Find us</a>').slice(0, 2)).toEqual([null, 'Find us'])
    expect(words('<a data-fact="address" href="">9 Old Road, Reno</a>').slice(0, 2)).toEqual([FACTS.address, FACTS.address])
    expect(words('<span data-fact="address">Address</span>').slice(0, 2)).toEqual([FACTS.address, FACTS.address])
    expect(words('<span data-fact="name">Northside Home Care</span>').slice(0, 2)).toEqual([FACTS.name, FACTS.name])
    expect(words('<span data-fact="year">2019</span>').slice(0, 2)).toEqual(['2026', '2026'])
    expect(words('<a data-fact="phone" href="tel:1">(212) 555-0100</a>', { ...FACTS, phone: '' })).toEqual([null, '(212) 555-0100', 'tel:1'])
  })
  it('says "Your business" until there is a name, and never the name of the sample', () => {
    const nobody = { ...FACTS, name: '', legal: '' }
    expect(words('<span data-fact="name">Northside Home Care</span>', nobody)).toEqual(['Your business', 'Your business', null])
    expect(words('<span data-fact="legal">Northside Home Care LLC</span>', nobody)[1]).toBe('Your business')
    expect(words('<span data-fact="name">Your business</span>')[1]).toBe(FACTS.name)
  })
  it('are taken out with their row when there are none', () => {
    const root = bodyOf('<address><p><svg></svg><a data-fact="phone" href="tel:1">Call</a></p><p><span data-fact="address">x</span></p></address>')
    fillFacts(root, { ...FACTS, phone: '' }, { drop: true })
    expect(root.innerHTML).toBe(`<address><p><span data-fact="address">${FACTS.address}</span></p></address>`)
  })
})
