import { and, eq, isNull } from 'drizzle-orm'
import type { CheckItem, Filling } from '../../shared/sites.ts'
import { calendars, db, forms } from '../db/index.ts'
import { renderUse } from '../../shared/site-kit/pour.ts'
import { bareNetworks } from '../../shared/site-kit/facts.ts'
import { PLAIN } from '../../shared/site-kit/plain.ts'
import { TEMPLATES } from '../../shared/site-kit/templates.ts'
import { unfilled, withoutUnfilled, type Unfilled } from '../../shared/site-kit/unfilled.ts'
import { fieldsIn } from '../../shared/form-kit/rules.ts'
import { bookingOf } from './calendars.ts'
import { videoOf } from './site-embeds.ts'
import { bodyOf, parse } from './site-html.ts'
import { isTakenOff } from './site-publish.ts'
import { contentOf, facts, library } from './sites.ts'

const SAMPLE = /\(?415\)?[\s.-]*555[\s.-]*01\d\d|name@example\.com|lorem ipsum/i
const SAMPLE_NAMES = ['Northside Home Care LLC', 'Northside Home Care'], bare = (text: string, names: string[]) => names.filter(n => n.length > 2).sort((a, b) => b.length - a.length).reduce((all, name) => all.replaceAll(name, '*'), text).replace(/\s+/g, ' ').trim()
const slots = (html: string, names: string[]) => [...bodyOf(html).querySelectorAll('blockquote,[data-slot="text"]')].map(p => bare(p.textContent!, names)).filter(t => t.length > 40)
const textsIn = (fill: Filling): string[] => [fill.text ?? '', ...(fill.items ?? []).flatMap(textsIn)], NEUTRAL = new Set(Object.values(PLAIN).flatMap(textsIn))
let samples: Set<string> | null = null
const sampleTexts = () => (samples ??= new Set([...library().sections.map(s => s.html), ...TEMPLATES.flatMap(t => t.pages.flatMap(p => p.sections.map(use => renderUse(use, parse))))].flatMap(html => slots(html, SAMPLE_NAMES)).filter(t => !NEUTRAL.has(t) && !MISSING.some(([find]) => find.test(t)))))
const MISSING: [find: RegExp, what: string][] = [
  [/(^|\s)\$00$|^\$00\b/, 'prices'], [/^Your hours$/, 'opening hours'], [/^Add a real review/, 'a real review'], [/^(Name|Your name|Customer name|What (you|they) do|What (you|we) did for them|Where they live, or what we did for them)$|^What they are good at, and what (people|patients) like about them/, 'names of people'],
  [/^(00|000|00%)$|^Say in (one|two) |^(Your|Name of the) (first|second|third|fourth|fifth) (service|picture|home|job)$|^Your (certificate|partner|supplier|association)$|^The (first|second|third|fourth|fifth) thing it includes$/, 'texts that say what belongs there'],
]
const LEFT_OUT: Record<Unfilled['what'], string> = { price: 'prices', review: 'reviews', hours: 'opening hours', person: 'names of people', project: 'names of what you offer', number: 'numbers', picture: 'pictures' }
function missingIn(root: Element): string[] {
  const said = [...root.querySelectorAll('*')].filter(el => !el.children.length && el.nodeName.toLowerCase() !== 'svg').map(el => el.textContent!.replace(/\s+/g, ' ').trim()).filter(Boolean)
  return MISSING.filter(([find]) => said.some(t => find.test(t))).map(([, what]) => what)
}

const LEVELS: CheckItem['level'][] = ['stop', 'warn', 'info'], plain = (path: string) => { try { return decodeURI(path) } catch { return path } }

