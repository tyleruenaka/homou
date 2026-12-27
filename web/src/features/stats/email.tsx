import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { CartesianGrid, Line, LineChart, XAxis } from 'recharts'
import { toast } from 'sonner'
import { DEFAULT_EMAIL, INTEREST_LABELS, ONLY_INTERESTED, type AutomationStats, type EmailReport, type EmailStats } from '@shared/campaigns'
import type { WorkflowSummary } from '@shared/views'
import { emailSteps, threadOf, wordingsOf } from '@shared/workflows'
import { ValueAxis } from '@/components/app/value-axis'
import { ChartContainer, ChartTooltip } from '@/components/ui/chart'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Explain, RankedBars, ReportCard, Stats, type Change, type Column, type Sheet } from '@/features/reports/parts'
import { buckets, perBucket } from '@/features/reports/range'
import { useGo, useNeed } from '@/features/needs/use-need'
import { patchWorkflow } from '@/features/workflows/data'
import { DAY_NAME, leader, percent, plain, WEEK } from '@/features/workflows/email-text'
import { say } from '@/features/workflows/parts'
import { useSearchParams } from '@/hooks/use-search-params'
import { money, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Activity, KINDS } from './activity'
import { Both, Count, countChange, people, StepName, StepTable, Tile } from './parts'

// ---- The numbers ----

type Key = keyof EmailStats
const BASE = { opened: 'openable', clicked: 'clickable' } as const
/** Some of these emails count opens, or clicks. Nothing that happened is ever hidden. */
export const counts = (s: EmailStats, what: keyof typeof BASE) => s[BASE[what]] > 0 || s[what] > 0
/** `workflow`: about one automation. Without it, about many. */
export function EmailTiles({ now, before, workflow, currency }: { now: EmailStats; before: EmailStats | null; workflow?: WorkflowSummary; currency: string }) {
  /** A rate moves in points. Too little to compare says nothing. */
  const points = (key: Key, of: Key, lessIsBetter: boolean): Change => {
    if (!before?.[of] || !now[of] || now[key] > now[of] || before[key] > before[of]) return null
    const gap = Math.round((now[key] / now[of] - before[key] / before[of]) * 1000) / 10
    return gap ? { text: `${Math.abs(gap)} pts`, up: gap > 0, better: gap > 0 !== lessIsBetter } : null
  }
  const change = (key: Key) => (before ? countChange(now[key], before[key]) : null)
  const rate = (label: string, key: Key, explain: string, { of = 'contacted', lessIsBetter = false }: { of?: Key; lessIsBetter?: boolean } = {}) => {
    const n = now[key], count = of === 'sent' ? plural(n, 'email') : people(n), part = percent(n, now[of])
    // Answers this week to emails of last week can be more than what went out this week.
    if (n > now[of]) return <Tile key={label} label={label} value={n.toLocaleString()} note="also from earlier emails" explain={explain} />
    return <Tile key={label} label={label} value={part ?? '–'} note={part && of !== 'contacted' && of !== 'sent' && now[of] < now.contacted ? `${n.toLocaleString()} of ${people(now[of])}` : count} explain={explain} change={points(key, of, lessIsBetter)} />
  }
  const watched = (label: string, key: keyof typeof BASE, setting: 'trackOpens' | 'trackClicks', explain: string) => {
    const on = workflow?.settings.email?.[setting]
    if (counts(now, key) || (workflow ? on && !now.contacted : !now.contacted)) return rate(label, key, explain, { of: BASE[key] })
    return <Tile key={label} label={label} explain={`${label === 'Opened' ? 'Opens' : 'Clicks'} only show when tracking is on, because it can push emails toward the spam folder.`} value={<span className="text-base font-medium text-muted-foreground">Not tracked</span>} note={workflow ? <TurnOn workflow={workflow} setting={setting} /> : 'No email here tracks them'} />
  }
  return (
    <Stats className="grid-cols-2 @xl:grid-cols-5">
      <Tile label="Contacted" value={now.contacted.toLocaleString()} note={plural(now.sent, 'email')} explain="Everyone who got at least one email. Follow-ups are in the number of emails." change={change('contacted')} />
      {watched('Opened', 'opened', 'trackOpens', 'People who opened at least one email, out of everyone who got one that tracks opens. Opens by mail systems and scanners are left out where they can be told apart.')}
      {rate('Replied', 'replied', 'People who wrote back, out of everyone contacted. Automatic replies, such as out of office, are not in here.')}
      {rate('Interested', 'positive', 'People who wrote back and whose reply is labelled Interested, Wants to meet or Has a question, out of everyone contacted.')}
      <Tile label="Opportunities" value={now.opportunities.toLocaleString()} note={money(now.opportunityCents, currency)} explain="People with an opportunity that was added after an email reached them, and what it is worth. It counts for the last one that reached them before, for 90 days." change={change('opportunities')} />
      {watched('Clicked', 'clicked', 'trackClicks', 'People who clicked a link, out of everyone who got an email that tracks clicks.')}
      {rate('Bounced', 'bounced', 'Emails that bounced, out of all emails sent. Keep this under 2%.', { of: 'sent', lessIsBetter: true })}
      {rate('Unsubscribed', 'unsubscribed', 'People who asked not to be emailed again, by link, in their mail app or in a reply. They never are.', { lessIsBetter: true })}
      <Tile label="Meetings" value={now.meetings.toLocaleString()} note={now.contacted && now.meetings <= now.contacted ? `${percent(now.meetings, now.contacted)} of people` : 'Booked so far'} explain="People who booked an appointment after an email reached them. Cancelled ones do not count." change={change('meetings')} />
      <Tile label="Won" value={now.won.toLocaleString()} note={money(now.wonCents, currency)} explain="People whose opportunity was won, by the day it was won." change={change('won')} />
    </Stats>
  )
}
/** Says why nothing is counted, and puts it right with one click where that is possible. */
function TurnOn({ workflow: w, setting }: { workflow: WorkflowSummary; setting: 'trackOpens' | 'trackClicks' }) {
  const style = 'rounded text-left text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring', cloud = useNeed('opens_clicks'), go = useGo(), email = { ...DEFAULT_EMAIL, ...w.settings.email }, opens = setting === 'trackOpens'
  /** Plain text cannot count opens, so the first email keeps its formatting from then on. */
  const start = async () => {
    const plain = opens && email.textOnly === 'first'
    if (await patchWorkflow(w.id, { settings: { email: { [setting]: true, ...(plain && { textOnly: 'off' }) } } })) toast(`${opens ? 'Opens' : 'Clicks'} are tracked from now on`, { description: plain ? 'The first email keeps its formatting for that.' : undefined, action: { label: 'Undo', onClick: () => void patchWorkflow(w.id, { settings: { email: { [setting]: false, textOnly: email.textOnly } } }) } })
  }
  if (!email[setting]) return <button type="button" className={style} onClick={() => void start()}>Track them from now on</button>
  if (opens && email.textOnly !== 'off') return <Link to="?tab=settings#look" className={style}>{email.textOnly === 'all' ? 'Its emails are plain text' : 'Its first email is plain text'}</Link>
  if (cloud.missing) return <button type="button" className={style} onClick={() => go('opens_clicks')}>{cloud.action}</button>
  return <>From the next email on</>
}

