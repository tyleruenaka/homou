import { eq } from 'drizzle-orm'
import { cardLink } from '../../shared/connections.ts'
import { writeSaid, type BlueboxCall, type CallContext, type Dialed, type Said } from '../../shared/calls.ts'
import type { Call } from '../../shared/types.ts'
import { calls, db, seesAll } from '../db/index.ts'
import { changed, currentActor, openTabs, runAs } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { getSetting, removeSetting, setQuietly } from '../lib/settings.ts'
import { every } from '../lib/ticker.ts'
import { notify } from '../services/activity.ts'
import { findContact } from '../services/contacts.ts'
import { saveCall } from '../services/messages.ts'
import { blueboxContext } from './bluebox-context.ts'
import { blueboxOn, blueboxSettings, blueboxStatus, consoleOf, lookIn, saidNo, tellBluebox, type Snapshot, type Turn } from './bluebox.ts'
import { logCall } from './twilio-calls.ts'
import { isTeammate } from './twilio-sync.ts'

type Open = Pick<Dialed, 'phone' | 'contactId' | 'practice'> & { by: string | null; actor?: 'me' | 'workflow'; runId?: string; at: number; note?: string | null; unlisted?: boolean; live?: number; turns?: Turn[]; call?: Pick<Call, 'id' | 'contactId'> }
const LATE = Symbol(), OPEN = 'bluebox_calls', SID = /^call-[a-z\d-]{4,64}$/, DAY = 86_400_000, LOOK = 3_000
const NOT_YET = ['CallPrepared', 'CallArming', 'CallArmed'], ON_THE_LINE = ['CallArming', 'CallArmed', 'CallLive'], LONGEST_CALL = 45 * 60_000
export const blueboxTiming = { answer: 15_000 }
const asksFirst = ({ policy }: Snapshot, practice: boolean) => (!practice && policy.asksFirst ? 'Bluebox is set to ask before each call. Say yes to it on this computer.' : null)
const open = () => getSetting<Record<string, Open>>(OPEN) ?? {}
function keep(sid: string, call: Open | null) {
  const { [sid]: _, ...rest } = open()
  setQuietly(OPEN, { ...rest, ...(call && { [sid]: call }) })
  changed('calls')
}

export async function startInBluebox({ phone, contactId, practice }: Pick<Dialed, 'phone' | 'contactId' | 'practice'>, context?: CallContext): Promise<NonNullable<Dialed['approve']>> {
  const s = blueboxSettings(), now = await lookIn()
  if (!practice && now.policy.neverAgain.includes(phone)) throw new AppError('They told Bluebox never to call again, so it does not call this number.', { status: 409, code: 'bluebox_blocked' })
  const other = now.call.calls.find(c => c.mode !== 'Rehearsal' && ON_THE_LINE.includes(c.status))
  if (!practice && other) {
    const stuck = Date.now() - Number(other.callId.split('-')[1]) > LONGEST_CALL
    throw new AppError(stuck ? 'Bluebox still holds on to an old call. Open it and end that one.' : 'Bluebox makes one call at a time, and one is going on. Try again when it is over.', { status: 409, code: stuck ? 'bluebox_stuck' : 'bluebox_busy' })
  }
  const objective = blueboxContext({ contactId, ...context })
  const ready = await tellBluebox('prepareCall', { destination: phone, mode: s.mode, ...(objective && { objective }), ...(s.voice && { voiceId: s.voice }) })
  const known = open(), sid = ready.call.calls.findLast(c => c.destination === phone && c.status === 'CallPrepared' && !known[c.callId])?.callId
  if (!sid || !SID.test(sid)) throw new AppError('Bluebox took the call, but did not say which one it is. Look for it there.', { status: 502, code: 'bluebox' })
  const unlisted = practice ? !findContact(contactId)?.sample : !contactId && isTeammate(phone)
  const actor = currentActor()
  const entry: Open = { phone, contactId, practice, by: actor.by, ...(actor.actor === 'workflow' && { actor: 'workflow', runId: actor.runId }), at: Date.now(), note: asksFirst(ready, practice), unlisted }
  keep(sid, entry)
  const given = tellBluebox('approveAndDial', { callId: sid }).then(found => { const o = open()[sid]; return o && follow(sid, o, found, true) }, async err => {
    if (!saidNo(err)) return
    await tellBluebox('killCall', { callId: sid }).catch(() => {})
    keep(sid, null)
    throw err
  })
  if (await Promise.race([given, new Promise(done => { setTimeout(done, blueboxTiming.answer, LATE).unref() })]) === LATE)
    given.catch((err: Error) => runAs({ ...actor, eyes: null, looks: false }, () => notify(`Bluebox did not call ${findContact(contactId)?.name ?? formatPhone(phone)}`, { body: err.message, link: contactId ? `/contacts/${contactId}` : cardLink('bluebox') })))
  const current = open()[sid], saved = current?.call ?? db.select({ id: calls.id }).from(calls).where(eq(calls.providerSid, sid)).get()
  return { sid, url: consoleOf(s), note: current?.note ?? null, unlisted, live: !!current?.live, callId: saved?.id ?? null }
}

