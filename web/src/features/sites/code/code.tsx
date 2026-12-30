import { AlignLeft, Code, Copy, Download, Ellipsis, Eye, FileImage, Files, PanelRight, Search, WrapText } from 'lucide-react'
import { runScopeHandlers } from '@uiw/react-codemirror'
import { useTheme } from 'next-themes'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { SiteFile, SitePage, SiteView } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { showError } from '@/lib/api'
import { fileSize } from '@/lib/format'
import { keys } from '@/lib/keys'
import { usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../data'
import { AskAi, useAsk } from './ask'
import { languageOf } from './editor'
import { Help } from './help'
import { LivePreview, type Device } from './live-preview'
import { Pane } from './pane'
import { storeOf, type Source } from './source'
import { FileTree } from './tree'

const BIG = 400_000
type Look = { tree: number; preview: number; shown: boolean; wrap: boolean; help: boolean; device: Device }
const USUAL: Look = { tree: 240, preview: 0, shown: true, wrap: true, help: false, device: 'computer' }

export default function CodeView({ site, page }: { site: SiteView; page: SitePage }) {
  const [params, setParams] = useSearchParams(), store = useMemo(() => storeOf(site), [site.id]), root = useRef<HTMLDivElement>(null)
  const [saved, save, pending] = usePref<Look>('site-code', USUAL), look = { ...USUAL, ...saved }, change = (patch: Partial<Look>) => save({ ...look, ...patch })
  const phone = useIsMobile(), roomy = useWide(root, 720) && !phone, beside = useWide(root, 1020), [filesOpen, setFilesOpen] = useState(false), [peek, setPeek] = useState(false), previewing = beside ? look.shown : peek
  const wanted = params.get('file'), file = site.files.find(f => f.path === wanted) ?? null, key = wanted === 'header' || wanted === 'footer' ? wanted : file?.path ?? page.id, source = store.of(key), was = useRef({ page: page.id, wanted }), asking = useAsk(site)
  useEffect(() => store.sync(site), [store, site])
  useEffect(() => {
    const before = was.current
    was.current = { page: page.id, wanted }
    if (before.page !== page.id && wanted && before.wanted === wanted) setParams(p => { p.delete('file'); return p }, { replace: true })
  }, [page.id, wanted, setParams])
  useEffect(() => {
    const flush = () => { void store.flush().catch(() => {}) }, hide = () => { if (document.visibilityState === 'hidden') flush() }
    const warn = (e: BeforeUnloadEvent) => { if (store.unsaved) { flush(); e.preventDefault() } }, press = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) flush() }
    const onKey = (e: KeyboardEvent) => { if (e.key.toLowerCase() !== 's' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return; e.preventDefault(); void store.flush().then(() => toast('It is saved', { id: 'code-saved', description: 'Everything here saves itself while you type.' }), showError) }
    document.addEventListener('visibilitychange', hide); window.addEventListener('beforeunload', warn); window.addEventListener('pointerdown', press, true); window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('beforeunload', warn); window.removeEventListener('pointerdown', press, true); window.removeEventListener('keydown', onKey); void store.flush().catch(showError) }
  }, [store])

  const open = useCallback((next: string) => {
    setFilesOpen(false); setPeek(false)
    const to = store.site.pages.find(p => p.id === next)
    setParams(p => { if (to || !/^(\/|header$|footer$)/.test(next)) { p.delete('file'); if (to?.path === '/') p.delete('page'); else p.set('page', next) } else p.set('file', next); return p }, { replace: true })
  }, [store, setParams])
  const insert = (code: string) => {
    const { view } = source
    if (!view) return
    const { from, to } = view.state.selection.main, indent = /^\s*/.exec(view.state.doc.lineAt(from).text)![0], text = code.replaceAll('\n', `\n${indent}`), at = text.indexOf('|')
    view.dispatch({ changes: { from, to, insert: text.replace('|', '') }, selection: { anchor: from + (at < 0 ? text.length : at) }, userEvent: 'input.type', scrollIntoView: true })
    setFilesOpen(false)
    view.focus()
  }

  const files = <><FileTree site={site} store={store} active={key} onOpen={open} className="flex-1" /><Help language={languageOf(key)} open={look.help} onOpen={help => change({ help })} onInsert={(!file || file.isText) && languageOf(key) !== 'text' && languageOf(key) !== 'js' ? insert : null} /></>
  const preview = <LivePreview siteId={site.id} path={file && /\.html?$/i.test(file.path) ? file.path : page.path} version={site.updatedAt} device={look.device} onDevice={device => change({ device })} />
  const editor = (
    <Editor key={key} asking={asking} source={source} file={file} site={site} page={page} look={look} onWrap={() => change({ wrap: !look.wrap })} previewing={previewing} onPreview={() => (beside ? change({ shown: !look.shown }) : setPeek(!peek))}
      lead={!roomy && <Button type="button" variant="ghost" size="sm" className="-ml-1 h-7 px-2" onClick={() => setFilesOpen(true)}><Files />Files</Button>}>{!beside && peek ? preview : null}</Editor>
  )
  const resize = () => { const width = (name: string) => root.current?.querySelector(`#${name}`)?.getBoundingClientRect().width; change({ tree: Math.round(width('code-files') ?? look.tree), preview: Math.round(width('code-preview') ?? look.preview) }) }
  return (
    <div ref={root} className="h-full min-h-0">
      {!roomy ? editor : !pending && (
        <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_, { isUserInteraction }) => { if (isUserInteraction) resize() }}>
          <ResizablePanel id="code-files" defaultSize={look.tree} minSize={190} maxSize={420} groupResizeBehavior="preserve-pixel-size"><div className="flex h-full flex-col">{files}</div></ResizablePanel>
          <ResizableHandle aria-label="Resize the files" />
          <ResizablePanel id="code-editor" minSize={340}>{editor}</ResizablePanel>
          {beside && look.shown && <ResizableHandle aria-label="Resize the preview" />}
          {beside && look.shown && <ResizablePanel id="code-preview" defaultSize={look.preview || '34%'} minSize={300} groupResizeBehavior="preserve-pixel-size">{preview}</ResizablePanel>}
        </ResizablePanelGroup>
      )}
      {asking.dialog}
      <Sheet open={filesOpen && !roomy} onOpenChange={setFilesOpen}>
        <SheetContent side="left" className="w-80 max-w-[85vw] gap-0 p-0 pt-10"><SheetTitle className="sr-only">Files</SheetTitle><SheetDescription className="sr-only">Pages, files, and how a page is made</SheetDescription>{files}</SheetContent>
      </Sheet>
    </div>
  )
}

