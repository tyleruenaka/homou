import { queryOptions, useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PARTS } from '@shared/connections'
import { COMPANY, companyOf, fullName, isTier, plainName, ranOn, unfit, type CompanyKey, type CompanyState, type ConnectInput, type Model, type ModelChoice, type ModelId, type ModelsView, type ModelTier, type ModelUse } from '@shared/models'
import { api, showError } from '@/lib/api'
import { queryClient } from '@/lib/queries'

export const MODELS_KEY = ['ai', 'models']
const MODELS = queryOptions({ queryKey: MODELS_KEY, queryFn: () => api.get<ModelsView>('/ai/models'), placeholderData: prev => prev })
/** Every company, its models, and what is used when nothing else was chosen. */
export const useModels = () => useQuery(MODELS)
const put = (view: ModelsView) => { queryClient.setQueryData(MODELS_KEY, view); return view }

/** What a choice comes down to. `gone`: its company is not connected any more, or took it away. Also when it is only the default that is gone. */
export type Chosen = { id: ModelId | null; name: string; /** Next to the logo of its company. */ short: string; company: CompanyKey | null; model?: Model; state?: CompanyState; tier: ModelTier | null; gone: boolean }
export function resolve(view: ModelsView | undefined, choice: ModelChoice): Chosen {
  const tier = isTier(choice) ? choice : null, id = isTier(choice) ? view?.uses[choice] ?? null : choice
  const model = view?.models.find(m => m.id === id), company = id && companyOf(id), state = view?.companies.find(c => c.key === company)
  return { id, name: id ? fullName(id, model?.name) : '', short: id ? model?.name || plainName(id) : '', company, model, state, tier, gone: !!view && !!id && (!state?.connected || (!model && state.listedAt !== null)) }
}
/** The name of what answered, for the small print. */
export function answeredBy(view: ModelsView | undefined, model: string | null): string {
  const id = ranOn(model)
  return id ? resolve(view, id).name : model ?? ''
}

export const connected = (view: ModelsView | undefined) => view?.companies.filter(c => c.connected) ?? []
const working = (c: CompanyState) => c.connected && (!c.problem || (!!c.problem.until && c.problem.until < Date.now()))
/** The model of a company for the same kind of work. */
export function closest(view: ModelsView, company: CompanyKey, tier: ModelTier = 'smart', use: ModelUse = 'tools'): Model | undefined {
  const fits = view.models.filter(m => m.company === company && !unfit(m, use))
  return fits.find(m => m.top && m.tier === tier) ?? fits.find(m => m.tier === tier) ?? fits.find(m => m.top) ?? fits[0]
}
/** What can take over when one company does not answer: the closest model of every other one that is connected and works. */
export function insteadOf(view: ModelsView | undefined, failed: { company?: CompanyKey | null; model?: ModelId | null }, use: ModelUse = 'tools'): Model[] {
  const tier = view?.models.find(m => m.id === failed.model)?.tier ?? 'smart'
  return view?.companies.filter(c => working(c) && c.key !== failed.company).flatMap(c => closest(view, c.key, tier, use) ?? []) ?? []
}

/** For an answer that failed a while ago: its company, when that still does not work or does not have the model any more. */
export function brokenAt(view: ModelsView | undefined, model: string | null) {
  const id = ranOn(model), at = id && resolve(view, id)
  return at && at.company && (at.gone || at.state?.problem) ? { company: at.company, model: id } : undefined
}

/** What new chats start with, when you picked something in one. */
export const CHAT_PREF = 'ai_chat_model'
/** Changes the default, the one for quick jobs, or both, for everything that follows them. New chats follow the default again too. */
export async function choose(patch: { smart?: ModelId | null; fast?: ModelId | null }) {
  const before = queryClient.getQueryData<ModelsView>(MODELS_KEY)
  if (before) put({ ...before, chosen: { ...before.chosen, ...patch }, uses: { ...before.uses, ...Object.fromEntries(Object.entries(patch).filter(([, id]) => id)) } })
  try {
    const view = put(await api.patch<ModelsView>('/ai/models', patch))
    if (patch.smart !== undefined && queryClient.getQueryData<Record<string, unknown>>(['prefs'])?.[CHAT_PREF]) { queryClient.setQueryData<Record<string, unknown>>(['prefs'], p => ({ ...p, [CHAT_PREF]: null })); void api.put(`/prefs/${CHAT_PREF}`, { value: null }) }
    return view
  } catch (err) { if (before) put(before); showError(err); return null }
}
/** One company for everything that follows the default, with a way back. */
export async function switchTo(company: CompanyKey) {
  const before = queryClient.getQueryData<ModelsView>(MODELS_KEY)
  if (!before) return false
  const next = { smart: closest(before, company, 'smart')?.id ?? null, fast: closest(before, company, 'fast', 'words')?.id ?? null }
  if (!await choose(next)) return false
  toast.success(`${COMPANY[company].name} is your default now`, { description: 'For everything where you did not choose something else.', action: { label: 'Undo', onClick: () => void choose(before.chosen) } })
  return true
}

// ---- Connecting ----

export const callIt = (company: CompanyKey) => (company === 'perplexity' ? `${PARTS.perplexity} with Perplexity` : COMPANY[company].name)
export const useConnect = (company: CompanyKey, onDone?: () => void) => useMutation({
  mutationFn: (way: ConnectInput) => api.post<ModelsView>(`/ai/companies/${company}/connect`, way), onError: () => {},
  onSuccess: view => { put(view); toast.success(`${callIt(company)} is connected`, { id: 'connected' }); onDone?.() },
})
/** Opens the company's own page. For Claude it is Claude Code that opens it. What happens there comes back by itself. */
export const useSignin = (company: CompanyKey) => useMutation({ mutationFn: () => api.post<{ url: string | null }>(`/ai/companies/${company}/signin`), onError: () => {}, onSuccess: ({ url }) => { if (url) window.open(url, '_blank', 'noopener') } })
export const useStopSignin = () => useMutation({ mutationFn: () => api.del<ModelsView>('/ai/companies/claude/signin'), onSuccess: put })
export const disconnect = (company: CompanyKey) => api.del<ModelsView>(`/ai/companies/${company}`).then(view => { put(view); toast(`${callIt(company)} is disconnected`) }, showError)
export const useRefresh = (company: CompanyKey) => useMutation({ mutationFn: () => api.post<ModelsView>(`/ai/companies/${company}/refresh`), onSuccess: put })

/** How a model is called next to the name of its company. */
export const shortName = (m: Pick<Model, 'id' | 'name'>) => m.name || plainName(m.id)
