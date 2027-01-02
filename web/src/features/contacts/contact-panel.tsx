import { CalendarPlus, Phone, UserRoundX } from 'lucide-react'
import { useState } from 'react'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { BookDialog } from '@/features/calendar/book-dialog'
import { WasDeleted, wasDeleted } from '@/features/deleted/was-deleted'
import { usePhone } from '@/features/phone/phone-provider'
import { useGoneWords, useMay } from '@/features/records/assign'
import { useContact } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { ContactDetails, ContactHead, ContactTags } from './contact-details'
import { ContactSections } from './contact-sections'

/** Who someone is, for the side of a conversation or a side sheet. Everything can be changed right here. */
export function ContactPanel({ contactId, className }: { contactId: string; className?: string }) {
  const { data: c, isError, error } = useContact(contactId)
  const { call } = usePhone()
  const [booking, setBooking] = useState(false), may = useMay(), gone = useGoneWords()('contact')
  if (wasDeleted(error)) return <WasDeleted id={contactId} what="contact" className={className} />
  if (isError) return <EmptyState icon={UserRoundX} title={gone.title} className={className} />
  if (!c) return <PanelSkeleton className={className} />
  return (
    // Keyed so that nothing typed or opened for one person carries over to the next.
    <div key={c.id} className={cn('@container overflow-y-auto', className)}>
      <div className="space-y-4 border-b p-4">
        <ContactHead contact={c} link />
        <div className="flex gap-2">
          {may('calls') && <Button variant="outline" size="sm" className="flex-1" disabled={!c.phone} title={c.phone ? undefined : 'No phone number'} onClick={() => c.phone && call({ phone: c.phone, contactId: c.id, name: c.name, place: 'Conversation' })}><Phone />Call</Button>}
          {may('write') && <Button variant="outline" size="sm" className="flex-1" onClick={() => setBooking(true)}><CalendarPlus />Book</Button>}
        </div>
        <ContactTags contact={c} />
        <ContactDetails contact={c} />
      </div>
      <ContactSections contact={c} />
      <BookDialog open={booking} onOpenChange={setBooking} contactId={c.id} />
    </div>
  )
}
export const PanelSkeleton = ({ className }: { className?: string }) => (
  <div className={cn('space-y-5 p-4', className)}>
    <div className="flex items-center gap-3"><Skeleton className="size-11 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-1/2" /></div></div>
    {Array.from({ length: 5 }, (_, i) => <div key={i} className="flex gap-4"><Skeleton className="h-4 w-20" /><Skeleton className="h-4 flex-1" /></div>)}
  </div>
)
