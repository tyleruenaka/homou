import { queryOptions, useQuery } from '@tanstack/react-query'
import { createContext, useEffect, useReducer, useRef, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import type { ContactView, TaskView } from '@shared/types'
import { newPerson } from '@/components/app/contact'
import { api, qs } from '@/lib/api'
import { queryClient, useTeamOrMe } from '@/lib/queries'
import { named, understand, type Filled } from './parse'
import { addTask, type Links } from './tasks'

/** The id of the row that is still being filled in. */
export const NEW = 'new'
const BLANK = { text: '', hand: {} as Filled }
type Box = typeof BLANK
const search = (who: string | null) => queryOptions({ queryKey: ['contacts', 'search', who], queryFn: () => api.get<{ rows: ContactView[] }>(`/contacts${qs({ search: who, limit: 20 })}`), enabled: !!who })
const person = (c: ContactView): Filled => ({ contactId: c.id, contactName: c.name, companyName: c.companyName })

/** A menu or a picker lies over the page. */
const layer = () => !!document.querySelector('[data-radix-popper-content-wrapper] > [data-state=open]')
/** Belongs to the new row, or to what opened from it. */
const ours = (el: EventTarget | null) => el instanceof Element && !!el.closest('[data-draft], [data-adds-task], [data-radix-popper-content-wrapper], [data-sonner-toaster]')
export const focusTitle = () => document.querySelector<HTMLElement>('[data-draft] [data-title]')?.focus()

/**
 * The new row: what is typed in it, what that means, and saving it. `links` is what everything added here belongs to,
 * `start` what the row begins with. Leaving it saves it, unless there is nothing in it.
 */
export function useDraft({ open, links = {}, start, onAdded, onClose }: { /** Where it is open, if there is more than one place. */ open: string | boolean | null; links?: Links; start?: Filled; onAdded?: (task: TaskView) => void; onClose: () => void }) {
  // Enter comes right after a cell hands over what was typed in it, before the next drawing.
  const box = useRef<Box>(BLANK), [, draw] = useReducer((n: number) => n + 1, 0)
  const put = (next: Partial<Box>) => { box.current = { ...box.current, ...next }; draw() }
  const begin = { ...start, contactId: links.contactId ?? start?.contactId }
  const team = useTeamOrMe(), now = understand(box.current.text, box.current.hand, begin, undefined, team)
  const { data: found } = useQuery(search(now.who)), people = now.who ? named(found?.rows ?? [], now.who) : []
  const guess = people.length === 1 ? person(people[0]) : {}

  async function send({ text, hand }: Box) {
    try {
      const { who, title, typed, dueAt, repeat, type, priority, description, opportunityId, assignedId, ...rest } = understand(text, hand, begin, undefined, team)
      // The answer to who that is may still be on its way.
      const known = who ? named((await queryClient.fetchQuery({ ...search(who), staleTime: Infinity })).rows, who) : []
      const contactId = typed ? (await api.post<ContactView>('/contacts', newPerson(typed))).id : known.length === 1 ? known[0].id : rest.contactId
      // Trying again must not add the same person twice.
      if (typed) hand = { ...hand, typed: undefined, contactId }
      const task = await addTask({ ...links, title, dueAt, repeat, type, priority, description, ...(opportunityId && { opportunityId }), ...(contactId !== undefined && { contactId }), ...(assignedId !== undefined && { assignedId }) })
      onAdded?.(task)
    } catch (err) {
      // The button stays for a moment while it fades, and must not save it twice.
      let again = false
      toast.error(err instanceof Error ? err.message : 'Something went wrong', { description: `"${text}" is not saved yet.`, duration: Infinity, action: { label: 'Try again', onClick: () => { if (again) return; again = true; focusTitle(); void send({ text, hand }) } } })
    }
  }
  const drop = () => { put(BLANK); onClose() }
  /** `again`: goes on with the next empty row. */
  const submit = (again: boolean) => {
    const full = box.current
    if (!full.text.trim()) return again ? focusTitle() : undefined
    put(BLANK)
    void send(full)
    if (again) focusTitle(); else onClose()
  }
  const leave = () => { const { text, hand } = box.current; if (text.trim()) submit(false); else if (!Object.values(hand).some(v => v != null)) drop() }
  const latest = useRef(leave)
  latest.current = leave
  useEffect(() => {
    if (!open) return
    focusTitle()
    // The row closes only after the click has landed. Otherwise the rows move up under the mouse and something else is hit.
    let held = false
    const down = (e: Event) => { held = !ours(e.target) && e.target !== document.documentElement }
    const click = () => { if (held) setTimeout(() => latest.current()); held = false }
    const focus = (e: Event) => { if (!held && !ours(e.target)) latest.current() }
    document.addEventListener('pointerdown', down, true); document.addEventListener('click', click, true); document.addEventListener('focusin', focus)
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('click', click, true); document.removeEventListener('focusin', focus) }
  }, [open])

  const task = {
    id: NEW, companyId: null, opportunityId: null, opportunityName: null, contactName: null, companyName: null, description: null, completedAt: null, workflowId: null, stepId: null, assignedId: null, memberId: null, source: 'me', createdAt: 0, updatedAt: 0,
    ...(team.length > 0 && { assignedId: team[0].id }),
    ...now, ...guess, contactId: guess.contactId ?? now.contactId ?? null,
  } as TaskView
  return {
    task, text: box.current.text, typed: now.typed,
    /** The words name someone, and there are several of them. */
    which: people.length > 1 ? now.who : null,
    write: (text: string) => put({ text }), set: (patch: Filled) => put({ hand: { ...box.current.hand, ...patch } }), submit, drop,
    /** Goes on the element around all of its cells. */
    row: {
      'data-draft': '',
      onKeyDownCapture: (e: KeyboardEvent<HTMLElement>) => {
        const el = e.target as HTMLElement
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || !e.currentTarget.contains(el)) return
        // Buttons press, notes get a new line, and a date nobody understands is not saved.
        if (el.closest('[data-press]') || (el.matches('[data-notes]') && !e.metaKey && !e.ctrlKey) || el.ariaInvalid === 'true') return
        e.preventDefault(); e.stopPropagation()
        el.blur()
        submit(true)
      },
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => { if (e.key === 'Escape' && !layer() && e.currentTarget.contains(e.target as Node)) { e.stopPropagation(); drop() } },
    },
  }
}
export type Draft = ReturnType<typeof useDraft>
export const DraftContext = createContext<Draft | null>(null)
