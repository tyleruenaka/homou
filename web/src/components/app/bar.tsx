import { CircleAlert, X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { trip } from '@/features/needs/ask'
import { useFilm } from '@/features/opening/play'
import { usePending } from '@/features/setup/first-run'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

export const useBusy = () => [usePending(), useFilm(), trip.use(), useMe()?.lookingAs].some(Boolean)
export function Bar({ calm, slides, hide, onHide, actions, children }: { calm?: boolean; slides: boolean; hide: string; onHide: () => void; actions: ReactNode; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (slides && !matchMedia('(prefers-reduced-motion: reduce)').matches) bar.current!.animate([{ marginTop: `${-bar.current!.offsetHeight}px` }, { marginTop: 0 }], { duration: 200, easing: 'ease-out' })
  }, [])
  return (
    <div ref={bar} role="status" className={cn('top-row flex min-h-(--room-top) shrink-0 items-center gap-x-3 gap-y-2 border-b py-2 pr-[calc(1rem+var(--room-right))] pl-(--top-start) max-sm:flex-wrap print:hidden', calm ? 'bg-brand-soft' : 'bg-warning/10')}>
      {!calm && <CircleAlert className="size-4 shrink-0 text-warning max-sm:hidden" />}
      <p className="min-w-0 flex-1 text-[13px] text-pretty wrap-anywhere max-sm:basis-2/3">{children}</p>
      <div className="flex shrink-0 gap-2 max-sm:order-last max-sm:basis-full">{actions}</div>
      <Button size="icon-sm" variant="ghost" aria-label={hide} title={hide} className="-mr-1.5" onClick={onHide}><X /></Button>
    </div>
  )
}
