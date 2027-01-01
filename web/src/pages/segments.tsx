import { FolderKanban, Plus, Search, Target } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import type { ProjectView, SegmentView } from '@shared/types'
import { hasWords } from '@shared/words'
import { EmptyState, Page } from '@/components/app/page'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { Kind } from '@/features/projects/data'
import { ProjectChip } from '@/features/projects/groups'
import { GroupMenu, NewGroup, ProjectSheet, SegmentSheet, StatusDot } from '@/features/projects/sheets'
import { useMay } from '@/features/records/assign'
import { useSearchParams } from '@/hooks/use-search-params'
import { plural } from '@/lib/format'
import { useActiveProject, useProjects, useSegments } from '@/lib/queries'
import { cn } from '@/lib/utils'

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_2rem] items-center gap-x-4 px-4 @2xl:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem_2rem]', WIDE = '@4xl:grid-cols-[minmax(0,1fr)_6rem_7rem_7rem_8rem_2rem]', WITH_PIPELINE = '@4xl:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_6rem_7rem_7rem_8rem_2rem]'
type Shown = { q: string; set: (patch: Record<string, string | null>) => void; may: boolean }

export default function SegmentsPage() {
  const [params, setParams] = useSearchParams(), may = useMay()('setup')
  const kind: Kind = useLocation().pathname === '/projects' ? 'projects' : 'segments', shown: Shown = { q: params.get('q') ?? '', may, set: patch => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true }) }
  return (
    <Page title={kind === 'projects' ? 'Projects' : 'Segments'} flush actions={may && <Button size="sm" onClick={() => shown.set({ new: '1' })}><Plus />{kind === 'projects' ? 'New project' : 'New segment'}</Button>}>
      <div className="flex h-full flex-col">
        {kind === 'projects' ? <ProjectList {...shown} open={params.get('open')} /> : <SegmentList {...shown} open={params.get('open')} />}
      </div>
      <NewGroup kind={kind} open={may && params.get('new') === '1'} onClose={() => shown.set({ new: null })} onMade={id => shown.set({ new: null, open: id })} />
    </Page>
  )
}

const Loading = () => <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
const NoMatch = ({ q, set }: Shown) => <EmptyState icon={Search} title={`Nothing matches "${q}"`}><Button variant="outline" onClick={() => set({ q: null })}>Clear search</Button></EmptyState>
const Open = ({ name, onOpen }: { name: string; onOpen: () => void }) => <button type="button" onClick={onOpen} className="block max-w-full truncate text-left font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{name}</button>
const Count = ({ n, to, one, many, className }: { n: number; to: string; one: string; many: string; className?: string }) => (n ? <Link to={to} className={cn('relative truncate rounded text-[13px] tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring @max-2xl:hidden', className)}>{plural(n, one, many)}</Link> : <span className={cn('text-[13px] text-muted-foreground @max-2xl:hidden', className)}>No {many}</span>)

