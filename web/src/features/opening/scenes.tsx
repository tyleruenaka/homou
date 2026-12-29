import { useQuery } from '@tanstack/react-query'
import { Check, Sparkles, Undo2 } from 'lucide-react'
import { RadioGroup as Radio } from 'radix-ui'
import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import { cardOf, CARDS, type ConnectionCard, type ConnectionKey } from '@shared/connections'
import type { CompanyKey } from '@shared/models'
import { domainOf } from '@shared/registration'
import type { AppointmentView } from '@shared/types'
import type { SetupView } from '@shared/views'
import { BrandLogo, CONNECTION_BRAND } from '@/components/app/brand-logo'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { AgentFace } from '@/features/ai/agent-face'
import { useWriteAbout } from '@/features/ai/write-about'
import { tellApp, useAppAbout } from '@/features/leads/app'
import { Stored } from '@/features/needs/stored'
import { Currency, TimeZone } from '@/features/settings/business'
import { useAsking } from '@/features/mailboxes/data'
import { AskWhose } from '@/features/mailboxes/whose-mail'
import { AI_INSIDE } from '@/features/settings/ai-models'
import { INSIDE } from '@/features/settings/connections'
import { GoogleSettings } from '@/features/settings/google'
import { usePlaces } from '@/features/settings/online-next'
import { GetNumber } from '@/features/settings/phone-get'
import { ConnectCards } from '@/features/setup/connect'
import { usePickPipeline } from '@/features/setup/pipeline'
import { api, qs } from '@/lib/api'
import { dayLabel, timeLabel } from '@/lib/format'
import { fade, tryLook } from '@/lib/look'
import { useConnectionCards } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { greeting } from '@/pages/home'
import { about, AFTER_CONNECTIONS, AI, choicesOf, emailProblem, GOALS, LOOKS, needOf, optionalNote, websiteProblem, type Details, type GoalKey, type LookKey, type Progress, type SceneKey } from './list'
import { bring, dim, enter, entry, land, light, over, place, run, send, spot, still, wait, WRITE, type Point, type Spot } from './stage'

/** Where the words of Home begin and how wide they may be, measured on the real one. `big` is the size of what somebody types. */
export type Room = { x: number; width: number; top: number; big: number; phone: boolean; w: number; h: number }
type Film = {
  s: Progress; set: (patch: Partial<Progress>) => void
  details: Details; change: (patch: Partial<Details>) => void; save: () => Promise<unknown>
  setup: SetupView; room: Room; point: Point; layer: () => HTMLElement
  /** To the next scene or the one before. `to` names another one. */
  go: (by: 1 | -1, to?: string) => void
  /** Whether a scene has been there long enough to be answered. The second half of a double click is not an answer to the next question. */
  calm: () => boolean
  /** The first scene after the curtain writes its words itself. */
  opened: { current: boolean }
}
export const FilmContext = createContext<Film>(null!)
const useFilm = () => use(FilmContext)
/** Where something on the stage stands, also while it is still coming in. */
const standing = (el: HTMLElement) => place(el, el.closest<HTMLElement>('[data-stage]'))
const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
/** The app underneath says it too now, which on a busy computer takes a few pictures. */
async function says(el: HTMLElement | null, text: string) { for (let i = 0; i < 60 && el && !el.textContent!.includes(text); i++) await new Promise(requestAnimationFrame) }

// ---- Pieces every scene is made of ----

/** A question sharpens word by word. It is read out as one. */
export function Title({ children, className }: { children: string; className?: string }) {
  return <h1 tabIndex={-1} aria-label={children} className={cn('text-[28px] leading-[1.15] font-semibold tracking-tight text-balance outline-none sm:text-[40px]', className)}>{children.split(' ').map((word, i) => <span key={`${i}${word}`} aria-hidden data-in className="inline-block whitespace-pre">{`${word} `}</span>)}</h1>
}
const Hint = ({ children, className }: { children: ReactNode; className?: string }) => <div data-in className={cn('mt-3 max-w-xl text-[15px] leading-relaxed text-pretty text-muted-foreground', className)}>{children}</div>
const textLink = 'rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50'
/** The form of a scene, by which its button finds it. */
const SCENE = 'opening-scene'
/** The one button that goes on. It is the same one in every scene (stage.ts). */
const On = ({ children = 'Continue', className }: { children?: string; className?: string }) => <Button type="submit" form={SCENE} size="lg" data-next className={cn('overflow-clip rounded-full px-6', className)}><span>{children}</span></Button>
const Next = ({ children, quiet, className }: { children?: string; quiet?: ReactNode; className?: string }) => <div className={cn('mt-9 flex flex-wrap items-center gap-2', className)}><On>{children}</On>{quiet}</div>
/**
 * `low`: a question alone stands a little above the middle. With something to look at below it, it goes up. `apart`: what is in the scene has
 * forms of its own. A form never hears that one inside it was sent, and the browser then loads the page anew, so there the scene's own stands beside it.
 */
function Scene({ low, apart, onNext, children, start }: { low?: boolean; apart?: boolean; onNext: () => void; children: ReactNode; start?: number }) {
  const { room, calm } = useFilm(), box = useRef<HTMLElement>(null), form = { id: SCENE, noValidate: true, onSubmit: (e: React.FormEvent) => { e.preventDefault(); if (calm()) onNext() } }
  useLayoutEffect(() => { enter(box.current!, start) }, [])
  const all = { ref: box as React.RefObject<never>, 'data-scene': '', style: { paddingTop: low ? Math.max(24, room.h * (room.phone ? 0.3 : 0.36) - room.top) : room.phone ? 20 : 28 }, className: 'pb-24', children }
  return apart ? <><form {...form} /><div {...all} /></> : <form {...form} {...all} />
}
/** Where the light waits, once it is known where that is. */
function useAim(aim: () => Parameters<Point['to']> | null, deps: unknown[]) {
  const { point, room } = useFilm()
  useLayoutEffect(() => {
    const go = () => { const at = aim(); if (at) void point.to(...at) }
    // It is the lamp of the robot for a moment, and comes from there.
    const busy = robot.until - Number(document.timeline.currentTime)
    if (busy <= 0 || still()) return go()
    let live = true
    void wait(busy).then(() => { if (live) go() })
    return () => { live = false }
  }, [room, ...deps])
}
const robot = { until: 0 }

