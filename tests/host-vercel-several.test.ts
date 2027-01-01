import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WorkspaceView } from '../shared/workspaces.ts'
import { vercelWorld, type VercelWorld } from './vercel-world.ts'

const screens = path.resolve(import.meta.dirname, '../dist/index.html')
let w: VercelWorld, olive: Awaited<ReturnType<VercelWorld['visitor']>>, harbor = '', third = '', planned: string[] = [], dir = '', made = false
const at = (id: string) => (id ? `/w/${id}` : ''), all = () => ['', harbor, third]
const box = async (id = '') => (await w.note(id))?.box as string, folder = (name: string, id: string) => path.join(w.vercel.box(name).dir, id && `workspaces/${id}`), pid = (name: string, id: string) => Number(fs.readFileSync(path.join(folder(name, id), 'pid'), 'utf8'))
const total = async (id: string) => (await olive('GET', `${at(id)}/api/contacts?limit=1`)).body?.total as number, totals = (ids = all()) => Promise.all(ids.map(total))
const add = async (id: string, firstName: string) => { const r = await olive('POST', `${at(id)}/api/contacts`, { firstName, phone: `+1415557${1000 + Math.floor(Math.random() * 9000)}` }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.id as string }
const text = (id: string, contactId: string, message: string) => olive('POST', `${at(id)}/api/messages`, { id: message, contactId, channel: 'sms', body: 'Hello' })
const times = (id: string) => w.arrived.filter(a => a.id === id).length, door = () => [...w.vercel.projects.values()].find(p => p.env.HOMOU_DOOR)!.env
const renew = () => fetch(`${w.vercel.site}/api/homou-door?do=renew`, { method: 'POST', headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })
const inn = (ids = all()) => w.wait(async () => { for (let i = 0; i < 4; i++) for (const id of ids) if ((await olive('GET', `${at(id)}/api/me`)).status !== 200) return false; return true }, 'the way in everywhere')
const another = async (than: string, ids = all()) => { for (const id of ids) await w.wait(async () => { const now = await box(id); return now && now !== than && now === await box() }, `another machine than ${than} for "${id}"`); await inn(ids) }
const moving = () => { try { return JSON.parse(fs.readFileSync(path.join(w.data, 'online.json'), 'utf8')) as { phase: string; pack: { parts: number } | null; others: Record<string, { pack: { parts: number } | null }> } } catch { return null } }
const alive = async () => await (await fetch(`${w.vercel.box(await box()).url}/_homou/alive`, { headers: { authorization: `Bearer ${door().HOMOU_DOOR}` } })).json() as { workspaces: string[] }
const hosted = (method: string, what: string, headers: Record<string, string> = {}, to = '') => fetch(`${w.vercel.site}${to}/api/host/${what}`, { method, headers, ...(method === 'POST' && { body: '{}' }) })

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-vercel-several-'))
  if (!fs.existsSync(screens)) { fs.mkdirSync(path.dirname(screens), { recursive: true }); fs.writeFileSync(screens, '<html lang="en"></html>'); made = true }
  if (process.platform === 'win32') return
  w = await vercelWorld(dir, { people: 60, texts: 6, from: 40_000, every: 6_000, big: 3_000_000 }, { QUICK_FOLD: '1' })
  w.env.PACE = JSON.stringify({ again: 5_000 })
  await w.start()
  await w.lock()
  const [one, two] = [await w.another('Harbor', { people: 30, texts: 6, from: 40_000, every: 6_000, big: 3_000_000 }), await w.another('Third', { people: 10, texts: 6, from: 40_000, every: 6_000 })]
  harbor = one.id; third = two.id; planned = [...w.ids, ...one.planned, ...two.planned]
}, 120_000)
afterAll(async () => { await w?.end(); if (made) fs.rmSync(path.dirname(screens), { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }) })

