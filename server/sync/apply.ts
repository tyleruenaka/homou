import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as breathe } from 'node:timers/promises'
import Database from 'better-sqlite3'
import { sqlite, withDeleted } from '../db/index.ts'
import { withoutChecks } from '../db/update.ts'
import { DATA_DIR } from '../lib/paths.ts'
import { byKey, fromWire, isLocalSetting, keyOf, mergeSetting, partsOf, PAUSE, RENAMED, stopWatching, TABLES, tableOf, toWire, watchChanges, type Table, type Wire } from './tables.ts'

/** A change from Supabase: the whole record, or null when it was deleted. */
export type News = { t: Table; key: string; row: Wire | null }
export type PageRow = { t: string; gone?: string; row?: Wire }

/** Something changed here meanwhile that has to be settled first. Nothing was put in; send what waits and read again. */
export class Redo extends Error {}

/** Everything read from Supabase waits here until all of it has arrived, so that no record is ever put in before what it belongs to. */
export class Inbox {
  private db: Database.Database
  private file?: string
  /** `file`: keeps it on disk, so a long download carries on where it was after a restart. */
  constructor(file?: string) {
    this.file = file
    this.db = new Database(file ?? '')
    this.db.pragma('journal_mode = MEMORY')
    this.db.exec('create table if not exists rows (tbl text, pk text, row text, primary key (tbl, pk)) without rowid; create table if not exists place (after integer, epoch text)')
  }
  add(rows: PageRow[], after: number, epoch: string) {
    const put = this.db.prepare('insert or replace into rows values (?, ?, ?)')
    this.db.transaction(() => {
      for (const r of rows) { const t = tableOf.get(r.t); if (t) put.run(t.name, r.row ? keyOf(t, r.row) : keyOf(t, partsOf(t, r.gone!)), r.row ? JSON.stringify(r.row) : null) }
      this.db.exec('delete from place')
      this.db.prepare('insert into place values (?, ?)').run(after, epoch)
    })()
  }
  place() { return this.db.prepare('select after, epoch from place').get() as { after: number; epoch: string } | undefined }
  count() { return this.db.prepare('select count(*) from rows').pluck().get() as number }
  get(t: Table, key: string): News | undefined {
    const row = this.db.prepare('select row from rows where tbl = ? and pk = ?').get(t.name, key) as { row: string | null } | undefined
    return row && { t, key, row: row.row === null ? null : JSON.parse(row.row) }
  }
  has(t: Table, key: string) { return this.db.prepare('select 1 from rows where tbl = ? and pk = ?').get(t.name, key) !== undefined }
  /** Records in the order they can be put in: parents first, then what was deleted, children first. */
  *batches(size = 500): Generator<News[]> {
    for (const [tables, what] of [[TABLES, 'is not null'], [TABLES.toReversed(), 'is null']] as const) for (const t of tables) for (let last = ''; ;) {
      const rows = this.db.prepare(`select pk, row from rows where tbl = ? and pk > ? and row ${what} order by pk limit ?`).all(t.name, last, size) as { pk: string; row: string | null }[]
      if (rows.length) yield rows.map(r => ({ t, key: r.pk, row: r.row === null ? null : JSON.parse(r.row) }))
      if (rows.length < size) break
      last = rows.at(-1)!.pk
    }
  }
  /** Stays on disk, to go on from here. */
  rest() { this.db.close() }
  close() { this.db.close(); if (this.file) fs.rmSync(this.file, { force: true }) }
}
export const DOWNLOAD_FILE = path.join(DATA_DIR, 'supabase-download.db')

// ---- Putting records in ----

const statements = new Map<string, Database.Statement>()
/** What is deleted, and can still be brought back, is copied like everything else. */
const prepare = (sql: string) => statements.get(sql) ?? statements.set(sql, withDeleted(() => sqlite.prepare(sql))).get(sql)!
/** The statement for records that carry these columns. Worked out once, because the first download uses it a hundred thousand times. */
function inserter(t: Table, cols: string[]) {
  const all = [...cols, ...t.own], sets = cols.filter(c => !t.pk.includes(c)).map(c => `"${c}" = excluded."${c}"`).join(', ')
  return prepare(`insert into "${t.name}" (${all.map(c => `"${c}"`).join(', ')}) values (${all.map(c => `@${c}`).join(', ')}) on conflict (${t.pk.map(c => `"${c}"`).join(', ')}) do ${sets ? `update set ${sets}` : 'nothing'}`)
}
const inserters = new Map<string, Database.Statement>()
const pause = () => { prepare(`insert or ignore into sync_state (key, value) values ('${PAUSE}', '1')`).run() }
const resume = () => { prepare(`delete from sync_state where key = '${PAUSE}'`).run() }
const lastSeq = () => (prepare('select max(seq) from sync_log').pluck().get() as number | null) ?? 0

