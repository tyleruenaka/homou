import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { PICTURES } from '../../shared/site-kit/pictures.ts'
import { renderUse } from '../../shared/site-kit/pour.ts'
import { SECTIONS, sectionOf } from '../../shared/site-kit/sections/index.ts'
import { templateOf } from '../../shared/site-kit/templates.ts'
import { FONT_PAIRS, fontOf, PALETTES } from '../../shared/site-kit/theme.ts'
import { tradeFor } from '../../shared/site-kit/trades.ts'
import { firstSentences, formOf, GOALS, whereTo, wishedTemplate, type Link } from '../../shared/site-kit/wish.ts'
import type { FormContent } from '../../shared/forms.ts'
import { slug } from '../../shared/slug.ts'
import { DEFAULT_PAGE_SETTINGS, type Filling, type SectionInfo, type SectionUse, type SiteGoal, type SiteTheme, type SiteView, type SiteWish } from '../../shared/sites.ts'
import { askJson, askText, claudeReady } from '../ai/client.ts'
import { fence, inline } from '../ai/voice.ts'
import { AppError } from '../lib/errors.ts'
import { getAccount, setAccount } from '../lib/settings.ts'
import { getWeb, sameSite, takeApart, whyNot } from '../providers/web.ts'
import { bookingOf, listCalendars } from './calendars.ts'
import { closestIcon } from './site-assets.ts'
import { planForm } from './form-writer.ts'
import { getForm, listForms, makeForm, updateForm } from './forms.ts'
import { knowledgeFor } from './knowledge.ts'
import { compactHtml, fillFacts, parse, takeOut, tidyHtml } from './site-build.ts'
import { DESIGN_RULES, faultsIn, fillOf, groundOf, hasEmbed, inventedIn, isGiven, knownFrom, mend, onlyTrue, PAGE_RULES, pictureList, sectionList, themeList, TRUTH, type Known } from './site-guide.ts'
import { bodyOf } from './site-html.ts'
import { contentOf, createSite, facts, getSite, ownName, putContent, siteOf } from './sites.ts'

export { writeForm } from './form-writer.ts'

const LEGAL = ['/privacy', '/terms'], clean = (t: string) => t.replace(/\s*—\s*/g, ', ').replace(/\*\*(.+?)\*\*/g, '$1').trim()
const slugOf = (t: string) => t.split('/').map(part => slug(part)).filter(Boolean).join('/')
const calendarFor = (goal: SiteGoal) => { const all = listCalendars().filter(c => c.active); return all.find(c => bookingOf(c).on) ?? (goal === 'book' ? all[0] : undefined) }

function wishedForm(wish: SiteWish): string {
  const { template, name, content } = formOf(wish), choices = (c: FormContent) => JSON.stringify(c.steps.flatMap(s => s.fields.flatMap(f => f.options?.map(o => o.label) ?? []))), there = listForms().find(f => f.kind === 'form' && f.name.replace(/ \d+$/, '') === name && choices(getForm(f.id).content) === choices(content))
  if (there) return there.id
  const made = makeForm({ kind: 'form', template, name })
  updateForm(made.id, { content: { ...made.content, steps: content.steps } })
  return made.id
}

function connectEmbeds(roots: Element[], wish: SiteWish) {
  const calendar = calendarFor(wish.goal), there = new Set([...listForms().map(f => f.id), ...listCalendars().map(c => c.slug)])
  for (const el of roots.flatMap(r => [...r.querySelectorAll('[data-homou="form"],[data-homou="booking"]')])) {
    if (there.has(el.getAttribute('data-id') ?? '')) continue
    if (el.getAttribute('data-homou') === 'booking' && calendar) { el.setAttribute('data-id', calendar.slug); continue }
    el.setAttribute('data-homou', 'form')
    el.setAttribute('data-id', wishedForm(wish))
  }
}
const SOCIAL = /^(?:www\.|m\.)?(facebook|instagram|x|twitter|linkedin|youtube|tiktok|yelp|google|nextdoor|pinterest|threads)\.(?:com|net)$/
function ownSocials(root: Element, theirs: string[]) {
  for (const a of root.querySelectorAll('a[href^="https://"]')) {
    const { hostname, pathname } = new URL(a.getAttribute('href')!), which = SOCIAL.exec(hostname)?.[1], real = which && theirs.find(l => SOCIAL.exec(new URL(l).hostname)?.[1] === which)
    if (which && pathname === '/') { if (real) a.setAttribute('href', real); else takeOut(a) }
  }
}

