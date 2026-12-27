// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { MultiSelect, waysToSay, type MultiOption } from '../web/src/components/app/multi-select'

/** How wide the field is, in letters. Nothing has a size here, so a word is as wide as it is long. */
let room = 200, root: Root | undefined
beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } })
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get() { return this.dataset.way?.length ?? 0 } })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => room })
})
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; room = 200 })

const PETS: MultiOption[] = [{ value: 'cat', label: 'Cat' }, { value: 'dog', label: 'Dog', hint: 'Needs a walk' }, { value: 'fish', label: 'Fish' }]
const many = (n: number): MultiOption[] => ['Alpha one', 'Bravo two', 'Charlie three', 'Delta four', 'Echo five', 'Foxtrot six', 'Golf seven', 'Hotel eight', 'India nine'].slice(0, n).map((label, i) => ({ value: `id-${i}`, label }))
async function show(options: MultiOption[], start: string[], more: Partial<Parameters<typeof MultiSelect>[0]> = {}) {
  const saved = vi.fn()
  const Field = () => { const [value, setValue] = useState(start); return createElement(MultiSelect, { 'aria-label': 'Pets', options, value, onChange: v => { saved(v); setValue(v) }, ...more }) }
  const box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root!.render(createElement(Field)))
  return saved
}
const field = () => document.querySelector<HTMLElement>('[role=combobox][aria-label=Pets]')!
const entries = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]
const press = (el: Element, key?: string) => act(async () => { if (key) el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); else (el as HTMLElement).click() })
const entry = (text: string) => entries().find(e => e.textContent!.startsWith(text))!
const ticked = () => entries().filter(e => e.getAttribute('aria-checked') === 'true').map(e => e.textContent)
const type = (text: string) => act(async () => { const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })) })

describe('what the closed field says', () => {
  it('names up to three and counts the rest', () => {
    expect(waysToSay(['A', 'B', 'C', 'D', 'E', 'F'])).toEqual(['A, B, C, and 3 more', 'A, B, and 4 more', 'A and 5 more', '6 chosen'])
    expect(waysToSay(['A', 'B'])).toEqual(['A and B', 'A and 1 more', '2 chosen'])
    expect(waysToSay(['Solar panels for you'])).toEqual(['Solar panels for you', 'Solar panels for…', 'Solar panels…', 'Solar…'])
  })
  it('says less where there is less room, and never half a name', async () => {
    room = 18
    await show(PETS, ['cat', 'dog', 'fish'])
    expect(field().textContent).toBe('Cat and 2 more')
    await press(field()); await press(entry('Dog')); await press(entry('Fish'))
    expect(field().textContent).toBe('Cat')
  })
  it('asks when nothing is chosen, and leaves out what is not on the list any more', async () => {
    await show(PETS, ['parrot'], { placeholder: 'Which ones?' })
    expect(field().textContent).toBe('Which ones?')
  })
})

describe('the open list', () => {
  it('stays open while you tick, and adds to the end of what was there', async () => {
    const saved = await show(PETS, ['fish', 'parrot'])
    await press(field()); await press(entry('Cat')); await press(entry('Dog')); await press(entry('Fish'))
    expect(saved.mock.calls.map(c => c[0])).toEqual([['fish', 'parrot', 'cat'], ['fish', 'parrot', 'cat', 'dog'], ['parrot', 'cat', 'dog']])
    expect(ticked()).toEqual(['Cat', 'DogNeeds a walk'])
  })
  it('goes by the keys: down opens it, the arrows move, space and Enter tick', async () => {
    const saved = await show(PETS, [])
    await press(field(), 'ArrowDown')
    const list = document.querySelector('[cmdk-root]')!
    expect(document.activeElement).toBe(list)
    await press(list, ' '); await press(list, 'ArrowDown'); await press(list, 'Enter')
    expect(saved.mock.lastCall).toEqual([['cat', 'dog']])
  })
  it('has a search box from nine entries on, which looks at what you can read and not at ids', async () => {
    await show(many(8), []); await press(field())
    expect(document.querySelector('[cmdk-input]')).toBeNull()
    await act(async () => root!.unmount()); document.body.innerHTML = ''
    await show(many(9), []); await press(field())
    await type('id-1'); expect(entries()).toEqual([]); expect(document.body.textContent).toContain('Nothing found')
    await type('TWO brav'); expect(entries().map(e => e.textContent)).toEqual(['Bravo two'])
  })
  it('makes a new one out of what was typed, and only when there is none like it', async () => {
    const onCreate = vi.fn()
    await show(PETS, ['cat'], { onCreate }); await press(field())
    await type('DOG'); expect(entries().map(e => e.textContent)).toEqual(['DogNeeds a walk'])
    for (const so of ['B', 'Bi', 'Bird']) await type(so)
    await type(' Bird '); expect(entries().map(e => e.textContent)).toEqual(['Create "Bird"'])
    await press(entry('Create'))
    expect(onCreate.mock.calls).toEqual([['Bird']])
    expect(entries()).toHaveLength(3)
  })
  it('puts entries under their headings', async () => {
    await show([{ value: 'a', label: 'Intro call' }, { value: 'b', label: 'Family', group: 'you@example.com' }, { value: 'c', label: 'Work', group: 'you@example.com' }], []); await press(field())
    expect([...document.querySelectorAll('[cmdk-group-heading]')].map(e => [e.textContent, e.parentElement!.querySelectorAll('[role=option]').length])).toEqual([['you@example.com', 2]])
  })
  it('keeps the last one where one is needed', async () => {
    const saved = await show(PETS, ['cat', 'dog'], { keepOne: true })
    await press(field()); await press(entry('Dog')); await press(entry('Cat'))
    expect(saved.mock.calls).toEqual([[['cat']]]); expect(entry('Cat').getAttribute('aria-disabled')).toBe('true')
    await press(entry('Fish')); await press(entry('Cat'))
    expect(saved.mock.lastCall).toEqual([['fish']])
  })
})

