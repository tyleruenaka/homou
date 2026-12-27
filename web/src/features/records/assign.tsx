import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { Plus, UserRoundPlus, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { FIRST_ID, type Give, type Right, type Shares, type Whose } from '@shared/team'
import { EmptyState } from '@/components/app/page'
import { PeopleSelect, PeopleShare, PersonAvatar, PersonName, PersonPicker, sharesAddUp, useAssignees, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DetailRow } from '@/features/contacts/detail-fields'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useMe, useWhose } from '@/lib/queries'
import { cn } from '@/lib/utils'

export type What = 'contacts' | 'companies' | 'opportunities' | 'tasks' | 'appointments' | 'conversations'
export const WORDS: Record<What, [string, string]> = { contacts: ['contact', 'contacts'], companies: ['company', 'companies'], opportunities: ['opportunity', 'opportunities'], tasks: ['task', 'tasks'], appointments: ['appointment', 'appointments'], conversations: ['conversation', 'conversations'] }
/** `name`: what to call it when it is only one. `about`: the contact a deal, a task or an appointment is with. */
export type Things = { what: What; ids: string[]; name?: string; about?: string | null }
type Assigned = { given: Record<string, number>; undoId: string | null; opened: Record<string, number>; gone: boolean }
type More = { also?: boolean; automations?: boolean; onlyFree?: boolean }

const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0])
/** Gives something away, says so, and offers Undo. True when it worked. */
export function useGive() {
  const { callIt } = useAssignees()
  return async ({ what, ids, name, about }: Things, to: Give, more: More = {}): Promise<boolean> => {
    const [one, many] = WORDS[what], it = ids.length === 1 ? name || `The ${one}` : `${ids.length.toLocaleString()} ${many}`, is = ids.length === 1 ? 'is' : 'are'
    try {
      const done = await api.post<Assigned>('/assign', { what, ids, to, ...more })
      const said = to.kind === 'member' ? `${it} ${is} ${callIt(to.id) === 'You' ? 'yours' : `${callIt(to.id)}'s`} now` : to.kind === 'nobody' ? `${it} ${is} unassigned now` : `${it} shared out: ${list(Object.entries(done.given).map(([id, n]) => `${callIt(id)} ${n.toLocaleString()}`))}`
      const opened = Object.keys(done.opened), notes = [
        opened.length > 0 && `${list(opened.map(callIt))} now ${opened.length === 1 ? 'sees' : 'see'} everything about ${about ?? (opened.length > 1 ? 'the contacts that come with it' : plural(done.opened[opened[0]], 'contact'))}.`,
        done.gone && (ids.length === 1 ? `You do not see ${name || 'it'} any more.` : 'You do not see all of them any more.'),
      ].filter(Boolean).join(' ')
      const undo = () => void api.post<{ back: number; left: number }>(`/assign/${done.undoId}/undo`).then(r => { if (r.left) toast(`${plural(r.back, one, many)} taken back. ${r.left === 1 ? 'One was' : `${r.left.toLocaleString()} were`} changed or finished since, and ${r.left === 1 ? 'stays' : 'stay'}.`) }, showError)
      toast(said, { ...(notes && { description: notes }), ...(done.undoId && { action: { label: 'Undo', onClick: undo } }) })
      return true
    } catch (err) { showError(err); return false }
  }
}

// ---- The key A ----

