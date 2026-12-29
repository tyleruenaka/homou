import { Maximize2 } from 'lucide-react'
import { Link } from 'react-router'
import type { ContactView, CustomField } from '@shared/types'
import { PersonAvatar, PersonName } from '@/components/app/person'
import { ContactAvatar } from '@/components/app/contact'
import { TagBadge } from '@/components/app/tags'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { AssignedCell } from '@/features/records/assign'
import { dateTime, dayLabel, phoneText, shortWhen } from '@/lib/format'
import { at } from '@/lib/place'
import { RowMenu } from './contact-menu'
import { valueText, webLink, webText } from './data'
import type { RecordColumn } from './record-table'

export const DEFAULT_COLUMNS = ['assignedId', 'phone', 'email', 'companyName', 'tags', 'lastActivityAt']
const Quiet = ({ children }: { children: React.ReactNode }) => <span className="text-muted-foreground">{children}</span>
const text = (id: string, label: string, width: number, get: (c: ContactView) => string | null | undefined): RecordColumn<ContactView> => ({ id, label, width, cell: c => get(c) || null })
export const WebCell = ({ value }: { value: string | null | undefined }) => { const href = webLink(value); return href ? <a href={href} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">{webText(value!)}</a> : value || null }
export function TagCells({ tags }: { tags: ContactView['tags'] }) {
  if (!tags.length) return null
  // One tag you can read beats two that are cut off.
  const n = tags.length > 1 && tags[0].name.length + tags[1].name.length <= 16 ? 2 : 1
  return <span className="flex items-center gap-1">{tags.slice(0, n).map(t => <TagBadge key={t.id} tag={t} className="min-w-0 shrink" />)}{tags.length > n && <span className="shrink-0 text-xs text-muted-foreground" title={tags.slice(n).map(t => t.name).join(', ')}>+{tags.length - n}</span>}</span>
}

/** `mark` says who is a cold lead, for lists where most people are not. */
export const nameColumn = (compact: boolean, mark: boolean): RecordColumn<ContactView> => ({
  id: 'name', label: 'Name', width: compact ? 300 : 220,
  cell: c => (
    <span className="relative flex min-w-0 items-center gap-2.5">
      <ContactAvatar name={c.name} className={compact ? 'size-9' : 'size-7'} />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5"><a href={at(`/contacts/${c.id}`)} data-open tabIndex={-1} className="block truncate font-medium">{c.name}</a>{mark && !compact && c.type === 'cold' && <span className="shrink-0 rounded border px-1 text-[11px] leading-4 text-muted-foreground">Cold lead</span>}</span>
        {compact && <span className="block truncate text-xs text-muted-foreground">{[mark && c.type === 'cold' && 'Cold lead', c.companyName, phoneText(c.phone) || c.email].filter(Boolean).join(' · ')}</span>}
      </span>
      {compact && c.assignedId && <PersonAvatar id={c.assignedId} alone />}
      {!compact && <RowMenu contact={c} className="absolute right-0 border bg-background text-muted-foreground opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100 data-[state=open]:opacity-100"><DropdownMenuItem asChild><Link to={`/contacts/${c.id}`}><Maximize2 />Open full page</Link></DropdownMenuItem></RowMenu>}
    </span>
  ),
})
export const contactColumns = (fields: CustomField[]): RecordColumn<ContactView>[] => [
  { id: 'assignedId', label: 'Assigned to', width: 104, cell: c => <AssignedCell things={{ what: 'contacts', ids: [c.id], name: c.name }} value={c.assignedId} name={`row:${c.id}`} /> },
  { id: 'phone', label: 'Phone', width: 132, cell: c => <span className="tabular-nums">{phoneText(c.phone)}</span> },
  text('email', 'Email', 160, c => c.email),
  { id: 'companyName', label: 'Company', width: 140, cell: c => (c.companyId ? <Link to={`/companies/${c.companyId}`} tabIndex={-1} className="underline-offset-4 hover:underline">{c.companyName}</Link> : null) },
  { id: 'tags', label: 'Tags', width: 140, cell: c => <TagCells tags={c.tags} /> },
  { id: 'lastActivityAt', label: 'Last activity', width: 112, descFirst: true, cell: c => (c.lastActivityAt ? <span className="text-muted-foreground" title={dateTime(c.lastActivityAt)}>{shortWhen(c.lastActivityAt)}</span> : null) },
  { id: 'createdAt', label: 'Added', width: 112, descFirst: true, cell: c => <span className="text-muted-foreground" title={dateTime(c.createdAt)}>{dayLabel(c.createdAt)}</span> },
  { id: 'type', label: 'Type', width: 100, cell: c => <Quiet>{{ lead: 'Lead', customer: 'Customer', cold: 'Cold lead', other: 'Other' }[c.type]}</Quiet> },
  text('jobTitle', 'Job title', 150, c => c.jobTitle), text('source', 'Source', 120, c => c.source),
  { id: 'website', label: 'Website', width: 170, cell: c => <WebCell value={c.website} /> },
  text('address1', 'Street address', 180, c => c.address1), text('city', 'City', 120, c => c.city), text('state', 'State', 90, c => c.state), text('postalCode', 'Postal code', 110, c => c.postalCode), text('country', 'Country', 110, c => c.country),
  text('timezone', 'Timezone', 150, c => c.timezone), text('dateOfBirth', 'Birthday', 110, c => valueText('date', c.dateOfBirth)),
  ...fields.filter(f => f.object === 'contact').map((f): RecordColumn<ContactView> => ({ id: `custom.${f.key}`, label: f.name, folder: f.folder, width: 160, right: f.type === 'number' || f.type === 'money', cell: c => (f.type === 'member' ? <PersonName id={c.custom[f.key] as string} /> : f.type === 'url' ? <WebCell value={c.custom[f.key] as string} /> : valueText(f.type, c.custom[f.key]) || null) })),
]
