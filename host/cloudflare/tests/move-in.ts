// Brings a database and its files into the object the way the owner's computer does it (server/host/move.ts), and opens it.
import './folder.ts'
import type Database from 'better-sqlite3'
import { aboutOf, markOf, readPart, START, sumOf, type Cursor } from '../../../server/host/pack.ts'
import { versionOf } from '../../../server/db/update.ts'
import { KEY, MASTER, type Running } from './start.ts'

type Answer = Awaited<ReturnType<Running['call']>>
export const hostAsk = (crm: Pick<Running, 'call'>, workspace = '') => (method: string, what: string, body?: unknown, headers: Record<string, string> = {}) => crm.call(method, `/api/host/${what}`, body, { authorization: `Bearer ${KEY}`, ...(workspace && { 'x-homou-workspace': workspace }), ...headers })
export async function moveIn(crm: Running, db: Database.Database, dir?: string, { address = crm.base, open = true, workspace = '', workspaces = undefined as string[] | undefined } = {}) {
  const ask = hostAsk(crm, workspace), id: string = crypto.randomUUID(), must = (r: Answer) => { if (r.status !== 200) throw new Error(`${r.status} ${r.text}`); return r.json }
  must(await ask('POST', 'take', { id, data: versionOf(db), mark: markOf(Buffer.from(MASTER, 'base64')), address, from: '', workspaces }, { 'x-part': 'begin' }))
  let parts = 0, bytes = 0
  for (let next: Cursor | null = START; next;) {
    const part = readPart(db, next, dir)
    must(await ask('POST', 'take', new Uint8Array(part.body), { 'x-pack': id, 'x-part': String(++parts), 'x-sum': sumOf(part.body), 'content-type': 'application/octet-stream' }))
    bytes += part.body.length
    next = part.next
  }
  must(await ask('POST', 'take', { id, parts, about: aboutOf(db, dir) }, { 'x-pack': id, 'x-part': 'end' }))
  if (open) must(await ask('POST', 'open', { id }))
  return { id, parts, bytes }
}
