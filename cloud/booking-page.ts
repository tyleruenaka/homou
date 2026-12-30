import { CALL, MEET, whereOf, type BookingDoc, type BookingField, type PublicCalendar } from '../shared/booking.ts'
import { inkOn, type ConsentTexts } from '../shared/widget.ts'
import { escape, ICON, SCHEME, type Theme } from './store.ts'
import type { Links } from './widget-page.ts'

/** An appointment as the person who booked it sees it. `waiting`: the owner still has to say yes. `again`: where to book another one. */
export type BookedView = { token: string; startAt: number; endAt: number; waiting: boolean; state: 'on' | 'cancelled' | 'over'; place: string; canMove: boolean; canCancel: boolean; url: string; again: string | null; /** The name of the teammate, when guests may choose. */ with?: string }
/** Open start times that are known up to `until`. */
export type Times = { slots: number[]; from: number; until: number }
export type PageData = {
  /** `preview`: inside the CRM's settings. Everything works, but nothing is sent. */
  mode: 'book' | 'manage' | 'preview'
  api: string
  business: string
  name: string
  description: string
  minutes: number
  place: PublicCalendar['place']
  placeText: string
  fields: BookingField[]
  thanks: string
  redirectUrl: string
  autoConfirm: boolean
  confirms: BookingDoc['confirms']
  timezone: string
  times: Times | null
  /** The teammates a guest may choose from. Left out when it is not theirs to choose. */
  people?: { id: string; name: string }[]
  ticket?: string
  guest?: { name: string; email: string }
  /** The part of a personal link that says who it is for. */
  c?: string
  booking?: BookedView
  /** The two boxes for texts. `phone`: the question they belong to. `seal` proves that the words next to them came from us. */
  consent?: { phone: string; legal: string; texts: ConsentTexts; links: Links; seal: string }
  embed?: Theme
  color?: string
  /** Where a preview starts. */
  show?: 'pick' | 'form' | 'done'
}

export const peopleToChoose = (cal: PublicCalendar): PageData['people'] => (cal.team?.guestPicks && cal.team.people.length > 1 ? cal.team.people.map(({ id, name = '' }) => ({ id, name })) : undefined)

