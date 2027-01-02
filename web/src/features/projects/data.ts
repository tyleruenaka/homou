import { toast } from 'sonner'
import type { ProjectView, SegmentView } from '@shared/types'
import { api, showError } from '@/lib/api'
import { useEffect, useRef } from 'react'
import { putBack, queryClient, useActiveProject } from '@/lib/queries'

type Kinds = { projects: ProjectView; segments: SegmentView }
export type Kind = keyof Kinds
const show = <K extends Kind>(kind: K, change: (all: Kinds[K][]) => Kinds[K][]) => queryClient.setQueryData<Kinds[K][]>([kind], all => all && change(all))

export function useFreshProject() {
  const { chosen, ready } = useActiveProject(), was = useRef<string | null>(undefined)
  useEffect(() => {
    if (!ready || was.current === chosen) return
    const first = was.current === undefined
    was.current = chosen
    if (first) return
    queryClient.removeQueries({ type: 'inactive' })
    void queryClient.invalidateQueries()
  }, [chosen, ready])
}
export async function makeGroup<K extends Kind>(kind: K, input: { name: string; projectId?: string | null }) {
  const made = await api.post<Kinds[K]>(`/${kind}`, input)
  queryClient.setQueryData<Kinds[K][]>([kind], all => [...(all ?? []).filter(x => x.id !== made.id), made])
  return made
}
export function patchGroup<K extends Kind>(kind: K, id: string, patch: Partial<Kinds[K]>, shown: Partial<Kinds[K]> = {}) {
  show(kind, all => all.map(x => (x.id === id ? { ...x, ...patch, ...shown } : x)))
  return api.patch(`/${kind}/${id}`, patch).then(() => true, err => { putBack(kind)(err); return false })
}
export async function deleteGroup(kind: Kind, { id, name }: { id: string; name: string }, leave: () => void) {
  show(kind, all => all.filter(x => x.id !== id))
  try { await api.del(`/${kind}/${id}`) } catch (err) { return putBack(kind)(err) }
  leave()
  toast(`Deleted "${name}"`, { description: 'The contacts, companies and opportunities in it are still here.', duration: 10_000, action: { label: 'Undo', onClick: () => void api.post(`/${kind}/${id}/back`, {}).catch(showError) } })
}
export async function archiveProject({ id, name }: { id: string; name: string }) {
  if (await patchGroup('projects', id, { status: 'archived' })) toast(`Archived "${name}"`, { description: 'You find it under Settings, Projects, and can bring it back at any time.', action: { label: 'Undo', onClick: () => void patchGroup('projects', id, { status: 'active' }) } })
}
