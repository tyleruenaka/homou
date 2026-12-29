import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ListSort, OpportunityView } from '@shared/types'
import { ContactLink } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PersonAvatar } from '@/components/app/person'
import { AssignButton, SelectionBar } from '@/features/contacts/bulk-bar'
import { RecordTable, type RecordColumn } from '@/features/contacts/record-table'
import { AssignedCell, openAssign, useAssignKey, useMay } from '@/features/records/assign'
import { EditManyButton } from '@/features/records/edit-many'
import { useSheet } from '@/features/records/sheets'
import { dayLabel, plural } from '@/lib/format'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { daysInStage, isStale, moveDeal, patchDeal, pickStatus, STATUSES, statusOf, useMoney, type StageView } from './deals'
import { toCents } from './inputs'

export const TABLE_COLUMNS = [
  { key: 'assigned', label: 'Assigned to' },
  { key: 'contact', label: 'Contact' }, { key: 'company', label: 'Company' }, { key: 'stage', label: 'Stage' }, { key: 'value', label: 'Value' }, { key: 'close', label: 'Expected close' },
  { key: 'status', label: 'Status' }, { key: 'source', label: 'Source' }, { key: 'days', label: 'Days in stage' }, { key: 'created', label: 'Added on' },
]
export const DEFAULT_TABLE_COLUMNS = ['assigned', 'contact', 'stage', 'value', 'close', 'status', 'days']
const cell = 'flex h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50'
/** A cell is a button until it is clicked. After a change by key the cursor goes back to that button, so the next key is not lost. */
function useBack() {
  const back = useRef(false)
  return { back, ref: (el: HTMLElement | null) => { if (el && back.current) { back.current = false; el.focus({ preventScroll: true }) } } }
}