const CSS = `
:root{color-scheme:light;--bg:#f6f6f7;--card:#fff;--line:#e4e4e7;--text:#18181b;--soft:#63636e;--ink:#18181b;--on-ink:#fff;--tint:#f1f1f4;--tint2:#e4e4e9;--ring:#3b82f6;--blue:#1d4ed8;--red:#c81e1e;--red-tint:#fef2f2;--green:#15803d;--green-tint:#ecfdf3}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0b0b0c;--card:#161618;--line:#2c2c31;--text:#f4f4f5;--soft:#a5a5b0;--ink:#f4f4f5;--on-ink:#18181b;--tint:#232327;--tint2:#313137;--ring:#60a5fa;--blue:#93c5fd;--red:#fca5a5;--red-tint:#3b1518;--green:#86efac;--green-tint:#12301d}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100dvh;padding:clamp(24px,9vh,96px) 20px 40px;background:var(--bg);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ul,table{margin:0;padding:0}ul{list-style:none}
h1{font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.015em;text-wrap:balance;overflow-wrap:anywhere}
h2{font-size:17px;line-height:1.35;font-weight:600;letter-spacing:-.005em}h2:focus{outline:0}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer}
a{color:var(--blue);text-underline-offset:3px}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.card{width:100%;max-width:980px;margin:0 auto;display:grid;grid-template-columns:270px minmax(0,1fr);background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden}
.about{padding:28px 24px;border-right:1px solid var(--line);display:flex;flex-direction:column;gap:16px}
.from{color:var(--soft);font-weight:500;margin-bottom:4px;overflow-wrap:anywhere}
.facts{display:flex;flex-direction:column;gap:10px;color:var(--soft)}
.facts li{display:flex;gap:10px;align-items:flex-start;min-width:0;overflow-wrap:anywhere}.facts li>svg{margin-top:2px}.facts li>*:last-child{min-width:0;flex:1}
.facts strong{font-weight:500;color:var(--text)}
.words{color:var(--soft);white-space:pre-line;overflow-wrap:anywhere;font-size:14px}h2+.words{margin-top:4px;font-size:15px}
.zone{position:relative;display:block}
.zone select{appearance:none;width:calc(100% + 8px);margin:-3px -8px;padding:3px 26px 3px 8px;border:0;border-radius:8px;background:transparent;color:var(--soft);text-overflow:ellipsis;cursor:pointer}
.zone select option,.zone select optgroup{background:var(--card);color:var(--text)}
.zone svg{position:absolute;right:0;top:4px;width:16px;height:16px;pointer-events:none}
#step{min-height:474px;min-width:0}
.pick{display:grid;grid-template-columns:minmax(0,1fr) 216px;min-height:474px}
.cal{padding:24px 24px 20px;min-width:0}
.head{display:flex;align-items:center;gap:4px;margin-bottom:14px}.head h2{flex:1;padding-left:4px}
.icon{display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:9px;background:transparent}.icon:disabled{opacity:.3;cursor:default}
.grid{width:100%;border-collapse:separate;border-spacing:3px;table-layout:fixed}
.grid th{font-weight:500;font-size:13px;color:var(--soft);padding:0 0 8px}
.grid td{padding:0;text-align:center}
.day{position:relative;display:grid;place-items:center;width:100%;height:46px;border:0;border-radius:10px;background:var(--tint);font-weight:500;font-variant-numeric:tabular-nums;transition:background-color .12s}

.day[aria-disabled=true]{background:transparent;color:var(--soft);opacity:.55;font-weight:400;cursor:default}
.day[aria-pressed=true]{background:var(--ink);color:var(--on-ink)}
.day.now::after{content:"";position:absolute;bottom:6px;width:4px;height:4px;border-radius:9px;background:currentColor}
.day.wait{color:var(--soft);opacity:1;animation:wait 1.2s ease-in-out infinite;background:var(--tint)}
@keyframes wait{50%{opacity:.45}}
.none{margin-top:14px;padding:12px 14px;border-radius:10px;background:var(--tint);color:var(--soft);display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;justify-content:space-between}
.times{position:relative;border-left:1px solid var(--line);min-width:0}
.list{position:absolute;inset:0;overflow-y:auto;padding:24px 20px;overscroll-behavior:contain}
.list h2{margin-bottom:14px;height:36px;display:flex;align-items:center}
.list ul{display:grid;gap:8px}
.time{width:100%;min-height:42px;padding:8px;border:1px solid var(--line);border-radius:10px;background:var(--card);font-weight:500;font-variant-numeric:tabular-nums;transition:border-color .12s,background-color .12s}

.side{padding:24px 28px 28px;display:flex;flex-direction:column;gap:18px;max-width:560px}
.back{align-self:flex-start;display:inline-flex;align-items:center;gap:6px;margin:-6px 0 -6px -8px;padding:6px 10px 6px 6px;border:0;border-radius:8px;background:transparent;color:var(--soft)}
.lead{color:var(--soft)}.whole{display:inline-block}
.fields{display:flex;flex-direction:column;gap:16px}
.field label,.field .label{display:block;font-weight:500;margin-bottom:6px;overflow-wrap:anywhere}.field .opt{color:var(--soft);font-weight:400}
.field input:not([type=checkbox]),.field select,.field textarea{display:block;width:100%;min-height:44px;padding:9px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card);font-size:16px}
.field textarea{min-height:92px;resize:vertical}
.field select{appearance:none;padding-right:38px;background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%238a8a94' stroke-width='2' stroke-linecap='round' stroke-linejoin='round' viewBox='0 0 24 24'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 12px center;text-overflow:ellipsis}
.field input:focus,.field select:focus,.field textarea:focus{outline:2px solid var(--ring);outline-offset:-1px;border-color:transparent}
.field [aria-invalid=true]:not([type=checkbox],:focus){border-color:var(--red)}
.check{display:flex!important;gap:10px;align-items:flex-start;margin:0!important;font-weight:400!important}.check input{width:18px;height:18px;margin:2px 0 0;accent-color:var(--ink);flex:none}
.bad{margin-top:6px;color:var(--red);font-size:14px}
.boxes{display:flex;flex-direction:column;gap:12px;min-width:0;margin:0;padding:0;border:0}.boxes legend{margin-bottom:8px;padding:0;font-weight:500}.boxes .opt{color:var(--soft);font-weight:400}.boxes label{display:flex;gap:10px;align-items:flex-start;color:var(--soft);font-size:13px;line-height:1.45;cursor:pointer}.boxes span{min-width:0;overflow-wrap:anywhere}.boxes input{width:18px;height:18px;margin:1px 0 0;accent-color:var(--ink);flex:none}
footer{max-width:980px;margin:16px auto 0;color:var(--soft);font-size:13px;text-align:center;overflow-wrap:anywhere}footer a{color:inherit}
.alert{padding:11px 14px;border-radius:10px;background:var(--red-tint);color:var(--red)}.cal .alert,.cal .moving{margin-bottom:16px}.alert .btn{display:flex;margin-top:10px}
.moving{padding:9px 9px 9px 14px;border-radius:10px;background:var(--tint);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:9px 18px;border:1px solid transparent;border-radius:10px;font-weight:500;text-decoration:none;background:transparent}
.btn svg{width:17px;height:17px}
.main{background:var(--ink);color:var(--on-ink)}
.line{border-color:var(--line);background:var(--card);color:var(--text)}
.plain{color:var(--soft)}.plain:first-child{margin-left:-18px}
.stop{background:var(--red);color:var(--card)}
.small{min-height:34px;padding:4px 12px;border-radius:8px;font-size:14px}
.btn:disabled{opacity:.55;cursor:default}
.mark{display:grid;place-items:center;width:44px;height:44px;border-radius:99px;background:var(--green-tint);color:var(--green)}.mark svg{width:22px;height:22px;stroke-width:2.25}.mark.off{background:var(--tint);color:var(--soft)}
.what{display:flex;flex-direction:column;gap:12px;padding:16px 0;border-block:1px solid var(--line)}
.what div{display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px}.what dt{color:var(--soft)}.what dd{margin:0;overflow-wrap:anywhere}.what s{color:var(--soft)}
.trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
@media (hover:hover){.zone select:hover{background:var(--tint);color:var(--text)}.icon:hover:not(:disabled){background:var(--tint)}.day:not([aria-pressed=true],[aria-disabled=true]):hover{background:var(--tint2)}.time:hover{border-color:var(--ink);background:var(--tint)}.back:hover{background:var(--tint);color:var(--text)}.main:hover{opacity:.88}.line:hover{background:var(--tint)}.plain:hover{background:var(--tint);color:var(--text)}.stop:hover{opacity:.9}}
@media (max-width:900px){.card{grid-template-columns:minmax(0,1fr);max-width:640px}.about{border-right:0;border-bottom:1px solid var(--line);padding:24px}.facts{gap:8px}#step,.pick{min-height:0}.pick{min-height:440px}}
@media (max-width:640px){body{padding:0;background:var(--card)}.card{border:0;border-radius:0;max-width:none!important;overflow:visible}.about{padding:28px 20px 20px}.pick{display:block;min-height:0}.cal{padding:18px 14px 8px}.head h2{padding-left:6px}
.times{border-left:0;scroll-margin-top:12px}.list{position:static;overflow:visible;padding:12px 20px 40px}.list ul{grid-template-columns:repeat(3,minmax(0,1fr))}.time{min-height:46px}.side{padding:20px 20px 48px;max-width:none}.day{height:44px}.btn.main,.btn.stop{flex:1 1 100%}.btn.line:not(.small),.btn.plain{flex:1 1 auto}.plain:first-child{margin-left:0}.gone,.later .words,.later .facts{display:none}.later .side .words{display:block}.later .about{padding-bottom:16px}footer{margin:0;padding:0 20px 32px}}
@media (max-width:340px){.list ul{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
.embed body{min-height:0;padding:0;background:transparent}.embed .card{border:1px solid var(--line);border-radius:16px;overflow:hidden}.embed .card:has(+footer){border-radius:16px 16px 0 0}.embed footer{margin:0 auto;padding:12px 20px;background:var(--card);border:1px solid var(--line);border-top:0;border-radius:0 0 16px 16px}
@media (max-width:900px){.embed footer{max-width:640px}}
`
const DARK = '(prefers-color-scheme:dark)', WHEN_DARK = { light: 'not all', dark: 'all', auto: DARK }

