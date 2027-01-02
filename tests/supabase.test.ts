import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSupabase } from './supabase-fake.ts'

// Each test runs a real Postgres and up to three copies of the CRM.
// Long, because a busy computer can take ten times as long as usual.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

/** One computer with its own database file. Several can run side by side, and one can be closed and opened again. */
async function openCopy(dir: string = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sync-'))) {
  vi.resetModules()
  process.env.CRM_DATA_DIR = dir
  delete process.env.CRM_DB_MEMORY
  const [{ db, sqlite, ...tables }, bus, duty, settings, sync, engine, state, supabase, duties, model, contacts, messages, files, ticker, workflows, trash] = await Promise.all([
    import('../server/db/index.ts'), import('../server/lib/bus.ts'), import('../server/lib/duty.ts'), import('../server/lib/settings.ts'), import('../server/services/sync.ts'), import('../server/sync/engine.ts'), import('../server/sync/state.ts'),
    import('../server/sync/supabase.ts'), import('../server/sync/duty.ts'), import('../server/sync/tables.ts'), import('../server/services/contacts.ts'), import('../server/services/messages.ts'), import('../server/services/files.ts'), import('../server/lib/ticker.ts'), import('../server/workflows/engine.ts'), import('../server/services/trash.ts'),
  ])
  supabase.useFakeSupabase(fake.url, { lookMs: 1, requestMs: 120_000 })
  // Everything, also what is deleted and can come back.
  const all = <T = any>(sql: string, ...args: unknown[]) => tables.withDeleted(() => sqlite.prepare(sql).all(...args)) as T[]
  const copy = {
    dir, db, sqlite, tables, bus, duty: duty.duty, onDuty: duty.onDuty, settings, sync, engine, state, duties, model, contacts, messages, files, ticker, workflows, trash, all,
    one: <T = any>(sql: string, ...args: unknown[]) => all<T>(sql, ...args)[0],
    count: (table: string) => sqlite.prepare(`select count(*) from "${table}"`).pluck().get() as number,
    log: () => sqlite.prepare('select count(*) from sync_log').pluck().get() as number,
    go: async () => { await engine.syncNow(); await engine.syncIdle() },
    connect: async (p = project, keep?: 'theirs' | 'mine') => { await sync.connect({ token, ref: p.ref, keep }); await engine.syncIdle() },
    close: () => { if (sqlite.open) sqlite.close() },
  }
  copies.push(copy)
  return copy
}
type Copy = Awaited<ReturnType<typeof openCopy>>
const copies: { dir: string; close(): void }[] = []

let fake: FakeSupabase, project: Awaited<ReturnType<FakeSupabase['addProject']>>, token: string
beforeAll(async () => { fake = await new FakeSupabase().start(); project = await fake.addProject(); token = fake.addToken() })
afterAll(() => fake.stop())
beforeEach(async () => { vi.spyOn(console, 'error').mockImplementation(() => {}); await project.db.exec('drop schema if exists crm cascade; truncate storage.buckets'); Object.assign(project, { schemas: 'public,graphql_public', known: 'public,graphql_public', status: 'ACTIVE_HEALTHY' }); project.objects.clear(); fake.calls = [] })
afterEach(() => { fake.trouble = fake.reword = null; fake.slowToNotice = 0; const all = copies.splice(0); for (const c of all) c.close(); for (const c of all) fs.rmSync(c.dir, { recursive: true, force: true }) })

const there = (sql: string, ...values: unknown[]) => fake.byHand(project, sql, values)
const everything = (c: Copy) => Object.fromEntries(c.model.TABLES.map(t => [t.name, c.all(`select ${t.columns.map(x => `"${x.name}"`).join(', ')} from "${t.name}" order by ${t.pk.map(k => `"${k}"`).join(', ')}`).map(r => c.model.toWire(t, r)).filter(r => t.name !== 'settings' || c.model.shareSetting(r))]))
/** Both computers and Supabase hold exactly the same. */
async function expectSame(a: Copy, b?: Copy) {
  const mine = everything(a)
  for (const t of a.model.TABLES) {
    const rows = await there(`select * from crm."${t.name}"`), sorted = rows.map((r: any) => { const { _rev, _at, _by, ...row } = r; return row }).sort((x: any, y: any) => (a.model.keyOf(t, x) < a.model.keyOf(t, y) ? -1 : 1))
    const own = mine[t.name].map(r => (t.name === 'settings' ? a.model.shareSetting(r)! : r)).sort((x, y) => (a.model.keyOf(t, x) < a.model.keyOf(t, y) ? -1 : 1))
    expect(sorted, t.name).toEqual(own)
  }
  if (b) expect(everything(b)).toEqual(mine)
}
const pair = async () => { const a = await openCopy(); a.contacts.createContact({ firstName: 'Ada', email: 'ada@example.com' }); await a.connect(); const b = await openCopy(); await b.connect(project, 'theirs'); return { a, b } }

/** A value of every kind in every column of every table, so nothing gets by. */
function fillEverything(c: Copy) {
  const made: Record<string, Record<string, unknown>> = {}
  c.sqlite.transaction(() => {
    for (const t of c.model.TABLES) for (const round of ['full', 'bare']) {
      const row: Record<string, unknown> = {}
      for (const col of t.columns) {
        const parent = t.parents.find(p => p.col === col.name)
        if (round === 'bare' && !col.notNull) row[col.name] = null
        else if (parent) row[col.name] = made[`${parent.table} ${round}`][parent.key]
        else if (col.name === 'key' && t.name === 'settings') row[col.name] = `pref_test_${round}`
        else if (col.name === 'secret') row[col.name] = 0
        else if (col.name === 'kind') row[col.name] = 'note'
        else row[col.name] = col.type === 'text' ? `${t.name}.${col.name} ${round} "quoted", Zoë 🙂\n` : col.type === 'int' ? (col.ms ? 1_798_107_356_027 : 42) : col.type === 'real' ? 0.1 + 0.2 : col.type === 'bool' ? Number(round === 'full')
          : JSON.stringify(round === 'full' ? { b: [1, 2.5, null, 'x'], a: { deep: '{{contact.name}}' }, z: '🙂' } : [])
      }
      for (const own of t.own) row[own] = 1
      c.sqlite.prepare(`insert into "${t.name}" (${Object.keys(row).map(x => `"${x}"`).join(', ')}) values (${Object.keys(row).map(x => `@${x}`).join(', ')})`).run(row)
      made[`${t.name} ${round}`] = row
    }
  })()
}

