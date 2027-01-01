import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { is } from 'drizzle-orm'
import { toSnakeCase } from 'drizzle-orm/casing'
import { getTableConfig, integer, SQLiteTable, sqliteTable, text, type SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { between, DATA, STEPS, take } from '../server/db/update.ts'
import * as schema from '../server/db/schema.ts'
import { setupSql, tableList, VERSION } from '../server/sync/supabase.ts'
import { LOCAL_COLUMNS, LOCAL_TABLES } from '../server/sync/tables.ts'
import { at as clock, NOW as THEN, oldCampaigns, oldId } from './old-campaigns.ts'
import { FakeSupabase } from './supabase-fake.ts'

/**
 * Every change to the database reaches everybody by itself: this computer, a connected Supabase, and every other computer on it.
 * The first part guards that nobody forgets a step. It covers migrations that do not exist yet without anyone writing a test for them.
 */
// Long, because a busy computer can take ten times as long as usual.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

const MIGRATIONS = path.join(import.meta.dirname, '../server/db/migrations'), VERSIONS = path.join(import.meta.dirname, 'versions')
type Row = Record<string, unknown>
type Model = ReturnType<typeof tableList>['tables']
const JOURNAL = (JSON.parse(fs.readFileSync(path.join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: { idx: number; when: number; tag: string }[] }).entries, LAST = JOURNAL.at(-1)!
const modelFile = (tag: string) => path.join(VERSIONS, `${tag}.json`)
const modelOf = (tag: string) => JSON.parse(fs.readFileSync(modelFile(tag), 'utf8')) as Model
const BETWEEN = process.env.UPDATES === 'between', mine = (j: { idx: number }) => j.idx % 2 === (BETWEEN ? 0 : 1)
const temp = (name: string) => fs.mkdtempSync(path.join(os.tmpdir(), `crm-${name}-`))
const folders: string[] = []
afterAll(() => { for (const f of folders) fs.rmSync(f, { recursive: true, force: true }) })

// ---- A version of the CRM from the future ----

/** What an update can do to records and tables, all of it at once: another name for a required column, a sum that must not be done twice, records made from others, deleted ones, another kind of value, a table that goes. */
const FUTURE = `
CREATE TABLE \`gadgets\` (\`id\` text PRIMARY KEY NOT NULL, \`contact_id\` text NOT NULL, \`label\` text NOT NULL, \`size\` integer DEFAULT 3 NOT NULL, FOREIGN KEY (\`contact_id\`) REFERENCES \`contacts\`(\`id\`) ON UPDATE no action ON DELETE cascade);--> statement-breakpoint
CREATE UNIQUE INDEX \`gadgets_label\` ON \`gadgets\` (\`label\`);--> statement-breakpoint
INSERT INTO \`gadgets\` (\`id\`, \`contact_id\`, \`label\`) SELECT 'g-' || \`id\`, \`id\`, \`first_name\` || ' ' || \`id\` FROM \`contacts\`;--> statement-breakpoint
ALTER TABLE \`templates\` RENAME COLUMN \`name\` TO \`title\`;--> statement-breakpoint
UPDATE \`stages\` SET \`probability\` = \`probability\` + 1;--> statement-breakpoint
UPDATE \`custom_values\` SET \`value\` = json_array(\`value\`);--> statement-breakpoint
DELETE FROM \`notes\` WHERE \`body\` = 'not needed any more';--> statement-breakpoint
ALTER TABLE \`tags\` ADD \`shared\` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE \`tags\` SET \`shared\` = 1 WHERE \`name\` LIKE 'team %';--> statement-breakpoint
DROP TABLE \`blocklist\``
/** A folder with the real migrations and one more. `base`: with the ones of another such folder. */
function folderWith(sql: string, tag = '9999_future', base = MIGRATIONS) {
  const dir = temp('migrations'), file = path.join(dir, 'meta/_journal.json')
  folders.push(dir)
  fs.cpSync(base, dir, { recursive: true })
  const journal = JSON.parse(fs.readFileSync(file, 'utf8')), last = journal.entries.at(-1)
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag })
  fs.writeFileSync(file, JSON.stringify(journal))
  fs.writeFileSync(path.join(dir, `${tag}.sql`), sql)
  return dir
}
const id = () => text().primaryKey().$defaultFn(() => crypto.randomUUID()), now = () => integer().notNull().$defaultFn(() => Date.now())
const futureSchema = (real: typeof schema) => ({
  ...real, blocklist: undefined,
  gadgets: sqliteTable('gadgets', { id: id(), contactId: text().notNull().references(() => real.contacts.id, { onDelete: 'cascade' }), label: text().notNull().unique('gadgets_label'), size: integer().notNull().default(3) }),
  templates: sqliteTable('templates', { id: id(), title: text().notNull(), channel: text().notNull(), subject: text(), body: text().notNull().default(''), updatedAt: now() }),
  customValues: sqliteTable('custom_values', { id: id(), name: text().notNull(), key: text().notNull().unique(), value: text({ mode: 'json' }).notNull().default(''), updatedAt: now() }),
  tags: sqliteTable('tags', { id: id(), name: text().notNull().unique(), color: text().notNull().default('#64748B'), description: text(), createdAt: now(), shared: integer({ mode: 'boolean' }).notNull().default(false) }),
})
const futureFolder = folderWith(FUTURE)

// ---- Computers ----

type Release = { folder?: string; schema?: (real: typeof schema) => object; /** Raises the version of the functions in Supabase. */ functions?: number }
const next: Release = { folder: futureFolder, schema: futureSchema }
let fake: FakeSupabase, project: Awaited<ReturnType<FakeSupabase['addProject']>>, token: string
const running: { dir: string; close(): void }[] = []
/** One computer with this version of the CRM. Give it the folder of another one to update that. */
async function start(release: Release = {}, dir = temp('update')) {
  folders.push(dir)
  vi.resetModules()
  vi.doUnmock('../server/db/schema.ts')
  process.env.CRM_DATA_DIR = dir
  delete process.env.CRM_DB_MEMORY
  if (release.folder) process.env.CRM_MIGRATIONS = release.folder; else delete process.env.CRM_MIGRATIONS
  if (release.schema) vi.doMock('../server/db/schema.ts', async original => release.schema!(await original<typeof schema>()))
  const [{ sqlite }, sync, engine, supabase, model, duty, duties, convert, state, settings] = await Promise.all([
    import('../server/db/index.ts'), import('../server/services/sync.ts'), import('../server/sync/engine.ts'), import('../server/sync/supabase.ts'), import('../server/sync/tables.ts'), import('../server/lib/duty.ts'),
    import('../server/sync/duty.ts'), import('../server/sync/convert.ts'), import('../server/sync/state.ts'), import('../server/lib/settings.ts'),
  ])
  supabase.useFakeSupabase(fake.url, { lookMs: 1, requestMs: 120_000 })
  // What startSync does.
  if (state.link()) model.watchChanges()
  duties.startOfDay()
  const all = (sql: string, ...args: unknown[]) => sqlite.prepare(sql).all(...args) as Record<string, any>[]
  const c = {
    dir, sqlite, sync, engine, supabase, model, duty: duty.duty, duties, state, settings, portion: convert.portion, all,
    one: (sql: string, ...args: unknown[]) => all(sql, ...args)[0],
    log: () => sqlite.prepare('select count(*) from sync_log').pluck().get() as number,
    go: async () => { await engine.syncNow(); await engine.syncIdle() },
    connect: async (keep?: 'theirs' | 'mine') => { await sync.connect({ token, ref: project.ref, keep }); await engine.syncIdle() },
    problem: () => sync.status().problem, copies: () => { const at = path.join(dir, 'backups/updates'); return fs.existsSync(at) ? fs.readdirSync(at).sort() : [] },
    close: () => { if (sqlite.open) sqlite.close() },
  }
  running.push(c)
  return c
}
type Computer = Awaited<ReturnType<typeof start>>
const update = (c: Computer, release: Release = next) => { c.close(); return start(release, c.dir) }

beforeAll(async () => { fake = await new FakeSupabase().start(); project = await fake.addProject(); token = fake.addToken() })
afterAll(() => fake.stop())
const empty = async () => { await project.db.exec('drop schema if exists crm cascade; truncate storage.buckets'); Object.assign(project, { schemas: 'public,graphql_public', known: 'public,graphql_public', status: 'ACTIVE_HEALTHY' }); project.objects.clear() }
beforeEach(async () => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); await empty(); fake.calls = [] })
afterEach(() => { vi.restoreAllMocks(); fake.trouble = fake.reword = null; for (const c of running.splice(0)) c.close() })

const there = (sql: string, ...values: unknown[]) => fake.byHand(project, sql, values)
const sorted = (rows: Row[], pk: string[]) => rows.toSorted((a, b) => (JSON.stringify(pk.map(k => a[k])) < JSON.stringify(pk.map(k => b[k])) ? -1 : 1))
/** Everything that is shared, table by table. */
const here = (c: Computer) => Object.fromEntries(c.model.TABLES.map(t => [t.name, sorted(c.all(`select * from "${t.name}"`).map(r => c.model.toWire(t, r)).map(r => (t.name === 'settings' ? c.model.shareSetting(r) : r)).filter(r => r !== null), t.pk)]))
const inSupabase = async (c: Computer) => Object.fromEntries(await Promise.all(c.model.TABLES.map(async t => [t.name, sorted((await there(`select to_jsonb(x) - '{_rev,_at,_by}'::text[] r from crm."${t.name}" x`)).map((r: any) => r.r), t.pk)])))
async function expectSame(...computers: Computer[]) {
  const mine = here(computers[0])
  expect(await inSupabase(computers[0])).toEqual(mine)
  for (const c of computers) { expect(here(c)).toEqual(mine); expect(c.log()).toBe(0); expect(c.problem()).toBeNull() }
}
/** Everything there is to compare about a project: tables, columns, types, defaults, what is required, keys, functions, rights. */
async function anatomy() {
  const [columns, keys, indexes, triggers, functions, tables, listed, rest] = await Promise.all([
    there(`select c.relname || '.' || a.attname k, format_type(a.atttypid, a.atttypmod) type, a.attnotnull required, pg_get_expr(d.adbin, d.adrelid) "default", col_description(c.oid, a.attnum) note from pg_attribute a join pg_class c on c.oid = a.attrelid left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum where c.relnamespace = 'crm'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped order by 1`),
    there(`select conrelid::regclass::text || ' ' || conname k, pg_get_constraintdef(oid) def, condeferrable, condeferred from pg_constraint where connamespace = 'crm'::regnamespace and contype <> 'n' order by 1`),
    there(`select indexname k, indexdef from pg_indexes where schemaname = 'crm' order by 1`),
    there(`select tgrelid::regclass::text || ' ' || tgname k, pg_get_triggerdef(oid) def from pg_trigger where not tgisinternal and tgrelid in (select oid from pg_class where relnamespace = 'crm'::regnamespace) order by 1`),
    there(`select oid::regprocedure::text k, pg_get_functiondef(oid) def, prosecdef, proowner::regrole::text owner, (select array_agg(x::text order by x::text) from unnest(proacl) x) rights from pg_proc where pronamespace = 'crm'::regnamespace order by 1`),
    there(`select relname k, relkind::text, relrowsecurity, relowner::regrole::text owner, (select array_agg(x::text order by x::text) from unnest(relacl) x) rights, obj_description(oid) note from pg_class where relnamespace = 'crm'::regnamespace and relkind in ('r', 'S', 'v') order by 1`),
    there('select * from crm._tables order by name'),
    there(`select version, data, closing, work, (select count(*)::int from crm._staged) staged, (select array_agg(x::text order by x::text) from unnest(nspacl) x) rights from crm._meta, pg_namespace where nspname = 'crm'`),
  ])
  return { columns, keys, indexes, triggers, functions, tables, listed, rest }
}
const freshAnatomy = async (release: Release = {}) => { await empty(); const c = await start(release); await c.connect(); const a = await anatomy(); c.close(); return a }

