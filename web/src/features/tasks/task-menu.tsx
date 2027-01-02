import { useQuery } from '@tanstack/react-query'
import { Building2, Ellipsis, KanbanSquare, Repeat, StickyNote, Trash2, UserRound, UserRoundCheck } from 'lucide-react'
import { useState } from 'react'
import type { ContactView, OpportunityView, TaskView } from '@shared/types'
import { ContactSearch } from '@/components/app/contact'
import { PersonAvatar, useAssignees } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { usePhone } from '@/features/phone/phone-provider'
import { useGive, useMay } from '@/features/records/assign'
import type { useSheet } from '@/features/records/sheets'
import { api, showError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useWriteTo } from './contact-actions'
import { REPEATS } from './due-picker'
import { NotesBox } from './notes-box'
import { repeatLabel } from './parse'
import { patchTask, removeTask, TASK_TYPES, type Links } from './tasks'

/** Starts the call, or opens the conversation for a text or email task. */
export function useTaskAction() {
  const { call } = usePhone()
  const write = useWriteTo()
  return async (t: TaskView) => {
    if (!t.contactId) return
    if (t.type === 'sms' || t.type === 'email') return write(t.contactId, t.type)
    const c = await api.get<ContactView>(`/contacts/${t.contactId}`).catch(showError)
    if (c && !c.phone) return showError(new Error(`${c.name} has no phone number`))
    if (c?.phone) call({ phone: c.phone, contactId: c.id, name: c.name, taskId: t.id, opportunityId: t.opportunityId, place: 'Task' })
  }
}
export const actionLabel = (t: TaskView) => `${{ call: 'Call', sms: 'Text', email: 'Email', todo: '' }[t.type]} ${t.contactName}`

/** What changes when a task becomes somebody else's. Its opportunity goes, because that was the other one's, unless this is the list of that opportunity. */
export const givenTo = (t: TaskView, c: ContactView | null, within?: Links) => ({
  contactId: c?.id ?? null, contactName: c?.name ?? null, companyName: t.companyId ? t.companyName : c?.companyName ?? null,
  ...(!within?.opportunityId && c?.id !== t.contactId && { opportunityId: null, opportunityName: null }),
})
export const useContactDeals = (contactId: string | null) => useQuery({ queryKey: ['opportunities', 'for', { contactId: contactId ?? undefined }], queryFn: () => api.get<OpportunityView[]>(`/opportunities?contactId=${contactId}`), enabled: !!contactId }).data ?? []