describe('setting up a project', () => {
  it('lists projects, looks without changing anything, and makes everything in its own schema', async () => {
    const other = await fake.addProject('Asleep', { status: 'INACTIVE' }), c = await openCopy()
    await there('create table public.contacts (id int primary key, name text)')
    await there(`insert into public.contacts values (1, 'not yours')`)
    const list = await c.sync.projects(` "${token}" `)
    expect(list.organizations).toEqual([{ slug: 'acme', name: 'Acme' }])
    expect(list.projects.map(p => [p.name, p.state, p.organization])).toEqual([['My project', 'ready', 'Acme'], ['Asleep', 'paused', 'Acme']])
    const look = await c.sync.look(token, project.ref)
    expect(look.found).toBeNull()
    expect(look.tables).toContain('contacts')
    expect(await there(`select 1 from pg_namespace where nspname = 'crm'`)).toEqual([])
    await expect(c.sync.look(token, other.ref)).rejects.toMatchObject({ code: 'paused' })
    await c.connect()
    expect(project.schemas).toBe('public,graphql_public,crm')
    expect((await there('select * from public.contacts'))).toEqual([{ id: 1, name: 'not yours' }])
    expect((await there(`select count(*) n from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`))[0].n).toBe(1)
    expect(await there('select id, public from storage.buckets')).toEqual([{ id: 'crm-files', public: false }])
    await there('drop table public.contacts')
    fake.projects.delete(other.ref)
  })

  it('makes readable columns, with a note on times and values that fill themselves in', async () => {
    const c = await openCopy()
    await c.connect()
    const cols = Object.fromEntries((await there(`select column_name, data_type from information_schema.columns where table_schema = 'crm' and table_name = 'contacts'`)).map((r: any) => [r.column_name, r.data_type]))
    expect(cols).toMatchObject({ id: 'text', first_name: 'text', custom: 'jsonb', sample: 'boolean', created_at: 'bigint' })
    expect((await there(`select data_type from information_schema.columns where table_schema = 'crm' and table_name = 'opportunities' and column_name = 'position'`))[0].data_type).toBe('double precision')
    expect((await there(`select col_description('crm.contacts'::regclass, attnum) d from pg_attribute where attrelid = 'crm.contacts'::regclass and attname = 'created_at'`))[0].d).toContain('milliseconds')
    const [row] = await there(`insert into crm.contacts (first_name) values ('By hand') returning *`)
    expect(row.id).toMatch(/^[\da-f-]{36}$/)
    expect(Math.abs(row.created_at - Date.now())).toBeLessThan(10_000)
    await c.go()
    expect(c.one('select first_name, type from contacts where id = ?', row.id)).toEqual({ first_name: 'By hand', type: 'lead' })
  })

  it('lets nobody in but the secret key', async () => {
    const c = await openCopy()
    c.contacts.createContact({ firstName: 'Ada' })
    await c.connect()
    const names = (await there(`select relname from pg_class where relnamespace = 'crm'::regnamespace and relkind = 'r'`)).map((r: any) => r.relname as string)
    expect(names.length).toBeGreaterThan(40)
    const open = await there(`select relname from pg_class where relnamespace = 'crm'::regnamespace and relkind = 'r' and not relrowsecurity`)
    expect(open).toEqual([])
    expect(await there(`select 1 from pg_policies where schemaname = 'crm'`)).toEqual([])
    for (const role of ['anon', 'authenticated']) {
      for (const name of names) await expect(fake.as(project, role, `select * from crm."${name}"`), `${role} ${name}`).rejects.toThrow(/permission denied/)
      for (const { sig } of await there(`select oid::regprocedure::text sig from pg_proc where pronamespace = 'crm'::regnamespace`)) expect((await there(`select has_function_privilege($1, $2, 'execute') ok`, role, sig))[0].ok, sig).toBe(false)
    }
    const res = await fetch(`${fake.url}/project/${project.ref}/rest/v1/contacts`, { headers: { apikey: project.publishable, 'accept-profile': 'crm' } })
    expect(res.status).toBe(401)
    expect(await fake.as(project, 'service_role', 'select first_name from crm.contacts')).toEqual([{ first_name: 'Ada' }])
  })

  it('says what is wrong in plain words', async () => {
    const c = await openCopy()
    await expect(c.sync.projects('hello')).rejects.toThrow(/starts with sbp_/)
    await expect(c.sync.projects(project.secret)).rejects.toThrow(/key of one project/)
    await expect(c.sync.projects(`sbp_${'0'.repeat(40)}`)).rejects.toThrow(/does not accept this token/)
    await expect(c.sync.connect({ token: fake.addToken(['projects:read']), ref: project.ref })).rejects.toThrow(/may not use the database/)
    await expect(c.sync.connect({ token: fake.addToken(['projects:read', 'database:write', 'rest:write']), ref: project.ref })).rejects.toThrow(/secret key/)
    await expect(c.sync.connect({ token: fake.addToken(['projects:read', 'database:write', 'rest:write', 'secrets:read']), ref: project.ref })).rejects.toThrow(/may not see the secret key/)
    expect(await there(`select 1 from pg_namespace where nspname = 'crm'`)).toEqual([])
    expect((await c.sync.projects(fake.addToken(['projects:read']))).organizations).toBeNull()
    expect(c.sync.status().project).toBeNull()
  })

  it('leaves a schema and a bucket alone that belong to something else', async () => {
    const c = await openCopy()
    await there('create schema crm')
    await there('create table crm.customers (id int)')
    await expect(c.sync.look(token, project.ref)).rejects.toMatchObject({ code: 'taken' })
    await expect(c.sync.connect({ token, ref: project.ref })).rejects.toMatchObject({ code: 'taken' })
    expect(await there(`select relname from pg_class where relnamespace = 'crm'::regnamespace and relkind = 'r'`)).toEqual([{ relname: 'customers' }])
    await project.db.exec(`drop schema crm cascade; insert into storage.buckets values ('crm-files', 'crm-files', true)`)
    await expect(c.sync.connect({ token, ref: project.ref })).rejects.toThrow(/anyone can read/)
  })

  it('has no update or delete without a condition, because the Data API refuses those', () => {
    const sql = fs.readFileSync('server/sync/setup.sql', 'utf8').replace(/--.*$/gm, '')
    const found = [...sql.matchAll(/(?<![\w'] |on conflict [^;]{0,80})\b(update|delete from) crm\.[^;]*?(?=;|', |\$\$)/g)].map(m => m[0])
    expect(found.length).toBeGreaterThan(8)
    for (const f of found) expect(f, f).toMatch(/\bwhere\b/)
  })

  it('answers over its own routes, asks for a typed word before it replaces anything, and never sends a key back', async () => {
    const c = await openCopy(), { app } = await import('../server/app.ts')
    const ask = async (method: string, route: string, body?: unknown) => { const res = await app.request(`http://localhost:4747/api/supabase${route}`, { method, headers: { host: 'localhost:4747', 'x-crm': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, { door: 'home' }); return { status: res.status, text: await res.text() } }
    expect(JSON.parse((await ask('POST', '/projects', { token })).text).projects).toHaveLength(1)
    expect((await ask('POST', '/connect', { token, ref: project.ref, keep: 'mine' })).text).toMatch(/replace/)
    expect((await ask('POST', '/connect', { token, ref: 'nope' })).status).toBe(400)
    const done = await ask('POST', '/connect', { token, ref: project.ref })
    expect(done.status).toBe(200)
    await c.engine.syncIdle()
    expect((await ask('POST', '/choose', { keep: 'mine' })).status).toBe(400)
    const said = [done, await ask('GET', '/status'), await ask('POST', '/sync'), await ask('GET', '/sql')].map(r => r.text).join()
    for (const s of [token, project.secret, 'sb_secret', 'sbp_']) expect(said.replace('sbp_...', ''), s).not.toContain(s)
    expect((await ask('POST', '/disconnect')).text).toContain('"project":null')
  })

  it('waits until the Data API has noticed the new tables, and works with the old kind of key', async () => {
    fake.slowToNotice = 4
    const old = await fake.addProject('Old one')
    old.secret = ''
    const c = await openCopy()
    c.contacts.createContact({ firstName: 'Ada' })
    await c.connect(old)
    expect(c.sync.status()).toMatchObject({ phase: 'live', waiting: 0, problem: null, project: { name: 'Old one' } })
    expect(fake.calls.filter(x => x.path.includes('/rest/')).every(x => x.headers.authorization === `Bearer ${old.legacy}` && x.headers.apikey === old.legacy)).toBe(true)
    fake.projects.delete(old.ref)
    await old.db.close()
  })

  it('makes a new project with a password nobody sees', async () => {
    const c = await openCopy(), made = await c.sync.newProject({ token, name: 'CRM', organization: 'acme', region: 'emea' })
    expect(made).toMatchObject({ name: 'CRM', state: 'starting' })
    const sent = JSON.parse(fake.calls.find(x => x.method === 'POST' && x.path === '/v1/projects')!.body)
    expect(sent).toMatchObject({ organization_slug: 'acme', region_selection: { type: 'smartGroup', code: 'emea' } })
    expect(sent.db_pass.length).toBeGreaterThan(40)
    expect(JSON.stringify(made)).not.toContain(sent.db_pass)
    expect(fs.readFileSync(path.join(c.dir, 'crm.db')).includes(sent.db_pass)).toBe(false)
    const p = fake.projects.get(made.ref)!
    fake.projects.delete(made.ref)
    await p.db.close()
  })
})

describe('sending and receiving', () => {
  it('keeps every table and every kind of value the same, on both computers and in Supabase', async () => {
    const a = await openCopy()
    fillEverything(a)
    await a.connect()
    await expectSame(a)
    const b = await openCopy()
    b.contacts.createContact({ firstName: 'Only here' })
    await expect(b.sync.connect({ token, ref: project.ref })).rejects.toMatchObject({ code: 'has_crm', data: { people: 2 } })
    await b.connect(project, 'theirs')
    await expectSame(a, b)
    expect(b.log()).toBe(0)
    expect(fs.readdirSync(path.join(b.dir, 'backups'))).toHaveLength(1)
  })

  it('sends only what changed, and nothing back that came from there', async () => {
    const { a, b } = await pair()
    fake.calls = []
    const ada = a.one('select id from contacts').id
    a.contacts.updateContact(ada, { jobTitle: 'Engineer' })
    await a.go()
    await b.go()
    expect(b.one('select job_title from contacts where id = ?', ada).job_title).toBe('Engineer')
    expect(b.log()).toBe(0)
    const pushes = fake.calls.filter(x => x.path.endsWith('sync_push')).map(x => JSON.parse(x.body).p)
    expect(pushes).toHaveLength(1)
    expect(pushes[0].put.map((g: any) => g.t).sort()).toEqual(['activities', 'contacts'])
    // A round without news asks once and sends nothing.
    fake.calls = []
    await a.go()
    await b.go()
    expect(fake.calls.map(x => x.path.split('/').at(-1))).toEqual(['sync_pull', 'sync_pull'])
    await expectSame(a, b)
  })

  it('catches what happens inside transactions, cascades and imports, without any service knowing', async () => {
    const { a, b } = await pair()
    const { db, tables: t } = a
    db.transaction(tx => {
      const company = tx.insert(t.companies).values({ name: 'Acme' }).returning().get()
      for (let i = 0; i < 1200; i++) {
        const c = tx.insert(t.contacts).values({ firstName: `Person ${i}`, companyId: company.id }).returning().get()
        tx.insert(t.notes).values({ contactId: c.id, body: `Note ${i}` }).run()
      }
    })
    await a.go()
    expect(a.log()).toBe(0)
    await b.go()
    expect(b.count('contacts')).toBe(1201)
    await expectSame(a, b)
    // The company goes: its people stay without one. Two hundred people go, with their notes.
    a.sqlite.exec(`delete from companies; delete from contacts where cast(substr(first_name, 8) as integer) >= 1000`)
    await a.go()
    await b.go()
    expect([b.count('companies'), b.count('contacts'), b.count('notes')]).toEqual([0, 1001, 1000])
    expect(b.one('select count(*) n from contacts where company_id is not null').n).toBe(0)
    expect(b.log()).toBe(0)
    await expectSame(a, b)
    expect((await there(`select count(*)::int n from crm._deleted where tbl = 'contacts'`))[0].n).toBe(200)
  })

  it('does not lose a change that is undone in the middle of a transaction, or one that is rolled back', async () => {
    const { a } = await pair()
    expect(() => a.db.transaction(tx => { tx.insert(a.tables.tags).values({ name: 'never' }).run(); throw new Error('no') })).toThrow()
    expect(a.log()).toBe(0)
    const tag = a.db.insert(a.tables.tags).values({ name: 'short' }).returning().get()
    a.db.delete(a.tables.tags).run()
    await a.go()
    expect(a.log()).toBe(0)
    expect(await there('select * from crm.tags where id = $1', tag.id)).toEqual([])
  })

  it('takes in what is changed by hand in Supabase', async () => {
    const { a, b } = await pair()
    const ada = a.one('select id from contacts').id
    a.db.insert(a.tables.notes).values({ contactId: ada, body: 'Hello' }).run()
    a.db.insert(a.tables.tasks).values({ contactId: ada, title: 'Call' }).run()
    await a.go()
    await there(`update crm.contacts set job_title = 'Boss', custom = '{"a": 1}' where id = $1`, ada)
    await there(`insert into crm.tags (name) values ('from-supabase')`)
    await a.go()
    expect(a.contacts.getContact(ada)).toMatchObject({ jobTitle: 'Boss', custom: { a: 1 } })
    expect(a.one('select color from tags where name = ?', 'from-supabase').color).toBe('#64748B')
    expect((await there('select _by from crm.contacts where id = $1', ada))[0]._by).toBe('supabase')
    // Deleting a person there takes along what belongs to them, there and here.
    await there('delete from crm.contacts where id = $1', ada)
    expect((await there('select count(*)::int n from crm.notes'))[0].n).toBe(0)
    await a.go()
    await b.go()
    expect([a.count('contacts'), a.count('notes'), a.count('tasks'), b.count('contacts'), b.count('notes')]).toEqual([0, 0, 0, 0, 0])
    expect(a.log() + b.log()).toBe(0)
    await there(`insert into crm.tags (name) values ('one'), ('two')`)
    await a.go()
    await there('truncate crm.contact_tags, crm.tags')
    await a.go()
    expect(a.count('tags')).toBe(0)
    await expectSame(a)
    // A name that is taken is refused right there.
    await there(`insert into crm.tags (name) values ('one')`)
    await expect(there(`insert into crm.tags (name) values ('one')`)).rejects.toThrow(/unique/)
  })

  it('tells open tabs what came in', async () => {
    const { a, b } = await pair()
    a.db.insert(a.tables.tasks).values({ title: 'Call back' }).run()
    await a.go()
    await new Promise(r => setTimeout(r, 60))
    const heard = new Set<string>()
    b.bus.onChanged(topics => topics.forEach(t => heard.add(t)))
    await b.go()
    await new Promise(r => setTimeout(r, 60))
    expect(heard).toContain('tasks')
    expect(heard).not.toContain('workflows')
  })

  it('cleans what Postgres would refuse, and one bad record holds up nothing else', async () => {
    const { a, b } = await pair()
    a.db.insert(a.tables.notes).values({ body: 'zero \0 and half \ud83d an emoji' }).run()
    a.db.insert(a.tables.activities).values({ type: 'x', title: 'y', meta: { 'k\0': 'half \ud83d', ok: '🙂', list: ['\0'] } }).run()
    a.sqlite.exec(`insert into opportunities (id, name, pipeline_id, stage_id, value_cents, stage_changed_at, created_at, updated_at) select 'o1', 'Half a cent', 'p', 's', 10.5, 1, 1, 1 where 0`)
    await a.go()
    await b.go()
    expect(b.one('select body from notes').body).toBe('zero  and half \ufffd an emoji')
    expect(JSON.parse(b.one(`select meta from activities where type = 'x'`).meta)).toEqual({ k: 'half \ufffd', ok: '🙂', list: [''] })
    // Something nobody thought of: Supabase refuses one note out of many.
    await project.db.exec(`alter table crm.notes add constraint no_bad check (body <> 'bad')`)
    a.db.insert(a.tables.notes).values(Array.from({ length: 40 }, (_, i) => ({ body: i === 17 ? 'bad' : `fine ${i}` }))).run()
    await a.go()
    expect((await there(`select count(*)::int n from crm.notes`))[0].n).toBe(40)
    expect(a.sync.status()).toMatchObject({ waiting: 0, refused: [{ table: 'Note', name: 'bad' }], problem: null })
    // Changed, so it is tried again straight away.
    a.sqlite.exec(`update notes set body = 'better' where body = 'bad'`)
    await a.go()
    expect(a.log()).toBe(0)
    expect(a.sync.status().refused).toEqual([])
    await b.go()
    await expectSame(a, b)
  })
})

describe('changed in two places', () => {
  it('keeps the later change as a whole and remembers the other one', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    const at = (c: Copy, ms: number) => c.sqlite.prepare('update sync_log set at = ?').run(Date.now() + ms)
    // Here the later change arrives last.
    a.sqlite.prepare(`update contacts set first_name = 'Early', city = 'Rome' where id = ?`).run(ada); at(a, -20_000)
    b.sqlite.prepare(`update contacts set first_name = 'Late' where id = ?`).run(ada); at(b, -10_000)
    await a.go(); await b.go(); await a.go()
    for (const c of [a, b]) expect(c.one('select first_name, city from contacts')).toEqual({ first_name: 'Late', city: null })
    expect(a.sync.status().conflicts).toMatchObject([{ kind: 'Contact', name: 'Early', why: 'newer', link: `/contacts/${ada}` }])
    // And here it arrives first.
    a.sqlite.prepare(`update contacts set first_name = 'Newest' where id = ?`).run(ada); at(a, 0)
    b.sqlite.prepare(`update contacts set first_name = 'Older' where id = ?`).run(ada); at(b, -5_000)
    await a.go(); await b.go(); await a.go()
    for (const c of [a, b]) expect(c.one('select first_name from contacts').first_name).toBe('Newest')
    expect(b.sync.status().conflicts.map(x => x.name)).toEqual(['Older', 'Early'])
    expect(JSON.parse(b.one(`select lost from sync_conflicts where json_extract(lost, '$.first_name') = 'Early'`).lost)).toMatchObject({ first_name: 'Early', city: 'Rome', email: 'ada@example.com' })
    await expectSame(a, b)
  })

  it('makes nothing of the same change made twice', async () => {
    const { a, b } = await pair()
    for (const c of [a, b]) c.sqlite.exec(`update contacts set city = 'Oslo'`)
    await a.go(); await b.go(); await a.go()
    expect(a.sync.status().conflicts).toEqual([])
    await expectSame(a, b)
  })

  it('settles deleting here against changing there by which came later', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    b.sqlite.prepare(`update contacts set city = 'Oslo' where id = ?`).run(ada)
    b.sqlite.prepare('update sync_log set at = ?').run(Date.now() - 10_000)
    a.sqlite.exec('delete from contacts')
    await a.go(); await b.go(); await a.go()
    expect([a.count('contacts'), b.count('contacts')]).toEqual([0, 0])
    expect(a.sync.status().conflicts).toMatchObject([{ name: 'Ada' }])
    const eve = a.contacts.createContact({ firstName: 'Eve' }).id
    await a.go(); await b.go()
    a.sqlite.exec('delete from contacts')
    a.sqlite.prepare('update sync_log set at = ?').run(Date.now() - 10_000)
    b.sqlite.prepare(`update contacts set city = 'Oslo' where id = ?`).run(eve)
    await b.go(); await a.go(); await b.go()
    expect([a.one('select city from contacts').city, b.one('select city from contacts').city]).toEqual(['Oslo', 'Oslo'])
    await expectSame(a, b)
  })

  it('goes by the clock of Supabase, so a computer whose clock is wrong does not always win', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    // b's clock is an hour ahead, so for b Supabase seems to be an hour behind.
    const device = b.state.link()!.device
    fake.reword = (call, value) => (call.body.includes(device) && value?.now ? { ...value, now: value.now - 3_600_000 } : value)
    await b.go()
    expect(b.state.link()!.offset).toBeLessThan(-3_590_000)
    b.sqlite.prepare(`update contacts set first_name = 'Before' where id = ?`).run(ada)
    b.sqlite.exec('update sync_log set at = at + 3600000 - 10000')
    a.sqlite.prepare(`update contacts set first_name = 'After' where id = ?`).run(ada)
    await a.go()
    await b.go()
    expect(b.one('select first_name from contacts').first_name).toBe('After')
  })

  it('makes one of what was made twice, and nothing that belongs to it is lost', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    const both = [a, b].map((c, i) => {
      const tag = c.db.insert(c.tables.tags).values({ name: 'vip', color: i ? '#111111' : '#222222' }).returning().get()
      c.db.insert(c.tables.contactTags).values({ contactId: ada, tagId: tag.id }).run()
      const conv = c.db.insert(c.tables.conversations).values({ contactId: ada }).returning().get()
      c.db.insert(c.tables.messages).values({ conversationId: conv.id, contactId: ada, channel: 'comment', direction: 'out', status: 'sent', body: `from ${i}` }).run()
      c.db.insert(c.tables.smartLists).values({ name: `list ${i}`, filters: { match: 'all', conditions: [{ field: 'contact.tags', op: 'includes_any', value: [tag.id] }] } }).run()
      c.db.insert(c.tables.notifications).values({ title: `n${i}`, link: `/conversations/${conv.id}` }).run()
      return { tag: tag.id, conv: conv.id }
    })
    await a.go(); await b.go(); await a.go()
    await expectSame(a, b)
    for (const c of [a, b]) {
      expect(c.all('select id, color from tags')).toEqual([{ id: both[0].tag, color: '#222222' }])
      expect(c.count('contact_tags')).toBe(1)
      expect(c.all('select body, conversation_id from messages order by body')).toEqual([{ body: 'from 0', conversation_id: both[0].conv }, { body: 'from 1', conversation_id: both[0].conv }])
      expect(c.all('select filters from smart_lists').every(r => r.filters.includes(both[0].tag))).toBe(true)
      expect(c.all('select link from notifications').every(r => r.link === `/conversations/${both[0].conv}`)).toBe(true)
      expect(c.log()).toBe(0)
    }
    expect(a.sync.status().conflicts).toMatchObject([{ kind: 'Tag', name: 'vip', why: 'same' }])
  })

  it('gives a second calendar with the same address another one', async () => {
    const { a, b } = await pair(), base = { availability: { days: {} } as never }
    a.db.insert(a.tables.calendars).values({ name: 'Demo A', slug: 'demo', ...base }).run()
    b.db.insert(b.tables.calendars).values({ name: 'Demo B', slug: 'demo', ...base }).run()
    await a.go(); await b.go(); await a.go()
    expect(a.all('select name, slug from calendars order by name')).toEqual([{ name: 'Demo A', slug: 'demo' }, { name: 'Demo B', slug: 'demo-2' }])
    await expectSame(a, b)
  })

  it('swaps names between two records', async () => {
    const { a, b } = await pair()
    a.db.insert(a.tables.tags).values([{ id: 'x', name: 'red' }, { id: 'y', name: 'blue' }]).run()
    await a.go(); await b.go()
    a.sqlite.exec(`update tags set name = 'tmp' where id = 'x'; update tags set name = 'red' where id = 'y'; update tags set name = 'blue' where id = 'x'`)
    await a.go(); await b.go()
    expect(b.all('select id, name from tags order by id')).toEqual([{ id: 'x', name: 'blue' }, { id: 'y', name: 'red' }])
    // Deleted and made again under the same name.
    a.sqlite.exec(`delete from tags where id = 'x'; insert into tags (id, name, created_at) values ('z', 'blue', 1)`)
    await a.go(); await b.go()
    expect(b.all('select id, name from tags order by id')).toEqual([{ id: 'y', name: 'red' }, { id: 'z', name: 'blue' }])
    await expectSame(a, b)
  })

  it('settles a note for someone who was deleted on the other computer', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    a.sqlite.exec('delete from contacts')
    b.db.insert(b.tables.notes).values({ contactId: ada, body: 'She called' }).run()
    b.db.insert(b.tables.notes).values({ body: 'About nobody' }).run()
    await a.go(); await b.go(); await a.go(); await b.go()
    expect([a.count('contacts'), b.count('contacts'), a.count('notes'), b.count('notes')]).toEqual([0, 0, 1, 1])
    expect(a.sync.status().conflicts).toMatchObject([{ kind: 'Note', name: 'She called', why: 'parent' }])
    expect(b.log()).toBe(0)
    await expectSame(a, b)
  })
})

