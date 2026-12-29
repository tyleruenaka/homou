import { useMutation, useQuery } from '@tanstack/react-query'
import { Check, CircleAlert, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import type { HostView } from '@shared/host'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import { api, showError } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'

export const HOST = ['host']
const LOOK = { queryKey: HOST, queryFn: () => api.get<HostView>('/host') }
export const askHost = () => queryClient.prefetchQuery(LOOK)
/** Asked again and again while something is going on, because then this page may be the only one that is left. */
export const useHost = () => useQuery({ ...LOOK, staleTime: 0, refetchInterval: q => { const v = q.state.data; return q.state.error ? 1_500 : (v?.domain && !v.domain.works) || v?.memory?.next ? 3_000 : v?.busy || v?.phase === 'landing' ? 700 : v?.phase === 'here' ? false : 10_000 } })

/** Once more, with a new token when the company does not take the old one any more. */
export function Again({ view, quiet }: { view: HostView; /** Something else is the main thing on the page. */ quiet?: boolean }) {
  const [token, setToken] = useState(''), { host } = view, asksToken = /token/i.test(`${view.problem} ${view.domain?.problem}`), url = view.cards.find(c => c.key === host?.key)?.tokenUrl
  const again = useMutation({ mutationFn: () => api.post<HostView>('/host/again', token.trim() ? { token } : {}), onSuccess: v => { queryClient.setQueryData(HOST, v); setToken('') } })
  return (
    <form className="space-y-2" onSubmit={e => { e.preventDefault(); again.mutate() }}>
      <div className="flex gap-2">
        {asksToken && <Input type="password" autoComplete="off" spellCheck={false} data-1p-ignore className="min-w-0 flex-1" aria-label={`A new token for ${host?.name}`} placeholder={`A new token for ${host?.name}`} value={token} onChange={e => setToken(e.target.value)} />}
        <Button type="submit" variant={quiet ? 'outline' : 'default'} disabled={view.busy || again.isPending}>{again.isPending && <Spinner />}Try again</Button>
      </div>
      {asksToken && url && <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline">Make one at {host?.name}<ExternalLink className="size-3.5" /></a>}
    </form>
  )
}

/** How the move goes, line by line, and the ways on from where it stands still. */
export function Going({ view, className }: { view: HostView; className?: string }) {
  const done = { onSuccess: (v: HostView) => { queryClient.setQueryData(HOST, v) } }
  const back = useMutation({ mutationFn: () => api.post<HostView>('/host/back'), ...done })
  const stop = useMutation({ mutationFn: () => api.post<HostView>(leaving ? '/host/cancel' : '/host/stay'), ...done, onError: err => { showError(err); void queryClient.invalidateQueries({ queryKey: HOST }) } })
  const { phase, lines, busy, problem, share } = view, leaving = ['making', 'copying', 'opening'].includes(phase)
  return (
    <div className={cn('space-y-4', className)}>
      <ol className="space-y-2" aria-live="polite">
        {lines.map((line, i) => { const now = i === lines.length - 1 && busy; return <li key={line} className={cn('flex items-start gap-2.5', !now && 'text-muted-foreground')}>{now ? <Spinner className="mt-0.5 size-4 shrink-0" /> : i === lines.length - 1 && problem ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" /> : <Check className="mt-0.5 size-4 shrink-0 text-success" />}{line}</li> })}
      </ol>
      {busy && share !== null && (phase === 'copying' || phase === 'fetching') && <div className="flex items-center gap-3"><Progress value={share * 100} aria-label="Copied" className="flex-1" /><span className="w-10 text-right text-[13px] text-muted-foreground tabular-nums">{Math.floor(share * 100)}%</span></div>}
      {problem && <p role="alert" className="text-pretty wrap-anywhere">{problem}</p>}
      {problem && <Again view={view} />}
      <div className="flex flex-wrap gap-2 empty:hidden">
        {leaving && (phase !== 'opening' || problem) && <Button variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>{stop.isPending && <Spinner />}Stay on this computer</Button>}
        {phase === 'updating' && problem && <Button variant="outline" disabled={back.isPending} onClick={() => back.mutate()}>{back.isPending && <Spinner />}Bring it back to this computer</Button>}
        {!leaving && problem && phase !== 'landing' && <Button variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>{stop.isPending && <Spinner />}Leave it online</Button>}
      </div>
    </div>
  )
}
