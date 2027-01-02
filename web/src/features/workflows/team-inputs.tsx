import { useState, type ReactNode } from 'react'
import { sendsAs } from '@shared/campaigns'
import { FIRST_ID, type Give, type SendAs, type Who } from '@shared/team'
import type { EmailSettings } from '@shared/types'
import { PeopleSelect, PeopleShare, PersonPicker, usePeople } from '@/components/app/person'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SendFrom, useCanPick } from '@/features/phone/numbers'
import { useFields, useMailboxes, useMe, useTeam } from '@/lib/queries'
import { useBuilder } from './context'
import { scopesFor, useWorkflow } from './data'

type Option = { value: string; label: string }
export function Options({ id, value, options, onChange, placeholder = 'Choose', 'aria-label': label }: { id?: string; value: string | undefined; options: Option[]; onChange: (value: string) => void; placeholder?: string; 'aria-label'?: string }) {
  return (
    <Select value={value ?? ''} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label={label} className="w-full"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent position="popper"><SelectGroup>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
  )
}
const FIELD = 'field:'
/** Own fields that hold a teammate, such as "Account manager". */
function useTeammateFields(stepId: string | undefined): Option[] {
  const { graph } = useBuilder(), { data = [] } = useFields(), deals = scopesFor(graph, { stepId }).includes('opportunity')
  return data.filter(f => f.type === 'member' && (f.object === 'contact' || (f.object === 'opportunity' && deals))).map(f => ({ value: `${FIELD}${f.object}.${f.key}`, label: f.name }))
}

/** `one`: a single person. Left out, that is the assigned one. Several from before there was a team are whoever made the automation. */
/** `none`: it can also be nobody at all. */
export function WhoInput({ id, value, onChange, one, none, stepId, custom }: { id?: string; value: Who | undefined; onChange: (who: Who | undefined) => void; one?: boolean; none?: boolean; stepId?: string; custom?: { label: string; on: boolean; pick: () => void } }) {
  const { graph, workflowId } = useBuilder(), scopes = scopesFor(graph, { stepId }), fields = useTeammateFields(stepId), { data: workflow } = useWorkflow(workflowId), alone = !useTeam().length, now: Who = value ?? (one ? { kind: 'assigned' } : { kind: 'members', ids: [workflow?.memberId ?? FIRST_ID] })
  const options: Option[] = [
    ...(none ? [{ value: 'none', label: 'Nobody' }] : []), { value: 'assigned', label: 'The assigned person' }, { value: 'members', label: alone ? 'You' : one ? 'A teammate' : 'Certain teammates' },
    ...(scopes.includes('opportunity') ? [{ value: 'deal', label: 'The person of the opportunity' }] : []), ...(scopes.includes('appointment') && !alone ? [{ value: 'host', label: 'The person of the meeting' }] : []),
    ...fields, ...(one ? [] : [{ value: 'followers', label: 'Followers' }, { value: 'admins', label: 'Admins' }]), ...(custom ? [{ value: 'custom', label: custom.label }] : []),
  ]
  const pick = (v: string) => v === 'custom' ? custom!.pick() : onChange(v === 'none' ? undefined : v.startsWith(FIELD) ? { kind: 'field', path: v.slice(FIELD.length) } : v === 'members' ? { kind: 'members', ids: alone ? [FIRST_ID] : [] } : { kind: v as 'assigned' })
  if (custom?.on || (none && !value)) return <Options id={id} value={custom?.on ? 'custom' : 'none'} options={options} onChange={pick} />
  return (
    <div className="space-y-2">
      <Options id={id} value={now.kind === 'field' ? FIELD + now.path : now.kind === 'everyone' ? 'members' : now.kind} options={options} onChange={pick} />
      {one && !alone && now.kind === 'members' && <PersonPicker value={now.ids[0]} nobody={false} onChange={who => who && onChange({ kind: 'members', ids: [who] })} />}
      {!one && (now.kind === 'members' || now.kind === 'everyone') && <PeopleSelect value={now.kind === 'members' ? now.ids : 'everyone'} onChange={ids => onChange(ids === 'everyone' ? { kind: 'everyone' } : { kind: 'members', ids })} />}
    </div>
  )
}

