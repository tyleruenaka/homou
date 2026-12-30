import { useMutation } from '@tanstack/react-query'
import { Plus, Zap } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { DEFAULT_FORM_SETTINGS, type FormSettings, type FormView } from '@shared/forms'
import { FIRST_ID } from '@shared/team'
import type { Workflow } from '@shared/types'
import { newTrigger } from '@shared/workflows'
import { DateTimePicker } from '@/components/app/date-time'
import { TagSelect } from '@/components/app/tags'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { NeedsLine } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { useMay } from '@/features/records/assign'
import { blurOnEnter, Line, Stack } from '@/features/settings/calendar-rows'
import { Group } from '@/features/settings/group'
import { useWorkflows } from '@/features/workflows/data'
import { api } from '@/lib/api'
import { useAccount, useMe, usePipelines } from '@/lib/queries'
import { saveSettings } from './data'
import { asksWho } from './content'

export function FormSettingsTab({ form }: { form: FormView }) {
  const s = form.settings, set = (patch: Partial<FormSettings>) => void saveSettings(form, patch), { data: pipelines = [] } = usePipelines(), me = useMe()
  const stage = s.newDeal && pipelines.some(p => p.stages.some(x => x.id === s.newDeal!.stageId)) ? s.newDeal.stageId : 'none', who = asksWho(form.content)
  return (
    <div className="@container flex flex-col gap-10">
      <Group title="On submission" description={who ? 'Creates a contact, or adds the answers to the one you have.' : 'It has no email or phone field, so no contact is created.'}>
        <div className="flex flex-col gap-5">
          <div className="divide-y rounded-lg border">
            <Line label="In-app notification" text={`With their name and a link to the answers.${me && !me.alone ? ' The assigned person also gets it by email, unless they turned that off.' : ''}`}><Switch aria-label="In-app notification" checked={s.notify} onCheckedChange={notify => set({ notify })} /></Line>
            <Mails value={s.email} onChange={email => set({ email })} />
            {pipelines.length > 0 && (
              <Line label="Add an opportunity" text="In the stage you pick.">
                <Select value={stage} disabled={!who} onValueChange={v => { const p = pipelines.find(x => x.stages.some(y => y.id === v)); set({ newDeal: p ? { pipelineId: p.id, stageId: v } : null }) }}>
                  <SelectTrigger aria-label="Add an opportunity" className="max-w-44 sm:max-w-56"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none">No</SelectItem>{pipelines.map(p => <SelectGroup key={p.id}><SelectLabel>{p.name}</SelectLabel>{p.stages.map(x => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}</SelectGroup>)}</SelectContent>
                </Select>
              </Line>
            )}
          </div>
          <Stack label="Add tags">{id => <TagSelect id={id} value={s.tagIds} onChange={tagIds => set({ tagIds })} placeholder="None" />}</Stack>
        </div>
      </Group>
      <Starts form={form} />
      <Group title="Close date and limits" description="Leave both empty to keep it open.">
        <div className="flex flex-col gap-5">
          <div className="cols-64 gap-5">
            <Stack label="Close date">{() => <DateTimePicker value={s.closesAt} onChange={closesAt => set({ closesAt })} placeholder="Never" />}</Stack>
            <Limit value={s.limit} answers={form.answers} onSave={limit => set({ limit })} />
          </div>
          <Closed value={s.closedText} onSave={closedText => set({ closedText })} />
          <div className="rounded-lg border"><Line label="Limit to one submission per person" text="Blocks a second one from the same browser or email address, or the same phone number if no email is given."><Switch aria-label="Limit to one submission per person" checked={s.once} onCheckedChange={once => set({ once })} /></Line></div>
        </div>
      </Group>
    </div>
  )
}

function Mails({ value, onChange }: { value: boolean | undefined; onChange: (email: boolean) => void }) {
  const { data: account } = useAccount(), me = useMe(), missing = [useNeed('email'), useNeed('your_email')].findIndex(n => n.missing), mine = !me || me.alone || me.id === FIRST_ID
  const label = mine ? 'Email notification' : `Email notification to ${account?.ownerName || 'the owner'}`
  return <Line label={label} text={mine && account?.ownerEmail ? `With all answers, to ${account.ownerEmail}.` : 'With all answers.'}>{missing >= 0 ? <NeedsLine name={missing ? 'your_email' : 'email'} /> : <Switch aria-label={label} checked={value ?? true} onCheckedChange={onChange} />}</Line>
}
function Limit({ value, answers, onSave }: { value: number | null; answers: number; onSave: (value: number | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => { if (draft === null) return; const n = Math.floor(Number(draft)); setDraft(null); if (!draft.trim()) { if (value !== null) onSave(null) } else if (n > 0 && n !== value) onSave(n) }
  return <Stack label="Submission limit" help={value ? `${answers.toLocaleString()} so far` : undefined}>{id => <Input id={id} type="number" min={1} placeholder="No limit" value={draft ?? value ?? ''} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={blurOnEnter} />}</Stack>
}
function Closed({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <Stack label="Closed message" help="Shown after the close date, or once the limit is reached.">{id => <Input id={id} maxLength={300} placeholder={DEFAULT_FORM_SETTINGS.closedText} value={draft ?? value} onChange={e => setDraft(e.target.value)} onBlur={() => { if (draft !== null && draft.trim() !== value) onSave(draft.trim() || DEFAULT_FORM_SETTINGS.closedText); setDraft(null) }} onKeyDown={blurOnEnter} />}</Stack>
}

function Starts({ form }: { form: FormView }) {
  const navigate = useNavigate(), may = useMay()('automations'), { data: all } = useWorkflows()
  const make = useMutation({ mutationFn: () => { const trigger = newTrigger('form_submitted'); return api.post<Workflow>('/workflows', { name: `After "${form.name}"`, graph: { triggers: [{ ...trigger, config: { ...trigger.config, formId: form.id } }], steps: [] } }) }, onSuccess: w => void navigate(`/workflows/${w.id}`) })
  if (!may) return null
  const mine = all?.filter(w => w.draft.triggers.some(t => t.type === 'form_submitted' && (!t.config.formId || [t.config.formId].flat().includes(form.id)))) ?? []
  return (
    <Group title="Automations" description="Triggered by a submission. Reply by email or text, notify a teammate, or follow up a day later.">
      <div className="flex flex-col items-start gap-3">
        {mine.length > 0 && <ul className="w-full divide-y rounded-lg border">{mine.map(w => <li key={w.id} className="relative flex items-center gap-3 px-3.5 py-2.5 hover:bg-muted/40"><Zap className="size-4 shrink-0 text-muted-foreground" /><Link to={`/workflows/${w.id}`} className="min-w-0 flex-1 truncate outline-none after:absolute after:inset-0 focus-visible:underline">{w.name}</Link><span className="shrink-0 text-[13px] text-muted-foreground">{w.status === 'published' ? 'On' : w.status === 'paused' ? 'Paused' : 'Off'}</span></li>)}</ul>}
        <Button variant="outline" size="sm" data-makes disabled={make.isPending} onClick={() => make.mutate()}><Plus />{mine.length ? 'Add another automation' : 'Add an automation'}</Button>
      </div>
    </Group>
  )
}
