import { Check, History, MessageSquare, Power, UserRoundCheck } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { AgentHandOver, AgentReport, AgentView, AiRunView } from '@shared/ai'
import { ContactLink } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ReportCard, Stat, Stats, TimeBars } from '@/features/reports/parts'
import { buckets, perBucket } from '@/features/reports/range'
import { NeedNote } from '@/features/needs/line'
import { agentWrites } from '@/features/workflows/data'
import { ago, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { AgentRuns } from './agent-runs'
import { catchUp, markDone, useAgentReport } from './agent-data'
import { useFlip } from './agent-switch'
import { ApprovalCard } from './approval-card'
import { useAgentRuns, useApprovals, usd } from './data'
import { isTest } from './run-view'

const RANGES = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']] as const
/** A person needs about this long to read a message, look something up and answer it. */
const MINUTES_EACH = 3
const spell = (minutes: number) => (minutes < 1 ? 'under a minute' : minutes < 60 ? `${Math.round(minutes)} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h${Math.round(minutes % 60) ? ` ${Math.round(minutes % 60)} min` : ''}` : plural(Math.round(minutes / 1440), 'day'))
const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '–')

export function AgentOverview({ agent, days, onDays, onRun }: { agent: AgentView; days: number; onDays: (days: number) => void; onRun: (id: string) => void }) {
  const { data: report } = useAgentReport(agent.id, days)
  return (
    <div className="grid gap-5 p-4 md:p-6 @5xl:grid-cols-[minmax(0,1fr)_23rem] @5xl:items-start">
      <div className="min-w-0 space-y-5">
        <Select value={String(days)} onValueChange={v => onDays(Number(v))}><SelectTrigger size="sm" aria-label="Period" className="w-fit"><SelectValue /></SelectTrigger><SelectContent>{RANGES.map(([n, label]) => <SelectItem key={n} value={String(n)}>{label}</SelectItem>)}</SelectContent></Select>
        {!report ? <><Skeleton className="h-40" /><Skeleton className="h-64" /></> : <Numbers agent={agent} report={report} />}
      </div>
      <Feed agent={agent} report={report} onRun={onRun} />
    </div>
  )
}

