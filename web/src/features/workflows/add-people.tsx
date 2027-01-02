import { useQuery } from '@tanstack/react-query'
import { set, startOfTomorrow } from 'date-fns'
import { ArrowRight, Building2, Check, ChevronDown, CircleCheck, FileSpreadsheet, Plus, Users, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { PeopleImport, PeopleInput } from '@shared/campaigns'
import { decodeCsv, readCsv, type Sheet, type Target } from '@shared/csv'
import { byFolder } from '@shared/fields'
import type { CompanyView, ContactView, FileRow, SmartListView, WorkflowGraph } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { eachStep, emailSteps, wordingsOf, type Duration } from '@shared/workflows'
import { ContactAvatar } from '@/components/app/contact'
import { DateTimePicker } from '@/components/app/date-time'
import { MultiSelect } from '@/components/app/multi-select'
import { EmptyState } from '@/components/app/page'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { useSmartLists } from '@/features/contacts/smart-lists'
import { useExports } from '@/features/leads/data'
import { useGoesTo } from '@/features/records/assign'
import { api, qs, showError } from '@/lib/api'
import { dateTime, phoneText, plural, shortWhen } from '@/lib/format'
import { at } from '@/lib/place'
import { useAccount, useContactSearch, useFields } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { useWorkflow, useWorkflows } from './data'
import { durationText } from './describe'
import { fillLocally, midSentence, plain, VAR, varKey } from './email-text'
import { DurationInput } from './inputs'
import { asRecord, leadTargets, planColumns, toLeads, type Goes } from './lead-csv'
import { CampaignBadge, StateBadge } from './parts'
import { addPeople, people, type Unsure } from './people-data'
import { stateOf } from './state'

type Bring = { contactIds?: string[]; fileId?: string }
/** Adds people to an automation, from a file, from contacts or from a lead export. Without `workflowId` it asks which one. `contactIds` and `fileId` are people another screen has picked. */
export function AddPeopleDialog({ open, onOpenChange, workflowId, ...bring }: Bring & { open: boolean; onOpenChange: (open: boolean) => void; workflowId?: string }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[calc(100svh-2rem-var(--room-top))] gap-4 overflow-y-auto sm:max-w-2xl">{open && <Add workflowId={workflowId} bring={bring} onClose={() => onOpenChange(false)} />}</DialogContent></Dialog>
}
function Add({ workflowId, bring, onClose }: { workflowId?: string; bring: Bring; onClose: () => void }) {
  const [picked, setPicked] = useState(workflowId ?? null), { data: workflow, error } = useWorkflow(picked ?? '', !!picked)
  if (!picked) return <Where bring={bring} onPick={setPicked} onClose={onClose} />
  if (!workflow) return <><DialogHeader><DialogTitle>Add people</DialogTitle><DialogDescription>{error?.message ?? 'One moment.'}</DialogDescription></DialogHeader>{!error && <Skeleton className="h-48" />}</>
  return <Into workflow={workflow} bring={bring} onClose={onClose} />
}

/** Which automation they go into: one that is there, or a new one that brings them along. */
function Where({ bring, onPick, onClose }: { bring: Bring; onPick: (id: string) => void; onClose: () => void }) {
  const { data: all } = useWorkflows(), navigate = useNavigate(), n = bring.contactIds?.length
  const makeNew = () => { onClose(); void navigate(`/workflows/new${bring.fileId ? `?file=${bring.fileId}` : n ? '?contacts=1' : ''}`, { state: n ? { contactIds: bring.contactIds } : undefined }) }
  return (
    <>
      <DialogHeader><DialogTitle>{n ? `Add ${people(n)} to an automation` : 'Add people to an automation'}</DialogTitle><DialogDescription>Which one should they go into?</DialogDescription></DialogHeader>
      <Command className="rounded-lg border">
        <CommandInput placeholder="Find an automation" />
        <CommandList className="max-h-80"><CommandEmpty>Nothing found</CommandEmpty>
          <CommandGroup>
            <CommandItem value="a new automation" onSelect={makeNew}><Plus />A new automation</CommandItem>
            {!all ? <div className="space-y-2 p-2"><Skeleton className="h-7" /><Skeleton className="h-7" /></div> : all.toSorted((a, b) => Number(b.status === 'published') - Number(a.status === 'published')).map(w => <CommandItem key={w.id} value={`${w.name} ${w.id}`} onSelect={() => onPick(w.id)}><span className="min-w-0 truncate">{w.name}</span>{w.campaign && <CampaignBadge />}<StateBadge workflow={w} className="ml-auto" /></CommandItem>)}
          </CommandGroup>
        </CommandList>
      </Command>
    </>
  )
}

type Loaded = { name: string; sheet: Sheet }
function Into({ workflow: w, bring, onClose }: { workflow: WorkflowSummary; bring: Bring; onClose: () => void }) {
  const [from, setFrom] = useState<'file' | 'contacts' | 'exports'>('file'), [file, setFile] = useState<Loaded | null>(null), [result, setResult] = useState<Added | null>(null), [handed, setHanded] = useState(bring.fileId ?? null)
  const load = (name: string, bytes: ArrayBuffer) => { const sheet = readCsv(decodeCsv(bytes)); if (!sheet.rows.length) throw new Error('There are no people in that file.'); setFile({ name, sheet }) }
  const pick = async (f: File | undefined) => {
    if (!f) return
    if (!/\.(csv|tsv|txt)$/i.test(f.name)) return void toast.error('Save the spreadsheet as a CSV file first, then drop it here.')
    try { load(f.name, await f.arrayBuffer()) } catch (err) { showError(err) }
  }
  const { data: opened, error: gone } = useQuery({
    queryKey: ['files', 'handed', handed], enabled: !!handed, staleTime: 0, gcTime: 0, retry: false,
    queryFn: async () => { const [rows, res] = await Promise.all([api.get<FileRow[]>('/files'), fetch(at(`/api/files/${handed}/content`))]); if (!res.ok) throw new Error('That file is no longer here.'); return { name: rows.find(f => f.id === handed)?.name ?? 'your file', bytes: await res.arrayBuffer() } },
  })
  useEffect(() => { if (opened) try { load(opened.name, opened.bytes) } catch (err) { showError(err); setHanded(null) } }, [opened])
  useEffect(() => { if (gone) { showError(gone); setHanded(null) } }, [gone])
  if (result) return <Outcome result={result} workflow={w} onClose={onClose} />
  if (file) return <Columns file={file} workflow={w} onBack={() => { setHanded(null); setFile(null) }} onDone={setResult} />
  if (handed) return <><DialogHeader><DialogTitle>Add people</DialogTitle><DialogDescription>Opening the file.</DialogDescription></DialogHeader><Skeleton className="h-48" /></>
  if (bring.contactIds?.length) return <><DialogHeader><DialogTitle>Add {people(bring.contactIds.length)} to "{w.name}"</DialogTitle><DialogDescription className="sr-only">When they start.</DialogDescription></DialogHeader><Finish workflow={w} n={bring.contactIds.length} input={() => ({ contactIds: bring.contactIds, source: 'your contacts' })} onDone={setResult} /></>
  return (
    <>
      <DialogHeader><DialogTitle>Add people to "{w.name}"</DialogTitle><DialogDescription className="sr-only">From a file, from your contacts or from a lead export.</DialogDescription></DialogHeader>
      <TabBar aria-label="Where from" className="-mx-1 px-0"><TabButton active={from === 'file'} onClick={() => setFrom('file')}>From a file</TabButton><TabButton active={from === 'contacts'} onClick={() => setFrom('contacts')}>Your contacts</TabButton><TabButton active={from === 'exports'} onClick={() => setFrom('exports')}>Lead exports</TabButton></TabBar>
      {from === 'file' ? <Drop onFile={f => void pick(f)} /> : from === 'exports' ? <Exports onPick={setHanded} /> : <Contacts workflow={w} onDone={setResult} />}
    </>
  )
}
function Drop({ onFile }: { onFile: (file: File | undefined) => void }) {
  const [over, setOver] = useState(false)
  return (
    <label onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]) }}
      className={cn('flex h-72 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-center transition-colors focus-within:ring-2 focus-within:ring-ring/50 hover:bg-muted/50', over && 'border-brand bg-brand-soft')}>
      <FileSpreadsheet className="size-6 text-muted-foreground" /><span className="font-medium">Drop a CSV file here, or click to choose</span><span className="max-w-sm text-[13px] text-pretty text-muted-foreground">Exports from Apollo, A-Leads, Instantly and most lead tools work as they are. You check everything before anyone is added.</span>
      <input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={e => { onFile(e.target.files?.[0]); e.target.value = '' }} />
    </label>
  )
}

