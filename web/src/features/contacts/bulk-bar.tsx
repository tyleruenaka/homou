import { Download, Mail, MessageSquare, Phone, ShieldCheck, Tag, Trash2, UserRound, UserRoundCheck, X, Zap } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TagPicker } from '@/components/app/tags'
import { AssignPicker, useMay, type Things } from '@/features/records/assign'
import { EditManyButton } from '@/features/records/edit-many'
import { ConsentForList } from '@/features/settings/registration/consent-list'
import { StartFromContacts } from '@/features/phone/start-calling'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { queryClient, useTags } from '@/lib/queries'
import { deleteContacts, moveToLeads } from './data'
import { MessageManyDialog } from './message-many'
import { exportContacts } from './export'

/** Floats over the bottom of a list while something in it is ticked. `children` are the things to do. */
export function SelectionBar({ label, count, total, onSelectAll, onClear, children }: { label: string; count: number; total: number; onSelectAll: () => void; onClear: () => void; children: ReactNode }) {
  return (
    <>
      {/* Toasts sit above the bar instead of on top of its buttons. */}
      <style>{'[data-sonner-toaster] { --offset-bottom: 5rem !important; --mobile-offset-bottom: 5rem !important }'}</style>
      <div role="toolbar" aria-label={label} className="absolute inset-x-3 bottom-14 z-30 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-0.5 overflow-x-auto rounded-xl border bg-popover p-1.5 shadow-lg [scrollbar-width:none] [&>*]:shrink-0">
        <Button variant="ghost" size="icon-sm" aria-label="Clear selection" title="Clear selection" onClick={onClear}><X /></Button>
        <span className="pr-2 font-medium tabular-nums">{count.toLocaleString()} selected</span>
        {count < total && <Button variant="ghost" size="sm" className="text-brand" onClick={onSelectAll}>Select all {total.toLocaleString()}</Button>}
        <span className="mx-1 h-5 w-px bg-border" />
        {children}
      </div>
    </>
  )
}
export function AssignButton({ things, onDone }: { things: Things; onDone?: () => void }) {
  return !useMay()('give') ? null : <AssignPicker things={things} name="ticked" side="top" onDone={onDone}><Button variant="ghost" size="sm"><UserRound />Assign</Button></AssignPicker>
}
const SHORT = '@max-[82rem]/list:sr-only'
/** What you can do to everyone who is ticked. */
export function BulkBar({ ids, total, cold, onSelectAll, onClear }: { ids: string[]; total: number; /** Some of them are cold leads. */ cold: boolean; onSelectAll: () => void; onClear: () => void }) {
  const { data: tags = [] } = useTags(), may = useMay()
  const [agreed, setAgreed] = useState(false)
  const [message, setMessage] = useState<{ channel: 'sms' | 'email'; open: boolean }>({ channel: 'sms', open: false })
  const [joining, setJoining] = useState(false), [calling, setCalling] = useState(false)
  const setTag = async (tagId: string, on: boolean) => {
    const change = (who: string[], add: boolean) => api.post<{ changed: string[] }>('/contacts/tags', { ids: who, [add ? 'add' : 'remove']: [tagId] })
    // A few thousand people take a couple of seconds.
    const id = ids.length > 500 ? toast.loading(`Updating ${plural(ids.length, 'person', 'people')}`) : undefined
    try {
      const { changed } = await change(ids, on)
      const name = queryClient.getQueryData<typeof tags>(['tags'])?.find(t => t.id === tagId)?.name ?? 'Tag'
      if (!changed.length) return void toast(on ? `They all have "${name}" already` : `None of them has "${name}"`, { id })
      const undo = () => { const going = change(changed, !on); if (changed.length > 500) toast.promise(going, { loading: 'Taking it back', success: 'Taken back' }); going.catch(showError) }
      toast.success(`"${name}" ${on ? 'added to' : 'removed from'} ${plural(changed.length, 'person', 'people')}`, { id, action: { label: 'Undo', onClick: undo } })
    } catch (err) { toast.dismiss(id); showError(err) }
  }
  return (
    <>
      <SelectionBar label="Actions for the selected people" count={ids.length} total={total} onSelectAll={onSelectAll} onClear={onClear}>
        <div className="contents @max-[82rem]/list:[&>button:not([title])>svg]:hidden">
          <AssignButton things={{ what: 'contacts', ids }} onDone={onClear} />
          <EditManyButton what="contacts" ids={ids} />
          {cold && <Button variant="ghost" size="sm" onClick={() => void moveToLeads(ids).then(onClear)}><UserRoundCheck />Move to leads</Button>}
          <TagPicker value={[]} onChange={([id]) => void setTag(id, true)}><Button variant="ghost" size="sm"><Tag />Add tag</Button></TagPicker>
          <Popover>
            <PopoverTrigger asChild><Button variant="ghost" size="sm">Remove tag</Button></PopoverTrigger>
            <PopoverContent className="w-60 p-0">
              <Command><CommandInput placeholder="Find a tag" /><CommandList><CommandEmpty>No tags</CommandEmpty><CommandGroup>{tags.filter(t => t.contactCount).map(t => <CommandItem key={t.id} value={t.name} onSelect={() => void setTag(t.id, false)}><span className="size-2 rounded-full" style={{ background: t.color }} /><span className="truncate">{t.name}</span></CommandItem>)}</CommandGroup></CommandList></Command>
            </PopoverContent>
          </Popover>
          {may('bulk') && <><Button variant="ghost" size="sm" onClick={() => setJoining(true)}><Zap />Add to automation</Button>
          <Button variant="ghost" size="sm" title="Text" onClick={() => setMessage({ channel: 'sms', open: true })}><MessageSquare /><span className={SHORT}>Text</span></Button>
          <Button variant="ghost" size="sm" title="Email" onClick={() => setMessage({ channel: 'email', open: true })}><Mail /><span className={SHORT}>Email</span></Button></>}
          {may('calls') && <Button variant="ghost" size="sm" title="Call, one after another" onClick={() => setCalling(true)}><Phone /><span className={SHORT}>Call</span></Button>}
          <Button variant="ghost" size="icon-sm" aria-label="They agreed to texts" title="They agreed to texts" onClick={() => setAgreed(true)}><ShieldCheck /></Button>
          {may('export') && <Button variant="ghost" size="icon-sm" aria-label="Export" title="Export" onClick={() => void exportContacts(ids)}><Download /></Button>}
          {may('delete') && <Button variant="ghost" size="icon-sm" aria-label="Delete" title="Delete" className="text-destructive hover:text-destructive" onClick={() => void deleteContacts({ ids }).then(ok => { if (ok) onClear() })}><Trash2 /></Button>}
        </div>
      </SelectionBar>
      <AddPeopleDialog contactIds={ids} open={joining} onOpenChange={setJoining} />
      <StartFromContacts ids={ids} open={calling} onOpenChange={setCalling} />
      <ConsentForList ids={ids} open={agreed} onOpenChange={setAgreed} />
      <MessageManyDialog channel={message.channel} ids={ids} open={message.open} onOpenChange={open => setMessage(m => ({ ...m, open }))} />
    </>
  )
}
