import { ChartNoAxesColumn } from 'lucide-react'
import { Link } from 'react-router'
import { emailSteps } from '@shared/workflows'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useSearchParams } from '@/hooks/use-search-params'
import { useAccount } from '@/lib/queries'
import { useWorkflows } from '@/features/workflows/data'
import { cn } from '@/lib/utils'
import { useEmailStats, type Kind } from './data'
import { EmailDetails, EmailTiles, Trend } from './email'
import { DateBar, useSpan } from './parts'
import { StatsSkeleton } from './stats-tab'

/** Emails of every email campaign together, with a switch to every automation. */
export function AllEmailStats() {
  const [params, setParams] = useSearchParams(), kind: Kind = params.get('kind') === 'all' ? 'all' : 'campaigns', span = useSpan(false), currency = useAccount().data?.currency ?? 'USD'
  const { data, error, isPlaceholderData, refetch } = useEmailStats(kind, span.range, span.today, span.ready), { data: all } = useWorkflows()
  // Nobody ever got into one with emails, so ten zeros would say nothing.
  if (data && !data.totals.sent && !data.previous?.sent && all && !all.some(w => w.people.total && emailSteps(w.draft).length)) return <EmptyState icon={ChartNoAxesColumn} title="No emails yet" description="Once an automation has sent some, you see here how many people opened, replied and booked." className="py-20"><Button asChild variant="outline"><Link to="/workflows/new">New automation</Link></Button></EmptyState>
  return (
    <div className="space-y-4">
      <DateBar span={span} all={false}>
        <Tabs value={kind} onValueChange={v => setParams(p => { if (v === 'all') p.set('kind', v); else p.delete('kind'); return p }, { replace: true })}><TabsList aria-label="Which emails"><TabsTrigger value="campaigns">Email campaigns</TabsTrigger><TabsTrigger value="all">Every automation</TabsTrigger></TabsList></Tabs>
      </DateBar>
      {error && !data ? <EmptyState icon={ChartNoAxesColumn} title="The stats did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
        : !data ? <StatsSkeleton />
        : <div className={cn('space-y-4 transition-opacity', isPlaceholderData && 'opacity-60')} aria-busy={isPlaceholderData}><EmailTiles now={data.totals} before={data.previous} currency={currency} /><Trend r={data} from={span.from} to={span.to} /><EmailDetails report={data} /></div>}
    </div>
  )
}
