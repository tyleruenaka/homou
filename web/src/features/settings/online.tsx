import { useMutation, useQuery } from '@tanstack/react-query'
import { CircleAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Link } from 'react-router'
import { CARDS } from '@shared/connections'
import { outgrown, sizeFor, whenFree, type HostBefore, type HostCard, type HostKey, type HostNote, type HostUsage, type HostView } from '@shared/host'
import { BrandTile } from '@/components/app/brand-logo'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { macApp, tellApp } from '@/features/leads/app'
import { useGo, useNeed } from '@/features/needs/use-need'
import { CodeSetup, PasswordForm } from '@/features/team/password'
import { Together } from '@/features/workspaces/together'
import { api } from '@/lib/api'
import { BASE } from '@/lib/place'
import { queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Address } from './address'
import { TeamAddress } from './google-account'
import { Estimates, Outgrown, Sizes } from './memory'
import { Going, HOST, useHost } from './online-going'

const BEFORE = [...HOST, 'before']
const show = (view: HostView) => { queryClient.setQueryData(HOST, view) }
const CARD = { cloudflare: 'cloud', vercel: 'vercel' } as const
/** The CRM has closed here, and the page that says how it goes takes the place of all of it. */
function useLeave(view: HostView | undefined) {
  const left = !!view && !view.online && !['here', 'making'].includes(view.phase)
  useEffect(() => { if (left) location.reload() }, [left])
}

export const HostedTogether = ({ className }: { className?: string }) => <Together className={className} to="/settings/connections#online" says={first => `All workspaces are hosted together. You start that in ${first}.`} />

/** "Run it online": a line of its own below the connections. Which company, and one button. */
export function OnlineSettings() {
  const { data: view, error, refetch } = useHost()
  useLeave(view)
  if (error && !view) return <div className="flex items-center gap-3 p-4"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
  if (!view) return <Skeleton className="h-28" />
  if (view.online) return <div className="p-4"><RunsHere view={view} /></div>
  if (BASE) return <HostedTogether className="bg-transparent" />
  if (view.phase !== 'here') return <Going view={view} className="p-4" />
  return (
    <div className="divide-y">
      <div className="px-4 py-3"><p className="text-[13px] text-pretty text-muted-foreground">Your CRM runs day and night on your own account, also with this computer off, and your team signs in from anywhere. You can bring it back whenever you like.</p></div>
      {view.leftover ? <Leftover view={view} /> : view.cards.map(c => <HostRow key={c.key} card={c} on={!!view.connected[c.key]} />)}
    </div>
  )
}
function HostRow({ card, on }: { card: HostCard; on: boolean }) {
  const key = CARD[card.key], { mark } = CARDS.find(c => c.key === key)! as { mark?: string }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <BrandTile brand={card.key} name={card.name} />
      <div className="min-w-40 flex-1"><p className="font-medium">{card.name}{mark && <Mark>{mark}</Mark>}</p><p className="text-[13px] text-pretty text-muted-foreground">{card.price}</p></div>
      {on ? <HostIt card={card} /> : <Button asChild variant="outline" size="sm"><Link to={`/settings/connections#${key}`}>Connect</Link></Button>}
    </div>
  )
}
export const Mark = ({ children }: { children: string }) => <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal whitespace-nowrap text-muted-foreground">{children}</span>

/** On the card of a connected company: the whole CRM there. */
export function HostPanel({ host }: { host: HostKey }) {
  const { data: view } = useHost(), card = view?.cards.find(c => c.key === host)
  useLeave(view)
  if (view?.online) return view.host?.key === host ? <RunsHere view={view} /> : null
  if (BASE || !view || !card || !view.connected[host]) return null
  const here = view.host?.key === host
  if (view.phase !== 'here') return here ? <Going view={view} /> : null
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border px-4 py-3">
      {view.leftover ? here ? <Leftover view={view} bare /> : null : <>
        <div className="min-w-56 flex-1"><p className="font-medium">Your whole CRM</p><p className="text-[13px] text-pretty text-muted-foreground">Runs there day and night, also with this computer off, and your team signs in from anywhere. {card.price}.</p>{card.memory && <Estimates className="mt-2" />}</div>
        <HostIt card={card} primary />
      </>}
    </div>
  )
}