/** What somebody types stands on the stage itself, and the light is the cursor. */
function useCursor(ready: boolean, value: string) {
  const { point, room } = useFilm(), box = useRef<HTMLInputElement & HTMLTextAreaElement>(null), mark = useRef<HTMLElement>(null), [at, setAt] = useState(value.length), [focused, setFocused] = useState(true), came = useRef(false)
  const look = () => {
    const el = box.current
    if (!el) return
    setAt(el.selectionDirection === 'backward' ? el.selectionStart ?? 0 : el.selectionEnd ?? 0)
    // What does not fit goes on to the left, and fades out there.
    el.style.maskImage = el.scrollLeft > 0 ? 'linear-gradient(90deg, transparent, #000 1em)' : ''
  }
  useEffect(() => {
    if (!ready) return
    const el = mark.current!, r = el.getBoundingClientRect(), y = standing(el).y + r.height / 2 - (box.current?.scrollTop ?? 0)
    const first = !came.current, far = Math.abs(point.now().x - r.x) + Math.abs(point.now().y - y), ms = !first ? 90 : far < 60 ? 260 : 900
    came.current = true
    void point.to(r.x + 1 - (box.current?.scrollLeft ?? 0), y, focused ? { ms, bar: r.height * 0.86, arc: first } : { ms, size: 6 })
    if (focused) point.awake()
  }, [ready, value, at, focused, room, point])
  const on = { onSelect: look, onKeyUp: look, onPointerUp: look, onFocus: () => { setFocused(true); look() }, onBlur: () => setFocused(false) }
  return { box, mark, at, on, look }
}
const typed = 'w-full bg-transparent font-semibold tracking-tight caret-transparent outline-none placeholder:text-foreground/22'
/** One line. The mark behind it is where the cursor stands. */
function Line({ value, onChange, ready, size, ...props }: { value: string; onChange: (value: string) => void; ready: boolean; size: number } & Omit<React.ComponentProps<'input'>, 'value' | 'onChange' | 'size'>) {
  const { box, mark, at, on, look } = useCursor(ready, value)
  useLayoutEffect(() => { box.current!.focus({ preventScroll: true }); box.current!.setSelectionRange(value.length, value.length) }, [])
  return (
    <span className="relative block min-w-0 flex-1 overflow-clip" style={{ fontSize: size, lineHeight: 1.2 }}>
      <input ref={box} type="text" spellCheck={false} value={value} onChange={e => { onChange(e.target.value); requestAnimationFrame(look) }} {...on} {...props} className={cn(typed, 'block h-[1.2em] p-0')} />
      <span aria-hidden className="pointer-events-none invisible absolute top-0 left-0 font-semibold tracking-tight whitespace-pre">{value.slice(0, at)}<i ref={mark} className="inline-block h-[1.2em] w-0 align-bottom" /></span>
    </span>
  )
}
let ruler: CanvasRenderingContext2D | null = null
/** A long name gets smaller until it fits. */
function fit(text: string, width: number, big: number, small: number) {
  ruler ??= document.createElement('canvas').getContext('2d')!
  ruler.font = '600 100px "Geist Variable", sans-serif'
  const wide = (ruler.measureText(text).width - text.length * 2.5) / 100
  return Math.max(small, Math.min(big, Math.floor(width / Math.max(wide, 0.01))))
}

/** Words on one row, or below each other, of which one is chosen. The light stands under it, and the arrow keys carry it along. */
function Choice<K extends string>({ label, options, value, onChange, down, className }: { label: string; options: readonly { key: K; label: string; about?: string; icon?: ReactNode }[]; value: K; onChange: (key: K) => void; down?: boolean; className?: string }) {
  const { opened } = useFilm(), all = useRef<HTMLDivElement>(null), first = useRef(true)
  useAim(() => {
    const el = all.current!.querySelector<HTMLElement>(`[data-choice="${value}"] [data-word]`), r = el && standing(el)
    if (!r) return null
    const slow = first.current
    first.current = false
    return down ? [r.x - 18, r.y + r.height / 2, { ms: slow ? 900 : 350, arc: slow }] : [r.x + r.width / 2, r.y + r.height + 12, { ms: slow ? 900 : 350, arc: slow }]
  }, [value, down, options.map(o => o.about).join()])
  useEffect(() => { all.current!.querySelector<HTMLElement>('[data-state=checked]')?.focus({ preventScroll: true }) }, [opened])
  // Not every browser puts the cursor on what is clicked, and Enter goes by where it is.
  const pick = (key: K) => { onChange(key); all.current!.querySelector<HTMLElement>(`[data-choice="${key}"]`)?.focus({ preventScroll: true }) }
  return (
    <Radio.Root ref={all} value={value} onValueChange={v => pick(v as K)} aria-label={label} className={cn('flex flex-wrap gap-x-9 gap-y-5', down && 'flex-col gap-y-6 pl-0.5', className)}>
      {options.map((o, i) => (
        <Radio.Item key={o.key} value={o.key} data-in data-choice={o.key} onKeyDown={e => {
          const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
          if (by) { e.preventDefault(); pick(options[(i + by + options.length) % options.length].key) }
          if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.form?.requestSubmit() }
        }}
          className="group/choice text-left outline-none">
          <span data-word className={cn('text-[22px] leading-tight font-semibold tracking-tight text-foreground/55 transition-colors duration-300 group-hover/choice:text-foreground/85 group-data-[state=checked]/choice:text-foreground sm:text-[28px]', o.icon && 'flex items-center gap-4')}>
            {o.icon && <span className="grid size-11 shrink-0 place-items-center rounded-xl border bg-muted opacity-60 transition-opacity duration-300 group-hover/choice:opacity-85 group-data-[state=checked]/choice:opacity-100">{o.icon}</span>}{o.label}
          </span>
          {o.about && <span className={cn('block max-w-xl text-[15px] leading-relaxed text-pretty text-muted-foreground', o.icon ? 'mt-0.5 pl-15' : 'mt-1.5')}>{o.about}</span>}
        </Radio.Item>
      ))}
    </Radio.Root>
  )
}

