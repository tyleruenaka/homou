import { Check, ChevronDown, ChevronsUpDown, Copy, ExternalLink } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { byFolder, type FieldKind } from '@shared/fields'
import type { CustomField } from '@shared/types'
import { FieldInput } from '@/components/app/field-input'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useFields, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { dayValue, options, webLink } from './data'
import './inline-field.css'

export function DetailRow({ label, htmlFor, children, action, date, empty }: { label: ReactNode; htmlFor?: string; children: ReactNode; action?: ReactNode; date?: boolean; empty?: boolean }) {
  return (
    <div data-empty={empty || undefined} className="inline-field group/detail relative grid grid-cols-[5.5rem_minmax(0,1fr)] items-start @xs:grid-cols-[6.5rem_minmax(0,1fr)] @md:grid-cols-[10rem_minmax(0,1fr)]">
      <label htmlFor={htmlFor} className="truncate pt-1.5 text-[13px] text-muted-foreground" title={typeof label === 'string' ? label : undefined}>{label}</label>
      <div data-date={date || undefined} className="min-w-0">{children}</div>
      {action && <div data-action className="absolute top-1 right-1 flex rounded-md bg-background opacity-0 pointer-coarse:opacity-100 group-focus-within/detail:opacity-100 group-hover/detail:opacity-100">{action}</div>}
    </div>
  )
}
export const CopyButton = ({ text, label = 'Copy' }: { text: string; label?: string }) => <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} className="text-muted-foreground" onClick={() => void navigator.clipboard.writeText(text).then(() => toast('Copied'))}><Copy /></Button>
export const OpenLink = ({ href }: { href: string }) => <Button asChild variant="ghost" size="icon-xs" className="text-muted-foreground"><a href={href} target="_blank" rel="noreferrer" aria-label="Open" title="Open"><ExternalLink /></a></Button>

export type Row = { id: string; label: string; kind?: FieldKind; value: any; onSave: (value: any) => void; choices?: { value: string; label: string }[]; placeholder?: string; folder?: string | null }
/** One value you click to change. It saves when you leave it. */
export function DetailField({ id, label, kind = 'text', value, onSave, choices, placeholder = 'Add' }: Row) {
  const href = kind === 'url' ? webLink(value) : null
  const save = (v: unknown) => onSave(kind === 'date' ? dayValue(v) : v)
  return (
    <DetailRow label={label} htmlFor={id} date={kind === 'date'} empty={!value} action={href ? <OpenLink href={href} /> : (kind === 'email' || kind === 'phone') && value ? <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} /> : undefined}>
      {kind === 'checkbox' ? <div className="flex h-8 items-center px-2"><FieldInput id={id} kind={kind} value={value} onChange={save} /></div> : <FieldInput id={id} kind={kind} value={value} onChange={save} options={choices} placeholder={kind === 'date' ? undefined : placeholder} className={kind === 'select' ? 'w-full' : undefined} />}
    </DetailRow>
  )
}
/** Shows what is filled in. The blank ones wait behind one button, unless it starts `open`. `extra` holds rows with their own editor. */
export function DetailList({ rows, extra = [], open = false }: { rows: Row[]; extra?: { id: string; value: unknown; node: ReactNode }[]; open?: boolean }) {
  const [all, setAll] = useState(open)
  const items = [...rows.map(r => ({ id: r.id, value: r.value, node: <DetailField key={r.id} {...r} /> })), ...extra]
  // A field stays put while you clear it.
  const [kept] = useState(() => new Set(items.filter(r => filled(r.value)).map(r => r.id)))
  const shown = items.filter(r => all || kept.has(r.id) || filled(r.value)), hidden = items.length - shown.length
  return (
    <>
      {shown.map(r => r.node)}
      {(hidden > 0 || all) && <Button variant="ghost" size="xs" className="mt-1 -ml-2 text-muted-foreground" onClick={() => setAll(!all)}>{all ? 'Hide empty fields' : `Show ${hidden} empty ${hidden === 1 ? 'field' : 'fields'}`}</Button>}
    </>
  )
}
const filled = (v: unknown) => v != null && v !== '' && v !== false && !(Array.isArray(v) && !v.length)
export function FieldFolders({ object, rows, open = false }: { object: CustomField['object']; rows: Row[]; open?: boolean }) {
  const saved = usePref<string[]>('closed_field_folders', []), own = useState<string[]>([]), [closed, setClosed] = open ? own : saved
  return byFolder(rows).map(([folder, list]) => {
    const id = `${object}:${folder}`, shut = closed.includes(id), n = list.filter(r => filled(r.value)).length
    return folder && (
      <Collapsible key={folder} className="mt-3 overflow-hidden rounded-lg border" open={!shut} onOpenChange={o => setClosed(o ? closed.filter(x => x !== id) : [...closed, id])}>
        <CollapsibleTrigger className="flex h-9 w-full items-center gap-1.5 bg-muted/50 px-3 text-[13px] font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"><span className="truncate">{folder}</span>{n > 0 && <span className="text-xs font-normal text-muted-foreground tabular-nums">{n}</span>}<ChevronDown className={cn('ml-auto size-4 shrink-0 text-muted-foreground transition-transform', !shut && 'rotate-180')} /></CollapsibleTrigger>
        <CollapsibleContent className="space-y-0.5 border-t p-2"><DetailList open={open} rows={list} /></CollapsibleContent>
      </Collapsible>
    )
  })
}
/** Rows for the custom fields of one kind of record. */
export function useCustomRows(object: CustomField['object'], custom: Record<string, unknown>, save: (custom: Record<string, unknown>) => void): Row[] {
  const { data: fields = [] } = useFields()
  return fields.filter(f => f.object === object).map(f => ({ id: `custom-${f.key}`, label: f.name, kind: f.type, value: custom[f.key], choices: options(f, custom[f.key]), folder: f.folder, onSave: v => save({ [f.key]: v }) }))
}

const zones = Intl.supportedValuesOf('timeZone')
export const zoneText = (z: string) => z.split('/').slice(1).join(', ').replaceAll('_', ' ') || z
export const TimezoneRow = (props: { value: string | null; onSave: (zone: string | null) => void }) => <DetailRow label="Timezone"><TimezonePicker {...props} /></DetailRow>
export function TimezonePicker({ value, onSave }: { value: string | null; onSave: (zone: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const pick = (z: string | null) => { setOpen(false); onSave(z) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="outline" role="combobox" aria-label="Timezone" className={cn('w-full justify-between font-normal', !value && 'text-muted-foreground')}><span className="truncate">{value ? zoneText(value) : 'Add'}</span><ChevronsUpDown /></Button></PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start"><Command><CommandInput placeholder="Find a city" /><CommandList><CommandEmpty>No city found</CommandEmpty>{value && <CommandItem value="none" onSelect={() => pick(null)} className="text-muted-foreground">No timezone</CommandItem>}{zones.map(z => <CommandItem key={z} value={z} keywords={[zoneText(z)]} onSelect={() => pick(z)}><span className="truncate">{zoneText(z)}</span><span className="ml-auto text-xs text-muted-foreground">{z.split('/')[0]}</span>{z === value && <Check />}</CommandItem>)}</CommandList></Command></PopoverContent>
    </Popover>
  )
}
