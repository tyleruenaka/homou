import { useQuery } from '@tanstack/react-query'
import { Ellipsis, Eye, Link2, Pause, Play, Plus, UserMinus, X } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { MY_ACCOUNT } from '@shared/connections'
import { asRights, changedRights, firstName, itemsText, namedText, rightsOf, ROLES, type Cover } from '@shared/people'
import { FIRST_ID, type Give, type Has, type Me, type MemberView, type Shares, type TeamSettings } from '@shared/team'
import { baseOf, type PersonWorkspace } from '@shared/workspaces'
import { DateTimePicker } from '@/components/app/date-time'
import { FieldInput } from '@/components/app/field-input'
import { PeopleShare, PersonAvatar, PersonPicker, sharesAddUp } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { patchMailbox } from '@/features/mailboxes/data'
import { usePhoneStatus } from '@/features/settings/phone'
import { numbersToGive, PickNumbers } from '@/features/settings/phone-number'
import { SECOND_CALL } from '@/features/settings/who-rings'
import { theirs, useMyWorkspaces, WorkspaceList } from '@/features/workspaces/list'
import { workspaceName } from '@/features/workspaces/name'
import { api, ApiError, showError } from '@/lib/api'
import { dayLabel, phoneText, plural } from '@/lib/format'
import { putBack, queryClient, useMailboxes } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { seeAs } from './door'
import { HoursField, hoursText } from './hours'
import { RightsSelect, RoleSelect, SameAs, SeesSelect, StandingFields, START } from './may'
import { canSeeAs } from './menu'

const PEOPLE = ['team', 'people']
/** Shows it first and saves it. Refused, it goes back, and so it does when the password was not typed. */
export function savePerson(id: string, { rights, ...patch }: Partial<Omit<MemberView, 'rights'>> & { rights?: Partial<MemberView['rights']> }) {
  queryClient.setQueryData<MemberView[]>(PEOPLE, old => old?.map(p => (p.id === id ? { ...p, ...patch, rights: { ...p.rights, ...rights } } : p)))
  return api.patch<MemberView>(`/team/${id}`, { ...patch, ...(rights && { rights }) }).then(saved => { queryClient.setQueryData<MemberView[]>(PEOPLE, old => old?.map(p => (p.id === id ? saved : p))) }, err => { if ((err as ApiError).code === 'cancelled') void queryClient.invalidateQueries({ queryKey: ['team'] }); else putBack('team')(err) })
}
const mayChange = (me: Pick<Me, 'id' | 'role'>, p: MemberView) => me.role === 'owner' || p.role === 'member' || p.id === me.id
export type Makes = { /** Shows the window with a new link. */ onLink: (p: MemberView, link: string) => void; onLeave: (p: MemberView) => void }
export const newLink = (p: MemberView, { onLink }: Pick<Makes, 'onLink'>) => api.post<{ link: string }>(`/team/${p.id}/link`).then(r => onLink(p, r.link), err => { if (err.code !== 'cancelled') showError(err) })

