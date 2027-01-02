import { ChevronsUpDown, FolderKanban, Settings2 } from 'lucide-react'
import { Link } from 'react-router'
import { NO_PROJECT } from '@shared/projects'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useMay } from '@/features/records/assign'
import { useActiveProject } from '@/lib/queries'
import { cn } from '@/lib/utils'

const ALL = 'all'
export function ProjectSwitcher() {
  const { projects, project, none, chosen, setProjectId } = useActiveProject(), name = project?.name ?? (none ? 'No project' : 'All projects'), may = useMay()('setup'), open = projects.filter(p => !p.archived)
  if (!open.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label={`Project: ${name}. Switch`} className={cn('w-full justify-start gap-2 px-2 font-normal text-muted-foreground', chosen && 'bg-brand-soft font-medium text-foreground')}><FolderKanban /><span className="truncate">{name}</span><ChevronsUpDown className="ml-auto opacity-50" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-52">
        <DropdownMenuRadioGroup value={chosen ?? ALL} onValueChange={id => setProjectId(id === ALL ? null : id)}><DropdownMenuRadioItem value={ALL}>All projects</DropdownMenuRadioItem>{open.map(p => <DropdownMenuRadioItem key={p.id} value={p.id}><span className="truncate">{p.name}</span></DropdownMenuRadioItem>)}<DropdownMenuRadioItem value={NO_PROJECT}>No project</DropdownMenuRadioItem></DropdownMenuRadioGroup>
        {may && <><DropdownMenuSeparator /><DropdownMenuItem asChild><Link to="/settings/projects"><Settings2 />Edit projects</Link></DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
