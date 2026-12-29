import { useQuery } from '@tanstack/react-query'
import { ROLES } from '@shared/people'
import type { PersonWorkspace } from '@shared/workspaces'
import { Badge } from '@/components/ui/badge'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { workspaceName } from './name'

export const useMyWorkspaces = () => useQuery({ queryKey: ['me', 'workspaces'], queryFn: () => api.get<PersonWorkspace[]>('/me/workspaces') }).data
export const theirs = (list: PersonWorkspace[] | undefined) => list?.filter(w => w.role && w.status !== 'left' && w.status !== 'leaving') ?? []
export const WorkspaceList = ({ list, className }: { list: PersonWorkspace[]; className?: string }) => (
  <ul>
    {list.map(w => (
      <li key={w.id} className={cn('px-2 py-1', className)}>
        <span className="flex items-center gap-2"><span className="truncate">{workspaceName(w.name)}</span>{w.here && <Badge variant="secondary">This one</Badge>}</span>
        <span className="block text-[13px] text-muted-foreground">{ROLES[w.role!]}{w.status === 'invited' ? ', not joined yet' : w.status === 'paused' && ', paused'}</span>
      </li>
    ))}
  </ul>
)
