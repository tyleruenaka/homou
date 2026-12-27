import { useMutation } from '@tanstack/react-query'
import { format, parse } from 'date-fns'
import { CalendarX, ChevronDown, ChevronRight, Copy, Plus, Trash2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { DateRange } from 'react-day-picker'
import { toast } from 'sonner'
import { teamOfOne } from '@shared/booking'
import type { Availability, Calendar, DayKey } from '@shared/types'
import { useConfirm } from '@/components/app/confirm'
import { MergeField } from '@/components/app/merge-field'
import { EmptyState } from '@/components/app/page'
import { COLORS, Swatches } from '@/components/app/swatches'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Calendar as DatePicker } from '@/components/ui/calendar'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { bookingOf, CopyLink, NoLinkYet, useBookingPages } from '@/features/calendar/booking-links'
import { useBookingRules } from '@/features/calendar/data'
import { TypeFaces, WithMore, withOnly, WithWhom } from '@/features/calendar/type-people'
import { WherePicker } from '@/features/calendar/where'
import { useSearchParams } from '@/hooks/use-search-params'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { useAccount, useCalendars, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { BookingPage, useWidget } from './booking-page'
import { blurOnEnter, leaving, Line, Stack, useSave, type Rules } from './calendar-rows'
import { GoogleCalendars, GoogleForType } from './google-calendars'
import { Group } from './group'

const WEEK: { key: DayKey; short: string; label: string }[] = [
  { key: 'mon', short: 'Mon', label: 'Monday' }, { key: 'tue', short: 'Tue', label: 'Tuesday' }, { key: 'wed', short: 'Wed', label: 'Wednesday' }, { key: 'thu', short: 'Thu', label: 'Thursday' }, { key: 'fri', short: 'Fri', label: 'Friday' }, { key: 'sat', short: 'Sat', label: 'Saturday' }, { key: 'sun', short: 'Sun', label: 'Sunday' },
]

export function CalendarSettings() {
  const { data: types, isError, refetch } = useCalendars()
  const { data: rules, isError: noRules, refetch: refetchRules } = useBookingRules()
  const { data: account } = useAccount()
  // Here already, so that nothing moves when a type opens.
  useWidget()
  // Kept in the address, so the calendar can link here and Back closes it.
  const [params, setParams] = useSearchParams()
  const openId = params.get('type'), tab = params.get('tab') === 'booking' ? 'booking' : 'setup'
  const show = (type: string | null, tab?: string) => setParams({ ...(type && { type }), ...(type && tab === 'booking' && { tab }) }, { replace: !type || !!openId, preventScrollReset: true })
  const { urlOf, waits } = useBookingPages()
  const [adding, setAdding] = useState(false)
  if (isError || noRules) return <EmptyState icon={CalendarX} title="Your appointment types did not load"><Button variant="outline" onClick={() => { void refetch(); void refetchRules() }}>Try again</Button></EmptyState>
  if (!types || !rules || !account) return <div className="flex flex-col gap-3"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-32" /></div>
  const opened = types.find(t => t.id === openId)
  return (
    <div className="flex flex-col gap-8">
      <Group title="Appointment types" description="Each type has its own length, hours and rules, and its own color on the calendar." actions={<Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plus />Add type</Button>}>
        <ul className="divide-y rounded-lg border">
          {types.map(t => (
            <li key={t.id} className="flex items-center hover:bg-accent/60">
              <button type="button" onClick={() => show(t.id)} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: t.color }} />
                <span className="min-w-0 flex-1"><span className={cn('block truncate font-medium', !t.active && 'text-muted-foreground')}>{t.name}</span><span className="block truncate text-[13px] text-muted-foreground">{t.durationMin} min, {hoursText(t.availability)}</span></span>
                <TypeFaces type={t} />
                {t.id === account.primaryCalendarId && <Badge variant="secondary">Default</Badge>}
                {!t.active && <Badge variant="outline">Off</Badge>}
                {!urlOf(t) && !waits(t) && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
              </button>
              {urlOf(t) && <span className="pr-3"><CopyLink url={urlOf(t)!} label={`Copy the booking link of ${t.name}`} variant="outline" size="xs">Link</CopyLink></span>}
              {waits(t) && <span className="pr-3"><NoLinkYet label={`Copy the booking link of ${t.name}`} variant="outline" size="xs">Link</NoLinkYet></span>}
            </li>
          ))}
        </ul>
      </Group>
      <GoogleCalendars />
      <DaysOff rules={rules} />
      {/* Boxes save when you leave them, and Escape closes the sheet without leaving the box. */}
      <Sheet open={!!opened} onOpenChange={open => { if (!open) { (document.activeElement as HTMLElement | null)?.blur(); show(null) } }}>
        <SheetContent className={cn('w-full gap-0 overflow-y-auto outline-none sm:max-w-lg', tab === 'booking' && 'lg:max-w-4xl')} onOpenAutoFocus={e => e.preventDefault()}>
          {opened && <TypeEditor key={opened.id} type={opened} rules={rules} isDefault={opened.id === account.primaryCalendarId} isOnly={types.length === 1} timezone={account.timezone} tab={tab} onTab={t => show(opened.id, t)} onClose={() => show(null)} />}
        </SheetContent>
      </Sheet>
      <AddType open={adding} onOpenChange={setAdding} used={types.map(t => t.color)} onAdded={id => show(id)} />
    </div>
  )
}

