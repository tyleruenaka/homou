import { PICTURES } from '../../shared/site-kit/pictures.ts'
import { INSIDE } from '../../shared/site-kit/markup.ts'
import { read } from '../../shared/site-kit/pour.ts'
import { SECTIONS, sectionOf } from '../../shared/site-kit/sections/index.ts'
import { BUTTON, BUTTON2, H2, LEAD, LINK } from '../../shared/site-kit/sections/pieces.ts'
import { TEMPLATES } from '../../shared/site-kit/templates.ts'
import { FONT_PAIRS, FONTS, PALETTES } from '../../shared/site-kit/theme.ts'
import type { Filling, SectionInfo, SiteView } from '../../shared/sites.ts'
import { getAccount } from '../lib/settings.ts'
import { listCalendars } from './calendars.ts'
import { listForms } from './forms.ts'
import { bodyOf, parse } from './site-html.ts'
import { library } from './sites.ts'

const about = (t: string) => Math.max(10, Math.round(t.length / 10) * 10), WORDS = ['eyebrow', 'title', 'text', 'price', 'note', 'name', 'role'] as const, THINGS = ['button', 'button2', 'image', 'icon'] as const
const slotsIn = (fills: Filling[]) => [...WORDS.flatMap(k => { const all = fills.flatMap(f => f[k] ?? []); return all.length ? [`${k} ${about(all.reduce((a, b) => (a.length > b.length ? a : b)))}`] : [] }), ...THINGS.filter(k => fills.some(f => f[k]))].join(', ')
export const fillOf = (s: SectionInfo): Filling => read(parse(s.html))
const embedIn = (html: string) => /data-homou="(form|booking|map|video)"/.exec(html)?.[1]
export const hasEmbed = (key: string, kind: 'form' | 'booking' | 'map' | 'video') => { const s = sectionOf(key); return !!s && embedIn(s.html) === kind }
function lineOf(s: SectionInfo) {
  const { items, ...fill } = fillOf(s), inner = items?.find(i => i.items?.length)?.items, embed = embedIn(s.html)
  return `${s.key} (${s.name.toLowerCase()}, ${/data-look="(\w+)"/.exec(s.html)![1]}): ${[slotsIn([fill]), items?.length && `${items.length} items with ${slotsIn(items)}${inner ? `, ${inner.length} points` : ''}`, embed && `holds a ${embed}`].filter(Boolean).join('; ')}`
}
let list = ''
export const sectionList = () => (list ||= [...Map.groupBy(SECTIONS, s => s.group)].map(([group, all]) => `${group}\n${all.map(s => `- ${lineOf(s)}`).join('\n')}`).join('\n'))
export const themeList = () => `Palettes: ${PALETTES.map(p => `${p.key} (brand ${p.colors.brand}, accent ${p.colors.accent}, on ${p.colors.paper})`).join(', ')}\nFont pairs, title and text: ${FONT_PAIRS.map(f => `${f.key} (${f.heading}, ${f.body})`).join(', ')}\nSingle fonts: ${FONTS.map(f => f.key).join(', ')}`
export const templateList = () => TEMPLATES.map(t => `- ${t.key}: ${t.name}. ${t.description} Pages: ${t.pages.map(p => `${p.path} with ${p.sections.map(s => s.key).join(', ')}`).join('; ')}`).join('\n')

