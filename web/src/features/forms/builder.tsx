import { CirclePower, Copy, Ellipsis, ExternalLink, FlaskConical, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { FormView } from '@shared/forms'
import { Page } from '@/components/app/page'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Spinner } from '@/components/ui/spinner'
import { useMay } from '@/features/records/assign'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { showError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Answers } from './answers'
import { BuildTab, BuildTools } from './build'
import { bring, dropField, fieldIn, fieldsOf, insertField, isStill, kindOfField, nameOf, problemsOf, spotOf } from './content'
import { BuildContext, type Build } from './context'
import { copyForm, deleteForm, formOffline, patchForm, publishForm } from './data'
import { Draft } from './draft'
import { kindOf } from './new-form'
import { FormBadge } from './parts'
import { Results } from './results'
import { FormSettingsTab } from './settings'
import { Share } from './share'

const TABS = [['build', 'Build'], ['answers', 'Answers'], ['results', 'Numbers'], ['share', 'Share'], ['settings', 'Settings']] as const
type Tab = (typeof TABS)[number][0]

export function FormBuilder({ form }: { form: FormView }) {
  const id = form.id, navigate = useNavigate(), may = useMay()('setup'), bar = useRef<HTMLElement>(null), roomy = useWide(bar, 520)
  const [draft] = useState(() => new Draft(form, patch => patchForm(id, patch))), { content, name, save } = useSyncExternalStore(draft.subscribe, draft.snapshot)
  useEffect(() => draft.adopt(form), [draft, form])
  useEffect(() => {
    const now = () => { if (document.visibilityState === 'hidden') void draft.flush().catch(() => {}) }, warn = (e: BeforeUnloadEvent) => { if (draft.unsaved) { void draft.flush().catch(() => {}); e.preventDefault() } }
    document.addEventListener('visibilitychange', now)
    window.addEventListener('beforeunload', warn)
    return () => { document.removeEventListener('visibilitychange', now); window.removeEventListener('beforeunload', warn); void draft.flush().catch(showError) }
  }, [draft])

  const [params, setParams] = useSearchParams(), asked = params.get('view') ?? params.get('tab'), tab: Tab = TABS.find(([k]) => k === asked && (may || k === 'answers' || k === 'results'))?.[0] ?? (may ? 'build' : 'answers'), selected = params.get('at'), trying = tab === 'build' && params.get('try') === '1'
  const setParam = useCallback((patch: Record<string, string | null>, replace = true) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace }), [setParams])
  const select = useCallback((at: string | null) => setParam({ at }), [setParam])
  const openTab = (next: Tab) => setParams(next === 'build' ? {} : { view: next })

  const problems = useMemo(() => problemsOf(content, form.kind, name), [content, form.kind, name]), [tried, setTried] = useState(false), wrong = useMemo(() => new Map(problems.filter(p => tried || !p.unfilled).toReversed().map(p => [p.at, p.text])), [problems, tried])
  const remove = useCallback((at: string) => {
    const field = fieldIn(draft.content, at), spot = spotOf(draft.content, at)
    if (!field || !spot) return
    const was = draft.content
    draft.edit(c => dropField(c, at))
    select(null)
    const now = draft.content, undo = () => { if (draft.content === now) draft.undo(); else draft.edit(c => (fieldIn(c, at) ? c : insertField(c, field, c.steps.some(s => s.id === spot.step) ? spot : { step: c.steps[0].id, index: 0 }))); select(at) }
    toast(`Deleted "${isStill(field.type) ? kindOfField(field.type).name : nameOf(field)}"`, { description: JSON.stringify(was).split(`"field":"${at}"`).length > 1 ? 'What depended on it is always shown now.' : undefined, action: { label: 'Undo', onClick: undo } })
  }, [draft, select])
  const build: Build = { form, content, edit: draft.edit, name, setName: draft.setName, selected, select, problems: wrong, remove }

  const [busy, setBusy] = useState(false), [phone, setPhone] = useState(false), called = useRef<HTMLInputElement>(null)
  const publish = async (anyway = false) => {
    const stops = problems.filter(p => p.unfilled !== 'warn'), first = stops[0] ?? (anyway ? undefined : problems[0])
    if (first) {
      setTried(true)
      setParams(first.at === 'name' ? {} : { at: first.at })
      if (first.at === 'name') called.current?.select()
      else bring(first.at)
      return void (stops.length ? toast.error(first.text, { description: stops.length > 1 ? `${stops.length} things to fix before it can go online.` : 'Fix this, then it can go online.' })
        : toast(first.text, { description: 'Change it, or publish it as it is.', duration: 10_000, action: { label: 'Publish anyway', onClick: () => void publish(true) } }))
    }
    setBusy(true)
    try {
      await draft.flush()
      const before = !!form.live, now = await publishForm(id)
      if (before) toast.success('Your changes are online')
      else { toast.success(`"${now.name}" is online`); setParams({ view: 'share' }) }
    } catch (err) { showError(err) } finally { setBusy(false) }
  }
  const offline = () => formOffline(id).then(() => toast(`"${name}" is offline`, { description: 'Nobody can open or send it now. What people answered stays.', action: form.changed ? undefined : { label: 'Undo', onClick: () => void publishForm(id).catch(showError) } }), showError)
  const duplicate = async () => { try { await draft.flush(); const made = await copyForm(id); void navigate(`/forms/${made.id}`) } catch (err) { showError(err) } }
  const gone = () => deleteForm({ id, name }, () => void navigate('/forms'))

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    const target = (e.composedPath()[0] ?? e.target) as HTMLElement
    if (tab !== 'build' || trying || document.querySelector('[role=dialog],[role=menu],[role=alertdialog],[role=listbox]')) return
    const command = e.metaKey || e.ctrlKey, typing = target.closest?.('input,textarea,select,[contenteditable]'), run = (fn: () => void) => { e.preventDefault(); fn() }
    if (command && e.key.toLowerCase() === 'z' && target.isContentEditable) target.blur()
    if (command && e.key.toLowerCase() === 'z') return run(e.shiftKey ? draft.redo : draft.undo)
    if (typing) return
    if (e.key === 'Escape' && selected) return run(() => select(null))
    if (command && e.key.toLowerCase() === 'd' && selected && fieldIn(content, selected)) return run(() => document.querySelector<HTMLElement>(`[data-block="${CSS.escape(selected)}"] [data-copy]`)?.click())
    if ((e.key === 'Backspace' || e.key === 'Delete') && selected && fieldIn(content, selected)) return run(() => remove(selected))
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !command && !e.altKey) { const all = [...fieldsOf(content), ...content.ends].map(x => x.id), at = all.indexOf(selected ?? ''), next = all[at < 0 ? 0 : at + (e.key === 'ArrowDown' ? 1 : -1)]; if (next) run(() => { select(next); document.querySelector(`[data-block="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' }) }) }
  }
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on) }, [])

  const pending = !form.live || form.changed || save !== 'saved'
  const actions = (
    <>
      {may && (tab === 'build' || save === 'failed') && <span className={cn('min-w-11 text-right text-xs text-muted-foreground', save !== 'failed' && '@max-[34rem]:hidden')} aria-live="polite">{save === 'failed' ? <button type="button" className="text-destructive hover:underline" onClick={() => void draft.flush().catch(showError)}>Not saved. Try again</button> : save === 'saving' ? 'Saving' : 'Saved'}</span>}
      {tab === 'build' && roomy && <Button variant="outline" size="sm" aria-pressed={trying} onClick={() => setParams(trying ? {} : { try: '1' })}><FlaskConical />{trying ? 'Back to editing' : 'Try it'}</Button>}
      {form.url && !pending && roomy && <Button variant="outline" size="sm" asChild><a href={form.url} target="_blank" rel="noreferrer"><ExternalLink />Open</a></Button>}
      {may && pending && <Button size="sm" disabled={busy} onClick={() => void publish()}>{busy && <Spinner />}{form.live ? <>Publish<span className="@max-[34rem]:hidden"> changes</span></> : 'Publish'}</Button>}
      {may && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!roomy && <DropdownMenuItem onSelect={() => setParams(trying ? {} : { try: '1' })}><FlaskConical />{trying ? 'Back to editing' : 'Try it'}</DropdownMenuItem>}
            {form.url && (pending || !roomy) && <DropdownMenuItem asChild><a href={form.url} target="_blank" rel="noreferrer"><ExternalLink />Open what is online</a></DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => void duplicate()}><Copy />Duplicate</DropdownMenuItem>
            {form.live && <DropdownMenuItem onSelect={() => void offline()}><CirclePower />Take offline</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => void gone()}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  )
  const title = (
    <span className="flex min-w-0 items-center gap-2.5">
      {may ? <input ref={called} aria-label="Name of the form" value={name} maxLength={200} onChange={e => draft.setName(e.target.value)} onBlur={() => { if (!name.trim()) draft.setName(form.name || kindOf(form.kind).name) }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className="field-sizing-content h-8 max-w-72 min-w-16 truncate rounded-md border border-transparent bg-transparent px-1.5 -mx-1.5 outline-none hover:border-input focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40" /> : <span className="truncate">{name}</span>}
      <span className="font-normal tracking-normal @max-[30rem]:hidden"><FormBadge form={{ live: form.live, url: form.url, changed: pending }} /></span>
    </span>
  )
  return (
    <BuildContext value={build}>
      <Page title={title} back={{ to: '/forms', label: 'Forms' }} actions={actions} bar={bar} flush>
        <div className="flex h-full flex-col">
          <div className="flex shrink-0 items-center border-b"><TabBar aria-label="Form" className="min-w-0 shrink border-b-0">{TABS.filter(([k]) => may || k === 'answers' || k === 'results').map(([k, label]) => <TabButton key={k} active={tab === k} count={k === 'answers' ? form.answers : undefined} onClick={() => openTab(k)}>{label}</TabButton>)}</TabBar>{tab === 'build' && <BuildTools draft={draft} trying={trying} phone={phone} setPhone={setPhone} />}</div>
          {tab === 'build' ? <BuildTab draft={draft} trying={trying} phone={phone} /> : (
            <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
              {tab === 'answers' ? <Answers form={form} /> : tab === 'results' ? <Results form={form} /> : <div className="max-w-5xl">{tab === 'share' ? <Share form={form} /> : <FormSettingsTab form={form} />}</div>}
            </div>
          )}
        </div>
      </Page>
    </BuildContext>
  )
}
