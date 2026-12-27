/**
 * Registering a business with US phone companies, so its texts arrive (they call it A2P 10DLC). Used by the server and the screens.
 * Lists, limits, codes and prices come from Twilio's public pages, read on the day in FEES.checked.
 */

// ---- What is filled in ----

export type RegistrationForm = {
  country: '' | 'US' | 'CA' | 'other'
  hasTaxId: '' | 'yes' | 'no'
  /** A well-formed tax ID was typed in once. The number itself never leaves the browser tab. */
  taxIdSeen: boolean
  legalName: string; tradeName: string; businessType: string; industry: string; idType: string; email: string; regions: string[]
  /** On a stock exchange. */
  listed: boolean; exchange: string; ticker: string; listedEmail: string
  /** Without a tax ID. */
  soleName: string; soleIndustry: string; mobile: string
  addressCountry: string; state: string; street: string; suite: string; city: string; postal: string
  firstName: string; lastName: string; personEmail: string; personPhone: string; position: string; title: string
  volume: 'low' | 'high'
  /** `chat`: people agree in the chat form of the CRM, and the wording is written for them. */
  setup: 'chat' | 'manual'
  about: 'offers' | 'info' | 'both'; infoType: string
  /** What the business does, in a few words. Goes into the texts that are written for them. */
  service: string
  website: string; ageGated: boolean; lending: boolean
  /** "This chat form is the only place on that page that asks for a phone number to text." */
  onlyForm: boolean
  usecase: string; description: string; samples: string[]; links: boolean; phones: boolean
  ways: string[]; formUrl: string; flow: string; confirmation: string; privacyUrl: string; termsUrl: string; keyword: string
  /** Points of the checklist the owner confirmed. */
  ticks: string[]
}
export const EMPTY_FORM: RegistrationForm = {
  country: '', hasTaxId: '', taxIdSeen: false, legalName: '', tradeName: '', businessType: '', industry: '', idType: '', email: '', regions: ['USA_AND_CANADA'], listed: false, exchange: '', ticker: '', listedEmail: '',
  soleName: '', soleIndustry: '', mobile: '', addressCountry: '', state: '', street: '', suite: '', city: '', postal: '', firstName: '', lastName: '', personEmail: '', personPhone: '', position: '', title: '',
  volume: 'low', setup: 'chat', about: 'both', infoType: 'CUSTOMER_CARE', service: '', website: '', ageGated: false, lending: false, onlyForm: false,
  usecase: '', description: '', samples: ['', ''], links: false, phones: false, ways: [], formUrl: '', flow: '', confirmation: '', privacyUrl: '', termsUrl: '', keyword: '', ticks: [],
}
export type Path = 'standard' | 'sole'
export const pathOf = (f: Pick<RegistrationForm, 'hasTaxId'>): Path => (f.hasTaxId === 'no' ? 'sole' : 'standard')
/** Lending has to say so in the campaign, and may only send information. */
export const kindOf = (f: RegistrationForm): string => pathOf(f) === 'sole' ? 'SOLE_PROPRIETOR'
  : f.setup === 'manual' ? f.usecase || (f.volume === 'low' ? 'LOW_VOLUME' : '')
    : f.about === 'offers' ? 'MARKETING' : f.about === 'info' ? f.infoType : f.volume === 'low' ? 'LOW_VOLUME' : 'MIXED'
/** Whether a kind of campaign carries offers. */
const sellsIn = (f: RegistrationForm) => (f.setup === 'chat' ? f.about !== 'info' : ['MARKETING', 'LOW_VOLUME', 'MIXED', 'SOLE_PROPRIETOR'].includes(kindOf(f)))

// ---- The steps ----

export const STEPS = [
  { key: 'start', part: 1, label: 'Getting started' }, { key: 'business', part: 1, label: 'Business details' }, { key: 'address', part: 1, label: 'Address' }, { key: 'person', part: 1, label: 'Contact person' }, { key: 'verify', part: 1, label: 'Verify with Twilio' },
  { key: 'volume', part: 2, label: 'Volume' }, { key: 'texts', part: 2, label: 'How people agree', manual: 'Campaign details' }, { key: 'wording', part: 2, label: 'Wording and checklist', manual: 'How people agree' }, { key: 'review', part: 2, label: 'Review and send' },
] as const
export type StepKey = (typeof STEPS)[number]['key']

// ---- Lists, in Twilio's own values ----

