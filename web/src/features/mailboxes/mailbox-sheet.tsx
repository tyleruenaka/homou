import { useMutation } from '@tanstack/react-query'
import { Check, ChevronDown, TriangleAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { boxesOf, DEFAULT_EMAIL, type Landed, type MailboxView } from '@shared/campaigns'
import { FIRST_ID } from '@shared/team'
import type { WorkflowSummary } from '@shared/views'
import { emailSteps, wordingLetter, wordingsOf } from '@shared/workflows'
import { FieldInput } from '@/components/app/field-input'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Signature } from '@/features/settings/business'
import { AccountUses, Choice, Disconnect, MailboxPeople, PublishApp } from '@/features/settings/google-account'
import { Away, CopyLine, openGoogle, SignInStatus, useSignIn } from '@/features/settings/google-sign-in'
import { useWorkflows } from '@/features/workflows/data'
import { api } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { putBack, queryClient as qc, useAccount, useMailboxes } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { LIST, patchMailbox } from './data'
import { Amount, Block, Chip, Field, tagsOf, Toggle, Words } from './mailbox-parts'
import { DOT, offText, stateOf } from './mailbox-state'

/** Keeps the content in place while the sheet slides out. */
function Side<T>({ of, open, onClose, children }: { of: T | undefined; open: boolean; onClose: () => void; children: (of: T) => ReactNode }) {
  const [last, setLast] = useState(of)
  useEffect(() => { if (of) setLast(of) }, [of])
  const shown = of ?? last
  return (
    <Sheet open={open && !!shown} onOpenChange={o => { if (!o) { (document.activeElement as HTMLElement | null)?.blur(); onClose() } }}>
      <SheetContent className="w-full gap-0 overflow-y-auto outline-none duration-200! sm:max-w-lg" onOpenAutoFocus={e => e.preventDefault()}>{shown && children(shown)}</SheetContent>
    </Sheet>
  )
}
export const MailboxSheet = ({ mailbox, open, onClose }: { mailbox: MailboxView | undefined; open: boolean; onClose: () => void }) => <Side of={mailbox} open={open} onClose={onClose}>{m => <Editor key={m.id} mailbox={m} onClose={onClose} />}</Side>
export const ManySheet = ({ mailboxes, open, onClose }: { mailboxes: MailboxView[]; open: boolean; onClose: () => void }) => <Side of={mailboxes.length ? mailboxes : undefined} open={open} onClose={onClose}>{all => <Many mailboxes={all} onClose={onClose} />}</Side>

// ---- One ----