/** What came out of Apollo and the like, under Find leads. */
function Exports({ onPick }: { onPick: (id: string) => void }) {
  const { data: files, error } = useExports(), navigate = useNavigate()
  if (error) return <p className="py-8 text-center text-[13px] text-muted-foreground">{error.message}</p>
  if (!files) return <Skeleton className="h-72" />
  if (!files.length) return <EmptyState icon={FileSpreadsheet} title="No lead exports yet" description="Files you export from your lead tool under Find leads show up here." className="h-72"><Button variant="outline" onClick={() => void navigate('/leads')}>Find leads</Button></EmptyState>
  return <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">{files.map(f => <li key={f.id}><button type="button" onClick={() => onPick(f.id)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent"><FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1"><span className="block truncate">{f.name}</span><span className="block truncate text-[13px] text-muted-foreground">{[people(f.rows), f.site, f.automations.length > 0 && `already in ${f.automations[0].name}`].filter(Boolean).join(', ')}</span></span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{shortWhen(f.createdAt)}</span></button></li>)}</ul>
}

// ---- When they start, and the question before it ----

/** How somebody can be reached at all, which decides what a file has to have. */
function reach(graph: WorkflowGraph) {
  let email = false, phone = false
  eachStep(graph.steps, s => { if (s.disabled) return; if (s.type === 'send_email') email = true; if (s.type === 'send_sms' || s.type === 'ai_call' || (s.type === 'create_task' && s.config.type === 'call')) phone = true })
  return { email, phone }
}
const MANY = 11
/** `when`: what was chosen for their start, when that is not simply now. */
type Added = PeopleImport & { when?: string }
const UNSURE = { catch_all: (n: number) => `${n.toLocaleString()} ${n === 1 ? 'is' : 'are'} catch-all: their server accepts everything, so some may bounce.`, unknown: (n: number) => `${n.toLocaleString()} could not be checked, so some may bounce.` }
/** The bottom of every way in: when they start, whether the emails are spread out, and what to do with addresses nobody could check. */
function Finish({ workflow: w, n, input, fresh, ready = true, hint, onBack, onDone }: { workflow: WorkflowSummary; n: number; input: () => PeopleInput; fresh?: boolean; ready?: boolean; hint?: string; onBack?: () => void; onDone: (r: Added) => void }) {
  const goes = useGoesTo(), on = stateOf(w) === 'on', [editing, setEditing] = useState(false), [at, setAt] = useState<number | null>(null), [later, setLater] = useState(false), [few, setFew] = useState(false), [size, setSize] = useState(50), [every, setEvery] = useState<Duration>({ amount: 1, unit: 'days' }), [spread, setSpread] = useState(true)
  const [busy, setBusy] = useState(false), [sent, setSent] = useState(0), [ask, setAsk] = useState<{ who: Unsure; answer: (a: 'add' | 'leave_out' | null) => void } | null>(null)
  const asks = emailSteps(w.draft).length > 0 && !w.settings.sending && n >= MANY, now = on ? 'now' : 'when you turn it on', starts = later && at ? midSentence(dateTime(at)) : now, groups = few && size > 0 ? `, ${people(size)} every ${durationText(every).replace(/^1 /, '')}` : ''
  const add = async () => {
    setBusy(true); setSent(0)
    try {
      const start = { ...(later && at && { at }), ...(few && size > 0 && { size, every }) }
      const r = await addPeople(w.id, { ...input(), ...(fresh && goes.give && { to: goes.give }), ...(Object.keys(start).length && { start }), ...(asks ? { spread } : !w.settings.sending && { spread: false }) }, { onDone: setSent, onAsk: who => new Promise(answer => setAsk({ who, answer: a => { setAsk(null); answer(a) } })) })
      if (r) onDone(later || groups ? { ...r, when: starts + groups } : r)
    } catch (err) { showError(err) }
    setBusy(false)
  }
  if (ask) {
    const total = ask.who.reduce((x, a) => x + a.count, 0)
    return (
      <>
        <section role="alert" className="space-y-1 rounded-lg border border-warning/40 px-4 py-3">{ask.who.map(a => <p key={a.status} className="text-pretty">{UNSURE[a.status](a.count)}</p>)}<p className="text-[13px] text-pretty text-muted-foreground">Include {total === 1 ? 'this person' : 'them'}?</p></section>
        <DialogFooter><Button variant="ghost" className="text-muted-foreground sm:mr-auto" onClick={() => ask.answer(null)}>Cancel</Button><Button variant="outline" onClick={() => ask.answer('leave_out')}>Leave out</Button><Button onClick={() => ask.answer('add')}>Include</Button></DialogFooter>
      </>
    )
  }
  return (
    <>
      <div className="space-y-3 border-t pt-3">
        {fresh && goes.field('Assign new people to')}
        <div className="flex min-h-7 items-center gap-2"><p className="min-w-0 flex-1 text-pretty">They start <b className="font-medium">{starts}</b>{groups}</p>{!editing && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setEditing(true)}>Change</Button>}</div>
        {editing && (
          <div className="space-y-3">
            <RadioGroup aria-label="They start" value={later ? 'later' : 'now'} onValueChange={v => { setLater(v === 'later'); if (!at) setAt(set(startOfTomorrow(), { hours: 9 }).getTime()) }} className="gap-2.5">
              <label className="flex cursor-pointer items-center gap-2.5"><RadioGroupItem value="now" />{on ? 'Now' : 'When you turn it on'}</label>
              <div className="flex flex-wrap items-center gap-2.5"><label className="flex cursor-pointer items-center gap-2.5"><RadioGroupItem value="later" />At a date and time</label>{later && <DateTimePicker value={at} onChange={setAt} clearable={false} placeholder="Pick a day" className="w-56" />}</div>
            </RadioGroup>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><label className="flex cursor-pointer items-center gap-2.5"><Switch size="sm" checked={few} onCheckedChange={setFew} />A few at a time</label>{few && <span className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground"><Input type="number" min={1} aria-label="How many people" className="h-9 w-20 text-foreground" value={size || ''} onChange={e => setSize(Math.max(0, Math.round(Number(e.target.value))))} />people every<DurationInput value={every} onChange={setEvery} /></span>}</div>
          </div>
        )}
        {asks && <label className="flex cursor-pointer items-start gap-3"><Switch className="mt-0.5" checked={spread} onCheckedChange={setSpread} /><span>Spread the emails over the day<span className="block text-[13px] text-pretty text-muted-foreground">{spread ? `Emails to ${people(n)} go out a little each day, not all at once.` : `All ${n.toLocaleString()} go out at once. Mail apps may take that for spam.`}</span></span></label>}
      </div>
      <DialogFooter className="sticky -bottom-6 -mb-6 items-center bg-background pt-1 pb-6">
        {hint ? <p className="mr-auto text-[13px] text-destructive">{hint}</p> : busy && n > 1000 && <p role="status" className="mr-auto text-[13px] text-muted-foreground tabular-nums">{sent.toLocaleString()} of {n.toLocaleString()}</p>}
        {onBack && <Button variant="outline" disabled={busy} onClick={onBack}>Back</Button>}
        <Button disabled={!ready || !n || busy || (later && !at) || (fresh && !goes.ready)} onClick={() => void add()}>{busy && <Spinner />}{n ? `Add ${people(n)}` : 'Add'}</Button>
      </DialogFooter>
    </>
  )
}

