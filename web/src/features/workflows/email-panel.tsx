import { useMutation, useQuery } from '@tanstack/react-query'
import { EditorContent } from '@tiptap/react'
import { ChevronLeft, ChevronRight, Copy, Ellipsis, Eye, EyeOff, FlaskConical, Lightbulb, Pencil, Plus, Shuffle, Sparkles, Trash2, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { DEFAULT_EMAIL, type Wording } from '@shared/campaigns'
import type { ModelChoice } from '@shared/models'
import { needOfTag } from '@shared/needs'
import type { WorkflowStep } from '@shared/types'
import { emailsBefore, emailSteps, fieldsOf, outputsBefore, startsWithEmail, stepDef, threadOf, visible, wordingLetter, wordingsOf, withWordings } from '@shared/workflows'
import { MergeMenu, useMergeFields } from '@/components/app/merge-field'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { useAiConnected } from '@/features/ai/data'
import { AiNotice, asProblem, NOT_CONNECTED } from '@/features/ai/notice'
import { EmailBody } from '@/features/conversations/email-body'
import { FormatButtons, insertText, useEmailEditor } from '@/features/conversations/email-editor'
import { TemplateMenu } from '@/features/conversations/template-menu'
import { ModelPicker } from '@/features/models/picker'
import { WaitingNotes } from '@/features/needs/line'
import { useWaiting } from '@/features/needs/use-need'
import { StepNumbers } from '@/features/stats/step-numbers'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { useAccount, useTeam } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { StepMenu } from './cards'
import { useBuilder } from './context'
import { tagLabel } from './describe'
import { patchWorkflow, useWorkflow } from './data'
import { goesPlain, hints, plain, rotate, withFallback } from './email-text'
import { find, lastEmails, updateStep } from './graph'
import { ConfigInput, More } from './inputs'
import { StepNeeds } from './needs'
import { say } from './parts'
import { previewEmail, useOwnFields, usePersonAt } from './people-data'
import { CHIP, cutTags, tagName, useTagMarks } from './tag-marks'

const either = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`)
const ICON = 'text-muted-foreground'

/** Writing an email of an automation: its wordings, what it answers, the text, and next to it what one real person gets. */
export function EmailPanel({ step }: { step: WorkflowStep }) {
  const b = useBuilder(), { data: workflow } = useWorkflow(b.workflowId), [params, setParams] = useSearchParams()
  const box = useRef<HTMLDivElement>(null), wide = useWide(box, 540), [preview, setPreview] = useState(false)
  const all = wordingsOf(step), w = all.find(x => x.id === params.get('w')) ?? all[0], n = all.indexOf(w), off = (id: string) => b.off.includes(`${step.id}/${id}`), name = emailSteps(b.graph).find(e => e.step.id === step.id)?.name ?? 'Email'
  const open = (id: string) => setParams(p => { p.set('w', id); return p }, { replace: true, preventScrollReset: true })
  const edit = (change: (s: WorkflowStep) => WorkflowStep, key?: string) => b.draft.edit(g => updateStep(g, step.id, change), key && `${step.id}.${key}`)
  /** One from before there was a choice always started its own thread, or joined one with the same subject by chance. From the first change on it is clear. */
  const settle = (s: WorkflowStep): WorkflowStep => (s.config.thread ? s : { ...s, config: { ...s.config, thread: 'new' } })
  const setAll = (change: (all: Wording[]) => Wording[], key?: string) => edit(s => settle(withWordings(s, change(wordingsOf(s)))), key)
  const write = (patch: Partial<Wording>, key?: string) => setAll(list => list.map(x => (x.id === w.id ? { ...x, ...patch } : x)), key && `${w.id}.${key}`)

  const add = (from?: Wording) => { const made = { id: `w_${crypto.randomUUID().slice(0, 8)}`, subject: from?.subject ?? '', html: from?.html ?? '' }; setAll(list => [...list, made]); open(made.id) }
  const remove = () => {
    setAll(list => list.filter(x => x.id !== w.id))
    open(all[n ? n - 1 : 1].id)
    toast(`Wording ${wordingLetter(n)} deleted`, { action: { label: 'Undo', onClick: () => { setAll(list => (list.some(x => x.id === w.id) ? list : list.toSpliced(n, 0, w))); open(w.id) } } })
  }
  const toggle = () => void patchWorkflow(b.workflowId, { wordingsOff: off(w.id) ? b.off.filter(x => x !== `${step.id}/${w.id}`) : [...b.off, `${step.id}/${w.id}`] })
  /** One wording goes into the open one. Several take the places from the top, and the rest is added. */
  const written = (made: Wording[]) => {
    const before = step
    if (made.length === 1) write({ html: made[0].html, ...(made[0].subject && { subject: made[0].subject }) })
    else setAll(list => [...list.map(x => made.find(m => m.id === x.id) ?? x), ...made.filter(m => !list.some(x => x.id === m.id))])
    if (all.some(x => plain(x.html))) toast('Rewritten', { action: { label: 'Undo', onClick: () => edit(() => before) } })
  }
  const lastOn = !off(w.id) && all.filter(x => !off(x.id)).length === 1
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      <div className={cn('flex h-12 shrink-0 items-center border-b pr-2.5 pl-4', wide && 'gap-1')}>
        <input aria-label="Name of this email" value={step.name ?? ''} placeholder={name} maxLength={120} onChange={e => edit(s => ({ ...s, name: e.target.value || undefined }), 'name')} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className={cn('field-sizing-content h-7 shrink-0 truncate rounded-md border border-transparent bg-transparent px-1.5 -ml-1.5 font-medium outline-none placeholder:text-foreground hover:border-input focus-visible:border-ring', wide ? 'max-w-44' : 'max-w-20')} />
        {all.length > 1 && (
          <div role="tablist" aria-label="Wordings" className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5 [scrollbar-width:none]">
            {all.map((x, i) => <button key={x.id} type="button" role="tab" aria-selected={x.id === w.id} title={off(x.id) ? `Wording ${wordingLetter(i)}, switched off` : `Wording ${wordingLetter(i)}`} onClick={() => open(x.id)} className={cn('h-6 min-w-7 shrink-0 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', x.id === w.id && 'bg-background text-foreground shadow-xs', off(x.id) && 'line-through opacity-60')}>{wordingLetter(i)}</button>)}
          </div>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className={ICON} disabled={all.length > 9} aria-label="Test another wording" title="Test another wording. Each person gets one of them"><Plus className="size-4" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <p className="max-w-56 px-2 py-1.5 text-xs text-pretty text-muted-foreground">Test another wording. Each person gets one of them, and the numbers say which does best.</p>
            <DropdownMenuItem onSelect={() => add(w)}><Copy />Start from a copy of {wordingLetter(n)}</DropdownMenuItem><DropdownMenuItem onSelect={() => add()}><Plus />Start empty</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {all.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className={ICON} aria-label={`More for wording ${wordingLetter(n)}`} title={`More for wording ${wordingLetter(n)}`}><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem disabled={lastOn} onSelect={toggle}>{off(w.id) ? <Eye /> : <EyeOff />}{off(w.id) ? `Switch ${wordingLetter(n)} on again` : `Switch ${wordingLetter(n)} off`}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={remove}><Trash2 />Delete {wordingLetter(n)}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          {!wide && <div role="tablist" aria-label="Write or preview" className="mx-1 flex shrink-0 rounded-lg bg-muted p-0.5">{[false, true].map(on => <button key={String(on)} type="button" role="tab" aria-selected={preview === on} onClick={() => setPreview(on)} className={cn('h-6 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring', preview === on && 'bg-background text-foreground shadow-xs')}>{on ? 'Preview' : 'Write'}</button>)}</div>}
          <AiWriter stepId={step.id} wording={all.length > 1 ? wordingLetter(n) : null} blank={!plain(w.html)} short={!wide} onWritten={written} />
          <StepMenu step={step} />
          <Button variant="ghost" size="icon-xs" aria-label="Close" title="Close" className={ICON} onClick={() => b.select(null)}><X /></Button>
        </div>
      </div>
      <div className={cn('min-h-0 flex-1', wide && 'grid grid-cols-2')}>
        {(wide || !preview) && <section aria-label="What you write" className="h-full min-w-0 overflow-y-auto p-4"><Write key={w.id} step={step} wording={w} off={off(w.id)} heading={wide} onWrite={write} onEdit={edit} /></section>}
        {(wide || preview) && <aside aria-label="Preview" className={cn('h-full min-w-0 overflow-y-auto bg-muted/30 p-4', wide && 'border-l')}><Preview step={step} wording={w} total={workflow?.people.total ?? 0} onWrite={write} /></aside>}
      </div>
      <div className="max-h-[45%] shrink-0 overflow-y-auto border-t empty:hidden"><StepNumbers workflowId={b.workflowId} stepId={step.id} /></div>
    </div>
  )
}

// ---- Writing ----

function Write({ step, wording: w, off, heading, onWrite, onEdit }: { step: WorkflowStep; wording: Wording; off: boolean; heading: boolean; onWrite: (patch: Partial<Wording>, key?: string) => void; onEdit: (change: (s: WorkflowStep) => WorkflowStep, key?: string) => void }) {
  const b = useBuilder(), before = emailsBefore(b.graph, step.id), reply = threadOf(b.graph, step) === 'reply', first = !before.ids.length, answers = !first || startsWithEmail(b.graph)
  const own = useOwnFields(b.workflowId), extra = [...own, ...outputsBefore(b.graph, step.id)], [templates, setTemplates] = useState(false)
  const editor = useEmailEditor({ value: w.html, onChange: html => onWrite({ html }, 'html'), placeholder: first ? 'Say why you write to them, how you can help, and ask one easy question' : 'A short nudge. One question is enough', className: 'min-h-52 px-3.5 py-3' })
  const nameOf = useCallback((path: string) => own.find(f => f.path === path)?.label ?? tagLabel(path, b.graph, b.names), [own, b.graph, b.names])
  useTagMarks(editor, nameOf)
  const subject = useRef<HTMLInputElement>(null), [typing, setTyping] = useState(false), asPlain = goesPlain({ ...DEFAULT_EMAIL, ...b.settings.email }.textOnly, first), advice = hints(reply ? { subject: '', html: w.html } : w, first), waiting = useWaiting(reply ? w.html : `${w.subject}\n${w.html}`)
  const insertSubject = (text: string) => { const el = subject.current, from = el?.selectionStart ?? w.subject.length, to = el?.selectionEnd ?? from; onWrite({ subject: w.subject.slice(0, from) + text + w.subject.slice(to) }); requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(from + text.length, from + text.length) }) }
  const setThread = (thread: string) => { onEdit(s => ({ ...s, config: { ...s.config, thread } })); if (thread === 'new') requestAnimationFrame(() => { if (!w.subject) subject.current?.focus() }) }
  return (
    <div className="space-y-3">
      {heading && <p className="flex h-5 items-center text-xs text-muted-foreground">What you write</p>}
      <StepNeeds step={step} />
      {off && <p className="rounded-lg border bg-muted/40 px-3 py-2 text-[13px] text-pretty text-muted-foreground">This wording is switched off. Nobody gets it.</p>}
      {answers && (
        <RadioGroup aria-label="Thread" value={step.config.thread ?? ''} onValueChange={setThread} className="gap-1.5">
          {([['reply', 'Reply in the same thread'], ['new', 'Start a new email']] as const).map(([v, label]) => <label key={v} className="flex w-fit cursor-pointer items-center gap-2 text-[13px]"><RadioGroupItem value={v} />{label}</label>)}
        </RadioGroup>
      )}
      {!first && !step.config.thread && <p className="text-xs text-pretty text-muted-foreground">It joins the thread before it when the subject is the same. Change it, and it always starts its own thread.</p>}
      <div className="flex flex-col rounded-xl border bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30">
        {reply ? <Answers stepId={step.id} /> : (
          <div className="group/subject flex min-h-10 items-center gap-1 border-b pr-1.5 pl-3.5">
            <label htmlFor="cfg-subject" className="shrink-0 pr-1 text-[13px] text-muted-foreground">Subject</label>
            <span className="relative min-w-0 flex-1">
              <input id="cfg-subject" ref={subject} value={w.subject} maxLength={300} placeholder={first ? 'Short, like to a colleague' : 'What it is about'} onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} onChange={e => onWrite({ subject: e.target.value }, 'subject')} onKeyDown={e => { if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); editor.view.focus() } }} className={cn('h-10 w-full bg-transparent text-[13px] font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground', !typing && w.subject.includes('{{') && 'text-transparent')} />
              {!typing && w.subject.includes('{{') && <span aria-hidden title={w.subject} className="pointer-events-none absolute inset-0 flex items-center"><span className="truncate text-[13px] font-medium">{cutTags(w.subject).map((x, i) => (i % 2 ? <span key={i} className={cn(CHIP, 'font-normal')}>{tagName(x, nameOf)}</span> : x))}</span></span>}
            </span>
            <span className="flex w-0 overflow-hidden opacity-0 group-focus-within/subject:w-12 group-focus-within/subject:opacity-100 group-hover/subject:w-12 group-hover/subject:opacity-100 has-data-[state=open]:w-12 has-data-[state=open]:opacity-100 pointer-coarse:w-12 pointer-coarse:opacity-100">
              <RotateMenu onInsert={insertSubject} selected={() => w.subject.slice(subject.current?.selectionStart ?? 0, subject.current?.selectionEnd ?? 0)} /><MergeMenu extra={extra} onInsert={insertSubject} />
            </span>
          </div>
        )}
        <EditorContent editor={editor} className="[&_.tiptap]:text-[13px]" />
        <div className="flex items-center gap-0.5 border-t px-2 py-1.5">
          {asPlain ? <PlainNote /> : <FormatButtons editor={editor} />}
          <span className="ml-auto flex shrink-0 items-center gap-0.5">
            <TemplateMenu channel="email" open={templates} onOpenChange={setTemplates} onClosed={() => {}} onPick={t => onWrite({ html: t.body, ...(t.subject && !reply && { subject: t.subject }) })} />
            <RotateMenu onInsert={text => insertText(editor, text)} selected={() => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ')} /><MergeMenu extra={extra} onInsert={tag => insertText(editor, tag)} />
          </span>
        </div>
      </div>
      <WaitingNotes names={waiting} />
      {reply && !before.always && before.without.length > 0 && <p className="flex gap-2 text-[13px] text-muted-foreground"><TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /><span className="min-w-0 text-pretty">People who come by {either(before.without.map(x => `"${x}"`))} have had no email yet, so they skip this one. <button type="button" className="text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setThread('new')}>Start a new email</button></span></p>}
      {advice.length > 0 && <ul className="space-y-1 text-[13px] text-muted-foreground">{advice.map(h => <li key={h.id} className="flex items-start gap-2">{h.warn ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /> : <Lightbulb className="mt-0.5 size-3.5 shrink-0" />}<span className="min-w-0 text-pretty">{h.text}</span></li>)}</ul>}
      <Options step={step} onEdit={onEdit} />
    </div>
  )
}
/** In place of a subject: a reply carries on under the one of the email it answers. */
function Answers({ stepId }: { stepId: string }) {
  const { graph } = useBuilder(), emails = emailSteps(graph), of = (id: string) => { const ids = lastEmails(graph, id); return emails.filter(e => ids.includes(e.step.id)) }, last = of(stepId)
  // A reply to a reply still has the subject the thread began with.
  let first = last.length === 1 ? last[0] : undefined
  for (const seen = new Set<string>(); first && threadOf(graph, first.step) === 'reply';) { if (seen.has(first.step.id)) { first = undefined; break } seen.add(first.step.id); const next = of(first.step.id); first = next.length === 1 ? next[0] : undefined }
  const subject = first && say(wordingsOf(first.step)[0].subject), text = !last.length ? 'Replies to the email they wrote' : last.length === 1 ? `Replies to ${last[0].name}${subject ? `, "${subject}"` : ''}` : `Replies to the last email they got, ${either(last.map(e => e.name))}`
  return <p title={text} className="flex min-h-10 items-center border-b px-3.5 py-1.5 text-[13px] text-muted-foreground"><span className="line-clamp-2">{text}</span></p>
}
const PlainNote = () => <p className="min-w-0 px-1.5 text-xs text-pretty text-muted-foreground">Goes out as plain text. <Link to="?tab=settings#look" title="Plain text lands in the inbox more often" className="rounded underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">Change</Link></p>
const FIELDS = ['cc', 'fileIds', 'approve', 'askWho']
function Options({ step, onEdit }: { step: WorkflowStep; onEdit: (change: (s: WorkflowStep) => WorkflowStep, key?: string) => void }) {
  const team = useTeam().length > 0, fields = fieldsOf(stepDef('send_email')!, team).filter(f => FIELDS.includes(f.key) && visible(f, step.config)), set = (patch: Record<string, unknown>, key?: string) => onEdit(s => ({ ...s, config: { ...s.config, ...patch } }), key)
  return <More startOpen={fields.some(f => { const v = step.config[f.key]; return Array.isArray(v) ? v.length > 0 : !!v })}>{fields.map(f => <ConfigInput key={f.key} field={f} config={step.config} set={set} at={{ stepId: step.id }} />)}</More>
}

/** Puts in a spot that reads differently for everyone: "Hi", "Hello" or "Hey". Whatever is selected becomes the first choice. */
function RotateMenu({ onInsert, selected }: { onInsert: (text: string) => void; selected: () => string }) {
  const [open, setOpen] = useState(false), [options, setOptions] = useState(['', '']), good = options.filter(o => o.trim())
  const insert = () => { if (good.length > 1) { setOpen(false); onInsert(rotate(options)) } }
  return (
    <Popover open={open} onOpenChange={o => { if (o) setOptions([selected(), '']); setOpen(o) }}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-xs" aria-label="Rotating words" title="Rotating words" className={ICON}><Shuffle /></Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3" onCloseAutoFocus={e => e.preventDefault()}>
        <div><p className="font-medium">Rotating words</p><p className="text-[13px] text-pretty text-muted-foreground">Each person gets one of these, so your emails are not all the same.</p></div>
        <div className="space-y-1.5">{options.map((o, i) => <Input key={i} aria-label={`Choice ${i + 1}`} value={o} className="h-8" placeholder={['Hi', 'Hello', 'Hey'][i] ?? 'Another one'} onChange={e => setOptions(options.with(i, e.target.value))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); insert() } }} />)}</div>
        <div className="flex justify-between"><Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => setOptions([...options, ''])}><Plus />Another</Button><Button size="sm" variant="outline" disabled={good.length < 2} onClick={insert}>Insert</Button></div>
      </PopoverContent>
    </Popover>
  )
}

const ASKS = ['Shorter', 'Friendlier', 'More direct', 'End with an easier question']
/** `wording` is its letter when there are several, so AI knows which one is meant. */
function AiWriter({ stepId, wording, blank, short, onWritten }: { stepId: string; wording: string | null; blank: boolean; short: boolean; onWritten: (made: Wording[]) => void }) {
  const { workflowId, draft } = useBuilder(), [open, setOpen] = useState(false), [text, setText] = useState(''), connected = useAiConnected(), [model, setModel] = useState<ModelChoice>('smart')
  const write = useMutation({
    mutationFn: async ({ prompt, model }: { prompt: string; model: ModelChoice }) => { await draft.flush(); return (await api.post<{ wordings: Wording[] }>('/workflows/write', { prompt: wording ? `Only wording ${wording}, unless I ask for several. ${prompt}` : prompt, workflowId, stepId, model })).wordings },
    onSuccess: made => { setOpen(false); setText(''); onWritten(made) }, onError: () => {},
  })
  const submit = (prompt: string) => { if (prompt.trim() && !write.isPending) write.mutate({ prompt: prompt.trim(), model }) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="ghost" size={short ? 'icon-xs' : 'sm'} className="font-normal" title="Write with AI"><Sparkles className="text-brand" /><span className={cn(short && 'sr-only')}>Write with AI</span></Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3 p-3">
        {connected === false ? <AiNotice problem={NOT_CONNECTED} use="have emails written for you" /> : (
          <>
            <Textarea autoFocus rows={3} aria-label="What should this email say?" value={text} disabled={write.isPending} placeholder={blank ? 'What should this email say?' : 'What should be different?'} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(text) } }} />
            {!blank && <div className="flex flex-wrap gap-1.5">{ASKS.map(a => <button key={a} type="button" disabled={write.isPending} onClick={() => submit(a)} className="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground outline-none hover:border-foreground/25 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">{a}</button>)}</div>}
            {write.error && <AiNotice problem={asProblem(write.error)} use="have emails written for you" onRetry={() => submit(write.variables?.prompt ?? text)} onSwitch={id => { setModel(id); write.mutate({ prompt: write.variables?.prompt ?? text, model: id }) }} />}
            <div className="flex justify-between gap-2"><ModelPicker look="quiet" value={model} onChange={setModel} use="words" disabled={write.isPending} className="-ml-2" /><Button size="sm" variant="outline" disabled={!text.trim() || write.isPending} onClick={() => submit(text)}>{write.isPending ? <><Spinner />Writing</> : blank ? 'Write it' : 'Rewrite'}</Button></div>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

// ---- How it looks for one person ----

/** The grey of the last line. A color of its own would put the whole email on a white page. */
const FAINT = 'color:#8a8a8a'
/** Who was looked at last, so the next email shows the same person. */
const lookedAt = new Map<string, number>()
function Preview({ step, wording: w, total, onWrite }: { step: WorkflowStep; wording: Wording; total: number; onWrite: (patch: Partial<Wording>) => void }) {
  const b = useBuilder(), id = b.workflowId, { data: workflow } = useWorkflow(id), first = !emailsBefore(b.graph, step.id).ids.length
  const [place, setPlace] = useState(() => lookedAt.get(id) ?? 0), at = Math.min(place, Math.max(0, total - 1)), go = (to: number) => { lookedAt.set(id, to); setPlace(to) }
  const { data: found, isError: nobody } = usePersonAt(id, at, total > 0), person = found?.rows[0]
  // The server fills it in, so it waits for what was typed to be saved.
  const there = workflow && find(workflow.draft, step.id)?.step, saved = there && wordingsOf(there).find(x => x.id === w.id)
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: ['workflows', 'preview', id, step.id, w.id, person?.id ?? null, saved && `${there.config.thread} ${saved.subject} ${saved.html}`],
    queryFn: () => previewEmail(id, { stepId: step.id, wordingId: w.id, personId: person?.id }), enabled: !!saved && (!total || !!person || nobody), placeholderData: old => old,
  })
  const own = useOwnFields(id), labels = useMergeFields(own), nameOf = (path: string) => labels.find(f => f.path === path)?.label ?? say(`{{${path}}}`).replace(/[[\]]/g, ''), asPlain = goesPlain({ ...DEFAULT_EMAIL, ...b.settings.email }.textOnly, first)
  // Another word helps with what they are missing, not with what is still to be set up.
  const who = person?.contact.name.split(' ')[0], blank = data?.missing.filter(path => !needOfTag(path))
  return (
    <div className="space-y-3">
      <div className="flex h-5 items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{who ? `What ${who} gets` : 'What an example person gets'}</span>
        {total > 0 && <><Button variant="ghost" size="icon-xs" className="-my-1" aria-label="Previous person" title="Previous person" disabled={!at} onClick={() => go(at - 1)}><ChevronLeft /></Button><span className="tabular-nums">{(at + 1).toLocaleString()} of {total.toLocaleString()}</span><Button variant="ghost" size="icon-xs" className="-my-1 -mr-1.5" aria-label="Next person" title="Next person" disabled={at >= total - 1} onClick={() => go(at + 1)}><ChevronRight /></Button></>}
      </div>
      {error && !data ? <p className="text-[13px] text-pretty text-muted-foreground">{error.message}</p> : !data ? <div className="space-y-3 rounded-xl border bg-background p-4"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-5/6" /></div> : (
        <article aria-label="Preview of the email" aria-busy={isPlaceholderData} className="overflow-hidden rounded-xl border bg-background">
          <header className="space-y-0.5 border-b px-3.5 py-2.5">
            <p className="text-[13px] font-medium wrap-anywhere">{data.subject || <span className="font-normal text-muted-foreground">No subject yet</span>}</p>
            <p className="truncate text-xs text-muted-foreground" title={`From ${data.from}\nTo ${data.to}`}>To {data.to.replace(/\s*<.*>$/, '')}</p>
          </header>
          <div className="min-h-32 px-3.5 py-3 text-[13px]">{plain(w.html) || data.text.trim() ? <EmailBody html={asPlain ? null : `<div style="font-size:13px">${data.html.replaceAll(FAINT, 'opacity:.6')}</div>`} text={data.text} title="Preview" /> : <p className="text-muted-foreground">Nothing written yet.</p>}</div>
        </article>
      )}
      {!!blank?.length && <Blank key={w.id} paths={blank} who={who ?? 'this person'} nameOf={nameOf} onFill={(path, word) => onWrite({ subject: withFallback(w.subject, path, word), html: withFallback(w.html, path, word) })} />}
      {data && plain(w.html) && <TestMenu stepId={step.id} wordingId={w.id} personId={person?.id} />}
    </div>
  )
}
/** Tags this person has nothing for, each with a word to use instead. */
function Blank({ paths, who, nameOf, onFill }: { paths: string[]; who: string; nameOf: (path: string) => string; onFill: (path: string, word: string) => void }) {
  const [words, setWords] = useState<Record<string, string>>({})
  return (
    <section aria-label="Blank details" className="space-y-2 rounded-xl border border-warning/40 bg-background px-3 py-2.5 text-[13px]">
      <p className="flex gap-2"><TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" /><span className="text-pretty">{plural(paths.length, 'spot is', 'spots are')} blank for {who}. Give {paths.length === 1 ? 'it' : 'them'} a word:</span></p>
      {paths.map(path => (
        <form key={path} className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (words[path]?.trim()) onFill(path, words[path]) }}>
          <label htmlFor={`blank-${path}`} className="w-20 shrink-0 truncate text-muted-foreground" title={nameOf(path)}>{nameOf(path)}</label>
          <Input id={`blank-${path}`} className="h-7 min-w-0 flex-1 text-[13px]" placeholder={/first_name|\.name$/.test(path) ? 'there' : /company/.test(path) ? 'your company' : 'Say instead'} value={words[path] ?? ''} onChange={e => setWords({ ...words, [path]: e.target.value })} />
          <Button size="xs" variant="outline" className="h-7" disabled={!words[path]?.trim()}>Use</Button>
        </form>
      ))}
    </section>
  )
}
function TestMenu({ stepId, wordingId, personId }: { stepId: string; wordingId: string; personId?: string }) {
  const { workflowId, draft } = useBuilder(), { data: account } = useAccount(), [open, setOpen] = useState(false), [to, setTo] = useState<string | null>(null), address = to ?? account?.ownerEmail ?? ''
  const [busy, setBusy] = useState(false), here = useRef(true)
  useEffect(() => { here.current = true; return () => { here.current = false } }, [])
  const send = async () => {
    setBusy(true)
    try { await draft.flush(); const { simulated } = await api.post<{ ok: boolean; simulated: boolean }>(`/workflows/${workflowId}/test-email`, { stepId, wordingId, personId, to: address.trim() }); if (here.current) setOpen(false); if (simulated) toast('Practice, not sent', { description: 'Connect a mailbox to get real test emails.' }); else toast.success(`Test sent to ${address.trim()}`) } catch (err) { showError(err) }
    if (here.current) setBusy(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className="-ml-2 font-normal text-muted-foreground"><FlaskConical />Send me a test</Button></PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-3">
        <form className="space-y-2.5" onSubmit={e => { e.preventDefault(); if (address.trim() && !busy) void send() }}>
          <div><label htmlFor="test-to" className="font-medium">Send me a test</label><p className="text-[13px] text-pretty text-muted-foreground">Exactly this email, to your own address. It does not count in the stats.</p></div>
          <div className="flex gap-2"><Input id="test-to" type="email" value={address} placeholder="you@example.com" className="h-8" onChange={e => setTo(e.target.value)} /><Button size="sm" variant="outline" className="h-8" disabled={!address.trim() || busy}>{busy && <Spinner />}Send</Button></div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