const codeOf = (err: unknown) => (err as { code?: string }).code
/** `skip`: leaves out what does not fit instead of starting over, for when starting over did not help. */
type Way = { inbox?: Inbox; skip?: boolean; /** What an update made on both sides under two ids becomes one without a word. */ quiet?: boolean }
function put(t: Table, wire: Wire, way: Way) {
  const row = t.name === 'settings' ? mergeSetting(wire) : wire
  if (!row) return
  const values = fromWire(t, row), cols = Object.keys(values), kind = `${t.name}:${cols}`
  let stmt = inserters.get(kind)
  if (!stmt) inserters.set(kind, stmt = inserter(t, cols))
  for (const c of t.own) values[c] = Date.now()
  const after: (() => void)[] = []
  for (let tries = 0; ; tries++) try { stmt.run(values); break } catch (err) {
    if (codeOf(err) === 'SQLITE_CONSTRAINT_UNIQUE' && tries < 5 && makeRoom(t, values, way, after)) continue
    if (codeOf(err) === 'SQLITE_CONSTRAINT_FOREIGNKEY' && !way.skip) throw new Redo(`${t.name} ${keyOf(t, values)} belongs to something that is not here`)
    if (!way.skip) throw err
    return console.error(`[supabase] left out ${t.name} ${keyOf(t, values)}: ${(err as Error).message}`)
  }
  for (const job of after) job()
}
function drop(t: Table, key: string) {
  if (t.name === 'settings' && isLocalSetting(key)) return
  prepare(`delete from "${t.name}" where ${byKey(t)}${t.name === 'settings' ? ' and secret = 0' : ''}`).run(partsOf(t, key))
}
const keepLost = (t: Table, raw: Wire, why: 'newer' | 'same') => {
  if (!t.quiet) prepare('insert into sync_conflicts (id, tbl, row_id, lost, why, created_at) values (?, ?, ?, ?, ?, ?)').run(crypto.randomUUID(), t.name, keyOf(t, raw), JSON.stringify(toWire(t, raw)), why, Date.now())
}

/** The same name, number or address is taken here by another record. Supabase has accepted the new one, so the one here gives way. */
function makeRoom(t: Table, values: Wire, way: Way, after: (() => void)[]): boolean {
  for (const cols of t.uniques) {
    if (cols.some(c => values[c] == null)) continue
    const other = prepare(`select * from "${t.name}" where ${cols.map(c => `"${c}" = @${c}`).join(' and ')} and not (${byKey(t)})`).get(values) as Wire | undefined
    if (!other) continue
    const key = keyOf(t, other), news = way.inbox?.get(t, key)
    // What happens to the one that gives way is a change of ours, so Supabase has to hear of it.
    resume()
    if (news && !news.row) drop(t, key)
    else if (news) {
      // It gets another name itself in a moment.
      sqlite.pragma('defer_foreign_keys = ON')
      pause()
      prepare(`update "${t.name}" set "${cols.at(-1)}" = @aside where ${byKey(t)}`).run({ ...partsOf(t, key), aside: `~${key}` })
      after.push(() => put(t, news.row!, way))
    } else if (RENAMED[t.name]) {
      const col = RENAMED[t.name], taken = prepare(`select 1 from "${t.name}" where "${col}" = ?`)
      let n = 2
      while (taken.get(`${other[col]}-${n}`)) n++
      prepare(`update "${t.name}" set "${col}" = @name where ${byKey(t)}`).run({ ...partsOf(t, key), name: `${other[col]}-${n}` })
    } else merge(t, other, keyOf(t, values), way.quiet)
    pause()
    return true
  }
  return false
}
/** Made in two places: everything that points at this one points at the other from now on. */
function merge(t: Table, loser: Wire, winner: string, quiet = false) {
  const from = keyOf(t, loser)
  sqlite.pragma('defer_foreign_keys = ON')
  for (const x of TABLES) for (const c of x.columns) {
    if (x.name === t.name && t.pk.includes(c.name)) continue
    if (x.parents.some(p => p.col === c.name) ? x.parents.some(p => p.col === c.name && p.table === t.name) : c.type === 'text' && c.name.endsWith('_id')) prepare(`update or ignore "${x.name}" set "${c.name}" = @to where "${c.name}" = @from`).run({ from, to: winner })
    // Filters, workflows and links name records inside a longer text. Safe for ids like these, which stand for nothing else.
    else if ((c.type === 'json' || c.name === 'link') && /^[\da-f]{8}-[\da-f-]{27}$/.test(from)) prepare(`update "${x.name}" set "${c.name}" = replace("${c.name}", @from, @to) where instr("${c.name}", @from)`).run({ from, to: winner })
  }
  if (!quiet || prepare('select 1 from sync_log where tbl = ? and pk = ?').get(t.name, from)) keepLost(t, loser, 'same')
  drop(t, from)
}

