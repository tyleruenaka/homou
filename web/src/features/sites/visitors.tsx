import { useQuery } from '@tanstack/react-query'
import { ChartNoAxesColumn, ExternalLink, Globe, Info } from 'lucide-react'
import { toast } from 'sonner'
import { between, dayText, spanText } from '@shared/metrics'
import type { SiteStats, SiteView } from '@shared/sites'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyLink } from '@/features/calendar/booking-links'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { RankedBars, ReportCard, Stat, Stats, TimeBars, type Change, type Column, type Ranked, type Sheet } from '@/features/reports/parts'
import { buckets, perBucket, useReportRange } from '@/features/reports/range'
import { RangePicker } from '@/features/reports/range-picker'
import { useMay } from '@/features/records/assign'
import { api, qs, showError } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { patchSite } from './data'

const percent = (n: number) => `${Math.round(n * 100)}%`
const lasted = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)
function change(now: number, before: number, lessIsBetter = false): Change {
  if (!before || now === before) return null
  return { text: now >= before * 4 ? `${Math.round(now / before)}x` : percent(Math.abs(now - before) / before), up: now > before, better: now > before !== lessIsBetter }
}
const points = (now: SiteStats, before: SiteStats['before']): Change => { const gap = Math.round((now.bounce - before.bounce) * 100); return before.visits && now.visits && gap ? { text: `${Math.abs(gap)} pts`, up: gap > 0, better: gap < 0 } : null }

