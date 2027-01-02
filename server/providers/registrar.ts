import parsePhoneNumber from 'libphonenumber-js'
import type { DomainOffer, DomainOrder, DomainPerson } from '../../shared/domains.ts'
import { AppError } from '../lib/errors.ts'
import { cloudflare, CloudflareError, orNull } from './cloud-setup.ts'
import type { Page } from './site-hosting.ts'

type Found = { name: string; registrable: boolean; tier?: string; reason?: string; pricing?: { currency: string; registration_cost: string; renewal_cost: string } }
export type Status = { state: 'pending' | 'in_progress' | 'action_required' | 'blocked' | 'succeeded' | 'failed'; completed: boolean; context?: { action?: string; confirmation_sent_to?: string; registration?: Registration }; error?: { code: string; message: string } | null }
export type Registration = { status?: string; expires_at?: string; auto_renew?: boolean }

const home = (page: Page) => `/accounts/${page.accountId}/registrar`
const one = (page: Page, name: string) => `${home(page)}/registrations/${encodeURIComponent(name)}`
export const links = (account: string) => ({ card: `https://dash.cloudflare.com/${account}/billing/payment-info`, contact: `https://dash.cloudflare.com/${account}/domains/registrations` })

const ASKS_MORE = ['us', 'uk', 'ca'], AT_LEAST: Record<string, number> = { ai: 2 }
const endOf = (name: string) => name.split('.').at(-1)!
const WHY: Record<string, string> = {
  domain_unavailable: 'Taken', domain_premium: 'A premium name. Cloudflare only sells these on its own page', extension_not_supported_via_api: 'Cloudflare only sells this ending on its own page',
  extension_not_supported: 'Cloudflare does not sell this ending', extension_disallows_registration: 'This ending cannot be bought right now',
}
const cents = (price: string | undefined) => { const n = Math.round(Number(price) * 100); return price && Number.isFinite(n) ? n : null }
function offerOf(d: Found): DomainOffer {
  const years = AT_LEAST[endOf(d.name)] ?? 1, first = cents(d.pricing?.registration_cost), renew = cents(d.pricing?.renewal_cost), why = ASKS_MORE.includes(endOf(d.name)) && d.registrable ? 'This ending asks for more details. Buy it on the page of Cloudflare, then add it here' : d.tier === 'premium' ? WHY.domain_premium : d.registrable ? undefined : WHY[d.reason ?? ''] ?? WHY.domain_unavailable
  return { name: d.name, free: !why && first !== null, ...(why && { why }), firstCents: first === null ? null : first + (years - 1) * (renew ?? first), renewCents: renew, currency: d.pricing?.currency ?? 'USD', ...(years > 1 && { years }) }
}

export const findOffers = async (page: Page, q: string) => ((await cloudflare<{ domains?: Found[] }>(page.token, 'GET', `${home(page)}/domain-search?${new URLSearchParams({ q, limit: '30' })}`))?.domains ?? []).map(offerOf)
export async function checkOffers(page: Page, names: string[]): Promise<DomainOffer[]> {
  const found = new Map(((await cloudflare<{ domains?: Found[] }>(page.token, 'POST', `${home(page)}/domain-check`, { domains: names }))?.domains ?? []).map(d => [d.name, offerOf(d)]))
  return names.map(name => found.get(name) ?? { name, free: false, why: 'This name is not possible', firstCents: null, renewCents: null, currency: 'USD' })
}

