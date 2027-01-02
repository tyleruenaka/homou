import { format } from 'date-fns'
import { useId, type ReactNode } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import type { SuggestedAction } from '@shared/ai'
import type { ContactView, PipelineView } from '@shared/types'
import { DateTimePicker } from '@/components/app/date-time'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { plainText } from '@/features/conversations/data'
import { EmailBody } from '@/features/conversations/email-body'
import { EmailEditor } from '@/features/conversations/email-editor'
import { dateTime, dayLabel, money, phoneText, plural } from '@/lib/format'
import { useAccount, useActiveProject, useCalendars, useContact, useFields, usePipelines, useSegments } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { usePractice } from './data'

export type Args = Record<string, any>
export type ToolCall = { tool: string; args: Args; title: string; toolLabel?: string; contactId?: string | null; /** Who a message goes out from, with a team. */ from?: string | null }

export const messageChannel = (tool: string) => (tool === 'send_sms' ? 'sms' : tool === 'send_email' ? 'email' : null)

// ---- Reading what a tool was given ----

const LABELS: Record<string, string> = { dueAt: 'Due', startAt: 'When', scheduledAt: 'Goes out', snoozedUntil: 'Until', expectedCloseAt: 'Expected close', stageId: 'Stage', pipelineId: 'Pipeline', calendarId: 'Calendar', projectId: 'Project', segmentId: 'Segment', about: 'What it is', companyName: 'Company', address1: 'Street address', body: 'Text', dateOfBirth: 'Birthday', lostReason: 'Reason', aboutBusiness: 'About your business', aiVoice: 'How AI writes', emailSignature: 'Email signature' }
const labelOf = (key: string) => LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ').toLowerCase().replace(/^./, c => c.toUpperCase())
/** Tools say times as local text, such as 2026-03-04T15:30. */
export const toMs = (text: string) => new Date(text.length === 10 ? `${text}T00:00` : text).getTime()
export const sayTime = (text: string) => { const ms = toMs(text); return Number.isNaN(ms) ? text : text.length === 10 ? dayLabel(ms) : dateTime(ms) }
const TIMES = ['dueAt', 'startAt', 'scheduledAt', 'snoozedUntil', 'expectedCloseAt']
const CHOICES: Record<string, string[]> = { priority: ['none', 'low', 'medium', 'high'], 'create_task.type': ['todo', 'call', 'sms', 'email'], 'contact.type': ['lead', 'customer', 'other'], 'update_opportunity.status': ['open', 'won', 'lost', 'abandoned'], 'create_opportunity.status': ['open', 'won', 'lost', 'abandoned'], 'update_appointment.status': ['unconfirmed', 'confirmed', 'showed', 'no_show', 'cancelled'] }
const choicesFor = (tool: string, key: string) => CHOICES[`${tool}.${key}`] ?? CHOICES[key] ?? (key === 'type' && /_contact$/.test(tool) ? CHOICES['contact.type'] : undefined)
const choiceName = (value: string) => ({ todo: 'To-do', sms: 'Text' })[value] ?? value.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
const GROUPS = ['projectId', 'segmentId']
/** Links to other records mean nothing to a person, and the title already names them. */
const hidden = (key: string, value: unknown) => (GROUPS.includes(key) ? value === undefined : value == null || value === '' || (Array.isArray(value) && !value.length) || (/Id$/.test(key) && !['stageId', 'pipelineId', 'calendarId'].includes(key)) || ['html', 'fileIds', 'custom', 'filters', 'dnd'].includes(key))

export const findStage = (pipelines: PipelineView[] | undefined, value: string) => pipelines?.flatMap(p => p.stages).find(s => s.id === value || s.name.toLowerCase() === value.toLowerCase())

