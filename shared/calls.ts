import type { Call, Task } from './types.ts'

/** What happens to the call task: finished, again the next working day, or on a day and time you choose. */
export type Then = 'done' | 'next_day' | 'ask'
export const THEN: Record<Then, string> = { done: 'The call is done', next_day: 'Try again the next working day', ask: 'Ask me when to call again' }
/** How a call went. `off`: not offered. `gone`: one of your own that was removed. Old calls and automations still know its name. */
export type CallResult = { id: string; name: string; then: Then; own?: true; off?: boolean; gone?: boolean }
/** Always there, in this order until you change it. */
export const RESULTS: CallResult[] = [
  { id: 'answered', name: 'Answered', then: 'done' }, { id: 'no_answer', name: 'No answer', then: 'next_day' }, { id: 'call_back', name: 'Call back', then: 'ask' }, { id: 'meeting_booked', name: 'Meeting booked', then: 'done' },
  { id: 'not_interested', name: 'Not interested', then: 'done' }, { id: 'wrong_number', name: 'Wrong number', then: 'done' }, { id: 'do_not_call', name: 'Do not call', then: 'done' },
]
/** Going through a list of calls cannot do without these. */
export const ALWAYS_ON = ['no_answer', 'do_not_call']

/** What was saved before results had ids of their own. */
const OLD_RESULTS: Record<string, string> = { Talked: 'answered', 'No answer': 'no_answer', 'Left a voicemail': 'no_answer', 'Call back later': 'call_back', 'Wrong number': 'wrong_number' }
export const resultId = (saved: string | null | undefined) => (saved ? OLD_RESULTS[saved] ?? saved : null)
export const resultName = (all: CallResult[], saved: string | null | undefined) => { const id = resultId(saved); return id && (all.find(r => r.id === id)?.name ?? saved!) }
/** In a query: `k` is the call. Answered by a machine is answered for the phone company, and not for you. */
export const MACHINE = `(k.direction = 'out' and coalesce(k.outcome, '') in ('no_answer', ${Object.entries(OLD_RESULTS).filter(([, id]) => id === 'no_answer').map(([was]) => `'${was}'`).join(', ')}))`
/** Which result it is in a query, also for what was saved before. */
export const RESULT_SQL = `case k.outcome ${Object.entries(OLD_RESULTS).map(([was, id]) => `when '${was}' then '${id}'`).join(' ')} else k.outcome end`

/** Why the second of two people with one number is left out. */
export const TWIN = 'With the same number as somebody else on the list'
/** Somebody with an open call task, and whether they can be called now. */
export type CallRow = {
  taskId: string; contactId: string | null; name: string; phone: string | null
  /** Why they are left out. */
  out?: string
  /** Planned for this moment, which is still to come. */
  planned?: number
  /** From when on it is not too early and not too late where they are. 0: it is fine now. */
  opensAt: number
  zone: string
  agreed: boolean
  practice: boolean
  /** Called or answered in some other way since the day they were due, and nobody has said yet how that went. */
  call?: Pick<Call, 'id' | 'startedAt' | 'direction'> & { /** It goes on right now, in another window. */ going: boolean }
}
/** `ready`: whom calling one by one would put on the list. `unasked`: how many who can be called never said yes to texts, whether they are in `ready` or not. */
export type CallCheck = { ready: string[]; unasked: number; wait: { count: number; first: number } | null; left: { why: string; count: number }[]; practice: number }
/** What a result did, so the screen can say it and change it. `before`: what to send to have it as it was. */
export type Resulted = Call & { tasks: Pick<Task, 'id' | 'title' | 'dueAt' | 'completedAt'>[]; before: { outcome: string | null; at?: number } }

// ---- Recordings, and what was said ----
/** What the other side hears when a call is recorded, until somebody writes something else. It stands in the script at Twilio, so no quotes. */
export const NOTICE = 'This call is being recorded.'
/** What Twilio charges a minute, on their price list of December 2026. `keeping`: for every month a recording lies there. */
export const CALL_COSTS = { recording: 'a quarter of a cent a minute', keeping: 'a twentieth of a cent a minute', transcript: '2.4 cents a minute' }
/** What became of writing a call down. `failed` null: it is being written right now. `link`: where to put it right. */
export type Writing = { failed: string | null; link?: string }

/** One turn on a call. `at`: seconds from the start. */
export type Said = { at: number; who: 'us' | 'them'; text: string }
const NAMES = { us: 'Us', them: 'Them' }, TURN = /^\[(?:(\d+):)?(\d+):(\d\d)\] (Us|Them): (.*)$/
export const clock = (sec: number) => { const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, two = (n: number) => String(n).padStart(2, '0'); return `${h ? `${h}:${two(m)}` : m}:${two(s % 60)}` }
/** How a call is kept: "[0:05] Them: Hello", one turn a line, so that people, search and AI read the same. */
export const writeSaid = (all: Said[]) => all.map(t => `[${clock(t.at)}] ${NAMES[t.who]}: ${t.text.replace(/\s+/g, ' ').trim()}`).join('\n')
/** Null: plain text, as voicemails are written out. */
export function readSaid(transcript: string): Said[] | null {
  const turns = transcript.split('\n').map(line => TURN.exec(line))
  return turns.every(t => t !== null) ? turns.map(([, h, m, s, who, text]) => ({ at: Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s), who: who === 'Us' ? 'us' : 'them', text })) : null
}

export type CallProviderName = 'twilio' | 'bluebox'
export type CallContext = { taskId?: string | null; opportunityId?: string | null; appointmentId?: string | null; goal?: string | null; place?: string | null }
export type Dialed = { phone: string; contactId: string | null; name: string | null; of?: string | null; connected: boolean; practice: boolean; from: string | null; provider: CallProviderName | null; approve?: { sid: string; url: string; note: string | null; start?: string; unlisted: boolean; live?: boolean; callId?: string | null } }

export const BLUEBOX_MODES = ['Rehearsal', 'MacContinuity'] as const
export type BlueboxMode = (typeof BLUEBOX_MODES)[number]
export type BlueboxSettings = { url: string; mode: BlueboxMode; voice: string | null }
export type BlueboxStatus = BlueboxSettings & { on: boolean; here: boolean; running: boolean; problem: string | null; voices: { id: string; name: string }[] }
export type BlueboxCall = { state: 'waiting' | 'live' | 'over' | 'gone'; since: number | null; note: string | null; call: Pick<Call, 'id' | 'status' | 'startedAt' | 'durationSec'> & { contactId: string | null } | null }
