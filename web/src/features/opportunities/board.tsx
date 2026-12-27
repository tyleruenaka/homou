import { DndContext, DragOverlay, KeyboardCode, KeyboardSensor, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type Announcements, type CollisionDetection, type DragEndEvent, type DragMoveEvent, type DragStartEvent, type KeyboardCoordinateGetter } from '@dnd-kit/core'
import { CircleCheck, CircleSlash, CircleX, FolderOpen, Plus } from 'lucide-react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { OpportunityView, TaskView } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { QuickAddDeal } from './add-deal'
import { DealCard, type CardContext } from './deal-card'
import { PersonAvatar } from '@/components/app/person'
import { openAssign, useGive } from '@/features/records/assign'
import { moveDeal, pickStatus, statusOf, useMoney, type StageView, type Status } from './deals'

const GAP = 8, STEP = 50
const places = new Map<string, { at: number; drawn?: number }>()
/** Where the dragged card would land. `index` counts the cards of that column without the dragged one. */
type Spot = { stageId: string; index: number; top: number }
type Drag = { deal: OpportunityView; from: number; height: number; width: number; keyboard: boolean }
/** The column for what nobody has, when the columns are teammates. */
export const NOBODY = 'nobody'
type Props = {
  place: string
  /** The columns. With `people` each of them is a teammate, with their id. */
  stages: StageView[]
  /** The columns are teammates, and a card that is dragged goes to somebody else. Its stage is in here, by id. */
  people?: Map<string, StageView>
  deals: OpportunityView[]
  tasks: Map<string, TaskView>
  ctx: Omit<CardContext, 'stage'>
  /** False while another sort is on: then a card only changes stage, since its place is decided by the sort. */
  manual: boolean
  adding: string | null
  setAdding: (stageId: string | null) => void
  /** A new card may not fit the search and filters that are on. */
  onAdded: (deal: OpportunityView) => void
  addFor?: string
  onOpen: (id: string) => void
  /** The one that is open in the sheet. */
  openId: string | null
}

