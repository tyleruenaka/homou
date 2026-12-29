import { own } from '@/lib/place'

/** The contact list you were last looking at, so a contact page can offer previous, next and a way back. */
export type ListMemory = { url: string; name: string; ids: string[] }
const KEY = own('last_contact_list')
let current: ListMemory | null = null
export const rememberList = (list: ListMemory) => { current = list }
export function recallList(): ListMemory | null {
  if (current) { try { sessionStorage.setItem(KEY, JSON.stringify(current)) } catch { /* only costs the arrows after a reload */ } return current }
  try { current = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') } catch { current = null }
  return current
}
