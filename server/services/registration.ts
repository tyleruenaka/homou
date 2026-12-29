import { createHash } from 'node:crypto'
import { and, eq, gt, inArray } from 'drizzle-orm'
import parsePhoneNumber from 'libphonenumber-js'
import type { PhoneTexting } from '../../shared/views.ts'
import { dollars, FEES, isLink, kindOf, movesOver, NUMBER_SAYS, pathOf, priceOf, problemsIn, reasonFor, STEPS, TWILIO_PAGES, useCaseLabel, INDUSTRIES, SOLE_INDUSTRIES, REGIONS, ID_TYPES, POSITIONS, type CopyList, type Reason, type RegisteredNumber, type RegistrationCheck, type RegistrationForm, type RegistrationPrice, type RegistrationTexts, type RegistrationView, type Stage, type StageView, type StepKey, type TwilioBusiness } from '../../shared/registration.ts'
import type { Message } from '../../shared/types.ts'
import { CONFIRMS, isConfirmation, readConsent, type SiteCheck, type WidgetView } from '../../shared/widget.ts'
import { claudeReady } from '../ai/client.ts'
import { changed, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, notConnected } from '../lib/errors.ts'
import { usedElsewhere } from '../lib/inside.ts'
import { formatPhone, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import * as a2p from '../providers/twilio-a2p.ts'
import type { Brand, Campaign, Containers, Problem, Profile } from '../providers/twilio-a2p.ts'
import { cloudUrl } from '../providers/cloud.ts'
import { can, defaultLine, getState, readyLines, reason, TwilioError, type Json, type Line, type PhoneState } from '../providers/twilio-api.ts'
import { checkTexting } from '../providers/twilio-setup.ts'
import { db, forgotten, messages } from '../db/index.ts'
import { sending } from '../providers/twilio.ts'
import { notify } from './activity.ts'
import { agreedOnForm, consentFor, onAgreed } from './consent.ts'
import { sendMessage } from './messages.ts'
import { owners } from './phone-numbers.ts'
import { checklistOf, runChecks } from './registration-checks.ts'
import { fullForm, legalOf, textsFor, tradeOf, writeDraft, writeWords, type DraftField } from './registration-texts.ts'
import { checkSite } from './site-check.ts'
import { lastCheck, optInFacts, saveWidget, widgetSettings, widgetView } from './widget.ts'

/**
 * Registering the business for texts to US phones: what was filled in, what Twilio says about it, and the only code that sends it.
 * Everything that costs money starts with the owner's click on a button that shows the price, and is asked once.
 */

const KEY = 'registration', PAGE = '/settings/phone/registration', MINUTE = 60_000, /** At the next tick. */ SOON = 50_000
type Standing = { status: string; problems: Problem[]; since: number }
type Saved = {
  /** Which Twilio account this belongs to. */
  account?: string
  form: Partial<RegistrationForm>
  startedAt?: number
  profile?: Standing & { sid: string }
  /** The business as Twilio has it, without its tax ID. */
  business?: TwilioBusiness
  have: Containers
  way?: 'automatic' | 'guided'
  /** Why it is that way. */
  why?: string
  /** The free rehearsal while it runs. */
  practice?: { at: number; brand?: string; service?: string; clean?: boolean }
  brand?: Standing & { sid: string; identity: string | null; score: number | null; tries: number; registryId: string | null; sole: boolean; /** Registered with what the CRM handed in. */ ours?: boolean }
  service?: string
  campaign?: Standing & { service: string; kind: string }
  /** The kind and the words of the campaign as they went out, or will as soon as the business is approved. */
  sent?: RegistrationTexts
  /** `done`: the campaign went out, so this yes is used up. */
  agreed?: RegistrationPrice & { at: number; done?: boolean }
  /** Set right before Twilio is asked for something that costs money, and taken away with its answer. */
  asking?: 'business' | 'campaign'
  lost?: 'business' | 'campaign'
  trouble?: string
  /** Whether Twilio lets the CRM change a campaign that was turned down. Unknown until it was tried. */
  canEdit?: boolean
  checks?: { at: number; key: string; list: RegistrationCheck[]; site: SiteCheck | null }
  /** Numbers in the campaign. `ready`: when a US text from it arrived, also for one that is registered somewhere else. */
  members: string[]
  ready: Record<string, number>
  /** In another messaging service at Twilio, by its name. */
  elsewhere: Record<string, string>
  /** Bought while the campaign was not approved yet. */
  later: string[]
  /** Registrations the owner started over from. */
  left: string[]
  /** Numbers that are still in the messaging service of one of those, and which one that is. */
  old: Record<string, string>
  /** The owner said yes to moving them. */
  moving?: boolean
  lookedAt?: number
}
const NOTHING: Saved = { form: {}, have: {}, members: [], ready: {}, elsewhere: {}, later: [], left: [], old: {} }
/** What belongs to another Twilio account is left alone, except for what the owner typed. */
function load(): Saved {
  const saved = { ...NOTHING, ...getSetting<Partial<Saved>>(KEY) }, account = getState()?.accountSid
  return account && saved.account && saved.account !== account ? { ...NOTHING, account, form: saved.form, startedAt: saved.startedAt } : saved
}
export const madeForTexts = () => { const r = load(); return [...new Set([r.brand?.sid, r.service, r.campaign?.service, ...r.left, ...Object.values(r.old)])].filter(id => id !== undefined) }
const madeElsewhere = async () => (await usedElsewhere()).flatMap(u => u.registration)
function change(edit: (r: Saved) => void): Saved {
  const r = structuredClone(load()), numbers = () => JSON.stringify([r.members, r.ready, r.later, r.old]), before = numbers()
  edit(r)
  r.account = getState()?.accountSid ?? r.account
  setSetting(KEY, r)
  changed('registration')
  // The list of numbers says how each one stands, too.
  if (numbers() !== before) changed('connections')
  return r
}

let busy = false
/** What the clock is doing right now. A click waits for it instead of being turned away. */
let aside: Promise<void> | null = null
/** One thing at a time, so a double click can't register twice. */
async function alone<T>(job: () => Promise<T>): Promise<T> {
  if (busy) throw new AppError('Still working on the last click. Give it a moment.', { status: 409, code: 'busy' })
  busy = true
  try { await aside; return await job() } finally { busy = false; changed('registration') }
}
/** Failed looks are tried again less and less often. */
let failures = 0, restUntil = 0
async function quietly(s: PhoneState) {
  if (busy || aside) return
  aside = look(s).then(() => step(s)).then(() => { failures = 0 }, err => { failures = Math.min(failures + 1, 30); restUntil = Date.now() + failures * SOON; console.error('[registration]', err instanceof Error ? err.message : err) })
  await aside
  aside = null
  changed('registration')
}
function linked(): PhoneState {
  const s = getState()
  if (!s) throw notConnected('phone')
  if (!duty.mine()) throw new AppError('Another of your computers does the sending. Do this there.', { status: 409, code: 'other_computer' })
  return s
}
const formOf = (r: Saved) => fullForm(r.form, r.business ?? null)
const textsOf = (r: Saved) => textsFor(formOf(r))
/** Changes when anything that is checked changes. */
const keyOf = (f: RegistrationForm, t: RegistrationTexts) => createHash('sha256').update(JSON.stringify([{ ...f, ticks: [...f.ticks].sort() }, t])).digest('hex').slice(0, 20)
const PART1 = ['start', 'business', 'address', 'person'] as const, PART2 = ['volume', 'texts', 'wording'] as const
const clean = (f: RegistrationForm, step: StepKey) => !Object.keys(problemsIn(f, step)).length

// ---- How it stands, in plain words ----

/** Twilio turns down a campaign, after its review was paid, while the identity behind the business is not verified. */
const approved = (r: Saved) => r.brand?.status === 'APPROVED' && (r.brand.identity === 'VERIFIED' || r.brand.identity === 'VETTED_VERIFIED' || (!r.brand.sole && !r.brand.identity))
const running = (r: Saved) => r.campaign?.status === 'VERIFIED'
const reasons = (r: Saved, problems: Problem[] = []): Reason[] => problems.map(p => reasonFor(p, formOf(r).setup, r.brand?.sole))
const DAY = 24 * 60 * MINUTE
function profileStage(r: Saved): StageView {
  const p = r.profile, base = { since: p?.since ?? null, reasons: reasons(r, p?.problems) }
  switch (p?.status) {
    case 'twilio-approved': return { ...base, reasons: [], stage: 'approved', says: 'Verified', next: 'Twilio knows your business.' }
    case 'pending-review': case 'in-review': return { ...base, stage: 'waiting', says: 'Twilio is checking your business', next: 'Nothing to do for you. It takes one to three days, and you can fill in the rest meanwhile.' }
    case 'twilio-rejected': return { ...base, stage: 'failed', says: 'Twilio needs a correction', next: 'Correct it on Twilio\'s site and send it again there. The CRM sees it by itself.' }
    default: return { ...base, stage: 'none', says: 'Not started', next: 'Twilio wants to see your ID once, on its own site.' }
  }
}
function businessStage(r: Saved): StageView {
  const b = r.brand, base = { since: b?.since ?? null, reasons: reasons(r, b?.status === 'FAILED' || b?.status === 'SUSPENDED' ? b.problems : []) }, left = 3 - (b?.tries ?? 0)
  if (!b) return { ...base, stage: 'none', says: 'Not sent yet', next: '' }
  if (b.sole && b.status === 'APPROVED' && !approved(r)) return { ...base, stage: 'reply', says: 'Reply YES to the text on your mobile', next: Date.now() - b.since > DAY ? 'The 24 hours for it are over, so that text doesn\'t count any more. Have it sent again and reply YES to the new one.' : `It comes from a number with the area code 915 and went to ${formatPhone(formOf(r).mobile) || 'your mobile'}. You have 24 hours.` }
  if (b.status === 'APPROVED' && !approved(r) && !running(r)) return { ...base, stage: 'waiting', says: 'Registered, but not verified yet', next: 'The campaign waits for that, so nothing more is charged. If this has not changed in a few days, write to Twilio Support.' }
  switch (b.status) {
    case 'APPROVED': return { ...base, stage: 'approved', says: 'Approved', next: r.campaign ? '' : r.agreed && !r.agreed.done ? 'Your campaign goes out by itself now.' : 'Now the campaign can go out.' }
    case 'PENDING': return { ...base, stage: 'waiting', says: 'Being registered', next: formOf(r).listed && r.have.product ? `Carriers write to ${formOf(r).listedEmail}. It goes on when somebody there clicks the link in that email.` : 'Usually minutes, up to a day.' }
    case 'IN_REVIEW': return { ...base, stage: 'waiting', says: 'A person is checking it', next: 'This takes 7 business days or more. Nothing to do for you.' }
    case 'FAILED': return { ...base, stage: 'failed', says: 'Needs a fix', next: left > 0 ? 'Fix it, then send it again for free.' : 'All 3 free tries are used up. Write to Twilio Support with your letter from the IRS.' }
    case 'SUSPENDED': return { ...base, stage: 'suspended', says: 'Paused by carriers', next: 'Only Twilio Support can help. They write to you by email. Do not register again.' }
    default: return { ...base, stage: 'suspended', says: 'Being deleted at Twilio', next: 'Somebody deleted this registration on Twilio\'s site.' }
  }
}
function campaignStage(r: Saved): StageView {
  const c = r.campaign, base = { since: c?.since ?? null, reasons: reasons(r, c?.status === 'FAILED' || c?.status === 'SUSPENDED' ? c.problems : []) }
  const goes = r.agreed && !r.agreed.done && r.brand
  if (!c) return { ...base, stage: goes ? 'waiting' : 'none', says: goes ? 'Goes out when your business is approved' : 'Not sent yet', next: goes ? 'Your CRM has to be open for that. If it is closed, it happens the next time you open it.' : '' }
  switch (c.status) {
    case 'VERIFIED': return { ...base, stage: 'approved', says: 'Approved', next: 'US carriers let your texts through.' }
    case 'FAILED': return { ...base, stage: 'failed', says: 'Turned down', next: base.reasons.some(x => x.again === 'no') ? 'Sending it again won\'t help for one of the reasons. Look below.' : base.reasons.some(x => x.again === 'over') ? `Your business has to be registered again with it, which costs ${dollars(priceOf(formOf(r)).once)}.` : base.reasons.some(x => x.again === 'new') || c.kind !== kindOf(formOf(r)) ? `This needs a new campaign, and Twilio charges ${dollars(FEES.review)} for its review again.` : 'Fix every reason, then send it again. That is free.' }
    case 'SUSPENDED': return { ...base, stage: 'suspended', says: 'Paused by carriers', next: 'Stop texting and write to Twilio Support. It keeps costing its monthly fee.' }
    default: return { ...base, stage: 'waiting', says: 'In review', next: Date.now() - c.since > 10 * DAY ? 'It has been over 10 days. Write to Twilio Support and ask what is missing.' : 'Up to 5 business days. The CRM looks every half hour and tells you.' }
  }
}

// ---- Numbers ----

const TOLL_FREE = /^\+18(00|33|44|55|66|77|88)/
/** US and Canadian numbers have to be registered to text the US. Toll-free ones have their own way. */
const isLocal = (number: string) => number.startsWith('+1') && !TOLL_FREE.test(number)
const US = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP'])
/** A phone on a US carrier. */
const inUS = (number: string) => { const p = parsePhoneNumber(number); return p?.countryCallingCode === '1' && (!p.country || US.has(p.country)) }
const candidates = () => readyLines().filter(l => isLocal(l.number) && !l.goneAt && can(l.original, 'sms'))
const chosen = (r: Saved) => { const all = candidates(); if (pathOf(formOf(r)) !== 'sole') return all; const first = defaultLine(); return first && all.includes(first) ? [first] : all.slice(0, 1) }
/** What the last look at Twilio found about a number. */
const knownOf = (sid: string) => getSetting<Record<string, PhoneTexting>>('phone_texting')?.[sid]
/** In a campaign that is approved, this one or that of another messaging service. */
const registered = (r: Saved, sid: string) => (r.members.includes(sid) && running(r)) || knownOf(sid)?.state === 'registered'
/** Said the same way in the registration and at the number itself. Only a text that arrived proves that carriers have it. */
function standingOf(r: Saved, { sid }: Line): Pick<RegisteredNumber, 'state' | 'says'> {
  const say = (state: RegisteredNumber['state'], more = '') => ({ state, says: NUMBER_SAYS[state] + (more && `. ${more}`) })
  if (registered(r, sid)) return r.ready[sid] ? say('ready') : say('getting_ready', 'That takes up to a day, sometimes several, and the first text that arrives shows it is done. Leave it as it is, because adding it again starts over')
  if (r.members.includes(sid) || r.later.includes(sid) || knownOf(sid)?.state === 'waiting') return say('waiting', 'Calls and incoming texts work, and texts to US phones start when it is approved')
  return say('out', r.lookedAt && r.profile?.status !== 'twilio-approved' ? 'People can call and text it. You can call US and Canadian phones once Twilio has verified you, and text US phones when your registration is approved' : !running(r) ? 'Calls and incoming texts work, and texts to US phones start when your registration is approved' : r.elsewhere[sid] ? `It belongs to "${r.elsewhere[sid]}" at Twilio` : pathOf(formOf(r)) === 'sole' && r.members.length ? 'Without a tax ID, only one number can be' : 'It can\'t text US phones until you add it to your registration')
}
const numbersOf = (r: Saved): RegisteredNumber[] => candidates().map(l => ({ sid: l.sid, number: l.number, label: l.label ?? null, ...standingOf(r, l), ...(r.elsewhere[l.sid] && !registered(r, l.sid) && { elsewhere: r.elsewhere[l.sid] }) }))
/** What the list of numbers says about texting. `known`: what the last look at Twilio found. */
export function textingOf(l: Line, known: PhoneTexting): PhoneTexting {
  if (!isLocal(l.number) || known.state === 'cannot') return known
  const r = load()
  // What was turned down belongs to the registration before, when the owner started over.
  if (known.state === 'refused' && !r.old[l.sid]) return { ...known, link: PAGE }
  const { state, says } = standingOf(r, l)
  return { state: ({ ready: 'registered', getting_ready: 'setting_up', waiting: 'waiting', out: 'missing' } as const)[state], message: `${says}.`, link: state === 'ready' ? null : PAGE }
}

/** Why carriers would stop this text, said before it leaves: Twilio charges for texts that are stopped on the way. Null when it can go. */
async function stopped(from: string, to: string): Promise<{ why: string; link: string } | null> {
  const s = getState(), line = readyLines(s).find(l => l.number === from)
  if (!s || !line || !from.startsWith('+1') || !can(line.original, 'sms')) return null
  const free = TOLL_FREE.test(from)
  if (free ? !to.startsWith('+1') : !inUS(to)) return null
  const known = () => knownOf(line.sid), fine = (t?: PhoneTexting) => t?.state === 'registered' || t?.state === 'not_needed'
  if (fine(known())) return null
  // It may have been approved a moment ago, so it is looked up before anybody hears no.
  if (Date.now() - askedAt > MINUTE) { askedAt = Date.now(); const asked = await checkTexting(s).then(() => true, () => false); if (!asked && !known()) return null }
  const t = known()
  if (!t || fine(t)) return null
  const mine = formatPhone(from)
  if (free) return { link: '/settings/phone', why: t.state === 'waiting' ? `Carriers block texts from ${mine} until Twilio has verified this toll-free number. It is being reviewed.` : t.state === 'refused' ? `Carriers block texts from ${mine}, because Twilio turned this toll-free number down. ${t.message}` : `Carriers block texts from ${mine} until this toll-free number is verified for texting.` }
  const r = load(), c = campaignStage(r)
  return { link: PAGE, why: c.stage === 'suspended' ? `Carriers have paused your registration, so ${mine} can't text US phones.` : running(r) ? `Carriers block texts from ${mine} to US phones, because this number is not in your registration yet. Add it first.` : t.state === 'refused' && !r.old[line.sid] ? `Carriers block texts from ${mine} to US phones. Your registration was turned down, so fix it first.` : t.state === 'waiting' ? `Carriers block texts from ${mine} to US phones until your registration is approved. It is being reviewed.` : `Carriers block texts from ${mine} to US phones until your registration is approved.` }
}
let askedAt = 0
/** Called right before any text goes to Twilio, written by hand or not. */
export async function assertCarriersTake(from: string | null, to: string) {
  const no = from && await stopped(from, to)
  if (no) throw new AppError(no.why, { status: 409, code: 'not_registered', data: { link: no.link, from } })
}
/** The same, said while a text is still being written. */
export async function carrierNote(from: string, to: string) { const number = normalizePhone(to); return number && duty.mine() ? stopped(from, number) : null }
/** What happened to a text that left, as Twilio tells it. The only sign that a number is ready. */
export function noteCarrier(row: Json) {
  const line = readyLines().find(l => l.number === row.from), code = Number(row.error_code)
  if (!line || !isLocal(line.number) || !inUS(String(row.to))) return
  const r = load()
  if (row.status === 'delivered' && (r.members.includes(line.sid) || registered(r, line.sid)) && !r.ready[line.sid]) { change(x => { x.ready[line.sid] = Date.now() }); notify(`${formatPhone(line.number)} is ready to text US phones`, { link: PAGE, to: owners() }) }
  if ([30033, 30034, 30035].includes(code)) { if (r.ready[line.sid]) change(x => { delete x.ready[line.sid] }); if (code !== 30035) askedAt = 0; if (code !== 30035 && r.lookedAt) change(x => { x.lookedAt = 0 }) }
}

// ---- The view ----

const labelOf = (choices: { value: string; label: string }[], value: string) => choices.find(c => c.value === value)?.label ?? value
type Row = [label: string, value: string | undefined | false, more?: { secret?: boolean; hint?: string; once?: boolean }]
/** For what is picked from a list on Twilio's site. */
const PICK = { hint: 'Choose this' }
function copyLists(f: RegistrationForm, t: RegistrationTexts): RegistrationView['copy'] {
  const sole = pathOf(f) === 'sole', phone = (v: string) => v && formatPhone(v), rows = (...list: Row[]) => list.filter(r => r[1] !== undefined && r[1] !== false).map(([label, value, more]) => ({ label, value: String(value), ...more }))
  const address = (label: string): Row[] => [['Address country', f.addressCountry === 'US' ? 'United States' : f.addressCountry === 'CA' ? 'Canada' : f.addressCountry, PICK], [label, [f.street, f.suite, f.city, [f.state, f.postal].filter(Boolean).join(' ')].filter(Boolean).join(', ')]]
  const person: Row[] = [['First name', f.firstName], ['Last name', f.lastName], ['Email address', f.personEmail], ['Phone number', phone(f.personPhone)], ['Business title', f.title], ['Job position', labelOf(POSITIONS, f.position), PICK]]
  const profile: CopyList = { title: 'Your business profile', open: 'Open Twilio', url: TWILIO_PAGES.profile, how: sole ? 'Choose the individual profile, not the business one.' : 'Click "Business Profile".', rows: sole ? rows(['Kind of profile', 'Individual', PICK], ...person, ...address('Home address'))
    : rows(['Kind of profile', 'Business Profile', PICK], ...person, ['Business identity', 'Direct Customer', PICK], ['Legal business name', f.legalName], ['Business registration ID type', labelOf(ID_TYPES, f.idType), PICK], ['Business registration number', '', { secret: true }], ['Business industry', labelOf(INDUSTRIES, f.industry), PICK], ['Company type', f.listed ? 'Public Corporation' : f.industry === 'GOVERNMENT' ? 'Government' : f.businessType, PICK], ['Business website URL', f.website, f.website ? undefined : { hint: 'Type yours there' }], ['Business regions of operation', f.regions.map(v => labelOf(REGIONS, v)).join(', '), PICK], ...address('Business address'), ['Notification email', f.email]) }
  const business: CopyList = { title: 'Your business', open: 'Open Twilio', url: TWILIO_PAGES.registrations, how: 'On the tab "A2P Brands", click "Create A2P Brand".', rows: sole ? rows(['Existing brand?', 'No, create a new Brand for this business', PICK], ['A2P Brand registration name', legalOf(f)], ['Business registration number?', 'No', PICK], ['Profile name', legalOf(f)], ['First name', f.firstName], ['Last name', f.lastName], ['Email', f.personEmail], ['Phone number', phone(f.personPhone)], ...address('Business address'), ['Brand name', legalOf(f)], ['Business industry', labelOf(SOLE_INDUSTRIES, f.soleIndustry) || undefined, PICK], ['Mobile phone number', phone(f.mobile)])
    : rows(['How to set it up', 'With your existing compliance profile', PICK], ['Kind of brand', f.volume === 'low' ? 'Low-Volume Standard' : 'Standard', PICK], ['Kind of company', f.listed ? 'Public' : 'Private', PICK], ['Stock exchange', f.listed && f.exchange], ['Stock ticker', f.listed && f.ticker], ['Brand contact email', f.listed && f.listedEmail]) }
  const campaign: CopyList = { title: 'Your campaign', open: 'Open Twilio', url: TWILIO_PAGES.registrations, how: 'On the tab "A2P Campaigns", click "Create A2P Campaign".', rows: rows(['A2P Brand', legalOf(f), { ...PICK, once: true }], ['Messaging service', 'Create a new Messaging Service', { hint: 'Choose this, and add your number to it', once: true }], ['Use case', useCaseLabel(t.kind), { ...PICK, once: true }], ['Campaign description', t.description], ...t.samples.map((s, i): [string, string] => [`Sample message ${i + 1}`, s]),
    ['Texts include links', t.links ? 'Yes' : 'No', PICK], ['Texts include phone numbers', t.phones ? 'Yes' : 'No', PICK], ['Age-restricted content', t.ageGated ? 'Yes' : 'No', PICK], ['Direct lending', t.lending ? 'Yes' : 'No', PICK],
    ['Message flow', t.flow], ['Link to the form', t.formUrl], ['Privacy policy', t.privacyUrl], ['Terms', t.termsUrl], ['Opt-in message', t.confirmation, { once: true }], ['Opt-in keywords', t.keyword || undefined, { once: true }]) }
  return { profile, business, campaign }
}
const wayOf = (r: Saved): RegistrationView['way'] => ({ kind: r.way ?? null, running: !!r.practice && !r.way, says: r.way === 'automatic' ? 'The free rehearsal worked, so the CRM sends everything for you.' : r.way === 'guided' ? r.why ?? 'You send it on Twilio\'s site, with everything ready to copy.' : r.practice ? 'The CRM is trying out for free whether Twilio takes a registration from it. This takes a few minutes.' : 'Once Twilio has verified your business, the CRM tries out for free whether it can send everything for you.' })

export function registrationView(): RegistrationView {
  const r = load(), s = getState(), f = formOf(r), t = textsOf(r), profile = profileStage(r), campaign = campaignStage(r), w = widgetSettings(), c = r.checks, blocking = c?.list.some(x => x.state === 'fix')
  const known = !!r.business && pathOf(f) !== 'sole', sent = { business: !!r.brand, campaign: !!r.campaign }
  // The address the CRM has may not be the one the tax office has, so somebody has to have seen it.
  const done = STEPS.filter(({ key }) => (key === 'verify' ? profile.stage === 'approved' : key === 'review' ? sent.campaign && campaign.stage !== 'failed' : key === 'volume' ? !!r.form.volume : (known && (PART1 as readonly string[]).includes(key)) || (clean(f, key) && (key === 'start' || Object.keys(r.form).length > 2) && (key !== 'address' || 'street' in r.form)))).map(x => x.key)
  return {
    account: s?.accountName ?? null, started: !!r.startedAt || sent.business || sent.campaign, sent, form: f, done, profile, twilioBusiness: r.business ?? null,
    business: { ...businessStage(r), triesLeft: Math.max(0, 3 - (r.brand?.tries ?? 0)), score: r.brand?.score ?? null }, campaign: { ...campaignStage(r), canEdit: r.canEdit ?? null, kind: r.campaign?.kind ?? null }, way: wayOf(r),
    price: priceOf(f, sent), agreed: r.agreed && (r.campaign || !r.agreed.done) ? { once: r.agreed.once, monthly: r.agreed.monthly, at: r.agreed.at } : null, texts: t, registered: (r.campaign || r.agreed) && r.sent ? r.sent : null,
    checks: c ? { at: c.at, list: c.list, passed: !blocking, current: c.key === keyOf(f, t) } : null, checklist: checklistOf(f, c?.list ?? null, c?.site ?? lastCheck()),
    lost: r.lost ?? null, trouble: r.trouble ?? null, numbers: numbersOf(r), leftBehind: leftBehind(r).map(l => l.number), copy: copyLists(f, t),
    chat: { online: !!cloudUrl(), on: w.on, topics: w.topics, offers: w.offers }, ai: claudeReady(), lastLookAt: r.lookedAt || null,
  }
}

// ---- Filling it in ----

/** Saved field by field. What was sent can't be changed under Twilio's feet, so part of it is refused then. */
export function saveForm(patch: Partial<RegistrationForm>) {
  const r = load(), f = formOf(r), sends = ['hasTaxId', 'volume'] as const
  if (r.brand && r.brand.status !== 'FAILED' && sends.some(k => k in patch && patch[k] !== f[k])) throw new AppError('Your business is registered this way already, so this can\'t be changed any more.', { status: 409 })
  // One that was turned down can get another kind, but only as a new campaign.
  if (r.campaign && r.campaign.status !== 'FAILED' && kindOf({ ...f, ...patch }) !== kindOf(f)) throw new AppError(`The kind of campaign can't be changed after it was sent. A new campaign costs ${dollars(FEES.review)}.`, { status: 409, code: 'kind' })
  change(x => { x.startedAt ??= Date.now(); x.form = { ...x.form, ...patch }
    // With and without a tax ID are two kinds of registration, each with its own papers and its own rehearsal.
    if (!x.brand && pathOf({ ...f, ...patch }) !== pathOf(f)) { x.have = {}; delete x.way; delete x.why; x.practice = x.practice?.service ? { at: Date.now(), service: x.practice.service } : undefined }
  })
  // The sentence next to the box has to name the registered business, so there is one name for both.
  if (patch.soleName?.trim() || patch.legalName?.trim()) nameChat()
  return registrationView()
}
function nameChat() {
  const f = formOf(load()), legal = legalOf(f)
  if (legal && f.setup === 'chat' && legal !== (widgetSettings().legalName || getAccount().businessName)) saveWidget({ legalName: legal })
}

// ---- Looking at Twilio ----

const sameProblems = (a: Problem[] = [], b: Problem[] = []) => JSON.stringify(a) === JSON.stringify(b)
const standing = (before: Standing | undefined, status: string, problems: Problem[], since = Date.now()): Standing => (before?.status === status && sameProblems(before.problems, problems) ? before : { status, problems, since: before?.status === status ? before.since : since })
/** Twilio said no. Signing in, too many requests and maintenance are no answer to what was asked. */
const refused = (err: unknown): err is TwilioError => err instanceof TwilioError && err.twilioStatus >= 400 && err.twilioStatus < 500 && err.twilioStatus !== 401 && err.twilioStatus !== 429 && err.twilioCode !== 21730
/** What Twilio says when it turns a request down, in plain words. */
const API: Record<number, string> = {
  20003: 'Twilio does not let the CRM\'s key do this on your account.', 20403: 'Twilio does not let the CRM do this on your account.', 20404: 'Twilio does not know this any more. Look again.', 21717: 'Twilio says your business is not approved for this kind of campaign.', 21719: 'Twilio does not offer this kind of campaign to your business.', 21720: 'Twilio does not offer this kind of campaign to your business.',
  21724: 'All 3 free tries are used up. Write to Twilio Support with your letter from the IRS.', 21725: 'Twilio is not finished with the last try. Wait until it says "Needs a fix".', 21727: 'Twilio says something is missing in the campaign.', 21728: 'Twilio says one of the texts is too short or too long.', 21729: 'Your campaign is paused by carriers. Only Twilio Support can help.', 21731: 'Your business is paused by carriers. Only Twilio Support can help.', 21732: 'Without a tax ID you can have one campaign, and there is one already.',
}
const said = (err: TwilioError) => (err.twilioCode && (API[err.twilioCode] ?? (reasonFor({ code: err.twilioCode }).means !== 'Twilio gave no reason' ? `${reasonFor({ code: err.twilioCode }).means}. ${reasonFor({ code: err.twilioCode }).fix}` : null))) || err.message

function tell(was: Saved, now: Saved) {
  const say = (before: StageView, after: StageView, first: boolean, words: Partial<Record<Stage, [string, string]>>) => {
    if (before.stage === after.stage || (first && after.stage !== 'failed')) return
    const [title, body] = words[after.stage] ?? []
    if (title) notify(title, { body, link: PAGE, to: owners() })
  }
  say(profileStage(was), profileStage(now), !was.startedAt, { approved: ['Twilio has verified your business', now.brand?.status === 'FAILED' ? 'Now send your business again.' : 'Now your registration for texts can go out.'], failed: ['Twilio needs a correction to your business', profileStage(now).reasons[0]?.means ?? 'Open it to see what to change.'] })
  say(businessStage(was), businessStage(now), !was.brand && !was.agreed, { approved: ['Your business is registered for texting', now.agreed && !now.campaign ? 'Your campaign goes out by itself now.' : 'The campaign is next.'], reply: ['Reply YES to the text on your mobile', 'You have 24 hours. Then your business is registered.'], failed: ['Your business registration needs a fix', businessStage(now).reasons[0]?.means ?? 'Open it to see why.'], suspended: ['Carriers paused your business registration', 'Only Twilio Support can help.'] })
  say(campaignStage(was), campaignStage(now), !was.campaign && !was.agreed, { approved: ['Your registration is approved', 'Your texts reach US phones now. A number that was just added can take up to a day.'], failed: ['Your registration was turned down', campaignStage(now).reasons[0]?.means ?? 'Open it to see what to fix.'], suspended: ['Carriers paused your texts', 'Stop texting and write to Twilio Support.'] })
}

const keepBrand = (r: Saved, b: Brand) => {
  // A yes is for what goes out from here. Whoever registers the business on Twilio's site sends the campaign there too.
  if (r.brand?.sid !== b.sid && b.bundle !== r.have.product && !r.agreed?.done) delete r.agreed
  // Made on Twilio's site: it says which way was chosen there.
  if (!r.brand) { r.form.hasTaxId ||= b.type === 'SOLE_PROPRIETOR' ? 'no' : 'yes'; r.form.volume ??= b.quick ? 'low' : 'high' }
  r.brand = { sid: b.sid, tries: r.brand?.sid === b.sid ? r.brand.tries : 0, identity: b.identity, score: b.score, registryId: b.registryId, sole: b.type === 'SOLE_PROPRIETOR', ours: !!b.bundle && b.bundle === r.have.product, ...standing(r.brand?.sid === b.sid ? r.brand : undefined, b.status, b.problems, r.brand ? undefined : b.createdAt || undefined) }; r.brand.identity = b.identity
}
const keepCampaign = (r: Saved, c: Campaign) => {
  const mine = textsOf(r), alike = (a: string, b: string) => !!a && a.replace(/\s+/g, '') === b.replace(/\s+/g, '')
  // Pasted from here on Twilio's site.
  if (!r.sent && (alike(mine.description, c.texts.description) || alike(mine.flow, c.texts.flow))) r.sent = { ...mine, kind: c.kind }
  // Written there. Fixing it starts from the words that are there.
  if (!r.sent) {
    const { privacyUrl = '', termsUrl = '', confirmation = '', ...t } = c.texts, formUrl = (t.flow.match(/https:\/\/[^\s"')]+/g) ?? []).map(u => u.replace(/[.,;]+$/, '')).find(u => u !== privacyUrl && u !== termsUrl && !/privacy|terms/i.test(u)) ?? ''
    r.sent = { ...t, privacyUrl, termsUrl, confirmation, formUrl, website: '', keyword: '', kind: c.kind }
    r.form = { ...r.form, setup: 'manual', usecase: c.kind, ...t, samples: t.samples.length > 1 ? t.samples : [...t.samples, '', ''].slice(0, 2), privacyUrl, termsUrl, confirmation, formUrl }
  }
  if (r.agreed) r.agreed.done = true
  r.service = c.service; r.campaign = { service: c.service, kind: c.kind, ...standing(r.campaign, c.status, c.problems, r.campaign ? undefined : c.createdAt || undefined) }
}

/** Finds registrations that were made before, or by hand on Twilio's site. Practice ones do not count. */
async function findBrand(s: PhoneState, r: Saved): Promise<Brand | null> {
  const theirs = await madeElsewhere(), real = (await a2p.listBrands(s)).filter(b => !b.mock && b.sid !== r.practice?.brand && ![...r.left, ...theirs].includes(b.sid) && !b.status.startsWith('DELETION')), order = ['APPROVED', 'IN_REVIEW', 'PENDING', 'SUSPENDED', 'FAILED']
  return real.find(b => b.bundle && b.bundle === r.have.product) ?? real.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.createdAt - a.createdAt)[0] ?? null
}
async function findCampaign(s: PhoneState, r: Saved): Promise<Campaign | null> {
  const theirs = await madeElsewhere(), all: Campaign[] = [], order = ['VERIFIED', 'IN_PROGRESS', 'PENDING', 'SUSPENDED', 'FAILED']
  for (const service of await a2p.listServices(s)) if (service.sid !== r.practice?.service && !theirs.includes(service.sid)) all.push(...(await a2p.campaignsIn(s, service.sid)).filter(c => !c.mock && ![...r.left, ...theirs].includes(c.brand)))
  return all.find(c => c.service === r.service) ?? all.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.createdAt - a.createdAt)[0] ?? null
}

/** Reads everything that can change by itself, and goes on with what is waiting for it. `again`: the business too, before something is sent with it. */
async function look(s: PhoneState, again = false) {
  const was = load()
  const profile: Profile | null = await a2p.findProfile(s)
  let r = change(x => { x.profile = profile ? { sid: profile.sid, ...standing(x.profile, profile.status, profile.problems) } : undefined; if (!profile) delete x.business })
  // It can have been corrected there since.
  if (profile?.status === 'twilio-approved' && (again || !r.business || was.profile?.status !== 'twilio-approved' || was.profile.sid !== profile.sid)) {
    const business = await a2p.readBusiness(s, profile.sid).catch(err => { if (refused(err)) return null; throw err })
    if (business) { r = change(x => { x.business = business }); if (r.startedAt && pathOf(formOf(r)) !== 'sole') nameChat() }
  }

  const brand = r.brand ? await a2p.readBrand(s, r.brand.sid).catch(err => { if (err instanceof TwilioError && err.twilioStatus === 404) return null; throw err }) ?? await findBrand(s, r) : await findBrand(s, r)
  r = change(x => { if (brand) { keepBrand(x, brand); if (x.asking === 'business' || x.lost === 'business') { delete x.asking; delete x.lost } } else delete x.brand })
  const campaign = r.service ? await a2p.readCampaign(s, r.service).then(c => (c && !c.mock ? c : null)) ?? await findCampaign(s, r) : await findCampaign(s, r)
  r = change(x => { if (campaign) { keepCampaign(x, campaign); if (x.asking === 'campaign' || x.lost === 'campaign') { delete x.asking; delete x.lost } } else delete x.campaign })
  // It stopped right after asking, and Twilio knows nothing about it. Only the owner may ask again.
  if (r.asking) r = change(x => { x.lost = x.asking; delete x.asking })

  if (r.service) {
    const members = await a2p.numbersIn(s, r.service).catch(err => { if (err instanceof TwilioError && err.twilioStatus === 404) return null; throw err })
    r = change(x => { if (members) { x.members = members; for (const sid of members) { delete x.elsewhere[sid]; delete x.old[sid] } } else { delete x.service; x.members = [] } })
  }
  // Numbers that were waiting go in.
  if (running(r)) for (const sid of r.later) { if (r.members.includes(sid) || await a2p.addNumber(s, r.campaign!.service, sid) === 'in') r = change(x => { x.later = x.later.filter(v => v !== sid); if (!x.members.includes(sid)) x.members.push(sid) }) }
  await checkTexting(s).catch(() => {})
  await prove(s)
  r = change(x => { x.lookedAt = Date.now() })
  tell(was, r)
}
/** A number that is registered counts as ready once a text from it arrived. One that is not any more starts from the beginning. */
async function prove(s: PhoneState) {
  let r = change(x => { for (const sid of Object.keys(x.ready)) if (!x.members.includes(sid) && !registered(x, sid)) delete x.ready[sid] })
  for (const l of candidates()) if (registered(r, l.sid) && !r.ready[l.sid]) {
    const since = (r.members.includes(l.sid) && r.campaign?.since) || Date.now() - 30 * DAY, arrived = (await a2p.lastTexts(s, l.number)).some(m => m.status === 'delivered' && inUS(m.to) && Date.parse(m.date_created ?? m.date_sent) > since)
    if (arrived) r = change(x => { x.ready[l.sid] = Date.now() })
  }
}

// ---- The free rehearsal ----

const PRACTICE: RegistrationTexts = { kind: 'LOW_VOLUME', description: 'Practice registration to see whether this account can register by API. It is never used to send any text messages.', samples: ['Practice: your appointment is on [date] at [time]. Reply STOP to opt out.', 'Practice: 10% off until [date]. Reply STOP to opt out of these texts.'], flow: 'Practice only. People would check an empty and optional box on a form on the website of the business to agree to text messages.', confirmation: 'Practice: You are signed up for texts. Reply HELP for help, STOP to opt out.', privacyUrl: 'https://www.twilio.com/legal/privacy', termsUrl: 'https://www.twilio.com/legal/tos', formUrl: '', website: '', links: false, phones: false, keyword: '', ageGated: false, lending: false }
/** The fix for these codes, which is what the next sentence says anyway. */
const HOW = 'Register on Twilio\'s site. Everything is ready to copy here.'
const settle = (way: 'automatic' | 'guided', why?: string) => change(r => { r.way = way; r.why = way === 'guided' ? `${why ? `${why.replace(HOW, '').trim().replace(/([^.!?])$/, '$1.')} ` : ''}So you send it on Twilio's site, with everything ready to copy. It costs the same, and the CRM still follows it.` : undefined; if (r.practice) r.practice.clean = !!r.practice.service })
/** Everything Twilio wants to know, put together and handed in. Free, and it has to come before anything is registered. `fresh`: handed in just now. */
async function handIn(s: PhoneState, sole: boolean): Promise<{ open: string | null; fresh: boolean }> {
  const r = load(), keep = (patch: Containers) => { change(x => { Object.assign(x.have, patch) }) }
  const open = await (sole ? a2p.buildSole : a2p.buildStandard)(s, formOf(r), r.profile!.sid, r.have, keep), { product, productSent } = load().have
  if (open || productSent) return { open, fresh: false }
  await a2p.submitContainer(s, 'TrustProducts', product!)
  keep({ productSent: true })
  return { open, fresh: true }
}
/** What Twilio turned down of it. Quick mistakes, such as an address that does not exist, show up within half a minute. */
async function turnedDown(s: PhoneState, sole: boolean): Promise<string | null> {
  const { starter, product } = load().have
  for (const [kind, sid] of [...(sole ? [['CustomerProfiles', starter!] as const] : []), ['TrustProducts', product!] as const]) {
    const { status, problems } = await a2p.containerStatus(s, kind, sid)
    if (status !== 'twilio-rejected') continue
    const r = change(x => { x.have.productSent = false; if (kind === 'CustomerProfiles') x.have.starterSent = false })
    return reasons(r, problems).map(x => `${x.means}. ${x.fix}`).join(' ') || 'Check your name, email and address and try again.'
  }
  return null
}
const stockDetails = (f: RegistrationForm) => { const p = problemsIn(f, 'business'); return p.exchange ?? p.ticker ?? p.listedEmail }
/** Hands in the real container and registers a practice business and campaign with it. Costs nothing, and shows whether Twilio takes them from here. */
async function rehearse(s: PhoneState) {
  let r = load()
  const f = formOf(r), sole = pathOf(f) === 'sole'
  if (!r.startedAt || r.way || r.campaign || r.profile?.status !== 'twilio-approved' || !(r.business && !sole ? !stockDetails(f) : PART1.every(k => clean(f, k)))) return
  try {
    if (!r.practice?.at) r = change(x => { x.practice = { at: Date.now() } })
    if (!r.practice!.brand) {
      const { open, fresh } = await handIn(s, sole)
      if (open) return void settle('guided', `Twilio did not take your business the way the CRM can send it: ${open}`)
      // Twilio wants half a minute to look at the person and the address. The next look goes on.
      if (sole && fresh) return
      const no = await turnedDown(s, sole)
      if (no) return void settle('guided', no)
      r = load()
      const b = await a2p.practiceBrand(s, { profile: sole ? r.have.starter! : r.profile!.sid, product: r.have.product!, sole, quick: true })
      if (!b.mock) { change(x => { keepBrand(x, b) }); notify('Twilio registered your business for real', { body: `The CRM asked for a free practice registration, but Twilio made a real one. It may have charged ${dollars(FEES.business.low)}.`, link: PAGE, to: owners() }); return void settle('automatic') }
      r = change(x => { x.practice!.brand = b.sid })
    }
    // A refusal can come a minute or two later, as a business that failed.
    const b = await a2p.readBrand(s, r.practice!.brand!)
    if (b.status === 'FAILED') return void settle('guided', reasons(r, b.problems)[0]?.means ?? 'Twilio turned the free practice registration down')
    if (b.status !== 'APPROVED' && Date.now() - r.practice!.at < 30 * MINUTE) return
    // Without a tax ID there are no practice campaigns, so this is as far as it can be tried out.
    if (sole) return void (b.status === 'APPROVED' ? settle('automatic') : settle('guided', 'Twilio did not finish the free practice registration'))
    if (!r.practice!.service) { const service = await a2p.makeService(s, 'Homou practice, can be deleted'); r = change(x => { x.practice!.service = service }) }
    await a2p.registerCampaign(s, r.practice!.service!, r.practice!.brand!, PRACTICE)
    settle('automatic')
  } catch (err) {
    if (!refused(err)) throw err
    settle('guided', said(err))
  }
}
/** The practice campaign and its service are taken away again. The practice business disappears by itself. */
async function tidyUp(s: PhoneState) {
  const { practice, way } = load()
  if (!way || !practice?.clean || !practice.service) return
  await a2p.deleteCampaign(s, practice.service).catch(err => { if (!refused(err)) throw err })
  await a2p.removeService(s, practice.service).catch(err => { if (!refused(err)) throw err })
  change(r => { if (r.practice) { delete r.practice.clean; delete r.practice.service } })
}
/** For after Twilio Support switched something on. */
export const rehearseAgain = () => alone(async () => {
  const s = linked()
  if (load().brand) throw new AppError('Your business is registered already')
  change(r => { delete r.way; delete r.why; delete r.practice; delete r.trouble })
  await rehearse(s)
  return registrationView()
})

// ---- Sending ----

/** Runs every check. Nothing leaves while one is open. */
export const checkApplication = () => alone(async () => {
  const r = load(), f = formOf(r)
  // The website comes first: whether the chat is on it decides where the form is, and with it what is sent.
  const site = f.setup === 'chat' && isLink(f.website) ? await checkSite(f.website).catch(err => { if (err instanceof AppError) return null; throw err }) : null, t = textsOf(r)
  const list = await runChecks(f, t, optInFacts(), site, !!r.business && pathOf(f) !== 'sole')
  change(x => { x.checks = { at: Date.now(), key: keyOf(f, t), list, site } })
  const s = getState()
  // Twilio may have verified the business meanwhile. When it does not answer, what was found on the website still counts.
  if (s && duty.mine()) await look(s, true).then(() => rehearse(s)).then(() => tidyUp(s)).catch(err => console.error('[registration]', err.message))
  return registrationView()
})
function assertChecked(r: Saved) {
  const f = formOf(r), t = textsOf(r)
  if (!r.checks || r.checks.key !== keyOf(f, t)) throw new AppError('Something changed since the last check. Check your application again first.', { status: 409, code: 'check_again' })
  if (r.checks.list.some(c => c.state === 'fix')) throw new AppError('Fix what is open first, then check again.', { status: 409, code: 'check_again' })
}
const newPrice = (seen: number, now: number) => { if (seen !== now) throw new AppError(`The price is ${dollars(now)} now. Look at it again before you send.`, { status: 409, code: 'price_changed' }) }
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** The business. Costs money, once. `yes`: what the owner agreed to. It counts from the moment the business goes out. */
async function sendBusiness(s: PhoneState, yes?: Saved['agreed']) {
  // Twilio takes each container for one registration only, and the rehearsal has used up the first.
  const { product } = load().have
  if (product && (await a2p.listBrands(s)).some(b => b.mock && b.bundle === product)) change(x => { for (const key of ['product', 'productPart', 'productAs', 'productSent'] as const) delete x.have[key] })
  const f = formOf(load()), sole = pathOf(f) === 'sole', { open, fresh } = await handIn(s, sole)
  if (open) throw new AppError(`Twilio still misses something: ${open}`, { status: 409 })
  if (sole && fresh) await pause(a2p.pace.settle)
  const no = await turnedDown(s, sole)
  if (no) throw new AppError(`Twilio turned your details down before anything was charged. ${no}`, { status: 409 })
  const r = change(x => { x.asking = 'business'; x.agreed = yes })
  try {
    const b = await a2p.registerBrand(s, { profile: sole ? r.have.starter! : r.profile!.sid, product: r.have.product!, sole, quick: f.volume === 'low' })
    change(x => { keepBrand(x, b); delete x.asking; delete x.trouble })
  } catch (err) {
    if (!(err instanceof TwilioError) || !err.unsure) {
      change(x => { delete x.asking; delete x.agreed })
      if (!refused(err)) throw err
      // The rehearsal passed, but the real one is refused.
      if ([30734, 30793, 20403, 20003].includes(err.twilioCode ?? 0) || err.twilioStatus === 403) settle('guided', said(err))
      change(x => { x.trouble = `Twilio did not take it, so nothing was charged. ${said(err)}` })
      throw new AppError(load().trouble!, { status: 502 })
    }
    const found = await a2p.lookFor(async () => (await a2p.listBrands(s)).find(b => !b.mock && b.bundle === r.have.product))
    change(x => { if (found) keepBrand(x, found); else x.lost = 'business'; delete x.asking })
  }
}
async function assertKind(s: PhoneState, r: Saved, service: string, kind: string) {
  if (!(await a2p.kindsFor(s, service, r.brand!.sid)).includes(kind)) throw new AppError(`Twilio does not offer "${useCaseLabel(kind)}" to your business. Choose another kind, then send again.`, { status: 409, code: 'kind' })
}
/** The campaign, with the words the owner said yes to. Costs money, once. */
async function sendCampaign(s: PhoneState) {
  let r = load()
  const t = r.sent!, brand = r.brand!.sid
  if (!r.service) { const service = await a2p.makeService(s, `${tradeOf(formOf(r))} texts`); r = change(x => { x.service = service }) }
  // Twilio wants the numbers in place before it reviews.
  for (const l of chosen(r)) if (!r.members.includes(l.sid)) { if (r.moving) await takeOut(s, l.sid); await putIn(s, r.service!, l) }
  await assertKind(s, r, r.service!, t.kind)
  change(x => { x.asking = 'campaign' })
  try {
    const c = await a2p.registerCampaign(s, r.service!, brand, t)
    change(x => { keepCampaign(x, c); delete x.asking; delete x.trouble; delete x.moving })
  } catch (err) {
    if (!(err instanceof TwilioError) || !err.unsure) {
      change(x => { delete x.asking })
      if (!refused(err)) throw err
      throw new AppError(`Twilio did not take your campaign, so its ${dollars(FEES.review)} were not charged. ${said(err)}`, { status: 502, code: 'refused' })
    }
    const found = await a2p.lookFor(() => a2p.readCampaign(s, r.service!))
    change(x => { if (found) keepCampaign(x, found); else x.lost = 'campaign'; delete x.asking })
  }
}
/** The business can be corrected after the owner said yes. Words that call it something else would be turned down, so they get the new name. False when only the owner can do that. */
function nameAgain(): boolean {
  const r = load(), legal = legalOf(formOf(r)), flat = (t: string) => ` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `, named = (t: RegistrationTexts) => flat(t.description).includes(flat(legal))
  if (!r.sent || r.campaign || named(r.sent)) return true
  const t = textsOf(r)
  if (formOf(r).setup !== 'chat' || t.kind !== r.sent.kind || !named(t)) return false
  change(x => { x.sent = t })
  return true
}
/** Goes on by itself once the business is approved, when the owner agreed to the price and it is still the same. */
async function goOn(s: PhoneState) {
  const r = load()
  if (!r.agreed || r.agreed.done || !r.sent || r.campaign || r.lost || r.asking || !approved(r)) return
  if (r.agreed.review !== FEES.review || r.agreed.monthly !== (FEES.monthly[r.sent.kind] ?? FEES.monthly.other)) {
    change(x => { delete x.agreed; x.trouble = 'Twilio changed its prices since you agreed, so your campaign waits for your yes.' })
    return notify('Your campaign waits for your yes', { body: 'Twilio changed its prices since you agreed.', link: PAGE, to: owners() })
  }
  if (!nameAgain()) {
    change(x => { delete x.agreed; x.trouble = `Your business is registered as "${legalOf(formOf(r))}" now, and your texts name another one. Correct them, then send your campaign.` })
    return notify('Your campaign waits for you', { body: 'Your business was corrected, and your texts still have the old name.', link: PAGE, to: owners() })
  }
  try {
    await sendCampaign(s)
    if (load().lost) notify('Twilio did not answer when your campaign went out', { body: 'It is not clear whether it arrived. Open your registration and look again.', link: PAGE, to: owners() })
    else notify('Your campaign is with the reviewers', { body: 'This takes up to 5 business days. The CRM tells you.', link: PAGE, to: owners() })
  } catch (err) {
    // Twilio said no. Anything else, such as a lost connection, is tried again by itself.
    if (!(err instanceof AppError) || (err instanceof TwilioError && !refused(err))) throw err
    const why = err instanceof TwilioError ? said(err) : err.message
    change(x => { delete x.agreed; x.trouble = why })
    notify('Your campaign did not go out', { body: why, link: PAGE, to: owners() })
  }
}
/** Reached only from the owner's click on the button with this price. It covers the business now and the campaign as soon as the business is approved. `move`: the owner said yes to moving numbers here from the registration before. */
export const sendRegistration = (seen: number, move = false) => alone(async () => {
  const s = linked()
  // Somebody may have registered on Twilio's site meanwhile, and nothing is paid for twice.
  await look(s, true)
  const r = load()
  if (r.lost) throw new AppError('Clear up the last try first', { status: 409, code: 'lost' })
  if (r.campaign) throw new AppError('Your campaign is with Twilio already', { status: 409 })
  if (r.profile?.status !== 'twilio-approved') throw new AppError('Twilio has to verify your business first', { status: 409, code: 'profile' })
  if (!r.way) throw new AppError('The CRM is still trying out whether it can send this for you. Give it a minute.', { status: 409, code: 'wait' })
  if (r.way !== 'automatic') throw new AppError('Send it on Twilio\'s site. Everything is ready to copy.', { status: 409, code: 'guided' })
  assertChecked(r)
  const f = formOf(r), price = priceOf(f, { business: !!r.brand })
  newPrice(seen, price.once)
  if (r.brand && r.brand.status !== 'APPROVED' && r.brand.status !== 'PENDING' && r.brand.status !== 'IN_REVIEW') throw new AppError('Your business has to be fixed first', { status: 409 })
  const left = leftBehind(r)
  if (left.length && !move) throw new AppError(movesOver(new Intl.ListFormat('en').format(left.map(l => formatPhone(l.number))), left.length > 1), { status: 409, code: 'move' })
  const yes = { ...price, at: Date.now() }
  change(x => { if (x.brand) x.agreed = yes; x.sent = textsOf(r); x.moving = move; delete x.trouble })
  if (!r.brand) await sendBusiness(s, yes)
  await goOn(s)
  return registrationView()
})
/** After an answer got lost: looks first. Only with the price in hand, and only when Twilio really has nothing, is it asked again. */
export const askAgain = (seen: number | null) => alone(async () => {
  const s = linked(), { lost } = load()
  if (!lost) return registrationView()
  await look(s)
  const r = load()
  if (!r.lost || seen === null) return registrationView()
  const f = formOf(r)
  newPrice(seen, lost === 'business' ? priceOf(f).business : FEES.review)
  if (r.profile?.status !== 'twilio-approved') throw new AppError('Twilio has to verify your business first', { status: 409, code: 'profile' })
  change(x => { delete x.lost; if (lost === 'business') delete x.agreed })
  if (lost === 'business') { await sendBusiness(s, r.agreed); await goOn(s) } else await sendCampaign(s)
  return registrationView()
})

// ---- Sending again ----

/** Free, three times, after the business was put right in Twilio. */
export const resendBusiness = () => alone(async () => {
  const s = linked()
  await look(s, true)
  const r = load(), b = r.brand
  if (b?.status !== 'FAILED') throw new AppError('Only a business that was turned down can be sent again', { status: 409 })
  if (b.tries >= 3) throw new AppError(API[21724], { status: 409 })
  if (!b.registryId) throw new AppError('Twilio never passed this one on, so it can\'t be sent again. Write to Twilio Support.', { status: 409, data: { link: TWILIO_PAGES.support } })
  if (!b.sole && r.profile?.status !== 'twilio-approved') throw new AppError(r.profile?.status === 'in-review' || r.profile?.status === 'pending-review' ? 'Twilio is still checking the correction to your business. Wait until it is verified, so none of your free tries is lost.' : 'Correct your business on Twilio\'s site first.', { status: 409, code: 'profile' })
  if (b.ours) {
    // Changed or not, it has to be handed in once more with the business.
    change(x => { x.have.productSent = false; x.have.starterSent = false })
    const { open } = await handIn(s, b.sole)
    if (open) throw new AppError(`Twilio still misses something: ${open}`, { status: 409 })
    if (b.sole) await pause(a2p.pace.settle)
    const no = await turnedDown(s, b.sole)
    if (no) throw new AppError(`Twilio turned your details down, and none of your free tries was used. ${no}`, { status: 409 })
  }
  const now = await a2p.retryBrand(s, b.sid).catch(async err => {
    if (refused(err)) throw new AppError(said(err), { status: 502 })
    // The answer got lost. Whether it went out shows on the business itself.
    const there = err instanceof TwilioError && err.unsure && await a2p.lookFor(async () => { const n = await a2p.readBrand(s, b.sid); return n.status === 'FAILED' ? null : n })
    if (!there) throw err
    return there
  })
  change(x => { keepBrand(x, { ...now, status: now.status === 'FAILED' ? 'PENDING' : now.status }); x.brand!.tries = b.tries + 1; x.brand!.since = Date.now() })
  nameAgain()
  return registrationView()
})
/** Free. Twilio has to allow it for the account. Where it does not, the owner pastes the texts on its site. */
export const resendCampaign = () => alone(async () => {
  const s = linked()
  await look(s)
  const r = load()
  if (r.campaign?.status !== 'FAILED') throw new AppError('Only a campaign that was turned down can be sent again', { status: 409 })
  assertChecked(r)
  const t = textsOf(r)
  if (t.kind !== r.campaign.kind) throw new AppError(`You chose another kind of campaign. That needs a new one, which costs ${dollars(FEES.review)}.`, { status: 409, code: 'kind' })
  // Those two can't be changed at Twilio, so people go on getting the confirmation that was registered.
  const words = { ...t, ...(r.sent && { confirmation: r.sent.confirmation, keyword: r.sent.keyword }) }
  try {
    const c = await a2p.editCampaign(s, r.campaign.service, t)
    change(x => { keepCampaign(x, { ...c, status: c.status === 'FAILED' ? 'PENDING' : c.status, problems: [] }); x.campaign!.since = Date.now(); x.sent = words; x.canEdit = true; delete x.trouble })
  } catch (err) {
    if (!refused(err)) throw err
    change(x => { x.canEdit = false; x.sent = words })
    throw new AppError('Twilio has not switched on changing campaigns from outside for your account. Paste the texts on its site instead, that is free too.', { status: 409, code: 'edit_there', data: { said: said(err) } })
  }
  return registrationView()
})
const WRONG_KIND = 30900
/** Deletes the campaign that was turned down and sends a new one. Costs the review again, so the click shows it. */
export const newCampaign = (seen: number) => alone(async () => {
  const s = linked()
  await look(s)
  const r = load()
  if (r.campaign && r.campaign.status !== 'FAILED') throw new AppError('Only a campaign that was turned down can be replaced', { status: 409 })
  if (!r.brand || !approved(r)) throw new AppError('Your business has to be approved first', { status: 409 })
  if (r.way !== 'automatic') throw new AppError('Make the new campaign on Twilio\'s site. Everything is ready to copy.', { status: 409, code: 'guided' })
  assertChecked(r)
  newPrice(seen, FEES.review)
  if (reasons(r, r.campaign?.problems).some(x => x.again === 'over')) throw new AppError(`A new campaign alone would be turned down again. Start over, so your business is registered again too.`, { status: 409, code: 'over' })
  if (r.campaign?.problems.some(p => p.code === WRONG_KIND) && kindOf(formOf(r)) === r.campaign.kind) throw new AppError(`Twilio said "${useCaseLabel(r.campaign.kind)}" is the wrong kind for you. Choose another one first, or you pay for the same answer.`, { status: 409, code: 'kind' })
  // Asked before the old one is gone, because that one can still be sent again for free.
  if (r.campaign) { await assertKind(s, r, r.campaign.service, textsOf(r).kind); await a2p.deleteCampaign(s, r.campaign.service); change(x => { delete x.campaign }); await pause(a2p.pace.between * 5) }
  const f = formOf(r), price = priceOf(f, { business: true })
  change(x => { x.agreed = { ...price, at: Date.now() }; x.sent = textsOf(x); delete x.trouble })
  try { await sendCampaign(s) } catch (err) { change(x => { delete x.agreed; x.trouble = err instanceof Error ? err.message : null! }); throw err }
  return registrationView()
})
/** Words from Claude for the owner to read and change. After a rejection it knows what the reviewers said. */
export async function draft(fields: ('service' | DraftField)[]): Promise<Partial<RegistrationForm>> {
  const r = load(), f = formOf(r), long = fields.filter(k => k !== 'service'), why = r.campaign?.status === 'FAILED' ? reasons(r, r.campaign.problems).map(x => `${x.means}. ${x.fix} ${x.said}`) : []
  return { ...(fields.includes('service') && await writeWords(f)), ...(long.length && await writeDraft(f, long, why)) }
}
/** For somebody who chose the wrong way at the start. What is at Twilio stays there and is left alone from now on. */
export const startOver = () => alone(async () => {
  const r = load()
  if (r.brand && r.brand.status !== 'FAILED' && r.campaign?.status !== 'FAILED') throw new AppError('Your registration is on its way, so there is nothing to start over', { status: 409 })
  change(x => { if (x.brand) x.left.push(x.brand.sid); for (const sid of x.members) if (x.service) x.old[sid] = x.service; for (const key of ['brand', 'campaign', 'service', 'agreed', 'sent', 'checks', 'way', 'why', 'practice', 'trouble', 'lost', 'canEdit', 'moving'] as const) delete x[key]; x.have = {}; x.members = [] })
  return registrationView()
})
/** Nobody answered the text in time. Only a new text helps, not a new registration. */
const LATE = 30752
/** The text that wants a YES, once more. */
export const textAgain = () => alone(async () => {
  const s = linked(), b = load().brand
  if (!b?.sole || (b.status !== 'APPROVED' && !b.problems.some(p => p.code === LATE))) throw new AppError('There is nothing to send again')
  await a2p.sendCode(s, b.sid).catch(err => { if (refused(err)) throw new AppError(said(err), { status: 502 }); throw err })
  change(x => { x.brand!.since = Date.now() })
  return registrationView()
})
export const emailAgain = (seen: number) => alone(async () => {
  const s = linked()
  await look(s)
  const { brand: b, form } = load()
  if (b?.status !== 'FAILED' || !b.problems.some(p => p.code && p.code >= 21736 && p.code <= 21741)) throw new AppError('There is no email to send again', { status: 409 })
  newPrice(seen, FEES.emailCheck)
  // The address sits in what was handed in, so a new one has to get there first.
  if (b.ours) { const { open } = await handIn(s, false); if (open) throw new AppError(`Twilio still misses something: ${open}`, { status: 409 }) }
  await a2p.sendEmailCheck(s, b.sid).catch(err => {
    if (refused(err)) throw new AppError(said(err), { status: 502 })
    if (err instanceof TwilioError && err.unsure) throw new AppError(`Twilio did not answer, so the email may be on its way. Look into the inbox of ${form.listedEmail || 'your contact'} before you pay for another one.`, { status: 409, code: 'unsure' })
    throw err
  })
  return registrationView()
})

// ---- Numbers in the registration ----

async function putIn(s: PhoneState, service: string, l: Line) {
  const there = await a2p.addNumber(s, service, l.sid)
  // Carriers set it up from the beginning.
  if (there === 'in') return void change(x => { if (!x.members.includes(l.sid)) x.members.push(l.sid); delete x.elsewhere[l.sid]; delete x.ready[l.sid] })
  let name = 'another service'
  for (const m of await a2p.listServices(s)) if (m.sid !== service && (await a2p.numbersIn(s, m.sid)).includes(l.sid)) { name = m.name; break }
  change(x => { x.elsewhere[l.sid] = name })
}
/** Numbers the new campaign needs, still in the messaging service of a registration the owner started over from. */
const leftBehind = (r: Saved) => chosen(r).filter(l => r.old[l.sid])
async function takeOut(s: PhoneState, sid: string) {
  const from = load().old[sid]
  if (!from) return
  await a2p.removeNumber(s, from, sid)
  change(x => { delete x.old[sid] })
}
/** For whoever makes the new campaign on Twilio's site, which does not take a number that belongs to another messaging service. */
export const releaseNumbers = () => alone(async () => {
  const s = linked()
  for (const l of leftBehind(load())) await takeOut(s, l.sid)
  await checkTexting(s).catch(() => {})
  return registrationView()
})
/** `swap`: without a tax ID there is one number, so this one takes its place. `move`: takes it out of another messaging service first. */
export const addToRegistration = (sid: string, { swap = false, move = false } = {}) => alone(async () => {
  const s = linked(), r = load(), l = candidates().find(x => x.sid === sid)
  if (!l) throw new AppError('Only US and Canadian numbers that can text have to be registered')
  if (!r.campaign || !running(r)) throw new AppError('This works once your registration is approved', { status: 409 })
  if (r.members.includes(sid)) return registrationView()
  const others = r.members.filter(m => m !== sid)
  if (r.brand?.sole && others.length) {
    if (!swap) throw new AppError(`Without a tax ID only one number can text US phones, and that is ${formatPhone(candidates().find(x => others.includes(x.sid))?.number) || 'another one'}. Use ${formatPhone(l.number)} instead?`, { status: 409, code: 'only_one' })
    for (const m of others) { await a2p.removeNumber(s, r.campaign.service, m); change(x => { x.members = x.members.filter(v => v !== m); delete x.ready[m] }) }
  }
  if (move && r.elsewhere[sid]) {
    const theirs = await madeElsewhere()
    for (const m of await a2p.listServices(s)) if (m.sid !== r.campaign.service && (await a2p.numbersIn(s, m.sid)).includes(sid)) {
      if (theirs.includes(m.sid)) throw new AppError(`Another workspace texts from ${formatPhone(l.number)}, so it stays there.`, { status: 409, code: 'taken' })
      await a2p.removeNumber(s, m.sid, sid)
    }
  }
  await putIn(s, r.campaign.service, l)
  const name = load().elsewhere[sid]
  if (name) throw new AppError(`${formatPhone(l.number)} belongs to the messaging service "${name}" at Twilio. If you move it here, "${name}" can't text from it any more.`, { status: 409, code: 'elsewhere', data: { name } })
  await checkTexting(s).catch(() => {})
  return registrationView()
})
/** A number that was just bought joins by itself, unless there can only be one. */
export async function numberBought(number: string) {
  const s = getState(), l = candidates().find(x => x.number === number), r = load()
  if (!s || !l || (r.brand?.sole ?? pathOf(formOf(r)) === 'sole') || !(r.campaign ?? r.agreed)) return
  if (running(r)) { await putIn(s, r.campaign!.service, l); await checkTexting(s).catch(() => {}) } else if (!r.members.includes(l.sid)) change(x => { x.later = [...new Set([...x.later, l.sid])] })
}

const confirmationId = (contactId: string, phone: string) => `${CONFIRMS}${createHash('sha256').update(`${contactId} ${phone}`).digest('hex').slice(0, 24)}`
/** The first text after somebody ticked a box, the way it was registered. Once for each phone number. `from`: the number it has to come from. */
async function confirmAgreement(contactId: string, phone: string, from?: string) {
  const r = load(), text = r.sent?.confirmation, line = from ? readyLines().find(l => l.number === from) : defaultLine()
  if (!text || !running(r) || !line || !r.members.includes(line.sid) || !inUS(phone)) return
  await runAs({ actor: 'workflow', depth: 99 }, () => sendMessage({ id: confirmationId(contactId, phone), contactId, channel: 'sms', to: phone, body: text, fromNumbers: from ? [from] : undefined, offer: !consentFor(contactId, phone)?.info })).catch(err => { if (!(err instanceof AppError)) console.error('[confirmation]', err) })
}
/** Whoever agreed while the registration was still waiting hears it now, right before the first automatic text to them. Never all of them at once. */
export async function confirmFirst({ id, contactId, toAddress, fromAddress }: Pick<Message, 'id' | 'contactId' | 'toAddress' | 'fromAddress'>) {
  const since = toAddress && fromAddress && !isConfirmation(id) ? agreedOnForm(contactId, toAddress) : null
  if (!since || db.select({ id: messages.id }).from(messages).where(eq(messages.id, confirmationId(contactId, toAddress!))).get()) return
  // Somebody who gets them already knows.
  if (db.select({ id: messages.id }).from(messages).where(and(eq(messages.contactId, contactId), eq(messages.channel, 'sms'), eq(messages.provider, 'twilio'), eq(messages.direction, 'out'), eq(messages.toAddress, toAddress!), inArray(messages.source, ['workflow', 'agent']), inArray(messages.status, ['sent', 'delivered']), gt(messages.createdAt, since))).limit(1).get()) return
  await confirmAgreement(contactId, toAddress!, fromAddress!)
}

/**
 * What stands next to the boxes on the website and on booking pages has to be what was registered. Null while it is, and once it was
 * turned down, because the next try takes the words of today. Read from what went out, which quotes the sentences.
 */
export function registeredBoxes(): WidgetView['registered'] {
  const r = load(), counts = r.campaign ? r.campaign.status !== 'FAILED' : r.agreed && !r.agreed.done
  const said = (counts && r.sent?.flow.match(/By checking this box, I agree to receive .*?See our \[?Privacy policy\]? and \[?Terms\]?\./g)) || [], { texts: now, legalName } = widgetView(), plain = (t: string) => t.replace(/[[\]]/g, '')
  const info = said.find(t => t.includes('receive informational')), marketing = said.find(t => t.includes('receive marketing')) ?? null
  if (!info || (info === plain(now.info) && (!marketing || marketing === plain(now.marketing)))) return null
  const a = readConsent(info), b = marketing && readConsent(marketing)
  return { approved: running(r), info, marketing, back: a && { ...(a.legal !== legalName && { legalName: a.legal }), topics: a.about, ...(b && { offers: b.about }), extra: a.extra } }
}

/** One text to the owner's own phone. Says how it ended. */
export async function tryNumber(sid: string, input: string): Promise<{ ok: boolean; text: string }> {
  const s = linked(), l = readyLines(s).find(x => x.sid === sid), to = normalizePhone(input)
  if (!l) throw new AppError('That number is not in your CRM any more')
  if (!to || !to.startsWith('+1') || !inUS(to)) throw new AppError('This test needs a phone in the US')
  if (s.lines.some(x => x.number === to)) throw new AppError('That is a number of the CRM itself. Type the one of your own phone.')
  await assertCarriersTake(l.number, to)
  // It belongs to nobody, so the sync must not take it for a text to a customer.
  const mark = `test ${crypto.randomUUID()}`
  sending.add(mark)
  let text: string
  try { text = await a2p.testText(s, l.number, to); db.insert(forgotten).values({ sid: text }).onConflictDoNothing().run() } finally { sending.delete(mark) }
  for (const end = Date.now() + waits.test; ;) {
    const row = await a2p.readText(s, text)
    if (['delivered', 'undelivered', 'failed'].includes(row.status)) {
      noteCarrier({ from: l.number, to, status: row.status, error_code: row.error_code })
      return row.status === 'delivered' ? { ok: true, text: `It arrived. ${formatPhone(l.number)} is ready to text.` } : { ok: false, text: reason(row.error_code, row.error_message) }
    }
    if (Date.now() + waits.look > end) return { ok: false, text: 'It is still on its way. Look at your phone in a minute.' }
    await pause(waits.look)
  }
}
/** Tests set these to nothing. */
export const waits = { test: 60_000, look: 2_000 }

// ---- When to look ----

let looking: Promise<RegistrationView> | null = null
/** Looks now, whatever the clock says. Asked twice at the same time, it is one look. */
export const lookNow = (): Promise<RegistrationView> => (looking ??= alone(async () => { const s = linked(); await look(s); await step(s); return registrationView() }).catch(err => { if (err instanceof AppError && err.code === 'busy') return registrationView(); throw err }).finally(() => { looking = null }))
async function step(s: PhoneState) { await rehearse(s); await tidyUp(s); await goOn(s) }
/** How long until the next look, going by what is expected to change. */
function due(r: Saved): number {
  const b = r.brand
  if (!r.lookedAt || r.asking) return 0
  if ((r.practice && (!r.way || r.practice.clean)) || (r.agreed && !r.agreed.done && r.brand && approved(r) && !r.campaign)) return SOON
  if (b?.status === 'PENDING' && Date.now() - b.since < 15 * MINUTE) return SOON
  if (running(r) && !r.later.length) return 6 * 60 * MINUTE
  return r.startedAt || b || r.campaign ? 30 * MINUTE : 6 * 60 * MINUTE
}
export async function tick() {
  const s = getState(), r = load()
  if (!s || !duty.mine() || (!r.startedAt && !r.lookedAt) || Date.now() < restUntil || Date.now() - (r.lookedAt ?? 0) < due(r)) return
  await quietly(s)
}
/** The first time the page opens, what is there already is found without a click. */
export function firstLook() {
  const s = getState(), r = load()
  if (s && duty.mine() && !r.lookedAt && Date.now() >= restUntil) void quietly(s)
}
export function startRegistration() {
  void every(MINUTE, 'registration', tick, { quiet: true })()
  onAgreed((contactId, phone) => void confirmAgreement(contactId, phone))
  // That file reaches into every connection, and every text comes through this one. Loaded up here, they would wait for each other.
  void import('./connection-tests.ts').then(({ moreChecks }) => moreChecks.set('phone', () => [{ title: 'Registering to text US phones', alone: true, run: async () => {
    const v = await lookNow()
    if (v.campaign.stage === 'approved') return 'Approved. Carriers let your texts through'
    if (v.sent.business) return { state: 'note', text: `Your business: ${v.business.says}. Your campaign: ${v.campaign.says}`, fix: { label: 'See how it stands', url: PAGE } }
    return v.way.kind === 'automatic' ? 'Twilio took a free practice registration, so the CRM can send yours' : { state: 'note', text: v.way.says, fix: { label: 'Open registration', url: PAGE } }
  } }]))
}
export const resetRegistration = () => { askedAt = 0; restUntil = 0; failures = 0 }
