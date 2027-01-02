import type { NewContacts } from './team.ts'

/** The chat on the owner's website, the page /join with the same form, and what people agreed to. Used by the CRM, its screens and the public page. */

export type FieldRule = 'required' | 'optional' | 'off'
export type WidgetSettings = {
  /** The chat answers on websites and /join is open. Privacy policy and terms stay once they were online, because people who agreed were pointed at them. */
  on: boolean
  color: string
  side: 'left' | 'right'
  theme: 'auto' | 'light' | 'dark'
  greeting: string
  intro: string
  /** A small picture as a data address, or nothing. */
  picture: string
  phone: FieldRule
  email: FieldRule
  thanks: string
  /** The name the business is registered under. Empty: the name of the business. */
  legalName: string
  /** What the texts are about. Put into the sentences next to the boxes. */
  topics: string
  offers: string
  /** One more sentence at the end of both. */
  extra: string
  /** Shown on the public pages, besides the name and the email. */
  showPhone: boolean
  showAddress: boolean
  /** Their own pages. Empty: the ones written from the business details. */
  privacyUrl: string
  termsUrl: string
  /** Whose somebody new from here is. Null: like all new contacts. */
  newContacts: NewContacts['to'] | null
}
export const DEFAULT_WIDGET: WidgetSettings = {
  on: false, color: '#2563eb', side: 'right', theme: 'auto', greeting: 'Hi, how can we help?', intro: 'Write to us and we will get back to you.', picture: '', phone: 'optional', email: 'required', thanks: 'Thank you. We will get back to you soon.',
  legalName: '', topics: 'answers to my questions, appointment reminders and updates about my orders', offers: 'offers, promotions and news', extra: '', showPhone: true, showAddress: true, privacyUrl: '', termsUrl: '', newContacts: null,
}

/** Two sentences, one for each box. [Privacy policy] and [terms] become links. */
export type ConsentTexts = { info: string; marketing: string; aiCalls?: string }
export function aiCallConsentText(w: { legal: string; extra?: string }): string {
  const who = w.legal || 'us', extra = w.extra?.trim() ? ` ${w.extra.trim().replace(/([^.!?])$/, '$1.')}` : ''
  return `By checking this box, I agree to receive automated AI voice calls from ${who} at the phone number I gave. Consent is not a condition of purchase.${extra} See our [Privacy policy] and [Terms].`
}
/** Carriers look for every part of this, so only what the texts are about and one sentence more can be changed. */
export function consentTexts(w: { legal: string; topics: string; offers: string; extra: string }): ConsentTexts {
  const who = w.legal || 'us', extra = w.extra.trim() && ` ${w.extra.trim().replace(/([^.!?])$/, '$1.')}`
  const say = (kind: string, about: string) => `By checking this box, I agree to receive ${kind} text messages from ${who}${about.trim() && `, such as ${about.trim().replace(/[.,;]+$/, '')},`} at the phone number I gave. Texts may be automated. Message frequency varies. Message and data rates may apply. Consent is not a condition of purchase. Reply HELP for help or STOP to unsubscribe.${extra} See our [Privacy policy] and [Terms].`
  return { info: say('informational and transactional', w.topics || DEFAULT_WIDGET.topics), marketing: say('marketing and promotional', w.offers || DEFAULT_WIDGET.offers) }
}
/** What was put into one of the sentences, read back out of it. Null when it is another one. */
export function readConsent(text: string): { legal: string; about: string; extra: string } | null {
  const [, legal, about, extra = ''] = /^By checking this box, I agree to receive [a-z ]+ text messages from (.+?), such as (.+), at the phone number I gave\. .* or STOP to unsubscribe\.(?: (.+))? See our \[?Privacy policy\]? and \[?Terms\]?\.$/.exec(text) ?? []
  return legal ? { legal, about, extra } : null
}
/** The sentence as it is read out or kept, with the addresses behind the two links. */
export const plainConsent = (text: string, links: { privacy: string; terms: string }) => text.replace('[Privacy policy]', `Privacy policy (${links.privacy})`).replace('[Terms]', `Terms (${links.terms})`)

const REFUSED: [RegExp, string][] = [
  [/third.part(?:y|ies)|\bpartners?\b|affiliates?|^(?=(.*?\b(?:share|shares|sell|sells|rent|rents|pass(?:ed)? on)\b))\1.*\b(?:number|data|details|information|consent)/im, 'Carriers refuse consent that is shared with anybody else.'],
  [/\b(required|must|have to|need to)\b.*\b(agree|consent|buy|purchase|order|book)|\bcondition of\b|\bby (sending|submitting|clicking|using)\b|automatically (agree|consent)/i, 'Agreeing has to be free, and nothing may depend on it.'],
  [/\b(cannabis|marijuana|cbd|thc|kratom|vapes?|vaping|e-?cig\w*|tobacco|cigar\w*|firearms?|guns?|ammunition|casinos?|gambling|betting|sweepstakes|payday loans?|debt (relief|collection|consolidation)|credit repair|crypto\w*|bitcoin|adult (content|toys)|porn\w*|escorts?)\b/i, 'Carriers do not carry texts about this.'],
  [/https?:|www\.|\w\.(com|net|org|io|co)\b|[<>[\]{}]/i, 'Only plain words fit here, without links.'],
]
/** Why carriers would refuse the sentence with this in it, or null. */
export const refusedBecause = (text: string) => REFUSED.find(([pattern]) => pattern.test(text))?.[1] ?? null