function SegmentList({ open, ...shown }: Shown & { open: string | null }) {
  const { q, set, may } = shown, { project, projectId, setProjectId } = useActiveProject(), { data, error, isLoading, refetch } = useSegments()
  const all = (data ?? (isLoading || error ? undefined : []))?.filter(s => !projectId || s.projectId === projectId), found = all?.filter(s => !q.trim() || hasWords(`${s.name} ${s.projectName ?? ''} ${s.pipelineName ?? ''} ${s.icpSummary ?? ''} ${s.disqualifiers ?? ''} ${s.notes ?? ''}`, q))
  const pipelines = found?.some(s => s.pipelineName)
  const row = (s: SegmentView) => (
    <li key={s.id} className={cn(COLUMNS, pipelines ? WITH_PIPELINE : WIDE, 'relative py-2.5 hover:bg-muted/40', s.status === 'ignored' && 'text-muted-foreground')}>
      <div className="min-w-0">
        <Open name={s.name} onOpen={() => set({ open: s.id })} />
        <p className="truncate text-[13px] text-muted-foreground"><span className="@max-2xl:hidden">{[!projectId && s.projectName, s.icpSummary].filter(Boolean).join(' · ') || ' '}</span><span className="inline-flex items-center gap-1.5 @2xl:hidden"><StatusDot status={s.status} />· {plural(s.contactCount, 'contact')}</span></p>
      </div>
      {pipelines && <span className="truncate text-[13px] text-muted-foreground @max-4xl:hidden">{s.pipelineName}</span>}
      <span className="@max-2xl:hidden"><StatusDot status={s.status} /></span>
      <Count n={s.contactCount} to={`/contacts?segment=${s.id}`} one="contact" many="contacts" />
      <Count n={s.companyCount} to={`/companies?segment=${s.id}`} one="company" many="companies" />
      <Count n={s.opportunityCount} to={`/opportunities?segment=${s.id}&status=all`} one="opportunity" many="opportunities" className="@max-4xl:hidden" />
      <div className="relative z-10">{may && <GroupMenu kind="segments" group={s} onGone={() => {}} />}</div>
    </li>
  )
  return (
    <>
      {(!!all?.length || project) && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">{!!all?.length && <SearchInput placeholder="Search segments" value={q} onChange={text => set({ q: text })} />}<ProjectChip here={{ project, setProjectId }} /></div>}
      <div className="@container min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        {error && !data ? <EmptyState icon={Target} title="Segments did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
          : !all ? <Loading />
          : !all.length ? <EmptyState icon={Target} title={project ? `No segments in ${project.name} yet` : 'No segments yet'} description="A segment is one kind of customer you go after, like dentists in Austin. Put contacts, companies and opportunities in it to see how each kind does.">{may && <Button variant="outline" onClick={() => set({ new: '1' })}><Plus />New segment</Button>}</EmptyState>
          : !found!.length ? <NoMatch {...shown} />
          : <ul className="divide-y overflow-hidden rounded-xl border">{found!.map(row)}</ul>}
      </div>
      <SegmentSheet segment={data?.find(s => s.id === open)} onClose={() => set({ open: null })} />
    </>
  )
}

function ProjectList({ open, ...shown }: Shown & { open: string | null }) {
  const { q, set, may } = shown, { data: all, error, refetch } = useProjects(), found = all?.filter(p => !q.trim() || hasWords(`${p.name} ${p.domain ?? ''} ${p.description ?? ''}`, q)).toSorted((a, b) => Number(a.status === 'archived') - Number(b.status === 'archived'))
  const row = (p: ProjectView) => (
    <li key={p.id} className={cn('relative flex items-center gap-4 px-4 py-2.5 hover:bg-muted/40', p.status === 'archived' && 'text-muted-foreground')}>
      <div className="min-w-0 flex-1"><Open name={p.name} onOpen={() => set({ open: p.id })} /><p className="truncate text-[13px] text-muted-foreground">{[plural(p.contactCount, 'contact'), plural(p.companyCount, 'company', 'companies'), plural(p.opportunityCount, 'opportunity', 'opportunities')].join(' · ')}</p></div>
      {p.status === 'archived' && <span className="text-[13px] text-muted-foreground">Archived</span>}
      <div className="relative z-10">{may && <GroupMenu kind="projects" group={p} onGone={() => {}} />}</div>
    </li>
  )
  return (
    <>
      {!!all?.length && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2"><SearchInput placeholder="Search projects" value={q} onChange={text => set({ q: text })} /></div>}
      <div className="@container min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
        {error && !all ? <EmptyState icon={FolderKanban} title="Projects did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
          : !all ? <Loading />
          : !all.length ? <EmptyState icon={FolderKanban} title="No projects yet" description="A project is one product or line of business. Once there is one, you can look at only its contacts, companies and opportunities, or at all of them together.">{may && <Button variant="outline" onClick={() => set({ new: '1' })}><Plus />New project</Button>}</EmptyState>
          : !found!.length ? <NoMatch {...shown} />
          : <ul className="divide-y overflow-hidden rounded-xl border">{found!.map(row)}</ul>}
      </div>
      <ProjectSheet project={all?.find(p => p.id === open)} onClose={() => set({ open: null })} />
    </>
  )
}
