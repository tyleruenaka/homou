import { isSameDay } from 'date-fns'
import { ArrowDown, MessagesSquare } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import type { ActivityView, ContactView, ConversationView, MessageView } from '@shared/types'
import { RIGHTS } from '@shared/team'
import { isConfirmation } from '@shared/widget'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useMay } from '@/features/records/assign'
import { dateTime, dayLabel, plural, timeLabel } from '@/lib/format'
import { useContact } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { usePatchConversation } from './actions'
import { Composer } from './composer'
import { canUndo, comments, isEmail, threadOf, useActivities, useAttach, useContactConversation, useThread } from './data'
import { getDraft, patchDraft } from './drafts'
import { MessageItem } from './message-item'
import { StrangerBar } from './stranger-bar'

type Item = { key: string; at: number } & ({ message: MessageView; emails?: MessageView[]; first: boolean; last: boolean } | { markers: ActivityView[] })
const GROUP_MS = 5 * 60_000
/** Messages already show themselves, so their log entries are left out. */
const isMarker = (a: ActivityView) => !/^(sms|email|comment)_|^(call|(contact|company|opportunity)_updated)$/.test(a.type) && !(a.type === 'website_message' && a.meta.messageId)
/** On the same one of your phone numbers, as far as that is known yet. */
const sameLine = (a: MessageView, b: MessageView) => { const [x, y] = [a, b].map(m => (m.direction === 'out' ? m.fromAddress : m.toAddress)); return !x || !y || x === y }
const together = (a: MessageView | undefined, b: MessageView | undefined) => !!a && !!b && a.channel === b.channel && (a.channel === 'sms' || a.channel === 'comment') && a.direction === b.direction && a.source === b.source && a.memberId === b.memberId && a.sentBy?.name === b.sentBy?.name && isConfirmation(a.id) === isConfirmation(b.id) && a.simulated === b.simulated && (a.provider === 'widget') === (b.provider === 'widget') && sameLine(a, b) && a.status !== 'failed' && b.createdAt - a.createdAt < GROUP_MS && isSameDay(a.createdAt, b.createdAt)

function toItems(messages: MessageView[], activities: ActivityView[], complete: boolean): Item[] {
  const from = complete ? 0 : messages[0]?.createdAt ?? 0
  const threads = Map.groupBy(messages.filter(isEmail), threadOf), shown = messages.filter(m => !isEmail(m) || threads.get(threadOf(m))!.at(-1) === m)
  const all = [...shown.map(message => ({ at: message.createdAt, message, marker: null })), ...activities.filter(a => isMarker(a) && a.createdAt >= from).map(marker => ({ at: marker.createdAt, message: null, marker }))].sort((a, b) => a.at - b.at)
  const items: Item[] = []
  all.forEach((row, i) => {
    if (row.message) return items.push({ key: threadOf(row.message), at: row.at, message: row.message, emails: threads.get(threadOf(row.message)), first: !together(all[i - 1]?.message ?? undefined, row.message), last: !together(row.message, all[i + 1]?.message ?? undefined) })
    const before = items.at(-1)
    if (before && 'markers' in before && isSameDay(before.at, row.at)) before.markers.push(row.marker)
    else items.push({ key: row.marker.id, at: row.at, markers: [row.marker] })
  })
  return items
}

function Markers({ list, onToggle }: { list: ActivityView[]; onToggle: () => void }) {
  const [open, setOpen] = useState(false)
  const shown = open || list.length <= 2 ? list : list.slice(-1)
  return (
    <div className="flex flex-col items-center gap-0.5 text-center text-xs text-muted-foreground">
      {shown.length < list.length && <button type="button" className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => { onToggle(); setOpen(true) }}>{plural(list.length - shown.length, 'earlier update')}</button>}
      {shown.map(a => <span key={a.id} title={`${a.title}, ${dateTime(a.createdAt)}`} className="flex max-w-full gap-1"><span className="truncate">{a.title}</span><span className="shrink-0 tabular-nums">· {timeLabel(a.createdAt)}</span></span>)}
    </div>
  )
}

