import { templateOf as formTemplate } from '../form-kit/templates.ts'
import type { FormContent, FormField } from '../forms.ts'
import type { Facts, Filling, SectionUse, SiteGoal, SiteTemplate, SiteWish } from '../sites.ts'
import { nameIn, pictureFor, standIn } from './fit.ts'
import { LABELS, PAGES, PICTURES_FOR_ANY, PLAIN, STAND_IN } from './plain.ts'
import { sectionOf } from './sections/index.ts'
import { templateOf } from './templates.ts'
import { tradeFor } from './trades.ts'

export type Link = { label: string; href: string }
export type WishGround = { facts: Pick<Facts, 'phone' | 'email' | 'address'>; calendar: boolean }
type Embed = 'form' | 'booking' | 'map'

export const GOALS: Record<SiteGoal, { want: string; label: string; form: [template: string, name: string]; holds: Embed | null }> = {
  call: { want: 'call', label: 'Call us', form: ['callback', 'Call me back'], holds: null }, book: { want: 'book a time in the calendar', label: 'Book a time', form: ['booking-request', 'Booking request'], holds: 'booking' },
  quote: { want: 'ask for a price', label: 'Get a quote', form: ['quote', 'Quote request'], holds: 'form' }, order: { want: 'place an order', label: 'Place an order', form: ['order', 'Order'], holds: 'form' },
  visit: { want: 'come by', label: 'Find us', form: ['contact', 'Contact'], holds: 'map' },
}
const SAYS: Record<string, { label: string; title: string; text: string }> = {
  callback: { label: 'Call me back', title: 'Shall we call you?', text: 'Leave your number, and tell us when it suits you.' }, contact: { label: 'Write to us', title: 'Write to us', text: 'A few lines are enough. We read every message.' },
  quote: { label: 'Get a quote', title: 'Tell us what you need', text: 'A few lines are enough. We look at it, and then you hear the price.' }, order: { label: 'Place an order', title: 'What would you like?', text: 'Tell us what, how much and for which day. We write back to confirm it.' },
  reservation: { label: 'Reserve a table', title: 'Tell us when you are coming', text: 'The day, the time and how many you are. We write back to confirm.' }, 'booking-request': { label: 'Ask for a time', title: 'Ask for a time', text: 'Tell us which day suits you. We write back to confirm it.' },
}
const WRITTEN_FOR: Record<string, string[]> = { 'home-services': ['quote', 'contact', 'callback'], 'real-estate': ['quote', 'contact', 'callback'], law: ['callback', 'contact'], restaurant: ['reservation'], photographer: ['booking-request'] }
const HANDS = ['home-services', 'real-estate'], NAMED: Record<string, string> = { ...Object.fromEntries(Object.values(GOALS).map(g => g.form)), reservation: 'Table reservation' }
export function formOf(wish: Pick<SiteWish, 'goal' | 'about' | 'services' | 'name'>): { template: string; name: string; content: FormContent } {
  const trade = tradeFor(wish), sells = trade?.key === 'bakery', { goal } = wish, services = wish.services.map(s => s.trim()).filter(Boolean)
  const template = goal === 'order' || sells || (trade?.key === 'food' && goal === 'quote') ? 'order' : trade?.key === 'food' ? 'reservation' : trade?.key === 'photo' && goal !== 'call' ? 'booking-request' : GOALS[goal].form[0], { content } = formTemplate(template)!
  const choices = services.length > 1 && services.map((label, i) => ({ id: `o${i + 1}`, label })), hands = !trade || HANDS.includes(trade.template)
  const tuned = (f: FormField): FormField[] => (template === 'quote' && !hands && ['photos', 'address'].includes(f.id)) || (f.id === 'need' && !choices && !hands) ? [] : (f.id === 'need' || (f.id === 'what' && f.options)) && choices ? [{ ...f, options: choices }] : template === 'order' && f.id === 'what' && choices ? [{ id: 'need', type: 'choices', label: f.label, required: true, options: choices, other: true }, { ...f, label: 'Which size, and how many?', placeholder: '' }] : [f]
  return { template, name: NAMED[template], content: { ...content, steps: content.steps.map(s => ({ ...s, fields: s.fields.flatMap(tuned) })) } }
}

