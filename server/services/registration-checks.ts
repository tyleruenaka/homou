import { z } from 'zod'
import { needText } from '../../shared/needs.ts'
import { checklistFor, domainOf, FREE_MAIL, isLink, kindOf, pathOf, problemsIn, STEPS, useCaseLabel, type ChecklistPoint, type Place, type RegistrationCheck, type RegistrationForm, type RegistrationTexts } from '../../shared/registration.ts'
import { refusedBecause, type OptInFacts, type SiteCheck } from '../../shared/widget.ts'
import { askJson, claudeReady } from '../ai/client.ts'
import { fence, inline } from '../ai/voice.ts'
import { AppError } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { cloudUrl } from '../providers/cloud.ts'
import { getWeb, sameSite, takeApart, whyNot } from '../providers/web.ts'
import type { SiteFacts } from '../providers/site-reader.ts'
import { isForm } from './site-check.ts'
import { legalOf, showsLink, showsPhone, tradeOf } from './registration-texts.ts'

/** What reviewers look at, looked at first. Each one stops the sending unless it says "warn". */

const flat = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const core = (name: string) => flat(name).replace(/( (llc|l l c|inc|incorporated|ltd|limited|corp|corporation|co|company|pllc|llp|pc))+$/, '')
export const names = (text: string, name: string) => !!name && ` ${flat(text)} `.includes(` ${flat(name)} `)
export const and = (list: string[]) => new Intl.ListFormat('en', { type: 'conjunction' }).format(list)

