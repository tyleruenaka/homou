import { useMutation } from '@tanstack/react-query'
import { ChevronDown, CornerDownRight, Ellipsis, ImagePlus, Plus, Trash2, TriangleAlert, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { contactFields } from '@shared/fields'
import { byPoints, SAVES } from '@shared/form-kit/rules'
import type { FieldType, FormContent, FormEnd, FormField, FormOption, FormRule, FormStep } from '@shared/forms'
import type { CustomField } from '@shared/types'
import { FieldSelect } from '@/components/app/filter-builder'
import { Swatches } from '@/components/app/swatches'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { useMay } from '@/features/records/assign'
import { Stack } from '@/features/settings/calendar-rows'
import { api, showError } from '@/lib/api'
import { queryClient, useFieldSources } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { before, canAsk, dropEnd, dropStep, fieldsOf, FITS, hasOptions, insertField, hasPlaceholder, isQuestion, isStill, kindOfField, mayBeHalf, mostPoints, NEW_FIELD, newId, newOption, patchEnd, patchField, patchStep, spotAfter, stepName, ledTo } from './content'
import { useBuild } from './context'
import { pickPicture, pictureOf } from './picture'
import { cutsOf, rangeText, Ruler, withCuts } from './ranges'
import { RuleEditor } from './rules'
import { usePermission } from './shown'

const FAMILIES: FieldType[][] = [['text', 'longtext'], ['choice', 'choices', 'select'], ['rating', 'scale']]
const Part = ({ children, className }: { children: ReactNode; className?: string }) => <div className={cn('space-y-3 border-b px-4 py-4 last:border-b-0', className)}>{children}</div>
const Flip = ({ label, text, checked, disabled, onChange }: { label: string; text?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) => <label className="flex items-start justify-between gap-3"><span className="min-w-0"><span className="block">{label}</span>{text && <span className="block text-[13px] text-pretty text-muted-foreground">{text}</span>}</span><Switch className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={onChange} /></label>
function Fold({ title, open: start, children }: { title: string; open: boolean; children: ReactNode }) {
  return <Collapsible defaultOpen={start}><CollapsibleTrigger asChild><button type="button" className="group flex w-full items-center gap-1.5 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronDown className="size-4 -rotate-90 text-muted-foreground transition-transform group-data-[state=open]:rotate-0" />{title}</button></CollapsibleTrigger><CollapsibleContent className="pt-3">{children}</CollapsibleContent></Collapsible>
}
function Num({ label, value, onChange, min, placeholder }: { label: string; value: number | undefined; onChange: (n: number | undefined) => void; min?: number; placeholder?: string }) {
  return <Stack label={label}>{id => <Input id={id} type="number" min={min} className="h-8" placeholder={placeholder} value={value ?? ''} onChange={e => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />}</Stack>
}

export function Panel({ onClose, sheet }: { onClose: () => void; sheet?: boolean }) {
  const { form, content, selected, problems } = useBuild(), field = content.steps.flatMap(s => s.fields).find(f => f.id === selected), at = content.steps.findIndex(s => s.id === selected), end = content.ends.find(e => e.id === selected), wrong = selected && problems.get(selected)
  const title = field ? <TypeName field={field} /> : at >= 0 ? stepName(content, at) : end ? end.notFit ? 'For people who do not fit' : form.kind === 'quiz' ? 'Result' : 'What they see at the end' : 'How it looks', head = field || at >= 0 || end
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-1.5 pl-4"><h2 className="min-w-0 flex-1 truncate font-medium">{title}</h2>{(head || sheet) && <Button variant="ghost" size="icon-sm" aria-label="Close" className="text-muted-foreground" onClick={onClose}><X /></Button>}</div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {wrong && <p role="status" className="flex items-start gap-2 border-b px-4 py-3 text-[13px] text-pretty text-warning"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" />{wrong}</p>}
        {field ? <FieldPanel key={field.id} f={field} /> : at >= 0 ? <StepPanel key={selected} s={content.steps[at]} at={at} /> : end ? <EndPanel key={end.id} e={end} /> : <LookPanel />}
      </div>
    </>
  )
}
function TypeName({ field: f }: { field: FormField }) {
  const { edit } = useBuild(), family = FAMILIES.find(x => x.includes(f.type)), { icon: Icon, name } = kindOfField(f.type)
  if (!family) return <span className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" />{name}</span>
  const turn = (type: FieldType) => edit(c => patchField(c, f.id, { type, ...kindOfField(type).start, label: f.label, ...(!mayBeHalf(type) && { half: undefined }), ...(f.saveTo && !SAVES[type] && { saveTo: undefined }) }))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><button type="button" title="Change the kind of question" className="-ml-1.5 flex items-center gap-2 rounded-md px-1.5 py-0.5 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"><Icon className="size-4 text-muted-foreground" />{name}<ChevronDown className="size-3.5 text-muted-foreground" /></button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">{family.map(kindOfField).map(k => <DropdownMenuItem key={k.type} onSelect={() => { if (k.type !== f.type) turn(k.type) }}><k.icon />{k.name}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
}

function FieldPanel({ f }: { f: FormField }) {
  const { form, content, edit, remove } = useBuild(), set = (patch: Partial<FormField>, key = '') => edit(c => patchField(c, f.id, patch), key && `${key}:${f.id}`), quiz = form.kind === 'quiz', picks = quiz && content.by === 'picks', early = before(content, f.id)
  if (f.type === 'consent') return <><Part><Permission /></Part><Part><Only rule={f.showIf} fields={early} onChange={showIf => set({ showIf })} /></Part><Gone what="these boxes" onRemove={() => remove(f.id)} /></>
  return (
    <>
      {f.type === 'image' && <Part><Picture value={f.src} width={1200} onChange={src => set({ src })} /><Stack label="What it shows" help="Read out to people who cannot see it.">{id => <Input id={id} className="h-8" value={f.label} onChange={e => set({ label: e.target.value }, 'label')} />}</Stack></Part>}
      {f.type === 'hidden' && (
        <Part>
          <p className="text-[13px] text-pretty text-muted-foreground">Visitors never see this. It keeps where they came from, or a value you set.</p>
          <Stack label="What it is called for you">{id => <Input id={id} className="h-8" value={f.label} onChange={e => set({ label: e.target.value }, 'label')} />}</Stack>
          <Stack label="Name in the link" help={f.param ? `Taken from a link that ends in ?${f.param}=something` : undefined}>{id => <Input id={id} className="h-8" spellCheck={false} placeholder="ref" value={f.param ?? ''} onChange={e => set({ param: e.target.value.replace(/[^\w-]/g, '') || undefined }, 'param')} />}</Stack>
          <Stack label="Value when the link has none">{id => <Input id={id} className="h-8" value={f.value ?? ''} onChange={e => set({ value: e.target.value || undefined }, 'value')} />}</Stack>
        </Part>
      )}
      {hasOptions(f.type) && <Part><Options f={f} points={quiz && !picks} picks={picks} set={set} /></Part>}
      {f.type === 'yesno' && picks && <Part>{(['yes', 'no'] as const).map(id => <Stack key={id} label={id === 'yes' ? 'Yes belongs to' : 'No belongs to'}>{() => <Belongs label={id} value={f.options?.find(o => o.id === id)?.end} onChange={end => set({ options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }].map(o => ({ ...o, ...f.options?.find(x => x.id === o.id), ...(o.id === id && { end }) })) })} />}</Stack>)}</Part>}
      {picks && (f.type === 'rating' || f.type === 'scale') && <Part><p className="text-[13px] text-pretty text-muted-foreground">This does not count towards the result. For that, use "Pick one".</p></Part>}
      {f.type === 'yesno' && quiz && !picks && <Part><div className="grid grid-cols-2 gap-3">{(['yes', 'no'] as const).map(id => <Num key={id} label={`Points for ${id}`} placeholder="0" value={f.options?.find(o => o.id === id)?.points} onChange={points => set({ options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }].map(o => ({ ...o, ...f.options?.find(x => x.id === o.id), ...(o.id === id && { points }) })) }, `points-${id}`)} />)}</div></Part>}
      {f.type === 'phone' && <Part><Permission /></Part>}
      {isQuestion(f.type) && (
        <Part>
          <Flip label={f.type === 'accept' ? 'They have to tick it' : 'They have to answer'} checked={!!f.required} onChange={required => set({ required })} />
          {mayBeHalf(f.type) && <Flip label="Half width" text="Two of them stand next to each other." checked={!!f.half} onChange={half => set({ half })} />}
          {f.type === 'file' && <><Flip label="More than one" checked={!!f.many} onChange={many => set({ many })} /><Stack label="What they can add">{id => <Select value={f.accept ?? 'any'} onValueChange={v => set({ accept: v as FormField['accept'] })}><SelectTrigger id={id} size="sm" className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="any">Any file</SelectItem><SelectItem value="pictures">Pictures</SelectItem><SelectItem value="documents">Documents</SelectItem></SelectContent></Select>}</Stack></>}
          {f.type === 'rating' && <Stack label="How many stars">{id => <Select value={String(f.max ?? 5)} onValueChange={v => set({ max: Number(v) })}><SelectTrigger id={id} size="sm" className="w-full"><SelectValue /></SelectTrigger><SelectContent>{[3, 4, 5, 6, 7, 10].map(n => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent></Select>}</Stack>}
          {f.type === 'scale' && <><Stack label="Numbers">{id => <Select value={`${f.min ?? 0}-${f.max ?? 10}`} onValueChange={v => { const [min, max] = v.split('-').map(Number); set({ min, max }) }}><SelectTrigger id={id} size="sm" className="w-full"><SelectValue /></SelectTrigger><SelectContent>{[[0, 10], [1, 10], [1, 7], [1, 5]].map(([a, b]) => <SelectItem key={`${a}-${b}`} value={`${a}-${b}`}>{a} to {b}</SelectItem>)}</SelectContent></Select>}</Stack>
            <div className="grid grid-cols-2 gap-3"><Stack label="The lowest means">{id => <Input id={id} className="h-8" value={f.from ?? ''} onChange={e => set({ from: e.target.value }, 'from')} />}</Stack><Stack label="The highest means">{id => <Input id={id} className="h-8" value={f.to ?? ''} onChange={e => set({ to: e.target.value }, 'to')} />}</Stack></div></>}
        </Part>
      )}
      {isQuestion(f.type) && (
        <Part>
          <Stack label="Help text" help="A small line under the question.">{id => <Input id={id} className="h-8" value={f.help ?? ''} onChange={e => set({ help: e.target.value || undefined }, 'help')} />}</Stack>
          {hasPlaceholder(f.type) && <Stack label="Example in the box">{id => <Input id={id} className="h-8" value={f.placeholder ?? ''} onChange={e => set({ placeholder: e.target.value || undefined }, 'placeholder')} />}</Stack>}
          {(f.type === 'number' || f.type === 'choices') && <div className="grid grid-cols-2 gap-3"><Num label={f.type === 'number' ? 'Lowest' : 'Pick at least'} min={f.type === 'number' ? undefined : 1} placeholder="Any" value={f.min} onChange={min => set({ min }, 'min')} /><Num label={f.type === 'number' ? 'Highest' : 'Pick at most'} min={f.type === 'number' ? undefined : 1} placeholder="Any" value={f.max} onChange={max => set({ max }, 'max')} /></div>}
        </Part>
      )}
      {(SAVES[f.type] || f.type === 'address' || FITS[f.type]) && <Part><SaveTo f={f} set={set} /></Part>}
      {canAsk(f) && hasWays(f) && content.steps.length + content.ends.length > 2 && <Part><Fold title="Where each answer leads" open={content.steps.some(s => s.jumps?.some(j => j.rule.when.some(w => w.field === f.id)))}><Ways f={f} /></Fold></Part>}
      <Part><Only rule={f.showIf} fields={early} onChange={showIf => set({ showIf })} /></Part>
      <Gone what={isStill(f.type) ? 'this' : 'this question'} onRemove={() => remove(f.id)} />
    </>
  )
}
const Gone = ({ what, onRemove }: { what: string; onRemove: () => void }) => <Part><Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground hover:text-destructive" onClick={onRemove}><Trash2 />Delete {what}</Button></Part>
const Only = ({ rule, fields, onChange }: { rule: FormRule | null | undefined; fields: FormField[]; onChange: (rule: FormRule | null) => void }) => <Fold title="Only show it sometimes" open={!!rule?.when.length}><RuleEditor rule={rule} fields={fields} onChange={onChange} /></Fold>

