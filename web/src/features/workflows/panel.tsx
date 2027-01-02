import { FlaskConical, TriangleAlert, UserPlus, X } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Give } from '@shared/team'
import type { WorkflowStep, WorkflowTrigger } from '@shared/types'
import { fieldsOf, stepDef, visible, type ConfigField } from '@shared/workflows'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { TemplateMenu } from '@/features/conversations/template-menu'
import { WaitingNotes } from '@/features/needs/line'
import { useNeed, useWaiting } from '@/features/needs/use-need'
import { OfferHint } from '@/features/phone/offer-hint'
import { BranchEditor } from './branches'
import { StepIcon, StepMenu, TriggerMenu } from './cards'
import { api, showError } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { useTeam } from '@/lib/queries'
import { useBuilder } from './context'
import { usePreviewContact } from './data'
import { stepTitle } from './describe'
import { EmailPanel } from './email-panel'
import { find, updateStep, updateTrigger } from './graph'
import { stepIcon } from './icons'
import { Conditions, ConfigInput, emptyText, More, Row } from './inputs'
import { StepNeeds, WayTo } from './needs'
import { CALL_TASK_DOES, nameOfTrigger, teamSays } from './picker'
import { TextPreview, TryIt } from './preview'

/** Settings most people never touch. They stay folded away until one of them is changed. */
const MORE = new Set(['model', 'maxWords', 'includeConversation', 'includeNotes', 'includeKnowledge', 'fallback', 'headers', 'priority', 'duplicates', 'ifPassed', 'input', 'deal'])
const folded = (type: string, f: ConfigField) => (type === 'send_sms' && f.key === 'fileIds') || (type === 'notify_me' && ['cc', 'bcc', 'fileIds'].includes(f.key)) || MORE.has(f.key) && !(f.key === 'input' && type !== 'ai_decide')
/** Below the text, where they are found. */
const below = (f: ConfigField) => f.input === 'toggle' || f.key === 'fromNumbers' || f.key === 'about' || f.key === 'askWho'

/** Everything about the selected step or trigger. Changes save by themselves. */
export function ItemPanel() {
  const { graph, selected } = useBuilder()
  const trigger = graph.triggers.find(t => t.id === selected), step = find(graph, selected)?.step
  return trigger ? <TriggerPanel key={trigger.id} trigger={trigger} /> : step?.type === 'send_email' ? <EmailPanel key={step.id} step={step} /> : step ? <StepPanel key={step.id} step={step} /> : null
}
const IN_PLACE = /^(A condition .*has no value yet|Say who goes to|Describe when to pick|The paths must add up)/
/** `noted`: what its text waits for is said below the text. */
function Frame({ icon, title, menu, description, id, fields, noted, children }: { icon: ReactNode; title: ReactNode; menu: ReactNode; description?: string; id: string; fields: ConfigField[]; noted?: boolean; children: ReactNode }) {
  // Blank settings, conditions and paths say so themselves, right where they are.
  const b = useBuilder(), blanks = fields.map(emptyText), problems = b.problems.get(id)?.filter(p => !blanks.includes(p) && !IN_PLACE.test(p) && !(noted && b.ways.get(p) && !b.ways.get(p)!.link)) ?? []
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b py-2.5 pr-2.5 pl-3.5">{icon}<div className="min-w-0 flex-1">{title}</div>{menu}<Button variant="ghost" size="icon-xs" aria-label="Close" className="text-muted-foreground" onClick={() => b.select(null)}><X /></Button></div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {description && <p className="text-[13px] text-pretty text-muted-foreground">{description}</p>}
        {problems.length > 0 && <ul className="space-y-1 rounded-lg bg-warning/10 px-3 py-2 text-[13px]">{problems.map(p => { const way = b.ways.get(p); return <li key={p} className="flex gap-2"><TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /><span className="min-w-0 flex-1">{p}</span>{way && <WayTo {...way} />}</li> })}</ul>}
        {children}
      </div>
    </div>
  )
}

function TestNotification({ stepId, by }: { stepId: string; by: 'email' | 'sms' }) {
  const { workflowId, draft, problems } = useBuilder(), { contact } = usePreviewContact(), need = useNeed(by === 'email' ? 'email' : 'texts'), [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    try { await draft.flush(); const { to } = await api.post<{ to: string }>(`/workflows/${workflowId}/test-notification`, { stepId, contactId: contact?.id }); toast(`Sent to ${by === 'sms' ? phoneText(to) : to}`) } catch (err) { showError(err) }
    setBusy(false)
  }
  return <Button variant="ghost" size="sm" className="-ml-2 font-normal text-muted-foreground" disabled={busy || problems.has(stepId)} onClick={need.or(() => void send())}>{busy ? <Spinner /> : <FlaskConical />}Send me a test</Button>
}

