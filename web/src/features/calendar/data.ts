import { useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { createElement } from 'react'
import { toast } from 'sonner'
import type { BookingRules } from '@shared/inputs'
import type { GoogleEventView } from '@shared/booking'
import type { WorkHours } from '@shared/slots'
import type { AppointmentView } from '@shared/types'
import { api, ApiError, qs, showError } from '@/lib/api'
import { dateTime, timeLabel } from '@/lib/format'
import { useConfirm } from '@/components/app/confirm'
import { useNeed } from '@/features/needs/use-need'
import { usePeople } from '@/components/app/person'
import { findConflicts, peopleIn } from './hours'
import { firstName, newsOf, sendNews, startTell, TellBox } from './tell'

type Range = { from: number; to: number }
export const useAppointments = (q: Partial<Range> & { contactId?: string; project?: 'all' }, enabled = true) =>
  useQuery({ queryKey: ['appointments', 'list', q], queryFn: () => api.get<AppointmentView[]>(`/appointments${qs(q)}`), placeholderData: prev => prev, enabled })
export const useGoogleEvents = (q: Range, enabled = true) =>
  useQuery({ queryKey: ['appointments', 'google', q], queryFn: () => api.get<GoogleEventView[]>(`/appointments/google${qs(q)}`), placeholderData: prev => prev, enabled })
/** Not kept once it is closed: a form that opened with an older copy would save the old notes and times again. */
export const useAppointment = (id: string | null | undefined) =>
  useQuery({ queryKey: ['appointments', 'one', id], queryFn: () => api.get<AppointmentView>(`/appointments/${id}`), enabled: !!id, gcTime: 0 })
export const useBookingRules = () => useQuery({ queryKey: ['calendars', 'rules'], queryFn: () => api.get<Pick<BookingRules, 'daysOff' | 'dailyLimits' | 'listPage'> & { /** When each of the team works. Left out while you work alone. */ people?: Record<string, WorkHours> }>('/calendars/rules') })

/** "2:00 to 2:45 PM", or "11:30 AM to 12:15 PM" */
export const timeRange = (start: number, end: number) => `${format(start, format(start, 'a') === format(end, 'a') ? 'h:mm' : 'h:mm a')} to ${timeLabel(end)}`
export const longDay = (ms: number) => format(ms, 'EEE, MMM d')

type Patch = Partial<Pick<AppointmentView, 'startAt' | 'endAt' | 'status' | 'notes' | 'assignedId' | 'withIds'>>
type Others = { appointments?: AppointmentView[]; google?: GoogleEventView[] }
const DONE: Record<AppointmentView['status'], string> = { confirmed: 'Marked as confirmed', unconfirmed: 'Marked as not confirmed', showed: 'Marked as showed', no_show: 'Marked as no-show', cancelled: 'Appointment cancelled', invalid: 'Marked as invalid' }

/** Changes to an appointment that show at once, roll back if the server says no, and can be undone. */
export function useAppointmentActions() {
  const qc = useQueryClient(), confirm = useConfirm(), invitations = useNeed('invitations'), { me, callIt, by } = usePeople()
  /** Asks first when there is somebody to tell. `tell` sends it, `untold` says that nothing here can. Null: leave everything as it was. */
  async function ask(a: AppointmentView, what: Parameters<typeof newsOf>[1], words: { title: string; action: string; keep: string; description?: string; destructive?: boolean }, always = false): Promise<{ tell?: () => Promise<void>; untold?: string } | null> {
    const news = a.contactId ? await newsOf(a.id, what) : null
    if (!news) return always && !await confirm(words) ? null : a.contactId && invitations.missing && a.startAt > Date.now() ? { untold: a.contactName ? `${a.contactName} was not told` : 'Nobody was told' } : {}
    let tell = startTell(news)
    if (!await confirm({ ...words, body: createElement(TellBox, { news, name: firstName(a), value: tell, onChange: t => { tell = t } }) })) return null
    return tell.on && tell.body.trim() ? { tell: () => sendNews(a, news, tell) } : {}
  }
  async function change(id: string, patch: Patch | null) {
    await qc.cancelQueries({ queryKey: ['appointments'] })
    const before = qc.getQueriesData<unknown>({ queryKey: ['appointments'] })
    qc.setQueriesData<unknown>({ queryKey: ['appointments'] }, (old: unknown) => {
      const apply = (row: any) => (row?.id === id ? { ...row, ...patch } : row)
      if (Array.isArray(old)) return patch ? old.map(apply) : old.filter(row => row?.id !== id)
      return apply(old)
    })
    try {
      await (patch ? api.patch(`/appointments/${id}`, patch) : api.del(`/appointments/${id}`))
      return true
    } catch (err) {
      // Given to somebody else, and you do not see it any more. It is done.
      if (err instanceof ApiError && err.code === 'gone') { showError(err); return true }
      for (const [key, data] of before) qc.setQueryData(key, data)
      showError(err)
      return false
    }
  }
  const undo = (id: string, patch: Patch) => ({ label: 'Undo', onClick: () => void change(id, patch) })
  return {
    async setStatus(a: AppointmentView, status: AppointmentView['status']) {
      if (status === a.status) return
      const go = status === 'cancelled' ? await ask(a, { cancelled: true }, { title: `Cancel ${a.title}?`, action: 'Cancel the appointment', keep: 'Keep it' }) : {}
      if (!go || !await change(a.id, { status })) return
      if (go.tell) await go.tell()
      else toast(DONE[status], { description: go.untold ?? a.contactName ?? a.title, action: undo(a.id, { status: a.status }) })
    },
    /** False when it stays where it was. */
    async move(a: AppointmentView, startAt: number, endAt: number, others: Others = {}) {
      const [clash] = findConflicts({ id: a.id, startAt, endAt, who: me && peopleIn(a) }, others.appointments, others.google)
      const go = startAt === a.startAt ? {} : await ask(a, { startAt }, { title: `Move ${a.title} to ${dateTime(startAt).replace(/^To/, 'to')}?`, action: 'Move it', keep: 'Put it back', ...(clash && { description: `It overlaps with ${clash.title}.` }) })
      if (!go || !await change(a.id, { startAt, endAt })) return false
      if (go.tell) await go.tell()
      else toast(startAt === a.startAt ? `Now ${timeRange(startAt, endAt)}` : `Moved to ${dateTime(startAt)}`, { description: [clash && `Overlaps with ${clash.title}`, go.untold].filter(Boolean).join('. ') || undefined, action: undo(a.id, { startAt: a.startAt, endAt: a.endAt }) })
      return true
    },
    /** Gives it to a teammate, `at` another time if there is one. Google hears of it a few seconds later, so until then nobody else does and Undo takes all of it back. */
    async give(a: AppointmentView, to: Pick<AppointmentView, 'assignedId' | 'withIds'>, others: Others = {}, at: Pick<AppointmentView, 'startAt' | 'endAt'> = a) {
      const moved = at.startAt !== a.startAt, [clash] = findConflicts({ id: a.id, startAt: at.startAt, endAt: at.endAt, who: peopleIn(to).filter(id => moved || !peopleIn(a).includes(id)) }, others.appointments, others.google)
      const go = moved ? await ask(a, { startAt: at.startAt }, { title: `Move ${a.title} to ${dateTime(at.startAt).replace(/^To/, 'to')}?`, action: 'Move it', keep: 'Put it back' }) : {}
      const time = { startAt: at.startAt, endAt: at.endAt }, back = { ...to, startAt: a.startAt, endAt: a.endAt, assignedId: a.assignedId, withIds: a.withIds }
      if (!go || !await change(a.id, { ...to, ...time })) return false
      if (go.tell) await go.tell()
      const name = callIt(to.assignedId), whose = a.contactId ? `${firstName(a)}'s meeting` : a.title, hears = a.googleEventId && a.contactId && at.startAt > Date.now() && (a.source === 'booking' || (a.hasEmail && !invitations.missing))
      toast(to.assignedId === a.assignedId ? 'Saved' : `${whose} is ${name === 'You' ? 'yours' : `${name}'s`} now`, {
        description: [clash && `${name} ${name === 'You' ? 'have' : 'has'} ${clash.title === 'something else' ? clash.title : `"${clash.title}"`} then`, hears && to.assignedId !== a.assignedId && `${firstName(a)} hears of it by email`, by(to.assignedId)?.away && `${name} is away`].filter(Boolean).join('. ') || undefined,
        action: undo(a.id, back),
      })
      return true
    },
    setNotes: (a: AppointmentView, notes: string) => change(a.id, { notes }),
    /** Asks first, always. `then` runs once it is certain. */
    async remove(a: AppointmentView, then?: () => void) {
      const go = await ask(a, { cancelled: true }, { title: `Delete ${a.title}?`, description: 'It disappears from your calendar and the contact\'s history. To keep a record, cancel it instead.', action: 'Delete', keep: 'Keep it', destructive: true }, true)
      if (!go) return
      then?.()
      // It has to be there to say what it was about.
      await go.tell?.()
      await change(a.id, null)
    },
  }
}
