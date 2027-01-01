import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { gate } from '../host/vercel/gate.ts'
import { program } from '../server/host/program.ts'
import type { Made } from '../server/host/types.ts'
import { regionFor, vercel, where } from '../server/host/vercel.ts'
import { FakeVercel } from './vercel-fake.ts'
import { vercelWorld, type VercelWorld } from './vercel-world.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-vercel-'))
let w: VercelWorld
type Visitor = Awaited<ReturnType<VercelWorld['visitor']>>
let olive: Visitor
/** The machine the CRM is in right now, and what the door says once it is another one. */
const box = async () => (await w.note())!.box as string
const another = async (than: string) => { await w.wait(async () => (await box()) !== than, `another machine than ${than}`); await inside() }
/** There are several doors, and each looks again every fifteen seconds. */
const inside = () => w.wait(async () => { for (let i = 0; i < 4; i++) if ((await olive('GET', '/api/me')).status !== 200) return false; return true }, 'the way in')
let lastDigits = 5000
const person = async (name: string) => { const p = await olive('POST', '/api/contacts', { firstName: name, email: `${name.toLowerCase()}@example.com`, phone: `+1415555${++lastDigits}` }); expect(p.status, JSON.stringify(p.body)).toBe(200); return p.body.id as string }
const text = (contactId: string, more: object = {}) => olive('POST', '/api/messages', { id: randomUUID(), contactId, channel: 'sms', body: 'Hello', ...more })
const times = (id: string) => w.arrived.filter(a => a.id === id).length
const door = () => [...w.vercel.projects.values()].find(p => p.env.HOMOU_DOOR)!.env

const screens = path.resolve(import.meta.dirname, '../dist/index.html')
let made = false
beforeAll(async () => {
  // Where the tests run before the screens were built, any page will do.
  if (!fs.existsSync(screens)) { fs.mkdirSync(path.dirname(screens), { recursive: true }); fs.writeFileSync(screens, '<html lang="en"></html>'); made = true }
  w = await vercelWorld(dir, { people: 60, texts: 4, from: 40_000, every: 500, big: 6_000_000 }, { QUICK_FOLD: '1' })
  if (process.platform === 'win32') return
  await w.start()
  await w.lock()
}, 120_000)
afterAll(async () => { await w?.end(); if (made) fs.rmSync(path.dirname(screens), { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }) })

describe('The program that goes up', () => {
  it('is all of the server, for Linux, and the same bytes every time', async () => {
    // Where it is run from its source, other things lie next to it. The file can be fetched by whoever knows its name.
    const root = path.resolve(import.meta.dirname, '..'), own = ['server/.env.local', 'cloud/.dev.vars', 'cloud/.wrangler/state.json', 'server/try.log'].map(f => path.join(root, f))
    for (const f of own) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'a key of whoever works on it') }
    const one = await program().finally(() => { for (const f of own) fs.rmSync(f); fs.rmdirSync(path.join(root, 'cloud/.wrangler')) }), tar = gunzipSync(one.file), names: string[] = []
    for (let at = 0; at < tar.length - 1024;) { const size = parseInt(tar.toString('latin1', at + 124, at + 135), 8), end = (from: number, n: number) => tar.toString('utf8', from, from + n).replace(/\0.*$/s, ''); names.push([end(at + 345, 155), end(at, 100)].filter(Boolean).join('/')); at += 512 + Math.ceil(size / 512) * 512 }
    for (const must of ['package.json', 'server/host/online.ts', 'server/db/migrations/meta/_journal.json', 'server/sync/setup.sql', 'host/vercel/main.ts', 'dist/index.html', 'node_modules/hono/package.json', 'node_modules/better-sqlite3/prebuilds/linux-x64.node']) expect(names).toContain(must)
    // Nothing of this computer, of the tests or of Claude Code.
    expect(names.filter(n => /^(data|tests|desktop|\.git)|claude-agent-sdk-|(darwin|win32).*\.node$|electron/.test(n))).toEqual([])
    expect(names.filter(n => /^(server|shared|cloud|host|dist)\/(.*\/)?(\.|[^/]*\.log$)/.test(n))).toEqual([])
    expect(one.file.length).toBeLessThan(40_000_000)
  })
  it('runs next to the database', () => {
    expect(regionFor('eu-central-1', 'America/New_York')).toBe('fra1')
    expect(regionFor(undefined, 'Europe/Berlin')).toBe('fra1')
    expect(regionFor(undefined, 'America/Los_Angeles')).toBe('iad1')
  })
})