type Props = { task: TaskView; within?: Links; /** How to look at a record without leaving. */ sheet?: ReturnType<typeof useSheet>['open']; className?: string }
/** Everything about a task that has no column of its own here. */
export function TaskMenu({ task: t, within, sheet, className }: Props) {
  // The search or the notes take the place of the menu. Beside it there is no room for them on a phone.
  const [shown, setShown] = useState<'contact' | 'notes' | null>(null), [last, setLast] = useState<'contact' | 'notes'>('contact'), close = () => setShown(null)
  const show = (what: 'contact' | 'notes') => { setShown(what); setLast(what) }
  const give = (c: ContactView | null) => { close(); void patchTask(t.id, givenTo(t, c, within)) }
  return (
    <Popover open={!!shown} onOpenChange={o => { if (!o) close() }}>
      <DropdownMenu>
        <PopoverAnchor asChild><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${t.title}`} title="More" className={cn('text-muted-foreground', className)}><Ellipsis /></Button></DropdownMenuTrigger></PopoverAnchor>
        <DropdownMenuContent align="end" className="min-w-52" onCloseAutoFocus={e => { if (shown) e.preventDefault() }}><Items task={t} within={within} sheet={sheet} show={show} /></DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent className={cn('w-72 p-0', last === 'notes' && 'w-80 max-w-[calc(100vw-1rem)] p-1')} align="end">{last === 'contact' ? <ContactSearch value={t.contactId} onPick={give} onClear={() => give(null)} /> : <NotesBox value={t.description} onSave={description => void patchTask(t.id, { description })} onDone={close} />}</PopoverContent>
    </Popover>
  )
}
function Items({ task: t, within, sheet, show }: Props & { show: (what: 'contact' | 'notes') => void }) {
  const act = useTaskAction(), deals = useContactDeals(t.contactId), type = TASK_TYPES.find(x => x.value === t.type)!, { team, me } = useAssignees(), give = useGive(), may = useMay()('give')
  const records = sheet ? [
    t.contactId && t.contactId !== within?.contactId && { icon: UserRound, label: `Open ${t.contactName}`, go: () => sheet('contact', t.contactId!) },
    t.opportunityId && t.opportunityId !== within?.opportunityId && { icon: KanbanSquare, label: 'Open opportunity', go: () => sheet('deal', t.opportunityId!) },
    t.companyId && t.companyId !== within?.companyId && { icon: Building2, label: `Open ${t.companyName}`, go: () => sheet('company', t.companyId!) },
  ].filter(r => !!r) : []
  const can = t.type !== 'todo' && t.contactId && !t.completedAt
  return (
    <>
      {can && <DropdownMenuItem onSelect={() => void act(t)}><type.icon />{actionLabel(t)}</DropdownMenuItem>}
      {records.map(r => <DropdownMenuItem key={r.label} onSelect={r.go}><r.icon /><span className="truncate">{r.label}</span></DropdownMenuItem>)}
      {(can || records.length > 0) && <DropdownMenuSeparator />}
      <DropdownMenuItem onSelect={() => show('contact')}><UserRound />{t.contactId ? 'Change contact' : 'Choose a contact'}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => show('notes')}><StickyNote />{t.description ? 'Notes' : 'Add notes'}</DropdownMenuItem>
      {may && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><UserRoundCheck />Assign to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto" collisionPadding={8}>
            <DropdownMenuRadioGroup value={t.assignedId ?? ''} onValueChange={id => void give({ what: 'tasks', ids: [t.id], name: t.title, about: t.contactName }, id ? { kind: 'member', id } : { kind: 'nobody' })}>
              {team.filter(p => p.status === 'active' || p.status === 'invited').map(p => <DropdownMenuRadioItem key={p.id} value={p.id}><PersonAvatar id={p.id} />{p.id === me.id ? 'You' : p.name}</DropdownMenuRadioItem>)}
              <DropdownMenuRadioItem value=""><PersonAvatar id={null} />Nobody</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {deals.length > 0 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><KanbanSquare />Opportunity</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-w-[min(18rem,calc(100vw-15rem))]" collisionPadding={8}>
            <DropdownMenuRadioGroup value={t.opportunityId ?? ''} onValueChange={id => void patchTask(t.id, { opportunityId: id || null }, { opportunityId: id || null, opportunityName: deals.find(o => o.id === id)?.name ?? null })}>
              <DropdownMenuRadioItem value="">None</DropdownMenuRadioItem>{deals.map(o => <DropdownMenuRadioItem key={o.id} value={o.id}><span className="truncate">{o.name}</span></DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><Repeat />{t.repeat ? repeatLabel(t.repeat) : 'Repeat'}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent collisionPadding={8}>{REPEATS.map(r => <DropdownMenuItem key={r ? repeatLabel(r) : ''} onSelect={() => void patchTask(t.id, { repeat: r })}>{r ? repeatLabel(r) : 'Does not repeat'}</DropdownMenuItem>)}</DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onSelect={() => removeTask(t.id, 'Task deleted')}><Trash2 />Delete</DropdownMenuItem>
    </>
  )
}
/** At the end of a row: the call or message it is about, and everything else. */
export function TaskActions({ task: t, className, ...props }: Props) {
  const act = useTaskAction(), type = TASK_TYPES.find(x => x.value === t.type)!
  return (
    <div className={cn('flex h-fit items-center rounded-md border bg-background', className)}>
      {t.type !== 'todo' && t.contactId && !t.completedAt && <Button variant="ghost" size="icon-xs" tabIndex={-1} aria-label={actionLabel(t)} title={actionLabel(t)} className="text-muted-foreground" onClick={() => void act(t)}><type.icon /></Button>}
      <TaskMenu task={t} {...props} />
    </div>
  )
}
