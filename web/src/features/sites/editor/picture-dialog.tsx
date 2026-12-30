import { FolderClosed, Upload } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { FileRow } from '@shared/types'
import { PICTURES, pictureSvg } from '@shared/site-kit/pictures'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { FilePicker } from '@/features/files/file-picker'
import { fileUrl, kindOf as kindOfFile } from '@/features/files/files'
import { showError } from '@/lib/api'
import { mediaUrl } from '../data'
import { useEditor } from './context'
import { isPicture, uploadPicture } from './pictures'

type Pick = (src: string, alt?: string) => void
export function PictureDialog({ open, onOpenChange, onPick, standIns = true }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: Pick; standIns?: boolean }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="flex h-[min(36rem,85svh)] flex-col gap-3 sm:max-w-2xl" onMouseDown={e => e.stopPropagation()}><Choose standIns={standIns} onPick={(src, alt) => { onPick(src, alt); onOpenChange(false) }} /></DialogContent></Dialog>
}
function Choose({ onPick, standIns }: { onPick: Pick; standIns: boolean }) {
  const { site, draft } = useEditor(), own = site.files.filter(isPicture), [tab, setTab] = useState<'own' | 'ready'>(own.length || !standIns ? 'own' : 'ready'), [busy, setBusy] = useState(false), [library, setLibrary] = useState(false), input = useRef<HTMLInputElement>(null), { colors } = draft.doc.theme
  const take = async (files: File[]) => { if (!files.length) return; setBusy(true); try { const made = await Promise.all(files.map(f => uploadPicture(site.id, f))); onPick(made[0].path) } catch (err) { showError(err) } finally { setBusy(false) } }
  const fromLibrary = async ([file]: FileRow[]) => { if (file) await take([new File([await (await fetch(fileUrl(file))).blob()], file.name, { type: file.mime })]) }
  const grid = (children: ReactNode) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{children}</div>
  return (
    <>
      <DialogHeader><DialogTitle>Choose a picture</DialogTitle><DialogDescription className="sr-only">Upload one, or use one that is here</DialogDescription></DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Upload />}Upload</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setLibrary(true)}><FolderClosed />From your files</Button>
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={e => { void take([...e.target.files ?? []]); e.target.value = '' }} />
      </div>
      {standIns && <TabBar className="-mx-2"><TabButton active={tab === 'own'} count={own.length} onClick={() => setTab('own')}>On this website</TabButton><TabButton active={tab === 'ready'} onClick={() => setTab('ready')}>Example pictures</TabButton></TabBar>}
      <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 py-1" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void take([...e.dataTransfer.files]) }}>
        {tab === 'own' ? own.length ? grid(own.map(f => <Tile key={f.id} label={f.path.split('/').at(-1)!} src={mediaUrl(site.id, f.path)} onClick={() => onPick(f.path)} />))
          : <p className="py-16 text-center text-muted-foreground">No pictures yet. Upload one or drop it here.</p>
          : grid(PICTURES.map(name => <Tile key={name} label={name} src={`data:image/svg+xml,${encodeURIComponent(pictureSvg(name, colors))}`} onClick={() => onPick(`/_homou/pic/${name}.svg`)} />))}
      </div>
      <FilePicker open={library} onOpenChange={setLibrary} title="Use a picture from your files" verb="Use" fits={f => kindOfFile(f) === 'image'} onPick={files => void fromLibrary(files)} />
    </>
  )
}
export function Tile({ src, label, onClick, children }: { src: string; label: string; onClick: () => void; children?: ReactNode }) {
  return <button type="button" title={label} aria-label={label} onClick={onClick} className="relative block aspect-[4/3] w-full overflow-hidden rounded-md border bg-muted outline-none hover:border-brand focus-visible:ring-[3px] focus-visible:ring-ring/50"><img src={src} alt="" loading="lazy" className="size-full object-cover" />{children}</button>
}