export function checkSite(siteId: string): CheckItem[] {
  const site = contentOf(siteId), about = facts(), out: CheckItem[] = [], add = (level: CheckItem['level'], key: string, title: string, text: string, more: Pick<CheckItem, 'pageId' | 'to'> = {}) => { out.push({ key, level, title, text, ...more }) }
  const paths = new Set(site.pages.map(p => p.path)), known = new Set([...site.files.map(f => f.path), ...site.settings.redirects.map(r => r.from)]), home = site.pages.find(p => p.path === '/')
  if (!home) add('stop', 'home', 'There is no home page', 'Add a page with the address /. It is the one people see first.')
  else if (!bodyOf(home.html).textContent!.trim() && !/<(img|video|iframe|svg|canvas|script)\b|data-homou/.test(home.html)) add('stop', 'empty', 'The home page is empty', 'Add a section to it first.', { pageId: home.id })
  if (!about.name) add('stop', 'name', 'The name of your business is missing', 'It is shown on every page and in the privacy policy.', { to: '/settings/business#businessName' })
  const parts = [{ html: site.header, name: 'the header', pageId: undefined as string | undefined, frame: true }, { html: site.footer, name: 'the footer', pageId: undefined, frame: true }, ...site.pages.map(p => ({ html: p.html, name: `"${p.name}"`, pageId: p.id as string | undefined, frame: p.settings.frame }))]
  const used = parts.some(p => p.pageId && p.frame) ? parts : parts.filter(p => p.pageId), pageOf = (id?: string) => (id ? { pageId: id } : {}), formsUsed = new Set<string>(), noted = new Set<string>(), pictures: (string | undefined)[] = [], examples: (string | undefined)[] = []
  const once = (level: CheckItem['level'], key: string, title: string, text: string, more?: Pick<CheckItem, 'pageId' | 'to'>) => { if (!noted.has(key)) { noted.add(key); add(level, key, title, text, more) } }
  const common = [site.header, site.footer].flatMap(html => [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
  let reach = false
  for (const { html, name, pageId } of used) {
    const root = bodyOf(html), more = pageOf(pageId), each = (selector: string) => [...root.querySelectorAll(selector)], left = [...new Set(unfilled(root).map(f => LEFT_OUT[f.what]))]
    if (left.length) add('info', `unfilled:${pageId ?? name}`, `Not shown yet on ${name}: ${new Intl.ListFormat('en').format(left)}`, 'Fill them in, and they show up on your website.', more)
    withoutUnfilled(root)
    for (const el of each('[data-homou]')) {
      const kind = el.getAttribute('data-homou'), id = el.getAttribute('data-id') ?? ''
      if (kind === 'form') formsUsed.add(id)
      if (kind === 'booking') { const cal = id && db.select().from(calendars).where(eq(calendars.slug, id)).get(); if (!cal || !cal.active || !bookingOf(cal).on) once('stop', `booking:${pageId ?? ''}:${id}`, cal ? `Nobody can book with "${cal.name}" yet` : id ? `The calendar on ${name} is gone` : `No calendar is picked yet on ${name}`, cal ? 'Turn on its booking page, or take it out.' : 'Pick a calendar, or take it out.', cal ? { ...more, to: '/settings/calendars' } : more) }
      if (kind === 'video' && !videoOf(el.getAttribute('data-url') ?? '')) once('warn', `video:${pageId ?? ''}`, `A video on ${name} has no link`, 'Paste a link from YouTube or Vimeo, or take it out.', more)
      if (kind === 'map' && !el.getAttribute('data-address') && !about.address) once('warn', 'address', 'The map has no address', 'Add the address of your business, or type one in the map.', { to: '/settings/business#address' })
    }
    const ids = new Set([...common, ...each('[id]').map(el => el.id)])
    for (const a of each('a[href]')) {
      const href = a.getAttribute('href')!, form = /^#form-([\w-]+)$/.exec(href)?.[1], path = /^\/(?!\/|_homou\/)[^?#]*/.exec(href)?.[0]
      if (form && !root.querySelector(`[id="form-${form}"]`)) formsUsed.add(form)
      if (path && !a.hasAttribute('data-fact') && !paths.has(path.replace(/(.)\/$/, '$1')) && !known.has(path) && !known.has(path.replace(/(.)\/$/, '$1'))) once('warn', `link:${path}`, `A link on ${name} leads nowhere`, `There is no page at ${path}. Change the link, or add the page.`, more)
      if (pageId && /^#(?!form-|chat$|main$|top$)./.test(href) && !ids.has(href.slice(1))) once('warn', `link:${href}:${pageId ?? ''}`, `A link on ${name} leads nowhere`, `There is no section called ${href.slice(1)} on this page. Change the link.`, more)
      const [, on, part] = /^(\/[^?#]*)#(?!form-)([^?#]+)$/.exec(href) ?? [], there = on && site.pages.find(p => p.path === on.replace(/(.)\/$/, '$1'))
      if (there && !common.includes(part) && !there.html.includes(`id="${part}"`)) once('warn', `link:${href}`, `A link on ${name} leads nowhere`, `There is no section called ${part} on "${there.name}". Change the link.`, more)
      if (/^(tel|mailto|sms):/.test(href) && !(a.hasAttribute('data-fact') && !about[a.getAttribute('data-fact') as 'phone' | 'email'])) reach = true
      if (!href || href === '#') once('warn', `nolink:${pageId ?? ''}:${a.textContent}`, `"${a.textContent!.trim().slice(0, 40) || 'A link'}" on ${name} does not lead anywhere yet`, 'Pick what should happen when people click it.', more)
    }
    for (const el of each('img,source,video,audio,script')) for (const link of [el.getAttribute('src'), el.getAttribute('poster')]) {
      const path = /^\/(?!\/|_homou\/)[^?#]*/.exec(link ?? '')?.[0]
      if (path && !known.has(path) && !known.has(plain(path))) once('warn', `gone:${path}`, `${el.nodeName === 'IMG' ? 'A picture' : 'A file'} on ${name} is gone`, `There is no file at ${path} any more. Pick another one, or take it out.`, more)
    }
    if (each('[data-stand-in]').length) pictures.push(pageId)
    const what = missingIn(root)
    if (what.length) add('warn', `fill:${pageId ?? name}`, `Something is still missing on ${name}`, `Fill in or take out: ${new Intl.ListFormat('en').format(what)}.`, more)
    if (bareNetworks(root).length) once('warn', 'networks', `The links to ${new Intl.ListFormat('en').format([...new Set(bareNetworks(root).map(a => a.getAttribute('aria-label') || a.textContent!.trim() || new URL(a.getAttribute('href')!).hostname.replace(/^www\./, '')))])} do not lead to you yet`, 'Paste the address of your own page there, or take them out.', more)
    const facted = root.cloneNode(true) as Element
    for (const el of facted.querySelectorAll('[data-fact]')) el.remove()
    if (SAMPLE.test(facted.textContent!) || SAMPLE.test(facted.innerHTML)) once('warn', `sample:${pageId ?? ''}`, `There are made-up contact details on ${name}`, 'Put your own there, or take them out.', more)
    else if (pageId && slots(html, [...SAMPLE_NAMES, about.name, about.legal]).some(t => sampleTexts().has(t))) examples.push(pageId)
  }
  const named = (ids: (string | undefined)[]) => { const names = ids.map(id => site.pages.find(p => p.id === id)?.name ?? 'The header or footer'); return names.length > 3 ? `${names.length} pages` : new Intl.ListFormat('en').format(names) }, still = (ids: string | unknown[]) => (ids.length > 1 ? 'still have' : 'still has')
  if (pictures.length) add('warn', 'pictures', `${named(pictures)} ${still(pictures)} example pictures`, 'Put your own photos there. People trust a business more when they see real ones.', pageOf(pictures.find(Boolean)))
  if (examples.length) add('warn', 'examples', `${named(examples)} ${still(examples)} example text`, 'Read through it and make it yours.', pageOf(examples[0]))
  for (const id of formsUsed) {
    const form = id && db.select({ name: forms.name, content: forms.content, live: forms.live }).from(forms).where(and(eq(forms.id, id), isNull(forms.deletedAt))).get(), page = site.pages.find(p => p.html.includes(id ? `"${id}"` : 'data-homou="form"') || p.html.includes(`#form-${id}"`))
    if (!form) add('stop', `form:${id}`, id ? 'A form on your website is gone' : 'There is a place for a form, but none is picked', 'Pick a form, or take it out.', pageOf(page?.id))
    else if (isTakenOff(id)) once('warn', `offline:${id}`, `The form "${form.name}" is offline, so it is not on your website`, 'Put it online again, or take it out.', { to: `/forms/${id}` })
    else if (fieldsIn(form.live?.content ?? form.content).some(f => f.type === 'phone') && !site.pages.some(p => /data-homou="privacy"/.test(p.html) || /privacy/.test(p.path))) once('warn', 'privacy', 'There is no privacy policy', 'A form asks for a phone number, and phone companies want to see a privacy policy before you may text people.')
  }
  if (formsUsed.size || used.some(p => /data-homou="booking"/.test(p.html))) reach = true
  if (!reach && !(site.settings.chat && site.pages.length)) add('warn', 'reach', 'There is no way to reach you on your website', 'Add your phone number, your email or a form.', { to: '/settings/profile#ownerPhone' })
  if (!site.settings.title && !home?.settings.title && !about.name) add('warn', 'title', 'The SEO title is missing', 'It is shown in search results and in the browser tab.')
  if (!site.settings.description && !home?.settings.description) add('warn', 'description', 'The meta description is missing', 'Add one or two sentences about your business under Settings, SEO.')
  return out.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level))
}