function Numbers({ agent, report: { totals: t, byDay } }: { agent: AgentView; report: AgentReport }) {
  const writes = agentWrites(agent) || t.replies > 0
  const bars = perBucket(buckets(byDay[0].day, byDay.at(-1)!.day), byDay, ['alone', 'approved', 'runs']), each = byDay.length > 31 ? 'week' : 'day'
  const alone = <Stat label="Handled alone" value={share(t.alone, t.finished)} note={t.finished ? `${t.alone.toLocaleString()} of ${plural(t.finished, 'time')}` : 'Nothing to count yet'} explain="How often it looked after someone from start to end without needing you: no question for a yes, and nothing passed on." />
  const handed = <Stat label="Passed on to you" value={t.handedOver.toLocaleString()} note={t.handedOver ? 'Not sure, or told to' : 'Nothing so far'} explain="Times it stepped back and told you, because it did not know or its job says so." />
  return (
    <>
      <Stats className={cn('grid-cols-2', writes ? '@3xl:grid-cols-3' : '@3xl:grid-cols-4')}>
        {writes ? (
          <>
            <Stat label="Replies sent" value={t.replies.toLocaleString()} note={t.approved ? `${t.approved.toLocaleString()} after your yes` : t.replies ? 'All by itself' : 'Nothing yet'} explain="Texts and emails from this agent that went out. Drafts that still wait for you are not counted. In practice mode, practice messages are." />
            <Stat label="Conversations" value={t.conversations.toLocaleString()} note={t.conversations ? `${t.answered.toLocaleString()} wrote back` : 'Nobody yet'} explain="Different people it wrote to, and how many of them replied afterwards." />
            {alone}{handed}
            <Stat label="Time to answer" value={t.answerMs == null ? '–' : spell(t.answerMs / 60_000)} note="Half were faster" explain="From their message to the answer. When you have to say yes first, that wait is part of it." />
            <Stat label="Time saved" value={t.replies ? spell(t.replies * MINUTES_EACH) : '–'} note="An estimate" explain={`Counts ${MINUTES_EACH} minutes for each message it wrote, about what reading, looking up and answering takes.`} />
          </>
        ) : <><Stat label="Runs" value={t.runs.toLocaleString()} note={agent.lastRunAt ? `Last ${ago(agent.lastRunAt)}` : 'Has not run yet'} explain="How often it worked. Tests are not counted." />{alone}{handed}<Stat label="AI use this month" value={usd(agent.spentThisMonthUsd)} note={agent.monthlyCapUsd ? `It may use $${agent.monthlyCapUsd}` : 'No limit'} explain="What its use would cost at API prices. On a plan you already pay for nothing is billed." /></>}
      </Stats>
      <ReportCard title={`${writes ? 'Replies' : 'Runs'} per ${each}`} explain={writes ? `Messages that went out in each ${each}, and whether you said yes to them first.` : `How often it worked in each ${each}.`} empty={!(writes ? t.replies : t.runs) && (writes ? 'No messages in these days.' : 'It did not run in these days.')}
        sheet={{ name: `Per ${each}`, columns: [{ label: each === 'day' ? 'Day' : 'Week', value: r => r.title }, ...(writes ? [{ label: 'By itself', value: (r: typeof bars[number]) => r.alone }, { label: 'After your yes', value: (r: typeof bars[number]) => r.approved }] : []), { label: 'Runs', value: r => r.runs }], rows: bars.toReversed() }}>
        <TimeBars label={`${writes ? 'Replies' : 'Runs'} per ${each}`} data={bars} series={writes ? [{ key: 'alone', label: 'By itself', color: 'var(--chart-1)' }, { key: 'approved', label: 'After your yes', color: 'var(--chart-2)' }] : [{ key: 'runs', label: 'Runs', color: 'var(--chart-1)' }]} />
      </ReportCard>
    </>
  )
}

// ---- What happened, with what needs you on top ----