export function SignInAgain({ mailbox: m, size, className }: { mailbox: MailboxView; size: 'xs' | 'sm'; className?: string }) {
  if (m.fix !== 'sign_in' && (m.fix || !m.endsAt)) return null
  return <div className={cn('flex flex-wrap gap-2', className)}>{m.endsAt && <PublishApp />}<Button size={size} variant={size === 'sm' && m.fix ? 'default' : 'outline'} onClick={() => openGoogle({ account: m.id, email: m.email })}>Sign in again</Button></div>
}
function Editor({ mailbox: m, onClose }: { mailbox: MailboxView; onClose: () => void }) {
  const { data: account } = useAccount(), signIn = useSignIn(), { data: all = [] } = useMailboxes()
  // A teammate's own shows their name and signature until it gets others.
  const person = usePeople().by(m.memberId), set = (patch: Partial<MailboxView>) => void patchMailbox(m.id, patch), { tone, text } = stateOf(m), { sent, replied, bounced } = m.stats30d
  // What needs doing comes first. It stays where it was once it is done.
  const [toFix] = useState(!!m.dns && !(m.dns.spf && m.dns.dkim && m.dns.dmarc && m.dns.mx)), rests = !m.paused && !m.problem && (m.restUntil ?? 0) > Date.now()
  const [more, setMore] = useState(m.skipWords.length > 0 || m.importDays > 0)
  return (
    <>
      <header className="border-b px-5 py-4">
        <SheetTitle className="truncate pr-8" title={m.email}>{m.email}</SheetTitle>
        <SheetDescription className="mt-0.5 flex items-start gap-1.5 pr-6 text-[13px]"><span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', DOT[tone])} /><span className="text-pretty">{text}</span></SheetDescription>
        <SignInAgain mailbox={m} size="sm" className="mt-3" />
        {m.fix && m.fix !== 'sign_in' && <div className="mt-3"><Away href={m.fix.url}>{m.fix.label}</Away></div>}
        {!m.problem && ((m.paused && m.pausedReason) || rests) && <Button size="sm" variant="outline" className="mt-3" onClick={() => set({ paused: false, pausedReason: null, restUntil: null })}>{rests ? 'Try again now' : 'Carry on'}</Button>}
      </header>
      <div className="space-y-8 px-5 py-5">
        {signIn?.account === m.id && <SignInStatus />}
        <dl className="grid grid-cols-3 divide-x rounded-lg border">
          <Count label="Sent in 30 days">{sent.toLocaleString()}</Count><Count label="Replied">{replied.toLocaleString()}</Count><Count label="Bounced">{bounced.toLocaleString()}</Count>
        </dl>
        {toFix && <Delivery mailbox={m} />}
        <Block title="Sender" note="What people see when an email comes from here.">
          <Field label="Name">{id => <FieldInput id={id} kind="text" value={m.name} placeholder={person?.name || account?.ownerName || 'Your name'} onChange={v => set({ name: (v ?? '').trim() })} />}</Field>
          <SignatureField mailbox={m} set={set} />
          <Field label="Replies go to" hint={m.answersLost ? <span className="text-warning">This address is not connected here, so its replies cannot be counted. People who reply still get your follow-ups.</span> : m.replyTo ? 'Replies are read there and counted for this mailbox.' : 'Leave it empty to get them right here.'}>{id => <FieldInput id={id} kind="email" value={m.replyTo} placeholder={m.email} onChange={v => set({ replyTo: v?.trim().toLowerCase() || null, answersLost: false })} />}</Field>
        </Block>
        <Block title="Emails from automations" note={`Emails you write by hand are not limited.${m.otherToday ? ` ${plural(m.otherToday, 'other email')} went out from here today.` : ''}`}>
          <Toggle label="Automations send from here" checked={!m.paused} onChange={on => set({ paused: !on, pausedReason: null, ...(on && { restUntil: null }) })} hint={<>{m.automations ? `${plural(m.automations, 'automation uses', 'automations use')} it.` : 'No automation uses it yet. You pick mailboxes in its settings.'}<span className="mt-1 block">{offText(m)}</span></>} />
          <Field label="Most a day" hint={m.dailyLimit > 50 ? 'More than 50 a day from one address often ends up in spam. Adding a mailbox is safer.' : '30 to 50 is safe for a mailbox that has been in use for a while.'}>{id => <Amount id={id} value={m.dailyLimit} min={1} max={500} unit="emails" onSave={dailyLimit => set({ dailyLimit })} />}</Field>
          <Toggle label="Start slowly" checked={m.rampUp} onChange={rampUp => set({ rampUp })} hint={rampText(m)} />
          {m.rampUp && (
            <div className="flex flex-wrap gap-4">
              <Field label="On the first day">{id => <Amount id={id} value={m.rampStart} min={1} max={500} unit="emails" onSave={rampStart => set({ rampStart })} />}</Field>
              <Field label="More each day it sends">{id => <Amount id={id} value={m.rampStep} min={1} max={100} unit="emails" onSave={rampStep => set({ rampStep })} />}</Field>
            </div>
          )}
          <Pause gapMin={m.gapMin} gapExtra={m.gapExtra} set={set} />
        </Block>
        <Block title="Tags" note="To find mailboxes again, and to pick them for an automation together."><Words label="Add a tag" value={m.tags} placeholder="Add a tag, such as sales" ideas={tagsOf(all)} onChange={tags => set({ tags })} /></Block>
        <InboxCheck mailbox={m} all={all} />
        {!toFix && <Delivery mailbox={m} />}
        <Block title="In the CRM" note={m.main ? 'Everyday email to someone new goes out from here.' : 'Replies always go out from the address people wrote to.'} action={!m.main && (!m.memberId || m.memberId === FIRST_ID) && <Button variant="outline" size="sm" title="Everyday email to someone new goes out from the main one" onClick={() => void patchMailbox(m.id, { main: true })}>Make it the main one</Button>}><MailboxPeople account={m} /><AccountUses account={m} />
          {m.syncMail && (
            <Collapsible open={more} onOpenChange={setMore}>
              <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground"><ChevronDown className={cn('transition-transform', more && 'rotate-180')} />More options</Button></CollapsibleTrigger>
              <CollapsibleContent className="space-y-4 pt-3">
                {!m.main && m.newContactsFromMail && <Choice label="Also the 30 days before it was added" checked={m.importDays > 0} onChange={on => set({ importDays: on ? 30 : 0 })} hint="Brings in older email with people who are not in the CRM yet." />}
                <Field label="Skip emails that contain" hint="For the code a warm-up tool puts in its emails. The CRM adds one by itself when many strangers use the same.">{id => <Words id={id} value={m.skipWords} max={100} placeholder="Add a word or code" onChange={skipWords => set({ skipWords })} />}</Field>
              </CollapsibleContent>
            </Collapsible>
          )}
        </Block>
      </div>
      <footer className="mt-auto flex items-center gap-2 border-t px-5 py-3">
        <p className="mr-auto text-[13px] text-muted-foreground">{m.lastSyncAt ? `New mail checked ${ago(m.lastSyncAt)}` : 'Not checked yet'}</p>
        <Disconnect account={m} onDone={onClose} />
      </footer>
    </>
  )
}
const Count = ({ label, children }: { label: string; children: ReactNode }) => <div className="flex flex-col-reverse px-3 py-2.5" title="Emails from automations in the last 30 days"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-medium tabular-nums">{children}</dd></div>
function Pause({ gapMin, gapExtra, set }: { gapMin: number | null; gapExtra: number | null; set: (patch: { gapMin?: number; gapExtra?: number }) => void }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-4">
        <Field label="Between two emails at least">{id => <Amount id={id} value={gapMin} placeholder="Differs" min={1} max={240} unit="minutes" className="w-44" onSave={gapMin => set({ gapMin })} />}</Field>
        <Field label="And at random up to">{id => <Amount id={id} value={gapExtra} placeholder="Differs" min={0} max={240} unit="minutes more" className="w-48" onSave={gapExtra => set({ gapExtra })} />}</Field>
      </div>
      {gapMin !== null && gapExtra !== null && <p className="text-[13px] text-pretty text-muted-foreground">{gapExtra ? `Every ${gapMin} to ${gapMin + gapExtra} minutes, different each time, the way a person writes.` : `Always ${gapMin} ${gapMin === 1 ? 'minute' : 'minutes'} apart. A random extra looks more like a person.`}</p>}
    </div>
  )
}
function rampText(m: MailboxView) {
  if (!m.rampUp) return `It may send all ${m.dailyLimit} on the first day. Only do this with a mailbox that already sends a lot.`
  if (m.limitToday >= m.dailyLimit) return 'It has reached its full number.'
  const days = Math.ceil((m.dailyLimit - m.limitToday) / m.rampStep)
  return `Up to ${m.limitToday} today, and all ${m.dailyLimit} after ${plural(days, 'more day', 'more days')} of sending to people on a list. Other days do not count, so a break changes nothing.`
}
function SignatureField({ mailbox: m, set }: { mailbox: MailboxView; set: (patch: Partial<MailboxView>) => void }) {
  if (m.signature === null) return (
    <div className="flex items-start gap-4"><div className="min-w-0 flex-1"><p className="text-[13px] font-medium">Signature</p><p className="text-[13px] text-pretty text-muted-foreground">Uses <Link to="/settings/profile#signature" className="text-foreground underline-offset-4 hover:underline">your usual one</Link>.</p></div><Button variant="outline" size="sm" onClick={() => set({ signature: '' })}>Use another</Button></div>
  )
  return (
    <div className="space-y-1.5">
      <div className="flex items-center"><p className="flex-1 text-[13px] font-medium">Signature</p><Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => set({ signature: null })}>Use my usual one</Button></div>
      <Signature value={m.signature} onSave={signature => set({ signature: signature.replace(/<(?!img)[^>]*>|&nbsp;/g, '').trim() ? signature : '' })} />
      {!m.signature && <p className="text-[13px] text-muted-foreground">Empty means no signature.</p>}
    </div>
  )
}