function Editor({ asking, source, file, site, page, look, onWrap, previewing, onPreview, lead, children }: { asking: ReturnType<typeof useAsk>; source: Source; file: SiteFile | null; site: SiteView; page: SitePage; look: Look; onWrap: () => void; previewing: boolean; onPreview: () => void; lead: ReactNode; children: ReactNode }) {
  const state = useSyncExternalStore(source.subscribe, source.snapshot), dark = useTheme().resolvedTheme === 'dark', bar = useRef<HTMLDivElement>(null), wide = useWide(bar, 430), [anyway, setAnyway] = useState(false), [drawn, setDrawn] = useState(false)
  const name = source.key === 'header' || source.key === 'footer' ? `${source.key}.html` : file ? file.path.slice(1) : page.name, svg = !!file && /\.svg$/i.test(file.path), big = !!file && file.isText && file.size > BIG && !anyway, coding = (!file || file.isText) && !big && !drawn, language = languageOf(source.key)
  const find = () => { const { view } = source; if (!view) return; const mac = keys('⌘') === '⌘'; view.focus(); runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', keyCode: 70, metaKey: mac, ctrlKey: !mac }), 'editor') }
  const tidy = () => void source.tidy().catch(showError)
  const icon = (label: string, title: string, Icon: typeof Eye, act: () => void, pressed?: boolean) => <Button type="button" variant={pressed ? 'secondary' : 'ghost'} size="icon-sm" className="size-7" aria-label={label} title={title} aria-pressed={pressed} onClick={act}><Icon className="size-3.5" /></Button>
  return (
    <section aria-label="Code" className="flex h-full min-w-0 flex-col">
      <div ref={bar} className="flex h-10 shrink-0 items-center gap-1 border-b px-2 md:pl-3">
        {lead}
        <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="truncate text-[13px] font-medium">{name}</span>{coding && state.ready && <span aria-live="polite" className={cn('shrink-0 text-xs text-muted-foreground', state.save === 'failed' && 'text-destructive')}>{state.save === 'failed' ? 'Not saved' : state.save === 'saving' ? 'Saving' : 'Saved'}</span>}</span>
        {svg && icon(drawn ? 'Show the code' : 'Show the picture', drawn ? 'Show the code' : 'Show the picture', drawn ? Code : FileImage, () => setDrawn(!drawn))}
        {coding && !svg && language !== 'text' && <AskAi asking={asking} source={source} pageId={page.id} name={name} wide={wide} />}
        {coding && wide && <>{language !== 'text' && <Button type="button" variant="ghost" size="sm" className="h-7" title={`Indent it cleanly (${keys('⇧')}Alt+F)`} onClick={tidy}><AlignLeft />Format</Button>}{icon('Find', `Find and replace (${keys('⌘F')})`, Search, find)}{icon('Wrap long lines', 'Wrap long lines', WrapText, onWrap, look.wrap)}</>}
        {coding && !wide && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" className="size-7" aria-label="More for this file"><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">{language !== 'text' && <DropdownMenuItem onSelect={tidy}><AlignLeft />Format</DropdownMenuItem>}<DropdownMenuItem onSelect={() => setTimeout(find)}><Search />Find and replace</DropdownMenuItem><DropdownMenuItem onSelect={onWrap}><WrapText />{look.wrap ? 'Keep long lines on one line' : 'Wrap long lines'}</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        )}
        {icon(previewing ? 'Hide the preview' : 'Show the preview', previewing ? 'Hide the preview' : 'Show the preview', PanelRight, onPreview, previewing)}
      </div>
      {state.stale && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-warning/10 px-3 py-2 text-[13px]"><span className="min-w-48 flex-1 text-pretty">This was changed somewhere else a moment ago. What you did since is not saved.</span><span className="flex gap-2"><Button size="xs" variant="outline" onClick={source.takeTheirs}>Load the newer one</Button><Button size="xs" variant="outline" onClick={() => void source.keepMine()?.catch(showError)}>Keep mine</Button></span></div>
      )}
      {!state.stale && state.ready && state.problem && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-destructive/10 px-3 py-2 text-[13px]"><span className="min-w-48 flex-1 text-pretty">{state.problem}</span><Button size="xs" variant="outline" onClick={() => void source.flush().catch(showError)}>Try again</Button></div>}
      <div className="relative min-h-0 flex-1">
        {children && <div className="absolute inset-0 z-10 bg-background">{children}</div>}
        {file && !coding ? big ? <Big file={file} siteId={site.id} onOpen={() => setAnyway(true)} /> : <Shown file={file} siteId={site.id} />
          : state.ready ? <Pane source={source} dark={dark} wrap={look.wrap} />
          : state.problem ? <p className="p-6 text-center text-[13px] text-muted-foreground">{state.problem}. <button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={source.again}>Try again</button></p>
          : <div className="space-y-3 p-4 pl-12">{[60, 45, 70, 52, 38, 64].map((w, i) => <Skeleton key={i} className="h-3" style={{ width: `${w}%` }} />)}</div>}
      </div>
    </section>
  )
}

