import { useMutation } from '@tanstack/react-query'
import { ChevronDown, FileSpreadsheet, Sparkles, Users, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import { toast } from 'sonner'
import type { WorkflowDraft } from '@shared/ai'
import type { ModelChoice } from '@shared/models'
import type { SettingsPatch, Workflow, WorkflowGraph } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { TEAM_TEMPLATES, WORKFLOW_TEMPLATES, type WorkflowTemplate } from '@shared/workflow-templates'
import { fromEmails, triggerDef } from '@shared/workflows'
import { Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { useAiConnected } from '@/features/ai/data'
import { AiNotice, asProblem, NOT_CONNECTED } from '@/features/ai/notice'
import { people, useExports } from '@/features/leads/data'
import { ModelPicker } from '@/features/models/picker'
import { AddPeopleDialog } from '@/features/workflows/add-people'
import { useWorkflows } from '@/features/workflows/data'
import { iconOf } from '@/features/workflows/icons'
import { TriggerPicker, triggerFor } from '@/features/workflows/picker'
import { useSearchParams } from '@/hooks/use-search-params'
import { api, qs, showError } from '@/lib/api'
import { useTeam } from '@/lib/queries'
import { cn } from '@/lib/utils'

type Create = { name: string; description?: string; folder?: string; graph?: WorkflowGraph; settings?: SettingsPatch; list?: true }
/** Where it goes on: `at` is what is open there, `notes` what AI has to say about it. */
type Next = { at?: string; notes?: string }
const NEW = 'New automation'
const oneEmail = (): Create => ({ name: NEW, list: true, graph: { triggers: [], steps: fromEmails([{ waitDays: 0, wordings: [{ subject: '', html: '' }] }]) } })

/** A new automation: describe it, a list of people, something happens, or a ready-made one. `?file=` and `?contacts=1` bring people along, the ids of the contacts come in the history state. */
export default function NewAutomationPage() {
  const navigate = useNavigate(), { state } = useLocation(), [params] = useSearchParams(), fileId = params.get('file') ?? undefined, folder = params.get('folder') ?? undefined, contactIds: string[] | undefined = params.get('contacts') ? state?.contactIds : undefined, bring = !!fileId || !!contactIds?.length
  const [picking, setPicking] = useState(false), [more, setMore] = useState(false), [made, setMade] = useState<{ id: string; to: () => void } | null>(null), here = useRef(true), team = useTeam().length > 0
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])

  const create = async (input: Create, { at, notes }: Next = {}) => {
    const w = await api.post<Workflow>('/workflows', { ...input, folder }), go = () => void navigate(`/workflows/${w.id}${at ? `?step=${at}` : ''}`, { state: notes ? { notes } : undefined })
    // AI can take a while. Whoever moved on to something else stays there.
    if (!here.current) toast.success(`"${w.name}" is ready`, { duration: 15_000, action: { label: 'Open', onClick: go } })
    else if (bring) setMade({ id: w.id, to: go })
    else go()
  }
  const start = useMutation({ mutationFn: ({ input, next }: { input: Create; next?: Next }) => create(input, next), onError: showError })
  const begin = (input: Create, next?: Next) => { if (!start.isPending) start.mutate({ input, next }) }
  const onTrigger = (type: string) => { const t = triggerFor(type); setPicking(false); begin({ name: NEW, graph: { triggers: [t], steps: [] } }, triggerDef(t.type)!.config.length ? { at: t.id } : {}) }
  const use = ({ name, description, graph, settings, list }: WorkflowTemplate) => begin({ name, description, graph, settings, list })
  const cards = (some: WorkflowTemplate[]) => <div className="cols-64 gap-3">{some.map(t => <Ready key={t.key} template={t} disabled={start.isPending} onClick={() => use(t)} />)}</div>

  return (
    <Page title={NEW} back={{ to: `/workflows${qs({ folder })}`, label: 'Automations' }}>
      <div className="space-y-8 pb-10">
        {bring && <Brought fileId={fileId} contactIds={contactIds} />}
        <Describe bring={bring} onDraft={({ name, graph, settings, list, notes }) => create({ name, graph, settings, ...(list && { list }) }, { notes: notes || `Read through it${list && !bring ? ', add people' : ''}, then turn it on.` })} />
        <section aria-labelledby="new-starts">
          <h2 id="new-starts" className="text-lg font-semibold tracking-tight">Or choose what starts it</h2>
          <p className="mt-0.5 mb-3 text-muted-foreground">The steps after that are the same for both.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Start main icon={Users} title="A list of people" hint="Your email campaign. Import a CSV or pick contacts. Sends a little each day from your mailboxes." tags={['Mailboxes', 'Daily limits', 'Sending hours', 'Stop on reply']} disabled={start.isPending} onClick={() => begin(oneEmail(), { at: 'send_email_1' })} />
            <Start icon={Zap} title="Something happens" hint="A new lead, a booking, a reply, a deal that moved. Runs right away for that one person." tags={['Contact added', 'Customer replied', 'Appointment booked']} disabled={start.isPending} onClick={() => setPicking(true)} />
          </div>
        </section>
        <section aria-labelledby="new-ready" className="space-y-3">
          <h2 id="new-ready" className="text-[15px] font-semibold tracking-tight">Start from one that works</h2>
          {cards([...(team ? TEAM_TEMPLATES : []), ...WORKFLOW_TEMPLATES.filter(t => !t.more)])}
          {more ? cards(WORKFLOW_TEMPLATES.filter(t => t.more)) : <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" aria-expanded={false} onClick={() => setMore(true)}>Show more</Button>}
        </section>
      </div>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="top-[18%] translate-y-0 gap-0 p-0 sm:max-w-md">
          <DialogHeader className="px-4 pt-4 pb-2"><DialogTitle>What starts it?</DialogTitle><DialogDescription className="sr-only">Pick what has to happen. More can be added later.</DialogDescription></DialogHeader>
          <TriggerPicker onPick={onTrigger} />
        </DialogContent>
      </Dialog>
      {made && <AddPeopleDialog workflowId={made.id} fileId={fileId} contactIds={contactIds} open onOpenChange={open => { if (!open) made.to() }} />}
    </Page>
  )
}

/** Say it in a sentence, and AI builds it. */
function Describe({ bring, onDraft }: { /** The people are picked already. */ bring: boolean; onDraft: (draft: WorkflowDraft) => Promise<void> }) {
  const connected = useAiConnected(), [text, setText] = useState(''), [model, setModel] = useState<ModelChoice>('smart')
  const write = useMutation({ mutationFn: async (model: ModelChoice) => onDraft(await api.post<WorkflowDraft>('/ai/workflow-draft', { model, prompt: `${text.trim()}${bring ? '\n\n(The people are picked already and are added right after this. It is for them, so do not tell the owner to add anyone.)' : ''}` })), onError: () => {} })
  const submit = () => { if (text.trim() && !write.isPending) write.mutate(model) }
  return (
    <form className="max-w-5xl" onSubmit={e => { e.preventDefault(); submit() }}>
      <div className="mb-2 flex items-baseline justify-between gap-3"><label htmlFor="new-say" className="text-lg font-semibold tracking-tight">Describe it</label>{write.isPending ? <p role="status" className="text-[13px] text-muted-foreground">About half a minute</p> : connected && <ModelPicker look="quiet" value={model} onChange={setModel} use="words" className="-my-1.5 -mr-2" />}</div>
      {connected === false ? <AiNotice problem={NOT_CONNECTED} use="build an automation from a sentence" className="rounded-xl border p-3 pl-4" /> : (
        <div className="flex items-start gap-2 rounded-xl border p-3 transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40">
          <Sparkles className="mt-2 size-4 shrink-0 text-brand" />
          <TextareaAutosize id="new-say" autoFocus maxRows={8} value={text} disabled={write.isPending} placeholder="Email 400 startup founders, call the ones who open it" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit() } }}
            className="min-w-0 flex-1 resize-none self-center bg-transparent py-1 outline-none placeholder:text-muted-foreground disabled:opacity-60" />
          <Button size="sm" className="self-end" disabled={!text.trim() || write.isPending}>{write.isPending ? <><Spinner />Building</> : 'Build it'}</Button>
        </div>
      )}
      {write.error && <AiNotice problem={asProblem(write.error)} use="build an automation from a sentence" onRetry={submit} onSwitch={id => { setModel(id); write.mutate(id) }} className="mt-2" />}
    </form>
  )
}