function HostIt({ card, primary }: { card: HostCard; primary?: boolean }) {
  const [open, setOpen] = useState(false), store = useNeed('vercel_store')
  if (card.key === 'vercel' && store.missing) return <Button asChild variant="outline" size="sm"><Link to="/settings/connections#supabase">Connect Supabase</Link></Button>
  return <><Button size="sm" variant={primary ? 'default' : 'outline'} onClick={() => setOpen(true)}>Host it on {card.name}</Button><HostWindow card={card} open={open} setOpen={setOpen} /></>
}
export function HostWindow({ card, open, setOpen, onBegun }: { card: HostCard; open: boolean; setOpen: (open: boolean) => void; onBegun?: () => void }) {
  const [step, setStep] = useState<'know' | 'password' | 'code'>('know'), [picked, pick] = useState<number>()
  const { data: before, refetch } = useQuery({ queryKey: [...BEFORE, card.key], queryFn: () => api.get<HostBefore>(`/host/before?host=${card.key}`), staleTime: 0, enabled: open })
  const many = before?.workspaces ?? 1, gb = picked ?? sizeFor(many)
  const begin = useMutation({ mutationFn: () => api.post<HostView>('/host/begin', { host: card.key, ...(card.memory && { memory: gb }) }), onSuccess: view => { setOpen(false); show(view); onBegun?.() } }), sign = before?.signIn, stops = before?.notes.some(n => n.stop)
  useLayoutEffect(() => { if (open) { setStep('know'); pick(undefined) } }, [open])
  const on = async () => {
    const { signIn } = (await refetch()).data ?? { signIn: null }
    if (!signIn) return
    if (!signIn.password) setStep('password'); else if (!signIn.code) setStep('code'); else { setStep('know'); begin.mutate() }
  }
  return (
    <Dialog open={open} onOpenChange={o => { if (!begin.isPending) setOpen(o) }}>
      <DialogContent className="max-h-[calc(100svh-3rem-var(--room-top))] overflow-y-auto sm:max-w-lg">
        {step === 'know' ? <>
          <DialogHeader><DialogTitle>Host your CRM on {card.name}?</DialogTitle><DialogDescription className="text-pretty">You can go on working while it is prepared. Then it closes here for a few minutes, everything is copied and counted, and it opens online under an address of its own. If something goes wrong on the way, it goes on or stays here.</DialogDescription></DialogHeader>
          <ul className="list-disc space-y-1.5 pl-4 text-[13px] text-pretty marker:text-muted-foreground/50">
            {(card.facts.length ? card.facts : [card.price]).map(f => <li key={f}>{f}</li>)}
            <li>Afterwards this computer may be off, and the app opens your CRM online. Keep it all the same: only from here you can update your online CRM, change its domain, bring it back, or get in again when you lost your password.</li>
            <li>Mailboxes that are connected go on. Before you connect another one, Google has to know the new address. You get it to copy.</li>
            <li>New lists in your Downloads folder do not come in by themselves any more. Lead platforms still open inside the app.</li>
            {!card.facts.some(f => /can read/.test(f)) && <li>Whoever can open your {card.name} account can read everything in your CRM.</li>}
          </ul>
          {card.memory && <div className="space-y-2.5"><p className="font-medium">How much memory should it have?</p>{before ? <><Sizes value={gb} onChange={pick} region={card.memory.region} /><Outgrown>{outgrown(gb, many)}</Outgrown></> : <Skeleton className="h-30.5" />}<Estimates /></div>}
          <Notes notes={before?.notes ?? []} />
          {sign && !sign.email && <p className="flex items-start gap-2 text-[13px] text-pretty"><CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /><span>Online you sign in with your email, and it is not in here yet. <Link to="/settings/profile#ownerEmail" className="font-medium underline-offset-4 hover:underline">Add it</Link></span></p>}
          <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button disabled={!sign?.email || stops || begin.isPending} onClick={() => void on()}>{begin.isPending && <Spinner />}{sign?.email && !(sign.password && sign.code) ? 'Continue' : 'Host it'}</Button></DialogFooter>
        </> : step === 'password' ? <>
          <DialogHeader><DialogTitle>Choose a password</DialogTitle><DialogDescription>Online everybody signs in, you too, with {sign?.email} and this password. At this computer nobody asks for it before that.</DialogDescription></DialogHeader>
          <PasswordForm action="Continue" onDone={() => void on()} />
        </> : <>
          <DialogHeader><DialogTitle>Six digits from your phone</DialogTitle><DialogDescription>So a password alone lets nobody in. This is the last step.</DialogDescription></DialogHeader>
          <CodeSetup onDone={() => void on()} />
        </>}
      </DialogContent>
    </Dialog>
  )
}
function Notes({ notes }: { notes: HostNote[] }) {
  const open = 'font-medium underline-offset-4 hover:underline'
  if (!notes.length) return null
  return <ul className="space-y-2">{notes.map(n => <li key={n.key} className="flex items-start gap-2 text-[13px] text-pretty"><CircleAlert className={cn('mt-0.5 size-3.5 shrink-0', n.stop ? 'text-warning' : 'text-muted-foreground')} /><span className="min-w-0">{n.text}{n.link && <> {n.link.startsWith('/w/') ? <a href={n.link} className={open}>Open it</a> : <Link to={n.link} className={open}>Open it</Link>}</>}</span></li>)}</ul>
}

