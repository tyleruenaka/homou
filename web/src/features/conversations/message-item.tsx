import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, ChevronDown, Download, Ellipsis, FileText, Forward, Globe, Lock, Mail, MailOpen, MessageSquare, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Pencil, Reply, ReplyAll, Send, Sparkles, Trash2, Voicemail, Zap, type LucideIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import { MY_ACCOUNT } from '@shared/connections'
import { FIRST_ID } from '@shared/team'
import type { Call, ContactView, FileRow, MessageView } from '@shared/types'
import { isConfirmation } from '@shared/widget'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { AgentMark } from '@/features/ai/agent-face'
import { useGo, useNeed } from '@/features/needs/use-need'
import { kindOf } from '@/features/files/files'
import { placeOf } from '@/features/mailboxes/data'
import { useWhichNumber } from '@/features/phone/numbers'
import { usePhone } from '@/features/phone/phone-provider'
import { OnItsWay, PlayBar, PlayButton, useOnItsWay, useSound, WrittenCall } from '@/features/phone/recording'
import { ResultMenu } from '@/features/phone/results'
import { MayLink, useMay, useMine } from '@/features/records/assign'
import { api } from '@/lib/api'
import { dateTime, duration, fileSize, phoneText, timeLabel } from '@/lib/format'
import { at } from '@/lib/place'
import { useMailboxes, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { focusComposer } from './composer'
import { canUndo, comments, undoSend, useMyAddress } from './data'
import { getDraft, patchDraft, type ReplyRef } from './drafts'
import { EmailBody, Linkify } from './email-body'
import { hasOthers, splitText, wentElsewhere } from './email-html'
import { stillNamed, useMentions } from './mention'

const SOURCE = { workflow: 'Sent by an automation', agent: 'Sent by an AI agent' } as Partial<Record<MessageView['source'], string>>

/** Which teammate wrote it, or took the call. Null while you work alone, and for what nobody wrote by hand. */
function useWriter() { const { team, callIt } = usePeople(); return (m: MessageView) => (!team.length ? null : m.channel === 'call' ? callIt(m.memberId) || null : m.direction === 'out' && (m.source === 'me' || (m.source === 'sync' && m.memberId)) ? callIt(m.memberId ?? FIRST_ID) || null : null) }
/** How far a sent message got, in a word. */
function Delivery({ message: m }: { message: MessageView }) {
  const qc = useQueryClient(), writer = useWriter()(m)
  if (m.direction === 'in') return m.simulated ? <span>Practice</span> : null
  if (m.channel === 'comment' || m.channel === 'call' || m.status === 'failed') return null
  if (canUndo(m)) return <><span>Sending</span>{(!writer || writer === 'You') && <button type="button" className="font-medium text-brand hover:underline" onClick={() => void undoSend(qc, m)}>Undo</button>}</>
  if (m.status === 'sending' || m.status === 'queued') return <span>Sending</span>
  return <span>{m.simulated ? 'Practice, not sent' : m.status === 'delivered' ? 'Delivered' : 'Sent'}</span>
}
function Failure({ message: m }: { message: MessageView }) {
  const retry = useMutation({ mutationFn: () => api.post(`/messages/${m.id}/retry`) }), go = useGo(), me = useMe(), { data: boxes } = useMailboxes(m.status === 'failed'), box = boxes?.find(b => b.id === (m.mailboxId ?? 'main'))
  const text = m.error ?? 'Something went wrong', need = useNeed(/registr|registered/i.test(text) ? 'texts_to_us' : m.channel === 'sms' ? 'texts' : 'email')
  if (m.status !== 'failed') return null
  return (
    <div role="alert" className="flex max-w-md items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px]">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1"><p><span className="font-medium">Not sent.</span> {text}</p>{/settings|sign in|registr|registered|\b(re)?connect\b/i.test(text) && <button type="button" className="rounded-sm text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => (need.missing ? need.ask() : go(need.key, m.channel === 'email' && /sign in/i.test(text) ? (me && box ? placeOf(me, box) : MY_ACCOUNT) : undefined))}>{need.missing ? need.action : `Open ${need.name}`}</button>}</div>
      <Button variant="outline" size="xs" disabled={retry.isPending} onClick={() => retry.mutate()}>{retry.isPending && <Spinner className="size-3" />}Retry</Button>
    </div>
  )
}
/** Channel, time and what happened to it, under the last message of a group. */
function Meta({ message: m, icon: Icon, label, address }: { message: MessageView; icon: LucideIcon; label: string; address?: string }) {
  const writer = useWriter()(m), { callIt } = usePeople(), as = m.sentBy && m.memberId ? callIt(m.memberId) : ''
  return (
    <div className={cn("flex flex-wrap items-center gap-x-1.5 px-1 text-xs text-muted-foreground tabular-nums [&>*+*]:before:mr-1.5 [&>*+*]:before:content-['·']", m.direction === 'out' && 'justify-end')}>
      {writer && <span>{writer}</span>}
      <span className="flex items-center gap-1"><Icon className={cn('size-3', m.openedAt && 'text-brand')} />{label}</span>
      {address && <span>{address}</span>}
      <time dateTime={new Date(m.createdAt).toISOString()} title={dateTime(m.createdAt)}>{timeLabel(m.createdAt)}</time>
      <Delivery message={m} />
      {m.status !== 'failed' && m.error && <span>{m.error}</span>}
      {m.sentBy ? <span className="flex max-w-56 min-w-0 items-center" title={`Sent by ${m.sentBy.name}`}>{m.source === 'workflow' ? <Zap className="mr-1 size-3 shrink-0" /> : m.source === 'campaign' ? <Send className="mr-1 size-3 shrink-0" /> : <AgentMark id={m.sentBy.link?.match(/^\/agents\/([^?]+)/)?.[1]} className="mr-1" />}{m.sentBy.link ? <MayLink right="automations" to={m.sentBy.link} className="truncate underline-offset-2 hover:text-foreground hover:underline"><span className="sr-only">Sent by </span>{m.sentBy.name}</MayLink> : m.sentBy.name}{as && <span className="shrink-0">, as {as === 'You' ? 'you' : as}</span>}</span> : isConfirmation(m.id) ? <span>Confirms that they agreed to texts</span> : SOURCE[m.source] && <span>{SOURCE[m.source]}</span>}
    </div>
  )
}

