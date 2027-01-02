import { Archive, ArchiveRestore, Ellipsis, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import type { ProjectView, Segment, SegmentView } from '@shared/types'
import { useConfirm } from '@/components/app/confirm'
import { FieldInput } from '@/components/app/field-input'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { DetailField, DetailRow } from '@/features/contacts/detail-fields'
import { NameInput } from '@/features/contacts/name-input'
import { useMay } from '@/features/records/assign'
import { showError } from '@/lib/api'
import { plural, usesText } from '@/lib/format'
import { useActiveProject, usePipelines } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { archiveProject, deleteGroup, makeGroup, patchGroup, type Kind } from './data'

export const STATUSES: Record<Segment['status'], { label: string; dot: string }> = { active: { label: 'Active', dot: 'bg-success' }, testing: { label: 'Testing', dot: 'bg-brand' }, paused: { label: 'On hold', dot: 'bg-warning' }, ignored: { label: 'Not now', dot: 'bg-muted-foreground/50' } }
export const StatusDot = ({ status }: { status: Segment['status'] }) => <span className="inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap text-muted-foreground"><span className={cn('size-1.5 rounded-full', STATUSES[status].dot)} />{STATUSES[status].label}</span>

export function GroupMenu({ kind, group, onGone }: { kind: Kind; group: SegmentView | ProjectView; onGone: () => void }) {
  const confirm = useConfirm(), uses = usesText(group)
  const remove = async () => { if (!uses || (await confirm({ title: `Delete the ${kind === 'segments' ? 'segment' : 'project'} "${group.name}"?`, description: uses, action: 'Delete', destructive: true }))) await deleteGroup(kind, group, onGone) }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${group.name}`} className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {kind === 'projects' && <>{group.status === 'archived' ? <DropdownMenuItem onSelect={() => void patchGroup('projects', group.id, { status: 'active' })}><ArchiveRestore />Bring back</DropdownMenuItem> : <DropdownMenuItem onSelect={() => void archiveProject(group)}><Archive />Archive</DropdownMenuItem>}<DropdownMenuSeparator /></>}
        <DropdownMenuItem variant="destructive" onSelect={() => void remove()}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function GroupSheet<T extends SegmentView | ProjectView>({ kind, group, onClose, children }: { kind: Kind; group: T | undefined; onClose: () => void; children: (group: T, may: boolean) => ReactNode }) {
  const [last, setLast] = useState(group), shown = group ?? last, may = useMay()('setup')
  if (group && group !== last) setLast(group)
  return (
    <Sheet open={!!group} onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent className="w-full gap-0 outline-none sm:max-w-xl" onOpenAutoFocus={e => e.preventDefault()}>
        {shown && (
          <>
            <SheetHeader className="flex-row items-center gap-1 border-b pr-12">
              <SheetTitle asChild><div className="min-w-0 flex-1">{may ? <NameInput key={shown.id} value={shown.name} label="Name" onSave={name => void patchGroup(kind, shown.id, { name })} className="-ml-2 w-full font-semibold" /> : <span className="block truncate">{shown.name}</span>}</div></SheetTitle>
              <SheetDescription className="sr-only">{kind === 'segments' ? 'Segment' : 'Project'}</SheetDescription>
              {may && <GroupMenu kind={kind} group={shown} onGone={onClose} />}
            </SheetHeader>
            <div key={shown.id} className="@container min-h-0 flex-1 space-y-5 overflow-y-auto p-4">{children(shown, may)}</div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
const Told = ({ label, value }: { label: string; value: string | null | undefined }) => value ? <DetailRow label={label}><p className="px-2 py-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p></DetailRow> : null

export function SegmentSheet({ segment, onClose }: { segment: SegmentView | undefined; onClose: () => void }) {
  const { projects } = useActiveProject(), { data: pipelines = [] } = usePipelines()
  return (
    <GroupSheet kind="segments" group={segment} onClose={onClose}>{(s, may) => {
      const save = (patch: Partial<SegmentView>, shown?: Partial<SegmentView>) => void patchGroup('segments', s.id, patch, shown), open = projects.filter(p => !p.archived || p.id === s.projectId)
      return (
        <>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm"><Link to={`/contacts?segment=${s.id}`}>{plural(s.contactCount, 'contact')}</Link></Button>
            <Button asChild variant="outline" size="sm"><Link to={`/companies?segment=${s.id}`}>{plural(s.companyCount, 'company', 'companies')}</Link></Button>
            <Button asChild variant="outline" size="sm"><Link to={`/opportunities?segment=${s.id}&status=all`}>{plural(s.opportunityCount, 'opportunity', 'opportunities')}</Link></Button>
          </div>
          {may ? (
            <div className="space-y-0.5">
              <DetailRow label="Status" htmlFor="segment-status"><FieldInput id="segment-status" kind="select" required options={Object.entries(STATUSES).map(([value, { label }]) => ({ value, label }))} value={s.status} onChange={(status: Segment['status']) => save({ status })} /><p className="px-2 pb-1 text-xs text-muted-foreground">Only a label. It does not start or stop anything.</p></DetailRow>
              {s.status === 'ignored' && <DetailField id="segment-reason" label="Why not now" value={s.ignoredReason} onSave={ignoredReason => save({ ignoredReason })} />}
              {open.length > 0 && <DetailField id="segment-project" label="Project" kind="select" choices={open.map(p => ({ value: p.id, label: p.archived ? `${p.name} (archived)` : p.name }))} value={s.projectName && s.projectId} onSave={(projectId: string | null) => save({ projectId }, { projectName: projects.find(p => p.id === projectId)?.name ?? null })} />}
              <DetailField id="segment-pipeline" label="Pipeline" kind="select" choices={pipelines.map(p => ({ value: p.id, label: p.name }))} value={s.pipelineId} onSave={(pipelineId: string | null) => save({ pipelineId }, { pipelineName: pipelines.find(p => p.id === pipelineId)?.name ?? null })} />
              <DetailField id="segment-who" label="Who they are" kind="longtext" placeholder="Such as dental offices in Austin with two to ten people" value={s.icpSummary} onSave={icpSummary => save({ icpSummary })} />
              <DetailField id="segment-not" label="Who does not fit" kind="longtext" placeholder="Such as chains, and offices that just opened" value={s.disqualifiers} onSave={disqualifiers => save({ disqualifiers })} />
              <DetailField id="segment-notes" label="Notes" kind="longtext" placeholder="Anything else worth knowing" value={s.notes} onSave={notes => save({ notes })} />
            </div>
          ) : <div className="space-y-0.5"><Told label="Status" value={STATUSES[s.status].label} /><Told label="Why not now" value={s.ignoredReason} /><Told label="Project" value={s.projectName} /><Told label="Pipeline" value={s.pipelineName} /><Told label="Who they are" value={s.icpSummary} /><Told label="Who does not fit" value={s.disqualifiers} /><Told label="Notes" value={s.notes} /></div>}
        </>
      )
    }}</GroupSheet>
  )
}

export function ProjectSheet({ project, onClose }: { project: ProjectView | undefined; onClose: () => void }) {
  const { setProjectId } = useActiveProject(), navigate = useNavigate()
  return (
    <GroupSheet kind="projects" group={project} onClose={onClose}>{(p, may) => {
      const save = (patch: Partial<ProjectView>) => void patchGroup('projects', p.id, patch), look = (to: string) => { setProjectId(p.id); void navigate(to) }
      return (
        <>
          {p.status === 'archived' ? <p className="text-[13px] text-muted-foreground">Archived. Everything in it is still there, under All projects.</p> : (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => look('/contacts')}>{plural(p.contactCount, 'contact')}</Button>
              <Button variant="outline" size="sm" onClick={() => look('/companies')}>{plural(p.companyCount, 'company', 'companies')}</Button>
              <Button variant="outline" size="sm" onClick={() => look('/opportunities?status=all')}>{plural(p.opportunityCount, 'opportunity', 'opportunities')}</Button>
            </div>
          )}
          {may ? <div className="space-y-0.5"><DetailField id="project-website" label="Website" value={p.domain} onSave={domain => save({ domain })} /><DetailField id="project-about" label="What it is" kind="longtext" value={p.description} onSave={description => save({ description })} /></div> : <div className="space-y-0.5"><Told label="Website" value={p.domain} /><Told label="What it is" value={p.description} /></div>}
        </>
      )
    }}</GroupSheet>
  )
}

const WORDS = { segments: { title: 'New segment', about: 'One kind of customer you go after.', example: 'Dentists in Austin', add: 'Add segment' }, projects: { title: 'New project', about: 'One product or line of business, to look at by itself or together with the others.', example: 'Roof cleaning', add: 'Add project' } }
export function NewGroup({ kind, open, onClose, onMade }: { kind: Kind; open: boolean; onClose: () => void; onMade: (id: string) => void }) {
  return <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}><DialogContent className="sm:max-w-md">{open && <NewForm kind={kind} onClose={onClose} onMade={onMade} />}</DialogContent></Dialog>
}
function NewForm({ kind, onClose, onMade }: { kind: Kind; onClose: () => void; onMade: (id: string) => void }) {
  const { projects, projectId: chosen } = useActiveProject(), [name, setName] = useState(''), [projectId, setProjectId] = useState(chosen), [busy, setBusy] = useState(false), words = WORDS[kind], open = projects.filter(p => !p.archived)
  const add = async () => { setBusy(true); try { onMade((await makeGroup(kind, { name: name.trim(), ...(kind === 'segments' && { projectId }) })).id) } catch (err) { showError(err); setBusy(false) } }
  return (
    <form className="contents" onSubmit={e => { e.preventDefault(); if (name.trim() && !busy) void add() }}>
      <DialogHeader><DialogTitle>{words.title}</DialogTitle><DialogDescription>{words.about}</DialogDescription></DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5"><Label htmlFor="group-name">Name</Label><Input id="group-name" autoFocus autoComplete="off" maxLength={80} placeholder={words.example} value={name} onChange={e => setName(e.target.value)} /></div>
        {kind === 'segments' && open.length > 0 && <div className="space-y-1.5"><Label htmlFor="group-project">Project</Label><FieldInput id="group-project" kind="select" options={open.map(p => ({ value: p.id, label: p.name }))} value={projectId} onChange={setProjectId} /></div>}
      </div>
      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!name.trim() || busy}>{words.add}</Button></DialogFooter>
    </form>
  )
}
