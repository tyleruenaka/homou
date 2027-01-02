import { useQuery } from '@tanstack/react-query'
import { Mail, Phone, Plus, Unlink, Users, Zap } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { CompanyView, ContactView } from '@shared/types'
import { ContactAvatar, ContactPicker } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { rememberList } from '@/features/contacts/list-memory'
import { usePhone } from '@/features/phone/phone-provider'
import { useMay } from '@/features/records/assign'
import { useSheet } from '@/features/records/sheets'
import { useWriteTo } from '@/features/tasks/contact-actions'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { api, showError } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { at } from '@/lib/place'

/** Everyone at one company. A click opens them, with the arrows going through the others. */
export function CompanyPeople({ company }: { company: CompanyView }) {
  const { call } = usePhone(), { open, add } = useSheet(), write = useWriteTo(), [joining, setJoining] = useState(false), may = useMay()
  const { data, isPending } = useQuery({ queryKey: ['contacts', 'company', company.id], queryFn: () => api.post<{ rows: ContactView[]; ids: string[] }>('/contacts/query', { companyId: company.id, sort: 'name', dir: 'asc', limit: 500 }) })
  const ids = useMemo(() => data?.ids ?? [], [data])
  useEffect(() => { if (ids.length) rememberList({ url: `/companies/${company.id}`, name: company.name, ids }) }, [ids, company.id, company.name])
  const link = (id: string, companyId: string | null) => void api.patch(`/contacts/${id}`, { companyId }).catch(showError)
  if (isPending) return <div className="space-y-3">{Array.from({ length: Math.min(3, company.contactCount || 1) }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
  return (
    <div className="space-y-3">
      {data?.rows.length ? (
        <ul className="divide-y rounded-lg border">
          {data.rows.map(p => (
            <li key={p.id} className="group/person relative flex items-center gap-3 px-3 py-2.5 hover:bg-muted/40">
              <ContactAvatar name={p.name} />
              <div className="min-w-0 flex-1">
                <a href={at(`/contacts/${p.id}`)} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); open('contact', p.id, ids) }} className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">{p.name}</a>
                <p className="truncate text-xs text-muted-foreground">{[p.type === 'cold' && 'Cold lead', p.jobTitle, phoneText(p.phone), p.email].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="relative flex text-muted-foreground">
                <Button variant="ghost" size="icon-sm" aria-label={`Take ${p.name} out of this company`} title="Take out of this company" className="opacity-0 pointer-coarse:opacity-100 group-hover/person:opacity-100 focus-visible:opacity-100" onClick={() => { link(p.id, null); toast(`${p.name} is no longer at ${company.name}`, { action: { label: 'Undo', onClick: () => link(p.id, company.id) } }) }}><Unlink /></Button>
                {p.email && <Button variant="ghost" size="icon-sm" aria-label={`Write to ${p.name}`} title="Write" onClick={() => void write(p.id, 'email')}><Mail /></Button>}
                {p.phone && <Button variant="ghost" size="icon-sm" aria-label={`Call ${p.name}`} title="Call" onClick={() => call({ phone: p.phone!, contactId: p.id, name: p.name, place: 'Company page' })}><Phone /></Button>}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="flex items-center gap-2 py-1 text-[13px] text-muted-foreground"><Users className="size-4" />Nobody yet. Pick someone you already know, or add a new person.</p>}
      {!!data && ids.length > data.rows.length && <Button variant="outline" size="sm" asChild><Link to={`/contacts?${new URLSearchParams({ filters: JSON.stringify({ match: 'all', conditions: [{ field: 'contact.company_name', op: 'is', value: company.name }] }) })}`}>See all {ids.length.toLocaleString()} in Contacts</Link></Button>}
      <div className="flex flex-wrap gap-2">
        <ContactPicker value={null} onChange={(id, c) => {
          if (!id || c?.companyId === company.id) return
          link(id, company.id)
          if (c?.companyId) toast(`${c.name} moved here from ${c.companyName}`, { action: { label: 'Undo', onClick: () => link(id, c.companyId) } })
        }} placeholder="Add someone from your contacts" allowCreate={false} className="w-auto max-w-md min-w-0 flex-1 basis-56" />
        <Button variant="outline" onClick={() => add('contact', { companyId: company.id, companyName: company.name })}><Plus />New person</Button>
        {ids.length > 0 && may('bulk') && <Button variant="ghost" className="text-muted-foreground" onClick={() => setJoining(true)}><Zap />Add {ids.length === 1 ? 'to automation' : `all ${ids.length} to automation`}</Button>}
      </div>
      <AddPeopleDialog contactIds={ids} open={joining} onOpenChange={setJoining} />
    </div>
  )
}
