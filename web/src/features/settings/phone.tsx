import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { CALL_COSTS } from '@shared/calls'
import { NEEDS } from '@shared/needs'
import type { PhoneStatus } from '@shared/views'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { trip } from '@/features/needs/ask'
import { ByItself } from '@/features/needs/by-itself'
import { checkMicrophone } from '@/features/phone/use-line'
import { ApiError, api, showError } from '@/lib/api'
import { phoneText } from '@/lib/format'

const CONSOLE = 'https://1console.twilio.com'
/** Twilio's own page for them (twilio.com/docs/iam/api-keys/keys-in-console). It shows API keys first, which nobody needs for this. */
const TOKENS = `${CONSOLE}/go?to=/account/__account__/settings/us1/api-keys/list`
/** Where both of them stand at Twilio (twilio.com/docs/usage/new-twilio-console). */
const Where = () => <>Open <Out href={CONSOLE}>Twilio's first page</Out>, click <Strong>Workbench</Strong> at the bottom and stay on <Strong>Overview</Strong>. The Account SID and the Auth Token stand there. You also find the token under <Out href={TOKENS}>API keys & auth tokens</Out>. <Strong>You do not need an API key.</Strong></>
const KEY = ['connections', 'phone']
/** Every change answers with the new status, so the card never waits for a second request. */
export function useChange<V>(run: (v: V) => Promise<PhoneStatus>, onError: (err: Error, v: V) => void = showError) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: run, onSuccess: status => { qc.setQueryData(KEY, status); void qc.invalidateQueries({ queryKey: ['connections'], exact: true }) }, onError })
}
function useLeave() {
  const confirm = useConfirm()
  const leave = useChange((force: boolean) => api.post<PhoneStatus>('/phone/disconnect', { force }), async err => {
    if (!(err instanceof ApiError && err.code === 'cannot_restore')) showError(err)
    else if (await confirm({ title: 'Forget your numbers anyway?', description: `${err.message} If you go ahead, open each number in Twilio and change its voice settings there.`, action: 'Forget it', destructive: true })) leave.mutate(true)
  })
  return leave
}

export const usePhoneStatus = () => useQuery({ queryKey: KEY, queryFn: () => api.get<PhoneStatus>('/phone/status') })
export const NEW_KEY = 'Twilio no longer accepts the key the CRM has. Connect it once more and everything goes on. Your numbers and their settings stay.'
/** The Twilio account. The numbers have a page of their own. */
export function PhoneSettings() {
  const { data: status, error } = usePhoneStatus()
  if (error) return <p className="text-destructive">{error.message}</p>
  if (!status) return <Spinner className="text-muted-foreground" />
  return !status.accountName ? <Connect /> : status.needsKey ? <div className="space-y-6"><Notice>{NEW_KEY}</Notice><Connect again /></div> : <Account status={status} />
}
export const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">{children}<ExternalLink className="size-3" /></a>
const Strong = ({ children }: { children: ReactNode }) => <b className="font-medium text-foreground">{children}</b>
export const Steps = ({ children }: { children: ReactNode }) => <ol className="list-decimal space-y-2 pl-5 text-pretty text-muted-foreground marker:text-foreground">{children}</ol>
export function Notice({ children }: { children: ReactNode }) {
  return <div role="alert" className="flex gap-2.5 rounded-md border border-warning/40 bg-warning/10 px-3 py-2.5 text-pretty"><TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" /><div className="min-w-0 flex-1">{children}</div></div>
}

