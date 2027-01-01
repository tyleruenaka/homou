import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { addDays, format, nextMonday, set } from 'date-fns'
import { ArrowLeft, BookOpen, Bot, Building2, CalendarDays, CalendarPlus, ChartNoAxesColumn, CircleCheckBig, ClipboardList, FileText, FolderClosed, FolderKanban, Globe, History, House, Inbox, KanbanSquare, Link2, ListPlus, Mail, MailX, MessageSquare, MessagesSquare, Phone, ScanSearch, Send, Settings, Sparkles, StickyNote, SunMoon, Target, UserRoundPlus, Users, Zap, type LucideIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { CARDS, cardLink } from '@shared/connections'
import { NEEDS } from '@shared/needs'
import type { Right } from '@shared/team'
import type { Company, ContactView, Task } from '@shared/types'
import { hasWords } from '@shared/words'
import { ContactAvatar } from '@/components/app/contact'
import { PersonAvatar, usePeople } from '@/components/app/person'
import { useShell } from '@/components/app/shell'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AgentMark } from '@/features/ai/agent-face'
import { BookDialog } from '@/features/calendar/book-dialog'
import { chatPath } from '@/features/chat/store'
import { typedPerson } from '@/features/contacts/data'
import { usePhone } from '@/features/phone/phone-provider'
import { useSheet, type Kind } from '@/features/records/sheets'
import { sectionsFor } from '@/features/settings/sections'
import { useWriteTo } from '@/features/tasks/contact-actions'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { api, qs } from '@/lib/api'
import { phoneText, shortWhen } from '@/lib/format'
import { keys } from '@/lib/keys'
import { fade } from '@/lib/look'
import { own } from '@/lib/place'
import { NEED_STATES, queryClient, useContactSearch, useMe } from '@/lib/queries'

type HitType = 'contact' | 'company' | 'opportunity' | 'conversation' | 'task' | 'note' | 'message' | 'file' | 'workflow' | 'agent' | 'dashboard' | 'booking' | 'knowledge'
type Hit = { type: HitType; id: string; title: string; subtitle: string; link: string; at?: number }
const KINDS: Record<HitType, { heading: string; icon: LucideIcon }> = {
  contact: { heading: 'Contacts', icon: Users }, company: { heading: 'Companies', icon: Building2 }, opportunity: { heading: 'Opportunities', icon: KanbanSquare }, conversation: { heading: 'Conversations', icon: MessagesSquare }, task: { heading: 'Tasks', icon: CircleCheckBig },
  message: { heading: 'Messages', icon: MessageSquare }, file: { heading: 'Files', icon: FileText }, workflow: { heading: 'Automations', icon: Zap }, agent: { heading: 'AI agents', icon: Bot },
  dashboard: { heading: 'Dashboards', icon: ChartNoAxesColumn }, booking: { heading: 'Booking links', icon: Link2 }, knowledge: { heading: 'Knowledge', icon: BookOpen }, note: { heading: 'Notes', icon: StickyNote },
}
const PAGES: [label: string, to: string, icon: LucideIcon, words?: string][] = [
  ['Home', '/', House], ['Ask AI', '/chat', Sparkles, 'chat assistant claude'], ['Conversations', '/conversations', MessagesSquare], ['Contacts', '/contacts', Users], ['Companies', '/companies', Building2], ['Opportunities', '/opportunities', KanbanSquare], ['Calendar', '/calendar', CalendarDays], ['Tasks', '/tasks', CircleCheckBig],
  ['Websites', '/sites', Globe, 'website pages builder landing page site'], ['Domains', '/sites?tab=domains', Globe, 'domain address buy forward redirect'], ['Forms', '/forms', ClipboardList, 'survey quiz questionnaire lead form'],
  ['Segments', '/segments', Target, 'kinds of customers groups'], ['Projects', '/projects', FolderKanban, 'products lines of business brands'], ['Find leads', '/leads', ScanSearch], ['Email stats', '/workflows?tab=email-stats', Send], ['Mailboxes', '/workflows?tab=mailboxes', Mail], ['Never email', '/workflows?tab=never-email', MailX, 'blocklist unsubscribed'],
  ['Automations', '/workflows', Zap, 'workflows campaigns outreach'], ['AI Agents', '/agents', Bot], ['For review', '/review', Inbox], ['Reports', '/reports', ChartNoAxesColumn, 'leaderboard top users agents statistics'], ['Files', '/files', FolderClosed],
]
/** What a page needs, for whoever may not do everything. */
const RIGHTS: [RegExp, Right][] = [[/^\/chat/, 'ai'], [/^\/leads/, 'leads'], [/^\/(workflows|agents)/, 'automations'], [/^\/reports/, 'reports']]