const SHOWS: Record<string, string> = { window: 'sunlit window and a vase', paper: 'layered waves, goes with anything', still: 'bottle and a bowl of fruit', tools: 'tools on a wall', storefront: 'shop with an awning', table: 'set table from above', arch: 'soft arches', kitchen: 'sink and shelves', chair: 'armchair and lamp', street: 'row of town houses', leaves: 'dense leaves', roof: 'shingles and a chimney', coffee: 'cup from above', mirror: 'bathroom shelf', weights: 'gym', columns: 'front of a courthouse', desk: 'laptop, notes and charts', stones: 'stacked in calm water', sea: 'sailing boat at sunset', drape: 'folds of fabric', city: 'skyline', door: 'front door', garden: 'path and a fence', frames: 'pictures on a wall' }
export const pictureList = () => PICTURES.map(p => (SHOWS[p] ? `${p} (${SHOWS[p]})` : p)).join(', ')
const HOUSE = `<h2 data-slot="title" class="${H2} max-w-3xl">, <p data-slot="text" class="mt-5 ${LEAD} max-w-xl">, <a data-slot="button" href="/contact" class="${BUTTON}">, a second button "${BUTTON2}", a link in a text "${LINK}"`
export const PAGE_RULES = `A page is HTML with Tailwind classes: a list of <section data-section="own" data-look="plain" class="section-space"><div class="wrap">...</div></section>. The top and the bottom of the website are kept apart from it, so never write a header or a footer into a page.
- Colors only by what they mean: bg-background text-foreground bg-muted text-muted-foreground bg-card border-border bg-primary text-primary-foreground bg-accent text-accent-foreground, also as text-primary, border-primary, fill-accent, bg-primary/10 and the like. Never bg-white, text-black or bg-blue-600.
- data-look on a section sets its background and changes what those colors stand for, so everything in it works in all four: plain, soft (tinted), brand (filled with the main color, where bg-primary turns light) and dark. Never color a section by hand. Let the looks take turns, and use brand and dark once or twice on a page.
- Room above and below: section-space, section-space-sm or section-space-lg. Width: wrap (80rem) or wrap-narrow (48rem). Corners: rounded-lg, rounded-xl, rounded-2xl. The theme decides how big they are.
- Titles are h1 (once, in the first section), h2 and h3. They get the font, weight and spacing of titles by themselves, anything else gets the font with font-heading.
- So that it fits the ready-made sections: ${HOUSE}. An h1 goes from text-4xl up to lg:text-6xl or lg:text-7xl.
- Any other class of Tailwind 4 works, also with a value of your own such as grid-cols-[2fr_3fr], and before:, group-hover:, open:, has-checked: and motion-safe:.
- Phones first, then sm: md: lg:. Nothing may stick out sideways at 390 pixels, and what can be tapped is at least size-11 or py-3. A row to swipe is flex snap-x overflow-x-auto -mx-5 px-5 scroll-px-5.
- No style attributes, no <style>, no <script>. Questions open and close with <details name="faq"><summary>. Tabs and choices work with radio buttons and has-checked: or peer-checked:.
- Slots let the editor and other layouts take over the content: data-slot="eyebrow|title|text|button|button2|image|icon|price|note|name|role" on the element itself, and data-slot="items" on a list whose children are data-slot="item" with slots of their own.
- Icons: <svg data-icon="phone" class="size-5"></svg> without anything inside. The names are those of Lucide, and social:facebook, social:instagram, social:x, social:linkedin, social:youtube, social:tiktok, social:google, social:yelp, social:whatsapp.
- Details of the business stay right by themselves: <a data-fact="phone" href="tel:">, <a data-fact="email" href="mailto:">, <span data-fact="address|name|legal|year">.
- Filled in when the page is shown, so leave them empty: <div data-homou="form" data-id="FORM_ID">, <div data-homou="booking" data-id="CALENDAR_SLUG">, <nav data-homou="menu">, <div data-homou="map" data-address="">, <div data-homou="video" data-url="">, <div data-homou="privacy">, <div data-homou="terms">.
- Links: /about for a page, #some-id for a section with that id, /about#some-id from another page (ready-made sections with a form or contact details have the id contact, with a calendar book), #form-FORM_ID opens the form in a window, #chat opens the chat, tel:, mailto:, https:.
- Pictures that are missing: <img data-stand-in src="/_homou/pic/NAME.svg" alt="What a photo there should show" loading="lazy" class="aspect-[4/3] w-full rounded-2xl object-cover">. They are drawings in the colors of the website until the owner puts photos there. NAME is one of ${pictureList()}.
- One main button per section, and it says what happens. Short titles that say something only this business could say. No filler, no slogans.`
export const WAY = `How to make a website that looks like the work of a good designer:
1. Get to know the business: what it does, for whom, where, how it talks, and what visitors should do in the end. Ask the owner for what is missing, above all prices, real reviews, opening hours and photos, or leave it out. A price nobody told you is written $00, and the check before it goes online finds it.
2. create_site with the template that comes closest, then change_site_look with colors and fonts that fit this business and not every other one.
3. Plan before you write. Two to five pages, with five to eight sections on the home page and two to four on the others. Each section answers one question a visitor has, and every page ends with one way to get in touch.
4. Write page after page. Ready-made sections with add_site_section fit every phone, and the owner can change their layout with a click. Where this business has something only it can show, build that section yourself with html: at least one on the home page. A whole page of your own goes in with write_site_page. Nothing of the template stays with the words of the template.
5. The top and the bottom: add_site_section with page "header" and a header- key, or with "footer". Your own are one <header data-part="header" data-look="plain"> and one <footer data-part="footer" data-look="dark">. <nav data-homou="menu" data-link-class="..."> fills itself with links to all pages, and data-button-class turns the last one into a button. For phones the header has <details data-menu class="md:hidden"> with a <summary> and such a nav in it. get_site_guide with section "header-line" shows one.
6. Forms: build_form with the questions this business needs, then a section that holds it, with embed.
7. At the end get_site says what is still in the way. Tell the owner what you left open and what you assumed.`
export const CODE_RULES = `When classes are not enough, a page may hold more than the rules above allow. Do this for something special, not for an ordinary section:
- <style> in the page, or a file such as /styles.css with change_site_file and <link rel="stylesheet" href="/styles.css"> in the page. The theme is there as var(--site-primary), --site-primary-foreground, --site-accent, --site-background, --site-foreground, --site-muted, --site-muted-foreground, --site-card, --site-border, --site-radius, --site-font-heading and --site-font-body, and follows data-look. Use those and no colors of your own.
- Your own drawings as <svg viewBox="..."> with fill-primary, stroke-accent and the like, aria-hidden="true" when they only decorate.
- Movement in CSS: @keyframes, transitions, animation-timeline: view() for what comes in while scrolling. Always inside @media (prefers-reduced-motion: no-preference), short, and everything can be read without it.
- JavaScript is a file such as /calculator.js, made with change_site_file, and <script src="/calculator.js" defer></script> in the page. The owner says yes to it first. The page makes sense without it, and nothing is loaded from other websites.
- What people type in only reaches the owner through a form made with build_form, never through a <form> of your own.`
export const DESIGN_RULES = `What makes it look designed and not generated:
- Every section has one job and one thing that is clearly the biggest: a title, a picture, a number, a quote. Make the difference in size bold.
- Give the page a rhythm. Neighbors differ in shape: a picture to the edge, then a list with lines, then a panel in color. Three equal cards with an icon on top may stand on a page once.
- Text stands on the left and lines are at most about 65 characters long. Centered text is for a few words.
- Few boxes. Space, a thin line (border-t border-border) and size keep things apart better than a frame around everything. A line that is part of a drawing is stronger: border-foreground/30.
- One color carries the page and accent marks one or two things. No gradients, no glow, no emoji.
- A detail that belongs to this business makes it theirs: its area as a list of towns, its day as a timeline, its menu as a menu.`
export const TRUTH = 'Never make up reviews, people, numbers, prices, opening hours, licenses, insurance, years, awards, guarantees or partners. How somebody works, what is included and how long it takes are facts too. What nobody told you stays out, or a stand-in says what to put there, such as "Add a real review from a customer".'

