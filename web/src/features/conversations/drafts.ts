import { useSyncExternalStore } from 'react'
import type { FileRow } from '@shared/types'
import { own } from '@/lib/place'

/** `loose` files were uploaded just for this message, so taking them off deletes them. */
export type DraftFile = FileRow & { loose?: boolean }
export type ReplyRef = { id: string; mode: 'reply' | 'all' | 'forward' }
/** What is typed but not sent, per person. Blank fields fall back to what the reply or the person implies. */
export type Draft = {
  channel?: 'sms' | 'email' | 'comment'
  /** Texts and comments. */
  text: string
  html: string
  /** The mailbox it goes out from, when another one was picked. */
  from?: string
  /** Your phone number a text goes out from, when another one was picked. */
  fromNumber?: string
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  files: DraftFile[]
  /** Teammates picked with @ in a comment. Only those whose name is still in it are meant. */
  mentions?: string[]
  /** Why it did not go out yet: a teammate answered since, or whoever is named does not see this contact. */
  held?: { why: 'answered' | 'not_seen'; text: string; ids: string[]; /** When it was planned for. */ at?: number }
  /** The newest message on screen when they began to write. A teammate who answered after it wrote without them knowing, however long ago that is by now. */
  since?: string
  /** Missing: carry on the latest email. Null: start a new one. */
  reply?: ReplyRef | null
  /** Changing a scheduled message: the subject it had, the quoted email kept below it, and the draft that was here before. */
  editing?: { id: string; at: number; subject?: string | null; quote: string; before: Draft }
}
export const EMPTY: Draft = { text: '', html: '', files: [] }
export const hasContent = (d: Draft | undefined) => !!d && !!(d.text.trim() || d.html || d.files.length)

const KEY = own('crm-drafts')
let drafts: Record<string, Draft> = {}
const load = () => { try { drafts = JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { /* unreadable, start fresh */ } }
load()
const listeners = new Set<() => void>()
// Every tab saves all drafts at once, so each has to know what was typed in the others.
window.addEventListener('storage', e => {
  if (e.key !== KEY) return
  const choices = Object.entries(drafts).filter(([, d]) => !hasContent(d) && !d.editing)
  load()
  drafts = { ...Object.fromEntries(choices), ...drafts }
  for (const fn of listeners) fn()
})
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

export const getDraft = (contactId: string) => drafts[contactId] ?? EMPTY
export function setDraft(contactId: string, draft: Draft) {
  const { [contactId]: _old, ...rest } = drafts
  // A number, a copy or a cleared subject picked before typing counts too.
  const { text: _text, html: _html, files: _files, ...choices } = draft
  const worthKeeping = hasContent(draft) || Object.values(choices).some(v => v !== undefined)
  drafts = worthKeeping ? { ...rest, [contactId]: draft } : rest
  const saved = Object.fromEntries(Object.entries(drafts).filter(([, d]) => hasContent(d) || d.editing))
  try { localStorage.setItem(KEY, JSON.stringify(saved)) } catch { /* full, the draft still lives in this tab */ }
  for (const fn of listeners) fn()
}
/** Puts a message back in the box. What was typed there meanwhile stays, below it. */
export function restoreDraft(contactId: string, draft: Draft) {
  const now = getDraft(contactId)
  if (now.editing) return setDraft(contactId, { ...now, editing: { ...now.editing, before: draft } })
  setDraft(contactId, { ...draft, text: [draft.text, now.text].filter(Boolean).join('\n'), html: draft.html + now.html, files: [...draft.files, ...now.files.filter(f => !draft.files.some(d => d.id === f.id))] })
}
export const patchDraft = (contactId: string, patch: Partial<Draft>) => setDraft(contactId, { ...getDraft(contactId), ...patch })
export const useDraft = (contactId: string) => useSyncExternalStore(subscribe, () => getDraft(contactId))
