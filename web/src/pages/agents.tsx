import { Bot, Check, ChevronDown, LayoutGrid, List, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { EmptyState, Page } from '@/components/app/page'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { AgentCard, AgentRow, CARDS } from '@/features/ai/agent-card'
import { AgentFace } from '@/features/ai/agent-face'
import { KINDS, kindOf, stateOf, type AgentKind } from '@/features/ai/agent-text'
import { useAgents, useAiStatus, useAiConnected } from '@/features/ai/data'
import { NewAgent } from '@/features/ai/new-agent'
import { AiNotice, NOT_CONNECTED } from '@/features/ai/notice'
import { resolve, useModels } from '@/features/models/data'
import { useSearchParams } from '@/hooks/use-search-params'
import { dateTime } from '@/lib/format'
import { usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'

const TYPES = [['', 'All types'], ...(Object.keys(KINDS) as AgentKind[]).map(k => [k, KINDS[k]])] as [string, string][]
const STATUSES: [string, string][] = [['', 'All statuses'], ['on', 'On'], ['off', 'Off'], ['review', 'Waiting for your yes']]

export default function AgentsPage() {
  const { data: agents, error, refetch } = useAgents()
  const connected = useAiConnected(), { data: ai } = useAiStatus(), { state, company, id: model } = resolve(useModels().data, 'smart'), problem = state?.problem
  const [params, setParams] = useSearchParams(), [view, setView, asking] = usePref<'grid' | 'list'>('agents_view', 'grid')
  const [text, setText] = useState(params.get('q') ?? '')
  const set = (patch: Record<string, string | null>) => setParams(old => { const p = new URLSearchParams(old); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true })
  const type = params.get('type') ?? '', status = params.get('status') ?? '', needle = text.trim().toLowerCase()
  const shown = agents?.filter(a => `${a.name} ${a.description ?? ''}`.toLowerCase().includes(needle) && (!type || kindOf(a) === type) && (!status || (status === 'review' ? a.pendingApprovals > 0 : status === 'on' ? a.enabled && stateOf(a) !== null : stateOf(a) === status)))
  const clear = () => { setText(''); set({ q: null, type: null, status: null }) }
  // While they load it looks as if there are some, so nothing moves down once they are here.
  const some = !!agents?.length, bars = some || (!agents && !error)
  return (
    <Page title="AI Agents" count={agents?.length || undefined} actions={bars && <Button size="sm" onClick={() => set({ new: '1' })}><Plus />New agent</Button>} toolbar={bars && (
      <>
        <SearchInput placeholder="Search agents" value={text} onChange={q => { setText(q); set({ q }) }} className="sm:w-52" />
        <Choice label="Type" options={TYPES} value={type} onChange={v => set({ type: v })} />
        <Choice label="Status" options={STATUSES} value={status} onChange={v => set({ status: v })} />
        <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={v => v && setView(v as 'grid' | 'list')} aria-label="View" className="ml-auto">
          <ToggleGroupItem value="grid" aria-label="Cards" title="Cards" className="px-2"><LayoutGrid /></ToggleGroupItem><ToggleGroupItem value="list" aria-label="List" title="List" className="px-2"><List /></ToggleGroupItem>
        </ToggleGroup>
      </>
    )}>
      <div className="@container">
        {connected === false && some && <AiNotice problem={NOT_CONNECTED} use="let agents work. You can set them up already" className={NOTICE} />}
        {connected && ai?.paused && <AiNotice problem={{ code: 'ai_paused', message: '' }} className={NOTICE} />}
        {connected && !ai?.paused && problem && some && <AiNotice problem={{ code: 'ai_limit', message: problem.message + (problem.until ? ` Agents start again ${dateTime(problem.until).replace(/^To/, 'to')}.` : ''), data: { company, model } }} className={NOTICE} />}
        {error && !agents ? <EmptyState icon={Bot} title="Agents did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
          : !agents || asking ? <div className={CARDS}>{[0, 1, 2].map(i => <Skeleton key={i} className="h-62 rounded-xl" />)}</div>
          : !some ? (
            <div className="mx-auto max-w-3xl">
              <div className="mb-4 flex items-end justify-center gap-2.5">{[{ color: 1, face: 1 }, { color: 0, face: 0 }, { color: 3, face: 8 }].map((look, i) => <AgentFace key={i} look={look} className={i === 1 ? 'size-20' : 'size-14'} />)}</div>
              <div className="mx-auto mb-6 max-w-xl text-center"><h2 className="text-lg font-semibold tracking-tight text-balance">Hand over a job you keep repeating</h2><p className="mt-1 text-pretty text-muted-foreground">An agent watches for something, looks things up and gets it done: answering questions, following up, keeping records straight. It asks before it messages anyone, until you say otherwise.</p></div>
              <NewAgent />
            </div>
          ) : !shown?.length ? <EmptyState icon={Search} title="No agent fits that"><Button variant="outline" onClick={clear}>Show all agents</Button></EmptyState>
          : view === 'list' ? <ul className="divide-y rounded-lg border">{shown.map(a => <AgentRow key={a.id} agent={a} />)}</ul>
          : <ul className={CARDS}>{shown.map(a => <AgentCard key={a.id} agent={a} />)}</ul>}
      </div>
      <Dialog open={params.get('new') === '1' && some} onOpenChange={o => set({ new: o ? '1' : null })}>
        <DialogContent className="max-h-[calc(100svh-3rem-var(--room-top))] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>New agent</DialogTitle><DialogDescription>It starts turned off, so you can look it over and test it first.</DialogDescription></DialogHeader>
          <NewAgent />
        </DialogContent>
      </Dialog>
    </Page>
  )
}
const NOTICE = 'mb-5 rounded-lg border px-3.5 py-2.5'
function Choice({ label, options, value, onChange }: { label: string; options: [string, string][]; value: string; onChange: (value: string | null) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" aria-label={label} className={cn('font-normal', value ? 'bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand' : 'text-muted-foreground')}>{options.find(([v]) => v === value)?.[1] ?? options[0][1]}<ChevronDown /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">{options.map(([v, text]) => <DropdownMenuItem key={v} onSelect={() => onChange(v || null)}>{text}{v === value && <Check className="ml-auto" />}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
}
