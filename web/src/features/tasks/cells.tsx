import { ArrowUpRight, Bot, Building2, Flag, KanbanSquare, Repeat, StickyNote, UserRoundPlus, Zap } from 'lucide-react'
import { memo, use, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import TextareaAutosize from 'react-textarea-autosize'
import { FIRST_ID } from '@shared/team'
import type { ContactView, TaskView } from '@shared/types'
import { ContactSearch } from '@/components/app/contact'
import { PersonAvatar, PersonName, PersonPicker, useAssignees } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { RecordColumn } from '@/features/contacts/record-table'
import { AssignPicker, useMay } from '@/features/records/assign'
import type { useSheet } from '@/features/records/sheets'
import { dayLabel } from '@/lib/format'
import { cn } from '@/lib/utils'
import { DueChoices } from './due-picker'
import { NotesBox, useKeep } from './notes-box'
import { dueLabel, readDue, repeatLabel } from './parse'
import { TaskCheck, useTick } from './task-check'
import { givenTo, TaskActions } from './task-menu'
import { patchTask, PRIORITIES, TASK_TYPES, type Links } from './tasks'
import { DraftContext, NEW } from './use-draft'

/**
 * `within`: the record this list belongs to. `sheet`: how to look at a person without leaving.
 * Every cell is a memo and only drawn again when its task changes, or scrolling through a long list would not keep up.
 */
export type CellProps = { task: TaskView; within?: Links; sheet?: ReturnType<typeof useSheet>['open'] }

/** Plain text until you point at it. In a new row, and where cells stand below each other, all of them are boxes. */
const CELL = 'flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md border border-transparent bg-transparent px-1.5 text-left font-normal outline-none hover:border-input focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=open]:border-ring in-data-boxed:border-input in-data-boxed:bg-background in-data-boxed:px-2 in-data-draft:border-input in-data-draft:bg-background aria-invalid:border-destructive aria-invalid:ring-destructive/30 max-md:text-base'
/** What an empty cell is for. Shows once the row is pointed at, so a long list stays quiet. */
const HINT = 'truncate text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 in-data-boxed:opacity-100 in-data-draft:opacity-100'
const HINT_INPUT = 'text-ellipsis placeholder:text-muted-foreground placeholder:opacity-0 group-hover/row:placeholder:opacity-100 group-focus-within/row:placeholder:opacity-100 pointer-coarse:placeholder:opacity-100 in-data-boxed:placeholder:opacity-100 in-data-draft:placeholder:opacity-100'

/** A task and how to change it: at once for one that exists, in the row for a new one. `shown` is what the screen says meanwhile. */
function useLive(task: TaskView) {
  const draft = task.id === NEW ? use(DraftContext) : null
  return { t: draft?.task ?? task, draft, save: (body: Partial<TaskView>, shown = body) => { if (draft) draft.set(shown); else void patchTask(task.id, body, shown) } }
}
/** `times` as a key makes every opening start afresh, also while the last one is still fading away. */
function useOpen<T extends HTMLElement = HTMLButtonElement>() {
  const [open, set] = useState(false), [times, setTimes] = useState(0), cell = useRef<T>(null)
  return {
    open, times, cell,
    setOpen: (o: boolean) => {
      if (o && !open) setTimes(times + 1)
      set(o)
      // What opened keeps the cursor until it has faded away, and what a quick person types next would land in it.
      if (!o) queueMicrotask(() => { if (document.activeElement?.closest('[data-radix-popper-content-wrapper]')) cell.current?.focus() })
    },
  }
}
/** For what opens from a cell: once it has faded away it leaves the cursor where you took it meanwhile. */
const stay = (e: Event) => { if (document.activeElement !== document.body) e.preventDefault() }
const plainKey = (e: KeyboardEvent) => e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey
/** Typing on a cell opens it and lands in what opened. The letter itself follows the focus. */
const typeToOpen = (open: (o: boolean) => void) => (e: KeyboardEvent) => { if (plainKey(e)) { e.stopPropagation(); flushSync(() => open(true)) } }
export const TitleCell = memo(function TitleCell({ task, within, struck, lines }: CellProps & { struck?: boolean; /** Wraps instead of being cut off. */ lines?: boolean }) {
  const { t, draft, save } = useLive(task)
  const [typed, setTyped] = useState<string | null>(null), [inside, setInside] = useState(false)
  // A sentence is shown as typed while you are in it, and without what it filled in elsewhere once you leave.
  const value = draft ? (inside ? draft.text : t.title) : typed ?? t.title
  const keep = () => { const next = typed?.trim(); if (next && next !== t.title) save({ title: next }); setTyped(null) }
  useKeep(keep)
  const props = {
    'data-title': '', 'aria-label': 'Task', autoFocus: !!draft, value, maxLength: 500, title: inside ? undefined : t.title, placeholder: draft ? `Like "call ${within ? 'Friday 2pm' : 'Maya tomorrow 3pm'}"` : undefined,
    onFocus: () => setInside(true), onBlur: () => { setInside(false); if (!draft) keep() },
    onChange: (e: { target: { value: string } }) => { const text = e.target.value.replace(/\n/g, ' '); if (draft) draft.write(text); else setTyped(text) },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (draft) return
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur() }
      if (e.key === 'Escape') { e.stopPropagation(); flushSync(() => setTyped(null)); e.currentTarget.blur() }
    },
    className: cn(CELL, HINT_INPUT, struck && 'text-muted-foreground line-through decoration-muted-foreground/60', lines && 'block h-auto resize-none py-1.5 leading-5 font-medium'),
  }
  return lines ? <TextareaAutosize {...props} /> : <input {...props} />
})

