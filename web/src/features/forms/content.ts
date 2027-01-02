import { AlignLeft, AtSign, Building2, Calendar, ChevronDownSquare, CircleDot, EyeOff, Globe, Hash, Heading, Image, ListChecks, MapPin, MessageSquareText, Minus, Paperclip, Phone, SlidersHorizontal, SquareCheck, Star, TextInitial, ToggleLeft, Type, UserRound, type LucideIcon } from 'lucide-react'
import { isWebLink } from '@shared/booking'
import type { FieldKind } from '@shared/fields'
import { formProblems, scoreOf, type FormProblem } from '@shared/form-kit/rules'
import type { FieldType, FormContent, FormEnd, FormField, FormKind, FormOption, FormRule, FormStep, RuleOp } from '@shared/forms'

export type Kind = { type: FieldType; name: string; icon: LucideIcon; start?: Partial<FormField>; also?: string }
export const GROUPS: { name: string; note?: string; kinds: Kind[] }[] = [
  { name: 'Contact details', note: 'Saved to the contact', kinds: [
    { type: 'name', name: 'Full name', icon: UserRound, start: { label: 'Your name', required: true } }, { type: 'first_name', name: 'First name', icon: UserRound, start: { label: 'First name', half: true } }, { type: 'last_name', name: 'Last name', icon: UserRound, start: { label: 'Last name', half: true } },
    { type: 'email', name: 'Email', icon: AtSign, start: { label: 'Email', required: true } }, { type: 'phone', name: 'Phone', icon: Phone, start: { label: 'Phone' }, also: 'number mobile cell sms' }, { type: 'company', name: 'Company', icon: Building2, start: { label: 'Company' } },
    { type: 'address', name: 'Address', icon: MapPin, start: { label: 'Address' }, also: 'street city zip' }, { type: 'website', name: 'Website', icon: Globe, start: { label: 'Website' }, also: 'url link' },
  ] },
  { name: 'Questions', kinds: [
    { type: 'text', name: 'Short answer', icon: Type }, { type: 'longtext', name: 'Long answer', icon: TextInitial, also: 'message paragraph' },
    { type: 'choice', name: 'Pick one', icon: CircleDot, also: 'radio single' }, { type: 'choices', name: 'Pick several', icon: ListChecks, also: 'checkbox multiple' }, { type: 'select', name: 'Dropdown', icon: ChevronDownSquare, also: 'list select' }, { type: 'yesno', name: 'Yes or no', icon: ToggleLeft },
    { type: 'rating', name: 'Stars', icon: Star, start: { max: 5 }, also: 'rating review' }, { type: 'scale', name: 'Scale', icon: SlidersHorizontal, start: { min: 0, max: 10, from: 'Not at all', to: 'Very much' }, also: 'nps recommend' }, { type: 'number', name: 'Number', icon: Hash }, { type: 'date', name: 'Date', icon: Calendar },
    { type: 'file', name: 'File or photo', icon: Paperclip, start: { label: 'Add a photo or file', accept: 'any' }, also: 'upload' }, { type: 'accept', name: 'Tick box', icon: SquareCheck, start: { label: 'I have read and accept the terms.', required: true }, also: 'terms agree accept' }, { type: 'hidden', name: 'Hidden value', icon: EyeOff, start: { label: 'Hidden value', param: 'ref' }, also: 'utm url' },
  ] },
  { name: 'Words and pictures', kinds: [{ type: 'heading', name: 'Heading', icon: Heading, start: { label: 'A heading' } }, { type: 'words', name: 'Text', icon: AlignLeft, start: { label: 'Say something here.' } }, { type: 'image', name: 'Picture', icon: Image, start: { label: '' } }, { type: 'line', name: 'Line', icon: Minus, start: { label: '' } }] },
  { name: 'Texting permission', kinds: [{ type: 'consent', name: 'Permission to text', icon: MessageSquareText, start: { label: 'Text messages' }, also: 'sms consent opt in ai call voice' }] },
]
const KINDS = new Map(GROUPS.flatMap(g => g.kinds).map(k => [k.type, k]))
export const kindOfField = (type: FieldType) => KINDS.get(type)!
const STILL: FieldType[] = ['heading', 'words', 'image', 'line']
export const isStill = (type: FieldType) => STILL.includes(type)
export const isQuestion = (type: FieldType) => !isStill(type) && type !== 'hidden' && type !== 'consent'
export const hasOptions = (type: FieldType) => ['select', 'choice', 'choices'].includes(type)
export const mayBeHalf = (type: FieldType) => ['name', 'first_name', 'last_name', 'email', 'phone', 'company', 'website', 'text', 'number', 'date', 'select'].includes(type)
export const hasPlaceholder = (type: FieldType) => ['name', 'first_name', 'last_name', 'email', 'phone', 'company', 'address', 'website', 'text', 'longtext', 'number'].includes(type)
export const FITS: Partial<Record<FieldType, FieldKind[]>> = { text: ['text', 'longtext', 'url', 'email', 'phone'], longtext: ['longtext', 'text'], number: ['number', 'money', 'text'], date: ['date', 'text'], select: ['select', 'text'], choice: ['select', 'text'], yesno: ['checkbox', 'select', 'text'], choices: ['multiselect', 'text', 'longtext'], rating: ['number', 'text'], scale: ['number', 'text'], hidden: ['text', 'longtext', 'url', 'number', 'select'] }
export const NEW_FIELD: Partial<Record<FieldType, FieldKind>> = { text: 'text', longtext: 'longtext', number: 'number', date: 'date', select: 'select', choice: 'select', yesno: 'checkbox', choices: 'multiselect', rating: 'number', scale: 'number', hidden: 'text' }