let asked: string | null = null
const listeners = new Set<() => void>()
/** Opens the picker with this name, such as `row:<id>` in a list, `sheet:<id>` in the side sheet or `ticked` in the bar at the bottom. */
export function openAssign(name: string | null) { asked = name; for (const l of listeners) l() }
const useAsked = (name: string | undefined) => useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, () => !!name && asked === name)
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
/** Not while something is typed, and not while a menu or a window lies on top. The side sheet is where it is meant for. */
const busy = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.defaultPrevented || typing(e.target) || [...document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')].some(el => !el.matches('[data-slot=sheet-content]'))
/** A opens the picker for what is open or has the focus. `name` says which that is, or null. */
export function useAssignKey(name: () => string | null) {
  const latest = useRef(name)
  latest.current = name
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key !== 'a' || busy(e)) return; const which = latest.current(); if (which) { e.preventDefault(); openAssign(which) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

// ---- Picking ----

const Tick = ({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }) => <label className="flex cursor-pointer items-center gap-2 text-[13px]"><Checkbox checked={on} onCheckedChange={v => onChange(v === true)} />{children}</label>
/** What goes along with it, on for everybody unless they say no. The second one is only there while an automation listens for it. */
function useMore({ what, ids }: Things, open: boolean) {
  const people = what === 'contacts' || what === 'conversations', [also, setAlso] = useState(true), [automations, setAutomations] = useState(false)
  const { data } = useQuery({ queryKey: ['workflows', 'hear-of-assigning'], queryFn: () => api.post<{ automations: { id: string; name: string }[] }>('/assign/check', { what, ids: ids.slice(0, 1), to: { kind: 'nobody' } }), enabled: open && people })
  const heard = people && !!data?.automations.length
  return {
    more: { ...(people && { also }), ...(heard && automations && { automations }) } as More,
    ticks: people && <div className="space-y-2.5"><Tick on={also} onChange={setAlso}>Also {ids.length === 1 ? 'the' : 'their'} opportunities and tasks</Tick>{heard && <Tick on={automations} onChange={setAutomations}>Start automations for {ids.length === 1 ? 'them' : `these ${ids.length.toLocaleString()}`}</Tick>}</div>,
  }
}
/** The list of teammates for one or many things. A click on a name saves for all of them. `name` lets the key A open it. */
export function AssignPicker({ things, value, name, onDone, children, align, side, defaultOpen = false }: { things: Things; value?: string | null; name?: string; onDone?: () => void; defaultOpen?: boolean; children: ReactNode; align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom' }) {
  const give = useGive(), byKey = useAsked(name), [clicked, setClicked] = useState(defaultOpen), [sharing, setSharing] = useState(false), open = byKey || clicked, { more, ticks } = useMore(things, open || sharing), several = usePeople().team.length > 0 && things.ids.length > 1
  const setOpen = (o: boolean) => { setClicked(o); if (!o && byKey) openAssign(null) }
  const pick = (to: Give) => give(things, to, more).then(ok => { if (ok) onDone?.(); return ok })
  return (
    <>
      <PersonPicker value={value} open={open} onOpenChange={setOpen} align={align} side={side} nobody={value === null ? false : 'Nobody'} onShare={several ? () => setSharing(true) : undefined} foot={ticks} onChange={id => void pick(id ? { kind: 'member', id } : { kind: 'nobody' })}>{children}</PersonPicker>
      {several && <ShareOut things={things} open={sharing} onOpenChange={setSharing} ticks={ticks} onShare={people => pick({ kind: 'shared', people, skipAway: false })} />}
    </>
  )
}
/** One window for giving many things to several teammates, with the number each will get. */
function ShareOut({ things, open, onOpenChange, onShare, ticks }: { things: Things; open: boolean; onOpenChange: (open: boolean) => void; onShare: (people: Shares) => Promise<boolean>; ticks: ReactNode }) {
  const [people, setPeople] = useState<Shares>([]), [busy, setBusy] = useState(false), n = things.ids.length, ready = (people === 'everyone' || people.length > 0) && sharesAddUp(people)
  const share = () => { setBusy(true); void onShare(people).then(ok => { if (ok) onOpenChange(false) }).finally(() => setBusy(false)) }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready && !busy) { e.preventDefault(); share() } }}>
        <DialogHeader><DialogTitle>Share out {n.toLocaleString()} {WORDS[things.what][1]}</DialogTitle><DialogDescription className="sr-only">Choose who gets them</DialogDescription></DialogHeader>
        <PeopleShare value={people} onChange={setPeople} total={n} />
        {ticks}
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!ready || busy} onClick={share}>Share out</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ---- Where it shows ----

