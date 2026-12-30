import { Annotation, EditorState, type EditorView, type StateEffect, type TransactionSpec } from '@uiw/react-codemirror'
import { toast } from 'sonner'
import { isDocument } from '@shared/site-kit/markup'
import type { SiteFile, SiteView } from '@shared/sites'
import { api, qs } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { patchPage, patchSite, siteKey } from '../data'
import { changesBetween } from './diff'
import { extensionsFor, languageEffect, languageOf } from './editor'
import { tight } from './icons'

export type Status = { ready: boolean; save: 'saved' | 'saving' | 'failed'; problem: string; stale: boolean }
type Text = { text: string; at: number }
const WAIT = 600, LONGEST = 3000, SETTLE = 1500
const clean = (text: string) => text.replace(/\r\n?/g, '\n'), told = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong')
export const fromElsewhere = Annotation.define<boolean>()
export const showFiles = (siteId: string, turn: (files: SiteFile[]) => SiteFile[]) => queryClient.setQueryData<SiteView>(siteKey(siteId), old => old && { ...old, files: turn(old.files).sort((a, b) => (a.path < b.path ? -1 : 1)) })
export async function writeFile(siteId: string, path: string, text: string) {
  const file = await api.put<SiteFile>(`/sites/${siteId}/file`, { path, text })
  showFiles(siteId, files => [...files.filter(f => f.path !== file.path), file])
  return file
}
export const readFile = (siteId: string, path: string) => api.get<{ text: string }>(`/sites/${siteId}/file${qs({ path })}`).then(f => clean(f.text))

export class Source {
  status: Status = { ready: false, save: 'saved', problem: '', stale: false }
  editor = EditorState.create()
  view: EditorView | null = null
  top: StateEffect<unknown> | undefined
  private base = ''
  private sent = ''
  private at = 0
  private asked = 0
  private busy: Promise<void> | null = null
  private news: Text | null = null
  private theirs: Text | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private settling: ReturnType<typeof setTimeout> | undefined
  private since = 0
  private listeners = new Set<() => void>()
  readonly store: Store
  key: string

  constructor(store: Store, key: string) { this.store = store; this.key = key }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.status
  private set(patch: Partial<Status>) { this.status = { ...this.status, ...patch }; for (const fn of this.listeners) fn() }
  get text() { return this.editor.doc.toString() }
  get unsaved() { if (!this.status.ready) return false; const { text } = this; return !!this.busy || (text !== this.base && text !== this.sent) }

  shown = (text: string) => (this.key.startsWith('/') ? clean(text) : tight(clean(text)))
  private get now(): Text | null {
    const { site } = this.store, page = site.pages.find(p => p.id === this.key)
    if (page) return { text: this.shown(page.html), at: page.updatedAt }
    return this.key === 'header' || this.key === 'footer' ? { text: this.shown(site[this.key]), at: site.updatedAt } : null
  }
  hear() {
    const { now } = this
    if (now) return this.arrive(now)
    const at = this.store.site.files.find(f => f.path === this.key && f.isText)?.updatedAt ?? 0
    if (at <= Math.max(this.at, this.asked)) return
    this.asked = at
    readFile(this.store.site.id, this.key).then(text => this.arrive({ text, at }), err => { if (!this.status.ready) this.set({ problem: told(err) }) })
  }
  again = () => { this.asked = 0; this.set({ problem: '' }); this.hear() }
  private arrive(news: Text) {
    if (!this.status.ready) {
      Object.assign(this, { base: news.text, sent: news.text, at: news.at, editor: EditorState.create({ doc: news.text, extensions: extensionsFor(this) }) })
      return this.set({ ready: true, problem: '' })
    }
    if (this.busy) { this.news = news; return }
    if (news.at <= this.at) return
    const { unsaved } = this, same = news.text === this.base
    this.at = news.at
    if (same) return
    if (unsaved && news.text !== this.text) { clearTimeout(this.timer); this.theirs = news; return this.set({ stale: true, save: 'failed' }) }
    this.base = this.sent = news.text
    this.put(news.text)
    this.set({ save: 'saved', problem: '' })
  }

  dispatch(spec: TransactionSpec) { if (this.view) this.view.dispatch(spec); else { const tr = this.editor.update(spec); this.changed(tr.state, tr.docChanged && !tr.annotation(fromElsewhere)) } }
  private put(text: string) {
    const changes = changesBetween(this.text, text)
    if (changes.length) this.dispatch({ changes, annotations: fromElsewhere.of(true) })
  }
  write(text: string, from = 0, to = this.editor.doc.length) { this.dispatch({ changes: changesBetween(this.editor.sliceDoc(from, to), text).map(c => ({ ...c, from: from + c.from, to: from + c.to })), userEvent: 'input' }) }
  tidy = async () => { const language = languageOf(this.key), { beautify } = await import('./beautify'); this.write(beautify(this.text, language)) }
  changed(state: EditorState, typed = false) { this.editor = state; if (typed) this.queue() }

