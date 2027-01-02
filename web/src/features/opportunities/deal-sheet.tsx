import { ChevronDown, Ellipsis, KanbanSquare, Mail, MessageSquare, Phone, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import type { OpportunityView, PipelineView } from '@shared/types'
import { ContactPicker } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ActivityList } from '@/features/contacts/activity-list'
import { Section, useCount } from '@/features/contacts/contact-sections'
import { whyNot } from '@/features/contacts/data'
import { DetailField, DetailList, DetailRow, FieldFolders, useCustomRows } from '@/features/contacts/detail-fields'
import { focusComposer } from '@/features/conversations/composer'
import { patchDraft } from '@/features/conversations/drafts'
import { Thread } from '@/features/conversations/thread'
import { WasDeleted, wasDeleted } from '@/features/deleted/was-deleted'
import { FileList } from '@/features/files/file-list'
import { usePhone } from '@/features/phone/phone-provider'
import { GroupRows } from '@/features/projects/groups'
import { AssignedRow, MayLink, NOT_SAID, useAssignKey, useGoneWords, useMay } from '@/features/records/assign'
import { useDraft } from '@/features/records/draft'
import { AddFoot, SheetFoot, SheetHead, useAdd } from '@/features/records/sheet'
import { useSheet } from '@/features/records/sheets'
import { NoteList } from '@/features/tasks/note-list'
import { TaskList } from '@/features/tasks/task-list'
import { dayLabel, plural } from '@/lib/format'
import { useActiveProject, useCameFrom, useContact, usePipelines, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { daysInStage, deleteDeal, isStale, moveDeal, patchDeal, pickStatus, STATUSES, useDeal, useDealsFor, type StageView, type Status } from './deals'
import { CompanyPicker, MoneyInput } from './inputs'

/** `typed` is someone who is not in the CRM yet. They are added together with the opportunity. */
export type DealDraft = Partial<Omit<OpportunityView, 'custom'>> & { typed?: string; custom?: Record<string, unknown> }
/** `shown` is what the screen shows meanwhile, when that differs from what is sent. */
type Save = (patch: DealDraft, shown?: DealDraft) => void

const EMPTY = { id: '', name: '', contactId: null, companyId: null, projectId: null, segmentId: null, status: 'open', valueCents: 0, source: null, lostReason: null, expectedCloseAt: null, position: 0, closedAt: null, contactName: null, contactEmail: null, contactPhone: null, contactAssignedId: null, companyName: null, assignedId: NOT_SAID } as const

/** Everything about one opportunity in the side sheet. With the id "new" it is the same sheet, empty and ready to type in. */
export default function DealSheet({ id }: { id: string }) {
  const isNew = id === 'new', { tab, setTab, close, open } = useSheet(), { call } = usePhone()
  const { deal, error } = useDeal(isNew ? null : id), may = useMay(), gone = useGoneWords()('opportunity')
  useAssignKey(() => (isNew || tab !== 'details' ? null : `deal:${id}`))
  // One that was just deleted stays while the sheet slides away.
  const [last, setLast] = useState(deal), saved = deal ?? (error ? undefined : last)
  if (deal && deal !== last) setLast(deal)
  const { data: pipelines = [] } = usePipelines(), [lastPipeline] = usePref<string | null>('opportunities_pipeline', null)
  const draft = useDraft<DealDraft>('deal'), { typed, ...values } = draft.values, { projectId: chosen } = useActiveProject()
  const pipeline = pipelines.find(p => p.stages.some(s => s.id === values.stageId)) ?? pipelines.find(p => p.id === lastPipeline) ?? pipelines[0], first = pipeline?.stages.find(s => s.id === values.stageId) ?? pipeline?.stages[0]
  const { data: person } = useContact(isNew ? values.contactId : saved?.contactId)
  const o = isNew ? pipeline && first && { ...EMPTY, projectId: person ? person.projectId : chosen, ...values, companyName: values.companyName ?? person?.companyName ?? null, custom: values.custom ?? {}, pipelineId: pipeline.id, pipelineName: pipeline.name, stageId: first.id, stageName: first.name, stageColor: first.color, stageChangedAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now() } as OpportunityView : saved
  const add = useAdd<OpportunityView>('deal', 'opportunities', draft, () => {
    const { typed, companyId, companyName, projectId, segmentId, name, status, lostReason, valueCents, expectedCloseAt, source, custom, contactId, assignedId } = draft.read()
    return { name, contactId, ...(typed ? { contactName: typed } : {}), ...(companyId ? { companyId } : companyName ? { companyName } : {}), projectId, segmentId, stageId: first?.id, status, lostReason, valueCents, expectedCloseAt, source, custom, assignedId }
  }, !!first && !!(values.name?.trim() || values.contactId || typed))
  if (error && !o) return <><SheetHead kind="deal" id={id} title="Opportunity" />{wasDeleted(error) ? <WasDeleted id={id} what="opportunity" className="m-auto" /> : <EmptyState icon={KanbanSquare} title={gone.description ? gone.title : 'This opportunity is gone'} description={gone.description ?? 'It was deleted, or the link is out of date.'} className="m-auto"><Button variant="outline" onClick={close}>Close</Button></EmptyState>}</>
  const save: Save = isNew ? (patch, shown = {}) => draft.change({ ...patch, ...shown }) : (patch, shown) => void patchDeal(id, patch, shown as Partial<OpportunityView>)
  const write = (channel: 'sms' | 'email') => { patchDraft(o!.contactId!, { channel }); setTab('messages'); focusComposer(o!.contactId!) }
  return (
    <>
      <SheetHead kind="deal" id={id} title={isNew ? 'New opportunity' : o?.name ?? 'Opportunity'} tabs={isNew ? undefined : o?.contactId ? ['details', 'messages', 'activity'] : ['details', 'activity']} menu={o && !isNew && may('delete') && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More actions" title="More"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={() => { close(); void deleteDeal(o) }}><Trash2 />Delete opportunity</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      )} />
      {tab === 'messages' && !isNew && o?.contactId ? <Thread contactId={o.contactId} className="min-h-0 flex-1" /> : (
        <div className="@container min-h-0 flex-1 overflow-y-auto" onKeyDown={add.onKeyDown}>
          {!o ? <div className="space-y-4 p-4"><Skeleton className="h-7 w-2/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-9 w-1/2" /><Skeleton className="h-40 w-full" /></div>
            : tab === 'activity' && !isNew ? <div className="p-4"><ActivityList opportunityId={id} /></div> : (
            <>
              <div className="space-y-3 border-b p-4 last:border-b-0">
                <NameInput name={o.name} live={isNew} placeholder={(isNew && (person?.name ?? typed)) || 'Opportunity name'} onSave={name => save({ name })} onEnter={() => add.submit()} />
                <StageBar pipelines={pipelines} deal={o} isNew={isNew} save={save} />
                <ToggleGroup type="single" variant="outline" size="sm" aria-label="Status" value={o.status} onValueChange={s => { if (!s) return; if (isNew) save({ status: s as Status }); else pickStatus(o, s as Status) }}>
                  {STATUSES.map(s => <ToggleGroupItem key={s.value} value={s.value} className={cn('px-2.5 text-[13px] font-normal data-[state=on]:font-medium', o.status === s.value && s.className, o.status === s.value && 'data-[state=on]:bg-muted')}>{s.label}</ToggleGroupItem>)}
                </ToggleGroup>
                <Details deal={o} isNew={isNew} typed={typed} save={save} />
              </div>
              {!isNew && <Related deal={o} />}
            </>
          )}
        </div>
      )}
      {isNew ? <AddFoot kind="deal" label="Add opportunity" add={add} kept={draft.kept} notice={values.contactId && <AlreadyOpen contactId={values.contactId} name={person?.name} />} />
        : o?.contactId && person && tab !== 'messages' && (
          <SheetFoot>
            <Button variant="outline" size="sm" disabled={!!whyNot(person, 'sms')} title={whyNot(person, 'sms')} onClick={() => write('sms')}><MessageSquare />Text</Button>
            <Button variant="outline" size="sm" disabled={!!whyNot(person, 'email')} title={whyNot(person, 'email')} onClick={() => write('email')}><Mail />Email</Button>
            {may('calls') && <Button variant="outline" size="sm" disabled={!!whyNot(person, 'call')} title={whyNot(person, 'call')} onClick={() => call({ phone: person.phone!, contactId: person.id, name: person.name, opportunityId: o.id, place: 'Opportunity' })}><Phone />Call</Button>}
          </SheetFoot>
        )}
    </>
  )
}

/** Someone who has an open one already may not need a second. */
function AlreadyOpen({ contactId, name }: { contactId: string; name?: string }) {
  const { open } = useSheet(), { rows } = useDealsFor({ contactId }), going = rows?.filter(r => r.status === 'open') ?? []
  if (!going.length || !name) return null
  return (
    <div role="status" className="space-y-1 border-b bg-muted/40 px-4 py-2.5">
      <p className="text-[13px] text-muted-foreground">{name} has {going.length === 1 ? 'an open opportunity' : `${going.length} open opportunities`} already</p>
      {going.slice(0, 2).map(g => (
        <div key={g.id} className="flex items-center gap-2.5 py-1">
          <span className="size-2 shrink-0 rounded-full" style={{ background: g.stageColor }} />
          <span className="min-w-0 flex-1 truncate"><span className="font-medium">{g.name}</span><span className="text-muted-foreground"> · {g.pipelineName}, {g.stageName}</span></span>
          <Button size="sm" variant="outline" onClick={() => open('deal', g.id)}>Open</Button>
        </div>
      ))}
    </div>
  )
}

function NameInput({ name, live, placeholder, onSave, onEnter }: { name: string; live: boolean; placeholder: string; onSave: (name: string) => void; onEnter: () => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <TextareaAutosize autoFocus={live} data-new-name={live || undefined} aria-label="Opportunity name" placeholder={placeholder} value={live ? name : draft ?? name} onChange={e => { const text = e.target.value.replace(/\n/g, ' '); if (live) onSave(text); else setDraft(text) }}
      onBlur={() => { const next = draft?.trim(); setDraft(null); if (next && next !== name) onSave(next) }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); if (live) onEnter(); else e.currentTarget.blur() } if (e.key === 'Escape') setDraft(null) }}
      className="-ml-1.5 block w-full resize-none rounded-md bg-transparent px-1.5 py-0.5 text-lg leading-snug font-semibold tracking-tight outline-none placeholder:text-muted-foreground hover:bg-muted focus:bg-background focus:ring-[3px] focus:ring-ring/50" />
  )
}

