import { Check, ChevronDown } from 'lucide-react'
import type { Interest, PersonStatus, PersonView } from '@shared/campaigns'
import type { WorkflowSummary } from '@shared/views'
import { INTEREST_LABELS, INTERESTS } from '@shared/campaigns'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { readable } from '@/features/conversations/data'
import { cn } from '@/lib/utils'
import { firstOf, percent } from './email-text'
import { STATE, stateOf } from './state'

const DOT: Record<Interest, string> = { interested: 'bg-success', meeting: 'bg-success', question: 'bg-brand', later: 'bg-warning', not_interested: 'bg-muted-foreground/50', wrong_person: 'bg-muted-foreground/50', out_of_office: 'bg-muted-foreground/50' }
export function InterestBadge({ interest, className }: { interest: Interest; className?: string }) {
  return <span className={cn('inline-flex h-5 max-w-full items-center gap-1.5 rounded-md border px-1.5 text-xs whitespace-nowrap', className)}><span className={cn('size-1.5 shrink-0 rounded-full', DOT[interest])} /><span className="truncate">{INTEREST_LABELS[interest]}</span></span>
}
/** What their answer means, changed with two clicks. */
export function InterestMenu({ value, onChange, name, align = 'start', className }: { value: Interest | null; onChange: (value: Interest | null) => void; name: string; align?: 'start' | 'end'; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Label for ${name}: ${value ? INTEREST_LABELS[value] : 'none'}`} className={cn('group/label inline-flex max-w-full items-center gap-1 rounded-md text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}>
          {value ? <InterestBadge interest={value} className="group-hover/label:border-foreground/30" /> : <span className="inline-flex h-5 items-center rounded-md border border-dashed px-1.5 whitespace-nowrap text-muted-foreground group-hover/label:border-foreground/30 group-hover/label:text-foreground">Add label</span>}
          <ChevronDown className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover/label:opacity-100 group-data-[state=open]/label:opacity-100" />
        </button>
      </DropdownMenuTrigger>
      {/* In a table row, a click in the menu must not also open the row. */}
      <DropdownMenuContent align={align} className="w-44" onClick={e => e.stopPropagation()}>
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Their reply means</DropdownMenuLabel>
        {INTERESTS.map(i => <DropdownMenuItem key={i} onSelect={() => { if (i !== value) onChange(i) }}><span className={cn('size-2 rounded-full', DOT[i])} />{INTEREST_LABELS[i]}{i === value && <Check className="ml-auto" />}</DropdownMenuItem>)}
        {value && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => onChange(null)}>No label</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const LOOKS: Record<PersonStatus, string> = { waiting: 'text-muted-foreground', active: '', paused: 'text-warning', replied: 'text-success', done: 'text-muted-foreground', bounced: 'text-destructive', unsubscribed: 'text-muted-foreground', stopped: 'text-muted-foreground', failed: 'text-destructive' }
/** Why someone is held or over. Null when it only says again what `where` says. */
export const noteOf = ({ where, note }: Pick<PersonView, 'where' | 'note'>) => (note && !where.includes(note) && note.toLowerCase() !== `they ${where.toLowerCase()}` ? note : null)
/** Where someone is in an automation, and below it why they are held or over. */
export function PersonState({ person: p }: { person: Pick<PersonView, 'status' | 'where' | 'note'> }) {
  const note = p.note?.startsWith('Blank: ') ? null : noteOf(p)
  return <span title={note ? `${p.where}. ${note}` : p.where} className="block min-w-0 leading-tight"><span className={cn('block truncate', LOOKS[p.status])}>{p.where}</span>{note && <span className="block truncate text-xs text-muted-foreground">{note}</span>}</span>
}

/** On, Paused, Off or Draft, with its dot. */
export function StateBadge({ workflow: w, className }: { workflow: Pick<WorkflowSummary, 'status' | 'versionId' | 'launchedAt' | 'practice' | 'holdUp' | 'finishedAt'>; className?: string }) {
  const state = stateOf(w), on = state === 'on'
  return <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-[13px] font-normal text-muted-foreground', className)}><span className={cn('size-1.5 rounded-full', state === 'paused' || (on && w.holdUp && !w.holdUp.calm) ? 'bg-warning' : on ? 'bg-success' : 'bg-muted-foreground/50')} />{on && w.practice ? 'Practice' : STATE[state]}</span>
}
export const CampaignBadge = () => <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-brand-soft px-1.5 text-xs font-medium whitespace-nowrap text-brand">Email campaign</span>
/** A rate with the count behind it. Says so when it is not measured, because 0% would be wrong. */
export function Rate({ n, of, tracked = true, className }: { n: number; of: number; tracked?: boolean; className?: string }) {
  if (!tracked && !n && of) return <span className={cn('text-xs whitespace-nowrap text-muted-foreground', className)} title="Opens are not tracked">Not tracked</span>
  const p = percent(n, of)
  return <span className={cn('tabular-nums', !p && 'text-muted-foreground', className)}>{p ?? '–'}{p && <span className="block text-xs text-muted-foreground">{n.toLocaleString()}</span>}</span>
}
/** An email's words as people read them: "[first name]" for a tag, and the first choice where text rotates. */
export const say = (text: string) => readable(firstOf(text).replace(/\{\{\s*lead\./g, '{{contact.')).trim()
