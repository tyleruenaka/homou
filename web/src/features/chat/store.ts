import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { AiRunView } from '@shared/ai'
import { isTier, ranOn, type ModelChoice, type ModelsView } from '@shared/models'
import type { AiStep, FileRow } from '@shared/types'
import { streamChat } from '@/features/ai/data'
import { asProblem, type AiProblem } from '@/features/ai/notice'
import { CHAT_PREF, MODELS_KEY, resolve, useModels } from '@/features/models/data'
import { api, qs, showError } from '@/lib/api'
import { own } from '@/lib/place'
import { queryClient, usePref } from '@/lib/queries'

/**
 * Chats live here and not in a screen, so the panel and the page show the same one, and an answer keeps coming while you
 * go from one to the other.
 */
export type ChatFile = Pick<FileRow, 'id' | 'name' | 'mime' | 'size'>
/** A question whose answer is on its way. `text` is what was written since the last step. */
export type Live = { key: string; prompt: string; files: ChatFile[]; runId?: string; replaces?: string; steps: AiStep[]; text: string; problem?: AiProblem }
/** A file being added. Without `row` it is not here yet. */
export type Adding = { key: string; name: string; mime: string; size: number; preview?: string; row?: ChatFile; error?: string }
export type Draft = { text: string; files: Adding[] }
const NONE: Draft = { text: '', files: [] }
const THREAD = own('crm-ask-thread')

let current: string | null = sessionStorage.getItem(THREAD)
const live = new Map<string, Live>(), drafts = new Map<string, Draft>(), listeners = new Set<() => void>()
/** What a finished question was called while it was live, so it is not drawn anew when it is done. */
const keys = new Map<string, string>()
const tell = () => { for (const fn of listeners) fn() }
const use = <T>(read: () => T) => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, read)

// ---- Which chat is open ----

export const currentThread = () => current
export const useCurrentThread = () => use(() => current)
/** Where a chat is on its own page. Without an id it is the one you last had open. */
export const chatPath = (id = current) => (id ? `/chat/${id}` : '/chat')
export function openThread(id: string | null) {
  if (id === current) return
  current = id
  if (id) sessionStorage.setItem(THREAD, id); else sessionStorage.removeItem(THREAD)
  tell()
}

// ---- What is in the box ----

const draftKey = (threadId: string | null) => threadId ?? 'new'
export const draftOf = (threadId: string | null) => drafts.get(draftKey(threadId)) ?? NONE
export const useDraft = (threadId: string | null) => use(() => draftOf(threadId))
export function setDraft(threadId: string | null, change: Partial<Draft> | ((d: Draft) => Partial<Draft>)) {
  const key = draftKey(threadId), before = drafts.get(key) ?? NONE, next = { ...before, ...(typeof change === 'function' ? change(before) : change) }
  if (next.text || next.files.length) drafts.set(key, next); else drafts.delete(key)
  tell()
}

// ---- Which model answers ----

const picks = new Map<string, ModelChoice>()
/** What you picked in this chat, else what answered last. A new chat starts with what you picked last, until you change the default. One that is not there any more gives way to the default. */
function modelOf(threadId: string | null, runs: AiRunView[] | undefined, view: ModelsView | undefined, usual: ModelChoice): ModelChoice {
  const ran = ranOn(runs?.findLast(r => r.model)?.model)
  // What the default stands for now is called the default, so the chat goes along when that changes.
  const wants = (threadId && picks.get(threadId)) || (ran && view ? (view.uses.smart === ran ? 'smart' : ran) : usual)
  return !isTier(wants) && resolve(view, wants).gone ? 'smart' : wants
}
export function useChatModel(threadId: string | null): [ModelChoice, (choice: ModelChoice) => void] {
  const [usual, setUsual] = usePref<ModelChoice>(CHAT_PREF, 'smart'), { data: view } = useModels(), { data: runs } = useThread(threadId)
  use(() => threadId && picks.get(threadId))
  return [modelOf(threadId, runs, view, usual), choice => { if (threadId) { picks.set(threadId, choice); tell() } setUsual(choice) }]
}
/** The same for a question that is asked from somewhere else, as far as it is known by then. */
export const chatModel = (threadId: string | null) => modelOf(threadId, queryClient.getQueryData(threadQuery(threadId ?? '')), queryClient.getQueryData(MODELS_KEY), (queryClient.getQueryData<Record<string, ModelChoice>>(['prefs'])?.[CHAT_PREF]) ?? 'smart')

// ---- Asking ----