export const firstSentences = (text: string, max: number) => { const out: string[] = []; for (const s of text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/)) { if (out.length && [...out, s].join(' ').length > max) break; out.push(s) } const all = out.join(' '); return all.length > max ? `${all.slice(0, max - 3).replace(/\s\S*$/, '')}...` : all }
const names = (text: string, place: string) => text.toLowerCase().includes(place.split(',')[0].trim().toLowerCase())
const isSomewhere = (place: string) => !!place && !/\b(online|remote|anywhere|everywhere|worldwide|nationwide)\b/i.test(place)
const nearTo = (text: string, place: string) => (isSomewhere(place) && !names(text, place) && !/\b(in|around|near|across|throughout) \p{Lu}/u.test(text) ? ` in ${place}` : '')
const IN_ENGLISH = /\b(we|our|the|and|for|your|with|of)\b/i
export function listed(services: string[], most: number) {
  const said = services.map(s => s.trim()).filter(Boolean), short = said.filter(s => !/ and /.test(s)), some = (short.length ? short : said.slice(0, 1)).slice(0, most).map((s, i) => (i && /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s))
  return [some.slice(0, -1).join(', '), ...some.slice(-1)].filter(Boolean).join(' and ')
}
export function headline({ about, services, place }: Pick<SiteWish, 'about' | 'services' | 'place'>): { title?: string; rest: string } {
  const [first = '', ...rest] = about.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/), near = /[?!]$/.test(first) || !IN_ENGLISH.test(first) ? '' : nearTo(first, place.trim())
  for (const more of [near, '']) if (first && first.length + more.length <= (more ? 60 : 75)) return { title: first.replace(/\.$/, '') + more, rest: rest.join(' ') }
  const joined = listed(services, 2)
  return { title: joined ? joined + nearTo(joined, place.trim()) : undefined, rest: about }
}

const ICONS: [find: RegExp, icon: string][] = [
  [/emergenc|urgent/, 'siren'], [/water heater|boiler/, 'heater'], [/drain/, 'shower-head'], [/leak|pipe|plumb|water|gutter/, 'droplets'], [/electric|wiring|outlet|panel|charger/, 'zap'], [/light/, 'lightbulb'], [/heat|furnace/, 'flame'], [/cool|air/, 'air-vent'], [/roof|siding/, 'house'], [/clean|wash|polish/, 'sparkles'], [/paint|wallpaper|color/, 'paint-roller'],
  [/garden|lawn|tree|hedge|mow|plant|yard|landscap/, 'trees'], [/window|door/, 'panels-top-left'], [/kitchen|dinner|lunch|brunch|menu|cater|food/, 'utensils'], [/bath/, 'bath'], [/floor|wall|cabinet|remodel|renovat|build/, 'hammer'], [/repair|fix|handyman|service/, 'wrench'], [/mov(e|ing)|haul|deliver|takeout/, 'truck'],
  [/cut|hair|beard|trim|barber/, 'scissors'], [/nail|(man|ped)icure|lash|brow|facial|skin|massage|wax|spa\b/, 'flower-2'], [/coffee|drink|tea\b/, 'coffee'], [/cake|pastr|bread|bak/, 'cake-slice'], [/wedding/, 'heart'], [/photo|portrait|video|film/, 'camera'], [/gift/, 'gift'],
  [/class|training|gym|strength|fitness|yoga/, 'dumbbell'], [/tooth|teeth|dent|whiten|filling|crown|aligner|brace/, 'smile'], [/check-?up|doctor|treatment|vaccin|visit|pain/, 'stethoscope'], [/child|baby|famil/, 'baby'], [/contract|will|estate|paper|account|bookkeep/, 'file-text'], [/law|legal|dispute|divorce/, 'scale'], [/tax|payroll|price|budget/, 'calculator'],
  [/home|house|propert|rent/, 'key-round'], [/plan|strateg/, 'map'], [/workshop|course|lesson|teach/, 'graduation-cap'], [/coach|consult|conversation|advice|call|talk/, 'message-circle'], [/event|part(y|ies)/, 'calendar'], [/print|album|design/, 'image'], [/car\b|auto|tire/, 'car'], [/pet|dog|cat\b/, 'paw-print'], [/web|software|computer/, 'monitor'],
]
export const iconFor = (title: string) => ICONS.find(([find]) => find.test(title.toLowerCase()))?.[1] ?? 'check'

