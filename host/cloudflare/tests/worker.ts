import type { Cursor } from '../place.ts'
import online, { Crm as Real, Reader } from '../worker.ts'

/** The object the tests use: the same one, with a way to look into it and to end it. This never goes into what people get. */
type Count = { read: number; written: number; times: number }
let isolate = ''
export class Crm extends Real {
  private asked = 0
  private counts!: { all: Count; by: Map<string, Count>; wakes: number; since: number }
  protected place() {
    this.counts = { all: { read: 0, written: 0, times: 0 }, by: new Map(), wakes: 0, since: Date.now() }
    const add = (c: Count, cursor: Cursor) => { c.read += cursor.rowsRead; c.written += cursor.rowsWritten; c.times++ }
    return { ...super.place(), meter: (sql: string, cursor: Cursor) => {
      add(this.counts.all, cursor)
      const key = sql.slice(0, 2000), one = this.counts.by.get(key) ?? { read: 0, written: 0, times: 0 }
      add(one, cursor)
      this.counts.by.set(key, one)
    } }
  }
  async alarm() { this.counts.wakes++; return super.alarm() }
  async workspaces() { this.asked++; return super.workspaces() }
  async fetch(request: Request) {
    const { pathname, searchParams } = new URL(request.url), { storage } = this.ctx
    if (!pathname.startsWith('/__')) return super.fetch(request)
    if (pathname === '/__count') {
      const { all, by, wakes, since } = this.counts, out = { ...all, wakes, since, isolate: isolate ||= crypto.randomUUID(), asked: this.asked, bytes: storage.sql.databaseSize, by: [...by].map(([sql, c]) => ({ sql, ...c })).sort((a, b) => b.read - a.read).slice(0, Number(searchParams.get('top') ?? 0)) }
      if (searchParams.has('reset')) Object.assign(this.counts, { all: { read: 0, written: 0, times: 0 }, by: new Map(), wakes: 0, since: Date.now() })
      return Response.json(out)
    }
    if (pathname === '/__sql') { try { const cursor = storage.sql.exec(await request.text()), rows = cursor.toArray(); return Response.json(rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof ArrayBuffer ? `${v.byteLength} bytes` : v]))), { headers: { 'x-read': String(cursor.rowsRead) } }) } catch (err) { return new Response(String(err), { status: 400 }) } }
    if (pathname === '/__alarm') return Response.json(await storage.getAlarm())
    if (pathname === '/__lost') { await storage.deleteAlarm(); await storage.sync(); setTimeout(() => this.ctx.abort('ended by a test'), 5); return new Response('ok') }
    if (pathname === '/__end') { setTimeout(() => this.ctx.abort('ended by a test'), 5); return new Response('ok') }
    return new Response('?', { status: 404 })
  }
}
export { Reader }
export default online
