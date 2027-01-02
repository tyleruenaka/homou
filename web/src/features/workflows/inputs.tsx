import { ChevronRight, Paperclip, Plus, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { knowledgeFields, type FieldDef } from '@shared/fields'
import type { DayKey, Schedule } from '@shared/types'
import { eachStep, isSwitchedOn, outputsBefore, stepDef, unfinished, type ConfigField, type Duration, type ExtractField, type FieldValue, type KeyValue } from '@shared/workflows'
import { FieldSelect, FilterBuilder } from '@/components/app/filter-builder'
import { MergeField } from '@/components/app/merge-field'
import { MultiSelect } from '@/components/app/multi-select'
import { PeopleSelect } from '@/components/app/person'
import { TagSelect } from '@/components/app/tags'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AgentMark } from '@/features/ai/agent-face'
import { EmailEditor } from '@/features/conversations/email-editor'
import { FilePicker } from '@/features/files/file-picker'
import { ModelPicker } from '@/features/models/picker'
import { SendFrom, useCanPick } from '@/features/phone/numbers'
import { useResults } from '@/features/phone/results'
import { PICTURE, useFiles } from '@/features/files/files'
import { useCalendars, usePipelines, useTeam, useKnowledgeList, useValues } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AccountsInput } from './accounts-input'
import { useBuilder } from './context'
import { useAgents, useConditionFields, useForms, useSmartLists, useWorkflows } from './data'
import { DAY_NAMES, DAYS, stepTitle } from './describe'
import { find } from './graph'
import { NotifyTo, GiveInput, TextFrom, WhoInput } from './team-inputs'

type Config = Record<string, any>
type Where = { triggerId?: string; stepId?: string }
/** `action` sits next to the label. */
export type InputProps = { field: ConfigField; config: Config; set: (patch: Config, key?: string) => void; at: Where; action?: ReactNode }
const NONE = '__none'

/** One setting of a step or trigger, with the control its type calls for. */
export function ConfigInput(props: InputProps) {
  const { field: f, config, set, at } = props, { problems } = useBuilder(), id = `cfg-${f.key}`, value = config[f.key]
  const { data: pipelines } = usePipelines(), form = useForms().data?.find(x => x.id === config.formId)
  const canPick = useCanPick(f.input === 'phone_numbers' ? value : undefined), team = useTeam().length > 0
  // With a team, "From" has the numbers too.
  if (f.input === 'phone_numbers' && (team || !canPick)) return null
  // With a single pipeline there is nothing to choose, and the stage already says which one it is.
  if (f.input === 'pipeline' && pipelines?.length === 1) return null
  if ((f.input === 'form_end' && value == null && (form?.ends?.length ?? 0) < 2) || (f.input === 'form_score' && value == null && form?.kind !== 'quiz')) return null
  if (f.input === 'toggle') return (
    <div className="flex items-start justify-between gap-3">
      <Label htmlFor={id} className="leading-snug font-normal">{f.label}</Label>
      <Switch id={id} size="sm" className="mt-0.5" checked={isSwitchedOn(config, f.key)} onCheckedChange={v => set({ [f.key]: v })} />
    </div>
  )
  const needed = problems.get(at.stepId ?? at.triggerId ?? '')?.includes(emptyText(f))
  return <Row id={id} label={f.label} needed={needed} optional={!f.required && OPTIONAL.includes(f.input)} help={f.help} action={props.action}><Control {...props} id={id} /></Row>
}
const OPTIONAL: ConfigField['input'][] = ['text', 'longtext', 'html', 'url', 'key_values', 'accounts']
/** How the catalog words a required setting that is blank. It is shown at the setting itself. */
export const emptyText = (f: Pick<ConfigField, 'label'>) => `"${f.label}" is empty`
export function Row({ id, label, needed, optional, help, action, children }: { id?: string; label: ReactNode; needed?: boolean; optional?: boolean; help?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex h-5 items-center justify-between"><Label htmlFor={id}>{label}{needed && <span className="ml-1.5 text-xs font-normal text-warning">Needed</span>}</Label>{action ?? (optional && <span className="text-xs text-muted-foreground">Optional</span>)}</div>
      {children}
      {help && <p className="text-xs text-pretty text-muted-foreground">{help}</p>}
    </div>
  )
}

/** What most people never touch. Folded away until one of them is set. */
export function More({ startOpen, children }: { startOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />More options</CollapsibleTrigger>
      <CollapsibleContent className="space-y-5 pt-4">{children}</CollapsibleContent>
    </Collapsible>
  )
}