export const newId = (letter: string) => `${letter}${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`
export const newOption = (label: string): FormOption => ({ id: newId('o'), label })
export function newField(type: FieldType): FormField {
  const field: FormField = { id: newId('q'), type, label: 'Your question', ...kindOfField(type).start }
  return hasOptions(type) ? { ...field, options: ['First choice', 'Second choice', 'Third choice'].map(newOption) } : field
}
export const newStep = (): FormStep => ({ id: newId('s'), fields: [] })
export const newEnd = (kind: FormKind, notFit = false): FormEnd => (notFit ? { id: newId('e'), title: 'Thank you for asking', text: 'This does not look like something we can help with right now.', notFit: true } : { id: newId('e'), title: kind === 'quiz' ? 'Your result' : 'Thank you', text: kind === 'quiz' ? 'Say what this result means, and what to do next.' : 'We got your answers and will get back to you soon.' })

export const plainOf = (text: string) => text.replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1').trim()
export const nameOf = (f: FormField) => plainOf(f.label) || kindOfField(f.type).name
export const fieldsOf = (c: FormContent) => c.steps.flatMap(s => s.fields)
export const fieldIn = (c: FormContent, id: string | null) => (id ? fieldsOf(c).find(f => f.id === id) : undefined)
export const stepOf = (c: FormContent, fieldId: string) => c.steps.find(s => s.fields.some(f => f.id === fieldId))
export const stepName = (c: FormContent, i: number) => c.steps[i]?.title?.trim() || `Step ${i + 1}`
export const asksWho = (c: FormContent) => fieldsOf(c).some(f => f.type === 'email' || f.type === 'phone')

