import fs from 'node:fs'
import { sqlite, withDeleted } from '../db/index.ts'
import { between, changesRecords, DATA, noRoom } from '../db/update.ts'
import { backupNow } from '../lib/backup.ts'
import { changed, onTopics } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { every } from '../lib/ticker.ts'
import { readHere } from '../services/knowledge.ts'
import { deletedElsewhere } from '../services/trash.ts'
import { DOWNLOAD_FILE, Inbox, Redo, replaceAll, takeIn, takeOne, type PageRow } from './apply.ts'
import { convert, finish, forgetAttempt, versionWith } from './convert.ts'
import { confirm, hear, isWaitedFor, mine, say, setAhead, thisComputer, type Beat } from './duty.ts'
import { syncFiles, tidyUp } from './files.ts'
import { access, inPlaceOf, link, renewKey, rereadLink, saveLink, type Lent } from './state.ts'
import { isOnline, rpc, setupSql, SupabaseError, VERSION, type About, type Trouble } from './supabase.ts'
import { byKey, keyOf, logEverything, orderOf, partsOf, shareSetting, TABLES, tableOf, topicsOf, toWire, watchChanges, type Table, type Wire } from './tables.ts'

const HOUR = 3_600_000, BYTES = 1_500_000
export const pace = { rows: 500, soon: 700, tick: 5_000, idle: 20_000 }

/** How it goes right now. Kept in memory: it says something about this moment only. */
export const live = {
  lastSyncAt: null as number | null,
  /** Stops everything until it is solved, or until the next try. old: Supabase needs newer functions. outdated: this computer needs a newer CRM. stuck: Supabase could not be brought up to date. no_room: the disk of this computer is full. */
  trouble: null as Trouble | 'old' | 'outdated' | 'stuck' | 'no_room' | null,
  /** Supabase is being brought to this version, here or by someone else. `share`: how far it is, once it is under way here. */
  update: null as { since: number; share: number | null } | null,
  /** Supabase answered that the two sides are not at the same version. */
  look: false,
  failedAt: 0,
  triedAt: 0,
  misses: 0,
  /** Records that arrived in the first download. */
  arrived: 0,
}

// ---- Sending ----

type Item = { t: Table; key: string; seq: number; at: number; row: Wire | null }
const nextUp = sqlite.prepare('select tbl, pk from sync_log where held_until is null or held_until <= ? order by seq limit ?')
const latest = sqlite.prepare('select max(seq) seq, max(at) at from sync_log where tbl = ? and pk = ?')
const due = sqlite.prepare('select 1 from sync_log where tbl = ? and pk = ? and (held_until is null or held_until <= ?)')
const settled = sqlite.prepare('delete from sync_log where tbl = ? and pk = ? and seq <= ?')
const hold = sqlite.prepare('update sync_log set held_until = ?, error = ? where tbl = ? and pk = ? and seq <= ?')
export const waiting = () => sqlite.prepare('select count(*) from (select distinct tbl, pk from sync_log where held_until is null)').pluck().get() as number
const anyWaiting = () => nextUp.get(Date.now(), 1) !== undefined

