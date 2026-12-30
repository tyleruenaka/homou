import { Plus } from 'lucide-react'
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useCanvas, useEditor } from './context'
import { ItemBar, SectionBar } from './bars'
import { groupOf, GROUPS } from './names'
import { TextBar } from './text-bar'
import { isLogo, isPart, kindOf, NAMES, type Box, type Component } from './types'

const styleOf = (b: Box) => ({ left: b.left, top: b.top, width: b.width, height: b.height })
const labelOf = (c: Component) => { const kind = kindOf(c)!; return kind === 'item' && c.getEl()?.tagName === 'DETAILS' ? 'Question' : isLogo(c) ? 'Logo' : (kind === 'section' && GROUPS[groupOf(c.getAttributes()['data-section'])!]) || NAMES[kind] }
export { labelOf }

export function Overlay() {
  const { canvas, place, openPanel, setPlace } = useEditor(), state = useCanvas(canvas), [, moved] = useReducer((n: number) => n + 1, 0)
  useEffect(() => canvas.onShift(moved), [canvas])
  if (!state.ready) return null
  const { selected, hovered, editing, fresh, busy, drop } = state, area = canvas.frameBox(), chosen = selected && canvas.rectOf(selected), rim = chosen && canvas.rectOn(selected.getEl()!), over = hovered && hovered !== selected ? canvas.rectOn(hovered.getEl()!) : null
  const marked = place !== null ? canvas.places().find(p => p.at === place) ?? null : null, line = state.place ?? marked, glow = fresh && canvas.rectOf(fresh), target = drop && canvas.rectOf(drop), empty = !canvas.sections().length
  const add = (at: number) => { setPlace(at); openPanel('add'); canvas.setPlace(null) }
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-overlay>
      <div className="absolute overflow-hidden" style={styleOf(area)}>
        <div className="absolute" style={{ left: -area.left, top: -area.top }}>
          <Missing on={selected} />
          {over && hovered && <div className="absolute border border-brand/70" style={styleOf(over)}><Tag at={over} area={area} quiet>{labelOf(hovered)}</Tag></div>}
          {rim && <div className={cn('absolute border-2 border-brand outline outline-white/60', editing && 'border-brand/50')} style={styleOf(rim)} />}
          {glow && <div className="absolute animate-out bg-brand/20 duration-1000 fill-mode-forwards fade-out-0" style={styleOf(glow)} />}
          {target && <div className="absolute grid place-items-center border-2 border-brand bg-brand/25" style={styleOf(target)}><span className="rounded-md bg-brand px-2 py-1 text-xs font-medium text-brand-foreground">Use this picture</span></div>}
          {busy.map(c => { const b = canvas.rectOf(c); return b && <div key={c.cid} role="status" className="absolute grid place-items-center bg-background/60" style={styleOf(b)}><span className="sticky rounded-md border bg-popover px-3 py-1.5 text-[13px] shadow-md"><span className="shimmer font-medium">AI is writing</span></span></div> })}
          {line && <Line box={canvas.lineAt(line.y)} waits={!state.place && !!marked} onAdd={() => add(line.at)} />}
        </div>
      </div>
      {empty && <div className="absolute grid place-items-center" style={styleOf(area)}><div className="pointer-events-auto flex flex-col items-center gap-3 rounded-lg border bg-popover px-6 py-5 text-popover-foreground shadow-md"><p className="font-medium">This page is empty</p><Button size="sm" variant="outline" onClick={() => add(0)}><Plus />Add your first section</Button></div></div>}
      {chosen && selected && !busy.includes(selected) && (
        <Floating key={selected.cid + (editing ? 'e' : '')} box={chosen} area={area} inside={isPart(kindOf(selected)) && chosen.height > 150}>
          {editing ? <TextBar /> : isPart(kindOf(selected)) ? <SectionBar on={selected} /> : <ItemBar on={selected} />}
        </Floating>
      )}
    </div>
  )
}
function Missing({ on }: { on: Component | null }) {
  const { canvas } = useEditor(), all = canvas.unfilled(), groupOf = (el: Element) => el.closest('[data-slot="items"]') ?? el.parentElement!, near = on?.getEl()
  return all.map(({ el }, i) => {
    const box = canvas.rectOn(el), group = groupOf(el), first = !i || groupOf(all[i - 1]!.el) !== group
    if (!box) return null
    return <div key={i} className="absolute rounded-xs border border-dashed border-warning" style={styleOf(box)}>{box.whole && first && !(near && group.contains(near)) && <span className={cn('absolute right-0 rounded-xs border border-warning/50 bg-popover px-1.5 text-[11px] leading-4.5 whitespace-nowrap text-popover-foreground', box.width > 260 && box.height < 60 ? 'top-1/2 -translate-y-1/2' : 'bottom-full mb-0.5')}>Not shown until filled in</span>}</div>
  })
}
function Tag({ at, area, quiet, children }: { at: Box; area: Box; quiet?: boolean; children: ReactNode }) {
  return <span className={cn('absolute left-0 h-5 rounded-xs bg-brand px-1.5 text-[11px] leading-5 font-medium whitespace-nowrap text-brand-foreground', at.top - area.top > 22 && quiet ? '-top-5' : 'top-0')}>{children}</span>
}
function Line({ box, waits, onAdd }: { box: Box; waits: boolean; onAdd: () => void }) {
  return (
    <div className="absolute h-0" style={{ left: box.left, top: box.top, width: box.width }}>
      <div className={cn('absolute inset-x-0 -top-px h-0.5 bg-brand', waits && 'animate-pulse')} />
      <button type="button" aria-label="Add a section here" title="Add a section here" onClick={onAdd} className="pointer-events-auto absolute top-0 left-1/2 grid size-8 -translate-1/2 place-items-center rounded-full bg-brand text-brand-foreground shadow-md outline-none hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-ring/50"><Plus className="size-4.5" /></button>
    </div>
  )
}
const HIGH = 40
function Floating({ box, area, inside, children }: { box: Box; area: Box; inside: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), [size, setSize] = useState({ width: 0, room: 0 })
  useLayoutEffect(() => { const width = ref.current!.offsetWidth, room = ref.current!.parentElement!.clientWidth; if (width !== size.width || room !== size.room) setSize({ width, room }) })
  const above = box.top - HIGH - 6, below = box.top + box.height + 6, first = area.top + 8, last = area.top + area.height - HIGH - 8
  const top = inside ? Math.max(first, Math.min(box.top + 10, last)) : above >= area.top + 2 ? Math.min(above, last) : below <= last ? Math.max(below, first) : first
  const left = Math.max(6, Math.min(Math.max(box.left, area.left) + (Math.min(box.left + box.width, area.left + area.width) - Math.max(box.left, area.left) - size.width) / 2, size.room - size.width - 6))
  return <div ref={ref} data-floating onMouseDown={e => e.stopPropagation()} style={{ top, left, visibility: size.width ? undefined : 'hidden' }} className="pointer-events-auto absolute flex items-center rounded-lg border bg-popover p-1 text-popover-foreground shadow-md">{children}</div>
}
