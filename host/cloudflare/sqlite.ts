import type Database from 'better-sqlite3'
import { AppError } from '../../server/lib/errors.ts'
import { backAt, CAPPED, isCapped, isUsedUp, USED_UP } from './limits.ts'
import { place, type Cursor } from './place.ts'

/**
 * Stands in for better-sqlite3 on a Durable Object, whose database is synchronous too but speaks another dialect of the same API:
 * no named values, at most 100 values and 100 KB per statement, no functions of our own, no temporary tables, and transactions only as a callback.
 */
type Row = Record<string, any>
type Part = { sql: string } | { param: string | number } | { value: string }
export type Parsed = { parts: Part[]; count: number }

/** Cuts a statement at its placeholders. Leaves text, names in quotes and comments alone. */
export function parse(sql: string): Parsed {
  const parts: Part[] = []
  let from = 0, count = 0
  for (const m of sql.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|\?\d+|\?|[@:$][A-Za-z_]\w*/g)) {
    if (!/^[?@:$]/.test(m[0])) continue
    parts.push({ sql: sql.slice(from, m.index) }, { param: m[0] === '?' ? count : m[0][0] === '?' ? Number(m[0].slice(1)) - 1 : m[0].slice(1) })
    count++
    from = m.index + m[0].length
  }
  parts.push({ sql: sql.slice(from) })
  return { parts, count }
}

/** Every letter that fold() in shared/words.ts turns into another one: Latin, Greek and Cyrillic. No expression may nest deeper than 100, so they are taken in steps. */
const ACCENTS = [[0xc0, 0x250], [0x370, 0x530]].flatMap(([from, to]) => Array.from({ length: to - from }, (_, i) => String.fromCodePoint(from + i))).map(c => [c, c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()]).filter(([c, to]) => c !== to && /^\p{L}+$/u.test(to))
const STEPS = Array.from({ length: Math.ceil(ACCENTS.length / 30) }, (_, i) => ACCENTS.slice(i * 30, i * 30 + 30))
const plain = (x: string) => `(select t from ${STEPS.reduce((inner, some) => `(select ${some.reduce((s, [from, to]) => `replace(${s},'${from}','${to}')`, 't')} t from ${inner})`, `(select lower(${x}) t)`)})`
const FOLD = (x: string) => `iif(${x} glob '*[^'||char(1)||'-~]*', ${plain(x)}, lower(${x}))`
const NUMBER = `iif(num = '', '', iif(length(ltrim(num, '0')) > 15, ltrim(num, '0'), substr('000000000000000' || ltrim(num, '0'), -15)))`
/** Functions of our own do not exist there, so each is written out in plain SQL. */
const WRITTEN_OUT: Record<string, (arg: string) => string> = {
  // Lower case without accents. Plain text skips the slow part.
  fold: FOLD,
  // 2 before 10: every number in it gets the same length. Letter by letter, and only where there is a number at all.
  name_order: x => `iif(${x} glob '*[0-9]*', (with recursive w(rest, done, num) as (select ${FOLD(x)}, '', '' union all select substr(rest, 2), iif(substr(rest, 1, 1) glob '[0-9]', done, done || ${NUMBER} || substr(rest, 1, 1)), iif(substr(rest, 1, 1) glob '[0-9]', num || substr(rest, 1, 1), '') from w where rest <> '') select done || ${NUMBER} from w where rest = ''), ${FOLD(x)})`,
  phone_text: x => `iif(${x} glob '+1??????????', '('||substr(${x},3,3)||') '||substr(${x},6,3)||'-'||substr(${x},9), ${x})`,
}
const OURS = new RegExp(`\\b(${Object.keys(WRITTEN_OUT).join('|')})\\(`)
/** No statement may be longer than 100 KB. Somebody who types twenty words to look for gets them without the care for accents. */
export function writeOut(sql: string): string { const out = written(sql); return out.length < 95_000 ? out : written(sql.replaceAll('fold(', 'lower(')) }
function written(sql: string): string {
  const at = OURS.exec(sql)
  if (!at) return sql
  const open = at.index + at[0].length
  let depth = 1, i = open
  for (; depth; i++) { const c = sql[i]; if (c === "'") i = sql.indexOf("'", i + 1); else if (c === '(') depth++; else if (c === ')') depth-- }
  return sql.slice(0, at.index) + WRITTEN_OUT[at[1]](written(sql.slice(open, i - 1))) + written(sql.slice(i))
}