// ---- From contacts ----

type Several = { id: string; name: string; ids: string[] }
const EVERYONE = { match: 'all' as const, conditions: [] }
function Contacts({ workflow, onDone }: { workflow: WorkflowSummary; onDone: (r: Added) => void }) {
  const [search, setSearch] = useState(''), [chosen, setChosen] = useState<{ id: string; name: string }[]>([]), [lists, setLists] = useState<Several[]>([]), [loading, setLoading] = useState(false)
  const { data } = useContactSearch(search), { data: smart = [] } = useSmartLists(), { data: companies = [] } = useQuery({ queryKey: ['companies', 'search', search], queryFn: () => api.get<CompanyView[]>(`/companies${qs({ search, limit: 4 })}`), enabled: search.trim().length > 1, placeholderData: old => old })
  const ids = [...new Set([...chosen.map(p => p.id), ...lists.flatMap(l => l.ids)])], has = (id: string) => chosen.some(p => p.id === id), hasList = (id: string) => lists.some(l => l.id === id)
  const toggle = (c: ContactView) => setChosen(has(c.id) ? chosen.filter(p => p.id !== c.id) : [...chosen, { id: c.id, name: c.name }])
  const several = async (id: string, name: string, query: { filters?: SmartListView['filters']; companyId?: string }) => {
    if (hasList(id)) return setLists(lists.filter(l => l.id !== id))
    setLoading(true)
    try { const r = await api.post<{ ids: string[] }>('/contacts/query', { ...query, limit: 1 }); setLists(old => [...old.filter(l => l.id !== id), { id, name, ids: r.ids }]) } catch (err) { showError(err) }
    setLoading(false)
  }
  const offices = search.trim().length > 1 ? companies.filter(c => c.contactCount > 0).slice(0, 4) : []
  return (
    <>
      {smart.length > 0 && <MultiSelect aria-label="Whole lists" placeholder="Choose whole lists" options={smart.map(l => ({ value: l.id, label: l.name }))} value={lists.map(l => l.id)} onChange={next => { setLists(old => old.filter(l => next.includes(l.id))); for (const l of smart) if (next.includes(l.id) && !hasList(l.id)) void several(l.id, l.name, { filters: l.filters }) }} />}
      <Command shouldFilter={false} className="rounded-lg border">
        <CommandInput placeholder="Name, email or company" value={search} onValueChange={setSearch} />
        <CommandList className="h-56 max-h-56"><CommandEmpty>No one found</CommandEmpty>
          {offices.length > 0 && <CommandGroup>{offices.map(c => <CommandItem key={c.id} value={`company-${c.id}`} onSelect={() => void several(c.id, c.name, { companyId: c.id })}><span className="grid size-6 place-items-center rounded-md bg-muted"><Building2 className="size-3.5" /></span><span className="min-w-0 flex-1 truncate">Everyone at {c.name}<span className="text-muted-foreground">, {people(c.contactCount)}</span></span><Check className={cn(!hasList(c.id) && 'opacity-0')} /></CommandItem>)}</CommandGroup>}
          <CommandGroup>{data?.rows.map(c => (
            <CommandItem key={c.id} value={c.id} onSelect={() => toggle(c)}>
              <ContactAvatar name={c.name} className="size-6" /><span className="min-w-0 flex-1"><span className="block truncate">{c.name}</span><span className="block truncate text-xs text-muted-foreground">{[c.companyName, c.email ?? phoneText(c.phone)].filter(Boolean).join(', ') || 'No email address or phone number'}</span></span><Check className={cn(!has(c.id) && 'opacity-0')} />
            </CommandItem>
          ))}</CommandGroup>
        </CommandList>
      </Command>
      <div className="flex max-h-20 flex-wrap items-center gap-1.5 overflow-y-auto">
        {lists.map(l => <Chip key={l.id} label={`${l.name}: ${people(l.ids.length)}`} onRemove={() => setLists(lists.filter(x => x.id !== l.id))} />)}
        {chosen.map(p => <Chip key={p.id} label={p.name} onRemove={() => setChosen(chosen.filter(x => x.id !== p.id))} />)}
        {!hasList('all') && !!data?.total && <Button variant="ghost" size="xs" className="text-muted-foreground" disabled={loading} onClick={() => void several('all', 'All contacts', { filters: EVERYONE })}>{loading ? <Spinner /> : <Users />}Everyone in contacts</Button>}
      </div>
      <Finish workflow={workflow} n={ids.length} input={() => ({ contactIds: ids, source: lists.length === 1 && !chosen.length ? lists[0].name : 'your contacts' })} onDone={onDone} />
    </>
  )
}
const Chip = ({ label, onRemove }: { label: string; onRemove: () => void }) => <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-muted pr-1 pl-2 text-xs"><span className="truncate">{label}</span><button type="button" aria-label={`Remove ${label}`} onClick={onRemove} className="rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><X className="size-3" /></button></span>