export const patchField = (c: FormContent, id: string, patch: Partial<FormField>): FormContent => ({ ...c, steps: c.steps.map(s => (s.fields.some(f => f.id === id) ? { ...s, fields: s.fields.map(f => (f.id === id ? { ...f, ...patch } : f)) } : s)) })
export const patchStep = (c: FormContent, id: string, patch: Partial<FormStep>): FormContent => ({ ...c, steps: c.steps.map(s => (s.id === id ? { ...s, ...patch } : s)) })
export const patchEnd = (c: FormContent, id: string, patch: Partial<FormEnd>): FormContent => ({ ...c, ends: c.ends.map(e => (e.id === id ? { ...e, ...patch } : e)) })
export const ledTo = (c: FormContent, end: string) => fieldsOf(c).flatMap(f => (f.options ?? []).filter(o => o.end === end).map(o => ({ field: f, option: o })))
export const bring = (id: string) => setTimeout(() => document.querySelector(`[data-block="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60)
export type Spot = { step: string; index: number }
export const insertField = (c: FormContent, field: FormField, at: Spot): FormContent => ({ ...c, steps: c.steps.map(s => (s.id === at.step ? { ...s, fields: s.fields.toSpliced(at.index, 0, field) } : s)) })
export function moveField(c: FormContent, id: string, at: Spot): FormContent {
  const field = fieldIn(c, id)
  return field ? insertField({ ...c, steps: c.steps.map(s => ({ ...s, fields: s.fields.filter(f => f.id !== id) })) }, field, at) : c
}
export const spotOf = (c: FormContent, id: string): Spot | null => { const s = stepOf(c, id); return s ? { step: s.id, index: s.fields.findIndex(f => f.id === id) } : null }
export function spotAfter(c: FormContent, selected: string | null): Spot {
  const at = selected && spotOf(c, selected), step = c.steps.find(s => s.id === selected) ?? c.steps.at(-1)!
  return at ? { ...at, index: at.index + 1 } : { step: step.id, index: step.fields.length }
}

const keepRule = (rule: FormRule | null | undefined, gone: string[]): FormRule | null => { const when = rule?.when.filter(w => !gone.includes(w.field)) ?? []; return when.length ? { ...rule!, when } : null }
function without(c: FormContent, gone: string[]): FormContent {
  const field = (f: FormField): FormField => ({ ...f, ...(f.showIf && { showIf: keepRule(f.showIf, gone) }), ...(f.options?.some(o => o.end && gone.includes(o.end)) && { options: f.options.map(o => (o.end && gone.includes(o.end) ? { ...o, end: undefined } : o)) }) })
  return { ...c, steps: c.steps.map(s => ({ ...s, ...(s.showIf && { showIf: keepRule(s.showIf, gone) }), ...(s.jumps && { jumps: s.jumps.flatMap(j => { const rule = keepRule(j.rule, gone); return rule && !gone.includes(j.to) ? [{ ...j, rule }] : [] }) }), fields: s.fields.map(field) })) }
}
export const dropField = (c: FormContent, id: string) => without({ ...c, steps: c.steps.map(s => ({ ...s, fields: s.fields.filter(f => f.id !== id) })) }, [id])
export function dropStep(c: FormContent, id: string) {
  const step = c.steps.find(s => s.id === id)
  return step && c.steps.length > 1 ? without({ ...c, steps: c.steps.filter(s => s.id !== id) }, [id, ...step.fields.map(f => f.id)]) : c
}
export const dropEnd = (c: FormContent, id: string) => without({ ...c, ends: c.ends.filter(e => e.id !== id) }, [id])
export const copyField = (f: FormField): FormField => ({ ...f, id: newId('q'), ...(f.options && { options: f.options.map(o => ({ ...o, id: newId('o') })) }) })

export const OPS: Record<RuleOp, string> = { is: 'is', is_not: 'is not', has: 'includes', filled: 'is answered', empty: 'is empty', more: 'is more than', less: 'is less than' }
export function opsFor(type: FieldType): RuleOp[] {
  if (type === 'choices') return ['has', 'filled', 'empty']
  if (['select', 'choice', 'yesno'].includes(type)) return ['is', 'is_not', 'filled', 'empty']
  if (['number', 'rating', 'scale'].includes(type)) return ['more', 'less', 'is', 'filled', 'empty']
  return type === 'file' || type === 'accept' ? ['filled', 'empty'] : ['filled', 'empty', 'is', 'has']
}
export const needsValue = (op: RuleOp) => op !== 'filled' && op !== 'empty'
export const canAsk = (f: FormField) => isQuestion(f.type) || f.type === 'hidden'
export const before = (c: FormContent, id: string) => { const all = fieldsOf(c), at = all.findIndex(f => f.id === id), step = c.steps.findIndex(s => s.id === id); return (step >= 0 ? c.steps.slice(0, step).flatMap(s => s.fields) : all.slice(0, Math.max(0, at))).filter(canAsk) }

export type Problem = { at: string; text: string; unfilled?: FormProblem['unfilled'] }
export function problemsOf(c: FormContent, kind: FormKind, name = ''): Problem[] {
  const out: Problem[] = formProblems(c, kind, name).map(p => ({ at: p.name ? 'name' : p.field ?? p.end ?? p.step ?? c.steps[0].id, text: p.text, unfilled: p.unfilled })), all = fieldsOf(c)
  const rule = (at: string, name: string, r: FormRule | null | undefined, known: FormField[]) => {
    for (const w of r?.when ?? []) {
      if (all.some(f => f.id === w.field) && !known.some(f => f.id === w.field)) out.push({ at, text: `"${name}" depends on a question that comes later, so it never shows` })
      else if (needsValue(w.op) && !w.value.trim()) out.push({ at, text: `Say which answer decides whether "${name}" is shown` })
    }
  }
  c.steps.forEach((s, i) => { rule(s.id, stepName(c, i), s.showIf, before(c, s.id)); for (const f of s.fields) rule(f.id, nameOf(f), f.showIf, before(c, f.id)) })
  for (const e of c.ends) if (e.redirect !== undefined && !isWebLink(e.redirect)) out.push({ at: e.id, text: 'Fill in the address people go to at the end' })
  return out
}
const flat = (c: FormContent): FormContent => ({ ...c, steps: c.steps.map(({ showIf: _, jumps: __, ...s }) => ({ ...s, fields: s.fields.map(({ showIf: _, ...f }) => f) })) })
export const mostPoints = (c: FormContent) => scoreOf(flat(c), {}).most
export function valuesOf(f: FormField): { value: string; label: string }[] | null {
  if (f.type === 'yesno') return [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]
  return hasOptions(f.type) ? [...(f.options ?? []).map(o => ({ value: o.id, label: o.label || 'Without words' })), ...(f.other ? [{ value: 'other', label: 'Something else' }] : [])] : null
}