describe.skipIf(process.platform === 'win32')('several workspaces on one machine', () => {
  it('waits until all of them are in Supabase, and says so', async () => {
    const { notes } = (await w.ask('GET', '/host/before?host=vercel')).body as { notes: { key: string; text: string; stop?: boolean }[] }
    for (const [id, name] of [[harbor, 'Harbor'], [third, 'Third']]) expect(notes).toContainEqual({ key: `lacks-${id}`, stop: true, text: expect.stringMatching(new RegExp(`^${name}: .*not in your Supabase yet`)) })
    await w.connect(harbor, third)
    expect((await w.ask('GET', '/host/before?host=vercel')).body.notes.filter((n: { stop?: boolean }) => n.stop)).toEqual([])
  }, 120_000)

  it('leaves nothing running when it is called off while only some of them have begun', async () => {
    const phase = async (id: string) => (await (await hosted('GET', 'state', { authorization: `Bearer ${door().CRM_HOST_KEY}`, 'x-homou-beside': '1', 'x-homou-workspace': id })).json() as { phase: string }).phase
    expect((await w.begin()).status).toBe(200)
    await w.wait(async () => await phase(third) === 'empty', 'the third is there', 120_000)
    w.supabase.trouble = (p, call) => (call.body.includes(`"workspace":"${third}"`) ? 503 : null)
    await w.wait(async () => await phase(harbor) === 'taking', 'the second has begun')
    expect((await w.ask('POST', '/host/cancel', {})).body).toMatchObject({ phase: 'here', leftover: true, runsOn: true })
    w.supabase.trouble = null
    await w.wait(async () => !w.vercel.boxes.size && !(await w.view()).runsOn, 'no machine is left')
    expect(await w.vercel.cron()).toEqual({ home: true })
  }, 300_000)

  it('goes with all of them, however often the computer or the machine falls over', async () => {
    const killedAt = async (what: string, there: (m: NonNullable<ReturnType<typeof moving>>) => boolean) => { await w.wait(() => { const m = moving(); return m && there(m) }, what, 120_000); await w.kill(); await w.start() }
    const parts = (id: string) => moving()?.others[id]?.pack?.parts ?? 0
    expect((await w.begin()).status).toBe(200)
    await killedAt('it is being made', m => m.phase === 'making')
    await killedAt('the first goes', m => m.phase === 'copying' && !!m.pack?.parts)
    await killedAt('the second goes', m => m.phase === 'copying' && parts(harbor) > 0)
    const was = await box()
    w.vercel.signal(was, 'SIGKILL')
    await w.vercel.cron()
    await killedAt('it opens', m => m.phase === 'opening' || m.phase === 'away')
    await w.until('away')
    olive = await w.visitor()
    await inn()
    expect(w.vercel.projects.size).toBe(1)
    expect((await olive('GET', '/api/workspaces')).body.map((x: WorkspaceView) => x.name)).toEqual(['Example Studio', 'Harbor', 'Third'])
    const [first, ...others] = await totals()
    expect(first).toBeGreaterThan(60)
    expect(others).toEqual([30, 10])
  }, 300_000)

  it('keeps each in a place of its own in Supabase, on the one machine', async () => {
    const name = await box()
    expect(await Promise.all(all().map(box))).toEqual([name, name, name])
    const buckets = await w.supabase.byHand(w.project, `select id from storage.buckets where id like 'crm-online%' and not public order by id`)
    expect(buckets.map(b => b.id)).toEqual(['crm-online', ...[harbor, third].map(id => `crm-online-${id}`).sort()])
    for (const id of all()) expect(w.supabase.others.get(`${w.project.ref}/crm-online${id && `-${id}`}`)!.size, id).toBeGreaterThan(0)
  })

  it('lets nobody in who only knows an address, and starts nothing for one that is not there', async () => {
    const folders = () => fs.readdirSync(path.join(folder(w.vercel.history.at(-1)!, ''), 'workspaces')).sort(), before = folders()
    const page = await fetch(`${w.vercel.site}/w/zzzzzzzz/contacts`, { headers: { accept: 'text/html' } }), key = door().CRM_HOST_KEY, says = async (r: Response) => [r.status, (await r.json() as { code?: string }).code]
    expect([page.status, await page.text()]).toEqual([404, expect.stringContaining('There is no workspace at this address')])
    expect(await says(await fetch(`${w.vercel.site}/w/zzzzzzzz/api/me`))).toEqual([404, 'not_found'])
    expect((await fetch(`${w.vercel.site}/w/${harbor}/api/contacts`)).status).toBe(401)
    for (const to of ['', at(harbor)]) for (const pass of ['', 'x'.repeat(43)]) expect((await fetch(`${w.vercel.site}${to}/api/inside/ids`, { method: 'POST', headers: { 'x-crm': '1', 'x-homou-inside': pass } })).status).toBe(404)
    expect(await says(await hosted('GET', 'state', { authorization: 'Bearer nobody', 'x-homou-workspace': harbor }))).toEqual([401, 'locked'])
    expect(await says(await hosted('GET', 'state', { authorization: `Bearer ${key}`, 'x-homou-workspace': 'not-an-id' }))).toEqual([404, 'not_found'])
    expect(await (await hosted('GET', 'state', { authorization: `Bearer ${key}`, 'x-homou-workspace': harbor })).json()).toMatchObject({ phase: 'working', data: expect.any(Number) })
    const machine = w.vercel.box(await box()).url, front = (to: string, headers: Record<string, string> = {}) => fetch(`${machine}${to}`, { headers })
    expect([(await front('/_homou/alive')).status, (await front(`/w/${harbor}/_homou/alive`)).status, (await front('/_homou/file/pid', { 'x-homou-workspace': harbor })).status]).toEqual([404, 404, 404])
    expect((await front('/api/host/state', { authorization: 'Bearer nobody', 'x-homou-beside': '1', 'x-homou-workspace': harbor })).status).toBe(401)
    expect(folders()).toEqual(before)
  })

  it('changes the machine at night, and nobody notices in any of them', async () => {
    const was = await box(), answers: string[] = []
    let on = true
    const asking = all().map(async id => { while (on) { answers.push(`${id} ${(await olive('GET', `${at(id)}/api/me`)).status}`); await sleep(80) } }), saving = [...all(), ...all(), ...all(), ...all()].map(async id => { for (let i = 0; on; i++) { answers.push(`${id} ${(await olive('POST', `${at(id)}/api/contacts`, { firstName: `Night ${i}` })).status}`); await sleep(20) } })
    await renew()
    await another(was)
    await sleep(1_500)
    on = false
    await Promise.all([...asking, ...saving])
    expect(answers.filter(a => !a.endsWith(' 200'))).toEqual([])
    const nights = await Promise.all(all().map(async id => (await olive('GET', `${at(id)}/api/contacts?search=Night&limit=1`)).body.total))
    expect(nights).toEqual(all().map(id => answers.length && nights[all().indexOf(id)]))
    expect(Math.min(...nights)).toBeGreaterThan(3)
    expect(fs.existsSync(folder(await box(), harbor))).toBe(true)
  }, 180_000)

  it('starts one again that fell over, and the others go on meanwhile', async () => {
    const name = await box(), pids = all().map(id => pid(name, id)), who = await add(harbor, 'Survivor')
    process.kill(pids[1], 'SIGKILL')
    expect((await olive('GET', '/api/me')).status).toBe(200)
    await add(third, 'Meanwhile')
    await w.wait(() => pid(name, harbor) !== pids[1], 'it starts again')
    await inn()
    expect((await olive('GET', `${at(harbor)}/api/contacts/${who}`)).body.firstName).toBe('Survivor')
    expect([pid(name, ''), pid(name, third), await box()]).toEqual([pids[0], pids[2], name])
  }, 120_000)

  it('starts one again that hangs, and the others go on meanwhile', async () => {
    const name = await box(), pids = all().map(id => pid(name, id))
    process.kill(pids[2], 'SIGSTOP')
    await add(harbor, 'Meanwhile')
    await w.wait(() => pid(name, third) !== pids[2], 'it starts again')
    await inn()
    expect([pid(name, ''), pid(name, harbor), await box()]).toEqual([pids[0], pids[1], name])
  }, 120_000)

  it('writes for a while, keeps a line open and goes back to a backup in one of them alone', async () => {
    const name = await box(), pids = all().map(id => pid(name, id)), key = await olive('POST', `${at(harbor)}/api/ai/connect`, { mode: 'key', key: `sk-ant-${'madeupkey'.repeat(6)}` })
    expect(key.status, JSON.stringify(key.body)).toBe(200)
    const chat = await olive('POST', `${at(harbor)}/api/ai/chat`, { message: 'Hello' }), read = new TextDecoder(), when: number[] = []
    for await (const chunk of chat.res!.body! as unknown as AsyncIterable<Uint8Array>) if (read.decode(chunk, { stream: true }).includes('delta')) when.push(Date.now())
    expect(when.at(-1)! - when[0]).toBeGreaterThan(1_000)
    const reader = (await olive('GET', `${at(harbor)}/api/events`)).res!.body!.getReader()
    expect(read.decode((await reader.read()).value)).toMatch(/event: anew/)
    await reader.cancel()

    const backup = (await olive('POST', `${at(harbor)}/api/backups`, {})).body.name as string, who = await add(harbor, 'Afterwards'), kept = await add(third, 'Not touched')
    expect((await olive('POST', `${at(harbor)}/api/backups/${backup}/restore`, {})).status).toBe(200)
    await w.wait(() => pid(name, harbor) !== pids[1], 'a new start')
    await inn()
    expect([(await olive('GET', `${at(harbor)}/api/contacts/${who}`)).status, (await olive('GET', `${at(third)}/api/contacts/${kept}`)).status]).toEqual([404, 200])
    expect([pid(name, ''), pid(name, third), await box()]).toEqual([pids[0], pids[2], name])
    await olive('DELETE', `${at(harbor)}/api/hold`)
    const status = async (id: string) => (await olive('GET', `${at(id)}/api/supabase/status`)).body
    await w.wait(async () => (await status(harbor)).problem?.fix === 'choose', 'only the owner knows which data is right')
    expect([(await status('')).problem, (await status(third)).problem]).toEqual([null, null])
    expect((await olive('POST', `${at(harbor)}/api/supabase/choose`, { keep: 'mine', confirm: 'replace' })).status).toBe(200)
    await w.wait(async () => { const s = await status(harbor); return s.phase === 'live' && !s.problem }, 'it is in step again')
  }, 120_000)

  it('says on the computer when one of them does not come up, while the others go on', async () => {
    const name = await box(), was = pid(name, harbor)
    w.supabase.trouble = p => (p.includes(`crm-online-${harbor}`) ? 503 : null)
    process.kill(was, 'SIGKILL')
    await w.wait(async () => /One of your workspaces at Vercel does not answer right now.*others go on/.test((await w.view()).problem ?? ''), 'the page of the computer says so', 120_000)
    await add(third, 'Goes on')
    expect((await olive('GET', '/api/me')).status).toBe(200)
    const from = Date.now(), page = await fetch(`${w.vercel.site}${at(harbor)}/contacts`, { headers: { accept: 'text/html' } })
    expect([page.status, page.headers.get('content-type'), await page.text()]).toEqual([503, 'text/html; charset=utf-8', expect.stringMatching(/http-equiv="refresh".*Your CRM is starting/)])
    expect((await fetch(`${w.vercel.site}/api/me`, { headers: { cookie: `crm=${'x'.repeat(43)}` } })).status).toBe(401)
    expect((await olive('GET', '/api/workspaces')).body.map((x: WorkspaceView) => x.name)).toEqual(['Example Studio', 'Third'])
    expect(Date.now() - from).toBeLessThan(5_000)
    w.supabase.trouble = null
    await inn()
    await w.wait(async () => { const v = await w.view(); return v.up && !v.problem }, 'all is well again', 60_000)
  }, 240_000)

  it('changes the machine also when one of them cannot save, and that one follows', async () => {
    const was = await box()
    w.supabase.trouble = (p, call) => (call.body.includes(`"workspace":"${harbor}"`) ? 503 : null)
    void olive('POST', `${at(harbor)}/api/contacts`, { firstName: 'Not saved' })
    await sleep(1_000)
    await renew()
    await w.wait(async () => await box() !== was && await box(third) !== was, 'the others are on the next machine', 200_000)
    await inn(['', third])
    w.supabase.trouble = null
    await another(was)
    expect(await total(harbor)).toBeGreaterThan(30)
  }, 300_000)

  it('has all of them on the next machine when only the program in front is gone', async () => {
    const was = await box(), pids = all().map(id => pid(was, id)), who = await add(third, 'Behind')
    w.vercel.box(was).child!.kill('SIGKILL')
    await w.wait(() => pids.every(p => { try { process.kill(p, 0); return false } catch { return true } }), 'the others end too')
    await w.vercel.cron()
    await another(was)
    expect((await olive('GET', `${at(third)}/api/contacts/${who}`)).body.firstName).toBe('Behind')
  }, 180_000)

  it('takes one back that somebody else had taken, while the first is still the one', async () => {
    const name = await box(), was = pid(name, third), who = await add(third, 'Kept')
    await w.supabase.byHand(w.project, `update crm_${third}._online set n = n + 1, value = jsonb_set(jsonb_set(value::jsonb, '{by}', '"somebody"'), '{url}', '"http://127.0.0.1:9"')::text where one`)
    await olive('POST', `${at(third)}/api/contacts`, { firstName: 'Lost' })
    await w.wait(async () => pid(name, third) !== was && await box(third) === name && (await w.note(third))!.by !== 'somebody', 'it is back')
    await inn()
    expect([(await olive('GET', `${at(third)}/api/contacts/${who}`)).body.firstName, await box()]).toEqual(['Kept', name])
  }, 120_000)

  it('loses nothing in any of them when the machine is gone from one moment to the next', async () => {
    const was = await box(), sent = await Promise.all(all().map(async id => { const who = await add(id, 'Gone'), message = randomUUID(); expect((await text(id, who, message)).status).toBe(200); return { id, who, message } }))
    w.vercel.signal(was, 'SIGKILL')
    await w.vercel.cron()
    await another(was)
    for (const { id, who, message } of sent) { expect((await olive('GET', `${at(id)}/api/contacts/${who}`)).body.firstName).toBe('Gone'); expect(times(message)).toBeLessThanOrEqual(1) }
  }, 180_000)

  it('sends nothing twice from any of them when it was frozen and wakes up after it was replaced', async () => {
    const was = await box(), who = await add(harbor, 'Frozen'), message = randomUUID()
    let armed = false, frozen = false
    w.about = about => { if (about === message) armed = true }
    w.supabase.trouble = (p, call) => { if (armed && !frozen && /rpc\/sync_in$/.test(p) && call.body.includes('"sync_online"') && !call.body.includes('-1')) { frozen = true; w.vercel.signal(was, 'SIGSTOP') } return null }
    void text(harbor, who, message)
    await w.wait(() => frozen, 'the question')
    w.supabase.trouble = null
    await w.vercel.cron()
    await another(was)
    const { log } = w.vercel.box(was)
    w.vercel.signal(was, 'SIGCONT')
    await sleep(6_000)
    expect(times(message)).toBe(0)
    await add(harbor, 'After the ice')
    expect(await Promise.all(all().map(id => box(id)))).toEqual(all().map(() => w.vercel.history.at(-1)))
    await w.wait(() => fs.readFileSync(log, 'utf8').trim().endsWith('all have stopped'), 'nothing goes on where it woke up late')
    expect(times(message)).toBe(0)
  }, 180_000)

  it('gets the next machine when the one that took over dies right after the old one has stopped', async () => {
    const was = await box()
    let dead = ''
    w.supabase.trouble = (p, call) => { if (!dead && /rpc\/sync_online_swap$/.test(p) && call.body.includes('\\"free\\":true')) { dead = w.vercel.history.at(-1)!; setTimeout(() => w.vercel.signal(dead, 'SIGKILL'), 5) } return null }
    await renew()
    await w.wait(() => dead, 'the old one has stopped')
    w.supabase.trouble = null
    expect(dead).not.toBe(was)
    const { length } = w.vercel.history
    w.vercel.bootMs = 12_000
    w.vercel.box(dead).createdAt -= 120_000
    await w.wait(async () => { await w.vercel.cron(); return w.vercel.history.length > 0 && (await w.note())!.url !== w.vercel.boxes.get(was)?.url && !(await w.note())!.free }, 'the next one', 150_000)
    await another(was)
    w.vercel.bootMs = 0
    expect(w.vercel.history.length - length).toBeLessThanOrEqual(2)
  }, 240_000)

  it('ends with all of them on one machine when two were started at once', async () => {
    const was = await box(), { env } = w.vercel.box(was), call = async (to: string, body: object) => (await fetch(`${w.vercel.api}${to}?teamId=team_pro`, { method: 'POST', headers: { authorization: `Bearer ${[...w.vercel.tokens][0]}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as any, before = await totals()
    await renew()
    const twin = await call('/v4/sandboxes', { name: 'homou-9000', image: 'vcr.vercel.com/vercel/sandbox/node:24', resources: { vcpus: 1, memory: 2048 }, ports: [3000], timeout: 1_000, env: { ...env, HOMOU_BOX: 'homou-9000' } })
    await call(`/v2/sandboxes/sessions/${twin.session.id}/cmd`, { command: 'node', args: [], env: { HOMOU_URL: twin.routes[0].url } })
    await another(was)
    await sleep(3_000)
    await another(was)
    expect(await totals()).toEqual(before)
    if (await box() !== 'homou-9000') {
      w.vercel.box('homou-9000').createdAt -= 10 * 60_000
      await w.vercel.cron()
      expect([...w.vercel.boxes.keys()]).not.toContain('homou-9000')
    }
  }, 240_000)

  it('adds one there with a place of its own, and takes away what was only half made', async () => {
    const added = await olive('POST', `${at(harbor)}/api/workspaces`, { name: 'Born online' }), born = added.body.id as string
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    await add(born, 'Cleo')
    expect([await total(born), (await olive('GET', '/api/workspaces')).body.length]).toEqual([1, 4])
    await w.wait(async () => (await olive('GET', `${at(born)}/api/supabase/status`)).body.phase === 'live', 'it is in step', 30_000)

    const name = await box(), half = 'halfmade'
    let stopped = false
    w.supabase.trouble = (p, call) => { if (!stopped && /rpc\/sync_renew$/.test(p)) stopped = true; if (stopped && call.body.includes('sync_online_swap') && /crm-online|"workspace"/.test(call.body)) { w.vercel.signal(name, 'SIGKILL') } return null }
    void olive('POST', '/api/workspaces', { name: half })
    await w.wait(() => w.vercel.box(name).child!.signalCode, 'it falls over')
    w.supabase.trouble = null
    await w.vercel.cron()
    await another(name, [...all(), born])
    expect((await olive('GET', '/api/workspaces')).body.map((x: WorkspaceView) => x.name)).toEqual(['Example Studio', 'Harbor', 'Third', 'Born online'])
    await w.wait(async () => { const state = await (await hosted('GET', 'state', { authorization: `Bearer ${door().CRM_HOST_KEY}` })).json() as { workspaces: string[] }; return state.workspaces.length === 3 }, 'only what is whole is on the list')
    expect(await total(born)).toBe(1)
    await w.wait(async () => (await alive()).workspaces.sort().join() === [harbor, third, born].sort().join(), 'nothing runs for the half made one')

  }, 240_000)

  it('stops nobody at two gigabytes, however many there are', async () => {
    const name = await box()
    for (const next of ['Fifth', 'Sixth', 'Seventh']) { const r = await olive('POST', '/api/workspaces', { name: next }); expect(r.status, JSON.stringify(r.body)).toBe(200) }
    expect((await olive('GET', '/api/workspaces')).body).toHaveLength(7)
    expect((await olive('GET', '/api/host')).body).toMatchObject({ workspaces: 7, memory: { gb: 2, next: null, problem: null } })
    expect([await box(), new Set(Object.values(w.vercel.sizes))]).toEqual([name, new Set([2])])
  }, 240_000)

  it('comes home with all of them, cut off on the way, and leaves nothing of ours behind', async () => {
    const ids = (await olive('GET', '/api/workspaces')).body.map((x: WorkspaceView) => x.id) as string[], was = await totals(ids)
    expect(ids).toHaveLength(7)
    await w.wait(() => planned.every(id => times(id) === 1), 'every planned text', 120_000)
    await w.ask('POST', '/host/back', {})
    await w.wait(() => moving()?.phase === 'fetching' && (moving()!.others[harbor]?.pack?.parts ?? 0) > 0, 'the second comes', 120_000)
    await w.kill()
    w.vercel.signal(await box(), 'SIGKILL')
    await w.vercel.cron()
    await w.start()
    await w.until('here')
    await w.wait(async () => (await Promise.all(ids.map(async id => (await w.ask('GET', '/contacts?limit=1', undefined, id)).body.total))).join() === was.join(), 'everything is here')
    const people = ids.map(id => { const db = new Database(path.join(w.data, id && `workspaces/${id}`, 'crm.db'), { readonly: true }); try { expect([db.pragma('quick_check', { simple: true }), db.pragma('foreign_key_check')]).toEqual(['ok', []]); return db.prepare('select count(*) from contacts').pluck().get() } finally { db.close() } })
    expect(new Set(w.arrived.map(a => a.id)).size).toBe(w.arrived.length)
    await w.wait(async () => { const v = await w.view(); return v.leftover && !v.runsOn && w.vercel.boxes.size === 0 }, 'no machine is left')

    const kept = async () => ({ files: [...w.supabase.others].filter(([k]) => /crm-files/.test(k)).map(([k, m]) => [k, m.size]), people: await Promise.all(ids.map(async id => (await w.supabase.byHand(w.project, `select count(*)::int n from crm${id && `_${id}`}.contacts`))[0].n)) }), before = await kept()
    expect(before.people).toEqual(people)
    w.supabase.trouble = (p, call) => (call.method === 'GET' && p.endsWith('/storage/v1/bucket') ? 503 : null)
    expect(await w.ask('POST', '/host/remove', {})).toMatchObject({ status: 502, body: { error: expect.stringMatching(/what the online copy kept in your Supabase is still there/) } })
    expect(await w.view()).toMatchObject({ leftover: true, runsOn: false })
    w.supabase.trouble = null
    expect((await w.ask('POST', '/host/remove', {})).status).toBe(200)
    expect([w.vercel.projects.size, await Promise.all(ids.map(id => w.note(id)))]).toEqual([0, ids.map(() => null)])
    expect([...w.supabase.others].filter(([k, m]) => /crm-online/.test(k) && m.size)).toEqual([])
    expect(await kept()).toEqual(before)
  }, 400_000)
})
