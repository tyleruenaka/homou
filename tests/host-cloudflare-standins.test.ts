import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import Sqlite from 'better-sqlite3'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ROOT } from '../server/lib/paths.ts'
import { fold } from '../shared/words.ts'

/**
 * What stands in for a computer at Cloudflare (host/cloudflare), without Cloudflare's runtime: a database that refuses what the real one refuses. The same things in the
 * real runtime are in host-cloudflare-runtime.test.ts, which needs an extra program and so does not run everywhere.
 */
const real = new Sqlite(':memory:'), asked: string[] = []
let saved = 0
const exec = (sql: string, ...values: unknown[]) => {
  asked.push(sql)
  if (values.length > 100) throw new Error('too many SQL variables: SQLITE_ERROR')
  if (sql.length > 100_000) throw new Error('statement too long: SQLITE_TOOBIG')
  if (/^\s*(begin|commit|rollback|savepoint|release|attach|vacuum)\b|\btemp (table|view)\b|\btemp\./i.test(sql)) throw new Error('not authorized: SQLITE_AUTH')
  const s = (() => { try { return real.prepare(sql) } catch (err) { if (!/more than one statement/.test(String(err))) throw err; real.exec(sql); return null } })(), names = s?.reader ? s.columns().map(c => c.name) : []
  const rows = (() => { try { return s?.reader ? s.raw().all(...values) as unknown[][] : (s?.run(...values), []) } catch (err) { throw new Error(`${(err as Error).message}: SQLITE_CONSTRAINT`) } })()
  const objects = () => rows.map(r => Object.fromEntries(r.map((v, i) => [names[i], Buffer.isBuffer(v) ? v.buffer.slice(v.byteOffset, v.byteOffset + v.length) : v])))
  return { toArray: objects, raw: () => rows, columnNames: names, rowsRead: rows.length, rowsWritten: 0, [Symbol.iterator]: () => objects()[Symbol.iterator]() }
}
let breaths = 0
const place = { storage: { sql: { exec, get databaseSize() { return 1 } }, transactionSync: <T>(fn: () => T) => real.transaction(fn)(), sync: async () => { saved++ } }, env: {}, brought: {} as Record<string, string>, read: async () => null, breathe: async () => { breaths++; again() }, restart: () => {}, failed: undefined as Error | undefined }
let again = () => {}, Database: typeof import('../host/cloudflare/sqlite.ts').default, db: InstanceType<typeof Database>
beforeAll(async () => {
  Object.assign(globalThis, { __place: place })
  Database = (await import('../host/cloudflare/sqlite.ts')).default
  db = new Database('/app/data/crm.db')
  db.exec('create table t (id text primary key, n integer, name text)')
  db.exec('create table trash (id text primary key)')
})