function Name() {
  const { details, change, save, room, point, opened, layer, go } = useFilm(), app = useAppAbout()
  const written = useRef<HTMLSpanElement>(null), [ready, setReady] = useState(!opened.current), hello = `${greeting(new Date().getHours())},`
  useEffect(() => {
    dim('hello', 'mark')
    if (!opened.current) return
    let live = true
    const outer = written.current!, inner = outer.firstElementChild!, r = outer.getBoundingClientRect(), y = r.y + r.height * 0.55
    void (async () => {
      outer.style.visibility = 'hidden'
      await point.to(r.x - 2, y, { ms: 850, arc: true })
      if (!live) return
      outer.style.visibility = ''
      run(outer, [{ transform: 'translateX(-100%)' }, { transform: 'none' }], 750, { easing: WRITE })
      run(inner, [{ transform: 'translateX(100%)' }, { transform: 'none' }], 750, { easing: WRITE })
      if (still()) run(outer, [{ opacity: 0 }, { opacity: 1 }], 400)
      await point.to(r.right, y, { ms: 750, easing: WRITE })
      opened.current = false
      if (live) setReady(true)
    })()
    return () => { live = false }
  }, [opened, point])
  const next = async () => {
    const real = document.querySelector<HTMLElement>('[data-film=hello]'), from = real && spot(real) && over(written.current!, real), first = details.ownerName.trim().split(/\s+/)[0]
    // On a phone the name stands below the greeting, and fades there.
    if (from) { written.current!.dataset.flown = ''; if (!room.phone) written.current!.parentElement!.querySelector('input')!.dataset.first = first }
    void save()
    go(1)
    // The real greeting has the name in it a moment later, and comes from here.
    await frame()
    await says(real, first)
    light('mark')
    if (!real || !from) return light('hello')
    const { copy, done } = bring(layer(), real, from, { opacity: 0.28, from: room.phone ? 0.4 : 1 })
    await copy.getAnimations()[0]?.finished.catch(() => {})
    land('hello', real)
    done()
  }
  const first = details.ownerName || ' ', wide = room.width
  const size = room.phone ? fit(first, wide, room.big, 18) : fit(`${hello} ${first}`, wide - 8, room.big, 20)
  return (
    <Scene low onNext={() => void next()} start={opened.current ? 1500 : undefined}>
      <div className="flex font-semibold tracking-tight max-md:flex-col" style={{ fontSize: size, lineHeight: 1.2 }}>
        <span ref={written} data-write className="shrink-0" style={{ fontSize: room.phone ? room.big : size }}><span>{`${hello} `}</span></span>
        <Line value={details.ownerName} onChange={ownerName => change({ ownerName })} ready={ready} size={size} name="name" autoComplete="name" maxLength={200} aria-label="Your first and last name" aria-describedby="opening-hint" />
      </div>
      <Hint><span id="opening-hint">Your first and last name</span></Hint>
      <Next quiet={app && <span data-in="plain" className="ml-3 text-[13px] text-muted-foreground max-sm:mt-3 max-sm:ml-0 max-sm:w-full">Used the CRM on this computer before? <button type="button" className={textLink} onClick={() => void tellApp({ do: 'bring' })}>Take your data along</button></span>} />
    </Scene>
  )
}

function Must({ of, title, hint, problem, none, ...line }: { of: 'ownerEmail' | 'website'; title: string; hint: string; problem: (value: string) => string | null; none?: string } & Pick<React.ComponentProps<'input'>, 'name' | 'autoComplete' | 'inputMode' | 'placeholder'>) {
  const { details, change, save, room, go, calm } = useFilm(), [wrong, setWrong] = useState<string | null>(null), box = useRef<HTMLDivElement>(null), value = details[of]
  const next = () => {
    const found = problem(value)
    if (found) { setWrong(found); box.current!.querySelector('input')!.focus({ preventScroll: true }); return }
    void save()
    go(1)
  }
  return (
    <Scene low onNext={next}>
      <Title>{title}</Title>
      <div ref={box} data-in className="mt-5"><Line value={value} onChange={v => { setWrong(null); change({ [of]: v }) }} ready size={fit(value || line.placeholder!, room.width - 8, room.phone ? 26 : 40, 18)} maxLength={300} autoCapitalize="none" autoCorrect="off" aria-label={title} aria-invalid={!!wrong} aria-describedby="opening-hint" {...line} /></div>
      <Hint><span id="opening-hint" role={wrong ? 'alert' : undefined} className={cn(wrong && 'text-destructive')}>{wrong ?? hint}</span></Hint>
      <Next quiet={none && <Button data-in="plain" type="button" variant="ghost" size="lg" className="rounded-full text-muted-foreground" onClick={() => { if (calm()) { change({ [of]: '' }); go(1) } }}>{none}</Button>} />
    </Scene>
  )
}
const Email = () => <Must of="ownerEmail" title="What is your email?" hint="So people can reach you, and to sign in once your CRM runs online." problem={emailProblem} name="email" autoComplete="email" inputMode="email" placeholder="name@example.com" />
const Website = () => <Must of="website" title="What is your website?" hint="AI can read it and write down what you do." problem={websiteProblem} none="I have no website" name="url" autoComplete="url" inputMode="url" placeholder="example.com" />