function Belongs({ label, value, onChange, className }: { label: string; value: string | undefined; onChange: (end: string | undefined) => void; className?: string }) {
  const results = useBuild().content.ends.filter(e => !e.notFit)
  return <Select value={value ?? 'none'} onValueChange={v => onChange(v === 'none' ? undefined : v)}><SelectTrigger size="sm" aria-label={`The result "${label}" belongs to`} className={cn('w-full', !value && 'text-muted-foreground', className)}><SelectValue /></SelectTrigger><SelectContent className="max-w-80"><SelectItem value="none">No result</SelectItem>{results.map(e => <SelectItem key={e.id} value={e.id}>{e.title.trim() || 'Result without a title'}</SelectItem>)}</SelectContent></Select>
}
function Options({ f, points, picks, set }: { f: FormField; points: boolean; picks: boolean; set: (patch: Partial<FormField>, key?: string) => void }) {
  const options = f.options ?? [], patch = (id: string, change: Partial<FormOption>, key = '') => set({ options: options.map(o => (o.id === id ? { ...o, ...change } : o)) }, key && `${key}:${id}`), [fresh, setFresh] = useState<string | null>(null), pictures = f.type !== 'select'
  const add = () => { const o = newOption(''); setFresh(o.id); set({ options: [...options, o] }) }
  const paste = (e: React.ClipboardEvent, at: number) => { const lines = e.clipboardData.getData('text').split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean); if (lines.length < 2) return; e.preventDefault(); set({ options: options.toSpliced(at, options[at].label ? 0 : 1, ...lines.map(newOption)) }) }
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-[13px] font-medium"><span>Choices</span>{points && <span className="mr-8 font-normal text-muted-foreground">Points</span>}</div>
      <SortableList ids={options.map(o => o.id)} onReorder={ids => set({ options: ids.map(id => options.find(o => o.id === id)!) })}>
        <div className="space-y-1.5">
          {options.map((o, i) => (
            <SortableRow key={o.id} id={o.id} label={o.label || 'this choice'} className={cn('-ml-1.5 gap-1 bg-background', picks && 'flex-wrap pb-1')}>
              {o.image && <img src={o.image} alt="" className="size-8 shrink-0 rounded-md border object-cover" />}
              <Input aria-label={`Choice ${i + 1}`} autoFocus={fresh === o.id} className="h-8 min-w-0 flex-1" value={o.label} placeholder="Write a choice" onChange={e => patch(o.id, { label: e.target.value }, 'option')} onPaste={e => paste(e, i)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() } else if (e.key === 'Backspace' && !o.label && options.length > 1) { e.preventDefault(); setFresh(options[i - 1]?.id ?? null); set({ options: options.filter(x => x.id !== o.id) }) } }} />
              {points && <Input type="number" aria-label={`Points for ${o.label || `choice ${i + 1}`}`} className="h-8 w-16 shrink-0 tabular-nums" value={o.points ?? ''} placeholder="0" onChange={e => patch(o.id, { points: e.target.value === '' ? undefined : Number(e.target.value) }, 'points')} />}
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${o.label || `choice ${i + 1}`}`} className="shrink-0 text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {pictures && <DropdownMenuItem onSelect={() => pickPicture(file => void pictureOf(file, 480).then(image => image && patch(o.id, { image })))}><ImagePlus />{o.image ? 'Change the picture' : 'Add a picture'}</DropdownMenuItem>}
                  {o.image && <DropdownMenuItem onSelect={() => patch(o.id, { image: undefined })}><X />Remove the picture</DropdownMenuItem>}
                  <DropdownMenuItem variant="destructive" onSelect={() => set({ options: options.filter(x => x.id !== o.id) })}><Trash2 />Delete</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {picks && <span className="flex basis-full items-center gap-1.5 pr-7 pl-7"><CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" /><Belongs label={o.label || `choice ${i + 1}`} value={o.end} onChange={end => patch(o.id, { end })} className="h-7 min-w-0 flex-1" /></span>}
            </SortableRow>
          ))}
        </div>
      </SortableList>
      <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={add}><Plus />Add a choice</Button>
      <Flip label="Let them write their own" text={'Adds "Something else" with a box.'} checked={!!f.other} onChange={other => set({ other })} />
    </div>
  )
}

const NOT_HERE = ['contact.name', 'contact.first_name', 'contact.last_name', 'contact.email', 'contact.phone', 'contact.type', 'contact.timezone', 'contact.created_at', 'contact.last_activity_at']
function SaveTo({ f, set }: { f: FormField; set: (patch: Partial<FormField>) => void }) {
  const sources = useFieldSources(), all = contactFields(sources).filter(p => !p.filterOnly && !p.mergeOnly), own = SAVES[f.type], may = useMay()('setup')
  const make = useMutation({
    mutationFn: () => api.post<CustomField>('/fields', { object: 'contact', name: f.label.trim().replace(/[?:.\s]+$/, '').slice(0, 80) || kindOfField(f.type).name, type: NEW_FIELD[f.type], options: f.options?.map(o => o.label).filter(Boolean) ?? [] }),
    onSuccess: made => { queryClient.setQueryData<CustomField[]>(['fields'], old => old && (old.some(x => x.id === made.id) ? old : [...old, made])); set({ saveTo: `contact.${made.key}` }) }, onError: showError,
  })
  if (own || f.type === 'address') return <p className="text-[13px] text-pretty text-muted-foreground">Saved to the contact as {f.type === 'address' ? 'their address' : `"${all.find(p => p.path === own)?.label ?? kindOfField(f.type).name}"`}.</p>
  const place = all.find(p => p.path === f.saveTo), fits = all.filter(p => !NOT_HERE.includes(p.path) && FITS[f.type]!.includes(p.kind as never))
  return (
    <div className="space-y-2">
      <span className="block text-[13px] font-medium">Save the answer to</span>
      <div className="flex items-center gap-1">
        <FieldSelect fields={fits} onSelect={p => set({ saveTo: p.path })}><Button variant="outline" size="sm" className={cn('min-w-0 flex-1 justify-between font-normal', !place && 'text-muted-foreground')}><span className="truncate">{place?.label ?? (f.saveTo ? 'A field that was deleted' : 'Only with this answer')}</span><ChevronDown className="text-muted-foreground" /></Button></FieldSelect>
        {f.saveTo && <Button variant="ghost" size="icon-sm" aria-label="Only keep it with this answer" title="Only keep it with this answer" onClick={() => set({ saveTo: undefined })}><X /></Button>}
      </div>
      {!f.saveTo && <p className="text-[13px] text-pretty text-muted-foreground">Put it in a contact field to see it on the contact, filter by it and use it in messages.</p>}
      {!f.saveTo && may && <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" disabled={make.isPending} onClick={() => make.mutate()}><Plus />Make a new field</Button>}
    </div>
  )
}

const LINK = 'text-brand underline-offset-4 hover:underline'
function Permission() {
  const { content, edit, selected } = useBuild(), { state, own, aiCalls, mayAskAi, name } = usePermission(content), phone = fieldsOf(content).find(f => f.type === 'phone'), consent = fieldsOf(content).find(f => f.type === 'consent'), say = 'text-[13px] text-pretty text-muted-foreground'
  const setAiCalls = (on: boolean) => edit(c => (consent ? patchField(c, consent.id, { aiCalls: on }) : insertField(c, { id: newId('q'), type: 'consent', label: 'Text messages', aiCalls: on }, spotAfter(c, selected))))
  const askAi = mayAskAi && <Flip label="Ask about AI calls" text="Adds a box next to the ones for texts, so people can agree to calls by an AI voice." checked={aiCalls} onChange={setAiCalls} />
  if (!state) return null
  if (state === 'no_business') return <p className={say}>To ask whether you may text or make AI calls to people, this form has to say who you are. Add {name ? '' : <Link to="/settings/business#businessName" className={LINK}>the name of your business</Link>}{name ? '' : ' and '}<Link to="/settings/profile#ownerEmail" className={LINK}>your email</Link>, and the permission boxes show up here.</p>
  if (state === 'no_phone') return (
    <div className="space-y-2">
      <p className={say}>You have no number to text from yet, so nobody is asked whether you may text them. Once you have one, boxes for that are added here by themselves.</p>
      <Button variant="outline" size="sm" onClick={() => edit(c => insertField(c, { id: newId('q'), type: 'consent', label: 'Text messages' }, spotAfter(c, selected)))}><Plus />Add the boxes now</Button>
      {askAi}
    </div>
  )
  return (
    <div className="space-y-3 text-[13px]">
      <p className="text-pretty">{phone ? own ? 'Boxes on this form ask whether you may text them.' : 'Boxes below the phone number ask whether you may text them.' : 'These boxes ask whether you may text people. They need a phone number, so ask for one too.'} <span className="text-muted-foreground">Nobody has to tick them, and you can only text those who did. The words are the ones phone companies ask for.</span></p>
      {askAi}
      <Link to="/settings/widget" className={cn(LINK, 'inline-block')}>Change the words</Link>
    </div>
  )
}

const hasWays = (f: FormField) => ['select', 'choice', 'yesno'].includes(f.type)
type Place = { value: string; label: string }
function placesAfter(c: FormContent, stepId: string): { steps: Place[]; ends: Place[] } {
  const at = c.steps.findIndex(s => s.id === stepId)
  return { steps: c.steps.flatMap((s, i) => (i > at + 1 ? [{ value: s.id, label: stepName(c, i) }] : [])), ends: [{ value: 'send', label: 'Send it right away' }, ...c.ends.map(e => ({ value: e.id, label: e.title.trim() || 'Ending without a title' }))] }
}
function WhereTo({ label, value, places, onChange }: { label: string; value: string; places: ReturnType<typeof placesAfter>; onChange: (to: string) => void }) {
  return (
    <Select value={value || 'next'} onValueChange={onChange}>
      <SelectTrigger size="sm" aria-label={label} className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
      <SelectContent className="max-w-80"><SelectItem value="next">Go on as usual</SelectItem>{places.steps.length > 0 && <SelectGroup><SelectLabel>Skip ahead to</SelectLabel>{places.steps.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectGroup>}<SelectGroup><SelectLabel>End it here</SelectLabel>{places.ends.map(p => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
  )
}
const only = (rule: FormRule, field: string, value: string) => rule.when.length === 1 && rule.when[0].field === field && rule.when[0].op === 'is' && rule.when[0].value === value
function Ways({ f }: { f: FormField }) {
  const { content, edit } = useBuild(), step = content.steps.find(s => s.fields.some(x => x.id === f.id))!, places = placesAfter(content, step.id), answers = f.type === 'yesno' ? [['yes', 'Yes'], ['no', 'No']] : (f.options ?? []).map(o => [o.id, o.label || 'Without words'])
  const set = (value: string, to: string) => edit(c => { const s = c.steps.find(x => x.id === step.id)!, rest = (s.jumps ?? []).filter(j => !only(j.rule, f.id, value)); return patchStep(c, s.id, { jumps: to === 'next' ? rest : [...rest, { rule: { match: 'all', when: [{ field: f.id, op: 'is', value }] }, to }] }) })
  return <ul className="space-y-2.5">{answers.map(([value, label]) => <li key={value} className="space-y-1"><span className="block truncate text-[13px]">{label}</span><span className="flex items-center gap-1.5"><CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" /><WhereTo label={`After "${label}"`} value={step.jumps?.find(j => only(j.rule, f.id, value))?.to ?? 'next'} places={places} onChange={to => set(value, to)} /></span></li>)}</ul>
}

function StepPanel({ s, at }: { s: FormStep; at: number }) {
  const { content, edit, select } = useBuild(), set = (patch: Partial<FormStep>, key = '') => edit(c => patchStep(c, s.id, patch), key && `${key}:${s.id}`), jumps = s.jumps ?? [], places = placesAfter(content, s.id), known = [...before(content, s.id), ...s.fields.filter(canAsk)]
  return (
    <>
      <Part>
        <Stack label="Title" help="Shown above its questions. Leave it empty for none.">{id => <Input id={id} className="h-8" placeholder={`Step ${at + 1}`} value={s.title ?? ''} onChange={e => set({ title: e.target.value || undefined }, 'title')} />}</Stack>
        <Stack label="Line below it">{id => <Input id={id} className="h-8" value={s.text ?? ''} onChange={e => set({ text: e.target.value || undefined }, 'text')} />}</Stack>
      </Part>
      {(jumps.length > 0 || content.ends.length > 1 || at < content.steps.length - 2) && known.length > 0 && (
        <Part>
          <Fold title="Where it goes on" open={jumps.length > 0}>
            <div className="space-y-4">
              {jumps.map((j, i) => <div key={i} className="space-y-2"><RuleEditor rule={j.rule} fields={known} onChange={rule => set({ jumps: rule ? jumps.map((x, n) => (n === i ? { ...x, rule } : x)) : jumps.toSpliced(i, 1) })} /><span className="flex items-center gap-1.5"><CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" /><WhereTo label="Go to" value={j.to} places={places} onChange={to => set({ jumps: to === 'next' ? jumps.toSpliced(i, 1) : jumps.map((x, n) => (n === i ? { ...x, to } : x)) })} /></span></div>)}
              <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => { const f = known.at(-1)!; set({ jumps: [...jumps, { rule: { match: 'all', when: [{ field: f.id, op: 'filled', value: '' }] }, to: places.steps[0]?.value ?? 'send' }] }) }}><Plus />Skip ahead for some answers</Button>
            </div>
          </Fold>
        </Part>
      )}
      {at > 0 && <Part><Only rule={s.showIf} fields={before(content, s.id)} onChange={showIf => set({ showIf })} /></Part>}
      {content.steps.length > 1 && <Gone what="this step" onRemove={() => { select(null); edit(c => dropStep(c, s.id)) }} />}
    </>
  )
}

function EndPanel({ e }: { e: FormEnd }) {
  const { form, content, edit, select } = useBuild(), set = (patch: Partial<FormEnd>, key = '') => edit(c => patchEnd(c, e.id, patch), key && `${key}:${e.id}`), quiz = form.kind === 'quiz', picks = quiz && content.by === 'picks', led = ledTo(content, e.id), graded = content.ends.filter(x => !x.notFit), max = mostPoints(content), goes = e.redirect !== undefined
  return (
    <>
      {picks && !e.notFit && graded.length > 1 && (
        <Part>
          <div className="text-[13px]"><span className="font-medium">Who gets it</span><p className="text-pretty text-muted-foreground">{led.length ? 'Whoever picks these most often. When two results are equal, the one further up wins.' : 'No answer leads here yet. Click a question and say it for each answer.'}</p></div>
          {led.length > 0 && <ul className="space-y-1.5 text-[13px]">{led.map(({ field, option }) => <li key={field.id + option.id}><button type="button" onClick={() => select(field.id)} className="block w-full rounded text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"><span className="block truncate">{option.label || 'Without words'}</span><span className="block truncate text-xs text-muted-foreground">{field.label}</span></button></li>)}</ul>}
        </Part>
      )}
      {quiz && !picks && !e.notFit && graded.length > 1 && (
        <Part>
          <div className="text-[13px]"><span className="font-medium">Who gets it</span><p className="text-muted-foreground">{max >= graded.length ? `${rangeText(cutsOf(graded, max), graded.indexOf(e), max)} points. Drag the lines to change it.` : null}</p></div>
          <Ruler ends={graded} max={max} selected={e.id} onSelect={select} onCuts={cuts => edit(c => ({ ...c, ends: [...withCuts(graded, cuts), ...c.ends.filter(x => x.notFit)] }), 'cuts')} />
        </Part>
      )}
      {e.notFit && <Part><p className="text-[13px] text-pretty text-muted-foreground">For people you cannot help. They get here from "Where each answer leads" on a question. {content.steps.some(s => s.jumps?.some(j => j.to === e.id)) ? '' : 'No answer leads here yet.'}</p></Part>}
      <Part>
        <Stack label="After sending it">{id => (
          <Select value={goes ? 'site' : 'text'} onValueChange={v => set({ redirect: v === 'site' ? '' : undefined })}><SelectTrigger id={id} size="sm" className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="text">Show this message</SelectItem><SelectItem value="site">Go to a page of mine</SelectItem></SelectContent></Select>
        )}</Stack>
        {goes && <Stack label="Address to go to">{id => <Input id={id} autoFocus inputMode="url" spellCheck={false} className="h-8" placeholder="https://example.com/thanks" value={e.redirect} onChange={x => set({ redirect: x.target.value.trim() }, 'redirect')} onBlur={() => { if (e.redirect && !/^https?:\/\//i.test(e.redirect)) set({ redirect: `https://${e.redirect}` }) }} />}</Stack>}
      </Part>
      {!goes && (
        <Part>
          <Flip label="Button below it" checked={!!e.button} onChange={on => set({ button: on ? { label: 'Book a time', url: '' } : undefined })} />
          {e.button && <><Stack label="Words on it">{id => <Input id={id} className="h-8" value={e.button!.label} onChange={x => set({ button: { ...e.button!, label: x.target.value } }, 'button')} />}</Stack><Stack label="Where it goes" help="A page, a booking link, or tel: with a number.">{id => <Input id={id} inputMode="url" spellCheck={false} className="h-8" placeholder="https://example.com" value={e.button!.url} onChange={x => set({ button: { ...e.button!, url: x.target.value.trim() } }, 'url')} />}</Stack></>}
          <Picture value={e.image} width={1000} onChange={image => set({ image })} />
        </Part>
      )}
      {(e.notFit || graded.length > 1) && <Gone what={quiz && !e.notFit ? 'this result' : 'this ending'} onRemove={() => { select(null); edit(c => { const next = dropEnd(c, e.id), rest = next.ends.filter(x => !x.notFit); return quiz && !e.notFit ? { ...next, ends: [...withCuts(rest, rest.length > 1 ? cutsOf(rest.map((x, i) => (i ? x : { ...x, from: 0 })), max) : []), ...next.ends.filter(x => x.notFit)] } : next }) }} />}
    </>
  )
}

