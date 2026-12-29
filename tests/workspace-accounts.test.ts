import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeCloudflare } from './cloud-fake.ts'
import { SID, startFakeTwilio, TOKEN } from './fake-twilio.ts'
import { FakeGoogle } from './google-fake.ts'

const ME = 'ab12cd34', OTHER = 'zy98xw76', THERE = 'crm-voice-1111-dev.twil.io'
vi.hoisted(() => { process.env.CRM_WORKSPACE = 'ab12cd34' })
const { app } = await import('../server/app.ts'), { seed } = await import('../server/db/seed.ts'), { sqlite } = await import('../server/db/index.ts'), { ask, inside } = await import('../server/lib/inside.ts')
const { isHost, ownDomain, pageFor, teamAddress } = await import('../server/lib/address.ts'), { removeSetting, setAccount, setSetting } = await import('../server/lib/settings.ts')
const { timing, useFakeCloudflare } = await import('../server/providers/cloud-setup.ts'), { startSignIn } = await import('../server/ai/signin.ts')
const { handOver, pointAtFakeGoogle, REDIRECT_URI, signInLink, teamRedirect } = await import('../server/providers/google-auth.ts'), { useFakeTwilio } = await import('../server/providers/twilio-api.ts')
const { addWorkspace } = await import('../server/services/workspaces.ts'), { others } = await import('../server/lib/inside.ts'), { watchDownloads } = await import('../server/services/leads.ts')

const cloudflare = await new FakeCloudflare().start(), google = await new FakeGoogle().start(), twilio = await startFakeTwilio()
let mail: string[] = [], down = false
const asked: string[] = []
const call = async (method: string, path: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api${path}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, { door: 'home' }); return { status: res.status, body: await res.json() as any } }

beforeAll(() => {
  seed()
  setAccount({ businessName: 'Harbor Cafe' })
  useFakeCloudflare(cloudflare.url); useFakeTwilio(twilio.url); pointAtFakeGoogle(google.url, { retryMs: 1, paceMs: 0 })
  Object.assign(timing, { retry: 1, look: 1, looks: 3, push: 10 })
  inside.reach = async (id, request) => {
    const what = new URL(request.url).pathname.replace('/api/inside/', '')
    asked.push(`${id || 'first'} ${what}`)
    if (down) return Response.json({ error: 'It opens by itself in a moment.', code: 'workspace_away' }, { status: 503 })
    return Response.json({ ids: ['', ME, OTHER], uses: { voice: id === OTHER ? THERE : null, mail: id ? [] : mail, sites: [] }, add: { id: 'new00000' } }[what] ?? { ok: true })
  }
})
beforeEach(() => { asked.length = 0; mail = []; down = false })
afterAll(async () => { cloudflare.stop(); google.stop(); await twilio.close() })

describe('the address of another workspace', () => {
  it('has the workspace at its end, and the name in front stays the name', () => {
    expect(pageFor('/join#x')).toBe(`http://localhost:4749/w/${ME}/join#x`)
    setSetting('team_address', `https://crm.example.com/w/${ME}`)
    expect([teamAddress(), ownDomain(), pageFor('/join#x'), teamRedirect()]).toEqual([`https://crm.example.com/w/${ME}`, 'crm.example.com', `https://crm.example.com/w/${ME}/join#x`, 'https://crm.example.com/api/google/callback'])
    expect([isHost('team', 'crm.example.com'), isHost('home', 'crm.example.com'), isHost('team', 'example.com')]).toEqual([true, false, false])
    setSetting('team_address', `https://my-crm.name.workers.dev/w/${ME}`)
    expect(ownDomain()).toBe(null)
    removeSetting('team_address')
  })
  it('stands in front when the server leads on to a page of its own', async () => {
    const res = await app.request('http://localhost:4747/api/google/go?ticket=nothing', { headers: { host: 'localhost:4747' } }, { door: 'home' })
    expect(await res.text()).toContain(`href="/w/${ME}/"`)
    sqlite.exec(`insert into contacts (id, first_name, last_name, created_at, updated_at) values ('c', 'Ava', '', 1, 1); insert into conversations (id, contact_id, created_at) values ('v', 'c', 1);
      insert into messages (id, conversation_id, contact_id, channel, direction, status, body, source, created_at) values ('m', 'v', 'c', 'call', 'in', 'received', '', 'me', 1); insert into calls (id, message_id, contact_id, direction, status, started_at, recording_file_id) values ('call', 'm', 'c', 'in', 'completed', 1, 'file')`)
    const on = await app.request('http://localhost:4747/api/phone/recordings/call', { headers: { host: 'localhost:4747' } }, { door: 'home' })
    expect([on.status, on.headers.get('location')]).toEqual([302, `/w/${ME}/api/files/file/content`])
  })
  it('knows the others by asking the first one', async () => {
    expect(await others()).toEqual(['', OTHER])
    expect(await addWorkspace('Third')).toEqual({ id: 'new00000' })
    expect(asked).toEqual(['first ids', 'first add'])
  })
  it('stops waiting for one that never says anything', async () => {
    const { reach } = inside
    inside.reach = () => new Promise(() => {})
    try { await expect(ask('', 'ids', {}, 50)).rejects.toMatchObject({ code: 'workspace_away' }) } finally { inside.reach = reach }
  }, 5_000)
})

