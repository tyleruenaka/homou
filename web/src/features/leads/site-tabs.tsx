import { arrayMove, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowLeft, ArrowRight, ChevronDown, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { KNOWN_SITES, type LeadSite } from '@shared/leads'
import { BrandLogo, brandAt, BrandTile } from '@/components/app/brand-logo'
import { TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SortableList } from '@/features/contacts/sortable'
import { cn } from '@/lib/utils'
import { hostOf, nameOfSite, saveSites } from './data'

/** One tab for each platform. Drag them, or use the menu of the open one. */
export function SiteTabs({ sites, active, onSelect, onAdd }: { sites: LeadSite[]; active: string; onSelect: (id: string) => void; onAdd: () => void }) {
  const [editing, setEditing] = useState<LeadSite | null>(null)
  const move = (from: number, to: number) => void saveSites(arrayMove(sites, from, to))
  const remove = (s: LeadSite, i: number) => {
    const rest = sites.filter(x => x.id !== s.id)
    void saveSites(rest)
    toast(`Removed ${s.name}`, { description: 'Lists you exported from it are still here.', action: { label: 'Undo', onClick: () => void saveSites(rest.toSpliced(i, 0, s)).then(ok => { if (ok) onSelect(s.id) }) } })
  }
  return (
    <div role="tablist" aria-label="Lead platforms" className="flex min-w-0 shrink items-center overflow-x-auto pl-2 [scrollbar-width:none]">
      <SortableList horizontal ids={sites.map(s => s.id)} onReorder={ids => void saveSites(ids.map(id => sites.find(s => s.id === id)!))}>
        {sites.map((s, i) => (
          <Tab key={s.id} site={s} active={s.id === active} onSelect={() => onSelect(s.id)}>
            <DropdownMenuItem onSelect={() => setEditing(s)}><Pencil />Edit name or address</DropdownMenuItem>
            {i > 0 && <DropdownMenuItem onSelect={() => move(i, i - 1)}><ArrowLeft />Move left</DropdownMenuItem>}
            {i < sites.length - 1 && <DropdownMenuItem onSelect={() => move(i, i + 1)}><ArrowRight />Move right</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => remove(s, i)}><Trash2 />Remove</DropdownMenuItem>
          </Tab>
        ))}
      </SortableList>
      <Button variant="ghost" size="icon-xs" aria-label="Add a platform" title="Add a platform" className="mx-1 shrink-0 text-muted-foreground" onClick={onAdd}><Plus className="size-3.5" /></Button>
      <Dialog open={!!editing} onOpenChange={o => { if (!o) setEditing(null) }}>
        <DialogContent className="sm:max-w-md">{editing && <><DialogHeader><DialogTitle>Edit {editing.name}</DialogTitle><DialogDescription className="sr-only">Its name on the tab and its address.</DialogDescription></DialogHeader><SiteForm site={editing} button="Save" onSave={async s => { if (await saveSites(sites.map(x => (x.id === s.id ? s : x)), true)) setEditing(null) }} /></>}</DialogContent>
      </Dialog>
    </div>
  )
}
function Tab({ site, active, onSelect, children }: { site: LeadSite; active: boolean; onSelect: () => void; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: site.id })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn('relative flex shrink-0 items-center', active && 'after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-brand', isDragging && 'z-10 rounded-md bg-accent')}>
      <TabButton {...attributes} {...listeners} role="tab" active={active} title={hostOf(site.url)} onClick={onSelect} className={cn('after:hidden', active && 'pr-1')}><BrandLogo brand={brandAt(site.url)} name={site.name} className="size-4" /><span className="max-w-40 truncate">{site.name}</span></TabButton>
      {active && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Options for ${site.name}`} className="mr-1 size-5 text-muted-foreground"><ChevronDown /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={e => e.preventDefault()}>{children}</DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}

function SiteForm({ site, button, onSave, focus }: { site?: LeadSite; button: string; focus?: boolean; onSave: (site: LeadSite) => Promise<unknown> }) {
  const [name, setName] = useState(site?.name ?? ''), [url, setUrl] = useState(site?.url ?? ''), [busy, setBusy] = useState(false)
  // "app.example.com" is Example until you say otherwise.
  const called = name.trim() || nameOfSite(/^https?:/i.test(url) ? url : `https://${url}`)
  return (
    <form className="grid gap-4" onSubmit={async e => { e.preventDefault(); if (!url.trim() || busy) return; setBusy(true); await onSave({ id: site?.id ?? crypto.randomUUID(), name: called, url }); setBusy(false) }}>
      <div className="grid gap-1.5"><Label htmlFor="site-url">Address</Label><Input id="site-url" autoFocus={focus} spellCheck={false} autoComplete="off" placeholder="app.example.com" value={url} onChange={e => setUrl(e.target.value)} /></div>
      <div className="grid gap-1.5"><Label htmlFor="site-name">Name</Label><Input id="site-name" autoFocus={!!site} autoComplete="off" maxLength={60} placeholder={url.trim() ? called : 'What the tab says'} value={name} onChange={e => setName(e.target.value)} /></div>
      <DialogFooter><Button type="submit" disabled={!url.trim() || busy}>{button}</Button></DialogFooter>
    </form>
  )
}

/** The well-known ones, one click each. */
export function KnownSites({ sites, onAdd }: { sites: LeadSite[]; onAdd: (site: LeadSite) => void }) {
  const left = KNOWN_SITES.filter(k => !sites.some(s => hostOf(s.url) === hostOf(k.url)))
  return (
    <ul className="cols-56 gap-2">
      {left.map(k => (
        <li key={k.name}>
          <button type="button" onClick={() => onAdd({ id: crypto.randomUUID(), name: k.name, url: k.url })} className="flex w-full items-center gap-3 rounded-lg border p-2.5 text-left transition-colors outline-none hover:border-foreground/25 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40">
            <BrandTile brand={brandAt(k.url)} name={k.name} />
            <span className="min-w-0"><span className="block truncate text-[13px] font-medium">{k.name}</span><span className="block truncate text-xs text-muted-foreground">{k.about}</span></span>
          </button>
        </li>
      ))}
    </ul>
  )
}
export function AddSite({ sites, open, onOpenChange, onAdd, own }: { sites: LeadSite[]; open: boolean; onOpenChange: (open: boolean) => void; onAdd: (site: LeadSite) => Promise<boolean>; /** Go straight to typing an address. */ own: boolean }) {
  const left = KNOWN_SITES.some(k => !sites.some(s => hostOf(s.url) === hostOf(k.url)))
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100svh-3rem-var(--room-top))] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Add a platform</DialogTitle><DialogDescription>You sign in on its own page, once. The CRM never sees your password.</DialogDescription></DialogHeader>
        {!own && left && <><KnownSites sites={sites} onAdd={s => void onAdd(s)} /><div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or any other</div></>}
        <SiteForm button="Add" focus={own || !left} onSave={onAdd} />
      </DialogContent>
    </Dialog>
  )
}
