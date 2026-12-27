import { ChartNoAxesColumn } from 'lucide-react'
import { Link } from 'react-router'
import { ALL_TIME } from '@shared/metrics'
import type { WorkflowSummary } from '@shared/views'
import { eachStep } from '@shared/workflows'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { dayText } from '@/features/reports/range'
import { useAccount, useConnections } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { useStats, type Stats } from './data'
import { EmailDetails, EmailSteps, EmailTiles, Trend } from './email'
import { DateBar, SectionTitle, useSpan } from './parts'
import { ByTeammate, FailedLine, PeopleTiles } from './people'
import { Calls, Rest, Tasks, Texts } from './steps'

/** Everything one automation brought in: people on top, then its emails, texts, calls, tasks and the rest. The dates are in the address. */
export function StatsTab({ workflow: w }: { workflow: WorkflowSummary }) {
  const span = useSpan(true), { data, error, isPlaceholderData, refetch } = useStats(w.id, span.everything ? ALL_TIME : span.range, span.today, span.ready), { data: account } = useAccount(), { data: connected } = useConnections()
  // What has a real connection goes out for real, also with practice mode on.
  const used = new Set<string>()
  eachStep(w.draft.steps, s => { used.add(s.type) })
  const plays = account?.practiceMode && connected ? [used.has('send_email') && !connected.google.connected && 'Emails', used.has('send_sms') && !connected.phone.connected && 'Texts'].filter(x => x !== false) : [], played = plays.length ? `Practice mode is on. ${plays.join(' and ').replace('and T', 'and t')} are only played, so they do not count.` : undefined
  const nothing = data && span.everything && !data.now.waiting && !data.now.going && !data.now.over && !data.email?.totals.sent && ![...data.texts.map(t => t.sent + t.failed), ...data.calls.map(c => c.tasks), ...data.tasks.map(t => t.added), ...data.other.map(o => o.done + o.skipped + o.failed)].some(Boolean)
  return (
    <div className="p-4 md:p-6">
      <div className="space-y-4">
        {nothing ? (
          <EmptyState icon={ChartNoAxesColumn} title="Nothing to count yet" description="As soon as people go through it, you see here how many replied, what each step did and what it brought in."><Button asChild variant="outline"><Link to={`/workflows/${w.id}`}>Go to the steps</Link></Button></EmptyState>
        ) : (
          <>
            <DateBar span={span} all note={data?.practice ? 'Practice numbers. Nothing was really sent.' : played} />
            {error && !data ? <EmptyState icon={ChartNoAxesColumn} title="The stats did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
              : !data ? <StatsSkeleton />
              : <div className={cn('space-y-4 transition-opacity', isPlaceholderData && 'opacity-60')} aria-busy={isPlaceholderData}><Report s={data} w={w} from={span.everything ? data.email?.byDay[0]?.day ?? span.from : span.from} to={span.to} timezone={span.timezone} currency={account?.currency ?? 'USD'} /></div>}
          </>
        )}
      </div>
    </div>
  )
}
export const StatsSkeleton = () => <div className="space-y-4"><Skeleton className="h-46" /><Skeleton className="h-74" /><Skeleton className="h-40" /></div>

function Report({ s, w, from, to, timezone, currency }: { s: Stats; w: WorkflowSummary; from: string; to: string; timezone: string; currency: string }) {
  const { email } = s, before = s.previous && email ? email.previous : null, team = s.teammates && <ByTeammate rows={s.teammates} currency={currency} />
  if (email && !s.texts.length && !s.calls.length && !s.tasks.length && !s.other.length) return (
    <>
      <EmailTiles now={email.totals} before={before} workflow={w} currency={currency} />
      <FailedLine id={w.id} failed={s.now.failed} />
      <Trend r={email} from={from} to={to} />
      <EmailSteps report={email} unsent={s.unsent} workflow={w} currency={currency} />
      {team}
      <EmailDetails report={email} workflow={w} />
    </>
  )
  return (
    <>
      <PeopleTiles stats={s} currency={currency} />
      <FailedLine id={w.id} failed={s.now.failed} />
      {team}
      {s.since != null && <p className="text-[13px] text-muted-foreground">Texts, calls and tasks are counted per step since {dayText(new Date(s.since).toLocaleDateString('en-CA', { timeZone: timezone }))}. What it did before is not split up.</p>}
      {email && <><SectionTitle title="Emails">Only the email steps of this automation.</SectionTitle><EmailTiles now={email.totals} before={before} workflow={w} currency={currency} /><EmailSteps report={email} unsent={s.unsent} workflow={w} currency={currency} /></>}
      {(s.texts.length > 0 || s.calls.length > 0 || s.tasks.length > 0 || s.other.length > 0) && <SectionTitle title={email ? 'The other steps' : 'Step by step'} />}
      {s.texts.length > 0 && <Texts rows={s.texts} workflow={w} currency={currency} />}
      {s.calls.length > 0 && <Calls rows={s.calls} workflow={w} currency={currency} />}
      {s.tasks.length > 0 && <Tasks rows={s.tasks} workflow={w} />}
      {s.other.length > 0 && <Rest rows={s.other} workflow={w} />}
      {email && <><SectionTitle title="More about the emails" /><Trend r={email} from={from} to={to} /><EmailDetails report={email} workflow={w} /></>}
    </>
  )
}