describe.skipIf(process.platform === 'win32')('The first thing a new machine does', () => {
  it('gets the program, also when that does not work right away, and starts it once', async () => {
    const at = path.join(dir, 'machine'), from = path.join(dir, 'small'), heard = path.join(dir, 'heard'), door = fs.readFileSync(path.resolve(import.meta.dirname, '../host/vercel/door/api/homou-door.js'), 'utf8')
    fs.mkdirSync(path.join(from, 'host/vercel'), { recursive: true })
    fs.writeFileSync(path.join(from, 'host/vercel/main.ts'), `import fs from 'node:fs'\nfs.appendFileSync(${JSON.stringify(heard)}, process.cwd() + ' ' + process.env.HOMOU_URL + '\\n')`)
    const file = execFileSync('tar', ['czf', '-', '-C', from, 'host']), sum = createHash('sha256').update(file).digest('hex')
    let asked = 0
    // The address leads there a moment later, and the first download is cut off.
    const site = http.createServer((_q, r) => { asked++; if (asked === 1) { r.writeHead(503); r.end('not yet') } else r.end(asked === 2 ? file.subarray(0, 50) : file) })
    await new Promise<void>(done => site.listen(0, '127.0.0.1', done))
    // As it stands in the door. Only the folder is another one, because this computer has just one /tmp.
    const boot = /const BOOT = `([^`]+)`/.exec(door)![1].replaceAll('/tmp/homou', at)
    const run = () => new Promise<number | null>(done => spawn(process.execPath, ['-e', boot], { stdio: 'ignore', env: { PATH: process.env.PATH, HOMOU_APP: `http://127.0.0.1:${(site.address() as AddressInfo).port}/app.tgz#${sum}`, HOMOU_URL: 'https://box.example.com' } as unknown as NodeJS.ProcessEnv }).once('exit', done))
    try {
      expect(await run()).toBe(0)
      expect(asked).toBe(3)
      for (let i = 0; i < 100 && !fs.existsSync(heard); i++) await sleep(50)
      expect(fs.readFileSync(heard, 'utf8')).toBe(`${fs.realpathSync(at)} https://box.example.com\n`)
      // Asked twice for the same machine, the second one finds that somebody was here.
      expect(await run()).not.toBe(0)
      await sleep(500)
      expect(fs.readFileSync(heard, 'utf8').trim().split('\n')).toHaveLength(1)
    } finally { site.close(); site.closeAllConnections() }
  }, 60_000)
})

describe('A domain of one\'s own at Vercel', () => {
  let vc: FakeVercel, made: Made
  beforeAll(async () => {
    vc = await new FakeVercel(path.join(dir, 'names')).start()
    vc.projects.set('prj_1', { id: 'prj_1', name: 'homou', teamId: 'team_pro', paused: false, ssoProtection: null, env: {}, plain: {}, domains: [] })
    made = { token: 'vcp_goodtokengoodtoken1234', account: 'team_pro', address: 'https://homou.vercel.app', parts: { project: 'prj_1' }, more: {} }
    where.api = vc.api
  })
  afterAll(async () => { where.api = 'https://api.vercel.com'; await vc.stop() })
  it('says which record is missing, and works once it is there', async () => {
    expect(await vercel.domain(made, 'crm.example.com')).toEqual({ works: false, records: [{ type: 'CNAME', name: 'crm', value: 'x1.vercel-dns-017.com' }] })
    expect(await vercel.domain(made, 'example.org')).toEqual({ works: false, records: [{ type: 'A', name: '@', value: '216.198.79.1' }] })
    vc.dns.add('crm.example.com')
    expect(await vercel.domain(made, 'crm.example.com')).toEqual({ works: true, records: [] })
    expect(vc.projects.get('prj_1')!.domains.map(d => d.name)).toEqual(['crm.example.com', 'example.org'])
    await vercel.noDomain(made, 'crm.example.com')
    await vercel.noDomain(made, 'crm.example.com')
    expect(vc.projects.get('prj_1')!.domains.map(d => d.name)).toEqual(['example.org'])
  })
  it('asks for the proof when somebody at Vercel has the domain already, and never takes it from another project', async () => {
    vc.claimed.add('crm.example.net')
    expect(await vercel.domain(made, 'crm.example.net')).toEqual({ works: false, records: [{ type: 'TXT', name: '_vercel', value: 'vc-domain-verify=crm.example.net,abc' }, { type: 'CNAME', name: 'crm', value: 'x1.vercel-dns-017.com' }] })
    vc.taken.add('shop.example.com')
    expect((await vercel.domain(made, 'shop.example.com')).problem).toMatch(/already used by another project/)
  })
})