export function Board({ place: list, stages, people, deals, tasks, ctx, manual, adding, setAdding, onAdded, addFor, onOpen, openId }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const give = useGive(), columnOf = (o: OpportunityView) => (people ? o.assignedId ?? NOBODY : o.stageId)
  const lists = useRef(new Map<string, HTMLElement>())
  const across = useRef<HTMLDivElement>(null), pipelineId = stages[0]?.pipelineId
  useLayoutEffect(() => { across.current!.scrollLeft = places.get(pipelineId)?.at ?? 0 }, [pipelineId])
  const columns = useMemo(() => { const by = Map.groupBy(deals, o => (people ? o.assignedId ?? NOBODY : o.stageId)); return new Map(stages.map(s => [s.id, by.get(s.id) ?? []])) }, [stages, deals, people])
  // The sensors keep the first functions they are given, so the latest values are read through a ref.
  const live = useRef({ drag, spot, columns, stages, manual })
  live.current = { drag, spot, columns, stages, manual }
  const place = (next: Spot | null) => {
    const now = live.current.spot
    if (now?.stageId === next?.stageId && now?.index === next?.index) return
    live.current.spot = next
    setSpot(next)
  }

  /** Card positions in a column as they would be without the dragged card. offsetTop ignores the sliding animation, so this never chases itself. */
  const measure = (stageId: string) => {
    const { drag } = live.current
    let lift = 0
    const rows: { top: number; height: number }[] = []
    for (const el of lists.current.get(stageId)?.children ?? []) {
      if (!(el instanceof HTMLElement) || !el.dataset.deal) continue
      if (el.dataset.deal === drag?.deal.id) lift = el.offsetHeight + GAP
      else rows.push({ top: el.offsetTop - lift, height: el.offsetHeight })
    }
    const topOf = (index: number) => (index === 0 ? 0 : rows[index - 1].top + rows[index - 1].height + GAP)
    return { rows, topOf }
  }

  const coordinates: KeyboardCoordinateGetter = event => {
    const { drag, spot, stages, manual } = live.current
    const step = { [KeyboardCode.Left]: [-1, 0], [KeyboardCode.Right]: [1, 0], [KeyboardCode.Up]: [0, -1], [KeyboardCode.Down]: [0, 1] }[event.code]
    if (!step || !drag || !spot) return
    event.preventDefault()
    const column = stages[Math.min(stages.length - 1, Math.max(0, stages.findIndex(s => s.id === spot.stageId) + step[0]))]
    const { rows, topOf } = measure(column.id)
    const index = manual ? Math.min(rows.length, Math.max(0, spot.index + step[1])) : 0
    place({ stageId: column.id, index, top: topOf(index) })
    const list = lists.current.get(column.id)!
    const scroller = list.parentElement!
    scroller.scrollTop = Math.max(0, topOf(index) - scroller.clientHeight / 2)
    scroller.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    const box = list.getBoundingClientRect()
    return { x: box.left, y: box.top + topOf(index) }
  }
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: coordinates, keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] } }),
  )

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const deal = active.data.current!.deal as OpportunityView
    const from = columns.get(columnOf(deal))!.findIndex(o => o.id === deal.id)
    const el = [...lists.current.get(columnOf(deal))!.children].find(c => (c as HTMLElement).dataset.deal === deal.id) as HTMLElement
    const next: Drag = { deal, from, height: el.offsetHeight, width: el.offsetWidth, keyboard: activatorEvent instanceof KeyboardEvent }
    live.current.drag = next
    setDrag(next)
    place({ stageId: columnOf(deal), index: from, top: el.offsetTop })
  }
  const onDragMove = ({ active, over }: DragMoveEvent) => {
    const { drag, manual } = live.current
    if (!drag || drag.keyboard) return
    const stageId = over?.data.current?.stageId as string | undefined
    const box = active.rect.current.translated
    if (!stageId || !box) return place(null)
    if (!manual) return place({ stageId, index: 0, top: 0 })
    const { rows, topOf } = measure(stageId)
    const y = box.top + box.height / 2 - lists.current.get(stageId)!.getBoundingClientRect().top
    // The place nearest to the card in hand: halfway between two places is where it switches.
    const index = rows.filter(r => r.top + (box.height + r.height + GAP) / 2 < y).length
    place({ stageId, index, top: topOf(index) })
  }
  const finish = () => { setDrag(null); setSpot(null); live.current.spot = null }
  const onDragEnd = ({ over }: DragEndEvent) => {
    const { drag, spot } = live.current
    finish()
    if (!drag) return
    const status = over?.data.current?.status as Status | undefined
    if (status && !drag.keyboard) return pickStatus(drag.deal, status)
    if (!spot) return
    const stage = stages.find(s => s.id === spot.stageId)!
    if (people) { if (stage.id !== columnOf(drag.deal)) void give({ what: 'opportunities', ids: [drag.deal.id], name: drag.deal.name, about: drag.deal.contactName }, stage.id === NOBODY ? { kind: 'nobody' } : { kind: 'member', id: stage.id }); return }
    if (!manual) { if (stage.id !== drag.deal.stageId) moveDeal(drag.deal, stage); return }
    if (stage.id === drag.deal.stageId && spot.index === drag.from) return
    const others = columns.get(stage.id)!.filter(o => o.id !== drag.deal.id)
    const above = others[spot.index - 1]?.position, below = others[spot.index]?.position
    moveDeal(drag.deal, stage, above === undefined ? (below ?? 1) - 1 : below === undefined ? above + 1 : (above + below) / 2)
  }

  const say = (text: (s: { deal: string; stage: string; at: number; of: number }) => string) => () => {
    const { drag, spot, columns, stages } = live.current
    if (!drag || !spot) return undefined
    return text({ deal: drag.deal.name, stage: stages.find(s => s.id === spot.stageId)!.name, at: spot.index + 1, of: columns.get(spot.stageId)!.length + (spot.stageId === columnOf(drag.deal) ? 0 : 1) })
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${(active.data.current?.deal as OpportunityView).name}. Use the arrow keys to move it, Space to drop, Escape to cancel.`,
    onDragMove: say(s => `${s.stage}, place ${s.at} of ${s.of}`), onDragOver: () => undefined,
    onDragEnd: ({ active }) => `Dropped ${(active.data.current?.deal as OpportunityView).name}.`, onDragCancel: () => 'Cancelled. The card is back where it was.',
  }
  // The same one every time, or every column would be drawn again with each letter.
  const added = useRef(onAdded), tellAdded = useCallback((deal: OpportunityView) => added.current(deal), [])
  added.current = onAdded
  const setList = useCallback((stageId: string, el: HTMLElement | null) => { if (el) lists.current.set(stageId, el); else lists.current.delete(stageId) }, [])

  return (
    <DndContext sensors={sensors} collisionDetection={detect} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={finish}
      accessibility={{ announcements, screenReaderInstructions: { draggable: 'Press Enter to open. Press Space to pick up the card, then use the arrow keys to move it.' } }}>
      <div className="relative h-full">
        <div ref={across} onScroll={e => places.set(pipelineId, { at: e.currentTarget.scrollLeft })} className="flex h-full snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overflow-y-hidden px-4 pt-3 md:snap-none">
          {stages.map(stage => (
            <Column key={stage.id} place={`${list} ${stage.id}`} stage={stage} people={people} deals={columns.get(stage.id)!} tasks={tasks} ctx={ctx} manual={manual} adding={adding === stage.id} setAdding={setAdding} onAdded={tellAdded} addFor={addFor} onOpen={onOpen} openId={openId && columns.get(stage.id)!.some(o => o.id === openId) ? openId : null} setList={setList} dragging={!!drag}
              from={drag && columnOf(drag.deal) === stage.id ? drag.from : -1} height={drag && (columnOf(drag.deal) === stage.id || spot?.stageId === stage.id) ? drag.height : 0}
              drop={spot?.stageId === stage.id ? spot.index : -1} dropTop={spot?.stageId === stage.id ? spot.top : 0} />
          ))}
          <div className="w-1 shrink-0" />
        </div>
        {drag && !drag.keyboard && <DropStrip current={drag.deal.status} />}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}>
        {drag && <div style={{ width: drag.width }}><DealCard deal={drag.deal} task={tasks.get(drag.deal.id)} ctx={{ ...ctx, stageOf: people, stage: stages.find(s => s.id === columnOf(drag.deal))! }} className="cursor-grabbing shadow-lg ring-1 ring-brand/40" /></div>}
      </DragOverlay>
    </DndContext>
  )
}

/** The strip wins when the pointer is on it. Anywhere else the nearest column takes the card, so there is no dead space between columns. */
const detect: CollisionDetection = ({ droppableContainers, droppableRects, pointerCoordinates, collisionRect }) => {
  const x = pointerCoordinates?.x ?? collisionRect.left + collisionRect.width / 2, y = pointerCoordinates?.y ?? collisionRect.top
  let best: { id: string | number; distance: number } | null = null
  for (const c of droppableContainers) {
    const r = droppableRects.get(c.id)
    if (!r) continue
    if (c.data.current?.status) { if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return [{ id: c.id }]; continue }
    const distance = Math.max(r.left - x, x - r.right, 0)
    if (!best || distance < best.distance) best = { id: c.id, distance }
  }
  return best ? [{ id: best.id }] : []
}

type ColumnProps = { place: string; stage: StageView; people?: Map<string, StageView>; deals: OpportunityView[]; tasks: Map<string, TaskView>; ctx: Omit<CardContext, 'stage'>; manual: boolean; adding: boolean; setAdding: Props['setAdding']; onAdded: Props['onAdded']; addFor?: string; onOpen: Props['onOpen']; openId: string | null; setList: (stageId: string, el: HTMLElement | null) => void; dragging: boolean; from: number; height: number; drop: number; dropTop: number }
const Column = memo(function Column({ place, stage, people, deals, tasks, ctx, manual, adding, setAdding, onAdded, addFor, onOpen, openId, setList, dragging, from, height, drop, dropTop }: ColumnProps) {
  const { setNodeRef } = useDroppable({ id: `stage:${stage.id}`, data: useMemo(() => ({ stageId: stage.id }), [stage.id]) })
  const money = useMoney()
  const cardCtx = useMemo(() => ({ ...ctx, stage, stageOf: people }), [ctx, stage, people])
  const total = deals.reduce((n, o) => n + o.valueCents, 0)
  const lifted = height + GAP
  // A column can hold hundreds of cards. The ones further down are drawn when you scroll near them.
  const [drawn, setDrawn] = useState(places.get(place)?.drawn ?? STEP), more = deals.length > drawn, end = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null)
  const openAt = openId ? deals.findIndex(o => o.id === openId) : -1
  if (openAt >= drawn) setDrawn(openAt + STEP)
  useEffect(() => {
    if (!more) return
    const watch = new IntersectionObserver(([e]) => { if (e.isIntersecting) setDrawn(n => n + STEP) }, { root: scroller.current, rootMargin: '0px 0px 1200px' })
    watch.observe(end.current!)
    return () => watch.disconnect()
  }, [more, drawn])
  useLayoutEffect(() => { scroller.current!.scrollTop = adding ? 0 : places.get(place)?.at ?? 0 }, [place])
  // Going on to the next one in the sheet, or adding one, keeps its card in sight.
  useEffect(() => { if (openId) scroller.current?.querySelector(`[data-deal="${openId}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [openId])
  // The drop target is inside the scrolling part, because that is how the board knows which column to scroll while a card is held near its edge.
  const listRef = useCallback((el: HTMLElement | null) => { setNodeRef(el); setList(stage.id, el) }, [setNodeRef, setList, stage.id])
  return (
    <section aria-label={stage.name} className="flex h-full w-[82vw] shrink-0 snap-start flex-col sm:w-68 sm:grow">
      <header className="group/head flex h-9 shrink-0 items-center gap-2 px-1">
        {people ? <PersonAvatar id={stage.id === NOBODY ? null : stage.id} /> : <span className="size-2 shrink-0 rounded-full" style={{ background: stage.color }} />}
        <h2 className="truncate text-[13px] font-medium" title={stage.name}>{stage.name}</h2>
        <span className="text-[13px] text-muted-foreground tabular-nums">{deals.length}</span>
        <Tooltip>
          <TooltipTrigger asChild><span className="ml-auto text-[13px] text-muted-foreground tabular-nums">{total > 0 && money.short(total)}</span></TooltipTrigger>
          <TooltipContent>{people ? money.full(total) : `${money.full(Math.round(total * stage.probability / 100))} likely, at a ${stage.probability}% chance to win`}</TooltipContent>
        </Tooltip>
        <Button variant="ghost" size="icon-xs" aria-label={`Add to ${stage.name}`} className="text-muted-foreground" onClick={() => setAdding(adding ? null : stage.id)}><Plus className="size-4" /></Button>
      </header>
      <div ref={scroller} onScroll={e => places.set(place, { at: e.currentTarget.scrollTop, drawn })} className={cn('min-h-0 flex-1 overflow-y-auto overscroll-y-contain rounded-t-lg bg-muted/50 p-2 transition-colors dark:bg-muted/30', dragging && 'pb-24', drop >= 0 && !manual && 'bg-brand-soft dark:bg-brand-soft')}>
        {adding && <QuickAddDeal {...(people ? { stageId: [...people.keys()][0], assignedId: stage.id === NOBODY ? null : stage.id } : { stageId: stage.id, assignedId: addFor })} onAdded={onAdded} onClose={() => setAdding(null)} />}
        <div ref={listRef} className="relative space-y-2" style={{ paddingBottom: drop >= 0 && from < 0 && manual ? lifted : undefined }}>
          {manual && drop >= 0 && <div className="pointer-events-none absolute inset-x-0 top-0 rounded-lg border border-dashed border-brand/50 bg-brand-soft transition-transform duration-150" style={{ height, transform: `translateY(${dropTop}px)` }} />}
          {deals.slice(0, drawn).map((deal, i) => {
            const rank = from >= 0 && i > from ? i - 1 : i
            const shift = manual && height ? (from >= 0 && i > from ? -lifted : 0) + (drop >= 0 && rank >= drop ? lifted : 0) : 0
            return <Slot key={deal.id} deal={deal} task={tasks.get(deal.id)} ctx={cardCtx} shift={shift} sliding={height > 0} lifted={i === from} faded={!manual} open={deal.id === openId} onOpen={onOpen} />
          })}
          {more && <div ref={end} aria-hidden className="[overflow-anchor:none]" style={{ height: Math.min(deals.length - drawn, 200) * 96 }} />}
        </div>
        {!deals.length && !adding && drop < 0 && <button type="button" onClick={() => setAdding(stage.id)} className="w-full rounded-lg py-6 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">Drop a card here or add one</button>}
      </div>
    </section>
  )
})

