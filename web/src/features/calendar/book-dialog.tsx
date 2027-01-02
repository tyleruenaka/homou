import { useMutation, useQuery } from '@tanstack/react-query'
import { addDays, differenceInCalendarDays, format, isSameDay, set, startOfDay } from 'date-fns'
import { ChevronLeft, ChevronRight, ChevronDown, Info, Plus, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { CALL, isMeetLink, MEET, whereOf, type Where } from '@shared/booking'
import type { AppointmentView, Calendar } from '@shared/types'
import { ContactPicker } from '@/components/app/contact'
import { DateTimePicker } from '@/components/app/date-time'
import { PeopleSelect, PersonPicker, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useNeed } from '@/features/needs/use-need'
import { api, qs } from '@/lib/api'
import { dayLabel, timeLabel } from '@/lib/format'
import { useAccount, useCalendars, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { longDay, timeRange, useAppointment, useAppointments, useBookingRules, useGoogleEvents } from './data'
import { findConflicts, openHours } from './hours'
import { firstName, newsOf, sendNews, startTell, TellBox, type Tell } from './tell'
import { LINK_COMES, WherePicker } from './where'

const DAY = 86_400_000, MINUTE = 60_000
type When = {
  /** A chosen time. Without `endAt` the appointment type decides how long it is. */
  startAt?: number
  endAt?: number
  /** Only a day: opens on that day's open times with nothing chosen yet. */
  day?: number
}
type Start = { contactId?: string | null; calendarId?: string; title?: string; /** The teammate whose time it is. */ assignedId?: string; onBooked?: (a: AppointmentView) => void } & When
type Props = { open: boolean; onOpenChange: (open: boolean) => void; appointmentId?: string | null } & Start

/** Books a new appointment, or edits the one in `appointmentId`. */
export function BookDialog({ open, onOpenChange, appointmentId, ...start }: Props) {
  const { data: account } = useAccount()
  const { data: calendars } = useCalendars()
  const { data: appt, error } = useAppointment(open ? appointmentId : null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem-var(--room-top))] gap-5 overflow-y-auto p-5 sm:max-w-xl" onOpenAutoFocus={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{appointmentId ? 'Edit appointment' : 'Book an appointment'}</DialogTitle>
          <DialogDescription className="sr-only">Choose who it is with, what kind it is and when it happens.</DialogDescription>
        </DialogHeader>
        {error ? <p className="text-muted-foreground">{error.message}</p>
          : !account || !calendars || (appointmentId && !appt) ? <div className="flex flex-col gap-4"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-40" /></div>
          : <BookForm key={appointmentId ?? 'new'} calendars={calendars} defaultId={account.primaryCalendarId} timezone={account.timezone} appt={appointmentId ? appt : undefined} {...start} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

const hhmm = (ms: number | undefined) => (ms ? format(ms, 'HH:mm') : '')
const onDay = (day: number, time: string) => { const [hours, minutes] = time.split(':').map(Number); return set(day, { hours, minutes, seconds: 0, milliseconds: 0 }).getTime() }
const Row = ({ label, htmlFor, children, className }: { label: string; htmlFor?: string; children: ReactNode; className?: string }) => <div className={cn('flex min-w-0 flex-col gap-1.5', className)}><Label htmlFor={htmlFor} className="text-[13px]">{label}</Label>{children}</div>

function BookForm({ calendars, defaultId, timezone, appt, contactId: givenContact, calendarId: givenType, title: givenTitle, assignedId: givenHost, onBooked, startAt: givenStart, endAt: givenEnd, day: givenDay, onDone }: { calendars: Calendar[]; defaultId: string | null; timezone: string; appt?: AppointmentView; onDone: () => void } & Start) {
  const choices = calendars.filter(c => c.active || c.id === appt?.calendarId)
  const fallback = choices.find(c => c.id === givenType) ?? choices.find(c => c.id === defaultId) ?? choices[0] ?? calendars[0]
  const [calendarId, setCalendarId] = useState(appt?.calendarId ?? fallback.id)
  const type = calendars.find(c => c.id === calendarId) ?? fallback
  const [withPerson, setWithPerson] = useState(appt ? !!appt.contactId : true)
  const [contactId, setContactId] = useState<string | null>(appt ? appt.contactId : givenContact ?? null)
  const first = appt?.startAt ?? givenStart
  const [day, setDay] = useState(startOfDay(first ?? givenDay ?? Date.now()).getTime())
  const [start, setStart] = useState(hhmm(first))
  const [minutes, setMinutes] = useState(first ? ((appt?.endAt ?? givenEnd ?? first + type.durationMin * MINUTE) - first) / MINUTE : type.durationMin)
  const [title, setTitle] = useState(appt?.title ?? givenTitle ?? '')
  const [chosenPlace, setPlace] = useState<Where | null>(null), [address, setAddress] = useState<string | null>(null)
  const [notes, setNotes] = useState(appt?.notes ?? '')
  const [details, setDetails] = useState(!!appt)
  const [tried, setTried] = useState(false)
  const invitations = useNeed('invitations')
  const { team, me, by, callIt } = usePeople(), [chosen, setHost] = useState(appt ? appt.assignedId : givenHost)
  const [mates, setMates] = useState(appt?.withIds ?? []), [adding, setAdding] = useState(false), t = type.team, together = !appt && withPerson && t?.mode === 'together' && !chosen
  // Without the right to give things to teammates it is theirs, or as the type says.
  const self = useMe(), mayGive = !!self?.rights.give, here = (id: string | null | undefined) => (id && ['active', 'invited'].includes(by(id)?.status ?? '') ? id : null)
  const preset = !me || appt ? null : !withPerson ? me.id : t?.mode === 'one' && t.people !== 'everyone' ? here(t.people[0]?.id) : t ? null : me.id
  const host = chosen ?? preset, all = host ? [host, ...mates.filter(id => id !== host)] : null

  // Until somebody chooses, it is where the type says, or whoever it is with. The link of one that is booked can still arrive while this is open.
  const theirs = t && t.people !== 'everyone' ? t.people.find(p => p.id === host)?.place?.trim() : null
  const usual = appt ? appt.location : withPerson ? theirs || { google_meet: MEET, phone: CALL, custom: type.locationValue }[type.locationType] : null
  const where = chosenPlace ?? (usual || appt || !withPerson ? whereOf(usual) : 'custom'), text = address ?? (whereOf(usual) === 'custom' ? usual! : '')
  const location = chosenPlace || address !== null ? { google_meet: MEET, phone: CALL, custom: text.trim(), none: '' }[where] : undefined

  const startAt = start ? onDay(day, start) : null
  const endAt = startAt && startAt + minutes * MINUTE
  const typeEnd = (time: string) => {
    if (!time || !startAt) return
    // Midnight as an end time means the end of the day.
    const end = time === '00:00' ? addDays(day, 1).getTime() : onDay(day, time)
    setMinutes((end - startAt) / MINUTE)
  }
  const problem = withPerson && !contactId ? 'Choose who it is with' : !startAt ? 'Choose a time' : minutes <= 0 ? 'The end must be after the start' : null

  const span = { from: day, to: addDays(day, 1).getTime() }
  const { data: nearby } = useAppointments({ ...span, project: 'all' })
  const { data: google } = useGoogleEvents(span)
  const { data: rules } = useBookingRules()
  const conflicts = startAt && endAt && minutes > 0 && !(me && !all) ? findConflicts({ id: appt?.id, startAt, endAt, who: all ?? undefined }, nearby, google) : []
  const unchanged = appt && appt.startAt === startAt && appt.endAt === endAt
  const closed = !!(startAt && endAt && withPerson && rules && !unchanged && !openHours([type], rules.daysOff, startAt, endAt, timezone).some(([from, to]) => from <= startAt && to >= endAt))

  const moving = !!appt && !!startAt && startAt !== appt.startAt && appt.contactId === contactId && withPerson
  const { data: news } = useQuery({ queryKey: ['appointments', 'news', appt?.id, startAt], queryFn: () => newsOf(appt!.id, { startAt: startAt! }), enabled: moving })
  const [tell, setTell] = useState<{ at: number; tell: Tell } | null>(null)
  const saying = moving && news ? (tell?.at === startAt ? tell.tell : startTell(news)) : null
  const save = useMutation({
    mutationFn: () => {
      const body = { calendarId: type.id, contactId: withPerson ? contactId : null, startAt: startAt!, endAt: endAt!, location, notes: notes.trim() ? notes : null, title: title.trim() || (withPerson ? undefined : 'Busy'), ...(me && { ...(host && (mayGive || host === me.id) && { assignedId: host }), withIds: all?.slice(1) ?? mates }), ...(self?.alone && { assignedId: chosen }) }
      return appt ? api.patch<AppointmentView>(`/appointments/${appt.id}`, body) : api.post<AppointmentView>('/appointments', body)
    },
    onSuccess: a => { if (news && saying?.on && saying.body.trim()) void sendNews(a, news, saying); else said(a); onBooked?.(a); onDone() },
  })
  const said = (a: AppointmentView) => {
    const alone = !appt && !!a.contactId && a.startAt > Date.now() && invitations.missing
    toast(appt ? 'Saved' : a.contactId ? 'Booked' : 'Time blocked', { description: `${a.contactName ?? a.title}, ${dayLabel(a.startAt)}, ${timeRange(a.startAt, a.endAt)}${alone ? `. ${invitations.title}, so ${firstName(a)} gets none.` : ''}`, ...(alone && { duration: 10_000, action: { label: 'Why?', onClick: invitations.ask } }) })
  }
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); setTried(true); if (!problem && !save.isPending) save.mutate() }
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-5">
      <ToggleGroup type="single" variant="outline" size="sm" value={withPerson ? 'person' : 'block'} onValueChange={v => { if (v) setWithPerson(v === 'person') }} aria-label="What to add">
        <ToggleGroupItem value="person">With someone</ToggleGroupItem>
        <ToggleGroupItem value="block">{!withPerson && host && me && host !== me.id ? `Block time for ${callIt(host)}` : 'Block time for me'}</ToggleGroupItem>
      </ToggleGroup>
      {withPerson ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Row label="Who"><ContactPicker value={contactId} onChange={setContactId} className={cn(tried && !contactId && 'border-destructive')} /></Row>
          <Row label="Appointment type" htmlFor="book-type">
            <Select value={type.id} onValueChange={id => { setCalendarId(id); setMinutes(calendars.find(c => c.id === id)!.durationMin) }}>
              <SelectTrigger id="book-type" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{choices.map(c => <SelectItem key={c.id} value={c.id}><span className="flex min-w-0 items-center gap-2"><span className="size-2 shrink-0 rounded-full" style={{ background: c.color }} /><span className="truncate">{c.name}</span><span className="shrink-0 text-muted-foreground">{c.durationMin} min</span></span></SelectItem>)}</SelectContent>
            </Select>
          </Row>
        </div>
      ) : <Row label="What for" htmlFor="book-title"><Input id="book-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Busy" /></Row>}

      {self?.alone && withPerson && <div className="grid gap-4 sm:grid-cols-2"><Row label="Assigned to"><PersonPicker aria-label="Assigned to" value={chosen === undefined ? self.id : chosen} onChange={setHost} /></Row></div>}
      {team.length > 0 && mayGive && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Row label="Teammate">
            {together ? <p className="flex min-h-9 items-center text-pretty">{t.people === 'everyone' ? 'Everybody in the team' : new Intl.ListFormat('en').format(t.people.map(p => callIt(p.id)).filter(Boolean))}</p>
              : <PersonPicker aria-label="Teammate" value={host} onChange={setHost} nobody={withPerson && t?.mode === 'shared' && !appt ? 'Whoever is free' : false} />}
          </Row>
          {!together && host && (adding || mates.length > 0
            ? <Row label="Also in it"><PeopleSelect aria-label="Also in it" everyone={false} value={mates} onChange={ids => setMates(ids === 'everyone' ? [] : ids.filter(id => id !== host))} /></Row>
            : <Button type="button" variant="ghost" size="sm" className="self-end justify-self-start text-muted-foreground" onClick={() => setAdding(true)}><Plus />Add teammate</Button>)}
        </div>
      )}

      <OpenTimes type={type} who={all?.join()} appointmentId={appt?.id} day={day} onDay={setDay} value={startAt} onPick={ms => { setDay(startOfDay(ms).getTime()); setStart(hhmm(ms)); if (!appt) setMinutes(type.durationMin) }} withSlots={withPerson} findFirst={!first && !givenDay} />

      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1.4fr_1fr_1fr]">
          <Row label="Day" className="col-span-2 sm:col-span-1"><DateTimePicker withTime={false} clearable={false} value={day} onChange={ms => { if (ms) setDay(ms) }} /></Row>
          <Row label="Starts" htmlFor="book-start"><Input id="book-start" type="time" value={start} aria-invalid={tried && !startAt} onChange={e => setStart(e.target.value)} /></Row>
          <Row label="Ends" htmlFor="book-end"><Input id="book-end" type="time" value={endAt ? hhmm(endAt) : ''} disabled={!startAt} aria-invalid={minutes <= 0} onChange={e => typeEnd(e.target.value)} /></Row>
        </div>
        {conflicts.map((c, i) => <p key={i} className="flex items-start gap-1.5 text-[13px]"><TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />Overlaps with {c.title}, {timeRange(c.startAt, c.endAt)}</p>)}
        {closed && <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" />Outside {me ? 'the' : 'your'} hours for {type.name}. You can still book it.</p>}
        {moving && news && <TellBox key={startAt} news={news} name={firstName(appt)} value={saying!} onChange={t => setTell({ at: startAt!, tell: t })} />}
        {!appt && startAt && startAt < Date.now() && <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" />This time has already passed, so nobody is messaged about it.</p>}
      </div>

      <Row label="Where" htmlFor="book-where">
        <WherePicker id="book-where" options={['google_meet', 'phone', 'custom', 'none']} value={where} onChange={setPlace} address={text} onAddress={setAddress} link={usual} soon={appt && whereOf(usual) === 'google_meet' ? (appt.syncError ? `Not on Google Calendar: ${appt.syncError}` : LINK_COMES) : `Google makes the link when you ${appt ? 'save' : 'book'}${host && me && host !== me.id ? `, if ${callIt(host)} has a Google Calendar here` : ''}.`} />
      </Row>

      <Collapsible open={details} onOpenChange={setDetails}>
        <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground"><ChevronDown className={cn('transition-transform', !details && '-rotate-90')} />{withPerson ? 'Title and notes' : 'Notes'}</Button></CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4 pt-3">
          {withPerson && <Row label="Title" htmlFor="book-title"><Input id="book-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Named for you if left blank" /></Row>}
          <Row label="Notes" htmlFor="book-notes"><Textarea id="book-notes" rows={3} value={notes} onChange={e => setNotes(e.target.value)} placeholder={me ? 'Only your team sees these' : 'Only you see these'} /></Row>
        </CollapsibleContent>
      </Collapsible>

      <div className="sticky -bottom-5 z-10 -mx-5 -mb-5 flex items-center justify-end gap-2 border-t bg-background px-5 py-3">
        {tried && problem && <span role="alert" className="mr-auto text-[13px] text-destructive">{problem}</span>}
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending && <Spinner />}{appt ? 'Save changes' : conflicts.length ? 'Book anyway' : !withPerson ? 'Block this time' : startAt ? `Book ${longDay(startAt)}, ${timeLabel(startAt)}` : 'Book'}</Button>
      </div>
    </form>
  )
}