function Start({ icon: Icon, title, hint, tags, main, ...props }: { icon: LucideIcon; title: string; hint: string; tags: string[]; /** The one most people come for. */ main?: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" {...props} className={cn('flex gap-3 rounded-xl border p-4 text-left transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60', main ? 'border-brand bg-brand-soft/40 hover:bg-brand-soft' : 'hover:border-foreground/25 hover:bg-muted/40')}>
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', main ? 'bg-brand text-brand-foreground' : 'bg-muted')}><Icon className="size-4" /></span>
      <span className="min-w-0">
        <span className="block font-medium">{title}</span><span className="block text-[13px] text-pretty text-muted-foreground">{hint}</span>
        <span className="mt-2.5 flex flex-wrap gap-1.5">{tags.map(t => <span key={t} className="rounded-md bg-muted px-1.5 text-xs/5 font-medium text-muted-foreground">{t}</span>)}</span>
      </span>
    </button>
  )
}
function Ready({ template: { icon, name, description }, ...props }: { template: WorkflowTemplate; disabled: boolean; onClick: () => void }) {
  const Icon = iconOf(icon)
  return (
    <button type="button" {...props} className="flex gap-2.5 rounded-xl border p-3 text-left transition-colors outline-none hover:border-foreground/25 hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0"><span className="block text-[13px] font-medium">{name}</span><span className="block text-xs text-pretty text-muted-foreground">{description}</span></span>
    </button>
  )
}

