import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, ExternalLink } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import type { CloudStatus } from '@shared/booking'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useOnline } from '@/features/needs/sleep'
import { ApiError, api } from '@/lib/api'
import { ago } from '@/lib/format'
import { useConnections, useTeam } from '@/lib/queries'
import { FROM_APP } from './google-sign-in'
import { Address, host } from './address'
import { HostPanel } from './online'

const STATUS = ['cloud', 'status'], SIGN_UP = 'https://dash.cloudflare.com/sign-up'
export const useCloud = () => useQuery({ queryKey: STATUS, queryFn: () => api.get<CloudStatus>('/cloud/status') })
const textLink = 'font-medium text-foreground underline-offset-4 hover:underline'

/** Why Google did not let the page look at the calendar. */
const WHY: Record<string, string> = {
  denied: 'You said no at Google. Nothing has changed.', unticked: 'Tick every box at Google, then choose Allow.', wrong_account: 'Choose the Google account that is connected to the CRM.', expired: 'That took too long. Try again.', offline: 'Could not reach Google. Check your internet connection.',
}
export function CloudSettings() {
  const { data: cloud, error, refetch } = useCloud()
  const [params] = useSearchParams(), navigate = useNavigate()
  const result = params.get('calendar'), why = params.get('why')
  useEffect(() => {
    if (!result) return
    if (result === 'live') toast.success('Your booking page looks at Google Calendar by itself now', { id: 'calendar' })
    else toast.error(WHY[why ?? ''] ?? 'Google did not allow it. Try again.', { id: 'calendar' })
    void navigate({ search: '', hash: '#cloud' }, { replace: true })
  }, [result, why, navigate])
  if (error && !cloud) return <div className="flex items-center gap-3"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
  if (!cloud) return <Skeleton className="h-40" />
  return cloud.connected ? <Connected cloud={cloud} /> : (
    <div className="space-y-5">
      <HostPanel host="cloudflare" />
      {cloud.url && <p className="text-pretty text-muted-foreground">The page at <a href={cloud.url} target="_blank" rel="noreferrer" className={textLink}>{host(cloud.url)}</a> is still up, so links in emails you already sent keep working. Connect again to use it for new ones.</p>}
      <Setup cloud={cloud} />
    </div>
  )
}

// ---- Connecting ----