/** The booking pages somebody has alone, for My profile. Everybody may have one, whatever else they may do here. */
export function MyBookingPage() {
  const me = useMe(), { data: types } = useCalendars(), { data: rules } = useBookingRules(), { data: account } = useAccount(), { urlOf, waits } = useBookingPages(), save = useSave()
  const [openId, setOpenId] = useState<string | null>(null), [tab, setTab] = useState<'setup' | 'booking'>('setup')
  useWidget()
  const make = useMutation({
    mutationFn: () => api.post<Calendar>('/calendars', { name: `Meeting with ${me!.name.split(' ')[0]}`, durationMin: 30, intervalMin: 30, color: me!.color, team: teamOfOne(me!.id), booking: { on: true } }),
    onSuccess: t => { setTab('booking'); setOpenId(t.id) },
  })
  if (!me || !types || !rules || !account) return <Skeleton className="h-16" />
  const mine = types.filter(t => withOnly(t, me.id)), opened = types.find(t => t.id === openId)
  return (
    <div id="booking-page" className="scroll-mt-28">
      <p className="mb-1.5 text-[13px] font-medium">Your booking page</p>
      {mine.length ? (
        <ul className="divide-y rounded-lg border">
          {mine.map(t => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 pr-2 pl-3.5">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: t.color }} />
              <span className="min-w-40 flex-1"><span className="block truncate font-medium">{t.name}</span><span className="block truncate text-[13px] text-muted-foreground">{t.durationMin} min, {hoursText(t.availability)}{t.active ? '' : ', off'}</span></span>
              <span className="ml-auto flex items-center gap-1">{urlOf(t) ? <CopyLink url={urlOf(t)!} variant="outline" size="sm">Copy link</CopyLink> : waits(t) ? <NoLinkYet label="Copy link" variant="outline" size="sm">Copy link</NoLinkYet> : t.active && <Button variant="outline" size="sm" onClick={() => void save.type(t.id, { booking: { on: true } })}>Turn on its page</Button>}
              <Button variant="ghost" size="sm" onClick={() => { setTab('setup'); setOpenId(t.id) }}>Change</Button></span>
            </li>
          ))}
        </ul>
      ) : <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg border border-dashed px-4 py-3"><p className="min-w-52 flex-1 text-[13px] text-pretty text-muted-foreground">A link of your own, where people pick a time that is open on your calendar.</p><Button variant="outline" size="sm" disabled={make.isPending} onClick={() => make.mutate()}><Plus />Make your page</Button></div>}
      <Sheet open={!!opened} onOpenChange={open => { if (!open) { (document.activeElement as HTMLElement | null)?.blur(); setOpenId(null) } }}>
        <SheetContent className={cn('w-full gap-0 overflow-y-auto outline-none sm:max-w-lg', tab === 'booking' && 'lg:max-w-4xl')} onOpenAutoFocus={e => e.preventDefault()}>
          {opened && <TypeEditor key={opened.id} type={opened} rules={rules} isDefault={opened.id === account.primaryCalendarId} isOnly={types.length === 1} timezone={account.timezone} tab={tab} onTab={setTab} onClose={() => setOpenId(null)} />}
        </SheetContent>
      </Sheet>
    </div>
  )
}

