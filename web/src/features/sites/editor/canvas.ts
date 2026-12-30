import grapesjs, { type Component, type Editor } from 'grapesjs'
import { isRtl, type Facts, type SiteTheme } from '@shared/sites'
import { siteCompiler, wordsOf } from '@shared/site-kit/css'
import { pictureSvg } from '@shared/site-kit/pictures'
import { fontFaces, themeCss } from '@shared/site-kit/theme'
import { unfilled, type Unfilled } from '@shared/site-kit/unfilled'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../data'
import type { Doc, Draft } from './draft'
import { chunksOf, escape, isFact, keptAs, neat, piecesOf, reveal, same, type Chunk } from './html'
import { classesOf, isEmbed, isPart, isWords, kindOf, type Box, type Device, type Kind, type Place } from './types'

const FRAME = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'"></head><body></body></html>`
const OURS = `html{scroll-behavior:auto!important}body{cursor:default;user-select:none;-webkit-user-select:none}[data-host]{display:contents}main[data-host]{display:block}main[data-host]:empty{min-height:60vh}
a,button,summary,label,input,textarea,select{cursor:default}[data-writes] *{cursor:text}input,textarea,select,iframe{pointer-events:none}:focus{outline:none!important}[contenteditable=true]{cursor:text;user-select:text;-webkit-user-select:text}
:is(h1,h2,h3,h4,h5,h6,p,blockquote,figcaption,li,a[data-slot]):empty::before{content:"Write something";opacity:.45}
.hf-many .hf-step~.hf-step{display:none}[data-homou]{min-height:1rem}[data-homou] *{pointer-events:none!important}[data-homou][data-wait]{min-height:9rem;border-radius:.75rem;background:color-mix(in oklab,currentColor 6%,transparent)}
.code-box{display:block;box-sizing:border-box;padding:1rem;text-align:center;font:500 14px/1.5 ui-sans-serif,system-ui,sans-serif;color:#71717a;background:#f4f4f5;border:1px dashed #d4d4d8;border-radius:8px}`
const visible = (c: Component) => { const el = c.getEl(); return el?.nodeType === 1 && el.getClientRects().length > 0 }
const HOSTS = ['header', 'html', 'footer'] as const
type Host = (typeof HOSTS)[number]
export type CanvasState = { ready: boolean; selected: Component | null; hovered: Component | null; editing: Component | null; place: Place | null; fresh: Component | null; busy: readonly Component[]; drop: Component | null; marks: number }
export type Env = { siteId: string; facts: Facts; frame: boolean; bare: boolean; embed: (kind: string, attrs: Record<string, string>) => Promise<string>; fillers: () => Promise<Fillers>; onFiles: (files: File[], on: Component | null, place: Place | null) => void; onCode: () => void }
export type Mark = 'bold' | 'italic'
export type Fillers = { form: { id: string; name: string } | null; calendar: { slug: string; name: string } | null }

export class Canvas {
  readonly editor: Editor
  state: CanvasState = { ready: false, selected: null, hovered: null, editing: null, place: null, fresh: null, busy: [], drop: null, marks: 0 }
  device: Device = 'computer'
  carried: string | null = null
  frame!: HTMLIFrameElement
  private box: HTMLElement
  private draft: Draft
  private env: Env
  private listeners = new Set<() => void>()
  private shifts = new Set<() => void>()
  private owners = new WeakMap<Element, Component>()
  private sources = new WeakMap<Component, string>()
  private gaps = new WeakMap<Component, string>()
  private dirty = new Set<Host>()
  private hosts = {} as Record<Host, Component>
  private known = new Set<string>()
  private build: ((words: string[]) => string) | null = null
  private sheets = {} as Record<'site' | 'theme' | 'head' | 'own' | 'ours', HTMLStyleElement>
  private theme: SiteTheme
  private painting = 0
  private shifting = 0
  private styled = false
  private fact: keyof Facts | null = null
  private range: Range | null = null
  private opened = ''
  private wrote = false
  private watcher: ResizeObserver
  private embeds = new Map<string, Promise<string> | string>()
  private holes: Component[] | null = null
  gone = false
  private head = ''
  private language = 'en'
  private picks = new Set<() => void>()

