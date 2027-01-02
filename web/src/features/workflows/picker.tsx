import { ClipboardPaste } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { WorkflowStep, WorkflowTrigger } from '@shared/types'
import { newTrigger, STEPS, stepDef, TEAM_STEPS, teamSteps, teamTriggers, triggerDef, TRIGGERS, type StepDef, type TriggerDef } from '@shared/workflows'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useTeam } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { copiedStep, mostUsed, useWorkflows } from './data'
import { stepName } from './graph'
import { iconOf } from './icons'
import { StepBadge } from './needs'

/** Not a step of its own: an If / else that asks about the email before it. */
export const ASK_OPENED = 'ask_opened'
/** The step "Add task" for a call, under the name people look for. */
export const CALL_TASK = 'call_task', CALL_TASK_DOES = 'Puts them on your list of calls under Tasks'
/** The trigger "Call ended", for what you say about a call. */
export const CALL_RESULT = 'call_result'
export const triggerFor = (type: string) => (type === CALL_RESULT ? { ...newTrigger('call_ended'), config: { direction: '__any', status: 'picked' } } : newTrigger(type))
const STEP_MENU: StepDef[] = STEPS.flatMap(s => (s.type === 'create_task' ? [{ ...s, type: CALL_TASK, label: 'Call task', description: CALL_TASK_DOES, icon: 'phone' }, s] : s.type === 'if_else' ? [s, { ...s, type: ASK_OPENED, label: 'Did they open an email?', description: 'One path for yes, one for no', icon: 'mail-open' }] : [s]))
const TRIGGER_MENU: TriggerDef[] = TRIGGERS.filter(t => !t.hidden).flatMap(t => (t.type === 'call_ended' ? [t, { ...t, type: CALL_RESULT, label: 'Call result', description: 'When you say how a call went, like Meeting booked', icon: 'phone-call' }] : [t]))

/** "Wait for reply", for a teammate. */
export const WAIT_TEAMMATE = 'wait_teammate'
const WAIT_DOES = 'Pause until a teammate texts, emails or calls them, or time runs out', TELL_DOES = 'Tell teammates in the CRM and by email', ASSIGN_DOES = "Make the contact yours, or nobody's"
/** What a step does, where it says something else with a team. */
export const teamSays = (s: WorkflowStep, team: boolean) => (s.type === 'create_task' && s.config.type === 'call' && team ? 'Puts them on the list of calls under Tasks' : s.type === 'wait_reply' && s.config.from === 'teammate' ? WAIT_DOES : s.type === 'notify_me' && s.config.to ? TELL_DOES : s.type === 'assign' && !team ? ASSIGN_DOES : undefined)
const SOLO_MENU: StepDef[] = STEP_MENU.flatMap(s => (s.type === 'delete_contact' ? [...teamSteps(false).map(t => ({ ...t, description: ASSIGN_DOES, group: s.group })), s] : [s]))
const TEAM_MENU: StepDef[] = STEP_MENU.flatMap(s => (s.type === 'notify_me' ? [{ ...s, label: 'Notify', description: TELL_DOES }] : s.type === 'wait_reply' ? [s, { ...s, type: WAIT_TEAMMATE, label: 'Wait for a teammate', description: WAIT_DOES, icon: 'user-check' }] : s.type === 'delete_contact' ? [s, ...TEAM_STEPS] : [s]))

/** A trigger by the name it was picked under. */
export const nameOfTrigger = (t: WorkflowTrigger) => (t.type === 'call_ended' && t.config.status === 'picked' ? TRIGGER_MENU.find(d => d.type === CALL_RESULT) : triggerDef(t.type))