function useSay() {
  const { data: pipelines } = usePipelines(), { data: calendars } = useCalendars(), { data: account } = useAccount(), { projects } = useActiveProject(), { data: segments } = useSegments()
  return (tool: string, key: string, value: unknown): string => {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No'
    if (typeof value === 'number') return key === 'value' ? money(value * 100, account?.currency) : value.toLocaleString()
    if (Array.isArray(value)) return value.join(', ')
    if (GROUPS.includes(key)) return value ? (key === 'projectId' ? projects : segments)?.find(x => x.id === value)?.name ?? String(value) : 'None'
    const text = String(value)
    if (TIMES.includes(key)) return sayTime(text)
    if (key === 'stageId') return findStage(pipelines, text)?.name ?? text
    if (key === 'pipelineId') return pipelines?.find(p => p.id === text)?.name ?? text
    if (key === 'calendarId') return calendars?.find(c => c.id === text)?.name ?? 'Calendar'
    if (key === 'phone') return phoneText(text)
    return choicesFor(tool, key) ? choiceName(text) : text
  }
}

/** The tools whose title only makes sense whole. For the others a short name and a list of details reads better. */
const LISTED = ['create_contact', 'update_contact', 'create_company', 'add_note', 'create_task', 'create_opportunity', 'book_appointment', 'set_custom_value', 'notify_owner', 'add_comment']
/** Whether there is more to show than the title. */
export const hasDetails = (tool: string) => !!messageChannel(tool) || LISTED.includes(tool)
export function actionTitle({ tool, title, toolLabel, args }: ToolCall, name?: string | null) {
  const channel = messageChannel(tool)
  if (channel) return `${channel === 'sms' ? 'Text' : 'Email'}${name ? ` to ${name}` : ''}`
  if (tool === 'update_contact' && name) return `Update ${name}`
  return LISTED.includes(tool) && toolLabel && Object.keys(args).length ? toolLabel : title
}

