import { useQuery } from '@tanstack/react-query'
import { Check, ChevronRight, ListChecks, ListPlus, Mail, Plus, X } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import type { MailboxView } from '@shared/campaigns'
import { GoogleLogo } from '@/components/app/brand-logo'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useMayEdit, useTheirState, Whose } from '@/features/settings/google-account'
import { GoogleSetup, NewSecret } from '@/features/settings/google-setup'
import { domainOf, isPersonal, openGoogle, SignInStatus, useGoogle, useOwner, useSignIn, WorkspaceDialog } from '@/features/settings/google-sign-in'
import { Rate } from '@/features/workflows/parts'
import { useNow } from '@/hooks/use-now'
import { useSearchParams } from '@/hooks/use-search-params'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient as qc, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { LIST, patchMailbox, useAsking } from './data'
import { Chip, tagsOf } from './mailbox-parts'
import { MailboxSheet, ManySheet, SignInAgain } from './mailbox-sheet'
import { DOT, offText, stateOf } from './mailbox-state'
import { Protection } from './protection'
import { AskWhose } from './whose-mail'

const WANTED = ['mailboxes', 'wanted']
const saveWanted = (emails: string[]) => { qc.setQueryData(WANTED, emails); return api.put<string[]>('/mailboxes/wanted', { emails }).then(saved => { qc.setQueryData(WANTED, saved); return saved }, err => { putBack('mailboxes')(err); return null }) }