/** In a table: face and first name, a click changes it. Nobody's says so only on pointing. */
export function AssignedCell({ things, value, name }: { things: Things; value: string | null; name?: string }) {
  const me = useMe(), { by } = useAssignees(), may = me?.rights.give || value === null
  if (!may) return <PersonName id={value} />
  return (
    <AssignPicker things={things} value={value} name={name}>
      <button type="button" aria-label={by(value) ? `Assigned to ${by(value)!.name}. Change` : `Assign ${things.name ?? ''}`} className="group/assign -mx-1 flex h-7 max-w-full min-w-0 items-center rounded-md px-1 outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-foreground/5">
        <PersonName id={value} empty={<span className="text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-visible/assign:opacity-100 group-data-[state=open]/assign:opacity-100 pointer-coarse:opacity-100">Assign</span>} />
      </button>
    </AssignPicker>
  )
}
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
export function AssignFace({ things, value, contacts, name }: { things: Things; value: string | null; contacts?: string | null; name: string }) {
  const { by } = useAssignees(), may = useMay()('give'), asked = useAsked(name), [used, setUsed] = useState(false), theirs = value ? undefined : by(contacts), said = by(value)?.name ?? (theirs ? `The contact is assigned to ${theirs.name}, this ${WORDS[things.what][0]} to nobody` : 'Unassigned')
  if (!may) return <span title={said} className={cn('shrink-0', !value && 'opacity-50')}><PersonAvatar id={value ?? theirs?.id} className="size-6" /><span className="sr-only">{said}</span></span>
  if (asked && !used) setUsed(true)
  const face = <button type="button" aria-label={by(value) ? `Assigned to ${said}. Change` : `${said}. Assign`} title={said} onClick={() => setUsed(true)} className={cn('shrink-0 rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', !value && 'opacity-50 hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100')}><PersonAvatar id={value ?? theirs?.id} className="size-6" /></button>
  return <span className="contents" onClick={stop} onMouseDown={stop} onTouchStart={stop} onKeyDown={stop}>{used || asked ? <AssignPicker things={things} value={value} name={name} defaultOpen align="end">{face}</AssignPicker> : face}</span>
}
/** What the empty draft of a record has as its person: yours, until somebody else is picked. Null is nobody, and is meant. */
export const NOT_SAID = ''
/** The line in the details of anything that has a person. `draft` is for one that is not saved yet. */
export function AssignedRow({ things, value, draft, name }: { things: Things; value: string | null; draft?: (id: string | null) => void; name?: string }) {
  const give = useGive(), full = useMe(), { me } = useAssignees()
  if (!full) return null
  if (draft) return <DetailRow label="Assigned to">{full.rights.give ? <PersonPicker aria-label="Assigned to" value={value === NOT_SAID ? me.id : value} onChange={draft} nobody="Nobody" /> : <Still id={me.id} />}</DetailRow>
  return (
    <DetailRow label="Assigned to" empty={!value}>
      <div className="flex items-center gap-1">
        {full.rights.give ? (
          <AssignPicker things={things} value={value} name={name}>
            <Button type="button" variant="outline" role="combobox" aria-label="Assigned to" className={cn('min-w-0 flex-1 justify-start font-normal', !value && 'text-muted-foreground')}><PersonName id={value} full empty={<span className="truncate">Unassigned</span>} /></Button>
          </AssignPicker>
        ) : value ? <Still id={value} /> : <span className="flex h-8 min-w-0 flex-1 items-center px-2 text-muted-foreground">Unassigned</span>}
        {!value && full.rights.write && <Button variant="ghost" size="xs" className="shrink-0 text-brand hover:text-brand" onClick={() => void give(things, { kind: 'member', id: me.id }, { onlyFree: true, ...(things.what === 'contacts' && { also: true }) })}>Take it</Button>}
      </div>
    </DetailRow>
  )
}
const Still = ({ id }: { id: string }) => <span className="flex h-8 items-center px-2"><PersonName id={id} full /></span>

// ---- Followers ----

