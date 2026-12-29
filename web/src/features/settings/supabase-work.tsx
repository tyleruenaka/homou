import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'
import type { SupabaseStatus } from '@shared/sync'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { useSeveral } from '@/features/workspaces/together'
import { ago } from '@/lib/format'
import { BASE } from '@/lib/place'
import { useIsOwner } from './sections'

export const STATUS = ['supabase', 'status']
/** `watch`: keeps asking while someone looks at the card. A first upload moves along every second. */
export const useSupabase = (watch = false) => useQuery({ queryKey: STATUS, queryFn: () => api.get<SupabaseStatus>('/supabase/status'), enabled: useIsOwner(), refetchInterval: q => watch && (q.state.data?.progress || q.state.data?.update ? 1_000 : 5_000) })
export const both = (list: string[]) => new Intl.ListFormat('en').format(list)

/** Moves the sending and the automations to this computer, after saying what that means. */
export function useRunHere() {
  const qc = useQueryClient(), confirm = useConfirm(), several = useSeveral() && !BASE
  const work = useMutation({ mutationFn: (here: boolean) => api.post<SupabaseStatus>('/supabase/work', { here }), onSuccess: s => { qc.setQueryData(STATUS, s) } })
  const ask = async ({ work: w }: SupabaseStatus) => {
    const other = w.computer ?? 'The other computer'
    const ok = await confirm({
      title: 'Run it on this computer?', action: 'Run it here',
      description: w.state === 'off' ? 'This is a copy that was disconnected. If you run it here, it runs your automations and reminders again. If another computer still does that with the same data, people get everything twice.'
        : (
          <span className="space-y-2 [&>span]:block">
            <span>{w.state === 'elsewhere' ? `${other} finishes what it is doing and stops. Then this computer sends messages, checks for new mail and runs the automations. It takes a few seconds.` : `This computer then sends messages, checks for new mail and runs the automations. ${other} was last heard from ${w.seenAt ? ago(w.seenAt) : 'a while ago'}, and stops by itself when it is back.`}</span>
            {w.unsure && w.state !== 'elsewhere' && <span>If {other} is on but has no internet, close the CRM there first. Otherwise people could get things twice.</span>}
            {several && <span>This goes for all workspaces.</span>}
            {w.missing.length > 0 && <span className="font-medium text-foreground">Not connected on this computer yet: {both(w.missing)}. Sign-ins never leave the computer they were made on, so connect them here too. Until then, what needs them does not go out.</span>}
          </span>
        ),
    })
    if (ok) work.mutate(true)
  }
  return { ask, cancel: () => work.mutate(false), busy: work.isPending }
}

/** In the menu, and only when there is something to know: a problem, or that another computer does the work. */
export function SupabaseLine() {
  const { data } = useSupabase(), run = useRunHere()
  if (!data) return null
  const { work, problem } = data, other = work.computer ?? 'Another computer'
  if (problem && (problem.fix || work.state !== 'here')) return (
    <Link to="/settings/connections#supabase" className="flex items-start gap-2 rounded-md px-2 py-1.5 text-xs text-pretty outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" /><span>{problem.fix === 'update' ? 'Update the CRM on this computer.' : problem.fix === 'other' ? `Update the CRM on ${other} too.` : 'Supabase needs you.'} <span className="font-medium underline underline-offset-2">See what to do</span></span>
    </Link>
  )
  if (work.state === 'here') return null
  return (
    <div role="status" className="space-y-0.5 px-2 py-1.5 text-xs text-pretty text-muted-foreground">
      <p className="line-clamp-3 break-words">{work.state === 'moving' ? 'Moving the sending and automations here' : work.state === 'elsewhere' ? `${other} does the sending and automations` : work.state === 'off' ? 'This is a copy. It sends nothing and runs no automations' : `Nothing is sent right now. ${other} is off or offline`}</p>
      {work.state === 'moving' ? <span className="flex items-center gap-1.5"><Spinner className="size-3" /><Button variant="link" className="h-auto p-0 text-xs" onClick={run.cancel}>Cancel</Button></span>
        : <Button variant="link" className="h-auto p-0 text-xs" disabled={run.busy} onClick={() => void run.ask(data)}>Run it on this computer</Button>}
    </div>
  )
}
