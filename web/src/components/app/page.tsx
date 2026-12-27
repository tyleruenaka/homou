import { ArrowLeft } from 'lucide-react'
import type { ComponentType, ReactNode, Ref } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

/** Every screen: a slim title bar with actions on the right, then the content. `flush` drops the padding for full-bleed layouts. `columns`: next to the work is a column of its own, so the screen marks them itself (`glass-pane` and `glass-work`). `back` is the list a record belongs to; without much room it is only an arrow, and on a phone it has the place of the menu button. `whose` is the menu for whose things it shows. `bar` is the title bar, to see how much room it has. */
export function Page({ title, back, count, whose, actions, children, flush, columns, toolbar, bar }: { title: ReactNode; back?: { to: string; label: string }; count?: number; whose?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; columns?: boolean; toolbar?: ReactNode; bar?: Ref<HTMLElement> }) {
  // On a phone there is only room for one of the two next to the title.
  const me = useMe(), crowded = !!whose && me?.sees !== 'own'
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header ref={bar} className="top-row glass-pane @container flex h-(--top-h) shrink-0 items-center gap-2 border-b pr-(--top-end) pl-(--top-start)">
        <SidebarTrigger className={cn('-ml-1 md:hidden', back && 'max-sm:hidden')} />
        {back && (
          <>
            <Button asChild variant="ghost" size="icon-sm" className="-mr-1 text-muted-foreground first:-ml-1.5 @3xl:hidden"><Link to={back.to} aria-label={`Back to ${back.label}`} title={back.label}><ArrowLeft /></Link></Button>
            <Link to={back.to} className="hidden max-w-60 shrink-0 truncate text-[15px] tracking-tight text-muted-foreground underline-offset-4 hover:text-foreground hover:underline @3xl:block">{back.label}</Link>
            {title && <span aria-hidden className="hidden text-muted-foreground/60 @3xl:block">/</span>}
          </>
        )}
        <h1 title={typeof title === 'string' ? title : undefined} className="truncate text-[15px] font-semibold tracking-tight">{title}</h1>
        {count != null && <span className={cn('text-muted-foreground tabular-nums', crowded && 'max-sm:hidden')}>{count.toLocaleString()}</span>}
        {whose}
        <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>
      </header>
      <div className={cn('flex min-h-0 flex-1 flex-col overflow-clip', !columns && 'glass-work')}>
        {toolbar && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">{toolbar}</div>}
        <div className={cn('min-h-0 flex-1 overflow-auto', !flush && 'p-4 md:p-6')}>{children}</div>
      </div>
    </div>
  )
}
export function EmptyState({ icon: Icon, title, description, children, className }: { icon: ComponentType<{ className?: string }>; title: string; description?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <Empty className={className}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Icon /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}