const plural = (currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'name' }).formatToParts(2).find(p => p.type === 'currency')?.value ?? currency
function Business() {
  const { details, change, save, room, layer, go } = useFilm(), [open, setOpen] = useState(false), line = useRef<HTMLDivElement>(null)
  useEffect(() => dim('name', 'menu', 'edge'), [])
  const size = fit(details.businessName || 'Your business', room.width - 8, room.big, 18)
  const next = async () => {
    const real = document.querySelector<HTMLElement>('[data-film=name]'), box = line.current!.querySelector('input')!, named = !!details.businessName.trim(), from = named && real && spot(real) && over(box, real, spot(line.current!)), app = document.querySelector<HTMLElement>('[data-slot=sidebar-wrapper]')
    if (from) box.dataset.flown = ''
    void save()
    go(1)
    await frame()
    await says(real, details.businessName.trim())
    light('edge', 'menu')
    if (!from || !real || !app) return light('name')
    // One steps back from the app at the same time, so it flies in there and not on the stage.
    const { copy, done } = bring(app, real, from, { color: getComputedStyle(box).color, from: real.scrollWidth > real.clientWidth ? 0.4 : 1 })
    real.style.visibility = 'hidden'
    light('name')
    await copy.getAnimations()[0]?.finished.catch(() => {})
    real.style.visibility = ''
    done()
  }
  return (
    <Scene low onNext={() => void next()}>
      <div ref={line} data-in><Line value={details.businessName} onChange={businessName => change({ businessName })} ready size={size} name="organization" autoComplete="organization" maxLength={200} placeholder="Your business" aria-label="The name of your business" /></div>
      <Hint>{details.timezone.split('/').at(-1)!.replaceAll('_', ' ')} time, {plural(details.currency)}. <button type="button" aria-expanded={open} className={textLink} onClick={() => setOpen(!open)}>{open ? 'Done' : 'Change'}</button></Hint>
      {open && <div className="mt-5 grid max-w-xl gap-3 motion-safe:animate-in motion-safe:fade-in-0 sm:grid-cols-2">
        <div><label htmlFor="opening-zone" className="mb-1.5 block text-[13px] text-muted-foreground">Time zone</label><TimeZone id="opening-zone" value={details.timezone} onChange={timezone => change({ timezone })} /></div>
        <div><label htmlFor="opening-currency" className="mb-1.5 block text-[13px] text-muted-foreground">Currency</label><Currency id="opening-currency" value={details.currency} onChange={currency => change({ currency })} /></div>
      </div>}
      <Next />
    </Scene>
  )
}

/** Who asked the computer for less see-through gets no glass, so it is not offered. */
const canGlass = () => !['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)', '(forced-colors: active)'].some(q => matchMedia(q).matches)
export const lookOf = (key: LookKey) => { const { theme, glass } = LOOKS.find(l => l.key === key)!; return { theme, glass } }
function LookScene() {
  const { s, set, room, go, layer } = useFilm(), hole = useRef<HTMLDivElement>(null), dark = useRef<HTMLDivElement>(null), shown = useRef<LookKey>('dark'), gone = useRef(false)
  const top = room.phone ? 256 : 244, right = room.phone ? room.x : 48, k = Math.min((room.w - room.x - right) / room.w, (room.h - top - 92) / room.h), left = room.phone ? (room.w - room.w * k) / 2 : room.x
  const app = () => document.querySelector<HTMLElement>('[data-slot=sidebar-wrapper]')!
  const far = `translate(${left}px, ${top}px) scale(${k})`, outside = `translate(${-left}px, ${-top}px) scale(${1 / k})`
  useLayoutEffect(() => {
    const el = app(), page = document.documentElement
    el.style.transformOrigin = '0 0'
    el.style.transform = far
    page.dataset.far = ''
    return () => { el.style.transform = ''; delete page.dataset.far }
  }, [far])
  useLayoutEffect(() => {
    run(app(), [{ transform: 'none' }, { transform: far }], 1200)
    run(hole.current!, [{ transform: outside }, { transform: 'none' }], 1200)
    if (still()) run(dark.current!, [{ opacity: 1 }, { opacity: 0 }], 400)
  }, [])
  // Only a click changes it. The words lie between the first one and Continue, so a mouse on its way there would make everything flash.
  const want = useRef(s.look), turning = useRef(false)
  want.current = s.look
  useEffect(() => {
    // Whoever clicks through them quickly sees one calm fade after the other, and the last one stays.
    if (turning.current) return
    turning.current = true
    void (async () => {
      while (!gone.current && shown.current !== want.current) {
        // The page stands still for a moment before it fades. By then the light has arrived, so nobody sees that.
        await wait(200)
        if (gone.current) break
        shown.current = want.current
        await fade(() => { if (!gone.current) tryLook(lookOf(shown.current)) })
      }
      turning.current = false
    })()
  }, [s.look])
  const away = async (by: 1 | -1) => {
    if (gone.current) return
    gone.current = true
    const page = document.documentElement, black = shown.current !== 'dark' || still()
    // Out of the light the app is black for a moment, and dark after that.
    if (black) {
      await run(dark.current!, [{ opacity: 0 }, { opacity: 1 }], 280, { fill: 'both', easing: 'ease-in' }).finished.catch(() => {})
      page.dataset.now = ''
      tryLook(lookOf('dark'))
      await frame()
      if (!still()) delete page.dataset.now
    }
    const el = app(), edge = hole.current!.cloneNode(true) as HTMLElement
    go(by)
    if (still()) { await frame(); delete page.dataset.now; return }
    // The frame around it opens as far as the screen.
    layer().prepend(edge)
    if (black) run(edge.firstElementChild!, [{ opacity: 1 }, { opacity: 0 }], 600, { fill: 'both', easing: 'ease-out' })
    void run(edge, [{ transform: 'none' }, { transform: outside }], 900, { fill: 'both' }).finished.then(() => edge.remove(), () => edge.remove())
    run(el, [{ transform: far }, { transform: 'none' }], 900)
  }
  const back = useRef(away)
  back.current = away
  useEffect(() => { const onBack = (e: Event) => { e.preventDefault(); void back.current(-1) }; window.addEventListener('opening:back', onBack); return () => window.removeEventListener('opening:back', onBack) }, [])
  return (
    <>
      <div ref={hole} aria-hidden data-flown className="fixed -z-1 rounded-xl shadow-[0_0_0_200vmax_#000,inset_0_0_0_1px_rgb(255_255_255/.13)]" style={{ left, top, width: room.w * k, height: room.h * k, transformOrigin: '0 0' }}><div ref={dark} className="size-full rounded-xl bg-black opacity-0" /></div>
      <Scene onNext={() => void away(1)} start={360}>
        <Title>How should it look?</Title>
        <div className="mt-5 flex flex-wrap items-center gap-x-12 gap-y-8">
          <Choice label="How should it look?" options={LOOKS.filter(l => l.key !== 'glass' || canGlass())} value={s.look} onChange={look => set({ look })} />
          <Next className="mt-0" />
        </div>
      </Scene>
    </>
  )
}

