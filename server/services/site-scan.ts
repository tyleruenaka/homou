import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { fieldsIn, withTexts } from '../../shared/form-kit/rules.ts'
import { formIdsIn } from '../../shared/site-kit/markup.ts'
import { renderUse } from '../../shared/site-kit/pour.ts'
import { FREE_MAIL } from '../../shared/registration.ts'
import type { ScanItem, ScanState, SiteView, TextingScan } from '../../shared/sites.ts'
import { refusedBecause } from '../../shared/widget.ts'
import { askJson, claudeReady } from '../ai/client.ts'
import { fence, inline } from '../ai/voice.ts'
import { db, sites } from '../db/index.ts'
import { AppError } from '../lib/errors.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { cloudUrl } from '../providers/cloud.ts'
import type { SiteFacts } from '../providers/site-reader.ts'
import { sameSite, takeApart, webAddress } from '../providers/web.ts'
import { draftDoc, getForm, makeForm, publishForm, updateForm } from './forms.ts'
import { affiliates, ALCOHOL, and, BLANK, boxesProblem, broken, core, FORBIDDEN, HAS, lacksBeside, lacksInTerms, names, open, PARKED, SHORT_LINK, withFrame, type Page } from './registration-checks.ts'
import { buildSite, bytesOf, fileOf, fillFacts, linksOf, parse, takeOut } from './site-build.ts'
import { ASKS, boxPairs, flat, isForm, linkTo, nameOn, PRIVACY, SAYS, TERMS } from './site-check.ts'
import { bodyOf, htmlOf } from './site-html.ts'
import { addPage, contentOf, facts, getSite, hashOf, pagesOf, saveVersion, updatePage, updateSite } from './sites.ts'
import { consentLinks, widgetSettings, widgetView } from './widget.ts'

type Seen = { url: string; path: string; facts: SiteFacts; pageId?: string }
type Policy = { url: string; page: Page; pageId?: string } | null
type Ground = { siteId: string | null; url: string; home: Seen; pages: Seen[]; privacy: Policy; terms: Policy; closed: string[]; online: boolean; changed: boolean }

const MOST = 8, NOWHERE = 'https://your-website.example'
const pathOf = (url: string) => { try { return decodeURI(new URL(url).pathname) } catch { return url } }
const nameFor = (path: string) => (path === '/' ? 'the home page' : path)
const here = (url: string) => url.split('#')[0].replace(/\/$/, '')

