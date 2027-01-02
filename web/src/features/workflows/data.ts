import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { ChangeCheck, Check } from '@shared/campaigns'
import { accountFields, appointmentFields, assignedFields, companyFields, contactFields, formFields, hostFields, knowledgeFields, messageFields, nowFields, opportunityFields, type FieldDef } from '@shared/fields'
import type { Agent, SettingsPatch, Workflow, WorkflowGraph, WorkflowLog, WorkflowSettings, WorkflowStep } from '@shared/types'
import type { WorkflowRunView, WorkflowSummary } from '@shared/views'
import { eachStep, emailFields, outputsBefore, stepDef, triggerDef, type FilterScope } from '@shared/workflows'
import { useAssignees } from '@/components/app/person'
import { useAgents } from '@/features/ai/data'
import { useWorkflows } from '@/features/contacts/data'
import { useSmartLists } from '@/features/contacts/smart-lists'
import { useForms } from '@/features/forms/data'
import { useResults } from '@/features/phone/results'
import { api, qs } from '@/lib/api'
import { own } from '@/lib/place'
import { putBack, queryClient as qc, useCalendars, useContact, useContactSearch, useFields, useFieldSources, useKnowledgeList, usePipelines, usePref, useTags, useValues } from '@/lib/queries'
import type { Names } from './describe'

export { useAgents, useForms, useWorkflows, useSmartLists }
export type RunDetail = WorkflowRunView & { logs: WorkflowLog[] }
export type StepCounts = Record<string, { done: number; waiting: number; failed: number; paths?: Record<string, number> }>
const LIST = ['workflows', 'list'], one = (id: string) => ['workflows', 'one', id]
/** Opened from the list it is there at once. */
export const useWorkflow = (id: string, enabled = true) => useQuery({ enabled, queryKey: one(id), queryFn: () => api.get<WorkflowSummary>(`/workflows/${id}`).then(withPatches), placeholderData: () => qc.getQueryData<WorkflowSummary[]>(LIST)?.find(w => w.id === id) })
/** How many stand at each step, for the cards. */
export const useCounts = (id: string) => useQuery({ queryKey: ['workflows', 'counts', id], queryFn: () => api.get<StepCounts>(`/workflows/${id}/counts`) })
/** Never an old answer: what somebody just went away to set up changes it. */
export const useCheck = (id: string, practice = false, enabled = true) => useQuery({ queryKey: ['workflows', 'check', id, practice], queryFn: () => api.get<Check>(`/workflows/${id}/check${qs({ practice: practice || null })}`), enabled, staleTime: 0, placeholderData: keepPreviousData })
export const useChanges = (id: string, enabled = true) => useQuery({ queryKey: ['workflows', 'changes', id], queryFn: () => api.get<ChangeCheck>(`/workflows/${id}/changes`), enabled })
export const useRun = (id: string | null) => useQuery({ queryKey: ['workflow-runs', 'one', id], queryFn: () => api.get<RunDetail>(`/workflows/runs/${id}`), enabled: !!id })

export const lastList = { url: '/workflows' }

// ---- Changing one ----