export type Choice = { value: string; label: string; note?: string }
const words = (value: string) => { const t = value.replaceAll('_', ' ').toLowerCase(); return t[0].toUpperCase() + t.slice(1) }
const list = (...values: string[]): Choice[] => values.map(value => ({ value, label: value === 'NGO' ? 'NGO' : words(value) }))
/** List A: with a tax ID. */
export const INDUSTRIES = list('AGRICULTURE', 'AUTOMOTIVE', 'BANKING', 'CONSTRUCTION', 'CONSUMER', 'EDUCATION', 'ELECTRONICS', 'ENGINEERING', 'ENERGY', 'FAST_MOVING_CONSUMER_GOODS', 'FINANCIAL', 'FINTECH', 'FOOD_AND_BEVERAGE', 'GOVERNMENT', 'HEALTHCARE', 'HOSPITALITY', 'INSURANCE', 'JEWELRY', 'LEGAL', 'MANUFACTURING', 'MEDIA', 'NOT_FOR_PROFIT', 'OIL_AND_GAS', 'ONLINE', 'PROFESSIONAL_SERVICES', 'RAW_MATERIALS', 'REAL_ESTATE', 'RELIGION', 'RETAIL', 'TECHNOLOGY', 'TELECOMMUNICATIONS', 'TRANSPORTATION', 'TRAVEL')
/** List B: without one. */
export const SOLE_INDUSTRIES = list('AGRICULTURE', 'COMMUNICATION', 'CONSTRUCTION', 'EDUCATION', 'ENERGY', 'ENTERTAINMENT', 'FINANCIAL', 'GAMBLING', 'GOVERNMENT', 'HEALTHCARE', 'HOSPITALITY', 'HUMAN_RESOURCES', 'INSURANCE', 'LEGAL', 'MANUFACTURING', 'NGO', 'POLITICAL', 'POSTAL', 'PROFESSIONAL', 'REAL_ESTATE', 'RETAIL', 'TECHNOLOGY', 'TRANSPORTATION')
export const BUSINESS_TYPES: Choice[] = [
  { value: 'Limited Liability Corporation', label: 'LLC' }, { value: 'Corporation', label: 'Corporation' }, { value: 'Partnership', label: 'Partnership' }, { value: 'Co-operative', label: 'Co-operative' }, { value: 'Non-profit Corporation', label: 'Non-profit', note: 'Also for government offices' },
]
export const ID_TYPES: (Choice & { country?: string })[] = [
  { value: 'EIN', label: 'EIN (US)', country: 'US' }, { value: 'CBN', label: 'Business Number (Canada)', country: 'CA' }, { value: 'CN', label: 'Company Number (UK)' }, { value: 'ACN', label: 'ACN (Australia)' }, { value: 'CIN', label: 'CIN (India)' },
  { value: 'VAT', label: 'VAT (Estonia)' }, { value: 'VATRN', label: 'VAT registration (Romania)' }, { value: 'RN', label: 'Registration Number (Israel)' }, { value: 'Other', label: 'Other' },
]
export const REGIONS: Choice[] = [{ value: 'AFRICA', label: 'Africa' }, { value: 'ASIA', label: 'Asia / Pacific' }, { value: 'EUROPE', label: 'Europe' }, { value: 'LATIN_AMERICA', label: 'Latin America' }, { value: 'USA_AND_CANADA', label: 'USA & Canada' }]
export const POSITIONS: Choice[] = [{ value: 'CEO', label: 'CEO' }, { value: 'Director', label: 'Director' }, { value: 'GM', label: 'General manager' }, { value: 'VP', label: 'Vice president' }, { value: 'CFO', label: 'CFO' }, { value: 'General Counsel', label: 'General Counsel' }, { value: 'Other', label: 'Other' }]
export const EXCHANGES = ['NASDAQ', 'NYSE', 'AMEX', 'AMX', 'ASX', 'B3', 'BME', 'BSE', 'FRA', 'ICEX', 'JPX', 'JSE', 'KRX', 'LON', 'NSE', 'OMX', 'SEHK', 'SGX', 'SSE', 'STO', 'SWX', 'SZSE', 'TSX', 'TWSE', 'VSE', 'OTHER']

const SINGLE: Choice[] = [
  { value: 'CUSTOMER_CARE', label: 'Customer care', note: 'Answers, appointments and help' }, { value: 'ACCOUNT_NOTIFICATION', label: 'Account notification', note: 'Reminders and updates about an account' }, { value: 'DELIVERY_NOTIFICATION', label: 'Delivery notification', note: 'Where an order is' },
  { value: '2FA', label: 'Sign-in codes', note: 'One-time codes and new passwords' }, { value: 'SECURITY_ALERT', label: 'Security alert', note: 'Something needs their attention' }, { value: 'FRAUD_ALERT', label: 'Fraud alert', note: 'Warnings about misuse of an account' },
  { value: 'HIGHER_EDUCATION', label: 'Higher education', note: 'For colleges and universities' }, { value: 'POLLING_VOTING', label: 'Polling', note: 'Surveys and votes that are not political' }, { value: 'PUBLIC_SERVICE_ANNOUNCEMENT', label: 'Public service', note: 'Raising awareness of something important' },
]
/** For "Reminders, answers and updates". */
export const INFO_TYPES = SINGLE
export const USE_CASES: Choice[] = [
  { value: 'LOW_VOLUME', label: 'Low volume mixed', note: 'Several kinds of texts, up to 6,000 a day. The cheapest one' }, { value: 'MIXED', label: 'Mixed', note: 'Several kinds of texts, for high volume' }, { value: 'MARKETING', label: 'Marketing', note: 'Offers and promotions' }, ...SINGLE,
]
export const useCaseLabel = (value: string) => (value === 'SOLE_PROPRIETOR' ? 'Sole proprietor' : USE_CASES.find(u => u.value === value)?.label ?? words(value || 'not chosen'))
export const WAYS: Choice[] = [
  { value: 'form', label: 'Website form' }, { value: 'paper', label: 'Paper form' }, { value: 'facebook', label: 'Facebook lead form' }, { value: 'qr', label: 'QR code' }, { value: 'kiosk', label: 'Kiosk' }, { value: 'spoken', label: 'In person or on the phone' }, { value: 'keyword', label: 'Texting a word' },
]
export const LIMITS = { description: [40, 4096], sample: [20, 1024], flow: [40, 2048], confirmation: [20, 320], keyword: [1, 255], url: [8, 2048] } as const

// ---- Prices, in cents ----

