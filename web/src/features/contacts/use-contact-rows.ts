import { keepPreviousData, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import type { CompanyView, ConditionGroup, ContactView, ListSort } from '@shared/types'
import { api } from '@/lib/api'

const PAGE = 50, NONE: string[] = []
/** `cold`: how many cold leads match too but were left out. */
type Result<T> = { total: number; ids: string[]; rows: T[]; cold: number }
const together = <T,>(pages: UseQueryResult<T[]>[]) => pages.flatMap(p => p.data ?? [])

function useRows<T extends { id: string }>(topic: 'contacts' | 'companies', { sort, ...q }: { sort: ListSort }) {
  const query = { ...q, sort: sort.by, dir: sort.dir, limit: PAGE }
  const [range, setRange] = useState({ first: 0, last: 0 })
  const onRange = useCallback((first: number, last: number) => setRange({ first, last }), [])
  const head = useQuery({ queryKey: [topic, 'list', query, 0], queryFn: () => api.post<Result<T>>(`/${topic}/query`, query), placeholderData: keepPreviousData })
  const total = head.data?.total ?? 0
  const pages = []
  for (let p = Math.max(1, Math.floor(range.first / PAGE)); p * PAGE < Math.min(range.last, total); p++) pages.push(p)
  const more = useQueries({ queries: pages.map(p => ({ queryKey: [topic, 'list', query, p], queryFn: () => api.post<Result<T>>(`/${topic}/query`, { ...query, offset: p * PAGE }).then(r => r.rows), placeholderData: keepPreviousData })), combine: together<T> })
  const ids = head.data?.ids ?? NONE
  const byId = useMemo(() => new Map([...(head.data?.rows ?? []), ...more].map(c => [c.id, c])), [head.data, more])
  const rowAt = useCallback((i: number) => byId.get(ids[i]), [byId, ids])
  return { ids, total, rowAt, onRange, head }
}
export const useContactRows = (q: { search?: string; filters?: ConditionGroup; sort: ListSort; companyId?: string; cold?: 'only'; who?: string }) => useRows<ContactView>('contacts', q)
export const useCompanyRows = (q: { search?: string; sort: ListSort; cold?: boolean; who?: string }) => useRows<CompanyView>('companies', q)
