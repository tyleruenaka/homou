import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Sparkles } from 'lucide-react'
import { useDeferredValue, useRef, useState } from 'react'
import { needOfTag } from '@shared/needs'
import type { SendAs } from '@shared/team'
import type { ContactView, WorkflowStep } from '@shared/types'
import { stepDef } from '@shared/workflows'
import { ContactPicker } from '@/components/app/contact'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { AiNotice, asProblem, type AiProblem } from '@/features/ai/notice'
import { fillTags, textParts } from '@/features/conversations/data'
import { api } from '@/lib/api'
import { plural } from '@/lib/format'
import { useBuilder } from './context'
import { usePreviewContact, type RunDetail } from './data'
import { tagLabel } from './describe'

/** "For Maya Chen", where the name opens a picker. */
export function ForWhom({ contact, onChoose, label }: { contact: ContactView | undefined; onChoose: (id: string | null) => void; label: string }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <p className="text-xs text-muted-foreground">{label} <PopoverTrigger asChild><button type="button" className="inline-flex max-w-40 items-center gap-0.5 rounded align-bottom font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"><span className="truncate">{contact?.name ?? 'someone'}</span><ChevronDown className="size-3 shrink-0" /></button></PopoverTrigger></p>
      <PopoverContent className="w-72 p-2" align="start"><ContactPicker value={contact?.id} allowCreate={false} onChange={id => { onChoose(id); setOpen(false) }} /></PopoverContent>
    </Popover>
  )
}

function textLength(text: string) {
  const parts = textParts(text)
  return `${plural(text.length, 'character')}${parts > 1 ? `, goes out as ${parts} texts` : ''}`
}
/** Only known once it runs, so these show their name instead of a value. */
const LATER = /\{\{\s*((?:steps|opportunity|appointment|calendar|message)\.[\w.-]+)\s*(?:\|[^}]*)?\}\}/g

/** "Your name" in a text that goes out as a teammate is theirs. */
function inTheirName(body: string, sendAs: SendAs | undefined, assignedId: string | null | undefined, nameOf: (id: string) => string) {
  if (sendAs?.kind === 'assigned') return assignedId ? body.replace(/\{\{\s*user\./g, '{{assigned.') : body
  if (sendAs?.kind !== 'member') return body
  const name = nameOf(sendAs.id)
  return body.replace(/\{\{\s*user\.(first_name|name)\s*(\|[^}]*)?\}\}/g, (_, key) => (key === 'name' ? name : name.split(' ')[0]))
}
/** How a text will look for one real person. */
export function TextPreview({ step }: { step: WorkflowStep }) {
  const { graph, names } = useBuilder(), { contact, choose } = usePreviewContact(), { nameOf } = usePeople(), body = inTheirName(step.config.body ?? '', step.config.sendAs, contact?.assignedId, nameOf)
  const named = body.replace(LATER, (_: string, path: string) => `[${tagLabel(path, graph, names)}]`), wanted = useDeferredValue(named), blank = !wanted.trim()
  const { data } = useQuery({ queryKey: ['contacts', 'preview', contact?.id, wanted], enabled: !!contact && !blank, placeholderData: old => old, gcTime: 30_000, queryFn: () => fillTags(contact!.id, [wanted]).then(r => ({ text: r.texts[0], missing: r.missing })) })
  if (blank || !data || !contact) return null
  // What waits for something of yours is not theirs, and is pointed out right above.
  const theirs = data.missing.filter(m => !needOfTag(m))
  return (
    <section aria-label="Preview" className="space-y-2">
      <ForWhom label="How it looks for" contact={contact} onChoose={choose} />
      <div className="ml-auto w-fit max-w-[92%] rounded-2xl rounded-br-md bg-brand-soft px-3 py-2 text-[13px] leading-relaxed wrap-anywhere whitespace-pre-wrap">{data.text}</div>
      <p className="text-right text-xs text-muted-foreground tabular-nums">{named === body ? textLength(data.text) : 'The part in [ ] is filled in when it runs'}</p>
      {theirs.length > 0 && <p className="text-xs text-pretty text-warning">{contact.firstName || contact.name} has no {theirs.map(m => tagLabel(m, graph, names).toLowerCase()).join(' or ')}, so that part is blank. Add a backup word like {'{{contact.first_name | there}}'}.</p>}
    </section>
  )
}

/** Runs one AI step for a person and shows what comes back. Nothing is sent or saved. */
export function TryIt({ step }: { step: WorkflowStep }) {
  const { draft, workflowId, problems } = useBuilder(), { contact, choose } = usePreviewContact(), unready = problems.has(step.id)
  const [state, setState] = useState<{ busy?: boolean; ok?: string; problem?: AiProblem }>({})
  /** Whose answer is on its way. Picking someone else meanwhile makes it nobody's. */
  const asked = useRef<string | null>(null)
  const run = async () => {
    if (!contact) return
    const show = (next: typeof state) => { if (asked.current === contact.id) setState(next) }
    asked.current = contact.id
    setState({ busy: true })
    try {
      await draft.flush()
      const { logs, reason } = await api.post<RunDetail>(`/workflows/${workflowId}/test`, { contactId: contact.id, stepId: step.id }), log = logs.at(-1)
      show(log && log.status !== 'failed' ? { ok: (log.detail ?? '').replace(/^AI (wrote|found): /, '').replace(/^Would save what AI found\. /, '') } : { problem: { code: 'internal', message: log?.detail ?? reason ?? 'It gave no answer' } })
    } catch (err) { show({ problem: asProblem(err) }) }
  }
  return (
    <section aria-label="Try it" className="space-y-2 rounded-lg border bg-brand-soft/40 p-3">
      <div className="flex items-center justify-between gap-2"><ForWhom label="Try it with" contact={contact} onChoose={id => { choose(id); asked.current = null; setState({}) }} /><Button variant="outline" size="xs" disabled={state.busy || !contact || unready} onClick={() => void run()}>{state.busy ? <Spinner /> : <Sparkles className="text-brand" />}{state.ok ? 'Try again' : 'Try it'}</Button></div>
      {state.busy && <p className="text-[13px] text-muted-foreground">{step.type === 'ai_research' ? 'Looking things up. This can take a few minutes.' : 'Thinking. This can take a few seconds.'}</p>}
      {state.ok && <p className="text-[13px] leading-relaxed wrap-anywhere whitespace-pre-wrap">{state.ok}</p>}
      {state.problem && <AiNotice problem={state.problem} use={`try "${stepDef(step.type)?.label}"`} onRetry={() => void run()} />}
      {!state.busy && !state.ok && !state.problem && <p className="text-xs text-muted-foreground">{unready ? 'Fill in what is needed above, then see what AI would answer.' : 'Shows what AI would answer. Nothing is sent or saved.'}</p>}
    </section>
  )
}
