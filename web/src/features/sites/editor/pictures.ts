import type { SiteFile, SiteView } from '@shared/sites'
import { api, qs } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { siteKey } from '../data'

const MOST = 2000, KEPT = /^image\/(svg\+xml|gif|x-icon|vnd\.microsoft\.icon)$/
export const isPicture = (f: { mime: string }) => f.mime.startsWith('image/')

export async function shrink(file: File): Promise<Blob> {
  if (KEPT.test(file.type)) return file
  const picture = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error(`"${file.name}" is not a picture that works on a website. Use a JPG, PNG or WebP.`) }), scale = Math.min(1, MOST / Math.max(picture.width, picture.height))
  if (scale === 1 && file.size < 300_000 && /webp|avif/.test(file.type)) return file
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(picture.width * scale)
  canvas.height = Math.round(picture.height * scale)
  canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  const small = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/webp', 0.84))
  return small?.type === 'image/webp' && small.size < file.size ? small : file
}
const nameFor = (file: File, blob: Blob) => (blob.type === 'image/webp' ? file.name.replace(/\.\w+$/, '') + '.webp' : file.name)
export async function uploadPicture(siteId: string, file: File): Promise<SiteFile> {
  const blob = file.type.startsWith('image/') ? await shrink(file) : file
  const made = await api.post<SiteFile>(`/sites/${siteId}/upload${qs({ name: nameFor(file, blob) })}`, blob.type ? blob : new Blob([blob], { type: 'application/octet-stream' }))
  queryClient.setQueryData<SiteView>(siteKey(siteId), old => old && { ...old, files: [...old.files.filter(f => f.id !== made.id), made] })
  return made
}
