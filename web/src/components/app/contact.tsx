import { Check, ChevronsUpDown, Plus, UserRound, UserRoundPlus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useMutation } from '@tanstack/react-query'
import type { ContactView } from '@shared/types'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { api } from '@/lib/api'
import { initials, phoneText } from '@/lib/format'
import { useContact, useContactSearch } from '@/lib/queries'
import { cn } from '@/lib/utils'

const HUES = [260, 200, 165, 130, 70, 40, 15, 340, 310, 285]
export function ContactAvatar({ name, className }: { name: string; className?: string }) {
  const hue = HUES[[...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % HUES.length]
  return (
    <Avatar className={cn('size-8 shrink-0', className)}>
      <AvatarFallback className="text-[0.7em] font-medium" style={{ background: `oklch(0.6 0.12 ${hue} / 18%)`, color: `oklch(from var(--foreground) calc(l * 0.72 + 0.14) 0.13 ${hue})` }}>{initials(name)}</AvatarFallback>
    </Avatar>
  )
}
/** Use anywhere a contact's name appears, so it always opens their page. */
export function ContactLink({ id, name, className }: { id: string | null | undefined; name: string | null | undefined; className?: string }) {
  if (!id) return <span className={className}>{name}</span>
  return <Link to={`/contacts/${id}`} className={cn('truncate underline-offset-4 hover:underline', className)} onClick={e => e.stopPropagation()}>{name || 'Unnamed'}</Link>
}
/** What a name, email or phone number typed for someone new is saved as. */
export const newPerson = (typed: string) => (typed.includes('@') ? { email: typed } : /^[\d\s()+.-]{7,}$/.test(typed) ? { phone: typed } : { name: typed })
/** The search inside a contact picker. `start` is searched for from the beginning. `onClear` offers to have nobody. */
export function ContactSearch({ value, start = '', allowCreate = true, onPick, onType, onClear }: { value: string | null | undefined; start?: string; allowCreate?: boolean; onPick: (contact: ContactView) => void; onType?: (text: string) => void; onClear?: () => void }) {
  const [search, setSearch] = useState(start)
  const { data, isPlaceholderData, elsewhere } = useContactSearch(search, true), waiting = !data || isPlaceholderData
  const create = useMutation({ mutationFn: (typed: string) => api.post<ContactView>('/contacts', newPerson(typed)), onSuccess: onPick })
  const typed = search.trim(), add = () => { if (onType) onType(typed); else if (!create.isPending) create.mutate(typed) }
  // Results arrive after typing, so point Enter at the first one each time. An Enter that was quicker than they are picks it now.
  const [active, setActive] = useState(''), early = useRef(false)
  useEffect(() => {
    const first = data?.rows[0]
    setActive(first?.id ?? '__create')
    if (waiting || !early.current) return
    early.current = false
    if (first) onPick(first)
    else if (allowCreate && typed) add()
  }, [data, waiting])
  return (
    <Command shouldFilter={false} value={active} onValueChange={setActive} onKeyDown={e => { if (e.key === 'Enter' && waiting) { e.preventDefault(); early.current = true } }}>
      {/* The name it starts with is a guess, so what you type takes its place. */}
      <CommandInput autoFocus onFocus={e => { if (start && search === start) e.currentTarget.select() }} placeholder="Name, email or phone" value={search} onValueChange={text => { early.current = false; setSearch(text) }} />
      <CommandList>
        {data && <CommandEmpty>No one found</CommandEmpty>}
        <CommandGroup>
          {data?.rows.map(c => (
            <CommandItem key={c.id} value={c.id} onSelect={() => onPick(c)}>
              <ContactAvatar name={c.name} className="size-6" />
              <span className="min-w-0 flex-1"><span className="block truncate">{c.name}</span><span className="block truncate text-xs text-muted-foreground">{[elsewhere && 'Not in the selected project', c.type === 'cold' && 'Cold lead', c.companyName ?? c.email ?? phoneText(c.phone)].filter(Boolean).join(' · ')}</span></span>
              {c.id === value && <Check />}
            </CommandItem>
          ))}
          {allowCreate && typed && <CommandItem value="__create" onSelect={add}><Plus />Add "{typed}"</CommandItem>}
          {onClear && value && !typed && <CommandItem value="__none" onSelect={onClear}><X />No contact</CommandItem>}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
/** `typed` is someone who is not here yet, and `onType` gets that name. With it nobody is added until whatever this is part of is saved. */
export function ContactPicker({ value, onChange, placeholder = 'Choose a contact', className, allowCreate = true, typed, onType }: { value: string | null | undefined; onChange: (id: string | null, contact: ContactView | null) => void; placeholder?: string; className?: string; allowCreate?: boolean; typed?: string | null; onType?: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  const { data: current } = useContact(value)
  // Asked for ahead, so the list is there when it opens.
  useContactSearch('')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" className={cn('w-full justify-between font-normal', !current && !typed && 'text-muted-foreground', className)}>
          <span className="flex min-w-0 items-center gap-2">{!current && typed ? <><UserRoundPlus /><span className="truncate">{typed}</span></> : current ? <><ContactAvatar name={current.name} className="size-5" /><span className="truncate">{current.name}</span></> : <><UserRound /><span className="truncate">{placeholder}</span></>}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <ContactSearch value={value} allowCreate={allowCreate} onPick={c => { onChange(c.id, c); setOpen(false) }} onType={onType && (text => { onType(text); setOpen(false) })} />
      </PopoverContent>
    </Popover>
  )
}
