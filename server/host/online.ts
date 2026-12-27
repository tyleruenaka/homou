import { createHash, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { HostKey, OnlinePhase, OnlineState } from '../../shared/host.ts'
import { bringUpToDate, DATA, versionOf } from '../db/update.ts'
import { duty } from '../lib/duty.ts'
import { DB_FILE, ROOT } from '../lib/paths.ts'
import { aboutOf, differs, emptyOut, markOf, readPart, setKeys, sumOf, writePart, type About, type Cursor } from './pack.ts'
import { page } from './page.ts'
import { wake } from './work.ts'

/**
 * The online copy: the same server, locked until the computer that made it opens it. This is all a host starts, see types.ts.
 * Nothing of the CRM is loaded before the copy is complete and open, so an empty or half copy cannot answer, send or change anything.
 */
export type Online = {
  fetch(request: Request, env?: object): Response | Promise<Response>
  /** Finishes what is going out, as far as there is time, and closes the database. */
  stop(): Promise<void>
  /** False: it is empty, or everything went home. Then nothing has to run here. */
  needed(): boolean
}

/** What this copy knows about itself. One row in a table that belongs to the place and never goes along (pack.ts). */
type Note = {
  phase: Exclude<OnlinePhase, 'stuck'>
  since: number
  /** `last`: the checksum of the part that came last, so the same one again is no trouble. `sums`: of files that are not complete yet. */
  pack: { id: string; parts: number; last: string; sums: Record<string, string>; from: string } | null
  /** Tells whether the master key is still the one the sign-ins were locked with. */
  mark: string | null
  address: string | null
  /** Hosts it was reached under before it got another address. They lead to the one of now. */
  before?: string[]
  /** The booking page, which stays where it is. Links to it under this address lead there, also after the CRM has gone home. */
  page?: string | null
  /** Stopped only for a new version. Nothing was taken away, so it goes on by itself when nobody comes back. */
  update?: boolean
  /** When the computer that stopped it was heard from last. In here, because a host takes a program out of memory whenever it likes. */
  heard?: number
}
const EMPTY: Note = { phase: 'empty', since: 0, pack: null, mark: null, address: null }
/** What `POST take` is told first, and what it is told last. */
export type Begin = { id: string; data: number; mark: string; address: string; from: string }
export type End = { id: string; parts: number; about: About }

export const VERSION = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
/** Long enough that nobody guesses it. */
const LEAST = 40
const same = (a: string, b: string) => { const [x, y] = [a, b].map(s => createHash('sha256').update(s).digest()); return timingSafeEqual(x, y) }
/** While it is stopped, and the computer that stopped it was not heard from for this long, an owner may sign in here and let it go on. */
export const quiet = { ms: 10 * 60_000 }

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const no = (status: number, error: string, code: string) => json({ error, code }, status)
const CLOSED: Record<string, [title: string, text: string]> = {
  locked: ['This CRM is locked', 'Only the computer it belongs to can open it.'],
  moving: ['One moment', 'This CRM is being moved or updated. This page comes back by itself.'],
  given: ['This CRM is not here any more', 'It runs on the computer of its owner again.'],
  stuck: ['This CRM could not start', 'Nothing is lost. Its owner sees why on the computer it was put online from.'],
}
function closed(request: Request, why: keyof typeof CLOSED): Response {
  const [title, text] = CLOSED[why], headers = { 'cache-control': 'no-store', 'retry-after': '10', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' }
  if (new URL(request.url).pathname.startsWith('/api/')) return Response.json({ error: `${title}. ${text}`, code: 'away' }, { status: 503, headers })
  return page(title, text, { again: why === 'moving' ? 10 : undefined, headers })
}

type Crm = { fetch: (request: Request, env: object) => Response | Promise<Response>; standStill: () => Promise<void>; wayIn: (address: string) => string; /** Tells everything that shows an address. */ moveTo: (address: string) => void; page: () => string | null; /** Open pages load anew. */ tell: () => void; end: () => void }

/** `restart`: ends this program so that the host starts it anew. Needed after a new copy came in over an old one. */
export async function online({ restart }: { restart: () => void }): Promise<Online> {
  const hostKey = process.env.CRM_HOST_KEY ?? '', master = Buffer.from(process.env.CRM_MASTER_KEY ?? '', 'base64'), host = process.env.CRM_HOST as HostKey
  // No key: nobody could tell the owner's computer from a stranger, so nobody gets in.
  if (hostKey.length < LEAST) return { fetch: request => closed(request, 'locked'), stop: async () => {}, needed: () => true }

  let /** It cannot be opened at all. */ trouble: string | null = null, /** It is open, and did not start. */ failed: string | null = null, db: Database.Database | null = null, crm: Crm | null = null, note = EMPTY, loading: Promise<Crm> | null = null
  const keep = (patch: Partial<Note>) => { const next = { ...note, ...patch }; db!.prepare(`insert into host_state (key, value) values ('note', ?) on conflict (key) do update set value = excluded.value`).run(JSON.stringify(next)); return next }
  const go = (phase: Note['phase'], more: Partial<Note> = {}) => { note = keep({ phase, since: Date.now(), ...more }) }
  duty.asleep = () => note.phase !== 'working' && note.phase !== 'pausing'

  const say = (err: unknown) => { console.error('[online]', err); return err instanceof Error ? err.message : String(err) }
  try { bringUpToDate(DB_FILE) } catch (err) { trouble = say(err) }
  try {
    db = new Database(DB_FILE)
    db.exec('create table if not exists host_state (key text primary key, value text not null)')
    const kept = db.prepare(`select value from host_state where key = 'note'`).get() as { value: string } | undefined
    if (kept) note = JSON.parse(kept.value) as Note
    // It was cut off while it stopped. Nothing of it runs any more.
    if (note.phase === 'pausing') go('paused')
  } catch (err) { trouble ??= say(err) }
  let heard = Math.max(note.heard ?? 0, note.since)
  const silent = () => note.phase === 'paused' && Date.now() - heard > quiet.ms
  // Going on without it would find sign-ins that cannot be read. They stay, and so does everything else.
  if (master.length !== 32) trouble = 'The master key is missing.'
  else if (note.mark && note.mark !== markOf(master)) trouble = 'The master key is another one than the saved sign-ins were locked with.'

  async function load(): Promise<Crm> {
    // Everything that says a time in words says it in the time zone of the business. Hosts run on UTC.
    const zone = (db!.prepare(`select json_extract(value, '$.timezone') zone from settings where key = 'account'`).get() as { zone: string | null } | undefined)?.zone
    if (zone) process.env.TZ = zone
    const [{ app }, { startWork, standStill }, { stopAll }, { linkForFirst }, { sqlite }, { changed }, { setSetting }, { ownUrl }, { finishPutBack }] = await Promise.all([import('../app.ts'), import('../start.ts'), import('../lib/ticker.ts'), import('../services/logins.ts'), import('../db/index.ts'), import('../lib/bus.ts'), import('../lib/settings.ts'), import('../providers/cloud.ts'), import('../lib/backup.ts')])
    startWork()
    return { fetch: (request, env) => app.fetch(request, env), standStill, wayIn: linkForFirst, page: ownUrl, moveTo: address => { setSetting('team_address', address); changed('host', 'team', 'me', 'needs', 'calendars', 'cloud', 'google'); changed('moved') }, tell: () => changed('moved'), end: () => { stopAll(); sqlite.close(); finishPutBack() } }
  }
  /** Once, however many ask for it. One that fails is tried again by whoever asks next. */
  const start = () => (loading ??= load().then(done => (crm = done), err => { failed = say(err); loading = null; throw err }))
  if (!trouble && note.phase === 'working') await start().catch(() => {})

  const state = (): OnlineState => ({
    phase: trouble || failed ? 'stuck' : note.phase, host, version: VERSION, data: db && !trouble ? DATA : db ? versionOf(db) : null,
    pack: note.pack && { id: note.pack.id, parts: note.pack.parts }, note: trouble ?? failed, since: note.since,
  })
  const wrong = (error: string) => no(409, error, note.phase)

  /** Goes on with what is here, after it stood still. */
  async function goOn() {
    const running = !!crm
    go('working', { update: false })
    await start()
    if (running) wake()
  }
  /** The computer that wanted to bring a new version up is gone. Looked at by itself, and by everybody who asks, because a host may have put this program away meanwhile. */
  const goOnAlone = async () => { if (!trouble && note.update && silent()) { console.log('[online] nobody came back with the update, so it goes on'); await goOn().catch(say) } }
  function goOnLater() { if (note.phase === 'paused' && note.update) setTimeout(() => void goOnAlone().then(goOnLater), Math.max(1_000, heard + quiet.ms - Date.now())).unref?.() }
  goOnLater()

  /** A copy comes in: first what it is, then part by part in a row, then what has to be there. */
  async function take(request: Request, what: string): Promise<Response> {
    if (what === 'begin') {
      const b = await request.json() as Begin
      if (['taking', 'ready'].includes(note.phase) && note.pack?.id === b.id) return json(state())
      if (!['empty', 'taking', 'ready', 'given'].includes(note.phase)) return wrong('There is a CRM in here already')
      if (b.data !== DATA) return wrong(b.data > DATA ? 'This copy has an older version' : 'This copy has a newer version')
      if (b.mark !== markOf(master)) return wrong('The master key here is another one')
      const over = !!crm
      emptyOut(db!)
      go('taking', { pack: { id: b.id, parts: 0, last: '', sums: {}, from: b.from }, mark: b.mark, address: b.address })
      // What was here before is still in the memory of this program.
      if (over) setTimeout(restart, 200)
      return json(state())
    }
    const id = request.headers.get('x-pack')
    if (what === 'cancel') {
      if (!['empty', 'taking', 'ready'].includes(note.phase)) return wrong('It is open already')
      if (note.phase !== 'empty') { emptyOut(db!); go('empty', { pack: null, mark: null }) }
      return json(state())
    }
    if (note.pack?.id !== id) return wrong('This is another copy')
    if (what === 'end') {
      const { about, parts } = await request.json() as End
      if (note.phase === 'ready') return json({ ...state(), about: aboutOf(db!) })
      if (note.phase !== 'taking') return wrong('Nothing is coming in')
      setKeys(db!, about.keys)
      const mine = aboutOf(db!), other = parts === note.pack.parts ? differs(about, mine) : `${parts} parts and ${note.pack.parts}`
      if (other) { console.error(`[online] the copy is not the same: ${other}`); return no(409, `Not everything arrived. ${other}`, 'differs') }
      go('ready')
      return json({ ...state(), about: mine })
    }
    if (note.phase !== 'taking') return wrong('Nothing is coming in')
    const n = Number(what), body = Buffer.from(await request.arrayBuffer()), sum = sumOf(body), { pack } = note
    if (sum !== request.headers.get('x-sum')) return no(400, 'This part was damaged on its way', 'damaged')
    // It was in before, and only the answer got lost.
    if (n === pack.parts && sum === pack.last) return json(state())
    if (n !== pack.parts + 1) return no(409, `Part ${pack.parts + 1} comes next`, 'order')
    const sums = { ...pack.sums }
    let next = note
    writePart(db!, body, sums, () => { next = keep({ pack: { ...pack, parts: n, last: sum, sums } }) })
    note = next
    return json(state())
  }
  async function open(request: Request): Promise<Response> {
    const { id } = await request.json() as { id?: string }
    if (trouble) return no(409, trouble, 'stuck')
    if (note.phase === 'ready' && id && note.pack?.id === id) {
      // In one step with the note that says who does the work.
      note = db!.transaction(() => {
        db!.prepare(`insert into settings (key, value, secret, updated_at) values ('team_address', ?, 0, ?) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(note.address), Date.now())
        // Those were for another address.
        for (const t of ['sessions', 'sign_in_steps']) db!.exec(`delete from ${t}`)
        return keep({ phase: 'working', since: Date.now() })
      })()
    } else if (note.phase === 'paused' && !id) go('working', { update: false })
    else if (note.phase !== 'working' || (id && note.pack?.id !== id)) return wrong(note.phase === 'given' ? 'The computer has taken over already' : 'Not all of it is here')
    const running = !!crm
    failed = null
    try { await start() } catch { return no(500, failed!, 'stuck') }
    if (running) wake()
    return json(state())
  }
  async function pause(request: Request, update: boolean): Promise<Response> {
    const { give, since } = await request.json() as { give?: string; since?: number }
    if (give) {
      if (note.phase === 'given' && note.pack?.id === give) return json(state())
      // Somebody let it go on here since then, so what the computer has is old.
      if (note.phase !== 'paused' || note.since !== since) return no(409, 'It went on in the meantime', 'went_on')
      go('given', { pack: { id: give, parts: 0, last: '', sums: {}, from: note.pack?.from ?? '' } })
    } else if (note.phase === 'working') {
      note = keep({ page: crm?.page() ?? note.page, update })
      const stopped = () => { go('paused'); goOnLater() }
      if (!crm) stopped()
      else { go('pausing'); crm.tell(); void crm.standStill().catch(say).then(() => { if (note.phase === 'pausing') stopped() }) }
    } else if (!['pausing', 'paused', 'given'].includes(note.phase)) return wrong('There is nothing in here')
    // It had stopped for an update, and now it is taken home.
    else if (note.update && !update) note = keep({ update })
    return json(state())
  }
  /** The owner's own domain works now, or was taken away again. */
  async function moveTo(request: Request): Promise<Response> {
    const { address } = await request.json() as { address: string }, host = (a: string) => a.replace(/^https?:\/\//, '')
    if (note.phase !== 'working' || !crm) return wrong('It is not open')
    if (address === note.address) return json(state())
    note = keep({ address, before: [...new Set([...note.before ?? [], host(note.address!)])].filter(h => h !== host(address)) })
    crm.moveTo(address)
    return json(state())
  }
  /** The CRM has one address for everything. The parts for customers run on a page of their own, which can be there while the CRM is not. */
  function elsewhere(request: Request, url: URL): Response | null {
    const reading = request.method === 'GET' || request.method === 'HEAD', page = crm?.page() ?? note.page, to = (at: string) => new Response(null, { status: 307, headers: { location: `${at}${url.pathname}${url.search}`, 'cache-control': 'no-store' } })
    if (page && /^\/(b|m)\/./.test(url.pathname)) return to(page)
    return reading && note.address && note.before?.includes(request.headers.get('host') ?? url.host) ? to(note.address) : null
  }
  function pack(url: URL): Response {
    if (!['paused', 'given'].includes(note.phase)) return wrong('It has to stop first')
    const at = url.searchParams.get('at')
    if (!at) return json(aboutOf(db!))
    const { body, next } = readPart(db!, JSON.parse(at) as Cursor)
    return new Response(new Uint8Array(body), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-sum': sumOf(body), 'x-next': next ? JSON.stringify(next) : 'end' } })
  }
  async function hosted(request: Request, url: URL): Promise<Response> {
    if (!same(request.headers.get('authorization') ?? '', `Bearer ${hostKey}`)) return no(401, 'That is not the key of this CRM', 'locked')
    const what = `${request.method} ${url.pathname.slice('/api/host/'.length)}`
    heard = Date.now()
    if (note.phase === 'paused' && heard - (note.heard ?? 0) > quiet.ms / 10) note = keep({ heard })
    if (what === 'GET state') return json(state())
    // The database cannot even be opened.
    if (!db) return no(409, trouble!, 'stuck')
    if (what === 'POST take') return trouble ? no(409, trouble, 'stuck') : take(request, request.headers.get('x-part') ?? '')
    if (what === 'POST open') return open(request)
    if (what === 'POST pause' || what === 'POST update') return pause(request, what === 'POST update')
    if (what === 'GET pack') return pack(url)
    if (what === 'POST address') return moveTo(request)
    if (what === 'POST way-in') return note.phase === 'working' && crm ? json({ link: crm.wayIn(note.address!) }) : wrong('It is not open')
    return no(404, 'Not found', 'not_found')
  }

  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url)
      // With the key it is the owner's computer. Without one it is a page in there like any other.
      if (url.pathname.startsWith('/api/host/') && request.headers.has('authorization')) return hosted(request, url).catch(err => no(500, say(err), 'internal'))
      const away = elsewhere(request, url)
      if (away) return away
      await goOnAlone()
      if (trouble) return closed(request, note.phase === 'empty' ? 'locked' : 'stuck')
      if (note.phase === 'working') { try { await start() } catch { return closed(request, 'stuck') } return crm!.fetch(request, { ...env, door: 'team' }) }
      if (['empty', 'taking', 'ready'].includes(note.phase)) return closed(request, 'locked')
      if (note.phase === 'given') return closed(request, 'given')
      // Stopped, and the computer that stopped it has gone silent. An owner can sign in and let it go on (app.ts lets nothing else through).
      if (silent()) {
        if (request.method === 'POST' && url.pathname === '/api/host/go-on') return goOnHere(request, env)
        return (crm ?? await start()).fetch(request, { ...env, door: 'team' })
      }
      return closed(request, 'moving')
    },
    async stop() {
      if (crm) await crm.standStill().catch(say)
      // First, because a backup may take the place of the file now, and Windows holds one that is open.
      db?.close()
      crm?.end()
    },
    needed: () => !['empty', 'given'].includes(note.phase),
  }
  /** The door says whether it is an owner, and only then answers. */
  async function goOnHere(request: Request, env: object): Promise<Response> {
    const res = await (crm ?? await start()).fetch(request, { ...env, door: 'team' })
    if (res.ok && note.phase === 'paused') await goOn()
    return res
  }
}