// ---- From a file ----

const SKIP = '__skip', OWN = '__own', FEW = 6
function Columns({ file, workflow, onBack, onDone }: { file: Loaded; workflow: WorkflowSummary; onBack: () => void; onDone: (r: Added) => void }) {
  const { data: fields = [] } = useFields(), { sheet } = file
  const targets = useMemo(() => leadTargets(fields), [fields])
  const [edited, setPlan] = useState<Goes[] | null>(null), [all, setAll] = useState(false)
  const plan = useMemo(() => edited ?? planColumns(sheet, targets), [edited, sheet, targets])
  const set = (i: number, value: string) => setPlan(plan.map((p, n) => (n === i ? (value === SKIP ? null : value === OWN ? ownKey(plan, sheet.headers[i], i) : value) : p === value ? null : p)))
  const rows = useMemo(() => toLeads(sheet, plan, targets), [sheet, plan, targets]), broken = rows.filter(r => r.emailStatus === 'invalid').length
  const need = reach(workflow.draft), missing = need.email && !need.phone ? !plan.includes('email') && 'the email address' : need.phone && !need.email ? !plan.includes('phone') && 'the phone number' : !plan.includes('email') && !plan.includes('phone') && 'the email address or the phone number'
  const own = plan.filter(p => p?.startsWith(VAR)).length, empty = plan.filter((p, i) => !p && !sheet.rows.slice(0, 200).some(r => r[i])).length
  // What matters first: the columns that landed somewhere. The rest are one click away.
  const order = sheet.headers.map((_, i) => i).sort((a, b) => rank(plan[a]) - rank(plan[b]) || a - b), main = order.filter(i => plan[i] && !plan[i].startsWith(VAR)), shown = all ? order : [...main, ...order.filter(i => !main.includes(i))].slice(0, Math.max(main.length, FEW))
  return (
    <>
      <DialogHeader><DialogTitle>Check the columns</DialogTitle><DialogDescription>{people(sheet.rows.length)} in {file.name}, matched for you. Usually there is nothing to change.</DialogDescription></DialogHeader>
      <div className="rounded-lg border">
        <ul className="max-h-[28svh] divide-y overflow-y-auto">
          {shown.map(i => {
            const h = sheet.headers[i], goes = plan[i], examples = [...new Set(sheet.rows.slice(0, 50).map(r => r[i]).filter(Boolean))].slice(0, 3)
            return (
              <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,13rem)] items-center gap-3 px-3 py-1.5 max-sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
                <div className="min-w-0"><p className="truncate text-[13px] font-medium">{h}</p><p className="truncate text-xs text-muted-foreground">{examples.join(', ') || 'Empty'}</p></div>
                <ArrowRight className="size-4 text-muted-foreground max-sm:hidden" />
                <Select value={goes?.startsWith(VAR) ? OWN : goes ?? SKIP} onValueChange={v => set(i, v)}>
                  <SelectTrigger size="sm" aria-label={`Where ${h} goes`} className={cn('w-full', !goes && 'text-muted-foreground')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SKIP}>Leave out</SelectItem><SelectItem value={OWN}>Its own tag</SelectItem><SelectSeparator />
                    <Options targets={targets} />
                  </SelectContent>
                </Select>
              </li>
            )
          })}
        </ul>
        {sheet.headers.length > shown.length || all ? <button type="button" onClick={() => setAll(!all)} className="flex w-full items-center gap-1.5 border-t px-3 py-2 text-left text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"><ChevronDown className={cn('size-3.5 transition-transform', all && 'rotate-180')} />{all ? 'Show fewer' : `${plural(sheet.headers.length - shown.length, 'other column')}${empty ? `, ${empty === sheet.headers.length - shown.length ? 'all' : empty} empty` : ''}`}</button> : null}
      </div>
      {own > 0 && <p className="text-[13px] text-pretty text-muted-foreground">{plural(own, 'column', 'columns')} without a place in contacts {own === 1 ? 'is' : 'are'} kept with each person. You can use {own === 1 ? 'it' : 'them'} in your messages, under "Insert a field".</p>}
      {broken > 0 && <p className="text-[13px] text-pretty text-muted-foreground">The file says that {plural(broken, 'address does', 'addresses do')} not work. Nobody is written to there.</p>}
      <FirstEmail graph={workflow.draft} record={rows[0] && asRecord(rows[0])} />
      <Finish workflow={workflow} n={sheet.rows.length} fresh ready={!missing} hint={missing ? `Say which column has ${missing}.` : undefined} input={() => ({ rows, source: file.name })} onBack={onBack} onDone={onDone} />
    </>
  )
}
const Options = ({ targets }: { targets: Target[] }) => {
  const mine = targets.filter(t => t.id.startsWith('custom.'))
  return <><SelectGroup>{targets.filter(t => !t.id.startsWith('custom.')).map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectGroup>{byFolder(mine).map(([folder, list]) => <SelectGroup key={folder}><SelectLabel>{folder || 'Your fields'}</SelectLabel>{list.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectGroup>)}</>
}
const FIRST = ['email', 'firstName', 'lastName', 'name', 'companyName', 'jobTitle']
const rank = (goes: Goes) => (!goes ? 99 : goes.startsWith(VAR) ? 50 : FIRST.includes(goes) ? FIRST.indexOf(goes) : 20)
const ownKey = (plan: Goes[], header: string, i: number) => { let key = varKey(header), n = 2; while (plan.some((p, x) => x !== i && p === `${VAR}${key}`)) key = `${varKey(header)}_${n++}`; return `${VAR}${key}` }

/** The first email as the first person on the list gets it, so a wrong column shows before anyone is added. */
function FirstEmail({ graph, record }: { graph: WorkflowGraph; record: Record<string, any> | undefined }) {
  const { data: account } = useAccount(), first = emailSteps(graph)[0], w = first && wordingsOf(first.step)[0]
  if (!record || !w || !(w.subject.trim() || plain(w.html))) return null
  const all = { ...record, user: { name: account?.ownerName, first_name: account?.ownerName.split(' ')[0], email: account?.ownerEmail, phone: account?.ownerPhone }, location: { name: account?.businessName, website: account?.website, address: account?.address } }
  const subject = fillLocally(w.subject, all), body = fillLocally(plain(w.html), all), blank = [...new Set([...subject.blank, ...body.blank])]
  return (
    <section aria-label="First email" className="space-y-1.5">
      <p className="text-[13px] font-medium">What {record.contact.first_name || record.contact.email || 'the first person'} gets first</p>
      <div className="max-h-32 overflow-y-auto rounded-lg border bg-muted/30 px-3 py-2.5 text-[13px]"><p className="font-medium">{subject.text || 'No subject'}</p><p className="mt-1.5 wrap-anywhere whitespace-pre-wrap">{body.text}</p></div>
      {blank.length > 0 && <p className="text-[13px] text-pretty text-warning">Blank for this person: {blank.map(b => b.replace(/^\w+\./, '').replaceAll('_', ' ')).join(', ')}.</p>}
    </section>
  )
}
function Outcome({ result: r, workflow: w, onClose }: { result: Added; workflow: WorkflowSummary; onClose: () => void }) {
  const left = r.skipped.reduce((n, s) => n + s.count, 0), state = stateOf(w)
  return (
    <>
      <DialogHeader><DialogTitle className="flex items-center gap-2">{r.added > 0 && <CircleCheck className="size-5 text-success" />}{r.added ? `${people(r.added)} added` : 'Nobody was added'}{r.added > 0 && left > 0 && <span className="font-normal text-muted-foreground">{left.toLocaleString()} left out</span>}</DialogTitle><DialogDescription>{r.added ? (r.when ? `They start ${r.when}.` : state === 'on' ? (r.spread || w.settings.sending ? 'They start little by little, and their emails go out in turn.' : 'They are on their way.') : state === 'paused' ? 'They start when you carry on.' : 'They start when you turn it on.') : 'Everyone in there was left out. This is why.'}</DialogDescription></DialogHeader>
      {!!r.back && <p className="text-[13px] text-pretty text-muted-foreground">{r.back === 1 ? 'One of them was deleted and is back' : `${r.back.toLocaleString()} of them were deleted and are back`} with everything there was.</p>}
      {left > 0 && <ul className="max-h-60 divide-y overflow-y-auto rounded-lg border">{r.skipped.map(s => <li key={s.reason} className="flex items-baseline gap-3 px-3 py-2 text-[13px]"><span className="min-w-0 flex-1 text-pretty">{s.reason}</span><span className="text-muted-foreground tabular-nums">{s.count.toLocaleString()}</span></li>)}</ul>}
      <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
    </>
  )
}
