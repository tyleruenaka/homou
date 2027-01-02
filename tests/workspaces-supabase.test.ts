import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SupabaseStatus } from '../shared/sync.ts'
import type { WorkspaceView } from '../shared/workspaces.ts'
import { freePort } from './host-world.ts'
import { FakeSupabase } from './supabase-fake.ts'

vi.hoisted(() => { process.env.CRM_WORKSPACE = 'ab12cd34' })
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })
const { DATA } = await import('../server/db/update.ts'), { newSecret, schemaOf, setupSql, tableList, VERSION, wholeSetup } = await import('../server/sync/supabase.ts')

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-shared-'))), fake = await new FakeSupabase().start(), SOON = { timeout: 90_000, interval: 250 }
type Project = Awaited<ReturnType<FakeSupabase['addProject']>>
const running: { stop(): Promise<void> }[] = []
afterAll(async () => { await Promise.all(running.map(c => c.stop())); await fake.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) })

describe('the schema of another workspace', () => {
  const ME = 'ab12cd34', secret = newSecret(), quoted = (v: unknown) => `$x$${JSON.stringify(v)}$x$::jsonb`
  let project: Project
  const call = async (name: string, p: object | undefined, key = project.secret, schema = 'crm') => { const res = await fetch(`${fake.url}/project/${project.ref}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json', 'content-profile': schema }, body: JSON.stringify({ p }) }), said = await res.text(); return { status: res.status, body: said ? JSON.parse(said) : null } }
  const into = async (name: string, p?: object, workspace: string | null = ME) => (await call('sync_in', { workspace, name, p: p && { data: DATA, ...p } })).body
  const list = async () => (await call('sync_workspaces', {})).body
  const settings = { t: 'settings', rows: [{ key: 'account', value: { businessName: 'Harbor Cafe' }, secret: false, updated_at: 1, _at: 5 }] }, tag = (name: string) => ({ t: 'tags', rows: [{ id: name, name, color: '#000000', description: null, created_at: 1, _at: 5 }] })
  beforeAll(async () => {
    project = await fake.addProject()
    await project.db.transaction(async tx => { await tx.exec('set local role project_owner'); await tx.exec(`${setupSql('')}\nselect crm.sync_upgrade(${quoted({ fresh: true, data: DATA, ...tableList() })}); insert into crm._keys (hash) select encode(sha256(convert_to('${secret}', 'utf8')), 'hex')`) })
    project.schemas = project.known = 'public,crm'
  })

  it('is made without a token, by whoever may renew the functions', async () => {
    expect(await call('sync_renew', { secret: 'guess', sql: wholeSetup() })).toMatchObject({ body: { code: '42501' } })
    expect((await call('sync_renew', { secret, sql: wholeSetup() })).body).toBe(VERSION)
    expect((await call('sync_renew', { secret, sql: wholeSetup() })).body).toBe(VERSION)
    expect(await into('sync_about')).toMatchObject({ version: VERSION, data: DATA, rows: 0, tables: tableList().tables.length })
    expect(await fake.byHand(project, 'select id, public from storage.buckets')).toEqual([{ id: `crm-files-${ME}`, public: false }])
  })
  it('is the same as the first one, names only itself and has a lock of its own', async () => {
    const functions = async (schema: string) => (await fake.byHand(project, `select proname, pg_get_functiondef(oid) def from pg_proc where pronamespace = '${schema}'::regnamespace order by 1`)).map(f => f.def as string)
    const [first, own] = [await functions('crm'), await functions(schemaOf(ME))]
    expect(own.map(f => f.replaceAll(schemaOf(ME), 'crm').replaceAll(String(parseInt(ME, 36)), '74610001'))).toEqual(first)
    expect(own.filter(f => /\bcrm\b|74610001/.test(f))).toEqual([])
  })
  it('sends and brings through the first one, and neither sees anything of the other', async () => {
    const [first, own] = [(await call('sync_about', undefined)).body, await into('sync_about')], pull = { data: DATA, device: 'a', name: 'A', after: 0, limit: 500, say: 'hold', all: true }
    const push = (epoch: string, ...put: object[]) => ({ data: DATA, device: 'a', epoch, base: 0, no: 1, put, drop: [] })
    expect((await call('sync_push', push(first.epoch, tag('one')))).body).toMatchObject({ behind: [], waits: [] })
    expect(await into('sync_push', push(own.epoch, settings, tag('two')))).toMatchObject({ behind: [], waits: [] })
    expect((await call('sync_pull', { ...pull, epoch: first.epoch })).body.rows.map((r: any) => r.row.name)).toEqual(['one'])
    expect((await into('sync_pull', { ...pull, epoch: own.epoch })).rows.map((r: any) => r.row.name ?? r.row.key)).toEqual(['account', 'two'])
    expect(await into('sync_pull', { ...pull, epoch: first.epoch })).toEqual({ epoch: own.epoch })
    expect(await into('sync_rows', { table: 'settings', like: { key: 'account' } })).toMatchObject([{ value: { businessName: 'Harbor Cafe' } }])
  })
  it('is on the list once all of it is there, and never one of somebody else', async () => {
    expect(await list()).toEqual([])
    expect(await into('sync_complete', {})).toBeNull()
    expect(await list()).toEqual([{ id: ME, name: 'Harbor Cafe' }])
    await fake.byHand(project, 'create schema crm_00000000')
    await project.db.exec(`create schema "crm_No Good"; create schema crm_11111111; create table crm_11111111._meta (complete boolean); insert into crm_11111111._meta values (true); create table crm_11111111.settings (key text, value jsonb); insert into crm_11111111.settings values ('account', '{}'); grant usage on schema crm_11111111 to service_role; grant select on all tables in schema crm_11111111 to service_role`)
    expect(await list()).toEqual([{ id: ME, name: 'Harbor Cafe' }])
    for (const id of ['00000000', '11111111']) expect(await into('sync_about', undefined, id)).toMatchObject({ code: '42P01' })
  })
  it('lets in nobody but the secret key, and only to functions that are meant for it', async () => {
    for (const id of ['ab12cd3', 'AB12CD34', '', null, `x'; drop schema crm; --`]) expect(await into('sync_about', undefined, id)).toMatchObject({ code: '42P01' })
    for (const name of ['_now', '_rights', 'sync_in', 'sync_nothing', '', `sync_about(); --`]) expect(await into(name, {}), name).toMatchObject({ code: 'PGRST202' })
    expect(await into('sync_renew', { secret, sql: 'select 1' })).toMatchObject({ code: '42501' })
    expect(await into('sync_rows', { table: '_keys' })).toMatchObject({ code: '42501' })
    expect((await call('sync_in', { workspace: ME, name: 'sync_about' }, project.publishable)).status).toBe(401)
    for (const role of ['anon', 'authenticated']) for (const sql of [`select crm.sync_in('{}')`, `select crm.sync_workspaces('{}')`, `select ${schemaOf(ME)}.sync_about()`, `select * from ${schemaOf(ME)}.tags`]) await expect(fake.as(project, role, sql), `${role} ${sql}`).rejects.toThrow(/permission denied/)
    expect(await call('sync_about', undefined, project.secret, schemaOf(ME))).toMatchObject({ status: 406 })
  })
  it('is emptied alone, and is not on the list until it is filled again', async () => {
    const { epoch } = await into('sync_about')
    expect((await into('sync_reset', {})).epoch).not.toBe(epoch)
    expect([await list(), (await into('sync_about')).rows, (await call('sync_about', undefined)).body.rows]).toEqual([[], 0, 1])
  })
})

