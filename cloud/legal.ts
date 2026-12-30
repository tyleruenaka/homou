import { DEFAULT_WIDGET, type WidgetDoc } from '../shared/widget.ts'
import { escape, ICON } from './store.ts'

const CSS = `
:root{color-scheme:light dark}*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;padding:clamp(28px,8vh,72px) 20px 56px;font:16px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:light-dark(#fff,#111113);color:light-dark(#27272a,#dedee3);-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
main{max-width:42rem;margin:0 auto}h1,h2{color:light-dark(#111113,#fafafa);line-height:1.3;text-wrap:balance}h1{margin:0;font-size:26px;letter-spacing:-.015em}h2{margin:34px 0 8px;font-size:18px}
p,ul{margin:0 0 12px}ul{padding-left:22px}li{margin-bottom:5px}.date{margin-top:6px;color:light-dark(#5c5c66,#a1a1aa);font-size:14px}a{color:light-dark(#1d4ed8,#93c5fd);text-underline-offset:3px}
.key{padding:14px 18px;border:1px solid light-dark(#d4d4da,#3f3f46);border-radius:10px}
`
export const legalDate = (doc: Pick<WidgetDoc, 'timezone' | 'legalAt'>) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: doc.timezone }).format(doc.legalAt)
const legalPage = (title: string, doc: WidgetDoc, body: string, nonce: string) => {
  const date = legalDate(doc), who = doc.legal || doc.business
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(`${title} of ${who}`)}</title><meta name="description" content="${escape(`${title} of ${who}, including text messages.`)}">${ICON}<style nonce="${nonce}">${CSS}</style></head><body><main><h1>${escape(title)}</h1><p class="date">${escape(who)}, last updated ${date}</p>${body}</main></body></html>`
}
const p = (...lines: string[]) => lines.map(l => `<p>${l}</p>`).join(''), list = (...lines: string[]) => `<ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>`, h = (title: string) => `<h2>${title}</h2>`

function words(doc: WidgetDoc) {
  const legal = escape(doc.legal || doc.business), known = doc.business && doc.legal && doc.business !== doc.legal ? ` (also known as ${escape(doc.business)})` : ''
  const { email, phone, address, website } = doc.contact
  const mail = email && `<a href="mailto:${escape(email)}">${escape(email)}</a>`, ring = phone && `<a href="tel:${escape(phone.replace(/[^\d+]/g, ''))}">${escape(phone)}</a>`
  const reach = [mail && `email ${mail}`, ring && `call ${ring}`, address && `write to ${escape(address)}`].filter(v => !!v)
  const contact = reach.length ? new Intl.ListFormat('en', { type: 'disjunction' }).format(reach) : 'reply to any of our messages'
  return { legal, known, contact, website: website && `<a href="${escape(website)}">${escape(website.replace(/^https?:\/\/|\/$/g, ''))}</a>`, topics: escape(doc.topics || DEFAULT_WIDGET.topics).replace(/\bmy\b/g, 'your'), offers: escape(doc.offers || DEFAULT_WIDGET.offers).replace(/\bmy\b/g, 'your') }
}

/** What carriers and The Campaign Registry look for is in "Text messages": no sharing, how often, rates, HELP and STOP. */
export const privacyHtml = (doc: WidgetDoc, links: { terms: string }, nonce: string) => legalPage('Privacy policy', doc, privacyWords(doc, links), nonce)
export function privacyWords(doc: WidgetDoc, links: { terms: string }, more: string[] = []) {
  const w = words(doc)
  return [
    p(`This says what ${w.legal}${w.known} ("we") does with information about you when you visit ${w.website || 'our website'}, write to us, book a time with us, or get emails, calls or text messages from us.`),
    h('What we collect'),
    list('What you give us: your name, phone number, email address, the messages you write and what you fill in on our forms and booking pages.', 'What we exchange with you: emails, text messages, calls, voicemails and appointments.', 'When you agree to text messages: the words you agreed to, the date and time, the page you were on, your phone number, and the internet address and browser you used. We keep this as proof that you agreed.', 'Some of our emails tell us whether they were opened and which link in them was clicked.', ...more),
    h('What we use it for'),
    list('To answer you, and to give you the products and services you ask for.', 'To arrange, confirm and remind you of appointments and orders.', 'To send you offers and news, only if you agreed to that.', 'To keep our records in order and to follow the law.'),
    h('Text messages'),
    p(`If you agree, we send you text messages at the phone number you gave us. There are two kinds, and you choose each one by itself: informational and transactional messages, such as ${w.topics}, and marketing messages, such as ${w.offers}. Texts may be sent automatically.`),
    list('Agreeing is your choice. Consent is not a condition of purchase.', 'Message frequency varies. It depends on what you ask us and what you have booked or ordered.', 'Message and data rates may apply, depending on your phone plan.', 'Reply <strong>STOP</strong> to any message to unsubscribe. You get one more text that confirms it, and then no more.', `Reply <strong>HELP</strong> for help, or ${w.contact}.`),
    `<p class="key"><strong>We do not sell, rent or share your mobile phone number or your consent to get text messages with third parties or affiliates for their marketing or promotional purposes.</strong> Text messaging opt-in data and consent are not shared with any third parties, except with the companies that deliver our messages for us, and only for that.</p>`,
    h('Who else sees your information'),
    p('We do not sell personal information. We use a few companies to run our business, such as phone carriers, the services that deliver our emails and texts, and the ones that store our records. They may use your information only to do this work for us. We also give out information when the law requires it. None of this includes sharing mobile phone numbers or text messaging consent for marketing.'),
    h('How long we keep it, and how we protect it'),
    p('We keep your information for as long as we need it for the reasons above or as long as the law asks us to, and delete it after that. We limit who can see it and use encrypted connections where we can. No way of storing or sending information is perfectly safe, so please do not send us passwords or payment card numbers in a message.'),
    h('Your choices'),
    p(`You can ask us what we know about you, and to correct or delete it. You can unsubscribe from emails with the link in them, and from texts by replying STOP. To do any of this, ${w.contact}.`),
    h('Children'),
    p('Our services are not meant for children under 13, and we do not knowingly collect information about them.'),
    h('Changes and questions'),
    p(`When this policy changes, the new version is on this page with a new date. If you have a question, ${w.contact}. Our <a href="${escape(links.terms)}">terms</a> apply too.`),
  ].join('')
}

export const termsHtml = (doc: WidgetDoc, links: { privacy: string }, nonce: string) => legalPage('Terms', doc, termsWords(doc, links), nonce)
export function termsWords(doc: WidgetDoc, links: { privacy: string }) {
  const w = words(doc)
  return [
    p(`These terms are between you and ${w.legal}${w.known} ("we"). They apply when you use ${w.website ? `${w.website}, ` : ''}our forms and booking pages, and when you get text messages from us.`),
    h('Text message terms'),
    list(
      `<strong>Who and what:</strong> ${w.legal} text messages. If you agree, we send informational and transactional messages, such as ${w.topics}. If you agree to those as well, we send marketing messages, such as ${w.offers}.`,
      '<strong>How you agree:</strong> by checking a box on one of our forms, by texting us START, or by telling us. The boxes are never checked for you. Consent is not a condition of purchase.',
      '<strong>How often:</strong> message frequency varies.',
      '<strong>Cost:</strong> message and data rates may apply. We do not charge for the messages, but your phone plan may.',
      '<strong>How to stop:</strong> reply <strong>STOP</strong> to any message at any time. You get one text that confirms it, and no more after that. To get them again, text START.',
      '<strong>Who can join:</strong> you have to be at least 18 years old to sign up for our text messages.',
      `<strong>How to get help:</strong> reply <strong>HELP</strong>, or ${w.contact}.`,
      'Texts may be sent automatically. Carriers are not liable for delayed or undelivered messages.',
      'Only give us a phone number that is yours, and tell us when it changes.',
      `<strong>Privacy:</strong> we do not share your mobile phone number or your consent with third parties for marketing. More is in our <a href="${escape(links.privacy)}">privacy policy</a>.`,
    ),
    h('Using our website and forms'),
    p('Please give us correct information, and do not use our forms to send advertising, anything unlawful or anything harmful. Do not use messages to us for emergencies. Call your local emergency number instead.'),
    h('Appointments, products and services'),
    p('What you book or buy from us can come with terms of its own, which you see before you agree to them. If they differ from these, those count.'),
    h('What we answer for'),
    p('We take care that what we publish is right and that our pages work, but we cannot promise that they are always available or free of mistakes. As far as the law allows, we are not liable for indirect damage from using them. Nothing here takes away rights that the law gives you.'),
    h('Changes and questions'),
    p(`When these terms change, the new version is on this page with a new date. If you have a question, ${w.contact}.`),
  ].join('')
}