/** What Twilio charges to the card on the owner's Twilio account. */
export const FEES = {
  checked: '2026-12-24', url: 'https://help.twilio.com/articles/1260803965530',
  /** High volume is $4.50 and a closer look at the business for $41.50. */
  business: { low: 450, high: 4600, sole: 450 },
  /** Once per campaign, when it is reviewed. */
  review: 1500,
  monthly: { LOW_VOLUME: 150, SOLE_PROPRIETOR: 200, other: 1000 } as Record<string, number>,
  /** A failed email check of a company on a stock exchange. */
  emailCheck: 1250,
}
export type RegistrationPrice = { business: number; review: number; once: number; monthly: number; kind: string }
/** `has`: what is registered already is not paid for again. */
export function priceOf(f: RegistrationForm, has: { business?: boolean; campaign?: boolean } = {}): RegistrationPrice {
  const kind = kindOf(f), business = has.business ? 0 : FEES.business[pathOf(f) === 'sole' ? 'sole' : f.volume], review = has.campaign ? 0 : FEES.review
  return { business, review, once: business + review, monthly: FEES.monthly[kind] ?? FEES.monthly.other, kind }
}
export const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`

// ---- Is it filled in right? ----

export type Problems = Partial<Record<keyof RegistrationForm | 'taxId', string>>
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|proton|protonmail|pm|gmx|mail|zoho|yandex|hey|fastmail)\.[a-z.]+$/i
const DISPOSABLE = /@(mailinator|guerrillamail|10minutemail|tempmail|temp-mail|yopmail|trashmail|sharklasers|getnada|maildrop|dispostable|throwawaymail|fakeinbox|mintemail|moakt|mohmal)\.[a-z.]+$/i
/** What companies put behind their name. */
export const COMPANY = /(^|[\s,.])(l\.?l\.?c|inc|incorporated|corp|corporation|ltd|limited|co|company|pllc|l\.?l\.?p|l\.?p|p\.?c)\.?$/i
const NOT_SOLE = /\b(l\.?l\.?c|inc|incorporated|corp|corporation|ltd)\b\.?/i
const PO_BOX = /\bp\.?\s*o\.?\s*box\b|\bpost office box\b/i
export const isLink = (v: string) => { try { const u = new URL(v); return u.protocol === 'https:' && u.hostname.includes('.') && v.length <= LIMITS.url[1] } catch { return false } }
/** "example.com" is meant as https://example.com. */
export const asLink = (v: string) => { const t = v.trim(); return !t || /^[a-z][a-z\d+.-]*:/i.test(t) ? t : `https://${t}` }
export const domainOf = (v: string) => { try { return new URL(asLink(v)).hostname.replace(/^www\./, '') } catch { return '' } }
const northAmerican = (v: string) => /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(v)
/** Undefined when it is long enough and not too long. */
export const lengthProblem = (v: string, [min, max]: readonly [number, number]) => (!v.trim() ? 'This is still empty' : v.trim().length < min ? `At least ${min} characters. This has ${v.trim().length}` : v.trim().length > max ? `At most ${max.toLocaleString('en-US')} characters. This has ${v.trim().length.toLocaleString('en-US')}` : undefined)
const link = (v: string, what: string) => (!v.trim() ? `Add ${what}` : isLink(v) ? undefined : /^http:/i.test(v) ? 'It has to start with https' : 'This is not a web address')

/** Checked in the browser only. Null when it is fine. */
export function taxIdProblem(idType: string, value: string): string | null {
  const v = value.trim(), digits = v.replace(/\D/g, '')
  if (!v) return 'Type your number'
  if (idType === 'EIN') return /^\d{3}-\d{2}-\d{4}$/.test(v) ? 'That looks like a Social Security number. An EIN is written like 12-3456789' : digits.length !== 9 || /[^\d\s-]/.test(v) ? 'An EIN has 9 digits, like 12-3456789' : null
  if (idType === 'CBN') return digits.length === 9 ? null : digits.length > 9 ? 'Only the first 9 digits, without what comes after them' : 'A Business Number has 9 digits'
  return v.length < 3 ? 'That is too short' : null
}
/** The way Twilio wants to see it. */
export const showTaxId = (idType: string, value: string) => { const d = value.replace(/\D/g, ''); return idType === 'EIN' ? (d.length > 2 ? `${d.slice(0, 2)}-${d.slice(2, 9)}` : d) : idType === 'CBN' ? d.slice(0, 9) : value.trim() }

