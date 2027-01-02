import { useQuery } from '@tanstack/react-query'
import { CalendarPlus, Mail, MessageSquare, Phone, UserRoundX } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import type { ContactView, Tag } from '@shared/types'
import { ContactAvatar } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { BookDialog } from '@/features/calendar/book-dialog'
import { focusComposer } from '@/features/conversations/composer'
import { patchDraft } from '@/features/conversations/drafts'
import { Thread } from '@/features/conversations/thread'
import { bringBack } from '@/features/deleted/data'
import { WasDeleted, wasDeleted } from '@/features/deleted/was-deleted'
import { usePhone } from '@/features/phone/phone-provider'
import { NOT_SAID, useAssignKey, useGoneWords, useMay } from '@/features/records/assign'
import { useDraft } from '@/features/records/draft'
import { AddFoot, SheetFoot, SheetHead, useAdd } from '@/features/records/sheet'
import { useSheet } from '@/features/records/sheets'
import { api, qs } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { useActiveProject, useContact, useTags } from '@/lib/queries'
import { ActivityList } from './activity-list'
import { ContactDetails, ContactHead, ContactTags } from './contact-details'
import { ContactMenu } from './contact-menu'
import { PanelSkeleton } from './contact-panel'
import { ContactSections } from './contact-sections'
import { whyNot, type ContactPatch } from './data'

const EMPTY: ContactView = {
  id: '', name: '', firstName: '', lastName: '', email: null, phone: null, additionalEmails: [], additionalPhones: [], companyId: null, companyName: null, projectId: null, segmentId: null, jobTitle: null, emailStatus: null, type: 'lead', source: null, website: null, address1: null, city: null, state: null, postalCode: null,
  country: null, timezone: null, dateOfBirth: null, dnd: {}, aiMode: 'suggest', brief: null, custom: {}, sample: false, lastActivityAt: null, assignedId: NOT_SAID, createdAt: 0, updatedAt: 0, tags: [],
}
/** What was typed so far, as if they were saved. A tag that does not exist yet is only a name. */
const preview = ({ tags = [], ...values }: ContactPatch, known: Tag[]): ContactView => ({ ...EMPTY, ...values, custom: values.custom ?? {}, tags: tags.map(t => known.find(k => k.id === t) ?? { id: t, name: t, color: '#64748B', description: null, createdAt: 0 }) })

