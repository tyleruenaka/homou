import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { BLUEBOX_MODES, type BlueboxMode, type BlueboxStatus } from '@shared/calls'
import { NEEDS } from '@shared/needs'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useOnline } from '@/features/needs/sleep'
import { api, showError } from '@/lib/api'
import { BLUEBOX, useConnections } from '@/lib/queries'
import { Notice, Out, Row, Steps } from './phone'

const USUAL_VOICE = 'usual'
const HOW: Record<BlueboxMode, { name: string; note: string }> = {
  Rehearsal: { name: 'Practice', note: 'Nobody is really called. Try out what you want to say.' },
  MacContinuity: { name: 'Your iPhone', note: 'The AI voice of Bluebox calls. For a Mac with your iPhone close by. Your phone plan counts too.' },
}
const GOES_THERE = 'The voice runs on Bluebox\'s servers, not on this computer. For each call they get what your CRM knows about that person: name, fields, notes, the deal or task, and your latest messages.'
const NEXT_TO_TWILIO = { practice: 'Clicking Call shows a "Call through Bluebox" button to practice, or you can call through Twilio.', real: 'Clicking Call shows a "Call through Bluebox" button, and your list of calls goes through Bluebox, to people who agreed to AI calls. To call through Twilio in the dialer, click "Use your number".' }

export function BlueboxSettings() {
  const { data: s, error, refetch } = useQuery(BLUEBOX), online = useOnline()
  if (error && !s) return <div className="flex items-center gap-3"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
  if (!s) return <Skeleton className="h-28" />
  if (!s.here) return <p className="text-[13px] text-pretty text-muted-foreground">{online ? 'Bluebox only works while your CRM runs on your own computer.' : 'Bluebox works at the computer your CRM runs on. Open the CRM there to set it up.'}</p>
  return s.on ? <Connected status={s} /> : <Connect usual={s.url} />
}

function Connect({ usual }: { usual: string }) {
  const id = useId(), qc = useQueryClient(), [url, setUrl] = useState('')
  const connect = useMutation({ mutationFn: () => api.post<BlueboxStatus>('/phone/bluebox/connect', { url: url.trim() || undefined }), onError: () => {}, onSuccess: s => { qc.setQueryData(BLUEBOX.queryKey, s); toast.success('Bluebox is connected', { id: 'connected' }) } })
  return (
    <form className="max-w-2xl space-y-4" onSubmit={e => { e.preventDefault(); connect.mutate() }}>
      <p className="text-pretty text-muted-foreground">{NEEDS.bluebox.why} Texts and calls to you still need Twilio.</p>
      <p className="text-pretty text-muted-foreground">{GOES_THERE}</p>
      <Steps>
        <li><Out href="https://blueboxphone.com">Get Bluebox</Out> and start it on this computer.</li>
        <li>Connect it here. It begins with practice, so nobody is called until you change that.</li>
      </Steps>
      {connect.error && <Notice>{connect.error.message}</Notice>}
      <Button type="submit" disabled={connect.isPending}>{connect.isPending && <Spinner />}{connect.isPending ? 'Looking for it' : 'Connect'}</Button>
      <Collapsible>
        <CollapsibleTrigger className="rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">More options</CollapsibleTrigger>
        <CollapsibleContent className="space-y-1.5 pt-3"><label htmlFor={id} className="block text-[13px]">Where it answers, if you changed that</label><Input id={id} type="url" placeholder={usual} value={url} onChange={e => { setUrl(e.target.value); connect.reset() }} className="max-w-xs" /></CollapsibleContent>
      </Collapsible>
    </form>
  )
}

function Connected({ status: s }: { status: BlueboxStatus }) {
  const qc = useQueryClient(), confirm = useConfirm(), twilio = useConnections().data?.phone.connected, show = (next: BlueboxStatus) => { qc.setQueryData(BLUEBOX.queryKey, next) }
  const change = useMutation({ mutationFn: (patch: Partial<Pick<BlueboxStatus, 'mode' | 'voice'>>) => api.patch<BlueboxStatus>('/phone/bluebox', patch), onMutate: patch => show({ ...s, ...patch }), onSuccess: show, onError: err => { showError(err); show(s) } })
  const leave = useMutation({ mutationFn: () => api.post<BlueboxStatus>('/phone/bluebox/disconnect'), onSuccess: show })
  const disconnect = async () => { if (await confirm({ title: 'Disconnect Bluebox?', description: 'Calls go out the way they did before. The ones you made stay here, with what was said.', action: 'Disconnect' })) leave.mutate() }
  return (
    <div className="divide-y">
      <Row title="How it calls" note={`${HOW[s.mode].note}${twilio ? ` ${NEXT_TO_TWILIO[s.mode === 'Rehearsal' ? 'practice' : 'real']}` : ''}`}>
        <Select value={s.mode} onValueChange={mode => change.mutate({ mode: mode as BlueboxMode })}>
          <SelectTrigger aria-label="How it calls" className="w-44 shrink-0 sm:w-56"><SelectValue /></SelectTrigger>
          <SelectContent align="end">{BLUEBOX_MODES.map(m => <SelectItem key={m} value={m}>{HOW[m].name}</SelectItem>)}</SelectContent>
        </Select>
      </Row>
      {s.voices.length > 0 && <Row title="Voice" note="Who speaks in the call.">
        <Select value={s.voice ?? USUAL_VOICE} onValueChange={v => change.mutate({ voice: v === USUAL_VOICE ? null : v })}>
          <SelectTrigger aria-label="Voice" className="w-44 shrink-0 sm:w-56"><SelectValue /></SelectTrigger>
          <SelectContent align="end"><SelectItem value={USUAL_VOICE}>The usual one</SelectItem>{s.voices.map(v => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent>
        </Select>
      </Row>}
      <div className="space-y-3 pt-4">
        <p className="text-[13px] text-pretty text-muted-foreground">Does Bluebox say it is locked? Run <code>~/.local/bin/bluebox console</code> once in a terminal. After that this browser can open it.</p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm"><a href={`${s.url}/console`} target="_blank" rel="noreferrer">Open Bluebox<ExternalLink /></a></Button>
          <Button variant="ghost" size="sm" disabled={leave.isPending} onClick={() => void disconnect()}>{leave.isPending && <Spinner />}Disconnect</Button>
        </div>
      </div>
    </div>
  )
}
