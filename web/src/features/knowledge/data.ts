import { useQuery } from '@tanstack/react-query'
import { FileText, Globe, StickyNote } from 'lucide-react'
import type { ComponentType } from 'react'
import type { AgentView, GithubStatus, KnowledgeHit, KnowledgeView } from '@shared/ai'
import type { Knowledge, KnowledgeConfig } from '@shared/types'
import { byName } from '@shared/words'
import { GithubLogo } from '@/components/app/brand-logo'
import { useConfirm } from '@/components/app/confirm'
import { useAgents } from '@/features/ai/data'
import { sendsAlone } from '@/features/ai/agent-text'
import { optimistic } from '@/features/tasks/optimistic'
import { api, qs } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { KNOWLEDGE, queryClient, useKnowledgeList } from '@/lib/queries'

const store = optimistic<KnowledgeView>('knowledge')
export const { patch: patchSource, remove: removeSource } = store
/** Everything there is to know. `mine` is what only this agent, or a few agents, use. */
export function useKnowledge(agentId?: string) {
  const query = useKnowledgeList(), rows = store.useRows(query.data)
  return { ...query, all: rows, company: rows?.filter(k => !k.agentIds), mine: rows?.filter(k => k.agentIds?.includes(agentId ?? '')) }
}
export type NewSource = { kind: Knowledge['kind']; title?: string; body?: string; config?: KnowledgeConfig; agentIds: string[] | null }
export async function addSource(input: NewSource) {
  const made = await api.post<KnowledgeView>('/knowledge', input)
  queryClient.setQueryData<KnowledgeView[]>(KNOWLEDGE, old => old && [...old.filter(k => k.id !== made.id), made].toSorted((a, b) => byName(a.title, b.title)))
  return made
}
export const useSearch = (q: string, agentId?: string) => useQuery({ queryKey: ['knowledge', 'search', q, agentId ?? null], queryFn: () => api.get<KnowledgeHit[]>(`/knowledge/search${qs({ q, agentId, company: agentId ? undefined : 1 })}`), enabled: !!q, placeholderData: prev => prev })
export const usePages = (id: string, enabled: boolean) => useQuery({ queryKey: ['knowledge', 'pages', id], queryFn: () => api.get<{ path: string; title: string; size: number }[]>(`/knowledge/${id}/pages`), enabled })
export const usePage = (id: string, path: string | null) => useQuery({ queryKey: ['knowledge', 'page', id, path], queryFn: () => api.get<{ path: string; title: string; text: string }>(`/knowledge/${id}/page${qs({ path })}`), enabled: path !== null })

// ---- GitHub ----

export type Repo = { name: string; private: boolean; description: string | null; updatedAt: number }
const GITHUB = ['connections', 'github']
export const useGithub = () => useQuery({ queryKey: GITHUB, queryFn: () => api.get<GithubStatus>('/knowledge/github') })
export const setGithub = (s: GithubStatus) => queryClient.setQueryData(GITHUB, s)
export const useRepos = (enabled: boolean) => useQuery({ queryKey: ['github', 'repos'], queryFn: () => api.get<Repo[]>('/knowledge/github/repos'), enabled, staleTime: 60_000 })
export const useFolders = (repo: string | null) => useQuery({ queryKey: ['github', 'folders', repo], queryFn: () => api.get<string[]>(`/knowledge/github/folders${qs({ repo })}`), enabled: !!repo, staleTime: 60_000 })

// ---- In words ----

export const KINDS: Record<Knowledge['kind'], { icon: ComponentType<{ className?: string }>; label: string }> = { note: { icon: StickyNote, label: 'Note' }, link: { icon: Globe, label: 'Link' }, file: { icon: FileText, label: 'File' }, repo: { icon: GithubLogo, label: 'Code from GitHub' } }
export const items = (k: Pick<Knowledge, 'kind'>, n: number) => (k.kind === 'repo' ? plural(n, 'file') : plural(n, 'page'))
/** How it is doing, in one line. */
export function statusText(k: KnowledgeView): string {
  if (k.status === 'working') { const { done = 0, total = null } = k.progress ?? {}; return !done ? 'Reading' : total && total > 1 ? `Reading, ${done.toLocaleString()} of ${items(k, total)}` : `Reading, ${items(k, done)} so far` }
  if (k.kind === 'note') return k.body.trim() ? k.body.replace(/\s+/g, ' ').trim().slice(0, 160) : 'Empty'
  return [k.kind === 'file' && k.itemCount < 2 ? '' : items(k, k.itemCount), k.kind === 'repo' && !!k.config.folders?.length && `only ${k.config.folders.join(', ')}`, k.syncedAt && `read ${ago(k.syncedAt)}`].filter(Boolean).join(' · ').replace(/^r/, 'R')
}

/** Code and messages nobody checks first are a risky pair, so both together need a clear yes. */
export function useCodeWarning() {
  const confirm = useConfirm(), { data: agents } = useAgents()
  return async (agentIds: string[] | null, repo: string): Promise<boolean> => {
    const alone = agents?.filter((a: AgentView) => sendsAlone(a).length && (!agentIds || agentIds.includes(a.id))) ?? []
    return !alone.length || confirm({ title: `Let ${alone.length === 1 ? alone[0].name : `${alone.length} agents`} read ${repo}?`, action: 'Add the code', description: `${alone.map(a => a.name).join(', ')} ${alone.length === 1 ? 'sends' : 'send'} messages without your yes. Something from inside your code could end up in a message that nobody checked.` })
  }
}