/** The next records that have to go up, in an order in which nothing comes before what it belongs to. */
function collect(): Item[] {
  const items = new Map<string, Item>()
  let size = 0
  const add = (t: Table, key: string) => {
    const id = `${t.name} ${key}`
    if (items.has(id)) return
    const { seq, at } = latest.get(t.name, key) as { seq: number | null; at: number }
    if (seq == null) return
    const raw = withDeleted(() => sqlite.prepare(`select * from "${t.name}" where ${byKey(t)}`).get(partsOf(t, key))) as Wire | undefined
    let row = raw ? toWire(t, raw) : null
    if (row && t.name === 'settings') row = shareSetting(row)
    items.set(id, { t, key, seq, at, row })
    size += row ? JSON.stringify(row).length : 0
    // One that Supabase refused stays back for now. What belongs to it is told so there, and waits as well.
    if (row) for (const p of t.parents) if (row[p.col] != null && due.get(p.table, String(row[p.col]), Date.now())) add(tableOf.get(p.table)!, String(row[p.col]))
  }
  for (const { tbl, pk } of nextUp.all(Date.now(), pace.rows) as { tbl: string; pk: string }[]) {
    const t = tableOf.get(tbl)
    if (!t) { sqlite.prepare('delete from sync_log where tbl = ?').run(tbl); continue }
    add(t, pk)
    if (size > BYTES || items.size >= pace.rows) break
  }
  const place = (i: Item) => orderOf.get(i.t.name)!
  return [...[...items.values()].filter(i => i.row).sort((a, b) => place(a) - place(b)), ...[...items.values()].filter(i => !i.row).sort((a, b) => place(b) - place(a))]
}
type Group = { t: string; rows: Wire[] }
function grouped(items: Item[], offset: number) {
  const out: Group[] = []
  for (const i of items) {
    if (out.at(-1)?.t !== i.t.name) out.push({ t: i.t.name, rows: [] })
    out.at(-1)!.rows.push({ ...(i.row ?? partsOf(i.t, i.key)), _at: i.at + offset })
  }
  return out
}

type PushReply = Gate & { same?: { t: string; pk: string; row: Wire }[]; behind: { t: string; pk: string }[]; waits: { t: string; pk: string }[]; now: number }
/** How many of the collected records to try. Gets smaller when Supabase refuses them, until the one it is about stands alone. */
let narrow = pace.rows, twins = 0
/** Sends one batch. False when there was nothing to send. */
async function push(): Promise<boolean> {
  const items = collect().slice(0, narrow)
  if (!items.length) return false
  const l = saveLink({ pushNo: link()!.pushNo + 1 })
  let reply: PushReply
  try {
    reply = await rpc<PushReply>(access()!, 'sync_push', { device: l.device, epoch: l.epoch, base: l.after, no: l.pushNo, put: grouped(items.filter(i => i.row), l.offset), drop: grouped(items.filter(i => !i.row), l.offset) })
  } catch (err) {
    if (!(err instanceof SupabaseError) || !['data', 'slow', 'failed'].includes(err.kind)) throw err
    if (items.length > 1) { narrow = Math.ceil(items.length / 2); return true }
    const [i] = items
    console.error(`[supabase] did not take ${i.t.name} ${i.key}: ${err.message}`)
    hold.run(Date.now() + HOUR, err.kind === 'slow' ? 'It is too big' : err.message, i.t.name, i.key, i.seq)
    narrow = pace.rows
    changed('supabase')
    return true
  }
  narrow = Math.min(pace.rows, narrow * 2)
  if (stopped(reply)) return false
  if (reply.same) { await settleTwins(reply.same, items); return true }
  twins = 0
  const waits = new Set(reply.waits.map(w => `${w.t} ${w.pk}`))
  sqlite.transaction(() => { for (const i of items) if (waits.has(`${i.t.name} ${wireKey(i)}`)) hold.run(Date.now() + HOUR, null, i.t.name, i.key, i.seq); else settled.run(i.t.name, i.key, i.seq) })()
  return true
}
/** Supabase writes a list with spaces after the commas, SQLite without. */
const wireKey = (i: Item) => (i.t.pk.length === 1 ? i.key : `[${(JSON.parse(i.key) as string[]).map(p => JSON.stringify(p)).join(', ')}]`)
/** The same thing was made on another computer, which was first. Usually it comes in with everything else, and then the two become one. */
async function settleTwins(same: NonNullable<PushReply['same']>, items: Item[]) {
  await pull()
  if (++twins > 2) for (const s of same) { const i = items.find(x => x.t.name === s.t && wireKey(x) === s.pk); if (i) hold.run(Date.now() + HOUR, 'There is one like this already', i.t.name, i.key, i.seq) }
  else for (const s of same) try { takeOne(tableOf.get(s.t)!, s.row); changed(...topicsOf(s.t)) } catch (err) { if (!isRedo(err)) throw err }
}

// ---- Receiving ----