export function NotifyTo({ id, config, set, stepId }: { id?: string; config: Record<string, any>; set: (patch: Record<string, any>) => void; stepId?: string }) {
  const alone = !useTeam().length, label = { email: 'Custom email', sms: 'Custom number' }[config.type as string], custom = label ? { label, on: !!config.custom, pick: () => set({ custom: true }) } : undefined
  if (alone) return <Options id={id} value={config.custom ? 'custom' : 'you'} options={[{ value: 'you', label: 'You' }, ...(label ? [{ value: 'custom', label }] : [])]} onChange={v => set({ custom: v === 'custom' || undefined })} />
  return <WhoInput id={id} value={config.to} onChange={to => set({ to, custom: undefined })} stepId={stepId} custom={custom} />
}

export function GiveInput({ id, value: v, onChange, stepId }: { id?: string; value: Give | undefined; onChange: (to: Give) => void; stepId?: string }) {
  const { graph } = useBuilder(), fields = useTeammateFields(stepId), alone = !useTeam().length, calls = !alone && graph.triggers.some(t => t.type === 'call_ended')
  const options: Option[] = [...(alone ? [] : [{ value: 'shared', label: 'Several, shared out' }]), { value: 'member', label: alone ? 'You' : 'A teammate' }, ...(calls ? [{ value: `${FIELD}call.answered_by`, label: 'Whoever took the call' }] : []), ...fields, { value: 'nobody', label: 'Nobody' }]
  const pick = (kind: string) => onChange(kind.startsWith(FIELD) ? { kind: 'field', path: kind.slice(FIELD.length) } : kind === 'shared' ? { kind, people: 'everyone', skipAway: true } : kind === 'member' ? { kind, id: alone ? FIRST_ID : '' } : { kind: 'nobody' })
  return (
    <div className="space-y-2">
      <Options id={id} value={v?.kind === 'field' ? FIELD + v.path : v?.kind} options={options} onChange={pick} />
      {v?.kind === 'member' && !alone && <PersonPicker value={v.id || undefined} nobody={false} onChange={who => who && onChange({ kind: 'member', id: who })} />}
      {v?.kind === 'shared' && <><PeopleShare value={v.people} onChange={people => onChange({ ...v, people })} />{v.people === 'everyone' && <p className="text-[13px] text-pretty text-muted-foreground">They take turns. Whoever joins later is in it by themselves.</p>}</>}
    </div>
  )
}

// ---- In whose name ----