/** What still stops this step, by field. Nothing in it means Continue works. */
export function problemsIn(f: RegistrationForm, step: StepKey): Problems {
  const out: Problems = {}, sole = pathOf(f) === 'sole'
  const need = (key: keyof RegistrationForm, what: string) => { if (!String(f[key] ?? '').trim()) out[key] = what }
  const say = (key: keyof Problems, why: string | undefined | false) => { if (why) out[key] ??= why }
  if (step === 'start') {
    need('country', 'Pick one'); need('hasTaxId', 'Pick one')
    say('hasTaxId', f.country === 'other' && f.hasTaxId === 'no' && 'Without a US or Canadian address and without a tax ID, local numbers can\'t text the US.')
  }
  if (step === 'business' && sole) {
    need('soleName', 'Add your name or the name of your business'); need('mobile', 'Add your mobile number')
    say('soleName', NOT_SOLE.test(f.soleName) && 'An LLC, Inc or Corp has a tax ID. Go back one step and choose Yes, or carriers will turn this down.')
    say('mobile', !northAmerican(f.mobile) && 'This has to be a mobile number in the US or Canada')
  } else if (step === 'business') {
    need('legalName', 'Add the name your business is registered under'); need('businessType', 'Pick one'); need('industry', 'Pick one'); need('idType', 'Pick one'); need('email', 'Add an email address')
    say('email', DISPOSABLE.test(f.email) ? 'That is a throwaway address. Use one you keep' : !EMAIL.test(f.email.trim()) && 'This is not an email address')
    if (!f.regions.length) out.regions = 'Pick at least one'
    if (!f.taxIdSeen) out.taxId = 'Type your number'
    if (f.listed) { need('exchange', 'Pick one'); need('ticker', 'Add the ticker symbol'); need('listedEmail', 'Add an email address'); say('listedEmail', (!EMAIL.test(f.listedEmail.trim()) || FREE_MAIL.test(f.listedEmail)) && 'Use an address at the domain of the company') }
  }
  if (step === 'address') {
    need('addressCountry', 'Pick one'); need('state', f.addressCountry === 'US' ? 'Pick the state' : f.addressCountry === 'CA' ? 'Pick the province' : 'Add the state or province'); need('street', 'Add the street and number'); need('city', 'Add the city'); need('postal', f.addressCountry === 'US' ? 'Add the ZIP code' : 'Add the postal code')
    const us = f.addressCountry === 'US', ca = f.addressCountry === 'CA'
    say('state', (us || ca) && !/^[A-Z]{2}$/.test(f.state) && 'Two letters, like CA')
    say('postal', us ? !/^\d{5}$/.test(f.postal.trim()) && 'A ZIP code has 5 digits' : ca && !/^[a-z]\d[a-z] ?\d[a-z]\d$/i.test(f.postal.trim()) && 'A Canadian postal code looks like K1A 0B1')
    say('street', !sole && PO_BOX.test(`${f.street} ${f.suite}`) && 'Use a street address. Carriers do not take a P.O. box from a business with a tax ID')
    say('addressCountry', sole && !us && !ca && 'Without a tax ID the address has to be in the US or Canada')
  }
  if (step === 'person') {
    need('firstName', 'Add the first name'); need('lastName', 'Add the last name'); need('personEmail', 'Add an email address'); need('personPhone', 'Add a phone number')
    say('firstName', !/\p{L}{2}/u.test(f.firstName) && 'Use the real name, as on the ID'); say('lastName', !/\p{L}{2}/u.test(f.lastName) && 'Use the real name, as on the ID')
    say('personEmail', DISPOSABLE.test(f.personEmail) ? 'That is a throwaway address. Use one you keep' : !EMAIL.test(f.personEmail.trim()) && 'This is not an email address')
    say('personPhone', !/^\+\d{8,15}$/.test(f.personPhone) && 'This is not a phone number')
    need('position', 'Pick one'); need('title', 'Add a title, for example Owner')
  }
  if (step === 'texts' && f.setup === 'chat') {
    say('about', f.lending && f.about !== 'info' && 'Carriers do not let you advertise loans by text. Choose "Reminders, answers and updates".')
    if (f.about === 'info' && !INFO_TYPES.some(t => t.value === f.infoType)) out.infoType = 'Pick one'
    need('service', 'Say it in a few words, like kitchen remodeling'); say('service', f.service.trim().length > 80 && 'A few words are enough')
    say('website', link(f.website, 'the address of your website'))
    if (f.ageGated || f.lending) say(f.ageGated ? 'ageGated' : 'lending', 'For this, the form has to ask for the date of birth, and the chat form does not. Switch to the manual setup and use a form that does.')
    if (!f.onlyForm) out.onlyForm = 'Confirm this'
  } else if (step === 'texts') {
    if (!sole && !USE_CASES.some(u => u.value === kindOf(f))) out.usecase = 'Pick one'
    say('usecase', !sole && ((f.volume === 'low' && kindOf(f) === 'MIXED' && 'For low volume, choose Low volume mixed') || (f.volume === 'high' && kindOf(f) === 'LOW_VOLUME' && 'For high volume, choose Mixed')))
    say('website', link(f.website, 'the address of your website')); say('description', lengthProblem(f.description, LIMITS.description))
    const bad = f.samples.findIndex(s => lengthProblem(s, LIMITS.sample))
    if (f.samples.length < 2 || bad >= 0) out.samples = `Sample ${Math.max(bad, 0) + 1}: ${lengthProblem(f.samples[bad] ?? '', LIMITS.sample)}`
    say('lending', f.lending && kindOf(f) === 'MARKETING' && 'Carriers do not let you advertise loans by text')
  }
  if (step === 'wording' && f.setup === 'manual') {
    if (!f.ways.length) out.ways = 'Pick every way you use'
    say('ways', f.ways.includes('spoken') && sellsIn(f) && 'Offers need a yes in writing. Take this one out, or choose a kind of campaign without offers.')
    say('formUrl', link(f.formUrl, 'a link to the form or a picture of it')); say('flow', lengthProblem(f.flow, LIMITS.flow)); say('confirmation', lengthProblem(f.confirmation, LIMITS.confirmation))
    say('privacyUrl', link(f.privacyUrl, 'the link to your privacy policy')); say('termsUrl', link(f.termsUrl, 'the link to your terms'))
    if (f.ways.includes('keyword')) say('keyword', lengthProblem(f.keyword, LIMITS.keyword) ? 'Add the word people text' : !/^[a-z\d]+([\s,]+[a-z\d]+)*[\s,]*$/i.test(f.keyword.trim()) && 'Only letters and digits, like JOIN')
  }
  if (step === 'wording') { const open = checklistFor(f.setup).filter(c => c.confirm && !f.ticks.includes(c.key)); if (open.length) out.ticks = open.length === 1 ? 'One point is still open' : `${open.length} points are still open` }
  return out
}
/** Worth knowing, but it stops nobody. */
export function warningsIn(f: RegistrationForm): Problems {
  const out: Problems = {}, site = domainOf(f.website), at = (mail: string) => mail.split('@')[1]?.toLowerCase() ?? ''
  if (['Corporation', 'Limited Liability Corporation'].includes(f.businessType) && f.legalName.trim() && !COMPANY.test(f.legalName.trim())) out.legalName = `There is no ${f.businessType === 'Corporation' ? 'Inc or Corp' : 'LLC'} at the end. Check your letter from the IRS.`
  for (const key of pathOf(f) === 'sole' ? [] : ['email', 'personEmail'] as const) {
    if (FREE_MAIL.test(f[key])) out[key] = 'Carriers often turn down free addresses. One at your own domain is much safer.'
    else if (f[key].includes('@') && site && !at(f[key]).endsWith(site) && !site.endsWith(at(f[key]))) out[key] = `This is not at ${site}, the domain of your website. Twilio can turn that down.`
  }
  return out
}