// ---- 1. Connect the account ----
const COSTS = [['A phone number', 'about $1.15 a month'], ['A text', 'about 1 cent'], ['A minute on the phone', '1 to 2 cents'], ['Voicemails, written out as text', '5 cents a minute'], ['Recording a call', `${CALL_COSTS.recording}, only if you want it`], ['Keeping recordings at Twilio', `${CALL_COSTS.keeping}, every month`], ['Its transcript', `${CALL_COSTS.transcript}, only if you want it`], ['Registering to text US numbers', NEEDS.us_texts.costs]]
/** `again`: Twilio stopped accepting the key. */
function Connect({ again }: { again?: boolean }) {
  const navigate = useNavigate()
  const [accountSid, setSid] = useState(''), [authToken, setToken] = useState('')
  const [problem, setProblem] = useState<ApiError | null>(null)
  const connect = useChange(() => api.post<PhoneStatus>('/phone/connect', { accountSid, authToken }), err => setProblem(err as ApiError))
  const id = useId()
  return (
    <div className="max-w-2xl space-y-6">
      {!again && <div>
        <p className="mb-3 text-pretty text-muted-foreground">Phone lines come from Twilio. You pay them directly, only for what you use. 200 texts and 200 minutes come to about $9 a month.</p>
        <dl className="divide-y rounded-md border">{COSTS.map(([what, price]) => <div key={what} className="flex flex-wrap justify-between gap-x-4 px-3 py-2"><dt>{what}</dt><dd className="text-muted-foreground tabular-nums">{price}</dd></div>)}</dl>
        <p className="mt-3 text-[13px] text-pretty text-muted-foreground">People can call and text you right after you get a number. You can call US and Canadian phones once Twilio has verified who you are, which is free and takes one to three days. Texts to US phones wait until phone companies have said yes to your registration, which takes a few days more. You fill it in here.</p>
        <ByItself by="texts" className="mt-3" />
      </div>}
      {again ? <p className="text-pretty text-muted-foreground"><Where /></p> : (
        <Steps>
          <li><Out href="https://www.twilio.com/try-twilio">Create a Twilio account</Out> and confirm your email and phone.</li>
          <li>Click the Trial banner in Twilio and choose Upgrade. It asks who you are, for your address, a card and a first amount to load. Trial accounts cannot make these calls or send your own texts.</li>
          <li><Where /></li>
        </Steps>
      )}
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); setProblem(null); connect.mutate(undefined, { onSuccess: () => { if (!trip.get()) toast.success('Twilio is connected') /* the bar that takes you back says it */; if (!again) void navigate('/settings/phone') } }) }}>
        <Field><FieldLabel htmlFor={`${id}-sid`}>Account SID</FieldLabel><Input id={`${id}-sid`} placeholder="Starts with AC" autoComplete="off" spellCheck={false} value={accountSid} onChange={e => setSid(e.target.value)} /></Field>
        <Field><FieldLabel htmlFor={`${id}-token`}>Auth Token</FieldLabel><Input id={`${id}-token`} type="password" placeholder="Click Show in Twilio, then copy it" autoComplete="off" value={authToken} onChange={e => setToken(e.target.value)} /><FieldDescription>Used once to connect, then thrown away.</FieldDescription></Field>
        {problem && <Notice>{problem.message}{problem.data?.link && <p className="mt-1"><Out href={problem.data.link}>Open Twilio</Out></p>}</Notice>}
        <Button type="submit" disabled={connect.isPending || !accountSid.trim() || !authToken.trim()}>{connect.isPending && <Spinner />}{again ? 'Connect again' : 'Connect'}</Button>
      </form>
    </div>
  )
}

// ---- 2. The connected account ----
export function Row({ title, note, children, below }: { title: ReactNode; note?: ReactNode; children?: ReactNode; below?: ReactNode }) {
  return <div className="py-4 first:pt-0"><div className="flex items-center gap-4"><div className="min-w-0 flex-1"><p className="font-medium">{title}</p>{note && <div className="text-[13px] text-pretty text-muted-foreground">{note}</div>}</div>{children}</div>{below}</div>
}
function Account({ status }: { status: PhoneStatus }) {
  const confirm = useConfirm(), leave = useLeave(), n = status.lines.length
  const disconnect = async () => { if (!n || await confirm({ title: 'Disconnect Twilio?', description: `Calls and texts stop here, and ${n === 1 ? 'your number goes' : `your ${n} numbers go`} back to the old settings. You keep ${n === 1 ? 'it' : 'them'} at Twilio, which still charges for ${n === 1 ? 'it' : 'them'}. Your conversations stay.`, action: 'Disconnect', destructive: true })) leave.mutate(false) }
  return (
    <div className="divide-y">
      {status.problem && <div className="pb-4"><Notice>{status.problem}</Notice></div>}
      <Row title={n ? (n === 1 ? phoneText(status.number) : `${n} phone numbers`) : 'Your account is connected'} note={n ? `On your Twilio account "${status.accountName}".${n > 1 ? ` The default is ${phoneText(status.number)}.` : ''}` : 'Now get a number to text and call from. It takes a minute, and Twilio charges for it.'}>
        <Button asChild variant={n ? 'outline' : 'default'} size="sm"><Link to="/settings/phone">{n ? 'Manage numbers' : 'Get a number'}</Link></Button>
      </Row>
      <ByItself by="texts" className="py-4" />
      {n > 0 && <Browser />}
      <div className="pt-4"><Button variant="outline" size="sm" disabled={leave.isPending} onClick={() => void disconnect()}>{leave.isPending && <Spinner />}Disconnect</Button></div>
    </div>
  )
}
/** What this browser still has to allow. */
export function Browser() {
  const [mic, setMic] = useState<string>('prompt')
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => { navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(p => { setMic(p.state); p.onchange = () => setMic(p.state) }, () => {}) }, [])
  const test = () => checkMicrophone().then(() => { setProblem(null); setMic('granted'); toast.success('Your microphone works') }, (err: Error) => setProblem(err.message))
  return (
    <Row title="Microphone" note={problem ?? (mic === 'granted' ? 'Allowed in this browser.' : mic === 'denied' ? 'Blocked. Click the icon to the left of the web address and allow it.' : 'Your browser asks for this on your first call.')}><Button variant="outline" size="sm" onClick={test}>{mic === 'granted' ? 'Test' : 'Allow'}</Button></Row>
  )
}
