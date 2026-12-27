import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq, like, or } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ModelsView } from '../shared/models.ts'
import { app } from '../server/app.ts'
import { askText, callModel, saveAiSettings } from '../server/ai/client.ts'
import { connectCompany, idOf, isConnected, pointAtFakes, stateOf } from '../server/ai/companies.ts'
import { signInUrls } from '../server/ai/signin.ts'
import { db, notifications, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { forgetLostSecrets, getSetting, setSecret } from '../server/lib/settings.ts'
import { shareSetting } from '../server/sync/tables.ts'
import { FakeModels, GOOD_KEYS } from './fake-models.ts'

// Whoever runs these tests may be signed in to Claude Code. That is not looked at.
vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

const fakes = new FakeModels(), { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const req = (method: string, url: string, body?: unknown, headers = {}) => app.request(`http://localhost:4747${url}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
const idToken = (claims: object) => { const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: 'https://auth.openai.com', aud: 'oaiapp_1', exp: Date.now() / 1000 + 600, email: 'name@example.com', sub: 'u1', ...claims })}`; return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}` }

/** Stands in for the part of OpenAI that signs people in. */
let asked: { path: string; form: URLSearchParams }[] = [], answer: (form: URLSearchParams) => { status?: number; body: object; location?: string } = () => ({ body: {} }), n = 0
const auth = http.createServer((q, s) => { let body = ''; q.on('data', d => { body += d }).on('end', () => {
  if (q.url === '/jwks') return s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] }))
  const form = new URLSearchParams(body); asked.push({ path: q.url!, form })
  const a = q.url!.endsWith('/revoke') ? { body: {} } : answer(form); s.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...(a.location && { location: a.location }) }).end(JSON.stringify(a.body))
}) })
const tokens = (nonce: string | null, more: object = {}) => { const access = `plan_${++n}`; fakes.plan = access; return { access_token: access, refresh_token: `refresh_${n}`, id_token: idToken({ nonce }), expires_in: 3600, scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct', ...more } }
/** Clicks "Continue with ChatGPT" and says yes there. */
async function signIn(more: { claims?: object; token?: object; back?: Record<string, string> } = {}) {
  const { url } = await (await req('POST', '/api/ai/companies/openai/signin')).json(), to = new URL(url), q = to.searchParams
  answer = form => {
    // Only who began this can finish it.
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(q.get('code_challenge'))
    expect(Object.fromEntries(form)).toMatchObject({ grant_type: 'authorization_code', client_id: 'oaiapp_1', code: 'c1', redirect_uri: 'http://127.0.0.1:4747/auth/callback', resource: 'https://api.openai.com/v1' })
    const t = tokens(q.get('nonce'), more.token)
    return { body: more.claims ? { ...t, id_token: idToken({ nonce: q.get('nonce'), ...more.claims }) } : t }
  }
  const back = await app.request(`http://127.0.0.1:4747/auth/callback?${new URLSearchParams({ code: 'c1', state: q.get('state')!, client_id: 'oaiapp_1', ...more.back })}`, { headers: { host: '127.0.0.1:4747', 'sec-fetch-site': 'cross-site' } }, { door: 'home' })
  return { to, page: await back.text() }
}
beforeAll(async () => {
  seed(); await fakes.start(); pointAtFakes(fakes.base)
  await new Promise<void>(ok => auth.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${(auth.address() as AddressInfo).port}`
  Object.assign(signInUrls, { openai: base, openaiKeys: `${base}/jwks` })
})
afterAll(() => { fakes.stop(); auth.close() })
beforeEach(() => {
  db.delete(settings).where(or(eq(settings.key, 'ai_companies'), like(settings.key, 'ai_key%'), like(settings.key, 'ai_plan%'), eq(settings.key, 'ai_host'))).run()
  saveAiSettings({ mode: null, problem: null, paused: false }); fakes.forget(); fakes.plan = null; fakes.brain = async () => ({ text: 'Ready' }); asked = []
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('with a ChatGPT plan', () => {
  it('signs in on the page of OpenAI, costs nothing on top, and shows nobody the way in', async () => {
    const { to, page } = await signIn(), q = Object.fromEntries(to.searchParams)
    expect(to.pathname).toBe('/api/accounts/authorize')
    expect(q).toMatchObject({ client_id: 'dynamic_agent_client', agent_name_hint: 'Homou', response_type: 'code', redirect_uri: 'http://127.0.0.1:4747/auth/callback', scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct', code_challenge_method: 'S256' })
    expect(q.ext_agent_host_id).toMatch(/^urn:uuid:/)
    expect(page).toContain('ChatGPT is connected')
    const text = await (await req('GET', '/api/ai/models')).text(), view = JSON.parse(text) as ModelsView
    expect(view.companies.find(c => c.key === 'openai')).toMatchObject({ connected: true, mode: 'signin', signin: 'browser', keyHint: null })
    expect(view.models.map(m => m.id)).toEqual(['openai/gpt-6.2-sol', 'openai/gpt-6-luna'])
    for (const secret of ['plan_', 'refresh_', 'name@example.com']) { expect(text).not.toContain(secret); expect(page).not.toContain(secret) }
    expect((await (await req('GET', '/api/connections/cards')).json()).find((c: { key: string }) => c.key === 'openai')).toMatchObject({ detail: 'Your ChatGPT plan', costs: 'Nothing on top of your ChatGPT plan' })
    expect((await askText({ kind: 'other', prompt: 'hi' })).costUsd).toBe(0)
  })
  it('uses tools in the group OpenAI wants them in', async () => {
    await signIn()
    fakes.brain = async r => ({ text: `It is ${(await r.tools![0].run({ q: 'x' })).text}` })
    const reply = await callModel({ system: 's', prompt: 'p', maxTurns: 3, tools: [{ name: 'look', description: 'x', input: z.object({ q: z.string() }), run: async () => ({ text: 'found' }) }] })
    expect(reply.text).toBe('It is found')
  })
  it('renews itself before the hour is over, once for everybody who asks', async () => {
    await signIn(); asked = []
    vi.useFakeTimers({ now: Date.now() + 59.5 * 60_000, toFake: ['Date'] })
    answer = form => { expect(Object.fromEntries(form)).toEqual({ grant_type: 'refresh_token', client_id: 'oaiapp_1', refresh_token: `refresh_${n}`, resource: 'https://api.openai.com/v1' }); return { body: tokens(null, { id_token: undefined }) } }
    expect((await Promise.all([1, 2].map(() => askText({ kind: 'other', prompt: 'hi' })))).map(r => r.text)).toEqual(['Ready', 'Ready'])
    expect(asked).toHaveLength(1)
    expect(getSetting<{ refresh: string }>('ai_plan_openai')!.refresh).toBe(`refresh_${n}`)
  })
  it('says so when it has ended, and signs in as the same one again', async () => {
    await signIn(); const host = getSetting('ai_host')
    vi.useFakeTimers({ now: Date.now() + 40 * 86_400_000, toFake: ['Date'] })
    answer = () => ({ status: 400, body: { error: 'invalid_grant' } })
    await expect(askText({ kind: 'other', prompt: 'hi' })).rejects.toMatchObject({ code: 'not_connected', message: 'Your ChatGPT sign-in has ended. Sign in again in Settings.', data: { company: 'openai' } })
    expect(stateOf('openai')!.problem).toMatchObject({ code: 'signin' })
    vi.useRealTimers()
    const { to } = await signIn({ back: { client_id: 'oaiapp_1' } })
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ client_id: 'oaiapp_1', ext_agent_host_id: host, login_hint: 'name@example.com' })
    expect(to.searchParams.has('agent_name_hint')).toBe(false)
    expect(stateOf('openai')!.problem).toBeNull()
  })
  it.each([
    ['a no', { back: { code: '', error: 'access_denied' } }, 'You did not say yes at ChatGPT'], ['no use of the plan', { token: { scope: 'openid email' } }, 'did not allow the CRM to use your ChatGPT plan'],
    ['somebody else', { claims: { aud: 'oaiapp_2' } }, 'did not answer as it should'], ['an old answer', { claims: { nonce: 'other' } }, 'did not answer as it should'], ['another start', { back: { state: 'made-up' } }, 'from an earlier try'],
  ])('is not fooled by %s', async (_, how, says) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { page } = await signIn(how as Parameters<typeof signIn>[0])
    expect(page).toContain(says)
    expect([isConnected('openai'), getSetting('ai_plan_openai')]).toEqual([false, null])
  })
  it('does not hand the sign-in to another address', async () => {
    await signIn(); const before = getSetting<{ until: number }>('ai_plan_openai')!
    setSecret('ai_plan_openai', { ...before, until: 0 }); asked = []
    answer = () => ({ status: 307, body: tokens(null), location: '/elsewhere' })
    await expect(askText({ kind: 'other', prompt: 'hi' })).rejects.toThrow()
    expect(new Set(asked.map(a => a.path))).toEqual(new Set(['/api/accounts/oauth/token']))
    expect(getSetting('ai_plan_openai')).toEqual({ ...before, until: 0 })
  })
  it('ends it at OpenAI too, and a key takes its place', async () => {
    await signIn(); const { refresh } = getSetting<{ refresh: string }>('ai_plan_openai')!
    await connectCompany('openai', { mode: 'key', key: GOOD_KEYS.openai })
    expect([stateOf('openai')!.mode, getSetting('ai_plan_openai')]).toEqual(['key', null])
    await vi.waitFor(() => expect(asked.at(-1)!.path).toBe('/api/accounts/oauth/revoke'))
    expect(asked.at(-1)!.form.get('token')).toBe(refresh)
    await signIn()
    expect([stateOf('openai')!.mode, getSetting('ai_key_openai')]).toEqual(['signin', null])
    await req('DELETE', '/api/ai/companies/openai')
    expect([idOf('smart'), getSetting('ai_plan_openai')]).toEqual([null, null])
  })
})

describe('with OpenRouter', () => {
  it('gets a key made for it, without anything to copy', async () => {
    const { url } = await (await req('POST', '/api/ai/companies/openrouter/signin')).json(), q = new URL(url).searchParams, back = new URL(q.get('callback_url')!)
    expect([back.origin, back.pathname, q.get('code_challenge_method')]).toEqual(['http://localhost:4747', '/auth/callback', 'S256'])
    const page = await (await req('GET', `/auth/callback?state=${back.searchParams.get('state')}&code=abc`)).text()
    expect(page).toContain('OpenRouter is connected'); expect(page).not.toContain(GOOD_KEYS.openrouter)
    expect([stateOf('openrouter'), getSetting('ai_key_openrouter')]).toEqual([{ mode: 'key', keyHint: '4444', address: null, problem: null }, GOOD_KEYS.openrouter])
    // The same page twice does nothing the second time.
    expect(await (await req('GET', `/auth/callback?state=${back.searchParams.get('state')}&code=abc`)).text()).toContain('from an earlier try')
  })
  it('is the only one besides ChatGPT with a page of its own', async () => {
    expect((await req('POST', '/api/ai/companies/gemini/signin')).status).toBe(400)
    expect((await (await req('GET', '/api/ai/models')).json() as ModelsView).companies.filter(c => c.signin === 'browser').map(c => c.key)).toEqual(['openai', 'openrouter'])
  })
})

it('keeps what is connected on this computer when the data is shared with others', () => {
  setSecret('ai_key_openai', GOOD_KEYS.openai)
  const row = (key: string) => { const r = db.select().from(settings).where(eq(settings.key, key)).get()!; return shareSetting({ key: r.key, value: r.value, secret: r.secret }) }
  expect(row('ai_key_openai')).toBeNull()
  for (const key of ['ai_companies', 'ai_plan_openai_client', 'ai_host']) expect(shareSetting({ key, value: { a: 1 }, secret: false })).toBeNull()
})

it('asks to connect again what cannot be read any more, and forgets the rest of it', async () => {
  await connectCompany('mistral', { mode: 'key', key: GOOD_KEYS.mistral })
  // The database came back without the file that opens its secrets.
  db.update(settings).set({ value: Buffer.from('not readable any more, by anybody').toString('base64') }).where(eq(settings.key, 'ai_key_mistral')).run()
  forgetLostSecrets()
  expect([isConnected('mistral'), idOf('smart'), getSetting('ai_key_mistral')]).toEqual([false, null, null])
  expect(db.select().from(notifications).all().at(-1)!.title).toBe('Connect Mistral again')
})
