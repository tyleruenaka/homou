import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Copy, Plus, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { MemberView, NewContacts, Shares, TeamSettings as Settings } from '@shared/team'
import { ROLES } from '@shared/people'
import { hasWords } from '@shared/words'
import { Face, PeopleShare, PersonPicker, sharesAddUp } from '@/components/app/person'
import { SearchInput } from '@/components/app/search-input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { AddTeammates, LinkWindow } from '@/features/team/add'
import { bringBack, LeaveWindow, LeftRow } from '@/features/team/leave'
import { TeamLog } from '@/features/team/log'
import { usePeopleInTeam } from '@/features/team/menu'
import { newLink, PersonMore, PersonSheet, type Makes } from '@/features/team/person'
import { WayIn } from '@/features/team/way-in'
import { gapOf, GAPS, seenText } from '@/features/team/words'
import { useSearchParams } from '@/hooks/use-search-params'
import { api, showError } from '@/lib/api'
import { dayLabel, phoneText, plural } from '@/lib/format'
import { putBack, queryClient, useConnections, useMe, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AskWhoRings } from './who-rings'

const SETTINGS = ['team', 'settings']
const saveSettings = (patch: { newContacts: NewContacts }) => {
  queryClient.setQueryData<Settings>(SETTINGS, old => old && { ...old, newContacts: patch.newContacts })
  return api.patch<Settings>('/team/settings', patch).then(now => { queryClient.setQueryData(SETTINGS, now) }, putBack('team'))
}

