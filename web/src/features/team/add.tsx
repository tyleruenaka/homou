import { useQuery } from '@tanstack/react-query'
import { Copy, Eye, KeyRound, Mail, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { ModelsView } from '@shared/models'
import { asRights, firstName, readPeople, sentence, type NewPerson } from '@shared/people'
import { COLORS, type Me, type MemberView, type TeamSettings } from '@shared/team'
import { fold } from '@shared/words'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { api, type ApiError, showError } from '@/lib/api'
import { initials } from '@/lib/format'
import { useConnections } from '@/lib/queries'
import { canSeeAs, usePeopleInTeam } from './menu'
import { seeAs } from './door'
import { StandingFields, START, type Standing } from './may'
import { WayIn } from './way-in'

const gone = (p: MemberView) => p.status === 'left' || p.status === 'leaving'
type Added = { id: string; name: string; link: string | null }
/** Adds teammates, and ends with a link for each of them, or with the way in from other computers when there is none yet. */
export function AddTeammates({ me, open, onClose, onBack, settings }: { me: Me; open: boolean; onClose: () => void; /** Somebody typed here was in the team before. */ onBack: (p: MemberView) => void; settings: TeamSettings | undefined }) {
  const [done, setDone] = useState<Added[]>()
  // What it says stays there while it closes.
  useEffect(() => { if (open) setDone(undefined) }, [open])
  return <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}><DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">{done ? <Links me={me} added={done} online={!!settings?.online} onClose={onClose} /> : <Form me={me} onCancel={onClose} onAdded={setDone} onBack={onBack} />}</DialogContent></Dialog>
}
function Form({ me, onCancel, onAdded, onBack }: { me: Me; onCancel: () => void; onAdded: (added: Added[]) => void; onBack: (p: MemberView) => void }) {
  const [people, setPeople] = useState<NewPerson[]>([]), [typed, setTyped] = useState(''), [more, setMore] = useState(false), [standing, setStanding] = useState<Standing>(START), [mailbox, setMailbox] = useState<'mine' | 'team'>('mine'), [busy, setBusy] = useState(false)
  const there = usePeopleInTeam(), google = useConnections().data?.google, { data: models } = useQuery({ queryKey: ['ai', 'models'], queryFn: () => api.get<ModelsView>('/ai/models'), enabled: me.alone }), box = useRef<HTMLInputElement>(null)
  // What stands in the box counts too, so nobody has to press Enter first.
  const all = [...people, ...readPeople(typed)], known = (p: NewPerson) => p.email && (p.email === me.email?.toLowerCase() ? me : there?.find(t => t.email === p.email)), fresh = all.filter(p => !known(p)), names = fresh.map(p => firstName(p.name))
  const take = (text: string) => { const more = readPeople(text).filter(p => !people.some(x => p.email ? x.email === p.email : fold(x.name) === fold(p.name))); if (more.length || !text.trim()) { setPeople([...people, ...more]); setTyped('') } }
  // Only a plan of one's own is meant for one person. A key works for everybody.
  const planOnly = me.alone && !!models?.companies.some(c => c.mode === 'signin') && !models.companies.some(c => c.connected && c.mode !== 'signin') && (standing.role !== 'member' || standing.rights.includes('ai'))
  const add = async () => {
    setBusy(true)
    try {
      const { added, known: old } = await api.post<{ added: { id: string; link: string | null }[]; known: string[] }>('/team', { people: fresh, role: standing.role, sees: standing.sees, ...(standing.role === 'member' && { rights: asRights(standing.rights) }), ...(me.alone && google?.email && { mainMailbox: mailbox }) })
      if (!added.length) throw new Error('They are in your team already')
      const taken = fresh.filter(p => !old.includes(p.email ?? ''))
      onAdded(added.map((a, i) => ({ ...a, name: taken[i].name })))
    } catch (err) { if ((err as ApiError).code !== 'cancelled') showError(err) }
    setBusy(false)
  }
  return (
    <form className="contents" onSubmit={e => { e.preventDefault(); if (typed.trim()) take(typed); else if (fresh.length && !busy) void add() }}>
      <DialogHeader><DialogTitle>Add teammates</DialogTitle><DialogDescription className="sr-only">Type or paste their email addresses</DialogDescription></DialogHeader>
      <div className="space-y-2">
        {people.map((p, i) => { const old = known(p); return (
          <div key={p.email ?? p.name} className="flex items-center gap-2 rounded-lg border p-2">
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white" style={{ background: old ? old.color : COLORS[((there?.length ?? 1) + i) % COLORS.length] }}>{initials(p.name)}</span>
            <div className="min-w-0 flex-1 leading-tight">
              <input aria-label={`Name of ${p.email ?? p.name}`} value={old ? old.name : p.name} readOnly={!!old} onChange={e => setPeople(people.map(x => (x === p ? { ...p, name: e.target.value } : x)))} className="w-full bg-transparent font-medium outline-none" />
              {(p.email || old) && <p className="truncate text-[13px] text-muted-foreground">{old ? (old === me ? 'That is you' : gone(old) ? 'Was in your team before' : 'Already in your team') : p.email}</p>}
            </div>
            {old && gone(old) && <Button type="button" variant="outline" size="xs" onClick={() => onBack(old)}>Bring back</Button>}
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Take ${p.name} off`} className="text-muted-foreground" onClick={() => { setPeople(people.filter(x => x !== p)); box.current?.focus() }}><X /></Button>
          </div>
        ) })}
        <Input
          ref={box} autoFocus aria-label="Email" placeholder={people.length ? 'Another email, or paste a list' : 'Their email, or paste a list'} value={typed}
          // A comma or a line break ends one, the way people type lists.
          onChange={e => (/[,;\n]\s*$/.test(e.target.value) ? take(e.target.value) : setTyped(e.target.value))}
          onPaste={e => { const text = e.clipboardData.getData('text'); if (readPeople(text).length > 1) { e.preventDefault(); take(`${typed} ${text}`) } }}
        />
      </div>
      {more ? <StandingFields me={me} value={standing} onChange={setStanding} />
        : <p className="text-[13px] text-pretty text-muted-foreground">{sentence(names.length > 1 ? 'They' : names[0] ?? 'A teammate', names.length > 1, standing)} <button type="button" className="rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={() => setMore(true)}>Change</button></p>}
      {me.alone && google?.email && (
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <p className="min-w-0 text-pretty"><span className="font-medium wrap-anywhere">{google.email}</span> is</p>
          <Select value={mailbox} onValueChange={v => setMailbox(v as 'mine' | 'team')}><SelectTrigger size="sm" aria-label={`Whose ${google.email} is`} className="shrink-0"><SelectValue /></SelectTrigger><SelectContent align="end"><SelectItem value="mine">Yours</SelectItem><SelectItem value="team">The team's, everybody may answer from it</SelectItem></SelectContent></Select>
        </div>
      )}
      {planOnly && <p className="flex gap-2 rounded-lg bg-muted/60 px-3 py-2 text-[13px] text-pretty text-muted-foreground"><KeyRound className="mt-0.5 size-3.5 shrink-0" /><span>Your AI plan is only for you, and yours goes on as it is. For teammates to use AI, add a key, paid by use. <Link to="/settings/connections#ai" className="font-medium text-foreground underline-offset-4 hover:underline">Add a key</Link></span></p>}
      <DialogFooter><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button><Button type="button" disabled={!fresh.length || busy} onClick={() => void add()}>{busy && <Spinner />}{names.length > 1 ? `Add ${names.length} teammates` : names[0] ? `Add ${names[0]}` : 'Add'}</Button></DialogFooter>
    </form>
  )
}

const copy = (link: string) => navigator.clipboard.writeText(link).then(() => toast.success('Link copied'), () => toast.error('Copy it from the box yourself'))
/** Their links. When the way in was switched on meanwhile, they appear by themselves. */
function Links({ me, added, online, onClose }: { me: Me; added: Added[]; online: boolean; onClose: () => void }) {
  const [links, setLinks] = useState(added), one = links.length === 1 ? links[0] : null, first = one && firstName(one.name), people = usePeopleInTeam(), seen = one && people?.find(p => p.id === one.id)
  useEffect(() => {
    if (!online || links.every(l => l.link)) return
    void Promise.all(links.map(async l => (l.link ? l : { ...l, link: (await api.post<{ link: string }>(`/team/${l.id}/link`)).link }))).then(setLinks, showError)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online])
  const ready = links.every(l => l.link)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{one ? `${one.name} is in your team` : `${links.length} teammates added`}</DialogTitle>
        <DialogDescription className="text-pretty">{ready ? (one ? `Send this link to ${first} and nobody else. It works once, for 7 days.` : 'Send each of them their own link, and nobody else. It works once, for 7 days.')
          : `You can give ${one ? first : 'them'} contacts and tasks right away.`}</DialogDescription>
      </DialogHeader>
      {ready ? <ul className="space-y-2">{links.map(l => <LinkRow key={l.id} {...l} link={l.link!} named={!one} />)}</ul> : <WayIn />}
      <DialogFooter className="sm:justify-between">
        {seen && canSeeAs(me, seen) ? <Button variant="ghost" onClick={() => void seeAs(seen.id)}><Eye />See it as {first}</Button> : <span />}
        <Button variant="outline" onClick={onClose}>Done</Button>
      </DialogFooter>
    </>
  )
}
function LinkRow({ id, name, link, named }: { id: string; name: string; link: string; named: boolean }) {
  const google = useConnections().data?.google, email = usePeopleInTeam()?.find(p => p.id === id)?.email, [sent, setSent] = useState<'no' | 'on its way' | 'yes'>('no')
  const send = () => { setSent('on its way'); api.post(`/team/${id}/link/email`, { link }).then(() => { setSent('yes'); toast.success(`Sent to ${email}`) }, err => { setSent('no'); showError(err) }) }
  return (
    <li className="space-y-2">
      {named && <p className="text-[13px] font-medium">{name}</p>}
      <div className="flex gap-2">
        <Input readOnly aria-label={`Link for ${name}`} value={link} onFocus={e => e.target.select()} className="min-w-0 text-muted-foreground" />
        <Button size={named ? 'icon' : 'default'} variant={named ? 'outline' : 'default'} aria-label="Copy link" onClick={() => void copy(link)}><Copy />{!named && 'Copy link'}</Button>
        {google?.connected && email && <Button size={named ? 'icon' : 'default'} variant="outline" aria-label={`Email it to ${email}`} title={`From ${google.email} to ${email}`} disabled={sent !== 'no'} onClick={send}>{sent === 'on its way' ? <Spinner /> : <Mail />}{!named && (sent === 'yes' ? 'Sent' : 'Email it')}</Button>}
      </div>
    </li>
  )
}
/** A new link for somebody who is there already: to join, or for a new password. */
export function LinkWindow({ id, name, link, joined, onClose }: { id: string; name: string; link: string | null; joined: boolean; onClose: () => void }) {
  const last = useRef(link), first = firstName(name)
  if (link) last.current = link
  return (
    <Dialog open={!!link} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>A new link for {first}</DialogTitle><DialogDescription className="text-pretty">{joined ? `${first} chooses a new password with it, and is signed out everywhere then. It works once, for 24 hours.` : `Send it to ${first} and nobody else. It works once, for 7 days. The one before it has ended.`}{/^http:\/\/localhost/.test(last.current ?? '') && ' It only opens on this computer, for example in a private window.'}</DialogDescription></DialogHeader>
        {last.current && <ul><LinkRow id={id} name={name} link={last.current} named={false} /></ul>}
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