const holds = (html: string, kind: Embed) => html.includes(`data-homou="${kind}"`), htmlOf = (use: SectionUse) => sectionOf(use.key)?.html ?? '', groupOf = (use: SectionUse) => sectionOf(use.key)?.group
export function whereTo(pages: { path: string; html: string }[], goal: SiteGoal, facts: WishGround['facts'], ask = GOALS[goal].label): (from: string) => Link {
  const { label, holds: wanted } = GOALS[goal], page = wanted && pages.find(p => holds(p.html, wanted)), other = wanted ? page ?? pages.find(p => holds(p.html, 'form')) : null
  if (!other) { const link = facts.phone || !facts.email ? { label: 'Call us', href: 'tel:' } : { label: 'Write to us', href: 'mailto:' }; return () => link }
  const kind = page ? wanted! : 'form', id = /^[^>]*\sid="([^"]+)"/.exec(other.html.split(/(?=<section\b)/).find(part => holds(part, kind)) ?? '')?.[1]
  return from => ({ label: page ? label : ask, href: other.path === '/' && id ? `${from === '/' ? '' : '/'}#${id}` : other.path })
}

const PRICED = ['services-prices', 'pricing-list'], SERVED = ['hero-services', ...PRICED], NUMBERED = /\b(two|three|four|five|six|seven|eight)\b/i
const WORDY = ['services-bento', 'services-rows', 'services-tabs', 'services-featured', 'services-numbers'], TITLES = ['services-icons', 'services-list']
export const forTitles = (key: string, there: Set<string>) => (WORDY.includes(key) ? TITLES.find(k => !there.has(k)) ?? TITLES[0] : key)
export function served(use: SectionUse, services: string[]): SectionUse {
  const fill = { ...use.fill }, before = fill.items!, priced = PRICED.includes(use.key)
  fill.items = services.map((title, i): Filling => { const like = before[i % before.length]; return { title, ...(like.image && { image: { src: '', alt: title } }), ...(like.button && { button: { ...like.button, label: 'Ask us about it' } }), ...((like.icon || use.key === 'services-icons') && { icon: iconFor(title) }), ...(priced && { price: '$00' }) } })
  if (fill.text && !priced) fill.text = 'Not sure which one you need? We help you choose.'
  if (NUMBERED.test(fill.title ?? '')) fill.title = 'What we do'
  return { ...use, fill }
}
function withWish(use: SectionUse, wish: SiteWish, isHome: boolean, isFirst: boolean): SectionUse {
  const group = groupOf(use), fill = { ...use.fill }, services = wish.services.map(s => s.trim()).filter(Boolean), place = wish.place.trim()
  if (isHome && isFirst && group === 'hero') {
    const { title, rest } = headline(wish), text = firstSentences(rest, 240), where = isSomewhere(place) && !names(`${title ?? ''} ${text}`, place)
    if (title) fill.title = title
    if (text || (title && wish.about.trim())) fill.text = [text || PLAIN.hero.text, where && !fill.eyebrow && `We work in ${place}.`].filter(Boolean).join(' ')
    if (fill.eyebrow) fill.eyebrow = place && !names(`${title ?? ''} ${text}`, place) ? place : undefined
  }
  if (use.key === 'about-facts' && place) fill.items = [{ title: 'Where we work', text: place }, ...(fill.items ?? []).filter(i => i.title !== 'Where we work')]
  return services.length && fill.items && (group === 'services' || SERVED.includes(use.key)) ? served({ ...use, fill }, services) : { ...use, fill }
}

