import { useMutation } from '@tanstack/react-query'
import { CalendarDays, CircleDollarSign, FolderClosed, FolderInput, FolderPlus, Hash, Link2, ListChecks, Mail, Phone, Plus, SquareCheck, TextCursorInput, TextInitial, Trash2, Type, UserRound, X, type LucideIcon } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { byFolder, type FieldKind } from '@shared/fields'
import type { CustomField } from '@shared/types'
import { FolderPicker } from '@/components/app/folder-picker'
import { NameFolder, useFolderNames } from '@/components/app/folder-rail'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { NameInput } from '@/features/contacts/name-input'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient, useFields } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { CopyTag, stillUsed, type UsedBy } from './values'

type RecordKind = CustomField['object']
const KINDS: Record<FieldKind, { label: string; icon: LucideIcon }> = {
  text: { label: 'Short text', icon: Type }, longtext: { label: 'Long text', icon: TextInitial }, number: { label: 'Number', icon: Hash }, money: { label: 'Money', icon: CircleDollarSign }, date: { label: 'Date', icon: CalendarDays },
  select: { label: 'Pick one', icon: ListChecks }, multiselect: { label: 'Pick several', icon: ListChecks }, checkbox: { label: 'Yes or no', icon: SquareCheck }, url: { label: 'Link', icon: Link2 }, email: { label: 'Email', icon: Mail }, phone: { label: 'Phone', icon: Phone }, member: { label: 'Teammate', icon: UserRound },
}
/** Types that can turn into each other without breaking what is already saved. */
const FAMILIES: FieldKind[][] = [['text', 'longtext', 'url', 'email', 'phone'], ['number', 'money']]
const RECORDS: [RecordKind, string][] = [['contact', 'Contacts'], ['company', 'Companies'], ['opportunity', 'Opportunities']]
const hasChoices = (type: FieldKind) => type === 'select' || type === 'multiselect'

