import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { AgentView } from '@shared/ai'
import type { SendAs } from '@shared/team'
import type { AgentScope } from '@shared/types'
import { MultiSelect } from '@/components/app/multi-select'
import { Switch } from '@/components/ui/switch'
import { PeopleSelect, PersonAvatar, usePeople } from '@/components/app/person'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SendFrom, useCanPick } from '@/features/phone/numbers'
import { useWorkflows } from '@/features/workflows/data'
import { cn } from '@/lib/utils'
import type { AgentPatch } from './agent-switch'
import { LENGTHS, TONES } from './agent-text'

/** One choice out of a few, side by side, with a line below that says what the chosen one means. */
function Pick<T extends string | null>({ label, options, value, onChange, note }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; note?: ReactNode }) {
  const id = useId()
  return (
    <div>
      <p id={id} className="mb-1.5 text-[13px] font-medium">{label}</p>
      <div role="radiogroup" aria-labelledby={id} className="flex flex-wrap gap-0.5 rounded-lg border p-0.5">
        {options.map(o => <button key={String(o.value)} type="button" role="radio" aria-checked={value === o.value} onClick={() => { if (value !== o.value) onChange(o.value) }} className={cn('h-8 min-w-fit flex-1 rounded-md px-2.5 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50', value === o.value && 'bg-accent font-medium text-foreground')}>{o.label}</button>)}
      </div>
      {note && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">{note}</p>}
    </div>
  )
}

export function AgentVoice({ agent, onChange }: { agent: AgentView; onChange: (patch: AgentPatch) => unknown }) {
  const tone = TONES.find(t => t.value === agent.tone)!, length = LENGTHS.find(l => l.value === agent.length)!, id = useId()
  const { fromNumbers, ...scope } = agent.scope, texts = useCanPick(fromNumbers) && agent.tools.some(t => t.name === 'send_sms' && t.mode !== 'off')
  return (
    <div className="space-y-5">
      <Pick label="Tone" options={TONES} value={agent.tone} onChange={tone => onChange({ tone })} note={tone.value ? tone.example : <>Writes the way you described under <Link to="/settings/business#about" className="font-medium text-foreground underline-offset-4 hover:underline">Your business</Link>.</>} />
      <Pick label="Length" options={LENGTHS} value={agent.length} onChange={length => onChange({ length })} note={length.example} />
      <InTheTeam agent={agent} onChange={onChange} />
      {texts && (scope.sendAs?.kind ?? 'usual') === 'usual' && <div><label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">Send texts from</label><SendFrom key={agent.id} id={id} value={fromNumbers} onChange={next => onChange({ scope: next ? { ...scope, fromNumbers: next } : scope })} /></div>}
    </div>
  )
}

/** Who its messages come from, and who hears when it needs a person. Only with a team. */
function InTheTeam({ agent, onChange }: { agent: AgentView; onChange: (patch: AgentPatch) => unknown }) {
  const { team, callIt } = usePeople(), id = useId(), { sendAs = { kind: 'usual' }, ...scope } = agent.scope, { handTo } = agent
  if (!team.length) return null
  const uses = (...names: string[]) => agent.tools.some(t => names.includes(t.name) && t.mode !== 'off')
  const pick = (v: string) => { const as: SendAs = v === 'assigned' ? { kind: v, otherwise: 'usual' } : { kind: 'member', id: v, otherwise: 'usual' }; void onChange({ scope: v === 'usual' ? scope : { ...scope, sendAs: as } }) }
  return (
    <>
      {uses('send_sms', 'send_email') && (
        <div>
          <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">Its messages come from</label>
          <Select value={sendAs.kind === 'member' ? sendAs.id : sendAs.kind} onValueChange={pick}>
            <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="usual">The number and mailbox they know</SelectItem><SelectItem value="assigned">Whoever has the contact</SelectItem><SelectSeparator />
              {team.filter(p => p.status === 'active' || p.status === 'invited' || (sendAs.kind === 'member' && p.id === sendAs.id)).map(p => <SelectItem key={p.id} value={p.id}><PersonAvatar id={p.id} />{callIt(p.id) === 'You' ? 'You' : p.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {sendAs.kind !== 'usual' && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">With their name, from their number and mailbox. Whoever has none sends the usual way.</p>}
        </div>
      )}
      {uses('notify_owner') && (
        <div>
          <p className="mb-1.5 text-[13px] font-medium">Tells when it needs a person</p>
          <PeopleSelect aria-label="Whom it tells" placeholder="Whoever has the contact" value={handTo?.kind === 'everyone' ? 'everyone' : handTo?.kind === 'members' ? handTo.ids : []} onChange={v => void onChange({ handTo: v === 'everyone' ? { kind: 'everyone' } : v.length ? { kind: 'members', ids: v } : null })} />
        </div>
      )}
    </>
  )
}

const CHANNELS = [{ value: 'all', label: 'Texts and emails' }, { value: 'sms', label: 'Only texts' }, { value: 'email', label: 'Only emails' }] as const
const PEOPLE = [{ value: 'all', label: 'Everyone' }, { value: 'only', label: 'Only replies to email campaigns' }, { value: 'skip', label: 'No replies to email campaigns' }] as const
/** Which messages it takes on. */
export function AgentAnswers({ agent, onChange }: { agent: AgentView; onChange: (patch: AgentPatch) => unknown }) {
  const campaigns = useWorkflows().data?.filter(w => w.campaign), { scope } = agent
  const set = (patch: Partial<AgentScope>) => onChange({ scope: Object.fromEntries(Object.entries({ ...scope, ...patch }).filter(([, v]) => v !== undefined && v !== false)) as AgentScope })
  const people = scope.workflowIds ? 'only' : scope.skipCampaigns ? 'skip' : 'all'
  return (
    <div className="space-y-5">
      <Pick label="Messages" options={[...CHANNELS]} value={scope.channels?.length === 1 ? scope.channels[0] : 'all'} onChange={v => set({ channels: v === 'all' ? undefined : [v] })} />
      <Pick label="People" options={[...PEOPLE]} value={people} onChange={v => set({ workflowIds: v === 'only' ? [] : undefined, skipCampaigns: v === 'skip' })}
        note={people === 'all' ? 'Anyone who writes to you.' : people === 'skip' ? 'Leaves people from your email campaigns to other agents.' : 'People from your email campaigns who wrote back.'} />
      {people === 'only' && !!campaigns?.length && <MultiSelect aria-label="Email campaigns" options={campaigns.map(c => ({ value: c.id, label: c.name }))} value={scope.workflowIds!} onChange={workflowIds => set({ workflowIds })} all={{ label: 'From any email campaign', value: [] }} />}
      <label className="flex items-start gap-3"><Switch className="mt-0.5" checked={!!scope.automatic} onCheckedChange={automatic => set({ automatic })} /><span className="min-w-0"><span className="block font-medium">Take automatic replies too</span><span className="block text-[13px] text-pretty text-muted-foreground">Out-of-office mails and the like. No person wrote them, so most agents should leave them alone.</span></span></label>
    </div>
  )
}