/** Everything about one person in the side sheet. With the id "new" it is the same sheet, empty and ready to type in. */
export default function ContactSheet({ id }: { id: string }) {
  const isNew = id === 'new', { tab, setTab, close, open } = useSheet(), { call } = usePhone()
  const { data, isError, error } = useContact(isNew ? null : id)
  const { data: tags = [] } = useTags()
  const draft = useDraft<ContactPatch>('contact'), { projectId } = useActiveProject()
  const [booking, setBooking] = useState(false), may = useMay(), gone = useGoneWords()('contact')
  useAssignKey(() => (isNew || tab !== 'details' ? null : `contact:${id}`))
  const c = useMemo(() => (isNew ? preview({ projectId, ...draft.values }, tags) : data), [isNew, draft.values, tags, data, projectId])
  const { matches, taken } = useExisting(isNew ? draft.values : {})
  const add = useAdd<ContactView>('contact', 'contacts', draft, () => {
    const { companyName, companyId, ...values } = draft.read()
    return { ...Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '' && v != null)), ...(companyId ? { companyId } : companyName ? { companyName } : {}), ...(values.assignedId === null && { assignedId: null }), ...(values.projectId === null && { projectId: null }) }
  }, !taken && !!(draft.values.name?.trim() || draft.values.phone?.trim() || draft.values.email?.trim()))
  if (isError && !c) return <><SheetHead kind="contact" id={id} title="Contact" />{wasDeleted(error) ? <WasDeleted id={id} what="contact" className="m-auto" /> : <EmptyState icon={UserRoundX} className="m-auto" title={(error as { code?: string }).code === 'not_found' ? gone.title : 'Could not load this contact'} description={(error as { code?: string }).code === 'not_found' ? gone.description : error.message}><Button variant="outline" onClick={close}>Close</Button></EmptyState>}</>
  const write = (channel: 'sms' | 'email') => { patchDraft(id, { channel }); setTab('messages'); focusComposer(id) }
  return (
    <>
      <SheetHead kind="contact" id={id} title={isNew ? 'New contact' : c?.name ?? 'Contact'} tabs={isNew ? undefined : ['details', 'messages', 'activity']} page={isNew ? undefined : `/contacts/${id}`} menu={c && !isNew && <ContactMenu contact={c} onGone={close} />} />
      {tab === 'messages' && !isNew ? <Thread contactId={id} className="min-h-0 flex-1" /> : (
        <div className="@container min-h-0 flex-1 overflow-y-auto" onKeyDown={add.onKeyDown}>
          {!c ? <PanelSkeleton /> : tab === 'activity' && !isNew ? <div className="p-4"><ActivityList contactId={id} /></div> : (
            <>
              <div className="space-y-4 border-b p-4 last:border-b-0">
                <ContactHead contact={c} draft={isNew ? draft.change : undefined} onEnter={() => add.submit()} />
                <ContactTags contact={c} draft={isNew ? draft.change : undefined} />
                <ContactDetails contact={c} draft={isNew ? draft.change : undefined} />
              </div>
              {!isNew && <ContactSections contact={c} />}
            </>
          )}
        </div>
      )}
      {isNew ? (
        <AddFoot kind="contact" label="Add contact" add={add} kept={draft.kept} notice={!!matches.length && (
          <div role="status" className="space-y-1 border-b bg-muted/40 px-4 py-2.5">
            <p className="text-[13px] text-muted-foreground">{matches[0].deleted ? 'You deleted them. They can come back, with everything there was' : taken ? 'Already in your contacts' : 'Someone here has the same name'}</p>
            {matches.slice(0, 3).map(({ contact: p, deleted }) => (
              <div key={p.id} className="flex items-center gap-2.5 py-1">
                <ContactAvatar name={p.name} />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="block truncate text-xs text-muted-foreground">{[deleted && 'Deleted', p.type === 'cold' && 'Cold lead', phoneText(p.phone), p.email, p.companyName].filter(Boolean).join(' · ')}</span></span>
                {deleted ? <Button size="sm" variant="outline" onClick={() => void bringBack([p.id]).then(ok => { if (ok) open('contact', p.id) })}>Bring back</Button> : <Button size="sm" variant="outline" onClick={() => open('contact', p.id)}>Open</Button>}
              </div>
            ))}
          </div>
        )} />
      ) : c && tab !== 'messages' && (
        <SheetFoot>
          <Button variant="outline" size="sm" disabled={!!whyNot(c, 'sms')} title={whyNot(c, 'sms')} onClick={() => write('sms')}><MessageSquare />Text</Button>
          <Button variant="outline" size="sm" disabled={!!whyNot(c, 'email')} title={whyNot(c, 'email')} onClick={() => write('email')}><Mail />Email</Button>
          {may('calls') && <Button variant="outline" size="sm" disabled={!!whyNot(c, 'call')} title={whyNot(c, 'call')} onClick={() => call({ phone: c.phone!, contactId: c.id, name: c.name, place: 'Contact sheet' })}><Phone />Call</Button>}
          <Button variant="outline" size="sm" onClick={() => setBooking(true)}><CalendarPlus />Book</Button>
        </SheetFoot>
      )}
      {!isNew && <BookDialog open={booking} onOpenChange={setBooking} contactId={id} />}
    </>
  )
}

type Existing = { contact: ContactView; match: 'email' | 'phone' | 'name'; deleted?: true }
/** People who are here already. The same email or phone number is them, the same name only may be. */
function useExisting(typed: ContactPatch) {
  const name = useDeferredValue(typed.name?.trim() ?? ''), phone = useDeferredValue(typed.phone?.trim() ?? ''), email = useDeferredValue(typed.email?.trim() ?? '')
  // A full name, a whole number or a whole address. Anything shorter would match half the list.
  const ask = { name: /\S \S/.test(name) ? name : '', phone: phone.replace(/\D/g, '').length >= 10 ? phone : '', email: /^\S+@\S+\.\S+$/.test(email) ? email : '' }, asked = !!(ask.name || ask.phone || ask.email)
  const { data = [] } = useQuery({ queryKey: ['contacts', 'existing', ask], queryFn: () => api.get<Existing[]>(`/contacts/existing${qs(ask)}`), enabled: asked, placeholderData: prev => prev })
  const matches = asked ? data : []
  return { matches, taken: matches.some(m => m.match !== 'name') }
}