async function computer(name: string) {
  const data = path.join(dir, name), home = path.join(dir, `${name}-home`), port = await freePort(), file = (id: string) => path.join(data, id && `workspaces/${id}`, 'crm.db')
  fs.mkdirSync(home, { recursive: true })
  let server: ChildProcess, said = ''
  const ask = async (id: string, method: string, address: string, body?: unknown) => { const res = await fetch(`http://localhost:${port}${id && `/w/${id}`}/api${address}`, { method, headers: { 'x-crm': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: await res.json() as any } }
  const c = {
    data, ask, file, said: () => said, at: (id: string) => `http://localhost:${port}${id && `/w/${id}`}`,
    start: async () => {
      said = ''
      const mine = server = spawn(process.execPath, ['--import', './tests/host-sink.ts', 'server/index.ts'], { cwd: path.resolve(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home, USERPROFILE: home, SHELL: '/bin/sh', VITEST: '', CRM_WORKSPACE: '', CRM_DB_MEMORY: '', CRM_DATA_DIR: data, CRM_PORT: String(port), CRM_TEAM_PORT: String(port + 2), SUPABASE: fake.url } })
      await new Promise<void>((done, fail) => { mine.stdout!.on('data', d => { said += d; if (/is running/.test(said)) done() }); mine.stderr!.on('data', d => { said += d }); mine.once('exit', () => fail(new Error(said))) })
    },
    stop: () => new Promise<void>(done => { if (server.exitCode !== null || server.signalCode !== null) return done(); server.once('exit', () => done()); server.kill('SIGTERM') }),
    since: async () => (await ask('', 'GET', '/health').catch(() => null))?.body.since as number | undefined,
    workspaces: async () => ((await ask('', 'GET', '/workspaces')).body as WorkspaceView[]).map(w => w.name),
    idOf: async (called: string) => ((await ask('', 'GET', '/workspaces')).body as WorkspaceView[]).find(w => w.name === called)!.id,
    names: async (id: string) => ((await ask(id, 'POST', '/contacts/query', {})).body.rows as { firstName: string }[])?.map(r => r.firstName).sort(),
    add: async (id: string, firstName: string) => { expect((await ask(id, 'POST', '/contacts', { firstName })).status).toBe(200) },
    make: async (called: string) => (await ask('', 'POST', '/workspaces', { name: called })).body.id as string,
    status: async (id: string) => (await ask(id, 'GET', '/supabase/status')).body as SupabaseStatus,
    sync: async (id: string) => (await ask(id, 'POST', '/supabase/sync')).body as SupabaseStatus,
    inside: <T>(id: string, job: (db: Database.Database) => T): T => { const db = new Database(file(id)); try { return job(db) } finally { db.close() } },
  }
  running.push(c)
  await c.start()
  return c
}
type Computer = Awaited<ReturnType<typeof computer>>

describe('workspaces on two computers with one Supabase', () => {
  let a: Computer, b: Computer, project: Project, token = '', cafe = '', own = ''
  const there = async (id: string) => (await fake.byHand(project, `select first_name from ${schemaOf(id)}.contacts order by 1`)).map(r => r.first_name as string)
  const live = (c: Computer, ...ids: string[]) => expect.poll(async () => Promise.all(ids.map(async id => { const s = await c.sync(id); return [s.phase, s.waiting, s.problem?.message ?? null] })), SOON).toEqual(ids.map(() => ['live', 0, null]))
  beforeAll(async () => {
    project = await fake.addProject('Shared')
    token = fake.addToken()
    a = await computer('a')
    await a.ask('', 'PATCH', '/account', { businessName: 'Northwind', ownerName: 'Robin Park', ownerEmail: 'robin@example.com' })
    await a.add('', 'Ava')
    cafe = await a.make('Harbor Cafe')
    await a.add(cafe, 'Ben')
  })

  it('is connected in the first one, and the others follow by themselves', async () => {
    for (const route of ['connect', 'look', 'projects', 'token', 'disconnect']) expect(await a.ask(cafe, 'POST', `/supabase/${route}`, { token, ref: project.ref })).toMatchObject({ status: 409, body: { code: 'shared' } })
    expect((await a.status(cafe)).project).toBeNull()
    expect((await a.ask('', 'POST', '/supabase/connect', { token, ref: project.ref })).body.project.name).toBe('Shared')
    await live(a, '', cafe)
    expect([await there(''), await there(cafe)]).toEqual([['Ava'], ['Ben']])
    expect((await a.status(cafe)).project).toMatchObject({ name: 'Shared', schema: schemaOf(cafe) })
    expect(project.schemas).toBe('public,graphql_public,crm')
    expect((await a.ask(cafe, 'GET', '/setup')).body.connected.supabase).toBe(true)
  })
  it('keeps what is changed in one apart from the other, in both directions and with its files', async () => {
    await a.add(cafe, 'Cleo')
    await a.add('', 'Dora')
    await fake.byHand(project, `insert into ${schemaOf(cafe)}.contacts (first_name) values ('By hand')`)
    for (const id of ['', cafe]) expect((await fetch(`${a.at(id)}/api/files?name=${id || 'first'}.txt`, { method: 'POST', headers: { 'x-crm': '1' }, body: `file of ${id}` })).status).toBe(200)
    await live(a, '', cafe)
    expect([await a.names(''), await a.names(cafe), await there(''), await there(cafe)]).toEqual([['Ava', 'Dora'], ['Ben', 'By hand', 'Cleo'], ['Ava', 'Dora'], ['Ben', 'By hand', 'Cleo']])
    const bytes = () => [[...project.objects.values()].map(o => String(o.data)), [...fake.others.get(`${project.ref}/crm-files-${cafe}`)?.values() ?? []].map(String)]
    await expect.poll(bytes, SOON).toEqual([['file of '], [`file of ${cafe}`]])
  })
  it('passes "Test it" in each', async () => {
    for (const id of ['', cafe]) {
      expect((await a.ask(id, 'POST', '/connections/supabase/test', { kind: 'check' })).status).toBe(200)
      const test = async () => (await a.ask(id, 'GET', '/connections/cards')).body.find((c: { key: string }) => c.key === 'supabase').test
      await expect.poll(async () => (await test()).state, SOON).not.toBe('running')
      expect((await test()).steps.map((s: { state: string; text: string }) => [s.state, s.text]), id).toEqual((await test()).steps.map((s: { text: string }) => ['ok', s.text]))
    }
  })
  it('all come to a second computer, which keeps one that is only there', async () => {
    b = await computer('b')
    await b.add('', 'Zoe')
    own = await b.make('Only on B')
    await b.add(own, 'Omar')
    b.inside('', db => db.prepare(`insert into member_logins (member_id, password) values ('owner', 'login of b')`).run())
    expect((await b.ask('', 'POST', '/supabase/look', { token, ref: project.ref })).body.found).toMatchObject({ people: 5, workspaces: 2 })
    expect(await b.ask('', 'POST', '/supabase/connect', { token, ref: project.ref })).toMatchObject({ status: 409, body: { code: 'has_crm' } })
    expect((await b.ask('', 'POST', '/supabase/connect', { token, ref: project.ref, keep: 'theirs' })).status).toBe(200)
    await expect.poll(b.workspaces, SOON).toEqual(expect.arrayContaining(['Northwind', 'Harbor Cafe', 'Only on B']))
    expect(await b.idOf('Harbor Cafe')).toBe(cafe)
    await live(b, '', cafe, own)
    expect([await b.names(''), await b.names(cafe), await b.names(own), await there(own)]).toEqual([['Ava', 'Dora'], ['Ben', 'By hand', 'Cleo'], ['Omar'], ['Omar']])
    expect(b.inside(cafe, db => db.prepare('select member_id, password from member_logins').all())).toEqual([{ member_id: 'owner', password: 'login of b' }])
    expect((await b.ask(cafe, 'GET', '/account')).body).toMatchObject({ businessName: 'Harbor Cafe', ownerName: 'Robin Park' })
    expect((await b.ask(cafe, 'GET', '/setup')).body.pending).toBe(false)
  })
  it('turn up on the other computer when they are made later, wherever that is', async () => {
    await a.sync('')
    await expect.poll(a.workspaces, SOON).toContain('Only on B')
    const later = await a.make('Later')
    await a.add(later, 'Lena')
    await live(a, later, own)
    const seen = fake.calls.length, folder = path.join(b.data, 'workspaces', later)
    fake.trouble = (_path, call) => (call.body.includes(`"workspace":"${later}"`) ? 'drop' : null)
    await b.sync('')
    await expect.poll(() => fake.calls.slice(seen).filter(call => call.body.includes(later)).length, SOON).toBeGreaterThan(0)
    await expect.poll(() => fs.existsSync(folder), SOON).toBe(false)
    expect(await b.workspaces()).not.toContain('Later')
    fake.trouble = null
    const c = await computer('c')
    expect((await c.ask('', 'POST', '/supabase/connect', { token, ref: project.ref, keep: 'theirs' })).status).toBe(200)
    await b.sync('')
    for (const each of [b, c]) await expect.poll(each.workspaces, SOON).toContain('Later')
    await live(b, later)
    await live(c, '', cafe, own, later)
    expect([await b.names(later), await c.names(later), await c.names(own), await a.names(own)]).toEqual([['Lena'], ['Lena'], ['Omar'], ['Omar']])
    expect([await a.workspaces(), await b.workspaces(), await c.workspaces()].map(list => list.length)).toEqual([4, 4, 4])
    await c.stop()
  })
  it('hand the work over together', async () => {
    const states = async (c: Computer) => Promise.all(['', cafe, own].map(async id => (await c.sync(id)).work.state))
    await expect.poll(async () => [await states(a), await states(b)], SOON).toEqual([['here', 'here', 'elsewhere'], ['elsewhere', 'elsewhere', 'here']])
    await b.ask('', 'POST', '/supabase/work', { here: true })
    await expect.poll(async () => [await states(a), await states(b)], SOON).toEqual([['elsewhere', 'elsewhere', 'elsewhere'], ['here', 'here', 'here']])
  })
  it('get their tables and their functions again by themselves, and wait for the first one', async () => {
    await fake.byHand(project, `drop schema ${schemaOf(cafe)} cascade`)
    await expect.poll(async () => { await a.sync(cafe); await a.sync(''); return there(cafe).catch(() => []) }, SOON).toEqual(['Ben', 'By hand', 'Cleo'])
    await expect.poll(async () => (await b.sync(cafe)).problem?.fix, SOON).toBe('choose')
    expect((await b.ask(cafe, 'GET', '/supabase/compare')).body.people).toBe(3)
    expect((await b.ask(cafe, 'POST', '/supabase/choose', { keep: 'theirs' })).status).toBe(200)
    await live(b, cafe)
    for (const id of ['', cafe]) await fake.byHand(project, `update ${schemaOf(id)}._meta set version = 4`)
    await fake.byHand(project, 'drop function crm.sync_in, crm.sync_workspaces')
    expect((await a.sync(cafe)).problem).toMatchObject({ fix: null })
    await a.stop(); await a.start()
    await live(a, '', cafe)
    expect(await fake.byHand(project, `select (select version from crm._meta) first, (select version from ${schemaOf(cafe)}._meta) other`)).toEqual([{ first: VERSION, other: VERSION }])
  })
  it('need a new token once, in the first one', async () => {
    const was = project.secret
    project.secret = `${was.slice(0, -4)}anew`
    await expect.poll(async () => (await a.sync('')).problem?.fix, SOON).toBe('token')
    await expect.poll(async () => (await a.sync(cafe)).problem?.fix, SOON).toBe('first')
    expect((await a.ask('', 'POST', '/supabase/token', { token })).status).toBe(200)
    await live(a, '', cafe, own)
    expect((await b.ask('', 'POST', '/supabase/token', { token })).status).toBe(200)
    await live(b, '', cafe, own)
  })
  it('are disconnected together, and what is made meanwhile stays apart', async () => {
    expect((await a.ask('', 'POST', '/supabase/disconnect')).body.project).toBeNull()
    await expect.poll(async () => Promise.all(['', cafe, own].map(async id => { const s = await a.status(id); return [s.project, s.work.state] })), SOON).toEqual([[null, 'off'], [null, 'off'], [null, 'off']])
    await a.add(cafe, 'Mia')
    expect(await there(cafe)).toEqual(['Ben', 'By hand', 'Cleo'])
  })
  it('all take what is in the project when that is the answer', async () => {
    expect((await a.ask('', 'POST', '/supabase/connect', { token, ref: project.ref, keep: 'theirs' })).status).toBe(200)
    await live(a, '', cafe, own)
    expect([await a.names(cafe), await a.names('')]).toEqual([['Ben', 'By hand', 'Cleo'], ['Ava', 'Dora']])
  })
  it('all replace what is in the project when that is the answer, and one that is only there does not come back', async () => {
    await a.ask('', 'POST', '/supabase/disconnect')
    await expect.poll(async () => (await a.status(cafe)).project, SOON).toBeNull()
    await a.add(cafe, 'Nora')
    const extra = await b.make('Extra')
    await b.add(extra, 'Emil')
    await live(b, extra)
    expect(await a.ask('', 'POST', '/supabase/connect', { token, ref: project.ref, keep: 'mine' })).toMatchObject({ status: 400 })
    expect((await a.ask('', 'POST', '/supabase/connect', { token, ref: project.ref, keep: 'mine', confirm: 'replace' })).status).toBe(200)
    await live(a, '', cafe, own)
    expect([await there(cafe), await there(extra)]).toEqual([['Ben', 'By hand', 'Cleo', 'Nora'], []])
    await a.sync('')
    await new Promise(done => setTimeout(done, 2_000))
    expect(await a.workspaces()).not.toContain('Extra')
    await expect.poll(async () => Promise.all(['', cafe, extra].map(async id => (await b.sync(id)).problem?.fix)), SOON).toEqual(['choose', 'choose', 'choose'])
    expect((await b.ask('', 'POST', '/supabase/choose', { keep: 'theirs' })).status).toBe(200)
    await live(b, '', cafe, extra)
    expect([await b.names(cafe), await b.names(extra), await there(extra)]).toEqual([['Ben', 'By hand', 'Cleo', 'Nora'], ['Emil'], ['Emil']])
  })
  it('ask in the one where nobody can know which data is right', async () => {
    await a.stop()
    a.inside(cafe, db => db.exec(`delete from sync_state; delete from settings where key glob 'supabase_*'`))
    await a.start()
    await a.sync('')
    await expect.poll(async () => (await a.status(cafe)).problem, SOON).toMatchObject({ fix: 'choose', message: expect.stringContaining('only you know which one is right') })
    expect((await a.status('')).problem).toBeNull()
    expect((await a.ask(cafe, 'POST', '/supabase/choose', { keep: 'theirs' })).status).toBe(200)
    await live(a, '', cafe)
  })
  it('are gone everywhere once one computer deletes them, with what was in Supabase, and do not come back', async () => {
    const later = await a.make('Short lived')
    await a.add(later, 'Gus')
    await fetch(`${a.at(later)}/api/files?name=short.txt`, { method: 'POST', headers: { 'x-crm': '1' }, body: 'short' })
    await live(a, later)
    await b.sync('')
    await expect.poll(b.workspaces, SOON).toContain('Short lived')
    await live(b, later)
    const files = () => fake.others.get(`${project.ref}/crm-files-${later}`)?.size ?? 0
    await expect.poll(files, SOON).toBe(1)
    fake.trouble = p => (p.includes('/rest/') ? 503 : null)
    expect((await a.ask(later, 'POST', '/workspaces/delete', { confirm: 'Short lived' })).status).toBe(502)
    fake.trouble = null
    expect(await a.names(later)).toEqual(['Gus'])
    expect((await a.ask(later, 'POST', '/workspaces/delete', { confirm: 'Short lived' })).status).toBe(200)
    expect([await there(later), files(), await a.workspaces()]).toEqual([[], 0, expect.not.arrayContaining(['Short lived'])])
    await live(a, '')
    await expect.poll(async () => { await b.sync(''); return b.workspaces() }, SOON).not.toContain('Short lived')
    for (const c of [a, b]) { await expect.poll(() => fs.existsSync(path.join(c.data, 'workspaces', later)), SOON).toBe(false); await c.sync(''); expect(await c.workspaces()).not.toContain('Short lived') }
    expect([await there(later), await a.names(cafe)]).toEqual([[], await b.names(cafe)])
  })
  it('stay where somebody took one into use again before hearing that it was deleted', async () => {
    const again = await a.make('Used again')
    await a.add(again, 'Hal')
    await live(a, again)
    await b.sync('')
    await expect.poll(b.workspaces, SOON).toContain('Used again')
    await live(b, again)
    let blocked = false
    fake.trouble = p => (blocked && /rpc\/sync_(push|pull)$/.test(p) ? 503 : null)
    expect((await a.ask(again, 'POST', '/workspaces/delete', { confirm: 'Used again' })).status).toBe(200)
    blocked = true
    await expect.poll(async () => (await b.sync(again)).problem?.fix, SOON).toBe('choose')
    expect((await b.ask(again, 'POST', '/supabase/choose', { keep: 'mine', confirm: 'replace' })).status).toBe(200)
    await live(b, again)
    blocked = false
    fake.trouble = null
    await b.sync('')
    await new Promise(done => setTimeout(done, 3_000))
    await b.sync('')
    expect([await b.names(again), await there(again)]).toEqual([['Hal'], ['Hal']])
    await expect.poll(async () => { await a.sync(''); return a.workspaces() }, SOON).toContain('Used again')
  })
  it('cannot be deleted while nobody knows which data in Supabase is right', async () => {
    a.inside('', db => db.exec(`update sync_state set value = json_set(value, '$.apart', 'replaced') where key = 'link'`))
    await a.stop(); await a.start()
    await expect.poll(async () => (await a.ask(cafe, 'GET', '/health')).status, SOON).toBe(200)
    expect(await a.ask(cafe, 'POST', '/workspaces/delete', { confirm: 'Harbor Cafe' })).toMatchObject({ status: 409, body: { code: 'supabase', error: expect.stringContaining('Choose which data to go on with') } })
    await a.stop()
    a.inside('', db => db.exec(`update sync_state set value = json_remove(value, '$.apart') where key = 'link'`))
    await a.start()
    await live(a, '', cafe)
  })
  it('give the place of the first one to another only without Supabase, which that one then connects', async () => {
    const stop = async () => (await a.ask('', 'GET', '/workspaces/leaving')).body.stop
    expect(await stop()).toMatchObject({ text: expect.stringContaining('Another computer uses the same Supabase'), link: '/settings/connections#supabase' })
    expect((await b.ask('', 'POST', '/supabase/disconnect')).status).toBe(200)
    await expect.poll(async () => { await a.sync(''); return (await stop()).text }, SOON).toContain('Supabase is connected in this workspace')
    expect(await a.ask('', 'POST', '/workspaces/delete', { confirm: 'Northwind' })).toMatchObject({ status: 409, body: { code: 'in_use' } })
    expect((await a.ask('', 'POST', '/supabase/disconnect')).status).toBe(200)
    const { takesOver } = (await a.ask('', 'GET', '/workspaces/leaving')).body, heir = await a.idOf(takesOver), people = await a.names(heir), had = (await a.workspaces()).length
    const was = await a.since()
    expect((await a.ask('', 'GET', '/workspaces/leaving')).body.stays).toEqual([expect.stringContaining('The copy in your Supabase project Shared')])
    expect((await a.ask('', 'POST', '/workspaces/delete', { confirm: 'Northwind' })).body).toEqual({ startsAgain: process.platform !== 'win32', heir })
    if (process.platform === 'win32') { await a.stop(); await a.start() }
    await expect.poll(async () => (await a.since()) ?? was, SOON).not.toBe(was)
    await a.add('', 'Newest')
    people.push('Newest'); people.sort()
    expect(await a.names('')).toEqual(people)
    await expect.poll(async () => (await a.workspaces()).length, SOON).toBe(had - 1)
    const body = { token, ref: project.ref }, { found } = (await a.ask('', 'POST', '/supabase/look', body)).body
    expect((await a.ask('', 'POST', '/supabase/connect', { ...body, ...(found && { keep: 'theirs' }) })).status).toBe(200)
    await live(a, '')
    await a.sync('')
    expect([await a.names(''), await there(''), await there(heir), (await a.workspaces()).length]).toEqual([people, people, [], had - 1])
    await b.add(heir, 'Only here')
    expect((await b.ask('', 'POST', '/supabase/connect', { ...body, keep: 'theirs' })).status).toBe(200)
    await live(b, '')
    await expect.poll(async () => { await b.sync(''); return fs.existsSync(path.join(b.data, 'workspaces', heir)) }, SOON).toBe(false)
    await a.sync('')
    for (const c of [a, b]) expect([await c.names(''), (await c.workspaces()).filter(name => name === 'Harbor Cafe')]).toEqual([people, ['Harbor Cafe']])
    await expect.poll(() => there(heir), SOON).toEqual([])
    const saved = (file: string) => { const db = new Database(file, { readonly: true }); try { return db.prepare(`select count(*) from contacts where first_name = 'Only here'`).pluck().get() } finally { db.close() } }
    expect(fs.readdirSync(path.join(b.data, 'backups')).filter(f => f.endsWith('.db')).some(f => saved(path.join(b.data, 'backups', f)))).toBe(true)
  })
  it('never say a key, a token or the way in', async () => {
    const secrets = [token, project.secret]
    for (const c of [a, b]) {
      expect(secrets.filter(s => c.said().includes(s))).toEqual([])
      for (const id of ['']) { const said = JSON.stringify([await c.status(id), (await c.ask(id, 'GET', '/connections/cards')).body]); expect(secrets.filter(s => said.includes(s))).toEqual([]) }
    }
    expect(secrets.filter(s => fs.readFileSync(a.file('')).includes(s))).toEqual([])
  })
})
