import type { FormContent, FormView } from '@shared/forms'

export type DraftState = { content: FormContent; name: string; save: 'saved' | 'saving' | 'failed'; canUndo: boolean; canRedo: boolean }
type Patch = { content?: FormContent; name?: string }
const sorted = (_: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v), same = (a: FormContent, b: FormContent) => JSON.stringify(a, sorted) === JSON.stringify(b, sorted)
const WAIT = 400, LONGEST = 1200, MERGE = 1500, KEEP = 100

export class Draft {
  state: DraftState
  private past: FormContent[] = []
  private future: FormContent[] = []
  private last = { key: '', at: 0 }
  private savedAt: number
  private pending: Patch = {}
  private timer: ReturnType<typeof setTimeout> | undefined
  private since = 0
  private busy: Promise<void> | null = null
  private listeners = new Set<() => void>()
  private send: (patch: Patch) => Promise<FormView>

  constructor(form: FormView, send: (patch: Patch) => Promise<FormView>) {
    this.send = send
    this.savedAt = form.updatedAt
    this.state = { content: form.content, name: form.name, save: 'saved', canUndo: false, canRedo: false }
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.state
  get content() { return this.state.content }
  private set(patch: Partial<DraftState>) {
    this.state = { ...this.state, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0 }
    for (const fn of this.listeners) fn()
  }

  edit = (change: (content: FormContent) => FormContent, key = '') => {
    const before = this.content, next = change(before)
    if (next === before) return
    const now = Date.now()
    if (!key || key !== this.last.key || now - this.last.at > MERGE) this.past = [...this.past.slice(1 - KEEP), before]
    this.last = { key, at: now }
    this.future = []
    this.show(next)
  }
  undo = () => this.step(this.past, this.future)
  redo = () => this.step(this.future, this.past)
  private step(from: FormContent[], to: FormContent[]) {
    const content = from.pop()
    if (!content) return
    to.push(this.content)
    this.last = { key: '', at: 0 }
    this.show(content)
  }
  private show(content: FormContent) { this.set({ content }); this.queue({ content }) }
  setName = (name: string) => { this.set({ name }); if (name.trim()) this.queue({ name: name.trim() }) }

  private queue(patch: Patch) {
    if (!Object.keys(this.pending).length) this.since = Date.now()
    Object.assign(this.pending, patch)
    this.set({ save: 'saving' })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush().catch(() => {}), Math.max(0, Math.min(WAIT, this.since + LONGEST - Date.now())))
  }
  get unsaved() { return !!this.busy || Object.keys(this.pending).length > 0 }
  flush = async (): Promise<void> => {
    clearTimeout(this.timer)
    if (this.busy) { await this.busy.catch(() => {}); return this.flush() }
    if (!Object.keys(this.pending).length) return
    const patch = this.pending
    this.pending = {}
    this.busy = this.send(patch).then(form => { this.savedAt = form.updatedAt })
    try { await this.busy } catch (err) {
      this.pending = { ...patch, ...this.pending }
      this.set({ save: 'failed' })
      throw err
    } finally { this.busy = null }
    if (Object.keys(this.pending).length) return this.flush()
    this.set({ save: 'saved' })
  }
  adopt(form: FormView) {
    if (this.unsaved || form.updatedAt <= this.savedAt) return
    this.savedAt = form.updatedAt
    if (!same(form.content, this.content)) { this.past = [...this.past, this.content]; this.future = []; this.set({ content: form.content }) }
    this.set({ name: form.name })
  }
}