type SlotProps = { deal: OpportunityView; task?: TaskView; ctx: CardContext; shift: number; sliding: boolean; lifted: boolean; faded: boolean; open: boolean; onOpen: Props['onOpen'] }
const Slot = memo(function Slot({ deal, task, ctx, shift, sliding, lifted, faded, open, onOpen }: SlotProps) {
  const { setNodeRef, setActivatorNodeRef, listeners, attributes } = useDraggable({ id: deal.id, data: useMemo(() => ({ deal }), [deal]) })
  const ref = useCallback((el: HTMLElement | null) => { setNodeRef(el); setActivatorNodeRef(el) }, [setNodeRef, setActivatorNodeRef])
  const card = useMemo(() => <DealCard deal={deal} task={task} ctx={ctx} className={cn('transition-colors group-hover/card:border-foreground/20', open && 'border-brand/60 bg-brand-soft group-hover/card:border-brand/60')} />, [deal, task, ctx, open])
  return (
    <div ref={ref} {...attributes} {...listeners} data-deal={deal.id} aria-label={`${deal.name}, ${deal.stageName}`} onClick={() => onOpen(deal.id)}
      onKeyDown={e => { listeners?.onKeyDown?.(e); if (e.key === 'a' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); openAssign(`card:${deal.id}`) } if (e.key === 'Enter' && !e.defaultPrevented && !sliding) onOpen(deal.id) }}
      className={cn('group/card cursor-pointer touch-manipulation rounded-lg outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50', sliding && 'transition-transform duration-150 ease-out', lifted && (faded ? 'opacity-40' : 'opacity-0'))}
      style={shift ? { transform: `translateY(${shift}px)` } : undefined}>
      {card}
    </div>
  )
})