const Get = ({ file, siteId }: { file: SiteFile; siteId: string }) => <Button variant="outline" size="sm" asChild><a href={mediaUrl(siteId, file.path)} download={file.path.split('/').at(-1)}><Download />Download</a></Button>
function Big({ file, siteId, onOpen }: { file: SiteFile; siteId: string; onOpen: () => void }) {
  return <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center"><p className="max-w-sm text-[13px] text-pretty text-muted-foreground">This file has {fileSize(file.size)} of text. It works on your website as it is, but typing in it here can be slow.</p><div className="flex flex-wrap justify-center gap-2"><Button variant="outline" size="sm" onClick={onOpen}>Open it anyway</Button><Get file={file} siteId={siteId} /></div></div>
}
const BOARD = 'bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-size-[20px_20px]'
function Shown({ file, siteId }: { file: SiteFile; siteId: string }) {
  const src = `${mediaUrl(siteId, file.path)}?v=${file.updatedAt}`, [size, setSize] = useState(''), kind = file.mime.split('/')[0]
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 overflow-auto p-6">
      {kind === 'image' ? <img src={src} alt={file.path} onLoad={e => { if (!/svg/.test(file.mime)) setSize(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`) }} className={cn('min-h-0 max-w-full rounded-md object-contain', /svg/.test(file.mime) && 'min-h-40 min-w-40', BOARD)} />
        : kind === 'video' ? <video src={src} controls className="min-h-0 max-w-full rounded-md" /> : kind === 'audio' ? <audio src={src} controls /> : <p className="text-[13px] text-muted-foreground">This kind of file is not text, so there is nothing to edit here. It is on your website under its address.</p>}
      <p className="text-xs text-muted-foreground tabular-nums">{[size, fileSize(file.size)].filter(Boolean).join(' · ')}</p>
      <div className="flex flex-wrap justify-center gap-2"><Button variant="outline" size="sm" onClick={() => void navigator.clipboard.writeText(file.path).then(() => toast('Address copied'), showError)}><Copy />Copy address</Button><Get file={file} siteId={siteId} /></div>
    </div>
  )
}
