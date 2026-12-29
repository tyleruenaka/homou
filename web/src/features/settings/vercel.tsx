import { useMutation } from '@tanstack/react-query'
import { CircleAlert, ExternalLink } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import type { HostView } from '@shared/host'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useNeed } from '@/features/needs/use-need'
import { api } from '@/lib/api'
import { BASE } from '@/lib/place'
import { queryClient } from '@/lib/queries'
import { Estimates, Memory } from './memory'
import { HostedTogether, HostPanel, VercelNeeds } from './online'
import { HOST, useHost } from './online-going'

type Answer = HostView & { accounts?: { id: string; name: string }[] | null }
/** What is inside the card of Vercel. */
export function VercelSettings() {
  const { data: view } = useHost(), store = useNeed('vercel_store')
  if (!view) return <Skeleton className="h-28" />
  if (view.online) return view.host?.key === 'vercel' ? <div className="space-y-4"><HostPanel host="vercel" />{!BASE && <Memory view={view} />}</div> : <p className="text-[13px] text-pretty text-muted-foreground">Your CRM runs at {view.host?.name}. To move it to Vercel, bring it back to your computer first.</p>
  if (BASE) return <HostedTogether />
  if (view.connected.vercel) return <Connected view={view} />
  return store.missing ? <VercelNeeds /> : <Connect view={view} />
}
function Connect({ view }: { view: HostView }) {
  const card = view.cards.find(c => c.key === 'vercel'), id = useId(), [token, setToken] = useState('')
  const connect = useMutation({ mutationFn: (account?: string) => api.post<Answer>('/host/vercel', { token, account }), onError: () => {}, onSuccess: v => { if (!v.accounts) { queryClient.setQueryData(HOST, v); toast.success('Vercel is connected', { id: 'connected' }) } } })
  if (!card) return null
  const accounts = connect.data?.accounts
  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (token.trim() && !connect.isPending) connect.mutate(undefined) }}>
      <p className="text-[13px] text-pretty text-muted-foreground">{card.price}. Connecting alone costs nothing and moves nothing.</p>
      <Estimates />
      <ol className="list-decimal space-y-1 pl-4 text-[13px] text-pretty text-muted-foreground">{card.tokenSteps.map(s => <li key={s}>{s}</li>)}</ol>
      <Button asChild variant="outline" size="sm"><a href={card.tokenUrl} target="_blank" rel="noreferrer">Open Vercel<ExternalLink /></a></Button>
      <div>
        <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">Paste the token here</label>
        <div className="flex max-w-lg gap-2">
          <Input id={id} type="password" autoComplete="off" spellCheck={false} data-1p-ignore className="min-w-0 flex-1" placeholder={card.tokenHint} value={token} disabled={connect.isPending} aria-invalid={connect.isError} onChange={e => { setToken(e.target.value); connect.reset() }} />
          <Button type="submit" variant={token.trim() ? 'default' : 'outline'} disabled={!token.trim() || connect.isPending}>{connect.isPending && <Spinner />}Connect</Button>
        </div>
      </div>
      <div aria-live="polite" className="text-[13px] text-pretty empty:hidden">
        {accounts ? <div className="space-y-2"><p>This token works for several accounts. Which one should it run in?</p><div className="flex flex-wrap gap-2">{accounts.map(a => <Button key={a.id} type="button" size="sm" variant="outline" className="max-w-full" disabled={connect.isPending} onClick={() => connect.mutate(a.id)}><span className="truncate">{a.name}</span></Button>)}</div></div>
          : connect.isError && <p role="alert" className="flex items-start gap-1.5 text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{connect.error.message}</p>}
      </div>
    </form>
  )
}
function Connected({ view }: { view: HostView }) {
  const confirm = useConfirm(), end = useMutation({ mutationFn: () => api.del<HostView>('/host/vercel'), onSuccess: v => { queryClient.setQueryData(HOST, v); toast.success('Vercel is disconnected') } })
  const go = async () => { if (await confirm({ title: 'Disconnect Vercel?', description: view.leftover && view.host?.key === 'vercel' ? 'A locked copy is still there, and removing it takes the token. So the token stays on this computer, locked up, until you remove that copy.' : 'The saved token is forgotten. Nothing of yours is there.', action: 'Disconnect' })) end.mutate() }
  return (
    <div className="space-y-4">
      <VercelNeeds />
      <HostPanel host="vercel" />
      <div className="flex items-center gap-2"><p className="mr-auto text-[13px] text-pretty text-muted-foreground">Connected to {view.connected.vercel?.account}.</p><Button variant="ghost" size="sm" disabled={end.isPending || view.busy} onClick={() => void go()}>{end.isPending && <Spinner />}Disconnect</Button></div>
    </div>
  )
}
