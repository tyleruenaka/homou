import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CalendarPlus, CircleCheckBig, KanbanSquare, Pause, Phone, Play, Undo2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { resultId, type CallResult, type CallRow, type Resulted } from '@shared/calls'
import type { MessageView, TaskView } from '@shared/types'
import type { RecentCall } from '@shared/views'
import { ContactAvatar, ContactLink } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Progress } from '@/components/ui/progress'
import { BookDialog } from '@/features/calendar/book-dialog'
import { ContactPanel } from '@/features/contacts/contact-panel'
import { hasTime } from '@/features/tasks/parse'
import { api, ApiError, qs, showError } from '@/lib/api'
import { dateTime, dayLabel, duration, phoneText, plural, timeLabel } from '@/lib/format'
import { useConnections } from '@/lib/queries'
import { CallCard, useNextMeeting } from './call-card'
import { usePhone } from './phone-provider'
import { AskWhen, ChangeDay, dueIn, offered, ResultButtons, useResultName, useResults } from './results'
import { begin, justStarted, loadSitting, newSitting, queueOf, saveSitting, type Sitting } from './session'
import { useCallRows } from './start-calling'

/** Long enough to see who is next and to take back a wrong click. */
const COUNTDOWN = 8
/** A hole this long between two seconds means the computer slept, and nobody knows whether you are back. */
const ASLEEP = 120_000
/** They changed a moment ago, or somebody dealt with them. The list goes on without them. */
const GOES_ON = ['left_out', 'done', 'night', 'called']
/** The one that was just dealt with. */
type Last = { row: CallRow; result: CallResult; callId?: string; due: number | null }
const again = (tasks: Resulted['tasks'], taskId: string) => { const t = tasks.find(t => t.id === taskId); return !t || t.completedAt || !t.dueAt ? null : t.dueAt }
/** Without a time it is any time that day. */
const from = (due: number | null) => due && !hasTime(due) ? new Date(due).setHours(0, 0, 0, 0) : due

