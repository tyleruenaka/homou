import { useQuery } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'
import { ArrowRight, BellOff, Building2, CalendarDays, CalendarPlus, ChevronDown, CircleCheckBig, CircleDot, CirclePlus, ClipboardList, KanbanSquare, Mail, Merge, MessageSquare, Pencil, Phone, PhoneForwarded, ShieldCheck, StickyNote, Tag, Trophy, Undo2, UserPlus, UserRoundCheck, type LucideIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { companyFields, contactFields, opportunityFields } from '@shared/fields'
import { FIRST_ID } from '@shared/team'
import type { ActivityView } from '@shared/types'
import { isConfirmation } from '@shared/widget'
import { ContactLink } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { PersonAvatar, PersonName, PersonPicker, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentMark } from '@/features/ai/agent-face'
import { useAgents } from '@/features/ai/data'
import { useResultName } from '@/features/phone/results'
import { api, qs } from '@/lib/api'
import { dateTime, dayLabel, duration, phoneText, timeLabel } from '@/lib/format'
import { useFieldSources } from '@/lib/queries'
import { zoneText } from './detail-fields'
import { valueText } from './data'

const ICONS: Record<string, LucideIcon> = {
  contact_created: UserPlus, contact_updated: Pencil, contact_merged: Merge, contact_back: Undo2, assigned: UserRoundCheck, company_created: Building2, company_updated: Pencil, tag_added: Tag, tag_removed: Tag, dnd: BellOff,
  sms_sent: MessageSquare, sms_received: MessageSquare, email_sent: Mail, email_received: Mail, website_message: MessageSquare, form_answer: ClipboardList, text_consent: ShieldCheck, ai_call_consent: ShieldCheck, call: Phone, note_created: StickyNote, handover: PhoneForwarded, task_created: CirclePlus, task_completed: CircleCheckBig,
  opportunity_created: KanbanSquare, opportunity_updated: Pencil, opportunity_deleted: KanbanSquare, stage_changed: ArrowRight, status_changed: Trophy, appointment_booked: CalendarPlus, appointment_moved: CalendarDays, appointment_status: CalendarDays,
}
const WHO: Record<ActivityView['actor'], string | null> = { me: 'You', workflow: 'An automation', agent: 'An AI agent', sync: 'Automatic', contact: null, campaign: 'An automation' }
const STEP = 100

/** What happened, newest first, grouped by day. */
export function ActivityList({ contactId, companyId, opportunityId }: { contactId?: string; companyId?: string; opportunityId?: string }) {
  const [limit, setLimit] = useState(STEP), [by, setBy] = useState<string | null>(null), team = usePeople().team.length > 0
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['activities', { contactId, companyId, opportunityId, limit, by }], queryFn: () => api.get<ActivityView[]>(`/activities${qs({ contactId, companyId, opportunityId, limit, by })}`), placeholderData: prev => prev })
  const whose = team && <PersonPicker value={by} onChange={setBy} nobody="Anybody" past align="end"><Button variant="ghost" size="xs" className="-mr-1 ml-auto flex font-normal text-muted-foreground">{by ? <PersonName id={by} /> : 'By anybody'}<ChevronDown /></Button></PersonPicker>
  if (error) return <EmptyState icon={CircleDot} title="Could not load the activity" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (isPending) return <div className="space-y-4">{Array.from({ length: 5 }, (_, i) => <div key={i} className="flex gap-3"><Skeleton className="size-7 rounded-full" /><Skeleton className="h-4 w-1/2" /></div>)}</div>
  if (!data?.length) return by ? <div>{whose}<EmptyState icon={CircleDot} title="Nothing from them here" /></div> : <EmptyState icon={CircleDot} title="Nothing has happened yet" description="Messages, calls, notes, tasks and changes show up here by themselves." />
  const days = [...Map.groupBy(data, a => startOfDay(a.createdAt).getTime())]
  return (
    <div className="relative space-y-5">
      {whose && <div className="absolute -top-1 right-0 z-10">{whose}</div>}
      {days.map(([day, items]) => (
        <section key={day}>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">{dayLabel(day)}</h3>
          <ol>{items.map(a => <Entry key={a.id} activity={a} showContact={!contactId} inDeal={!!opportunityId} />)}</ol>
        </section>
      ))}
      {data.length === limit && <Button variant="outline" size="sm" onClick={() => setLimit(limit + STEP)}>Show more</Button>}
    </div>
  )
}
function Entry({ activity: a, showContact, inDeal }: { activity: ActivityView; showContact: boolean; inDeal: boolean }) {
  const Icon = ICONS[a.type] ?? CircleDot
  const link = linkOf(a, inDeal), detail = useDetail(a)
  // Someone else started these, whoever wrote them down.
  const theirs = a.type === 'call' && /^(Incoming|Missed|Voicemail)/.test(a.title)
  const agent = useAgents().data?.find(x => x.id === a.meta.agentId), { team, by, callIt } = usePeople()
  // With a team "You" is only you. Lines from before there was one are the first person's.
  const person = !theirs && a.actor === 'me' && team.length ? by(a.memberId ?? FIRST_ID) : undefined, who = theirs ? a.contactName : isConfirmation(String(a.meta.messageId)) ? WHO.sync : agent?.name ?? (person ? callIt(person.id) : WHO[a.actor]) ?? a.contactName
  return (
    <li className="group/entry relative flex gap-3 pb-4 last:pb-0">
      <span className="absolute top-7 bottom-0 left-3.5 w-px bg-border group-last/entry:hidden" />
      <span className="z-10 grid size-7 shrink-0 place-items-center rounded-full border bg-background text-muted-foreground"><Icon className="size-3.5" /></span>
      <div className="min-w-0 flex-1 pt-1">
        <div className="flex items-baseline gap-2">
          <p className="min-w-0 flex-1 break-words">{link ? <Link to={link} className="underline-offset-4 hover:underline">{a.title}</Link> : a.title}</p>
          <time className="shrink-0 text-xs text-muted-foreground tabular-nums" title={dateTime(a.createdAt)}>{timeLabel(a.createdAt)}</time>
        </div>
        {detail && <div className="mt-0.5 text-[13px] text-muted-foreground">{detail}</div>}
        <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">{showContact && a.contactId && <><ContactLink id={a.contactId} name={a.contactName} className="text-foreground" /><span>·</span></>}{agent && !theirs && <AgentMark id={agent.id} />}{person && <PersonAvatar id={person.id} className="size-4" />}{who}</p>
      </div>
    </li>
  )
}
export function linkOf(a: ActivityView, inDeal = false) {
  if (!inDeal && a.opportunityId && /^(opportunity_created|opportunity_updated|stage_changed|status_changed)$/.test(a.type)) return `/opportunities?deal=${a.opportunityId}`
  if (a.type === 'form_answer') return `/forms/${a.meta.formId}?tab=answers&answer=${a.meta.answerId}`
  if (a.type.startsWith('appointment_') && a.meta.appointmentId) return `/calendar?appointment=${a.meta.appointmentId}`
  return null
}
/** What was changed about a record, field by field, the way it reads. */
export function useChanges() {
  const sources = useFieldSources(), fields = useMemo(() => new Map([...contactFields(sources), ...companyFields(sources), ...opportunityFields(sources)].map(f => [f.path, f])), [sources])
  return (a: ActivityView): { label: string; from: string; to: string }[] => {
    const changes = (a.meta as { changes?: Record<string, { from: unknown; to: unknown }> }).changes ?? {}
    // Name parts and the full name change together, so one line covers them.
    const keys = Object.keys(changes).filter(k => k !== 'full_address' && k !== 'phone_raw' && !(k !== 'name' && /^(first|last)_name$/.test(k) && changes.name))
    const of = (k: string) => fields.get(`${a.type.split('_')[0]}.${k}`) ?? fields.get(`contact.${k}`)
    // Whose it is says the line above, so "Company website" is just the website.
    const label = (k: string) => { const l = (of(k)?.label ?? (k === 'description' ? 'About' : k.replaceAll('_', ' '))).replace(/^(company|opportunity) (?=\S)/i, ''); return l[0].toUpperCase() + l.slice(1) }
    const show = (k: string, v: unknown) => { const f = of(k); return k === 'phone' ? phoneText(v as string) : k === 'timezone' && v ? zoneText(v as string) : f?.options?.find(o => o.value === v)?.label ?? valueText(f?.kind ?? 'text', v) }
    return keys.map(k => ({ label: label(k), from: show(k, changes[k].from), to: show(k, changes[k].to) }))
  }
}
export function useDetail(a: ActivityView): ReactNode {
  const changes = useChanges()(a), resultName = useResultName()
  const meta = a.meta as { answers?: { label: string; value: string }[]; preview?: string; durationSec?: number; status?: string; startAt?: number; to?: number; source?: string; pipeline?: string; stage?: string; lostReason?: string; result?: string }
  if (changes.length) return <ul>{changes.slice(0, 6).map(c => <li key={c.label} className="truncate">{c.label}: {c.from && <><span className="line-through opacity-70">{c.from}</span> </>}<span className="text-foreground">{c.to || 'cleared'}</span></li>)}{changes.length > 6 && <li>and {changes.length - 6} more</li>}</ul>
  if (a.type === 'form_answer' && meta.answers) return <dl className="mt-1 space-y-1.5">{meta.result && <div className="text-foreground">{meta.result}</div>}{meta.answers.map((x, i) => <div key={i}><dt>{x.label}</dt><dd className="line-clamp-4 break-words whitespace-pre-line text-foreground">{x.value}</dd></div>)}</dl>
  if (a.type === 'call') return [resultName(meta.result), meta.durationSec && duration(meta.durationSec)].filter(Boolean).join(', ')
  if (a.type === 'appointment_booked' && meta.startAt) return dateTime(meta.startAt)
  if (a.type === 'appointment_moved' && meta.to) return `Now ${dateTime(meta.to)}`
  if (a.type === 'opportunity_created' && meta.stage) return `${meta.pipeline}, ${meta.stage}`
  if (a.type === 'contact_created' && meta.source) return `From ${meta.source}`
  if (meta.lostReason) return meta.lostReason
  return meta.preview ? <span className="line-clamp-2 break-words">{meta.preview}</span> : null
}
