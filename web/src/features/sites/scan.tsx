import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, ChevronRight, CircleAlert, CircleCheck, CircleHelp, RefreshCw, ScanSearch, TriangleAlert, WandSparkles } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { FormRow } from '@shared/forms'
import type { ScanItem, ScanState, SiteView, TextingScan } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { shortUrl } from '@/features/calendar/booking-links'
import { useNeed } from '@/features/needs/use-need'
import { REGISTRATION } from '@/features/settings/registration/card'
import { useRegistration } from '@/features/settings/registration/use-registration'
import { CopyText } from '@/features/settings/widget-install'
import { api, showError } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { useAccount, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { siteKey, toSite, useSites } from './data'

const LOOKS: Record<ScanState, { icon: typeof CircleCheck; color: string; says: string }> = {
  fix: { icon: CircleAlert, color: 'text-destructive', says: 'Would be turned down' }, warn: { icon: TriangleAlert, color: 'text-warning', says: 'Could be turned down' }, unknown: { icon: CircleHelp, color: 'text-muted-foreground', says: 'Look at these yourself' }, ok: { icon: CircleCheck, color: 'text-success', says: 'Fine' },
}
const GROUPS: Record<ScanItem['group'], string> = { site: 'Website', privacy: 'Privacy policy', terms: 'Terms', form: 'Where people agree', content: 'What it is about' }
const FIRST = Object.keys(GROUPS)
const scanKey = (siteId: string | null) => ['site-scan', siteId ?? 'elsewhere']

function Row({ item: i, siteId, fixing, busy, onFix, onLeave }: { item: ScanItem; siteId: string | null; fixing: boolean; busy: boolean; onFix: () => void; onLeave?: () => void }) {
  const { icon: Icon, color } = LOOKS[i.state], page = siteId && i.pageId ? toSite(siteId, { page: i.pageId }) : null
  return (
    <li className="flex gap-3 px-3.5 py-3">
      <Icon className={cn('mt-0.5 size-4 shrink-0', color)} aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
        <div className="flex w-full items-start gap-3"><p className="min-w-0 flex-1 font-medium text-pretty wrap-anywhere">{i.title}</p><span className="shrink-0 pt-0.5 text-xs text-muted-foreground max-sm:hidden">{GROUPS[i.group]}</span></div>
        <p className="text-[13px] text-pretty text-muted-foreground">{i.why}</p>
        {i.fix && <p className="text-[13px] text-pretty wrap-anywhere">{i.fix}</p>}
        {i.copy && !i.canFix && <div className="flex w-full items-start gap-2 rounded-md bg-muted/60 py-1.5 pr-1.5 pl-2.5"><p className="min-w-0 flex-1 py-0.5 text-[13px] whitespace-pre-wrap wrap-anywhere">{i.copy}</p><CopyText text={i.copy} variant="ghost" size="xs" /></div>}
        <div className="flex w-full flex-wrap items-center gap-2 empty:hidden">
          {i.canFix && <Button size="xs" variant="outline" disabled={busy} onClick={onFix}>{fixing ? <Spinner /> : <WandSparkles />}Fix it for me</Button>}
          {i.to && <Button size="xs" variant="outline" asChild><Link to={i.to} onClick={onLeave}>Open settings</Link></Button>}
          {page ? <Button size="xs" variant="ghost" className="text-muted-foreground first:-ml-2" asChild><Link to={page} onClick={onLeave}>Open the page</Link></Button> : i.url && <Button size="xs" variant="ghost" className="text-muted-foreground first:-ml-2" asChild><a href={i.url} target="_blank" rel="noreferrer">Open the page</a></Button>}
        </div>
      </div>
    </li>
  )
}

function Result({ scan, siteId, busy, onAgain, onLeave }: { scan: TextingScan; siteId: string | null; busy: boolean; onAgain: () => void; onLeave?: () => void }) {
  const qc = useQueryClient(), { pathname } = useLocation(), navigate = useNavigate(), me = useMe(), ai = useNeed('ai'), { data: registration } = useRegistration(me?.role === 'owner')
  const fix = useMutation({ mutationFn: (key: string) => api.post<SiteView>(`/sites/${siteId}/scan/fix`, { key }), onError: showError, onSuccess: async (site, key) => {
    qc.setQueryData(siteKey(site.id), site)
    onAgain()
    const keys = key === 'all' ? scan.items.filter(i => i.canFix && i.state !== 'ok').map(i => i.key) : [key], forms = keys.some(k => k.startsWith('boxes')) ? (await api.get<FormRow[]>('/forms').catch(() => [])).filter(f => f.sites.some(s => s.id === site.id)) : []
    const boxes = forms.length > 0 && `The boxes for texts are in your form now${forms.some(f => f.live) ? ', also where it is online already' : ''}. You can take them out there.`, before = keys.some(k => !k.startsWith('boxes') || k === 'boxes_links') && `What was${boxes ? ' on the pages' : ' there'} before is in the history of the website.`
    toast.success(key === 'all' ? 'Done. Read through what was added' : 'Done', { duration: boxes ? 12_000 : 4_000, description: [boxes, before].filter(Boolean).join(' '), ...(boxes && { action: { label: forms.length > 1 ? 'Open your forms' : 'Open the form', onClick: () => void navigate(forms.length > 1 ? '/forms' : `/forms/${forms[0].id}`) } }) })
  } })
  if (scan.problem) return <p role="status" className="text-pretty"><span className="text-destructive">{shortUrl(scan.url)} could not be looked at.</span> {scan.problem.replace(/([^.!?])$/, '$1.')}</p>
  const by = (state: ScanState) => scan.items.filter(i => i.state === state).toSorted((a, b) => FIRST.indexOf(a.group) - FIRST.indexOf(b.group)), bad = by('fix'), maybe = by('warn'), unsure = by('unknown'), fine = by('ok'), able = [...bad, ...maybe].filter(i => i.canFix), codes = [...bad, ...maybe].filter(i => i.code), working = busy || fix.isPending
  const { icon: Icon, color } = LOOKS[bad.length ? 'fix' : maybe.length ? 'warn' : unsure.length ? 'unknown' : 'ok']
  return (
    <div className="flex flex-col gap-5" aria-busy={working}>
      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <div className="flex gap-3">
          <Icon className={cn('mt-0.5 size-5 shrink-0', color)} aria-hidden />
          <div role="status" className="min-w-0 flex-1 space-y-1">
            <p className="font-medium text-pretty">{bad.length ? `Not yet. ${plural(bad.length, 'thing')} would stop it${maybe.length ? `, and ${maybe.length} more could` : ''}` : maybe.length ? `Nothing stops it for sure, but ${plural(maybe.length, 'thing')} could` : unsure.length ? 'Nothing wrong was found, but not everything could be seen' : 'Nothing was found that would stop it'}</p>
            <p className="text-[13px] text-pretty text-muted-foreground">Nobody can promise a yes. {scan.pages === 1 ? 'Looked at one page' : `Looked at ${scan.pages} pages`}{scan.url && !siteId ? ` of ${shortUrl(scan.url)}` : ''} {ago(scan.at)}.{!scan.ai && ai.missing ? ' With AI connected, it also reads the texts like a reviewer.' : ''}</p>
          </div>
          <Button size="icon-sm" variant="ghost" aria-label="Check again" title="Check again" disabled={working} onClick={onAgain}>{busy ? <Spinner /> : <RefreshCw />}</Button>
        </div>
        {able.length > 1 && <Button size="sm" className="self-start sm:ml-8" disabled={working} onClick={() => fix.mutate('all')}>{fix.isPending && fix.variables === 'all' ? <Spinner /> : <WandSparkles />}Fix {able.length === bad.length + maybe.length ? `all ${able.length}` : `${able.length} of them`} for me</Button>}
      </div>
      {([['fix', bad], ['warn', maybe], ['unknown', unsure]] as const).map(([state, items]) => items.length > 0 && (
        <section key={state} aria-label={LOOKS[state].says} className={cn('transition-opacity', busy && 'opacity-60')}>
          <h3 className="mb-2 text-[13px] font-medium text-muted-foreground">{LOOKS[state].says}</h3>
          <ul className="divide-y rounded-lg border">{items.map(i => <Row key={i.key} item={i} siteId={siteId} busy={working} fixing={fix.isPending && fix.variables === i.key} onFix={() => fix.mutate(i.key)} onLeave={onLeave} />)}</ul>
        </section>
      ))}
      {fine.length > 0 && (
        <Folded label={`${plural(fine.length, 'thing is', 'things are')} fine`}><ul className="mt-2 divide-y rounded-lg border">{fine.map(i => <li key={i.key} className="flex gap-3 px-3.5 py-2"><CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /><span className="min-w-0 flex-1 text-pretty">{i.title}</span></li>)}</ul></Folded>
      )}
      {codes.length > 0 && (
        <Folded label="Turned down by Twilio already?">
          <p className="mt-2 text-[13px] text-pretty text-muted-foreground">Its answer has a number. These belong to what is listed here:</p>
          <ul className="mt-2 divide-y rounded-lg border">{codes.map(i => <li key={i.key} className="flex gap-3 px-3.5 py-2 text-[13px]"><span className="text-muted-foreground tabular-nums">{i.code}</span><span className="min-w-0 flex-1 text-pretty">{i.title}</span></li>)}</ul>
        </Folded>
      )}
      {registration && !registration.sent.campaign && pathname !== REGISTRATION && (
        <Link to={REGISTRATION} onClick={onLeave} className="group flex items-center gap-3 rounded-lg border px-4 py-3 outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <span className="min-w-0 flex-1"><span className="block font-medium">{bad.length || unsure.length ? 'Your business is not registered for texting yet' : 'Next: register your business for texting'}</span><span className="block text-[13px] text-pretty text-muted-foreground">{bad.length || unsure.length ? 'Fix what is here first. Each review costs money.' : 'Phone companies block texts from businesses that are not registered.'}</span></span>
          <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </Link>
      )}
    </div>
  )
}
function Folded({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1.5 rounded text-[13px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />{label}</CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}
const Looking = () => <div aria-busy className="space-y-5"><span role="status" className="sr-only">Looking at the website</span><Skeleton className="h-24 rounded-lg" /><div className="divide-y rounded-lg border">{[62, 48, 70, 55].map(w => <div key={w} className="flex gap-3 px-3.5 py-3.5"><Skeleton className="size-4 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4" style={{ width: `${w}%` }} /><Skeleton className="h-3.5 w-4/5" /></div></div>)}</div></div>

function OwnSite({ siteId, onLeave }: { siteId: string; onLeave?: () => void }) {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: scanKey(siteId), queryFn: () => api.post<TextingScan>(`/sites/${siteId}/scan`), staleTime: Infinity, gcTime: 0, retry: false })
  if (data) return <Result scan={data} siteId={siteId} busy={isFetching} onAgain={() => void refetch()} onLeave={onLeave} />
  return error && !isFetching ? <div className="flex flex-col items-start gap-3"><p className="text-pretty text-destructive">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div> : <Looking />
}
function Elsewhere({ url, onLeave, onSite }: { url?: string; onLeave?: () => void; onSite: (id: string) => void }) {
  const qc = useQueryClient(), { data: account } = useAccount(), { data: sites } = useSites(), { data: last } = useQuery({ queryKey: scanKey(null), queryFn: () => api.get<TextingScan | null>('/sites/scan') }), [draft, setDraft] = useState<string | null>(null)
  const check = useMutation({ mutationFn: (url: string) => api.post<TextingScan>('/sites/scan', { url }), onSuccess: scan => { setDraft(null); qc.setQueryData(scanKey(null), scan) }, onError: showError })
  const known = url || last?.url || account?.website || '', value = draft ?? shortUrl(known), shown = check.data ?? (last && (!url || shortUrl(last.url) === shortUrl(url)) ? last : null), go = () => { if (value.trim() && !check.isPending) check.mutate(value.trim()) }
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2.5">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); e.stopPropagation(); go() }}>
          <InputGroup className="flex-1"><InputGroupAddon>https://</InputGroupAddon><InputGroupInput autoFocus aria-label="Address of your website" placeholder="example.com" inputMode="url" spellCheck={false} autoComplete="off" className="pl-0.5!" value={value} onChange={e => setDraft(e.target.value.replace(/^\s*https?:\/\//i, ''))} /></InputGroup>
          <Button variant={shown ? 'outline' : 'default'} disabled={!value.trim() || check.isPending}>{check.isPending && <Spinner />}{check.isPending ? 'Looking' : 'Check'}</Button>
        </form>
        {!!sites?.length && <div className="flex flex-wrap items-center gap-1.5"><span className="mr-1 text-[13px] text-muted-foreground">Or one you built here:</span>{sites.slice(0, 4).map(s => <Button key={s.id} type="button" size="xs" variant="outline" className="max-w-48 font-normal" onClick={() => onSite(s.id)}><span className="truncate">{s.name}</span></Button>)}</div>}
      </div>
      {check.isPending && !shown ? <Looking /> : shown && <Result scan={shown} siteId={null} busy={check.isPending} onAgain={() => check.mutate(shown.url)} onLeave={onLeave} />}
    </div>
  )
}
export function ScanView({ siteId, url, onLeave }: { siteId: string | null; url?: string; onLeave?: () => void }) {
  const [picked, setPicked] = useState<string | null>(null), id = siteId ?? picked
  if (!id) return <Elsewhere url={url} onLeave={onLeave} onSite={setPicked} />
  return <div className="flex flex-col gap-4">{!siteId && <Button size="xs" variant="ghost" className="-ml-2 self-start text-muted-foreground" onClick={() => setPicked(null)}>Check another website</Button>}<OwnSite key={id} siteId={id} onLeave={onLeave} /></div>
}
export function ScanDialog({ open, onOpenChange, siteId = null, url }: { open: boolean; onOpenChange: (open: boolean) => void; siteId?: string | null; url?: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88svh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b p-5 pr-12"><DialogTitle>Texting approval check</DialogTitle><DialogDescription>Phone companies look at your website before they let your texts through to people in the US. This looks for the same things first.</DialogDescription></DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{open && <ScanView siteId={siteId} url={url} onLeave={() => onOpenChange(false)} />}</div>
      </DialogContent>
    </Dialog>
  )
}
export function ScanLine({ url, className }: { url?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn('flex w-fit items-center gap-1.5 rounded text-left text-[13px] text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50', className)}><ScanSearch className="size-3.5 shrink-0" />Will phone companies approve your website? Check it first</button>
      <ScanDialog open={open} onOpenChange={setOpen} url={url} />
    </>
  )
}