// ---- Many ----

type Patch = Partial<Pick<MailboxView, 'name' | 'paused' | 'dailyLimit' | 'rampUp' | 'rampStart' | 'rampStep' | 'gapMin' | 'gapExtra' | 'replyTo'>>
const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase()
/** Shown first and saved for all of them. Undo gives each one back what it had. */
async function patchMany(boxes: MailboxView[], patch: Patch, tags: { addTags?: string[]; removeTags?: string[] } = {}) {
  const ids = boxes.map(m => m.id), { addTags = [], removeTags = [] } = tags, tagged = addTags.length + removeTags.length > 0
  await qc.cancelQueries({ queryKey: LIST })
  qc.setQueryData<MailboxView[]>(LIST, old => old?.map(m => (!ids.includes(m.id) ? m : { ...m, ...patch, ...(patch.paused !== undefined && { pausedReason: null }), ...(tagged && { tags: [...m.tags.filter(t => !removeTags.some(same(t))), ...addTags.filter(t => !m.tags.some(same(t)))] }) })))
  try { qc.setQueryData(LIST, await api.patch<MailboxView[]>('/mailboxes', { ids, patch: { ...patch, ...tags } })) } catch (err) { return putBack('mailboxes')(err) }
  const before = (m: MailboxView) => Object.fromEntries([...Object.keys(patch), ...(tagged ? ['tags'] : [])].map(k => [k, m[k as keyof MailboxView]]))
  toast(`Changed for ${plural(boxes.length, 'mailbox', 'mailboxes')}`, { id: 'many-mailboxes', action: { label: 'Undo', onClick: () => void Promise.all(boxes.map(m => api.patch(`/mailboxes/${m.id}`, before(m)))).catch(putBack('mailboxes')) } })
}
function Many({ mailboxes: all, onClose }: { mailboxes: MailboxView[]; onClose: () => void }) {
  const { data: every = [] } = useMailboxes(), set = (patch: Patch) => void patchMany(all, patch)
  /** What they have in common, or null when it differs. */
  const shared = <K extends keyof MailboxView>(key: K): MailboxView[K] | null => (all.every(m => m[key] === all[0][key]) ? all[0][key] : null)
  const some = (n: number, yes: string, no: string) => (n === all.length ? yes : n ? `On for ${n} of ${all.length}.` : no), on = all.filter(m => !m.paused).length, slow = all.filter(m => m.rampUp).length
  const tags = tagsOf(all).map(t => ({ t, n: all.filter(m => m.tags.includes(t)).length }))
  return (
    <>
      <header className="border-b px-5 py-4">
        <SheetTitle className="pr-8">{plural(all.length, 'mailbox', 'mailboxes')}</SheetTitle>
        <SheetDescription className="mt-0.5 line-clamp-2 pr-6 text-[13px]" title={all.map(m => m.email).join(', ')}>{all.map(m => m.email).join(', ')}</SheetDescription>
      </header>
      <div className="space-y-8 px-5 py-5">
        <p className="text-[13px] text-pretty text-muted-foreground">Whatever you change here is changed for all of them at once. The rest stays as it is.</p>
        <Block title="Emails from automations">
          <Toggle label="Automations send from these" checked={on === all.length} onChange={v => set({ paused: !v })} hint={`${some(on, 'On for all of them.', 'Off for all of them.')} It is only about automations. Writing by hand, incoming email and calendars go on.`} />
          <Field label="Most a day">{id => <Amount id={id} value={shared('dailyLimit')} placeholder="Differs" min={1} max={500} unit="emails" onSave={dailyLimit => set({ dailyLimit })} />}</Field>
          <Toggle label="Start slowly" checked={slow === all.length} onChange={rampUp => set({ rampUp })} hint={some(slow, 'Each one grows by the days it really sent to people on a list.', 'All of them may send their full number from the first day.')} />
          {slow > 0 && (
            <div className="flex flex-wrap gap-4">
              <Field label="On the first day">{id => <Amount id={id} value={shared('rampStart')} placeholder="Differs" min={1} max={500} unit="emails" onSave={rampStart => set({ rampStart })} />}</Field>
              <Field label="More each day they send">{id => <Amount id={id} value={shared('rampStep')} placeholder="Differs" min={1} max={100} unit="emails" onSave={rampStep => set({ rampStep })} />}</Field>
            </div>
          )}
          <Pause gapMin={shared('gapMin')} gapExtra={shared('gapExtra')} set={set} />
        </Block>
        <Block title="Tags">
          {tags.length > 0 && <div className="flex flex-wrap gap-1.5">{tags.map(({ t, n }) => <Chip key={t} className="max-w-56 text-foreground" label={`Take ${t} off all of them`} onRemove={() => void patchMany(all, {}, { removeTags: [t] })}>{t}{n < all.length && <span className="text-muted-foreground"> on {n} of {all.length}</span>}</Chip>)}</div>}
          <Field label="Add to all of them">{id => <Words id={id} value={[]} placeholder="Add a tag, such as sales" ideas={tagsOf(every).filter(t => !tags.some(x => x.t === t && x.n === all.length))} onChange={addTags => void patchMany(all, {}, { addTags })} />}</Field>
        </Block>
        <Block title="Sender">
          <Field label="Name">{id => <FieldInput id={id} kind="text" value={shared('name')} placeholder={shared('name') === null ? 'Differs' : 'Your name'} onChange={v => set({ name: (v ?? '').trim() })} />}</Field>
          <Field label="Replies go to" hint={shared('replyTo') === null && all.some(m => m.replyTo) ? undefined : 'Empty means each one gets its own.'}>{id => <FieldInput id={id} kind="email" value={shared('replyTo')} placeholder={all.some(m => m.replyTo) && !shared('replyTo') ? 'Differs' : 'The mailbox itself'} onChange={v => set({ replyTo: v?.trim().toLowerCase() || null })} />}</Field>
        </Block>
      </div>
      <footer className="mt-auto flex justify-end border-t px-5 py-3"><Button size="sm" variant="outline" onClick={onClose}>Done</Button></footer>
    </>
  )
}

