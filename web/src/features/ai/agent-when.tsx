import { CalendarClock, Hand, Zap, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router'
import { AGENT_EVENTS } from '@shared/ai'
import { NO_VALUE_OPERATORS } from '@shared/conditions'
import { appointmentFields, companyFields, contactFields, formFields, messageFields, opportunityFields, type FieldSources } from '@shared/fields'
import type { AgentTrigger, DayKey, Schedule } from '@shared/types'
import { FilterBuilder } from '@/components/app/filter-builder'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { NeedsLine } from '@/features/needs/line'
import { useOnline } from '@/features/needs/sleep'
import { useNeed } from '@/features/needs/use-need'
import { useFieldSources, usePipelines } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { DAYS, eventScopes, eventText } from './agent-text'

const FIELDS = { contact: contactFields, company: companyFields, opportunity: opportunityFields, appointment: appointmentFields, message: () => messageFields, form: () => formFields }
const KINDS: { type: AgentTrigger['type']; label: string; icon: LucideIcon; start: AgentTrigger }[] = [
  { type: 'manual', label: 'When I start it', icon: Hand, start: { type: 'manual' } },
  { type: 'event', label: 'When something happens', icon: Zap, start: { type: 'event', event: 'customer_replied' } },
  { type: 'schedule', label: 'On a schedule', icon: CalendarClock, start: { type: 'schedule', schedule: { every: 'day', time: '09:00' } } },
]

export function AgentWhen({ value, onChange }: { value: AgentTrigger; onChange: (trigger: AgentTrigger) => void }) {
  const sources = useFieldSources()
  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="When it runs" className="grid gap-2 @lg:grid-cols-[1fr_1.4fr_1fr]">
        {KINDS.map(({ type, label, icon: Icon, start }) => (
          <button key={type} type="button" role="radio" aria-checked={value.type === type} onClick={() => { if (value.type !== type) onChange(start) }} className={cn('flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50', value.type === type && 'border-brand bg-brand-soft/50')}><Icon className={cn('size-4 shrink-0 text-muted-foreground', value.type === type && 'text-brand')} />{label}</button>
        ))}
      </div>
      {value.type === 'manual' && <p className="text-[13px] text-muted-foreground">Start it from this page, or from an automation with the Run AI agent step.</p>}
      {value.type === 'event' && <OnEvent value={value} sources={sources} onChange={onChange} />}
      {value.type === 'schedule' && <OnSchedule value={value.schedule} onChange={schedule => onChange({ type: 'schedule', schedule })} />}
    </div>
  )
}

