import { Bell, Settings } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { shortWhen } from '@/lib/format'
import { cn } from '@/lib/utils'
import { BLOCKED, useAllowed, useNews } from './alerts'
import { onPhone } from './push'

export function NotificationsMenu({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  const { data, error, markRead, go } = useNews(), { allowed, ask } = useAllowed()
  const rows = data ?? []
  const unread = rows.filter(n => !n.readAt).length
  const label = unread ? `Notifications, ${unread} new` : 'Notifications'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} title={label} className={cn('relative size-7', className)}>
          <Bell />
          {unread > 0 && <span className="absolute top-1 right-1 size-2 rounded-full bg-brand ring-2 ring-sidebar" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,calc(100vw-1rem))] p-0" collisionPadding={8}>
        <div className="flex h-10 items-center border-b pr-1.5 pl-3">
          <h2 className="font-medium">Notifications</h2>
          <div className="ml-auto flex items-center">
            {unread > 0 && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => markRead()}>Mark all read</Button>}
            <Button variant="ghost" size="icon-xs" aria-label="Notification settings" title="Notification settings" className="text-muted-foreground" asChild><Link to="/settings/notifications" onClick={() => setOpen(false)}><Settings /></Link></Button>
          </div>
        </div>
        {!rows.length ? <p className="px-6 py-8 text-center text-[13px] text-pretty text-muted-foreground">{error ? error.message : 'Nothing yet. New messages, missed calls and things that need your OK show up here.'}</p> : (
          <ul className="max-h-[min(26rem,60vh)] overflow-y-auto p-1">
            {rows.map(n => (
              <li key={n.id}>
                <button type="button" onClick={() => { if (n.link) setOpen(false); go(n) }} className="flex w-full gap-2.5 rounded-md px-2 py-2 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', !n.readAt && 'bg-brand')}>{!n.readAt && <span className="sr-only">New</span>}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2"><span className={cn('line-clamp-2 min-w-0 flex-1 text-pretty', !n.readAt && 'font-medium')}>{n.title}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{shortWhen(n.createdAt)}</span></span>
                    {n.body && <span className="line-clamp-2 text-[13px] text-muted-foreground">{n.body}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {allowed === 'default' && (
          <div className="flex items-center gap-3 border-t py-2 pr-2 pl-3 text-[13px] text-muted-foreground">
            <p className="flex-1 text-pretty">{onPhone() ? 'Also show them on this phone while the CRM is closed.' : 'Also show them on your computer while you are in another window.'}</p>
            <Button variant="outline" size="sm" onClick={ask}>Turn on</Button>
          </div>
        )}
        {allowed === 'denied' && <p className="border-t px-3 py-2 text-[13px] text-pretty text-muted-foreground">{BLOCKED}</p>}
      </PopoverContent>
    </Popover>
  )
}
