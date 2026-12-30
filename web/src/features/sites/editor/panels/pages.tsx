import { ArrowLeft, Copy, Ellipsis, Eye, EyeOff, House, Plus, Settings2, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { SitePage } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { useSearchParams } from '@/hooks/use-search-params'
import { showError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useEditor } from '../context'
import { PageSettingsForm } from '../page-settings'
import { newPage, orderPages, removePage, savePage } from '../pages'

export function PagesPanel() {
  const { site, page, draft, goTo } = useEditor(), [params, setParams] = useSearchParams(), open = site.pages.find(p => p.id === params.get('about')), home = site.pages.find(p => p.path === '/')
  const about = (id: string | null) => setParams(p => { if (id) p.set('about', id); else p.delete('about'); return p }, { replace: true })
  const copy = async (p: SitePage) => { try { if (p.id === page.id) await draft.flush(); goTo((await newPage(site.id, { name: `${p.name} copy`, from: p.id })).id) } catch (err) { showError(err) } }
  const remove = async (p: SitePage) => { if (p.id !== page.id) return void removePage(site, p); await draft.flush().catch(() => {}); if (home) goTo(home.id); await removePage(site, { ...p, html: draft.doc.html }) }
  if (open) return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <Button variant="ghost" size="sm" className="mb-2 -ml-2 text-muted-foreground" onClick={() => about(null)}><ArrowLeft />All pages</Button>
      <PageSettingsForm key={open.id} page={open} />
    </div>
  )
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <SortableList ids={site.pages.map(p => p.id)} onReorder={ids => orderPages(site.id, ids)}>
        {site.pages.map(p => (
          <SortableRow key={p.id} id={p.id} label={p.name} className="group rounded-md pr-1 hover:bg-muted/60 has-aria-current:bg-accent">
            <button type="button" onClick={() => goTo(p.id)} aria-current={p.id === page.id || undefined} className="min-w-0 flex-1 rounded-sm px-1.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"><span className="flex items-center gap-1.5 text-[13px]">{p.path === '/' && <House aria-label="Home page" className="size-3.5 shrink-0 text-muted-foreground" />}<span className="truncate">{p.name}</span></span><span className="block truncate text-xs text-muted-foreground">{p.path === '/' ? 'Your home page' : p.path}</span></button>
            <Button type="button" variant="ghost" size="icon-xs" aria-pressed={p.settings.inMenu} aria-label={p.settings.inMenu ? `Take ${p.name} out of the menu` : `Put ${p.name} into the menu`} title={p.settings.inMenu ? 'In the menu' : 'Not in the menu'} className="text-muted-foreground" onClick={() => void savePage(site.id, p, { settings: { inMenu: !p.settings.inMenu } })}>{p.settings.inMenu ? <Eye /> : <EyeOff className="opacity-60" />}</Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-xs" aria-label={`More for ${p.name}`} className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => about(p.id)}><Settings2 />Name, address and Google</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copy(p)}><Copy />Duplicate</DropdownMenuItem>
                {p.path !== '/' && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void remove(p)}><Trash2 />Delete</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          </SortableRow>
        ))}
      </SortableList>
      <NewPage />
      <p className="mt-3 px-2 text-xs text-pretty text-muted-foreground">The eye says which pages are in the menu of your website, in this order.</p>
    </div>
  )
}

const READY = [['blank', 'Empty page'], ['about', 'About us'], ['services', 'Services'], ['prices', 'Prices'], ['contact', 'Contact'], ['privacy', 'Privacy policy'], ['terms', 'Terms']]
export function NewPage({ className }: { className?: string }) {
  const { site, goTo } = useEditor(), [params, setParams] = useSearchParams(), open = params.get('new') === 'page', [name, setName] = useState(''), [from, setFrom] = useState('blank'), [busy, setBusy] = useState(false)
  const setOpen = (on: boolean) => setParams(p => { if (on) p.set('new', 'page'); else p.delete('new'); return p }, { replace: true }), ready = READY.find(([key]) => key === from), called = name.trim() || (ready && from !== 'blank' ? ready[1] : '')
  const make = async () => { if (!called || busy) return; setBusy(true); try { const page = await newPage(site.id, { name: called, ...(from.startsWith('page:') ? { from: from.slice(5) } : { kind: from }) }); setName(''); setFrom('blank'); setOpen(false); goTo(page.id) } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size="sm" className={cn('mt-2 text-muted-foreground', className)}><Plus />Add page</Button></PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-3" onFocusOutside={e => e.preventDefault()}>
        <form className="space-y-2" onSubmit={e => { e.preventDefault(); void make() }}>
          <Input autoFocus aria-label="Name of the page" placeholder={ready && from !== 'blank' ? ready[1] : 'Name, such as Our work'} value={name} maxLength={80} onChange={e => setName(e.target.value)} className="h-8" />
          <Select value={from} onValueChange={setFrom}>
            <SelectTrigger size="sm" aria-label="Start with" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent position="popper"><SelectGroup>{READY.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectGroup><SelectGroup><SelectLabel>A copy of</SelectLabel>{site.pages.map(p => <SelectItem key={p.id} value={`page:${p.id}`}>{p.name}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <Button type="submit" size="sm" variant="secondary" className="w-full" disabled={!called || busy}>{busy && <Spinner />}Add page</Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
