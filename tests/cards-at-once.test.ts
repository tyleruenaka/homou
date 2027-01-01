import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { ConnectionCard, ConnectionKey } from '../shared/connections.ts'
import type { SetupView } from '../shared/views.ts'
import { useFakeModel } from '../server/ai/client.ts'
import { pointAtFakes } from '../server/ai/companies.ts'
import { app } from '../server/app.ts'
import { seed } from '../server/db/seed.ts'
import { hostOf } from '../server/host/index.ts'
import { onChanged } from '../server/lib/bus.ts'
import { timing as cloudTiming, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { inAccount, MAIN, pointAtFakeGoogle } from '../server/providers/google-auth.ts'
import { checkGoogle, disconnectAccount } from '../server/providers/google-sync.ts'
import { searchWeb } from '../server/providers/perplexity.ts'
import { timing as twilioTiming, useFakeTwilio } from '../server/providers/twilio-api.ts'
import { syncIdle } from '../server/sync/engine.ts'
import { useFakeSupabase } from '../server/sync/supabase.ts'
import { CONNECTION_CARDS, SETUP } from '../web/src/lib/queries'
import { FakeCloudflare } from './cloud-fake.ts'
import { FakeModels, FAKES, GOOD_KEYS } from './fake-models.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'
import { FakeSupabase } from './supabase-fake.ts'

vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

const ask = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }), said = await res.json(); expect(res.status, JSON.stringify(said)).toBe(200); return said }
/** A tab with the cards and the setup open. As in the browser it only reads something again when the server names the first word of its key. */
class Tab {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  off: (() => void)[] = []
  async open() {
    for (const [query, path] of [[CONNECTION_CARDS, '/connections/cards'], [SETUP, '/setup']] as const) this.off.push(new QueryObserver(this.client, { queryKey: query.queryKey as readonly unknown[], queryFn: () => ask('GET', path) }).subscribe(() => {}))
    this.off.push(onChanged(topics => { for (const topic of topics) void this.client.invalidateQueries({ queryKey: [topic] }) }))
    await vi.waitFor(() => expect(this.client.getQueryData(SETUP.queryKey) && this.client.getQueryData(CONNECTION_CARDS.queryKey)).toBeTruthy())
    return this
  }
  card = (key: ConnectionKey) => this.client.getQueryData<ConnectionCard[]>(CONNECTION_CARDS.queryKey)!.find(c => c.key === key)!
  inSetup = (key: ConnectionKey) => this.client.getQueryData<SetupView>(SETUP.queryKey)!.connected[key]
  close() { for (const off of this.off) off(); this.client.clear() }
}
let tabs: Tab[] = []
const google = new FakeGoogle(), cloudflare = new FakeCloudflare(), supabase = new FakeSupabase(), models = new FakeModels()
let twilio: Awaited<ReturnType<typeof startFakeTwilio>>
beforeAll(async () => {
  seed()
  await Promise.all([google.start(), cloudflare.start(), supabase.start(), models.start()])
  twilio = await startFakeTwilio()
  pointAtFakeGoogle(google.url, { retryMs: 1, lookupMs: 1, paceMs: 0 }); useFakeCloudflare(cloudflare.url); useFakeSupabase(supabase.url, { lookMs: 1, requestMs: 20_000 }); useFakeTwilio(twilio.url); pointAtFakes(models.base)
  models.brain = async () => ({ text: 'Ready' })
  Object.assign(cloudTiming, { retry: 1, look: 1, looks: 3, push: 10, request: 2_000 }); Object.assign(twilioTiming, { buildPoll: 1, lookups: [1], sendTimeout: 500, retry: 1 })
})
afterAll(async () => { google.stop(); cloudflare.stop(); await supabase.stop(); await twilio.close(); await models.stop(); useFakeModel(null) })
beforeEach(async () => {
  tabs = [await new Tab().open(), await new Tab().open()]
  // Making an account and a token over there takes a while.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 })
})
afterEach(() => { for (const t of tabs) t.close(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
/** What both tabs say, a moment later. Nobody touches them. */
const shows = (key: ConnectionKey, state: ConnectionCard['state'], inSetup = state === 'on') => vi.waitFor(() => { for (const t of tabs) expect([t.card(key).state, t.inSetup(key)]).toEqual([state, inSetup]) }, { timeout: 5_000 })

it('Claude', async () => {
  useFakeModel(async () => ({ text: 'Ready' }))
  await ask('POST', '/ai/connect', { mode: 'key', key: `sk-ant-api03-${'a'.repeat(90)}` })
  await shows('claude', 'on')
  await ask('POST', '/ai/disconnect')
  await shows('claude', 'off')
  useFakeModel(null)
})
it.each(FAKES)('%s', async company => {
  await ask('POST', `/ai/companies/${company}/connect`, company === 'ollama' ? { mode: 'local' } : { mode: 'key', key: GOOD_KEYS[company] })
  await shows(company, 'on')
  await ask('DELETE', `/ai/companies/${company}`)
  await shows(company, 'off')
})
it('Google', async () => {
  expect(await google.connect(app)).toMatchObject({ state: 'connected' })
  await shows('google', 'on')
  await inAccount(MAIN, checkGoogle)
  // What goes wrong later shows at once too.
  google.trouble(/./, 'drop', 999)
  for (let i = 0; i < 2; i++) await inAccount(MAIN, checkGoogle)
  await vi.waitFor(() => { for (const t of tabs) expect(t.card('google').problem?.text).toBeTruthy() })
  google.calm()
  await disconnectAccount(MAIN, false)
  await shows('google', 'started', false)
})
it('Twilio, with and without a number', async () => {
  const number = twilio.addNumber('+14155550199')
  await ask('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN })
  await shows('phone', 'started')
  await ask('POST', '/phone/use', { sid: number.sid, takeOver: true })
  await shows('phone', 'on')
  await ask('POST', '/phone/disconnect', { force: true })
  await shows('phone', 'off')
})
it('Cloudflare', async () => {
  await ask('POST', '/cloud/connect', { token: cloudflare.addToken([cloudflare.addAccount('Test')]) })
  await shows('cloud', 'on')
  await ask('POST', '/cloud/disconnect', { remove: false })
  await shows('cloud', 'off')
})
it('Supabase, and Vercel that needs it', async () => {
  const project = await supabase.addProject('Example')
  await ask('POST', '/supabase/connect', { token: supabase.addToken(), ref: project.ref })
  await shows('supabase', 'on')
  vi.spyOn(hostOf('vercel'), 'check').mockResolvedValue({ accounts: [{ id: 'team_1', name: 'Example Studio' }] })
  await ask('POST', '/host/vercel', { token: 'a-token' })
  await shows('vercel', 'on')
  await ask('DELETE', '/host/vercel')
  await shows('vercel', 'off')
  await syncIdle()
  await ask('POST', '/supabase/disconnect')
  await shows('supabase', 'off')
})
it('GitHub', async () => {
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (new URL(url).host === 'api.github.com' ? Response.json(new URL(url).pathname === '/user' ? { login: 'octo' } : []) : real(url, init)))
  await ask('POST', '/knowledge/github/connect', { mode: 'token', token: `github_pat_${'1'.repeat(22)}` })
  await shows('github', 'on')
  await ask('POST', '/knowledge/github/disconnect')
  await shows('github', 'off')
})
it('Perplexity, and that its credit is used up', async () => {
  const real = globalThis.fetch, says = (body: object, status = 200) => vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => (new URL(url).host === 'api.perplexity.ai' ? Response.json(body, { status }) : real(url, init)))
  says({ id: '1', results: [] })
  await ask('POST', '/knowledge/search/connect', { key: `pplx-example${'1'.repeat(20)}` })
  await shows('search', 'on')
  says({ error: { type: 'insufficient_quota' } }, 401)
  await expect(searchWeb({ queries: ['Acme'], kind: 'web', results: 5, words: 100 })).rejects.toMatchObject({ code: 'search_credit' })
  await vi.waitFor(() => { for (const t of tabs) expect(t.card('search').problem?.text).toMatch(/out of credit/) })
  await ask('POST', '/knowledge/search/disconnect')
  await shows('search', 'off')
})
