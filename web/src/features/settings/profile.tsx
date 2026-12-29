import { useQuery } from '@tanstack/react-query'
import { Camera, KeyRound, MonitorSmartphone, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { toast } from 'sonner'
import type { MeNow } from '@shared/people'
import { FIRST_ID, MAILED, type NoticeKind, type Notices } from '@shared/team'
import { DateTimePicker } from '@/components/app/date-time'
import { FieldInput } from '@/components/app/field-input'
import { MultiSelect } from '@/components/app/multi-select'
import { Face } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { BLOCKED, onComputer, showAlert, useAllowed } from '@/features/command/alerts'
import { macApp } from '@/features/leads/app'
import { signOut } from '@/features/team/frame'
import { HoursField, OtherDay } from '@/features/team/hours'
import { CodeSetup, PasswordForm } from '@/features/team/password'
import { theirs, useMyWorkspaces, WorkspaceList } from '@/features/workspaces/list'
import { api, type ApiError, showError, uploadFile } from '@/lib/api'
import { ago, dayLabel, phoneText } from '@/lib/format'
import { ME, putBack, queryClient, TEAM_DOOR, useMe } from '@/lib/queries'
import { Signature, TimeZone } from './business'
import { MyBookingPage } from './calendars'
import { MyMailboxes } from './google-account'
import { MyCalendars } from './google-calendars'
import { Group } from './group'
import { MyNumbers } from './phone-numbers'
import { signsIn } from './sections'

type Patch = Partial<Pick<MeNow, 'name' | 'title' | 'phone' | 'email' | 'timezone' | 'signature' | 'hours' | 'daysOff' | 'awayUntil' | 'notices' | 'photoId'>>
const save = (patch: Patch) => {
  queryClient.setQueryData(ME.queryKey, old => old && { ...old, ...patch })
  return api.patch<MeNow>('/me', patch).then(now => { queryClient.setQueryData(ME.queryKey, now); return true }, (err: ApiError) => { if (err.code === 'cancelled') void queryClient.invalidateQueries({ queryKey: ['me'] }); else putBack('me')(err); return false })
}

export function ProfileSettings() {
  const me = useMe() as MeNow | undefined
  if (!me) return null
  // Looking at it as somebody else shows what they see, and nothing of theirs that is personal.
  if (me.lookingAs) return <p className="text-pretty text-muted-foreground">This page is only for {me.lookingAs.name}.</p>
  return (
    <div className="space-y-10">
      <Details me={me} />
      <Group id="connections" title="My email and calendar" description={me.alone ? 'Your own account at Google.' : 'Your own account at Google. Nobody else can connect, open or disconnect it.'}><MyMailboxes /></Group>
      <MyCalendars />
      {signsIn(me) && <>
        {!me.alone && <Group id="calls" title="Calls"><MyNumbers /></Group>}
        <Times me={me} />
      </>}
      <Hearing me={me} />
      {signsIn(me) && <SigningIn me={me} />}
      <MyWorkspaces />
    </div>
  )
}

const Field = ({ id: name, label, hint, wide, children }: { id?: string; label: string; hint?: ReactNode; wide?: boolean; children: (id: string) => ReactNode }) => { const id = useId(); return <div id={name} className={`min-w-0 scroll-mt-28 ${wide ? 'sm:col-span-2' : ''}`}><label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">{label}</label>{children(id)}{hint && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">{hint}</p>}</div> }