export function MailboxesTab() {
  useNow()
  const { data: mailboxes, error, refetch } = useQuery({ queryKey: LIST, queryFn: () => api.get<MailboxView[]>('/mailboxes'), refetchInterval: 60_000 })
  const { data: wanted } = useQuery({ queryKey: WANTED, queryFn: () => api.get<string[]>('/mailboxes/wanted') }), { data: google } = useGoogle(), signIn = useSignIn()
  const { data: today, isPending: counting } = useQuery({ queryKey: ['mailboxes', 'today'], queryFn: () => api.get<{ text: string }>('/mailboxes/today'), refetchInterval: 60_000 })
  const [params, setParams] = useSearchParams(), openId = params.get('box'), tag = params.get('tag')
  /** Null when nobody is being picked. */
  const [picked, setPicked] = useState<string[] | null>(null), [editing, setEditing] = useState(false)
  const [making, setMaking] = useState(false), [pasting, setPasting] = useState(false), [allow, setAllow] = useState<string | null>(null)
  // The team's mailboxes are for owners and admins, the Google app for the owner. Somebody else's own is only shown.
  const me = useMe(), admin = !me || me.alone || me.role !== 'member', { owner, boss } = useOwner(), may = useMayEdit(), asking = useAsking()
  const go = (key: 'box' | 'tag', value: string | null, replace = !value) => setParams(prev => { const p = new URLSearchParams(prev); if (value) p.set(key, value); else p.delete(key); return p }, { replace })

  if (error && !mailboxes) return <EmptyState icon={Mail} title="Mailboxes did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  // The line on top can be two lines long, and what is below it must not move once it is there.
  if (!mailboxes || !google || !wanted || (mailboxes.length > 0 && counting)) return <div className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>
  const { app } = google, none = !mailboxes.length && !wanted.length, closed = app.ready && app.personal
  // Without an app nothing can be added. One that only lets in its maker does not help here either.
  const guide = owner && (making || (!app.ready && !mailboxes.length))
  const tags = tagsOf(mailboxes), only = tags.find(t => t === tag), shown = only ? mailboxes.filter(m => m.tags.includes(only)) : mailboxes, open = shown.filter(may)
  const chosen = mailboxes.filter(m => picked?.includes(m.id)), toggle = (id: string) => setPicked(old => (old?.includes(id) ? old.filter(x => x !== id) : [...old ?? [], id]))
  // Whoever just connected one most likely has more, so the next one is one click away.
  const done = signIn?.view.state === 'connected', missing = wanted.find(e => e !== signIn?.view.email)
  const add = () => (closed && owner ? setMaking(true) : openGoogle())
  const next = <Button autoFocus size="sm" onClick={() => (missing ? openGoogle({ email: missing }) : add())}>{missing ? <span className="max-w-56 truncate">Connect {missing}</span> : 'Add another'}</Button>
  return (
    <div className="@container space-y-5">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        {picked ? (
          <>
            <label className="flex min-w-40 flex-1 items-center gap-3 pl-3"><Checkbox checked={open.length > 0 && open.every(m => picked.includes(m.id))} onCheckedChange={v => setPicked(v === true ? open.map(m => m.id) : [])} aria-label="Pick all" /><span className="tabular-nums">{chosen.length ? `${chosen.length} picked` : 'Pick the ones to change'}</span></label>
            <div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setPicked(null)}>Cancel</Button><Button size="sm" disabled={!chosen.length} onClick={() => setEditing(true)}>{chosen.length ? `Edit ${plural(chosen.length, 'mailbox', 'mailboxes')}` : 'Edit'}</Button></div>
          </>
        ) : (
          <>
            <p className="min-w-56 flex-1 text-pretty text-muted-foreground">{!mailboxes.length ? 'Automations send from your own Google mailboxes, one email at a time.' : today?.text ?? '\u00a0'}</p>
            {app.ready && !guide && !none && (
              <div className="flex flex-wrap gap-2">
                {admin && mailboxes.filter(may).length > 1 && <Button size="sm" variant="ghost" className="max-sm:px-2 max-sm:[&_svg]:hidden" onClick={() => setPicked([])}><ListChecks />Edit several</Button>}
                {admin && !closed && <Button size="sm" variant="ghost" className="max-sm:px-2 max-sm:[&_svg]:hidden" onClick={() => setPasting(true)}><ListPlus />Paste a list</Button>}
                <Button size="sm" variant={done || missing ? 'outline' : 'default'} onClick={add}><Plus />{admin ? 'Add mailbox' : 'Add yours'}</Button>
              </div>
            )}
          </>
        )}
      </div>

      {!owner && (!app.ready || closed) && <p className="rounded-lg border px-4 py-3 text-pretty text-muted-foreground">{app.ready ? `The Google app of this CRM only lets in the account that made it. Ask ${boss} for one that lets everyone in.` : `Google has to be set up first. ${boss} does that once, for everybody, under Settings, Connections.`}</p>}
      {owner && !app.ready && mailboxes.length > 0 && !making && <NewSecret app={app} onReplace={() => setMaking(true)} />}
      <SignInStatus next={next} />
      <AskWhose boxes={asking} />
      {guide && (
        <section className="rounded-lg border p-4 md:p-5">
          <h2 className="mb-1 font-medium">{closed ? 'Make an app that lets everyone in' : making ? 'Make another Google app' : 'First, make your Google app'}</h2>
          {closed && <p className="mb-3 text-pretty text-muted-foreground">The one you have only lets in the account that made it. What is connected keeps working.</p>}
          <GoogleSetup key={app.clientId} app={app} replace={making} onDone={() => setMaking(false)} onCancel={making ? () => setMaking(false) : undefined} />
        </section>
      )}
      {tags.length > 0 && (
        <div role="group" aria-label="Show mailboxes with a tag" className="flex flex-wrap gap-1.5">
          {[null, ...tags].map(t => <Button key={t ?? ''} size="xs" variant={(only ?? null) === t ? 'secondary' : 'ghost'} aria-pressed={(only ?? null) === t} className={cn('max-w-48', (only ?? null) !== t && 'text-muted-foreground')} onClick={() => go('tag', t, true)}><span className="truncate">{t ?? 'All'}</span></Button>)}
        </div>
      )}
      {!none && <List mailboxes={shown} wanted={only || !admin ? [] : wanted} picked={picked} onPick={toggle} onOpen={id => go('box', id)} onAllow={setAllow} canAdd={app.ready && !closed} />}
      {none && app.ready && !guide && (owner || !closed) && (
        <EmptyState icon={GoogleLogo} title="Add your first mailbox" description={closed ? 'Your Google app only lets in the account that made it. Make one that lets everyone in, and add as many mailboxes as you like.' : 'Pick the account at Google and choose Allow. Do that once for each address, from as many Workspaces as you like.'} className="rounded-lg border border-dashed py-10 md:py-10">
          <div className="flex flex-wrap justify-center gap-2"><Button size="sm" onClick={add}>{closed ? 'Make another app' : <><Plus />Add mailbox</>}</Button>{admin && !closed && <Button size="sm" variant="outline" onClick={() => setPasting(true)}><ListPlus />Paste a list</Button>}</div>
        </EmptyState>
      )}

      {!none && admin && <Protection />}

      <div className="max-w-2xl space-y-2 text-[13px] text-pretty text-muted-foreground">
        <p>Google allows apps to send bulk email only to people who agreed to get it, and may limit or close accounts that send unwanted mail. Keep the daily numbers low and your lists clean.</p>
        <p>Google does not let an app like this one run a warm-up network, so new mailboxes start slowly instead. Mail from a warm-up tool you use elsewhere stays out of the CRM.</p>
      </div>

      <MailboxSheet mailbox={mailboxes.find(m => m.id === openId && may(m))} open={!!openId} onClose={() => go('box', null)} />
      <ManySheet mailboxes={chosen} open={editing} onClose={() => { setEditing(false); setPicked(null) }} />
      <PasteList open={pasting} onOpenChange={setPasting} wanted={wanted} mailboxes={mailboxes} />
      <WorkspaceDialog domain={allow ?? undefined} open={allow !== null} onOpenChange={o => { if (!o) setAllow(null) }} />
    </div>
  )
}

