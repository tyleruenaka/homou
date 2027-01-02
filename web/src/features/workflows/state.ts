import type { PersonStatus } from '@shared/campaigns'
import type { WorkflowSummary } from '@shared/views'
import { ago, dateTime, plural } from '@/lib/format'
import { whenText, type Names } from './describe'
import { midSentence } from './email-text'

/** `off`: it ran before and was turned off. `draft`: it never ran. */
export type State = 'on' | 'paused' | 'off' | 'draft'
type Standing = Pick<WorkflowSummary, 'status' | 'versionId' | 'launchedAt'>
export const stateOf = (w: Standing): State => (w.status === 'published' ? 'on' : w.status === 'paused' ? 'paused' : w.versionId || w.launchedAt ? 'off' : 'draft')
export const STATE: Record<State, string> = { on: 'On', paused: 'Paused', off: 'Off', draft: 'Draft' }

/** People are added to it by hand: nothing else starts it, or its emails are spread over a list. */
export const isList = (w: Pick<WorkflowSummary, 'draft' | 'settings'>) => !w.draft.triggers.length || !!w.settings.sending
/** Everyone who is not waiting any more, out of everyone who was added. 0 to 1. */
export const progress = ({ people: p }: Pick<WorkflowSummary, 'people'>) => (p.total ? (p.total - p.waiting) / p.total : 0)

/** What goes out next. Null when nothing is planned. */
export const nextText = (at: number | null) => (at == null ? null : at <= Date.now() + 60_000 ? 'Next email in a moment' : `Next email ${midSentence(dateTime(at))}`)

/** The line below its name in the list: who gets into it, and what it is doing. `stuck`: something keeps it from going on. */
export function lineOf(w: WorkflowSummary, names: Names): { who: string; now: string | null; stuck: boolean } {
  const p = w.shown?.people ?? w.people, { triggers } = w.draft, state = stateOf(w)
  const who = triggers.length ? `${triggers.map((t, i) => { const said = whenText(t, names); return i ? said.replace(/^When /, 'or when ') : said }).join(', ')}${p.added ? (w.settings.sending ? `, and a list of ${plural(p.added, 'person', 'people')}` : `, and ${plural(p.added, 'person', 'people')} you added`) : ''}` : p.total ? `A list of ${plural(p.total, 'person', 'people')}` : w.people.total ? 'None of the people you selected' : 'Nobody in it yet'
  const now = state === 'paused' ? (w.pausedReason ? `Paused: ${w.pausedReason}` : 'Paused') : state !== 'on' ? `${STATE[state]}${state === 'off' && w.people.going ? `, ${plural(w.people.going, 'person', 'people')} still in it` : ''}`
    : w.finishedAt ? 'Finished, everyone is through' : w.holdUp ? w.holdUp.text : nextText(w.nextSendAt) ?? (w.lastRunAt ? `Ran ${ago(w.lastRunAt)}` : null)
  return { who, now: [state === 'on' && w.practice && 'Practice, nothing is really sent', now].filter(Boolean).join(' · ') || null, stuck: state === 'paused' ? !!w.pausedReason : state === 'on' && !w.finishedAt && !!w.holdUp && !w.holdUp.calm }
}

// ---- People ----

export const PERSON_STATE: Record<PersonStatus, string> = { waiting: 'Waiting', active: 'In it now', paused: 'Paused', replied: 'Replied', done: 'Finished', bounced: 'Bounced', unsubscribed: 'Unsubscribed', stopped: 'Stopped', failed: 'Failed' }
export const OVER: PersonStatus[] = ['replied', 'done', 'bounced', 'unsubscribed', 'stopped']
