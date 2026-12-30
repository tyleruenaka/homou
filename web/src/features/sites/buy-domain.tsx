import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { addYears, format } from 'date-fns'
import { getCountries } from 'libphonenumber-js'
import { ArrowLeft, CircleAlert, ExternalLink, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import type { DomainOffer, DomainOrder, DomainPerson, DomainRow, DomainUse } from '@shared/domains'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { shortUrl } from '@/features/calendar/booking-links'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { useSearchParams } from '@/hooks/use-search-params'
import { ApiError, api, qs, showError } from '@/lib/api'
import { money, phoneText } from '@/lib/format'
import { useAccount, useConnections } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { toSite, useDomains, useSites } from './data'
import { DomainState, fillWebsite, mailWords, mainOf, MissingRights, Nameservers, patchDomain, putDomain, Records, Replaces, siteLabel, Step, UseSelect } from './domain-parts'

type Close = () => void
export function DomainWindows() {
  const [params, setParams] = useSearchParams(), add = params.get('add'), need = useNeed('own_domain'), { data } = useDomains(), close = () => setParams(p => { for (const k of ['add', 'site', 'name', 'made', 'from']) p.delete(k); return p }, { replace: true })
  const made = params.get('made'), row = data?.domains.find(d => d.id === made), siteId = params.get('site')
  const inside = need.missing ? <Missing /> : !data ? <Skeleton className="h-64" /> : made ? row ? <Progress row={row} onClose={close} /> : <Skeleton className="h-64" />
    : add === 'buy' ? <Buy siteId={siteId} /> : add === 'own' ? <Own siteId={siteId} /> : <Forward />
  return <Dialog open={['buy', 'own', 'forward'].includes(add ?? '')} onOpenChange={open => { if (!open) close() }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">{inside}</DialogContent></Dialog>
}
const Head = ({ title, children }: { title: string; children: ReactNode }) => <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className="text-pretty">{children}</DialogDescription></DialogHeader>
const Missing = () => <><Head title="A domain of your own">An address like example.com, that belongs to you.</Head><NeedNote name="own_domain" /></>
const useSet = () => { const [, setParams] = useSearchParams(); return (patch: Record<string, string | null>) => setParams(p => { for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true }) }

function useSlow(text: string) {
  const [slow, setSlow] = useState(text)
  useEffect(() => { const timer = setTimeout(() => setSlow(text), 400); return () => clearTimeout(timer) }, [text])
  return slow
}
const priceOf = ({ firstCents, renewCents, currency, years = 1 }: DomainOffer) => ({ first: money(firstCents ?? 0, currency), span: years > 1 ? `for the first ${years} years` : 'for the first year', after: renewCents === null ? null : money(renewCents, currency) })

function Buy({ siteId }: { siteId: string | null }) {
  const { data } = useDomains(), [params] = useSearchParams(), set = useSet(), name = params.get('name'), [offer, setOffer] = useState<DomainOffer | null>(null)
  if (!data!.rights.buy) return <><Head title="Buy a domain">Bought through your own Cloudflare account, at what it costs Cloudflare.</Head><MissingRights what="buy" /></>
  return name ? <Order key={name} name={name} known={offer?.name === name ? offer : null} siteId={siteId} onBack={() => set({ name: null })} /> : <Find onPick={o => { setOffer(o); set({ name: o.name }) }} />
}

function Find({ onPick }: { onPick: (offer: DomainOffer) => void }) {
  const { data: account } = useAccount(), [typed, setTyped] = useState(''), idea = account?.businessName ?? '', q = useSlow(typed.trim()) || idea
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({ queryKey: ['domain-search', q.toLowerCase()], enabled: !!q, placeholderData: keepPreviousData, retry: false, staleTime: 5 * 60_000, queryFn: () => api.get<DomainOffer[]>(`/domains/search${qs({ q })}`) })
  return (
    <>
      <Head title="Buy a domain">You pay what it costs Cloudflare, once a year. It belongs to you, in your own account there.</Head>
      <InputGroup><InputGroupAddon>{isFetching ? <Spinner /> : <Search />}</InputGroupAddon><InputGroupInput autoFocus aria-label="The name you want" placeholder={idea ? 'Type a name or a word' : 'yourbusiness.com'} spellCheck={false} autoCapitalize="none" autoComplete="off" value={typed} onChange={e => setTyped(e.target.value)} /></InputGroup>
      {error ? <div role="alert" className="flex flex-wrap items-center gap-3"><p className="min-w-48 flex-1 text-[13px] text-pretty text-muted-foreground">{error.message}</p><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></div>
        : !q ? <p className="py-8 text-center text-[13px] text-pretty text-muted-foreground">Short and easy to say on the phone works best.</p>
        : !data ? <ul aria-busy className="divide-y rounded-lg border">{[0, 1, 2, 3, 4].map(i => <li key={i} className="flex h-13 items-center gap-3 px-3.5"><Skeleton className="h-4 w-40" /><Skeleton className="ml-auto h-8 w-20" /></li>)}</ul>
        : !data.length ? <p className="py-8 text-center text-[13px] text-pretty text-muted-foreground">Nothing found for "{q}". Try other words.</p> : (
          <div className={cn('min-w-0 space-y-2 transition-opacity', isPlaceholderData && 'opacity-60')}>
            {!typed.trim() && <p className="text-[13px] text-muted-foreground">Ideas for {idea}</p>}
            <ul className="divide-y rounded-lg border">{data.map(o => <Offer key={o.name} offer={o} onPick={() => onPick(o)} />)}</ul>
          </div>
        )}
    </>
  )
}
function Offer({ offer, onPick }: { offer: DomainOffer; onPick: () => void }) {
  const { first, span, after } = priceOf(offer), same = after === first && !offer.years
  return (
    <li className={cn('flex min-h-13 items-center gap-3 py-2 pr-2 pl-3.5', !offer.free && 'text-muted-foreground')}>
      <div className="min-w-0 flex-1"><p className="truncate font-medium" title={offer.name}>{offer.name}</p><p className="text-[13px] text-pretty text-muted-foreground tabular-nums">{!offer.free ? offer.why : same ? `${first} a year` : `${first} ${span}${after ? `, then ${after} a year` : ''}`}</p></div>
      {offer.free && <Button variant="outline" size="sm" aria-label={`Choose ${offer.name}`} onClick={onPick}>Choose</Button>}
    </li>
  )
}

const NAMES = new Intl.DisplayNames(['en'], { type: 'region' }), COUNTRIES = getCountries().map(code => ({ code, name: NAMES.of(code) ?? code })).sort((a, b) => a.name.localeCompare(b.name))
const ASKED = ['name', 'email', 'phone', 'street', 'city', 'state', 'postal'] as const satisfies (keyof DomainPerson)[], CALLED = { name: 'a first and last name', email: 'an email', phone: 'a phone number', street: 'a street', city: 'a city', state: 'a state or region', postal: 'a postal code' }
const missingIn = (p: DomainPerson) => ASKED.filter(k => (k === 'name' ? !/\S\s+\S/.test(p.name.trim()) : !p[k].trim()))
function Person({ person, wrong, onChange }: { person: DomainPerson; wrong: (keyof DomainPerson)[]; onChange: (person: DomainPerson) => void }) {
  const id = useId(), us = person.country === 'US'
  const field = (key: keyof DomainPerson, label: string, more: { type?: string; auto?: string; hint?: string; className?: string } = {}) => <div className={cn('space-y-1.5', more.className)}><Label htmlFor={id + key}>{label}</Label><Input id={id + key} type={more.type} autoComplete={more.auto} aria-invalid={wrong.includes(key)} value={person[key]} onChange={e => onChange({ ...person, [key]: e.target.value })} />{more.hint && <p className="text-xs text-pretty text-muted-foreground">{more.hint}</p>}</div>
  return (
    <div className="grid gap-x-3 gap-y-3.5 sm:grid-cols-2">
      {field('name', 'First and last name', { auto: 'name' })}{field('organization', 'Business', { auto: 'organization' })}
      {field('email', 'Email', { type: 'email', auto: 'email', hint: 'Cloudflare may send a link here that you have to click.' })}{field('phone', 'Phone', { type: 'tel', auto: 'tel' })}
      {field('street', 'Street and number', { auto: 'street-address', className: 'sm:col-span-2' })}
      {field('city', 'City', { auto: 'address-level2' })}
      <div className="grid grid-cols-2 gap-3">{field('state', us ? 'State' : 'Region', { auto: 'address-level1' })}{field('postal', us ? 'ZIP code' : 'Postal code', { auto: 'postal-code' })}</div>
      <div className="space-y-1.5 sm:col-span-2"><Label htmlFor={`${id}country`}>Country</Label><Select value={person.country} onValueChange={country => onChange({ ...person, country })}><SelectTrigger id={`${id}country`} className="w-full"><SelectValue /></SelectTrigger><SelectContent position="popper" className="max-h-72">{COUNTRIES.map(c => <SelectItem key={c.code} value={c.code}>{c.name}</SelectItem>)}</SelectContent></Select></div>
    </div>
  )
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => <div className="flex items-baseline justify-between gap-4 px-3.5 py-2.5"><dt className="shrink-0 text-muted-foreground">{label}</dt><dd className="min-w-0 text-right text-pretty">{children}</dd></div>
type Trouble = { message: string; link?: string; code: string }
const LINKS: Record<string, string> = { no_card: 'Add a card at Cloudflare', agreement: 'Open the page at Cloudflare', premium: 'Open the page at Cloudflare', no_right: 'Open your tokens at Cloudflare' }

function Order({ name, known, siteId, onBack }: { name: string; known: DomainOffer | null; siteId: string | null; onBack: () => void }) {
  const set = useSet(), { data: view } = useDomains(), { data: sites } = useSites(), { data: checked, error, refetch } = useQuery({ queryKey: ['domain-check', name], queryFn: async () => (await api.post<DomainOffer[]>('/domains/check', { names: [name] }))[0], retry: false, staleTime: 60_000 })
  const { data: account } = useAccount(), { data: connections } = useConnections(), { data: person } = useQuery({ queryKey: ['domain-person'], queryFn: async () => { const known = await api.get<DomainPerson>('/domains/person'); return { ...known, street: known.street || (account?.address ?? '').replace(/\s*\n\s*/g, ', ') } }, enabled: !!account })
  const [newer, setNewer] = useState<DomainOffer | null>(null), [typed, setTyped] = useState<DomainPerson | null>(null), [editing, setEditing] = useState(false), [autoRenew, setAutoRenew] = useState(true), [use, setUse] = useState<DomainUse | null>(null), [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<Trouble | null>(null), [asked, setAsked] = useState(false), [share, setShare] = useState(false), box = useRef<HTMLElement>(null)
  const offer = newer ?? checked ?? known, who = typed ?? person, leads: DomainUse = use ?? (siteId ? { kind: 'site', siteId } : sites?.length === 1 ? { kind: 'site', siteId: sites[0].id } : { kind: 'none' })
  const back = <Button variant="ghost" size="sm" className="-ml-2.5 w-fit text-muted-foreground max-sm:mx-auto" disabled={busy} onClick={onBack}><ArrowLeft />Other names</Button>
  if (error) return <><Head title={name}>The price could not be looked up.</Head><p role="alert" className="text-pretty">{error.message}</p><DialogFooter>{back}<Button variant="outline" onClick={() => void refetch()}>Try again</Button></DialogFooter></>
  if (!offer || !who || !account) return <><Head title={name}>Looking up the price</Head><Skeleton className="h-56" /></>
  if (!offer.free) return <><Head title={name}>{offer.why === 'Taken' ? 'Somebody else has this one already.' : `${offer.why}.`}</Head>{back}</>
  const { first, after } = priceOf(offer), years = offer.years ?? 1, renews = format(addYears(new Date(), years), 'MMMM d, yyyy'), missing = missingIn(who), form = editing || missingIn(person!).length > 0, wrong = asked ? missing : [], unsaid = [!account.address && 'address', !account.ownerPhone && !connections?.phone.number && 'phone number'].filter(Boolean).join(' and ')
  const keep = () => {
    const { street, city, state, postal, phone } = who, news = { ...(share && !account.address && { address: `${street}, ${city}, ${state} ${postal}` }), ...(share && !account.ownerPhone && { ownerPhone: phone }), }
    if (Object.keys(news).length) void api.patch('/account', news).catch(showError)
    if (leads.kind === 'site') fillWebsite(name)
  }
  const buy = async () => {
    if (missing.length) { setAsked(true); setTimeout(() => box.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus()); return }
    setBusy(true); setTrouble(null)
    const order: DomainOrder = { name, years, autoRenew, person: who, firstCents: offer.firstCents!, renewCents: offer.renewCents, currency: offer.currency, siteId: leads.kind === 'site' ? leads.siteId : null }
    try { const row = putDomain(await api.post<DomainRow>('/domains/buy', order)); keep(); set({ made: row.id }) } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError('This did not work. Try again.', 'internal')
      if (e.code === 'price_changed' || e.code === 'taken') setNewer(e.data ?? null)
      setTrouble({ message: e.message, code: e.code, link: e.data?.link })
    } finally { setBusy(false) }
  }
  return (
    <>
      <Head title={`Buy ${name}`}>Look it over. Nothing is bought before you click the button below.</Head>
      <dl className="divide-y rounded-lg border tabular-nums">
        <Fact label="Now"><b className="font-medium">{first}</b><span className="block text-[13px] text-muted-foreground">{years > 1 ? `For ${years} years, the least there is for this ending` : 'For the first year'}</span></Fact>
        <Fact label="After that">{after ? `${after} a year` : 'Not known yet'}<span className="block text-[13px] text-muted-foreground">{autoRenew ? `The next time around ${renews}` : `Only if you turn renewing on. Otherwise it ends on ${renews}`}</span></Fact>
        <div className="flex items-center justify-between gap-4 px-3.5 py-2.5"><label htmlFor="buy-renew"><span className="block">Renew by itself</span><span className="block text-[13px] text-pretty text-muted-foreground">So nobody else can take it. You can turn it off at any time.</span></label><Switch id="buy-renew" checked={autoRenew} disabled={busy} onCheckedChange={setAutoRenew} /></div>
        {!!sites?.length && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 py-2.5"><span className="text-muted-foreground">Leads to</span><Select value={leads.kind === 'site' ? leads.siteId : 'none'} disabled={busy} onValueChange={v => setUse(v === 'none' ? { kind: 'none' } : { kind: 'site', siteId: v })}><SelectTrigger size="sm" aria-label="What it leads to" className="max-w-64"><SelectValue /></SelectTrigger><SelectContent position="popper" align="end">{sites.map(s => <SelectItem key={s.id} value={s.id}>{siteLabel(s, sites)}</SelectItem>)}<SelectItem value="none">Nothing for now</SelectItem></SelectContent></Select></div>}
      </dl>
      <section ref={box} aria-labelledby="buy-who" className="space-y-3">
        <div className="flex items-start justify-between gap-3"><div><h3 id="buy-who" className="font-medium">Registered to</h3><p className="text-[13px] text-pretty text-muted-foreground">Has to be true. The public does not see it, only the office that keeps the list of domains.</p></div>{!form && <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>Change</Button>}</div>
        {form ? <Person person={who} wrong={wrong} onChange={setTyped} /> : <p className="rounded-lg bg-muted/60 px-3.5 py-3 text-[13px] text-pretty">{[who.name, who.organization].filter(Boolean).join(', ')}<br />{who.street}, {who.city}, {who.state} {who.postal}, {NAMES.of(who.country)}<br />{who.email}, {phoneText(who.phone)}</p>}
        {unsaid && !!sites?.length && <label className="flex items-start gap-2.5"><Checkbox checked={share} disabled={busy} onCheckedChange={v => setShare(v === true)} className="mt-0.5" /><span>Use this {unsaid} on my website too<span className="block text-[13px] text-pretty text-muted-foreground">Goes into your business details, and everybody can see it on your website.</span></span></label>}
      </section>
      {trouble && <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-destructive/10 px-3.5 py-3"><CircleAlert className="size-4 shrink-0 text-destructive" /><p className="min-w-52 flex-1 text-[13px] text-pretty">{trouble.message}</p>{trouble.link && <Button variant="outline" size="sm" asChild><a href={trouble.link} target="_blank" rel="noreferrer">{LINKS[trouble.code] ?? 'Open Cloudflare'}<ExternalLink /></a></Button>}</div>}
      <p className="text-[13px] text-pretty text-muted-foreground">Cloudflare charges <a href={view!.accountUrl?.card} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">the card on your account there</a>. A domain cannot be returned, and the money does not come back.</p>
      {wrong.length > 0 && <p role="alert" className="text-[13px] text-pretty text-destructive">Still missing: {new Intl.ListFormat('en').format(wrong.map(k => CALLED[k]))}.</p>}
      <DialogFooter className="items-center sm:justify-between">{back}<Button className="max-w-full max-sm:w-full" disabled={busy} onClick={() => void buy()}>{busy && <Spinner />}<span className="truncate">{busy ? 'Buying it' : `Buy ${name} for ${first}`}</span></Button></DialogFooter>
    </>
  )
}

function Progress({ row, onClose }: { row: DomainRow; onClose: Close }) {
  const navigate = useNavigate(), { data: sites } = useSites(), use = row.use, site = use.kind === 'site' ? sites?.find(s => s.id === use.siteId) : undefined, [params] = useSearchParams(), bought = !!row.bought || params.get('add') === 'buy'
  const isMine = !['buying', 'confirm_email', 'nameservers'].includes(row.state) && (row.state !== 'problem' || !!row.bought || !bought), ready = ['on', 'idle'].includes(row.state), goal = use.kind === 'site' ? `${site?.name ?? 'Your website'} is on it` : use.kind === 'forward' ? `It leads to ${shortUrl(use.to)}` : 'You choose what it leads to'
  const say = <p className="text-[13px] text-pretty text-muted-foreground">{row.text}</p>, here = (state: DomainRow['state'][]) => state.includes(row.state) && say
  return (
    <>
      <Head title={row.state === 'on' ? `${row.host} works` : row.host}>{row.state === 'on' ? 'It is yours, and people can open it.' : 'You can close this. It goes on by itself, and you get a notice when it works.'}</Head>
      {row.state === 'problem' && <div role="alert" className="flex gap-3 rounded-lg bg-destructive/10 px-3.5 py-3 text-[13px]"><CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" /><p className="text-pretty">{row.text}</p></div>}
      {!bought && row.state === 'nameservers' ? (row.nameservers.length ? <><Nameservers row={row} /><p className="rounded-lg bg-muted/60 px-3.5 py-3 text-[13px] text-pretty">{mailWords(row.text)}</p><Records row={row} /></> : <p role="status" className="flex items-start gap-2.5 py-4 text-pretty"><Spinner className="mt-0.5 shrink-0" />{row.text}</p>) : (
        <ol role="status" className="space-y-5 py-2">
          <Step n={1} title={!bought ? 'It is connected' : isMine ? 'It is yours' : row.state === 'confirm_email' ? 'Confirm your email' : row.state === 'problem' ? 'It was not bought' : 'Buying it'} done={isMine} busy={row.state === 'buying'}>{here(['buying', 'confirm_email'])}</Step>
          <Step n={2} title="Cloudflare gets it ready" done={ready} busy={row.state === 'certificate'}>{here(['certificate'])}</Step>
          <Step n={3} title={goal} done={row.state === 'on'}>
            {row.state === 'idle' && (site ? <><p className="text-[13px] text-pretty text-muted-foreground">As soon as you publish it. That is one click in the editor.</p><Button size="sm" variant="outline" asChild><Link to={toSite(site.id)}>Open the website here</Link></Button></> : use.kind === 'none' && <UseSelect use={use} label={`What ${row.host} leads to`} onChange={next => { if (next === 'ask') { onClose(); void navigate('/sites?tab=domains') } else void patchDomain(row.id, { use: next }) }} />)}
          </Step>
        </ol>
      )}
      <DialogFooter>{row.state === 'on' ? <><Button variant="outline" onClick={onClose}>Close</Button><Button asChild><a href={`https://${row.www ? 'www.' : ''}${row.host}`} target="_blank" rel="noreferrer">Open {row.host}<ExternalLink /></a></Button></> : <><span className="mr-auto self-center"><DomainState row={row} /></span><Button variant="outline" onClick={onClose}>Close</Button></>}</DialogFooter>
    </>
  )
}

const cleanHost = (typed: string) => typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '')
function useAdding(use: (id: string) => DomainUse | null) {
  const set = useSet(), [busy, setBusy] = useState(false), [problem, setProblem] = useState('')
  const add = async (host: string, id?: string) => {
    setBusy(true); setProblem('')
    try {
      const made = id ?? putDomain(await api.post<DomainRow>('/domains', { host })).id, next = use(made)
      if (!next || await patchDomain(made, { use: next, replace: true })) set({ made })
    } catch (err) { setProblem(err instanceof Error ? err.message : 'This did not work. Try again.') } finally { setBusy(false) }
  }
  return { add, busy, problem, setProblem }
}

function Own({ siteId }: { siteId: string | null }) {
  const { data } = useDomains(), { data: sites } = useSites(), [host, setHost] = useState(''), [use, setUse] = useState<DomainUse | null>(null), leads: DomainUse = use ?? (siteId ? { kind: 'site', siteId } : sites?.length === 1 ? { kind: 'site', siteId: sites[0].id } : { kind: 'none' }), { add, busy, problem, setProblem } = useAdding(() => (leads.kind === 'none' ? null : leads)), id = useId()
  if (!data!.rights.dns) return <><Head title="Connect a domain">It stays where you bought it, and leads to your website from here.</Head><MissingRights what="dns" /></>
  return (
    <form className="contents" onSubmit={e => { e.preventDefault(); if (host.trim() && !busy) void add(cleanHost(host)) }}>
      <Head title="Connect a domain">You keep it where you bought it. Next you get two names to put in there.</Head>
      <div className="space-y-1.5"><Label htmlFor={id}>Your domain</Label><Input id={id} autoFocus value={host} disabled={busy} placeholder="example.com" inputMode="url" spellCheck={false} autoCapitalize="none" autoComplete="off" aria-invalid={!!problem} onChange={e => { setHost(e.target.value); setProblem('') }} />{problem && <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p>}</div>
      {!!sites?.length && <div className="space-y-1.5"><Label>Leads to</Label><Select value={leads.kind === 'site' ? leads.siteId : 'none'} disabled={busy} onValueChange={v => setUse(v === 'none' ? { kind: 'none' } : { kind: 'site', siteId: v })}><SelectTrigger aria-label="What it leads to" className="w-full"><SelectValue /></SelectTrigger><SelectContent position="popper">{sites.map(s => <SelectItem key={s.id} value={s.id}>{siteLabel(s, sites)}</SelectItem>)}<SelectItem value="none">Nothing for now</SelectItem></SelectContent></Select></div>}
      <Replaces host={cleanHost(host) || 'your domain'} nothing={leads.kind === 'none'} />
      <DialogFooter><Button type="submit" disabled={!host.trim() || busy}>{busy && <Spinner />}{busy ? 'Looking at it' : 'Go on'}</Button></DialogFooter>
    </form>
  )
}

const OTHER = 'other'
function Forward() {
  const { data } = useDomains(), [params] = useSearchParams(), all = data!.domains.filter(d => d.state !== 'buying'), [from, setFrom] = useState(params.get('from') ?? all.find(d => d.use.kind === 'none')?.id ?? OTHER), [host, setHost] = useState(''), { data: sites } = useSites(), online = sites?.filter(s => s.url) ?? [], main = all.find(d => d.use.kind === 'site' && d.id !== from), [typedTo, setTo] = useState<string | null>(null), to = typedTo ?? (main ? mainOf(main) : online.length === 1 ? shortUrl(online[0].url!) : ''), [keepPath, setKeepPath] = useState(true), { add, busy, problem, setProblem } = useAdding(() => ({ kind: 'forward', to: to.trim(), keepPath })), id = useId()
  const own = all.find(d => d.id === from), name = own?.host ?? (cleanHost(host) || 'old-example.com'), target = to.trim().replace(/^https?:\/\//, '').replace(/\/$/, '') || 'example.com', leads = own?.use.kind === 'site' || own?.use.kind === 'forward'
  if (!data!.rights.dns) return <><Head title="Forward a domain">Whoever opens one address lands on another.</Head><MissingRights what="dns" /></>
  return (
    <form className="contents" onSubmit={e => { e.preventDefault(); if (to.trim() && (own || host.trim()) && !busy) void add(cleanHost(host), own?.id) }}>
      <Head title="Forward a domain">Whoever opens one address lands on another. Good for an old name, or a second spelling.</Head>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}from`}>From</Label>
        {all.length > 0 && <Select value={own ? from : OTHER} disabled={busy} onValueChange={setFrom}><SelectTrigger aria-label="Which domain" className="w-full"><SelectValue /></SelectTrigger><SelectContent position="popper">{all.map(d => <SelectItem key={d.id} value={d.id}>{d.host}</SelectItem>)}<SelectItem value={OTHER}>Another one I have</SelectItem></SelectContent></Select>}
        {!own && <Input id={`${id}from`} autoFocus value={host} disabled={busy} placeholder="old-example.com" inputMode="url" spellCheck={false} autoCapitalize="none" autoComplete="off" onChange={e => { setHost(e.target.value); setProblem('') }} />}
        {leads && <p className="text-[13px] text-pretty text-warning">It leads somewhere else now. That stops.</p>}
      </div>
      <div className="space-y-1.5"><Label htmlFor={`${id}to`}>To</Label><Input id={`${id}to`} autoFocus={!!own} value={to} disabled={busy} placeholder="example.com" inputMode="url" spellCheck={false} autoCapitalize="none" autoComplete="off" onChange={e => { setTo(e.target.value); setProblem('') }} /></div>
      <label className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-2.5"><span><span className="block">Keep what comes after the slash</span><span className="block text-[13px] wrap-anywhere text-muted-foreground">{name}/menu leads to {target}{keepPath ? '/menu' : ''}</span></span><Switch checked={keepPath} disabled={busy} onCheckedChange={setKeepPath} /></label>
      {problem && <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p>}
      {!leads && <Replaces host={own?.host ?? (cleanHost(host) || 'your domain')} />}
      <DialogFooter><Button type="submit" disabled={!to.trim() || (!own && !host.trim()) || busy}>{busy && <Spinner />}Forward it</Button></DialogFooter>
    </form>
  )
}