export function TeamSettings() {
  const me = useMe(), people = usePeopleInTeam(), { data: settings } = useQuery({ queryKey: SETTINGS, queryFn: () => api.get<Settings>('/team/settings') }), { phone, google: mail } = useConnections().data ?? {}, google = mail?.connected ?? false
  const [params, setParams] = useSearchParams(), [log, setLog] = useState(false), [find, setFind] = useState(''), [link, setLink] = useState<{ p: MemberView; link: string }>(), [shown, setShown] = useState(false), [leaving, setLeaving] = useState<string>(), [old, setOld] = useState(false)
  if (!me) return null
  const put = (key: 'person' | 'add', value: string | null) => setParams(now => { const next = new URLSearchParams(now); if (value) next.set(key, value); else next.delete(key); return next })
  const show = (id: string | null) => put('person', id), setAdding = (on: boolean) => put('add', on ? '1' : null)
  const makes: Makes = { onLink: (p, url) => { setLink({ p, link: url }); setShown(true) }, onLeave: p => setLeaving(p.id) }
  // Around both, so the window stays open while the page behind it becomes the one of a team.
  const withAdd = (page: ReactNode) => <><AddTeammates me={me} open={params.has('add')} onClose={() => setAdding(false)} settings={settings} onBack={p => { setAdding(false); void bringBack(p, makes) }} />{page}</>
  const add = <Button size="sm" onClick={() => setAdding(true)}><Plus />Add teammate</Button>, called = 'truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 focus-visible:after:ring-inset'
  /** `more`: at the right end. */
  const line = (p: MemberView, more?: { standing: ReactNode; menu: ReactNode }) => (
    <li key={p.id} className="relative flex items-center gap-3 px-4 py-2.5 hover:bg-accent/50">
      <Face person={p} className="size-8" />
      <span className="min-w-0 flex-1">
        <span className="flex h-5 items-center gap-2">
          <button type="button" onClick={() => show(p.id)} className={called}>{p.name || 'You'}</button>
          {p.id === me.id && p.name && <Badge variant="secondary">You</Badge>}{p.role !== 'member' && <Badge variant="outline" className="font-normal text-muted-foreground">{ROLES[p.role]}</Badge>}
        </span>
        <span className="block truncate text-[13px] text-muted-foreground tabular-nums">{p.email}{p.number && <span className={cn(more && 'max-sm:hidden')}>{p.email && ' · '}{phoneText(p.number)}</span>}</span>
        {more && <span className="flex empty:hidden sm:hidden">{more.standing}</span>}
      </span>
      {more && <><span className="shrink-0 max-sm:hidden">{more.standing}</span>{more.menu}</>}
    </li>
  )
  // The number and the mailbox of the CRM are yours then.
  if (me.alone) return withAdd(
    <div className="space-y-3">
      <div className="flex items-center gap-4"><p className="mr-auto text-[13px] text-pretty text-muted-foreground">Give contacts, tasks and phone numbers to teammates. As many as you like, for free.</p>{add}</div>
      <ul className="rounded-lg border">{line({ ...me, email: mail?.email || me.email, number: phone?.number ?? null })}</ul>
      <PersonSheet me={me} p={params.get('person') === me.id ? me : undefined} settings={settings} onClose={() => show(null)} {...makes} />
    </div>,
  )
  if (!people || !settings) return withAdd(<Skeleton className="h-64" />)
  const open = params.get('person')
  // Yourself first, as in every other list of teammates.
  const here = people.filter(p => p.status !== 'left' && p.status !== 'leaving').sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id)), gone = people.filter(p => p.status === 'left' || p.status === 'leaving'), rows = here.filter(p => hasWords(`${p.name} ${p.email ?? ''}`, find))
  const standing = (p: MemberView) => <Standing p={p} isMe={p.id === me.id} online={settings.online} google={google} onLink={() => void newLink(p, makes)} />
  const row = (p: MemberView) => line(p, { standing: standing(p), menu: <PersonMore me={me} p={p} online={settings.online} {...makes} /> })
  return withAdd(
    <div className="space-y-6">
      <Unassigned count={settings.ask.unassigned} />
      <AskWhoRings />
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          {here.length > 8 && <SearchInput placeholder="Find a teammate" value={find} onChange={setFind} />}
          <p className="mr-auto text-[13px] whitespace-nowrap text-muted-foreground max-sm:hidden">{here.length > 2 && plural(here.length, 'teammate')}</p>
          {add}
        </div>
        <ul className="divide-y rounded-lg border">{rows.map(row)}{!rows.length && <li className="px-4 py-6 text-center text-muted-foreground">Nobody found</li>}</ul>
        <WayIn />
        {settings.doorProblem && <p role="alert" className="px-1 text-[13px] text-pretty text-destructive">{settings.doorProblem}</p>}
      </div>
      <div className="divide-y rounded-lg border">
        <NewContactsLine value={settings.newContacts} />
        <Line label="Log" text="Who did what: signing in, changes to contacts, messages, and what was given to whom."><Button variant="outline" size="sm" onClick={() => setLog(true)}>Open</Button></Line>
      </div>
      {gone.length > 0 && (
        <div>
          <button type="button" aria-expanded={old} onClick={() => setOld(o => !o)} className="flex items-center gap-1 rounded-md px-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRight className={cn('size-3.5 transition-transform', old && 'rotate-90')} />Left ({gone.length})</button>
          {old && <ul className="mt-2 divide-y rounded-lg border">{gone.map(p => <LeftRow key={p.id} p={p} {...makes} />)}</ul>}
        </div>
      )}
      <TeamLog open={log} onClose={() => setLog(false)} />
      <PersonSheet me={me} p={people.find(p => p.id === open)} settings={settings} onClose={() => show(null)} {...makes} />
      {link && <LinkWindow id={link.p.id} name={link.p.name} joined={link.p.status !== 'invited' && link.p.joinedAt !== null} link={shown ? link.link : null} onClose={() => setShown(false)} />}
      {leaving && <LeaveWindow id={leaving} onClose={() => { setLeaving(undefined); show(null) }} {...makes} />}
    </div>,
  )
}

