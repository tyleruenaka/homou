import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { fold, hasWords } from '@shared/words'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { Swatches } from './swatches'

export type MultiOption = { value: string; label: string; /** A second, smaller line. */ hint?: string; /** A dot in this color. */ color?: string; recolor?: boolean; /** A picture or an icon. */ mark?: ReactNode; /** The heading it stands under. */ group?: string }
type Props = Omit<ComponentProps<typeof Button>, 'value' | 'onChange'> & {
  options: MultiOption[]; value: string[]; onChange: (value: string[]) => void; placeholder?: string
  /** One entry at the top for everything. `value` is what that means here: every one of them, or none at all. */
  all?: { label: string; value: string[] }
  /** The last one cannot be taken out. */
  keepOne?: boolean
  /** What was typed and is not there can be made. */
  onCreate?: (name: string) => void
  onColor?: (value: string, color: string) => void
}
const and = new Intl.ListFormat('en')
/** How to say what is chosen, from the most names to the fewest. One long name loses whole words. */
export function waysToSay(names: string[]) {
  const n = names.length, words = names[0]?.split(' ') ?? []
  return n > 1 ? [...[3, 2, 1].filter(k => k <= n).map(k => and.format([...names.slice(0, k), ...(n > k ? [`${n - k} more`] : [])])), `${n} chosen`] : words.map((_, i) => (i ? `${words.slice(0, -i).join(' ')}…` : names[0]))
}

/** Several from a list, in one field that says which. It stays open while you tick. */
export function MultiSelect({ options, value, onChange, placeholder = 'Choose', all, keepOne, onCreate, onColor, className, ...field }: Props) {
  const [open, setOpen] = useState(false), search = options.length > 8 || !!onCreate, [typed, setTyped] = useState(''), fresh = typed.trim()
  const chosen = options.filter(o => value.includes(o.value)).map(o => o.label), everything = !!all && all.value.length === value.length && all.value.every(v => value.includes(v))
  const item = (o: MultiOption, on: boolean, next: string[]) => (
    <CommandItem key={o.value} value={o.value} keywords={[o.label, o.hint ?? '']} aria-checked={on} disabled={keepOne && !next.length} onSelect={() => { if (next.length || value.length) onChange(next) }}>
      <Check className={cn('text-foreground', !on && 'opacity-0')} />{o.color && o.recolor && onColor ? <ColorDot name={o.label} color={o.color} onChange={color => onColor(o.value, color)} /> : o.color ? <span className="size-2.5 shrink-0 rounded-full" style={{ background: o.color }} /> : o.mark}
      <span className="min-w-0 flex-1 wrap-anywhere">{o.label}{o.hint && <span className="block text-xs text-pretty text-muted-foreground">{o.hint}</span>}</span>
    </CommandItem>
  )
  // Modal like a select: the click that closes it does nothing else.
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); setTyped('') }} modal>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" title={everything ? undefined : chosen.join(', ') || undefined} onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }} {...field} className={cn('w-full justify-between font-normal', !everything && !chosen.length && 'text-muted-foreground', className)}>
          <Fit ways={waysToSay(everything ? [all.label] : chosen.length ? chosen : [placeholder])} /><ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      {/* Without a search box the list itself takes the keys. */}
      <PopoverContent align="start" collisionPadding={8} className="flex max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) min-w-56 flex-col p-0" onOpenAutoFocus={e => { if (!search) { e.preventDefault(); (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[cmdk-root]')?.focus() } }}>
        <Command className="min-h-0 outline-none" filter={(_, words, names) => Number(hasWords(names!.join(' '), words))} onKeyDown={e => { if (e.key === ' ' && !search) { e.preventDefault(); e.currentTarget.querySelector<HTMLElement>('[cmdk-item][data-selected=true]')?.click() } }}>
          {search && <CommandInput placeholder={onCreate ? 'Find or add' : 'Search'} value={typed} onValueChange={setTyped} />}
          <CommandList aria-multiselectable className="min-h-0"><CommandEmpty>Nothing found</CommandEmpty>
            {all && <><CommandGroup>{item({ value: '__all', label: all.label }, everything, everything ? [] : all.value)}</CommandGroup><CommandSeparator /></>}
            {[...Map.groupBy(options, o => o.group)].map(([name, list]) => <CommandGroup key={name ?? ''} heading={name}>{list.map(o => { const on = value.includes(o.value); return item(o, on, on ? value.filter(v => v !== o.value) : [...value, o.value]) })}</CommandGroup>)}
            {/* The list only looks at the words of an entry again when its value is another one. */
            onCreate && fresh && !options.some(o => fold(o.label) === fold(fresh)) && <CommandGroup><CommandItem value={`__new ${fresh}`} keywords={[fresh]} onSelect={() => { onCreate(fresh); setTyped('') }}><Plus />Create "{fresh}"</CommandItem></CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
function ColorDot({ name, color, onChange }: { name: string; color: string; onChange: (color: string) => void }) {
  const [open, setOpen] = useState(false), stay = (e: SyntheticEvent) => e.stopPropagation()
  const keys = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); else if (e.key.startsWith('Arrow')) { const list = e.currentTarget.closest<HTMLElement>('[cmdk-root]')!; (list.querySelector<HTMLElement>('[cmdk-input]') ?? list).focus() } }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" aria-label={`Color of ${name}`} title="Change color" onClick={stay} onKeyDown={keys} className="-m-1.75 grid size-6 shrink-0 place-items-center rounded-md outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-foreground/10"><span className="size-2.5 rounded-full" style={{ background: color }} /></button></PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="w-45 p-3" aria-label={`Color of ${name}`} onClick={stay} onPointerMove={stay} onKeyDown={stay}><Swatches value={color} onChange={c => { setOpen(false); if (c !== color) onChange(c) }} /></PopoverContent>
    </Popover>
  )
}
/** The first of these that has room, so a name is never cut in half. */
export function Fit({ ways }: { ways: string[] }) {
  const box = useRef<HTMLSpanElement>(null), [at, setAt] = useState(0)
  useLayoutEffect(() => {
    const el = box.current!, rulers = [...el.querySelectorAll<HTMLElement>('[data-way]')]
    const look = () => { const i = rulers.findIndex(r => r.offsetWidth < el.clientWidth); setAt(i < 0 ? rulers.length - 1 : i) }
    look()
    const watch = new ResizeObserver(look)
    for (const x of [el, ...rulers]) watch.observe(x)
    return () => watch.disconnect()
  }, [ways.join('\n')])
  return (
    <span ref={box} className="relative min-w-0 flex-1 overflow-hidden text-left">
      <span className="block truncate">{ways[Math.min(at, ways.length - 1)]}</span>
      {/* Only there to be measured, and no text to anybody who reads or copies the page. */}
      {ways.map(w => <span key={w} data-way={w} className="invisible absolute top-0 left-0 whitespace-nowrap before:content-[attr(data-way)]" />)}
    </span>
  )
}
