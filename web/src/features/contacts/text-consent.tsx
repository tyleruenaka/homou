import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Shield, ShieldCheck, ShieldX } from 'lucide-react'
import { useState } from 'react'
import type { AiCallConsent as AiCallConsentData, AiCallConsentRecord, Consent, ConsentRecord } from '@shared/widget'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { api } from '@/lib/api'
import { dateTime, dayLabel, phoneText } from '@/lib/format'
import { BLUEBOX, queryClient, useConnections } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { DetailRow } from './detail-fields'

const host = (page?: string) => (page && URL.canParse(page) ? new URL(page).hostname.replace(/^www\./, '') : 'your page')
/** "Agreed to texts on Dec 24 on example.com" */
function say(c: Pick<Consent, 'state' | 'at' | 'how' | 'page' | 'note'>) {
  const day = dayLabel(c.at).replace(/^(Today|Yesterday)$/, d => d.toLowerCase()), on = /^(today|yesterday)$/.test(day) ? day : `on ${day}`
  if (c.state === 'stopped') return `Texted ${c.note ?? 'STOP'} ${on}`
  if (c.state === 'no') return `Did not agree to texts ${on}`
  return `Agreed to texts ${on}${c.how === 'text' ? ' by texting START' : c.how === 'you' ? ', noted by you' : c.how === 'booking' ? ' when booking' : c.how === 'form' ? ` in a form on ${host(c.page)}` : ` on ${host(c.page)}`}`
}
const useConsent = (contactId: string, enabled: boolean) => useQuery({ queryKey: ['activities', 'consent', contactId], queryFn: () => api.get<Consent | null>(`/widget/consent/${contactId}`), enabled })

