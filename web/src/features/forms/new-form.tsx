import { useMutation } from '@tanstack/react-query'
import { Briefcase, CalendarPlus, ClipboardList, Compass, FileText, Filter, Gauge, Handshake, ListChecks, Mail, MessageCircle, Newspaper, PhoneIncoming, ShoppingBag, Smile, Sparkles, Ticket, Trophy, Utensils, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import type { FormKind, FormTemplate, FormView } from '@shared/forms'
import { StartCard } from '@/components/app/start-card'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { LONG } from '@/features/ai/action-view'
import { AiNotice, asProblem } from '@/features/ai/notice'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { makeForm, useFormTemplates, writeForm } from './data'

export const KINDS: { kind: FormKind; name: string; icon: LucideIcon; does: string; example: string }[] = [
  { kind: 'form', name: 'Form', icon: ClipboardList, does: 'Ask for details on one page, like a contact or quote request.', example: 'A quote request for a roofing company: name, phone, address, what is wrong with the roof, and photos' },
  { kind: 'survey', name: 'Survey', icon: ListChecks, does: 'One question at a time, to hear what people think.', example: 'Ask customers how happy they were with the job, what we could do better, and whether they would recommend us' },
  { kind: 'quiz', name: 'Quiz', icon: Trophy, does: 'People answer, and get the result that fits them at the end.', example: 'Is your home ready for solar? Six questions, three results, and ask for their email before the result' },
]
export const kindOf = (kind: FormKind) => KINDS.find(k => k.kind === kind)!
const ICONS: Record<string, LucideIcon> = { briefcase: Briefcase, 'calendar-plus': CalendarPlus, compass: Compass, 'file-text': FileText, filter: Filter, gauge: Gauge, handshake: Handshake, 'list-checks': ListChecks, mail: Mail, 'message-circle': MessageCircle, newspaper: Newspaper, 'phone-incoming': PhoneIncoming, 'shopping-bag': ShoppingBag, smile: Smile, ticket: Ticket, utensils: Utensils }
const iconOf = (t: FormTemplate) => ICONS[t.icon] ?? kindOf(t.kind).icon

export function NewForm({ onDone }: { onDone?: () => void }) {
  const navigate = useNavigate(), { data: templates, error } = useFormTemplates(), ai = useNeed('ai'), [ask, setAsk] = useState(''), [kind, setKind] = useState<FormKind>('form')
  const go = (form: FormView) => { onDone?.(); void navigate(`/forms/${form.id}`) }
  const make = useMutation({ mutationFn: makeForm, onSuccess: go }), write = useMutation({ mutationFn: () => writeForm(ask.trim(), kind), onSuccess: go, onError: () => {} }), busy = make.isPending || write.isPending
  const submit = () => { if (ask.trim() && !busy) write.mutate() }
  return (
    <div className="space-y-6">
      <form className="space-y-2" onSubmit={e => { e.preventDefault(); submit() }}>
        <label htmlFor="form-ask" className="flex items-center gap-1.5 text-[13px] font-medium"><Sparkles className="size-3.5 text-brand" />Describe it</label>
        {ai.missing ? <NeedNote name="ai" /> : (
          <>
            <TextareaAutosize id="form-ask" autoFocus minRows={2} maxRows={8} disabled={write.isPending} placeholder={`For example: ${kindOf(kind).example}`} value={ask} onChange={e => setAsk(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} className={LONG} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ToggleGroup type="single" variant="outline" size="sm" value={kind} onValueChange={v => { if (v) setKind(v as FormKind) }} aria-label="What AI makes" disabled={write.isPending}>{KINDS.map(k => <ToggleGroupItem key={k.kind} value={k.kind} className="px-2.5 font-normal data-[state=on]:font-medium">{k.name}</ToggleGroupItem>)}</ToggleGroup>
              <Button type="submit" size="sm" disabled={!ask.trim() || busy}>{write.isPending ? <><Spinner />Writing it</> : 'Write it'}</Button>
            </div>
            {write.error && <AiNotice problem={asProblem(write.error)} use="have a form written for you" onRetry={submit} />}
          </>
        )}
      </form>
      <section aria-labelledby="form-empty" className="space-y-2">
        <h3 id="form-empty" className="text-[13px] font-medium">Or start empty</h3>
        <div className="grid gap-2 sm:grid-cols-3">{KINDS.map(k => <StartCard key={k.kind} icon={k.icon} name={k.name} description={k.does} disabled={busy} onClick={() => make.mutate({ kind: k.kind })} />)}</div>
      </section>
      {!error && (
        <section aria-labelledby="form-ready" className="space-y-2">
          <h3 id="form-ready" className="text-[13px] font-medium">Or take one that is ready</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {templates ? templates.map(t => <StartCard key={t.key} icon={iconOf(t)} name={t.name} description={t.description} disabled={busy} onClick={() => make.mutate({ kind: t.kind, template: t.key })} />) : [0, 1, 2, 3].map(i => <Skeleton key={i} className="h-17 rounded-lg" />)}
          </div>
        </section>
      )}
    </div>
  )
}
export function NewFormDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>New form</DialogTitle><DialogDescription>Nobody sees it until you publish it.</DialogDescription></DialogHeader>
        <NewForm onDone={onClose} />
      </DialogContent>
    </Dialog>
  )
}
