import { ChevronsUpDown, FolderKanban, Settings2 } from 'lucide-react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useMay } from '@/features/records/assign'
import { useActiveProject } from '@/lib/queries'

const ALL = 'all'
export function ProjectSwitcher() {
  const { projects, project, setProjectId } = useActiveProject(), may = useMay()('setup'), open = projects.filter(p => !p.archived)
  if (!open.length) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label={`Project: ${project?.name ?? 'All projects'}. Switch`} className="w-full justify-start gap-2 px-2 font-normal text-muted-foreground"><FolderKanban /><span className="truncate">{project?.name ?? 'All projects'}</span><ChevronsUpDown className="ml-auto opacity-50" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-52">
        <DropdownMenuRadioGroup value={project?.id ?? ALL} onValueChange={id => setProjectId(id === ALL ? null : id)}><DropdownMenuRadioItem value={ALL}>All projects</DropdownMenuRadioItem>{open.map(p => <DropdownMenuRadioItem key={p.id} value={p.id}><span className="truncate">{p.name}</span></DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
        {may && <><DropdownMenuSeparator /><DropdownMenuItem asChild><Link to="/settings/projects"><Settings2 />Edit projects</Link></DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