describe('the database', () => {
  it('takes more values than fit into one question, in a list, in rows and by name', () => {
    const rows = Array.from({ length: 250 }, (_, i) => [`k${i}`, i, `Name ${i}`])
    db.prepare(`insert into t (id, n, name) values ${rows.map(() => '(?, ?, ?)').join(', ')} on conflict (id) do update set n = excluded.n`).run(...rows.flat())
    expect(db.prepare('select count(*) from t').pluck().get()).toBe(250)
    expect(db.prepare(`select n from t where id in (${rows.slice(0, 180).map(() => '?').join(', ')}) and n > ? order by n`).pluck().all(...rows.slice(0, 180).map(r => r[0]), 170)).toEqual([171, 172, 173, 174, 175, 176, 177, 178, 179])
    expect(db.prepare('select n from t where id = @id or n = @n').pluck().all({ id: 'k1', n: 2 })).toEqual([1, 2])
    expect(db.prepare("select '?', name from t where id = ? -- ?").raw().all('k3')).toEqual([['?', 'Name 3']])
    expect(db.prepare('update t set n = n where n < ?').run(10).changes).toBe(10)
    expect(() => db.prepare('insert into t values (?, ?, ?)').run('k1', 1, '')).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }))
  })
  it('sorts and finds names the way the CRM does it itself', () => {
    const names = ['Studio 10', 'studio 9', 'Étude', 'Zoë', 'Ångström 007', 'Ångström 7a', 'plain', '10', '9', 'a1b22c3', 'a1b3c4', 'Ærø', '', 'ŁÓDŹ', 'Иван Ёлкин', 'Αθήνα', 'ΑΘΗΝΑ', '2026-12-25', '000', 'x'.repeat(90)]
    db.exec('create table names (name text)')
    for (const n of names) db.prepare('insert into names values (?)').run(n)
    for (const [name, folded] of db.prepare('select name, fold(name) from names').raw().all() as [string, string][]) expect(folded).toBe(fold(name))
    const sorted = db.prepare('select name from names order by name_order(name)').pluck().all() as string[], key = (n: string) => fold(n).replace(/\d+/g, d => d.replace(/^0+(?=\d)/, '').padStart(15, '0'))
    // The same words as name_order in server/services/search.ts.
    expect(sorted.map(key)).toEqual(names.map(key).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))))
    // Twenty words to look for, each without its accents, are more text than one question may have.
    expect(db.prepare(`select name from names where ${Array.from({ length: 30 }, () => 'instr(fold(name), ?) > 0').join(' and ')}`).pluck().all(...Array(30).fill('studio 9'))).toEqual(['studio 9'])
  })
  it('keeps an answer only until something is written, also when that is taken back', () => {
    const count = db.prepare('select count(*) from t'), n = count.pluck().get()
    asked.length = 0
    expect([count.pluck().get(), asked.length]).toEqual([n, 0])
    const rows = db.prepare('select id, n from t where id = ?')
    ;(rows.get('k1') as { n: number }).n = 99
    expect(rows.get('k1')).toEqual({ id: 'k1', n: 1 })
    db.prepare('insert into t values (?, 1, ?)').run('new', '')
    expect(count.pluck().get()).toBe(n + 1)
    expect(() => db.transaction(() => { db.prepare('delete from t').run(); expect(count.pluck().get()).toBe(0); throw new Error('no') })()).toThrow('no')
    expect(count.pluck().get()).toBe(n + 1)
    // Time goes on, so such a question is always asked.
    asked.length = 0
    db.prepare("select strftime('%s', 'now')").get(); db.prepare("select strftime('%s', 'now')").get()
    expect(asked).toHaveLength(2)
  })
  it('forgets only answers about the settings when a line goes from the settings', () => {
    db.exec('create table settings (key text primary key, value text)')
    db.prepare('insert into settings values (?, ?), (?, ?)').run('held', '1', 'kept', '2')
    const people = db.prepare('select count(*) from t').pluck(), lines = db.prepare('select count(*) from settings').pluck(), n = people.get()
    expect(lines.get()).toBe(2)
    db.prepare('delete from "settings" where key = ?').run('held')
    asked.length = 0
    expect([people.get(), asked.length, lines.get(), asked.length]).toEqual([n, 0, 1, 1])
    db.prepare('delete from t where id = ?').run('nobody')
    asked.length = 0
    expect([people.get(), asked.length]).toEqual([n, 1])
  })
  it('forgets an answer that was about the table only by another name', () => {
    db.exec('create table messages (id text)')
    db.exec('drop table if exists temp.message_facts; create temp table message_facts as select id from messages m')
    const facts = db.prepare('select count(*) from temp.message_facts'), n = db.prepare('select n from t where id = ?')
    expect(facts.pluck().get()).toBe(0)
    db.prepare('insert into "messages" values (?)').run('m')
    expect(facts.pluck().get()).toBe(1)
    n.pluck().get('k1')
    db.prepare('update or ignore main."t" set n = ? where id = ?').run(41, 'k1')
    expect(n.pluck().get('k1')).toBe(41)
  })
  it('leaves out what was deleted, from the moment it is', () => {
    const seen = db.prepare('select count(*) from t where t.id not in (select id from main.trash)'), all = db.prepare('select count(*) from t').pluck().get() as number
    expect(seen.pluck().get()).toBe(all)
    db.prepare('insert into trash values (?)').run('k5')
    expect(seen.pluck().get()).toBe(all - 1)
    // An id inside another one is not that one.
    db.prepare('insert into trash values (?)').run('k77')
    expect(seen.pluck().get()).toBe(all - 2)
    for (let i = 100; i < 300; i++) db.prepare('insert into trash values (?)').run(`k${i}`)
    expect(seen.pluck().get()).toBe(all - 2 - 150)
    db.prepare('delete from trash').run()
    expect(seen.pluck().get()).toBe(all)
  })
  it('is never asked to put more than five questions together, which it refuses', async () => {
    const { teamWork, sources } = await import('../server/services/metric-sources.ts'), { runAs } = await import('../server/lib/bus.ts'), span = { start: 0, end: 9e15, from: null, to: null }
    /** The most that stand side by side anywhere in it. */
    const most = (sql: string) => { const all: number[] = [], open = [1]; for (const [what] of sql.matchAll(/'(?:[^']|'')*'|[()]|\bunion\b/gi)) { if (what === '(') open.push(1); else if (what === ')') all.push(open.pop()!); else if (/^union$/i.test(what)) open[open.length - 1]++ } return Math.max(...all, ...open) }
    expect(most('select 1 union all select (select 2 union select 3 union select 4)')).toBe(3)
    const froms = runAs({ actor: 'me', depth: 0 }, () => sources()).map(s => (typeof s.from === 'string' ? s.from : s.from(span, '')))
    expect([teamWork(span), ...froms].map(most).filter(n => n > 5)).toEqual([])
  })
  it('opens no other file, and never believes that a check is off when it is not', () => {
    expect(() => new Database('/app/data/backups/other.db')).toThrow(/cannot be done where the CRM runs online/)
    db.pragma('foreign_keys = ON')
    expect(() => db.transaction(() => db.pragma('foreign_keys = OFF'))()).toThrow(/did not let the CRM switch/)
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
    db.exec('create table child (id text, parent text references t(id))')
    // The real one ends the whole object for this. So it is found while it can still be taken back.
    expect(() => db.transaction(() => { db.pragma('defer_foreign_keys = ON'); db.prepare('insert into child values (?, ?)').run('a', 'nobody') })()).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }))
    expect(db.prepare('select count(*) from child').pluck().get()).toBe(0)
  })
})

