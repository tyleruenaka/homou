import { useDraggable } from '@dnd-kit/core'
import { defaultFilter } from 'cmdk'
import { useState, type ReactNode } from 'react'
import type { FieldType } from '@shared/forms'
import { hasWords } from '@shared/words'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { GROUPS, type Kind } from './content'

export function AddList({ onAdd }: { onAdd: (type: FieldType) => void }) {
  return (
    <div className="space-y-4 p-3">
      {GROUPS.map(g => (
        <section key={g.name} aria-label={g.name}>
          <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{g.name}</h3>
          <div className="space-y-px">{g.kinds.map(k => <Item key={k.type} kind={k} onAdd={onAdd} />)}</div>
        </section>
      ))}
    </div>
  )
}
function Item({ kind: { type, name, icon: Icon }, onAdd }: { kind: Kind; onAdd: (type: FieldType) => void }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `new:${type}` })
  return <button ref={setNodeRef} type="button" title={`Add "${name}"`} {...listeners} onClick={() => onAdd(type)} className={cn('flex h-8 w-full touch-manipulation items-center gap-2.5 rounded-md px-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring', isDragging && 'opacity-50')}><Icon className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{name}</span></button>
}

export function AddMenu({ onAdd, children, align = 'center', onOpenChange }: { onAdd: (type: FieldType) => void; children: ReactNode; align?: 'center' | 'start'; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false), change = (o: boolean) => { setOpen(o); onOpenChange?.(o) }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-64 p-0" onClick={e => e.stopPropagation()} onCloseAutoFocus={e => e.preventDefault()}>
        <Command filter={(value, typed, more) => (hasWords([value, ...(more ?? [])].join(' '), typed) ? defaultFilter(value, typed, more) : 0)}>
          <CommandInput placeholder="What should it ask?" />
          <CommandList className="max-h-80"><CommandEmpty>Nothing like that</CommandEmpty>
            {GROUPS.map(g => <CommandGroup key={g.name} heading={g.name}>{g.kinds.map(k => <CommandItem key={k.type} value={k.name} keywords={k.also?.split(' ')} onSelect={() => { change(false); onAdd(k.type) }}><k.icon />{k.name}</CommandItem>)}</CommandGroup>)}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
