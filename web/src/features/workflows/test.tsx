import { ChevronDown, FlaskConical, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ContactPicker } from '@/components/app/contact'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api, showError } from '@/lib/api'
import { useBuilder, type Mark } from './context'
import { usePreviewContact, type RunDetail } from './data'
import { titleOf } from './describe'
import { countSteps } from './graph'
import { useFirstPeople } from './people-data'
import { LogList } from './run-log'

const PACE = 450

/** Runs the draft for one person and plays back what each step would do. */
export function useTest(workflowId: string, flush: () => Promise<void>) {
  const [open, setOpen] = useState(false), [run, setRun] = useState<RunDetail | null>(null), [busy, setBusy] = useState(false), [shown, setShown] = useState(0)
  const total = run?.logs.length ?? 0, asked = useRef(0)
  useEffect(() => {
    if (!run || shown >= total) return
    const timer = setTimeout(() => setShown(n => n + 1), PACE)
    return () => clearTimeout(timer)
  }, [run, shown, total])
  const start = async (contactId: string) => {
    const mine = ++asked.current
    setBusy(true); setRun(null); setShown(0)
    try {
      await flush()
      const made = await api.post<RunDetail>(`/workflows/${workflowId}/test`, { contactId })
      if (asked.current === mine) setRun(made)
    } catch (err) { if (asked.current === mine) showError(err) } finally { if (asked.current === mine) setBusy(false) }
  }
  // An answer that comes after closing would leave the steps marked, with no way to add or change one.
  const close = () => { asked.current++; setOpen(false); setRun(null); setBusy(false) }
  const logs = run?.logs.slice(0, shown) ?? [], now = run && shown < total ? run.logs[shown].stepId : null
  const marks: Map<string, Mark> | null = run ? new Map([...logs.map(l => [l.stepId, l.status] as const), ...(now ? [[now, 'now'] as const] : [])]) : null
  return { open, show: () => setOpen(true), close, start, busy, run, logs, now, marks, finished: !!run && shown >= total, skip: () => setShown(total) }
}
export type Test = ReturnType<typeof useTest>

export function TestPanel({ test }: { test: Test }) {
  const { graph, names, select, workflowId, people } = useBuilder(), { contact: usual, choose } = usePreviewContact(), { data: firsts } = useFirstPeople(workflowId, people.total > 0), [picked, setPicked] = useState<string | null>(null)
  // Someone who is in it, because only they have the columns of its file.
  const contact = picked ? { id: picked } : firsts?.rows[0]?.contact ?? usual
  const { run, busy, logs, finished } = test, empty = !countSteps(graph), end = useRef<HTMLDivElement>(null)
  useEffect(() => { if (run) end.current?.scrollIntoView({ block: 'nearest' }) }, [run, logs.length, finished])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b py-2.5 pr-2.5 pl-4"><FlaskConical className="size-4 text-muted-foreground" /><p className="flex-1 font-medium">Test</p><Button variant="ghost" size="icon-xs" aria-label="Close" className="text-muted-foreground" onClick={test.close}><X /></Button></div>
      <div className="shrink-0 space-y-3 border-b p-4">
        <p className="text-[13px] text-pretty text-muted-foreground">Walks one person through every step and shows what would happen. Waits are skipped, as if nobody replies. Nothing is sent or changed.</p>
        <div className="flex gap-2"><div className="min-w-0 flex-1"><ContactPicker value={contact?.id} onChange={id => { setPicked(id); choose(id) }} allowCreate={false} /></div><Button variant="outline" disabled={!contact || busy || empty} onClick={() => contact && void test.start(contact.id)}>{busy && <Spinner />}{run ? 'Run again' : 'Run test'}</Button></div>
        {empty && <p className="text-[13px] text-warning">Add a step first.</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4" aria-live="polite">
        {busy && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Spinner />Working through the steps. AI steps take a few seconds each.</p>}
        <LogList logs={logs} nameOf={id => titleOf(id, graph, names)} onStep={id => select(id)} />
        {run && !finished && <Button variant="ghost" size="xs" className="mt-2 text-muted-foreground" onClick={test.skip}><ChevronDown />Show the rest now</Button>}
        {run && finished && <p className="mt-3 border-t pt-3 text-[13px] text-muted-foreground">{run.status === 'failed' ? 'It stopped here. Fix that step and run it again.' : run.logs.length ? `That is the end. ${run.reason ? `${run.reason}.` : ''} Nothing was sent.`.replace('..', '.') : 'No step ran.'}</p>}
        <div ref={end} />
      </div>
    </div>
  )
}