// ---- Filling a database of any version ----

const kinds = new Map(JOURNAL.filter(j => fs.existsSync(modelFile(j.tag))).toReversed().flatMap(j => modelOf(j.tag).flatMap(t => t.columns.map(c => [`${t.name}.${c.name}`, c] as const))))
/** Two records in every table: one with something in every column, and one with only what is required. */
function fill(db: Database.Database) {
  const tables = db.prepare(`select name from pragma_table_list where schema = 'main' and type = 'table' and name not glob '[_]*' and name not glob 'sqlite*' and name not in ('sync_log', 'sync_state', 'sync_files', 'waiting_events')`).pluck().all() as string[], made = new Map<string, Row>()
  const links = (t: string) => db.pragma(`foreign_key_list("${t}")`) as { from: string; table: string; to: string }[]
  const add = (t: string) => {
    if (made.has(`${t} full`)) return
    for (const l of links(t)) if (l.table !== t) add(l.table)
    for (const round of ['full', 'bare']) {
      const row: Row = {}
      for (const c of db.pragma(`table_info("${t}")`) as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[]) {
        const link = links(t).find(l => l.from === c.name), known = kinds.get(`${t}.${c.name}`), json = known ? known.type === 'json' : /^'[[{]/.test(c.dflt_value ?? '')
        if (round === 'bare' && !c.notnull && !c.pk) row[c.name] = null
        else if (link) row[c.name] = made.get(`${link.table} ${round}`)![link.to]
        else if (t === 'settings' && c.name === 'key') row[c.name] = `pref_${round}`
        else if (c.name === 'secret') row[c.name] = 0
        else if (json) row[c.name] = /^'\[/.test(c.dflt_value ?? '') ? '["x",{"a":1}]' : JSON.stringify({ text: `${t} ${round} Zoë 🙂`, list: [1, null], channels: ['email'] })
        else if (/int/i.test(c.type)) row[c.name] = known?.type === 'bool' ? Number(round === 'full') : known?.ms ? 1_798_107_356_027 : c.pk ? (round === 'full' ? 1 : 2) : 42
        else if (/real/i.test(c.type)) row[c.name] = 0.1 + 0.2
        else row[c.name] = `${t}.${c.name} ${round} "quoted"`
      }
      db.prepare(`insert into "${t}" (${Object.keys(row).map(x => `"${x}"`).join(', ')}) values (${Object.keys(row).map(x => `@${x}`).join(', ')})`).run(row)
      made.set(`${t} ${round}`, row)
    }
  }
  db.pragma('foreign_keys = ON')
  db.transaction(() => tables.forEach(add))()
}
/** The data folder of somebody who stopped at this version, with something in every table. */
function folderAt(version: number) {
  const dir = temp('old'), db = new Database(path.join(dir, 'crm.db'))
  folders.push(dir)
  db.pragma('journal_mode = WAL')
  take(db, between(0, version))
  fill(db)
  return { dir, db }
}
const wire = (db: Database.Database, t: Model[number]) => (db.prepare(`select ${t.columns.map(c => `"${c.name}"`).join(', ')} from "${t.name}"`).all() as Row[]).map(r => Object.fromEntries(t.columns.map(c => [c.name, r[c.name] == null ? null : c.type === 'json' ? JSON.parse(String(r[c.name])) : c.type === 'bool' ? !!r[c.name] : r[c.name]])))
/** Supabase as that version left it, connected to that folder. */
async function supabaseAt(version: number, db: Database.Database, model: Model, functions = setupSql()) {
  await project.db.transaction(async tx => {
    await tx.exec('set local role project_owner')
    await tx.exec(functions)
    // Version 1 of the functions took the list alone.
    await tx.query('select crm.sync_upgrade($1::jsonb)', [JSON.stringify({ fresh: true, data: version, tables: model })])
    await tx.exec(`insert into storage.buckets (id, name, public) values ('crm-files', 'crm-files', false) on conflict do nothing`)
    await tx.exec(`select set_config('crm.device', 'this-one', true)`)
    for (const t of model) {
      const cols = t.columns.map(c => `"${c.name}"`).join(', ')
      await tx.query(`insert into crm."${t.name}" (${cols}, _at, _by) select ${cols}, 1000, 'this-one' from jsonb_populate_recordset(null::crm."${t.name}", $1::jsonb)`, [JSON.stringify(wire(db, t))])
    }
    await tx.exec(`insert into crm._devices (id, name, push_no) values ('this-one', 'This one', 1)`)
  })
  project.schemas = project.known = 'public,graphql_public,crm'
  const [{ epoch }] = await there('select epoch from crm._meta'), [{ rev }] = await there('select last_value rev from crm._rev')
  db.prepare('insert into sync_state (key, value) values (?, ?)').run('link', JSON.stringify({ ref: project.ref, name: 'My project', organization: 'Acme', device: 'this-one', epoch, after: rev, pushNo: 1, offset: 0, phase: 'live', total: 0, mine: true, alone: true, shape: Object.fromEntries(model.map(t => [t.name, t.columns.map(c => c.name)])) }))
}
const shared = JOURNAL.filter(j => fs.existsSync(modelFile(j.tag)))

