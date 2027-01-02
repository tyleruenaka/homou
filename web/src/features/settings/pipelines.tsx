import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useMutation } from '@tanstack/react-query'
import { GripVertical, Plus, Trash2 } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { OpportunityView, PipelineView } from '@shared/types'
import { useConfirm } from '@/components/app/confirm'
import { FieldInput } from '@/components/app/field-input'
import { PeopleSelect } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import type { StageView } from '@/features/opportunities/deals'
import { api, qs, showError, type ApiError } from '@/lib/api'
import { plural } from '@/lib/format'
import { queryClient, useMe, usePipelines } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { stillUsed, type UsedBy } from './values'

const COLORS = [['#64748B', 'Gray'], ['#2563EB', 'Blue'], ['#0891B2', 'Teal'], ['#059669', 'Green'], ['#CA8A04', 'Yellow'], ['#EA580C', 'Orange'], ['#DC2626', 'Red'], ['#DB2777', 'Pink'], ['#7C3AED', 'Purple']]
const STARTER = [['New', 10], ['Talking', 30], ['Proposal sent', 60], ['Agreed', 90]] as const
// On a phone the two numbers go under the name.
const COLUMNS = 'grid grid-cols-[1.25rem_1.5rem_minmax(0,1fr)_2rem] items-center gap-2 @lg:grid-cols-[1.25rem_1.5rem_minmax(0,1fr)_6.5rem_7.5rem_2rem]'

type Draft = Pick<StageView, 'name' | 'color' | 'probability' | 'staleDays'> & { id?: string }
type Patch = { name?: string; stages?: Draft[]; moveTo?: Record<string, string>; people?: string[] | null; projectId?: string | null }

const show = (change: (all: PipelineView[]) => PipelineView[]) => queryClient.setQueryData<PipelineView[]>(['pipelines'], all => all && change(all))
// One save after the other, so a slow one never overwrites a newer one.
let saving: Promise<unknown> = Promise.resolve()
function save(p: PipelineView, patch: Patch, openedAt = latest(p).editedAt ?? 1): Promise<PipelineView | null> {
  if (patch.stages?.every(s => s.id)) show(all => all.map(x => (x.id === p.id ? { ...x, stages: patch.stages!.map((s, position) => ({ ...x.stages.find(b => b.id === s.id), ...s, position, pipelineId: p.id }) as StageView) } : x)))
  if (patch.people !== undefined) show(all => all.map(x => (x.id === p.id ? { ...x, people: patch.people ?? undefined } : x)))
  if (patch.projectId !== undefined) show(all => all.map(x => (x.id === p.id ? { ...x, projectId: patch.projectId! } : x)))
  if (patch.name) show(all => all.map(x => (x.id === p.id ? { ...x, name: patch.name! } : x)))
  const stages = patch.stages?.map(({ id, name, color, probability, staleDays }) => ({ id, name, color, probability, staleDays }))
  const run = saving.then(() => api.patch<PipelineView>(`/pipelines/${p.id}`, { ...patch, stages, openedAt })).catch((e: ApiError) => {
    // Theirs is on screen again in a moment. Yours is one click away.
    if (e.code === 'stale') toast(`${e.data.by} changed ${p.name} at the same time`, { description: 'What you just did is not saved.', duration: 20_000, action: { label: 'Use mine', onClick: () => void save(p, patch, Date.now()) } })
    else showError(e)
     void queryClient.invalidateQueries({ queryKey: ['pipelines'] })
    return null
  })
  saving = run
  return run
}
const stageUses = (id: string) => api.get<UsedBy>(`/stages/${id}/uses`).catch(() => ({ usedBy: [] }))
const latest = (p: PipelineView) => queryClient.getQueryData<PipelineView[]>(['pipelines'])?.find(x => x.id === p.id) ?? p

