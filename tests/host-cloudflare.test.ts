import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPPED, isCapped, isUsedUp, USED_UP } from '../host/cloudflare/limits.ts'
import { sqlite } from '../server/db/index.ts'
import { cloudflare, where } from '../server/host/cloudflare.ts'
import type { Made, Plan } from '../server/host/types.ts'
import { ROOT } from '../server/lib/paths.ts'
import { timing, useFakeCloudflare } from '../server/providers/cloud-setup.ts'
import { FakeHosting } from './host-cloudflare-fake.ts'

let fake: FakeHosting
const INDEX = path.join(ROOT, 'dist/index.html'), built = fs.existsSync(INDEX)
const plan = (more: Partial<Plan> = {}): Plan => ({ token: fake.token, account: fake.account.id, name: 'robin-studio-crm', hostKey: 'k'.repeat(43), masterKey: Buffer.alloc(32, 7).toString('base64'), version: '1.0.0', more: {}, parts: {}, ...more })
const made = (parts: Record<string, string>): Made => ({ token: fake.token, account: fake.account.id, address: '', more: {}, parts })
const put = async (more: Partial<Plan> = {}) => { const kept: Record<string, string>[] = [], done = await cloudflare.put(plan(more), () => {}, p => { kept.push({ ...p }) }); return { ...done, kept } }

beforeAll(() => { timing.retry = 1; if (!built) { fs.mkdirSync(path.dirname(INDEX), { recursive: true }); fs.writeFileSync(INDEX, '<!doctype html><html lang="en"></html>') } })
beforeEach(async () => { fake?.stop(); fake = await new FakeHosting().start(); useFakeCloudflare(fake.url); sqlite.exec('delete from contacts') })
afterAll(() => { fake.stop(); if (!built) fs.rmSync(INDEX) })