type PullReply = Gate & { rows: PageRow[]; next: number; more: boolean; beat: Beat; now: number; version: number; /** How many tables are there. Not said before version 3 of the functions. */ tables?: number }
let limit = pace.rows, redos = 0
const isRedo = (err: unknown) => err instanceof Redo || (err as { code?: string }).code === 'SQLITE_CONSTRAINT_FOREIGNKEY'
/** Asks for one page and says how this computer is doing along the way. Null when the two sides do not belong together any more. */
async function page(after: number): Promise<(PullReply & { asked: number }) | null> {
  const l = link()!, asked = Date.now()
  let reply: PullReply
  try {
    reply = await rpc<PullReply>(access()!, 'sync_pull', { device: l.device, epoch: l.epoch, after, limit, all: !!l.whole, name: thisComputer(), alone: l.alone, reach: mine.reach(), say: say(!anyWaiting()) })
  } catch (err) {
    if (err instanceof SupabaseError && err.kind === 'slow' && limit > 1) { limit = Math.ceil(limit / 4); return page(after) }
    throw err
  }
  limit = Math.min(pace.rows, limit * 2)
  if (stopped(reply)) return null
  if (reply.next < after || setBack(reply.beat)) { drifted('rewound'); return null }
  if (reply.version < VERSION || (l.mine && reply.tables! < TABLES.length)) live.look = true
  const offset = Math.round(reply.now - (asked + Date.now()) / 2)
  // A second more or less says nothing. The line itself takes that long.
  if (Math.abs(offset - l.offset) > 2_000) saveLink({ offset: Math.abs(offset) > 2_000 ? offset : 0 })
  hear(reply.beat)
  return { ...reply, asked }
}
/** Supabase was set back to an earlier day, or this copy was, so neither knows what the other has. */
const setBack = (beat: Beat) => beat.pushNo > link()!.pushNo
function drifted(apart: 'replaced' | 'rewound') { saveLink({ apart, mine: false }); changed('supabase') }

/** Brings in everything others changed. False when something here has to go up first. */
async function pull(): Promise<boolean> {
  const whole = !!link()!.whole
  let after = whole ? 0 : link()!.after, inbox: Inbox | null = whole ? new Inbox() : null, asked = 0
  const topics = new Set<string>(), sources: string[] = [], deleted: string[] = [], isHere = sqlite.prepare('select 1 from trash where id = ?')
  try {
    for (;;) {
      const p = await page(after)
      if (!p) return true
      asked ||= p.asked
      if (p.rows.length) {
        inbox ??= new Inbox()
        inbox.add(p.rows, p.next, link()!.epoch)
        for (const r of p.rows) { for (const topic of topicsOf(r.t)) topics.add(topic); if (r.t === 'knowledge' && r.row) sources.push(String(r.row.id)); if (r.t === 'trash' && r.row && !isHere.get(r.row.id)) deleted.push(String(r.row.id)) }
      }
      after = p.next
      if (!p.more) break
    }
    if (inbox) {
      try { await takeIn(inbox, () => { if (whole) logAbsent(inbox!); saveLink({ after, whole: false }) }, redos > 3, whole); redos = 0 } catch (err) {
        rereadLink()
        if (!isRedo(err)) throw err
        redos++
        return false
      }
      changed(...topics)
      if (sources.length) readHere(sources)
      if (deleted.length && link()?.mine) deletedElsewhere(deleted)
    } else if (after !== link()!.after) saveLink({ after, whole: false })
    // Something that was changed here since is on its way up, but nothing from others is missing any more.
    confirm(asked)
    return true
  } finally { inbox?.close() }
}

