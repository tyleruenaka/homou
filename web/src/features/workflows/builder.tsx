import { ArrowRight, Pause, Copy, Ellipsis, FlaskConical, Power, Trash2, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router'
import { toast } from 'sonner'
import { DEFAULT_EMAIL, DEFAULT_SENDING, LIST_EMAIL, openTo } from '@shared/campaigns'
import { FIRST_ID } from '@shared/team'
import type { SettingsPatch, Workflow, WorkflowGraph, WorkflowStep } from '@shared/types'
import type { WorkflowSummary } from '@shared/views'
import { branchId, callTask, eachStep, emailsBefore, emailSteps, newStep, startsWithEmail, stepDef, triggerDef, waitForTeammate, type Problem } from '@shared/workflows'
import { useConfirm } from '@/components/app/confirm'
import { Page } from '@/components/app/page'
import { TabBar, TabButton } from '@/components/app/tab-bar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { StatsTab } from '@/features/stats/stats-tab'
import { useIsMobile } from '@/hooks/use-mobile'
import { useNow } from '@/hooks/use-now'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { api, showError } from '@/lib/api'
import { useAccount, useCalendars, useMailboxes, useMe, usePipelines, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AddPeopleDialog } from './add-people'
import { AskAi, useAskAi, type Review } from './ask-ai'
import { Canvas, ListTools } from './canvas'
import { BuilderContext, CardsContext, type Builder as BuilderValue, type PeopleStart } from './context'
import { copiedStep, copyToClipboard, copyWorkflow, deleteWorkflow, lastList, patchWorkflow, show, useCheck, useCounts, useNames } from './data'
import { stepTitle, withEmails } from './describe'
import { Draft, type Patch } from './draft'
import { goesPlain } from './email-text'
import { find, freshCopy, insertStep, problemsOf, removeStep, updateStep, type Spot } from './graph'
import { layoutGraph, neighbour, neighbourLine } from './layout'
import { Outline } from './outline'
import { ItemPanel } from './panel'
import { CampaignBadge, StateBadge } from './parts'
import { people, useFirstPeople, usePersonAt } from './people-data'
import { PeopleTab } from './people-tab'
import { ASK_OPENED, CALL_TASK, triggerFor, WAIT_TEAMMATE } from './picker'
import { RunSheet } from './run-log'
import { SettingsTab } from './settings-tab'
import { isList, nextText, progress, stateOf } from './state'
import { TestPanel, useTest } from './test'
import { fixStep, useSwitch } from './turn-on'

/** What cards say about other steps: their names, what they hand on, and which email answers which. */
const signature = (graph: WorkflowGraph) => { const walk = (list: WorkflowStep[]): unknown[] => list.map(s => [s.id, s.type, s.name, s.disabled, s.config.thread, s.type === 'go_to' && s.config.stepId, s.type === 'ai_extract' && s.config.fields, s.branches?.map(b => [b.id, walk(b.steps)])]); return JSON.stringify(walk(graph.steps)) }
/** Hands back the same object for as long as `key` is the same. */
function useSteady<T>(value: T, key: string): T {
  const kept = useRef({ value, key })
  if (kept.current.key !== key) kept.current = { value, key }
  return kept.current.value
}
const cardButton = (id: string) => document.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"] > button`)
const focusCard = (id: string) => requestAnimationFrame(() => cardButton(id)?.focus({ preventScroll: true }))
/** A new step starts with writing, when its first setting is a blank text box. */
const focusNew = (id: string, card = true) => requestAnimationFrame(() => {
  const first = document.querySelector('[data-step-panel] [id^="cfg-"]:not(#cfg-cc)'), blank = (first instanceof HTMLTextAreaElement || (first instanceof HTMLInputElement && first.type === 'text')) && !first.value ? first : document.querySelector<HTMLElement>('[data-step-panel] .tiptap:has(.is-editor-empty)')
  ;(blank ?? (card ? cardButton(id) : null))?.focus({ preventScroll: true })
})
const TABS = ['people', 'stats', 'settings'] as const

export function Builder({ workflow }: { workflow: WorkflowSummary }) {
  const id = workflow.id, isMobile = useIsMobile(), navigate = useNavigate(), confirm = useConfirm(), location = useLocation()
  const [draft] = useState(() => new Draft(workflow, async (patch: Patch) => { const saved = await api.patch<Workflow>(`/workflows/${id}`, patch); show(id, w => ({ ...w, name: saved.name, draft: saved.draft, updatedAt: saved.updatedAt, hasUnpublishedChanges: w.hasUnpublishedChanges || (!!patch.graph && w.status !== 'draft') })); return saved }))
  const { graph, name, save, stale } = useSyncExternalStore(draft.subscribe, draft.snapshot), me = useMe(), team = !!me && !me.alone
  /** Two people at the same steps. Nothing is saved over the other one's work, and what is on screen here is not lost. */
  const lookAtTheirs = async () => { try { draft.take(await api.get<Workflow>(`/workflows/${id}`)) } catch (err) { showError(err) } }
  const keepAsCopy = async () => { try { const { graph } = draft, made = await copyWorkflow(id); await api.patch(`/workflows/${made.id}`, { graph }); await lookAtTheirs(); void navigate(`/workflows/${made.id}`) } catch (err) { showError(err) } }
  useEffect(() => draft.adopt(workflow), [draft, workflow])
  // Leaving, closing the tab or switching away saves what is still waiting.
  useEffect(() => {
    const now = () => { if (document.visibilityState === 'hidden') void draft.flush().catch(() => {}) }
    const warn = (e: BeforeUnloadEvent) => { if (draft.unsaved) { void draft.flush().catch(() => {}); e.preventDefault() } }
    document.addEventListener('visibilitychange', now); window.addEventListener('beforeunload', warn)
    return () => { document.removeEventListener('visibilitychange', now); window.removeEventListener('beforeunload', warn); void draft.flush().catch(showError) }
  }, [draft])

  // ---- What is open, kept in the address ----
  const [params, setParams] = useSearchParams()
  const setParam = useCallback((patch: Record<string, string | null | undefined>, replace = true) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace, state: null, preventScrollReset: true }), [setParams])
  const runId = params.get('run'), tab = runId ? 'people' : TABS.find(t => t === params.get('tab')) ?? 'steps'
  // The address follows a moment later, so holding an arrow key down stays smooth. Going back or forward sets it from there.
  const [{ id: selected, branch }, setOpen] = useState<{ id: string | null; branch: string | null }>(() => ({ id: params.get('step'), branch: null }))
  const elsewhere = useNavigationType() !== 'REPLACE', step = params.get('step')
  useEffect(() => { if (elsewhere) setOpen(o => (o.id === step ? o : { id: step, branch: null })) }, [location.key])
  // Opened on a step that is still blank, such as the first email of a new one: the cursor is in it right away.
  useEffect(() => { if (step && !isMobile) focusNew(step, false) }, [])

  const base = useNames(), labels = useSteady(graph, useMemo(() => signature(graph), [graph])), names = useMemo(() => withEmails(base, labels), [base, labels])
  const { data: counts } = useCounts(id), { data: check } = useCheck(id, workflow.practice), state = stateOf(workflow), list = isList(workflow)
  const layout = useMemo(() => layoutGraph(graph, !!workflow.settings.sending), [graph, workflow.settings.sending])
  const { data: pipelines } = usePipelines(), { data: calendars } = useCalendars(), { data: mailboxes } = useMailboxes(), { data: account } = useAccount()
  const [view, setView] = usePref<'map' | 'list'>('automation_view', 'map'), lines = isMobile || view === 'list'
  // Some things only the server can see, such as a tag that was deleted. Its answer counts while nothing newer is being typed.
  const own = useMemo(() => problemsOf(graph), [graph]), all = useMemo(() => [...own, ...(save === 'saved' ? check?.problems ?? [] : []).filter(p => !own.some(x => x.message === p.message))], [own, check, save])
  const [faults, routes] = useMemo(() => {
    const map = new Map<string, string[]>(), ways: BuilderValue['ways'] = new Map()
    for (const p of all) { const at = p.stepId ?? p.triggerId, said = p.message.replace(/^[^:"]+: (?=.)/, '').replace(/^./, c => c.toUpperCase()); if (at) map.set(at, [...(map.get(at) ?? []), said]); if (p.need) ways.set(said, { need: p.need, link: p.link }) }
    return [map, ways]
  }, [all])
  const problems = useSteady(faults, JSON.stringify([...faults])), ways = useSteady(routes, JSON.stringify([...routes]))
  const [review, setReview] = useState<Review | null>(() => (location.state?.notes ? { fresh: new Map(), summary: 'Here is your automation.', notes: location.state.notes } : null))
  /** AI may set more than the steps, such as counting opens or that it is for a list of people. */
  const applySettings = (patch: SettingsPatch | undefined, forList: boolean) => {
    const before = workflow.settings, becomes = forList && !before.sending
    if (!becomes && !patch) return undefined
    const all: SettingsPatch = { ...(becomes && { stopOnResponse: true, allowReentry: false }), ...patch, ...((becomes || patch?.email) && { email: { ...(becomes && { ...LIST_EMAIL, mailboxes: mailboxes?.filter(m => m.connected && !m.paused && openTo(m, me?.id ?? FIRST_ID)).map(m => m.id) ?? [] }), ...patch?.email } }), ...((becomes || patch?.sending) && { sending: { ...(becomes && { ...DEFAULT_SENDING, timezone: account?.timezone }), ...patch?.sending } }) }
    void patchWorkflow(id, { settings: all })
    return () => void patchWorkflow(id, { settings: { ...before, email: { ...DEFAULT_EMAIL, ...before.email }, ...(all.sending && { sending: before.sending ?? null }) } })
  }
  const test = useTest(id, draft.flush), ai = useAskAi(draft, applySettings, setReview), [adding, setAdding] = useState(false)

  // Undone by hand counts as undone.
  const shown = review?.before === graph ? null : review

  // ---- Editing ----
  const select = useCallback((next: string | null, path: string | null = null) => { setOpen({ id: next, branch: path }); setParam({ step: next, w: null }) }, [setParam])
  const now = useRef(selected), latest = useRef(workflow)
  now.current = selected
  latest.current = workflow
  const showPeople = useCallback((stepId: string | null, show?: string) => { setOpen({ id: null, branch: null }); setParam({ tab: 'people', at: stepId, show, step: null, w: null }, false) }, [setParam])
  const addPeople = useCallback(() => setAdding(true), [])
  const actions = useMemo(() => {
    const put = (spot: Spot, make: (g: WorkflowGraph) => WorkflowStep) => { const step = make(draft.graph); draft.edit(g => insertStep(g, spot, step)); select(step.id, ['filters', 'results', 'described'].includes(stepDef(step.type)?.branching ?? '') ? step.branches![0].id : null); focusNew(step.id) }
    /** With one pipeline or calendar there is only one possible answer. */
    const fillIn = (config: Record<string, any>, fields: { key: string; input: string; required?: boolean }[]) => {
      for (const f of fields) if (f.required) { if (f.input === 'pipeline' && pipelines?.length === 1) config[f.key] = pipelines[0].id; if (f.input === 'calendar' && calendars?.length === 1) config[f.key] = calendars[0].id }
      return config
    }
    const below = (at: string | null): Spot => { const hit = find(draft.graph, at); return hit ? { ...hit.spot, index: hit.spot.index + 1 } : { parent: null, branch: null, index: draft.graph.steps.length } }
    const pasteAt = (spot: Spot) => { const step = copiedStep(); if (step) put(spot, g => freshCopy(g, step)) }
    const before = (spot: Spot) => emailsBefore(insertStep(draft.graph, spot, { id: '__here', type: 'end', config: {} }), '__here').ids
    /** An If / else about the email before it, with a path for yes and one for no. Opens can only be known when they are counted. */
    const askOpened = (spot: Spot) => {
      const asked = before(spot).at(-1)
      if (!asked) return
      put(spot, g => ({ ...newStep(g, 'if_else'), branches: [{ id: branchId(), name: 'Yes', filters: { match: 'all', conditions: [{ field: `emails.${asked}.opened`, op: 'is_true' }] }, steps: [] }, { id: 'none', name: 'No', steps: [] }] }))
      const email = { ...DEFAULT_EMAIL, ...latest.current.settings.email }, plain = goesPlain(email.textOnly, !emailsBefore(draft.graph, asked).ids.length)
      if (email.trackOpens && !plain) return
      void patchWorkflow(id, { settings: { email: { trackOpens: true, ...(plain && { textOnly: 'off' }) } } })
      toast('Opens are tracked from now on', { description: plain ? `${emailSteps(draft.graph).find(e => e.step.id === asked)?.name} keeps its formatting for that.` : undefined, action: { label: 'Undo', onClick: () => void patchWorkflow(id, { settings: { email: { trackOpens: email.trackOpens, textOnly: email.textOnly } } }) } })
    }
    const title = (step: WorkflowStep) => stepTitle(step, draft.graph, withEmails(base, draft.graph))
    return {
      addStep: (type: string, spot: Spot) => (type === ASK_OPENED ? askOpened(spot) : type === CALL_TASK ? put(spot, callTask) : type === WAIT_TEAMMATE ? put(spot, waitForTeammate) : put(spot, g => { const s = newStep(g, type, team); return { ...s, config: { ...fillIn(s.config, stepDef(type)!.config), ...(type === 'send_email' && (before(spot).length > 0 || startsWithEmail(draft.graph)) && { thread: 'reply' }) } } })),
      addTrigger: (type: string) => { const t = triggerFor(type); draft.edit(g => ({ ...g, triggers: [...g.triggers, t] })); select(t.id); focusCard(t.id) },
      copy: (at: string) => { const hit = find(draft.graph, at); if (hit) { copyToClipboard(hit.step); toast(`Copied "${title(hit.step)}"`, { description: 'Paste it here or in another automation.' }) } },
      /** Without a place, it goes below what is selected. */
      paste: (spot?: Spot) => pasteAt(spot ?? below(now.current)),
      duplicate: (at: string) => { const hit = find(draft.graph, at); if (hit) put(below(at), g => freshCopy(g, hit.step)) },
      toggle: (at: string) => draft.edit(g => updateStep(g, at, ({ disabled, ...s }) => (disabled ? s : { ...s, disabled: true }))),
      remove: (at: string) => {
        const hit = find(draft.graph, at), index = draft.graph.triggers.findIndex(t => t.id === at), trigger = draft.graph.triggers[index]
        if (!hit && !trigger) return
        const said = hit ? title(hit.step) : triggerDef(trigger.type)?.label
        draft.edit(g => (hit ? removeStep(g, at) : { ...g, triggers: g.triggers.toSpliced(index, 1) }))
        select(null)
        const undo = () => { draft.edit(g => (find(g, at) || g.triggers.some(t => t.id === at) ? g : hit ? (hit.spot.parent && !find(g, hit.spot.parent) ? { ...g, steps: [...g.steps, hit.step] } : insertStep(g, hit.spot, hit.step)) : { ...g, triggers: g.triggers.toSpliced(index, 0, trigger) })); select(at) }
        toast(`Deleted "${said}"`, { action: { label: 'Undo', onClick: undo } })
      },
    }
  }, [draft, select, pipelines, calendars, base, id, team])

  // ---- The people at the top ----
  const { total, waiting } = workflow.shown?.people ?? workflow.people, { data: firsts } = useFirstPeople(id, total > 0), { data: newest } = usePersonAt(id, total - 1, total > 0)
  const line = useMemo(() => {
    if (!total) return 'From a file or your contacts'
    if (waiting === total && state !== 'on') return `${people(total)}, not started yet`
    if (graph.triggers.length) return 'From a file or added by hand'
    const from = [...new Set([...firsts?.rows ?? [], ...newest?.rows ?? []].map(p => p.source).filter(Boolean))]
    return `${people(total)}${from.length ? ` from ${from[0]}${from.length > 1 ? ' and more' : ''}` : ''}`
  }, [total, waiting, state, firsts, newest, !graph.triggers.length])
  const start = useSteady<PeopleStart>({ total: graph.triggers.length && !workflow.settings.sending ? 0 : total, line }, `${total} ${line}`), settings = useSteady(workflow.settings, JSON.stringify(workflow.settings)), off = useSteady(workflow.wordingsOff, workflow.wordingsOff.join())

  const shared = { workflowId: id, draft, names, settings, off, lines, setLines: (on: boolean) => setView(on ? 'list' : 'map'), selected, branch, select, problems, ways, counts: workflow.totalRuns ? counts : undefined, people: start, addPeople, showPeople, marks: test.marks, fresh: shown?.fresh.size ? shown.fresh : null, ...actions }
  const value: BuilderValue = { ...shared, graph }, { marks, fresh } = shared, stepCounts = shared.counts
  const cards = useMemo((): BuilderValue => ({ ...shared, graph: labels }), [id, draft, labels, names, settings, off, lines, selected, branch, select, problems, ways, stepCounts, start, marks, fresh, showPeople, actions])
  const go = (p: Problem) => {
    const at = p.stepId ?? p.triggerId
    if (p.tab === 'people') return workflow.people.total ? setParam({ tab: 'people' }, false) : setAdding(true)
    if (p.tab === 'settings') return void navigate(`?tab=settings${p.at ? `#${p.at}` : ''}`)
    setParam({ tab: null, run: null, at: null, show: null })
    // Nothing to go to yet, so it opens the menu that adds it.
    if (!at) return void setTimeout(() => document.querySelector<HTMLElement>('[data-first=step]')?.click(), 250)
    select(at, find(graph, at)?.step.branches?.find(b => p.message.includes(`"${b.name}"`))?.id); focusCard(at)
  }
  const power = useSwitch({ before: draft.flush, onGo: go, onFixStep: async step => { draft.edit(g => fixStep(g, step)); await draft.flush() }, extra: own.filter(p => /no longer here$/.test(p.message)) })
  const removeAll = async () => {
    if (!(await confirm({ title: `Delete "${name}"?`, description: `${workflow.people.going ? 'The people in it are taken out, and its' : 'Its'} history goes too. This cannot be undone.`, action: 'Delete', destructive: true }))) return
    await deleteWorkflow(id, async () => { await navigate(lastList.url) })
  }
  const duplicate = async () => { try { await draft.flush(); const made = await copyWorkflow(id); void navigate(`/workflows/${made.id}`) } catch (err) { showError(err) } }
  const openTest = () => { setParam({ tab: null, run: null }); if (test.open) test.close(); else test.show() }

  // ---- Keyboard ----
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    const target = e.target as HTMLElement
    if (tab !== 'steps' || document.querySelector('[role=dialog],[role=menu],[role=alertdialog],[role=listbox]')) return
    const command = e.metaKey || e.ctrlKey, onCanvas = !target.closest('[data-step-panel]'), box = target.closest('input,textarea,select,[contenteditable=true]')
    const run = (fn: () => void) => { e.preventDefault(); fn() }
    if (box) {
      // Browsers undo these boxes one letter at a time. The email editor has an undo of its own.
      if (onCanvas || box.matches('[contenteditable]')) return
      if (e.key === 'Escape' && selected) run(() => focusCard(selected))
      if (command && e.key.toLowerCase() === 'z') run(e.shiftKey ? draft.redo : draft.undo)
      return
    }
    if (command && e.key.toLowerCase() === 'z') return run(e.shiftKey ? draft.redo : draft.undo)
    if (e.key === 'Escape') return run(() => (test.open ? test.close() : select(null)))
    if (test.open || !onCanvas) return
    if (command && !e.shiftKey && !e.altKey) {
      const key = e.key.toLowerCase()
      if (key === 'c' && find(graph, selected) && !getSelection()?.toString()) run(() => actions.copy(selected!))
      else if (key === 'x' && find(graph, selected)) run(() => { actions.copy(selected!); actions.remove(selected!) })
      else if (key === 'v' && copiedStep()) run(() => actions.paste())
      else if (key === 'd' && find(graph, selected)) run(() => actions.duplicate(selected!))
      return
    }
    if (e.altKey || command) return
    if (e.key.startsWith('Arrow')) return run(() => { const next = lines ? neighbourLine(graph, selected, e.key) : neighbour(layout, selected, e.key); if (next) { select(next); focusCard(next) } })
    if ((e.key === 'Backspace' || e.key === 'Delete') && selected) run(() => actions.remove(selected))
  }
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on) }, [])

  // ---- Screen ----
  const step_ = find(graph, selected)?.step, open = !!selected && (!!step_ || graph.triggers.some(t => t.id === selected)), email = step_?.type === 'send_email' && !test.open
  const side = test.open ? <TestPanel test={test} /> : open ? <ItemPanel /> : null
  const panel = email ? 'email' : 'step', [widths, setWidths, widthsPending] = usePref<{ step?: number; email?: number }>('automation-panels', {}), columns = useRef<HTMLDivElement>(null)
  const saveWidth = () => { const width = columns.current?.querySelector(`#automation-${panel}`)?.getBoundingClientRect().width; if (width) setWidths({ ...widths, [panel]: Math.round(width) }) }
  const closeSide = () => (test.open ? test.close() : select(null))
  const openTab = (next: string | null) => { test.close(); setOpen({ id: null, branch: null }); setParam({ tab: next, step: null, w: null, run: null, at: null, show: null, status: null, person: null, q: null, sort: null }, false) }
  const on = state === 'on', pending = state !== 'draft' && state !== 'off' && (save !== 'saved' || workflow.hasUnpublishedChanges)
  const main = !on ? { label: state === 'paused' ? 'Carry on' : 'Turn on', run: state === 'paused' ? power.carryOn : power.start } : pending ? { label: 'Make changes live', short: 'Go live', run: power.goLive } : workflow.practice ? { label: 'Turn on for real', run: power.start } : null
  // Next to little room the main button stays in the bar, and the others are in its menu.
  const bar = useRef<HTMLElement>(null), roomy = useWide(bar, 480), showTest = !on || !list, both = on && workflow.practice && pending
  const title = (
    <span className="flex min-w-0 items-center gap-2">
      <input aria-label="Name" value={name} maxLength={200} onChange={e => draft.setName(e.target.value)} onBlur={() => { if (!name.trim()) draft.setName(workflow.name || 'Automation') }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className="field-sizing-content h-8 max-w-72 min-w-16 truncate rounded-md border border-transparent bg-transparent px-1.5 -mx-1.5 outline-none hover:border-input focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40" />
      {workflow.campaign && <span className="flex max-md:hidden"><CampaignBadge /></span>}
      <StateBadge workflow={workflow} className="@max-[22rem]:[font-size:0]" />
    </span>
  )
  const actionsBar = (
    <>
      <span className={cn('min-w-11 text-right text-xs text-muted-foreground', !stale && save !== 'failed' && '@max-[26rem]:hidden')} aria-live="polite">{stale ? 'Not saved' : save === 'failed' ? <button type="button" className="text-destructive hover:underline" onClick={() => void draft.flush().catch(showError)}>Not saved<span className="@max-[22rem]:sr-only">. Try again</span></button> : save === 'saving' ? 'Saving' : 'Saved'}</span>
      {roomy && showTest && <Button variant="outline" size="sm" aria-pressed={test.open} onClick={openTest}><FlaskConical />Test</Button>}
      {on && list && (roomy || !main) && <Button variant="outline" size="sm" disabled={!!power.busy} onClick={() => power.pause(workflow)}><Pause />Pause</Button>}
      {roomy && both && <Button variant="outline" size="sm" disabled={!!power.busy} onClick={() => power.start(workflow)}>Turn on for real</Button>}
      {main && <Button size="sm" disabled={!!power.busy} onClick={() => main.run(workflow)}>{'short' in main && main.short ? <><span className="@max-[22rem]:hidden">{main.label}</span><span className="@min-[22rem]:hidden">{main.short}</span></> : main.label}</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More" className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setAdding(true)}><UserPlus />Add people</DropdownMenuItem>
          {!(roomy && showTest) && <DropdownMenuItem onSelect={openTest}><FlaskConical />Test</DropdownMenuItem>}
          {both && !roomy && <DropdownMenuItem onSelect={() => power.start(workflow)}><Power />Turn on for real</DropdownMenuItem>}
          {on && (!list || (main && !roomy)) && <DropdownMenuItem onSelect={() => power.pause(workflow)}><Pause />Pause</DropdownMenuItem>}
          {(on || state === 'paused') && <DropdownMenuItem onSelect={() => power.turnOff(workflow)}><Power />Turn off</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => void duplicate()}><Copy />Duplicate</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => void removeAll()}><Trash2 />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
  return (
    <BuilderContext value={value}><CardsContext value={cards}>
      <Page title={title} back={{ to: lastList.url, label: 'Automations' }} actions={actionsBar} bar={bar} flush>
        <div className="flex h-full flex-col">
          <div className="@container flex shrink-0 items-center border-b">
            <TabBar aria-label="Automation" className="min-w-0 flex-1 border-b-0 @2xl:flex-none">
              <TabButton active={tab === 'steps'} onClick={() => openTab(null)}>Steps</TabButton>
              <TabButton active={tab === 'people'} count={total} onClick={() => openTab('people')}>People</TabButton>
              <TabButton active={tab === 'stats'} onClick={() => openTab('stats')}>Stats</TabButton>
              <TabButton active={tab === 'settings'} onClick={() => openTab('settings')}>Settings</TabButton>
            </TabBar>
            <Standing workflow={workflow} onAdd={addPeople} inSettings={tab === 'settings'} />
          </div>
          {stale && (
            <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-warning/10 px-4 py-2 text-[13px]">
              <span className="min-w-48 flex-1 text-pretty">{stale.by} changed the steps a moment ago. What you did since is not saved.</span>
              <span className="flex gap-2"><Button size="xs" variant="outline" onClick={() => void lookAtTheirs()}>Look at it</Button><Button size="xs" variant="outline" onClick={() => void keepAsCopy()}>Keep mine as a copy</Button></span>
            </div>
          )}
          {tab === 'people' ? <div className="min-h-0 flex-1"><PeopleTab workflow={workflow} onAdd={addPeople} /></div>
            : tab === 'stats' ? <div className="min-h-0 flex-1 overflow-y-auto"><StatsTab workflow={workflow} /></div>
            : tab === 'settings' ? <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6"><SettingsTab workflow={workflow} /></div> : (
            <div ref={columns} className="min-h-0 flex-1">
              <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_, { isUserInteraction }) => { if (isUserInteraction) requestAnimationFrame(saveWidth) }}>
                <ResizablePanel id="automation-steps" minSize={280}>
                  <div className="@container relative h-full overflow-hidden">
                    {lines ? <><Outline people={!!workflow.settings.sending} />{!isMobile && <ListTools />}</> : <Canvas layout={layout} focus={test.now ?? selected} />}
                    {!test.open && <AskAi ai={ai} review={shown} onReview={setReview} />}
                  </div>
                </ResizablePanel>
                {!isMobile && side && !widthsPending && <ResizableHandle data-step-panel aria-label="Resize the settings" />}
                {!isMobile && side && !widthsPending && <ResizablePanel key={panel} id={`automation-${panel}`} defaultSize={widths[panel] ?? (email ? Math.min(960, window.innerWidth / 2) : 384)} minSize={320} groupResizeBehavior="preserve-pixel-size"><aside data-step-panel aria-label={test.open ? 'Test' : 'Step settings'} className="flex h-full flex-col bg-background">{side}</aside></ResizablePanel>}
              </ResizablePanelGroup>
              {isMobile && <Sheet open={!!side} onOpenChange={o => { if (!o) closeSide() }}><SheetContent data-step-panel className={cn('w-full gap-0 [&>button]:hidden', !email && 'sm:max-w-md')} onOpenAutoFocus={e => e.preventDefault()}><SheetTitle className="sr-only">{test.open ? 'Test' : 'Step settings'}</SheetTitle><SheetDescription className="sr-only">Changes save by themselves.</SheetDescription>{side}</SheetContent></Sheet>}
            </div>
          )}
        </div>
      </Page>
      <RunSheet runId={runId} onClose={() => setParam({ run: null, tab: 'people' })} onStep={stepId => { setOpen({ id: stepId, branch: null }); setParam({ tab: null, run: null, status: null, at: null, step: stepId }, false) }} />
      <AddPeopleDialog workflowId={id} open={adding} onOpenChange={setAdding} />
      {power.dialog}
    </CardsContext></BuilderContext>
  )
}

