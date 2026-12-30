import { Check, ChevronDown, Code, Copy, Download, Ellipsis, Eye, History, Monitor, MonitorPlay, PanelsTopLeft, Plus, Power, Redo2, ScanSearch, Settings, Settings2, Smartphone, Trash2, Undo2, ChartNoAxesColumn } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { SiteView } from '@shared/sites'
import { Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { api, showError } from '@/lib/api'
import { keys } from '@/lib/keys'
import { at } from '@/lib/place'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { previewUrl } from '../data'
import { HistoryDialog } from '../history'
import { useSiteActs } from '../list'
import { openPreview, PublishButton } from '../publish'
import { ScanDialog } from '../scan'
import type { PanelKey } from './context'
import { draftOf, leaveDraft } from './draft'
import { EditorBones, PageBones } from './bones'
import type { Device } from './types'

const Design = lazy(() => import('./design')), CodeView = lazy(() => import('../code/code')), Visitors = lazy(() => import('../visitors')), SiteSettings = lazy(() => import('../settings'))
export const BACK = { to: '/sites', label: 'Websites' }
const VIEWS = [{ key: 'design', label: 'Design', icon: PanelsTopLeft }, { key: 'code', label: 'Code', icon: Code }, { key: 'visitors', label: 'Visitors', icon: ChartNoAxesColumn }, { key: 'settings', label: 'Settings', icon: Settings }] as const
type View = (typeof VIEWS)[number]['key']
const PANEL_KEYS: readonly PanelKey[] = ['add', 'pages', 'look', 'outline', 'pictures']

export function Screen({ site }: { site: SiteView }) {
  const [params, setParams] = useSearchParams(), navigate = useNavigate(), may = useMe()?.rights.setup !== false, isMobile = useIsMobile()
  const page = site.pages.find(p => p.id === params.get('page')) ?? site.pages.find(p => p.path === '/') ?? site.pages[0], view: View = may ? VIEWS.find(v => v.key === params.get('view'))?.key ?? 'design' : 'visitors', panel = PANEL_KEYS.find(p => p === params.get('panel')) ?? null, looking = params.has('preview') || (!may && params.get('view') !== 'visitors')
  const draft = useMemo(() => draftOf(site, page), [site.id, page.id]), state = useSyncExternalStore(draft.subscribe, draft.snapshot), [device, setDevice] = useState<Device>(isMobile ? 'phone' : 'computer'), [history, setHistory] = useState(false), [scan, setScan] = useState(false)
  useEffect(() => draft.adopt(site, page), [draft, site, page])
  useEffect(() => {
    const now = () => { if (document.visibilityState === 'hidden') void draft.flush().catch(() => {}) }, warn = (e: BeforeUnloadEvent) => { if (draft.unsaved) { void draft.flush().catch(() => {}); e.preventDefault() } }
    document.addEventListener('visibilitychange', now); window.addEventListener('beforeunload', warn)
    return () => { document.removeEventListener('visibilitychange', now); window.removeEventListener('beforeunload', warn); void draft.flush().catch(showError).finally(() => leaveDraft(draft)) }
  }, [draft])

  const put = useCallback((patch: Record<string, string | null>, replace = true) => setParams(p => { for (const [k, v] of Object.entries(patch)) if (v === null) p.delete(k); else p.set(k, v); return p }, { replace }), [setParams])
  const settled = useCallback(async (then: () => void) => { try { await draft.flush(); then() } catch (err) { if (!draft.state.stale) showError(err) } }, [draft])
  const go = useCallback((next: View) => void settled(() => put({ view: next === 'design' ? null : next, preview: null, panel: null, about: null, new: null, section: null }, false)), [settled, put])
  const goTo = useCallback((id: string) => void settled(() => put({ page: site.pages.find(p => p.path === '/')?.id === id ? null : id, about: null, new: null, section: null, ...(isMobile && { panel: null }) }, false)), [settled, put, site.pages, isMobile])
  const setPanel = useCallback((next: PanelKey | null) => put({ panel: next, ...(next !== 'pages' && { about: null, new: null }) }), [put])
  const savedFirst = (e: MouseEvent) => {
    const button = (e.target as Element).closest('button')
    if (!button || !draft.unsaved) return
    e.preventDefault()
    e.stopPropagation()
    void settled(() => button.click())
  }
  const preview = () => void settled(() => put({ preview: looking ? null : '1' }))

  const copy = () => void settled(() => void api.post<SiteView>(`/sites/${site.id}/copy`).then(made => { toast.success(`"${made.name}" is ready`); void navigate(`/sites/${made.id}`) }, showError))
  const acts = useSiteActs(), remove = async () => { await draft.flush().catch(() => {}); await acts.remove(site, () => void navigate(BACK.to)) }
  const bar = useRef<HTMLElement>(null), wide = useWide(bar, 800), some = useWide(bar, 540), design = view === 'design', editing = design && !looking
  const switcher = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="-ml-2 max-w-52 min-w-0 px-2 text-[15px] font-semibold tracking-tight"><span className="truncate">{page.name}</span><ChevronDown className="text-muted-foreground" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[70vh] w-60 overflow-y-auto" onCloseAutoFocus={e => e.preventDefault()}>
        {site.pages.map(p => <DropdownMenuItem key={p.id} onSelect={() => goTo(p.id)}><Check className={cn(p.id !== page.id && 'invisible')} /><span className="min-w-0 flex-1 truncate">{p.name}</span><span className="max-w-24 truncate text-xs text-muted-foreground">{p.path === '/' ? 'Home' : p.path}</span></DropdownMenuItem>)}
        {may && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => put({ view: null, panel: 'pages', new: 'page', about: null })}><Plus />Add page</DropdownMenuItem><DropdownMenuItem onSelect={() => put({ view: null, panel: 'pages', about: page.id, new: null })}><Settings2 />Page settings</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const shown = may ? VIEWS : [{ ...VIEWS[0], label: 'Website' }, VIEWS[2]], open: View = !may && looking ? 'design' : view
  const views = <div role="tablist" aria-label="Show" className="flex shrink-0 items-center rounded-lg bg-muted p-0.5">{shown.map(v => <button key={v.key} type="button" role="tab" aria-selected={open === v.key} onClick={() => go(v.key)} className="h-7 rounded-md px-2.5 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-selected:bg-background aria-selected:font-medium aria-selected:text-foreground aria-selected:shadow-xs">{v.label}</button>)}</div>
  const title = <span className="flex min-w-0 items-center gap-3">{view === 'design' || view === 'code' ? switcher : <span className="truncate">{site.name}</span>}{wide && views}</span>
  const saved = <span aria-live="polite" className={cn('min-w-11 text-right text-xs text-muted-foreground', state.save !== 'failed' && !some && 'hidden')}>{state.stale ? 'Not saved' : state.save === 'failed' ? <button type="button" className="text-destructive hover:underline" onClick={() => void draft.flush().catch(showError)}>Not saved. Try again</button> : state.save === 'saving' ? 'Saving' : 'Saved'}</span>
  const both = <div role="group" aria-label="Show it as on" className="flex items-center rounded-lg bg-muted p-0.5">{([['computer', 'Computer', Monitor], ['phone', 'Phone', Smartphone]] as const).map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={device === key} aria-label={label} title={label} onClick={() => setDevice(key)} className="grid h-7 w-8 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"><Icon className="size-4" /></button>)}</div>
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {!wide && <>{shown.map(v => <DropdownMenuItem key={v.key} onSelect={() => go(v.key)}><v.icon />{v.label}{open === v.key && <Check className="ml-auto" />}</DropdownMenuItem>)}<DropdownMenuSeparator /></>}
        {editing && !some && <><DropdownMenuItem disabled={!state.canRedo} onSelect={draft.redo}><Redo2 />Redo</DropdownMenuItem><DropdownMenuItem onSelect={() => setDevice(device === 'phone' ? 'computer' : 'phone')}>{device === 'phone' ? <Monitor /> : <Smartphone />}{device === 'phone' ? 'Show it as on a computer' : 'Show it as on a phone'}</DropdownMenuItem><DropdownMenuSeparator /></>}
        {!some && may && <DropdownMenuItem onSelect={preview}><Eye />{looking ? 'Back to editing' : 'Preview'}</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => { void draft.flush().catch(() => {}); openPreview(site.id) }}><MonitorPlay />Preview in a new tab</DropdownMenuItem>
        {may && <><DropdownMenuItem onSelect={() => void settled(() => setHistory(true))}><History />History</DropdownMenuItem><DropdownMenuItem onSelect={() => void settled(() => setScan(true))}><ScanSearch />Texting approval check</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem onSelect={copy}><Copy />Duplicate</DropdownMenuItem></>}
        <DropdownMenuItem asChild><a href={at(`/api/sites/${site.id}/export`)} download onClick={() => void draft.flush().catch(() => {})}><Download />Download as ZIP</a></DropdownMenuItem>
        {may && <><DropdownMenuSeparator />{site.live && <DropdownMenuItem onSelect={() => void acts.offline(site)}><Power />Take offline</DropdownMenuItem>}<DropdownMenuItem variant="destructive" onSelect={() => void remove()}><Trash2 />Delete</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const actions = (
    <>
      {editing && saved}
      {editing && <><Button variant="ghost" size="icon-sm" aria-label="Undo" title={`Undo (${keys('⌘Z')})`} disabled={!state.canUndo} onClick={draft.undo}><Undo2 /></Button>{some && <Button variant="ghost" size="icon-sm" className="-ml-2" aria-label="Redo" title={`Redo (${keys('⇧⌘Z')})`} disabled={!state.canRedo} onClick={draft.redo}><Redo2 /></Button>}</>}
      {some && (design || looking) && !isMobile && both}
      {some && may && <Button variant={looking ? 'secondary' : 'ghost'} size="icon-sm" aria-pressed={looking} aria-label={looking ? 'Back to editing' : 'Preview'} title={looking ? 'Back to editing' : 'Preview, with everything working'} onClick={preview}><Eye /></Button>}
      {more}
      {may ? <span onClickCapture={savedFirst}><PublishButton site={site} /></span> : <PublishButton site={site} />}
    </>
  )
  const bones = <EditorBones panel={!!panel} />
  return (
    <Page title={title} back={BACK} actions={actions} bar={bar} flush>
      <div className="flex h-full flex-col">
        {state.stale && design && (
          <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-warning/10 px-4 py-2 text-[13px]">
            <span className="min-w-48 flex-1 text-pretty">This page was changed somewhere else a moment ago. What you did since is not saved.</span>
            <span className="flex gap-2"><Button size="xs" variant="outline" onClick={draft.takeTheirs}>Load the newer one</Button><Button size="xs" variant="outline" onClick={() => void draft.keepMine()?.catch(showError)}>Keep mine</Button></span>
          </div>
        )}
        <div className="min-h-0 flex-1">
          <Suspense fallback={design ? bones : null}>
            {looking ? <Preview key={page.id} siteId={site.id} path={page.path} device={device} />
              : view === 'design' ? <Design key={page.id} site={site} page={page} draft={draft} device={device} panel={panel} onPanel={setPanel} onPage={goTo} onCode={() => go('code')} />
              : view === 'code' ? <CodeView site={site} page={page} />
              : view === 'visitors' ? <div className="h-full overflow-auto"><Visitors site={site} /></div> : <div className="h-full overflow-auto"><SiteSettings site={site} /></div>}
          </Suspense>
        </div>
      </div>
      <HistoryDialog site={site} open={history} onOpenChange={setHistory} />
      <ScanDialog open={scan} onOpenChange={setScan} siteId={site.id} />
    </Page>
  )
}

function Preview({ siteId, path, device }: { siteId: string; path: string; device: Device }) {
  const [url, setUrl] = useState(''), [problem, setProblem] = useState(''), [loaded, setLoaded] = useState(false)
  useEffect(() => { let here = true; previewUrl(siteId).then(made => { if (here) setUrl(made.replace(/\/$/, '') + path) }, err => { if (here) setProblem(err instanceof Error ? err.message : 'The preview did not load') }); return () => { here = false } }, [siteId, path])
  return (
    <div className="relative flex h-full justify-center bg-muted/60 md:p-3">
      {!problem && !loaded && <PageBones />}
      {problem ? <p className="self-center text-muted-foreground">{problem}</p> : url && <iframe title="Preview of your website" src={url} sandbox="allow-scripts allow-popups allow-forms allow-modals" onLoad={() => setLoaded(true)} className={cn('h-full bg-white shadow-sm ring-1 ring-border md:rounded-lg', !loaded && 'invisible', device === 'phone' ? 'max-h-211 w-[390px] max-w-full' : 'w-full')} />}
    </div>
  )
}