function Files({ files }: { files: FileRow[] }) {
  // Pictures the browser cannot draw, such as HEIC from an iPhone, are files to download.
  const [broken, setBroken] = useState<string[]>([])
  if (!files.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {files.map(f => kindOf(f) === 'image' && !broken.includes(f.id)
        ? <a key={f.id} href={at(`/api/files/${f.id}/content`)} target="_blank" rel="noopener" title={f.name}><img src={at(`/api/files/${f.id}/content`)} alt={f.name} className="max-h-60 max-w-full rounded-lg border object-contain" onError={() => setBroken(b => [...b, f.id])} /></a>
        : <a key={f.id} href={at(`/api/files/${f.id}/content?download=1`)} className="flex max-w-64 items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-[13px] hover:bg-accent"><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0"><span className="block truncate">{f.name}</span><span className="block text-xs text-muted-foreground">{fileSize(f.size)}</span></span><Download className="size-3.5 shrink-0 text-muted-foreground" /></a>)}
    </div>
  )
}

type Props = { message: MessageView; contact: ContactView; first: boolean; last: boolean }

function EditComment({ message: m, onDone }: { message: MessageView; onDone: () => void }) {
  const box = useRef<HTMLTextAreaElement>(null), people = usePeople(), [text, setText] = useState(m.body), [named, setNamed] = useState(m.mentionIds ?? []), gone = useRef(false)
  const mention = useMentions({ box, onPick: (id, now) => { setText(now); setNamed([...new Set([...named, id])]) } })
  const leave = () => { gone.current = true; onDone() }
  // Refused, such as when it names somebody who does not see this contact, it stays open with what was typed.
  const save = async () => { const body = text.trim(); if (gone.current) return; if (!body || body === m.body || await comments.patch(m.id, { body, mentionIds: stillNamed(named, body, people) }, {})) leave() }
  return (
    <div className="relative w-80 max-w-full">
      {mention.menu}
      <TextareaAutosize ref={box} autoFocus aria-label="Edit comment" value={text} onChange={e => { setText(e.target.value); mention.look() }} onSelect={mention.look} onBlur={() => { mention.close(); void save() }} onFocus={e => e.currentTarget.setSelectionRange(text.length, text.length)}
        onKeyDown={e => { if (mention.onKeyDown(e)) return; if (e.key === 'Escape') { e.stopPropagation(); leave() } if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save() } }}
        className="block w-full resize-none rounded-2xl border border-warning/40 bg-warning/10 px-3.5 py-2 leading-relaxed outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
    </div>
  )
}
function CommentMenu({ message: m, onEdit }: { message: MessageView; onEdit: () => void }) {
  const mine = useMine()(m.memberId), may = useMay()('write'), { me } = usePeople(), own = !me || (m.source === 'me' && (m.memberId ?? FIRST_ID) === me.id)
  if (!mine || !may || m.status === 'sending') return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label="More for this comment" className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"><Ellipsis /></Button></DropdownMenuTrigger>
      {/* Or the menu would give the focus back to its button, and the box would think you are through. */}
      <DropdownMenuContent align="end" onCloseAutoFocus={e => e.preventDefault()}>
        {own && <DropdownMenuItem onSelect={onEdit}><Pencil />Edit</DropdownMenuItem>}
        <DropdownMenuItem variant="destructive" onSelect={() => comments.remove(m.id, 'Comment deleted')}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TextBubble({ message: m, contact, first, last }: Props) {
  const which = useWhichNumber(), [editing, setEditing] = useState(false)
  const out = m.direction === 'out', comment = m.channel === 'comment'
  const other = out ? m.toAddress : m.fromAddress, mine = comment ? undefined : which(out ? m.fromAddress : m.toAddress)
  return (
    <div className={cn('group flex flex-col gap-1', out ? 'items-end' : 'items-start')}>
      <div className={cn('flex max-w-[min(85%,38rem)] items-center gap-2', out && 'flex-row-reverse')}>
        <div className={cn('flex min-w-0 flex-col gap-1', out ? 'items-end' : 'items-start')}>
          <Files files={m.files} />
          {editing ? <EditComment message={m} onDone={() => setEditing(false)} /> : m.body && <div className={cn('rounded-2xl px-3.5 py-2 leading-relaxed wrap-anywhere whitespace-pre-wrap', comment ? 'border border-warning/40 bg-warning/10' : out ? 'bg-brand-soft' : 'bg-muted', out ? cn(!first && 'rounded-tr-md', !last && 'rounded-br-md') : cn(!first && 'rounded-tl-md', !last && 'rounded-bl-md'), m.status === 'sending' && 'opacity-60')}><Linkify text={m.body} /></div>}
        </div>
        {comment && !editing && <CommentMenu message={m} onEdit={() => setEditing(true)} />}
        {!last && <time className="shrink-0 text-xs text-muted-foreground tabular-nums opacity-0 transition-opacity group-hover:opacity-100">{timeLabel(m.createdAt)}{comment && m.error && ` · ${m.error}`}</time>}
      </div>
      <Failure message={m} />
      {last && m.provider === 'widget' ? <Meta message={m} icon={Globe} label={m.subject ?? 'Website chat'} /> : (last || m.status === 'failed') && <Meta message={m} icon={comment ? Lock : MessageSquare} label={comment ? 'Private comment' : 'Text'} address={[!comment && other && other !== contact.phone && `${out ? 'to' : 'from'} ${phoneText(other)}`, mine && `${out ? 'from' : 'to'} ${mine}`].filter(Boolean).join(' ') || undefined} />}
    </div>
  )
}

function EmailCard({ message: m, contact, onToggle }: Props & { onToggle: (opened?: HTMLElement) => void }) {
  const [open, setOpen] = useState(false)
  const my = useMyAddress(), mine = my.of(m), you = useWriter()(m) ?? 'You'
  const out = m.direction === 'out', who = m.writer?.name ?? contact.name, Envelope = m.openedAt ? MailOpen : Mail
  const reply = (mode: ReplyRef['mode']) => { const { files } = getDraft(contact.id); patchDraft(contact.id, { channel: 'email', files: mode === 'forward' ? [...files, ...m.files.filter(f => !files.some(x => x.id === f.id))] : files, reply: { id: m.id, mode }, from: undefined, to: undefined, cc: undefined, bcc: undefined, subject: undefined }); if (mode !== 'forward') focusComposer() }
  const people = [['From', out ? (m.fromAddress?.includes('@') ? m.fromAddress : you) : m.writer && who === m.fromAddress ? who : `${who} <${m.fromAddress ?? contact.email ?? ''}>`], ['To', m.toAddress ?? (out ? contact.email : mine)], ['Cc', m.cc], ['Bcc', m.bcc]].filter(([, v]) => v)
  return (
    <div className={cn('flex flex-col gap-1', out ? 'items-end' : 'items-start')}>
      <article className={cn('w-full overflow-hidden rounded-xl border bg-card', open ? 'max-w-3xl' : 'max-w-[34rem]', m.status === 'sending' && 'opacity-60')}>
        <button type="button" aria-expanded={open} className="block w-full px-4 py-3 text-left outline-none hover:bg-accent/50 focus-visible:bg-accent" onClick={e => { onToggle(open ? undefined : e.currentTarget.parentElement!); setOpen(!open) }}>
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><span className={cn('shrink-0', m.openedAt && 'text-brand')} title={m.openedAt ? `Opened ${dateTime(m.openedAt).replace(/^To/, 'to')}` : undefined}><Envelope className="size-3.5" />{m.openedAt && <span className="sr-only">Opened</span>}</span><span className="truncate">{out ? m.writer ? `${you} to ${who}` : wentElsewhere(m, contact) ? `${you} to ${m.toAddress}` : you : who}</span>{m.files.length > 0 && !open && <span className="shrink-0 text-xs">{m.files.length === 1 ? '1 file' : `${m.files.length} files`}</span>}<ChevronDown className={cn('ml-auto size-3.5 shrink-0 transition-transform', open && 'rotate-180')} /></span>
          <span className="mt-0.5 block font-medium wrap-anywhere">{m.subject || '(no subject)'}</span>
          {!open && <span className="mt-0.5 line-clamp-2 text-muted-foreground wrap-anywhere">{splitText(m.body).own ?? m.body}</span>}
        </button>
        {open && (
          <div className="space-y-3 px-4 pb-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 border-b pb-3 text-xs text-muted-foreground">{people.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="wrap-anywhere">{v}</dd></div>)}<dt>Date</dt><dd>{dateTime(m.createdAt)}</dd></dl>
            <EmailBody html={m.html} text={m.body} title={m.subject ?? 'Email'} />
            <Files files={m.files} />
            <div className="flex flex-wrap gap-1.5 pt-1">
              <Button variant="outline" size="sm" onClick={() => reply('reply')}><Reply />Reply</Button>
              {hasOthers(m, contact, mine, my.all) && <Button variant="outline" size="sm" onClick={() => reply('all')}><ReplyAll />Reply all</Button>}
              <Button variant="outline" size="sm" onClick={() => reply('forward')}><Forward />Forward</Button>
            </div>
          </div>
        )}
      </article>
      <Failure message={m} />
      <Meta message={m} icon={Envelope} label="Email" address={my.several && m.provider === 'gmail' && mine ? `${out ? 'from' : 'to'} ${mine}` : undefined} />
    </div>
  )
}

const CALL: Partial<Record<Call['status'], [string, string]>> = { completed: ['Incoming call', 'Outgoing call'], missed: ['Missed call', 'No answer'], voicemail: ['Voicemail', 'No answer'], ringing: ['Ringing', 'Calling'], in_progress: ['On a call now', 'On a call now'], busy: ['Missed call', 'Line was busy'], no_answer: ['Missed call', 'No answer'], failed: ['Call failed', 'Call failed'], canceled: ['Missed call', 'Call cancelled'] }
function CallCard({ message: m, contact, onToggle }: Props & { onToggle: (opened?: HTMLElement) => void }) {
  const { call: dial, over } = usePhone(), which = useWhichNumber(), may = useMay()
  const [open, setOpen] = useState(false)
  const out = m.direction === 'out', going = m.call?.status === 'ringing' || m.call?.status === 'in_progress'
  // It ended right here. Twilio takes a moment to say how, and then its word counts.
  const ended = going ? over[m.call!.providerSid ?? ''] : undefined, call = ended?.answered ? { ...m.call!, status: 'completed' as const, durationSec: ended.sec } : m.call
  const missed = !!call && !out && ['missed', 'busy', 'no_answer', 'canceled'].includes(call.status)
  const sound = useSound(call?.recordingFileId, call?.durationSec ?? 0)
  const Icon = call?.status === 'voicemail' ? Voicemail : missed ? PhoneMissed : out ? PhoneOutgoing : PhoneIncoming
  const number = (out ? call?.toNumber : call?.fromNumber) ?? contact.phone, line = out ? call?.fromNumber : call?.toNumber, mine = which(line), coming = useOnItsWay(call, line)
  return (
    <div className={cn('flex flex-col gap-1', out ? 'items-end' : 'items-start')}>
      <div className="w-full max-w-[26rem] space-y-2.5 rounded-xl border bg-card px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Icon className={cn('size-4 shrink-0 text-muted-foreground', missed && 'text-destructive')} />
          <div className="min-w-0 flex-1"><p className="font-medium">{ended && !ended.answered ? 'Call ended' : call ? CALL[call.status]?.[out ? 1 : 0] : m.body || 'Call'}</p>{call && (!going || ended) && <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground tabular-nums">{m.simulated && m.provider === 'practice' && <span>Practice, nobody was called</span>}{call.durationSec > 0 && <span>{duration(call.durationSec)}</span>}{(call.status === 'completed' || call.outcome || out) && <ResultMenu key={call.outcome} call={call} />}</div>}</div>
          {number && may('calls') && <Button variant="outline" size="sm" onClick={() => dial({ phone: number, contactId: contact.id, name: contact.name })}><Phone />{out ? 'Call again' : 'Call back'}</Button>}
        </div>
        {call?.recordingFileId && <div className="flex items-center gap-1.5"><PlayButton sound={sound} what={call.status === 'voicemail' ? 'voicemail' : 'recording'} className="-ml-2" /><PlayBar sound={sound} /></div>}
        {coming && <OnItsWay />}
        {call?.summary && <p className="flex gap-2 text-[13px]"><Sparkles className="mt-0.5 size-3.5 shrink-0 text-brand" /><span>{call.summary}</span></p>}
        {call?.notes && <p className="text-[13px] whitespace-pre-wrap text-muted-foreground">{call.notes}</p>}
        {call?.transcript && (
          <>
            <button type="button" aria-expanded={open} className="flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground" onClick={() => { onToggle(); setOpen(!open) }}><ChevronDown className={cn('size-3.5 -rotate-90 transition-transform', open && 'rotate-0')} />Transcript</button>
            {open && <WrittenCall call={call} them={contact.name} sound={call.recordingFileId ? sound : undefined} />}
          </>
        )}
        {call?.writing && !call.transcript && <WrittenCall call={call} them={contact.name} />}
      </div>
      <Meta message={m} icon={Phone} label="Call" address={[number && number !== contact.phone && phoneText(number), mine && `${out ? 'from' : 'to'} ${mine}`].filter(Boolean).join(' ') || undefined} />
    </div>
  )
}

/** One thing in the timeline. `onToggle` runs before something opens, so the list can hold its place. */
export function MessageItem(props: Props & { onToggle: (opened?: HTMLElement) => void }) {
  // Written in the chat on the website. How it can be answered does not make it an email.
  if (props.message.channel === 'email' && props.message.provider !== 'widget') return <EmailCard {...props} />
  if (props.message.channel === 'call') return <CallCard {...props} />
  return <TextBubble {...props} />
}