it('says in plain words that the free plan is used up for today', () => {
  const { exec: before } = place.storage.sql
  place.storage.sql.exec = () => { throw new Error('Exceeded allowed rows read in Durable Objects free tier.') }
  try { expect(() => db.prepare('select 12345').get()).toThrow(expect.objectContaining({ status: 503, message: expect.stringMatching(/midnight UTC/) })) } finally { place.storage.sql.exec = before }
  expect(place).toHaveProperty('usedUpAt', expect.any(Number))
})

it('puts the count of the free day at Cloudflare into the finished program, and asks for no package that is not in it', async () => {
  const at: string = path.join(ROOT, 'scripts/build-cloudflare.mjs'), { make } = await import(pathToFileURL(at).href), { meta, modules } = await make({ minify: false })
  const asked = [...(modules as { name: string; code: string }[]).find(m => m.name === 'program.js')!.code.matchAll(/^import \* as m\d+ from "([^"]+)"/gm)].map(m => m[1])
  expect(asked.length).toBeGreaterThan(5)
  expect(asked.filter(name => !isBuiltin(name))).toEqual([])
  expect(Object.keys(meta.inputs).filter(f => /(host|cloudflare)\/usage\.ts$/.test(f))).toEqual(['host/cloudflare/usage.ts'])
  expect(Object.values<{ imports: { path: string }[] }>(meta.outputs).flatMap(o => o.imports.map(i => i.path)).filter(p => p.endsWith('fs/promises'))).toEqual([])
})