describe('deleted, with 30 days to come back', () => {
  const both = async (a: Copy, b: Copy) => { for (const c of [a, b, a, b]) await c.go() }
  const ada = (c: Copy) => c.contacts.findByAddress({ email: 'ada@example.com' })
  it('is deleted and back on both, and nothing is lost that was written on the other one meanwhile', async () => {
    const { a, b } = await pair(), id = ada(a)!.id
    b.trash.deleteContacts([id])
    // This one has not heard of it yet.
    a.contacts.updateContact(id, { city: 'London' }); a.db.insert(a.tables.notes).values({ contactId: id, body: 'Likes engines' }).run()
    const rows = a.count('contacts')
    await both(a, b)
    expect([ada(a), ada(b), a.count('contacts'), a.count('notes')]).toEqual([null, null, rows - 1, 0])
    expect((await there('select id from crm.contacts where id = $1', id)).length).toBe(1)
    await expectSame(a, b)
    a.trash.bringBack([id])
    await both(a, b)
    expect(ada(b)).toMatchObject({ id, city: 'London' })
    expect(b.all('select body from notes')).toEqual([{ body: 'Likes engines' }])
    await expectSame(a, b)
  })
  it('comes back when they wrote to the computer that had not heard of it', async () => {
    const { a, b } = await pair(), id = ada(a)!.id
    await a.go()
    b.trash.deleteContacts([id])
    a.messages.receiveMessage({ channel: 'email', from: 'ada@example.com', body: 'Are you there?', subject: 'Hello', provider: 'gmail', providerId: 'g1', createdAt: Date.now() + 1000 })
    await both(a, b)
    for (const c of [a, b]) { expect(ada(c)?.id).toBe(id); expect(c.count('trash')).toBe(0); expect(c.all('select title from notifications').map(n => n.title)).toContain('Ada is back') }
    // Read once more from the start, as after an update, that does not happen again to whoever was deleted since.
    a.trash.deleteContacts([id]); await both(a, b)
    a.state.saveLink({ whole: true }); await both(a, b)
    expect([ada(a), ada(b)]).toEqual([null, null])
    await expectSame(a, b)
  })
  it('gives the computer that is in use its 30 days when the other one was away for a month', async () => {
    const { a, b } = await pair(), id = ada(a)!.id, ago = Date.now() - 31 * 86_400_000
    // Deleted there on the first day without internet. Here the work went on.
    b.trash.deleteContacts([id]); b.sqlite.prepare('update trash set deleted_at = ?').run(ago)
    a.db.insert(a.tables.notes).values({ contactId: id, body: 'Signed today' }).run()
    await both(a, b)
    expect(ada(a)).toBeNull()
    expect(await a.trash.emptyTrash()).toBe(0)
    a.trash.bringBack([id]); await both(a, b)
    expect(b.all('select body from notes')).toEqual([{ body: 'Signed today' }])
    await expectSame(a, b)
  })
  it('deletes nothing for good before it knows what others did meanwhile', async () => {
    const { a, b } = await pair(), id = ada(a)!.id
    a.trash.deleteContacts([id]); a.sqlite.prepare('update trash set deleted_at = ?').run(Date.now() - 29 * 86_400_000); await both(a, b)
    b.trash.bringBack([id]); await b.go()
    // The one that does the work is started again after a break.
    a.close(); const again = await openCopy(a.dir)
    expect([again.sync.inStep(), again.count('trash')]).toEqual([false, 1])
    await again.go()
    expect([again.sync.inStep(), again.count('trash'), ada(again)?.id]).toEqual([true, 0, id])
  })
  it('goes for good on both, and who asked for silence is remembered on both', async () => {
    const { a, b } = await pair(), id = ada(a)!.id
    a.contacts.setDnd(id, { email: true }); a.trash.deleteContacts([id]); await both(a, b)
    expect(await a.trash.emptyTrash(Date.now() + 31 * 86_400_000)).toBe(1)
    await both(a, b)
    expect([a, b].map(c => c.all('select id from contacts where id = ?', id).length)).toEqual([0, 0])
    expect(b.contacts.createContact({ firstName: 'Ada', email: 'ada@example.com' }).dnd).toEqual({ email: true })
    await both(a, b); await expectSame(a, b)
  })
})