function apply(news: News[], way: Way, from = lastSeq()) {
  pause()
  try {
    for (const n of news) {
      const waits = prepare('select max(held_until is null) from sync_log where tbl = ? and pk = ? and seq <= ?').pluck().get(n.t.name, n.key, from) as number | null
      if (waits === 1) { if (!way.skip) throw new Redo('changed here too'); continue }
      if (waits === 0) {
        // Supabase refused what was here, and now there is a newer version.
        const own = prepare(`select * from "${n.t.name}" where ${byKey(n.t)}`).get(partsOf(n.t, n.key)) as Wire | undefined
        if (own) keepLost(n.t, own, 'newer')
        prepare('delete from sync_log where tbl = ? and pk = ?').run(n.t.name, n.key)
      }
      if (n.row) put(n.t, n.row, way)
      else {
        // What goes along with it here and is still there in Supabase has to go there too, so that is written down.
        resume()
        drop(n.t, n.key)
        prepare('delete from sync_log where tbl = ? and pk = ? and seq > ?').run(n.t.name, n.key, from)
        pause()
      }
    }
  } finally { resume() }
}
const ONE_GO = 3000
/** Puts in everything that has arrived. `done` belongs to it: both are saved, or neither. */
export async function takeIn(inbox: Inbox, done: () => void, skip = false, quiet = false) {
  const way = { inbox, skip, quiet }
  if (inbox.count() <= ONE_GO) return sqlite.transaction(() => { const from = lastSeq(); for (const news of inbox.batches()) apply(news, way, from); done() })()
  for (const news of inbox.batches()) { sqlite.transaction(() => apply(news, way))(); await breathe() }
  done()
}
/** One record that Supabase already has under the same name. */
export const takeOne = (t: Table, row: Wire) => sqlite.transaction(() => apply([{ t, key: keyOf(t, row), row }], {}))()

/**
 * Everything here makes way for what is in the inbox. One transaction, so there is never half of each. It goes without triggers and
 * checks, which makes it three times as fast, and checks once at the end.
 */
export const replaceAll = (inbox: Inbox, done: () => void) => withoutChecks(sqlite, () => sqlite.transaction(() => {
  stopWatching()
  // What only this computer knows inside a shared setting is put back, so that is read while the old one is still there.
  const settings = tableOf.get('settings')!, own = new Map<string, Wire>()
  for (const news of inbox.batches()) if (news[0].t === settings) for (const n of news) { const row = n.row && mergeSetting(n.row); if (row) own.set(n.key, row) }
  for (const t of TABLES.toReversed()) {
    if (t !== settings) { sqlite.exec(`delete from "${t.name}"`); continue }
    for (const key of prepare('select key from settings where secret = 0').pluck().all() as string[]) drop(t, key)
  }
  for (const news of inbox.batches()) for (const n of news) if (n.row) put(n.t, n.t === settings ? own.get(n.key) ?? n.row : n.row, { inbox, skip: true })
  mend()
  watchChanges()
  done()
})(), mend)
function mend() {
  for (const wrong of sqlite.pragma('foreign_key_check') as { table: string; rowid: number; fkid: number }[]) {
    const { from, on_delete } = (sqlite.pragma(`foreign_key_list("${wrong.table}")`) as { id: number; from: string; on_delete: string }[]).find(f => f.id === wrong.fkid)!
    sqlite.prepare(on_delete === 'SET NULL' ? `update "${wrong.table}" set "${from}" = null where rowid = ?` : `delete from "${wrong.table}" where rowid = ?`).run(wrong.rowid)
  }
}
