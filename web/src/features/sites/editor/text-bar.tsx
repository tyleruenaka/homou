import { AlignCenter, AlignLeft, AlignRight, ALargeSmall, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bold, Check, Copy, Ellipsis, Italic, Link, Palette, Trash2, type LucideIcon } from 'lucide-react'
import { useEffect, useReducer, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { keys } from '@/lib/keys'
import { cn } from '@/lib/utils'
import { Act, Gap } from './act'
import { AskAi } from './ask-ai'
import { useActs } from './bars'
import { ALIGN, closest, INK, setValue, SIZE, valueOf, type Group } from './classes'
import { useCanvas, useEditor } from './context'
import { LinkFields } from './link-picker'
import { classesOf, isLogo, kindOf } from './types'

const ALIGNS: Record<string, LucideIcon> = { 'text-left': AlignLeft, 'text-center': AlignCenter, 'text-right': AlignRight }
export function TextBar() {
  const { canvas, device } = useEditor(), { remove } = useActs(), on = useCanvas(canvas).editing, [, look] = useReducer((n: number) => n + 1, 0), [linking, setLinking] = useState(false)
  useEffect(() => canvas.onShift(look), [canvas])
  if (!on) return null
  const side = canvas.sideways(on), classes = classesOf(on), align = valueOf(classes, ALIGN, device), link = linking ? canvas.linkHere() : null
  const set = (group: Group, value: string) => canvas.setClasses(on, setValue(classes, group, value, device))
  const back = (e: Event) => { e.preventDefault(); on.getEl()?.focus({ preventScroll: true }) }
  const menu = (icon: LucideIcon, label: string, group: Group, onPick: (value: string) => void) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Act icon={icon} label={label} onPointerDown={canvas.keepRange} /></DropdownMenuTrigger>
      <DropdownMenuContent align="center" sideOffset={8} onCloseAutoFocus={back}>{group.options.map(o => <DropdownMenuItem key={o.value} onSelect={() => onPick(o.value)}><Check className={cn(closest(valueOf(classes, group, device), group.options) !== o.value && 'invisible')} />{o.label}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <div role="toolbar" aria-label="Text" className="flex items-center">
      <Act icon={Bold} label={`Bold (${keys('⌘B')})`} aria-pressed={canvas.has('bold')} className="aria-pressed:bg-accent" onClick={() => canvas.run('bold')} />
      <Act icon={Italic} label={`Italic (${keys('⌘I')})`} aria-pressed={canvas.has('italic')} className="aria-pressed:bg-accent" onClick={() => canvas.run('italic')} />
      {on.get('tagName') !== 'a' && (
        <Popover open={linking} onOpenChange={o => { if (o) canvas.keepRange(); setLinking(o) }}>
          <PopoverTrigger asChild><Act icon={Link} label="Link" aria-pressed={!!canvas.linkHere()} className="aria-pressed:bg-accent" /></PopoverTrigger>
          <PopoverContent sideOffset={8} className="w-80 p-3" onCloseAutoFocus={back}><LinkFields value={link?.getAttribute('href') ?? ''} onChange={href => { canvas.setLink(href || null); if (!href) setLinking(false) }} /></PopoverContent>
        </Popover>
      )}
      <Gap />
      {menu(ALargeSmall, 'Size', SIZE, v => set(SIZE, v))}
      {menu(Palette, 'Color', INK, v => { canvas.restoreRange(); if (!canvas.colorWords(v)) set(INK, v) })}
      {kindOf(on) !== 'button' && menu(ALIGNS[align] ?? AlignLeft, 'Align', ALIGN, v => set(ALIGN, v))}
      <Gap />
      {!isLogo(on) && <AskAi on={on} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Act icon={Ellipsis} label="Move, copy or delete" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={8} onCloseAutoFocus={e => e.preventDefault()}>
          {canvas.canMove(on, -1) && <DropdownMenuItem onSelect={() => canvas.move(on, -1)}>{side ? <><ArrowLeft />Move left</> : <><ArrowUp />Move up</>}</DropdownMenuItem>}
          {canvas.canMove(on, 1) && <DropdownMenuItem onSelect={() => canvas.move(on, 1)}>{side ? <><ArrowRight />Move right</> : <><ArrowDown />Move down</>}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => canvas.copy(on)}><Copy />Duplicate<DropdownMenuShortcut>{keys('⌘D')}</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => remove(on)}><Trash2 />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