function About() {
  const { details, change, save, setup, room, point, layer, go } = useFilm(), value = details.aboutBusiness, { box, mark, at, on, look } = useCursor(true, value)
  const site = domainOf(details.website), ai = AI.some(c => setup.connected[c]), long = value.length > 160, [low] = useState(!long && !(site && ai))
  const { write, busy, problem, mine, back } = useWriteAbout(details.website, value, aboutBusiness => { change({ aboutBusiness }); requestAnimationFrame(() => { const el = box.current; if (el) { el.setSelectionRange(0, 0); el.scrollTop = 0; look() } }) })
  useEffect(() => { if (!site || !ai || value.trim()) return; const timer = setTimeout(write, 700); return () => clearTimeout(timer) }, [])
  useLayoutEffect(() => { box.current!.focus({ preventScroll: true }); box.current!.setSelectionRange(value.length, value.length) }, [])
  const next = async () => {
    const size = room.phone ? 64 : 104, x = Math.min(room.x + room.width, room.w - 24) - size, y = room.phone ? 62 : room.top - 14, lines = mark.current!.parentElement!
    if (value.trim()) {
      // The light gathers the words and carries them over, and what they become stands under it: it is the lamp on the antenna.
      lines.textContent = value
      box.current!.dataset.flown = ''
      void send(layer(), lines, { x: x + size / 2 - 3, y: y + size / 6 - 3, width: 6, height: 6 }, { ms: 750, easing: 'cubic-bezier(.55, 0, .2, 1)' })
      robot.until = Number(document.timeline.currentTime) + 1350
      window.dispatchEvent(new CustomEvent('opening:robot', { detail: { x, y, size } }))
      void point.to(x + size / 2, y + size / 6, { ms: 750, size: size * 0.108, easing: 'cubic-bezier(.55, 0, .2, 1)' })
    }
    void save()
    go(1)
  }
  return (
    <Scene low={low} onNext={() => void next()} start={300}>
      <Title>What do you do?</Title>
      <div data-in className={cn('relative mt-5 max-w-3xl', long ? 'text-[17px] sm:text-[19px]' : 'text-[20px] sm:text-[28px]', 'leading-[1.4]')}>
        <TextareaAutosize ref={box} minRows={1} maxRows={long ? 12 : 6} maxLength={4000} aria-label="What do you do?" aria-describedby="opening-hint" placeholder={busy ? `Reading ${site}` : 'We do the books for small restaurants.'} value={value} {...on}
          onChange={e => { change({ aboutBusiness: e.target.value }); requestAnimationFrame(look) }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }} className={cn(typed, 'block resize-none p-0 leading-[1.4] font-medium')} />
        <div aria-hidden className="pointer-events-none invisible absolute inset-0 overflow-clip font-medium tracking-tight wrap-break-word whitespace-pre-wrap">{value.slice(0, at)}<i ref={mark} className="inline-block h-[1.4em] w-0 align-bottom" /></div>
      </div>
      <Hint><span id="opening-hint">Your agents read this before they write a word.</span>{site && !ai && <> <button type="button" className={textLink} onClick={() => go(-1, 'connect:ai')}>Connect an AI and it writes this for you</button></>}</Hint>
      {problem && <p role="alert" className="mt-3 max-w-xl text-[15px] leading-relaxed text-pretty text-destructive">{problem.message}</p>}
      <Next quiet={site && ai && <span data-in="plain" className="flex flex-wrap items-center">
        <Button type="button" variant="ghost" size="lg" disabled={busy} className="rounded-full text-muted-foreground" onClick={write}>{busy ? <Spinner /> : <Sparkles className="text-brand" />}Write with AI</Button>
        {mine && !busy && <Button type="button" variant="ghost" size="lg" className="rounded-full text-muted-foreground" onClick={back}><Undo2 />Back to mine</Button>}
      </span>} />
    </Scene>
  )
}
/** Comes to life under the light, blinks once, and moves into its place in the menu. */
export function Robot({ layer }: { layer: () => HTMLElement }) {
  const [at, setAt] = useState<{ x: number; y: number; size: number } | null>(null), box = useRef<HTMLDivElement>(null)
  useEffect(() => { const come = (e: Event) => setAt((e as CustomEvent).detail); window.addEventListener('opening:robot', come); return () => window.removeEventListener('opening:robot', come) }, [])
  useEffect(() => {
    if (!at) return
    let live = true
    void (async () => {
      const el = box.current!, eyes = el.querySelector('svg > g')
      run(el, [{ opacity: 0, transform: 'translateY(10px) scale(.94)' }, { opacity: 1, transform: 'none' }], 700, { delay: 480 })
      await wait(1350)
      if (live && eyes) run(eyes, [{ transform: 'none' }, { transform: 'scaleY(.1)', offset: 0.45 }, { transform: 'none' }], 220, { easing: 'ease-in-out' })
      await wait(330)
      if (!live) return
      const icon = entry('/agents')?.querySelector('svg'), to = icon && spot(icon)
      if (to) { void send(layer(), el, to, { ms: 900 }); setAt(null); await wait(560); near('/agents'); await wait(700); near() }
      else { await run(el, [{ opacity: 1 }, { opacity: 0 }], 400).finished.catch(() => {}); setAt(null) }
    })()
    return () => { live = false }
  }, [at, layer])
  return at && <div ref={box} aria-hidden className="fixed" style={{ left: at.x, top: at.y, width: at.size, height: at.size }}><AgentFace look={{ face: 0, color: 0 }} className="size-full bg-transparent!" /></div>
}
/** The entries of the menu that something is about are a little brighter. */
function near(...to: string[]) { document.querySelectorAll('[data-near]').forEach(el => el.removeAttribute('data-near')); for (const t of to) entry(t)?.closest('[data-slot=sidebar-menu-item]')?.setAttribute('data-near', '') }

