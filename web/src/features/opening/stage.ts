import { at } from '@/lib/place'
/**
 * What moves in the opening. Everything travels on one curve that starts at once and lands slowly, and only position, size and light change, which
 * the graphics chip does by itself. The app underneath is the real one: `data-lit` on the page says which parts of it are lit (opening.css).
 */
export const GLIDE = 'cubic-bezier(.16, 1, .3, 1)'
/** What is large or goes far has some weight: it sets off more slowly, and lands just as softly. */
export const HEAVY = 'cubic-bezier(.4, 0, .1, 1)'
/** Where the light writes: the edge that uncovers the words goes at the same pace as the point in front of them. */
export const WRITE = 'cubic-bezier(.45, .05, .25, 1)'
const page = document.documentElement
/** Less motion: the same pictures, with soft fades between them. */
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

let pace = 1
export function run(el: Element, frames: Keyframe[], ms: number, { delay = 0, ...more }: KeyframeAnimationOptions = {}) {
  if (!still()) return el.animate(frames, { duration: ms * pace, delay: (delay as number) * pace, easing: GLIDE, fill: 'backwards', ...more })
  const fades = frames.map(({ opacity }) => (opacity == null ? {} : { opacity }))
  return el.animate(fades, { duration: fades.some(f => 'opacity' in f) ? 400 : 0, fill: 'backwards', ...(more.fill && { fill: more.fill }) })
}
/** Waits in the time of the film, so a key that hurries it hurries this too. */
export const wait = (ms: number) => page.animate([], { duration: ms * pace }).finished.then(() => {}, () => {})
/** Whatever is moving is there in a fifth of a second. */
export function hurry(ms = 200) {
  for (const a of document.getAnimations()) {
    const left = Number(a.effect?.getComputedTiming().endTime) - Number(a.currentTime)
    if (a.playState === 'running' && Number.isFinite(left) && left > ms) a.updatePlaybackRate(left / ms)
  }
}
export const setPace = (next: number) => { pace = next }

// ---- The places in the app underneath ----

export type Spot = { x: number; y: number; width: number; height: number }
const find = (q: string) => document.querySelector<HTMLElement>(q)
/** Null when it is not on the screen, such as the menu on a phone. */
export function spot(q: string | Element): Spot | null {
  const el = typeof q === 'string' ? find(q) : q, r = el?.getBoundingClientRect()
  return r && r.width && r.right > 0 && r.left < innerWidth && r.top >= 0 && r.bottom <= innerHeight ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
}
/** Where it stands on the page, wherever it is moved to right now. `inside` is what scrolls around it. */
export function place(el: HTMLElement, inside?: HTMLElement | null): Spot {
  let x = 0, y = -(inside?.scrollTop ?? 0)
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) { x += e.offsetLeft; y += e.offsetTop }
  return { x, y, width: el.offsetWidth, height: el.offsetHeight }
}
/** Where the words themselves are, without the empty rest of their line. */
export function words(q: string | Element, from = 0): Spot | null {
  const el = typeof q === 'string' ? find(q) : q
  if (!el || !spot(el)) return null
  const range = document.createRange()
  range.selectNodeContents(el)
  if (from) range.setStart(el.childNodes[from] ?? el, el.childNodes[from] ? 0 : from)
  const { x, y, width, height } = range.getBoundingClientRect()
  return { x, y, width, height }
}
export const MENU = '[data-slot=sidebar-inner] [data-slot=sidebar-menu-item]'
export const entry = (to: string) => [...document.querySelectorAll<HTMLElement>(`${MENU} a`)].find(a => a.getAttribute('href') === at(to) || (to === '/chat' && a.getAttribute('href')?.startsWith(at('/chat')))) ?? null
export const lit = new Set<string>()
/** Lights parts of the app up, or takes the light away again. */
export function light(...parts: string[]) { for (const p of parts) lit.add(p); page.dataset.lit = [...lit].join(' ') }
export function dim(...parts: string[]) { for (const p of parts) lit.delete(p); page.dataset.lit = [...lit].join(' ') }
/** The entries of the menu light up from top to bottom. */
export const countMenu = () => document.querySelectorAll<HTMLElement>(MENU).forEach((el, i) => el.style.setProperty('--i', String(i)))

/**
 * Light that fades out over a large dark area has too few shades and shows rings. A little grain, different for every dot, hides them.
 * `strength` is how bright it is from the middle, 0, to the edge, 1.
 */
