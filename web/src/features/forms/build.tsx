import { DndContext, DragOverlay, pointerWithin, PointerSensor, closestCenter, useSensor, useSensors, type CollisionDetection, type DragMoveEvent, type Modifier } from '@dnd-kit/core'
import { Monitor, Palette, Plus, Redo2, Smartphone, Undo2 } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import type { FieldType } from '@shared/forms'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/hooks/use-mobile'
import { useWide } from '@/hooks/use-wide'
import { keys } from '@/lib/keys'
import { AddList, AddMenu } from './add-list'
import { Canvas } from './canvas'
import { fieldIn, insertField, isStill, kindOfField, moveField, nameOf, newField, spotAfter, spotOf, type Spot } from './content'
import { useBuild } from './context'
import type { Draft } from './draft'
import { Panel } from './panel'
import { TryIt } from './try-it'

const collide: CollisionDetection = args => { const hits = pointerWithin(args); return hits.length ? hits : closestCenter(args) }
const toCursor: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => { const { clientX, clientY } = (activatorEvent ?? {}) as PointerEvent; return draggingNodeRect && clientX !== undefined ? { ...transform, x: transform.x + clientX - draggingNodeRect.left + 10, y: transform.y + clientY - draggingNodeRect.top + 6 } : transform }
const typeOf = (id: string) => (id.startsWith('new:') ? id.slice(4) as FieldType : null)

function Steps({ draft }: { draft: Draft }) {
  return <><Button variant="ghost" size="icon-sm" aria-label="Undo" title={`Undo ${keys('⌘Z')}`} disabled={!draft.state.canUndo} onClick={draft.undo} className="text-muted-foreground"><Undo2 /></Button><Button variant="ghost" size="icon-sm" aria-label="Redo" title={`Redo ${keys('⇧⌘Z')}`} disabled={!draft.state.canRedo} onClick={draft.redo} className="text-muted-foreground"><Redo2 /></Button></>
}
export function BuildTools({ draft, trying, phone, setPhone }: { draft: Draft; trying: boolean; phone: boolean; setPhone: (phone: boolean) => void }) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 pr-2 pl-1 max-md:hidden">
      {!trying && <Steps draft={draft} />}
      <ToggleGroup type="single" variant="outline" size="sm" value={phone ? 'phone' : 'computer'} onValueChange={v => { if (v) setPhone(v === 'phone') }} aria-label="Show it as on" className="ml-1"><ToggleGroupItem value="computer" aria-label="Computer" title="As on a computer" className="h-7 px-2"><Monitor /></ToggleGroupItem><ToggleGroupItem value="phone" aria-label="Phone" title="As on a phone" className="h-7 px-2"><Smartphone /></ToggleGroupItem></ToggleGroup>
    </div>
  )
}

