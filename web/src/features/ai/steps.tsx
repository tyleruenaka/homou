import { ArrowUpRight, ChevronRight, CircleAlert, CircleSlash, Clock, Search, Zap, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import type { AiStep } from '@shared/types'
import { Spinner } from '@/components/ui/spinner'
import { plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ActionView, messageChannel } from './action-view'
import { Markdown } from './markdown'

export type ToolStep = Extract<AiStep, { type: 'tool' }>
/** Tools that only look something up. Has to fit every one with the risk "read", which a test holds it to. campaign_report is still in older chats. */
export const READS = /^(search|find|get|read|list|free|open|check)_|^(run_report|campaign_report|workflow_stats|site_stats|scan_website|share|scroll_down)$/
/** Written by the server when a test keeps a step from happening. */
const TEST = /^Test run, so nothing happened\. (You would be asked first|It would do this by itself): /

const PAST: Record<string, string> = {
  Search: 'Searched', Find: 'Looked for', List: 'Listed', Look: 'Looked', Add: 'Added', Update: 'Updated', Tag: 'Tagged', Remove: 'Removed', Create: 'Created', Book: 'Booked', Change: 'Changed', Stop: 'Stopped', Allow: 'Allowed',
  Close: 'Closed', Open: 'Opened', Star: 'Starred', Unstar: 'Unstarred', Snooze: 'Snoozed', Text: 'Texted', Email: 'Emailed', Take: 'Took', Notify: 'Notified', Delete: 'Deleted', Mark: 'Marked', Reopen: 'Reopened', Comment: 'Commented',
  Save: 'Saved', Make: 'Made', Switch: 'Switched', Merge: 'Merged', Write: 'Wrote', Start: 'Started', Cancel: 'Cancelled', Leave: 'Left', See: 'Saw', Work: 'Worked', Build: 'Built', Pause: 'Paused', Launch: 'Launched', Practice: 'Practiced', Turn: 'Turned', Carry: 'Carried', Try: 'Tried', Repeat: 'Repeated', Get: 'Got', Read: 'Read', Check: 'Checked', Put: 'Put', Send: 'Sent', Move: 'Moved', Label: 'Labelled', Archive: 'Archived', Bring: 'Brought', Rename: 'Renamed', Show: 'Showed', Give: 'Gave', Share: 'Shared',
}
const past = (label: string) => label.replace(/^\w+/, verb => PAST[verb] ?? verb)
const lower = (label: string) => label.replace(/^./, c => c.toLowerCase())
/** One short line for a step, with how much was found where that says more. */
export function stepText(s: ToolStep): string {
  const channel = messageChannel(s.name), what = channel ? s.label.replace(/^((?:Text|Email) [^:]*?)(?:, "|: )[\s\S]*$/, '$1') : s.label
  if (TEST.test(s.result)) return `Would ${lower(what)}`
  if (s.status === 'waiting') return `Wants to ${lower(what)}`
  if (s.status === 'failed') return s.result === 'You said no' ? `Skipped: ${lower(what)}` : `Did not ${lower(what)}`
  if (/^Not sent yet/.test(s.result)) return `Will ${lower(what)} later`
  const found = Number(/^([\d,]+) found/.exec(s.result)?.[1]?.replaceAll(',', ''))
  const rows = (s.result.match(/^- /gm)?.length ?? 0) + Number(/^\((\d+) more\)$/m.exec(s.result)?.[1] ?? 0)
  if (s.name === 'find_opportunities' && !Number.isNaN(found)) { const which = s.input.status ? `${s.input.status} ` : ''; return `Looked up ${plural(found, `${which}opportunity`, `${which}opportunities`)}` }
  if (s.name === 'find_contacts') return `Found ${plural(found || 0, 'contact')}`
  if (s.name === 'find_conversations') return s.input.view === 'needs_reply' ? `Found ${plural(rows, 'person', 'people')} waiting for a reply` : `Looked at ${plural(rows, 'conversation')}`
  if (s.name === 'list_tasks') return `Looked at ${plural(rows, 'task')}`
  if (s.name === 'free_times') return `Found ${plural(rows, 'open time')}`
  return past(what)
}
/** Everything it asked for was turned down. It does not hear about that, so its last words still say it is waiting. */
export const allSkipped = (steps: AiStep[]) => { const asked = steps.filter(s => s.type === 'tool' && s.approvalId); return asked.length > 0 && asked.every(s => s.type === 'tool' && s.result === 'You said no') }
/** Leaves out ids and the marks around outside text, which are only there for AI. */
const readable = (result: string) => result.replace(/<\/?from_outside[^>]*>\n?/g, '').replace(/ ?\((?:contact|opportunity|appointment|task|calendar|pipeline|stage|workflow)Id [^)]+\)/g, '').trim()
/** The numbers come as raw data. The totals are the part worth reading. */
function report(result: string) {
  try {
    const { totals, previous } = JSON.parse(result) as { totals: Record<string, number | null>; previous: Record<string, number | null> }
    const say = (k: string, v: number | null) => (v == null ? 'none' : /Cents$/.test(k) ? `$${Math.round(v / 100).toLocaleString()}` : v.toLocaleString())
    return Object.entries(totals).map(([k, v]) => `- ${k.replace(/Cents$/, '').replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, c => c.toUpperCase())}: ${say(k, v)} (before that ${say(k, previous?.[k] ?? null)})`).join('\n')
  } catch { return result }
}

/** Several steps in a row in one line. While it is busy that is the latest one, afterwards what it did, or how much it looked at. */
export function groupText(steps: ToolStep[], busy = false): string {
  if (busy) return stepText(steps.at(-1)!)
  const did = steps.filter(s => !READS.test(s.name) && s.status === 'done'), wrong = steps.filter(s => s.status === 'failed').length, note = wrong ? `, ${wrong} did not work` : ''
  if (did.length === 1) return `${stepText(did[0])}${note}`
  return `${did.length ? `Did ${did.length} things` : `Looked at ${plural(steps.length - wrong, 'thing')}`}${note}`
}
/** The icon for several steps: what it did counts for more than what it looked at. */
export const stepIcon = (steps: ToolStep[]) => icon(steps.find(s => !READS.test(s.name) && s.status === 'done') ?? steps.find(s => s.status === 'done') ?? steps[0])
function icon(s: ToolStep): [LucideIcon, string] {
  if (s.status === 'waiting') return [Clock, 'text-warning']
  if (s.status === 'failed') return s.result === 'You said no' ? [CircleSlash, 'text-muted-foreground'] : [CircleAlert, 'text-destructive']
  return s.name === 'open_screen' ? [ArrowUpRight, 'text-muted-foreground'] : READS.test(s.name) ? [Search, 'text-muted-foreground'] : [Zap, 'text-brand']
}
/** One thing the AI did. Opens to show everything it saw, or exactly what it did. */
export function Step({ step: s, open: start = false, onNavigate }: { step: ToolStep; open?: boolean; onNavigate?: (href: string) => boolean | void }) {
  const [open, setOpen] = useState(start)
  const [Icon, color] = icon(s), read = READS.test(s.name), test = TEST.exec(s.result)?.[1]
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="group flex max-w-full items-center gap-2 rounded-md py-0.5 text-left text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <Icon className={cn('size-3.5 shrink-0', color)} />
        <span className="truncate">{stepText(s)}</span>
        {test && <span className="shrink-0 rounded bg-muted px-1.5 text-xs">{test === 'You would be asked first' ? 'Asks you first' : 'By itself'}</span>}
        <ChevronRight className={cn('size-3 shrink-0 opacity-50 transition-transform group-hover:opacity-100', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-[7px] space-y-2 border-l pl-3.5 text-[13px]">
          {!read && <ActionView call={{ tool: s.name, args: s.input, title: s.label }} />}
          {read ? <div className="max-h-64 overflow-y-auto"><Markdown text={s.name === 'get_report' ? report(s.result) : readable(s.result)} onNavigate={onNavigate} className="text-muted-foreground" /></div>
            : !test && s.status !== 'waiting' && s.result !== 'You said no' && <Markdown text={s.result} onNavigate={onNavigate} className={s.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'} />}
        </div>
      )}
    </div>
  )
}
export const Working = ({ text }: { text: string }) => <p role="status" className="flex items-center gap-2 py-0.5 text-[13px] text-muted-foreground"><Spinner className="size-3.5" />{text}</p>
export const Skipped = () => <p className="text-[13px] text-muted-foreground">You skipped it, so it was not done.</p>
