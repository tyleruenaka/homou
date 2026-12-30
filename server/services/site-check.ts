import { needText } from '../../shared/needs.ts'
import type { ConsentTexts, SiteCheck, SiteItem } from '../../shared/widget.ts'
import { AppError } from '../lib/errors.ts'
import { setSetting } from '../lib/settings.ts'
import { getWeb, sameSite, takeApart, webAddress, whyNot, type WebReply } from '../providers/web.ts'
import type { SiteFacts } from '../providers/site-reader.ts'
import { widgetView } from './widget.ts'

/** Looks at the owner's website the way the people who approve business texting do. */

export const SAYS = {
  sharing: { finds: (text: string) => text.split(/(?<=[.!?;])\s+/).some(s => /\b(mobile|phone|sms|text|opt-?in)/i.test(s) && /\b(shar|s[eo]l[dl]|rent|disclos|transfer)/i.test(s) && /\b(not|never|no|exclud\w+|won['’]t|without)\b/i.test(s)), lacks: 'that phone numbers are not shared', add: 'We do not sell, rent or share mobile phone numbers or text messaging consent with third parties or affiliates for marketing or promotional purposes.' },
  often: { finds: (text: string) => /\b(message|msg|text|sms)\w*\s+frequency|\bfrequency (may |can )?var|\bmessages? (per|a|each) (month|week|day)/i.test(text), lacks: 'how often you text', add: 'Message frequency varies.' },
  rates: { finds: (text: string) => /\b(message|msg)s?\s*((and|&)\s*)?data rates/i.test(text), lacks: 'that message and data rates may apply', add: 'Message and data rates may apply.' },
}
export const flat = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const core = (name: string) => flat(name).replace(/( (llc|l l c|inc|incorporated|ltd|limited|corp|corporation|co|company|gmbh|pllc|llp|pc))+$/, '')
export const PRIVACY = /privacy/i, TERMS = /\bterms\b|terms[-_]?(of|and|&)|conditions|\bt\s?&\s?c/i
/** Pages where a business usually asks for a phone number. */
export const ASKS = /contact|quote|estimate|book|appointment|demo|sign.?up|get.?started|enquir|inquir|request|consult/i
/** Forms of other services sit in a frame or come with a script, and nobody can look into them from outside. */
const FOREIGN = /(?:^|\.)(hsforms\.(?:net|com)|hubspot\.com|jotform\.com|typeform\.com|calendly\.com|acuityscheduling\.com|leadconnectorhq\.com|msgsndr\.com|google\.com|formstack\.com|wufoo\.com|cognitoforms\.com|tally\.so|fillout\.com|klaviyo\.com|mailchimp\.com|list-manage\.com)$/
const plain = (text: string) => flat(text.replace(/[[\]]/g, ''))
export const boxPairs = ({ ticks }: SiteFacts, { info, marketing }: ConsentTexts) => Math.min(...[info, marketing].map(t => ticks.filter(b => !b.checked && !b.required && flat(b.text).includes(plain(t))).length))
export const linkTo = (pages: SiteFacts[], what: RegExp) => { const all = pages.flatMap(f => f.links).filter(l => /^https?:/.test(l.url)); return (all.find(l => what.test(l.text)) ?? all.find(l => what.test(new URL(l.url).pathname)))?.url }
export function nameOn(pages: SiteFacts[], legalName: string): 'full' | 'short' | null {
  const texts = pages.map(f => ` ${flat(`${f.title} ${f.text}`)} `), full = flat(legalName), short = core(legalName)
  return full && texts.some(t => t.includes(` ${full} `)) ? 'full' : short && texts.some(t => t.includes(` ${short} `)) ? 'short' : null
}
export const isForm = (address: string) => { const { hostname, pathname } = new URL(address); return FOREIGN.test(hostname) && (!hostname.endsWith('google.com') || pathname.startsWith('/forms')) }

const pathOf = (url: string) => { const { pathname } = new URL(url); return pathname === '/' ? 'your home page' : decodeURI(pathname) }
const read = (reply: WebReply) => takeApart({ what: 'site', data: reply.body, type: reply.type, url: reply.url.href })
/** The words of a page or a PDF, or why there are none. */
async function wordsAt(url: string): Promise<{ text: string } | { problem: string }> {
  try {
    const reply = await getWeb(url), why = whyNot(reply)
    if (why) return { problem: why }
    if (/pdf/.test(reply.type)) return { text: (await takeApart({ what: 'pdf', data: reply.body })).pages.join('\n') }
    const facts = await read(reply)
    return facts.drawnByScript ? { problem: 'This page is drawn by a script, so its words could not be read' } : { text: facts.text }
  } catch (err) { if (err instanceof AppError) return { problem: err.message }; throw err }
}

export async function checkSite(input?: string): Promise<SiteCheck> {
  const { website, page, links, legalName, texts } = widgetView(), asked = input?.trim() || website || page
  if (!asked) throw new AppError('Add the address of your website first')
  const home = webAddress(asked), at = Date.now(), done = (check: SiteCheck) => { setSetting('widget_check', check); return check }
  let first: WebReply
  try { first = await getWeb(home) } catch (err) { if (err instanceof AppError) return done({ url: home.href.replace(/\/$/, ''), at, problem: err.message, pages: 0, items: [] }); throw err }
  const why = whyNot(first) ?? (/html/.test(first.type) || !first.type ? null : 'This address is a file and not a page')
  if (why) return done({ url: home.href.replace(/\/$/, ''), at, problem: why, pages: 0, items: [] })

  const start = first.url, looked: { url: string; facts: SiteFacts }[] = [{ url: start.href, facts: await read(first) }], front = looked[0].facts
  const more = [...new Set(front.links.filter(l => sameSite(new URL(l.url), start) && /^https?:/.test(l.url) && (ASKS.test(l.text) || ASKS.test(new URL(l.url).pathname))).map(l => l.url.split('#')[0]))].filter(u => u !== start.href).slice(0, 5)
  for (const found of await Promise.all(more.map(async url => { const reply = await getWeb(url).catch(() => null); return reply?.status === 200 && /html/.test(reply.type) ? { url: reply.url.href, reply } : null }))) if (found && !looked.some(l => l.url === found.url)) { const facts = await read(found.reply).catch(() => null); if (facts) looked.push({ url: found.url, facts }) }

  const blind = front.drawnByScript, items: SiteItem[] = [], everything = looked.map(l => l.facts)
  const UNSEEN = 'Your website is drawn by a script, so this could not be seen from here. Look at it yourself.'

  // The chat, in the page or by way of Google Tag Manager, or our own page with the form in it.
  const script = page && `${new URL(page).host}/w.js`
  const inTags = async () => { for (const id of front.tagManagers.slice(0, 3)) { const reply = await getWeb(`https://www.googletagmanager.com/gtm.js?id=${id}`).catch(() => null); if (reply?.status === 200 && reply.body.toString('utf8').replaceAll('\\/', '/').includes(script!)) return true } return false }
  const own = !!page && start.origin === page, scripted = everything.some(f => f.loads.some(u => u.includes(script!))), form = everything.some(f => flat(f.text).includes(plain(texts.info)) && flat(f.text).includes(plain(texts.marketing)))
  if (!page) items.push({ key: 'chat', state: 'fix', title: 'The chat is not on it yet', fix: `${needText('website_chat')}. Then the code for your website appears here.` })
  else if (form || scripted || await inTags()) items.push({ key: 'chat', state: 'ok', title: own || (form && !scripted) ? 'The form with both boxes is there' : 'The chat is on it' })
  else items.push({ key: 'chat', state: blind ? 'unknown' : 'fix', title: blind ? 'The chat could not be seen' : 'The chat is not on it', fix: blind ? `${UNSEEN} The round button has to be in the corner.` : 'Put the code on every page of your website, then check again.', ...(!blind && { copy: `<script src="${page}/w.js" async></script>` }) })

  // Who they are.
  const named = nameOn(everything, legalName), full = flat(legalName), short = core(legalName)
  if (named === 'full') items.push({ key: 'name', state: 'ok', title: `${legalName} is named on it` })
  else if (named) items.push({ key: 'name', state: 'ok', title: `Your name is on it, without "${legalName.slice(legalName.length - (full.length - short.length)).trim()}"`, fix: 'That is usually fine. Writing the whole name at the bottom is safer.', copy: `© ${new Date(at).getFullYear()} ${legalName}` })
  else items.push({ key: 'name', state: blind ? 'unknown' : 'fix', title: blind ? 'Your business name could not be seen' : `"${legalName || 'Your business name'}" is not on it`, fix: blind ? UNSEEN : 'Write the name your business is registered under somewhere on it, for example at the bottom.', ...(legalName && !blind && { copy: `© ${new Date(at).getFullYear()} ${legalName}` }) })

  const footer = links && `<a href="${links.privacy}">Privacy policy</a> · <a href="${links.terms}">Terms</a>`

  // The privacy policy, and what has to be in it.
  const privacy = linkTo(everything, PRIVACY)
  if (!privacy) items.push({ key: 'privacy', state: blind ? 'unknown' : 'fix', title: blind ? 'The privacy policy could not be seen' : 'There is no link to a privacy policy', fix: blind ? UNSEEN : 'Put a link to it at the bottom of every page.', ...(footer && !blind && { copy: footer }) })
  else {
    const said = await wordsAt(privacy)
    if ('problem' in said) items.push({ key: 'privacy', state: 'fix', title: 'The privacy policy could not be opened', fix: `${said.problem}. It has to be a page anybody can open.`, url: privacy })
    else {
      const lacks = Object.values(SAYS).filter(s => !s.finds(said.text))
      items.push(lacks.length ? { key: 'privacy', state: 'fix', title: `The privacy policy does not say ${new Intl.ListFormat('en', { type: 'disjunction' }).format(lacks.map(l => l.lacks))}`, fix: 'Carriers turn it down without that. Add this to it:', copy: lacks.map(l => l.add).join(' '), url: privacy }
        : { key: 'privacy', state: 'ok', title: 'The privacy policy says what carriers look for', url: privacy })
    }
  }

  const terms = linkTo(everything, TERMS)
  if (!terms) items.push({ key: 'terms', state: blind ? 'unknown' : 'fix', title: blind ? 'The terms could not be seen' : 'There is no link to your terms', fix: blind ? UNSEEN : 'Put a link to them at the bottom of every page, next to the privacy policy.', ...(footer && !blind && { copy: footer }) })
  else {
    const said = await wordsAt(terms)
    items.push('problem' in said ? { key: 'terms', state: 'fix', title: 'The terms could not be opened', fix: `${said.problem}. They have to be on a page anybody can open.`, url: terms }
      : !sameSite(new URL(terms), start) ? { key: 'terms', state: 'fix', title: `The terms are on ${new URL(terms).hostname}, not on your website`, fix: 'Carriers want them at the same address as your website. Copy the text to a page there, and enter its address under Privacy policy and terms.', url: terms }
      : { key: 'terms', state: 'ok', title: 'The terms are there', url: terms })
  }

  // Every other place that collects phone numbers has to ask in the same way.
  const boxes = own ? [] : looked.filter(l => l.facts.phoneBoxes.length > boxPairs(l.facts, texts)), right = !own && looked.some(l => l.facts.phoneBoxes.length), foreign = own ? [] : looked.filter(l => l.facts.loads.some(isForm)), many = looked.length === 1 ? 'the home page' : `${looked.length} pages`
  if (boxes.length) items.push({ key: 'forms', state: 'fix', title: `Another form asks for a phone number, on ${boxes.map(b => pathOf(b.url)).join(' and ')}`, fix: 'Take the phone number out of that form, or replace the form with the chat. Carriers look at every place where you collect numbers.', url: boxes[0].url })
  else if (foreign.length) items.push({ key: 'forms', state: 'unknown', title: `There is a form from another service on ${foreign.map(b => pathOf(b.url)).join(' and ')}`, fix: 'It cannot be looked into from here. Make sure it does not ask for a phone number.', url: foreign[0].url })
  else items.push({ key: 'forms', state: blind ? 'unknown' : 'ok', title: blind ? 'Other forms could not be seen' : right ? `Every form that asks for a phone number has both boxes, on ${many}` : `No other form asks for a phone number, on ${many}`, ...(blind && { fix: `${UNSEEN} No other form may ask for a phone number.` }) })

  return done({ url: start.href.replace(/\/$/, ''), at, pages: looked.length, items })
}
