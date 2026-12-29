import { useMutation } from '@tanstack/react-query'
import { ExternalLink, MoreHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { copyOf, type CopyOf, type HostView } from '@shared/host'
import { FIRST_ID } from '@shared/team'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { macApp } from '@/features/leads/app'
import { Frame } from '@/features/team/frame'
import { ProveWindow } from '@/features/team/prove'
import { api, ApiError, showError } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { START_IT } from '@/lib/keys'
import { at, BASE } from '@/lib/place'
import { queryClient, TEAM_DOOR, useMe } from '@/lib/queries'
import { Address } from './address'
import { Memory } from './memory'
import { OwnDomain } from './online-domain'
import { Again, Going, HOST, useHost } from './online-going'

/** The server says so with the page, before anything else is asked. */
export const AWAY = globalThis.document?.documentElement?.dataset?.away !== undefined
/** In the place of the whole CRM while it is not here: it is on its way, or it runs online. */
export const Away = () => (TEAM_DOOR ? <Stopped /> : <><Elsewhere /><ProveWindow /></>)

function Elsewhere() {
  const { data: view, error } = useHost(), was = useRef(false)
  useEffect(() => {
    if (!view) return
    // It is back, so the page becomes the CRM again.
    if (view.phase === 'here') return location.assign(at('/'))
    // The app goes straight on to the online CRM, unless somebody came here on purpose.
    if (macApp && view.phase === 'away' && !view.busy && !view.problem && !(location.search === '?stay' && !was.current)) location.assign(view.address!)
    if (view.busy) was.current = true
  }, [view])
  if (!view) return error ? <Frame title="One moment" text={`The CRM starts again. If it takes longer than a minute, ${START_IT.replace(/^./, c => c.toLowerCase())}.`}><Spinner className="size-5" /></Frame> : <Frame title="One moment"><Spinner className="size-5" /></Frame>
  if (view.phase === 'landing') return <Frame title="Everything is here again" text={error ? `${START_IT}, and it goes on as before.` : 'Your CRM starts on this computer.'}><Spinner className="size-5" /></Frame>
  if (view.phase !== 'away') {
    const [title, text] = view.phase === 'updating' ? ['Your online CRM gets the new version', 'This takes a minute or two. Your team sees a page that says so, and it comes back by itself.'] : view.phase === 'fetching' ? ['Your CRM comes back', 'Leave this computer on and connected. If something interrupts it, it goes on by itself.'] : ['Your CRM moves online', 'Leave this computer on and connected. If something interrupts it, it goes on by itself.']
    return <Frame title={title} text={text}><Going view={view} /></Frame>
  }
  return <Online view={view} />
}
function Online({ view }: { view: HostView }) {
  const confirm = useConfirm(), [gone, setGone] = useState(false), name = view.host?.name ?? 'your host', set = (v: HostView) => { queryClient.setQueryData(HOST, v) }
  const back = useMutation({ mutationFn: () => api.post<HostView>('/host/back'), onSuccess: set })
  const wayIn = () => api.post<{ link: string }>('/host/way-in').then(({ link }) => { location.assign(link) }, showError)
  const plan = useMutation({ mutationFn: () => api.post<HostView>('/host/again', { plan: true }), onSuccess: set }), every = view.workspaces ? `, with your ${view.workspaces} workspaces` : ''
  const bring = async () => { if (await confirm({ title: 'Bring your CRM back?', description: `${view.workspaces ? `Your ${view.workspaces} workspaces come back together. ` : ''}It closes online for a few minutes, everything is copied to this computer and counted, and then it goes on here. Your team cannot sign in after that, and it only works while this computer is on.`, action: 'Bring it back' })) back.mutate() }
  return (
    <Frame grows title="Your CRM runs online" text={<>At {name} since {dateTime(view.since!).replace(/^(To|Ye)/, s => s.toLowerCase())}{every}. This computer does nothing by itself, so it may be off.</>}
      foot={<>Lost your password or your phone? <Button variant="link" className="h-auto p-0 text-[13px]" onClick={() => void wayIn()}>Choose a new password</Button></>}>
      {(view.problem || !view.up) && <p role="alert" className="text-[13px] text-pretty text-muted-foreground">{view.problem ?? 'It does not answer right now. Check your internet connection. If other pages open, it may be back in a minute.'}</p>}
      {(view.problem || /token/i.test(view.domain?.problem ?? '')) && <Again view={view} quiet />}
      <div className="grid gap-3">
        <Button asChild><a href={view.address!}>Open it<ExternalLink /></a></Button>
        <Address url={view.address!} name="your CRM" />
      </div>
      <OwnDomain view={view} />
      <Memory view={view} quiet />
      <div className="flex items-center gap-2">
        <Button variant="outline" className="flex-1" disabled={back.isPending} onClick={() => void bring()}>{back.isPending && <Spinner />}Bring it back to this computer</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="More"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">{view.plan === 'free' && <DropdownMenuItem disabled={plan.isPending} onSelect={() => plan.mutate()}>I have the $5 plan now</DropdownMenuItem>}<DropdownMenuItem onSelect={() => setGone(true)}>The online copy is gone</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Gone open={gone} onClose={() => setGone(false)} view={view} onDone={set} />
    </Frame>
  )
}
/** The last way out, such as after closing the account there. */
function Gone({ open, onClose, view, onDone }: { open: boolean; onClose: () => void; view: HostView; onDone: (v: HostView) => void }) {
  const [typed, setTyped] = useState(''), [file, setFile] = useState<File>(), [copy, setCopy] = useState<CopyOf | null>(null), [deleted, setDeleted] = useState(false)
  const pick = (chosen: File | undefined) => { setFile(chosen); setCopy(null); if (chosen) void copyOf(chosen).then(setCopy) }
  const go = useMutation({ mutationFn: () => (file ? api.post<unknown>(`/host/use-copy?confirm=${encodeURIComponent(typed)}${deleted ? '&gone=yes' : ''}`, file).then(() => api.get<HostView>('/host')) : api.post<HostView>('/host/give-up', { confirm: typed, gone: deleted })), onError: () => {}, onSuccess: onDone })
  // Nobody answers there, so only the owner can know.
  const unclear = go.error instanceof ApiError && go.error.code === 'unclear'
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Start again on this computer?</DialogTitle><DialogDescription>Only when the online copy is really gone, such as after closing your account. You go on with a copy you downloaded, or else with what was here {dateTime(view.since!).replace(/^(To|Ye)/, s => s.toLowerCase())}. Everything that happened online after that is lost. If the online copy is still there, it is taken away or stopped for good first. Automations wait until you turn them on again.</DialogDescription></DialogHeader>
        <form id="start-here" className="space-y-4" onSubmit={e => { e.preventDefault(); go.mutate() }}><div><label htmlFor="copy" className="mb-1.5 block text-[13px] font-medium">A copy you downloaded, if you have one</label><Input id="copy" type="file" accept=".homou" onChange={e => pick(e.target.files?.[0])} />{view.workspaces && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">{!file ? 'A copy holds one workspace.' : copy ? `This one takes the place of ${copy.workspace ? copy.name || 'a workspace without a name' : 'the first workspace'}.` : 'This is not a copy of Homou.'} Your other {view.workspaces === 2 ? 'workspace goes' : 'workspaces go'} on with what was here on the day of the move. If you have a copy of another one too, use it afterwards in the first workspace, under Settings, Data. A workspace you added online only comes back from its copy, or from your Supabase.</p>}</div><div><label htmlFor="sure" className="mb-1.5 block text-[13px] font-medium">Type "start here" to confirm</label><Input id="sure" autoComplete="off" value={typed} onChange={e => setTyped(e.target.value)} /></div>
          {go.isError && <p role="alert" className="text-[13px] text-pretty text-destructive">{go.error.message}</p>}
          {(unclear || deleted) && <label className="flex items-start gap-2.5 text-[13px]"><Checkbox className="mt-0.5" checked={deleted} onCheckedChange={v => setDeleted(v === true)} />I looked at {view.host?.name}, and it is deleted there</label>}</form>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button form="start-here" type="submit" variant="destructive" disabled={typed.trim().toLowerCase() !== 'start here' || go.isPending}>{go.isPending && <Spinner />}Start here</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The online copy, stopped by a computer that was not heard from since (server/host/online.ts). Whoever sees this has signed in. */
function Stopped() {
  const me = useMe(), go = useMutation({ mutationFn: () => api.post('/host/go-on'), onSuccess: () => location.assign(at('/')) })
  return (
    <Frame title="Your CRM is stopped" text="It was being brought back or updated from the computer it was put online from, and that computer has not been heard from for a while.">
      {me?.role === 'owner' && (!BASE || me.id === FIRST_ID) ? <div className="grid gap-3"><Button disabled={go.isPending} onClick={() => go.mutate()}>{go.isPending && <Spinner />}Let it go on here</Button><p className="text-[13px] text-pretty text-muted-foreground">Nothing is lost. If that computer comes back, it leaves your CRM here until you ask it again.</p></div> : <p className="text-[13px] text-muted-foreground">{BASE ? 'All workspaces stopped together. An owner of the first one can let them go on.' : 'An owner can let it go on.'}</p>}
    </Frame>
  )
}