export function startSite(wish: SiteWish): SiteView {
  const name = wish.name.trim()
  if (name && !getAccount().businessName) setAccount({ businessName: name })
  if (wish.about.trim() && !getAccount().aboutBusiness && name === getAccount().businessName) setAccount({ aboutBusiness: wish.about.trim() })
  const template = wishedTemplate(templateOf(wish.template) ?? templateOf('blank')!, wish, { facts: facts(), calendar: !!calendarFor(wish.goal) })
  const site = createSite({ name: name || undefined, theme: wish.theme }, { template, name, form: () => wishedForm(wish), description: firstSentences(wish.about, 155) }), content = contentOf(site.id), footer = bodyOf(content.footer)
  ownSocials(footer, [])
  putContent(site.id, { ...content, footer: footer.innerHTML, settings: { ...content.settings, trade: tradeFor(wish)?.key ?? '', offers: wish.services.map(s => s.trim()).filter(Boolean) } })
  return getSite(site.id)
}

const TELLS = /about|service|pric|product|what.we.do|menu|team|contact|faq|review|testimonial|work|project/i
async function theirSite(address: string): Promise<{ words: string; problem: string; socials: string[] }> {
  const socials: string[] = []
  if (!address.trim()) return { words: '', problem: '', socials }
  try {
    const first = await getWeb(address), why = whyNot(first) ?? (/html|^$/.test(first.type) ? null : 'This address is a file and not a page')
    if (why) return { words: '', problem: why, socials }
    const front = await takeApart({ what: 'site', data: first.body, type: first.type, url: first.url.href })
    socials.push(...front.links.map(l => l.url).filter(url => { const { hostname, pathname } = new URL(url); return SOCIAL.test(hostname) && pathname.length > 1 && !/^\/(sharer|share|intent|maps|search)\b/.test(pathname) }))
    const more = [...new Set(front.links.filter(l => /^https?:/.test(l.url) && sameSite(new URL(l.url), first.url) && TELLS.test(l.text + new URL(l.url).pathname)).map(l => l.url.split('#')[0]))].filter(u => u !== first.url.href).slice(0, 6)
    const rest = await Promise.all(more.map(url => getWeb(url, {}, AbortSignal.timeout(10_000)).then(async r => (r.status === 200 && /html/.test(r.type) ? { path: r.url.pathname, text: (await takeApart({ what: 'site', data: r.body, type: r.type, url: r.url.href })).text } : null)).catch(() => null)))
    if (front.text.length < 80 && !rest.some(p => p?.text)) return { words: '', problem: 'There is hardly any text on it that can be read', socials }
    return { words: [fence('Their website now, the first page', [front.title, front.description, front.text].filter(Boolean).join('\n'), 8_000), ...rest.flatMap(p => (p?.text ? [fence(`Their website now, ${p.path}`, p.text, 5_000)] : []))].join('\n'), problem: '', socials }
  } catch (err) { if (err instanceof AppError) return { words: '', problem: err.message, socials }; throw err }
}

const keysOf = (...groups: string[]) => SECTIONS.filter(s => groups.includes(s.group)).map(s => s.key) as [string, ...string[]]
const INSIDE = SECTIONS.filter(s => s.group !== 'header' && s.group !== 'footer').map(s => s.key), OWN = 'own'
const planShape = z.object({
  title: z.string().describe('For Google and the tab of the browser, up to 60 characters'), description: z.string().describe('For Google, up to 155 characters'), language: z.string().describe('Code of the language it is written in, such as en or es'),
  voice: z.string().describe('How this website speaks, in one sentence'),
  palette: z.enum(PALETTES.map(p => p.key) as [string, ...string[]]), fonts: z.enum(FONT_PAIRS.map(f => f.key) as [string, ...string[]]), corners: z.enum(['sharp', 'soft', 'round']), spacing: z.enum(['snug', 'normal', 'airy']),
  header: z.enum(keysOf('header')), footer: z.enum(keysOf('footer')), icon: z.string().describe('Name of a Lucide icon that stands in for the logo'), footerTitle: z.string().describe('Blank when the footer has no title'), footerText: z.string().describe('One sentence for the bottom'),
  action: z.string().describe('What the main button at the top and the bottom says, two to four words'), form: z.string().describe('What the form should ask, in one or two sentences: what this business has to know to answer well'),
  fixed: z.object({ menu: z.string(), close: z.string(), pages: z.string(), contact: z.string(), privacy: z.string(), terms: z.string() }).describe('"Menu", "Close", "Pages", "Contact", "Privacy policy" and "Terms" in the language of the website'),
  pages: z.array(z.object({
    path: z.string().describe('/ for the home page, then short ones like /services'), name: z.string().describe('As it stands in the menu, one or two words'), title: z.string(), description: z.string(),
    sections: z.array(z.object({ key: z.enum([OWN, ...INSIDE]), look: z.enum(['plain', 'soft', 'brand', 'dark']), about: z.string().describe('What goes into it, in one or two sentences, with the facts it uses') })),
  })),
})
type Plan = z.infer<typeof planShape>
const FIXED: Record<string, keyof Plan['fixed']> = { Menu: 'menu', Close: 'close', Pages: 'pages', Contact: 'contact', 'Privacy policy': 'privacy', Terms: 'terms' }
function sayFixed(root: Node, words: Plan['fixed']) {
  for (const node of root.childNodes) if (node.nodeType === 1) sayFixed(node, words); else { const key = FIXED[node.textContent!.trim()]; if (node.nodeType === 3 && key && words[key].trim()) node.textContent = clean(words[key]) }
}
const linkShape = z.object({ label: z.string(), href: z.string() }), words = { title: z.string(), text: z.string(), price: z.string(), note: z.string(), name: z.string(), role: z.string(), icon: z.string(), picture: z.string(), alt: z.string(), button: linkShape }
const pageShape = z.object({ sections: z.array(z.object({ n: z.number(), eyebrow: z.string(), ...words, button2: linkShape, items: z.array(z.object({ ...words, points: z.array(z.string()) })), html: z.string().describe(`Only for a section with the key "${OWN}", otherwise blank`) })) })
type Written = z.infer<typeof pageShape>['sections'][number]

