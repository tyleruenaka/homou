import type { Call as VoiceCall } from '@twilio/voice-sdk'
import { useQuery } from '@tanstack/react-query'
import { createContext, use, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { BlueboxCall, CallResult, Dialed, Resulted } from '@shared/calls'
import type { Call } from '@shared/types'
import type { HandoverView } from '@shared/views'
import { showAlert, somebodyLooks } from '@/features/command/alerts'
import { api, qs, showError, type ApiError } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { at, FROM_HERE } from '@/lib/place'
import { BLUEBOX, queryClient, useConnections, useMe } from '@/lib/queries'
import { NoLineDialog } from './no-line-dialog'
import { PhoneWindow } from './phone-window'
import { useRingtone } from './ringtone'
import { checkMicrophone, explain, useLine } from './use-line'

/** `from`: one of your numbers. Left out, it is the one they know, or else the default. */
export type DialTarget = { phone: string; contactId?: string | null; name?: string | null; from?: string; provider?: Dialed['provider']; /** The call task this is for. */ taskId?: string; opportunityId?: string | null; appointmentId?: string | null; goal?: string | null; place?: string | null; /** Part of going through a list, which has stricter rules: not at night, and nobody twice. */ list?: true; /** They were called today already. */ again?: boolean; /** Says it where the call was started, instead of in a message. */ onRefused?: (err: Error) => void }
/** One call from start to finish, including the card after it. `log` is a call made on another phone that is not saved yet. */
export type Live = {
  id: string
  phase: 'incoming' | 'connecting' | 'ringing' | 'active' | 'failed' | 'ended' | 'log'
  direction: 'in' | 'out'
  phone: string; contactId: string | null; name: string | null
  /** The teammate whose contact it is. Without a contact and a name it is one you do not see. */
  of?: string | null
  /** That teammate is asked first, and it does not ring here yet. */
  waits?: boolean
  /** A teammate's own phone, so nothing is kept of it. */
  unlisted?: boolean
  /** Which of your numbers it is on. */
  line?: string
  /** The id of the call at Twilio, the same for everybody who has it on the line. */
  sid?: string
  /**
   * It is handed over. You did: `asking`, you talk with them first while the customer hears music, `given`, it is theirs, `back`, you are getting it back. Somebody else did: `asked`, they
   * talk with you first, `got`, it is yours. `who`: the other one, a teammate or a number.
   */
  hand?: { how: 'asking' | 'given' | 'back' | 'asked' | 'got'; who: Whom; talking?: boolean }
  callId?: string; answeredAt?: number; endedAt?: number
  muted?: boolean; problem?: string; notice?: string
  /** The id of a result, and what became of the call task. */
  outcome?: string; did?: Resulted['tasks']
  notes?: string
  /** Made on another phone and written down here. */
  manual?: boolean
  /** Nobody is called. */
  practice?: boolean
  provider?: Dialed['provider']
  approve?: Dialed['approve']
  taskId?: string
}
export type Whom = { memberId?: string; phone?: string }
export type PhoneControls = { /** Gives the call to somebody else, after talking with them first (`ask`) or right away. */ handOver: (to: Whom, ask: boolean) => Promise<void>; giveNow: () => Promise<void>; takeBack: () => Promise<void>; answer: () => void; hangUp: () => void; mute: () => void; press: (digit: string) => void; retry: () => void; patch: (id: string, next: Partial<Live>) => void; close: () => void; /** Saves how it went, or takes it back. Null when that did not work. */ result: (r: CallResult | null, at?: number) => Promise<Resulted | null>; keepNotes: (live: Live, onContact: boolean) => void }
/** How long the contact's own teammate is asked first. */
const FIRST = 8_000
/** One window at a time is on the phone. The server knows them by this. */
export const TAB = crypto.randomUUID()
let lane: Promise<unknown> = Promise.resolve()
/** Says whether this window is on the phone, one after the other, so the last word is the right one. */
const holdLine = (on: boolean) => { lane = lane.then(() => fetch(at('/api/phone/line'), { method: 'POST', headers: { ...FROM_HERE, 'content-type': 'application/json' }, body: JSON.stringify({ tab: TAB, on }), keepalive: true }).catch(() => {})) }

/** `over`: calls that ended in this tab, by their id at Twilio, until Twilio says how. */
type Phone = { call: (target: DialTarget) => void; /** Closes it when it is open. */ openDialer: () => void; dialing: boolean; over: Record<string, { answered: boolean; sec: number }>; live: Live | null; controls: PhoneControls | null; /** While a list of calls is gone through, its calls show there and not in the small window. */ dock: (on: boolean) => void }
const PhoneContext = createContext<Phone>({ call: () => {}, openDialer: () => {}, dialing: false, over: {}, live: null, controls: null, dock: () => {} })
/** const { call } = usePhone(); call({ phone: contact.phone, contactId: contact.id, name: contact.name }) */
export const usePhone = () => use(PhoneContext)
const ON_THE_LINE = ['incoming', 'connecting', 'ringing', 'active']
export const useOnCall = () => ON_THE_LINE.includes(usePhone().live?.phase ?? '')

const NOTICES: Record<string, string> = { 'constant-audio-input-level': 'They may not hear you. Check your microphone.', 'high-rtt': 'Your connection is slow, so there may be a delay.', 'high-packet-loss': 'Your connection is weak, so the sound may break up.', 'high-packets-lost-fraction': 'Your connection is weak, so the sound may break up.', 'low-mos': 'Your connection is weak, so the sound may break up.' }

/** Lives above every page, so a call keeps going while you move around. */
export function PhoneProvider({ children }: { children: ReactNode }) {
  const me = useMe(), connected = !!useConnections().data?.phone.connected, { data: bluebox } = useQuery(BLUEBOX), hasBluebox = !!bluebox?.on && bluebox.here, may = me?.rights.calls !== false && !me?.lookingAs, tone = useRingtone()
  const [live, render] = useState<Live | null>(null)
  const current = useRef<Live | null>(null)
  const voice = useRef<VoiceCall | null>(null)
  const alert = useRef<Notification | null>(null)
  const hush = () => { alert.current?.close(); tone.stop() }
  const dialing = useRef(false)
  /** The call you ended yourself. */
  const hungUp = useRef<string>(undefined)
  const [dialer, setDialer] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [noLine, setNoLine] = useState<DialTarget | null>(null)
  const [ended, setEnded] = useState<Record<string, { answered: boolean; sec: number }>>({})
  const set = (next: Live | null) => { current.current = next; render(next) }
  const patch = (id: string, next: Partial<Live>) => { if (current.current?.id === id) set({ ...current.current, ...next }) }
  const show = (next: Live) => { set(next); setDialer(false); setCollapsed(false) }
  const [docked, dock] = useState(false)
  /** The saved call behind each one on screen. It is on its way for a moment, and what was picked or typed meanwhile waits for it. */
  const saved = useRef(new Map<string, Promise<Call | null>>())
  const pretend = useRef<ReturnType<typeof setTimeout>>(undefined)
  const busy = () => ON_THE_LINE.includes(current.current?.phase ?? '')
  /** The half that is left behind while a call is handed over. That it ends means nothing. */
  const leaving = useRef<VoiceCall | null>(null)

  /** What the half on this computer says about itself, whoever is at the other end. */
  const listen = (call: VoiceCall, id: string) => {
    call.on('mute', (muted: boolean) => patch(id, { muted }))
    call.on('warning', (name: string) => { if (NOTICES[name]) patch(id, { notice: NOTICES[name] }) })
    call.on('warning-cleared', (name: string) => { if (current.current?.notice === NOTICES[name]) patch(id, { notice: undefined }) })
  }
  const tell = (id: string, about: { phone: string; contactId: string | null; direction: 'in' | 'out'; sid: string; line?: string; answered: boolean }) => {
    saved.current.set(id, api.post<Call | null>('/phone/calls', about).then(c => {
      // Whoever had the call may have written something down.
      patch(id, c ? { callId: c.id, contactId: c.contactId, ...(c.notes && !current.current?.notes && { notes: c.notes }) } : { unlisted: true })
      return c
    }, err => { showError(err); return null }))
  }
  const follow = (call: VoiceCall, { id, phone, contactId, direction, line, answeredAt }: Live) => {
    voice.current = call
    let since = 0
    const began = Date.now()
    // A call that comes in brings the id of the whole of it along.
    const sidOf = () => call.customParameters.get('callSid') || (direction === 'out' ? call.parameters.CallSid : undefined)
    const log = (answered: boolean) => {
      const sid = sidOf()
      if (!sid) return
      patch(id, { sid })
      // Asked first, they do not have the customer yet.
      if (current.current?.hand?.how !== 'asked') tell(id, { phone, contactId, direction, sid, line, answered })
    }
    const over = () => {
      hush()
      if (leaving.current === call) return
      const l = current.current, sid = sidOf()
      if (sid) setEnded(all => ({ ...all, [sid]: { answered: !!since, sec: since && Math.round((Date.now() - since) / 1000) } }))
      if (l?.id !== id) return
      voice.current = null
      // They only wanted to know something, or kept the call.
      if (l.phase === 'incoming' || l.hand?.how === 'asked') set(null)
      else if (l.phase === 'connecting' && !l.hand) set(l.problem || hungUp.current !== id ? { ...l, phase: 'failed', problem: l.problem ?? explain({}) } : null)
      else patch(id, { phase: 'ended', endedAt: Date.now(), notice: undefined })
      if (direction === 'out' && !l.hand && phone.startsWith('+1') && !since && hungUp.current !== id && Date.now() - began < 8000) void api.get<{ why: string | null }>('/phone/blocked').then(({ why }) => { if (why && !current.current?.outcome) patch(id, { phase: 'failed', problem: why }) }, () => {})
      // Twilio needs a moment to write down how the call ended.
      setTimeout(() => { void api.post('/phone/sync').catch(() => {}) }, 3000)
    }
    call.on('ringing', () => { patch(id, { phase: 'ringing' }); log(false) })
    call.on('accept', () => { since = Date.now(); hush(); patch(id, { phase: 'active', answeredAt: answeredAt ?? Date.now(), problem: undefined, waits: false, ...(current.current?.hand?.how === 'back' && { hand: undefined }) }); log(true) })
    listen(call, id)
    call.on('error', (err: { code?: number }) => patch(id, { problem: explain(err) }))
    for (const event of ['disconnect', 'cancel', 'reject']) call.on(event, over)
  }

  // ---- Handing a call over ----
  /** Until Twilio has ended this half. It does that by itself, and hanging up too early could take the customer along. */
  const left = (call: VoiceCall) => new Promise<void>(resolve => {
    if (call.status() === 'closed') return resolve()
    const late = setTimeout(() => call.disconnect(), 5_000)
    call.once('disconnect', () => { clearTimeout(late); resolve() })
  })
  /** Rings here again, and is picked up by itself, because you are waiting for it. */
  const comeBack = async (id: string, who?: Whom) => {
    const l = current.current, over = () => patch(id, { phase: 'ended', endedAt: Date.now(), hand: undefined })
    if (l?.id !== id || !l.sid) return
    voice.current = null
    // They hung up already.
    if (queryClient.getQueryData(['handover', l.sid]) === null) return over()
    const to = who ?? l.hand?.who ?? {}
    patch(id, { phase: 'connecting', hand: { how: 'back', who: to }, muted: false })
    try { await api.post('/phone/handover/back', { sid: l.sid }) } catch (err) {
      const { code } = err as ApiError
      if (code === 'over') return over()
      showError(err)
      // Somebody has them, or it goes on ringing there.
      if ((code === 'taken' || l.hand?.how === 'given') && current.current?.phase === 'connecting') patch(id, { phase: 'ended', endedAt: l.endedAt ?? Date.now(), hand: { how: 'given', who: to } })
    }
  }
  /** Until the CRM knows which call the talk is. Before that it cannot give the customer to whoever is on it. */
  const told = useRef<Promise<void>>(undefined)
  const tellTalk = async (sid: string, talk: VoiceCall) => {
    while (talk.status() !== 'closed') {
      try { return void await api.post('/phone/handover/talk', { sid, talk: talk.parameters.CallSid }) } catch (err) { if ((err as ApiError).code === 'over') return }
      await new Promise(resolve => setTimeout(resolve, 1_500))
    }
  }
  const handOver = async (who: Whom, ask: boolean) => {
    const l = current.current, call = voice.current
    if (!l?.sid || !call || l.phase !== 'active' || leaving.current === call) return
    leaving.current = call
    let connect: Record<string, string> | undefined
    try {
      // Afterwards the call may be out of your sight.
      if (l.notes?.trim()) await saveNotes(l, true)
      connect = (await api.post<{ connect?: Record<string, string> }>('/phone/handover', { sid: l.sid, to: who, ask })).connect
    } catch (err) {
      leaving.current = null
      showError(err)
      if (call.status() !== 'closed') return
      if ((err as ApiError).code === 'over') patch(l.id, { phase: 'ended', endedAt: Date.now() }); else void comeBack(l.id, who)
      return
    }
    if (!connect) { voice.current = null; patch(l.id, { phase: 'ended', endedAt: Date.now(), hand: { how: 'given', who }, notice: undefined }); return void left(call) }
    patch(l.id, { hand: { how: 'asking', who }, muted: false, notice: undefined })
    await left(call)
    try {
      const device = await line.open.current?.(), talk = await device?.connect({ params: connect })
      if (!talk) throw new Error('The phone line is not there')
      voice.current = talk
      listen(talk, l.id)
      told.current = undefined
      const say = () => { if (talk.parameters.CallSid) told.current ??= tellTalk(l.sid!, talk) }
      talk.on('ringing', say)
      talk.on('accept', () => { say(); patch(l.id, { hand: { how: 'asking', who, talking: true } }) })
      for (const event of ['disconnect', 'cancel', 'reject']) talk.on(event, () => { if (leaving.current !== talk) void comeBack(l.id) })
    } catch { void comeBack(l.id) }
  }
  /** They talked, and now the other one gets the customer. */
  const giveNow = async () => {
    const l = current.current, talk = voice.current
    if (!l?.sid || !talk || leaving.current === talk) return
    leaving.current = talk
    try {
      await Promise.race([told.current, new Promise(resolve => setTimeout(resolve, 5_000))])
      await api.post('/phone/handover/now', { sid: l.sid })
      voice.current = null
      patch(l.id, { phase: 'ended', endedAt: Date.now(), hand: { how: 'given', who: l.hand!.who }, notice: undefined })
      void left(talk)
    } catch (err) { leaving.current = null; showError(err); if (talk.status() === 'closed') void comeBack(l.id) }
  }
  const takeBack = async () => {
    const l = current.current, talk = voice.current
    if (!l) return
    if (talk) { leaving.current = talk; talk.disconnect(); await left(talk) }
    await comeBack(l.id)
  }

  const line = useLine(connected && !!me && may, !!me && !me.alone, call => {
    const kind = call.customParameters.get('kind'), sid = call.customParameters.get('callSid'), l = current.current, same = !!sid && l?.sid === sid ? l : null
    if (kind === 'back' && same && (same.hand?.how === 'asking' || same.hand?.how === 'back')) {
      // They waited as long as anybody may, while you still talk.
      if (voice.current) { leaving.current = voice.current; voice.current.disconnect() }
      patch(same.id, { hand: { how: 'back', who: same.hand.who } })
      follow(call, same)
      return call.accept()
    }
    if (busy()) return call.ignore()
    const next: Live = { id: crypto.randomUUID(), phase: 'incoming', direction: 'in', phone: call.customParameters.get('from') || call.parameters.From || '', contactId: null, name: null, line: call.customParameters.get('line') || undefined, ...(kind && { sid, hand: { how: kind === 'ask' ? 'asked' : kind === 'give' ? 'got' : 'back', who: {} } }),
      // It was yours a moment ago. Whoever had it since may have written something down as well, and that comes with the call.
      ...(same && { direction: same.direction, contactId: same.contactId, name: same.name, of: same.of, ...(kind === 'back' && { notes: same.notes }), callId: same.callId, taskId: same.taskId, answeredAt: same.answeredAt }) }
    show(next)
    follow(call, next)
    if (kind) void api.get<HandoverView | null>(`/phone/handover${qs({ sid })}`).then(h => { if (h && current.current?.id === next.id) patch(next.id, { hand: { ...current.current.hand!, who: kind === 'back' ? h.to : { memberId: h.from } } }) }, () => {})
    void api.get<{ contactId: string | null; name: string | null; of?: string | null; first?: boolean } | null>(`/phone/caller${qs({ phone: next.phone, line: next.line })}`).catch(() => null).then(async who => {
      const waits = who?.first === false && !kind
      if (who) patch(next.id, { contactId: who.contactId, name: who.name, of: who.of, waits })
      if (waits) { await new Promise(resolve => setTimeout(resolve, FIRST)); patch(next.id, { waits: false }) }
      if (current.current?.id !== next.id || current.current.phase !== 'incoming') return
      // Alone, the line rings by itself.
      if (me && !me.alone) tone.start()
      if (await somebodyLooks() || current.current?.id !== next.id || current.current.phase !== 'incoming') return
      alert.current = showAlert(`${who?.name ?? phoneName(next.phone)} ${kind === 'ask' ? 'waits, and a teammate asks you' : kind === 'give' ? 'is handed over to you' : kind ? 'is back' : 'is calling'}`, { tag: 'crm-call', requireInteraction: true })
    })
  })

  const dial = async (target: DialTarget) => {
    if (busy()) { setCollapsed(false); toast('You are already on a call'); return }
    if (dialing.current) return
    dialing.current = true
    const choose = !target.list && !target.provider && !target.from && await queryClient.ensureQueryData(BLUEBOX).then(b => b.on && b.here, () => false)
    const context = target.taskId || target.opportunityId || target.appointmentId || target.goal || target.place
      ? { taskId: target.taskId, opportunityId: target.opportunityId, appointmentId: target.appointmentId, goal: target.goal, place: target.place }
      : undefined
    let to: Dialed
    try { to = await api.post<Dialed>('/phone/dial', { phone: target.phone, contactId: target.contactId, from: target.from, taskId: target.list && target.taskId, again: target.again, ...(choose ? { provider: 'bluebox', check: true } : { provider: target.provider, tab: TAB, ...(context && { context }) }) }) } catch (err) {
      if (target.onRefused) target.onRefused(err as Error)
      else if (dialer) setRefused((err as Error).message)
      else showError(err)
      return
    } finally { dialing.current = false }
    const name = to.name ?? target.name ?? null
    if (choose || (!to.connected && !to.practice)) { set(null); setDialer(false); return setNoLine({ ...target, phone: to.phone, contactId: to.contactId, name }) }
    if (busy()) return holdLine(false)
    const liveNow = !!to.approve?.live
    const next: Live = { id: crypto.randomUUID(), phase: liveNow ? 'active' : 'connecting', direction: 'out', phone: to.phone, contactId: to.contactId, name, of: to.of, line: to.from ?? undefined, taskId: target.taskId, practice: to.practice || undefined, provider: to.provider, ...(liveNow && { answeredAt: Date.now() }), ...(to.approve && { sid: to.approve.sid, unlisted: to.approve.unlisted, approve: to.approve, ...(to.approve.callId && { callId: to.approve.callId }) }) }
    show(next)
    if (to.approve) return
    if (to.practice) {
      // It rings a moment and somebody picks up, so everything after that can be tried out.
      patch(next.id, { phase: 'ringing' })
      pretend.current = setTimeout(() => patch(next.id, { phase: 'active', answeredAt: Date.now() }), 2500)
      return
    }
    const waiting = () => current.current?.id === next.id
    try {
      await checkMicrophone()
      const device = await line.open.current?.()
      if (!device || !waiting()) return
      const call = await device.connect({ params: { To: to.phone, ...(to.from && { CallFrom: to.from }) } })
      if (waiting()) follow(call, next)
      else call.disconnect()
    } catch (err) { holdLine(false); patch(next.id, { phase: 'failed', problem: err instanceof Error && !('code' in err) ? err.message : explain(err as { code?: number }) }) }
  }

  const takeBackCall = (l: Live) => { set(null); void api.del(`/phone/bluebox/calls/${l.sid}`).catch(showError) }
  const saveNotes = async (l: Live, onContact: boolean) => { const id = l.callId ?? (await saved.current.get(l.id))?.id; if (id) await api.patch(`/phone/calls/${id}`, { notes: l.notes, onContact }) }
  const controls: PhoneControls = {
    patch, handOver, giveNow, takeBack,
    answer: () => {
      const id = live?.id, call = voice.current
      tone.stop()
      if (id && call) checkMicrophone().then(() => call.accept(), (err: Error) => patch(id, { problem: err.message }))
    },
    hangUp: () => {
      const call = voice.current, l = current.current
      // Clicked twice: it is over already, and the card asks how it went.
      if (!busy()) return
      if (l?.approve) return l.phase === 'active' ? void toast('Hang up in Bluebox') : takeBackCall(l)
      hungUp.current = l?.id
      if (l?.practice) {
        clearTimeout(pretend.current)
        saved.current.set(l.id, api.post<Call | null>('/phone/calls', { phone: l.phone, contactId: l.contactId, direction: 'out', practice: true, answered: l.phase === 'active' }).then(c => { patch(l.id, c ? { callId: c.id } : { unlisted: true }); return c }, err => { showError(err); return null }))
        return patch(l.id, { phase: 'ended', endedAt: Date.now() })
      }
      if (!call) set(null)
      else if (current.current?.phase === 'incoming') call.reject()
      else call.disconnect()
    },
    mute: () => { const l = current.current; if (l?.practice) patch(l.id, { muted: !l.muted }); else voice.current?.mute(!voice.current.isMuted()) },
    press: digit => voice.current?.sendDigits(digit),
    retry: () => { if (live) void dial({ ...live, from: live.line, again: true }) },
    close: () => { set(null); setDialer(false) },
    result: async (r, when) => {
      const l = current.current
      if (!l) return null
      patch(l.id, { outcome: r?.id, did: undefined })
      try {
        const id = l.callId ?? (await saved.current.get(l.id))?.id, said = { outcome: r?.id ?? null, taskId: l.taskId, at: when }
        const done = id ? await api.patch<Resulted>(`/phone/calls/${id}`, said) : await api.post<Resulted>('/phone/calls', { ...said, outcome: r?.id, phone: l.phone, contactId: l.contactId, direction: l.direction, notes: l.notes?.trim() || undefined })
        saved.current.set(l.id, Promise.resolve(done))
        patch(l.id, { callId: done.id, contactId: done.contactId, did: done.tasks, phase: 'ended' })
        return done
      } catch (err) { showError(err); patch(l.id, { outcome: l.outcome, did: l.did }); return null }
    },
    keepNotes: (l, onContact) => { void saveNotes(l, onContact).catch(showError) },
  }
  const elsewhere = useQuery({ queryKey: ['calls', 'bluebox', live?.sid], queryFn: () => api.get<BlueboxCall>(`/phone/bluebox/calls/${live?.sid}`), enabled: !!live?.approve && busy() }).data
  const followElsewhere = useEffectEvent(({ state, since, note, call }: BlueboxCall) => {
    const l = current.current, kept = call && { callId: call.id, contactId: call.contactId }
    if (!l?.approve || !busy()) return
    if (state === 'waiting') patch(l.id, { approve: { ...l.approve, note } })
    else if (state === 'live') patch(l.id, { phase: 'active', answeredAt: since ?? Date.now(), ...kept })
    else if (state === 'over' && call?.status === 'failed') patch(l.id, { phase: 'failed', problem: 'Bluebox could not put the call through. Look there for the reason.', ...kept })
    else if (state === 'over' && call) patch(l.id, { phase: 'ended', answeredAt: call.status === 'completed' ? call.startedAt : undefined, endedAt: call.startedAt + call.durationSec * 1000, ...kept })
    else if (state === 'gone' && l.phase === 'active') patch(l.id, { phase: 'ended', endedAt: Date.now(), unlisted: true })
    else if (state === 'gone') { set(null); toast(l.unlisted ? 'That call is over' : 'That call was taken back in Bluebox') }
  })
  useEffect(() => { if (elsewhere) followElsewhere(elsewhere) }, [elsewhere])
  // Whoever was asked first gets the customer without picking up again, so only the server knows.
  const handed = useHandover(live)
  const got = useEffectEvent(() => {
    const l = current.current
    if (l?.hand?.how !== 'asked' || l.sid !== handed?.sid || !l.sid) return
    patch(l.id, { hand: { ...l.hand, how: 'got' }, answeredAt: Date.now() })
    tell(l.id, { phone: l.phone, contactId: l.contactId, direction: 'in', sid: l.sid, line: l.line, answered: true })
  })
  const mine = handed?.state === 'taken' && handed.by === me?.id
  useEffect(() => { if (mine) got() }, [mine])
  // While you were getting them back they hung up, or somebody took the call after all.
  const waiting = live?.hand?.how === 'back' && live.phase === 'connecting', gone = waiting && handed === null, theirs = waiting && handed?.state === 'taken' && !mine
  useEffect(() => { const l = current.current; if ((gone || theirs) && l) patch(l.id, { phase: 'ended', endedAt: Date.now(), hand: theirs ? { how: 'given', who: l.hand!.who } : undefined }) }, [gone, theirs])
  // Said again and again while it goes on, so that a window that was closed in the middle holds nobody up for long.
  const talking = !!live && ['connecting', 'ringing', 'active'].includes(live.phase) && (!!live.practice || !!live.approve || connected)
  useEffect(() => {
    if (!talking) return
    holdLine(true)
    const timer = setInterval(() => holdLine(true), 20_000), leave = () => holdLine(false)
    window.addEventListener('pagehide', leave)
    return () => { clearInterval(timer); window.removeEventListener('pagehide', leave); leave() }
  }, [talking])
  const small = !(docked && live?.taskId)
  return (
    <PhoneContext value={{ live, controls, dock, over: ended, dialing: dialer && !live, call: target => void dial(target), openDialer: () => { if (!may) return void toast.error('You need the right "Call people" for this. Ask an admin.'); if (dialer && !live) return setDialer(false); setCollapsed(false); if (!busy()) { set(null); setRefused(null); setDialer(true) } } }}>
      {children}
      {(live || dialer) && small && <PhoneWindow live={live} controls={controls} online={line.online} refused={refused} onType={() => setRefused(null)} collapsed={collapsed} onCollapse={setCollapsed} />}
      <NoLineDialog target={noLine} bluebox={hasBluebox ? bluebox : null} connected={connected} onClose={() => setNoLine(null)} onBluebox={t => void dial({ ...t, provider: 'bluebox' })} onTwilio={t => void dial({ ...t, provider: 'twilio' })} onCalled={t => show({ id: crypto.randomUUID(), phase: 'log', manual: true, direction: 'out', phone: t.phone, contactId: t.contactId ?? null, name: t.name ?? null, taskId: t.taskId })} />
    </PhoneContext>
  )
}
/** How a call that is handed over stands right now. Null: it is over. Undefined: not known, or it is not handed over. */
export const useHandover = (live: Live | null) => useQuery({ queryKey: ['handover', live?.sid], queryFn: () => api.get<HandoverView | null>(`/phone/handover${qs({ sid: live?.sid })}`), enabled: !!live?.hand && !!live.sid }).data
export const phoneName = (phone: string) => (/^\+?\d{5,}$/.test(phone) && phone !== '+266696687' ? phoneText(phone) : 'Hidden number')
