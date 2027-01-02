import { useQuery } from '@tanstack/react-query'
import { Phone, PhoneForwarded, PhoneOff, Undo2 } from 'lucide-react'
import { useState } from 'react'
import type { CanAnswer } from '@shared/views'
import { hasWords } from '@shared/words'
import { PersonAvatar, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useHandover, type Live, type PhoneControls, type Whom } from './phone-provider'
import { Timer, TITLES } from './timer'

/** What to call the other one. Before it is known who it is, a teammate. */
function useWhom() {
  const { callIt } = usePeople()
  return ({ memberId, phone }: Whom) => (memberId ? callIt(memberId) || 'a teammate' : phone ? phoneText(phone) : 'a teammate')
}
const upper = (text: string) => text.replace(/^./, c => c.toUpperCase())
/** What goes on, in a few words, also while the window is small. */
export function useTitle(live: Live | null): string {
  const whom = useWhom(), hand = live?.hand, who = hand && upper(whom(hand.who))
  if (!live) return ''
  if (hand && live.phase === 'incoming') return hand.how === 'asked' ? `${who} wants to hand you a call` : hand.how === 'got' ? `${who} hands you a call` : 'Your call is back'
  if (hand?.how === 'asking' && live.phase === 'active') return `${hand.talking ? 'Talking to' : 'Calling'} ${whom(hand.who)}`
  if (hand?.how === 'asked' && live.phase === 'active') return `Talking to ${whom(hand.who)}`
  if (hand?.how === 'back' && live.phase === 'connecting') return 'Getting them back'
  if (hand?.how === 'given' && live.phase === 'ended') return 'Handed over'
  if (live.approve && live.phase === 'connecting') return live.practice ? 'Ready to practice' : 'Starting the call'
  return live.manual && live.phase === 'ended' ? 'Call saved' : TITLES[live.phase]
}

const CAN: Record<CanAnswer['can'], string> = { here: 'Can answer', phone: 'On their own phone', busy: 'On a call', away: 'Away', closed: 'CRM not open' }
/** Who gets the call: a teammate who can answer right now, or any number. Then whether you talk with them first. */
export function HandOver({ live, first, controls }: { live: Live; first: string; controls: PhoneControls }) {
  const { by } = usePeople(), whom = useWhom(), [text, setText] = useState(''), [chosen, setChosen] = useState<string>(), [busy, setBusy] = useState(false)
  const { data: people } = useQuery({ queryKey: ['handover', 'who'], queryFn: () => api.get<CanAnswer[]>('/phone/handover/who'), refetchInterval: 5_000 })
  const number = /^[\d\s()+.-]+$/.test(text.trim()) && text.replace(/\D/g, '').length >= 10 ? text.trim() : undefined
  const rows = (people ?? []).filter(p => number || !text.trim() || hasWords(by(p.id)?.name ?? '', text)), free = (p: CanAnswer) => p.can === 'here' || p.can === 'phone'
  // With only one of them there, it can only be that one.
  const there = rows.filter(free), pick = there.find(p => p.id === chosen) ?? (there.length === 1 ? there[0] : undefined), to: Whom | undefined = number ? { phone: number } : pick && { memberId: pick.id }, name = to && (number ? 'them' : whom(to))
  const go = (ask: boolean) => { if (!to || busy) return; setBusy(true); void controls.handOver(to, ask).finally(() => setBusy(false)) }
  return (
    <div role="group" aria-label={`Hand ${first} over`} className="space-y-2 rounded-md bg-muted p-2.5">
      <Input autoFocus aria-label="Name or number" className="h-8 bg-background" placeholder={people?.length ? 'Name or another number' : 'Number'} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') go(true) }} />
      {!number && rows.length > 0 && (
        <div role="radiogroup" aria-label="Teammates" className="max-h-44 overflow-y-auto">
          {rows.map(p => (
            <button key={p.id} type="button" role="radio" aria-checked={pick === p} disabled={!free(p)} onClick={() => setChosen(p.id)} className={cn('flex h-9 w-full items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset enabled:hover:bg-accent disabled:opacity-50', pick === p && 'bg-background shadow-xs')}>
              <PersonAvatar id={p.id} /><span className="min-w-0 flex-1 truncate">{by(p.id)?.name}</span><span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">{free(p) && <span className="size-1.5 rounded-full bg-success" />}{CAN[p.can]}</span>
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" disabled={!to || busy} onClick={() => go(true)}>{busy && <Spinner />}{name ? `Ask ${name} first` : 'Ask first'}</Button>
        <Button size="sm" variant="outline" disabled={!to || busy} onClick={() => go(false)}>Hand over now</Button>
      </div>
      <p className="text-[13px] text-pretty text-muted-foreground">{number ? `Right away, they have to press 1 to take it, so no answering machine gets ${first}.` : `${first} hears music while you ask. If nobody takes the call, it comes back to you.`}{number && live.line && ' Twilio charges for this second call.'}</p>
    </div>
  )
}

/** You talk with the other one, and the customer hears music. */
export function Asking({ live, first, controls }: { live: Live; first: string; controls: PhoneControls }) {
  const whom = useWhom(), gone = useHandover(live) === null, { who, talking } = live.hand!, [busy, setBusy] = useState(false), [since] = useState(Date.now), run = (work: () => Promise<void>) => { setBusy(true); void work().finally(() => setBusy(false)) }
  if (gone) return (
    <div className="space-y-2">
      <p role="alert" className="rounded-md bg-muted px-2.5 py-2 text-[13px]">{first} hung up while waiting</p>
      <Button size="sm" variant="destructive" className="w-full" onClick={controls.hangUp}><PhoneOff />Hang up</Button>
    </div>
  )
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 rounded-md bg-muted px-2.5 py-2 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1">{first} hears music and cannot hear you</span><Timer since={since} /></p>
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(controls.takeBack)}><Undo2 />Back to {first}</Button>
        <Button size="sm" disabled={busy || !talking} onClick={() => run(controls.giveNow)}>{busy ? <Spinner /> : <PhoneForwarded />}{who.memberId ? `Give to ${whom(who)}` : 'Connect them'}</Button>
      </div>
    </div>
  )
}

/** What became of it. When nobody takes it, it rings here again. */
export function Given({ live, first, controls }: { live: Live; first: string; controls: PhoneControls }) {
  const whom = useWhom(), now = useHandover(live), name = upper(whom(live.hand!.who)), rings = now?.state === 'ringing'
  return (
    <div role="status" className="flex min-h-9 items-center gap-2 rounded-md bg-muted px-2.5 py-1.5 text-[13px]">
      {rings ? <Phone className="size-4 shrink-0 animate-pulse text-muted-foreground" /> : <PhoneForwarded className="size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 text-pretty">{rings ? (now.picked ? `${name} picked up. If they do not take the call, ${first} comes back to you.` : `It rings for ${name}. If nobody answers, ${first} comes back to you.`) : now?.state === 'taken' ? `${name} has ${first} on the line` : now?.state === 'back' ? `Nobody took it. ${first} comes back to you` : now === null ? 'The call is over' : `Given to ${whom(live.hand!.who)}`}</span>
      {rings && !now.picked && <Button size="xs" variant="outline" onClick={() => void controls.takeBack()}>Take back</Button>}
    </div>
  )
}
