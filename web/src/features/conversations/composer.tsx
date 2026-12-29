import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query'
import { EditorContent, type Editor } from '@tiptap/react'
import { ChevronDown, FileText as FileIcon, Lock, Mail, MessageSquare, Paperclip, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import type { MailboxView } from '@shared/campaigns'
import { MY_ACCOUNT } from '@shared/connections'
import type { ContactView, ConversationView, Dnd, MessageView, Template } from '@shared/types'
import { PRACTICE_LATER, SLEEP } from '@shared/needs'
import type { GoogleStatus } from '@shared/views'
import { DateTimePicker } from '@/components/app/date-time'
import { MergeMenu } from '@/components/app/merge-field'
import { usePeople } from '@/components/app/person'
import { InsertBookingLink } from '@/features/calendar/booking-links'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { SuggestedReply } from '@/features/ai/suggested-reply'
import { WaitingDraft } from '@/features/ai/waiting-draft'
import { FilePicker } from '@/features/files/file-picker'
import { kindOf, PICTURE } from '@/features/files/files'
import { askFor } from '@/features/needs/ask'
import { NeedNote, WaitingNotes } from '@/features/needs/line'
import { needsOfTags, useNeed, useWaiting } from '@/features/needs/use-need'
import { FromMenu, useFromNumber } from '@/features/phone/numbers'
import { CarrierNotice } from '@/features/settings/registration/card'
import { useIsOwner } from '@/features/settings/sections'
import { api, showError } from '@/lib/api'
import { fileSize, phoneText } from '@/lib/format'
import { useOnline } from '@/features/needs/sleep'
import { at } from '@/lib/place'
import { useAccount, useConnections, useMe, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { asHtml, fillMessage, fillTags, fillTemplate, notice, plainText, tagLabel, textParts, useAttach, useMessage, useMyAddress, useSend, useSender, useSpeaker, withoutTags } from './data'
import { getDraft, hasContent, patchDraft, setDraft, useDraft, type Draft, type DraftFile } from './drafts'
import { FormatButtons, insertText, useEmailEditor } from './email-editor'
import { replyDefaults, wentElsewhere } from './email-html'
import { LaterItems, PickTimeDialog } from './later'
import { MailboxMenu } from './mailbox-menu'
import { stillNamed, useMentions } from './mention'
import { NoPracticeReply, PracticeReply } from './practice-reply'
import { ScheduledStrip } from './scheduled'
import { TemplateMenu } from './template-menu'

type Channel = 'sms' | 'email' | 'comment'
const CHANNELS = [{ value: 'sms', label: 'Text', icon: MessageSquare }, { value: 'email', label: 'Email', icon: Mail }, { value: 'comment', label: 'Comment', icon: Lock }] as const

/** Puts the cursor in the message box, waiting up to two seconds for it when that conversation is still opening. */
export function focusComposer(contactId?: string, tries = 120) {
  requestAnimationFrame(() => {
    const at = contactId ? `[data-composer="${contactId}"]` : '[data-composer]'
    const box = [...document.querySelectorAll<HTMLElement>(`${at} textarea, ${at} [contenteditable="true"]`)].find(el => !el.closest('[inert]'))
    if (box) box.focus()
    else if (contactId && tries) focusComposer(contactId, tries - 1)
  })
}

function ChannelSwitch({ value, onChange, disabled }: { value: Channel; onChange: (channel: Channel) => void; disabled: boolean }) {
  return (
    <div role="radiogroup" aria-label="Send as" className="flex gap-0.5">
      {CHANNELS.map(c => (
        <button key={c.value} type="button" role="radio" aria-checked={value === c.value} disabled={disabled && value !== c.value} onClick={() => onChange(c.value)} className={cn('flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40', value === c.value && 'bg-accent font-medium text-foreground')}>
          <c.icon className="size-3.5" />{c.label}
        </button>
      ))}
    </div>
  )
}

function EmailInput({ value, onChange, onKeyDown, onEditor, placeholder }: { value: string; onChange: (html: string) => void; onKeyDown: (e: KeyboardEvent, empty: boolean) => boolean; onEditor: (editor: Editor | null) => void; placeholder: string }) {
  const editor = useEmailEditor({ value, onChange, placeholder, className: 'min-h-20 px-4 group-has-data-suggested/composer:min-h-8', onKeyDown: (e, ed) => onKeyDown(e, ed.state.selection.empty && ed.state.selection.$from.parent.content.size === 0) })
  useEffect(() => { onEditor(editor); return () => onEditor(null) }, [editor, onEditor])
  return <EditorContent editor={editor} className="max-h-[38svh] overflow-y-auto" />
}
function HeadRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex min-h-8 items-center gap-2 px-4 text-[13px]"><span className="w-12 shrink-0 text-muted-foreground">{label}</span>{children}</div>
}
const PLAIN_INPUT = 'h-7 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground'

function Attachment({ file, onRemove }: { file: DraftFile; onRemove: () => void }) {
  return (
    <span className="flex h-8 max-w-56 items-center gap-1.5 rounded-md border bg-background pr-1 pl-1.5 text-xs">
      {kindOf(file) === 'image' ? <img src={at(`/api/files/${file.id}/content`)} alt="" className="size-5 rounded-sm object-cover" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="truncate">{file.name}</span><span className="shrink-0 text-muted-foreground">{fileSize(file.size)}</span>
      <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Remove ${file.name}`} onClick={onRemove}><X /></Button>
    </span>
  )
}

/** Why nothing can be sent on this channel, with the button that fixes it. */
function Blocked({ contact, channel, reason, choices }: { contact: ContactView; channel: 'sms' | 'email'; reason: 'dnd' | 'address' | 'connection' | 'own'; choices: MailboxView[] }) {
  const [value, setValue] = useState('')
  const sms = channel === 'sms'
  const first = contact.firstName || contact.name
  const save = useMutation({ mutationFn: (patch: object) => api.patch(`/contacts/${contact.id}`, patch) })
  const practice = useMutation({ mutationFn: () => api.post('/account/practice', { on: true }) })
  const allow = () => {
    const dnd: Dnd = contact.dnd.all ? { sms: true, email: true, call: true } : { ...contact.dnd }
    save.mutate({ dnd: { ...dnd, all: false, [channel]: false } })
  }
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pt-1 pb-3.5">
      {reason === 'dnd' && <><p className="mr-auto text-muted-foreground">{first} asked not to get {sms ? 'texts' : 'emails'}.</p><Button size="sm" variant="outline" disabled={save.isPending} onClick={allow}>Allow {sms ? 'texts' : 'emails'} again</Button></>}
      {reason === 'address' && (
        <form className="flex w-full flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (value.trim()) save.mutate(sms ? { phone: value } : { email: value }) }}>
          <p className="mr-auto text-muted-foreground">{first} has no {sms ? 'phone number' : 'email address'} yet.</p>
          <Input className="h-8 w-52" type={sms ? 'tel' : 'email'} aria-label={sms ? 'Phone number' : 'Email address'} placeholder={sms ? '(415) 555-0100' : 'name@example.com'} value={value} onChange={e => setValue(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!value.trim() || save.isPending}>Add</Button>
        </form>
      )}
      {reason === 'own' && <OwnMissing sms={sms} choices={choices} onPick={from => patchDraft(contact.id, { from })} />}
      {reason === 'connection' && <NeedNote name={sms ? 'texts' : 'email'} className="w-full bg-transparent p-0"><Button size="sm" variant="ghost" disabled={practice.isPending} onClick={() => practice.mutate()}>Just practice</Button></NeedNote>}
    </div>
  )
}

/** Connected for the team, only nothing of it is theirs. The first thing a new teammate runs into. */
function OwnMissing({ sms, choices, onPick }: { sms: boolean; choices: MailboxView[]; onPick: (id: string) => void }) {
  return sms ? <p className="text-muted-foreground">You have no number to text from yet. Ask an admin for one.</p>
    : <><p className="mr-auto text-muted-foreground">You have no mailbox yet.</p>{choices.length > 0 && <MailboxMenu choices={choices} onChange={onPick} />}<Button asChild size="sm" variant="outline"><Link to={MY_ACCOUNT}>Connect yours</Link></Button></>
}
/** It did not go out yet, and why. What was written is back in the box. */
function Held({ held, contact, onAgain, onLook }: { held: NonNullable<Draft['held']>; contact: ContactView; onAgain: () => void; onLook: () => void }) {
  const me = useMe(), { callIt } = usePeople(), names = held.ids.map(callIt).join(' and '), first = contact.firstName || contact.name
  const letIn = useMutation({ mutationFn: () => api.post(`/contacts/${contact.id}/followers`, { ids: held.ids }), onSuccess: onAgain })
  return (
    <div role="alert" className="mx-3 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-warning/10 px-3 py-2 text-[13px]">
      <p className="min-w-44 flex-1 text-pretty">{held.why === 'answered' ? held.text : `${names} ${held.ids.length > 1 ? 'do' : 'does'} not see ${first}, and will not hear of this.`}</p>
      <div className="flex flex-wrap gap-1.5">
        {held.why === 'answered' ? <><Button type="button" size="xs" variant="outline" onClick={onLook}>Look first</Button><Button type="button" size="xs" variant="ghost" onClick={onAgain}>Send anyway</Button></>
          : <>{me?.rights.give && <Button type="button" size="xs" variant="outline" disabled={letIn.isPending} onClick={() => letIn.mutate()}>Let {names} see {first}</Button>}<Button type="button" size="xs" variant="ghost" disabled={letIn.isPending} onClick={onAgain}>Add it anyway</Button></>}
      </div>
    </div>
  )
}

export function Composer({ contact, conversation, messages }: { contact: ContactView; conversation: ConversationView; messages: MessageView[] }) {
  const online = useOnline()
  const contactId = contact.id
  const draft = useDraft(contactId)
  const { data: account } = useAccount()
  const { data: connections } = useConnections()
  const [enterSends, setEnterSends] = usePref('composer-enter-sends', true)
  const send = useSend(contact)
  const attach = useAttach(contactId)
  const uploading = useIsMutating({ mutationKey: ['attach', contactId] }) > 0
  const [picking, setPicking] = useState(false)
  const [templates, setTemplates] = useState(false)
  const [pickTime, setPickTime] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [copies, setCopies] = useState(false)
  const [noSubject, setNoSubject] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const subjectBox = useRef<HTMLInputElement>(null)
  const newest = messages.at(-1)?.id
  const patch = (p: Partial<Draft>) => { const now = getDraft(contactId), next = { ...now, ...p }; setDraft(contactId, { ...next, since: !hasContent(next) ? undefined : hasContent(now) ? next.since : newest }) }

  const last = conversation.lastChannel
  const channel: Channel = draft.channel ?? (last === 'email' && contact.email ? 'email' : last === 'sms' && contact.phone ? 'sms' : contact.phone || !contact.email ? 'sms' : 'email')
  const isEmail = channel === 'email'
  const editing = draft.editing

  // An email carries on the latest one unless "New email" was chosen or another was picked in the thread.
  // What somebody else wrote in the same thread is theirs to answer, unless it is picked.
  const latest = messages.findLast(m => m.channel === 'email' && m.status !== 'scheduled' && m.contactId === contactId && !wentElsewhere(m, contact))
  const ref = !isEmail || draft.reply === null ? null : draft.reply ?? (latest ? { id: latest.id, mode: 'reply' as const } : null)
  const listed = messages.find(m => m.id === ref?.id)
  const { data: fetched } = useMessage(ref && !listed ? ref.id : undefined)
  const original = ref ? listed ?? fetched ?? null : null
  const forward = ref?.mode === 'forward'
  const myAddress = useMyAddress()
  const real = !editing && !contact.sample, { sender, choices, all: mailboxes, from: mail } = useSender(contactId, draft.from, forward ? null : original?.threadId, isEmail && real && !!connections?.google.connected)
  const texts = useSpeaker({ contactId, channel: 'sms' }, channel === 'sms' && real && !!connections?.phone.connected)
  const { number, choices: numbers } = useFromNumber(contactId, 'sms', draft.fromNumber ?? texts.speaker?.number, channel === 'sms' && real && !!connections?.phone.connected)
  // In a team: whose mailbox or number it is, and whether there is one at all.
  const owner = useIsOwner(), people = usePeople(), { me } = people, from = isEmail ? mail : texts, speaker = channel === 'comment' ? null : from.speaker
  const defaults = original && ref ? replyDefaults(original, ref.mode, contact, myAddress.of(original), myAddress.all) : { to: '', cc: '', subject: '' }
  // Texts carry on with the number used last.
  const lastText = messages.findLast(m => m.channel === 'sms' && m.status !== 'scheduled' && (m.direction === 'in' || m.source === 'me'))
  const lastNumber = lastText?.direction === 'in' ? lastText.fromAddress : lastText?.toAddress
  const phone = lastNumber && contact.additionalPhones.includes(lastNumber) ? lastNumber : contact.phone
  const to = draft.to ?? (defaults.to || (forward ? '' : (isEmail ? contact.email : phone) ?? ''))
  const cc = draft.cc ?? defaults.cc, bcc = draft.bcc ?? '', subject = draft.subject ?? defaults.subject
  const showCopies = copies || !!cc || !!bcc

  const connection = isEmail ? connections?.google : connections?.phone
  const practice = contact.sample || (!connection?.connected && !!account?.practiceMode)
  const loaded = !!connections && !!account
  const reason = channel === 'comment' || editing || !loaded ? null : !forward && (contact.dnd.all || contact.dnd[channel]) ? 'dnd' : !forward && !(isEmail ? contact.email : phone) ? 'address' : !practice && !connection?.connected ? 'connection' : !practice && from.nothing && !draft.from ? 'own' : null
  const badFiles = channel === 'sms' && draft.files.some(f => !PICTURE.test(f.mime))
  const hasBody = isEmail ? !!draft.html || draft.files.length > 0 || forward : !!draft.text.trim() || (channel === 'sms' && draft.files.length > 0)
  const ready = loaded && !reason && (channel === 'comment' || from.known) && hasBody && !uploading && !badFiles && !number?.problem && (!isEmail || !!to.trim())
  const parts = channel === 'sms' ? textParts(draft.text) : 1
  const connect = useNeed(isEmail ? 'email' : 'texts')
  // A subject they wrote is never filled, so nothing in it can be missing.
  const theirs = editing ? editing.subject : original?.subject, waiting = useWaiting(isEmail ? `${draft.html} ${theirs?.includes('{{') ? '' : subject}` : draft.text)

  const { data: google } = useQuery({ queryKey: ['connections', 'google'], queryFn: () => api.get<GoogleStatus>('/google/status'), enabled: isEmail })
  // A mailbox can have a signature of its own.
  const signature = isEmail && (mail.on ? mail.speaker?.signature : sender?.signature ?? (google?.signatureFromCrm ? account?.emailSignature : ''))?.trim()
  // They know another one. Said until you wrote to them from this one.
  const known = speaker?.theirs && !draft.from && !draft.fromNumber && !messages.some(m => m.channel === channel && m.direction === 'out' && m.memberId === me?.id && (isEmail ? (m.mailboxId ?? 'main') === speaker.mailboxId : m.fromAddress === speaker.number)) ? speaker.theirs : null
  const knows = known && (isEmail ? choices.find(m => m.id === known)?.email ?? myAddress.at(known) : phoneText(known)), canUse = !!known && (isEmail ? choices.some(m => m.id === known) : numbers.some(n => n.number === known && !n.problem))
  const mention = useMentions({ box, onPick: (id, text) => { const now = getDraft(contactId); patch({ text, mentions: [...new Set([...now.mentions ?? [], id])] }) } })

  const saveScheduled = useMutation({
    mutationFn: async () => {
      const filled = await fillMessage(contactId, { text: isEmail ? '' : draft.text, html: isEmail ? draft.html : '', subject }, editing!.subject)
      return api.patch(`/messages/${editing!.id}/scheduled`, { ...(isEmail ? { body: plainText(filled.html), html: filled.html + editing!.quote, subject: filled.subject, cc, bcc } : { body: filled.text }), fileIds: draft.files.map(f => f.id), scheduledAt: editing!.at })
    },
    onSuccess: () => { setDraft(contactId, editing!.before); notice('Changes saved') },
  })
  const submit = (scheduledAt?: number, again?: boolean) => {
    if (!ready || saveScheduled.isPending) return
    if (waiting.length) return askFor(waiting[0])
    if (isEmail && !subject.trim() && !noSubject) {
      setNoSubject(true)
      subjectBox.current?.focus()
      return void notice('This email has no subject. Send again to send it as it is.')
    }
    setNoSubject(false)
    if (editing) return saveScheduled.mutate()
    setCopies(false)
    const { held: _, ...own } = draft
    send({ draft: own, channel, to: channel === 'comment' ? undefined : to, cc, bcc, subject, reply: original, mode: ref?.mode, scheduledAt, from: (choices.length || mail.on) && sender ? { id: sender.id, email: sender.email } : undefined, fromNumber: numbers.length ? number?.number : undefined, again, ...(me && (channel === 'comment' ? { mentionIds: stillNamed(draft.mentions, draft.text, people) } : { seenId: (draft.held ? undefined : draft.since) ?? newest ?? null })) })
  }

  const switchTo = (next: Channel) => {
    const text = draft.text || (next !== 'email' && isEmail ? plainText(draft.html) : '')
    patch({ channel: next, ...(next === 'email' && !draft.html && draft.text ? { html: asHtml(draft.text), text: '' } : next !== 'email' && !draft.text && draft.html ? { text, html: '' } : {}), ...(next !== 'email' ? { to: undefined } : {}) })
    focusComposer()
  }
  const insert = (text: string) => {
    if (isEmail) return void (editor && insertText(editor, text))
    // Read again, because typing went on while the tag was filled in.
    const now = getDraft(contactId).text, el = box.current, at = el?.selectionStart ?? now.length, end = el?.selectionEnd ?? at
    patch({ text: now.slice(0, at) + text + now.slice(end) })
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + text.length, at + text.length) })
  }
  const insertTag = (tag: string) => void fillTags(contactId, [tag]).then(({ texts: [value], missing }) => {
    const [need] = needsOfTags(missing)
    if (value) insert(value)
    else if (need) askFor(need)
    else notice(missing[0] === 'appointment.manage_link' ? `${contact.name} has no appointment coming up that they can move or cancel` : `${contact.name} has nothing saved for that yet`)
  }, showError)
  const useTemplate = async (t: Template) => {
    try {
      const [body, title] = await Promise.all([fillTemplate(contactId, [t.body], isEmail), fillTemplate(contactId, [t.subject ?? ''])])
      if (!isEmail) insert(body.texts[0])
      else if (!draft.html) patch({ html: body.texts[0] })
      else editor?.chain().focus().insertContent(body.texts[0]).run()
      if (isEmail && title.texts[0] && !original && !subject) patch({ subject: title.texts[0] })
      const missing = [...new Set([...body.missing, ...title.missing])].map(tagLabel)
      if (missing.length) notice(`Left blank, because nothing is saved: ${missing.join(', ')}`)
    } catch (err) { showError(err) }
  }
  const onKey = (e: KeyboardEvent | React.KeyboardEvent, atEmptyLine: boolean) => {
    if (e.key === 'Escape') { (document.activeElement as HTMLElement | null)?.blur(); return true }
    if (e.key === '/' && atEmptyLine && channel !== 'comment') { e.preventDefault(); setTemplates(true); return true }
    if (e.key !== 'Enter' || ('nativeEvent' in e ? e.nativeEvent : e).isComposing) return false
    if (e.metaKey || e.ctrlKey || (!isEmail && enterSends && !e.shiftKey && !e.altKey)) { e.preventDefault(); submit(); return true }
    return false
  }
  const removeFile = (file: DraftFile) => {
    patch({ files: draft.files.filter(f => f.id !== file.id) })
    if (file.loose) void api.del(`/files/${file.id}`).catch(() => {})
  }

  return (
    <div data-composer={contactId} className="group/composer shrink-0">
      <ScheduledStrip contactId={contactId} editingId={editing?.id} />
      <WaitingDraft contactId={contactId} className="border-t px-3 py-2 md:px-4" />
      {channel !== 'comment' && !reason && !editing && <SuggestedReply contactId={contactId} channel={channel} onUse={d => { const body = withoutTags(d.body); patch(isEmail ? { html: asHtml(body.replace(/\n{2,}/g, '\n')), ...(d.subject && !original ? { subject: withoutTags(d.subject) } : {}) } : { text: body }); focusComposer() }} />}
      <div className="px-3 pt-2 pb-3 md:px-4">
        <div className={cn('relative rounded-xl border shadow-xs transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20', channel === 'comment' ? 'border-warning/40 bg-warning/8' : 'bg-card')}>
          {channel === 'comment' && mention.menu}
          <div className="@container flex items-center justify-between gap-2 px-2 pt-2 pb-1">
            <ChannelSwitch value={channel} onChange={switchTo} disabled={!!editing} />
            {channel === 'comment' && <span className="truncate pr-2 text-xs text-muted-foreground">{me ? <><span className="@md:hidden">Team only</span><span className="hidden @md:inline">Only your team sees this</span></> : 'Only you see this'}</span>}
            {channel === 'sms' && !reason && <span className="flex min-w-0 items-center justify-end">{numbers.length > 1 && <FromMenu prefix="From" number={number} choices={numbers} onChange={fromNumber => patch({ fromNumber })} onClosed={() => focusComposer(contactId)} />}{contact.additionalPhones.length > 0
              ? <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="xs" className="font-normal text-muted-foreground tabular-nums">To {phoneText(to)}<ChevronDown /></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{[contact.phone, ...contact.additionalPhones].filter(p => p != null).map(p => <DropdownMenuItem key={p} onSelect={() => patch({ to: p })}>{phoneText(p)}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>
              : <span className={cn('hidden shrink-0 pr-2 text-xs text-muted-foreground tabular-nums', numbers.length > 1 ? '@lg:block' : '@sm:block')}>To {phoneText(to)}</span>}</span>}
            {isEmail && !reason && sender && choices.length > 1 && <MailboxMenu value={sender} choices={choices} onChange={id => patch({ from: id })} />}
          </div>
          {editing && (
            <div className="flex flex-wrap items-center gap-2 border-b px-4 pb-2 text-[13px]">
              <span className="text-muted-foreground">Goes out</span>
              <DateTimePicker value={editing.at} clearable={false} onChange={at => at && patch({ editing: { ...editing, at } })} className="h-8 w-48" />
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => setDraft(contactId, editing.before)}>Discard</Button>
            </div>
          )}
          {reason ? <Blocked contact={contact} channel={channel as 'sms' | 'email'} reason={reason} choices={mailboxes} /> : (
            <>
              {isEmail && (
                // A suggested reply needs the room on a phone. These come back once it is used or put away.
                <div className="border-b pb-1 max-sm:group-has-data-suggested/composer:hidden">
                  <HeadRow label="To">
                    {forward ? <input className={PLAIN_INPUT} autoFocus aria-label="To" type="text" placeholder="name@example.com" value={to} onChange={e => patch({ to: e.target.value })} />
                      : contact.additionalEmails.length && !editing ? <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left"><span className="truncate">{to}</span><ChevronDown className="size-3 text-muted-foreground" /></button></DropdownMenuTrigger><DropdownMenuContent align="start">{[contact.email, ...contact.additionalEmails].filter(a => a != null).map(a => <DropdownMenuItem key={a} onSelect={() => patch({ to: a })}>{a}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>
                        : <span className="min-w-0 flex-1 truncate">{to}</span>}
                    {!showCopies && <Button type="button" variant="ghost" size="xs" className="font-normal text-muted-foreground" onClick={() => setCopies(true)}>Cc, Bcc</Button>}
                    {original && !editing && <Button type="button" variant="ghost" size="xs" className="font-normal text-muted-foreground" title="Start a new email instead of adding to this one" onClick={() => { patch({ reply: null, subject: undefined, to: undefined, cc: undefined }); requestAnimationFrame(() => subjectBox.current?.focus()) }}>New email</Button>}
                  </HeadRow>
                  {showCopies && <HeadRow label="Cc"><input className={PLAIN_INPUT} aria-label="Cc" placeholder="Separate with commas" value={cc} onChange={e => patch({ cc: e.target.value })} /></HeadRow>}
                  {showCopies && <HeadRow label="Bcc"><input className={PLAIN_INPUT} aria-label="Bcc" placeholder="Hidden from everyone else" value={bcc} onChange={e => patch({ bcc: e.target.value })} /></HeadRow>}
                  <HeadRow label="Subject"><input ref={subjectBox} className={PLAIN_INPUT} aria-label="Subject" placeholder="What is it about?" value={subject} onChange={e => patch({ subject: e.target.value })} /></HeadRow>
                </div>
              )}
              {isEmail
                ? <EmailInput key={contactId} value={draft.html} placeholder={forward ? 'Add a note' : `Write to ${original?.writer?.name ?? (contact.firstName || contact.name)}`} onEditor={setEditor} onChange={html => patch({ html, channel })} onKeyDown={onKey} />
                : <TextareaAutosize ref={box} minRows={2} maxRows={12} aria-label={channel === 'comment' ? 'Private comment' : 'Text message'} placeholder={channel === 'comment' ? `Write a private comment about ${contact.firstName || contact.name}${me ? '. @ names a teammate' : ''}` : `Text ${contact.firstName || contact.name}`} value={draft.text} onChange={e => { patch({ text: e.target.value, channel }); if (channel === 'comment') mention.look() }} onSelect={() => { if (channel === 'comment') mention.look() }} onBlur={mention.close} onKeyDown={e => (channel === 'comment' && mention.onKeyDown(e)) || onKey(e, (draft.text.slice(0, e.currentTarget.selectionStart).split('\n').at(-1) ?? '') === '' && e.currentTarget.selectionStart === e.currentTarget.selectionEnd)} onPaste={e => { if (channel === 'sms' && e.clipboardData.files.length) { e.preventDefault(); attach.mutate([...e.clipboardData.files]) } }} className="block w-full resize-none bg-transparent px-4 py-1.5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground" />}
              {(knows || speaker?.note) && <p className="px-4 pb-1.5 text-xs text-pretty text-muted-foreground">{knows ? <>{contact.firstName || contact.name} {isEmail || messages.some(m => m.channel === channel && m.direction === 'in') ? 'wrote to' : 'heard from'} {knows}. {canUse && <button type="button" className="rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => patch(isEmail ? { from: known! } : { fromNumber: known! })}>Answer from that one</button>}</> : speaker!.note}</p>}
              {isEmail && (original || signature || editing?.quote) && (
                <p className="truncate px-4 pb-1.5 text-xs text-muted-foreground" title={signature ? plainText(signature) : undefined}>{[(original || editing?.quote) && (forward ? 'The original email goes below' : 'The earlier email goes below'), signature && 'your signature is added'].filter(Boolean).join(', ').replace(/^y/, 'Y')}</p>
              )}
              {draft.held && <Held held={draft.held} contact={contact} onAgain={() => submit(draft.held!.at, true)} onLook={() => { patch({ held: undefined, since: newest }); focusComposer(contactId) }} />}
              <WaitingNotes names={waiting} className="mx-3 mb-2" />
              {channel !== 'comment' && (draft.files.length > 0 || uploading) && <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">{draft.files.map(f => <Attachment key={f.id} file={f} onRemove={() => removeFile(f)} />)}{uploading && <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner className="size-3.5" />Adding file</span>}</div>}
              {number?.problem && <p role="alert" className="px-4 pb-2 text-xs text-pretty text-destructive">{number.problem}. {numbers.some(n => !n.problem) ? 'Choose another one to send from.' : !owner ? 'Ask an admin for another one.' : <Link to="/settings/phone" className="underline underline-offset-2">Get another one</Link>}</p>}
              {badFiles && <div className="flex flex-wrap items-center gap-2 px-4 pb-2 text-xs text-destructive">Texts can only carry JPG, PNG or GIF pictures.{contact.email && <Button type="button" variant="outline" size="xs" className="text-foreground" onClick={() => switchTo('email')}>Send as an email</Button>}</div>}
              <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1.5 px-2 pb-2">
                {channel !== 'comment' && (
                  <>
                    <Button type="button" variant="ghost" size="icon-xs" aria-label="Attach a file" title="Attach a file" className="text-muted-foreground" onClick={() => setPicking(true)}><Paperclip className="size-3.5" /></Button>
                    <TemplateMenu channel={channel} open={templates} onOpenChange={setTemplates} onPick={t => void useTemplate(t)} onClosed={() => focusComposer()} />
                    <MergeMenu onInsert={insertTag} />
                    <InsertBookingLink contactId={contactId} onInsert={(url, short) => (isEmail ? void editor?.chain().focus().insertContent([{ type: 'text', text: short, marks: [{ type: 'link', attrs: { href: url } }] }, { type: 'text', text: ' ' }]).run() : insert(url))} />
                  </>
                )}
                {isEmail && editor && <><Separator orientation="vertical" className="mx-1 h-4!" /><FormatButtons editor={editor} /></>}
                <div className="ml-auto flex items-center gap-2">
                  {parts > 1 && <span className="text-xs text-muted-foreground tabular-nums" title="Long texts are split up, and carriers charge for each part">Sends as {parts} texts</span>}
                  <ButtonGroup>
                    <Button type="button" size="sm" disabled={!ready || saveScheduled.isPending} onClick={() => submit()}>{editing ? 'Save changes' : channel === 'comment' ? 'Add comment' : 'Send'}</Button>
                    {!editing && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button type="button" size="sm" className={cn('border-l! border-l-primary-foreground/20! px-1.5', !ready && 'opacity-50')} aria-label="Send later and options"><ChevronDown /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end" side="top" className="w-60">
                          {channel !== 'comment' && <><DropdownMenuLabel>Send later</DropdownMenuLabel><fieldset disabled={!ready} className={cn(!ready && 'pointer-events-none opacity-50')}><LaterItems onPick={submit} onCustom={() => setPickTime(true)} /></fieldset><DropdownMenuSeparator /></>}
                          <DropdownMenuCheckboxItem checked={enterSends} onCheckedChange={setEnterSends}>Enter sends texts</DropdownMenuCheckboxItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </ButtonGroup>
                </div>
              </div>
            </>
          )}
        </div>
        {channel === 'sms' && !reason && !practice && number && !number.problem && to && <CarrierNotice from={number.number} to={to} />}
        {channel !== 'comment' && !reason && loaded && !practice && account?.practiceMode && connection?.connected && <NoPracticeReply channel={channel} name={contact.firstName || contact.name} samples={account.sampleLoaded} />}
        {channel === 'sms' && !reason && contact.custom.text_consent === 'none' && <p className="px-1 pt-1.5 text-xs text-muted-foreground">{contact.firstName || contact.name} did not agree to automated texts. A text you write yourself still goes out.</p>}
        {channel !== 'comment' && !reason && loaded && practice && <div className="flex flex-wrap gap-x-3 px-1 pt-1.5 text-xs text-muted-foreground"><p>{contact.sample ? `${contact.firstName} is a sample person, so nothing really goes out.` : <>Practice mode: nothing really goes out. <button type="button" className="rounded-sm text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={connect.ask}>{connect.action}</button></>}</p><PracticeReply contactId={contactId} channel={isEmail ? 'email' : 'sms'} name={contact.firstName || contact.name} /></div>}
      </div>
      <FilePicker open={picking} onOpenChange={setPicking} onPick={files => { patch({ files: [...draft.files, ...files.filter(f => !draft.files.some(d => d.id === f.id))] }); focusComposer() }} />
      <PickTimeDialog open={pickTime} onOpenChange={setPickTime} onPick={submit} title="Send later" description={practice ? PRACTICE_LATER : online ? SLEEP.online : SLEEP.message} action="Send" />
    </div>
  )
}