/** Plain text until clicked, so hundreds of rows stay light. */
function TextCell({ label, value, shown = value, onSave, className, numeric }: { label: string; value: string; shown?: string; onSave: (value: string) => void; className?: string; numeric?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false), { back, ref } = useBack()
  if (draft === null) return <button ref={ref} type="button" aria-label={`${label}: ${shown || 'empty'}. Edit`} className={cn(cell, className)} onClick={() => { cancelled.current = false; setDraft(value) }}><span className="truncate">{shown}</span></button>
  return (
    <input autoFocus aria-label={label} inputMode={numeric ? 'decimal' : undefined} value={draft} onChange={e => setDraft(e.target.value)} onFocus={e => e.currentTarget.select()}
      onBlur={() => { if (!cancelled.current && draft.trim() !== value) onSave(draft.trim()); setDraft(null) }}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); cancelled.current = e.key === 'Escape'; back.current = true; e.currentTarget.blur() } }}
      className={cn('h-10 w-full min-w-0 rounded-md bg-background px-2 outline-none ring-[3px] ring-ring/50 ring-inset', className)} />
  )
}
function MenuCell<T extends string>({ label, options, onPick, children }: { label: string; options: { value: T; label: ReactNode }[]; onPick: (value: T) => void; children: ReactNode }) {
  const [open, setOpen] = useState<boolean | null>(null)
  const trigger = <button type="button" aria-label={label} className={cell} onClick={() => setOpen(true)}>{children}</button>
  if (open === null) return trigger
  return <DropdownMenu open={open} onOpenChange={setOpen}><DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger><DropdownMenuContent align="start">{options.map(o => <DropdownMenuItem key={o.value} onSelect={() => onPick(o.value)}>{o.label}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>
}
function DateCell({ label, value, onSave }: { label: string; value: number | null; onSave: (ms: number | null) => void }) {
  const [open, setOpen] = useState<boolean | null>(null)
  const trigger = <button type="button" aria-label={label} className={cn(cell, 'tabular-nums')} onClick={() => setOpen(true)}>{value ? dayLabel(value) : null}</button>
  if (open === null) return trigger
  const selected = value ? new Date(value) : undefined
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar mode="single" autoFocus selected={selected} defaultMonth={selected} onSelect={d => { setOpen(false); onSave(d ? d.getTime() : null) }} />
        {value && <div className="border-t p-2"><Button variant="ghost" size="sm" className="w-full" onClick={() => { setOpen(false); onSave(null) }}>Clear date</Button></div>}
      </PopoverContent>
    </Popover>
  )
}

const compareText = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare
/** `deals` come in the order of the board, which is what they are in until a column is chosen. Blanks stay at the bottom either way round. */
export function sortDeals(deals: OpportunityView[], stages: StageView[], { by, dir }: ListSort, nameOf: (id: string | null) => string = () => '') {
  const stageAt = new Map(stages.map((s, i) => [s.id, i])), sign = dir === 'desc' ? -1 : 1
  const value: Record<string, (o: OpportunityView) => string | number | null> = {
    name: o => o.name, assigned: o => nameOf(o.assignedId) || null, contact: o => o.contactName, company: o => o.companyName, stage: o => stageAt.get(o.stageId) ?? 0, value: o => o.valueCents || null, close: o => o.expectedCloseAt, status: o => STATUSES.findIndex(s => s.value === o.status), source: o => o.source, days: o => -o.stageChangedAt, created: o => o.createdAt,
  }
  const get = value[by]
  if (!get) return deals
  return deals.toSorted((a, b) => { const x = get(a), y = get(b); return x == null || y == null ? Number(x == null) - Number(y == null) : (typeof x === 'number' ? x - (y as number) : compareText(x, y as string)) * sign })
}

export function DealTable({ place, deals, stages, columns: shown, sort, onSort, onOpen, openId, compact }: { place: string; deals: OpportunityView[]; stages: StageView[]; columns: string[]; sort: ListSort; onSort: (sort: ListSort) => void; onOpen: (id: string) => void; openId?: string | null; compact: boolean }) {
  const money = useMoney(), may = useMay(), ticks = may('write'), gives = may('give'), { kind: sheet } = useSheet()
  const [ticked, setTicked] = useState<Set<string>>(new Set()), selected = useMemo(() => new Set(deals.filter(o => ticked.has(o.id)).map(o => o.id)), [deals, ticked]), clear = () => setTicked(new Set())
  useAssignKey(() => (sheet || !gives || !selected.size ? null : 'ticked'))
  const onAssign = (id: string) => { if (compact || !shown.includes('assigned')) { onOpen(id); openAssign(`deal:${id}`) } else openAssign(`row:${id}`) }
  const columns = useMemo(() => {
    const byId = new Map(stages.map(s => [s.id, s]))
    const dot = (s: StageView) => <><span className="size-2 shrink-0 rounded-full" style={{ background: s.color }} /><span className="truncate">{s.name}</span></>
    const name: RecordColumn<OpportunityView> = { id: 'name', label: 'Name', width: compact ? 300 : 210, cell: o => (
      <span className="block min-w-0"><a href={at(`/opportunities?deal=${o.id}`)} data-open tabIndex={-1} title={o.name} className="block truncate font-medium">{o.name}</a>{compact && <span className="block truncate text-xs text-muted-foreground">{[o.status === 'open' ? o.stageName : statusOf(o.status).label, o.valueCents > 0 && money.full(o.valueCents), o.contactName].filter(Boolean).join(' · ')}</span>}</span>
    ) }
    if (compact) { const plain = name.cell; return [{ ...name, cell: o => <span className="flex min-w-0 items-center gap-2 *:first:flex-1">{plain(o)}{o.assignedId && <PersonAvatar id={o.assignedId} alone />}</span> }] }
    const all: Record<string, Omit<RecordColumn<OpportunityView>, 'id' | 'label'>> = {
      assigned: { width: 100, cell: o => <AssignedCell things={{ what: 'opportunities', ids: [o.id], name: o.name, about: o.contactName }} value={o.assignedId} name={`row:${o.id}`} /> },
      contact: { width: 140, cell: o => <ContactLink id={o.contactId} name={o.contactName} /> },
      company: { width: 160, cell: o => o.companyName && <span className="text-muted-foreground">{o.companyName}</span> },
      stage: { width: 160, bare: true, cell: o => { const s = byId.get(o.stageId); return <MenuCell label={`Stage: ${o.stageName}`} options={stages.map(x => ({ value: x.id, label: dot(x) }))} onPick={id => id !== o.stageId && moveDeal(o, byId.get(id)!)}>{s && dot(s)}</MenuCell> } },
      value: { width: 100, right: true, descFirst: true, bare: true, cell: o => <TextCell label="Value" numeric value={o.valueCents ? String(o.valueCents / 100) : ''} shown={money.full(o.valueCents)} className="justify-end pr-5 text-right tabular-nums" onSave={v => void patchDeal(o.id, { valueCents: toCents(v, o.valueCents) })} /> },
      close: { width: 120, bare: true, cell: o => <DateCell label={`Expected close: ${o.expectedCloseAt ? dayLabel(o.expectedCloseAt) : 'not set'}`} value={o.expectedCloseAt} onSave={expectedCloseAt => void patchDeal(o.id, { expectedCloseAt })} /> },
      status: { width: 90, bare: true, cell: o => <MenuCell label={`Status: ${statusOf(o.status).label}`} options={STATUSES.map(s => ({ value: s.value, label: s.label }))} onPick={s => pickStatus(o, s)}><span className={cn(o.status !== 'open' && 'font-medium', o.status !== 'open' && statusOf(o.status).className)}>{statusOf(o.status).label}</span></MenuCell> },
      source: { width: 130, bare: true, cell: o => <TextCell label="Source" value={o.source ?? ''} onSave={v => void patchDeal(o.id, { source: v || null })} /> },
      days: { width: 90, descFirst: true, cell: o => <span className={cn('text-muted-foreground tabular-nums', isStale(o, byId.get(o.stageId)) && 'font-medium text-warning')}>{daysInStage(o) < 1 ? 'Today' : plural(daysInStage(o), 'day')}</span> },
      created: { width: 120, descFirst: true, cell: o => <span className="text-muted-foreground tabular-nums">{dayLabel(o.createdAt)}</span> },
    }
    return [name, ...TABLE_COLUMNS.filter(c => shown.includes(c.key)).map(c => ({ id: c.key, label: c.key === 'days' ? 'In stage' : c.label, ...all[c.key] }))]
  }, [stages, money, shown, compact])
  const ids = useMemo(() => deals.map(o => o.id), [deals]), rowAt = useCallback((i: number) => deals[i], [deals])
  return (
    <div className="relative h-full">
      <RecordTable place={place} name="opportunity" columns={columns} ids={ids} rowAt={rowAt} sort={sort} onSort={onSort} rowHeight={compact ? 60 : 44} onOpen={onOpen} openId={openId} {...(ticks && { selected, onSelect: setTicked })} onAssign={gives ? onAssign : undefined} />
      {selected.size > 0 && <SelectionBar label="Actions for the selected opportunities" count={selected.size} total={ids.length} onSelectAll={() => setTicked(new Set(ids))} onClear={clear}><AssignButton things={{ what: 'opportunities', ids: [...selected] }} onDone={clear} /><EditManyButton what="opportunities" ids={[...selected]} /></SelectionBar>}
    </div>
  )
}