const CARDS_IN = [3, 2, 2, 1, 2, 1, 1]
function Pipeline() {
  const { setup, room, layer, go } = useFilm(), pick = usePickPipeline(), board = useRef<HTMLDivElement>(null), [now, setNow] = useState(setup.pipeline ?? setup.pipelines[0].key)
  const chosen = setup.pipelines.find(p => p.key === now) ?? setup.pipelines[0], most = Math.max(...setup.pipelines.map(p => p.stages.length)), n = chosen.stages.length
  const next = () => { const el = board.current!, to = entry('/opportunities'), at = to && spot(to); go(1); if (at) { void send(layer(), el, { ...at, width: 24, height: 16, y: at.y + 8, x: at.x + 6 }, { ms: 900 }); setTimeout(() => near('/opportunities'), 500); setTimeout(() => near(), 1300) } }
  return (
    <Scene onNext={next}>
      <Title>What should it keep track of?</Title>
      <Choice label="What should it keep track of?" className="mt-7" options={setup.pipelines.map(p => ({ key: p.key, label: p.name }))} value={now} onChange={key => { setNow(key); pick(key) }} />
      <Hint className="mt-8">{chosen.description}.</Hint>
      <div data-in="plain" className="mt-8">
        <div ref={board} aria-hidden data-flown className="relative overflow-clip" style={{ height: room.h < 720 && room.phone ? 110 : room.phone ? 150 : room.h > 820 ? 252 : 190 }}>
          {Array.from({ length: most }, (_, i) => {
            const stage = chosen.stages[i]
            return (
              <div key={i} className="absolute top-0 left-0 pr-3 transition-[transform,opacity,width] duration-450 ease-(--glide) motion-reduce:transition-opacity" style={{ width: `${100 / Math.max(n, room.phone ? 3 : 1)}%`, transform: `translateX(${i * 100}%)`, opacity: stage ? 1 : 0, transitionDelay: `${i * 18}ms` }}>
                <span className="block h-[3px] rounded-full transition-colors duration-450" style={{ background: stage?.color ?? 'transparent' }} />
                <p className={cn('mt-2.5 h-9 leading-4 text-muted-foreground', room.phone ? 'text-[11px] tracking-tight' : 'text-[13px]')}>{stage?.name}</p>
                <span className="block space-y-2">{stage && n > 1 && Array.from({ length: CARDS_IN[i] }, (_, c) => <span key={c} className={cn('block rounded-md border bg-card/60', !room.phone && room.h > 820 ? 'h-13' : 'h-8')} />)}</span>
              </div>
            )
          })}
        </div>
      </div>
      <Next className="mt-4" />
    </Scene>
  )
}

function Goals() {
  const { s, set, room, go, point } = useFilm(), all = useRef<HTMLDivElement>(null), [on, setOn] = useState<GoalKey>(s.goals.at(-1) ?? 'customers')
  const toggle = (key: GoalKey) => { setOn(key); set({ all: false, goals: s.goals.includes(key) ? s.goals.filter(g => g !== key) : [...s.goals, key] }) }
  useEffect(() => { near(...GOALS.filter(g => s.goals.includes(g.key)).flatMap(g => g.menu)); return () => near() }, [s.goals])
  useEffect(() => { all.current!.querySelector<HTMLElement>(`[data-goal=${on}]`)?.focus({ preventScroll: true }) }, [])
  const slow = useRef(true)
  useLayoutEffect(() => {
    const r = standing(all.current!.querySelector<HTMLElement>(`[data-goal=${on}]`)!), first = slow.current
    slow.current = false
    void point.to(r.x + 7, r.y + r.height / 2, { ms: first ? 900 : 450, arc: first })
  }, [on, room, point])
  const move = (e: React.KeyboardEvent, i: number) => { const to = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!to) return; e.preventDefault(); all.current!.querySelectorAll<HTMLElement>('[data-goal]')[(i + to + GOALS.length) % GOALS.length].focus() }
  return (
    <Scene onNext={() => go(1)}>
      <Title>What do you want to do with it?</Title>
      <Hint>Pick as many as you like. What they need comes next.</Hint>
      <div ref={all} role="group" aria-label="What do you want to do with it?" className="mt-6 flex flex-col items-start gap-0.5">
        {GOALS.map((g, i) => {
          const picked = s.goals.includes(g.key)
          return (
            <button key={g.key} type="button" role="checkbox" aria-checked={picked} data-in data-goal={g.key} onFocus={() => setOn(g.key)} onClick={() => toggle(g.key)} onKeyDown={e => { move(e, i); if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}
              className={cn('flex items-center gap-3 rounded-md py-1.5 pr-3 pl-7 text-left text-[20px] leading-tight font-semibold tracking-tight outline-none transition-colors duration-300', room.h < 800 ? 'py-1 max-sm:py-0.5 sm:text-[22px]' : 'sm:text-[26px]', picked ? 'text-foreground' : 'text-foreground/55 hover:text-foreground/85')}>
              {g.label}<Check aria-hidden className={cn('size-5 shrink-0 transition-opacity duration-300', picked ? 'opacity-100' : 'opacity-0')} />
            </button>
          )
        })}
      </div>
      <Next quiet={<Button data-in="plain" type="button" variant="ghost" size="lg" className="rounded-full text-muted-foreground" onClick={() => { set({ all: true }); go(1) }}>Show me everything</Button>} />
    </Scene>
  )
}

