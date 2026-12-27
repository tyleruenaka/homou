import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import parsePhoneNumber from 'libphonenumber-js'
import { X } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { FIRST_ID, isPhone, readPhone, type Me, type Ring, type TeamSettings } from '@shared/team'
import type { PhoneLine, PhoneStatus } from '@shared/views'
import { FieldInput } from '@/components/app/field-input'
import { PeopleSelect, PersonAvatar, usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { HoursField } from '@/features/team/hours'
import { api, showError } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { ME, queryClient, useMe } from '@/lib/queries'
import { useChange, usePhoneStatus } from './phone'

export const SECOND_CALL = 'Twilio charges for this second call too, usually 1 to 2 cents a minute.'
type How = 'one' | 'then' | 'together' | 'turns' | 'phone' | 'voicemail'
type Patch = { ring?: Ring | null; toVoicemail?: boolean }
type Save = Pick<UseMutationResult<PhoneStatus, Error, Patch>, 'mutate' | 'isPending' | 'variables'>
/** Twilio rings ten at once, and nobody waits longer than for five in a row. */
const AT_ONCE = 10, IN_ROW = 5
const only = (group: Ring[number] | undefined, id: string) => Array.isArray(group) && group.length === 1 && group[0] === id
type When = 'with' | 'after' | 'only'
export function apart(ring: Ring | null | undefined): { people: Ring | null; phone: string | null; when: When } {
  const group = ring?.find(g => g !== 'everyone' && g.some(isPhone)) as string[] | undefined
  if (!ring || !group) return { people: ring ?? null, phone: null, when: 'after' }
  const people = ring.map(g => (g === 'everyone' ? g : g.filter(id => !isPhone(id)))).filter(g => g.length)
  return { people: people.length ? people : null, phone: group.find(isPhone)!, when: !people.length ? 'only' : group.length > 1 ? 'with' : 'after' }
}
const fitsNextTo = (first: Ring[number]) => first !== 'everyone' && first.length < AT_ONCE
export function withPhone(people: Ring, phone: string, when: When): Ring {
  if (when === 'only') return [[phone]]
  const [first, ...rest] = people
  return when === 'with' && fitsNextTo(first) ? [[...first, phone], ...rest] : [...people.slice(0, IN_ROW - 1), [phone]]
}
/** What the saved plan is called on the screen. `home`: who rings when nobody said anything. */
export function howOf({ toVoicemail, ring: plan, memberId }: Pick<PhoneLine, 'toVoicemail' | 'ring' | 'memberId'>, home: string): How {
  const { people: ring, phone } = apart(plan)
  if (toVoicemail) return 'voicemail'
  if (!ring) return phone ? 'phone' : 'one'
  if (phone && ring.length === 1 && only(ring[0], home)) return 'one'
  if (ring.length === 1) return 'together'
  return memberId && ring.length === 2 && only(ring[0], home) ? 'then' : 'turns'
}
const listOf = (ring: Ring) => [...new Set(ring.flatMap(g => (g === 'everyone' ? [] : g)))]

const asked = (save: Save) => (save.isPending ? apart(save.variables?.ring).phone : null)

const whole = (text: string | null | undefined) => { const number = text ? parsePhoneNumber(text, 'US') : undefined; return number?.isPossible() ? number.number : null }
const NINE_TO_FIVE = [{ start: '09:00', end: '17:00' }]
function OtherPhone({ entry, saved, many, disabled, onSave }: { entry: string | null; saved: boolean; many: boolean; disabled: boolean; onSave: (entry: string) => void }) {
  const id = useId(), me = useMe(), { by, callIt } = usePeople(), [typed, setTyped] = useState<string | null>(null), { phone, hoursOf } = readPhone(entry ?? ''), mine = !!me && hoursOf === me.id
  const change = useMutation({ mutationFn: (hours: Me['hours']) => api.patch<Me>('/me', { hours }), onSuccess: now => queryClient.setQueryData(ME.queryKey, now), onError: showError })
  const take = (text: string | null) => { const number = whole(text); setTyped(text); if (number) onSave(hoursOf ? `${number}@${hoursOf}` : number); else if (text) toast.error('That is not a whole phone number') }
  const ringIn = (on: boolean) => {
    const save = () => onSave(on ? `${phone}@${me!.id}` : phone)
    if (on && !me!.hours) change.mutate({ mon: NINE_TO_FIVE, tue: NINE_TO_FIVE, wed: NINE_TO_FIVE, thu: NINE_TO_FIVE, fri: NINE_TO_FIVE }, { onSuccess: save }); else save()
  }
  return (
    <>
      <div>
        <label htmlFor={id} className="mb-1.5 block text-[13px] text-muted-foreground">The other phone</label>
        <FieldInput id={id} kind="phone" value={typed ?? phoneText(phone || me?.phone)} placeholder="(415) 555-0123" onChange={take} className="bg-background tabular-nums" />
        <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">{saved ? `Whoever answers it presses 1 to take the call. It also rings while the CRM is closed. ${SECOND_CALL}` : 'Type the number that should ring. Until then it stays as it was.'}</p>
      </div>
      {phone && me && (
        <div>
          <div className="flex items-center justify-between gap-4">
            <label htmlFor={`${id}-hours`} className="text-[13px]">Only in {!hoursOf || mine ? 'my hours' : by(hoursOf) ? `${callIt(hoursOf)}'s hours` : 'the hours of a teammate'}</label>
            <Switch id={`${id}-hours`} checked={!!hoursOf} disabled={disabled || change.isPending} onCheckedChange={ringIn} />
          </div>
          {!hoursOf && <p className="mt-1 text-[13px] text-pretty text-muted-foreground">Off, so it rings there at any time of day.</p>}
          {mine && <div className="mt-2"><HoursField value={me.hours} onChange={hours => change.mutate(hours)} /></div>}
          {hoursOf && (!mine || me.hours) && <p className="mt-1.5 text-[13px] text-pretty text-muted-foreground">Outside of them that phone stays quiet, also when this computer is off.{mine && (many || !me.alone) && ` ${me.alone ? 'You have the same hours for every number.' : 'They are the ones under My profile.'}`}</p>}
        </div>
      )}
    </>
  )
}

export function WhereItRings({ line: l, id, many, save }: { line: PhoneLine; id: string; many: boolean; save: Save }) {
  const me = useMe(), { phone, when } = apart(l.ring), saved = l.toVoicemail ? 'voicemail' : phone ? when : 'here'
  const [wanted, setWanted] = useState<typeof saved | null>(null), now = wanted ?? saved, other = now === 'here' || now === 'voicemail' ? null : now
  const send = (patch: Patch) => save.mutate({ ...patch, ...(l.toVoicemail && !patch.toVoicemail && { toVoicemail: false }) }, { onSuccess: () => setWanted(null), onError: () => setWanted(w => (w === 'here' || w === 'voicemail' ? null : w)) })
  const choose = (next: typeof saved) => {
    const number = phone ?? whole(me?.phone)
    setWanted(next)
    if (next === 'voicemail') send({ toVoicemail: true })
    else if (next === 'here') send({ ring: null })
    else if (number) send({ ring: withPhone([[FIRST_ID]], number, next) })
  }
  return (
    <div className="max-w-72 space-y-3">
      <Select value={now} disabled={save.isPending} onValueChange={v => choose(v as typeof saved)}>
        <SelectTrigger id={id} className="w-full bg-background"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="here">Ring here</SelectItem>
          <SelectItem value="with">Ring here and on another phone</SelectItem>
          <SelectItem value="after">Ring here, then another phone</SelectItem>
          <SelectItem value="only">Only ring another phone</SelectItem>
          <SelectItem value="voicemail">Straight to voicemail</SelectItem>
        </SelectContent>
      </Select>
      {other && <OtherPhone key={phone && readPhone(phone).phone} entry={asked(save) ?? phone} many={many} saved={!wanted || save.isPending} disabled={save.isPending} onSave={entry => { setWanted(other); send({ ring: withPhone([[FIRST_ID]], entry, other) }) }} />}
      {(now === 'here' || other && other !== 'only' && phone && readPhone(phone).phone !== whole(me?.phone)) && me?.ringPhone && <p className="text-[13px] text-pretty text-muted-foreground">Your own phone, {phoneText(me.phone)}, rings as well, for every number. You can turn that off under your numbers.</p>}
    </div>
  )
}

export function WhoRings({ line, id, save: saving }: { line: PhoneLine; id?: string; save: Save }) {
  const { people, phone, when } = apart(line.ring), l = { ...line, ring: people }, self = useMe(), owner = self?.role === 'owner', disabled = saving.isPending
  const [wanted, setWanted] = useState<When | null>(null), at = wanted ?? (phone ? when : null)
  const onSave = (patch: Patch) => saving.mutate(patch, { onSuccess: () => setWanted(null) })
  const { team, by, callIt } = usePeople(), home = l.memberId ?? FIRST_ID, how = at === 'only' && (wanted || !l.toVoicemail) ? 'phone' : howOf(line, home), name = callIt(home) === 'You' ? 'you' : callIt(home), ring = l.ring ?? [[home]]
  // Two in a row can be called two things, so it stays what it was called here. Nobody chosen yet is not saved, or it would ring nowhere.
  const [mode, setMode] = useState<How | null>(null), [empty, setEmpty] = useState(false), fits = mode === 'turns' ? l.ring?.every(g => g !== 'everyone' && g.length === 1) : mode === 'together' && l.ring?.length === 1
  const now = mode && !l.toVoicemail && (empty || fits) ? mode : how, others = team.filter(p => p.id !== home && (p.status === 'active' || p.status === 'invited')).map(p => p.id)
  const send = (next: Ring | null) => onSave({ ring: next, ...(l.toVoicemail && { toVoicemail: false }) })
  const save = (next: Ring | null) => { setEmpty(false); send(phone && when !== 'only' ? withPhone(next ?? [[home]], phone, when) : next) }
  const ringPhone = (next: When, number = phone ?? whole(self?.phone)) => { setWanted(next); if (next === 'after' && ring.length === IN_ROW) toast('Five can ring one after the other, so the phone takes the last place'); if (number) send(withPhone(ring, number, next)) }
  const noPhone = () => { setWanted(null); if (phone) send(people?.length === 1 && only(people[0], home) ? null : people) }
  const choose = (next: How) => {
    setMode(next); setWanted(null)
    if (next === 'voicemail') { setEmpty(false); onSave({ toVoicemail: true }) }
    else if (next === 'phone') { setEmpty(false); ringPhone('only') }
    else save(next === 'one' ? null : next === 'then' ? [[home], 'everyone'] : next === 'together' ? ['everyone'] : [home, ...others].slice(0, IN_ROW).map(p => [p]))
  }
  const atMost = (ids: string[], n: number, text: string) => { if (ids.length > n) toast(text); return ids.slice(0, n) }
  const group = now === 'then' ? ring[1] ?? [] : now === 'together' ? ring[0] ?? [] : []
  const none = () => { setMode(now); setEmpty(true) }
  const pick = (v: string[] | 'everyone') => {
    if (v !== 'everyone' && !v.length) return none()
    const some = v === 'everyone' ? v : atMost(v, AT_ONCE, 'Ten can ring at once. Everybody in the team rings ten at a time')
    save(now === 'then' ? [[home], some] : [some])
  }
  const most = phone && when === 'after' ? IN_ROW - 1 : IN_ROW, row = now === 'turns' && !empty ? listOf(ring) : [], inRow = (ids: string[]) => (ids.length ? save(atMost(ids, most, most < IN_ROW ? 'Four can ring one after the other, and then the phone' : 'Five can ring one after the other').map(p => [p])) : none())
  const p = by(home), end = phone && at === 'after' ? 'Then the other phone, and then voicemail.' : 'Then voicemail.', hint = now !== 'one' ? (now === 'voicemail' ? '' : end) : p?.status === 'invited' ? `${callIt(home)} has not joined yet, so it rings ${home === FIRST_ID || callIt(FIRST_ID) === 'You' ? 'you' : callIt(FIRST_ID)} until then.` : p?.away ? `${callIt(home)} ${callIt(home) === 'You' ? 'are' : 'is'} away, so callers get ${phone ? 'the other phone' : 'voicemail'}.` : end
  return (
    <div className="max-w-72 space-y-2">
      <Select value={now} disabled={disabled} onValueChange={v => choose(v as How)}>
        <SelectTrigger id={id} aria-label={id ? undefined : 'When somebody calls'} className="w-full bg-background"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="one">Ring {name}</SelectItem>
          {l.memberId && <SelectItem value="then">Ring {name}, then others</SelectItem>}
          <SelectItem value="together">Ring several at once</SelectItem>
          <SelectItem value="turns">Ring one after the other</SelectItem>
          {(owner || now === 'phone') && <SelectItem value="phone">Only ring another phone</SelectItem>}
          <SelectItem value="voicemail">Straight to voicemail</SelectItem>
        </SelectContent>
      </Select>
      {(now === 'then' || now === 'together') && <PeopleSelect aria-label={now === 'then' ? 'Then ring' : 'Ring'} className="bg-background" value={empty ? [] : group} onChange={pick} />}
      {now === 'turns' && <PeopleSelect aria-label="Ring one after the other" className="bg-background" everyone={false} value={row} onChange={v => inRow(v === 'everyone' ? others : v)} />}
      {row.length > 0 && (
        <SortableList ids={row} onReorder={inRow}>
          {row.map(id => <SortableRow key={id} id={id} label={by(id)?.name ?? ''} className="min-h-9 gap-2"><PersonAvatar id={id} /><span className="min-w-0 flex-1 truncate">{callIt(id) === 'You' ? 'You' : by(id)?.name}</span><Button type="button" variant="ghost" size="icon-xs" aria-label={`Take ${by(id)?.name} out`} className="text-muted-foreground/70" onClick={() => inRow(row.filter(x => x !== id))}><X /></Button></SortableRow>)}
        </SortableList>
      )}
      {empty ? <p className="text-[13px] text-muted-foreground">Choose who rings. Until then it stays as it was.</p> : hint && <p className="text-[13px] text-pretty text-muted-foreground">{hint}</p>}
      {now === 'one' && !l.memberId && others.length > 0 && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[13px] text-foreground" disabled={disabled} onClick={() => choose('together')}>Ring the team too</Button>}
      {now !== 'voicemail' && (owner ? (
        <div className="space-y-3 pt-1">
          {now !== 'phone' && (
            <Select value={at ?? 'none'} disabled={disabled} onValueChange={v => (v === 'none' ? noPhone() : ringPhone(v as When))}>
              <SelectTrigger aria-label="Another phone" className="w-full bg-background"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No other phone</SelectItem>
                {(at === 'with' || fitsNextTo(ring[0])) && <SelectItem value="with">Another phone rings too</SelectItem>}
                <SelectItem value="after">Another phone, if nobody answers</SelectItem>
              </SelectContent>
            </Select>
          )}
          {at && <OtherPhone key={phone && readPhone(phone).phone} entry={asked(saving) ?? phone} many={false} saved={!wanted || disabled} disabled={disabled} onSave={entry => ringPhone(at, entry)} />}
        </div>
      ) : phone && <p className="text-[13px] text-pretty text-muted-foreground">{phoneText(readPhone(phone).phone)} {at === 'after' ? 'rings if nobody answers' : at === 'with' ? 'rings too' : 'rings'}. An owner added it. {now !== 'phone' && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[13px] text-foreground" disabled={disabled} onClick={noPhone}>Take it out</Button>}</p>)}
    </div>
  )
}

const ASK = ['team', 'settings']
/**
 * Asked once, when the first teammate may take calls: until somebody answers, everybody's numbers ring the first person only. Draws nothing without a reason to ask, so
 * it can stand on any page of an admin.
 */
export function AskWhoRings() {
  const me = useMe(), { team, callIt } = usePeople(), admin = !!me && !me.alone && me.role !== 'member', qc = useQueryClient(), { data: status } = usePhoneStatus()
  const { data } = useQuery({ queryKey: ASK, queryFn: () => api.get<TeamSettings>('/team/settings'), enabled: admin })
  const lines = status?.lines.filter(l => data?.ask.ring.includes(l.number)) ?? [], here = team.some(p => p.id !== FIRST_ID && p.status === 'active')
  const line = useChange((l: PhoneLine) => { const { phone, when } = apart(l.ring); return api.patch<PhoneStatus>(`/phone/lines/${l.sid}`, { ring: phone ? withPhone(['everyone'], phone, when) : ['everyone'] }) })
  const answer = useMutation({
    mutationFn: async (all: boolean) => { if (all) for (const l of lines) await line.mutateAsync(l); return api.patch<TeamSettings>('/team/settings', { asked: 'ring' }) },
    onSuccess: next => qc.setQueryData(ASK, next), onError: showError,
  })
  if (!admin || !here || !lines.length) return null
  return (
    <section aria-label="Who rings" className="space-y-3 rounded-lg border p-4">
      <p className="font-medium">Who should ring when somebody calls?</p>
      <p className="text-[13px] text-pretty text-muted-foreground">Calls to {lines.length > 3 ? `${lines.length} numbers` : new Intl.ListFormat('en').format(lines.map(l => l.label || phoneText(l.number)))} ring only {me.id === FIRST_ID ? 'you' : callIt(FIRST_ID)} so far. You can change it for each number at any time.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answer.mutate(true)}>Everybody in the team</Button>
        <Button size="sm" variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate(false)}>Leave it as it is</Button>
      </div>
    </section>
  )
}