const FLAT = (t: string) => t.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
const NUMBER = /\d+(?:[.,:]\d+)*/g, sentences = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).filter(Boolean)
const CLAIMS = [/\blicen[sc]ed?\b/, /\b(?:insured|insurance)\b/, /\bbonded\b/, /\b(?:board.)?certified\b/, /\baccredited\b/, /\baward/, /\b(?:number one|no\. 1|# ?1|top.rated|best.rated|five.star)\b/, /\b(?:years|decades) (?:of|in|on) /, /\bfor (?:over |more than |almost |nearly )?(?:\w+ )?(?:decades|generations)\b/, /\b(?:guarantee|warrant(?:y|ies)|money.back)/, /\b(?:hundreds|thousands|dozens) of /, /\bfamily.(?:owned|run)\b/]
export type Known = { text: string; numbers: Set<string> }
export function knownFrom(...texts: string[]): Known {
  const text = FLAT(texts.filter(Boolean).join('\n'))
  return { text, numbers: new Set([...text.match(NUMBER) ?? [], '00', '911', ...Array.from({ length: 9 }, (_, i) => `0${i + 1}`), String(new Date().getFullYear())].map(n => n.replace(/,/g, ''))) }
}
export function inventedIn(text: string, known: Known): string[] {
  const flat = FLAT(text), numbers = (flat.match(NUMBER) ?? []).filter(n => !known.numbers.has(n.replace(/,/g, '')))
  return [...new Set([...numbers, ...CLAIMS.flatMap(c => { const said = c.exec(flat)?.[0].trim(); return said && !c.test(known.text) ? [said] : [] })])]
}
export const onlyTrue = (text: string, known: Known) => (inventedIn(text, known).length ? sentences(text).filter(s => !inventedIn(s, known).length).join(' ').trim() : text)
export const isGiven = (text: string, known: Known) => { const flat = FLAT(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return flat.length > 1 && ` ${known.text.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${flat} `) }

const counted = (root: Element) => { const all = new Set([...root.querySelectorAll('*')].filter(el => !el.children.length).flatMap(el => /^[^\d]{0,12}(\d{1,2})[.:)]?$/.exec(el.textContent!.trim())?.[1] ?? [])), out: string[] = []; while (all.has(String(out.length + 1))) out.push(String(out.length + 1)); return out.length > 1 ? out : [] }

export type Ground = { paths: Set<string>; files: Set<string>; embeds: Set<string>; known: Known }
export const groundOf = (site: Pick<SiteView, 'pages' | 'files' | 'settings' | 'facts' | 'header' | 'footer'>, ...more: string[]): Ground => ({
  paths: new Set([...site.pages.map(p => p.path), ...site.settings.redirects.map(r => r.from), ...site.files.map(f => f.path)]), files: new Set(site.files.map(f => f.path)), embeds: new Set([...listForms().map(f => `form ${f.id}`), ...listCalendars().map(c => `booking ${c.slug}`)]),
  known: knownFrom(...Object.values(site.facts), getAccount().aboutBusiness, ...[site.header, site.footer, ...site.pages.map(p => p.html)].map(html => bodyOf(html).textContent!), ...more),
})
const OWN_COLOR = /(?:^|:)(?:bg|text|border(?:-[trblxy])?|from|via|to|ring|fill|stroke|decoration|outline|divide)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|white|black)(?:\/|$)/
const CODE = 'script,style,iframe,object,embed,link,meta,base,frame'
const every = (root: Element, selector: string) => [...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector)]
const RUNS = new RegExp(String.raw`<(?:[\w-]+:)?(?:script(?=[\s/>]|$)${INSIDE}>?[\s\S]*?(?:</(?:[\w-]+:)?script|$)|(?:iframe|frame|frameset|object|embed|applet|base|meta)(?=[\s/>]|$)${INSIDE}>?)|[\s"'/]on[a-z]+\s*=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|<title(?=[\s/>])[^<>]*>[^<]*&[^<]*|<!entity\b|<\?xml-stylesheet\b`, 'gi')
const LINKS = /[=;][\x00-\x20"']*(?:javascript|vbscript):[^"'>]*/gi, SENDS = /(?<![-\w])(?:form)?action\s*=[\x00-\x20"']*(?:[a-z][a-z\d+.\t\n\r-]*:|[/\\][\t\n\r]*[/\\])[^"'>]*/gi
const SIGNS: Record<string, string> = { colon: ':', Tab: '\t', NewLine: '\n', sol: '/', bsol: '\\' }
const decoded = (html: string) => html.replace(/&(?:#x([\da-f]+)|#(\d+)|(colon|Tab|NewLine|sol|bsol));?/gi, (_, hex?: string, dec?: string, name?: string) => (name ? SIGNS[name] ?? '' : String.fromCodePoint(Math.min(hex ? parseInt(hex, 16) : Number(dec), 0x10ffff))))
export const codeIn = (html: string): string[] => { const plain = decoded(html); return ([[html, RUNS], [plain.replace(/[\t\n\r]/g, ''), LINKS], [plain, SENDS]] as const).flatMap(([text, find]) => text.match(find) ?? []) }
function fresh(now: string[], was: string[]): string[] {
  const left = new Map<string, number>()
  for (const v of was) left.set(v, (left.get(v) ?? 0) + 1)
  return [...new Set(now.filter(v => { const n = left.get(v) ?? 0; left.set(v, n - 1); return n < 1 }))]
}
export const newCode = (now: string, was: string) => fresh(codeIn(now), codeIn(was))
export const embedsIn = (root: Element) => every(root, '[data-homou]:not([data-homou=menu])').map(el => `${el.getAttribute('data-homou')} ${el.getAttribute('data-id') ?? ''}`.trim())
export function faultsIn(after: Element[], before: Element[], g: Ground): { bad: string[]; look: string[] } {
  const bad: string[] = [], look: string[] = [], all = (fn: (el: Element) => string[]) => [after.flatMap(fn), before.flatMap(fn)], more = (fn: (el: Element) => string[]) => { const [now, was] = all(fn); return fresh(now, was) }, less = (fn: (el: Element) => string[]) => { const [now, was] = all(fn).map(l => new Set(l)); return [...was].filter(v => !now.has(v)) }
  for (const tag of more(el => every(el, CODE).map(x => x.nodeName.toLowerCase()))) bad.push(`There is a <${tag}> in it. Leave it out.`)
  for (const code of more(el => codeIn(el.outerHTML))) if (!code.startsWith('<')) bad.push(`${code.slice(0, 80).trim()} would run code, or send what people type somewhere else. Leave it out.`)
  if (more(el => every(el, 'header[data-part],footer[data-part]').map(x => x.nodeName)).length) bad.push('The top and the bottom of the website do not belong in here.')
  const kept = embedsIn, was = new Set(before.flatMap(kept))
  for (const one of more(kept)) if (/^(form|booking) ./.test(one) && !was.has(one) && !g.embeds.has(one)) look.push(`There is no ${one.replace(' ', ' with the data-id ')}. Keep the ids as they were.`)
  for (const one of less(kept)) look.push(`The ${one.split(' ')[0]} is gone. Keep <div data-homou="${one.split(' ')[0]}" data-id="${one.split(' ')[1] ?? ''}"></div> unless it should go.`)
  for (const one of less(el => every(el, '[data-fact]').map(x => x.getAttribute('data-fact')!))) look.push(`data-fact="${one}" is gone. Keep it, so the detail stays right.`)
  if (more(el => every(el, '[style]').map(x => x.getAttribute('style')!)).length) look.push('There are style attributes. Use Tailwind classes.')
  const colors = more(el => every(el, '[class]').flatMap(x => (x.getAttribute('class') ?? '').split(/\s+/).filter(c => OWN_COLOR.test(c))))
  if (colors.length) look.push(`Use the colors of the theme and not ${colors.slice(0, 4).join(', ')}.`)
  const ids = new Set(after.flatMap(el => every(el, '[id]').map(x => x.id)))
  for (const href of more(el => every(el, 'a[href]').map(a => a.getAttribute('href')!))) {
    const path = /^\/(?!\/|_homou\/)[^?#]*/.exec(href)?.[0].replace(/(.)\/$/, '$1')
    if (path && !g.paths.has(path)) look.push(`There is no page at ${path}. The pages are ${[...g.paths].filter(p => !/\.\w+$/.test(p)).join(', ')}.`)
    else if (!path && !/^(#|\/|tel:|mailto:|sms:|https?:\/\/)/.test(href)) look.push(`"${href}" is not a link that works.`)
    else if (/^https?:/.test(href) && !g.known.text.includes(FLAT(href)) && !g.known.text.includes(FLAT(new URL(href).hostname))) look.push(`Nobody gave you the link ${href}. Leave it out.`)
    else if (/^#(?!form-|chat$|main$)./.test(href) && before.length && !ids.has(href.slice(1)) && !before.some(b => b.outerHTML.includes(href))) look.push(`There is nothing with the id ${href.slice(1)} here.`)
  }
  const known = { ...g.known, numbers: new Set([...g.known.numbers, ...after.flatMap(counted)]) }
  for (const text of more(el => sentences((el.textContent ?? '').replace(/\s+/g, ' ')))) { const made = inventedIn(text, known); if (made.length) look.push(`Nobody told you "${made.join('", "')}". Leave it out or keep what was there.`) }
  return { bad, look: [...new Set(look)].slice(0, 12) }
}
export function mend(root: Element, g: Ground) {
  for (const img of every(root, 'img')) {
    const src = img.getAttribute('src') ?? '', name = /^\/_homou\/pic\/([\w-]+)\.svg$/.exec(src)?.[1]
    if (name ? !PICTURES.includes(name) : src.startsWith('/') ? !g.files.has(src) : !/^(https:|data:image\/)/.test(src)) img.setAttribute('src', `/_homou/pic/${PICTURES[0]}.svg`)
    if (/^\/_homou\/pic\//.test(img.getAttribute('src')!)) img.setAttribute('data-stand-in', '')
    if (!img.hasAttribute('alt')) img.setAttribute('alt', '')
  }
}
export const sectionHtml = (key: string) => library().sections.find(s => s.key === key)?.html
