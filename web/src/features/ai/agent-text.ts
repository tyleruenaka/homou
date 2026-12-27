import { format, set } from 'date-fns'
import type { AgentView, ToolInfo } from '@shared/ai'
import type { Agent, AgentToolSetting, AgentTrigger, DayKey, Schedule, ToolMode } from '@shared/types'
import { TRIGGERS, type FilterScope } from '@shared/workflows'
import { filterText, NO_NAMES, type Names } from '@/features/workflows/describe'
import { ago } from '@/lib/format'

export const DAYS: [DayKey, string][] = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']]
const SAY: Record<string, string> = { appointment_status: 'When an appointment is confirmed, showed, missed or cancelled', campaign_interested: 'When someone who replies to an email campaign is interested', campaign_finished: 'When someone got every email of an email campaign and never replied' }
export const eventText = (event: string) => SAY[event] ?? TRIGGERS.find(t => t.type === event)?.description ?? 'When something happens'
export const eventScopes = (event: string): FilterScope[] => TRIGGERS.find(t => t.type === (event.startsWith('campaign_') ? 'automation_event' : event))?.scopes ?? ['contact']

const lowerFirst = (text: string) => text.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())
const at = (time = '09:00') => { const [hours, minutes] = time.split(':').map(Number); return format(set(new Date(), { hours, minutes }), 'h:mm a') }
const nth = (n: number) => `${n}${n > 3 && n < 21 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] ?? 'th'}`
export function scheduleText(s: Schedule) {
  if (s.every === 'hour') return s.weekdaysOnly ? 'Every hour on weekdays' : 'Every hour'
  if (s.every === 'day') return `Every ${s.weekdaysOnly ? 'weekday' : 'day'} at ${at(s.time)}`
  if (s.every === 'week') return `Every ${DAYS.find(([d]) => d === (s.day ?? 'mon'))![1]} at ${at(s.time)}`
  return `On the ${nth(s.dayOfMonth ?? 1)} of each month at ${at(s.time)}`
}
const ENDED: Record<string, string> = { confirmed: 'confirmed', showed: 'kept', no_show: 'missed', cancelled: 'cancelled', won: 'won', lost: 'lost' }
export const startsText = ({ trigger, scope }: Pick<Agent, 'trigger'> & Partial<Pick<Agent, 'scope'>>, names?: Names) => (kindOf({ trigger, scope: scope ?? {} }) === 'campaigns' ? 'When someone replies to one of your email campaigns' : triggerText(trigger, names))
/** When an agent runs, as a sentence. `names` turns the ids in its conditions into words. */
export function triggerText(t: AgentTrigger, names: Names = NO_NAMES) {
  if (t.type === 'manual') return 'Only when you start it'
  if (t.type === 'schedule') return scheduleText(t.schedule)
  const [c, more] = t.filters?.conditions ?? [], ends = c && !more && c.op === 'includes_any' && ['appointment.status', 'opportunity.status'].includes(c.field) ? [c.value].flat().map(v => ENDED[String(v)]) : []
  // "When an appointment is missed" says it better than the event with its condition.
  if (ends.length && ends.every(Boolean) && ['appointment_status', 'status_changed'].includes(t.event)) return `When an ${c.field.split('.')[0]} is ${ends.join(' or ')}`
  const only = filterText(t.filters, names)
  return `${eventText(t.event)}${only && `, only if ${lowerFirst(only)}`}`
}

// ---- What kind of agent it is ----

export type AgentKind = 'replies' | 'campaigns' | 'event' | 'schedule' | 'manual'
export const KINDS: Record<AgentKind, string> = { replies: 'Answers people', campaigns: 'Answers campaign replies', event: 'Steps in when something happens', schedule: 'Works on a schedule', manual: 'Works when you start it' }
export const kindOf = ({ trigger, scope }: Pick<Agent, 'trigger' | 'scope'>): AgentKind => (trigger.type !== 'event' ? trigger.type : trigger.event !== 'customer_replied' ? 'event' : scope?.workflowIds ? 'campaigns' : 'replies')
/** `rest`: it is on, but has used up its month. An agent you start by hand is neither on nor off. */
export type AgentState = 'on' | 'off' | 'rest' | null
export const stateOf = (a: AgentView): AgentState => (a.trigger.type === 'manual' ? null : !a.enabled ? 'off' : a.monthlyCapUsd && a.spentThisMonthUsd >= a.monthlyCapUsd ? 'rest' : 'on')