// ---- Over time ----

const LINES = [{ key: 'sent', label: 'Emails sent', color: 'var(--chart-1)' }, { key: 'opened', label: 'Opened', color: 'var(--chart-3)' }, { key: 'replied', label: 'Replied', color: 'var(--chart-2)' }] as const
export function Trend({ r, from, to }: { r: EmailReport; from: string; to: string }) {
  const [hidden, setHidden] = useState<string[]>([])
  const usable = LINES.filter(l => l.key !== 'opened' || counts(r.totals, 'opened')), shown = usable.filter(l => !hidden.includes(l.key))
  const rows = perBucket(buckets(from, to), r.byDay, ['sent', 'opened', 'replied', 'positive', 'bounced'])
  const columns: Column[] = [{ label: 'When', value: x => x.title }, ...usable.map(l => ({ label: l.label, value: (x: any) => x[l.key] })), { label: 'Interested', value: x => x.positive }, { label: 'Bounced', value: x => x.bounced }]
  const toggle = (key: string) => setHidden(hidden.includes(key) ? hidden.filter(h => h !== key) : shown.length > 1 ? [...hidden, key] : hidden)
  return (
    <ReportCard title="Over time" explain="Each open and reply is counted on the day it happened. Click a name to hide or show its line." sheet={{ name: 'Over time', rows, columns }} empty={!r.totals.sent && !r.byDay.some(d => d.opened || d.replied || d.bounced) && 'Nothing was sent in this time.'}>
      <div className="mb-1 flex flex-wrap gap-x-1 gap-y-0.5" role="group" aria-label="Lines">
        {usable.map(l => { const on = !hidden.includes(l.key); return <button key={l.key} type="button" aria-pressed={on} title={on ? `Hide ${l.label.toLowerCase()}` : `Show ${l.label.toLowerCase()}`} onClick={() => toggle(l.key)} className={cn('flex h-6 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground outline-none first:-ml-1.5 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', !on && 'line-through opacity-60')}><span className="h-0.5 w-3 rounded-full" style={{ background: on ? l.color : 'currentColor' }} />{l.label}</button> })}
      </div>
      <figure aria-label="Emails sent, opened and replied to over time">
        <ChartContainer config={{}} className="aspect-auto h-52 w-full">
          <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} interval="preserveStartEnd" />
            <ValueAxis allowDecimals={false} tickFormatter={(n: number) => n.toLocaleString()} />
            <ChartTooltip cursor={{ stroke: 'var(--border)' }} isAnimationActive={false} content={({ active, payload }) => {
              const row = active && (payload?.[0]?.payload as (typeof rows)[number] | undefined)
              return row ? <div className="grid min-w-36 gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-md"><p className="font-medium">{row.title}</p>{shown.map(l => <p key={l.key} className="flex items-center gap-2 text-muted-foreground"><span className="h-0.5 w-3 rounded-full" style={{ background: l.color }} />{l.label}<span className="ml-auto pl-3 font-medium text-foreground tabular-nums">{row[l.key].toLocaleString()}</span></p>)}</div> : null
            }} />
            {shown.map(l => <Line key={l.key} dataKey={l.key} type="linear" stroke={l.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dot={rows.length === 1 ? { r: 4, fill: l.color, strokeWidth: 0 } : false} activeDot={{ r: 4, fill: l.color, stroke: 'var(--background)', strokeWidth: 2 }} isAnimationActive={false} />)}
          </LineChart>
        </ChartContainer>
      </figure>
    </ReportCard>
  )
}

