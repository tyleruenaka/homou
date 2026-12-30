import { ChevronRight, Images, Layers, Palette, PanelsTopLeft, Plus, X, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { SitePage, SiteView } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useForms } from '@/features/forms/data'
import { useIsMobile } from '@/hooks/use-mobile'
import { useWide } from '@/hooks/use-wide'
import { api, qs, showError } from '@/lib/api'
import { useCalendars, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { sayUndo } from './act'
import { Address } from './address'
import { PageBones } from './bones'
import { Canvas, type Fillers } from './canvas'
import './canvas.css'
import { EditorContext, useCanvas, useEditor, type Editor, type PanelKey } from './context'
import type { Draft } from './draft'
import { quote } from './html'
import { Inspector, Nothing } from './inspector'
import { labelOf, Overlay } from './overlay'
import { AddPanel } from './panels/add'
import { LookPanel } from './panels/look'
import { OutlinePanel } from './panels/outline'
import { PagesPanel } from './panels/pages'
import { PicturesPanel } from './panels/pictures'
import { inSection } from './parts'
import { uploadPicture } from './pictures'
import { isWords, kindOf, type Component, type Device } from './types'
import { Walk } from './walk'

const PANELS: { key: PanelKey; label: string; icon: LucideIcon; body: () => ReactNode }[] = [
  { key: 'add', label: 'Add', icon: Plus, body: () => <AddPanel /> },
  { key: 'pages', label: 'Pages', icon: PanelsTopLeft, body: () => <PagesPanel /> },
  { key: 'look', label: 'Look', icon: Palette, body: () => <LookPanel /> },
  { key: 'outline', label: 'Outline', icon: Layers, body: () => <OutlinePanel /> },
  { key: 'pictures', label: 'Pictures', icon: Images, body: () => <PicturesPanel /> },
]
const LARGE = 1100, PHONE = 390, BOTH = 1290, TIGHT = 860
const NO_CALENDAR = '<div class="grid min-h-48 w-full place-items-center rounded-lg border border-dashed border-border bg-muted p-6 text-center"><div><p class="font-medium">You have no calendar yet</p><p class="mt-1 text-sm text-muted-foreground">Make one under Settings, Calendars. Then people book a time right here.</p></div></div>'
async function headCss(siteId: string, head: string) {
  const parts = [...new DOMParser().parseFromString(head, 'text/html').querySelectorAll('style, link[rel=stylesheet][href^="/"]')]
  return (await Promise.all(parts.map(el => (el.tagName === 'STYLE' ? el.textContent! : api.get<{ text: string }>(`/sites/${siteId}/file${qs({ path: el.getAttribute('href')!.split('?')[0] })}`).then(f => f.text, () => ''))))).join('\n')
}
type Props = { site: SiteView; page: SitePage; draft: Draft; device: Device; panel: PanelKey | null; onPanel: (panel: PanelKey | null) => void; onPage: (id: string) => void; onCode: () => void }

export default function Design({ site, page, draft, device, panel, onPanel, onPage, onCode }: Props) {
  const box = useRef<HTMLDivElement>(null), [canvas, setCanvas] = useState<Canvas | null>(null), [place, setPlace] = useState<number | null>(null), { data: calendars } = useCalendars(), env = useRef({ site, page, onCode, calendars }), frame = page.settings.frame, bare = !!page.settings.ownStyles
  env.current = { site, page, onCode, calendars }
  const upload = useCallback(async (files: File[]) => { const made = await Promise.allSettled(files.map(f => uploadPicture(env.current.site.id, f))); for (const r of made) if (r.status === 'rejected') showError(r.reason); return made.flatMap(r => (r.status === 'fulfilled' ? [r.value.path] : [])) }, [])
  useEffect(() => {
    const { site } = env.current, made: Canvas = new Canvas(box.current!, draft, {
      siteId: site.id, facts: site.facts, frame, bare,
      embed: async (kind, attrs) => kind === 'booking' && !attrs.id && env.current.calendars?.length === 0 ? NO_CALENDAR : api.post<{ html: string }>(`/sites/${site.id}/embed`, { kind, attrs }).then(r => r.html),
      fillers: () => api.get<Fillers>(`/sites/${site.id}/fillers`),
      onCode: () => env.current.onCode(),
      onFiles: (files, on, at) => void upload(files.filter(f => f.type.startsWith('image/'))).then(paths => {
        if (on && paths[0]) made.setPicture(on, paths[0])
        else if (paths.length) made.insert(inSection(paths.length > 1 ? `<div data-slot="items" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">${paths.map(p => `<figure data-slot="item"><img src="${quote(p)}" alt="" loading="lazy" class="aspect-[4/3] w-full rounded-2xl object-cover"></figure>`).join('')}</div>` : `<img src="${quote(paths[0])}" alt="" loading="lazy" class="w-full rounded-2xl">`), at?.at ?? made.sections().length)
      }),
    })
    setCanvas(made)
    return () => { setCanvas(null); made.destroy() }
  }, [draft, upload, frame, bare])
  useEffect(() => { if (!canvas) return; canvas.device = device; canvas.shifted(); if (canvas.state.selected) canvas.arrive(canvas.state.selected) }, [canvas, device])
  useEffect(() => canvas?.setLanguage(site.settings.language), [canvas, site.settings.language])
  const menu = site.pages.filter(p => p.settings.inMenu).map(p => p.name + p.path).join()
  useEffect(() => { canvas?.redrawEmbeds('menu') }, [canvas, menu])
  const heads = site.settings.head + page.settings.head, { data: forms } = useForms(), shape = forms?.map(f => f.id + f.updatedAt).join()
  useEffect(() => { let here = true; void headCss(site.id, heads).then(css => { if (here) canvas?.setHead(css) }); return () => { here = false } }, [canvas, site.id, heads])
  useEffect(() => { canvas?.redrawEmbeds('form') }, [canvas, shape])
  useEffect(() => { canvas?.redrawEmbeds('booking') }, [canvas, calendars?.length])
  const openPanel = useCallback((next: PanelKey | null) => { if (next !== 'add') setPlace(null); onPanel(next) }, [onPanel])

  const askAi = useCallback(async (on: Component, ask: string) => {
    if (!canvas) return
    canvas.stop()
    canvas.setBusy(on, true)
    try {
      const { html, said } = await api.post<{ html: string; said: string }>(`/sites/${site.id}/write`, { pageId: page.id, html: canvas.htmlOf(on), ask })
      if (canvas.gone || !on.parent()) return void toast('Nothing was changed', { description: 'What AI worked on is not on the page any more.' })
      const made = canvas.replace(on, html)
      if (made) canvas.flash(made)
      sayUndo(draft, said || 'AI changed it')
    } catch (err) { showError(err) } finally { if (!canvas.gone) canvas.setBusy(on, false) }
  }, [canvas, draft, site.id, page.id])
  const value = useMemo<Editor | null>(() => canvas && { site, page, draft, canvas, device, panel, openPanel, place, setPlace, goTo: onPage, showCode: onCode, askAi, upload }, [site, page, draft, canvas, device, panel, openPanel, place, onPage, onCode, askAi, upload])
  return <EditorContext value={value!}><Frame editor={value} panel={panel} openPanel={openPanel}><Stage device={device} box={box} canvas={canvas} /></Frame></EditorContext>
}

function Rail({ panel, onOpen, className }: { panel: PanelKey | null; onOpen: (panel: PanelKey | null) => void; className?: string }) {
  return <nav aria-label="Tools" className={className}>{PANELS.map(p => <button key={p.key} type="button" aria-pressed={panel === p.key} onClick={() => onOpen(panel === p.key ? null : p.key)} className="flex h-13 w-full flex-col items-center justify-center gap-1 rounded-lg text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-foreground"><p.icon className="size-4.5" />{p.label}</button>)}</nav>
}
const SIDE = 'hidden w-16 shrink-0 flex-col gap-1 border-r p-1.5 md:flex', BOTTOM = 'flex shrink-0 gap-1 border-t p-1 md:hidden'

function Frame({ editor, panel, openPanel, children }: { editor: Editor | null; panel: PanelKey | null; openPanel: (panel: PanelKey | null) => void; children: ReactNode }) {
  const canvas = editor?.canvas ?? null, state = useCanvas(canvas), { selected } = state, isMobile = useIsMobile(), root = useRef<HTMLDivElement>(null), roomy = useWide(root, BOTH), tight = !useWide(root, TIGHT) && !isMobile
  const [closed, setClosed] = usePref('site_settings_closed', false), [sheet, setSheet] = useState(false), open = PANELS.find(p => p.key === panel), chosen = selected?.parent() ? selected : null, side = !tight && !closed
  useEffect(() => canvas?.onPick(() => { const now = canvas.state.selected; if (panel && !isMobile && !roomy && (tight || !closed) && !(panel === 'pictures' && now && kindOf(now) === 'image')) openPanel(null) }), [canvas, roomy, tight, closed, isMobile, panel, openPanel])

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    const target = e.target as HTMLElement, c = state.selected, command = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
    if (!editor || !canvas || document.querySelector('[role=dialog],[role=menu],[role=alertdialog],[role=listbox]')) return
    if (target.closest?.('input,textarea,select,[contenteditable=true]')) return
    const run = (fn: () => void) => { e.preventDefault(); fn() }, { draft, setPlace } = editor
    if (state.editing && !command) return e.key === 'Escape' ? run(canvas.stop) : e.key === 'Backspace' || (e.key.length === 1 && e.key !== ' ' && !e.altKey) ? run(() => canvas.write(state.editing!, e.key)) : undefined
    if (command && key === 'z') return run(e.shiftKey ? draft.redo : draft.undo)
    if (command && key === 'y') return run(draft.redo)
    if (command && key === 's') return run(() => void draft.flush().then(() => toast('Saved', { id: 'saved', description: 'Everything is saved by itself while you work.' }), showError))
    if (e.key === '/' && !command) return run(() => openPanel('add'))
    if (e.key === 'Escape') return run(() => { if (editor.place !== null) setPlace(null); else if (c) canvas.select(canvas.up(c)); else if (panel) openPanel(null) })
    if (!c) return
    const kind = kindOf(c)!, fixed = kind === 'header' || kind === 'footer'
    if (command && key === 'd' && !fixed) return run(() => canvas.copy(c))
    if ((e.key === 'Delete' || e.key === 'Backspace') && !command && !fixed) return run(() => { canvas.remove(c); sayUndo(draft, `Deleted: ${labelOf(c)}`) })
    if (e.altKey && e.key.startsWith('Arrow') && !fixed) { const on = kind === 'item' ? c : canvas.topOf(c); return run(() => canvas.move(on, e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1)) }
    if (e.key === 'Enter' && isWords(kind) && !command) return run(() => canvas.edit(c))
    if (e.key.length === 1 && e.key !== ' ' && !command && !e.altKey && canvas.writes(c)) return run(() => canvas.write(c, e.key))
  }
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on) }, [])

  const close = () => { if (tight) setSheet(false); else setClosed(true) }, over = 'absolute inset-y-0 z-30 shadow-xl', settings = editor && (chosen ? <Inspector on={chosen} onClose={close} /> : <Nothing onClose={close} />), column = 'flex w-75 shrink-0 flex-col bg-background'
  const body = editor && open && <><div className="flex h-10 shrink-0 max-md:h-12 items-center justify-between border-b pr-1.5 pl-3"><h2 className="text-[13px] font-medium">{open.label}</h2><Button variant="ghost" size="icon-xs" aria-label="Close" className="text-muted-foreground max-md:hidden" onClick={() => openPanel(null)}><X /></Button></div>{open.body()}</>
  return (
    <div ref={root} className="relative flex h-full max-md:flex-col">
      <Rail panel={panel} onOpen={openPanel} className={SIDE} />
      {!isMobile && (open || (side && !roomy)) && <aside aria-label={open?.label ?? 'Settings'} className={cn(column, 'border-r', tight && `left-16 ${over}`)}>{open ? body : settings}</aside>}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">{children}</div>
        {editor && <Trail />}
        {state.ready && <><Address /><Walk /></>}
      </div>
      {!isMobile && (tight ? editor && sheet && !panel : side && roomy) && <aside aria-label="Settings" className={cn(column, 'border-l', tight && `right-0 ${over}`)}>{settings}</aside>}
      <Rail panel={panel} onOpen={openPanel} className={BOTTOM} />
      {isMobile && <Sheet open={!!body} onOpenChange={o => { if (!o) openPanel(null) }}><SheetContent side="bottom" className="h-[70svh] gap-0"><SheetTitle className="sr-only">{open?.label}</SheetTitle><SheetDescription className="sr-only">Changes save by themselves.</SheetDescription>{body}</SheetContent></Sheet>}
      {(isMobile || (tight ? !sheet && !panel : closed)) && selected && !(isMobile && state.editing) && <Button size="sm" variant="outline" className="absolute right-3 bottom-26 z-20 bg-popover shadow-md md:bottom-11 dark:bg-popover" onClick={() => { if (isMobile || tight) return setSheet(true); setClosed(false); if (!roomy) openPanel(null) }}>Change</Button>}
      {isMobile && selected && <Sheet open={sheet} onOpenChange={setSheet}><SheetContent side="bottom" className="h-[70svh] gap-0 [&>button]:hidden"><SheetTitle className="sr-only">Settings</SheetTitle><SheetDescription className="sr-only">Changes save by themselves.</SheetDescription><Inspector on={selected} onClose={() => setSheet(false)} /></SheetContent></Sheet>}
    </div>
  )
}

