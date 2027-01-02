import { addressedTo, baseOf } from '@shared/workspaces'

const parts = () => addressedTo(globalThis.location?.pathname ?? '/')
const WORKSPACE = parts().id
export const BASE = baseOf(WORKSPACE)
export const at = (path: string) => BASE + path
export const here = () => parts().path
export const own = (key: string) => (WORKSPACE ? `${key}-${WORKSPACE}` : key)
const KEPT = /^(crm-|last_contact_list|setup-page)/
export function forgetHere(others: string[], heir: string | null = null) {
  const isMine = (key: string) => KEPT.test(key) && (WORKSPACE ? key.endsWith(`-${WORKSPACE}`) : !others.some(id => id && key.endsWith(`-${id}`)))
  for (const store of [localStorage, sessionStorage]) for (const key of Object.keys(store).filter(isMine)) store.removeItem(key)
  if (heir) for (const store of [localStorage, sessionStorage]) for (const key of Object.keys(store).filter(key => KEPT.test(key) && key.endsWith(`-${heir}`))) { store.setItem(key.slice(0, -heir.length - 1), store.getItem(key)!); store.removeItem(key) }
}

const LINE = 'crm-live', LINES = 'crm-lines', MOST_LINES = 4
const linesOpen = async () => ((await navigator.locks.query()).held ?? []).filter(l => l.name?.startsWith(LINE)).length
type Page = Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>
export function keepLine(listen: (until: AbortSignal) => Promise<void>, name = own(LINE), page: Page = document): () => void {
  const others = new BroadcastChannel(LINES)
  let mine: { stop: AbortController; over: Promise<unknown> } | null = null
  const open = () => {
    if (mine) return
    const stop = new AbortController(), over = navigator.locks.request(name, { signal: stop.signal }, async () => {
      if (await linesOpen() > MOST_LINES) { if (page.hidden) { mine = null; return } others.postMessage('') }
      if (!stop.signal.aborted) await listen(stop.signal)
    }).catch(() => {})
    mine = { stop, over }
  }
  const close = async () => { const was = mine; mine = null; was?.stop.abort(); await was?.over }
  const look = () => { if (!page.hidden) open() }
  others.onmessage = () => void navigator.locks.request(LINES, async () => { if (page.hidden && mine && await linesOpen() > MOST_LINES) await close() })
  page.addEventListener('visibilitychange', look)
  open()
  return () => { page.removeEventListener('visibilitychange', look); others.close(); void close() }
}

export const FROM_HERE = { 'x-crm': '1', 'x-crm-in': WORKSPACE }

export function goElsewhere(to: unknown): boolean {
  if (typeof to !== 'string' || !/^\/(w\/[a-z0-9]{8}\/)?$/.test(to) || to === at('/')) return false
  location.replace(to)
  return true
}