// They only ever run on Linux, with its kind of folders.
describe.skipIf(process.platform === 'win32')('files without a disk', () => {
  it('come in pieces and go out from anywhere', async () => {
    const shelf = await import('../host/cloudflare/shelf.ts'), whole = Buffer.from(Array.from({ length: 2_600_000 }, (_, i) => (i * 31) % 251))
    for (let at = 0; at < whole.length; at += 700_001) shelf.write('a', at, whole.subarray(at, at + 700_001))
    expect(shelf.size('a')).toBe(whole.length)
    expect(shelf.read('a', 0, whole.length).equals(whole)).toBe(true)
    expect(shelf.read('a', 1_048_570, 20).equals(whole.subarray(1_048_570, 1_048_590))).toBe(true)
    expect(shelf.read('a', whole.length - 5, 50)).toHaveLength(5)
    // Begun anew, nothing of the longer one before is left.
    shelf.write('a', 0, Buffer.from('short'))
    expect(shelf.read('a', 0, 100).toString()).toBe('short')
    expect(() => shelf.write('b', 1_048_580, Buffer.from('x'))).toThrow(/missing/)
    expect([shelf.size('b'), shelf.list()]).toEqual([null, ['a']])
    const disk = await import('../host/cloudflare/disk.ts')
    expect(disk.readFileSync('/app/data/files/a', 'utf8')).toBe('short')
    expect(() => disk.readFileSync('/app/data/files/none')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  })
})

describe('bringing the data up to date', () => {
  it('keeps what belongs to a table that is made anew, and changes all of it or nothing', async () => {
    const { STEPS } = await import('../server/db/update.ts'), update = await import('../host/cloudflare/update.ts')
    real.pragma('foreign_keys = OFF')
    for (const t of real.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").pluck().all()) real.exec(`drop table "${t}"`)
    // A database from one change ago, with somebody in it.
    real.exec('create table __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)')
    update.bringUpToDate('/app/data/crm.db')
    const at = () => real.prepare('select max(created_at) from __drizzle_migrations').pluck().get()
    expect(at()).toBe(update.DATA)
    real.exec("insert into contacts (id, first_name, created_at, updated_at) values ('c', 'Ana', 1, 1); insert into notes (id, contact_id, body, created_at, updated_at) values ('n', 'c', 'Hi', 1, 1)")
    db.prepare('delete from __drizzle_migrations where created_at = ?').run(update.DATA)
    // What this change made is there already, so it fails.
    expect(() => update.bringUpToDate()).toThrow(/changed nothing/)
    expect([at() === STEPS.at(-2)!.when, real.prepare('select count(*) from notes').pluck().get()]).toEqual([true, 1])
    // It says the same again, and does not try once more on its own.
    expect(() => update.bringUpToDate()).toThrow(/changed nothing/)
    place.failed = undefined
    real.pragma('foreign_keys = ON')
    expect(() => update.bringUpToDate()).toThrow(/check of what belongs together is still on/)
    place.failed = undefined
    db.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)').run('', update.DATA + 1)
    expect(() => update.bringUpToDate()).toThrow(/newer version/)
  })
})

describe('requests to the outside', () => {
  it('leave only after a line was saved, and after fifty wait for the next thing to come in', async () => {
    const went: string[] = [], plain = vi.fn(async (to: unknown, init?: RequestInit) => { went.push(`${init?.method ?? 'GET'} ${saved}`); return new Response(String(to)) }), before = globalThis.fetch
    globalThis.fetch = plain as typeof fetch
    vi.resetModules()
    try {
      const outside = await import('../host/cloudflare/outside.ts')
      again = outside.again
      outside.again()
      saved = 0
      await outside.fetch('https://gmail.googleapis.com/a')
      await outside.fetch('https://gmail.googleapis.com/send', { method: 'POST' })
      // Asking the copy at Supabase for news is not sending.
      await outside.fetch('https://abc123.supabase.co/rest/v1/rpc/sync_pull', { method: 'POST' })
      expect(went).toEqual(['GET 0', 'POST 1', 'POST 1'])
      for (let i = 0; i < 100; i++) await outside.fetch('https://example.com')
      expect([plain.mock.calls.length, breaths]).toEqual([103, 2])
    } finally { globalThis.fetch = before }
  })
})

describe('the clock of the business', () => {
  it('says the same as a computer that stands there', async () => {
    const { Date: Here, Intl: Words } = await import('../host/cloudflare/date.ts')
    for (let i = 0; i < 3_000; i++) {
      const at = Date.UTC(2020, 0, 1) + Math.floor(Math.random() * 10 * 365 * 86_400_000), a = new Date(at), b = new Here(at), parts = [2024, a.getMonth(), a.getDate(), a.getHours(), a.getMinutes()] as const
      expect([b.getHours(), b.getDate(), b.getDay(), b.getTimezoneOffset(), b.toDateString(), +new Here(...parts), b.setHours(23, 59, 0, 0), +new Here(`${a.toISOString().slice(0, 10)}T09:00`), b.toLocaleString()])
        .toEqual([a.getHours(), a.getDate(), a.getDay(), a.getTimezoneOffset(), a.toDateString(), +new Date(...parts), a.setHours(23, 59, 0, 0), +new Date(`${new Date(at).toISOString().slice(0, 10)}T09:00`), a.toLocaleString()])
    }
    expect(Words.DateTimeFormat().resolvedOptions().timeZone).toBe(process.env.TZ)
    expect(new Date() instanceof Here).toBe(true)
  })
  it('lets a day begin at midnight in any time zone, which every daily limit goes by', async () => {
    const { build } = await import('esbuild'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-day-')), was = process.env.TZ
    const contents = "import { TZDate } from '@date-fns/tz'\nimport { addDays, addMonths, endOfDay, setHours, startOfDay, startOfWeek } from 'date-fns'\nexport const look = (at, zone) => { const d = new TZDate(at, zone); return [startOfDay(d), endOfDay(d), addDays(d, 3), setHours(d, 9), startOfWeek(d), addMonths(d, 1), new TZDate(2026, 5, 7, 8, 30, zone)].map(Number) }"
    // Once as it is, and once the way scripts/build-cloudflare.mjs puts the clock into everything.
    const made = async (name: string, inject: string[]) => { const outfile = path.join(dir, name); await build({ stdin: { contents, resolveDir: ROOT }, bundle: true, format: 'esm', platform: 'node', outfile, inject }); return (await import(/* @vite-ignore */ pathToFileURL(outfile).href)).look as (at: number, zone: string) => number[] }
    try {
      const real = await made('real.mjs', []), ours = await made('ours.mjs', [path.join(ROOT, 'host/cloudflare/date.ts')])
      for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata']) for (const zone of ['America/New_York', 'America/Los_Angeles', 'Europe/Berlin', 'Australia/Lord_Howe']) {
        process.env.TZ = tz
        for (let i = 0; i < 400; i++) { const at = Date.UTC(2026, 0, 1) + Math.floor(Math.random() * 730 * 86_400_000); expect([tz, zone, at, ...ours(at, zone)]).toEqual([tz, zone, at, ...real(at, zone)]) }
      }
    } finally { process.env.TZ = was; fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
