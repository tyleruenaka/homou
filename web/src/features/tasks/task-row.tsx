import { Bot, Flag, Plus, Repeat, Zap } from 'lucide-react'
import { use, useEffect, useRef, type ReactNode } from 'react'
import type { TaskView } from '@shared/types'
import { Button } from '@/components/ui/button'
import { dayLabel } from '@/lib/format'
import { cn } from '@/lib/utils'
import { PersonAvatar, useAssignees } from '@/components/app/person'
import { useMay } from '@/features/records/assign'
import { AssignedCell, ContactCell, DueCell, NotesCell, PriorityCell, TitleCell, TypeCell, type CellProps } from './cells'
import { dueLabel, repeatLabel } from './parse'
import { TaskCheck, useTick } from './task-check'
import { actionLabel, TaskMenu, useTaskAction } from './task-menu'
import { PRIORITIES, TASK_TYPES } from './tasks'
import { DraftContext, NEW } from './use-draft'

const Field = ({ label, children }: { label: string; children: ReactNode }) => <div className="grid grid-cols-[4rem_minmax(0,1fr)] items-start gap-2"><span aria-hidden className="pt-1.5 text-[13px] text-muted-foreground">{label}</span>{children}</div>
/** All the cells of one task below each other, for where a row has no room for them. */
function Fields({ children, ...props }: CellProps & { children: ReactNode }) {
  return (
    <div data-boxed className="group/row space-y-2">
      <TitleCell {...props} lines />
      {/* In a new one it is filled in already. Later it can still turn out to be about someone else. */}
      {!(props.within?.contactId && props.task.id === NEW) && <Field label="Contact"><ContactCell {...props} /></Field>}
      <Field label="Assigned to"><AssignedCell {...props} /></Field>
      <Field label="Due"><DueCell {...props} /></Field>
      <Field label="Type"><TypeCell {...props} /></Field>
      <Field label="Priority"><PriorityCell {...props} /></Field>
      <Field label="Notes"><NotesCell {...props} inline /></Field>
      <div className="flex items-center gap-1 pt-1">{children}</div>
    </div>
  )
}
const CARD = 'my-1 rounded-lg border bg-card p-3'
export function NewTaskCard(props: CellProps) {
  const draft = use(DraftContext)!
  return (
    <div {...draft.row} className={CARD}>
      <Fields {...props}>
        <Button data-press size="sm" variant="secondary" disabled={!draft.text.trim()} onClick={() => draft.submit(false)}>Add task</Button>
        <Button data-press size="sm" variant="ghost" onClick={draft.drop}>Cancel</Button>
      </Fields>
    </div>
  )
}
export function AddTaskLine({ onAdd, className }: { onAdd: () => void; className?: string }) {
  return useMay()('write') && <button type="button" data-adds-task onClick={onAdd} className={cn('flex w-full items-center gap-4 rounded-md text-left text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', className)}><Plus className="size-4" />Add task</button>
}

/** One task in two calm lines. A tap opens all of it in place. */
export function TaskRow({ task: t, open, onOpenChange, within, sheet }: CellProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { team, me } = useAssignees(), { ticked, tick } = useTick(t), act = useTaskAction(), ref = useRef<HTMLLIElement>(null)
  const type = TASK_TYPES.find(x => x.value === t.type)!, priority = PRIORITIES.find(p => p.value === t.priority)!
  const late = !t.completedAt && !!t.dueAt && t.dueAt < Date.now(), can = t.type !== 'todo' && !!t.contactId && !t.completedAt
  useEffect(() => { if (open) ref.current?.scrollIntoView({ block: 'nearest' }) }, [open])
  if (open) return (
    <li ref={ref} data-task={t.id} className={CARD} onKeyDown={e => { if (e.key === 'Escape' && e.currentTarget.contains(e.target as Node)) { e.stopPropagation(); onOpenChange(false) } }}>
      <Fields task={t} within={within} sheet={sheet}>
        <Button size="sm" variant="ghost" className="-ml-2" onClick={() => { tick(); onOpenChange(false) }}>{t.completedAt ? 'Not done' : 'Done'}</Button>
        {can && <Button size="sm" variant="ghost" onClick={() => void act(t)}><type.icon />{type.label}</Button>}
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => onOpenChange(false)}>Close</Button>
        <TaskMenu task={t} within={within} sheet={sheet} className="size-8" />
      </Fields>
    </li>
  )
  const about = [!within?.contactId && t.contactName, (!within?.opportunityId && t.opportunityName) || (!within?.companyId && !within?.contactId && t.companyName)].filter(Boolean).join(' · ')
  const when = t.completedAt ? `Done ${dayLabel(t.completedAt).replace(/^(Today|Yesterday)/, w => w.toLowerCase())}` : t.dueAt ? dueLabel(t.dueAt) : ''
  return (
    <li ref={ref} data-task={t.id} className="flex min-h-11 items-center gap-3 rounded-lg px-2.5 hover:bg-muted/60">
      <TaskCheck task={t} ticked={ticked} onTick={tick} className={cn((when || about) && 'mt-2.5 self-start')} />
      <button type="button" data-task-title aria-expanded={false} onClick={() => onOpenChange(true)} className="min-w-0 flex-1 rounded-sm py-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="flex items-center gap-2">
          <span className={cn('min-w-0 truncate', ticked && 'text-muted-foreground line-through decoration-muted-foreground/60')}>{t.title}</span>
          {t.type !== 'todo' && !can && !t.completedAt && <type.icon className="size-3 shrink-0 text-muted-foreground" aria-label={type.label} />}
          {t.priority !== 'none' && !t.completedAt && <Flag className={cn('size-3 shrink-0', priority.className)} aria-label={`${priority.label} priority`} />}
          {t.repeat && <Repeat className="size-3 shrink-0 text-muted-foreground" aria-label={repeatLabel(t.repeat)} />}
          {t.source === 'agent' ? <Bot className="size-3 shrink-0 text-muted-foreground" aria-label="Added by AI" /> : t.source === 'workflow' && <Zap className="size-3 shrink-0 text-muted-foreground" aria-label="Added by an automation" />}
        </span>
        {(when || about) && <span className="block truncate text-[13px] text-muted-foreground tabular-nums">{when && <span className={cn(late && 'text-destructive')}>{when}</span>}{when && about && ' · '}{about}</span>}
      </button>
      {t.assignedId && (team.length === 1 || t.assignedId !== me.id) && <PersonAvatar id={t.assignedId} alone />}
      {can && <Button variant="outline" size="xs" aria-label={actionLabel(t)} onClick={() => void act(t)}><type.icon />{type.label}</Button>}
    </li>
  )
}