// ---- Getting into the inbox ----

const WHERE: Record<Landed, [tone: string, text: string]> = {
  waiting: ['bg-muted-foreground/50', 'On its way'], inbox: ['bg-success', 'Inbox'], promotions: ['bg-warning', 'Promotions'], other: ['bg-warning', 'Another tab'],
  spam: ['bg-destructive', 'Spam'], missing: ['bg-destructive', 'Did not arrive'], failed: ['bg-destructive', 'Did not go out'],
}
/** One real email to the owner's other mailboxes, to see which tab each of them puts it in. */
function InboxCheck({ mailbox: m, all }: { mailbox: MailboxView; all: MailboxView[] }) {
  const { data: automations } = useWorkflows(), [picked, setPicked] = useState<string | null>(null), others = all.filter(x => x.id !== m.id && x.connected && !x.problem)
  // The ones this mailbox sends come first.
  const uses = (w: WorkflowSummary) => Number(boxesOf(w.settings.email, all).includes(m.id))
  const emails = (automations ?? []).toSorted((a, b) => uses(b) - uses(a)).flatMap(w => emailSteps(w.draft).flatMap(({ step: s, name }) => wordingsOf(s).flatMap((v, n, every) => (w.wordingsOff.includes(`${s.id}/${v.id}`) || !v.html.replace(/<[^>]*>|&nbsp;/g, '').trim() ? [] : [{ key: `${w.id} ${s.id} ${v.id}`, look: { ...DEFAULT_EMAIL, ...w.settings.email }, ask: { workflowId: w.id, stepId: s.id, wordingId: v.id }, name: `${w.name}, ${name}${every.length > 1 ? ` ${wordingLetter(n)}` : ''}` }]))))
  const chosen = emails.find(e => e.key === picked) ?? emails[0], check = m.inboxCheck, going = !!check?.results.some(r => r.where === 'waiting')
  const start = useMutation({ mutationFn: () => api.post<MailboxView>(`/mailboxes/${m.id}/inbox-check`, chosen.ask), onSuccess: saved => qc.setQueryData<MailboxView[]>(LIST, old => old?.map(x => (x.id === m.id ? saved : x))) })
  return (
    <Block title="Where its emails land" note="Sends one real email from here to your other mailboxes and shows which tab each puts it in. It only says something about your own inboxes, and it is not counted anywhere.">
      {!others.length ? <p className="text-[13px] text-muted-foreground">Connect another mailbox to use this.</p>
        : automations && !chosen ? <p className="text-[13px] text-muted-foreground">There is no email to send yet. <Link to="/workflows/new" className="text-foreground underline underline-offset-4">Write one in an automation</Link> first.</p>
        : chosen && (
          <div className="flex flex-wrap gap-2">
            <Select value={chosen.key} onValueChange={setPicked}><SelectTrigger aria-label="Which email" className="min-w-0 flex-1 basis-56 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"><SelectValue /></SelectTrigger><SelectContent className="max-w-(--radix-select-trigger-width)">{emails.map(e => <SelectItem key={e.key} value={e.key}>{e.name}</SelectItem>)}</SelectContent></Select>
            <Button variant="outline" disabled={start.isPending || going || !m.connected || m.fix === 'sign_in'} onClick={() => start.mutate()}>{start.isPending && <Spinner />}{`Send to ${plural(Math.min(others.length, 10), 'mailbox', 'mailboxes')}`}</Button>
          </div>
        )}
      {chosen && (chosen.look.trackOpens || chosen.look.trackClicks) && <p className="text-[13px] text-pretty text-muted-foreground">It goes without tracking opens and clicks. With them, emails end up in Promotions more often.</p>}
      {check && (
        <div className="space-y-1.5">
          <ul aria-label="Where it landed" className="divide-y rounded-lg border">
            {check.results.map(r => (
              <li key={r.mailboxId} className="flex items-center gap-3 px-3 py-2 text-[13px]" title={r.note}>
                <span className="min-w-0 flex-1"><span className="block truncate">{r.email}</span>{r.note ? <span className="block text-pretty text-muted-foreground">{r.note}</span> : r.email.split('@')[1] === m.email.split('@')[1] && r.where !== 'waiting' && <span className="block text-pretty text-muted-foreground">Same company, so it says little about others</span>}</span>
                <span className="flex shrink-0 items-center gap-1.5">{r.where === 'waiting' ? <Spinner className="size-3.5 text-muted-foreground" /> : <span aria-hidden className={cn('size-1.5 rounded-full', WHERE[r.where][0])} />}{WHERE[r.where][1]}</span>
              </li>
            ))}
          </ul>
          <p className="truncate text-[13px] text-muted-foreground" title={check.subject}>{ago(check.at).replace(/^./, x => x.toUpperCase())}: {check.subject}</p>
        </div>
      )}
    </Block>
  )
}
/** What other mail servers look up. Each one says what it is for, and how to fix it when it is missing. */
function Delivery({ mailbox: { id, email, dns } }: { mailbox: MailboxView }) {
  const domain = email.split('@')[1]
  const check = useMutation({
    mutationFn: () => api.post<MailboxView>(`/mailboxes/${id}/check`),
    onSuccess: saved => { qc.setQueryData<MailboxView[]>(LIST, old => old?.map(m => (m.id === id ? saved : m))); if (saved.dns?.checkedAt === dns?.checkedAt) toast.error('Could not look it up. Check your internet connection.'); else toast.success('Checked') },
  })
  const rows: [ok: boolean | undefined, good: string, bad: string, fix: ReactNode][] = [
    [dns?.spf, 'Google may send for this domain', 'Nothing says that Google may send for this domain', <>Where you bought {domain}, add a TXT record for the domain itself. If one starts with v=spf1 already, only add the part with Google to it. (SPF)<CopyLine text="v=spf1 include:_spf.google.com ~all" label="Copy the record" /></>],
    [dns?.dkim, 'Emails are signed', 'Emails are not signed', <>In <Out href="https://admin.google.com/ac/apps/gmail/authenticateemail">Google Admin</Out> choose {domain}, make a new record, add it where you bought the domain, then choose Start authentication. (DKIM)</>],
    [dns?.dmarc, 'There is a rule for fake emails', 'There is no rule for fake emails', <>Add a TXT record named _dmarc. Gmail and Outlook ask for one. (DMARC)<CopyLine text="v=DMARC1; p=none" label="Copy the record" /></>],
    [dns?.mx, 'Replies arrive', 'Replies cannot arrive', <>Add an MX record for {domain} that points to Google.<CopyLine text="smtp.google.com" label="Copy the address" /></>],
  ]
  return (
    <Block title="Getting into the inbox" note={dns ? `What other mail servers check about ${domain}. Looked up ${ago(dns.checkedAt)}.` : `What other mail servers check about ${domain}.`} action={<Button variant="outline" size="sm" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending && <Spinner />}Check now</Button>}>
      {dns && (
        <ul className="divide-y rounded-lg border">
          {rows.map(([ok, good, bad, fix]) => <li key={good} className="flex items-start gap-2.5 px-3 py-2.5 text-[13px]">{ok ? <Check aria-label="Good" className="mt-0.5 size-4 shrink-0 text-success" /> : <TriangleAlert aria-label="To fix" className="mt-0.5 size-4 shrink-0 text-warning" />}<div className="min-w-0 flex-1"><p className={cn(!ok && 'font-medium')}>{ok ? good : bad}</p>{!ok && <div className="mt-0.5 text-pretty text-muted-foreground">{fix}</div>}</div></li>)}
        </ul>
      )}
    </Block>
  )
}
const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">{children}</a>
