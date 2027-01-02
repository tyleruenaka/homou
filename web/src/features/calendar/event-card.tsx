import { useMutation, useQuery } from '@tanstack/react-query'
import { CalendarClock, ChevronDown, Clock, Ellipsis, ExternalLink, Link2, Lock, MessageSquare, Phone, Send, Trash2, TriangleAlert, UserRound, Users } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { whereOf, type GoogleEventView } from '@shared/booking'
import type { AppointmentView, ContactView, Conversation } from '@shared/types'
import { ContactAvatar, ContactLink } from '@/components/app/contact'
import { PersonName, PersonPicker, usePeople } from '@/components/app/person'
import { AssignPicker } from '@/features/records/assign'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { asked } from '@/features/needs/ask'
import { NeedsLine } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { usePhone } from '@/features/phone/phone-provider'
import { MayLink } from '@/features/records/assign'
import { api, qs, showError } from '@/lib/api'
import { ago, phoneText } from '@/lib/format'
import { useCameFrom, useContact, useMe } from '@/lib/queries'
import { longDay, timeRange, useAppointmentActions } from './data'
import { isLive } from './hours'
import { StatusButtons } from './status'
import { isWebLink, JoinLink, LINK_COMES, WHERE } from './where'

const Line = ({ icon: Icon, children }: { icon: typeof Clock; children: ReactNode }) => <div className="flex items-start gap-2.5"><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><div className="min-w-0 flex-1 break-words">{children}</div></div>

/** The small card shown when an event is clicked. It sits next to the event with this id. */
export function EventCard({ eventId, appt, clash, google, others, onClose, onEdit }: { eventId: string | null; appt?: AppointmentView; /** What it overlaps with, when someone booked it over something. */ clash?: string; google?: GoogleEventView; /** What else is on the calendar, to say when a teammate is busy. */ others?: { appointments?: AppointmentView[]; google?: GoogleEventView[] }; onClose: () => void; onEdit: (id: string) => void }) {
  const last = useRef<DOMRect>(null)
  const anchor = useRef({ getBoundingClientRect: () => last.current ?? new DOMRect(innerWidth / 2, 160, 0, 0) })
  anchor.current.getBoundingClientRect = () => {
    const rect = eventId ? document.querySelector(`[data-event-id="${CSS.escape(eventId)}"]`)?.getBoundingClientRect() : null
    // The event can leave the page while its card is open, for example when it moves to another week.
    if (rect?.width) last.current = rect
    return last.current ?? new DOMRect(innerWidth / 2, 160, 0, 0)
  }
  // Next to a narrow event, under one that fills the screen (day view, phones).
  const side = innerWidth < 768 || anchor.current.getBoundingClientRect().width > innerWidth / 3 ? 'bottom' : 'right'
  return (
    <Popover open={!!(appt || google)} onOpenChange={open => { if (!open) onClose() }}>
      <PopoverAnchor virtualRef={anchor} />
      {(appt || google) && (
        <PopoverContent key={eventId} side={side} align="start" sideOffset={8} collisionPadding={12} updatePositionStrategy="always" className="max-h-(--radix-popover-content-available-height) w-84 max-w-[calc(100vw-1.5rem)] overflow-y-auto p-0" aria-label={appt?.title ?? google?.title}
          onOpenAutoFocus={e => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}
          onInteractOutside={e => { if (asked.get() || (e.target as Element).closest('[data-sonner-toaster], [role=alertdialog], [data-slot=alert-dialog-overlay]')) e.preventDefault() }}>
          {appt ? <AppointmentBody appt={appt} clash={clash} others={others} onClose={onClose} onEdit={onEdit} /> : <GoogleBody event={google!} />}
        </PopoverContent>
      )}
    </Popover>
  )
}

