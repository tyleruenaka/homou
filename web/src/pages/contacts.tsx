import { Copy, Ellipsis, Download, Phone, Plus, Send, Upload, UserRoundSearch, Users, X, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { NO_VALUE_OPERATORS } from '@shared/conditions'
import { contactFields, fieldsForGroups } from '@shared/fields'
import type { ConditionGroup, ContactView, ListSort, SmartListView } from '@shared/types'
import { EMPTY_FILTERS, FilterMenu } from '@/components/app/filter-builder'
import { EmptyState, Page } from '@/components/app/page'
import { PersonFilter, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { BulkBar } from '@/features/contacts/bulk-bar'
import { ColumnMenu } from '@/features/contacts/column-menu'
import { contactColumns, DEFAULT_COLUMNS, nameColumn } from '@/features/contacts/columns'
import { DuplicatesDialog } from '@/features/contacts/merge'
import { exportContacts } from '@/features/contacts/export'
import { GoingOutStrip } from '@/features/contacts/going-out'
import { ImportDialog } from '@/features/contacts/import-dialog'
import { rememberList } from '@/features/contacts/list-memory'
import { RecordTable } from '@/features/contacts/record-table'
import { SearchBox } from '@/features/contacts/search-box'
import { COLD, SaveListPopover, SmartListTabs, useSmartLists } from '@/features/contacts/smart-lists'
import { useContactRows } from '@/features/contacts/use-contact-rows'
import { StartFromContacts } from '@/features/phone/start-calling'
import { asFilters, GroupFilter, NothingInGroup, useGroups } from '@/features/projects/groups'
import { NothingHere, openAssign, useAssignKey, useMay, useWhoseHere } from '@/features/records/assign'
import { useNewKey, usePageRecords, useSheet } from '@/features/records/sheets'
import { whoseFilter } from '@/features/records/whose'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient, useFields, useFieldSources, useMe, usePref } from '@/lib/queries'

const NEWEST: ListSort = { by: 'createdAt', dir: 'desc' }
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const readFilters = (text: string | null): ConditionGroup | null => { try { const g = JSON.parse(text ?? ''); return Array.isArray(g?.conditions) ? g : null } catch { return null } }
/** A condition still being filled in does nothing yet, instead of emptying the list. */
const finished = (g: ConditionGroup): ConditionGroup => ({ ...g, conditions: g.conditions.filter(c => NO_VALUE_OPERATORS.includes(c.op) || !(c.value == null || c.value === '' || (Array.isArray(c.value) && !c.value.length))) })

export default function ContactsPage() {
  const [params, setParams] = useSearchParams()
  const sheet = useSheet(), openSheet = sheet.open
  const mobile = useIsMobile()
  const { data: lists, isPending: listsPending } = useSmartLists()
  const { data: customFields = [], isPending: fieldsPending } = useFields()
  const sources = useFieldSources()
  const me = useMe(), team = usePeople().team.length > 0, usual = DEFAULT_COLUMNS, may = useMay(), whose = useWhoseHere('contacts', 'all')
  const [allColumns, saveAllColumns, columnsPending] = usePref('contact_columns', usual)
  const [allSort, saveAllSort, sortPending] = usePref<ListSort>('contact_sort', NEWEST)

  // The address bar holds only what differs from the open list, so Back and shared links always work.
  const list = lists?.find(l => l.id === params.get('list')) ?? null
  const saved = { filters: list?.filters ?? EMPTY_FILTERS, sort: list ? list.sort ?? NEWEST : allSort }
  const filters = readFilters(params.get('filters')) ?? saved.filters
  const [by, dir] = params.get('sort')?.split(':') ?? []
  const sort: ListSort = by ? { by, dir: dir === 'desc' ? 'desc' : 'asc' } : saved.sort
  const search = params.get('q') ?? ''
  const shown = list ? list.columns ?? usual : allColumns
  const active = finished(filters)
  const change = useCallback((next: Record<string, string | null>, push = false) => setParams(old => {
    const out = new URLSearchParams(old)
    for (const [k, v] of Object.entries(next)) if (v) out.set(k, v); else out.delete(k)
    return out
  }, { replace: !push }), [setParams])
  const setFilters = (f: ConditionGroup) => change({ filters: same(f, saved.filters) ? null : JSON.stringify(f) })
  const setSort = (s: ListSort) => { if (list) change({ sort: same(s, saved.sort) ? null : `${s.by}:${s.dir}` }); else { saveAllSort(s); change({ sort: null }) } }
  const here = useGroups(), { segmentId, setSegment } = here
  const edited = !!list && (!!segmentId || !same(active, finished(saved.filters)) || !same(sort, saved.sort))
  const patchList = (body: Partial<SmartListView>) => {
    queryClient.setQueryData<SmartListView[]>(['lists', 'contact'], old => old?.map(l => (l.id === list!.id ? { ...l, ...body } : l)))
    return api.patch(`/lists/${list!.id}`, body).then(() => true, putBack('lists'))
  }
  // What is everybody's is only changed by whoever may set things up. Anybody can save what they see as a list of their own.
  const ownList = !list || !team || list.memberId === me?.id || (!list.memberId && may('setup'))
  const setColumns = (columns: string[]) => { if (list) void patchList({ columns }); else saveAllColumns(columns) }

  const waiting = columnsPending || sortPending || fieldsPending || (listsPending && params.has('list'))
  const cold = params.get('list') === COLD
  const { ids, total, rowAt, onRange, head } = useContactRows({ search, filters: active, sort, ...here.only, ...(cold && { cold: 'only' }), ...(whose.who && { who: whose.who }) })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const selectedIds = useMemo(() => [...selected], [selected])
  const listId = cold ? COLD : list?.id ?? null
  // Not in an effect: those run again when this screen comes back after setting something up.
  const [listOf, setListOf] = useState(listId), [of, setOf] = useState(whose.value), [inside, setInside] = useState(here.projectId)
  if (listOf !== listId || of !== whose.value || inside !== here.projectId) { setListOf(listId); setOf(whose.value); setInside(here.projectId); setSelected(new Set()) }
  // Someone who was deleted or merged away is no longer picked. Whoever only left the list still is, such as after a tag.
  const asked = JSON.stringify([search, active, listId, here.only]), seen = useRef({ asked, ids })
  useEffect(() => {
    if (head.isPlaceholderData) return
    const was = seen.current, here = new Set(ids)
    seen.current = { asked, ids }
    const left = was.asked === asked && was.ids !== ids && selected.size ? was.ids.filter(id => selected.has(id) && !here.has(id)) : []
    if (left.length) api.post<ContactView[]>('/contacts/pick', { ids: left }).then(still => { const gone = new Set(left).difference(new Set(still.map(c => c.id))); if (gone.size) setSelected(all => all.difference(gone)) }, () => { /* only costs a wrong number */ })
  }, [asked, ids, head.isPlaceholderData, selected])

  const [dialog, setDialog] = useState<'import' | 'duplicates' | 'people' | 'calls' | null>(null)
  // Older links say ?open=.
  const linked = params.get('open')
  useEffect(() => { if (linked) change({ open: null, contact: linked }) }, [linked, change])
  const openId = sheet.kind === 'contact' ? sheet.id : null, open = useCallback((id: string) => openSheet('contact', id), [openSheet])
  usePageRecords('contact', ids)
  // While it shows Kim's, a new one is Kim's.
  const add = () => sheet.add('contact', { ...(whose.person ? { assignedId: whose.person } : {}), ...here.only })
  useNewKey(add)
  // A link to what somebody has, such as from the team or the search.
  const wanted = params.get('who'), { setValue: setWhose } = whose
  useEffect(() => { if (wanted && team) { setWhose(wanted); change({ who: null }) } }, [wanted, team, setWhose, change])
  useAssignKey(() => (sheet.kind || !selected.size ? null : 'ticked'))
  const onAssign = useCallback((id: string) => { if (mobile || !shown.includes('assignedId')) { open(id); openAssign(`contact:${id}`) } else openAssign(`row:${id}`) }, [mobile, shown, open])
  const choices = useMemo(() => contactColumns(customFields), [customFields])
  const columns = useMemo(() => (mobile ? [nameColumn(true, !cold)] : [nameColumn(false, !cold), ...shown.map(id => choices.find(c => c.id === id)).filter(c => c !== undefined)]), [mobile, cold, shown, choices])

  const view = new URLSearchParams(params)
  for (const k of ['open', 'contact', 'company', 'deal', 'sheet', 'import']) view.delete(k)
  const url = `/contacts${view.size ? `?${view}` : ''}`
  const name = cold ? 'Cold leads' : list?.name ?? 'All contacts'
  useEffect(() => rememberList({ url, name, ids }), [url, name, ids])

  // Between all contacts and cold leads you go on looking for the same thing. A list of your own brings its own filters.
  const select = (id: string | null) => { if (list || (id && id !== COLD)) setParams(id ? { list: id } : {}); else change({ list: id, contact: null, company: null, deal: null, sheet: null }) }
  const filtered = !!search || active.conditions.length > 0, narrowed = filtered || here.narrows, whoseHere = whose.who !== undefined, joins = active.match === 'all' || !active.conditions.length
  const contents = { filters: { ...active, ...(here.narrows && joins && { match: 'all' as const }), conditions: joins ? [...active.conditions, ...whoseFilter('contact.assigned_id', whose.who), ...asFilters('contact', here.only)] : active.conditions }, columns: shown, sort }
  const updated = segmentId ? { ...active, match: 'all' as const, conditions: [...active.conditions, ...asFilters('contact', { segmentId })] } : active
  return (
    <Page title="Contacts" count={head.data?.total} whose={<PersonFilter value={whose.value} onChange={whose.setValue} />} flush actions={
      <>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More actions"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {may('import') && <DropdownMenuItem onSelect={() => setDialog('import')}><Upload />Import a spreadsheet</DropdownMenuItem>}
            {may('export') && <DropdownMenuItem disabled={!total} onSelect={() => void exportContacts(ids)}><Download />Export {narrowed || list || cold || whoseHere ? 'this list' : 'everyone'}</DropdownMenuItem>}
            {may('bulk') && <DropdownMenuItem disabled={!total} onSelect={() => setDialog('people')}><Zap />Add {narrowed || list || cold || whoseHere ? 'this list' : 'everyone'} to automation</DropdownMenuItem>}
            {may('calls') && <DropdownMenuItem disabled={!total} onSelect={() => setDialog('calls')}><Phone />Call {narrowed || list || cold || whoseHere ? 'this list' : 'everyone'} one by one</DropdownMenuItem>}
            {may('delete') && <DropdownMenuItem onSelect={() => setDialog('duplicates')}><Copy />Find duplicates</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
        {may('write') && <Button size="sm" title="Add contact (N)" onClick={add}><Plus /><span className="@max-[25rem]:sr-only">Add contact</span></Button>}
      </>
    }>
      <div className="@container/list relative flex h-full flex-col">
        <GoingOutStrip />
        <SmartListTabs lists={lists ?? []} active={listId} contents={joins || !here.narrows ? contents : null} onSelect={select} />
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          <SearchBox value={search} onChange={q => change({ q })} />
          <GroupFilter here={here} />
          <FilterMenu value={filters} count={active.conditions.length} onChange={setFilters} fields={[...contactFields(sources), ...fieldsForGroups('contact', sources)]} hint="Show only people who match something, like a tag, a city or when you last heard from them." />
          {!list && (active.conditions.length > 0 || segmentId) && (
            <>
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { change({ filters: null }); setSegment(null) }}><X />Clear</Button>
              {!cold && (joins || !here.narrows) && <SaveListPopover onSave={n => api.post<SmartListView>('/lists', { object: 'contact', name: n, ...contents }).then(l => setParams({ list: l.id }))}><Button variant="outline" size="sm">Save as a list</Button></SaveListPopover>}
            </>
          )}
          {edited && (
            <>
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { change({ filters: null, sort: null }); setSegment(null) }}><X />Undo changes</Button>
              {ownList && (joins || !segmentId) && <Button variant="outline" size="sm" onClick={() => void patchList({ filters: updated, sort }).then(saved => { if (saved) { change({ filters: null, sort: null }); setSegment(null) } })}>Update "{name}"</Button>}
            </>
          )}
          {narrowed && !!total && !!head.data?.cold && <Button variant="ghost" size="sm" className="font-normal text-muted-foreground" onClick={() => select(COLD)}>{plural(head.data.cold, 'cold lead')} {head.data.cold === 1 ? 'matches' : 'match'} too</Button>}
          {!mobile && ownList && <div className="ml-auto"><ColumnMenu all={choices} shown={shown} onChange={setColumns} defaults={usual} /></div>}
        </div>
        <div className="min-h-0 flex-1">
          {head.isError ? (
            <div className="grid h-full place-items-center"><EmptyState icon={Users} title="Could not load your contacts" description={head.error.message}><Button variant="outline" onClick={() => void head.refetch()}>Try again</Button></EmptyState></div>
          ) : (
            <RecordTable place={`${url} ${whose.who} ${here.projectId}`} name="contact" columns={columns} ids={ids} rowAt={rowAt} onRange={onRange} sort={sort} onSort={setSort} rowHeight={mobile ? 60 : 44} loading={waiting || head.isPending}
              selected={selected} onSelect={setSelected} onOpen={open} onPeek={open} onAssign={onAssign} openId={openId}
              empty={cold && !narrowed ? (
                <EmptyState icon={Send} title="No cold leads" description="People you only write to in an automation wait here, so they do not crowd your contacts. Whoever replies becomes a lead by themselves.">{may('automations') && <Button variant="outline" asChild><Link to="/workflows">Go to automations</Link></Button>}</EmptyState>
              ) : narrowed && head.data?.cold ? (
                <EmptyState icon={UserRoundSearch} title={search ? `Only cold leads match "${search}"` : 'Only cold leads match'} description="They are kept apart from your contacts until they reply."><Button variant="outline" onClick={() => select(COLD)}>Show {plural(head.data.cold, 'cold lead')}</Button></EmptyState>
              ) : filtered || list ? (
                <EmptyState icon={UserRoundSearch} title={search ? `Nobody matches "${search}"` : 'Nobody matches right now'} description={search ? 'Try part of a name, an email, a phone number or a company.' : list ? 'People join this list by themselves as soon as they fit its filters.' : 'Try removing a filter.'}>
                  {(search || !list) && <Button variant="outline" onClick={() => change(list ? { q: null } : { q: null, filters: null })}>{search ? 'Clear search' : 'Clear filters'}</Button>}
                </EmptyState>
              ) : here.narrows ? (
                <NothingInGroup icon={Users} what="contacts" here={here} />
              ) : whoseHere ? (
                <NothingHere icon={Users} what="contacts" whose={whose} />
              ) : (
                <EmptyState icon={Users} title="No contacts yet" description="Everyone you talk to lives here, with their texts, emails, calls and notes in one place. Already have a list? Bring it in."><div className="flex flex-wrap justify-center gap-2"><Button variant="outline" onClick={add}><Plus />Add contact</Button>{may('import') && <Button variant="outline" onClick={() => setDialog('import')}><Upload />Import a spreadsheet</Button>}</div></EmptyState>
              )} />
          )}
        </div>
        {selected.size > 0 && <BulkBar ids={selectedIds} total={total} cold={cold || ids.some((id, i) => selected.has(id) && rowAt(i)?.type === 'cold')} onSelectAll={() => setSelected(new Set([...selected, ...ids]))} onClear={() => setSelected(new Set())} />}
      </div>
      <ImportDialog open={dialog === 'import' || params.has('import')} fileId={params.get('import')} onOpenChange={o => { setDialog(o ? 'import' : null); if (!o && params.has('import')) change({ import: null }) }} />
      <AddPeopleDialog contactIds={ids} open={dialog === 'people'} onOpenChange={o => setDialog(o ? 'people' : null)} />
      <StartFromContacts ids={ids} open={dialog === 'calls'} onOpenChange={o => setDialog(o ? 'calls' : null)} />
      <DuplicatesDialog open={dialog === 'duplicates'} onOpenChange={o => setDialog(o ? 'duplicates' : null)} />
    </Page>
  )
}