export const HAS = {
  texts: /\b(text messages?|texts?|sms)\b/i, often: /\b(message|msg|text|sms)\w*\s+frequency|\bfrequency (may |can )?var|\bmessages? (per|a|each) (month|week|day)|\brecurring (text )?messages/i, rates: /\b(message|msg)s?\s*((and|&)\s*)?data rates/i,
  help: /\bHELP\b/, stop: /\bSTOP\b/, liable: /\bcarriers? (are|is) not (liable|responsible)/i,
  /** "We do not share mobile numbers", in any order. */
  sharing: { test: (text: string) => text.split(/(?<=[.!?;])\s+/).some(s => /\b(mobile|phone|sms|text|opt-?in)/i.test(s) && /\b(shar|s[eo]l[dl]|rent|disclos|transfer)/i.test(s) && /\b(not|never|no|exclud\w+|won['’]t|without)\b/i.test(s)) },
}
export const BLANK = /\{[^{}]*\}|\{\{|lorem ipsum|\byour (business|company|brand)( name)?\b|\[(your |the )?(business|company|brand|website|url)[^\][]*\]|\bexample\.(com|org)\b|\bxxx+\b/i
export const SHORT_LINK = /\b(?:https?:\/\/)?(bit\.ly|tinyurl\.com|goo\.gl|t\.co|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|rb\.gy|tiny\.cc|lnkd\.in|t\.ly|bl\.ink|short\.io)\b/i
const AFFILIATE = /\b(affiliates?|third.part(y|ies)|partners?|purchased (lists?|leads?|numbers?)|bought (lists?|leads?)|rented lists?|lead generation|lead gen)\b/i
/** Saying that you do not do it is what reviewers want to read. */
const DENIED = /\b(not|never|no|nor|without|don['’]t|won['’]t)\b/i
export const affiliates = (text: string) => text.split(/(?<=[.!?;])\s+/).find(s => AFFILIATE.test(s) && !DENIED.test(s))
export const FORBIDDEN = /\b(sex(ual)? (toys?|services?)|strip club|hemp|delta.?8|hookah|cigarettes?|rifles?|pistols?|silencers?|lotter(y|ies)|raffles?|slot machines?|sportsbook|title loans?|cash advances?|short.term loans?|forex|stock (tips|alerts)|penny stocks?|student loan forgiveness|debt (settlement|reduction)|fix your credit|work from home|multi.?level|mlm|oxycodone|xanax|adderall)\b/i
export const ALCOHOL = /\b(alcohol\w*|liquor|whiskey|vodka|beers?|wines?|cocktails?|brewer(y|ies)|winer(y|ies))\b/i
const OFFERS = /\b(\d+ ?%|percent|off|offers?|discounts?|deals?|sale|special|save|promo\w*|free|coupon|new times|book yours|limited(?! to))\b|\[(offer|discount|deal|promotion)/i
const ENGLISH = new Set('the to and you your for of is on at reply we in with a an or by from this that are be can get our text texts texting message messages stop help if as it their who people them'.split(' '))
const isEnglish = (text: string) => { const w = text.toLowerCase().match(/\p{L}+/gu) ?? []; return !w.length || (w.filter(x => ENGLISH.has(x)).length / w.length > 0.14 && (text.match(/[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/gu)?.length ?? 0) < text.length * 0.02) }
export const PARKED = /\b(domain (name )?(is|may be) for sale|buy this domain|this domain is parked|parked (free|domain)|coming soon|under construction|website is not yet available)\b/i

export type Page = { problem: string } | { url: URL; facts: SiteFacts | null; /** A picture or a PDF. */ text: string }
export async function open(address: string): Promise<Page> {
  try {
    const reply = await getWeb(address), why = whyNot(reply)
    if (why) return { problem: why }
    if (/pdf/.test(reply.type)) return { url: reply.url, facts: null, text: (await takeApart({ what: 'pdf', data: reply.body })).pages.join('\n') }
    if (/^image\//.test(reply.type)) return { url: reply.url, facts: null, text: '' }
    const facts = await takeApart({ what: 'site', data: reply.body, type: reply.type, url: reply.url.href })
    return { url: reply.url, facts, text: `${facts.title} ${facts.text}` }
  } catch (err) { if (err instanceof AppError) return { problem: err.message }; throw err }
}
export const broken = (p: Page | null): p is { problem: string } => !!p && 'problem' in p

/** A form of another service stands in a frame. Reviewers see it as part of the page, so it is read as part of it. */
export async function withFrame(page: Page): Promise<Page> {
  if (broken(page) || !page.facts || page.facts.phoneBoxes.length) return page
  for (const address of page.facts.frames.filter(isLink).slice(0, 5)) {
    const inside = await open(address)
    if (!broken(inside) && inside.facts?.phoneBoxes.length) return { ...page, text: `${page.text} ${inside.text}`, facts: { ...inside.facts, links: [...page.facts.links, ...inside.facts.links] } }
  }
  return page
}

export const boxesProblem = (boxes: SiteFacts['ticks']) => (!boxes.length ? 'There is no box to agree to texts on that page. The phone field alone is not a yes.' : boxes.some(b => b.checked) ? 'The box is ticked already. It has to be empty.' : boxes.some(b => b.required) ? 'People have to tick it to go on. It has to be optional.' : boxes.some(b => /\b(emails?|calls?)\b/i.test(b.text) && !/\bmessage and data\b/i.test(b.text.replace(HAS.rates, ''))) && boxes.some(b => /\b(emails? and|and emails?|emails?, |calls? and|, calls?)\b/i.test(b.text)) ? 'The same box also stands for emails or calls. Give texts their own.' : null)
const said = (list: (string | false)[]) => list.filter(v => typeof v === 'string')
const nameless = (text: string, who: string[]) => !who.some(n => names(text, n)) && 'your business name'
export const lacksBeside = (near: string, who: string[]) => said([nameless(near, who), !HAS.texts.test(near) && '"text messages"', !HAS.often.test(near) && 'how often you text', !HAS.rates.test(near) && 'that message and data rates may apply', !HAS.help.test(near) && 'HELP', !HAS.stop.test(near) && 'STOP'])
export const lacksInTerms = (text: string, who: string[]) => said([nameless(text, who), !HAS.texts.test(text) && 'what you text about', !HAS.often.test(text) && 'how often you text', !HAS.rates.test(text) && 'that message and data rates may apply', !HAS.help.test(text) && 'HELP', !HAS.stop.test(text) && 'STOP', !HAS.liable.test(text) && 'that carriers are not liable for late or lost messages', !/privacy/i.test(text) && 'a link to the privacy policy'])

/** Looks at everything once. `facts`: how people agree in the chat form, null while that is not online. `site`: what was found on the website just now. */
export async function runChecks(f: RegistrationForm, t: RegistrationTexts, facts: OptInFacts | null, site: SiteCheck | null, part1Known: boolean): Promise<RegistrationCheck[]> {
  const chat = f.setup === 'chat', legal = legalOf(f), trade = tradeOf(f), list: RegistrationCheck[] = []
  const at = (step: 'texts' | 'wording' | 'business' | 'person', field?: keyof RegistrationForm): Place => ({ step, field }), widget: Place = { url: '/settings/widget' }
  const own = (field: 'description' | 'samples' | 'flow' | 'confirmation'): Place => (chat ? at('texts', 'service') : field === 'description' || field === 'samples' ? at('texts', field) : at('wording', field))
  const add = (key: string, title: string, problem: string | null | undefined | false, place?: Place, extra: Partial<RegistrationCheck> = {}) => { list.push(problem ? { key, title, state: 'fix', text: problem, place, ...extra } : { key, title, state: 'ok', text: '' }) }
  const warn = (key: string, title: string, text: string, place?: Place, extra: Partial<RegistrationCheck> = {}) => { list.push({ key, title, state: 'warn', text, place, ...extra }) }

  // ---- What is written ----
  const every: [string, string, Place][] = [['the description', t.description, own('description')], ...t.samples.map((s, i): [string, string, Place] => [`sample ${i + 1}`, s, own('samples')]), ['how people agree', t.flow, own('flow')], ['the confirmation', t.confirmation, own('confirmation')]]
  // Twilio has the business already, except for what only a company on a stock exchange fills in.
  const steps = STEPS.filter(s => (s.part === 1 ? (!part1Known || s.key === 'business') && s.key !== 'verify' : s.key === 'texts' || s.key === 'wording'))
  const missing = steps.flatMap(s => Object.entries(problemsIn(f, s.key)).filter(([field]) => !part1Known || s.part === 2 || ['exchange', 'ticker', 'listedEmail'].includes(field)).map(([field, why]) => ({ step: s, field, why: why! })))[0]
  add('complete', 'Everything is filled in and long enough', missing && `${'manual' in missing.step && !chat ? missing.step.manual : missing.step.label}: ${missing.why}`, missing && { step: missing.step.key, field: missing.field as keyof RegistrationForm })
  add('names', 'The description names your business', !names(t.description, legal) ? `"${legal || 'Your legal name'}" is not in it.` : trade !== legal && !names(t.description, trade) ? `"${trade}", the name customers know, is not in it.` : null, own('description'))
  const blank = every.find(([, text]) => BLANK.test(text))
  add('blanks', 'No template text is left', blank && `${blank[0][0].toUpperCase()}${blank[0].slice(1)} still says "${BLANK.exec(blank[1])![0]}".`, blank?.[2])
  const twin = every.flatMap((a, i) => every.slice(i + 1).map(b => [a, b] as const)).find(([a, b]) => { const [x, y] = [flat(a[1]), flat(b[1])]; return x.length > 15 && y.length > 15 && (x === y || x.includes(y) || y.includes(x)) })
  add('different', 'Every text is a different one', twin && `The same words stand in ${twin[0][0]} and in ${twin[1][0]}.`, twin?.[1][2])
  const foreign = every.find(([, text]) => !isEnglish(text) && text.length > 60) ?? (isEnglish(every.map(e => e[1]).join(' ')) ? undefined : every[0])
  add('english', 'Everything is in English', foreign && `Reviewers only read English. Look at ${foreign[0]}.`, foreign?.[2])
  const nameless = t.samples.findIndex(s => !names(s, legal) && !names(s, trade) && !names(s, core(trade)) && !names(s, core(legal))), endless = t.samples.findIndex(s => !HAS.stop.test(s))
  add('samples', 'Every sample names your business and has STOP', nameless >= 0 ? `Sample ${nameless + 1} doesn't name your business.` : endless >= 0 ? `Sample ${endless + 1} doesn't say how to stop.` : null, own('samples'), { ...(endless >= 0 && nameless < 0 && { copy: 'Reply STOP to opt out.' }) })
  const sells = t.samples.map(s => OFFERS.test(s)), kind = kindOf(f), both = ['LOW_VOLUME', 'MIXED'].includes(kind) && (chat || every.some(([, text]) => OFFERS.test(text))), first = both && t.samples.length > 1 && sells.every(Boolean) ? 'Both samples are offers. Make one a reminder or an answer.' : both && !sells.some(Boolean) ? 'There is no offer in the samples. Make the first one an offer.' : kind === 'MARKETING' && !sells.some(Boolean) ? 'Neither sample is an offer.' : !both && !['MARKETING', 'SOLE_PROPRIETOR'].includes(kind) && sells.some(Boolean) ? `Sample ${sells.indexOf(true) + 1} looks like an offer, and "${useCaseLabel(kind)}" may not have any.` : null
  const samplesAt = list.length
  if (first) warn('fit', 'The samples fit the kind of campaign', first, own('samples'))
  else add('fit', 'The samples fit the kind of campaign', null)
  const link = showsLink(t.samples), phone = showsPhone(t.samples)
  add('ticked', 'Links and phone numbers are declared right', t.links && !link ? 'You ticked "Links", but no sample shows one.' : !t.links && link ? 'A sample shows a link. Tick "Links" too.' : t.phones && !phone ? 'You ticked "Phone numbers", but no sample shows one.' : !t.phones && phone ? 'A sample shows a phone number. Tick "Phone numbers" too.' : null, at('texts', t.links !== link ? 'links' : 'phones'))
  const urls = [...every.map(e => e[1]), t.website, t.privacyUrl, t.termsUrl, t.formUrl], shortened = urls.map(u => SHORT_LINK.exec(u)?.[0]).find(Boolean), plain = urls.find(u => /http:\/\//i.test(u))
  add('links', 'Links are written out and start with https', shortened ? `${shortened} hides where a link goes. Write out the full address.` : plain ? 'One link starts with http. Reviewers only take https.' : null, own('samples'))

  // ---- What is online ----
  const [home, form, privacy, terms] = await Promise.all([
    isLink(t.website) ? open(t.website) : null, isLink(t.formUrl) ? open(t.formUrl).then(withFrame) : null, isLink(t.privacyUrl) ? open(t.privacyUrl) : null, isLink(t.termsUrl) ? open(t.termsUrl) : null,
  ])
  const website = at('texts', 'website'), blind = !!home && !broken(home) && !!home.facts?.drawnByScript, homeText = home && !broken(home) ? home.text : ''
  add('opens', 'Your website opens for everyone', !home ? 'There is no website address yet.' : broken(home) ? `${home.problem}.` : PARKED.test(home.text) && home.text.length < 3_000 ? 'It looks like a page that is not finished yet.' : home.text.length < 600 && /\b(sign in|log ?in|password)\b/i.test(home.text) ? 'It asks for a sign-in.' : !sameSite(home.url, new URL(t.website)) && domainOf(home.url.href).split('.').at(-2) !== domainOf(t.website).split('.').at(-2) ? `It leads to ${domainOf(home.url.href)}, another address. Enter that one if it is yours.` : null, website)
  const { ownerPhone, ownerEmail, address } = getAccount(), digits = (v: string) => v.replace(/\D/g, '').slice(-10), front = site?.items.find(i => i.key === 'name')
  const named = names(homeText, legal) || names(homeText, core(legal)) || names(homeText, trade) || front?.state === 'ok'
  const reach = (!!digits(ownerPhone) && digits(homeText.match(/[\d().+ -]{10,}/g)?.join(' ') ?? '').length > 0 && homeText.replace(/\D/g, '').includes(digits(ownerPhone))) || (!!ownerEmail && homeText.toLowerCase().includes(ownerEmail.toLowerCase())) || /[\w.+-]@[\w-]+\.\w{2,}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/.test(homeText) || (!!address && names(homeText, address.split(',')[0])) || (home && !broken(home) && home.facts?.links.some(l => /^(tel|mailto):/i.test(l.url) || /contact/i.test(l.text)))
  if (blind) warn('site_words', 'Your website says who you are', 'It is drawn by a script, so the CRM can\'t read it. Look yourself whether it shows your registered name, how to reach you and what you do.', website)
  else add('site_words', 'Your website says who you are', !home || broken(home) ? 'It could not be read.' : !named ? `"${legal}" is not on it. Write it at the bottom, for example.` : !reach ? 'It shows no phone number, email or address of yours.' : homeText.length < 250 ? 'It hardly says what you do. Reviewers want more than a name.' : null, website, { ...(!named && legal && { copy: `© ${new Date().getFullYear()} ${legal}` }) })
  if (home && !broken(home) && !blind) {
    const call = /\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/.test(homeText) || home.facts?.links.some(l => /^tel:/i.test(l.url)), where = [f.street, f.city && `${f.city} ${f.state}`, address.split(',')[0]].some(v => names(homeText, v)) || (!!f.postal && homeText.includes(f.postal)), lacks = [!where && 'address', !call && 'phone number'].filter(v => typeof v === 'string')
    if (lacks.length) warn('reach', 'Your address and phone number are on your website', `Your ${lacks.join(' and ')} ${lacks.length > 1 ? 'were' : 'was'} not found on the home page. Reviewers look for both, and a contact page is fine too.`, website)
    else add('reach', 'Your address and phone number are on your website', null)
  }

  const shot = !!form && !broken(form) && !form.facts, seen = form && !broken(form) ? form.facts : null, formAt = chat ? website : at('wording', 'formUrl'), hidden = !!seen && (seen.drawnByScript || (!seen.phoneBoxes.length && seen.loads.some(isForm))), ways = f.ways, needsForm = chat || !ways.length || ways.some(w => ['form', 'qr'].includes(w))
  const lookYourself = 'The CRM can\'t look into a picture, a page drawn by a script or this form of another service. Look at it yourself:'
  if (form && !broken(form) && (shot || hidden) && !chat) warn('form', 'The form opens and asks for a phone number', `${lookYourself} it has to show the field for the phone number and the box.`, formAt)
  else add('form', 'The form opens and asks for a phone number', !form ? (chat ? (cloudUrl() ? 'The website chat is turned off. Turn it on.' : `${needText('website_chat')}.`) : 'There is no link to it yet.') : broken(form) ? `${form.problem}.` : needsForm && seen && !seen.phoneBoxes.length && !(chat && isOurs(seen, facts)) ? 'There is no field for a phone number on that page.' : null, chat && !facts ? widget : formAt)

  const ours = !!facts && !!seen && isOurs(seen, facts), item = (key: string) => site?.items.find(i => i.key === key)
  if (chat) {
    const there = item('chat'), joined = !!facts && !!home && !broken(home) && !!home.facts?.links.some(l => /\/join$/.test(facts.formUrl) && same(l.url, facts.formUrl))
    if (there?.state === 'ok') add('chat', 'The chat form is on your website', null)
    else if (!facts) add('chat', 'The chat form is on your website', 'The website chat is not online yet.', widget)
    else if (there?.state === 'unknown') warn('chat', 'The chat form is on your website', there.fix!, at('texts'))
    // People get to the page with the form from there, which is as good.
    else add('chat', 'The chat form is on your website', !joined && (there ? 'It was not found there. Put the code on every page, or link to your own page with the form from your home page. Reviewers look for it.' : 'Your website could not be looked at.'), at('texts'), { copy: there?.copy })
    if (facts && /\/join$/.test(facts.formUrl) && same(t.website, facts.formUrl)) warn('real_site', 'Your website shows more than a form', 'Your own page with the form stands in for a website. Reviewers like to see a real one with what you do, and they can turn you down without it. A simple free page is enough.', website)
    const [policyLink, termsLink] = [item('privacy'), item('terms')], off = [policyLink, termsLink].filter(i => i && i.state !== 'ok')
    if (off.length) warn('site_policies', 'Your website links to your privacy policy and terms', off.map(i => `${i!.title}. ${i!.fix ?? ''}`.trim()).join(' '), website, { copy: off.find(i => i!.copy)?.copy })
    else if (policyLink) add('site_policies', 'Your website links to your privacy policy and terms', null)
  } else if (/\bchat\b/i.test(t.flow) && seen && !hidden && !seen.loads.length) add('chat', 'The chat you describe is on that page', 'You write about a chat, but there is none on the page you link to.', formAt)
  else add('chat', 'The form you describe is on that page', null)

  if (chat) { const forms = item('forms'); if (forms?.state === 'fix') warn('only_form', 'No other form asks for a phone number to text', `${forms.title}. If it is used for texts, take the field out. Reviewers look at every place where you collect numbers.`, website); else add('only_form', 'No other form asks for a phone number to text', null) }

  // Our own form is right by itself. Any other one is read.
  const box = seen?.ticks.find(b => HAS.texts.test(b.text)), near = box && box.text.length > 60 ? box.text : seen ? form && !broken(form) ? form.text : '' : '', unread = !chat && (!seen || hidden), formTick = at('wording', 'formUrl')
  const own14 = 'Text boxes are separate, empty and optional', own15 = 'Offers have a box of their own', own16 = 'Everything carriers want to read stands next to the box', own17 = 'Both policy links stand right next to the box'
  if (chat) for (const [key, title] of [['boxes', own14], ['offers', own15], ['next_to_box', own16], ['policy_links', own17]]) add(key, title, facts ? (seen && !ours && !hidden ? 'The form on your page is not up to date yet. Give it a minute, then check again.' : null) : 'The website chat is not online yet.', widget)
  else if (unread || !needsForm) for (const [key, title, what] of [['boxes', own14, 'the box for texts is on its own, empty, and nobody has to tick it'], ['offers', own15, 'offers and other texts each have a box'], ['next_to_box', own16, 'next to the box stand your name, "text messages", what they are about, how often, message and data rates, HELP and STOP'], ['policy_links', own17, 'the links to the privacy policy and the terms are right there']]) {
    if (key === 'offers' && (kind === 'MARKETING' || !sells.some(Boolean))) add(key, title, null)
    else warn(key, title, `${lookYourself} ${what}.`, formTick)
  } else {
    const boxes = seen!.ticks.filter(b => HAS.texts.test(b.text))
    add('boxes', own14, boxesProblem(boxes), formTick)
    add('offers', own15, both && boxes.length === 1 && OFFERS.test(boxes[0].text + (/\bmarketing|promotion/i.test(boxes[0].text) ? ' offer' : '')) ? 'One box stands for offers and for other texts. Give each its own.' : both && boxes.length < 2 ? 'You text offers and other things, so there have to be two boxes.' : null, formTick)
    const lacks = lacksBeside(near, [legal, core(legal), trade])
    add('next_to_box', own16, lacks.length ? `Missing: ${and(lacks)}.` : null, formTick, { copy: `By checking this box, I agree to receive text messages from ${legal} about [what you text about]. Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out.` })
    const linked = (url: string, what: RegExp) => seen!.links.some(l => same(l.url, url) || what.test(l.text))
    add('policy_links', own17, !linked(t.privacyUrl, /privacy/i) ? 'There is no link to your privacy policy on the page with the form.' : !linked(t.termsUrl, /terms/i) ? 'There is no link to your terms on the page with the form.' : null, formTick)
  }

  const policy = (key: string, title: string, page: Page | null, field: 'privacyUrl' | 'termsUrl', lacks: (text: string) => (string | false)[], copy: string) => {
    const place = chat ? widget : at('wording', field)
    if (page && !broken(page) && page.facts?.drawnByScript) return warn(key, title, 'That page is drawn by a script, so the CRM can\'t read it. Reviewers may not be able to either.', place)
    const missing = page && !broken(page) ? lacks(page.text).filter(v => typeof v === 'string') : []
    add(key, title, !page ? 'There is no link to it yet.' : broken(page) ? `${page.problem}.` : page.text.length < 300 ? 'There is hardly any text on it.' : missing.length ? `Missing: ${and(missing)}.` : null, place, { ...(missing.length && { copy }) })
  }
  const lacksName = (text: string) => !names(text, legal) && !names(text, core(legal)) && 'your business name'
  policy('privacy', 'The privacy policy says what it has to', privacy, 'privacyUrl', text => [lacksName(text), !HAS.sharing.test(text) && 'that phone numbers and consent are not shared for marketing'], 'We do not sell, rent or share mobile phone numbers or text messaging consent with third parties or affiliates for marketing or promotional purposes.')
  policy('terms', 'The terms say what they have to', terms, 'termsUrl', text => lacksInTerms(text, [legal, core(legal)]),
    `Text messages from ${legal}: message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out. Carriers are not liable for delayed or undelivered messages. See our privacy policy.`)
  const inFlow = [...t.flow.matchAll(/https?:\/\/[^\s"')]+/g)].map(m => m[0].replace(/[.,;]+$/, '')), other = (what: RegExp, mine: string) => inFlow.find(u => what.test(new URL(u).pathname) && !same(u, mine)), wrong = other(/privacy/i, t.privacyUrl) ?? other(/terms/i, t.termsUrl)
  const elsewhere = seen && !chat ? seen.links.find(l => (/privacy/i.test(l.text) && isLink(t.privacyUrl) && !same(l.url, t.privacyUrl)) || (/\bterms\b/i.test(l.text) && isLink(t.termsUrl) && !same(l.url, t.termsUrl))) : undefined
  add('one_policy', 'The same two policy links stand everywhere', wrong ? `How people agree links to ${wrong}, which is another page than the one you entered.` : elsewhere ? `The form links to ${elsewhere.url}, which is another page than the one you entered.` : null, own('flow'))

  // ---- What it is about ----
  const wording = [t.description, t.flow, ...t.samples, t.confirmation].join('\n'), leads = affiliates(wording)
  add('affiliates', 'Nothing about affiliates or bought leads', leads && `This sentence can be read that way: "${leads.trim().slice(0, 160)}"`, own('description'))
  // Links and brackets are refused in the chat form for another reason, and do not matter here.
  const sentences = [f.service, t.description, ...t.samples].flatMap(text => text.replace(/https?:\/\/\S+|[<>[\]{}]/g, ' ').split(/(?<=[.!?;])\s+/)), banned = sentences.find(s => /do not carry/.test(refusedBecause(s) ?? '') || FORBIDDEN.test(s) || (!f.ageGated && ALCOHOL.test(s)))
  add('topics', 'Nothing carriers never let through', banned && `They carry no texts about adult content, alcohol, guns, tobacco, cannabis, gambling, crypto, loan offers, debt relief or credit repair. Look at: "${banned.trim().slice(0, 120)}"`, own('description'))
  const free = pathOf(f) === 'standard' ? [f.personEmail, f.email].find(m => FREE_MAIL.test(m)) : undefined
  if (free) warn('email', 'The contact email is at your own domain', `${free} is a free address, and carriers often turn those down.`, at('person', 'personEmail'))
  else add('email', 'The contact email is a real one', null)
  add('sole', 'Your name fits the way you register', pathOf(f) === 'sole' && problemsIn(f, 'business').soleName, at('business', 'soleName'))

  await readByClaude(f, t, list, samplesAt, own)
  return list
}
const same = (a: string, b: string) => { try { const [x, y] = [new URL(a), new URL(b)]; return x.hostname.replace(/^www\./, '') === y.hostname.replace(/^www\./, '') && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '') } catch { return a === b } }
/** Both sentences of our chat form, as they are now, or the script that brings them. */
const isOurs = (page: SiteFacts, facts: OptInFacts | null) => !!facts && ((names(page.text, facts.texts.info.replace(/[[\]]/g, '')) && names(page.text, facts.texts.marketing.replace(/[[\]]/g, ''))) || page.loads.some(u => /\/w\.js$/.test(new URL(u).pathname) || u.includes('googletagmanager.com')))

const verdict = z.object({ ok: z.boolean().describe('False only when a reviewer would clearly object'), why: z.string().describe('One short sentence for the owner, blank when ok') })
/** The three questions only a reader can answer. Without Claude, the fixed rules above stand on their own. */
async function readByClaude(f: RegistrationForm, t: RegistrationTexts, list: RegistrationCheck[], fitAt: number, own: (field: 'description' | 'samples') => Place) {
  if (!claudeReady()) return
  const found = await askJson({
    kind: 'other', title: 'Check of the text registration', knowledge: false, schema: z.object({ samples: verdict, affiliates: verdict, topics: verdict }),
    system: `You check a US business texting registration (A2P 10DLC) the way a carrier's reviewer does. Say no only when you are sure, and explain it in plain words without jargon.
- samples: do the sample texts fit the kind of campaign and the description? When a mixed campaign speaks of offers, one is an offer and one a reminder or an answer. Without offers it needs none. Square brackets such as [First name] are fine.
- affiliates: does the wording suggest that numbers come from or go to affiliates, partners or bought lists? Saying that this does not happen is good.
- topics: is it about something carriers never carry: adult content, hate, alcohol, guns, tobacco, cannabis, prescription drugs, gambling, sweepstakes, crypto, stock tips, advertising loans, debt collection for others, debt relief, credit repair, or selling through a network?`,
    prompt: [`Kind: ${useCaseLabel(kindOf(f))}`, `Business: ${inline(legalOf(f))}`, fence('Description', t.description, 4_100), ...t.samples.map((s, i) => fence(`Sample ${i + 1}`, s)), fence('How people agree', t.flow, 2_100)].join('\n'),
  }).then(r => r.data, err => { if (err instanceof AppError) return null; throw err })
  if (!found) return
  // The fixed wording can't be changed by the owner, so there it is only a hint.
  const state = f.setup === 'chat' ? 'warn' as const : 'fix' as const
  const put = (key: string, v: { ok: boolean; why: string }, field: 'description' | 'samples') => { const i = list.findIndex(c => c.key === key); if (i >= 0 && list[i].state !== 'fix' && !v.ok) list[i] = { ...list[i], state, text: v.why || 'A reviewer would object to this.', place: own(field) } }
  put('fit', found.samples, 'samples'); put('affiliates', found.affiliates, 'description'); put('topics', found.topics, 'description')
  if (list[fitAt]?.key === 'fit' && found.samples.ok && list[fitAt].state === 'warn') list[fitAt] = { ...list[fitAt], state: 'ok', text: '' }
}

/** The checklist, filled in from what was found. What only the owner can know waits for a click. */
export function checklistOf(f: RegistrationForm, list: RegistrationCheck[] | null, site: SiteCheck | null): (ChecklistPoint & { state: 'yes' | 'no' | 'unknown'; why?: string })[] {
  const by = (key: string) => list?.find(c => c.key === key), FROM: Record<string, string[]> = { loads: ['opens'], contact: f.setup === 'chat' ? ['site_words', 'reach'] : ['site_words'], policies: f.setup === 'chat' ? ['privacy', 'terms', 'site_policies'] : ['privacy', 'terms'], chat: ['chat'], links: ['opens', 'form'], form_wording: ['next_to_box'], privacy_reachable: ['policy_links'] }
  return checklistFor(f.setup).map(p => {
    if (p.confirm) return { ...p, state: f.ticks.includes(p.key) ? 'yes' as const : 'no' as const }
    if (p.key === 'only_form') { const forms = site?.items.find(i => i.key === 'forms'); return { ...p, state: forms?.state === 'ok' ? 'yes' as const : 'unknown' as const, why: forms && forms.state !== 'ok' ? `${forms.title}. ${forms.fix ?? ''}`.trim() : undefined } }
    const found = FROM[p.key].map(by), bad = found.find(c => c?.state === 'fix'), unsure = found.find(c => !c || c.state === 'warn')
    return { ...p, state: bad ? 'no' as const : unsure !== undefined || found.some(c => !c) ? 'unknown' as const : 'yes' as const, why: (bad ?? unsure)?.text || undefined }
  })
}
