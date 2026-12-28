import { Bot } from 'lucide-react'
import type { AgentLook, AgentView } from '@shared/ai'
import { cn } from '@/lib/utils'
import { stateOf } from './agent-text'
import { useAgents } from './data'

// Drawn in a square of 48. A face is a head, what sits on it, eyes and a mouth.
const HEADS = {
  round: 'M19 15h10a9 9 0 0 1 9 9v5a9 9 0 0 1-9 9H19a9 9 0 0 1-9-9v-5a9 9 0 0 1 9-9z',
  square: 'M14 15h20a4 4 0 0 1 4 4v15a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4V19a4 4 0 0 1 4-4z',
  dome: 'M10 27a14 13 0 0 1 28 0v7a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4z',
  chin: 'M14 15h20a4 4 0 0 1 4 4v10a14 9.5 0 0 1-28 0V19a4 4 0 0 1 4-4z',
}
const line = { stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', fill: 'none' } as const
const TOPS = {
  antenna: <><path {...line} d="M24 16V9" /><circle cx="24" cy="8" r="2.6" /></>,
  two: <><path {...line} d="M18.5 16l-3.2-6.5M29.5 16l3.2-6.5" /><circle cx="15" cy="8.5" r="2.2" /><circle cx="33" cy="8.5" r="2.2" /></>,
  ears: <><rect x="5.5" y="21.5" width="7" height="10" rx="2.5" /><rect x="35.5" y="21.5" width="7" height="10" rx="2.5" /></>,
  knob: <><path {...line} d="M24 16v-4" /><rect x="18.5" y="7.5" width="11" height="4.6" rx="2.3" /></>,
}
const both = (one: (x: number) => React.ReactNode) => <>{one(18.75)}{one(29.25)}</>
const EYES = {
  dots: both(x => <circle key={x} cx={x} cy="25" r="2.7" />),
  tall: both(x => <rect key={x} x={x - 2} y="21.4" width="4" height="7" rx="2" />),
  square: both(x => <rect key={x} x={x - 2.5} y="22.4" width="5" height="5" rx="1.4" />),
  rings: both(x => <circle key={x} cx={x} cy="25" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.9" />),
}
const thin = { stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', fill: 'none' } as const
const SHUT = both(x => <path key={x} {...thin} d={`M${x - 2.5} 25q2.5 2.2 5 0`} />)
const MOUTHS = { smile: <path {...thin} d="M20.5 31q3.5 2.8 7 0" />, open: <path d="M20 30.5h8a4 3.4 0 0 1-8 0z" /> }
const TYPING = [20, 24, 28].map((x, i) => <circle key={x} cx={x} cy="32" r="1.5" className="motion-safe:animate-[agent-typing_1.2s_ease-in-out_infinite]" style={{ animationDelay: `${i * 160}ms` }} />)
/** `LOOKS.faces` of them, as different from each other as the parts allow. */
const FACES: [keyof typeof HEADS, keyof typeof TOPS, keyof typeof EYES, keyof typeof MOUTHS][] = [
  ['round', 'antenna', 'dots', 'smile'], ['square', 'two', 'square', 'open'], ['dome', 'ears', 'tall', 'smile'], ['chin', 'knob', 'dots', 'open'], ['round', 'two', 'tall', 'open'], ['square', 'ears', 'dots', 'smile'],
  ['dome', 'antenna', 'square', 'open'], ['chin', 'two', 'rings', 'smile'], ['round', 'ears', 'square', 'open'], ['square', 'antenna', 'rings', 'smile'], ['dome', 'knob', 'dots', 'smile'], ['chin', 'antenna', 'tall', 'smile'],
]
/** `asleep`: it is off, or has used up its month. */
export type Mood = 'awake' | 'working' | 'asleep'
// The colours of the charts, a little calmer. Red says that something is wrong, so the last one is pink.
const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'oklch(from var(--chart-5) l c 355)']
export const lookColor = (color: number) => `color-mix(in oklab, ${COLORS[color] ?? COLORS[0]} 86%, var(--muted-foreground))`
const GREY = 'color-mix(in oklab, var(--muted-foreground) 55%, var(--card))'

function Drawing({ look, mood, bare }: { look: AgentLook; mood: Mood; bare?: boolean }) {
  const [head, top, eyes, mouth] = FACES[look.face] ?? FACES[0]
  return (
    <svg aria-hidden viewBox={bare ? '5 4 38 36' : '0 0 48 48'} fill="currentColor" className="size-full" style={{ color: mood === 'asleep' ? GREY : lookColor(look.color) }}>
      {TOPS[top]}<path d={HEADS[head]} /><rect x="13" y="19" width="22" height="16" rx="6" className="fill-card" />
      {mood === 'asleep' ? <>{SHUT}<path {...thin} d="M21.5 31.5h5" /></> : <><g className={cn(mood === 'working' && 'motion-safe:animate-[agent-blink_3s_infinite]')} style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>{EYES[eyes]}</g>{mood === 'working' ? TYPING : MOUTHS[mouth]}</>}
    </svg>
  )
}
/** The robot of an agent, in its box. `light` adds the small light that says it is on. */
export function AgentFace({ look, mood = 'awake', light, className }: { look: AgentLook; mood?: Mood; light?: boolean; className?: string }) {
  return (
    <span data-slot="agent-face" className={cn('relative grid size-9 shrink-0 place-items-center rounded-[26%]', className)} style={{ background: `color-mix(in oklab, ${mood === 'asleep' ? GREY : lookColor(look.color)} 15%, transparent)` }}>
      <Drawing look={look} mood={mood} />
      {light && mood !== 'asleep' && <span aria-hidden className="absolute -right-[4%] -bottom-[4%] size-[21%] min-h-2.5 min-w-2.5 rounded-full border-2 border-card bg-success" />}
    </span>
  )
}
/** The robot as it is right now. */
export const AgentNow = ({ agent, className }: { agent: AgentView; className?: string }) => <AgentFace look={agent.look} mood={moodOf(agent)} light={stateOf(agent) === 'on'} className={className} />
export const moodOf = (a: AgentView): Mood => (a.working ? 'working' : stateOf(a) === 'off' || stateOf(a) === 'rest' ? 'asleep' : 'awake')
/** Next to a name or a word, where an icon would be. One that is gone, or that you may not look at, gets a plain robot. */
export function AgentMark({ id, className }: { id: string | null | undefined; className?: string }) {
  const { data, isLoading } = useAgents(), look = data?.find(a => a.id === id)?.look
  return <span data-slot="agent-face" className={cn('inline-grid size-4 shrink-0 place-items-center', className)}>{look ? <Drawing look={look} mood="awake" bare /> : !isLoading && <Bot className="size-full" />}</span>
}