function Details({ me }: { me: MeNow }) {
  const { hash } = useLocation(), box = useRef<HTMLDivElement>(null)
  useEffect(() => { if (hash.startsWith('#owner')) box.current?.querySelector<HTMLElement>(`${hash} input`)?.focus() }, [hash])
  const text = (value: string | null) => value?.trim() || null
  return (
    <Group title="Profile" description={me.alone ? 'Your name shows up in messages and on calendar invites.' : 'How your teammates see you, and what stands under your messages.'}>
      <div ref={box} className="space-y-4">
        <Picture me={me} />
        <div className="cols-72 gap-4">
          <Field id="ownerName" label="Name">{id => <FieldInput id={id} kind="text" value={me.name} onChange={v => { if (text(v)) void save({ name: v.trim() }) }} />}</Field>
          {signsIn(me) && <Field label="Title">{id => <FieldInput id={id} kind="text" value={me.title} placeholder="Sales" onChange={v => void save({ title: text(v) })} />}</Field>}
          <Field id="ownerEmail" label="Email" hint={me.hasPassword ? 'You sign in with it.' : undefined}>{id => <FieldInput id={id} kind="email" value={me.email} onChange={v => void save({ email: text(v) })} />}</Field>
          <Field id="ownerPhone" label="Phone">{id => <FieldInput id={id} kind="phone" value={me.phone} onChange={v => void save({ phone: text(v) })} />}</Field>
          {/* The first person's is the one of the business. */}
          {me.id !== FIRST_ID && <Field label="Time zone">{id => <TimeZone id={id} value={me.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} onChange={timezone => void save({ timezone })} />}</Field>}
          <div id="signature" className="col-span-full min-w-0 scroll-mt-28"><p className="mb-1.5 text-[13px] font-medium">Signature</p><Signature value={me.signature} onSave={signature => void save({ signature })} />{me.id === FIRST_ID && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">Goes at the end of the emails you send from here. You can turn it off under <Link to="/settings/connections#google" className="text-foreground underline-offset-4 hover:underline">Google</Link>.</p>}</div>
        </div>
      </div>
    </Group>
  )
}

/** Small and square before it leaves, because it is shown everywhere and never bigger than a stamp. */
async function shrink(file: File): Promise<File> {
  const image = await createImageBitmap(file).catch(() => { throw new Error('This picture could not be read. Try a JPG or a PNG.') }), size = 256, side = Math.min(image.width, image.height), canvas = Object.assign(document.createElement('canvas'), { width: size, height: size })
  canvas.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size)
  return new File([await new Promise<Blob>(done => canvas.toBlob(b => done(b!), 'image/png'))], 'Profile picture.png', { type: 'image/png' })
}
function Picture({ me }: { me: MeNow }) {
  const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false)
  const change = async (file: File | null) => {
    setBusy(true)
    try {
      const photoId = file && (await uploadFile<{ id: string }>(await shrink(file), { folder: 'Profile pictures' })).id
      if (!await save({ photoId }) && photoId) await api.del(`/files/${photoId}`).catch(() => { })
    } catch (err) { showError(err) }
    setBusy(false)
  }
  return (
    <div className="flex items-center gap-4">
      <Face person={me} className="size-14" />
      <input ref={input} type="file" accept="image/*" hidden aria-label="Picture" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void change(file) }} />
      <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Camera />}{me.photoId ? 'Change picture' : 'Add a picture'}</Button>
      {me.photoId && <Button variant="ghost" size="icon-sm" aria-label="Remove the picture" className="-ml-2 text-muted-foreground" disabled={busy} onClick={() => void change(null)}><Trash2 /></Button>}
    </div>
  )
}

