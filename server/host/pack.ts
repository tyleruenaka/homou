import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import type Database from 'better-sqlite3'
import { versionOf } from '../db/update.ts'
import * as shelf from './shelf.ts'

/**
 * The whole CRM as a row of parts: every table as it is, and every file. A part is about a megabyte, whatever is in it, and says where the next one begins. So a
 * copy can go on after a break, and neither side ever holds more than one part. Both sides count what they have, and only then anything is switched.
 *
 * R + gzip: lines. {"t":"contacts","c":["id",...]} opens a table, and every [rowid, ...] after it is a row of it.
 * F + length + JSON + bytes: pieces of files, one after the other. The first piece of a file says its checksum, and whoever gets the last one reads the file again and compares.
 */
export type Db = Pick<Database.Database, 'prepare' | 'exec' | 'pragma' | 'transaction'>
/** Where to go on: in a table after this row, or in a file from this byte. */
export type Cursor = { t: string; after: number } | { f: string; at: number }
export const START: Cursor = { t: '', after: 0 }
const PART = 1_000_000

/** Tells whether two master keys are the same one, without telling anything about them. */
export const markOf = (key: Uint8Array) => createHash('sha256').update('Homou').update(key).digest('hex')
export const sumOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
function sumOfFile(name: string, dir?: string) {
  const hash = createHash('sha256'), size = shelf.size(name, dir) ?? 0
  for (let at = 0; at < size; at += PART) hash.update(shelf.read(name, at, PART, dir))
  return hash.digest('hex')
}

/** Every table that belongs to the CRM. Left out: how far the migrations got, the word index, which fills itself, and what belongs to the place (host_*). */
export function tablesOf(db: Db): string[] {
  const all = db.prepare(`select name, sql from sqlite_master where type = 'table' order by name`).all() as { name: string; sql: string | null }[], words = all.filter(t => /^create virtual/i.test(t.sql ?? '')).map(t => t.name)
  return all.map(t => t.name).filter(name => !/^(sqlite_|_|host_)/.test(name) && !words.some(w => name === w || name.startsWith(`${w}_`)))
}
export const STAYS_HERE = "key glob 'bluebox*'"
const goesAlong = (table: string) => (table === 'settings' ? `not (${STAYS_HERE})` : '1')
const columnsOf = (db: Db, table: string) => db.pragma(`table_info("${table}")`) as { name: string; type: string; pk: number }[]
const files = (db: Db, from: string, limit: number) => db.prepare('select distinct path from files where path >= ? order by path limit ?').all(from, limit).map(r => (r as { path: string }).path)

/** What is in it, to be the same on both sides. */
export type About = { data: number; tables: Record<string, number>; files: number; bytes: number; /** Rows that point to something that is not there. They come along as they are. */ loose: number; /** How far counted keys got. */ keys: Record<string, number> }
export function aboutOf(db: Db, dir?: string): About {
  let count = 0, bytes = 0
  for (const name of files(db, '', -1)) { const size = shelf.size(name, dir); if (size !== null) { count++; bytes += size } }
  return {
    data: versionOf(db as Database.Database), files: count, bytes, loose: (db.pragma('foreign_key_check') as unknown[]).length,
    tables: Object.fromEntries(tablesOf(db).map(t => [t, (db.prepare(`select count(*) n from "${t}" where ${goesAlong(t)}`).get() as { n: number }).n])),
    keys: Object.fromEntries((db.prepare('select name, seq from sqlite_sequence order by name').all() as { name: string; seq: number }[]).map(k => [k.name, k.seq])),
  }
}
/** Null: the same. Otherwise where they differ, for the log. */
export function differs(a: About, b: About): string | null {
  for (const t of new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])) if (a.tables[t] !== b.tables[t]) return `${t}: ${a.tables[t] ?? 'none'} and ${b.tables[t] ?? 'none'}`
  return a.data !== b.data ? `version ${a.data} and ${b.data}` : a.files !== b.files || a.bytes !== b.bytes ? `files: ${a.files} with ${a.bytes} bytes and ${b.files} with ${b.bytes}` : a.loose !== b.loose ? `loose rows: ${a.loose} and ${b.loose}` : null
}