/** `confirm`: only the owner can know. The rest the CRM finds out by itself. */
export type ChecklistPoint = { key: string; text: string; confirm?: boolean }
export const checklistFor = (setup: RegistrationForm['setup']): ChecklistPoint[] => setup === 'chat' ? [
  { key: 'loads', text: 'Your website opens without errors' }, { key: 'policies', text: 'A privacy policy and terms are on it' }, { key: 'contact', text: 'Your business address and phone number are on it' },
  { key: 'no_affiliates', text: 'Nowhere does it mention affiliates or bought leads', confirm: true }, { key: 'chat', text: 'The chat form is installed' }, { key: 'only_form', text: 'No other form on that page collects phone numbers for texting' },
] : [
  { key: 'loads', text: 'Your website opens without errors' }, { key: 'contact', text: 'It shows your name and how to reach you' }, { key: 'names', text: 'Any other business name on it is explained', confirm: true }, { key: 'links', text: 'The links to your website and your form are here and open' },
  { key: 'way_shown', text: 'The form or picture shows how people agree', confirm: true }, { key: 'form_wording', text: 'Next to the box is everything carriers want to read' }, { key: 'privacy_reachable', text: 'The privacy policy can be reached from the form' }, { key: 'policies', text: 'Your terms are published' },
  { key: 'no_affiliates', text: 'You text no lists that were bought, rented or came from affiliates', confirm: true },
]

// ---- Checks before sending ----

export type CheckState = 'ok' | 'fix' | 'warn' | 'waiting'
/** Where something is put right: a field here, or a place outside of the form. */
export type Place = { step: StepKey; field?: keyof RegistrationForm } | { url: string }
export type RegistrationCheck = { key: string; title: string; state: CheckState; text: string; /** What to paste, when that is the fix. */ copy?: string; place?: Place }

// ---- Reasons for being turned down ----

