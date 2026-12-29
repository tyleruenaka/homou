import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { nextStep, problemsIn, STEPS, warningsIn, type Place, type Problems, type RegistrationForm, type RegistrationView, type StepKey } from '@shared/registration'
import { useSearchParams } from '@/hooks/use-search-params'
import { ApiError, api, showError } from '@/lib/api'
import { at } from '@/lib/place'

const KEY = ['registration']
export const useRegistration = (enabled = true) => useQuery({ queryKey: KEY, enabled, queryFn: () => api.get<RegistrationView>('/phone/registration'), refetchInterval: q => (q.state.data?.way.running || !q.state.data?.lastLookAt ? 5_000 : 60_000) })
/** Every click answers with the new state, so nothing waits for a second request. */
export function useAct<V = void>(path: string | ((v: V) => string), body?: (v: V) => unknown, onError: (err: ApiError, v: V) => void = showError) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => api.post<RegistrationView>(`/phone/registration${typeof path === 'string' ? path : path(v)}`, body?.(v)), onSuccess: view => { qc.setQueryData(KEY, view) },
    onError: (err: Error, v: V) => { void qc.invalidateQueries({ queryKey: KEY }); onError(err as ApiError, v) },
  })
}

type Field = keyof RegistrationForm | 'taxId'
export type Wizard = {
  view: RegistrationView
  form: RegistrationForm
  set: (patch: Partial<RegistrationForm>) => void
  /** Saves what is typed but not saved yet. */
  flush: () => Promise<void>
  /** Only what somebody has been at, so an empty form does not start out red. */
  shown: Problems
  open: Problems
  warnings: Problems
  touch: (field: Field) => void
  /** Shows everything that is still open and goes to the first one. */
  point: () => void
  step: StepKey
  go: (place: Place | StepKey) => void
  taxId: string
  setTaxId: (value: string) => void
}
const Context = createContext<Wizard | null>(null)
export const WizardProvider = Context
export const useWizard = () => use(Context)!

/** Kept in this tab only. It is never sent anywhere and gone after a reload. */
const held = { taxId: '' }

export function useWizardState(view: RegistrationView): Wizard {
  const qc = useQueryClient(), [params, setParams] = useSearchParams()
  // Decided once. A step that is filled in must not walk away under somebody's hands.
  const [first] = useState(() => nextStep(view)), wanted = params.get('step'), step = STEPS.find(s => s.key === wanted)?.key ?? first
  const [edits, setEdits] = useState<Partial<RegistrationForm>>({}), latest = useRef(edits), timer = useRef<ReturnType<typeof setTimeout>>(undefined), line = useRef<Promise<unknown>>(Promise.resolve())
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set()), [taxId, setTax] = useState(held.taxId)
  const keep = (next: Partial<RegistrationForm>) => { latest.current = next; setEdits(next) }
  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const sent = latest.current
    if (Object.keys(sent).length) line.current = line.current.then(async () => {
      // What was typed since stays on screen, and what could not be saved goes back to what it was.
      const done = () => keep(Object.fromEntries(Object.entries(latest.current).filter(([k, v]) => sent[k as keyof RegistrationForm] !== v)))
      try { const next = await api.patch<RegistrationView>('/phone/registration', sent); qc.setQueryData(KEY, next); done() } catch (err) { showError(err); if (err instanceof ApiError && err.code !== 'offline') done() }
    })
    await line.current
  }, [qc])
  const set = useCallback((patch: Partial<RegistrationForm>) => { keep({ ...latest.current, ...patch }); clearTimeout(timer.current); timer.current = setTimeout(() => void flush(), 500) }, [flush])
  useEffect(() => () => { void flush() }, [flush])

  const form = useMemo(() => ({ ...view.form, ...edits }), [view.form, edits]), open = useMemo(() => problemsIn(form, step), [form, step])
  // What the last check found stands at the field it leads to, until something is changed.
  const found = view.checks?.current ? view.checks.list : undefined, warnings = useMemo(() => ({ ...warningsIn(form), ...Object.fromEntries((found ?? []).flatMap(c => (c.state === 'fix' && c.place && 'step' in c.place && c.place.field ? [[c.place.field, c.text] as const] : [])).reverse()) }) as Problems, [form, found])
  const shown = Object.fromEntries(Object.entries(open).filter(([k]) => touched.has(k)))
  const focus = useCallback((field?: string) => { requestAnimationFrame(() => { const el = field && document.querySelector<HTMLElement>(`[data-field="${field}"]`); if (!el) return; el.scrollIntoView({ block: 'center' }); (el.querySelector<HTMLElement>('input:not([type=hidden]),textarea,button,[tabindex]') ?? el).focus({ preventScroll: true }) }) }, [])
  const go = useCallback((place: Place | StepKey) => {
    const to = typeof place === 'string' ? { step: place } : place
    if ('url' in to) return void (to.url.startsWith('/') ? window.open(at(to.url), '_self', 'noreferrer') : window.open(to.url, '_blank', 'noreferrer'))
    void flush()
    setParams(old => { const next = new URLSearchParams(old); next.set('step', to.step); if (to.field) next.set('field', to.field); else next.delete('field'); return next })
  }, [flush, setParams])
  const field = params.get('field')
  useEffect(() => { if (field) focus(field) }, [field, step, focus])
  return {
    view, form, set, flush, shown, open, warnings, step, go, taxId,
    touch: name => setTouched(old => (old.has(name) ? old : new Set([...old, name]))),
    point: () => { setTouched(new Set([...touched, ...Object.keys(open)])); focus(Object.keys(open)[0]) },
    setTaxId: value => { held.taxId = value; setTax(value) },
  }
}
