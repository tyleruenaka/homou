import { Ellipsis, FolderClosed, FolderPlus, Folders, PencilLine, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { byName } from '@shared/words'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { queryClient, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'

const DRAG = 'application/x-crm-item'
export const dragged = (id: string) => ({ draggable: true, onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG, id); e.dataTransfer.effectAllowed = 'move' } })

export function useFolderNames(pref: string, used: string[], { home, taken }: { home?: string; taken?: string } = {}) {
  const [saved, setSaved] = usePref<string[]>(pref, [])
  const names = [...(home ? [home] : []), ...[...new Set([...saved, ...used])].filter(n => n !== home).sort(byName)]
  const cut = (name: string) => name.trim().slice(0, 80), same = (a: string, b?: string) => a.toLowerCase() === b?.toLowerCase()
  const add = (name: string) => {
    const clean = cut(name)
    if (!clean || same(clean, taken)) return null
    const existing = names.find(n => same(n, clean))
    if (!existing) setSaved([...saved, clean])
    return existing ?? clean
  }
  const keep = (name: string | null) => { if (name && !saved.includes(name)) setSaved([...saved, name]) }
  const rename = (from: string, to: string) => {
    const clean = cut(to)
    if (!clean || clean === from) return null
    if (same(clean, taken) || names.some(n => n !== from && same(n, clean))) { showError(new Error(`There is already a folder called ${clean}`)); return null }
    setSaved([...saved.filter(n => n !== from), clean])
    return clean
  }
  const remove = (name: string) => { setSaved(saved.filter(n => n !== name)); return () => setSaved([...new Set([...queryClient.getQueryData<Record<string, string[]>>(['prefs'])?.[pref] ?? [], name])]) }
  return { names, home, add, keep, rename, remove }
}