const did = (r: AiRunView, names: string[]) => r.steps.some(s => s.type === 'tool' && names.includes(s.name) && s.status !== 'failed')
const FILTERS: { value: string; label: string; fits: (r: AiRunView) => boolean; none: string }[] = [
  { value: 'all', label: 'Everything', fits: () => true, none: '' },
  { value: 'sent', label: 'Wrote to someone', fits: r => !isTest(r) && did(r, ['send_sms', 'send_email']), none: 'It has not written to anyone yet.' },
  { value: 'you', label: 'Passed on to you', fits: r => !isTest(r) && did(r, ['notify_owner']), none: 'It has not passed anything on.' },
  { value: 'problem', label: 'Did not work', fits: r => r.status === 'failed' || r.status === 'skipped', none: 'Nothing went wrong.' },
  { value: 'test', label: 'Tests', fits: isTest, none: 'You have not tested it yet.' },
]
const MOST = 3
function Feed({ agent, report, onRun }: { agent: AgentView; report: AgentReport | undefined; onRun: (id: string) => void }) {
  const { data: pending } = useApprovals('pending'), { data: runs } = useAgentRuns(agent.id), flip = useFlip()
  const [filter, setFilter] = useState('all'), [all, setAll] = useState(false)
  const waiting = pending?.filter(a => a.agentId === agent.id) ?? [], left = report?.needsYou ?? [], off = agent.trigger.type !== 'manual' && !agent.enabled, noAi = agent.waits, { missed } = agent
  const { fits, none } = FILTERS.find(f => f.value === filter)!
  return (
    <section aria-label="Activity" className="@container min-w-0 rounded-lg border">
      <h2 className="flex h-12 items-center gap-2 px-4 font-semibold">Activity</h2>
      {off && (
        <div className="flex items-start gap-3 border-t bg-warning/8 px-4 py-3">
          <Power className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 flex-1"><p className="font-medium">It is off</p><p className="text-[13px] text-pretty text-muted-foreground">It does nothing by itself until you turn it on.</p></div>
          <Button size="sm" onClick={() => void flip(agent, true)}>Turn on</Button>
        </div>
      )}
      {!off && noAi && (agent.why ? <p className="border-t bg-muted px-4 py-3 text-[13px] text-pretty">{agent.why}</p> : <NeedNote name="agents" className="rounded-none border-t px-4" />)}
      {missed.length > 0 && (
        <div className="flex items-start gap-3 border-t bg-warning/8 px-4 py-3">
          <History className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 space-y-2.5">
            <div><p className="font-medium">{missed.length === 1 ? 'Somebody' : `${missed.length} people`} came while no AI could answer</p><p className="text-[13px] text-pretty text-muted-foreground">{new Intl.ListFormat('en').format(missed.length > 3 ? [...missed.slice(0, 3).map(p => p.name), `${missed.length - 3} more`] : missed.map(p => p.name))}. {noAi ? 'It can still look at them once one is.' : 'It sees everything that has happened since, and does nothing where it is settled.'}</p></div>
            {!noAi && <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => catchUp(agent.id, true)}>Look at {missed.length === 1 ? missed[0].name : 'them'} now</Button><Button size="sm" variant="ghost" onClick={() => catchUp(agent.id, false)}>Leave {missed.length === 1 ? 'it' : 'them'} to me</Button></div>}
          </div>
        </div>
      )}
      {waiting.length + left.length > 0 && (
        <div className="space-y-2.5 border-t bg-muted/30 p-3">
          <h3 className="flex items-center gap-2 px-1 text-[13px] font-medium">Needs you<span className="rounded-full bg-brand px-1.5 text-xs/5 text-brand-foreground tabular-nums">{waiting.length + left.length}</span></h3>
          {waiting.slice(0, MOST).map(a => <ApprovalCard key={a.id} approval={a} compact />)}
          {waiting.length > MOST && <Button size="sm" variant="ghost" asChild className="w-full"><Link to="/review">See all {waiting.length} that wait for your yes</Link></Button>}
          {left.slice(0, all ? undefined : MOST).map(h => <HandOver key={h.runId} item={h} onDone={() => markDone(agent.id, h.runId)} />)}
          {left.length > MOST && <Button size="sm" variant="ghost" className="w-full text-muted-foreground" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${left.length - MOST} more it passed on`}</Button>}
        </div>
      )}
      <div className="border-t">
        <div className="flex h-11 items-center gap-2 px-4"><h3 className="flex-1 text-[13px] font-medium">Latest</h3>{(runs?.length ?? 0) > 5 && <Select value={filter} onValueChange={setFilter}><SelectTrigger size="sm" aria-label="Show" className="-mr-2 border-0 shadow-none dark:bg-transparent"><SelectValue /></SelectTrigger><SelectContent align="end">{FILTERS.map(f => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent></Select>}</div>
        <AgentRuns key={filter} runs={runs?.filter(fits)} none={none} onOpen={onRun} />
      </div>
    </section>
  )
}
function HandOver({ item: h, onDone }: { item: AgentHandOver; onDone: () => void }) {
  return (
    <article className="rounded-lg border bg-card p-3.5">
      <div className="flex items-start gap-2"><UserRoundCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><p className="min-w-0 flex-1 font-medium text-pretty [overflow-wrap:anywhere]">{h.title}</p><span className="shrink-0 text-xs text-muted-foreground">{ago(h.at)}</span></div>
      <div className="mt-1 ml-6 space-y-2.5">
        {h.body && <p className="line-clamp-5 text-[13px] text-pretty whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">{h.body}</p>}
        {h.contactId && <p className="text-[13px]"><ContactLink id={h.contactId} name={h.contactName} /></p>}
        <div className="flex flex-wrap gap-2">{h.conversationId && <Button size="sm" variant="outline" asChild><Link to={`/conversations/${h.conversationId}`}><MessageSquare />Conversation</Link></Button>}<Button size="sm" variant="ghost" onClick={onDone}><Check />Mark as done</Button></div>
      </div>
    </article>
  )
}
