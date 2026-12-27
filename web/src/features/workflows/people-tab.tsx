import { ChevronDown, CirclePause, CircleStop, Play, RotateCcw, Search, SkipForward, Tag, UserMinus, UserPlus, Users, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { DEFAULT_EMAIL, INTEREST_LABELS, INTERESTS, ONLY_INTERESTED, type Interest, type PersonAction, type PersonView } from '@shared/campaigns'
import type { ListSort } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { emailSteps } from '@shared/workflows'
import { useConfirm } from '@/components/app/confirm'
import { ContactAvatar } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { RecordTable, type RecordColumn } from '@/features/contacts/record-table'
import { SearchBox } from '@/features/contacts/search-box'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { showError } from '@/lib/api'
import { dateTime, phoneText, shortWhen } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useNames } from './data'
import { stepTitle, withEmails } from './describe'
import { find } from './graph'
import { InterestMenu, PersonState } from './parts'
import { ADDED, everyone, people, removePeople, updatePeople, usePeopleRows, type PeopleFilter } from './people-data'
import { PersonSheet } from './person-sheet'
import { retryRun } from './run-log'
import { PERSON_STATE } from './state'

type Row = PersonView & { name: string }
/** `quiet` ones live behind "More", and only when there is someone. */
const FILTERS: { value: string; label: string; quiet?: boolean }[] = [
  { value: '', label: 'Everyone' }, { value: 'waiting', label: 'Waiting' }, { value: 'active', label: 'In it now' }, { value: 'answered', label: 'Replied' }, { value: 'interested', label: 'Interested' }, { value: 'done', label: 'Finished' },
  ...(['paused', 'bounced', 'unsubscribed', 'stopped', 'failed'] as const).map(s => ({ value: s, label: PERSON_STATE[s], quiet: true })),
]
/** A label from the stats is a filter too, without a place of its own at the top. */
const filterOf = (value: string) => FILTERS.find(f => f.value === value) ?? (value === ONLY_INTERESTED ? { value, label: 'Labelled "Interested"', quiet: true } : INTERESTS.includes(value as Interest) ? { value, label: INTEREST_LABELS[value as Interest], quiet: true } : FILTERS[0])
/** What older links call them. */
const OLD: Record<string, string> = { waiting: 'active', active: 'active', completed: 'done', failed: 'failed', removed: 'stopped' }
const chip = (on: boolean) => cn('flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset', on && 'bg-accent font-medium text-foreground')
const Count = ({ n }: { n: number | undefined }) => (n === undefined ? null : <span className="font-normal text-muted-foreground tabular-nums">{n.toLocaleString()}</span>)

