import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { byPoints, fieldsIn, formProblems } from '../../shared/form-kit/rules.ts'
import { FORM_WORDS, type FieldType, type FormContent, type FormEnd, type FormField, type FormKind, type FormOption, type FormStep, type FormView } from '../../shared/forms.ts'
import { askJson } from '../ai/client.ts'
import { AppError } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { formInput, makeForm } from './forms.ts'
import { TRUTH } from './site-guide.ts'
import { widgetSettings } from './widget.ts'

const TYPES = ['name', 'first_name', 'last_name', 'email', 'phone', 'company', 'address', 'website', 'text', 'longtext', 'number', 'date', 'select', 'choice', 'choices', 'yesno', 'rating', 'scale', 'file', 'consent', 'accept', 'heading', 'words'] as const satisfies readonly FieldType[]
const text = (max: number) => z.string().max(max)
const question = z.object({
  id: text(40).optional(), type: z.enum(TYPES), label: text(5_000), help: text(1_000).optional(), required: z.boolean().optional(), half: z.boolean().optional(), options: z.array(z.object({ label: text(300), points: z.number().optional(), result: text(300).optional() })).max(100).optional(), other: z.boolean().optional(),
  low: text(100).optional(), high: text(100).optional(), max: z.number().int().optional(), onlyIf: z.object({ question: text(5_000), answer: text(300) }).optional(),
})
export const formPlan = z.object({
  name: text(200).optional(), button: text(60).optional(), oneAtATime: z.boolean().optional(), showPoints: z.boolean().optional(), steps: z.array(z.object({ id: text(40).optional(), title: text(300).optional(), text: text(2_000).optional(), questions: z.array(question).max(60) })).min(1).max(20),
  ends: z.array(z.object({ id: text(40).optional(), title: text(300), text: text(3_000), from: z.number().int().optional() })).max(20).optional(),
})
export type FormPlan = z.infer<typeof formPlan>
export const FORM_RULES = `A form is {"name","button","oneAtATime","showPoints","steps":[{"title","text","questions":[...]}],"ends":[{"title","text"}]}.
A question is {"type","label"} and, where it helps: help (a line below), required, half (two next to each other), onlyIf {"question","answer"} (shown only after this answer to an earlier question, both word for word).
Types: name, first_name, last_name, email, phone, company, address, website (saved with the contact), text, longtext, number, date, select (a menu), choice (one), choices (several), yesno, rating (stars, max 5), scale (numbers up to max, with low and high as the words at both ends), file, accept (a box that has to be ticked), consent (the two optional boxes for text messages, right after the phone), heading, words (text to read).
select, choice and choices need options [{"label"}] with at least two, and other: true lets people write something else.
In a quiz options have points, and ends have "from": the points from which that result counts. The first starts at 0. All points add up to one number, so the results lie on one line from little to much. Decide what that line is, order the results along it and give every option its points. Then add up the lowest and the highest total: every result has to be within reach, also the last one. showPoints is for quizzes whose number means something, such as a test.
For "which one are you" or "which one fits you", where the results are kinds and not more or less of something, options have no points but a "result": the title of the end they belong to, word for word. The result picked most often is shown. Every result needs answers in most questions, ends have no "from", and showPoints is false.
Ask for as little as possible: every question costs answers. Labels are short, in plain words, and ask for one thing. The first question is easy. Two to five questions that belong together make a step with a title. A quiz has five to seven questions, and then asks how to reach them.
Name and a way to reach them come last when there are several steps, and one way is required. Ask for a phone number only when somebody will call or text, with consent right after it. A long answer (longtext) once or twice at most. oneAtATime fits surveys and quizzes.
The button says what they get, such as "See my result". The end says what happens next, and promises no time that nobody gave you. In a quiz it says what the result means for them and what to do about it.`

