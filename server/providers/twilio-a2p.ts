import type { RegistrationForm, RegistrationTexts, TwilioBusiness } from '../../shared/registration.ts'
import { formatPhone } from '../lib/phone.ts'
import { account, timing, twilio, TwilioError, type Json, type PhoneState } from './twilio-api.ts'

/**
 * Every request to Twilio for registering a business for texts to US phones. Fields as in Twilio's reference: trusthub.twilio.com for
 * who the business is, messaging.twilio.com for its registration ("brand") and what it texts ("campaign").
 */
const TRUST = 'https://trusthub.twilio.com/v1', MESSAGING = 'https://messaging.twilio.com/v1'
/** A campaign has the same id in every messaging service. */
export const CAMPAIGN = 'QE2c6890da8086d771620e9b13fadeba0b'
/** Twilio's rule sets. */
const POLICY = { standard: 'RNb0d4771c2c98518d916a3d4cd70a8f8b', starter: 'RN806dd6cd175f314e1f96a9727ee271f4', sole: 'RN670d5d2e282a6130ae063b234b6019c8' }
/** Since then the links to the policies belong to a campaign, and come back in answers. */
const NEWEST = { 'X-Twilio-Api-Version': 'v1.2' }
/** Tests set these to nothing. */
export const pace = { between: 1_100, settle: 30_000 }

/** Twilio takes one registration a second. */
let lane: Promise<unknown> = Promise.resolve()
function slowly<T>(job: () => Promise<T>): Promise<T> {
  const mine = lane.then(job)
  lane = mine.catch(() => {}).then(() => new Promise(resolve => setTimeout(resolve, pace.between)))
  return mine
}
async function all(s: PhoneState, url: string, key: string, extra?: Record<string, string>): Promise<Json[]> {
  const rows: Json[] = []
  for (let next: string | null = url; next;) { const page: Json = await twilio(s, 'GET', next, undefined, undefined, undefined, extra); rows.push(...page[key] ?? []); next = page.meta?.next_page_url ?? null }
  return rows
}

// ---- What is there ----

export type Problem = { code: number | null; said: string; url?: string; fields?: string[] }
/** A reason can repeat the tax ID it is about, and that is never kept. */
const plain = (said: unknown) => String(said ?? '').replace(/(?<![\d+])\d{2}-?\d{7}(?!\d)/g, '[number]')
/** Twilio names the parts of a reason in more than one way. */
export const problemsOf = (errors: unknown): Problem[] => (Array.isArray(errors) ? errors as Json[] : []).map(e => ({ code: Number(e.error_code ?? e.code ?? e.registrationerrorcode) || null, said: plain(e.description ?? e.message ?? e.registrationerrordescription), url: e.url ?? e.registrationerrorurl, fields: e.fields ?? e.registrationerrorfields }))
/** Codes that come as plain numbers or words. */
const loose = (errors: unknown): Problem[] => (Array.isArray(errors) && errors.length && typeof errors[0] !== 'object' ? errors.map(e => ({ code: Number(e) || null, said: Number(e) ? '' : plain(e) })) : problemsOf(errors))

