import { useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Sparkles, Volume2, VolumeX } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { SetupView } from '@shared/views'
import { BrandLogo, CONNECTION_BRAND } from '@/components/app/brand-logo'
import { Mark } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { macApp } from '@/features/leads/app'
import { setTrip } from '@/features/needs/ask'
import { hostNext } from '@/features/settings/online-next'
import { useSetup } from '@/features/setup/first-run'
import { api, showError } from '@/lib/api'
import { fade, keepLook, rememberLook, showLook, tryLook, useShown } from '@/lib/look'
import { SETUP, useAccount, usePref, type Account } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { sceneToOpen, changesTo, choicesOf, needed, START, step, type Details, type Progress, type SceneKey } from './list'
import { playOpening, useFilm } from './play'
import { Circles, empty, FilmContext, frame, lookOf, Robot, VIEWS, type Room } from './scenes'
import { makeSound } from './sound'
import { bring, countMenu, dim, fall, GLIDE, HEAVY, hurry, leave, light, lit, makePoint, over as covers, paintLight, place, run, seat, setPace, spot, spread, still, wait, type Point, type Spot } from './stage'
import './opening.css'

const page = document.documentElement, DARK = lookOf('dark')
const OF: (keyof Details)[] = ['ownerName', 'ownerEmail', 'businessName', 'website', 'aboutBusiness', 'timezone', 'currency']
/** Which parts of the app are there already when one comes back to a scene in the middle. */
const BUILT: [string[], after: string][] = [[['hello', 'mark'], 'name'], [['name', 'menu', 'edge'], 'business']]

function useRoom() {
  const [room, setRoom] = useState<Room | null>(null)
  useEffect(() => {
    let later = 0
    // The menu comes and goes with the width, a moment after the window has changed.
    const sizes = new ResizeObserver(() => look())
    const look = () => {
      const hello = document.querySelector<HTMLElement>('[data-film=hello]')
      if (!hello) { later = requestAnimationFrame(look); return }
      for (const el of [hello, ...document.querySelectorAll('[data-slot=sidebar-inset], .glass-work')]) sizes.observe(el)
      const { x, y } = place(hello), phone = innerWidth < 768
      const next = { x, width: hello.offsetWidth, top: y + hello.offsetHeight + 20, big: innerWidth >= 1200 ? 56 : phone ? 32 : 44, phone, w: innerWidth, h: innerHeight }
      setRoom(old => (old && Object.keys(next).every(k => old[k as keyof Room] === next[k as keyof Room]) ? old : next))
    }
    look()
    window.addEventListener('resize', look)
    return () => { cancelAnimationFrame(later); sizes.disconnect(); window.removeEventListener('resize', look) }
  }, [])
  return room
}

export default function Opening() {
  const film = useFilm(), { data: setup } = useSetup(), { data: account } = useAccount(), [kept, keep] = usePref<Progress | null>('opening', null), room = useRoom()
  // Once the lights go on, what it began with is what it ends with.
  const again = useRef(film === 'again')
  if (!setup || !account || !room) return again.current ? <Curtain /> : <div className="fixed inset-0 z-45 bg-black" />
  return <Film again={again.current} setup={setup} account={account} room={room} kept={kept} keep={keep} />
}

/** Played again, the screen one comes from goes dark first, and Home is there behind the black. */
function Curtain() {
  const box = useRef<HTMLDivElement>(null), navigate = useNavigate()
  useLayoutEffect(() => { let live = true; void run(box.current!, [{ opacity: 0 }, { opacity: 1 }], 900, { easing: 'ease-in-out' }).finished.then(() => { if (live) void navigate('/') }, () => {}); return () => { live = false } }, [navigate])
  return <div ref={box} className="fixed inset-0 z-45 bg-black" />
}

