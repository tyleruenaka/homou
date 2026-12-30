import { ChevronRight, Copy, Download, Ellipsis, File, FileCode, FileImage, FilePlus, FolderClosed, FolderUp, House, PencilLine, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { SitePage, SiteView } from '@shared/sites'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { showError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../data'
import { newPage, removePage, savePage } from '../editor/pages'
import { bring, dropped, makeFile, moveFiles, picked, removeFiles, treeOf, type Found, type Node } from './files'
import type { Store } from './source'

type Naming = { at: string; into?: string } | null
const iconOf = (node: Node) => (!node.file ? FolderClosed : node.file.mime.startsWith('image/') ? FileImage : node.file.isText ? FileCode : File)

function NameInput({ value = '', label, placeholder, depth = 0, onDone }: { value?: string; label: string; placeholder?: string; depth?: number; onDone: (name: string | null) => void }) {
  const box = useRef<HTMLInputElement>(null), over = useRef(false), done = (name: string | null) => { if (over.current) return; over.current = true; onDone(name?.trim() && name.trim() !== value ? name.trim() : null) }
  useEffect(() => { const el = box.current!, from = value.lastIndexOf('/', value.length - 2) + 1, dot = value.lastIndexOf('.'); el.focus(); el.setSelectionRange(value ? from : 0, dot > from ? dot : value.length) }, [value])
  return <div className="px-1 py-0.5" style={{ paddingLeft: 4 + depth * 14 }}><input ref={box} aria-label={label} placeholder={placeholder} defaultValue={value} spellCheck={false} autoCapitalize="off" maxLength={200} onBlur={e => done(e.target.value)} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') done(e.currentTarget.value); if (e.key === 'Escape') done(null) }} className="h-7 w-full min-w-0 rounded-md border bg-background px-2 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40" /></div>
}
function Row({ active, depth = 0, lead, name, note, menu, onMenuClosed, title, over, ...on }: { active?: boolean; depth?: number; lead: ReactNode; name: string; note?: string; menu?: ReactNode; onMenuClosed?: () => void; title?: string; over?: boolean; expanded?: boolean; onOpen: () => void; onKeyDown?: (e: KeyboardEvent) => void } & Pick<React.ComponentProps<'div'>, 'onDragOver' | 'onDragLeave' | 'onDrop'>) {
  const { onOpen, onKeyDown, expanded, ...drag } = on
  return (
    <div {...drag} className={cn('group flex items-center rounded-md pr-0.5 hover:bg-muted/60', active && 'bg-accent hover:bg-accent', over && 'bg-brand-soft ring-1 ring-brand')}>
      <button type="button" data-row aria-current={active ? 'true' : undefined} aria-expanded={expanded} title={title} onClick={onOpen} onKeyDown={onKeyDown} style={{ paddingLeft: 6 + depth * 14 }} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
        {lead}<span className="min-w-0 truncate">{name}</span>{note && <span className="ml-auto min-w-0 shrink-[3] truncate pl-2 text-xs text-muted-foreground">{note}</span>}
      </button>
      {menu && <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-xs" tabIndex={-1} aria-label={`More for ${name}`} className="shrink-0 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"><Ellipsis /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" onCloseAutoFocus={e => { e.preventDefault(); onMenuClosed?.() }}>{menu}</DropdownMenuContent></DropdownMenu>}
    </div>
  )
}
const Group = ({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) => <section aria-label={label}><div className="flex h-7 items-center justify-between pr-0.5 pl-1.5 text-xs font-medium text-muted-foreground">{label}{action}</div>{children}</section>

export function FileTree({ site, store, active, onOpen, className }: { site: SiteView; store: Store; active: string; onOpen: (key: string) => void; className?: string }) {
  const confirm = useConfirm(), [naming, setNaming] = useState<Naming>(null), [closed, setClosed] = useState<ReadonlySet<string>>(new Set()), [over, setOver] = useState<string | null>(null), files = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null), into = useRef<string | null>(null), next = useRef<Naming>(null)
  const nodes = treeOf(site.files), shown = nodes.filter(n => ![...closed].some(c => n.path !== c && n.path.startsWith(c))), home = site.pages.find(p => p.path === '/')
  const fold = (path: string, shut: boolean) => setClosed(old => { const next = new Set(old); if (shut) next.add(path); else next.delete(path); return next })
  useEffect(() => { if (active.startsWith('/')) setClosed(old => new Set([...old].filter(c => !active.startsWith(c)))) }, [active])

  const name = (what: Naming) => { next.current = what }, begin = () => { if (next.current) setNaming(next.current); next.current = null }
  const take = async (found: Promise<Found[]> | Found[], to: string | null) => { try { const made = await bring(store, await found, to, confirm); if (made) onOpen(made) } catch (err) { showError(err) } }
  const pick = (which: typeof files, to: string | null = null) => { into.current = to; which.current?.click() }
  const drag = (to: string | null) => ({
    onDragOver: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); setOver(to ?? '/') },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setOver(null) },
    onDrop: (e: DragEvent) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); setOver(null); void take(dropped(e.dataTransfer), to) },
  })
  const rename = async (node: Node, typed: string | null) => { setNaming(null); if (!typed) return; const now = (await moveFiles(store, node, typed)).find(m => m.from === active); if (now) onOpen(now.to) }
  const remove = async (node: Node) => { const mine = active === node.path || (!node.file && active.startsWith(node.path)); if (mine && home) onOpen(home.id); await removeFiles(store, node) }
  const make = async (typed: string | null) => { setNaming(null); const made = typed && await makeFile(store, typed); if (made) onOpen(made) }
  const makePage = async (name: string | null) => { setNaming(null); if (name) try { onOpen((await newPage(site.id, { name })).id) } catch (err) { showError(err) } }
  const deletePage = async (page: SitePage) => { await store.of(page.id).flush().catch(() => {}); const now = store.site.pages.find(p => p.id === page.id) ?? page; if (await removePage(store.site, now) && active === page.id && home) onOpen(home.id) }
  const copy = (path: string) => void navigator.clipboard.writeText(path).then(() => toast('Address copied'), showError)

  const keysOn = (act: { name?: () => void; drop?: () => void; fold?: (shut: boolean) => void }) => (e: KeyboardEvent) => {
    const go = { F2: act.name, Delete: act.drop, Backspace: act.drop, ArrowRight: act.fold && (() => act.fold!(false)), ArrowLeft: act.fold && (() => act.fold!(true)) }[e.key]
    if (go) { e.preventDefault(); go() }
  }
  const walk = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')], at = rows.indexOf(document.activeElement as HTMLElement)
    if (at >= 0) { e.preventDefault(); rows[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus() }
  }
  return (
    <nav aria-label="Files of this website" onKeyDown={walk} {...drag(null)} className={cn('min-h-0 space-y-3 overflow-y-auto p-2', over === '/' && 'bg-brand-soft/40', className)}>
      <Group label="Pages" action={<Button type="button" variant="ghost" size="icon-xs" aria-label="New page" title="New page" onClick={() => setNaming({ at: 'page' })}><Plus /></Button>}>
        {site.pages.map(p => naming?.at === p.id ? <NameInput key={p.id} value={p.name} label="Name of the page" onDone={name => { setNaming(null); if (name) void savePage(site.id, p, { name }) }} /> : (
          <Row key={p.id} active={active === p.id} lead={p.path === '/' ? <House /> : <FileCode />} name={p.name} note={p.path === '/' ? 'index.html' : `${p.path.slice(1)}.html`} title={p.path} onMenuClosed={begin} onOpen={() => onOpen(p.id)} onKeyDown={keysOn({ name: () => setNaming({ at: p.id }), drop: p.path === '/' ? undefined : () => void deletePage(p) })}
            menu={<><DropdownMenuItem onSelect={() => name({ at: p.id })}><PencilLine />Rename</DropdownMenuItem><DropdownMenuItem onSelect={() => copy(p.path)}><Copy />Copy address</DropdownMenuItem>{p.path !== '/' && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void deletePage(p)}><Trash2 />Delete</DropdownMenuItem></>}</>} />
        ))}
        {naming?.at === 'page' && <NameInput label="Name of the new page" placeholder="Name, such as Our work" onDone={name => void makePage(name)} />}
      </Group>
      <Group label="On every page">{(['header', 'footer'] as const).map(part => <Row key={part} active={active === part} lead={<FileCode />} name={`${part}.html`} onOpen={() => onOpen(part)} />)}</Group>
      <Group label="Files" action={
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="Add files" title="Add files"><Plus /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={e => { e.preventDefault(); begin() }}><DropdownMenuItem onSelect={() => name({ at: 'file' })}><FilePlus />New file</DropdownMenuItem><DropdownMenuItem onSelect={() => pick(files)}><Upload />Upload files</DropdownMenuItem><DropdownMenuItem onSelect={() => pick(folder)}><FolderUp />Upload a folder</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      }>
        {naming?.at === 'file' && <NameInput key={naming.into} value={naming.into} label="Name of the new file" placeholder="css/extra.css" onDone={name => void make(name)} />}
        {shown.map(node => {
          const Icon = iconOf(node), isOpen = !closed.has(node.path), typed = node.path.replace(/^\/|\/$/g, '')
          if (naming?.at === node.path) return <NameInput key={node.path} value={typed} label="New name" depth={node.depth} onDone={name => void rename(node, name)} />
          return (
            <Row key={node.path} active={active === node.path} depth={node.depth} over={over === node.path} title={node.path} name={node.name} lead={node.file ? <Icon /> : <ChevronRight className={cn('transition-transform', isOpen && 'rotate-90')} />} expanded={node.file ? undefined : isOpen}
              onMenuClosed={begin} onOpen={() => { if (node.file) onOpen(node.path); else fold(node.path, isOpen) }} onKeyDown={keysOn({ name: () => setNaming({ at: node.path }), drop: () => void remove(node), fold: node.file ? undefined : shut => fold(node.path, shut) })} {...(!node.file && drag(node.path))}
              menu={<>
                {!node.file && <><DropdownMenuItem onSelect={() => { fold(node.path, false); name({ at: 'file', into: `${typed}/` }) }}><FilePlus />New file here</DropdownMenuItem><DropdownMenuItem onSelect={() => pick(files, node.path)}><Upload />Upload files here</DropdownMenuItem></>}
                <DropdownMenuItem onSelect={() => name({ at: node.path })}><PencilLine />Rename or move</DropdownMenuItem>
                {node.file && <><DropdownMenuItem onSelect={() => copy(node.path)}><Copy />Copy address</DropdownMenuItem><DropdownMenuItem asChild><a href={mediaUrl(site.id, node.path)} download={node.name}><Download />Download</a></DropdownMenuItem></>}
                <DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void remove(node)}><Trash2 />Delete</DropdownMenuItem>
              </>} />
          )
        })}
        {!nodes.length && !naming && <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">Your own styles, scripts and pictures. Drop files or a whole folder here.</p>}
      </Group>
      <input ref={files} type="file" multiple hidden aria-label="Files" onChange={e => { const found = picked(e.target.files); e.target.value = ''; void take(found, into.current) }} />
      <input ref={folder} type="file" multiple hidden aria-label="Folder" {...{ webkitdirectory: '' }} onChange={e => { const found = picked(e.target.files); e.target.value = ''; void take(found, null) }} />
    </nav>
  )
}