const quote = (v: unknown) => (v == null ? 'null' : typeof v === 'number' || typeof v === 'bigint' ? String(v) : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : `x'${Buffer.from(v as Uint8Array).toString('hex')}'`)
export const MAX = 100
export type Call = { sql: string; values: unknown[] }
/** A statement with too many values: long lists travel as one JSON value, and rows go in a hundred values at a time. */
export function calls({ parts, count }: Parsed, value: (p: string | number) => unknown): Call[] {
  const whole = (list: Part[]): Call => { const values: unknown[] = []; return { sql: list.map(p => ('sql' in p ? p.sql : (values.push('value' in p ? p.value : value(p.param)), '?'))).join(''), values } }
  if (count <= MAX) return [whole(parts)]
  const out: Part[] = []
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], before = out.at(-1)
    if (!('param' in p) || !before || !('sql' in before) || !/\bin\s*\(\s*$/i.test(before.sql)) { out.push(p); continue }
    let end = i
    while (end + 2 < parts.length && 'sql' in parts[end + 1] && /^\s*,\s*$/.test((parts[end + 1] as { sql: string }).sql)) end += 2
    if (end - i < 18) { out.push(p); continue }
    const list = []
    for (let k = i; k <= end; k += 2) list.push(value((parts[k] as { param: string }).param))
    out.push({ sql: 'select value from json_each(' }, { value: JSON.stringify(list) }, { sql: ')' })
    i = end
  }
  if (out.filter(p => 'param' in p || 'value' in p).length <= MAX) return [whole(out)]
  // "insert ... values (…), (…), … on conflict …": split between two rows.
  const start = out.findIndex(p => 'sql' in p && /\bvalues\s*\([^()]*$/i.test(p.sql))
  if (start < 0) return [{ sql: out.map(p => ('sql' in p ? p.sql : quote('value' in p ? p.value : value(p.param)))).join(''), values: [] }]
  const first = (out[start] as { sql: string }).sql, cut = first.toLowerCase().lastIndexOf('values') + 6
  const head = [...out.slice(0, start), { sql: `${first.slice(0, cut)} ` }], rows: Part[][] = [[{ sql: first.slice(cut).trimStart() }]]
  let tail: Part[] = []
  for (let i = start + 1; i < out.length; i++) {
    const p = out[i]
    if (!('sql' in p)) { rows.at(-1)!.push(p); continue }
    const between = /^([^()]*\))\s*,\s*(\([\s\S]*)$/.exec(p.sql), last = /^([^()]*\))([\s\S]*)$/.exec(p.sql)
    if (between) { rows.at(-1)!.push({ sql: between[1] }); rows.push([{ sql: between[2] }]) }
    else if (last) { rows.at(-1)!.push({ sql: last[1] }); tail = [{ sql: last[2] }, ...out.slice(i + 1)]; break }
    else rows.at(-1)!.push(p)
  }
  const size = (row: Part[]) => row.filter(p => !('sql' in p)).length, groups: Part[][][] = [[]]
  for (const row of rows) { if (groups.at(-1)!.length && groups.at(-1)!.reduce((n, r) => n + size(r), 0) + size(row) + size(tail) > MAX) groups.push([]); groups.at(-1)!.push(row) }
  return groups.map(g => whole([...head, ...g.flatMap((r, i) => (i ? [{ sql: ', ' }, ...r] : r)), ...tail]))
}