/** Calls everybody on the list, one after another, with the person beside it. It never calls two at once, and nobody before you are there to talk. */
export function CallThrough({ tasks, stamp, onExit }: { tasks: TaskView[]; stamp: unknown; onExit: () => void }) {
  const phone = usePhone(), { live, controls, dock } = phone
  const { data: rows, error, refetch } = useCallRows(stamp)
  const [sitting, setSitting] = useState<Sitting>(() => loadSitting() ?? newSitting())
  const change = (next: (s: Sitting) => Sitting) => setSitting(s => { const n = next(s); saveSitting(n); return n })
  // After a reload somebody may not be sitting there any more.
  const [going, setGoing] = useState(justStarted), [left, setLeft] = useState(COUNTDOWN)
  const [last, setLast] = useState<Last | null>(null), [pinned, setPinned] = useState<string | null>(null), [offer, setOffer] = useState<{ contactId: string; name: string } | null>(null), [problem, setProblem] = useState<{ taskId: string; text: string } | null>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t) }, [])
  useEffect(() => { dock(true); return () => dock(false) }, [])

  const order = useMemo(() => tasks.map(t => t.id), [tasks]), q = useMemo(() => queueOf(rows ?? [], order, sitting, now), [rows, order, sitting, now])
  const mine = live?.taskId ? live : null, elsewhere = !!live && !mine, talking = !!mine && ['connecting', 'ringing', 'active'].includes(mine.phase), nothingToSay = mine?.phase === 'failed' || (mine?.phase === 'ended' && !!mine.unlisted)
  // Whoever is on the phone stays on the screen, also when their task was ticked off or deleted meanwhile.
  const row: CallRow | null = rows?.find(r => r.taskId === (mine?.taskId ?? pinned)) ?? (mine ? { taskId: mine.taskId!, contactId: mine.contactId, name: mine.name ?? phoneText(mine.phone), phone: mine.phone, opensAt: 0, zone: '', agreed: false, practice: !!mine.practice } : q.ready[0] ?? null), task = tasks.find(t => t.id === row?.taskId)
  // Called in some other way today, or in here before the window was closed. How that went comes first.
  const unsaid = !mine && row?.call && !sitting.done[row.taskId] ? row.call : null
  // Without a line of its own the CRM cannot call by itself. You start each call from your own phone.
  const { connected, bluebox } = useConnections().data?.phone ?? {}, line = connected !== false || !!bluebox || !!row?.practice
  const idle = !!row && !live && !unsaid && !offer, stuck = problem && problem.taskId === row?.taskId ? problem.text : null

  const dial = (more: { again?: boolean } = {}) => {
    if (!row?.phone || live) return
    setProblem(null)
    phone.call({ phone: row.phone, contactId: row.contactId, name: row.name, taskId: row.taskId, list: true, provider: bluebox ? 'bluebox' : undefined, ...more, onRefused: err => {
      setNow(Date.now()); void refetch()
      if (!(err instanceof ApiError && GOES_ON.includes(err.code))) { setGoing(false); setProblem({ taskId: row.taskId, text: err.message }) } else if (err.code !== 'called') toast(err.message)
    } })
  }
  // Paused by you, it stays paused, also after a call you start by hand.
  const stay = useRef(false), pause = () => { stay.current = true; setGoing(false) }, goOn = () => { stay.current = false; setProblem(null); setGoing(true) }
  // It only counts while you are looking at it, and not while you write or decide something.
  const held = () => document.visibilityState !== 'visible' || !!document.activeElement?.closest('input, textarea, [contenteditable=true]') || !!document.querySelector('[role=dialog],[role=menu],[role=alertdialog],[role=listbox]')
  const [waits, setWaits] = useState(false), call = useRef(dial)
  call.current = dial
  const counting = going && idle && !stuck && line
  useEffect(() => { setLeft(COUNTDOWN); setWaits(false) }, [row?.taskId, going])
  useEffect(() => {
    if (!counting) return
    let last = Date.now()
    const t = setInterval(() => { const slept = Date.now() - last > ASLEEP; last = Date.now(); if (slept) return setGoing(false); const wait = held(); setWaits(wait); if (!wait) setLeft(n => n - 1) }, 1000)
    return () => clearInterval(t)
  }, [counting, row?.taskId])
  useEffect(() => { if (counting && left <= 0) { setLeft(COUNTDOWN); call.current() } }, [counting, left])
  // Whoever comes up after the end, tonight or in the morning, waits for you.
  const over = !!rows && !row && !live && !offer
  useEffect(() => { if (over) setGoing(false) }, [over])
  // A call that was stopped before it rang, or that came from outside: you decide when it goes on.
  const was = useRef<string | null>(null)
  useEffect(() => {
    if (live) was.current = live.id
    else if (was.current) { was.current = null; if (pinned) { setGoing(false); setPinned(null) } }
  }, [live])
  useEffect(() => { if (elsewhere) setGoing(false) }, [elsewhere])
  const way = useRef(bluebox)
  useEffect(() => { if (way.current !== undefined && way.current !== bluebox) { pause(); void refetch() } way.current = bluebox }, [bluebox])
  useEffect(() => { if (mine) setPinned(mine.taskId!) }, [mine?.taskId])

  const wrote = (r: CallRow, result: CallResult, saved: Promise<Resulted | null>) => {
    change(s => ({ ...s, skipped: s.skipped.filter(id => id !== r.taskId), done: { ...s.done, [r.taskId]: { result: result.id, again: null } } }))
    setLast({ row: r, result, due: null }); setPinned(null); was.current = null
    if (result.id === 'meeting_booked' && r.contactId) setOffer({ contactId: r.contactId, name: r.name })
    setGoing(!stay.current)
    void saved.then(done => {
      if (!done) { change(({ done: { [r.taskId]: _, ...rest }, ...s }) => ({ ...s, done: rest })); setLast(null); setPinned(r.taskId); return setGoing(false) }
      const due = again(done.tasks, r.taskId)
      change(s => ({ ...s, done: { ...s.done, [r.taskId]: { result: result.id, again: from(due) } } }))
      setLast(l => (l?.row.taskId === r.taskId ? { ...l, callId: done.id, due } : l))
    })
  }
  /** For a call that is over already: another day, another result, or none. */
  const say = (callId: string, r: CallResult | null, at?: number) => api.patch<Resulted>(`/phone/calls/${callId}`, { outcome: r?.id ?? null, taskId: row?.call?.id === callId ? row.taskId : last?.row.taskId, at }).catch(err => { showError(err); return null })
  const undo = () => {
    if (!last?.callId || live) return
    setGoing(false); setOffer(null)
    void say(last.callId, null).then(done => { if (!done) return; change(({ done: { [last.row.taskId]: _, ...rest }, ...s }) => ({ ...s, done: rest })); setPinned(last.row.taskId); setLast(null); void refetch() })
  }
  const skip = () => { if (!row || (live && !nothingToSay)) return; if (nothingToSay) { controls!.close(); setGoing(false) } setPinned(null); setOffer(null); setProblem(null); change(s => ({ ...s, skipped: [...s.skipped, row.taskId] })) }
  // The card of a call that is over goes along in the small window.
  const leave = () => { if (talking) return; if (nothingToSay) controls!.close(); saveSitting(null); onExit() }

  useEffect(() => {
    const press = (what: string) => { const b = document.querySelector<HTMLElement>(`[data-call-list] ${what}`); b?.click(); return !!b }
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role=dialog],[role=menu],[role=alertdialog]')) return
      const box = (e.target as HTMLElement).closest('input,textarea,[contenteditable=true]') as HTMLElement | null, key = e.key.toLowerCase()
      if (e.key === 'Escape') { if (box) box.blur(); else if (offer) setOffer(null); else if (!press('[data-back]') && (!live || nothingToSay)) leave(); return }
      // Held down, a key would run through the whole list.
      if (e.repeat || box || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('aside')) return
      const did = /^[1-9]$/.test(key) ? press(`[data-when="${key}"]`) || press(`[data-key="${key}"]`)
        : mine && !nothingToSay ? (key === 'h' ? (controls!.hangUp(), true) : key === 'm' && mine.phase === 'active' ? (controls!.mute(), true) : key === 'n' && (document.querySelector<HTMLElement>('[data-call-list] [data-call-notes]')?.focus(), true))
        : key === 'u' ? (undo(), true) : key === 's' ? (offer ? setOffer(null) : skip(), true) : key === 'p' || (key === ' ' && e.target === document.body) ? (going ? pause() : goOn(), true) : key === 'enter' && e.target === document.body ? press('[data-next]') : false
      if (did) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (error && !rows) return <EmptyState icon={Phone} title="The list of calls did not load" description={error.message} className="m-auto h-full"><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (!rows) return null
  // Whoever comes up again today is not done yet.
  const back = new Set([...q.ready, ...q.waiting, ...q.skipped].map(r => r.taskId)), dealt = Object.keys(sitting.done).filter(id => !back.has(id)).length, total = dealt + q.ready.length + q.waiting.length + q.skipped.length
  const words = [`${dealt} done`, `${(q.ready.length || (row ? 1 : 0)).toLocaleString()} to go`, q.waiting.length > 0 && `${q.waiting.length} later`, q.skipped.length > 0 && `${q.skipped.length} skipped`].filter(Boolean).join(' · ')
  return (
    <div data-call-list className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-4 py-2.5">
        <Progress value={total ? (dealt / total) * 100 : 100} className="h-1.5 flex-1 bg-muted" aria-label="Progress" />
        <span className="text-[13px] text-muted-foreground tabular-nums">{words}</span>
        <Button variant="ghost" size="sm" disabled={talking} title={talking ? 'Hang up first' : undefined} onClick={leave}><X />End</Button>
      </div>
      {last && <LastOne last={last} busy={!!live} onUndo={undo} onDay={at => { if (last.callId) void say(last.callId, last.result, at).then(done => { if (!done) return; const due = again(done.tasks, last.row.taskId); setLast({ ...last, due }); change(s => ({ ...s, done: { ...s.done, [last.row.taskId]: { result: last.result.id, again: from(due) } } })) }) }} />}
      {offer ? <Offer {...offer} onNext={() => setOffer(null)} />
        : !row ? <TheEnd sitting={sitting} q={q} onExit={leave} onSkipped={() => { change(s => ({ ...s, skipped: [] })); goOn() }} onAgain={ids => { begin({ only: ids }); justStarted(); setSitting(loadSitting()!); setLast(null); goOn() }} /> : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t lg:flex-row lg:overflow-hidden">
            <section aria-label={mine ? 'Current call' : 'Next call'} className="flex flex-1 flex-col p-5 lg:overflow-y-auto lg:p-10">
              <div className="w-full max-w-lg space-y-5">
                <Who row={row} now={now} />
                {task && (task.title !== `Call ${row.name}` || task.description || task.opportunityId) && (
                  <div>{task.title !== `Call ${row.name}` && <p className="font-medium text-pretty">{task.title}</p>}{task.description && <p className="mt-1 text-pretty whitespace-pre-wrap text-muted-foreground">{task.description}</p>}{task.opportunityId && <Link to={`/opportunities?deal=${task.opportunityId}`} className="mt-1 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground underline-offset-4 hover:underline"><KanbanSquare className="size-3.5" />{task.opportunityName}</Link>}</div>
                )}
                <LastTime key={row.contactId} contactId={row.contactId} unsaid={unsaid?.id} />
                {mine ? <CallCard key={mine.id} live={mine} controls={controls!} docked={{ onSkip: skip, onResult: (r, saved) => { wrote(row, r, saved); controls!.close() } }} />
                  : unsaid?.going ? <p>You are on the phone with {row.name.split(' ')[0]} in another window of the CRM. Say there how it went.</p>
                  : unsaid ? <Unsaid name={row.name} call={unsaid} onAgain={() => dial({ again: true })} onSkip={skip} onPick={(r, at) => wrote(row, r, say(unsaid.id, r, at))} />
                  : (
                    <div className="space-y-3">
                      {stuck && <p role="alert" className="text-[13px] text-pretty text-destructive">{stuck}</p>}
                      {row.practice && <p className="text-[13px] text-muted-foreground">Practice, nobody is called</p>}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button data-next disabled={elsewhere} onClick={() => dial()}><Phone />{going && !stuck ? 'Call now' : `Call ${row.name.split(' ')[0]}`}<Kbd className="hidden bg-primary-foreground/15 text-primary-foreground md:inline-flex">↵</Kbd></Button>
                        {!line ? null : going ? <Button variant="outline" onClick={pause}><Pause />Pause<Kbd className="max-md:hidden">P</Kbd></Button> : <Button variant="outline" disabled={elsewhere} onClick={goOn}><Play />Go on by itself<Kbd className="max-md:hidden">P</Kbd></Button>}
                        <Button variant="ghost" onClick={skip}>Skip<ArrowRight /><Kbd className="max-md:hidden">S</Kbd></Button>
                      </div>
                      <p role="timer" aria-live="off" className="h-5 text-[13px] text-muted-foreground tabular-nums">{elsewhere ? live.phase === 'incoming' ? 'Somebody is calling you' : live.phase === 'active' ? 'You are on another call' : 'Another call is still open. Say how it went and close it, then go on here' : !line ? 'You have no number in the CRM yet, so each call goes out from your own phone' : counting ? (waits ? 'Waits while you are busy here' : `Calls ${left <= 1 ? 'now' : `in ${left} seconds`}`) : stuck ? '' : 'Paused'}</p>
                    </div>
                  )}
              </div>
            </section>
            {row.contactId && <aside aria-label="Contact" className="shrink-0 border-t lg:w-96 lg:overflow-y-auto lg:border-t-0 lg:border-l"><ContactPanel key={row.contactId} contactId={row.contactId} /></aside>}
          </div>
        )}
    </div>
  )
}

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone
const clock = (at: number, timeZone: string) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
function Who({ row, now }: { row: CallRow; now: number }) {
  const there = row.zone && clock(now, row.zone) !== clock(now, HERE) ? clock(now, row.zone) : null
  return (
    <div className="flex items-center gap-4">
      <ContactAvatar name={row.name} className="size-12 text-base" />
      <div className="min-w-0 flex-1"><h2 className="flex text-2xl font-semibold tracking-tight"><ContactLink id={row.contactId} name={row.name} /></h2><p className="text-muted-foreground tabular-nums">{[phoneText(row.phone), there && `${there} there`].filter(Boolean).join(' · ')}</p></div>
    </div>
  )
}
/** The last call and the last message, so you know where you left off. */
function LastTime({ contactId, unsaid }: { contactId: string | null; unsaid?: string }) {
  // What happens from here on is not the last time.
  const [since] = useState(Date.now)
  const { data } = useQuery({ queryKey: ['messages', 'last', contactId], queryFn: () => api.get<MessageView[]>(`/messages${qs({ contactId, limit: 20 })}`), enabled: !!contactId }), name = useResultName()
  const call = data?.findLast(m => m.call && m.call.id !== unsaid && m.call.startedAt < since && !['ringing', 'in_progress'].includes(m.call.status))?.call, said = data?.findLast(m => m.createdAt < since && (m.channel === 'sms' || m.channel === 'email') && m.status !== 'scheduled')
  if (!call && !said) return null
  const line = (what: string, when: number, text: ReactNode, note?: string | null) => <li className="flex gap-3"><span className="w-20 shrink-0 text-muted-foreground">{what}</span><span className="min-w-0 flex-1"><span className="line-clamp-2 break-words">{text}<span className="text-muted-foreground"> · {dayLabel(when).replace(/^(Today|Yesterday)/, w => w.toLowerCase())}</span></span>{note && <span className="mt-0.5 line-clamp-3 break-words whitespace-pre-wrap text-muted-foreground">{note}</span>}</span></li>
  return (
    <ul aria-label="Last time" className="space-y-2 rounded-lg border px-3.5 py-3 text-[13px]">
      {call && line('Last call', call.startedAt, [name(call.outcome) ?? (call.status === 'completed' ? 'You talked' : call.direction === 'in' ? 'You missed it' : 'Not answered'), call.durationSec > 0 && duration(call.durationSec)].filter(Boolean).join(', '), call.notes)}
      {said && line(said.direction === 'in' ? 'They wrote' : 'You wrote', said.createdAt, said.subject ? `${said.subject}: ${said.body}` : said.body)}
    </ul>
  )
}
const when = (at: number) => { const day = dayLabel(at); return `${day === 'Today' ? '' : day === 'Yesterday' ? 'yesterday ' : `on ${day} `}at ${timeLabel(at)}` }
/** They were on the phone, and nobody has said yet how that went. */
function Unsaid({ name, call, onPick, onAgain, onSkip }: { name: string; call: NonNullable<CallRow['call']>; onPick: (r: CallResult, at?: number) => void; onAgain: () => void; onSkip: () => void }) {
  const [asking, setAsking] = useState<CallResult | null>(null)
  return (
    <div className="space-y-3">
      <p className="text-pretty">{call.direction === 'in' ? `${name.split(' ')[0]} called you` : `You called ${name.split(' ')[0]}`} {when(call.startedAt)}. How did it go?</p>
      {asking ? <AskWhen name={asking.name} numbered onPick={at => onPick(asking, at)} onCancel={() => setAsking(null)} /> : <ResultButtons value={null} numbered onPick={r => (r.then === 'ask' ? setAsking(r) : onPick(r))} />}
      <div className="flex gap-2"><Button variant="ghost" size="sm" onClick={onAgain}><Phone />Call again now</Button><Button variant="ghost" size="sm" onClick={onSkip}>Skip<ArrowRight /></Button></div>
    </div>
  )
}
/** What became of the one before, with the way back. */
function LastOne({ last, busy, onUndo, onDay }: { last: Last; /** On the next call already. */ busy: boolean; onUndo: () => void; onDay: (at: number) => void }) {
  return (
    <div role="status" className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-1.5 border-t bg-muted/40 px-4 py-1 text-[13px]">
      <span className="min-w-0 truncate"><span className="font-medium">{last.row.name}</span>: {last.result.name}</span>
      {last.due ? last.result.then === 'next_day' ? <ChangeDay due={last.due} onPick={onDay} /> : <span className="text-muted-foreground">· again {dueIn(last.due)}</span> : last.result.id === 'do_not_call' ? <span className="text-muted-foreground">· nobody calls them from here any more</span> : null}
      <Button variant="ghost" size="xs" className="ml-auto text-brand" disabled={!last.callId || busy} onClick={onUndo}><Undo2 />Undo<Kbd className="max-md:hidden">U</Kbd></Button>
    </div>
  )
}
/** A meeting was agreed on. It belongs in the calendar before the next one rings. */
function Offer({ contactId, name, onNext }: { contactId: string; name: string; onNext: () => void }) {
  const { data } = useNextMeeting(contactId), [open, setOpen] = useState(false), there = data?.[0]
  // Nothing to do when it is there already.
  useEffect(() => { if (there && !open) onNext() }, [there, open])
  if (!data || there) return <div className="flex-1 border-t" />
  return (
    <EmptyState icon={CalendarPlus} title={`The meeting with ${name} is not in your calendar yet`} description="Put it in now, while you know the time. The next call waits." className="m-auto">
      <div className="flex gap-2"><Button data-next onClick={() => setOpen(true)}><CalendarPlus />Put it in the calendar<Kbd className="bg-primary-foreground/15 text-primary-foreground max-md:hidden">↵</Kbd></Button><Button variant="ghost" onClick={onNext}>Next call<ArrowRight /><Kbd className="max-md:hidden">S</Kbd></Button></div>
      <BookDialog open={open} onOpenChange={setOpen} contactId={contactId} />
    </EmptyState>
  )
}

