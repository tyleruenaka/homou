import { CalendarClock, CalendarDays, CalendarPlus, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { AppointmentView } from '@shared/types'
import { PersonAvatar, useAssignees } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { useMay } from '@/features/records/assign'
import { dayLabel } from '@/lib/format'
import { cn } from '@/lib/utils'
import { BookDialog } from './book-dialog'
import { timeRange, useAppointmentActions, useAppointments } from './data'
import { isLive } from './hours'
import { StatusMenu } from './status'
import { placeName } from './where'

const PAST_SHOWN = 5
/** Everything booked with one person: what is coming up, then what already happened. */
export function AppointmentList({ contactId }: { contactId: string }) {
  const { data, isError, refetch } = useAppointments({ contactId }), may = useMay()
  const [dialog, setDialog] = useState<{ open: boolean; appointmentId?: string }>({ open: false })
  const [all, setAll] = useState(false)
  if (isError) return <p role="alert" className="flex items-center gap-2 text-destructive">Appointments could not be loaded.<Button variant="outline" size="xs" onClick={() => refetch()}>Try again</Button></p>
  if (!data) return <div className="flex flex-col gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
  const coming = data.filter(a => a.endAt > Date.now() && isLive(a.status))
  const past = data.filter(a => !coming.includes(a)).reverse()
  const row = (a: AppointmentView) => <AppointmentRow key={a.id} appt={a} onEdit={() => setDialog({ open: true, appointmentId: a.id })} />
  return (
    <div className="flex flex-col gap-4">
      {coming.length > 0 && <Group label="Coming up">{coming.map(row)}</Group>}
      {past.length > 0 && <Group label="Past">{(all ? past : past.slice(0, PAST_SHOWN)).map(row)}</Group>}
      {!all && past.length > PAST_SHOWN && <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => setAll(true)}>Show {past.length - PAST_SHOWN} more</Button>}
      {!data.length && <p className="text-muted-foreground">Nothing booked yet.{may('write') && ' Pick a time that is open on your calendar.'}</p>}
      {may('write') && <Button variant="outline" size="sm" className="self-start" onClick={() => setDialog({ open: true })}><CalendarPlus />Book an appointment</Button>}
      <BookDialog {...dialog} contactId={contactId} onOpenChange={open => setDialog(d => ({ ...d, open }))} />
    </div>
  )
}
const Group = ({ label, children }: { label: string; children: React.ReactNode }) => <section className="flex flex-col gap-1.5"><h3 className="text-xs font-medium text-muted-foreground">{label}</h3><ul className="divide-y rounded-lg border">{children}</ul></section>

function AppointmentRow({ appt, onEdit }: { appt: AppointmentView; onEdit: () => void }) {
  const { setStatus, remove } = useAppointmentActions(), { team, me } = useAssignees()
  // Past and nobody said how it went yet.
  const unanswered = appt.endAt < Date.now() && (appt.status === 'confirmed' || appt.status === 'unconfirmed')
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 p-3">
      <span className="size-2 shrink-0 self-start rounded-full mt-1.5" style={{ background: appt.calendarColor }} />
      <button type="button" onClick={onEdit} className="min-w-40 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className={cn('block truncate font-medium', !isLive(appt.status) && 'text-muted-foreground line-through')}>{dayLabel(appt.startAt)}, {timeRange(appt.startAt, appt.endAt)}</span>
        <span className="block truncate text-[13px] text-muted-foreground">{appt.title}</span>
        {appt.location && <span className="block truncate text-[13px] text-muted-foreground">{placeName(appt.location)}</span>}
      </button>
      {(team.length > 1 ? appt.assignedId !== me.id : appt.assignedId) && <PersonAvatar id={appt.assignedId} alone />}
      <div className="ml-auto flex items-center gap-1">
        {unanswered ? <><Button variant="outline" size="xs" onClick={() => setStatus(appt, 'showed')}>Showed</Button><Button variant="outline" size="xs" onClick={() => setStatus(appt, 'no_show')}>No-show</Button></> : <StatusMenu value={appt.status} onChange={s => setStatus(appt, s)} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="More actions"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onEdit}><Pencil />Edit or move</DropdownMenuItem>
            <DropdownMenuItem asChild><Link to={`/calendar?appointment=${appt.id}`}><CalendarDays />Show on calendar</Link></DropdownMenuItem>
            {isLive(appt.status) && appt.endAt > Date.now() && <DropdownMenuItem onSelect={() => setStatus(appt, 'cancelled')}><CalendarClock />Cancel it</DropdownMenuItem>}
            <DropdownMenuItem variant="destructive" onSelect={() => void remove(appt)}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}