describe('offline, crashes and trouble', () => {
  it('works without internet and catches up afterwards', async () => {
    const { a, b } = await pair()
    fake.trouble = () => 'drop'
    for (let i = 0; i < 30; i++) a.contacts.createContact({ firstName: `A${i}` })
    for (let i = 0; i < 30; i++) b.contacts.createContact({ firstName: `B${i}` })
    await a.go(); await b.go()
    expect(a.sync.status()).toMatchObject({ offline: true, problem: null, phase: 'live' })
    expect(a.sync.status().waiting).toBeGreaterThan(29)
    fake.trouble = null
    await a.go(); await b.go(); await a.go()
    expect(a.sync.status()).toMatchObject({ offline: false, waiting: 0 })
    expect(a.count('contacts')).toBe(61)
    await b.go()
    await expectSame(a, b)
  })

  it('neither doubles nor loses anything when it is cut off in the middle of sending', async () => {
    const { a, b } = await pair()
    for (let i = 0; i < 1300; i++) a.db.insert(a.tables.tasks).values({ title: `Task ${i}` }).run()
    // Supabase saved the second batch, but the answer never came, and then the computer lost power.
    let n = 0
    fake.trouble = p => (p.endsWith('sync_push') && ++n === 2 ? 'forget' : n >= 2 ? 'drop' : null)
    await a.go()
    expect((await there('select count(*)::int n from crm.tasks'))[0].n).toBe(1000)
    expect(a.log()).toBe(800)
    a.close()
    fake.trouble = null
    const again = await openCopy(a.dir)
    await again.go(); await b.go()
    expect(b.count('tasks')).toBe(1300)
    expect(again.sync.status()).toMatchObject({ waiting: 0, problem: null, conflicts: [] })
    await expectSame(again, b)
  })

  it('puts in all of a round or nothing when it is cut off in the middle of receiving', async () => {
    const { a, b } = await pair()
    a.db.transaction(tx => { for (let i = 0; i < 700; i++) { const c = tx.insert(a.tables.contacts).values({ firstName: `P${i}` }).returning().get(); tx.insert(a.tables.notes).values({ contactId: c.id, body: 'x' }).run() } })
    await a.go()
    const before = everything(b)
    let n = 0
    fake.trouble = p => (p.endsWith('sync_pull') && ++n > 2 ? 'drop' : null)
    await b.go()
    expect(everything(b)).toEqual(before)
    fake.trouble = null
    await b.go()
    await expectSame(a, b)
    // The database itself fails half way: nothing of it stays, and the next round has it all.
    a.sqlite.exec(`update contacts set city = 'Rome'`)
    await a.go()
    b.sqlite.exec(`create trigger boom before update on contacts when new.first_name = 'P400' begin select raise(abort, 'disk'); end`)
    await b.go().catch(() => {})
    expect(b.one(`select count(*) n from contacts where city = 'Rome'`).n).toBe(0)
    b.sqlite.exec('drop trigger boom')
    await b.go()
    await expectSame(a, b)
    expect(b.log()).toBe(0)
  })

  it('goes on with a long first download after a restart, and changes nothing here until it is complete', async () => {
    const a = await openCopy()
    a.db.transaction(tx => { for (let i = 0; i < 1500; i++) tx.insert(a.tables.contacts).values({ firstName: `P${i}` }).run() })
    await a.connect()
    const b = await openCopy()
    b.contacts.createContact({ firstName: 'Old' })
    let n = 0
    fake.trouble = p => (p.endsWith('sync_pull') && ++n > 2 ? 'drop' : null)
    await b.connect(project, 'theirs')
    expect(b.sync.status()).toMatchObject({ phase: 'down', offline: true, progress: { done: 1000 } })
    expect(b.all('select first_name from contacts')).toEqual([{ first_name: 'Old' }])
    expect(b.duty.here()).toBe(false)
    b.close()
    fake.trouble = null
    fake.calls = []
    const again = await openCopy(b.dir)
    await again.go()
    expect(JSON.parse(fake.calls[0].body).p.after).toBeGreaterThan(900)
    expect(again.count('contacts')).toBe(1500)
    expect(fs.existsSync(path.join(b.dir, 'supabase-download.db'))).toBe(false)
    await expectSame(a, again)
  })

  it('names each problem with what to do about it, and carries on once it is solved', async () => {
    const { a } = await pair()
    const expectProblem = async (trouble: FakeSupabase['trouble'], match: RegExp, fix: string) => {
      fake.trouble = trouble
      await a.go()
      expect(a.sync.status().problem).toMatchObject({ message: expect.stringMatching(match), fix })
      fake.trouble = null
    }
    project.status = 'INACTIVE'
    await a.go()
    expect(a.sync.status().problem).toMatchObject({ fix: 'open', url: `https://supabase.com/dashboard/project/${project.ref}`, message: expect.stringMatching(/paused/) })
    project.status = 'ACTIVE_HEALTHY'
    await a.go()
    expect(a.sync.status().problem).toBeNull()
    await expectProblem(() => 402, /limited/, 'open')
    await expectProblem(p => (p.endsWith('sync_pull') ? { status: 400, code: '25006' } : null), /full/, 'open')
    const old = project.secret
    project.secret = 'sb_secret_anewonethatnobodyknowsyet1'
    a.contacts.createContact({ firstName: 'Meanwhile' })
    await a.go()
    expect(a.sync.status()).toMatchObject({ problem: { fix: 'token', message: expect.stringMatching(/key/) } })
    await a.sync.renew(token)
    expect(a.sync.status()).toMatchObject({ problem: null, waiting: 0 })
    project.secret = old
    await a.go()
    await a.sync.renew(token)
    // Someone took the schema off the list, and then deleted it altogether.
    project.schemas = project.known = 'public'
    await a.go()
    expect(a.sync.status().problem).toMatchObject({ fix: 'token', message: expect.stringMatching(/Data API/) })
    await a.sync.renew(token)
    expect(a.sync.status().problem).toBeNull()
    await project.db.exec('drop schema crm cascade')
    await a.go()
    expect(a.sync.status().problem).toMatchObject({ fix: 'token', message: expect.stringMatching(/tables/) })
    await a.sync.renew(token)
    await a.engine.syncIdle()
    expect(a.sync.status()).toMatchObject({ problem: null, phase: 'live', waiting: 0 })
    await expectSame(a)
  })

  it('does not take its own new start for somebody else, also when it was syncing that very moment', async () => {
    const a = await openCopy(), seen = { left: false, asked: 0 }
    a.contacts.createContact({ firstName: 'Ada' })
    await a.connect()
    await project.db.exec('drop schema crm cascade')
    await a.go()
    fake.trouble = path => { if (path.endsWith('sync_leave')) seen.left = true; else if (seen.left && path.endsWith('sync_about') && !seen.asked++) void a.engine.syncNow(); return null }
    await a.sync.renew(token)
    await a.engine.syncIdle()
    expect([seen.left, a.sync.status()]).toMatchObject([true, { problem: null, phase: 'live', waiting: 0 }])
    await expectSame(a)
  })

  it('notices a database that was put back from a backup, and asks', async () => {
    const { a, b } = await pair()
    a.sqlite.pragma('wal_checkpoint(truncate)')
    fs.copyFileSync(path.join(a.dir, 'crm.db'), path.join(a.dir, 'old.db'))
    a.contacts.createContact({ firstName: 'After the backup' })
    await a.go()
    a.close()
    for (const f of ['crm.db', 'crm.db-wal', 'crm.db-shm']) fs.rmSync(path.join(a.dir, f), { force: true })
    fs.copyFileSync(path.join(a.dir, 'old.db'), path.join(a.dir, 'crm.db'))
    const back = await openCopy(a.dir)
    expect(back.count('contacts')).toBe(1)
    await back.go()
    expect(back.sync.status().problem).toMatchObject({ fix: 'choose' })
    expect(back.duty.here()).toBe(false)
    expect(await back.sync.compare()).toMatchObject({ people: 2 })
    await back.sync.choose('theirs')
    await back.engine.syncIdle()
    expect(back.sync.status().problem).toBeNull()
    expect(back.count('contacts')).toBe(2)
    // It had the work before, and has it again, not some computer that is gone.
    await back.go()
    expect(back.duty.here()).toBe(true)
    await b.go()
    await expectSame(back, b)
  })

  it('notices it also when only one more round went up since, and something new waits already', async () => {
    const a = await openCopy()
    a.contacts.createContact({ firstName: 'Ada' })
    await a.connect()
    const backup = path.join(a.dir, 'earlier.db')
    await a.sqlite.backup(backup)
    a.contacts.createContact({ firstName: 'Afterwards' })
    await a.go()
    a.close()
    fs.copyFileSync(backup, path.join(a.dir, 'crm.db'))
    for (const end of ['-wal', '-shm']) fs.rmSync(path.join(a.dir, `crm.db${end}`), { force: true })
    const back = await openCopy(a.dir)
    // Whatever goes up first would make the two look alike again, and then Afterwards comes back some day.
    back.contacts.createContact({ firstName: 'Newer' })
    await back.go()
    expect(back.state.link()!.apart).toBe('rewound')
    expect((await there(`select first_name from crm.contacts order by first_name`)).map((r: any) => r.first_name)).toEqual(['Ada', 'Afterwards'])
  })
  it('stops on the others when one computer puts its own data there', async () => {
    const { a, b } = await pair(), c = await openCopy()
    c.contacts.createContact({ firstName: 'Fresh start' })
    await c.connect(project, 'mine')
    expect((await there('select first_name from crm.contacts')).map((r: any) => r.first_name)).toEqual(['Fresh start'])
    a.contacts.createContact({ firstName: 'Must not get there' })
    await a.go(); await b.go()
    expect(a.sync.status()).toMatchObject({ problem: { fix: 'choose', message: expect.stringMatching(/Another computer/) } })
    expect(a.duty.here()).toBe(false)
    expect((await there('select first_name from crm.contacts'))).toHaveLength(1)
    await b.sync.choose('theirs')
    await b.engine.syncIdle()
    await expectSame(c, b)
  })
})