const PICTURE = /"src":"\/_homou\/pic\/([\w-]+)\.svg","alt":"((?:[^"\\]|\\.)*)"/g
export const drawingsOf = (template: SiteTemplate) => [...new Map([...JSON.stringify(template.pages).matchAll(PICTURE)].map(m => [m[1], m[2]] as const))]
export function plainWords(was: Filling, now: Filling): Filling {
  const word = (slot: 'title' | 'text' | 'eyebrow' | 'note' | 'name' | 'role') => was[slot] && (now[slot] ?? (STAND_IN.test(was[slot]) ? was[slot] : undefined)), link = (l?: Link) => l && { ...l, label: LABELS[l.href] ?? l.label }
  return { top: was.top, image: was.image, price: was.price, icon: was.icon && (now.icon ?? 'check'), title: word('title'), text: word('text'), eyebrow: word('eyebrow'), note: word('note'), name: word('name'), role: word('role'), button: link(was.button), button2: link(was.button2), items: was.items?.slice(0, was.items[0]?.title ? now.items?.length : undefined).map((item, i) => plainWords(item, now.items?.[i % now.items.length] ?? {})) }
}
function forAnyTrade(template: SiteTemplate, wish: SiteWish, trade: string | undefined): SiteTemplate {
  const like = trade && templateOf(trade), ours = like ? drawingsOf(like) : PICTURES_FOR_ANY, theirs = drawingsOf(template).map(([name]) => name), icon = like ? like.header.fill?.icon : 'circle-dot'
  const { header, footer, pages } = JSON.parse(JSON.stringify({ header: template.header, footer: template.footer, pages: template.pages }).replace(PICTURE, (_, name: string) => { const [src, alt] = ours[theirs.indexOf(name) % ours.length] ?? ours[0]; return `"src":"/_homou/pic/${src}.svg","alt":"${alt}"` }).replace(/"href":"(\/[^"]*)"/g, (_, path: string) => `"href":"${PAGES[path]?.[0] ?? path}"`)) as Pick<SiteTemplate, 'header' | 'footer' | 'pages'>
  const plain = (use: SectionUse): SectionUse => ({ ...use, fill: plainWords(use.fill ?? {}, PLAIN[use.key] ?? PLAIN[groupOf(use)!] ?? {}) }), offers = listed(wish.services, 3)
  return {
    ...template, header: { ...plain(header), fill: { ...plain(header).fill, icon } }, footer: { ...plain(footer), fill: { ...plain(footer).fill, ...(footer.fill?.text && offers && { text: `${offers}${nearTo(offers, wish.place.trim())}.` }), icon: footer.fill?.icon && icon } },
    pages: pages.map(p => ({ ...p, path: PAGES[p.path]?.[0] ?? p.path, name: PAGES[p.path]?.[1] ?? p.name, sections: p.sections.map(plain) })),
  }
}

const ASK: Record<string, string> = { 'booking-side': 'form-side', 'booking-wide': 'form-middle', 'booking-picture': 'form-picture', 'hero-booking': 'hero-form' }
const askInstead = (use: SectionUse): SectionUse => (ASK[use.key] ? { ...use, key: ASK[use.key], fill: { ...use.fill, title: 'Ask for a time', text: 'Tell us which day suits you. We write back to confirm it.' } } : use)
const EXTRA: Record<string, Filling> = { 'contact-map': { title: 'Come and see us', items: [] }, 'booking-side': { title: 'Pick a time', text: 'Choose the day and the time that suit you.', items: [] }, 'form-side': { title: 'Tell us what you need', text: 'A few lines are enough. We get back to you.' } }

function seated(fill: Filling, used: Set<string>, liked: string[]): Filling {
  const seat = ({ src, alt }: { src: string; alt: string }) => { const name = nameIn(src); if (src && (!name || !used.has(name))) { if (name) used.add(name); return { src, alt } } return standIn(pictureFor(`${fill.title ?? ''} ${alt}`, used, liked)) }
  return { ...fill, ...(fill.image && { image: seat(fill.image) }), ...(fill.items && { items: fill.items.map(i => seated(i, used, liked)) }) }
}

