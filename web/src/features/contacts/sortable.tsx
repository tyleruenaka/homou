import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { arrayMove, horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Letting go of a dragged link counts as a click on it. The sorting hides that from the router, so the browser would load the page anew. */
const stay = (e: Event) => e.preventDefault()
const holdClicks = () => window.addEventListener('click', stay, true), allowClicks = () => { setTimeout(() => window.removeEventListener('click', stay, true)) }
/** Drag to reorder. `onReorder` gets the ids in their new order. */
export function SortableList({ ids, onReorder, horizontal, children }: { ids: string[]; onReorder: (ids: string[], moved: string, over: string) => void; horizontal?: boolean; children: ReactNode }) {
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), keyboard = useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  // Tabs open with Enter, so they are only dragged with the mouse. Their menu can move them too.
  const sensors = useSensors(pointer, horizontal ? null : keyboard)
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={holdClicks} onDragCancel={allowClicks} onDragEnd={({ active, over }) => { allowClicks(); if (over && active.id !== over.id) onReorder(arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))), String(active.id), String(over.id)) }}>
      <SortableContext items={ids} strategy={horizontal ? horizontalListSortingStrategy : verticalListSortingStrategy}>{children}</SortableContext>
    </DndContext>
  )
}
/** A row with a drag handle on the left. */
export function SortableRow({ id, label, className, children }: { id: string; label: string; className?: string; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn('flex items-center', isDragging && 'relative z-10 rounded-md bg-accent', className)}>
      <button type="button" aria-label={`Move ${label}`} className="shrink-0 cursor-grab touch-none rounded p-1 text-muted-foreground/60 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" {...attributes} {...listeners}><GripVertical className="size-3.5" /></button>
      {children}
    </div>
  )
}
