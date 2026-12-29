import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import type { HostView } from '../shared/host.ts'
import { makeWorld, programAt, type World } from './host-world.ts'

/** What went wrong when two people set out to break running online, each of them with real programs. In every case the CRM is in one place afterwards, and somebody is told. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-mishaps-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const PACE = JSON.stringify({ patience: 1_500, first: 200, up: 20_000, again: 700, why: 500 })

describe('running online, when something goes wrong', () => {
  let w: World
  afterEach(async () => { await w?.end() }, 60_000)
  const view = async () => (await w.ask<HostView>('GET', '/host')).body
  const eventually = async <T>(what: string, fn: () => Promise<T> | T, ms = 40_000): Promise<NonNullable<T>> => { for (const from = Date.now(); Date.now() - from < ms; await sleep(60)) { const got = await Promise.resolve(fn()).catch(() => null); if (got) return got } throw new Error(`Never: ${what}. ${JSON.stringify(w.note())}\n${fs.readFileSync(w.log, 'utf8').slice(-2500)}`) }
  const still = () => eventually('it stands still', async () => { const v = await view(); return !v.busy && v.problem ? v : null })
  const key = () => JSON.parse(fs.readFileSync(path.join(w.dir, 'company/company.json'), 'utf8')) as { id: string; name: string; program: string; env: Record<string, string> }
  /** What the online copy itself says. */
  const there = async () => (await (await fetch(`${w.address}/api/host/state`, { headers: { authorization: `Bearer ${key().env.CRM_HOST_KEY}` } })).json() as { phase: string }).phase
  const goThere = async () => { await w.start(); await w.lock(); await w.begin(); await w.until('away') }
  const use = async (bytes: Buffer, more = '') => { const res = await fetch(`http://localhost:${w.port}/api/host/use-copy?confirm=start%20here${more}`, { method: 'POST', headers: { 'x-crm': '1' }, body: new Uint8Array(bytes) }); return { status: res.status, body: await res.json() as { error?: string; code?: string } } }
  /** Somebody at the company gave the online copy another key. */
  const otherKey = async () => { const c = key(); await w.company('put', { token: 'good-token', id: c.id, name: c.name, program: c.program, env: { ...c.env, CRM_HOST_KEY: 'z'.repeat(43) } }); await eventually('it is back', async () => (await fetch(`${w.address}/api/health`)).ok) }

  it('gives the online copy up only for a file that is whole', async () => {
    w = await makeWorld(path.join(dir, 'file'), { people: 40, texts: 0, big: 1_500_000 })
    await goThere()
    const olive = await w.visitor(true)
    await olive('POST', '/api/contacts', { firstName: 'Made', lastName: 'Online' })
    const { bytes } = await olive('GET', '/api/host/copy'), said = Buffer.from(bytes), at = said.indexOf('"data":') + 7
    // One digit more is a version from the future.
    said[at] = '9'.charCodeAt(0)
    for (const [bad, code] of [[bytes.subarray(0, bytes.length - 200_000), 'damaged'], [Buffer.from('\x89PNG something else'), 'invalid'], [said, 'version']] as const) {
      expect(await use(bad), code).toMatchObject({ status: 400, body: { code } })
      expect(w.note()).toMatchObject({ phase: 'away' })
      expect((await olive('GET', '/api/contacts?search=Made')).body.rows).toHaveLength(1)
    }
    expect((await use(bytes)).status).toBe(200)
    await sleep(500); await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Made')).body.rows).toHaveLength(1)
    expect((await w.company('state')).app).toBeNull()
  }, 90_000)

  it('never starts here while the online copy may go on, whatever the company says', async () => {
    w = await makeWorld(path.join(dir, 'gone'), { people: 20, texts: 5, from: 25_000, every: 500 }, { env: { PACE } })
    await goThere()
    const olive = await w.visitor(true), mine = key().env.CRM_HOST_KEY, giveUp = (gone = false) => w.ask('POST', '/host/give-up', { confirm: 'start here', gone })
    // Neither the token nor the key is good for anything, and it answers.
    await otherKey(); await w.company('token', { token: 'new-token' })
    expect(await giveUp(true)).toMatchObject({ status: 409, body: { code: 'still_there', error: expect.stringContaining('Delete it in your Cloudflare account') } })
    expect(w.note().phase).toBe('away')
    // Nobody answers, which says nothing. Only the owner can know.
    await w.company('wrong', { wrong: { down: 1_000 } })
    expect(await giveUp()).toMatchObject({ status: 409, body: { code: 'unclear' } })
    await w.company('wrong', { wrong: { down: 0 } })
    // The token does not work, but the key does: it stops for good, and stays there locked.
    const c = key()
    await w.company('put', { token: 'new-token', id: c.id, name: c.name, program: c.program, env: { ...c.env, CRM_HOST_KEY: mine } })
    await eventually('it is back', async () => (await olive('GET', '/api/me')).status === 200)
    expect((await giveUp()).body).toMatchObject({ phase: 'here', leftover: true, busy: false })
    expect((await olive('GET', '/')).body).toContain('not here any more')
    // From this very moment nothing goes out by itself.
    expect((await w.ask('GET', '/hold')).body).toMatchObject({ waiting: { messages: 5 } })
    expect((await w.ask('DELETE', '/hold')).status).toBe(200)
    await eventually('all texts are out', () => w.arrived.length >= 5)
    await sleep(3_000)
    expect(w.arrived.map(a => a.from)).toEqual(Array(5).fill('home'))
    // Deleted there by hand, so the settings can forget it without any token.
    expect((await w.ask('POST', '/host/remove', {})).status).toBe(502)
    await w.company('gone')
    expect((await w.ask('POST', '/host/remove', {})).body).toMatchObject({ leftover: false, address: null })
  }, 120_000)

  it('says what is wrong when the .key file is gone, and there is a way out', async () => {
    w = await makeWorld(path.join(dir, 'key'), { people: 20, texts: 0 }, { env: { PACE } })
    await goThere()
    const olive = await w.visitor(true)
    await olive('POST', '/api/contacts', { firstName: 'Made', lastName: 'Online' })
    const { bytes } = await olive('GET', '/api/host/copy')
    await w.kill(); fs.rmSync(path.join(w.data, '.key')); await w.start()
    expect(await view()).toMatchObject({ phase: 'away', busy: false, problem: expect.stringMatching(/\.key file.*missing.*Download a copy.*delete it at Cloudflare/) })
    for (const what of ['back', 'again', 'way-in']) expect(await w.ask('POST', `/host/${what}`, {}), what).toMatchObject({ status: 409, body: { code: 'key_lost' } })
    expect(await view()).toMatchObject({ phase: 'away', busy: false })
    expect((await use(bytes)).body).toMatchObject({ code: 'still_there' })
    await w.company('gone')
    expect((await use(bytes)).status).toBe(200)
    await sleep(500); await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Made')).body.rows).toHaveLength(1)
    expect(await view()).toMatchObject({ leftover: false })
  }, 90_000)

  it('goes on online by itself when the computer never comes back with the update', async () => {
    const old = programAt(path.join(dir, 'cut-old'), '0.9.0'), next = programAt(path.join(dir, 'cut-next'), '2.0.0')
    w = await makeWorld(path.join(dir, 'cut'), { people: 20, texts: 3, from: 20_000, every: 500 }, { program: old, env: { QUIET: '5000' } })
    await goThere()
    await w.kill(); w.program = next
    await w.company('wrong', { slow: 60_000 })
    await w.start()
    await eventually('it stopped for the update', async () => await there() === 'paused')
    await w.kill()
    // Nobody signs in, and nobody asks with the key.
    await eventually('the planned texts go out', () => w.arrived.length === 3)
    expect(new Set(w.arrived.map(a => a.from))).toEqual(new Set(['online']))
    // The computer is there after all, and does what it had begun.
    await w.company('wrong', { slow: 0 })
    await w.start()
    await eventually('the new version', async () => { const v = await view(); return v.phase === 'away' && v.onlineVersion === '2.0.0' && !v.busy })
    expect(await there()).toBe('working')
    await sleep(1_000)
    expect(w.arrived).toHaveLength(3)
  }, 120_000)

  it('says that the online copy stands still when the line goes away in an update, and finishes by itself once it is back', async () => {
    const old = programAt(path.join(dir, 'line-old'), '0.9.0'), next = programAt(path.join(dir, 'line-next'), '2.0.0')
    w = await makeWorld(path.join(dir, 'line'), { people: 20, texts: 0 }, { program: old, env: { PACE } })
    await goThere()
    await w.kill(); w.program = next
    await w.company('wrong', { wrong: { before: 1 }, slow: 2_500 })
    await w.start()
    await eventually('it stopped for the update', async () => await there() === 'paused')
    // The computer has heard that, and is sending the new version up.
    await sleep(800)
    await w.company('wrong', { wrong: { down: 100_000 } })
    const { phase, problem } = await still()
    expect(phase).toBe('updating')
    expect(problem).not.toContain('goes on with the version it has')
    await w.company('wrong', { wrong: { down: 0 }, slow: 0 })
    await eventually('the new version, without a click', async () => { const v = await view(); return v.phase === 'away' && v.onlineVersion === '2.0.0' && !v.busy })
    expect(await there()).toBe('working')
  }, 120_000)

  it('brings the new version up also when the line was not there yet at the start', async () => {
    const old = programAt(path.join(dir, 'late-old'), '0.9.0'), next = programAt(path.join(dir, 'late-next'), '2.0.0')
    w = await makeWorld(path.join(dir, 'late'), { people: 20, texts: 0 }, { program: old, env: { PACE } })
    await goThere()
    await w.kill(); w.program = next
    await w.company('wrong', { wrong: { down: 100_000 } })
    await w.start()
    await sleep(2_000)
    expect(await view()).toMatchObject({ phase: 'away', busy: false })
    await w.company('wrong', { wrong: { down: 0 } })
    await eventually('the new version, without a click', async () => { const v = await view(); return v.phase === 'away' && v.onlineVersion === '2.0.0' && !v.busy })
  }, 60_000)

  it.each(['copying', 'opening'])('finishes the move when the app got its next version in the middle of it, while %s', async phase => {
    const old = programAt(path.join(dir, `${phase}-old`), '0.9.0'), next = programAt(path.join(dir, `${phase}-next`), '2.0.0', { '9998_more': 'ALTER TABLE `contacts` ADD `nickname` text;' })
    w = await makeWorld(path.join(dir, phase), { people: 30, texts: 0, big: 9_000_000 }, { program: old })
    await w.start(); await w.lock()
    const { total } = (await w.ask('GET', '/contacts?limit=1')).body
    await w.begin()
    for (let n = w.note(); n.phase !== phase || !n.pack?.parts; n = w.note()) { expect(n.phase).not.toBe('away'); await sleep(2) }
    await w.kill(); w.program = next; await w.start()
    await eventually('it runs online, with the next version', async () => { const v = await view(); return v.phase === 'away' && !v.busy && v.onlineVersion === '2.0.0' })
    expect((await (await w.visitor(true))('GET', '/api/contacts?limit=1')).body.total).toBe(total)
    expect((await w.company('state')).made).toBe(1)
  }, 90_000)

  it('gets back to its CRM after somebody changed the key at the company', async () => {
    w = await makeWorld(path.join(dir, 'locked'), { people: 20, texts: 0 }, { env: { PACE } })
    await goThere()
    await otherKey()
    expect((await w.ask('POST', '/host/way-in', {})).body.link).toMatch(/join#/)
    await otherKey()
    await eventually('the page says so', async () => /its key was changed there/.test((await view()).problem ?? ''))
    await w.ask('POST', '/host/again', {})
    await eventually('it answers again', async () => { const v = await view(); return v.phase === 'away' && !v.busy && v.up && !v.problem })
    await otherKey()
    const olive = await w.visitor(true)
    await olive('POST', '/api/contacts', { firstName: 'Made', lastName: 'Online' })
    await w.ask('POST', '/host/back', {})
    await w.until('here')
    expect((await w.ask('GET', '/contacts?search=Made')).body.rows).toHaveLength(1)
  }, 90_000)

  it('takes a new token on the page that says it needs one', async () => {
    const old = programAt(path.join(dir, 'token-old'), '0.9.0'), next = programAt(path.join(dir, 'token-next'), '2.0.0')
    w = await makeWorld(path.join(dir, 'token'), { people: 20, texts: 0 }, { program: old, env: { PACE } })
    await goThere()
    await w.company('token', { token: 'new-token' })
    await w.kill(); w.program = next; await w.start()
    expect(await still()).toMatchObject({ phase: 'away', problem: expect.stringMatching(/goes on with the version it has/) })
    expect(await there()).toBe('working')
    expect(await w.ask('POST', '/host/again', { token: 'another-one' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('token') } })
    expect((await w.ask('POST', '/host/again', { token: 'new-token' })).status).toBe(200)
    await eventually('the new version', async () => { const v = await view(); return v.phase === 'away' && v.onlineVersion === '2.0.0' && !v.busy })
    // And that is the one it is taken away with.
    await w.ask('POST', '/host/back', {}); await w.until('here')
    expect((await w.ask('POST', '/host/remove', {})).body).toMatchObject({ leftover: false })
  }, 120_000)

  it('says that the disk is full, also when not even that can be written down, and goes on once there is room', async () => {
    const full = path.join(dir, 'full')
    w = await makeWorld(path.join(dir, 'disk'), { people: 20, texts: 0, big: 6_000_000 }, { env: { PACE, FULL: full } })
    await goThere()
    await w.ask('POST', '/host/back', {})
    await eventually('it comes back', () => { const n = w.note(); return n.phase === 'fetching' && n.pack!.parts > 0 })
    fs.writeFileSync(full, '')
    expect(await still()).toMatchObject({ phase: 'fetching', problem: expect.stringContaining('disk of this computer is full') })
    fs.rmSync(full)
    await w.until('here')
  }, 90_000)

  it('lets an owner in after the silence, also when the host puts the program away in between', async () => {
    w = await makeWorld(path.join(dir, 'quiet'), { people: 20, texts: 0, big: 6_000_000 }, { env: { QUIET: '20000' } })
    await goThere()
    const olive = await w.visitor(true)
    await w.ask('POST', '/host/back', {})
    await eventually('it comes back', () => { const n = w.note(); return n.phase === 'fetching' && n.pack!.parts > 0 })
    await w.kill()
    const from = Date.now()
    for (const at of [3_000, 6_000]) { await sleep(from + at - Date.now()); await w.company('kill'); await sleep(200); expect(await eventually('it is up again', async () => { const { status } = await olive('GET', '/api/me'); return status === 502 ? null : status })).toBe(503) }
    await sleep(from + 21_500 - Date.now())
    // Taken home and not updated, so it does not go on without being told to.
    expect((await olive('GET', '/api/contacts')).status).toBe(503)
    expect((await olive('GET', '/api/me')).status).toBe(200)
  }, 60_000)

  it('tells the automations what was changed by hand right before the program ended', async () => {
    w = await makeWorld(path.join(dir, 'undo'), { people: 5, texts: 0 }, { env: { CRM_UNDO_MS: '6000' } })
    await w.start()
    const must = async (method: string, to: string, body?: unknown) => { const r = await w.ask(method, to, body); expect(r.status, `${method} ${to} ${JSON.stringify(r.body)}`).toBe(200); return r.body }
    const pipeline = (await must('GET', '/pipelines'))[0], [first, second] = pipeline.stages, person = (await must('GET', '/contacts?search=Person&limit=1')).rows[0], calendar = (await must('GET', '/calendars'))[0]
    const flow = async (name: string, trigger: object) => { const tag = await must('POST', '/tags', { name }), f = await must('POST', '/workflows', { name, graph: { triggers: [{ id: 'one', ...trigger }], steps: [{ id: 'two', type: 'add_tag', config: { tag: name, tagId: tag.id, tagIds: [tag.id], tags: [name] } }] } }); await must('POST', `/workflows/${f.id}/publish`, {}) }
    await flow('moved on', { type: 'stage_changed', config: { stageId: second.id } })
    await flow('called off', { type: 'appointment_status', config: { status: 'cancelled' } })
    const deal = await must('POST', '/opportunities', { name: 'A deal', contactId: person.id, pipelineId: pipeline.id, stageId: first.id }), visit = await must('POST', '/appointments', { calendarId: calendar.id, contactId: person.id, startAt: Date.now() + 86_400_000 })
    await sleep(500)
    await must('PATCH', `/opportunities/${deal.id}`, { stageId: second.id })
    await must('PATCH', `/appointments/${visit.id}`, { status: 'cancelled' })
    const tags = async () => (await must('GET', `/contacts/${person.id}`)).tags.map((t: { name: string }) => t.name).sort()
    expect(await tags()).not.toContain('moved on')
    await w.kill(); await w.start()
    await eventually('both tags', async () => { const t = await tags(); return t.includes('moved on') && t.includes('called off') }, 15_000)
  }, 60_000)
})