/** The first time on a computer that takes over what is in Supabase. Nothing here changes until all of it has arrived. */
async function bringDown() {
  const l = link()!
  let inbox = new Inbox(DOWNLOAD_FILE), place = inbox.place(), done = false
  if (place && place.epoch !== l.epoch) { inbox.close(); inbox = new Inbox(DOWNLOAD_FILE); place = undefined }
  let after = place?.after ?? 0
  live.arrived = inbox.count()
  try {
    for (;;) {
      const p = await page(after)
      if (!p) return
      inbox.add(p.rows, p.next, l.epoch)
      after = p.next
      live.arrived += p.rows.length
      tell()
      if (!p.more) break
    }
    await backupNow()
    await replaceAll(inbox, () => saveLink({ after, phase: 'live', total: 0 }))
    done = true
  } catch (err) { rereadLink(); throw err } finally { if (done) inbox.close(); else inbox.rest() }
  changed(...TABLES.flatMap(t => topicsOf(t.name)), 'supabase', 'backups')
  readHere()
}

// ---- Newer versions ----

/** What the functions in Supabase say when the two sides are not at the same version. Nothing was read or written then. */
type Gate = { epoch?: string; newer?: number; older?: boolean; updating?: boolean }
function stopped(reply: Gate): boolean {
  if (reply.epoch) drifted('replaced')
  else if (reply.newer) outdated()
  else if (reply.older || reply.updating) live.look = true
  else return false
  return true
}
/** Another computer has a newer version of the CRM. This one neither syncs nor sends from here on, until it is updated too. */
function outdated() {
  Object.assign(live, { trouble: 'outdated', update: null, look: true })
  if (link()!.mine) saveLink({ mine: false })
}
async function renewFunctions(): Promise<boolean> {
  const secret = renewKey()
  if (!secret) return false
  try { await rpc(access()!, 'sync_renew', { secret, sql: setupSql(access()!.workspace) }); return true } catch (err) {
    if (!(err instanceof SupabaseError) || !['key', 'data', 'tables', 'failed'].includes(err.kind)) throw err
    console.error(`[supabase] could not renew its functions: ${err.message}`)
    return false
  }
}
/** Speaks about the work without moving a record. False when Supabase does not let this computer have a say. */
async function beat(word: ReturnType<typeof say>): Promise<boolean> {
  const l = link()!, reply = await rpc<Gate & { beat?: Beat }>(access()!, 'sync_pull', { device: l.device, epoch: l.epoch, after: l.after, limit: 1, name: thisComputer(), alone: l.alone, reach: mine.reach(), say: word })
  if (!reply.beat) { stopped(reply); return false }
  if (setBack(reply.beat)) { drifted('rewound'); return false }
  hear(reply.beat)
  return true
}
/** An update is brought by the computer that does the work, so the one that has it finishes first and nothing goes out twice. */
async function takeWork(): Promise<boolean> {
  setAhead(true)
  for (let turn = 0; turn < 2; turn++) {
    if (!await beat(say(!anyWaiting()))) return false
    if (link()!.mine) return true
    if (say(false) !== 'take') break
  }
  return false
}
/**
 * For the copy that runs online, by the computer it belongs to, while that copy stands still. At Cloudflare there is no room for a second database, and without one the
 * records in Supabase cannot be brought to a new version (convert.ts). The online copy then finds it done and takes over what came out.
 */