// ---- Email by email ----

export function EmailSteps({ report: { steps }, unsent, workflow, currency }: { report: EmailReport; unsent?: AutomationStats['unsent']; workflow: WorkflowSummary; currency: string }) {
  if (!steps.length) return null
  const testing = steps.some(s => s.variants.filter(v => v.contacted).length > 1), ahead = new Map(steps.map(s => [s.stepId, leader(s.variants)])), decided = [...ahead.values()].some(Boolean), draft = new Map(emailSteps(workflow.draft).map(e => [e.step.id, e.step]))
  const reply = (stepId: string) => { const step = draft.get(stepId); return !!step && threadOf(workflow.draft, step) === 'reply' }
  /** The wordings of a reply have no subject, so they are told apart by how they begin. */
  const words = (stepId: string, wordingId: string, subject: string) => { const step = draft.get(stepId); return say(subject) || (step ? say(plain(wordingsOf(step).find(w => w.id === wordingId)?.html ?? '')).slice(0, 90) : '') }
  const seen = (s: EmailStats) => (s.contacted && !counts(s, 'opened') ? <span className="text-xs text-muted-foreground">Not tracked</span> : <Both n={s.opened} of={s.openable} />)
  return (
    <StepTable title="Email by email" explain="A reply counts for the email it replies to. Shares are out of the people who got that email." first="Email" note={[unsent && `${plural(unsent.emails, 'email')} did not go out${unsent.same ? '' : '. Most often'}: ${unsent.why}. Open someone under People to see it step by step.`, testing && !decided && 'Too close to say which wording is better. That usually takes a few hundred people each.'].filter(Boolean).join(' ')}
      columns={[
        { label: 'Got it', explain: 'People who got this email.', cell: s => <Count n={s.contacted} /> }, { label: 'Opened', explain: 'People who opened it, out of those whose email tracks opens.', cell: seen }, { label: 'Replied', explain: 'People who replied to this email. Automatic replies are left out.', cell: s => <Both n={s.replied} of={s.contacted} /> },
        { label: 'Interested', explain: 'People whose reply to it is labelled Interested, Wants to meet or Has a question.', cell: s => <Both n={s.positive} of={s.contacted} /> }, { label: 'Opportunities', explain: 'People whose opportunity was added after this email, the last thing that had reached them.', cell: s => <span title={s.opportunityCents ? money(s.opportunityCents, currency) : undefined}><Count n={s.opportunities} /></span> },
        { label: 'Meetings', explain: 'People who booked after this email.', cell: s => <Count n={s.meetings} /> }, { label: 'Won', explain: 'People whose opportunity was won, when this email was the last thing that had reached them before it was added.', cell: s => <span title={s.wonCents ? money(s.wonCents, currency) : undefined}><Count n={s.won} /></span> },
      ]}
      rows={steps.map(s => ({
        key: s.stepId, row: s as EmailStats, name: <StepName workflow={workflow} stepId={s.stepId} name={s.name} removed={s.removed} detail={reply(s.stepId) ? 'Same thread' : s.variants.length > 1 ? undefined : say(s.variants[0]?.subject ?? '')} />,
        sub: s.variants.length < 2 ? undefined : s.variants.map(v => ({ key: v.variantId, row: v as EmailStats, quiet: v.off, name: <span className="flex min-w-0 items-baseline gap-2"><span className="w-3 shrink-0 font-medium">{v.letter}</span><Wording workflow={workflow} stepId={s.stepId} wordingId={v.variantId} removed={s.removed || v.removed} text={words(s.stepId, v.variantId, v.subject)} />{(v.off || v.removed) && <span className="shrink-0 text-xs">{v.removed ? 'Deleted' : 'Off'}</span>}{ahead.get(s.stepId) === v.variantId && <Ahead />}</span> })),
      }))} />
  )
}
export const Ahead = () => <span title="More replies than the others, and too clear to be chance" className="shrink-0 self-center rounded-md bg-brand-soft px-1.5 text-xs font-medium text-brand">Ahead</span>
function Wording({ workflow, stepId, wordingId, removed, text }: { workflow: WorkflowSummary; stepId: string; wordingId: string; removed?: boolean; text: string }) {
  const navigate = useNavigate()
  return <button type="button" disabled={removed} title={text} onClick={() => void navigate(`/workflows/${workflow.id}?step=${encodeURIComponent(stepId)}&w=${encodeURIComponent(wordingId)}`)} className="min-w-0 truncate rounded text-left text-muted-foreground outline-none enabled:hover:underline focus-visible:ring-2 focus-visible:ring-ring">{text || 'No text'}</button>
}

