import type { SitePage, SiteTheme, SiteView } from '@shared/sites'
import { patchPage, patchSite, type SitePatch } from '../data'

export type Doc = { header: string; html: string; footer: string; theme: SiteTheme }
export type DraftState = { doc: Doc; save: 'saved' | 'saving' | 'failed'; canUndo: boolean; canRedo: boolean; stale: SitePage | null }
const WAIT = 600, LONGEST = 3000, MERGE = 1500, KEEP = 100, AGAIN = 4000
const SHARED = ['header', 'footer', 'theme'] as const
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const docOf = (site: SiteView, page: SitePage): Doc => ({ header: site.header, footer: site.footer, theme: site.theme, html: page.html })

export class Draft {
  state: DraftState
  show: (doc: Doc) => void = () => {}
  private base: Doc
  private theirs: Doc
  private openedAt: number
  private sharedAt: number
  private past: Doc[] = []
  private future: Doc[] = []
  private last = { key: '', at: 0 }
  private timer: ReturnType<typeof setTimeout> | undefined
  private since = 0
  private busy: Promise<void> | null = null
  private news: [SiteView, SitePage] | null = null
  private listeners = new Set<() => void>()
  readonly siteId: string
  readonly pageId: string

  constructor(site: SiteView, page: SitePage) {
    this.siteId = site.id
    this.pageId = page.id
    this.base = this.theirs = docOf(site, page)
    this.openedAt = page.updatedAt
    this.sharedAt = site.updatedAt
    this.state = { doc: this.base, save: 'saved', canUndo: false, canRedo: false, stale: null }
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.state
  get doc() { return this.state.doc }
  private set(patch: Partial<DraftState>) {
    this.state = { ...this.state, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0 }
    for (const fn of this.listeners) fn()
  }

  edit = (patch: Partial<Doc>, key = '') => {
    const before = this.doc, doc = { ...before, ...patch }
    if (same(before, doc)) return
    const now = Date.now()
    if (!key || key !== this.last.key || (now - this.last.at > MERGE && !key.startsWith('fill:'))) this.past = [...this.past.slice(1 - KEEP), before]
    this.last = { key, at: now }
    this.future = []
    this.set({ doc })
    this.queue()
  }
  undo = () => this.step(this.past, this.future)
  redo = () => this.step(this.future, this.past)
  private step(from: Doc[], to: Doc[]) {
    while (from.length && same(from.at(-1), this.doc)) from.pop()
    const doc = from.pop()
    if (!doc) return this.set({})
    to.push(this.doc)
    this.last = { key: '', at: 0 }
    this.set({ doc })
    this.show(doc)
    this.queue()
  }

  private queue() {
    if (!this.unsaved) return this.set({ save: 'saved' })
    if (this.state.save === 'saved') this.since = Date.now()
    this.set({ save: 'saving' })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush().catch(() => {}), Math.max(0, Math.min(WAIT, this.since + LONGEST - Date.now())))
  }
  get unsaved() { return !!this.busy || !same(this.doc, this.base) }
  flush = async (): Promise<void> => {
    clearTimeout(this.timer)
    if (this.busy) { await this.busy.catch(() => {}); return this.flush() }
    if (!this.unsaved) return this.set({ save: 'saved' })
    if (this.state.stale) throw new Error('This page was changed somewhere else. Say first which one counts.')
    this.set({ save: 'saving' })
    const job = this.busy = this.send(this.doc)
    try { await job } catch (err) {
      const { code, data } = err as { code?: string; data?: { page?: SitePage } }
      if (code === 'stale' && data?.page) {
        this.busy = null
        this.openedAt = data.page.updatedAt
        if (data.page.html === this.theirs.html) return await this.flush()
        this.set({ stale: data.page })
      }
      if (code === 'offline') this.timer = setTimeout(() => void this.flush().catch(() => {}), AGAIN)
      this.set({ save: 'failed' })
      throw err
    } finally { if (this.busy === job) this.busy = null }
    this.since = Date.now()
    if (this.unsaved) return this.flush()
    this.set({ save: 'saved' })
    if (this.news) this.adopt(...this.news)
  }
  private async send(doc: Doc) {
    if (doc.html !== this.base.html) {
      const page = await patchPage(this.siteId, this.pageId, { html: doc.html, openedAt: this.openedAt })
      this.openedAt = page.updatedAt
      this.base = { ...this.base, html: doc.html }
      this.theirs = { ...this.theirs, html: page.html }
    }
    const patch: SitePatch = {}
    for (const key of SHARED) if (!same(doc[key], this.base[key])) Object.assign(patch, { [key]: doc[key] })
    if (!Object.keys(patch).length) return
    const site = await patchSite(this.siteId, patch)
    this.sharedAt = Math.max(this.sharedAt, site.updatedAt)
    this.base = { ...this.base, ...patch } as Doc
    this.theirs = { ...this.theirs, header: site.header, footer: site.footer, theme: site.theme }
  }

  adopt = (site: SiteView, page: SitePage) => {
    this.news = [site, page]
    if (this.busy) return
    this.news = null
    const theirs = docOf(site, page), next: Partial<Doc> = {}, mine = <K extends keyof Doc>(key: K) => !same(this.doc[key], this.base[key])
    if (page.html === this.theirs.html) this.openedAt = Math.max(this.openedAt, page.updatedAt)
    else if (page.updatedAt >= this.openedAt && !mine('html')) { next.html = page.html; this.openedAt = page.updatedAt }
    if (site.updatedAt > this.sharedAt) {
      const news = SHARED.filter(key => !same(theirs[key], this.theirs[key]))
      if (!news.some(mine)) this.sharedAt = site.updatedAt
      for (const key of news) if (!mine(key)) Object.assign(next, { [key]: theirs[key] })
    }
    this.accept(next)
  }
  private accept(next: Partial<Doc>) {
    this.theirs = { ...this.theirs, ...next }
    const doc = { ...this.doc, ...next }
    this.base = { ...this.base, ...next }
    if (same(doc, this.doc)) return
    this.past = [...this.past, this.doc]
    this.future = []
    this.last = { key: '', at: 0 }
    this.set({ doc })
    this.show(doc)
  }
  takeTheirs = () => { const page = this.state.stale; if (!page) return; this.set({ stale: null, save: 'saved' }); this.accept({ html: page.html }); this.queue() }
  keepMine = () => { const page = this.state.stale; if (!page) return; this.theirs = { ...this.theirs, html: page.html }; this.set({ stale: null }); return this.flush() }
}

const kept = new Map<string, Draft>()
export function draftOf(site: SiteView, page: SitePage): Draft {
  const draft = kept.get(page.id) ?? new Draft(site, page)
  kept.set(page.id, draft)
  return draft
}
export function leaveDraft(draft: Draft) { if (!draft.unsaved) kept.delete(draft.pageId) }