const plain = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
function registrant(p: DomainPerson) {
  const phone = parsePhoneNumber(p.phone, /^[A-Z]{2}$/.test(p.country) ? p.country as 'US' : 'US'), [name, organization, street, city, state, postal] = [p.name, p.organization, p.street, p.city, p.state, p.postal].map(plain)
  const wrong = !/\p{L}{2,}\s+(\S+\s+)*\S*\p{L}{2,}/u.test(name) ? 'Add your first and last name' : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim()) ? 'Add your email. A link comes there that you have to click' : !phone?.isPossible() ? 'Add your phone number, with the country code when it is not from the US'
    : !street || /^\d+$/.test(street) ? 'Add the street and number' : !city ? 'Add the city' : !state ? 'Add the state' : !postal ? 'Add the ZIP code' : !/^[A-Z]{2}$/.test(p.country) ? 'Pick the country' : null
  if (wrong) throw new AppError(wrong, { code: 'invalid' })
  if (/[^\x20-\x7e]/.test([name, organization, street, city, state, postal, p.email].join(''))) throw new AppError('Domains can only be registered with the letters A to Z. Write the name and the address without other letters.', { code: 'invalid' })
  return { email: p.email.trim(), phone: `+${phone!.countryCallingCode}.${phone!.nationalNumber}`, postal_info: { name, ...(organization && { organization }), address: { street, city, state, postal_code: postal, country_code: p.country } } }
}
export const orderBody = (o: DomainOrder) => ({ domain_name: o.name, years: Math.max(o.years, AT_LEAST[endOf(o.name)] ?? 1), auto_renew: o.autoRenew, privacy_mode: 'redaction', contacts: { registrant: registrant(o.person) } })
export const register = (page: Page, order: ReturnType<typeof orderBody>) => cloudflare<Status>(page.token, 'POST', `${home(page)}/registrations`, order)

const isNone = (err: unknown) => err instanceof CloudflareError && (err.kind === 'gone' || /no workflow|not found/i.test(err.said))
export const statusOf = (page: Page, name: string) => cloudflare<Status>(page.token, 'GET', `${one(page, name)}/registration-status`).catch(err => { if (isNone(err)) return null; throw err })
export const registration = (page: Page, name: string) => cloudflare<Registration>(page.token, 'GET', one(page, name)).catch(err => { if (isNone(err)) return null; throw err })
export const setAutoRenew = (page: Page, name: string, on: boolean) => cloudflare(page.token, 'PATCH', one(page, name), { auto_renew: on })
export const mayBuy = (page: Page) => orNull(cloudflare(page.token, 'GET', `${home(page)}/registrations?per_page=1`)).then(() => true, err => { if (err instanceof CloudflareError && (err.kind === 'permission' || err.kind === 'token')) return false; throw err })

export function refusal(err: CloudflareError, account: string): AppError {
  const { card, contact } = links(account), say = (message: string, code: string, link?: string) => new AppError(message, { status: 409, code, ...(link && { data: { link } }) })
  if (err.kind === 'permission') return say('Your Cloudflare token may not buy domains. Edit it at Cloudflare under "API tokens": click the pencil next to "Account policy", search for "registrar" and tick "Admin" for "Registrar: Domains". Then choose "Continue to summary" and "Update token". The token itself stays the same.', 'no_right', 'https://dash.cloudflare.com/profile/api-tokens')
  if (err.kind === 'email') return say('Cloudflare wants you to confirm your email address first. Open the email they sent you, click the link in it, then try again.', 'confirm_email')
  if (err.kind !== 'refused') return err
  if (/premium/i.test(err.said)) return say('This is a premium name. Cloudflare only sells these on its own page. Buy it there, then add it here.', 'premium', contact)
  if (/agreement|terms|accept/i.test(err.said)) return say('Cloudflare wants you to agree to its rules for domains once. Open the page, agree there, then buy it here.', 'agreement', contact)
  if (/payment|billing|credit card|\bcard\b|funds|declined/i.test(err.said)) return say('Your Cloudflare account has no card that works. Add one there, then buy it here.', 'no_card', card)
  if (/unavailable|not available|already (registered|exists|taken)|not registrable/i.test(err.said)) return say('Somebody else has this name already. Pick another one.', 'taken')
  return say(err.said ? `Cloudflare did not take the order, and nothing was bought. It says: ${err.said}` : 'Cloudflare did not take the order, and nothing was bought. Try again in a few minutes.', 'refused')
}
