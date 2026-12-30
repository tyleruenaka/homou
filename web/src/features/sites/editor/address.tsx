import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useForms } from '@/features/forms/data'
import { useSearchParams } from '@/hooks/use-search-params'
import { useCanvas, useEditor, useSections } from './context'
import { elementOf } from './html'

export function Address() {
  const { canvas } = useEditor(), { selected } = useCanvas(canvas), [params, setParams] = useSearchParams(), { data: forms } = useForms(), { sections, say } = useSections()
  const put = (key: string, value: string | null) => setParams(p => { if (value) p.set(key, value); else p.delete(key); return p }, { replace: true })
  const section = params.get('section'), now = selected?.parent() ? canvas.numberOf(selected) : null, told = useRef<string | null>(null), taking = useRef(false)
  useEffect(() => {
    if (!section || section === told.current) return
    const there = canvas.byNumber(section)
    if (!there) return put('section', now)
    told.current = section
    taking.current = section !== now
    canvas.select(there, true)
  }, [section])
  useEffect(() => {
    if (taking.current) { taking.current = false; return }
    if (now === told.current) return
    told.current = now
    put('section', now)
  }, [now])

  const wanted = params.get('add'), added = useRef<string | null>(null)
  useEffect(() => {
    if (!wanted) { added.current = null; return }
    if (!forms || !sections || added.current) return
    added.current = wanted
    put('add', null)
    const form = forms.find(f => `form:${f.id}` === wanted), ready = sections.find(s => s.key === 'form-middle'), el = ready && elementOf(say(ready))
    if (!form || !el) return void toast('This form is not there any more')
    el.querySelector('[data-homou=form]')!.setAttribute('data-id', form.id)
    if (form.kind !== 'form') { el.querySelector('[data-slot=title]')!.textContent = form.name; el.querySelector('[data-slot=text]')?.remove() }
    canvas.insert(el.outerHTML, canvas.sections().length)
    toast.success(`"${form.name}" is at the end of this page`, { description: 'Move it with the arrows above it.' })
  }, [wanted, forms, sections])
  return null
}