export function PipelineSettings() {
  const { data: pipelines, error } = usePipelines()
  const [fresh, setFresh] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const create = useMutation({
    mutationFn: () => api.post<PipelineView>('/pipelines', { name: 'New pipeline', stages: STARTER.map(([name, probability], i) => ({ name, probability, color: COLORS[[0, 1, 4, 3][i]][0] })) }),
    onSuccess: p => setFresh(p.id),
  })
  if (error) return <p className="text-destructive">{error.message}</p>
  if (!pipelines) return <div className="space-y-3"><Skeleton className="h-8 w-48" /><Skeleton className="h-56" /></div>
  const reorder = (from: string, to: string) => {
    const next = arrayMove(pipelines, pipelines.findIndex(p => p.id === from), pipelines.findIndex(p => p.id === to))
    show(() => next)
    Promise.all(next.map((p, position) => (p.position === position ? null : api.patch(`/pipelines/${p.id}`, { position })))).catch(e => { showError(e); void queryClient.invalidateQueries({ queryKey: ['pipelines'] }) })
  }
  return (
    <div className="space-y-10">
      <Sorted ids={pipelines.map(p => p.id)} onMove={reorder}>
        {pipelines.map(p => <PipelineEditor key={p.id} pipeline={p} fresh={fresh === p.id} movable={pipelines.length > 1} onDelete={setDeleting} />)}
      </Sorted>
      <Button size="sm" variant="outline" onClick={() => create.mutate()} disabled={create.isPending}><Plus />Add pipeline</Button>
      <DeleteDialog target={deleting} pipelines={pipelines} onClose={() => setDeleting(null)} />
    </div>
  )
}

function Sorted({ ids, onMove, children }: { ids: string[]; onMove: (from: string, to: string) => void; children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const end = ({ active, over }: DragEndEvent) => { if (over && active.id !== over.id) onMove(String(active.id), String(over.id)) }
  // Up and down only: nothing can be dropped to the side.
  return <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[({ transform }) => ({ ...transform, x: 0 })]} onDragEnd={end}><SortableContext items={ids} strategy={verticalListSortingStrategy}>{children}</SortableContext></DndContext>
}
function useRow(id: string) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id })
  return { ref: setNodeRef, style: { transform: CSS.Translate.toString(transform), transition }, isDragging, handle: { ref: setActivatorNodeRef, ...attributes, ...listeners } }
}
const Handle = ({ label, className, ...props }: { label: string; className?: string } & React.ComponentProps<'button'>) => (
  <button type="button" aria-label={label} title="Drag to reorder" className={cn('grid h-8 w-5 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted-foreground/60 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 active:cursor-grabbing', className)} {...props}><GripVertical className="size-4" /></button>
)
/** Text that saves when you leave it. An empty name goes back to what it was. */
function NameInput({ value, label, onSave, autoFocus, className }: { value: string; label: string; onSave: (name: string) => void; autoFocus?: boolean; className?: string }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const commit = () => { const next = draft?.trim(); if (!cancelled.current && next && next !== value) onSave(next); cancelled.current = false; setDraft(null) }
  return (
    <Input aria-label={label} autoFocus={autoFocus} maxLength={80} value={draft ?? value} onFocus={e => { if (autoFocus) e.currentTarget.select() }} onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur() } }}
      className={cn('h-8 min-w-0 border-transparent bg-transparent px-2 shadow-none hover:bg-muted focus-visible:bg-background dark:bg-transparent', className)} />
  )
}
function NumberInput({ value, label, prefix, unit, placeholder, max, min = 0, onSave }: { value: number | null; label: string; prefix: string; unit: string; placeholder?: string; min?: number; max: number; onSave: (n: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const n = draft.trim() === '' ? (placeholder ? null : value) : Math.max(min, Math.min(max, Math.round(Number(draft))))
    if (!Number.isNaN(n) && n !== value) onSave(n)
    setDraft(null)
  }
  const shown = draft ?? value ?? ''
  return (
    <InputGroup className="h-8">
      <InputGroupAddon className="@lg:hidden"><InputGroupText className="font-normal">{prefix}</InputGroupText></InputGroupAddon>
      <InputGroupInput aria-label={label} inputMode="numeric" placeholder={placeholder} value={shown} onChange={e => setDraft(e.target.value.replace(/\D/g, ''))} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null) }} className="pr-0 tabular-nums" />
      {shown !== '' && <InputGroupAddon align="inline-end"><InputGroupText className="font-normal">{unit}</InputGroupText></InputGroupAddon>}
    </InputGroup>
  )
}

