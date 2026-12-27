import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { Building2, Ellipsis, KanbanSquare, Trash2, Undo2, UserRound } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { toast } from 'sonner'
import { FIRST_ID } from '@shared/team'
import { DELETED_DAYS, type DeletedItem, type DeletedList } from '@shared/views'
import { useConfirm } from '@/components/app/confirm'
import { PersonAvatar, useAssignees, usePeople } from '@/components/app/person'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Group } from '@/features/settings/group'
import { api, qs, showError } from '@/lib/api'
import { useMe } from '@/lib/queries'
import { dayLabel, plural } from '@/lib/format'
import { bringBack } from './data'

const KINDS = { contact: ['Contact', UserRound], company: ['Company', Building2], opportunity: ['Opportunity', KanbanSquare] } as const
const DAY = 86_400_000, PAGE = 50
/** Who deleted it, and whose it was. */
const by = ({ actor, byName }: DeletedItem, person: string) => (actor === 'me' ? `by ${byName ?? person}` : actor === 'agent' ? (byName ? `by the agent "${byName}"` : 'by Ask AI') : actor === 'workflow' || actor === 'campaign' ? `by the automation${byName ? ` "${byName}"` : ''}` : 'by the CRM')
const left = (at: number) => { const days = Math.max(0, Math.ceil((at + DELETED_DAYS * DAY - Date.now()) / DAY)); return days > 1 ? `Gone for good in ${days} days` : 'Gone for good within a day' }

/** What was deleted and can still come back. */
export function Deleted() {
  const confirm = useConfirm(), me = useMe(), admin = me?.role !== 'member'
  const [search, setSearch] = useState(''), asked = useDeferredValue(search.trim()), [picked, setPicked] = useState<ReadonlySet<string>>(new Set()), [busy, setBusy] = useState(false)
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['trash', asked], queryFn: ({ pageParam }) => api.get<DeletedList>(`/trash${qs({ search: asked, limit: PAGE, offset: pageParam || null })}`), enabled: !me || me.rights.delete,
    initialPageParam: 0, getNextPageParam: (last, pages) => { const shown = pages.reduce((n, p) => n + p.rows.length, 0); return shown < last.total ? shown : undefined }, placeholderData: keepPreviousData,
  })
  if (me && !me.rights.delete) return null
  const rows = data?.pages.flatMap(p => p.rows) ?? [], ids = data?.pages[0].ids ?? [], total = data?.pages[0].total ?? 0
  // Whoever is back or gone is not picked any more.
  const chosen = ids.filter(id => picked.has(id)), all = total > 0 && chosen.length === total
  const pick = (id: string, on: boolean) => setPicked(old => { const next = new Set(old); if (on) next.add(id); else next.delete(id); return next })
  const back = async (which: string[], name?: string) => { setBusy(true); if (await bringBack(which, name ? `${name} is back` : plural(which.length, 'record is', 'records are') + ' back') && which.length > 1) setPicked(new Set()); setBusy(false) }
  const erase = async (which: string[], name?: string) => {
    const what = name ?? plural(which.length, 'record')
    if (!(await confirm({ title: `Delete ${what} for good?`, description: `Messages, notes, files and everything else that belongs to ${which.length === 1 ? 'it' : 'them'} is gone too, and nothing brings that back. Only that somebody asked you not to write or call is kept, with their address and number.`, action: 'Delete for good', destructive: true }))) return
    setBusy(true)
    try { await api.post('/trash/erase', { ids: which }); toast(`${what} deleted for good`); setPicked(new Set()) } catch (err) { showError(err) }
    setBusy(false)
  }
  return (
    <Group id="deleted" title="Deleted" description={`Contacts, companies and opportunities you delete stay here for ${DELETED_DAYS} days, with everything that belongs to them. If somebody writes, calls or books in that time, they come back by themselves.`}>
      {!data ? <Skeleton className="h-24" /> : !total && !asked ? <p className="rounded-lg border px-4 py-3 text-muted-foreground">Nothing was deleted in the last {DELETED_DAYS} days.</p> : (
        <div className="space-y-3">
          <div className="flex min-h-8 flex-wrap items-center gap-2">
            {chosen.length > 0 ? (
              <>
                <span className="mr-1 font-medium tabular-nums">{chosen.length.toLocaleString()} selected</span>
                <Button size="sm" disabled={busy} onClick={() => void back(chosen)}>{busy ? <Spinner /> : <Undo2 />}Bring back</Button>
                {admin && <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void erase(chosen)}><Trash2 />Delete for good</Button>}
                <Button size="sm" variant="ghost" className="text-muted-foreground max-sm:hidden" onClick={() => setPicked(new Set())}>Clear</Button>
              </>
            ) : <SearchInput value={search} onChange={setSearch} placeholder="Search what you deleted" />}
          </div>
          {!total ? <p className="rounded-lg border px-4 py-3 text-muted-foreground">Nothing deleted matches "{asked}".</p> : (
            <div className="overflow-hidden rounded-lg border">
              <label className="flex items-center gap-3 border-b bg-muted/40 px-4 py-2 text-[13px] text-muted-foreground"><Checkbox checked={all || (chosen.length > 0 && 'indeterminate')} onCheckedChange={on => setPicked(new Set(on === true ? ids : []))} aria-label={`Select all ${total.toLocaleString()}`} />{total === 1 ? '1 record' : `All ${total.toLocaleString()}`}</label>
              <ul className="max-h-[28rem] divide-y overflow-y-auto">
                {rows.map(r => <Row key={r.id} row={r} picked={picked.has(r.id)} busy={busy} onPick={on => pick(r.id, on)} onBack={() => void back([r.id], r.name)} onErase={admin ? () => void erase([r.id], r.name) : undefined} />)}
                {hasNextPage && <li className="p-1"><Button variant="ghost" size="sm" className="w-full text-muted-foreground" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage && <Spinner />}Show more</Button></li>}
              </ul>
            </div>
          )}
        </div>
      )}
    </Group>
  )
}

function Row({ row: r, picked, busy, onPick, onBack, onErase }: { row: DeletedItem; picked: boolean; busy: boolean; onPick: (on: boolean) => void; onBack: () => void; /** Only for admins. */ onErase?: () => void }) {
  const [kind, Icon] = KINDS[r.kind], { team, callIt } = usePeople(), { by: whose } = useAssignees(), who = callIt(r.memberId ?? FIRST_ID)
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <Checkbox checked={picked} onCheckedChange={on => onPick(on === true)} aria-label={`Select ${r.name}`} />
      <Icon className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate"><span className="font-medium">{r.name}</span>{r.detail && <span className="text-muted-foreground"> · {r.detail}</span>}</p>
        <p className="text-[13px] text-muted-foreground sm:truncate" title={new Date(r.deletedAt).toLocaleString()}>{kind}, deleted {dayLabel(r.deletedAt).replace(/^(To|Ye)/, start => start.toLowerCase())} {by(r, !team.length || who === 'You' ? 'you' : who)}</p>
        <p className="text-[13px] text-muted-foreground tabular-nums sm:hidden">{left(r.deletedAt)}</p>
      </div>
      {whose(r.assignedId) && <PersonAvatar id={r.assignedId} alone />}
      <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums max-sm:hidden">{left(r.deletedAt)}</span>
      <Button variant="outline" size="sm" disabled={busy} onClick={onBack} aria-label={`Bring back ${r.name}`}>Bring back</Button>
      {onErase && <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="-mr-2 -ml-1" aria-label={`More for ${r.name}`}><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuItem variant="destructive" onSelect={onErase}><Trash2 />Delete for good</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>}
    </li>
  )
}
