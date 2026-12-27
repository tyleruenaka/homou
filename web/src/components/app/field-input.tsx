import { useState } from 'react'
import type { FieldKind } from '@shared/fields'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { money, readMoney, readNumber } from '@/lib/format'
import { MultiSelect } from './multi-select'
import { DateTimePicker } from './date-time'
import { PersonPicker } from './person'

type Props = { kind: FieldKind; value: any; onChange: (value: any) => void; options?: { value: string; label: string }[]; id?: string; placeholder?: string; className?: string; required?: boolean }
const NONE = '__none'

/** The right input for any field type. Text saves on blur or Enter; everything else saves straight away. */
export function FieldInput({ kind, value, onChange, options = [], id, placeholder, className, required }: Props) {
  if (kind === 'checkbox') return <Checkbox id={id} checked={value === true} onCheckedChange={v => onChange(v === true)} className={className} />
  if (kind === 'date') return <DateTimePicker withTime={false} value={value == null || value === '' ? null : typeof value === 'number' ? value : new Date(`${value}T00:00`).getTime()} onChange={onChange} className={className} />
  // A teammate. It is kept as an id and shown as a name.
  if (kind === 'member') return <PersonPicker value={typeof value === 'string' && value ? value : null} onChange={onChange} nobody="Nobody" className={className} aria-label="Teammate" />
  if (kind === 'multiselect') return <MultiSelect id={id} options={options} value={Array.isArray(value) ? value : value ? [value] : []} onChange={onChange} placeholder={placeholder} className={className} />
  if (kind === 'select')
    return (
      <Select value={value || (required ? '' : NONE)} onValueChange={v => onChange(v === NONE ? null : v)}>
        <SelectTrigger id={id} className={className ?? 'w-full'}><SelectValue placeholder={placeholder ?? 'Choose'} /></SelectTrigger>
        <SelectContent>{[...(required ? [] : [{ value: NONE, label: 'None' }]), ...options].map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
    )
  return <TextField kind={kind} value={value} onChange={onChange} id={id} placeholder={placeholder} className={className} />
}
function TextField({ kind, value, onChange, id, placeholder, className }: Props) {
  const saved = value == null ? '' : kind === 'money' && Number.isFinite(value) ? money(Math.round(value * 100)) : String(value)
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    setDraft(null)
    if (draft === saved) return
    const numeric = kind === 'number' || kind === 'money', n = kind === 'money' ? readMoney(draft) : numeric ? readNumber(draft) : null
    if (draft.trim() === '') onChange(null)
    else if (!numeric || n !== null) onChange(numeric ? n : draft)
  }
  const common = { id, placeholder, className, value: draft ?? saved, onChange: (e: { target: { value: string } }) => setDraft(e.target.value), onBlur: commit }
  if (kind === 'longtext') return <Textarea rows={3} {...common} />
  return <Input {...common} type={{ number: 'number', email: 'email', phone: 'tel', url: 'url' }[kind as string] ?? 'text'} inputMode={kind === 'money' ? 'decimal' : undefined} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null) }} />
}