describe('putting the CRM online at Cloudflare', () => {
  it('sends one program with its screens, its two objects and its keys, and nothing that has to be ordered', async () => {
    const { address, parts, kept } = await put(), s = fake.scripts.get('robin-studio-crm')!
    expect(address).toBe(`https://robin-studio-crm.${fake.subdomain}.workers.dev`)
    expect(parts).toMatchObject({ worker: 'robin-studio-crm', plan: 'paid' })
    // Written down before it was made.
    expect(kept[0]).toMatchObject({ worker: 'robin-studio-crm' })
    expect([...s.modules.keys()].sort()).toEqual(['files.js', 'program.js', 'reader.js', 'worker.js'])
    expect(s.metadata.migrations).toEqual({ new_tag: 'v1', new_sqlite_classes: ['Crm', 'Reader'] })
    const secrets = s.metadata.bindings.filter((b: { type: string }) => b.type === 'secret_text').map((b: { name: string }) => b.name)
    expect(secrets).toEqual(['CRM_HOST_KEY', 'CRM_MASTER_KEY'])
    expect(new Set(s.metadata.bindings.map((b: { type: string }) => b.type))).toEqual(new Set(['durable_object_namespace', 'plain_text', 'secret_text']))
    expect(s.metadata.observability).toEqual({ enabled: false })
    expect([s.enabled, s.crons]).toEqual([true, ['*/15 * * * *']])
    // The page itself comes from the CRM, which says who may see it.
    expect(Object.keys(s.screens)).not.toContain('/index.html')
    for (const [p, f] of Object.entries(s.screens)) expect(fake.files.get(f.hash)!.body.equals(fs.readFileSync(path.join(ROOT, 'dist', p)))).toBe(true)
    // Neither key is anywhere in the program.
    for (const code of s.modules.values()) expect(code.includes('k'.repeat(43)) || code.includes(plan().masterKey)).toBe(false)
    expect((await cloudflare.status(made(parts)))).toEqual({ up: true, version: '1.0.0' })
  })
  it('brings a new version into the same place, leaves the data alone, and sends only what is new', async () => {
    const { parts } = await put(), files = fake.files.size
    fake.calls.length = 0
    const again = await put({ parts, version: '1.1.0' }), s = fake.scripts.get('robin-studio-crm')!
    expect(again.parts.worker).toBe(parts.worker)
    expect([fake.scripts.size, s.uploads, s.metadata.migrations, s.migration, fake.files.size]).toEqual([1, 2, undefined, 'v1', files])
    expect(fake.calls.filter(c => /assets\/upload$/.test(c))).toEqual([])
    expect((await cloudflare.status(made(parts))).version).toBe('1.1.0')
  })
  it('goes on after a crash and never makes a second one', async () => {
    let kept: Record<string, string> = {}
    fake.cut = /^PUT .*\/scripts\//
    await expect(cloudflare.put(plan(), () => {}, p => { kept = { ...p } })).rejects.toThrow(/Could not reach Cloudflare/)
    expect(fake.scripts.size).toBe(1)
    const { parts } = await put({ parts: kept })
    expect([fake.scripts.size, parts.worker, fake.scripts.get(parts.worker)!.migration]).toEqual([1, 'robin-studio-crm', 'v1'])
    // Not even the name was written down.
    expect((await put()).parts.worker).toBe('robin-studio-crm')
    expect(fake.scripts.size).toBe(1)
  })
  it('leaves alone what has that name already, also another CRM of the same person', async () => {
    fake.add('robin-studio-crm'); fake.add('robin-studio-crm-2', ['homou-crm', 'homou-0000000000000000'])
    const { parts } = await put()
    expect(parts.worker).toBe('robin-studio-crm-3')
    expect([...fake.scripts.values()].map(s => s.uploads)).toEqual([0, 0, 1])
    await cloudflare.remove(made(parts))
    expect([...fake.scripts.keys()]).toEqual(['robin-studio-crm', 'robin-studio-crm-2'])
    // Gone already is fine, and somebody else's is never taken down.
    await cloudflare.remove(made(parts))
    await cloudflare.remove(made({ worker: 'robin-studio-crm', mark: parts.mark }))
    expect(fake.scripts.size).toBe(2)
    expect(await cloudflare.status(made(parts))).toMatchObject({ up: false })
  })
  it('never writes over a Worker the person made in between, and knows its own when the labels are gone', async () => {
    let kept: Record<string, string> = {}
    const keep = (p: Record<string, string>) => { kept = { ...p } }
    // The first try only got as far as the name.
    fake.denied = /assets-upload-session/
    await expect(cloudflare.put(plan(), () => {}, keep)).rejects.toThrow(/permission/)
    fake.denied = null
    const theirs = fake.add('robin-studio-crm', ['their-shop'])
    theirs.modules.set('index.js', 'their code')
    const { parts } = await cloudflare.put(plan({ parts: kept }), () => {}, keep)
    expect([parts.worker, theirs.uploads, [...theirs.modules.keys()], theirs.tags]).toEqual(['robin-studio-crm-2', 0, ['index.js'], ['their-shop']])
    // The empty one Cloudflare makes for the screens is ours, also when the program was refused.
    fake.run = async () => { throw new Error('The program was refused') }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(cloudflare.put(plan({ name: 'other-crm' }), () => {}, keep)).rejects.toThrow()
    fake.run = null
    fake.scripts.get('other-crm')!.tags = []
    delete fake.scripts.get('other-crm')!.migration
    expect((await cloudflare.put(plan({ name: 'other-crm', parts: kept }), () => {}, keep)).parts.worker).toBe('other-crm')
    // Somebody published over it by another way, and the labels went.
    const { parts: ours } = await cloudflare.put(plan({ name: 'third-crm' }), () => {}, keep), s = fake.scripts.get(ours.worker)!
    s.tags = []
    const again = await cloudflare.put(plan({ name: 'third-crm', parts: ours, version: '1.1.0' }), () => {}, keep)
    expect([again.parts.worker, s.uploads, s.metadata.migrations]).toEqual([ours.worker, 2, undefined])
    s.tags = []
    await cloudflare.remove(made(again.parts))
    expect(fake.scripts.has(ours.worker)).toBe(false)
    // Somebody gave it another name there. It is still the one, and is not left running.
    const { parts: moved } = await cloudflare.put(plan({ name: 'fourth-crm' }), () => {}, keep), m = fake.scripts.get(moved.worker)!
    fake.scripts.delete(m.name); m.name = 'renamed'; fake.scripts.set(m.name, m)
    expect((await cloudflare.put(plan({ name: 'fourth-crm', parts: moved }), () => {}, keep)).address).toMatch(/^https:\/\/renamed\./)
    await cloudflare.remove(made(moved))
    expect([fake.scripts.has('renamed'), fake.scripts.has('fourth-crm')]).toEqual([false, false])
    // Deleted there by hand, and somebody else has the name now.
    fake.add(ours.worker, ['their-shop'])
    await cloudflare.remove(made(again.parts))
    expect(fake.scripts.has(ours.worker)).toBe(true)
    await expect(cloudflare.put(plan({ name: 'third-crm', parts: again.parts }), () => {}, keep)).rejects.toThrow(/is not your CRM any more/)
  })
  it('says why nothing works on a used-up day, whoever noticed it', () => {
    for (const said of ['Exceeded allowed rows read in Durable Objects free tier.', USED_UP, `Error: ${USED_UP}`]) expect(isUsedUp(new Error(said)), said).toBe(true)
    expect(isUsedUp(new Error('Exceeded allowed duration in Durable Objects free tier.'))).toBe(true)
    for (const said of ['Network connection lost.', 'Durable Object exceeded its CPU time limit and was reset.', 'Durable Object\'s isolate exceeded its memory limit and was reset.', 'Exceeded the account\'s spending cap for Durable Objects.', CAPPED]) expect(isUsedUp(new Error(said)), said).toBe(false)
    expect([isCapped(new Error('Exceeded the account\'s spending cap for Durable Objects.')), isCapped(new Error(USED_UP))]).toEqual([true, false])
  })
  it('fits into the free plan, and says before the move when it does not', async () => {
    fake.plan = 'free'
    const planThere = () => fake.scripts.get('robin-studio-crm')!.metadata.bindings.find((b: { name: string }) => b.name === 'CRM_PLAN').text
    // Neither a sixth schedule nor more computing time is to be had there. It runs without both.
    fake.crons = true
    expect((await put()).parts.plan).toBe('free')
    expect(fake.scripts.get('robin-studio-crm')!.metadata.limits).toBeUndefined()
    expect(planThere()).toBe('free')
    await cloudflare.remove(made({ worker: 'robin-studio-crm', mark: fake.scripts.get('robin-studio-crm')!.tags[1] }))
    sqlite.exec("with recursive c(i) as (select 1 union all select i + 1 from c where i < 14000) insert into contacts (id, first_name, email, type, additional_emails, additional_phones, dnd, custom, created_at, updated_at) select 'c' || i, 'P' || i, 'p' || i || '@client.test', 'lead', '[]', '[]', '{}', '{}', i, i from c")
    const kept: Record<string, string> = {}
    await expect(cloudflare.put(plan(), () => {}, p => { Object.assign(kept, p) })).rejects.toThrow(/takes 100,000 rows a day.*about \d+,000.*"Workers Paid"/)
    // With the paid plan it goes on in the same place.
    fake.plan = 'paid'
    expect((await put({ parts: kept })).parts).toMatchObject({ worker: 'robin-studio-crm', plan: 'paid' })
    expect(planThere()).toBe('paid')
  })
  it('says what is wrong with a token, and looks at nothing else in the account', async () => {
    expect(await cloudflare.check(fake.token, {})).toEqual({ accounts: [{ id: fake.account.id, name: 'Robin Studio' }] })
    expect(fake.calls).toEqual(['GET /accounts', `GET /accounts/${fake.account.id}/workers/subdomain`])
    expect((await cloudflare.check('cfut_wrong', {})).problem).toMatch(/does not accept this token/)
    fake.denied = /\/workers\//
    expect((await cloudflare.check(fake.token, {})).problem).toMatch(/Workers Scripts \(Edit\)/)
  })
  it('sets up a domain that is at Cloudflare, says when it cannot, and lets go of it', async () => {
    const { parts } = await put(), at = made(parts), answers = vi.fn(async () => false)
    where.answers = answers
    expect(await cloudflare.domains!(at)).toEqual(['example.com', 'shop.example.com'])
    expect(await cloudflare.domain(at, 'crm.shop.example.com')).toEqual({ works: false, records: [] })
    expect(fake.domains).toMatchObject([{ hostname: 'crm.shop.example.com', service: parts.worker, zone_id: 'z2' }])
    answers.mockResolvedValue(true)
    // Asked again while it waits. It is only made once.
    expect(await cloudflare.domain(at, 'crm.shop.example.com')).toEqual({ works: true, records: [] })
    expect(fake.domains).toHaveLength(1)
    expect((await cloudflare.domain(at, 'crm.example.org')).problem).toMatch(/not in your Cloudflare account/)
    fake.records.add('www.example.com')
    expect((await cloudflare.domain(at, 'www.example.com')).problem).toMatch(/DNS record/)
    fake.domains.push({ id: 'x', hostname: 'blog.example.com', service: 'their-blog' })
    expect((await cloudflare.domain(at, 'blog.example.com')).problem).toMatch(/something else/)
    await cloudflare.noDomain(at, 'crm.shop.example.com')
    await cloudflare.noDomain(at, 'blog.example.com')
    expect(fake.domains.map(d => d.hostname)).toEqual(['blog.example.com'])
    // A token from before may not look at domains. One can still be typed.
    fake.denied = /^\/zones/
    expect(await cloudflare.domains!(at)).toEqual([])
    expect(await cloudflare.domain(at, 'crm.example.com')).toEqual({ works: true, records: [] })
    await cloudflare.remove(at)
    expect([fake.scripts.size, fake.domains.length]).toEqual([0, 1])
  })
})
