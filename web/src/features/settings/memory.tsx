import { useMutation } from '@tanstack/react-query'
import { CircleAlert, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { aMonth, goodFor, outgrown, PRICE_PAGE, PRICES_READ, SIZES, type HostView } from '@shared/host'
import { FIRST_ID } from '@shared/team'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Spinner } from '@/components/ui/spinner'
import { api, ApiError } from '@/lib/api'
import { queryClient, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { HOST } from './online-going'

export const Estimates = ({ className }: { className?: string }) => (
  <p className={cn('text-[13px] text-pretty text-muted-foreground', className)}>
    These are estimates. Vercel sets the prices and bills you directly, not Homou. Your cost depends on your region and how much you use, and Vercel can change its prices. <a href={PRICE_PAGE} target="_blank" rel="noreferrer" className="font-medium text-foreground underline-offset-4 hover:underline">Check current prices at <span className="whitespace-nowrap">Vercel<ExternalLink className="ml-1 inline size-3.5 -translate-y-px" /></span></a> <span className="whitespace-nowrap">Last checked {PRICES_READ}</span>
  </p>
)

type Pick = { value: number; onChange: (gb: number) => void; region: string | null; has?: number; disabled?: boolean }
export const Sizes = ({ value, onChange, region, has, disabled }: Pick) => (
  <RadioGroup aria-label="Memory" value={String(value)} onValueChange={v => onChange(Number(v))} disabled={disabled} className="gap-0 divide-y rounded-lg border">
    {SIZES.map(s => (
      <label key={s.gb} className="flex cursor-pointer gap-3 px-3 py-2.5 hover:bg-muted/50 has-[:focus-visible]:bg-muted/50">
        <RadioGroupItem value={String(s.gb)} className="mt-0.5" />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
          <span className="font-medium">{s.gb} GB{s.gb === has && <span className="text-[13px] font-normal text-muted-foreground"> now</span>}</span>
          <span className="text-[13px]">About {aMonth(s.gb, region)} a month (estimate)</span>
          <span className="basis-full text-[13px] text-muted-foreground">Recommended for {goodFor(s)}</span>
        </span>
      </label>
    ))}
  </RadioGroup>
)
export const Outgrown = ({ children }: { children: string | null }) => children && <p className="text-[13px] text-pretty text-muted-foreground">{children}</p>

export function Memory({ view, quiet }: { view: HostView; quiet?: boolean }) {
  const [open, setOpen] = useState(false), [picked, pick] = useState<number>(), { memory } = view, me = useMe(), mine = me?.id === FIRST_ID, begun = useRef(false), coming = useRef<HTMLParagraphElement>(null)
  const change = useMutation({ mutationFn: (gb: number) => api.post<HostView>('/host/memory', { gb }), onError: err => { if (err instanceof ApiError && err.code === 'cancelled') change.reset() }, onSuccess: v => { begun.current = true; queryClient.setQueryData(HOST, v); show(false) } })
  const show = (open: boolean) => { setOpen(open); pick(undefined); change.reset() }
  useEffect(() => { if (begun.current) coming.current?.focus(); begun.current = false }, [memory?.next])
  if (!memory) return null
  const { gb: has, region, next, problem } = memory, gb = picked ?? has, now = SIZES.find(s => s.gb === has), other = gb !== has, busy = change.isPending
  return (
    <Collapsible open={open && !next} onOpenChange={show} asChild>
      <section aria-label="Memory" className="flex flex-col gap-3 rounded-lg border p-4">
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1"><p className="font-medium">{has} GB of memory</p><p className="text-[13px] text-pretty text-muted-foreground">{now && `Recommended for ${goodFor(now)}. `}About {aMonth(has, region)} a month (estimate).{me && !mine && ' Only the person who set Homou up can change this.'}</p></div>
          {mine && !next && <CollapsibleTrigger asChild><Button variant="outline" size="sm" disabled={busy}>{open ? 'Cancel' : 'Change'}</Button></CollapsibleTrigger>}
        </div>
        {next && <p ref={coming} tabIndex={-1} role="status" className="flex items-start gap-2 text-[13px] text-pretty outline-none"><Spinner className="mt-0.5 size-3.5 shrink-0" />A new machine with {next} GB is starting. Everything goes on meanwhile, and it takes over within a few minutes.</p>}
        {problem && <p role="alert" className="flex items-start gap-1.5 text-[13px] text-pretty"><CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />{problem}</p>}
        {!next && !open && <Outgrown>{outgrown(has, view.workspaces ?? 1)}</Outgrown>}
        <CollapsibleContent>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (other && !busy) change.mutate(gb) }}>
            <Sizes value={gb} onChange={v => { pick(v); change.reset() }} region={region} has={has} disabled={busy} />
            <Outgrown>{outgrown(gb, view.workspaces ?? 1)}</Outgrown>
            {other && <p className="text-[13px] text-pretty">A new machine with {gb} GB starts at Vercel while everything goes on. When it takes over, your CRM pauses for a few seconds. The address and your data stay. You then pay about {aMonth(gb, region)} a month instead of about {aMonth(has, region)}.</p>}
            <Estimates />
            {change.isError && <p role="alert" className="flex items-start gap-1.5 text-[13px] text-pretty text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{change.error.message}</p>}
            <Button type="submit" size="sm" variant={quiet || !other ? 'outline' : 'default'} disabled={!other || busy}>{busy && <Spinner />}{other ? `Change to ${gb} GB` : 'Pick another size'}</Button>
          </form>
        </CollapsibleContent>
      </section>
    </Collapsible>
  )
}
