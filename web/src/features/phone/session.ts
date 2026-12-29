import { TWIN, type CallRow } from '@shared/calls'
import { own } from '@/lib/place'

/**
 * One sitting of calling people one after another. The list itself are the open call tasks; this only remembers what belongs to the
 * sitting, for this window: whom to call, whom you skipped and what came out. Gone with the window, and then the open tasks say who is left.
 */
export type Sitting = {
  began: number
  /** Only these tasks, when people were chosen for it. */
  only: string[] | null
  /** Also the calls that are planned for later. */
  later: boolean
  /** Only people who agreed to texts at some point. */
  agreed: boolean
  skipped: string[]
  /** How it went, by task, and from when on they may be called again. Null: they are done, or it is not known yet. */
  done: Record<string, { result: string; again: number | null }>
}
const KEY = own('crm-calling')
export const newSitting = (more: Partial<Sitting> = {}): Sitting => ({ began: Date.now(), only: null, later: false, agreed: false, skipped: [], done: {}, ...more })
export function loadSitting(): Sitting | null { try { return { ...newSitting(), ...JSON.parse(sessionStorage.getItem(KEY)!) } } catch { return null } }
export const saveSitting = (s: Sitting | null) => { if (s) sessionStorage.setItem(KEY, JSON.stringify(s)); else sessionStorage.removeItem(KEY) }

/** Set by the click that starts it. After a reload it is not there, and then nobody is called before you say so. */
let started = false
export const begin = (more: Partial<Sitting> = {}) => { saveSitting(newSitting(more)); started = true }
export const justStarted = () => { const was = started; started = false; return was }

const today = (at: number, now: number) => new Date(at).toDateString() === new Date(now).toDateString()
/** From when on somebody can be called, or null: not in this sitting. */
function from(r: CallRow, s: Sitting, now: number): number | null {
  if (r.out || (s.agreed && !r.agreed)) return null
  const done = s.done[r.taskId]
  if (done) return done.again && today(done.again, now) ? Math.max(done.again, r.opensAt) : null
  if (r.planned && !s.later && !s.only) return today(r.planned, now) ? Math.max(r.planned, r.opensAt) : null
  return r.opensAt
}
type Queue = { ready: CallRow[]; waiting: (CallRow & { from: number })[]; skipped: CallRow[]; out: CallRow[] }
/** Who is next, who waits for their time and who is left out. `order`: the tasks as the screen shows them. */
export function queueOf(rows: CallRow[], order: string[], s: Sitting, now: number): Queue {
  const place = new Map((s.only ?? order).map((id, i) => [id, i])), q: Queue = { ready: [], waiting: [], skipped: [], out: [] }, numbers = new Set<string>()
  // What is due comes first, then what was planned for later.
  for (const r of rows.filter(r => place.has(r.taskId)).sort((a, b) => Number(!!a.planned) - Number(!!b.planned) || place.get(a.taskId)! - place.get(b.taskId)!)) {
    const at = from(r, s, now)
    if (r.out) q.out.push(r); else if (at === null) continue; else if (s.skipped.includes(r.taskId)) q.skipped.push(r)
    // Two people with one phone: it rings once.
    else if (numbers.has(r.phone!)) q.out.push({ ...r, out: TWIN }); else if (numbers.add(r.phone!) && at > now) q.waiting.push({ ...r, from: at }); else q.ready.push(r)
  }
  q.waiting.sort((a, b) => a.from - b.from)
  return q
}
