import { addDays, nextMonday, set } from 'date-fns'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CalendarPlus, Check, CircleCheckBig, ExternalLink, Grid3x3, MessageSquare, Mic, MicOff, Phone, PhoneForwarded, PhoneOff } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import type { CallResult, Resulted } from '@shared/calls'
import type { AppointmentView, Call, Conversation } from '@shared/types'
import { ContactAvatar, ContactLink } from '@/components/app/contact'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { BookDialog } from '@/features/calendar/book-dialog'
import { patchDraft } from '@/features/conversations/drafts'
import { api, qs, showError } from '@/lib/api'
import { duration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Asking, Given, HandOver, useTitle } from './handover'
import { Keypad } from './keypad'
import { useIsRecorded, useWhichNumber } from './numbers'
import { phoneName, type Live, type PhoneControls } from './phone-provider'
import { AskWhen, ChangeDay, ResultButtons, useResults } from './results'
import { Timer } from './timer'

/** What a list of calls does once it is said how one went. */
export type Docked = { onResult: (r: CallResult, saved: Promise<Resulted | null>) => void; onSkip: () => void }
/** Who is at the other end. In a team it says whose contact it is, and only that when you do not see them. */
function useWho({ name, contactId, of, waits }: Live) {
  const { me, callIt } = usePeople(), whose = of && of !== me?.id ? callIt(of) : '', hidden = of !== undefined && !contactId && !name
  return { hidden: hidden && (whose ? `A contact of ${whose}'s` : 'A contact nobody has yet'), aside: !whose ? '' : waits ? `${whose} is asked first` : hidden ? '' : `${whose}'s contact` }
}
/** The same card from ringing to the wrap-up, so notes typed during the call are still there afterwards. `docked`: it is part of a list of calls, which says who it is itself and goes on by itself. */
export function CallCard({ live, controls, docked }: { live: Live; controls: PhoneControls; docked?: Docked }) {
  const { phase } = live
  const notes = live.notes ?? '', setNotes = (notes: string) => controls.patch(live.id, { notes })
  const [open, setOpen] = useState<'keypad' | 'hand'>(), keypad = open === 'keypad', title = useTitle(live), toggle = (what: 'keypad' | 'hand') => setOpen(open === what ? undefined : what)
  const [sent, setSent] = useState('')
  const recording = useIsRecorded(live.line) && !live.practice
  useSaveNotes(live, controls)
  const mine = useWhichNumber()(live.line), { hidden, aside } = useWho(live)
  const number = phoneName(live.phone), first = live.name?.split(' ')[0] ?? number
  const wrapUp = phase === 'ended' || phase === 'log', asking = live.hand?.how === 'asking' && phase === 'active', back = live.hand?.how === 'back' && phase === 'connecting', asked = live.hand?.how === 'asked'
  // A teammate has it now, and says how it went.
  const theirs = wrapUp && live.hand?.how === 'given' && !!live.hand.who.memberId
  const how = [live.practice && 'Practice, nobody is called', phase === 'ended' && !live.manual && (live.answeredAt ? `Talked for ${duration((live.endedAt! - live.answeredAt) / 1000)}` : 'Not answered'), phase === 'active' && recording && !asking && !asked && 'Recording']
  return (
    <div className={cn('space-y-4', !docked && 'p-4')}>
      {docked ? (
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground"><span role="status" className="font-medium text-foreground">{title}</span>{phase === 'active' && <Timer since={live.answeredAt!} />}{[...how, mine && `from ${mine}`].filter(Boolean).map(x => <span key={String(x)}>· {x}</span>)}</div>
      ) : (
        <div className="flex items-center gap-3">
          {live.name ? <ContactAvatar name={live.name} className="size-10" /> : <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted"><Phone className="size-4 text-muted-foreground" /></span>}
          <div className="min-w-0 flex-1">
            <p className="flex font-medium"><ContactLink id={live.contactId} name={hidden || live.name || number} /></p>
            <p className="truncate text-[13px] text-muted-foreground">{[...how, aside, (live.name || hidden) && number, mine && `${live.direction === 'in' ? 'to' : 'from'} ${mine}`].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
      )}
      {(live.problem ?? live.notice) && <p role="alert" className="text-[13px] text-pretty text-destructive">{live.problem ?? live.notice}</p>}

      {phase === 'incoming' && (
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={controls.hangUp}><PhoneOff />Decline</Button>
          <Button className="bg-success text-white hover:bg-success/90 dark:text-black" onClick={controls.answer}><Phone />Answer</Button>
        </div>
      )}
      {phase === 'failed' && (
        <div className={docked ? 'flex flex-wrap gap-2' : 'grid grid-cols-2 gap-2'}>
          <Button variant="outline" asChild><a href={`tel:${live.phone}`} onClick={() => controls.patch(live.id, { phase: 'log', manual: true, problem: undefined })}>Use my phone</a></Button>
          <Button onClick={controls.retry}>Try again</Button>
          {docked && <Skip onSkip={docked.onSkip} />}
        </div>
      )}
      {asking && <Asking live={live} first={first} controls={controls} />}
      {live.approve && (phase === 'connecting' || phase === 'active') && <InBluebox live={live} approve={live.approve} docked={!!docked} onCancel={controls.hangUp} />}
      {(phase === 'connecting' || phase === 'ringing' || phase === 'active') && !asking && !back && !live.approve && (
        <div className={cn('grid grid-cols-2 gap-2', docked && 'sm:grid-cols-4')}>
          <Button variant={live.muted ? 'secondary' : 'outline'} size="sm" aria-pressed={!!live.muted} disabled={phase !== 'active'} onClick={controls.mute}>{live.muted ? <MicOff /> : <Mic />}{live.muted ? 'Muted' : 'Mute'}{docked && <Kbd className="max-md:hidden">M</Kbd>}</Button>
          {!asked && <Button variant={keypad ? 'secondary' : 'outline'} size="sm" aria-expanded={keypad} disabled={phase !== 'active' || live.practice} onClick={() => toggle('keypad')}><Grid3x3 />Keypad</Button>}
          {!asked && <Button variant={open === 'hand' ? 'secondary' : 'outline'} size="sm" aria-expanded={open === 'hand'} disabled={phase !== 'active' || live.practice || live.unlisted || !live.sid} onClick={() => toggle('hand')}><PhoneForwarded />Hand over</Button>}
          <Button variant="destructive" size="sm" onClick={controls.hangUp}><PhoneOff />Hang up{docked && <Kbd className="bg-white/20 text-white max-md:hidden">H</Kbd>}</Button>
        </div>
      )}
      {phase === 'active' && open === 'hand' && !live.hand?.talking && !asking && <HandOver live={live} first={first} controls={controls} />}
      {phase === 'active' && !asking && keypad && <div className="space-y-2">{sent && <p aria-label="Keys pressed" className="truncate text-center font-medium tabular-nums" dir="rtl">{sent}</p>}<Keypad onPress={d => { controls.press(d); setSent(s => s + d) }} /></div>}
      {wrapUp && live.unlisted && <p className="text-[13px] text-muted-foreground">{live.practice ? 'That was practice with somebody real, so nothing is kept of it here.' : "This is a teammate's own phone, so nothing is kept of the call."}</p>}
      {wrapUp && live.hand?.how === 'given' && <Given live={live} first={first} controls={controls} />}
      {wrapUp && !docked && !live.unlisted && (!theirs || live.taskId) && <HowItWent live={live} controls={controls} />}
      {!theirs && (phase === 'ringing' || phase === 'active' || wrapUp) && !live.unlisted && <Textarea aria-label="Notes" data-call-notes placeholder={`Notes, saved to ${live.name ?? 'this contact'}`} className="max-h-40 min-h-20 resize-none text-sm" value={notes} onChange={e => setNotes(e.target.value)} />}
      {wrapUp && docked && (live.unlisted ? <Skip onSkip={docked.onSkip} /> : <HowItWent live={live} controls={controls} docked={docked} />)}
      {phase === 'log' && <LogActions live={live} controls={controls} />}
      {phase === 'ended' && !docked && (live.unlisted || theirs ? <div className="flex justify-end"><Button size="sm" onClick={controls.close}>Done</Button></div> : <NextSteps live={live} first={first} onDone={controls.close} />)}
    </div>
  )
}

const Skip = ({ onSkip }: Pick<Docked, 'onSkip'>) => <Button variant="ghost" onClick={onSkip}>Skip<ArrowRight /><Kbd className="max-md:hidden">S</Kbd></Button>

function InBluebox({ live, approve: { url, note }, docked, onCancel }: { live: Live; approve: NonNullable<Live['approve']>; docked: boolean; onCancel: () => void }) {
  const waits = live.phase === 'connecting'
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-pretty text-muted-foreground">{!waits ? 'The call goes on in Bluebox. Hang up there.' : live.practice ? `Starting the practice call in Bluebox. Nobody is really called${live.unlisted ? ', and nothing is kept of it here' : ''}.` : 'Starting the call in Bluebox.'}</p>
      {waits && note && <p className="text-[13px] text-pretty text-warning">{note}</p>}
      <div className={docked ? 'flex flex-wrap gap-2' : 'grid grid-cols-2 gap-2'}>
        {waits && <Button variant="outline" onClick={onCancel}>Cancel</Button>}
        <Button asChild variant="outline" className={waits ? undefined : 'col-span-2'}><a href={url} target="_blank" rel="noreferrer">Open Bluebox<ExternalLink /></a></Button>
      </div>
    </div>
  )
}

/** Notes go on the call while you talk, and on the contact once it is over. */
function useSaveNotes(live: Live, controls: PhoneControls) {
  const saved = useRef({ text: live.notes ?? '', onContact: false })
  const over = live.phase === 'ended', notes = live.notes ?? ''
  const save = useEffectEvent((onContact: boolean) => {
    // What stood there went along when it was handed over.
    if (live.phase === 'log' || (live.hand?.how === 'given' && live.hand.who.memberId) || !notes.trim() || (notes === saved.current.text && (saved.current.onContact || !onContact))) return
    saved.current = { text: notes, onContact }
    controls.keepNotes(live, onContact)
  })
  useEffect(() => { const t = setTimeout(() => save(over), 700); return () => clearTimeout(t) }, [notes, live.callId, over])
  useEffect(() => () => save(true), [])
}

/** One click for how it went, and what that did with the call task. */
function HowItWent({ live, controls, docked }: { live: Live; controls: PhoneControls; docked?: Docked }) {
  const [asking, setAsking] = useState<CallResult | null>(null), results = useResults(), now = results.find(r => r.id === live.outcome)
  const save = (r: CallResult, at?: number) => { setAsking(null); const saving = controls.result(r, at); docked?.onResult(r, saving) }
  if (asking) return <AskWhen name={asking.name} numbered={!!docked} onPick={at => save(asking, at)} onCancel={() => setAsking(null)} />
  const due = live.did?.find(t => !t.completedAt && t.dueAt)?.dueAt
  return (
    <div className="space-y-2">
      <ResultButtons value={live.outcome} numbered={!!docked} onPick={r => (r.then === 'ask' ? setAsking(r) : save(r))} />
      {now && live.did && !docked && (
        <div className="flex min-h-6 flex-wrap items-center gap-x-1 text-[13px] text-muted-foreground">
          {due ? <>On your list of calls<ChangeDay due={due} onPick={at => save(now, at)} /></> : <span>{now.id === 'do_not_call' ? 'Nobody calls them from here any more' : now.id === 'wrong_number' ? 'This number is not called again for them' : live.did.length ? 'The call task is done' : 'Saved'}</span>}
          <Button variant="ghost" size="xs" className="ml-auto text-brand" onClick={() => void controls.result(null)}>Undo</Button>
        </div>
      )}
      {now?.id === 'meeting_booked' && live.did && !docked && live.contactId && <BookIt contactId={live.contactId} />}
    </div>
  )
}
/** The meeting they said yes to, unless it is in the calendar already. */
export function useNextMeeting(contactId: string | null | undefined, enabled = true) {
  return useQuery({ queryKey: ['appointments', 'next', contactId], queryFn: () => api.get<AppointmentView[]>(`/appointments${qs({ contactId, upcoming: true })}`), enabled: enabled && !!contactId })
}
function BookIt({ contactId }: { contactId: string }) {
  const { data } = useNextMeeting(contactId), [open, setOpen] = useState(false)
  if (!data || data.length) return null
  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-muted p-2.5 text-[13px]">Not in your calendar yet<Button size="sm" variant="outline" onClick={() => setOpen(true)}><CalendarPlus />Put it in</Button><BookDialog open={open} onOpenChange={setOpen} contactId={contactId} /></div>
  )
}

