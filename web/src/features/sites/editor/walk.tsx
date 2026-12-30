import { Check, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { unfilled, type Unfilled } from '@shared/site-kit/unfilled'
import { Button } from '@/components/ui/button'
import { useSearchParams } from '@/hooks/use-search-params'
import { useCanvas, useEditor } from './context'
import { kindOf } from './types'

const WHAT: Record<Unfilled['what'], string> = { price: 'a price', review: 'a real review', hours: 'your opening hours', person: 'a name', project: 'something you did', number: 'a real number', picture: 'a picture of yours' }
const placesIn = (html: string) => unfilled(new DOMParser().parseFromString(html, 'text/html').body)


export function Walk() {
  const [params, setParams] = useSearchParams(), given = params.get('walk')
  return given === null ? null : <Steps step={Number(given) || 1} put={step => setParams(p => { if (step) p.set('walk', String(step)); else p.delete('walk'); return p }, { replace: true })} />
}
function Steps({ step, put }: { step: number; put: (step: number | null) => void }) {
  const { canvas, site, page, goTo } = useEditor(), [at, setAt] = useState<{ el: Element; index: number } | null>(null)
  useCanvas(canvas)
  const here = canvas.unfilled(), others = useMemo(() => new Map(site.pages.filter(p => p.id !== page.id).map(p => [p.id, placesIn(p.html).length])), [site.pages, page.id])
  const found = here.findIndex(p => p.el === at?.el), next = !at ? 0 : found < 0 ? at.index : found + 1, later = site.pages.slice(site.pages.findIndex(p => p.id === page.id) + 1).filter(p => others.get(p.id)), after = Math.max(0, here.length - next) + later.reduce((n, p) => n + others.get(p.id)!, 0), what = here[found]?.what
  const land = (index: number) => {
    const { el, what } = here[index]!, c = canvas.owner(el), said = placesIn(el.innerHTML)[0]?.el.textContent!.trim(), inside = c && (canvas.writes(c) ? c : canvas.within(c, x => (what === 'picture' ? kindOf(x) === 'image' : canvas.writes(x) && (!said || x.getEl()?.textContent?.trim() === said))) ?? c)
    setAt({ el, index })
    if (!inside) return
    canvas.select(inside, true)
    canvas.point()
    if (canvas.writes(inside)) canvas.edit(inside, undefined, '$00')
  }
  const go = () => { put(step + 1); if (here[next]) land(next); else if (later[0]) goTo(later[0].id) }
  useEffect(() => { const first = site.pages.find(p => (p.id === page.id ? here.length : others.get(p.id))); if (step === 1 && first && first.id !== page.id) goTo(first.id); else if (here[0]) land(0) }, [])
  return (
    <div role="status" className="absolute bottom-12 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-lg border bg-popover py-1.5 pr-1.5 pl-3.5 text-[13px] whitespace-nowrap text-popover-foreground shadow-md">
      {what ? <span className="truncate">Still missing: {WHAT[what]}</span> : <span className="flex items-center gap-1.5 truncate"><Check className="size-4 shrink-0 text-success" />{after ? 'That one is done' : 'Everything is filled in'}</span>}
      {(what || after > 0) && <span className="text-muted-foreground tabular-nums">{step} of {step + after}</span>}
      <span className="flex items-center gap-0.5">
        <Button size="xs" variant="outline" onClick={() => (after ? go() : put(null))}>{after ? 'Next' : 'Done'}</Button>
        {after > 0 && <Button size="icon-xs" variant="ghost" aria-label="Stop" className="text-muted-foreground" onClick={() => put(null)}><X /></Button>}
      </span>
    </div>
  )
}
