import { type UseMutationResult } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Ellipsis, ExternalLink, PhoneOff, Unplug, X, Zap } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { CALL_COSTS, NOTICE } from '@shared/calls'
import { NUMBER_SAYS } from '@shared/registration'
import { FIRST_ID, readPhone, type Ring } from '@shared/team'
import type { PhoneLine, PhoneStatus, PhoneTexting, PhoneUses } from '@shared/views'
import { useConfirm } from '@/components/app/confirm'
import { FieldInput } from '@/components/app/field-input'
import { MultiSelect } from '@/components/app/multi-select'
import { Face, PersonAvatar, PersonName, PersonPicker, usePeople } from '@/components/app/person'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { AgentMark } from '@/features/ai/agent-face'
import { useSearchParams } from '@/hooks/use-search-params'
import { ApiError, api, showError } from '@/lib/api'
import { phoneText, plural } from '@/lib/format'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Notice, Out, Row, useChange, usePhoneStatus } from './phone'
import { priceText } from './phone-get'
import { ownLink } from './phone-texting'
import { VoiceGreeting } from './voice-greeting'
import { apart, WhereItRings, WhoRings } from './who-rings'

type LinePatch = Partial<{ label: string | null; greeting: string | null; toVoicemail: boolean; isDefault: true; ring: Ring | null; record: boolean; notice: string; transcripts: boolean }>

export const TEXTING: Record<PhoneTexting['state'], { label: string; dot: string }> = {
  registered: { label: NUMBER_SAYS.ready, dot: 'bg-success' }, setting_up: { label: NUMBER_SAYS.getting_ready, dot: 'bg-warning' }, not_needed: { label: 'No registration needed', dot: 'bg-success' }, waiting: { label: NUMBER_SAYS.waiting, dot: 'bg-warning' },
  refused: { label: 'Registration turned down', dot: 'bg-destructive' }, missing: { label: NUMBER_SAYS.out, dot: 'bg-warning' }, cannot: { label: 'Calls only', dot: 'bg-muted-foreground/40' },
}
export const State = ({ label, dot, className }: { label: string; dot: string; className: string }) => <span className={cn('flex items-center gap-1.5 text-[13px] text-muted-foreground', className)}><span className={cn('size-1.5 rounded-full', dot)} />{label}</span>

