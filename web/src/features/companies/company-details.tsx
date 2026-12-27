import { Building2 } from 'lucide-react'
import type { CompanyView } from '@shared/types'
import { DetailField, DetailList, FieldFolders, useCustomRows } from '@/features/contacts/detail-fields'
import { NameInput } from '@/features/contacts/name-input'
import { AssignedRow } from '@/features/records/assign'
import { money, phoneText, plural } from '@/lib/format'
import { useAccount } from '@/lib/queries'
import { useUpdateCompany, type CompanyPatch } from './data'

/** Everything known about one company, edited in place. `draft` gets every change instead of the server, for one that is not saved yet. */
export function CompanyDetails({ company: c, draft, onEnter }: { company: CompanyView; draft?: (patch: CompanyPatch) => void; onEnter?: () => void }) {
  const { mutate } = useUpdateCompany(c.id), save = draft ?? mutate
  const { data: account } = useAccount()
  const text = (key: 'website' | 'email' | 'industry' | 'description' | 'address1' | 'city' | 'state' | 'postalCode' | 'country', label: string, kind: 'text' | 'url' | 'email' | 'longtext' = 'text') => ({ id: `company-${key}`, label, kind, value: c[key], onSave: (v: string | null) => save({ [key]: v }) })
  const custom = useCustomRows('company', c.custom, v => save({ custom: v }))
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-lg border bg-muted/50 text-muted-foreground"><Building2 className="size-5" /></span>
        <div className="min-w-0 flex-1">
          {draft ? (
            <input autoFocus data-new-name aria-label="Company name" placeholder="Company name" autoComplete="off" value={c.name} onChange={e => draft({ name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onEnter?.() } }}
              className="-ml-2 block w-full rounded-md border border-transparent bg-transparent px-2 py-0.5 text-[15px] leading-snug font-semibold outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          ) : <NameInput wrap value={c.name} label="Company name" onSave={name => save({ name })} className="-ml-2 text-[15px] font-semibold" />}
          <p className="truncate text-[13px] text-muted-foreground">{draft ? 'Only a name is needed' : `${plural(c.contactCount, 'person', 'people')}${c.openValueCents > 0 ? `, ${money(c.openValueCents, account?.currency)} open` : ''}`}</p>
        </div>
      </div>
      <div className="space-y-0.5">
        <AssignedRow things={{ what: 'companies', ids: [c.id], name: c.name }} value={c.assignedId} draft={draft && (assignedId => draft({ assignedId }))} name={`company:${c.id}`} />
        <DetailField id="company-phone" label="Phone" placeholder="Add phone" kind="phone" value={draft ? c.phone : phoneText(c.phone)} onSave={v => save({ phone: v })} />
        <DetailField {...text('website', 'Website', 'url')} placeholder="Add website" />
        <DetailList key={custom.length} open={!!draft} rows={[text('email', 'Email', 'email'), text('industry', 'Industry'), text('description', 'About', 'longtext'), ...custom.filter(r => !r.folder), text('address1', 'Address'), text('city', 'City'), text('state', 'State'), text('postalCode', 'Postal code'), text('country', 'Country')]} />
        <FieldFolders object="company" rows={custom} open={!!draft} />
      </div>
    </div>
  )
}