/** The last few people and companies opened, kept in this browser. */
const RECENT = own('crm-recent')
const readRecent = (): Hit[] => { try { return (JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Hit[]).filter(h => KINDS[h.type]) } catch { return [] } }
const remember = (hit: Hit) => localStorage.setItem(RECENT, JSON.stringify([hit, ...readRecent().filter(r => r.link !== hit.link)].slice(0, 6)))
function useRememberVisits() {
  const { pathname } = useLocation(), sheet = useSheet()
  // Opened as a page or in the side sheet, either way it was opened.
  const [, onPage, pageId] = /^\/(contacts|companies)\/([^/]+)$/.exec(pathname) ?? [], beside = sheet.id !== 'new' && (sheet.kind === 'contact' ? 'contacts' : sheet.kind === 'company' && 'companies')
  const kind = beside || onPage, id = beside ? sheet.id : pageId
  useEffect(() => {
    if (!id) return
    let left = false
    const save = (title: string, subtitle: string) => { if (!left) remember({ type: kind === 'contacts' ? 'contact' : 'company', id, title, subtitle, link: `/${kind}/${id}` }) }
    if (kind === 'contacts') queryClient.fetchQuery({ queryKey: ['contacts', 'one', id], queryFn: () => api.get<ContactView>(`/contacts/${id}`) }).then(c => save(c.name, c.companyName ?? c.email ?? phoneText(c.phone)), () => {})
    else api.get<Company>(`/companies/${id}`).then(c => save(c.name, c.industry ?? 'Company'), () => {})
    return () => { left = true }
  }, [kind, id])
}

type Step = 'text' | 'call' | 'automation' | 'task'
const STEPS: Record<Step, { title: string; placeholder: string }> = {
  text: { title: 'Text someone', placeholder: 'Who do you want to text?' }, call: { title: 'Call someone', placeholder: 'Who do you want to call?' },
  automation: { title: 'Add to automation', placeholder: 'Who do you want to add?' }, task: { title: 'Add task', placeholder: 'What needs doing?' },
}
type Action = { label: string; words: string; icon: LucideIcon; run: () => void }
/** Every typed word has to start a word of the label or of its other names. */
export const fits = (a: Pick<Action, 'label' | 'words'>, typed: string) => { const words = `${a.label} ${a.words}`.toLowerCase().split(/[^a-z0-9]+/); return typed.split(/[\s-]+(?=\w)/).every(t => words.some(w => w.startsWith(t))) }

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  useRememberVisits()
  const [booking, setBooking] = useState(false), [joining, setJoining] = useState<ContactView | null>(null)
  // Opened again while it is still fading out, it would go on with the old text.
  const times = useRef(0), was = useRef(open)
  if (open && !was.current) times.current++
  was.current = open
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent showCloseButton={false} className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl" onEscapeKeyDown={e => { if (document.querySelector('[data-step]')) e.preventDefault() }}>
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">Find a record or do something quickly</DialogDescription>
          <Palette key={times.current} close={() => onOpenChange(false)} onBook={() => setBooking(true)} onJoin={setJoining} />
        </DialogContent>
      </Dialog>
      {booking && <BookDialog open onOpenChange={setBooking} />}
      {/* Stays there once it was used, so that it can close without a jump. */}
      <Join person={joining} onClose={() => setJoining(null)} />
    </>
  )
}

