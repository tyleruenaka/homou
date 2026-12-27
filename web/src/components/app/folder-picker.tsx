import { Check, FolderClosed, FolderOutput, FolderPlus } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export function FolderPicker({ names, value, onPick, none, open, onOpenChange, children }: { names: string[]; value: string | null; onPick: (name: string | null) => void; none?: string; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  const [own, setOwn] = useState(false)
  const [search, setSearch] = useState('')
  const setOpen = (o: boolean) => { setOwn(o); onOpenChange?.(o); if (!o) setSearch('') }
  const pick = (name: string | null) => { if (name !== value) onPick(name); setOpen(false) }
  const typed = search.trim().slice(0, 80)
  return (
    <Popover open={open ?? own} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-60 p-0" align="start" collisionPadding={8} onClick={e => e.stopPropagation()}>
        <Command>
          <CommandInput placeholder="Find or name a folder" value={search} onValueChange={setSearch} />
          <CommandList><CommandGroup>
            {none && value !== null && <CommandItem value={none} onSelect={() => pick(null)}><FolderOutput />{none}</CommandItem>}
            {names.map(n => <CommandItem key={n} value={n} onSelect={() => pick(n)}><FolderClosed /><span className="truncate">{n}</span>{n === value && <Check className="ml-auto" />}</CommandItem>)}
            {typed && !names.some(n => n.toLowerCase() === typed.toLowerCase()) && <CommandItem value={`new ${typed}`} onSelect={() => pick(typed)}><FolderPlus />New folder "{typed}"</CommandItem>}
          </CommandGroup></CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
