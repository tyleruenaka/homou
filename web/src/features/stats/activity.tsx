import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { AlarmClock, Eye, Info, MousePointerClick, Reply, Send, TriangleAlert, UserRoundX, type LucideIcon } from 'lucide-react'
import type { Activity as Happened } from '@shared/campaigns'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { dateTime, shortWhen } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getActivity } from './data'

type Kind = Happened['type']
export const KINDS: { value: Kind | ''; label: string }[] = [{ value: '', label: 'Everything' }, { value: 'reply', label: 'Replies' }, { value: 'open', label: 'Opens' }, { value: 'click', label: 'Clicks' }, { value: 'sent', label: 'Sent' }, { value: 'bounce', label: 'Bounces' }, { value: 'unsubscribe', label: 'Unsubscribed' }]
const ICON: Record<Kind, LucideIcon> = { sent: Send, open: Eye, click: MousePointerClick, reply: Reply, auto_reply: AlarmClock, bounce: TriangleAlert, unsubscribe: UserRoundX, note: Info }
const NOTHING: Partial<Record<Kind | '', string>> = { '': 'Nothing has happened yet. Every email, open and reply shows up here.', reply: 'No replies in here yet.', open: 'No opens tracked.', click: 'No clicks tracked.', bounce: 'No bounces. Your list is clean.', unsubscribe: 'Nobody unsubscribed.' }
const PAGE = 50
/** "Dana" is left out when the whole list is about one person. */
function Words({ a, solo }: { a: Happened; solo: boolean }) {
  const email = a.step ?? 'an email', who = solo ? null : <span className="font-medium text-foreground">{a.name}</span>, start = (text: string) => (solo ? text[0].toUpperCase() + text.slice(1) : ` ${text}`)
  if (a.type === 'note') return <>{a.detail}</>
  if (a.type === 'auto_reply') return <>{solo ? 'Automatic reply, such as out of office' : <>Automatic reply from {who}</>}</>
  if (a.type === 'open') return <>{who}{start(a.machine ? `had ${email} opened by their mail system, not counted` : `opened ${email}`)}</>
  if (a.type === 'click') return <>{who}{start(a.machine ? `had the links in ${email} checked by a scanner, not counted` : `clicked a link in ${email}`)}</>
  return <>{who}{start({ sent: `got ${email}${a.variant ? `, wording ${a.variant}` : ''}`, reply: `replied to ${email}`, bounce: `could not be reached with ${email}`, unsubscribe: 'does not want more emails' }[a.type])}</>
}
/** What happened, newest first. */
export function Activity({ workflowId, type = '', personId, onOpen }: { workflowId: string; type?: Kind | ''; personId?: string; onOpen?: (a: Happened) => void }) {
  const { data, error, isPlaceholderData, hasNextPage, fetchNextPage, isFetchingNextPage, refetch } = useInfiniteQuery({
    queryKey: ['workflows', 'activity', workflowId, type, personId ?? null], initialPageParam: undefined as number | undefined, placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => getActivity(workflowId, { type: type || undefined, before: pageParam, limit: PAGE, personId }),
    getNextPageParam: page => (page.length < PAGE ? undefined : page.at(-1)!.at),
  })
  if (error && !data) return <p className="text-[13px] text-muted-foreground">{error.message} <button type="button" className="text-brand hover:underline" onClick={() => void refetch()}>Try again</button></p>
  if (!data) return <div className="space-y-3">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-5 w-2/3" />)}</div>
  const rows = data.pages.flat()
  if (!rows.length) return <p className="py-2 text-[13px] text-muted-foreground">{NOTHING[type] ?? 'Nothing yet.'}</p>
  return (
    <div className={cn('transition-opacity', isPlaceholderData && 'opacity-60')}>
      <ol className="-mx-2">
        {rows.map(a => {
          const Icon = ICON[a.type]
          const inside = (
            <>
              <Icon className={cn('mt-0.5 size-3.5 shrink-0', a.machine ? 'opacity-50' : { reply: 'text-success', bounce: 'text-destructive' }[a.type as string])} />
              <span className="min-w-0 flex-1"><span className={cn('block text-pretty', a.machine && 'opacity-70')}><Words a={a} solo={!!personId} /></span>{a.type !== 'note' && (a.url || a.detail) && <span className="block truncate text-xs" title={a.url ?? a.detail ?? undefined}>{a.url ?? a.detail}</span>}</span>
              <time className="shrink-0 text-xs tabular-nums" title={dateTime(a.at)}>{shortWhen(a.at)}</time>
            </>
          )
          const style = 'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground'
          return <li key={a.id}>{onOpen && a.contactId ? <button type="button" className={cn(style, 'outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring')} onClick={() => onOpen(a)}>{inside}</button> : <div className={style}>{inside}</div>}</li>
        })}
      </ol>
      {hasNextPage && <Button variant="ghost" size="sm" className="mt-1 text-muted-foreground" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>{isFetchingNextPage && <Spinner />}Show more</Button>}
    </div>
  )
}