describe('What leaves the program', () => {
  it('waits, also when it is a webhook, and looking something up does not', async () => {
    const real = globalThis.fetch, plain = [http.request, https.request] as const, heard: string[] = [], site = http.createServer((q, r) => { heard.push(q.method!); r.end('ok') })
    await new Promise<void>(done => site.listen(0, '127.0.0.1', done))
    const url = `http://localhost:${(site.address() as AddressInfo).port}/`, may = Promise.withResolvers<void>()
    try {
      gate(() => may.promise)
      const post = fetch(url, { method: 'POST' }), hook = new Promise(done => http.request(new URL(url), { method: 'POST', agent: false }, res => { res.resume(); res.on('end', done) }).end('x'))
      expect((await fetch(url)).status).toBe(200)
      await sleep(200)
      expect(heard).toEqual(['GET'])
      may.resolve()
      await Promise.all([post, hook])
      expect(heard).toEqual(['GET', 'POST', 'POST'])
    } finally { globalThis.fetch = real; [http.request, https.request] = plain; site.close(); site.closeAllConnections() }
  })
})

/** Programs are frozen and killed together with those they started, which Windows does not know. */
const world = describe.skipIf(process.platform === 'win32')
world('Going online at Vercel', () => {
  it('asks for Supabase first', async () => {
    expect((await w.vercelToken()).status).toBe(409)
    expect(w.vercel.projects.size).toBe(0)
    await w.connect()
  })
  it('knows which account can carry it', async () => {
    expect((await w.vercelToken('vcp_someothertoken12345678')).body.error).toMatch(/does not accept this token/)
    expect((await w.vercelToken('sbp_0123456789012345678901234567890123456789')).body.error).toMatch(/Supabase access token/)
    const teams = w.vercel.teams
    w.vercel.teams = teams.slice(1)
    expect((await w.vercelToken()).body.error).toMatch(/free plan/)
    w.vercel.teams = teams
    // The one that cannot carry it is not even offered.
    expect((await w.vercelToken()).body.connected.vercel).toEqual({ account: 'Example Studio' })
  })
  it('makes one project of its own, however often it is cut off, and leaves the others alone', async () => {
    const other = { id: 'prj_other', name: 'example-studio-crm', teamId: 'team_pro', paused: false, ssoProtection: 'as it was', env: { SECRET_OF_OTHERS: 'x' }, plain: {}, domains: [] }
    w.vercel.projects.set(other.id, { ...other })
    // The answer gets lost after it was made, after it was sent up, and Vercel stumbles in between.
    Object.assign(w.vercel.wrong, { 'forget POST /v11/projects': 1, 'POST /v10/projects/*/env': 1, 'forget POST /v13/deployments': 1, 'forget POST /v4/sandboxes': 1 })
    await w.begin(4)
    for (let i = 0; i < 6; i++) { try { await w.until('away'); break } catch (err) { expect(String(err)).not.toMatch(/^Error: Never/); await w.ask('POST', '/host/again', {}) } }
    expect((await w.view()).phase).toBe('away')
    expect(w.vercel.projects.size).toBe(2)
    expect(w.vercel.projects.get('prj_other')).toEqual(other)
    expect(w.vercel.calls.filter(c => /prj_other|example-studio-crm$|^GET \/v\d+\/projects$/.test(c))).toEqual([])
    expect(w.vercel.boxes.size).toBe(1)
    olive = await w.visitor()
  }, 180_000)
  it('has everything there, and the texts that were planned go out from there, once', async () => {
    expect((await olive('GET', '/api/contacts?limit=1')).body.total).toBeGreaterThan(60)
    await w.wait(() => w.arrived.length === 4, 'the planned texts')
    expect(w.arrived.map(a => a.from)).toEqual(['online', 'online', 'online', 'online'])
    // A visitor cannot say that he is somebody else, and strangers get nothing.
    expect((await fetch(`${w.vercel.site}/api/contacts`)).status).toBe(401)
    for (const what of ['where', 'state', 'renew', 'pass']) expect((await fetch(`${w.vercel.site}/api/homou-door?do=${what}`, { headers: { 'x-homou-door': 'x', 'x-homou-to': 'http://127.0.0.1:1' } })).status).toBe(404)
    expect((await fetch(`${w.vercel.box(await box()).url}/_homou/alive`)).status).toBe(404)
  })
  it('takes files that are larger than a function takes, and answers piece by piece', async () => {
    const bytes = Buffer.alloc(9_000_000, 'homou'), up = await olive('POST', '/api/files?name=plan.pdf', undefined, bytes)
    expect(up.status, JSON.stringify(up.body)).toBe(200)
    const back = await fetch(`${w.vercel.site}/api/files/${up.body.id}/content`, { headers: { cookie: '' } })
    expect(back.status).toBe(401)
    expect(w.project.objects.get((w.project.objects.has(up.body.id) ? up.body.id : up.body.path) as string)?.data.length).toBe(9_000_000)
    // More than Supabase takes in one go. It comes back on another machine as it was.
    const large = Buffer.alloc(60_000_000, 'a larger one '), id = (await olive('POST', '/api/files?name=film.mp4', undefined, large)).body.id as string, was = await box()
    await fetch(`${w.vercel.site}/api/homou-door?do=renew`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })
    await another(was)
    w.vercel.signal(await box(), 'SIGKILL')
    const now = await box()
    await w.vercel.cron()
    await another(now)
    const file = path.join(w.vercel.box(await box()).dir, 'files', id)
    expect(fs.readFileSync(file).equals(large)).toBe(true)
    // The live line says something at once, although it never ends.
    const { res } = await olive('GET', '/api/events'), reader = res!.body!.getReader(), first = new TextDecoder().decode((await reader.read()).value)
    expect(first).toMatch(/event: anew/)
    await person('Lively')
    let heard = ''
    while (!heard.includes('contacts')) heard += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
  }, 120_000)
  it('shows what AI writes while it writes', async () => {
    const key = await olive('POST', '/api/ai/connect', { mode: 'key', key: `sk-ant-${'madeupkey'.repeat(6)}` })
    expect(key.status, JSON.stringify(key.body)).toBe(200)
    const from = Date.now(), { status, res } = await olive('POST', '/api/ai/chat', { message: 'Hello' }), when: number[] = [], read = new TextDecoder()
    expect(status).toBe(200)
    let all = ''
    for await (const chunk of res!.body! as unknown as AsyncIterable<Uint8Array>) { const t = read.decode(chunk, { stream: true }); all += t; if (t.includes('delta')) when.push(Date.now() - from) }
    expect(all).toMatch(/event: done/)
    expect(all.replace(/\s/g, '')).toMatch(/One.*word.*after.*the.*other/)
    // Not all of it at the end.
    expect(when.at(-1)! - when[0]).toBeGreaterThan(1_000)
  })
  it('keeps nothing in Supabase that anybody could read', async () => {
    await olive('PATCH', '/api/account', { businessName: 'Example Studio' })
    await sleep(2_500)
    const objects = [...w.supabase.others.values()].flatMap(m => [...m.values()]).map(b => inflateRawSync(b)), note = (await w.note())!
    const all = Buffer.concat([...objects, note.tail ? inflateRawSync(Buffer.from(note.tail, 'base64')) : Buffer.alloc(0)]).toString('latin1')
    expect(all).not.toContain('madeupkeymadeupkey')
    expect(all).not.toContain(door().CRM_MASTER_KEY)
    // Nor in a request that was kept: there is no table for them.
    expect((await w.supabase.byHand(w.project, `select count(*) n from pg_class where relnamespace = 'crm'::regnamespace and relname ~ '^_.*(call|request)'`))[0].n).toBe(0)
  })
})

