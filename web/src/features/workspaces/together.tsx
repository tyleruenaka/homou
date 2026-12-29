import { useQuery } from '@tanstack/react-query'
import { FIRST_ID } from '@shared/team'
import type { WorkspaceView } from '@shared/workspaces'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { workspaceName } from './name'

export const useWorkspaces = () => useQuery({ queryKey: ['workspaces'], queryFn: () => api.get<WorkspaceView[]>('/workspaces') })
export const useSeveral = () => (useWorkspaces().data?.length ?? 1) > 1

export function Together({ says, to, className }: { says: (first: string) => string; to: string; className?: string }) {
  const first = useWorkspaces().data?.find(w => !w.id), me = useMe(), name = first ? workspaceName(first.name) : 'the first workspace'
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg bg-muted px-3.5 py-3', className)}>
      <p className="min-w-52 flex-1 text-[13px] text-pretty">{says(name)}</p>
      {me?.id === FIRST_ID && <Button asChild size="sm" variant="outline"><a href={to}>Open {name}</a></Button>}
    </div>
  )
}
