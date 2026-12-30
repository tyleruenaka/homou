import { useQuery } from '@tanstack/react-query'
import { ChevronDown, CircleAlert, CircleX, Download, ExternalLink, Eye, EyeOff, FileText, Globe, Pencil, Power } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { CloudStatus } from '@shared/booking'
import type { DomainUse } from '@shared/domains'
import { unfilled, type Unfilled } from '@shared/site-kit/unfilled'
import type { CheckItem, SitePage, SiteView } from '@shared/sites'
import { slug } from '@shared/slug'
import { QrPicture } from '@/components/app/qr-picture'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ButtonGroup } from '@/components/ui/button-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { CopyLink, shortUrl } from '@/features/calendar/booking-links'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { useMay } from '@/features/records/assign'
import { ApiError, api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { BASE } from '@/lib/place'
import { cn } from '@/lib/utils'
import { exportUrl, previewUrl, publishSite, toSite, useDomains, useSites } from './data'
import { domainAdd, DomainState, patchDomain, Replaces, useDomainRoles } from './domain-parts'
import { useSiteActs } from './list'

const useCheck = (id: string, on: boolean) => useQuery({ queryKey: ['sites', 'check', id], queryFn: () => api.get<CheckItem[]>(`/sites/${id}/check`), enabled: on, refetchOnMount: 'always' })
export const openPreview = (id: string) => { const tab = window.open('', '_blank'); previewUrl(id).then(url => { if (tab) tab.location.href = url }, err => { tab?.close(); showError(err) }) }

export function PublishButton({ site }: { site: SiteView }) {
  const may = useMay()('setup'), need = useNeed('websites'), [open, setOpen] = useState(false), [busy, setBusy] = useState(false)
  const again = async () => {
    setBusy(true)
    try { const now = await publishSite(site.id); toast.success('Your changes are online', { ...(now.url && { action: { label: 'Open', onClick: () => window.open(now.url!, '_blank', 'noreferrer') } }) }) } catch (err) { if (err instanceof ApiError && err.code === 'not_ready') setOpen(true); else showError(err) } finally { setBusy(false) }
  }
  if (!may) return site.url ? <Button size="sm" variant="outline" asChild><a href={site.url} target="_blank" rel="noreferrer"><Dot className="bg-success" />Online</a></Button> : null
  return (
    <>
      {!site.live ? <Button size="sm" onClick={() => setOpen(true)}>Publish</Button>
        : site.changed || busy ? <ButtonGroup><Button size="sm" disabled={busy} onClick={need.or(() => void again())}>{busy && <Spinner />}{busy ? 'Publishing' : <>Publish<span className="max-sm:hidden"> changes</span></>}</Button><Button size="sm" aria-label="Address and more" title="Address and more" className="border-l border-primary-foreground/25! px-1.5!" onClick={() => setOpen(true)}><ChevronDown /></Button></ButtonGroup>
        : <Button size="sm" variant="outline" onClick={() => setOpen(true)}><Dot className={site.live.problem ? 'bg-destructive' : 'bg-success'} />Online</Button>}
      <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">{open && <Inside site={site} onClose={() => setOpen(false)} />}</DialogContent></Dialog>
    </>
  )
}
const Dot = ({ className }: { className: string }) => <span aria-hidden className={cn('size-1.5 rounded-full', className)} />

function Inside({ site, onClose }: { site: SiteView; onClose: () => void }) {
  const [isNew] = useState(!site.live), [done, setDone] = useState(!isNew)
  return done && site.live ? <Online site={site} fresh={isNew} onClose={onClose} /> : <First site={site} onClose={onClose} onDone={() => setDone(true)} />
}

function useFreeAddress({ id, name }: SiteView) {
  const { data: cloud } = useQuery({ queryKey: ['cloud', 'status'], queryFn: () => api.get<CloudStatus>('/cloud/status') }), { data: sites } = useSites()
  if (!cloud?.url || !sites) return null
  return { first: BASE || sites.some(s => s.id !== id && s.live?.worker === 'www') ? slug(name, 30) || `site-${id.slice(0, 8)}` : 'www', rest: `${BASE.replace('/w/', '-')}.${new URL(cloud.url).hostname.split('.').slice(1).join('.')}` }
}
function First({ site, onClose, onDone }: { site: SiteView; onClose: () => void; onDone: () => void }) {
  const need = useNeed('websites'), address = useFreeAddress(site), [name, setName] = useState<string | null>(null), { data: check } = useCheck(site.id, true), { data: view } = useDomains(), { admin, owner } = useDomainRoles(), [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const mine = view?.domains.filter(d => d.state !== 'buying' && (d.use.kind === 'none' || (d.use.kind === 'site' && d.use.siteId === site.id))) ?? [], given = mine.find(d => d.use.kind === 'site'), [way, setWay] = useState<'free' | 'own' | null>(null), [picked, setPicked] = useState(''), where = way ?? (given ? 'own' : 'free'), domain = mine.find(d => d.id === picked) ?? given ?? mine[0]
  const stops = check?.filter(c => c.level === 'stop').length ?? 0, blocked = stops > 0 || (where === 'own' && !domain)
  const go = async () => {
    setBusy(true); setProblem('')
    const use: DomainUse = { kind: 'site', siteId: site.id }
    try { if (where === 'own' && domain && domain !== given && !await patchDomain(domain.id, { use, replace: true })) return; await publishSite(site.id, where === 'free' && name?.trim() ? name.trim() : undefined); onDone() } catch (err) { setProblem(err instanceof Error ? err.message : 'This did not work. Try again.') } finally { setBusy(false) }
  }
  return (
    <>
      <DialogHeader><DialogTitle>Put your website online</DialogTitle><DialogDescription>Then everybody with the address can open it. You can keep changing it, and take it offline whenever you want.</DialogDescription></DialogHeader>
      {need.missing && <NeedNote name="websites" />}
      {check ? <CheckList site={site} items={check} onGo={onClose} /> : <Skeleton className="h-9" />}
      {need.missing ? (
        <>
          <div className="flex flex-wrap items-center gap-2"><p className="w-full text-[13px] text-pretty text-muted-foreground">Until then you can keep building, and look at the finished website here.</p><Button variant="outline" size="sm" onClick={() => openPreview(site.id)}><Eye />See the finished website</Button><Button variant="outline" size="sm" asChild><a href={exportUrl(site.id)} download><Download />Download it as ZIP</a></Button></div>
        </>
      ) : (
        <RadioGroup value={where} onValueChange={v => setWay(v as 'free' | 'own')} aria-label="Where it goes" className="gap-2" disabled={busy}>
          <Way value="free" title="A free address" text="Ready in about a minute. You can add your own domain at any time.">
            {where === 'free' && address && (name === null ? <p className="flex items-center gap-1"><span className="min-w-0 wrap-anywhere">{address.first}{address.rest}</span><Button type="button" variant="ghost" size="icon-xs" aria-label="Change the address" title="Change the address" className="text-muted-foreground" onClick={() => setName(address.first)}><Pencil /></Button></p>
              : <InputGroup><InputGroupInput autoFocus aria-label="First part of the address" value={name} maxLength={30} disabled={busy} spellCheck={false} autoCapitalize="none" autoComplete="off" onChange={e => { setName(e.target.value.toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '')); setProblem('') }} /><InputGroupAddon align="inline-end" className="max-w-[60%]"><span className="truncate">{address.rest}</span></InputGroupAddon></InputGroup>)}
          </Way>
          <Way value="own" title="Custom domain" text={mine.length ? 'The free address works too, until the domain is ready.' : 'Such as example.com. Publish at the free address now, and add it right after.'}>
            {where === 'own' && (mine.length ? <div className="flex flex-wrap items-center gap-2"><Select value={domain?.id} onValueChange={setPicked} disabled={busy}><SelectTrigger size="sm" aria-label="Which domain" className="max-w-full"><SelectValue /></SelectTrigger><SelectContent position="popper">{mine.map(d => <SelectItem key={d.id} value={d.id}>{d.host}</SelectItem>)}</SelectContent></Select>{domain && <><DomainState row={domain} />{domain !== given && <Replaces host={domain.host} />}</>}</div>
              : admin ? <div className="flex flex-wrap gap-2">{owner && <Button variant="outline" size="sm" asChild><Link to={domainAdd('buy', { site: site.id })}>Buy a domain</Link></Button>}<Button variant="outline" size="sm" asChild><Link to={domainAdd('own', { site: site.id })}>Connect a domain</Link></Button></div> : <p className="text-[13px] text-muted-foreground">Ask an admin to add one.</p>)}
          </Way>
        </RadioGroup>
      )}
      {problem && <p role="alert" className="flex items-start gap-1.5 text-[13px] text-pretty text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{problem}</p>}
      {!need.missing && <DialogFooter className="items-center">{busy ? <p role="status" className="mr-auto text-[13px] text-pretty text-muted-foreground">Putting it online. The first time takes about a minute.</p> : stops > 0 && <p className="mr-auto text-[13px] text-pretty text-muted-foreground">{stops === 1 ? 'One thing has' : `${stops} things have`} to be fixed first.</p>}<Button disabled={busy || !check || blocked} onClick={() => void go()}>{busy && <Spinner />}{busy ? 'Publishing' : 'Publish'}</Button></DialogFooter>}
    </>
  )
}
function Way({ value, title, text, children }: { value: string; title: string; text: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border has-data-[state=checked]:border-brand has-data-[state=checked]:bg-brand-soft/30">
      <label className="flex cursor-pointer gap-3 px-3.5 py-3"><RadioGroupItem value={value} className="mt-0.5" /><span className="min-w-0"><span className="block font-medium">{title}</span><span className="block text-[13px] text-pretty text-muted-foreground">{text}</span></span></label>
      {children && <div className="pr-3.5 pb-3.5 pl-10.5">{children}</div>}
    </div>
  )
}

const IN_SETTINGS = ['title', 'description'], MATTERS = /^(link|nolink|sample|examples|networks|privacy|reach|address|video)/
const LACKS: Record<Unfilled['what'], string> = { price: 'prices', review: 'reviews', hours: 'your hours', person: 'names of people', project: 'names of what you offer or did', number: 'numbers', picture: 'pictures' }
const bodyOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body
const useLeftOut = (site: SiteView) => useMemo(() => [site.header, ...site.pages.map(p => p.html), site.footer].flatMap(html => unfilled(bodyOf(html))), [site.header, site.footer, site.pages])
export function whereIs({ key, pageId }: CheckItem, site: SiteView): string | undefined {
  const [kind, ...rest] = key.split(':'), page = site.pages.find(p => p.id === pageId), body = page && bodyOf(page.html), id = rest.at(-1) ?? ''
  const find = kind === 'pictures' ? '[data-stand-in]' : kind === 'video' ? '[data-homou=video]' : kind === 'form' || kind === 'booking' ? `[data-homou=${kind}][data-id=${JSON.stringify(id)}]` : kind === 'link' ? `a[href^=${JSON.stringify(rest[0])}]` : kind === 'nolink' ? 'a[href=""],a[href="#"]' : ''
  const el = body && find && body.querySelector(find), at = el ? [...body.children].findIndex(c => c.contains(el)) : -1
  return at < 0 ? undefined : String(at + 1)
}
function CheckList({ site, items, onGo }: { site: SiteView; items: CheckItem[]; onGo: () => void }) {
  const out = useLeftOut(site), stops = items.filter(i => i.level === 'stop'), warns = items.filter(i => i.level === 'warn' && !(out.length && i.key.startsWith('fill:'))), first = warns.filter(i => MATTERS.test(i.key)), rest = warns.filter(i => !first.includes(i)), [all, setAll] = useState(false)
  return (
    <>
      {stops.length > 0 && <section aria-label="Before it can go online" className="space-y-2"><p className="text-[13px] text-muted-foreground">Before it can go online</p><Todos site={site} todos={stops} onGo={onGo} /></section>}
      {out.length > 0 && <p className="flex items-start gap-3 rounded-lg bg-muted/60 px-3.5 py-2.5 text-[13px]"><EyeOff aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 text-pretty">{out.length === 1 ? 'One place is' : `${out.length} places are`} not shown to visitors until you fill {out.length === 1 ? 'it' : 'them'} in: {new Intl.ListFormat('en').format([...new Set(out.map(o => LACKS[o.what]))])}.<Link to={toSite(site.id, { walk: '1' })} onClick={onGo} className={GO}>Fill {out.length === 1 ? 'it' : 'them'} in</Link></span></p>}
      {first.length > 0 && <section aria-label="Worth a look" className="space-y-2"><p className="text-[13px] text-muted-foreground">Worth a look</p><Todos site={site} todos={first} onGo={onGo} /></section>}
      {rest.length > 0 && <Collapsible open={all} onOpenChange={setAll}><CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group -ml-2.5 text-muted-foreground"><ChevronDown className="-rotate-90 transition-transform group-data-[state=open]:rotate-0" />{plural(rest.length, first.length ? 'more thing' : 'thing')} you could improve, now or later</Button></CollapsibleTrigger><CollapsibleContent className="pt-2"><Todos site={site} todos={rest} onGo={onGo} /></CollapsibleContent></Collapsible>}
    </>
  )
}
function Todos({ site, todos, onGo }: { site: SiteView; todos: CheckItem[]; onGo: () => void }) {
  const [adding, setAdding] = useState(false)
  const addPrivacy = () => { setAdding(true); void api.post<SitePage>(`/sites/${site.id}/pages`, { name: 'Privacy policy', kind: 'privacy' }).then(() => toast.success('Privacy policy added'), showError).finally(() => setAdding(false)) }
  return (
    <ul className="divide-y rounded-lg border">
      {todos.map(t => (
        <li key={t.key} className="flex items-start gap-3 px-3.5 py-2.5">
          {t.level === 'stop' ? <CircleX aria-label="Has to be fixed" className="mt-0.5 size-4 shrink-0 text-destructive" /> : <CircleAlert aria-label="Could be better" className="mt-0.5 size-4 shrink-0 text-warning" />}
          <div className="min-w-0 flex-1">
            <p className="text-pretty">{t.title}</p>
            <p className="text-[13px] text-pretty text-muted-foreground">{t.text}{t.key === 'privacy' ? <button type="button" disabled={adding} onClick={addPrivacy} className={GO}>{adding ? 'Adding it' : 'Add one'}</button> : <Link to={t.pageId ? toSite(site.id, { page: t.pageId, section: whereIs(t, site) }) : t.to ?? toSite(site.id, IN_SETTINGS.includes(t.key) ? { view: 'settings' } : {})} onClick={onGo} className={GO}>Go there</Link>}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}
const GO = 'ml-2 rounded-sm whitespace-nowrap text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60'

function Online({ site, fresh, onClose }: { site: SiteView; fresh: boolean; onClose: () => void }) {
  const url = site.url!, { data: check } = useCheck(site.id, true), { data: view } = useDomains(), { admin, owner } = useDomainRoles(), navigate = useNavigate(), acts = useSiteActs(), [busy, setBusy] = useState(false)
  const domains = view?.domains.filter(d => d.use.kind === 'site' && d.use.siteId === site.id && d.state !== 'on') ?? [], form = site.pages.find(p => /data-homou="form"[^>]*data-id="[^"]/.test(p.html)), stops = check?.some(c => c.level === 'stop'), problem = site.live!.problem
  const again = async () => { setBusy(true); try { await publishSite(site.id); toast.success('Your website is up to date') } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <>
      <DialogHeader><DialogTitle>{fresh ? 'Your website is online' : site.changed ? 'Online, with changes waiting' : 'Your website is online'}</DialogTitle><DialogDescription>{fresh ? 'This is its address. Send it to somebody.' : site.changed ? 'Visitors see the version you published last.' : 'Visitors see the latest version.'}</DialogDescription></DialogHeader>
      {problem && <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-destructive/10 px-3.5 py-3"><CircleAlert className="size-4 shrink-0 text-destructive" /><p className="min-w-52 flex-1 text-[13px] text-pretty">{problem}</p><Button variant="outline" size="sm" disabled={busy} onClick={() => void again()}>{busy && <Spinner />}Publish again</Button></div>}
      <div className="flex min-w-0 items-center gap-1 rounded-lg border py-1.5 pr-1.5 pl-3.5"><a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-brand hover:underline">{shortUrl(url)}</a><CopyLink url={url} label="Copy address" /></div>
      {domains.map(d => <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3.5 py-2.5"><span className="mr-auto min-w-0 truncate font-medium">{d.host}</span><DomainState row={d} /><Link to={`/sites?tab=domains&open=${d.id}`} onClick={onClose} className="text-[13px] underline underline-offset-4">Look</Link></div>)}
      <QrPicture url={url} name={site.name} opens="website">For a flyer, a card or your van. A phone camera opens your website from it.</QrPicture>
      {(form || (!site.hosts.length && !domains.length && admin)) && (
        <ul className="divide-y rounded-lg border">
          {!site.hosts.length && !domains.length && admin && <Next icon={Globe} title="Add a custom domain" text="An address like example.com looks better and is easier to remember."><Button variant="ghost" size="sm" onClick={() => { onClose(); void navigate(domainAdd(owner ? 'buy' : 'own', { site: site.id })) }}>{owner ? 'Buy a domain' : 'Connect a domain'}</Button></Next>}
          {form && <Next icon={FileText} title="Try the form yourself" text="Fill it in like a customer. A minute later you are in your contacts."><Button variant="ghost" size="sm" asChild><a href={url + (form.path === '/' ? '' : form.path)} target="_blank" rel="noreferrer">Open it<ExternalLink /></a></Button></Next>}
        </ul>
      )}
      {check && <CheckList site={site} items={check} onGo={onClose} />}
      <DialogFooter className="sm:justify-start">
        <Button variant="ghost" className="mr-auto text-muted-foreground sm:-ml-2.5" onClick={() => void acts.offline(site, onClose)}><Power />Take offline</Button>
        {site.changed && !problem && <Button variant="outline" disabled={busy || stops} onClick={() => void again()}>{busy && <Spinner />}Publish changes</Button>}
        <Button asChild><a href={url} target="_blank" rel="noreferrer">Open the website<ExternalLink /></a></Button>
      </DialogFooter>
    </>
  )
}
const Next = ({ icon: Icon, title, text, children }: { icon: typeof Globe; title: string; text: string; children: ReactNode }) => <li className="flex items-center gap-3 py-2.5 pr-2 pl-3.5"><Icon className="size-4 shrink-0 text-muted-foreground" /><div className="min-w-0 flex-1"><p>{title}</p><p className="text-[13px] text-pretty text-muted-foreground">{text}</p></div>{children}</li>