/** Who comes along from another screen, and the shorter way: into one that is there already. */
function Brought({ fileId, contactIds }: { fileId?: string; contactIds?: string[] }) {
  const { rows: files } = useExports(), { data: mine } = useWorkflows(), navigate = useNavigate(), [into, setInto] = useState<WorkflowSummary | null>(null), file = files?.find(f => f.id === fileId)
  /** Added: on to where they are now. Changed their mind: still here. */
  const closed = async () => { if (!into) return; setInto(null); const now = await api.get<WorkflowSummary>(`/workflows/${into.id}`).catch(() => into); if (now.people.total > into.people.total) void navigate(`/workflows/${into.id}?tab=people`) }
  const who: ReactNode = contactIds ? <><b className="font-medium">{people(contactIds.length)}</b> from your contacts</> : file ? <><b className="font-medium">{people(file.rows)}</b> from {file.name}</> : 'The people from your file'
  return (
    <section aria-label="Who goes into it" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-muted/40 p-3 pl-4">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">{contactIds ? <Users className="size-4" /> : <FileSpreadsheet className="size-4" />}</span>
      <div className="min-w-48 flex-1 leading-tight"><p className="truncate" title={file?.name}>{who}</p><p className="mt-0.5 text-[13px] text-muted-foreground">{file?.automations.length ? `Already in ${file.automations.map(w => `"${w.name}"`).join(', ')}. Where else should they go?` : `Where should these people go? ${mine?.length ? 'Into one you have, or into a new one.' : 'Pick what they get.'}`}</p></div>
      {!!mine?.length && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm">Choose one of yours<ChevronDown /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">{mine.map(w => <DropdownMenuItem key={w.id} onSelect={() => setInto(w)}><span className="min-w-0 flex-1 truncate">{w.name}</span><span className="shrink-0 text-xs text-muted-foreground">{w.status === 'published' ? 'On' : w.status === 'paused' ? 'Paused' : w.versionId ? 'Off' : 'Draft'}</span></DropdownMenuItem>)}</DropdownMenuContent>
        </DropdownMenu>
      )}
      <AddPeopleDialog workflowId={into?.id} fileId={fileId} contactIds={contactIds} open={!!into} onOpenChange={open => { if (!open) void closed() }} />
    </section>
  )
}