/** One segment per stage. Click any of them to move the deal there. */
function StageBar({ pipelines, deal: o, isNew, save }: { pipelines: PipelineView[]; deal: OpportunityView; isNew: boolean; save: Save }) {
  const stages = pipelines.find(p => p.id === o.pipelineId)?.stages ?? []
  const [hover, setHover] = useState<number | null>(null)
  const at = stages.findIndex(s => s.id === o.stageId), stage: StageView | undefined = stages[at]
  const shown = hover === null ? stage : stages[hover]
  const place = (p: PipelineView, s: StageView) => ({ pipelineId: p.id, pipelineName: p.name, stageId: s.id, stageName: s.name, stageColor: s.color, stageChangedAt: Date.now() })
  return (
    <div>
      <div role="group" aria-label="Stage" className="flex gap-1" onMouseLeave={() => setHover(null)}>
        {stages.map((s, i) => (
          <button key={s.id} type="button" aria-label={s.name} aria-current={i === at ? 'step' : undefined} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => { if (i === at) return; if (isNew) save({ stageId: s.id }); else moveDeal(o, s) }} className="group/step flex h-6 flex-1 items-center rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <span className={cn('h-1.5 w-full rounded-full transition-[height,background-color] group-hover/step:h-2.5', i > at && 'bg-muted-foreground/20')} style={i <= at ? { background: stage?.color, opacity: i === at ? 1 : 0.55 } : undefined} />
          </button>
        ))}
      </div>
      <div className="mt-0.5 flex h-6 items-center gap-2 text-[13px]">
        <span className="truncate font-medium">{hover !== null && hover !== at ? `${isNew ? 'Start in' : 'Move to'} ${shown?.name}` : shown?.name}</span>
        {!isNew && <span className={cn('shrink-0 text-muted-foreground tabular-nums', isStale(o, stage) && 'text-warning')}>{daysInStage(o) < 1 ? 'since today' : `for ${plural(daysInStage(o), 'day')}`}</span>}
        {pipelines.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="xs" aria-label={`Pipeline: ${o.pipelineName}. Change`} className="-mr-2 ml-auto min-w-0 font-normal text-muted-foreground"><span className="truncate">{o.pipelineName}</span><ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{isNew ? 'Add it to another pipeline' : 'Move to another pipeline'}</DropdownMenuLabel>
              {pipelines.filter(p => p.id !== o.pipelineId && p.stages.length).map(p => <DropdownMenuItem key={p.id} onSelect={() => { if (isNew) save({ pipelineId: p.id, stageId: p.stages[0].id }, place(p, p.stages[0])); else moveDeal(o, p.stages[0], undefined, p) }}>{p.name}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span className="ml-auto truncate text-muted-foreground">{o.pipelineName}</span>}
      </div>
    </div>
  )
}

const inline = (ms: number) => dayLabel(ms).replace(/^(Today|Yesterday)/, w => w.toLowerCase())
function Details({ deal: o, isNew, typed, save }: { deal: OpportunityView; isNew: boolean; typed?: string; save: Save }) {
  const { open } = useSheet()
  const custom = useCustomRows('opportunity', o.custom, v => save({ custom: v }, { custom: { ...o.custom, ...v } }))
  const go = (kind: 'contact' | 'company', id: string) => <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => open(kind, id)}>Open</Button>
  return (
    <section aria-label="Details" className="space-y-0.5">
      <AssignedRow things={{ what: 'opportunities', ids: [o.id], name: o.name, about: o.contactName }} value={o.assignedId} draft={isNew ? assignedId => save({ assignedId }) : undefined} name={`deal:${o.id}`} />
      <DetailRow label="Value" htmlFor="deal-value"><MoneyInput id="deal-value" cents={o.valueCents} onSave={valueCents => save({ valueCents })} /></DetailRow>
      <DetailRow label="Contact" action={o.contactId && go('contact', o.contactId)} empty={!o.contactId && !typed}><ContactPicker value={o.contactId} placeholder="Add a contact" typed={typed} onType={isNew ? text => save({ contactId: null, typed: text }) : undefined}
        onChange={(contactId, c) => save({ contactId, ...(isNew ? { typed: undefined } : {}) }, { contactId, contactName: c?.name ?? null, contactEmail: c?.email ?? null, contactPhone: c?.phone ?? null, contactAssignedId: c?.assignedId ?? null })} /></DetailRow>
      <DetailRow label="Company" action={o.companyId && go('company', o.companyId)} empty={!o.companyName}><CompanyPicker value={o.companyId} name={o.companyName} onChange={(companyId, companyName) => save({ companyId }, { companyId, companyName })} later={isNew} /></DetailRow>
      <GroupRows id="deal" projectId={o.projectId} segmentId={o.segmentId} onChange={save} />
      <DetailField id="deal-close" label="Expected close" kind="date" value={o.expectedCloseAt} onSave={(day: string | null) => save({ expectedCloseAt: day ? new Date(`${day}T00:00`).getTime() : null })} />
      <DetailList key={custom.length} open={isNew} rows={[
        ...(o.status === 'lost' ? [{ id: 'deal-lost', label: 'Lost because', value: o.lostReason, placeholder: 'Add a reason', onSave: (lostReason: string | null) => save({ lostReason }) }] : []),
        ...custom.filter(r => !r.folder), { id: 'deal-source', label: 'Source', value: o.source, onSave: source => save({ source }) },
      ]} />
      <FieldFolders object="opportunity" rows={custom} open={isNew} />
      {!isNew && <p className="pt-1 text-xs text-muted-foreground">Added {inline(o.createdAt)}{o.closedAt ? `, closed ${inline(o.closedAt)}` : ''}<CameFrom id={o.id} /></p>}
    </section>
  )
}

function CameFrom({ id }: { id: string }) {
  const c = useCameFrom(id)
  return c && <>. Came from the automation <MayLink right="automations" to={`/workflows/${c.id}?tab=stats`} className="rounded-sm text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{c.name}</MayLink></>
}

function Related({ deal: o }: { deal: OpportunityView }) {
  const links = { opportunityId: o.id, contactId: o.contactId ?? undefined }, only = { opportunityId: o.id }
  return (
    <>
      <Section id="tasks" title="Tasks" count={useCount('tasks', only, { done: false })}><TaskList {...links} /></Section>
      <Section id="notes" title="Notes" count={useCount('notes', only)}><NoteList {...links} /></Section>
      <Section id="files" title="Files" count={useCount('files', only)}><FileList {...links} /></Section>
    </>
  )
}
