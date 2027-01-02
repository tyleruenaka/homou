import { CalendarPlus, ChevronLeft, ChevronRight, Mail, MessageSquare, Phone, UserRoundX, Zap } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import type { ContactView } from '@shared/types'
import { EmptyState, Page } from '@/components/app/page'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { BookDialog } from '@/features/calendar/book-dialog'
import { ActivityList } from '@/features/contacts/activity-list'
import { blockedText, ContactDetails, ContactHead, ContactTags } from '@/features/contacts/contact-details'
import { ContactMenu } from '@/features/contacts/contact-menu'
import { PanelSkeleton } from '@/features/contacts/contact-panel'
import { ContactSections } from '@/features/contacts/contact-sections'
import { whyNot } from '@/features/contacts/data'
import { recallList } from '@/features/contacts/list-memory'
import { keysBusy } from '@/features/contacts/record-table'
import { WasDeleted, wasDeleted } from '@/features/deleted/was-deleted'
import { useAssignKey, useGoneWords, useMay } from '@/features/records/assign'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { focusComposer } from '@/features/conversations/composer'
import { patchDraft } from '@/features/conversations/drafts'
import { Thread } from '@/features/conversations/thread'
import { usePhone } from '@/features/phone/phone-provider'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { useContact } from '@/lib/queries'
import { cn } from '@/lib/utils'

type Tab = 'conversation' | 'activity' | 'details' | 'related'
const TABS: [Tab, string, string][] = [['conversation', 'Conversation', ''], ['activity', 'Activity', ''], ['details', 'Details', '@3xl:hidden'], ['related', 'Related', '@5xl:hidden']]

export default function ContactPage() {
  const { id = '' } = useParams()
  const { data: contact, error, refetch } = useContact(id)
  const list = recallList(), gone = useGoneWords()('contact')
  const back = { to: list?.url ?? '/contacts', label: list?.name ?? 'Contacts' }
  const bar = useRef<HTMLElement>(null), wide = useWide(bar, 832), medium = useWide(bar, 492)
  return error ? (
    <Page bar={bar} title="" back={back}>
      {wasDeleted(error) ? <WasDeleted id={id} what="contact"><Button asChild variant="ghost"><Link to={back.to}>Back to the list</Link></Button></WasDeleted> : (error as { code?: string }).code === 'not_found' ? <EmptyState icon={UserRoundX} title={gone.title} description={gone.description}><Button asChild variant="outline"><Link to={back.to}>Back to the list</Link></Button></EmptyState>
        : <EmptyState icon={UserRoundX} title="Could not load this contact" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>}
    </Page>
  ) : (
    <Page bar={bar} flush title={contact?.name ?? ''} back={back} actions={contact && <Actions key={contact.id} contact={contact} wide={wide} medium={medium} />}>
      {contact ? <Body key={contact.id} contact={contact} /> : <PanelSkeleton className="max-w-80" />}
    </Page>
  )
}

function Body({ contact }: { contact: ContactView }) {
  const [params, setParams] = useSearchParams()
  const tab = TABS.find(([t]) => t === params.get('tab'))?.[0] ?? 'conversation'
  const setTab = (t: Tab) => setParams(old => { const next = new URLSearchParams(old); if (t === 'conversation') next.delete('tab'); else next.set('tab', t); return next }, { replace: true })
  // Details and Related are only tabs when there is no room beside the conversation. Wider than that, the conversation stays put.
  const beside = tab === 'details' ? 'hidden @3xl:flex' : tab === 'related' ? 'hidden @5xl:flex' : 'flex'
  return (
    <div className="@container h-full">
      <div className="grid h-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)] @3xl:grid-cols-[19rem_minmax(0,1fr)] @5xl:grid-cols-[19rem_minmax(0,1fr)_18.5rem]">
        <TabBar className="col-start-1 row-start-1 @3xl:col-start-2">
          {TABS.map(([t, label, hide]) => {
            const on = t === tab || (t === 'conversation' && ((tab === 'details' && '@3xl') || (tab === 'related' && '@5xl')))
            return <TabButton key={t} active={t === tab} look={on === true} onClick={() => setTab(t)} className={cn(hide, on === '@3xl' && '@3xl:font-medium @3xl:text-foreground', on === '@5xl' && '@5xl:font-medium @5xl:text-foreground')}>{label}</TabButton>
          })}
        </TabBar>
        <aside aria-label="Details" className={cn('@container col-start-1 row-start-2 space-y-4 overflow-y-auto p-4 @3xl:row-span-2 @3xl:row-start-1 @3xl:block @3xl:border-r', tab === 'details' ? 'block' : 'hidden')}>
          <ContactHead contact={contact} /><ContactTags contact={contact} /><ContactDetails contact={contact} />
        </aside>
        <section className={cn('col-start-1 row-start-2 min-h-0 min-w-0 flex-col @3xl:col-start-2', beside)}>
          {tab === 'activity' ? <div className="flex-1 overflow-y-auto p-5"><ActivityList contactId={contact.id} /></div> : <Thread contactId={contact.id} className="min-h-0 flex-1" />}
        </section>
        <aside aria-label="Related" className={cn('col-start-1 row-start-2 overflow-y-auto @3xl:col-start-2 @5xl:col-start-3 @5xl:row-span-2 @5xl:row-start-1 @5xl:block @5xl:border-l', tab === 'related' ? 'block' : 'hidden')}>
          <ContactSections contact={contact} />
        </aside>
      </div>
    </div>
  )
}