/** Runs in the visitor's browser. It is turned into text, so it can only use what is inside it. */
function client() {
  const D = JSON.parse(document.getElementById('data')!.textContent!) as PageData
  const step = document.getElementById('step')!, say = document.getElementById('say')!, zoneBox = document.getElementById('zone') as HTMLSelectElement
  const DAY = 86_400_000, NEVER = Number.MAX_SAFE_INTEGER
  type Kid = Node | string | null | undefined | false
  function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) if (typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v))
    el.append(...kids.filter(kid => !!kid) as (Node | string)[])
    return el
  }
  const PATHS: Record<string, string> = { left: 'm15 18-6-6 6-6', right: 'm9 18 6-6-6-6', check: 'M20 6 9 17l-5-5', x: 'M18 6 6 18M6 6l12 12', clock: 'M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0' }
  function icon(name: string) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', PATHS[name]); svg.append(path)
    return svg
  }

  // ---- Dates in the visitor's own timezone and way of writing times ----
  const lang = /^en\b/i.test(navigator.language) ? navigator.language : 'en-US'
  const hourCycle = /^h1/.test(new Intl.DateTimeFormat(navigator.language, { hour: 'numeric' }).resolvedOptions().hourCycle ?? 'h12') ? 'h12' as const : 'h23' as const
  let zone = Intl.DateTimeFormat().resolvedOptions().timeZone || D.timezone
  const formats = new Map<string, Intl.DateTimeFormat>()
  function format(ms: number, options: Intl.DateTimeFormatOptions, timeZone = zone, locale = lang) {
    const key = locale + timeZone + JSON.stringify(options)
    let f = formats.get(key)
    if (!f) formats.set(key, f = new Intl.DateTimeFormat(locale, { timeZone, ...options }))
    return f.format(ms)
  }
  const time = (ms: number, more: Intl.DateTimeFormatOptions = {}) => format(ms, { hour: 'numeric', minute: '2-digit', hourCycle, ...more })
  const dayOf = (ms: number) => format(ms, { year: 'numeric', month: '2-digit', day: '2-digit' }, zone, 'en-CA')
  const longDay = (ms: number) => format(ms, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const shortDay = (ms: number) => format(ms, { weekday: 'short', month: 'short', day: 'numeric' })
  const zoneWords = (ms: number) => { try { return new Intl.DateTimeFormat(lang, { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(ms).find(p => p.type === 'timeZoneName')!.value } catch { return zone } }
  // A day on the calendar, "2027-01-05", counted without any timezone.
  const utc = (day: string) => Date.parse(`${day}T00:00:00Z`), plus = (day: string, n: number) => new Date(utc(day) + n * DAY).toISOString().slice(0, 10)
  const monthOf = (day: string) => day.slice(0, 7), nextMonth = (month: string, n: number) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7) }
  const firstWeekday = (() => { try { const l = new Intl.Locale(navigator.language) as any; return ((l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 7) % 7 } catch { return 0 } })()

  // ---- State ----
  const uuid = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16))
  let booking = D.booking ?? null, ticket = D.ticket, id = uuid()
  let known = new Set(D.times?.slots), until = D.times?.until ?? Date.now(), loading: Promise<void> | null = null, broken = false
  let byDay = new Map<string, number[]>(), day = '', month = '', chosen = 0, note = '', who = ''
  const typed: Record<string, string | boolean> = { name: D.guest?.name ?? '', email: D.guest?.email ?? '' }

  const send = async (path: string, body?: unknown) => {
    const res = await fetch(D.api + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const answer = await res.json().catch(() => null)
    return { ok: res.ok && !!answer, ...(answer ?? { error: 'Something went wrong. Try again in a minute.' }) }
  }
  function learn(t: { slots: number[]; until: number }, fresh = false) {
    known = new Set(fresh ? t.slots : [...known, ...t.slots])
    until = fresh ? t.until : Math.max(until, t.until)
    sort()
  }
  function sort() {
    byDay = new Map()
    for (const s of [...known].sort((a, b) => a - b)) { const key = dayOf(s), list = byDay.get(key); if (list) list.push(s); else byDay.set(key, [s]) }
  }
  /** Gets open times up to a moment, if they are not here yet. After it failed, only when the visitor asks for it. */
  function ensure(to: number) {
    if (until >= to || until === NEVER || broken || D.mode === 'preview') return
    if (loading) return void loading.then(() => ensure(to))
    const asked = who
    loading = send(`/times?from=${until}&to=${Math.max(to, until + DAY)}${who && `&with=${who}`}`).then(t => { if (asked !== who) return; if (t.slots) { learn(t); ticket = t.ticket ?? ticket } else { broken = true; note = t.error } }, () => { broken = true; note = 'No connection. Check your internet and try again.' })
      .then(() => { loading = null; if (picking) draw() })
  }

  // ---- Who it is with ----
  const withBox = document.getElementById('with') as HTMLSelectElement | null
  withBox?.addEventListener('change', () => {
    who = withBox.value
    if (D.mode === 'preview') return
    known = new Set(); until = Date.now(); chosen = 0; sort(); pick()
  })

  const tell = (what: { height: number; show?: number } | { go: string } | { booked: true }) => parent.postMessage({ homou: what }, '*')
  const height = () => Math.ceil(document.body.getBoundingClientRect().height)
  if (D.embed) new ResizeObserver(() => tell({ height: height() })).observe(document.body)
  const lookAt = (el: HTMLElement) => tell({ height: height(), show: el.getBoundingClientRect().top + scrollY })

  // ---- Choosing a day and a time ----
  /** `browsed`: they went to another month themselves. Until then it opens where the first time is. */
  let picking = false, moving = false, browsed = false
  /** The first day with room. Someone who moves an appointment starts at the day it is on now. */
  const first = (): string | undefined => { const days = [...byDay.keys()], from = moving && booking ? dayOf(booking.startAt) : ''; return days.find(d => d >= from) ?? days[0] }
  function pick(message = '') {
    const later = document.body.className
    picking = true; browsed = broken = false; note = message
    document.body.className = ''
    if (!byDay.has(day)) day = (day && [...byDay.keys()].find(d => d >= day)) || first() || ''
    month = monthOf(day || dayOf(Date.now()))
    step.replaceChildren(h('div', { class: 'pick' }, h('div', { class: 'cal', id: 'cal' }), h('div', { class: 'times', id: 'times' })))
    draw()
    if (D.embed && later) lookAt(step)
  }
  const show = (m: string) => { month = m; browsed = true; broken = false; note = ''; draw() }
  function draw(focusDay?: string) {
    // The times next to a month are always of a day in it.
    if (browsed) { if (monthOf(day) !== month) day = [...byDay.keys()].find(d => monthOf(d) === month) ?? '' } else if (!day && first()) { day = first()!; month = monthOf(day) }
    const cal = document.getElementById('cal')!, focused = cal.contains(document.activeElement) ? document.activeElement as HTMLElement : null
    // Times that arrive meanwhile must not take the keyboard away from the day it is on.
    focusDay ??= focused?.dataset.day && monthOf(focused.dataset.day) === month ? focused.dataset.day : undefined
    const times = document.getElementById('times')!, today = dayOf(Date.now()), start = `${month}-01`, end = `${nextMonth(month, 1)}-01`
    ensure(utc(`${nextMonth(month, 2)}-01`) + DAY)
    const later = [...byDay.keys()].find(d => d >= end), open = [...byDay.keys()].some(d => monthOf(d) === month), all = until >= utc(end) + DAY
    const focusable = focusDay ?? (monthOf(day) === month ? day : [...byDay.keys()].find(d => monthOf(d) === month) ?? (monthOf(today) === month ? today : start))
    const cell = (d: string) => {
      const n = byDay.get(d)?.length ?? 0, wait = !n && d >= today && utc(d) + DAY > until && !broken
      return h('button', {
        type: 'button', class: `day${d === today ? ' now' : ''}${wait ? ' wait' : ''}`, 'data-day': d, tabindex: d === focusable ? 0 : -1, 'aria-disabled': n ? null : 'true', 'aria-pressed': d === day ? 'true' : 'false',
        'aria-label': `${format(utc(d), { weekday: 'long', month: 'long', day: 'numeric' }, 'UTC')}, ${n ? `${n} open ${n === 1 ? 'time' : 'times'}` : 'nothing open'}`,
        onclick: () => { if (n) choose(d) },
      }, String(Number(d.slice(8))))
    }
    const rows: HTMLElement[] = []
    const before = (new Date(utc(start)).getUTCDay() - firstWeekday + 7) % 7
    for (let d = plus(start, -before); d < end; d = plus(d, 7)) rows.push(h('tr', { class: plus(d, 6) < today ? 'gone' : null }, ...Array.from({ length: 7 }, (_, i) => plus(d, i)).map(x => h('td', {}, monthOf(x) === month && cell(x)))))
    cal.replaceChildren(...[
      moving && booking && h('div', { class: 'moving' }, h('span', {}, `Now ${shortDay(booking.startAt)}, ${time(booking.startAt)}`), h('button', { type: 'button', class: 'btn line small', onclick: () => done() }, 'Keep it')),
      note && h('div', { class: 'alert', role: 'alert' }, note, broken && h('button', { type: 'button', class: 'btn line small', onclick: () => { broken = false; note = ''; draw() } }, 'Try again')),
      h('div', { class: 'head' }, h('h2', { id: 'month', 'aria-live': 'polite', tabindex: -1 }, format(utc(start), { month: 'long', year: 'numeric' }, 'UTC')),
        h('button', { type: 'button', class: 'icon', id: 'prev', 'aria-label': 'Earlier month', disabled: month <= monthOf(today), onclick: () => show(nextMonth(month, -1)) }, icon('left')),
        h('button', { type: 'button', class: 'icon', id: 'next', 'aria-label': 'Later month', disabled: !later && until === NEVER, onclick: () => show(nextMonth(month, 1)) }, icon('right'))),
      h('table', { class: 'grid', 'aria-labelledby': 'month', onkeydown: keys }, h('thead', {}, h('tr', {}, ...Array.from({ length: 7 }, (_, i) => { const at = Date.UTC(2027, 7, 1 + firstWeekday + i); return h('th', { scope: 'col', abbr: format(at, { weekday: 'long' }, 'UTC') }, format(at, { weekday: 'short' }, 'UTC')) }))), h('tbody', {}, ...rows)),
      !open && all && h('p', { class: 'none', role: 'status' }, !known.size && until === NEVER ? 'Nothing is open right now. Check back later.' : 'Nothing open this month.',
        later && h('button', { type: 'button', class: 'btn line small', onclick: () => { choose(later) } }, `Go to ${format(utc(later), { month: 'short', day: 'numeric' }, 'UTC')}`)),
    ].filter(x => !!x) as Node[])
    if (focusDay) (cal.querySelector(`[data-day="${focusDay}"]`) as HTMLElement | null)?.focus()
    else if (focused) { const el = document.getElementById(focused.id) as HTMLButtonElement | null; (el && !el.disabled ? el : document.getElementById('month'))?.focus() }

    const list = byDay.get(day) ?? [], labels = list.map(s => time(s))
    times.replaceChildren(h('div', { class: 'list' }, ...(list.length ? [
      h('h2', { id: 'day' }, shortDay(list[0])),
      // When the clocks go back, one hour comes twice.
      h('ul', { 'aria-labelledby': 'day' }, ...list.map((s, i) => h('li', {}, h('button', { type: 'button', class: 'time', onclick: () => take(s) }, labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i]) ? time(s, { timeZoneName: 'short' }) : labels[i])))),
    ] : [])))
  }
  function choose(d: string) {
    day = d; month = monthOf(d); note = ''
    draw(d)
    const n = byDay.get(d)!.length
    say.textContent = `${n} open ${n === 1 ? 'time' : 'times'} on ${format(utc(d), { weekday: 'long', month: 'long', day: 'numeric' }, 'UTC')}`
    if (!matchMedia('(max-width:640px)').matches) return
    const times = document.getElementById('times')!
    if (D.embed) lookAt(times)
    else times.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth', block: 'nearest' })
  }
  function keys(e: KeyboardEvent) {
    const from = (e.target as HTMLElement).dataset.day
    if (!from || e.metaKey || e.ctrlKey || e.altKey) return
    const inWeek = (new Date(utc(from)).getUTCDay() - firstWeekday + 7) % 7, last = (m: string) => plus(`${nextMonth(m, 1)}-01`, -1)
    const same = (m: string) => { const d = `${m}-${from.slice(8)}`; return d > last(m) ? last(m) : d }
    const to = { ArrowLeft: plus(from, -1), ArrowRight: plus(from, 1), ArrowUp: plus(from, -7), ArrowDown: plus(from, 7), Home: plus(from, -inWeek), End: plus(from, 6 - inWeek), PageUp: same(nextMonth(month, -1)), PageDown: same(nextMonth(month, 1)) }[e.key]
    if (!to) return
    e.preventDefault()
    // Nothing can be booked in the weeks before this one.
    const today = dayOf(Date.now()), week = plus(today, -((new Date(utc(today)).getUTCDay() - firstWeekday + 7) % 7))
    if (to < week || (monthOf(to) > month && (document.getElementById('next') as HTMLButtonElement).disabled)) return
    month = monthOf(to); browsed = true; draw(to)
  }

  // ---- The rest of the way ----
  const range = (from: number, to: number) => `${time(from)} to ${time(to)}`
  const isLink = (s: string) => /^https?:\/\//i.test(s)
  /** A link to join is only for one that is on, and not while it is being moved or cancelled. */
  function where(place: string, open: boolean) {
    if (!isLink(place)) return place
    const meet = /^https:\/\/meet\.google\.com\//i.test(place)
    return open ? h('a', { href: place, target: '_blank', rel: 'noreferrer' }, meet ? 'Join Google Meet' : place) : meet ? 'Google Meet' : ''
  }
  function facts(at: { startAt: number; endAt: number; place: string; with?: string }, was?: { startAt: number }, open = false) {
    const place = where(at.place, open), row = (name: string, ...what: Kid[]) => h('div', {}, h('dt', {}, name), h('dd', {}, ...what))
    return h('dl', { class: 'what' }, row('What', D.business ? `${D.name} with ${D.business}` : D.name),
      row('When', was ? h('s', {}, `${shortDay(was.startAt)}, ${time(was.startAt)}`) : null, was ? h('br') : null, longDay(at.startAt), h('br'), `${range(at.startAt, at.endAt)}, ${zoneWords(at.startAt)}`), at.with ? row('With', at.with) : null, place ? row('Where', place) : null)
  }
  /** One step after choosing. `again` draws it afresh when the timezone changes. */
  let redraw = () => {}
  function screen(title: string, again: () => void, make: (heading: HTMLElement) => Kid[]) {
    picking = false; redraw = again
    document.body.className = 'later'
    const heading = h('h2', { tabindex: -1 }, title)
    step.replaceChildren(h('div', { class: 'side' }, ...make(heading)))
    heading.focus({ preventScroll: true })
    if (D.embed) lookAt(step)
    else if (step.getBoundingClientRect().top < 0 || innerWidth <= 640) scrollTo({ top: step.offsetTop - 8 })
  }
  const back = (go: () => void) => h('button', { type: 'button', class: 'back', onclick: go }, icon('left'), 'Back')
  const wrong = h('p', { class: 'alert', role: 'alert' })
  const fail = (text: string) => { wrong.textContent = text; if (!wrong.isConnected) step.querySelector('.row')!.before(wrong) }
  /** Runs something once, with its button switched off meanwhile. */
  async function busy(button: HTMLButtonElement, job: () => Promise<void>) {
    if (button.disabled) return
    const words = button.textContent
    button.disabled = true; button.textContent = 'One moment'; wrong.remove()
    try { await job() } catch { fail('No connection. Check your internet and try again.') }
    button.disabled = false; button.textContent = words
  }
  function take(at: number) { chosen = at; if (moving) sure(); else form() }

  const TYPES: Record<string, { type: string; autocomplete?: string; inputmode?: string }> = { name: { type: 'text', autocomplete: 'name' }, email: { type: 'email', autocomplete: 'email', inputmode: 'email' }, phone: { type: 'tel', autocomplete: 'tel', inputmode: 'tel' }, text: { type: 'text' } }
  function field(f: Pick<BookingField, 'id' | 'label' | 'required' | 'options'> & { type: string }) {
    const key = `f-${f.id}`, keep = (e: Event) => { const el = e.target as HTMLInputElement; typed[f.id] = el.type === 'checkbox' ? el.checked : el.value; if (el.getAttribute('aria-invalid')) mark(f.id) }
    const common = { id: key, name: key, 'aria-describedby': `${key}-bad`, required: f.required, oninput: keep, onchange: keep }, value = String(typed[f.id] ?? '')
    const bad = h('p', { class: 'bad', id: `${key}-bad`, hidden: true })
    const words = () => [f.label, f.required ? null : h('span', { class: 'opt' }, ' (optional)')]
    if (f.type === 'checkbox') return h('div', { class: 'field' }, h('label', { class: 'check' }, h('input', { ...common, type: 'checkbox', checked: !!typed[f.id] }), h('span', {}, f.label)), bad)
    let box: HTMLElement
    if (f.type === 'longtext') { box = h('textarea', { ...common, rows: 3, maxlength: 2000 }); (box as HTMLTextAreaElement).value = value }
    else if (f.type === 'select') { box = h('select', common, h('option', { value: '' }, 'Pick one'), ...(f.options ?? []).map(o => h('option', { value: o }, o))); (box as HTMLSelectElement).value = value }
    else box = h('input', { ...common, ...(TYPES[f.type] ?? TYPES.text), maxlength: f.id === 'email' ? 254 : 300, value })
    return h('div', { class: 'field' }, h('label', { for: key }, ...words()), box, bad)
  }
  function mark(name: string, text = '') {
    const box = document.getElementById(`f-${name}`), bad = document.getElementById(`f-${name}-bad`)
    if (!box || !bad) return false
    if (text) box.setAttribute('aria-invalid', 'true'); else box.removeAttribute('aria-invalid')
    bad.textContent = text; bad.hidden = !text
    return true
  }
  const C = D.consent, ticks = { info: false, marketing: false }
  /** One box and its sentence. The names in square brackets are links. */
  function box(kind: 'info' | 'marketing') {
    const link = (part: string) => (part === '[Privacy policy]' ? C!.links.privacy : part === '[Terms]' ? C!.links.terms : '')
    return h('label', {}, h('input', { type: 'checkbox', name: kind, checked: ticks[kind], 'aria-describedby': `f-${C!.phone}-bad`, onchange: (e: Event) => { ticks[kind] = (e.target as HTMLInputElement).checked; if (!ticks.info && !ticks.marketing) mark(C!.phone) } }),
      h('span', {}, ...C!.texts[kind].split(/(\[Privacy policy\]|\[Terms\])/).map(part => (link(part) ? h('a', { href: link(part), target: '_blank', rel: 'noopener' }, part.slice(1, -1)) : part))))
  }
  const REPLY = { google: 'Google Calendar sends an invitation to your email.', email: 'A confirmation comes to your email.' }
  function form() {
    const questions = [{ id: 'name', label: 'Your name', type: 'name', required: true }, { id: 'email', label: 'Your email', type: 'email', required: true }, ...D.fields]
    const button = h('button', { type: 'submit', class: 'btn main' }, D.autoConfirm ? 'Book it' : 'Ask for this time')
    const trap = h('input', { type: 'text', name: 'extra', tabindex: -1, autocomplete: 'off' })
    const complain = (errors: Record<string, string>) => { for (const q of questions) mark(q.id, errors[q.id]); (step.querySelector('[aria-invalid=true]') as HTMLElement | null)?.focus() }
    const submit = async (again = 0): Promise<void> => {
      const r = await send('', { id, startAt: chosen, timezone: zone, name: typed.name, email: typed.email, answers: Object.fromEntries(D.fields.map(f => [f.id, typed[f.id]])), c: D.c, ticket, with: who || undefined, extra: trap.value, ...(C && { ...ticks, said: JSON.stringify([C.texts, C.links]), seal: C.seal }) })
      if (r.ok) {
        booking = r.booking as BookedView
        withBox?.closest('li')?.remove()
        if (!D.embed) history.replaceState(null, '', `/m/${booking.token}`)
        D.api = `/m/${booking.token}`; until = Date.now(); known = new Set()
        done('booked')
        if (D.embed) tell({ booked: true })
        if (/^https?:\/\//i.test(D.redirectUrl)) { if (D.embed) tell({ go: D.redirectUrl }); else location.href = D.redirectUrl }
      } else if (r.code === 'stale' && again < 3) { ticket = r.ticket; await new Promise(go => setTimeout(go, 2100)); return submit(again + 1) }
      else if (r.code === 'taken') { learn(r, true); id = uuid(); pick(r.error) }
      else if (r.errors) complain(r.errors)
      else fail(r.error)
    }
    screen(D.autoConfirm ? 'Your details' : 'Ask for this time', form, heading => [back(() => pick()), h('div', {}, heading, h('p', { class: 'lead' }, `${longDay(chosen)}, `, h('span', { class: 'whole' }, range(chosen, chosen + D.minutes * 60_000)))),
      h('form', { class: 'fields', novalidate: true, onsubmit: (e: Event) => {
        e.preventDefault()
        const errors: Record<string, string> = {}
        for (const q of questions) if (q.required && !(typeof typed[q.id] === 'string' ? (typed[q.id] as string).trim() : typed[q.id])) errors[q.id] = q.type === 'checkbox' ? 'Tick this to go on' : q.type === 'select' ? 'Pick one' : q.id === 'name' ? 'Fill in your name' : q.id === 'email' ? 'Fill in your email' : 'Fill this in'
        if (!errors.email && !/^\S+@\S+\.\S{2,}$/.test(String(typed.email).trim())) errors.email = 'This does not look like an email address'
        if (C && (ticks.info || ticks.marketing) && !String(typed[C.phone] ?? '').trim()) errors[C.phone] = 'Add your phone number to get texts'
        complain(errors)
        if (Object.keys(errors).length) return
        if (D.mode === 'preview') { booking = sample(); return done('booked') }
        void busy(button, submit)
      } }, ...questions.map(field), C && h('fieldset', { class: 'boxes' }, h('legend', {}, 'Text messages', h('span', { class: 'opt' }, ' (optional)')), box('info'), box('marketing')), h('div', { class: 'trap', 'aria-hidden': 'true' }, h('label', {}, 'Leave this empty', trap)),
        D.confirms && D.autoConfirm ? h('p', { class: 'lead' }, REPLY[D.confirms]) : !D.autoConfirm ? h('p', { class: 'lead' }, `It is on once we say yes.${D.confirms ? ' You hear from us by email.' : ''}`) : null, h('div', { class: 'row' }, button))])
    if (!typed.name) document.getElementById('f-name')!.focus({ preventScroll: true })
  }
  const sample = (): BookedView => ({ token: '', startAt: chosen || Date.now() + DAY, endAt: (chosen || Date.now() + DAY) + D.minutes * 60_000, waiting: !D.autoConfirm, state: 'on', place: D.place === 'google_meet' ? 'Google Meet' : D.place === 'phone' ? 'Phone call' : D.placeText, canMove: false, canCancel: false, url: '', again: null })

  function calendars(b: BookedView) {
    const at = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, ''), title = D.business ? `${D.name} with ${D.business}` : D.name
    const link = `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${at(b.startAt)}/${at(b.endAt)}`, details: b.url && `Your appointment: ${b.url}`, location: b.place })}`
    return h('div', { class: 'row' }, h('a', { class: 'btn line', href: link, target: '_blank', rel: 'noreferrer' }, 'Add to Google Calendar'), h('a', { class: 'btn line', href: b.token ? `/m/${b.token}/appointment.ics` : '#' }, 'Apple or Outlook'))
  }
  /** The appointment as it stands. `just` is what happened a moment ago. */
  function done(just?: 'booked' | 'moved') {
    const b = booking!, off = b.state !== 'on'
    moving = false; day = ''
    const title = b.state === 'cancelled' ? 'This appointment is cancelled' : b.state === 'over' ? 'This one is over' : b.waiting ? (just === 'booked' ? 'Your request is in' : 'Waiting for a yes') : just === 'booked' ? 'You are booked' : just === 'moved' ? 'Moved to the new time' : 'Your appointment'
    const lead = off ? '' : b.waiting ? (D.confirms ? 'This time is held for you. You hear from us by email once it is on.' : 'This time is held for you. This page shows when it is on.') : just === 'booked' ? (D.thanks || (D.confirms ? REPLY[D.confirms] : 'Save the time in your own calendar, so you do not forget it.')) : ''
    screen(title, () => done(just), heading => [h('span', { class: `mark${off ? ' off' : ''}` }, icon(b.state === 'cancelled' ? 'x' : b.state === 'over' || b.waiting ? 'clock' : 'check')), h('div', {}, heading, lead && h('p', { class: 'words' }, lead)),
      D.mode === 'preview' ? h('p', { class: 'lead' }, 'This is a preview, so nothing was booked.') : null, facts(b, undefined, !off),
      !off && !b.waiting ? calendars(b) : null,
      b.canMove || b.canCancel ? h('div', { class: 'row' }, b.canMove && h('button', { type: 'button', class: 'btn plain', onclick: () => { moving = true; if (!known.size && until < NEVER) until = Date.now(); chosen = 0; pick() } }, 'Move it'), b.canCancel && h('button', { type: 'button', class: 'btn plain', onclick: cancel }, 'Cancel it')) : null,
      off && b.again ? h('div', { class: 'row' }, h('a', { class: 'btn main', href: D.embed ? `${b.again}?embed=${D.embed}${D.color ? `&color=${D.color.slice(1)}` : ''}` : b.again }, 'Book a new time')) : null])
    document.title = `${title}: ${D.name}`
  }
  function sure() {
    const b = booking!, button: HTMLButtonElement = h('button', { type: 'button', class: 'btn main', onclick: () => busy(button, async () => {
      const r = await send('', { action: 'move', startAt: chosen, timezone: zone })
      if (r.ok) { booking = r.booking; known = new Set(); until = Date.now(); done('moved') } else if (r.code === 'taken') { learn(r, true); pick(r.error) } else fail(r.error)
    }) }, 'Move it')
    screen('Move to this time?', sure, heading => [back(() => pick()), heading, facts({ startAt: chosen, endAt: chosen + b.endAt - b.startAt, place: b.place }, b), h('div', { class: 'row' }, button)])
  }
  function cancel() {
    const why = h('textarea', { id: 'why', rows: 3, maxlength: 500 })
    const button: HTMLButtonElement = h('button', { type: 'button', class: 'btn stop', onclick: () => busy(button, async () => {
      const r = await send('', { action: 'cancel', reason: why.value })
      if (r.ok) { booking = r.booking; known = new Set(); done() } else fail(r.error)
    }) }, 'Cancel appointment')
    screen('Cancel this appointment?', cancel, heading => [back(() => done()), heading, facts(booking!), h('div', { class: 'field' }, h('label', { for: 'why' }, 'Want to say why?', h('span', { class: 'opt' }, ' (optional)')), why), h('div', { class: 'row' }, button, h('button', { type: 'button', class: 'btn plain', onclick: () => done() }, 'Keep it'))])
  }

  // ---- Timezone ----
  // Browsers still list some cities under a name they no longer have.
  const NOW: Record<string, string> = { Calcutta: 'Kolkata', Saigon: 'Ho Chi Minh City', Kiev: 'Kyiv', Katmandu: 'Kathmandu', Rangoon: 'Yangon', Godthab: 'Nuuk', Faeroe: 'Faroe Islands' }
  const city = (z: string) => { const name = z.split('/').slice(1).join(', ').replace(/_/g, ' ') || z; return NOW[name] ?? name }
  const offset = (z: string) => { try { return format(Date.now(), { timeZoneName: 'shortOffset', hour: 'numeric' }, z, 'en-US').split(' ').at(-1)! } catch { return '' } }
  const option = (z: string) => h('option', { value: z, selected: z === zone }, `${city(z)} (${offset(z)})`)
  zoneBox.replaceChildren(option(zone))
  let full = false
  /** Four hundred timezones take a moment, so they wait until someone wants another one. */
  const fill = () => {
    if (full) return
    full = true
    const groups = new Map<string, HTMLElement>(), all: string[] = (Intl as any).supportedValuesOf?.('timeZone') ?? []
    for (const z of [...new Set([zone, D.timezone, ...all])].filter(z => z.includes('/')).sort()) {
      const region = z.split('/')[0]
      if (!groups.has(region)) groups.set(region, h('optgroup', { label: region }))
      groups.get(region)!.append(option(z))
    }
    zoneBox.replaceChildren(...(zone.includes('/') ? [] : [option(zone)]), ...groups.values())
    zoneBox.value = zone
  }
  for (const e of ['pointerdown', 'focus', 'keydown']) zoneBox.addEventListener(e, fill)
  zoneBox.addEventListener('change', () => {
    const at = byDay.get(day)?.[0]
    zone = zoneBox.value
    sort()
    if (at) day = dayOf(at)
    if (picking) { month = monthOf(day || dayOf(Date.now())); draw(); say.textContent = `Times are in ${zoneWords(Date.now())} now` } else redraw()
  })

  sort()
  if (D.mode === 'manage' || (D.mode === 'preview' && D.show === 'done')) { booking ??= sample(); done(D.show === 'done' ? 'booked' : undefined) }
  else if (D.mode === 'preview' && D.show === 'form') { chosen = [...known][0] ?? Date.now() + DAY; day = dayOf(chosen); form() }
  else pick()
  if (D.mode !== 'manage') (document.activeElement as HTMLElement | null)?.blur()
}

const icon = (paths: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`
const CLOCK = icon('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'), PERSON = icon('<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'), GLOBE = icon('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20"/>'), DOWN = icon('<path d="m6 9 6 6 6-6"/>')
const PLACES = {
  google_meet: icon('<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2"/>'),
  phone: icon('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2"/>'),
  custom: icon('<path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>'),
}
const lengthWords = (min: number) => (min < 60 ? `${min} minutes` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : min === 60 ? '1 hour' : `${min / 60} hours`)

