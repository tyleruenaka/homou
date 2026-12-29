import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { own } from '@/lib/place'
import type { Kind } from './sheets'

/** A record that is being filled in. It lives in this browser tab until it is added, so closing the sheet or a reload loses nothing. */
type Saved = { start: Record<string, any>; values: Record<string, any>; /** It was left behind earlier. */ kept?: boolean }
const key = (kind: Kind) => own(`crm-new-${kind}`)
const read = (kind: Kind): Saved => { try { return JSON.parse(sessionStorage.getItem(key(kind)) ?? '') } catch { return { start: {}, values: {} } } }
const write = (kind: Kind, saved: Saved) => { try { sessionStorage.setItem(key(kind), JSON.stringify(saved)) } catch { /* only costs the draft after a reload */ } }
export const forget = (kind: Kind) => sessionStorage.removeItem(key(kind))

const blank = (v: unknown): boolean => v == null || v === '' || v === false || (typeof v === 'object' && Object.values(v!).every(blank))
const typedIn = ({ start, values }: Saved) => Object.entries(values).some(([k, v]) => !blank(v) && JSON.stringify(v) !== JSON.stringify(start[k]))

/** Which draft this is, and which record it became. The sheet uses it to stay exactly as it is when a draft turns into a record. */
const run = { no: 0, made: null as { kind: Kind; id: string; no: number } | null }
export const sheetKey = (kind: Kind, id: string) => (id === 'new' || (run.made?.kind === kind && run.made.id === id && run.made.no === run.no) ? `new-${kind}-${run.no}` : `${kind}-${id}`)
export const becomes = (kind: Kind, id: string) => { run.made = { kind, id, no: run.no }; forget(kind) }

/** Starts one. Something typed earlier comes back, with what is known now on top of it. */
export function begin(kind: Kind, start: object = {}) {
  const left = read(kind), kept = typedIn(left)
  run.no++
  toast.dismiss('draft')
  write(kind, { start, values: kept ? { ...left.values, ...start } : { ...start }, kept })
}
/** The sheet was closed without adding it. */
export function leave(kind: Kind) {
  if (!typedIn(read(kind))) return forget(kind)
  toast('Your draft is kept', { id: 'draft', description: 'It comes back when you add the next one.', action: { label: 'Discard', onClick: () => forget(kind) } })
}

type Values = { custom?: Record<string, unknown> }
export function useDraft<T extends Values>(kind: Kind) {
  const [saved, setSaved] = useState(() => read(kind))
  // A click on the button comes right after the field it was typed in saves, before the next drawing.
  const latest = useRef(saved)
  const put = useCallback((next: Saved) => { latest.current = next; setSaved(next); write(kind, next) }, [kind])
  const change = useCallback((patch: Partial<T>) => {
    const { values, ...rest } = latest.current
    put({ ...rest, values: { ...values, ...patch, ...(patch.custom ? { custom: { ...values.custom, ...patch.custom } } : {}) } })
  }, [put])
  const restart = useCallback(() => { const { start } = latest.current; put({ start, values: { ...start } }) }, [put])
  return { values: saved.values as Partial<T>, kept: !!saved.kept, read: () => latest.current.values as Partial<T>, change, restart }
}
