import { useQuery } from '@tanstack/react-query'
import { CodeXml, Copy, Download, Ellipsis, ExternalLink, Globe, Pencil, Plus, Power, Trash2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { addDay } from '@shared/metrics'
import type { SiteRow, SiteStats, SiteView } from '@shared/sites'
import { useConfirm } from '@/components/app/confirm'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { shortUrl } from '@/features/calendar/booking-links'
import { useNeed } from '@/features/needs/use-need'
import { useMay } from '@/features/records/assign'
import { useNow } from '@/hooks/use-now'
import { api, qs, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { BringCode } from './bring-code'
import { copySite, deleteSite, exportUrl, makeSite, publishSite, takeOffline, toSite, useSites } from './data'
import { SiteThumb } from './thumb'

export const stateOf = ({ live, changed }: Pick<SiteRow, 'live' | 'changed'>) => (!live ? { text: 'Draft', dot: 'bg-muted-foreground/50' } : live.problem ? { text: 'Online, needs a look', dot: 'bg-destructive' } : changed ? { text: 'Changes not online yet', dot: 'bg-warning' } : { text: 'Online', dot: 'bg-success' })
export function SiteState({ site, className }: { site: Pick<SiteRow, 'live' | 'changed'>; className?: string }) {
  const { text, dot } = stateOf(site)
  return <span title={site.live?.problem} className={cn('inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap text-muted-foreground', className)}><span className={cn('size-1.5 rounded-full', dot)} />{text}</span>
}

export function useSiteActs() {
  const confirm = useConfirm()
  return {
    offline: async (site: Pick<SiteRow, 'id' | 'name' | 'changed' | 'live' | 'url'>, then?: () => void) => {
      if (!await confirm({ title: `Take "${site.name}" offline?`, description: `${site.url === site.live?.url ? 'Nobody can open it any more' : 'Whoever opens it reads "We will be back soon", with how to reach you,'} until you publish it again. Everything you made stays here.`, action: 'Take offline' })) return
      const back = () => void publishSite(site.id).then(now => toast.success(`"${site.name}" is online again`, { ...(now.url && { action: { label: 'Open', onClick: () => window.open(now.url!, '_blank', 'noreferrer') } }) }), showError)
      await takeOffline(site.id).then(() => { then?.(); toast(`"${site.name}" is offline`, { duration: 10_000, ...(site.changed && { description: 'Putting it back online also takes your latest changes along.' }), action: { label: 'Put it back online', onClick: back } }) }, showError)
    },
    remove: async (site: Pick<SiteRow, 'id' | 'name' | 'live'>, leave?: () => void) => {
      if (site.live && !await confirm({ title: `Delete "${site.name}"?`, description: 'It is online now. Deleting it also takes it offline right away. You can bring it back, and then publish it again.', action: 'Delete', destructive: true })) return
      await deleteSite(site, leave)
    },
  }
}

export function SiteList() {
  useNow()
  const { data: sites, error, refetch } = useSites(), may = useMay()('setup')
  if (error && !sites) return <EmptyState icon={Globe} title="Your websites did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (!sites) return <div className="cols-72 gap-4">{[0, 1, 2].map(i => <Skeleton key={i} className="aspect-[4/3] rounded-xl" />)}</div>
  if (!sites.length) return may ? <Nothing /> : <EmptyState icon={Globe} title="No websites yet" description="Websites your team makes show up here." />
  return <><ul className="cols-72 gap-4">{sites.map(s => <SiteCard key={s.id} site={s} may={may} />)}</ul>{may && <CheckOther className="mt-6">Have a website somewhere else? See if phone companies would approve it for texting</CheckOther>}</>
}
const CheckOther = ({ className, children }: { className?: string; children: ReactNode }) => <Link to="/sites?check=texting" className={cn('block w-fit rounded text-[13px] text-pretty text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50', className)}>{children}</Link>

function Nothing() {
  const navigate = useNavigate(), [bringing, setBringing] = useState(false), [busy, setBusy] = useState(false)
  const open = (site: SiteView, view?: string) => void navigate(toSite(site.id, { view }))
  const blank = () => { setBusy(true); void makeSite().then(open, showError).finally(() => setBusy(false)) }
  return (
    <div className="grid min-h-full place-items-center">
      <EmptyState icon={Globe} title="A good looking website, without knowing how" description="Answer a few questions and see your own home page in different looks. Change anything you like afterwards.">
        <Button asChild><Link to="/sites/new">Make my website</Link></Button>
        <div className="flex flex-wrap justify-center gap-x-1 text-muted-foreground"><Button variant="ghost" size="sm" className="font-normal" data-makes disabled={busy} onClick={blank}>Start empty</Button><Button variant="ghost" size="sm" className="font-normal" onClick={() => setBringing(true)}>Bring your own code</Button></div>
        <CheckOther className="mt-4">Check a website I have for texting approval</CheckOther>
      </EmptyState>
      <BringCode open={bringing} onOpenChange={setBringing} onDone={site => open(site, 'code')} />
    </div>
  )
}

export function NewSiteButton() {
  const navigate = useNavigate(), [bringing, setBringing] = useState(false)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="sm"><Plus /><span className="@max-[25rem]:sr-only">New website</span></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onSelect={() => void navigate('/sites/new')}><Globe /><span>Help me make one<span className="block text-xs text-muted-foreground">A few questions, then pick a look</span></span></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void makeSite().then(s => navigate(toSite(s.id)), showError)}><Plus /><span>Start empty<span className="block text-xs text-muted-foreground">An empty page to fill in yourself</span></span></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setBringing(true)}><CodeXml /><span>Bring your own code<span className="block text-xs text-muted-foreground">A folder or a ZIP file</span></span></DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <BringCode open={bringing} onOpenChange={setBringing} onDone={site => void navigate(toSite(site.id, { view: 'code' }))} />
    </>
  )
}

