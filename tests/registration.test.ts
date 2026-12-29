import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { activities, db, messages, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { getSetting, removeSetting, setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import { stopAll } from '../server/lib/ticker.ts'
import { timing as cloudTiming } from '../server/providers/cloud-setup.ts'
import { changeState, getState, timing, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { pace } from '../server/providers/twilio-a2p.ts'
import { syncNow } from '../server/providers/twilio-sync.ts'
import type { WebReply } from '../server/providers/web.ts'
import { heldBack, noteConsent } from '../server/services/consent.ts'
import { checkMany } from '../server/services/contact-bulk.ts'
import { createContact, eraseContacts } from '../server/services/contacts.ts'
import { deliverDue, receiveMessage, sendMessage } from '../server/services/messages.ts'
import { runAs } from '../server/lib/bus.ts'
import { inside, keeper } from '../server/lib/inside.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { workflowsSettled } from '../server/workflows/engine.ts'
import { enroll } from './enroll.ts'
import { runWithLogs } from '../server/workflows/runs.ts'
import { createWorkflow, publish } from '../server/workflows/store.ts'
import * as reg from '../server/services/registration.ts'
import { splitAddress } from '../server/services/registration-texts.ts'
import { optInFacts, saveWidget, takeWidget, widgetPreview } from '../server/services/widget.ts'
import { BUSINESS_TYPES, EMPTY_FORM, FEES, INDUSTRIES, KNOWN_CODES, nextStep, priceOf, problemsIn, reasonFor, showTaxId, SOLE_INDUSTRIES, STEPS, taxIdProblem, type RegistrationForm, type RegistrationView, outcome } from '../shared/registration.ts'
import { readLetter } from '../web/src/features/settings/registration/irs-letter.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'

/** Websites that only exist here. The part that takes pages apart is the real one. */
const web = vi.hoisted(() => ({ pages: new Map<string, { status?: number; type?: string; body: string }>() }))
vi.mock('../server/providers/web.ts', async original => {
  const real = await original<typeof import('../server/providers/web.ts')>()
  return { ...real, getWeb: async (address: string | URL): Promise<WebReply> => {
    const url = real.webAddress(String(address)), found = web.pages.get(url.href)
    return { status: found?.status ?? (found ? 200 : 404), url, type: found?.type ?? 'text/html; charset=utf-8', headers: {}, body: Buffer.from(found?.body ?? '') }
  } }
})

const deleteContact = (id: string) => eraseContacts([id])
let fake: Awaited<ReturnType<typeof startFakeTwilio>>
const PAGE = 'https://chat.northwind.example', SITE = 'https://northwind.example', TAX_ID = '12-3456789'
const LOCAL = '+14155550101', SECOND = '+14155550102', US = '+13125550147', CANADIAN = '+16045550123'
const call = async (method: string, path = '', body?: unknown) => { const res = await app.request(`http://localhost:4747/api/phone/registration${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }); return { status: res.status, ...(await res.json() as RegistrationView & { error?: string; code?: string; data?: any }) } }
const phone = async (method: string, path: string, body?: unknown) => (await app.request(`http://localhost:4747/api/phone${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' })).json() as any
const paid = () => fake.charged.map(c => `${c.what} ${c.cents}`)
const news = () => db.select().from(notifications).all().map(n => n.title)
const asked = (re: RegExp) => fake.requests.filter(r => re.test(`${r.method} ${r.path}`))
const code = async (job: Promise<unknown>) => job.then(() => null, (err: { code?: string }) => err.code)

/** A website with everything on it, the public page with the form, and both policies. */
function online() {
  const s = `<script src="${PAGE}/w.js" async></script>`
  web.pages.set(`${SITE}/`, { body: `<html><head><title>Northwind Studio LLC</title></head><body><h1>Northwind Studio LLC</h1><p>${'We design and build kitchens in Austin and the towns around it. '.repeat(8)}</p><p>Northwind is run by Robin Park. Call (512) 555-0100 or write to hello@northwind.example, 12 Main St, Austin</p><a href="${PAGE}/privacy">Privacy policy</a> <a href="${PAGE}/terms">Terms</a>${s}</body></html>` })
  for (const show of ['join', 'privacy', 'terms'] as const) web.pages.set(`${PAGE}/${show}`, { body: widgetPreview(show, false, 'n') })
}
const ABOUT: Partial<RegistrationForm> = {
  country: 'US', hasTaxId: 'yes', taxIdSeen: true, legalName: 'Northwind Studio LLC', tradeName: 'Northwind', businessType: 'Limited Liability Corporation', industry: 'CONSTRUCTION', idType: 'EIN', email: 'hello@northwind.example',
  addressCountry: 'US', street: '12 Main St', suite: 'Suite 4', city: 'Austin', state: 'TX', postal: '78701', firstName: 'Robin', lastName: 'Park', personEmail: 'robin@northwind.example', personPhone: '+15125550100', position: 'CEO', title: 'Owner',
  volume: 'low', setup: 'chat', about: 'both', service: 'kitchen remodeling', website: SITE, onlyForm: true, ticks: ['no_affiliates'],
}
const SOLE: Partial<RegistrationForm> = { ...ABOUT, hasTaxId: 'no', soleName: 'Robin Park', soleIndustry: 'CONSTRUCTION', mobile: '+15125550188', tradeName: '' }
/** Filled in, verified, rehearsed and checked. Only the priced click is missing. */
async function ready(form: Partial<RegistrationForm> = ABOUT) {
  await call('PATCH', '', form)
  online()
  const v = await call('POST', '/check')
  expect(v.checks!.list.filter(c => c.state === 'fix')).toEqual([])
  return v
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
/** Without a tax ID the rehearsal waits, because Twilio looks at the person and the address first. */
const readySole = async () => { await ready(SOLE); await minute(); return call('GET') }
/** What the clock does by itself. */
const minute = async (n = 1) => { for (let i = 0; i < n; i++) { later(61_000); await reg.tick() } }

/** Everything that is not on this computer. Nothing may try. */
const outside: string[] = []
beforeAll(async () => {
  const real = globalThis.fetch
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => { const url = new URL(input instanceof Request ? input.url : String(input)); if (url.hostname === '127.0.0.1') return real(input, init); outside.push(url.host); return Promise.reject(new TypeError('blocked')) })
  seed()
  fake = await startFakeTwilio()
  useFakeTwilio(fake.url)
  // The public page is only an address here.
  Object.assign(cloudTiming, { push: 2_000_000_000 })
  Object.assign(timing, { lookups: [1, 1], retry: 1, buildPoll: 1 }); Object.assign(pace, { between: 0, settle: 0 }); Object.assign(reg.waits, { look: 1, test: 200 })
  reg.startRegistration()
})
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T15:00:00Z') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  web.pages.clear()
  for (const key of ['registration', 'phone', 'phone_texting', 'phone_sync', 'widget_check', 'widget']) removeSetting(key)
  db.delete(notifications).run()
  Object.assign(fake, { requests: [], numbers: [], messages: [], messaging: [], profiles: [], products: [], brands: [], charged: [], trouble: [], canEdit: false, practice: 'APPROVED', registered: false, ends: 'delivered', tollFree: [] })
  reg.resetRegistration()
  setAccount({ businessName: 'Northwind Studio LLC', ownerName: 'Robin Park', ownerEmail: 'hello@northwind.example', ownerPhone: '(512) 555-0100', address: '12 Main St, Suite 4, Austin, TX 78701', website: 'northwind.example', timezone: 'America/Chicago' })
  setSetting('practice_mode', false)
  setSecret('cloud', { url: PAGE, liveAt: 1, accountId: 'a', databaseId: 'd', scriptName: 's', token: 't', syncKey: 'k' })
  saveWidget({ on: true })
  fake.addNumber(LOCAL); fake.addNumber(SECOND)
  await phone('POST', '/connect', { accountSid: SID, authToken: TOKEN })
  await phone('POST', '/use', { sid: fake.numbers[0].sid })
})
afterEach(() => { vi.useRealTimers() })
afterAll(async () => { expect(outside).toEqual([]); stopAll(); await fake.close() })

describe('filling it in', () => {
  it('starts with what the CRM knows, and waits for the two questions', async () => {
    const v = await call('GET')
    expect(v.form).toMatchObject({ legalName: 'Northwind Studio LLC', email: 'hello@northwind.example', street: '12 Main St', suite: 'Suite 4', city: 'Austin', state: 'TX', postal: '78701', addressCountry: 'US', firstName: 'Robin', lastName: 'Park', personPhone: '+15125550100', website: 'https://northwind.example' })
    expect(v.started).toBe(false)
    expect(Object.keys(problemsIn(v.form, 'start'))).toEqual(['country', 'hasTaxId'])
    expect(problemsIn({ ...v.form, country: 'other', hasTaxId: 'no' }, 'start').hasTaxId).toMatch(/can't text the US/)
  })
  it('goes on at the first step that waits for the owner', async () => {
    const at = async () => nextStep(await call('GET'))
    expect(await at()).toBe('start')
    const { street, suite, city, state, postal, addressCountry, position, title, ...rest } = ABOUT
    await call('PATCH', '', rest)
    // An address was found, but nobody has confirmed that it is the one the tax office has.
    expect((await call('GET')).form.street).toBe('12 Main St')
    expect(await at()).toBe('address')
    await call('PATCH', '', { street, suite, city, state, postal, addressCountry })
    expect(await at()).toBe('person')
    // Twilio comes next and is not skipped. While it checks, the rest goes on.
    await call('PATCH', '', { position, title, service: '' })
    expect(await at()).toBe('verify')
    fake.addProfile('in-review')
    await call('POST', '/look')
    expect(await at()).toBe('texts')
  })
  it('checks and sends the website that was typed in, not the one of the account', async () => {
    await call('PATCH', '', { ...ABOUT, website: 'https://northwindkitchens.example' })
    expect((await call('GET')).texts.website).toBe('https://northwindkitchens.example')
  })
  it('shows what went out, whatever is typed in later', async () => {
    fake.addProfile()
    await ready()
    expect((await call('GET')).registered).toBeNull()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('APPROVED'); await minute(); fake.decideCampaign('VERIFIED'); await minute(31)
    await call('PATCH', '', { service: 'something else' })
    expect((await call('GET')).registered!.description).toContain('kitchen remodeling')
  })
  it('splits addresses it can read and leaves the rest alone', () => {
    expect(splitAddress('1 Main St\nToronto, ON M5V 2T6\nCanada')).toEqual({ street: '1 Main St', suite: '', city: 'Toronto', state: 'ON', postal: 'M5V 2T6', addressCountry: 'CA' })
    expect(splitAddress('Musterweg 1, 10115 Berlin')).toEqual({})
  })
  it('knows a tax ID from a Social Security number, only in the browser', () => {
    expect(taxIdProblem('EIN', '123-45-6789')).toMatch(/Social Security/)
    expect(taxIdProblem('EIN', '123456789')).toBeNull()
    expect(showTaxId('EIN', '123456789')).toBe('12-3456789')
    expect(taxIdProblem('CBN', '123456789RT0001')).toMatch(/first 9 digits/)
    expect(taxIdProblem('EIN', '12-34')).toMatch(/9 digits/)
  })
  it('refuses what carriers refuse', () => {
    const f = { ...EMPTY_FORM, ...ABOUT }
    expect(STEPS.filter(s => s.key !== 'verify' && s.key !== 'review').flatMap(s => Object.keys(problemsIn(f as RegistrationForm, s.key)))).toEqual([])
    expect(problemsIn({ ...f, street: 'P.O. Box 12' }, 'address').street).toMatch(/P.O. box/)
    expect(problemsIn({ ...f, hasTaxId: 'no', street: 'PO Box 12' }, 'address').street).toBeUndefined()
    expect(problemsIn({ ...f, hasTaxId: 'no', soleName: 'Northwind LLC' }, 'business').soleName).toMatch(/tax ID/)
    expect(problemsIn({ ...f, hasTaxId: 'no', soleName: 'Robin', mobile: '+442079460123' }, 'business').mobile).toMatch(/US or Canada/)
    expect(problemsIn({ ...f, lending: true }, 'texts').about).toMatch(/loans/)
    expect(problemsIn({ ...f, ageGated: true, about: 'info' }, 'texts').ageGated).toMatch(/date of birth/)
    expect(problemsIn({ ...f, setup: 'manual', usecase: 'MARKETING', ways: ['spoken'] }, 'wording').ways).toMatch(/in writing/)
    expect(problemsIn({ ...f, setup: 'manual', privacyUrl: 'http://a.example/p' }, 'wording').privacyUrl).toMatch(/https/)
  })
  it('has the lists and prices of the spec', () => {
    expect([INDUSTRIES.length, SOLE_INDUSTRIES.length, BUSINESS_TYPES.length]).toEqual([33, 23, 5])
    const f = { ...EMPTY_FORM, ...ABOUT } as RegistrationForm
    expect(priceOf(f)).toMatchObject({ once: 1950, monthly: 150, kind: 'LOW_VOLUME' })
    expect(priceOf({ ...f, about: 'offers' })).toMatchObject({ once: 1950, monthly: 1000, kind: 'MARKETING' })
    expect(priceOf({ ...f, volume: 'high' })).toMatchObject({ once: 6100, kind: 'MIXED' })
    expect(priceOf({ ...f, hasTaxId: 'no' })).toMatchObject({ once: 1950, monthly: 200, kind: 'SOLE_PROPRIETOR' })
  })
  it('reads the letter from the IRS in the browser', () => {
    const letter = `DEPARTMENT OF THE TREASURY\nINTERNAL REVENUE SERVICE\nCINCINNATI OH 45999-0023\nDate of this notice: 03-02-2026\nEmployer Identification Number:\n12-3456789\nForm: SS-4\nNumber of this notice: CP 575 A\nNORTHWIND STUDIO LLC\nROBIN PARK SOLE MBR\n12 MAIN ST STE 4\nAUSTIN, TX 78701\nWE ASSIGNED YOU AN EMPLOYER IDENTIFICATION NUMBER`
    expect(readLetter(letter)).toEqual({ taxId: '12-3456789', legalName: 'NORTHWIND STUDIO LLC', street: '12 MAIN ST STE 4', city: 'AUSTIN', state: 'TX', postal: '78701' })
    expect(readLetter('Some other letter')).toBeNull()
  })
  it('writes the same registered name into the chat form', async () => {
    await call('PATCH', '', { legalName: 'Northwind Studio Texas LLC' })
    expect(optInFacts()!.texts.info).toContain('from Northwind Studio Texas LLC')
  })
})

describe('the tax ID', () => {
  it('never reaches the database, the requests or the log', async () => {
    const log: string[] = []
    for (const how of ['log', 'error', 'warn'] as const) vi.spyOn(console, how).mockImplementation((...a) => { log.push(a.join(' ')) })
    fake.addProfile()
    // Somebody sends it anyway, under every name it could have.
    await call('PATCH', '', { ...ABOUT, taxId: TAX_ID, ein: TAX_ID, business_registration_number: TAX_ID })
    online()
    const v = await call('POST', '/look')
    await call('POST', '/check')
    expect(v.twilioBusiness).toMatchObject({ legalName: 'Northwind Studio LLC', person: 'Robin Park', address: expect.stringContaining('12 Main St') })
    // The one in Twilio's profile is dropped as well.
    const everything = JSON.stringify([db.select().from(settings).all(), db.select().from(activities).all(), db.select().from(notifications).all(), getSetting('registration'), await call('GET'), fake.requests.map(r => r.raw + r.path), log])
    for (const secret of [TAX_ID, '123456789', '98-7654321', '987654321']) expect(everything).not.toContain(secret)
  })
})

describe('the 24 checks', () => {
  it('pass for the chat form with a proper website', async () => {
    fake.addProfile()
    const v = await ready()
    expect(v.checks).toMatchObject({ passed: true, current: true })
    expect(v.checks!.list.length).toBeGreaterThanOrEqual(24)
    // The terms are on the public page here, and Twilio likes them better at the address of the website. That stops nobody.
    expect(v.checklist.map(c => c.state)).toEqual(['yes', 'unknown', 'yes', 'yes', 'yes', 'yes'])
    expect(v.checks!.list.find(c => c.key === 'site_policies')).toMatchObject({ state: 'warn', text: expect.stringContaining('not on your website') })
    expect(v.texts).toMatchObject({ kind: 'LOW_VOLUME', links: true, phones: false, privacyUrl: `${PAGE}/privacy`, formUrl: SITE })
    expect(v.texts.description).toContain('Northwind Studio LLC, doing business as Northwind, texts people who asked for kitchen remodeling')
    expect(v.texts.confirmation.length).toBeLessThanOrEqual(320)
    expect(v.texts.flow).toContain(SITE)
  })
  it('stop when the website is down, unfinished or without a name', async () => {
    await ready()
    const fix = async () => (await call('POST', '/check')).checks!.list.filter(c => c.state === 'fix').map(c => c.key)
    web.pages.set(`${SITE}/`, { status: 500, body: '' })
    expect(await fix()).toEqual(expect.arrayContaining(['opens', 'site_words']))
    web.pages.set(`${SITE}/`, { body: '<h1>Coming soon</h1>' })
    expect(await fix()).toContain('opens')
    web.pages.set(`${SITE}/`, { body: `<p>${'Nice kitchens for everyone. '.repeat(20)} (512) 555-0100</p>` })
    const bad = (await call('POST', '/check')).checks!
    expect(bad.passed).toBe(false)
    expect(bad.list.find(c => c.key === 'site_words')).toMatchObject({ state: 'fix', copy: '© 2026 Northwind Studio LLC', place: { step: 'texts', field: 'website' } })
  })
  it('say what is really on the website', async () => {
    await ready()
    const site = async (more: string) => { web.pages.set(`${SITE}/`, { body: `<title>Northwind Studio LLC</title><p>${'We design and build kitchens for families. '.repeat(10)}</p>${more}` }); const v = await call('POST', '/check'); return { of: (key: string) => v.checks!.list.find(c => c.key === key), tick: (key: string) => v.checklist.find(c => c.key === key)!, passed: v.checks!.passed } }
    // Without the chat there is nothing a reviewer could find, and the review is paid for all the same.
    let v = await site('<p>hello@northwind.example</p><form><input type="tel" name="phone"></form>')
    expect(v.passed).toBe(false)
    expect(v.of('chat')).toMatchObject({ state: 'fix', copy: expect.stringContaining('/w.js'), place: { step: 'texts' } })
    expect(v.of('reach')).toMatchObject({ state: 'warn', text: expect.stringContaining('address and phone number were not found') })
    expect(v.tick('contact').state).toBe('unknown')
    expect(v.of('site_policies')).toMatchObject({ state: 'warn', copy: expect.stringContaining(`${PAGE}/privacy`) })
    // The same thing is said in both places.
    expect(v.of('only_form')!.state).toBe('warn')
    expect(v.tick('only_form').state).toBe('unknown')
    // A link to the page with the form is a way there too.
    v = await site(`<p>12 Main St, Austin. (512) 555-0100</p><a href="${PAGE}/join">Get texts from us</a>`)
    expect(v.of('chat')!.state).toBe('ok')
    expect(v.of('reach')!.state).toBe('ok')
    expect(v.passed).toBe(true)
  })
  const MANUAL: Partial<RegistrationForm> = {
    ...ABOUT, setup: 'manual', usecase: 'LOW_VOLUME', ways: ['form'], formUrl: `${SITE}/contact`, privacyUrl: `${SITE}/privacy`, termsUrl: `${SITE}/terms`, links: false, phones: false, ticks: ['names', 'way_shown', 'no_affiliates'],
    description: 'Northwind Studio LLC, doing business as Northwind, texts people who asked for a quote and agreed on our contact page. We send reminders and offers.', samples: ['Northwind: Hi [First name], 10% off countertops until [date]. Reply STOP to opt out.', 'Northwind: Hi [First name], your visit is on [date] at [time]. Reply STOP to opt out.'],
    flow: `People fill in the contact form at ${SITE}/contact. Below it are two empty, optional boxes for texts. Privacy policy: ${SITE}/privacy Terms: ${SITE}/terms`, confirmation: 'Northwind: You are signed up for texts. Message frequency varies. Message and data rates may apply. Reply HELP for help, STOP to opt out.',
  }
  const box = (about: string, more = '') => `<label><input type="checkbox" ${more}> I agree to receive ${about} text messages from Northwind Studio LLC. Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out.</label>`
  const contact = (boxes: string) => { web.pages.set(`${SITE}/contact`, { body: `<h1>Contact Northwind Studio LLC</h1><form><label>Phone <input type="tel" name="phone"></label>${boxes}</form><a href="/privacy">Privacy policy</a> <a href="/terms">Terms</a>` }) }
  const policies = () => {
    web.pages.set(`${SITE}/privacy`, { body: `<h1>Privacy policy of Northwind Studio LLC</h1><p>${'We keep what you tell us safe. '.repeat(12)} We do not share mobile phone numbers or text messaging consent with third parties for marketing.</p>` })
    web.pages.set(`${SITE}/terms`, { body: `<h1>Terms of Northwind Studio LLC</h1><p>${'These terms are between you and us. '.repeat(10)} We send text messages about your project. Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out. Carriers are not liable for delayed messages. See our privacy policy.</p>` })
  }
  const run = async (patch: Partial<RegistrationForm> = {}) => { await call('PATCH', '', { ...MANUAL, ...patch }); return (await call('POST', '/check')).checks!.list.filter(c => c.state === 'fix').map(c => c.key) }
  it('read a form of one\'s own, its boxes and both policies', async () => {
    online(); policies(); contact(box('reminder') + box('marketing'))
    expect(await run()).toEqual([])
    contact(box('reminder', 'checked') + box('marketing'))
    expect(await run()).toEqual(['boxes'])
    contact(box('reminder', 'required') + box('marketing'))
    expect(await run()).toEqual(['boxes'])
    contact(box('reminder'))
    expect(await run()).toEqual(['offers'])
    contact('<label><input type="checkbox"> Yes, send me text messages</label>'.repeat(2))
    expect(await run()).toEqual(['next_to_box'])
    contact('')
    expect(await run()).toEqual(expect.arrayContaining(['boxes', 'next_to_box']))
    web.pages.set(`${SITE}/contact`, { body: '<h1>Contact Northwind Studio LLC</h1><p>Write to us.</p>' })
    expect(await run()).toEqual(expect.arrayContaining(['form', 'boxes', 'policy_links']))
  })
  it('read a form that another service puts on the page', async () => {
    online(); policies()
    const there = 'https://api.leadconnectorhq.com/widget/form/abc', frame = (boxes: string) => { web.pages.set(there, { body: `<form><label>Phone <input type="tel" name="phone"></label>${boxes}</form>` }) }
    web.pages.set(`${SITE}/contact`, { body: `<h1>Contact Northwind Studio LLC</h1><p>Write to us.</p><iframe src="${there}"></iframe><a href="/privacy">Privacy policy</a> <a href="/terms">Terms</a>` })
    frame(box('reminder') + box('marketing'))
    expect(await run()).toEqual([])
    frame(box('reminder', 'checked') + box('marketing'))
    expect(await run()).toEqual(['boxes'])
    // Nobody can read this one, which is no reason to say that there is none.
    web.pages.set(there, { body: '<script src="/form.js"></script>' })
    expect(await run()).toEqual([])
  })
  it('want a second box only when there are offers', async () => {
    online(); policies(); contact(box('reminder'))
    const plain = { volume: 'low' as const, usecase: '', samples: ['Northwind: Hi [First name], we got your question and will answer shortly. Reply STOP to opt out.', 'Northwind: Hi [First name], your visit is on [date] at [time]. Reply STOP to opt out.'], description: 'Northwind Studio LLC, known as Northwind, sends reminders and answers to people who agreed to get them on our contact page.', flow: `People visit ${SITE}/contact, enter their number and tick an empty box: "I agree to receive reminder text messages from Northwind Studio LLC. Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out."`, confirmation: 'Northwind: You are signed up for reminders and answers by text. Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out.' }
    expect(await run(plain)).toEqual([])
    expect(await run({ ...plain, description: `${plain.description} That includes but is not limited to questions about a visit.` })).toEqual([])
    expect(await run({ ...plain, confirmation: plain.confirmation.replace('answers', 'offers') })).toEqual(['offers'])
  })
  it('read what is written', async () => {
    online(); policies(); contact(box('reminder') + box('marketing'))
    const [offer, visit] = MANUAL.samples!
    expect(await run({ description: 'We text people who asked for a quote on our contact page. We send reminders and offers to them.' })).toEqual(['names'])
    expect(await run({ samples: ['Northwind: Hi {{first_name}}, 10% off until [date]. Reply STOP to opt out.', visit] })).toEqual(['blanks'])
    expect(await run({ samples: [offer, offer] })).toEqual(['different'])
    expect(await run({ samples: [offer, 'Hi [First name], your visit is on [date] at [time]. Reply STOP to opt out.'] })).toEqual(['samples'])
    expect(await run({ samples: [offer, 'Northwind: Hi [First name], your visit is on [date] at [time].'] })).toEqual(['samples'])
    expect(await run({ links: true })).toEqual(['ticked'])
    expect(await run({ samples: [`Northwind: 10% off until [date]. Details: https://bit.ly/abc Reply STOP to opt out.`, visit], links: true })).toEqual(['links'])
    expect(await run({ description: `${MANUAL.description} We share leads with our partners.` })).toEqual(['affiliates'])
    expect(await run({ description: `${MANUAL.description} We also sell cannabis.` })).toEqual(['topics'])
    expect(await run({ flow: `${MANUAL.flow} More at ${SITE}/privacy-old` })).toEqual(['one_policy'])
    expect(await run({ description: 'Northwind Studio LLC, Northwind: Wir schreiben Leuten, die ein Angebot haben wollten und auf der Seite zugestimmt haben. Es geht um Termine.' })).toEqual(['english'])
    expect(await run({ description: 'Too short' })).toEqual(expect.arrayContaining(['complete', 'names']))
  })
  it('read the policies', async () => {
    online(); policies(); contact(box('reminder') + box('marketing'))
    web.pages.set(`${SITE}/privacy`, { body: `<h1>Privacy policy of Northwind Studio LLC</h1><p>${'We keep what you tell us safe. '.repeat(12)}</p>` })
    web.pages.set(`${SITE}/terms`, { body: '<h1>Terms</h1>' })
    expect(await run()).toEqual(['privacy', 'terms'])
    web.pages.delete(`${SITE}/privacy`)
    expect((await call('POST', '/check')).checks!.list.find(c => c.key === 'privacy')).toMatchObject({ state: 'fix', place: { step: 'wording', field: 'privacyUrl' } })
  })
})

describe('the rehearsal', () => {
  it('waits for the profile, costs nothing and leaves nothing behind', async () => {
    const v = await ready()
    expect(v).toMatchObject({ profile: { stage: 'none' }, way: { kind: null } })
    expect(fake.brands).toEqual([])
    const p = fake.addProfile('in-review')
    expect(await call('POST', '/look')).toMatchObject({ profile: { stage: 'waiting', says: 'Twilio is checking your business' }, way: { kind: null } })
    p.status = 'twilio-approved'
    later(31 * 60_000)
    await reg.tick()
    expect(await call('GET')).toMatchObject({ profile: { stage: 'approved' }, way: { kind: 'automatic' }, sent: { business: false, campaign: false } })
    expect(news()).toContain('Twilio has verified your business')
    expect(paid()).toEqual([])
    expect(fake.brands).toMatchObject([{ mock: true, skip_automatic_sec_vet: true }])
    expect(fake.messaging).toEqual([])
    expect(fake.products[0].objects).toHaveLength(2)
  })
  it('chooses Twilio\'s site when the practice campaign or business is refused', async () => {
    fake.addProfile()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 20403)
    const v = await ready()
    expect(v.way).toMatchObject({ kind: 'guided', says: expect.stringContaining('ready to copy') })
    expect(await code(reg.sendRegistration(1950))).toBe('guided')
    expect(paid()).toEqual([])
    // Twilio Support switched it on.
    expect(await call('POST', '/rehearse')).toMatchObject({ way: { kind: 'automatic' } })
  })
  it('waits while the practice business is pending, and tries again after a lost connection', async () => {
    fake.addProfile(); fake.practice = 'PENDING'
    expect((await ready()).way).toMatchObject({ kind: null, running: true })
    fake.brands[0].status = 'APPROVED'
    fake.break(/POST \/messaging\/v1\/Services$/, 'drop')
    await minute().catch(() => {})
    expect((await call('GET')).way.kind).toBeNull()
    await minute()
    expect((await call('GET')).way.kind).toBe('automatic')
    expect(fake.brands).toHaveLength(1)
  })
})

describe('sending it for the owner', () => {
  it('makes every call in order after one priced click, and the campaign by itself', async () => {
    fake.addProfile()
    await ready()
    // Handed in with the rehearsal, because Twilio wants that before anything is registered.
    expect(asked(/POST .*TrustProducts\/BU\w+$/)[0].form.get('Status')).toBe('pending-review')
    fake.requests = []
    expect(await code(reg.sendRegistration(2000))).toBe('price_changed')
    expect(paid()).toEqual([])
    const sent = await call('POST', '/send', { price: 1950 })
    expect(sent).toMatchObject({ status: 200, business: { stage: 'waiting', says: 'Being registered' }, campaign: { says: 'Goes out when your business is approved' }, agreed: { once: 1950, monthly: 150 } })
    expect(outcome(sent)).toBe('waiting')
    expect(paid()).toEqual(['business 450'])
    const posts = asked(/^POST /).map(r => r.path.replace(/(BU|IT|MG|BN)\w{10,}/g, '$1'))
    // The rehearsal has used up the first container, and Twilio takes each only once.
    expect(posts).toEqual(['/trusthub/v1/TrustProducts', '/trusthub/v1/EndUsers', '/trusthub/v1/TrustProducts/BU/EntityAssignments', '/trusthub/v1/TrustProducts/BU/EntityAssignments', '/trusthub/v1/TrustProducts/BU/Evaluations', '/trusthub/v1/TrustProducts/BU', '/messaging/v1/a2p/BrandRegistrations'])
    expect(fake.products).toHaveLength(2)
    expect(Object.fromEntries(asked(/POST .*BrandRegistrations$/).at(-1)!.form)).toEqual({ CustomerProfileBundleSid: fake.profiles[0].sid, A2PProfileBundleSid: fake.products[1].sid, BrandType: 'STANDARD', SkipAutomaticSecVet: 'true' })

    fake.requests = []
    fake.decideBrand('APPROVED')
    await minute()
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
    expect(fake.messaging).toMatchObject([{ numbers: [getState()!.lines[0].sid], campaign: 'PENDING', form: { UseInboundWebhookOnNumber: 'true' } }])
    expect(asked(/^POST /).map(r => r.path.split('/').at(-1))).toEqual(['Services', 'PhoneNumbers', 'Usa2p'])
    const f = asked(/POST .*Usa2p$/)[0].form, texts = (await call('GET')).texts
    expect(f.getAll('MessageSamples')).toEqual(texts.samples)
    expect(Object.fromEntries(f)).toMatchObject({ UsAppToPersonUsecase: 'LOW_VOLUME', Description: texts.description, MessageFlow: texts.flow, PrivacyPolicyUrl: `${PAGE}/privacy`, TermsAndConditionsUrl: `${PAGE}/terms`, OptInMessage: texts.confirmation, HasEmbeddedLinks: 'true', HasEmbeddedPhone: 'false', AgeGated: 'false', DirectLending: 'false' })
    expect(news()).toEqual(expect.arrayContaining(['Your business is registered for texting', 'Your campaign is with the reviewers']))
    const half = await call('GET')
    expect([half.business.stage, outcome(half)]).toEqual(['approved', 'waiting'])
    expect(outcome({ ...half, campaign: { ...half.campaign, stage: 'failed' } })).toBe('failed')

    fake.decideCampaign('VERIFIED')
    await minute(31)
    expect(outcome(await call('GET'))).toBe('approved')
    expect(await call('GET')).toMatchObject({ campaign: { stage: 'approved' }, numbers: [{ number: LOCAL, state: 'getting_ready' }] })
    expect(news()).toContain('Your registration is approved')
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('uses the closer look for high volume', async () => {
    fake.addProfile()
    await ready({ ...ABOUT, volume: 'high' })
    await call('POST', '/send', { price: 6100 })
    expect(paid()).toEqual(['business 4600'])
    expect(asked(/POST .*BrandRegistrations$/).at(-1)!.form.has('SkipAutomaticSecVet')).toBe(false)
  })
  it('survives lost answers without paying twice', async () => {
    fake.addProfile()
    await ready()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 'lose')
    expect(await call('POST', '/send', { price: 1950 })).toMatchObject({ business: { stage: 'waiting' }, lost: null })
    fake.decideBrand('APPROVED')
    fake.break(/POST .*Usa2p$/, 'lose')
    await minute(3)
    expect(await call('GET')).toMatchObject({ campaign: { stage: 'waiting', says: 'In review' }, lost: null })
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('asks before it pays again when Twilio knows nothing about it', async () => {
    fake.addProfile()
    await ready()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 'drop')
    expect(await call('POST', '/send', { price: 1950 })).toMatchObject({ lost: 'business', business: { stage: 'none' } })
    await minute(40)
    expect(paid()).toEqual([])
    expect(await code(reg.sendRegistration(1950))).toBe('lost')
    expect(await call('POST', '/ask-again', { price: null })).toMatchObject({ lost: 'business' })
    expect(await call('POST', '/ask-again', { price: 450 })).toMatchObject({ lost: null, business: { stage: 'waiting' } })
    expect(paid()).toEqual(['business 450'])
  })
  it('finds what was sent when the CRM closed in the middle', async () => {
    fake.addProfile()
    await ready()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 'lose')
    fake.break(/GET \/messaging\/v1\/a2p\/BrandRegistrations$/, 'fail', 0)
    await call('POST', '/send', { price: 1950 })
    // As if it had stopped before the answer was written down.
    const saved = getSetting<Record<string, any>>('registration')!
    setSetting('registration', { ...saved, brand: undefined, asking: 'business' })
    await minute()
    expect(await call('GET')).toMatchObject({ business: { stage: 'waiting' }, lost: null })
    setSetting('registration', { ...saved, brand: undefined, asking: 'business' })
    fake.brands = fake.brands.filter(b => b.mock)
    await minute()
    expect(await call('GET')).toMatchObject({ business: { stage: 'none' }, lost: 'business' })
    expect(paid()).toEqual(['business 450'])
  })
  it('does not send twice on a double click, or anything that changed since the check', async () => {
    fake.addProfile()
    await ready()
    const both = await Promise.allSettled([reg.sendRegistration(1950), reg.sendRegistration(1950)])
    expect(both.map(b => b.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(paid()).toEqual(['business 450'])
    removeSetting('registration'); fake.brands = []; fake.charged = []
    await ready()
    await call('PATCH', '', { service: 'bathroom remodeling' })
    expect(await code(reg.sendRegistration(1950))).toBe('check_again')
    expect(paid()).toEqual([])
  })
  it('asks for a new yes when the price changed before the campaign went out', async () => {
    fake.addProfile()
    await ready()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('APPROVED')
    const review = FEES.review
    try { FEES.review = 1600; await minute() } finally { FEES.review = review }
    expect(paid()).toEqual(['business 450'])
    expect(await call('GET')).toMatchObject({ agreed: null, trouble: expect.stringContaining('changed its prices'), price: { once: 1500 } })
    expect(news()).toContain('Your campaign waits for your yes')
    await call('POST', '/send', { price: 1500 })
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('does not send a campaign again by itself when somebody deleted it at Twilio', async () => {
    fake.addProfile()
    await ready()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('APPROVED')
    await minute()
    Object.assign(fake.messaging[0], { campaign: null, record: undefined })
    await minute(70)
    expect(await call('GET')).toMatchObject({ campaign: { stage: 'none' }, agreed: null, price: { once: 1500 } })
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('says so when nothing was charged, and switches to Twilio\'s site when it is not allowed', async () => {
    fake.addProfile()
    await ready()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 30793)
    const no = await call('POST', '/send', { price: 1950 })
    expect(no).toMatchObject({ status: 502, error: expect.stringContaining('nothing was charged') })
    expect(await call('GET')).toMatchObject({ way: { kind: 'guided' }, agreed: null, business: { stage: 'none' } })
  })
})

describe('when some of it is there already', () => {
  const byHand = () => fake.brands.push({ sid: `BN${'7'.repeat(32)}`, status: 'APPROVED', identity_status: 'VERIFIED', brand_type: 'STANDARD', errors: [], mock: false, skip_automatic_sec_vet: true, a2p_profile_bundle_sid: 'BUx', date_created: new Date().toISOString() })
  it('pays only for the campaign', async () => {
    fake.addProfile(); byHand()
    const v = await ready()
    expect(v).toMatchObject({ way: { kind: 'automatic' }, business: { stage: 'approved' }, price: { business: 0, once: 1500 } })
    expect(await call('POST', '/send', { price: 1500 })).toMatchObject({ campaign: { stage: 'waiting', says: 'In review' } })
    expect(paid()).toEqual(['campaign 1500'])
  })
  it('makes nothing at Twilio before the owner has started', async () => {
    fake.addProfile()
    await call('GET')
    await vi.waitFor(async () => expect((await call('GET')).profile.stage).toBe('approved'))
    expect(asked(/^(POST|DELETE) \/(trusthub|messaging)/)).toEqual([])
  })
  it('lets a click wait for the look that is going on', async () => {
    await call('PATCH', '', ABOUT)
    const [, , v] = await Promise.all([reg.tick(), call('POST', '/look'), call('POST', '/look')])
    expect(v.status).toBe(200)
  })
})

describe('sending it on Twilio\'s site', () => {
  it('has everything ready to copy and still follows it', async () => {
    fake.addProfile()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 20403)
    const v = await ready()
    expect(v.copy.profile.rows.map(r => r.label)).toEqual(['Kind of profile', 'First name', 'Last name', 'Email address', 'Phone number', 'Business title', 'Job position', 'Business identity', 'Legal business name', 'Business registration ID type', 'Business registration number', 'Business industry', 'Company type', 'Business website URL', 'Business regions of operation', 'Address country', 'Business address', 'Notification email'])
    expect(v.copy.profile.rows.find(r => r.secret)).toMatchObject({ value: '' })
    expect(v.copy.campaign.rows.find(r => r.label === 'Campaign description')!.value).toBe(v.texts.description)
    // The owner does it there.
    fake.brands.push({ sid: `BN${'7'.repeat(32)}`, status: 'APPROVED', identity_status: 'VERIFIED', brand_type: 'STANDARD', errors: [], mock: false, skip_automatic_sec_vet: true, a2p_profile_bundle_sid: 'BUx', date_created: new Date().toISOString() })
    fake.messaging.push({ sid: `MG${'7'.repeat(32)}`, name: 'By hand', numbers: [fake.numbers[0].sid], campaign: 'FAILED', errors: [{ error_code: 30886, description: 'Too vague' }, { error_code: 39999, description: 'Something new', url: 'https://www.twilio.com/docs/api/errors/39999' }], record: { brand_registration_sid: `BN${'7'.repeat(32)}`, us_app_to_person_usecase: 'LOW_VOLUME', description: 'Texts', message_flow: 'Form', message_samples: ['a', 'b'], mock: false } })
    await minute(31)
    const now = await call('GET')
    expect(now).toMatchObject({ business: { stage: 'approved' }, campaign: { stage: 'failed', says: 'Turned down' } })
    expect(now.campaign.reasons).toMatchObject([{ code: 30886, means: 'The description is too vague', again: 'edit' }, { code: 39999, means: 'Something new', url: 'https://www.twilio.com/docs/api/errors/39999' }])
    expect(paid()).toEqual([])
  })
  it('keeps the chat form when its words were pasted there', async () => {
    fake.addProfile()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 20403)
    const { texts: t } = await ready()
    fake.messaging.push({ sid: `MG${'7'.repeat(32)}`, name: 'By hand', numbers: [], campaign: 'FAILED', errors: [{ error_code: 30913 }], record: { brand_registration_sid: 'BNx', us_app_to_person_usecase: 'LOW_VOLUME', description: `${t.description} `, message_flow: t.flow, message_samples: t.samples, mock: false } })
    expect(await call('POST', '/look')).toMatchObject({ form: { setup: 'chat' }, campaign: { stage: 'failed', reasons: [{ fix: expect.stringContaining('another form') }] } })
  })
  it('finds a registration that was there before the CRM', async () => {
    fake.registered = true
    expect((await call('GET')).started).toBe(false)
    await vi.waitFor(async () => expect(await call('GET')).toMatchObject({ started: true, campaign: { stage: 'approved' } }))
    expect(news()).toEqual([])
  })
})

describe('without a tax ID', () => {
  it('registers one number after a YES from the mobile', async () => {
    fake.addProfile()
    const v = await readySole()
    expect(v.way.kind).toBe('automatic')
    expect(fake.brands).toMatchObject([{ mock: true, brand_type: 'SOLE_PROPRIETOR' }])
    expect(asked(/POST .*Usa2p$/)).toEqual([])
    expect([...fake.parts.values()].find(p => p.type === 'sole_proprietor_information')!.attributes).toEqual({ brand_name: 'Robin Park', mobile_phone_number: '+15125550188', vertical: 'CONSTRUCTION' })
    await phone('POST', '/use', { sid: fake.numbers[1].sid })
    await call('POST', '/send', { price: 1950 })
    expect(asked(/POST .*BrandRegistrations$/).at(-1)!.form.get('BrandType')).toBe('SOLE_PROPRIETOR')
    fake.decideBrand('APPROVED', [], 'UNVERIFIED')
    await minute()
    expect(await call('GET')).toMatchObject({ business: { stage: 'reply', says: 'Reply YES to the text on your mobile' } })
    expect(paid()).toEqual(['business 450'])
    await call('POST', '/business/text')
    expect(asked(/SmsOtp$/)).toHaveLength(1)
    fake.decideBrand('APPROVED')
    await minute(31)
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
    expect(fake.messaging[0].numbers).toEqual([fake.numbers[0].sid])
    fake.decideCampaign('VERIFIED')
    await minute(31)
    const second = fake.numbers[1].sid
    expect(await call('POST', `/numbers/${second}`, {})).toMatchObject({ status: 409, code: 'only_one' })
    await call('POST', `/numbers/${second}`, { swap: true })
    expect(fake.messaging[0].numbers).toEqual([second])
  })
  it('leaves the registration of another workspace on the same account alone', async () => {
    fake.addProfile()
    await readySole()
    await phone('POST', '/use', { sid: fake.numbers[1].sid })
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('APPROVED')
    await minute(31)
    fake.decideCampaign('VERIFIED')
    await minute(31)
    const [first, second] = fake.numbers.map(n => n.sid), registration = reg.madeForTexts(), saved = getSetting('registration'), ids = keeper.ids
    expect([registration.length, fake.messaging[0].numbers]).toEqual([2, [first]])
    let shut = true
    keeper.ids = () => ['bbbbbbbb']
    inside.reach = async () => (shut ? Response.json({ code: 'workspace_shut' }, { status: 503 }) : Response.json({ voice: null, mail: [], sites: [], registration }))
    try {
      removeSetting('registration')
      await minute(31)
      expect(reg.madeForTexts()).toEqual([])
      shut = false
      await minute(31)
      expect([reg.madeForTexts(), (await call('GET')).business.stage]).toEqual([[], 'none'])
      expect((await call('POST', `/numbers/${second}`, { swap: true })).status).toBe(409)
      setSetting('registration', { ...saved as object, campaign: { ...(saved as { campaign: object }).campaign, service: 'MG_own' }, service: 'MG_own', members: [], elsewhere: { [first]: 'Northwind texts' } })
      expect(await call('POST', `/numbers/${first}`, { move: true })).toMatchObject({ status: 409, code: 'taken' })
      expect(fake.messaging[0].numbers).toEqual([first])
    } finally { keeper.ids = ids; inside.reach = null }
  })
  it('can have the text sent again after nobody answered it in time', async () => {
    fake.addProfile()
    await readySole()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('APPROVED', [], 'UNVERIFIED')
    await minute()
    expect((await call('GET')).business.next).toMatch(/You have 24 hours/)
    later(25 * 3_600_000)
    expect((await call('GET')).business.next).toMatch(/24 hours for it are over/)
    await call('POST', '/business/text')
    expect((await call('GET')).business.next).toMatch(/You have 24 hours/)
    // Twilio can also call it a refusal.
    fake.decideBrand('FAILED', [{ error_code: 30752 }])
    await minute(31)
    expect(await call('GET')).toMatchObject({ business: { stage: 'failed', reasons: [{ code: 30752 }] } })
    expect((await call('POST', '/business/text')).status).toBe(200)
    expect(asked(/SmsOtp$/)).toHaveLength(2)
    expect(paid()).toEqual(['business 450'])
  })
  it('is registered under the name that stands next to the box, also when it was only filled in for them', async () => {
    setAccount({ businessName: '', ownerName: 'Maya Chen', website: '' })
    removeSetting('widget')
    await call('PATCH', '', { country: 'US', hasTaxId: 'no' })
    // What Continue sends.
    await call('PATCH', '', { soleName: (await call('GET')).form.soleName })
    saveWidget({ on: true })
    expect(optInFacts()!.texts.info).toContain('text messages from Maya Chen,')
    setAccount({ businessName: 'Northwind Studio LLC' })
  })
  it('may use the page of the CRM as a website, and is told that a real one is better', async () => {
    await call('PATCH', '', { ...SOLE, website: `${PAGE}/join` })
    online()
    const v = await call('POST', '/check')
    expect(v.texts.website).toBe(`${PAGE}/join`)
    expect(v.checks!.list.find(c => c.key === 'chat')!.state).toBe('ok')
    expect(v.checks!.list.find(c => c.key === 'real_site')).toMatchObject({ state: 'warn', text: expect.stringContaining('real one') })
  })
  it('goes to Twilio\'s site when it is not switched on', async () => {
    fake.addProfile()
    fake.break(/POST \/messaging\/v1\/a2p\/BrandRegistrations$/, 30734)
    const v = await readySole()
    expect(v.way.kind).toBe('guided')
    expect(v.copy.business.rows.map(r => r.label)).toContain('Mobile phone number')
  })
})

describe('turned down', () => {
  const failed = async (codes: number[]) => { fake.addProfile(); await ready(); await call('POST', '/send', { price: 1950 }); fake.decideBrand('APPROVED'); await minute(); fake.decideCampaign('FAILED', codes); await minute(31); return call('GET') }
  it('explains every published code, with a place to fix it', () => {
    for (const code of [18601, 18602, 18603, 18604, 18606, 30701, 30703, 30734, 30750, 30752, 30793, 30795, 30796, 30799, 30880, 30882, 30883, 30886, 30887, 30888, 30889, 30891, 30892, 30893, 30894, 30895, 30896, 30897, 30898, 30900, 30903, 30907, 30908, 30909, 30913, 30915, 30918, 30923, 30924, 30925, 30927, 30932, 30933, 30934, 30940, 30945, 30951, 30958, 30961, 30964, 30966, 30967, 30971, 30973, 30977, 30981, 30984, 30986, 30988, 30991]) {
      const r = reasonFor({ code })
      expect(r.means, String(code)).not.toBe('Twilio gave no reason')
      expect(r.fix && r.place, String(code)).toBeTruthy()
    }
    expect(new Set(KNOWN_CODES).size).toBe(KNOWN_CODES.length)
    expect(reasonFor({ code: 30988 }, 'chat').place).toEqual({ step: 'texts', field: undefined })
    // Whoever uses the chat form is never sent to change its fixed words.
    expect(reasonFor({ code: 30913 }, 'chat').fix).toMatch(/another form/)
    expect(reasonFor({ code: 40404, said: 'New one', fields: ['MESSAGE_FLOW'] })).toMatchObject({ means: 'New one', place: { step: 'wording', field: 'flow' } })
  })
  it('sends the business again for free, three times', async () => {
    fake.addProfile()
    await ready()
    await call('POST', '/send', { price: 1950 })
    for (let left = 3; left > 0; left--) {
      fake.decideBrand('FAILED', [{ error_code: 30795, description: 'Tax ID data mismatch' }])
      await minute(2)
      const v = await call('GET')
      expect(v.business).toMatchObject({ stage: 'failed', triesLeft: left, reasons: [{ code: 30795, place: { url: expect.stringContaining('compliance-profiles/primary') } }] })
      expect(await call('POST', '/business/again')).toMatchObject({ status: 200, business: { stage: 'waiting', triesLeft: left - 1 } })
    }
    fake.decideBrand('FAILED', [{ error_code: 30795 }])
    await minute(2)
    expect(await call('POST', '/business/again')).toMatchObject({ status: 409, error: expect.stringContaining('Twilio Support') })
    expect(paid()).toEqual(['business 450'])
  })
  it('sends the campaign with the name the business was corrected to, not with the one that was turned down', async () => {
    const profile = fake.addProfile()
    await ready()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('FAILED', [{ error_code: 30795 }])
    await minute(2)
    fake.parts.get(profile.objects[0])!.attributes.business_name = 'Northwind Kitchens LLC'
    profile.status = 'in-review'; await call('POST', '/look')
    profile.status = 'twilio-approved'; await call('POST', '/look')
    await call('POST', '/business/again')
    expect((await call('GET')).registered!.description).toMatch(/^Northwind Kitchens LLC,/)
    fake.decideBrand('APPROVED')
    await minute(2)
    const sent = asked(/POST .*Usa2p$/).at(-1)!.form
    expect(sent.get('Description')).toMatch(/^Northwind Kitchens LLC,/)
    expect(sent.get('MessageFlow')).toContain('Northwind Kitchens LLC')
    expect(sent.get('MessageFlow')).not.toContain('Northwind Studio LLC')
  })
  it('waits with texts of one\'s own that still have the old name', async () => {
    const profile = fake.addProfile(), texts = { description: 'Northwind Studio LLC, doing business as Northwind, texts people who asked for a quote and agreed on our website. We send reminders and offers.' }
    await ready()
    await call('POST', '/send', { price: 1950 })
    // As if it had gone out the manual way.
    const saved = getSetting<any>('registration')
    setSetting('registration', { ...saved, form: { ...saved.form, setup: 'manual', ...texts }, sent: { ...saved.sent, ...texts } })
    fake.parts.get(profile.objects[0])!.attributes.business_name = 'Northwind Kitchens LLC'
    profile.status = 'in-review'; await call('POST', '/look')
    profile.status = 'twilio-approved'; fake.decideBrand('APPROVED')
    await minute(2)
    expect(paid()).toEqual(['business 450'])
    expect(await call('GET')).toMatchObject({ agreed: null, trouble: expect.stringContaining('Northwind Kitchens LLC') })
    expect(news()).toContain('Your campaign waits for you')
  })
  it('does not sell the same wrong kind of campaign twice', async () => {
    await failed([30900])
    await call('POST', '/check')
    expect(await call('POST', '/campaign/new', { price: 1500 })).toMatchObject({ status: 409, code: 'kind', error: expect.stringContaining('wrong kind') })
    expect(fake.messaging[0].campaign).toBe('FAILED')
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('sends the campaign again for free where Twilio allows it', async () => {
    const v = await failed([30886, 30913])
    expect(v.campaign.reasons).toHaveLength(2)
    expect(news()).toContain('Your registration was turned down')
    fake.canEdit = true
    await call('PATCH', '', { service: 'kitchen and bathroom remodeling' })
    expect(await call('POST', '/campaign/again')).toMatchObject({ code: 'check_again' })
    await call('POST', '/check')
    expect(await call('POST', '/campaign/again')).toMatchObject({ campaign: { stage: 'waiting', canEdit: true } })
    expect(Object.fromEntries(asked(/POST .*Usa2p\/QE/)[0].form)).toMatchObject({ Description: expect.stringContaining('kitchen and bathroom'), AgeGated: 'false', DirectLending: 'false', PrivacyPolicyUrl: `${PAGE}/privacy` })
    expect(paid()).toEqual(['business 450', 'campaign 1500'])
  })
  it('leads to Twilio\'s site where it does not, and makes a new one only for the price', async () => {
    await failed([30900])
    await call('POST', '/check')
    expect(await call('POST', '/campaign/again')).toMatchObject({ status: 409, code: 'edit_there' })
    expect((await call('GET')).campaign.canEdit).toBe(false)
    expect(await call('POST', '/campaign/new', { price: 0 })).toMatchObject({ code: 'price_changed' })
    expect(fake.messaging[0].campaign).toBe('FAILED')
    // Another kind only goes out with the new one.
    fake.canEdit = true
    await call('PATCH', '', { about: 'info' })
    await call('POST', '/check')
    expect(await call('POST', '/campaign/again')).toMatchObject({ code: 'kind' })
    expect(await call('POST', '/campaign/new', { price: 1500 })).toMatchObject({ campaign: { stage: 'waiting', kind: 'CUSTOMER_CARE' }, agreed: { monthly: 1000 } })
    expect(await call('PATCH', '', { about: 'offers' })).toMatchObject({ status: 409, code: 'kind' })
    expect(paid()).toEqual(['business 450', 'campaign 1500', 'campaign 1500'])
  })
  it('can start over with the other way to register', async () => {
    fake.addProfile()
    await readySole()
    await call('POST', '/send', { price: 1950 })
    fake.decideBrand('FAILED', [{ error_code: 30915 }])
    await minute(2)
    expect(await call('POST', '/start-over')).toMatchObject({ business: { stage: 'none' }, sent: { business: false } })
    await call('PATCH', '', ABOUT)
    await minute(31)
    expect(await call('GET')).toMatchObject({ business: { stage: 'none' }, form: { hasTaxId: 'yes' } })
  })
})

describe('texts from numbers that are not registered', () => {
  const person = (number = US, more = {}) => createContact({ name: 'Maya Chen', phone: number, ...more })
  const text = (contactId: string, more = {}) => sendMessage({ contactId, channel: 'sms', body: `Hello ${crypto.randomUUID()}`, ...more })
  afterEach(() => { for (const m of db.select().from(messages).all()) deleteContact(m.contactId) })
  const left = () => fake.messages.filter(m => m.direction === 'outbound-api')
  const approve = async () => { const s = fake.numbers[0].sid; fake.messaging.push({ sid: `MG${'5'.repeat(32)}`, name: 'Texts', numbers: [s], campaign: 'VERIFIED', record: { mock: false, us_app_to_person_usecase: 'LOW_VOLUME', description: 'd', message_flow: 'f', message_samples: ['a', 'b'], opt_in_message: 'Northwind: You are signed up for texts. Reply STOP to opt out.' } }); await call('POST', '/look') }

  it('are stopped before they leave, by hand and by themselves', async () => {
    const maya = person()
    const no = await app.request('http://localhost:4747/api/messages', { method: 'POST', headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify({ contactId: maya.id, channel: 'sms', body: 'Hello' }) }, { door: 'home' })
    expect(no.status).toBe(409)
    expect(await no.json()).toMatchObject({ code: 'not_registered', error: expect.stringContaining('until your registration is approved'), data: { link: '/settings/phone/registration' } })
    // Planned before, due now.
    expect(await code(text(maya.id, { scheduledAt: Date.now() + 60_000 }))).toBe('not_registered')
    const planned = await text(maya.id, { scheduledAt: Date.now() + 2 * 3_600_000 })
    later(2 * 3_600_000 + 5_000)
    await deliverDue()
    expect(db.select().from(messages).where(eq(messages.id, planned.id)).get()).toMatchObject({ status: 'failed', error: expect.stringContaining('until your registration is approved') })
    noteConsent(maya.id, { how: 'you', phone: US, info: true, marketing: false, note: 'On paper' })
    expect(await code(runAs({ actor: 'workflow', depth: 0 }, () => text(maya.id)))).toBe('not_registered')
    expect(left()).toEqual([])
    deleteContact(maya.id)
  })
  it('are skipped by automations, with the reason', async () => {
    const kim = person('+13125550149')
    noteConsent(kim.id, { how: 'you', phone: kim.phone!, info: true, marketing: false, note: 'On paper' })
    const w = createWorkflow({ name: 'Hello', graph: { triggers: [{ id: 't1', type: 'manual', config: {} }], steps: [{ id: 'send_sms_1', type: 'send_sms', config: { body: 'Hello there' } }] } })
    publish(w.id)
    const run = enroll(w.id, { contactId: kim.id })!
    await workflowsSettled()
    expect(JSON.stringify(runWithLogs(run.id))).toMatch(/Skipped: Carriers block texts/)
    expect(left()).toEqual([])
  })
  it('still reach Canada, and everything goes once it is approved', async () => {
    const ca = person(CANADIAN), us = person()
    expect(await text(ca.id)).toMatchObject({ status: 'sent' })
    expect(await code(text(us.id))).toBe('not_registered')
    await approve()
    expect(await text(us.id)).toMatchObject({ status: 'sent' })
    expect(left()).toHaveLength(2)
    deleteContact(ca.id); deleteContact(us.id)
  })
  it('see an approval at once', async () => {
    const us = person()
    expect(await code(text(us.id))).toBe('not_registered')
    fake.registered = true
    later(61_000)
    expect(await text(us.id)).toMatchObject({ status: 'sent' })
    deleteContact(us.id)
  })
  it('follow another rule for toll-free numbers', async () => {
    const free = fake.addNumber('+18335550142')
    await phone('POST', '/use', { sid: free.sid })
    await phone('PATCH', `/lines/${free.sid}`, { isDefault: true })
    fake.registered = true
    const us = person(), ca = person(CANADIAN)
    for (const p of [us, ca]) await expect(text(p.id)).rejects.toThrow(/toll-free number is verified/)
    fake.tollFree.push({ tollfree_phone_number_sid: free.sid, status: 'TWILIO_APPROVED' })
    later(61_000)
    expect(await text(us.id)).toMatchObject({ status: 'sent', fromAddress: '+18335550142' })
    deleteContact(us.id); deleteContact(ca.id)
  })
  it('show a number as ready after the first one arrived, and take it back on 30035', async () => {
    await approve()
    const state = async () => (await call('GET')).numbers[0].state
    expect(await state()).toBe('getting_ready')
    const us = person()
    const sent = await text(us.id)
    Object.assign(fake.messages.find(m => m.sid === sent.providerId)!, { status: 'delivered' })
    await syncNow()
    expect(await state()).toBe('ready')
    const again = await text(us.id)
    Object.assign(fake.messages.find(m => m.sid === again.providerId)!, { status: 'undelivered', error_code: 30035 })
    await syncNow()
    expect(await state()).toBe('getting_ready')
    expect(db.select().from(messages).where(eq(messages.id, again.id)).get()!.error).toMatch(/still setting this number up/)
    deleteContact(us.id)
  })
  it('can be tried with one text to the own phone', async () => {
    const sid = fake.numbers[0].sid
    expect(await call('POST', `/numbers/${sid}/test`, { phone: US })).toMatchObject({ status: 409, code: 'not_registered' })
    await approve()
    expect(await call('POST', `/numbers/${sid}/test`, { phone: US })).toMatchObject({ ok: true })
    expect((await call('GET')).numbers[0].state).toBe('ready')
    fake.ends = 'error 30034'
    expect(await call('POST', `/numbers/${sid}/test`, { phone: US })).toMatchObject({ ok: false, text: expect.stringContaining('not registered') })
  })
  it('add numbers that are bought later, and move one from another service only after a yes', async () => {
    await approve()
    const [offer] = await phone('GET', '/available?areaCode=415')
    await phone('POST', '/buy', { phoneNumber: offer.phoneNumber, monthly: offer.monthly })
    expect(fake.messaging[0].numbers).toHaveLength(2)
    const second = fake.numbers[1].sid
    await phone('POST', '/use', { sid: second })
    fake.messaging.push({ sid: `MG${'6'.repeat(32)}`, name: 'Old shop', numbers: [second], campaign: null })
    expect(await call('POST', `/numbers/${second}`, {})).toMatchObject({ status: 409, code: 'elsewhere', data: { name: 'Old shop' } })
    expect(fake.messaging[1].numbers).toEqual([second])
    await call('POST', `/numbers/${second}`, { move: true })
    expect(fake.messaging.map(m => m.numbers.length)).toEqual([3, 0])
  })
  it('send the registered confirmation once to whoever ticked a box', async () => {
    await approve()
    const event = { id: crypto.randomUUID(), name: 'Anna Lee', phone: '+13125550160', email: 'anna@client.example', message: 'Hi', page: SITE, own: false, timezone: '', agreed: { info: true, marketing: false, texts: optInFacts()!.texts, links: { privacy: `${PAGE}/privacy`, terms: `${PAGE}/terms` } } }
    takeWidget(event, Date.now())
    await vi.waitFor(() => expect(left()).toHaveLength(1))
    expect(left()[0]).toMatchObject({ to: '+13125550160', body: 'Northwind: You are signed up for texts. Reply STOP to opt out.' })
    takeWidget({ ...event, id: crypto.randomUUID() }, Date.now())
    takeWidget({ ...event, id: crypto.randomUUID(), phone: '+13125550161', email: 'b@client.example', name: 'Bo', agreed: { ...event.agreed, info: false } }, Date.now())
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(left()).toHaveLength(1)
    // Whoever only wants offers is told the same.
    takeWidget({ ...event, id: crypto.randomUUID(), phone: '+13125550162', email: 'c@client.example', name: 'Cy', agreed: { ...event.agreed, info: false, marketing: true } }, Date.now())
    await vi.waitFor(() => expect(left().map(t => t.to).sort()).toEqual(['+13125550160', '+13125550162']))
  })
})

describe('Claude', () => {
  afterEach(() => { saveAiSettings({ mode: null }); useFakeModel(null) })
  it('gets neither the contact person nor the address, and its objections stop a text of one\'s own', async () => {
    const seen: string[] = []
    saveAiSettings({ mode: 'signin', paused: false, problem: null })
    useFakeModel(async r => {
      seen.push(JSON.stringify(r))
      const answer = /You write parts/.test(JSON.stringify(r)) ? { description: 'Northwind Studio LLC texts people who asked for a quote. {{name}}' } : { samples: { ok: true, why: '' }, affiliates: { ok: true, why: '' }, topics: { ok: false, why: 'This is about gambling.' } }
      return { text: '', data: answer, sessionId: null, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, valueUsd: 0 } } as never
    })
    fake.addProfile()
    await call('PATCH', '', { ...ABOUT, setup: 'manual', personPhone: '+15125550123', street: '77 Home Rd', postal: '78799', description: 'Northwind Studio LLC, Northwind, texts people who asked for a quote.' })
    online()
    const v = await call('POST', '/check')
    expect(v.checks!.list.find(c => c.key === 'topics')).toMatchObject({ state: 'fix', text: 'This is about gambling.' })
    expect(await call('POST', '/draft', { fields: ['description'] })).toMatchObject({ description: 'Northwind Studio LLC texts people who asked for a quote. [name]' })
    expect(seen.length).toBeGreaterThan(1)
    for (const secret of ['555-0123', '5125550123', '77 Home Rd', '78799', 'robin@northwind', TAX_ID, '98-7654321']) expect(seen.join(), secret).not.toContain(secret)
  })
})

describe('people nobody asked', () => {
  it('get no automated texts until the owner says where they agreed', async () => {
    fake.registered = true
    const [a, b, c] = [1, 2, 3].map(n => createContact({ name: `Lee ${n}`, phone: `+1312555${String(170 + n).padStart(4, '0')}` }))
    expect(heldBack(a.id)).toMatch(/Nobody has asked Lee yet/)
    expect(await code(runAs({ actor: 'workflow', depth: 0 }, () => sendMessage({ contactId: a.id, channel: 'sms', body: 'Hi' })))).toBe('no_consent')
    // By hand it is the owner's own business.
    expect(await sendMessage({ contactId: a.id, channel: 'sms', body: 'Hi' })).toMatchObject({ status: 'sent' })
    expect(checkMany({ ids: [a.id, b.id, c.id], channel: 'sms', body: 'Hi' })).toMatchObject({ ready: [], notAgreed: 3 })
    receiveMessage({ channel: 'sms', from: c.phone!, body: 'STOP', provider: 'twilio', providerId: 'SMstop' })
    const no = createContact({ name: 'Lee 4', phone: '+13125550174' })
    noteConsent(no.id, { how: 'website', phone: no.phone!, info: false, marketing: false })
    expect(await call('POST', '/consent', { ids: [a.id, b.id, c.id], how: 'short', marketing: false })).toMatchObject({ status: 400 })
    expect(await call('POST', '/consent', { ids: [a.id, b.id, c.id, no.id], how: 'Signed the sheet at the fair on May 3', marketing: false })).toMatchObject({ noted: 2, stopped: 1, declined: 1 })
    expect(heldBack(no.id)).toMatch(/did not agree/)
    deleteContact(no.id)
    expect([a, b, c].map(p => heldBack(p.id) === null)).toEqual([true, true, false])
    expect(db.select().from(activities).where(eq(activities.contactId, a.id)).all().find(x => x.type === 'text_consent')!.meta).toMatchObject({ how: 'you', note: 'Signed the sheet at the fair on May 3' })
    for (const p of [a, b, c]) deleteContact(p.id)
  })
  it('may be answered after they wrote, and practice needs nobody\'s yes', () => {
    const p = createContact({ name: 'Kim Berg', phone: '+13125550180' })
    receiveMessage({ channel: 'sms', from: p.phone!, body: 'Are you open?', provider: 'twilio', providerId: 'SMopen' })
    expect(heldBack(p.id)).toBeNull()
    later(25 * 3_600_000)
    expect(heldBack(p.id)).toMatch(/Nobody has asked/)
    changeState(s => { s.lines = [] })
    expect(heldBack(p.id)).toBeNull()
    deleteContact(p.id)
  })
  it('are safe from all numbers after one STOP', async () => {
    await phone('POST', '/use', { sid: fake.numbers[1].sid })
    fake.registered = true
    const p = createContact({ name: 'Ana Ruiz', phone: '+13125550190' })
    receiveMessage({ channel: 'sms', from: p.phone!, to: LOCAL, body: 'Stop', provider: 'twilio', providerId: 'SMstop2' })
    for (const from of [LOCAL, SECOND]) await expect(sendMessage({ contactId: p.id, channel: 'sms', body: 'Hi', fromNumbers: [from] })).rejects.toThrow(/asked not to get texts/)
    deleteContact(p.id)
  })
})
