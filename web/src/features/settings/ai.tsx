import { useQueryClient } from '@tanstack/react-query'
import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { AiStatus } from '@shared/ai'
import { COMPANIES, COMPANY } from '@shared/models'
import { FieldInput } from '@/components/app/field-input'
import { PersonAvatar, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { STATUS, SUGGEST_MODES, usd, useAiStatus, useSuggestMode, type SuggestMode } from '@/features/ai/data'
import { AiNotice, NOT_CONNECTED } from '@/features/ai/notice'
import { UseInstead } from '@/features/models/instead'
import { choose, connected, resolve, useModels } from '@/features/models/data'
import { CONNECT_AI, DefaultPicker } from '@/features/models/picker'
import { api, showError } from '@/lib/api'

/** Everything about AI that is not about one company: which model does what, the limit, and how it behaves. */
export function AiSettings() {
  const qc = useQueryClient(), { data: ai, error, refetch } = useAiStatus(), { data: view } = useModels()
  const [suggest, setSuggest] = useSuggestMode()
  if (error && !ai) return <div className="flex items-center gap-3"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
  if (!ai || !view) return <div className="space-y-6" role="status" aria-label="Loading"><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-12" /></div>
  const save = (patch: Partial<Pick<AiStatus, 'paused' | 'monthlyCapUsd' | 'disclosure'>>) => {
    qc.setQueryData<AiStatus>(STATUS, s => s && { ...s, ...patch })
    api.patch('/ai/settings', patch).catch(err => { showError(err); void qc.invalidateQueries({ queryKey: STATUS }) })
  }
  if (!connected(view).length) return <AiNotice problem={NOT_CONNECTED} use="write for you, answer people and run agents" className="rounded-lg border p-4" />
  const now = resolve(view, 'smart')
  return (
    <div className="divide-y *:py-6 *:first:pt-0">
      <section className={PAIRS}>
{(now.gone || now.state?.problem) && <div role="alert" className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-destructive/10 px-3 py-2.5"><p className="min-w-48 flex-1 text-pretty">{now.gone ? `${now.name} is not offered any more, so everything that uses your default has stopped. Choose another model.` : now.state!.problem!.message}</p><UseInstead code={now.gone ? 'model_gone' : 'ai_limit'} data={{ company: now.company, model: now.id }} /></div>}
        <Choice label="Default model" hint="For chats, agents, writing, dashboards and automations, unless you choose another one there."><DefaultPicker tier="smart" aria-label="Default model" onPick={smart => void choose({ smart })} /></Choice>
        <Choice label="For quick jobs" hint="For small things that happen often, such as briefs, chat names and reading replies. A cheap one is good enough."><DefaultPicker tier="fast" aria-label="Model for quick jobs" onPick={fast => void choose({ fast })} /></Choice>
        <p className="col-span-full text-[13px] text-pretty text-muted-foreground">Connected: {connected(view).map(c => COMPANY[c.key].name).join(', ')}. <Link to={CONNECT_AI} className="font-medium text-foreground underline-offset-4 hover:underline">{connected(view).length < COMPANIES.length ? 'Connect another AI' : 'Change them'}</Link></p>
        {ai.people.length > 0 && !connected(view).some(c => c.mode !== 'signin') && <p className="col-span-full rounded-md bg-muted px-3 py-2.5 text-[13px] text-pretty">Your teammates have no AI yet. Your own plan may only work for you, so what they ask and make needs an API key, of any AI company. <Link to={CONNECT_AI} className="font-medium underline-offset-4 hover:underline">Add an API key</Link></p>}
      </section>
      <section className={PAIRS}>
        <Row label="Pause all AI" hint={ai.paused ? 'Nothing uses AI until you turn this off. AI steps in automations wait. Agents skip what happens meanwhile.' : 'Stops everything that uses AI at once, agents included.'}>{(id, hint) => <Switch id={id} aria-describedby={hint} checked={ai.paused} onCheckedChange={paused => save({ paused })} />}</Row>
        <Spending ai={ai} onSave={monthlyCapUsd => save({ monthlyCapUsd })}>{connected(view).filter(c => c.spentThisMonthUsd > 0).map(c => <li key={c.key} className="flex justify-between gap-4"><span>{COMPANY[c.key].name}</span><span className="tabular-nums">{usd(c.spentThisMonthUsd)}</span></li>)}</Spending>
        {ai.people.length > 0 && <Teammates people={ai.people} />}
      </section>
      <section className={PAIRS}>
        <Row label="Suggested replies" hint={SUGGEST_MODES.find(m => m.value === suggest)!.hint}>
          {(id, hint) => <Select value={suggest} onValueChange={v => setSuggest(v as SuggestMode)}><SelectTrigger id={id} aria-describedby={hint} className="w-36"><SelectValue /></SelectTrigger><SelectContent align="end">{SUGGEST_MODES.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent></Select>}
        </Row>
        <div className="space-y-1.5">
          <label htmlFor="ai-disclosure" className="block font-medium">Tell people when AI wrote it</label>
          <FieldInput id="ai-disclosure" kind="text" value={ai.disclosure} placeholder="Leave empty to add nothing" onChange={v => save({ disclosure: v ?? '' })} />
          <p className="text-[13px] text-pretty text-muted-foreground">Added once per person, to the first message an agent sends without your yes. Never added to messages you approve or send yourself. What AI knows about your business is under <Link to="/settings/knowledge" className="text-foreground underline-offset-4 hover:underline">Company knowledge</Link>.</p>
        </div>
      </section>
    </div>
  )
}
const PAIRS = 'grid items-start gap-x-16 gap-y-6 @7xl:grid-cols-2'
const Choice = ({ label, hint, children }: { label: string; hint: string; children: ReactNode }) => (
  <div className="grid gap-x-8 gap-y-2 @xl:grid-cols-[minmax(0,1fr)_17rem] @xl:items-start"><div><p className="font-medium">{label}</p><p className="text-[13px] text-pretty text-muted-foreground">{hint}</p></div>{children}</div>
)
function Row({ label, hint, children }: { label: string; hint: ReactNode; children: (id: string, hint: string) => ReactNode }) {
  const id = useId()
  return <div className="flex items-start gap-4"><div className="min-w-0 flex-1"><label htmlFor={id} className="font-medium">{label}</label><p id={`${id}-hint`} className="text-[13px] text-pretty text-muted-foreground">{hint}</p></div><div className="mt-0.5 shrink-0">{children(id, `${id}-hint`)}</div></div>
}
/** What each teammate used of it. Their limit is on the Team page, with what else they may do. */
function Teammates({ people }: { people: AiStatus['people'] }) {
  const { nameOf } = usePeople()
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-4"><div className="min-w-0 flex-1"><p className="font-medium">Teammates</p><p className="text-[13px] text-pretty text-muted-foreground">What they asked and what their agents and automations did this month. Each can have a limit of their own.</p></div><Button asChild size="sm" variant="outline"><Link to="/settings/team">Set limits</Link></Button></div>
      <ul className="space-y-1.5">{people.map(p => <li key={p.id} className="flex items-center gap-2.5"><PersonAvatar id={p.id} /><span className="min-w-0 flex-1 truncate">{nameOf(p.id)}</span><span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{usd(p.spentUsd)}{p.capUsd !== null && ` of ${usd(p.capUsd)}`}</span></li>)}</ul>
    </div>
  )
}
/** `children`: what each company got of it, once there is more than one. */
function Spending({ ai, onSave, children }: { ai: AiStatus; onSave: (usd: number) => void; children: ReactNode[] }) {
  const id = useId(), { spentThisMonthUsd: spent, monthlyCapUsd: cap } = ai, share = cap ? Math.min(100, (spent / cap) * 100) : 0
  return (
    <div className="space-y-2">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1"><p className="font-medium">Spent this month</p><p className="text-[13px] text-pretty text-muted-foreground">{cap ? 'AI stops when it reaches your limit, and starts again next month. 0 means no limit.' : 'There is no limit. AI keeps going whatever it costs.'} What runs on a plan you already pay for is not counted.</p></div>
        <label htmlFor={id} className="mt-1.5 shrink-0 text-[13px] text-muted-foreground">Limit $</label>
        <FieldInput id={id} kind="number" value={cap} onChange={v => onSave(Math.max(0, Number(v) || 0))} className="w-20 shrink-0" />
      </div>
      <div className="flex items-center gap-3">{cap > 0 && <Progress value={share} aria-label="Spent of the limit" className="h-1.5 bg-muted" />}<span className="shrink-0 text-[13px] tabular-nums">{usd(spent)}{cap ? ` of ${usd(cap)}` : ''}</span></div>
      {children.length > 1 && <ul className="space-y-0.5 pt-1 text-[13px] text-muted-foreground">{children}</ul>}
    </div>
  )
}