describe('accounts that two workspaces share', () => {
  it('come back from Google and OpenAI to the one address, with the workspace in what they carry', async () => {
    await google.setUp(app)
    const link = signInLink({ scopes: ['x'], done: async () => '', failed: () => '' }), q = new URL(link).searchParams
    expect([q.get('redirect_uri'), q.get('state')]).toEqual([REDIRECT_URI, expect.stringMatching(new RegExp(`^${ME}\\.[\\w-]{32}$`))])
    expect(REDIRECT_URI).toBe('http://localhost:4747/api/google/callback')
    expect(handOver(link)).toMatch(new RegExp(`^/api/google/go\\?ticket=${ME}\\.[\\w-]{43}$`))
    expect(new URL(startSignIn('openai')).searchParams.get('state')).toMatch(new RegExp(`^${ME}\\.`))
    expect(new URL(new URL(startSignIn('openrouter')).searchParams.get('callback_url')!).searchParams.get('state')).toMatch(new RegExp(`^${ME}\\.`))
  })
  it('stay signed in at Google when another workspace uses the same one', async () => {
    const connect = async () => { expect(await google.signIn(app, { calendar: true }, google)).toMatchObject({ state: 'connected' }); return (await call('GET', '/mailboxes')).body[0].id }
    mail = [google.email]
    await call('DELETE', `/mailboxes/${await connect()}`)
    expect(google.revoked).toBe(false)
    const id = await connect()
    down = true
    await call('DELETE', `/mailboxes/${id}`)
    expect(google.revoked).toBe(false)
    down = false; mail = []
    await call('DELETE', `/mailboxes/${await connect()}`)
    expect(google.revoked).toBe(true)
  })
  it('have a public page each at Cloudflare, and none takes that of another', async () => {
    const account = cloudflare.addAccount('Shared', { subdomain: 'studio' }), theirs = { id: 'their-page', name: 'go', tags: ['crm-public-page'], subdomain: { enabled: true }, versions: new Map() }
    account.workers.set(theirs.id, theirs)
    const before = JSON.stringify(theirs)
    account.databases.set('their-data', { uuid: 'their-data', name: 'crm-public-page', d1: null as never })
    expect((await call('POST', '/cloud/connect', { token: cloudflare.addToken([account]) })).body).toMatchObject({ connected: true, url: `https://go-${ME}.studio.workers.dev` })
    expect(JSON.stringify(theirs)).toBe(before)
    expect([...account.workers.values()].map(w => [w.name, w.tags])).toEqual([['go', ['crm-public-page']], [`go-${ME}`, [`crm-public-page-${ME}`]]])
    expect([...account.databases.values()].map(d => d.name)).toEqual(['crm-public-page', `crm-public-page-${ME}`])
    expect((await call('POST', '/cloud/disconnect', { remove: true })).body.connected).toBe(false)
    expect([[...account.workers.keys()], [...account.databases.keys()]]).toEqual([['their-page'], ['their-data']])
  })
  it('do not lose a number to each other without a word, and get it back', async () => {
    const url = `https://${THERE}/voice?ring=p0`, busy = twilio.addNumber('+14155550142', { voice_url: url, sms_url: '' }), left = twilio.addNumber('+14155550143', { voice_url: 'https://crm-voice-0000-dev.twil.io/voice', sms_url: '' })
    await call('POST', '/phone/connect', { accountSid: SID, authToken: TOKEN })
    expect((await call('GET', '/phone/owned')).body.map((n: { phoneNumber: string; usedBy: string | null }) => [n.phoneNumber, n.usedBy])).toEqual([[busy.phone_number, 'another workspace'], [left.phone_number, null]])
    expect(await call('POST', '/phone/use', { sid: busy.sid })).toMatchObject({ status: 409, body: { code: 'number_in_use', data: { usedBy: 'another workspace' } } })
    expect(busy.voice_url).toBe(url)
    expect((await call('POST', '/phone/use', { sid: busy.sid, takeOver: true })).status).toBe(200)
    expect(busy.voice_url).not.toContain(THERE)
    expect((await call('POST', '/phone/disconnect', {})).status).toBe(200)
    expect(busy.voice_url).toBe(url)
  })
  it('has no Supabase of its own to connect or let go, because the first one does that for all', async () => {
    for (const to of ['projects', 'projects/new', 'look', 'connect', 'token', 'disconnect']) expect(await call('POST', `/supabase/${to}`, { token: 'x', ref: 'a'.repeat(20) })).toMatchObject({ status: 409, body: { code: 'shared' } })
    expect((await call('GET', '/supabase/status')).body).toMatchObject({ project: null, problem: null })
  })
  it('turns the Downloads folder off in the others first, and leaves it when one does not answer', async () => {
    down = true
    await expect(watchDownloads(true)).rejects.toMatchObject({ code: 'workspace_away' })
    down = false; asked.length = 0
    expect((await watchDownloads(true)).on).toBe(true)
    expect(asked).toEqual(['first ids', 'first downloads-off', `${OTHER} downloads-off`])
    asked.length = 0
    expect((await watchDownloads(false)).on).toBe(false)
    expect(asked).toEqual([])
  })
})
