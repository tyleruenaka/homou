import { ArrowUp, Eye, Mic, Paperclip, Square, X } from 'lucide-react'
import { useRef, type Ref } from 'react'
import { Link } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import { NO_GIFS, type Model, type ModelChoice, type ModelsView } from '@shared/models'
import { DICTATION } from '@shared/needs'
import { BrandLogo } from '@/components/app/brand-logo'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentGroup, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { macApp } from '@/features/leads/app'
import { useOwnsAi } from '@/features/ai/data'
import { iconOf, kindOf } from '@/features/files/files'
import { insteadOf, resolve, shortName, useModels } from '@/features/models/data'
import { ModelPicker } from '@/features/models/picker'
import { Timer } from '@/features/phone/timer'
import { fileSize } from '@/lib/format'
import { cn } from '@/lib/utils'
import { addFiles, dropFile } from './add-files'
import { setDraft, useChatModel, useDraft } from './store'
import { useDictation } from './use-dictation'

type Props = {
  threadId: string | null
  /** The answer that is being written now, or 'starting' before it has a name. */
  running?: string
  onSend: () => void
  onStop: () => void
  /** What is on screen and goes along, or null when that was taken out. Undefined where there is no screen beside it. */
  about?: string | null
  onAbout?: (on: boolean) => void
  /** Up in an empty box changes the last question. */
  onEditLast?: () => void
  placeholder: string
  big?: boolean
  ref?: Ref<HTMLTextAreaElement>
}
export function Composer({ threadId, running, onSend, onStop, about, onAbout, onEditLast, placeholder, big, ref }: Props) {
  const { text, files } = useDraft(threadId)
  const [model, setModel] = useChatModel(threadId)
  const picker = useRef<HTMLInputElement>(null)
  const { data: view } = useModels(), now = resolve(view, model).model, pictures = files.filter(f => !f.error && kindOf(f) === 'image'), gif = pictures.some(f => f.mime === 'image/gif'), blind = now && pictures.length > 0 && !seesAll(now, gif) ? now : null
  const waiting = files.some(f => !f.row && !f.error), form = useRef<HTMLFormElement>(null), talk = useDictation(threadId, () => form.current?.querySelector('textarea')), ready = !waiting && !blind && !talk.holds && (!!text.trim() || files.some(f => f.row))
  const send = () => { if (talk.holds) talk.stop(); else if (ready && !running) { talk.stop(true); onSend() } }
  return (
    <form ref={form} onSubmit={e => { e.preventDefault(); send() }} onKeyDown={e => { if (e.key === 'Escape' && talk.since) { e.preventDefault(); e.stopPropagation(); talk.stop() } }}
      className="rounded-xl border bg-card shadow-xs transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20">
      {files.length > 0 && (
        <AttachmentGroup className="gap-2 px-2 pt-2 pb-0">
          {files.map(f => {
            const Icon = iconOf(f)
            return (
              <Attachment key={f.key} size="sm" state={f.error ? 'error' : f.row ? 'done' : 'uploading'} className="max-w-56">
                <AttachmentMedia variant={f.preview ? 'image' : 'icon'}>{f.preview ? <img src={f.preview} alt="" /> : <Icon />}</AttachmentMedia>
                <AttachmentContent><AttachmentTitle title={f.name}>{f.name}</AttachmentTitle><AttachmentDescription title={f.error}>{f.error ?? (f.row ? fileSize(f.row.size) : 'Adding')}</AttachmentDescription></AttachmentContent>
                <AttachmentActions className="pr-1"><AttachmentAction type="button" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => dropFile(threadId, f)}><X /></AttachmentAction></AttachmentActions>
              </Attachment>
            )
          })}
        </AttachmentGroup>
      )}
      {blind && <CannotSee view={view!} model={blind} gif={gif} onSwitch={setModel} />}
      <TextareaAutosize ref={ref} data-ask-box minRows={big ? 2 : 1} maxRows={12} aria-label="Ask AI" placeholder={placeholder} value={text} onChange={e => setDraft(threadId, { text: e.target.value })}
        onPaste={e => { const pasted = [...e.clipboardData.files]; if (pasted.length && !e.clipboardData.getData('text/plain')) { e.preventDefault(); addFiles(threadId, pasted) } }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
          if (e.key === 'ArrowUp' && !text && onEditLast) { e.preventDefault(); onEditLast() }
        }}
        className={cn('block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base leading-relaxed outline-none placeholder:text-muted-foreground md:text-sm', big && 'md:text-[15px]')} />
      {talk.note && <DictationNote about={talk.note} />}
      <div className="flex items-center gap-1 p-1.5">
        <input ref={picker} type="file" multiple hidden aria-label="Choose files" onChange={e => { addFiles(threadId, [...e.target.files ?? []]); e.target.value = '' }} />
        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 rounded-lg text-muted-foreground" aria-label="Add files" title="Add pictures, PDF, Word, CSV or text files" onClick={() => picker.current?.click()}><Paperclip /></Button>
        {about ? (
          <span className="flex h-7 min-w-14 items-center gap-1.5 rounded-md bg-muted pr-0.5 pl-2 text-xs text-muted-foreground" title={`AI can see what is on your screen: ${about}`}>
            <Eye className="size-3.5 shrink-0" /><span className="truncate">{about}</span>
            <Button type="button" variant="ghost" size="icon-xs" className="size-5 shrink-0" aria-label={`Leave out what is on screen: ${about}`} title="Leave out what is on screen" onClick={() => onAbout?.(false)}><X /></Button>
          </span>
        ) : about === null && <Button type="button" variant="ghost" size="xs" className="min-w-0 font-normal text-muted-foreground" title="Let AI see what is on your screen" onClick={() => onAbout?.(true)}><Eye /><span className="truncate">Add screen</span></Button>}
        <ModelPicker look="quiet" value={model} onChange={setModel} follows={['smart']} className={cn('ml-auto', talk.since && 'shrink')} />
        {talk.since && <span className="flex shrink-0 items-center gap-1.5 pl-1"><span className="size-2 animate-pulse rounded-full bg-destructive" /><span role="status" className="sr-only">Listening</span><Timer since={talk.since} /></span>}
        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 rounded-lg text-muted-foreground" disabled={talk.busy || talk.unsure} aria-label={talk.since ? 'Stop dictating' : 'Dictate'} title={talk.busy ? 'One moment' : talk.since ? 'Stop dictating' : `Dictate${talk.by ? `. ${talk.by} writes it down` : ''}`} onClick={() => { if (talk.since) talk.stop(); else talk.start() }}>{talk.busy ? <Spinner /> : talk.since ? <Square className="size-3 fill-current" /> : <Mic />}</Button>
        {running ? <Button type="button" size="icon-sm" variant="outline" className="shrink-0 rounded-lg" aria-label="Stop" title="Stop" disabled={running === 'starting'} onClick={onStop}><Square className="size-3 fill-current" /></Button>
          : <Button type="submit" size="icon-sm" className="shrink-0 rounded-lg" aria-label="Send" title={talk.holds ? 'Finish dictating first' : waiting ? 'Still adding files' : blind ? 'This model cannot see what you added' : 'Send'} disabled={!ready}><ArrowUp /></Button>}
      </div>
    </form>
  )
}
function DictationNote({ about }: { about: 'mac' | 'none' }) {
  const mine = useOwnsAi(), system = `${macApp ? '' : ' Chrome, Edge and Safari can listen by themselves.'}${/Win/.test(navigator.platform) ? ' Or press Windows + H.' : /Mac/.test(navigator.platform) ? ' Or choose Edit, Start Dictation in the menu bar.' : ''}`
  return <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 pt-1.5 text-[13px] text-pretty text-muted-foreground"><span className="min-w-40 flex-1">{about === 'mac' ? 'Speak once the microphone shows. If it does not, turn on Dictation in System Settings, under Keyboard.' : `${DICTATION}${mine ? '' : ' Ask an owner to connect one.'}${system}`}</span>{about === 'none' && mine && <Button type="button" size="xs" variant="outline" asChild><Link to="/settings/connections#openai">Connect</Link></Button>}</p>
}
const seesAll = (m: Model, gif: boolean) => m.can.pictures && !(gif && NO_GIFS.includes(m.company))
/** Said while the question is being written, and not found out from the answer. */
function CannotSee({ view, model, gif, onSwitch }: { view: ModelsView; model: Model; gif: boolean; onSwitch: (choice: ModelChoice) => void }) {
  const sees = view.models.find(x => x.company === model.company && x.top && x.can.tools && seesAll(x, gif)) ?? insteadOf(view, { company: model.company, model: model.id }).find(x => seesAll(x, gif)), what = model.can.pictures ? 'GIF pictures. Save it as PNG or JPG' : 'pictures. Take them out'
  return <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 pt-2.5 text-[13px] text-pretty text-muted-foreground"><span className="min-w-40 flex-1">{shortName(model)} cannot see {what}{sees ? ', or use another model' : ' first'}.</span>{sees && <Button type="button" size="xs" variant="outline" onClick={() => onSwitch(sees.id)}><BrandLogo brand={sees.company} className="size-3.5" />Use {shortName(sees)}</Button>}</p>
}