const day = (ms: number) => new Date(ms).toLocaleDateString('en-CA')
function Times({ me }: { me: MeNow }) {
  const away = (me.awayUntil ?? 0) > Date.now(), today = day(Date.now()), off = me.daysOff.filter(d => d.to >= today)
  return (
    <Group id="hours" title="Calendar" description="Outside your hours, and while you are away, nobody can book you, and what is shared out goes to somebody else.">
      <div className="space-y-4">
        <Field label="Working hours">{() => <HoursField value={me.hours} onChange={hours => void save({ hours })} />}</Field>
        <div className="cols-72 gap-4">
          <Field label="Away until" hint={away ? 'Give away what cannot wait, or ask an admin to.' : undefined}>{() => <DateTimePicker withTime={false} value={away ? me.awayUntil : null} placeholder="Not away" onChange={awayUntil => void save({ awayUntil })} />}</Field>
          <Field label="Days off and other hours">{() => <DateTimePicker withTime={false} clearable={false} value={null} placeholder="Add a day" onChange={ms => { if (ms && !off.some(d => d.from <= day(ms) && d.to >= day(ms))) void save({ daysOff: [...off, { from: day(ms), to: day(ms) }].sort((a, b) => a.from.localeCompare(b.from)) }) }} />}</Field>
        </div>
        {off.length > 0 && <ul className="divide-y rounded-lg border sm:max-w-xl">{off.map(d => <OtherDay key={d.from} value={d} onChange={next => void save({ daysOff: off.map(x => (x === d ? next : x)) })} onRemove={() => void save({ daysOff: off.filter(x => x !== d) })} />)}</ul>}
        {MyBookingPage && <MyBookingPage />}
      </div>
    </Group>
  )
}

const NEWS: { value: NoticeKind; label: string }[] = [
  { value: 'given', label: 'Things given to me' }, { value: 'mention', label: 'Mentions' }, { value: 'meeting', label: 'Meetings' }, { value: 'summary', label: 'Daily summary' },
  { value: 'message', label: 'Messages and calls' }, { value: 'task', label: 'Tasks due' }, { value: 'question', label: 'Questions' }, { value: 'trouble', label: 'Something stopped working' },
]
const ALONE = NEWS.filter(n => !['given', 'mention', 'summary'].includes(n.value))
type Way = 'crm' | 'email' | 'text' | 'computer'
const wants = (notices: Notices, kind: NoticeKind, way: Way) => way === 'computer' ? onComputer(notices, kind) : notices[kind]?.[way] ?? (way === 'crm' || (way === 'email' && MAILED.includes(kind)))
/** One list, because nearly everybody only wants to choose what comes by email. */
function Hearing({ me }: { me: MeNow }) {
  const changed = NEWS.some(n => !wants(me.notices, n.value, 'crm') || wants(me.notices, n.value, 'text')), [more, setMore] = useState(changed)
  const { allowed, ask } = useAllowed(), [tried, setTried] = useState(false), news = me.alone ? ALONE : NEWS
  const field = (way: Way, label: string, hint?: ReactNode) => (
    <Field label={label} hint={hint}>{id => <MultiSelect id={id} options={news} value={news.filter(n => wants(me.notices, n.value, way)).map(n => n.value)} placeholder="Nothing" onChange={list => void save({ notices: { ...me.notices, ...Object.fromEntries(news.map(n => [n.value, { ...me.notices[n.value], [way]: list.includes(n.value) }])) } })} />}</Field>
  )
  const tryIt = () => { if (showAlert('This is how it looks', { body: 'A click brings you to what it is about.' })) setTried(true); else toast.error('This browser cannot show alerts') }
  return (
    <Group id="notices" title="Notices" description="Everything also stands under the bell.">
      <div className="cols-72 gap-4">
        {allowed === 'granted' ? field('computer', 'Show on my computer', <>While you are in another window{macApp ? ', also when this one is closed' : '. The CRM has to stay open in a tab'}. {tried && `Nothing came? Allow ${macApp ? 'Homou' : 'your browser'} in the notification settings of your computer. `}<button type="button" className="text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline" onClick={tryIt}>Show one now</button></>)
          : <Field label="Show on my computer" hint={allowed === 'default' ? 'Messages, calls and reminders, while you are in another window.' : undefined}>{() => (allowed === 'default' ? <Button variant="outline" size="sm" onClick={ask}>Turn on</Button> : <p className="text-[13px] text-pretty text-muted-foreground">{allowed === 'denied' ? BLOCKED : 'This browser cannot show alerts.'}</p>)}</Field>}
        {!me.alone && <>
          {field('email', 'Email me about')}
          {more ? <>{me.phone && field('text', 'Text me about', `To ${phoneText(me.phone)}. Twilio charges for each text.`)}{field('crm', 'Under the bell')}</> : <div className="self-end"><Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setMore(true)}>More options</Button></div>}
        </>}
      </div>
    </Group>
  )
}

