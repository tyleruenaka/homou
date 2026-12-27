import '@fullcalendar/react/skeleton.css'
import FullCalendar, { type CalendarOptions, type EventDisplayInfo } from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/react/daygrid'
import interactionPlugin from '@fullcalendar/react/interaction'
import listPlugin from '@fullcalendar/react/list'
import timeGridPlugin from '@fullcalendar/react/timegrid'
import { differenceInCalendarDays, format } from 'date-fns'
import { TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { GoogleEventView } from '@shared/booking'
import type { AppointmentView } from '@shared/types'
import { PersonAvatar, PersonName } from '@/components/app/person'
import { cn } from '@/lib/utils'
import { timeRange } from './data'
import { isLive } from './hours'
import { STATUS } from './status'

/** A day with one column for each of several teammates. The calendar thinks they are days next to each other, and every column after the first shows the same day again. */
export const PEOPLE = 'people'
export type Extra = { appt?: AppointmentView; google?: GoogleEventView; clash?: string; faces?: string[]; of?: string; column?: string; own?: boolean }
const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-ring'
const TINT = 'bg-[color-mix(in_oklab,var(--fc-event-color)_16%,var(--background))] dark:bg-[color-mix(in_oklab,var(--fc-event-color)_28%,var(--background))] text-[color-mix(in_oklab,var(--fc-event-color)_45%,var(--foreground))]'

/** How an event reads at a glance: Google and past ones step back, unconfirmed is outlined, cancelled is crossed out. */
const tone = ({ event, isPast }: Pick<EventDisplayInfo, 'event' | 'isPast'>) => {
  const { appt, google, own } = event.extendedProps as Extra
  if (google) return cn('border', own ? [TINT, 'border-transparent'] : 'border-border bg-muted text-muted-foreground', isPast && 'opacity-70')
  if (appt && !isLive(appt.status)) return 'border border-dashed bg-background text-muted-foreground line-through'
  return cn(TINT, 'border border-transparent', appt?.status === 'unconfirmed' && 'border-dashed border-(--fc-event-color)', (isPast || appt?.status === 'no_show') && 'opacity-85')
}
function StatusMark({ appt, clash, className }: { appt?: AppointmentView; clash?: string; className?: string }) {
  if (clash) return <TriangleAlert aria-label={`At the same time as ${clash}`} className={cn('size-3 shrink-0', className, 'text-warning')} />
  if (!appt || appt.status === 'confirmed') return null
  const { icon: Icon, label } = STATUS[appt.status]
  return <Icon aria-label={label} className={cn('size-3 shrink-0', className)} />
}

const Faces = ({ ids }: { ids?: string[] }) => ids?.length ? <span className="flex shrink-0 -space-x-1">{ids.slice(0, 3).map(id => <PersonAvatar key={id} id={id} alone className="size-4 ring-1 ring-background" />)}</span> : null
const monthEvent = ({ isNarrow }: { isNarrow: boolean }) => (isNarrow ? 'mx-px mb-px text-[11px]/4' : 'mx-1 mb-0.5 text-xs/5')
/** The calendar drawn with the app's own colors and type, so it matches in both themes. */
const look: CalendarOptions = {
  className: 'text-sm',
  eventColor: 'var(--brand)',
  eventClass: ({ isDragging }) => cn(FOCUS, 'transition-[filter] hover:brightness-95 dark:hover:brightness-110', isDragging && 'shadow-lg'),
  eventShortHeight: 40,

  columnEventClass: info => cn('group rounded-md ring-2 ring-background mb-px', tone(info)),
  columnEventAfterClass: ({ isEndResizable }) => isEndResizable && 'absolute inset-x-0 -bottom-1 h-2.5',
  columnEventInnerClass: 'flex h-full min-w-0',
  rowEventClass: info => cn('rounded-md', tone(info), monthEvent(info)),
  rowEventInnerClass: 'flex min-w-0 gap-1 px-1.5',
  rowEventTitleClass: 'truncate',
  listItemEventClass: info => cn('flex items-center rounded-md px-1 hover:bg-accent', monthEvent(info), info.isDragging && 'bg-background'),

  dayHeaderClass: 'border border-transparent',
  dayHeaderAlign: ({ inPopover }) => (inPopover ? 'start' : 'center'),
  dayHeaderInnerClass: ({ inPopover }) => cn('rounded-md text-xs text-muted-foreground', FOCUS, inPopover ? 'px-3 pt-2.5 pb-1 text-sm font-medium text-foreground' : 'px-1.5 py-1.5'),
  dayHeaderDividerClass: 'border-b border-border',
  dayCellClass: ({ isOther }) => cn('border border-border', isOther && 'bg-muted/40'),
  dayRowClass: 'border border-border',
  dayCellTopClass: 'flex justify-end p-1',
  dayCellTopInnerClass: ({ isToday, isOther }) => cn('grid h-6 min-w-6 place-items-center rounded-full px-1 text-xs tabular-nums hover:bg-accent', FOCUS, isOther && 'text-muted-foreground', isToday && 'bg-brand font-medium text-brand-foreground hover:bg-brand/90'),
  dayCellInnerClass: ({ inPopover }) => inPopover && 'px-1 pb-2',
  moreLinkClass: cn('rounded-md', FOCUS),
  rowMoreLinkClass: info => cn('text-muted-foreground hover:bg-accent hover:text-foreground', monthEvent(info)),
  rowMoreLinkInnerClass: 'px-1.5',
  popoverClass: 'z-40 min-w-56 rounded-lg border bg-popover text-popover-foreground shadow-md',
  popoverCloseClass: cn('absolute top-2 right-2 size-6 rounded-md text-muted-foreground hover:bg-accent', FOCUS),
  popoverCloseContent: () => <span aria-hidden>×</span>,

  dayLaneClass: 'border border-border',
  dayLaneInnerClass: ({ isNarrow }) => (isNarrow ? 'mx-px' : 'ml-px mr-2'),
  slotLaneClass: ({ isMinor }) => cn('border', isMinor ? 'border-transparent' : 'border-border'),
  slotHeaderDividerClass: 'border-e border-transparent',
  slotHeaderClass: 'justify-end',
  slotHeaderInnerClass: ({ isFirst }) => cn('relative -top-2 px-2 text-xs/4 whitespace-nowrap text-muted-foreground tabular-nums', isFirst && 'invisible'),
  slotHeaderContent: ({ date }) => format(date, 'h a'),
  allDayHeaderClass: 'items-center justify-end',
  allDayHeaderInnerClass: 'px-2 text-xs text-muted-foreground',
  allDayDividerClass: 'border-b border-border',
  backgroundEventClass: 'bg-muted/70 dark:bg-muted/45',
  nowIndicatorLineClass: '-mt-px border-t-2 border-destructive',
  nowIndicatorDotClass: '-m-1 size-2 rounded-full bg-destructive',
  fillerClass: 'border border-transparent',

  listDayClass: 'flex flex-col border-b px-4 py-3 last:border-b-0 sm:flex-row sm:gap-4',
  listDayHeaderClass: 'flex w-32 shrink-0 items-baseline gap-2 self-start bg-background py-1.5 text-muted-foreground',
  listDayHeaderInnerClass: ({ isToday }) => cn('rounded-sm font-medium tabular-nums', FOCUS, isToday ? 'text-brand' : 'text-foreground'),
  listDayBodyClass: 'min-w-0 flex-1',
  noEventsClass: 'grid place-items-center',
}

const views: CalendarOptions['views'] = {
  timeGrid: {
    dayHeaderContent: ({ date, isToday, weekdayText, isNarrow }) => (
      <span className={cn('flex items-center gap-1.5', isNarrow && 'flex-col gap-0.5')}>
        {weekdayText}
        <span className={cn('grid h-6 min-w-6 place-items-center rounded-full text-sm font-medium tabular-nums', isToday ? 'bg-brand text-brand-foreground' : 'text-foreground')}>{format(date, 'd')}</span>
      </span>
    ),
    dayCellTopClass: 'min-h-1',
    dayCellBottomClass: 'min-h-3',
    eventContent: ({ event, isShort, isNarrow, isMirror, view }) => {
      const { appt, faces, own } = event.extendedProps as Extra
      if (event.allDay || !event.start) return true
      // The warning goes in front, because what it clashes with covers the other end.
      // A week column has no room for both times, and the height already shows how long it is.
      const time = event.end && (isMirror || view.type === 'timeGridDay') ? timeRange(event.start.getTime(), event.end.getTime()) : format(event.start, 'h:mm a')
      return (
        <div className={cn('flex min-w-0 flex-1 gap-1.5 p-1 text-xs/4', isNarrow && 'gap-1 p-0.5 text-[11px]/3.5')}>
          {(appt || own) && <span className="w-0.5 shrink-0 rounded-full bg-(--fc-event-color)" />}
          <div className={cn('min-w-0 flex-1 overflow-hidden', isShort && 'flex items-baseline gap-1.5')}>
            <div className={cn('flex min-w-0 items-center gap-1 font-medium', !!(event.extendedProps as Extra).clash && 'flex-row-reverse justify-end')}><span className="truncate">{event.title}</span><StatusMark appt={appt} clash={(event.extendedProps as Extra).clash} /></div>
            {(!(isShort || isNarrow) || isMirror || view.type === 'timeGridDay' || view.type === PEOPLE) && <div className={cn('opacity-90', !isMirror && 'truncate')}>{time}</div>}
            {!isShort && !isNarrow && appt?.contactName && <div className="truncate opacity-90">{appt.calendarName}</div>}
          </div>
          <Faces ids={faces} />
        </div>
      )
    },
  },
  dayGrid: {
    highlightClass: 'bg-brand/10',
    eventContent: ({ event, isNarrow }) => {
      const { appt, faces, own } = event.extendedProps as Extra
      if (event.allDay || !event.start) return true
      const quiet = !appt || !isLive(appt.status)
      return (
        <span className={cn('flex min-w-0 items-center gap-1.5', quiet && 'text-muted-foreground', appt && !isLive(appt.status) && 'line-through')}>
          {!isNarrow && <span className="size-1.5 shrink-0 rounded-full" style={{ background: appt || own ? event.color : 'var(--muted-foreground)' }} />}
          {!isNarrow && <span className="shrink-0 text-muted-foreground tabular-nums">{format(event.start, event.start.getMinutes() ? 'h:mma' : 'ha').toLowerCase()}</span>}
          <Faces ids={faces} />
          <span className="truncate">{event.title}</span>
          {(event.extendedProps as Extra).clash && <StatusMark appt={appt} clash={(event.extendedProps as Extra).clash} />}
        </span>
      )
    },
  },
  agenda: {
    type: 'list',
    duration: { days: 30 },
    listDayAltFormat: false,
    listDayHeaderContent: ({ date, isToday }) => (isToday ? `Today, ${format(date, 'MMM d')}` : format(date, 'EEE, MMM d')),
    listItemEventClass: 'cursor-pointer px-2 py-1.5',
    eventContent: ({ event }) => {
      const { appt, google, faces, own } = event.extendedProps as Extra
      return (
        <span className={cn('flex min-w-0 flex-1 items-center gap-3 text-sm', (google || !isLive(appt!.status)) && 'text-muted-foreground')}>
          <span className="w-36 shrink-0 text-muted-foreground tabular-nums">{event.allDay ? 'All day' : timeRange(event.start!.getTime(), event.end!.getTime())}</span>
          <span className="size-2 shrink-0 rounded-full" style={{ background: appt || own ? event.color : 'var(--muted-foreground)' }} />
          <Faces ids={faces} />
          <span className={cn('truncate', appt && 'font-medium', appt && !isLive(appt.status) && 'line-through')}>{event.title}</span>
          <span className="hidden truncate text-muted-foreground sm:block">{google ? 'Google Calendar' : appt!.contactName && appt!.calendarName}</span>
          {appt && <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><StatusMark appt={appt} clash={(event.extendedProps as Extra).clash} className={STATUS[appt.status].className} /><span className="max-sm:sr-only">{appt.status !== 'confirmed' && STATUS[appt.status].label}</span></span>}
        </span>
      )
    },
  },
}

/** `columns`: whose column is whose in the view PEOPLE. */
export function Schedule({ columns = [], ...props }: CalendarOptions & { columns?: string[] }) {
  // It only finds out how tall an hour is once it is on screen, and jumps twice until then. Nobody has to see that.
  const [settled, setSettled] = useState(false)
  useEffect(() => { let left = 3, frame = requestAnimationFrame(function next() { if (--left) frame = requestAnimationFrame(next); else setSettled(true) }); return () => cancelAnimationFrame(frame) }, [])
  const own = useMemo((): CalendarOptions['views'] => ({ ...views, [PEOPLE]: {
    type: 'timeGrid', duration: { days: Math.max(1, columns.length) }, dateIncrement: { days: 1 }, navLinks: false,
    // A long name is cut at its end, and the face stays whole.
    dayHeaderClass: 'border border-transparent *:max-w-full', dayHeaderInnerClass: 'max-w-full px-1.5 py-1.5',
    dayHeaderContent: ({ date, view }) => <PersonName id={columns[differenceInCalendarDays(date, view.currentStart)]} className="py-1 text-sm font-medium text-foreground max-sm:gap-1" />,
  } }), [columns.join()])
  return (
    <div className={cn('h-full', !settled && 'invisible')}><FullCalendar
      plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
      headerToolbar={false} height="100%" views={own} {...look}
      nowIndicator selectable selectMirror dayMaxEvents fixedWeekCount={false} navLinks navLinkDayClick="timeGridDay" slotDuration="00:30" snapDuration="00:15" slotMinHeight={28} scrollTimeReset={false}
      eventDidMount={({ el, event }) => { el.dataset.eventId = (event.extendedProps as Extra).of ?? event.id }}
      eventAllow={span => !span.allDay}
      {...props}
    /></div>
  )
}
