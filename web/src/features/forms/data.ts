import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { FormAnswerRow, FormKind, FormRow, FormSettings, FormStats, FormTemplate, FormView } from '@shared/forms'
import { api, qs, showError } from '@/lib/api'
import { putBack, queryClient } from '@/lib/queries'

export type FormPatch = Partial<Pick<FormView, 'name' | 'content'>> & { settings?: Partial<FormSettings> }
export const formKey = (id: string) => ['forms', 'one', id]
export const useForms = () => useQuery({ queryKey: ['forms', 'list'], queryFn: () => api.get<FormRow[]>('/forms') })
export const useForm = (id: string) => useQuery({ queryKey: formKey(id), queryFn: () => api.get<FormView>(`/forms/${id}`) })
export const useFormTemplates = () => useQuery({ queryKey: ['form-templates'], queryFn: () => api.get<FormTemplate[]>('/forms/templates') })
export const useFormStats = (id: string, range: string) => useQuery({ queryKey: ['form-answers', id, 'stats', range], queryFn: () => api.get<FormStats>(`/forms/${id}/stats${qs({ range })}`) })

const keep = (form: FormView) => { queryClient.setQueryData(formKey(form.id), form); return form }
export const patchForm = async (id: string, patch: FormPatch) => keep(await api.patch<FormView>(`/forms/${id}`, patch))
export const publishForm = async (id: string) => keep(await api.post<FormView>(`/forms/${id}/publish`, {}))
export const formOffline = async (id: string) => keep(await api.post<FormView>(`/forms/${id}/offline`, {}))

const LIST = ['forms', 'list']
const setList = (change: (rows: FormRow[]) => FormRow[]) => queryClient.setQueryData<FormRow[]>(LIST, old => old && change(old))
export const makeForm = async (input: { kind: FormKind; template?: string; name?: string }) => keep(await api.post<FormView>('/forms', input))
export const writeForm = async (ask: string, kind: FormKind) => keep(await api.post<FormView>('/forms/write', { ask, kind }))
export const copyForm = async (id: string) => keep(await api.post<FormView>(`/forms/${id}/copy`, {}))
export async function deleteForm(form: { id: string; name: string }, leave?: () => void) {
  const before = queryClient.getQueryData<FormRow[]>(LIST)
  setList(rows => rows.filter(f => f.id !== form.id))
  try { await api.del(`/forms/${form.id}`) } catch (err) { queryClient.setQueryData(LIST, before); return showError(err) }
  leave?.()
  toast(`Deleted "${form.name}"`, { duration: 10_000, action: { label: 'Undo', onClick: () => void api.post(`/forms/${form.id}/back`, {}).then(() => queryClient.invalidateQueries({ queryKey: ['forms'] }), showError) } })
}
export async function saveSettings(form: FormView, settings: Partial<FormSettings>) {
  queryClient.setQueryData<FormView>(formKey(form.id), old => old && { ...old, settings: { ...old.settings, ...settings } })
  try { await patchForm(form.id, { settings }) } catch (err) { putBack('forms')(err) }
}
type AnswerPage = { rows: FormAnswerRow[]; total: number }
export const useAllAnswers = (id: string, search: string) => useInfiniteQuery({
  queryKey: ['form-answers', id, 'all', search], initialPageParam: 0, placeholderData: keepPreviousData,
  queryFn: ({ pageParam }): Promise<AnswerPage> => api.get<AnswerPage>(`/forms/${id}/answers${qs({ search, skip: pageParam })}`),
  getNextPageParam: (last, all) => { const have = all.reduce((n, p) => n + p.rows.length, 0); return last.rows.length && have < last.total ? have : undefined },
})
