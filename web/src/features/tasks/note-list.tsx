import { useMutation, useQuery } from '@tanstack/react-query'
import DOMPurify from 'dompurify'
import { AtSign, Bot, Pencil, Pin, PinOff, StickyNote, Trash2, Zap } from 'lucide-react'
import { marked } from 'marked'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import { toast } from 'sonner'
import { FIRST_ID } from '@shared/team'
import type { NoteView } from '@shared/types'
import { PersonAvatar, PersonPicker, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { stillNamed } from '@/features/conversations/mention'
import { useMay, useMine } from '@/features/records/assign'
import { api, qs, showError } from '@/lib/api'
import { ago, dateTime } from '@/lib/format'
import { keys } from '@/lib/keys'
import { cn } from '@/lib/utils'
import { optimistic } from './optimistic'
import { narrowest, type Links } from './tasks'

const notes = optimistic<NoteView>('notes')

/** Formatted text only: no pictures, styles or scripts, and links open in a new tab. */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const clean = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: true }), { ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'a', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'], ALLOWED_ATTR: ['href'] })
    // Links are set to open in a new tab after cleaning, on a detached copy.
    const box = new DOMParser().parseFromString(clean, 'text/html').body
    for (const a of box.querySelectorAll('a')) { a.target = '_blank'; a.rel = 'noopener noreferrer' }
    return box.innerHTML
  }, [text])
  return (
    <div className={cn('leading-relaxed break-words [&_a]:text-brand [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-[0.9em] [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_ul]:list-disc [&_ul]:pl-5 [&>*+*]:mt-2', className)}
      dangerouslySetInnerHTML={{ __html: html }} />
  )
}

