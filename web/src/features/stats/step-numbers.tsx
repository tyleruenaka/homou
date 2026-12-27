import { eachStep, wordingsOf } from '@shared/workflows'
import type { WorkflowStep } from '@shared/types'
import { Explain } from '@/features/reports/parts'
import { useWorkflow } from '@/features/workflows/data'
import { leader, percent, plain } from '@/features/workflows/email-text'
import { say } from '@/features/workflows/parts'
import { cn } from '@/lib/utils'
import { useStepStats } from './data'
import { Ahead, counts } from './email'

/** "How Email 1 is doing", per wording, below the email that is being written. Nothing while it has not gone out. */
export function StepNumbers({ workflowId, stepId }: { workflowId: string; stepId: string }) {
  const { data: s } = useStepStats(workflowId, stepId), { data: w } = useWorkflow(workflowId)
  if (!s?.sent) return null
  let step: WorkflowStep | undefined
  eachStep(w?.draft.steps ?? [], x => { if (x.id === stepId) step = x })
  const texts = new Map(step ? wordingsOf(step).map(v => [v.id, say(plain(v.html)).slice(0, 90)]) : []), ahead = leader(s.variants), cell = 'py-2 pl-2.5 text-right tabular-nums sm:pl-8'
  const share = (n: number, of: number) => <span className={cn(!n && 'text-muted-foreground')}>{percent(n, of) ?? '–'}</span>
  return (
    <section aria-label={`How ${s.name} is doing`} className="px-4 pt-4 pb-3 text-[13px]">
      <h3 className="flex items-center gap-1.5 font-medium">How {s.name} is doing<Explain about={`How ${s.name} is doing`}>All of its time, with what is live. Shares are out of the people who got that wording.</Explain></h3>
      <table className="mt-1 w-full">
        <thead><tr className="border-b text-xs text-muted-foreground"><th className="py-2 text-left font-medium"><span className="sr-only">Wording</span></th>{['Sent', 'Opened', 'Replied', 'Interested'].map(h => <th key={h} className="py-2 pl-2.5 text-right font-medium sm:pl-8">{h}</th>)}</tr></thead>
        <tbody>
          {s.variants.map(v => (
            <tr key={v.variantId} className={cn('border-b last:border-b-0', v.off && 'text-muted-foreground')}>
              <td className="w-full max-w-0 min-w-24 py-2"><span className="flex items-center gap-1.5"><span className="font-medium">{v.letter}</span><span className="truncate text-muted-foreground" title={say(v.subject) || texts.get(v.variantId)}>{say(v.subject) || texts.get(v.variantId)}</span>{(v.off || v.removed) && <span className="shrink-0 text-xs">{v.removed ? 'Deleted' : 'Off'}</span>}{ahead === v.variantId && <Ahead />}</span></td>
              <td className={cell}>{v.sent.toLocaleString()}</td><td className={cn(cell, 'whitespace-nowrap')}>{v.contacted && !counts(v, 'opened') ? <span className="text-xs text-muted-foreground">Not tracked</span> : share(v.opened, v.openable)}</td><td className={cell}>{share(v.replied, v.contacted)}</td><td className={cell}>{share(v.positive, v.contacted)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