function Setup({ cloud, onDone }: { cloud: CloudStatus; onDone?: () => void }) {
  const qc = useQueryClient(), id = useId()
  const [token, setToken] = useState('')
  const connect = useMutation({
    mutationFn: (accountId?: string) => api.post<CloudStatus>('/cloud/connect', { token, accountId }), onError: () => {},
    onSuccess: s => { qc.setQueryData(STATUS, s); if (!s.problem && !s.starting) toast.success('Cloudflare is connected', { id: 'connected' }); onDone?.() },
  })
  const accounts = connect.error instanceof ApiError && connect.error.code === 'which_account' ? connect.error.data as { id: string; name: string }[] : null
  const change = (value: string) => { setToken(value); if (!connect.isPending) connect.reset() }
  return (
    <form onSubmit={e => { e.preventDefault(); if (token.trim() && !connect.isPending) connect.mutate(undefined) }}>
      <ol className="space-y-5">
        <Step n={1} title="Get a token from Cloudflare">
          <p className="text-pretty text-muted-foreground">Everything on that page is filled in. Choose <b className="font-medium text-foreground">Continue to summary</b>, then <b className="font-medium text-foreground">Create token</b>, and copy it. No account yet? <a href={SIGN_UP} target="_blank" rel="noreferrer" className={textLink}>Make a free one first</a>. It needs no card.</p>
          <Button asChild variant="outline" size="sm"><a href={cloud.tokenUrl} target="_blank" rel="noreferrer">Open Cloudflare<ExternalLink /></a></Button>
        </Step>
        <Step n={2} title={<label htmlFor={id}>Paste it here</label>}>
          <p className="text-pretty text-muted-foreground">The CRM does the rest and keeps everything there up to date.</p>
          <div className="flex max-w-lg gap-2">
            <Input id={id} type="password" autoComplete="off" spellCheck={false} data-1p-ignore className="min-w-0 flex-1" placeholder="cfut_..." value={token} disabled={connect.isPending} aria-invalid={connect.isError && !accounts} aria-describedby={`${id}-said`} onChange={e => change(e.target.value)} />
            <Button type="submit" variant={token.trim() ? 'default' : 'outline'} disabled={!token.trim() || connect.isPending}>{connect.isPending && <Spinner />}Connect</Button>
          </div>
          <div id={`${id}-said`} aria-live="polite" className="text-[13px] text-pretty">
            {connect.isPending ? <p className="text-muted-foreground">Putting everything online. This can take a minute.</p>
              : accounts ? <div className="space-y-2 pt-1"><p>{connect.error!.message}</p><div className="flex flex-wrap gap-2">{accounts.map(a => <Button key={a.id} type="button" size="sm" variant="outline" className="max-w-full" onClick={() => connect.mutate(a.id)}><span className="truncate">{a.name}</span></Button>)}</div></div>
              : connect.isError && <p className="flex items-start gap-1.5 text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{connect.error.message}</p>}
          </div>
        </Step>
      </ol>
    </form>
  )
}
function Step({ n, title, children }: { n: number; title: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums">{n}</span>
      <div className="min-w-0 flex-1 space-y-2"><h4 className="leading-5 font-medium">{title}</h4>{children}</div>
    </li>
  )
}

// ---- Once connected ----

function Connected({ cloud }: { cloud: CloudStatus }) {
  const online = useOnline()
  const qc = useQueryClient(), { data: connections } = useConnections(), team = useTeam()
  const [replacing, setReplacing] = useState(false)
  const check = useMutation({ mutationFn: () => api.post<CloudStatus>('/cloud/sync'), onSuccess: s => { qc.setQueryData(STATUS, s) } })
  const allow = useMutation({ mutationFn: () => api.post<{ url: string }>(`/cloud/calendar${FROM_APP ? '?app=1' : ''}`), onSuccess: ({ url }) => { if (FROM_APP) window.open(url); else location.href = url } })
  return (
    <div className="space-y-5">
      <HostPanel host="cloudflare" />
      {cloud.problem && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-destructive/10 px-3 py-2.5">
          <CircleAlert className="size-4 shrink-0 text-destructive" /><p className="min-w-48 flex-1 text-pretty">{cloud.problem}</p>
          {cloud.needsToken && !replacing && <Button size="sm" variant="outline" onClick={() => setReplacing(true)}>Paste a new token</Button>}
        </div>
      )}
      {cloud.starting && !cloud.problem && <p role="status" className="flex items-start gap-3 rounded-md bg-muted px-3 py-2.5 text-pretty"><Spinner className="mt-0.5 shrink-0 text-muted-foreground" />Almost there. A new address takes a few minutes until it works everywhere. The CRM keeps checking, so you can go on.</p>}
      {replacing && <div className="rounded-lg bg-muted/50 p-4"><Setup cloud={cloud} onDone={() => setReplacing(false)} /></div>}
      <div className="space-y-1.5"><p className="font-medium">Your page for customers</p><Address url={cloud.url!} /></div>
      <dl className="space-y-4">
        <Use title="Websites and forms">Your <Link to="/sites" className={textLink}>websites</Link> and <Link to="/forms" className={textLink}>forms</Link> are online day and night, at a free address or your own.</Use>
        <Use title="Booking links">People pick a time that suits you both. Switch them on under <Link to="/settings/calendars" className={textLink}>Calendars</Link>.</Use>
        {!online && <div className="flex items-start gap-4">
          <Use title="Right times while this computer is off">{cloud.calendarLive ? 'Your booking page looks at Google Calendar by itself.' : 'Your booking page can look at Google Calendar by itself. Without that it goes by what the CRM told it last.'}{team.length > 0 && ' That is only for your calendar: while this computer sleeps, new private appointments of teammates are missing.'}</Use>
          {cloud.calendarLive ? <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground"><Check className="size-3.5 text-success" />On</span>
            : connections?.google.calendar ? <Button size="sm" variant="outline" className="shrink-0" disabled={allow.isPending} onClick={() => allow.mutate()}>{allow.isPending && <Spinner />}Allow</Button>
            : <span className="mt-0.5 shrink-0 text-[13px] text-muted-foreground">Needs Google</span>}
        </div>}
        <Use title="Opens and clicks">Some mail apps open pictures by themselves. Those are left out, so opens are a careful estimate. Replies and bounces are exact.</Use>
        <Use title="Unsubscribe">One click, and they get no more emails from you.</Use>
      </dl>
      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <p role="status" className="w-full text-[13px] text-muted-foreground sm:mr-auto sm:w-auto">{cloud.lastSyncAt ? `Last checked ${ago(cloud.lastSyncAt)}` : 'Not checked yet'}. Runs on Cloudflare's free plan.</p>
        <Button variant="outline" size="sm" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending && <Spinner />}Check now</Button>
        <Disconnect />
      </div>
    </div>
  )
}
const Use = ({ title, children }: { title: string; children: ReactNode }) => <div className="min-w-0 flex-1"><dt className="font-medium">{title}</dt><dd className="text-[13px] text-pretty text-muted-foreground">{children}</dd></div>

function Disconnect() {
  const qc = useQueryClient(), online = useOnline()
  const [remove, setRemove] = useState(false)
  const disconnect = useMutation({ mutationFn: () => api.post<CloudStatus>('/cloud/disconnect', { remove }), onSuccess: s => { qc.setQueryData(STATUS, s); toast.success(remove ? 'Taken offline, and Cloudflare is disconnected' : 'Cloudflare is disconnected') } })
  return (
    <AlertDialog onOpenChange={() => setRemove(false)}>
      <AlertDialogTrigger asChild><Button variant="ghost" size="sm" disabled={disconnect.isPending}>{disconnect.isPending && <Spinner />}Disconnect</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect Cloudflare?</AlertDialogTitle>
          <AlertDialogDescription>New emails are not tracked any more, and you get no new booking links. Your booking links stay up for what you already sent, so people can still book and unsubscribe.{online && ' Your CRM itself stays online.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex gap-3 rounded-md border p-3 text-sm">
          <Checkbox className="mt-0.5" checked={remove} onCheckedChange={v => setRemove(v === true)} />
          <span>Also take your page for customers offline<span className="block text-[13px] text-muted-foreground">Links in emails you already sent stop working, also the ones to unsubscribe or to move a booking.</span></span>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={remove ? 'destructive' : 'default'} onClick={() => disconnect.mutate()}>{remove ? 'Take it offline' : 'Disconnect'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
