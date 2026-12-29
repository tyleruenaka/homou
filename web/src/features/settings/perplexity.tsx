import { useMutation } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { PARTS, type ConnectionCard } from '@shared/connections'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useWanted } from '@/features/needs/ask'
import { api } from '@/lib/api'
import { CONNECTION_CARDS, queryClient, useConnectionCards } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AiCompany, PerplexityKey, Trouble } from './ai-models'
import { Solve, TestIt } from './connection-card'

const show = (cards: ConnectionCard[]) => { queryClient.setQueryData(CONNECTION_CARDS.queryKey, cards) }

export function PerplexitySettings() {
  const cards = useConnectionCards().data, search = cards?.find(c => c.key === 'search'), chat = cards?.find(c => c.key === 'perplexity')
  if (!search || !chat) return <Skeleton className="h-32" />
  return <div className="-m-4 divide-y"><AiSearch card={search} /><AiChat card={chat} /></div>
}
function Part({ part, card, about, children }: { part: keyof typeof PARTS; card: ConnectionCard; about: ReactNode; children?: ReactNode }) {
  const wanted = useWanted() === 'search' && part === 'search', on = card.state !== 'off'
  return (
    <section aria-labelledby={`part-${part}`} className={cn(wanted && 'inset-ring-2 inset-ring-brand/40')}>
      <div className="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-56 flex-1"><h5 id={`part-${part}`} className="font-medium">{PARTS[part]}</h5><p className="text-[13px] text-pretty text-muted-foreground">{about}</p></div>
          {on && <p className="text-[13px] text-muted-foreground tabular-nums">{[card.detail, card.costs].filter(Boolean).join(' · ')}</p>}
        </div>
        {children}
      </div>
      {on && <TestIt card={card} name={PARTS[part]} />}
    </section>
  )
}
function AiSearch({ card }: { card: ConnectionCard }) {
  const { state, problem } = card, confirm = useConfirm()
  const leave = useMutation({ mutationFn: () => api.post<ConnectionCard[]>('/knowledge/search/disconnect'), onSuccess: show })
  const connect = useMutation({ mutationFn: ({ key }: { key: string }) => api.post<ConnectionCard[]>('/knowledge/search/connect', { key }), onError: () => {}, onSuccess: cards => { show(cards); toast.success(`${PARTS.search} with Perplexity is connected`, { id: 'connected' }) } })
  return (
    <Part part="search" card={card} about="Looks up people and companies on the web for the AI research step.">
      {problem && <Trouble text={problem.text}>{problem.fix?.url && <Solve fix={problem.fix} />}</Trouble>}
      {(state === 'off' || (problem && !problem.fix?.url)) && <PerplexityKey part="search" connect={connect} under="About half a cent per search. Uses Perplexity API credit, which is separate from a Pro or Max plan. Free sign-up credit works." />}
      {state !== 'off' && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-56 flex-1 text-[13px] text-pretty text-muted-foreground">What it searches for goes to Perplexity, such as a name and a company.</p>
          <Button size="sm" variant="ghost" disabled={leave.isPending} onClick={async () => { if (await confirm({ title: `Disconnect ${PARTS.search} with Perplexity?`, description: 'AI cannot search the web until you connect it again.', action: 'Disconnect' })) leave.mutate() }}>{leave.isPending && <Spinner />}Disconnect</Button>
        </div>
      )}
    </Part>
  )
}
function AiChat({ card }: { card: ConnectionCard }) {
  const [open, setOpen] = useState(false), off = card.state === 'off'
  const setUp = <button type="button" aria-expanded={open} aria-label={`Set up ${PARTS.perplexity}`} className="rounded-sm text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen(o => !o)}>Set up</button>
  return (
    <Part part="perplexity" card={card} about={<>Uses Perplexity as your AI throughout Homou, instead of Claude or ChatGPT. {off && setUp}</>}>
      {(open || !off) && <AiCompany company="perplexity" />}
    </Part>
  )
}