export const useLive = (threadId: string | null) => use(() => (threadId ? live.get(threadId) : undefined))
export const keyOf = (r: AiRunView) => keys.get(r.id) ?? r.id
const threadQuery = (id: string) => ['ai-runs', 'thread', id]
const thread = (id: string | null) => ({ queryKey: threadQuery(id ?? ''), queryFn: () => api.get<AiRunView[]>(`/ai/threads/${id}`) })
export const useThread = (id: string | null) => useQuery({ ...thread(id), enabled: !!id })
/** Gets a chat before it is shown, so going from one to the next never shows an empty screen in between. */
export const readyThread = (id: string) => queryClient.prefetchQuery(thread(id))
const change = (threadId: string, key: string, patch: (l: Live) => Live) => { const l = live.get(threadId); if (l?.key === key) { live.set(threadId, patch(l)); tell() } }
const busy = (threadId: string) => { const l = live.get(threadId); return (!!l && !l.problem) || !!queryClient.getQueryData<AiRunView[]>(threadQuery(threadId))?.some(r => r.status === 'running') }

export type Question = { text: string; files?: ChatFile[]; path?: string; model: ModelChoice; replaces?: string }
/** Asks in this chat, or in a new one without `threadId`. Returns the chat it is in, or null when that one is still busy. */
export function ask(threadId: string | null, { text, files = [], path, model, replaces }: Question): string | null {
  const id = threadId ?? crypto.randomUUID(), key = crypto.randomUUID()
  if (threadId && busy(threadId)) return null
  live.set(id, { key, prompt: text, files, replaces, steps: [], text: '' })
  picks.set(id, model)
  tell()
  void (async () => {
    try {
      const run = await streamChat({ threadId: id, message: text, model, replaces, fileIds: files.map(f => f.id), ...(path ? { context: { path } } : {}) }, {
        onStart: ({ runId }) => { keys.set(runId, key); change(id, key, l => ({ ...l, runId })) },
        onText: delta => change(id, key, l => ({ ...l, text: l.text + delta })),
        // Words said before a step come back as a step of their own.
        onStep: step => change(id, key, l => ({ ...l, steps: [...l.steps, step], text: '' })),
        onOpen: to => { window.dispatchEvent(new CustomEvent('crm:open', { detail: { threadId: id, path: to } })) },
      })
      await queryClient.cancelQueries({ queryKey: threadQuery(id) })
      queryClient.setQueryData<AiRunView[]>(threadQuery(id), old => [...(old ?? []).filter(r => r.id !== run.id && r.id !== replaces), run])
      if (live.get(id)?.key === key) { live.delete(id); tell() }
      // The question it took the place of may still be there, when it had done something.
      if (replaces) void queryClient.invalidateQueries({ queryKey: threadQuery(id) })
    } catch (err) {
      const problem = asProblem(err)
      if (problem.code !== 'busy') return change(id, key, l => ({ ...l, problem }))
      // Another tab was quicker. The question waits in the box, as it does while this tab is busy.
      if (live.get(id)?.key === key) live.delete(id)
      setDraft(id, d => (d.text || d.files.length ? {} : { text, files: files.map(row => ({ key: row.id, name: row.name, mime: row.mime, size: row.size, row })) }))
      void queryClient.invalidateQueries({ queryKey: threadQuery(id) })
      showError(err)
    }
  })()
  return id
}
export const stop = (runId: string) => { api.post(`/ai/runs/${runId}/stop`).catch(showError) }

// ---- The list of chats ----

export type ThreadRow = { id: string; title: string; pinned: boolean; updatedAt: number; state: 'running' | 'waiting' | null }
export const useThreads = (search = '') => useQuery({ queryKey: ['ai-runs', 'threads', search], queryFn: () => api.get<ThreadRow[]>(`/ai/threads${qs({ search })}`), placeholderData: prev => prev })
const patchRows = (fn: (rows: ThreadRow[]) => ThreadRow[]) => queryClient.setQueriesData<ThreadRow[]>({ queryKey: ['ai-runs', 'threads'] }, rows => rows && fn(rows))
const failed = (err: unknown) => { showError(err); void queryClient.invalidateQueries({ queryKey: ['ai-runs', 'threads'] }) }
export function patchThread(id: string, patch: { title?: string; pinned?: boolean }) {
  patchRows(rows => rows.map(t => (t.id === id ? { ...t, ...patch } : t)))
  api.patch(`/ai/threads/${id}`, patch).catch(failed)
}
export function removeThread(id: string) {
  patchRows(rows => rows.filter(t => t.id !== id))
  live.delete(id); tell()
  if (current === id) openThread(null)
  return api.del(`/ai/threads/${id}`).then(() => { queryClient.removeQueries({ queryKey: threadQuery(id) }); return true }, err => { failed(err); return false })
}
export const restoreThread = (id: string) => api.post(`/ai/threads/${id}/restore`).then(() => queryClient.invalidateQueries({ queryKey: ['ai-runs'] }), failed)

// ---- What is on screen ----

export const useScreenInfo = (path: string | null) => useQuery({ queryKey: ['screen', path], queryFn: () => api.get<{ label: string; ideas: string[] }>(`/ai/screen${qs({ path })}`), enabled: !!path, placeholderData: prev => prev, staleTime: 20_000, refetchOnMount: 'always' })