/** What is rare. */
export function PersonMore({ me, p, online, className, ...makes }: Makes & { me: Me; p: MemberView; online: boolean; className?: string }) {
  const first = firstName(p.name), self = p.id === me.id, paused = p.status === 'paused', joined = p.status !== 'invited', change = mayChange(me, p) && !self
  const pause = (on: boolean) => api.post(`/team/${p.id}/${on ? 'pause' : 'resume'}`).then(() => toast(on ? `${first} is paused and signed out` : `${first} is back in`, on ? { action: { label: 'Undo', onClick: () => void pause(false) } } : {}), showError)
  // Somebody who never joined and has nothing is simply gone. Everybody else has things to hand over.
  const remove = () => joined ? makes.onLeave(p) : void api.del(`/team/${p.id}/link`).then(() => toast(`${first} is not in your team any more`), (err: ApiError) => { if (err.code === 'has_things') makes.onLeave(p); else if (err.code !== 'cancelled') showError(err) })
  if (!change && !canSeeAs(me, p)) return <span className={cn('size-8', className)} />
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${p.name}`} className={cn('relative z-10 text-muted-foreground', className)}><Ellipsis /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canSeeAs(me, p) && <DropdownMenuItem onSelect={() => void seeAs(p.id)}><Eye />See it as {first}</DropdownMenuItem>}
        {change && !paused && p.id !== FIRST_ID && <DropdownMenuItem onSelect={() => void newLink(p, makes)}><Link2 />{joined ? 'Link for a new password' : online ? 'New link' : 'Link for this computer'}</DropdownMenuItem>}
        {change && p.id !== FIRST_ID && <DropdownMenuItem onSelect={() => void pause(!paused)}>{paused ? <><Play />Let {first} back in</> : <><Pause />Pause</>}</DropdownMenuItem>}
        {change && p.id !== FIRST_ID && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={remove}><UserMinus />Remove {first}</DropdownMenuItem></>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const Row = ({ label, htmlFor, children, note }: { label: string; htmlFor?: string; children: ReactNode; note?: ReactNode }) => <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3"><label htmlFor={htmlFor} className="pt-1.5 text-[13px] text-muted-foreground">{label}</label><div className="min-w-0">{children}{note && <p className="px-2 pb-1 text-[13px] text-pretty text-muted-foreground">{note}</p>}</div></div>
const Said = ({ children, quiet }: { children: ReactNode; quiet?: boolean }) => <p className={cn('px-2 py-1.5 text-pretty tabular-nums wrap-anywhere', quiet && 'text-muted-foreground')}>{children}</p>
/** A value that looks like text until it is pointed at. */
const BARE = 'h-8 w-full border-transparent dark:border-transparent bg-transparent px-2 has-[>svg]:px-2 shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted'

/** Something about them that is only text. Click it and change it. */
function Own({ label, kind = 'text', value, note, onSave }: { label: string; kind?: 'text' | 'email' | 'phone'; value: string | null; note?: string; onSave: (value: string | null) => void }) {
  const id = useId()
  return <Row label={label} htmlFor={id} note={note}><FieldInput id={id} kind={kind} value={value} placeholder="Add" onChange={v => onSave(v?.trim() || null)} className={BARE} /></Row>
}
/** Their numbers. */
function Numbers({ me, p, change }: { me: Me; p: MemberView; change: boolean }) {
  const { data } = usePhoneStatus(), pick = change && data && numbersToGive(data).length > 0
  return (
    <Row label="Assigned number" note={pick && !p.numbers.length ? `Until ${p.id === me.id ? 'you have' : `${firstName(p.name)} has`} one, calls and texts go out from a number that is everybody's.` : undefined}>
      {pick ? <PickNumbers id={p.id} status={data} className={BARE} /> : p.numbers.length ? <Said>{p.numbers.map(phoneText).join(', ')}</Said>
        : <Said quiet>{!change || !data ? "Uses everybody's" : <>There is no phone number yet. {me.role === 'owner' ? <Link to="/settings/phone" className="text-foreground underline underline-offset-4">Get one</Link> : 'An owner can get one.'}</>}</Said>}
    </Row>
  )
}