const clock = (hhmm: string) => (hhmm === '24:00' ? 'midnight' : format(parse(hhmm, 'HH:mm', 0), hhmm.endsWith(':00') ? 'h a' : 'h:mm a'))
/** "Mon to Fri, 9 AM to 5 PM", or a count when the days differ. */
function hoursText(hours: Availability) {
  const open = WEEK.filter(d => hours[d.key]?.length)
  if (!open.length) return 'no hours set'
  const same = new Set(open.map(d => JSON.stringify(hours[d.key]))).size === 1
  const inARow = open.length > 2 && WEEK.indexOf(open.at(-1)!) - WEEK.indexOf(open[0]) === open.length - 1
  const days = open.length === 7 ? 'every day' : inARow ? `${open[0].short} to ${open.at(-1)!.short}` : open.map(d => d.short).join(', ')
  return same ? `${days}, ${hours[open[0].key]!.map(r => `${clock(r.start)} to ${clock(r.end)}`).join(' and ')}` : `${days}, hours vary`
}

function AddType({ open, onOpenChange, used, onAdded }: { open: boolean; onOpenChange: (open: boolean) => void; used: string[]; onAdded: (id: string) => void }) {
  const [name, setName] = useState('')
  const [minutes, setMinutes] = useState('30')
  const length = Number(minutes)
  const add = useMutation({
    mutationFn: () => api.post<Calendar>('/calendars', { name: name.trim(), durationMin: length, intervalMin: Math.min(30, length), color: (COLORS.find(([c]) => !used.some(u => u.toLowerCase() === c.toLowerCase())) ?? COLORS[0])[0] }),
    onSuccess: t => { onOpenChange(false); setName(''); setMinutes('30'); onAdded(t.id) },
  })
  const ready = !!name.trim() && length >= 5 && length <= 1440
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready && !add.isPending) add.mutate() }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Add an appointment type</DialogTitle><DialogDescription>It starts open on weekdays, 9 to 5. You can change that next.</DialogDescription></DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5"><Label htmlFor="type-name">Name</Label><Input id="type-name" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Follow-up call" /></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="type-length">How long is it?</Label><InputGroup className="w-36"><InputGroupInput id="type-length" type="number" min={5} max={1440} value={minutes} onChange={e => setMinutes(e.target.value)} /><InputGroupAddon align="inline-end"><InputGroupText>minutes</InputGroupText></InputGroupAddon></InputGroup></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={!ready || add.isPending}>Add type</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const NOTICE: [number, string][] = [[0, 'None'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [720, '12 hours'], [1440, '1 day'], [2880, '2 days'], [4320, '3 days'], [10080, '1 week']]
const GAPS: [number, string][] = [[0, 'None'], [5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [120, '2 hours']]
const inWords = (min: number) => (min % 1440 === 0 ? plural(min / 1440, 'day') : min % 60 === 0 ? plural(min / 60, 'hour') : plural(min, 'minute'))

function TypeEditor({ type, rules, isDefault, isOnly, timezone, tab, onTab, onClose }: { type: Calendar; rules: Rules; isDefault: boolean; isOnly: boolean; timezone: string; tab: 'setup' | 'booking'; onTab: (tab: 'setup' | 'booking') => void; onClose: () => void }) {
  const save = useSave()
  const confirm = useConfirm()
  const set = (patch: Partial<Calendar>) => void save.type(type.id, patch)
  const [name, setName] = useState(type.name)
  const [place, setPlace] = useState(type.locationValue ?? '')
  const [title, setTitle] = useState(type.titleTemplate)
  const [notes, setNotes] = useState(type.notesTemplate ?? '')
  // A page of one's own is for everybody. What counts for every type is part of the setup.
  const me = useMe(), setup = !me || me.rights.setup
  const setLimit = (n: number | null) => { const { [type.id]: _, ...others } = rules.dailyLimits; void save.rules({ dailyLimits: n ? { ...others, [type.id]: n } : others }) }
  const remove = useMutation({ mutationFn: () => api.del(`/calendars/${type.id}`), onSuccess: () => { onClose(); toast(`${type.name} deleted`) } })
  const askRemove = async () => { if (await confirm({ title: `Delete ${type.name}?`, description: 'Its past appointments are deleted too. To keep them, turn it off instead.', action: 'Delete', destructive: true })) remove.mutate() }
  return (
    <>
      <SheetHeader className="gap-0.5 px-5 pt-4 pb-1"><SheetTitle className="truncate pr-8">{type.name}</SheetTitle><SheetDescription className="text-[13px]">Changes save as you make them.</SheetDescription></SheetHeader>
      <TabBar aria-label="Settings of this type" className="sticky top-0 z-10 bg-background px-2.5">
        <TabButton active={tab === 'setup'} onClick={() => onTab('setup')}>Setup</TabButton>
        <TabButton active={tab === 'booking'} onClick={() => onTab('booking')}>Booking page{bookingOf(type).on && <span className="size-1.5 rounded-full bg-success" title="On" />}</TabButton>
      </TabBar>
      {tab === 'booking' ? <BookingPage type={type} /> : <div className="flex flex-col gap-7 px-5 py-5">
        <div className="flex flex-col gap-4">
          <Stack label="Name">{id => <Input id={id} value={name} onChange={e => setName(e.target.value)} onKeyDown={blurOnEnter} onBlur={() => { if (!name.trim()) setName(type.name); else if (name.trim() !== type.name) set({ name: name.trim() }) }} />}</Stack>
          <Stack label="Color">{() => <Swatches value={type.color} onChange={color => set({ color })} />}</Stack>
          <WithWhom type={type} onChange={set} />
        </div>
        <div className="flex flex-col divide-y rounded-lg border">
          <Line label="Length"><NumberBox label="Length" unit="minutes" min={5} max={1440} value={type.durationMin} onChange={n => { if (n) set({ durationMin: n }) }} /></Line>
          <Line label="Free time before" text="Keeps this much open before each one."><Choice label="Free time before" value={type.bufferBeforeMin} options={GAPS} onChange={bufferBeforeMin => set({ bufferBeforeMin })} /></Line>
          <Line label="Free time after" text="Keeps this much open after each one."><Choice label="Free time after" value={type.bufferAfterMin} options={GAPS} onChange={bufferAfterMin => set({ bufferAfterMin })} /></Line>
          <Line label="Shortest notice" text="Nobody can book closer to the start than this."><Choice label="Shortest notice" value={type.minNoticeMin} options={NOTICE} onChange={minNoticeMin => set({ minNoticeMin })} /></Line>
          <Line label="How far ahead" text="The furthest day that can be booked."><NumberBox label="How far ahead" unit="days" min={1} max={365} value={type.maxDaysAhead} onChange={n => { if (n) set({ maxDaysAhead: n }) }} /></Line>
          {setup && <Line label="Most per day" text="Leave blank for no limit."><NumberBox label="Most per day" unit="a day" min={1} max={100} value={rules.dailyLimits[type.id] ?? null} onChange={setLimit} placeholder="No limit" /></Line>}
        </div>
        <div className="flex flex-col gap-3">
          <Stack label="Where it happens">{id => <WherePicker id={id} options={['google_meet', 'phone', 'custom']} value={type.locationType} onChange={locationType => set({ locationType })} address={place} onAddress={setPlace} onKeyDown={blurOnEnter} onBlur={() => { if (place.trim() !== (type.locationValue ?? '')) set({ locationValue: place.trim() || null }) }} soon="Google makes a link for each appointment." />}</Stack>
        </div>
        <GoogleForType type={type} onChange={set} />
        <HoursEditor saved={type.availability} timezone={timezone} onSave={availability => set({ availability })} />
        <div className="flex flex-col divide-y rounded-lg border">
          {setup && <Line label="Use by default" text={isDefault ? 'To change it, turn this on for another type.' : 'Chosen first when you book someone.'}><Switch aria-label="Use by default" checked={isDefault} disabled={isDefault || !type.active} onCheckedChange={() => void save.makeDefault(type.id)} /></Line>}
          <Line label="Open for booking" text="When off, it offers no times. Existing appointments stay."><Switch aria-label="Open for booking" checked={type.active} onCheckedChange={active => set({ active })} /></Line>
        </div>
        <Collapsible className="flex flex-col gap-4">
          <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group -ml-2.5 self-start text-muted-foreground"><ChevronDown className="-rotate-90 transition-transform group-data-[state=open]:rotate-0" />More options</Button></CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4">
            <WithMore type={type} onChange={set} />
            <div className="flex flex-col divide-y rounded-lg border">
              <Line label="Offer a time every" text="30 minutes gives 9:00, 9:30, 10:00."><NumberBox label="Offer a time every" unit="minutes" min={5} max={1440} value={type.intervalMin} onChange={n => { if (n) set({ intervalMin: n }) }} /></Line>
              <Line label="People per time" text="More than 1 lets a group share the same time."><NumberBox label="People per time" unit="people" min={1} max={100} value={type.perSlot} onChange={n => { if (n) set({ perSlot: n }) }} /></Line>
              <Line label="Confirm right away" text="When off, new ones wait as not confirmed."><Switch aria-label="Confirm right away" checked={type.autoConfirm} onCheckedChange={autoConfirm => set({ autoConfirm })} /></Line>
            </div>
            <Stack label="Title for new appointments">{id => <div onBlur={leaving(() => { if (title.trim() && title !== type.titleTemplate) set({ titleTemplate: title }) })}><MergeField id={id} multiline={false} value={title} onChange={setTitle} /></div>}</Stack>
            <Stack label="Notes added to new appointments">{id => <div onBlur={leaving(() => { if (notes !== (type.notesTemplate ?? '')) set({ notesTemplate: notes || null }) })}><MergeField id={id} rows={3} value={notes} onChange={setNotes} placeholder="Optional" /></div>}</Stack>
          </CollapsibleContent>
        </Collapsible>
        {!isOnly && (setup || me?.rights.delete) && <Button variant="ghost" size="sm" className="-ml-2.5 self-start text-destructive hover:text-destructive" onClick={askRemove} disabled={remove.isPending}><Trash2 />Delete this type</Button>}
      </div>}
    </>
  )
}
function NumberBox({ label, unit, value, min, max, placeholder, onChange }: { label: string; unit: string; value: number | null; min: number; max: number; placeholder?: string; onChange: (value: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = draft.trim() ? Math.min(max, Math.max(min, Math.round(Number(draft)))) : null
    setDraft(null)
    if (n !== value && !Number.isNaN(n)) onChange(n)
  }
  return (
    <InputGroup className="w-34">
      <InputGroupInput aria-label={`${label}, ${unit}`} type="number" min={min} max={max} placeholder={placeholder} value={draft ?? value ?? ''} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={blurOnEnter} className="tabular-nums" />
      {(draft ?? value) !== null && draft !== '' && <InputGroupAddon align="inline-end"><InputGroupText className="font-normal">{unit}</InputGroupText></InputGroupAddon>}
    </InputGroup>
  )
}
function Choice({ label, value, options, onChange }: { label: string; value: number; options: [number, string][]; onChange: (value: number) => void }) {
  const all = options.some(([n]) => n === value) ? options : [...options, [value, inWords(value)] as [number, string]].sort((a, b) => a[0] - b[0])
  return <Select value={String(value)} onValueChange={v => onChange(Number(v))}><SelectTrigger aria-label={label} className="w-34"><SelectValue /></SelectTrigger><SelectContent>{all.map(([n, text]) => <SelectItem key={n} value={String(n)}>{text}</SelectItem>)}</SelectContent></Select>
}

type Ranges = { start: string; end: string }[]
const hoursProblem = (ranges: Ranges) => {
  if (ranges.some(r => !r.start || !r.end || r.end <= r.start)) return 'Closing time must be after opening time'
  const inOrder = [...ranges].sort((a, b) => a.start.localeCompare(b.start))
  return inOrder.some((r, i) => i > 0 && r.start < inOrder[i - 1].end) ? 'These times overlap' : null
}
function HoursEditor({ saved, timezone, onSave }: { saved: Availability; timezone: string; onSave: (hours: Availability) => void }) {
  const me = useMe()
  const [hours, setHours] = useState(saved)
  const commit = (next: Availability) => {
    setHours(next)
    // A day that is not finished keeps its last good hours, so the other days still save.
    const good = Object.fromEntries(WEEK.map(({ key }) => [key, hoursProblem(next[key] ?? []) ? saved[key] ?? [] : next[key] ?? []]))
    if (WEEK.some(({ key }) => JSON.stringify(good[key]) !== JSON.stringify(saved[key] ?? []))) onSave(good)
  }
  const change = (key: DayKey, ranges: Ranges) => ({ ...hours, [key]: ranges })
  const addRange = (key: DayKey) => {
    const last = (hours[key] ?? []).at(-1)
    const from = Math.min(22, Number(last?.end.slice(0, 2) ?? 8) + 1)
    commit(change(key, [...(hours[key] ?? []), { start: `${String(from).padStart(2, '0')}:00`, end: `${String(Math.min(24, from + 2)).padStart(2, '0')}:00` }]))
  }
  return (
    <div className="flex flex-col gap-2">
      <div><h3 className="font-medium">Weekly hours</h3><p className="text-[13px] text-muted-foreground">When this can be booked, in {timezone.split('/').at(-1)!.replaceAll('_', ' ')} time.{!me?.alone && me ? ' Inside these, the working hours of whoever it is with count.' : ''}</p></div>
      <div className="divide-y rounded-lg border">
        {WEEK.map(({ key, label, short }) => {
          const ranges = hours[key] ?? [], problem = hoursProblem(ranges)
          return (
            <div key={key} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 px-3.5 py-2" role="group" aria-label={label}>
              <label className="flex h-8 w-20 shrink-0 cursor-pointer items-center gap-2.5"><Switch size="sm" checked={ranges.length > 0} onCheckedChange={on => commit(change(key, on ? saved[key]?.length ? saved[key] : [{ start: '09:00', end: '17:00' }] : []))} aria-label={`Open on ${label}`} />{short}</label>
              <div className={cn('flex min-w-0 flex-col gap-1.5 sm:flex-1', ranges.length ? 'order-last w-full sm:order-none sm:w-auto' : 'flex-1')}>
                {!ranges.length && <span className="flex h-8 items-center text-muted-foreground">Closed</span>}
                {ranges.map((r, i) => {
                  const edit = (patch: Partial<Ranges[number]>) => setHours(change(key, ranges.map((x, j) => (j === i ? { ...x, ...patch } : x))))
                  const box = 'h-8 w-full min-w-0 px-2 tabular-nums [&::-webkit-calendar-picker-indicator]:hidden'
                  return (
                    <div key={i} className="flex items-center gap-1.5" onBlur={leaving(() => commit(hours))}>
                      <Input type="time" aria-label={`${label} opens`} aria-invalid={!!problem} value={r.start} onChange={e => edit({ start: e.target.value })} onKeyDown={blurOnEnter} className={box} />
                      <span className="text-muted-foreground">to</span>
                      {/* A time box cannot show 24:00, so midnight as a closing time means the end of the day. */}
                      <Input type="time" aria-label={`${label} closes`} aria-invalid={!!problem} value={r.end === '24:00' ? '00:00' : r.end} onChange={e => edit({ end: e.target.value === '00:00' ? '24:00' : e.target.value })} onKeyDown={blurOnEnter} className={box} />
                      <Button variant="ghost" size="icon-xs" aria-label={`Remove these ${label} hours`} className={cn(ranges.length < 2 && 'invisible')} onClick={() => commit(change(key, ranges.filter((_, j) => j !== i)))}><X /></Button>
                    </div>
                  )
                })}
                {problem && <span role="alert" className="text-[13px] text-destructive">{problem}</span>}
              </div>
              {ranges.length > 0 && <div className="ml-auto flex h-8 shrink-0 items-center"><Button variant="ghost" size="icon-xs" aria-label={`Add more hours on ${label}`} title="Add more hours" onClick={() => addRange(key)}><Plus /></Button><CopyHours from={key} disabled={!!problem} onCopy={days => commit({ ...hours, ...Object.fromEntries(days.map(d => [d, ranges])) })} /></div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}
function CopyHours({ from, disabled, onCopy }: { from: DayKey; disabled: boolean; onCopy: (days: DayKey[]) => void }) {
  const others = WEEK.filter(d => d.key !== from)
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState<DayKey[]>([])
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (o) setDays([]) }}>
      <PopoverTrigger asChild><Button variant="ghost" size="icon-xs" disabled={disabled} aria-label={`Copy ${WEEK.find(d => d.key === from)!.label} hours to other days`} title="Copy to other days"><Copy /></Button></PopoverTrigger>
      <PopoverContent align="end" className="flex w-52 flex-col gap-1 p-2">
        <span className="px-2 py-1 text-[13px] text-muted-foreground">Copy these hours to</span>
        {others.map(d => <label key={d.key} className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent"><Checkbox checked={days.includes(d.key)} onCheckedChange={on => setDays(on ? [...days, d.key] : days.filter(x => x !== d.key))} />{d.label}</label>)}
        <Button size="sm" variant="secondary" className="mt-1" disabled={!days.length} onClick={() => { onCopy(days); setOpen(false) }}>Copy</Button>
      </PopoverContent>
    </Popover>
  )
}

const toDate = (key: string) => parse(key, 'yyyy-MM-dd', new Date())
const dayKey = (d: Date) => format(d, 'yyyy-MM-dd')
const offLabel = ({ from, to }: { from: string; to: string }) => (from === to ? format(toDate(from), 'EEE, MMM d, yyyy') : `${format(toDate(from), from.slice(0, 4) === to.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy')} to ${format(toDate(to), 'MMM d, yyyy')}`)

function DaysOff({ rules }: { rules: Rules }) {
  const save = useSave()
  const [open, setOpen] = useState(false)
  const [range, setRange] = useState<DateRange | undefined>()
  const [label, setLabel] = useState('')
  const [showPast, setShowPast] = useState(false)
  const today = dayKey(new Date())
  const sorted = [...rules.daysOff].sort((a, b) => a.from.localeCompare(b.from))
  const coming = sorted.filter(d => d.to >= today), past = sorted.filter(d => d.to < today)
  const add = () => {
    if (!range?.from) return
    void save.rules({ daysOff: [...rules.daysOff, { from: dayKey(range.from), to: dayKey(range.to ?? range.from), ...(label.trim() && { label: label.trim() }) }] })
    setOpen(false)
  }
  const remove = async (off: Rules['daysOff'][number]) => {
    const before = rules.daysOff
    if (await save.rules({ daysOff: before.filter(d => d !== off) })) toast('Day off removed', { description: offLabel(off), action: { label: 'Undo', onClick: () => void save.rules({ daysOff: before }) } })
  }
  return (
    <Group title="Days off" description="No times are offered on these days, for any type. You can still book someone yourself." actions={(
        <Dialog open={open} onOpenChange={o => { setOpen(o); if (o) { setRange(undefined); setLabel('') } }}>
          <DialogTrigger asChild><Button size="sm" variant="outline"><Plus />Add days off</Button></DialogTrigger>
          <DialogContent className="w-auto sm:max-w-none">
            <DialogHeader><DialogTitle>Add days off</DialogTitle><DialogDescription>{range?.from ? offLabel({ from: dayKey(range.from), to: dayKey(range.to ?? range.from) }) : 'Pick a day, or a first and last day.'}</DialogDescription></DialogHeader>
            <DatePicker mode="range" selected={range} onSelect={setRange} disabled={{ before: new Date() }} className="mx-auto p-0" />
            <Input aria-label="What for" value={label} onChange={e => setLabel(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} placeholder="What for (optional)" />
            <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={!range?.from} onClick={add}>Add days off</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}>
      <div className="flex flex-col gap-3">
        {coming.length || (showPast && past.length) ? (
          <ul className="divide-y rounded-lg border">
            {[...(showPast ? past : []), ...coming].map(d => <li key={`${d.from}${d.to}${d.label}`} className="flex items-center gap-3 py-2 pr-2 pl-4"><span className="min-w-0 flex-1 truncate"><span className="tabular-nums">{offLabel(d)}</span>{d.label && <span className="text-muted-foreground">, {d.label}</span>}</span><Button variant="ghost" size="icon-sm" aria-label={`Remove ${offLabel(d)}`} onClick={() => remove(d)}><X /></Button></li>)}
          </ul>
        ) : <p className="rounded-lg border border-dashed px-4 py-5 text-center text-muted-foreground">No days off coming up.</p>}
        {past.length > 0 && <Button variant="ghost" size="sm" className="-ml-2.5 self-start text-muted-foreground" onClick={() => setShowPast(!showPast)}>{showPast ? 'Hide past days off' : `Show ${plural(past.length, 'past day off', 'past days off')}`}</Button>}
      </div>
    </Group>
  )
}
