import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import type { CallCheck, CallRow } from '@shared/calls'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { NeedNote } from '@/features/needs/line'
import { api, showError } from '@/lib/api'
import { dateTime, plural, timeLabel } from '@/lib/format'
import { useConnections } from '@/lib/queries'
import { TAB } from './phone-provider'
import { begin, newSitting, queueOf, type Sitting } from './session'

/** Every open call and whether it can be made now. `tasks`: changes when they do, so the list is asked for again. */
export const useCallRows = (tasks: unknown, enabled = true) => useQuery({ queryKey: ['calls', 'list', tasks], queryFn: () => api.get<CallRow[]>(`/phone/list?tab=${TAB}`), enabled, placeholderData: prev => prev, staleTime: 0,
  // Nobody says when a call in another window is over, or that this window was the one.
  refetchInterval: q => (q.state.data?.some(r => r.call?.going) ? 5_000 : false) })

const firstOf = (some: { from: number }[]) => (some.length ? { count: some.length, first: some[0].from } : null)
const people = (n: number) => plural(n, 'person', 'people')
type Facts = { n: number; wait: { count: number; first: number } | null; left: { why: string; count: number }[]; unasked: number; practice: number; /** Planned for a time today that is still to come. */ soon?: { count: number; first: number } | null; planned?: number }