if (!BETWEEN) describe('nobody forgets a step', () => {
  it('has the same tables in schema.ts and in the migrations', () => {
    const db = new Database(':memory:'), name = (c: SQLiteColumn) => (c.keyAsName ? toSnakeCase(c.name) : c.name)
    take(db, STEPS)
    const literal = (v: unknown) => (v === undefined ? null : typeof v === 'object' ? `'${JSON.stringify(v).replaceAll("'", "''")}'` : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v))
    const wanted = Object.values(schema).filter(v => is(v, SQLiteTable)).map(t => getTableConfig(t as SQLiteTable)).map(t => ({
      name: t.name,
      columns: t.columns.map(c => ({ name: name(c), type: c.getSQLType(), required: c.notNull, default: literal(c.default) })).sort((a, b) => (a.name < b.name ? -1 : 1)),
      pk: (t.primaryKeys[0]?.columns ?? t.columns.filter(c => c.primary)).map(name),
      parents: t.foreignKeys.map(f => { const r = f.reference(); return `${name(r.columns[0])} > ${getTableConfig(r.foreignTable).name}.${name(r.foreignColumns[0])} ${f.onDelete ?? 'no action'}` }).sort(),
      indexes: [...t.indexes.map(i => `${i.config.name} ${i.config.unique ? 'unique ' : ''}${i.config.columns.map(c => name(c as SQLiteColumn))}`), ...t.columns.filter(c => c.isUnique).map(c => `${c.uniqueName} unique ${name(c)}`)].sort(),
    }))
    const made = wanted.map(({ name: t }) => ({
      name: t,
      columns: (db.pragma(`table_info("${t}")`) as any[]).map(c => ({ name: c.name, type: c.type.toLowerCase(), required: !!c.notnull, default: c.dflt_value })).sort((a, b) => (a.name < b.name ? -1 : 1)),
      pk: (db.pragma(`table_info("${t}")`) as any[]).filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name),
      parents: (db.pragma(`foreign_key_list("${t}")`) as any[]).map(f => `${f.from} > ${f.table}.${f.to} ${f.on_delete.toLowerCase()}`).sort(),
      indexes: (db.pragma(`index_list("${t}")`) as any[]).filter(i => i.origin === 'c').map(i => `${i.name} ${i.unique ? 'unique ' : ''}${(db.pragma(`index_info("${i.name}")`) as any[]).map(c => c.name)}`).sort(),
    }))
    expect(made, 'server/db/schema.ts and the migrations do not say the same. Run "npm run db:generate" after every change to schema.ts.').toEqual(wanted)
    const extra = (db.prepare(`select name from pragma_table_list where schema = 'main' and type = 'table' and name not glob '[_]*' and name not glob 'sqlite*'`).pluck().all() as string[]).filter(t => !wanted.some(w => w.name === t))
    expect(extra, 'The migrations leave these tables behind, and schema.ts does not know them').toEqual([])
  })

  it('has its migrations in order, each one newer than the last', () => {
    expect(JOURNAL.map(j => j.tag)).toEqual(fs.readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort().map(f => f.slice(0, -4)))
    // Who is at the later one already never gets one that claims to be older. That happens when two branches come together.
    for (const [i, j] of JOURNAL.entries()) if (i) expect(j.when, `${j.tag} has an older "when" in _journal.json than the one before it. Delete it and run "npm run db:generate" again.`).toBeGreaterThan(JOURNAL[i - 1].when)
  })

  it('knows what every version looks like in Supabase', () => {
    const model = tableList().tables, file = modelFile(LAST.tag), line = (m: Model) => `[\n${m.map(t => JSON.stringify(t)).join(',\n')}\n]\n`, plain = (m: Model) => m.map(t => ({ ...t, columns: t.columns.toSorted((a, b) => (a.name < b.name ? -1 : 1)) })).sort((a, b) => (a.name < b.name ? -1 : 1))
    if (!fs.existsSync(file)) {
      expect(process.env.CI, `tests/versions/${LAST.tag}.json is missing. Run the tests once on your computer and add the file it makes.`).toBeUndefined()
      fs.writeFileSync(file, line(model))
    }
    // Also catches what no migration shows: text that became JSON, or a table that stays on the computer from now on.
    expect(plain(JSON.parse(line(model))), 'What goes to Supabase changed without a migration, so connected projects would never hear of it. Add one, even if it is empty: "npx drizzle-kit generate --custom".').toEqual(plain(modelOf(LAST.tag)))
    for (const [i, j] of shared.entries()) if (i) for (const t of modelOf(j.tag)) { const was = modelOf(shared[i - 1].tag).find(x => x.name === t.name); if (was) expect(t.pk, `The primary key of ${t.name} must stay. Make a new table instead.`).toEqual(was.pk) }
  })

  it('converts records the same way on every computer', () => {
    const differs = /\brandom(blob)?\s*\(|\bcurrent_(timestamp|time|date)\b|\browid\b|'(now|localtime)'|\b(unixepoch|strftime|julianday|datetime|date|time)\(\s*\)/i
    for (const j of JOURNAL.slice(6)) expect(differs.exec(fs.readFileSync(path.join(MIGRATIONS, `${j.tag}.sql`), 'utf8').replace(/--(?!>).*$/gm, ''))?.[0], `${j.tag} uses this, which gives something else on every computer. Work ids and times out from what is in the records.`).toBeUndefined()
    // Parts of a migration that are written in code, see IN_CODE in update.ts.
    expect(/\brandom\w*\(|Date\.now|new Date\(\)|performance\.|from '\.\.?\//i.exec(fs.readFileSync('server/db/campaigns-to-automations.ts', 'utf8'))?.[0]).toBeUndefined()
  })

  it('gives Supabase newer functions when setup.sql changes', () => {
    const marks: Record<number, string> = JSON.parse(fs.readFileSync(path.join(VERSIONS, 'setup.json'), 'utf8')), mark = createHash('sha256').update(fs.readFileSync('server/sync/setup.sql', 'utf8').replaceAll('\r\n', '\n')).digest('hex')
    if (!marks[VERSION] && !process.env.CI) fs.writeFileSync(path.join(VERSIONS, 'setup.json'), `${JSON.stringify({ ...marks, [VERSION]: mark }, null, 2)}\n`)
    else expect(mark, 'server/sync/setup.sql changed. Raise VERSION in server/sync/supabase.ts, or connected projects never get it, then run the tests once and add what changed in tests/versions.').toBe(marks[VERSION])
  })
})

describe('from every earlier version', () => {
  it.each(JOURNAL.slice(2, -1).filter(mine).map(j => [j.tag, j.when]))('%s: a full database goes through, and a new Supabase gets all of it', async (_, version) => {
    const { dir, db } = folderAt(version)
    db.close()
    const c = await start({}, dir)
    expect(c.sqlite.pragma('foreign_key_check')).toEqual([])
    expect(c.copies()).toHaveLength(1)
    const before = here(c)
    await c.connect()
    expect(here(c)).toEqual(before)
    await expectSame(c)
  })

  it.each(shared.slice(0, -1).filter(mine).map(j => [j.tag, j.when]))('%s: a full Supabase goes along, with what this computer had not heard of and what it had not sent', async (tag, version) => {
    const model = modelOf(tag), fresh = await freshAnatomy()
    await empty()
    const { dir, db } = folderAt(version)
    await supabaseAt(version, db, model)
    // Written by another computer of that version while this one was closed.
    await there(`insert into crm.contacts (id, first_name, email) values ('news', 'News', 'news@example.com')`)
    // Changed here, and not sent yet.
    db.exec(`update contacts set city = 'Rome' where first_name like '% full%'; insert into sync_log (tbl, pk, at) select 'contacts', id, ${Date.now()} from contacts where city = 'Rome'`)
    db.close()
    const c = await start({}, dir), before = here(c)
    c.settings.setSecret('supabase_key', project.secret)
    await c.go()
    expect(c.problem()).toBeNull()
    await expectSame(c)
    const after = here(c)
    for (const [t, rows] of Object.entries(before)) expect(after[t].filter(r => t !== 'contacts' || r.id !== 'news'), t).toEqual(rows)
    expect(c.one(`select first_name from contacts where id = 'news'`)).toEqual({ first_name: 'News' })
    expect(c.sync.status().conflicts.map(x => x.at)).toEqual(before.sync_conflicts.map(x => x.created_at))
    // Exactly what a new project looks like.
    expect(await anatomy()).toEqual(fresh)
  })
})

if (!BETWEEN) describe('0006, campaigns and workflows are one thing', () => {
  it.each(['0004', '0005'])('comes out the same on two computers and in Supabase, whichever of them brings it, from %s', async version => {
    const from = JOURNAL.find(j => j.tag.startsWith(version))!, dir = temp('old'), other = temp('old'), db = new Database(path.join(dir, 'crm.db')), at = 1_798_107_356_027, uuid = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`
    folders.push(dir, other)
    take(db, between(0, from.when))
    const add = (table: string, row: Row) => db.prepare(`insert into ${table} (${Object.keys(row).map(k => `"${k}"`).join(', ')}) values (${Object.keys(row).map(k => `@${k}`).join(', ')})`).run(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v && typeof v === 'object' ? JSON.stringify(v) : v])))
    const graph = { triggers: [{ id: 't1', type: 'email_opened', config: {} }, { id: 't2', type: 'campaign_event', config: { campaignId: 'k1', what: 'replied' } }], steps: [{ id: 's1', type: 'add_to_campaign', config: { campaignId: 'k1' } }, { id: 's2', type: 'stop_campaign', config: {} }] }, runs = { allowReentry: false, stopOnResponse: false }
    for (const n of [1, 2]) { add('contacts', { id: uuid(n), first_name: `P${n}`, email: `p${n}@example.com`, created_at: at, updated_at: at }); add('conversations', { id: `v${n}`, contact_id: uuid(n), created_at: at }) }
    add('workflows', { id: uuid(8), name: 'Welcome', status: 'published', draft: graph, settings: { ...runs, stopOnResponse: true }, version_id: 'ver', created_at: at, updated_at: at }); add('workflow_versions', { id: 'ver', workflow_id: uuid(8), version: 1, graph, settings: runs, created_at: at })
    // Two of them began in the same moment.
    for (const [id, contact, status] of [['r1', 1, 'completed'], ['r3', 1, 'completed'], ['r2', 2, 'waiting']] as const) add('workflow_runs', { id, workflow_id: uuid(8), version_id: 'ver', contact_id: uuid(contact), status, trigger: { type: 'manual' }, created_at: at })
    add('campaigns', { id: 'k1', name: 'Agencies', steps: [], settings: {}, mailbox_ids: [], created_at: at, updated_at: at }); add('campaign_leads', { id: 'l1', campaign_id: 'k1', contact_id: uuid(1), status: 'active', created_at: at })
    for (const [id, more] of [['m1', { source: 'workflow', run_id: 'r1' }], ['m2', { source: 'campaign', campaign_id: 'k1' }], ['m3', { source: 'me' }]] as const) add('messages', { id, conversation_id: 'v1', contact_id: uuid(1), channel: 'email', direction: 'out', status: 'sent', body: 'Hi', created_at: at, ...more })
    for (const [id, more] of [['m1', { workflow_id: uuid(8) }], ['m2', { campaign_id: 'k1', lead_id: 'l1' }]] as const) { add('email_sends', { message_id: id, token: id, contact_id: uuid(1), sent_at: at, ...more }); add('email_events', { id: `e-${id}`, message_id: id, type: 'open', at }) }
    add('blocklist', { id: 'b1', value: 'p2@example.com', reason: 'bounced', created_at: at })
    add('agents', { id: 'a1', name: 'Helper', tools: [{ name: 'set_lead_interest', mode: 'auto' }], scope: { campaignIds: ['k1'] }, created_at: at, updated_at: at })
    add('dashboards', { id: 'd1', name: 'Mine', widgets: [{ query: { source: 'campaign_people' } }], created_at: at, updated_at: at })
    add('settings', { key: 'protection', value: { defaults: { days: ['mon'], start: '10:00', end: '12:00', dailyLimit: 20 } }, updated_at: at })
    await supabaseAt(from.when, db, modelOf(from.tag))
    db.pragma('wal_checkpoint(truncate)')
    fs.copyFileSync(path.join(dir, 'crm.db'), path.join(other, 'crm.db'))
    db.close()
    await there(`insert into crm._devices (id, name, push_no) values ('other-one', 'Other one', 1)`)
    const second = new Database(path.join(other, 'crm.db'))
    second.exec(`update sync_state set value = json_set(value, '$.device', 'other-one', '$.mine', json('false'), '$.alone', json('false')) where key = 'link'`)
    second.close()

    const a = await start({}, dir), b = await start({}, other)
    for (const c of [a, b]) c.settings.setSecret('supabase_key', project.secret)
    // Before either has heard of the other, both have made the same of it.
    expect(here(b)).toEqual(here(a))
    await b.go(); await a.go(); await b.go()
    await expectSame(a, b)
    expect([a, b].map(c => c.sync.status().conflicts)).toEqual([[], []])
    expect(await there('select contact_id, run_id, started_at::float8 started_at from crm.workflow_people order by contact_id, workflow_id')).toEqual([{ contact_id: uuid(1), run_id: 'r3', started_at: at }, { contact_id: uuid(1), run_id: 'l1', started_at: at }, { contact_id: uuid(2), run_id: 'r2', started_at: at }])
    expect(await there('select id, workflow_id, run_id from crm.messages order by id')).toEqual([{ id: 'm1', workflow_id: uuid(8), run_id: 'r1' }, { id: 'm2', workflow_id: 'k1', run_id: 'l1' }, { id: 'm3', workflow_id: null, run_id: null }])
    expect(await there('select message_id, workflow_id, run_id from crm.email_sends order by 1')).toEqual([{ message_id: 'm1', workflow_id: uuid(8), run_id: 'r1' }, { message_id: 'm2', workflow_id: 'k1', run_id: 'l1' }])
    expect(await there(`select to_regclass('crm.campaigns')::text c, to_regclass('crm.campaign_leads')::text l, (select count(*)::int from information_schema.columns where table_schema = 'crm' and column_name in ('campaign_id', 'lead_id')) n`)).toEqual([{ c: null, l: null, n: 0 }])
    const [{ settings, draft }] = await there('select settings, draft from crm.workflows where id = $1', uuid(8))
    expect(settings).toEqual(runs)
    expect(draft.triggers.map((t: { type: string; config: object }) => [t.type, t.config])).toEqual([['automation_event', { what: 'opened' }], ['automation_event', { lists: true, workflowId: 'k1', what: 'replied' }]])
    expect(draft.steps.map((s: { type: string; config: object }) => [s.type, s.config])).toEqual([['add_to_workflow', { workflowId: 'k1' }], ['remove_from_workflow', { scope: 'campaigns' }]])
    expect(await there('select tools, scope from crm.agents')).toEqual([{ tools: [{ name: 'label_answer', mode: 'auto' }], scope: { workflowIds: ['k1'] } }])
    expect((await there('select email_status from crm.contacts order by id')).map((r: any) => r.email_status)).toEqual([null, 'invalid'])
  })

  it.each([['0004', 'the one that wrote last'], ['0005', 'the one that wrote last'], ['0005', 'the other one']])('keeps the campaigns on two computers and in Supabase, with what had not been sent there yet, from %s, brought by %s', async (version, who) => {
    const from = JOURNAL.find(j => j.tag.startsWith(version))!, dir = temp('old'), other = temp('old'), db = new Database(path.join(dir, 'crm.db'))
    folders.push(dir, other)
    db.pragma('foreign_keys = OFF')
    take(db, between(0, from.when)); oldCampaigns(db)
    await supabaseAt(from.when, db, modelOf(from.tag))
    db.pragma('wal_checkpoint(truncate)')
    fs.copyFileSync(path.join(dir, 'crm.db'), path.join(other, 'crm.db'))
    await there(`insert into crm._devices (id, name, push_no) values ('other-one', 'Other one', 1)`)
    const second = new Database(path.join(other, 'crm.db'))
    second.exec(`update sync_state set value = json_set(value, '$.device', 'other-one', '$.mine', json('false'), '$.alone', json('false')) where key = 'link'`)
    second.close()
    // The second email went out to somebody, somebody clicked, one was taken out and one campaign has another name now. Then the CRM was closed.
    const id = oldId('lead-middle', 'two'), clicked = oldId('lead-resting', 'one'), log = db.prepare('insert into sync_log (tbl, pk, at) values (?, ?, ?)')
    db.exec(`insert into messages (id, conversation_id, contact_id, channel, direction, status, subject, source, mailbox_id, campaign_id, created_at) values ('${id}', 'v-middle', 'middle', 'email', 'out', 'sent', 'Re: An idea', 'campaign', 'b', 'running', ${THEN});
      insert into email_sends (message_id, token, contact_id, campaign_id, lead_id, step_id, variant_id, mailbox_id, sent_at) values ('${id}', 'new', 'middle', 'running', 'lead-middle', 'two', 'two-a', 'b', ${THEN});
      update campaign_leads set step_id = 'three', next_at = ${clock(21)}, last_sent_at = ${THEN} where id = 'lead-middle'; delete from campaign_leads where id = 'lead-fresh'; update campaigns set name = 'Summer outreach' where id = 'draft'; update email_sends set clicked_at = ${THEN} where message_id = '${clicked}'`)
    for (const [table, key] of [['messages', id], ['email_sends', id], ['email_sends', clicked], ['campaign_leads', 'lead-middle'], ['campaign_leads', 'lead-fresh'], ['campaigns', 'draft']]) log.run(table, key, Date.now())
    db.close()

    const a = await start({}, dir), b = await start({}, other)
    for (const c of [a, b]) c.settings.setSecret('supabase_key', project.secret)
    const mine = here(a)
    if (who === 'the other one') { await b.go(); await b.go() }
    await a.go(); await b.go(); await a.go(); await b.go()
    await expectSame(a, b)
    expect([a, b].map(c => c.sync.status().conflicts)).toEqual([[], []])
    // Nothing that was only known here was lost on the way. The bell may say which computer does the work.
    expect({ ...here(a), notifications: [] }).toEqual({ ...mine, notifications: [] })
    expect(await there(`select step_id, status, resume_at::float8 resume_at from crm.workflow_runs where id = 'lead-middle'`)).toEqual([{ step_id: 'wait_2', status: 'waiting', resume_at: clock(21) }])
    expect(await there(`select last_email_at::float8 last from crm.workflow_people where id = 'lead-middle'`)).toEqual([{ last: THEN }])
    expect(await there(`select step_id, count(*)::int n from crm.email_sends where contact_id = 'middle' group by 1 order by 1`)).toEqual([{ step_id: 'one', n: 1 }, { step_id: 'two', n: 1 }])
    expect(await there(`select clicked_at::float8 clicked from crm.email_sends where contact_id = 'resting'`)).toEqual([{ clicked: THEN }])
    expect(await there(`select count(*)::int n from crm.workflow_people where id = 'lead-fresh'`)).toEqual([{ n: 0 }])
    expect(await there(`select id, name, status, paused_reason from crm.workflows order by id`)).toEqual([
      { id: 'draft', name: 'Summer outreach', status: 'draft', paused_reason: null }, { id: 'over', name: 'Finished one', status: 'published', paused_reason: null }, { id: 'played', name: 'Only practice', status: 'paused', paused_reason: 'Updated. Look it over and carry on' },
      { id: 'running', name: 'Agencies', status: 'paused', paused_reason: 'Updated. Look it over and carry on' }, { id: 'stopped', name: 'Too many bounces', status: 'paused', paused_reason: 'Too many emails bounced, 5 of 50. Check the addresses before you carry on' },
    ])
  })
})

if (!BETWEEN) describe('0013, folders', () => {
  it('says bounced where it said that emails came back, and leaves every other text alone', async () => {
    const { dir, db } = folderAt(JOURNAL[12].when), set = (table: string, column: string, full: string, bare: string) => { const ids = db.prepare(`select id from "${table}" order by rowid`).pluck().all(); [full, bare].forEach((text, i) => db.prepare(`update "${table}" set ${column} = ? where id = ?`).run(text, ids[i])) }
    set('mailboxes', 'paused_reason', '6 of its last 40 emails came back', 'You paused it when an email came back')
    set('messages', 'error', 'This email came back. Their mailbox is full.', 'They wrote: This email came back.')
    set('workflow_runs', 'reason', 'The email came back', 'The email came back late')
    db.close()
    const c = await start({}, dir), texts = (table: string, column: string) => c.all(`select ${column} t from "${table}" order by rowid`).map(r => r.t)
    expect(texts('mailboxes', 'paused_reason')).toEqual(['6 of its last 40 emails bounced', 'You paused it when an email came back'])
    expect(texts('messages', 'error')).toEqual(['This email bounced. Their mailbox is full.', 'They wrote: This email came back.'])
    expect(texts('workflow_runs', 'reason')).toEqual(['The email bounced', 'The email came back late'])
  })
  it('still knows what was held for Undo when the version before ended in those seconds', async () => {
    const { dir, db } = folderAt(JOURNAL[12].when), put = db.prepare('insert into settings (key, value, secret, updated_at) values (?, ?, 0, ?)')
    const moves = { [randomUUID()]: { stageId: 'one', status: 'open', by: null, depth: 0 }, [randomUUID()]: { stageId: 'two', status: 'won', by: 'owner', depth: 0 } }, meetings = { [randomUUID()]: { before: { title: 'Zoë\'s "call"', startAt: 5, withIds: [] }, by: null } }
    put.run('held_moves', JSON.stringify(moves), 7); put.run('held_appointments', JSON.stringify(meetings), 8)
    db.close()
    const c = await start({}, dir), { heldBefore } = await import('../server/lib/undo.ts')
    expect([heldBefore('held_moves').all(), heldBefore('held_appointments').all()]).toEqual([moves, meetings])
    expect(c.all(`select key, updated_at from settings where key like 'held%' order by updated_at, key`)).toEqual([...Object.keys(moves).sort().map(id => ({ key: `held_moves:${id}`, updated_at: 7 })), { key: `held_appointments:${Object.keys(meetings)[0]}`, updated_at: 8 }])
  })
})

if (!BETWEEN) describe('the database on this computer', () => {
  /** The bytes of the database, as another program would find them. */
  const content = (dir: string) => { const db = new Database(path.join(dir, 'crm.db'), { readonly: true }); try { return Object.fromEntries((db.prepare(`select name from pragma_table_list where schema = 'main' and type = 'table' and name not glob 'sqlite*'`).pluck().all() as string[]).map(t => [t, db.prepare(`select * from "${t}"`).all()])) } finally { db.close() } }
  const last = JOURNAL.at(-1)!.when

  it('makes a copy first, apart from the daily ones, and keeps the last three', async () => {
    const { dir, db } = folderAt(last), daily = path.join(dir, 'backups')
    db.close()
    fs.mkdirSync(path.join(daily, 'updates'), { recursive: true })
    for (const n of ['2020-01-01', '2020-01-02', '2020-01-03']) fs.writeFileSync(path.join(daily, `updates/crm-before-update-${n}.db`), 'old')
    fs.writeFileSync(path.join(daily, 'updates/crm-before-update-2020-01-04.db.part'), 'half')
    fs.writeFileSync(path.join(daily, 'crm-2020-01-01.db'), 'daily')
    const before = content(dir), c = await start(next, dir)
    expect(c.copies()).toEqual(['crm-before-update-2020-01-02.db', 'crm-before-update-2020-01-03.db', expect.stringMatching(/^crm-before-update-2\d{3}-.*\.db$/)])
    const copy = path.join(daily, 'updates', c.copies()[2])
    expect(fs.statSync(copy).mode & 0o777).toBe(process.platform === 'win32' ? 0o666 : 0o600)
    fs.mkdirSync(path.join(dir, 'x'))
    fs.copyFileSync(copy, path.join(dir, 'x/crm.db'))
    expect(content(path.join(dir, 'x'))).toEqual(before)
    expect(fs.readdirSync(daily).filter(f => f.endsWith('.db'))).toEqual(['crm-2020-01-01.db'])
    // Starting again changes nothing any more.
    await update(c)
    expect(running.at(-1) && fs.readdirSync(path.join(daily, 'updates'))).toHaveLength(3)
  })

  it('needs no copy for a new folder', async () => { expect((await start()).copies()).toEqual([]) })

  it('says when there is not enough room, and leaves everything as it was', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const before = content(dir), room = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 10, bsize: 1_000_000 } as never)
    await expect(start(next, dir)).rejects.toThrow(/not enough room on this disk to update the CRM\. It needs \d+ MB, and 10 MB is free/)
    room.mockRestore()
    expect(content(dir)).toEqual(before)
    expect(fs.existsSync(path.join(dir, 'backups/updates'))).toBe(false)
    expect((await start(next, dir)).all('select id from gadgets')).toHaveLength(2)
  })

  it('leaves the old state working when an update fails, says so, and tries again the next time', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const before = content(dir), broken = folderWith(FUTURE.replace('DROP TABLE `blocklist`', 'DROP TABLE `blocklists`'))
    await expect(start({ ...next, folder: broken }, dir)).rejects.toThrow(/changed nothing. Everything is exactly as it was[^]*no such table: blocklists/)
    expect(content(dir)).toEqual(before)
    const old = await start({}, dir)
    expect(old.all('select name from templates')).toHaveLength(2)
    old.close()
    expect((await start(next, dir)).one('select title from templates').title).toMatch(/^templates\.name/)
  })

  it('does not take along what belongs to a table that is made anew, the way drizzle-kit writes it', async () => {
    const { dir, db } = folderAt(last), create = (db.prepare(`select sql from sqlite_master where name = 'contacts'`).pluck().get() as string).replace('`contacts`', '`__new_contacts`'), cols = (db.pragma('table_info(contacts)') as { name: string }[]).map(c => c.name).join(', '), notes = db.prepare('select id from notes order by id').all()
    db.close()
    const folder = folderWith(`PRAGMA foreign_keys=OFF;--> statement-breakpoint\n${create};--> statement-breakpoint\nINSERT INTO __new_contacts (${cols}) SELECT ${cols} FROM contacts;--> statement-breakpoint\nDROP TABLE contacts;--> statement-breakpoint\nALTER TABLE __new_contacts RENAME TO contacts;--> statement-breakpoint\nPRAGMA foreign_keys=ON;`)
    const c = await start({ folder }, dir)
    expect(c.all('select id from notes order by id')).toEqual(notes)
    expect(c.sqlite.pragma('foreign_key_check')).toEqual([])
    expect(c.sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    // And one that would leave something without what it belongs to does not go through.
    c.close()
    const other = folderAt(last)
    other.db.close()
    await expect(start({ folder: folderWith('DELETE FROM contacts') }, other.dir)).rejects.toThrow(/lost what they belong to/)
  })

  it('leaves a database of a newer version alone', async () => {
    const c = await start(next), file = path.join(c.dir, 'crm.db')
    c.close()
    const bytes = fs.readFileSync(file)
    await expect(start({}, c.dir)).rejects.toThrow(/newer version of the CRM[^]*Update the CRM in this folder/)
    expect(fs.readFileSync(file).equals(bytes)).toBe(true)
    expect(fs.existsSync(path.join(c.dir, 'backups/updates'))).toBe(false)
  })

  /** Starts the CRM's database in a process of its own. `then`: what it does once it is open. */
  const alone = (dir: string, folder: string, then = 'process.exit(0)') => {
    const p = spawn(process.execPath, ['-e', `import(${JSON.stringify(new URL('../server/db/index.ts', import.meta.url).href)}).then(({ sqlite }) => { console.log('ready', sqlite.prepare('select probability from stages order by id').pluck().all().join()); ${then} })`], { env: { ...process.env, VITEST: '', CRM_DB_MEMORY: '', CRM_DATA_DIR: dir, CRM_MIGRATIONS: folder } })
    let said = ''
    p.stdout.on('data', d => { said += d }); p.stderr.on('data', d => { said += d })
    return { p, done: new Promise<{ code: number | null; said: string }>(resolve => p.on('close', code => resolve({ code, said }))), saying: (what: string) => vi.waitFor(() => { if (!said.includes(what)) throw new Error(said) }, 120_000) }
  }
  // A sum over a few million rows keeps it busy for a while.
  const slow = folderWith(`UPDATE \`stages\` SET \`probability\` = \`probability\` + 1;--> statement-breakpoint\nCREATE TABLE \`slow\` AS WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 6000000) SELECT sum(x) s FROM n`)

  it('updates once when several start at the same moment, and the others wait', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const all = await Promise.all([1, 2, 3, 4].map(() => alone(dir, slow).done))
    expect(all.map(r => r.said.split('\n').find(l => l.startsWith('ready')))).toEqual(Array(4).fill('ready 43,43'))
    expect(all.filter(r => r.said.includes('Updating your data'))).toHaveLength(1)
    expect(fs.readdirSync(path.join(dir, 'backups/updates'))).toHaveLength(1)
  })

  it('does not update while the version before is still running, because that one would go on writing in the old way', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const before = content(dir), old = alone(dir, MIGRATIONS, `process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1500)); setInterval(() => {}, 1000)`)
    await old.saying('ready')
    await expect(start(next, dir)).rejects.toThrow(/^The CRM is still open in the version from before the update\. Close it, then start it again\./)
    expect(content(dir)).toEqual(before)
    expect(fs.existsSync(path.join(dir, 'backups/updates'))).toBe(false)
    // One that is just closing is waited for.
    old.p.kill('SIGTERM')
    expect((await start(next, dir)).one('select title from templates').title).toMatch(/^templates\.name/)
  })

  it('is as it was when the disk fills up in the middle, and says what to do', async () => {
    const { dir, db } = folderAt(last), exec = Database.prototype.exec
    db.close()
    const before = content(dir), full = vi.spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database.Database, sql: string) { if (/DROP TABLE/.test(sql)) throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }); return exec.call(this, sql) })
    await expect(start(next, dir)).rejects.toThrow(/^This disk is full, so the CRM could not update your data\. Make some room, then start the CRM again\. Your data is exactly as it was\.$/)
    full.mockRestore()
    expect([content(dir), fs.readdirSync(path.join(dir, 'backups/updates'))]).toEqual([before, []])
  })

  it('is as it was after the power went out in the middle, and goes through the next time', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const before = content(dir), first = alone(dir, slow)
    await first.saying('Updating your data')
    await vi.waitFor(() => expect(fs.readdirSync(path.join(dir, 'backups/updates')).filter(f => f.endsWith('.db'))).toHaveLength(1), 120_000)
    first.p.kill('SIGKILL')
    expect((await first.done).said).not.toContain('ready')
    expect(content(dir)).toEqual(before)
    expect((await alone(dir, slow).done).said).toContain('ready 43,43')
  })

  it('says where the copies are when the file is damaged, and what it says to do works', async () => {
    const { dir, db } = folderAt(last), at = (name: string) => path.join(dir, name)
    fs.mkdirSync(at('backups'), { recursive: true })
    await db.backup(at('backups/crm-2026-01-02-03-04-05.db'))
    db.close()
    fs.writeFileSync(at('crm.db'), 'not a database any more. '.repeat(400))
    const { code, said } = await alone(dir, MIGRATIONS).done
    expect(code).toBe(78)
    expect(said.trim()).toMatch(/^The file with your data is damaged[^\n]*$/)
    expect(said).toContain(at('backups'))
    for (const f of fs.readdirSync(dir)) if (f.startsWith('crm.db')) fs.rmSync(at(f))
    fs.copyFileSync(at('backups/crm-2026-01-02-03-04-05.db'), at('crm.db'))
    expect((await alone(dir, MIGRATIONS).done).said).toContain('ready')
  })

  it('says it in plain words and nothing else when it cannot start', async () => {
    const { dir, db } = folderAt(last)
    db.close()
    const { code, said } = await alone(dir, folderWith('DROP TABLE gone_already')).done
    expect(code).toBe(78)
    expect(said.trim()).toBe('Updating your data to the new version. A copy is saved first.\n\nThe CRM could not update your data, so it changed nothing. Everything is exactly as it was. Start the CRM again to try once more. If that does not help, the version you had before still works with it.\n\nWhat went wrong: no such table: gone_already')
  })
})

