import type { FieldType, FormAnswer, FormContent, FormEnd, FormField, FormKind, FormRule, FormStep } from '../forms.ts'

export type Answers = Record<string, string | string[]>
export type Way = { steps: { step: FormStep; fields: FormField[] }[]; answers: Answers; end: string | null }
export type Checked = { values: Answers; errors: Record<string, string>; score: number; most: number; end: string; texts: boolean }
type Quiz = Pick<FormContent, 'steps' | 'ends' | 'by'>

export function formLogic() {
  const TELLS: FieldType[] = ['heading', 'words', 'image', 'line'], PICKS: FieldType[] = ['select', 'choice', 'choices', 'yesno']
  const OTHER = 'other:', MAIL = /^[^\s@<>"',;:\\()[\]]+@[^\s@<>"',;:\\()[\]]+\.[^\s@<>"',;:\\()[\].]{2,}$/
  const asks = (f: FormField) => !TELLS.includes(f.type) && f.type !== 'consent'
  const list = (v: string | string[] | undefined) => (Array.isArray(v) ? v : [v ?? '']).filter(x => x.trim())
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const digits = (v: string) => v.replace(/[$€£\s]|,(?=\d{3}(\D|$))/g, '').replace(',', '.')
  const isPhone = (v: string) => /^[+(\d][\d\s().x/-]*$/i.test(v) && (v.startsWith('+') ? /^\d{8,15}$/ : /^1?[2-9]\d{9}$/).test(v.replace(/\D/g, ''))
  const tidy = (v: unknown, max: number, lines = false) => (typeof v === 'string' ? v.slice(0, 20_000).replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]+/g, ' ').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '')

  function holds({ field, op, value }: FormRule['when'][number], answers: Answers) {
    const given = list(answers[field]), is = (x: string) => same(x, value) || (value === 'other' && x.startsWith(OTHER))
    switch (op) {
      case 'filled': return given.length > 0
      case 'empty': return !given.length
      case 'is': return given.some(is)
      case 'is_not': return !given.some(is)
      case 'has': return given.some(x => is(x) || (!Array.isArray(answers[field]) && x.toLowerCase().includes(value.trim().toLowerCase())))
      default: {
        if (!given.length || !value.trim()) return false
        const [a, b] = [given[0], value].map(x => Number(digits(x))), by = Number.isNaN(a) || Number.isNaN(b) ? given[0].localeCompare(value) : a - b
        return op === 'more' ? by > 0 : by < 0
      }
    }
  }
  function fits(rule: FormRule | null | undefined, answers: Answers) {
    const when = rule?.when.filter(w => w.field) ?? []
    return !when.length || (rule!.match === 'any' ? when.some(w => holds(w, answers)) : when.every(w => holds(w, answers)))
  }
  function wayOf(content: Pick<FormContent, 'steps' | 'ends'>, given: Answers): Way {
    const answers = { ...given }, steps: Way['steps'] = [], all = content.steps, forget = (some: FormStep[]) => { for (const s of some) for (const f of s.fields) delete answers[f.id] }
    for (let i = 0; i < all.length;) {
      const step = all[i]
      if (!fits(step.showIf, answers)) { forget([step]); i++; continue }
      steps.push({ step, fields: step.fields.filter(f => { const on = fits(f.showIf, answers); if (!on) delete answers[f.id]; return on }) })
      const jump = step.jumps?.find(j => j.rule.when.some(w => w.field) && fits(j.rule, answers)), to = jump ? all.findIndex(s => s.id === jump.to) : -1
      if (jump && (jump.to === 'send' || content.ends.some(e => e.id === jump.to))) { forget(all.slice(i + 1)); return { steps, answers, end: jump.to === 'send' ? null : jump.to } }
      if (to > i) forget(all.slice(i + 1, to))
      i = to > i ? to : i + 1
    }
    return { steps, answers, end: null }
  }
  function screensOf(way: Way, one: boolean): Way['steps'] {
    const seen = (f: FormField) => f.type !== 'hidden', full = way.steps.filter(({ step, fields }) => fields.some(seen) || ([step.title, step.text].some(t => t?.trim()) && !step.fields.some(seen))), steps = full.length ? full : way.steps.slice(-1)
    if (!one) return steps
    return steps.flatMap(({ step, fields }) => {
      const out: FormField[][] = []
      let before: FormField[] = [], last: FormField | null = null
      for (const f of fields) {
        if (f.type === 'hidden') continue
        if (TELLS.includes(f.type)) { before.push(f); continue }
        const beside = last && !before.length && (f.type === 'consent' || (f.half && last.half && out.at(-1)!.filter(x => x.half).length % 2))
        if (beside) out.at(-1)!.push(f)
        else out.push([...before, f])
        before = []
        last = f
      }
      if (before.length) { if (out.length) out.at(-1)!.push(...before); else out.push(before) }
      return (out.length ? out : [[]]).map(some => ({ step, fields: some }))
    })
  }

  const rangeOf = (f: FormField) => (f.type === 'rating' ? [1, f.max || 5] : [f.min ?? 0, f.max ?? 10])
  function valueOf(f: FormField, raw: string | string[] | undefined): { value: string | string[]; bad?: string } {
    const text = (max: number, lines = false) => tidy(Array.isArray(raw) ? raw[0] : raw, max, lines), known = (v: string) => f.type === 'yesno' ? v === 'yes' || v === 'no' : !!f.options?.some(o => o.id === v) || (!!f.other && v.startsWith(OTHER) && !!v.slice(6).trim())
    const need = (value: string | string[], say: string) => ({ value, ...(f.required && !value.length && { bad: say }) })
    switch (f.type) {
      case 'choices': {
        const value = [...new Set((Array.isArray(raw) ? raw : [raw]).map(v => tidy(v, 300)))].filter(known), least = f.min || (f.required ? 1 : 0)
        if (value.length < least && (f.required || value.length)) return { value, bad: least > 1 ? `Pick at least ${least}` : 'Pick at least one' }
        return f.max && value.length > f.max ? { value, bad: f.max > 1 ? `Pick up to ${f.max}` : 'Pick only one' } : { value }
      }
      case 'file': return need((Array.isArray(raw) ? raw : [raw ?? '']).map(v => tidy(v, 40)).filter(Boolean).slice(0, f.many ? 10 : 1), 'Add a file')
      case 'address': { const value = [0, 1, 2, 3].map(i => tidy(Array.isArray(raw) ? raw[i] : i ? '' : raw, 200)); return value.some(Boolean) ? { value, ...(f.required && !value[0] && { bad: 'Fill in the street' }) } : need([], 'Fill in the address') }
      case 'accept': return need(text(10) ? 'yes' : '', 'Tick this to go on')
      case 'select': case 'choice': case 'yesno': { const v = text(300); return need(known(v) ? v : '', v === 'other' || v.startsWith(OTHER) ? 'Write what you mean' : 'Pick one') }
      case 'rating': case 'scale': { const v = text(10), [from, to] = rangeOf(f); return need(v && Number.isInteger(Number(v)) && Number(v) >= from && Number(v) <= to ? v : '', 'Pick one') }
      case 'email': { const value = text(254).toLowerCase(); return value && !MAIL.test(value) ? { value, bad: 'This does not look like an email address' } : need(value, 'Fill in your email') }
      case 'phone': { const value = text(40); return value && !isPhone(value) ? { value, bad: 'Add the area code, or start with + and the country code' } : need(value, 'Fill in your phone number') }
      case 'website': { const v = text(500), value = v && !/^https?:\/\//i.test(v) ? `https://${v}` : v; return value && !/^https?:\/\/[^\s/]+\.[^\s/]{2,}/i.test(value) ? { value: v, bad: 'This does not look like a web address' } : need(value, 'Fill in the web address') }
      case 'number': {
        const v = text(40), value = digits(v), n = Number(value)
        if (value && Number.isNaN(n)) return { value: v, bad: 'Only a number' }
        if (value && f.min !== undefined && n < f.min) return { value, bad: `At least ${f.min}` }
        return value && f.max !== undefined && n > f.max ? { value, bad: `At most ${f.max}` } : need(value, 'Fill in a number')
      }
      case 'date': { const value = text(10); return value && !(/^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value))) ? { value: '', bad: 'Pick a day' } : need(value, 'Pick a day') }
      case 'name': case 'first_name': case 'last_name': { const value = text(120); return /:\/\/|www\.|\.[a-z]{2,}\//i.test(value) ? { value, bad: 'Only the name, without links' } : need(value, f.type === 'name' ? 'Fill in your name' : 'Fill this in') }
      case 'longtext': return need(text(5_000, true), 'Fill this in')
      case 'hidden': return { value: text(500) }
      default: return need(text(300), 'Fill this in')
    }
  }
  function pointsOf(f: FormField, value: string | string[] | undefined): [number, number] {
    const given = list(value), points = (f.options ?? []).map(o => ({ id: o.id, n: o.points ?? 0 }))
    if (f.type === 'rating' || f.type === 'scale') return [Number(given[0] ?? 0), rangeOf(f)[1]]
    if (!PICKS.includes(f.type)) return [0, 0]
    return [points.filter(p => given.includes(p.id)).reduce((sum, p) => sum + p.n, 0), f.type === 'choices' ? points.map(p => Math.max(0, p.n)).sort((a, b) => b - a).slice(0, f.max || undefined).reduce((sum, n) => sum + n, 0) : Math.max(0, ...points.map(p => p.n))]
  }
  const round = (n: number) => Math.round(n * 100) / 100
  function scoreOf(content: Quiz, answers: Answers) {
    const way = wayOf(content, answers)
    let score = 0, most = 0
    for (const s of way.steps) for (const f of s.fields) { const [got, top] = pointsOf(f, way.answers[f.id]); score += got; most += top }
    return { score: round(score), most: round(most) }
  }
  function endFor(content: Quiz, answers: Answers): FormEnd | null {
    const { ends, by } = content, way = wayOf(content, answers), led = ends.find(e => e.id === way.end), top = (some: FormEnd[], of: (e: FormEnd) => number) => some.reduce<FormEnd | null>((best, e) => (best && of(best) >= of(e) ? best : e), null)
    if (led) return led
    if (by === 'picks') { const picked = way.steps.flatMap(s => s.fields.flatMap(f => (f.options ?? []).filter(o => list(way.answers[f.id]).includes(o.id)))); return top(ends.filter(e => !e.notFit), e => picked.filter(o => o.end === e.id).length) ?? ends[0] ?? null }
    const { score } = scoreOf(content, answers), from = (e: FormEnd) => e.from ?? -Infinity, graded = (e: FormEnd) => e.from !== undefined || e.to !== undefined
    return top(ends.filter(e => graded(e) && from(e) <= score), from) ?? ends.find(e => !graded(e) && !e.notFit) ?? ends[0] ?? null
  }
  function checkAnswers(content: Quiz, answers: Answers, ticked: boolean | 'texts' | 'ai_calls' = false): Checked {
    const values: Answers = {}, errors: Record<string, string> = {}, shown = wayOf(content, answers), all = shown.steps.flatMap(s => s.fields), phones = all.filter(f => f.type === 'phone'), asked = all.some(f => f.type === 'consent') && phones.length > 0
    for (const f of all) if (asks(f)) {
      const { value, bad } = valueOf(f, shown.answers[f.id])
      if (value.length) values[f.id] = value
      if (bad) errors[f.id] = bad
    }
    if (ticked && asked && !phones.some(f => values[f.id] || errors[f.id])) errors[phones[0].id] = ticked === 'ai_calls' ? 'Add your phone number to get AI calls' : 'Add your phone number to get texts'
    return { values, errors, ...scoreOf(content, values), end: endFor(content, values)?.id ?? '', texts: asked && phones.some(f => values[f.id]) }
  }
  return { fits, wayOf, screensOf, valueOf, scoreOf, endFor, checkAnswers, asks, rangeOf }
}
export type FormLogic = ReturnType<typeof formLogic>
export const { fits, wayOf, screensOf, scoreOf, endFor, checkAnswers, asks, rangeOf } = formLogic()