/** On the online copy itself. */
function RunsHere({ view }: { view: HostView }) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5"><p className="text-pretty">Your CRM runs here, at {view.host?.name}. This is its address, for you and your team:</p><Address url={view.address!} name="your CRM" /></div>
      {view.usage && <FreeDay usage={view.usage} />}
      <TeamAddress />
      {BASE ? <Together to={`/settings/connections#${view.memory ? 'vercel' : 'online'}`} says={first => `All workspaces are hosted together, and you look after that in ${first}.`} /> : macApp ? <Button variant="outline" size="sm" onClick={() => void tellApp({ do: 'home' })}>Use your own domain, or bring it back</Button>
        : <p className="text-[13px] text-pretty text-muted-foreground">To use a domain of your own, to update it, to bring it back, or when you lost your password, open Homou on the computer you put it online from. No other one can do that, so keep it.</p>}
    </div>
  )
}
function FreeDay({ usage: { share, until } }: { usage: HostUsage }) {
  const percent = Math.floor(share * 100)
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap justify-between gap-x-4"><p>Cloudflare's free limit for today: <span className="tabular-nums">{percent}%</span> used</p><p className="text-[13px] text-muted-foreground">Starts again {whenFree(until)}</p></div>
      <Progress value={percent} aria-label="Used of the free limit for today" className={cn('h-1.5 bg-muted', share >= 0.8 && '*:bg-warning')} />
      <p className="text-[13px] text-pretty text-muted-foreground">This counts what your CRM uses. Other things in the same Cloudflare account share the limit.</p>
    </div>
  )
}
function Leftover({ view, bare }: { view: HostView; bare?: boolean }) {
  const confirm = useConfirm(), name = view.host!.name, remove = useMutation({ mutationFn: () => api.post<HostView>('/host/remove'), onSuccess: show })
  const go = async () => { if (await confirm({ title: `Remove the copy at ${name}?`, description: `It is locked and nobody uses it. Everything is on this computer. What Homou made at ${name} for it is deleted there, and nothing else. Links that start with its address stop working.`, action: 'Remove it', destructive: true })) remove.mutate() }
  return (
    <div className={cn('flex w-full flex-wrap items-center gap-x-4 gap-y-3', !bare && 'px-4 py-3')}>
      <p className="min-w-56 flex-1 text-[13px] text-pretty">A locked copy is still at {name}. {view.runsOn && `It still runs there and costs money. This computer switches it off as soon as ${name} answers. `}Remove it when everything here is as it should be. After that you can put your CRM online again.</p>
      <Button variant="outline" size="sm" disabled={remove.isPending} onClick={() => void go()}>{remove.isPending && <Spinner />}Remove it</Button>
    </div>
  )
}
/** Vercel has no database. Nothing about it is asked before there is one. */
export function VercelNeeds() {
  const store = useNeed('vercel_store'), go = useGo()
  if (!store.missing) return null
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg bg-muted px-3.5 py-3"><p className="min-w-52 flex-1 text-[13px] text-pretty">{store.why} Connect Supabase first.</p><Button size="sm" variant="outline" onClick={() => go('vercel_store')}>Connect Supabase</Button></div>
}
