import { ChevronDown, Plus, X } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { toast } from 'sonner'
import { ANY_TIME, DEFAULT_EMAIL, DEFAULT_SENDING, OFFICE_HOURS, SPREAD_ONLY } from '@shared/campaigns'
import type { EmailSettings, Sending, SettingsPatch } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { DAYTIME, emailSteps } from '@shared/workflows'
import { DateTimePicker } from '@/components/app/date-time'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useProtection } from '@/features/mailboxes/mailbox-parts'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { TimeZone } from '@/features/settings/business'
import { Group } from '@/features/settings/group'
import { useAccount, useMailboxes, usePipelines } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { patchWorkflow, useCheck, writesToPeople } from './data'
import { aboutDays, DAY_NAME, isAnyTime, WEEK, windowsText } from './email-text'
import { Mailboxes } from './mailbox-shares'
import { people } from './people-data'

type Save = (patch: SettingsPatch) => void
/** How it behaves. Everything counts for everyone in it as soon as it is changed, and only what applies is here. */
export function SettingsTab({ workflow: w }: { workflow: WorkflowSummary }) {
  const s = w.settings, save: Save = settings => void patchWorkflow(w.id, { settings }), { hash } = useLocation()
  const email = { ...DEFAULT_EMAIL, ...s.email }, setEmail = (patch: Partial<EmailSettings>) => save({ email: patch }), sending = s.sending, set = (patch: Partial<Sending>) => save({ sending: patch })
  const emails = emailSteps(w.draft).length > 0, writes = writesToPeople(w.draft), list = emails && sending
  const [more, setMore] = useState(['#look', '#spread'].includes(hash))
  const { data: account } = useAccount(), { data: protection } = useProtection(), check = useCheck(w.id), boxes = useMailboxes()
  // Both say something in the middle, so what is below would move when they came later.
  const coming = !!list && (check.isPending || boxes.isPending)
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' }) }, [hash, coming])
  const rules = (
    <Group title="When someone replies">
      <div className={FIELDS}>
        <Toggle label="Stop when they reply" note="Takes someone out as soon as they reply to a message from it." checked={s.stopOnResponse} onChange={stopOnResponse => save({ stopOnResponse })} />
        {list && <Toggle label="Also stop for their colleagues" note="One reply is enough for everyone at the same company." checked={list.stopForCompany} onChange={stopForCompany => set({ stopForCompany })} disabled={!s.stopOnResponse} />}
        {list && <Toggle label="Automatic replies count too" note="Such as out of office. Off, they keep getting follow-ups." checked={list.stopOnAutoReply} onChange={stopOnAutoReply => set({ stopOnAutoReply })} disabled={!s.stopOnResponse} />}
      </div>
    </Group>
  )
  const again = <Toggle label="Let people go through it again" note="Never twice at once, unless it is about another opportunity." checked={s.allowReentry} onChange={allowReentry => save({ allowReentry })} />
  const tracking = emails && <Group id="tracking" title="Tracking" description="Replies are always counted. These two add a small picture or change your links, which can cost you a place in the inbox."><Tracking email={protection?.firstPlain && email.textOnly === 'off' ? { ...email, textOnly: 'first' } : email} onChange={setEmail} /></Group>
  const spread = emails && <Group id="spread" title="People you add" description={sending && w.draft.triggers.length ? 'People who start by themselves get everything right away, a list goes a little each day.' : undefined}><Toggle label="Spread their emails over the day" note="Emails go out a few at a time in the hours you choose, not all at once." checked={!!sending} onChange={on => save({ sending: on ? { ...DEFAULT_SENDING, ...SPREAD_ONLY, timezone: account?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone } : null })} /></Group>
  if (coming) return null
  return (
    <div className="@container space-y-9 pb-10">
      {list && <When s={list} set={set} />}
      {list && <HowMuch workflow={w} s={list} set={set} />}
      {emails && <Group id="mailboxes" title={list ? 'Mailboxes' : 'Send emails from'}><Mailboxes workflow={w} /></Group>}
      {rules}
      {writes && (!list || w.draft.triggers.length > 0) && <Hours s={s} mixed={!!list} save={save} />}
      {!list && <Group title="Going through it again">{again}</Group>}
      {tracking}
      {list && <Group title="How they can say no" description="Cold emails need a way out. A line that asks them to reply reads the most natural."><OptOut email={email} onChange={setEmail} /></Group>}
      {emails && (
        <Collapsible open={more} onOpenChange={setMore}>
          <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground"><ChevronDown className={cn('transition-transform', more && 'rotate-180')} />More options</Button></CollapsibleTrigger>
          <CollapsibleContent className="space-y-9 pt-5">
            {list && (
              <Group title="Order and pace">
                <div className={FIELDS}>
                  <Line label="Most new people a day" >{id => <Num id={id} placeholder="No limit" value={list.newPerDay} max={10_000} onChange={newPerDay => set({ newPerDay })} />}</Line>
                  <Toggle label="Follow-ups go first" note="When a day is full, people who already got an email come before new ones." checked={list.followUpsFirst} onChange={followUpsFirst => set({ followUpsFirst })} />
                  <Line label="Minutes between two emails" note="From one mailbox, plus some more by chance. Empty is what the mailbox is set to, and the longer one counts."><span className="flex items-center gap-2"><Num label="Least minutes" value={list.gapMin} max={240} onChange={gapMin => set({ gapMin })} /><span className="shrink-0 text-muted-foreground">plus up to</span><Num label="More by chance" min={0} value={list.gapRandom} max={240} onChange={gapRandom => set({ gapRandom })} /></span></Line>
                  <Line label="People per company a day" note="Empty is the same as for all automations. 0 is no limit.">{id => <Num id={id} min={0} placeholder={protection && (protection.perCompany ? String(protection.perCompany) : 'No limit')} value={list.perCompanyDay} max={1000} onChange={perCompanyDay => set({ perCompanyDay })} />}</Line>
                </div>
              </Group>
            )}
            {list && (
              <Group title="When emails bounce" description="Bounces hurt your name as a sender. People who bounce or unsubscribe never get another email.">
                <div className={FIELDS}>
                  <Toggle label="Pause it when too many bounce" checked={list.pauseOnBounces} onChange={pauseOnBounces => set({ pauseOnBounces })} />
                  {list.pauseOnBounces && <Line label="Too many is, in percent" note="Empty is the same as for all automations. You change that one under Mailboxes.">{id => <Num id={id} placeholder={protection && String(protection.bounceLimit)} value={list.bounceLimit} max={50} onChange={bounceLimit => set({ bounceLimit })} />}</Line>}
                </div>
              </Group>
            )}
            <Group id="look" title="Look of the emails" description="Plain text has no pictures, bold or hidden links. It looks like a personal email and lands in the inbox more often.">
              <Pick value={email.textOnly} onChange={textOnly => setEmail({ textOnly })} options={[['first', 'Plain text for the first email', 'Follow-ups keep their formatting'], ['all', 'Plain text for all emails'], ['off', 'Keep the formatting in all emails', protection?.firstPlain ? 'The first one still goes out as plain text, because Protection under Mailboxes says so' : undefined]]} />
            </Group>
            <Group title="Testing wordings" description="With several wordings of an email, each person gets one of them.">
              <Line label="Keep the better one" note={email.autoPick ? 'The weaker wordings are switched off by themselves once the difference is clear.' : 'You decide. The stats show which one is ahead.'}>{id => (
                <Select value={email.autoPick ?? 'off'} onValueChange={v => setEmail({ autoPick: v === 'off' ? null : v as EmailSettings['autoPick'] })}><SelectTrigger id={id} className="w-56"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="off">I decide myself</SelectItem><SelectItem value="replies">By replies</SelectItem><SelectItem value="opens" disabled={!email.trackOpens}>By opens</SelectItem><SelectItem value="clicks" disabled={!email.trackClicks}>By clicks</SelectItem></SelectContent></Select>
              )}</Line>
            </Group>
            {list && <Group title="When someone is interested" description="Adds an opportunity as soon as a reply is labelled Interested, Wants to meet or Has a question."><Interested s={list} set={set} /></Group>}
            {list && (
              <Group title="Who is left out">
                <div className={FIELDS}>
                  <Toggle label="Also write to customers" checked={list.includeCustomers} onChange={includeCustomers => set({ includeCustomers })} />
                  <Toggle label="Also write to people in another email campaign" note="They could hear from you twice in the same week." checked={list.includeBusy} onChange={includeBusy => set({ includeBusy })} />
                  <Toggle label="Also write to shared addresses" note="Such as info@, sales@ and contact@, which several people read." checked={list.sharedAddresses} onChange={sharedAddresses => set({ sharedAddresses })} />
                </div>
              </Group>
            )}
            <Group title="On every email" description="People who asked for no emails, or are on your never-email list, are left off.">
              <div className={FIELDS}><Line label="Cc">{id => <Addresses id={id} value={email.cc} onChange={cc => setEmail({ cc })} />}</Line><Line label="Bcc" note="Only you see that they got it.">{id => <Addresses id={id} value={email.bcc} onChange={bcc => setEmail({ bcc })} />}</Line></div>
            </Group>
            {!list && <Group title="How they can say no"><OptOut email={email} onChange={setEmail} /></Group>}
            {spread}
            {list && <Group title="Going through it again">{again}</Group>}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

/** Next to each other as far as there is room. */
const FIELDS = 'cols-104 gap-x-8 gap-y-4'

// ---- When and how much ----

const PRESETS = [['any', 'Any time'], ['office', 'Office hours', 'Monday to Friday, 9 AM to 5 PM'], ['own', 'Own times']] as const
const same = (a: Sending['windows'], b: Sending['windows']) => windowsText(a) === windowsText(b)
/** Any time, office hours, or times of its own. */
export function SendTimes({ windows, onChange }: { windows: Sending['windows']; onChange: (windows: Sending['windows']) => void }) {
  const kind = isAnyTime(windows) ? 'any' : same(windows, OFFICE_HOURS) ? 'office' : 'own', [own, setOwn] = useState(kind === 'own'), shown = own ? 'own' : kind
  const at = (i: number, patch: Partial<Sending['windows'][number]>) => onChange(windows.with(i, { ...windows[i], ...patch }))
  const choose = (v: string) => { setOwn(v === 'own'); if (v === 'any') onChange(ANY_TIME); if (v === 'office') onChange(OFFICE_HOURS); if (v === 'own' && kind === 'any') onChange(OFFICE_HOURS) }
  return (
    <div className="max-w-2xl space-y-4">
      <Pick value={shown} onChange={choose} options={PRESETS.map(([v, label]) => [v, label])} inline />
      {shown === 'own' && (
        <div className="space-y-2">
          {windows.map((w, i) => (
            <div key={i} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5">
              <ToggleGroup type="multiple" variant="outline" size="sm" aria-label="Days" className="min-w-72 flex-1" value={w.days} onValueChange={v => at(i, { days: WEEK.filter(d => v.includes(d)) })}>
                {WEEK.map(d => <ToggleGroupItem key={d} value={d} aria-label={DAY_NAME[d]} className="flex-1 px-0 text-xs data-[state=on]:bg-foreground data-[state=on]:text-background">{DAY_NAME[d].slice(0, 2)}</ToggleGroupItem>)}
              </ToggleGroup>
              <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><Time label="From" value={w.start} onChange={start => { if (start < w.end) at(i, { start }) }} />to<Time label="Until" value={w.end === '24:00' ? '23:59' : w.end} onChange={end => { if (end > w.start) at(i, { end }) }} />
                <Button variant="ghost" size="icon-xs" aria-label="Remove these times" disabled={windows.length === 1} onClick={() => onChange(windows.toSpliced(i, 1))}><X /></Button></span>
            </div>
          ))}
          <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => onChange([...windows, { days: windows.at(-1)!.days, start: '14:00', end: '16:00' }])}><Plus />More times</Button>
        </div>
      )}
    </div>
  )
}
function When({ s, set }: { s: Sending; set: (patch: Partial<Sending>) => void }) {
  return (
    <Group title="When it sends" description={`${windowsText(s.windows)}. Spread out, never all at once.`}>
      <div className="space-y-4">
        <SendTimes windows={s.windows} onChange={windows => set({ windows })} />
        <div className={FIELDS}>
          <Line label="Time zone">{id => <div className="w-72 max-w-full"><TimeZone id={id} value={s.timezone} onChange={timezone => set({ timezone })} /></div>}</Line>
          <Line label="First day"><Day value={s.startDate} placeholder="As soon as you turn it on" onChange={startDate => set({ startDate })} /></Line>
          <Line label="Last day" note={s.endDate ? 'It pauses after that day.' : undefined}><Day value={s.endDate} placeholder="No last day" onChange={endDate => set({ endDate })} /></Line>
        </div>
      </div>
    </Group>
  )
}
function HowMuch({ workflow: w, s, set }: { workflow: WorkflowSummary; s: Sending; set: (patch: Partial<Sending>) => void }) {
  const { data: check } = useCheck(w.id), { data: mailboxes } = useMailboxes(), waiting = w.people.waiting, perDay = Math.min(check?.perDay || s.dailyLimit, s.dailyLimit), reach = waiting ? check?.daysToReach : null
  return (
    <Group title="How much a day" description={`Up to ${perDay.toLocaleString()} a day. ${reach ? `${aboutDays(reach).replace(/^./, x => x.toUpperCase())} to reach ${waiting === 1 ? 'the one person waiting' : `all ${people(waiting)} waiting`} once.` : w.people.total ? '' : 'Add people to see how long it takes.'}`}>
      <Line label="Most emails a day" note={!mailboxes?.length || !check?.perDay ? undefined : check.perDayNow < check.perDay ? `Your mailboxes manage ${check.perDayNow.toLocaleString()} a day now and ${check.perDay.toLocaleString()} later. New ones start low and send a little more each day.` : check.perDay < s.dailyLimit ? `Your mailboxes manage ${check.perDay.toLocaleString()} a day.` : undefined}>{id => <Num id={id} value={s.dailyLimit} max={10_000} onChange={n => n && set({ dailyLimit: n })} />}</Line>
    </Group>
  )
}
/** Texts and emails of people something else started. */
function Hours({ s, mixed, save }: { s: WorkflowSummary['settings']; mixed: boolean; save: Save }) {
  const w = s.window
  return (
    <Group title="Hours">
      <div className="space-y-4">
        <Toggle label={mixed ? 'Only message people who start by themselves between' : 'Only message them between'} note="Texts and emails outside these hours wait for the next opening." checked={!!w} onChange={on => save({ window: on ? DAYTIME : null })} />
        {w && (
          <div className="ml-11 max-w-md space-y-2">
            <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><Time label="From" value={w.start} onChange={start => save({ window: { ...w, start } })} />and<Time label="Until" value={w.end} onChange={end => save({ window: { ...w, end } })} /></span>
            <ToggleGroup type="multiple" variant="outline" size="sm" aria-label="Days" className="w-full" value={w.days} onValueChange={v => { if (v.length) save({ window: { ...w, days: WEEK.filter(d => v.includes(d)) } }) }}>
              {WEEK.map(d => <ToggleGroupItem key={d} value={d} aria-label={DAY_NAME[d]} className="flex-1 px-0 text-xs data-[state=on]:bg-foreground data-[state=on]:text-background">{DAY_NAME[d].slice(0, 2)}</ToggleGroupItem>)}
            </ToggleGroup>
            {w.end <= w.start && <p className="text-[13px] text-warning">The end is before the start, so this runs over midnight.</p>}
          </div>
        )}
      </div>
    </Group>
  )
}

// ---- Emails ----

function Tracking({ email: e, onChange }: { email: EmailSettings; onChange: (patch: Partial<EmailSettings>) => void }) {
  return (
    <div className="space-y-3">
      <Toggle label="Track opens" note={e.trackOpens && e.textOnly !== 'off' ? `Only for emails with formatting. ${e.textOnly === 'all' ? 'All of yours go out' : 'The first one goes out'} as plain text, which cannot be tracked.` : undefined} checked={e.trackOpens} onChange={trackOpens => onChange({ trackOpens, ...(!trackOpens && e.autoPick === 'opens' && { autoPick: null }) })} />
      <Toggle label="Track clicks on links" checked={e.trackClicks} onChange={trackClicks => onChange({ trackClicks, ...(!trackClicks && e.autoPick === 'clicks' && { autoPick: null }) })} />
      {(e.trackOpens || e.trackClicks) && <NeedNote name="opens_clicks" />}
    </div>
  )
}
function OptOut({ email: e, onChange }: { email: EmailSettings; onChange: (patch: Partial<EmailSettings>) => void }) {
  const link = useNeed('unsubscribe_links'), [text, setText] = useState<string | null>(null)
  return (
    <div className="max-w-2xl space-y-3">
      <Pick value={e.optOut} onChange={optOut => onChange({ optOut, ...(optOut === 'link' && /\breply\b/i.test(e.optOutText) ? { optOutText: 'Unsubscribe' } : optOut === 'line' && e.optOutText === 'Unsubscribe' ? { optOutText: DEFAULT_EMAIL.optOutText } : {}) })} options={[['line', 'Ask them to reply'], ['link', 'An unsubscribe link', link.missing ? (e.optOut === 'link' ? link.without : `Needs ${link.name}`) : undefined], ['none', 'Nothing', 'Many countries require a way to opt out of marketing emails']]} />
      {e.optOut === 'link' && <NeedNote name="unsubscribe_links" />}
      {e.optOut !== 'none' && <Input aria-label="Text at the end of each email" value={text ?? e.optOutText} maxLength={300} onChange={x => setText(x.target.value)} onBlur={() => { if (text?.trim() && text.trim() !== e.optOutText) onChange({ optOutText: text.trim() }); setText(null) }} onKeyDown={x => { if (x.key === 'Enter') x.currentTarget.blur() }} />}
      <Toggle label="Unsubscribe button in their mail app" note="Gmail and others show it next to your name. People who use it do not mark you as spam." checked={e.optOutHeader} onChange={optOutHeader => onChange({ optOutHeader })} />
    </div>
  )
}
function Interested({ s, set }: { s: Sending; set: (patch: Partial<Sending>) => void }) {
  const { data: pipelines = [] } = usePipelines(), first = pipelines[0], at = s.onInterested
  return (
    <div className="space-y-3">
      <Toggle label="Add an opportunity" checked={!!at} disabled={!first} onChange={on => set({ onInterested: on ? { pipelineId: first.id, stageId: first.stages[0].id } : null })} />
      {at && (
        <Select value={at.stageId} onValueChange={stageId => set({ onInterested: { stageId, pipelineId: pipelines.find(p => p.stages.some(x => x.id === stageId))!.id } })}>
          <SelectTrigger aria-label="Stage" className="ml-11 w-72 max-w-[calc(100%-2.75rem)]"><SelectValue placeholder="Choose a stage" /></SelectTrigger>
          <SelectContent>{pipelines.flatMap(p => p.stages.map(x => <SelectItem key={x.id} value={x.id}>{pipelines.length > 1 ? `${p.name}: ${x.name}` : x.name}</SelectItem>))}</SelectContent>
        </Select>
      )}
    </div>
  )
}

// ---- Small inputs ----

function Line({ label, note, children }: { label: string; note?: string; children: ReactNode | ((id: string) => ReactNode) }) {
  const id = useId()
  return <div className="grid grid-cols-[11rem_minmax(0,1fr)] items-start gap-x-4 max-sm:grid-cols-1 max-sm:gap-y-1.5"><label htmlFor={id} className="pt-2 leading-tight max-sm:pt-0">{label}</label><div className="min-w-0">{typeof children === 'function' ? children(id) : children}{note && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">{note}</p>}</div></div>
}
function Toggle({ label, note, checked, onChange, disabled }: { label: string; note?: ReactNode; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return <div className={cn('flex items-start gap-3', disabled && 'opacity-60')}><Switch id={id} className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={onChange} /><label htmlFor={id} className="min-w-0 leading-snug">{label}{note && <span className="block text-[13px] text-pretty text-muted-foreground">{note}</span>}</label></div>
}
/** Saves when you leave it or press Enter. Empty is null. */
function Num({ id, label, placeholder, value, min = 1, max, onChange }: { id?: string; label?: string; /** What counts while it is empty. */ placeholder?: string; value: number | null; min?: number; max: number; onChange: (n: number | null) => void }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => { if (text === null) return; setText(null); const n = text.trim() === '' ? null : Math.min(max, Math.max(min, Math.round(Number(text)))); if (n !== value && !Number.isNaN(n)) onChange(n) }
  return <Input id={id} aria-label={label} placeholder={placeholder} type="number" inputMode="numeric" min={min} max={max} className="w-28 tabular-nums" value={text ?? value ?? ''} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
const Time = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => <Input type="time" aria-label={label} className="h-8 w-26 text-[13px]! text-foreground [&::-webkit-calendar-picker-indicator]:hidden" value={value} onChange={e => { if (e.target.value) onChange(e.target.value) }} />
function Day({ value, placeholder, onChange }: { value: string | null; placeholder: string; onChange: (day: string | null) => void }) {
  return <DateTimePicker withTime={false} placeholder={placeholder} className="w-56" value={value ? new Date(`${value}T00:00`).getTime() : null} onChange={ms => onChange(ms ? new Date(ms).toLocaleDateString('en-CA') : null)} />
}
function Pick<T extends string>({ value, options, onChange, inline }: { value: T; options: readonly (readonly [T, string, string?])[]; onChange: (v: T) => void; inline?: boolean }) {
  const name = useId()
  return <RadioGroup value={value} onValueChange={v => onChange(v as T)} className={cn('gap-2.5', inline && 'flex flex-wrap gap-x-6')}>{options.map(([v, label, note]) => <div key={v} className="flex items-start gap-2.5"><RadioGroupItem id={`${name}${v}`} value={v} className="mt-0.5" /><label htmlFor={`${name}${v}`} className="leading-snug">{label}{note && <span className="block text-[13px] text-muted-foreground">{note}</span>}</label></div>)}</RadioGroup>
}
/** Email addresses with commas. What is not one stays in the box and says so. */
function Addresses({ id, value, onChange }: { id: string; value: string[]; onChange: (list: string[]) => void }) {
  const [text, setText] = useState<string | null>(null)
  const commit = () => {
    if (text === null) return
    const list = [...new Set(text.split(/[,;\s]+/).map(a => a.trim().toLowerCase()).filter(Boolean))], wrong = list.find(a => !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a))
    if (wrong) return void toast.error(`"${wrong}" is not an email address`)
    setText(null)
    if (list.join() !== value.join()) onChange(list)
  }
  return <Input id={id} value={text ?? value.join(', ')} placeholder="name@example.com" onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