describe('what stays on this computer', () => {
  it('never sends a secret, a sign-in, or what only means something here', async () => {
    const { a, b } = await pair(), secrets = ['AC0123-twilio-token', 'sk-ant-api03-verysecret', 'ya29.googletoken', 'cloudflare-secret-token', 'ghp_githubtoken']
    a.settings.setSecret('phone', { authToken: secrets[0] })
    a.settings.setSecret('ai_key', secrets[1])
    a.settings.setSecret('google_tokens', { accessToken: secrets[2] })
    a.settings.setSecret('google_tokens:123', { refreshToken: secrets[2] })
    a.settings.setSecret('cloud', { token: secrets[3] })
    a.settings.setSecret('github_token', secrets[4])
    // Saved without encrypting it by mistake.
    a.settings.setSetting('pref_oops', { key: secrets[1] })
    a.settings.setSetting('google', { historyId: 'only-here-1', unreadIds: ['x'] })
    a.settings.setSetting('google:123', { historyId: 'only-here-2' })
    a.settings.setSetting('phone_sync', { lastFull: 'only-here-3' })
    a.settings.setSetting('knowledge_seen:1', { 'only-here-4': {} })
    a.settings.setSetting('lead_downloads', { on: true, folder: 'only-here-5' })
    a.settings.setSetting('ai', { mode: 'key', keyHint: 'only-here-6', paused: true, monthlyCapUsd: 7 })
    a.settings.setSetting('practice_mode', true)
    a.settings.setAccount({ businessName: 'Acme' })
    a.db.insert(a.tables.googleEvents).values({ id: 'only-here-7', startAt: 1, endAt: 2 }).run()
    a.db.insert(a.tables.googleCalendars).values({ id: 'only-here-8', accountId: 'main', calendarId: 'c', name: 'n', syncToken: 'only-here-9' }).run()
    const k = a.db.insert(a.tables.knowledge).values({ title: 'Page', kind: 'note', body: 'text' }).returning().get()
    a.db.insert(a.tables.knowledgeChunks).values({ sourceId: k.id, path: 'p', text: 'only-here-10' }).run()
    b.settings.setSetting('ai', { mode: 'signin', keyHint: null, paused: false })
    b.sqlite.exec('delete from sync_log')
    await a.go(); await b.go()
    const sent = fake.calls.filter(x => x.path.startsWith('/project/')).map(x => x.body).join('\n')
    expect(sent).toContain('"businessName":"Acme"')
    for (const s of [...secrets, 'only-here', token, project.secret]) expect(sent, s).not.toContain(s)
    const kept = (await there('select key, secret from crm.settings')) as { key: string; secret: boolean }[]
    expect(kept.some(r => r.secret)).toBe(false)
    expect(kept.map(r => r.key).filter(key => /google|phone|cloud|github|token|supabase|oops|seen|download/.test(key))).toEqual([])
    // The other computer keeps how it is connected itself, and gets the rest.
    expect(b.settings.getSetting('ai')).toEqual({ mode: 'signin', keyHint: null, paused: true, monthlyCapUsd: 7 })
    expect(b.settings.getAccount().businessName).toBe('Acme')
    expect(a.settings.getSetting('ai_key')).toBe(secrets[1])
    // The token was used and forgotten.
    a.sqlite.pragma('wal_checkpoint(truncate)')
    expect(fs.readFileSync(path.join(a.dir, 'crm.db')).includes(token)).toBe(false)
    expect(fs.readFileSync(path.join(a.dir, 'crm.db')).includes(project.secret)).toBe(false)
    expect(JSON.stringify(a.sync.status())).not.toMatch(/sb_secret|sbp_/)
  })

  it('does not let Supabase put a secret in or take one away', async () => {
    const { a } = await pair()
    a.settings.setSecret('ai_key', 'mine')
    a.settings.setSecret('booking_key', 'mine too')
    await there(`insert into crm.settings (key, value, secret) values ('ai_key', '"theirs"', false), ('booking_key', '"theirs"', true), ('google', '{"clientId": "theirs"}', false)`)
    await a.go()
    expect(a.settings.getSetting('booking_key')).toBe('mine too')
    expect(a.settings.getSetting('ai_key')).toBe('mine')
    expect(a.settings.getSetting('google')).toBeNull()
    await there('delete from crm.settings')
    await a.go()
    expect(a.settings.getSetting('ai_key')).toBe('mine')
    // A plain setting that becomes a secret leaves Supabase.
    a.settings.setSetting('pref_x', 'plain')
    await a.go()
    expect(await there(`select 1 from crm.settings where key = 'pref_x'`)).toHaveLength(1)
    a.settings.setSecret('pref_x', 'hidden')
    await a.go()
    expect(await there(`select 1 from crm.settings where key = 'pref_x'`)).toEqual([])
  })

  it('has no plain setting that belongs to a sign-in, for every key the code uses', async () => {
    const c = await openCopy(), files = fs.globSync('server/**/*.ts').map(f => fs.readFileSync(f, 'utf8')).join('\n')
    const names = new Set([...files.matchAll(/setSecret\((?:mine\()?'([\w:]+)'/g)].map(m => m[1]))
    expect(names.size).toBeGreaterThan(3)
    for (const n of ['google_tokens', 'google_secret', 'google_app_secret', 'phone', 'cloud', 'github_token']) expect(c.model.isLocalSetting(n), n).toBe(true)
  })

  it('takes files up and brings them down, and says which were too big', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    const small = a.files.saveFile({ name: 'offer.pdf', mime: 'application/pdf', data: Buffer.from('%PDF offer'), contactId: ada })
    fake.maxFile = 1000
    a.files.saveFile({ name: 'video.mov', data: Buffer.alloc(5000) })
    await a.go()
    await vi.waitFor(() => expect(a.sync.status().files).toEqual({ waiting: 0, tooBig: [{ name: 'video.mov', size: 5000 }] }))
    expect([...project.objects.keys()]).toEqual([small.path])
    await b.go()
    await vi.waitFor(() => expect(b.files.readFile(b.files.getFile(small.id)).toString()).toBe('%PDF offer'))
    const video = b.one(`select * from files where name = 'video.mov'`)
    expect(() => b.files.readFile(b.files.getFile(video.id))).toThrow(/has not arrived here/)
    // Storage may want the key the way Supabase's own library sends it.
    fake.storageWantsBoth = true
    const second = a.files.saveFile({ name: 'b.txt', data: Buffer.from('b') })
    await a.go()
    await vi.waitFor(() => expect(project.objects.has(second.path)).toBe(true))
    await b.go()
    await vi.waitFor(() => expect(b.files.readFile(b.files.getFile(second.id)).toString()).toBe('b'))
    fake.storageWantsBoth = false
    // Asked for once, not every round.
    fake.calls = []
    await a.go(); await b.go()
    await new Promise(r => setTimeout(r, 30))
    expect(fake.count(/storage/)).toBe(0)
    fake.maxFile = 50 * 1024 * 1024
  })
})

describe('two computers, one of them does the work', () => {
  const MIN = 60_000
  /** Lets time go by at Supabase and on these computers. */
  const later = async (ms: number, ...list: Copy[]) => {
    await project.db.exec(`update crm._holder set beat_at = beat_at - interval '${ms} milliseconds'; update crm._devices set joined_at = joined_at - interval '${ms} milliseconds'`)
    for (const c of list) c.duties.age(ms)
  }

  it('leaves the work where it was, and one computer by itself goes on without internet', async () => {
    const { a, b } = await pair()
    expect(a.sync.status().work).toMatchObject({ state: 'here' })
    expect(b.sync.status().work).toMatchObject({ state: 'elsewhere', computer: expect.any(String) })
    expect([a.duty.here(), b.duty.here()]).toEqual([true, false])
    const alone = await openCopy(), own = await fake.addProject('Alone')
    await alone.connect(own)
    fake.trouble = () => 'drop'
    await alone.go()
    alone.duties.age(60 * MIN)
    expect(alone.duty.here()).toBe(true)
    // With another computer around it has to stop well before that one may take over.
    await a.go()
    fake.trouble = null
    await a.go()
    fake.trouble = () => 'drop'
    a.duties.age(3 * MIN)
    expect(a.duty.here()).toBe(false)
    fake.trouble = null
    await a.go()
    expect(a.duty.here()).toBe(true)
    fake.projects.delete(own.ref)
    alone.close()
    await own.db.close()
  })

  it('moves by a click: the one that has it finishes first, and there is never a moment with two', async () => {
    const { a, b } = await pair()
    await a.go()
    let begun = 0
    b.onDuty(() => begun++)
    expect(begun).toBe(0)
    a.contacts.createContact({ firstName: 'Last words' })
    await b.sync.workOnThis(true)
    expect(b.sync.status().work.state).toBe('moving')
    expect([a.duty.here(), b.duty.here()]).toEqual([true, false])
    await a.go()
    expect([a.duty.here(), b.duty.here()]).toEqual([false, false])
    await a.go()
    await b.go()
    expect([a.duty.here(), b.duty.here()]).toEqual([false, true])
    expect(begun).toBe(1)
    expect(b.count('contacts')).toBe(2)
    await a.go()
    expect(a.sync.status().work).toMatchObject({ state: 'elsewhere' })
    // And back.
    await a.sync.workOnThis(true)
    await b.go(); await b.go(); await a.go()
    expect([a.duty.here(), b.duty.here()]).toEqual([true, false])
  })

  it('waits for a message that is just going out before it hands over', async () => {
    const { a, b } = await pair(), ada = a.one('select id from contacts').id
    await a.go()
    const conv = a.db.insert(a.tables.conversations).values({ contactId: ada }).returning().get()
    a.db.insert(a.tables.messages).values({ id: 'm', conversationId: conv.id, contactId: ada, channel: 'sms', direction: 'out', status: 'sending', body: 'x', provider: 'twilio' }).run()
    await b.sync.workOnThis(true)
    await a.go(); await a.go(); await b.go()
    expect([a.duty.here(), b.duty.here()]).toEqual([false, false])
    a.db.update(a.tables.messages).set({ status: 'sent' }).run()
    await a.go(); await a.go(); await b.go()
    expect(b.duty.here()).toBe(true)
  })

  it('takes over by itself only after minutes of silence, and the old one stays quiet when it wakes up', async () => {
    const { a, b } = await pair()
    // It hears that there is another one, and says so the next time.
    await a.go(); await a.go()
    await later(2 * MIN, a, b)
    await b.go()
    expect(b.duty.here()).toBe(false)
    await later(4 * MIN, a, b)
    expect(a.duty.here()).toBe(false)
    await b.go()
    expect(b.duty.here()).toBe(true)
    // The first one wakes up. It asks before it does anything.
    expect(a.duty.here()).toBe(false)
    await a.go()
    expect(a.duty.here()).toBe(false)
    expect(a.sync.status().work.state).toBe('elsewhere')
  })

  it('does not take over by itself when things would fail there, or when the other one never heard of it', async () => {
    const { a, b } = await pair()
    a.settings.setSecret('phone', { accountSid: 'AC1', number: '+14155550100', readyAt: 1 })
    await a.go(); await b.go()
    expect(b.sync.status().work.missing).toEqual(['Twilio'])
    await later(10 * MIN, a, b)
    await b.go()
    expect(b.duty.here()).toBe(false)
    expect(b.sync.status().work.state).toBe('nobody')
    // A click is enough then, because the other one has stopped by itself long ago.
    b.settings.setSetting('practice_mode', true)
    await b.sync.workOnThis(true)
    expect(b.duty.here()).toBe(true)
    // What went out for real over there must not turn into practice here.
    expect(b.settings.getSetting('practice_mode')).toBe(false)
    expect(b.one('select title from notifications order by created_at desc').title).toMatch(/^Connect Twilio on /)
    // Someone who comes later cannot tell whether the last one is off or only offline.
    await later(10 * MIN, a, b)
    const c = await openCopy()
    await c.connect(project, 'theirs')
    await c.go()
    expect(c.duty.here()).toBe(false)
    expect(c.sync.status().work).toMatchObject({ unsure: true })
  })

  it('sends by hand through the computer that does the work, and never as practice by mistake', async () => {
    const { a, b } = await pair()
    a.settings.setSecret('phone', { accountSid: 'AC1', number: '+14155550100', readyAt: 1 })
    a.settings.setSetting('practice_mode', true)
    const bob = a.contacts.createContact({ firstName: 'Bob', phone: '+14155550101' }).id
    await a.go(); await b.go()
    const sent = await b.messages.sendMessage({ contactId: bob, channel: 'sms', body: 'Hi Bob' })
    expect(sent).toMatchObject({ status: 'scheduled', provider: 'twilio', fromAddress: '+14155550100' })
    await b.messages.deliver(sent.id)
    expect(b.one('select status from messages').status).toBe('scheduled')
    await b.go(); await a.go()
    expect(a.one('select status, scheduled_at <= ? due from messages', Date.now())).toEqual({ status: 'scheduled', due: 1 })
    // To someone made up it stays practice, and needs nobody else.
    const eve = b.contacts.createContact({ firstName: 'Eve', phone: '+14155550102' }).id
    b.sqlite.prepare('update contacts set sample = 1 where id = ?').run(eve)
    expect(await b.messages.sendMessage({ contactId: eve, channel: 'sms', body: 'Hi' })).toMatchObject({ status: 'sent', provider: 'practice' })
  })

  it('waits with a message until its file has arrived', async () => {
    const { a, b } = await pair()
    a.settings.setSecret('phone', { accountSid: 'AC1', number: '+14155550100', readyAt: 1 })
    const bob = a.contacts.createContact({ firstName: 'Bob', phone: '+14155550101' }).id
    await a.go(); await b.go()
    const file = b.files.saveFile({ name: 'a.txt', data: Buffer.from('a') })
    fake.trouble = p => (p.includes('/storage/') ? 503 : null)
    const { id } = await b.messages.sendMessage({ contactId: bob, channel: 'sms', body: 'See this', fileIds: [file.id] })
    await b.go(); await a.go()
    await a.messages.deliver(id)
    expect(a.one('select status from messages').status).toBe('scheduled')
  })

  it('hands on what happened, so automations run once and on one computer', async () => {
    const { a, b } = await pair(), heard: string[] = []
    a.bus.onEvent(e => { heard.push(`a ${e.type} ${e.actor}`) })
    b.bus.onEvent(e => { heard.push(`b ${e.type}`) })
    b.bus.runAs({ actor: 'me', depth: 0 }, () => b.contacts.createContact({ firstName: 'New' }))
    await b.bus.eventsSettled()
    expect(heard).toEqual([])
    await b.go(); await a.go(); await a.bus.eventsSettled()
    expect(heard).toEqual(['a contact.created me'])
    await a.go(); await b.go()
    expect([a.count('waiting_events'), b.count('waiting_events')]).toEqual([0, 0])
    expect(heard).toHaveLength(1)
  })

  it('runs background jobs only where the work is done, except those about the computer itself', async () => {
    const { a, b } = await pair(), ran: string[] = []
    for (const [name, c] of [['a', a], ['b', b]] as const) {
      const { every, stopAll } = c.ticker
      await every(1e6, 'shared', () => { ran.push(`${name} shared`) })()
      await every(1e6, 'own', () => { ran.push(`${name} own`) }, { everywhere: true })()
      stopAll()
    }
    expect(ran).toEqual(['a shared', 'a own', 'b own'])
  })

  it('hands a workflow over in the middle', async () => {
    const { a, b } = await pair(), ada = b.one('select id from contacts').id
    const run = b.db.transaction(tx => {
      const graph = { triggers: [], steps: [{ id: 's1', type: 'add_tag', name: 'Tag', config: {} }] } as never
      const w = tx.insert(b.tables.workflows).values({ name: 'W', status: 'published', draft: graph, settings: {} as never }).returning().get()
      const v = tx.insert(b.tables.workflowVersions).values({ workflowId: w.id, version: 1, graph, settings: {} as never }).returning().get()
      return tx.insert(b.tables.workflowRuns).values({ workflowId: w.id, versionId: v.id, contactId: ada, stepId: 's1' }).returning().get()
    })
    await b.workflows.advance(run.id)
    expect(b.one('select status, resume_at <= ? due from workflow_runs', Date.now())).toEqual({ status: 'waiting', due: 1 })
    await b.go(); await a.go()
    expect(a.one('select status from workflow_runs').status).toBe('waiting')
  })

  it('stops for good on a copy that is disconnected while the others go on', async () => {
    const { a, b } = await pair()
    await a.go()
    await a.sync.disconnect()
    expect(a.sync.status()).toMatchObject({ project: null, work: { state: 'off' } })
    expect(a.duty.here()).toBe(false)
    expect(a.count('contacts')).toBe(1)
    expect((await there('select count(*)::int n from crm.contacts'))[0].n).toBe(1)
    expect(a.all(`select name from sqlite_master where type = 'trigger' and name glob 'sync_*'`)).toEqual([])
    a.contacts.createContact({ firstName: 'Only here now' })
    expect(a.log()).toBe(0)
    // The other one hears that nobody does the work any more.
    await b.go()
    expect(b.duty.here()).toBe(true)
    await a.sync.workOnThis(true)
    expect(a.duty.here()).toBe(true)
    // The last one goes on as if nothing had happened.
    await b.sync.disconnect()
    expect(b.duty.here()).toBe(true)
    expect(b.settings.getSetting('supabase_key')).toBeNull()
  })
})