/** Whom somebody may have it send as. Only admins use the number or the mailbox of a colleague. */
function useAs() { const me = useMe(); return { mine: me?.id ?? '', anyone: me?.role !== 'member' } }
/** What happens for whoever has nobody. */
function Otherwise({ value, usual, onChange }: { value: 'usual' | 'skip' | { id: string }; usual: string; onChange: (v: 'usual' | 'skip' | { id: string }) => void }) {
  const { mine, anyone } = useAs(), kind = typeof value === 'object' ? 'member' : value
  return (
    <div className="space-y-1.5">
      <Label className="h-5">If nobody is assigned</Label>
      <Options aria-label="If nobody is assigned" value={kind} options={[{ value: 'usual', label: usual }, { value: 'member', label: anyone ? 'Send as a teammate' : 'Send as you' }, { value: 'skip', label: 'Do not send it' }]} onChange={v => onChange(v === 'member' ? { id: mine } : v as 'usual' | 'skip')} />
      {typeof value === 'object' && anyone && <PersonPicker value={value.id} nobody={false} onChange={id => id && onChange({ id })} />}
    </div>
  )
}
/** A text: from the number they know, from a teammate's, or from certain ones. */
export function TextFrom({ id, value, numbers, onChange }: { id?: string; value: SendAs | undefined; numbers: string[] | undefined; onChange: (patch: { sendAs?: SendAs; fromNumbers?: string[] }) => void }) {
  const { mine, anyone } = useAs(), canPick = useCanPick(numbers), [certain, setCertain] = useState(!!numbers?.length), kind = value && value.kind !== 'usual' ? value.kind : numbers?.length || certain ? 'numbers' : 'usual'
  const pick = (v: string) => { setCertain(v === 'numbers'); onChange({ sendAs: v === 'assigned' ? { kind: 'assigned', otherwise: 'usual' } : v === 'member' ? { kind: 'member', id: mine, otherwise: 'usual' } : undefined, fromNumbers: undefined }) }
  return (
    <div className="space-y-2">
      <Options id={id} value={kind} onChange={pick} options={[{ value: 'usual', label: 'The number they know' }, { value: 'assigned', label: 'The assigned person' }, { value: 'member', label: anyone ? 'A teammate' : 'You' }, ...(canPick || kind === 'numbers' ? [{ value: 'numbers', label: 'Certain numbers' }] : [])]} />
      {value?.kind === 'member' && anyone && <PersonPicker value={value.id} nobody={false} onChange={id => id && onChange({ sendAs: { ...value, id } })} />}
      {kind === 'numbers' && <SendFrom value={numbers} onChange={fromNumbers => onChange({ fromNumbers })} />}
      {value?.kind === 'assigned' && <div className="pt-3"><Otherwise value={value.otherwise} usual="Use the number they know" onChange={otherwise => onChange({ sendAs: { kind: 'assigned', otherwise } })} /></div>}
    </div>
  )
}
/** The emails of an automation: from the mailboxes that were picked, or from those of teammates. `children` is where mailboxes are picked. */
export function EmailFrom({ email, onChange, children }: { email: Partial<EmailSettings>; onChange: (sendAs: SendAs) => void; children: ReactNode }) {
  const { mine, anyone } = useAs(), { team, callIt } = usePeople(), { data: boxes = [] } = useMailboxes(), as = sendsAs(email), kind = as?.kind ?? 'usual'
  if (!team.length) return children
  const without = team.filter(p => (p.status === 'active' || p.status === 'invited') && !boxes.some(m => m.memberId === p.id)), pick = (v: string) => onChange(v === 'assigned' ? { kind: 'assigned', otherwise: 'usual' } : v === 'member' ? { kind: 'member', id: mine, otherwise: 'usual' } : { kind: 'usual' })
  const options: [string, string, string?][] = [['usual', 'These mailboxes'], ['assigned', 'The assigned person', 'From their own mailbox and in their name. One person keeps hearing from the same one.'], ['member', anyone ? 'A teammate' : 'You']]
  return (
    <div className="space-y-5">
      <RadioGroup value={kind} onValueChange={pick} aria-label="Send emails from" className="gap-2.5">
        {options.map(([v, label, note]) => <div key={v} className="flex items-start gap-2.5"><RadioGroupItem id={`from-${v}`} value={v} className="mt-0.5" /><label htmlFor={`from-${v}`} className="leading-snug">{label}{note && <span className="block text-[13px] text-pretty text-muted-foreground">{note}</span>}</label></div>)}
      </RadioGroup>
      {!as && children}
      {as?.kind === 'member' && anyone && <div className="max-w-sm"><PersonPicker value={as.id} nobody={false} onChange={id => id && onChange({ ...as, id })} /></div>}
      {as?.kind === 'assigned' && <div className="max-w-sm"><Otherwise value={as.otherwise} usual="Use the mailbox they know" onChange={otherwise => onChange({ kind: 'assigned', otherwise })} /></div>}
      {as && without.some(p => as.kind === 'assigned' || p.id === as.id) && <p className="text-[13px] text-pretty text-muted-foreground">{as.kind === 'assigned' ? `Without a mailbox of their own: ${new Intl.ListFormat('en').format(without.map(p => callIt(p.id)).filter(Boolean))}. ${as.otherwise === 'skip' ? 'Their people get no email.' : 'For their people it is as if nobody was assigned.'}` : `${callIt(as.id)} ${callIt(as.id) === 'You' ? 'have' : 'has'} no mailbox yet, so emails come from the mailbox people know.`}</p>}
    </div>
  )
}