export function NoteList(links: Links) {
  const q = narrowest(links)
  const { data, isPending } = useQuery({ queryKey: ['notes', q], queryFn: () => api.get<NoteView[]>(`/notes${qs(q)}`) })
  const rows = notes.useRows(data)?.toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt)
  const [draft, setDraft] = useState(''), box = useRef<HTMLTextAreaElement>(null), { team, by, callIt } = usePeople(), may = useMay()
  /** Whom it names with @. */
  const [named, setNamed] = useState<string[]>([]), [picking, setPicking] = useState(false), mentionIds = stillNamed(named, draft, { team, callIt })
  const add = useMutation({
    mutationFn: () => api.post<NoteView & { unseen?: string[] }>('/notes', { ...links, body: draft, ...(mentionIds.length && { mentionIds }) }),
    onSuccess: n => {
      setDraft(''); setNamed([])
      // Never quietly: whoever does not see the contact hears nothing until you let them.
      for (const id of n.unseen ?? []) toast(`${callIt(id)} does not see this${n.contactId ? ' contact' : ''}, and heard nothing`, { duration: 15_000, ...(n.contactId && may('give') && { action: { label: `Let ${callIt(id)} see it`, onClick: () => void api.post(`/contacts/${n.contactId}/followers`, { ids: [id] }).then(() => api.patch(`/notes/${n.id}`, { mentionIds: [...n.mentionIds ?? [], id] })).catch(showError) } }) })
    },
  })
  const name = (id: string | null) => { if (!id) return; setNamed(all => [...all, id]); setDraft(text => `${text.replace(/@$/, '')}${/(^|[\s@])$/.test(text) ? '' : ' '}@${by(id)!.id === team[0].id ? by(id)!.name.split(' ')[0] : callIt(id)} `); requestAnimationFrame(() => box.current?.focus()) }
  const submit = () => { if (draft.trim() && !add.isPending) add.mutate() }
  return (
    <div>
      {may('write') && <div className="rounded-lg border transition-shadow focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
        <TextareaAutosize ref={box} aria-label="New note" minRows={draft ? 3 : 1} placeholder="Write a note" value={draft} onChange={e => { const text = e.target.value; if (team.length && text.length > draft.length && /(^|\s)@$/.test(text)) setPicking(true); setDraft(text) }} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() } if (e.key === 'Escape') { if (draft) e.stopPropagation(); e.currentTarget.blur() } }}
          className="block w-full resize-none bg-transparent px-3 py-2 leading-5 outline-none placeholder:text-muted-foreground" />
        {draft.trim() && <div className="flex items-center justify-end gap-3 px-2 pb-2">{team.length > 0 && <span className="mr-auto"><PersonPicker value={undefined} nobody={false} open={picking} onOpenChange={setPicking} onChange={name}><Button variant="ghost" size="icon-sm" aria-label="Name a teammate" title="Name a teammate (@)" className="text-muted-foreground"><AtSign /></Button></PersonPicker></span>}<span className="text-xs text-muted-foreground">{keys('⌘↵')}</span><Button size="sm" variant="secondary" onClick={submit} disabled={add.isPending}>Add note</Button></div>}
      </div>}
      {isPending ? <Skeleton className="mt-3 h-16" /> : rows?.length ? <ul className="mt-2 divide-y">{rows.map(n => <NoteItem key={n.id} note={n} />)}</ul> : <p className="mt-3 flex items-center gap-2 text-[13px] text-muted-foreground"><StickyNote className="size-4" />{team.length ? 'Only your team sees notes. They are never sent to anyone.' : 'Notes stay private and are never sent to anyone.'}</p>}
    </div>
  )
}
function NoteItem({ note: n }: { note: NoteView }) {
  const [draft, setDraft] = useState<string | null>(null), { team, callIt } = usePeople(), mine = useMine()(n.memberId), author = team.length > 0 && n.source === 'me' ? n.memberId ?? FIRST_ID : null
  const save = () => { if (draft !== null && draft.trim() && draft !== n.body) void notes.patch(n.id, { body: draft.trim() }); setDraft(null) }
  const action = (label: string, icon: ReactNode, onClick: () => void) => <Button variant="ghost" size="icon-xs" aria-label={label} title={label} className="text-muted-foreground" onClick={onClick}>{icon}</Button>
  return (
    <li className="group/note py-3">
      <div className="mb-1 flex h-6 items-center gap-1.5 text-xs text-muted-foreground">
        {n.pinned && <Pin className="size-3 fill-current" aria-label="Pinned" />}
        {author && <><PersonAvatar id={author} className="size-4" /><span className="font-medium text-foreground">{callIt(author)}</span></>}
        <span title={dateTime(n.createdAt)}>{ago(n.createdAt)}</span>
        {n.source === 'agent' && <span className="flex items-center gap-1"><Bot className="size-3" />by AI</span>}
        {n.source === 'workflow' && <span className="flex items-center gap-1"><Zap className="size-3" />by an automation</span>}
        {mine && <div className="ml-auto flex md:opacity-0 pointer-coarse:opacity-100 md:group-focus-within/note:opacity-100 md:group-hover/note:opacity-100">
          {action(n.pinned ? 'Unpin' : 'Pin to top', n.pinned ? <PinOff /> : <Pin />, () => void notes.patch(n.id, { pinned: !n.pinned }))}
          {action('Edit', <Pencil />, () => setDraft(n.body))}
          {action('Delete', <Trash2 />, () => notes.remove(n.id, 'Note deleted'))}
        </div>}
      </div>
      {draft === null
        ? <div onClick={e => { if (mine && !(e.target as HTMLElement).closest('a') && !window.getSelection()?.toString()) setDraft(n.body) }} className={cn(mine && 'cursor-text')}><Markdown text={n.body} /></div>
        : <TextareaAutosize autoFocus aria-label="Edit note" value={draft} onChange={e => setDraft(e.target.value)} onBlur={save} onFocus={e => e.currentTarget.setSelectionRange(draft.length, draft.length)}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setDraft(null) } if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur() }}
            className="-mx-2 block w-[calc(100%+1rem)] resize-none rounded-md bg-transparent px-2 py-1 leading-relaxed ring-[3px] ring-ring/50 outline-none" />}
    </li>
  )
}
