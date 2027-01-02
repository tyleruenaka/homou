import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowUpDown, ChevronDown, KanbanSquare, Plus, Search, Settings2, SlidersHorizontal, Table2 } from 'lucide-react'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { byFolder, opportunityFields } from '@shared/fields'
import { shownPipeline } from '@shared/projects'
import type { ConditionGroup, ListSort, OpportunityView, PipelineView, TaskView } from '@shared/types'
import { hasWords } from '@shared/words'
import { FilterMenu } from '@/components/app/filter-builder'
import { EmptyState, Page } from '@/components/app/page'
import { PersonFilter, useAssignees } from '@/components/app/person'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Board, NOBODY } from '@/features/opportunities/board'
import { CARD_FIELDS, DEFAULT_CARD_FIELDS } from '@/features/opportunities/deal-card'
import { DEFAULT_TABLE_COLUMNS, DealTable, sortDeals, TABLE_COLUMNS } from '@/features/opportunities/deal-table'
import { STATUSES, useDeals, useMoney, type StageView, type Status } from '@/features/opportunities/deals'
import { GroupFilter, NothingInGroup, useGroups } from '@/features/projects/groups'
import { NothingHere, useMay, useWhoseHere } from '@/features/records/assign'
import { useNewKey, usePageRecords, useSheet } from '@/features/records/sheets'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { useFields, useFieldSources, usePipelines, usePref } from '@/lib/queries'

const SORTS = [
  { value: 'mine', label: 'My order' }, { value: 'value', label: 'Highest value' }, { value: 'close', label: 'Closing soonest' }, { value: 'waiting', label: 'Longest in stage' }, { value: 'newest', label: 'Newest' },
]
const compare: Record<string, (a: OpportunityView, b: OpportunityView) => number> = {
  mine: (a, b) => a.position - b.position || b.createdAt - a.createdAt, value: (a, b) => b.valueCents - a.valueCents, close: (a, b) => (a.expectedCloseAt ?? Infinity) - (b.expectedCloseAt ?? Infinity) || 0,
  waiting: (a, b) => a.stageChangedAt - b.stageChangedAt, newest: (a, b) => b.createdAt - a.createdAt,
}
const NONE: string[] = []
const readFilters = (text: string | null): ConditionGroup | undefined => { try { const g = JSON.parse(text ?? ''); return Array.isArray(g?.conditions) ? g : undefined } catch { return undefined } }