/** `edit`: fix it and send it again, free. `new`: only a new campaign helps, which costs the review again. `over`: the business has to be registered again too. `no`: only an appeal at Twilio. `wait`: nothing to fix here. */
export type Again = 'edit' | 'new' | 'over' | 'no' | 'wait'
type Spot = 'profile' | 'business' | 'listed' | 'description' | 'texts' | 'samples' | 'details' | 'flow' | 'formUrl' | 'form' | 'install' | 'confirmation' | 'privacy' | 'terms' | 'website' | 'mobile' | 'twilio'
type Entry = { codes: number[]; means: string; fix: string; spot: Spot; again: Again }
const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const e = (codes: number | number[], means: string, fix: string, spot: Spot, again: Again = 'edit'): Entry => ({ codes: [codes].flat(), means, fix, spot, again })
const CODES: Entry[] = [
  // The business profile. Everything is put right on Twilio's site.
  e(18601, 'Twilio can\'t connect your business name with your website', 'Put your legal name on the website, for example at the bottom of every page.', 'profile'),
  e(18602, 'Your tax ID couldn\'t be verified', 'Copy it from your letter from the IRS.', 'profile'),
  e(18603, 'Your address couldn\'t be verified', 'Use the address on your letter from the IRS.', 'profile'),
  e([18604, 18605], 'The contact person couldn\'t be verified', 'Use an owner or employee with their real details.', 'profile'),
  e(18606, 'The email address has another domain than your website', 'Use an address at your own domain.', 'profile'),
  // The business (its "brand").
  e(30795, 'Your tax ID and legal name don\'t belong together. This is the most common reason', 'Make both match your CP 575 or 147C letter from the IRS, letter for letter.', 'business'),
  e(30799, 'Your details couldn\'t be verified', 'Compare each one with your letter from the IRS. If they are all right, ask Twilio Support to look at it.', 'business'),
  e(30796, 'A private company was registered as public, or the stock details are wrong', 'Set "Is the company on a stock exchange?" to No, or correct the exchange and ticker.', 'listed'),
  e([30797, 30798], 'Twilio found no government office or non-profit under these details', 'Choose the right business type.', 'business'),
  e(30701, 'One of the details is not valid', 'Correct the detail that is named.', 'business'),
  e([30702], 'Carriers don\'t have your registration any more', 'Write to Twilio Support before you register again.', 'twilio', 'wait'),
  e(30758, 'The kind of registration number is missing', 'Add it to your business profile at Twilio.', 'profile'),
  e(30759, 'Your Twilio account isn\'t allowed to do this yet', 'Ask Twilio Support to switch on registering for US texts.', 'twilio', 'wait'),
  e([30753, 30754], 'The email or the address was not accepted', 'Use a real one that belongs to the business.', 'business'),
  e([30729, 30755], 'This country can\'t register this way', 'Register with a tax ID, or text from a toll-free number.', 'business'),
  e(30756, 'A name looks made up', 'Use the real first and last name.', 'business'),
  e(30757, 'The registration number is missing', 'Add it to your business profile at Twilio.', 'profile'),
  e([30703, 30712], 'This business is registered already, or too many times', 'Use the registration that is there.', 'twilio'),
  e([30747, 30748, 30749], 'This address, phone number or email was used too often', 'Use another one.', 'business'),
  e(30750, 'This mobile number was used for 3 registrations already', 'Use another mobile number.', 'mobile'),
  e(30751, 'This is not a normal mobile number', 'Use a real mobile number in the US or Canada, not an internet one.', 'mobile'),
  e(30752, 'You didn\'t reply YES in time', 'Click "Send the text again" and reply within 24 hours.', 'mobile'),
  e(30734, 'Twilio doesn\'t take this registration from the CRM on your account', 'Register on Twilio\'s site. Everything is ready to copy here.', 'twilio'),
  e(30793, 'Twilio did not accept how the CRM attached your business profile. This is not your mistake', 'Register on Twilio\'s site. Everything is ready to copy here.', 'twilio'),
  e([30790, 30791, 30792, 30794], 'Twilio had a problem of its own', 'Try again later.', 'twilio', 'wait'),
  e(span(21736, 21741), 'The email check for companies on a stock exchange wasn\'t finished', `Use an address at the domain of the company and ask for the email again. Twilio charges ${dollars(FEES.emailCheck)} for that.`, 'listed'),
  // The campaign, free to send again.
  e(30886, 'The description is too vague', 'Say who texts, who gets the texts and why.', 'description'),
  e([30977, 30918, 30914], 'Your registered name is missing or different', 'Write your legal name, and next to it the name customers know.', 'description'),
  e([30984, 30534], 'There is template or test text that was never filled in', 'Write what you really send.', 'description'),
  e(30535, 'Texts that people send to their friends have rules of their own', 'Send one to each friend, name who sent it, and give nothing for it.', 'description'),
  e(30911, 'The same text stands in several fields', 'Write each one on its own.', 'texts'),
  e(30910, 'Not all of it is in English', 'Translate it.', 'texts'),
  e([30912, 30532, 30533], 'It reads like one person texting another', 'Say that the business sends these texts with software.', 'description'),
  e(30916, 'It is not clear whose customers these are', 'Say that you only text about your own services, to people who asked you.', 'description'),
  e(30895, 'Loans were not declared', 'Tick "Loans or financing" and say "Direct lending" in the description.', 'details'),
  e([30893, 30969, 30985, 30537, 30538], 'The samples don\'t fit what you registered', 'Use real texts of exactly that kind, with your name and STOP.', 'samples'),
  e(30889, 'You said there are phone numbers in your texts, but no sample shows one', 'Add one to a sample, or untick it.', 'samples'),
  e([30892, 30963, 30964], 'There is a shortened link, or one without https', 'Write out the full https link.', 'samples'),
  e([30896, 30909, 30899, 30902, 30509, 30709], 'It is not clear how people agree, or nobody could see it', 'Name every way you use, with a link that anyone can open.', 'flow'),
  e([30543, 30555, 30965, 30980, 30510], 'The link to the form is missing, doesn\'t open, or has no phone field', 'Link the exact page, or a clear picture of the form.', 'formUrl'),
  e(30988, 'The chat form was not found on your website', 'Put the code on exactly that page.', 'install'),
  e([30978, 30979, 30982, 30983], 'There is no proof for texting a word, the phone script or the paper form', 'Add a picture of it, or the whole script.', 'formUrl'),
  e(30546, 'How people agree was not changed the way reviewers asked', 'Make the changes, and say in the text how people agree now.', 'flow'),
  e(30553, 'People can only get their codes by text', 'Offer another way too, such as email, and write that down.', 'flow'),
  e(30554, 'People donate by replying to a text', 'Send them to a page with https to pay, and write that down.', 'flow'),
  e(30517, 'Reminders about a full cart have rules of their own', 'Ask for the yes once more by text, name these reminders in your form and terms, and send one for each cart.', 'flow'),
  e(30913, 'One yes stands for offers and for other texts', 'Give each its own box.', 'form'),
  e([30556, 30548], 'One yes stands for texts and for something else', 'Give texts a box of their own.', 'form'),
  e(30925, 'The box is missing or ticked already', 'Use a separate box that is empty.', 'form'),
  e([30923, 30931], 'People have to agree to go on', 'Make the box optional.', 'form'),
  e([30924, 30539, 30544, 30545, 30547, 30551, 30568, 30569, 30570], 'Something is missing next to the box', 'It has to name your business, say "text messages", what they are about, how often, that rates may apply, HELP and STOP.', 'form'),
  e([30549, 30550, 30564], 'The links to your policies are missing or not next to the box', 'Put both links right there.', 'form'),
  e(30540, 'The confirmation text is not complete', 'Use the full one. If the text you registered is wrong itself, only a new campaign helps.', 'confirmation'),
  e(30987, 'People agreed to something else than what you text', 'Make the words next to the box match your texts.', 'form'),
  e(30927, 'The proof shows another company', 'Show your registered name.', 'form'),
  e(30552, 'The proof shows staff agreeing, not the customer', 'Show the step the customer does.', 'formUrl'),
  e([30933, 30908, 30973, 30974, 30536], 'The privacy policy is missing, wrong, broken or too short', 'Give a direct https link to the full page.', 'privacy'),
  e([30932, 30981, 30967], 'The privacy policy doesn\'t say that numbers aren\'t shared, doesn\'t name you, or there are two versions', 'Add the sentence and your name, and use one link everywhere.', 'privacy'),
  e([30934, 30882, 30975, 30976, 30968, 30522], 'The terms are missing, wrong, broken, too short, or there are two versions', 'Give a direct https link to the full page.', 'terms'),
  e(span(30557, 30563), 'A line is missing in your terms', 'They have to say your name, how often, what about, HELP, STOP, that rates may apply and that carriers are not liable.', 'terms'),
  e([30891, 30907, 30919, 30920, 30921, 30922], 'Your website is down, doesn\'t show your name or contact, is only a form, needs a sign-in, or doesn\'t fit', 'Fix the website, then send again.', 'website'),
  e(30888, 'Nobody checks the age', 'Ask for the full date of birth in the form.', 'form'),
  e([30887, 30890], 'The reply to STOP or HELP is not complete', 'Twilio answers these by itself. If it still says so, only a new campaign helps.', 'twilio', 'new'),
  e([30880, 30901], 'Twilio gave no reason, or it took too long', 'Check again. If nothing changes, ask Twilio Support.', 'twilio', 'wait'),
  // The campaign, only with a new one.
  e([30900, 30542, 30928, 30929], 'This is the wrong kind of campaign', 'Make a new campaign of the right kind.', 'details', 'new'),
  e(30986, 'The kind of campaign doesn\'t match your texts', 'Change the texts so they match. If the kind itself is wrong, make a new campaign.', 'texts'),
  e(30894, 'The campaign belongs to another business', 'Start over with the business that really sends.', 'business', 'over'),
  e(30926, 'There are several businesses in one campaign', 'Name only the business that is registered. If another one sends, register that one.', 'texts'),
  e(30898, 'There are too many registrations with this tax ID', 'Use the one that is there.', 'twilio', 'new'),
  e([30903, 30915], 'You have a tax ID or a company name, so you can\'t register without one', 'Start over and choose "Yes" for the tax ID.', 'business', 'over'),
  e([30881, 30972], 'The contact email or person was not accepted', 'Correct the contact in your business profile at Twilio, then start over.', 'profile', 'over'),
  e(30971, 'The contact email is a free address', 'Showing that address on your website is enough. Otherwise use one at your own domain.', 'website'),
  e([30991, 30994], 'Your business wasn\'t approved yet', 'Wait until it is, then send again.', 'twilio', 'wait'),
  e([30930, 30995], 'You reached the number of campaigns you can have', 'Delete the ones you don\'t use, on Twilio\'s site.', 'twilio', 'new'),
  // Nothing to fix.
  e(30990, 'Your texts broke a rule of the carriers', 'The email Twilio sent you says which one. Stop texting until they have cleared it.', 'twilio', 'wait'),
  e([30566, 30567], 'Doing school work for others, or practice messages that pretend to be a scam', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30883, ...span(30953, 30958)], 'Adult content, hate, alcohol, guns or tobacco', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30884, 30885, 30959, 30960, 30962], 'It looks like spam, or misleading', 'If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e(30897, 'Content that isn\'t allowed', 'If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30940, 30941, 30565], 'Cannabis or prescription drugs', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30942, 30943, 30949, 30950], 'Advertising loans, collecting for others, debt relief or credit repair', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30944, 30945], 'Gambling or sweepstakes', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30946, 30947, 30948], 'Stock tips, crypto or risky investments', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e([30951, 30952], 'Leads for other companies, selling through a network, or something that is not legal everywhere in the US', 'Carriers don\'t carry texts about this. If that is a mistake, ask Twilio Support for an appeal.', 'twilio', 'no'),
  e(30961, 'Your website address has a bad reputation', 'Get it off the lists of dangerous sites first. After that, make a new campaign.', 'website', 'new'),
  e(30966, 'People said yes to somebody else, or the numbers came from a list', 'Only people who said yes to you count. Collect it yourself, for example with the chat form.', 'flow'),
]
const BY_CODE = new Map(CODES.flatMap(c => c.codes.map(code => [code, c] as const)))
export const KNOWN_CODES = [...BY_CODE.keys()]

