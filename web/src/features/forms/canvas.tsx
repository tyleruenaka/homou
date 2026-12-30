import { useDraggable, useDroppable } from '@dnd-kit/core'
import { ArrowDown, ArrowUp, Copy, CornerDownRight, EyeOff, GripVertical, ImagePlus, Plus, Settings2, SplitSquareVertical, Trash2, TriangleAlert } from 'lucide-react'
import { useTheme } from 'next-themes'
import { Fragment, useMemo, type ReactNode } from 'react'
import type { FieldType, FormContent, FormEnd, FormField, FormStep } from '@shared/forms'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { AddMenu } from './add-list'
import { asksWho, bring, copyField, fieldsOf, insertField, isQuestion, ledTo, mostPoints, moveField, nameOf, newEnd, newStep, patchEnd, patchField, patchStep, stepName, type Spot } from './content'
import { useBuild } from './context'
import { pickPicture, pictureOf } from './picture'
import { cutsOf, rangeText, withMore } from './ranges'
import { lookVars, Shown, usePieces, type Words } from './shown'

type Shared = { pieces: ReturnType<typeof usePieces>; phone: boolean; onAdd: (type: FieldType, at: Spot) => void; drop: Spot | null; dragging: string | null; fresh: string | null; onFresh: () => void; onSettings?: () => void }

export function Canvas({ phone, onAdd, drop, dragging, fresh, onFresh, onSettings }: Omit<Shared, 'pieces'>) {
  const { form, content, edit, select } = useBuild(), pieces = usePieces(form, content), { resolvedTheme } = useTheme(), quiz = form.kind === 'quiz', dark = content.look.theme === 'dark' || (content.look.theme === 'auto' && resolvedTheme === 'dark')
  const vars = useMemo(() => lookVars(content.look, dark), [content.look, dark]), shared = { pieces, phone, onAdd, drop, dragging, fresh, onFresh, onSettings }, graded = content.ends.filter(e => !e.notFit), max = mostPoints(content), cuts = cutsOf(graded, max), picks = quiz && content.by === 'picks'
  const addStep = (at: number) => { const step = newStep(); edit(c => ({ ...c, steps: c.steps.toSpliced(at, 0, step) })); select(step.id) }
  const addEnd = (notFit: boolean) => { const end = newEnd(form.kind, notFit); edit(c => ({ ...c, ends: notFit ? [...c.ends, end] : [...(quiz ? withMore(graded, end, max) : [...graded, end]), ...c.ends.filter(e => e.notFit)] })); select(end.id); bring(end.id) }
  return (
    <div className="@container min-w-0 flex-1 overflow-y-auto bg-muted/50" onClick={() => select(null)}>
      <div className="flex justify-center px-4 pt-5 pb-24 @3xl:px-10">
        <div className={cn('w-full', phone ? 'max-w-[24.5rem]' : 'max-w-[44rem]')}>
          {content.one && <p className="mb-3 text-center text-[13px] text-pretty text-muted-foreground">People see one question after the other. Here you see all of them.</p>}
          {content.steps.map((s, i) => (
            <Fragment key={s.id}>
              <Step s={s} at={i} vars={vars} {...shared} />
              <Between><Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => addStep(i + 1)}><SplitSquareVertical />Add a step here</Button></Between>
            </Fragment>
          ))}
          {!asksWho(content) && fieldsOf(content).some(f => isQuestion(f.type)) && <p className="mb-6 text-center text-[13px] text-pretty text-muted-foreground">It asks for no email or phone, so you get answers but no contacts. <button type="button" className="text-brand underline-offset-4 hover:underline" onClick={e => { e.stopPropagation(); const step = content.steps.at(-1)!; onAdd('email', { step: step.id, index: step.fields.length }) }}>Ask for the email</button></p>}
          <div className="mt-4 mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground" onClick={e => e.stopPropagation()}>
            <h3 className="font-medium">{quiz ? 'Results' : 'After sending it'}</h3>
            {quiz && <ToggleGroup type="single" variant="outline" size="sm" value={picks ? 'picks' : 'points'} onValueChange={v => { if (v) edit(c => ({ ...c, by: v as FormContent['by'] })) }} aria-label="How the result is found" className="text-foreground"><ToggleGroupItem value="points" className="h-7 px-2.5 text-[13px] font-normal data-[state=on]:font-medium">By points</ToggleGroupItem><ToggleGroupItem value="picks" className="h-7 px-2.5 text-[13px] font-normal data-[state=on]:font-medium">By most picks</ToggleGroupItem></ToggleGroup>}
            {picks && <p className="basis-full text-pretty">Each answer belongs to a result, and people get the one they picked most often. Click a question to say which.</p>}
          </div>
          <div className="space-y-4">{content.ends.map(e => { const i = graded.indexOf(e); return <End key={e.id} e={e} score={{ got: cuts[i] === undefined ? max : cuts[i] - 1, most: max }} note={e.notFit ? 'Not a fit' : picks ? leads(ledTo(content, e.id).length) : quiz && graded.length > 1 && max >= graded.length ? `${rangeText(cuts, i, max)} points` : ''} vars={vars} pieces={pieces} phone={phone} onSettings={onSettings} /> })}</div>
          <div className="mt-2 flex flex-wrap justify-center gap-x-2" onClick={e => e.stopPropagation()}>
            {quiz && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => addEnd(false)}><Plus />Add a result</Button>}
            <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => addEnd(true)}><Plus />Add an ending for people who do not fit</Button>
          </div>
        </div>
      </div>
    </div>
  )
}
const leads = (n: number) => (n > 1 ? `${n} answers lead here` : n ? '1 answer leads here' : 'No answer leads here yet')
const Between = ({ children }: { children: ReactNode }) => <div className="flex h-9 items-center justify-center opacity-60 transition-opacity focus-within:opacity-100 hover:opacity-100" onClick={e => e.stopPropagation()}>{children}</div>
const Wrong = ({ text }: { text: string }) => <span title={text} className="grid size-5 place-items-center rounded-full bg-warning text-background"><TriangleAlert className="size-3" /><span className="sr-only">{text}</span></span>