export const bringAlong = (other: Lent) => inPlaceOf(other, async () => {
  const look = () => rpc<About>(access()!, 'sync_about', undefined)
  let about = await look()
  if (about.epoch !== other.link.epoch) return
  if (about.version < VERSION) { if (!await renewFunctions()) throw new Error('Supabase did not take the new functions'); about = await look() }
  while (about.updating || (about.data ?? 0) < DATA) {
    if (!await (about.updating ? finish(() => {}) : convert(() => {}, false))) return
    about = await look()
  }
})
const share = (n: number) => { live.update = { ...live.update!, share: n }; tell() }
/** Before a single record moves: Supabase has the functions this version needs, and both sides are at the same version of the data. */
async function ready(): Promise<boolean> {
  const l = link()!
  if (l.data === DATA && l.functions === VERSION && !l.check && !live.look) return true
  let about = await rpc<About>(access()!, 'sync_about', undefined)
  if (about.epoch !== l.epoch) { drifted('replaced'); return false }
  if (about.version < VERSION) {
    if (!await renewFunctions()) { live.trouble = 'old'; return false }
    about = await rpc<About>(access()!, 'sync_about', undefined)
  }
  // Putting back what is missing is for the computer that does the work.
  for (let check = link()!.mine && (!!l.check || about.tables! < TABLES.length); about.data !== DATA || about.updating || check; about = await rpc<About>(access()!, 'sync_about', undefined)) {
    if ((about.data ?? 0) > DATA) { outdated(); return false }
    live.update ??= { since: Date.now(), share: null }
    // One that failed for a reason of its own would only fail again, and it costs a lot each time.
    if (live.failedAt && Date.now() - live.failedAt < HOUR) { if (live.trouble !== 'no_room') live.trouble = 'stuck'; return false }
    if (!await takeWork()) return false
    try {
      if (about.updating) { if (!await finish(share)) return false } else {
        if (!await convert(share, check)) return false
        check = false
      }
      live.failedAt = 0
    } catch (err) {
      if (err instanceof SupabaseError && !['data', 'failed'].includes(err.kind)) throw err
      console.error('[supabase] could not bring it up to date:', err)
      Object.assign(live, { failedAt: Date.now(), trouble: noRoom(err) ? 'no_room' : 'stuck' })
      // An older computer can go on as before then, instead of nobody.
      if (link()!.mine && !link()!.alone) await beat('give')
      return false
    }
  }
  settle()
  return true
}
/** Both sides are at this version now. */
function settle() {
  const l = link()!, was = l.data ?? (l.shape ? versionWith(l.shape) : DATA)
  // Half of it was sent in its old form, so it starts over. Half a download is no use either.
  if (l.phase === 'down' && was !== DATA) fs.rmSync(DOWNLOAD_FILE, { force: true })
  sqlite.transaction(() => {
    for (const t of l.resend?.tables ?? []) if (tableOf.has(t)) sqlite.exec(logTable(tableOf.get(t)!, l.resend!.at))
    // The records were converted on both sides, each on its own. What came out in Supabase counts, so everything is read once more, after what waits here has gone up.
    saveLink({ data: DATA, functions: VERSION, shape: undefined, check: undefined, resend: undefined, ...(l.phase === 'live' && changesRecords(between(was, DATA)) && { whole: true }), ...(l.phase === 'up' && was !== DATA && { total: logEverything() }) })
  })()
  Object.assign(live, { trouble: null, look: false, update: null })
  setAhead(false)
  // When somebody else finished it.
  forgetAttempt()
  tell()
}
const logTable = (t: Table, at: number) => `insert into sync_log (tbl, pk, at) select '${t.name}', ${t.pk.length === 1 ? `"${t.pk[0]}"` : `json_array(${t.pk.map(c => `"${c}"`).join(', ')})`}, ${at} from "${t.name}"${t.name === 'settings' ? ' where secret = 0' : ''}`
/** After everything was read once more: what is here and not there was made here from something that has not gone up yet. */
function logAbsent(inbox: Inbox) {
  const note = sqlite.prepare('insert into sync_log (tbl, pk, at) values (?, ?, ?)')
  for (const t of TABLES) for (const row of withDeleted(() => sqlite.prepare(`select ${t.pk.map(c => `"${c}"`).join(', ')}${t.name === 'settings' ? ', value, secret' : ''} from "${t.name}"`).all()) as Wire[]) {
    const key = keyOf(t, row), goesUp = t.name !== 'settings' || shareSetting(toWire(t, row))
    if (goesUp && !inbox.has(t, key) && (latest.get(t.name, key) as { seq: number | null }).seq === null) note.run(t.name, key, Date.now())
  }
}

// ---- Keeping it going ----

