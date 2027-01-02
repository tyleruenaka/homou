import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import { addDays, nextMonday, set } from 'date-fns'
import { useMemo } from 'react'
import { toast, type ExternalToast } from 'sonner'
import { accountFields } from '@shared/fields'
import type { SpeakerAnswer } from '@shared/team'
import type { ActivityView, ContactView, ConversationView, FileRow, MessageView } from '@shared/types'
import { PRACTICE_LATER } from '@shared/needs'
import { useSleepNote } from '@/features/needs/sleep'
import { needsOfTags } from '@/features/needs/use-need'
import { optimistic } from '@/features/tasks/optimistic'
import { api, ApiError, besideSend, qs, showError, uploadFile } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { useConnections, useMailboxes, useMe } from '@/lib/queries'
import { getDraft, patchDraft, restoreDraft, setDraft, type Draft, type ReplyRef } from './drafts'
import { quoteOf } from './email-html'

export { useMailboxes }

/** A toast that stays clear of the Send button. */
export const notice = (text: string, options?: ExternalToast) => toast(text, { position: besideSend(), ...options })

/** What the team says among itself can still be put right or taken away, which nothing else in a conversation can. */
export const comments = optimistic<MessageView>('messages')

export const isEmail = (m: MessageView) => m.channel === 'email' && m.provider !== 'widget'
export const threadOf = (m: MessageView) => (isEmail(m) && m.threadId) || m.id

type Pages = InfiniteData<MessageView[], number | undefined>
const threadKey = (contactId: string) => ['messages', 'thread', contactId]
const PAGE = 60

export function useThread(contactId: string) {
  return useInfiniteQuery({
    queryKey: threadKey(contactId),
    queryFn: ({ pageParam }) => api.get<MessageView[]>(`/messages${qs({ contactId, before: pageParam, limit: PAGE })}`),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: page => (page.length < PAGE ? undefined : page[0].createdAt),
    select: data => data.pages.toReversed().flat(),
  })
}
export const useActivities = (contactId: string) => useQuery({ queryKey: ['activities', 'thread', contactId], queryFn: () => api.get<ActivityView[]>(`/activities${qs({ contactId, limit: 300 })}`) })
export const useConversation = (id: string | undefined) => useQuery({ queryKey: ['conversations', 'one', id], queryFn: () => api.get<ConversationView>(`/conversations/${id}`), enabled: !!id })
export const useContactConversation = (contactId: string) => useQuery({ queryKey: ['conversations', 'contact', contactId], queryFn: () => api.get<ConversationView>(`/contacts/${contactId}/conversation`) })
export type ScheduledMessage = MessageView & { contactName: string }
export const useScheduled = (contactId?: string) => useQuery({ queryKey: ['messages', 'scheduled', contactId ?? 'all'], queryFn: () => api.get<ScheduledMessage[]>(`/messages/scheduled${qs({ contactId })}`), select: rows => rows.filter(m => !canUndo(m)) })
export const useMessage = (id: string | undefined) => useQuery({ queryKey: ['messages', 'one', id], queryFn: () => api.get<MessageView>(`/messages/${id}`), enabled: !!id })
/** Your addresses: `of` is the one an email came to or went out from, `all` are those of every mailbox, so "Reply all" does not write to yourself. `several`: worth saying which. */
export function useMyAddress() {
  const { data: connections } = useConnections(), { data: boxes } = useMailboxes(!!connections?.google.connected)
  return {
    of: (m: MessageView | null) => boxes?.find(x => x.id === (m?.mailboxId ?? 'main'))?.email ?? connections?.google.email,
    /** The address of a mailbox, by its id. */
    at: (id: string) => boxes?.find(x => x.id === id)?.email,
    all: useMemo(() => boxes?.flatMap(m => [m.email, ...m.addresses]) ?? [], [boxes]), several: (boxes?.length ?? 0) > 1,
  }
}
/** Who it goes out from, once there is a team: whose mailbox or number, the signature, and which one they wrote to. Undefined while you work alone, and until it is known. */
export function useSpeaker(q: { contactId: string; channel: 'sms' | 'email'; threadId?: string | null; picked?: string }, enabled: boolean) {
  const me = useMe(), { data: connections } = useConnections(), { data: boxes } = useMailboxes(enabled && q.channel === 'email'), on = enabled && !!me && !me.alone
  // Another number or mailbox can change the answer as much as a message does.
  const of = q.channel === 'sms' ? connections?.phone.numbers.map(n => `${n.number}${n.memberId ?? ''}`) : boxes?.map(m => `${m.id}${m.memberId ?? ''}${m.othersSend}${m.connected}`)
  const { data } = useQuery({ queryKey: ['messages', 'speaker', q.contactId, q.channel, q.threadId ?? null, q.picked ?? null, of?.join()], queryFn: () => api.get<SpeakerAnswer>(`/speaker${qs(q)}`), enabled: on, placeholderData: (prev, query) => (query?.queryKey[2] === q.contactId && query.queryKey[3] === q.channel ? prev : undefined) })
  return on ? { on, speaker: data && !('nothing' in data) && !('skip' in data) ? data : null, nothing: data && 'nothing' in data ? data.nothing : null, known: !!data } : { on, speaker: null, nothing: null, known: true }
}
/**
 * The mailbox an email to someone goes out from: the one that was picked, or else the one they wrote to, or that wrote to them last. `choices`
 * is empty while there is only one. In a team: only the ones you may send from, and `from` says more about it.
 */