/** Everyone who is or was in it, and where they are. */
export function PeopleTab({ workflow, onAdd }: { workflow: WorkflowSummary; onAdd: () => void }) {
  const { id } = workflow, [params, setParams] = useSearchParams(), mobile = useIsMobile(), names = useNames()
  const shown = filterOf(params.get('show') ?? OLD[params.get('status') ?? ''] ?? ''), at = params.get('at') ?? undefined, search = params.get('q') ?? '', [by, dir] = params.get('sort')?.split(':') ?? []
  const sort: ListSort = by ? { by, dir: dir === 'desc' ? 'desc' : 'asc' } : ADDED
  const set = (patch: Record<string, string | null>, push = false) => setParams(old => { const p = new URLSearchParams(old); p.delete('status'); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: !push })
  const filter = useMemo<PeopleFilter>(() => ({ show: shown.value, at, search }), [shown.value, at, search])
  const { ids, total, rowAt, onRange, head, counts } = usePeopleRows(id, filter, sort)
  const [selected, setSelected] = useState<Set<string>>(new Set()), key = `${shown.value} ${at ?? ''} ${search}`
  // Not in an effect: those run again when this screen comes back after setting something up.
  const [ofKey, setOfKey] = useState(key)
  if (ofKey !== key) { setOfKey(key); setSelected(new Set()) }
  const select = (next: Set<string>) => setSelected(new Set([...next].filter(x => !x.startsWith('row-'))))
  const selectAll = () => void everyone(id, filter).then(all => setSelected(new Set(all.map(p => p.id))), showError)
  const emails = emailSteps(workflow.draft).length > 0, opens = emails && { ...DEFAULT_EMAIL, ...workflow.settings.email }.trackOpens, boxes = !!workflow.settings.sending, runs = workflow.status === 'published'
  const columns = useMemo((): RecordColumn<Row>[] => {
    const name: RecordColumn<Row> = { id: 'name', label: 'Name', width: mobile ? 300 : 230, cell: p => (
      <span className="flex min-w-0 items-center gap-2.5"><ContactAvatar name={p.name} className={mobile ? 'size-9' : 'size-7'} /><span className="min-w-0 flex-1 leading-tight"><a href={`?tab=people&person=${p.id}`} data-open tabIndex={-1} className="block truncate font-medium">{p.name}</a><span className="block truncate text-xs text-muted-foreground">{mobile ? p.where : p.contact.companyName ?? p.contact.email ?? phoneText(p.contact.phone ?? '')}</span></span></span>
    ) }
    if (mobile) return [name]
    return [
      name,
      { id: 'status', label: 'Where they are', width: 280, cell: p => <PersonState person={p} /> },
      { id: 'nextAt', label: 'Next', width: 100, cell: p => (runs && p.nextAt && !p.where.startsWith('Waits for') && (p.status === 'waiting' || p.status === 'active') ? <span className="text-muted-foreground" title={dateTime(p.nextAt)}>{p.nextAt < Date.now() + 60_000 ? 'Up next' : shortWhen(p.nextAt)}</span> : null) },
      ...(emails ? [{ id: 'opens', label: 'Opened', width: 80, right: true, descFirst: true, cell: (p: Row) => <span className={cn(!p.opens && 'text-muted-foreground')}>{opens || p.opens ? p.opens : '–'}</span> }] : []),
      { id: 'interest', label: 'Reply', width: 140, cell: p => (p.interest || p.lastAnswerAt ? <InterestMenu value={p.interest} name={p.name} onChange={interest => void updatePeople(id, [p.id], { interest })} /> : null) },
      ...(boxes ? [{ id: 'mailbox', label: 'Mailbox', width: 170, cell: (p: Row) => p.mailboxEmail?.includes('@') && <span className="text-muted-foreground" title={p.mailboxEmail}>{p.mailboxEmail}</span> }] : []),
    ]
  }, [mobile, id, emails, opens, boxes, runs])
  const place = `${id} ${key}`, step = at ? find(workflow.draft, at)?.step : null
  const tabs = FILTERS.filter(f => !f.quiet && (!f.value || f.value === shown.value || !counts || counts[f.value])), quiet = FILTERS.filter(f => f.quiet && counts?.[f.value]), more = shown.quiet
  const everybody = counts?.all ?? workflow.people.total, person = params.get('person'), nobody = !everybody && !shown.value && !search && !at
  return (
    <div className="relative flex h-full flex-col">
      <div className={cn('@container shrink-0 border-b', nobody && 'hidden')}>
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <div role="group" aria-label="Which people" className="-ml-2 flex min-w-0 grow basis-full gap-0.5 overflow-x-auto [scrollbar-width:none] @4xl:shrink @4xl:basis-0">
            {tabs.map(f => <button key={f.value} type="button" aria-pressed={f.value === shown.value} onClick={() => set({ show: f.value })} className={chip(f.value === shown.value)}>{f.label}<Count n={f.value ? counts?.[f.value] : counts && everybody} /></button>)}
            {(quiet.length > 0 || more) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><button type="button" className={chip(!!more)}>{more ? shown.label : 'More'}<ChevronDown className="size-3" /></button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">{quiet.map(f => <DropdownMenuItem key={f.value} onSelect={() => set({ show: f.value })}>{f.label}<span className="ml-auto text-muted-foreground tabular-nums">{counts?.[f.value]?.toLocaleString()}</span></DropdownMenuItem>)}{more && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => set({ show: null })}>Everyone</DropdownMenuItem></>}</DropdownMenuContent>
              </DropdownMenu>
            )}
            {at && <button type="button" onClick={() => set({ at: null })} className="ml-1 flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"><span className="max-w-52 truncate">{step ? `At "${stepTitle(step, workflow.draft, withEmails(names, workflow.draft))}"` : 'At a deleted step'}</span><X className="size-3 text-muted-foreground" aria-label="Show every step" /></button>}
          </div>
          <div className="flex min-w-0 grow items-center gap-2 @4xl:grow-0 [&_[data-slot=input-group]]:sm:w-52 @4xl:[&_[data-slot=input-group]]:sm:w-44"><SearchBox value={search} onChange={q => set({ q })} placeholder="Search people" /><Button variant="outline" size="sm" className="ml-auto" onClick={onAdd}><UserPlus />Add people</Button></div>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {head.isError && !head.data ? <div className="grid h-full place-items-center"><EmptyState icon={Users} title="The people did not load" description={head.error.message}><Button variant="outline" onClick={() => void head.refetch()}>Try again</Button></EmptyState></div> : (
          <RecordTable<Row> place={place} name="automation_people" columns={columns} ids={ids} rowAt={rowAt} onRange={onRange} sort={sort} onSort={s => set({ sort: s.by === ADDED.by && s.dir === ADDED.dir ? null : `${s.by}:${s.dir}` })} rowHeight={mobile ? 60 : 48} loading={head.isPending} selected={selected} onSelect={select} onOpen={p => { if (!p.startsWith('row-')) set({ person: p }, true) }} openId={person}
            empty={search || shown.value || at ? <EmptyState icon={Search} title={search ? `Nobody matches "${search}"` : 'Nobody here right now'} description={search ? 'Try part of a name, an email or a company.' : undefined}><Button variant="outline" onClick={() => set({ show: null, q: null, at: null })}>Show everyone</Button></EmptyState>
              : <EmptyState icon={Users} title="Nobody is in it yet" description={workflow.draft.triggers.length ? 'People show up here as soon as something starts it. You can also add them yourself.' : 'Drop in a file from your lead tool, or pick people from your contacts.'}><Button variant="outline" onClick={onAdd}><UserPlus />Add people</Button></EmptyState>} />
        )}
      </div>
      {selected.size > 0 && <Bulk id={id} ids={selected} total={total} failed={shown.value === 'failed'} filter={filter} onAll={selectAll} onClear={() => setSelected(new Set())} />}
      <PersonSheet workflow={workflow} personId={person} row={ids.includes(person ?? '') ? rowAt(ids.indexOf(person!)) : undefined} onClose={() => set({ person: null })} />
    </div>
  )
}