function MyWorkspaces() {
  const list = theirs(useMyWorkspaces())
  return list.length > 1 && <Group id="workspaces" title="Workspaces" description="The same login opens all of them."><div className="rounded-lg border"><WorkspaceList list={list} className="min-h-11 px-4" /></div></Group>
}

type Device = { id: string; device: string | null; seenAt: number; here: boolean }
function SigningIn({ me }: { me: MeNow }) {
  const [window, setWindow] = useState<'password' | 'code'>(), { data: devices } = useQuery({ queryKey: ['me', 'devices'], queryFn: () => api.get<Device[]>('/me/devices') })
  const end = (id: string) => api.del(`/me/devices/${id}`).then(() => queryClient.invalidateQueries({ queryKey: ['me', 'devices'] }), showError)
  const codeOff = () => api.del('/me/code').then(() => toast('Signing in only takes your password now'), err => { if (err.code !== 'cancelled') showError(err) })
  const row = 'flex items-center gap-3 px-4 py-3'
  return (
    <Group id="sign-in" title="Signing in" description={!me.hasPassword ? 'At this computer nobody asks you. A password lets you in from another one.' : undefined}>
      <div className="divide-y rounded-lg border">
        <div className={row}><KeyRound className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1">Password</span><Button variant="outline" size="sm" onClick={() => setWindow('password')}>{me.hasPassword ? 'Change' : 'Set a password'}</Button></div>
        {me.hasPassword && <div className={row}><MonitorSmartphone className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1">Six digits from your phone<span className="block text-[13px] text-pretty text-muted-foreground">{me.twoStep ? 'Asked for after your password.' : 'So a password alone lets nobody in.'}</span></span>{!me.twoStep ? <Button variant="outline" size="sm" onClick={() => setWindow('code')}>Turn on</Button> : me.online ? <span className="text-[13px] text-muted-foreground">On</span> : <Button variant="ghost" size="sm" onClick={() => void codeOff()}>Turn off</Button>}</div>}
      </div>
      {!!devices?.length && (
        <div className="mt-6">
          <div className="mb-1.5 flex h-7 items-center justify-between"><p className="text-[13px] font-medium">Where you are signed in</p>{devices.length > 1 && <Button variant="ghost" size="xs" className="-mr-1.5 text-muted-foreground" onClick={() => void end('others')}>Sign out everywhere else</Button>}</div>
          <ul className="divide-y rounded-lg border">{devices.map(d => <li key={d.id} className="flex items-center gap-3 px-4 py-2.5"><span className="min-w-0 flex-1 truncate">{d.device ?? 'A browser'}<span className="ml-2 text-[13px] text-muted-foreground">{d.here ? 'This one' : ago(d.seenAt)}</span></span><Button variant="ghost" size="xs" onClick={() => void (d.here ? signOut() : end(d.id))}>Sign out</Button></li>)}</ul>
        </div>
      )}
      <Dialog open={!!window} onOpenChange={o => { if (!o) setWindow(undefined) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{window === 'code' ? 'Six digits from your phone' : me.hasPassword ? 'A new password' : 'Set a password'}</DialogTitle><DialogDescription className={window === 'code' || !(TEAM_DOOR || me.hasPassword) ? 'sr-only' : undefined}>{window === 'code' ? 'Scan the picture, then type the code' : 'You stay signed in here, and are signed out everywhere else.'}</DialogDescription></DialogHeader>
          {window === 'code' ? <CodeSetup onDone={() => setWindow(undefined)} /> : window && <PasswordForm onDone={() => setWindow(undefined)} />}
        </DialogContent>
      </Dialog>
    </Group>
  )
}