function Timeline({ contact }: { contact: ContactView }) {
  const { data: all, isPending, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useThread(contact.id), data = comments.useRows(all)
  const { data: activities } = useActivities(contact.id)
  const messages = useMemo(() => (data ?? []).filter(m => m.status !== 'scheduled' || canUndo(m)), [data])
  const items = useMemo(() => toItems(messages, activities ?? [], !hasNextPage), [messages, activities, hasNextPage])

  const loaded = !!data
  const scroller = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null), top = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const height = useRef(0), view = useRef(0)
  const opened = useRef<{ card: HTMLElement; at: number }>(null)
  const [below, setBelow] = useState(false)
  const oldest = messages[0]?.id, newest = messages.at(-1)
  const toBottom = () => { const el = scroller.current; if (el) { stick.current = true; el.scrollTop = el.scrollHeight; setBelow(false) } }

  // Older messages are added above, so move down by exactly what was added.
  const seen = useRef(oldest)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (stick.current) el.scrollTop = el.scrollHeight
    else if (seen.current !== oldest) el.scrollTop += el.scrollHeight - height.current
    seen.current = oldest
    height.current = el.scrollHeight
    view.current = el.clientHeight
  }, [items, oldest])
  // Keeps the newest message in view while pictures load or the composer grows.
  useEffect(() => {
    if (!loaded) return
    const el = scroller.current!
    const observer = new ResizeObserver(() => {
      // An email that was just opened is brought into view as far as it fits, with its top still showing.
      if (opened.current && Date.now() - opened.current.at < 1000) {
        const card = opened.current.card.getBoundingClientRect(), view = el.getBoundingClientRect()
        const hidden = Math.min(card.bottom + 32 - view.bottom, card.top - 12 - view.top)
        if (hidden > 0) el.scrollTop += hidden
      } else if (stick.current) el.scrollTop = el.scrollHeight
      height.current = el.scrollHeight
      view.current = el.clientHeight
    })
    observer.observe(el)
    observer.observe(content.current!)
    return () => observer.disconnect()
  }, [loaded])
  const newestId = newest?.id
  const last = useRef(newestId)
  useEffect(() => {
    if (last.current && newestId && last.current !== newestId) { if (newest?.direction === 'out' && newest.source === 'me') toBottom(); else if (!stick.current) setBelow(true) }
    last.current = newestId
  }, [newestId, newest])
  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return
    const observer = new IntersectionObserver(([e]) => { if (e.isIntersecting) void fetchNextPage() }, { root: scroller.current, rootMargin: '600px 0px 0px' })
    observer.observe(top.current!)
    return () => observer.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  if (isPending) return <div className="flex flex-1 flex-col justify-end gap-4 p-4">{['w-3/5', 'ml-auto w-2/5', 'w-1/2', 'ml-auto w-3/5'].map((w, i) => <Skeleton key={i} className={cn('h-14 max-w-[38rem] rounded-2xl', w)} />)}</div>
  if (error && !loaded) return <EmptyState className="flex-1" icon={MessagesSquare} title="Messages did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  const hold = (card?: HTMLElement) => { stick.current = false; opened.current = card ? { card, at: Date.now() } : null }
  return (
    <div className="relative min-h-0 flex-1">
      {/* When something just changed size, the observer above is about to move the list. Only a scroll at the same size is the person's own. */}
      <div ref={scroller} tabIndex={0} role="log" aria-label={`Messages with ${contact.name}`} className="h-full overflow-y-auto outline-none [overflow-anchor:none]" onScroll={e => { const el = e.currentTarget; if (el.scrollHeight !== height.current || el.clientHeight !== view.current) return; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; if (stick.current) setBelow(false) }}>
        <div ref={content} className="flex min-h-full flex-col justify-end p-4">
          <div ref={top} className="relative">{isFetchingNextPage && <Spinner className="absolute inset-x-0 -top-2 mx-auto text-muted-foreground" />}</div>
          {items.map((item, i) => {
            const newDay = i === 0 || !isSameDay(items[i - 1].at, item.at)
            return (
              <div key={item.key} className={cn(i > 0 && ('message' in item && !item.first ? 'pt-1' : 'pt-4'))}>
                {newDay && <div className="flex items-center gap-3 pt-1 pb-4 text-xs font-medium text-muted-foreground"><span className="h-px flex-1 bg-border" />{dayLabel(item.at)}<span className="h-px flex-1 bg-border" /></div>}
                {'message' in item ? <MessageItem message={item.message} emails={item.emails} contact={contact} first={item.first} last={item.last} onToggle={hold} /> : <Markers list={item.markers} onToggle={() => hold()} />}
              </div>
            )
          })}
          {!messages.length && <p className="py-6 text-center text-muted-foreground">No messages with {contact.firstName || contact.name} yet.</p>}
        </div>
      </div>
      {below && <Button size="sm" variant="outline" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-popover shadow-sm dark:bg-popover dark:hover:bg-accent" onClick={toBottom}><ArrowDown />New message</Button>}
    </div>
  )
}