/** Which number is open stands in the address, so a link leads there and Back closes it. */
export function useOpenNumber() {
  const [params, setParams] = useSearchParams()
  return [params.get('number'), (number: string | null) => setParams(now => { const next = new URLSearchParams(now); if (number) next.set('number', number.replace(/\D/g, '')); else next.delete('number'); return next })] as const
}
/** One number in a list: what it is called, whose it is, what is on, and whether its texts get through. */
export function NumberRow({ line: l, status, onOpen }: { line: PhoneLine; status: PhoneStatus; onOpen: () => void }) {
  const { me, by, callIt } = usePeople(), self = useMe(), { phone, when } = apart(l.ring), other = phone ? readPhone(phone).phone : (!me && self?.ringPhone ? self.phone : null), state = l.gone ? { label: 'Not at Twilio any more', dot: 'bg-destructive' } : l.elsewhere ? { label: 'Calls go elsewhere', dot: 'bg-warning' } : TEXTING[l.texting.state]
  const on = l.gone ? ['Nothing goes out or comes in'] : [l.toVoicemail ? 'Straight to voicemail' : other && `${phone && when === 'only' ? 'Only rings' : 'Also rings'} ${phoneText(other)}`, l.record && 'Recording on', l.transcripts && 'Transcripts on', l.monthly && `${priceText(l.monthly)} a month`]
  return (
    <li className="relative flex items-center gap-3 px-4 py-3 first:rounded-t-lg last:rounded-b-lg hover:bg-accent/50">
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <button type="button" onClick={onOpen} className="truncate font-medium tabular-nums outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">{l.label || phoneText(l.number)}</button>
          {l.isDefault && status.lines.length > 1 && <Badge variant="secondary" className="shrink-0">Default</Badge>}
          {me && <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground">{by(l.memberId) ? <><PersonAvatar id={l.memberId} />{l.memberId === me.id ? 'Yours' : `${callIt(l.memberId)}'s`}</> : "Everybody's"}</span>}
          {self?.alone && l.memberId && <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted-foreground"><Face person={self} />Yours</span>}
        </span>
        <span className="block text-[13px] text-pretty text-muted-foreground tabular-nums">{[l.label && phoneText(l.number), ...on].filter(Boolean).join(' · ') || (l.sms ? 'Texts and calls' : 'Calls only')}</span>
        <State {...state} className="mt-0.5 sm:hidden" />
      </span>
      <State {...state} className="shrink-0 max-sm:hidden" />
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </li>
  )
}

const Setting = ({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) => { const Label = htmlFor ? 'label' : 'p'; return <div className="gap-4 sm:grid sm:grid-cols-[6.5rem_minmax(0,1fr)]"><Label htmlFor={htmlFor} className="pt-1.5 pb-1 text-[13px] text-muted-foreground">{label}</Label><div className="min-w-0">{children}</div></div> }
/** Everything about one number, over the list. An admin changes all of it, and whose number it is what concerns only them. */
export function NumberSheet({ status }: { status: PhoneStatus }) {
  const [open, setOpen] = useOpenNumber(), line = status.lines.find(l => l.number.slice(1) === open), close = () => setOpen(null)
  return (
    <Sheet open={!!line} onOpenChange={o => { if (!o) close() }}>
      <SheetContent showCloseButton={false} className="w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-lg" onOpenAutoFocus={e => e.preventDefault()}>
        {line && <Inside key={line.sid} line={line} status={status} onClose={close} />}
      </SheetContent>
    </Sheet>
  )
}
function Inside({ line: l, status, onClose }: { line: PhoneLine; status: PhoneStatus; onClose: () => void }) {
  const id = useId(), number = phoneText(l.number), many = status.lines.length > 1, self = useMe(), admin = !self || self.role !== 'member', owner = !self || self.role === 'owner', { me, by, callIt } = usePeople()
  const save = useChange((patch: LinePatch) => api.patch<PhoneStatus>(`/phone/lines/${encodeURIComponent(l.number)}`, patch)), repair = useChange(() => api.post<PhoneStatus>(`/phone/lines/${l.sid}/repair`))
  const makeDefault = (words: string) => <Button variant="outline" size="sm" disabled={save.isPending} onClick={() => save.mutate({ isDefault: true })}>{words}</Button>
  return (
    <>
      <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center border-b bg-background pr-3 pl-4"><SheetTitle className="text-[15px]">Phone number</SheetTitle><SheetDescription className="sr-only">Everything about {number}</SheetDescription><div className="ml-auto flex text-muted-foreground">{owner && <Away line={l} />}<Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button></div></div>
      <div className="p-4">
        {admin ? <><label htmlFor={`${id}-name`} className="sr-only">Name</label><FieldInput id={`${id}-name`} kind="text" value={l.label} placeholder="Give it a name, like Sales" onChange={v => save.mutate({ label: v?.trim().slice(0, 40) || null })} className="-mx-2 h-8 w-full border-transparent bg-transparent px-2 text-[15px] font-semibold shadow-none hover:bg-muted md:text-[15px] dark:border-transparent dark:bg-transparent dark:hover:bg-muted" /></> : l.label && <p className="truncate text-[15px] font-semibold">{l.label}</p>}
        <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground tabular-nums">{number}{l.isDefault && many && <Badge variant="secondary">Default</Badge>}{l.monthly && !l.gone && <span className="text-[13px]">{priceText(l.monthly)} a month</span>}</p>
      </div>
      {(l.gone || l.elsewhere) && <div className="px-4 pb-4">{l.gone ? <Notice>{number} is not on your Twilio account any more. Nothing goes out from it and nothing comes in. {admin ? 'Get another one, or take it off your list.' : 'Ask an admin.'}</Notice> : <Notice>Calls to this number do not ring here{l.elsewhere === 'nothing' ? '' : `. They go to ${l.elsewhere}`}, because it was changed at Twilio.{owner && <p className="mt-2"><Button size="sm" variant="outline" disabled={repair.isPending} onClick={() => repair.mutate(undefined)}>{repair.isPending && <Spinner />}Set it up again</Button></p>}</Notice>}</div>}
      {admin && <div className="space-y-4 border-t p-4">
        <Setting label="Assigned to"><BelongsTo line={l} /></Setting>
        {many && !l.gone && (!me ? <Setting label="New people">{l.isDefault ? <p className="pt-1.5 text-pretty">Texts and calls to them go out from this one. It is your default.</p> : makeDefault('Make it your default')}</Setting>
          : l.isDefault ? <Setting label="New people"><p className="pt-1.5 text-pretty">{by(l.memberId) ? `Automations write to them from this one. Better make one that is everybody's the default, or they go out from ${l.memberId === me.id ? 'yours' : `${callIt(l.memberId)}'s`}.` : 'Automations write to them from this one, and so does everybody without a number of their own. It is the default.'}</p></Setting>
            : !l.memberId && <Setting label="New people">{makeDefault('Make it the default')}</Setting>)}
      </div>}
      {!l.gone && <>
        <div className="border-t p-4">
          <Setting label="Calls" htmlFor={`${id}-calls`}>
            {me ? <WhoRings id={`${id}-calls`} line={l} save={save} /> : <WhereItRings id={`${id}-calls`} line={l} many={many} save={save} />}
            {!l.toVoicemail && <p className="mt-2 text-[13px] text-pretty text-muted-foreground">{me ? <>Each one rings for {status.ringSeconds} seconds. Whoever only wants to ring in their working hours sets that under {l.memberId === me.id || !admin ? <Link to="/settings/profile#calls" className="text-foreground underline underline-offset-4">My profile</Link> : 'My profile'}.</> : `${apart(l.ring).when === 'after' && l.ring ? 'Each one rings' : 'It rings'} for ${status.ringSeconds} seconds, then callers get voicemail.`}</p>}
          </Setting>
        </div>
        <Recording line={l} admin={admin} />
        <div className="space-y-2 border-t p-4"><label htmlFor={`${id}-greeting`} className="font-medium">Voicemail greeting</label><NumberGreeting id={`${id}-greeting`} line={l} status={status} save={save} /></div>
        <div className="space-y-4 border-t p-4">
          <Setting label="Texts"><p className="pt-1.5 text-pretty">{l.texting.message}</p>{owner && ownLink(l) && <Button asChild variant="outline" size="sm" className="mt-2"><a href={ownLink(l)!} target="_blank" rel="noreferrer">Open in Twilio<ExternalLink /></a></Button>}{owner && l.texting.link?.startsWith('/settings/phone/') && <Button asChild variant="outline" size="sm" className="mt-2"><Link to={l.texting.link}>{l.texting.state === 'missing' ? 'Register' : 'Open the registration'}</Link></Button>}</Setting>
          {l.usedBy.length > 0 && <Setting label="Used by"><ul className="flex flex-wrap gap-1.5 pt-1">{l.usedBy.map(u => <li key={u.id}><Link to={u.link} className="flex h-7 max-w-60 items-center gap-1.5 rounded-md border bg-background px-2 text-[13px] hover:bg-accent">{u.kind === 'agent' ? <AgentMark id={u.id} /> : <Zap className="size-3.5 shrink-0 text-muted-foreground" />}<span className="truncate">{u.name}</span></Link></li>)}</ul></Setting>}
        </div>
      </>}
    </>
  )
}

/** Recording, what the other side hears about it, and writing it down. It costs money and is about what others say, so an admin decides. */
function Recording({ line: l, admin }: { line: PhoneLine; admin: boolean }) {
  const id = useId(), [problem, setProblem] = useState<ApiError | null>(null)
  const save = useChange((patch: LinePatch) => { setProblem(null); return api.patch<PhoneStatus>(`/phone/lines/${encodeURIComponent(l.number)}`, patch) }, err => { if (err instanceof ApiError && err.data?.link) setProblem(err); else showError(err) })
  // Shown as chosen right away. Twilio may take a while to have it.
  const wanted = save.isPending ? save.variables : undefined, on = wanted?.record ?? l.record, written = on && (wanted?.transcripts ?? l.transcripts), says = wanted?.notice ?? l.notice
  if (!admin) return <div className="border-t p-4"><Row title="Recording" note={l.record ? `Calls on this number are recorded${l.transcripts ? ' and written down' : ''}. ${l.notice ? `The other side hears: "${l.notice}"` : 'The other side hears nothing about it, so tell them.'} An admin decides that.` : 'Calls on this number are not recorded. An admin decides that.'} /></div>
  return (
    <div className="divide-y border-t px-4 pt-4">
      <Row title="Record calls" note={<>{on ? 'Both sides, incoming and outgoing. You find them in the call log and in the conversation.' : 'Off. Voicemails are always saved.'} Twilio charges {CALL_COSTS.recording}, and {CALL_COSTS.keeping} for every month it keeps them.{save.isPending && <span role="status" className="mt-1 flex items-center gap-1.5"><Spinner className="size-3.5" />Twilio is getting this. The first time it takes a minute.</span>}</>} below={on && (
        <div className="mt-3 space-y-2">
          <label htmlFor={`${id}-says`} className="text-[13px] text-muted-foreground">Before anybody talks, the other side hears</label>
          <Select value={says ? 'say' : 'nothing'} disabled={save.isPending} onValueChange={v => save.mutate({ notice: v === 'say' ? NOTICE : '' })}>
            <SelectTrigger id={`${id}-says`} className="w-full max-w-72 bg-background"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="say">A sentence from a computer voice</SelectItem><SelectItem value="nothing">Nothing, you tell them yourself</SelectItem></SelectContent>
          </Select>
          {says && <><label htmlFor={`${id}-notice`} className="sr-only">The sentence</label><Greeting key={says} id={`${id}-notice`} what="sentence" saved={says} placeholder={NOTICE} hint="On calls you make, they hear it when they pick up, before you are put through." save={save} onSave={text => ({ notice: text || NOTICE })} /></>}
        </div>
      )}>
        <Switch aria-label="Record calls" checked={on} disabled={save.isPending} onCheckedChange={record => save.mutate({ record })} />
      </Row>
      <div className="py-3 text-[13px] text-pretty text-muted-foreground"><span className="font-medium text-foreground">Everybody has to agree</span> in California, Connecticut, Delaware, Florida, Illinois, Maryland, Massachusetts, Montana, Nevada, New Hampshire, Pennsylvania and Washington, and in many countries. It counts where the other side is, too. {on && !says ? <span className="text-warning">They hear nothing right now, so ask them at the start of every call.</span> : 'So let the sentence play, unless you ask them yourself.'}</div>
      <Row title="Transcripts" note={<>{on ? 'Who said what, in English, a few minutes after each call.' : 'Who said what, in English. Needs recording.'} Twilio charges {CALL_COSTS.transcript} for it.</>} below={problem && <div className="mt-3"><Notice>{problem.message}{problem.data?.link && <p className="mt-1"><Out href={problem.data.link}>Open Twilio</Out>, accept them there, then switch this on again.</p>}</Notice></div>}>
        <Switch aria-label="Transcripts" checked={written} disabled={save.isPending || !on} onCheckedChange={transcripts => save.mutate({ transcripts })} />
      </Row>
    </div>
  )
}

/** Gives a number to somebody, or makes it everybody's. Taking it from somebody asks once, because their calls and texts go out from another one then, and so does a greeting that callers will not hear any more. */
export function useGiveNumber() {
  const confirm = useConfirm(), { me, by, callIt } = usePeople(), { data: status } = usePhoneStatus(), save = useChange(({ sid, memberId }: { sid: string; memberId: string | null }) => api.patch<PhoneStatus>(`/phone/lines/${sid}`, { memberId }))
  const give = async (l: PhoneLine, id: string | null) => {
    if (id === (l.memberId ?? null)) return
    const whose = by(l.memberId), number = phoneText(l.number), was = whose && (callIt(whose.id) === 'You' ? 'Your' : `${callIt(whose.id)}'s`)
    const greeted = l.greeting || status?.spoken[l.number]
    if (me && (was || greeted) && !await confirm({ title: id ? `Give ${number} to ${callIt(id) === 'You' ? 'yourself' : callIt(id)}?` : `Make ${number} everybody's?`, description: [was && `${was} calls and texts go out from another number then, and whoever calls this one reaches ${id ? (callIt(id) === 'You' ? 'you' : callIt(id)) : callIt(FIRST_ID) === 'You' ? 'you' : callIt(FIRST_ID)}.`, greeted && 'Its own greeting does not go along.'].filter(Boolean).join(' '), action: id ? 'Give it' : "Make it everybody's" })) return
    save.mutate({ sid: l.sid, memberId: id })
  }
  return { give, busy: save.isPending }
}
export const numbersToGive = (status: PhoneStatus) => status.lines.filter(l => !l.gone)
export function PickNumbers({ id, status, className }: { id: string; status: PhoneStatus; className?: string }) {
  const { give } = useGiveNumber(), { by, callIt } = usePeople(), lines = numbersToGive(status), theirs = lines.filter(l => l.memberId === id).map(l => l.sid)
  const holder = (l: PhoneLine) => { const other = l.memberId !== id && by(l.memberId); return other && (callIt(other.id) === 'You' ? 'Yours now' : `${callIt(other.id)}'s now`) }
  return (
    <MultiSelect
      aria-label="Assigned number" placeholder="Pick a number" className={cn('tabular-nums', className)} options={lines.map(l => ({ value: l.sid, label: l.label || phoneText(l.number), hint: [l.label && phoneText(l.number), holder(l), l.isDefault && 'The default for everybody'].filter(Boolean).join(' · ') }))}
      value={theirs} onChange={now => { const l = lines.find(l => now.includes(l.sid) !== theirs.includes(l.sid)); if (l) void give(l, theirs.includes(l.sid) ? null : id) }}
    />
  )
}
/** One number, one person. */
function BelongsTo({ line: l }: { line: PhoneLine }) {
  const { by } = usePeople(), self = useMe(), whose = by(l.memberId), { give, busy } = useGiveNumber()
  return <><PersonPicker value={l.memberId ?? null} nobody="Everybody" onChange={id => void give(l, id)}><Button variant="outline" role="combobox" aria-label="Assigned to" disabled={busy} className="w-full max-w-72 justify-between bg-background px-3 font-normal has-[>svg]:px-3">{whose ? <PersonName id={whose.id} full /> : self?.alone && l.memberId ? <span className="flex min-w-0 items-center gap-2"><Face person={self} />You</span> : 'Everybody'}<ChevronDown className="text-muted-foreground opacity-50" /></Button></PersonPicker>
    {self?.alone && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">It makes a difference once you are not alone in here. <Link to="/settings/team" className="whitespace-nowrap text-foreground underline underline-offset-4">Add a teammate</Link></p>}</>
}

/** The two ways to part with a number. */
function Away({ line: l }: { line: PhoneLine }) {
  const confirm = useConfirm(), number = phoneText(l.number)
  const [asking, setAsking] = useState(false)
  const leave = useChange(() => api.post<PhoneStatus>(`/phone/lines/${l.sid}/leave`)), giveBack = useChange(() => api.post<PhoneStatus>(`/phone/lines/${l.sid}/give-back`, { number: l.number }))
  const working = asking || leave.isPending || giveBack.isPending
  const ask = async (back: boolean) => {
    setAsking(true)
    try {
      const uses = await api.get<PhoneUses>(`/phone/lines/${l.sid}/uses`)
      const yes = await confirm({
        title: back ? `Give ${number} back to Twilio?` : l.gone ? `Take ${number} off your list?` : `Stop using ${number} here?`, action: back ? `Give back ${number}` : l.gone ? 'Take it off' : 'Stop using it', destructive: back,
        description: back ? `You cannot get it back from here. Twilio stops charging for it and holds it for 10 days, when you can still buy it back on their site. After that anybody can get it.` : l.gone ? 'Your conversations stay.' : 'It goes back to its old settings and stays on your Twilio account, which still charges for it. You can use it here again later.',
        body: <Consequences uses={uses} />,
      })
      if (yes) (back ? giveBack : leave).mutate(undefined, { onSuccess: () => { toast.success(back ? `${number} was given back` : l.gone ? `${number} is off your list` : `${number} is not used here any more`) } })
    } catch (err) { showError(err instanceof ApiError ? err : new Error('That did not work')) } finally { setAsking(false) }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`More for ${number}`} disabled={working}>{working ? <Spinner /> : <Ellipsis />}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void ask(false)}><Unplug />{l.gone ? 'Take it off the list' : 'Stop using it here'}</DropdownMenuItem>
        {!l.gone && <DropdownMenuItem variant="destructive" onSelect={() => void ask(true)}><PhoneOff />Give it back to Twilio</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
function Consequences({ uses: { usedBy, planned, people, nextDefault } }: { uses: PhoneUses }) {
  const rows = [
    usedBy.length > 0 && `${new Intl.ListFormat('en').format(usedBy.map(u => u.name))} ${usedBy.length > 1 ? 'send' : 'sends'} from it. Those texts stop until you pick another number there.`,
    planned > 0 && `${plural(planned, 'planned text')} will not go out.`,
    people > 0 && `${plural(people, 'person knows', 'people know')} this number. ${nextDefault ? `Your messages to them go out from ${phoneText(nextDefault)} from now on.` : 'You cannot text or call them until you get another one.'}`,
    people === 0 && !nextDefault && 'It is your only number, so texts and calls stop.',
  ].filter(Boolean)
  return rows.length > 0 && <ul className="list-disc space-y-1.5 pl-5 text-pretty marker:text-muted-foreground">{rows.map(r => <li key={String(r)}>{r}</li>)}</ul>
}

/** What callers of one number hear: a recording for it, that of its person, what is written for it, or else what is for all numbers. */
function NumberGreeting({ id, line: l, status: { spoken, voicemailGreeting, lines }, save }: { id: string; line: PhoneLine; status: PhoneStatus; save: UseMutationResult<PhoneStatus, Error, LinePatch> }) {
  const { callIt } = usePeople(), many = lines.length > 1, own = spoken[l.number], persons = !own && l.memberId && spoken[l.memberId], whose = callIt(l.memberId) === 'You' ? 'your own recording from My profile' : `the recording of ${callIt(l.memberId)}`
  return (
    <div className="space-y-3">
      {!own && !persons && <Greeting key={l.greeting ?? ''} id={id} saved={l.greeting ?? ''} placeholder={spoken.all ? 'The recording for all numbers' : voicemailGreeting} hint={!many ? 'Read aloud by a computer voice when nobody picks up.' : l.greeting ? 'Only for this number. Clear it to use the one for all numbers.' : 'Uses the one for all numbers.'} save={save} onSave={text => ({ greeting: text || null })} />}
      {persons && <p className="pt-1.5 text-pretty">Callers hear {whose}.</p>}
      <VoiceGreeting who={l.number} spoken={own} />
    </div>
  )
}
/** What a computer voice reads to callers. It is saved with a button, because half a sentence would be heard. */
export function Greeting<P>({ id, saved, placeholder, hint, what = 'greeting', save, onSave }: { id: string; saved: string; placeholder?: string; hint: string; what?: string; save: UseMutationResult<PhoneStatus, Error, P>; onSave: (text: string) => P }) {
  const [text, setText] = useState(saved), changed = text.trim() !== saved
  return (
    <div>
      <Textarea id={id} className="min-h-16 bg-background" maxLength={400} placeholder={placeholder} value={text} onChange={e => setText(e.target.value)} />
      {changed ? <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" disabled={save.isPending || (!text.trim() && !placeholder)} onClick={() => save.mutate(onSave(text.trim()), { onSuccess: () => { toast.success(`${what[0].toUpperCase()}${what.slice(1)} saved`) } })}>{save.isPending && <Spinner />}Save {what}</Button><Button size="sm" variant="ghost" onClick={() => setText(saved)}>Cancel</Button></div>
        : <p className="mt-1.5 text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  )
}