/** Only one thing, the first that matters. */
function Standing({ p, isMe, online, google, onLink }: { p: MemberView; isMe: boolean; online: boolean; google: boolean; onLink: () => void }) {
  const gap = gapOf(p, google), quiet = 'shrink-0 text-[13px] text-muted-foreground tabular-nums'
  if (p.status === 'paused') return <span className={quiet}>Paused</span>
  if (p.status === 'invited') return online ? <Button variant="outline" size="xs" className="relative z-10" onClick={onLink}><Copy />Copy link</Button> : <span className={quiet}>{p.joinedAt ? 'Needs a new link' : 'Not joined yet'}</span>
  if (p.away) return <span className={quiet}>{p.awayUntil ? `Away until ${dayLabel(p.awayUntil)}` : 'Away'}</span>
  if (gap && !isMe) return <span className={cn(quiet, 'flex items-center gap-1.5')}><span aria-hidden className="size-1.5 rounded-full bg-warning" />{GAPS[gap]}</span>
  return <span className={cn(quiet, 'max-sm:hidden')}>{seenText(p, isMe)}</span>
}
const Line = ({ label, text, children }: { label: string; text?: ReactNode; children: ReactNode }) => <div className="flex items-center justify-between gap-4 px-4 py-3"><div className="min-w-0"><div className="font-medium">{label}</div>{text && <div className="text-[13px] text-pretty text-muted-foreground">{text}</div>}</div><div className="shrink-0">{children}</div></div>

const GOES = { nobody: 'Nobody', first: 'Whoever answers first', member: 'One teammate', shared: 'Several, in turn' } as const
/** Who gets whoever writes or calls for the first time. */
function NewContactsLine({ value }: { value: NewContacts }) {
  const to = value.to.kind === 'field' ? { kind: 'nobody' as const } : value.to, [half, setHalf] = useState<'member' | 'shared'>(), [draft, setDraft] = useState<Shares>(), kind = half ?? to.kind
  // What was chosen stays here, so the list does not close under one's hands while it is saved.
  const save = (next: NewContacts['to']) => { setHalf(next.kind === 'member' || next.kind === 'shared' ? next.kind : undefined); setDraft(next.kind === 'shared' ? next.people : undefined); void saveSettings({ newContacts: { ...value, to: next } }) }
  const share = (people: Shares) => { if (people !== 'everyone' && !people.length || !sharesAddUp(people)) setDraft(people); else save({ kind: 'shared', people, skipAway: true }) }
  return (
    <div>
      <Line label="New contacts go to" text="Whoever writes, calls or books for the first time. Somebody who writes to a teammate's own number or mailbox is theirs, unless they are away.">
        <Select value={kind} onValueChange={v => (v === 'member' || v === 'shared' ? setHalf(v) : save({ kind: v as 'nobody' | 'first' }))}><SelectTrigger size="sm" aria-label="New contacts go to"><SelectValue /></SelectTrigger><SelectContent align="end">{Object.entries(GOES).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}</SelectContent></Select>
      </Line>
      {kind === 'member' && <div className="px-4 pb-3"><PersonPicker aria-label="New contacts go to" value={to.kind === 'member' ? to.id : undefined} nobody={false} onChange={id => { if (id) save({ kind: 'member', id }) }} className="sm:w-72" /></div>}
      {kind === 'shared' && <div className="px-4 pb-3 sm:max-w-80"><PeopleShare value={draft ?? (to.kind === 'shared' ? to.people : [])} onChange={share} /></div>}
    </div>
  )
}

/** On the first day all contacts belong to nobody. Not answering changes nothing. */
function Unassigned({ count }: { count: number }) {
  const [closed, setClosed] = usePref('unassigned_asked', false), [busy, setBusy] = useState(false), one = count === 1
  const take = async () => {
    setBusy(true)
    try {
      await api.post('/team/take-unassigned')
      toast.success(`${plural(count, 'contact')} ${one ? 'is' : 'are'} yours now`, { description: 'Undo is in the log.' })
      setClosed(true)
    } catch (err) { showError(err) }
    setBusy(false)
  }
  if (!count || closed) return null
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg bg-muted px-3.5 py-3 text-[13px]">
      <p className="min-w-52 flex-1 text-pretty">{plural(count, 'contact')} {one ? 'is' : 'are'} unassigned. Give {one ? 'it' : 'them'} to you?</p>
      <span className="flex items-center gap-1"><Button size="sm" variant="outline" disabled={busy} onClick={() => void take()}>Give to me</Button><Button size="icon-sm" variant="ghost" aria-label="Leave them unassigned" onClick={() => setClosed(true)}><X /></Button></span>
    </div>
  )
}