function Choice({ def, prefix = '', onPick }: { def: StepDef | TriggerDef; prefix?: string; onPick: (type: string) => void }) {
  const Icon = iconOf(def.icon)
  return (
    <CommandItem value={prefix + def.type} onSelect={() => onPick(def.type)} className="gap-2.5">
      <span className={cn('grid size-7 shrink-0 place-items-center rounded-md bg-muted', 'ai' in def && def.ai && 'bg-brand-soft')}><Icon className={cn('size-3.5 text-foreground/80', 'ai' in def && def.ai && 'text-brand')} /></span>
      <span className="min-w-0"><span className="block text-[13px] leading-tight">{def.label}</span><span className="line-clamp-2 text-xs text-pretty text-muted-foreground" title={def.description}>{def.description}</span></span>
      <StepBadge type={def.type} />
    </CommandItem>
  )
}
/** Other words people know these by. */
const ALSO: Record<string, string> = {
  assign: 'owner round robin assigned user share distribute remove unassign', followers: 'follow add remove contact', assigned_changed: 'owner assigned user', teammate_answered: 'reply response staff', wait_teammate: 'response time sla reply',
  send_sms: 'sms message', ai_call: 'bluebox phone voice call dial ai', notify_me: 'internal notification alert', wait: 'delay pause sleep', if_else: 'condition branch', split: 'a/b test', ai_decide: 'classify intent branch', ai_extract: 'parse', ai_research: 'search google internet browse website find enrich company news linkedin perplexity', ask_opened: 'opens tracking if else yes no', create_opportunity: 'deal', move_opportunity: 'deal stage', opportunity_status: 'deal opportunity',
  update_fields: 'edit contact', set_value: 'math number text date', webhook: 'http api zapier', customer_replied: 'reply message received inbound text email sms', call_ended: 'missed call voicemail', call_task: 'phone dial ring manual', call_result: 'disposition outcome answered booked interested', wait_call: 'disposition outcome result answered phone', status_changed: 'opportunity deal status', stale_opportunity: 'deal stale', opportunity_created: 'deal', stage_changed: 'deal pipeline', form_submitted: 'survey quiz submission lead website', manual: 'by hand', schedule: 'daily weekly time',
}
/** Names that start with what was typed come first, then other words in the name, then the rest. */
function score(def: StepDef | TriggerDef, typed: string) {
  const label = def.label.toLowerCase()
  if (label.startsWith(typed)) return 4
  if (label.split(/[^a-z]+/).some(w => w.startsWith(typed))) return 3
  if (ALSO[def.type]?.split(' ').some(w => w.startsWith(typed)) || (typed.length > 2 && label.includes(typed))) return 2
  return typed.split(/\s+/).every(t => `${label} ${def.description} ${def.group} ${ALSO[def.type] ?? ''}`.toLowerCase().includes(t)) && typed.length > 2 ? 1 : 0
}
function Picker({ placeholder, defs, top, onPick, onPaste }: { placeholder: string; defs: (StepDef | TriggerDef)[]; top?: string[]; onPick: (type: string) => void; onPaste?: () => void }) {
  const [search, setSearch] = useState(''), typed = search.trim().toLowerCase()
  const copied = onPaste ? copiedStep() : null, groups = Map.groupBy(defs, d => d.group)
  const found = typed ? defs.map(def => ({ def, n: score(def, typed) })).filter(x => x.n).sort((a, b) => b.n - a.n).map(x => x.def) : []
  // Enter always picks the best match.
  const [active, setActive] = useState(''), first = typed ? found[0]?.type ?? '' : copied ? 'paste' : top ? `top_${top[0]}` : defs[0].type
  useEffect(() => setActive(first), [first, typed])
  return (
    <Command shouldFilter={false} value={active} onValueChange={setActive}>
      <CommandInput placeholder={placeholder} value={search} onValueChange={setSearch} />
      <CommandList className="max-h-[min(24rem,50svh)]">
        {typed ? (found.length ? <CommandGroup>{found.map(d => <Choice key={d.type} def={d} onPick={onPick} />)}</CommandGroup> : <CommandEmpty>Nothing found</CommandEmpty>) : (
          <>
            {copied && <CommandGroup><CommandItem value="paste" onSelect={onPaste}><ClipboardPaste /><span className="truncate">Paste "{stepName(copied)}"</span></CommandItem></CommandGroup>}
            {top && <CommandGroup heading="Most used">{top.map(t => <Choice key={t} def={defs.find(d => d.type === t) ?? stepDef(t)!} prefix="top_" onPick={onPick} />)}</CommandGroup>}
            {[...groups].map(([name, items]) => <CommandGroup key={name} heading={name}>{items.map(d => <Choice key={d.type} def={d} onPick={onPick} />)}</CommandGroup>)}
          </>
        )}
      </CommandList>
    </Command>
  )
}
export function StepPicker({ onPick, onPaste, leaveOut }: { onPick: (type: string) => void; onPaste: () => void; leaveOut: string[] }) {
  const { data } = useWorkflows(), menu = useTeam().length ? TEAM_MENU : SOLO_MENU
  const top = useMemo(() => mostUsed((data ?? []).map(w => w.draft)), [data])
  return <Picker placeholder="Find a step" defs={menu.filter(s => !leaveOut.includes(s.type))} top={top} onPick={onPick} onPaste={onPaste} />
}
export function TriggerPicker({ onPick }: { onPick: (type: string) => void }) { const team = useTeam().length > 0; return <Picker placeholder="Find what starts it" defs={[...TRIGGER_MENU, ...teamTriggers(team)]} onPick={onPick} /> }