export const ContactCell = memo(function ContactCell({ task, within, sheet }: CellProps) {
  const { t, draft } = useLive(task)
  const { open, setOpen, times, cell } = useOpen()
  const give = (c: ContactView | null) => { setOpen(false); if (draft) draft.set({ contactId: c?.id ?? null, contactName: c?.name ?? null, companyName: c?.companyName ?? null, typed: undefined }); else void patchTask(t.id, givenTo(t, c, within)) }
  const about = (!within?.opportunityId && t.opportunityName) || (!within?.companyId && t.companyName) || null
  return (
    <div className="relative min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button ref={cell} type="button" aria-label={`Contact: ${t.contactName ?? draft?.typed ?? about ?? 'nobody'}. Change`} onKeyDown={typeToOpen(setOpen)} className={cn(CELL, 'group/contact')}>
            {/* With hardly any room for the company it wraps out of sight, instead of leaving one letter. */
            t.contactId ? <span className="flex h-[1lh] min-w-0 flex-1 flex-wrap gap-x-1.5 overflow-hidden"><span className="max-w-full truncate">{t.contactName}</span>{about && <span className="min-w-0 flex-1 basis-10 truncate text-muted-foreground" title={about}>{about}</span>}</span>
              : draft?.typed ? <><UserRoundPlus className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{draft.typed}</span></>
              : about ? <>{t.opportunityName && about === t.opportunityName ? <KanbanSquare className="size-3.5 shrink-0 text-muted-foreground" /> : <Building2 className="size-3.5 shrink-0 text-muted-foreground" />}<span className="truncate">{about}</span></>
              : draft?.which ? <span className="truncate text-brand">Which {draft.which}?</span> : <span className={HINT}>Contact</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-0" align="start" collisionPadding={8} onCloseAutoFocus={stay}><ContactSearch key={times} value={t.contactId} start={draft?.which ?? ''} onPick={give} onType={draft ? typed => { setOpen(false); draft.set({ typed, contactId: undefined, contactName: null, companyName: null }) } : undefined} onClear={() => give(null)} /></PopoverContent>
      </Popover>
      {t.contactId && !draft && sheet && <Button variant="ghost" size="icon-xs" tabIndex={-1} aria-label={`Open ${t.contactName}`} title={`Open ${t.contactName}`} onClick={() => sheet('contact', t.contactId!)} className="absolute inset-y-0 right-1 my-auto border bg-background text-muted-foreground opacity-0 group-hover/row:opacity-100 pointer-coarse:hidden dark:hover:bg-accent"><ArrowUpRight /></Button>}
    </div>
  )
})

export const AssignedCell = memo(function AssignedCell({ task }: CellProps) {
  const { t, draft } = useLive(task), { by } = useAssignees(), may = useMay()('give')
  const face = <button type="button" aria-label={`Assigned to: ${by(t.assignedId)?.name ?? 'nobody'}. Change`} disabled={!may && t.assignedId !== null} className={CELL}><PersonName id={t.assignedId} empty={<span className={HINT}>Assign</span>} /></button>
  if (draft) return may ? <PersonPicker value={t.assignedId} onChange={assignedId => draft.set({ assignedId })}>{face}</PersonPicker> : face
  return may || t.assignedId === null ? <AssignPicker things={{ what: 'tasks', ids: [t.id], name: t.title, about: t.contactName }} value={t.assignedId} name={`row:${t.id}`}>{face}</AssignPicker> : face
})
/** Who gave it to you, when it was not yourself. In the list of a record also whose it is, when it is not yours. */
function Whose({ task: t, face }: { task: TaskView; face?: boolean }) {
  const { team, me, by, callIt } = useAssignees(), from = t.memberId ?? FIRST_ID
  if (team.length > 1 && t.assignedId === me.id) return t.source === 'me' && from !== me.id && by(from) ? <span className="mr-1 shrink-0 text-xs text-muted-foreground">From {callIt(from)}</span> : null
  return face && by(t.assignedId) ? <PersonAvatar id={t.assignedId} alone className="mr-1 size-4" /> : null
}

export const DueCell = memo(function DueCell({ task }: CellProps) {
  const { t, draft, save } = useLive(task)
  const { open, setOpen, cell } = useOpen<HTMLInputElement>(), used = useRef(false)
  const [typed, setTyped] = useState<string | null>(null)
  const read = typed?.trim() ? readDue(typed) : null, unclear = !!typed?.trim() && !read
  // Without a date there is nothing to repeat.
  const move = (dueAt: number | null) => save(dueAt || !t.repeat ? { dueAt } : { dueAt, repeat: null })
  const keep = () => {
    if (typed === null) return
    if (read) save(read.repeat ? read : { dueAt: read.dueAt })
    else if (!typed.trim()) move(null)
    setTyped(null)
  }
  useKeep(keep)
  const late = !t.completedAt && !!t.dueAt && t.dueAt < Date.now()
  if (t.completedAt) return <span className="block truncate px-1.5 text-muted-foreground tabular-nums">Done {dayLabel(t.completedAt).replace(/^(Today|Yesterday)/, w => w.toLowerCase())}</span>
  return (
    <div className="relative min-w-0">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild onClick={e => { if (open) e.preventDefault() }}>
          <input ref={cell} type="text" aria-label="Due" autoComplete="off" value={typed ?? (t.dueAt ? dueLabel(t.dueAt) : '')} aria-invalid={unclear} placeholder={draft ? 'Tomorrow 3pm' : 'Due date'} onFocus={e => e.currentTarget.select()} onBlur={keep}
            // What you type replaces the date that is there, also on a second click.
            onMouseDown={e => { if (typed === null) { e.preventDefault(); e.currentTarget.focus(); e.currentTarget.select() } }}
            onChange={e => { setTyped(e.target.value); setOpen(true) }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) }
              if (e.key === 'Enter' && !unclear) { setOpen(false); e.currentTarget.blur() }
              // This one has just closed the window below, so nothing else closes or is lost.
              if (e.key === 'Escape' && used.current) { used.current = false; return e.stopPropagation() }
              if (e.key === 'Escape') { if (!draft) e.stopPropagation(); flushSync(() => setTyped(null)); if (!draft) e.currentTarget.blur() }
            }}
            className={cn(CELL, HINT_INPUT, 'tabular-nums', late && 'text-destructive', t.repeat && 'pr-6')} />
        </PopoverTrigger>
        <PopoverContent className="w-80 p-0" align="start" collisionPadding={8} onEscapeKeyDown={e => { used.current = e.target === cell.current }} onOpenAutoFocus={e => e.preventDefault()} onCloseAutoFocus={stay}>
          <p role="status" className="border-b px-4 py-2 text-[13px] text-muted-foreground">{read ? <span className="text-foreground">{dueLabel(read.dueAt)}{read.repeat && `, ${repeatLabel(read.repeat).toLowerCase()}`}</span> : typed === '' ? 'No date' : 'Type it, like "friday 2pm" or "in 2 weeks"'}</p>
          <DueChoices value={read?.dueAt ?? t.dueAt} onChange={dueAt => { setTyped(null); move(dueAt) }} onDone={() => setOpen(false)} repeat={t.repeat} onRepeat={repeat => save({ repeat })} />
        </PopoverContent>
      </Popover>
      {t.repeat && <Repeat className="pointer-events-none absolute inset-y-0 right-2 my-auto size-3 text-muted-foreground" aria-label={repeatLabel(t.repeat)} />}
    </div>
  )
})