/** What the locked wording can't be the answer to, for people who use the chat form. */
const CHAT_FIX: Partial<Record<Spot, string>> = {
  description: 'The wording is written for you from your business details. Check that your legal name, the name customers know and what you do are right.',
  texts: 'The wording is written for you from your business details. Check what you do and what you text about.', samples: 'The samples are written for you. Check what you do, what you text about, and that your website says the same.',
  flow: 'The words are written for you. Open the page with the chat form and check that it shows without a sign-in, and that no other form there asks for a phone number.', confirmation: 'The text is written for you. Make sure your legal name is right.',
  form: 'The words in the chat form are right. Look for another form on your website that asks for a phone number, and take that field out.', formUrl: 'Open the page with the chat form and check that it shows without a sign-in.',
  privacy: 'The CRM writes your privacy policy. Open it and check that it loads for everyone and names your registered business. Your website has to link to that same page.',
  terms: 'Twilio wants the terms at the address of your website. Copy their text to a page there, and enter that address under "Privacy policy and terms".',
}
const PROFILE_PAGE = 'https://1console.twilio.com/us1/develop/trusthub/compliance-profiles/primary', REGISTRATIONS_PAGE = 'https://1console.twilio.com/us1/develop/trusthub/registrations/a2p-brands/brands'
/** The exact pages on Twilio's site. */
export const TWILIO_PAGES = { profile: PROFILE_PAGE, registrations: REGISTRATIONS_PAGE, support: 'https://help.twilio.com', errors: 'https://www.twilio.com/docs/api/errors' }
function spotPlace(spot: Spot, chat: boolean, sole: boolean): Place {
  const at = (step: StepKey, field?: keyof RegistrationForm): Place => ({ step, field })
  switch (spot) {
    case 'profile': return { url: PROFILE_PAGE }
    // With a tax ID the details are in the profile at Twilio. Without one, the CRM sends them from here.
    case 'business': return sole ? at('business') : { url: PROFILE_PAGE }
    case 'listed': return at('business', 'listed')
    case 'mobile': return at('business', 'mobile')
    case 'twilio': return { url: REGISTRATIONS_PAGE }
    case 'website': return at('texts', 'website')
    case 'install': return at('texts')
    case 'details': return at('texts', chat ? 'about' : 'usecase')
    case 'privacy': return chat ? { url: '/settings/widget' } : at('wording', 'privacyUrl')
    case 'terms': return chat ? { url: '/settings/widget' } : at('wording', 'termsUrl')
    case 'form': case 'formUrl': return chat ? at('texts', 'website') : at('wording', 'formUrl')
    case 'flow': case 'confirmation': return chat ? at('texts', 'website') : at('wording', spot)
    default: return chat ? at('texts', 'service') : at('texts', spot === 'texts' ? 'description' : spot)
  }
}
export type Reason = { code: number | null; means: string; fix: string; /** What Twilio wrote itself. */ said: string; url: string; again: Again; place: Place }
/** A reason in plain words. One the CRM does not know is shown the way Twilio wrote it. */
export function reasonFor(error: { code: number | null; said?: string; url?: string; fields?: string[] }, setup: RegistrationForm['setup'] = 'manual', sole = false): Reason {
  const known = error.code ? BY_CODE.get(error.code) : undefined, chat = setup === 'chat', url = error.url || (error.code ? `${TWILIO_PAGES.errors}/${error.code}` : TWILIO_PAGES.support), said = error.said?.trim() ?? ''
  if (!known) return { code: error.code, means: said || 'Twilio gave no reason', fix: 'Open the page of this code at Twilio. It says what helps.', said, url, again: 'edit', place: spotPlace(fieldSpot(error.fields?.[0]), chat, sole) }
  return { code: error.code, means: known.means, fix: (chat && CHAT_FIX[known.spot]) || known.fix, said, url, again: known.again, place: spotPlace(known.spot, chat, sole) }
}
/** Twilio names the field also for codes it adds later. */
const fieldSpot = (field = ''): Spot => (/SAMPLE/i.test(field) ? 'samples' : /FLOW/i.test(field) ? 'flow' : /DESCRIPTION/i.test(field) ? 'description' : /PRIVACY/i.test(field) ? 'privacy' : /TERMS/i.test(field) ? 'terms' : 'twilio')

