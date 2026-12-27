import { eq, like, or } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { ModelsView } from '../shared/models.ts'
import { DICTATION } from '../shared/needs.ts'
import { app } from '../server/app.ts'
import { saveAiSettings, spentThisMonth } from '../server/ai/client.ts'
import { connectCompany, pointAtFakes } from '../server/ai/companies.ts'
import { MOST } from '../server/ai/listen.ts'
import { aiRuns, db, settings } from '../server/db/index.ts'
import { seed } from '../server/db/seed.ts'
import { setSecret, setSetting } from '../server/lib/settings.ts'
import { FakeModels, GOOD_KEYS } from './fake-models.ts'

vi.mock('../server/ai/models.ts', async original => ({ ...await original<typeof import('../server/ai/models.ts')>(), signedIn: async () => 'missing' }))

const fakes = new FakeModels(), SOUND = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0xff, 0x00, 0x80])
const req = (method: string, url: string, body?: unknown) => app.request(`http://localhost:4747/api${url}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' })
const listen = async (more: object = {}) => { const res = await req('POST', '/ai/listen', { audio: SOUND.toString('base64'), mime: 'audio/webm;codecs=opus', seconds: 60, ...more }); return { status: res.status, ...await res.json() as { text?: string; error?: string; code?: string } } }
const listens = async () => (await (await req('GET', '/ai/models')).json() as ModelsView).listens
const key = (company: 'openai' | 'groq' | 'mistral') => connectCompany(company, { mode: 'key', key: GOOD_KEYS[company] })
const log = () => db.select().from(aiRuns).where(eq(aiRuns.title, 'Dictation')).all()

beforeAll(async () => { seed(); await fakes.start(); pointAtFakes(fakes.base) })
afterAll(() => fakes.stop())
beforeEach(() => {
  db.delete(aiRuns).run(); db.delete(settings).where(or(eq(settings.key, 'ai_companies'), like(settings.key, 'ai_key%'))).run()
  saveAiSettings({ mode: null, keyHint: null, paused: false, monthlyCapUsd: 20, problem: null })
  fakes.forget(); fakes.keys = { ...GOOD_KEYS }
})

it('writes down what was said, and the log knows what it cost but not what it was', async () => {
  await key('openai')
  expect(await listens()).toBe('openai')
  expect(await listen()).toEqual({ status: 200, text: 'Call Maya tomorrow at ten.' })
  expect(fakes.sounds).toEqual([SOUND])
  const [run] = log()
  expect(run).toMatchObject({ kind: 'other', status: 'done', model: 'openai/gpt-transcribe', output: null, prompt: '' })
  expect(run.costUsd).toBeCloseTo(0.0045, 9)
  expect(spentThisMonth()).toBeGreaterThanOrEqual(run.costUsd)
  expect(JSON.stringify(run)).not.toContain('Maya')
})
it('takes Groq when that is what is there, which bills ten seconds at the least, and the recording of Safari too', async () => {
  await key('groq')
  expect(await listens()).toBe('groq')
  expect(await listen({ seconds: 2, mime: 'audio/mp4' })).toMatchObject({ text: 'Call Maya tomorrow at ten.' })
  expect(log()[0].costUsd).toBeCloseTo(0.04 / 360, 9)
  await key('openai')
  expect(await listens()).toBe('openai')
})
it('is not offered with a ChatGPT plan, Claude or a company that cannot listen', async () => {
  saveAiSettings({ mode: 'key', keyHint: '0000' }); setSecret('ai_key', 'sk-ant-made-up')
  await key('mistral')
  setSetting('ai_companies', { companies: { mistral: { mode: 'key' }, openai: { mode: 'signin', keyHint: null, address: null, problem: null } } })
  expect(await listens()).toBeNull()
  expect(await listen()).toMatchObject({ status: 409, code: 'not_connected', error: DICTATION })
  expect(fakes.sounds).toEqual([])
})
it('stops at the limit per month and while AI is paused', async () => {
  await key('openai')
  saveAiSettings({ paused: true })
  expect(await listen()).toMatchObject({ status: 423, code: 'ai_paused' })
  saveAiSettings({ paused: false, monthlyCapUsd: 0.004 })
  expect((await listen()).status).toBe(200)
  expect(await listen()).toMatchObject({ status: 429, code: 'ai_limit' })
  expect(fakes.sounds).toHaveLength(1)
})
it('says in plain words what went wrong, never shows the key, and offers no other model', async () => {
  await key('openai')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fakes.rude.openai = [{ status: 401, body: { error: { message: `Incorrect API key provided: ${GOOD_KEYS.openai}`, code: 'invalid_api_key' } } }]
  expect(await listen()).toMatchObject({ status: 409, code: 'not_connected', error: 'OpenAI did not accept the API key. Paste a new one in Settings.' })
  fakes.rude.openai = [{ status: 503, body: { error: { message: 'overloaded' } } }]
  expect(await listen()).toMatchObject({ status: 503, error: 'ChatGPT is very busy right now. Try again in a minute.' })
  fakes.rude.openai = [{ status: 404, body: { error: { message: 'The model `gpt-transcribe` does not exist or you do not have access to it.', code: 'model_not_found' } } }]
  expect(await listen()).toMatchObject({ status: 502, error: 'OpenAI does not offer gpt-transcribe any more.' })
  fakes.rude.openai = [{ status: 400, body: { error: { message: `Odd ${GOOD_KEYS.openai}` } } }]
  const odd = await listen()
  expect(odd).toMatchObject({ status: 502, error: 'OpenAI could not write that down. Try again.' })
  expect(JSON.stringify([odd, log(), vi.mocked(console.error).mock.calls])).not.toContain(GOOD_KEYS.openai)
  expect(log().map(r => [r.status, r.costUsd])).toEqual(Array(4).fill(['failed', 0]))
})
it('counts a recording by its size when it says it is shorter', async () => {
  await key('openai')
  saveAiSettings({ monthlyCapUsd: 0.004 })
  expect((await listen({ audio: Buffer.concat([SOUND, Buffer.alloc(240_000)]).toString('base64'), seconds: 0 })).status).toBe(200)
  expect(log()[0].costUsd).toBeCloseTo(0.0045, 5)
  expect(await listen({ seconds: 0 })).toMatchObject({ status: 429, code: 'ai_limit' })
})
it('refuses what is too long, too big or no recording, before anybody hears it', async () => {
  await key('openai')
  expect(await listen({ seconds: MOST.seconds + 60 })).toMatchObject({ status: 400, error: 'That is too long. Dictate up to 5 minutes at a time.' })
  expect(await listen({ audio: 'A'.repeat(Math.ceil(MOST.bytes / 3) * 4 + 4) })).toMatchObject({ status: 400, error: 'That is too long. Dictate up to 5 minutes at a time.' })
  expect(await listen({ mime: 'text/html' })).toMatchObject({ status: 400, error: 'That is not a recording that can be written down' })
  expect(fakes.sounds).toEqual([])
})