function Step({ s, at, vars, ...shared }: Shared & { s: FormStep; at: number; vars: React.CSSProperties }) {
  const { content, edit, name, setName, selected, select, problems } = useBuild(), { pieces, phone, onAdd, drop, dragging, onSettings } = shared, many = content.steps.length > 1, last = at === content.steps.length - 1, on = selected === s.id, { setNodeRef } = useDroppable({ id: `step:${s.id}`, disabled: s.fields.length > 0 }), wrong = problems.get(s.id)
  const move = (by: number) => edit(c => { const from = c.steps.findIndex(x => x.id === s.id), to = from + by; return to < 0 || to >= c.steps.length ? c : { ...c, steps: c.steps.toSpliced(from, 1).toSpliced(to, 0, c.steps[from]) } })
  const words: Words[] = [{ find: '.hf-title', raw: s.title ?? '', hint: 'Title, if you want one', save: title => edit(c => patchStep(c, s.id, { title: title || undefined }), `title:${s.id}`) }, { find: '.hf-text', raw: s.text ?? '', hint: 'A line below it', lines: true, keep: !!s.text, save: text => edit(c => patchStep(c, s.id, { text: text || undefined }), `text:${s.id}`) }]
  const send: Words[] = last ? [{ find: '.hf-send', raw: content.button, hint: 'Send', save: button => edit(c => ({ ...c, button }), 'button') }] : []
  return (
    <section data-block={s.id} aria-label={stepName(content, at)}>
      {(many || on) && (
        <div className="group/step mb-1.5 flex h-7 items-center gap-1.5 text-[13px]" onClick={e => e.stopPropagation()}>
          <button type="button" aria-pressed={on} onClick={() => { select(s.id); onSettings?.() }} className={cn('flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring', on ? 'text-brand' : 'text-muted-foreground')}><span className="truncate">{s.title?.trim() ? `${at + 1}. ${s.title}` : `Step ${at + 1}`}</span>{!!s.showIf?.when.length && <EyeOff aria-label="Only shown sometimes" className="size-3.5 shrink-0" />}{!!s.jumps?.length && <CornerDownRight aria-label="Leads somewhere else for some answers" className="size-3.5 shrink-0" />}<Settings2 className="size-3.5 shrink-0" /></button>
          {wrong && <Wrong text={wrong} />}
          <span className="ml-auto flex opacity-60 group-hover/step:opacity-100 focus-within:opacity-100"><Button variant="ghost" size="icon-xs" aria-label="Move the step up" title="Move up" disabled={!at} onClick={() => move(-1)}><ArrowUp /></Button><Button variant="ghost" size="icon-xs" aria-label="Move the step down" title="Move down" disabled={last} onClick={() => move(1)}><ArrowDown /></Button></span>
        </div>
      )}
      <div ref={setNodeRef} style={vars} className={cn('rounded-xl border px-5 py-6 shadow-xs', !phone && '@md:px-7 @2xl:px-9 @md:py-8', on && 'ring-2 ring-brand')}>
        {!at && <div title="The name of the form. People see it on its own page and in a popup, not inside another page." onClick={e => { e.stopPropagation(); select(null) }}><Shown html={NAME} shell={pieces.shell} words={[{ find: '.name', raw: name, hint: 'Name of the form', save: setName }]} /></div>}
        {(s.title?.trim() || s.text?.trim() || on) && <div onClick={e => { e.stopPropagation(); select(s.id) }}><Shown html={pieces.head(s.id, on)} shell={pieces.shell} words={words} /></div>}
        {!s.fields.length ? (
          <div className={cn('grid place-items-center gap-2 rounded-lg border border-dashed border-current/25 px-4 py-10 text-center text-[13px]', drop?.step === s.id && 'border-brand')} onClick={e => e.stopPropagation()}><p className="opacity-70">Nothing in here yet</p><AddMenu onAdd={type => onAdd(type, { step: s.id, index: 0 })}><Button variant="outline" size="sm" className="text-foreground"><Plus />Add a question</Button></AddMenu></div>
        ) : (
          <div className={cn('grid gap-x-4', !phone && '@md:grid-cols-2')}>
            {s.fields.map((f, i) => <Block key={f.id} f={f} at={{ step: s.id, index: i }} count={s.fields.length} {...shared} isFresh={shared.fresh === f.id} isDragged={dragging === f.id} line={drop?.step !== s.id || !dragging ? null : drop.index === i ? 'before' : drop.index === i + 1 && i === s.fields.length - 1 ? 'after' : null} />)}
          </div>
        )}
        <div onClick={e => { e.stopPropagation(); select(null) }}><Shown html={pieces.foot(last)} shell={pieces.shell} words={send} /></div>
      </div>
    </section>
  )
}

