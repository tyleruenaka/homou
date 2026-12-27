import { Archive, ArchiveRestore, ChevronDown, CircleCheck, Clock, Lock, Mail, MailOpen, MessageSquare, MessagesSquare, Phone, Search, Star, UserRoundPlus, X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { Whose } from '@shared/team'
import type { ConversationView } from '@shared/types'
import { ContactAvatar } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuShortcut, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { dateTime, shortWhen, waited } from '@/lib/format'
import { AssignPicker } from '@/features/records/assign'
import { InterestBadge } from '@/features/workflows/parts'
import { plural } from '@/lib/format'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { VIEWS, type ConversationPatch, type View } from './actions'
import { plainText } from './data'
import { hasContent, useDrafts, type Draft } from './drafts'

const CHANNEL = { sms: { icon: MessageSquare, label: 'Text' }, email: { icon: Mail, label: 'Email' }, call: { icon: Phone, label: 'Call' }, comment: { icon: Lock, label: 'Comment' } } as const
const draftText = (d: Draft | undefined) => (!hasContent(d) || d!.editing ? null : d!.text || plainText(d!.html) || d!.files[0]?.name || '')
const isSnoozed = (c: ConversationView) => !!c.snoozedUntil && c.snoozedUntil > Date.now()

/** As wide as when it is the chosen one, so the tabs next to it stay where they are. */
const STEADY = 'after:invisible after:block after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)]'
export function ViewSwitch({ view, counts, onChange }: { view: View; counts: Partial<Record<View, number>>; onChange: (view: View) => void }) {
  const main = VIEWS.slice(0, 3), rest = VIEWS.slice(3)
  const other = rest.find(v => v.value === view)
  const tab = (on: boolean) => cn('flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50', on && 'bg-accent font-medium text-foreground')
  return (
    <nav aria-label="Which conversations" className="@container flex items-center gap-0.5">
      {main.map(v => <button key={v.value} type="button" aria-current={view === v.value || undefined} className={cn(tab(view === v.value), v.value === 'needs_reply' && 'min-w-0 shrink')} onClick={() => onChange(v.value)}><span data-label={v.label} className={cn('truncate', STEADY)}>{v.label}</span>{!!counts[v.value] && <span className={cn('font-normal text-muted-foreground tabular-nums', v.value === 'open' && counts.open! > 99 && '@max-[20rem]:hidden')}>{counts[v.value]}</span>}</button>)}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" className={cn(tab(!!other), 'ml-auto')}>{other?.label ?? 'More'}<ChevronDown className="size-3" /></button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuRadioGroup value={view} onValueChange={v => onChange(v as View)}>{rest.map(v => <DropdownMenuRadioItem key={v.value} value={v.value}>{v.label}<DropdownMenuShortcut className="tracking-normal tabular-nums">{counts[v.value] || ''}</DropdownMenuShortcut></DropdownMenuRadioItem>)}</DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  )
}

function Row({ c, active, draft, picked, picking, onPick, onOpen, onPatch, onDone }: { c: ConversationView; active: boolean; draft: string | null; picked: boolean; picking: boolean; onPick: () => void; onOpen: () => void; onPatch: (patch: ConversationPatch) => void; onDone: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block: 'nearest' }) }, [active])
  const channel = CHANNEL[(c.lastChannel ?? 'sms') as keyof typeof CHANNEL]
  const unread = c.unread > 0, closed = c.status === 'closed'
  const { me, callIt } = usePeople(), said = !me ? 'You: ' : c.lastMemberId ? `${callIt(c.lastMemberId)}: ` : ''
  const row = (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button ref={ref} type="button" data-thread aria-current={active || undefined} onClick={picking ? onPick : onOpen} className={cn('flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset', active && 'bg-accent hover:bg-accent')}>
          <span className={cn('relative mt-0.5 pointer-fine:group-hover/row:invisible group-has-[[role=checkbox]:focus-visible]/row:invisible', picking && 'invisible')}>
            <ContactAvatar name={c.contact.name} className="size-9" />
            <span className="absolute -right-1 -bottom-1 grid size-4.5 place-items-center rounded-full border bg-background text-muted-foreground" title={channel.label}><channel.icon className="size-2.5" /><span className="sr-only">{channel.label}</span></span>
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className={cn('min-w-0 flex-1 truncate', unread ? 'font-semibold' : 'font-medium')}>{c.contact.name}</span>
              {c.starred && <Star className="size-3 shrink-0 self-center fill-warning text-warning" aria-label="Starred" />}
              {isSnoozed(c) ? <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums" title={`Snoozed until ${dateTime(c.snoozedUntil!)}`}><Clock className="size-3" />{shortWhen(c.snoozedUntil!)}</span> : c.waitingSince ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums" title={`Waiting since ${dateTime(c.waitingSince).replace(/^To/, 'to')}`}>{waited(c.waitingSince)}</span> : <span className={cn('shrink-0 text-xs tabular-nums', unread ? 'font-medium text-brand' : 'text-muted-foreground')}>{c.lastMessageAt && shortWhen(c.lastMessageAt)}</span>}
            </span>
            <span className="mt-0.5 flex items-center gap-2 text-[13px]">
              <span className={cn('min-w-0 flex-1 truncate', unread ? 'text-foreground' : 'text-muted-foreground')}>
                {draft != null ? <><span className="text-brand">Draft: </span>{draft}</> : <>{c.lastFailed && <span className="text-destructive">Not sent · </span>}{c.lastDirection === 'out' && c.lastChannel !== 'call' && said}{c.lastPreview}</>}
              </span>
              {c.campaign?.interest && <InterestBadge interest={c.campaign.interest} className="shrink-0 bg-background text-foreground" />}
              {unread && <span className="size-2 shrink-0 rounded-full bg-brand" aria-label="Unread" />}
            </span>
          </span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={onPick}><CircleCheck />{picked ? 'Take off the selection' : 'Select'}</ContextMenuItem>
        <ContextMenuItem onSelect={() => onPatch({ unread: unread ? 0 : 1 })}>{unread ? <MailOpen /> : <Mail />}{unread ? 'Mark as read' : 'Mark as unread'}</ContextMenuItem>
        <ContextMenuItem onSelect={() => onPatch({ starred: !c.starred })}><Star />{c.starred ? 'Remove star' : 'Star'}</ContextMenuItem>
        {isSnoozed(c) && <ContextMenuItem onSelect={() => onPatch({ snoozedUntil: null })}><Clock />Stop snoozing</ContextMenuItem>}
        <ContextMenuItem onSelect={() => (closed ? onPatch({ status: 'open' }) : onDone())}>{closed ? <ArchiveRestore /> : <Archive />}{closed ? 'Reopen' : 'Close'}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
  // The picture becomes a tick on pointing. On a phone a long press has it.
  return <div className="group/row relative">{row}<Checkbox checked={picked} aria-label={`Select ${c.contact.name}`} onCheckedChange={onPick} className={cn('absolute top-5 left-5.5 size-4.5 bg-background opacity-0 focus-visible:opacity-100 pointer-fine:group-hover/row:opacity-100', picking && 'opacity-100')} /></div>
}
/** Whose the last words were. Only in the list, and only in a team. */

