import { Check, ChevronDown, Plus, Settings, UserPlus, Users } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { outgrown } from '@shared/host'
import { FIRST_ID } from '@shared/team'
import { baseOf } from '@shared/workspaces'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useSidebar } from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { useFilm } from '@/features/opening/play'
import { useOnCall } from '@/features/phone/phone-provider'
import { Outgrown } from '@/features/settings/memory'
import { askHost, useHost } from '@/features/settings/online-going'
import { sectionsFor } from '@/features/settings/sections'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useAccount, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { workspaceName } from './name'
import { useWorkspaces } from './together'

const homeOf = (id: string) => `${baseOf(id)}/`
const LINKS = [
  { section: 'team', to: '/settings/team', label: 'Members', icon: Users },
  { section: 'team', to: '/settings/team?add=1', label: 'Invite people', icon: UserPlus },
  { section: 'business', to: '/settings/business', label: 'Workspace settings', icon: Settings },
]

const Square = ({ name, logo, className }: { name: string; logo?: string; className?: string }) => (
  <span aria-hidden className={cn('@container grid size-5 shrink-0 place-items-center overflow-hidden rounded-[5px] border bg-background leading-none font-semibold', className)}>
    {logo ? <img src={logo} alt="" className="size-full object-contain" /> : <span className="text-[50cqw]">{[...name][0].toUpperCase()}</span>}
  </span>
)

export function WorkspaceMenu({ children }: { children: ReactNode }) {
  const { data: account } = useAccount(), me = useMe(), film = useFilm(), { data: all, refetch } = useWorkspaces()
  const navigate = useNavigate(), { setOpenMobile } = useSidebar(), [adding, setAdding] = useState(false), wanted = useRef(false), onCall = useOnCall()
  const sections = sectionsFor(me), links = LINKS.filter(l => sections.some(s => s.key === l.section)), several = !!all && all.length > 1, name = workspaceName(account?.businessName)
  const people = me?.team.filter(p => p.status === 'active' || p.status === 'invited').length ?? 0
  if (film || !(several || links.length)) return children
  return (
    <>
      <DropdownMenu onOpenChange={open => { if (open) { void refetch(); if (me?.id === FIRST_ID) void askHost() } }}>
        <DropdownMenuTrigger className="-ml-1.5 flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 outline-none hover:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-sidebar-accent">
          {children}<ChevronDown aria-hidden className="-ml-0.5 size-3.5 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={e => { if (wanted.current) { e.preventDefault(); wanted.current = false; setAdding(true) } }}>
          <DropdownMenuLabel className="flex items-center gap-2.5">
            <Square name={name} logo={account?.logo} className="size-9 rounded-md" />
            <span className="min-w-0"><span className="block truncate">{name}</span><span className="block text-[13px] font-normal text-muted-foreground">{people > 1 ? plural(people, 'person', 'people') : 'Just you'}</span></span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {several && all.map(w => {
            const called = w.here ? name : workspaceName(w.name), row = <><Square name={called} logo={w.here ? account?.logo : w.logo} className="-mx-0.5" /><span className="truncate">{called}</span></>
            return w.here ? <DropdownMenuItem key={w.id} textValue={called} aria-current="true">{row}<Check className="ml-auto text-foreground" /></DropdownMenuItem>
              : <DropdownMenuItem key={w.id} textValue={called} asChild><a href={homeOf(w.id)} target={onCall ? '_blank' : undefined}>{row}{w.unread > 0 && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{w.unread}<span className="sr-only"> unread</span></span>}</a></DropdownMenuItem>
          })}
          {several && links.length > 0 && <DropdownMenuSeparator />}
          {links.map(({ to, label, icon: Icon }) => <DropdownMenuItem key={to} onSelect={() => { setOpenMobile(false); void navigate(to) }}><Icon />{label}</DropdownMenuItem>)}
          {me?.id === FIRST_ID && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => { wanted.current = true }}><Plus />Add workspace</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
      {adding && <AddWorkspace many={(all?.length ?? 1) + 1} onClose={() => setAdding(false)} />}
    </>
  )
}

function AddWorkspace({ many, onClose }: { many: number; onClose: () => void }) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), onCall = useOnCall(), { data: host } = useHost()
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      const home = homeOf((await api.post<{ id: string }>('/workspaces', { name: name.trim() })).id)
      if (!onCall) return location.assign(home)
      toast.success(`${name.trim()} is ready`, { action: { label: 'Open', onClick: () => window.open(home) } })
      onClose()
    } catch (err) { showError(err) }
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={add} className="grid gap-4">
          <DialogHeader><DialogTitle>Add a workspace</DialogTitle><DialogDescription className="text-pretty">Its own contacts, team and connections. Hosting and database are shared.</DialogDescription></DialogHeader>
          <div><label htmlFor="workspace" className="mb-1.5 block text-[13px] font-medium">Name</label><Input id="workspace" autoFocus autoComplete="off" value={name} onChange={e => setName(e.target.value)} /></div>
          {host?.online && host.memory && <Outgrown>{outgrown(host.memory.gb, many, true)}</Outgrown>}
          <DialogFooter><Button type="submit" disabled={busy || !name.trim()}>{busy && <Spinner />}Add workspace</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
