import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { usePreviewUrl } from './data'

export function useSeen(margin = '200px') {
  const box = useRef<HTMLDivElement>(null), [seen, setSeen] = useState(false)
  useEffect(() => { const look = new IntersectionObserver(all => { if (all.some(e => e.isIntersecting)) { setSeen(true); look.disconnect() } }, { rootMargin: margin }); look.observe(box.current!); return () => look.disconnect() }, [margin])
  return { box, seen }
}

const Bone = ({ className }: { className: string }) => <span className={cn('block rounded-sm bg-foreground/8', className)} />
export const PageBones = () => (
  <span aria-hidden className="absolute inset-0 flex animate-pulse flex-col bg-muted/60 p-[5%]">
    <span className="flex items-center gap-[3%]"><Bone className="h-2 w-[14%]" /><Bone className="ml-auto h-1.5 w-[7%]" /><Bone className="h-1.5 w-[7%]" /><Bone className="h-3 w-[11%]" /></span>
    <span className="mt-[9%] flex flex-1 gap-[6%]"><span className="flex w-1/2 flex-col gap-2"><Bone className="h-3 w-full" /><Bone className="h-3 w-3/4" /><Bone className="mt-1 h-1.5 w-5/6" /><Bone className="h-1.5 w-2/3" /><Bone className="mt-2 h-4 w-1/3" /></span><Bone className="h-4/5 flex-1 rounded-md" /></span>
  </span>
)

export function Framed({ wide = 1280, className, children }: { wide?: number; className?: string; children: (style: { width: number; height: number; transform: string; transformOrigin: string }) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => { const el = box.current!, look = () => setSize({ width: el.clientWidth, height: el.clientHeight }), observer = new ResizeObserver(look); look(); observer.observe(el); return () => observer.disconnect() }, [])
  const scale = size.width / wide
  return <div ref={box} className={cn('overflow-hidden', className)}>{scale > 0 && children({ width: wide, height: Math.ceil(size.height / scale), transform: `scale(${scale})`, transformOrigin: '0 0' })}</div>
}

export function SiteThumb({ id, version, className }: { id: string; version: number; className?: string }) {
  const { box, seen } = useSeen(), { data: url } = usePreviewUrl(id, seen, true), [loaded, setLoaded] = useState(false)
  return (
    <div ref={box} className={cn('relative overflow-hidden bg-background', className)}>
      {!loaded && <PageBones />}
      {url && <Framed className="absolute inset-0">{style => <iframe title="" aria-hidden tabIndex={-1} src={`${url}?v=${version}`} sandbox="" scrolling="no" style={style} onLoad={() => setLoaded(true)} className={cn('pointer-events-none border-0 bg-white', !loaded && 'invisible')} />}</Framed>}
    </div>
  )
}