export default function Visitors({ site }: { site: SiteView }) {
  const range = useReportRange(), need = useNeed('websites'), may = useMay(), { from, to } = range, before = between(from, to).before
  const { data, error, isPlaceholderData, refetch } = useQuery({
    queryKey: ['site-stats', site.id, { from, to }], enabled: range.ready && !!site.live && !need.missing, placeholderData: old => old, refetchInterval: 60_000, retry: false,
    queryFn: () => api.get<SiteStats>(`/sites/${site.id}/stats${qs({ from, to })}`),
  })
  const turnOn = () => void patchSite(site.id, { settings: { stats: true } }).then(() => toast('Visitors are counted once you publish again'), showError), off = !site.settings.stats, none = !!data && !data.visits && !data.before.visits && !data.goals
  const switchOn = may('setup') && <Button size="sm" variant="outline" onClick={turnOn}>Turn it on</Button>
  if (!site.live) return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <NeedNote name="websites" className="mb-4" />
      <EmptyState icon={ChartNoAxesColumn} title="Nobody can visit this website yet" description="Publish it first. Then you see here how many people come, where they come from, what they look at and who calls, books or writes to you." />
    </div>
  )
  return (
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className={cn('space-y-4 transition-opacity', isPlaceholderData && 'opacity-60')} aria-busy={isPlaceholderData}>
        <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
          {data && !(none && off) && <p className="flex items-center gap-2 text-[13px] font-medium"><span className={cn('size-2 rounded-full', data.now ? 'bg-success' : 'bg-muted-foreground/40')} />{data.now ? `${plural(data.now, 'person', 'people')} on it now` : 'Nobody on it now'}</p>}
          <p className="mr-auto text-[13px] text-muted-foreground">{range.ready ? `${spanText(from, to)}${data?.before.visits ? `, compared with ${spanText(before.from, before.to)}` : ''}` : <Skeleton className="h-4 w-64" />}</p>
          <RangePicker range={range} allTime={false} onPick={r => { if (r.includes('..')) { const [a, b] = r.split('..'); range.setCustom(a, b) } else range.choose(r) }} />
        </div>
        {off && !none && <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg bg-muted px-3.5 py-3"><p className="min-w-52 flex-1 text-[13px]">Counting visitors is turned off for this website.</p>{switchOn}</div>}
        {!!data?.over?.length && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Info className="size-4 shrink-0" />More people came on {new Intl.ListFormat('en').format(data.over.map(dayText))} than Cloudflare's free plan lets us count, so the numbers of {data.over.length === 1 ? 'that day are' : 'those days are'} too low.</p>}
        {need.missing ? <NeedNote name="websites" /> : error && !data ? <EmptyState icon={ChartNoAxesColumn} title="The visitors could not be loaded" description={error.message}><Button variant="outline" onClick={() => refetch()}>Try again</Button></EmptyState>
          : !data ? <Waiting /> : none && off ? <EmptyState icon={ChartNoAxesColumn} title="Visitors are not counted" description="Counting is turned off for this website. It needs no cookies, and nobody can be recognized from it.">{switchOn}</EmptyState> : none ? <Nobody site={site} /> : <Numbers data={data} site={site} />}
      </div>
    </div>
  )
}

function Nobody({ site }: { site: SiteView }) {
  const url = site.url ?? site.live!.url, isNew = Date.now() - site.live!.at < 7 * 86_400_000
  return (
    <EmptyState icon={Globe} title={isNew ? 'Nobody has been here yet' : 'Nobody came in these dates'} description={isNew ? 'Your website is online and counting. Put the address where people look for you: your Google Business Profile, your email signature and your social media pages.' : 'Try a longer range. To bring people here, put the address in your Google Business Profile, your email signature and your social media pages.'}>
      <div className="flex flex-wrap justify-center gap-2"><CopyLink url={url} label="Copy the address" variant="outline" size="sm">Copy the address</CopyLink><Button asChild variant="ghost" size="sm"><a href={url} target="_blank" rel="noopener"><ExternalLink />Open the website</a></Button></div>
    </EmptyState>
  )
}

const plain = (label: string, key: string): Column => ({ label, value: r => r[key] }), VISITS = plain('Visits', 'visits'), SHARE: Column = { label: 'Share', value: r => r.share, text: r => percent(r.share) }
const listed = (name: string, first: string, rows: object[], ...more: Column[]): Sheet => ({ name, rows, columns: [plain(first, 'name'), VISITS, SHARE, ...more] })
const MOST = 8

function Numbers({ data, site }: { data: SiteStats; site: SiteView }) {
  const { before } = data, bars = buckets(data.from, data.to), days = perBucket(bars, data.days, ['visitors', 'views', 'goals'])
  const pageAt = (path: string) => site.pages.find(p => p.path === path), pages = data.pages.map(p => ({ ...p, path: p.name, name: pageAt(p.name)?.name ?? p.name, to: pageAt(p.name) && `/sites/${site.id}?view=design&page=${pageAt(p.name)!.id}` }))
  const ranked = (rows: SiteStats['sources']): Ranked[] => rows.slice(0, MOST).map(r => ({ name: r.name, value: r.visits, text: r.visits.toLocaleString(), tip: [['Visits', r.visits.toLocaleString()], ['Share', percent(r.share)]] }))
  const card = (title: string, first: string, explain: string, rows: SiteStats['sources'], empty: string, below?: string) => (
    <ReportCard title={title} explain={explain} empty={!rows.length && empty} sheet={listed(title, first, rows)}><RankedBars label={title} unit="Visits" rows={ranked(rows)} />{below && <p className="mt-2 text-[13px] text-muted-foreground">{below}</p>}</ReportCard>
  )
  const browsers = data.browsers.slice(0, 3).map(b => `${b.name} ${percent(b.share)}`)
  return (
    <>
      <Stats className="grid-cols-2 @xl:grid-cols-3 @4xl:grid-cols-6">
        <Stat label="Visitors" value={data.visitors.toLocaleString()} change={change(data.visitors, before.visitors)} explain="Different people on each day. Nobody is recognized for longer than a day, so someone who comes back tomorrow counts again. No cookies are used, and robots are left out." />
        <Stat label="Visits" value={data.visits.toLocaleString()} change={change(data.visits, before.visits)} explain="Each time someone comes to your website. After half an hour away, the next page is a new visit." />
        <Stat label="Page views" value={data.views.toLocaleString()} change={change(data.views, before.views)} explain="Every page that was opened, also the same one again." />
        <Stat label="Time per visit" value={data.visits ? lasted(data.seconds) : '–'} change={change(data.seconds, before.visits ? before.seconds : 0)} explain="How long they really looked at your pages on average. Time in another tab, or without touching anything for a minute, does not count." />
        <Stat label="Left right away" value={data.visits ? percent(data.bounce) : '–'} change={points(data, before)} explain="Visits that saw one page and did nothing there. Someone who read it to the end counts too, so this is never zero." />
        <Stat label="Got in touch" value={data.goals.toLocaleString()} change={change(data.goals, before.goals)} explain="Clicks on your phone number or email address, opened chats and booking pages, booked times and sent forms." />
      </Stats>
      {bars.length > 1 && (
        <ReportCard title="Visitors over time" explain="Different people on each day. Longer ranges add the days of a week or a month together." empty={!data.visitors && 'Nobody came in these dates.'} sheet={{ name: 'Visitors over time', rows: days, columns: [plain('When', 'title'), plain('Visitors', 'visitors'), plain('Page views', 'views'), plain('Got in touch', 'goals')] }}>
          <TimeBars label="Visitors over time" data={days} series={[{ key: 'visitors', label: 'Visitors', color: 'var(--chart-1)' }]} />
        </ReportCard>
      )}
      {!!data.live?.length && (
        <section aria-label="On it now" className="rounded-lg border px-4 py-3">
          <h3 className="font-medium">On it now</h3>
          <ul className="mt-1 divide-y">{data.live.map((l, i) => <li key={i} className="flex flex-wrap items-baseline gap-x-3 py-1.5 text-[13px]"><span className="min-w-0 truncate font-medium">{pageAt(l.page)?.name ?? l.page}</span><span className="text-muted-foreground">{[l.place, l.device, l.source === 'Direct' ? '' : `from ${l.source}`].filter(Boolean).join(' · ')}</span><span className="ml-auto text-muted-foreground tabular-nums">came {ago(l.at)}</span></li>)}</ul>
        </section>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <ReportCard title="Pages" explain="How many visits saw each page. Point at one to see the time people spent there." empty={!pages.length && 'No page was opened in these dates.'} sheet={{ name: 'Pages', rows: pages, columns: [{ label: 'Page', value: r => r.name, link: r => r.to }, plain('Address', 'path'), VISITS, plain('Page views', 'views'), { label: 'Time', value: r => r.seconds, text: r => lasted(r.seconds) }] }}>
          <RankedBars label="Pages" unit="Visits" rows={pages.slice(0, MOST).map(p => ({ name: p.name, value: p.visits, text: p.visits.toLocaleString(), to: p.to, tip: [['Address', p.path], ['Visits', p.visits.toLocaleString()], ['Page views', p.views.toLocaleString()], ['Time', lasted(p.seconds)]] }))} />
        </ReportCard>
        {card('Where they come from', 'Source', 'The website or app they came from. "Direct" is everyone who typed the address, used a bookmark or came from an app that does not say. Clicks on ads have a line of their own.', data.sources, 'No visits in these dates.')}
        <ReportCard title="How they got in touch" explain="Clicks to call only say that the number was tapped, not whether you talked." empty={!data.goalList.length && 'Nobody called, booked or wrote from the website in these dates. A button to call or a short form at the top of the page helps.'} sheet={{ name: 'How they got in touch', rows: data.goalList, columns: [{ label: 'What they did', value: r => r.name, link: r => r.to }, plain('Times', 'count')] }}>
          <RankedBars label="How they got in touch" unit="Times" rows={data.goalList.slice(0, MOST).map(g => ({ name: g.name, value: g.count, text: g.count.toLocaleString(), to: g.to }))} />
        </ReportCard>
        {card('Devices', 'Device', 'What they looked at your website with.', data.devices, 'No visits in these dates.', browsers.length ? `Browsers: ${browsers.join(', ')}` : undefined)}
        {card('Cities', 'City', 'Guessed from their internet connection. On a phone it can be a bigger city nearby.', data.cities, 'No city is known for these visits.')}
        {card('Countries', 'Country', 'Guessed from their internet connection.', data.countries, 'No country is known for these visits.')}
        {!!data.tags.length && card('Tagged links', 'Tag', 'Links that say where they were shared, with utm_campaign in the address. Good for telling two ads or newsletters apart.', data.tags, '')}
      </div>
    </>
  )
}

const Waiting = () => <><Skeleton className="h-20" /><Skeleton className="h-60" /><div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-56" />)}</div></>