const fold = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim()
export function toContent(plan: FormPlan, kind: FormKind, before?: FormContent): FormContent {
  const old = before ? fieldsIn(before) : [], taken = new Set(old.map(f => f.id)), made: FormField[] = [], count = { q: 0, s: 0 }, fresh = (what: 'q' | 's') => { let id = ''; do id = `${what}${++count[what]}`; while (taken.has(id) || before?.steps.some(s => s.id === id)); return id }
  const optionsOf = (given: { label: string; points?: number; result?: string }[], was?: FormOption[]): FormOption[] => { const used = new Set(was?.map(o => o.id)); let n = 0; const next = () => { let id = ''; do id = `o${++n}`; while (used.has(id)); used.add(id); return id }; return given.filter(o => o.label.trim()).map(o => { const like = was?.find(w => fold(w.label) === fold(o.label)); return { ...like, id: like?.id ?? next(), label: o.label.trim(), ...(kind === 'quiz' && (byPicks ? { end: resultOf(o.result) ?? ends.find(e => e.id === like?.end)?.id } : { points: o.points ?? like?.points ?? 0 })) } }) }
  const byPicks = kind === 'quiz' && (plan.steps.some(s => s.questions.some(q => q.options?.some(o => o.result?.trim()))) || (before?.by === 'picks' && !plan.steps.some(s => s.questions.some(q => q.options?.some(o => o.points)))))
  const graded = kind === 'quiz' && !byPicks && (plan.ends?.length ?? 0) > 1, sorted = graded ? plan.ends!.toSorted((a, b) => (a.from ?? 0) - (b.from ?? 0)) : plan.ends ?? []
  const ends = sorted.length ? sorted.map((e, i): FormEnd => { const same = e.id ? before?.ends.find(x => x.id === e.id) : undefined; return { ...same, id: same?.id ?? `e${randomUUID().slice(0, 8)}`, title: e.title.trim(), text: e.text.trim(), ...(graded && { from: i ? e.from ?? 0 : 0, to: sorted[i + 1] ? (sorted[i + 1].from ?? 1) - 1 : undefined }) } }) : before?.ends ?? [{ id: `e${randomUUID().slice(0, 8)}`, title: 'Thank you', text: 'We got your message and will get back to you soon.' }]
  const resultOf = (title = '') => ends.find(e => fold(e.title) === fold(title))?.id
  const steps = plan.steps.map((s): FormStep => {
    const same = s.id ? before?.steps.find(x => x.id === s.id) : undefined
    return { ...same, id: same?.id ?? fresh('s'), ...(s.title?.trim() ? { title: s.title.trim() } : { title: undefined }), ...(s.text?.trim() ? { text: s.text.trim() } : { text: undefined }), fields: s.questions.map(q => {
      const was = q.id ? old.find(f => f.id === q.id) : undefined, picks = ['select', 'choice', 'choices'].includes(q.type), ask = q.onlyIf?.question.trim() ? made.find(f => fold(f.label) === fold(q.onlyIf!.question) || f.id === q.onlyIf!.question) : undefined, answer = q.onlyIf?.answer ?? ''
      const field: FormField = {
        ...was, id: was?.id ?? fresh('q'), type: q.type, label: q.label.trim() || (q.type === 'consent' ? 'Text messages' : ''), help: q.help?.trim() || undefined, required: q.required || undefined, half: q.half || undefined,
        options: picks ? optionsOf(q.options ?? [], was?.options) : undefined, other: (picks && q.other) || undefined,
        ...(q.type === 'rating' && { max: q.max && q.max > 2 ? Math.min(q.max, 10) : 5 }), ...(q.type === 'scale' && { min: was?.min ?? (q.max === 10 ? 0 : 1), max: q.max && q.max > 1 ? Math.min(q.max, 10) : 5, from: q.low?.trim() || undefined, to: q.high?.trim() || undefined }),
        ...(ask && { showIf: { match: 'all', when: [{ field: ask.id, op: answer.trim() ? 'is' : 'filled', value: ask.type === 'yesno' ? fold(answer) : ask.options?.find(o => fold(o.label) === fold(answer))?.id ?? answer.trim() }] } }), ...(q.onlyIf && !ask && !was?.showIf && { showIf: undefined }),
      }
      made.push(field)
      return field
    }) }
  })
  return { steps, ends, ...(byPicks && { by: 'picks' }), one: plan.oneAtATime ?? before?.one ?? false, button: plan.button?.trim() || before?.button || 'Send', look: before?.look ?? { color: widgetSettings().color, corners: 'soft', theme: 'auto', labels: 'above' }, progress: before?.progress ?? true, showScore: plan.showPoints ?? before?.showScore ?? kind === 'quiz' }
}
const mostOf = (f: FormField) => { const points = (f.options ?? []).map(o => o.points ?? 0); return f.type === 'rating' || f.type === 'scale' ? f.max ?? 0 : f.type === 'choices' ? points.filter(n => n > 0).reduce((a, b) => a + b, 0) : Math.max(0, ...points) }
function outOfReach(content: FormContent): string[] {
  const most = fieldsIn(content).reduce((n, f) => n + mostOf(f), 0)
  return most ? content.ends.filter(e => (e.from ?? 0) > most).map(e => `Nobody can get the result "${e.title}": it starts at ${e.from} points, and all questions together give at most ${most}`) : []
}
export const problemsOf = (content: FormContent, kind: FormKind) => [...formInput.safeParse({ kind, content }).error?.issues.map(i => i.message) ?? [], ...formProblems(content, kind).filter(p => p.unfilled !== 'warn' || p.end).map(p => p.text), ...(byPoints(kind, content) ? outOfReach(content) : [])]

