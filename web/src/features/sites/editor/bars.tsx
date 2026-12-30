import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Copy, Image, LayoutTemplate, Pencil, Plus, SunMoon, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { LOOKS, type Look } from '@shared/sites'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { keys } from '@/lib/keys'
import { Act, Gap, sayUndo } from './act'
import { AskAi } from './ask-ai'
import { useEditor } from './context'
import { Layouts } from './layouts'
import { labelOf } from './overlay'
import { PictureDialog } from './picture-dialog'
import { isLogo, isWords, kindOf, NAMES, type Component } from './types'

export function useActs() {
  const { canvas, draft } = useEditor()
  return {
    remove: (c: Component) => { const name = labelOf(c); canvas.remove(c); sayUndo(draft, `Deleted: ${name}`) },
    setLook: (c: Component, look: Look) => canvas.setAttrs(c, { 'data-look': look }),
  }
}

function Move({ on, hints = ['', ''] }: { on: Component; hints?: [string, string] }) {
  const { canvas } = useEditor(), side = canvas.sideways(on), before = canvas.canMove(on, -1), after = canvas.canMove(on, 1)
  if (!before && !after) return null
  return <><Act icon={side ? ArrowLeft : ArrowUp} label={`${side ? 'Move left' : 'Move up'}${hints[0]}`} disabled={!before} onClick={() => canvas.move(on, -1)} /><Act icon={side ? ArrowRight : ArrowDown} label={`${side ? 'Move right' : 'Move down'}${hints[1]}`} disabled={!after} onClick={() => canvas.move(on, 1)} /><Gap /></>
}

export function SectionBar({ on }: { on: Component }) {
  const { canvas } = useEditor(), { remove, setLook } = useActs(), [open, setOpen] = useState(false), part = kindOf(on) !== 'section', look = canvas.attr(on, 'data-look'), known = !!canvas.attr(on, 'data-section') || part
  return (
    <div role="toolbar" aria-label={NAMES[kindOf(on)!]} className="flex items-center">
      {part ? <span className="px-2 text-xs whitespace-nowrap text-muted-foreground">The same on all pages</span> : <Move on={on} hints={[` (${keys('⌥↑')})`, ` (${keys('⌥↓')})`]} />}
      {known && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild><Act icon={LayoutTemplate} label="Layout" text /></PopoverTrigger>
          <PopoverContent sideOffset={8} collisionPadding={12} className="max-h-(--radix-popover-content-available-height) w-[min(34rem,calc(100vw-2rem))] overflow-y-auto p-3"><Layouts on={on} onDone={() => setOpen(false)} /></PopoverContent>
        </Popover>
      )}
      {look !== undefined && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Act icon={SunMoon} label="Look" text /></DropdownMenuTrigger>
          <DropdownMenuContent align="center" sideOffset={8} onCloseAutoFocus={e => e.preventDefault()}>
            <DropdownMenuRadioGroup value={look} onValueChange={v => setLook(on, v as Look)}>{LOOKS.map(l => <DropdownMenuRadioItem key={l.key} value={l.key}>{l.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <AskAi on={on} text />
      {!part && <><Gap /><Act icon={Copy} label={`Duplicate (${keys('⌘D')})`} onClick={() => canvas.copy(on)} /><Act icon={Trash2} label="Delete" onClick={() => remove(on)} /></>}
    </div>
  )
}

export function ItemBar({ on }: { on: Component }) {
  const { canvas } = useEditor(), { remove } = useActs(), kind = kindOf(on)!, item = kind === 'item', [picking, setPicking] = useState(false)
  return (
    <div role="toolbar" aria-label={NAMES[kind]} className="flex items-center">
      {isWords(kind) && !on.components().length && <><Act icon={Pencil} label="Edit" text onClick={() => canvas.edit(on)} /><Gap /></>}
      {kind === 'image' && <><Act icon={Image} label="Replace" text onClick={() => setPicking(true)} /><Gap /><PictureDialog open={picking} onOpenChange={setPicking} onPick={(src, alt) => canvas.setPicture(on, src, alt)} /></>}
      {item && <><Act icon={Plus} label="Add one more" text data-makes onClick={() => canvas.copy(on)} /><Gap /></>}
      <Move on={on} />
      {isWords(kind) && !isLogo(on) && <AskAi on={on} />}
      {!item && kind !== 'list' && <Act icon={Copy} label={`Duplicate (${keys('⌘D')})`} onClick={() => canvas.copy(on)} />}
      <Act icon={Trash2} label="Delete" onClick={() => remove(on)} />
    </div>
  )
}