// ---- What they said ----

const labelOf = (a: EmailReport['interests'][number]) => (a.interest ? INTEREST_LABELS[a.interest] : 'No label yet')
export function Answers({ interests, workflow }: { interests: EmailReport['interests']; workflow?: WorkflowSummary }) {
  const answers = interests.filter(i => i.count).toSorted((a, b) => b.count - a.count)
  return (
    <ReportCard title="What replies say" explain="Every person who replied, by the label on their reply. Change a label under People and this follows." empty={!answers.length && 'No replies yet.'} sheet={{ name: 'Replies', rows: answers, columns: [{ label: 'Label', value: a => labelOf(a) }, { label: 'People', value: a => a.count }] }}>
      <RankedBars label="Replies by label" unit="People" rows={answers.map(a => ({ name: labelOf(a), value: a.count, text: a.count.toLocaleString(), to: workflow && a.interest ? `/workflows/${workflow.id}?tab=people&show=${a.interest === 'interested' ? ONLY_INTERESTED : a.interest}` : undefined }))} />
    </ReportCard>
  )
}

// ---- When people answer ----

/** "10 AM", every third hour. */
const hourText = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
export function Hours({ times }: { times: EmailReport['replyTimes'] }) {
  const total = times.reduce((n, t) => n + t.count, 0), at = new Map(times.map(t => [`${t.day}-${t.hour}`, t.count])), most = Math.max(1, ...times.map(t => t.count))
  const used = times.filter(t => t.count).map(t => t.hour), first = Math.min(7, ...used), last = Math.max(19, ...used), hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const sum = <T,>(pick: (t: EmailReport['replyTimes'][number]) => T) => [...Map.groupBy(times, pick)].map(([k, list]) => ({ k, n: list.reduce((n, t) => n + t.count, 0) })).sort((a, b) => b.n - a.n)
  const bestDay = sum(t => t.day)[0], bestHour = sum(t => t.hour)[0]
  const sheet: Sheet = { name: 'When people reply', rows: times.filter(t => t.count).toSorted((a, b) => b.count - a.count), columns: [{ label: 'When', value: t => `${DAY_NAME[t.day as keyof typeof DAY_NAME]}, ${hourText(t.hour)}` }, { label: 'Replies', value: t => t.count }] }
  return (
    <ReportCard title="When people reply" explain="The hour and weekday replies came in, in your timezone. Sending a little before the darkest spots helps." empty={!total && 'No replies yet.'} sheet={sheet}>
      <p className="mb-3 text-[13px] text-muted-foreground">{total < 10 ? `Only ${plural(total, 'reply', 'replies')} so far, so this can still change.` : <>Most replies come on <span className="text-foreground">{DAY_NAME[bestDay.k]}</span> and around <span className="text-foreground">{hourText(bestHour.k)}</span>.</>}</p>
      <figure aria-label="Replies by weekday and hour" className="grid gap-0.5 text-xs text-muted-foreground" style={{ gridTemplateColumns: `2.25rem repeat(${hours.length}, minmax(0, 1fr))` }}>
        {WEEK.map(d => [
          <span key={d} className="flex h-5 items-center">{DAY_NAME[d].slice(0, 3)}</span>,
          ...hours.map(h => { const n = at.get(`${d}-${h}`) ?? 0; return <span key={`${d}${h}`} title={`${DAY_NAME[d]}, ${hourText(h)}: ${plural(n, 'reply', 'replies')}`} className="h-5 rounded-[3px] bg-muted hover:ring-2 hover:ring-foreground/30" style={n ? { background: `color-mix(in oklab, var(--chart-1) ${Math.round(25 + (n / most) * 75)}%, var(--background))` } : undefined} /> }),
        ])}
        <span />
        {hours.map((h, i) => <span key={h} className="overflow-visible pt-1 whitespace-nowrap">{i % 3 === 0 && i < hours.length - 1 ? hourText(h) : ''}</span>)}
      </figure>
    </ReportCard>
  )
}