const SKIP_AWAY: ConfigField = { key: 'skipAway', label: 'Leave out who is away', input: 'toggle' }
function StepPanel({ step }: { step: WorkflowStep }) {
  const b = useBuilder(), def = stepDef(step.type), team = useTeam().length > 0, to = step.type === 'assign' ? step.config.to as Give | undefined : undefined
  const set = (patch: Record<string, any>, key?: string) => b.draft.edit(g => updateStep(g, step.id, s => ({ ...s, config: { ...s.config, ...patch } })), key && `${step.id}.${key}`)
  const fields = def ? fieldsOf(def, team).filter(f => visible(f, step.config) && !(f.key === 'onlyFree' && to?.kind === 'nobody')) : [], main = fields.filter(f => !folded(step.type, f)), more = fields.filter(f => folded(step.type, f))
  const [templates, setTemplates] = useState(false), text = step.type === 'send_sms', waiting = useWaiting(text ? step.config.body ?? '' : '')
  const pickTemplate = text && <TemplateMenu channel="sms" open={templates} onOpenChange={setTemplates} onClosed={() => {}} onPick={t => set({ body: t.body })} />
  const by = step.type === 'notify_me' ? step.config.type : undefined, notice: 'email' | 'sms' | undefined = by === 'email' || by === 'sms' ? by : undefined
  const noticeTemplate = notice && <TemplateMenu channel={notice} open={templates} onOpenChange={setTemplates} onClosed={() => {}} onPick={t => set(notice === 'sms' ? { message: t.body } : { html: t.body, ...(t.subject && { subject: t.subject }) })} />
  const input = (f: ConfigField, i: number) => <ConfigInput key={f.key} field={f} config={step.config} set={set} at={{ stepId: step.id }} action={(['html', 'message'].includes(f.key) && noticeTemplate) || (i ? undefined : pickTemplate || undefined)} />
  return (
    <Frame id={step.id} fields={fields} noted={text} icon={<StepIcon type={step.type} icon={stepIcon(step)} />} menu={<StepMenu step={step} />} description={text ? undefined : `${(teamSays(step, team) ?? (step.type === 'create_task' && step.config.type === 'call' ? CALL_TASK_DOES : def?.description)) ?? 'This step is no longer supported.'}.`.replace('..', '.')}
      title={<Input aria-label="Step name" value={step.name ?? ''} placeholder={stepTitle(step, b.graph, b.names)} maxLength={120} onChange={e => b.draft.edit(g => updateStep(g, step.id, s => ({ ...s, name: e.target.value || undefined })), `${step.id}.name`)} className="h-7 border-transparent bg-transparent px-1.5 font-medium shadow-none placeholder:text-foreground hover:border-input not-focus:truncate dark:bg-transparent" />}>
      {step.disabled && <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-[13px]"><span className="text-muted-foreground">Turned off. People skip it.</span><Button variant="outline" size="xs" onClick={() => b.toggle(step.id)}>Turn on</Button></div>}
      <StepNeeds step={step} />
      {main.map((f, i) => (text && below(f) ? null : input(f, i)))}
      <WaitingNotes names={waiting} />
      {def?.branching && <BranchEditor step={step} />}
      {text && <TextPreview step={step} />}
      {text && main.map((f, i) => below(f) && <Fragment key={f.key}>{input(f, i)}{f.key === 'about' && <OfferHint text={step.config.body ?? ''} offer={step.config.about === 'offer'} onMark={() => set({ about: 'offer' })} />}</Fragment>)}
      {def?.ai && <TryIt step={step} />}
      {notice && <TestNotification stepId={step.id} by={notice} />}
      {more.length > 0 && (
        <More startOpen={more.some(f => JSON.stringify(step.config[f.key] ?? f.default ?? '') !== JSON.stringify(f.default ?? '')) || (to?.kind === 'shared' && !to.skipAway)}>
          {to?.kind === 'shared' && <ConfigInput field={SKIP_AWAY} config={{ skipAway: to.skipAway }} set={p => set({ to: { ...to, ...p } })} at={{ stepId: step.id }} />}
          {to?.kind === 'shared' && to.skipAway && <p className="-mt-3 text-xs text-pretty text-muted-foreground">Days off, away, and outside their hours. When nobody is there, whoever is next still gets it.</p>}
          {more.map((f, i) => input(f, i + 1))}
        </More>
      )}
    </Frame>
  )
}

function TriggerPanel({ trigger }: { trigger: WorkflowTrigger }) {
  const b = useBuilder(), def = nameOfTrigger(trigger), team = useTeam().length > 0, fields = def ? fieldsOf({ type: trigger.type, config: def.config }, team) : []
  const set = (patch: Record<string, any>, key?: string) => b.draft.edit(g => updateTrigger(g, trigger.id, t => ({ ...t, config: { ...t.config, ...patch } })), key && `${trigger.id}.${key}`)
  const someone = trigger.type !== 'schedule' || trigger.config.smartListId
  return (
    <Frame id={trigger.id} fields={fields} icon={<StepIcon type={trigger.type} trigger />} menu={<TriggerMenu trigger={trigger} />} description={`Starts it ${(def?.description ?? '').replace(/^(When|On|Before|After|Only|Every)/, w => w.toLowerCase())}.`} title={<p className="truncate px-1.5 font-medium">{def?.label ?? trigger.type}</p>}>
      {fields.filter(f => visible(f, trigger.config)).map(f => <ConfigInput key={f.key} field={f} config={trigger.config} set={set} at={{ triggerId: trigger.id }} />)}
      {trigger.type === 'manual' && <Button variant="outline" size="sm" onClick={b.addPeople}><UserPlus />Add people</Button>}
      {trigger.type !== 'manual' && someone && (
        <Row label="Only if" help={trigger.filters?.conditions.length ? undefined : 'Leave empty to start for everyone.'}>
          <Conditions value={trigger.filters} at={{ triggerId: trigger.id }} onChange={v => b.draft.edit(g => updateTrigger(g, trigger.id, t => ({ ...t, filters: v as WorkflowTrigger['filters'] })), `${trigger.id}.filters`)} />
        </Row>
      )}
    </Frame>
  )
}
