import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { format, isBefore, set, startOfDay, startOfToday, startOfTomorrow } from 'date-fns'
import { ArrowUpRight, Building2, CalendarClock, Check, CheckCheck, ChevronRight, Circle, CircleCheck, FlaskConical, Globe, Mail, MessageSquare, MoreHorizontal, PanelsTopLeft, Phone, Sparkles, Users, Video, X, type LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { TOPICS, type Connection } from '@shared/connections'
import type { HomeView } from '@shared/metrics'
import { lookUp, NEEDS, type NeedKey, type NeedStates } from '@shared/needs'
import { FIRST_ID, type Whose } from '@shared/team'
import type { Condition, MessageView, TaskView } from '@shared/types'
import type { TodayView } from '@shared/views'
import { BrandLogo, CONNECTION_BRAND } from '@/components/app/brand-logo'
import { ContactAvatar, ContactLink } from '@/components/app/contact'
import { Page } from '@/components/app/page'
import { PersonAvatar, PersonFilter, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/ui/kbd'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { SuggestedReply } from '@/features/ai/suggested-reply'
import { WaitingDraft } from '@/features/ai/waiting-draft'
import { usePractice } from '@/features/ai/data'
import { useAppointmentActions } from '@/features/calendar/data'
import { asHtml, fillMessage, plainText, withoutTags } from '@/features/conversations/data'
import { getDraft, patchDraft } from '@/features/conversations/drafts'
import { askFor } from '@/features/needs/ask'
import { NeedsLine, WaitingNotes } from '@/features/needs/line'
import { useGo, useNeed, useWaiting } from '@/features/needs/use-need'
import { usePhone } from '@/features/phone/phone-provider'
import { HoldNotice } from '@/features/settings/hold'
import { SampleNotice } from '@/features/settings/sample'
import { hasTime } from '@/features/tasks/parse'
import { TaskCheck } from '@/features/tasks/task-check'
import { TaskMenu } from '@/features/tasks/task-menu'
import { useTaskRows } from '@/features/tasks/tasks'
import { useNow } from '@/hooks/use-now'
import { api, qs, showError } from '@/lib/api'
import { dayLabel, money, moneyShort, phoneText, plural, timeLabel, waited } from '@/lib/format'
import { keys } from '@/lib/keys'
import { NEED_STATES, queryClient, useAccount, useConnections, useMe, usePref, useWhose } from '@/lib/queries'
import { cn } from '@/lib/utils'

type Waiting = TodayView['waiting'][number]
const TODAY = ['dashboard', 'today']
const FIRST = 5

/** The opening says it in the same words, and hands them over to this page. */
export const greeting = (hour: number) => (hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening')

export default function HomePage() {
  const now = useNow()
  const me = useMe(), whose = useWhose('home', 'me'), { who } = whose
  const { data, isPending, isPlaceholderData, error, refetch } = useQuery({ queryKey: [...TODAY, startOfDay(now).getTime(), ...(who ? [who] : [])], queryFn: () => api.get<HomeView>(`/reports/today${qs({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, who })}`), placeholderData: (old, last) => (last?.queryKey[2] === startOfDay(now).getTime() ? old : undefined) })
  const { data: account } = useAccount()
  const first = (me && !me.alone ? me.name : account?.ownerName)?.trim().split(/\s+/)[0]
  return (
    <Page title="Home" whose={me && !me.alone && <PersonFilter value={whose.value} onChange={whose.setValue} />}>
      <div data-film="home" className="@container space-y-6">
        <header>
          <p className="text-muted-foreground">{format(now, 'EEEE, MMMM d')}</p>
          <h2 data-film="hello" className="text-2xl font-semibold tracking-tight">{greeting(new Date(now).getHours())}{first ? `, ${first}` : ''}</h2>
          {data && <><Brief today={data} whose={whose.value} />{data.practiced && me?.role === 'owner' && <PracticeNotice />}</>}
          <SampleNotice />
          <HoldNotice />
        </header>
        {data ? <div className={cn('space-y-6 transition-opacity', isPlaceholderData && 'opacity-60')} aria-busy={isPlaceholderData}><Today data={data} whose={whose.value} onEverybody={() => whose.setValue('all')} /></div> : isPending ? <HomeSkeleton /> : <div className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3"><p className="min-w-0 flex-1">Your day could not be loaded. {error?.message}</p><Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button></div>}
      </div>
    </Page>
  )
}

function Today({ data, whose, onEverybody }: { data: HomeView; whose: Whose; onEverybody: () => void }) {
  const { waiting, tasks, appointments, stalled } = data, me = useMe()
  // With only made-up people in it, setting up is what there is to do.
  const exploring = useAccount().data?.sampleLoaded === true
  const none = [!waiting.length && 'nobody waiting for a reply', !appointments.length && 'no appointments today', !tasks.length && 'no tasks due', !stalled.length && 'no opportunities sitting still'].filter(Boolean) as string[]
  const busy = none.length < 4
  // One column on a phone, in order of urgency. On a wide screen people and tasks sit on the left.
  const left = [waiting.length > 0 && <WaitingList key="w" rows={waiting} total={data.waitingTotal} whose={whose} />, tasks.length > 0 && <TaskRows key="t" rows={tasks} whose={whose} />].filter(Boolean)
  const setup = me && me.role !== 'owner' ? <OwnSetup key="u" steps={data.setup} /> : data.setup.length > 0 && <Setup key="u" steps={data.setup} first={exploring} />
  const right = [exploring && setup, appointments.length > 0 && <AppointmentRows key="a" rows={appointments} whose={whose} />, stalled.length > 0 && <StalledRows key="s" rows={stalled} whose={whose} />, !exploring && setup].filter(Boolean)
  return (
    <>
      {Object.values(data.counts).some(n => n > 0) && <Numbers counts={data.counts} whose={whose} />}
      {busy ? (
        <div className={cn('grid items-start gap-6', left.length && right.length && WIDE)}>
          {left.length > 0 && <div className={cn(COLUMN, '@7xl:contents')}>{left}</div>}
          {right.length > 0 && <div className={cn(COLUMN, '@7xl:order-last')}>{right}</div>}
        </div>
      ) : (
        <>
          {me?.sees === 'all' && !me.alone && whose !== 'all' && <Button variant="outline" size="sm" onClick={onEverybody}>Show everyone's</Button>}
          {setup}
        </>
      )}
      {busy && none.length > 0 && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><CheckCheck className="size-4 shrink-0 text-success" />Also clear: {none.join(', ')}.</p>}
    </>
  )
}
const COLUMN = 'contents min-w-0 @4xl:block @4xl:space-y-6'
/** With a lot of room, people and tasks stand side by side as well. */
const WIDE = '@4xl:grid-cols-[3fr_2fr] @7xl:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))]'

// ---- Greeting ----

/** The same facts in plain words, used whenever AI wording is missing or out of date. */
function plainBrief({ waiting, waitingTotal, tasks, appointments, stalled }: HomeView, whose: Whose, name: string) {
  const now = Date.now(), mine = whose === 'me' || whose === 'both', has = (what: string, n: number) => (mine ? `you have ${what}` : name ? `${name} has ${what}` : `there ${n === 1 ? 'is' : 'are'} ${what}`)
  const next = appointments.find(a => a.endAt > now && a.status !== 'showed' && a.status !== 'no_show')
  const late = tasks.filter(t => isBefore(t.dueAt!, startOfToday())).length
  const longest = waiting[0]
  const people = longest && (waiting.length === 1 ? `${longest.contact.name} is waiting for a reply.` : `${waitingTotal.toLocaleString()} people are waiting for a reply, ${longest.contact.name} the longest.`)
  const appointment = next && (next.startAt <= now ? `${next.title} is on now` : `Next up is ${next.title} at ${timeLabel(next.startAt)}`)
  const todo = tasks.length > 0 && `${plural(tasks.length, 'task')} to do${late ? ` (${late} late)` : ''}`
  const rest = appointment ? `${appointment}${todo ? `, and ${has(todo, tasks.length)}` : ''}.` : todo ? `${has(todo, tasks.length).replace(/^./, c => c.toUpperCase())}.` : !waiting.length && stalled.length ? `${plural(stalled.length, 'opportunity', 'opportunities')} could use a nudge.` : ''
  return [people, rest].filter(Boolean).join(' ') || 'Nothing needs you right now.'
}
/** AI wording is kept with the facts it was written from, and only shown while those are still true. */
function Brief({ today, whose }: { today: HomeView; whose: Whose }) {
  const alone = useMe()?.alone !== false, { by, callIt } = usePeople()
  const { data: connections } = useConnections()
  const facts = [format(new Date(), 'yyyy-MM-dd'), ...today.waiting.map(w => w.id), ...today.appointments.map(a => a.id + a.startAt), ...today.tasks.map(t => t.id)].join()
  const [saved, save, loading] = usePref<{ facts: string; text: string; at: number } | null>('home_brief', null)
  const tried = useRef('')
  // It is written about one's own day.
  const connected = connections?.ai.connected === true && (alone || whose === 'me')
  const current = connected && saved?.facts === facts ? saved.text : null
  useEffect(() => {
    // At most one new brief every two hours, however often the day changes.
    if (!connected || loading || current || tried.current === facts || (saved && Date.now() - saved.at < 2 * 3_600_000)) return
    tried.current = facts
    api.post<{ text: string }>('/ai/morning').then(({ text }) => { if (text.trim()) save({ facts, text: text.trim(), at: Date.now() }) }, () => { /* the plain wording stays */ })
  }, [connected, loading, current, facts, saved, save])
  return <p className="mt-1.5 max-w-2xl text-[15px] leading-relaxed text-pretty text-muted-foreground">{current && <Sparkles className="mr-1.5 inline size-3.5 -translate-y-px text-brand" aria-label="Written by AI" />}{current ?? plainBrief(today, alone ? 'me' : whose, by(whose) ? callIt(whose) : '')}</p>
}
function PracticeNotice() {
  const { data: account } = useAccount()
  const { data: connections } = useConnections()
  if (!account?.practiceMode || !connections) return null
  const off = [!connections.phone.connected && 'texts', !connections.google.connected && 'emails'].filter(Boolean)
  if (!off.length) return null
  return (
    <p className="mt-3 w-fit rounded-md bg-muted px-2 py-1 text-xs leading-relaxed text-muted-foreground">
      <FlaskConical className="mr-1.5 inline size-3.5 -translate-y-px" />Practice mode is on: {off.join(' and ')} are saved here but not sent. <Link to="/settings/data#practice" className="font-medium text-foreground underline-offset-4 hover:underline">Change</Link>
    </p>
  )
}

// ---- First run ----

const TODO: Record<string, string> = { about: 'Write it', contacts: 'Add contacts', site: 'Make it', online: 'Set up' }
/** For the steps that are not about one connection, which has a logo. */
const STEP_ICONS: Record<string, LucideIcon> = { about: Building2, contacts: Users, site: PanelsTopLeft, ai: Sparkles, online: Globe }
function toolsFor(step: string, states?: NeedStates) {
  const cards = TOPICS.find(t => t.key === step)?.cards ?? [], usual = cards.filter(c => !c.more && c.key !== 'vercel'), there = (c: Connection) => states?.[c.key as NeedKey] === 'on', rare = cards.filter(c => c.more && there(c))
  return rare.length && !usual.some(there) ? rare : usual
}
const logosFor = (step: string, states?: NeedStates) => toolsFor(step, states).map(c => <BrandLogo key={c.key} brand={CONNECTION_BRAND[c.key]} name={c.name} className="size-4" />)
function StepIcon({ step, states }: { step: string; states?: NeedStates }) {
  const Icon = STEP_ICONS[step]
  return Icon ? <Icon className="size-4 shrink-0 text-muted-foreground" /> : logosFor(step, states)
}
/** What it can be done with. Where there are several, their logos are here and not in front, so that all rows begin at the same place. */
function StepTools({ step, states }: { step: string; states?: NeedStates }) {
  const names = toolsFor(step, states).map(c => c.name).join(', ')
  if (!names) return null
  return STEP_ICONS[step] ? <span role="img" aria-label={names} title={names} className="ml-2.5 inline-flex translate-y-[3px] gap-1.5">{logosFor(step)}</span> : <span className="ml-2 text-[13px] text-muted-foreground">{names}</span>
}
function Setup({ steps, first }: { steps: TodayView['setup']; first: boolean }) {
  const { data: account } = useAccount()
  const [, setDismissed] = usePref('setup_dismissed', false)
  const [loading, setLoading] = useState(false), go = useGo(), { data: states } = useQuery(NEED_STATES)
  const loadSample = () => { setLoading(true); api.post('/account/sample').catch(showError).finally(() => setLoading(false)) }
  const dismiss = () => { setDismissed(true); toast('Checklist hidden', { action: { label: 'Undo', onClick: () => setDismissed(false) } }) }
  return (
    <section className={cn('min-w-0 rounded-lg border', first ? 'order-first' : 'order-5')} aria-label="Get set up">
      <div className="flex items-center gap-2 border-b py-2 pr-2 pl-4">
        <h3 className="font-medium">Get set up</h3>
        <span className="text-[13px] text-muted-foreground tabular-nums">{steps.filter(s => s.done).length} of {steps.length} done</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto text-muted-foreground" aria-label="Hide this checklist" title="Hide this checklist" onClick={dismiss}><X /></Button>
      </div>
      <ul className="cols-120 gap-x-8 p-1">
        {steps.map((s, i) => { const need = lookUp(toolsFor(s.key)[0]?.key)?.key, next = need && states?.[need] === 'soon' ? lookUp(need)!.next : undefined; return <Fragment key={s.key}>
          {toolsFor(s.key).length > 0 && !toolsFor(steps[i - 1]?.key).length && <li className="col-span-full mt-1 border-t px-3 pt-2.5 pb-1 text-[13px] text-muted-foreground">Connect what you want. All of it is optional.</li>}
          <li className="flex min-h-9 flex-wrap items-center gap-2.5 rounded-md px-3 py-1">
            {s.done ? <CircleCheck className="size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="size-4 shrink-0 text-muted-foreground/60" aria-label="To do" />}
            <StepIcon step={s.key} states={states} />
            <span className={cn('min-w-40 flex-1', s.done && 'text-muted-foreground')}>{s.label}<StepTools step={s.key} states={states} /></span>
            {/* Calls work with a number alone, so it counts as done. Texts to US phones do not, and nothing else here would say so. */}
            {s.key === 'texts' && states?.phone === 'on' && states.us_texts === 'off' && <Button variant="outline" size="xs" asChild><Link to={NEEDS.us_texts.to}>Register to text US phones</Link></Button>}
            {!s.done && (
              <div className="ml-auto flex gap-2.5">
                {s.key === 'contacts' && account?.sampleLoaded === false && <Button variant="ghost" size="xs" disabled={loading} onClick={loadSample}>{loading && <Spinner />}Load sample data</Button>}
                {need ? <Button variant="outline" size="xs" aria-label={next ? undefined : `Connect ${s.label}`} onClick={() => go(need, next?.to ?? s.link)}>{next?.action ?? 'Connect'}</Button> : <Button variant="outline" size="xs" asChild><Link to={s.link}>{TODO[s.key]}</Link></Button>}
              </div>
            )}
          </li>
        </Fragment> })}
      </ul>
      <Button asChild variant="link" size="sm" className="mb-1.5 ml-4 px-0 text-[13px] font-normal text-muted-foreground"><Link to="/settings/connections">What works without connecting anything?</Link></Button>
    </section>
  )
}

/** What a teammate still has to do, and only that. Whatever an admin did for them is not on it. */
function OwnSetup({ steps }: { steps: TodayView['setup'] }) {
  const me = useMe()!, [gone, setGone] = usePref('own_setup_dismissed', false), [rings, setRings] = useState(true)
  // Calls come to this browser, and it has to be allowed to use the microphone.
  useEffect(() => { if (me.number && me.rights.calls && navigator.mediaDevices) navigator.permissions.query({ name: 'microphone' }).then(p => { setRings(p.state === 'granted'); p.onchange = () => setRings(p.state === 'granted') }, () => { /* a browser that does not say */ }) }, [me.number, me.rights.calls])
  const allow = async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(t => t.stop()); setRings(true); if ('Notification' in window) await window.Notification.requestPermission() } catch { showError(new Error('The browser does not let the CRM use the microphone. Allow it with the icon next to the address.')) } }
  const rows = [...steps.map(s => ({ ...s, at: s.key === 'mailbox' || s.key === 'sign_in' ? 0 : 2 })), ...(rings ? [] : [{ key: 'calls', label: `Let calls ring here, on ${phoneText(me.number)}`, link: '', at: 1 }])].sort((a, b) => a.at - b.at)
  if (gone || !rows.length) return null
  const dismiss = () => { setGone(true); toast('Checklist hidden', { action: { label: 'Undo', onClick: () => setGone(false) } }) }
  return (
    <section className="order-first min-w-0 rounded-lg border @4xl:order-none" aria-label="Get set up">
      <div className="flex items-center gap-2 border-b py-2 pr-2 pl-4">
        <h3 className="font-medium">Get set up</h3><span className="text-[13px] text-muted-foreground tabular-nums">{rows.length} left</span>
        <Button variant="ghost" size="icon-xs" className="ml-auto text-muted-foreground" aria-label="Hide this checklist" title="Hide this checklist" onClick={dismiss}><X /></Button>
      </div>
      <ul className="p-1">
        {rows.map(s => (
          <li key={s.key} className="flex min-h-9 items-center gap-2.5 rounded-md px-3 py-1">
            <Circle className="size-4 shrink-0 text-muted-foreground/60" aria-label="To do" /><span className="min-w-0 flex-1">{s.label}</span>
            {s.link ? <Button variant="outline" size="xs" asChild><Link to={s.link}>{OWN[s.key] ?? 'Open'}</Link></Button> : <Button variant="outline" size="xs" onClick={() => void allow()}>Allow</Button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
const OWN: Record<string, string> = { sign_in: 'Sign in', mailbox: 'Connect', hours: 'Set', photo: 'Add' }

// ---- Numbers ----

const listed = (...conditions: Condition[]) => (conditions.length ? JSON.stringify({ match: 'all', conditions }) : undefined), inLast = (field: string, value: number): Condition => ({ field, op: 'in_last_days', value })
/** The same people as on this page. "Mine and unassigned" is no filter a list has. */
const theirs = (object: string, whose: Whose): Condition[] => (whose === 'all' || whose === 'both' ? [] : [whose === 'none' ? { field: `${object}.assigned_id`, op: 'is_empty' } : { field: `${object}.assigned_id`, op: 'includes_any', value: [whose] }])
function Numbers({ counts, whose }: { counts: TodayView['counts']; whose: Whose }) {
  const currency = useAccount().data?.currency
  const items = [
    { value: counts.newContacts7d.toLocaleString(), label: 'New contacts', note: 'last 7 days', to: `/contacts${qs({ filters: listed(inLast('contact.created_at', 7), ...theirs('contact', whose)) })}` },
    { value: moneyShort(counts.openValueCents, currency), label: 'Open pipeline', note: plural(counts.openDeals, 'opportunity', 'opportunities'), to: `/opportunities${qs({ filters: listed(...theirs('opportunity', whose)) })}` },
    { value: moneyShort(counts.wonValueCents30d, currency), label: 'Won', note: 'last 30 days', to: `/opportunities${qs({ status: 'won', filters: listed(inLast('opportunity.closed_at', 30), ...theirs('opportunity', whose)) })}` },
  ]
  return (
    <div className="grid grid-cols-3 divide-x rounded-lg border">
      {items.map(i => (
        <Link key={i.label} to={i.to} className="min-w-0 gap-x-2 px-2 py-2.5 outline-none @sm:px-3 @4xl:flex @4xl:items-baseline @4xl:px-4 first:rounded-l-lg last:rounded-r-lg hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <p className="shrink-0 text-[15px] font-semibold tracking-tight">{i.value}</p>
          <p className="truncate text-xs @sm:text-[13px]">{i.label} <span className="block truncate text-muted-foreground @4xl:inline">{i.note}</span></p>
        </Link>
      ))}
    </div>
  )
}

// ---- Sections ----

function Section({ title, count, link, linkLabel = 'See all', order, children }: { title: string; count?: number | string; link?: string; linkLabel?: string; order: string; children: ReactNode }) {
  return (
    <section className={cn('min-w-0', order)}>
      <div className="mb-1.5 flex h-7 items-center gap-2">
        <h3 className="font-medium">{title}</h3>
        {count != null && <span className="text-muted-foreground tabular-nums">{count}</span>}
        {link && <Button variant="ghost" size="xs" asChild className="ml-auto font-normal text-muted-foreground"><Link to={link}>{linkLabel}<ChevronRight /></Link></Button>}
      </div>
      <ul className="divide-y rounded-lg border">{children}</ul>
    </section>
  )
}
/** The first few rows, with the rest one click away. */
function useFirst<T>(rows: T[]) {
  const [all, setAll] = useState(false)
  const more = rows.length - FIRST
  return { shown: all ? rows : rows.slice(0, FIRST), button: !all && more > 0 && <li><button type="button" onClick={() => setAll(true)} className="w-full rounded-b-lg px-4 py-2 text-left text-[13px] text-muted-foreground hover:bg-accent/50 hover:text-foreground">Show {more} more</button></li> }
}
/** Whose it is, where it could be somebody else's. Among one's own only what is nobody's says so. */
function Face({ id, whose }: { id: string | null; whose: Whose }) {
  return useMe()?.alone ? null : whose === 'all' || (!id && (whose === 'me' || whose === 'both')) ? <PersonAvatar id={id} alone /> : null
}
function useTodayCache() {
  const qc = useQueryClient()
  return (change: (old: HomeView) => HomeView) => qc.setQueriesData<HomeView>({ queryKey: TODAY }, old => old && change(old))
}

const CHANNEL = { sms: { icon: MessageSquare, label: 'Text' }, email: { icon: Mail, label: 'Email' }, call: { icon: Phone, label: 'Call' }, comment: { icon: MessageSquare, label: 'Comment' } }

function WaitingList({ rows, total, whose }: { rows: Waiting[]; total: number; whose: Whose }) {
  const { shown, button } = useFirst(rows), { by, callIt } = usePeople(), alone = useMe()?.alone !== false
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Section order="order-1" title={by(whose) ? `Waiting for ${callIt(whose)}` : !alone && whose === 'all' ? 'Waiting for a reply' : 'Waiting for your reply'} count={total.toLocaleString()} link="/conversations?view=needs_reply" linkLabel="Open inbox">
      {shown.map(c => <WaitingRow key={c.id} row={c} whose={whose} open={open === c.id} onOpenChange={o => setOpen(o ? c.id : null)} />)}
      {button || (total > rows.length && <li><Link to="/conversations?view=needs_reply" className="block rounded-b-lg px-4 py-2 text-[13px] text-muted-foreground hover:bg-accent/50 hover:text-foreground">The other {(total - rows.length).toLocaleString()} are in the inbox</Link></li>)}
    </Section>
  )
}
const lastMessages = (id: string) => queryOptions({ queryKey: ['messages', 'home', id], queryFn: () => api.get<MessageView[]>(`/messages${qs({ conversationId: id, limit: 12 })}`) })
function WaitingRow({ row, whose, open, onOpenChange }: { row: Waiting; whose: Whose; open: boolean; onOpenChange: (open: boolean) => void }) {
  const update = useTodayCache()
  const faced = useMe()?.alone === false, { icon: Icon, label } = CHANNEL[(row.lastChannel as keyof typeof CHANNEL) ?? 'sms']
  /** Takes the person off the list now, and puts them back if you change your mind or it did not save. */
  const settle = (patch: object, message: string) => {
    onOpenChange(false)
    update(old => (old.waiting.some(w => w.id === row.id) ? { ...old, waitingTotal: old.waitingTotal - 1, waiting: old.waiting.filter(w => w.id !== row.id) } : old))
    const back = () => update(old => (old.waiting.some(w => w.id === row.id) ? old : { ...old, waitingTotal: old.waitingTotal + 1, waiting: [...old.waiting, row].sort((a, b) => a.waitingSince - b.waitingSince) }))
    api.patch(`/conversations/${row.id}`, patch).then(() => toast(message, { action: { label: 'Undo', onClick: () => { back(); api.patch(`/conversations/${row.id}`, { status: row.status, snoozedUntil: row.snoozedUntil, unread: row.unread }).catch(showError) } } }), err => { back(); showError(err) })
  }
  return (
    // Already here when you click, so the box opens in one go.
    <li onPointerEnter={() => void queryClient.prefetchQuery(lastMessages(row.id))}>
      <div className="group flex items-center gap-1 pr-2">
        <button type="button" aria-expanded={open} aria-label={`Reply to ${row.contact.name}`} onClick={() => onOpenChange(!open)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2.5 pl-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <ContactAvatar name={row.contact.name} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2"><span className="truncate font-medium">{row.contact.name}</span>{row.contact.companyName && <span className="hidden truncate text-[13px] text-muted-foreground sm:inline">{row.contact.companyName}</span>}</span>
            <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Icon className="size-3.5 shrink-0" aria-label={label} /><span className="truncate">{row.lastDirection === 'out' && 'Automatic reply: '}{row.lastPreview}</span></span>
          </span>
          <Face id={row.contact.assignedId} whose={whose} />
          <span className={cn('shrink-0 pl-2 text-[13px] text-muted-foreground tabular-nums', faced && 'min-w-18 text-right')} title={`Since ${dayLabel(row.waitingSince)}, ${timeLabel(row.waitingSince)}`}>{waited(row.waitingSince)}</span>
        </button>
        <Button variant="outline" size="xs" className="hidden sm:inline-flex" tabIndex={-1} onClick={() => onOpenChange(!open)}>{open ? 'Close' : 'Reply'}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={`More for ${row.contact.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => settle({ status: 'closed' }, `${row.contact.name}: no reply needed`)}><Check />No reply needed</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => settle({ snoozedUntil: set(startOfTomorrow(), { hours: 8 }).getTime() }, 'Back tomorrow at 8:00 AM')}><CalendarClock />Remind me tomorrow</DropdownMenuItem>
            <DropdownMenuItem asChild><Link to={`/conversations/${row.id}`}><ArrowUpRight />Open conversation</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link to={`/contacts/${row.contactId}`}><ArrowUpRight />Open contact</Link></DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && <QuickReply row={row} onClose={() => onOpenChange(false)} />}
    </li>
  )
}
function QuickReply({ row, onClose }: { row: Waiting; onClose: () => void }) {
  const { contact } = row
  const { call } = usePhone()
  const { data: messages } = useQuery(lastMessages(row.id))
  const asked = messages?.filter(m => m.direction === 'in' && m.createdAt >= row.waitingSince) ?? []
  const channel = (row.lastChannel === 'email' && contact.email) || !contact.phone ? 'email' : 'sms'
  // The same draft as in the conversation, so it is still there after closing this or opening the whole conversation. One with more to it, such as bold words, is left alone.
  const [kept] = useState(() => { const d = getDraft(contact.id); return d.editing || (channel === 'email' && asHtml(plainText(d.html)) !== d.html) ? null : d })
  const [body, setText] = useState(channel === 'sms' ? kept?.text ?? '' : plainText(kept?.html ?? ''))
  const setBody = (text: string) => { setText(text); if (kept) patchDraft(contact.id, channel === 'sms' ? { channel, text } : { channel, html: asHtml(text) }) }
  const mail = asked.findLast(m => m.channel === 'email')
  const [draftSubject, setSubject] = useState<string>()
  const subject = channel === 'email' ? draftSubject ?? (mail?.subject ? `Re: ${mail.subject.replace(/^(re:\s*)+/i, '')}` : undefined) : undefined
  const [sending, setSending] = useState(false), waiting = useWaiting(body), practice = usePractice(contact, channel), need = useNeed(channel === 'sms' ? 'texts' : 'email')
  const send = async () => {
    if (!body.trim() || sending) return
    if (need.missing && !practice) return need.ask()
    if (waiting.length) return askFor(waiting[0])
    setSending(true)
    try {
      const { text } = await fillMessage(contact.id, { text: body.trim(), html: '', subject: '' }, null)
      const sent = await api.post<MessageView>('/messages', { contactId: contact.id, channel, body: text, ...(channel === 'email' ? { subject, threadId: mail?.threadId ?? undefined } : {}) })
      if (sent.status === 'failed') throw new Error(sent.error ?? 'It could not be sent')
      toast.success(sent.simulated ? 'Practice reply saved, not sent' : channel === 'sms' ? 'Text sent' : 'Email sent')
      setBody('')
      onClose()
    } catch (err) { showError(err) }
    setSending(false)
  }
  return (
    <div className="space-y-3 px-3 pb-3 sm:pl-14">
      <div className="space-y-1.5">
        {!messages ? <Skeleton className="h-9 w-2/3" /> : asked.map(m => (
          <div key={m.id} className="max-h-40 w-fit max-w-full overflow-y-auto rounded-lg bg-muted px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {m.channel === 'call' ? `${m.body}${m.call?.transcript ? `: ${m.call.transcript}` : ''}` : m.body}
          </div>
        ))}
      </div>
      <WaitingDraft contactId={contact.id} />
      <SuggestedReply contactId={contact.id} channel={channel} onUse={d => { setBody(withoutTags(d.body)); setSubject(d.subject); if (body.trim()) return () => { setBody(body); setSubject(draftSubject) } }} />
      {subject && <p className="truncate text-[13px] text-muted-foreground">Subject: {subject}</p>}
      <Textarea autoFocus rows={2} value={body} onChange={e => setBody(e.target.value)} placeholder={channel === 'sms' ? `Text ${contact.firstName || contact.name}` : `Email ${contact.firstName || contact.name}`} aria-label={`Your reply to ${contact.name}`}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send() } if (e.key === 'Escape') onClose() }} className="max-h-60" />
      <WaitingNotes names={waiting} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!body.trim() || sending} onClick={send}>{sending && <Spinner />}{channel === 'sms' ? 'Send text' : 'Send email'}<Kbd className="hidden bg-primary-foreground/15 text-primary-foreground sm:inline-flex">{keys('⌘↵')}</Kbd></Button>
        {contact.phone && <Button variant="ghost" size="sm" onClick={() => call({ phone: contact.phone!, contactId: contact.id, name: contact.name, place: 'Home' })}><Phone />Call</Button>}
        {!practice && <NeedsLine name={channel === 'sms' ? 'texts' : 'email'} />}
        <Button variant="ghost" size="sm" asChild className="ml-auto text-muted-foreground"><Link to={`/conversations/${row.id}`}>Whole conversation<ArrowUpRight /></Link></Button>
      </div>
    </div>
  )
}

const byDue = (tasks: TaskView[]) => tasks.toSorted((a, b) => a.dueAt! - b.dueAt!)
function TaskRows({ rows: known, whose }: { rows: TaskView[]; whose: Whose }) {
  const rows = useTaskRows(known)!
  // A finished one stays where it was for a moment. Otherwise the next one moves up under the second half of a double click.
  const [ticked, setTicked] = useState<TaskView[]>([])
  const { shown, button } = useFirst(byDue([...rows.filter(t => !ticked.some(x => x.id === t.id)), ...ticked]))
  const update = useTodayCache()
  const finish = (t: TaskView) => {
    setTicked(all => [...all, t])
    const back = () => setTicked(all => all.filter(x => x.id !== t.id))
    api.patch(`/tasks/${t.id}`, { completedAt: Date.now() }).then(() => {
      setTimeout(back, 900)
      toast('Task done', { description: t.title, action: { label: 'Undo', onClick: () => { back(); update(old => (old.tasks.some(x => x.id === t.id) ? old : { ...old, tasks: byDue([...old.tasks, t]) })); api.patch(`/tasks/${t.id}`, { completedAt: null }).catch(showError) } } })
    }, err => { back(); showError(err) })
  }
  const today = startOfToday().getTime(), faced = useMe()?.alone === false
  return (
    <Section order="order-3" title="Tasks" count={rows.length} link="/tasks">
      {shown.map(t => {
        const late = t.dueAt! < today, done = ticked.some(x => x.id === t.id)
        return (
          <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
            <TaskCheck task={t} ticked={done} onTick={() => { if (!done) finish(t) }} />
            <span className="min-w-0 flex-1">
              <Link to={`/tasks?open=${t.id}`} className={cn('block truncate underline-offset-4 hover:underline', done && 'text-muted-foreground line-through')}>{t.title}</Link>
              {t.contactName && <ContactLink id={t.contactId} name={t.contactName} className="block text-[13px] text-muted-foreground" />}
            </span>
            <Face id={t.assignedId} whose={whose} />
            <span className={cn('shrink-0 text-[13px] text-muted-foreground tabular-nums', late && 'text-destructive', faced && 'min-w-20 text-right')}>{late ? `Due ${dayLabel(t.dueAt!).replace('Yesterday', 'yesterday')}` : hasTime(t.dueAt!) ? timeLabel(t.dueAt!) : 'Today'}</span>
            <TaskMenu task={t} className="-mr-1.5 -ml-1" />
          </li>
        )
      })}
      {button}
    </Section>
  )
}

function AppointmentRows({ rows, whose }: { rows: TodayView['appointments']; whose: Whose }) {
  const { setStatus } = useAppointmentActions()
  const now = Date.now()
  return (
    <Section order="order-2" title="Today" count={rows.length} link="/calendar" linkLabel="Calendar">
      {rows.map(a => {
        const over = a.endAt < now, asking = over && (a.status === 'confirmed' || a.status === 'unconfirmed')
        const about = [
          a.startAt <= now && !over && <span className="font-medium text-brand">Now</span>,
          a.contactName && !a.title.includes(a.contactName) && <ContactLink id={a.contactId} name={a.contactName} />,
          a.location && !/^https?:/.test(a.location) && a.location,
          a.status === 'showed' ? 'They showed up' : a.status === 'no_show' ? 'No-show' : a.status === 'unconfirmed' && !over && 'Not confirmed yet',
        ].filter(Boolean)
        return (
          <li key={a.id} className="flex items-start gap-3 px-4 py-2.5">
            <span className={cn('w-16 shrink-0 pt-px text-[13px] tabular-nums', over ? 'text-muted-foreground' : 'font-medium')}>{timeLabel(a.startAt)}</span>
            <span className="min-w-0 flex-1">
              <Link to={`/calendar?appointment=${a.id}`} className={cn('block truncate underline-offset-4 hover:underline', over && 'text-muted-foreground')}>{a.title}</Link>
              {about.length > 0 && <span className="block text-[13px] text-muted-foreground">{about.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>)}</span>}
              {asking && <span className="mt-1.5 flex gap-1.5"><Button variant="outline" size="xs" onClick={() => setStatus(a, 'showed')}>Showed up</Button><Button variant="outline" size="xs" onClick={() => setStatus(a, 'no_show')}>No-show</Button></span>}
            </span>
            <Face id={a.assignedId ?? FIRST_ID} whose={whose} />
            {!over && a.location && /^https?:/.test(a.location) && <Button variant="outline" size="xs" asChild><a href={a.location} target="_blank" rel="noreferrer"><Video />Join</a></Button>}
          </li>
        )
      })}
    </Section>
  )
}

function StalledRows({ rows, whose }: { rows: TodayView['stalled']; whose: Whose }) {
  const currency = useAccount().data?.currency
  const { shown, button } = useFirst(rows)
  return (
    <Section order="order-4" title="Opportunities sitting still" count={rows.length === 100 ? '100+' : rows.length} link="/opportunities">
      {shown.map(o => (
        <li key={o.id}>
          <Link to={`/opportunities?deal=${o.id}`} className="flex items-center gap-3 rounded-lg px-4 py-2.5 outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{o.name}</span>
              <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><span className="size-1.5 shrink-0 rounded-full" style={{ background: o.stageColor }} /><span className="truncate">{o.stageName}</span></span>
            </span>
            <Face id={o.assignedId} whose={whose} />
            <span className="shrink-0 text-right">
              {o.valueCents > 0 && <span className="block tabular-nums">{money(o.valueCents, currency)}</span>}
              <span className="block text-[13px] text-muted-foreground tabular-nums">{plural(o.daysInStage, 'day')}</span>
            </span>
          </Link>
        </li>
      ))}
      {button}
    </Section>
  )
}

function HomeSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-[70px]" />
      <div className={cn('grid items-start gap-6', WIDE)}><div className="space-y-6 @7xl:contents"><Skeleton className="h-56" /><Skeleton className="h-36" /></div><div className="space-y-6"><Skeleton className="h-36" /><Skeleton className="h-56" /></div></div>
    </div>
  )
}
