import Database from './sqlite.ts'
import { place } from './place.ts'
import * as shelf from './shelf.ts'
import { between, take } from '../../server/db/update.ts'
import { TODAYS } from '../../shared/workspaces.ts'
import { setKeys, writePart, type About } from '../../server/host/pack.ts'

/**
 * Going back to a copy (backup.ts), as the first thing after a start, before the CRM opens its data. All of it or nothing. It uses nothing that opens the data itself.
 */
export const DIR = '/app/data/backups'
export type Head = { about: About; parts: number[] }
/** Who works here and how they get in is what it is today, and so is the address. */
const TODAY = ['members', 'audit', 'member_logins', 'sessions', 'api_tokens', 'links', 'sign_in_steps', 'sign_in_tries']
/** A copy is its head in one line, and then the parts, one after the other. */
export function headOf(name: string): { head: Head; from: number } {
  const start = shelf.read(name, 0, shelf.PIECE, DIR), end = start.indexOf(10)
  return { head: JSON.parse(start.subarray(0, end).toString()) as Head, from: end + 1 }
}
const TABLE = 'create table if not exists host_restore (name text not null, hold text not null)'
/** `hold`: what the CRM writes into a copy before it takes the place of the data (server/lib/hold.ts). */
export const plan = (name: string, hold: unknown[][]) => { shelf.ask(TABLE); shelf.ask('insert into host_restore values (?, ?)', name, JSON.stringify(hold)) }

export function goBack() {
  // Left over from something that was cut off.
  for (const { name } of shelf.ask(`select name from sqlite_master where type = 'table' and name glob 'host_*'`)) if (/^host_[\da-f]{8}_/.test(name as string)) shelf.ask(`drop table "${name}"`)
  shelf.ask(TABLE)
  const [wanted] = shelf.ask('select name, hold from host_restore') as { name: string; hold: string }[]
  if (!wanted) return
  // Once. If it cannot be done, everything stays as it is.
  shelf.ask('delete from host_restore')
  const db = new Database() as unknown as import('better-sqlite3').Database, insert = (table: string, row: Record<string, unknown>, columns = Object.keys(row)) => db.prepare(`insert or replace into ${table} (${columns.map(c => `"${c}"`)}) values (${columns.map(() => '?')})`).run(...columns.map(c => row[c]))
  const names = (type: string) => shelf.ask(`select name, sql from sqlite_master where type = ? and name not glob 'sqlite_*' and name not glob 'host_*' and name not glob '_cf_*'`, type) as { name: string; sql: string }[]
  try {
    place.storage.transactionSync(() => {
      const { head, from } = headOf(wanted.name), today = TODAY.map(t => [t, shelf.ask(`select * from ${t}`)] as const), still = shelf.ask(`select * from settings where key in ('team_address', 'held_logins', 'held_logins_taken') or ${TODAYS}`)
      for (const type of ['trigger', 'view']) for (const { name } of names(type)) db.exec(`drop ${type} "${name}"`)
      // The word index first. It takes its own tables along.
      for (const { name } of names('table').sort((a, b) => Number(/virtual/i.test(b.sql)) - Number(/virtual/i.test(a.sql)))) db.exec(`drop table if exists "${name}"`)
      take(db, between(0, head.about.data))
      let at = from
      for (const size of head.parts) { writePart(db, shelf.read(wanted.name, at, size, DIR), {}, () => {}); at += size }
      setKeys(db, head.about.keys)
      for (const [key, value, now] of JSON.parse(wanted.hold) as [string, string, number][]) insert('settings', { key, value, secret: 0, updated_at: now })
      db.exec(`delete from settings where ${TODAYS}`)
      for (const row of still) insert('settings', row)
      const has = (t: string) => (db.pragma(`table_info(${t})`) as { name: string }[]).map(c => c.name)
      if (has('members').length) db.exec(`update members set status = 'left'`)
      for (const [t, rows] of today) { const known = has(t); if (!known.length) continue; if (t !== 'members' && t !== 'audit') db.exec(`delete from ${t}`); for (const row of rows) insert(t, row, known.filter(c => c in row)) }
      // As in server/lib/backup.ts: what an old copy says is not handed over any more.
      if (has('members').length) db.exec(`update members set status = 'left', leaving = null where status = 'leaving'`)
    })
  } catch (err) {
    console.error('[backup]', err)
    insert('notifications', { id: crypto.randomUUID(), title: 'Going back to the backup did not work', body: 'Everything is as it was before.', link: '/settings/data', created_at: Date.now() })
  }
}