/** `wide` is room for every button. Otherwise the ones used less wait in the menu, so the name stays readable. */
function Actions({ contact: c, wide, medium }: { contact: ContactView; wide: boolean; medium: boolean }) {
  const navigate = useNavigate()
  const [, setParams] = useSearchParams()
  const { call } = usePhone()
  const [booking, setBooking] = useState(false), [joining, setJoining] = useState(false), may = useMay()
  useAssignKey(() => `contact:${c.id}`)
  const list = recallList()
  const at = list?.ids.indexOf(c.id) ?? -1
  const goto = (step: number) => { const id = list?.ids[at + step]; if (at >= 0 && id) navigate(`/contacts/${id}${location.search}`, { replace: true }) }
  const go = useRef(goto)
  go.current = goto
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!keysBusy(e) && (e.key === 'j' || e.key === 'k')) { e.preventDefault(); go.current(e.key === 'j' ? 1 : -1) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const write = (channel: 'sms' | 'email') => {
    patchDraft(c.id, { channel })
    setParams(old => { const next = new URLSearchParams(old); next.delete('tab'); return next }, { replace: true })
    // A moment for the conversation tab to come back first.
    setTimeout(focusComposer, 50)
  }
  const blocked = blockedText(c.dnd), why = (k: 'sms' | 'email' | 'call') => whyNot(c, k)
  return (
    <>
      {blocked && wide && <span className="mr-1 text-xs font-medium whitespace-nowrap text-destructive">{blocked}</span>}
      {at >= 0 && list!.ids.length > 1 && (
        <div className={cn('flex items-center text-muted-foreground', !medium && 'hidden')}>
          <Button variant="ghost" size="icon-sm" aria-label="Previous contact" title="Previous (K)" disabled={!at} onClick={() => goto(-1)}><ChevronLeft /></Button>
          <span className="text-xs whitespace-nowrap tabular-nums @max-6xl:hidden">{(at + 1).toLocaleString()} of {list!.ids.length.toLocaleString()}</span>
          <Button variant="ghost" size="icon-sm" aria-label="Next contact" title="Next (J)" disabled={at === list!.ids.length - 1} onClick={() => goto(1)}><ChevronRight /></Button>
        </div>
      )}
      {medium && may('write') && <Button variant="outline" size="sm" disabled={!!why('sms')} title={why('sms')} onClick={() => write('sms')}><MessageSquare />Text</Button>}
      {medium && may('write') && <Button variant="outline" size="sm" disabled={!!why('email')} title={why('email')} onClick={() => write('email')}><Mail />Email</Button>}
      {may('calls') && <Button variant="outline" size="sm" disabled={!!why('call')} title={why('call')} onClick={() => call({ phone: c.phone!, contactId: c.id, name: c.name, place: 'Contact page' })}><Phone />Call</Button>}
      {wide && may('write') && <Button variant="outline" size="sm" onClick={() => setBooking(true)}><CalendarPlus />Book</Button>}
      {wide && may('bulk') && <Button variant="ghost" size="sm" onClick={() => setJoining(true)}><Zap />Add to automation</Button>}
      <ContactMenu contact={c} onGone={() => navigate(list?.url ?? '/contacts', { replace: true })}>
        {!medium && may('write') && <DropdownMenuItem disabled={!!why('sms')} onSelect={() => write('sms')}><MessageSquare />Text</DropdownMenuItem>}
        {!medium && may('write') && <DropdownMenuItem disabled={!!why('email')} onSelect={() => write('email')}><Mail />Email</DropdownMenuItem>}
        {!wide && may('write') && <DropdownMenuItem onSelect={() => setBooking(true)}><CalendarPlus />Book an appointment</DropdownMenuItem>}
      </ContactMenu>
      <BookDialog open={booking} onOpenChange={setBooking} contactId={c.id} />
      <AddPeopleDialog contactIds={[c.id]} open={joining} onOpenChange={setJoining} />
    </>
  )
}