/** Beside the tabs: what goes out next and how far it is, or what holds it up and the one thing to do about it. */
function Standing({ workflow: w, onAdd, inSettings }: { workflow: WorkflowSummary; onAdd: () => void; inSettings: boolean }) {
  useNow()
  const state = stateOf(w)
  if (!isList(w) || !w.people.total || state === 'draft' || state === 'off') return null
  const h = state === 'on' ? w.holdUp : null, done = Math.round(progress(w) * 100)
  const text = h ? h.text : state === 'paused' ? w.pausedReason ?? 'Nothing goes out until you carry on' : w.finishedAt ? 'Finished, everyone is through' : nextText(w.nextSendAt)
  const share = () => api.post<{ people: number }>(`/workflows/${w.id}/mailboxes/${h!.mailboxId}/let-go`).then(r => toast(`${people(r.people)} go on from the other mailboxes`), showError)
  return (
    <div className="ml-auto flex min-w-0 items-center gap-3 px-4 text-[13px] text-muted-foreground @max-2xl:hidden">
      {text && <span className={cn('min-w-0 truncate', h && !h.calm && 'text-foreground')} title={text}>{text}</span>}
      {h?.action === 'sign_in' && <Button asChild size="xs" variant="outline"><Link to={`/workflows?tab=mailboxes${h.mailboxId ? `&box=${h.mailboxId}` : ''}`}>Sign in</Link></Button>}
      {h?.action === 'share_out' && h.mailboxId && <Button size="xs" variant="outline" onClick={() => void share()}>Share them over the others</Button>}
      {h?.action === 'add_people' && <Button size="xs" variant="outline" onClick={onAdd}>Add people</Button>}
      {h?.action === 'settings' && !inSettings && <Button asChild size="xs" variant="outline"><Link to="?tab=settings">Open settings<ArrowRight /></Link></Button>}
      <span role="img" aria-label={`${(w.people.total - w.people.waiting).toLocaleString()} of ${people(w.people.total)} started`} title={`${(w.people.total - w.people.waiting).toLocaleString()} of ${people(w.people.total)} started`} className="flex shrink-0 items-center gap-3 tabular-nums"><span className="h-1 w-20 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${done}%` }} /></span>{done}%</span>
    </div>
  )
}
