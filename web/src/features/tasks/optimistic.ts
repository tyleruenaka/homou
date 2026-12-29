import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { api, showError } from '@/lib/api'
import { at, FROM_HERE } from '@/lib/place'
import { queryClient } from '@/lib/queries'

/** Deletes waiting for their Undo toast to close. Leaving the page sends them right away. */
type Delete = { path: string; /** Several go in one request. */ ids?: string[]; done: () => void }
const waiting = new Set<Delete>()
window.addEventListener('pagehide', () => {
  for (const { path, ids, done } of waiting) { done(); void fetch(at(`/api${path}`), { method: ids ? 'POST' : 'DELETE', headers: { ...FROM_HERE, ...(ids && { 'content-type': 'application/json' }) }, body: ids && JSON.stringify({ ids }), keepalive: true }) }
  waiting.clear()
})

/**
 * Edits and deletes for one kind of record that show at once. An edit stays laid over the server's data until the server
 * has answered, so a refetch landing in between never makes it flicker, and a refused edit falls back with a toast.
 */
export function optimistic<T extends { id: string }>(topic: string) {
  type Edit = { id: string; shown: Partial<T> }
  let state = { edits: [] as Edit[], hidden: new Set<string>() }
  const listeners = new Set<() => void>()
  const set = (next: Partial<typeof state>) => { state = { ...state, ...next }; for (const l of listeners) l() }
  const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
  const overlay = (row: T) => state.edits.reduce((r, e) => (e.id === r.id ? { ...r, ...e.shown } : r), row)
  const unhide = (ids: string[]) => set({ hidden: state.hidden.difference(new Set(ids)) })
  const store = (saved: T[]) => {
    const by = new Map(saved.map(r => [r.id, r])), merge = (r: T) => { const now = by.get(r.id); return now ? { ...r, ...now } : r }
    queryClient.setQueriesData<unknown>({ queryKey: [topic] }, (old: unknown) => (Array.isArray(old) ? old.map(merge) : old && typeof old === 'object' && 'id' in old ? merge(old as T) : old))
    // Home has its own list of them, and would show the old one until it is asked for again.
    queryClient.setQueriesData<Record<string, unknown>>({ queryKey: ['dashboard'] }, old => (Array.isArray(old?.[topic]) ? { ...old, [topic]: old[topic].map(merge) } : old))
  }

  function useRows(rows: T[] | undefined) {
    const s = useSyncExternalStore(subscribe, () => state)
    return useMemo(() => rows?.filter(r => !s.hidden.has(r.id)).map(overlay), [rows, s])
  }
  function useRow(row: T | undefined) {
    const s = useSyncExternalStore(subscribe, () => state)
    return useMemo(() => (row && !s.hidden.has(row.id) ? overlay(row) : undefined), [row, s])
  }
  async function lay(edits: Edit[], send: () => Promise<T[]>): Promise<T[] | null> {
    set({ edits: [...state.edits, ...edits] })
    try {
      const saved = await send()
      store(saved)
      return saved
    } catch (err) {
      showError(err)
      return null
    } finally {
      set({ edits: state.edits.filter(e => !edits.includes(e)) })
    }
  }
  /** `shown` is what the screen shows meanwhile, when that differs from what is sent. */
  const patch = (id: string, body: object, shown = body as Partial<T>): Promise<T | null> => lay([{ id, shown }], async () => [await api.patch<T>(`/${topic}/${id}`, body)]).then(saved => saved?.[0] ?? null)
  /** Several in one go, each with its own values. For a topic whose server has `/many` and `/delete`. */
  const patchMany = (changes: ({ id: string } & Partial<T>)[]) => lay(changes.map(({ id, ...shown }) => ({ id, shown: shown as Partial<T> })), () => api.post<T[]>(`/${topic}/many`, { changes }))
  /** Hides the record, or several, now and deletes it once the Undo toast is gone. */
  function remove(which: string | string[], message: string) {
    const ids = [which].flat(), one = ids.length === 1, path = `/${topic}/${one ? ids[0] : 'delete'}`
    set({ hidden: state.hidden.union(new Set(ids)) })
    let settled = false
    const commit = () => {
      if (settled) return
      settled = true
      waiting.delete(it)
      ;(one ? api.del(path) : api.post(path, { ids })).catch(err => { showError(err); unhide(ids) })
    }
    const it: Delete = { path, ids: one ? undefined : ids, done: () => { settled = true } }
    waiting.add(it)
    toast(message, { duration: 6000, action: { label: 'Undo', onClick: () => { settled = true; waiting.delete(it); unhide(ids) } }, onAutoClose: commit, onDismiss: commit })
  }
  return { useRows, useRow, patch, patchMany, remove }
}