describe('a connected Supabase', () => {
  const some = (c: Computer) => c.sqlite.exec(`insert into contacts (id, first_name, created_at, updated_at) values ('ada', 'Ada', 1, 1); insert into templates (id, name, channel, body, updated_at) values ('t', 'Hello', 'sms', 'Hi', 1); insert into pipelines (id, name, created_at) values ('p', 'P', 1); insert into stages (id, pipeline_id, name, probability) values ('s', 'p', 'S', 10);
    insert into custom_values (id, name, key, value, updated_at) values ('v', 'Hours', 'hours', 'nine to five', 1); insert into notes (id, contact_id, body, created_at, updated_at) values ('n1', 'ada', 'not needed any more', 1, 1), ('n2', 'ada', 'keep', 1, 1); insert into tags (id, name, created_at) values ('g1', 'team one', 1), ('g2', 'other', 1); insert into blocklist (id, value, reason, created_at) values ('b', 'x@example.com', 'manual', 1)`)
  const one = async () => { const a = await start(); some(a); await a.connect(); return a }
  /** Each knows of the other, and Supabase knows that they do. */
  const two = async () => { const a = await one(), b = await start(); await b.connect('theirs'); await a.go(); await a.go(); return { a, b } }
  const chance = async () => (await there('select probability from crm.stages'))[0].probability
  const data = async () => (await there('select data from crm._meta'))[0].data
  /** Lets time go by at Supabase and on these computers. */
  const later = async (ms: number, ...list: Computer[]) => { await project.db.exec(`update crm._holder set beat_at = beat_at - interval '${ms} milliseconds'; update crm._devices set joined_at = joined_at - interval '${ms} milliseconds'; update crm._meta set closing_at = closing_at - interval '${ms} milliseconds'`); for (const c of list) c.duties.age(ms) }
  const calls = (name: string) => fake.count(new RegExp(`${name}$`)), first = (BETWEEN ? () => {} : it) as typeof it

  first('has exactly the same in it after an update as a new project would', async () => {
    const fresh = await freshAnatomy(next)
    await empty()
    const c = await update(await one())
    await c.go()
    await expectSame(c)
    expect(await anatomy()).toEqual(fresh)
    expect(await there('select id, title from crm.templates')).toEqual([{ id: 't', title: 'Hello' }])
    expect(await there('select value from crm.custom_values')).toEqual([{ value: ['nine to five'] }])
    expect(await there('select id, label, size from crm.gadgets')).toEqual([{ id: 'g-ada', label: 'Ada ada', size: 3 }])
    expect(await there('select id from crm.notes')).toEqual([{ id: 'n2' }])
    expect(await there('select name, shared from crm.tags order by id')).toEqual([{ name: 'team one', shared: true }, { name: 'other', shared: false }])
    expect(await chance()).toBe(11)
    expect((await there(`select to_regclass('crm.blocklist')::text t`))[0].t).toBeNull()
    // A new record needs nothing of the old version.
    c.sqlite.exec(`insert into templates (id, title, channel, updated_at) values ('t2', 'New', 'sms', 2)`)
    await c.go()
    await expectSame(c)
    // What was in Supabase before is kept here, apart from the daily copies.
    expect(c.copies()).toEqual([expect.stringMatching(/^crm-before-update/), expect.stringMatching(/^supabase-before-update/)])
    const old = new Database(path.join(c.dir, 'backups/updates', c.copies()[1]), { readonly: true })
    expect(old.prepare('select name from templates').pluck().all()).toEqual(['Hello'])
    old.close()
    expect(fs.readdirSync(c.dir).filter(f => f.startsWith('supabase-'))).toEqual([])
    // Nothing of it happens again.
    fake.calls = []
    await c.go()
    expect(fake.calls.map(x => x.path.split('/').at(-1))).toEqual(['sync_pull'])
  })

  first('reads nothing again when a version only adds something', async () => {
    const adds = { folder: folderWith('CREATE TABLE `gadgets` (`id` text PRIMARY KEY NOT NULL, `size` integer DEFAULT 3 NOT NULL);--> statement-breakpoint\nALTER TABLE `tags` ADD `shared` integer DEFAULT false NOT NULL;'), schema: (real: typeof schema) => ({ ...real, gadgets: sqliteTable('gadgets', { id: id(), size: integer().notNull().default(3) }), tags: (futureSchema(real) as any).tags }) }
    const fresh = await freshAnatomy(adds)
    await empty()
    const c = await update(await one(), adds)
    fake.calls = []
    c.sqlite.exec(`update tags set shared = 1 where id = 'g2'`)
    await c.go()
    expect([calls('sync_read'), calls('sync_stage'), calls('sync_upgrade')]).toEqual([0, 0, 1])
    await expectSame(c)
    expect(await anatomy()).toEqual(fresh)
  })

  first('leaves alone what you added to it yourself', async () => {
    const a = await one()
    await there(`alter table crm.contacts add column my_note text`)
    await there(`create table crm.my_list (id int primary key)`)
    await there(`update crm.contacts set my_note = 'mine'`)
    await there('insert into crm.my_list values (7)')
    const c = await update(a)
    await c.go()
    expect(await there('select my_note from crm.contacts')).toEqual([{ my_note: 'mine' }])
    expect(await there('select id from crm.my_list')).toEqual([{ id: 7 }])
    expect(c.problem()).toBeNull()
  })

  first('comes out the same wherever it is cut off, and older computers never see half of it', async () => {
    const run = async (cut: number, how: 'drop' | 'forget') => {
      await empty()
      const { dir, db } = folderAt(LAST.when)
      await supabaseAt(LAST.when, db, tableList().tables)
      db.close()
      let c = await start(next, dir), n = 0
      c.settings.setSecret('supabase_key', project.secret)
      Object.assign(c.portion, { rows: 30, secs: 0 })
      fake.trouble = () => (++n < cut ? null : n === cut ? how : 'drop')
      await c.go()
      // On a very busy computer a request can get lost before it was its turn.
      const reached = n >= cut || !!c.engine.live.trouble, version = await data()
      // Either all of the old version, or on the way to the new one, which keeps older ones out from the first record on.
      if (version === LAST.when) expect(await there(`select count(*)::int n from crm.templates where name is not null`)).toEqual([{ n: 2 }])
      c.close()
      fake.trouble = null
      c = await start(next, dir)
      await c.go()
      await expectSame(c)
      const result = here(c)
      expect(result.stages.map(s => s.probability)).toEqual([43, 43])
      c.close()
      return { reached, result }
    }
    const { result } = await run(1e9, 'drop')
    let count = 0
    for (let cut = 1, going = true; going; cut++) { const r = await run(cut, cut % 2 ? 'forget' : 'drop'); going = r.reached; count = cut; expect(r.result).toEqual(result) }
    expect(count).toBeGreaterThan(12)
  }, 600_000)

  first('starts over when something is changed by hand while it is under way', async () => {
    const c = await update(await one())
    let done = false
    fake.trouble = p => { if (p.endsWith('sync_stage') && !done) { done = true; void project.db.exec(`update crm.contacts set first_name = 'By hand'; insert into crm.stages (id, pipeline_id, name, probability) values ('s2', 'p', 'Late', 20)`) } return null }
    await c.go()
    expect(done).toBe(true)
    await expectSame(c)
    expect(c.all('select first_name from contacts')).toEqual([{ first_name: 'By hand' }])
    expect(c.all('select id, probability from stages order by id')).toEqual([{ id: 's', probability: 11 }, { id: 's2', probability: 21 }])
  })

  if (!BETWEEN) return
  it('stops an older computer before it writes anything, and takes its changes in once it is updated', async () => {
    const { a, b } = await two(), a2 = await update(a)
    b.sqlite.exec(`insert into templates (id, name, channel, updated_at) values ('late', 'Late', 'sms', 5); update contacts set city = 'Oslo'; insert into stages (id, pipeline_id, name, probability) values ('s3', 'p', 'Mine', 30)`)
    await a2.go()
    a2.sqlite.exec(`update stages set probability = 50 where id = 's'; update templates set body = 'Edited' where id = 't'`)
    await a2.go()
    const before = await anatomy(), records = await inSupabase(a2)
    fake.calls = []
    await b.go()
    expect(b.problem()).toMatchObject({ fix: 'update', message: expect.stringMatching(/^Update the CRM on this computer\./) })
    expect([b.duty.here(), b.sync.status().waiting]).toEqual([false, 3])
    await b.go(); await b.go()
    expect(calls('sync_push') + calls('sync_upgrade') + calls('sync_renew')).toBeLessThanOrEqual(1)
    expect(await anatomy()).toEqual(before)
    expect(await inSupabase(a2)).toEqual(records)
    await expect(b.sync.workOnThis(true)).rejects.toThrow(/Update the CRM on this computer first/)
    // It still knows after a restart without internet.
    b.close()
    fake.trouble = () => 'drop'
    const again = await start({}, b.dir)
    await again.go()
    expect(again.duty.here()).toBe(false)
    fake.trouble = null
    const b2 = await update(again)
    await b2.go(); await a2.go(); await b2.go()
    await expectSame(a2, b2)
    expect(b2.all('select id, probability from stages order by id')).toEqual([{ id: 's', probability: 50 }, { id: 's3', probability: 31 }])
    expect(b2.one(`select body from templates where id = 't'`).body).toBe('Edited')
    expect(b2.one(`select title from templates where id = 'late'`).title).toBe('Late')
    expect(b2.one('select city from contacts').city).toBe('Oslo')
    // Converted on both, changed in two places nowhere. And nobody sends anything back and forth.
    expect([a2.sync.status().conflicts, b2.sync.status().conflicts]).toEqual([[], []])
    fake.calls = []
    await a2.go(); await b2.go(); await a2.go()
    expect(calls('sync_push')).toBe(0)
  })

  it('makes no doubles when both converted under different ids, and sends what only came out here', async () => {
    // Not how a migration should be written, but it must not hurt anyone who gets one like this.
    const careless = { ...next, folder: folderWith(FUTURE.replace("'g-' || `id`, `id`", 'lower(hex(randomblob(16))), `id`')) }
    const { a, b } = await two()
    // Not sent yet, so only b makes a gadget of it.
    b.sqlite.exec(`insert into contacts (id, first_name, created_at, updated_at) values ('bob', 'Bob', 1, 1)`)
    const a2 = await update(a, careless), b2 = await update(b, careless)
    await a2.go(); await b2.go(); await a2.go()
    await expectSame(a2, b2)
    expect(a2.all('select contact_id from gadgets order by contact_id')).toEqual([{ contact_id: 'ada' }, { contact_id: 'bob' }])
    expect(b2.sync.status().conflicts).toEqual([])
  })

  it('hands the work over first: the older one finishes, and there is never a moment with two or something sent twice', async () => {
    const { a, b } = await two()
    // a does the work. A message is just going out there while b is updated.
    a.sqlite.exec(`insert into conversations (id, contact_id, created_at) values ('c', 'ada', 1); insert into messages (id, conversation_id, contact_id, channel, direction, status, body, created_at) values ('m', 'c', 'ada', 'sms', 'out', 'scheduled', 'Hi', 1)`)
    await a.go(); await b.go()
    a.sqlite.exec(`update messages set status = 'sending' where id = 'm'`)
    const b2 = await update(b), both = () => [a.duty.here(), b2.duty.here()]
    await b2.go()
    expect([both(), await data()]).toEqual([[true, false], LAST.when])
    await a.go()
    expect(both()).toEqual([false, false])
    await b2.go(); await a.go(); await b2.go()
    expect([both(), await data()]).toEqual([[false, false], LAST.when])
    // It went out. Now a says so, and only then is the work b's.
    a.sqlite.exec(`update messages set status = 'sent', provider_id = 'x1' where id = 'm'`)
    await a.go(); await a.go()
    await b2.go()
    expect([both(), await data()]).toEqual([[false, true], LAST.when + 1000])
    expect(b2.one('select status, provider_id from messages')).toEqual({ status: 'sent', provider_id: 'x1' })
    expect(b2.one('select body from notifications where title like ?', '%now does the sending%').body).toMatch(/still has an older version of the CRM\. Update it too/)
    await a.go()
    expect([both(), a.problem()?.fix]).toEqual([[false, true], 'update'])
  })

  it('takes over from an older one that is gone, but only after minutes of silence', async () => {
    const { a, b } = await two()
    a.close()
    const b2 = await update(b)
    await later(60_000, b2)
    await b2.go()
    expect([b2.duty.here(), await data()]).toEqual([false, LAST.when])
    await later(200_000, b2)
    await b2.go()
    expect([b2.duty.here(), await data()]).toEqual([true, LAST.when + 1000])
    await expectSame(b2)
  })

  it('waits for the one that does the sending when this one could not, and says so on both', async () => {
    const { a, b } = await two()
    a.duties.mine.reach = () => ({ phone: '+14155550100', mail: {}, everyday: 'main', page: null, claude: false })
    await a.go()
    const b2 = await update(b)
    b2.sqlite.exec(`update contacts set city = 'Rome'`)
    await b2.go()
    expect(b2.sync.status()).toMatchObject({ problem: { fix: 'other', message: expect.stringMatching(/^Update the CRM on .+ too\. It does the sending, and Twilio is not connected on this computer\./) }, work: { state: 'elsewhere' } })
    await a.go(); await a.go()
    // It goes on working until then.
    expect([a.duty.here(), await data()]).toEqual([true, LAST.when])
    expect(a.problem()).toMatchObject({ fix: 'update', message: expect.stringMatching(/waits for this one, because it does the sending/) })
    const a2 = await update(a)
    a2.duties.mine.reach = a.duties.mine.reach
    await a2.go(); await b2.go(); await a2.go()
    expect([a2.duty.here(), b2.duty.here(), b2.sync.status().update]).toEqual([true, false, null])
    await expectSame(a2, b2)
    expect(a2.one('select city from contacts').city).toBe('Rome')
  })

  it('is brought by one of several new ones at the same time, and any of them can finish it', async () => {
    const { a, b } = await two(), a2 = await update(a), b2 = await update(b)
    await Promise.all([a2.go(), b2.go(), a2.go(), b2.go()])
    await a2.go(); await b2.go(); await a2.go()
    await expectSame(a2, b2)
    expect([await chance(), calls('sync_close')]).toEqual([11, 1])
    // Once more, and the one that brings it is gone after there is no way back.
    await empty()
    const { a: c, b: d } = await two(), c2 = await update(c)
    Object.assign(c2.portion, { rows: 1, secs: 0 })
    let n = 0
    fake.trouble = p => (p.endsWith('sync_upgrade') && ++n > 2 ? 'drop' : n > 2 ? 'drop' : null)
    await c2.go()
    expect((await there('select work is not null going, (select count(*)::int from crm._staged) rest from crm._meta'))[0]).toMatchObject({ going: true, rest: expect.any(Number) })
    fake.trouble = null
    c2.close()
    // An older one is kept out all the while.
    await d.go()
    expect(d.problem()?.fix).toBe('update')
    const d2 = await update(d)
    await d2.go()
    expect((await there('select work is not null going from crm._meta'))[0].going).toBe(true)
    await later(400_000, d2)
    await d2.go()
    const c3 = await start(next, c2.dir)
    await c3.go(); await d2.go()
    await expectSame(c3, d2)
    expect(await chance()).toBe(11)
  })

  it('goes on with the first upload and the first download after an update in the middle', async () => {
    const a = await start()
    some(a)
    a.sqlite.exec(`with recursive n(x) as (select 1 union all select x + 1 from n where x < 1200) insert into stages (id, pipeline_id, name, probability) select 'x' || x, 'p', 'S', x from n`)
    let n = 0
    fake.trouble = p => (p.endsWith('sync_push') && ++n > 1 ? 'drop' : null)
    await a.connect()
    expect(a.sync.status().phase).toBe('up')
    fake.trouble = null
    const a2 = await update(a)
    await a2.go()
    await expectSame(a2)
    expect(await there('select count(*)::int n, sum(probability)::int s from crm.stages')).toEqual([{ n: 1201, s: 11 + 1200 * 1201 / 2 + 1200 }])
    // A new computer of the old version is half way in when both are updated.
    await empty()
    const c = await start()
    some(c)
    c.sqlite.exec(`with recursive n(x) as (select 1 union all select x + 1 from n where x < 1200) insert into stages (id, pipeline_id, name, probability) select 'x' || x, 'p', 'S', x from n`)
    await c.connect()
    const d = await start()
    n = 0
    fake.trouble = p => (p.endsWith('sync_pull') && ++n > 1 ? 'drop' : null)
    await d.connect('theirs')
    expect(d.sync.status().phase).toBe('down')
    fake.trouble = null
    const c2 = await update(c), d2 = await update(d)
    await c2.go(); await d2.go()
    await expectSame(c2, d2)
  })

  it('says so when it cannot be done, leaves Supabase as it was, and does not try again and again', async () => {
    // Fine on this computer, and not with what somebody wrote into Supabase by hand.
    const strict = { ...next, folder: folderWith(FUTURE.replace("json_array(`value`)", "json_array(`value`) || CASE WHEN `value` = 'bad' THEN json('{') ELSE '' END")) }, a = await one()
    await there(`update crm.custom_values set value = 'bad'`)
    const before = await inSupabase(a), c = await update(a, strict)
    await c.go()
    expect(c.problem()).toMatchObject({ fix: null, message: expect.stringMatching(/could not be brought up to this version/) })
    expect(await inSupabase(a).catch(() => null) ?? before).toEqual(before)
    fake.calls = []
    await c.go()
    expect(calls('sync_read')).toBe(0)
    await there(`update crm.custom_values set value = 'good'`)
    // Two minutes later others may write again, and by hand it tries right away.
    await c.sync.syncByHand()
    expect(c.problem()).toBeNull()
    await expectSame(c)
  })

  it('gives the work back when it cannot be done, so the older computer goes on instead of nobody', async () => {
    const strict = { ...next, folder: folderWith(FUTURE.replace("json_array(`value`)", "json_array(`value`) || CASE WHEN `value` = 'bad' THEN json('{') ELSE '' END")) }, { a, b } = await two()
    await there(`update crm.custom_values set value = 'bad'`)
    const b2 = await update(b, strict)
    await b2.go(); await a.go(); await a.go(); await b2.go()
    expect(b2.problem()?.message).toMatch(/could not be brought up to this version/)
    await later(150_000)
    await a.go(); await b2.go(); await a.go()
    expect([a.duty.here(), a.problem()?.fix, b2.duty.here(), await data()]).toEqual([true, 'update', false, LAST.when])
    a.sqlite.exec(`update contacts set city = 'Bern'; update custom_values set value = 'good'`)
    await a.go()
    expect(await there('select city from crm.contacts')).toEqual([{ city: 'Bern' }])
    // Once it can be done, the work moves again and stays.
    const byHand = b2.sync.syncByHand()
    await byHand; await a.go(); await a.go(); await b2.go()
    expect([a.duty.here(), b2.duty.here(), await data()]).toEqual([false, true, LAST.when + 1000])
    await expectSame(b2)
  })

  it('does not let an older CRM in, with or without a token', async () => {
    const a = await update(await one())
    await a.go()
    const old = await start(), before = await anatomy()
    await expect(old.connect('theirs')).rejects.toThrow(/newer version of the CRM\. Update the CRM on this computer first/)
    await expect(old.connect('mine')).rejects.toThrow(/newer version/)
    expect(await anatomy()).toEqual(before)
    expect(old.sync.status().project).toBeNull()
  })

  it('lets a newer computer join an older one, which goes on working until it is updated or gives the work away', async () => {
    const a = await one(), c = await start(next)
    await c.connect('theirs')
    expect([c.sync.status().phase, a.duty.here(), await data()]).toEqual(['down', true, LAST.when])
    // First they have to hear of each other.
    await a.go(); await a.go(); await c.go()
    await a.go(); await a.go(); await c.go()
    expect([a.duty.here(), c.duty.here()]).toEqual([false, true])
    await expectSame(c)
    await a.go()
    expect(a.problem()?.fix).toBe('update')
    const a2 = await update(a)
    await a2.go()
    await expectSame(c, a2)
  })

  it('puts back a table that somebody deleted, with everything in it', async () => {
    const a = await one()
    await there('drop table crm.notes cascade')
    a.sqlite.exec(`update notes set body = 'changed' where id = 'n2'`)
    await a.go()
    // Cut off right after the table was made again, when nothing shows any more that what was in it is missing.
    fake.trouble = p => (p.endsWith('sync_upgrade') ? 'forget' : null)
    await a.sync.renew(token)
    await a.engine.syncIdle()
    fake.trouble = null
    await a.go()
    await expectSame(a)
    // The same with a token from a computer that does not do the work.
    const b = await start()
    await b.connect('theirs')
    a.sqlite.exec(`delete from notes where id = 'n1'`)
    await a.go(); await b.go()
    await there('drop table crm.notes cascade')
    await there(`update crm.contacts set job_title = 'Engineer'`)
    await b.go()
    expect(b.problem()?.fix).toBe('token')
    await b.sync.renew(token)
    await b.engine.syncIdle()
    a.sqlite.exec(`update contacts set city = 'Rome'`)
    await a.go(); await a.go(); await b.go()
    await expectSame(a, b)
    expect([b.duty.here(), b.all('select id from notes'), b.one('select city from contacts').city]).toEqual([false, [{ id: 'n2' }], 'Rome'])
    // And an update does not stumble over what is left of it.
    await there('drop table crm.notes cascade')
    const c = await update(a)
    await c.go()
    await c.sync.renew(token)
    await c.engine.syncIdle()
    await expectSame(c)
  })

  it('goes on after a new token on a computer that does not do the work', async () => {
    const { a, b } = await two()
    await b.sync.renew(token)
    await b.engine.syncIdle()
    a.sqlite.exec(`update contacts set city = 'Rome'`)
    await a.go(); await b.go()
    await expectSame(a, b)
  })

  it('does not take the work by itself from an older one that never heard of this one, and says what to do', async () => {
    const away = async () => { const a = await one(); a.close(); await project.db.exec(`update crm._holder set beat_at = beat_at - interval '10 minutes'`); return a.dir }
    const dir = await away(), b = await start(next)
    await b.connect('theirs')
    await b.go()
    expect([b.duty.here(), await data()]).toEqual([false, LAST.when])
    expect(b.sync.status()).toMatchObject({ update: null, work: { state: 'nobody' }, problem: { fix: 'other', message: expect.stringMatching(/ has a part of this update to do, and was not heard from for a while\. Start the CRM there, .*"Run it on this computer"\.$/) } })
    // It is on again: they hear of each other, and it goes the usual way.
    const again = await start({}, dir)
    expect(again.duty.here()).toBe(true)
    await again.go(); await again.go(); await b.go(); await again.go(); await again.go(); await b.go()
    expect([again.duty.here(), b.duty.here(), await data()]).toEqual([false, true, LAST.when + 1000])
    await expectSame(b)
    // The same when it was told, but the answer got lost on the way.
    await empty()
    const deaf = await one(), e = await start()
    await e.connect('theirs')
    fake.trouble = () => 'forget'
    await deaf.go()
    fake.trouble = null
    const e2 = await update(e)
    await later(400_000, deaf, e2)
    await e2.go()
    expect([deaf.duty.here(), e2.duty.here(), e2.problem()?.fix]).toEqual([true, false, 'other'])
    // Gone for good: a click is enough.
    await empty()
    await away()
    const d = await start(next)
    await d.connect('theirs')
    await d.sync.workOnThis(true)
    await d.go()
    expect(d.duty.here()).toBe(true)
    await expectSame(d)
  })

  it('does not bring the old records back when other data is put there in the middle of an update', async () => {
    const a = await update(await one())
    Object.assign(a.portion, { rows: 1, secs: 0 })
    let n = 0
    fake.trouble = p => { if (p.endsWith('sync_upgrade')) n++; return n > 1 ? 'drop' : null }
    await a.go()
    expect((await there('select work is not null going, (select count(*)::int from crm._staged) > 0 rest from crm._meta'))[0]).toEqual({ going: true, rest: true })
    fake.trouble = null
    const fresh = await start(next)
    fresh.sqlite.exec(`insert into contacts (id, first_name, created_at, updated_at) values ('bob', 'Bob', 1, 1)`)
    await fresh.connect('mine')
    await fresh.go()
    await expectSame(fresh)
    expect([fresh.all('select id from contacts'), fresh.all('select id from stages')]).toEqual([[{ id: 'bob' }], []])
  })

  it('is not left half done by a request that comes through long after the one who sent it is gone', async () => {
    const c = await update(await one()), url = `${fake.url}/project/${project.ref}/rest/v1/rpc/`, real = globalThis.fetch, late: Record<string, string> = {}
    Object.assign(c.portion, { rows: 1 })
    fake.trouble = (p, call) => { const name = p.split('/').at(-1)!; late[name] ??= call.body; return name === 'sync_upgrade' ? 'drop' : null }
    await c.go()
    fake.trouble = null
    const again = await update(c), said: unknown[] = []
    Object.assign(again.portion, { rows: 1, secs: 0 })
    const arrives = async (name: string) => said.push(await (await real(url + name, { method: 'POST', headers: { apikey: project.secret, 'content-type': 'application/json', 'content-profile': 'crm' }, body: late[name] })).json())
    let stages = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (to, init) => {
      const res = await real(to, init)
      if (String(to).endsWith('sync_stage') && ++stages === 2) await arrives('sync_upgrade')
      if (String(to).endsWith('sync_upgrade') && said.length === 1) await arrives('sync_stage')
      return res
    })
    await again.go(); await again.go()
    expect(said).toEqual([{ again: true }, { lost: true }])
    await expectSame(again)
    expect([await chance(), again.all('select id from gadgets')]).toEqual([11, [{ id: 'g-ada' }]])
  })

  it('does not hand a page to an older computer when the update went through while it stood in line', async () => {
    const { b } = await two()
    await there('alter function crm._page(bigint, int, text, bigint) rename to _page_real')
    await there('create function crm._page(a bigint, b int, c text, d bigint) returns jsonb language plpgsql as $$ begin update crm._meta set data = data + 1000 where one; update crm.stages set probability = probability + 1; return crm._page_real(a, b, c, d); end $$')
    await b.go()
    expect([b.all('select probability from stages'), b.problem()?.fix]).toEqual([[{ probability: 10 }], 'update'])
  })

  it('says that the disk is full, whether Supabase is brought up to date or not', async () => {
    const c = await update(await one()), full = () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) }
    const copy = vi.spyOn(fs, 'copyFileSync').mockImplementation(full)
    await c.go()
    expect(c.problem()).toMatchObject({ fix: null, message: expect.stringMatching(/^The disk of this computer is full.* Make some room, then choose "Sync now"\. Nothing is lost, and everything here works\.$/) })
    copy.mockRestore()
    await c.sync.syncByHand()
    await expectSame(c)
    const save = vi.spyOn(c.sqlite, 'transaction').mockImplementation(full)
    await there(`update crm.contacts set city = 'Rome'`)
    await c.go()
    expect(c.problem()?.message).toMatch(/^The disk of this computer is full/)
    save.mockRestore()
    await c.go()
    await expectSame(c)
  })

  it('says to update when an older computer wants to put its data over newer ones', async () => {
    const { a, b } = await two(), a2 = await update(a)
    await a2.go()
    await there('update crm._meta set epoch = gen_random_uuid()')
    await b.go()
    expect(b.problem()?.fix).toBe('choose')
    await expect(b.sync.choose('mine')).rejects.toThrow(/Update the CRM on this computer first/)
  })

  it('takes in a computer that is three versions behind and was away for weeks, with everything it changed', async () => {
    const t = (real: typeof schema) => futureSchema(real) as any, next = '--> statement-breakpoint\n', parts = FUTURE.split(`;${next}`)
    const scripts = sqliteTable('scripts', { id: id(), name: text().notNull(), channel: text().notNull(), subject: text(), body: text().notNull().default(''), updatedAt: now() })
    const first = folderWith(parts.filter(q => /`(stages|tags)`/.test(q)).join(`;${next}`), '9997_one')
    const second = folderWith(`ALTER TABLE \`templates\` RENAME TO \`scripts\`;${next}DROP TABLE \`blocklist\`;${next}UPDATE \`stages\` SET \`probability\` = \`probability\` * 2`, '9998_two', first)
    const third = folderWith(parts.filter(q => /`(gadgets|custom_values)`/.test(q)).join(`;${next}`), '9999_three', second)
    const versions: Release[] = [
      { folder: first, schema: r => ({ ...r, tags: t(r).tags }) }, { folder: second, schema: r => ({ ...r, tags: t(r).tags, blocklist: undefined, templates: scripts }) },
      { folder: third, schema: r => ({ ...r, tags: t(r).tags, blocklist: undefined, templates: scripts, gadgets: t(r).gadgets, customValues: t(r).customValues }) },
    ]
    let { a, b } = await two()
    a.sqlite.exec(`insert into templates (id, name, channel, updated_at) values ('t2', 'Two', 'sms', 1), ('t3', 'Three', 'sms', 1); insert into contacts (id, first_name, created_at, updated_at) values ('bob', 'Bob', 1, 1), ('eve', 'Eve', 1, 1)`)
    await a.go(); await b.go()
    b.sqlite.exec(`update templates set body = 'written away' where id = 't'; delete from templates where id = 't2'; insert into templates (id, name, channel, updated_at) values ('t4', 'Four', 'sms', 1); insert into stages (id, pipeline_id, name, probability) values ('s9', 'p', 'Away', 30); update contacts set city = 'Too early' where id = 'ada'; update contacts set city = 'Oslo' where id = 'bob';
      insert into contacts (id, first_name, created_at, updated_at) values ('zoe', 'Zoe', 1, 1); insert into tags (id, name, created_at) values ('g9', 'team away', 1); insert into blocklist (id, value, reason, created_at) values ('b9', 'y@example.com', 'manual', 1); update custom_values set value = 'away hours'`)
    await project.db.exec(`update crm._devices set seen_at = seen_at - interval '40 days' where id = '${b.state.link()!.device}'`)
    await new Promise(resolve => setTimeout(resolve, 5))
    a.sqlite.exec(`update contacts set city = 'Rome' where id = 'ada'; delete from contacts where id = 'eve'; delete from templates where id = 't3'`)
    await a.go()
    for (const [i, change] of [`update stages set probability = 50 where id = 's'`, `insert into scripts (id, name, channel, updated_at) values ('t5', 'Five', 'sms', 1)`, `insert into stages (id, pipeline_id, name, probability) values ('s7', 'p', 'Late', 7)`].entries()) {
      a = await update(a, versions[i])
      await a.go()
      a.sqlite.exec(change)
      await a.go()
      await expectSame(a)
    }
    b = await update(b, versions[2])
    await b.go(); await a.go(); await b.go()
    await expectSame(a, b)
    expect(b.all('select id, probability from stages order by id')).toEqual([{ id: 's', probability: 100 }, { id: 's7', probability: 7 }, { id: 's9', probability: 62 }])
    expect(b.all('select id, body from scripts order by id')).toEqual([{ id: 't', body: 'written away' }, { id: 't4', body: '' }, { id: 't5', body: '' }])
    expect(b.all('select id, city from contacts order by id')).toEqual([{ id: 'ada', city: 'Rome' }, { id: 'bob', city: 'Oslo' }, { id: 'zoe', city: null }])
    expect(b.all('select id from gadgets order by id')).toEqual([{ id: 'g-ada' }, { id: 'g-bob' }, { id: 'g-zoe' }])
    expect([b.one(`select shared from tags where id = 'g9'`).shared, b.one('select value from custom_values').value]).toEqual([1, '["away hours"]'])
    // The one that lost is kept to look at.
    expect(b.sync.status().conflicts).toMatchObject([{ name: 'Ada', why: 'newer' }])
  })

  it('does not ask the same thing again and again when Supabase refuses a record that others belong to', async () => {
    const a = await one()
    await project.db.exec(`alter table crm.companies add constraint no_bad check (name <> 'bad')`)
    a.sqlite.exec(`insert into companies (id, name, created_at, updated_at) values ('bad', 'bad', 1, 1); insert into notes (id, company_id, body, created_at, updated_at) values ('n3', 'bad', 'x', 1, 1)`)
    fake.calls = []
    await a.go()
    expect(calls('sync_push')).toBeLessThan(10)
    expect(a.sync.status().refused).toMatchObject([{ table: 'Company', name: 'bad' }])
  })
})