export function paintLight(canvas: HTMLCanvasElement, [r, g, b]: number[], strength: (far: number) => number) {
  const { width: w, height: h } = canvas, ctx = canvas.getContext('2d')!, picture = ctx.createImageData(w, h), { data } = picture
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    const far = Math.hypot((x + 0.5) / w * 2 - 1, (y + 0.5) / h * 2 - 1)
    if (far >= 1) continue
    data[i] = r; data[i + 1] = g; data[i + 2] = b
    data[i + 3] = Math.max(0, strength(far) * 255 + (Math.random() - 0.5) * 2.4)
  }
  ctx.putImageData(picture, 0, 0)
}
/** Falls off like light does, and ends at the edge without a line. */
export const fall = (peak: number, steep = 2.6) => (far: number) => peak * (1 - far) ** steep

// ---- The point of light ----

type Way = { ms?: number; delay?: number; /** Across, in dots per pixel. */ size?: number; /** As tall as this it is a cursor. */ bar?: number; /** Up and across do not go at the same pace. */ arc?: boolean; easing?: string; /** How much light is around it. */ glow?: number; breathe?: boolean }
/** The one light there is. It is a dot, a cursor while somebody types, and the dot of the logo in the end. */
export function makePoint(el: HTMLElement) {
  const [across] = el.children as unknown as HTMLElement[], [body] = across.children as unknown as HTMLElement[], [halo, dot, bar] = body.children as unknown as HTMLElement[]
  const now = () => ({ x: new DOMMatrix(getComputedStyle(el).transform).m41, y: new DOMMatrix(getComputedStyle(across).transform).m42 })
  let running: Animation[] = []
  const to = (x: number, y: number, { ms = 900, delay = 0, size = 6, bar: tall = 0, arc, easing = GLIDE, glow = 0.8, breathe = !tall }: Way = {}) => {
    const from = now()
    for (const a of running) a.cancel()
    el.style.transform = `translateX(${x}px)`
    across.style.transform = `translateY(${y}px)`
    const soft = still(), far = Math.abs(from.x - x) + Math.abs(from.y - y) > 1
    if (soft) running = far && !tall ? [run(body, [{ opacity: 0 }, { opacity: 1 }], 400)] : []
    else running = far ? [run(el, [{ transform: `translateX(${from.x}px)` }, { transform: `translateX(${x}px)` }], ms, { delay, easing }), run(across, [{ transform: `translateY(${from.y}px)` }, { transform: `translateY(${y}px)` }], ms, { delay, easing: arc ? 'cubic-bezier(.5, 0, .1, 1)' : easing })] : []
    const change = () => {
      dot.style.transform = `scale(${tall ? 0.12 : size / 24})`; dot.style.opacity = tall ? '0' : '1'
      bar.style.transform = `scaleY(${tall ? tall / 100 : 0.05})`; bar.style.opacity = tall ? '1' : '0'
      halo.style.opacity = String(tall ? 0.5 : glow)
      body.dataset.breathe = breathe ? 'yes' : tall ? 'blink' : ''
    }
    // It becomes what it is next while it arrives.
    if (delay || ms > 400) running.push(...[page.animate([], (delay + ms * (tall ? 0.45 : 0.2)) * pace)].map(a => { a.finished.then(change, () => {}); return a }))
    else change()
    return Promise.all(running.map(a => a.finished)).then(() => {}, () => {})
  }
  /** It is somewhere without having gone there. */
  const put = (x: number, y: number) => { el.style.transform = `translateX(${x}px)`; across.style.transform = `translateY(${y}px)` }
  /** Its light opens once and closes again. */
  const flash = () => { const rest = halo.style.opacity || 1; return run(halo, [{ transform: 'none', opacity: rest }, { transform: 'scale(2)', opacity: 1, offset: 0.35 }, { transform: 'none', opacity: rest }], 1200, { easing: 'ease-out' }) }
  /** It is the dot of the logo from here on, in the blue that has there, and all of its light goes to the app. */
  const land = (blue = '') => { dot.style.background = blue; const from = halo.style.opacity || 1; dot.dataset.cool = 'yes'; halo.style.opacity = '0'; halo.style.transition = 'none'; return run(halo, [{ transform: 'none', opacity: from }, { transform: 'scale(1.3)', opacity: 1, offset: 0.2 }, { transform: 'scale(2.6)', opacity: 0 }], 900, { easing: 'ease-out' }) }
  /** While somebody types it does not blink. */
  const awake = () => { body.dataset.breathe = ''; void body.offsetWidth; body.dataset.breathe = 'blink' }
  return { to, put, now, flash, land, awake, el }
}
export type Point = ReturnType<typeof makePoint>