describe('the color of an entry', () => {
  const paint: MultiOption[] = [{ value: 'cat', label: 'Cat', color: '#2563EB', recolor: true }, { value: 'dog', label: 'Dog', color: '#DC2626' }]
  const dots = () => [...document.querySelectorAll<HTMLElement>('[role=option] button')], swatch = (name: string) => document.querySelector<HTMLElement>(`button[aria-label=${name}]`)
  it('changes with a click on its dot, and ticks nothing', async () => {
    const onColor = vi.fn(), saved = await show(paint, ['cat'], { onColor })
    await press(field()); expect(dots().map(d => d.getAttribute('aria-label'))).toEqual(['Color of Cat'])
    await press(dots()[0]); expect(swatch('Blue')!.getAttribute('aria-pressed')).toBe('true')
    await press(swatch('Green')!)
    expect(onColor.mock.calls).toEqual([['cat', '#059669']]); expect(swatch('Green')).toBeNull()
    expect(saved).not.toHaveBeenCalled(); expect(ticked()).toEqual(['Cat'])
    await press(entry('Dog')); expect(saved.mock.calls).toEqual([[['cat', 'dog']]])
  })
  it('leaves Enter and space on the dot and on a color to them', async () => {
    const saved = await show(paint, [], { onColor: () => {} })
    await press(field()); await press(dots()[0], 'Enter'); await press(dots()[0], ' ')
    await press(dots()[0]); await press(swatch('Green')!, 'Enter'); await press(swatch('Green')!, ' ')
    expect(saved).not.toHaveBeenCalled()
  })
  it('gives the keys back to the list with the arrows', async () => {
    const saved = await show(paint, [], { onColor: () => {} })
    await press(field()); dots()[0].focus(); await press(dots()[0], 'ArrowDown')
    await press(document.activeElement!, ' '); expect(saved.mock.calls).toEqual([[['dog']]])
  })
  it('is only a dot where nobody asks for another one', async () => {
    await show(paint, []); await press(field())
    expect(dots()).toEqual([])
  })
})

describe('the entry for everything', () => {
  it('ticks every one, takes them all out again, and goes off by itself when one is taken out', async () => {
    const all = { label: 'All pets', value: ['cat', 'dog', 'fish'] }, saved = await show(PETS, ['dog'], { all, placeholder: 'No pets' })
    await press(field()); await press(entry('All pets'))
    expect(saved.mock.lastCall).toEqual([all.value]); expect(ticked()).toHaveLength(4); expect(field().textContent).toBe('All pets')
    await press(entry('Dog')); expect(ticked()).toEqual(['Cat', 'Fish']); expect(field().textContent).toBe('Cat and Fish')
    await press(entry('Dog')); await press(entry('All pets'))
    expect(saved.mock.lastCall).toEqual([[]]); expect(field().textContent).toBe('No pets')
  })
  it('can stand for "no limit", which is an empty list, and saves nothing when it is that already', async () => {
    const saved = await show(PETS, [], { all: { label: 'Any pet', value: [] } })
    expect(field().textContent).toBe('Any pet')
    await press(field()); expect(ticked()).toEqual(['Any pet'])
    await press(entry('Any pet')); expect(saved).not.toHaveBeenCalled()
    await press(entry('Cat')); expect(ticked()).toEqual(['Cat']); await press(entry('Any pet'))
    expect(saved.mock.calls).toEqual([[['cat']], [[]]])
  })
})