function Trail() {
  const { canvas, page } = useEditor(), { selected } = useCanvas(canvas), trail = selected?.parent() ? canvas.trail(selected) : []
  return (
    <nav aria-label="Where you are" className="flex h-8 shrink-0 items-center gap-0.5 overflow-x-auto border-t px-2 text-xs text-muted-foreground [scrollbar-width:none]">
      <button type="button" className="shrink-0 rounded-sm px-1.5 py-0.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => canvas.select(null)}>{page.name}</button>
      {trail.map((c, i) => <span key={c.cid} className="flex shrink-0 items-center gap-0.5"><ChevronRight aria-hidden className="size-3 opacity-60" /><button type="button" aria-current={i === trail.length - 1 || undefined} onMouseEnter={() => canvas.hover(c)} onMouseLeave={() => canvas.hover(null)} onClick={() => canvas.select(c, true)} className="rounded-sm px-1.5 py-0.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-current:font-medium aria-current:text-foreground">{labelOf(c)}</button></span>)}
      {!selected && <span className="ml-1 truncate max-sm:hidden">Click anything on the page to change it</span>}
    </nav>
  )
}

function Stage({ device, box, canvas }: { device: Device; box: React.RefObject<HTMLDivElement | null>; canvas: Canvas | null }) {
  const area = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: 0, h: 0 }), edge = 12
  useLayoutEffect(() => { const el = area.current!, look = new ResizeObserver(() => setSize({ w: el.clientWidth - edge * 2, h: el.clientHeight - edge * 2 })); look.observe(el); return () => look.disconnect() }, [])
  const width = device === 'phone' ? PHONE : Math.max(size.w, LARGE), scale = size.w > 0 ? Math.min(1, size.w / width) : 1, height = device === 'phone' ? Math.min(size.h / scale, 844) : size.h / scale
  useEffect(() => { canvas?.shifted() }, [canvas, width, scale, height])
  return (
    <div ref={area} data-stage onMouseDown={e => { if (e.target === e.currentTarget) canvas?.select(null) }} onMouseLeave={() => canvas?.setPlace(null)} className="absolute inset-0 overflow-hidden bg-muted/60">
      <div className="site-canvas absolute overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-border" style={{ width, height: Math.max(0, height), left: edge + Math.max(0, (size.w - width * scale) / 2), top: edge, transform: `scale(${scale})`, transformOrigin: '0 0' }}><div ref={box} className="absolute inset-0" /></div>
      <Waiting canvas={canvas} />
      {canvas && <Overlay />}
    </div>
  )
}
function Waiting({ canvas }: { canvas: Canvas | null }) { return canvas ? <Hidden canvas={canvas} /> : <PageBones /> }
const Hidden = ({ canvas }: { canvas: Canvas }) => (useCanvas(canvas).ready ? null : <PageBones />)
