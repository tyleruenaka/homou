import { ChevronUp, Minus, PhoneOff, X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { windowRoom } from '@/lib/window-room'
import { CallCard } from './call-card'
import { Dialer } from './dialer'
import { phoneName, type Live, type PhoneControls } from './phone-provider'
import { useTitle } from './handover'
import { Timer } from './timer'

const EDGE = 8
type Spot = { left: number; bottom: number }
/** The small window that floats over every page: the dialer, the call, and the card after it. */
export function PhoneWindow({ live, controls, online, refused, onType, collapsed, onCollapse }: { live: Live | null; controls: PhoneControls; online: boolean; refused: string | null; onType: () => void; collapsed: boolean; onCollapse: (collapsed: boolean) => void }) {
  const mobile = useIsMobile(), title = useTitle(live)
  const box = useRef<HTMLDivElement>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  // The dialer opens under its button and stays there for the call made from it. Any other call begins at the bottom left, where it covers no sheet that is open.
  const [under] = useState(() => { const b = !live && document.querySelector('[data-top-buttons]')?.getBoundingClientRect(); return b ? { top: b.bottom + EDGE, right: innerWidth - b.right, maxHeight: `calc(100svh - ${b.bottom + 2 * EDGE}px)` } : undefined })
  const grab = useRef<{ x: number; y: number; from: Spot } | null>(null)
  const inView = (s: Spot): Spot => {
    const { offsetWidth: w, offsetHeight: h } = box.current!
    return { left: Math.max(EDGE, Math.min(s.left, innerWidth - w - EDGE)), bottom: Math.max(EDGE, Math.min(s.bottom, innerHeight - h - EDGE - windowRoom('top'))) }
  }
  // Stay on screen when the window grows or the browser shrinks.
  useEffect(() => {
    const keep = () => setSpot(s => { const next = s && inView(s); return next && (next.left !== s.left || next.bottom !== s.bottom) ? next : s })
    const watch = new ResizeObserver(keep)
    watch.observe(box.current!)
    window.addEventListener('resize', keep)
    return () => { watch.disconnect(); window.removeEventListener('resize', keep) }
  }, [])
  // An open dialog would otherwise close, or pull the cursor back, whenever this window is used.
  useEffect(() => {
    const quiet = (e: Event) => { if ([e.target, (e as FocusEvent).relatedTarget].some(t => t instanceof Node && box.current?.contains(t))) e.stopPropagation() }
    const events = ['pointerdown', 'focusin', 'focusout'], root = document.documentElement
    for (const e of events) root.addEventListener(e, quiet)
    return () => { for (const e of events) root.removeEventListener(e, quiet) }
  }, [])
  const drag = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (mobile || e.button || (e.target as Element).closest('button, a')) return
      const r = box.current!.getBoundingClientRect()
      grab.current = { x: e.clientX, y: e.clientY, from: { left: r.left, bottom: innerHeight - r.bottom } }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => { const g = grab.current; if (g) setSpot(inView({ left: g.from.left + e.clientX - g.x, bottom: g.from.bottom - e.clientY + g.y })) },
    onPointerUp: () => { grab.current = null },
    onPointerCancel: () => { grab.current = null },
  }
  const onCall = !!live && ['connecting', 'ringing', 'active'].includes(live.phase)
  return (
    // Dialogs hide everything else from screen readers, except what has aria-live.
    <div ref={box} role="region" aria-label="Phone" aria-live="off" style={mobile ? undefined : spot ?? under}
      onKeyDown={e => { if (e.key === 'Escape' && !live) controls.close() }}
      className={cn('pointer-events-auto fixed inset-x-2 bottom-2 z-[60] flex max-h-[calc(100svh-1rem-var(--room-top))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl md:inset-x-auto', spot || !under ? 'md:bottom-4 md:left-60' : 'md:bottom-auto', live ? 'md:w-80' : 'md:w-[26rem]')}>
      <header {...drag} className={cn('flex h-11 shrink-0 items-center gap-1 pr-1.5 pl-4 select-none md:cursor-grab md:touch-none md:active:cursor-grabbing', !collapsed && 'border-b')}>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate font-medium" role="status">{!live ? 'Phone' : collapsed ? live.name ?? phoneName(live.phone) : title}</span>
          {live?.phase === 'active' && <Timer since={live.answeredAt!} />}
        </span>
        {collapsed && onCall && !live.approve && <Button variant="destructive" size="icon-sm" aria-label="Hang up" onClick={controls.hangUp}><PhoneOff /></Button>}
        {onCall && <Button variant="ghost" size="icon-sm" aria-label={collapsed ? 'Open the call' : 'Make smaller'} onClick={() => onCollapse(!collapsed)}>{collapsed ? <ChevronUp /> : <Minus />}</Button>}
        {!onCall && live?.phase !== 'incoming' && live?.phase !== 'log' && <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={controls.close}><X /></Button>}
      </header>
      <div className={cn('min-h-0 overflow-y-auto', collapsed && 'hidden')}>
        {live ? <CallCard key={live.id} live={live} controls={controls} /> : <Dialer online={online} refused={refused} onType={onType} onLeave={controls.close} />}
      </div>
    </div>
  )
}
