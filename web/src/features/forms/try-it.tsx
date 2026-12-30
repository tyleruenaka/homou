import { RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import type { Draft } from './draft'

export function TryIt({ id, draft, phone }: { id: string; draft: Draft; phone: boolean }) {
  const [round, setRound] = useState(0), [ready, setReady] = useState(false), [loaded, setLoaded] = useState(false)
  useEffect(() => { let on = true; void draft.flush().catch(() => {}).then(() => { if (on) setReady(true) }); return () => { on = false } }, [draft])
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-muted/50">
      <div role="status" className="flex shrink-0 items-center justify-center gap-3 border-b bg-brand-soft px-4 py-1.5 text-[13px]"><span className="text-pretty">Practice, not sent. Nothing you fill in here is kept.</span><Button variant="ghost" size="xs" onClick={() => { setLoaded(false); setRound(round + 1) }}><RotateCcw />Start over</Button></div>
      <div className={cn('flex min-h-0 flex-1 justify-center', phone && 'p-4')}>
        <div className={cn('relative h-full w-full overflow-hidden bg-background', phone && 'max-h-[46rem] max-w-[24.5rem] rounded-2xl border shadow-sm')}>
          {!loaded && <div className="flex flex-col gap-4 p-8"><Skeleton className="h-6 w-44" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /></div>}
          {ready && <iframe key={round} title="The form, to try out" src={at(`/api/forms/${id}/preview?v=${round}`)} sandbox="allow-scripts allow-popups allow-forms" onLoad={() => setLoaded(true)} className={cn('absolute inset-0 size-full', !loaded && 'invisible')} />}
        </div>
      </div>
    </div>
  )
}