  constructor(box: HTMLElement, draft: Draft, env: Env) {
    this.box = box
    this.draft = draft
    this.env = env
    this.theme = draft.doc.theme
    this.watcher = new ResizeObserver(() => this.shifted())
    this.editor = grapesjs.init({
      container: box, height: '100%', width: '100%', telemetry: false, cssIcons: '', storageManager: false, noticeOnUnload: false, protectedCss: '', baseCss: ' ', showToolbar: false, showDevices: false, nativeDnD: false, defaultCommand: 'rest', multipleSelection: false,
      panels: { defaults: [] }, blockManager: { custom: true }, styleManager: { custom: true }, traitManager: { custom: true }, layerManager: { custom: true }, selectorManager: { custom: true }, assetManager: { custom: true }, richTextEditor: { custom: true }, modal: { custom: true },
      keymaps: { defaults: {} }, undoManager: { trackSelection: false }, canvas: { frameContent: FRAME, extHl: true }, plugins: [editor => { editor.Commands.add('rest', { run() {}, stop() {} }); this.addTypes(editor) }],
    })
    this.editor.on('canvas:frame:load:body', ({ el }: { el: HTMLIFrameElement }) => { this.frame = el; this.start() })
    draft.show = doc => this.show(doc)
  }
  destroy() {
    this.stop()
    this.gone = true
    this.draft.show = () => {}
    clearTimeout(this.painting)
    cancelAnimationFrame(this.shifting)
    this.watcher.disconnect()
    this.editor.destroy()
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.state
  point = () => { for (const fn of this.picks) fn() }
  onPick = (fn: () => void) => { this.picks.add(fn); return () => { this.picks.delete(fn) } }
  onShift = (fn: () => void) => { this.shifts.add(fn); return () => { this.shifts.delete(fn) } }
  private set(patch: Partial<CanvasState>) {
    if (Object.entries(patch).every(([k, v]) => Object.is(this.state[k as keyof CanvasState], v))) return
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }
  shifted = () => { cancelAnimationFrame(this.shifting); this.shifting = requestAnimationFrame(() => { for (const fn of this.shifts) fn() }) }

  private addTypes(editor: Editor) {
    const me = this, usual = editor.Components.getType('default')!, drawing = editor.Components.getType('svg')!
    const made = (View: any) => ({
      updateAttributes(this: any) {
        const folds = this.el.tagName === 'DETAILS' && this.rendered, open = folds && this.el.open
        View.prototype.updateAttributes.call(this)
        for (const [name, value] of Object.entries<string>(this.model.getAttributes())) if (name.startsWith('data-kept-') && !/^data-kept-(on|href)/.test(name)) this.el.setAttribute(name.slice(10), me.shown(name.slice(10), value))
        if (folds) this.el.open = open
      },
      onRender(this: any, { el, model }: { el: HTMLElement; model: Component }) {
        me.owners.set(el, model)
        const kind = kindOf(model)
        if (kind === 'code') me.drawCode(el, model)
        else if (isEmbed(kind)) void me.drawEmbed(el, model)
        if (el.tagName === 'IMG') { el.addEventListener('load', me.shifted); (el as HTMLImageElement).loading = 'eager' }
      },
    })
    const model = { defaults: { draggable: false, droppable: false, editable: false, resizable: false, highlightable: false, stylable: false, traits: [] } }
    editor.Components.addType('piece', { extend: 'default', isComponent: () => false, model, view: { ...made(usual.view), tagName(this: any) { return kindOf(this.model) === 'code' ? 'div' : this.model.get('tagName') } } } as any)
    editor.Components.addType('drawing', { extend: 'svg', isComponent: () => false, model, view: made(drawing.view) } as any)
  }
  private drawCode(el: HTMLElement, model: Component) {
    const code = decodeURIComponent(model.getAttributes()['data-code'] ?? ''), quiet = /^<(style|link|meta|base)/i.test(code) || (/^<script/i.test(code) && model.parent() !== this.hosts.html)
    if (/^<style/i.test(code) && this.sheets.own) this.sheets.own.textContent += code.replace(/^<style[^>]*>|<\/style\s*>$/gi, '')
    el.classList.toggle('code-box', !quiet)
    el.hidden = quiet
    el.textContent = quiet ? '' : code.replace(/^<div data-own[^>]*>|<\/div>$/g, '').trim() ? `Own code${/https?:\/\/(?:www\.)?([^/"'\s:]+)/.exec(code)?.[1].replace(/^/, ' from ') ?? ''}` : 'Your code goes here'
  }
  private async drawEmbed(el: HTMLElement, model: Component) {
    const attrs = Object.fromEntries(Object.entries(model.getAttributes()).filter(([k]) => k.startsWith('data-') && k !== 'data-homou').map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, x: string) => x.toUpperCase()), String(v)])), kind = kindOf(model)!, key = JSON.stringify([kind, attrs])
    if (this.holes && !attrs.id && (kind === 'form' || kind === 'booking')) { this.holes.push(model); el.dataset.wait = ''; return }
    const fill = (html: string) => { el.innerHTML = html; if (html) delete el.dataset.wait; this.paint(html); this.shifted() }, known = this.embeds.get(key)
    if (typeof known === 'string') return fill(known)
    if (kind !== 'menu' && !el.firstChild) el.dataset.wait = ''
    const job = known ?? this.env.embed(kind, attrs)
    this.embeds.set(key, job)
    const html = await job.catch(() => null)
    if (this.embeds.get(key) === job) { if (html === null) this.embeds.delete(key); else this.embeds.set(key, html) }
    if (!this.gone && el.isConnected) fill(html ?? '')
  }
  redrawEmbeds(kind?: Kind) {
    this.embeds.clear()
    if (this.state.ready) this.editor.getWrapper()?.onAll((c: Component) => { const el = c.getEl(); if (el && isEmbed(kindOf(c)) && (!kind || kindOf(c) === kind)) void this.drawEmbed(el, c) })
  }

  private shown(name: string, value: string): string {
    const one = (src: string) => {
      const pic = /^\/_homou\/pic\/([\w-]+)\.svg/.exec(src)
      return pic ? `data:image/svg+xml,${encodeURIComponent(pictureSvg(pic[1], this.theme.colors))}` : src.startsWith('/') && !src.startsWith('//') ? mediaUrl(this.env.siteId, src) : src
    }
    return name === 'srcset' ? value.split(',').map(part => { const [src, ...size] = part.trim().split(/\s+/); return [one(src), ...size].join(' ') }).join(', ') : name === 'src' || name === 'poster' ? one(value) : name === 'style' ? this.inCss(value) : value
  }
  private inCss = (css: string) => css.replace(/url\((['"]?)(\/[^'"()]+)\1\)/g, (_, _q, src: string) => `url("${this.shown('src', src)}")`)
  setLanguage(language: string) {
    this.language = language
    if (this.frame) Object.assign(this.page.documentElement, { lang: language, dir: isRtl(language) ? 'rtl' : 'ltr' })
    this.shifted()
  }
  get page() { return this.frame?.contentDocument as Document }
  get view() { return this.frame.contentWindow! }

  private start() {
    const doc = this.page
    for (const key of ['site', 'theme', 'head', 'own', 'ours'] as const) this.sheets[key] = doc.head.appendChild(doc.createElement('style'))
    this.sheets.ours.textContent = OURS + Object.entries(this.env.facts).map(([key, value]) => (value ? '' : `[data-fact=${key}]{opacity:.4}`)).join('')
    this.setHead(this.head)
    this.setLanguage(this.language)
    this.editor.UndoManager.stop()
    this.editor.getWrapper()!.components(HOSTS.map(host => ({ type: 'piece', tagName: host === 'html' ? 'main' : 'div', kind: null, attributes: { 'data-host': host } })) as any)
    HOSTS.forEach((host, i) => { this.hosts[host] = this.editor.getWrapper()!.components().at(i) })
    this.listen(doc)
    void siteCompiler().then(build => {
      if (this.gone) return
      this.build = build
      this.show(this.draft.doc)
      this.paintNow()
      this.watcher.observe(doc.body)
      this.watcher.observe(this.frame)
      this.set({ ready: true })
    })
  }
  show = (doc: Doc) => {
    if (!this.build) return
    const { selected } = this.state, path = selected && this.pathOf(selected), top = this.view.scrollY
    this.stop()
    this.setTheme(doc.theme)
    for (const host of HOSTS) this.fill(host, host === 'html' || this.env.frame ? doc[host] : '')
    this.dirty.clear()
    this.view.scrollTo(0, top)
    const again = path && this.along(path)
    this.set({ selected: again && kindOf(again) ? again : null, hovered: null, place: null, marks: this.state.marks + 1 })
    this.shifted()
  }
  private fill(host: Host, html: string) {
    const list = this.hosts[host].components(), now = chunksOf(html, this.env.facts), old = [...list.models] as Component[]
    let a = 0, z = 0
    while (a < Math.min(old.length, now.length) && same(this.sourceOf(old[a]), now[a].source)) a++
    while (z < Math.min(old.length, now.length) - a && same(this.sourceOf(old[old.length - 1 - z]), now[now.length - 1 - z].source)) z++
    for (const c of old.slice(a, old.length - z)) c.remove()
    this.add(this.hosts[host], now.slice(a, now.length - z), a)
    now.forEach((chunk, i) => { this.sources.set(list.at(i), chunk.source); this.gaps.set(list.at(i), chunk.gap ?? '') })
    this.paint(html)
  }
  private add(parent: Component, chunks: Chunk[], index: number): Component[] {
    if (!chunks.length) return []
    parent.append(chunks.map(c => c.def) as any, { at: index })
    return chunks.map(({ source }, i) => { const made = parent.components().at(index + i); if (source) this.sources.set(made, source); return made })
  }
  private pathOf(c: Component): number[] { const path: number[] = []; for (let at: Component | undefined = c; at?.parent(); at = at.parent()) path.unshift(at.index()); return path }
  private along(path: number[]) { let c: Component | undefined = this.editor.getWrapper(); for (const i of path) c = c?.components().at(i); return c }

  private setTheme(theme: SiteTheme) {
    if (theme === this.theme && this.sheets.theme.textContent) return
    this.theme = theme
    this.sheets.theme.textContent = this.env.bare ? ' ' : fontFaces(theme, at('/api/sites/fonts')) + themeCss(theme)
    for (const img of this.page.querySelectorAll('img[data-kept-src^="/_homou/pic/"]')) img.setAttribute('src', this.shown('src', img.getAttribute('data-kept-src')!))
  }
  previewTheme = (theme: SiteTheme | null) => { if (this.build) this.setTheme(theme ?? this.draft.doc.theme) }
  private paint(html: string) {
    const fresh = wordsOf(html).filter(w => !this.known.has(w))
    if (!fresh.length) return
    for (const w of fresh) this.known.add(w)
    clearTimeout(this.painting)
    this.painting = window.setTimeout(this.paintNow, 0)
  }
  private paintNow = () => {
    clearTimeout(this.painting)
    this.painting = 0
    if (this.gone || !this.build || this.env.bare) return
    this.sheets.site.textContent = this.inCss(this.build([...this.known]))
    this.shifted()
  }
  setHead(css: string) { this.head = css; if (this.sheets.head) this.sheets.head.textContent = this.inCss(css) }

  private hostOf(c: Component): Host { for (let at: Component | undefined = c; at; at = at.parent()) { const host = HOSTS.find(h => this.hosts[h] === at); if (host) return host } return 'html' }
  topOf(c: Component): Component { let at = c; for (let up = at.parent(); up && !HOSTS.some(h => this.hosts[h] === up); up = up.parent()) at = up; return at }
  isTop = (c: Component) => c.parent() === this.hosts.html
  private sourceOf(c: Component): string {
    const known = this.sources.get(c)
    if (known !== undefined) return known
    const html = neat(c.toHTML())
    this.sources.set(c, html)
    return html
  }
  htmlOf = (c: Component) => (c.parent() && this.topOf(c) === c ? this.sourceOf(c) : reveal(c.toHTML()))
  changed(c: Component | Host, key = '') {
    if (typeof c !== 'string') this.sources.delete(this.topOf(c))
    this.dirty.add(typeof c === 'string' ? c : this.hostOf(c))
    const patch: Partial<Doc> = {}
    for (const host of this.dirty) patch[host] = (this.hosts[host].components().models as Component[]).map((one, i) => `${i ? this.gaps.get(one) || '\n\n' : ''}${this.sourceOf(one)}`).join('')
    this.paint(Object.values(patch).join(' '))
    this.draft.edit(patch, key)
    this.set({ marks: this.state.marks + 1 })
    this.shifted()
  }

  sections = () => (this.state.ready ? [...this.hosts.html.components().models] as Component[] : [])
  private numbered = () => this.sections().filter(c => !['comment', 'textnode'].includes(c.get('type')!))
  numberOf(c: Component): string { const top = this.topOf(c), host = this.hostOf(top); return host === 'html' ? String(this.numbered().indexOf(top) + 1) : host }
  byNumber = (number: string): Component | undefined => (number === 'header' || number === 'footer' ? this.part(number) : this.numbered()[Number(number) - 1])
  part = (host: 'header' | 'footer') => (this.state.ready ? this.hosts[host].components().at(0) as Component | undefined : undefined)
  writes = (c: Component | null): c is Component => !!c && isWords(kindOf(c)) && !c.components().length
  owner(el: Element | null): Component | null {
    let c: Component | undefined
    for (let at = el; at && !c; at = at.parentElement) c = this.owners.get(at)
    while (c && !kindOf(c)) c = c.parent()
    const fold = el?.closest('summary'), asked = fold && !fold.contains(c?.getEl() ?? null) && this.owners.get(fold), words = asked && this.within(asked, this.writes)
    if (words) return words
    for (let at = c; at; at = at.parent()) if (kindOf(at) === 'social') return at
    return c ?? null
  }
  up(c: Component): Component | null { let at = c.parent(); while (at && !kindOf(at)) at = at.parent(); return at ?? null }
  trail(c: Component): Component[] { const out = [c]; for (let at = this.up(c); at; at = this.up(at)) out.unshift(at); return out }
  within(c: Component, fits: (c: Component) => boolean): Component | null { let found: Component | null = null; c.onAll((one: Component) => { if (!found && one !== c && fits(one)) found = one }); return found }

  select = (c: Component | null, scroll = false) => {
    if (this.state.editing && this.state.editing !== c) this.stop()
    for (let el = c?.getEl() ?? null; el; el = el.parentElement) this.open(el, c!.getEl()!)
    if (this.state.ready) for (const menu of this.page.querySelectorAll<HTMLDetailsElement>('details[data-menu][open]')) if (!c?.getEl() || !menu.contains(c.getEl()!)) menu.open = false
    this.set({ selected: c })
    if (c && scroll) this.reach(c)
    this.shifted()
  }
  private open(el: Element, keep: Element) {
    if (el.tagName !== 'DETAILS' || (el as HTMLDetailsElement).open) return
    const top = keep.getBoundingClientRect().top
    ;(el as HTMLDetailsElement).open = true
    this.view.scrollBy(0, keep.getBoundingClientRect().top - top)
  }
  private missing: { marks: number; all: Unfilled[] } = { marks: -1, all: [] }
  unfilled(): Unfilled[] {
    const { marks, ready } = this.state
    if (ready && this.missing.marks !== marks) this.missing = { marks, all: HOSTS.flatMap(host => unfilled(this.hosts[host].getEl()!)) }
    return this.missing.all
  }
  private under(el: Element): number { const bar = this.part('header')?.getEl(); return bar && !bar.contains(el) && this.view.getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0 }
  rectOn(el: Element): (Box & { whole: boolean }) | null {
    if (!el.isConnected || !el.getClientRects().length) return null
    const { left, top, bottom, width } = el.getBoundingClientRect(), from = Math.max(top, this.under(el))
    return bottom > from ? { ...this.boxed({ left, top: from, width, height: bottom - from }), whole: from === top } : null
  }
  hover = (c: Component | null) => this.set({ hovered: c })
  setPlace = (place: Place | null) => this.set({ place })
  reach(c: Component) {
    const el = c.getEl()
    if (!el) return
    const bar = this.part('header')?.getEl(), top = bar && !bar.contains(el) && this.view.getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0, r = el.getBoundingClientRect(), room = this.view.innerHeight - top, tall = r.height > room * 0.8, y = r.top - top
    if (y >= 0 && (y + r.height <= room || (tall && y < room * 0.3))) return
    this.view.scrollTo({ top: this.view.scrollY + y - (tall ? 0 : (room - r.height) / 2), behavior: 'smooth' })
  }

  arrive(c: Component) {
    if (this.painting) this.paintNow()
    requestAnimationFrame(() => this.reach(c))
    setTimeout(() => { if (this.state.selected === c) this.reach(c) }, 800)
  }

  insert(html: string, index: number): Component | null {
    const taken = this.sections().map(c => this.attr(c, 'id')), chunks = chunksOf(html.replace(/^(\s*<[^>]*?) id="([^"]*)"/, (all, start: string, id: string) => (taken.includes(id) ? start : all)), this.env.facts)
    if (!chunks.length) return null
    const made = this.filled(key => { const all = this.add(this.hosts.html, chunks, Math.min(index, this.hosts.html.components().length)); this.changed('html', key); return all }), first = made.find(c => kindOf(c)) ?? made[0]
    this.select(first)
    this.flash(first)
    this.arrive(first)
    return first
  }
  addInside(html: string, near: Component | null): Component | null {
    const chunks = piecesOf(html, this.env.facts)
    let after = near && (isPart(kindOf(near)) || this.topOf(near) !== near) ? near : null
    while (after && (isEmbed(kindOf(this.up(after))) || isWords(kindOf(this.up(after))))) after = this.up(after)
    const bar = !!after && this.hostOf(after) === 'header', pair = kindOf(after) === 'button' && chunks[0].def.kind === 'button'
    if (after && !isPart(kindOf(after)) && !pair && !bar) while (this.inRow(after) && !isPart(kindOf(after.parent())) && after.parent()!.parent()) after = after.parent()!
    if (bar || (pair && this.inRow(after!))) chunks[0].def.classes = chunks[0].def.classes!.filter(c => !/^m[ty]-/.test(c))
    const inside = after && (isPart(kindOf(after)) || ['box', 'item'].includes(kindOf(after)!)) ? this.innerOf(after) : null, parent = inside ?? after?.parent()
    if (!after || !parent) return null
    const menu = inside && bar ? inside.components().models.findIndex((c: Component) => this.attr(c, 'data-menu') !== undefined) : -1
    const made = this.filled(key => { const [one] = this.add(parent, chunks, menu >= 0 ? menu : inside ? inside.components().length : after.index() + 1); this.changed(one, key); return one })
    this.select(made)
    this.flash(made)
    this.arrive(made)
    return made
  }
  private filled<T>(add: (key: string) => T): T {
    const holes: Component[] = this.holes = [], key = `fill:${Date.now()}`, made = add(key)
    this.holes = null
    if (holes.length) void this.env.fillers().catch(() => null).then(found => {
      if (!this.gone) for (const c of holes) { const id = kindOf(c) === 'form' ? found?.form?.id : found?.calendar?.slug, el = c.getEl(); if (!el?.isConnected) continue; if (id) this.setAttrs(c, { 'data-id': id }, key); else void this.drawEmbed(el, c) }
    })
    return made
  }
  private inRow(c: Component): boolean {
    const el = c.parent()?.getEl()
    if (!el || ['item', 'box', 'section'].includes(kindOf(c) ?? '')) return false
    const { display, flexDirection, gridTemplateColumns } = this.view.getComputedStyle(el)
    return (display.endsWith('flex') && flexDirection.startsWith('row')) || (display.endsWith('grid') && gridTemplateColumns.split(' ').length > 1)
  }
  private innerOf(c: Component): Component { const only = c.components().models.filter((x: Component) => x.get('type') === 'piece'); return isPart(kindOf(c)) && only.length === 1 && !kindOf(only[0]) ? only[0] : c }
  put(parent: Component, html: string): Component { const [made] = this.add(parent, piecesOf(html, this.env.facts), parent.components().length); this.changed(made); return made }
  drop(c: Component) { const parent = c.parent()!; c.remove(); this.changed(parent) }
  flash(c: Component) { this.set({ fresh: c }); setTimeout(() => { if (this.state.fresh === c) this.set({ fresh: null }) }, 1200) }

  replace(c: Component, html: string, key = ''): Component | null {
    const parent = c.parent(), chunks = this.topOf(c) === c ? chunksOf(html, this.env.facts) : piecesOf(html, this.env.facts)
    if (!parent || !chunks.length) return null
    const index = c.index(), was = this.state.selected === c, host = this.hostOf(c)
    if (this.state.editing) this.stop()
    c.remove()
    const first = this.filled(fill => { const made = this.add(parent, chunks, index), one = made.find(m => kindOf(m)) ?? made[0]; if (parent === this.hosts[host]) this.changed(host, key || fill); else this.changed(one, key || fill); return one })
    if (was) this.select(first)
    return first
  }
  private whole(c: Component): Component { const up = c.parent(); return up?.get('tagName') === 'a' && up.components().length === 1 ? up : c }
  private core(c: Component): Component { const only = c.components().at(0) as Component | undefined; return c.get('tagName') === 'a' && c.components().length === 1 && only && ['icon', 'image'].includes(kindOf(only)!) ? only : c }
  remove(one: Component) {
    const c = this.whole(one), parent = c.parent()!, host = this.hostOf(c), index = c.index(), beside = kindOf(c) === 'item' || this.isTop(c)
    if (this.state.editing) this.stop()
    c.remove()
    if (parent === this.hosts[host]) this.changed(host); else this.changed(parent)
    const next = beside ? parent.components().at(Math.min(index, parent.components().length - 1)) as Component | undefined : undefined
    this.select(next && kindOf(next) ? next : kindOf(parent) ? parent : this.up(parent))
  }
  copy(one: Component): Component | null {
    const c = this.whole(one), parent = c.parent()!, html = this.htmlOf(c).replace(/^(<[^>]*?) id="[^"]*"/, '$1'), top = this.topOf(c) === c
    const chunks = top ? chunksOf(html, this.env.facts) : piecesOf(html, this.env.facts)
    const made = this.add(parent, chunks, c.index() + 1)[0], core = this.core(made)
    if (top) this.changed(this.hostOf(made)); else this.changed(made)
    this.select(core)
    this.flash(core)
    this.arrive(core)
    return core
  }
  private beside(c: Component, step: number): Component | undefined {
    const list = c.parent()?.components().models as Component[] | undefined
    if (!list) return undefined
    for (let i = c.index() + step; i >= 0 && i < list.length; i += step) if (!['comment', 'textnode'].includes(list[i].get('type')!) && visible(list[i])) return list[i]
  }
  canMove = (c: Component, step: number) => !!this.beside(this.whole(c), step)
  sideways(one: Component): boolean {
    const c = this.whole(one), a = c.getEl()?.getBoundingClientRect()
    return !!a && [-1, 1].some(step => { const b = this.beside(c, step)?.getEl()?.getBoundingClientRect(); return !!b && Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2 })
  }
  fills(section: Component, c: Component): boolean {
    const el = c.getEl(), a = el?.getBoundingClientRect(), b = section.getEl()?.getBoundingClientRect()
    return !!a && !!b && a.width >= b.width * 0.95 && a.height >= b.height * 0.95 && this.view.getComputedStyle(el!).position === 'absolute'
  }
  tone = (c: Component, name: string) => { const el = c.getEl(); return el ? this.view.getComputedStyle(el).getPropertyValue(`--site-${name}`) : '' }
  even = (list: Component) => /(^|\s|:)grid-cols-\d/.test(classesOf(list)) && !list.components().models.some((c: Component) => /(col|row)-span/.test(classesOf(c)))
  move(one: Component, step: number) {
    const c = this.whole(one), other = this.beside(c, step)
    if (other) this.moveTo(c, other.index() + (step > 0 ? 1 : 0))
  }
  moveTo(c: Component, index: number) {
    const parent = c.parent()!
    if (this.state.editing) this.stop()
    c.move(parent, { at: index })
    if (parent === this.hosts.html) this.changed('html'); else this.changed(c)
    this.select(this.core(c))
    this.arrive(c)
  }

  attr = (c: Component, name: string): string | undefined => { const all = c.getAttributes({ noClass: true }); return all[name] ?? all[`data-kept-${name}`] }
  setAttrs(c: Component, attrs: Record<string, string | null>, key = '') {
    const all: Record<string, any> = { ...c.get('attributes') }
    for (const [name, value] of Object.entries(attrs)) { delete all[name]; delete all[`data-kept-${name}`]; if (value !== null) all[keptAs(name, value)] = value }
    c.set('attributes', all)
    this.changed(c, key)
    const el = c.getEl()
    if (el && kindOf(c) === 'code') this.drawCode(el, c)
    if (el && isEmbed(kindOf(c))) void this.drawEmbed(el, c)
  }
  setClasses(c: Component, classes: string, key = '') {
    this.paint(classes)
    c.setClass(classes.split(/\s+/).filter(Boolean))
    this.changed(c, key)
  }
  setPicture(c: Component, src: string, alt?: string) { const ready = src.startsWith('/_homou/pic/'); this.setAttrs(c, { src, srcset: null, sizes: null, 'data-stand-in': ready ? '' : null, ...(alt ? { alt } : !ready && this.attr(c, 'data-stand-in') !== undefined && { alt: '' }) }) }
  setIcon(c: Component, name: string, body: string) {
    c.set('content', body)
    this.setAttrs(c, { 'data-icon': name, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  }
  setTag(c: Component, tag: string) { this.replace(c, this.htmlOf(c).replace(/^<[\w-]+/, `<${tag}`).replace(/<\/[\w-]+>\s*$/, `</${tag}>`)) }
  setBusy(c: Component, on: boolean) { this.set({ busy: on ? [...this.state.busy, c] : this.state.busy.filter(b => b !== c) }) }

  edit = (c: Component, point?: { x: number; y: number }, words = '') => {
    const el = c.getEl(), doc = this.page
    if (this.state.editing === c || !this.writes(c) || !el) return
    this.stop()
    this.select(c)
    this.fact = (this.attr(c, 'data-fact') ?? null) as keyof Facts | null
    this.styled = /<[^<>]+ style=/.test(c.get('content') ?? '')
    el.contentEditable = 'true'
    el.focus({ preventScroll: true })
    doc.execCommand('styleWithCSS', false, 'false')
    const picked = doc.getSelection()!, spot = point && doc.caretRangeFromPoint?.(point.x, point.y)
    if (spot && el.contains(spot.startContainer)) { picked.removeAllRanges(); picked.addRange(spot) } else { picked.selectAllChildren(el); if (!el.textContent || point) picked.collapseToEnd() }
    const part = words && [...el.childNodes].find(n => n.nodeType === 3 && n.textContent!.includes(words))
    if (part) { const at = part.textContent!.indexOf(words); picked.setBaseAndExtent(part, at, part, at + words.length) }
    el.addEventListener('input', this.typed)
    this.opened = el.innerHTML
    this.wrote = false
    this.set({ editing: c })
  }
  append(c: Component) { this.edit(c); this.page.getSelection()?.collapseToEnd() }
  write(c: Component, key: string) {
    if (this.state.editing !== c) this.append(c)
    c.getEl()!.focus({ preventScroll: true })
    if (key === 'Backspace') this.page.execCommand('delete'); else this.page.execCommand('insertText', false, key)
  }
  private written(el: HTMLElement): string {
    const copy = el.cloneNode(true) as HTMLElement
    if (!this.styled) for (const one of copy.querySelectorAll<HTMLElement>('[style], font')) {
      const { fontWeight, fontStyle } = one.style, kept = [fontWeight && (Number(fontWeight) >= 600 || fontWeight === 'bold' ? 'font-bold' : 'font-normal'), fontStyle && (fontStyle === 'italic' ? 'italic' : 'not-italic')].filter(Boolean)
      one.removeAttribute('style')
      if (kept.length) one.className = cn(one.className, kept)
      else if (one.matches('font, span:not([class])')) one.replaceWith(...one.childNodes)
    }
    for (const one of copy.querySelectorAll('[data-fact]')) if (!isFact(one, this.env.facts)) one.removeAttribute('data-fact')
    for (const a of copy.querySelectorAll('a:not([class])')) a.className = 'underline underline-offset-4'
    return copy.innerHTML.replace(/(?<!&nbsp;|\s|<br>)(?:&nbsp;|\s|<br>)+$/, '')
  }
  private typed = () => {
    const c = this.state.editing, el = c?.getEl()
    if (!c || !el) return
    this.wrote = true
    this.set({ hovered: null, place: null })
    c.set('content', this.written(el), { silent: true })
    const { fact } = this, { 'data-fact': _, ...rest } = c.get('attributes') as Record<string, string>, text = el.textContent!.trim()
    if (fact && text) {
      const same = isFact(el, this.env.facts), value = same ? this.env.facts[fact] : text
      c.set('attributes', { ...rest, ...(same && { 'data-fact': fact }), ...(rest.href && value && (fact === 'phone' ? { href: `tel:${value.replace(/[^+\d]/g, '')}` } : fact === 'email' ? { href: `mailto:${value}` } : {})) }, { silent: true })
    }
    this.changed(c, `text:${c.cid}`)
  }
  stop = () => {
    const c = this.state.editing, el = c?.getEl()
    if (!c) return
    this.range = null
    this.set({ editing: null })
    if (!el) return
    el.removeEventListener('input', this.typed)
    el.removeAttribute('contenteditable')
    el.innerHTML = c.get('content') ?? ''
    this.page?.getSelection()?.removeAllRanges()
  }
  picked(): Range | null { const s = this.page.getSelection(), el = this.state.editing?.getEl(); return s?.rangeCount && el?.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : null }
  keepRange = () => { this.range = this.picked()?.cloneRange() ?? null }
  restoreRange = () => { const s = this.page.getSelection(); this.state.editing?.getEl()?.focus({ preventScroll: true }); if (this.range && s) { s.removeAllRanges(); s.addRange(this.range) } }
  has = (mark: Mark) => { try { return !!this.state.editing && this.page.queryCommandState(mark) } catch { return false } }
  run(mark: Mark) { this.page.execCommand(mark); this.typed() }
  linkHere(): HTMLAnchorElement | null { const at = (this.range ?? this.picked())?.startContainer, el = at?.nodeType === 1 ? at as Element : at?.parentElement, a = el?.closest('a') ?? null; return a && a !== this.state.editing?.getEl() && this.state.editing?.getEl()?.contains(a) ? a : null }
  setLink(href: string | null) {
    this.restoreRange()
    const known = this.linkHere(), s = this.page.getSelection()!
    if (known) { const all = this.page.createRange(); all.selectNodeContents(known); s.removeAllRanges(); s.addRange(all) }
    else if (s.isCollapsed) s.selectAllChildren(this.state.editing!.getEl()!)
    if (href) this.page.execCommand('createLink', false, href); else this.page.execCommand('unlink')
    this.typed()
    this.keepRange()
  }
  colorWords(name: string): boolean {
    const range = this.picked(), el = this.state.editing?.getEl()
    if (!range || range.collapsed || range.toString().trim() === el?.textContent?.trim()) return false
    const around = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer as Element : range.commonAncestorContainer.parentElement!
    if (around !== el && around.tagName === 'SPAN' && around.textContent === range.toString()) { if (name) around.className = name; else around.replaceWith(...around.childNodes) }
    else if (name) { const span = this.page.createElement('span'); span.className = name; span.append(range.extractContents()); range.insertNode(span); const s = this.page.getSelection()!; s.selectAllChildren(span) }
    this.typed()
    return true
  }

  private listen(doc: Document) {
    const target = (e: Event) => (e.target as Node).nodeType === 1 ? e.target as Element : (e.target as Node).parentElement
    const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void) => doc.addEventListener(type, fn, { capture: true })
    let down: { on: Component | null; was: boolean } = { on: null, was: false }, finger = false
    on('mousemove', e => {
      const c = e.buttons ? null : this.owner(target(e)), own = !!c && c === this.state.editing
      this.hover(own ? null : c)
      this.setPlace(e.buttons || own ? null : this.placeAt(e.clientY))
      doc.documentElement.toggleAttribute('data-writes', this.writes(c))
    })
    on('pointerdown', e => { finger = e.pointerType === 'touch' })
    doc.documentElement.addEventListener('mouseleave', () => this.hover(null))
    on('mousedown', e => {
      const c = this.owner(target(e)), { editing } = this.state
      if (editing && c === editing) return
      if (!finger && !e.button && this.writes(c)) { if (!c.getEl()!.contains(target(e))) e.preventDefault(); this.edit(c, { x: e.clientX, y: e.clientY }); return this.point() }
      e.preventDefault()
      this.view.focus()
      down = { on: c, was: c === this.state.selected }
      if (editing) this.stop()
    })
    on('click', e => {
      e.preventDefault()
      const c = this.owner(target(e))
      if (this.state.editing) return
      if (c && c === down.on && down.was && isWords(kindOf(c))) return this.edit(c, { x: e.clientX, y: e.clientY })
      this.select(c)
      this.point()
    })
    on('dblclick', e => { const c = this.owner(target(e)); if (c && !this.state.editing) { if (kindOf(c) === 'code') this.env.onCode(); else this.edit(c, { x: e.clientX, y: e.clientY }) } })
    on('submit', e => e.preventDefault())
    on('keyup', e => { if (e.key === ' ' && target(e)?.closest('summary')) e.preventDefault() })
    on('selectionchange', () => { if (this.state.editing) this.shifted() })
    on('paste', e => {
      const c = this.state.editing
      if (!c) return
      e.preventDefault()
      const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r/g, '').trim(), flat = kindOf(c) !== 'text'
      doc.execCommand('insertHTML', false, escape(flat ? text.replace(/\s*\n\s*/g, ' ') : text).replace(/\n/g, '<br>'))
    })
    on('drop', e => {
      e.preventDefault()
      const files = [...e.dataTransfer?.files ?? []], place = this.state.place, c = this.owner(target(e)), carried = this.carried
      this.set({ drop: null, place: null })
      this.carried = null
      if (carried) this.insert(carried, place?.at ?? this.sections().length)
      else if (files.length) this.env.onFiles(files, c && kindOf(c) === 'image' ? c : null, place)
    })
    on('dragover', e => {
      e.preventDefault()
      const c = this.owner(target(e)), picture = !this.carried && c && kindOf(c) === 'image' ? c : null
      this.set({ drop: picture, place: picture ? null : this.placeAt(e.clientY, true), hovered: null })
    })
    on('dragleave', e => { if (!e.relatedTarget) this.set({ drop: null, place: null }) })
    this.view.addEventListener('scroll', () => { this.shifted(); if (this.state.place) this.setPlace(null) }, { passive: true })
    on('keydown', e => this.key(e))
  }
  private key(e: KeyboardEvent) {
    const c = this.state.editing, command = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
    const on = this.state.selected
    if (!c && this.writes(on) && !command && !e.altKey && (e.key === 'Enter' || (e.key.length === 1 && ![' ', '/'].includes(e.key)))) { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); return this.edit(on) } return this.append(on) }
    if (!c) { if ((command && ['z', 'd', 's', 'k', 'j', 'y'].includes(key)) || ['Backspace', '/'].includes(e.key) || (e.altKey && e.key.startsWith('Arrow'))) e.preventDefault(); return }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.stop(); return }
    if (command && ['s', 'k', 'j'].includes(key)) return e.preventDefault()
    if (command && key === 'z' && c.getEl()!.innerHTML === this.opened && !(e.shiftKey && this.wrote)) { e.preventDefault(); this.stop(); (e.shiftKey ? this.draft.redo : this.draft.undo)() }
    if (command && key === 'd') { e.preventDefault(); this.copy(c) }
    if (command && ['b', 'i', 'u'].includes(key)) { e.preventDefault(); if (key === 'b') this.run('bold'); if (key === 'i') this.run('italic') }
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      e.stopPropagation()
      if (kindOf(c) !== 'text' && !e.shiftKey) return this.stop()
      if (c.get('tagName') === 'li' && !e.shiftKey) return this.nextLine(c)
      this.page.execCommand('insertLineBreak')
      return
    }
    e.stopPropagation()
  }
  private nextLine(c: Component) {
    const el = c.getEl()!, range = this.picked()
    if (!range) return
    range.deleteContents()
    const rest = this.page.createRange()
    rest.selectNodeContents(el)
    rest.setStart(range.endContainer, range.endOffset)
    const cut = this.page.createElement('div')
    cut.append(rest.extractContents())
    this.typed()
    const { id: _, ...attributes } = c.get('attributes') as Record<string, string>
    this.stop()
    const next = this.add(c.parent()!, [{ source: '', def: { type: 'piece', tagName: 'li', kind: 'text', attributes, classes: c.getClasses(), content: cut.innerHTML } }], c.index() + 1)[0]
    this.changed(next)
    this.edit(next)
    this.page.getSelection()!.collapse(next.getEl()!, 0)
  }

  get scale() { return this.frame.getBoundingClientRect().width / (this.frame.offsetWidth || 1) }
  rectOf(c: Component): Box | null {
    const el = c.getEl()
    if (!el?.isConnected || !visible(c)) return null
    return this.boxed(el.getBoundingClientRect())
  }
  private boxed(r: { left: number; top: number; width: number; height: number }): Box {
    const f = this.frame.getBoundingClientRect(), o = this.box.parentElement!.parentElement!.getBoundingClientRect(), s = this.scale
    return { left: f.left - o.left + r.left * s, top: f.top - o.top + r.top * s, width: r.width * s, height: r.height * s }
  }
  frameBox = () => this.boxed({ left: 0, top: 0, width: this.view.innerWidth, height: this.view.innerHeight })
  places(): Place[] {
    const all = this.sections().filter(visible).map(c => ({ c, r: c.getEl()!.getBoundingClientRect() }))
    return all.length ? [{ at: all[0].c.index(), y: all[0].r.top }, ...all.map(({ c, r }) => ({ at: c.index() + 1, y: r.bottom }))] : []
  }
  private placeAt(y: number, anywhere = false): Place | null {
    const near = this.places().map(p => ({ ...p, off: Math.abs(p.y - y) })).sort((a, b) => a.off - b.off)[0]
    return near && (anywhere || near.off * this.scale < 16) ? { at: near.at, y: near.y } : null
  }
  lineAt = (y: number) => this.boxed({ left: 0, top: y, width: this.view.document.documentElement.clientWidth, height: 0 })
}
