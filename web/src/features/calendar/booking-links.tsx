import { useQuery } from '@tanstack/react-query'
import { CalendarPlus, Check, Copy, ExternalLink, Link2, Mail, MessageSquare, Settings2, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { CloudStatus, GoogleCalendarView } from '@shared/booking'
import { DEFAULT_BOOKING } from '@shared/booking'
import type { Calendar, ContactView, Conversation } from '@shared/types'
import { ContactPicker } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { getDraft, setDraft } from '@/features/conversations/drafts'
import { asked, askFor } from '@/features/needs/ask'
import { NeedNote, NeedsLine } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { useMay } from '@/features/records/assign'
import { useSave } from '@/features/settings/calendar-rows'
import { api, qs, showError } from '@/lib/api'
import { useCalendars, useTeam } from '@/lib/queries'
import { useBookingRules } from './data'
import { teamOf, useWithWords, withOnly } from './type-people'

export const useGoogleCalendars = () => useQuery({ queryKey: ['calendars', 'google'], queryFn: () => api.get<GoogleCalendarView[]>('/calendars/google') })
const useCloud = () => useQuery({ queryKey: ['cloud', 'status'], queryFn: () => api.get<CloudStatus>('/cloud/status') })

export const bookingOf = (type: Calendar) => ({ ...DEFAULT_BOOKING, ...type.booking })
export const shortUrl = (url: string) => url.replace(/^https?:\/\//, '')
/** Where the booking pages live. `ready` is null while it is not known yet. */
export function useBookingPages() {
  const { data: cloud } = useCloud()
  const base = cloud?.connected && !cloud.starting ? cloud.url : null
  const open = (type: Calendar) => type.active && bookingOf(type).on
  return { ready: cloud ? !!base : null, /** One page with every type that is on. */ all: base && `${base}/b`, urlOf: (type: Calendar) => (base && open(type) ? `${base}/b/${type.slug}` : null), /** Has a page, which nobody can open yet. */ waits: (type: Calendar) => !!cloud && !base && open(type), outdated: cloud?.needsToken ? cloud.problem : null }
}

export function CopyLink({ url, label = 'Copy link', variant = 'ghost', size, children }: { url: string; label?: string; variant?: 'ghost' | 'outline' | 'default'; size?: 'icon-sm' | 'icon-xs' | 'sm' | 'xs'; children?: ReactNode }) {
  const [done, setDone] = useState(false)
  const copy = () => void navigator.clipboard.writeText(url).then(() => { setDone(true); toast.success('Link copied', { id: 'copied' }); setTimeout(() => setDone(false), 1500) }, () => toast.error('Your browser did not let the CRM copy it. Select the link and copy it yourself.'))
  return <Button type="button" variant={variant} size={size ?? 'icon-sm'} aria-label={children ? undefined : label} title={children ? undefined : label} onClick={copy}>{done ? <Check className="text-success" /> : <Copy />}{children}</Button>
}
/** The button for a link that is not there yet. It says what that needs. */
export function NoLinkYet({ label, variant = 'ghost', size = 'icon-sm', icon: Icon = Copy, className, children }: { label: string; className?: string; variant?: 'ghost' | 'outline'; size?: 'icon-sm' | 'icon-xs' | 'sm' | 'xs'; icon?: LucideIcon; children?: ReactNode }) {
  const { ask } = useNeed('booking_links')
  return <Button type="button" variant={variant} size={size} aria-label={children ? undefined : label} title={children ? undefined : label} className={className} onClick={ask}><Icon className={size === 'icon-xs' ? 'size-3.5' : undefined} />{children}</Button>
}

/** Writes a message with the link in it, for one person. It is not sent until the owner does. */
export function SendLink({ type, open, onOpenChange }: { type: Calendar; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const [contact, setContact] = useState<ContactView | null>(null)
  const [busy, setBusy] = useState(false)
  const write = async (channel: 'sms' | 'email') => {
    if (!contact) return
    setBusy(true)
    try {
      const [{ url, reason }, chat] = await Promise.all([api.get<{ url: string | null; reason?: string }>(`/calendars/${type.id}/link${qs({ contactId: contact.id })}`), api.get<Conversation>(`/contacts/${contact.id}/conversation`)])
      if (reason === 'not_connected') return askFor('booking_links')
      if (!url) throw new Error('This booking page is off')
      const now = getDraft(contact.id), words = 'You can pick a time that suits you here:'
      setDraft(contact.id, channel === 'sms' ? { ...now, channel, text: [now.text, `${words} ${url}`].filter(Boolean).join('\n') }
        : { ...now, channel, html: `${now.html}<p>${words}<br><a href="${url}">${shortUrl(url).split('?')[0]}</a></p>`, subject: now.subject ?? `Pick a time: ${bookingOf(type).headline || type.name}`, reply: now.reply === undefined ? null : now.reply })
      onOpenChange(false)
      navigate(`/conversations/${chat.id}`)
    } catch (err) { showError(err) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Send the link to someone</DialogTitle><DialogDescription>Their name and email are filled in for them. You see the message before it goes out.</DialogDescription></DialogHeader>
        <ContactPicker value={contact?.id} onChange={(_, c) => setContact(c)} />
        <DialogFooter className="sm:justify-start">
          <Button variant="outline" className="flex-1" disabled={!contact?.phone || busy} title={contact && !contact.phone ? 'No phone number' : undefined} onClick={() => write('sms')}><MessageSquare />Text</Button>
          <Button variant="outline" className="flex-1" disabled={!contact?.email || busy} title={contact && !contact.email ? 'No email address' : undefined} onClick={() => write('email')}><Mail />Email</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Every booking page with its link, on the calendar screen. */
export function BookingLinks({ compact }: { compact?: boolean }) {
  const { data: types = [] } = useCalendars()
  const { all, urlOf, waits } = useBookingPages(), { missing, ask } = useNeed('booking_links'), { data: rules } = useBookingRules()
  const save = useSave()
  const [open, setOpen] = useState(useLocation().hash === '#booking-links')
  const [sending, setSending] = useState<Calendar | null>(null)
  const [me] = useTeam(), words = useWithWords(), yours = (t: Calendar) => { const { people } = teamOf(t); return people === 'everyone' || people.some(p => p.id === me?.id) }
  // Without the right to set things up only a page of one's own can be changed, and that stands in the profile.
  const setup = useMay()('setup'), mayChange = (t: Calendar) => setup || (!!me && withOnly(t, me.id)), placeOf = (t: Calendar) => (setup ? `/settings/calendars?type=${t.id}&tab=booking` : '/settings/profile#booking-page')
  // Yours first, then what is with others.
  const list = types.filter(t => t.active), sorted = me ? [...list.filter(yours), ...list.filter(t => !yours(t))] : list
  const says = (t: Calendar) => <><span className="block truncate">{t.name}</span><span className="block truncate text-xs text-muted-foreground">{t.durationMin} min{me && `, with ${words(t)}`}{bookingOf(t).on ? '' : ', no page yet'}</span></>
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild><Button variant="ghost" size={compact ? 'icon-sm' : 'sm'} aria-label="Booking links" title={compact ? 'Booking links' : undefined}><Link2 />{!compact && <span className="@max-4xl:hidden">Booking links</span>}</Button></PopoverTrigger>
        {/* Stays behind the window that says what is missing, so the links are right there afterwards. */}
        <PopoverContent align="end" className="flex w-96 max-w-[calc(100vw-1.5rem)] flex-col gap-2 p-2" onInteractOutside={e => { if (asked.get()) e.preventDefault() }}>
          <p className="px-2 pt-1 text-[13px] text-pretty text-muted-foreground">Send a link and people pick a time that is open on {me ? 'the calendar of whoever it is with' : 'your calendar'}.</p>
          <NeedsLine name="booking_links" className="mx-2" />
          {!list.length && <NeedNote name="booking" />}
          <ul className="flex max-h-80 flex-col overflow-y-auto">
            {sorted.map(t => {
              const url = urlOf(t), b = bookingOf(t)
              return (
                <li key={t.id} className="flex min-h-11 items-center gap-2.5 rounded-md px-2 py-1 hover:bg-accent/60">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: t.color }} />
                  {mayChange(t) ? <Link to={placeOf(t)} title="What this page asks and shows" className="min-w-0 flex-1 rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{says(t)}</Link> : <div className="min-w-0 flex-1">{says(t)}</div>}
                  {url ? <>
                    <Button variant="ghost" size="icon-sm" aria-label={`Send the ${t.name} link to someone`} title="Send to someone" onClick={() => { setOpen(false); setSending(t) }}><MessageSquare /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Open the ${t.name} page`} title="Open" asChild><a href={url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button>
                    <CopyLink url={url} label={`Copy the ${t.name} link`} />
                  </> : waits(t) ? <><NoLinkYet label={`Send the ${t.name} link to someone`} icon={MessageSquare} /><NoLinkYet label={`Copy the ${t.name} link`} /></>
                    : !b.on && mayChange(t) && <Button variant="outline" size="xs" onClick={() => { void save.type(t.id, { booking: { on: true } }); if (missing) ask() }}>Turn on</Button>}
                </li>
              )
            })}
          </ul>
          {all && (setup || rules?.listPage) && list.filter(urlOf).length > 1 && (
            <div className="flex min-h-11 items-center gap-2.5 border-t px-2 pt-2">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">{setup && <Switch size="sm" checked={!!rules?.listPage} onCheckedChange={listPage => void save.rules({ listPage })} />}<span className="min-w-0"><span className="block truncate">One page with all of them</span><span className="block truncate text-xs text-muted-foreground">{rules?.listPage ? shortUrl(all) : 'Everybody with that link can find every type'}</span></span></label>
              {rules?.listPage && <><Button variant="ghost" size="icon-sm" aria-label="Open the page with all of them" title="Open" asChild><a href={all} target="_blank" rel="noreferrer"><ExternalLink /></a></Button><CopyLink url={all} label="Copy the link to all of them" /></>}
            </div>
          )}
          {!missing && list.some(t => t.locationType === 'google_meet' && bookingOf(t).on) && <NeedsLine name="meet_links" full className="mx-2" />}
          <Button variant="ghost" size="sm" className="justify-start font-normal text-muted-foreground" asChild><Link to={!setup ? '/settings/profile#booking-page' : list.length === 1 ? placeOf(list[0]) : '/settings/calendars'}><Settings2 />{setup ? 'Change what the pages ask and show' : 'Your own booking page'}</Link></Button>
        </PopoverContent>
      </Popover>
      {sending && <SendLink type={sending} open onOpenChange={o => { if (!o) setSending(null) }} />}
    </>
  )
}

/** Puts a link made for this person into the message. A type that has no page yet gets one from here too. */
export function InsertBookingLink({ contactId, onInsert }: { contactId: string; onInsert: (url: string, short: string) => void }) {
  const { data: types } = useCalendars(), save = useSave()
  const { urlOf, waits } = useBookingPages(), { missing, ask } = useNeed('booking_links'), list = types?.filter(t => t.active)
  if (!list) return null
  if (list.some(waits)) return <NoLinkYet label="Insert booking link" size="icon-xs" icon={CalendarPlus} className="text-muted-foreground" />
  const insert = async (t: Calendar) => {
    if (!urlOf(t) && !await save.type(t.id, { booking: { on: true } })) return
    if (missing) return ask()
    try { const { url } = await api.get<{ url: string | null }>(`/calendars/${t.id}/link${qs({ contactId })}`); if (url) onInsert(url, shortUrl(url).split('?')[0]) } catch (err) { showError(err) }
  }
  const button = <Button type="button" variant="ghost" size="icon-xs" aria-label="Insert booking link" title="Insert booking link" className="text-muted-foreground" onClick={list.length ? undefined : () => askFor('booking')}><CalendarPlus className="size-3.5" /></Button>
  if (!list.length) return button
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="max-w-72" onCloseAutoFocus={e => e.preventDefault()}>
        <DropdownMenuLabel>Insert booking link</DropdownMenuLabel>
        {list.map(t => <DropdownMenuItem key={t.id} onSelect={() => void insert(t)}><span className="size-2 shrink-0 rounded-full" style={{ background: t.color }} /><span className="truncate">{t.name}</span><span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">{urlOf(t) ? `${t.durationMin} min` : 'Turn on its page'}</span></DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