/** What you can do to everyone who is ticked. Floats over the bottom of the list. */
function Bulk({ id, ids, total, failed, filter, onAll, onClear }: { id: string; ids: Set<string>; total: number; failed: boolean; filter: PeopleFilter; onAll: () => void; onClear: () => void }) {
  const confirm = useConfirm(), list = [...ids]
  const change = async (action: PersonAction, done: string) => {
    const n = await updatePeople(id, list, { action })
    if (n == null) return
    onClear()
    toast(n ? `${people(n)} ${done}` : 'Nothing to change for them', n && action === 'pause' ? { action: { label: 'Undo', onClick: () => void updatePeople(id, list, { action: 'resume' }) } } : {})
  }
  const again = async () => { const all = (await everyone(id, filter).catch(err => { showError(err); return [] })).filter(p => ids.has(p.id) && p.runId); onClear(); await Promise.all(all.map(p => retryRun(p.runId!))); if (all.length) toast(`Trying again for ${people(all.length)}`) }
  const label = async (interest: Interest | null) => { const n = await updatePeople(id, list, { interest }); if (n != null) { onClear(); if (interest) toast(`${people(list.length)} labelled "${INTEREST_LABELS[interest]}"`) } }
  const remove = async () => {
    if (!await confirm({ title: `Take ${people(list.length)} out?`, description: 'They get nothing more from this automation and leave its list. Their contacts, conversations and what they got so far stay.', action: 'Take out', destructive: true })) return
    const n = await removePeople(id, list)
    if (n != null) { onClear(); toast(`${people(n)} taken out`) }
  }
  return (
    <>
      {/* Toasts sit above the bar instead of on top of its buttons. */}
      <style>{'[data-sonner-toaster] { --offset-bottom: 5rem !important; --mobile-offset-bottom: 5rem !important }'}</style>
      <div role="toolbar" aria-label="Actions for the selected people" className="absolute inset-x-3 bottom-14 z-30 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-0.5 overflow-x-auto rounded-xl border bg-popover p-1.5 shadow-lg [scrollbar-width:none] [&>*]:shrink-0">
        <Button variant="ghost" size="icon-sm" aria-label="Clear selection" title="Clear selection" onClick={onClear}><X /></Button>
        <span className="pr-2 font-medium tabular-nums">{list.length.toLocaleString()} selected</span>
        {list.length < total && <Button variant="ghost" size="sm" className="text-brand" onClick={onAll}>Select all {total.toLocaleString()}</Button>}
        <span className="mx-1 h-5 w-px bg-border" />
        {failed ? <><Button variant="ghost" size="sm" onClick={() => void again()}><RotateCcw />Try again</Button><Button variant="ghost" size="sm" onClick={() => void change('skip', 'carry on with the next step')}><SkipForward />Skip this step</Button></>
          : <><Button variant="ghost" size="sm" onClick={() => void change('pause', 'paused')}><CirclePause />Pause</Button><Button variant="ghost" size="sm" onClick={() => void change('resume', 'carry on')}><Play />Carry on</Button></>}
        <Button variant="ghost" size="sm" onClick={() => void change('stop', 'stopped')}><CircleStop />Stop</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="sm"><Tag />Label</Button></DropdownMenuTrigger>
          <DropdownMenuContent>{INTERESTS.map(i => <DropdownMenuItem key={i} onSelect={() => void label(i)}>{INTEREST_LABELS[i]}</DropdownMenuItem>)}<DropdownMenuSeparator /><DropdownMenuItem onSelect={() => void label(null)}>No label</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => void remove()}><UserMinus />Take out</Button>
      </div>
    </>
  )
}