/** Puts a change on screen everywhere this automation is shown. */
export function show(id: string, edit: (w: WorkflowSummary) => WorkflowSummary) {
  qc.setQueryData<WorkflowSummary>(one(id), w => w && edit(w))
  qc.setQueryData<WorkflowSummary[]>(LIST, all => all?.map(w => (w.id === id ? edit(w) : w)))
}
export type WorkflowPatch = { folder?: string | null; settings?: SettingsPatch; wordingsOff?: string[] }
/** The way the server merges settings: key by key. */
export const mergeSettings = (s: WorkflowSettings, { email, sending, ...own }: SettingsPatch): WorkflowSettings => ({ ...s, ...own, ...(email && { email: { ...s.email, ...email } }), ...(sending !== undefined && { sending: sending && s.sending ? { ...s.sending, ...sending } : sending as WorkflowSettings['sending'] }) })
const patched = (w: WorkflowSummary, { settings, ...rest }: WorkflowPatch): WorkflowSummary => ({ ...w, ...rest, ...(settings && { settings: mergeSettings(w.settings, settings) }) })
/** Changes that are on their way. Something read from the server meanwhile does not know them yet, and a switch would jump back for a moment. */
const going = new Map<string, WorkflowPatch[]>()
export const withPatches = (w: WorkflowSummary) => (going.get(w.id) ?? []).reduce(patched, w)
/** Settings and switched-off wordings count at once. Shows it first, saves it, and brings back what is saved when that fails. */
export async function patchWorkflow(id: string, patch: WorkflowPatch) {
  going.set(id, [...going.get(id) ?? [], patch])
  show(id, w => patched(w, patch))
  const over = () => { const left = going.get(id)!.filter(p => p !== patch); if (left.length) going.set(id, left); else going.delete(id) }
  try { const saved = await api.patch<Workflow>(`/workflows/${id}`, patch); over(); show(id, w => withPatches({ ...w, settings: saved.settings, wordingsOff: saved.wordingsOff, folder: saved.folder })); return true } catch (err) { over(); putBack('workflows')(err); return false }
}
export async function copyWorkflow(id: string) { return api.post<Workflow>(`/workflows/${id}/duplicate`) }
/** Gone from the list at once, and back if the server says no. `leave` goes to another screen first, so its own page does not ask for it once more. */
export async function deleteWorkflow(id: string, leave?: () => void | Promise<void>) {
  qc.setQueryData<WorkflowSummary[]>(LIST, all => all?.filter(w => w.id !== id))
  await leave?.()
  api.del(`/workflows/${id}`).catch(putBack('workflows'))
}

/** Names for every id an automation can hold. */
export function useNames(): Names {
  const customFields = useFields().data, tags = useTags().data, pipelines = usePipelines().data, calendars = useCalendars().data, workflows = useWorkflows().data, agents = useAgents().data, lists = useSmartLists().data, values = useValues().data, results = useResults(), forms = useForms().data, knowledge = useKnowledgeList().data, { team, callIt } = useAssignees()
  return useMemo(() => {
    const map = (rows: { id: string; name: string }[] | undefined) => new Map(rows?.map(r => [r.id, r.name]))
    const all = { tag: map(tags), pipeline: map(pipelines), stage: map(pipelines?.flatMap(p => p.stages)), calendar: map(calendars), workflow: map(workflows), agent: map(agents), smart_list: map(lists), custom_value: new Map(values?.map(v => [v.key, v.name])), call_result: map(results.filter(r => !r.gone)), form: map(forms), form_end: map(forms?.flatMap(f => (f.ends ?? []).map(e => ({ id: e.id, name: e.title })))) }
    const sources = { customFields: customFields ?? [], tags: tags ?? [], pipelines: pipelines ?? [], calendars, team }
    const fields: FieldDef[] = [...contactFields(sources), ...companyFields(sources), ...opportunityFields(sources), ...appointmentFields(sources), ...messageFields, ...formFields, ...nowFields, ...accountFields, ...assignedFields(sources), ...hostFields(sources), ...(values ?? []).map(v => ({ path: `custom_values.${v.key}`, label: v.name, kind: 'text' as const })), ...knowledgeFields({ knowledge }, true)]
    const byPath = new Map(fields.map(f => [f.path, f]))
    return { of: (kind, id) => all[kind].get(String(id)), field: path => byPath.get(path), ...(team.length && { person: (id: string) => (id === team[0].id ? 'you' : callIt(id)) }) }
  }, [customFields, tags, pipelines, calendars, workflows, agents, lists, values, results, forms, knowledge, team])
}
const SCOPES: FilterScope[] = ['form', 'contact', 'company', 'opportunity', 'appointment', 'message']
/** The record types a trigger brings along, or, for a step, what any trigger or earlier step can have brought. */
export function scopesFor(graph: WorkflowGraph, at: { triggerId?: string; stepId?: string }): FilterScope[] {
  const triggers = at.triggerId ? graph.triggers.filter(t => t.id === at.triggerId) : graph.triggers
  const found = new Set<FilterScope>(['contact', 'company', ...triggers.flatMap(t => triggerDef(t.type)?.scopes ?? [])])
  if (at.stepId) {
    let before = true
    eachStep(graph.steps, s => {
      if (s.id === at.stepId) before = false
      if (!before) return
      if (s.type === 'create_opportunity') found.add('opportunity')
      if (s.type === 'book_appointment') found.add('appointment')
      if (s.type === 'wait_reply' || s.type === 'wait_until') found.add('message')
    })
  }
  return SCOPES.filter(s => found.has(s) && (s !== 'form' || !at.stepId))
}
/** The fields a condition can look at from this place in the automation. */
export function useConditionFields(graph: WorkflowGraph, at: { triggerId?: string; stepId?: string }): FieldDef[] {
  const sources = useFieldSources(), scopes = scopesFor(graph, at)
  const by: Record<FilterScope, () => FieldDef[]> = { contact: () => contactFields(sources), company: () => companyFields(sources), opportunity: () => opportunityFields(sources), appointment: () => appointmentFields(sources), message: () => messageFields, form: () => formFields }
  return [...(at.stepId ? emailFields(graph, at.stepId) : []), ...scopes.flatMap(s => by[s]()), ...nowFields, ...(at.stepId ? outputsBefore(graph, at.stepId) : [])]
}