const STOPS: typeof live.trouble[] = ['paused', 'restricted', 'full', 'key', 'tables', 'hidden', 'unknown_host', 'old', 'outdated', 'stuck', 'no_room']
/** These stay on screen while it looks again. */
const LASTS: typeof live.trouble[] = ['old', 'outdated', 'stuck', 'no_room']
let told = ''
/** Open tabs only hear of it when something is different, not every five seconds. */
function tell() {
  const l = link(), now = JSON.stringify([live.trouble, live.update && Math.floor((live.update.share ?? 0) * 20), !live.update, isWaitedFor(), live.misses > 2, l?.phase, l?.apart, l?.phase === 'live' ? waiting() : 0])
  if (now !== told) { told = now; changed('supabase') }
}
/** Since this start. Going back to a backup is a new start, and one round up would be enough to make the two look alike again. */
let compared = false
async function cycle() {
  live.triedAt = Date.now()
  if (!LASTS.includes(live.trouble)) live.trouble = null
  try {
    if (!await ready()) return
    live.trouble = null
    if (link()!.phase === 'down') await bringDown()
    if (!compared && !await beat(say(!anyWaiting()))) return
    compared = true
    // Taking turns, so a long list going up never keeps out what comes in.
    for (let more = true, asked = 0; more && link() && !link()!.apart && !live.look && !live.trouble;) {
      more = await push()
      if (more && Date.now() - asked < pace.tick) continue
      asked = Date.now()
      more = !(await pull()) || more || anyWaiting()
      tell()
    }
    if (!link() || link()!.apart || live.look || live.trouble) return
    if (link()!.phase === 'up') { if (WORKSPACE) await rpc(access()!, 'sync_complete', {}); saveLink({ phase: 'live', total: 0 }) }
    live.lastSyncAt = Date.now()
    live.misses = 0
  } catch (err) {
    if (!link()) return
    if (noRoom(err)) { live.trouble = 'no_room'; rereadLink(); return console.error('[supabase] this disk is full') }
    if (!(err instanceof SupabaseError)) throw err
    // A project that was deleted has no address any more. Neither has anything else without internet.
    live.trouble = err.kind === 'unknown_host' && !await isOnline() ? 'offline' : err.kind
    live.misses++
    console.error(`[supabase] ${err.kind}: ${err.message}`)
  } finally { tell() }
  if (LASTS.includes(live.trouble) || live.look) return
  void syncFiles().catch(err => { if (!(err instanceof SupabaseError)) console.error('[supabase files]', err) })
  void tidyUp().catch(() => {})
}
let running: Promise<void> | null = null, next: Promise<void> | null = null, still = 0
/** Always a round that starts after the call. One that is running may already be past what changed. */
export function syncNow(): Promise<void> {
  if (still || duty.asleep() || !link() || !access() || link()!.apart) return running ?? Promise.resolve()
  if (!running) return (running = cycle().finally(() => { running = null }))
  return (next ??= running.catch(() => {}).then(() => { next = null; return syncNow() }))
}
/** Resolves once nothing is under way. */
export const syncIdle = async () => { while (running || next) await (next ?? running)!.catch(() => {}) }
export async function whileStill<T>(job: () => Promise<T>): Promise<T> {
  still++
  try { await syncIdle(); return await job() } finally { still-- }
}

const report = (err: unknown) => console.error('[supabase]', err)
let soon: NodeJS.Timeout | undefined
function poke() { soon ??= setTimeout(() => { soon = undefined; if (link() && !live.trouble && anyWaiting()) syncNow().catch(report) }, pace.soon).unref() }

export function startEngine(tabsOpen: () => boolean) {
  if (link()) watchChanges()
  onTopics(topics => { if (link() && topics.some(t => !['supabase', 'connections', 'dashboard', 'reports'].includes(t))) poke() })
  void every(pace.tick, 'supabase', () => {
    if (!link() || running) return
    const wait = live.trouble && STOPS.includes(live.trouble) ? 60_000 : live.misses ? Math.min(pace.tick * 2 ** (live.misses - 1), 60_000) : tabsOpen() ? 0 : pace.idle
    if (Date.now() - live.triedAt >= wait) return syncNow()
  }, { everywhere: true })()
}
export const forgetLive = () => { told = '';  Object.assign(live, { lastSyncAt: null, trouble: null, triedAt: 0, misses: 0, arrived: 0, update: null, look: false, failedAt: 0 }); narrow = limit = pace.rows; twins = redos = 0 }
export { logEverything }
