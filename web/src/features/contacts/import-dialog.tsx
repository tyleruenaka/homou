import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowRight, CircleCheck, FileSpreadsheet, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { byFolder } from '@shared/fields'
import type { MemberLite } from '@shared/team'
import type { CustomField, FileRow } from '@shared/types'
import { PersonPicker, useAssignees } from '@/components/app/person'
import { TagBadge, TagPicker } from '@/components/app/tags'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useGoesTo, useMay } from '@/features/records/assign'
import { at } from '@/lib/place'
import { useFields, useTags } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { ASSIGNED, contactTargets, decodeCsv, guessTargets, isDayFirst, readCsv, toRow, type Sheet } from './csv'

type Result = { added: string[]; updated: string[]; back: string[]; skipped: number; taken: number; problems: { row: number; name: string; reason: string }[] }
/** Values that do not fit their field, such as "soon" in a date, by the name of the field. */
type Lost = Map<string, { count: number; examples: Set<string> }>
type Loaded = { name: string; sheet: Sheet; map: (string | null)[] }
type Teammate = MemberLite & { email?: string | null }
const SKIP = '__skip', NEW = '__new'

/** `fileId` is a file another screen handed over. */
export function ImportDialog({ open, onOpenChange, fileId }: { open: boolean; onOpenChange: (open: boolean) => void; fileId?: string | null }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="sm:max-w-2xl">{open && <Import fileId={fileId ?? null} onClose={() => onOpenChange(false)} />}</DialogContent></Dialog>
}
function Import({ fileId, onClose }: { fileId: string | null; onClose: () => void }) {
  const { data: fields = [] } = useFields()
  const { team } = useAssignees(), goes = useGoesTo(), may = useMay(), give = may('give'), alone = team.length === 1
  const targets = useMemo(() => contactTargets(fields, give), [fields, give])
  const [meant, setMeant] = useState<Record<string, string | null>>({})
  // Only admins get the addresses. For everybody else a name has to be written out.
  const { data: people } = useQuery({ queryKey: ['team'], queryFn: () => api.get<Teammate[]>('/team'), enabled: give && !alone })
  const whose = useMemo(() => { const found = new Map<string, string>(); for (const p of (people ?? team) as Teammate[]) if (p.status !== 'left' && p.status !== 'leaving') for (const word of [p.name, p.email]) if (word) found.set(word.trim().toLowerCase(), p.id); return found }, [people, team])
  const [file, setFile] = useState<Loaded | null>(null)
  const [tags, setTags] = useState<string[]>([])
  const [update, setUpdate] = useState(true)
  const load = async (f: File | undefined) => {
    if (!f) return
    if (!/\.(csv|tsv|txt)$/i.test(f.name)) return void toast.error('Save the spreadsheet as a CSV file first, then drop it here.')
    const sheet = readCsv(decodeCsv(await f.arrayBuffer()))
    if (!sheet.rows.length) return void toast.error('There are no people in that file.')
    setFile({ name: f.name, sheet, map: guessTargets(sheet, targets) })
  }
  const [handing, setHanding] = useState(!!fileId)
  useEffect(() => {
    if (!fileId) return
    let left = false
    void (async () => {
      try {
        const [files, res] = await Promise.all([api.get<FileRow[]>('/files'), fetch(at(`/api/files/${fileId}/content`))])
        if (!res.ok) throw new Error('That file is no longer here.')
        const bytes = await res.arrayBuffer()
        if (!left) await load(new File([bytes], files.find(f => f.id === fileId)?.name ?? 'your file.csv'))
      } catch (err) { if (!left) showError(err) }
      if (!left) setHanding(false)
    })()
    return () => { left = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId])
  // Closed while it was still going: the result comes as a message instead.
  const here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const run = useMutation({
    onSuccess: r => { if (!here.current) toast.success('Import finished', { description: `${said(r)}.${r.problems.length ? ` ${plural(r.problems.length, 'row needs', 'rows need')} a look, such as ${r.problems[0].name}: ${r.problems[0].reason}.` : ''}`, duration: 15_000 }) },
    mutationFn: async ({ sheet, map }: Loaded) => {
      const made: CustomField[] = []
      const final: (string | null)[] = []
      for (const [i, id] of map.entries()) {
        if (id !== NEW) { final.push(id); continue }
        const name = sheet.headers[i].slice(0, 200)
        // It can be there already from a try that stopped halfway, or from a column with the same heading.
        const known = [...fields, ...made].find(f => f.object === 'contact' && f.name.toLowerCase() === name.toLowerCase())
        // A short text ends after 500 letters and has no second line.
        const field = known ?? await api.post<CustomField>('/fields', { object: 'contact', name, type: sheet.rows.some(r => r[i]?.length > 200 || r[i]?.includes('\n')) ? 'longtext' : 'text', options: [] })
        if (!known) made.push(field)
        final.push(`custom.${field.key}`)
      }
      const all = made.length ? contactTargets([...fields, ...made], give) : targets
      const lost: Lost = new Map(), dayFirst = final.map((_, i) => isDayFirst(sheet.rows, i))
      const lose = (t: { label: string }, value: string) => { const l = lost.get(t.label) ?? { count: 0, examples: new Set() }; lost.set(t.label, l); l.count++; if (l.examples.size < 3) l.examples.add(value.slice(0, 40)) }
      const result = await api.post<Result>('/contacts/import', { rows: sheet.rows.map(r => { const { [ASSIGNED]: name, ...row } = toRow(r, final, all, dayFirst, lose), key = String(name ?? '').trim().toLowerCase(), assignedId = whose.get(key) ?? meant[key]; return assignedId ? { ...row, assignedId } : row }), tags, updateExisting: update, source: 'Import', to: goes.give })
      return { ...result, lost, lines: sheet.lines }
    },
  })
  if (run.data) return <Summary result={run.data} onClose={onClose} />
  if (!file && handing) return <><DialogHeader><DialogTitle>Import contacts</DialogTitle><DialogDescription>Opening the file.</DialogDescription></DialogHeader><Skeleton className="h-48" /></>
  if (!file) return <Drop onFile={load} />
  const n = file.sheet.rows.length, named = file.map.indexOf(ASSIGNED)
  // Names nobody here has, each with a choice.
  const unknown = named < 0 ? [] : [...new Map(file.sheet.rows.map(r => r[named]?.trim()).filter(v => v && !whose.has(v.toLowerCase())).map(v => [v.toLowerCase(), v])).values()]
  const ready = file.map.some(id => id && ['name', 'firstName', 'lastName', 'email', 'phone'].includes(id))
  return (
    <>
      <DialogHeader><DialogTitle>Check the columns</DialogTitle><DialogDescription>{plural(n, 'person', 'people')} in {file.name}. We matched what we could.</DialogDescription></DialogHeader>
      <Match file={file} targets={targets} fresh={may('setup')} onChange={map => setFile({ ...file, map })} />
      <div className="space-y-3">
        {unknown.length > 0 && (
          <div className="space-y-1.5">
            <p>{unknown.length === 1 ? 'Nobody here is called this' : 'Nobody here is called one of these'}. Whom do you mean?</p>
            <ul className="max-h-40 space-y-1 overflow-y-auto">{unknown.slice(0, 50).map(v => <li key={v} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-muted-foreground">{v}</span><PersonPicker value={meant[v.toLowerCase()] ?? undefined} nobody={false} placeholder="Like the others" onChange={id => setMeant(m => ({ ...m, [v.toLowerCase()]: id }))} className="w-48" aria-label={`Who is ${v}`} /></li>)}</ul>
          </div>
        )}
        {goes.field(named < 0 ? 'Assign them to' : 'Assign everybody else to', named < 0 ? n : undefined)}
        <label className="flex items-start gap-2"><Checkbox checked={update} onCheckedChange={v => setUpdate(v === true)} className="mt-0.5" /><span>Update people who are already here<span className="block text-[13px] text-muted-foreground">Matched by email or phone. Blank cells never erase anything.</span></span></label>
        <ImportTags value={tags} onChange={setTags} />
        <p className="text-[13px] text-muted-foreground">Importing does not start any automations, so nobody gets a text or email.</p>
      </div>
      <DialogFooter className="items-center">
        {!ready && <p className="mr-auto text-[13px] text-destructive">Match a name, email or phone column first.</p>}
        <Button variant="outline" disabled={run.isPending} onClick={() => setFile(null)}>Choose another file</Button>
        <Button disabled={!ready || run.isPending || !goes.ready} onClick={() => run.mutate(file)}>{run.isPending && <Spinner />}Import {plural(n, 'person', 'people')}</Button>
      </DialogFooter>
    </>
  )
}
function Drop({ onFile }: { onFile: (file: File | undefined) => void }) {
  const [over, setOver] = useState(false)
  return (
    <>
      <DialogHeader><DialogTitle>Import contacts</DialogTitle><DialogDescription>From a CSV file. Google Contacts, HighLevel, Excel and most other apps can save one.</DialogDescription></DialogHeader>
      <label onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]) }}
        className={cn('flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed p-12 text-center transition-colors focus-within:ring-2 focus-within:ring-ring/50 hover:bg-muted/50', over && 'border-brand bg-brand-soft')}>
        <FileSpreadsheet className="size-6 text-muted-foreground" /><span className="font-medium">Drop a file here, or click to choose</span><span className="text-[13px] text-muted-foreground">You check everything before it is added.</span>
        <input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={e => onFile(e.target.files?.[0])} />
      </label>
    </>
  )
}
function Match({ file, targets, fresh, onChange }: { file: Loaded; targets: ReturnType<typeof contactTargets>; /** Whether they may add a field. */ fresh: boolean; onChange: (map: (string | null)[]) => void }) {
  const { sheet, map } = file
  // A field can only take one column, so choosing it here lets go of it elsewhere.
  const set = (i: number, id: string) => onChange(map.map((m, n) => (n === i ? (id === SKIP ? null : id) : m === id && id !== NEW ? null : m)))
  const standard = targets.filter(t => !t.id.startsWith('custom.')), custom = targets.filter(t => t.id.startsWith('custom.'))
  return (
    <div className="max-h-[45svh] overflow-y-auto rounded-lg border">
      <ul className="divide-y">
        {sheet.headers.map((h, i) => {
          const examples = [...new Set(sheet.rows.slice(0, 50).map(r => r[i]).filter(Boolean))].slice(0, 3)
          return (
            <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,12rem)] items-center gap-3 px-3 py-2 max-sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
              <div className="min-w-0"><p className="truncate font-medium">{h}</p><p className="truncate text-xs text-muted-foreground">{examples.join(', ') || 'Empty'}</p></div>
              <ArrowRight className="size-4 text-muted-foreground max-sm:hidden" />
              <Select value={map[i] ?? SKIP} onValueChange={id => set(i, id)}>
                <SelectTrigger size="sm" aria-label={`Where ${h} goes`} className={cn('w-full', !map[i] && 'text-muted-foreground')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={SKIP}>Leave out</SelectItem>{fresh && !custom.some(t => t.label.toLowerCase() === h.toLowerCase()) && <SelectItem value={NEW}>New field "{h}"</SelectItem>}<SelectSeparator />
                  <SelectGroup>{standard.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectGroup>
                  {byFolder(custom).map(([folder, list]) => <SelectGroup key={folder}><SelectLabel>{folder || 'Your fields'}</SelectLabel>{list.map(t => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectGroup>)}
                </SelectContent>
              </Select>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
function ImportTags({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const { data: tags = [] } = useTags()
  return <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1">Tag everyone</span>{tags.filter(t => value.includes(t.id)).map(t => <TagBadge key={t.id} tag={t} onRemove={() => onChange(value.filter(id => id !== t.id))} />)}<TagPicker value={value} onChange={onChange}><Button variant="ghost" size="xs" className="text-muted-foreground"><Plus />Add tags</Button></TagPicker></div>
}
function said(r: Result) {
  // Whoever is back is said once, although their row changed them too.
  const updated = r.updated.filter(id => !r.back.includes(id)).length
  return [r.added.length && `${plural(r.added.length, 'person', 'people')} added`, updated && `${plural(updated, 'person', 'people')} updated`, r.skipped && `${plural(r.skipped, 'person was', 'people were')} already here and left alone`, r.taken && `${plural(r.taken, 'person was', 'people were')} left out, because they belong to a teammate`, r.back.length && `${plural(r.back.length, 'person', 'people')} you had deleted ${r.back.length === 1 ? 'is' : 'are'} back with everything there was`].filter(Boolean).join(', ') || 'Nothing was added'
}
function Summary({ result: r, onClose }: { result: Result & { lost: Lost; lines: number[] }; onClose: () => void }) {
  return (
    <>
      <DialogHeader><DialogTitle className="flex items-center gap-2"><CircleCheck className="size-5 text-success" />Import finished</DialogTitle><DialogDescription>{said(r)}.</DialogDescription></DialogHeader>
      {!!r.lost.size && (
        <div className="space-y-1">
          <p className="font-medium">Some values did not fit and were left out</p>
          <ul className="text-[13px] text-muted-foreground">{[...r.lost].map(([label, l]) => <li key={label}>{label}: {l.count.toLocaleString()}, like {[...l.examples].map(e => `"${e}"`).join(', ')}</li>)}</ul>
        </div>
      )}
      {!!r.problems.length && (
        <div className="space-y-2">
          <p className="font-medium">{plural(r.problems.length, 'row needs', 'rows need')} a look</p>
          <ul className="max-h-60 divide-y overflow-y-auto rounded-lg border">{r.problems.slice(0, 200).map((p, i) => <li key={i} className="px-3 py-2"><p className="truncate">{p.name} <span className="text-xs text-muted-foreground">row {r.lines[p.row - 1]}</span></p><p className="text-[13px] text-muted-foreground">{p.reason}</p></li>)}</ul>
        </div>
      )}
      <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
    </>
  )
}