const PART = '.hf-label', NAME = '<h1 class="name"></h1>'
function wordsOf(f: FormField, set: (patch: Partial<FormField>, key: string) => void): Words[] {
  const label = (find: string, hint: string, more: Partial<Words> = {}): Words => ({ find, raw: f.label, hint, save: label => set({ label }, 'label'), ...more })
  const help: Words[] = f.help?.trim() ? [{ find: '.hf-help', raw: f.help, hint: 'Help text', keep: true, save: help => set({ help: help || undefined }, 'help') }] : []
  switch (f.type) {
    case 'heading': return [label('.hf-heading', 'A heading'), ...help]
    case 'words': return [label('.hf-words', 'Say something here', { lines: true, keep: true })]
    case 'accept': return [label('.hf-box > span', 'What they agree to', { keep: true }), ...help]
    case 'image': case 'line': case 'hidden': case 'consent': return []
    case 'choice': case 'choices': return [label(PART, 'Your question'), ...help, ...(f.options ?? []).map((o, at): Words => ({ find: '.hf-choice > span', at, raw: o.label, hint: 'A choice', save: text => set({ options: f.options!.map(x => (x.id === o.id ? { ...x, label: text } : x)) }, `option:${o.id}`) }))]
    case 'scale': return [label(PART, 'Your question'), ...help, ...(f.from || f.to ? [{ find: '.hf-ends span', at: 0, raw: f.from ?? '', hint: 'Lowest', save: (from: string) => set({ from }, 'from') }, { find: '.hf-ends span', at: 1, raw: f.to ?? '', hint: 'Highest', save: (to: string) => set({ to }, 'to') }] : [])]
    default: return [label(PART, 'Your question'), ...help]
  }
}

