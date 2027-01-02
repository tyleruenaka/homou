import { Check, ChevronDown, CornerUpRight, ExternalLink, Globe } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { DomainRow, DomainsView, DomainUse } from '@shared/domains'
import type { SiteRow } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { shortUrl } from '@/features/calendar/booking-links'
import { CopyText } from '@/features/settings/widget-install'
import { api, qs } from '@/lib/api'
import { putBack, queryClient, useMe, type Account } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { useDomains, useSites } from './data'

export const DOMAINS = ['domains']
export type DomainPatch = { use?: DomainUse; www?: boolean; autoRenew?: boolean; replace?: boolean }
export const putDomain = (row: DomainRow) => { queryClient.setQueryData<DomainsView>(DOMAINS, old => old && { ...old, domains: old.domains.some(d => d.id === row.id) ? old.domains.map(d => (d.id === row.id ? row : d)) : [...old.domains, row] }); return row }
export async function patchDomain(id: string, patch: DomainPatch): Promise<DomainRow | null> {
  queryClient.setQueryData<DomainsView>(DOMAINS, old => old && { ...old, domains: old.domains.map(d => (d.id === id ? { ...d, ...(patch.use && { use: patch.use }), ...(patch.www !== undefined && { www: patch.www }), ...(patch.autoRenew !== undefined && d.bought && { bought: { ...d.bought, autoRenew: patch.autoRenew } }) } : d)) })
  try { const row = putDomain(await api.patch<DomainRow>(`/domains/${id}`, patch)); if (patch.use?.kind === 'site') fillWebsite(mainOf(row)); return row } catch (err) { putBack('domains')(err); return null }
}
export const fillWebsite = (host: string) => { const account = queryClient.getQueryData<Account>(['settings', 'account']); if (account && !account.website) void api.patch('/account', { website: `https://${host}` }).catch(() => {}) }
export const useDomainRoles = () => { const me = useMe(); return { owner: !me || me.role === 'owner', admin: !me || me.role !== 'member' } }
export const domainAdd = (what: 'buy' | 'own' | 'forward', more: { site?: string; from?: string } = {}) => `/sites${qs({ tab: 'domains', add: what, ...more })}`

const WAITS = 'bg-warning'
const STATES: Record<DomainRow['state'], { text: string; dot: string; busy?: boolean }> = {
  on: { text: 'Works', dot: 'bg-success' }, certificate: { text: 'Getting ready', dot: WAITS, busy: true }, nameservers: { text: 'Change its nameservers', dot: WAITS }, confirm_email: { text: 'Confirm the email from Cloudflare', dot: WAITS },
  buying: { text: 'Being bought', dot: WAITS, busy: true }, problem: { text: 'Needs you', dot: 'bg-destructive' }, idle: { text: 'Ready', dot: 'bg-muted-foreground/50' },
}
export function DomainState({ row }: { row: DomainRow }) {
  const s = STATES[row.state], text = row.state === 'idle' ? (row.use.kind === 'site' ? 'Waits for your website' : 'Not used yet') : row.state === 'nameservers' && !row.nameservers.length ? 'Getting ready' : s.text
  return <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap text-muted-foreground"><span className={cn('size-1.5 rounded-full', s.dot, s.busy && 'animate-pulse')} />{text}</span>
}
export const mainOf = (d: DomainRow) => (d.www ? `www.${d.host}` : d.host)

export const Replaces = ({ host, nothing }: { host: string; nothing?: boolean }) => <p className="text-[13px] text-pretty text-muted-foreground">{nothing ? `Email at ${host} keeps working.` : `If there is a website at ${host} now, this takes its place. Email there keeps working.`}</p>