const isPhone = (v: string) => /^[+(\d][\d\s().x/-]{6,40}$/i.test(v)
/** They typed a number that somebody else has here, so it could not be saved with them. */
function WhoseNumber({ phone, contactId }: { phone: string; contactId: string | null }) {
  const { data = [] } = useQuery({ queryKey: ['contacts', 'existing', { phone }], queryFn: () => api.get<{ contact: ContactView; deleted?: true }[]>(`/contacts/existing${qs({ phone })}`) }), other = data.find(x => !x.deleted)?.contact
  return other && other.id !== contactId ? <dd className="mt-0.5 text-warning">The number of <ContactLink id={other.id} name={other.name} className="font-medium whitespace-normal underline wrap-anywhere" />, so it is not saved here</dd> : null
}

/** The link where they move or cancel it themselves. */
const copyManageLink = (id: string) => api.get<{ url: string | null }>(`/appointments/${id}/link`).then(async ({ url }) => { if (!url) return void toast('They may not move or cancel this type themselves'); await navigator.clipboard.writeText(url); toast.success('Link copied', { description: 'Whoever has it can move or cancel this appointment.' }) }).catch(showError)

/** Whose it is, and who else is in it. A click gives it to somebody else. */
function WithWhom({ appt, others }: { appt: AppointmentView; others?: { appointments?: AppointmentView[]; google?: GoogleEventView[] } }) {
  const { give } = useAppointmentActions(), { team, callIt } = usePeople(), me = useMe(), more = appt.withIds.map(callIt).filter(Boolean)
  if (me?.alone) return !appt.contactId && !appt.assignedId ? null : <Line icon={UserRound}><AssignPicker things={{ what: 'appointments', ids: [appt.id], name: appt.title }} value={appt.assignedId}><Button variant="ghost" size="xs" className="-my-0.5 -ml-1.5 h-6 max-w-full px-1.5 text-sm font-normal" aria-label={appt.assignedId ? 'Assigned to you. Change' : 'Unassigned. Assign'}><PersonName id={appt.assignedId} empty="Unassigned" /><ChevronDown className="size-3.5 text-muted-foreground" /></Button></AssignPicker></Line>
  if (!team.length) return null
  return (
    <Line icon={UserRound}>
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        {me?.rights.give && isLive(appt.status) ? (
          <PersonPicker value={appt.assignedId} nobody={false} onChange={id => { if (id && id !== appt.assignedId) void give(appt, { assignedId: id, withIds: appt.withIds.filter(x => x !== id) }, others) }}>
            <Button variant="ghost" size="xs" className="-my-0.5 -ml-1.5 h-6 max-w-full px-1.5 text-sm font-normal" aria-label={`With ${callIt(appt.assignedId) || 'nobody'}. Give it to somebody else`}><PersonName id={appt.assignedId} full empty="Unassigned" /><ChevronDown className="size-3.5 text-muted-foreground" /></Button>
          </PersonPicker>
        ) : <PersonName id={appt.assignedId} full empty="Unassigned" />}
        {more.length > 0 && <span className="text-muted-foreground">with {new Intl.ListFormat('en').format(more)}</span>}
      </span>
    </Line>
  )
}

function AppointmentBody({ appt, clash, others, onClose, onEdit }: { appt: AppointmentView; clash?: string; others?: { appointments?: AppointmentView[]; google?: GoogleEventView[] }; onClose: () => void; onEdit: (id: string) => void }) {
  const { setStatus, setNotes, remove } = useAppointmentActions()
  const { data: contact } = useContact(appt.contactId), from = useCameFrom(appt.id)
  const { call } = usePhone()
  const navigate = useNavigate()
  const links = useNeed('move_links'), meet = useNeed('meet_links'), where = whereOf(appt.location), { team } = usePeople()
  // Name and email are on the contact already.
  const answers = appt.source === 'booking' ? appt.answers?.slice(2) ?? [] : []
  const [notes, setDraft] = useState(appt.notes ?? '')
  const message = useMutation({ mutationFn: () => api.get<Conversation>(`/contacts/${appt.contactId}/conversation`), onSuccess: c => navigate(`/conversations/${c.id}`) })
  const saved = useRef(notes)
  const saveNotes = async () => {
    const before = saved.current
    if (notes === before) return
    saved.current = notes
    if (!await setNotes(appt, notes)) saved.current = before
  }
  // Closing the card removes the box without a blur, so save then too.
  const onLeave = useRef(saveNotes)
  onLeave.current = saveNotes
  useEffect(() => () => void onLeave.current(), [])
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: appt.calendarColor }} />
        <div className="min-w-0 flex-1">
          <div className="font-medium break-words">{appt.title}</div>
          <div className="text-[13px] text-muted-foreground">{appt.contactId ? `${appt.calendarName}${appt.source === 'booking' ? `, booked by them ${ago(appt.createdAt)}` : ''}` : `Blocked time, only ${team.length ? 'your team sees' : 'you see'} this`}</div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="More actions" className="-mt-0.5 -mr-1"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {appt.status !== 'unconfirmed' && appt.contactId && <DropdownMenuItem onSelect={() => setStatus(appt, 'unconfirmed')}><CalendarClock />Mark as not confirmed</DropdownMenuItem>}
            {appt.contactId && isLive(appt.status) && appt.startAt > Date.now() && <DropdownMenuItem onSelect={links.or(() => void copyManageLink(appt.id))}><Link2 />Copy link to move or cancel</DropdownMenuItem>}
            <DropdownMenuItem variant="destructive" onSelect={() => void remove(appt, () => { saved.current = notes; onClose() })}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {clash && <div role="alert" className="flex gap-2.5 rounded-lg bg-warning/10 px-3 py-2 text-[13px]"><TriangleAlert className="mt-px size-4 shrink-0 text-warning" /><span className="min-w-0 break-words">Same time as {clash}. The page did not know about it yet. Move one of them.</span></div>}
      {appt.contactId && (
        <div className="flex items-center gap-2 rounded-lg border p-2">
          <ContactAvatar name={appt.contactName ?? '?'} />
          <div className="min-w-0 flex-1">
            <ContactLink id={appt.contactId} name={appt.contactName} className="block font-medium" />
            <div className="truncate text-xs text-muted-foreground">{contact ? phoneText(contact.phone) || contact.email || contact.companyName : '\u00a0'}</div>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label={contact?.phone ? `Call ${appt.contactName}` : 'No phone number'} disabled={!contact?.phone} onClick={() => call({ phone: contact!.phone!, contactId: contact!.id, name: contact!.name, appointmentId: appt.id, opportunityId: appt.opportunityId, place: 'Appointment' })}><Phone /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Message ${appt.contactName}`} disabled={message.isPending} onClick={() => message.mutate()}><MessageSquare /></Button>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <Line icon={Clock}>{longDay(appt.startAt)}, {timeRange(appt.startAt, appt.endAt)}</Line>
        <WithWhom appt={appt} others={others} />
        {appt.location && <Line icon={WHERE[where].icon}>{isWebLink(appt.location) ? <JoinLink url={appt.location}>{where === 'google_meet' ? 'Join Google Meet' : appt.location}</JoinLink> : appt.location}{where === 'google_meet' && !isWebLink(appt.location) && isLive(appt.status) && appt.endAt > Date.now() && !appt.syncError && !contact?.sample && (meet.missing ? <NeedsLine name="meet_links" full className="flex" /> : <span className="block text-[13px] text-muted-foreground">{LINK_COMES}</span>)}</Line>}
        {from && <Line icon={Send}>From the automation <MayLink right="automations" to={`/workflows/${from.id}?tab=stats`} className="text-brand hover:underline">{from.name}</MayLink></Line>}
        {appt.syncError && <Line icon={TriangleAlert}><span className="text-destructive">Not on Google Calendar: {appt.syncError}</span></Line>}
      </div>
      {answers.length > 0 && <dl className="flex flex-col gap-2 rounded-lg bg-muted/60 px-3 py-2.5 text-[13px]">{answers.map((a, i) => <div key={i}><dt className="text-muted-foreground">{a.label}</dt><dd className="break-words whitespace-pre-line">{a.value}</dd>{isPhone(a.value) && <WhoseNumber phone={a.value} contactId={appt.contactId} />}</div>)}</dl>}
      {appt.contactId && <StatusButtons value={appt.status} onChange={s => setStatus(appt, s)} />}
      <Textarea value={notes} onChange={e => setDraft(e.target.value)} onBlur={saveNotes} rows={2} placeholder="Add notes" aria-label="Notes" className="max-h-40 min-h-16 text-[13px]" />
      <Button variant="outline" size="sm" onClick={async () => { await saveNotes(); onEdit(appt.id) }}>Edit or move</Button>
    </div>
  )
}

function GoogleBody({ event }: { event: GoogleEventView }) {
  const { me, by, callIt } = usePeople(), other = event.memberId && event.memberId !== me?.id && by(event.memberId) ? callIt(event.memberId) : null
  return (
    <div className="flex flex-col gap-3 p-4">
      <div><div className="font-medium break-words">{event.title}</div><div className="text-[13px] text-muted-foreground">From {other ? `${other}'s` : 'your'} Google Calendar</div></div>
      <div className="flex flex-col gap-2">
        <Line icon={Clock}>{longDay(event.startAt)}{event.allDay ? ', all day' : `, ${timeRange(event.startAt, event.endAt)}`}</Line>
        {event.attendees.length > 0 && <Line icon={Users}>{event.attendees.join(', ')}</Line>}
        <Line icon={Lock}><span className="text-muted-foreground">{other ? (event.busy ? `Nobody can book ${other} at this time. Only ${other} sees what it is.` : `Marked as free, so ${other} can still be booked.`) : `${event.busy ? 'Nobody can book you at this time.' : 'Marked as free, so you can still be booked.'} Change it in Google.`}</span></Line>
      </div>
      {isWebLink(event.link) && <Button variant="outline" size="sm" asChild><a href={event.link!} target="_blank" rel="noreferrer"><ExternalLink />Open in Google Calendar</a></Button>}
    </div>
  )
}