/** What an agent does and what sets it off, in one sentence. What you wrote about it goes first, and it says the time when that does not. */
export function jobText(a: Pick<Agent, 'trigger' | 'scope' | 'tools' | 'description'>) {
  const kind = kindOf(a), about = a.description?.trim(), starts = startsText(a).split(', only if ')[0], writes = SENDS.some(name => a.tools.some(t => t.name === name && t.mode !== 'off'))
  if (kind === 'schedule') return !about ? `Works ${lowerFirst(starts)}` : /^(every|each|daily|weekly|monthly|hourly|on) /i.test(about) ? about : `${starts}: ${lowerFirst(about)}`
  if (about) return about
  if (kind === 'manual') return 'Works when you start it'
  if (kind === 'event') return `${starts}, it ${writes ? 'writes to them' : 'gets to work'}`
  const { channels = [] } = a.scope ?? {}, what = channels.length !== 1 ? 'texts and emails' : channels[0] === 'sms' ? 'texts' : 'emails'
  return `${writes ? 'Answers' : 'Reads'} ${kind === 'campaigns' ? 'what people write back to your email campaigns' : `new ${what}`}`
}
/** What it says about the last thing it did, for next to its face. `note` is who it was about and when. */
export function lastWords(a: Pick<AgentView, 'latest' | 'working' | 'enabled' | 'trigger' | 'missed'> & Partial<Pick<AgentView, 'waits' | 'why'>>): { text: string; note?: string } {
  const { latest: l, missed, waits: noAi } = a, who = missed.length === 1 ? missed[0].name : `${missed.length} people`
  if (a.working) return { text: 'I am on it right now.' }
  if (missed.length) return { text: noAi ? `${who} came by, and I need an AI to look at them.` : `${who} came by when no AI could answer. Shall I look at them now?` }
  if (noAi && a.enabled && a.trigger.type !== 'manual') return { text: a.why ? 'I start as soon as I have an AI. The one that is connected does not work for me.' : 'I start as soon as an AI is connected.' }
  if (!l) return { text: a.trigger.type === 'manual' ? 'Ready when you are. Start me when you need me.' : a.enabled ? 'Ready. Nothing to do so far.' : 'Ready when you are. Switch me on to start.' }
  return { note: [l.contactName, ago(l.at)].filter(Boolean).join(', '), text: !l.failed ? withoutMarks(l.text ?? 'Done, and nothing to tell you.') : l.text === 'Stopped' ? 'You stopped me halfway.' : `That did not work. ${l.text ?? ''}`.trim() }
}

/** What AI wrote, for a line that shows no bold text or links. Names such as PING_URL keep their underscore. */
export const withoutMarks = (text: string) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*+|`+|^#+ /gm, '')

// ---- Writing to people ----

export const SENDS = ['send_sms', 'send_email'] as const
const sendsAs = (a: Pick<Agent, 'tools'>, mode: ToolMode) => SENDS.filter(name => a.tools.some(t => t.name === name && t.mode === mode))
/** The messages that go out without a yes. */
export const sendsAlone = (a: Pick<Agent, 'tools'>) => sendsAs(a, 'auto')
/** The same tools with every message it may write switched to by itself, or to asking first. */
export const setAlone = (tools: AgentToolSetting[], alone: boolean) => tools.map(t => ((SENDS as readonly string[]).includes(t.name) && t.mode !== 'off' ? { ...t, mode: alone ? 'auto' as const : 'ask' as const } : t))

export const TONES: { value: Agent['tone']; label: string; example: string }[] = [
  { value: null, label: 'My style', example: 'Writes the way you described under Your business.' },
  { value: 'friendly', label: 'Friendly', example: '"Hi Maya, good question! You can change that under Settings, it takes a second."' },
  { value: 'neutral', label: 'Neutral', example: '"Hi Maya, you can change that under Settings, then Billing."' },
  { value: 'direct', label: 'Direct', example: '"Settings, then Billing. Change it there."' },
  { value: 'professional', label: 'Professional', example: '"Hello Maya, thank you for your message. You can update this under Settings, in the Billing section."' },
  { value: 'playful', label: 'Playful', example: '"Hi Maya, that one hides under Settings, then Billing. Sneaky, I know."' },
]
export const LENGTHS: { value: Agent['length']; label: string; example: string }[] = [
  { value: 'short', label: 'Short', example: 'One or two sentences.' },
  { value: 'normal', label: 'Normal', example: 'As long as the answer needs, and no longer.' },
  { value: 'thorough', label: 'Thorough', example: 'Every step and detail, so they do not have to ask again.' },
]

/** What happens when a tool is not on the list: looking is allowed, everything else is off. */
export const modeOf = (tools: AgentToolSetting[], t: ToolInfo): ToolMode => tools.find(x => x.name === t.name)?.mode ?? (t.risk === 'read' ? 'auto' : 'off')
/** The tools an agent may use to do things, split by whether you are asked first. */
export function powers(agent: Pick<Agent, 'tools'>, tools: ToolInfo[]) {
  const doing = tools.filter(t => t.risk !== 'read')
  return { alone: doing.filter(t => modeOf(agent.tools, t) === 'auto'), asks: doing.filter(t => modeOf(agent.tools, t) === 'ask') }
}
const lower = (t: ToolInfo) => t.label.replace(/^./, c => c.toLowerCase())
export const toolNames = (list: ToolInfo[]) => { const names = list.map(lower); return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` }