/** What this person agreed to, and the proof behind it. `known` is what the contact says already, so the line is there before the details are. Someone who was never asked only matters once real texts go out. */
export function TextConsent({ contactId, known, name, phone }: { contactId: string; known: unknown; name: string; phone: string | null }) {
  const { data: c } = useConsent(contactId, !!known), real = !!useConnections().data?.phone.connected
  if (!known && !(real && phone)) return null
  const no = known === 'none', Icon = !known ? Shield : no ? ShieldX : ShieldCheck
  return (
    <DetailRow label="Texts">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" disabled={!!known && !c} className="flex min-h-8 max-w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"><Icon className={cn('mt-0.5 size-3.5 shrink-0', !known ? '' : no ? 'text-warning' : 'text-success')} /><span className="min-w-0 wrap-anywhere">{!known ? 'Never asked' : c ? say(c) : no ? 'Did not agree to texts' : 'Agreed to texts'}</span></button>
        </PopoverTrigger>
        {(c || !known) && <PopoverContent align="start" collisionPadding={12} className="max-h-[70svh] w-96 max-w-[calc(100vw-1.5rem)] space-y-4 overflow-y-auto text-[13px]">{c ? <Proof consent={c} contactId={contactId} name={name} /> : <NeverAsked contactId={contactId} name={name} />}</PopoverContent>}
      </Popover>
    </DetailRow>
  )
}
/** Came in another way than through a form, such as from a list. */
function NeverAsked({ contactId, name }: { contactId: string; name: string }) {
  const [writing, setWriting] = useState(false)
  return <><p className="text-pretty">Nobody has asked {name} yet whether they want texts, so automations and AI agents do not text them. You can still write to them yourself.</p>{writing ? <Write contactId={contactId} onDone={() => setWriting(false)} /> : <Button variant="outline" size="sm" onClick={() => setWriting(true)}>They agreed already</Button>}</>
}
function Proof({ consent: c, contactId, name }: { consent: Consent; contactId: string; name: string }) {
  const [writing, setWriting] = useState(false)
  return (
    <>
      {c.state === 'no' && <p className="text-pretty">{name} gave you {phoneText(c.phone)} but did not tick a box for texts. Automations and AI agents do not text this number. You can still write to {name} yourself.</p>}
      {c.state === 'stopped' && <p className="text-pretty">Nothing automatic texts {name} until they text START.</p>}
      <ol className="space-y-4">{c.records.map(r => <Entry key={`${r.at}${r.how}`} record={r} />)}</ol>
      {c.state === 'no' && (writing ? <Write contactId={contactId} onDone={() => setWriting(false)} /> : <Button variant="outline" size="sm" onClick={() => setWriting(true)}>They agreed another way</Button>)}
    </>
  )
}
function Entry({ record: r }: { record: ConsentRecord }) {
  const facts = [r.page, phoneText(r.phone), r.ip && `Internet address ${r.ip}`].filter(Boolean)
  return (
    <li className="space-y-2">
      <p className="font-medium">{r.how === 'text' ? `Texted ${r.note}` : r.how === 'you' ? 'Noted by you' : r.info || r.marketing ? 'Agreed' : 'Did not tick a box'}<span className="font-normal text-muted-foreground"> · {dateTime(r.at)}</span></p>
      {r.how === 'you' && <p className="wrap-anywhere">{r.note}. {r.info && r.marketing ? 'Everyday and marketing texts.' : r.marketing ? 'Marketing texts only.' : r.info ? 'Everyday texts, no marketing.' : 'No texts.'}</p>}
      {r.texts && ([['info', r.texts.info], ['marketing', r.texts.marketing]] as const).map(([k, text]) => <div key={k} className="flex gap-2"><span role="img" aria-label={r[k] ? 'Ticked' : 'Not ticked'} className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border', r[k] && 'border-foreground bg-foreground text-background')}>{r[k] && <Check className="size-3" />}</span><p className={cn('min-w-0 wrap-anywhere', !r[k] && 'text-muted-foreground')}>{text}</p></div>)}
      <p className="text-muted-foreground wrap-anywhere">{facts.join(' · ')}</p>
    </li>
  )
}
/** For a yes on paper or on the phone. How it was given is kept with it. */
function Write({ contactId, onDone }: { contactId: string; onDone: () => void }) {
  const qc = useQueryClient(), [how, setHow] = useState(''), [marketing, setMarketing] = useState(false)
  const save = useMutation({ mutationFn: () => api.post<Consent>(`/widget/consent/${contactId}`, { how, marketing }), onSuccess: c => { qc.setQueryData(['activities', 'consent', contactId], c); onDone() } })
  return (
    <form className="space-y-3 border-t pt-3" onSubmit={e => { e.preventDefault(); if (how.trim().length > 2) save.mutate() }}>
      <div className="space-y-1.5"><Label htmlFor="consent-how">How did they agree?</Label><Input id="consent-how" autoFocus maxLength={500} placeholder="Said yes on the phone" value={how} onChange={e => setHow(e.target.value)} /><p className="text-pretty text-muted-foreground">Kept as your proof, so only write what really happened.</p></div>
      <label className="flex items-center gap-2"><Switch size="sm" checked={marketing} onCheckedChange={setMarketing} />Also to marketing texts</label>
      <div className="flex gap-2"><Button size="sm" disabled={how.trim().length < 3 || save.isPending}>Keep this</Button><Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button></div>
    </form>
  )
}

function sayAiCall(c: Pick<AiCallConsentData, 'state' | 'at' | 'how' | 'page'>) {
  const day = dayLabel(c.at).replace(/^(Today|Yesterday)$/, d => d.toLowerCase()), on = /^(today|yesterday)$/.test(day) ? day : `on ${day}`
  if (c.state !== 'yes') return `${c.state === 'no' ? 'Did not agree to' : 'Wants no more'} AI calls ${on}`
  return `Agreed to AI calls ${on}${c.how === 'you' ? ', noted by you' : c.how === 'booking' ? ' when booking' : c.how === 'form' ? ` in a form on ${host(c.page)}` : ` on ${host(c.page)}`}`
}
const useAiCallConsent = (contactId: string, enabled: boolean) => useQuery({ queryKey: ['activities', 'ai-call-consent', contactId], queryFn: () => api.get<AiCallConsentData | null>(`/widget/ai-call-consent/${contactId}`), enabled })

export function AiCallConsent({ contactId, known, name, phone }: { contactId: string; known: unknown; name: string; phone: string | null }) {
  const { data: c } = useAiCallConsent(contactId, !!known), { data: bluebox } = useQuery(BLUEBOX), hasBluebox = !!bluebox?.on
  if (!known && !(hasBluebox && phone)) return null
  const no = known === 'none', Icon = !known ? Shield : no ? ShieldX : ShieldCheck
  return (
    <DetailRow label="AI calls">
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" disabled={!!known && !c} className="flex min-h-8 max-w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"><Icon className={cn('mt-0.5 size-3.5 shrink-0', !known ? '' : no ? 'text-warning' : 'text-success')} /><span className="min-w-0 wrap-anywhere">{!known ? 'Never asked' : c ? sayAiCall(c) : no ? 'Did not agree to AI calls' : 'Agreed to AI calls'}</span></button>
        </PopoverTrigger>
        {(c || !known) && <PopoverContent align="start" collisionPadding={12} className="max-h-[70svh] w-96 max-w-[calc(100vw-1.5rem)] space-y-4 overflow-y-auto text-[13px]">{c ? <AiCallProof consent={c} contactId={contactId} name={name} /> : <AiCallNeverAsked contactId={contactId} name={name} />}</PopoverContent>}
      </Popover>
    </DetailRow>
  )
}
function AiCallNeverAsked({ contactId, name }: { contactId: string; name: string }) {
  const [writing, setWriting] = useState(false)
  return <><p className="text-pretty">Nobody has asked {name} yet whether they agree to AI calls, so automations do not make AI calls to them. You can still call them yourself.</p>{writing ? <WriteAiCall contactId={contactId} onDone={() => setWriting(false)} /> : <Button variant="outline" size="sm" onClick={() => setWriting(true)}>They agreed already</Button>}</>
}
const saveAiCall = (contactId: string, said: { how: string; agreed: boolean }) => api.post<AiCallConsentData>(`/widget/ai-call-consent/${contactId}`, said).then(c => queryClient.setQueryData(['activities', 'ai-call-consent', contactId], c))
function AiCallProof({ consent: c, contactId, name }: { consent: AiCallConsentData; contactId: string; name: string }) {
  const [writing, setWriting] = useState(false), stop = useMutation({ mutationFn: () => saveAiCall(contactId, { how: 'They want no more AI calls', agreed: false }) })
  return (
    <>
      {c.state === 'no' && <p className="text-pretty">{name} gave you {phoneText(c.phone)} but did not tick the box for AI calls. Automations do not make AI calls to this number. You can still call {name} yourself.</p>}
      {c.state === 'stopped' && <p className="text-pretty">{name} wants no more AI calls, so automations make none to {phoneText(c.phone)}. You can still call {name} yourself.</p>}
      <ol className="space-y-4">{c.records.map(r => <AiCallEntry key={`${r.at}${r.how}`} record={r} />)}</ol>
      {c.state === 'yes' ? <Button variant="outline" size="sm" disabled={stop.isPending} onClick={() => stop.mutate()}>They want no more AI calls</Button> : writing ? <WriteAiCall contactId={contactId} onDone={() => setWriting(false)} /> : <Button variant="outline" size="sm" onClick={() => setWriting(true)}>{c.state === 'no' ? 'They agreed another way' : 'They agreed again'}</Button>}
    </>
  )
}
function AiCallEntry({ record: r }: { record: AiCallConsentRecord }) {
  const facts = [r.page, phoneText(r.phone), r.ip && `Internet address ${r.ip}`].filter(Boolean)
  return (
    <li className="space-y-2">
      <p className="font-medium">{r.how === 'you' ? 'Noted by you' : r.how === 'text' ? 'Texted STOP' : r.agreed ? 'Agreed' : 'Did not tick the box'}<span className="font-normal text-muted-foreground"> · {dateTime(r.at)}</span></p>
      {r.how === 'you' && <p className="wrap-anywhere">{r.note}.{r.agreed && ' Agreed to AI calls.'}</p>}
      {r.text && <div className="flex gap-2"><span role="img" aria-label={r.agreed ? 'Ticked' : 'Not ticked'} className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border', r.agreed && 'border-foreground bg-foreground text-background')}>{r.agreed && <Check className="size-3" />}</span><p className={cn('min-w-0 wrap-anywhere', !r.agreed && 'text-muted-foreground')}>{r.text}</p></div>}
      <p className="text-muted-foreground wrap-anywhere">{facts.join(' · ')}</p>
    </li>
  )
}
function WriteAiCall({ contactId, onDone }: { contactId: string; onDone: () => void }) {
  const [how, setHow] = useState('')
  const save = useMutation({ mutationFn: () => saveAiCall(contactId, { how, agreed: true }), onSuccess: onDone })
  return (
    <form className="space-y-3 border-t pt-3" onSubmit={e => { e.preventDefault(); if (how.trim().length > 2) save.mutate() }}>
      <div className="space-y-1.5"><Label htmlFor="ai-call-consent-how">How did they agree?</Label><Input id="ai-call-consent-how" autoFocus maxLength={500} placeholder="Said yes on the phone" value={how} onChange={e => setHow(e.target.value)} /><p className="text-pretty text-muted-foreground">Kept as your proof, so only write what really happened.</p></div>
      <div className="flex gap-2"><Button size="sm" disabled={how.trim().length < 3 || save.isPending}>Keep this</Button><Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button></div>
    </form>
  )
}
