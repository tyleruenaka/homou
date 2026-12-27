import { ChevronRight, CircleAlert, FlaskConical, Info } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { boxesOf, DEFAULT_EMAIL, sendsAs, type Check, type MailboxView } from '@shared/campaigns'
import { lookUp, needText } from '@shared/needs'
import type { Workflow, WorkflowGraph } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { emailSteps, type Fix, type Problem } from '@shared/workflows'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useSleepNote } from '@/features/needs/sleep'
import { useGo } from '@/features/needs/use-need'
import { api, showError, type ApiError } from '@/lib/api'
import { dateTime, plural } from '@/lib/format'
import { NEED_STATES, queryClient as qc, useAccount, useMailboxes } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { agentWrites, show, patchWorkflow, useAgents, useCheck, useNames, textsByItself, writesToPeople } from './data'
import { stepTitle, whenText, withEmails } from './describe'
import { aboutDays, firstOpening, midSentence, windowsText } from './email-text'
import { updateStep } from './graph'
import { MakeLive, dueText, type How } from './make-live'
import { MissingNotes, missingFor, notYet, titles, WayTo } from './needs'
import { people } from './people-data'
import { isList } from './state'

type Options = {
  /** Opens the place a line is about. Left out, its own page opens there. */
  onGo?: (problem: Problem) => void
  /** Changes a step in the open builder instead of in the saved steps. */
  onFixStep?: (fix: NonNullable<Fix['step']>) => Promise<void>
  /** Saves what is still being typed. */
  before?: () => Promise<void>
  /** What only the open builder knows to be missing. */
  extra?: Problem[]
}
type Ask = { kind: 'on' | 'live' | 'off'; workflow: WorkflowSummary; open: boolean }
/** Turning on, pausing, carrying on, making changes live and turning off, for the list and for an open one. Render `dialog` once. */
export function useSwitch({ onGo, onFixStep, before, extra = [] }: Options = {}) {
  const navigate = useNavigate(), [ask, setAsk] = useState<Ask | null>(null), [busy, setBusy] = useState<string | null>(null), say = useSay()
  const open = (kind: Ask['kind'], workflow: WorkflowSummary) => setAsk({ kind, workflow, open: true }), close = () => setAsk(a => a && { ...a, open: false })
  const go = (w: WorkflowSummary) => (p: Problem) => {
    close()
    if (p.at === 'business') void navigate('/settings/business')
    else if (p.tab === 'mailboxes') void navigate('/workflows?tab=mailboxes')
    else if (onGo) onGo(p)
    else void navigate(`/workflows/${w.id}${p.at ? `?tab=settings#${p.at}` : p.stepId ?? p.triggerId ? `?step=${p.stepId ?? p.triggerId}` : p.tab && p.tab !== 'steps' ? `?tab=${p.tab}` : ''}`)
  }
  const fix = async (w: WorkflowSummary, { settings, step }: Fix) => {
    if (settings) await patchWorkflow(w.id, { settings })
    // The window has it as it was when it was opened, and says below who sends it and when.
    const now = qc.getQueryData<WorkflowSummary>(['workflows', 'one', w.id])?.settings ?? qc.getQueryData<WorkflowSummary[]>(['workflows', 'list'])?.find(x => x.id === w.id)?.settings
    if (settings && now) setAsk(a => a && { ...a, workflow: { ...a.workflow, settings: now } })
    if (step && onFixStep) await onFixStep(step)
    else if (step) await api.patch(`/workflows/${w.id}`, { graph: updateStep(w.draft, step.id, s => ({ ...s, config: { ...s.config, ...step.config } })) }).catch(showError)
    await qc.invalidateQueries({ queryKey: ['workflows'] })
  }
  /** True when it went through. When something is missing, the window says what. */
  const publish = async (w: WorkflowSummary, how: How = {}): Promise<boolean> => {
    try {
      const saved = await api.post<Workflow>(`/workflows/${w.id}/publish`, how)
      show(w.id, x => ({ ...x, ...saved, hasUnpublishedChanges: false, holdUp: null }))
      say(w, saved, how)
      return true
    } catch (err) {
      if ((err as ApiError).code === 'problems' || ((err as ApiError).data as Check | undefined)?.problems) open('on', w); else showError(err)
      return false
    }
  }
  /** Runs one at a time, so a second click does nothing. */
  const once = async (w: WorkflowSummary, run: () => Promise<unknown>) => { if (busy) return; setBusy(w.id); try { await before?.(); await run() } catch (err) { showError(err) } finally { setBusy(null) } }
  const start = (w: WorkflowSummary) => void once(w, async () => { if (extra.length || isList(w) || w.people.total || w.practice) open('on', w); else await publish(w) })
  const carryOn = (w: WorkflowSummary) => void once(w, async () => {
    // What came due changes by the minute, so it is asked right now.
    const check = await api.get<Check>(`/workflows/${w.id}/check${w.practice ? '?practice=true' : ''}`)
    qc.setQueryData(['workflows', 'check', w.id, w.practice], check)
    if (check.problems.length || extra.length) open('on', w)
    else if (dueText(check.due) || (w.hasUnpublishedChanges && w.people.going + w.people.over > 0)) open('live', w)
    else await publish(w, w.practice ? { practice: true } : {})
  })
  const goLive = (w: WorkflowSummary) => void once(w, async () => { if (extra.length) open('on', w); else if (w.people.going + w.people.over > 0) open('live', w); else await publish(w, w.practice ? { practice: true } : {}) })
  const pause = (w: WorkflowSummary) => void once(w, async () => {
    show(w.id, x => ({ ...x, status: 'paused', pausedReason: null, nextSendAt: null, holdUp: null }))
    try {
      await api.post(`/workflows/${w.id}/pause`)
      const going = w.activeRuns
      toast('Paused', { description: `${going ? `${people(going)} ${going === 1 ? 'stays where they are' : 'stay where they are'}, and nobody` : 'Nobody'} new starts.`, action: { label: 'Undo', onClick: () => { const held = { ...w, status: 'paused' as const }; if (w.hasUnpublishedChanges) open('live', held); else void publish(held, w.practice ? { practice: true } : {}) } } })
    } catch (err) { showError(err); void qc.invalidateQueries({ queryKey: ['workflows'] }) }
  })
  const off = (w: WorkflowSummary, stopRuns: boolean) => void once(w, async () => {
    close()
    const saved = await api.post<Workflow>(`/workflows/${w.id}/unpublish`, { stopRuns })
    show(w.id, x => ({ ...x, ...saved, nextSendAt: null, holdUp: null }))
    toast(`"${w.name}" is off`, { description: !w.activeRuns ? 'Nobody new starts.' : stopRuns ? `${people(w.activeRuns)} taken out.` : 'The people in it finish.' })
  })
  const turnOff = (w: WorkflowSummary) => (w.activeRuns ? open('off', w) : off(w, false))
  const dialog = ask && (
    <Dialog open={ask.open} onOpenChange={o => { if (!o) close() }}>
      <DialogContent className="gap-5 sm:max-w-lg" onCloseAutoFocus={e => e.preventDefault()}>
        {ask.kind === 'on' ? <TurnOn workflow={ask.workflow} extra={extra} onGo={go(ask.workflow)} onFix={f => fix(ask.workflow, f)} onStart={how => publish(ask.workflow, how)} onClose={close} />
          : ask.kind === 'live' ? <MakeLive workflow={ask.workflow} onGo={how => publish(ask.workflow, { ...how, ...(ask.workflow.practice && { practice: true }) })} onClose={close} />
          : <TurnOff workflow={ask.workflow} onOff={stop => off(ask.workflow, stop)} />}
      </DialogContent>
    </Dialog>
  )
  return { start, carryOn, goLive, pause, turnOff, busy, dialog }
}

/** What to say once it is on: what will not work yet, or an agent that writes to the same people. */
function useSay() {
  const navigate = useNavigate(), { data: states } = useQuery(NEED_STATES), { data: account } = useAccount(), { data: agents } = useAgents(), go = useGo(), sleep = useSleepNote()
  return (w: WorkflowSummary, { name, draft: graph }: Pick<Workflow, 'name' | 'draft'>, how: How) => {
    const missing = missingFor(graph, states)
    if (how.practice && !w.practice) return void toast.success(`"${name}" runs in practice`, { description: `Texts and emails are only played, and a day takes a minute. Nothing is really sent.${missing.length ? ` For real: ${titles(missing)}` : ''}`, ...(missing.length && { duration: 12_000 }) })
    const wasOn = w.status !== 'draft' && (!w.practice || !!how.practice), lacks = wasOn ? null : notYet(missing, !!account?.practiceMode), need = lacks && lookUp(lacks.first)!
    const twice = !wasOn && writesToPeople(graph) && agents?.find(a => { const { trigger } = a; return a.enabled && trigger.type === 'event' && graph.triggers.some(t => t.type === trigger.event) && agentWrites(a) })
    toast.success(w.status === 'paused' ? `"${name}" carries on` : wasOn ? 'Your changes are live' : `"${name}" is on`, lacks ? { duration: 12_000, description: lacks.said, action: { label: (states![need!.key] === 'soon' && need!.next?.action) || need!.action, onClick: () => go(lacks.first) } }
      : twice ? { duration: 12_000, description: `The agent "${twice.name}" starts then too and also writes to people, so they may hear from you twice.`, action: { label: 'See agents', onClick: () => navigate('/agents') } }
      : textsByItself(graph) && !wasOn && !isList(w) ? { duration: 12_000, description: 'Its texts only reach people who agreed to get texts, for example on your booking page or in your website chat. Everybody else goes on without them.' }
      : { description: [w.status === 'draft' && isList(w) && 'You can change anything while it runs, or pause it at any time.', !wasOn && sleep('automation')].filter(Boolean).join(' ') || undefined })
  }
}

/** The last look before it runs: what is missing, what to know, and what will happen. */
function TurnOn({ workflow, extra, onGo, onFix, onStart, onClose }: { workflow: WorkflowSummary; extra: Problem[]; onGo: (p: Problem) => void; onFix: (fix: Fix) => Promise<void>; onStart: (how: How) => Promise<boolean>; onClose: () => void }) {
  const { data: check, error, refetch } = useCheck(workflow.id), { data: mailboxes = [] } = useMailboxes(), names = useNames(), [busy, setBusy] = useState<'real' | 'practice' | null>(null)
  const problems = check ? [...check.problems, ...extra.filter(p => !check.problems.some(x => x.message === p.message))] : [], warnings = check?.warnings ?? []
  // Without a mailbox, or with only made-up people in it, it can still be tried without sending anything.
  const ran = !workflow.practice && (!!workflow.launchedAt || workflow.totalRuns > 0), { data: trial } = useCheck(workflow.id, true, problems.length > 0 && !ran), canTry = !!check && !ran && !workflow.practice && !extra.length && (problems.length ? trial?.problems.length === 0 : true), noMailbox = problems.length > 0 && problems.every(p => p.tab === 'mailboxes')
  const lead = useGo(), go = async (practice: boolean) => { setBusy(practice ? 'practice' : 'real'); if (await onStart(practice ? { practice } : workflow.practice ? { practice: false } : {})) onClose(); else void refetch(); setBusy(null) }
  return (
    <>
      <DialogHeader><DialogTitle>{problems.length ? 'Not ready yet' : workflow.practice ? `Turn on "${workflow.name}" for real?` : `Turn on "${workflow.name}"?`}</DialogTitle><DialogDescription>{problems.length ? 'Click a line to go there.' : workflow.practice ? 'What it did in practice is cleared, and everyone starts from the beginning.' : 'This is what will happen.'}</DialogDescription></DialogHeader>
      {error && !check ? <div className="flex items-center gap-3 text-[13px] text-muted-foreground">{error.message}<Button size="xs" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
        : !check ? <div className="space-y-2"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10 w-2/3" /></div> : (
          <>
            {problems.length > 0 ? <Lines lines={problems} onGo={onGo} onFix={onFix} bad below={noMailbox} /> : <Plan workflow={workflow} check={check} names={names} boxes={mailboxes.filter(m => boxesOf(workflow.settings.email, mailboxes).includes(m.id))} />}
            {warnings.length > 0 && <Lines lines={warnings} onGo={onGo} onFix={onFix} />}
            <MissingNotes graph={workflow.draft} skip={problems.flatMap(p => p.need ?? [])} />
          </>
        )}
      <DialogFooter className="items-center">
        {canTry && <Button variant="ghost" className="text-muted-foreground sm:mr-auto" disabled={!!busy} onClick={() => void go(true)}>{busy === 'practice' ? <Spinner /> : <FlaskConical />}Try it in practice</Button>}
        <Button variant="outline" onClick={onClose}>Not yet</Button>
        {noMailbox ? <Button onClick={() => (problems[0].need ? lead(problems[0].need, problems[0].link) : onGo(problems[0]))}>Connect a mailbox</Button> : !problems.length && <Button disabled={!check || !!busy} onClick={() => void go(false)}>{busy === 'real' && <Spinner />}Turn on</Button>}
      </DialogFooter>
    </>
  )
}
function Plan({ workflow: { draft: graph, settings: s, people: p, practice }, check, names, boxes }: { workflow: WorkflowSummary; check: Check; names: ReturnType<typeof useNames>; boxes: MailboxView[] }) {
  const emails = emailSteps(graph).length, sending = emails ? s.sending : null, first = graph.steps.find(x => !x.disabled), opens = sending && firstOpening(sending), split = s.email?.shares
  const starts = first && (first.type === 'send_email' && sending ? (opens ? (opens <= Date.now() + 60_000 ? 'within a few minutes' : midSentence(dateTime(opens))) : 'never, its days are over') : 'right away'), as = sendsAs(s.email)
  // Whoever is in the middle of it goes on there and does not begin again. After practice everyone does.
  const triggers = graph.triggers.filter(t => t.type !== 'manual'), inIt = practice ? 0 : Math.min(p.going, check.people), begin = check.people - inIt
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5 rounded-lg border bg-muted/30 px-4 py-3.5">
      {(p.total > 0 || !triggers.length) && <Row label="Who">{!check.people ? (p.total ? 'Nobody is left in it. People you add later start then' : 'Nobody yet. People you add later start then') : <>{begin > 0 && `${people(begin)}${emails > 0 ? `, ${plural(emails, 'email')} each at most` : ''}`}{begin > 0 && inIt > 0 && '. '}{inIt > 0 && `${people(inIt)} already in it ${inIt === 1 ? 'goes' : 'go'} on from where they are`}</>}</Row>}
      {triggers.length > 0 && <Row label={p.total ? 'Also' : 'Starts'}>{triggers.map((t, i) => { const said = whenText(t, names); return i ? said.replace(/^When /, 'or when ') : said }).join(', ')}</Row>}
      {first && <Row label="First step">{stepTitle(first, graph, withEmails(names, graph))}{begin > 0 && `, ${starts}`}</Row>}
      {sending && check.perDay > 0 && <Row label="How fast">{check.perDayNow < check.perDay ? `${plural(check.perDayNow, 'email')} on the first day, later up to ${check.perDay.toLocaleString()} a day` : `Up to ${check.perDay.toLocaleString()} emails a day`}{check.daysToFinish ? `. Done in ${aboutDays(check.daysToFinish)}` : ''}</Row>}
      {sending && <Row label="When">{windowsText(sending.windows)}</Row>}
      {emails > 0 && boxes.length > 0 && <Row label="From">{as && names.person ? as.kind === 'assigned' ? 'Whoever has them' : names.person(as.id) : boxes.length === 1 ? /* A block of its own, or its first letter becomes a big one. */ <span className="inline-block">{boxes[0].email}</span> : `${boxes.length} mailboxes, ${split ? `split ${boxes.map(m => split[m.id] ?? 0).join(' / ')}` : 'taking turns'}`}</Row>}
      <Row label="It stops">{s.stopOnResponse ? `for anyone who replies${sending?.stopForCompany ? ', and their colleagues' : ''}` : 'when they are through all steps. Replies do not stop it'}</Row>
    </dl>
  )
}
const Row = ({ label, children }: { label: string; children: ReactNode }) => <><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 text-pretty wrap-anywhere first-letter:uppercase">{children}</dd></>
/** `below`: the button for it is at the bottom of the window. */
function Lines({ lines, onGo, onFix, bad, below }: { lines: Problem[]; onGo: (p: Problem) => void; onFix: (fix: Fix) => Promise<void>; bad?: boolean; below?: boolean }) {
  const Icon = bad ? CircleAlert : Info, [fixing, setFixing] = useState<Problem | null>(null)
  return (
    <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
      {lines.map((l, i) => {
        const place = l.stepId || l.triggerId || l.tab
        return (
          <li key={i} className="relative flex items-start gap-2.5 px-3 py-2.5 text-[13px] has-[>button:first-child:hover]:bg-accent/60">
            {place && <button type="button" aria-label={`${l.message}. Go there`} onClick={() => onGo(l)} className="absolute inset-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" />}
            <Icon className={cn('pointer-events-none mt-0.5 size-4 shrink-0', bad ? 'text-destructive' : 'text-muted-foreground')} /><span className="pointer-events-none min-w-0 flex-1 text-pretty">{/* The button next to it says the rest. */ l.need && l.message === needText(l.need) ? lookUp(l.need)!.title : l.message}</span>
            {l.fix ? <Button size="xs" variant="outline" className="relative" disabled={!!fixing} onClick={() => { setFixing(l); void onFix(l.fix!).finally(() => setFixing(null)) }}>{fixing === l && <Spinner />}{l.fix.label}</Button> : l.need && !below ? <WayTo need={l.need} link={l.link} /> : place && <ChevronRight className="pointer-events-none mt-0.5 size-4 shrink-0 text-muted-foreground opacity-50" />}
          </li>
        )
      })}
    </ul>
  )
}
function TurnOff({ workflow: { name, people: p, activeRuns: inIt }, onOff }: { workflow: WorkflowSummary; onOff: (stop: boolean) => void }) {
  // Whoever is in line for the first email has started. The others are only on the list.
  const left = p.waiting + p.going - inIt
  return (
    <>
      <DialogHeader><DialogTitle>Turn off "{name}"?</DialogTitle><DialogDescription>Nobody new starts. What about the {people(inIt)} in it right now?{left > 0 && ` The ${left.toLocaleString()} who ${left === 1 ? 'has' : 'have'} not started ${left === 1 ? 'stays' : 'stay'} on the list.`}</DialogDescription></DialogHeader>
      <DialogFooter><Button variant="outline" onClick={() => onOff(true)}>Take them out</Button><Button onClick={() => onOff(false)}>Let them finish</Button></DialogFooter>
    </>
  )
}
/** Steps that a fix changes in an open builder. */
export const fixStep = (graph: WorkflowGraph, { id, config }: NonNullable<Fix['step']>) => updateStep(graph, id, s => ({ ...s, config: { ...s.config, ...config } }))
