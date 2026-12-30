import type { LucideIcon } from 'lucide-react'
import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { Draft } from './draft'

export function Act({ icon: Icon, label, text, className, ...props }: ComponentProps<'button'> & { icon: LucideIcon; label: string; text?: boolean }) {
  const button = <Button type="button" variant="ghost" size={text ? 'xs' : 'icon-xs'} aria-label={label} onMouseDown={e => e.preventDefault()} className={cn(text ? 'h-7 gap-1.5 px-2 font-normal' : 'size-7', '[&_svg]:size-4!', className)} {...props}><Icon />{text && label}</Button>
  return text ? button : <Tooltip><TooltipTrigger asChild>{button}</TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
}
export const Gap = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />

export function Pick<T extends string>({ label, value, options, onPick, className }: { label: string; value: T | undefined; options: readonly { value: T; label: string }[]; onPick: (value: T) => void; className?: string }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" aria-label={label} value={value === undefined ? '' : `=${value}`} onValueChange={v => { if (v) onPick(v.slice(1) as T) }} className={cn('w-full shadow-none', className)}>
      {options.map(o => <ToggleGroupItem key={o.value} value={`=${o.value}`} className="h-8 flex-1 px-1 text-xs font-normal data-[state=on]:font-medium">{o.label}</ToggleGroupItem>)}
    </ToggleGroup>
  )
}

export function sayUndo(draft: Draft, text: string, description?: string) {
  const after = draft.doc, id = toast(text, { description, action: { label: 'Undo', onClick: draft.undo } })
  const off = draft.subscribe(() => { if (draft.doc !== after) { toast.dismiss(id); off() } })
}
