import type { VisitSource } from './sites.ts'
import type { Agreed, ConsentTexts } from './widget.ts'

export type FormKind = 'form' | 'survey' | 'quiz'
export const FORM_WORDS: Record<FormKind, { one: string; many: string }> = { form: { one: 'form', many: 'Forms' }, survey: { one: 'survey', many: 'Surveys' }, quiz: { one: 'quiz', many: 'Quizzes' } }
export type FieldType =
  | 'name' | 'first_name' | 'last_name' | 'email' | 'phone' | 'company' | 'address' | 'website'
  | 'text' | 'longtext' | 'number' | 'date'
  | 'select' | 'choice' | 'choices' | 'yesno' | 'rating' | 'scale'
  | 'file' | 'consent' | 'accept' | 'hidden'
  | 'heading' | 'words' | 'image' | 'line'
export type FormOption = { id: string; label: string; image?: string; points?: number; end?: string }
export type RuleOp = 'is' | 'is_not' | 'has' | 'filled' | 'empty' | 'more' | 'less'
export type FormRule = { match: 'all' | 'any'; when: { field: string; op: RuleOp; value: string }[] }
export type FormField = {
  id: string; type: FieldType; label: string; help?: string; placeholder?: string; required?: boolean; half?: boolean
  options?: FormOption[]; other?: boolean; min?: number; max?: number; from?: string; to?: string
  value?: string
  param?: string
  accept?: 'any' | 'pictures' | 'documents'; many?: boolean
  src?: string
  aiCalls?: boolean
  saveTo?: string
  showIf?: FormRule | null
}
export type FormStep = { id: string; title?: string; text?: string; fields: FormField[]; showIf?: FormRule | null; jumps?: { rule: FormRule; to: string }[] }
export type FormEnd = { id: string; title: string; text: string; image?: string; button?: { label: string; url: string }; redirect?: string; from?: number; to?: number; notFit?: boolean }
export type FormContent = {
  steps: FormStep[]
  one: boolean
  button: string
  ends: FormEnd[]
  by?: 'points' | 'picks'
  look: { color: string; corners: 'sharp' | 'soft' | 'round'; theme: 'light' | 'dark' | 'auto'; labels: 'above' | 'inside' }
  progress: boolean
  showScore: boolean
}
export type FormSettings = {
  tagIds: string[]
  notify: boolean
  email?: boolean
  newDeal: { pipelineId: string; stageId: string } | null
  closesAt: number | null
  limit: number | null
  closedText: string
  once: boolean
}
export const DEFAULT_FORM_SETTINGS: FormSettings = { tagIds: [], notify: true, newDeal: null, closesAt: null, limit: null, closedText: 'This form is closed.', once: false }

export type Form = { id: string; name: string; kind: FormKind; content: FormContent; live: { at: number; content: FormContent } | null; settings: FormSettings; createdAt: number; updatedAt: number }
export type FormRow = Pick<Form, 'id' | 'name' | 'kind' | 'createdAt' | 'updatedAt'> & { live: boolean; changed: boolean; answers: number; lastAt: number | null; url: string | null; sites: { id: string; name: string }[]; ends?: { id: string; title: string }[] }
export type FormView = Form & { changed: boolean; url: string | null; embed: string | null; popup: string | null; answers: number; sites: { id: string; name: string }[] }

export type FormDoc = { id: string; name: string; kind: FormKind; content: FormContent; business: string; legal: string; texts: ConsentTexts | null; privacyUrl: string; termsUrl: string; closed: string; rev: string; seal?: string; closesAt?: number | null; closedText?: string; limit?: number | null; taken?: number; once?: boolean }
export type FormAnswer = { field: string; label: string; type: FieldType; value: string | string[]; files?: { id: string; name: string; size: number; mime: string }[] }
export type FormEvent = { id: string; formId: string; answers: Record<string, string | string[]>; files: { field: string; id: string; name: string; mime: string; size: number }[]; score: number | null; end: string; agreed: Agreed | null; timezone: string; visit: VisitSource | null }
export type FormAnswerRow = { id: string; formId: string; contactId: string | null; contactName: string | null; answers: FormAnswer[]; score: number | null; result: string | null; visit: VisitSource | null; createdAt: number }
export type FormStats = { views: number; starts: number; answers: number; seconds: number; steps: { id: string; title: string; reached: number }[]; questions: { id: string; label: string; type: FieldType; total: number; values: { label: string; count: number }[]; average: number | null }[]; days: { day: string; answers: number }[] }
export type FormTemplate = { key: string; name: string; kind: FormKind; description: string; icon: string; content: FormContent }