const wishText = (wish: SiteWish, theirs: string) => {
  const a = getAccount(), f = facts(), calendar = calendarFor(wish.goal)
  return [`Business: ${wish.name || f.name}`, wish.place && `Where: ${wish.place}`, wish.about && `What the owner says about it:\n${wish.about}`, a.aboutBusiness && !wish.about && `About it:\n${a.aboutBusiness}`, wish.services.length && `What they offer: ${wish.services.join(', ')}`, `What visitors should do: ${GOALS[wish.goal].want}`,
    `Shown by themselves, so do not write them into texts: ${[f.phone && 'the phone number', f.email && 'the email', f.address && 'the address'].filter(Boolean).join(', ') || 'nothing yet, no phone, email or address is known'}.`, calendar ? `There is a calendar people can book in: "${inline(calendar.name)}".` : 'There is no calendar to book in.', theirs].filter(Boolean).join('\n\n')
}
const PLANNER = () => `You plan the website of a small business: its pages, which ready-made sections stand on them and in which order, and how it looks. The words are written afterwards from your plan.
- Think about who visits and what they want to know before they get in touch. Every section answers one such question, and no two say the same.
- Two to five pages. Home has five to eight sections, the others two to four. The privacy policy and the terms are added by themselves. A page is worth it when people look for it on its own, such as one big service or a common worry.
- The first section of the home page is a hero. Vary the sections: no key twice on the website, and do not put three with the same kind of list after each other.
- Only plan a section when there are facts to fill it. Without real reviews no section for them. Without names no team. Without prices no price list. Without opening hours none that shows them. No video. A map only with an address.
- There are no photos yet, only drawings that stand in for them. So plan no gallery and no before and after, at most three sections with a picture on a page, and never two of them in a row.
- Sections that hold a form or a calendar get the real one. Plan a form on the contact page or at the end of the home page, and a calendar when visitors should book and there is one.
- At most one section per page may have the key "${OWN}": one that is built from scratch. Use it where this business has something the ready-made ones cannot show, such as the towns it drives to, its year or how one of its jobs looks inside. Say in about what stands in it and how it is laid out.
- plain is the usual look. soft gives rhythm, and brand or dark fits one or two sections on a page. Neighbors have different looks, except when both are plain.
- Pick colors and fonts that fit this business and not the first ones in the list, unless the owner picked a look.
- ${TRUTH}
- Write in the language the owner writes in.

Sections, each with the look it was drawn in and the length of its texts in characters:
${sectionList()}

${themeList()}`

function rightPlan(plan: Plan, wish: SiteWish): Plan {
  const calendar = calendarFor(wish.goal), { address } = facts(), seen = new Set<string>()
  const lookOf = (key: string) => /data-look="(\w+)"/.exec(sectionOf(key)?.html ?? '')?.[1], bottom = lookOf(plan.footer), pages = plan.pages.map((p, i) => {
    const path = i && slugOf(p.path || p.name) ? `/${slugOf(p.path || p.name)}` : i ? `/page-${i + 1}` : '/'
    let own = 0
    return { ...p, path, name: clean(p.name) || 'Page', sections: p.sections.filter((s, n) => !(s.key === 'content-video' || (hasEmbed(s.key, 'map') && !address) || (hasEmbed(s.key, 'booking') && !calendar) || (s.key === OWN && own++) || (n && sectionOf(s.key)?.group === 'hero'))).slice(0, 9) }
  }).filter(p => p.sections.length && !LEGAL.includes(p.path) && !seen.has(p.path) && seen.add(p.path)).slice(0, 6)
  if (pages[0]?.path !== '/') throw new AppError('AI made no plan that could be used', { code: 'ai_failed' })
  const holds = (kind: 'form' | 'booking') => pages.some(p => p.sections.some(s => hasEmbed(s.key, kind))), last = pages.find(p => p.path === '/contact') ?? pages[0]
  if (wish.goal === 'book' && calendar && !holds('booking')) last.sections.push({ key: 'booking-side', look: 'soft', about: 'Pick a time in the calendar' })
  if (!holds('form') && !holds('booking')) last.sections.push({ key: 'form-side', look: 'soft', about: 'Get in touch, with a form' })
  for (const { sections } of pages) sections.forEach((s, i) => { const near = [sections[i - 1]?.look, i === sections.length - 1 && bottom]; if (s.look !== 'plain' && near.includes(s.look)) s.look = near.includes('soft') ? 'plain' : 'soft' })
  return { ...plan, pages }
}

