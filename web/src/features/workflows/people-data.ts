import { keepPreviousData, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import type { EmailPreview, Interest, PeopleImport, PeopleInput, PeopleList, PeopleQuery, PersonAction, PersonRow, PersonView } from '@shared/campaigns'
import type { FieldDef } from '@shared/fields'
import type { ConversationView, ListSort } from '@shared/types'
import { api, qs, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient as qc } from '@/lib/queries'
import { VAR } from './email-text'

export const people = (n: number) => plural(n, 'person', 'people')

/** The label on someone's answer, changed from their conversation or anywhere else. `personId` is their row in the automation. */
export async function labelAnswer({ workflowId, personId }: { workflowId: string; personId: string }, interest: Interest | null) {
  const edit = (c: ConversationView) => (c.campaign?.personId === personId ? { ...c, campaign: { ...c.campaign, interest } } : c)
  qc.setQueriesData<ConversationView | ConversationView[]>({ queryKey: ['conversations'] }, data => (Array.isArray(data) ? data.map(edit) : data?.contact ? edit(data) : data))
  if (await updatePeople(workflowId, [personId], { interest }) == null) void qc.invalidateQueries({ queryKey: ['conversations'] })
}

// ---- The list ----

const PAGE = 50
export type PeopleFilter = Pick<PeopleQuery, 'show' | 'at' | 'search'>
export const getPeople = (id: string, { ids, ...q }: PeopleQuery) => api.get<PeopleList>(`/workflows/${id}/people${qs({ ...q, ids: ids?.join(',') })}`)
/** The order they were added in, which is the order of the file they came from. */
export const ADDED: ListSort = { by: 'createdAt', dir: 'asc' }
/** The person at a place in the list, for looking at an email as they get it. */
export const usePersonAt = (id: string, at: number, enabled: boolean) => useQuery({ queryKey: ['workflows', 'people', id, 'at', at], queryFn: () => getPeople(id, { limit: 1, offset: at, sort: ADDED.by, dir: ADDED.dir }), placeholderData: keepPreviousData, enabled })
export const useFirstPeople = (id: string, enabled = true) => useQuery({ queryKey: ['workflows', 'people', id, 'first'], queryFn: () => getPeople(id, { limit: 100, sort: ADDED.by, dir: ADDED.dir }), placeholderData: keepPreviousData, enabled })
/** Merge tags for the extra columns people came with, read from the first ones on the list. */
export function useOwnFields(id: string): FieldDef[] {
  const { data } = useFirstPeople(id)
  return useMemo(() => [...new Set(data?.rows.flatMap(p => Object.keys(p.vars)))].sort().map(k => ({ path: `${VAR}${k}`, label: k.replaceAll('_', ' ').replace(/^./, x => x.toUpperCase()), kind: 'text' as const })), [data])
}
const together = (pages: UseQueryResult<PersonView[]>[]) => pages.map(p => p.data)
export function usePeopleRows(id: string, filter: PeopleFilter, sort: ListSort) {
  const query = { ...filter, sort: sort.by, dir: sort.dir, limit: PAGE }
  const [range, setRange] = useState({ first: 0, last: 0 })
  const onRange = useCallback((first: number, last: number) => setRange({ first, last }), [])
  const head = useQuery({ queryKey: ['workflows', 'people', id, query, 0], queryFn: () => getPeople(id, query), placeholderData: keepPreviousData })
  const total = head.data?.total ?? 0
  const pages: number[] = []
  for (let n = Math.max(1, Math.floor(range.first / PAGE)); n * PAGE < Math.min(range.last, total); n++) pages.push(n)
  const more = useQueries({ queries: pages.map(n => ({ queryKey: ['workflows', 'people', id, query, n], queryFn: () => getPeople(id, { ...query, offset: n * PAGE }).then(r => r.rows), placeholderData: keepPreviousData })), combine: together })
  const loaded = useMemo(() => {
    const rows: (PersonView | undefined)[] = [...(head.data?.rows ?? [])]
    pages.forEach((n, i) => more[i]?.forEach((row, at) => { rows[n * PAGE + at] = row }))
    return rows
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head.data, more, pages.join()])
  const ids = useMemo(() => Array.from({ length: total }, (_, i) => loaded[i]?.id ?? `row-${i}`), [loaded, total])
  const rowAt = useCallback((i: number) => { const row = loaded[i]; return row && { ...row, name: row.contact.name } }, [loaded])
  return { ids, total, rowAt, onRange, head, counts: head.data?.counts }
}
/** Everyone a filter finds, for doing something to all of them. */
export async function everyone(id: string, filter: PeopleFilter) {
  const out: PersonView[] = []
  for (;;) {
    const { total, rows } = await getPeople(id, { ...filter, limit: 500, offset: out.length })
    out.push(...rows)
    if (!rows.length || out.length >= total) return out
  }
}

// ---- Changing them ----

const edit = (id: string, change: (p: PersonView) => PersonView) => {
  qc.setQueriesData<PeopleList | PersonView[]>({ queryKey: ['workflows', 'people', id] }, data => (Array.isArray(data) ? data.map(change) : data?.rows ? { ...data, rows: data.rows.map(change) } : data))
  qc.setQueriesData<PersonView | null>({ queryKey: ['workflows', 'person', id] }, p => p && change(p))
}
/** The label and a pause are on screen at once. Where somebody carries on, only the server knows. Null when it was refused. */
export async function updatePeople(id: string, ids: string[], patch: { action?: PersonAction; interest?: Interest | null }): Promise<number | null> {
  const set = new Set(ids)
  edit(id, p => (set.has(p.id) ? { ...p, ...('interest' in patch && { interest: patch.interest ?? null }), ...(patch.action === 'pause' && { status: 'paused' as const, nextAt: null }) } : p))
  try { return (await api.post<{ changed: number }>(`/workflows/${id}/people/update`, { ids, ...patch })).changed } catch (err) { putBack('workflows')(err); return null }
}
export async function removePeople(id: string, ids: string[]): Promise<number | null> {
  try { return (await api.post<{ removed: number }>(`/workflows/${id}/people/remove`, { ids })).removed } catch (err) { showError(err); return null }
}
export type Unsure = NonNullable<PeopleImport['ask']>
type Asking = { /** How many are through. */ onDone?: (n: number) => void; /** What to do with addresses nobody could check. Null: leave it. */ onAsk: (who: Unsure) => Promise<'add' | 'leave_out' | null> }
/** What the file itself says about its addresses. */
export const unsureIn = (rows: PersonRow[]): Unsure => (['catch_all', 'unknown'] as const).map(status => ({ status, count: rows.filter(r => r.emailStatus === status).length })).filter(x => x.count)
export async function addPeople(id: string, { rows, contactIds, ...rest }: PeopleInput, { onDone, onAsk }: Asking): Promise<PeopleImport | null> {
  const all: unknown[] = rows ?? contactIds ?? [], some = rest.start?.size || (rest.to && rest.to.kind !== 'nobody') ? Math.max(1, all.length) : rows ? 1000 : 10_000, out: PeopleImport = { added: 0, skipped: [], contactIds: [], spread: false }, why = new Map<string, number>()
  let { unsure } = rest
  const ask = async (who: Unsure) => { const answer = await onAsk(who); if (answer) unsure = answer; return !!answer }
  const known = unsureIn(rows ?? [])
  if (!unsure && known.length && !await ask(known)) return null
  for (let at = 0; at < all.length; at += some) {
    const part = all.slice(at, at + some), send = () => api.post<PeopleImport>(`/workflows/${id}/people`, { ...rest, unsure, ...(rows ? { rows: part } : { contactIds: part }) })
    let r = await send()
    if (r.ask) { if (!await ask(r.ask)) return at ? out : null; r = await send() }
    out.added += r.added
    out.back = (out.back ?? 0) + (r.back ?? 0)
    out.spread ||= r.spread
    out.contactIds.push(...r.contactIds)
    for (const s of r.skipped) why.set(s.reason, (why.get(s.reason) ?? 0) + s.count)
    onDone?.(Math.min(at + some, all.length))
  }
  return { ...out, skipped: [...why].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) }
}
export const previewEmail = (id: string, ask: { stepId: string; wordingId: string; personId?: string }) => api.post<EmailPreview>(`/workflows/${id}/preview`, ask)
