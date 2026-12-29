import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ConversationView } from '@shared/types'
import { usePeople } from '@/components/app/person'
import { useWhoseHere } from '@/features/records/assign'
import { api, qs, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useMe } from '@/lib/queries'
import { notice } from './data'

export const VIEWS = [
  { value: 'unread', label: 'Unread', empty: 'All read', hint: 'New texts, emails and calls land here.' },
  { value: 'all', label: 'All', empty: 'No conversations yet', hint: 'Write to anyone to start the first one.' },
  { value: 'starred', label: 'Starred', empty: 'Nothing starred', hint: 'Star a conversation to keep it at hand.' },
  { value: 'needs_reply', label: 'To reply', empty: 'Nobody is waiting on you', hint: 'People whose last message you have not answered show here.' },
] as const
export type View = (typeof VIEWS)[number]['value']
export type ListQuery = { view: View; channel?: string; number?: string; mailbox?: string; search?: string; who?: string; tag?: string; follower?: string; mention?: string; direction?: string; outbound?: string; call?: string; limit: number }

export const useConversations = (q: ListQuery) => useQuery({ queryKey: ['conversations', 'list', q], queryFn: () => api.get<ConversationView[]>(`/conversations${qs(q)}`), placeholderData: prev => prev })
export const useCounts = (who?: string) => useQuery({ queryKey: ['conversations', 'counts', who], queryFn: () => api.get<Record<View, number> & { mail: boolean }>(`/conversations/counts${qs({ who })}`), placeholderData: prev => prev })
/** Whose conversations are shown. Whoever only sees their own has nothing to choose, and also gets the ones they follow. */
export const useInboxOf = () => useWhoseHere('conversations', 'both')

export type ConversationPatch = Partial<Pick<ConversationView, 'status' | 'starred' | 'snoozedUntil' | 'unread'>>
/** Shows the change at once. The server's update follows and settles which lists it belongs to. */
export function usePatchConversation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ConversationPatch }) => api.patch(`/conversations/${id}`, patch),
    onMutate: ({ id, patch }) => {
      const edit = (c: ConversationView) => (c.id === id ? { ...c, ...patch } : c)
      qc.setQueriesData<ConversationView | ConversationView[]>({ queryKey: ['conversations'] }, data => (Array.isArray(data) ? data.map(edit) : data?.id === id ? edit(data) : data))
    },
    onError: err => { showError(err); void qc.invalidateQueries({ queryKey: ['conversations'] }) },
  }).mutate
}

type Assigned = { undoId: string | null; gone: boolean }
/** Gives conversations, which is their contacts, to a teammate, to yourself or to nobody. On screen at once, with Undo. `onGone`: you do not see it any more. */
export function useGive(onGone?: (ids: string[]) => void) {
  const qc = useQueryClient(), me = useMe(), { callIt } = usePeople()
  const { mutate } = useMutation({
    mutationFn: ({ some, to }: { some: ConversationView[]; to: string | null }) => api.post<Assigned>('/assign', {
      what: 'conversations', ids: some.map(c => c.id), to: to ? { kind: 'member', id: to } : { kind: 'nobody' }, also: true,
      // Taking what nobody has. If a teammate was quicker, it stays theirs.
      ...(to === me!.id && some.every(c => !c.contact.assignedId) && { onlyFree: true }),
    }),
    onMutate: ({ some, to }) => {
      const ids = new Set(some.map(c => c.id)), edit = (c: ConversationView) => (ids.has(c.id) ? { ...c, contact: { ...c.contact, assignedId: to } } : c)
      qc.setQueriesData<ConversationView | ConversationView[]>({ queryKey: ['conversations'] }, data => (Array.isArray(data) ? data.map(edit) : data && 'contact' in data ? edit(data) : data))
    },
    onSuccess: ({ undoId, gone }, { some, to }) => {
      const [{ contact }] = some, what = some.length > 1 ? `${plural(some.length, 'conversation')} are` : `${contact.name} is`, whose = to === me!.id ? 'yours' : to ? `${callIt(to)}'s` : 'unassigned'
      notice(`${what} ${whose} now.${gone ? ` You do not see ${some.length > 1 ? 'all of them' : contact.firstName || contact.name} any more.` : ''}`, undoId ? { action: { label: 'Undo', onClick: () => void api.post(`/assign/${undoId}/undo`).catch(showError) } } : undefined)
      if (gone) onGone?.(some.map(c => c.id))
    },
    onError: err => { showError(err); void qc.invalidateQueries({ queryKey: ['conversations'] }) },
  })
  return (some: ConversationView[], to: string | null) => { if (some.length) mutate({ some, to }) }
}
