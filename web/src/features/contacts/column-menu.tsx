import { Columns3 } from 'lucide-react'
import { Fragment } from 'react'
import { byFolder } from '@shared/fields'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SortableList, SortableRow } from './sortable'

type Choice = { id: string; label: string; folder?: string | null }
/** Tick to show, drag to reorder. Saves by itself. */
export function ColumnMenu({ all, shown, onChange, defaults }: { all: Choice[]; shown: string[]; onChange: (ids: string[]) => void; defaults: string[] }) {
  const on = shown.map(id => all.find(c => c.id === id)).filter(c => c !== undefined)
  const off = all.filter(c => !shown.includes(c.id))
  const Tick = ({ c, checked }: { c: Choice; checked: boolean }) => (
    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pr-2">
      <Checkbox checked={checked} onCheckedChange={() => onChange(checked ? on.map(x => x.id).filter(id => id !== c.id) : [...on.map(x => x.id), c.id])} /><span className="truncate">{c.label}</span>
    </label>
  )
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className="font-normal text-muted-foreground"><Columns3 /><span className="max-sm:sr-only">Columns</span></Button></PopoverTrigger>
      <PopoverContent align="end" className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-64 overflow-y-auto p-2">
        <SortableList ids={on.map(c => c.id)} onReorder={onChange}>{on.map(c => <SortableRow key={c.id} id={c.id} label={c.label} className="rounded-md hover:bg-accent"><Tick c={c} checked /></SortableRow>)}</SortableList>
        {!!on.length && !!off.length && <div className="my-2 border-t" />}
        {byFolder(off).map(([folder, list]) => (
          <Fragment key={folder}>
            {folder && <p className="truncate pt-2 pb-1 pl-5.5 text-xs text-muted-foreground">{folder}</p>}
            {list.map(c => <div key={c.id} className="flex rounded-md pl-5.5 hover:bg-accent"><Tick c={c} checked={false} /></div>)}
          </Fragment>
        ))}
        <Button variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground" onClick={() => onChange(defaults)}>Back to the usual columns</Button>
      </PopoverContent>
    </Popover>
  )
}