export type Profile = { sid: string; status: 'draft' | 'pending-review' | 'in-review' | 'twilio-rejected' | 'twilio-approved'; problems: Problem[] }
/** The main business profile. Only the owner can make it, on Twilio's site. */
export async function findProfile(s: PhoneState): Promise<Profile | null> {
  const profiles = await all(s, `${TRUST}/CustomerProfiles?PageSize=50`, 'results'), names = new Map<string, string>()
  // Twilio changes the ids of its rule sets, so the name decides. Its list of them leaves out the one of a new business, so each is asked for by itself.
  for (const sid of new Set(profiles.map(p => p.policy_sid as string))) names.set(sid, String((await twilio(s, 'GET', `${TRUST}/Policies/${sid}`)).friendly_name ?? ''))
  const name = (sid: string) => names.get(sid)!, main = profiles.filter(p => /^primary\b.*profile/i.test(name(p.policy_sid))), mine = main.length ? main : profiles.filter(p => name(p.policy_sid) && !/secondary|starter/i.test(name(p.policy_sid)))
  const rank = (p: Json) => ['twilio-approved', 'in-review', 'pending-review', 'twilio-rejected', 'draft'].indexOf(p.status)
  const best = mine.sort((a, b) => rank(a) - rank(b))[0]
  return best ? { sid: best.sid, status: best.status, problems: loose(best.errors) } : null
}
/** The business as it stands in the profile. The tax ID is dropped right here and never gets any further. */
export async function readBusiness(s: PhoneState, profileSid: string): Promise<TwilioBusiness | null> {
  const parts = await all(s, `${TRUST}/CustomerProfiles/${profileSid}/EntityAssignments?PageSize=50`, 'results'), out: Partial<TwilioBusiness> = {}
  for (const { object_sid: sid } of parts) {
    if (/^IT/.test(sid)) {
      const { type, attributes } = await twilio(s, 'GET', `${TRUST}/EndUsers/${sid}`)
      const { business_registration_number: _never, ...a } = (attributes ?? {}) as Json
      if (type === 'customer_profile_business_information') Object.assign(out, { legalName: a.business_name ?? '', businessType: a.business_type ?? '', industry: a.business_industry ?? '', website: a.website_url ?? '', regions: [a.business_regions_of_operation ?? []].flat().flatMap((r: string) => r.split(',')).map((r: string) => r.trim()).filter(Boolean) })
      if (type === 'authorized_representative_1') Object.assign(out, { person: [a.first_name, a.last_name].filter(Boolean).join(' '), personEmail: a.email ?? '', personPhone: formatPhone(a.phone_number), title: a.business_title ?? '' })
    } else if (/^RD/.test(sid)) {
      const { attributes } = await twilio(s, 'GET', `${TRUST}/SupportingDocuments/${sid}`), at = String(attributes?.address_sids ?? '').split(',')[0]
      if (/^AD/.test(at)) { const a = await twilio(s, 'GET', `${account(s)}/Addresses/${at}.json`); out.address = [a.street, a.street_secondary, a.city, [a.region, a.postal_code].filter(Boolean).join(' '), a.iso_country].filter(Boolean).join(', ') }
    }
  }
  return out.legalName ? { legalName: '', businessType: '', industry: '', website: '', regions: [], address: '', person: '', personEmail: '', personPhone: '', title: '', ...out } : null
}

export type Brand = { sid: string; status: 'PENDING' | 'APPROVED' | 'FAILED' | 'IN_REVIEW' | 'DELETION_PENDING' | 'DELETION_FAILED' | 'SUSPENDED'; identity: string | null; type: string; registryId: string | null; score: number | null; mock: boolean; quick: boolean; bundle: string; createdAt: number; problems: Problem[] }
const brandOf = (b: Json): Brand => ({ sid: b.sid, status: b.status, identity: b.identity_status ?? null, type: b.brand_type ?? 'STANDARD', registryId: b.tcr_id || null, score: typeof b.brand_score === 'number' ? b.brand_score : null, mock: b.mock === true, quick: b.skip_automatic_sec_vet === true, bundle: b.a2p_profile_bundle_sid ?? '', createdAt: Date.parse(b.date_created) || 0, problems: problemsOf(b.errors).length || b.status !== 'FAILED' || !b.failure_reason ? problemsOf(b.errors) : [{ code: Number(/\b\d{5}\b/.exec(b.failure_reason)?.[0]) || null, said: plain(b.failure_reason) }] })
export const readBrand = async (s: PhoneState, sid: string) => brandOf(await twilio(s, 'GET', `${MESSAGING}/a2p/BrandRegistrations/${sid}`))
export const listBrands = async (s: PhoneState) => (await all(s, `${MESSAGING}/a2p/BrandRegistrations?PageSize=50`, 'data')).map(brandOf)

