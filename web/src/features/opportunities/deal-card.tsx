import { CalendarDays, CircleCheckBig, Clock } from 'lucide-react'
import type { CustomField, OpportunityView, TaskView } from '@shared/types'
import { valueText } from '@/features/contacts/data'
import { AssignFace } from '@/features/records/assign'
import { dayLabel, phoneText, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { daysInStage, isStale, statusOf, type StageView } from './deals'

/** What can be shown on a card, in the order it appears. Custom fields are added as "custom.<key>". */
export const CARD_FIELDS = [
  { key: 'contact', label: 'Contact' }, { key: 'company', label: 'Company' }, { key: 'value', label: 'Value' }, { key: 'close', label: 'Expected close' }, { key: 'task', label: 'Next task' },
  { key: 'days', label: 'Days in stage' }, { key: 'source', label: 'Source' }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }, { key: 'created', label: 'Added on' },
]
export const DEFAULT_CARD_FIELDS = ['contact', 'company', 'value', 'close', 'task']

export function customText(field: CustomField, value: unknown) {
  // A card has no room for what is not the case.
  return field.type === 'checkbox' && value !== true ? '' : valueText(field.type, value)
}

/** `stageOf`: when the columns are teammates, the stage of each card. Then the card names it. */
export type CardContext = { show: string[]; stage: StageView; stageOf?: Map<string, StageView>; customFields: CustomField[]; money: (cents: number) => string }
export function DealCard({ deal: o, task, ctx: { show, stage: column, stageOf, customFields, money }, className }: { deal: OpportunityView; task?: TaskView; ctx: CardContext; className?: string }) {
  const on = (key: string) => show.includes(key), stage = stageOf?.get(o.stageId) ?? column
  const people = [stageOf && o.stageName, on('contact') && o.contactName !== o.name && o.contactName, on('company') && o.companyName !== o.name && o.companyName].filter(Boolean).join(' · ')
  const stale = isStale(o, stage)
  const extra = [on('source') && o.source, on('email') && o.contactEmail, on('phone') && phoneText(o.contactPhone), on('created') && `Added ${dayLabel(o.createdAt)}`].filter(Boolean) as string[]
  const custom = customFields.filter(f => on(`custom.${f.key}`)).map(f => ({ name: f.name, text: customText(f, o.custom[f.key]) })).filter(f => f.text)
  const footer = (on('value') && o.valueCents > 0) || (on('close') && o.expectedCloseAt) || stale || on('days') || o.status !== 'open'
  return (
    <div className={cn('rounded-lg border bg-card p-3 text-left', className)}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 leading-snug font-medium">{o.name}</p>
          {people && <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{people}</p>}
        </div>
        <AssignFace things={{ what: 'opportunities', ids: [o.id], name: o.name, about: o.contactName }} value={o.assignedId} contacts={o.contactAssignedId} name={`card:${o.id}`} />
      </div>
      {extra.map(text => <p key={text} className="mt-1 truncate text-xs text-muted-foreground">{text}</p>)}
      {custom.map(f => <p key={f.name} className="mt-1 truncate text-xs"><span className="text-muted-foreground">{f.name}: </span>{f.text}</p>)}
      {footer && (
        <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
          {on('value') && o.valueCents > 0 && <span className="text-[13px] font-medium text-foreground">{money(o.valueCents)}</span>}
          {o.status !== 'open' && <span className={cn('font-medium', statusOf(o.status).className)}>{statusOf(o.status).label}</span>}
          {on('close') && o.expectedCloseAt && <span className={cn('flex items-center gap-1', o.status === 'open' && o.expectedCloseAt < Date.now() - 86_400_000 && 'text-destructive')} title="Expected close"><CalendarDays className="size-3" />{dayLabel(o.expectedCloseAt)}</span>}
          {(stale || on('days')) && <span className={cn('ml-auto flex items-center gap-1', stale && 'font-medium text-warning')} title={`${plural(daysInStage(o), 'day')} in ${stage.name}`}><Clock className="size-3" />{daysInStage(o)}d</span>}
        </div>
      )}
      {on('task') && task && <p className="mt-2 flex items-center gap-1.5 border-t pt-2 text-xs text-muted-foreground"><CircleCheckBig className="size-3 shrink-0" /><span className="truncate">{task.title}</span>{task.dueAt && <span className={cn('ml-auto shrink-0', task.dueAt < Date.now() && 'text-destructive')}>{dayLabel(task.dueAt)}</span>}</p>}
    </div>
  )
}
