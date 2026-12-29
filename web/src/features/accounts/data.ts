import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Account, ResearchWaiting } from '@shared/accounts'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient as qc } from '@/lib/queries'

const LIST = ['accounts', 'list'], WAITING = ['accounts', 'waiting']
export const useAccounts = () => useQuery({ queryKey: LIST, queryFn: () => api.get<Account[]>('/accounts') })
const show = (accounts: Account[]) => { qc.setQueryData(LIST, accounts) }
export const signedInTo = ({ id, name, url }: Account, same: boolean) => (same ? api.post<Account[]>(`/accounts/${id}/in`) : api.post<Account[]>('/accounts', { id, name, url })).then(show)
export async function removeAccount(id: string) {
  qc.setQueryData<Account[]>(LIST, old => old?.filter(a => a.id !== id))
  try { show(await api.del<Account[]>(`/accounts/${id}`)); return true } catch (err) { putBack('accounts')(err); return false }
}

export const useResearchWaiting = (enabled: boolean) => useQuery({ queryKey: WAITING, enabled, queryFn: () => api.get<ResearchWaiting | null>('/accounts/waiting'), refetchInterval: q => (q.state.data?.why === 'going' ? 600_000 : false) }).data
export const useResume = () => useMutation({ mutationFn: () => api.post<{ people: number }>('/accounts/resume'), onMutate: () => { qc.setQueryData(WAITING, null) }, onSuccess: ({ people }) => { toast.success(`${plural(people, 'person goes', 'people go')} on`) }, onError: putBack('accounts') }).mutate