function Option({ label, note, on, onChange }: { label: string; note: string; on: boolean; onChange: (on: boolean) => void }) {
  const id = useId()
  return <div className="flex items-start justify-between gap-4 px-3.5 py-3"><label htmlFor={id} className="min-w-0"><span className="block font-medium">{label}</span><span className="block text-[13px] text-pretty text-muted-foreground">{note}</span></label><Switch id={id} checked={on} onCheckedChange={onChange} className="mt-0.5" /></div>
}
/** Said before anybody is called: how many, who waits and who is left out and why. */
function Window({ facts, open, onOpenChange, agreed, onAgreed, later, onLater, starting, onStart }: { facts: Facts | null; open: boolean; onOpenChange: (open: boolean) => void; agreed: boolean; onAgreed: (on: boolean) => void; later?: boolean; onLater?: (on: boolean) => void; starting?: boolean; onStart: () => void }) {
  const phone = useConnections().data?.phone, connected = phone?.bluebox || phone?.connected, n = facts?.n ?? 0, pretend = facts?.practice ?? 0
  const byHand = connected === false && pretend < n, left = facts?.left.reduce((n, x) => n + x.count, 0) ?? 0
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{!facts ? 'Call one after another' : n ? `Call ${people(n)}, one after another` : 'Nobody to call'}</DialogTitle>
          <DialogDescription>{n || !facts ? byHand ? 'You call each of them from your own phone and say how it went. Then the next one comes up.' : phone?.bluebox ? 'Bluebox starts each AI call directly. Once it is over, the next one comes up.' : 'You say how each call went, and the next one starts by itself a few seconds later. You can pause or stop at any time.' : agreed && facts.unasked ? 'None of them ever agreed to hear from you. Turn the switch off to call them anyway.' : 'Nobody on this list can be called right now.'}</DialogDescription>
        </DialogHeader>
        {!facts ? <div className="space-y-2"><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : (
          <div className="space-y-3">
            {facts.wait && <p className="text-pretty">{facts.wait.count === n ? 'It is' : `For ${people(facts.wait.count)} it is`} before 8 in the morning or after 9 in the evening where they are. {facts.wait.count === 1 ? 'That call waits' : 'Those calls wait'}, the first until {dateTime(facts.wait.first).replace(/^To/, 'to')} your time.</p>}
            {facts.soon && <p className="text-pretty">{people(facts.soon.count)} {facts.soon.count === 1 ? 'is' : 'are'} planned for later today and {facts.soon.count === 1 ? 'comes' : 'come'} up then, {facts.soon.count === 1 ? '' : 'the first '}at {timeLabel(facts.soon.first)}.</p>}
            {left > 0 && <div><p>{people(left)} {left === 1 ? 'is' : 'are'} left out:</p><ul className="mt-1 list-disc pl-5 text-[13px] text-muted-foreground marker:text-muted-foreground/60">{facts.left.map(l => <li key={l.why}><span className="tabular-nums">{l.count.toLocaleString()}</span> {l.why[0].toLowerCase() + l.why.slice(1)}</li>)}</ul></div>}
            {(facts.unasked > 0 || !!facts.planned) && (
              <div className="divide-y rounded-lg border">
                {!!facts.planned && onLater && <Option label={`Call ${people(facts.planned)} early`} note={facts.planned === 1 ? 'That call is planned for another day.' : 'Those calls are planned for other days.'} on={!!later} onChange={onLater} />}
                {facts.unasked > 0 && <Option label={`Leave out ${people(facts.unasked)} without a yes`} note="They never agreed to hear from you, as far as the CRM knows. It keeps who said yes to texts. A yes to calls is not kept." on={agreed} onChange={onAgreed} />}
              </div>
            )}
            {pretend > 0 ? <p className="text-[13px] text-muted-foreground">{pretend === n ? 'This is practice, so nobody is really called.' : `${people(pretend)} of them ${pretend === 1 ? 'is' : 'are'} practice, and nobody is really called there.`}</p> : connected === false && <NeedNote name="calls" />}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          {/* Made anew once it can be used, because only then it can take the focus. */}
          <Button key={facts ? 'ready' : 'wait'} autoFocus disabled={!n || starting} onClick={onStart}>{starting && <Spinner />}Start calling</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** From the list of calls under Tasks, in the order it is shown. */
export function StartFromTasks({ order, stamp, open, onOpenChange, onStart }: { order: string[]; stamp: unknown; open: boolean; onOpenChange: (open: boolean) => void; onStart: () => void }) {
  const { data: rows } = useCallRows(stamp, open), [agreed, setAgreed] = useState(false), [later, setLater] = useState(false)
  const now = Date.now(), at = (more: Partial<Sitting>) => queueOf(rows ?? [], order, newSitting(more), now), q = at({ agreed, later }), all = at({ later }), count = (x: typeof q) => x.ready.length + x.waiting.length
  const yes = count(at({ agreed: true, later })), early = count(at({ agreed, later: true })) - count(at({ agreed }))
  const facts: Facts | null = rows ? {
    n: count(q), wait: firstOf(q.waiting.filter(r => r.opensAt > now)), soon: firstOf(q.waiting.filter(r => r.opensAt <= now)), unasked: count(all) - yes, planned: early, practice: [...q.ready, ...q.waiting].filter(r => r.practice).length,
    left: [...Map.groupBy(q.out, r => r.out!)].map(([why, some]) => ({ why, count: some.length })).sort((a, b) => b.count - a.count),
  } : null
  return <Window facts={facts} open={open} onOpenChange={onOpenChange} agreed={agreed} onAgreed={setAgreed} later={later} onLater={setLater} onStart={() => { begin({ agreed, later }); onStart() }} />
}

/** From Contacts: puts them on the list of calls first, each of them once. */
export function StartFromContacts({ ids, open, onOpenChange }: { ids: string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate(), [agreed, setAgreed] = useState(true), [starting, setStarting] = useState(false)
  const { data: check } = useQuery({ queryKey: ['contacts', 'call-check', ids, agreed], queryFn: () => api.post<CallCheck>('/phone/list/check', { ids, agreed }), enabled: open, staleTime: 0, placeholderData: prev => prev })
  const start = async () => {
    setStarting(true)
    try {
      const { taskIds } = await api.post<{ taskIds: string[] }>('/phone/list', { ids: check!.ready })
      begin({ only: taskIds })
      onOpenChange(false)
      void navigate('/tasks?type=call&calling=1')
    } catch (err) { showError(err) } finally { setStarting(false) }
  }
  return <Window facts={check ? { n: check.ready.length, ...check } : null} open={open} onOpenChange={onOpenChange} agreed={agreed} onAgreed={setAgreed} starting={starting} onStart={() => void start()} />
}
