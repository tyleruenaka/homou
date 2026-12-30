import { Download } from 'lucide-react'
import { useMemo } from 'react'
import { qrCode } from '@shared/qr'
import { Button } from '@/components/ui/button'

const EDGE = 4, DOT = 24
export function QrPicture({ url, name, opens, children }: { url: string; name: string; opens: string; children: string }) {
  const rows = useMemo(() => qrCode(url), [url])
  if (!rows) return null
  const size = rows.length + EDGE * 2, path = rows.flatMap((row, y) => row.map((on, x) => (on ? `M${x + EDGE} ${y + EDGE}h1v1h-1z` : ''))).join('')
  const save = () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: size * DOT, height: size * DOT }), pen = canvas.getContext('2d')!
    pen.fillStyle = '#fff'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.fillStyle = '#000'
    rows.forEach((row, y) => row.forEach((on, x) => { if (on) pen.fillRect((x + EDGE) * DOT, (y + EDGE) * DOT, DOT, DOT) }))
    Object.assign(document.createElement('a'), { href: canvas.toDataURL('image/png'), download: `${name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || opens}.png` }).click()
  }
  return (
    <div className="flex items-center gap-4">
      <svg role="img" aria-label={`Picture that opens the ${opens} when a phone looks at it`} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-28 shrink-0 rounded-lg border bg-white"><path d={path} fill="#000" /></svg>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2"><p className="text-[13px] text-pretty text-muted-foreground">{children}</p><Button type="button" variant="outline" size="sm" onClick={save}><Download />Save the picture</Button></div>
    </div>
  )
}
