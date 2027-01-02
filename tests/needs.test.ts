import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getTool, parseArgs } from '../server/ai/all-tools.ts'
import { saveAiSettings } from '../server/ai/client.ts'
import { lookAt } from '../server/ai/screen.ts'
import { app } from '../server/app.ts'
import { db, messages } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { onChanged } from '../server/lib/bus.ts'
import { needs, notConnected } from '../server/lib/errors.ts'
import { setAccount } from '../server/lib/settings.ts'
import { connectCloud, disconnectCloud } from '../server/providers/cloud.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { createContact } from '../server/services/contacts.ts'
import { createCalendar, listCalendars, updateCalendar } from '../server/services/calendars.ts'
import { deliverDue, sendMessage } from '../server/services/messages.ts'
import { CARDS } from '../shared/connections.ts'
import { lookUp, NEEDS, needText, SLEEP, USES, type Need, type NeedKey, type NeedStates } from '../shared/needs.ts'
import { asked, askForError, trip } from '../web/src/features/needs/ask'
import { FakeCloudflare } from './cloud-fake.ts'

const req = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }
const states = async () => (await req('GET', '/connections/needs')).body as NeedStates
const cloudflare = new FakeCloudflare()
beforeAll(async () => { seed(); await cloudflare.start(); useFakeCloudflare(cloudflare.url); Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 }) })
afterAll(() => cloudflare.stop())
afterEach(() => { asked.set(null); vi.unstubAllGlobals() })

describe('the words', () => {
  const all = Object.entries(NEEDS) as [NeedKey, Need][]
  it('say everything about each need, without marks or dashes that do not belong there', () => {
    for (const [key, n] of all) {
      for (const text of [n.name, n.why, n.without, n.adds]) expect(text.trim(), key).not.toBe('')
      if (n.to) expect(n.action, key).not.toBe('')
      for (const text of [n.why, n.without, n.adds, n.soon ?? '']) expect(text, key).not.toMatch(/[—–!]/)
    }
    for (const use of Object.values(USES)) expect(NEEDS).toHaveProperty(use.need)
  })
  it('cost and give the same as on the card in Connections', () => {
    expect(NEEDS.search.to).toBe('/settings/connections#search')
    for (const card of CARDS) { const n = (NEEDS as Record<string, Need>)[card.key]; if (n) expect([n.costs, n.adds, n.to]).toEqual([card.costs, card.gives, `/settings/connections#${card.key}`]) }
  })
  it('never say that AI means one company', () => { expect(JSON.stringify([NEEDS.ai.name, NEEDS.ai.why, NEEDS.ai.action, needText('claude')])).not.toMatch(/claude|anthropic/i) })
  it('make a sentence for what somebody wanted to do', () => {
    expect(lookUp('booking_links')).toMatchObject({ key: 'cloud', title: 'Booking links need Cloudflare', works: 'Booking links work now' })
    expect(lookUp('website_chat')!.title).toBe('Your website chat needs Cloudflare')
    expect(needText('booking_links')).toBe('Booking links need Cloudflare. Connect Cloudflare in Settings first')
    expect(needText('google')).toBe('Connect Google in Settings first')
    expect(needText('always')).toBe('Working while this computer is off needs the CRM online. Run it online in Settings first')
    expect(needText('teammates')).toBe('Signing in from another computer needs a way in from other computers. Run it online in Settings first')
    expect(lookUp('fax')).toBeNull()
    expect(lookUp(undefined)).toBeNull()
  })
})