export function useSender(contactId: string, picked: string | undefined, threadId: string | null | undefined, enabled: boolean) {
  const { data: all } = useMailboxes(enabled), me = useMe(), from = useSpeaker({ contactId, channel: 'email', threadId, picked }, enabled)
  const choices = all?.filter(m => m.connected && (!from.on || !m.memberId || m.memberId === me!.id || m.othersSend || me!.role !== 'member')) ?? [], several = enabled && choices.length > 1
  const { data: usual } = useQuery({ queryKey: ['messages', 'from', contactId, threadId ?? null], queryFn: () => api.get<{ id: string }>(`/mailboxes/from${qs({ contactId, threadId })}`), enabled: several && !from.on, placeholderData: (prev, query) => (query?.queryKey[2] === contactId ? prev : undefined) })
  const sender = from.on ? choices.find(m => m.id === (picked ?? from.speaker?.mailboxId)) : choices.find(m => m.id === picked) ?? (several ? choices.find(m => m.id === usual?.id) : choices[0])
  return { sender, choices: several ? choices : [], /** Also when there is only one. */ all: choices, from }
}
/** Fills the tags you typed. `theirs` is the subject this one carries on. Tags in that came from outside, and filling them would send out what the CRM knows. */
export async function fillMessage(contactId: string, m: { text: string; html: string; subject: string }, theirs: string | null | undefined) {
  const mine = !theirs?.includes('{{')
  if (!/\{\{/.test(m.text + m.html + (mine ? m.subject : ''))) return m
  const { texts: [text, subject] } = await fillTags(contactId, [m.text, mine ? m.subject : ''])
  return { text, html: m.html && (await fillTags(contactId, [m.html], true)).texts[0], subject: mine ? subject : m.subject }
}
/** For words that are finished, or that an AI wrote after reading their messages. A tag in there came from them, so it is shown but never filled. */
export const withoutTags = (text: string) => text.replace(/\{(?=\{)/g, '{ ')
/**
 * Fills a template for the message box. A {{tag}} that waits for something of yours, such as the name of your business, stays in it
 * and is filled when the message goes out, so nothing goes out with a hole in it.
 */
export async function fillTemplate(contactId: string | undefined, texts: string[], html?: boolean) {
  const done = await fillTags(contactId, texts, html), mine = done.missing.filter(path => needsOfTags([path]).length)
  if (!mine.length) return done
  // Broken up, so that it is not filled this time. Nobody else can write this mark, or a name could turn into a tag.
  const mark = `{${crypto.randomUUID()}{`, kept = await fillTags(contactId, texts.map(t => t.replace(/\{\{(?=\s*([\w.-]+))/g, (open, path: string) => (mine.includes(path) ? mark : open))), html)
  return { texts: kept.texts.map(t => t.replaceAll(mark, '{{')), missing: done.missing.filter(path => !mine.includes(path)) }
}
export const fillTags = (contactId: string | undefined, texts: string[], html?: boolean) => api.post<{ texts: string[]; missing: string[] }>('/messages/fill', { contactId, texts, html })

const UNDO_MS = 8000
/** Emails wait a few seconds before they go, as a scheduled message, so Undo still works after leaving the page. One of many has the id they share, and those are stopped together. */
export const canUndo = (m: MessageView) => m.status === 'scheduled' && m.source === 'me' && !m.runId && m.scheduledAt! - m.createdAt < UNDO_MS * 2

function editThread(qc: QueryClient, contactId: string, edit: (newest: MessageView[]) => MessageView[]) {
  qc.setQueryData<Pages>(threadKey(contactId), data => data && { ...data, pages: data.pages.map((page, i) => (i ? page : edit(page))) })
}

export type Outgoing = { draft: Draft; channel: 'sms' | 'email' | 'comment'; to?: string; cc?: string; bcc?: string; subject?: string; reply?: MessageView | null; mode?: ReplyRef['mode']; scheduledAt?: number; /** The mailbox it goes out from, and its address. */ from?: { id: string; email: string }; /** Your phone number a text goes out from. */ fromNumber?: string; mentionIds?: string[]; /** The newest message on screen, once there are others who could have answered. */ seenId?: string | null; /** It was asked about, and goes out all the same. */ again?: boolean }
type Sending = Outgoing & { id: string }

/** Shows the message straight away, sends it, and puts the draft back if the server says no. */
export function useSend(contact: ContactView) {
  const qc = useQueryClient()
  const contactId = contact.id
  const { data: connections } = useConnections(), sleep = useSleepNote(), me = useMe(), by = me && !me.alone ? me.id : null
  const { mutate } = useMutation({
    mutationFn: async (out: Sending) => {
      const isEmail = out.channel === 'email'
      const { text: body, html, subject } = await fillMessage(contactId, { text: isEmail ? '' : out.draft.text, html: out.draft.html, subject: out.subject ?? '' }, out.reply?.subject)
      const quote = out.reply && isEmail ? quoteOf(out.reply, contact, out.mode === 'forward', out.from?.email ?? connections?.google.email) : ''
      return api.post<MessageView>('/messages', {
        id: out.id, contactId, channel: out.channel, to: out.to || undefined, scheduledAt: out.scheduledAt ?? (isEmail ? Date.now() + UNDO_MS : undefined), fileIds: out.channel === 'comment' ? undefined : out.draft.files.map(f => f.id), mailboxId: isEmail ? out.from?.id : undefined, fromNumbers: out.channel === 'sms' && out.fromNumber ? [out.fromNumber] : undefined, mentionIds: out.mentionIds, seenId: out.seenId, again: out.again,
        // A reply with only a file has no words of its own. The space keeps the server from using the quoted email instead.
        ...(isEmail ? { body: plainText(html) || (quote && out.mode !== 'forward' ? ' ' : ''), html: html.replaceAll('<p></p>', '<p><br></p>') + quote, subject, cc: out.cc || undefined, bcc: out.bcc || undefined, threadId: (out.mode !== 'forward' && out.reply?.threadId) || undefined } : { body }),
      })
    },
    onMutate: async out => {
      if (out.channel === 'email') sentDrafts.set(out.id, out.draft)
      setDraft(contactId, { text: '', html: '', files: [], channel: out.channel })
      // The next one starts from the same mailbox. The server knows it as soon as this one is saved.
      if (out.from) qc.setQueriesData<{ id: string }>({ queryKey: ['messages', 'from', contactId] }, { id: out.from.id })
      if (out.fromNumber) qc.setQueriesData<{ number: string | null }>({ queryKey: ['messages', 'number', contactId] }, { number: out.fromNumber })
      if (out.scheduledAt) return
      await qc.cancelQueries({ queryKey: threadKey(contactId) })
      const now = Date.now()
      editThread(qc, contactId, page => [...page, {
        id: out.id, conversationId: '', contactId, channel: out.channel, direction: 'out', status: out.channel === 'comment' ? 'sent' : 'sending', subject: out.channel === 'email' ? out.subject || '(no subject)' : null, body: out.channel === 'email' ? plainText(out.draft.html) : out.draft.text, html: out.channel === 'email' ? out.draft.html : null,
        fromAddress: out.fromNumber ?? null, toAddress: out.to ?? null, cc: out.cc ?? null, bcc: out.bcc ?? null, provider: null, providerId: null, threadId: (out.mode !== 'forward' && out.reply?.threadId) || null, rfcMessageId: null, error: null, source: 'me', runId: null, mailboxId: null, workflowId: null, stepId: null, memberId: by, mentionIds: out.mentionIds ?? null, tokenId: null, offer: false, simulated: false, scheduledAt: null, createdAt: now, call: null, files: out.draft.files,
      }])
    },
    onSuccess: (row, out) => {
      if (out.scheduledAt) { const practice = row.provider === 'practice', description = practice ? PRACTICE_LATER : sleep('message'); return void notice(`${practice ? 'Planned for' : 'Will send'} ${dateTime(out.scheduledAt).replace(/^To/, 'to')}`, description ? { description, duration: 15_000 } : undefined) }
      editThread(qc, contactId, page => [...page.filter(m => m.id !== row.id), row])
      if (canUndo(row)) notice(`Sending email to ${out.to && out.mode === 'forward' ? out.to : contact.name}`, { id: row.id, duration: UNDO_MS, action: { label: 'Undo', onClick: () => void undoSend(qc, row) } })
    },
    onError: (err, out) => {
      editThread(qc, contactId, page => page.filter(m => m.id !== out.id))
      // Said where it was written, with what can be done about it.
      const held = err instanceof ApiError && (err.code === 'answered' || err.code === 'not_seen') ? { why: err.code, text: err.message, ids: err.data?.ids ?? [], at: out.scheduledAt } as const : undefined
      restoreDraft(contactId, { ...out.draft, held })
      if (!held) showError(err)
    },
  })
  return (out: Outgoing) => mutate({ ...out, id: crypto.randomUUID() })
}
const sentDrafts = new Map<string, Draft>()
/** Takes back a message that has not gone out yet and puts it back in the composer. */
export async function undoSend(qc: QueryClient, m: MessageView) {
  try {
    await api.del(`/messages/${m.id}/scheduled`)
    toast.dismiss(m.id)
    editThread(qc, m.contactId, page => page.filter(x => x.id !== m.id))
    const draft = sentDrafts.get(m.id)
    if (draft) return restoreDraft(m.contactId, draft)
    if (m.channel === 'sms') return restoreDraft(m.contactId, { text: withoutTags(m.body), html: '', files: m.files, channel: 'sms', to: m.toAddress ?? undefined, fromNumber: m.fromAddress?.startsWith('+') ? m.fromAddress : undefined })
    const doc = new DOMParser().parseFromString(m.html ?? '', 'text/html')
    doc.querySelector('.gmail_quote')?.remove()
    restoreDraft(m.contactId, { text: '', html: withoutTags(doc.body.innerHTML), files: m.files, channel: 'email', subject: withoutTags(m.subject ?? ''), to: m.toAddress ?? undefined, cc: m.cc ?? undefined, bcc: m.bcc ?? undefined, from: m.mailboxId ?? undefined })
  } catch { notice('Too late, it has already gone out') }
}
export const plainText = (html: string) => {
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/g, '\n').replace(/<li>/g, '<li>- ').replace(/<\/(p|li|h\d|blockquote)>/g, '$&\n'), 'text/html')
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim()
}
/** "contact.first_name" as people say it: "first name". */
export const tagLabel = (path: string) => accountFields.find(f => f.path === path)?.label.toLowerCase() ?? path.replace(/^(contact|custom_values)\./, '').replace(/[._]/g, ' ')
export const readable = (text: string) => text.replace(/\{\{\s*([\w.]+)[^}]*\}\}/g, (_, path: string) => `[${tagLabel(path)}]`)
export const asHtml = (text: string) => text.trim() ? text.trim().split(/\n/).map(line => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`).join('') : ''

export function useAttach(contactId: string) {
  return useMutation({
    mutationKey: ['attach', contactId],
    mutationFn: (files: File[]) => Promise.all(files.map(f => uploadFile<FileRow>(f, { contactId }))),
    onSuccess: rows => patchDraft(contactId, { files: [...getDraft(contactId).files, ...rows.map(f => ({ ...f, loose: true }))] }),
  })
}

const GSM = /^[\n\r !"#$%&'()*+,\-./0-9:;<=>?@A-Z_a-z¡£¤¥§¿ÄÅÆÇÉÑÖØÜßàäåæèéìñòöøùüΓΔΘΛΞΠΣΦΨΩ^{}\\[~\]|€]*$/
/** Carriers split long texts and charge for each part. Anything outside the basic alphabet halves the room. */
export function textParts(text: string) {
  const basic = GSM.test(text)
  const units = basic ? text.length + (text.match(/[\^{}\\[~\]|€]/g)?.length ?? 0) : text.length
  const [one, many] = basic ? [160, 153] : [70, 67]
  return units <= one ? 1 : Math.ceil(units / many)
}

/** Quick times for sending later and for snoozing. */
export function laterChoices() {
  const now = new Date(), tomorrow = addDays(now, 1), monday = nextMonday(now)
  const at = (day: Date, hours: number) => set(day, { hours, minutes: 0, seconds: 0, milliseconds: 0 }).getTime()
  return [
    now.getHours() < 21 ? { label: 'In 3 hours', at: now.getTime() + 3 * 3_600_000 } : null,
    now.getHours() < 16 ? { label: 'This evening', at: at(now, 18) } : null,
    { label: 'Tomorrow morning', at: at(tomorrow, 9) },
    { label: 'Tomorrow afternoon', at: at(tomorrow, 14) },
    monday.getDate() !== tomorrow.getDate() ? { label: 'Monday morning', at: at(monday, 9) } : null,
  ].filter(c => c != null)
}