type Follower = { id: string; why: 'hand' | 'mention' | 'task' | 'deal' | 'meeting' | 'automation'; endsAt: number | null }
const useFollowers = (contactId: string, on: boolean) => useQuery({ queryKey: ['contacts', 'followers', contactId], queryFn: () => api.get<Follower[]>(`/contacts/${contactId}/followers`), enabled: on }).data ?? []
const WHY: Record<Follower['why'], string> = { hand: 'Added by hand', mention: 'Named in a comment', task: 'Because of a task', deal: 'Because of an opportunity', meeting: 'Because of an appointment', automation: 'Added by an automation' }
const why = (f: Follower) => `${WHY[f.why]}${f.endsAt ? ` that is over, until ${format(f.endsAt, 'MMM d')}` : ''}`
const unfollow = (contactId: string, id: string) => api.del(`/contacts/${contactId}/followers/${id}`)
/** Who sees this contact besides its person. Until somebody does it is one of the empty fields: `empty` is for that list, and nothing once there is one. */
export function useFollowersRow(contact: { id: string; name: string }, on: boolean): { row: ReactNode; empty: ReactNode } {
  const { team, by } = usePeople(), all = useFollowers(contact.id, on && team.length > 0).filter(f => by(f.id)), [open, setOpen] = useState(false), may = useMay()('give')
  if (!on || !team.length) return { row: null, empty: null }
  return {
    row: <>{all.length > 0 && <FollowersRow contactId={contact.id} all={all} onAdd={() => setOpen(true)} />}{may && <FollowersDialog contact={contact} open={open} onOpenChange={setOpen} />}</>,
    empty: may && !all.length && <DetailRow key="followers" label="Followers" empty><Button type="button" variant="outline" role="combobox" aria-expanded={open} className="w-full justify-start font-normal text-muted-foreground" aria-label="Add followers" onClick={() => setOpen(true)}>Add</Button></DetailRow>,
  }
}
function FollowersRow({ contactId, all, onAdd }: { contactId: string; all: Follower[]; onAdd: () => void }) {
  const { by, callIt } = usePeople(), me = useMe()
  return (
    <DetailRow label="Followers" action={me?.rights.give && <Button type="button" variant="ghost" size="icon-xs" aria-label="Add followers" title="Add followers" className="text-muted-foreground" onClick={onAdd}><Plus /></Button>}>
      <ul className="flex flex-wrap gap-1 px-2 py-1">
        {all.map(f => (
          <li key={f.id} title={why(f)} className="flex h-6 items-center gap-1.5 rounded-full border pr-2 pl-0.5 text-[13px]">
            <PersonAvatar id={f.id} /><span>{callIt(f.id)}</span><span className="sr-only">{why(f)}</span>
            {me?.rights.give && <button type="button" aria-label={`Take ${by(f.id)!.name} off`} className="-mr-1 grid size-4 place-items-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => void unfollow(contactId, f.id).catch(showError)}><X className="size-3" /></button>}
          </li>
        ))}
      </ul>
    </DetailRow>
  )
}
/** Lets teammates see a contact without giving it to them. Every tick saves by itself. */
export function FollowersDialog({ contact, open, onOpenChange }: { contact: { id: string; name: string }; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { team } = usePeople(), all = useFollowers(contact.id, open && team.length > 0), byHand = all.filter(f => f.why === 'hand').map(f => f.id)
  const change = (ids: string[]) => {
    const added = ids.filter(id => !byHand.includes(id)), gone = byHand.filter(id => !ids.includes(id))
    void Promise.all([...(added.length ? [api.post(`/contacts/${contact.id}/followers`, { ids: added })] : []), ...gone.map(id => unfollow(contact.id, id))]).catch(showError)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Who follows {contact.name}?</DialogTitle><DialogDescription>Followers see everything about {contact.name} and can work on it. It does not change whose contact this is.</DialogDescription></DialogHeader>
        <PeopleSelect everyone={false} value={byHand} onChange={ids => { if (ids !== 'everyone') change(ids) }} placeholder="Nobody follows yet" aria-label="Followers" />
        <DialogFooter><Button onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
export const FollowersIcon = UserRoundPlus

// ---- What somebody may do ----

/** Whether to show the button for it. The door asks again. Alone you may do everything. */
export function useMay() { const me = useMe(); return (right: Right) => !me || me.rights[right] }

/** A name that leads somewhere. For whoever may not open that page it is only the name. */
export const MayLink = ({ right, className, ...link }: ComponentProps<typeof Link> & { right: Right }) => (useMay()(right) ? <Link className={className} {...link} /> : <span className={cn(className, 'pointer-events-none text-inherit')}>{link.children}</span>)

/** What to say when a record is not there. For somebody who does not see everything it may only be a teammate's now. */
export function useGoneWords() {
  const limited = (useMe()?.sees ?? 'all') !== 'all'
  return (what: 'contact' | 'company' | 'opportunity') => (limited ? { title: `You do not see this ${what} any more`, description: 'It belongs to a teammate now, or was deleted.' } : { title: `This ${what} no longer exists`, description: what === 'contact' ? 'They may have been deleted, or merged into someone else.' : undefined })
}

/** Whether somebody may change or delete a note, a file or a comment: their own, and admins any. What is from before there was a team is the first person's. */
export function useMine() { const me = useMe(); return (memberId: string | null) => !me || me.alone || me.role !== 'member' || (memberId ?? FIRST_ID) === me.id }

// ---- Whose things a screen shows ----

/** `useWhose`, and what a new one is: that of the teammate whose things are on the screen, or else yours. */
export function useWhoseHere(screen: string, preset: Whose) {
  const me = useMe(), limited = me?.sees === 'open', whose = useWhose(screen, limited && preset === 'all' ? 'both' : preset), { by } = usePeople()
  // All that somebody limited sees is theirs, nobody's, or something they follow. Asked for the first two, they would never find what they follow. What they have to do is only theirs.
  const who = (limited || me?.sees === 'own') && ['both', 'all'].includes(whose.value) ? undefined : whose.who
  return { ...whose, value: limited && whose.value === 'all' ? 'both' as Whose : whose.value, who, person: me?.alone && whose.value === 'me' ? me.id : me?.rights.give && by(whose.value) ? whose.value : undefined }
}
/** An empty list says whose it is, and has the way out. */
export function NothingHere({ icon, what, whose }: { icon: ComponentProps<typeof EmptyState>['icon']; what: string; whose: Pick<ReturnType<typeof useWhoseHere>, 'value' | 'setValue'> }) {
  const { callIt } = usePeople(), sees = useMe()?.sees, limited = sees !== 'all', { value } = whose
  const title = value === 'me' ? `No ${what} are assigned to you` : value === 'none' ? `No ${what} are unassigned` : value === 'both' ? `No ${what} are yours or unassigned` : `${callIt(value)} has no ${what}`
  return <EmptyState icon={icon} title={title}>{sees !== 'own' && (!limited || value !== 'both') && <Button variant="outline" onClick={() => whose.setValue(limited ? 'both' : 'all')}>{limited ? 'Show mine and unassigned' : "Show everyone's"}</Button>}</EmptyState>
}

export function useGoesTo() {
  const { team, me } = useAssignees(), full = useMe(), asks = !!full?.rights.give && full.sees === 'all', [picked, setTo] = useState<Give>(), to = picked ?? { kind: 'member' as const, id: me.id }, shared = to.kind === 'shared'
  return {
    give: asks && !(to.kind === 'member' && to.id === me.id) ? to : undefined, ready: !shared || (to.people.length > 0 && sharesAddUp(to.people)),
    field: (label: string, n?: number) => asks && (
      <div className="space-y-2">
        <div className="flex items-center gap-2"><span className="shrink-0">{label}</span>{shared ? <span className="flex min-w-0 flex-1 items-center gap-1">several<Button variant="link" size="sm" className="h-auto p-0 px-1 text-[13px]" onClick={() => setTo(undefined)}>Only one person</Button></span>
          : <PersonPicker value={to.kind === 'member' ? to.id : null} nobody="Leave unassigned" onChange={id => setTo(id ? { kind: 'member', id } : { kind: 'nobody' })} onShare={team.length < 2 ? undefined : () => setTo({ kind: 'shared', people: [], skipAway: false })} className="w-52 min-w-0 shrink" aria-label={label} />}</div>
        {shared && <PeopleShare value={to.people} onChange={people => setTo({ ...to, people })} total={n} />}
      </div>
    ),
  }
}