function Host() {
  const { s, set, go } = useFilm(), places = usePlaces()
  return (
    <Scene onNext={() => go(1)}>
      <Title>Where should it run?</Title>
      <Choice label="Where should it run?" down className="mt-8 pl-6" options={places} value={s.host} onChange={host => set({ host })} />
      <Hint className="mt-8 pl-6">You can change this at any time. It moves as it is, and comes back the same way.</Hint>
      <Next className="mt-8" />
    </Scene>
  )
}

const works = (card: ConnectionCard | undefined) => card?.state === 'on' || card?.state === 'busy'
function Connect() {
  const { s, room, point, go, layer, calm } = useFilm(), at = s.at.slice('connect:'.length), need = needOf(at), choices = choicesOf(at), cards = useConnectionCards().data
  const [picked, setPicked] = useState<ConnectionKey>(), key = choices.find(c => works(cards?.find(x => x.key === c))) ?? picked ?? choices[0]
  const { name, gives, costs } = CARDS.find(c => c.key === key)!, { why, takes, note } = about(need, s.host), many = choices.length > 1, card = many ? cards?.find(c => c.key === key) : cardOf(cards, key), on = works(card), half = key === 'phone' && card?.state === 'started'
  const [open, setOpen] = useState(false), [picking, setPicking] = useState(false), tile = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null), was = useRef<boolean | undefined>(undefined), Inside = many ? AI_INSIDE[key as CompanyKey] : INSIDE[key]
  useLayoutEffect(() => {
    // It comes up from the row at the bottom, where it waits its turn.
    const from = document.querySelector(`[data-shelf=${need}]`), r = from && spot(from), to = tile.current!.getBoundingClientRect()
    if (r) run(tile.current!, [{ transform: `translate(${r.x - to.x}px, ${r.y - to.y}px) scale(${r.width / to.width})`, opacity: 0.5 }, { opacity: 1, offset: 0.4 }, { transform: 'none', opacity: 1 }], 750, { delay: 60 })
    else run(tile.current!, [{ opacity: 0 }, { opacity: 1 }], 500)
  }, [])
  useAim(() => { const r = standing(tile.current!); return [r.x + r.width + 1, r.y - 1, { ms: 900, size: on ? 10 : 6, arc: true, glow: on ? 0.9 : 0.5 }] }, [on, open])
  useEffect(() => { near(...GOALS.filter(g => (g.needs as readonly string[]).includes(need)).flatMap(g => g.menu)); return () => near() }, [need])
  useEffect(() => {
    if (!card) return
    // It was just connected: the light opens, and the steps make room for what is there now.
    if (was.current === false && on) { setOpen(false); void point.flash(); requestAnimationFrame(() => tile.current?.closest('[data-scene]')?.querySelector<HTMLElement>('[type=submit]')?.focus({ preventScroll: true })) }
    was.current = on
  }, [card, on, point])
  const show = () => {
    const top = tile.current!.getBoundingClientRect().top
    setOpen(true)
    requestAnimationFrame(() => {
      const box = panel.current
      if (!box) return
      run(tile.current!.parentElement!, [{ transform: `translateY(${top - tile.current!.getBoundingClientRect().top}px)` }, { transform: 'none' }], 600)
      run(box, [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], 600)
      box.querySelector<HTMLElement>('button, a, input')?.focus({ preventScroll: true })
    })
  }
  const leave = (by: 1 | -1, to?: string) => { const row = document.querySelector(`[data-shelf=${need}]`), there = row && spot(row); if (there && by > 0) { void send(layer(), tile.current!, there, { ms: 700 }); tile.current!.dataset.flown = '' } go(by, to) }
  return (
    <>
      <Scene apart low={!open && !(room.phone && choices.length > 1)} start={380} onNext={() => { if (on) leave(1); else if (half) setPicking(true); else if (!open) show() }}>
        <div className={cn(!open && !room.phone && '-mt-24')}>
          <div className={cn('flex gap-5', !open && 'flex-col', open && 'items-center')}>
            <div ref={tile} data-tile className={cn('grid shrink-0 place-items-center rounded-2xl border bg-card', open ? 'size-12 rounded-xl' : 'size-16')}><BrandLogo brand={CONNECTION_BRAND[key]} className="size-1/2" /></div>
            <Title className={open ? 'text-2xl sm:text-[28px]' : ''}>{on || half ? `${name} is connected` : choices.length > 1 ? 'Connect your AI' : `Connect ${name}`}</Title>
          </div>
          {!on && choices.length > 1 && <Companies choices={choices} value={key} onChange={setPicked} />}
          {on ? <Alive connection={key} card={card!} /> : half ? <Hint>{card.detail}</Hint> : !open && (
            <>
              <p data-in className="mt-3 max-w-2xl text-[17px] leading-relaxed text-pretty">{gives}</p>
              <Hint className="mt-2">{why}</Hint>
              {note && <Hint className="mt-2">{note}</Hint>}
              <p data-in className="mt-4 text-[13px] text-muted-foreground">{costs}<span className="px-2">·</span>{takes}</p>
            </>
          )}
          {open && !on && !half && <div ref={panel} data-panel data-in="plain" className="mt-6 max-w-2xl rounded-xl border bg-card p-5">{key === 'google' ? <GoogleSettings here /> : <Inside key={key} />}</div>}
        </div>
        {on ? <Next /> : (
          // The steps can be longer than the window, and the way past them stays in view.
          <div className={cn('flex flex-wrap items-center gap-1', open && !half && !room.phone ? 'fixed bottom-3 z-1' : 'mt-8')} style={{ left: room.x }}>
            {(half || !open) && <On className="mr-2">{half ? 'Get a number' : 'Connect'}</On>}
            <Button data-in="plain" type="button" variant="ghost" size="lg" className={cn('rounded-full px-4 text-muted-foreground max-sm:px-3', open && !half && '-ml-4 max-sm:-ml-3')} onClick={() => calm() && leave(1)}>Not now</Button>
            <Button data-in="plain" type="button" variant="ghost" size="lg" className="rounded-full px-4 text-muted-foreground max-sm:px-3" onClick={() => calm() && leave(1, AFTER_CONNECTIONS)}>Skip the rest</Button>
          </div>
        )}
      </Scene>
      {key === 'phone' && <GetNumber open={picking} onOpenChange={setPicking} />}
    </>
  )
}
/** Every company there is, with its logo. What is said below is about the one that is picked. */
function Companies({ choices, value, onChange }: { choices: readonly ConnectionKey[]; value: ConnectionKey; onChange: (key: ConnectionKey) => void }) {
  return (
    <Radio.Root value={value} onValueChange={v => onChange(v as ConnectionKey)} aria-label="Which AI" data-in="plain" className="mt-5 -ml-1 flex max-w-2xl flex-wrap gap-1.5">
      {choices.map(c => (
        <Radio.Item key={c} value={c} type="button" form={SCENE} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.form?.requestSubmit() } }}
          className="flex h-9 items-center gap-2 rounded-full border border-transparent px-3 text-[15px] font-medium text-foreground/60 transition-colors duration-300 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:border-foreground/20 data-[state=checked]:bg-card data-[state=checked]:text-foreground">
          <BrandLogo brand={CONNECTION_BRAND[c]} name={CARDS.find(x => x.key === c)!.name} className="size-4" />{CARDS.find(x => x.key === c)!.name}
        </Radio.Item>
      ))}
    </Radio.Root>
  )
}
/** Once it is there, something real of it can be seen: the number, the address, the next thing in the calendar. */
function Alive({ connection, card }: { connection: ConnectionKey; card: ConnectionCard }) {
  const soon = useQuery({ queryKey: ['appointments', 'opening'], queryFn: () => api.get<AppointmentView[]>(`/appointments${qs({ from: Date.now(), to: Date.now() + 30 * 86_400_000 })}`), enabled: connection === 'google' }).data?.find(a => a.startAt > Date.now()), asking = useAsking(connection === 'google')
  return (
    <div role="status" className="mt-4 space-y-3 motion-safe:animate-in motion-safe:duration-700 motion-safe:fade-in-0">
      <div className="flex items-center gap-4">
        {needOf(connection) === 'ai' && <AgentFace look={{ face: 0, color: 0 }} className="size-14" />}
        <p className="text-[22px] font-medium tracking-tight wrap-anywhere tabular-nums sm:text-[28px]">{card.detail}</p>
      </div>
      {connection === 'google' && <AskWhose boxes={asking} className="max-w-2xl" />}
      {soon && <p className="text-[15px] text-muted-foreground">Next in your calendar: <span className="text-foreground">{soon.title}</span>, {dayLabel(soon.startAt).replace(/^(To|Yes)/, t => t.toLowerCase())} at {timeLabel(soon.startAt)}</p>}
    </div>
  )
}
/** Every connection there is. One of them opens as a scene of its own and comes back here. */
function Everything() {
  const { s, setup, go, room } = useFilm(), box = useRef<HTMLDivElement>(null)
  useAim(() => { const r = standing(box.current!.closest('form')!.querySelector('h1')!); return [r.x - 16, r.y + r.height / 2, { arc: true }] }, [])
  const pick = (e: React.MouseEvent) => {
    const key = (e.target as Element).closest('a')?.dataset.connection
    if (!key || !CARDS.some(c => c.key === key)) return
    e.preventDefault()
    e.stopPropagation()
    go(1, `connect:${key}`)
  }
  return (
    <Scene onNext={() => go(1)}>
      <Title>Everything it can work with</Title>
      <Hint>{optionalNote(s.host)}</Hint>
      <div ref={box} data-in="plain" className="mt-8 max-w-3xl [&_ul]:bg-card/60" onClickCapture={pick}><ConnectCards connected={setup.connected} /><Stored className="mt-6" /></div>
      {/* The list is longer than most windows, and the way on stays in view. */}
      <div data-foot={room.phone ? undefined : ''} className={room.phone ? 'mt-9' : 'fixed bottom-3 z-1'} style={{ left: room.x }}><On /></div>
    </Scene>
  )
}