type Acts = {
  folders: ReturnType<typeof useFolderNames>
  open: string | null; onOpen: (name: string | null, replace?: boolean) => void
  what: 'file' | 'automation'
  inside: (name: string) => string[]; move: (id: string, folder: string | null) => void
}
export function useFolderActs({ folders, open, onOpen, what, inside, move }: Acts) {
  const { home = null } = folders, now = useRef({ folders, inside })
  now.current = { folders, inside }
  return {
    rename: (from: string, to: string) => {
      const ids = inside(from), name = folders.rename(from, to)
      if (!name) return
      for (const id of ids) move(id, name)
      if (open === from) onOpen(name, true)
    },
    remove: (name: string) => {
      const ids = inside(name), back = folders.remove(name)
      for (const id of ids) move(id, home)
      if (open === name) onOpen(null, true)
      toast(`Removed the folder "${name}"`, { description: ids.length ? (home ? `${plural(ids.length, what)} moved to ${home}` : `${plural(ids.length, what)} kept, in no folder now`) : undefined, action: { label: 'Undo', onClick: () => {
        const elsewhere = new Set(now.current.folders.names.filter(n => n !== home && n !== name).flatMap(now.current.inside))
        back()
        for (const id of ids) if (!elsewhere.has(id)) move(id, name)
      } } })
    },
    removing: (name: string) => (!inside(name).length ? 'Remove' : home ? `Remove, move ${what}s to ${home}` : `Remove, keep the ${what}s`),
  }
}
type Props = Acts & {
  total: number
  counts?: (name: string) => number
  onFiles?: (files: FileList, folder: string) => void
  fixed?: boolean
  className?: string; children?: ReactNode
}
export function FolderRail({ folders, open, onOpen, what, total, inside, counts = name => inside(name).length, move, onFiles, fixed, className, children }: Props) {
  const [naming, setNaming] = useState(false), { names, home } = folders, nav = useRef<HTMLElement>(null), { rename, remove, removing } = useFolderActs({ folders, open, onOpen, what, inside, move })
  useEffect(() => { nav.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [open, names.length, total])
  return (
    <nav ref={nav} aria-label="Folders" className={cn('flex shrink-0 items-center gap-1 overflow-x-auto border-b p-2 md:block md:w-52 md:space-y-0.5 md:overflow-y-auto md:border-r md:border-b-0 md:p-3', className)}>
      <FolderItem label={`All ${what}s`} icon={<Folders />} count={total} active={!open} onOpen={() => onOpen(null)} />
      {names.map(n => (
        <FolderItem key={n} label={n} icon={<FolderClosed />} count={counts(n)} active={open === n} onOpen={() => onOpen(n)}
          onDrop={fixed ? undefined : id => move(id, n)} onFiles={onFiles && (files => onFiles(files, n))}
          own={fixed || n === home ? undefined : { onRename: to => rename(n, to), onRemove: () => remove(n), removing: removing(n) }} />
      ))}
      {children}
      {!fixed && (naming ? <NameFolder onDone={name => { setNaming(false); if (!name) return; const made = folders.add(name); if (made) onOpen(made); else showError(new Error('Pick another name for this folder')) }} />
        : <Button variant="ghost" size="sm" className="shrink-0 justify-start gap-2 px-2! text-[13px] font-normal text-muted-foreground md:w-full" onClick={() => setNaming(true)}><FolderPlus />New folder</Button>)}
    </nav>
  )
}

export function NameFolder({ initial = '', onDone, className = 'h-8 w-40 shrink-0 md:w-full' }: { initial?: string; onDone: (name: string | null) => void; className?: string }) {
  const [name, setName] = useState(initial)
  return <Input autoFocus aria-label="Folder name" placeholder="Folder name" value={name} onChange={e => setName(e.target.value)} onFocus={e => e.currentTarget.select()} onBlur={() => onDone(name.trim() || null)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setName(''); onDone(null) } }} className={className} />
}
function useDrop(onDrop?: (id: string) => void, onFiles?: (files: FileList) => void) {
  const [over, setOver] = useState(false), accepts = ({ dataTransfer: { types } }: DragEvent) => (!!onDrop && types.includes(DRAG)) || (!!onFiles && types.includes('Files'))
  return [over, {
    onDragEnter: (e: DragEvent) => { if (accepts(e)) setOver(true) }, onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false) }, onDragOver: (e: DragEvent) => { if (accepts(e)) e.preventDefault() },
    onDrop: (e: DragEvent) => { if (!accepts(e)) return; e.preventDefault(); e.stopPropagation(); setOver(false); const id = e.dataTransfer.getData(DRAG); if (id) onDrop?.(id); else if (e.dataTransfer.files.length) onFiles?.(e.dataTransfer.files) },
  }] as const
}
type Own = { onRename: (to: string) => void; onRemove: () => void; removing: string }
export function FolderRow({ label, note, onOpen, onDrop, own }: { label: string; note: string; onOpen: () => void; onDrop?: (id: string) => void; own?: Own }) {
  const [over, drop] = useDrop(onDrop), [renaming, setRenaming] = useState(false), rename = useRef(false)
  return (
    <li {...drop} className={cn('relative flex min-h-13 items-center gap-4 px-4 py-2 hover:bg-muted/40', over && 'bg-brand-soft ring-2 ring-brand ring-inset')}>
      <span className="grid w-8 shrink-0 place-items-center"><FolderClosed className={cn('size-5 text-muted-foreground', over && 'text-brand')} /></span>
      {renaming ? <NameFolder initial={label} className="h-8 max-w-72" onDone={next => { setRenaming(false); if (next) own?.onRename(next) }} /> : (
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"><span className="block truncate font-medium">{label}</span><span className="block text-[13px] text-muted-foreground tabular-nums">{note}</span></button>
      )}
      {own && !renaming && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${label}`} className="relative z-10 shrink-0 text-muted-foreground [&_svg]:size-4!"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={e => { if (rename.current) { e.preventDefault(); rename.current = false; setRenaming(true) } }}><DropdownMenuItem onSelect={() => { rename.current = true }}><PencilLine />Rename</DropdownMenuItem><DropdownMenuItem onSelect={own.onRemove}><Trash2 />{own.removing}</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  )
}
export function FolderItem({ label, icon, count, active, onOpen, onDrop, onFiles, own }: { label: string; icon: ReactNode; count: number; active: boolean; onOpen: () => void; onDrop?: (id: string) => void; onFiles?: (files: FileList) => void; own?: Own }) {
  const [over, drop] = useDrop(onDrop, onFiles)
  const [renaming, setRenaming] = useState(false)
  const rename = useRef(false)
  if (renaming) return <NameFolder initial={label} onDone={next => { setRenaming(false); if (next) own?.onRename(next) }} />
  return (
    <div {...drop} className={cn('group/folder relative shrink-0 rounded-md max-md:max-w-56', active ? 'bg-muted font-medium' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground', over && 'bg-brand-soft text-brand ring-2 ring-brand')}>
      <button type="button" onClick={onOpen} aria-current={active ? 'page' : undefined} className={cn('flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4 [&_svg]:shrink-0', own && active && 'max-md:pr-8')}>
        {icon}<span className="truncate">{label}</span><span className={cn('ml-auto pl-1 text-xs text-muted-foreground tabular-nums', own && 'group-has-data-[state=open]/folder:invisible md:group-hover/folder:invisible pointer-coarse:invisible', own && active && 'max-md:hidden')}>{count || ''}</span>
      </button>
      {own && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${label}`} className={cn('absolute top-1 right-1 opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100', active ? 'max-md:opacity-100' : 'max-md:hidden')}><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={e => { if (rename.current) { e.preventDefault(); rename.current = false; setRenaming(true) } }}><DropdownMenuItem onSelect={() => { rename.current = true }}><PencilLine />Rename</DropdownMenuItem><DropdownMenuItem onSelect={own.onRemove}><Trash2 />{own.removing}</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