/** The messages end in the name SQLite has for it, and that is where the rest of the CRM looks for it. */
const named = (err: unknown) => {
  if (isUsedUp(err)) { place.usedUpAt = Date.now(); return new AppError(USED_UP, { status: 503, code: 'used_up', data: { until: backAt() } }) }
  if (isCapped(err)) return new AppError(CAPPED, { status: 503, code: 'host_away' })
  const text = String((err as Error)?.message ?? err), code = /\bSQLITE_[A-Z_]+/.exec(text)?.[0]
  return code ? Object.assign(err as Error, { code: code !== 'SQLITE_CONSTRAINT' ? code : /^UNIQUE/i.test(text) ? 'SQLITE_CONSTRAINT_UNIQUE' : /^FOREIGN KEY/i.test(text) ? 'SQLITE_CONSTRAINT_FOREIGNKEY' : code }) : err
}
const given = (v: unknown) => (typeof v === 'boolean' ? Number(v) : typeof v === 'bigint' ? Number(v) : v === undefined ? null : v)
function ask<T>({ sql, values }: Call, take: (cursor: Cursor) => T): T {
  try {
    const cursor = place.storage.sql.exec(sql, ...values.map(given)), got = take(cursor)
    place.meter?.(sql, cursor)
    return got
  } catch (err) { throw named(err) }
}
const one = (sql: string) => Number(Object.values(place.storage.sql.exec(sql).toArray()[0])[0])
const bytes = (v: unknown) => (v instanceof ArrayBuffer ? Buffer.from(v) : v)

/**
 * Cloudflare counts every row that is read, and a CRM asks the same few things every few seconds: its settings, its calendars, who is connected. Nobody but this program
 * writes into the database, so an answer stays right until something was written to a table it is about. Small answers are kept until then.
 */