function Control({ field: f, config, set, at, id }: InputProps & { id: string }) {
  const { graph } = useBuilder(), value = config[f.key]
  const { data: knowledge } = useKnowledgeList(), isAi = stepDef(find(graph, at.stepId ?? null)?.step.type ?? '')?.ai
  const earlier = at.stepId ? [...outputsBefore(graph, at.stepId), ...(isAi ? knowledgeFields({ knowledge }) : [])] : undefined
  const type = (v: unknown) => set({ [f.key]: v }, f.key), pick = (v: unknown) => set({ [f.key]: v })
  switch (f.input) {
    case 'longtext': return f.merge ? <MergeField id={id} value={value ?? ''} onChange={type} placeholder={f.placeholder} extra={earlier} className={cn('[&_textarea]:max-h-80', (f.key === 'body' || f.key === 'prompt') && '[&_textarea]:min-h-24')} /> : <Textarea id={id} rows={3} value={value ?? ''} placeholder={f.placeholder} onChange={e => type(e.target.value)} />
    case 'html': return <EmailEditor value={value ?? ''} onChange={type} extraFields={earlier} compact />
    case 'number': case 'money': case 'form_score': return <Input id={id} type="number" inputMode="numeric" className="w-28" value={value ?? ''} placeholder={f.placeholder} onChange={e => type(e.target.value === '' ? undefined : Number(e.target.value))} />
    case 'time': return <Input id={id} type="time" className="w-36" value={value ?? ''} onChange={e => type(e.target.value)} />
    case 'model': return <ModelPicker id={id} value={value ?? f.default} onChange={pick} use={find(graph, at.stepId)?.step.type === 'ai_research' ? 'tools' : 'words'} follows={['smart', 'fast']} />
    case 'select': return <Choose id={id} value={value ?? f.default} options={f.options ?? []} onChange={pick} />
    case 'tag': case 'tags': return <TagSelect id={id} value={f.input === 'tag' ? [value].filter(Boolean) : value ?? []} onChange={ids => pick(f.input === 'tag' ? ids.at(-1) : ids)} placeholder={f.required ? 'Choose tags' : 'Any tag'} />
    case 'pipeline': case 'stage': return <PipelineOrStage field={f} config={config} set={set} id={id} />
    case 'form': return <Entity kind="form" id={id} value={value} onChange={v => set({ [f.key]: v, endId: undefined, scoreFrom: undefined, scoreTo: undefined })} required={!!f.required} at={at} />
    case 'form_end': return <FormEnd id={id} formId={config.formId} value={value} onChange={pick} />
    case 'calendar': case 'workflow': case 'agent': case 'custom_value': case 'smart_list': case 'step': return <Entity kind={f.input} id={id} value={value} onChange={pick} required={!!f.required} at={at} />
    case 'duration': return <DurationInput id={id} value={value} onChange={type} zero={!f.required} />
    case 'days': return <DaysInput value={value} onChange={pick} />
    case 'fields': case 'date_field': return <Fields field={f} value={value} onChange={pick} at={at} />
    case 'field_values': return <FieldValues value={value ?? []} onChange={type} at={at} extra={earlier} />
    case 'extract_fields': return <ExtractFields value={value ?? []} onChange={type} at={at} />
    case 'key_values': return <KeyValues value={value ?? []} onChange={type} extra={earlier} />
    case 'schedule': return <ScheduleInput value={value} onChange={type} />
    case 'files': return <Files value={value ?? []} onChange={ids => pick(ids.length ? ids : undefined)} pictures={f.pictures} />
    case 'phone_numbers': return <SendFrom id={id} value={value} onChange={pick} />
    case 'accounts': return <AccountsInput label={f.label} value={value ?? []} onChange={ids => pick(ids.length ? ids : undefined)} />
    case 'call_results': return <ResultSelect id={id} value={value ?? []} onChange={pick} />
    case 'conditions': return <Conditions value={value} onChange={type} at={at} />
    case 'give': return <GiveInput id={id} value={value} onChange={type} stepId={at.stepId} />
    case 'who': case 'person': return <WhoInput id={id} value={value} onChange={type} one={f.input === 'person'} none={f.key === 'names'} stepId={at.stepId} />
    case 'notify_to': return <NotifyTo id={id} config={config} set={set} stepId={at.stepId} />
    case 'send_as': return <TextFrom id={id} value={value} numbers={config.fromNumbers} onChange={set} />
    case 'people': return <PeopleSelect value={value ?? []} onChange={ids => pick(ids.length ? ids : undefined)} everyone={false} placeholder="Any teammate" aria-label={f.label} />
    default: return f.merge ? <MergeField id={id} multiline={false} value={value ?? ''} onChange={type} placeholder={f.placeholder} extra={earlier} /> : <Input id={id} type={f.input === 'url' ? 'url' : 'text'} value={value ?? ''} placeholder={f.placeholder} onChange={e => type(e.target.value)} />
  }
}

