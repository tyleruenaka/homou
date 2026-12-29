import { useSyncExternalStore } from 'react'
import { lookUp, needText, type NeedKey, type UseKey } from '@shared/needs'
import { here, own } from '@/lib/place'

/** One value that every part of the page can see and change. */
export function shared<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: T) => { value = next; for (const fn of listeners) fn() },
    use: () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => value, () => value),
  }
}

// ---- The window ----

/** `why` and `to` when the server knows it better than shared/needs.ts. */
export type Asked = { name: UseKey | NeedKey; why?: string; to?: string }
export const asked = shared<Asked | null>(null)
/** Opens the window that says what this needs, why, and leads there. */
export const askFor = (name: Asked['name'], more?: Omit<Asked, 'name'>) => asked.set({ name, ...more })

/** Whether the window can say it better than a message in the corner. Not while you are on the page it would lead to. The server names a `link` when it is not the usual one. */
export function askForError({ code, message, data }: { code: string; message: string; data?: unknown }): boolean {
  const more = data as { need?: Asked['name']; link?: string } | null | undefined, linked = code === 'not_registered' || !!more?.need, to = linked ? String(more?.link ?? '') : undefined
  if (!['not_registered', 'not_connected', 'not_set_up'].includes(code) || (to !== undefined && !to.startsWith('/'))) return false
  const name = !linked ? data as Asked['name'] : more?.need ?? 'texts_to_us', need = lookUp(name), there = to ?? need?.to
  if (!need || there?.split(/[?#]/)[0] === here()) return false
  askFor(name, { ...(to && { to }), ...((to || message !== needText(name)) && { why: message }) })
  return true
}

// ---- Going there and back ----

/** On the way to set something up. `from`: the address you left, `at`: how many pages into the history that was. `had`: it was there already, so nothing says when you are done. */
export type Trip = { name: Asked['name']; from: string; to: string; at: number; had: boolean }
const KEY = own('crm-trip')
const saved = (): Trip | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') } catch { return null } }
/** Kept in this tab, so it is still there after a reload or a sign-in elsewhere. */
export const trip = shared(saved())
export const setTrip = (next: Trip | null) => { try { if (next) sessionStorage.setItem(KEY, JSON.stringify(next)); else sessionStorage.removeItem(KEY) } catch { /* only kept until the page is loaded again */ } trip.set(next) }
/** The card or block you were sent to, so that it stands out from the others. */
export const useWanted = () => trip.use()?.to.split('#')[1]
export const pathOf = (l: { pathname: string; search: string; hash: string }) => l.pathname + l.search + l.hash
/** The router numbers the pages you visit. */
export const pageNumber = () => Number(history.state?.idx ?? 0)
