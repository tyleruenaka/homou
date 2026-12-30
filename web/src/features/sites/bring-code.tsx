import { FileArchive, FolderUp, Upload } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'
import type { SiteView } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { bringSite } from './data'
import { dropped, packed, picked, useful, zipIn, type Found } from './folder'

const MOST = 200_000_000
const nameOf = (path: string) => path.split('/')[0].replace(/\.(zip|html?)$/i, '').replace(/[-_]+/g, ' ').trim().replace(/^./, c => c.toUpperCase())

function whole(found: Found[]): Found[] {
  const files = useful(found)
  if (zipIn(files)) return files
  if (!files.some(f => /\.html?$/i.test(f.path))) throw new Error('There is no HTML file in it. A website needs at least one page, such as index.html. If your project has to be built first, take the finished folder, often called "dist" or "out".')
  if (files.reduce((n, f) => n + f.file.size, 0) > MOST) throw new Error('A website can have up to 200 MB of files')
  return files
}

export function BringCode({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; onDone: (site: SiteView) => void }) {
  const zip = useRef<HTMLInputElement>(null), folder = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), [over, setOver] = useState(false), [problem, setProblem] = useState('')
  const take = async (found: Found[]) => {
    if (!found.length || busy) return
    setBusy(true); setProblem('')
    try {
      const site = await bringSite(nameOf(found[0].path) || 'My website', await packed(whole(found)))
      onOpenChange(false)
      onDone(site)
    } catch (err) { setProblem(err instanceof Error ? err.message : 'This did not work') } finally { setBusy(false) }
  }
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); void dropped(e.dataTransfer).then(take) }
  return (
    <Dialog open={open} onOpenChange={o => { if (!busy) { setProblem(''); onOpenChange(o) } }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Bring your own code</DialogTitle><DialogDescription>A website you made somewhere else, as a folder, a ZIP file or one HTML file. You can keep working on it here in the code, and publish it.</DialogDescription></DialogHeader>
        <div onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={drop} aria-busy={busy} className={cn('flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-10 text-center transition-colors', over && 'border-brand bg-brand-soft/40')}>
          {busy ? <p role="status" className="flex items-center gap-2 py-4"><Spinner />Bringing it in</p> : (
            <>
              <Upload className="size-5 text-muted-foreground" />
              <p className="text-muted-foreground">Drop it here, or</p>
              <div className="flex flex-wrap justify-center gap-2"><Button variant="outline" size="sm" onClick={() => folder.current?.click()}><FolderUp />Choose a folder</Button><Button variant="outline" size="sm" onClick={() => zip.current?.click()}><FileArchive />Choose a file</Button></div>
            </>
          )}
        </div>
        {problem && <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p>}
        <input ref={zip} type="file" accept=".zip,.html,.htm" hidden aria-label="ZIP or HTML file" onChange={e => { const found = picked(e.target.files); e.target.value = ''; void take(found) }} />
        <input ref={folder} type="file" multiple hidden aria-label="Folder" {...{ webkitdirectory: '' }} onChange={e => { const found = picked(e.target.files); e.target.value = ''; void take(found) }} />
      </DialogContent>
    </Dialog>
  )
}
