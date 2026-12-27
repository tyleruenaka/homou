import { useQuery } from '@tanstack/react-query'
import { ChevronsUpDown, Pencil } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { fieldsForMany, NEVER_EMPTY, type FieldDef, type ManyWhat } from '@shared/fields'
import { MOST_WITHOUT_BULK } from '@shared/team'
import { FieldInput } from '@/components/app/field-input'
import { FieldSelect } from '@/components/app/filter-builder'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { dayValue } from '@/features/contacts/data'
import { TimezonePicker } from '@/features/contacts/detail-fields'
import { CompanyPicker } from '@/features/opportunities/inputs'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useFieldSources } from '@/lib/queries'
import { useMay, WORDS } from './assign'

const TYPED = ['text', 'url', 'email', 'phone', 'number', 'money']
type Named = { id: string; name: string }
type Counted = Named & { people: number }
type Company = { id: string | null; name: string | null }
type Was = { was: ({ id: string } & Record<string, unknown>)[]; undo: string }

export function EditManyButton({ what, ids }: { what: ManyWhat; ids: string[] }) {
  const [open, setOpen] = useState(false), may = useMay()
  if (!may('write')) return null
  const start = () => { if (ids.length > MOST_WITHOUT_BULK && !may('bulk')) toast(`You can change ${MOST_WITHOUT_BULK} at once`, { description: 'Tick fewer, or ask an admin for the right "Write to many people at once".' }); else setOpen(true) }
  return (
    <>
      <Button variant="ghost" size="sm" onClick={start}><Pencil />Edit field</Button>
      <Dialog open={open} onOpenChange={setOpen}><DialogContent className="sm:max-w-md"><EditMany what={what} ids={ids} onDone={() => setOpen(false)} /></DialogContent></Dialog>
    </>
  )
}
function EditMany({ what, ids, onDone }: { what: ManyWhat; ids: string[]; onDone: () => void }) {
  const fields = fieldsForMany(what, useFieldSources()), [field, setField] = useState<FieldDef | null>(null), [value, setValue] = useState<unknown>(null), [why, setWhy] = useState(''), [starting, setStarting] = useState(false), [busy, setBusy] = useState(false)
  const path = field?.path ?? '', many = plural(ids.length, ...WORDS[what]), company = path === 'contact.company_name' ? value as Company | null : null
  const saved = typeof value === 'string' ? value.trim() : field?.kind === 'date' && path !== 'opportunity.expected_close_at' ? dayValue(value) : value
  const empty = saved == null || saved === '' || (Array.isArray(saved) && !saved.length), required = NEVER_EMPTY.includes(path), lost = path === 'opportunity.status' && value === 'lost'
  const values = company?.id ? { 'contact.company_id': company.id } : { [path]: company ? company.name : empty ? null : saved, ...(lost && why.trim() && { 'opportunity.lost_reason': why.trim() }) }
  const deals = path === 'opportunity.stage_id' || path === 'opportunity.status', asked = { ids, values: { [path]: deals ? value : null } }
  const { data } = useQuery({ queryKey: ['workflows', 'hear-of-edit', what, asked], queryFn: () => api.post<{ starts: Named[]; goals: Counted[]; waits: Counted[] }>(`/${what}/many/check`, asked), enabled: !!field && (!deals || !empty) })
  const starts = data?.starts ?? [], goals = data?.goals ?? [], waits = data?.waits ?? [], heard = starts.length + goals.length + waits.length > 0, automations = starting && heard
  const names = (all: Named[]) => `${all.slice(0, 4).map(s => s.name).join(', ')}${all.length > 4 ? ` and ${all.length - 4} more` : ''}`, counts = (all: Counted[]) => `${all.slice(0, 4).map(g => `${plural(g.people, 'person', 'people')} in ${g.name}`).join(', ')}${all.length > 4 ? ` and ${plural(all.length - 4, 'more automation')}` : ''}`
  const choose = (f: FieldDef) => { setField(f); setValue(null); setWhy(''); setStarting(false) }
  const save = async () => {
    if (!field || (required && empty)) return
    setBusy(true)
    try {
      const { was, undo: token } = await api.post<Was>(`/${what}/many`, { ids, values, ...(automations && { automations }) }), n = plural(was.length, ...WORDS[what])
      const undo = () => { const going = api.post(`/${what}/many`, { changes: was, undo: token }); if (was.length > 500) toast.promise(going, { loading: 'Taking it back', success: 'Taken back' }); going.catch(showError) }
      if (!was.length) toast('Nothing to change, they all have it already')
      else {
        const id = toast.success(`${field.label} ${empty ? 'emptied' : 'changed'} on ${n}`, { duration: 10_000, action: { label: 'Undo', onClick: undo } })
        if (deals) setTimeout(() => toast.dismiss(id), 6_000)
      }
      onDone()
    } catch (err) { showError(err); setBusy(false) }
  }
  return (
    <form className="contents" onSubmit={e => { e.preventDefault(); e.stopPropagation(); void save() }}>
      <DialogHeader><DialogTitle>Edit a field on {many}</DialogTitle><DialogDescription className="sr-only">Choose a field and its new value</DialogDescription></DialogHeader>
      <div className="space-y-3">
        <FieldSelect fields={fields} onSelect={choose}><Button type="button" variant="outline" role="combobox" aria-label="Field" className="w-full justify-between font-normal"><span className={field ? 'truncate' : 'text-muted-foreground'}>{field?.label ?? 'Choose a field'}</span><ChevronsUpDown className="opacity-50" /></Button></FieldSelect>
        {field && <div key={path} role="group" aria-label={field.label}>
          {path === 'contact.company_name' ? <CompanyPicker value={company?.id ?? null} name={company?.name ?? null} onChange={(id, name) => setValue(name ? { id, name } : null)} later />
            : path === 'contact.timezone' ? <TimezonePicker value={value as string | null} onSave={setValue} />
            : field.kind === 'longtext' ? <Textarea autoFocus rows={3} aria-label={field.label} placeholder="New value, or leave it blank to empty it" value={(value as string | null) ?? ''} onChange={e => setValue(e.target.value)} />
            : TYPED.includes(field.kind) ? <Input autoFocus autoComplete="off" aria-label={field.label} placeholder="New value, or leave it blank to empty it" inputMode={field.kind === 'number' || field.kind === 'money' ? 'decimal' : undefined} value={(value as string | null) ?? ''} onChange={e => setValue(e.target.value)} />
            : field.kind === 'checkbox' ? <FieldInput kind="select" options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} value={value} onChange={setValue} />
            : <FieldInput kind={field.kind as Exclude<typeof field.kind, 'time'>} options={field.options} value={value} onChange={setValue} required={required} />}
        </div>}
        {lost && <Input aria-label="Why they were lost" autoComplete="off" placeholder="Why? You can leave this empty" value={why} onChange={e => setWhy(e.target.value)} />}
        {field?.kind === 'multiselect' && !empty && <p className="text-[13px] text-muted-foreground">This takes the place of what was picked before.</p>}
        {heard && (
          <label className="flex cursor-pointer items-start gap-2 text-[13px]">
            <Checkbox className="mt-0.5" checked={starting} onCheckedChange={v => setStarting(v === true)} />
            <span className="min-w-0">{starts.length ? 'Also start the automations that listen for this' : goals.length ? 'Let automations go on after their goal' : 'Let automations that wait for this go on'}
              {starts.length > 0 && <span className="block text-muted-foreground">{names(starts)}{automations && what === 'contacts' && '. They start right away, and Undo does not stop them.'}</span>}
              {goals.length > 0 && <span className="block text-muted-foreground">This is the goal for {counts(goals)}. {automations ? 'They go on with what comes after it, messages too.' : 'It ends there for them, and nothing after it is sent.'}</span>}
              {waits.length > 0 && <span className="block text-muted-foreground">Something waits for this: {counts(waits)}. {automations ? 'Whoever it comes true for goes on, messages too.' : 'It ends there for whoever it comes true for, and nothing after it is sent.'}</span>}
            </span>
          </label>
        )}
      </div>
      <DialogFooter><Button type="button" variant="outline" onClick={onDone}>Cancel</Button><Button type="submit" disabled={!field || (required && empty) || busy}>{busy ? 'Changing' : field && empty && !required ? `Empty it on ${many}` : `Change ${many}`}</Button></DialogFooter>
    </form>
  )
}
