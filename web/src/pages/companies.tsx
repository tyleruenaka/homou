import { Building2, Plus, X } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import type { CompanyView, CustomField, ListSort } from '@shared/types'
import { EmptyState, Page } from '@/components/app/page'
import { PersonAvatar, PersonFilter, PersonName } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { AssignButton, SelectionBar } from '@/features/contacts/bulk-bar'
import { ColumnMenu } from '@/features/contacts/column-menu'
import { WebCell } from '@/features/contacts/columns'
import { valueText } from '@/features/contacts/data'
import { RecordTable, type RecordColumn } from '@/features/contacts/record-table'
import { SearchBox } from '@/features/contacts/search-box'
import { useCompanyRows } from '@/features/contacts/use-contact-rows'
import { GroupFilter, NothingInGroup, useGroups } from '@/features/projects/groups'
import { AssignedCell, NothingHere, openAssign, useAssignKey, useMay, useWhoseHere } from '@/features/records/assign'
import { EditManyButton } from '@/features/records/edit-many'
import { useNewKey, usePageRecords, useSheet } from '@/features/records/sheets'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { dayLabel, money, phoneText, plural } from '@/lib/format'
import { at } from '@/lib/place'
import { useAccount, useFields, usePref } from '@/lib/queries'

const DEFAULT = ['assignedId', 'contactCount', 'openValueCents', 'industry', 'phone', 'website']
const nameColumn = (compact: boolean): RecordColumn<CompanyView> => ({
  id: 'name', label: 'Name', width: compact ? 300 : 240,
  cell: c => (
    <span className="flex min-w-0 items-center gap-2.5">
      <CompanyIcon />
      <span className="min-w-0"><a href={at(`/companies/${c.id}`)} data-open tabIndex={-1} className="block truncate font-medium">{c.name}</a>{compact && <span className="block truncate text-xs text-muted-foreground">{[plural(c.contactCount, 'person', 'people'), c.industry].filter(Boolean).join(' · ')}</span>}</span>
      {compact && c.assignedId && <span className="ml-auto"><PersonAvatar id={c.assignedId} alone /></span>}
    </span>
  ),
})
const CompanyIcon = () => <span className="grid size-7 shrink-0 place-items-center rounded-md border bg-muted/50 text-muted-foreground"><Building2 className="size-3.5" /></span>
const columnsFor = (fields: CustomField[], currency: string): RecordColumn<CompanyView>[] => {
  const text = (id: keyof CompanyView & string, label: string, width: number): RecordColumn<CompanyView> => ({ id, label, width, cell: c => (c[id] as string | null) || null })
  return [
    { id: 'assignedId', label: 'Assigned to', width: 104, cell: c => <AssignedCell things={{ what: 'companies', ids: [c.id], name: c.name }} value={c.assignedId} name={`row:${c.id}`} /> },
    { id: 'contactCount', label: 'People', width: 80, right: true, descFirst: true, cell: c => c.contactCount || null },
    { id: 'openValueCents', label: 'Open opportunities', width: 156, right: true, descFirst: true, cell: c => (c.openValueCents ? money(c.openValueCents, currency) : null) },
    text('industry', 'Industry', 140), { id: 'phone', label: 'Phone', width: 132, cell: c => <span className="tabular-nums">{phoneText(c.phone)}</span> }, { id: 'website', label: 'Website', width: 156, cell: c => <WebCell value={c.website} /> },
    text('email', 'Email', 200), text('address1', 'Street address', 180), text('city', 'City', 120), text('state', 'State', 90), text('postalCode', 'Postal code', 110), text('country', 'Country', 110),
    { id: 'createdAt', label: 'Added', width: 110, descFirst: true, cell: c => <span className="text-muted-foreground">{dayLabel(c.createdAt)}</span> },
    ...fields.filter(f => f.object === 'company').map((f): RecordColumn<CompanyView> => ({ id: `custom.${f.key}`, label: f.name, folder: f.folder, width: 160, right: f.type === 'number' || f.type === 'money', cell: c => (f.type === 'member' ? <PersonName id={c.custom[f.key] as string} /> : f.type === 'url' ? <WebCell value={c.custom[f.key] as string} /> : valueText(f.type, c.custom[f.key]) || null) })),
  ]
}
export default function CompaniesPage() {
  const mobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const sheet = useSheet(), openSheet = sheet.open, openId = sheet.kind === 'company' ? sheet.id : null, open = useCallback((id: string) => openSheet('company', id), [openSheet])
  const search = params.get('q') ?? '', cold = params.get('list') === 'cold', here = useGroups()
  const { data: fields = [], isPending: fieldsPending } = useFields()
  const { data: account } = useAccount()
  const may = useMay(), whose = useWhoseHere('companies', 'all')
  const [shown, setShown, columnsPending] = usePref('company_columns', DEFAULT)
  const [sort, setSort, sortPending] = usePref<ListSort>('company_sort', { by: 'name', dir: 'asc' })
  const { ids, total, rowAt, onRange, head } = useCompanyRows({ search, sort, cold, ...here.only, ...(whose.who && { who: whose.who }) })
  usePageRecords('company', ids)
  const add = () => sheet.add('company', { ...(whose.person ? { assignedId: whose.person } : {}), ...here.only })
  useNewKey(add)
  const ticks = may('write'), gives = may('give'), [ticked, setTicked] = useState<Set<string>>(new Set()), selected = useMemo(() => new Set(ids.filter(id => ticked.has(id))), [ids, ticked]), [inside, setInside] = useState(here.chosen)
  if (inside !== here.chosen) { setInside(here.chosen); setTicked(new Set()) }
  useAssignKey(() => (sheet.kind || !gives || !selected.size ? null : 'ticked'))
  const onAssign = useCallback((id: string) => { if (mobile || !shown.includes('assignedId')) { open(id); openAssign(`company:${id}`) } else openAssign(`row:${id}`) }, [mobile, shown, open])
  const choices = useMemo(() => columnsFor(fields, account?.currency ?? 'USD'), [fields, account?.currency])
  const columns = useMemo(() => (mobile ? [nameColumn(true)] : [nameColumn(false), ...shown.map(id => choices.find(c => c.id === id)).filter(c => c !== undefined)]), [mobile, shown, choices])
  const change = useCallback((next: Record<string, string | null>) => setParams(old => { const p = new URLSearchParams(old); for (const [k, v] of Object.entries(next)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true }), [setParams])
  const setSearch = useCallback((q: string | null) => change({ q }), [change])
  const others = head.data?.cold ?? 0
  return (
    <Page title="Companies" count={head.data?.total} whose={<PersonFilter value={whose.value} onChange={whose.setValue} />} flush actions={may('write') && <Button size="sm" title="Add company (N)" onClick={add}><Plus /><span className="@max-[25rem]:sr-only">Add company</span></Button>} toolbar={
      <>
        <SearchBox value={search} onChange={setSearch} placeholder="Search companies" />
        <GroupFilter here={here} />
        {cold ? <Button variant="secondary" size="sm" aria-pressed onClick={() => change({ list: null })}>Only from cold leads<X /></Button>
          : others > 0 && <Button variant="ghost" size="sm" className="font-normal text-muted-foreground" title="Companies you only have because of a list of cold leads" onClick={() => change({ list: 'cold' })}>{others.toLocaleString()} more from cold leads</Button>}
        {!mobile && <div className="ml-auto"><ColumnMenu all={choices} shown={shown} onChange={setShown} defaults={DEFAULT} /></div>}
      </>
    }>
      {head.isError ? <div className="grid h-full place-items-center"><EmptyState icon={Building2} title="Could not load your companies" description={head.error.message}><Button variant="outline" onClick={() => void head.refetch()}>Try again</Button></EmptyState></div> : (
        <div className="relative h-full"><RecordTable place={`/companies?${cold}${search} ${whose.who} ${here.chosen} ${here.segmentId}`} {...(ticks && { selected, onSelect: setTicked })} onAssign={gives ? onAssign : undefined} name="company" columns={columns} ids={ids} rowAt={rowAt} onRange={onRange} sort={sort} onSort={setSort} rowHeight={mobile ? 60 : 44} loading={head.isPending || columnsPending || sortPending || fieldsPending} onOpen={open} openId={openId}
          empty={search ? <EmptyState icon={Building2} title={`No company matches "${search}"`}><Button variant="outline" onClick={() => setSearch(null)}>Clear search</Button></EmptyState>
            : cold ? <EmptyState icon={Building2} title="None are left" description="Every company you got from cold leads has someone who is more than that by now."><Button variant="outline" onClick={() => change({ list: null })}>Show all companies</Button></EmptyState>
            : here.narrows ? <NothingInGroup icon={Building2} what="companies" here={here} />
            : whose.who ? <NothingHere icon={Building2} what="companies" whose={whose} />
            : <EmptyState icon={Building2} title="No companies yet" description="Add one here, or type a company on a contact and it appears by itself. Its people, opportunities and files then sit together."><Button variant="outline" onClick={add}><Plus />Add company</Button></EmptyState>} />
          {selected.size > 0 && <SelectionBar label="Actions for the selected companies" count={selected.size} total={total} onSelectAll={() => setTicked(new Set(ids))} onClear={() => setTicked(new Set())}><AssignButton things={{ what: 'companies', ids: [...selected] }} onDone={() => setTicked(new Set())} /><EditManyButton what="companies" ids={[...selected]} /></SelectionBar>}
        </div>
      )}
      {!head.isPending && total > 0 && <span className="sr-only" role="status">{plural(total, 'company', 'companies')}</span>}
    </Page>
  )
}
