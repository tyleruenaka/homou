import { toast } from 'sonner'

const MOST = 180_000
export async function pictureOf(file: File, width: number): Promise<string | null> {
  let image: ImageBitmap
  try { image = await createImageBitmap(file) } catch { toast.error('This file is not a picture the CRM can open. Use a JPG or PNG.'); return null }
  for (let side = Math.min(width, image.width); ; side = Math.round(side * 0.75)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: side, height: Math.max(1, Math.round((image.height / image.width) * side)) })
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    const url = canvas.toDataURL('image/webp', 0.82)
    if (url.length <= MOST || side < 200) return url
  }
}
export function pickPicture(then: (file: File) => void) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' })
  input.onchange = () => { const file = input.files?.[0]; if (file) then(file) }
  input.click()
}