export type Campaign = { service: string; brand: string; status: 'PENDING' | 'IN_PROGRESS' | 'VERIFIED' | 'FAILED' | 'SUSPENDED'; kind: string; mock: boolean; createdAt: number; problems: Problem[]; texts: Pick<RegistrationTexts, 'description' | 'samples' | 'flow' | 'links' | 'phones' | 'ageGated' | 'lending'> & { privacyUrl?: string; termsUrl?: string; confirmation?: string } }
const campaignOf = (c: Json, service: string): Campaign => ({
  service: c.messaging_service_sid ?? service, brand: c.brand_registration_sid, status: c.campaign_status, kind: c.us_app_to_person_usecase, mock: c.mock === true, createdAt: Date.parse(c.date_created) || 0, problems: problemsOf(c.errors),
  texts: { description: c.description ?? '', samples: c.message_samples ?? [], flow: c.message_flow ?? '', links: !!c.has_embedded_links, phones: !!c.has_embedded_phone, ageGated: !!c.age_gated, lending: !!c.direct_lending, privacyUrl: c.privacy_policy_url ?? undefined, termsUrl: c.terms_and_conditions_url ?? undefined, confirmation: c.opt_in_message ?? undefined },
})
export async function readCampaign(s: PhoneState, service: string): Promise<Campaign | null> {
  try { return campaignOf(await twilio(s, 'GET', `${MESSAGING}/Services/${service}/Compliance/Usa2p/${CAMPAIGN}`, undefined, undefined, undefined, NEWEST), service) } catch (err) { if (err instanceof TwilioError && err.twilioStatus === 404) return null; throw err }
}
export const listServices = async (s: PhoneState) => (await all(s, `${MESSAGING}/Services?PageSize=100`, 'services')).map(m => ({ sid: m.sid as string, name: m.friendly_name as string }))
export const campaignsIn = async (s: PhoneState, service: string) => (await all(s, `${MESSAGING}/Services/${service}/Compliance/Usa2p?PageSize=50`, 'compliance', NEWEST)).map(c => campaignOf(c, service))
export const numbersIn = async (s: PhoneState, service: string) => (await all(s, `${MESSAGING}/Services/${service}/PhoneNumbers?PageSize=100`, 'phone_numbers')).map(n => n.sid as string)
/** The kinds of campaign this business may have. */
export const kindsFor = async (s: PhoneState, service: string, brand: string) => ((await twilio(s, 'GET', `${MESSAGING}/Services/${service}/Compliance/Usa2p/Usecases?${new URLSearchParams({ BrandRegistrationSid: brand })}`)).us_app_to_person_usecases as Json[] ?? []).map(u => String(u.code))

// ---- The container with what carriers want to know besides the profile ----