/** Many at once: everything that looks like an address is kept, whatever is around it. */
function PasteList({ open, onOpenChange, wanted, mailboxes }: { open: boolean; onOpenChange: (open: boolean) => void; wanted: string[]; mailboxes: MailboxView[] }) {
  const [text, setText] = useState(''), id = useId()
  const found = [...new Set((text.toLowerCase().match(/[^\s@,;:<>()"']+@[^\s@,;:<>()"']+\.[a-z0-9-]{2,}/g) ?? []))], here = new Set([...mailboxes.map(m => m.email), ...wanted]), fresh = found.filter(e => !here.has(e))
  const add = () => { if (!fresh.length) return; onOpenChange(false); setText(''); void saveWanted([...wanted, ...fresh]) }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Paste your addresses</DialogTitle><DialogDescription>Each one gets its own Connect button, with the right account picked at Google.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); add() }}>
          <div className="space-y-1.5">
            <label htmlFor={id} className="sr-only">Addresses</label>
            <Textarea id={id} autoFocus rows={7} spellCheck={false} className="max-h-[40svh]" placeholder={'sam@example.com\nkim@example.org'} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add() } }} />
            <p className="min-h-5 text-[13px] text-muted-foreground">{text.trim() && (!found.length ? 'No addresses in there yet.' : `${plural(fresh.length, 'new address', 'new addresses')}${found.length > fresh.length ? `, ${found.length - fresh.length} here already` : ''}.`)}</p>
          </div>
          <DialogFooter><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={!fresh.length}>Add to the list</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---- The list ----