function Film({ again, setup, account, room, kept, keep }: { again: boolean; setup: SetupView; account: Account; room: Room; kept: Progress | null; keep: (p: Progress | null) => void }) {
  const qc = useQueryClient(), { setTheme } = useTheme(), shown = useShown(), { pathname, hash } = useLocation(), navigate = useNavigate()
  const [s, setS] = useState<Progress>(() => ({ ...START, ...kept, ...(again && { at: 'last' }) })), [details, setDetails] = useState<Details>(() => ({ ...Object.fromEntries(OF.map(k => [k, account[k]])) as Details, ...(!again && kept?.details) }))
  const [on, setOn] = useState(false), [over, setOver] = useState(false), [loud, setLoud] = usePref('opening_sound', true), [slow, setSlow] = useState(false)
  const layer = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), flying = useRef<HTMLDivElement>(null), dot = useRef<HTMLDivElement>(null)
  const sound = useMemo(makeSound, []), opened = useRef(!again && s.at === START.at), point = useRef<Point>(null), ending = useRef(false), failed = useRef(false)
  const now = useRef({ s, details, account })
  now.current = { s, details, account }
  useLayoutEffect(() => sound.set(loud), [sound, loud])

  // ---- What was entered ----

  const latest = useRef(keep)
  latest.current = keep
  const changed = () => Object.fromEntries(OF.filter(k => now.current.details[k].trim() !== now.current.account[k]).map(k => [k, now.current.details[k]])) as Partial<Details>
  useEffect(() => {
    if (again || !on) return
    const timer = setTimeout(() => { if (!ending.current) latest.current({ ...now.current.s, details: changed() }) }, 400)
    return () => clearTimeout(timer)
  }, [s, details, on, again])
  /** On the screen at once, and in the CRM right after. */
  const save = async () => {
    const changes = changesTo(now.current.details, now.current.account), before = now.current.account
    if (!Object.keys(changes).length) return
    qc.setQueryData<Account>(['settings', 'account'], old => old && { ...old, ...changes })
    try { await api.patch('/account', changes) } catch (err) { qc.setQueryData(['settings', 'account'], before); throw err }
  }

  // ---- The curtain ----

  const part = (name: string) => layer.current!.querySelector<HTMLElement>(`[data-part=${name}]`)!
  useLayoutEffect(() => {
    const cover = document.getElementById('first'), first = page.dataset.opening === 'first'
    if (first && cover) cover.dataset.on = ''
    page.dataset.opening = 'film'
    page.style.setProperty('--beat', `-${Date.now() % 2400}ms`)
    countMenu()
    lit.clear()
    light(...BUILT.flatMap(([parts, after]) => { const at = VIEW_ORDER.indexOf(now.current.s.at.split(':')[0]); return again || at > VIEW_ORDER.indexOf(after) ? parts : [] }))
    point.current = makePoint(dot.current!)
    // Kept right away, or the page would go along with the computer as soon as the window tells it about another look.
    if (!again) { localStorage.setItem('theme', 'dark'); setTheme('dark') }
    // Only the app may make a sound before somebody has pressed a key, or whoever has just asked for this.
    if (again || macApp) sound.start()
    let live = true
    void (async () => {
      const p = point.current!, cx = innerWidth / 2, cy = innerHeight / 2
      p.put(cx, cy)
      if (again) {
        tryLook(DARK)
        run(p.el, [{ opacity: 0 }, { opacity: 1 }], 900, { delay: 200, easing: 'ease-out' })
        await wait(1900)
      } else {
        tryLook(DARK)
        await document.fonts.load('600 56px "Geist Variable"').catch(() => {})
        // The light breathes once before anything happens. On a slow computer that time is over already.
        await wait(!first ? 1200 : Math.max(150, (page.dataset.seen == null ? 2600 : 1200) - performance.now()))
      }
      if (!live) return
      cover?.remove()
      const beam = part('beam'), glow = part('glow'), rule = part('rule'), heavy = { easing: HEAVY }, open = 2000
      beam.style.opacity = '1'
      const line = run(beam, [{ transform: 'scaleX(.003)', opacity: 0 }, { opacity: 1, offset: 0.12 }, { transform: 'scaleX(1)', opacity: 1 }], 1000)
      run(glow, [{ transform: 'scale(.12, .5)', opacity: 0 }, { opacity: 1, offset: 0.22 }, { transform: 'scale(1.05, 1)', opacity: 0.9, offset: 0.5 }, { transform: 'scale(1.1, 1.5)', opacity: 0 }], 3400)
      await wait(700)
      if (!live) return
      // The line of light comes apart into the two edges of the curtain. The upper one goes on to where the line below the top bar is, and stays as that.
      if (!again) page.dataset.glimpse = ''
      const up = rule.offsetTop + 1 - cy
      line.cancel()
      beam.style.opacity = '0'
      rule.style.opacity = '1'
      run(part('wash'), [{ opacity: 0 }, { opacity: 1, offset: 0.24 }, { opacity: 0 }], 4000, { easing: 'ease-out' })
      for (const [door, y] of [['top', up], ['bottom', cy]] as const) { const el = part(door); el.style.transform = `translateY(${y}px)`; el.style.opacity = '0'; run(el, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.85 }, { transform: `translateY(${y}px)`, opacity: 0 }], open, heavy) }
      for (const seam of layer.current!.querySelectorAll('[data-seam]')) run(seam, [{ opacity: 1 }, { opacity: 0 }], open * 0.75, { easing: 'ease-in' })
      run(rule, [{ transform: `translateY(${-up}px)`, opacity: 0 }, { opacity: 1, offset: 0.6 }, { opacity: 1 }], open, heavy)
      await wait(700)
      if (page.dataset.glimpse != null) { page.dataset.glimpse = 'gone'; void wait(1200).then(() => { delete page.dataset.glimpse }) }
      await wait(150)
      if (live) setOn(true)
      setPace(1)
    })()
    return () => { live = false }
  }, [again])
  // Something on the computer changed between light and dark. In here it stays dark.
  useLayoutEffect(() => { if (page.dataset.opening && !again && !ending.current && page.dataset.far == null && (!shown.dark || shown.glass)) tryLook(DARK) }, [shown, again, s.at])

  // ---- From one scene to the next ----

  const go = (by: 1 | -1, to = step(now.current.s, by)) => {
    if (!to || ending.current) return
    to = sceneToOpen(to, now.current.details.ownerEmail, again)
    if (stage.current) leave(flying.current!, stage.current, [to, now.current.s.at].some(at => at === 'last' || at === 'look'))
    since.current = performance.now()
    stage.current?.scrollTo({ top: 0 })
    if (by > 0) sound.answer()
    setS(old => ({ ...old, at: to }))
  }
  const since = useRef(0), calm = () => performance.now() - since.current > 350
  const back = () => { if (window.dispatchEvent(new Event('opening:back', { cancelable: true }))) go(-1) }
  const view = s.at.split(':')[0] as SceneKey, View = view === 'last' ? null : VIEWS[view]
  // Glass leaves some room around what one works in. It is there from the choice on, or everything would shift when the lights go on.
  useLayoutEffect(() => { if (!again && lookOf(s.look).glass && VIEW_ORDER.indexOf(view) > VIEW_ORDER.indexOf('look')) page.dataset.sheet = ''; else delete page.dataset.sheet }, [s.look, view, again])
  useEffect(() => { document.title = again ? 'Homou' : 'Set up Homou' }, [again])
  useEffect(() => { if (on && !stage.current?.contains(document.activeElement)) stage.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }) }, [s.at, on])
  // A card may lead to a page of its own, such as the one for phone numbers. Here that is part of the scene, and Home has to stay underneath.
  useEffect(() => {
    if (pathname === '/' || ending.current) return
    if (s.at === 'connect:vercel' && hash === '#supabase') { setTrip(null); go(1, 'connect:supabase') }
    void navigate('/', { replace: true })
  }, [pathname, navigate])
  // A CRM from another computer came in, with everything these questions are about.
  useEffect(() => { if (!again && on && !setup.pending && !ending.current && !failed.current && s.at !== 'last') { setS(old => ({ ...old, at: 'last', sample: false, host: 'here' })) } }, [setup.pending, again, on, s.at])

  // ---- The end ----

  const load = async (sample: boolean) => {
    await save()
    if (again) return
    // The second time, after something went wrong, the people may be there already.
    if (sample && (await api.get<SetupView>('/setup')).pending) await api.post('/account/sample')
    const done = await api.post<SetupView>('/setup/finish')
    await qc.invalidateQueries()
    qc.setQueryData(SETUP.queryKey, done)
  }
  const seats = useRef<{ real: HTMLElement; from: Spot; leaves: () => void }[]>([])
  /** The people who are there now take the empty places, one after the other. */
  const people = async () => {
    const circles = [...(stage.current?.querySelectorAll('[data-circle]') ?? [])]
    ;[...document.querySelectorAll<HTMLElement>('[data-film=home] [data-slot=avatar]')].slice(0, circles.length).forEach((real, i) => { const from = spot(circles[i]); if (from && spot(real)) seats.current.push({ real, from, leaves: seat(flying.current!, real, from, i * 110) }) })
    if (seats.current.length) await wait(1150)
  }
  /** Its last picture turns into the app: everything goes to where it is from now on, last of all the light, and where it lands the lights go on. */
  const lights = async (pace: number) => {
    const p = point.current!, look = lookOf(now.current.s.look), real = (q: string) => document.querySelector<HTMLElement>(q)
    // They fly in the app itself, so they turn light together with it.
    const stand = real('[data-slot=sidebar-wrapper]') ?? flying.current!
    ending.current = true
    latest.current(null)
    page.style.setProperty('--pace', String(pace))
    setPace(pace)
    const waiting: (() => void)[] = [], dressed: (() => void)[] = [], way: Animation[] = [], fly = ({ copy, dress, done }: ReturnType<typeof bring>) => { way.push(...copy.getAnimations()); dressed.push(dress); waiting.push(done) }, hide = (el: HTMLElement) => { el.style.visibility = 'hidden'; waiting.push(() => { el.style.visibility = '' }) }
    const comes = (el: HTMLElement, from: Spot | null, delay: number, dark = 0) => { if (!from || !spot(el)) return; hide(el); fly(bring(stand, el, from, { ms: 850, delay, easing: HEAVY, from: dark })) }
    seats.current.forEach(({ real, from, leaves }, i) => { leaves(); comes(real, from, 60 + i * 45, 1) })
    seats.current = []
    layer.current!.querySelectorAll<HTMLElement>('[data-shelf]').forEach((el, i) => { const mine = el.querySelector('img'), twin = mine && [...document.querySelectorAll<HTMLImageElement>('[data-film=home] section img')].find(img => img.src === mine.src); if (mine && twin) comes(twin, spot(mine), 120 + i * 45, 0.5) })
    const name = nameOf(), said = stage.current?.querySelector<HTMLElement>('[data-said]')
    if (name && said && spot(name)) { const from = covers(said, name); if (from) { said.dataset.flown = ''; hide(name); fly(bring(stand, name, from, { ms: 1000, easing: HEAVY, color: getComputedStyle(said).color, from: name.scrollWidth > name.clientWidth ? 0.4 : 1 })) } }
    if (stage.current) leave(flying.current!, stage.current, true)
    setOver(true)
    // Without a business name there is the word instead, and its dot is somewhere else.
    const mark = real('[data-film=mark]'), eye = mark && spot(mark) ? mark.querySelector('circle') : null, logo = eye?.getBoundingClientRect(), ask = spot('[data-ask-button]')
    const at = logo ? { x: logo.x + logo.width / 2, y: logo.y + logo.height / 2, size: logo.width } : ask ? { x: ask.x + ask.width / 2, y: ask.y + ask.height / 2, size: 5 } : { ...p.now(), size: 5 }
    if (!again) light('mark', 'edge')
    page.dataset.lands = ''
    // Kept from here on, also when the window is closed before the last light is on.
    if (!again) rememberLook(look)
    const lands = p.to(at.x, at.y, { ms: 1150, size: at.size, arc: true, breathe: false, easing: 'cubic-bezier(.5, 0, .15, 1)' })
    // It is as good as there. The last few pixels are too slow to wait for.
    await wait(930)
    const undo = spread('[data-film=hello], [data-slot=sidebar-inner] :is([data-slot=sidebar-menu-item], button), [data-slot=sidebar-inset] > div > header > *, [data-top-buttons] button, [data-film=home] > *, [data-film=home] > header > *, [data-film=home] section, [data-film=home] section li', at)
    const wear = () => (again ? tryLook() : keepLook(look)), dark = look.theme === 'dark' && !again
    light('all')
    // What the film shows of the logo turns light together with the page, and goes once the real one is there.
    const same = () => { for (const fn of dressed) fn(); if (mark) part('mark').style.color = getComputedStyle(mark).color }, atOnce = dark && !look.glass
    if (atOnce) { wear(); same() }
    else {
      // One look fades into the other from a picture of what stands there now, and in that everything has to be in its place.
      for (const a of way) a.finish()
      void fade(() => { wear(); same() })
    }
    sound.open()
    void lands.then(() => { if (logo) run(part('mark'), [{ opacity: 1 }, { opacity: 0 }], 200, { delay: atOnce ? 0 : 1100, fill: 'both' }); page.dataset.landed = ''; void p.land(eye ? getComputedStyle(eye).fill : undefined) })
    if (dark) run(part('wash'), [{ transform: `translate(${at.x - innerWidth / 2}px, ${at.y - innerHeight / 2}px) scale(.5)`, opacity: 0 }, { opacity: 0.8, offset: 0.25 }, { transform: `translate(${at.x - innerWidth / 2}px, ${at.y - innerHeight / 2}px) scale(1.5)`, opacity: 0 }], 1700, { easing: 'ease-out' })
    playOpening('lights')
    await wait(1600)
    for (const fn of waiting) fn()
    undo()
    end()
  }
  const end = () => {
    for (const key of ['opening', 'lit', 'far', 'lands', 'landed', 'glimpse', 'now', 'sheet']) delete page.dataset[key]
    for (const key of ['--pace', '--beat']) page.style.removeProperty(key)
    // The rest of the app hears of it only now, because that stops everything that is still fading.
    if (!again) setTheme(lookOf(now.current.s.look).theme)
    showLook()
    setPace(1)
    playOpening(null)
    if (!again && now.current.s.host !== 'here') hostNext.set(now.current.s.host)
  }
  const said = useRef(false)
  /** The last sentence is held while everything behind it is made ready. */
  useEffect(() => {
    if (!on || s.at !== 'last' || said.current) return
    said.current = true
    const patience = setTimeout(() => setSlow(true), 2500 + 1100)
    void (async () => {
      try {
        const held = wait(2100), there = wait(1200)
        await load(now.current.s.sample)
        await frame()
        // First the sentence, then the people.
        await there
        await people()
        await held
        await lights(1)
      } catch (err) { showError(err); said.current = false; ending.current = false; failed.current = true; if (again) end(); else { light('name'); go(-1, 'people') } }
      finally { clearTimeout(patience); setSlow(false) }
    })()
  }, [on, s.at])
  const skip = async () => {
    if (ending.current) return
    if (sceneToOpen('last', now.current.details.ownerEmail, again) === 'email') { if (s.at === 'email') stage.current?.querySelector('form')?.requestSubmit(); else go(1, 'email'); return }
    ending.current = true
    try {
      if (page.dataset.far != null) { tryLook(DARK) }
      hurry()
      await load(false)
      await frame()
      await lights(0.5)
    } catch (err) { ending.current = false; showError(err) }
  }

  // ---- Keys ----

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    sound.start()
    // The app underneath does not hear its own keys while it is still dark.
    if ((e.metaKey || e.ctrlKey) && ['k', 'j', 'b'].includes(e.key.toLowerCase())) { e.preventDefault(); e.stopPropagation(); return }
    if (document.querySelector('[role=dialog][data-state=open]:not([data-film-layer]), [role=alertdialog], [data-radix-popper-content-wrapper]')) return
    if (['Shift', 'Meta', 'Control', 'Alt', 'Tab'].includes(e.key)) return
    if (!on) {
      // Whoever starts typing while the curtain is closed finds the letters in the box.
      if (!again && now.current.s.at === START.at && e.key.length === 1 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); setDetails(old => ({ ...old, ownerName: old.ownerName + e.key })) }
      if (e.key === 'Enter') e.preventDefault()
      setPace(0.18)
      return hurry()
    }
    if (e.key === 'Escape') { e.preventDefault(); if (again) return hurry(); return back() }
    if (e.key !== 'Enter') return
    hurry()
    // On a scene without a box or a choice nothing has the cursor, and Enter still goes on.
    if (document.activeElement === document.body || document.activeElement?.tagName === 'H1') stage.current?.querySelector('form')?.requestSubmit()
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e), press = (e: PointerEvent) => { sound.start(); if (!stage.current?.contains(e.target as Node)) hurry() }
    window.addEventListener('keydown', key, true)
    window.addEventListener('pointerdown', press, true)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', press, true); sound.end() }
  }, [sound])

  const logo = document.querySelector<HTMLElement>('[data-film=mark]'), mark = logo?.offsetParent ? place(logo) : null, side = document.querySelector<HTMLElement>('[data-slot=sidebar-gap]')?.offsetWidth ?? 0, bar = document.querySelector<HTMLElement>('[data-slot=sidebar-inset] > div > header')?.offsetHeight ?? 56
  const word = !account.businessName && VIEW_ORDER.indexOf(view) > VIEW_ORDER.indexOf('business'), shelf = on && !again && ['goals', 'host', 'connect', 'all', 'about', 'people', 'last'].includes(view) ? needed(s) : []
  return (
    <FilmContext value={{ s, set: patch => setS(old => ({ ...old, ...patch })), details, change: patch => setDetails(old => ({ ...old, ...patch })), save: () => save().catch(showError), setup, room, point: point.current!, layer: () => flying.current!, go, calm, opened }}>
      <div ref={layer} data-film-layer role="dialog" aria-modal={!over} aria-label={again ? 'The opening' : 'Set up Homou'} className={cn('fixed inset-0 z-45 overflow-clip text-foreground select-none', over ? 'pointer-events-none' : 'dark')}>
        <div data-part="room" aria-hidden className="absolute inset-0 overflow-clip">
          {mark && <span data-part="mark" className="absolute text-sidebar-foreground" style={{ left: mark.x, top: mark.y }}><Mark bare ofWord={word} /></span>}
          {side > 0 && <div data-part="edge" className="absolute inset-y-0 w-px origin-top bg-white/8" style={{ left: side - 1 }} />}
          <Light part="wash" size={[720, 450]} color={[128, 170, 255]} strength={fall(0.17, 1.7)} className="absolute -inset-[12%] size-[124%] opacity-0" />
          <div data-part="top" className="absolute inset-x-0 top-0 h-1/2 bg-black"><Seam className="bottom-0" /></div><div data-part="bottom" className="absolute inset-x-0 bottom-0 h-1/2 bg-black"><Seam className="top-0" /></div>
          <Light part="glow" size={[720, 260]} color={[86, 148, 255]} strength={fall(0.24)} className="absolute inset-x-0 top-1/2 -mt-65 h-130 w-full opacity-0" />
          <div data-part="beam" className={cn('absolute inset-x-0 top-1/2 h-px opacity-0', LINE)} />
          <div data-part="rule" className="absolute inset-x-0 h-px origin-right bg-white/9 opacity-0" style={{ top: bar - 1, '--beside': 1 - side / room.w } as React.CSSProperties} />
        </div>
        {on && !over && (
          <div ref={stage} data-stage className={cn('absolute right-0 bottom-0 select-text', view !== 'last' && 'overflow-x-clip overflow-y-auto')} style={{ top: view === 'look' ? 64 : room.top, left: room.phone ? 0 : side, paddingLeft: room.x - (room.phone ? 0 : side), paddingRight: room.phone ? room.x : 48 }}>
            {View ? <View key={s.at} /> : <Last key="last" who={details.businessName.trim()} room={room} slow={slow} point={point.current!} people={!again && s.sample} />}
          </div>
        )}
        {on && !over && <div data-part="floor" aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-background from-50% to-transparent" style={{ left: room.phone ? 0 : side }} />}
        {shelf.length > 0 && !over && <div data-row aria-hidden className={cn('absolute bottom-3 flex gap-2.5 transition-opacity duration-500 max-md:gap-1.5', shelf.length > 5 && 'max-md:gap-1 max-md:[&>*]:size-8')} style={{ left: room.phone ? 56 : room.x }}>{shelf.map(key => { const has = choicesOf(key).find(c => setup.connected[c]); return <Waiting key={key} brand={has || choicesOf(key).length === 1 ? CONNECTION_BRAND[has ?? choicesOf(key)[0]] : undefined} name={key} here={s.at === `connect:${key}`} on={!!has} /> })}</div>}
        {!over && <div className="top-row absolute inset-x-0 top-0 h-(--top-h)" />}
        <div ref={flying} />
        <Robot layer={() => flying.current!} />
        <div ref={dot} data-point aria-hidden><div><div data-breathe="yes"><Light part="halo" size={[240, 240]} color={[86, 148, 255]} strength={fall(0.42)} /><span data-dot /><span data-bar /></div></div></div>
        {!over && (
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between p-3 md:justify-end md:gap-1 motion-safe:animate-in motion-safe:duration-1000 motion-safe:fade-in-0">
            <Button variant="ghost" size="icon" className="text-foreground/50 md:order-last" aria-label={loud ? 'Turn the sound off' : 'Turn the sound on'} aria-pressed={!loud} title={loud ? 'Sound off' : 'Sound on'} onClick={() => setLoud(!loud)}>{loud ? <Volume2 /> : <VolumeX />}</Button>
            {s.at !== 'last' && (
              <div className="flex items-center gap-1 [&>button]:text-[13px] [&>button]:font-normal [&>button]:text-foreground/50">
                {on && s.at !== START.at && <Button variant="ghost" size="sm" className="motion-safe:animate-in motion-safe:duration-700 motion-safe:fade-in-0" aria-label="Back" onClick={back}><ChevronLeft className="sm:-ml-1" /><span className="max-sm:hidden">Back</span></Button>}
                <Button variant="ghost" size="sm" onClick={() => void skip()}><span>Skip<span className="max-sm:hidden"> setup</span></span></Button>
              </div>
            )}
          </div>
        )}
      </div>
    </FilmContext>
  )
}
const VIEW_ORDER = ['name', 'email', 'business', 'website', 'look', 'pipeline', 'goals', 'host', 'all', 'connect', 'about', 'people', 'last']

