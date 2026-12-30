import { ArrowRight, ChevronDown, CornerUpRight, Ellipsis, ExternalLink, Globe, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { format } from 'date-fns'
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { DomainRow, DomainsView, DomainUse } from '@shared/domains'
import { useConfirm } from '@/components/app/confirm'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { shortUrl } from '@/features/calendar/booking-links'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { blurOnEnter, Line } from '@/features/settings/calendar-rows'
import { useSearchParams } from '@/hooks/use-search-params'
import { api, showError } from '@/lib/api'
import { putBack, queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { DomainWindows } from './buy-domain'
import { useDomains } from './data'
import { domainAdd, DOMAINS, DomainState, mailWords, mainOf, Nameservers, patchDomain, putDomain, Records, useDomainRoles, UseSelect, type DomainPatch } from './domain-parts'

export function DomainButtons() {
  const navigate = useNavigate(), { data } = useDomains(), { owner, admin } = useDomainRoles(), need = useNeed('own_domain')
  if (!data?.domains.length || !admin) return null
  const go = (what: Parameters<typeof domainAdd>[0]) => need.or(() => void navigate(domainAdd(what)))
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm"><span className="@max-[34rem]:sr-only">Connect a domain</span><Plus className="@min-[34rem]:hidden" /><ChevronDown className="@max-[34rem]:hidden" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuItem onSelect={go('own')}><Globe />Lead it to a website</DropdownMenuItem><DropdownMenuItem onSelect={go('forward')}><CornerUpRight />Forward it to another address</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      {owner && <Button size="sm" onClick={go('buy')}>Buy a domain</Button>}
    </>
  )
}

export function DomainList() {
  const { data, error, refetch } = useDomains(), navigate = useNavigate(), { owner, admin } = useDomainRoles(), need = useNeed('own_domain')
  const go = (what: Parameters<typeof domainAdd>[0]) => need.or(() => void navigate(domainAdd(what)))
  if (error && !data) return <EmptyState icon={Globe} title="Your domains did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (!data) return <Skeleton className="h-52 rounded-xl" />
  return (
    <>
      {!data.domains.length ? (
        <div className="grid min-h-full place-items-center">
          <EmptyState icon={Globe} title="A name of your own, like example.com" description={admin ? 'Buy one here at cost price, or use one you have. It belongs to you, in your own Cloudflare account.' : 'Domains show up here once an admin adds one.'}>
            {admin && <>
              {owner ? <Button onClick={go('buy')}>Buy a domain</Button> : <Button onClick={go('own')}>Connect a domain</Button>}
              <div className="flex flex-wrap justify-center gap-x-1 text-muted-foreground">{owner && <Button variant="ghost" size="sm" className="font-normal" onClick={go('own')}>Connect a domain</Button>}<Button variant="ghost" size="sm" className="font-normal" onClick={go('forward')}>Forward a domain</Button></div>
            </>}
          </EmptyState>
        </div>
      ) : (
        <div className="space-y-4">
          <NeedNote name="own_domain" />
          <ul className="divide-y rounded-xl border">{data.domains.map(d => <Row key={d.id} row={d} admin={admin && data.connected} />)}</ul>
        </div>
      )}
      <DomainWindows />
    </>
  )
}

function Row({ row, admin }: { row: DomainRow; admin: boolean }) {
  const [params, setParams] = useSearchParams(), confirm = useConfirm(), [busy, setBusy] = useState(false), stuck = ['nameservers', 'problem', 'confirm_email'].includes(row.state), [asking, setAsking] = useState(false)
  const chosen = params.get('open'), open = chosen === row.id || (chosen === null && stuck && admin), show = (on: boolean) => setParams(p => { p.set('open', on ? row.id : ''); return p }, { replace: true })
  const save = async (patch: DomainPatch) => { setBusy(true); try { return await patchDomain(row.id, patch) } finally { setBusy(false) } }
  const look = async () => { setBusy(true); try { const now = putDomain(await api.post<DomainRow>(`/domains/${row.id}/look`, {})); if (now.state === 'on') toast.success(`${row.host} works`) } catch (err) { showError(err) } finally { setBusy(false) } }
  const remove = async () => {
    if (!await confirm({ title: `Take ${row.host} out of the CRM?`, description: `${row.use.kind === 'none' ? '' : 'It stops leading anywhere right away. '}The domain stays yours at ${row.bought ? 'Cloudflare, and renews there as before' : 'the company where you bought it'}. You can add it again.`, action: 'Take it out' })) return
    queryClient.setQueryData<DomainsView>(DOMAINS, old => old && { ...old, domains: old.domains.filter(d => d.id !== row.id) })
    await api.del(`/domains/${row.id}`).catch(putBack('domains'))
  }
  const choose = (use: DomainUse | 'ask') => { if (use === 'ask') { setAsking(true); return } setAsking(false); void save({ use }) }
  const forward = row.use.kind === 'forward' || asking, renews = row.bought?.expiresAt ? `${row.bought.autoRenew ? 'Renews' : 'Ends'} ${format(row.bought.expiresAt, 'MMM d, yyyy')}` : ''
  return (
    <li className="px-4 py-3">
      <Collapsible open={open} onOpenChange={show}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-40 flex-1">
            <p className="flex min-w-0 items-center gap-2">{row.state === 'on' ? <a href={`https://${mainOf(row)}`} target="_blank" rel="noreferrer" className="truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{mainOf(row)}</a> : <span className="truncate font-medium">{mainOf(row)}</span>}{busy && <Spinner className="size-3.5 text-muted-foreground" />}</p>
            <p className="flex flex-wrap items-center gap-x-3"><DomainState row={row} />{renews && <span className={cn('text-[13px] text-muted-foreground', !row.bought!.autoRenew && 'text-warning')}>{renews}</span>}</p>
          </div>
          <div className="flex min-w-0 items-center gap-2 max-sm:order-last max-sm:w-full"><ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><UseSelect use={asking ? { kind: 'forward', to: '', keepPath: true } : row.use} label={`What ${row.host} leads to`} disabled={!admin || row.state === 'buying'} onChange={choose} /></div>
          <div className="flex items-center">
            <CollapsibleTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`${open ? 'Less' : 'More'} about ${row.host}`} className="group text-muted-foreground"><ChevronDown className="transition-transform group-data-[state=open]:rotate-180" /></Button></CollapsibleTrigger>
            {admin && <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${row.host}`} className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void look()}><RefreshCw />Look again now</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={row.state === 'buying'} onSelect={() => void remove()}><Trash2 />Take out of the CRM</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>}
          </div>
        </div>
        {forward && <ForwardTo key={row.use.kind === 'forward' ? row.use.to : ''} row={row} fresh={asking} disabled={!admin} onCancel={() => setAsking(false)} onSave={async use => { if (await save({ use })) setAsking(false) }} />}
        <CollapsibleContent>
          <div className="mt-3 space-y-4">
            {row.text && row.state !== 'on' && <p className="max-w-2xl text-[13px] text-pretty text-muted-foreground">{row.state === 'nameservers' && row.nameservers.length ? mailWords(row.text) : row.text}</p>}
            {row.inUse && row.state !== 'problem' && <p className="max-w-2xl text-[13px] text-pretty text-muted-foreground">{row.inUse}. {row.state === 'on' ? 'That name does not lead here until you replace it.' : 'Replace it, and it leads to what you chose here.'} Email there keeps working.</p>}
            {row.inUse && admin && <Button variant="outline" size="sm" disabled={busy} onClick={() => void save({ replace: true })}>Replace it</Button>}
            {stuck && row.state !== 'nameservers' && !row.inUse && <CardLink />}
            <Nameservers row={row} />
            <Records row={row} />
            <div className="max-w-2xl divide-y rounded-lg border">
              <Line label="www in front" text={`People can type both. ${row.www ? `${row.host} leads to www.${row.host}` : `www.${row.host} leads to ${row.host}`}.`}><Switch aria-label={`www in front of ${row.host}`} checked={row.www} disabled={!admin} onCheckedChange={www => void save({ www })} /></Line>
              {row.bought ? <Line label="Renew by itself" text={!row.bought.expiresAt ? 'Cloudflare charges the card on your account every year.' : row.bought.autoRenew ? `Cloudflare charges the card on your account before ${format(row.bought.expiresAt, 'MMMM d, yyyy')}.` : `It ends on ${format(row.bought.expiresAt, 'MMMM d, yyyy')}. After that somebody else can take it.`}><Switch aria-label={`Renew ${row.host} by itself`} checked={row.bought.autoRenew} disabled={!admin} onCheckedChange={autoRenew => void save({ autoRenew })} /></Line>
                : <p className="px-3.5 py-2.5 text-[13px] text-pretty text-muted-foreground">You bought it somewhere else, so it is renewed there.</p>}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}
function CardLink() {
  const { data } = useDomains()
  return data?.accountUrl ? <Button variant="outline" size="sm" asChild><a href={data.accountUrl.contact} target="_blank" rel="noreferrer">Your domains at Cloudflare<ExternalLink /></a></Button> : null
}

function ForwardTo({ row, fresh, disabled, onCancel, onSave }: { row: DomainRow; fresh: boolean; disabled: boolean; onCancel: () => void; onSave: (use: DomainUse) => Promise<void> }) {
  const use = row.use.kind === 'forward' ? row.use : { to: '', keepPath: true }, [to, setTo] = useState(shortUrl(use.to)), id = useId()
  const commit = () => { const typed = to.trim(); if (!typed) { if (fresh) onCancel(); else setTo(shortUrl(use.to)); return } if (typed !== shortUrl(use.to)) void onSave({ kind: 'forward', to: typed, keepPath: use.keepPath }) }
  return (
    <div className="mt-3 flex max-w-2xl flex-wrap items-center gap-x-5 gap-y-2">
      <label className="flex min-w-60 flex-1 items-center gap-2 text-[13px]"><Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><Input autoFocus={fresh} aria-label={`Where ${row.host} leads`} value={to} disabled={disabled} placeholder="example.com/shop" inputMode="url" spellCheck={false} autoComplete="off" className="h-8" onChange={e => setTo(e.target.value)} onBlur={commit} onKeyDown={blurOnEnter} /></label>
      <span className="flex items-center gap-2 text-[13px]"><Switch id={id} size="sm" checked={use.keepPath} disabled={disabled || fresh} onCheckedChange={keepPath => void onSave({ kind: 'forward', to: use.to, keepPath })} /><label htmlFor={id} title={`${row.host}/menu leads to ${shortUrl(use.to) || 'example.com'}${use.keepPath ? '/menu' : ''}`}>Keep what comes after the slash</label></span>
    </div>
  )
}
