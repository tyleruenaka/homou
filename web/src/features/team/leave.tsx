import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { clashText, firstName, itemsText, namedText } from '@shared/people'
import type { Give, Has, LeaveKind, Leaving, MemberView } from '@shared/team'
import { PeopleShare, PersonAvatar, PersonName, PersonPicker, sharesAddUp, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { theirs } from '@/features/workspaces/list'
import { workspaceName } from '@/features/workspaces/name'
import { api, type ApiError, showError } from '@/lib/api'
import { dayLabel, phoneText, plural } from '@/lib/format'
import { useMailboxes, useMe } from '@/lib/queries'
import { usePeopleInTeam } from './menu'
import { newLink, useWorkspacesOf, type Makes } from './person'

const UNDO_MS = 15_000, WAITS = 5 * 60_000
/** In the team again, with everything nobody changed since. Without their old password they need a link. */
export const bringBack = (p: MemberView, makes: Pick<Makes, 'onLink'>) => api.post<{ back: number; left: number; link: boolean }>(`/team/${p.id}/back`).then(r => {
  const first = firstName(p.name)
  toast(`${first} is back`, { description: [r.back ? (r.left ? `Everything went back, except for ${plural(r.left, 'thing')} somebody changed or finished since.` : `Everything ${first} had went back.`) : `What ${first} had stays with the others.`, r.link && `${first} needs a new link to sign in.`].filter(Boolean).join(' ') })
  if (r.link) void newLink({ ...p, status: 'invited' }, makes)
}, (err: ApiError) => { if (err.code !== 'cancelled') showError(err) })

/** Looks like text, and says that it can be changed. */
const QUIET = 'h-8 min-w-0 max-w-[60%] shrink-0 gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground data-[state=open]:bg-accent'
const Line = ({ children, side }: { children: ReactNode; side: ReactNode }) => <li className="flex min-h-10 items-center justify-between gap-3 py-1 pr-1 pl-3"><span className="min-w-0 py-1 text-pretty tabular-nums wrap-anywhere">{children}</span>{side}</li>
function Pick<V extends string>({ label, value, ways, onChange }: { label: string; value: V; ways: Record<V, string>; onChange: (value: V) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="sm" aria-label={`${label}: ${ways[value]}`} className={QUIET}><span className="truncate">{ways[value]}</span><ChevronDown className="size-3.5" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end"><DropdownMenuRadioGroup value={value} onValueChange={v => onChange(v as V)}>{(Object.keys(ways) as V[]).map(k => <DropdownMenuRadioItem key={k} value={k}>{ways[k]}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Takes somebody out of the team. Who gets their things is chosen already, so it is one click, and one line each for whoever wants it another way. */
export function LeaveWindow({ id, onClose, ...makes }: Pick<Makes, 'onLink'> & { id: string; onClose: () => void }) {
  const me = useMe()!, { callIt } = usePeople(), p = usePeopleInTeam()?.find(x => x.id === id), boxes = useMailboxes().data, { data: has } = useQuery({ queryKey: ['team', 'has', id], queryFn: () => api.get<Has>(`/team/${id}/has`), refetchOnMount: 'always' })
  const [to, setTo] = useState<Give>({ kind: 'nobody' }), [split, setSplit] = useState<Leaving['split']>({}), [mailbox, setMailbox] = useState<Leaving['mailbox']>('keep'), [messages, setMessages] = useState<Leaving['messages']>('send'), [busy, setBusy] = useState(false)
  const also = theirs(useWorkspacesOf(id)).filter(w => !w.here).map(w => workspaceName(w.name))
  if (!p) return null
  const first = firstName(p.name)
  const goes = (k: LeaveKind): Give => split?.[k] ?? (to.kind === 'nobody' && k === 'named' ? { kind: 'member', id: me.id } : to)
  const called = (g: Give, nobody = 'Unassigned', several = 'Shared out') => (g.kind === 'member' ? callIt(g.id) : g.kind === 'shared' ? several : nobody), whom = (g: Give, nobody: string) => (g.kind === 'member' ? (g.id === me.id ? 'you' : callIt(g.id)) : nobody)
  const shares = to.kind === 'shared' ? to.people : null, ready = !!has && (!shares || ((shares === 'everyone' || shares.length > 0) && sharesAddUp(shares)))
  const remove = async () => {
    setBusy(true)
    const kinds: LeaveKind[] = ['contacts', 'companies', 'opportunities', 'tasks', 'appointments', 'numbers', 'named'], how: Leaving = { to, split: Object.fromEntries(kinds.filter(k => goes(k) !== to).map(k => [k, goes(k)])), mailbox, messages }
    try {
      const { clashes } = await api.post<{ clashes: number }>(`/team/${id}/leave`, how), host = goes('appointments')
      onClose()
      const now = to.kind === 'member' ? `What ${first} had is ${to.id === me.id ? 'yours' : `${callIt(to.id)}'s`} now.` : to.kind === 'shared' ? `What ${first} had is shared out.` : `What ${first} had is unassigned.`
      toast(`${first} is out of your team`, { duration: UNDO_MS, ...(any && { description: [now, clashes > 0 && `${clashText(clashes, host.kind !== 'member' ? 'somebody has' : host.id === me.id ? 'you have' : `${callIt(host.id)} has`)}.`].filter(Boolean).join(' ') }), action: { label: 'Undo', onClick: () => void bringBack(p, makes) } })
    } catch (err) { if ((err as ApiError).code !== 'cancelled') showError(err) }
    setBusy(false)
  }
  const who = (label: string, kinds: LeaveKind[], nobody = 'Unassigned', several?: string) => {
    const g = goes(kinds[0])
    return <PersonPicker align="end" without={id} value={g.kind === 'member' ? g.id : g.kind === 'nobody' ? null : undefined} nobody={nobody} onChange={x => setSplit(s => ({ ...s, ...Object.fromEntries(kinds.map(k => [k, x ? { kind: 'member', id: x } : { kind: 'nobody' }])) }))}><Button type="button" variant="ghost" size="sm" aria-label={`${label}: ${called(g, nobody, several)}`} className={QUIET}><span className="truncate">{called(g, nobody, several)}</span><ChevronDown className="size-3.5" /></Button></PersonPicker>
  }
  const own = boxes?.filter(b => p.mailboxes.includes(b.id)) ?? [], uses = own.reduce((n, b) => n + b.automations, 0), mails = own.map(b => b.email).join(', ') || plural(p.mailboxes.length, 'mailbox', 'mailboxes'), rings = has ? has.numbers - p.numbers.length : 0
  const lines = has && [
    has.contacts + has.companies > 0 && <Line key="contacts" side={who('Contacts', ['contacts', 'companies'])}>{itemsText({ contacts: has.contacts, companies: has.companies })}</Line>,
    has.opportunities + has.tasks > 0 && <Line key="work" side={who('Opportunities and tasks', ['opportunities', 'tasks'])}>{[has.opportunities && plural(has.opportunities, 'open opportunity', 'open opportunities'), has.tasks && plural(has.tasks, 'task')].filter(Boolean).join(', ')}</Line>,
    has.appointments > 0 && <Line key="meetings" side={who('Meetings', ['appointments'])}>{plural(has.appointments, 'upcoming meeting')}</Line>,
    has.messages > 0 && <Line key="messages" side={<Pick label="Planned messages" value={messages} onChange={setMessages} ways={{ send: goes('contacts').kind === 'member' ? `Go out from ${whom(goes('contacts'), '')}` : 'Go out', stop: 'Not sent' }} />}>{plural(has.messages, 'planned message')}</Line>,
    has.numbers > 0 && <Line key="numbers" side={who('Phone numbers', ['numbers'], "Everybody's", "Everybody's")}>{p.numbers.length ? p.numbers.map(phoneText).join(', ') : `Calls to ${plural(rings, 'number')}`}</Line>,
    p.mailboxes.length > 0 && <Line key="mailbox" side={<Pick label="Mailbox" value={mailbox} onChange={setMailbox} ways={{ keep: `Kept for ${whom(goes('contacts'), 'the team')}`, disconnect: 'Disconnected' }} />}>{mails}</Line>,
    !!namedText(has) && <Line key="named" side={who('Automations, agents and appointment types', ['named'])}>{namedText(has)}</Line>,
  ].filter(Boolean) as ReactNode[], any = !!lines?.length
  const notes = has && [has.appointments > 0 && boxes?.length && 'Guests get a new invitation from Google.', p.mailboxes.length > 0 && mailbox === 'keep' && `${first} can still open ${p.mailboxes.length === 1 ? mails : 'these mailboxes'} until you change the password at Google.`, mailbox === 'disconnect' && uses > 0 && `${uses === 1 ? 'An automation sends' : `${uses} automations send`} from ${p.mailboxes.length === 1 ? 'it' : 'them'} and ${uses === 1 ? 'waits' : 'wait'} until you choose another mailbox.`, also.length > 0 && `${first} stays in ${new Intl.ListFormat('en-GB').format(also)}.`, `You can bring ${first} back for 30 days.`].filter(Boolean).join(' ')
  return (
    <Dialog open onOpenChange={o => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready && !busy) { e.preventDefault(); void remove() } }}>
        <DialogHeader><DialogTitle>Remove {first}?</DialogTitle><DialogDescription className="text-pretty">{first} is signed out at once. What {first} wrote, won and finished stays in {first}'s name.</DialogDescription></DialogHeader>
        {!has ? <Skeleton className="h-40" /> : any && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium">Give {first}'s things to</span>
              <PersonPicker align="end" without={id} value={to.kind === 'member' ? to.id : to.kind === 'nobody' ? null : undefined} onShare={() => { setTo({ kind: 'shared', people: [], skipAway: false }); setSplit({}) }} onChange={who => { setTo(who ? { kind: 'member', id: who } : { kind: 'nobody' }); setSplit({}) }}>
                <Button type="button" variant="outline" aria-label={`Give ${first}'s things to: ${called(to, 'Nobody', 'Several')}`} className="max-w-[60%] font-normal">{to.kind === 'member' ? <PersonName id={to.id} full /> : to.kind === 'nobody' ? <><PersonAvatar id={null} />Nobody</> : 'Several, shared out'}<ChevronDown className="opacity-50" /></Button>
              </PersonPicker>
            </div>
            {shares && <PeopleShare without={id} value={shares} total={has.contacts} onChange={people => setTo({ kind: 'shared', people, skipAway: false })} />}
            <ul className="divide-y rounded-lg border">{lines}</ul>
          </div>
        )}
        {notes && <p className="text-[13px] text-pretty text-muted-foreground">{notes}</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="destructive" disabled={!ready || busy} onClick={() => void remove()}>{busy && <Spinner />}Remove {first}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Somebody who left, in the list at the end of the Team page. */
export function LeftRow({ p, ...makes }: Pick<Makes, 'onLink'> & { p: MemberView }) {
  const [busy, setBusy] = useState(false), waits = p.status === 'leaving' && !!p.leftAt && Date.now() - p.leftAt > WAITS
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <PersonAvatar id={p.id} className="size-8" />
      <span className="min-w-0 flex-1"><span className="block truncate">{p.name}</span><span className="block truncate text-[13px] text-muted-foreground">{waits ? 'Waiting for Google to move the meetings' : p.leftAt ? `Left ${dayLabel(p.leftAt).replace(/^(To|Ye)/, s => s.toLowerCase())}` : 'Left'}</span></span>
      <Button variant="outline" size="xs" disabled={busy} onClick={() => { setBusy(true); void bringBack(p, makes).finally(() => setBusy(false)) }}>Bring back</Button>
    </li>
  )
}
