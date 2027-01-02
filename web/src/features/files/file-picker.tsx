import { Paperclip, Search } from 'lucide-react'
import { useState } from 'react'
import type { FileRow } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { dayLabel, fileSize, plural } from '@/lib/format'
import { DropZone, FileThumb, UploadButton, UploadProgress } from './file-parts'
import { folderOf, GENERAL, patchFile, useFiles } from './files'

type Purpose = { title?: string; verb?: string; /** Which files are of any use here. */ fits?: (file: FileRow) => boolean; /** The folder for what is uploaded here. */ folder?: string }
/** Pick files from the library, or upload new ones, to attach to a message or for something else. */
export function FilePicker({ open, onOpenChange, onPick, ...purpose }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (files: FileRow[]) => void } & Purpose) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="flex h-[min(36rem,85svh)] flex-col sm:max-w-lg"><Picker {...purpose} onPick={files => { onPick(files); onOpenChange(false) }} /></DialogContent></Dialog>
}
function Picker({ onPick, title = 'Attach files', verb = 'Attach', fits = () => true, folder }: { onPick: (files: FileRow[]) => void } & Purpose) {
  const { rows, isPending } = useFiles({})
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const needle = search.trim().toLowerCase()
  const target = folder ? { folder } : {}
  const shown = rows?.filter(f => fits(f) && (!needle || `${f.name} ${folderOf(f)}`.toLowerCase().includes(needle)))
  const toggle = (id: string) => setChosen(c => (c.includes(id) ? c.filter(x => x !== id) : [...c, id]))
  const choose = (files: FileRow[]) => setChosen(c => [...c, ...files.map(f => f.id)])
  const attach = async () => {
    const files = chosen.map(id => rows?.find(f => f.id === id)).filter(f => f != null)
    // A file without a folder would be moved onto the message. Giving it one keeps it in the library.
    onPick(await Promise.all(files.map(async f => (f.folder || f.messageId ? f : await patchFile(f.id, { folder: GENERAL }) ?? f))))
  }
  return (
    <>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className="sr-only">Choose files, or upload new ones</DialogDescription></DialogHeader>
      <div className="flex gap-2">
        <InputGroup className="h-8 flex-1"><InputGroupAddon><Search /></InputGroupAddon><InputGroupInput autoFocus aria-label="Search files" placeholder="Search files" value={search} onChange={e => setSearch(e.target.value)} /></InputGroup>
        <UploadButton target={target} variant="outline" size="sm" onUploaded={choose}>Upload</UploadButton>
      </div>
      <DropZone target={target} onUploaded={choose} className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2">
        <UploadProgress target={target} />
        {isPending ? <div className="space-y-2">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-11" />)}</div>
          : shown?.length ? shown.map(f => (
            <label key={f.id} className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
              <Checkbox checked={chosen.includes(f.id)} onCheckedChange={() => toggle(f.id)} aria-label={f.name} />
              <FileThumb file={f} className="size-9" />
              <span className="min-w-0 flex-1"><span className="block truncate">{f.name}</span><span className="block truncate text-xs text-muted-foreground tabular-nums">{folderOf(f)} · {fileSize(f.size)} · {dayLabel(f.createdAt)}</span></span>
            </label>
          )) : <p className="flex items-center justify-center gap-2 py-12 text-muted-foreground"><Paperclip className="size-4" />{needle ? 'No files match' : 'No files yet. Upload one or drop it here.'}</p>}
      </DropZone>
      <Button disabled={!chosen.length} onClick={() => void attach()}>{chosen.length ? `${verb} ${plural(chosen.length, 'file')}` : verb}</Button>
    </>
  )
}