function PipelineEditor({ pipeline: p, fresh, movable, onDelete }: { pipeline: PipelineView; fresh: boolean; movable: boolean; onDelete: (d: Deleting) => void }) {
  const { ref, style, isDragging, handle } = useRow(p.id), me = useMe(), admin = !!me && !me.alone && me.role !== 'member'
  const [adding, setAdding] = useState('')
  const change = (id: string, patch: Partial<Draft>) => void save(p, { stages: latest(p).stages.map(s => (s.id === id ? { ...s, ...patch } : s)) })
  const add = async () => {
    const name = adding.trim()
    if (!name) return
    setAdding('')
    const stages = latest(p).stages
    const used = stages.map(s => s.color.toUpperCase())
    // Mostly it lands below Won and Lost, and is neither.
    if (!await save(p, { stages: [...stages, { name, color: (COLORS.find(([c]) => !used.includes(c)) ?? COLORS[0])[0], probability: stages.findLast(s => s.probability > 0 && s.probability < 100)?.probability ?? 50 }] })) setAdding(name)
  }
  const countDeals = async (stageId?: string) => (await api.get<OpportunityView[]>(`/opportunities${qs({ pipelineId: p.id, project: 'all' })}`)).filter(o => !stageId || o.stageId === stageId).length
  const removeStage = async (s: StageView) => {
    const deals = await countDeals(s.id).catch(e => { showError(e); return null })
    if (deals === null) return
    if (deals) return onDelete({ pipeline: p, stage: s, deals })
    const before = latest(p).stages
    if (await save(p, { stages: before.filter(x => x.id !== s.id) })) toast(`${s.name} deleted`, { description: stillUsed(await stageUses(s.id)), duration: 10_000, action: { label: 'Undo', onClick: () => { const now = latest(p).stages; void save(p, { stages: now.toSpliced(before.findIndex(x => x.id === s.id), 0, s) }) } } })
  }
  const removePipeline = async () => { const deals = await countDeals().catch(e => { showError(e); return null }); if (deals !== null) onDelete({ pipeline: p, deals }) }
  return (
    <section ref={ref} style={style} aria-label={p.name} className={cn('relative bg-background', isDragging && 'z-10 opacity-80')}>
      <div className="mb-2 flex items-center gap-1">
        {movable && <Handle label={`Move ${p.name}`} {...handle} />}
        <NameInput label="Pipeline name" value={p.name} autoFocus={fresh} onSave={name => void save(p, { name })} className="text-[15px] font-medium md:text-[15px]" />
        {movable && <Button variant="ghost" size="sm" className="font-normal text-muted-foreground" onClick={() => void removePipeline()}><Trash2 />Delete<span className="sr-only"> {p.name}</span></Button>}
      </div>
      <div className="rounded-lg border">
        <div className={cn(COLUMNS, 'border-b px-2 py-2 text-xs text-muted-foreground @max-lg:hidden')}><span /><span /><span className="px-2">Stage</span><span title="Used for the forecast in Reports">Chance to win</span><span title="An open opportunity that sits here this long gets marked">Stale after</span><span /></div>
        <Sorted ids={p.stages.map(s => s.id)} onMove={(from, to) => { const now = latest(p).stages; void save(p, { stages: arrayMove(now, now.findIndex(s => s.id === from), now.findIndex(s => s.id === to)) }) }}>
          <ul>{p.stages.map(s => <StageRow key={s.id} stage={s} only={p.stages.length === 1} onChange={patch => change(s.id, patch)} onRemove={() => void removeStage(s)} />)}</ul>
        </Sorted>
        <form className="flex items-center gap-2 px-2 py-1.5" onSubmit={e => { e.preventDefault(); void add() }}>
          <span className="grid w-5 place-items-center text-muted-foreground"><Plus className="size-4" /></span>
          <Input aria-label={`Add a stage to ${p.name}`} placeholder="Add a stage" maxLength={80} value={adding} onChange={e => setAdding(e.target.value)} className="h-8 border-transparent bg-transparent px-2 shadow-none dark:bg-transparent" />
          {adding.trim() && <Button type="submit" size="sm" variant="secondary">Add</Button>}
        </form>
      </div>
      {admin && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-2 text-[13px] text-muted-foreground">
          <span>Who sees it</span><PeopleSelect aria-label={`Who sees ${p.name}`} placeholder="Only admins" value={p.people ?? 'everyone'} onChange={people => void save(p, { people: people === 'everyone' ? null : people })} className="h-8 w-60" />
          {p.people && <span>Admins always do.</span>}
        </div>
      )}
    </section>
  )
}
function StageRow({ stage: s, only, onChange, onRemove }: { stage: StageView; only: boolean; onChange: (patch: Partial<Draft>) => void; onRemove: () => void }) {
  const { ref, style, isDragging, handle } = useRow(s.id)
  const [picking, setPicking] = useState(false)
  return (
    <li ref={ref} style={style} className={cn(COLUMNS, 'relative border-b bg-background px-2 py-1.5 @max-lg:first:rounded-t-lg', isDragging && 'z-10 rounded-lg border shadow-lg')}>
      <Handle label={`Move ${s.name}`} {...handle} />
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger asChild><button type="button" aria-label={`Color of ${s.name}`} className="grid size-6 place-items-center rounded-md outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"><span className="size-3 rounded-full" style={{ background: s.color }} /></button></PopoverTrigger>
        <PopoverContent align="start" className="grid w-auto grid-cols-5 gap-2 p-3">
          {COLORS.map(([color, name]) => <button key={color} type="button" aria-label={name} title={name} aria-pressed={color === s.color.toUpperCase()} onClick={() => { onChange({ color }); setPicking(false) }} style={{ background: color }} className="size-6 rounded-full ring-offset-2 ring-offset-popover outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-foreground" />)}
        </PopoverContent>
      </Popover>
      <NameInput label="Stage name" value={s.name} onSave={name => onChange({ name })} />
      <div className="col-start-3 row-start-2 flex gap-2 @max-xs:flex-col @lg:contents">
        <NumberInput prefix="Win" label={`Chance to win in ${s.name}`} unit="%" value={s.probability} max={100} onSave={n => onChange({ probability: n ?? 0 })} />
        <NumberInput prefix="Stale" label={`Days before an opportunity in ${s.name} is stale`} unit={s.staleDays === 1 ? 'day' : 'days'} placeholder="Never" min={1} max={365} value={s.staleDays ?? null} onSave={staleDays => onChange({ staleDays })} />
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${s.name}`} title={only ? 'A pipeline needs at least one stage' : 'Delete'} disabled={only} onClick={onRemove} className="text-muted-foreground @max-lg:col-start-4 @max-lg:row-start-1"><Trash2 /></Button>
    </li>
  )
}

type Deleting = { pipeline: PipelineView; stage?: StageView; deals: number }
function DeleteDialog({ target, pipelines, onClose }: { target: Deleting | null; pipelines: PipelineView[]; onClose: () => void }) {
  const [shown, setShown] = useState(target)
  if (target && target !== shown) setShown(target)
  return <Dialog open={!!target} onOpenChange={o => { if (!o) onClose() }}><DialogContent className="sm:max-w-md">{shown && <DeleteForm key={shown.stage?.id ?? shown.pipeline.id} target={shown} pipelines={pipelines} onClose={onClose} />}</DialogContent></Dialog>
}
function DeleteForm({ target: { pipeline, stage, deals }, pipelines, onClose }: { target: Deleting; pipelines: PipelineView[]; onClose: () => void }) {
  const at = stage ? pipeline.stages.findIndex(s => s.id === stage.id) : -1
  const places = stage ? [{ ...pipeline, stages: pipeline.stages.filter(s => s.id !== stage.id) }, ...pipelines.filter(p => p.id !== pipeline.id)] : pipelines.filter(p => p.id !== pipeline.id)
  const [to, setTo] = useState(stage ? pipeline.stages[at - 1]?.id ?? pipeline.stages[at + 1]?.id : places[0]?.stages[0]?.id)
  const name = stage?.name ?? pipeline.name
  const run = useMutation({
    mutationFn: async (moveTo: string | undefined) => {
      if (!stage) return api.del<UsedBy>(`/pipelines/${pipeline.id}${qs({ moveTo })}`)
      if (!await save(pipeline, { stages: latest(pipeline).stages.filter(s => s.id !== stage.id), moveTo: { [stage.id]: moveTo! } })) throw new Error('Nothing was deleted')
      return stageUses(stage.id)
    },
    onSuccess: r => { onClose(); toast.success(`${name} deleted`, { description: stillUsed(r, false), duration: r.usedBy.length ? 10_000 : undefined }) },
    // The failed save has already said why.
    onError: e => { if (!stage) showError(e) },
  })
  const confirm = useConfirm()
  const count = plural(deals, 'opportunity', 'opportunities')
  const deleteAll = async () => { if (await confirm({ title: `Delete ${pipeline.name} and ${count}?`, description: `The pipeline is gone for good. ${deals === 1 ? 'The opportunity' : 'The opportunities'} can be brought back for 30 days with ${deals === 1 ? 'its' : 'their'} tasks, notes and files, under Settings, Data, and then ${deals === 1 ? 'is' : 'are'} in the first stage of another pipeline. What is also about a person or company stays with them.`, action: 'Delete all', destructive: true })) run.mutate(undefined) }
  return (
    <>
      <DialogHeader><DialogTitle>Delete the {stage ? 'stage' : 'pipeline'} "{name}"?</DialogTitle><DialogDescription>{deals ? `${count} ${deals === 1 ? 'is' : 'are'} in it, counting closed ones. Where should ${deals === 1 ? 'it' : 'they'} go?` : 'It has no opportunities. This cannot be undone.'}</DialogDescription></DialogHeader>
      {deals > 0 && (
        <Select value={to} onValueChange={setTo}>
          <SelectTrigger aria-label="Move opportunities to" className="w-full"><SelectValue placeholder="Choose a stage" /></SelectTrigger>
          <SelectContent>{places.map(p => <SelectGroup key={p.id}><SelectLabel>{p.name}</SelectLabel>{p.stages.map(s => <SelectItem key={s.id} value={s.id}><span className="size-2 rounded-full" style={{ background: s.color }} />{s.name}</SelectItem>)}</SelectGroup>)}</SelectContent>
        </Select>
      )}
      <DialogFooter>
        {!stage && deals > 0 && <Button variant="ghost" className="text-destructive hover:text-destructive sm:mr-auto" disabled={run.isPending} onClick={() => void deleteAll()}>Delete {deals === 1 ? 'it' : 'them'} too</Button>}
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button variant={deals ? 'default' : 'destructive'} disabled={run.isPending || (deals > 0 && !to)} onClick={() => run.mutate(deals ? to : undefined)}>{deals ? 'Move and delete' : 'Delete'}</Button>
      </DialogFooter>
    </>
  )
}
