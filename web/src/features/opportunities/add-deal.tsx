import { useMutation } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { OpportunityView } from '@shared/types'
import { ContactPicker } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useSheet } from '@/features/records/sheets'
import { api } from '@/lib/api'
import { toCents } from './inputs'

const BLANK = { name: '', value: '', contactId: null as string | null, typed: '' }
/** Quick add at the top of a board column: type a name and press Enter. It stays open for the next one. "More details" goes on in the sheet with what is typed. */
export function QuickAddDeal({ stageId, assignedId, onAdded, onClose }: { stageId: string; assignedId?: string | null; onAdded: (deal: OpportunityView) => void; onClose: () => void }) {
  const { add } = useSheet()
  const [{ name, value, contactId, typed }, setForm] = useState(BLANK), set = (patch: Partial<typeof BLANK>) => setForm(f => ({ ...f, ...patch }))
  const box = useRef<HTMLInputElement>(null)
  const create = useMutation({
    mutationFn: () => api.post<OpportunityView>('/opportunities', { stageId, assignedId, contactId, ...(typed ? { contactName: typed } : {}), name, valueCents: toCents(value) }),
    onSuccess: deal => { setForm(BLANK); box.current?.focus(); onAdded(deal) },
  })
  const ready = !!contactId || !!typed || !!name.trim()
  return (
    <form className="mb-2 shrink-0 space-y-2 rounded-lg border bg-card p-2" onSubmit={e => { e.preventDefault(); if (ready && !create.isPending) create.mutate() }}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
      <Input ref={box} autoFocus aria-label="Opportunity name" placeholder={contactId || typed ? 'Name (optional)' : 'Opportunity name'} value={name} onChange={e => set({ name: e.target.value })} className="h-8" />
      <ContactPicker value={contactId} onChange={id => set({ contactId: id, typed: '' })} typed={typed} onType={text => set({ contactId: null, typed: text })} placeholder="Contact" className="h-8 bg-transparent" />
      <Input aria-label="Value" placeholder="Value" inputMode="decimal" value={value} onChange={e => set({ value: e.target.value })} className="h-8" />
      <div className="flex items-center gap-1">
        <Button type="button" variant="ghost" size="sm" className="-ml-1 text-muted-foreground" onClick={() => { add('deal', { stageId, ...(assignedId !== undefined && { assignedId }), ...(name.trim() && { name }), ...(contactId ? { contactId } : typed ? { typed } : {}), ...(toCents(value) && { valueCents: toCents(value) }) }); onClose() }}>More details</Button>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onClose}>Cancel</Button>
        <Button type="submit" size="sm" variant="secondary" disabled={!ready || create.isPending}>Add</Button>
      </div>
    </form>
  )
}
