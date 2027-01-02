import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { addSampleData, removeSampleData } from '../server/db/sample.ts'
import { seed } from '../server/db/seed.ts'
import * as accounts from '../server/host/accounts.ts'
import * as move from '../server/host/move.ts'
import { getSetting, removeSetting, setSetting } from '../server/lib/settings.ts'
import { createContact } from '../server/services/contacts.ts'
import { countOpportunities, listOpportunities, listPipelines } from '../server/services/opportunities.ts'
import { todayView } from '../server/services/reports.ts'
import * as setup from '../server/services/setup.ts'
import { setLink, type Link } from '../server/sync/state.ts'
import { deleteContacts } from '../server/services/trash.ts'

const { connected, guessCurrency, startFirstRun, STARTERS } = setup
const api = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
  return { status: res.status, body: await res.json() as any }
}

describe('a data folder from before there was a setup', () => {
  it('never sees it and is left as it is', async () => {
    setSetting('seeded', 1)
    seed()
    expect(listPipelines()).toEqual([])
    expect((await api('GET', '/setup')).body.pending).toBe(false)
    removeSetting('seeded')
  })
})

describe('a brand new copy', () => {
  beforeAll(() => seed())
  it('starts with setup, one pipeline and nothing about anyone', async () => {
    const { body } = await api('GET', '/setup')
    expect(body).toMatchObject({ pending: true, pipeline: 'sales', connected: { claude: false, supabase: false, google: false, phone: false, cloud: false, github: false, search: false } })
    expect(body.pipelines.map((p: { name: string }) => p.name)).toEqual(['Sales', 'Cold outreach', 'Support', 'Recruiting', 'Blank'])
    expect(listPipelines().map(p => p.name)).toEqual(['Sales'])
    expect((await api('GET', '/account')).body).toMatchObject({ ownerName: '', businessName: '', practiceMode: true, sampleLoaded: false })
  })
  it('swaps the pipeline for the one that is picked, as often as you like', async () => {
    const { id } = listPipelines()[0]
    for (const s of [...STARTERS, STARTERS[1]]) {
      expect((await api('POST', '/setup/pipeline', { key: s.key })).body.pipeline).toBe(s.key)
      expect(listPipelines()).toMatchObject([{ id, name: s.name, stages: s.stages.map(([name, probability, color], position) => ({ name, probability, color, position })) }])
    }
    expect((await api('POST', '/setup/pipeline', { key: 'nope' })).status).toBe(400)
  })
  it.each(STARTERS.map(s => s.key))('has sample data that fits %s', async key => {
    await api('POST', '/setup/pipeline', { key })
    addSampleData()
    const deals = listOpportunities({}), [p] = listPipelines(), stage = (id: string) => p.stages.find(s => s.id === id)!
    expect(deals.length).toBeGreaterThan(8)
    if (p.stages.some(s => s.probability === 100)) expect(deals.filter(d => d.status === 'won').every(d => stage(d.stageId).probability === 100)).toBe(true)
    expect(deals.filter(d => d.status === 'open').every(d => p.stages.length === 1 || (stage(d.stageId).probability > 0 && stage(d.stageId).probability < 100))).toBe(true)
    removeSampleData()
    expect(Object.values(countOpportunities({})).reduce((a, b) => a + b, 0)).toBe(0)
  })
  it('is over when a CRM from another computer comes in, and goes on when its own data goes up', async () => {
    const link: Link = { ref: 'abcdefghijklmnopqrst', name: 'CRM', organization: '', device: 'd', epoch: 'e', after: 0, pushNo: 0, offset: 0, phase: 'up', total: 0, mine: true, alone: true, shape: {} }
    setLink(link)
    expect((await api('GET', '/setup')).body).toMatchObject({ pending: true, connected: { supabase: true } })
    setLink({ ...link, phase: 'down', mine: false, alone: false })
    expect((await api('GET', '/setup')).body.pending).toBe(false)
    setLink(null)
    expect((await api('GET', '/setup')).body).toMatchObject({ pending: true, connected: { supabase: false } })
  })
  it('is over once you add someone yourself, or finish it', async () => {
    const c = createContact({ name: 'Ada Lovelace', email: 'ada@example.com' })
    expect((await api('GET', '/setup')).body.pending).toBe(false)
    expect((await api('POST', '/setup/pipeline', { key: 'sales' })).status).toBe(400)
    deleteContacts([c.id])
    expect((await api('GET', '/setup')).body.pending).toBe(true)
    expect((await api('POST', '/setup/finish')).body.pending).toBe(false)
    expect(getSetting('first_run')).toBeNull()
    seed()
    expect((await api('GET', '/setup')).body.pending).toBe(false)
  })
  it('writes your own number the way it goes into messages', async () => {
    const before = (await api('GET', '/account')).body.ownerPhone
    await api('PATCH', '/account', { ownerPhone: '4155550123' })
    expect((await api('GET', '/account')).body.ownerPhone).toBe('(415) 555-0123')
    await api('PATCH', '/account', { ownerPhone: before })
    expect((await api('GET', '/account')).body.ownerPhone).toBe(before)
  })
  it('takes only a real email address, and changes nothing with another one', async () => {
    expect((await api('PATCH', '/account', { ownerName: 'Robin Reed', ownerEmail: 'robin@' })).status).toBe(400)
    expect((await api('GET', '/account')).body).toMatchObject({ ownerName: '', ownerEmail: '' })
    expect((await api('PATCH', '/account', { ownerEmail: 'robin@example.com' })).status).toBe(200)
    expect((await api('GET', '/account')).body.ownerEmail).toBe('robin@example.com')
    await api('PATCH', '/account', { ownerEmail: '' })
  })
  it('leaves a list of what is left on Home, which can be hidden and shown again', async () => {
    const open = () => todayView().setup.filter(s => !s.done).map(s => s.key)
    expect(open()).toEqual(['about', 'contacts', 'site', 'ai', 'email', 'texts', 'website', 'data', 'online'])
    await api('PATCH', '/account', { aboutBusiness: 'We fix bikes' })
    expect(open()).not.toContain('about')
    await api('PUT', '/prefs/setup_dismissed', { value: true })
    expect(todayView().setup).toEqual([])
    await api('PUT', '/prefs/setup_dismissed', { value: false })
    expect(open()).toContain('ai')
  })
})