export function callInBluebox(sid: string): BlueboxCall {
  const o = open()[sid], call = db.select().from(calls).where(eq(calls.providerSid, sid)).get()
  return {
    state: o ? (o.live ? 'live' : 'waiting') : call ? 'over' : 'gone', since: o?.live ?? null, note: (!o?.live && o?.note) || null,
    call: call ? { id: call.id, status: call.status, startedAt: call.startedAt, durationSec: call.durationSec, contactId: seesAll([call.contactId]) ? call.contactId : null } : null,
  }
}
export async function takeBackFromBluebox(sid: string) {
  const o = open()[sid]
  if (!o || o.by !== currentActor().by) throw notFound('Call')
  const all = (await lookIn()).call.calls, there = all.find(c => c.callId === sid)
  if (there?.status === 'CallLive') throw new AppError('This call is going on already. Hang up in Bluebox.', { status: 409, code: 'over' })
  if (there ? !NOT_YET.includes(there.status) : o.live) return
  if (there) await tellBluebox('killCall', { callId: sid })
  keep(sid, null)
}

const asCaller = <T>(o: Open, fn: () => T) => runAs({ actor: o.actor ?? 'me', ...(o.runId && { runId: o.runId }), depth: 0, by: o.by, eyes: null, looks: false }, fn)
const logged = (sid: string, o: Open) => o.call ?? asCaller(o, () => { const { id, contactId } = logCall({ phone: o.phone, contactId: o.contactId, direction: 'out', sid, line: null, answered: true, practice: o.practice }); return { id, contactId } })
function finish(sid: string, o: Open, justLooked: boolean, heard = o.turns ?? [], failed = false) {
  const now = Date.now(), turns = heard.map(t => ({ ...t, at: Date.parse(t.timestamp) || now })), began = Math.min(o.live ?? now, turns[0]?.at ?? now), ended = Math.max(justLooked ? now : began, turns.at(-1)?.at ?? began)
  const said = turns.filter(t => t.speaker !== 'TurnSystem' && t.text.trim()).map((t): Said => ({ at: Math.max(0, Math.round((t.at - began) / 1000)), who: t.speaker === 'TurnAgent' ? 'us' : 'them', text: t.text }))
  const row = logged(sid, o), status = failed ? 'failed' : said.some(t => t.who === 'them') ? 'completed' : 'no_answer'
  asCaller(o, () => saveCall({
    ...row, direction: 'out', status, startedAt: began, durationSec: status === 'completed' ? Math.round((ended - began) / 1000) : 0,
    ...(said.length && { transcript: writeSaid(said) }),
  }))
  keep(sid, null)
}
const giveUp = (sid: string, o: Open, justLooked: boolean) => (o.call ? finish(sid, o, justLooked) : keep(sid, null))

async function follow(sid: string, o: Open, found: Snapshot, justLooked: boolean) {
  const there = found.call.calls.find(c => c.callId === sid)
  if (there ? NOT_YET.includes(there.status) : !o.live) {
    const note = asksFirst(found, o.practice)
    return note === o.note ? undefined : keep(sid, { ...o, note })
  }
  const heard = found.metadata.transcripts[sid] ?? o.turns ?? []
  if (there?.status === 'CallLive') {
    if (!o.live || (!o.unlisted && heard.length > (o.turns?.length ?? 0))) keep(sid, { ...o, live: o.live ?? Date.now(), ...(!o.unlisted && { turns: heard, call: logged(sid, o) }) })
    return
  }
  const failed = there?.status === 'CallFailed', nobodyWasCalled = !o.live && !there?.turnCount && !failed && there?.status !== 'CallCompleted'
  if (o.unlisted || nobodyWasCalled) return keep(sid, null)
  finish(sid, o, justLooked, heard, failed)
}

let looked = 0
const lookedJustNow = () => Date.now() - looked < 5 * LOOK
export async function lookAfterBluebox() {
  if (!Object.keys(open()).length || !blueboxOn()) return
  const found = await lookIn().catch(() => null), justLooked = lookedJustNow()
  if (found) looked = Date.now()
  for (const [sid, o] of Object.entries(open())) {
    if (found) await follow(sid, o, found, justLooked).catch(err => console.error('[calls in Bluebox]', err))
    if (open()[sid] && Date.now() - o.at > DAY) giveUp(sid, open()[sid], false)
  }
}
export function disconnectBluebox() {
  for (const [sid, o] of Object.entries(open())) giveUp(sid, o, lookedJustNow())
  removeSetting(OPEN)
  removeSetting('bluebox')
}

export function startBluebox() {
  if (process.env.CRM_HOST) return
  every(LOOK, 'calls in Bluebox', lookAfterBluebox, { everywhere: true })
  every(30_000, 'Bluebox', () => (blueboxOn() && openTabs() ? blueboxStatus() : undefined), { everywhere: true })
}
