import { ListFilter } from 'lucide-react'
import { Fragment } from 'react'
import { choices, useAssignees, WHOSE } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { fullName, shortName } from '@/features/phone/numbers'
import type { useWhoseHere } from '@/features/records/assign'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSearchParams } from '@/hooks/use-search-params'
import { useConnections, useMailboxes, useMe, useTags } from '@/lib/queries'
import { cn } from '@/lib/utils'

export const FILTER_KEYS = ['follower', 'mention', 'direction', 'outbound', 'channel', 'call', 'tag', 'mailbox', 'number'] as const

type Option = { value: string; label: string; said?: string }
type Filter = { key: string; label: string; any?: string; options: Option[]; value: string; set: (value: string) => void; shown: boolean; disabled?: boolean; gone?: string }
const fixed = (options: Record<string, string>) => Object.entries(options).map(([value, label]) => ({ value, label }))

export function FilterMenu({ inbox }: { inbox: ReturnType<typeof useWhoseHere> }) {
  const phone = useIsMobile(), [params, setParams] = useSearchParams(), me = useMe(), { team, nameOf } = useAssignees(), { data: tags = [] } = useTags()
  const { data: connections } = useConnections(), numbers = connections?.phone.numbers ?? [], { data: mailboxes = [] } = useMailboxes(!!connections?.google.connected)
  const inTeam = !!me && !me.alone, limited = me?.sees !== 'all', others = limited ? [] : choices(team).slice(1)
  const whose = [...Object.entries(WHOSE).filter(([k]) => (k !== 'all' || !limited) && (k !== 'both' || inTeam)).map(([value, label]) => ({ value, label })), ...others.map(p => ({ value: p.id, label: p.name }))]
  const address = (key: (typeof FILTER_KEYS)[number]) => ({ key, value: params.get(key) ?? '', set: (value: string) => setParams(p => { if (value) p.set(key, value); else p.delete(key); return p }, { replace: true }) })
  const teammates = (said: (name: string) => string, mine: string) => [{ value: 'me', label: 'Me', said: mine }, ...others.map(p => ({ value: p.id, label: p.name, said: said(p.name) }))]
  const follower = address('follower'), mention = address('mention'), channel = address('channel'), tag = address('tag'), mailbox = address('mailbox'), number = address('number')
  const filters: Filter[] = [
    { key: 'assigned', label: 'Assigned', options: whose.some(o => o.value === inbox.value) ? whose : [...whose, { value: inbox.value, label: nameOf(inbox.value) }], value: inbox.value, set: v => inbox.setValue(v as typeof inbox.value), shown: !!me && me.sees !== 'own', disabled: !!(follower.value || mention.value) },
    { ...follower, label: 'Follower', any: 'Anyone', options: teammates(name => `${name} follows`, 'I follow'), shown: inTeam },
    { ...mention, label: 'Mention', any: 'Anyone', options: teammates(name => `Names ${name}`, 'Names me'), shown: inTeam },
    { ...address('direction'), label: 'Last message direction', any: 'Any direction', options: fixed({ in: 'Incoming', out: 'Outgoing' }), shown: true },
    { ...address('outbound'), label: 'Last outbound message type', any: 'Any type', options: fixed({ hand: 'Sent by hand', auto: 'Automated' }), shown: true },
    { ...channel, label: 'Last message channel', any: 'Every channel', options: fixed({ sms: 'Text', email: 'Email', call: 'Call', ...(channel.value === 'campaign' && { campaign: 'Email replies' }) }), shown: true },
    { ...address('call'), label: 'Last call status', any: 'Any status', options: fixed({ answered: 'Answered', missed: 'Missed', voicemail: 'Voicemail', no_answer: 'No answer', busy: 'Busy', failed: 'Failed' }), shown: true },
    { ...tag, label: 'Tag', any: 'Any tag', options: tags.map(t => ({ value: t.id, label: t.name })), shown: tags.length > 0, gone: 'One tag' },
    { ...mailbox, label: 'Mailbox', any: 'Every mailbox', options: mailboxes.map(m => ({ value: m.id, label: m.email })), shown: mailboxes.length > 1 || !!mailbox.value, gone: 'One mailbox' },
    { ...number, label: 'Number', any: 'Every number', options: numbers.map(n => ({ value: n.number, label: fullName(n) })), shown: numbers.length > 1 || !!number.value },
  ]
  const chosen = (f: Filter) => f.options.find(o => o.value === f.value)
  const said = (f: Filter) => (f.key === 'number' ? shortName(numbers.find(n => n.number === f.value) ?? { number: f.value, label: null }) : chosen(f)?.said ?? chosen(f)?.label ?? f.gone)
  const on = filters.filter(f => f.any && f.value), names = on.map(said).filter(Boolean).join(', ')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size={names ? 'sm' : 'icon-sm'} aria-label="Filter" title="Filter" className={cn('max-w-40', names && 'text-brand')}><ListFilter />{names && <span className="truncate">{names}</span>}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-1rem)]">
        {filters.filter(f => f.shown).map(f => (
          <Fragment key={f.key}>
            {(f.key === 'mailbox' || (f.key === 'number' && !filters.some(x => x.key === 'mailbox' && x.shown))) && <DropdownMenuSeparator />}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={f.disabled} className="data-disabled:opacity-50"><span className="grow whitespace-nowrap">{f.label}</span>{!f.disabled && f.value && <span className="min-w-0 truncate text-[13px] text-muted-foreground">{chosen(f)?.label ?? f.gone}</span>}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent collisionPadding={8} className={cn('max-h-72 overflow-y-auto', phone && 'w-56')} {...(phone && { sideOffset: -224, alignOffset: 36 })}>
                <DropdownMenuRadioGroup value={f.value} onValueChange={f.set}>
                  {f.any && <DropdownMenuRadioItem value="">{f.any}</DropdownMenuRadioItem>}
                  {f.options.map(o => <DropdownMenuRadioItem key={o.value} value={o.value}><span className="max-w-56 truncate">{o.label}</span></DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </Fragment>
        ))}
        {on.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setParams(p => { for (const key of FILTER_KEYS) p.delete(key); return p }, { replace: true })}>Clear filters</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