const STEP = /^#(\d+)$/
type Job = { plan: Plan; page: Plan['pages'][number]; known: Known; paths: Set<string>; go: Link }
const STAND_IN_PERSON = { name: 'Name', text: 'What they are good at, and what customers like about them.' }
function fillFrom(w: Written, s: SectionInfo, { known, paths, page, go }: Job): { fill: Filling | null; faults: string[] } {
  const faults: string[] = [], sample = fillOf(s), at = `Section ${w.n} (${s.key})`
  const honest = (text: string, where: string) => { const said = clean(text), made = said && inventedIn(said, known); if (made && made.length) faults.push(`${at}${where}: nobody told you "${made.join('", "')}"`); return onlyTrue(said, known) || undefined }
  const link = ({ label, href }: Link): Link | undefined => {
    if (!label.trim()) return undefined
    const path = /^\/[^?#]*/.exec(href)?.[0], fine = STEP.test(href) ? !!page.sections[Number(STEP.exec(href)![1]) - 1] : path ? paths.has(path.replace(/(.)\/$/, '$1')) : /^(tel:|mailto:|#(contact|book|chat)$)/.test(href) || (/^https:/.test(href) && isGiven(href, known))
    if (!fine) faults.push(`${at}: the link "${href}" leads nowhere. The pages are ${[...paths].join(', ')}`)
    return { label: clean(label), href: fine ? href.replace(/^(tel|mailto):.*/, '$1:') : go.href }
  }
  const image = (picture: string, alt: string) => (PICTURES.includes(picture) ? { src: `/_homou/pic/${picture}.svg`, alt: clean(alt) } : undefined)
  const price = (p: string) => (p.trim() ? (inventedIn(p, known).length ? '$00' : clean(p)) : undefined), icon = (i: string) => (i.trim() ? closestIcon(i.trim()) : undefined)
  const fill: Filling = { title: honest(w.title, ', title'), eyebrow: honest(w.eyebrow, ', eyebrow'), text: honest(w.text, ', text'), note: honest(w.note, ', note'), name: clean(w.name) || undefined, role: honest(w.role, ', role'), price: price(w.price), button: link(w.button), button2: link(w.button2), image: image(w.picture, w.alt), icon: icon(w.icon) }
  if (sample.items) fill.items = w.items.flatMap((i, n): Filling[] => {
    const where = `, item ${n + 1}`, like = sample.items![n % sample.items!.length], one: Filling = { title: honest(i.title, where), text: honest(i.text, where), note: honest(i.note, where), name: clean(i.name) || undefined, role: honest(i.role, where), price: price(i.price) ?? (like.price && '$00'), button: like.button && link(i.button), icon: like.icon && (icon(i.icon) ?? 'check'), image: like.image && (image(i.picture, i.alt) ?? like.image), ...(like.items && { items: i.points.flatMap(p => { const title = honest(p, where); return title ? [{ title }] : [] }) }) }
    return one.title || one.name || one.text || (one.image && !like.title && !like.name) ? [one] : []
  })
  if (s.key === 'proof-reviews' || s.key === 'proof-quote' || s.key === 'hero-proof') {
    const real = (t?: string) => !!t && t.length > 12 && isGiven(t, known)
    if (s.key === 'proof-reviews') { const good = fill.items!.filter(i => real(i.text)).map(i => ({ ...i, name: i.name && isGiven(i.name, known) ? i.name : undefined })); fill.items = good.length ? good : sample.items!.slice(0, 3) } else if (s.key === 'hero-proof') { if (!real(fill.note)) fill.note = sample.note } else if (!real(fill.text)) Object.assign(fill, { text: sample.text, name: sample.name, role: sample.role })
  }
  if (s.group === 'team') { const real = fill.items!.filter(i => i.name && isGiven(i.name, known)); fill.items = real.length ? real : sample.items!.slice(0, 3).map(i => ({ ...i, ...STAND_IN_PERSON, role: 'What they do' })) }
  if (s.key === 'about-letter' && !(fill.name && isGiven(fill.name, known))) { fill.name = getAccount().ownerName.split(' ')[0] || undefined; if (!fill.name) fill.role = undefined }
  if (s.key === 'proof-logos') { const real = fill.items!.filter(i => i.name && isGiven(i.name, known)); fill.items = real.length ? real : sample.items }
  if (sample.title && !fill.title) { faults.push(`${at}: the title is missing`); return { fill: null, faults } }
  if (sample.items && fill.items!.length < (s.key === 'proof-reviews' || s.group === 'team' ? 1 : Math.min(2, sample.items.length))) { faults.push(`${at}: it needs ${sample.items.length} items`); return { fill: null, faults } }
  return { fill, faults }
}

const WRITER = (plan: Plan) => `You write one page of the website of a small business. The sections are chosen already. You fill them.
- How it speaks: ${plan.voice}
- The main button of the website says "${plan.action}". Say it the same way, or say more clearly what happens.
- Lead with what the visitor gets. Concrete words from this business, as the owner would say them. No slogans, no filler, nothing that could stand on any other website.
- The title of the first section is what people and Google read first. It says in plain words what the page is about, and on the home page what the business does for whom.
- Every page and section says something new. What stands on another page or further up is not said again.
- Keep to the lengths, they fit the layout. A title has no full stop at the end. Only a text of 170 characters or more may have two paragraphs, parted by a blank line.
- Give every text the section has. Leave blank what it does not have. "items" has as many entries as make sense, about as many as the layout shows. When you were told nothing more about a service, say what it is good for and not how it is done.
- picture: one of ${pictureList()}. They are drawings that stand in until the owner adds photos, so take the ones that come closest and none twice on a page. alt says what a photo there should show. icon: the name of a Lucide icon, a different one for every item.
- href: one of the pages you are given, #3 to go to section 3 of this page, tel: to call, mailto: to write. A button never leads to the page it stands on, and its label says what happens.
- ${TRUTH} Leave the texts of reviews, names of people and prices blank when you were not given them, because a stand-in goes there by itself.
- The place for a form or a calendar fills itself. Write only the words around it.
- Write in this language: ${plan.language}.`
async function writePage(job: Omit<Job, 'go'>, wish: SiteWish, told: string, siteGround: ReturnType<typeof groundOf>): Promise<string[] | null> {
  const { plan, page, paths } = job, go: Link = { label: clean(plan.action) || GOALS[wish.goal].label, href: [...paths].includes('/contact') ? '/contact' : 'tel:' }, all = page.sections.map((s, i) => ({ ...s, n: i + 1, info: sectionOf(s.key) })), own = all.find(s => !s.info), lines = sectionList().split('\n')
  const prompt = `${told}\n\nThe other pages, which others write:\n${plan.pages.filter(p => p !== page).map(p => `${p.path} (${p.name}): ${p.sections.map(s => s.about).join(' ')}`).join('\n') || 'none'}\n\nWrite the page ${page.path} (${page.name}). Its sections, each with what fits into it and lengths in characters:\n${all.map(s => `${s.n}. ${s.info ? lines.find(l => l.startsWith(`- ${s.key} `))!.slice(2) : `${OWN}: only html`}\n   Goes into it: ${s.about}`).join('\n')}${own ? `\n\nSection ${own.n} is built from scratch. Write all of it into its html, as one <section data-section="${OWN}" data-look="${own.look}">, and leave its other parts blank. Make it the part of the page people remember.\n${PAGE_RULES}\n\n${DESIGN_RULES}` : ''}`
  const ask = async (more = '') => {
    const { data } = await askJson({ kind: 'other', title: `Write the page "${page.name}"`, knowledge: false, schema: pageShape, system: WRITER(plan), prompt: prompt + more, timeoutMs: 240_000 })
    const faults: string[] = [], made = new Map(all.flatMap((s, i): [number, Element][] => {
      const w = data.sections.find(x => x.n === s.n) ?? data.sections[i]
      if (!w) { faults.push(`Section ${s.n} is missing`); return [] }
      if (!s.info) {
        const root = bodyOf(w.html).firstElementChild
        if (!root || root.nodeName !== 'SECTION') { faults.push(`Section ${s.n}: html has to be one <section>`); return [] }
        mend(root, siteGround)
        const { bad, look } = faultsIn([root], [], { ...siteGround, paths: new Set([...siteGround.paths, ...paths]) })
        faults.push(...[...bad, ...look].map(f => `Section ${s.n}: ${f}`))
        root.setAttribute('data-section', OWN)
        root.setAttribute('data-look', s.look)
        return bad.length || look.some(f => /^Nobody told/.test(f)) ? [] : [[s.n, root]]
      }
      const { fill, faults: wrong } = fillFrom({ ...w, n: s.n }, s.info, { ...job, go })
      faults.push(...wrong)
      return fill ? [[s.n, parse(renderUse({ key: s.key, look: s.look, fill: { ...fill, ...(!i && { top: true }) } }, parse))]] : []
    }))
    if (!/\bstars?\b/.test(job.known.text)) for (const [, el] of made) el.querySelectorAll('[aria-label="Five out of five stars"]').forEach(x => x.remove())
    for (const [n, el] of made) for (const a of el.querySelectorAll('a[href^="#"]')) {
      const to = Number(STEP.exec(a.getAttribute('href')!)?.[1]), goal = made.get(to)
      if (!to) continue
      if (goal && !goal.id) goal.id = `${all[to - 1].info?.group ?? 'more'}-${to}`
      a.setAttribute('href', goal && to !== n ? `#${goal.id}` : go.href)
    }
    return { html: [...made.values()].map(el => el.outerHTML), faults, said: data }
  }
  try {
    let best = await ask()
    if (best.faults.length) {
      const again = await ask(`\n\nYour first answer was:\n${JSON.stringify(best.said)}\n\nThis was wrong with it:\n${best.faults.slice(0, 20).map(f => `- ${f}`).join('\n')}\n\nAnswer again with all sections, and with this put right.`).catch(err => { if (err instanceof AppError) return null; throw err })
      if (again && again.html.length >= best.html.length) best = again
    }
    return best.html.length ? best.html : null
  } catch (err) { if (page.path !== '/' && err instanceof AppError) return null; throw err }
}
async function twoAtATime<T, R>(list: T[], fn: (one: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [], todo = [...list.entries()], work = async () => { for (let next = todo.shift(); next; next = todo.shift()) out[next[0]] = await fn(next[1]) }
  await Promise.all([work(), work()])
  return out
}

async function compose(site: SiteView, wish: SiteWish, theirs: string, socials: string[], had: Set<string>): Promise<string[]> {
  const template = templateOf(wish.template), told = [wishText(wish, theirs), ...Object.values(knowledgeFor(`${wish.about ?? ''} ${wish.services.join(' ')}`))].filter(Boolean).join('\n\n'), shape = template && template.key !== 'blank' ? `\n\nThe owner picked the look "${template.name}". Keep to its idea and change what does not fit this business. Its top is ${template.header.key}, its bottom ${template.footer.key}, and its pages are:\n${template.pages.map(p => `${p.path} (${p.name}): ${p.sections.map(s => `${s.key}${s.look ? ` ${s.look}` : ''}`).join(', ')}`).join('\n')}` : '', set = wish.theme ?? (shape ? template!.theme : null), look = set ? `\n\nColors and fonts are set already: brand ${set.colors.brand}, accent ${set.colors.accent}, on ${set.colors.paper}, titles in ${fontOf(set.fonts.heading).name}, corners ${set.corners}. What you give for palette, fonts, corners and spacing is not used.` : ''
  const { data } = await askJson({ kind: 'other', title: `Plan the website of ${wish.name || facts().name || 'the business'}`, knowledge: false, schema: planShape, system: PLANNER(), prompt: `${told}${shape}${look}`, effort: 'medium', timeoutMs: 240_000 })
  const plan = rightPlan(data, wish), known = knownFrom(told, getAccount().aboutBusiness, getAccount().ownerName, ...Object.values(facts())), paths = new Set([...plan.pages.map(p => p.path), ...LEGAL])
  const formId = plan.pages.some(p => p.sections.some(s => hasEmbed(s.key, 'form'))) ? wishedForm(wish) : null, isNew = !!formId && !had.has(formId)
  const [made, form] = await Promise.all([
    twoAtATime(plan.pages, page => writePage({ plan, page, known, paths }, wish, told, groundOf(site, told))),
    isNew ? planForm(`${plan.form}\nIt stands on the website of this business, for people who want to ${GOALS[wish.goal].want}. The button that leads to it says "${plan.action}". Write it in the language with the code ${plan.language}.\n\nWhat is known about the business:\n${told}`, 'form').catch(err => { if (err instanceof AppError) return null; throw err }) : null,
  ])
  if (!made[0]) throw new AppError('AI could not write the home page', { code: 'ai_failed' })
  const content = contentOf(site.id), written = plan.pages.flatMap((p, i) => (made[i] ? [{ plan: p, root: bodyOf(made[i]!.join('\n\n')) }] : [])), there = new Set([...written.map(w => w.plan.path), ...LEGAL]), name = wish.name.trim()
  connectEmbeds(written.map(w => w.root), wish)
  if (form && written.some(w => w.root.innerHTML.includes(formId!))) updateForm(formId!, form)
  const to = whereTo(written.map(w => ({ path: w.plan.path, html: w.root.innerHTML })), wish.goal, facts()), go = (from: string): Link => ({ ...to(from), label: clean(plan.action) || to(from).label }), pair = FONT_PAIRS.find(f => f.key === plan.fonts)!
  const theme: SiteTheme = set ?? { palette: plan.palette, colors: PALETTES.find(p => p.key === plan.palette)!.colors, fonts: { heading: pair.heading, body: pair.body }, corners: plan.corners, spacing: plan.spacing }
  const draw = (use: SectionUse) => bodyOf(renderUse(use, parse)), icon = closestIcon(plan.icon.trim() || 'circle-dot'), header = draw({ key: plan.header, fill: { button: go(''), icon } }), footer = draw({ key: plan.footer, fill: { title: onlyTrue(clean(plan.footerTitle), known) || name || facts().name, text: onlyTrue(clean(plan.footerText), known) || undefined, button: go(''), icon } })
  for (const { root, plan: p } of written) {
    const ids = new Set<string>()
    for (const el of root.querySelectorAll('[id]')) if (ids.has(el.id)) el.removeAttribute('id'); else ids.add(el.id)
    for (const a of root.querySelectorAll('a[href]')) { const href = a.getAttribute('href')!, path = /^\/(?!_homou\/)[^?#]*/.exec(href)?.[0]; if ((path && !there.has(path.replace(/(.)\/$/, '$1'))) || (/^#(contact|book)$/.test(href) && !ids.has(href.slice(1)))) { const to = go(p.path).href; a.setAttribute('href', to); if (to === 'tel:' || to === 'mailto:') a.setAttribute('data-fact', to === 'tel:' ? 'phone' : 'email') } }
  }
  ownSocials(footer, socials)
  for (const root of [header, footer]) sayFixed(root, plan.fixed)
  for (const root of [header, footer, ...written.map(w => w.root)]) { if (name && name !== facts().name) ownName(root, name); fillFacts(root, facts(), false) }
  siteOf(site.id)
  putContent(site.id, {
    ...content, theme, header: tidyHtml(header.innerHTML), footer: tidyHtml(footer.innerHTML),
    settings: { ...content.settings, title: clean(plan.title).slice(0, 300) || content.settings.title, description: onlyTrue(clean(plan.description), known).slice(0, 500) || content.settings.description, ...(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(plan.language) && { language: plan.language }) },
    pages: [
      ...written.map(({ plan: p, root }, position) => ({ id: content.pages.find(x => x.path === p.path)?.id ?? randomUUID(), path: p.path, name: p.name, html: tidyHtml(root.innerHTML), position, settings: { ...DEFAULT_PAGE_SETTINGS, title: position ? clean(p.title).slice(0, 300) : '', description: onlyTrue(clean(p.description), known).slice(0, 500) } })),
      ...content.pages.filter(p => LEGAL.includes(p.path)).map((p, i) => ({ ...p, position: written.length + i })),
    ],
  })
  return plan.pages.filter((_, i) => !made[i]).map(p => p.name)
}
export async function writeSite(wish: SiteWish): Promise<SiteView> {
  const had = new Set(listForms().map(f => f.id)), site = startSite(wish)
  if (!claudeReady()) return { ...site, said: 'Your details are in it. Read through the texts and make them yours. With AI connected, it writes them for you.' }
  const theirs = await theirSite(wish.from), unread = theirs.problem && `Your website from before could not be read: ${theirs.problem.replace(/\.$/, '')}.`
  try {
    const left = await compose(site, wish, theirs.words, theirs.socials, had)
    const said = [unread, left.length && `AI could not write ${left.map(p => `"${p}"`).join(' and ')}, so ${left.length === 1 ? 'that page is' : 'those pages are'} not there. Ask for ${left.length === 1 ? 'it' : 'them'} again in the editor.`].filter(Boolean).join(' ')
    return { ...getSite(site.id), ...(said && { said }) }
  } catch (err) {
    if (!(err instanceof AppError)) throw err
    return { ...getSite(site.id), said: `AI could not finish it, so this is the template with your details in it. ${err.message.replace(/([^.!?])$/, '$1.')}` }
  }
}

const REWRITER = `You change one part of a website for its owner. You get its HTML and what should be different. Do exactly that and leave everything else as it is: words, classes, links, pictures, ids and data attributes. When a new design is wanted, keep the facts, the links and what it holds, and build the rest anew, bravely and from scratch, with another layout and other sizes than before, and with data-section="own". When only the words should change, leave the classes alone.
Answer in this form and with nothing else:
<said>What you changed, in one short plain sentence</said>
then the whole new HTML of the part, as one element of the same kind.

${PAGE_RULES}
- ${TRUTH}
- Keep the language it is written in, unless another one is asked for. New texts sound like the ones around them.

${DESIGN_RULES}`
const WHOLE = `
This time you get a whole page. In front of every block stands its number, like <!-- 3 -->. Answer with all blocks from top to bottom. For one that stays exactly as it is, write <keep n="3"></keep> instead of its HTML. Leave out only what should go.`
const MOST = 70_000
export async function rewrite(siteId: string, { pageId, html, ask, whole = false }: { pageId: string; html: string; ask: string; whole?: boolean }): Promise<{ html: string; said: string }> {
  const site = getSite(siteId), page = site.pages.find(p => p.id === pageId), before = [...bodyOf(html).children], known = Object.values(knowledgeFor(ask)).filter(Boolean).join('\n\n'), g = groundOf(site, ask, page?.html ?? '', known), short = compactHtml(whole ? before.map((el, i) => `<!-- ${i + 1} -->\n${el.outerHTML}`).join('\n') : html)
  if (!before.length && !whole) throw new AppError('There is nothing here that AI could change', { code: 'invalid' })
  if (short.length > MOST) throw new AppError(whole ? 'This page is too long for one go. Change it one section at a time.' : 'This part is too long for one go', { status: 413, code: 'too_big' })
  const kind = before[0]?.nodeName, words = (page ? bodyOf(page.html).textContent! : '').replace(/\s+/g, ' ').trim().slice(0, 1_500)
  const outline = page && [...bodyOf(page.html).children].map(el => `${el.getAttribute('data-section') ?? el.nodeName.toLowerCase()} (${el.getAttribute('data-look') ?? 'plain'})`).join(', '), photos = site.files.filter(f => f.mime.startsWith('image/')).slice(0, 40).map(f => f.path), has = [listForms().slice(0, 30).map(f => `form ${f.id} "${inline(f.name)}"`), listCalendars().filter(c => c.active).slice(0, 10).map(c => `booking ${c.slug} "${inline(c.name)}"`)].flat()
  const prompt = `${known && `${known}\n\n`}The website of ${inline(site.facts.name || site.name)}${page ? `, the page "${inline(page.name)}" at ${page.path}` : ''}. Its pages: ${site.pages.map(p => p.path).join(', ')}.${outline ? `\nThe sections of this page with their looks, from top to bottom: ${outline}.` : ''}${has.length ? `\nForms and calendars that exist: ${has.join(', ')}.` : ''}${photos.length ? `\nPictures the owner uploaded: ${photos.join(', ')}.` : ''}${whole || !words ? '' : `\nFor you to know, the words on the page: ${words}`}\n\nWhat the owner wants:\n${ask}\n\nThe HTML now:\n${short}`
  const go = async (more = '') => {
    const { text } = await askText({ kind: 'other', title: whole ? `Change the page "${page?.name ?? ''}"` : 'Change a part of a website', knowledge: false, system: REWRITER + (whole ? WHOLE : ''), prompt: prompt + more, timeoutMs: 240_000 })
    const said = clean(/<said>([\s\S]*?)<\/said>/i.exec(text)?.[1] ?? '').slice(0, 300), rest = text.replace(/<said>[\s\S]*?<\/said>/i, ''), code = rest.slice(Math.max(0, rest.indexOf('<')), rest.lastIndexOf('>') + 1).replace(/<!--\s*\d+\s*-->\s*/g, '').replace(/<keep\s+n=["']?(\d+)["']?\s*\/?>(?:\s*<\/keep>)?/gi, '<keep n="$1"></keep>')
    const kept = new Set<Element>(), blocks = [...bodyOf(code).children].flatMap(el => { if (el.nodeName !== 'KEEP') return [el]; const old = whole && before[Number(el.getAttribute('n')) - 1]; if (!old) return []; kept.add(old); return [old] })
    if (!whole && blocks[0] && before[0]) for (const name of ['data-section', 'data-part', 'id']) if (before[0].hasAttribute(name) && !blocks[0].hasAttribute(name)) blocks[0].setAttribute(name, before[0].getAttribute(name)!)
    for (const el of blocks) if (!kept.has(el)) mend(el, g)
    const news = blocks.filter(el => !kept.has(el)), { bad, look } = blocks.length ? faultsIn(blocks, before, g) : { bad: ['There was no HTML in your answer.'], look: [] }
    if (!whole && blocks.length > 1) bad.push('Answer with one element, not several next to each other.')
    if (!whole && blocks[0] && blocks[0].nodeName !== kind && !(/^(H[1-6]|P)$/.test(blocks[0].nodeName) && /^(H[1-6]|P)$/.test(kind))) bad.push(`It has to stay a <${kind.toLowerCase()}>.`)
    return { text, said, bad, look, html: blocks.map(el => (kept.has(el) ? el.outerHTML : tidyHtml(el.outerHTML))).join('\n\n'), news: news.length }
  }
  let best = await go()
  if (best.bad.length || best.look.length) {
    const again = await go(`\n\nYour first answer was:\n${best.text}\n\nThis was wrong with it:\n${[...best.bad, ...best.look].map(f => `- ${f}`).join('\n')}\n\nAnswer again in the same form, with this put right.`).catch(err => { if (err instanceof AppError && !best.bad.length) return null; throw err })
    if (again && (again.bad.length < best.bad.length || (again.bad.length === best.bad.length && again.look.length <= best.look.length))) best = again
  }
  if (best.bad.length) throw new AppError('AI could not change this without breaking it. Say it in another way.', { status: 502, code: 'ai_failed' })
  const made = best.look.flatMap(l => /^Nobody told you (.+?)\. Leave/.exec(l)?.[1] ?? [])
  return { html: best.html, said: [best.said || 'Changed.', made.length && `Check ${made.slice(0, 3).join(' and ')}, because AI may have made that up.`].filter(Boolean).join(' ') }
}