function LogActions({ live, controls }: { live: Live; controls: PhoneControls }) {
  const [saving, setSaving] = useState(false)
  const save = async () => {
    setSaving(true)
    try {
      const call = await api.post<Call | null>('/phone/calls', { phone: live.phone, contactId: live.contactId, direction: 'out', notes: live.notes?.trim() || undefined })
      controls.patch(live.id, { phase: 'ended', ...(call ? { callId: call.id, contactId: call.contactId } : { unlisted: true }) })
    } catch (err) { showError(err); setSaving(false) }
  }
  return (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" size="sm" onClick={controls.close}>I did not call</Button>
      <Button size="sm" disabled={saving} onClick={save}>{saving && <Spinner />}Save call</Button>
    </div>
  )
}

const at9 = (d: Date) => set(d, { hours: 9, minutes: 0, seconds: 0, milliseconds: 0 }).getTime()
const WHEN: [string, () => number][] = [['Tomorrow', () => at9(addDays(new Date(), 1))], ['In 3 days', () => at9(addDays(new Date(), 3))], ['Next week', () => at9(nextMonday(new Date()))]]
function NextSteps({ live, first, onDone }: { live: Live; first: string; onDone: () => void }) {
  const navigate = useNavigate()
  const [task, setTask] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null), [adding, setAdding] = useState(false)
  const title = task
  const add = async ([label, when]: [string, () => number]) => {
    setAdding(true)
    try { await api.post('/tasks', { title, contactId: live.contactId, dueAt: when(), type: 'call' }); setAdded(label); setTask(null) } catch (err) { showError(err) }
    setAdding(false)
  }
  const text = () => { void api.get<Conversation>(`/contacts/${live.contactId}/conversation`).then(c => { onDone(); patchDraft(c.contactId, { channel: 'sms' }); void navigate(`/conversations/${c.id}`) }, showError) }
  return (
    <>
      {title !== null && !added && (
        <div className="space-y-2 rounded-md bg-muted p-2.5">
          <Input aria-label="Task" className="h-8 bg-background" value={title} onChange={e => setTask(e.target.value)} />
          <div className="flex gap-1.5">{WHEN.map(w => <Button key={w[0]} variant="outline" size="sm" className="flex-1 px-0 font-normal" disabled={!title.trim() || !live.contactId || adding} data-makes onClick={() => add(w)}>{w[0]}</Button>)}</div>
        </div>
      )}
      <div className="flex items-center gap-1.5">
        {added ? <span className="flex items-center gap-1.5 px-1 text-[13px] text-muted-foreground"><Check className="size-4 text-success" />Task added</span>
          : <Button variant="ghost" size="sm" disabled={!live.contactId} aria-expanded={title !== null} onClick={() => setTask(title === null ? `Follow up with ${first}` : null)}><CircleCheckBig />Add task</Button>}
        <Button variant="ghost" size="sm" disabled={!live.contactId} onClick={text}><MessageSquare />Text</Button>
        <Button size="sm" className="ml-auto" onClick={onDone}>Done</Button>
      </div>
    </>
  )
}