describe('where the CRM runs', () => {
  const steps = () => Object.fromEntries(todayView().setup.map(s => [s.key, s.done]))
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  it('is a step of its own on Home, and connecting Vercel alone is not that', () => {
    vi.spyOn(accounts, 'accountOf').mockImplementation(key => (key === 'vercel' ? { token: 't', account: 'a', name: 'Example Studio' } : null))
    expect(connected().vercel).toBe(true)
    expect(steps()).toMatchObject({ website: false, data: false, online: false })
    expect(todayView().setup.find(s => s.key === 'website')!.link).toBe('/settings/connections#cloud')
  })
  it('at Cloudflare needs no Supabase, because the database is there', () => {
    vi.stubEnv('CRM_HOST', 'cloudflare')
    expect(steps()).toMatchObject({ online: true })
    expect(steps()).not.toHaveProperty('data')
    vi.stubEnv('CRM_HOST', 'vercel')
    expect(steps()).toMatchObject({ data: false, online: true })
  })
  it('at Vercel still needs Cloudflare for booking links', () => {
    vi.stubEnv('CRM_HOST', 'vercel')
    expect(steps().website).toBe(false)
    vi.spyOn(setup, 'connected').mockReturnValue({ ...connected(), cloud: true })
    expect(steps().website).toBe(true)
  })
  it('does not keep the list open for somebody who stays on this computer', async () => {
    const all = Object.fromEntries(Object.keys(connected()).map(k => [k, true])) as ReturnType<typeof connected>, { id } = createContact({ name: 'Ada Lovelace' })
    await api('PATCH', '/account', { aboutBusiness: 'We fix bikes' })
    vi.spyOn(setup, 'connected').mockReturnValue({ ...all, phone: false, bluebox: false })
    expect(steps()).toMatchObject({ texts: false, online: false })
    vi.spyOn(setup, 'connected').mockReturnValue(all)
    expect(steps()).toEqual({})
    deleteContacts([id])
  })
  it('ends the setup when the move begins, and not when it cannot', async () => {
    startFirstRun()
    expect((await api('POST', '/host/begin', { host: 'cloudflare' })).status).toBe(409)
    expect(getSetting('first_run')).not.toBeNull()
    vi.spyOn(move, 'begin').mockResolvedValue(move.view())
    expect((await api('POST', '/host/begin', { host: 'cloudflare' })).status).toBe(200)
    expect(getSetting('first_run')).toBeNull()
  })
})

it('guesses the currency from the clock', () => {
  expect(['America/New_York', 'America/Toronto', 'Europe/Berlin', 'Europe/London', 'Asia/Tokyo', 'Australia/Perth', 'UTC'].map(guessCurrency)).toEqual(['USD', 'CAD', 'EUR', 'GBP', 'JPY', 'AUD', 'USD'])
})