function Block({ f, at, count, pieces, phone, onAdd, line, isFresh, isDragged, dragging, onFresh, onSettings }: Shared & { f: FormField; at: Spot; count: number; line: 'before' | 'after' | null; isFresh: boolean; isDragged: boolean }) {
  const { content, edit, selected, select, problems, remove } = useBuild(), on = selected === f.id, wrong = problems.get(f.id), half = f.half && !phone, name = nameOf(f)
  const drag = useDraggable({ id: f.id }), place = useDroppable({ id: f.id })
  const set = (patch: Partial<FormField>, key: string) => edit(c => patchField(c, f.id, patch), `${key}:${f.id}`), html = pieces.field(f.id), texts = f.type === 'phone' && !fieldsOf(content).some(x => x.type === 'consent') && fieldsOf(content).find(x => x.type === 'phone')?.id === f.id ? pieces.field('texts') : ''
  const duplicate = () => { const made = copyField(f); edit(c => insertField(c, made, { ...at, index: at.index + 1 })); select(made.id) }
  const move = (by: number) => edit(c => moveField(c, f.id, { step: at.step, index: at.index + by }))
  const tool = 'size-6 text-muted-foreground [&_svg]:size-3.5!'
  return (
    <div ref={place.setNodeRef} data-block={f.id} data-on={on || undefined} onClick={e => { e.stopPropagation(); select(f.id) }} className={cn('group/block relative min-w-0', !half && 'col-span-full', isDragged && 'opacity-40', content.one && !half && at.index > 0 && 'mt-3 border-t border-current/10 pt-3')}>
      {line && <span aria-hidden className={cn('absolute z-[3] rounded-full bg-brand', half ? cn('inset-y-2 w-0.5', line === 'before' ? '-left-2' : '-right-2') : cn('inset-x-0 h-0.5', line === 'before' ? 'top-0' : 'bottom-0'))} />}
      <div ref={drag.setNodeRef} className={cn('relative -mx-2.5 rounded-lg px-2.5 py-2.5 ring-inset', on ? 'ring-2 ring-brand' : !dragging && 'group-hover/block:ring-1 group-hover/block:ring-brand/45')} onFocus={() => { if (!on) select(f.id) }}>
        {f.type === 'hidden' ? <button type="button" className="flex w-full items-center gap-2 rounded-md border border-dashed border-current/30 px-3 py-2 text-left text-[13px] outline-none"><EyeOff className="size-4 shrink-0 opacity-60" /><span className="min-w-0 truncate">{f.label || 'Hidden value'}</span><span className="shrink-0 opacity-60">Visitors do not see this</span></button>
          : f.type === 'image' && !f.src ? <button type="button" onClick={() => pickPicture(file => void pictureOf(file, 1200).then(src => src && edit(c => patchField(c, f.id, { src }))))} className="grid w-full place-items-center gap-1.5 rounded-lg border border-dashed border-current/30 py-10 text-[13px] outline-none"><ImagePlus className="size-5 opacity-60" />Choose a picture</button>
          : f.type === 'consent' && !html ? <p className="rounded-md border border-dashed border-current/30 px-3 py-2 text-[13px] text-pretty">The two boxes for texts show here once your business has a name and an email.</p>
          : <Shown html={html} shell={pieces.shell} words={wordsOf(f, set)} focus={isFresh} onFocused={onFresh} />}
        {texts && <div className="mt-4"><Shown html={texts} shell={pieces.shell} /></div>}
        {wrong && <span className="absolute -top-1.5 left-1"><Wrong text={wrong} /></span>}
        {!!f.showIf?.when.length && <span title="Only shown sometimes" className="absolute top-2.5 right-2.5 group-hover/block:opacity-0 group-data-[on]/block:opacity-0"><EyeOff className="size-3.5 opacity-60" /><span className="sr-only">Only shown sometimes</span></span>}
        <div onClick={e => e.stopPropagation()} className={cn('absolute -top-3.5 right-2 z-[2] flex rounded-md border bg-background p-0.5 text-foreground shadow-xs transition-opacity', on ? 'opacity-100' : 'pointer-events-none opacity-0 group-hover/block:pointer-events-auto group-hover/block:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100', dragging && 'opacity-0!')}>
          <Button variant="ghost" size="icon-xs" className={cn(tool, 'cursor-grab touch-none')} aria-label={`Drag "${name}"`} title="Drag to move" tabIndex={-1} {...drag.listeners}><GripVertical /></Button>
          <Button variant="ghost" size="icon-xs" className={tool} aria-label={`Move "${name}" up`} title="Move up" disabled={!at.index} onClick={() => move(-1)}><ArrowUp /></Button>
          <Button variant="ghost" size="icon-xs" className={tool} aria-label={`Move "${name}" down`} title="Move down" disabled={at.index === count - 1} onClick={() => move(1)}><ArrowDown /></Button>
          <Button variant="ghost" size="icon-xs" className={tool} data-copy aria-label={`Duplicate "${name}"`} title="Duplicate" onClick={duplicate}><Copy /></Button>
          <Button variant="ghost" size="icon-xs" className={tool} aria-label={`Delete "${name}"`} title="Delete" onClick={() => remove(f.id)}><Trash2 /></Button>
          {onSettings && <Button variant="ghost" size="icon-xs" className={tool} aria-label={`Settings of "${name}"`} title="Settings" onClick={onSettings}><Settings2 /></Button>}
        </div>
      </div>
      {!dragging && (
        <div onClick={e => e.stopPropagation()} className={cn('absolute inset-x-0 -bottom-3 z-[2] flex h-6 items-center justify-center transition-opacity focus-within:opacity-100 has-data-[state=open]:opacity-100', on ? 'opacity-100' : 'opacity-0 hover:opacity-100 group-hover/block:opacity-100')}>
          <AddMenu onAdd={type => onAdd(type, { ...at, index: at.index + 1 })}><button type="button" aria-label={`Add something after "${name}"`} title="Add something here" className="grid size-5 place-items-center rounded-full bg-brand text-brand-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"><Plus className="size-3.5" /></button></AddMenu>
        </div>
      )}
    </div>
  )
}