const WHO = [
  { key: 'sample', label: 'Made-up people to look around', about: 'With conversations, opportunities and automations. They never get a real message, and one click takes them out again.' },
  { key: 'empty', label: 'Nobody yet, I bring my own', about: 'Add them one by one or from a file.' },
] as const
/** Where the five places stood when the last question was answered. */
export const empty: { at: Spot | null } = { at: null }
function People() {
  const { s, set, go } = useFilm(), row = useRef<HTMLDivElement>(null)
  return (
    <Scene onNext={() => { empty.at = s.sample ? standing(row.current!.firstElementChild as HTMLElement) : null; go(1, 'last') }}>
      <Title>Who should be here when you arrive?</Title>
      <Choice label="Who should be here when you arrive?" down className="mt-8 pl-6" options={WHO} value={s.sample ? 'sample' : 'empty'} onChange={v => set({ sample: v === 'sample' })} />
      <div ref={row} data-in="plain" data-flown aria-hidden className="mt-9 h-12 pl-6"><Circles full={s.sample} /></div>
      <Next className="mt-8">Open my CRM</Next>
    </Scene>
  )
}
/** Five empty places, or one empty line. */
export const Circles = ({ full }: { full: boolean }) => (
  <div className="relative h-12">
    <div className="flex gap-3.5">{Array.from({ length: 5 }, (_, i) => <span key={i} data-circle className="size-12 rounded-full border border-foreground/30 transition-[transform,opacity] duration-500 ease-(--glide)" style={{ transitionDelay: `${i * 30}ms`, ...(!full && { opacity: 0, transform: `translateX(${-i * 24}px) scale(.6)` }) }} />)}</div>
    <span className={cn('absolute top-6 left-0 h-px w-full max-w-74 origin-left bg-foreground/30 transition-[transform,opacity] duration-500 ease-(--glide)', full && 'scale-x-0 opacity-0')} />
  </div>
)

export const VIEWS: Record<Exclude<SceneKey, 'last'>, ComponentType> = { name: Name, email: Email, business: Business, website: Website, look: LookScene, pipeline: Pipeline, goals: Goals, host: Host, connect: Connect, all: Everything, about: About, people: People }
export { frame }
