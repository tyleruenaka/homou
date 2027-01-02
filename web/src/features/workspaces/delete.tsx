import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { LeavingView } from '@shared/workspaces'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { startedAfter, startedAt } from '@/features/settings/data'
import { Group } from '@/features/settings/group'
import { api, ApiError } from '@/lib/api'
import { forgetHere } from '@/lib/place'
import { homeOf } from './name'
import { useWorkspaces } from './together'

export function DeleteWorkspace() {
  const [open, setOpen] = useState(false), { data: all } = useWorkspaces(), several = !!all && all.length > 1
  return (
    <Group id="delete-workspace" title="Delete workspace" description={several || !all ? 'Removes this workspace and everything in it for good. Your other workspaces stay as they are.' : 'This is your only workspace, so it cannot be deleted. Add another one first.'}
      actions={<Button variant="outline" size="sm" className="text-destructive hover:text-destructive" disabled={!several} onClick={() => setOpen(true)}>Delete workspace</Button>}>
      {open && <DeleteWindow onClose={() => setOpen(false)} />}
    </Group>
  )
}

const Lines = ({ title, lines }: { title: string; lines: string[] }) => lines.length > 0 && <div><p className="font-medium">{title}</p><ul className="mt-1 list-disc space-y-0.5 pl-4 text-pretty text-muted-foreground">{lines.map(line => <li key={line}>{line}</li>)}</ul></div>

function DeleteWindow({ onClose }: { onClose: () => void }) {
  const { data: view, error } = useQuery({ queryKey: ['workspaces', 'leaving'], queryFn: () => api.get<LeavingView>('/workspaces/leaving'), staleTime: 0, gcTime: 0, retry: false })
  const all = useWorkspaces().data ?? [], [typed, setTyped] = useState('')
  const go = useMutation({
    mutationFn: async (anyway: boolean) => {
      const before = await startedAt(), { startsAgain, heir } = await api.post<{ startsAgain: boolean | null; heir: string | null }>('/workspaces/delete', { confirm: typed, anyway })
      forgetHere(all.map(w => w.id), heir)
      if (startsAgain === null) return location.assign(homeOf(''))
      if (!startsAgain) toast('Start the CRM again', { duration: Infinity, description: `Then ${view!.takesOver} is there.` })
      while (!await startedAfter(before).then(() => true, () => false));
      location.assign(homeOf(''))
    },
    onError: () => {},
  })
  const left = go.error instanceof ApiError && go.error.code === 'left_behind', busy = go.isPending || go.isSuccess, stop = error?.message ?? view?.stop?.text, fits = !!view && typed.trim().toLowerCase() === view.name.trim().toLowerCase()
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{stop ? 'This workspace cannot be deleted yet' : view ? `Delete ${view.name}?` : 'Delete this workspace?'}</DialogTitle>
          <DialogDescription className="text-pretty">{stop ?? 'Its contacts, conversations, files, automations and settings are deleted for everybody, with all its backups. This cannot be undone.'}</DialogDescription>
        </DialogHeader>
        {!stop && !view && <Skeleton className="h-32" />}
        {!stop && view && (
          <form id="delete-this" className="space-y-4 text-[13px]" onSubmit={e => { e.preventDefault(); if (fits && !busy) go.mutate(false) }}>
            <Lines title="Goes offline or is disconnected" lines={view.goes} />
            <Lines title="Stays in your own accounts" lines={view.stays} />
            {view.takesOver && <p className="text-pretty text-muted-foreground">This is your first workspace, so {view.takesOver} takes its place. Homou starts again for that, which closes all workspaces for a few seconds.</p>}
            <div><label htmlFor="sure" className="mb-1.5 block font-medium">Type "{view.name}" to confirm</label><Input id="sure" autoFocus autoComplete="off" disabled={busy} value={typed} onChange={e => setTyped(e.target.value)} /></div>
            {go.isError && <p role="alert" className="text-pretty text-destructive">{go.error.message}{left && ' Try again, or delete it anyway and take the rest down yourself.'}</p>}
          </form>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>{stop ? 'Close' : 'Cancel'}</Button>
          {view?.stop?.link && <Button asChild><Link to={view.stop.link}>Open Connections</Link></Button>}
          {!stop && <Button form="delete-this" type="submit" variant={left ? 'outline' : 'destructive'} disabled={!fits || busy}>{busy && <Spinner />}{left ? 'Try again' : 'Delete workspace'}</Button>}
          {!stop && left && <Button variant="destructive" disabled={!fits || busy} onClick={() => go.mutate(true)}>Delete anyway</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