/** Everything about one teammate, on one page. */
export function PersonSheet({ me, p, settings, onClose, ...makes }: Makes & { me: Me; p: MemberView | undefined; settings: TeamSettings | undefined; onClose: () => void }) {
  return (
    <Sheet open={!!p} onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent showCloseButton={false} className="w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md" onOpenAutoFocus={e => e.preventDefault()}>
        {p && <Inside key={p.id} me={me} p={p} settings={settings} onClose={onClose} {...makes} />}
      </SheetContent>
    </Sheet>
  )
}
function Inside({ me, p, settings, onClose, ...makes }: Makes & { me: Me; p: MemberView; settings: TeamSettings | undefined; onClose: () => void }) {
  const first = firstName(p.name), boss = p.role !== 'member', change = mayChange(me, p), self = p.id === me.id, fixed = !change || self || p.id === FIRST_ID, here = p.status !== 'left' && p.status !== 'leaving', edit = change && here, [more, setMore] = useState(false)
  const boxes = useMailboxes().data, own = boxes?.filter(b => p.mailboxes.includes(b.id)), main = boxes?.find(b => b.main), { data: has } = useQuery({ queryKey: ['team', 'has', p.id], queryFn: () => api.get<Has>(`/team/${p.id}/has`), retry: false, enabled: here })
  const save = (patch: Parameters<typeof savePerson>[1]) => void savePerson(p.id, patch), away = (p.awayUntil ?? 0) > Date.now()
  const things = has && itemsText(has)
  return (
    <>
      <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center border-b bg-background pr-3 pl-4"><SheetTitle className="text-[15px]">{self ? 'You' : 'Teammate'}</SheetTitle><SheetDescription className="sr-only">Everything about {p.name}</SheetDescription><div className="ml-auto flex text-muted-foreground">{here && <PersonMore me={me} p={p} online={!!settings?.online} {...makes} />}<Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button></div></div>
      <div className="flex items-center gap-3 p-4 pb-3"><PersonAvatar id={p.id} className="size-11 text-base" /><div className="min-w-0 flex-1">{edit ? <><label htmlFor="teammate" className="sr-only">Name</label><FieldInput id="teammate" kind="text" value={p.name} onChange={v => { if (v?.trim()) save({ name: v.trim() }) }} className={cn(BARE, '-mx-2 text-[15px] font-semibold md:text-[15px]')} /></> : <><p className="truncate text-[15px] font-semibold">{p.name}</p><p className="truncate text-[13px] text-muted-foreground tabular-nums">{[p.title, p.email, p.phone && phoneText(p.phone)].filter(Boolean).join(' · ')}</p></>}</div></div>
      <Joined p={p} first={first} show={change && !self && p.id !== FIRST_ID} {...makes} />
      {here && !self && <Away p={p} first={first} save={save} />}
      {self && <p className="px-4 pb-3 text-[13px] text-muted-foreground">Your signature, picture and notices are under <Link to="/settings/profile" className="text-foreground underline underline-offset-4">My profile</Link>.</p>}
      {edit && <div className="space-y-0.5 px-4 pb-4">
        <Own label="Title" value={p.title} onSave={title => save({ title })} />
        {p.id === FIRST_ID && !self ? <Row label="Email" note={`Only ${first} changes it.`}><Said>{p.email ?? 'None'}</Said></Row> : <Own label="Email" kind="email" value={p.email} note={p.joinedAt ? `${first} signs in with it.` : undefined} onSave={email => save({ email })} />}
        <Own label="Phone" kind="phone" value={p.phone && phoneText(p.phone)} onSave={phone => save({ phone })} />
      </div>}
      {!me.alone && <div className={cn('space-y-0.5 px-4 pb-4', edit && 'border-t pt-4')}>
        <Row label="Role" note={boss ? 'Always sees everything and may do everything.' : undefined}>{fixed || (me.role !== 'owner') ? <Said>{ROLES[p.role]}</Said> : <RoleSelect me={me} value={p.role} onChange={role => save({ role })} className={BARE} />}</Row>
        {!boss && <Row label="Sees">{<SeesSelect value={p.sees} onChange={sees => save({ sees })} className={BARE} />}</Row>}
        {!boss && <Row label="Can"><div className="flex flex-wrap items-center"><RightsSelect value={rightsOf(p)} onChange={list => save({ rights: changedRights(p, list) })} className={cn(BARE, 'w-auto min-w-48 flex-1')} /><SameAs without={p.id} onPick={like => save({ sees: like.sees, rights: asRights(like.rights) })} /></div></Row>}
      </div>}
      {here && <Workspaces p={p} {...makes} />}
      <div className="space-y-0.5 border-t p-4">
        <Numbers me={me} p={p} change={edit && me.role !== 'member'} />
        <Row label="Mailbox" note={!p.mailboxes.length && here ? <>{self ? <Link to={MY_ACCOUNT} className="text-foreground underline-offset-4 hover:underline">Connect yours</Link> : `${first} connects one under My profile.`}{main && !main.othersSend && (main.memberId === me.id || main.memberId === null) && !self && <> <button type="button" className="rounded-sm text-left text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={() => void patchMailbox(main.id, { othersSend: true })}>Let teammates use {main.email}</button></>}</> : undefined}>
          {p.mailboxes.length ? <Said>{own?.map(b => b.email).join(', ') || plural(p.mailboxes.length, 'mailbox', 'mailboxes')}</Said> : <Said quiet>{main?.othersSend ? `Uses ${main.email}` : 'None yet'}</Said>}
        </Row>
      </div>
      {!me.alone && me.role === 'owner' && here && p.phone && p.rights.calls && (
        <div className="border-t p-4">
          <Row label="Own phone" htmlFor="own-phone" note={`Calls for ${self ? 'you' : first} ring ${phoneText(p.phone)} as well, also while the CRM is closed. ${self ? 'You press' : `${first} presses`} 1 there to take one. ${SECOND_CALL}`}><div className="px-2 py-1.5"><Switch id="own-phone" checked={p.ringPhone} onCheckedChange={ringPhone => save({ ringPhone })} /></div></Row>
        </div>
      )}
      <div className="space-y-0.5 border-t p-4">
        <Row label="Hours">{edit ? <div className="px-2 py-0.5"><HoursField value={p.hours} onChange={hours => save({ hours })} /></div> : <Said quiet={!p.hours}>{p.hours ? hoursText(p.hours) : 'Not set'}</Said>}</Row>
        {here && !self && !away && <Row label="Away"><div className="px-2 py-0.5"><DateTimePicker withTime={false} value={p.awayUntil && away ? p.awayUntil : null} placeholder="No" onChange={awayUntil => save({ awayUntil })} className="w-44" /></div></Row>}
        {!!things && <Row label="Has"><Said>{things}{namedText(has) && <span className="text-muted-foreground">. {namedText(has)}</span>}</Said></Row>}
      </div>
      {me.role === 'owner' && here && !self && (
        <div className="border-t p-4">
          {more ? <Row label="AI limit" note={`The most AI may cost for ${first} in a month. Empty: only the limit for everybody.`}><div className="px-2 py-0.5"><AiCap value={p.aiCapUsd} onSave={aiCapUsd => save({ aiCapUsd })} /></div></Row> : <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={() => setMore(true)}>More options</Button>}
        </div>
      )}
    </>
  )
}
export const useWorkspacesOf = (id: string) => useQuery({ queryKey: ['team', 'workspaces', id], queryFn: () => api.get<PersonWorkspace[]>(`/team/${id}/workspaces`), retry: false }).data
const keyOf = (w: PersonWorkspace) => `${baseOf(w.id)}/`
function Workspaces({ p, onLink }: Pick<Makes, 'onLink'> & { p: MemberView }) {
  const list = useWorkspacesOf(p.id), mine = useMyWorkspaces(), [picked, setPicked] = useState<string | null>(null), [standing, setStanding] = useState(START), [busy, setBusy] = useState(false)
  const there = theirs(list), free = list?.filter(w => w.mayAdd) ?? [], to = picked === null ? undefined : free.find(w => keyOf(w) === picked) ?? free[0]
  if (there.length < 2 && !free.length) return null
  const pick = (key: string) => { setPicked(key); setStanding(START) }
  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!to || busy) return
    setBusy(true)
    try {
      const { workspaces, link } = await api.post<{ workspaces: PersonWorkspace[]; link: string | null }>(`/team/${p.id}/workspaces`, { workspace: to.id, role: standing.role, sees: standing.sees, ...(standing.role === 'member' && { rights: asRights(standing.rights) }) })
      queryClient.setQueryData(['team', 'workspaces', p.id], workspaces)
      setPicked(null)
      if (link) onLink(p, link); else toast(`${firstName(p.name)} is in ${workspaceName(to.name)} now`)
    } catch (err) { showError(err) }
    setBusy(false)
  }
  return (
    <div className="space-y-2 border-t p-4">
      <Row label="Workspaces"><WorkspaceList list={there} /></Row>
      {to ? (
        <form onSubmit={add} className="space-y-3 rounded-lg border p-3">
          <div><p className="mb-1.5 text-[13px] font-medium">Workspace</p><Select value={keyOf(to)} onValueChange={pick}><SelectTrigger aria-label="Workspace" className="w-full"><SelectValue /></SelectTrigger><SelectContent>{free.map(w => <SelectItem key={w.id} value={keyOf(w)}>{workspaceName(w.name)}</SelectItem>)}</SelectContent></Select></div>
          <StandingFields me={{ role: mine?.find(w => w.id === to.id)?.role ?? 'member' }} value={standing} onChange={setStanding} />
          <Button type="submit" size="sm" disabled={busy}>{busy && <Spinner />}Add {firstName(p.name)}</Button>
        </form>
      ) : free.length > 0 && <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={() => pick(keyOf(free[0]))}><Plus />Add to a workspace</Button>}
    </div>
  )
}
function AiCap({ value, onSave }: { value: number | null; onSave: (usd: number | null) => void }) {
  const [typed, setTyped] = useState<string | null>(null), commit = () => { if (typed === null) return; const n = typed.trim() ? Number(typed.replace(/[^\d.]/g, '')) : null; setTyped(null); if (n !== value && !Number.isNaN(n)) onSave(n) }
  return <Input aria-label="AI limit in dollars a month" inputMode="decimal" placeholder="No limit" value={typed ?? (value === null ? '' : `$${value}`)} onChange={e => setTyped(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className="w-32 tabular-nums" />
}

const WEEK = 7 * 86_400_000
/** For a week after they joined, in case it was somebody else who had the link. */
function Joined({ p, first, show, onLink }: Pick<Makes, 'onLink'> & { p: MemberView; first: string; show: boolean }) {
  if (!show || p.status !== 'active' || !p.joinedAt || Date.now() - p.joinedAt > WEEK) return null
  const not = () => api.post<{ link: string }>(`/team/${p.id}/not-them`).then(r => { toast(`Whoever that was is out. Send ${first} the new link.`); onLink(p, r.link) }, err => { if (err.code !== 'cancelled') showError(err) })
  return <p className="px-4 pb-3 text-[13px] text-pretty text-muted-foreground">Joined {dayLabel(p.joinedAt).replace(/^(To|Ye)/, s => s.toLowerCase())}. <button type="button" className="rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={() => void not()}>That was not {first}</button></p>
}
/** While they are away: what waits for them and who looks after it. And once they are back, one click gives back what is not finished. */
function Away({ p, first, save }: { p: MemberView; first: string; save: (patch: Partial<MemberView>) => void }) {
  const away = (p.awayUntil ?? 0) > Date.now(), key = ['team', 'cover', p.id, p.awayUntil], { data: cover } = useQuery({ queryKey: key, queryFn: () => api.get<Cover>(`/team/${p.id}/cover`), retry: false }), [busy, setBusy] = useState(false), [several, setSeveral] = useState<Shares>()
  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work(); setSeveral(undefined); await Promise.all(['cover', 'has'].map(k => queryClient.invalidateQueries({ queryKey: ['team', k, p.id] }))) } catch (err) { showError(err) } setBusy(false) }
  const give = (to: Give) => void run(() => api.post(`/team/${p.id}/cover`, { to }))
  const back = () => run(() => api.del<{ back: number; left: number }>(`/team/${p.id}/cover`).then(r => toast(`${plural(r.back, 'thing')} went back to ${first}${r.left ? `. ${r.left} were finished or changed, and stay` : ''}`)))
  if (!away && !cover?.given) return null
  const w = cover?.waiting, waiting = w && [w.appointments && plural(w.appointments, 'meeting'), w.tasks && plural(w.tasks, 'task'), w.contacts && `${plural(w.contacts, 'person', 'people')} to answer`].filter(Boolean).join(', ')
  return (
    <div className="mx-4 mb-3 space-y-2.5 rounded-lg border bg-muted/40 p-3">
      <p className="text-pretty">{away ? <><span className="font-medium">{first} is away until {dayLabel(p.awayUntil!)}.</span> <span className="text-muted-foreground">New contacts and calls go past {first}. When a customer of {first} writes, {cover?.given ? 'whoever has these things now' : 'you'} will hear of it too.</span></> : `${first} is back. Some of what was given to others meanwhile is still with them.`}</p>
      {away && waiting && <p className="text-[13px] text-muted-foreground tabular-nums">Waiting for {first}: {waiting}</p>}
      {away && waiting && several && <PeopleShare without={p.id} value={several} onChange={setSeveral} />}
      <div className="flex flex-wrap gap-2">
        {away && waiting && (several ? <Button size="sm" variant="outline" disabled={busy || !several.length || !sharesAddUp(several)} onClick={() => give({ kind: 'shared', people: several, skipAway: true })}>Share out</Button> : <PersonPicker value={undefined} without={p.id} nobody={false} onShare={() => setSeveral([])} onChange={id => { if (id) give({ kind: 'member', id }) }}><Button size="sm" variant="outline" disabled={busy}>Give them to</Button></PersonPicker>)}
        {away ? <Button size="sm" variant={waiting ? 'ghost' : 'outline'} onClick={() => save({ awayUntil: null })}>{first} is back</Button> : <Button size="sm" variant="outline" disabled={busy} onClick={() => void back()}>Give them back to {first}</Button>}
      </div>
    </div>
  )
}