export function FieldSettings() {
  const { data, isPending } = useFields()
  const [object, setObject] = useState<RecordKind>('contact'), [view, setView] = useState<'fields' | 'folders'>('fields'), [only, setOnly] = useState<string | null>(null)
  const [editing, setEditing] = useState<CustomField | 'new' | null>(null), [naming, setNaming] = useState(false)
  const groups = byFolder(data?.filter(f => f.object === object) ?? []), fields = groups.flatMap(([, list]) => list), used = groups.map(([name]) => name).filter(Boolean)
  const kept = useFolderNames(`${object}_folders`, used), folders = [...used, ...kept.names.filter(n => !used.includes(n))]
  const show = (next: { object?: RecordKind; view: 'fields' | 'folders'; only?: string | null }) => { if (next.object) setObject(next.object); setView(next.view); setOnly(next.only ?? null); setNaming(false) }
  const setAll = (next: (old: CustomField[]) => CustomField[]) => queryClient.setQueryData<CustomField[]>(['fields'], old => old && next(old))
  const patch = (field: CustomField, body: Partial<CustomField>) => { setAll(old => old.map(f => (f.id === field.id ? { ...f, ...body } : f))); api.patch(`/fields/${field.id}`, body).catch(putBack('fields')) }
  const arrange = (list: CustomField[]) => { const next = byFolder(list).flatMap(([, l]) => l); setAll(old => [...old.filter(f => f.object !== object), ...next]); api.post('/fields/order', { ids: next.map(f => f.id), folders: Object.fromEntries(next.map(f => [f.id, f.folder])) }).catch(putBack('fields')) }
  const move = (field: CustomField, folder: string | null) => { arrange([...fields.filter(f => f.id !== field.id), { ...field, folder: folder && kept.add(folder) }]); kept.keep(field.folder) }
  const rename = (from: string, to: string) => { const name = kept.rename(from, to); if (name && used.includes(from)) arrange(fields.map(f => (f.folder === from ? { ...f, folder: name } : f))) }
  const latest = () => queryClient.getQueryData<CustomField[]>(['fields'])!.filter(f => f.object === object)
  const dissolve = (folder: string) => {
    const ids = fields.filter(f => f.folder === folder).map(f => f.id), back = kept.remove(folder)
    const undo = () => { back(); if (ids.length) arrange(byFolder(latest()).flatMap(([, list]) => list).map(f => (ids.includes(f.id) && !f.folder ? { ...f, folder } : f))) }
    if (ids.length) arrange(fields.map(f => (f.folder === folder ? { ...f, folder: null } : f)))
    toast(`Removed the folder "${folder}"`, { description: ids.length ? 'Its fields are still here, in no folder.' : undefined, duration: 10_000, action: { label: 'Undo', onClick: undo } })
  }
  const remove = (field: CustomField) => {
    const { name, type, options, position, key, folder } = field
    setAll(old => old.filter(f => f.id !== field.id))
    kept.keep(folder)
    // What people had filled in is kept, so Undo brings everything back.
    api.del<UsedBy>(`/fields/${field.id}`).then(r => toast(`Deleted "${name}"`, { description: stillUsed(r), duration: 10_000, action: { label: 'Undo', onClick: () => void api.post('/fields', { object: field.object, name, type, options, position, key, folder }).catch(showError) } }), putBack('fields'))
  }
  const rows = only ? fields.filter(f => f.folder === only) : fields
  const sort = (ids: string[], moved: string, over: string) => {
    const at = (id: string) => fields.find(f => f.id === id)!, { name, folder: from } = at(moved), { folder } = at(over), next = ids.map(id => (id === moved ? { ...at(id), folder } : at(id)))
    arrange(only ? fields.flatMap(f => (f.folder !== only ? [f] : f.id === rows[0].id ? next : [])) : next)
    if (folder === from) return
    kept.keep(from)
    const place = (f: CustomField) => { const i = fields.findIndex(x => x.id === f.id); return i < 0 ? fields.length : i }
    toast(folder ? `"${name}" is in the folder "${folder}" now` : `"${name}" is in no folder now`, { action: { label: 'Undo', onClick: () => arrange(latest().map(f => (f.id === moved ? { ...f, folder: from } : f)).sort((a, b) => place(a) - place(b))) } })
  }
  return (
    <div className="space-y-4">
      <ToggleGroup type="single" variant="outline" size="sm" value={object} onValueChange={v => v && show({ object: v as RecordKind, view })} aria-label="Fields of">{RECORDS.map(([k, label]) => <ToggleGroupItem key={k} value={k}>{label}<Count n={data?.filter(f => f.object === k).length} /></ToggleGroupItem>)}</ToggleGroup>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={v => v && show({ view: v as 'fields' })} aria-label="Fields or folders" className="mr-auto"><ToggleGroupItem value="fields">Fields<Count n={fields.length} /></ToggleGroupItem><ToggleGroupItem value="folders">Folders<Count n={folders.length} /></ToggleGroupItem></ToggleGroup>
        <Button size="sm" variant="outline" onClick={() => { show({ view: 'folders' }); setNaming(true) }}><FolderPlus />New folder</Button>
        <Button size="sm" variant="outline" onClick={() => setEditing('new')}><Plus />Add field</Button>
      </div>
      {only && <Button size="xs" variant="secondary" aria-label={`Show all fields, not only ${only}`} onClick={() => setOnly(null)}><FolderClosed />{only}<X /></Button>}
      {isPending ? <div className="space-y-2"><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : view === 'folders' ? (
        !folders.length && !naming ? <EmptyState icon={FolderClosed} title="No folders yet" description="Put fields that belong together in a folder. They show under its name on every record." /> : (
          <SortableList ids={used} onReorder={names => arrange([...fields.filter(f => !f.folder), ...names.flatMap(n => fields.filter(f => f.folder === n))])}>
            <div className="divide-y rounded-lg border">
              {naming && <div className="flex h-12 items-center gap-2 pr-3 pl-9"><FolderClosed className="size-4 shrink-0 text-muted-foreground" /><NameFolder className="h-8 max-w-72" onDone={name => { setNaming(false); if (name) kept.add(name) }} /></div>}
              {folders.map(folder => {
                const list = fields.filter(f => f.folder === folder), row = (
                  <>
                    <FolderClosed className="ml-1 size-4 shrink-0 text-muted-foreground" />
                    <NameInput value={folder} label={`Name of the folder ${folder}`} onSave={name => rename(folder, name)} className="font-medium" />
                    <Button variant="ghost" size="xs" disabled={!list.length} className="shrink-0 text-muted-foreground tabular-nums" onClick={() => show({ view: 'fields', only: folder })}>{list.length ? plural(list.length, 'field') : 'Empty'}</Button>
                    <Button variant="ghost" size="icon-xs" aria-label={`Remove the folder ${folder}`} title="Remove the folder, keep its fields" className="shrink-0 text-muted-foreground" onClick={() => dissolve(folder)}><Trash2 /></Button>
                  </>
                )
                return list.length ? <SortableRow key={list.map(f => f.id).sort()[0]} id={folder} label={`the folder ${folder}`} className="h-12 gap-1 px-1.5">{row}</SortableRow> : <div key={folder} className="flex h-12 items-center gap-1 pr-1.5 pl-8.5">{row}</div>
              })}
            </div>
          </SortableList>
        )
      ) : !fields.length ? (
        <EmptyState icon={TextCursorInput} title="No extra fields yet" description={{ contact: 'Keep anything about a person that has no place yet, like a budget, a renewal date or a favorite product.', company: 'Keep anything about a company that has no place yet, like its size or account number.', opportunity: 'Keep anything about an opportunity that has no place yet, like a contract length or a competitor.' }[object]} />
      ) : !rows.length ? (
        <EmptyState icon={FolderClosed} title="This folder is empty" description="Add a field while it is open, or move one here with the folder button beside it." />
      ) : (
        <SortableList ids={rows.map(f => f.id)} onReorder={sort}>
          <div className="divide-y rounded-lg border">
            {rows.map(f => {
              const kind = KINDS[f.type]
              return (
                <SortableRow key={f.id} id={f.id} label={f.name} className="h-12 gap-1 px-1.5">
                  <NameInput value={f.name} label={`Name of ${f.name}`} onSave={name => patch(f, { name })} />
                  <Button variant="ghost" size="xs" className="w-30 shrink-0 justify-start text-muted-foreground" onClick={() => setEditing(f)}><kind.icon />{hasChoices(f.type) ? `${kind.label}, ${f.options.length}` : kind.label}</Button>
                  <div className="flex w-40 shrink-0 @max-lg:w-auto"><FolderPicker names={folders} value={f.folder} none="No folder" onPick={to => move(f, to)}><Button variant={f.folder ? 'outline' : 'ghost'} size="xs" aria-label={`Folder of ${f.name}`} title={f.folder ? `In ${f.folder}. Move to another folder` : 'Put in a folder'} className={cn('max-w-full font-normal', !f.folder && 'text-muted-foreground')}>{f.folder ? <FolderClosed /> : <FolderInput />}<span className="truncate @max-lg:hidden">{f.folder ?? 'No folder'}</span></Button></FolderPicker></div>
                  <div className="flex w-52 justify-start @max-3xl:hidden"><CopyTag tag={`${f.object}.${f.key}`} /></div>
                  <Button variant="ghost" size="icon-xs" aria-label={`Delete ${f.name}`} title="Delete" className="shrink-0 text-muted-foreground" onClick={() => remove(f)}><Trash2 /></Button>
                </SortableRow>
              )
            })}
          </div>
        </SortableList>
      )}
      <Dialog open={!!editing} onOpenChange={o => { if (!o) setEditing(null) }}><DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">{editing && <FieldForm key={editing === 'new' ? 'new' : editing.id} object={object} folders={folders} start={only} addFolder={kept.add} field={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}</DialogContent></Dialog>
    </div>
  )
}
const Count = ({ n }: { n: number | undefined }) => !!n && <span className="text-xs text-muted-foreground tabular-nums">{n}</span>
function FieldForm({ object, folders, start, addFolder, field, onClose }: { object: RecordKind; folders: string[]; start: string | null; addFolder: (name: string) => string | null; field: CustomField | null; onClose: () => void }) {
  const [name, setName] = useState(field?.name ?? ''), [folder, setFolder] = useState(start)
  const [type, setType] = useState<FieldKind>(field?.type ?? 'text')
  // Each choice remembers what it used to be called, so records that have it are renamed too.
  const [choices, setChoices] = useState<{ was: string | null; text: string }[]>(() => [...(field?.options ?? []).map(o => ({ was: o, text: o })), { was: null, text: '' }])
  const types = field ? FAMILIES.find(f => f.includes(field.type)) ?? [field.type] : Object.keys(KINDS) as FieldKind[]
  const filled = choices.map(c => ({ ...c, text: c.text.trim() })).filter(c => c.text)
  const options = [...new Set(filled.map(c => c.text))]
  const removed = field?.options.filter(o => !filled.some(c => c.was === o)) ?? []
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), type, options: hasChoices(type) ? options : [] }
      const renames = Object.fromEntries(filled.filter(c => c.was && c.was !== c.text).map(c => [c.was!, c.text]))
      return field ? api.patch(`/fields/${field.id}`, { ...body, renames }) : api.post('/fields', { ...body, object, folder: folder && addFolder(folder) })
    },
    onSuccess: onClose,
  })
  const ready = !!name.trim() && (!hasChoices(type) || options.length > 0)
  const submit = (e: FormEvent) => { e.preventDefault(); if (ready) save.mutate() }
  const edit = (i: number, text: string) => setChoices(old => { const next = old.map((c, n) => (n === i ? { ...c, text } : c)); return next.at(-1)!.text ? [...next, { was: null, text: '' }] : next })
  return (
    <form onSubmit={submit} className="min-w-0 space-y-4">
      <DialogHeader><DialogTitle>{field ? 'Change field' : `Add a field to ${{ contact: 'contacts', company: 'companies', opportunity: 'opportunities' }[object]}`}</DialogTitle><DialogDescription className="sr-only">Name it and choose what goes in it.</DialogDescription></DialogHeader>
      <div className="space-y-1.5"><Label htmlFor="field-name">Name</Label><Input id="field-name" autoFocus autoComplete="off" value={name} onChange={e => setName(e.target.value)} /></div>
      <div className="space-y-1.5">
        <Label htmlFor="field-type">What goes in it</Label>
        <Select value={type} onValueChange={t => setType(t as FieldKind)} disabled={types.length < 2}>
          <SelectTrigger id="field-type" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{types.map(t => { const { label, icon: Icon } = KINDS[t]; return <SelectItem key={t} value={t}><Icon />{label}</SelectItem> })}</SelectContent>
        </Select>
      </div>
      {hasChoices(type) && (
        <div className="space-y-1.5">
          <Label>Choices</Label>
          <div className="space-y-1.5">
            {choices.map((c, i) => (
              <div key={i} className="flex items-center gap-1">
                <Input aria-label={`Choice ${i + 1}`} placeholder={i === choices.length - 1 ? 'Add a choice' : ''} value={c.text} onChange={e => edit(i, e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && c.text.trim()) { e.preventDefault(); e.currentTarget.closest('div')?.nextElementSibling?.querySelector('input')?.focus() } }} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove choice ${i + 1}`} className={i === choices.length - 1 ? 'invisible' : 'text-muted-foreground'} onClick={() => setChoices(choices.filter((_, n) => n !== i))}><X /></Button>
              </div>
            ))}
          </div>
          {!!removed.length && <p className="text-[13px] text-muted-foreground">Anyone who has {removed.map(r => `"${r}"`).join(', ')} keeps it until you change it.</p>}
        </div>
      )}
      {!field && (
        <div className="space-y-1.5">
          <Label htmlFor="field-folder">Folder</Label>
          <FolderPicker names={folders} value={folder} none="No folder" onPick={setFolder}><Button id="field-folder" type="button" variant="outline" className={cn('w-full justify-start font-normal', !folder && 'text-muted-foreground')}><FolderClosed /><span className="truncate">{folder ?? 'No folder'}</span></Button></FolderPicker>
        </div>
      )}
      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ready || save.isPending}>{field ? 'Save' : 'Add field'}</Button></DialogFooter>
    </form>
  )
}