  private queue() {
    clearTimeout(this.timer)
    clearTimeout(this.settling)
    if (this.status.stale) return
    if (!this.unsaved) return this.set({ save: 'saved', problem: '' })
    if (this.status.save !== 'saving') this.since = Date.now()
    if (this.status.save !== 'saving') this.set({ save: 'saving', problem: '' })
    this.timer = setTimeout(() => void this.flush().catch(() => {}), Math.max(0, Math.min(WAIT, this.since + LONGEST - Date.now())))
  }
  flush = async (): Promise<void> => {
    clearTimeout(this.timer)
    if (this.busy) { await this.busy.catch(() => {}); return this.flush() }
    if (!this.unsaved) return
    if (this.status.stale) throw new Error('This was changed somewhere else. Say first which one counts.')
    this.set({ save: 'saving', problem: '' })
    this.busy = this.send(this.text)
    const failed = await this.busy.then(() => null, (err: { code?: string; data?: { page?: { html: string; updatedAt: number } } }) => err), { news } = this, page = failed?.code === 'stale' && failed.data?.page
    Object.assign(this, { busy: null, news: null, since: Date.now() })
    if (page) {
      const text = this.shown(page.html)
      this.at = page.updatedAt
      if (text === this.base) return this.flush()
      this.theirs = { text, at: this.at }
      return this.set({ stale: true, save: 'failed' })
    }
    if (failed) this.set({ save: 'failed', problem: told(failed) })
    if (news) this.arrive(news)
    if (failed) throw failed
    if (this.unsaved) return this.flush()
    this.set({ save: 'saved' })
    this.settle()
  }
  private async send(text: string) {
    const { store: { site }, key } = this, was = this.base
    const saved = key === 'header' || key === 'footer' ? await patchSite(site.id, { [key]: text }).then(s => ({ text: s[key], at: s.updatedAt }))
      : key.startsWith('/') ? await writeFile(site.id, key, text).then(f => ({ text, at: f.updatedAt }))
      : await patchPage(site.id, key, { html: text, openedAt: this.at }).then(p => ({ text: p.html, at: p.updatedAt }))
    Object.assign(this, { sent: text, base: this.shown(saved.text), at: saved.at })
    if (isDocument(text) && !isDocument(this.base) && was !== this.base) toast('The head of this document is in the settings of the page now', { description: 'Here you only see what is on the page itself.' })
  }
  private settle() {
    clearTimeout(this.settling)
    const { sent, base } = this
    if (sent !== base) this.settling = setTimeout(() => { if (this.text === sent && !this.busy) { this.sent = base; this.put(base) } }, isDocument(sent) ? 0 : SETTLE)
  }

  settled = async () => {
    await this.flush()
    clearTimeout(this.settling)
    if (this.text === this.sent && this.sent !== this.base) { this.sent = this.base; this.put(this.base) }
  }
  takeTheirs = () => { const { theirs } = this; if (!theirs) return; this.theirs = null; this.base = this.sent = theirs.text; this.put(theirs.text); this.set({ stale: false, save: 'saved' }) }
  keepMine = () => { const { theirs } = this; if (!theirs) return; this.theirs = null; this.base = this.sent = theirs.text; this.set({ stale: false }); return this.flush() }
  stop() { clearTimeout(this.timer); clearTimeout(this.settling) }
}

export class Store {
  site: SiteView
  private sources = new Map<string, Source>()
  constructor(site: SiteView) { this.site = site }
  private has = (key: string) => (key.startsWith('/') ? this.site.files.some(f => f.path === key) : key === 'header' || key === 'footer' || this.site.pages.some(p => p.id === key))
  of(key: string): Source {
    const known = this.sources.get(key)
    if (known) return known
    const source = new Source(this, key)
    this.sources.set(key, source)
    source.hear()
    return source
  }
  sync(site: SiteView) {
    this.site = site
    for (const [key, source] of this.sources) if (this.has(key)) source.hear(); else this.drop(key)
  }
  drop(key: string) { this.sources.get(key)?.stop(); this.sources.delete(key) }
  move(from: string, to: string) { const source = this.sources.get(from); if (!source) return; this.sources.delete(from); source.key = to; this.sources.set(to, source); if (languageOf(from) !== languageOf(to)) source.dispatch({ effects: languageEffect(source) }) }
  get unsaved() { return [...this.sources.values()].some(s => s.unsaved) }
  flush = () => Promise.all([...this.sources.values()].map(s => (s.unsaved && !s.status.stale ? s.flush() : null))).then(() => {})
}
let kept: Store | null = null
export const storeOf = (site: SiteView): Store => (kept?.site.id === site.id ? kept : (kept = new Store(site)))
