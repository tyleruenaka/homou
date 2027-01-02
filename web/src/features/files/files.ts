import { useQuery } from '@tanstack/react-query'
import { File, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, type LucideIcon } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { FileRow, FileView } from '@shared/types'
import { optimistic } from '@/features/tasks/optimistic'
import { api, qs } from '@/lib/api'
import { at, FROM_HERE } from '@/lib/place'

/** Files without a folder of their own. Everything uploaded by hand gets a folder, which is how the server tells library files from loose attachments. */
export const GENERAL = 'General'
export const FROM_MESSAGES = 'From messages'
export const folderOf = (f: FileRow) => (f.messageId ? FROM_MESSAGES : f.folder ?? GENERAL)

const store = optimistic<FileView>('files')
export const { patch: patchFile, remove: removeFile } = store
export type FileLinks = { contactId?: string; companyId?: string; opportunityId?: string }
const EVERY = { project: 'all' } as const
export function useFiles(q: FileLinks | typeof EVERY = EVERY) {
  const query = useQuery({ queryKey: ['files', q], queryFn: () => api.get<FileView[]>(`/files${qs(q)}`) })
  return { ...query, rows: store.useRows(query.data) }
}

/** What a text can carry. */
export const PICTURE = /^image\/(jpe?g|png|gif)$/
export type Kind = 'image' | 'pdf' | 'audio' | 'video' | 'other'
/** What the browser may show inline. Matches what the server agrees to serve that way. */
export function kindOf({ mime }: Pick<FileRow, 'mime'>): Kind {
  if (/^image\/(png|jpe?g|gif|webp|avif)$/.test(mime)) return 'image'
  if (mime === 'application/pdf') return 'pdf'
  if (mime.startsWith('audio/')) return 'audio'
  return /^video\/(mp4|webm|quicktime)$/.test(mime) ? 'video' : 'other'
}
export function iconOf(f: Pick<FileRow, 'mime' | 'name'>): LucideIcon {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
  if (f.mime.startsWith('image/')) return FileImage
  if (f.mime.startsWith('audio/')) return FileAudio
  if (f.mime.startsWith('video/')) return FileVideo
  if (['csv', 'xls', 'xlsx', 'numbers'].includes(ext)) return FileSpreadsheet
  if (['zip', 'gz', 'rar', '7z', 'tar'].includes(ext)) return FileArchive
  return f.mime === 'application/pdf' || f.mime.startsWith('text/') || ['doc', 'docx', 'pages', 'md'].includes(ext) ? FileText : File
}
export const fileUrl = (f: Pick<FileRow, 'id'>) => at(`/api/files/${f.id}/content`)
/** The name is in the address so a renamed file does not download under the old name kept by the browser. */
export const downloadUrl = (f: FileRow) => `${fileUrl(f)}${qs({ download: 1, name: f.name })}`

// ---- Uploads. They keep going while you move around the app. ----
export type Upload = { key: string; name: string; percent: number; error: string | null; links: FileLinks & { folder?: string }; retry: () => void; dismiss: () => void }
let uploads: Upload[] = []
const listeners = new Set<() => void>()
const setUploads = (next: Upload[]) => { uploads = next; for (const l of listeners) l() }
const update = (key: string, patch: Partial<Upload>) => setUploads(uploads.map(u => (u.key === key ? { ...u, ...patch } : u)))
export const useUploads = () => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => uploads)
const MAX = 100 * 1024 * 1024

export function uploadFiles(files: Iterable<File>, links: FileLinks & { folder?: string }): Promise<FileRow[]> {
  return Promise.all([...files].map(file => new Promise<FileRow | null>(resolve => {
    const key = crypto.randomUUID()
    const dismiss = () => { setUploads(uploads.filter(u => u.key !== key)); resolve(null) }
    const send = () => {
      update(key, { percent: 0, error: null })
      if (file.size > MAX) return update(key, { error: 'Files can be up to 100 MB' })
      // fetch cannot report upload progress, so this one uses XMLHttpRequest.
      const xhr = new XMLHttpRequest()
      xhr.open('POST', at(`/api/files${qs({ name: file.name, folder: GENERAL, ...links })}`))
      for (const [name, said] of Object.entries(FROM_HERE)) xhr.setRequestHeader(name, said)
      xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
      xhr.upload.onprogress = e => { if (e.lengthComputable) update(key, { percent: Math.round((e.loaded / e.total) * 100) }) }
      xhr.onerror = () => update(key, { error: 'The CRM could not be reached' })
      xhr.onload = () => {
        const body = (() => { try { return JSON.parse(xhr.responseText) } catch { return null } })()
        if (xhr.status !== 200) return update(key, { error: body?.error ?? 'Upload failed' })
        setUploads(uploads.filter(u => u.key !== key))
        resolve(body)
      }
      xhr.send(file)
    }
    setUploads([...uploads, { key, name: file.name, percent: 0, error: null, links, retry: send, dismiss }])
    send()
  }))).then(rows => rows.filter(r => r !== null))
}
