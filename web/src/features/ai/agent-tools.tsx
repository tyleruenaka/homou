import { ChevronRight, Send } from 'lucide-react'
import { useState } from 'react'
import type { ToolInfo } from '@shared/ai'
import type { UseKey } from '@shared/needs'
import type { AgentToolSetting, ToolMode } from '@shared/types'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { NeedsLine } from '@/features/needs/line'
import { cn } from '@/lib/utils'
import { modeOf } from './agent-text'
import { useTools } from './data'

const ORDER = ['Reach people', 'Contacts', 'Notes and tasks', 'Opportunities', 'Calendar', 'Conversations', 'Automations', 'Websites', 'Settings', 'Look up', 'Cannot be undone']
const NAMES: Record<string, string> = { 'Look up': 'Look things up', 'Cannot be undone': 'Delete things', Settings: 'Custom values' }
const MODES: { value: ToolMode; label: string; on: string }[] = [{ value: 'auto', label: 'Do it', on: 'bg-foreground text-background' }, { value: 'ask', label: 'Ask me', on: 'bg-brand text-brand-foreground' }, { value: 'off', label: 'Off', on: 'bg-muted-foreground/20 text-foreground' }]

/** What only works once something is connected. */
const NEEDS: Record<string, UseKey> = { send_sms: 'texts', send_email: 'email', get_booking_link: 'booking_links', list_booking_pages: 'booking_links' }
/** What an agent may do, one row per tool. Closed groups still say what is on inside them. */
export function AgentTools({ value, onChange }: { value: AgentToolSetting[]; onChange: (tools: AgentToolSetting[]) => void }) {
  const { data: tools } = useTools()
  if (!tools) return <div className="space-y-2">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-12" />)}</div>
  const set = (name: string, mode: ToolMode) => onChange([...value.filter(t => t.name !== name), { name, mode }])
  const groups = [...Map.groupBy(tools, t => t.group)].sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
  // What reaches people comes first, because it matters most.
  return <div className="divide-y rounded-lg border">{groups.map(([name, items]) => <Group key={name} name={name} items={items.toSorted((a, b) => Number(b.risk === 'outbound') - Number(a.risk === 'outbound'))} value={value} onSet={set} />)}</div>
}
function Group({ name, items, value, onSet }: { name: string; items: ToolInfo[]; value: AgentToolSetting[]; onSet: (name: string, mode: ToolMode) => void }) {
  const [open, setOpen] = useState(name === 'Reach people')
  const count = (mode: ToolMode, looks = false) => items.filter(t => (t.risk === 'read') === looks && modeOf(value, t) === mode).length
  const reads = items.every(t => t.risk === 'read'), auto = count('auto'), ask = count('ask'), looks = count('auto', true)
  const sum = reads ? (looks === items.length ? 'All on' : `${looks} of ${items.length} on`) : [auto && `${auto} by itself`, ask && `${ask} ${ask === 1 ? 'asks' : 'ask'} you`].filter(Boolean).join(', ') || (looks ? 'Only looks' : 'Off')
  return (
    <section>
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="flex h-11 w-full items-center gap-2 px-3.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} /><span className="font-medium">{NAMES[name] ?? name}</span><span className="ml-auto truncate text-[13px] text-muted-foreground">{sum}</span>
      </button>
      {open && <ul className="pb-2">{items.map(t => <Tool key={t.name} tool={t} mode={modeOf(value, t)} onSet={mode => onSet(t.name, mode)} />)}</ul>}
    </section>
  )
}
function Tool({ tool: t, mode, onSet }: { tool: ToolInfo; mode: ToolMode; onSet: (mode: ToolMode) => void }) {
  const modes = t.risk === 'destructive' ? MODES.filter(m => m.value !== 'auto') : MODES
  return (
    <li className="flex items-center gap-3 py-1.5 pr-3.5 pl-9">
      <div className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2">{t.label}{t.risk === 'outbound' && <span className="flex items-center gap-1 text-xs text-warning"><Send className="size-3" />{t.name === 'add_to_workflow' ? 'May reach the person' : 'Reaches the person'}</span>}{NEEDS[t.name] && mode !== 'off' && <NeedsLine name={NEEDS[t.name]} className="text-xs" />}</span>
        {t.risk === 'destructive' && <span className="block text-[13px] text-muted-foreground">Always asks you first.</span>}
      </div>
      {t.risk === 'read' ? <Switch aria-label={t.label} checked={mode !== 'off'} onCheckedChange={on => onSet(on ? 'auto' : 'off')} /> : (
        <div role="radiogroup" aria-label={t.label} className="flex shrink-0 rounded-md border p-0.5">
          {modes.map(m => <button key={m.value} type="button" role="radio" aria-checked={mode === m.value} onClick={() => onSet(m.value)} className={cn('h-6 rounded px-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50', mode === m.value && cn('font-medium hover:text-current', m.on))}>{m.label}</button>)}
        </div>
      )}
    </li>
  )
}