world('What can go wrong there', () => {
  it('lets nothing leave while Supabase does not answer, and says so', async () => {
    const who = await person('Patient')
    let off = true
    w.supabase.trouble = p => (off && !p.startsWith('/v1') ? 503 : null)
    const id = randomUUID(), sent = text(who, { id })
    await sleep(3_000)
    expect(times(id)).toBe(0)
    off = false
    w.supabase.trouble = null
    expect((await sent).status).toBe(200)
    await w.wait(() => times(id) === 1, 'the text, afterwards')
  })
  it('stays open while Supabase does not answer, and says what is not saved', async () => {
    await inside()
    const answers: number[] = []
    onTestFinished(() => { w.supabase.trouble = null })
    w.supabase.trouble = p => (p.startsWith('/v1') ? null : 503)
    let on = true
    const saving = olive('POST', '/api/contacts', { firstName: 'Later' }).finally(() => { on = false })
    for (const from = Date.now(); on || Date.now() - from < 20_000; await sleep(500)) answers.push((await olive('GET', '/api/me')).status)
    expect(await saving).toMatchObject({ status: 503, body: { error: 'Supabase answers with 503. What you just did is not saved yet. The CRM keeps trying.' } })
    expect(new Set(answers)).toEqual(new Set([200]))
    await w.wait(async () => (await w.view()).problem === 'Supabase answers with 503. Your online CRM keeps its data there, and new things may not be saved until that is solved.', 'the computer says why')
    w.supabase.trouble = null
    await w.wait(async () => { const v = await w.view(); return v.up && !v.problem }, 'it is saved again')
  }, 120_000)
  it('loses nothing when the machine is gone from one moment to the next', async () => {
    const was = await box(), who = await person('Survivor'), id = randomUUID()
    expect((await text(who, { id })).status).toBe(200)
    w.vercel.signal(was, 'SIGKILL')
    await w.vercel.cron()
    await another(was)
    expect((await olive('GET', `/api/contacts/${who}`)).body.firstName).toBe('Survivor')
    expect(times(id)).toBeLessThanOrEqual(1)
    await w.vercel.cron()
    expect(times(id)).toBeLessThanOrEqual(1)
  })
  it('sends nothing when it was frozen in the moment before, and wakes up after it was replaced', async () => {
    const was = await box(), who = await person('Frozen'), id = randomUUID()
    let armed = false, frozen = false
    // The last question before the text leaves. It hears "yes" only when it wakes up.
    w.about = about => { if (about === id) armed = true }
    w.supabase.trouble = (p, call) => { if (armed && !frozen && /rpc\/sync_online$/.test(p) && !call.body.includes('-1')) { frozen = true; w.vercel.signal(was, 'SIGSTOP') } return null }
    void text(who, { id })
    await w.wait(() => frozen, 'the question')
    w.supabase.trouble = null
    await w.vercel.cron()
    await another(was)
    w.vercel.signal(was, 'SIGCONT')
    await sleep(4_000)
    expect(times(id)).toBe(0)
    // Whether it arrived is for a person to look at. Nobody sends it again by itself.
    const all = JSON.stringify((await olive('GET', `/api/messages?contactId=${who}`)).body)
    expect(all).toMatch(/closed while this was sending/)
  }, 120_000)
  it('says why it does not answer when Vercel stands in the way', async () => {
    w.vercel.mine()!.paused = true
    await w.wait(async () => /Vercel has paused the project/.test((await w.view()).problem ?? ''), 'why it does not answer', 40_000)
    w.vercel.mine()!.paused = false
    await w.wait(async () => { const v = await w.view(); return v.up && !v.problem }, 'it answers again', 40_000)
    // No new machine: a trial that is used up, or a bill that is open.
    const was = await box()
    w.vercel.refuse['POST /v4/sandboxes'] = [402, 'payment_required', 'Sandbox usage limit reached']
    w.vercel.signal(was, 'SIGKILL')
    await w.wait(async () => /used up or something has to be paid.*Pro trial/.test((await w.view()).problem ?? ''), 'why no machine starts', 60_000)
    await w.wait(async () => /cannot start right now.*looks again by itself/.test(await (await fetch(w.vercel.site)).text()), 'the page says so to everybody', 30_000)
    delete w.vercel.refuse['POST /v4/sandboxes']
    await w.vercel.cron()
    await another(was)
    await w.wait(async () => { const v = await w.view(); return v.up && !v.problem }, 'it answers again', 40_000)
  }, 180_000)
  it('changes the machine at night without anybody noticing', async () => {
    const was = await box(), answers: number[] = []
    let on = true
    const asking = (async () => { while (on) { answers.push((await olive('GET', '/api/me')).status); await sleep(60) } })(), saving = (async () => { for (let i = 0; on; i++) { answers.push((await olive('POST', '/api/contacts', { firstName: `Night ${i}`, email: `night${i}-${randomUUID().slice(0, 5)}@example.com` })).status); await sleep(150) } })()
    await fetch(`${w.vercel.site}/api/homou-door?do=renew`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })
    await another(was)
    await sleep(1_500)
    on = false
    await Promise.all([asking, saving])
    expect(answers.filter(s => s !== 200)).toEqual([])
    // The old one costs money, so it goes.
    await w.wait(async () => { await w.supabase.byHand(w.project, `update crm._online set value = jsonb_set(value::jsonb, '{since}', to_jsonb((value::jsonb ->> 'since')::bigint - 120000))::text where one`); await w.vercel.cron(); return w.vercel.boxes.size === 1 }, 'only one machine is left')
    // In earnest the old one stays for a minute.
    await inside()
  })
})