/** What came out of it. Counted from the calls themselves, so it is right after a reload too. */
function TheEnd({ sitting, q, onExit, onSkipped, onAgain }: { sitting: Sitting; q: ReturnType<typeof queueOf>; onExit: () => void; onSkipped: () => void; onAgain: (taskIds: string[]) => void }) {
  const { data: made } = useQuery({ queryKey: ['calls', 'since', sitting.began], queryFn: () => api.get<RecentCall[]>(`/phone/calls${qs({ since: sitting.began })}`) }), results = useResults(), [busy, setBusy] = useState(false)
  // Before that it would say for a moment that nobody was called.
  if (!made) return <div className="flex-1 border-t" />
  const count = (id: string) => made.filter(c => resultId(c.outcome) === id).length, nobody = Object.entries(sitting.done).filter(([, d]) => d.result === 'no_answer').map(([id]) => id)
  const people = new Set(made.map(c => c.contactId)).size, reached = new Set(made.filter(c => c.outcome && !['no_answer', 'wrong_number'].includes(resultId(c.outcome)!)).map(c => c.contactId)).size
  const lines = [...offered(results), ...results.filter(r => r.off || r.gone)].map(r => ({ name: r.name, n: count(r.id) })).filter(l => l.n), next = q.waiting[0]
  const callAgain = async () => { setBusy(true); try { const today = new Date().setHours(23, 59, 0, 0); await api.post('/tasks/many', { changes: nobody.map(id => ({ id, dueAt: today })) }); onAgain(nobody) } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto border-t p-6">
      <div className="my-auto w-full max-w-sm space-y-6">
        <div className="text-center"><span className="mx-auto mb-3 grid size-10 place-items-center rounded-lg bg-muted"><CircleCheckBig className="size-5" /></span><h2 className="text-lg font-semibold tracking-tight">{people ? 'That was everyone for now' : 'Nobody to call right now'}</h2>{people > 0 && <p className="mt-1 text-muted-foreground">You called {plural(people, 'person', 'people')} and reached {reached.toLocaleString()}.</p>}</div>
        {lines.length > 0 && <dl className="divide-y rounded-lg border">{lines.map(l => <div key={l.name} className="flex justify-between px-3.5 py-2"><dt>{l.name}</dt><dd className="font-medium tabular-nums">{l.n}</dd></div>)}</dl>}
        {(next || q.out.length > 0) && <div className="space-y-1 text-[13px] text-pretty text-muted-foreground">
          {next && <p>{plural(q.waiting.length, 'person waits', 'people wait')} for a better time, {next.name} until {dateTime(next.from).replace(/^To/, 'to')}. They come up here once it is time, and stay on your list if you close this.</p>}
          {q.out.length > 0 && <p>{plural(q.out.length, 'person', 'people')} on your list {q.out.length === 1 ? 'was' : 'were'} left out: {q.out.slice(0, 3).map(r => `${r.name} (${r.out![0].toLowerCase()}${r.out!.slice(1)})`).join(', ')}{q.out.length > 3 && ' and more'}.</p>}
        </div>}
        <div className="flex flex-wrap justify-center gap-2">
          {q.skipped.length > 0 && <Button variant="outline" onClick={onSkipped}>Call the {q.skipped.length === 1 ? 'one' : q.skipped.length} you skipped</Button>}
          {nobody.length > 0 && <Button variant="outline" disabled={busy} onClick={() => void callAgain()}><Phone />Try the {nobody.length === 1 ? 'one' : nobody.length} without an answer again</Button>}
          <Button variant={q.skipped.length || nobody.length ? 'ghost' : 'outline'} onClick={onExit}>Back to your tasks</Button>
        </div>
      </div>
    </div>
  )
}