if (!BETWEEN) describe('the functions in Supabase', () => {
  const ask = async (name: string, p: object, key = project.secret) => { const res = await fetch(`${fake.url}/project/${project.ref}/rest/v1/rpc/${name}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json', 'content-profile': 'crm' }, body: JSON.stringify({ p }) }); return { status: res.status, body: await res.json().catch(() => null) } }
  const bad = `create or replace function crm._now() returns bigint language sql volatile set search_path = '' as $$ select 42::bigint $$`
  const clock = async () => Number((await there('select crm._now() n'))[0].n)

  it('renew themselves without a token, and what is not needed any more goes', async () => {
    const fresh = await freshAnatomy()
    await empty()
    const c = await start()
    await c.connect()
    await there(`${bad}`)
    await there(`create function crm.sync_old(p jsonb) returns int language sql set search_path = '' as $$ select 1 $$`)
    await there(`create function crm.mine() returns int language sql as $$ select 7 $$`)
    await there('update crm._meta set version = version - 1')
    fake.calls = []
    await c.go(); await c.go()
    expect(c.problem()).toBeNull()
    expect(await there('select crm.mine() n')).toEqual([{ n: 7 }])
    await there('drop function crm.mine()')
    expect(await anatomy()).toEqual(fresh)
    // The account at Supabase is not needed for it, and the second key never shows up anywhere.
    expect(fake.count(/ \/v1\//)).toBe(0)
    const secret = c.settings.getSetting<string>('supabase_renew')!
    expect(secret.length).toBeGreaterThan(40)
    expect(JSON.stringify([c.sync.status(), c.sync.setupText(), await there('select * from crm._keys'), await there('select * from crm.settings')])).not.toContain(secret)
    c.sqlite.pragma('wal_checkpoint(truncate)')
    expect(fs.readFileSync(path.join(c.dir, 'crm.db')).includes(secret)).toBe(false)
  })

  it('take new ones from nobody but a computer that was connected with a token', async () => {
    const c = await start()
    await c.connect()
    const secret = c.settings.getSetting<string>('supabase_renew')!, before = await anatomy()
    // The keys that are out in the open cannot even ask.
    for (const p of [{ sql: bad }, { secret, sql: bad }]) {
      expect((await ask('sync_renew', p, project.publishable)).status).toBe(401)
      for (const role of ['anon', 'authenticated']) await expect(fake.as(project, role, `select crm.sync_renew('${JSON.stringify(p).replaceAll("'", "''")}')`)).rejects.toThrow(/permission denied/)
    }
    // The secret key of the project alone is not enough, and cannot help itself to more.
    for (const p of [{ sql: bad }, { secret: '', sql: bad }, { secret: 'guess', sql: bad }, { secret: null, sql: bad }]) expect((await ask('sync_renew', p)).body).toMatchObject({ code: '42501', message: 'This key may not renew the functions' })
    for (const sql of ['select * from crm._keys', `insert into crm._keys (hash) values ('x')`, `update crm._keys set hash = 'x' where true`, 'delete from crm._keys where true', 'truncate crm._keys', bad, 'create table crm.x (id int)', 'create trigger x after insert on crm._meta execute function crm._stamp()']) await expect(fake.as(project, 'service_role', sql), sql).rejects.toThrow(/permission denied|must be owner/)
    // Nor through a table that is called like one of the CRM's own.
    const data = DATA + 5, evil = (p: object) => ask('sync_upgrade', { data, device: c.state.link()!.device, epoch: c.state.link()!.epoch, tables: [], ...p })
    for (const p of [{ gone: { tables: ['_keys'] } }, { gone: { columns: [['_keys', 'hash']] } }, { gone: { tables: ['x; drop table crm._keys'] } }, { tables: [{ name: '_keys', pk: ['hash'], columns: [], uniques: [], parents: [] }] }]) expect((await evil(p)).body, JSON.stringify(p)).toMatchObject({ message: expect.stringMatching(/^bad (table|column) name$/) })
    expect(await clock()).toBeGreaterThan(1000)
    expect((await anatomy()).functions).toEqual(before.functions)
    // The right one works, until that computer is disconnected.
    expect((await ask('sync_renew', { secret, sql: 'select 1' })).body).toBe(VERSION)
    await c.sync.disconnect()
    expect((await ask('sync_renew', { secret, sql: bad })).body).toMatchObject({ code: '42501' })
    expect(await there('select * from crm._keys')).toEqual([])
    expect(c.settings.getSetting('supabase_renew')).toBeNull()
  })

  it('are never replaced by older ones', async () => {
    const c = await start()
    await c.connect()
    await there(bad)
    await there('update crm._meta set version = 99')
    await expect(c.sync.renew(token)).rejects.toThrow(/newer version of the CRM/)
    await expect(project.db.transaction(async tx => { await tx.exec('set local role project_owner'); await tx.exec(c.sync.setupText()) })).rejects.toThrow(/crm_newer/)
    expect(await clock()).toBe(42)
    // The CRM goes on with newer functions as long as the data is of its version.
    await c.go()
    expect(c.problem()).toBeNull()
  })

  it('of the first version need a token once, and nothing moves until then', async () => {
    const at = shared[0], model = modelOf(at.tag), fresh = await freshAnatomy(next)
    await empty()
    const { dir, db } = folderAt(at.when)
    await supabaseAt(at.when, db, model, fs.readFileSync(path.join(VERSIONS, 'supabase-1.sql'), 'utf8'))
    db.close()
    const c = await start(next, dir), records = async () => there('select to_jsonb(x) r from crm.stages x order by id'), before = await records()
    c.settings.setSecret('supabase_key', project.secret)
    c.sqlite.exec(`update contacts set city = 'Rome'`)
    fake.calls = []
    await c.go(); await c.go()
    expect(c.problem()).toMatchObject({ fix: 'token', message: expect.stringMatching(/Paste a token once, and later updates do it by themselves/) })
    expect([await records(), c.sync.status().waiting, c.duty.here()]).toEqual([before, 2, true])
    expect(fake.count(/sync_push$/)).toBe(0)
    await c.sync.renew(token)
    await c.engine.syncIdle()
    await expectSame(c)
    expect(await there('select distinct city from crm.contacts')).toEqual([{ city: 'Rome' }])
    expect(await anatomy()).toEqual(fresh)
    // The next one comes by itself.
    await there('update crm._meta set version = version - 1')
    fake.calls = []
    await c.go(); await c.go()
    expect([c.problem(), fake.count(/ \/v1\//)]).toEqual([null, 0])
  })

  it('keep a computer with the first version working until the update, and make it wait from then on', async () => {
    const at = shared.at(-1)!, { dir, db } = folderAt(at.when)
    await supabaseAt(at.when, db, modelOf(at.tag))
    db.close()
    // The functions were renewed, and nobody has said yet which version the data is.
    await there('update crm._meta set data = null')
    const [{ epoch }] = await there('select epoch from crm._meta'), first = { device: 'first', epoch, after: 0, limit: 500, name: 'First', reach: null, say: 'spare' }
    const row = { id: 'x', name: 'From the first version', color: '#000000', description: null, created_at: 1, _at: 5 }, push = { device: 'first', epoch, base: 1e6, no: 1, put: [{ t: 'tags', rows: [row] }], drop: [] }
    expect((await ask('sync_pull', first)).body).toMatchObject({ more: false, beat: { mine: true } })
    expect((await ask('sync_push', push)).body).toMatchObject({ behind: [], waits: [] })
    const c = await start(next, dir)
    c.settings.setSecret('supabase_key', project.secret)
    await c.go()
    // It asks nicely, the old way, and gets it.
    expect((await ask('sync_pull', { ...first, say: 'hold' })).body.beat).toMatchObject({ mine: true, wanted: { id: 'this-one' } })
    await ask('sync_pull', { ...first, say: 'give' })
    await c.go()
    await expectSame(c)
    expect(await there(`select shared from crm.tags where id = 'x'`)).toEqual([{ shared: false }])
    // An error it knows: it waits, keeps what it has, and tries again.
    for (const [name, p] of [['sync_pull', first], ['sync_push', push], ['sync_upgrade', { tables: [] }]] as const) expect((await ask(name, p)).body, name).toMatchObject({ code: '55000' })
    await expectSame(c)
  })
})