export function BuildTab({ draft, trying, phone }: { draft: Draft; trying: boolean; phone: boolean }) {
  const { form, content, edit, selected, select } = useBuild(), isMobile = useIsMobile(), box = useRef<HTMLDivElement>(null), wide = useWide(box, 1000), roomy = useWide(box, 760), [open, setOpen] = useState(false)
  const [fresh, setFresh] = useState<string | null>(null), [drag, setDrag] = useState<{ id: string; at: Spot | null } | null>(null), clear = useCallback(() => setFresh(null), []), openPanel = useCallback(() => setOpen(true), [])
  const add = (type: FieldType, at: Spot = spotAfter(content, selected)) => { const field = newField(type); edit(c => insertField(c, field, at)); select(field.id); setFresh(field.id); requestAnimationFrame(() => document.querySelector(`[data-block="${field.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })) }
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const spotFor = ({ over, activatorEvent, delta }: Pick<DragMoveEvent, 'over' | 'activatorEvent' | 'delta'>): Spot | null => {
    if (!over) return null
    const id = String(over.id)
    if (id.startsWith('step:')) { const step = content.steps.find(s => s.id === id.slice(5)); return step ? { step: step.id, index: step.fields.length } : null }
    const at = spotOf(content, id), { clientX: x = 0, clientY: y = 0 } = activatorEvent as PointerEvent, half = !!fieldIn(content, id)?.half && !phone, later = half ? x + delta.x > over.rect.left + over.rect.width / 2 : y + delta.y > over.rect.top + over.rect.height / 2
    return at && { step: at.step, index: at.index + (later ? 1 : 0) }
  }
  const onMove = (e: DragMoveEvent) => { const at = spotFor(e); setDrag(old => (old && old.at?.step === at?.step && old.at?.index === at?.index ? old : { id: String(e.active.id), at })) }
  const drop = () => {
    if (drag?.at) {
      const type = typeOf(drag.id), from = type ? null : spotOf(content, drag.id), { step, index } = drag.at
      if (type) add(type, drag.at)
      else if (from) { const to = from.step === step && from.index < index ? index - 1 : index; if (from.step !== step || from.index !== to) edit(c => moveField(c, drag.id, { step, index: to })); select(drag.id) }
    }
    setDrag(null)
  }
  const type = drag && (typeOf(drag.id) ?? fieldIn(content, drag.id)?.type), kind = type && kindOfField(type), dragged = drag && fieldIn(content, drag.id)
  const close = () => { if (roomy) select(null); setOpen(false) }
  const side = <Panel onClose={close} sheet={!roomy} />
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      {!trying && !wide && (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <AddMenu align="start" onAdd={type => add(type)}><Button variant="outline" size="sm" className="h-7"><Plus />Add</Button></AddMenu>
          <span className="flex md:hidden"><Steps draft={draft} /></span>
          {!roomy && <Button variant="ghost" size="sm" className="ml-auto h-7 text-muted-foreground" onClick={() => { select(null); setOpen(true) }}><Palette />How it looks</Button>}
        </div>
      )}
      {trying ? <TryIt id={form.id} draft={draft} phone={phone && !isMobile} /> : (
        <DndContext sensors={sensors} collisionDetection={collide} onDragStart={e => setDrag({ id: String(e.active.id), at: null })} onDragMove={onMove} onDragOver={onMove} onDragEnd={drop} onDragCancel={() => setDrag(null)}>
          <div className="@container flex min-h-0 flex-1">
            {wide && <aside aria-label="What you can add" className="w-44 shrink-0 @min-[72rem]:w-52 overflow-y-auto border-r"><AddList onAdd={type => add(type)} /></aside>}
            <Canvas phone={phone} onAdd={add} drop={drag?.at ?? null} dragging={drag?.id ?? null} fresh={fresh} onFresh={clear} onSettings={roomy ? undefined : openPanel} />
            {roomy ? <aside aria-label="Settings" className="flex w-72 shrink-0 flex-col border-l bg-background @min-[72rem]:w-80">{side}</aside> : (
              <Sheet open={open} onOpenChange={o => { if (!o) close() }}><SheetContent side={isMobile ? 'bottom' : 'right'} className={isMobile ? 'max-h-[70dvh] gap-0 [&>button]:hidden' : 'w-88 gap-0 [&>button]:hidden'} onOpenAutoFocus={e => e.preventDefault()}><SheetTitle className="sr-only">Settings</SheetTitle><SheetDescription className="sr-only">Changes save by themselves.</SheetDescription>{side}</SheetContent></Sheet>
            )}
          </div>
          <DragOverlay dropAnimation={null} modifiers={[toCursor]}>{kind && <div className="flex w-fit max-w-64 items-center gap-2 rounded-md border bg-background px-3 py-2 text-[13px] shadow-md"><kind.icon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{dragged && !isStill(dragged.type) ? nameOf(dragged) : kind.name}</span></div>}</DragOverlay>
        </DndContext>
      )}
    </div>
  )
}
