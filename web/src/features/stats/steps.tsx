import { Link } from 'react-router'
import type { AutomationStats } from '@shared/campaigns'
import type { WorkflowSummary } from '@shared/views'
import { eachStep, stepDef } from '@shared/workflows'
import { useNames } from '@/features/workflows/data'
import { stepLine } from '@/features/workflows/describe'
import { say } from '@/features/workflows/parts'
import { money } from '@/lib/format'
import { Both, Count, StepName, StepTable, type StepColumn } from './parts'

type Lines<K extends 'texts' | 'calls' | 'tasks' | 'other'> = AutomationStats[K][number]
const LINK = 'rounded underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'
/** What a step says or does, as it is now. */
function useDetail(w: WorkflowSummary) {
  const names = useNames()
  return (stepId: string) => { let found = ''; eachStep(w.draft.steps, s => { if (s.id === stepId) found = s.type === 'send_sms' ? say(String(s.config.body ?? '')) : say(stepLine(s, w.draft, names)) }); return found.replace(/\s+/g, ' ').slice(0, 120) }
}
const outcome = <R extends { meetings: number; won: number; wonCents: number }>(after: string, currency: string): StepColumn<R>[] => [
  { label: 'Meetings', explain: `People who booked an appointment when ${after} was the last thing that had reached them.`, cell: r => <Count n={r.meetings} /> },
  { label: 'Won', explain: `People whose opportunity was won, when ${after} was the last thing that had reached them before it was added.`, cell: r => <span title={r.wonCents ? money(r.wonCents, currency) : undefined}><Count n={r.won} /></span> },
]

export function Texts({ rows, workflow, currency }: { rows: Lines<'texts'>[]; workflow: WorkflowSummary; currency: string }) {
  const detail = useDetail(workflow)
  return (
    <StepTable title="Texts" explain="Every text this automation sent, step by step. A reply counts for the last text someone got before it." first="Text"
      columns={[
        { label: 'Sent', explain: 'Texts that went out.', cell: r => <Count n={r.sent} /> }, { label: 'People', explain: 'Different people who got it.', cell: r => <Count n={r.people} /> },
        { label: 'Delivered', explain: 'Texts the phone company says have arrived, out of the ones sent. Some never say.', cell: r => <Both n={r.delivered} of={r.sent} /> }, { label: 'Failed', explain: 'Texts that could not be sent or delivered.', cell: r => <Count n={r.failed} className="text-destructive" /> },
        { label: 'Replied', explain: 'People who texted back within 30 days while this was the last text they had been sent, by anyone.', cell: r => <Both n={r.answered} of={r.people} /> }, { label: 'Said stop', explain: 'People whose reply to it was STOP. They get no more texts.', cell: r => <Count n={r.stopped} /> }, ...outcome<Lines<'texts'>>('this text', currency),
      ]}
      rows={rows.map(r => ({ key: r.stepId, row: r, name: <StepName workflow={workflow} {...r} detail={detail(r.stepId)} /> }))} />
  )
}

const openTasks = (n: number, bad = false) => (n ? <Link to="/tasks" className={LINK}><Count n={n} className={bad ? 'text-destructive' : undefined} /></Link> : <Count n={n} />)
export function Calls({ rows, workflow, currency }: { rows: Lines<'calls'>[]; workflow: WorkflowSummary; currency: string }) {
  return (
    <StepTable title="Calls" explain="Every step that puts a call on your list, and what came of it." first="Call" note="Calls from another phone count once you log them."
      columns={[
        { label: 'To call', explain: 'Tasks that were added.', cell: r => <Count n={r.tasks} /> }, { label: 'Done', explain: 'Tasks you ticked off.', cell: r => <Count n={r.done} /> }, { label: 'Open', explain: 'Tasks that are not done, right now.', cell: r => openTasks(r.open) }, { label: 'Late', explain: 'Open tasks that are past their time, right now.', cell: r => openTasks(r.late, true) },
        { label: 'Called', explain: 'People you called at least once, from the moment the task was there until an hour after you ticked it off.', cell: r => <Count n={r.called} /> }, { label: 'Reached', explain: 'People who picked up, out of the ones you called.', cell: r => <Both n={r.reached} of={r.called} /> }, ...outcome<Lines<'calls'>>('such a call', currency),
      ]}
      rows={rows.map(r => ({ key: r.stepId, row: r, name: <StepName workflow={workflow} {...r} /> }))} />
  )
}

export function Tasks({ rows, workflow }: { rows: Lines<'tasks'>[]; workflow: WorkflowSummary }) {
  return (
    <StepTable title="Tasks" explain="Every other step that puts something on your to-do list. These are tasks, not people." first="Task" wide={false}
      columns={[{ label: 'Added', explain: 'Tasks that were added.', cell: r => <Count n={r.added} /> }, { label: 'Done', explain: 'Tasks you ticked off.', cell: r => <Count n={r.done} /> }, { label: 'Open', explain: 'Tasks that are not done, right now.', cell: r => openTasks(r.open) }, { label: 'Late', explain: 'Open tasks that are past their time, right now.', cell: r => openTasks(r.late, true) }]}
      rows={rows.map(r => ({ key: r.stepId, row: r, name: <StepName workflow={workflow} {...r} /> }))} />
  )
}

export function Rest({ rows, workflow }: { rows: Lines<'other'>[]; workflow: WorkflowSummary }) {
  const detail = useDetail(workflow), to = (stepId: string, n: number, show?: string) => (n && stepId ? <Link to={`/workflows/${workflow.id}?tab=people&at=${encodeURIComponent(stepId)}${show ? `&show=${show}` : ''}`} className={LINK}><Count n={n} className={show ? 'text-destructive' : undefined} /></Link> : <Count n={n} />)
  type Row = Pick<Lines<'other'>, 'done'> & Partial<Lines<'other'>> & { of?: number }
  return (
    <StepTable title="Everything else" explain="How often the other steps ran. Waits, jumps and ends are left out. Someone who came past twice counts once." first="Step" wide={false}
      columns={[
        { label: 'Done', explain: 'Times it was done, or that path was taken.', cell: (r: Row) => (r.of == null ? <Count n={r.done} /> : <Both n={r.done} of={r.of} />) }, { label: 'Skipped', explain: 'It had nothing to do for them, such as no phone number.', cell: r => r.skipped != null && <Count n={r.skipped} /> },
        { label: 'Failed', explain: 'It went wrong, and they stopped there.', cell: r => r.failed != null && to(r.stepId!, r.failed, 'failed') }, { label: 'Here now', explain: 'People who stand at this step right now.', cell: r => r.here != null && to(r.stepId!, r.here) },
      ]}
      rows={rows.map(r => {
        const all = r.paths.reduce((n, p) => n + p.runs, 0), label = stepDef(r.type)?.label
        return { key: r.stepId, row: r, name: <StepName workflow={workflow} {...r} detail={r.paths.length ? (label !== r.name ? label : undefined) : detail(r.stepId)} />, sub: r.paths.length ? r.paths.map(p => ({ key: p.id, row: { done: p.runs, of: all }, name: <span className="block truncate text-muted-foreground">{p.name}</span> })) : undefined }
      })} />
  )
}