export const SAVES: Partial<Record<FieldType, string>> = { name: 'contact.name', first_name: 'contact.first_name', last_name: 'contact.last_name', email: 'contact.email', phone: 'contact.phone', company: 'contact.company_name', website: 'contact.website' }
export const ADDRESS = ['contact.address1', 'contact.city', 'contact.state', 'contact.postal_code'] as const
export const fieldsIn = (content: Pick<FormContent, 'steps'>) => content.steps.flatMap(s => s.fields)
export const questionsIn = (content: Pick<FormContent, 'steps'>) => fieldsIn(content).filter(asks)

const labelOf = (f: FormField, v: string) => (f.type === 'yesno' ? ({ yes: 'Yes', no: 'No' })[v] : f.options?.find(o => o.id === v)?.label) ?? v.replace(/^other:/, '')
export function inWords(f: FormField, value: string | string[]): string | string[] {
  if (f.type === 'address') return (value as string[]).filter(Boolean).join(', ')
  if (f.type === 'accept') return 'Yes'
  if (f.type === 'choices') return [value].flat().map(v => labelOf(f, v))
  return ['select', 'choice', 'yesno'].includes(f.type) ? labelOf(f, String(value)) : value
}
const DAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const sayDay = (v: string) => { const day = new Date(v); return Number.isNaN(day.getTime()) ? v : DAY.format(day) }
export const sayAnswer = (a: Pick<FormAnswer, 'type' | 'value' | 'files'>) => (a.files?.length ? a.files.map(f => f.name).join(', ') : a.type === 'date' ? sayDay(String(a.value)) : [a.value].flat().join(', '))
export const byPoints = (kind: FormKind, { by }: Pick<FormContent, 'by'>) => kind === 'quiz' && by !== 'picks'

