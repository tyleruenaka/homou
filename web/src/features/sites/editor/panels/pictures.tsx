import { File as FileIcon, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SiteFile } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api, qs, showError } from '@/lib/api'
import { fileSize } from '@/lib/format'
import { queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../../data'
import { useCanvas, useEditor } from '../context'
import { isPicture } from '../pictures'
import { Tile } from '../picture-dialog'
import { kindOf } from '../types'

export function PicturesPanel() {
  const { site, draft, canvas, upload } = useEditor(), { selected } = useCanvas(canvas), [busy, setBusy] = useState(false), [over, setOver] = useState(false), input = useRef<HTMLInputElement>(null), image = selected && kindOf(selected) === 'image' ? selected : null
  const pictures = site.files.filter(isPicture), others = site.files.filter(f => !isPicture(f) && !f.isText), everywhere = [draft.doc.html, draft.doc.header, draft.doc.footer, JSON.stringify(site.settings), ...site.pages.flatMap(p => [p.id === draft.pageId ? '' : p.html, p.settings.shareImage])].join(' '), used = (f: SiteFile) => everywhere.includes(f.path)
  const take = async (files: File[]) => { if (!files.length) return; setBusy(true); await upload(files); setBusy(false) }
  const remove = async (f: SiteFile) => {
    try {
      const blob = await (await fetch(mediaUrl(site.id, f.path))).blob()
      await api.del(`/sites/${site.id}/file${qs({ path: f.path })}`)
      void queryClient.invalidateQueries({ queryKey: ['sites'] })
      toast(`Deleted "${f.path.split('/').at(-1)}"`, { duration: 10_000, action: { label: 'Undo', onClick: () => void api.post(`/sites/${site.id}/upload${qs({ path: f.path })}`, new Blob([blob], { type: f.mime })).catch(showError) } })
    } catch (err) { showError(err) }
  }
  return (
    <div className={cn('min-h-0 flex-1 space-y-3 overflow-y-auto p-3', over && 'bg-brand-soft')} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]) }}>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Upload />}Upload</Button>
      <input ref={input} type="file" multiple hidden onChange={e => { void take([...e.target.files ?? []]); e.target.value = '' }} />
      <p className="text-xs text-pretty text-muted-foreground">{pictures.length ? image ? 'Click one to use it for the picture you selected.' : 'Select a picture on the page, then click one here to swap it.' : 'Upload your own pictures, or drop them here. Big ones are made smaller by themselves.'}</p>
      <div className="grid grid-cols-2 gap-2">
        {pictures.map(f => (
          <div key={f.id} className="group relative">
            <Tile label={f.path.split('/').at(-1)!} src={mediaUrl(site.id, f.path)} onClick={() => { if (image) canvas.setPicture(image, f.path); else toast('Select a picture on the page first', { description: 'Then click the one that should take its place.' }) }} />
            {!used(f) && <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-sm bg-background/90 px-1.5 py-0.5 text-[11px]">Not used</span>}
            <Button variant="secondary" size="icon-xs" aria-label={`Delete ${f.path.split('/').at(-1)}`} title={used(f) ? 'It is still used on your website' : 'Delete'} className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => void remove(f)}><Trash2 /></Button>
          </div>
        ))}
      </div>
      {others.length > 0 && <div className="space-y-1">{others.map(f => <div key={f.id} className="group flex items-center gap-2 rounded-md px-1 py-1 text-[13px] hover:bg-muted/60"><FileIcon className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{f.path.split('/').at(-1)}</span><span className="text-xs text-muted-foreground tabular-nums">{fileSize(f.size)}</span><Button variant="ghost" size="icon-xs" aria-label={`Delete ${f.path.split('/').at(-1)}`} className="text-muted-foreground" onClick={() => void remove(f)}><Trash2 /></Button></div>)}</div>}
    </div>
  )
}