/** What can be done with several at once. */
export function PickedBar({ ids, onAssigned, onRead, onClose, onClear }: { ids: string[]; onAssigned: () => void; onRead: () => void; onClose: () => void; onClear: () => void }) {
  const me = useMe()
  return (
    <div role="toolbar" aria-label="The selected conversations" className="flex h-11 shrink-0 items-center gap-0.5 border-b bg-accent/50 pr-2 pl-3">
      <span className="mr-auto truncate text-[13px] tabular-nums" aria-live="polite">{plural(ids.length, 'selected', 'selected')}</span>
      {me?.rights.give && <AssignPicker things={{ what: 'conversations', ids }} align="end" onDone={onAssigned}><Button size="sm" variant="ghost" className="px-2"><UserRoundPlus />Assign</Button></AssignPicker>}
      <Button size="icon-sm" variant="ghost" aria-label="Mark as read" title="Mark as read" onClick={onRead}><MailOpen /></Button>
      <Button size="icon-sm" variant="ghost" aria-label="Close them" title="Close" onClick={onClose}><Archive /></Button>
      <Button size="icon-sm" variant="ghost" aria-label="Clear the selection" title="Clear the selection" onClick={onClear}><X /></Button>
    </div>
  )
}

type Props = {
  rows: ConversationView[] | undefined
  error: Error | null
  onRetry: () => void
  view: View
  filtered: boolean
  activeId: string | undefined
  more: boolean
  onMore?: () => void
  onOpen: (id: string) => void
  onPatch: (id: string, patch: ConversationPatch) => void
  onDone: (c: ConversationView) => void
  onClearFilters: () => void
  onSearchAll: () => void
  onNew: () => void
  /** Whose they are, and the way to everyone's. */
  whose: Whose
  onEveryones?: () => void
  picked: string[]
  onPick: (id: string) => void
  /** As long as no email has come in: whose would. */
  note?: ReactNode
}
const Grey = () => <div className="flex gap-3 px-2.5 py-2.5"><Skeleton className="size-9 rounded-full" /><div className="flex-1 space-y-2 py-0.5"><Skeleton className="h-3.5 w-2/5" /><Skeleton className="h-3 w-4/5" /></div></div>
const NONE_OF: Record<string, string> = { me: 'Nothing assigned to you', both: 'Nothing of yours, and nothing unassigned', none: 'Nothing unassigned' }
export function ConversationList({ rows, error, onRetry, view, filtered, activeId, more, onMore, onOpen, onPatch, onDone, onClearFilters, onSearchAll, onNew, whose, onEveryones, picked, onPick, note }: Props) {
  const drafts = useDrafts(), { by, callIt } = usePeople(), near = useRef<HTMLDivElement>(null), next = useRef(onMore), ready = more && !!onMore
  next.current = onMore
  useEffect(() => {
    if (!ready || !near.current) return
    const watch = new IntersectionObserver(([e]) => { if (e.isIntersecting) next.current?.() })
    watch.observe(near.current)
    return () => watch.disconnect()
  }, [ready, rows?.length])
  if (error && !rows) return <EmptyState icon={MessagesSquare} title="Conversations did not load" description={error.message}><Button variant="outline" size="sm" onClick={onRetry}>Try again</Button></EmptyState>
  if (!rows) return <div className="space-y-1 p-1.5">{Array.from({ length: 8 }, (_, i) => <Grey key={i} />)}</div>
  const about = VIEWS.find(v => v.value === view)!, said = note && ['open', 'unread', 'all'].includes(view) && <span className="mt-2 block">{note}</span>
  if (!rows.length) return filtered
    ? <EmptyState icon={Search} title="Nothing matches" description={view === 'all' ? undefined : `Only looked in ${about.label}.`}><div className="flex flex-wrap justify-center gap-2">{view !== 'all' && <Button variant="outline" size="sm" onClick={onSearchAll}>Look in all</Button>}<Button variant="ghost" size="sm" onClick={onClearFilters}><X />Clear</Button></div></EmptyState>
    : onEveryones && (view === 'open' || view === 'all') ? <EmptyState icon={MessagesSquare} title={NONE_OF[whose] ?? (by(whose) ? `Nothing of ${callIt(whose)}'s` : about.empty)} description={whose === 'none' || said ? <>{whose === 'none' && 'Every conversation here belongs to somebody.'}{said}</> : undefined}><Button variant="outline" size="sm" onClick={onEveryones}>Show everyone's</Button></EmptyState>
    : <EmptyState icon={MessagesSquare} title={about.empty} description={<>{about.hint}{said}</>}>{(view === 'open' || view === 'all') && <Button variant="outline" size="sm" onClick={onNew}>New message</Button>}</EmptyState>
  return (
    <div className="space-y-px p-1.5">
      {rows.map(c => <Row key={c.id} c={c} active={c.id === activeId} draft={draftText(drafts[c.contactId])} picked={picked.includes(c.id)} picking={!!picked.length} onPick={() => onPick(c.id)} onOpen={() => onOpen(c.id)} onPatch={patch => onPatch(c.id, patch)} onDone={() => onDone(c)} />)}
      {more && <div aria-hidden className="relative"><div ref={near} className="pointer-events-none absolute bottom-0 h-[1000px] w-px" /><Grey /></div>}
    </div>
  )
}
