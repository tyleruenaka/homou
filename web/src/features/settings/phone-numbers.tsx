import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { Phone, Plus, RefreshCw } from 'lucide-react'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { Me } from '@shared/team'
import type { PhoneStatus } from '@shared/views'
import { TwilioLogo } from '@/components/app/brand-logo'
import { EmptyState } from '@/components/app/page'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { useGo, useNeed } from '@/features/needs/use-need'
import { ScanLine } from '@/features/sites/scan'
import { api, showError } from '@/lib/api'
import { ago, phoneText } from '@/lib/format'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { CallResults } from './call-results'
import { Browser, NEW_KEY, Notice, Row, useChange, usePhoneStatus } from './phone'
import { GetNumber } from './phone-get'
import { Greeting, NumberRow, NumberSheet, numbersToGive, PickNumbers, useOpenNumber } from './phone-number'
import { TextingRegistration } from './phone-texting'
import { useRegistration } from './registration/use-registration'
import { VoiceGreeting } from './voice-greeting'
import { AskWhoRings, SECOND_CALL } from './who-rings'

type Options = Partial<Pick<PhoneStatus, 'voicemailGreeting' | 'ringSeconds'>>

/** How calls go is worth setting up without a number too: calls from your own phone are written down the same way. */
export function PhoneNumbers() {
  const { waiting } = useNumbers(), me = useMe()
  // Whoever sets nothing up only has a number of their own.
  if (me?.role === 'member') return <div className="space-y-8"><MyNumbers />{me.rights.setup && <CallResults />}</div>
  return <div className="space-y-8"><Numbers />{!waiting && <CallResults />}</div>
}
/** Buying, giving back, the account and the registration are for owners. */
const useOwner = () => { const me = useMe(); return !me || me.role === 'owner' }
/** The registration stands in the middle and the results below, so everything comes at once. Otherwise it would move when the rest came later. */
function useNumbers() {
  const { data: status, error } = usePhoneStatus(), owner = useOwner(), registration = useRegistration(!!status?.accountName && owner)
  return { status, error, waiting: !error && (!status || (!!status.accountName && owner && registration.isPending)) }
}
/** Every number. A click opens everything about it. The Twilio account itself is under Connections. */
function Numbers() {
  const { status, error, waiting } = useNumbers(), qc = useQueryClient(), need = useNeed('texts'), go = useGo(), owner = useOwner()
  const [getting, setGetting] = useState(false), [, setOpen] = useOpenNumber()
  const save = useChange((v: Options) => api.patch<PhoneStatus>('/phone/settings', v))
  const check = useMutation({ mutationFn: () => api.post('/phone/sync'), onSuccess: () => { toast.success('Checked with Twilio') }, onSettled: () => qc.invalidateQueries({ queryKey: ['connections', 'phone'] }) })
  if (error) return <p className="text-destructive">{error.message}</p>
  if (!status || waiting) return <div className="space-y-2">{[0, 1].map(i => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
  if (!owner && !status.lines.length) return <EmptyState icon={Phone} title="No phone number yet" description="An owner connects Twilio and gets the numbers. Then you can say here whose they are and who rings." />
  if (!status.accountName) return <EmptyState icon={TwilioLogo} title="Phone numbers come from Twilio" description={`${need.why} ${need.without}`}><Button onClick={() => go('phone')}>{need.action}</Button><p className="mt-3 text-[13px] text-muted-foreground">{[need.costs, need.takes].join(' · ')}</p><ScanLine className="mt-6" /></EmptyState>
  const { lines } = status
  return (
    <div className="space-y-8">
      {status.problem && <Notice>{status.needsKey && owner ? NEW_KEY : status.problem}{status.needsKey && owner && <p className="mt-1"><Link to="/settings/connections#phone" className="font-medium underline underline-offset-4">Connect it again</Link></p>}</Notice>}
      {!lines.length ? <EmptyState icon={Phone} title="No number yet" description={status.numbers.length ? 'You already have numbers at Twilio. Use one of them here, or buy a new one.' : 'Search by area code, city or a word, and buy it with one click. Twilio charges for it.'}><Button onClick={() => setGetting(true)}>Get a number</Button></EmptyState> : (
        <section aria-label="Your numbers" className="space-y-3">
          <AskWhoRings />
          {owner && <div className="flex items-center gap-2">
            <p className="mr-auto text-[13px] text-muted-foreground max-sm:hidden">{status.lastSyncAt ? `Checked ${ago(status.lastSyncAt)}` : ''}</p>
            <Button variant="ghost" size="sm" className="max-sm:mr-auto max-sm:-ml-2.5" disabled={check.isPending} onClick={() => check.mutate()}><RefreshCw className={cn(check.isPending && 'animate-spin')} />Check now</Button>
            <Button size="sm" variant="outline" onClick={() => setGetting(true)}><Plus />Get a number</Button>
          </div>}
          <ul className="divide-y rounded-lg border">{lines.map(l => <NumberRow key={l.sid} line={l} status={status} onOpen={() => setOpen(l.number)} />)}</ul>
          <NumberSheet status={status} />
        </section>
      )}
      {owner && <TextingRegistration status={status} />}
      {owner && lines.length > 0 && (
        <section aria-labelledby="for-all">
          <h3 id="for-all" className="mb-4 font-semibold">{lines.length > 1 ? 'For all numbers' : 'Calls'}</h3>
          <div className="divide-y"><ForAll status={status} save={save} /></div>
        </section>
      )}
      {owner && <GetNumber open={getting} onOpenChange={setGetting} />}
    </div>
  )
}

/** For My profile, whatever somebody's role is: their number, who rings and when, what callers hear, and what this browser needs. Alone all of it is under Phone numbers. */
export function MyNumbers() {
  const me = useMe(), { data: status, error } = usePhoneStatus(), id = useId(), { me: here } = usePeople(), [, setOpen] = useOpenNumber()
  const change = useMutation({ mutationFn: (patch: { number?: string; ringInHours?: boolean }) => api.patch('/me', patch), onError: showError })
  if (error) return <p className="text-destructive">{error.message}</p>
  if (!me || !here || !status) return null
  if (!status.connected) return <p className="text-pretty text-muted-foreground">{me.role === 'owner' ? <>There is no phone number yet. <Link to="/settings/phone" className="font-medium text-foreground underline underline-offset-4">Get one</Link></> : 'There is no phone number yet. An owner can get one.'}</p>
  const lines = status.lines.filter(l => l.memberId === me.id), main = lines.find(l => l.number === me.number) ?? lines[0]
  return (
    <div className="divide-y">
      {me.role !== 'member' && numbersToGive(status).length > 0 ? <Row title="Assigned to you" note={lines.length ? undefined : 'Your calls and texts go out from a number that is everybody\'s until you pick one.'}><PickNumbers id={me.id} status={status} className="w-56 max-w-full" /></Row>
        : !lines.length && <Row title="No number of your own" note={me.role === 'member' ? 'Your calls and texts go out from a number that is everybody\'s. An admin can give you one of your own.' : <>Your calls and texts go out from a number that is everybody's. Give yourself one under <Link to="/settings/phone" className="font-medium text-foreground underline underline-offset-4">Phone numbers</Link>.</>} />}
      {lines.length > 1 && (
        <Row title="Main number" note="Your calls and texts go out from this one.">
          <Select value={main.number} disabled={change.isPending} onValueChange={number => change.mutate({ number })}><SelectTrigger size="sm" aria-label="Main number" className="tabular-nums"><SelectValue /></SelectTrigger><SelectContent>{lines.map(l => <SelectItem key={l.sid} value={l.number}>{l.label || phoneText(l.number)}</SelectItem>)}</SelectContent></Select>
        </Row>
      )}
      {lines.length > 0 && <div className="space-y-2 py-4 first:pt-0"><p className="text-[13px] text-pretty text-muted-foreground">Your calls and texts go out from {lines.length > 1 ? 'these' : 'this one'}. Open {lines.length > 1 ? 'one' : 'it'} to choose who rings and what callers hear.</p><ul className="divide-y rounded-lg border">{lines.map(l => <NumberRow key={l.sid} line={l} status={status} onOpen={() => setOpen(l.number)} />)}</ul><NumberSheet status={status} /></div>}
      {me.rights.calls && <Row title="Only ring in my hours" note={me.hours ? 'Outside of them callers go on to the next person, or to voicemail.' : 'Set your working hours first.'}><Switch id={id} aria-label="Only ring in my hours" checked={me.ringInHours} disabled={change.isPending || (!me.hours && !me.ringInHours)} onCheckedChange={ringInHours => change.mutate({ ringInHours })} /></Row>}
      {me.rights.calls && lines.length > 0 && <div className="space-y-2 py-4"><div><p className="font-medium">A greeting in your voice</p><p className="text-[13px] text-pretty text-muted-foreground">{status.spoken[me.id] ? 'Callers of your numbers hear it before they leave a message.' : 'Callers of your numbers hear it instead of a computer voice.'}</p></div><VoiceGreeting who={me.id} spoken={status.spoken[me.id]} /></div>}
      {me.rights.calls && <OwnPhone me={me} />}
      {me.rights.calls ? <Browser /> : <Row title="You do not take calls here" note="An admin can change that." />}
    </div>
  )
}
/** Calls also ring the phone in one's pocket. An owner pays, so an owner switches it on, and whose phone it is can always switch it off. */
function OwnPhone({ me }: { me: Pick<Me, 'id' | 'role' | 'phone' | 'ringPhone'> }) {
  const change = useMutation({ mutationFn: (on: boolean) => (on ? api.patch(`/team/${me.id}`, { ringPhone: true }) : api.del('/me/own-phone')), onError: showError }), may = me.role === 'owner'
  return (
    <Row title="Ring my own phone too" note={!me.phone ? <>Add <Link to="/settings/profile#ownerPhone" className="font-medium text-foreground underline underline-offset-4">your phone number</Link> first.</> : <>Your calls ring {phoneText(me.phone)} as well, also while the CRM is closed. You press 1 there to take one, and customers never see that number. {SECOND_CALL}{!may && !me.ringPhone && ' That is why only an owner can turn it on.'}</>}>
      <Switch aria-label="Ring my own phone too" checked={me.ringPhone} disabled={change.isPending || (!me.ringPhone && (!may || !me.phone))} onCheckedChange={on => change.mutate(on)} />
    </Row>
  )
}

function ForAll({ status, save }: { status: PhoneStatus; save: UseMutationResult<PhoneStatus, Error, Options> }) {
  const id = useId(), { me } = usePeople(), self = useMe(), alone = self?.alone && self
  return (
    <>
      <Row title="Ring for" note={me ? 'Calls ring for whoever has the CRM open. After this long they go on to the next ones, or to voicemail.' : 'Calls ring here while the CRM is open. After this long they go to the other phone, if there is one, or to voicemail.'}>
        <Select value={String(status.ringSeconds)} onValueChange={v => save.mutate({ ringSeconds: Number(v) })}>
          <SelectTrigger size="sm" aria-label="Ring for"><SelectValue /></SelectTrigger>
          <SelectContent>{[...new Set([10, 15, 20, 30, 45, status.ringSeconds])].sort((a, b) => a - b).map(n => <SelectItem key={n} value={String(n)}>{n} seconds</SelectItem>)}</SelectContent>
        </Select>
      </Row>
      {alone && alone.ringPhone && <OwnPhone me={alone} />}
      {/* With one number it stands with that number. */}
      {(status.lines.length > 1 || status.spoken.all) && <div className="space-y-3 py-4">
        <label htmlFor={id} className="mb-2 block font-medium">Voicemail greeting</label>
        {!status.spoken.all && <Greeting key={status.voicemailGreeting} id={id} saved={status.voicemailGreeting} hint="Read aloud by a computer voice when you do not pick up." save={save} onSave={voicemailGreeting => ({ voicemailGreeting })} />}
        <VoiceGreeting who="all" spoken={status.spoken.all} />
      </div>}
    </>
  )
}