export default function OpportunitiesPage() {
  const [params, setParams] = useSearchParams()
  const { team, nameOf } = useAssignees()
  const here = useGroups(), { chosen, segmentId, setSegment } = here
  const { data: pipelines, isPending: loadingPipelines, error: noPipelines, refetch: refetchPipelines } = usePipelines()
  const [savedPipeline, savePipeline, loadingPref] = usePref<string | null>('opportunities_pipeline', null)
  const [view, setView, loadingView] = usePref<'board' | 'table'>('opportunities_view', 'board')
  const [sort, setSort] = usePref('opportunities_sort', 'mine')
  const [tableSort, setTableSort] = usePref<ListSort>('opportunities_table_order', { by: '', dir: 'asc' })
  const [cardFields, setCardFields] = usePref('opportunities_card_fields', DEFAULT_CARD_FIELDS)
  const [tableColumns, setTableColumns] = usePref('opportunities_table_columns', DEFAULT_TABLE_COLUMNS)
  const [grouped, setGrouped] = usePref<'stages' | 'people'>('opportunities_board_columns', 'stages'), may = useMay(), whose = useWhoseHere('opportunities', 'all')
  const [adding, setAdding] = useState<string | null>(null)
  const sheet = useSheet(), openSheet = sheet.open, open = useCallback((id: string) => openSheet('deal', id), [openSheet]), openId = sheet.kind === 'deal' ? sheet.id : null
  const money = useMoney(), mobile = useIsMobile()

  const set = useCallback((patch: Record<string, string | null>) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true }), [setParams])
  // Search results link here with ?open=.
  const linked = params.get('open')
  useEffect(() => { if (linked) set({ open: null, deal: linked }) }, [linked, set])

  const ready = !loadingPipelines && !loadingPref && !loadingView
  const pipeline = ready ? shownPipeline(pipelines ?? [], { asked: params.get('pipeline'), saved: savedPipeline }) : undefined
  const status = (params.get('status') ?? 'open') as Status | 'all'
  // Kept here as well as in the address, because typing has to be instant.
  const [search, setSearch] = useState(params.get('q') ?? '')
  const find = (q: string) => { setSearch(q); set({ q: q || null }) }
  const filterText = params.get('filters')
  const filters = useMemo(() => readFilters(filterText), [filterText])
  const complete = useMemo(() => filters && { ...filters, conditions: filters.conditions.filter(c => ['is_empty', 'is_not_empty', 'is_true', 'is_false'].includes(c.op) || (Array.isArray(c.value) ? c.value.length : c.value != null && c.value !== '')) }, [filters])
  const { rows, error, refetch } = useDeals({ pipelineId: pipeline?.id, ...here.only, status: status === 'all' ? undefined : status, filters: complete?.conditions.length ? complete : undefined, ...(whose.who && { who: whose.who }) })
  // Home and Reports count every pipeline together, so this screen says how many more there are outside the one it shows.
  const { data: perPipeline } = useQuery({
    queryKey: ['opportunities', 'per-pipeline', here.only, status, complete, whose.who], queryFn: () => api.post<Record<string, number>>('/opportunities/counts', { ...here.only, status: status === 'all' ? undefined : status, filters: complete?.conditions.length ? complete : undefined, who: whose.who }), placeholderData: keepPreviousData,
  })
  const elsewhere = Object.entries(perPipeline ?? {}).reduce((n, [id, count]) => (id === pipeline?.id ? n : n + count), 0)
  const deals = useMemo(() => {
    const needle = search.trim()
    const stageAt = new Map(pipeline?.stages.map((s, i) => [s.id, i]))
    // The table has its own sorting. Until a column is chosen it reads like the board, stage by stage.
    const order = view === 'table' ? (a: OpportunityView, b: OpportunityView) => stageAt.get(a.stageId)! - stageAt.get(b.stageId)! || compare.mine(a, b) : compare[sort] ?? compare.mine
    const found = rows?.filter(o => !needle || hasWords(`${o.name} ${o.contactName ?? ''} ${o.companyName ?? ''}`, needle)).sort(order)
    return found && view === 'table' ? sortDeals(found, pipeline?.stages ?? [], tableSort, nameOf) : found
  }, [rows, search, sort, view, pipeline, tableSort, team])
  const people = useMemo(() => {
    if (grouped !== 'people' || !pipeline || !deals) return undefined
    const has = new Set(deals.map(o => o.assignedId)), column = (id: string, name: string, position: number): StageView => ({ id, name, color: '', probability: 0, position, pipelineId: pipeline.id, staleDays: null })
    return [column(NOBODY, 'Unassigned', 0), ...team.filter((p, i) => !i || has.has(p.id)).map((p, i) => column(p.id, i ? p.name : 'You', i + 1))]
  }, [grouped, team, pipeline, deals])
  const stageOf = useMemo(() => new Map(pipeline?.stages.map(s => [s.id, s])), [pipeline])
  // The arrows in the sheet go down a column, then on to the next one.
  const inOrder = useMemo(() => { const at = new Map((people ?? pipeline?.stages)?.map((s, i) => [s.id, i])), of = (o: OpportunityView) => at.get(people ? o.assignedId ?? NOBODY : o.stageId) ?? 0; return (view === 'table' ? deals : deals?.toSorted((a, b) => of(a) - of(b)))?.map(o => o.id) ?? NONE }, [deals, view, pipeline, people])
  usePageRecords('deal', inOrder)
  const addDeal = (stageId = pipeline?.stages[0]?.id) => sheet.add('deal', { stageId, ...(whose.person && { assignedId: whose.person }), ...here.only })
  useNewKey(() => addDeal())

  const { data: customFields } = useFields()
  const { data: openTasks } = useQuery({ queryKey: ['tasks', 'list', { done: false }], queryFn: () => api.get<TaskView[]>('/tasks?done=false') })
  // Tasks come soonest first, so the first one per deal is the next one.
  const tasks = useMemo(() => { const next = new Map<string, TaskView>(); for (const t of openTasks ?? []) if (t.opportunityId && !next.has(t.opportunityId)) next.set(t.opportunityId, t); return next }, [openTasks])
  const dealFields = useMemo(() => customFields?.filter(f => f.object === 'opportunity') ?? [], [customFields])
  const ctx = useMemo(() => ({ show: cardFields, customFields: dealFields, money: money.full }), [cardFields, dealFields, money])
  const sources = useFieldSources()
  const filterFields = opportunityFields(sources).filter(f => f.path !== 'opportunity.pipeline_id' && f.path !== 'opportunity.status').map(f => (f.path === 'opportunity.stage_id' && pipeline ? { ...f, options: pipeline.stages.map(s => ({ value: s.id, label: s.name })) } : f))

  const fields: { all: { key: string; label: string; folder?: string | null }[]; on: string[]; save: (keys: string[]) => void } = view === 'board' ? { all: [...CARD_FIELDS, ...dealFields.map(f => ({ key: `custom.${f.key}`, label: f.name, folder: f.folder }))], on: cardFields, save: setCardFields } : { all: TABLE_COLUMNS, on: tableColumns, save: setTableColumns }
  const total = deals?.reduce((n, o) => n + o.valueCents, 0) ?? 0
  const filtered = !!search || !!complete?.conditions.length || status !== 'open'
  const unfilter = () => { setSearch(''); set({ q: null, filters: null, status: null }) }, clear = () => { unfilter(); setSegment(null) }
  const switchTo = (id: string) => {
    savePipeline(id)
    setAdding(null)
    // The stages belong to the old one. Everything else you filter on means the same here.
    const keep = filters?.conditions.filter(c => c.field !== 'opportunity.stage_id')
    set({ pipeline: null, filters: keep?.length ? JSON.stringify({ ...filters, conditions: keep }) : null })
  }

  const toolbar = (
    <>
      <SearchInput placeholder="Search opportunities" value={search} onChange={find} />
      <GroupFilter here={here} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="font-normal"><span className="text-muted-foreground">Status</span>{status === 'all' ? 'All' : STATUSES.find(s => s.value === status)?.label}<ChevronDown className="opacity-50" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start"><DropdownMenuRadioGroup value={status} onValueChange={s => set({ status: s === 'open' ? null : s })}>{[...STATUSES, { value: 'all', label: 'All' }].map(s => <DropdownMenuRadioItem key={s.value} value={s.value}>{s.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
      </DropdownMenu>
      <FilterMenu value={filters} count={complete?.conditions.length ?? 0} onChange={g => set({ filters: g.conditions.length ? JSON.stringify(g) : null })} fields={filterFields} hint="Show only what matches something, like a value, a source or a closing date." />
      {view === 'board' && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="font-normal text-muted-foreground" aria-label={`Sort: ${SORTS.find(s => s.value === sort)?.label}`}><ArrowUpDown /><span className="hidden sm:inline">{SORTS.find(s => s.value === sort)?.label}</span></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start"><DropdownMenuRadioGroup value={sort} onValueChange={setSort}>{SORTS.map(s => <DropdownMenuRadioItem key={s.value} value={s.value}>{s.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
        </DropdownMenu>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="font-normal text-muted-foreground" aria-label="Show"><SlidersHorizontal /><span className="hidden sm:inline">Show</span></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-96">
          {view === 'board' && (
            <>
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Columns</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={grouped} onValueChange={v => setGrouped(v as typeof grouped)}><DropdownMenuRadioItem value="stages">Stages</DropdownMenuRadioItem><DropdownMenuRadioItem value="people">Assigned to</DropdownMenuRadioItem></DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{view === 'board' ? 'On each card' : 'Columns'}</DropdownMenuLabel>
          {byFolder(fields.all).map(([folder, list]) => (
            <Fragment key={folder}>
              {folder && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{folder}</DropdownMenuLabel>}
              {list.map(f => <DropdownMenuCheckboxItem key={f.key} checked={fields.on.includes(f.key)} onSelect={e => e.preventDefault()} onCheckedChange={on => fields.save(on ? [...fields.on, f.key] : fields.on.filter(k => k !== f.key))}>{f.label}</DropdownMenuCheckboxItem>)}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {(filtered || segmentId) && <Button variant="ghost" size="sm" className="font-normal text-muted-foreground" onClick={clear}>Clear</Button>}
      {deals && <span className="ml-auto hidden text-[13px] text-muted-foreground tabular-nums sm:block">{plural(deals.length, 'opportunity', 'opportunities')}{total > 0 && <>, <span className="font-medium text-foreground">{money.full(total)}</span></>}{elsewhere > 0 && !search && `, ${elsewhere} more in other pipelines`}</span>}
    </>
  )

  return (
    <Page flush toolbar={toolbar} whose={<PersonFilter value={whose.value} onChange={whose.setValue} />}
      title={(
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" aria-label={`Pipeline: ${pipeline?.name ?? ''}. Switch`} className="group flex items-center gap-1 rounded-md py-1 outline-none focus-visible:underline"><span className="max-w-[38vw] truncate sm:max-w-80">{pipeline?.name ?? 'Opportunities'}</span><ChevronDown className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-52">
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Pipelines</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={pipeline?.id ?? ''} onValueChange={switchTo}>{pipelines?.map(p => <DropdownMenuRadioItem key={p.id} value={p.id}>{p.name}{!!perPipeline?.[p.id] && <span className="ml-auto text-muted-foreground tabular-nums">{perPipeline[p.id]}</span>}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
            {may('setup') && <><DropdownMenuSeparator /><DropdownMenuItem asChild><Link to="/settings/pipelines"><Settings2 />Edit pipelines</Link></DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      actions={(
        <>
          <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={v => v && setView(v as 'board' | 'table')} aria-label="View">
            <ToggleGroupItem value="board" aria-label="Board" title="Board" className="px-2"><KanbanSquare /></ToggleGroupItem>
            <ToggleGroupItem value="table" aria-label="Table" title="Table" className="px-2"><Table2 /></ToggleGroupItem>
          </ToggleGroup>
            {may('write') && (pipeline || !ready || may('setup')) && <Button size="sm" title="Add opportunity (N)" onClick={() => addDeal()}><Plus /><span className="@max-[25rem]:sr-only">Add opportunity</span></Button>}
        </>
      )}>
      {error || noPipelines ? <EmptyState icon={KanbanSquare} title="Opportunities did not load" description={(error ?? noPipelines)!.message}><Button variant="outline" onClick={() => void (noPipelines ? refetchPipelines() : refetch())}>Try again</Button></EmptyState>
        : ready && !pipeline ? !may('setup') ? <EmptyState icon={KanbanSquare} title="No pipeline for you yet" description="An admin decides who sees which one. Ask them to add you." />
          : <EmptyState icon={KanbanSquare} title="No pipeline yet" description="A pipeline is the list of stages an opportunity moves through."><Button variant="outline" asChild><Link to="/settings/pipelines">Set up a pipeline</Link></Button></EmptyState>
        : !deals || !pipeline ? <BoardSkeleton />
        : !deals.length && filtered ? <EmptyState icon={Search} title="Nothing matches" description={elsewhere && !search ? `Nothing in ${pipeline.name}, but ${elsewhere} in other pipelines. Pick another one at the top left.` : 'No opportunities in this pipeline fit the search, status and filters.'}><Button variant="outline" onClick={clear}>Clear all</Button></EmptyState>
        : !deals.length && whose.who ? <NothingHere icon={KanbanSquare} what="opportunities" whose={whose} />
        : view === 'table' ? (deals.length ? <DealTable key={chosen} place={`${pipeline.id} ${status} ${whose.who} ${filterText} ${search} ${chosen} ${segmentId}`} deals={deals} stages={pipeline.stages} columns={tableColumns} sort={tableSort} onSort={setTableSort} onOpen={open} openId={openId} compact={mobile} /> : here.narrows ? <NothingInGroup icon={KanbanSquare} what="open opportunities" here={here} /> : <EmptyState icon={KanbanSquare} title="No open opportunities" description="Add one for anyone who might buy, then move it along as you talk."><Button variant="outline" onClick={() => addDeal()}><Plus />Add opportunity</Button></EmptyState>)
        : <Board key={`${pipeline.id} ${!!people}`} place={`${pipeline.id} ${status} ${whose.who} ${filterText} ${search} ${chosen} ${segmentId}`} group={here.only} onAdded={o => { if (filtered) unfilter(); if (whose.who === 'none' ? o.assignedId : whose.who && !['me', 'both'].includes(whose.who) && o.assignedId !== whose.who) toast('Opportunity added', { description: 'It is yours, so it is not in this list.', action: { label: "Show everyone's", onClick: () => whose.setValue('all') } }) }} addFor={whose.person} stages={people ?? pipeline.stages} people={people && stageOf} deals={deals} tasks={tasks} ctx={ctx} manual={sort === 'mine' && !people} adding={adding} setAdding={setAdding} onOpen={open} openId={openId} />}
    </Page>
  )
}
function BoardSkeleton() {
  return <div className="flex gap-3 overflow-hidden px-4 pt-3">{[3, 2, 4, 1].map((n, i) => <div key={i} className="w-68 shrink-0 grow space-y-2"><Skeleton className="mb-3 h-5 w-32" />{Array.from({ length: n }, (_, k) => <Skeleton key={k} className="h-24" />)}</div>)}</div>
}
