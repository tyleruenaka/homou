import { ChartNoAxesColumn } from 'lucide-react'
import { Link } from 'react-router'
import type { FormStats, FormView } from '@shared/forms'
import { SAVES } from '@shared/form-kit/rules'
import { ALL_TIME } from '@shared/metrics'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { RankedBars, ReportCard, Stat, Stats, TimeBars } from '@/features/reports/parts'
import { buckets, perBucket, PRESETS, useReportRange } from '@/features/reports/range'
import { duration, plural } from '@/lib/format'
import { useFormStats } from './data'
import { stepName } from './content'

const share = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : '')
export function Results({ form }: { form: FormView }) {
  const span = useReportRange(ALL_TIME, true), { data, error, refetch, isPlaceholderData } = useFormStats(form.id, span.range), nothing = data && !data.views && !data.starts && !data.answers
  return (
    <div className="@container space-y-4">
      <div className="flex min-h-8 flex-wrap items-center gap-2">
        <Select value={span.range} onValueChange={span.choose}>
          <SelectTrigger size="sm" aria-label="Dates" className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={ALL_TIME}>All time</SelectItem>{PRESETS.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {error && !data ? <EmptyState icon={ChartNoAxesColumn} title="The numbers did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
        : !data ? <div className="space-y-4"><Skeleton className="h-22" /><Skeleton className="h-60" /><Skeleton className="h-60" /></div>
        : nothing ? <EmptyState icon={ChartNoAxesColumn} title={span.all ? 'Nothing to count yet' : 'Nothing in these dates'} description={!form.live ? 'Once the form is published and somebody opens it, you see here how many finish it and what they answered.' : 'As soon as somebody opens the form, you see here how many finish it and what they answered.'}>{!span.all ? <Button variant="outline" onClick={() => span.choose(ALL_TIME)}>Show all time</Button> : form.live ? <Button variant="outline" asChild><Link to="?view=share">Share it</Link></Button> : null}</EmptyState>
        : <div className={isPlaceholderData ? 'space-y-4 opacity-60 transition-opacity' : 'space-y-4 transition-opacity'} aria-busy={isPlaceholderData}><Numbers s={data} form={form} from={span.all ? data.days[0]?.day ?? span.from : span.from} to={span.to} /></div>}
    </div>
  )
}

function Numbers({ s, form, from, to }: { s: FormStats; form: FormView; from: string; to: string }) {
  const list = perBucket(buckets(from, to), s.days, ['answers']), steps = s.steps.length > 1 ? s.steps.slice(1) : []
  const way = [{ name: 'Opened it', n: s.views }, { name: 'Started', n: s.starts }, ...steps.map((x, i) => ({ name: `Got to "${x.title || stepName(form.content, i + 1)}"`, n: x.reached })), { name: 'Sent it', n: s.answers }].reduceRight<{ name: string; n: number }[]>((all, x) => [{ ...x, n: Math.max(x.n, all[0]?.n ?? 0) }, ...all], []), worst = way.slice(1).reduce((a, x, i) => (way[i].n - x.n > a.lost ? { lost: way[i].n - x.n, at: i } : a), { lost: 0, at: -1 })
  const drawn = s.questions.filter(q => CHOICES.includes(q.type) && q.values.length), written = s.questions.filter(q => !drawn.includes(q) && !(q.type in SAVES) && !['accept', 'address'].includes(q.type) && q.total)
  return (
    <>
      <Stats className="grid-cols-2 @xl:grid-cols-4">
        <Stat label="Opened it" value={s.views.toLocaleString()} explain="How often the form was on somebody's screen." />
        <Stat label="Started" value={s.starts.toLocaleString()} note={s.views ? `${share(s.starts, s.views)} of those who opened it` : undefined} explain="Whoever filled in at least one question." />
        <Stat label="Sent it" value={s.answers.toLocaleString()} note={s.starts ? `${share(s.answers, s.starts)} of those who started` : undefined} explain="Finished forms that are in your CRM." />
        <Stat label="Time it takes" value={s.seconds ? duration(s.seconds) : '–'} note={s.seconds ? 'Half of them are faster' : undefined} explain="From the first question to sending it." />
      </Stats>
      <div className="grid gap-4 @4xl:grid-cols-2">
        <ReportCard title="Answers over time" explain="Finished forms, by the day they were sent." empty={!s.answers && 'Nobody has sent it in these dates.'} sheet={{ name: 'Answers', columns: [{ label: 'When', value: r => r.title }, { label: 'Answers', value: r => r.answers }], rows: list }}>
          <TimeBars label="Answers over time" data={list} series={[{ key: 'answers', label: 'Answers', color: 'var(--chart-1)' }]} />
        </ReportCard>
        <ReportCard title="Where people stop" explain="How many got how far. The biggest drop is where it is worth making the form easier." sheet={{ name: 'Where people stop', columns: [{ label: 'How far', value: r => r.name }, { label: 'People', value: r => r.n }], rows: way }}>
          <RankedBars label="Where people stop" unit="People" rows={way.map((x, i) => ({ name: x.name, value: x.n, text: x.n.toLocaleString(), tip: [['People', x.n.toLocaleString()], ...(i && way[i - 1].n ? [['Of those before', share(x.n, way[i - 1].n)] as [string, string]] : [])] }))} />
          {worst.lost > 0 && s.views >= 10 && <p className="mt-2 text-[13px] text-pretty text-muted-foreground">Most people leave after "{way[worst.at].name}": {plural(worst.lost, 'person', 'people')}.</p>}
        </ReportCard>
      </div>
      {drawn.length > 0 && <div className="grid gap-4 @4xl:grid-cols-2">{drawn.map(q => <Question key={q.id} q={q} of={s.answers} />)}</div>}
      {written.length > 0 && (
        <section aria-label="In their own words" className="rounded-lg border px-4 py-3">
          <h3 className="mb-1 font-medium">In their own words</h3>
          <ul className="divide-y">{written.map(q => <li key={q.id} className="flex items-baseline gap-4 py-2"><span className="min-w-0 flex-1 truncate" title={q.label}>{nameOf(q)}</span><span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{said(q, s.answers)}</span></li>)}</ul>
          <Link to={`/forms/${form.id}?view=answers`} className="mt-1 inline-block rounded text-[13px] text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">Read them</Link>
        </section>
      )}
    </>
  )
}

const CHOICES = ['select', 'choice', 'choices', 'yesno', 'rating', 'scale']
type Asked = FormStats['questions'][number]
const nameOf = (q: Asked) => q.label.trim() || 'Question without words'
const said = (q: Asked, of: number) => [q.average != null && `${q.average.toLocaleString(undefined, { maximumFractionDigits: 1 })} on average`, plural(q.total, 'answer'), of > q.total && `${(of - q.total).toLocaleString()} left it empty`].filter(Boolean).join(', ')
function Question({ q, of }: { q: Asked; of: number }) {
  const name = nameOf(q)
  return (
    <ReportCard title={name} explain={q.type === 'choices' ? 'People could pick several, so the shares add up to more than 100%.' : 'How often each answer was picked.'} sheet={{ name, columns: [{ label: 'Answer', value: r => r.label }, { label: 'People', value: r => r.count }, { label: 'Share', value: r => share(r.count, q.total) }], rows: q.values }}>
      <p className="mb-2 text-[13px] text-muted-foreground">{said(q, of)}</p>
      <RankedBars label={name} unit="People" rows={q.values.map(v => ({ name: v.label, value: v.count, text: v.count ? `${v.count.toLocaleString()}, ${share(v.count, q.total)}` : '0', tip: [['People', v.count.toLocaleString()], ['Share', share(v.count, q.total) || '0%']] }))} />
    </ReportCard>
  )
}