const kept = new Map<string, Map<string, any[]>>(), ROOM = 40_000
let held = 0
const KEEPS = /^\s*(select|with)\b/i, NOT = /\b(insert|update|delete|replace\s+into|random|randomblob|changes|total_changes|last_insert_rowid|now|current_\w+|unixepoch)\b/i
const copyOf = (rows: any[]) => rows.map(r => (Array.isArray(r) ? [...r] : r && typeof r === 'object' && !ArrayBuffer.isView(r) ? { ...r } : r))
const forgetAll = () => { kept.clear(); held = 0 }
function forget(sql: string) {
  const [, table] = /^\s*(?:insert\s+into|update(?:\s+or\s+\w+)?|delete\s+from(?=\s+["`]?settings\b))\s+(?:main\.)?["`]?(\w+)/i.exec(sql) ?? []
  // A row that goes takes others along, and more may happen at once.
  if (!table) return forgetAll()
  // The triggers write there with every change, and message_facts is only another way to look at the messages.
  for (const [sql, answers] of kept) if (isAbout(sql, table)) { for (const rows of answers.values()) held -= rows.length + 1; kept.delete(sql) }
}
/** Worked out once for each question and table, because thousands of texts to write down are thousands of changes. */
const about = new Map<string, Map<string, boolean>>()
function isAbout(sql: string, table: string): boolean {
  if (about.size > 3000) about.clear()
  const known = about.get(sql) ?? about.set(sql, new Map()).get(sql)!, had = known.get(table)
  if (had !== undefined) return had
  const is = [table, 'sync_log', 'knowledge', 'message_facts'].some(t => sql.includes(t))
  known.set(table, is)
  return is
}

const known = new Map<string, Parsed>()
function parsed(sql: string) {
  const had = known.get(sql)
  if (had) return had
  if (known.size > 3000) known.clear()
  const made = parse(writeOut(sql))
  known.set(sql, made)
  return made
}
/**
 * Every question leaves out what was deleted (server/db/eyes.ts), and looking that up counts as one more row for each row. Hardly anything is ever in there, so what it says
 * is written into the question instead. Only for plain columns: an empty text would be found in any list.
 */
let deleted: string[] | null = null
const TRASH = / not in \(select id from main\.trash\)/
function gone(): string[] | null {
  if (kept.has('trash')) return deleted
  const rows = place.storage.sql.exec('select id from main.trash limit 201').toArray().map(r => String(r.id)), ids = rows.length > 200 || rows.some(id => !/^[\w-]+$/.test(id)) ? null : rows
  // Forgotten like any other answer once something is written there.
  kept.set('trash', new Map([['', []]]))
  held++
  return deleted = ids
}
function sayDeleted(sql: string): string {
  if (!TRASH.test(sql)) return sql
  const ids = gone()
  if (!ids) return sql
  if (!ids.length) sql = sql.replace(/not exists \(select 1 from main\.\w+ x join main\.trash d on d\.id = x\.contact_id where x\.id = [\w.]+\)/g, '1')
  return sql.replace(/(["\w.]+) not in \(select id from main\.trash\)/g, (_, column: string) => (ids.length ? `instr(' ${ids.join(' ')} ', ' ' || ${column} || ' ') = 0` : `${column} is not null`))
}
class Statement {
  private way: 'object' | 'raw' | 'pluck' = 'object'
  readonly source: string
  constructor(sql: string) { this.source = sql }
  private get parsed() { return parsed(sayDeleted(this.source)) }
  raw(on = true) { this.way = on ? 'raw' : 'object'; return this }
  pluck(on = true) { this.way = on ? 'pluck' : 'object'; return this }
  private ready(args: unknown[]) {
    const isNamed = (a: unknown) => !!a && typeof a === 'object' && !Array.isArray(a) && !ArrayBuffer.isView(a)
    const names = Object.assign({}, ...args.filter(isNamed)) as Row, list = args.flatMap(a => (Array.isArray(a) ? a : isNamed(a) ? [] : [a]))
    return calls(this.parsed, p => { if (typeof p === 'number') return p in list ? list[p] : names[p + 1]; if (!(p in names)) throw new RangeError(`Missing named parameter "${p}"`); return names[p] })
  }
  private together<T>(work: () => T): T { return this.parsed.count > MAX ? together(work) : work() }
  all(...args: unknown[]): any[] {
    const asks = KEEPS.test(this.source) && !NOT.test(this.source)
    if (!asks) { if (!KEEPS.test(this.source) || /\b(insert|update|delete)\b/i.test(this.source)) forget(this.source); return this.read(args) }
    const key = `${this.way}\n${JSON.stringify(args)}`, short = key.length + this.source.length < 8_000, had = short ? kept.get(this.source)?.get(key) : undefined
    if (had) return copyOf(had)
    const rows = this.read(args)
    // Long lists only while they are short lines, like the ids of everybody in their order.
    if (short && (rows.length <= 50 || (rows.length <= 10_000 && Object.keys(rows[0] ?? 0).length <= 5))) {
      if (held > ROOM) forgetAll()
      held += rows.length + 1
      const answers = kept.get(this.source) ?? new Map<string, any[]>()
      kept.set(this.source, answers.set(key, copyOf(rows)))
    }
    return rows
  }
  private read(args: unknown[]): any[] {
    return this.together(() => this.ready(args).flatMap(call => ask(call, cursor => {
      if (this.way !== 'object') return [...cursor.raw()].map(r => (this.way === 'raw' ? r.map(bytes) : bytes(r[0])))
      const rows = cursor.toArray()
      for (const r of rows) for (const k in r) if (r[k] instanceof ArrayBuffer) r[k] = Buffer.from(r[k])
      return rows
    })))
  }
  get(...args: unknown[]): any { return this.all(...args)[0] }
  run(...args: unknown[]) {
    forget(this.source)
    const changes = this.together(() => this.ready(args).reduce((n, call) => { ask(call, cursor => cursor.toArray()); return n + one('select changes()') }, 0))
    return { changes, get lastInsertRowid() { return one('select last_insert_rowid()') } }
  }
  *iterate(...args: unknown[]) { yield* this.all(...args) }
}

let deep = 0
/** What belongs together was checked at the end instead of right away. There, a mistake would end the whole object, so it is looked for while it can still be taken back. */
function whole() { if (deep === 1 && one('pragma defer_foreign_keys') && place.storage.sql.exec('pragma foreign_key_check').toArray().length) throw Object.assign(new Error('FOREIGN KEY constraint failed'), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }) }
/** Taken back, everything that was read in between is wrong. */
function together<T>(work: () => T): T {
  deep++
  try { return place.storage.transactionSync(() => { const done = work(); whole(); return done }) } catch (err) { forgetAll(); throw err } finally { deep-- }
}

const TEMP = /drop table if exists temp\.(\w+);\s*create temp table \1 as ([\s\S]+)/i
/** What comes from Supabase waits beside the data until all of it is here (server/sync/apply.ts). */
export const DOWNLOAD = 'supabase-download.db'
const SIDE = ['rows', 'place']
export const dropSide = (name: string) => { for (const t of SIDE) place.storage.sql.exec(`drop table if exists host_${name}_${t}`) }
/** What the tables looked like in an earlier version, worked out when the program was made. */
const shapes = () => JSON.parse(place.brought['/app/shapes.json']) as Record<string, Record<string, unknown[]>>

/** There is one database and no other. The few things that want a second one get what they need of it, and everything else is refused, or it would write into the real one. */
export default class Stand {
  open = true
  /** Only for looking at the tables of a version. Set by take() in update.ts. */
  version: number | null = null
  private temps = new Set<string>()
  private side: string | null = null
  readonly kind: 'data' | 'side' | 'shape'
  constructor(file?: string) {
    const name = file === undefined ? 'crm.db' : String(file).split(/[\\/]/).at(-1)!
    this.kind = name === 'crm.db' ? 'data' : name === ':memory:' ? 'shape' : 'side'
    if (this.kind !== 'side') return
    if (name && name !== DOWNLOAD) throw new Error('This cannot be done where the CRM runs online. Disconnect Supabase and connect it again, then everything is copied there anew.')
    this.side = name ? 'download' : crypto.randomUUID().slice(0, 8)
  }
  private there(sql: string) { return this.side ? sql.replace(/\b(rows|place)\b/g, `host_${this.side}_$1`) : sql }
  prepare(sql: string) {
    if (this.kind === 'shape') { const names = Object.keys(shapes()[this.version!]); return { pluck: () => ({ all: () => names }) } as unknown as Statement }
    return new Statement(this.there(sql).replace(/\btemp\.(?=message_facts\b)/gi, 'main.'))
  }
  exec(sql: string) {
    if (this.side) { ask({ sql: this.there(sql), values: [] }, cursor => cursor.toArray()); forgetAll(); return this }
    // A table for quick counting is always up to date there, because it is only another way to look at the real one.
    const [, name, as] = TEMP.exec(sql) ?? []
    if (name && this.temps.has(name)) return this
    forgetAll()
    ask({ sql: name ? `drop view if exists ${name}; create view ${name} as ${as}` : writeOut(sql).replace(/^create temp table/i, 'create table'), values: [] }, cursor => cursor.toArray())
    if (name) this.temps.add(name)
    return this
  }
  pragma(text: string, { simple = false } = {}) {
    if (this.kind === 'shape') return shapes()[this.version!][/table_info\("(\w+)"\)/.exec(text)?.[1] ?? ''] ?? []
    // Asked together, to know how much is stored.
    if (/^page_(count|size)$/i.test(text)) return text.toLowerCase() === 'page_count' ? place.storage.sql.databaseSize : 1
    // How the file is kept is Cloudflare's business.
    if (/^\s*(journal_mode|busy_timeout|synchronous|cache_size|mmap_size|wal_checkpoint|locking_mode)/i.test(text)) return simple ? null : []
    const rows = place.storage.sql.exec(`pragma ${text}`).toArray(), wanted = /^\s*foreign_keys\s*=\s*(\w+)/i.exec(text)?.[1]
    // After a first write it does nothing, without a word. Making a table anew with it on would take along everything that belongs to its records.
    if (wanted && one('pragma foreign_keys') !== Number(/^(on|1|true|yes)$/i.test(wanted))) throw new Error('Cloudflare did not let the CRM switch the check of what belongs together')
    return simple ? Object.values(rows[0] ?? {})[0] : rows
  }
  transaction<F extends (...args: any[]) => any>(fn: F) {
    const go = (...args: any[]) => together(() => fn(...args))
    return Object.assign(go, { deferred: go, immediate: go, exclusive: go, default: go }) as unknown as Database.Transaction<F>
  }
  function(name: string) { if (!WRITTEN_OUT[name]) throw new Error(`${name}() has no plain SQL yet (host/cloudflare/sqlite.ts)`); return this }
  close() { this.open = false; if (this.side && this.side !== 'download') dropSide(this.side) }
}
