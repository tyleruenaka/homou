import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPANIES } from '../shared/models.ts'
import { CONNECTIONS, type ConnectionCard, type ConnectionKey, type ConnectionTest } from '../shared/connections.ts'
import { ClaudeProblem } from '../server/ai/models.ts'
import { saveAiSettings, useFakeModel } from '../server/ai/client.ts'
import { app } from '../server/app.ts'
import { aiRuns, appointments, contacts, conversations, db, emailSends, forgotten, googleEvents, messages, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onChanged } from '../server/lib/bus.ts'
import { saveHome } from '../server/host/work.ts'
import { otherKey } from '../server/lib/keys.ts'
import { formatPhone } from '../server/lib/phone.ts'
import { seal } from '../server/lib/seal.ts'
import { getSetting, removeSetting, setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import * as cloud from '../server/providers/cloud.ts'
import { timing as cloudTiming, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { accountIds, inAccount, MAIN, patchState, pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { checkGoogle, disconnectAccount } from '../server/providers/google-sync.ts'
import { searchReady, searchWeb } from '../server/providers/perplexity.ts'
import { getState, timing as twilioTiming, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { syncNow as syncPhone } from '../server/providers/twilio-sync.ts'
import { TRY } from '../server/services/booking.ts'
import { connectionCards, moreChecks, pace } from '../server/services/connection-tests.ts'
import { createContact, updateContact } from '../server/services/contacts.ts'
import { deleteContacts } from '../server/services/trash.ts'
import { syncIdle, syncNow } from '../server/sync/engine.ts'
import { link } from '../server/sync/state.ts'
import { useFakeSupabase } from '../server/sync/supabase.ts'
import { FakeCloudflare } from './cloud-fake.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'
import { FakeSupabase } from './supabase-fake.ts'

const req = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
const card = async (key: ConnectionKey) => ((await req('GET', '/connections/cards')).body as ConnectionCard[]).find(c => c.key === key)!
/** Clicks "Test it" and waits until it is through. */
async function tryIt(key: ConnectionKey, input: object = {}): Promise<ConnectionTest & { by: (title: RegExp) => ConnectionTest['steps'][number] }> {
  const started = await req('POST', `/connections/${key}/test`, input)
  expect(started, JSON.stringify(started.body)).toMatchObject({ status: 200 })
  for (;;) {
    const { test } = await card(key)
    if (test!.state !== 'running') return { ...test!, by: title => test!.steps.find(s => title.test(s.title))! }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
/** Everything a test must never add to. */
const counted = () => ({ contacts: db.$count(contacts), messages: db.$count(messages), conversations: db.$count(conversations), appointments: db.$count(appointments), sends: db.$count(emailSends), runs: db.$count(aiRuns), told: db.$count(notifications) })
const now = async () => { const c = counted(); return Object.fromEntries(await Promise.all(Object.entries(c).map(async ([k, v]) => [k, await v]))) }

const google = new FakeGoogle(), cloudflare = new FakeCloudflare(), supabase = new FakeSupabase()
let twilio: Awaited<ReturnType<typeof startFakeTwilio>>
beforeAll(async () => {
  seed()
  await Promise.all([google.start(), cloudflare.start(), supabase.start()])
  twilio = await startFakeTwilio()
  pointAtFakeGoogle(google.url, { retryMs: 1, lookupMs: 1, paceMs: 0 })
  useFakeCloudflare(cloudflare.url)
  useFakeSupabase(supabase.url, { lookMs: 1, requestMs: 20_000 })
  useFakeTwilio(twilio.url)
  Object.assign(cloudTiming, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 })
  Object.assign(twilioTiming, { buildPoll: 1, lookups: [1], sendTimeout: 500, retry: 1 })
  Object.assign(pace, { look: 5, mail: 60, phone: 200, page: 200 })
})
afterAll(async () => { google.stop(); cloudflare.stop(); await supabase.stop(); await twilio.close(); useFakeModel(null) })
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); google.calm(); cloudflare.trouble = cloudflare.apiTrouble = null; supabase.trouble = null })

describe('the list', () => {
  it('has all of them, in the order of the topics, and says so when nothing is connected', async () => {
    const { body } = await req('GET', '/connections/cards')
    expect(body.map((c: ConnectionCard) => c.key)).toEqual([...COMPANIES, 'google', 'resend', 'smtp', 'phone', 'bluebox', 'cloud', 'vercel', 'supabase', 'github', 'search'])
    for (const c of body) expect(c).toMatchObject({ state: 'off', problem: null, test: null })
  })
  it('refuses to test what is not connected, or does not exist', async () => {
    for (const key of ['claude', 'supabase', 'google', 'phone', 'bluebox', 'cloud', 'github', 'search']) expect((await req('POST', `/connections/${key}/test`)).body, key).toMatchObject({ code: 'not_connected' })
    expect((await req('POST', '/connections/fax/test')).status).toBe(404)
  })
})

describe('Claude', () => {
  it('asks one real question, and leaves no trace in the numbers', async () => {
    const asked: string[] = []
    useFakeModel(async r => { asked.push(r.model); r.usage.input = 20; r.usage.output = 2; return { text: 'Ready' } })
    saveAiSettings({ mode: 'key', keyHint: 'abcd' })
    const before = await now(), test = await tryIt('claude')
    expect(test).toMatchObject({ state: 'ok', steps: [{ state: 'ok' }, { state: 'ok', text: expect.stringMatching(/^Answered in \d/) }] })
    expect(asked).toEqual(['fast'])
    expect(await now()).toEqual(before)
    expect(await card('claude')).toMatchObject({ state: 'on', detail: 'API key ending in abcd', problem: null })
  })
  it('says what is wrong, in the test and on the card', async () => {
    useFakeModel(async () => { throw new ClaudeProblem('credits', 'Your Anthropic account is out of credits.') })
    expect((await tryIt('claude')).by(/Answering/)).toMatchObject({ state: 'failed', text: 'Your Anthropic account is out of credits.' })
    expect((await card('claude')).problem).toMatchObject({ text: 'Your Anthropic account is out of credits.', quiet: false })
    // Trying again is also what clears it.
    useFakeModel(async () => ({ text: 'Ready' }))
    await tryIt('claude')
    expect((await card('claude')).problem).toBeNull()
  })
  it('leaves what passes by itself to the card, and out of the bar on every screen', async () => {
    const quiet = async (...problem: ConstructorParameters<typeof ClaudeProblem>) => { useFakeModel(async () => { throw new ClaudeProblem(...problem) }); await tryIt('claude'); return (await card('claude')).problem!.quiet }
    expect(await quiet('offline', 'Claude could not be reached.')).toBe(true)
    expect(await quiet('plan_limit', 'You have reached your limit for now.', Date.now() + 60_000)).toBe(true)
    expect(await quiet('plan_limit', 'You have reached your limit for now.', Date.now() + 5 * 3_600_000)).toBe(false)
    useFakeModel(async () => ({ text: 'Ready' })); await tryIt('claude')
  })
  it('stops at the first step while AI is paused, and asks nothing', async () => {
    const ask = vi.fn(async () => ({ text: 'Ready' }))
    useFakeModel(ask)
    saveAiSettings({ paused: true })
    const test = await tryIt('claude')
    expect(test.steps.map(s => s.state)).toEqual(['failed', 'skipped'])
    expect(test.steps[0].text).toMatch(/paused/)
    expect(ask).not.toHaveBeenCalled()
    saveAiSettings({ paused: false })
  })
})

describe('Google', () => {
  beforeAll(async () => { expect(await google.connect(app)).toMatchObject({ state: 'connected' }); await inAccount(MAIN, checkGoogle) })
  it('sends yourself an email, sees it arrive, adds an event and takes both away', async () => {
    const before = await now(), test = await tryIt('google')
    expect(test.steps.map(s => [s.state, s.title])).toEqual([['ok', 'Signing in'], ['ok', 'Sending yourself an email'], ['ok', 'Seeing it arrive'], ['ok', 'Adding an event to your calendar'], ['ok', 'Cleaning up']])
    const [mail] = google.sent()
    expect([google.header(mail.id, 'To'), google.header(mail.id, 'From')]).toEqual([google.email, google.email])
    expect(mail.labelIds).toContain('TRASH')
    const [event] = google.events.values()
    expect(event).toMatchObject({ status: 'cancelled', transparency: 'transparent', visibility: 'private' })
    expect(event.attendees).toBeUndefined()
    expect(google.calls.find(c => c.method === 'POST' && c.path === '/calendar')!.query.get('sendUpdates')).toBe('none')
    // The next look at Google brings nothing of it in.
    await inAccount(MAIN, checkGoogle)
    expect(await now()).toEqual(before)
    expect(db.select().from(googleEvents).all()).toEqual([])
  })
  it('is honest when the email does not show up in the inbox', async () => {
    google.selfLabels = ['UNREAD', 'SENT']
    expect((await tryIt('google'))).toMatchObject({ state: 'note', steps: [{}, {}, { state: 'note', text: expect.stringMatching(/filter in Gmail/) }, {}, { state: 'ok' }] })
    google.selfLabels = ['UNREAD', 'SENT', 'INBOX']
  })
  it('cleans up what it made when a later step fails, and names what is turned off', async () => {
    google.trouble(/^POST \/calendar$/, { status: 403, body: { error: { code: 403, message: 'off', status: 'PERMISSION_DENIED', errors: [{ reason: 'accessNotConfigured' }] } } })
    const test = await tryIt('google')
    expect(test.by(/calendar/)).toMatchObject({ state: 'failed', text: expect.stringMatching(/Calendar is turned off/), fix: { label: 'Turn on Calendar', url: expect.stringContaining('calendar-json.googleapis.com') } })
    expect(test.by(/Cleaning/).state).toBe('ok')
    expect(google.sent().every(m => m.labelIds.includes('TRASH'))).toBe(true)
    inAccount(MAIN, () => patchState({ problem: null }))
  })
  it('says what is left when it cannot clean up', async () => {
    google.trouble(/\/trash$/, { status: 403, body: { error: { code: 403, message: 'no' } } }, 9)
    expect((await tryIt('google')).by(/Cleaning/)).toMatchObject({ state: 'failed', text: expect.stringMatching(/Delete the email "Test from your CRM" from your inbox yourself/) })
    google.calm()
  })
  it('tests the account that was chosen, and shows which one needs a new sign-in', async () => {
    const ann = google.add('ann@acme.test')
    await google.signIn(app, {}, ann)
    const annId = accountIds().find(id => id !== MAIN)!
    expect((await card('google'))).toMatchObject({ detail: `${google.email} and 1 more`, accounts: [{ id: MAIN, name: google.email }, { id: annId, name: 'ann@acme.test' }] })
    const test = await tryIt('google', { account: annId })
    expect(test).toMatchObject({ state: 'ok' })
    // It was only asked for its email, so its calendar is left alone.
    expect(test.steps.map(s => s.title)).not.toContain('Adding an event to your calendar')
    expect(ann.sent()).toHaveLength(1)
    ann.signOut()
    expect((await tryIt('google', { account: annId })).steps[0]).toMatchObject({ state: 'failed', text: expect.stringMatching(/sign in again/), fix: { label: 'Sign in again', account: { id: annId, email: 'ann@acme.test' } } })
    expect((await card('google')).problem).toMatchObject({ text: expect.stringMatching(/^ann@acme.test: Google needs you to sign in again/), fix: { label: 'Sign in again', account: { id: annId, email: 'ann@acme.test' } }, inside: true })
    await disconnectAccount(annId, false)
    expect((await card('google')).problem).toBeNull()
  })
  it('warns before Google signs an unpublished app out', async () => {
    inAccount(MAIN, () => patchState({ endsAt: Date.now() + 86_400_000 }))
    expect((await card('google')).problem).toMatchObject({ text: expect.stringMatching(/Google signs it out on .* not published/), quiet: false })
    inAccount(MAIN, () => patchState({ endsAt: Date.now() + 6 * 86_400_000 }))
    expect((await card('google')).problem!.quiet).toBe(true)
    inAccount(MAIN, () => patchState({ endsAt: null }))
  })
  it('keeps a new address that Google does not know yet out of the bar', async () => {
    vi.stubEnv('CRM_HOST', 'vercel'); setSetting('team_address', 'https://crm.example.com')
    const { problem } = connectionCards().find(c => c.key === 'google')!
    vi.unstubAllEnvs(); removeSetting('team_address')
    expect(problem).toMatchObject({ text: expect.stringMatching(/does not know the new address/), quiet: true })
  })
  it('tells a lost sign-in from Google not answering for a while, and names only the lost one', async () => {
    const ann = google.add('ann@quiet.test')
    await google.signIn(app, {}, ann)
    const annId = accountIds().find(id => id !== MAIN)!, heard: string[] = [], off = onChanged(topics => { heard.push(...topics) })
    inAccount(MAIN, () => patchState({ problem: 'busy' }))
    expect((await card('google')).problem).toMatchObject({ text: expect.stringMatching(/slow down/), quiet: true })
    inAccount(annId, () => patchState({ problem: 'sign_in' }))
    const { problem } = await card('google')
    expect(problem).toMatchObject({ text: expect.stringMatching(/^ann@quiet.test: Google needs you to sign in again/), fix: { label: 'Sign in again', account: { id: annId } } })
    expect(problem!.quiet).toBeFalsy(); expect(problem!.text).not.toMatch(/1 more account/)
    await vi.waitFor(() => expect(heard).toContain('me')); heard.length = 0
    inAccount(MAIN, () => patchState({ problem: null }))
    await vi.waitFor(() => expect(heard).toContain('me')); heard.length = 0
    await disconnectAccount(annId, false)
    await vi.waitFor(() => expect(heard).toContain('me')); off()
  })
})

describe('Supabase', () => {
  let project: Awaited<ReturnType<FakeSupabase['addProject']>>
  const there = (sql: string) => supabase.byHand(project, sql)
  beforeAll(async () => {
    project = await supabase.addProject('My data')
    expect((await req('POST', '/supabase/connect', { token: supabase.addToken(), ref: project.ref })).status).toBe(200)
    await syncIdle()
  }, 60_000)
  it('writes, reads and deletes a record and a file with the real key, and leaves neither', async () => {
    const before = (await there('select key from crm.settings order by key')).map((r: any) => r.key), files = project.objects.size, test = await tryIt('supabase')
    expect(test.steps.map(s => s.state), JSON.stringify(test.steps)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok'])
    expect(test.by(/tables/).text).toMatch(/^All \d\d of them$/)
    expect((await there('select key from crm.settings order by key')).map((r: any) => r.key)).toEqual(before)
    expect(project.objects.size).toBe(files)
    expect(db.select().from(settings).where(eq(settings.key, 'connection_test')).all()).toEqual([])
    // Clicked often, it leaves one line that says it was deleted, and not one more each time.
    await tryIt('supabase')
    expect(await there("select pk from crm._deleted where pk like 'connection_test%'")).toHaveLength(1)
    // And the sync goes on as if nothing had been.
    expect(link()!.apart).toBeUndefined()
  })
  it('names a table that is missing', async () => {
    await there("delete from crm._tables where name = 'tasks'")
    const test = await tryIt('supabase')
    expect(test.by(/tables/)).toMatchObject({ state: 'failed', text: expect.stringMatching(/^Missing: tasks\./) })
    expect(test.by(/record/).state).toBe('skipped')
  })
  it('says that a project is paused, with the page that wakes it up', async () => {
    project.status = 'INACTIVE'
    expect((await tryIt('supabase')).steps[0]).toMatchObject({ state: 'failed', text: expect.stringMatching(/project is paused/), fix: { label: 'Open Supabase', url: expect.stringContaining(project.ref) } })
    expect((await card('supabase')).problem).toMatchObject({ text: expect.stringMatching(/paused/), fix: { label: 'Open Supabase' } })
    expect((await card('supabase')).problem!.quiet).toBeFalsy()
    project.status = 'ACTIVE_HEALTHY'
    await req('POST', '/supabase/sync')
    expect((await card('supabase')).problem).toBeNull()
  })
  it('keeps out of the bar that Supabase is slow for a moment', async () => {
    supabase.trouble = () => 503
    for (let i = 0; i < 3; i++) await syncNow().catch(() => {})
    expect((await card('supabase')).problem).toMatchObject({ text: expect.stringMatching(/does not answer properly/), quiet: true })
    supabase.trouble = null
    await req('POST', '/supabase/sync')
    expect((await card('supabase')).problem).toBeNull()
  })
  afterAll(async () => { await req('POST', '/supabase/disconnect') })
})

describe('the public page', () => {
  const account = cloudflare.addAccount('Test')
  beforeAll(async () => { expect((await req('POST', '/cloud/connect', { token: cloudflare.addToken([account]) })).body).toMatchObject({ connected: true }) })
  const d1 = () => [...account.databases.values()][0].d1.sqlite
  it('counts an open and takes a booking on the real page, then clears both away', async () => {
    const before = await now(), test = await tryIt('cloud')
    expect(test.steps.map(s => s.state), JSON.stringify(test.steps)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok'])
    expect(d1().prepare('select count(*) from events').pluck().get()).toBe(0)
    expect(d1().prepare('select count(*) from bookings').pluck().get()).toBe(0)
    // The test calendar is off the page again, and nobody was booked.
    expect((await cloudflare.visit(`${cloud.cloudUrl()}/b/${TRY.id}`)).status).toBe(404)
    expect(await now()).toEqual(before)
  }, 20_000)
  it('never makes an appointment of a test booking that arrives late', async () => {
    const { takeBooking } = await import('../server/services/booking.ts'), before = await now()
    await takeBooking({ id: crypto.randomUUID(), rev: 1, calendarId: TRY.id, action: 'booked', token: 'x'.repeat(22), startAt: Date.now(), endAt: Date.now() + 1, timezone: 'UTC', name: 'Connection test', email: 'test@example.com', answers: [], title: '' })
    expect(await now()).toEqual(before)
  })
  it('tells a page that is down from a token that is not taken', async () => {
    cloudflare.trouble = () => 500
    const down = await tryIt('cloud')
    expect([down.steps[0].state, down.by(/Your page/)]).toMatchObject(['ok', { state: 'failed', text: 'Your address at Cloudflare answered with error 500.' }])
    cloudflare.trouble = null
    const [token] = [...cloudflare.tokens.keys()].slice(-1), rights = cloudflare.tokens.get(token)!
    cloudflare.tokens.set(token, { ...rights, workers: false })
    expect((await tryIt('cloud')).steps[0]).toMatchObject({ state: 'failed', text: expect.stringMatching(/missing the permission Workers Scripts \(Edit\)/), fix: { label: 'Make a new token', url: expect.stringContaining('dash.cloudflare.com') } })
    cloudflare.tokens.set(token, rights)
  })
  it('brings a refused token up in the bar, and keeps a page that does not answer out of it', async () => {
    cloudflare.trouble = () => 500; await cloud.checkCloud()
    expect((await card('cloud')).problem).toMatchObject({ text: expect.stringMatching(/has a problem right now/), quiet: true })
    cloudflare.trouble = null
    const [[token, rights]] = [...cloudflare.tokens].slice(-1), saved = getSetting<object>('cloud')
    cloudflare.tokens.delete(token); setSecret('cloud', { ...saved, hash: 'an older one' }); await cloud.checkCloud()
    expect((await card('cloud')).problem).toMatchObject({ text: expect.stringMatching(/does not accept the saved token/), quiet: false })
    cloudflare.tokens.set(token, rights); setSecret('cloud', saved); await cloud.checkCloud()
    expect((await card('cloud')).problem).toBeNull()
  })
  it('does not move the page to another account by accident', async () => {
    const other = cloudflare.addAccount('Somebody else'), said = await req('POST', '/cloud/connect', { token: cloudflare.addToken([other]) })
    expect(said).toMatchObject({ status: 409, body: { code: 'which_account', error: expect.stringMatching(/another Cloudflare account\. Your page is in "Test"/), data: [{ id: other.id, name: 'Somebody else' }] } })
    expect(other.workers.size).toBe(0)
  })
  it('says so when opens are not written down', async () => {
    cloudflare.trouble = path => (path.startsWith('/o/') ? 200 : null)
    const test = await tryIt('cloud')
    expect(test.by(/Tracking/)).toMatchObject({ state: 'failed', text: expect.stringMatching(/did not write the open down/) })
    expect(test.by(/Cleaning/).state).toBe('ok')
  })
})

describe('the phone', () => {
  const LINE = '+14155550199', MINE = '+16285550111'
  let number: Record<string, any>
  it('says exactly what is wrong with the two values from Twilio', async () => {
    const said = async (accountSid: string, authToken: string) => (await req('POST', '/phone/connect', { accountSid, authToken })).body.error as string
    expect(await said(SID.slice(0, 20), TOKEN)).toBe('That is only 20 of the 34 characters of the Account SID. Copy all of it.')
    expect(await said(SID, TOKEN.slice(0, 12))).toMatch(/^That is only 12 of the 32 characters of the Auth Token/)
    expect(await said(SID, SID)).toMatch(/Account SID a second time/)
    expect(await said(`SK${'1'.repeat(32)}`, TOKEN)).toMatch(/API key/)
    expect(await said('sbp_0123456789abcdef0123', TOKEN)).toMatch(/^That is a Supabase access token\. The Account SID starts with AC/)
    twilio.break(/Accounts\/AC\w+\.json$/, 20008)
    expect(await said(SID, TOKEN)).toMatch(/test credentials/)
    expect((await card('phone')).state).toBe('off')
  })
  it('takes them the wrong way round too, and waits for a number', async () => {
    number = twilio.addNumber(LINE)
    expect((await req('POST', '/phone/connect', { accountSid: TOKEN, authToken: SID })).status).toBe(200)
    expect(await card('phone')).toMatchObject({ state: 'started', detail: 'Robin Studio. Now it needs a number.', next: { label: 'Get a number', url: '/settings/phone' } })
    expect((await req('POST', '/phone/use', { sid: number.sid, takeOver: true })).body).toMatchObject({ connected: true })
  })
  beforeEach(() => { twilio.requests.length = 0; twilio.balance = '20.50'; twilio.ends = 'delivered' })
  const spent = () => twilio.requests.filter(r => r.method === 'POST' && /\/(Messages|Calls|IncomingPhoneNumbers)\.json$/.test(r.path))
  it('looks at number, script, texts and balance without ringing or texting anyone', async () => {
    const before = await now(), test = await tryIt('phone')
    expect(test.steps.map(s => [s.state, s.text]), JSON.stringify(test.steps)).toMatchObject([['ok', '(415) 555-0199'], ['ok', expect.any(String)], ['ok', expect.any(String)], ['ok', '$20.50 left'], ['note', expect.stringMatching(/start when your registration is approved/)]])
    expect(spent()).toEqual([])
    expect(await now()).toEqual(before)
    expect((await card('phone')).problem).toMatchObject({ text: expect.stringMatching(/^Texts from \(415\) 555-0199 do not get through yet/), quiet: true })
  })
  it('warns when the money runs out', async () => {
    twilio.balance = '1.2'
    expect((await tryIt('phone')).by(/Money/)).toMatchObject({ state: 'note', text: expect.stringMatching(/^\$1\.20 left\. When it is used up/) })
  })
  it('notices that another tool took the calls, and still says the rest', async () => {
    const mine = number.voice_url
    number.voice_url = 'https://other.example/voice'
    const test = await tryIt('phone')
    expect(test.steps[0]).toMatchObject({ state: 'failed', text: 'Calls to (415) 555-0199 go to other.example now.' })
    expect((await card('phone')).problem).toMatchObject({ text: 'Calls to (415) 555-0199 go to other.example now.', quiet: false })
    number.voice_url = mine
    await tryIt('phone')
  })
  it('tells a key that is refused from Twilio not answering', async () => {
    const look = async (times: number) => { for (let i = 0; i < times; i++) await syncPhone().catch(() => {}); return (await card('phone')).problem }
    twilio.break(/Messages\.json/, 'fail', 99)
    expect(await look(3)).toMatchObject({ text: expect.stringMatching(/cannot be reached/), quiet: true })
    twilio.trouble.length = 0
    const keys = [...twilio.keys]; twilio.keys.clear()
    expect(await look(1)).toMatchObject({ text: expect.stringMatching(/no longer accepts the saved key/), quiet: false })
    for (const [sid, secret] of keys) twilio.keys.set(sid, secret)
    await syncPhone()
  })
  it('does not pay for a text that carriers would block, and says where to register', async () => {
    const test = await tryIt('phone', { kind: 'text', phone: MINE })
    expect(test).toMatchObject({ state: 'failed', steps: [{ state: 'failed', text: expect.stringMatching(/^Carriers block texts from \(415\) 555-0199/), fix: { label: 'See your registration', url: expect.stringMatching(/^\/settings\//) } }, { state: 'skipped' }] })
    expect(spent()).toEqual([])
    // Registered from here on.
    twilio.messaging.push({ sid: `MG${'1'.repeat(32)}`, numbers: [number.sid], campaign: 'VERIFIED' })
    expect((await tryIt('phone')).by(/US phones/)).toMatchObject({ state: 'note', text: expect.stringMatching(/^Carriers are setting it up/) })
    expect((await card('phone')).problem).toBeNull()
  })
  it('texts your own phone once, waits until it is there, and keeps it out of every conversation', async () => {
    const before = await now(), test = await tryIt('phone', { kind: 'text', phone: '(628) 555-0111' })
    expect(test, JSON.stringify(test.steps)).toMatchObject({ kind: 'text', state: 'ok', steps: [{ state: 'ok', title: 'Texting (628) 555-0111' }, { state: 'ok', text: 'Delivered to your phone' }] })
    expect(spent()).toHaveLength(1)
    expect(db.select().from(forgotten).all().map(f => f.sid)).toContain(twilio.messages[0].sid)
    // It arrived, so carriers have the number.
    expect((await tryIt('phone')).by(/US phones/)).toMatchObject({ state: 'ok', text: 'Yes, your number is registered' })
    // Even when your own number is a contact here too.
    const me = createContact({ firstName: 'Me', phone: MINE })
    await syncPhone()
    expect(db.select().from(messages).where(eq(messages.contactId, me.id)).all()).toEqual([])
    expect((await now()).messages).toBe(before.messages)
  })
  it('gives the carrier\'s reason when a text is blocked', async () => {
    twilio.ends = 'error 30034'
    setAccount({ ownerPhone: MINE })
    expect((await tryIt('phone', { kind: 'text', phone: MINE })).by(/Arriving/)).toMatchObject({ state: 'failed', text: expect.stringMatching(/not registered for business texting/), fix: { url: '/settings/phone' } })
  })
  it('calls your own phone once Twilio knows you, and tells picked up from not picked up', async () => {
    twilio.ends = 'completed'
    expect(await tryIt('phone', { kind: 'call', phone: MINE })).toMatchObject({ state: 'failed', steps: [{ text: expect.stringMatching(/once it has verified who you are/) }, {}] })
    twilio.addProfile()
    expect(await tryIt('phone', { kind: 'call', phone: MINE })).toMatchObject({ state: 'ok', steps: [{}, { text: 'You picked up and heard it' }] })
    twilio.ends = 'no-answer'
    expect(await tryIt('phone', { kind: 'call', phone: MINE })).toMatchObject({ state: 'note', steps: [{}, { text: 'It rang, but nobody picked up.' }] })
    expect(twilio.placed.at(-1)!.twiml).toMatch(/^<Response><Say>/)
  })
  it('never calls or texts a customer, a number of its own, or somewhere expensive', async () => {
    createContact({ firstName: 'Maya', lastName: 'Chen', phone: '+16285550122' })
    // Somebody you deleted is no less a customer.
    deleteContacts([createContact({ firstName: 'Theo', lastName: 'Lind', phone: '+16285550124' }).id])
    for (const [phone, says] of [['+16285550122', /belongs to Maya Chen\. If/], ['+16285550124', /belongs to Theo Lind, whom you deleted\. If/], [LINE, /number of the CRM itself/], ['+442079460750', /US or Canada/], ['+19005550123', /US or Canada/], ['hello', /Type your own/]] as const)
      for (const kind of ['text', 'call']) expect((await req('POST', '/connections/phone/test', { kind, phone })).body.error).toMatch(says)
    expect(spent()).toEqual([])
  })
  it('takes the contact you made of yourself for your own phone', async () => {
    const mine = '+16285550177', me = createContact({ firstName: 'Robin', lastName: 'Vale', phone: mine }), text = async () => (await req('POST', '/connections/phone/test', { kind: 'text', phone: mine })).body.error
    setAccount({ ownerPhone: '', ownerName: 'Somebody Else', ownerEmail: 'robin@vale.example' })
    expect(await text()).toMatch(/If that is you, enter it as your phone/)
    updateContact(me.id, { email: 'Robin@vale.example' })
    expect(await text()).toBeUndefined()
    await vi.waitFor(async () => expect((await card('phone')).test!.state).not.toBe('running'))
    updateContact(me.id, { email: null }); setAccount({ ownerName: 'robin vale' })
    expect(await text()).toBeUndefined()
    await vi.waitFor(async () => expect((await card('phone')).test!.state).not.toBe('running'))
  })
  it('brings a refused number up in the bar, before one that is not registered yet', async () => {
    await req('POST', '/phone/use', { sid: twilio.addNumber('+14155550198').sid, takeOver: true })
    const lines = getState()!.lines, say = (...states: string[]) => setSetting('phone_texting', Object.fromEntries(lines.map((l, i) => [l.sid, { state: states[i], message: '', link: null }])))
    say('missing', 'missing')
    expect((await card('phone')).problem).toMatchObject({ text: expect.stringMatching(/^Texts from/), quiet: true })
    say('missing', 'refused')
    expect((await card('phone')).problem).toMatchObject({ text: expect.stringContaining(`from ${formatPhone(lines[1].number)} do not`), quiet: false })
  })
  it('has room for the free test registration', async () => {
    moreChecks.set('phone', () => [{ title: 'Test registration', run: async () => 'Twilio took it' }])
    expect((await tryIt('phone')).steps.at(-1)).toMatchObject({ title: 'Test registration', state: 'ok', text: 'Twilio took it' })
    moreChecks.delete('phone')
  })
})

describe('GitHub', () => {
  const KEY = `github_pat_${'1'.repeat(22)}`, real = globalThis.fetch
  let repos: string[] = ['acme/app'], files = 200, answers = 200, asked: string[] = []
  beforeAll(() => { vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const u = new URL(url), json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (u.host !== 'api.github.com') return real(url, init)
    asked.push(`${init.method} ${u.pathname}`)
    if (answers !== 200) return json({ message: 'No' }, answers)
    if (u.pathname === '/user') return json({ login: 'octo' })
    if (u.pathname === '/user/repos') return json(repos.map(full_name => ({ full_name, private: true, description: null, pushed_at: '2026-12-01T00:00:00Z' })))
    if (u.pathname === '/repos/acme/app/contents/') return files === 200 ? json([{ name: 'src', type: 'dir', size: 0 }, { name: '.env', type: 'file', size: 9 }, { name: 'README.md', type: 'file', size: 5 }]) : json({ message: 'Resource not accessible by personal access token' }, files)
    if (u.pathname === '/repos/acme/app/contents/README.md') return new Response('Hello')
    return json({ message: 'Not Found' }, 404)
  }) })
  afterAll(() => { vi.unstubAllGlobals() })
  it('says which permission a token is missing when it is pasted', async () => {
    files = 403
    expect((await req('POST', '/knowledge/github/connect', { mode: 'token', token: KEY })).body.error).toMatch(/Contents \(Read-only\)/)
    expect((await card('github')).state).toBe('off')
    files = 200
  })
  it('reads one ordinary file, and never one that holds secrets', async () => {
    expect((await req('POST', '/knowledge/github/connect', { mode: 'token', token: KEY })).status).toBe(200)
    asked = []
    expect(await tryIt('github')).toMatchObject({ state: 'ok', steps: [{ text: 'Signed in as octo' }, { text: '1 of them' }, { text: 'Read README.md in acme/app' }] })
    expect(asked.every(a => a.startsWith('GET '))).toBe(true)
    expect(asked.join()).not.toContain('.env')
  })
  it('brings a lost sign-in up in the bar, and keeps GitHub not answering out of it', async () => {
    const { body: { id } } = await req('POST', '/knowledge', { kind: 'repo', title: 'Our app', config: { repo: 'acme/app' } })
    for (const [status, text, quiet] of [[401, /no longer accepts this sign-in/, false], [500, /had a problem/, true]] as const) {
      answers = status; await req('POST', `/knowledge/${id}/sync`)
      await vi.waitFor(async () => expect((await card('github')).problem).toMatchObject({ text: expect.stringMatching(text), quiet }), 20_000)
    }
    answers = 200; await req('DELETE', `/knowledge/${id}`)
  })
  it('forgets the last test when it is disconnected', async () => {
    expect((await card('github')).test).not.toBeNull()
    await req('POST', '/knowledge/github/disconnect')
    expect((await card('github'))).toMatchObject({ state: 'off', test: null })
  })
})

describe('Perplexity', () => {
  const KEY = `pplx-example${'1'.repeat(20)}`, NEW = `pplx-example${'2'.repeat(20)}`, real = globalThis.fetch
  const RESULT = { title: 'Acme', url: 'https://acme.example.com', snippet: 'Acme repairs bikes.', date: '2026-10-01', last_updated: '2026-11-02' }
  const no = (status: number, error: object, headers = {}) => () => new Response(JSON.stringify({ error }), { status, headers })
  const fine = () => Response.json({ id: '1', results: [RESULT] }), refused = no(401, { type: 'invalid_api_key', message: 'Invalid API key provided.' }), empty = no(401, { type: 'insufficient_quota', message: 'You exceeded your current quota, add credits.' }), slowDown = no(429, { type: 'request_rate_limit_exceeded', message: 'Request rate limit exceeded' }, { 'retry-after': '0.01' })
  const question = { queries: ['Acme', 'Acme bikes'], kind: 'web' as const, results: 5, words: 100 }
  let answers: (() => Response)[] = [], asked: { url: string; init: RequestInit }[] = []
  const connect = (key: string) => req('POST', '/knowledge/search/connect', { key }), need = async () => (await req('GET', '/connections/needs')).body.search
  beforeAll(() => { vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (new URL(url).host !== 'api.perplexity.ai') return real(url, init)
    asked.push({ url, init })
    return (answers.length > 1 ? answers.shift()! : answers[0])()
  }) })
  beforeEach(() => { answers = [fine]; asked = [] })
  afterAll(() => { vi.unstubAllGlobals() })

  it('sends nothing anywhere that is not a key of Perplexity, or while there is none', async () => {
    expect((await connect('correct horse battery staple')).body.error).toMatch(/not a whole Perplexity key/)
    await expect(searchWeb(question)).rejects.toMatchObject({ code: 'not_connected', data: 'search' })
    expect(asked).toEqual([])
  })
  it('saves a key only once a search worked with it', async () => {
    for (const [answer, status, code, text] of [[refused, 409, 'not_connected', /does not accept your key/], [empty, 402, 'search_credit', /out of credit/], [no(500, {}), 502, 'offline', /had a problem \(500\)/]] as const) {
      answers = [answer]
      expect(await connect(KEY)).toMatchObject({ status, body: { code, error: expect.stringMatching(text) } })
      expect(await card('search')).toMatchObject({ state: 'off', problem: null })
    }
    answers = [fine]; asked = []
    const { status, body } = await connect(` ${KEY} `)
    expect([status, body.find((c: ConnectionCard) => c.key === 'search')]).toMatchObject([200, { state: 'on', detail: 'API key ending in 1111', problem: null }])
    expect(asked).toHaveLength(1)
    expect(JSON.parse(String(asked[0].init.body))).toMatchObject({ search_type: 'fast', max_results: 1 })
    expect(JSON.stringify(body) + JSON.stringify(db.select().from(settings).all())).not.toContain(KEY)
    expect(await need()).toBe('on')
  })
  it('gives what it found, and what that cost', async () => {
    const { date: _, ...undated } = RESULT, { last_updated: __, ...unknown } = undated
    answers = [() => Response.json({ id: '1', results: [RESULT, undated, unknown] })]
    const page = { title: 'Acme', url: 'https://acme.example.com', text: 'Acme repairs bikes.' }
    expect(await searchWeb(question)).toEqual({ usd: 0.005, found: [{ ...page, date: '2026-10-01' }, { ...page, date: '2026-11-02' }, { ...page, date: null }] })
    const [{ url, init }] = asked
    expect([url, init]).toMatchObject(['https://api.perplexity.ai/search', { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${KEY}` } }])
    expect(JSON.parse(String(init.body))).toEqual({ query: ['Acme', 'Acme bikes'], search_type: 'web', max_results: 5, max_tokens_per_page: 140 })
    expect((await searchWeb({ ...question, kind: 'fast' })).usd).toBe(0.001)
    expect((await searchWeb({ ...question, kind: 'people' })).usd).toBe(0.005)
  })
  it('does one quick search when it is tested, and says what that cost', async () => {
    expect(await tryIt('search')).toMatchObject({ state: 'ok', steps: [{ title: 'Searching the web', text: 'Found 1 page. That cost $0.001' }] })
    expect(asked).toHaveLength(1)
  })
  it('asks once more when it was too fast, and no more than that', async () => {
    answers = [slowDown, fine]
    expect((await searchWeb(question)).found).toHaveLength(1)
    answers = [slowDown]; asked = []
    await expect(searchWeb(question)).rejects.toMatchObject({ code: 'ai_busy' })
    expect(asked).toHaveLength(2)
    expect((await card('search')).problem).toBeNull()
  })
  it('says that it is offline without blaming the key, and stops when it is told to', async () => {
    answers = [() => { throw new TypeError('fetch failed') }]
    await expect(searchWeb(question)).rejects.toMatchObject({ code: 'offline', message: expect.stringMatching(/could not be reached/) })
    answers = [no(503, {})]
    await expect(searchWeb(question)).rejects.toMatchObject({ code: 'offline' })
    const stop = new AbortController()
    answers = [() => { stop.abort(); throw stop.signal.reason }]
    await expect(searchWeb(question, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await card('search')).toMatchObject({ state: 'on', problem: null })
  })
  it('says on the card that the credit is used up, until a search works again', async () => {
    for (const answer of [empty, no(402, {}), no(429, { message: 'You exceeded your current quota' })]) {
      answers = [answer]
      await expect(searchWeb(question)).rejects.toMatchObject({ code: 'search_credit' })
      expect((await card('search')).problem).toEqual({ text: 'Your Perplexity account is out of credit for AI search. Add some there, then try again.', inside: true, fix: { label: 'Add credit', url: 'https://console.perplexity.ai/project/billing' } })
      expect(await need()).toBe('on')
      answers = [fine]
      await tryIt('search')
      expect((await card('search')).problem).toBeNull()
    }
  })
  it('counts as missing once the key is refused, until there is a new one', async () => {
    answers = [refused]
    expect((await tryIt('search')).steps[0]).toMatchObject({ state: 'failed', text: expect.stringMatching(/does not accept your key/) })
    expect(await card('search')).toMatchObject({ state: 'on', problem: { text: 'Perplexity does not accept your key for AI search. Make a new one there and paste it.', fix: { label: 'Paste a new key' } } })
    expect([searchReady(), await need()]).toEqual([false, 'off'])
    answers = [fine]
    await connect(NEW)
    expect(await card('search')).toMatchObject({ detail: 'API key ending in 2222', problem: null })
    expect([searchReady(), await need()]).toEqual([true, 'on'])
  })
  it('forgets the key, the problem and the last test when it is disconnected', async () => {
    answers = [refused]; await tryIt('search')
    expect((await req('POST', '/knowledge/search/disconnect')).body.find((c: ConnectionCard) => c.key === 'search')).toMatchObject({ state: 'off', problem: null, test: null })
    expect([getSetting('search_key'), getSetting('search_trouble'), searchReady()]).toEqual([null, null, false])
  })
})

describe('Vercel', () => {
  it('keeps out of the bar that it needs Supabase to host here', async () => {
    saveHome({ vercel: { token: seal('example'), account: 'acme', name: 'Acme' } })
    expect((await card('vercel')).problem).toMatchObject({ text: expect.stringMatching(/Connect Supabase to host here/), quiet: true })
    saveHome({ vercel: null })
  })
})

describe('a pasted key', () => {
  it('is recognized by its shape', () => {
    expect(otherKey(`AC${'0'.repeat(32)}`)).toBe('That is a Twilio Account SID.')
    expect(otherKey(`ghp_${'a'.repeat(36)}`, 'a GitHub token')).toBeNull()
    expect(otherKey('correct horse battery staple')).toBeNull()
  })
  it('is told apart in every field it can be pasted into', async () => {
    const github = `ghp_${'a'.repeat(36)}`, claude = `sk-ant-api03-${'a'.repeat(90)}`
    const said = async (path: string, body: object) => (await req('POST', path, body)).body.error as string
    expect(await said('/cloud/connect', { token: github })).toBe('That is a GitHub token. The one from Cloudflare starts with cfut_.')
    expect(await said('/cloud/connect', { token: `cfk_${'a'.repeat(48)}` })).toMatch(/Global API Key/)
    expect(await said('/cloud/connect', { token: '0123456789abcdef0123456789abcdef01234' })).toMatch(/Global API Key/)
    expect(await said('/cloud/connect', { token: `cfut_${'a'.repeat(30)}` })).toMatch(/only the first part/)
    expect(await said('/supabase/projects', { token: claude })).toBe('That is a Claude API key. The one from Supabase starts with sbp_.')
    expect(await said('/supabase/projects', { token: 'sbp_abc' })).toMatch(/only the first part/)
    expect(await said('/supabase/projects', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.abc' })).toMatch(/key of one project/)
    expect(await said('/ai/connect', { mode: 'key', key: github })).toBe('That is a GitHub token. A Claude API key starts with sk-ant-.')
    expect(await said('/knowledge/github/connect', { mode: 'token', token: claude })).toBe('That is a Claude API key. A GitHub token starts with github_pat_ or ghp_.')
    expect(await said('/knowledge/search/connect', { key: claude })).toBe('That is a Claude API key. A Perplexity key starts with pplx-.')
    expect(await said('/knowledge/search/connect', { key: 'pplx-abc' })).toMatch(/not a whole Perplexity key/)
    expect(await said('/google/app', { pasted: '{"type": "service_account", "project_id": "x"}' })).toMatch(/service account/)
  })
})