const SHARE = 'w-[5.5rem] px-2 py-2 text-right tabular-nums last:pr-4'
export function Mailboxes({ rows }: { rows: EmailReport['mailboxes'] }) {
  return (
    <section aria-label="Mailboxes" className="min-w-0 self-start rounded-lg border">
      <h3 className="flex items-center gap-1.5 px-4 pt-3 font-medium">Mailboxes<Explain about="Mailboxes">How each mailbox does. One with far fewer replies or more bounces than the others may be landing in spam.</Explain></h3>
      {!rows.length ? <p className="px-4 pt-2 pb-4 text-[13px] text-muted-foreground">Nothing was sent in this time.</p> : (
        <table className="w-full table-fixed text-[13px]">
          <thead><tr className="border-b">{['Mailbox', 'Sent', 'Replied', 'Bounced'].map((h, i) => <th key={h} className={cn('text-xs font-medium text-muted-foreground', i ? SHARE : 'py-2 pl-4 text-left')}>{h}</th>)}</tr></thead>
          <tbody>{rows.map(m => <tr key={m.mailboxId} className="border-b last:border-b-0"><td className="truncate py-2 pl-4" title={m.email}>{m.email}</td><td className={SHARE}>{m.sent.toLocaleString()}</td><td className={SHARE}>{m.replied > m.contacted ? m.replied.toLocaleString() : percent(m.replied, m.contacted) ?? '–'}</td><td className={cn(SHARE, m.sent > 20 && m.bounced / m.sent > 0.03 && 'text-destructive')}>{m.bounced > m.sent ? m.bounced.toLocaleString() : percent(m.bounced, m.sent) ?? '–'}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  )
}
export function Feed({ workflowId }: { workflowId: string }) {
  const [params, setParams] = useSearchParams(), navigate = useNavigate(), type = KINDS.find(k => k.value === params.get('activity'))?.value ?? ''
  const set = (v: string) => setParams(p => { if (v) p.set('activity', v); else p.delete('activity'); return p }, { replace: true })
  return (
    <section aria-label="Activity" className="min-w-0 rounded-lg border">
      <div className="flex items-center justify-between gap-2 px-4 pt-3"><h3 className="font-medium">Activity</h3>
        <Select value={type || 'all'} onValueChange={v => set(v === 'all' ? '' : v)}><SelectTrigger size="sm" aria-label="Show" className="h-7 w-36 text-[13px]"><SelectValue /></SelectTrigger><SelectContent align="end">{KINDS.map(k => <SelectItem key={k.value} value={k.value || 'all'}>{k.label}</SelectItem>)}</SelectContent></Select>
      </div>
      <div className="max-h-96 overflow-y-auto px-4 pt-2 pb-3"><Activity workflowId={workflowId} type={type} onOpen={a => void navigate(a.conversationId ? `/conversations/${a.conversationId}?view=all` : `/contacts/${a.contactId}`)} /></div>
    </section>
  )
}
/** Everything about the emails that is not a number on top or a line per email. */
export function EmailDetails({ report: r, workflow }: { report: EmailReport; workflow?: WorkflowSummary }) {
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2"><Answers interests={r.interests} workflow={workflow} /><Hours times={r.replyTimes} /></div>
      <div className={cn('grid gap-4', workflow && 'lg:grid-cols-2')}><Mailboxes rows={r.mailboxes} />{workflow && <Feed workflowId={workflow.id} />}</div>
    </>
  )
}