export function wishedTemplate(template: SiteTemplate, wish: SiteWish, { facts, calendar }: WishGround): SiteTemplate {
  const trade = tradeFor(wish)?.template, isKnown = !!wish.about.trim() || wish.services.some(s => s.trim()), base = template.key !== 'blank' && isKnown && trade !== template.key ? forAnyTrade(template, wish, trade) : template
  const drafts = base.pages.map(p => ({ ...p, sections: p.sections.map(use => (calendar ? use : askInstead(use))) })), home = drafts.find(p => p.path === '/')!, all = () => drafts.flatMap(p => p.sections), has = (kind: Embed) => all().some(use => holds(htmlOf(use), kind)), wanted = GOALS[wish.goal].holds
  if (wanted && !has(wanted) && !(wanted === 'booking' && has('form')) && (wanted !== 'map' || facts.address)) { const key = wanted === 'map' ? 'contact-map' : wanted === 'booking' && calendar ? 'booking-side' : 'form-side'; home.sections.push({ key, fill: EXTRA[key] }) }
  const form = formOf(wish).template, says = SAYS[form], fits = base === template && !!WRITTEN_FOR[template.key]?.includes(form), theirs = new Set(base.pages.flatMap(p => p.sections)), asks = drafts.filter(p => p.sections.some(use => holds(htmlOf(use), 'form'))).map(p => p.path)
  const go = whereTo(drafts.map(p => ({ path: p.path, html: p.sections.map(htmlOf).join('') })), wish.goal, facts, says.label), offers = wish.services.some(s => s.trim()), there = new Set(all().map(use => use.key)), more = drafts.find(p => p.path !== '/' && p.sections.some(use => /^(services|pricing)$/.test(groupOf(use) ?? '')))
  const about = wish.about.trim().length > 60 && drafts.flatMap(p => (p.path === '/' ? [] : p.sections)).find(use => groupOf(use) === 'about' && use.fill?.text), liked = trade ? drawingsOf(templateOf(trade)!).map(([name]) => name) : []
  const aim = (use: SectionUse, from: string): SectionUse => { if (!use.fill?.button) return use; const button = go(from), { button2 } = use.fill; return { ...use, fill: { ...use.fill, button, ...(button2?.href === button.href && { button2: undefined }) } } }
  const written = (was: SectionUse, from: string, isFirst: boolean): SectionUse => {
    let use = was
    if (offers && WORDY.includes(was.key)) { const key = forTitles(was.key, there); there.add(key); use = { ...was, key, fill: { ...was.fill, button: from === '/' && more ? { label: LABELS[more.path] ?? 'See more', href: more.path } : go(from) } } }
    const group = groupOf(use), made = withWish(use, wish, from === '/', isFirst), { fill = {} } = made
    if (was === about) fill.text = firstSentences(wish.about, 900)
    if (group === 'form' && !(fits && theirs.has(was))) Object.assign(fill, { title: says.title, text: says.text })
    if (!fits && group !== 'faq' && fill.button && asks.includes(fill.button.href)) fill.button = { ...fill.button, label: says.label }
    if (base !== template && fill.items) fill.items = fill.items.map(i => (i.button && asks.includes(i.button.href) && i.button.label === LABELS[i.button.href] ? { ...i, button: { ...i.button, label: says.label } } : i))
    return ['hero', 'cta'].includes(group ?? '') ? aim(made, from) : made
  }
  return {
    ...base, header: aim(base.header, ''), footer: aim(base.footer, ''),
    pages: drafts.map(p => { const used = new Set(p.sections.some(use => use.key === 'about-story') ? ['paper'] : []); return { ...p, sections: p.sections.map((use, i) => { const made = written(use, p.path, !i); return { ...made, fill: seated(made.fill ?? {}, used, liked) } }) } }),
  }
}