const START_WORDS = /^(Your (first )?question|(First|Second|Third) (answer|choice)|A heading|Say something here\.)$/, START_RESULT = /^(Your (first |second )?result|Say what (it|this result) means, and what to do next\.)$/, START_NAME = /^New (form|survey|quiz)( \d+)?$/
export type FormProblem = { text: string; step?: string; field?: string; end?: string; name?: true; unfilled?: 'stop' | 'warn' }
export function formProblems({ steps, ends, by }: FormContent, kind: FormKind, name = ''): FormProblem[] {
  const out: FormProblem[] = [], all = steps.flatMap(s => s.fields), still = (find: RegExp, words: (string | undefined)[], more: Partial<FormProblem>) => { const left = words.find(w => w && find.test(w.trim())); if (left) out.push({ text: `"${left.trim()}" is still an example`, unfilled: 'warn', ...more }) }, known = new Set([...steps.map(s => s.id), ...ends.map(e => e.id), 'send'])
  if (!all.some(asks)) out.push({ text: 'Add at least one question' })
  for (const s of steps) {
    for (const f of s.fields) {
      const at = { step: s.id, field: f.id }
      if (asks(f) && f.type !== 'hidden' && !f.label.trim()) out.push({ text: 'One question has no text yet', ...at })
      if (f.type === 'hidden' && !f.param && !f.value) out.push({ text: `"${f.label || 'A hidden field'}" needs a value, or the name it has in the link`, ...at })
      if (['select', 'choice', 'choices'].includes(f.type) && (f.options?.filter(o => o.label.trim() || o.image).length ?? 0) < 2) out.push({ text: `"${f.label}" needs at least two choices`, ...at })
      if (f.type === 'image' && !f.src) out.push({ text: 'One picture is still empty', ...at })
      if (f.type === 'consent' && !all.some(x => x.type === 'phone')) out.push({ text: 'The boxes about texts need a phone number. Ask for one too, or take the boxes out', ...at })
      still(START_WORDS, [f.label, ...(f.options ?? []).map(o => o.label)], at)
      if (f.showIf?.when.some(w => w.field && !all.some(x => x.id === w.field))) out.push({ text: `"${f.label || 'Something'}" depends on a question that was deleted`, ...at })
    }
    if (s.showIf?.when.some(w => w.field && !all.some(x => x.id === w.field))) out.push({ text: `"${s.title || 'A step'}" depends on a question that was deleted`, step: s.id })
    if (s.jumps?.some(j => !known.has(j.to))) out.push({ text: `"${s.title || 'A step'}" leads to a step that was deleted`, step: s.id })
  }
  if (!ends.length) out.push({ text: 'Say what people see at the end' })
  for (const e of ends) {
    if (!e.title.trim() && !e.redirect) out.push({ text: 'One ending has no title yet', end: e.id })
    if (e.redirect === undefined) still(START_RESULT, [e.title, e.text], { end: e.id, unfilled: kind === 'quiz' ? 'stop' : 'warn' })
  }
  still(START_NAME, [name], { name: true })
  if (kind === 'quiz' && by === 'picks') {
    const led = all.flatMap(f => (f.options ?? []).map(o => o.end)), results = ends.filter(e => !e.notFit), pick = all.find(f => f.type === 'yesno' || f.options?.length), step = steps.find(s => pick && s.fields.includes(pick))
    if (results.length > 1 && !results.some(e => led.includes(e.id))) out.push({ text: 'No answer belongs to a result yet, so everybody gets the same one', step: step?.id, field: pick?.id })
    else if (results.length > 1) for (const e of results) if (!led.includes(e.id)) out.push({ text: `No answer belongs to "${e.title.trim() || 'this result'}" yet, so nobody gets it`, end: e.id, unfilled: 'warn' })
  } else if (kind === 'quiz' && all.some(asks) && !all.some(f => f.type === 'rating' || f.type === 'scale' || f.options?.some(o => o.points)) && ends.some(e => e.from !== undefined || e.to !== undefined)) out.push({ text: 'No answer gives any points yet, so everybody gets the same result' })
  return out
}

export function withTexts(content: FormContent, on: boolean): FormContent {
  const has = fieldsIn(content).some(f => f.type === 'consent')
  if (!on) return has ? { ...content, steps: content.steps.map(s => ({ ...s, fields: s.fields.filter(f => f.type !== 'consent') })) } : content
  const phone = has ? undefined : fieldsIn(content).find(f => f.type === 'phone')
  return phone ? { ...content, steps: content.steps.map(s => ({ ...s, fields: s.fields.flatMap(f => (f === phone ? [f, { id: 'texts', type: 'consent', label: 'Text messages', showIf: f.showIf } as FormField] : [f])) })) } : content
}