const STRIP_ICONS = { open: FolderOpen, won: CircleCheck, lost: CircleX, abandoned: CircleSlash }
const STRIP_TONES = { open: 'border-brand text-brand', won: 'border-success text-success', lost: 'border-destructive text-destructive', abandoned: 'border-foreground text-foreground' }
function DropStrip({ current }: { current: Status }) {
  return (
    <div className="absolute inset-x-4 bottom-4 z-10 mx-auto grid max-w-2xl animate-in auto-cols-fr grid-flow-col gap-2 rounded-xl border bg-popover/95 p-2 shadow-lg duration-150 fade-in-0" role="group" aria-label="Drop here to close">
      {(['won', 'lost', 'abandoned', 'open'] as Status[]).filter(s => s !== current).map(s => <StripTarget key={s} status={s} />)}
    </div>
  )
}
function StripTarget({ status }: { status: Status }) {
  const { setNodeRef, isOver } = useDroppable({ id: `status:${status}`, data: { status } })
  const Icon = STRIP_ICONS[status]
  return <div ref={setNodeRef} className={cn('flex h-14 items-center justify-center gap-2 rounded-lg border border-dashed text-[13px] font-medium text-muted-foreground transition-colors', isOver && `border-solid bg-muted ${STRIP_TONES[status]}`)}><Icon className="size-4" />{status === 'open' ? 'Reopen' : statusOf(status).label}</div>
}