/** The whole page in one file: nothing else is loaded, so it is there at once. */
const light = (color: string) => [0.2126, 0.7152, 0.0722].reduce((sum, part, i) => sum + part * (parseInt(color.slice(1 + i * 2, 3 + i * 2), 16) / 255) ** 2.2, 0.05)
const canBeSeen = (color: string, on: Theme = 'auto') => [...(on === 'dark' ? [] : ['#ffffff']), ...(on === 'light' ? [] : ['#161618'])].every(card => { const [low, high] = [light(color), light(card)].sort((a, b) => a - b); return high / low > 1.5 })
export function bookingHtml(d: PageData, nonce: string): string {
  const title = d.business ? `${d.name} with ${d.business}` : d.name
  // One that is booked can be somewhere else than its type says.
  const { kind, text } = d.booking ? { kind: whereOf(d.booking.place), text: d.booking.place } : { kind: d.place, text: d.placeText }
  const shown = kind === 'google_meet' ? MEET : kind === 'phone' ? CALL : /^https?:\/\//i.test(text) ? 'Online' : text
  return `<!doctype html><html lang="en"${d.embed ? ' class="embed"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<meta name="robots" content="noindex"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(`${lengthWords(d.minutes)}${shown ? `, ${shown}` : ''}. Pick a time that suits you.`)}">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#161618" media="(prefers-color-scheme:dark)">
${ICON}<style nonce="${nonce}">${CSS.replace(DARK, WHEN_DARK[d.embed ?? 'auto'])}${d.color && canBeSeen(d.color, d.embed) ? `:root{--ink:${d.color};--on-ink:${inkOn(d.color)}}` : ''}</style></head>
<body><main class="card"><section class="about"><div>${d.business ? `<p class="from">${escape(d.business)}</p>` : ''}<h1>${escape(d.name)}</h1></div>
<ul class="facts"><li>${CLOCK}<span>${lengthWords(d.minutes)}</span></li>${shown && kind !== 'none' ? `<li>${PLACES[kind]}<span>${escape(shown)}</span></li>` : ''}${d.people && d.mode !== 'manage' ? `<li>${PERSON}<label class="zone"><span class="sr">Who it is with</span><select id="with"><option value="">Whoever is free</option>${d.people.map(p => `<option value="${escape(p.id)}">${escape(p.name)}</option>`).join('')}</select>${DOWN}</label></li>` : ''}<li>${GLOBE}<label class="zone"><span class="sr">Your timezone</span><select id="zone"></select>${DOWN}</label></li></ul>
${d.description ? `<p class="words">${escape(d.description)}</p>` : ''}</section>
<section id="step" aria-label="Book a time"><noscript><p class="side">Turn on JavaScript in your browser to see the open times.</p></noscript></section></main>${d.consent ? `<footer>${escape(d.consent.legal)} · <a href="${escape(d.consent.links.privacy)}" target="_blank" rel="noopener">Privacy policy</a> · <a href="${escape(d.consent.links.terms)}" target="_blank" rel="noopener">Terms</a></footer>` : ''}
<p id="say" class="sr" role="status"></p><script type="application/json" id="data">${JSON.stringify(d).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ' ')}</script><script nonce="${nonce}">(${client.toString()})()</script></body></html>`
}

function frameIn(address: string, scheme: string) {
  const frame = document.createElement('iframe')
  frame.src = address; frame.title = 'Book a time'; frame.loading = 'lazy'
  frame.setAttribute('scrolling', 'no')
  frame.style.cssText = `display:block;width:100%;height:560px;border:0;color-scheme:${scheme}`
  document.currentScript!.after(frame)
  addEventListener('message', e => {
    const what = e.source === frame.contentWindow && e.data?.homou
    if (!what) return
    if (what.height > 0) frame.style.height = `${what.height}px`
    if (/^https?:\/\//i.test(what.go)) location.href = what.go
    if (typeof what.show !== 'number') return
    const at = frame.getBoundingClientRect().top + what.show
    if (at >= 0 && at < innerHeight / 2) return
    frame.style.scrollMarginTop = `${12 - what.show}px`
    frame.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' })
  })
}
export const embedScript = (page: string, theme: Theme) => `(${frameIn.toString()})(${JSON.stringify(`${page}?embed=${theme}`)},${JSON.stringify(SCHEME[theme])})`
