import { useQuery } from '@tanstack/react-query'
import { Bell, CalendarDays, FileText, ListTodo, Mail, MessageCircle, MessageSquareText, Monitor, Smartphone, Sparkles, UsersRound, Zap, type LucideIcon } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { MeNow } from '@shared/people'
import { wantsNotice, type NoticeKind, type NoticeWay } from '@shared/team'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { BLOCKED, showAlert, useAllowed } from '@/features/command/alerts'
import { canPush, onPhone, PUSH, turnOffPush, turnOnPush } from '@/features/command/push'
import { macApp } from '@/features/leads/app'
import { NeedsLine } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { api, showError } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { useConnections, useMe } from '@/lib/queries'
import { Group } from './group'
import { save } from './profile'

const WAYS: { way: NoticeWay; label: string }[] = [{ way: 'crm', label: 'In-app' }, { way: 'computer', label: 'Push' }, { way: 'email', label: 'Email' }, { way: 'text', label: 'SMS' }]
const AREAS: { label: string; icon: LucideIcon; rows: { kind: NoticeKind; label: string; hint?: string; team?: true }[] }[] = [
  { label: 'Conversations', icon: MessageCircle, rows: [{ kind: 'message', label: 'New messages and replies' }, { kind: 'call', label: 'Missed calls and voicemail' }, { kind: 'mention', label: 'Somebody mentions you', team: true }] },
  { label: 'Forms', icon: FileText, rows: [{ kind: 'form', label: 'Somebody fills in a form', hint: 'A form can email you its answers too. That is in its own settings.' }] },
  { label: 'Tasks', icon: ListTodo, rows: [{ kind: 'task', label: 'A task is due' }, { kind: 'summary', label: 'Daily summary', hint: 'Tasks and meetings of the day, when your working hours begin.' }] },
  { label: 'Calendar', icon: CalendarDays, rows: [{ kind: 'meeting', label: 'A meeting is booked, moved or cancelled' }, { kind: 'soon', label: 'A meeting starts in 10 minutes' }] },
  { label: 'Automations', icon: Zap, rows: [{ kind: 'automation', label: 'An automation notifies you', hint: 'From the step "Internal notification". When it sends an email or an SMS, that comes whatever you choose here.' }] },
  { label: 'Team', icon: UsersRound, rows: [{ kind: 'given', label: 'Something is assigned to you', team: true }] },
  { label: 'AI', icon: Sparkles, rows: [{ kind: 'question', label: 'AI needs your OK or has a question' }] },
  { label: 'System', icon: Bell, rows: [{ kind: 'trouble', label: 'Something stopped working', hint: 'Such as a mailbox that needs you to sign in again.' }] },
]

export function NotificationSettings() {
  const me = useMe() as MeNow | undefined
  if (!me) return null
  if (me.lookingAs) return <p className="text-pretty text-muted-foreground">This page is only for {me.lookingAs.name}.</p>
  return (
    <div className="space-y-10">
      <Group title="Where you get them"><div className="divide-y rounded-lg border">{!onPhone() && <ThisComputer />}<Phones me={me} /><ByEmail me={me} /><BySms me={me} /></div></Group>
      <Group title="What you hear about"><Choices me={me} /></Group>
    </div>
  )
}

const textLink = 'text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline'
function Place({ icon: Icon, label, children, action }: { icon: LucideIcon; label: string; children: ReactNode; action?: ReactNode }) {
  return <div className="flex items-start gap-3 px-4 py-3"><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><div className="min-w-0 flex-1">{label}<div className="text-[13px] text-pretty text-muted-foreground">{children}</div></div>{action}</div>
}

function ThisComputer() {
  const { allowed, ask } = useAllowed(), [tried, setTried] = useState(false)
  const tryIt = () => { if (showAlert('This is how it looks', { body: 'A click brings you to what it is about.' })) setTried(true); else toast.error('This browser cannot show alerts') }
  return (
    <Place icon={Monitor} label="Push on this computer" action={allowed === 'default' ? <Button variant="outline" size="sm" onClick={ask}>Turn on</Button> : allowed === 'granted' && <Button variant="ghost" size="sm" onClick={tryIt}>Send a test</Button>}>
      {allowed === 'granted' ? <>On, while you are in another window{macApp ? ', also when this one is closed' : '. The CRM has to stay open in a tab'}.{tried && ` Nothing came? Allow ${macApp ? 'Homou' : 'your browser'} in the notification settings of your computer.`}</>
        : allowed === 'default' ? 'Shows them while you are in another window.' : allowed === 'denied' ? BLOCKED : 'This browser cannot show alerts.'}
    </Place>
  )
}