export function Nameservers({ row }: { row: DomainRow }) {
  if (row.state !== 'nameservers' || !row.nameservers.length) return null
  return (
    <ol className="max-w-2xl space-y-4">
      <Step n={1} title="Open the company where you bought it"><p className="text-[13px] text-pretty text-muted-foreground">Sign in there, open {row.host}, and look for "Nameservers" or "DNS". Choose "Custom" or "Use my own" when it asks. If there is a switch called DNSSEC, turn it off first.</p></Step>
      <Step n={2} title="Put these two in, and take the old ones out">
        <ul className="divide-y rounded-lg border bg-background">{row.nameservers.map(n => <li key={n} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3"><code className="min-w-0 flex-1 truncate text-[13px]">{n}</code><CopyText text={n} variant="ghost" /></li>)}</ul>
      </Step>
      <Step n={3} title="Save there. The rest goes by itself"><p className="text-[13px] text-pretty text-muted-foreground">It can take a few minutes, and up to a day. The CRM keeps looking, and you get a notice when it works.</p></Step>
    </ol>
  )
}
export function Records({ row }: { row: DomainRow }) {
  if (!row.records?.length || row.state !== 'nameservers') return null
  return (
    <Collapsible defaultOpen className="max-w-2xl">
      <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm" className="group -ml-2.5 text-muted-foreground"><ChevronDown className="-rotate-90 transition-transform group-data-[state=open]:rotate-0" />See {row.records.length === 1 ? 'the record' : `the ${row.records.length} records`}</Button></CollapsibleTrigger>
      <CollapsibleContent className="pt-2">
        <ul className="divide-y rounded-lg border text-[13px]">{row.records.map((r, i) => <li key={i} className="flex flex-wrap items-baseline gap-x-3 px-3 py-1.5"><span className="w-12 shrink-0 text-muted-foreground">{r.type}</span><span className="min-w-0 wrap-anywhere">{r.name}</span><span className="min-w-0 flex-1 basis-40 text-muted-foreground wrap-anywhere sm:text-right">{r.value}</span></li>)}</ul>
      </CollapsibleContent>
    </Collapsible>
  )
}
export function Step({ n, title, done, busy, children }: { n: number; title: ReactNode; done?: boolean; busy?: boolean; children?: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className={cn('grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums', done && 'bg-success/15 text-success')}>{done ? <Check className="size-3" /> : busy ? <Spinner className="size-3" /> : n}</span>
      <div className="min-w-0 flex-1 space-y-2"><p className="leading-5 font-medium">{title}</p>{children}</div>
    </li>
  )
}

const Tick = ({ names, as }: { names: string[]; as: string }) => <ul className="space-y-1.5">{names.map(name => <li key={name} className="flex flex-wrap items-center gap-1.5 text-[13px]">{[name, as].map(p => <span key={p} className="rounded-md border bg-muted/50 px-2 py-0.5">{p}</span>)}</li>)}</ul>
export function MissingRights({ what }: { what: 'dns' | 'buy' }) {
  const { data, refetch } = useDomains(), [state, setState] = useState<'' | 'looking' | 'no'>(''), buys = what === 'buy', zone = !data?.rights.dns, small = 'text-[13px] text-pretty text-muted-foreground'
  const look = async () => { setState('looking'); const { data } = await refetch(); setState(data?.rights[what] ? '' : 'no') }
  return (
    <div className="space-y-4">
      <p className="text-pretty text-muted-foreground">{buys ? 'Cloudflare is connected, but the CRM may not buy anything there yet. You allow that once, and it still only buys when you click.' : 'Cloudflare is connected, but the CRM may not change domains there yet. You allow that once.'}</p>
      <ol className="space-y-4">
        <Step n={1} title="Open your tokens at Cloudflare"><p className={small}>Find the one called "Homou", click the three dots at the end of its line and choose "Edit".</p><Button variant="outline" size="sm" asChild><a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noreferrer">Open Cloudflare<ExternalLink /></a></Button></Step>
        {buys && <Step n={2} title={'Click the pencil next to "Account policy"'}><p className={small}>Search for "registrar" and tick "Admin" in this line, not in the one called "Sandbox":</p><Tick names={['Registrar: Domains']} as="Admin" /><p className={small}>Close it with the X at its top right. What you ticked stays.</p></Step>}
        {zone && <Step n={buys ? 3 : 2} title={'Click the pencil next to "Zone policy"'}><p className={small}>{buys ? 'So the domain can lead to your website. ' : ''}Open "DNS & Zones" and tick "Edit" in these three lines:</p><Tick names={['DNS', 'Zone', 'Zone Settings']} as="Edit" /></Step>}
        <Step n={2 + Number(buys) + Number(zone)} title={'Choose "Continue to summary", then "Update token"'}><p className={small}>The token itself stays the same, so there is nothing to copy.</p></Step>
      </ol>
      {buys && data?.accountUrl && <p className={small}>Before it sells you a domain, Cloudflare also wants <a href={data.accountUrl.card} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">a card</a> and <a href={data.accountUrl.contact} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">a default contact</a> in your account there.</p>}
      <div className="flex flex-wrap items-center gap-3"><Button size="sm" disabled={state === 'looking'} onClick={() => void look()}>{state === 'looking' && <Spinner />}I did that</Button>{state === 'no' && <p role="alert" className={cn('min-w-48 flex-1', small)}>Cloudflare still says no. It can take a minute after you saved it.</p>}</div>
    </div>
  )
}

export const siteLabel = (site: SiteRow, all: SiteRow[]) => (all.some(s => s.id !== site.id && s.name === site.name) ? `${site.name} (${site.url ? shortUrl(site.url) : 'not online'})` : site.name)
const FORWARD = 'forward', NONE = 'none'
export function UseSelect({ use, label, disabled, onChange }: { use: DomainUse; label: string; disabled?: boolean; onChange: (use: DomainUse | 'ask') => void }) {
  const { data: sites } = useSites(), value = use.kind === 'site' ? use.siteId : use.kind
  return (
    <Select value={value} disabled={disabled} onValueChange={v => onChange(v === FORWARD ? 'ask' : v === NONE ? { kind: 'none' } : { kind: 'site', siteId: v })}>
      <SelectTrigger size="sm" aria-label={label} className="max-w-full"><SelectValue /></SelectTrigger>
      <SelectContent position="popper" align="start">
        {!!sites?.length && <><SelectGroup>{sites.map(s => <SelectItem key={s.id} value={s.id}><Globe />{siteLabel(s, sites)}</SelectItem>)}</SelectGroup><SelectSeparator /></>}
        <SelectItem value={FORWARD}><CornerUpRight />{use.kind === 'forward' ? 'Another address' : 'Forward to another address'}</SelectItem>
        <SelectItem value={NONE}>Nothing</SelectItem>
      </SelectContent>
    </Select>
  )
}

export const mailWords = (text: string) => text.replace(/^.*?goes on here by itself\. /, '')
