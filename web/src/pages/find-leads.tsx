import { FileSpreadsheet, ScanSearch, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { LeadSite } from '@shared/leads'
import { EmptyState, Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { macApp, tellApp, useSiteState } from '@/features/leads/app'
import { BesideButton, BrowserView } from '@/features/leads/browser-view'
import { bringIn, saveSites, useExports, useSites } from '@/features/leads/data'
import { ExportBar, ExportList } from '@/features/leads/exports'
import { PlatformView } from '@/features/leads/platform-view'
import { SiteBar } from '@/features/leads/site-bar'
import { AddSite, KnownSites, SiteTabs } from '@/features/leads/site-tabs'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { usePref } from '@/lib/queries'
import '@/features/leads/leads.css'

export default function FindLeadsPage() {
  const { data: sites, error, refetch } = useSites(), { rows: files } = useExports(), [params, setParams] = useSearchParams()
  const [last, keepLast, lastPending] = usePref('leads_site', ''), [adding, setAdding] = useState<'known' | 'own' | null>(null)
  const body = useRef<HTMLDivElement>(null), wide = useWide(body, 860)
  const set = (patch: Record<string, string | null>) => setParams(old => { const p = new URLSearchParams(old); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true })
  const site = sites?.find(s => s.id === params.get('site')) ?? sites?.find(s => s.id === last) ?? sites?.[0]
  // The address says which one is open, so Ask AI knows it too.
  const ready = !!sites && (!lastPending || params.has('site')), current = ready ? site?.id : undefined
  useEffect(() => { if (current && params.get('site') !== current) set({ site: current }) })
  useEffect(() => { if (sites) void tellApp({ do: 'keep', ids: sites.map(s => s.id) }) }, [sites])
  const select = (id: string) => { keepLast(id); set({ site: id }) }
  const add = async (s: LeadSite) => { const ok = await saveSites([...sites ?? [], s], true); if (ok) { setAdding(null); select(s.id) } return ok }
  const waiting = files?.filter(f => !f.seen) ?? [], open = params.get('exports'), showList = (id: string | null) => set({ exports: id })
  const loading = useSiteState(site?.id)?.loading

  const list = <ExportList marked={open} onClose={() => showList(null)} title={wide} />
  return (
    <Page title="Find leads" flush actions={ready && <Button variant="ghost" size="sm" aria-pressed={!!open} className="text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground" onClick={() => showList(open ? null : 'all')}><FileSpreadsheet />Exports{!!files?.length && <span className="font-normal tabular-nums">{files.length}</span>}</Button>}>
      <Drop className="flex h-full flex-col">
        {ready && site && (
          <div className="relative flex shrink-0 items-center border-b">
            <SiteTabs sites={sites} active={site.id} onSelect={select} onAdd={() => setAdding('known')} />
            {macApp ? <div className="flex min-w-60 flex-1 border-l max-md:min-w-48"><SiteBar site={site} /></div> : <BesideButton site={site} />}
            {macApp && loading && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden"><span className="block h-full w-1/3 animate-[lead-loading_1.2s_ease-in-out_infinite] motion-reduce:w-full motion-reduce:animate-none motion-reduce:opacity-40 bg-brand" /></span>}
          </div>
        )}
        <div ref={body} className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            {error && !sites ? <div className="grid flex-1 place-items-center"><EmptyState icon={ScanSearch} title="Your platforms did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState></div>
              : !ready ? <div className="flex-1" />
              : !site ? <Start onAdd={s => void add(s)} onOwn={() => setAdding('own')} />
              : macApp ? <PlatformView key={site.id} site={site} /> : <BrowserView key={site.id} site={site} quiet={waiting.length > 0} />}
            {waiting[0] && <ExportBar key={waiting[0].id} file={waiting[0]} more={waiting.length - 1} onList={() => showList(waiting[1]?.id ?? 'all')} />}
          </div>
          {wide && open && <aside aria-label="Exports" className="w-80 shrink-0 border-l">{list}</aside>}
        </div>
        <Sheet open={!wide && !!open} onOpenChange={o => { if (!o) showList(null) }}><SheetContent className="gap-0 p-0" aria-describedby={undefined}><SheetHeader className="border-b"><SheetTitle>Exports</SheetTitle></SheetHeader><div className="min-h-0 flex-1">{!wide && open && list}</div></SheetContent></Sheet>
        <AddSite sites={sites ?? []} open={!!adding} own={adding === 'own'} onOpenChange={o => { if (!o) setAdding(null) }} onAdd={add} />
      </Drop>
    </Page>
  )
}

function Start({ onAdd, onOwn }: { onAdd: (site: LeadSite) => void; onOwn: () => void }) {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-6 p-4 md:p-6">
        <div className="mx-auto max-w-xl space-y-1.5 text-center"><h2 className="text-lg font-medium tracking-tight text-balance">Where do you look for leads?</h2><p className="text-sm text-pretty text-muted-foreground">{macApp ? 'Pick your platform and work in it right here, with your own account there.' : 'Pick your platform, with your own account there. In the Homou app it opens right here, in a browser next to the CRM.'} Lists you export can go straight into an automation.</p></div>
        <KnownSites sites={[]} onAdd={onAdd} />
        <Button variant="ghost" size="sm" className="self-center text-muted-foreground" onClick={onOwn}>Use another one</Button>
      </div>
    </div>
  )
}
/** A list can be dropped anywhere on the page. */
function Drop({ className, children }: { className?: string; children: React.ReactNode }) {
  const [over, setOver] = useState(false), depth = useRef(0)
  const has = (e: React.DragEvent) => e.dataTransfer.types.includes('Files'), leave = () => { depth.current = 0; setOver(false) }
  return (
    <div className={`relative ${className}`} onDragEnter={e => { if (has(e)) { depth.current++; setOver(true) } }} onDragLeave={e => { if (has(e) && --depth.current <= 0) leave() }} onDragOver={e => { if (has(e)) e.preventDefault() }} onDrop={e => { if (!has(e)) return; e.preventDefault(); leave(); void bringIn(e.dataTransfer.files) }}>
      {children}
      {over && <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-lg border-2 border-dashed border-brand bg-background/95"><span className="flex items-center gap-2 font-medium text-brand"><Upload className="size-4" />Drop your CSV file</span></div>}
    </div>
  )
}
