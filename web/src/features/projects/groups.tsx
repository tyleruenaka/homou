import { ChevronDown, X, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { fitsProject } from '@shared/projects'
import type { SegmentView } from '@shared/types'
import { FieldInput } from '@/components/app/field-input'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DetailRow } from '@/features/contacts/detail-fields'
import { useSearchParams } from '@/hooks/use-search-params'
import { useActiveProject, useSegments } from '@/lib/queries'

export type Groups = { projectId?: string | null; segmentId?: string | null }
const NONE: SegmentView[] = [], ALL = 'all'

export function useGroups() {
  const { projects, project, projectId, none, chosen, setProjectId } = useActiveProject(), [params, setParams] = useSearchParams(), asked = params.get('segment'), { data, isLoading } = useSegments()
  const segments = useMemo(() => (data ?? NONE).filter(s => fitsProject(s, projectId, projects)), [data, projectId, projects]), segment = segments.find(s => s.id === asked) ?? null, segmentId = isLoading ? asked : segment?.id ?? null
  const setSegment = useCallback((id: string | null) => setParams(p => { if (id) p.set('segment', id); else p.delete('segment'); return p }, { replace: true }), [setParams])
  const was = useRef(projectId), lost = !!asked && !segmentId
  useEffect(() => { if (lost || (asked && was.current !== projectId)) setSegment(null); was.current = projectId }, [lost, asked, projectId, setSegment])
  const only = useMemo(() => (segmentId ? { segmentId } : {}), [segmentId])
  return { projects, project, projectId, none, chosen, setProjectId, segments, segment, segmentId, setSegment, only, narrows: !!(chosen || segmentId) }
}
type Here = ReturnType<typeof useGroups>

export const asFilters = (on: string, { projectId, segmentId, none }: Groups & { none?: boolean }) => [...(none ? [{ field: `${on}.project_id`, op: 'is_empty' as const }] : []), ...(projectId ? [{ field: `${on}.project_id`, op: 'includes_any' as const, value: [projectId] }] : []), ...(segmentId ? [{ field: `${on}.segment_id`, op: 'includes_any' as const, value: [segmentId] }] : [])]

export const ProjectChip = ({ here: { project, none, setProjectId } }: { here: Pick<Here, 'project' | 'none' | 'setProjectId'> }) => { const said = project ? `Only ${project.name}` : 'Only without a project'; return (project || none) && <Button variant="secondary" size="sm" title="Show all projects" aria-label={`${said}. Show all projects`} className="max-md:hidden" onClick={() => setProjectId(null)}><span className="max-w-48 truncate">{said}</span><X /></Button> }
export function ProjectBar() {
  const { project, none, setProjectId } = useActiveProject()
  return (project || none) && <div className="flex shrink-0 items-center gap-2 border-b bg-brand-soft px-4 py-1 text-[13px] md:hidden"><span className="min-w-0 truncate">{project ? `Only ${project.name}` : 'Only people without a project'}</span><Button variant="ghost" size="sm" className="-mr-2 ml-auto h-7" onClick={() => setProjectId(null)}>Show all projects</Button></div>
}

export function GroupFilter({ here }: { here: Here }) {
  const { segments, segment, segmentId, setSegment } = here
  return (
    <>
      <ProjectChip here={here} />
      {(segments.length > 0 || segmentId) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="font-normal"><span className="text-muted-foreground">Segment</span><span className="max-w-40 truncate">{segment?.name ?? (segmentId ? '…' : 'All')}</span><ChevronDown className="opacity-50" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-96"><DropdownMenuRadioGroup value={segmentId ?? ALL} onValueChange={v => setSegment(v === ALL ? null : v)}><DropdownMenuRadioItem value={ALL}>All</DropdownMenuRadioItem>{segments.map(s => <DropdownMenuRadioItem key={s.id} value={s.id}>{s.name}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  )
}

export function NothingInGroup({ icon, what, here: { project, none, segment, segmentId, setSegment, setProjectId } }: { icon: LucideIcon; what: string; here: Here }) {
  return <EmptyState icon={icon} title={none && !segmentId ? `No ${what} without a project` : `No ${what} in ${segment?.name ?? project?.name ?? 'this segment'} yet`} description={none && !segmentId ? 'Every one you have is in a project.' : 'Add one here, or open one you have and choose it there. For many at once, tick them and use Edit field.'}><Button variant="outline" onClick={() => (segmentId ? setSegment(null) : setProjectId(null))}>{segmentId ? 'Show all segments' : 'Show all projects'}</Button></EmptyState>
}

export function GroupRows({ id, projectId, segmentId, onChange }: Groups & { id: string; onChange: (patch: Groups) => void }) {
  const { projects } = useActiveProject(), { data: all = NONE } = useSegments()
  const project = projects.find(p => p.id === projectId), segment = all.find(s => s.id === segmentId), open = projects.filter(p => !p.archived || p === project), segments = all.filter(s => fitsProject(s, project?.id, projects))
  return (
    <>
      {open.length > 0 && <DetailRow label="Project" htmlFor={`${id}-project`} empty={!project}><FieldInput id={`${id}-project`} kind="select" options={open.map(p => ({ value: p.id, label: p.archived ? `${p.name} (archived)` : p.name }))} value={project?.id} onChange={(to: string | null) => onChange({ projectId: to, ...(segment?.projectName && segment.projectId !== to && { segmentId: null }) })} /></DetailRow>}
      {segments.length > 0 && <DetailRow label="Segment" htmlFor={`${id}-segment`} empty={!segment}><FieldInput id={`${id}-segment`} kind="select" options={segments.map(s => ({ value: s.id, label: !project && s.projectName ? `${s.projectName}: ${s.name}` : s.name }))} value={segment?.id} onChange={(to: string | null) => { const next = all.find(s => s.id === to); onChange({ segmentId: to, ...(next?.projectName && { projectId: next.projectId }) }) }} /></DetailRow>}
    </>
  )
}
