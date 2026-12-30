import { expect, it, vi } from 'vitest'
import { DEFAULT_FORM_SETTINGS, type FormContent, type FormView } from '../shared/forms.ts'
import { START, TEMPLATES } from '../shared/form-kit/templates.ts'
import { asksWho, copyField, dropField, dropStep, fieldsOf, insertField, mostPoints, moveField, newField, newStep, patchField, problemsOf, spotAfter } from '../web/src/features/forms/content.ts'
import { Draft } from '../web/src/features/forms/draft.ts'
import { cutsOf, rangeText, withCuts, withMore } from '../web/src/features/forms/ranges.tsx'

const when = (field: string, value = 'yes') => ({ match: 'all' as const, when: [{ field, op: 'is' as const, value }] })
const start = (): FormContent => ({ ...START.form, steps: [{ id: 'one', fields: [{ id: 'a', type: 'yesno', label: 'Do you own it?' }, { id: 'b', type: 'text', label: 'Since when?', showIf: when('a') }], jumps: [{ rule: when('a', 'no'), to: 'two' }] }, { id: 'two', fields: [{ id: 'c', type: 'email', label: 'Email' }] }] })
const ids = (c: FormContent) => c.steps.map(s => s.fields.map(f => f.id).join('')).join('/')

it('puts a new question after the selected one, or at the end of the selected step', () => {
  const c = start(), field = { ...newField('text'), id: 'n' }
  expect(ids(insertField(c, field, spotAfter(c, 'a')))).toBe('anb/c')
  expect(ids(insertField(c, field, spotAfter(c, 'one')))).toBe('abn/c')
  expect(ids(insertField(c, field, spotAfter(c, null)))).toBe('ab/cn')
  expect(ids(moveField(c, 'a', { step: 'two', index: 1 }))).toBe('b/ca')
})

it('leaves no condition behind that asks about something deleted', () => {
  const c = dropField(start(), 'a')
  expect(fieldsOf(c).find(f => f.id === 'b')!.showIf).toBeNull()
  expect(c.steps[0].jumps).toEqual([])
  expect(dropStep(start(), 'two').steps[0].jumps).toEqual([])
  expect(dropStep(dropStep(start(), 'two'), 'one').steps).toHaveLength(1)
})

it('says what is wrong before it goes online', () => {
  expect(problemsOf(start(), 'form')).toEqual([])
  expect(problemsOf(moveField(start(), 'a', { step: 'one', index: 2 }), 'form').map(p => [p.at, p.text])).toEqual([['b', '"Since when?" depends on a question that comes later, so it never shows']])
  expect(problemsOf(patchField(start(), 'b', { showIf: when('a', '') }), 'form')[0].at).toBe('b')
  expect(problemsOf({ ...start(), ends: [{ id: 'e', title: 'Thanks', text: '', redirect: '' }] }, 'form')[0].at).toBe('e')
  expect(asksWho(start())).toBe(true)
  expect(asksWho(dropField(start(), 'c'))).toBe(false)
})

it('gives a copy ids of its own, so points and answers never mix', () => {
  const field = newField('choice'), made = copyField(field)
  expect(made.id).not.toBe(field.id)
  expect(made.options!.some(o => field.options!.some(x => x.id === o.id))).toBe(false)
  expect(newStep().id).not.toBe(newStep().id)
})

it('keeps the results of a quiz next to each other, without gaps or overlaps', () => {
  const end = (id: string, from?: number) => ({ id, title: id, text: '', from }), covers = (ends: ReturnType<typeof withCuts>, max: number) => Array.from({ length: max + 1 }, (_, n) => ends.filter(e => n >= (e.from ?? 0) && n <= (e.to ?? Infinity)).length)
  const three = withCuts([end('a'), end('b', 4), end('c', 7)], cutsOf([end('a'), end('b', 4), end('c', 7)], 9))
  expect(covers(three, 9)).toEqual(Array(10).fill(1))
  expect(three.map((_, i) => rangeText(cutsOf(three, 9), i, 9))).toEqual(['0 to 3', '4 to 6', '7 to 9'])
  const four = withMore(three, end('d'), 9)
  expect(four.slice(0, 3).map(e => e.from)).toEqual([0, 4, 7])
  expect(covers(four, 9)).toEqual(Array(10).fill(1))
  expect(covers(withCuts([three[0], three[2]], cutsOf([three[0], three[2]], 9)), 9)).toEqual(Array(10).fill(1))
  expect(covers(withMore([end('a')], end('b'), 1), 1)).toEqual([1, 1])
})

it('counts the most points anybody can get, also over questions that are only shown sometimes', () => {
  const c = start(), q = (id: string, points: number[]) => ({ ...newField('choice'), id, options: points.map((n, i) => ({ id: `${id}${i}`, label: 'x', points: n })) })
  expect(mostPoints({ ...c, steps: [{ id: 'one', fields: [q('x', [1, 5]), { ...q('y', [2, 3]), showIf: when('x') }] }] })).toBe(8)
})

it('every ready-made form can be saved and edited as it is', () => {
  for (const t of TEMPLATES) {
    const all = [...t.content.steps, ...fieldsOf(t.content), ...t.content.ends].map(x => x.id)
    expect(new Set(all).size, t.key).toBe(all.length)
    expect(problemsOf(t.content, t.kind), t.key).toEqual([])
  }
})

const view = (content: FormContent, at = 1): FormView => ({ id: 'f', name: 'Contact', kind: 'form', content, live: null, settings: DEFAULT_FORM_SETTINGS, createdAt: 0, updatedAt: at, changed: false, url: null, embed: null, popup: null, answers: 0, sites: [] })
it('saves by itself, one after the other, and goes back in steps that make sense', async () => {
  vi.useFakeTimers()
  const sent: string[] = [], draft = new Draft(view(start()), async patch => { sent.push(patch.content!.button); return view(patch.content!, sent.length + 1) }), type = (button: string) => draft.edit(c => ({ ...c, button }), 'button')
  for (const text of ['A', 'As', 'Ask']) type(text)
  expect(draft.state.save).toBe('saving')
  await vi.advanceTimersByTimeAsync(500)
  expect(sent).toEqual(['Ask'])
  expect(draft.state.save).toBe('saved')
  draft.edit(c => ({ ...c, one: true }))
  draft.undo()
  expect([draft.content.one, draft.content.button]).toEqual([false, 'Ask'])
  draft.undo()
  expect(draft.content.button).toBe('Send')
  draft.redo()
  await vi.advanceTimersByTimeAsync(500)
  expect(sent.at(-1)).toBe('Ask')
  draft.adopt(view({ ...draft.content, button: 'From another tab' }, 99))
  expect(draft.content.button).toBe('From another tab')
  type('Mine')
  draft.adopt(view({ ...draft.content, button: 'Theirs' }, 100))
  expect(draft.content.button).toBe('Mine')
  vi.useRealTimers()
})
