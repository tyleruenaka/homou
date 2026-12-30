import { ExternalLink, Monitor, RotateCw, Smartphone } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { usePreviewUrl } from '../data'

const WIDE = { computer: 1280, phone: 390 }, DEVICES = [['computer', 'Computer', Monitor], ['phone', 'Phone', Smartphone]] as const
export type Device = keyof typeof WIDE

export function LivePreview({ siteId, path, version, device, onDevice }: { siteId: string; path: string; version: number; device: Device; onDevice: (device: Device) => void }) {
  const { data: base, error, refetch } = usePreviewUrl(siteId), src = base && base.replace(/\/$/, '') + path
  const [frames, setFrames] = useState<{ key: number; src: string; loaded: boolean }[]>([]), [again, setAgain] = useState(0), last = useRef(0), els = useRef(new Map<number, HTMLIFrameElement>()), spot = useRef({ src: '', top: 0 }), shown = useRef(0)
  const area = useRef<HTMLDivElement>(null), [size, setSize] = useState({ width: 0, height: 0 }), width = WIDE[device], scale = Math.min(1, size.width / width)
  useLayoutEffect(() => { const el = area.current!, look = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight })); look.observe(el); return () => look.disconnect() }, [])
  useEffect(() => { if (src) setFrames(old => [...old.filter(f => f.loaded).slice(-1), { key: ++last.current, src, loaded: false }]) }, [src, version, again])
  useEffect(() => {
    const hear = (e: MessageEvent) => { const top = (e.data as { homou?: string; top?: number } | null)?.homou === 'scroll' ? e.data.top : null; if (typeof top === 'number' && e.source && e.source === els.current.get(shown.current)?.contentWindow) spot.current.top = top }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])
  const loaded = (key: number, at: string) => {
    if (shown.current >= key) return
    if (spot.current.src === at) els.current.get(key)?.contentWindow?.postMessage({ homou: 'scroll', top: spot.current.top }, '*')
    else spot.current = { src: at, top: 0 }
    setTimeout(() => { shown.current = Math.max(shown.current, key); setFrames(old => old.filter(f => f.key >= key).map(f => (f.key === key ? { ...f, loaded: true } : f))) }, 40)
  }
  return (
    <section aria-label="Preview" className="flex h-full min-w-0 flex-col bg-muted/50">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b bg-background px-2">
        <div role="group" aria-label="Show it as on" className="flex items-center rounded-lg bg-muted p-0.5">{DEVICES.map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={device === key} aria-label={label} title={label} onClick={() => onDevice(key)} className="grid h-6 w-7 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"><Icon className="size-3.5" /></button>)}</div>
        <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">{path}</span>
        <Button type="button" variant="ghost" size="icon-sm" className="size-7 text-muted-foreground" aria-label="Load again" title="Load again" onClick={() => { void refetch(); setAgain(n => n + 1) }}><RotateCw className="size-3.5" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" className="size-7 text-muted-foreground" aria-label="Open in a new tab" title="Open in a new tab" disabled={!src} onClick={() => window.open(src, '_blank', 'noopener')}><ExternalLink className="size-3.5" /></Button>
      </div>
      <div className="min-h-0 flex-1 p-2">
        <div ref={area} className="relative h-full overflow-hidden">
          {error && !base && <p className="p-4 text-center text-[13px] text-muted-foreground">The preview did not load. <button type="button" className="underline underline-offset-4 hover:text-foreground" onClick={() => void refetch()}>Try again</button></p>}
          <div className="absolute top-0 overflow-hidden rounded-md bg-white shadow-sm ring-1 ring-border" style={{ width: width * scale, height: size.height, left: Math.max(0, (size.width - width * scale) / 2) }}>
            {!error && !frames.some(f => f.loaded) && <div className="space-y-4 p-6"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-4/5" /></div>}
            {scale > 0 && frames.map(f => <iframe key={f.key} ref={el => { if (el) els.current.set(f.key, el); else els.current.delete(f.key) }} title="Preview of this page" src={f.src} sandbox="allow-scripts allow-popups allow-forms allow-modals" onLoad={() => loaded(f.key, f.src)} style={{ width, height: size.height / scale, transform: `scale(${scale})` }} className={cn('absolute top-0 left-0 origin-top-left', !f.loaded && 'invisible')} />)}
          </div>
        </div>
      </div>
    </section>
  )
}