function ChoiceCell<T extends string>({ label, value, options, onPick, children }: { label: string; value: T; options: { value: T; label: string; icon: ReactNode }[]; onPick: (value: T) => void; children: ReactNode }) {
  const at = options.findIndex(o => o.value === value), { open, setOpen, cell } = useOpen()
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button ref={cell} type="button" aria-label={`${label}: ${options[at].label}. Change`} className={CELL} onKeyDown={e => {
          if (!plainKey(e)) return
          e.stopPropagation()
          const hit = [...options.slice(at + 1), ...options.slice(0, at)].find(o => o.label.toLowerCase().startsWith(e.key.toLowerCase()))
          if (hit) onPick(hit.value)
        }}>{children}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onCloseAutoFocus={stay}><DropdownMenuRadioGroup value={value} onValueChange={v => onPick(v as T)}>{options.map(o => <DropdownMenuRadioItem key={o.value} value={o.value}>{o.icon}{o.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
    </DropdownMenu>
  )
}
const TYPE_CHOICES = TASK_TYPES.map(x => ({ value: x.value, label: x.label, icon: <x.icon /> }))
const PRIORITY_CHOICES = PRIORITIES.map(p => ({ value: p.value, label: p.label, icon: <Flag className={p.className} /> }))
export const TypeCell = memo(function TypeCell({ task }: CellProps) {
  const { t, save } = useLive(task), type = TASK_TYPES.find(x => x.value === t.type)!
  return <ChoiceCell label="Type" value={t.type} options={TYPE_CHOICES} onPick={type => save({ type })}><type.icon className="size-3.5 shrink-0 text-muted-foreground" /><span className={cn('truncate', t.type === 'todo' && 'text-muted-foreground')}>{type.label}</span></ChoiceCell>
})
export const PriorityCell = memo(function PriorityCell({ task }: CellProps) {
  const { t, save } = useLive(task), priority = PRIORITIES.find(p => p.value === t.priority)!
  return <ChoiceCell label="Priority" value={t.priority} options={PRIORITY_CHOICES} onPick={priority => save({ priority })}>{t.priority === 'none' ? <span className={HINT}>Priority</span> : <><Flag className={cn('size-3.5 shrink-0', priority.className)} /><span className="truncate">{priority.label}</span></>}</ChoiceCell>
})

/** `inline`: the box itself, where there is room below. Else the first line, which opens it. */
export const NotesCell = memo(function NotesCell({ task, inline }: CellProps & { inline?: boolean }) {
  const { t, save } = useLive(task), { open, setOpen, times, cell } = useOpen()
  const box = { value: t.description, onSave: (description: string | null) => save({ description }) }
  if (inline) return <NotesBox {...box} className={cn(CELL, HINT_INPUT, 'block h-auto min-h-8 py-1.5 leading-5')} />
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button ref={cell} type="button" aria-label={t.description ? `Notes: ${t.description.slice(0, 80)}. Change` : 'Add notes'} title={t.description ?? undefined} onKeyDown={typeToOpen(setOpen)} className={CELL}>{t.description ? <span className="truncate text-muted-foreground">{t.description.replace(/\s+/g, ' ')}</span> : <span className={HINT}>Notes</span>}</button></PopoverTrigger>
      <PopoverContent className="w-80 p-1" align="end" collisionPadding={8} onCloseAutoFocus={stay}><NotesBox key={times} {...box} onDone={() => setOpen(false)} /></PopoverContent>
    </Popover>
  )
})

/** The circle, the words, and what is rarely needed at the end. */
export const MainCell = memo(function MainCell({ task, within, sheet }: CellProps) {
  const { ticked, tick } = useTick(task)
  if (task.id === NEW) return <div className="flex items-center gap-2 pl-px"><span aria-hidden className="size-[18px] shrink-0 rounded-full border-[1.5px] border-dashed border-muted-foreground/40" /><TitleCell task={task} within={within} /></div>
  return (
    <div className="relative flex min-w-0 items-center gap-2 pl-px">
      <TaskCheck task={task} ticked={ticked} onTick={tick} />
      <TitleCell task={task} struck={ticked} />
      <Whose task={task} face={!!within} />
      {/* The Tasks page has a column for them. */}
      {within && task.description && <span title={task.description} className="mr-1 shrink-0"><StickyNote className="size-3 text-muted-foreground" aria-label="Has notes" /></span>}
      {task.source !== 'me' && (task.source === 'agent' ? <Bot className="mr-1 size-3 shrink-0 text-muted-foreground" aria-label="Added by AI" /> : <Zap className="mr-1 size-3 shrink-0 text-muted-foreground" aria-label="Added by an automation" />)}
      <TaskActions task={task} within={within} sheet={sheet} className="absolute inset-y-0 right-1 my-auto opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:opacity-100" />
    </div>
  )
})

const bare = (content: ReactNode) => <div className="px-0.5">{content}</div>
export const taskColumns = (props: Omit<CellProps, 'task'>): RecordColumn<TaskView>[] => [
  { id: 'title', label: 'Task', width: 330, min: 206, bare: true, cell: t => <div className="pl-2"><MainCell task={t} {...props} /></div> },
  { id: 'contact', label: 'Contact', width: 214, min: 122, bare: true, cell: t => bare(<ContactCell task={t} {...props} />) },
  { id: 'assigned', label: 'Assigned to', width: 118, min: 96, bare: true, cell: t => bare(<AssignedCell task={t} />) },
  { id: 'dueAt', label: 'Due', width: 142, min: 130, bare: true, cell: t => bare(<DueCell task={t} />) },
  { id: 'type', label: 'Type', width: 88, min: 80, bare: true, cell: t => bare(<TypeCell task={t} />) },
  { id: 'priority', label: 'Priority', width: 104, min: 92, bare: true, descFirst: true, cell: t => bare(<PriorityCell task={t} />) },
  { id: 'notes', label: 'Notes', width: 130, min: 72, bare: true, cell: t => bare(<NotesCell task={t} />) },
]