/** Says the names of what is missing. Null when Twilio is content. */
async function evaluate(s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', sid: string, policy: string): Promise<string | null> {
  const { status, results } = await twilio(s, 'POST', `${TRUST}/${kind}/${sid}/Evaluations`, { PolicySid: policy })
  if (status === 'compliant') return null
  const open = (results as Json[] ?? []).filter(r => r.passed === false).flatMap(r => (r.invalid?.length ? r.invalid.map((i: Json) => i.failure_reason ?? i.friendly_name) : [r.failure_reason ?? r.friendly_name]))
  return [...new Set(open.filter(Boolean))].join(' ') || 'Something is missing in the registration.'
}
const attach = (s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', sid: string, object: string) => twilio(s, 'POST', `${TRUST}/${kind}/${sid}/EntityAssignments`, { ObjectSid: object })
/** Attaches what is not in it yet, so stopping halfway leaves no gap. */
async function fill(s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', sid: string, objects: string[]) {
  const there = (await all(s, `${TRUST}/${kind}/${sid}/EntityAssignments?PageSize=50`, 'results')).map(a => a.object_sid)
  for (const object of objects) if (!there.includes(object)) await attach(s, kind, sid, object)
}
const makePart = async (s: PhoneState, type: string, name: string, attributes: Json) => (await twilio(s, 'POST', `${TRUST}/EndUsers`, { Type: type, FriendlyName: name, Attributes: JSON.stringify(attributes) })).sid as string
const editPart = (s: PhoneState, sid: string, attributes: Json) => twilio(s, 'POST', `${TRUST}/EndUsers/${sid}`, { Attributes: JSON.stringify(attributes) })
const make = async (s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', policy: string, name: string, email: string) => {
  // Twilio warns that these ids can change. Then the registration has to be done on its own site.
  await twilio(s, 'GET', `${TRUST}/Policies/${policy}`)
  return (await twilio(s, 'POST', `${TRUST}/${kind}`, { FriendlyName: name, Email: email, PolicySid: policy })).sid as string
}
export const submitContainer = (s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', sid: string) => twilio(s, 'POST', `${TRUST}/${kind}/${sid}`, { Status: 'pending-review' })
export const containerStatus = async (s: PhoneState, kind: 'TrustProducts' | 'CustomerProfiles', sid: string) => { const c = await twilio(s, 'GET', `${TRUST}/${kind}/${sid}`); return { status: String(c.status), problems: loose(c.errors) } }

/** Made step by step. Each id is saved as soon as it is there, so stopping halfway leaves nothing behind twice. `As`: what Twilio was told, to notice what changed here since. */
export type Containers = { product?: string; productPart?: string; productAs?: string; starter?: string; starterPart?: string; starterAs?: string; address?: string; addressCountry?: string; document?: string; starterDone?: boolean; starterSent?: boolean; productSent?: boolean }
type Keep = (patch: Containers) => void
const mail = (f: RegistrationForm) => f.personEmail || f.email

const companyType = (f: RegistrationForm) => (f.industry === 'GOVERNMENT' ? 'government' : f.businessType === 'Non-profit Corporation' ? 'non-profit' : f.listed ? 'public' : 'private')
/** With a tax ID. Returns what Twilio still misses, or null. */
export async function buildStandard(s: PhoneState, f: RegistrationForm, profile: string, have: Containers, keep: Keep): Promise<string | null> {
  const attributes = { company_type: companyType(f), ...(companyType(f) === 'public' && { stock_exchange: f.exchange, stock_ticker: f.ticker.trim().toUpperCase(), brand_contact_email: f.listedEmail.trim() }) }, name = `${f.legalName || 'Homou'} text registration`.slice(0, 64)
  let { product, productPart } = have
  const as = JSON.stringify(attributes)
  if (!product) keep({ product: product = await make(s, 'TrustProducts', POLICY.standard, name, mail(f)) })
  if (!productPart) keep({ productPart: productPart = await makePart(s, 'us_a2p_messaging_profile_information', name, attributes), productAs: as })
  else if (have.productAs !== as) { await editPart(s, productPart, attributes); keep({ productAs: as, productSent: false }) }
  await fill(s, 'TrustProducts', product, [productPart, profile])
  return evaluate(s, 'TrustProducts', product, POLICY.standard)
}
/** Without a tax ID: a small profile of its own with the person and the address, and the container for the registration. */
export async function buildSole(s: PhoneState, f: RegistrationForm, profile: string, have: Containers, keep: Keep): Promise<string | null> {
  const name = `${f.soleName} text registration`.slice(0, 64), person = { first_name: f.firstName.trim(), last_name: f.lastName.trim(), email: f.personEmail.trim(), phone_number: f.personPhone }
  const business = { brand_name: f.soleName.trim(), mobile_phone_number: f.mobile, ...(f.soleIndustry && { vertical: f.soleIndustry }) }
  let { starter, starterPart, address, document, product, productPart } = have
  const place = { CustomerName: f.soleName.trim(), FriendlyName: name, Street: f.street.trim(), StreetSecondary: f.suite.trim(), City: f.city.trim(), Region: f.state, PostalCode: f.postal.trim() }
  const personAs = JSON.stringify([person, place, f.addressCountry]), stale = have.starterAs !== personAs, businessAs = JSON.stringify(business)
  const makeAddress = async () => keep({ address: address = (await twilio(s, 'POST', `${account(s)}/Addresses.json`, { ...place, StreetSecondary: place.StreetSecondary || undefined, IsoCountry: f.addressCountry })).sid as string, addressCountry: f.addressCountry })
  const paper = () => ({ Attributes: JSON.stringify({ address_sids: address }) })
  if (!starter) keep({ starter: starter = await make(s, 'CustomerProfiles', POLICY.starter, name, person.email) })
  if (!starterPart) keep({ starterPart: starterPart = await makePart(s, 'starter_customer_profile_information', name, person) })
  else if (stale) await editPart(s, starterPart, person)
  if (!address || (stale && have.addressCountry !== f.addressCountry)) await makeAddress()
  // Neither the country of an address nor one that Twilio verified can be changed. A new one takes its place.
  else if (stale) await twilio(s, 'POST', `${account(s)}/Addresses/${address}.json`, place).catch(err => { if (err instanceof TwilioError && err.twilioCode === 21630) return makeAddress(); throw err })
  if (!document) keep({ document: document = (await twilio(s, 'POST', `${TRUST}/SupportingDocuments`, { FriendlyName: name, Type: 'customer_profile_address', ...paper() })).sid as string })
  else if (stale) await twilio(s, 'POST', `${TRUST}/SupportingDocuments/${document}`, paper())
  // What hangs on the small profile has to be handed in again with it.
  if (stale) keep({ starterAs: personAs, starterSent: false, productSent: false })
  await fill(s, 'CustomerProfiles', starter, [starterPart, document])
  if (!have.starterDone) {
    // Written down for resellers only. Where it is refused, the profile works without it.
    await attach(s, 'CustomerProfiles', starter, profile).catch(err => { if (!(err instanceof TwilioError) || err.twilioStatus < 400 || err.twilioStatus >= 500) throw err })
    keep({ starterDone: true })
  }
  const open = await evaluate(s, 'CustomerProfiles', starter, POLICY.starter)
  if (open) return open
  if (stale || !have.starterSent) { await submitContainer(s, 'CustomerProfiles', starter); keep({ starterSent: true }) }
  if (!product) keep({ product: product = await make(s, 'TrustProducts', POLICY.sole, name, person.email) })
  if (!productPart) keep({ productPart: productPart = await makePart(s, 'sole_proprietor_information', name, business), productAs: businessAs })
  else if (have.productAs !== businessAs) { await editPart(s, productPart, business); keep({ productAs: businessAs, productSent: false }) }
  await fill(s, 'TrustProducts', product, [productPart, starter])
  return evaluate(s, 'TrustProducts', product, POLICY.sole)
}

// ---- Registering. The two marked "costs money" are only reached from the owner's click on the button with the price ----

type BrandInput = { profile: string; product: string; sole: boolean; /** Low volume: without the closer look for $41.50. */ quick: boolean }
const brandForm = (b: BrandInput) => ({ CustomerProfileBundleSid: b.profile, A2PProfileBundleSid: b.product, BrandType: b.sole ? 'SOLE_PROPRIETOR' : 'STANDARD', SkipAutomaticSecVet: b.quick && !b.sole ? 'true' : undefined })
/** A practice registration. Free, sends nothing, and is gone after 30 days. */
export const practiceBrand = (s: PhoneState, b: BrandInput) => slowly(async () => brandOf(await twilio(s, 'POST', `${MESSAGING}/a2p/BrandRegistrations`, { ...brandForm(b), Mock: 'true' }, undefined, true)))
/** Costs money: $4.50, or $46 for high volume. Asked one single time. */
export const registerBrand = (s: PhoneState, b: BrandInput) => slowly(async () => brandOf(await twilio(s, 'POST', `${MESSAGING}/a2p/BrandRegistrations`, brandForm(b), undefined, true)))
/** Sends a business that was turned down again, with what its profile says now. Free three times. */
export const retryBrand = (s: PhoneState, sid: string) => slowly(async () => brandOf(await twilio(s, 'POST', `${MESSAGING}/a2p/BrandRegistrations/${sid}`, {}, undefined, true)))
/** The text that wants a YES as its answer, once more. */
export const sendCode = (s: PhoneState, sid: string) => twilio(s, 'POST', `${MESSAGING}/a2p/BrandRegistrations/${sid}/SmsOtp`, {})
/** The email for companies on a stock exchange, once more. Costs money. */
export const sendEmailCheck = (s: PhoneState, sid: string) => twilio(s, 'POST', `${MESSAGING}/a2p/BrandRegistrations/${sid}/2fa`, {}, undefined, true)

/** The number keeps its own settings for incoming texts, so everything goes on as before. */
export const makeService = async (s: PhoneState, name: string) => (await twilio(s, 'POST', `${MESSAGING}/Services`, { FriendlyName: name.slice(0, 64), UseInboundWebhookOnNumber: 'true' })).sid as string
export const removeService = (s: PhoneState, sid: string) => twilio(s, 'DELETE', `${MESSAGING}/Services/${sid}`)

const yes = (v: boolean) => String(v)
/** STOP and HELP are left out: Twilio answers those by itself and fills them in. */
const campaignForm = (t: RegistrationTexts, brand: string) => ({
  BrandRegistrationSid: brand, Description: t.description, MessageFlow: t.flow, MessageSamples: t.samples, UsAppToPersonUsecase: t.kind, HasEmbeddedLinks: yes(t.links), HasEmbeddedPhone: yes(t.phones),
  PrivacyPolicyUrl: t.privacyUrl, TermsAndConditionsUrl: t.termsUrl, AgeGated: yes(t.ageGated), DirectLending: yes(t.lending), OptInMessage: t.confirmation, OptInKeywords: t.keyword ? t.keyword.split(/[\s,]+/).filter(Boolean) : undefined,
})
/** Costs money: $15, and every month from approval, unless `brand` is a practice one. Asked one single time. */
export const registerCampaign = (s: PhoneState, service: string, brand: string, t: RegistrationTexts) => slowly(async () => campaignOf(await twilio(s, 'POST', `${MESSAGING}/Services/${service}/Compliance/Usa2p`, campaignForm(t, brand), undefined, true, NEWEST), service))
/** Free, but Twilio has to switch it on for the account first. All fields go along, also the ones that stay. */
export const editCampaign = (s: PhoneState, service: string, t: RegistrationTexts) => slowly(async () => campaignOf(await twilio(s, 'POST', `${MESSAGING}/Services/${service}/Compliance/Usa2p/${CAMPAIGN}`, {
  Description: t.description, MessageFlow: t.flow, MessageSamples: t.samples, HasEmbeddedLinks: yes(t.links), HasEmbeddedPhone: yes(t.phones), AgeGated: yes(t.ageGated), DirectLending: yes(t.lending), PrivacyPolicyUrl: t.privacyUrl, TermsAndConditionsUrl: t.termsUrl,
}, undefined, true, NEWEST), service))
export const deleteCampaign = (s: PhoneState, service: string) => twilio(s, 'DELETE', `${MESSAGING}/Services/${service}/Compliance/Usa2p/${CAMPAIGN}`)

export async function addNumber(s: PhoneState, service: string, number: string): Promise<'in' | 'elsewhere'> {
  try { await twilio(s, 'POST', `${MESSAGING}/Services/${service}/PhoneNumbers`, { PhoneNumberSid: number }) } catch (err) {
    if (!(err instanceof TwilioError)) throw err
    if (err.twilioCode === 21712) return 'elsewhere'
    if (err.twilioCode !== 21710) throw err
  }
  return 'in'
}
export const removeNumber = (s: PhoneState, service: string, number: string) => twilio(s, 'DELETE', `${MESSAGING}/Services/${service}/PhoneNumbers/${number}`).catch(err => { if (!(err instanceof TwilioError) || err.twilioStatus !== 404) throw err })

/** Looks a few times whether something is there, after an answer got lost. Undefined: Twilio could not be asked at all. */
export async function lookFor<T>(look: () => Promise<T | null | undefined>): Promise<T | null | undefined> {
  let asked = false
  for (const wait of [0, ...timing.lookups]) {
    await new Promise(resolve => setTimeout(resolve, wait))
    const found = await look().then(f => { asked = true; return f }, () => null)
    if (found) return found
  }
  return asked ? null : undefined
}
/** A text to the owner's own phone, about 1 cent. */
export const testText = async (s: PhoneState, from: string, to: string) => (await twilio(s, 'POST', `${account(s)}/Messages.json`, { From: from, To: to, Body: 'Test from your CRM. Texting works, no need to reply. Reply STOP to opt out.' }, timing.sendTimeout, true)).sid as string
export const readText = (s: PhoneState, sid: string) => twilio(s, 'GET', `${account(s)}/Messages/${sid}.json`)
/** The last texts from a number, to see whether carriers let it through already. */
export const lastTexts = async (s: PhoneState, from: string) => (await twilio(s, 'GET', `${account(s)}/Messages.json?${new URLSearchParams({ From: from, PageSize: '50' })}`)).messages as Json[]