describe('what is there', () => {
  it('starts with a calendar and nothing else, and hears of it when something changes', async () => {
    expect(await states()).toEqual({ ai: 'off', google: 'off', resend: 'off', smtp: 'off', cloud: 'off', vercel: 'off', phone: 'off', us_texts: 'off', bluebox: 'off', supabase: 'off', github: 'off', search: 'off', online: 'off', way_in: 'off', calendar: 'on', google_calendar: 'off', business_name: 'off', address: 'off', your_name: 'off', your_email: 'off', your_phone: 'off', website: 'off' })
    const heard: string[] = [], stop = onChanged(topics => { heard.push(...topics) })
    setAccount({ businessName: 'Acme' })
    await vi.waitFor(() => expect(heard).toContain('needs'))
    heard.length = 0
    // Nothing is there now that was not before.
    setAccount({ aboutBusiness: 'We sell books' })
    await vi.waitFor(() => expect(heard).toContain('settings'))
    await new Promise(r => setTimeout(r, 120))
    expect(heard).not.toContain('needs')
    stop()
    expect((await states()).business_name).toBe('on')
  })
  it('counts AI as there with any connection, and an appointment type only when it is on', async () => {
    saveAiSettings({ mode: 'key' })
    expect((await states()).ai).toBe('on')
    saveAiSettings({ mode: null })
    for (const c of listCalendars()) updateCalendar(c.id, { active: false })
    expect((await states()).calendar).toBe('off')
    createCalendar({ name: 'Short call' })
    expect((await states()).calendar).toBe('on')
  })
  it('has booking links once Cloudflare is connected, and says so to every open tab', async () => {
    const cal = listCalendars().find(c => c.active)!, link = async () => (await req('GET', `/calendars/${cal.id}/link`)).body
    updateCalendar(cal.id, { booking: { ...cal.booking, on: true } as never })
    expect(await link()).toEqual({ url: null, reason: 'not_connected' })
    const heard: string[] = [], stop = onChanged(topics => { heard.push(...topics) })
    await connectCloud(cloudflare.addToken([cloudflare.addAccount()]))
    await vi.waitFor(() => expect(heard).toContain('needs'))
    expect((await states()).cloud).toBe('on')
    expect((await link()).url).toMatch(/\/b\//)
    await disconnectCloud(true)
    await vi.waitFor(async () => expect((await states()).cloud).toBe('off'))
    stop()
  })
})

describe('an error that is only something missing', () => {
  it('carries what is missing, with the code it always had', async () => {
    expect(needs('booking_links')).toMatchObject({ status: 409, code: 'not_connected', data: 'booking_links', message: needText('booking_links') })
    expect(notConnected('phone')).toMatchObject({ code: 'not_connected', data: 'phone', message: expect.stringMatching(/^Connect Twilio/) })
    expect(needs('booking')).toMatchObject({ code: 'not_set_up', data: 'booking' })
    expect(await req('POST', '/cloud/calendar')).toMatchObject({ status: 409, body: { code: 'not_connected', data: 'google' } })
  })
  it('opens the window instead of a message in the corner', () => {
    vi.stubGlobal('location', { pathname: '/calendar' })
    expect(askForError(needs('booking_links'))).toBe(true)
    expect(asked.get()).toEqual({ name: 'booking_links' })
    // What the server knows better is what the window says.
    expect(askForError({ code: 'not_connected', message: 'GitHub no longer accepts this sign-in. Connect it again.', data: 'github' })).toBe(true)
    expect(asked.get()).toEqual({ name: 'github', why: 'GitHub no longer accepts this sign-in. Connect it again.' })
    expect(askForError({ code: 'not_registered', message: 'Carriers block texts.', data: { link: '/settings/phone/registration', from: '+14155550123' } })).toBe(true)
    expect(asked.get()).toEqual({ name: 'texts_to_us', to: '/settings/phone/registration', why: 'Carriers block texts.' })
  })
  it('leaves everything else to the message, also on the page the window would lead to', () => {
    vi.stubGlobal('location', { pathname: '/settings/connections' })
    expect(askForError(needs('cloud'))).toBe(false)
    vi.stubGlobal('location', { pathname: '/calendar' })
    expect(askForError({ code: 'not_connected', message: 'Connect again first.' })).toBe(false)
    expect(askForError({ code: 'invalid', message: 'Pick a time in the future', data: 'phone' })).toBe(false)
    expect([asked.get(), trip.get()]).toEqual([null, null])
  })
})

describe('Ask AI', () => {
  it('knows what is missing, why, what it costs and where to go, and no agent gets to say it to a customer', async () => {
    const tool = getTool('check_setup'), said = await tool.run(parseArgs(tool, {}))
    expect(tool.ownerOnly).toBe(true)
    expect(said).toContain(`Cloudflare: not connected. ${NEEDS.cloud.adds} ${NEEDS.cloud.why} Costs: Free to start.`)
    expect(said).toContain('[Connect Cloudflare](/settings/connections#cloud)')
    expect(said).toContain('the CRM online: not connected. Everything going on')
    expect(lookAt('/settings/connections').text).toContain(NEEDS.cloud.why)
  })
  it('does not ask for Supabase where the CRM runs online with a database of its own', async () => {
    vi.stubEnv('CRM_HOST', 'cloudflare')
    const tool = getTool('check_setup'), said = await tool.run(parseArgs(tool, {}))
    vi.unstubAllEnvs()
    expect(said).not.toContain('Supabase: not connected')
    expect(said).not.toContain(NEEDS.supabase.why)
  })
})

describe('the sentence about a sleeping computer', () => {
  it('is what really happens to a planned message', async () => {
    const hours = Number(/more than (\d+) hours late/.exec(SLEEP.message)![1]), c = createContact({ firstName: 'Ida', email: 'ida@example.com', sample: true } as never)
    // By email, because a text waits at night, so this would only be true in the daytime.
    const plan = async (late: number) => {
      const m = await sendMessage({ contactId: c.id, channel: 'email', subject: 'Tomorrow', body: 'See you then', scheduledAt: Date.now() + 60_000 })
      db.update(messages).set({ scheduledAt: Date.now() - late }).where(eq(messages.id, m.id)).run()
      await deliverDue()
      return db.select({ status: messages.status }).from(messages).where(eq(messages.id, m.id)).get()!.status
    }
    expect(await plan(hours * 3_600_000 - 60_000)).not.toBe('failed')
    expect(await plan(hours * 3_600_000 + 1_000)).toBe('failed')
  })
})