// ---- What the screens get ----

/** What is sent word for word. */
export type RegistrationTexts = { description: string; samples: string[]; flow: string; confirmation: string; privacyUrl: string; termsUrl: string; formUrl: string; website: string; links: boolean; phones: boolean; keyword: string; ageGated: boolean; lending: boolean; kind: string }
export type Stage = 'none' | 'waiting' | 'approved' | 'failed' | 'suspended' | 'reply'
/** `says`: how it stands. `next`: what happens now. */
export type StageView = { stage: Stage; says: string; next: string; since: number | null; reasons: Reason[] }
/** The business as Twilio has it. Its tax ID is dropped before anything else happens with the answer. */
export type TwilioBusiness = { legalName: string; businessType: string; industry: string; website: string; regions: string[]; address: string; person: string; personEmail: string; personPhone: string; title: string }
/** `ready`: a US text from it arrived. `getting_ready`: carriers are still setting it up. `says` starts with the words below. */
export type RegisteredNumber = { sid: string; number: string; label: string | null; state: 'ready' | 'getting_ready' | 'waiting' | 'out'; says: string; /** It belongs to another messaging service at Twilio. */ elsewhere?: string }
/** How a number stands, in the same words at the number itself and in the registration. */
export const NUMBER_SAYS: Record<RegisteredNumber['state'], string> = { ready: 'Registered for texts', getting_ready: 'Carriers are setting it up', waiting: 'Registration in review', out: 'Not registered for texts' }
/** Asked before a new campaign goes out. `named`: the numbers, the way they are read. */
export const movesOver = (named: string, many: boolean) => `${named} still ${many ? 'belong' : 'belongs'} to the registration you started over from. Your new campaign needs ${many ? 'them, so the CRM moves them' : 'it, so the CRM moves it'} over right before the campaign goes out. Calls and incoming texts go on as before.`
export type CopyRow = { label: string; value: string; /** Only in the browser, or typed at Twilio. */ secret?: boolean; hint?: string; /** Asked for when it is made, and not when it is changed later. */ once?: boolean }
export type CopyList = { title: string; url: string; open: string; /** What to click there first. */ how: string; rows: CopyRow[] }
export type RegistrationView = {
  /** Null until a Twilio account is connected. */
  account: string | null
  started: boolean
  /** Something was sent, so part of it can't be changed any more. */
  sent: { business: boolean; campaign: boolean }
  form: RegistrationForm
  done: StepKey[]
  profile: StageView
  twilioBusiness: TwilioBusiness | null
  business: StageView & { triesLeft: number; score: number | null }
  campaign: StageView & { canEdit: boolean | null; /** The kind it was sent as. That can only change with a new one. */ kind: string | null }
  /** How it is sent. Null until the free rehearsal said which one works. */
  way: { kind: 'automatic' | 'guided' | null; says: string; running: boolean }
  price: RegistrationPrice
  /** What the owner said yes to. */
  agreed: { once: number; monthly: number; at: number } | null
  texts: RegistrationTexts
  /** The words that went out, or will by themselves. Null while nothing was sent. */
  registered: RegistrationTexts | null
  checks: { at: number; list: RegistrationCheck[]; /** Nothing that stops it is open. */ passed: boolean; /** They belong to what is filled in now. */ current: boolean } | null
  checklist: (ChecklistPoint & { state: 'yes' | 'no' | 'unknown'; why?: string })[]
  /** Asked Twilio and got no answer. Nothing is paid twice without asking. */
  lost: 'business' | 'campaign' | null
  /** What went wrong the last time something was sent. */
  trouble: string | null
  numbers: RegisteredNumber[]
  /** Your numbers that are still in the messaging service of a registration you started over from. They have to leave it before a new campaign can have them. */
  leftBehind: string[]
  copy: { profile: CopyList; business: CopyList; campaign: CopyList }
  /** The chat on the website, where people agree. */
  chat: { online: boolean; on: boolean; topics: string; offers: string }
  ai: boolean
  lastLookAt: number | null
}
/** Business and campaign together, for the mark at the last step. Null before anything is sent. */
export const outcome = ({ business, campaign, sent }: Pick<RegistrationView, 'business' | 'campaign' | 'sent'>): 'approved' | 'waiting' | 'failed' | null =>
  [business, campaign].some(p => p.stage === 'failed' || p.stage === 'suspended') ? 'failed' : campaign.stage === 'approved' && business.stage === 'approved' ? 'approved' : sent.business || sent.campaign ? 'waiting' : null
/** Where the owner goes on: the first step that waits for them. Twilio's check takes days, so while it runs the rest can be filled in. */
export const nextStep = (v: Pick<RegistrationView, 'sent' | 'done' | 'profile'>): StepKey => (v.sent.business || v.sent.campaign ? 'review' : STEPS.find(s => !v.done.includes(s.key) && (s.key !== 'verify' || v.profile.stage === 'none' || v.profile.stage === 'failed'))?.key ?? 'review')
