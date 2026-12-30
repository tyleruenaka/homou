import { useRef } from 'react'
import type { FormEnd } from '@shared/forms'
import { cn } from '@/lib/utils'

export function cutsOf(ends: FormEnd[], max: number) {
  const cuts: number[] = []
  for (let i = 1; i < ends.length; i++) cuts.push(Math.min(Math.max(ends[i].from ?? Math.round((max / ends.length) * i), (cuts.at(-1) ?? 0) + 1), Math.max(max, i)))
  return cuts
}
export const withCuts = (ends: FormEnd[], cuts: number[]): FormEnd[] => ends.map((e, i) => ({ ...e, from: i ? cuts[i - 1] : 0, to: i < cuts.length ? cuts[i] - 1 : undefined }))
export function withMore(ends: FormEnd[], made: FormEnd, max: number) {
  const cuts = cutsOf(ends, max), last = cuts.at(-1) ?? 0, all = [...ends, made]
  return withCuts(all, max > last ? [...cuts, last + Math.ceil((max - last + 1) / 2)] : cutsOf(all.map(({ from: _, ...e }) => e), max))
}
export const rangeText = (cuts: number[], i: number, max: number) => { const from = i ? cuts[i - 1] : 0, to = i < cuts.length ? cuts[i] - 1 : Math.max(max, from); return from === to ? `${from}` : `${from} to ${to}` }

const SHADES = [28, 46, 64, 82, 100]
export function Ruler({ ends, max, selected, onSelect, onCuts }: { ends: FormEnd[]; max: number; selected: string | null; onSelect: (id: string) => void; onCuts: (cuts: number[]) => void }) {
  const bar = useRef<HTMLDivElement>(null), cuts = cutsOf(ends, max), full = max + 1, left = (n: number) => `${(n / full) * 100}%`
  const move = (i: number, to: number) => { const low = (cuts[i - 1] ?? 0) + 1, high = (cuts[i + 1] ?? max + 1) - 1, next = Math.min(Math.max(Math.round(to), low), high); if (next !== cuts[i]) onCuts(cuts.map((c, n) => (n === i ? next : c))) }
  const at = (x: number) => { const box = bar.current!.getBoundingClientRect(); return ((x - box.left) / box.width) * full }
  if (max < ends.length) return <p className="text-[13px] text-pretty text-muted-foreground">Give the answers points first. There is not enough to tell {ends.length} results apart.</p>
  return (
    <div>
      <div ref={bar} className="relative h-9">
        {ends.map((e, i) => { const from = i ? cuts[i - 1] : 0, to = i < cuts.length ? cuts[i] : full; return <button key={e.id} type="button" title={`${e.title || 'Result'}: ${rangeText(cuts, i, max)} points`} aria-label={`${e.title || 'Result'}, ${rangeText(cuts, i, max)} points`} aria-pressed={selected === e.id} onClick={() => onSelect(e.id)} style={{ left: left(from), width: `calc(${left(to - from)} - 2px)`, background: `color-mix(in oklab, var(--chart-1) ${SHADES[Math.round((i / Math.max(1, ends.length - 1)) * (SHADES.length - 1))]}%, var(--background))` }} className={cn('absolute inset-y-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring', selected === e.id && 'ring-2 ring-foreground ring-offset-1 ring-offset-background')} /> })}
        {cuts.map((c, i) => (
          <button key={i} type="button" role="slider" aria-label={`Where "${ends[i + 1].title || 'the next result'}" starts`} aria-valuemin={(cuts[i - 1] ?? 0) + 1} aria-valuemax={(cuts[i + 1] ?? max + 1) - 1} aria-valuenow={c} style={{ left: left(c) }}
            onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(i, at(e.clientX)) }}
            onKeyDown={e => { const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (step) { e.preventDefault(); move(i, c + step) } }}
            className="absolute inset-y-0 z-[1] -ml-[7px] grid w-3 cursor-ew-resize touch-none place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="h-full w-1 rounded-full bg-foreground" /></button>
        ))}
      </div>
      <div className="relative h-4 text-xs text-muted-foreground tabular-nums"><span className="absolute left-0">0</span>{cuts.map((c, i) => (c / full > 0.06 && c / full < 0.92 ? <span key={i} style={{ left: left(c) }} className="absolute -translate-x-1/2">{c}</span> : null))}<span className="absolute right-0">{max}</span></div>
    </div>
  )
}