/** What never happens before something is connected. With several, one of them is enough. */
const COMES: Record<string, ('calls' | 'texts' | 'email')[]> = { call_ended: ['calls'], customer_replied: ['texts', 'email'], campaign_interested: ['email'], campaign_finished: ['email'] }
function OnEvent({ value, sources, onChange }: { value: Extract<AgentTrigger, { type: 'event' }>; sources: FieldSources; onChange: (trigger: AgentTrigger) => void }) {
  const { data: pipelines } = usePipelines(), missing = { calls: useNeed('calls').missing, texts: useNeed('texts').missing, email: useNeed('email').missing }
  const ways = COMES[value.event] ?? [], waits = ways.every(name => missing[name]) ? ways : []
  const scopes = eventScopes(value.event)
  const unfinished = value.filters?.conditions.some(c => !NO_VALUE_OPERATORS.includes(c.op) && (c.value == null || c.value === '' || (Array.isArray(c.value) && !c.value.length)))
  // Conditions about something the new event does not bring along would never fit.
  const pick = (event: string) => { const keep = value.filters?.conditions.filter(c => (eventScopes(event) as string[]).includes(c.field.split('.')[0])) ?? []; onChange({ type: 'event', event, ...(keep.length ? { filters: { match: value.filters!.match, conditions: keep } } : {}) }) }
  return (
    <div className="space-y-3">
      <Select value={value.event} onValueChange={pick}>
        <SelectTrigger aria-label="What starts it" className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{AGENT_EVENTS.map(e => <SelectItem key={e} value={e}>{eventText(e)}</SelectItem>)}</SelectContent>
      </Select>
      {waits.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1">{waits.map(name => <NeedsLine key={name} name={name} full />)}</div>}
      {value.event === 'stale_opportunity' && pipelines && <p className={cn('text-[13px] text-pretty text-muted-foreground', !pipelines.some(p => p.stages.some(s => s.staleDays)) && 'text-warning')}>{pipelines.some(p => p.stages.some(s => s.staleDays)) ? 'How long is too long is set for each stage' : 'No stage says how long is too long yet, so this would never run. Set it'} in <Link to="/settings/pipelines" className="font-medium text-foreground underline-offset-4 hover:underline">Pipelines</Link>.</p>}
      <div className="space-y-2">
        <p className="text-[13px] text-muted-foreground">{value.filters?.conditions.length ? 'Only when this fits:' : 'Runs every time. Add a condition to be more picky.'}</p>
        <FilterBuilder value={value.filters} onChange={filters => onChange({ ...value, filters: filters.conditions.length ? filters : undefined })} fields={scopes.flatMap(s => FIELDS[s](sources))} />
        {unfinished && <p className="text-[13px] text-warning">Fill in the empty condition, or this will not work as you expect.</p>}
      </div>
      <p className="text-[13px] text-muted-foreground">It never runs for people whose AI replies are set to Off.</p>
    </div>
  )
}

const EVERY: [Schedule['every'], string][] = [['hour', 'Every hour'], ['day', 'Every day'], ['week', 'Every week'], ['month', 'Every month']]
function OnSchedule({ value: s, onChange }: { value: Schedule; onChange: (schedule: Schedule) => void }) {
  const online = useOnline()
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={s.every} onValueChange={every => onChange({ every: every as Schedule['every'], ...(every === 'hour' ? {} : { time: s.time ?? '09:00' }), ...(every === 'week' ? { day: 'mon' } : every === 'month' ? { dayOfMonth: 1 } : s.weekdaysOnly ? { weekdaysOnly: true } : {}) })}>
          <SelectTrigger aria-label="How often"><SelectValue /></SelectTrigger><SelectContent>{EVERY.map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent>
        </Select>
        {s.every === 'week' && <><span className="text-muted-foreground">on</span><Select value={s.day ?? 'mon'} onValueChange={day => onChange({ ...s, day: day as DayKey })}><SelectTrigger aria-label="Day"><SelectValue /></SelectTrigger><SelectContent>{DAYS.map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent></Select></>}
        {s.every === 'month' && <><span className="text-muted-foreground">on day</span><Input aria-label="Day of the month" type="number" min={1} max={31} className="w-18" value={s.dayOfMonth ?? 1} onChange={e => onChange({ ...s, dayOfMonth: Math.min(31, Math.max(1, e.target.valueAsNumber || 1)) })} /></>}
        {s.every !== 'hour' && <><span className="text-muted-foreground">at</span><Input aria-label="Time" type="time" className="w-32" value={s.time ?? '09:00'} onChange={e => { if (e.target.value) onChange({ ...s, time: e.target.value }) }} /></>}
      </div>
      {(s.every === 'hour' || s.every === 'day') && <div className="flex items-center gap-2.5"><Switch id="weekdays" checked={!!s.weekdaysOnly} onCheckedChange={weekdaysOnly => onChange({ ...s, weekdaysOnly: weekdaysOnly || undefined })} /><Label htmlFor="weekdays" className="font-normal">Skip weekends</Label></div>}
      <p className="text-[13px] text-pretty text-muted-foreground">It runs once each time, not once per person.{!online && ' If this computer is asleep then, it catches up when it wakes.'}</p>
    </div>
  )
}