const COLUMNS = 'grid grid-cols-[1.75rem_minmax(0,1fr)_auto_1rem] items-center gap-x-3 @3xl:grid-cols-[1.75rem_minmax(0,1fr)_7rem_5.5rem_4.5rem_4.5rem_1rem] @3xl:gap-x-5 @7xl:grid-cols-[1.75rem_4fr_repeat(4,1fr)_1rem]'
type Picking = { /** Null when nobody is being picked. */ picked: string[] | null; onPick: (id: string) => void }
function List({ mailboxes, wanted, picked, onPick, onOpen, onAllow, canAdd }: Picking & { mailboxes: MailboxView[]; wanted: string[]; onOpen: (id: string) => void; onAllow: (domain: string) => void; canAdd: boolean }) {
  // The domain with the main account first, then the way they were added.
  const domains = [...new Set([...mailboxes.map(m => m.email), ...wanted].map(domainOf))], grouped = domains.length > 1 || wanted.length > 0
  return (
    <div>
      {mailboxes.length > 0 && <div className={cn(COLUMNS, 'px-3 pb-2 text-xs text-muted-foreground @max-3xl:hidden')}><span title="Automations send from it">{picked ? '' : 'On'}</span><span>Address</span><span>Today</span><span className="text-right">Sent, 30 days</span><span className="text-right" title="Last 30 days">Replied</span><span className="text-right" title="Last 30 days">Bounced</span></div>}
      <div className="space-y-4">
        {domains.map(domain => {
          const mine = mailboxes.filter(m => domainOf(m.email) === domain), works = mine.some(m => m.connected && m.fix !== 'sign_in')
          return (
            <section key={domain} aria-label={domain}>
              {grouped && (
                <div className="flex min-h-7 items-center gap-2 px-3 pb-1.5 text-[13px]">
                  <h3 className="truncate font-medium" title={domain}>{domain}</h3>
                  {works ? <span className="flex shrink-0 items-center gap-1 text-muted-foreground"><Check className="size-3.5 text-success" />Sign-in works</span> : !mine.length && <span className="shrink-0 text-muted-foreground">Not tried yet</span>}
                  {!works && !isPersonal(domain) && <Button size="xs" variant="ghost" className="-my-1 ml-auto text-muted-foreground" title="For when Google blocks your app there" onClick={() => onAllow(domain)}>Blocked by Google?</Button>}
                </div>
              )}
              <ul className="divide-y rounded-lg border">
                {mine.map(m => <Row key={m.id} mailbox={m} picked={picked} onPick={onPick} onOpen={onOpen} />)}
                {wanted.filter(e => domainOf(e) === domain).map(email => (
                  <li key={email} className="flex items-center gap-3 py-2 pr-2 pl-3">
                    <span aria-hidden className="grid w-7 shrink-0 place-items-center"><Mail className="size-4 text-muted-foreground/60" /></span>
                    <div className="min-w-0 flex-1 @3xl:pl-2"><p className="truncate" title={email}>{email}</p><p className="text-[13px] text-muted-foreground">Not connected yet</p></div>
                    <Button size="sm" variant="outline" disabled={!canAdd} aria-label={`Connect ${email}`} onClick={() => openGoogle({ email })}>Connect</Button>
                    <Button size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label={`Take ${email} off the list`} title="Take off the list" onClick={() => { void saveWanted(wanted.filter(x => x !== email)); toast(`${email} is off the list`, { action: { label: 'Undo', onClick: () => void saveWanted(wanted) } }) }}><X /></Button>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </div>
  )
}
function Row({ mailbox: m, picked, onPick, onOpen }: Picking & { mailbox: MailboxView; onOpen: (id: string) => void }) {
  const may = useMayEdit()(m), theirs = useTheirState(), { tone, text } = may ? stateOf(m) : { tone: m.problem ? 'bad' as const : 'good' as const, text: theirs(m) }, { sent, replied, bounced } = m.stats30d
  return (
    <li className={cn(COLUMNS, 'relative px-3 py-2.5', may && 'hover:bg-muted/40')}>
      {!may ? <span /> : picked ? <Checkbox className="relative z-10" aria-label={`Pick ${m.email}`} checked={picked.includes(m.id)} onCheckedChange={() => onPick(m.id)} />
        : <Switch size="sm" className="relative z-10" aria-label={`Automations send from ${m.email}`} title={offText(m)} checked={!m.paused} onCheckedChange={on => void patchMailbox(m.id, { paused: !on, pausedReason: null, ...(on && { restUntil: null }) })} />}
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-2">{!may ? <span title={m.email} className="truncate font-medium">{m.email}</span> : <button type="button" onClick={() => (picked ? onPick(m.id) : onOpen(m.id))} tabIndex={picked ? -1 : undefined} title={m.email} className="truncate font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{m.email}</button>}<Whose account={m} />{m.main && <span className="shrink-0 rounded-md bg-muted px-1.5 text-xs leading-5 text-muted-foreground" title="Everyday email to someone new goes out from here">Main</span>}{m.tags.length > 0 && <span className="flex min-w-0 shrink-[99] items-center gap-1.5 @max-3xl:hidden" title={m.tags.join(', ')}>{m.tags.slice(0, 2).map(t => <Chip key={t}>{t}</Chip>)}{m.tags.length > 2 && <span className="shrink-0 text-xs text-muted-foreground">+{m.tags.length - 2}</span>}</span>}</p>
        <p className="flex min-w-0 items-start gap-1.5 text-[13px] text-muted-foreground" title={text}><span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', DOT[tone])} /><span className="line-clamp-2 text-pretty">{text}</span></p>
        {may && <SignInAgain mailbox={m} size="xs" className="relative z-10 mt-1.5 ml-3" />}
      </div>
      <Today mailbox={m} />
      <span className={cn('text-right tabular-nums @max-3xl:hidden', !sent && 'text-muted-foreground')}>{sent.toLocaleString()}</span>
      <Rate n={replied} of={sent} className="text-right @max-3xl:hidden" />
      <Rate n={bounced} of={sent} className="text-right @max-3xl:hidden" />
      {picked || !may ? <span /> : <ChevronRight className="size-4 text-muted-foreground" />}
    </li>
  )
}
function Today({ mailbox: m }: { mailbox: MailboxView }) {
  const off = m.paused || !!m.problem
  return (
    <span className={cn('text-right whitespace-nowrap tabular-nums @3xl:text-left', off && 'text-muted-foreground')}>
      <span aria-label={`${m.sentToday} of ${m.limitToday} sent today`}>{m.sentToday}<span className="text-muted-foreground"> of {m.limitToday}</span></span>
      <span aria-hidden className="mt-1 block h-1 w-16 overflow-hidden rounded-full bg-muted @3xl:w-full"><span className={cn('block h-full rounded-full transition-[width] duration-500', off ? 'bg-muted-foreground/40' : 'bg-brand')} style={{ width: `${Math.min(100, (m.sentToday / Math.max(1, m.limitToday)) * 100)}%` }} /></span>
    </span>
  )
}
