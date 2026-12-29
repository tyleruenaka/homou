import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Circle, CircleAlert, ExternalLink, Info, Minus } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Connection, ConnectionCard as Card, ConnectionKey, ConnectionTest, Fix, TestKind, TestStep } from '@shared/connections'
import { Button, buttonVariants } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { useWanted } from '@/features/needs/ask'
import { useOnline } from '@/features/needs/sleep'
import { useNow } from '@/hooks/use-now'
import { api } from '@/lib/api'
import { ago, phoneText } from '@/lib/format'
import { BASE } from '@/lib/place'
import { CONNECTION_CARDS, useAccount } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { ConnectionFace, WHOLE } from './connection-topics'
import { openGoogle } from './google-sign-in'

const IN_OTHERS: Partial<Record<ConnectionKey, { verb?: string; gives: string }>> = BASE ? {
  cloud: { verb: 'Add booking links', gives: 'Booking links and website chat, for this workspace.' },
  vercel: { gives: 'All workspaces are hosted together.' }, supabase: { gives: 'All workspaces share one Supabase.' },
} : {}

type Props = { connection: Connection; /** Undefined while loading. */ card: Card | undefined; open: boolean; /** A link has just led here. */ linked: boolean; onToggle: () => void; children: ReactNode }
/** One connection: folded it says what it is and how it is doing, and opened it has everything about it. */
export function ConnectionCard({ connection, card, open, linked, onToggle, children }: Props) {
  const inside = useId(), { key, name } = connection, problem = card?.problem, next = !problem && !open && card?.next, on = card && card.state !== 'off', wanted = useWanted() === key, online = useOnline(), other = IN_OTHERS[key]
  const verb = card && !problem && !open && !next && (card.state === 'off' ? other ? other.verb : 'Connect' : card.state === 'started' && (key === 'google' ? 'Connect yours' : 'Continue'))
  return (
    <section id={key} aria-label={name} className={cn('scroll-mt-6 rounded-lg transition-colors duration-700', linked && 'bg-brand-soft', wanted && 'inset-ring-2 inset-ring-brand/40')}>
      <ConnectionFace connection={connection} costs={card?.costs ?? undefined} says={on && card.detail || (other?.gives ?? (key === 'supabase' && online ? 'Optional. A second copy.' : undefined))} title={<button type="button" aria-expanded={open} aria-controls={inside} onClick={onToggle} className={WHOLE}>{verb && <span className="sr-only">{verb} </span>}{name}</button>}>
        {/* As wide as the button, so the words in front stay where they are when it is opened. */}
        <span className={cn('flex min-w-20 items-center justify-end gap-2.5', next && 'max-sm:flex-col max-sm:items-end max-sm:gap-1.5')}>{card && (verb ? <span aria-hidden className={cn(buttonVariants({ size: 'sm', variant: 'outline' }), 'text-foreground group-hover:bg-accent dark:group-hover:bg-input/50')}>{verb}</span> : <>
          {(problem || card.next || card.state === 'on' || card.state === 'busy') && <span className="flex items-center gap-1.5"><span aria-hidden className={cn('size-1.5 rounded-full', problem ? 'bg-warning' : card.state === 'busy' ? 'bg-muted-foreground/40' : 'bg-success')} />{problem ? 'Needs you' : card.state === 'busy' ? 'Getting ready' : 'Connected'}</span>}
          {next ? <Button asChild size="sm" variant="outline" className="relative z-1 text-foreground"><Link to={next.url}>{next.label}</Link></Button> : <ChevronDown aria-hidden className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')} />}
        </>)}</span>
      </ConnectionFace>
      {problem && !(open && problem.inside) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2.5">
          <p className="flex min-w-56 flex-1 items-start gap-2 text-[13px] text-pretty"><CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /><span className="min-w-0 wrap-anywhere"><span className="sr-only">Something is not working. </span>{problem.text}</span></p>
          {problem.fix && <Solve fix={problem.fix} onOpen={open ? undefined : onToggle} />}
        </div>
      )}
      <div id={inside} hidden={!open}>
        {open && <>
          <div className="border-t p-4 empty:hidden">{children}</div>
          {card?.state === 'on' && card.tries && <TestIt card={card} name={name} />}
        </>}
      </div>
    </section>
  )
}
/** What solves it: a page elsewhere, a new sign-in, or something inside the card. */
export function Solve({ fix, onOpen }: { fix: Fix; onOpen?: () => void }) {
  if (fix.account) { const { id, email } = fix.account; return <Button size="sm" variant="outline" onClick={() => { onOpen?.(); openGoogle({ account: id, email }) }}>{fix.label}</Button> }
  if (!fix.url) return onOpen ? <Button size="sm" variant="outline" onClick={onOpen}>{fix.label}</Button> : null
  return <Button asChild size="sm" variant="outline">{fix.url.startsWith('/') ? <Link to={fix.url}>{fix.label}</Link> : <a href={fix.url} target="_blank" rel="noreferrer">{fix.label}<ExternalLink /></a>}</Button>
}