// ---- Things that go to their place ----

type Flight = { ms?: number; delay?: number; easing?: string; /** How bright it is when it sets off, and when it lands. */ from?: number; opacity?: number; /** Its colour when it sets off. It has that of the app when it lands, also when that is light by then. */ color?: string }
const KEEP = ['fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight'] as const
function copyOf(layer: HTMLElement, el: HTMLElement, at: Spot) {
  const css = getComputedStyle(el), copy = el.cloneNode(true) as HTMLElement
  for (const key of ['id', 'data-film', 'data-in']) copy.removeAttribute(key)
  for (const key of KEEP) copy.style[key] = css[key]
  // By name, because light and dark may change on the way.
  copy.style.color = el.closest('[data-slot=sidebar-inner]') ? 'var(--sidebar-foreground)' : 'var(--foreground)'
  // In the app it flies above the menu.
  Object.assign(copy.style, { position: 'fixed', zIndex: '20', left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px`, margin: '0', transformOrigin: '0 0', visibility: 'visible', opacity: '1', transition: 'none', transform: 'none', scale: 'none' } satisfies Partial<CSSStyleDeclaration>)
  if (el.scrollWidth <= el.clientWidth) copy.style.textOverflow = 'clip'
  copy.setAttribute('aria-hidden', 'true')
  layer.append(copy)
  return copy
}
/** A logo that is drawn a little larger than its box. */
function grown(el: Element, { x, y, width, height }: Spot): Spot { const k = parseFloat(getComputedStyle(el).scale) || 1; return { x: x - width * (k - 1) / 2, y: y - height * (k - 1) / 2, width: width * k, height: height * k } }
const between = (from: Spot, to: Spot) => `translate(${to.x - from.x}px, ${to.y - from.y}px) scale(${to.height / from.height})`
/**
 * The real thing in the app comes from where the film has it. What flies is a copy that lies exactly on the real one in the end, so there is
 * nothing to see when it takes over.
 */
export function bring(layer: HTMLElement, real: HTMLElement, from: Spot, { ms = 900, delay = 0, easing = GLIDE, from: dark = 1, opacity = 1, color }: Flight = {}) {
  const at = grown(real, place(real)), copy = copyOf(layer, real, at)
  run(copy, [{ transform: between(at, from), opacity: dark }, ...(dark < opacity ? [{ opacity, offset: 0.3 }] : []), { transform: 'none', opacity }], ms, { delay, easing, fill: 'both' })
  if (color) run(copy, [{ color }, { offset: 1 }], ms, { delay, easing: 'cubic-bezier(.6, 0, .4, 1)' })
  return { copy, /** In the colour the real thing has by now, such as on glass. */ dress: () => { copy.style.color = getComputedStyle(real).color }, done: () => copy.remove() }
}
/** Somebody of the app is there already, on the stage, and stays until it is time to go. */
export function seat(layer: HTMLElement, real: HTMLElement, at: Spot, delay: number) {
  const home = grown(real, place(real)), copy = copyOf(layer, real, home), there = between(home, at)
  copy.style.transform = there
  run(copy, [{ opacity: 0, transform: `${there} translateY(4px)` }, { opacity: 1, transform: there }], 600, { delay })
  return () => copy.remove()
}
const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize)
/** The place from which a line of the app covers the same words on the stage, which are larger there. */
export function over(large: Element, real: HTMLElement, at: Spot | null = words(large)): Spot | null {
  if (!at) return null
  const k = size(large) / size(real), height = real.offsetHeight * k
  return { x: at.x, y: at.y + at.height / 2 - height / 2, width: real.offsetWidth * k, height }
}
/** Something of the film shrinks into the part of the app that it stands for. */
export function send(layer: HTMLElement, el: HTMLElement, to: Spot, { ms = 900, delay = 0, from = 1, easing = GLIDE }: Flight = {}) {
  const { x, y, width, height } = el.getBoundingClientRect(), at = { x, y, width, height }, copy = copyOf(layer, el, at)
  const target = { ...to, x: to.x + to.width / 2 - (width * to.height) / height / 2 }
  return run(copy, [{ transform: 'none', opacity: from }, { opacity: from, offset: 0.35 }, { transform: between(at, target), opacity: 0 }], ms, { delay, easing, fill: 'both' }).finished.then(() => copy.remove(), () => copy.remove())
}
/** A part of the app is there from one picture to the next, because its copy just landed on it. */
export function land(part: string, el: HTMLElement | null) {
  if (el) el.style.transition = 'none'
  light(part)
  if (el) { void el.offsetWidth; el.style.transition = '' }
}
/** How long the old words take to go. The new ones begin just before that is over, so two sentences never lie on top of each other. */
const OUT = 220
/** Where the button stood in the scene before. It is the same one all the way through, and glides to where it is needed next. */
let stood: { x: number; y: number; width: number; label: string } | null = null
/** What was on the stage goes where it stands, before the next comes. What is marked with `data-flown` went somewhere else already. `alone`: the button goes too, because there is none in the next scene, or because the whole picture moves. */
export function leave(layer: HTMLElement, el: HTMLElement, alone?: boolean) {
  const at = el.getBoundingClientRect(), copy = el.cloneNode(true) as HTMLElement, button = el.querySelector('[data-next]'), r = button?.getBoundingClientRect()
  stood = r && !alone && !still() ? { x: r.x, y: r.y, width: r.width, label: button!.textContent! } : null
  if (stood) copy.querySelector<HTMLElement>('[data-next]')!.style.visibility = 'hidden'
  // A copy of a box is empty again.
  const typed = el.querySelectorAll('textarea')
  copy.querySelectorAll('textarea').forEach((box, i) => { box.value = typed[i].value })
  for (const gone of copy.querySelectorAll<HTMLElement>('[data-flown]')) gone.style.visibility = 'hidden'
  // Of what was typed on one line, only the first words went.
  for (const box of copy.querySelectorAll<HTMLInputElement>('input[data-first]')) {
    const line = document.createElement('span'), first = document.createElement('span')
    line.className = box.className
    first.textContent = box.dataset.first!
    first.style.visibility = 'hidden'
    line.append(first, box.value.slice(box.dataset.first!.length))
    line.style.whiteSpace = 'pre'
    box.replaceWith(line)
  }
  Object.assign(copy.style, { position: 'fixed', left: `${at.x}px`, top: `${at.y}px`, width: `${at.width}px`, height: `${at.height}px`, pointerEvents: 'none', overflow: 'hidden' })
  copy.inert = true
  // The stage is dark, whatever the app turns into meanwhile.
  copy.classList.add('dark', 'text-foreground')
  layer.append(copy)
  copy.scrollTop = el.scrollTop
  run(copy, [{ opacity: 1, filter: 'blur(0)', transform: 'none' }, { opacity: 0, filter: 'blur(8px)', transform: 'translateY(-6px)' }], OUT, { easing: 'ease-in', fill: 'both' }).finished.then(() => copy.remove(), () => copy.remove())
}
/** What comes onto the stage sharpens where it stands, one after the other. `data-in` marks it. */
export function enter(el: HTMLElement, delay = 150) {
  const button = el.querySelector<HTMLElement>('[data-next]')
  if (button) carry(button, delay)
  el.querySelectorAll<HTMLElement>('[data-in]').forEach((part, i) => {
    const soft = part.dataset.in !== 'plain'
    run(part, [{ opacity: 0, transform: 'translateY(6px)', ...(soft && { filter: 'blur(8px)' }) }, { opacity: 1, transform: 'none', ...(soft && { filter: 'blur(0)' }) }], 500, { delay: delay + i * 35 })
  })
}
/** The button comes from where it stood, or out of the dark when there was none. */
export function carry(el: HTMLElement, delay = 0) {
  const from = stood, { x, y, width } = el.getBoundingClientRect()
  stood = null
  if (!from) return void run(el, [{ opacity: 0 }, { opacity: 1 }], 500, { delay: delay + 60, easing: 'ease-out' })
  run(el, [{ transform: `translate(${from.x - x}px, ${from.y - y}px)`, width: `${from.width}px` }, { transform: 'none', width: `${width}px` }], 650, { easing: HEAVY })
  if (from.label !== el.textContent) run(el.firstElementChild!, [{ opacity: 0, filter: 'blur(4px)' }, { opacity: 1, filter: 'blur(0)' }], 500)
}
/** Where the light lands, the lights go on: near it at once, far from it a moment later. */
export function spread(q: string, from: { x: number; y: number }) {
  const far = Math.hypot(innerWidth, innerHeight)
  for (const el of document.querySelectorAll<HTMLElement>(q)) { const r = el.getBoundingClientRect(); el.style.setProperty('--far', (Math.min(1, Math.hypot(r.x - from.x, r.y - from.y) / far)).toFixed(3)) }
  return () => { for (const el of document.querySelectorAll<HTMLElement>(q)) el.style.removeProperty('--far') }
}