function SiteCard({ site, may }: { site: SiteRow; may: boolean }) {
  const navigate = useNavigate(), acts = useSiteActs()
  const duplicate = () => copySite(site.id).then(made => toast.success(`Made "${made.name}"`, { action: { label: 'Open', onClick: () => void navigate(toSite(made.id)) } }), showError)
  return (
    <li className="relative flex flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-foreground/25">
      <SiteThumb id={site.id} version={site.updatedAt} className="aspect-[16/10] border-b" />
      <div className="flex items-start gap-2 py-3 pr-2 pl-3.5">
        <div className="min-w-0 flex-1">
          <Link to={toSite(site.id)} className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{site.name}</Link>
          {site.url ? <a href={site.url} target="_blank" rel="noreferrer" className="relative z-10 block w-fit max-w-full truncate rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">{shortUrl(site.url)}</a> : <p className="truncate text-[13px] text-muted-foreground">{plural(site.pages, 'page')}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-0.5"><SiteState site={site} /><Week site={site} /></div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${site.name}`} className="relative z-10 -mt-1 text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {may && <DropdownMenuItem asChild><Link to={toSite(site.id)}><Pencil />Edit</Link></DropdownMenuItem>}
            {site.url && <DropdownMenuItem asChild><a href={site.url} target="_blank" rel="noreferrer"><ExternalLink />Open the website</a></DropdownMenuItem>}
            {may && <DropdownMenuItem onSelect={() => void duplicate()}><Copy />Duplicate</DropdownMenuItem>}
            <DropdownMenuItem asChild><a href={exportUrl(site.id)} download><Download />Download as ZIP</a></DropdownMenuItem>
            {may && <><DropdownMenuSeparator />{site.live && <DropdownMenuItem onSelect={() => void acts.offline(site)}><Power />Take offline</DropdownMenuItem>}<DropdownMenuItem variant="destructive" onSelect={() => void acts.remove(site)}><Trash2 />Delete</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}

function Week({ site }: { site: SiteRow }) {
  const need = useNeed('websites'), to = new Date().toLocaleDateString('en-CA'), from = addDay(to, -6)
  const { data } = useQuery({ queryKey: ['site-stats', site.id, { from, to }], queryFn: () => api.get<SiteStats>(`/sites/${site.id}/stats${qs({ from, to })}`), enabled: !!site.live && !need.missing, retry: false, staleTime: 5 * 60_000 })
  if (!data) return null
  return <Link to={toSite(site.id, { view: 'visitors' })} className="relative z-10 rounded-sm text-[13px] text-muted-foreground tabular-nums outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">{data.visitors ? `${plural(data.visitors, 'visitor')} this week` : 'No visitors this week'}</Link>
}
