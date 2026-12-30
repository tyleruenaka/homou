import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export function EditorBones({ panel }: { panel?: boolean }) {
  return (
    <div aria-hidden className="@container flex h-full">
      <div className="hidden w-16 shrink-0 flex-col items-center gap-5 border-r pt-4 md:flex">{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-8 w-9" />)}</div>
      <div className={cn('hidden w-75 shrink-0 space-y-4 border-r p-3 @min-[860px]:block', !panel && '@min-[1290px]:order-last @min-[1290px]:border-r-0 @min-[1290px]:border-l')}><Skeleton className="h-8" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
      <div className="relative flex-1 bg-muted/60"><PageBones /></div>
    </div>
  )
}
export const PageBones = () => <div aria-hidden className="absolute inset-3 flex flex-col gap-8 rounded-lg bg-background p-8"><div className="flex justify-between"><Skeleton className="h-6 w-32" /><Skeleton className="h-6 w-56" /></div><div className="grid flex-1 items-center gap-10 sm:grid-cols-2"><div className="space-y-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-3/4" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-10 w-32" /></div><Skeleton className="h-4/5 max-sm:hidden" /></div></div>