world('An update, and the way back', () => {
  it('goes back to a backup there, and the backup is still there on another machine', async () => {
    const { name } = (await olive('POST', '/api/backups', {})).body as { name: string }, who = await person('Afterwards')
    // Backups go up once a minute, and are on no disk but this one until then.
    await w.wait(() => [...w.supabase.others.values()].some(m => [...m.keys()].some(k => k.includes(name))), 'the backup is saved', 80_000)
    const was = await box(), epoch = (await w.note())!.epoch as number
    expect((await olive('POST', `/api/backups/${name}/restore`, {})).status).toBe(200)
    await w.wait(async () => (await w.note())!.epoch > epoch, 'a new start')
    expect(await box()).toBe(was)
    await inside()
    expect((await olive('GET', `/api/contacts/${who}`)).status).toBe(404)
    await fetch(`${w.vercel.site}/api/homou-door?do=renew`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })
    await another(was)
    expect((await olive('GET', `/api/contacts/${who}`)).status).toBe(404)
    await w.wait(async () => ((await olive('GET', '/api/backups')).body as { name: string }[]).some(b => b.name === name), 'the backup on the new machine')
    await olive('DELETE', '/api/hold')
  }, 180_000)
  it('gets the new version of the app from the computer, in the same project', async () => {
    const newer = path.join(dir, 'newer'), root = path.resolve(import.meta.dirname, '..'), was = await box(), projects = [...w.vercel.projects.keys()], who = await person('Early')
    for (const part of ['server', 'shared', 'cloud', 'host', 'tests', 'dist', 'package.json']) fs.cpSync(path.join(root, part), path.join(newer, part), { recursive: true })
    fs.symlinkSync(fs.realpathSync(path.join(root, 'node_modules')), path.join(newer, 'node_modules'))
    const about = JSON.parse(fs.readFileSync(path.join(newer, 'package.json'), 'utf8'))
    fs.writeFileSync(path.join(newer, 'package.json'), JSON.stringify({ ...about, version: '99.0.0' }))
    await w.kill('SIGTERM')
    expect(new Set(Object.values(w.vercel.sizes))).toEqual(new Set([4]))
    expect((await olive('POST', '/api/host/memory', { gb: 2 })).status).toBe(200)
    await another(was)
    w.program = w.vercel.program = newer
    // The token had an end, as the page says it may. The CRM goes on, and the page of the computer takes the next one.
    w.vercel.tokens = new Set(['vcp_anothertokenanother56'])
    await w.start()
    await w.wait(async () => { const v = await w.view(); return v.phase === 'away' && !v.busy && /goes on with the version it has\. This token.*Make a new one/.test(v.problem ?? '') }, 'it asks for a new token')
    await inside()
    expect((await w.ask('POST', '/host/again', { token: 'vcp_goodtokengoodtoken1234' })).body.error).toMatch(/token/)
    expect((await w.ask('POST', '/host/again', { token: 'vcp_anothertokenanother56' })).status).toBe(200)
    await w.wait(async () => { const v = await w.view(); return v.phase === 'away' && !v.busy && v.onlineVersion === '99.0.0' }, 'the new version online')
    await inside()
    expect(await box()).not.toBe(was)
    expect(await w.note()).toMatchObject({ version: '99.0.0', memory: 2 })
    expect(w.vercel.sizes[await box()]).toBe(2)
    expect((await olive('GET', `/api/contacts/${who}`)).body.firstName).toBe('Early')
    expect([...w.vercel.projects.keys()]).toEqual(projects)
  }, 180_000)
  it('brings an update of the data, and an older program never touches it', async () => {
    const was = await box(), people = (await olive('GET', '/api/contacts?limit=1')).body.total as number, folder = path.join(dir, 'migrations'), from = path.resolve(import.meta.dirname, '../server/db/migrations')
    fs.cpSync(from, folder, { recursive: true })
    const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8')), last = journal.entries.at(-1)
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: '9999_from_the_future' })
    fs.writeFileSync(path.join(folder, 'meta/_journal.json'), JSON.stringify(journal))
    // The kind that once took everything along: the table of the people is made anew.
    const db = new Database(':memory:')
    const { STEPS, take } = await import('../server/db/update.ts')
    take(db, STEPS)
    const { sql } = db.prepare(`select sql from sqlite_master where name = 'contacts'`).get() as { sql: string }, extra = db.prepare(`select sql from sqlite_master where tbl_name = 'contacts' and type in ('index', 'trigger') and sql is not null`).all() as { sql: string }[], cut = '--> statement-breakpoint'
    fs.writeFileSync(path.join(folder, '9999_from_the_future.sql'), [sql.replace(/create table\s+[`"]?contacts[`"]?/i, 'CREATE TABLE `__new_contacts`'), 'INSERT INTO __new_contacts SELECT * FROM contacts', 'DROP TABLE contacts', 'ALTER TABLE __new_contacts RENAME TO contacts', 'ALTER TABLE contacts ADD from_the_future text', ...extra.map(e => e.sql)].join(`;\n${cut}\n`))
    w.vercel.more.CRM_MIGRATIONS = folder
    const renew = () => fetch(`${w.vercel.site}/api/homou-door?do=renew`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })
    await renew()
    await another(was)
    const now = await box()
    expect((await olive('GET', '/api/contacts?limit=1')).body.total).toBe(people)
    // Gone right after the update. What is in Supabase is the new one, whole.
    w.vercel.signal(now, 'SIGKILL')
    await w.vercel.cron()
    await another(now)
    expect((await olive('GET', '/api/contacts?limit=1')).body.total).toBe(people)
    expect((await olive('GET', '/api/conversations')).body.length ?? (await olive('GET', '/api/conversations')).body.rows?.length).toBeGreaterThan(0)
    // Somebody puts the older program back.
    delete w.vercel.more.CRM_MIGRATIONS
    const newer = await box()
    await renew()
    await w.wait(async () => (await box()) !== newer, 'the older one')
    await w.wait(async () => { const res = await fetch(`${w.vercel.site}/`); return res.status === 503 && /could not start/.test(await res.text()) }, 'the older one says no')
    w.vercel.more.CRM_MIGRATIONS = folder
    const old = await box()
    await renew()
    await another(old)
    expect((await olive('GET', '/api/contacts?limit=1')).body.total).toBe(people)
  }, 180_000)
  it('comes back with everything, and leaves nothing behind', async () => {
    const people = (await olive('GET', '/api/contacts?limit=1')).body.total as number, files = (await olive('GET', '/api/files')).body.map((f: any) => f.name).sort() as string[]
    // The computer has the older program here, so it says what to do instead of losing something.
    await w.ask('POST', '/host/back', {})
    await expect(w.until('here')).rejects.toThrow(/newer version than this app/)
    await w.kill('SIGTERM')
    Object.assign(w.env, { CRM_MIGRATIONS: w.vercel.more.CRM_MIGRATIONS, PACE: JSON.stringify({ again: 5_000 }) })
    let refused = false
    w.supabase.trouble = (p, call) => { const home = /rpc\/sync_online_swap$/.test(p) && call.body.includes('\\"home\\":true'); refused ||= home; return home ? 503 : null }
    await w.start()
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    await w.wait(() => refused, 'the computer says that it has everything')
    await w.kill('SIGTERM')
    const last = await box()
    w.vercel.signal(last, 'SIGSTOP')
    const late = w.vercel.cron()
    await sleep(5_500)
    w.vercel.signal(last, 'SIGCONT')
    w.supabase.trouble = null
    expect(await (await fetch(`${w.vercel.site}/api/homou-door?do=home`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })).json()).toEqual({ home: true })
    await late
    expect(w.vercel.boxes.size).toBe(0)
    await w.start()
    expect((await w.ask('GET', '/contacts?limit=1')).body.total).toBe(people)
    expect((await w.ask('GET', '/files')).body.map((f: any) => f.name).sort()).toEqual(files)
    expect(new Set(w.arrived.map(a => a.id)).size).toBe(w.arrived.length)
    // Nothing runs there any more, or it would cost money day and night, also when the clock of the door comes by.
    await w.wait(async () => { const v = await w.view(); return v.leftover && !v.runsOn && w.vercel.boxes.size === 0 }, 'no machine is left')
    expect([await w.vercel.cron(), await w.vercel.cron(), w.vercel.boxes.size]).toEqual([{ home: true }, { home: true }, 0])
    await w.wait(async () => /not here any more/.test(await (await fetch(w.vercel.site)).text()), 'the page says so', 20_000)
    expect((await fetch(`${w.vercel.site}/api/contacts`)).status).toBe(503)
    // There once more, in the same place. The machine falls over right after it began, and the next one is just as good.
    const { epoch } = (await w.note())!, projects = [...w.vercel.projects.keys()]
    // It went back to a backup there, so somebody has to say first which data is right.
    expect(await w.begin()).toMatchObject({ status: 409, body: { code: 'apart' } })
    expect((await w.ask('POST', '/supabase/choose', { keep: 'mine', confirm: 'replace' })).status).toBe(200)
    let said: unknown
    await w.wait(async () => { const r = await w.begin(); said = r.body; return r.status === 200 }, 'it begins').catch(err => { throw new Error(`${JSON.stringify(said)} ${err}`) })
    await w.wait(async () => (await w.note())!.epoch > epoch, 'the first machine began')
    expect((await w.note())!.memory).toBe(2)
    w.vercel.signal(await box(), 'SIGKILL')
    await w.vercel.cron()
    const since = Date.now()
    await w.until('away')
    expect(Date.now() - since).toBeLessThan(40_000)
    expect([...w.vercel.projects.keys()]).toEqual(projects)
    olive = await w.visitor()
    await inside()
    expect((await olive('GET', '/api/contacts?limit=1')).body.total).toBe(people)
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    const gone = await w.ask('POST', '/host/remove', {})
    expect(gone.status, JSON.stringify(gone.body)).toBe(200)
    expect([...w.vercel.projects.keys()]).toEqual(['prj_other'])
    expect(w.vercel.boxes.size).toBe(0)
    expect(await w.note()).toBeNull()
    expect([...w.supabase.others.values()].reduce((sum, m) => sum + m.size, 0)).toBe(0)
  }, 300_000)
})
