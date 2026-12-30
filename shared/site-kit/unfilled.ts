import { takeOut } from './facts.ts'

export type Unfilled = { el: Element; what: 'price' | 'review' | 'hours' | 'person' | 'project' | 'number' | 'picture' }

const NTH = '(first|second|third|fourth|fifth|sixth)'
const WHOLE: [find: RegExp, what: Unfilled['what']][] = [
  [/^Your hours$/, 'hours'], [/^Add a real review\b/, 'review'], [/^(Your name|Name)$/, 'person'], [/^0{2,3}%?$/, 'number'],
  [new RegExp(`^(Name of the ${NTH} \\w+|Your ${NTH} (service|job|home|project)|The ${NTH} thing it includes)$`), 'project'], [new RegExp(`^(Your ${NTH} picture|Your (certificate|partner|supplier|association))$`), 'picture'],
]
const PARTLY: [find: RegExp, what: Unfilled['what']][] = [
  [/^[^\d]{0,12}\$00(?![\d.,]\d)[^\d]{0,20}$/, 'price'], [/^(Customer name|What (you|we) did for them|Where they live, or what we did for them)$/, 'review'],
  [/^(What (they|you) do|What they are good at, and what \w+ like about them\.?)$/, 'person'], [/^Say in one .*\bwhat\b/, 'project'],
]
const ITEM = '[data-slot="item"]', PAIR = '[data-section="proof-before-after"]', NO_VIDEO = '[data-homou="video"]:not([data-url]),[data-homou="video"][data-url=""]'
const isStandIn = (img: Element) => img.hasAttribute('data-stand-in') || /\/_homou\/pic\//.test(img.getAttribute('src') ?? '')
const hasOwnPicture = (el: Element) => [...el.querySelectorAll('img')].some(img => !isStandIn(img))

export function unfilled(root: Element): Unfilled[] {
  const found: Unfilled[] = [...root.querySelectorAll(NO_VIDEO)].map(el => ({ el, what: 'picture' }))
  for (const img of root.querySelectorAll(`${PAIR} img`)) if (isStandIn(img)) found.push({ el: img.closest(ITEM) ?? img, what: 'picture' })
  for (const el of root.querySelectorAll('*')) {
    if (el.children.length || el.closest('svg,[data-homou]')) continue
    const said = el.textContent!.replace(/\s+/g, ' ').trim(), item = el.closest(ITEM), slot = el.getAttribute('data-slot'), fits = ([find]: [RegExp, unknown]) => find.test(said)
    if (!said) continue
    const [, whole] = WHOLE.find(fits) ?? [], [, partly] = PARTLY.find(fits) ?? []
    if (whole && !(whole === 'person' && slot !== 'name') && !(whole === 'number' && !(item && slot === 'title'))) { const holder = item ?? el.closest('figure'); found.push({ el: holder && !hasOwnPicture(holder) ? holder : el, what: whole }) }
    else if (partly && !(partly === 'project' && !item)) found.push({ el, what: partly })
  }
  const all = new Set(found.map(f => f.el))
  return found.filter((f, i) => { for (let up = f.el.parentElement; up && up !== root; up = up.parentElement) if (all.has(up)) return false; return found.findIndex(o => o.el === f.el) === i })
}

const REAL = `h1,[data-fact],${ITEM},[data-homou],table,form,details,iframe,video`
const saysMore = (section: Element) => [...section.querySelectorAll('p,li,dd,td,blockquote,[data-slot="text"]')].some(el => el.textContent!.trim().length > 120)
export function withoutUnfilled(root: Element): number {
  const found = unfilled(root)
  for (const { el, what } of found) {
    const section = el.closest('[data-section]'), list = el.matches(ITEM) ? el.parentElement! : null
    if (!root.contains(el)) continue
    if (!list) takeOut(what === 'price' ? el.closest('p') ?? el : el)
    else if (el.closest(PAIR)) takeOut(list)
    else { el.remove(); if (!list.querySelector(ITEM)) takeOut(list) }
    if (!section || section.hasAttribute('data-part') || !root.contains(section)) continue
    if (!section.querySelector(REAL) && !hasOwnPicture(section) && !saysMore(section) && [...section.parentElement!.children].some(e => e !== section && e.matches('section'))) section.remove()
  }
  return found.length
}