function Picture({ value, width, onChange }: { value: string | undefined; width: number; onChange: (src: string | undefined) => void }) {
  const pick = () => pickPicture(file => void pictureOf(file, width).then(src => src && onChange(src)))
  return value ? <div className="flex items-center gap-3"><img src={value} alt="" className="h-14 w-20 rounded-md border object-cover" /><Button variant="outline" size="sm" onClick={pick}>Change</Button><Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => onChange(undefined)}>Remove</Button></div>
    : <Button variant="outline" size="sm" onClick={pick}><ImagePlus />Choose a picture</Button>
}

function Choice<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: [T, string][]; onChange: (v: T) => void }) {
  return <div className="space-y-1.5"><span className="block text-[13px] font-medium">{label}</span><ToggleGroup type="single" variant="outline" size="sm" aria-label={label} value={value} onValueChange={v => { if (v) onChange(v as T) }} className="w-full">{choices.map(([k, text]) => <ToggleGroupItem key={k} value={k} className="flex-1 px-2 font-normal data-[state=on]:font-medium">{text}</ToggleGroupItem>)}</ToggleGroup></div>
}
function LookPanel() {
  const { form, content, edit } = useBuild(), look = content.look, set = (patch: Partial<typeof look>, key = '') => edit(c => ({ ...c, look: { ...c.look, ...patch } }), key)
  return (
    <>
      <Part>
        <div className="space-y-2"><span className="block text-[13px] font-medium">Color</span><div className="flex flex-wrap items-center gap-2"><Swatches value={look.color} onChange={color => set({ color })} /></div>
          <label className="relative inline-flex h-7 cursor-pointer items-center gap-2 rounded-full border pr-3 pl-1 text-[13px] focus-within:ring-2 focus-within:ring-ring"><span className="size-5 rounded-full border" style={{ background: look.color }} />Your own<input type="color" aria-label="Your own color" value={look.color} onChange={e => set({ color: e.target.value }, 'color')} className="absolute inset-0 size-full cursor-pointer opacity-0" /></label></div>
        <Choice label="Corners" value={look.corners} choices={[['sharp', 'Sharp'], ['soft', 'Soft'], ['round', 'Round']]} onChange={corners => set({ corners })} />
        <Choice label="Light or dark" value={look.theme} choices={[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Automatic']]} onChange={theme => set({ theme })} />
        <Choice label="Names of the boxes" value={look.labels} choices={[['above', 'Above'], ['inside', 'Inside']]} onChange={labels => set({ labels })} />
        <p className="text-[13px] text-pretty text-muted-foreground">On a website you made here it takes the colors and fonts of that website.</p>
      </Part>
      <Part>
        <Flip label="One question at a time" text="People answer more, because each screen is short." checked={content.one} onChange={one => edit(c => ({ ...c, one }))} />
        {(content.one || content.steps.length > 1) && <Flip label="Show how far they are" checked={content.progress} onChange={progress => edit(c => ({ ...c, progress }))} />}
        {byPoints(form.kind, content) && <Flip label="Show the points at the end" checked={content.showScore} onChange={showScore => edit(c => ({ ...c, showScore }))} />}
      </Part>
    </>
  )
}
