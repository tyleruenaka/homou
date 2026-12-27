import { useMutation, useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { ChevronRight, CircleAlert, Plus } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { isOwn, type MailboxView } from '@shared/campaigns'
import { cardLink } from '@shared/connections'
import { FIRST_ID } from '@shared/team'
import type { GoogleStatus } from '@shared/views'
import { GoogleLogo } from '@/components/app/brand-logo'
import { PersonAvatar, PersonPicker, usePeople } from '@/components/app/person'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { LIST, mayEdit, patchMailbox, useAsking } from '@/features/mailboxes/data'
import { AskWhose, WhoseMail } from '@/features/mailboxes/whose-mail'
import { api } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { queryClient as qc, useMailboxes, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Lines } from './google-setup'
import { Away, closeSignIn, CopyLine, openGoogle, SignInStatus, useConsole, useGoogle, useOwner } from './google-sign-in'
import { addAddress, connectLines } from './google-steps'

/** What the CRM uses one account for. The same everywhere it is shown. */
export function AccountUses({ account: m }: { account: MailboxView }) {
  // Nobody else is meant to read what somebody wrote before.
  const theirs = !!m.memberId && m.memberId !== FIRST_ID, asks = m.asksWhose && m.syncMail
  return (
    <div className="space-y-4">
      {asks && <AskWhose boxes={[m]} />}
      <Choice label="Bring in its email" hint={theirs ? 'What it sends and receives from now on shows up in your conversations. Everybody who sees a contact can read it with them.' : 'What it sends and receives shows up in your conversations. With people in your contacts, the last 90 days come in too. Replies to automations come in either way.'} checked={m.syncMail} onChange={syncMail => void patchMailbox(m.id, { syncMail })} />
      {!asks && <WhoseMail account={m} />}
      <Choice label={m.main || theirs ? 'Use its calendar' : 'Use its calendar too'} hint={m.calendarAllowed || m.syncCalendar ? 'Appointments can go there, and nobody can book over what is in it.' : 'Appointments can go there, and nobody can book over what is in it. Google asks you to allow it first.'}
        // Google has to be asked in a window of its own, so the switch follows once that is done.
        checked={m.syncCalendar} onChange={syncCalendar => { if (syncCalendar && !m.calendarAllowed) openGoogle({ account: m.id, email: m.email, calendar: true }); else void patchMailbox(m.id, { syncCalendar }) }} />
    </div>
  )
}
export function Choice({ label, hint, checked, disabled, onChange }: { label: string; hint: ReactNode; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const id = useId()
  return (
    <div className="flex items-start gap-4 has-disabled:opacity-50">
      <div className="min-w-0 flex-1"><label htmlFor={id} className="font-medium">{label}</label><p id={`${id}-hint`} className="text-[13px] text-pretty text-muted-foreground">{hint}</p></div>
      <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled} onCheckedChange={onChange} className="mt-0.5 disabled:opacity-100" />
    </div>
  )
}

/** The page that ends signing in every week. */
export function PublishApp() { const at = useConsole(); return <Away href={at('auth/audience')}>Publish your app</Away> }
/** While the Google app is not published, every sign-in ends after a week. */
export const endsText = (m: MailboxView) => (m.endsAt && !m.problem ? `Google signs it out on ${format(m.endsAt, 'MMMM d')}, because your Google app is not published. Publish it, then sign in once more.` : null)

export function Disconnect({ account: m, onDone, className }: { account: MailboxView; onDone?: () => void; className?: string }) {
  const [open, setOpen] = useState(false), [deleteMail, setDeleteMail] = useState(false), me = useMe()
  const { data: mail } = useQuery({ queryKey: ['messages', 'mailbox', m.id], queryFn: () => api.get<{ count: number }>(`/mailboxes/${m.id}/mail`), enabled: open })
  const disconnect = useMutation({
    mutationFn: () => api.del(`/mailboxes/${m.id}?deleteMail=${deleteMail}`),
    onMutate: () => { closeSignIn(); onDone?.() }, onSuccess: () => { qc.setQueryData<MailboxView[]>(LIST, old => old?.filter(x => x.id !== m.id)); toast(`${m.email} is disconnected`) },
  })
  return (
    <AlertDialog open={open} onOpenChange={o => { setOpen(o); setDeleteMail(false) }}>
      <AlertDialogTrigger asChild><Button variant="ghost" size="sm" className={className} disabled={disconnect.isPending}>{disconnect.isPending && <Spinner />}Disconnect</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">Disconnect {m.email}?</AlertDialogTitle>
          <AlertDialogDescription>{m.syncCalendar ? 'Its email and calendar stop syncing' : 'Its email stops coming in'} until you connect it again. Nothing changes at Google.{m.automations > 0 && ` ${plural(m.automations, 'automation uses', 'automations use')} it. People it already wrote to get no more follow-ups.`}</AlertDialogDescription>
        </AlertDialogHeader>
        {!!mail?.count && (!me || me.rights.delete) && (
          <label className="flex gap-3 rounded-md border p-3 text-sm">
            <Checkbox className="mt-0.5" checked={deleteMail} onCheckedChange={v => setDeleteMail(v === true)} />
            <span>Also delete the {plural(mail.count, 'email')} that came in from it<span className="block text-[13px] text-muted-foreground">They stay in Gmail, and so does everything you sent from here.</span></span>
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={deleteMail ? 'destructive' : 'default'} onClick={() => disconnect.mutate()}>{deleteMail ? 'Disconnect and delete' : 'Disconnect'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ---- Whose it is ----

/** Whether you can change it. */
export function useMayEdit() { const me = useMe(); return (m: MailboxView) => mayEdit(me, m) }
/** "Yours", "Kim's" or "The team's". Nothing while you work alone. */
export function Whose({ account: m }: { account: MailboxView }) {
  const { me, by, callIt } = usePeople(), person = by(m.memberId)
  if (!me) return null
  return <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">{person && <PersonAvatar id={person.id} className="size-4" />}{!person ? "The team's" : person.id === me.id ? 'Yours' : `${callIt(person.id)}'s`}</span>
}
/** What is said about a mailbox that is not yours to change: whether it works, and that the team's is there for you too. */
export function useTheirState() { const { callIt } = usePeople(); return (m: MailboxView) => (!m.memberId ? `${m.problem ? 'It does not work right now.' : m.paused ? 'Off for automations. You can write from it by hand.' : 'You can send from it too.'} Owners and admins look after it.` : m.problem ? `${callIt(m.memberId)} has to sign in again, or look at it` : `Connected. Only ${callIt(m.memberId)} can change it.`) }
/** Whose it is and who may send from it. */
export function MailboxPeople({ account: m }: { account: MailboxView }) {
  const me = useMe(), { by, callIt } = usePeople()
  if (!me || me.alone) return null
  const mine = m.memberId === me.id, admin = me.role !== 'member'
  return (
    <div className="space-y-4">
      {admin && (!m.main || me.id === FIRST_ID) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-48 flex-1"><p className="font-medium">Assigned to</p><p className="text-[13px] text-pretty text-muted-foreground">{!m.memberId ? 'Everybody in the team sends from it.' : `${mine ? 'You send' : `${callIt(m.memberId)} sends`} from it.${m.main ? ' Email to someone new goes out from here.' : ''}`}</p></div>
          {/* The main one never becomes a teammate's. */}
          {!m.main ? <PersonPicker value={m.memberId} nobody="The team" aria-label="Assigned to" className="w-48" align="end" onChange={memberId => void patchMailbox(m.id, { memberId, othersSend: false })} />
            : <Button size="sm" variant="outline" onClick={() => void patchMailbox(m.id, { memberId: mine ? null : me.id, othersSend: false })}>{mine ? 'Make it the team\'s' : 'Make it mine'}</Button>}
        </div>
      )}
      {m.memberId && by(m.memberId) && <Choice label="Teammates may send from it" hint="For an address you answer together. Their name stands on what they write." checked={m.othersSend} onChange={othersSend => void patchMailbox(m.id, { othersSend })} />}
    </div>
  )
}

// ---- Your own, on My profile ----

/** Google sends whoever signs in back to the address the CRM was opened with, and has to know that one. Said until it does. */
export function TeamAddress() {
  const { data: google } = useGoogle(), { owner, boss } = useOwner(), page = useConsole(), at = google?.teamUri
  const added = useMutation({ mutationFn: () => api.post<GoogleStatus>('/google/address'), onSuccess: now => { qc.setQueryData(['google', 'status'], now) } })
  if (!at || at.works || !google.app.ready) return null
  if (!owner) return (
    <div className="space-y-2 rounded-lg bg-muted px-3.5 py-3 text-[13px] text-pretty">
      <p>Google has to know this address first, or it says “The request is invalid”. {boss} adds it to the Google app once, for the whole team.</p>
      <CopyLine text={at.url} label="Copy the address" />
    </div>
  )
  const { host } = new URL(at.url), here = google.app.redirectUri === at.url
  return (
    <section aria-label="The address at Google" className="space-y-4 rounded-lg border border-warning/40 bg-warning/5 p-4">
      <div className="flex items-start gap-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 space-y-1 text-pretty">
          <p className="font-medium wrap-anywhere">Tell Google about {host}</p>
          <p className="text-[13px] text-muted-foreground">{here ? 'Your CRM has this address now, and Google does not know it yet. Accounts that are connected go on. No other one can be connected here, and none can sign in again, until you add it.' : 'Your team opens the CRM there. Nobody can connect their own Gmail until Google knows this address too.'} The address that is there already stays.</p>
        </div>
      </div>
      <Away href={page('auth/clients')}>Open the page at Google</Away>
      <Lines lines={addAddress(at.url).lines} />
      <Button size="sm" variant="outline" disabled={added.isPending} onClick={() => added.mutate()}>{added.isPending && <Spinner />}I added it</Button>
    </section>
  )
}
/** The accounts of whoever is looking: connect, sign in again, what each does, whether it works, disconnect. Nobody needs the owner for this. */
export function MyMailboxes() {
  const me = useMe(), { data: google, error } = useGoogle(), { data: all } = useMailboxes(), { owner, boss } = useOwner(), [open, setOpen] = useOpenRow(m => !!me && isOwn(m, me))
  if (error) return <p className="text-muted-foreground">{error.message}</p>
  if (!me || !google || !all) return <Skeleton className="h-24" />
  const mine = all.filter(m => isOwn(m, me)), { app, teamUri } = google, connect = () => openGoogle({ mine: true, calendar: true })
  // Alone the main one is where everyday email goes out from. In a team everybody has one of their own.
  const main = me.alone ? mine.find(m => m.main)?.id : me.mailboxId ?? mine[0]?.id
  const missing = !app.ready ? (owner ? 'Google has to let your Homou in first. You set that up once, in about 15 minutes, and every click is written down there.' : `Google is not set up for this CRM yet. ${boss} does that once, for everybody, under Settings, Connections.`)
    : app.personal && !mine.length ? (owner ? 'Your Google app only lets in the account that made it.' : `The Google app of this CRM only lets in the account that made it. Ask ${boss} for one that lets everyone in. It takes about 15 minutes, once.`) : null
  const unknown = !missing && teamUri?.works === false && app.redirectUri === teamUri.url
  return (
    <section id="mailboxes" className="scroll-mt-6 space-y-4">
      {mine.length > 0 && <ul className="divide-y rounded-lg border">{mine.map(m => <AccountRow key={m.id} account={m} mine several={mine.length > 1} main={main === m.id} open={mine.length === 1 || open === m.id} onOpen={() => setOpen(open === m.id ? null : m.id)} />)}</ul>}
      {unknown && (owner ? <ToSetup text="Google does not know the address of your Homou yet, so nobody can sign in here before you add it there." action="Add the address" /> : <TeamAddress />)}
      <SignInStatus />
      {missing ? <ToSetup text={missing} action={owner && (app.ready ? 'Make another app' : 'Set up Google')} />
        : !mine.length ? (
          <div className="space-y-4 rounded-lg border p-4">
            <div className="flex gap-3"><GoogleLogo className="mt-0.5 size-5 shrink-0" /><p className="min-w-0 flex-1 text-pretty text-muted-foreground">Connect your account at Gmail or Google Workspace. You write from your own address, and your email and your meetings show up in here.{!me.alone && ' Everybody who sees a contact can read your email with them.'}</p></div>
            <Lines lines={connectLines(app.personal, owner)} />
            <Button type="button" size="sm" onClick={connect}>Connect Google</Button>
          </div>
        ) : !app.personal && <Button size="sm" variant="outline" onClick={connect}><Plus />Add another</Button>}
    </section>
  )
}
/** What the owner does once for everybody, on the card of Google. */
const ToSetup = ({ text, action }: { text: string; action: string | false }) => <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3.5 py-3"><GoogleLogo className="size-5 shrink-0" /><p className="min-w-52 flex-1 text-pretty text-muted-foreground">{text}</p>{action && <Button asChild size="sm" variant="outline"><Link to={cardLink('google')}>{action}</Link></Button>}</div>

/** Which account of those that are `here` is open. One that was just connected opens by itself, because it asks something. */
export function useOpenRow(here: (m: MailboxView) => boolean) {
  const [open, setOpen] = useState<string | null>(null), asking = useAsking().find(here)?.id
  useEffect(() => { if (asking) setOpen(asking) }, [asking])
  return [open, setOpen] as const
}
/** One account and everything about it, on My profile and among the shared ones. `mine`: it is the own one of whoever looks. */
export function AccountRow({ account: m, mine = false, several, main, open, onOpen }: { account: MailboxView; mine?: boolean; several: boolean; main: boolean; open: boolean; onOpen: () => void }) {
  const me = useMe(), { owner } = useOwner(), test = useMutation({ mutationFn: () => api.post<MailboxView>(`/mailboxes/${m.id}/check`), onSuccess: saved => { qc.setQueryData<MailboxView[]>(LIST, old => old?.map(x => (x.id === m.id ? saved : x))); if (!saved.problem) toast.success('It works. Google answered just now.') } })
  const own = mine && !me?.alone, prefer = useMutation({ mutationFn: async () => { if (own) await api.patch('/me', { mailboxId: m.id }); else await patchMailbox(m.id, { main: true }) } })
  const text = m.problem ?? endsText(m) ?? (m.importing ? 'Bringing in the last 90 days of email' : [m.syncMail && 'Email', m.syncCalendar && 'calendar'].filter(Boolean).join(' and ').replace(/^c/, 'C') || 'Only sends')
  return (
    <li>
      <div className={cn('relative flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5', several && 'hover:bg-muted/40')}>
        <GoogleLogo className="size-5 shrink-0" />
        <div className="min-w-44 flex-1">
          <p className="flex min-w-0 items-center gap-2">
            {several ? <button type="button" aria-expanded={open} onClick={onOpen} title={m.email} className="truncate font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{m.email}</button> : <span className="truncate font-medium" title={m.email}>{m.email}</span>}
            {several && main && <span className="shrink-0 rounded-md bg-muted px-1.5 text-xs leading-5 text-muted-foreground" title={own ? 'Your email to someone new goes out from here' : 'Email to someone new goes out from here'}>Main</span>}
          </p>
          <p className="flex items-start gap-1.5 text-[13px] text-pretty text-muted-foreground"><span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', m.problem ? 'bg-destructive' : m.endsAt ? 'bg-warning' : 'bg-success')} />{text}</p>
        </div>
        {(m.fix || m.endsAt) && <div className="relative z-10 flex flex-wrap gap-2">
          {owner && m.endsAt && <PublishApp />}
          {m.fix === 'sign_in' || (m.endsAt && !m.fix) ? <Button size="sm" variant={m.fix ? 'default' : 'outline'} onClick={() => openGoogle({ account: m.id, email: m.email, mine })}>Sign in again</Button> : m.fix && owner ? <Away href={m.fix.url}>{m.fix.label}</Away> : null}
        </div>}
        {several && <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />}
      </div>
      {open && (
        <div className="space-y-4 border-t px-3.5 py-4">
          <AccountUses account={m} />
          <MailboxPeople account={m} />
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <p className="w-full text-[13px] text-muted-foreground sm:mr-auto sm:w-auto">{m.lastSyncAt ? `Last checked ${ago(m.lastSyncAt)}` : 'Not checked yet'}</p>
            {several && !main && <Button size="sm" variant="ghost" title={own ? 'Your email to someone new goes out from the main one' : 'Email to someone new goes out from the main one'} disabled={prefer.isPending} onClick={() => prefer.mutate()}>Make it the main one</Button>}
            <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending && <Spinner />}Test it</Button>
            <Disconnect account={m} />
          </div>
        </div>
      )}
    </li>
  )
}