// ---- Test it ----

export function TestIt({ card, name }: { card: Card; name: string }) {
  const qc = useQueryClient(), { test, accounts } = card
  const [account, setAccount] = useState<string>()
  const start = useMutation({ mutationFn: (input: { kind: TestKind; account?: string; phone?: string }) => api.post<Card[]>(`/connections/${card.key}/test`, input), onError: () => {}, onSuccess: cards => { qc.setQueryData(CONNECTION_CARDS.queryKey, cards) } })
  const busy = start.isPending || test?.state === 'running', kind = start.isPending ? start.variables.kind : test?.kind
  return (
    <div className="space-y-4 border-t px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="min-w-56 flex-1"><h5 className="font-medium">Does it work?</h5><p className="text-[13px] text-pretty text-muted-foreground">{card.tries}</p></div>
        {accounts.length > 1 && <Select value={accounts.some(a => a.id === account) ? account : accounts[0].id} onValueChange={setAccount} disabled={busy}><SelectTrigger size="sm" aria-label="Account to test" className="max-w-56"><SelectValue /></SelectTrigger><SelectContent align="end">{accounts.map(a => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select>}
        <Button size="sm" variant="outline" aria-label={`Test ${name}`} disabled={busy} onClick={() => start.mutate({ kind: 'check', account })}>{busy && kind === 'check' && <Spinner />}Test it</Button>
      </div>
      {card.key === 'phone' && <OwnPhone busy={busy ? kind : undefined} onStart={(kind, phone) => start.mutate({ kind, phone })} />}
      {start.error && <p role="alert" className="flex items-start gap-1.5 text-[13px] text-pretty text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" />{start.error.message}</p>}
      {test && !start.error && <Steps test={test} />}
    </div>
  )
}
/** These two cost money, so each button says how much. */
function OwnPhone({ busy, onStart }: { busy: TestKind | undefined; onStart: (kind: 'text' | 'call', phone: string) => void }) {
  const id = useId(), { data: account } = useAccount(), [typed, setTyped] = useState<string>(), phone = typed ?? phoneText(account?.ownerPhone)
  const go = (kind: 'text' | 'call', label: string) => <Button size="sm" variant="outline" disabled={!phone.trim() || !!busy} onClick={() => onStart(kind, phone)}>{busy === kind && <Spinner />}{label}</Button>
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-[13px] text-muted-foreground">Or hear it for yourself, on your own phone. Twilio charges for these two.</label>
      <div className="flex flex-wrap gap-2"><Input id={id} type="tel" autoComplete="tel" placeholder="Your phone number" value={phone} onChange={e => setTyped(e.target.value)} className="h-8 w-48 max-sm:w-full" />{go('text', 'Text me, about 1 cent')}{go('call', 'Call me, about 2 cents')}</div>
    </div>
  )
}

const LOOK: Record<TestStep['state'], ReactNode> = {
  waiting: <Circle className="size-4 text-muted-foreground/40" />, running: <Spinner className="size-4 text-muted-foreground" />, ok: <Check className="size-4 text-success" />,
  note: <Info className="size-4 text-warning" />, failed: <CircleAlert className="size-4 text-destructive" />, skipped: <Minus className="size-4 text-muted-foreground/40" />,
}
const SAYS: Record<TestStep['state'], string> = { waiting: 'Still to come', running: 'Being tried', ok: 'Works', note: 'Works, with a note', failed: 'Does not work', skipped: 'Not tried' }
const RESULT: Record<ConnectionTest['state'], string> = { running: 'Trying it out', ok: 'Everything works', note: 'It works, with something to know', failed: 'Something is not working' }
function Steps({ test }: { test: ConnectionTest }) {
  useNow()
  return (
    <div className="rounded-md bg-muted/50 px-3.5 py-3">
      <ol className="space-y-2.5">
        {test.steps.map(s => {
          const quiet = s.state === 'waiting' || s.state === 'skipped'
          return (
            <li key={s.title} className="flex items-start gap-2.5">
              <span className="mt-0.5 shrink-0" title={SAYS[s.state]}>{LOOK[s.state]}<span className="sr-only">{SAYS[s.state]}: </span></span>
              <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-2">
                <div className="min-w-48 flex-1"><p className={cn(quiet && 'text-muted-foreground')}>{s.title}</p>{s.text && <p className={cn('text-[13px] text-pretty wrap-anywhere', s.state === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{s.text}</p>}</div>
                {s.fix && (s.fix.url || s.fix.account) && <Solve fix={s.fix} />}
              </div>
            </li>
          )
        })}
      </ol>
      <p role="status" className="mt-3 border-t pt-2.5 text-[13px]"><span className="font-medium">{RESULT[test.state]}</span>{test.finishedAt && <span className="text-muted-foreground"> · tested {ago(test.finishedAt)}</span>}</p>
    </div>
  )
}