/** A week of days with their open times as buttons. Also the day chooser when blocking time. */
function OpenTimes({ type, who, appointmentId, day, onDay, value, onPick, withSlots, findFirst }: { type: Calendar; /** Only when these teammates have time. Left out, it is as the type says. */ who?: string; appointmentId?: string; day: number; onDay: (day: number) => void; value: number | null; onPick: (startAt: number) => void; withSlots: boolean; findFirst: boolean }) {
  const today = startOfDay(Date.now())
  const weekStart = addDays(today, Math.floor(differenceInCalendarDays(day, today) / 7) * 7)
  const from = weekStart.getTime()
  const { data: slots, isPending, isError, refetch } = useQuery({ queryKey: ['appointments', 'slots', type.id, from, appointmentId, who], queryFn: () => api.get<number[]>(`/calendars/${type.id}/slots${qs({ from, to: from + 35 * DAY, ignore: appointmentId, who })}`), enabled: withSlots,
    // It reaches five weeks ahead, so the next week is in there already.
    placeholderData: (prev, last) => (last?.queryKey[2] === type.id && last.queryKey[5] === who ? prev : undefined) })
  // With no day asked for, start on the first one that has room.
  const looking = useRef(findFirst)
  useEffect(() => {
    if (!looking.current || !slots) return
    looking.current = false
    if (slots.length) onDay(startOfDay(slots[0]).getTime())
  }, [slots])
  if (!withSlots) return null
  const onThisDay = slots?.filter(s => isSameDay(s, day)) ?? []
  const next = slots?.find(s => s > day)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-medium">Open times</span>
        <div className="flex items-center gap-0.5 text-[13px] text-muted-foreground">
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Week before" onClick={() => onDay(addDays(day, -7).getTime())} disabled={from <= today.getTime()}><ChevronLeft /></Button>
          <span className="min-w-28 text-center tabular-nums">{format(weekStart, 'MMM d')} to {format(addDays(weekStart, 6), 'MMM d')}</span>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Week after" onClick={() => onDay(addDays(day, 7).getTime())}><ChevronRight /></Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-1.5" role="group" aria-label="Day">
        {Array.from({ length: 7 }, (_, i) => {
          const d = addDays(weekStart, i).getTime(), chosen = isSameDay(d, day), count = slots?.filter(s => isSameDay(s, d)).length
          return (
            <button key={d} type="button" aria-pressed={chosen} aria-label={`${format(d, 'EEEE, MMMM d')}, ${count ? `${count} open` : 'none open'}`} onClick={() => onDay(d)}
              className={cn('flex flex-col items-center rounded-md border py-1.5 text-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50', chosen && 'border-foreground bg-accent', !count && !chosen && 'border-transparent text-muted-foreground')}>
              {format(d, 'EEE')}<span className="text-sm font-medium tabular-nums">{format(d, 'd')}</span>
            </button>
          )
        })}
      </div>
      {isError ? <p role="alert" className="flex min-h-8 items-center gap-2 text-[13px] text-destructive">Open times could not be loaded.<Button type="button" variant="outline" size="xs" onClick={() => refetch()}>Try again</Button></p>
        : isPending ? <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-5">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
        : onThisDay.length ? (
          <div className="-m-1 grid max-h-32 grid-cols-4 gap-1.5 overflow-y-auto p-1 sm:grid-cols-5" role="group" aria-label={`Open times on ${longDay(day)}`}>
            {onThisDay.map(s => <Button key={s} type="button" variant="outline" size="sm" aria-pressed={s === value} onClick={() => onPick(s)} className={cn('px-1 font-normal tabular-nums shadow-none', s === value && 'border-brand bg-brand-soft font-medium text-brand hover:bg-brand-soft hover:text-brand dark:border-brand dark:bg-brand-soft dark:hover:bg-brand-soft')}>{timeLabel(s)}</Button>)}
          </div>
        ) : (
          <p className="flex min-h-8 flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
            Nothing open on {longDay(day)}.
            {next ? <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[13px] text-brand" onClick={() => onDay(startOfDay(next).getTime())}>Next open day: {longDay(next)}</Button> : ' Type any time below.'}
          </p>
        )}
    </div>
  )
}