function Phones({ me }: { me: MeNow }) {
  const { data } = useQuery(PUSH), [busy, setBusy] = useState(false), { allowed } = useAllowed()
  const phones = data?.phones ?? [], here = phones.find(p => p.here), others = phones.filter(p => !p.here)
  const run = async (what: () => Promise<unknown>) => { setBusy(true); try { await what() } catch (err) { showError(err) } setBusy(false) }
  const installFirst = onPhone() && !canPush(), ready = onPhone() && canPush()
  return (
    <Place icon={Smartphone} label={onPhone() ? 'Push on this phone' : 'Push on your phone'} action={busy ? <Spinner className="mt-1" /> : ready && data && allowed !== 'denied' && (here
      ? <div className="flex shrink-0 gap-1"><Button variant="ghost" size="sm" onClick={() => void run(() => api.post('/me/push/test'))}>Send a test</Button><Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => void run(() => turnOffPush(here.id))}>Turn off</Button></div>
      : <Button variant="outline" size="sm" onClick={() => void run(turnOnPush)}>Turn on</Button>)}>
      {installFirst && <>Add the CRM to your home screen first: in your browser, tap Share, then Add to Home Screen. Open it from there, come back to this page and turn it on.</>}
      {ready && (allowed === 'denied' ? 'Your phone blocks them. Allow notifications for this app in the settings of your phone.' : here ? 'On, also while the CRM is closed.' : 'They come like those of any other app, also while the CRM is closed.')}
      {!onPhone() && (me.online ? <>{others.length ? 'Another phone?' : 'Get them like those of any other app.'} Open the CRM on your phone, add it to your home screen, and turn it on there on this page.</> : <>Works once your phone can reach the CRM. <NeedsLine name="online" className="align-bottom" /></>)}
      {others.length > 0 && <ul className="mt-1">{others.map(p => <li key={p.id} className="flex items-center gap-2"><span className="min-w-0 truncate text-foreground">{p.device ?? 'A phone'}</span><Button variant="ghost" size="xs" aria-label={`Turn off on ${p.device ?? 'a phone'}`} className="text-muted-foreground" onClick={() => void run(() => api.del(`/me/push/${p.id}`))}>Turn off</Button></li>)}</ul>}
    </Place>
  )
}

function ByEmail({ me }: { me: MeNow }) {
  const from = useConnections().data?.google.email
  return <Place icon={Mail} label="Email">{!me.email ? <Link to="/settings/profile#ownerEmail" className={textLink}>Add your email address</Link> : !from ? <NeedsLine name="email" full /> : <>To {me.email}, from {from}. It comes when you have not seen something within 5 minutes.</>}</Place>
}
function BySms({ me }: { me: MeNow }) {
  const from = useConnections().data?.phone.numbers.find(n => n.sms)?.number
  return <Place icon={MessageSquareText} label="SMS">{!me.phone ? <Link to="/settings/profile#ownerPhone" className={textLink}>Add your phone number</Link> : !from ? <NeedsLine name="texts" full /> : <>To {phoneText(me.phone)}, from {phoneText(from)}. Twilio charges for each text.</>}</Place>
}

function Choices({ me }: { me: MeNow }) {
  const email = [useNeed('email'), useNeed('your_email')], text = [useNeed('texts'), useNeed('your_phone')]
  const lacks = { crm: undefined, computer: undefined, email: email.find(n => n.missing), text: text.find(n => n.missing) }
  const choose = (kind: NoticeKind, way: NoticeWay, on: boolean) => void save({ notices: { ...me.notices, [kind]: { ...me.notices[kind], [way]: on } } })
  const areas = AREAS.map(a => ({ ...a, rows: a.rows.filter(r => !r.team || !me.alone) })).filter(a => a.rows.length)
  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader><TableRow className="hover:bg-transparent"><TableHead><span className="sr-only">Notification</span></TableHead>{WAYS.map(({ way, label }) => <TableHead key={way} scope="col" className="w-14 px-0 text-center sm:w-20">{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>
          {areas.map(({ label: area, icon: Icon, rows }) => (
            <Fragment key={area}>
              <TableRow className="border-b-0 hover:bg-transparent"><TableHead scope="colgroup" colSpan={WAYS.length + 1} className="h-10 pt-3 pl-4"><span className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" />{area}</span></TableHead></TableRow>
              {rows.map(({ kind, label, hint }) => (
                <TableRow key={kind}>
                  <TableHead scope="row" className="h-11 py-2 pl-4 font-normal whitespace-normal sm:pl-10">{label}{hint && <span className="block text-[13px] text-pretty text-muted-foreground">{hint}</span>}</TableHead>
                  {WAYS.map(({ way, label: by }) => {
                    const need = lacks[way]
                    return <TableCell key={way} className="p-0"><label className="grid h-11 cursor-pointer place-items-center"><Checkbox aria-label={`${label}, ${by}`} checked={wantsNotice(me.notices, kind, way, me.alone)} onCheckedChange={next => { if (next && need) need.ask(); else choose(kind, way, next === true) }} /></label></TableCell>
                  })}
                </TableRow>
              ))}
            </Fragment>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
