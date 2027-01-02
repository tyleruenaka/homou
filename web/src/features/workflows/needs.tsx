import { useQuery } from '@tanstack/react-query'
import { lookUp, type NeedKey, type NeedStates, type UseKey } from '@shared/needs'
import type { WorkflowGraph, WorkflowStep } from '@shared/types'
import { eachStep, stepDef, type Problem } from '@shared/workflows'
import { Button } from '@/components/ui/button'
import { NeedNote, NeedsLine } from '@/features/needs/line'
import { useGo, useNeed } from '@/features/needs/use-need'
import { NeedMark } from '@/features/needs/window'
import { NEED_STATES, useAccount, useCalendars, useMe } from '@/lib/queries'

type Name = UseKey | NeedKey
/** `ask_opened` is only in the menu, see picker.tsx. */
const BY_TYPE: Record<string, Name> = { send_sms: 'texts', ai_call: 'ai_calls', send_email: 'email', ask_opened: 'opens_clicks' }
/** What a kind of step goes through. The words for it are in shared/needs.ts. */
const needsOf = ({ type, config }: { type: string; config?: WorkflowStep['config'] }): Name[] => (BY_TYPE[type] ? [BY_TYPE[type]] : !stepDef(type)?.ai ? [] : type === 'ai_research' && !config?.accounts?.length ? ['ai', 'search'] : ['ai'])
/** What its steps go through and is not there. Texts to US phones are next once there is a number to send them from. */
export function missingFor(graph: WorkflowGraph, states: NeedStates | undefined): Name[] {
  const used = new Set<Name>()
  eachStep(graph.steps, s => { if (!s.disabled) for (const name of needsOf(s)) used.add(name) })
  return !states ? [] : [...used].flatMap((name): Name[] => (states[lookUp(name)!.key] !== 'on' ? [name] : name === 'texts' && states.us_texts !== 'on' ? ['texts_to_us'] : []))
}
export const titles = (names: Name[]) => names.map(n => `${lookUp(n)!.title}.`).join(' ')
/** With practice mode on, texts and emails are played as long as nothing carries them. Once there is a number, a text goes out for real, so what is missing for it then counts. */
const PLAYED: Partial<Record<Name, string>> = { texts: 'texts', ai_calls: 'AI calls', email: 'emails' }
const onlyPlayed = (played: Name[]) => `Practice mode is on, so ${played.map(n => PLAYED[n]).join(' and ')} are only played.`
/** Said right after it was turned on, and what to connect first. */
export function notYet(missing: Name[], practice: boolean): { said: string; first: Name } | null {
  const played = practice ? missing.filter(n => PLAYED[n]) : [], stops = missing.filter(n => !played.includes(n)), waits = stops.filter(n => n !== 'texts_to_us')
  return !missing.length ? null : { first: stops[0] ?? missing[0], said: [
    waits.length > 0 && `${titles(waits)} Until then people wait at that step, and go on by themselves.`, stops.includes('texts_to_us') && `${titles(['texts_to_us'])} Until then they skip those.`,
    played.length > 0 && `${onlyPlayed(played)} For real: ${titles(played)}`,
  ].filter(Boolean).join(' ') }
}

/** In a window, before it runs. `skip`: what the window says already. */
export function MissingNotes({ graph, skip = [] }: { graph: WorkflowGraph; skip?: Name[] }) {
  const { data: states } = useQuery(NEED_STATES), practice = !!useAccount().data?.practiceMode, missing = missingFor(graph, states).filter(n => !skip.includes(n)), quiet = missing.filter(n => practice && PLAYED[n]), loud = missing.filter(n => !quiet.includes(n))
  return (
    <>
      {loud.map(n => <NeedNote key={n} name={n} />)}
      {quiet.length > 0 && <div className="flex flex-col gap-1.5 text-[13px] text-pretty text-muted-foreground"><p>{onlyPlayed(quiet)} For real:</p>{quiet.map(n => <NeedsLine key={n} name={n} full />)}</div>}
    </>
  )
}
const SENT_BY: Record<string, [through: Name, yours: Name]> = { email: ['email', 'your_email'], sms: ['texts', 'your_phone'] }
/** In the panel of a step. */
export function StepNeeds({ step }: { step: WorkflowStep }) {
  const alone = useMe()?.alone, by = step.type === 'notify_me' ? SENT_BY[step.config.type] : undefined
  const names = by ? (alone && !step.config.custom ? by : by.slice(0, 1)) : needsOf(step), texts = useNeed('texts'), { data: calendars } = useCalendars()
  const meets = step.type === 'book_appointment' && calendars?.find(c => c.id === step.config.calendarId)?.locationType === 'google_meet'
  return <><div className="flex flex-col gap-1.5 empty:hidden">{names.map(n => <NeedsLine key={n} name={n} full />)}</div>{names[0] === 'texts' && !texts.missing && <NeedsLine name="texts_to_us" full />}{meets && <NeedsLine name="meet_links" full />}</>
}
/** Next to a step to choose. No button, because a click there picks the step. */
export function StepBadge({ type }: { type: string }) {
  const { data: states } = useQuery(NEED_STATES), name = needsOf({ type }).find(n => states && states[lookUp(n)!.key] !== 'on'), need = name && lookUp(name)!
  return need ? <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><NeedMark need={need.key} className="size-3" />Needs {need.name}</span> : null
}
/** Behind a problem that is solved somewhere else. This screen stays as it is until you are back. */
export function WayTo({ need: name, link }: { need: Name; link?: Problem['link'] }) {
  const need = useNeed(name), go = useGo()
  return <Button type="button" size="xs" variant="outline" className="relative" onClick={() => go(name, link)}>{need.missing ? need.action : 'Open it'}</Button>
}