async function outside(input: string): Promise<Ground | { url: string; problem: string }> {
  const start = webAddress(input), first = await open(start.href).then(withFrame), at = start.href.replace(/\/$/, '')
  if (broken(first)) return { url: at, problem: first.problem }
  if (!first.facts) return { url: at, problem: 'This address is a file and not a page' }
  const home: Seen = { url: first.url.href, path: first.url.pathname, facts: first.facts }, near = first.facts.links.filter(l => /^https?:/.test(l.url) && sameSite(new URL(l.url), first.url)), pages = [home], closed: string[] = []
  const more = [...new Set(near.filter(l => ASKS.test(l.text) || ASKS.test(new URL(l.url).pathname) || /about|service/i.test(l.text)).toSorted((a, b) => Number(ASKS.test(b.text + b.url)) - Number(ASKS.test(a.text + a.url))).map(l => here(l.url)))].filter(u => u !== here(home.url) && !PRIVACY.test(u) && !TERMS.test(u)).slice(0, MOST - 3)
  for (const page of await Promise.all(more.map(url => open(url).then(withFrame).then(p => ({ url, p }))))) {
    const { p, url } = page
    if (broken(p)) { if (/signed in|let in/.test(p.problem)) closed.push(pathOf(url)) } else if (p.facts && !pages.some(x => here(x.url) === here(p.url.href))) pages.push({ url: p.url.href, path: p.url.pathname, facts: p.facts })
  }
  const policy = async (what: RegExp): Promise<Policy> => { const url = linkTo(pages.map(p => p.facts), what); return url ? { url, page: await open(url) } : null }
  return { siteId: null, url: home.url.replace(/\/$/, ''), home, pages, privacy: await policy(PRIVACY), terms: await policy(TERMS), closed, online: true, changed: false }
}
async function inside(siteId: string): Promise<Ground> {
  const site = getSite(siteId), content = contentOf(siteId), origin = site.url ?? NOWHERE, paths = linksOf(content), has = (path: string) => content.pages.some(p => p.path === path), links = has(paths.privacy) && has(paths.terms) ? { privacy: origin + paths.privacy, terms: origin + paths.terms } : undefined
  const files = await buildSite(content, { origin, siteId, facts: facts(), forms: id => draftDoc(id, links), page: cloudUrl(), preview: true }), seen = new Map<string, Seen>()
  const look = async (path: string): Promise<Seen | null> => {
    if (seen.has(path)) return seen.get(path)!
    const page = content.pages.find(p => p.path === path), made = page && files.get(fileOf(path))
    if (!made) return null
    const one: Seen = { url: origin + path, path, pageId: page.id, facts: await takeApart({ what: 'site', data: bytesOf(made), type: made.type, url: origin + path }) }
    seen.set(path, one)
    return one
  }
  const home = await look('/')
  if (!home) throw new AppError('This website has no home page yet')
  const rest = content.pages.filter(p => p.path !== '/' && !PRIVACY.test(p.path) && !TERMS.test(p.path)), weight = (p: (typeof rest)[number]) => (/data-homou="form"|#form-|type="?tel/.test(p.html) ? 2 : ASKS.test(p.path) ? 1 : 0), pages = [home]
  for (const p of rest.toSorted((a, b) => weight(b) - weight(a)).slice(0, MOST - 3)) { const one = await look(p.path); if (one) pages.push(one) }
  const policy = async (what: RegExp): Promise<Policy> => {
    const url = linkTo(pages.map(p => p.facts), what)
    if (!url) return null
    if (!url.startsWith(origin)) return { url, page: await open(url) }
    const one = await look(pathOf(url).replace(/(.)\/$/, '$1'))
    return one ? { url, pageId: one.pageId, page: { url: new URL(one.url), facts: one.facts, text: `${one.facts.title} ${one.facts.text}` } } : { url, page: { problem: 'There is no page at this address' } }
  }
  return { siteId, url: site.url ?? '', home, pages, privacy: await policy(PRIVACY), terms: await policy(TERMS), closed: [], online: !!site.live, changed: site.changed }
}

const sentences = (text: string) => text.split(/(?<=[.!?;])\s+/)
const inOrder = (first: string, then: string) => new RegExp(`(?:^|[.!?;])(?=([^.!?;]*?\\b(?:${first})\\b))\\1[^.!?;]*\\b(?:${then})\\b`, 'i')
const SHARES = inOrder('share|sell|rent|disclose|transfer|provide|give|pass', 'affiliates?|partners?|third.part(?:y|ies)|marketers?|advertisers?|sponsors?'), DENIES = /\b(not|never|no|nor|without|don['’]t|won['’]t|except|unless|exclud\w+)\b/i
const EXCLUDED = inOrder('exclud\\w+|does not include|do not include|not apply to|except', 'text messag\\w+|sms|mobile|opt.?in|consent')
const passesOn = (text: string) => (EXCLUDED.test(text) ? undefined : sentences(text).find(s => SHARES.test(s) && !DENIES.test(s) && !/\b(service providers?|process(ors?|ing)|on our behalf|by law|payment)\b/i.test(s)))
export const UNFINISHED = /\b(coming soon|under construction|(?:website|page|site) is (?:not finished|being built)|lorem ipsum|check back (?:soon|later))\b/i
const STAND_IN = /\bAdd a real review\b|\bCustomer name\b|\$00\b|\(415\) 555-01\d\d|\bname@example\.com\b/
const MAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, PHONE = /\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/
const TERMS_CODES: Record<string, string> = { 'your business name': '30557', 'how often you text': '30558', 'what you text about': '30559', HELP: '30560', STOP: '30561', 'that message and data rates may apply': '30562', 'that carriers are not liable for late or lost messages': '30563' }
const BOX_CODES: Record<string, string> = { 'your business name': '30568', '"text messages"': '30551', 'how often you text': '30545', 'that message and data rates may apply': '30569', HELP: '30570', STOP: '30547' }
const TOPIC_CODES: [RegExp, string][] = [[/cannabis|marijuana|cbd|thc|hemp|kratom|delta/i, '30940'], [/oxycodone|xanax|adderall/i, '30941'], [/loans?|cash advance|lender/i, '30942'], [/debt/i, '30949'], [/credit/i, '30950'], [/mlm|multi.?level|work from home/i, '30951'], [/crypto|bitcoin|forex|stock/i, '30897']]

type More = Partial<Pick<ScanItem, 'fix' | 'copy' | 'url' | 'code' | 'canFix' | 'pageId' | 'to'>>
const BUSINESS = '/settings/business'
export function judge(g: Ground): ScanItem[] {
  const items: ScanItem[] = [], a = getAccount(), w = widgetView(), legal = w.legalName, who = [legal, core(legal), a.businessName].filter(Boolean), ours = !!g.siteId, blind = !ours && g.home.facts.drawnByScript, all = g.pages.map(p => p.facts), everything = g.pages.map(p => `${p.facts.title} ${p.facts.text}`).join('\n'), mine = [facts().phone, facts().email].filter(Boolean), said = (f: SiteFacts) => f.ticks.reduce((t, b) => t.replace(b.text, ''), f.text).length, year = new Date().getFullYear()
  const add = (group: ScanItem['group'], key: string, why: string, state: ScanState, title: string, more: More = {}) => { if (!blind || state !== 'unknown') items.push({ key, group, state, title, why, ...(state !== 'ok' && more), ...(more.url && { url: more.url }), ...(more.pageId && { pageId: more.pageId }) }) }
  const at = (p: Seen): More => ({ ...(p.pageId && { pageId: p.pageId }), ...(g.online && { url: p.url }) })
  const place = (p: Policy): More => (p ? { ...(p.pageId && { pageId: p.pageId }), ...((g.online || !p.pageId) && { url: p.url }) } : {})

  const WORKS = 'A reviewer opens your website. It has to work for everybody, without a sign-in.', closed = g.closed.length || (g.home.facts.text.length < 600 && /\b(sign in|log ?in|password)\b/i.test(g.home.facts.text))
  if (ours && !g.online) add('site', 'online', WORKS, 'fix', 'Your website is not online yet', { fix: 'Publish it once the rest here is done.', code: '30891' })
  else if (ours && g.changed) add('site', 'online', WORKS, 'warn', 'What is online is older than what you see in the editor', { fix: 'Publish it again, because reviewers only see that one.' })
  else if (closed) add('site', 'online', WORKS, 'fix', g.closed.length ? `${and(g.closed)} asks for a sign-in` : 'It asks for a sign-in', { fix: 'Take the password or the sign-in away from the pages reviewers look at.', code: '30921' })
  else add('site', 'online', WORKS, 'ok', 'It opens for everybody')

  const early = [...g.pages, ...[g.privacy, g.terms].flatMap(p => (p && !broken(p.page) && p.page.facts ? [{ url: p.url, path: pathOf(p.url), facts: p.page.facts, pageId: p.pageId }] : []))].map(p => ({ p, found: UNFINISHED.exec(p.facts.text)?.[0] ?? (PARKED.test(p.facts.text) && p.facts.text.length < 3_000 ? PARKED.exec(p.facts.text)![0] : undefined) })).find(x => x.found), left = g.pages.map(p => ({ p, found: (ours ? STAND_IN : BLANK).exec(mine.reduce((t, v) => t.replaceAll(v, ''), p.facts.text))?.[0] })).find(x => x.found)
  const DONE = 'Reviewers turn down a website that looks unfinished.'
  if (early) add('site', 'unfinished', DONE, 'fix', `"${early.found}" is still on ${nameFor(early.p.path)}`, { fix: 'Take it out, or finish that part.', code: '30891', canFix: ours, ...at(early.p) })
  else if (left) add('site', 'unfinished', DONE, 'warn', `There is still example text on ${nameFor(left.p.path)}`, { fix: `Look for "${left.found}" and put your own words there.`, code: '30891', ...at(left.p) })
  else add('site', 'unfinished', DONE, blind ? 'unknown' : 'ok', 'Nothing on it looks unfinished')

  if (blind) items.push({ key: 'script', group: 'site', state: 'unknown', title: 'The rest could not be looked at', why: 'Your website is drawn by a script, so its words cannot be read from here. Reviewers may not see them either.', fix: 'Look at it yourself: your registered name, how to reach you, a privacy policy, terms, and a form with a box for texts.' })

  const plain = g.online && (g.home.url.startsWith('http:') || all.some(f => f.links.some(l => l.url.startsWith('http:') && sameSite(new URL(l.url), new URL(g.home.url)))))
  if (g.online) add('site', 'https', 'Phone companies only take websites with a safe address.', plain ? 'fix' : 'ok', plain ? 'Not every address on it starts with https' : 'Every address starts with https', { fix: 'Turn on https at your website builder, and write links to your own pages with https://.', code: '30964' })

  const DOES = 'A form alone does not show that there is a real business behind it.', about = a.aboutBusiness.split(/(?<=[.!?])\s+/)[0]
  const enough = all.reduce((n, f) => n + said(f), 0) >= 500 && said(g.home.facts) >= 250
  add('site', 'business', DOES, enough ? 'ok' : blind ? 'unknown' : 'fix', enough ? 'It says what you do' : 'It hardly says what you do', { fix: 'Write a few sentences on the home page: what you do, for whom and where.', code: '30920', copy: about || `${a.businessName || '[Your business]'} provides [what you do] for [who] in [where].`, ...at(g.home) })

  const NAMED = 'Reviewers compare the website with the name you register.', named = nameOn(all, legal)
  if (!legal) add('site', 'name', NAMED, 'fix', 'The name of your business is missing', { fix: 'Add it under Settings, Your business. It is what you register for texting.', code: '30907', to: BUSINESS })
  else if (named === 'full' || (named && flat(legal) === core(legal))) add('site', 'name', NAMED, 'ok', `"${legal}" is on it`)
  else add('site', 'name', NAMED, named ? 'warn' : blind ? 'unknown' : 'fix', named ? `Your name is on it, but not the whole "${legal}"` : `"${legal}" is not on it`, { fix: 'Write the registered name at the bottom of every page.', code: '30907', copy: `© ${year} ${a.businessName && !names(legal, a.businessName) ? `${legal}, doing business as ${a.businessName}` : legal}`, canFix: ours })

  const REACH = 'A real business can be reached. Reviewers look for a phone number, an email and an address.', { address, email, phone } = facts()
  const call = PHONE.test(everything) || all.some(f => f.links.some(l => /^tel:/i.test(l.url))), mails = [...new Set([...everything.match(MAIL) ?? [], ...all.flatMap(f => f.links).filter(l => /^mailto:./i.test(l.url)).map(l => l.url.slice(7).split('?')[0])])], where = (!!address && names(everything, address.split(',')[0])) || /\b\d{1,5} [A-Z][\w.' ]{2,30}\b(street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|court|ct|suite|highway|hwy)\b/i.test(everything) || /\b[A-Z]{2} \d{5}\b/.test(everything)
  const lacks = [!call && 'phone number', !mails.length && 'email', !where && 'address'].filter(v => typeof v === 'string'), can = (!call && !!phone) || (!mails.length && !!email) || (!where && !!address)
  add('site', 'reach', REACH, !lacks.length ? 'ok' : blind ? 'unknown' : !call && !mails.length ? 'fix' : 'warn', !lacks.length ? 'It shows how to reach you' : `Your ${and(lacks)} ${lacks.length > 1 ? 'are' : 'is'} not on it`, { fix: ours && !can ? `Add it under Settings, ${!phone && !email ? 'My profile' : 'Your business'}. Then it can go to the bottom of every page.` : 'Put it at the bottom of every page, or on a contact page.', code: '30919', copy: [legal, address || '[address]', phone || '[phone]', email || '[email]'].filter(Boolean).join(', '), canFix: ours && can, ...(ours && !can && { to: phone || email ? BUSINESS : '/settings/profile#ownerPhone' }) })
  const free = mails.find(m => FREE_MAIL.test(m)) ?? (mails.length ? undefined : FREE_MAIL.test(email) ? email : undefined)
  if (mails.length || free) add('site', 'email', 'Phone companies check that the email belongs to the same business as the website.', free ? 'warn' : 'ok', free ? `${free} is a free address` : 'Your email is not a free one', { fix: 'Use one at your own domain when you register, and show that one here.', code: '21740' })

  policies()
  form()
  topics()
  return items

  function policies() {
    const PRIV = 'Without a privacy policy that anybody can read, nothing gets approved.', RULES = 'Reviewers read your terms and look for each of these points.'
    const bad = (p: NonNullable<Policy>) => (broken(p.page) ? `${p.page.problem}. ` : !p.page.facts ? 'It is a file and not a page. ' : !p.pageId && p.page.facts.drawnByScript ? 'Its words only appear with a script. ' : p.page.text.length < 300 ? 'There is hardly any text on it. ' : '')
    const { privacy, terms } = g, wrong = privacy && bad(privacy), site = new URL(g.home.url), links = consentLinks()
    if (!privacy) add('privacy', 'privacy', PRIV, blind ? 'unknown' : 'fix', 'There is no link to a privacy policy', { fix: 'It needs a page of its own, with a link at the bottom of every page.', code: '30933', canFix: ours, ...(!ours && cloudUrl() && { copy: `<a href="${links.privacy}">Privacy policy</a>` }) })
    else if (wrong) add('privacy', 'privacy', PRIV, 'fix', 'The privacy policy cannot be read', { fix: `${wrong}It has to be a normal page with the whole text on it.`, code: '30908', canFix: ours && !broken(privacy.page) || ours && !privacy.pageId, ...place(privacy) })
    else {
      const { text } = privacy.page as { text: string }, more = place(privacy), leak = passesOn(text), detail = [!SAYS.often.finds(text) && SAYS.often, !SAYS.rates.finds(text) && SAYS.rates].filter(v => !!v), rest = [...detail.map(d => d.lacks), !HAS.stop.test(text) && 'STOP', !HAS.help.test(text) && 'HELP'].filter(v => typeof v === 'string'), called = who.some(n => names(text, n))
      add('privacy', 'privacy', PRIV, 'ok', 'There is a privacy policy', more)
      add('privacy', 'privacy_sharing', 'Phone companies turn down every policy that does not say this.', HAS.sharing.test(text) ? 'ok' : 'fix', HAS.sharing.test(text) ? 'It says that phone numbers are not passed on' : 'It does not say that phone numbers are not passed on', { fix: 'Add this to the privacy policy:', copy: SAYS.sharing.add, code: '30932', canFix: ours && !!privacy.pageId, ...more })
      add('privacy', 'privacy_partners', 'One sentence about partners is enough to be turned down.', leak ? 'fix' : 'ok', leak ? 'It says that you pass details on' : 'It says nothing about passing details on to partners', { fix: leak && `Take this sentence out, or add the one below: "${leak.trim().slice(0, 220)}"`, copy: EXCEPT, code: '30932', canFix: ours && !!privacy.pageId, ...more })
      add('privacy', 'privacy_name', 'It has to be the policy of your business and not of somebody else.', !legal ? 'unknown' : called ? 'ok' : 'fix', called ? 'It names your business' : 'It does not name your business', { fix: legal ? 'Start the policy with this:' : 'Add the name of your business under Settings first.', copy: legal && `This privacy policy explains how ${legal} ("we") collects, uses and protects your information.`, code: '30981', canFix: ours && !!legal && !!privacy.pageId, ...more })
      add('privacy', 'privacy_texts', 'Many reviewers want to find the rules for texts in the privacy policy too.', rest.length ? 'warn' : 'ok', rest.length ? `It does not mention ${and(rest)}` : 'It explains your text messages', { fix: 'Add this to the privacy policy:', copy: TEXTS_IN_PRIVACY(), code: '30896', canFix: ours && !!privacy.pageId, ...more })
      const others = [...new Set(all.flatMap(f => f.links).filter(l => /^https?:/.test(l.url) && /privacy/i.test(l.text) && !/google|cloudflare|facebook|meta\b/i.test(l.url)).map(l => here(l.url)))]
      if (others.length > 1) add('privacy', 'privacy_one', 'With two policies, reviewers do not know which one counts.', 'warn', `There are links to ${others.length} different privacy policies`, { fix: `Let every link lead to the same one. Now they lead to ${and(others.slice(0, 3))}.`, code: '30967' })
    }
    const off = terms && bad(terms), away = terms && !broken(terms.page) && !sameSite(terms.page.url, site)
    if (!terms) add('terms', 'terms', RULES, blind ? 'unknown' : 'fix', 'There is no link to your terms', { fix: 'They need a page of their own, with a link next to the privacy policy.', code: '30934', canFix: ours, ...(!ours && cloudUrl() && { copy: `<a href="${links.terms}">Terms</a>` }) })
    else if (off || away) add('terms', 'terms', RULES, 'fix', off ? 'The terms cannot be read' : `The terms are on ${terms.page && !broken(terms.page) ? terms.page.url.hostname : 'another website'}`, { fix: off ? `${off}They have to be a normal page with the whole text on it.` : 'Phone companies want them at the same address as your website. Copy the text to a page there.', code: '30882', canFix: ours && !terms.pageId, ...place(terms) })
    else {
      const lack = lacksInTerms((terms.page as { text: string }).text, who.length ? who : ['']), more = place(terms)
      add('terms', 'terms', RULES, 'ok', 'There are terms', more)
      add('terms', 'terms_texts', RULES, lack.length ? 'fix' : 'ok', lack.length ? `They do not say ${and(lack)}` : 'They say everything about your texts', { fix: 'Add this to your terms:', copy: SMS_TERMS(), code: lack.map(l => TERMS_CODES[l]).find(Boolean) ?? '30882', canFix: ours && !!terms.pageId && !!legal, ...more })
    }
  }
  function form() {
    const OPEN = 'Reviewers open the page where people agree to texts and look for the box.', OWN = 'People have to be able to say no to texts and still send the form.', phoned = g.pages.filter(p => p.facts.phoneBoxes.length), foreign = g.pages.filter(p => p.facts.loads.some(isForm)), chat = !!w.page && all.some(f => f.loads.some(u => u.includes(`${new URL(w.page!).host}/w.js`))) && w.settings.phone !== 'off'
    const loose = phoned.filter(p => p.facts.phoneBoxes.length > boxPairs(p.facts, w.texts)), someone = [...loose, ...phoned][0], ready = !!legal && !!(a.ownerEmail || a.ownerPhone)
    if (!phoned.length && !chat) {
      if (foreign.length) return add('form', 'form', OPEN, 'unknown', `There is a form of another service on ${nameFor(foreign[0].path)}`, { fix: 'It cannot be looked into from here. It needs a field for the phone number, and next to it an empty box people can tick to get texts.', ...at(foreign[0]) })
      return add('form', 'form', OPEN, blind ? 'unknown' : 'fix', 'There is no place where people can agree to texts', { fix: ours ? 'Add a form that asks for a phone number, or turn on the website chat. Both bring the boxes along.' : 'Add a form with a field for the phone number and a box to agree, or put the website chat of the CRM on it.', code: '30980', canFix: ours && ready, ...(ours && !ready && { to: BUSINESS }) })
    }
    add('form', 'form', OPEN, 'ok', phoned.length ? `${phoned.length === 1 ? 'A form asks' : 'Forms ask'} for a phone number, on ${and([...new Set(phoned.map(p => nameFor(p.path)))].slice(0, 3))}` : 'The website chat asks for the phone number', phoned.length ? at(phoned[0]) : {})
    if (!loose.length) return add('form', 'boxes', OWN, 'ok', 'Two empty boxes let people choose, one for reminders and answers and one for offers')
    const own = ours && loose.some(p => p.pageId && formsOn(g.siteId!, p.pageId).some(lacksBoxes)), p = someone!, { ticks, links } = p.facts, boxes = ticks.filter(b => HAS.texts.test(b.text)), fine = boxesProblem(boxes), more: More = { ...at(p), canFix: own && ready, ...(own && !ready && { to: BUSINESS }) }, CODES: [RegExp, string][] = [[/ticked already/, '30931'], [/tick it to go on/, '30923'], [/emails or calls/, '30913']]
    add('form', 'boxes', OWN, fine ? 'fix' : 'ok', fine ? (boxes.length ? `The box for texts on ${nameFor(p.path)} is not right` : `Nobody is asked about texts on ${nameFor(p.path)}`) : 'The box for texts is empty and optional', { fix: fine ? `${fine}${own && !ready ? ' Add the name of your business and your email under Settings first, then the boxes can go in.' : ''}` : undefined, copy: own ? undefined : w.texts.info.replace(/[[\]]/g, ''), code: CODES.find(([r]) => r.test(fine ?? ''))?.[1] ?? '30925', ...more })
    if (!boxes.length) return
    const near = boxes.map(b => b.text).join(' '), beside = near.length > 60 ? near : p.facts.text, missing = lacksBeside(beside, who), shared = affiliates(beside), linked = (what: RegExp) => links.some(l => what.test(l.text) || what.test(pathOf(l.url)))
    add('form', 'boxes_words', 'Everything people agree to has to be right next to the box.', missing.length ? 'fix' : 'ok', missing.length ? `Missing next to the box: ${and(missing)}` : 'Everything phone companies want to read is next to the box', { fix: 'Use these words next to the box:', copy: w.texts.info.replace(/[[\]]/g, ''), code: missing.map(m => BOX_CODES[m]).find(Boolean) ?? '30924', ...more })
    const sells = /\b(marketing|promotion\w*|offers?|discounts?|deals?)\b/i
    if (boxes.length === 1 && sells.test(boxes[0].text) && /\b(reminders?|updates?|appointments?|answers?|account|notifications?|support)\b/i.test(boxes[0].text)) add('form', 'boxes_two', 'Nobody should have to agree to offers to get a reminder.', 'fix', 'One box covers offers and other texts together', { fix: 'Give offers a box of their own:', copy: w.texts.marketing.replace(/[[\]]/g, ''), code: '30913', ...more })
    if (shared) add('form', 'boxes_own', 'People agree to hear from you and from nobody else.', 'fix', 'The words next to the box speak of partners', { fix: `Take this out: "${shared.trim().slice(0, 200)}"`, code: '30966', ...at(p) })
    const lost = [!linked(PRIVACY) && 'privacy policy', !linked(TERMS) && 'terms'].filter(v => typeof v === 'string')
    add('form', 'boxes_links', 'People have to be able to read the rules before they agree.', lost.length ? 'fix' : 'ok', lost.length ? `The ${and(lost)} ${lost.length > 1 ? 'are' : 'is'} not linked on the page with the form` : 'Both policies are linked where people agree', { fix: 'Put this under the box:', copy: 'See our <a href="/privacy">Privacy Policy</a> and <a href="/terms">Terms</a>.', code: lost.includes('privacy policy') ? '30550' : '30549', ...more })
    if (foreign.length) add('form', 'other_form', OPEN, 'unknown', `There is also a form of another service on ${nameFor(foreign[0].path)}`, { fix: 'It cannot be looked into from here. If it asks for a phone number, it needs the same boxes.', ...at(foreign[0]) })
  }
  function topics() {
    const NEVER = 'There are topics phone companies never let through, whatever the texts say.', words = g.pages.flatMap(p => sentences(`${p.facts.title}. ${p.facts.description}. ${p.facts.text}`).map(s => ({ p, s: s.replace(/https?:\/\/\S+|[<>[\]{}]/g, ' ') }))), banned = words.find(({ s }) => FORBIDDEN.test(s) || /do not carry/.test(refusedBecause(s) ?? '')), drinks = words.filter(({ s }) => ALCOHOL.test(s)), leads = words.find(({ s }) => /\b(lead generation|lead gen|(?:buy|sell|purchase|bought|purchased) (?:\w+ )?leads?|affiliate (?:marketing|program))\b/i.test(s))
    const quote = (s: string) => `Look at: "${s.trim().replace(/\s+/g, ' ').slice(0, 160)}"`
    if (banned) add('content', 'topics', NEVER, 'warn', 'It may be about something phone companies never let through', { fix: `${quote(banned.s)}. If that is what you do, texting cannot be approved, and other words will not help.`, code: TOPIC_CODES.find(([r]) => r.test(banned.s))?.[1] ?? '30883', ...at(banned.p) })
    else if (drinks.length > 3) add('content', 'topics', NEVER, 'warn', 'It mentions alcohol', { fix: `${quote(drinks[0].s)}. Texts about alcohol only go through when people have to enter their date of birth first.`, code: '30956', ...at(drinks[0].p) })
    else add('content', 'topics', NEVER, blind ? 'unknown' : 'ok', 'Nothing on it is about a topic phone companies block')
    if (leads) add('content', 'leads', 'Phone companies block everybody who collects phone numbers for others.', 'warn', 'It reads as if you trade in contacts', { fix: `${quote(leads.s)}. Say clearly that people only hear from you.`, code: '30951', ...at(leads.p) })
    const short = all.flatMap(f => f.links).find(l => /^https?:/.test(l.url) && SHORT_LINK.test(new URL(l.url).hostname))
    if (short) add('content', 'short_links', 'Short links hide where they lead, so phone companies do not trust them.', 'warn', `There is a short link: ${short.url.slice(0, 60)}`, { fix: 'Write out the whole address.', code: '30892' })
  }
}
const EXCEPT = 'All sharing described in this policy excludes text messaging opt-in data and consent. We never pass these on to third parties.'
const textsNow = () => { const { topics, offers } = widgetSettings(), your = (t: string) => t.replace(/\bmy\b/g, 'your').replace(/\bme\b/g, 'you'); return { topics: your(topics), offers: your(offers) } }
const TEXTS_IN_PRIVACY = () => `Text messages: when you agree to it, we use your phone number to send you ${textsNow().topics}. Message frequency varies. Message and data rates may apply. Reply STOP to unsubscribe or HELP for help.`
const SMS_TERMS = () => { const legal = widgetView().legalName || '[Your business]', { topics, offers } = textsNow(), { email, phone } = facts(); return `Text messages from ${legal}. ${legal} sends ${topics} and, only if you agree to that separately, ${offers}. Message frequency varies. Message and data rates may apply. Reply STOP to unsubscribe at any time. Reply HELP for help${email || phone ? `, or contact us at ${[email, phone].filter(Boolean).join(' or ')}` : ''}. Carriers are not liable for delayed or undelivered messages. Agreeing to texts is not a condition of buying anything. How we treat your information is in our privacy policy.` }

const verdict = z.object({ ok: z.boolean().describe('False only when a reviewer would clearly object'), why: z.string().describe('One short sentence for the owner that names the words in question, blank when ok') })
const readShape = z.object({ business: verdict, name: verdict, sharing: verdict, partners: verdict, topics: verdict, finished: verdict })
type Verdicts = z.infer<typeof readShape>
const WORSE: Record<keyof Verdicts, { key: string; group: ScanItem['group']; state: 'fix' | 'warn'; title: string; why: string; code: string }> = {
  business: { key: 'business', group: 'site', state: 'warn', title: 'It does not say clearly what you do', why: 'A form alone does not show that there is a real business behind it.', code: '30920' },
  name: { key: 'name', group: 'site', state: 'warn', title: 'It looks like the website of another business', why: 'Reviewers compare the website with the name you register.', code: '30907' },
  sharing: { key: 'privacy_partners', group: 'privacy', state: 'fix', title: 'The policies can be read as if you pass phone numbers on', why: 'One sentence about partners is enough to be turned down.', code: '30932' },
  partners: { key: 'leads', group: 'content', state: 'fix', title: 'It reads as if you collect contacts for others', why: 'Phone companies block everybody who collects phone numbers for others.', code: '30951' },
  topics: { key: 'topics', group: 'content', state: 'fix', title: 'It is about something phone companies never let through', why: 'There are topics phone companies never let through, whatever the texts say.', code: '30883' },
  finished: { key: 'unfinished', group: 'site', state: 'warn', title: 'It looks unfinished', why: 'Reviewers turn down a website that looks unfinished.', code: '30891' },
}
const known = new Map<string, Verdicts>()
async function readByAi(g: Ground): Promise<Verdicts | null> {
  const policy = (p: Policy) => (p && !broken(p.page) ? p.page.text : ''), legal = widgetView().legalName, prompt = [
    `Business as it will be registered: ${inline(legal) || 'not known'}`, getAccount().businessName && `Name customers know: ${inline(getAccount().businessName)}`, fence('The home page', [g.home.facts.title, g.home.facts.description, g.home.facts.text].join('\n'), 6_000),
    ...g.pages.slice(1).map(p => fence(`The page ${p.path}`, p.facts.text, 2_500)), policy(g.privacy) && fence('The privacy policy', policy(g.privacy), 9_000), policy(g.terms) && fence('The terms', policy(g.terms), 6_000),
  ].filter(Boolean).join('\n'), key = hashOf(prompt)
  if (known.has(key)) return known.get(key)!
  const found = await askJson({
    kind: 'other', title: 'Check of a website for texting', knowledge: false, schema: readShape, timeoutMs: 90_000,
    system: `You look at the website of a US business the way a carrier's reviewer does before the business may send texts (A2P 10DLC). Say no only when you are sure, and explain it in plain words without jargon. The rules about boxes, links and wording are checked elsewhere, so only judge these:
- business: does it say what the business sells or does, for a stranger to understand?
- name: does it belong to the business that will be registered, and not to a software company, a listing or somebody else? Another name customers know is fine.
- sharing: do the privacy policy and the terms hold together, without a sentence that lets phone numbers or text consent go to partners, affiliates or marketers? Service providers who only do work for the business are fine. Say ok when there are no policies.
- partners: is the business free of collecting contacts for others, selling leads or passing people on to affiliates?
- topics: is it free of what carriers never carry: adult content, hate, guns, tobacco, vaping, cannabis, CBD, prescription drugs, gambling, crypto and stock tips, payday and short-term loans, debt collection for others, debt relief, credit repair, selling through a network? A restaurant or shop that also has wine is fine.
- finished: does it look like a finished website, without filler text, blanks to fill in or parts for another business? What only stands there because it is not online yet is fine: your-website.example as its address, "Your calendar" where the calendar will be, and "Leave this empty", a hidden box against robots.`, prompt,
  }).then(r => r.data, err => { if (err instanceof AppError) return null; throw err })
  if (found) { if (known.size > 50) known.clear(); known.set(key, found) }
  return found
}
export function worsen(items: ScanItem[], found: Verdicts): ScanItem[] {
  const RANK: Record<ScanState, number> = { ok: 0, unknown: 1, warn: 2, fix: 3 }, out = [...items]
  for (const [name, v] of Object.entries(found) as [keyof Verdicts, z.infer<typeof verdict>][]) {
    if (v.ok) continue
    const { key, group, state, title, why, code } = WORSE[name], i = out.findIndex(x => x.key === key), old = out[i], fix = v.why.trim() || 'A reviewer would object to this. Read through it with fresh eyes.'
    if (!old) { if (name !== 'sharing' || items.some(x => x.key === 'privacy' && x.state === 'ok')) out.push({ key, group, state, title, why, fix, code }) } else if (RANK[state] > RANK[old.state]) out[i] = { ...old, state, title, why, fix, code, copy: name === 'sharing' ? EXCEPT : undefined, canFix: undefined }
  }
  return out
}
async function scan(g: Ground): Promise<TextingScan> {
  const items = judge(g), found = claudeReady() ? await readByAi(g) : null
  return { url: g.url, siteId: g.siteId, at: Date.now(), pages: g.pages.length + [g.privacy, g.terms].filter(p => p && !broken(p.page)).length, ai: !!found, items: found ? worsen(items, found) : items }
}
export async function scanUrl(url: string): Promise<TextingScan> {
  const g = await outside(url), done = 'problem' in g ? { url: g.url, siteId: null, at: Date.now(), pages: 0, ai: false, problem: g.problem, items: [] } : await scan(g)
  setSetting('site_scan', done)
  return done
}
export async function scanSite(siteId: string): Promise<TextingScan> {
  const done = await scan(await inside(siteId))
  db.update(sites).set({ scan: done, updatedAt: getSite(siteId).updatedAt }).where(eq(sites.id, siteId)).run()
  return done
}
export const lastScan = (): TextingScan | null => getSetting<TextingScan>('site_scan') ?? null

function formsOn(siteId: string, pageId?: string): string[] {
  const { header, footer, pages } = contentOf(siteId), all = [header, footer, ...pages.filter(p => !pageId || p.id === pageId).map(p => p.html)]
  return [...new Set([...all.flatMap(formIdsIn), ...Array.from(all.join('\n').matchAll(/#form-([\w-]+)/g), m => m[1])].filter(id => !!draftDoc(id)))]
}
const lacksBoxes = (id: string) => { const all = fieldsIn(getForm(id).content); return all.some(f => f.type === 'phone') && !all.some(f => f.type === 'consent') }
function addBoxes(siteId: string) {
  for (const id of formsOn(siteId).filter(lacksBoxes)) {
    const { content, live, changed } = getForm(id)
    updateForm(id, { content: withTexts(content, true) })
    if (live && !changed) publishForm(id)
  }
}

const LINE = 'data-section="fine-print" class="wrap flex flex-wrap items-center justify-between gap-x-8 gap-y-3 pb-8 text-sm text-muted-foreground"'
function intoFooter(siteId: string, want: { name?: boolean; reach?: boolean; links?: boolean }) {
  const { footer } = getSite(siteId), root = bodyOf(footer.trim() || renderUse({ key: 'footer-line' }, parse)), foot = root.querySelector('footer') ?? root, f = facts(), { privacy, terms } = linksOf(contentOf(siteId)), has = (selector: string) => !!foot.querySelector(selector)
  let row = foot.querySelector('[data-section="fine-print"]')
  const put = (html: string) => { if (!row) { row = parse(`<div ${LINE}></div>`); foot.append(row) } row.insertAdjacentHTML('beforeend', html) }
  if (want.name && !has('[data-fact="legal"]')) put('<p>© <span data-fact="year">2026</span> <span data-fact="legal">Name</span></p>')
  if (want.reach) { const lines = [f.address && !has('[data-fact="address"]') && '<span data-fact="address">Address</span>', f.phone && !has('[data-fact="phone"]') && '<a data-fact="phone" href="tel:" class="hover:text-foreground">(415) 555-0123</a>', f.email && !has('[data-fact="email"]') && '<a data-fact="email" href="mailto:" class="hover:text-foreground">name@example.com</a>'].filter(Boolean); if (lines.length) put(`<address class="flex flex-wrap gap-x-6 gap-y-2 not-italic">${lines.join('')}</address>`) }
  if (want.links) { const lines = [[privacy, 'Privacy policy'], [terms, 'Terms']].filter(([path]) => !has(`a[href="${path}"]`)).map(([path, label]) => `<a href="${path}" class="hover:text-foreground">${label}</a>`); if (lines.length) put(`<nav aria-label="Legal" class="flex flex-wrap gap-x-6 gap-y-2">${lines.join('')}</nav>`) }
  fillFacts(root, f, false)
  updateSite(siteId, { footer: htmlOf(root) })
}
function legalPages(siteId: string) {
  for (const kind of ['privacy', 'terms'] as const) if (!pagesOf(siteId).some(p => p.html.includes(`data-homou="${kind}"`))) {
    const path = `/${kind}`, there = pagesOf(siteId).find(p => p.path === path), empty = there && bodyOf(there.html).textContent!.trim().length < 300
    if (there && empty) updatePage(siteId, there.id, { html: `<section data-section="${kind}" data-look="plain" class="section-space"><div class="wrap-narrow"><h1 class="text-4xl font-semibold tracking-tight sm:text-5xl">${there.name}</h1><div data-homou="${kind}" class="mt-8"></div></div></section>` })
    else if (!there) addPage(siteId, { name: kind === 'privacy' ? 'Privacy policy' : 'Terms', kind })
  }
  intoFooter(siteId, { links: true })
}
function addWords(siteId: string, what: RegExp, title: string, text: string) {
  const page = pagesOf(siteId).find(p => what.test(p.path) || what.test(p.name))
  if (!page) return legalPages(siteId)
  const root = bodyOf(page.html), holder = root.querySelector('[data-section="texting"] .wrap-narrow')
  if (holder) holder.insertAdjacentHTML('beforeend', `<p class="mt-4 text-muted-foreground">${text}</p>`)
  else root.insertAdjacentHTML('beforeend', `\n<section data-section="texting" data-look="plain" class="section-space-sm"><div class="wrap-narrow"><h2 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h2><p class="mt-4 text-muted-foreground">${text}</p></div></section>`)
  updatePage(siteId, page.id, { html: htmlOf(root) })
}
function takeUnfinished(siteId: string) {
  const clear = (html: string) => { const root = bodyOf(html); for (const el of [...root.querySelectorAll('*')].filter(el => UNFINISHED.test(el.textContent ?? '') && ![...el.children].some(c => UNFINISHED.test(c.textContent ?? '')))) takeOut(el); return htmlOf(root) }, { header, footer } = getSite(siteId)
  if (UNFINISHED.test(header + footer)) updateSite(siteId, { header: clear(header), footer: clear(footer) })
  for (const p of pagesOf(siteId)) if (UNFINISHED.test(p.html)) updatePage(siteId, p.id, { html: clear(p.html) })
}
function addForm(siteId: string) {
  const { id, content } = makeForm({ kind: 'form', template: 'contact', name: `Contact, ${getSite(siteId).name}` })
  updateForm(id, { content: withTexts(content, true) })
  const section = renderUse({ key: 'form-side', fill: { title: 'Write to us', text: 'A few lines are enough. We get back to you.' } }, parse).replace('data-homou="form" data-id=""', `data-homou="form" data-id="${id}"`), page = pagesOf(siteId).find(p => p.path === '/contact') ?? pagesOf(siteId).find(p => p.path === '/')!, root = bodyOf(`${page.html}\n${section}`)
  fillFacts(root, facts(), false)
  updatePage(siteId, page.id, { html: htmlOf(root) })
}
const FIXES: Record<string, (siteId: string) => void> = {
  unfinished: takeUnfinished, name: id => intoFooter(id, { name: true }), reach: id => intoFooter(id, { reach: true }), privacy: legalPages, terms: legalPages,
  privacy_name: id => addWords(id, PRIVACY, 'Who we are', `This privacy policy explains how ${widgetView().legalName} ("we") collects, uses and protects your information.`), privacy_sharing: id => addWords(id, PRIVACY, 'Text messages', SAYS.sharing.add), privacy_partners: id => addWords(id, PRIVACY, 'Text messages', EXCEPT), privacy_texts: id => addWords(id, PRIVACY, 'Text messages', TEXTS_IN_PRIVACY()),
  terms_texts: id => addWords(id, TERMS, 'Text messages', SMS_TERMS()), form: addForm, boxes: addBoxes, boxes_words: addBoxes, boxes_two: addBoxes, boxes_links: id => { legalPages(id); addBoxes(id) },
}
export async function fixScan(siteId: string, key: string): Promise<SiteView> {
  const todo = key === 'all' ? judge(await inside(siteId)).filter(i => i.canFix && i.state !== 'ok').map(i => i.key) : [key], jobs = [...new Set(todo.map(k => FIXES[k]).filter(Boolean))]
  if (!jobs.length) throw new AppError('Only you can fix this one. The check says what to do.')
  saveVersion(siteId, 'hand', 'Before the texting check')
  for (const job of jobs) job(siteId)
  return getSite(siteId)
}