const MESSAGES = ['send_sms', 'send_email', 'ai_call']
export const writesToPeople = (graph: WorkflowGraph) => { let found = false; eachStep(graph.steps, s => { if (!s.disabled && MESSAGES.includes(s.type)) found = true }); return found }
/** Texts somebody who did not just write to you. Those need to have agreed to texts, which most new contacts were never asked. */
export const textsByItself = (graph: WorkflowGraph) => { let found = false; eachStep(graph.steps, s => { if (!s.disabled && s.type === 'send_sms' && !s.config.approve) found = true }); return found && graph.triggers.some(t => t.type !== 'customer_replied') }
export const agentWrites = (agent: Pick<Agent, 'tools'>) => agent.tools.some(t => MESSAGES.includes(t.name) && t.mode !== 'off')

/** The person whose details fill in previews and tests. Remembered, and the newest contact until one is chosen. */
export function usePreviewContact() {
  const [saved, save, loading] = usePref<string | null>('workflow_preview_contact', null)
  const chosen = useContact(saved)
  const first = useContactSearch('').data?.rows[0]
  const contact = saved && !chosen.isError ? chosen.data : first
  return { contact: loading ? undefined : contact, choose: save }
}

/** What people reach for most, by how often this account uses it, topped up with sensible ones. */
const COMMON = ['send_sms', 'wait', 'if_else', 'create_task', 'ai_write', 'send_email', 'add_tag', 'wait_reply']
export function mostUsed(graphs: WorkflowGraph[], n = 5): string[] {
  const uses = new Map<string, number>()
  for (const g of graphs) eachStep(g.steps, s => { uses.set(s.type, (uses.get(s.type) ?? 0) + 1) })
  const score = (type: string) => (uses.get(type) ?? 0) + (COMMON.includes(type) ? (COMMON.length - COMMON.indexOf(type)) / 10 : 0)
  return [...new Set([...COMMON, ...uses.keys()])].filter(t => stepDef(t)).sort((a, b) => score(b) - score(a)).slice(0, n)
}

// ---- Copied steps ----

/** Kept in the browser so a step can be pasted into another automation. */
const CLIP = own('crm-copied-step')
export const copyToClipboard = (step: WorkflowStep) => localStorage.setItem(CLIP, JSON.stringify(step))
export function copiedStep(): WorkflowStep | null { try { const s = JSON.parse(localStorage.getItem(CLIP) ?? 'null'); return s && stepDef(s.type) ? s : null } catch { return null } }
