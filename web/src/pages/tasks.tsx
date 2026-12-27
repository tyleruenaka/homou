import { ChevronRight, CircleCheckBig, Flag, ListTodo, Phone, Play, Plus, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ListSort, Task, TaskView } from '@shared/types'
import { hasWords } from '@shared/words'
import { EmptyState, Page } from '@/components/app/page'
import { PersonFilter, useAssignees } from '@/components/app/person'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Kbd } from '@/components/ui/kbd'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ColumnMenu } from '@/features/contacts/column-menu'
import { RecordTable } from '@/features/contacts/record-table'
import { CallThrough } from '@/features/phone/call-through'
import { StartFromTasks } from '@/features/phone/start-calling'
import { NothingHere, openAssign, useAssignKey, useMay, useWhoseHere } from '@/features/records/assign'
import { useNewKey, useSheet } from '@/features/records/sheets'
import { taskColumns } from '@/features/tasks/cells'
import { groupByDue, sortTasks, startDue, type GroupKey } from '@/features/tasks/groups'
import { TaskBulkBar } from '@/features/tasks/task-bulk'
import { AddTaskLine, NewTaskCard, TaskRow } from '@/features/tasks/task-row'
import { PRIORITIES, TASK_TYPES, useTasks } from '@/features/tasks/tasks'
import { DraftContext, focusTitle, NEW, useDraft } from '@/features/tasks/use-draft'
import { WorkThrough } from '@/features/tasks/work-through'
import { useGone } from '@/hooks/use-gone'
import { useIsMobile } from '@/hooks/use-mobile'
import { useMore } from '@/hooks/use-more'
import { useNow } from '@/hooks/use-now'
import { useSearchParams } from '@/hooks/use-search-params'
import { usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'

const COLUMNS = ['contact', 'assigned', 'dueAt', 'type', 'priority', 'notes'], BY_DUE: ListSort = { by: 'dueAt', dir: 'asc' }
const BLANK = { id: NEW, title: '' } as TaskView
/** In the table a heading is "#today", the line that adds a task under it "+today". */
const DONE = '#done'

export default function TasksPage() {
  const [params, setParams] = useSearchParams()
  const mobile = useIsMobile(), sheet = useSheet().open
  const { team, nameOf, callIt } = useAssignees(), whose = useWhoseHere('tasks', 'me'), [every, setEvery] = useState(false), who = every ? undefined : whose.who, may = useMay()
  const [folded, setFolded] = usePref<string[]>('tasks_folded', [])
  const [columnIds, setColumnIds, columnsPending] = usePref('task_columns', COLUMNS)
  const [savedSort, setSort, sortPending] = usePref<ListSort>('task_sort', BY_DUE), sort = mobile ? BY_DUE : savedSort
  const [search, setSearch] = useState(params.get('q') ?? '')
  const openId = params.get('open'), type = params.get('type') ?? '', priority = params.get('priority') ?? '', showDone = params.get('done') === '1', working = params.get('work') === '1', calling = params.get('calling') === '1'
  const set = (patch: Record<string, string | null>, replace = true) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace })
  const { rows: open, error, refetch, dataUpdatedAt } = useTasks({ done: false, ...(who && { who }) }), [starting, setStarting] = useState(false)
  const linkedDone = !!openId && !!open && !open.some(t => t.id === openId)
  const { rows: done } = useTasks({ done: true, ...(who && { who }) }, showDone || linkedDone)
  // A link can lead to somebody else's. Then this visit shows everybody's, and what was chosen stays.
  const elsewhere = linkedDone && !!done && !done.some(t => t.id === openId) && !!who
  useEffect(() => { if (elsewhere) setEvery(true) }, [elsewhere])
  const gone = useGone(openId, linkedDone ? (elsewhere ? undefined : done && [...open, ...done]) : open)
  const now = useNow()

  const needle = search.trim(), filtered = !!type || !!priority || !!needle
  const fits = (t: TaskView) => (!type || t.type === type) && (!priority || t.priority === priority) && (!needle || hasWords(`${t.title} ${t.description ?? ''} ${t.contactName ?? ''} ${t.companyName ?? ''} ${t.opportunityName ?? ''}`, needle))
  const clear = () => { setSearch(''); set({ type: null, priority: null, q: null }) }
  const shown = open?.filter(fits)
  const finished = showDone ? done?.filter(fits) ?? [] : [], drawn = useMore(finished.length, `${type}|${priority}|${needle}`, finished.findIndex(t => t.id === openId))
  // A search result can point at a finished task.
  useEffect(() => { if (linkedDone && done?.some(t => t.id === openId) && !showDone) set({ done: '1' }) }, [linkedDone, done])

  /** Where the new row is: at the top, or at the end of a group. */
  const [adding, setAdding] = useState<'top' | GroupKey | null>(null)
  const [fresh, setFresh] = useState<string | null>(null)
  useEffect(() => { const t = setTimeout(setFresh, 1600, null); return () => clearTimeout(t) }, [fresh])
  const draft = useDraft({
    open: adding, start: { dueAt: adding && adding !== 'top' ? startDue(adding, now) : null, type: (type || undefined) as Task['type'] | undefined, priority: (priority || undefined) as Task['priority'] | undefined, ...(whose.person && { assignedId: whose.person }) },
    onClose: () => setAdding(null),
    onAdded: t => { setFresh(t.id); if (t.assignedId && t.assignedId !== team[0].id) toast(`Task for ${callIt(t.assignedId)} added`, who && who !== t.assignedId ? { action: { label: 'Show it', onClick: () => set({ open: t.id }) } } : {}); else if (who === 'none' && t.assignedId) toast('Task added', { description: 'It is yours, so it is not under "Unassigned".', action: { label: "Show everyone's", onClick: () => whose.setValue('all') } }); else if (!fits(t)) toast('Task added', { description: 'Your filters hide it.', action: { label: 'Show all', onClick: clear } }) },
  })
  const add = (where: 'top' | GroupKey) => {
    if (adding === where) return focusTitle()
    if (adding) { if (draft.text.trim()) draft.submit(false); else draft.drop() }
    if (openId) set({ open: null })
    setAdding(where)
  }
  useNewKey(() => { if (!working && !calling) add('top') })

  // A heading stays while a task is being added under it, also when the last one there is ticked off. The one a link points at is never folded away.
  const groups = groupByDue(shown ?? [], now, sort, nameOf).filter(g => g.tasks.length || adding === g.key).map(g => ({ ...g, closed: folded.includes(g.key) && adding !== g.key && !g.tasks.some(t => t.id === openId) }))
  const heading = (key: string, label: string, closed: boolean, count: number | undefined, toggle: () => void) => (
    <button type="button" aria-expanded={!closed} onClick={toggle} className="flex items-center gap-1.5 rounded-md px-1 py-1 text-[13px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <ChevronRight className={cn('size-3.5 text-muted-foreground transition-transform', !closed && 'rotate-90')} /><span className={cn(key === 'overdue' && 'text-destructive', key === DONE && 'text-muted-foreground')}>{label}</span>{!!count && <span className="font-normal text-muted-foreground tabular-nums">{count}</span>}
    </button>
  )
  const foldGroup = (g: typeof groups[number]) => heading(g.key, g.label, g.closed, g.tasks.length, () => setFolded(g.closed ? folded.filter(k => k !== g.key) : [...folded, g.key]))
  const foldDone = heading(DONE, 'Done', !showDone, showDone ? finished.length : undefined, () => set({ done: showDone ? null : '1' }))

  const sorted = sort.by === 'dueAt' ? finished : sortTasks(finished, sort, nameOf)
  const ids = !shown || (!shown.length && !adding && !showDone) ? [] : [
    ...(adding === 'top' ? [NEW] : []),
    ...groups.flatMap(g => [`#${g.key}`, ...(g.closed ? [] : [...g.tasks.map(t => t.id), ...(g.key === 'overdue' ? [] : [adding === g.key ? NEW : `+${g.key}`])])]),
    DONE, ...sorted.map(t => t.id), ...(showDone && done && !finished.length ? ['-'] : []),
  ]
  const band = (id: string) => {
    if (id === NEW) return null
    if (id === '-') return <p className="sticky left-0 flex h-10 w-fit items-center px-4 text-[13px] text-muted-foreground">{filtered ? 'No finished task matches.' : 'Finished tasks show up here.'}</p>
    if (id[0] === '+') return <AddTaskLine onAdd={() => add(id.slice(1) as GroupKey)} className="sticky left-0 h-10 w-60 pl-[54px]" />
    const g = id[0] === '#' && groups.find(x => x.key === id.slice(1))
    return id === DONE || g ? <div className="sticky left-0 flex h-10 w-fit items-end px-3 pb-1">{g ? foldGroup(g) : foldDone}</div> : undefined
  }
  const byId = useMemo(() => new Map([BLANK, ...open ?? [], ...done ?? []].map(t => [t.id, t])), [open, done])
  const rowAt = (i: number) => byId.get(ids[i])

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const listed = [...groups.flatMap(g => (g.closed ? [] : g.tasks)), ...finished], picked = listed.filter(t => selected.has(t.id))
  const all = useMemo(() => taskColumns({ sheet }), [sheet])
  const columns = useMemo(() => [all[0], ...columnIds.map(id => all.find(c => c.id === id)).filter(c => c !== undefined)], [all, columnIds])
  const inRow = (id: string, what: string) => document.querySelector<HTMLElement>(id === NEW ? `[data-draft] ${what}` : `[data-task="${id}"] ${what}`)

  useAssignKey(() => (picked.length ? 'ticked' : null))

  if (working && open) return <Page title="Work through tasks" flush><WorkThrough tasks={groups.flatMap(g => g.tasks)} onExit={() => set({ work: null })} /></Page>
  if (calling && open) return <Page title="Calling" flush><CallThrough tasks={groups.flatMap(g => g.tasks).filter(t => t.type === 'call')} stamp={dataUpdatedAt} onExit={() => set({ calling: null })} /></Page>
  const callable = type === 'call' && !!shown?.length
  const toolbar = (
    <>
      <SearchInput placeholder="Search tasks" className="sm:w-auto sm:max-w-64 sm:min-w-36 sm:flex-1" value={search} onChange={q => { setSearch(q); set({ q: q || null }) }} />
      <ToggleGroup type="single" size="sm" value={type || 'all'} onValueChange={v => v && set({ type: v === 'all' ? null : v })} aria-label="Kind of task" className="max-sm:-ml-2">
        {[{ value: 'all', plural: 'All' }, ...TASK_TYPES].map(t => <ToggleGroupItem key={t.value} value={t.value} className="rounded-md! px-2.5 text-[13px] font-normal text-muted-foreground data-[state=on]:font-medium data-[state=on]:text-foreground">{t.plural}</ToggleGroupItem>)}
      </ToggleGroup>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className={cn('font-normal', !priority && 'text-muted-foreground')}><Flag className={PRIORITIES.find(p => p.value === priority)?.className} />{priority ? PRIORITIES.find(p => p.value === priority)?.label : 'Priority'}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start"><DropdownMenuRadioGroup value={priority} onValueChange={v => set({ priority: v || null })}><DropdownMenuRadioItem value="">Any priority</DropdownMenuRadioItem>{PRIORITIES.map(p => <DropdownMenuRadioItem key={p.value} value={p.value}>{p.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
      </DropdownMenu>
      {!mobile && <div className="ml-auto"><ColumnMenu all={all.slice(1)} shown={columnIds} onChange={setColumnIds} defaults={COLUMNS} /></div>}
    </>
  )
  const empty = filtered
    ? <EmptyState icon={Search} title="No open tasks match"><div className="flex gap-2"><Button variant="outline" onClick={clear}>Clear filters</Button><Button variant="ghost" onClick={() => set({ done: '1' })}>Look in finished ones</Button></div></EmptyState>
    : who && who !== 'me' ? <NothingHere icon={CircleCheckBig} what="open tasks" whose={whose} />
    : <EmptyState icon={CircleCheckBig} title="Nothing to do" description="Write a task down as you would say it, like &quot;call Maya tomorrow 3pm&quot;. The date and the person fill themselves in."><div className="flex gap-2"><Button variant="outline" data-adds-task onClick={() => add('top')}>Add a task<Kbd>N</Kbd></Button><Button variant="ghost" onClick={() => set({ done: '1' })}>Finished tasks</Button></div></EmptyState>
  const onAssign = may('give') && columnIds.includes('assigned') ? (id: string) => openAssign(`row:${id}`) : undefined
  const card = (t: TaskView) => <TaskRow key={t.id} task={t} sheet={sheet} open={openId === t.id} onOpenChange={o => set({ open: o ? t.id : null })} />
  return (
    <Page title="Tasks" count={open?.length || undefined} whose={<PersonFilter value={every ? 'all' : whose.value} onChange={v => { setEvery(false); set({ open: null }); whose.setValue(v) }} />} toolbar={toolbar} flush actions={
      <>
        {shown && shown.length > 0 && !callable && <Button variant="ghost" size="sm" title="One task at a time" onClick={() => set({ work: '1', open: null }, false)}><Play /><span className="@max-xl:sr-only">Work through {filtered ? 'these' : 'them'}</span></Button>}
        {may('write') && <Button size="sm" variant={callable ? 'outline' : 'default'} title="Add task (N)" data-adds-task onClick={() => add('top')}><Plus /><span className="@max-[25rem]:sr-only">Add task</span></Button>}
        {callable && <Button size="sm" onClick={() => setStarting(true)}><Phone />Start calling</Button>}
        <StartFromTasks order={groups.flatMap(g => g.tasks).map(t => t.id)} stamp={dataUpdatedAt} open={starting} onOpenChange={setStarting} onStart={() => { setStarting(false); set({ calling: '1', open: null }, false) }} />
      </>
    }>
      <DraftContext value={draft}>
        {error ? <div className="grid h-full place-items-center"><EmptyState icon={ListTodo} title="Tasks did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState></div>
          : gone ? <div className="grid h-full place-items-center"><EmptyState icon={ListTodo} title="This task no longer exists" description="It was deleted, or the link is out of date."><Button variant="outline" onClick={() => { clear(); set({ open: null }) }}>Back to all tasks</Button></EmptyState></div>
          : mobile ? (
            <div className="px-2 py-3">
              {adding === 'top' && <NewTaskCard task={BLANK} sheet={sheet} />}
              {!shown ? <div className="space-y-2 px-2">{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-11" />)}</div> : !shown.length && !adding && !showDone ? <div className="mt-8">{empty}</div> : (
                <>
                  {groups.map(g => (
                    <section key={g.key} aria-label={g.label} className="mb-4">
                      {foldGroup(g)}
                      {!g.closed && <><ul>{g.tasks.map(card)}</ul>{g.key !== 'overdue' && (adding === g.key ? <NewTaskCard task={BLANK} sheet={sheet} /> : <AddTaskLine onAdd={() => add(g.key)} className="h-10 px-3" />)}</>}
                    </section>
                  ))}
                  <section aria-label="Done">{foldDone}{showDone && (finished.length ? <ul>{finished.slice(0, drawn.n).map(card)}</ul> : done && <p className="px-3 py-2 text-[13px] text-muted-foreground">Finished tasks show up here.</p>)}{showDone && drawn.end}</section>
                </>
              )}
            </div>
          ) : (
            // Boxes to tick stay out of sight until you point at a row, because every row has a circle to tick too.
            <div className={cn('relative h-full', !picked.length && 'pointer-fine:[&_tbody_tr:not(:hover):not(:focus-within)_[data-slot=checkbox]]:opacity-0')}>
              <RecordTable place={`/tasks?${type}|${priority}|${needle}`} name="task" columns={columns} ids={ids} rowAt={rowAt} rowHeight={40} loading={!shown || columnsPending || sortPending} sort={sort} onSort={setSort} empty={empty}
                openId={adding ? NEW : openId} onOpen={id => inRow(id, '[data-title]')?.focus()} onPeek={id => inRow(id, '[data-tick]')?.click()} selected={selected} onSelect={setSelected} onAssign={onAssign} band={band}
                rowProps={id => (id === NEW ? draft.row : { 'data-task': id, className: cn('[&>td]:transition-colors [&>td]:duration-200', fresh === id && '[--row:var(--brand-soft)]') } as object)} />
              {picked.length > 0 && <TaskBulkBar tasks={picked} total={listed.length} onSelectAll={() => setSelected(new Set(listed.map(t => t.id)))} onClear={() => setSelected(new Set())} />}
            </div>
          )}
      </DraftContext>
    </Page>
  )
}
