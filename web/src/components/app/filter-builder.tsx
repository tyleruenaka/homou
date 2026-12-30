import { defaultFilter } from 'cmdk'
import { ListFilter, Plus, X } from 'lucide-react'
import { OPERATORS, type FieldDef } from '@shared/fields'
import { NO_VALUE_OPERATORS, OPERATOR_LABELS } from '@shared/conditions'
import type { Condition, ConditionGroup, Operator } from '@shared/types'
import { hasWords } from '@shared/words'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Fragment, useEffect, useRef, useState } from 'react'
import { plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { DateTimePicker } from './date-time'
import { MultiSelect } from './multi-select'

export const EMPTY_FILTERS: ConditionGroup = { match: 'all', conditions: [] }
const DAY_OPS: Operator[] = ['in_last_days', 'not_in_last_days', 'in_next_days'], HOUR_OPS: Operator[] = ['between', 'not_between']
/** A field that holds one choice "is" something, it does not "have" it. */
const ONE_OF: Partial<Record<Operator, string>> = { includes_any: 'is any of', includes_none: 'is none of' }
/** What a fresh condition starts with, where there is a sensible answer. */
const startWith = (op: Operator) => (DAY_OPS.includes(op) ? 7 : HOUR_OPS.includes(op) ? { start: '09:00', end: '17:00' } : undefined)

/** The Filter button above a list, with its filters behind it. `count` is how many are in use, leaving out half-finished ones. */
export function FilterMenu({ value, onChange, fields, count, hint }: { value: ConditionGroup | undefined; onChange: (value: ConditionGroup) => void; fields: FieldDef[]; count: number; hint: string }) {
  // What is typed shows at once, and the list hears of it after a short pause. Through the address of the page, fast typing lost letters.
  const [now, setNow] = useState(value), given = JSON.stringify(value), sent = useRef(given), tell = useRef(onChange)
  tell.current = onChange
  useEffect(() => { if (given !== sent.current) { sent.current = given; setNow(given && JSON.parse(given)) } }, [given])
  useEffect(() => {
    const next = JSON.stringify(now)
    if (!now || next === sent.current) return
    const timer = setTimeout(() => { sent.current = next; tell.current(now) }, 180)
    return () => clearTimeout(timer)
  }, [now])
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className={cn('font-normal', count ? 'text-brand hover:text-brand' : 'text-muted-foreground')}><ListFilter />{count ? plural(count, 'filter') : 'Filter'}</Button></PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto p-3">
        {!now?.conditions.length && <p className="mb-2 text-[13px] text-muted-foreground">{hint}</p>}
        <FilterBuilder value={now} onChange={setNow} fields={fields} addLabel="Add filter" />
      </PopoverContent>
    </Popover>
  )
}
/** Shared by smart lists, what starts an automation, if/else branches and agent triggers. Pass the fields that make sense for the place. */
export function FilterBuilder({ value, onChange, fields, addLabel = 'Add condition' }: { value: ConditionGroup | null | undefined; onChange: (value: ConditionGroup) => void; fields: FieldDef[]; addLabel?: string }) {
  const group = value ?? EMPTY_FILTERS
  const usable = fields.filter(f => !f.mergeOnly)
  const setAt = (i: number, next: Condition | null) => onChange({ ...group, conditions: next ? group.conditions.map((c, n) => (n === i ? next : c)) : group.conditions.filter((_, n) => n !== i) })
  return (
    <div className="space-y-2">
      {group.conditions.map((c, i) => {
        const field = usable.find(f => f.path === c.field)
        const ops = field ? OPERATORS[field.kind] : [c.op]
        return (
          <div key={i} className="rounded-lg border bg-muted/30 p-2">
            <div className="flex items-center gap-1.5">
              {i === 0 ? <span className="w-12 shrink-0 text-xs text-muted-foreground">Where</span> : (
                <Select value={group.match} onValueChange={m => onChange({ ...group, match: m as 'all' | 'any' })}>
                  <SelectTrigger size="sm" className="h-7 w-16 shrink-0 px-2 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="all">and</SelectItem><SelectItem value="any">or</SelectItem></SelectContent>
                </Select>
              )}
              <FieldSelect fields={usable} onSelect={f => setAt(i, { field: f.path, op: OPERATORS[f.kind][0], value: startWith(OPERATORS[f.kind][0]) })}>
                <Button variant="ghost" size="sm" className="h-7 min-w-0 flex-1 justify-start truncate px-1.5">{field?.label ?? 'Field no longer exists'}</Button>
              </FieldSelect>
              <Button variant="ghost" size="icon-xs" aria-label="Remove condition" onClick={() => setAt(i, null)}><X /></Button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Select value={c.op} onValueChange={op => setAt(i, { field: c.field, op: op as Operator, value: NO_VALUE_OPERATORS.includes(op as Operator) ? undefined : DAY_OPS.includes(op as Operator) === DAY_OPS.includes(c.op) ? c.value ?? startWith(op as Operator) : startWith(op as Operator) })}>
                <SelectTrigger size="sm" className="min-w-32 flex-1"><SelectValue /></SelectTrigger>
                <SelectContent>{ops.map(op => <SelectItem key={op} value={op}>{((field?.kind === 'select' || field?.kind === 'member') && ONE_OF[op]) || OPERATOR_LABELS[op]}</SelectItem>)}</SelectContent>
              </Select>
              {!NO_VALUE_OPERATORS.includes(c.op) && field && <div className={field.kind === 'time' ? 'w-full' : 'min-w-32 flex-1'}><ValueInput field={field} condition={c} onChange={v => setAt(i, { ...c, value: v })} /></div>}
            </div>
          </div>
        )
      })}
      <FieldSelect fields={usable} onSelect={f => onChange({ ...group, conditions: [...group.conditions, { field: f.path, op: OPERATORS[f.kind][0], value: startWith(OPERATORS[f.kind][0]) }] })}>
        <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground"><Plus />{addLabel}</Button>
      </FieldSelect>
    </div>
  )
}
function ValueInput({ field, condition: c, onChange }: { field: FieldDef; condition: Condition; onChange: (v: unknown) => void }) {
  const chosen = Array.isArray(c.value) ? c.value : []
  if (field.kind === 'member') return <MultiSelect aria-label={field.label} options={(field.options ?? []).filter((o, i, all) => !i || all.length > 2 || chosen.includes(o.value))} value={chosen} onChange={onChange} className="h-8" />
  if (field.kind === 'select' || field.kind === 'multiselect') return <MultiSelect aria-label={field.label} options={field.options ?? []} value={chosen} onChange={onChange} className="h-8" />
  if (field.kind === 'date' && !DAY_OPS.includes(c.op)) return <DateTimePicker withTime={false} value={c.value as number | null} onChange={onChange} />
  if (field.kind === 'time') {
    const hours = { start: '', end: '', ...(c.value as object | undefined) }
    return <div className="flex items-center gap-2 text-[13px] text-muted-foreground">{(['start', 'end'] as const).map((k, i) => <Fragment key={k}>{i > 0 && (c.op === 'between' ? 'and' : 'to')}<Input type="time" aria-label={i ? 'Until' : 'From'} className="h-8 min-w-0 flex-1 text-foreground" value={hours[k]} onChange={e => e.target.value && onChange({ ...hours, [k]: e.target.value })} /></Fragment>)}</div>
  }
  const numeric = field.kind === 'number' || field.kind === 'money' || field.kind === 'date'
  return <Input className="h-8" type={numeric ? 'number' : 'text'} placeholder={DAY_OPS.includes(c.op) ? 'Days' : 'Value'} value={(c.value as string | number | undefined) ?? ''} onChange={e => onChange(numeric && e.target.value !== '' ? Number(e.target.value) : e.target.value)} />
}
export function FieldSelect({ fields, onSelect, children }: { fields: FieldDef[]; onSelect: (field: FieldDef) => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const groups = Map.groupBy(fields, f => { const on = f.path.split('.')[0], name = GROUP_NAMES[on] ?? on; return f.folder ? `${name}: ${f.folder}` : name })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start" onCloseAutoFocus={e => { if (document.activeElement !== document.body) e.preventDefault() }}>
        <Command filter={(value, typed, more) => (hasWords([value, ...(more ?? [])].join(' '), typed) ? defaultFilter(value, typed, more) : 0)}>
          <CommandInput placeholder="Search fields" />
          <CommandList><CommandEmpty>No fields found</CommandEmpty>
            {[...groups].map(([name, items]) => (
              <CommandGroup key={name} heading={name}>
                {items.map(f => <CommandItem key={f.path} value={`${f.label} ${f.path}`} keywords={f.folder ? [f.folder] : undefined} onSelect={() => { onSelect(f); setOpen(false) }}>{f.label}</CommandItem>)}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
export const GROUP_NAMES: Record<string, string> = { contact: 'Contact', company: 'Company', opportunity: 'Opportunity', appointment: 'Appointment', calendar: 'Calendar', message: 'Message', form: 'Form', user: 'You', location: 'Your business', right_now: 'Date and time', custom_values: 'Custom values', knowledge: 'Company knowledge', steps: 'Earlier steps', call: 'Call', task: 'Task', note: 'Note', file: 'File', tag: 'Tag', conversation: 'Conversation', reply: 'Reply', move: 'Move', run: 'Run', step: 'Step', email: 'Email', emails: 'Emails before this', person: 'In the automation', ai: 'AI run', approval: 'Request', activity: 'Activity', date: 'Date', assigned: 'Assigned person', host: 'Person of the meeting', booking: 'Booking links', team: 'Team', result: 'Result' }
