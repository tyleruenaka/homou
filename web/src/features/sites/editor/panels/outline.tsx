import { Eye, EyeOff, PanelBottom, PanelTop, Plus } from 'lucide-react'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { isHidden, setHidden } from '../classes'
import { useCanvas, useEditor } from '../context'
import { nameOf } from '../names'
import { classesOf, kindOf, type Component } from '../types'

export function OutlinePanel() {
  const { canvas, openPanel, setPlace, page } = useEditor(), isMobile = useIsMobile(), { selected } = useCanvas(canvas), all = canvas.sections().filter(c => kindOf(c)), top = selected && canvas.topOf(selected), header = canvas.part('header'), footer = canvas.part('footer')
  const reorder = (ids: string[], moved: string) => { const c = all.find(s => s.cid === moved)!, before = ids[ids.indexOf(moved) + 1], next = all.find(s => s.cid === before); canvas.moveTo(c, next ? next.index() : canvas.sections().length) }
  const toggle = (c: Component) => { const off = isHidden(classesOf(c), 'all'); canvas.setClasses(c, setHidden(classesOf(c), 'all', !off)) }
  const row = (c: Component, said?: string) => {
    const { name, title } = nameOf(c), off = isHidden(classesOf(c), 'all')
    return (
      <>
        <button type="button" onClick={() => { canvas.select(c, true); if (isMobile) openPanel(null) }} aria-current={c === top || undefined} className={cn('min-w-0 flex-1 rounded-sm px-1.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50', off && 'opacity-50')}><span className="block truncate text-[13px]">{name}</span><span className="block truncate text-xs text-muted-foreground">{said ?? (title || 'No title')}</span></button>
        {!said && <Button type="button" variant="ghost" size="icon-xs" aria-label={off ? `Show ${name}` : `Hide ${name}`} title={off ? 'Show it' : 'Hide it'} className={cn('text-muted-foreground', !off && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} onClick={() => toggle(c)}>{off ? <EyeOff /> : <Eye />}</Button>}
      </>
    )
  }
  const fixed = 'group flex items-center gap-1 rounded-md pr-1 pl-1.5 hover:bg-muted/60 has-aria-current:bg-accent'
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {header && <div className={fixed}><PanelTop className="size-3.5 shrink-0 text-muted-foreground" />{row(header, 'The same on all pages')}</div>}
      <SortableList ids={all.map(c => c.cid)} onReorder={reorder}>{all.map(c => <SortableRow key={c.cid} id={c.cid} label={nameOf(c).name} className="group rounded-md pr-1 hover:bg-muted/60 has-aria-current:bg-accent">{row(c)}</SortableRow>)}</SortableList>
      {footer && <div className={fixed}><PanelBottom className="size-3.5 shrink-0 text-muted-foreground" />{row(footer, 'The same on all pages')}</div>}
      {!all.length && <p className="px-2 py-4 text-[13px] text-muted-foreground">Nothing on {page.name} yet.</p>}
      <Button type="button" variant="ghost" size="sm" className="mt-2 text-muted-foreground" onClick={() => { setPlace(canvas.sections().length); openPanel('add') }}><Plus />Add a section</Button>
    </div>
  )
}