function End({ e, score, note, vars, pieces, phone, onSettings }: Pick<Shared, 'pieces' | 'phone' | 'onSettings'> & { e: FormEnd; score: { got: number; most: number }; note: string; vars: React.CSSProperties }) {
  const { edit, selected, select, problems } = useBuild(), on = selected === e.id, set = (patch: Partial<FormEnd>, key: string) => edit(c => patchEnd(c, e.id, patch), `${key}:${e.id}`), wrong = problems.get(e.id), goes = e.redirect !== undefined
  const words: Words[] = [{ find: '.hf-title', raw: e.title, hint: 'Thank you', save: title => set({ title }, 'title') }, { find: '.hf-say', raw: e.text, hint: 'Say what happens next', lines: true, keep: !!e.text, save: text => set({ text }, 'text') }, ...(e.button ? [{ find: '.hf-button', raw: e.button.label, hint: 'Words on the button', save: (label: string) => set({ button: { ...e.button!, label } }, 'button') }] : [])]
  return (
    <div data-block={e.id} onClick={x => { x.stopPropagation(); select(e.id) }} onFocus={() => { if (!on) select(e.id) }}>
      {(note || wrong || onSettings) && <p className="mb-1 flex min-h-6 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">{note}{wrong && <Wrong text={wrong} />}{onSettings && <Button variant="ghost" size="xs" className="ml-auto" onClick={onSettings}><Settings2 />Settings</Button>}</p>}
      <div style={vars} className={cn('rounded-xl border px-5 py-5 shadow-xs', !phone && '@md:px-7 @2xl:px-9 @md:py-6', on ? 'ring-2 ring-brand' : 'hover:ring-1 hover:ring-brand/45')}>
        {goes ? <button type="button" className="flex w-full items-center gap-2 py-2 text-left text-sm outline-none"><CornerDownRight className="size-4 shrink-0 opacity-60" /><span className="min-w-0 truncate">{e.redirect ? <>Goes to {e.redirect.replace(/^https?:\/\//, '')}</> : 'Goes to a page of yours. Fill in its address on the right.'}</span></button>
          : <Shown html={pieces.end(e, score)} shell={pieces.shell} words={words} />}
      </div>
    </div>
  )
}