function Join({ person, onClose }: { person: ContactView | null; onClose: () => void }) {
  const [last, setLast] = useState(person)
  useEffect(() => { if (person) setLast(person) }, [person])
  return last && <AddPeopleDialog contactIds={[last.id]} open={!!person} onOpenChange={o => { if (!o) onClose() }} />
}

/** Waits for a short pause in typing, so results do not flash by on every letter. */
function usePaused(value: string, ms = 90) {
  const [paused, setPaused] = useState(value)
  useEffect(() => { const t = setTimeout(() => setPaused(value), ms); return () => clearTimeout(t) }, [value, ms])
  return paused
}

function Palette({ close, onBook, onJoin }: { close: () => void; onBook: () => void; onJoin: (person: ContactView) => void }) {
  const [text, setText] = useState('')
  const [step, setStep] = useState<Step | null>(null)
  const [selected, setSelected] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const moved = useRef(false)
  /** Whether what is listed belongs to what was typed. Enter before that waits for it, instead of taking a row that is about to change. */
  const settled = useRef(true), hurried = useRef(false)
  const navigate = useNavigate()
  const { openAssistant } = useShell(), { add } = useSheet(), me = useMe(), { team } = usePeople(), may = (right: Right) => me?.rights[right] !== false, asks = may('ai')
  const { resolvedTheme, setTheme } = useTheme(), { data: states } = useQuery(NEED_STATES)
  const typed = text.trim(), needle = typed.toLowerCase()
  const paused = usePaused(needle)
  const { data = [], isFetching } = useQuery({ queryKey: ['search', paused], queryFn: () => api.get<Hit[]>(`/search${qs({ q: paused })}`), enabled: !step && paused.length > 1, placeholderData: keepPreviousData, staleTime: 5_000 })
  const hits = needle.length > 1 && !step ? data : []

  const type = (value: string) => { moved.current = hurried.current = false; if (value.trim().toLowerCase() !== needle) settled.current = false; setText(value) }
  const go = (link: string, hit?: Hit) => { if (hit) remember(hit); close(); void navigate(link) }
  const fill = (kind: Kind, start?: object) => { close(); add(kind, start) }
  // Clicking a row takes the cursor out of the box, so put it back for the next bit of typing.
  const enter = (next: Step | null, keep = '') => { setStep(next); type(keep); input.current?.focus() }

  const actions: Action[] = [
    ...(may('write') ? [
      { label: 'Add contact', words: 'new create person lead', icon: UserRoundPlus, run: () => fill('contact') },
      { label: 'Add opportunity', words: 'new create deal', icon: KanbanSquare, run: () => fill('deal') },
      { label: 'Add company', words: 'new create business', icon: Building2, run: () => fill('company') },
      { label: 'Add task', words: 'new create todo reminder', icon: ListPlus, run: () => enter('task') },
      { label: 'Book appointment', words: 'new schedule meeting calendar', icon: CalendarPlus, run: () => { close(); onBook() } },
      { label: 'Text someone', words: 'send message sms', icon: MessageSquare, run: () => enter('text') },
    ] : []),
    ...(may('calls') ? [{ label: 'Call someone', words: 'phone dial ring', icon: Phone, run: () => enter('call') }] : []),
    ...(may('bulk') ? [{ label: 'Add someone to an automation', words: 'put person cold email sequence outreach', icon: Zap, run: () => enter('automation') }] : []),
    ...(may('automations') ? [{ label: 'New automation', words: 'create make workflow email campaign', icon: Zap, run: () => go('/workflows/new') }] : []),
    { label: 'Switch theme', words: 'dark light mode', icon: SunMoon, run: () => { close(); void fade(() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')) } },
  ]
  // Only owners connect anything.
  const owner = !me || me.role === 'owner'
  const places: Action[] = [
    ...PAGES.filter(([, to]) => RIGHTS.every(([fits, right]) => !fits.test(to) || may(right))).map(([label, to, icon, words = '']) => ({ label, words: `go open ${words}`, icon, run: () => go(to === '/chat' ? chatPath() : to) })),
    ...sectionsFor(me).map(s => ({ label: `Settings: ${s.label}`, words: s.words, icon: Settings, run: () => go(`/settings/${s.key}`) })),
    ...(may('setup') ? [{ label: 'Check a website for texting', words: 'texting approval check a2p 10dlc sms carriers phone companies registration scan', icon: ScanSearch, run: () => go('/sites?check=texting') }] : []),
    ...(states?.ai === 'off' && owner ? [{ label: NEEDS.ai.action, words: 'assistant models key', icon: Settings, run: () => go(NEEDS.ai.to) }] : []),
    ...(owner ? CARDS : []).map(c => ({ label: (states as Record<string, string> | undefined)?.[c.key] === 'off' ? `Connect ${c.name}` : `${c.name} settings`, words: `connect connection ${c.words}`, icon: Settings, run: () => go(cardLink(c.key)) })),
  ]
  // "calendar" is the calendar before it is booking something in it.
  const named = (a: Action) => Number(a.label.toLowerCase().startsWith(needle))
  const mates = needle.length > 1 && !step ? team.filter(p => p.status !== 'left' && p.status !== 'leaving' && hasWords(p.name, needle)).slice(0, 5) : []
  const theirs = (id: string) => `/contacts?${new URLSearchParams({ filters: JSON.stringify({ match: 'all', conditions: [{ field: 'contact.assigned_id', op: 'includes_any', value: [id] }] }) })}`
  const doable = needle ? [...actions, ...places].filter(a => fits(a, needle)).sort((a, b) => named(b) - named(a)).slice(0, 5) : []

  /** Keeps the first row chosen while results come in, unless the arrow keys have been used. */
  const chooseFirst = useCallback(() => {
    if (moved.current) return
    setSelected(list.current?.querySelector('[cmdk-item]:not([data-disabled=true])')?.getAttribute('data-value') ?? '')
    list.current?.scrollTo({ top: 0 })
  }, [])
  const listed = useCallback((complete: boolean) => {
    settled.current = complete
    chooseFirst()
    if (!complete || !hurried.current) return
    hurried.current = false
    list.current?.querySelector<HTMLElement>('[cmdk-item]:not([data-disabled=true])')?.click()
  }, [chooseFirst])
  const person = !!step && step !== 'task'
  useEffect(() => { if (!person) listed(!!step || needle.length < 2 || (paused === needle && !isFetching)) }, [listed, person, step, text, needle, paused, isFetching, data])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !settled.current && !moved.current) { e.preventDefault(); hurried.current = true }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) moved.current = true
    if (step && (e.key === 'Escape' || (e.key === 'Backspace' && !text))) { e.preventDefault(); enter(null) }
  }
  const groups = Object.entries(KINDS).map(([kind, meta]) => ({ kind, ...meta, rows: hits.filter(h => h.type === kind) })).filter(g => g.rows.length)
  const hitGroup = (g: (typeof groups)[number]) => <CommandGroup key={g.kind} heading={g.heading}>{g.rows.map(h => <HitRow key={h.type + h.id} hit={h} onSelect={() => go(h.link, h)} />)}</CommandGroup>
  const recent = needle || step ? [] : readRecent()
  const ask = <Row value="ask" icon={Sparkles} brand onSelect={() => { close(); openAssistant(typed) }}>Ask AI: <Typed>{typed}</Typed></Row>

  return (
    <Command shouldFilter={false} loop value={selected} onValueChange={setSelected} onKeyDown={onKeyDown}>
      <div className="[&_[data-slot=command-input-wrapper]]:h-12">
        {step && <button type="button" onClick={() => enter(null)} className="mx-3 mt-3 -mb-1 flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium"><ArrowLeft className="size-3" />{STEPS[step].title}</button>}
        <CommandInput ref={input} autoFocus data-step={step ?? undefined} placeholder={step ? STEPS[step].placeholder : 'Search or type what you want to do'} value={text} onValueChange={type} />
      </div>
      <CommandList ref={list} className="max-h-[min(26rem,60vh)]">
        {step === 'text' || step === 'call' || step === 'automation' ? <PickPerson step={step} typed={needle} search={paused} close={close} onJoin={onJoin} onResults={listed} />
          : step === 'task' ? <AddTask typed={typed} close={close} open={id => go(`/tasks?open=${id}`)} />
          : !needle ? (
            <>
              {recent.length > 0 && <CommandGroup heading="Recent">{recent.map(h => <HitRow key={h.link} hit={h} icon={h.type === 'contact' ? undefined : History} onSelect={() => go(h.link, h)} />)}</CommandGroup>}
              <CommandGroup heading="Do something">
                {actions.map(a => <Row key={a.label} value={a.label} icon={a.icon} onSelect={a.run}>{a.label}</Row>)}
                {asks && <Row value="ask" icon={Sparkles} brand note={keys('⌘J')} onSelect={() => { close(); openAssistant() }}>Ask AI about this</Row>}
              </CommandGroup>
            </>
          ) : (
            <>
              {groups.filter(g => g.kind === 'contact').map(hitGroup)}
              {mates.length > 0 && <CommandGroup heading="Team">{mates.map(p => <CommandItem key={p.id} value={`mate ${p.id}`} onSelect={() => go(theirs(p.id))} className="h-9 gap-2.5"><PersonAvatar id={p.id} /><span className="max-w-[60%] shrink-0 truncate">{p.name}</span><span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">See {p.id === me?.id ? 'your' : 'their'} contacts</span></CommandItem>)}</CommandGroup>}
              {doable.length > 0 && <CommandGroup heading="Go to or do">{doable.map(a => <Row key={a.label} value={a.label} icon={a.icon} onSelect={a.run}>{a.label}</Row>)}</CommandGroup>}
              {groups.filter(g => g.kind !== 'contact').map(hitGroup)}
              <CommandGroup heading="Use what you typed">
                {asks && QUESTION.test(typed) && ask}
                {typed.length > 1 && <Row value="new-task" icon={ListPlus} onSelect={() => enter('task', typed)}>Add task: <Typed>{typed}</Typed></Row>}
                {typed.length > 1 && !hits.some(h => h.type === 'contact') && <Row value="new-contact" icon={UserRoundPlus} onSelect={() => fill('contact', typedPerson(typed))}>Add contact: <Typed>{typed}</Typed></Row>}
                {asks && !QUESTION.test(typed) && ask}
              </CommandGroup>
            </>
          )}
      </CommandList>
    </Command>
  )
}

/** More of a question than a name, so asking comes first. */
const QUESTION = /\?\s*$|^(who|whose|what|when|where|why|how|which|is|are|am|do|does|did|can|could|should|would|will|show|write|make|find|list|tell|sum|give|help|explain|compare)\s+\S+\s+\S/i
const Typed = ({ children }: { children: ReactNode }) => <span className="truncate text-muted-foreground">{children}</span>
function Row({ icon: Icon, brand, value, onSelect, children, note }: { icon: LucideIcon; brand?: boolean; value: string; onSelect: () => void; children: ReactNode; note?: string }) {
  return <CommandItem data-makes value={value} onSelect={onSelect} className="h-9"><Icon className={brand ? 'text-brand' : undefined} />{children}{note && <span className="ml-auto text-xs text-muted-foreground">{note}</span>}</CommandItem>
}
function HitRow({ hit, icon, onSelect }: { hit: Hit; icon?: LucideIcon; onSelect: () => void }) {
  const Icon = icon ?? KINDS[hit.type].icon
  return (
    <CommandItem value={hit.type + hit.id} onSelect={onSelect} className="h-9 gap-2.5">
      {hit.type === 'contact' || hit.type === 'conversation' ? <ContactAvatar name={hit.title} className="size-5" /> : hit.type === 'agent' ? <AgentMark id={hit.id} /> : <Icon />}
      <span className="max-w-[60%] shrink-0 truncate">{hit.title}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{hit.subtitle}</span>
      {hit.at && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{shortWhen(hit.at)}</span>}
    </CommandItem>
  )
}
const Hint = ({ children }: { children: ReactNode }) => <p className="px-4 py-6 text-center text-muted-foreground">{children}</p>

function PickPerson({ step, typed, search, close, onJoin, onResults }: { step: 'text' | 'call' | 'automation'; typed: string; search: string; close: () => void; onJoin: (person: ContactView) => void; onResults: (complete: boolean) => void }) {
  const { data, isPlaceholderData } = useContactSearch(search)
  // Right after typing, the first row is still someone else. Enter must not call them.
  const settled = search === typed && !isPlaceholderData
  const { call } = usePhone()
  const writeTo = useWriteTo()
  useEffect(() => onResults(settled), [onResults, settled, data])
  const blocked = (c: ContactView) => (step === 'automation' ? (!c.email && !c.phone ? 'No email or phone' : c.dnd.all ? 'Asked not to be contacted' : null) : !c.phone ? 'No phone number' : c.dnd.all || c.dnd[step === 'text' ? 'sms' : 'call'] ? `Asked not to get ${step === 'text' ? 'texts' : 'calls'}` : null)
  if (!data) return null
  if (!data.rows.length) return <Hint>{search ? 'No one found' : 'No contacts yet'}</Hint>
  return (
    <CommandGroup>
      {data.rows.slice(0, 12).map(c => {
        const why = blocked(c)
        return (
          <CommandItem key={c.id} value={c.id} disabled={!!why} className="h-9 gap-2.5" onSelect={() => { if (!settled) return; close(); if (step === 'automation') onJoin(c); else if (step === 'text') void writeTo(c.id, 'sms'); else call({ phone: c.phone!, contactId: c.id, name: c.name }) }}>
            <ContactAvatar name={c.name} className="size-5" /><span className="truncate">{c.name}</span><span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{c.companyName}</span><span className="shrink-0 text-xs text-muted-foreground tabular-nums">{why ?? (step === 'automation' ? c.email ?? phoneText(c.phone) : phoneText(c.phone))}</span>
          </CommandItem>
        )
      })}
    </CommandGroup>
  )
}
function AddTask({ typed, close, open }: { typed: string; close: () => void; open: (id: string) => void }) {
  const save = useMutation({ mutationFn: (dueAt: number | null) => api.post<Task>('/tasks', { title: typed, dueAt }), onSuccess: t => { close(); toast.success('Task added', { description: t.title, action: { label: 'Open', onClick: () => open(t.id) } }) } })
  if (!typed) return <Hint>Type what needs doing, then choose when.</Hint>
  const now = new Date(), at = (day: Date, hours: number, minutes = 0) => set(day, { hours, minutes, seconds: 0, milliseconds: 0 }).getTime()
  const add = (dueAt: number | null) => { if (!save.isPending) save.mutate(dueAt) }
  const choices: [string, number | null][] = [['Today', now.getHours() < 17 ? at(now, 17) : at(now, 23, 59)], ['Tomorrow', at(addDays(now, 1), 9)], ['Next Monday', at(nextMonday(now), 9)], ['No date', null]]
  return <CommandGroup heading="When?">{choices.map(([label, dueAt]) => <Row key={label} value={`due ${label}`} icon={CircleCheckBig} onSelect={() => add(dueAt)} note={dueAt ? format(dueAt, 'EEE, MMM d, h:mm a') : undefined}>{label}</Row>)}</CommandGroup>
}