function useMarkRead(conversation: ConversationView | undefined) {
  const unread = !!conversation?.unread, patch = usePatchConversation()
  useEffect(() => {
    if (!conversation || !unread) return
    const read = () => { if (document.hasFocus()) { window.removeEventListener('focus', read); patch({ id: conversation.id, patch: { unread: 0 } }) } }
    window.addEventListener('focus', read)
    read()
    return () => window.removeEventListener('focus', read)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // STOP and automatic answers wait for nothing, so they only show in the second one.
  }, [conversation?.id, conversation?.lastInboundAt, conversation?.lastMessageAt])
}

/** Everything said with one person, oldest to newest, with the box to answer. `onGone`: what to show once they turned out to be no contact. */
export function Thread({ contactId, className, onGone }: { contactId: string; className?: string; onGone?: () => void }) {
  const navigate = useNavigate(), may = useMay()
  const { data: contact } = useContact(contactId)
  const { data: conversation, error, refetch } = useContactConversation(contactId)
  const { data: messages } = useThread(contactId)
  const attach = useAttach(contactId)
  const [dropping, setDropping] = useState(false)
  useMarkRead(conversation)
  if (error) return <EmptyState className={className} icon={MessagesSquare} title="This conversation did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  return (
    <div
      className={cn('relative flex h-full min-h-0 flex-col', className)}
      onDragOver={e => { if (hasFiles(e)) { e.preventDefault(); setDropping(true) } }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false) }}
      onDrop={e => { if (hasFiles(e)) { e.preventDefault(); setDropping(false); if (getDraft(contactId).channel === 'comment') patchDraft(contactId, { channel: undefined }); attach.mutate([...e.dataTransfer.files]) } }}
    >
      {contact && conversation?.stranger && may('write') && <StrangerBar key={`new-${contactId}-${contact.name}`} conversation={conversation} onGone={onGone ?? (() => void navigate('/conversations'))} />}
      {contact ? <Timeline key={contactId} contact={contact} /> : <div className="flex-1" />}
      {contact && conversation && !may('write') && <p className="border-t px-4 py-3 text-center text-[13px] text-pretty text-muted-foreground">You can read everything here. To answer, you need the right "{RIGHTS.write}". Ask an admin.</p>}
      {contact && conversation && may('write') && <Composer key={`composer-${contactId}`} contact={contact} conversation={conversation} messages={messages ?? []} />}
      {dropping && <div className="pointer-events-none absolute inset-2 z-10 grid place-items-center rounded-xl border-2 border-dashed border-brand bg-background/90 font-medium">Drop to attach</div>}
    </div>
  )
}