/** Several ways a call can have gone. One that was removed since says so, and can only be taken out. */
export function ResultSelect({ id, value, onChange, ...field }: { id?: string; value: string[]; onChange: (ids: string[]) => void; 'aria-label'?: string }) {
  const all = useResults(), options = all.filter(r => (!r.gone && !r.off) || value.includes(r.id)).map(r => ({ value: r.id, label: r.gone ? `${r.name}, removed` : r.name }))
  return <MultiSelect id={id} {...field} options={options} value={value} onChange={onChange} placeholder="Choose results" className={cn('w-full', all.some(r => r.gone && value.includes(r.id)) && 'text-destructive')} />
}

export function Conditions({ value, onChange, at, addLabel }: { value: any; onChange: (v: unknown) => void; at: Where; addLabel?: string }) {
  const { graph } = useBuilder()
  return <div><FilterBuilder value={value} onChange={onChange} fields={useConditionFields(graph, at)} addLabel={addLabel} />{unfinished(value) && <p className="mt-1 text-xs text-warning">Every condition needs a value.</p>}</div>
}

function Choose({ id, value, options, onChange, placeholder = 'Choose', none }: { id?: string; value: string | undefined; options: { value: string; label: string; icon?: ReactNode }[]; onChange: (v: string | undefined) => void; placeholder?: string; none?: string }) {
  const gone = value && !options.some(o => o.value === value)
  return (
    <Select value={value || (none ? NONE : '')} onValueChange={v => onChange(v === NONE ? undefined : v)}>
      <SelectTrigger id={id} className={cn('w-full', gone && 'text-destructive')}><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent position="popper">
        {none && <SelectItem value={NONE}>{none}</SelectItem>}
        {gone && <SelectItem value={value} disabled>This was deleted</SelectItem>}
        {options.map(o => <SelectItem key={o.value} value={o.value}>{o.icon}{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}
function Files({ value, onChange, pictures }: { value: string[]; onChange: (ids: string[]) => void; pictures?: boolean }) {
  const { rows } = useFiles(), [open, setOpen] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {rows && value.map(id => {
        const name = rows.find(f => f.id === id)?.name ?? 'Deleted file'
        return <span key={id} className="flex h-6 max-w-full items-center gap-1 rounded-md border bg-background pr-0.5 pl-2 text-xs"><span className="truncate">{name}</span><Button variant="ghost" size="icon-xs" className="size-5 text-muted-foreground" aria-label={`Remove ${name}`} onClick={() => onChange(value.filter(v => v !== id))}><X /></Button></span>
      })}
      <Button variant="outline" size="xs" className="text-muted-foreground" onClick={() => setOpen(true)}><Paperclip />{value.length ? 'Add' : pictures ? 'Attach a picture' : 'Attach a file'}</Button>
      <FilePicker open={open} onOpenChange={setOpen} onPick={files => {
        const fit = files.filter(f => !pictures || PICTURE.test(f.mime))
        if (fit.length < files.length) toast('Texts can only carry JPG, PNG or GIF pictures')
        onChange([...new Set([...value, ...fit.map(f => f.id)])])
      }} />
    </div>
  )
}
function PipelineOrStage({ field: f, config, set, id }: Omit<InputProps, 'at'> & { id: string }) {
  const { data: pipelines = [] } = usePipelines()
  if (f.input === 'pipeline') return <Choose id={id} value={config[f.key]} options={pipelines.map(p => ({ value: p.id, label: p.name }))} none={f.required ? undefined : 'Any pipeline'} placeholder="Choose a pipeline"
    // The old stages do not exist in the new pipeline.
    onChange={v => set({ [f.key]: v, ...('stageId' in config && { stageId: undefined }), ...('fromStageId' in config && { fromStageId: undefined }) })} />
  const from = pipelines.filter(p => !config.pipelineId || p.id === config.pipelineId)
  return <Choose id={id} value={config[f.key]} none={f.required ? undefined : 'Any stage'} placeholder="Choose a stage" options={from.flatMap(p => p.stages.map(s => ({ value: s.id, label: from.length > 1 ? `${p.name}: ${s.name}` : s.name })))}
    onChange={v => set({ [f.key]: v, ...(v && { pipelineId: pipelines.find(p => p.stages.some(s => s.id === v))?.id }) })} />
}

function FormEnd({ id, formId, value, onChange }: { id: string; formId: string; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const { data: forms } = useForms()
  return <Choose id={id} value={forms ? value : undefined} none="Any result" options={forms?.find(f => f.id === formId)?.ends?.map(e => ({ value: e.id, label: e.title || 'Without a title' })) ?? []} onChange={onChange} />
}

const ENTITY = {
  form: { choose: 'Choose a form', any: 'Any form', empty: 'No forms yet', to: '/forms' },
  calendar: { choose: 'Choose a calendar', any: 'Any calendar', empty: 'No calendars yet', to: '/settings/calendars' }, workflow: { choose: 'Choose an automation', any: 'Any other one', empty: 'No other automations yet', to: '/workflows' }, agent: { choose: 'Choose an agent', any: 'None', empty: 'No AI agents yet', to: '/agents' },
  custom_value: { choose: 'Choose a value', any: 'None', empty: 'No custom values yet', to: '/settings/values' }, smart_list: { choose: 'Choose a list', any: 'No list, run on its own', empty: 'No lists yet. Save a filter in Contacts first', to: '/contacts' }, step: { choose: 'Choose a step', any: 'None', empty: 'No other steps yet', to: null },
}
function Entity({ kind, id, value, onChange, required, at }: { kind: keyof typeof ENTITY; id: string; value: string | undefined; onChange: (v: string | undefined) => void; required: boolean; at: Where }) {
  const { graph, workflowId, names } = useBuilder(), text = ENTITY[kind]
  const calendars = useCalendars().data, workflows = useWorkflows().data, agents = useAgents().data, values = useValues().data, lists = useSmartLists().data, forms = useForms().data, team = useTeam()
  const steps: { value: string; label: string }[] = []
  // Names repeat, so a step is also told apart by its place in the list.
  let n = 0
  if (kind === 'step') eachStep(graph.steps, s => { n++; if (s.id !== at.stepId) steps.push({ value: s.id, label: `${n}. ${stepTitle(s, graph, names)}` }) })
  const rows = (list: { id: string; name: string }[] | undefined) => list?.map(r => ({ value: r.id, label: r.name }))
  const options = { form: rows(forms), calendar: rows(calendars), workflow: rows(workflows?.filter(w => w.id !== workflowId)), agent: agents?.map(a => ({ value: a.id, label: a.name, icon: <AgentMark id={a.id} /> })), smart_list: rows(lists), custom_value: values?.map(v => ({ value: v.key, label: v.name })), step: steps }[kind]
  if (options && !options.length && !value) return <p className="text-[13px] text-muted-foreground">{text.empty}. {text.to && <Link to={text.to} className="text-brand underline-offset-4 hover:underline">Make one</Link>}</p>
  const chosen = (v: string | undefined) => {
    if (kind === 'smart_list' && team.length && lists?.find(l => l.id === v)?.memberId) toast('Your team sees this list from now on', { description: 'An automation uses it.' })
    onChange(v)
  }
  return <Choose id={id} value={options ? value : undefined} options={options ?? []} onChange={chosen} none={required ? undefined : text.any} placeholder={text.choose} />
}

export function DurationInput({ id, value, onChange, zero }: { id?: string; value: Duration | undefined; onChange: (v: Duration) => void; /** Right away is an answer too. */ zero?: boolean }) {
  const d = value ?? { amount: 1, unit: 'days' }
  return (
    <div className="flex gap-2">
      <Input id={id} type="number" min={zero ? 0 : 1} className="w-20" value={d.amount || (zero ? 0 : '')} onChange={e => onChange({ ...d, amount: Number(e.target.value) })} />
      <Select value={d.unit} onValueChange={unit => onChange({ ...d, unit: unit as Duration['unit'] })}>
        <SelectTrigger className="w-32" aria-label="Unit"><SelectValue /></SelectTrigger>
        <SelectContent>{(['minutes', 'hours', 'days', 'weeks'] as const).map(u => <SelectItem key={u} value={u}>{d.amount === 1 ? u.slice(0, -1) : u}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  )
}
export function DaysInput({ value, onChange }: { value: DayKey[] | undefined; onChange: (days: DayKey[]) => void }) {
  return (
    <ToggleGroup type="multiple" variant="outline" size="sm" className="w-full" value={value ?? []} onValueChange={v => onChange(DAYS.filter(d => v.includes(d)))}>
      {DAYS.map(d => <ToggleGroupItem key={d} value={d} aria-label={DAY_NAMES[d]} title={DAY_NAMES[d]} className="flex-1 px-0 text-xs data-[state=on]:bg-foreground data-[state=on]:text-background">{DAY_NAMES[d].slice(0, 2)}</ToggleGroupItem>)}
    </ToggleGroup>
  )
}
function ScheduleInput({ value, onChange }: { value: Schedule | undefined; onChange: (s: Schedule) => void }) {
  const s: Schedule = value ?? { every: 'day', time: '09:00' }, set = (patch: Partial<Schedule>) => onChange({ ...s, ...patch })
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Choose value={s.every} options={[{ value: 'hour', label: 'Every hour' }, { value: 'day', label: 'Every day' }, { value: 'week', label: 'Every week' }, { value: 'month', label: 'Every month' }]} onChange={every => set({ every: every as Schedule['every'] })} />
        {s.every !== 'hour' && <Input type="time" aria-label="At" className="w-32 shrink-0" value={s.time ?? '09:00'} onChange={e => set({ time: e.target.value })} />}
      </div>
      {s.every === 'week' && <Choose value={s.day ?? 'mon'} options={DAYS.map(d => ({ value: d, label: `On ${DAY_NAMES[d]}` }))} onChange={day => set({ day: day as DayKey })} />}
      {s.every === 'month' && <Choose value={String(s.dayOfMonth ?? 1)} options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `On day ${i + 1}` }))} onChange={d => set({ dayOfMonth: Number(d) })} />}
      {s.every === 'day' && <Label className="gap-2 font-normal"><Switch size="sm" checked={!!s.weekdaysOnly} onCheckedChange={v => set({ weekdaysOnly: v })} />Monday to Friday only</Label>}
    </div>
  )
}

const LOCKED = ['contact.created_at', 'contact.last_activity_at', 'company.created_at', 'opportunity.created_at']
const RECORDS = /^(contact|company|opportunity)\./
/** Fields a step can write to. */
const useWritable = (at: Where) => { const { graph } = useBuilder(); return useConditionFields(graph, at).filter(f => RECORDS.test(f.path) && !f.filterOnly && !f.mergeOnly && !LOCKED.includes(f.path)) }

function Fields({ field: f, value, onChange, at }: { field: ConfigField; value: any; onChange: (v: unknown) => void; at: Where }) {
  const { graph, names } = useBuilder(), all = useConditionFields(graph, at).filter(x => !x.mergeOnly), writable = useWritable(at)
  if (f.input === 'fields') return <MultiSelect options={writable.filter(x => x.path.startsWith('contact.')).map(x => ({ value: x.path, label: x.label, group: x.folder }))} value={value ?? []} onChange={onChange} placeholder="Any field" />
  const dates = all.filter(x => x.kind === 'date' && !x.filterOnly && (at.stepId || x.path.startsWith('contact.')))
  return <FieldSelect fields={dates} onSelect={x => onChange(x.path)}><Button variant="outline" className={cn('w-full justify-start font-normal', !value && 'text-muted-foreground')}>{value ? names.field(value)?.label ?? 'This was deleted' : 'Choose a date'}</Button></FieldSelect>
}

function FieldValues({ value, onChange, at, extra }: { value: FieldValue[]; onChange: (v: FieldValue[]) => void; at: Where; extra?: FieldDef[] }) {
  const fields = useWritable(at), setAt = (i: number, v: string) => onChange(value.with(i, { ...value[i], value: v }))
  return (
    <div className="space-y-2">
      {value.map((row, i) => {
        const def = fields.find(f => f.path === row.field)
        return (
          <Box key={i} title={def?.label ?? 'Field no longer exists'} onRemove={() => onChange(value.toSpliced(i, 1))}>
            {def?.kind === 'multiselect' ? <MultiSelect options={def.options ?? []} value={row.value ? row.value.split(', ') : []} onChange={v => setAt(i, v.join(', '))} placeholder="Empty" />
              : def?.kind === 'select' || def?.kind === 'checkbox' ? <Choose value={row.value} options={def.options ?? [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} none="Empty" onChange={v => setAt(i, v ?? '')} />
              : <MergeField multiline={def?.kind === 'longtext'} rows={3} value={row.value} onChange={v => setAt(i, v)} extra={extra} placeholder={def?.kind === 'date' ? '2027-01-31' : 'Leave empty to clear it'} />}
          </Box>
        )
      })}
      <FieldSelect fields={fields.filter(f => !value.some(v => v.field === f.path))} onSelect={f => onChange([...value, { field: f.path, value: '' }])}><Button variant="outline" size="sm" className="text-muted-foreground"><Plus />{value.length ? 'Another field' : 'Choose a field'}</Button></FieldSelect>
    </div>
  )
}
function Box({ title, onRemove, children }: { title: ReactNode; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-2">
      <div className="flex min-h-6 items-center justify-between gap-2 text-[13px]"><div className="min-w-0 flex-1 truncate font-medium">{title}</div><Button variant="ghost" size="icon-xs" aria-label="Remove" className="text-muted-foreground" onClick={onRemove}><X /></Button></div>
      {children}
    </div>
  )
}
const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
function ExtractFields({ value, onChange, at }: { value: ExtractField[]; onChange: (v: ExtractField[]) => void; at: Where }) {
  const { graph, names } = useBuilder(), fields = useWritable(at)
  const setAt = (i: number, patch: Partial<ExtractField>) => onChange(value.with(i, { ...value[i], ...patch }))
  const rename = (i: number, label: string) => {
    // Later steps may already use it by its key, so it only follows the label until then.
    const used = value[i].key && JSON.stringify(graph).includes(`steps.${at.stepId}.${value[i].key}`)
    let key = slug(label), n = 2
    while (value.some((f, x) => x !== i && f.key === key)) key = `${slug(label)}_${n++}`
    setAt(i, used ? { label } : { label, key })
  }
  return (
    <div className="space-y-2">
      {value.map((f, i) => (
        <Box key={i} onRemove={() => onChange(value.toSpliced(i, 1))} title={<Input aria-label="What to find" autoFocus={!f.label} className="h-7 bg-background" placeholder="What to find, like Budget" value={f.label} onChange={e => rename(i, e.target.value)} />}>
          <Input aria-label="Hint for AI" className="h-7 bg-background text-[13px]" placeholder="Hint for AI (optional)" value={f.hint ?? ''} onChange={e => setAt(i, { hint: e.target.value })} />
          <div className="flex items-center gap-1 text-[13px]"><span className="text-muted-foreground">Save to</span>
            <FieldSelect fields={fields} onSelect={x => setAt(i, { saveTo: x.path })}><Button variant="ghost" size="xs" className="min-w-0 truncate">{f.saveTo ? names.field(f.saveTo)?.label ?? 'This was deleted' : 'nowhere, just use it below'}</Button></FieldSelect>
            {f.saveTo && <Button variant="ghost" size="icon-xs" aria-label="Do not save it" className="text-muted-foreground" onClick={() => setAt(i, { saveTo: undefined })}><X /></Button>}
          </div>
        </Box>
      ))}
      <Button variant="outline" size="sm" className="text-muted-foreground" onClick={() => onChange([...value, { key: '', label: '' }])}><Plus />{value.length ? 'Another detail' : 'Add a detail'}</Button>
    </div>
  )
}
function KeyValues({ value, onChange, extra }: { value: KeyValue[]; onChange: (v: KeyValue[]) => void; extra?: FieldDef[] }) {
  return (
    <div className="space-y-2">
      {value.map((row, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <Input aria-label="Name" placeholder="Name" className="w-28 shrink-0" value={row.key} onChange={e => onChange(value.with(i, { ...row, key: e.target.value }))} />
          <MergeField multiline={false} className="min-w-0 flex-1" placeholder="Value" value={row.value} onChange={v => onChange(value.with(i, { ...row, value: v }))} extra={extra} />
          <Button variant="ghost" size="icon-xs" aria-label="Remove" className="mt-1.5 text-muted-foreground" onClick={() => onChange(value.toSpliced(i, 1))}><X /></Button>
        </div>
      ))}
      <Button variant="outline" size="sm" className="text-muted-foreground" onClick={() => onChange([...value, { key: '', value: '' }])}><Plus />Add</Button>
    </div>
  )
}