const every = z.object({
  name: z.string().describe('Two to four words'), button: z.string().describe('What the button says'), oneAtATime: z.boolean(), showPoints: z.boolean(),
  steps: z.array(z.object({ title: z.string(), text: z.string(), questions: z.array(z.object({ type: z.enum(TYPES), label: z.string(), help: z.string(), required: z.boolean(), half: z.boolean(), options: z.array(z.object({ label: z.string(), points: z.number(), result: z.preprocess(v => v ?? '', z.string()) })), other: z.boolean(), low: z.string(), high: z.string(), max: z.number(), onlyIf: z.object({ question: z.string(), answer: z.string() }) })) })),
  ends: z.array(z.object({ title: z.string(), text: z.string(), from: z.number() })),
})
export async function planForm(ask: string, kind: FormKind): Promise<{ name: string | undefined; content: FormContent }> {
  const { one } = FORM_WORDS[kind], a = getAccount(), prompt = `Business: ${a.businessName || 'not named'}\n\nWrite this ${one}:\n${ask}`
  const go = async (more = '') => {
    const { data } = await askJson({ kind: 'other', title: `Write a ${one}`, knowledge: [ask], schema: every, system: `You write a ${one} for the website of a small business.\n${FORM_RULES}\nEvery part has to be there: leave text blank and lists empty where they do not fit, max and points 0 and result blank where there are none, and onlyIf with a blank question for what everybody is asked.\n${TRUTH}\nWrite in the language the owner writes in.`, prompt: prompt + more, timeoutMs: 180_000 })
    const content = toContent(data, kind)
    return { data, content, problems: problemsOf(content, kind) }
  }
  let best = await go()
  if (best.problems.length) { const again = await go(`\n\nYour first answer was:\n${JSON.stringify(best.data)}\n\nThis was wrong with it:\n${best.problems.map(p => `- ${p}`).join('\n')}\n\nAnswer again with all of it, and with this put right.`); if (again.problems.length <= best.problems.length) best = again }
  if (best.content.steps.every(s => !s.fields.length) || formInput.safeParse({ kind, content: best.content }).error) throw new AppError(`AI could not make a ${one} out of that. Say it in another way.`, { status: 502, code: 'ai_failed' })
  return { name: best.data.name.trim().slice(0, 200) || undefined, content: best.content }
}
export const writeForm = async (ask: string, kind: FormKind): Promise<FormView> => makeForm({ kind, ...await planForm(ask, kind) })