function Light({ part, size: [width, height], color, strength, className }: { part: string; size: [number, number]; color: number[]; strength: (far: number) => number; className?: string }) {
  const box = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => paintLight(box.current!, color, strength), [])
  return <canvas ref={box} data-part={part} width={width} height={height} className={className} />
}
const LINE = 'bg-[linear-gradient(90deg,transparent,rgb(110_166_255/.6)_22%,#eaf2ff_50%,rgb(110_166_255/.6)_78%,transparent)]'
/** The edge of the curtain, with the light behind it. */
const Seam = ({ className }: { className: string }) => <span data-seam className={cn('absolute inset-x-0 h-px opacity-0', LINE, className)} />

/** What is still to be connected waits at the bottom, and what is there already has its light. */
function Waiting({ brand, name, here, on }: { brand?: (typeof CONNECTION_BRAND)[keyof typeof CONNECTION_BRAND]; name: string; here: boolean; on: boolean }) {
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => { run(box.current!, [{ transform: 'translateY(12px) scale(.8)', opacity: 0 }, { transform: 'none' }], 700) }, [])
  return <span ref={box} data-shelf={name} className={cn('grid size-9 place-items-center rounded-lg border bg-card transition-opacity duration-500', here ? 'opacity-0' : on ? 'opacity-100' : 'opacity-45')}>{brand ? <BrandLogo brand={brand} className="size-1/2" /> : <Sparkles className="size-1/2 text-brand" />}</span>
}

