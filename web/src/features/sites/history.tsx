import { Bookmark, CloudUpload, History, RotateCcw, Sparkles, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { SiteVersion, SiteView, VersionWhy } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { api, showError } from '@/lib/api'
import { dayLabel, timeLabel } from '@/lib/format'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { keepVersion, restoreVersion, useVersions } from './data'
import { Framed, PageBones } from './thumb'

const WHY: Record<VersionWhy, { text: string; icon: LucideIcon }> = { published: { text: 'Published', icon: CloudUpload }, ai: { text: 'Before AI changed it', icon: Sparkles }, hand: { text: 'Kept by you', icon: Bookmark }, restored: { text: 'Before you went back', icon: RotateCcw } }
const nameOf = (v: SiteVersion) => v.name || WHY[v.why].text

export function HistoryDialog({ site, open, onOpenChange }: { site: SiteView; open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">{open && <Inside site={site} onClose={() => onOpenChange(false)} />}</DialogContent></Dialog>
}

function Inside({ site, onClose }: { site: SiteView; onClose: () => void }) {
  const { data: versions, error } = useVersions(site.id), [picked, setPicked] = useState<string | null>(null), [busy, setBusy] = useState(false), chosen = versions?.find(v => v.id === picked) ?? versions?.[0]
  const goBack = async (v: SiteVersion) => {
    setBusy(true)
    try {
      await restoreVersion(site.id, v.id)
      const [before] = await api.get<SiteVersion[]>(`/sites/${site.id}/versions`)
      onClose()
      toast(`Your website is as it was ${when(v)}`, { duration: 15_000, ...(site.live && { description: 'It goes online when you publish.' }), action: { label: 'Undo', onClick: () => void restoreVersion(site.id, before.id).catch(showError) } })
    } catch (err) { showError(err) } finally { setBusy(false) }
  }
  return (
    <>
      <DialogHeader className="border-b px-5 pt-5 pb-4"><DialogTitle>History</DialogTitle><DialogDescription>A version is kept every time you publish and before AI changes something. You can go back to any of them.</DialogDescription></DialogHeader>
      <div className="flex min-h-0 flex-1 max-md:flex-col md:h-[min(34rem,62dvh)] md:flex-none">
        <div className="flex min-h-0 flex-col md:w-72 md:shrink-0 md:border-r">
          <Keep site={site} onKept={setPicked} />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 max-md:max-h-[32dvh]">
            {error ? <p className="p-2 text-[13px] text-muted-foreground">{error.message}</p> : !versions ? <div className="space-y-2 p-1"><Skeleton className="h-11" /><Skeleton className="h-11" /><Skeleton className="h-11" /></div>
              : !versions.length ? <div className="px-3 py-8 text-center"><History className="mx-auto size-5 text-muted-foreground" /><p className="mt-2 text-[13px] text-pretty text-muted-foreground">Nothing here yet. The first one is kept when you publish.</p></div>
              : <ul>{versions.map(v => <li key={v.id}><Row version={v} chosen={v.id === chosen?.id} onPick={() => setPicked(v.id)} /></li>)}</ul>}
          </div>
        </div>
        {chosen && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-muted/40 max-md:border-t">
            <Preview key={chosen.id} siteId={site.id} version={chosen} />
            <div className="flex flex-wrap items-center gap-3 border-t bg-background px-4 py-3"><p className="min-w-40 flex-1 text-[13px] text-pretty text-muted-foreground">What you have now is kept too, so you can undo this.</p><Button size="sm" disabled={busy} onClick={() => void goBack(chosen)}>{busy && <Spinner />}Go back to this one</Button></div>
          </div>
        )}
      </div>
    </>
  )
}
const when = (v: SiteVersion) => `${dayLabel(v.createdAt).replace(/^(Today|Yesterday)$/, d => d.toLowerCase())} at ${timeLabel(v.createdAt)}`

function Row({ version: v, chosen, onPick }: { version: SiteVersion; chosen: boolean; onPick: () => void }) {
  const { icon: Icon, text } = WHY[v.why]
  return (
    <button type="button" aria-pressed={chosen} onClick={onPick} className={cn('flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring', chosen && 'bg-accent')}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{nameOf(v)}</span><span className="block truncate text-[13px] text-muted-foreground">{dayLabel(v.createdAt)}, {timeLabel(v.createdAt)}{v.name && v.why !== 'hand' ? ` · ${text}` : ''}</span></span>
      {v.live && <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><span className="size-1.5 rounded-full bg-success" />Online now</span>}
    </button>
  )
}

function Preview({ siteId, version }: { siteId: string; version: SiteVersion }) {
  const [url, setUrl] = useState<string | null>(), [loaded, setLoaded] = useState(false)
  useEffect(() => { let here = true; api.post<{ url: string; versionId?: string }>(`/sites/${siteId}/preview`, { versionId: version.id }).then(p => { if (here) setUrl(p.versionId === version.id ? at(p.url) : null) }, () => { if (here) setUrl(null) }); return () => { here = false } }, [siteId, version.id])
  if (url === null) return <div className="grid min-h-0 flex-1 place-items-center p-6 text-center max-md:p-4"><p className="max-w-72 text-[13px] text-pretty text-muted-foreground">This one cannot be shown here. Go back to it to look at it, and Undo brings back what you have now.</p></div>
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden p-4 max-md:h-56 max-md:flex-none">
      <div className="relative size-full overflow-hidden rounded-lg border bg-background shadow-sm">
        {!loaded && <PageBones />}
        {url && <Framed className="absolute inset-0">{style => <iframe title={`Your website, ${when(version)}`} src={url} sandbox="" style={style} onLoad={() => setLoaded(true)} className={cn('border-0 bg-white', !loaded && 'invisible')} />}</Framed>}
      </div>
    </div>
  )
}

function Keep({ site, onKept }: { site: SiteView; onKept: (id: string) => void }) {
  const [name, setName] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const keep = async () => { if (!name?.trim()) return; setBusy(true); try { const v = await keepVersion(site.id, name.trim()); setName(null); onKept(v.id) } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <div className="border-b p-3">
      {name === null ? <Button variant="outline" size="sm" className="w-full" onClick={() => setName('')}><Bookmark />Keep how it is now</Button> : (
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void keep() }}><Input autoFocus aria-label="Name of this version" value={name} placeholder="Before the new photos" maxLength={200} className="h-8 min-w-0 flex-1" onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setName(null) } }} /><Button size="sm" variant="outline" disabled={!name.trim() || busy}>Keep</Button></form>
      )}
    </div>
  )
}