/** Exactly what a tool call will do: the whole message as the person gets it, or every detail that changes. */
export function ActionView({ call, className }: { call: ToolCall; className?: string }) {
  const { tool, args } = call
  const { data: contact } = useContact((args.contactId as string | undefined) ?? call.contactId)
  const channel = messageChannel(tool)
  if (channel) return <MessagePreview channel={channel} args={args} contact={contact} from={call.from} className={className} />
  const before = tool === 'update_contact' ? contact : undefined
  return LISTED.includes(tool) ? <Details tool={tool} args={args} before={before} className={className} /> : <Texts args={args} className={className} />
}
/** Whole texts that will be saved or sent. The title only says that they change. */
const TEXTS = ['subject', 'body', 'text', 'about', 'whoTheyAre', 'whoDoesNotFit', 'notes', 'instructions', 'change', 'aboutBusiness', 'aiVoice', 'emailSignature', 'address']
function Texts({ args, className }: { args: Args; className?: string }) {
  const keys = TEXTS.filter(k => typeof args[k] === 'string' && args[k])
  if (Array.isArray(args.emails)) return <Emails emails={args.emails} className={className} />
  if (!keys.length) return null
  return <div className={cn('max-h-80 space-y-2 overflow-y-auto', className)}>{keys.map(k => <div key={k}>{keys.length > 1 && <p className="text-xs text-muted-foreground">{labelOf(k)}</p>}<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{args[k]}</p></div>)}</div>
}
type WrittenEmail = { waitDays?: number; thread?: 'reply' | 'new'; wordings?: { subject?: string; body: string }[] }
/** Every email of an automation as it will be saved, because the title only says how many there are. */
function Emails({ emails, className }: { emails: WrittenEmail[]; className?: string }) {
  return (
    <ol className={cn('max-h-80 space-y-4 overflow-y-auto', className)}>
      {emails.map((e, i) => (
        <li key={i} className="space-y-2">
          <p className="text-xs text-muted-foreground">Email {i + 1}{i > 0 && !!e.waitDays && `, ${plural(e.waitDays, 'day')} later`}{e.thread === 'reply' && ', same thread'}</p>
          {e.wordings?.map((w, n) => <div key={n} className="[overflow-wrap:anywhere]">{(w.subject || e.wordings!.length > 1) && <p className="font-medium">{[e.wordings!.length > 1 && String.fromCharCode(65 + n), w.subject].filter(Boolean).join('. ')}</p>}<p className="whitespace-pre-wrap">{w.body}</p></div>)}
        </li>
      ))}
    </ol>
  )
}
function MessagePreview({ channel, args, contact, from, className }: { channel: 'sms' | 'email'; args: Args; contact: ContactView | undefined; from?: string | null; className?: string }) {
  const practice = usePractice(contact, channel)
  const to = channel === 'sms' ? phoneText(contact?.phone) : contact?.email
  const facts = [from && `From ${from}`, to && `To ${to}`, args.cc && `Cc ${args.cc}`, args.bcc && `Bcc ${args.bcc}`, args.scheduledAt && `Goes out ${sayTime(args.scheduledAt).replace(/^To/, 'to')}`, args.fileIds?.length > 0 && plural(args.fileIds.length, 'file'), practice && 'Practice, nothing really goes out'].filter(Boolean)
  return (
    <div className={cn('space-y-1.5', className)}>
      {channel === 'sms' ? <p className="w-fit max-w-full rounded-2xl rounded-br-md bg-brand-soft px-3.5 py-2 leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{args.body}</p> : (
        <div className="rounded-lg border bg-background">
          <p className="border-b px-3.5 py-2 font-medium [overflow-wrap:anywhere]">{args.subject}</p>
          <div className="px-3.5 py-3">{args.html ? <EmailBody html={args.html} text={args.body ?? ''} /> : <p className="leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{args.body}</p>}</div>
        </div>
      )}
      {facts.length > 0 && <p className="text-xs text-muted-foreground tabular-nums">{facts.join(' · ')}</p>}
    </div>
  )
}
/** One line per detail. With `before`, what is replaced is shown too. */
export function Details({ tool, args, before, className }: { tool: string; args: Args; before?: ContactView; className?: string }) {
  const say = useSay()
  const { data: fields } = useFields()
  const rows: [string, string, string?][] = [
    ...Object.entries(args).filter(([k, v]) => !hidden(k, v) && !(k === 'name' && args.firstName)).map(([k, v]): [string, string, string?] => { const old = before?.[k as keyof ContactView]; return [labelOf(k), say(tool, k, v), old && typeof old !== 'object' && old !== v ? say(tool, k, old) : undefined] }),
    ...Object.entries((args.custom ?? {}) as Args).map(([k, v]): [string, string, string?] => { const old = before?.custom[k]; return [fields?.find(f => f.key === k)?.name ?? labelOf(k), say(tool, k, v), old ? say(tool, k, old) : undefined] }),
  ]
  if (!rows.length) return null
  return (
    <dl className={cn('grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1', className)}>
      {rows.map(([label, value, old]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{old && <><del className="text-muted-foreground">{old}</del> </>}{value}</dd></div>)}
    </dl>
  )
}

/** A few words for a chip that does this with one click. */
export function shortAction({ tool, args, label }: SuggestedAction, pipelines: PipelineView[] | undefined): string {
  const cut = (s: unknown) => { const t = String(s); return t.length > 40 ? `${t.slice(0, 38).trimEnd()}...` : t }
  switch (tool) {
    case 'create_task': return `Add task: ${cut(args.title).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())}`
    case 'book_appointment': { const ms = toMs(args.startAt); return `Book ${format(ms, ms - Date.now() < 6 * 86_400_000 ? 'EEEE' : "EEE, MMM d 'at'")} ${format(ms, new Date(ms).getMinutes() ? 'h:mm a' : 'h a')}` }
    case 'update_opportunity': return args.status === 'won' ? 'Mark won' : args.status === 'lost' ? 'Mark lost' : args.stageId ? `Move to ${findStage(pipelines, args.stageId)?.name ?? args.stageId}` : args.value !== undefined ? `Set value to ${money(args.value * 100)}` : 'Update the opportunity'
    case 'create_opportunity': return `Add opportunity${args.value ? ` worth ${money(args.value * 100)}` : ''}`
    case 'add_tag': return `Tag "${cut(args.tag)}"`
    case 'remove_tag': return `Remove tag "${cut(args.tag)}"`
    case 'add_note': return 'Save as a note'
    case 'set_do_not_disturb': return args.all ? 'Stop contacting them' : `Stop ${[args.sms && 'texts', args.email && 'emails', args.call && 'calls'].filter(Boolean).join(' and ')}`
    case 'update_contact': { const keys = Object.keys(args).filter(k => k !== 'contactId' && k !== 'custom').concat(Object.keys(args.custom ?? {})); return keys.length === 1 ? `Save ${labelOf(keys[0]).toLowerCase()}: ${cut(args[keys[0]] ?? args.custom?.[keys[0]])}` : `Save ${plural(keys.length, 'detail')}` }
    default: return cut(label)
  }
}

// ---- Changing it before saying yes ----

const editable = (args: Args) => Object.keys(args).filter(k => !hidden(k, args[k]) && !['pipelineId', 'calendarId'].includes(k) && ['string', 'number', 'boolean'].includes(typeof args[k]))
export const canEdit = (call: ToolCall) => !/^(delete|merge|switch)_|^assign$/.test(call.tool) && (!!messageChannel(call.tool) || editable(call.args).length > 0)

/** `from` is what it started as, so a box stays when you empty it. */
export function ActionEditor({ call: { tool, args }, from, onChange }: { call: ToolCall; from: Args; onChange: (args: Args) => void }) {
  const set = (patch: Args) => onChange({ ...args, ...patch })
  if (tool === 'send_email') return (
    <div className="space-y-3">
      <Field label="Subject">{id => <Input id={id} value={args.subject ?? ''} onChange={e => set({ subject: e.target.value })} />}</Field>
      {from.html ? <EmailEditor compact value={args.html} onChange={html => set({ html, ...(args.body ? { body: plainText(html) } : {}) })} /> : <Field label="Email">{id => <Long id={id} value={args.body ?? ''} onChange={body => set({ body })} autoFocus />}</Field>}
      {args.scheduledAt && <Field label="Goes out">{() => <When value={args.scheduledAt} onChange={scheduledAt => set({ scheduledAt })} />}</Field>}
    </div>
  )
  return <div className="space-y-3">{editable(from).map((key, i) => <ArgField key={key} tool={tool} name={key} value={args[key]} autoFocus={!i} onChange={v => set({ [key]: v })} />)}</div>
}
function ArgField({ tool, name, value, autoFocus, onChange }: { tool: string; name: string; value: any; autoFocus: boolean; onChange: (value: unknown) => void }) {
  const { data: pipelines } = usePipelines()
  const options = name === 'stageId' ? pipelines?.find(p => p.stages.some(s => s.id === value || s.name.toLowerCase() === String(value).toLowerCase()))?.stages.map(s => ({ value: s.id, label: s.name })) : choicesFor(tool, name)?.map(v => ({ value: v, label: choiceName(v) }))
  if (typeof value === 'boolean') return <label className="flex items-center gap-3"><Switch checked={value} onCheckedChange={onChange} />{labelOf(name)}</label>
  return (
    <Field label={name === 'body' && tool === 'send_sms' ? 'Text message' : labelOf(name)}>
      {id => TIMES.includes(name) ? <When value={value} onChange={onChange} />
        : options ? <Select value={name === 'stageId' ? findStage(pipelines, value)?.id : value} onValueChange={onChange}><SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger><SelectContent>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent></Select>
        : typeof value === 'number' ? <Input id={id} type="number" min={0} value={value} onChange={e => onChange(e.target.valueAsNumber || 0)} />
        : /^(body|description|notes)$/.test(name) || value.length > 70 ? <Long id={id} value={value} onChange={onChange} autoFocus={autoFocus} />
        : <Input id={id} value={value} autoFocus={autoFocus} onChange={e => onChange(e.target.value)} />}
    </Field>
  )
}
function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return <div className="space-y-1.5"><label htmlFor={id} className="block text-[13px] font-medium">{label}</label>{children(id)}</div>
}
const When = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => <DateTimePicker clearable={false} value={toMs(value)} onChange={ms => ms && onChange(format(ms, "yyyy-MM-dd'T'HH:mm"))} className="max-w-60" />
export const LONG = 'block w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-base leading-relaxed md:text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30'
function Long({ id, value, onChange, autoFocus }: { id: string; value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  return <TextareaAutosize id={id} minRows={3} maxRows={16} value={value} autoFocus={autoFocus} onFocus={e => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)} onChange={e => onChange(e.target.value)} className={LONG} />
}