/** The name in the menu. Without one of their own it is the letters after the logo, which is the H. */
const nameOf = () => document.querySelector<HTMLElement>('[data-film=name] [data-letters]') ?? document.querySelector<HTMLElement>('[data-film=name]')
/** One sentence, and the light is its full stop. */
function Last({ who, room, slow, point, people }: { who: string; room: Room; slow: boolean; point: Point; people: boolean }) {
  const end = useRef<HTMLSpanElement>(null), box = useRef<HTMLDivElement>(null), row = useRef<HTMLDivElement>(null), sentence = who || 'Homou', rest = ['is', 'open']
  const size = Math.max(room.phone ? 26 : 34, Math.min(room.big, (room.width * (room.phone ? 1.7 : 1)) / ((sentence.length + 9) * 0.56)))
  useLayoutEffect(() => {
    const el = box.current!, r = end.current!.getBoundingClientRect()
    const said = el.querySelector<HTMLElement>('[data-said]')!, name = nameOf(), from = name && lit.has('name') && spot(name), at = place(said)
    // The five places move along from the question.
    const was = empty.at
    if (row.current && was) { const to = place(row.current); run(row.current, [{ transform: `translate(${was.x - to.x}px, ${was.y - to.y}px)` }, { transform: 'none' }], 1000) }
    // The name steps out of the menu onto the stage, once the question is gone.
    if (from) { const k = parseFloat(getComputedStyle(name).fontSize) / size; dim('name'); run(said, [{ transform: `translate(${from.x - at.x}px, ${from.y + from.height / 2 - at.y - at.height * k / 2}px) scale(${k})`, opacity: 0.28 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }], 1200, { delay: 120 }) }
    else run(said, [{ opacity: 0, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0)' }], 900)
    el.querySelectorAll('[data-word]').forEach((w, i) => run(w, [{ opacity: 0, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0)' }], 700, { delay: 520 + i * 140 }))
    void point.to(r.x + size * 0.1, r.bottom - size * 0.245, { ms: 1250, size: size * 0.17, arc: true, easing: GLIDE })
  }, [point, room, size])
  return (
    <div ref={box} style={{ paddingTop: Math.max(24, room.h * 0.36 - room.top) }}>
      <h1 role="status" aria-label={`${sentence} is open.`} className="font-semibold tracking-tight text-balance" style={{ fontSize: size, lineHeight: 1.2 }}>{!who && <span data-word className="inline-block">H</span>}<span data-said className="inline-block max-w-full origin-top-left wrap-anywhere">{who || 'omou'}</span>{rest.map(w => <span key={w} data-word className="inline-block whitespace-pre">{` ${w}`}</span>)}<span ref={end} className="inline-block" /></h1>
      <p className={cn('mt-3 text-[15px] text-muted-foreground transition-opacity duration-500', slow ? 'opacity-100' : 'opacity-0')}>Setting things up</p>
      {people && <div ref={row} aria-hidden className="mt-9"><Circles full /></div>}
    </div>
  )
}