/** Words that only stand in offers, and offers have a box of their own. Whoever writes one without saying so does not get around that. */
export const sells = (text: string) => /\b\d+ ?% (off|discount|less)\b|[$€£]\d+ off\b|\bhalf (off|price)\b|\b(discounts?|coupons?|vouchers?|promo(tions?|tional)?|clearance|on sale|special (offers?|deals?|prices?)|limited[- ]time)\b/i.test(text)

/** What the public page knows about the chat. Nothing in it is secret: all of it can be seen on the website. */
export type WidgetDoc = {
  on: boolean
  business: string
  legal: string
  color: string
  /** Black or white, whichever can be read on the colour. */
  ink: string
  side: 'left' | 'right'
  theme: 'auto' | 'light' | 'dark'
  greeting: string
  intro: string
  /** Changes with the picture, which is kept under `widget_picture`. */
  picture: string | null
  phone: FieldRule
  email: FieldRule
  thanks: string
  texts: ConsentTexts
  topics: string
  offers: string
  privacyUrl: string
  termsUrl: string
  /** How people reach the business, on the public pages. */
  contact: { email: string; phone: string; address: string; website: string }
  /** When something in the privacy policy or the terms last changed. */
  legalAt: number
  timezone: string
}
export type WidgetPicture = { type: string; data: string }
/** Which boxes were ticked next to a phone number, and what stood there. */
export type Agreed = { info: boolean; marketing: boolean; aiCalls?: boolean; texts: ConsentTexts; links: { privacy: string; terms: string }; /** Where the yes came from, as proof. Only with a yes. */ ip?: string; browser?: string }
/** What somebody sent. `agreed` is there when the form asked for a phone number and they gave one. */
export type WidgetEvent = {
  id: string
  name: string
  phone: string
  email: string
  message: string
  /** The address of the page, without anything after a question mark. */
  page: string
  /** On the page /join, not in a chat on a website. */
  own: boolean
  timezone: string
  agreed: Agreed | null
}

/** Black or white, whichever can be read better on this colour. */
export function inkOn(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return 1.05 / (light + 0.05) >= 4.5 || 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? '#ffffff' : '#000000'
}

// ---- What people agreed to ----

/** One time somebody was asked, or said it themselves. This is the proof, so nothing in it is ever changed. */
export type ConsentRecord = {
  at: number
  /** `text`: they texted START or STOP. `you`: the owner wrote it down. */
  how: 'website' | 'join' | 'booking' | 'form' | 'text' | 'you'
  phone: string
  info: boolean
  marketing: boolean
  page?: string
  texts?: ConsentTexts
  ip?: string
  browser?: string
  /** What the owner wrote down, or the word they texted. */
  note?: string
}
/** The first text after somebody ticked a box, with the words that were registered for it. Told by its id. */
export const CONFIRMS = 'agreed-', isConfirmation = (messageId: string) => messageId.startsWith(CONFIRMS)
/** `yes`: they agreed. `no`: they gave a number without agreeing. `stopped`: they took it back. */
export type Consent = { state: 'yes' | 'no' | 'stopped'; phone: string; info: boolean; marketing: boolean; at: number; how: ConsentRecord['how']; page?: string; note?: string; records: ConsentRecord[] }
export type AiCallConsentRecord = {
  at: number
  how: 'website' | 'join' | 'booking' | 'form' | 'you' | 'text'
  phone: string
  agreed: boolean
  page?: string
  text?: string
  ip?: string
  browser?: string
  note?: string
}
export type AiCallConsent = { state: 'yes' | 'no' | 'stopped'; phone: string; at: number; how: AiCallConsentRecord['how']; page?: string; note?: string; records: AiCallConsentRecord[] }

// ---- In settings ----

export type SiteItem = { key: 'chat' | 'name' | 'privacy' | 'terms' | 'forms'; state: 'ok' | 'fix' | 'unknown'; title: string; /** What to do, in plain words. */ fix?: string; /** Ready to paste. */ copy?: string; url?: string }
export type SiteCheck = { url: string; at: number; /** Why the website could not be read at all. */ problem?: string; /** How many pages were looked at. */ pages: number; items: SiteItem[] }
export type WidgetView = {
  settings: WidgetSettings
  /** Without a slash at the end. Null while the public page is not on the internet. */
  page: string | null
  code: string | null
  tagManager: string | null
  links: { join: string; privacy: string; terms: string } | null
  legalName: string
  website: string
  texts: ConsentTexts
  /** What the public pages show about the business. */
  shown: { email: string; phone: string; address: string }
  /** Business details that are still empty and that carriers look for. */
  missing: ('name' | 'email' | 'address')[]
  check: SiteCheck | null
  agreed: number
  /** Whether booking pages have the two boxes next to a phone number, and what is missing for that. */
  onBooking: 'asks' | 'no_phone' | 'no_business'
  /** The sentences that were registered for texting, once those of today are others. `marketing`: null when they left it out. `back`: what to save to have them again. */
  registered: { approved: boolean; info: string; marketing: string | null; back: Partial<WidgetSettings> | null } | null
}
/** What the registration for business texting asks about how people agree. */
export type OptInFacts = {
  legalName: string
  website: string
  /** Where somebody can see the form without signing in. */
  formUrl: string
  privacyUrl: string
  termsUrl: string
  texts: ConsentTexts
  /** How people agree, in the words the registration wants: 40 to 2048 characters. */
  flow: string
}
