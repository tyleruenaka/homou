import { Monitor, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'

const SHOW = [['open', 'Chat'], ['closed', 'Button'], ['done', 'Sent'], ['join', 'Own page']] as const
export const previewUrl = (show: string, phone = false) => at(`/api/widget/preview?show=${show}${phone ? '&phone=true' : ''}`)

/** What visitors get, made by the same code. `version` changes with every saved setting. The old picture stays until the new one is there. */
export function WidgetPreview({ version, className }: { version: string; className?: string }) {
  const [show, setShow] = useState<string>('open'), [phone, setPhone] = useState(false)
  const src = previewUrl(show, phone)
  const [frames, setFrames] = useState<{ key: number; src: string; loaded: boolean }[]>([])
  const last = useRef(0)
  useEffect(() => { setFrames(old => [...old.filter(f => f.loaded).slice(-1), { key: ++last.current, src: `${src}&v=${last.current}`, loaded: false }]) }, [src, version])
  const loaded = (key: number) => setFrames(old => old.filter(f => f.key >= key).map(f => (f.key === key ? { ...f, loaded: true } : f)))
  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div className="flex items-center justify-between gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={show} onValueChange={v => { if (v) setShow(v) }} aria-label="Show in the preview">{SHOW.map(([k, text]) => <ToggleGroupItem key={k} value={k} className="px-2.5 font-normal data-[state=on]:font-medium">{text}</ToggleGroupItem>)}</ToggleGroup>
        <Button variant="ghost" size="icon-sm" aria-pressed={phone} disabled={show === 'join'} aria-label="Show it as on a phone" title={phone ? 'Show it as on a computer' : 'Show it as on a phone'} onClick={() => setPhone(!phone)}>{phone ? <Monitor /> : <Smartphone />}</Button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">
        {!frames.some(f => f.loaded) && <div className="flex flex-col gap-4 p-5"><Skeleton className="h-5 w-44" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-4/5" /></div>}
        {frames.map(f => <iframe key={f.key} title="Preview of the chat" src={f.src} sandbox="allow-scripts allow-popups allow-forms" onLoad={() => loaded(f.key)} className={cn('absolute inset-0 size-full', !f.loaded && 'invisible')} />)}
      </div>
    </div>
  )
}