export type Part = { body: Buffer; /** Null: that was the last one. */ next: Cursor | null; /** Rows, and bytes of files. */ rows: number; bytes: number; /** Files that begin in it. */ files: number }
export function readPart(db: Db, at: Cursor, dir?: string): Part {
  return 't' in at ? readRows(db, at, dir) : readFiles(db, at, dir)
}
function readRows(db: Db, at: { t: string; after: number }, dir?: string): Part {
  const lines: string[] = []
  let size = 0, rows = 0, next: Cursor = { f: '', at: 0 }
  tables: for (const t of tablesOf(db).filter(name => name >= at.t)) {
    const names = columnsOf(db, t).map(c => c.name), read = db.prepare(`select rowid, ${names.map(n => `"${n}"`).join(', ')} from "${t}" where rowid > ? and ${goesAlong(t)} order by rowid limit ?`).raw()
    let after = t === at.t ? at.after : 0, opened = false
    // A few first, because one email can be as large as ten thousand tags.
    for (let many = 10; ;) {
      const got = read.all(after, many) as unknown[][]
      let fresh = 0
      for (const row of got) {
        if (size + fresh > PART && lines.length) { next = { t, after }; break tables }
        if (!opened) { lines.push(JSON.stringify({ t, c: names })); opened = true }
        if (row.some(v => Buffer.isBuffer(v))) throw new Error(`${t} holds something that is not text`)
        const line = JSON.stringify(row)
        lines.push(line); fresh += line.length; after = row[0] as number; rows++
      }
      size += fresh
      if (got.length < many) break
      many = Math.min(1_000, Math.max(1, Math.floor((PART - size) / Math.max(1, fresh / got.length))))
    }
  }
  if (!lines.length && 'f' in next) return readFiles(db, next, dir)
  return { body: Buffer.concat([Buffer.from('R'), gzipSync(lines.join('\n'))]), next, rows, bytes: 0, files: 0 }
}
type Piece = { f: string; at: number; n: number; size: number; sum?: string }
function readFiles(db: Db, from: { f: string; at: number }, dir?: string): Part {
  const pieces: Piece[] = [], bodies: Buffer[] = []
  let left = PART, next: Cursor | null = null
  for (const f of files(db, from.f, 500)) {
    const size = shelf.size(f, dir), at = f === from.f ? from.at : 0
    // Not here: it was added on another computer and never arrived, or somebody took it out of the folder.
    if (size === null) { next = { f: `${f} `, at: 0 }; continue }
    if (left <= 0 || pieces.length >= 200) { next = { f, at }; break }
    const body = shelf.read(f, at, left, dir)
    pieces.push({ f, at, n: body.length, size, ...(!at && { sum: sumOfFile(f, dir) }) })
    bodies.push(body)
    left -= body.length || 1
    if (at + body.length < size) { next = { f, at: at + body.length }; break }
    next = { f: `${f} `, at: 0 }
  }
  if (next && !files(db, next.f, 1).length) next = null
  const head = Buffer.from(JSON.stringify(pieces)), long = Buffer.alloc(4)
  long.writeUInt32BE(head.length)
  return { body: Buffer.concat([Buffer.from('F'), long, head, ...bodies]), next, rows: 0, bytes: bodies.reduce((n, b) => n + b.length, 0), files: pieces.filter(p => !p.at).length }
}

/**
 * Puts a part in. `noted` runs in the same step as the rows, so a part is in and written down, or neither. The sums of files that are still coming are
 * kept in `sums`, which the caller keeps with what it notes.
 */
export function writePart(db: Db, body: Buffer, sums: Record<string, string>, noted: (rows: number, bytes: number) => void, dir?: string) {
  if (body[0] === 70) {
    const long = body.readUInt32BE(1), pieces = JSON.parse(body.subarray(5, 5 + long).toString()) as Piece[]
    let from = 5 + long, bytes = 0
    for (const p of pieces) {
      if (p.sum) sums[p.f] = p.sum
      shelf.write(p.f, p.at, body.subarray(from, from + p.n), dir)
      from += p.n
      bytes += p.n
      if (p.at + p.n < p.size) continue
      if (shelf.size(p.f, dir) !== p.size || sumOfFile(p.f, dir) !== sums[p.f]) throw new Error(`The file ${p.f} did not arrive as it was`)
      delete sums[p.f]
    }
    return noted(0, bytes)
  }
  if (body[0] !== 82) throw new Error('That is not a part of a copy')
  // Outside the step, where it counts. Rows come table by table, so some belong to one that is still to come.
  db.pragma('foreign_keys = OFF')
  if (Number(db.pragma('foreign_keys', { simple: true })) !== 0) throw new Error('The database keeps its checks on')
  db.transaction(() => {
    let put: Database.Statement | null = null, plain = false, rows = 0
    for (const line of gunzipSync(body.subarray(1)).toString().split('\n').filter(Boolean)) {
      const said = JSON.parse(line) as { t: string; c: string[] } | unknown[]
      if (!Array.isArray(said)) {
        const key = columnsOf(db, said.t).filter(c => c.pk)
        // Its own number is the key already.
        plain = key.length === 1 && key[0].type.toUpperCase() === 'INTEGER'
        const names = [...(plain ? [] : ['rowid']), ...said.c.map(c => `"${c}"`)]
        put = db.prepare(`insert into "${said.t}" (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`)
      } else { put!.run(...(plain ? said.slice(1) : said)); rows++ }
    }
    noted(rows, 0)
  })()
}
/** Everything out, before a new copy comes in. */
export function emptyOut(db: Db, dir?: string) {
  db.pragma('foreign_keys = OFF')
  for (const name of files(db, '', -1)) shelf.remove(name, dir)
  db.transaction(() => {
    // They would write down every row that goes or comes. The start makes them again.
    for (const { name } of db.prepare(`select name from sqlite_master where type = 'trigger' and name glob 'sync_*'`).all() as { name: string }[]) db.exec(`drop trigger "${name}"`)
    for (const t of tablesOf(db)) db.exec(`delete from "${t}"`)
  })()
}
/** Counted keys go on where they were, also when the last ones are gone. */
export function setKeys(db: Db, keys: Record<string, number>) {
  for (const [name, seq] of Object.entries(keys)) if (!db.prepare('update sqlite_sequence set seq = max(seq, ?) where name = ?').run(seq, name).changes) db.prepare('insert into sqlite_sequence (name, seq) values (?, ?)').run(name, seq)
}
