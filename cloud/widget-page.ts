import { inkOn, type FieldRule, type WidgetDoc } from '../shared/widget.ts'
import { escape, ICON } from './store.ts'

export type Links = { privacy: string; terms: string }
type Look = Pick<WidgetDoc, 'business' | 'color' | 'ink' | 'side' | 'theme' | 'greeting' | 'intro' | 'thanks' | 'texts'> & { phone: FieldRule; email: FieldRule; picture: string | null; links: Links }
/** Everything the form needs. `seal` proves that the words next to the boxes came from us. */
export type FormData = Look & {
  /** `chat` on a website, `page` is /join. */
  mode: 'chat' | 'page'
  /** Inside the CRM's settings. Everything works, but nothing is sent. */
  preview?: boolean
  /** The address of the public page. */
  api: string
  seal: string
  id?: string
  ticket?: string
  /** How a preview starts, and whether it looks like it does on a phone. */
  show?: 'closed' | 'open' | 'done'
  phoneSize?: boolean
}

const LIGHT = '--bg:#fff;--text:#18181b;--soft:#5c5c66;--line:#d4d4da;--edge:rgb(0 0 0/.08);--tint:#f4f4f6;--red:#c01b1b;--ok:#15803d;--ok-tint:#e9f9ef;--link:#1d4ed8;color-scheme:light'
const DARK = '--bg:#1a1a1d;--text:#f4f4f5;--soft:#adadb8;--line:#46464f;--edge:rgb(255 255 255/.14);--tint:#28282d;--red:#fca5a5;--ok:#86efac;--ok-tint:#12301d;--link:#93c5fd;color-scheme:dark'
const THEMES = `.auto,.light{${LIGHT}}.dark{${DARK}}@media (prefers-color-scheme:dark){.auto{${DARK}}}`
const FORM = `
*,*::before,*::after{box-sizing:border-box}
h1,h2,h3,p{margin:0;padding:0}
button,input,textarea{font:inherit;color:inherit;margin:0;letter-spacing:inherit}
button{cursor:pointer;-webkit-tap-highlight-color:transparent}
a{color:var(--link);text-underline-offset:2px}
:focus-visible{outline:2px solid var(--link);outline-offset:2px}
svg{display:block;width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
[hidden]{display:none!important}
form{display:flex;flex-direction:column;gap:14px;margin:0}
.field label{display:block;margin-bottom:5px;font-weight:500}
.opt{color:var(--soft);font-weight:400}
.field input:not([type=checkbox]),.field textarea{display:block;width:100%;min-height:42px;padding:8px 11px;border:1px solid var(--line);border-radius:9px;background:var(--bg);color:var(--text);font-size:16px;line-height:1.4;box-shadow:none}
.field textarea{min-height:84px;resize:vertical}
.field input:not([type=checkbox]):focus,.field textarea:focus{outline:2px solid var(--link);outline-offset:-1px;border-color:transparent}
.field [aria-invalid=true]:not([type=checkbox],:focus){border-color:var(--red)}
.bad{margin-top:5px;color:var(--red);font-size:13px}
.boxes{display:flex;flex-direction:column;gap:12px;border:0;margin:0;padding:0;min-width:0}
.boxes legend{padding:0;margin-bottom:8px;font-weight:500}
.boxes label{display:flex;gap:9px;align-items:flex-start;color:var(--soft);font-size:13px;line-height:1.45;cursor:pointer}
.boxes input{appearance:auto;width:17px;height:17px;margin:1px 0 0;flex:none;accent-color:var(--c)}
.send{display:block;width:100%;min-height:44px;padding:10px 18px;border:0;border-radius:10px;background:var(--c);color:var(--ink);font-weight:600;box-shadow:0 0 0 1px var(--edge)}
.send:disabled{opacity:.6;cursor:default}
.alert{margin-bottom:10px;padding:10px 12px;border:1px solid var(--red);border-radius:9px;color:var(--red);font-size:14px}.alert a{color:inherit}
.trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.done{display:flex;flex-direction:column;align-items:flex-start;gap:12px;overflow-wrap:anywhere}.done:focus{outline:0}.done h3{font-size:17px;line-height:1.35;font-weight:600;text-wrap:balance}.done p{color:var(--soft)}
.mark{display:grid;place-items:center;width:42px;height:42px;border-radius:99px;background:var(--ok-tint);color:var(--ok)}
.again{padding:7px 13px;border:1px solid var(--line);border-radius:9px;background:transparent;font-weight:500}
.face{display:grid;place-items:center;overflow:hidden;border-radius:99px;flex:none;background:color-mix(in srgb,currentColor 16%,transparent)}.face img{display:block;width:100%;height:100%;object-fit:cover}
@media (hover:hover){.send:hover:not(:disabled){filter:brightness(1.08)}.again:hover{background:var(--tint)}}
`
/** Inside a shadow root, so the website's own styles stay outside and ours stay inside. */
const CHAT = `
:host{all:initial!important}
@media print{.wrap{display:none!important}}
.wrap{position:fixed;z-index:2147483000;bottom:max(20px,env(safe-area-inset-bottom));width:0;height:0;color:var(--text);font:400 15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;text-align:left;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
.right{right:max(20px,env(safe-area-inset-right))}.left{left:max(20px,env(safe-area-inset-left))}
.open{position:absolute;bottom:0;display:grid;place-items:center;width:58px;height:58px;padding:0;border:0;border-radius:99px;background:var(--c);color:var(--ink);box-shadow:0 0 0 1px var(--edge),0 6px 20px rgb(0 0 0/.22);transition:transform .15s}
.right .open,.right .panel,.right .tease{right:0}.left .open,.left .panel,.left .tease{left:0}
.open svg{width:26px;height:26px}
.tease{position:absolute;bottom:72px;display:flex;align-items:flex-start;gap:2px;width:max-content;max-width:min(280px,calc(100vw - 40px));padding:4px;border-radius:14px;background:var(--bg);box-shadow:0 0 0 1px var(--edge),0 6px 24px rgb(0 0 0/.16);animation:up .2s ease-out}
.tease button{border:0;background:transparent;border-radius:10px;text-align:left}
.tease .say{display:flex;align-items:center;gap:10px;min-width:0;padding:8px 4px 8px 10px;overflow-wrap:anywhere;line-height:1.4}.tease .face{width:30px;height:30px;background:var(--tint)}
.tease .x{padding:7px;color:var(--soft)}.tease .x svg{width:15px;height:15px}
.panel{position:absolute;bottom:72px;display:flex;flex-direction:column;width:min(376px,calc(100vw - 40px));max-height:min(700px,calc(100vh - 112px));max-height:min(700px,calc(100dvh - 112px));border-radius:16px;overflow:hidden;background:var(--bg);box-shadow:0 0 0 1px var(--edge),0 12px 44px rgb(0 0 0/.24);transition:opacity .16s,transform .16s,visibility 0s}
.panel:not(.on){visibility:hidden;opacity:0;transform:translateY(10px);transition:opacity .12s,transform .12s,visibility 0s .12s}
.head{display:flex;align-items:flex-start;gap:12px;padding:18px 10px 18px 20px;background:var(--c);color:var(--ink)}
.head .face{width:42px;height:42px}
.head div{flex:1;min-width:0}.head h2{font-size:17px;line-height:1.3;font-weight:600;overflow-wrap:anywhere;text-wrap:balance}.head p{margin-top:3px;font-size:14px;line-height:1.4;opacity:.92;overflow-wrap:anywhere}
.head .x{display:grid;place-items:center;width:34px;height:34px;margin:-6px 0;padding:0;border:0;border-radius:9px;background:transparent}
.open:focus-visible,.head .x:focus-visible{outline:2px solid var(--bg);outline-offset:-4px;box-shadow:0 0 0 3px var(--text)}
.body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:18px 20px 0}.body .done{padding-bottom:20px}
.foot{position:sticky;bottom:0;margin:4px -20px 0;padding:12px 20px 16px;border-top:1px solid var(--edge);background:var(--bg)}
.wrap:not(.phone) .head .x{display:none}
.phone.wrap.busy{inset:0;width:auto;height:auto}
.phone .panel{position:fixed;inset:0;width:auto;max-height:none;border-radius:0}
.phone .head{padding-top:max(16px,env(safe-area-inset-top))}.phone .foot{padding-bottom:max(16px,env(safe-area-inset-bottom))}
.phone .panel.on~.open{display:none}
@keyframes up{from{opacity:0;transform:translateY(8px)}}
@media (hover:hover){.open:hover{transform:scale(1.05)}.tease button:hover{background:var(--tint)}.head .x:hover{background:color-mix(in srgb,currentColor 16%,transparent)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`
const PAGE = `
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100dvh;padding:clamp(24px,8vh,80px) 20px 40px;background:var(--tint);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main,footer{width:100%;max-width:480px;margin:0 auto}
main{padding:28px;border:1px solid var(--edge);border-radius:16px;background:var(--bg)}
.from{display:flex;align-items:center;gap:10px;margin-bottom:18px;font-weight:500;overflow-wrap:anywhere}.from .face{width:36px;height:36px;background:var(--tint)}
h1{font-size:22px;line-height:1.25;font-weight:600;letter-spacing:-.01em;text-wrap:balance;overflow-wrap:anywhere}
.lead{margin:6px 0 20px;color:var(--soft);overflow-wrap:anywhere}
footer{padding:20px 4px 0;color:var(--soft);font-size:13px;text-align:center;overflow-wrap:anywhere}footer span{display:inline-block}footer p+p{margin-top:4px}footer a{color:inherit}
@media (max-width:560px){body{padding:0;background:var(--bg)}main{max-width:none;padding:28px 20px 12px;border:0;border-radius:0}footer{padding:20px 20px 40px}}
`

type H = (tag: string, props?: Record<string, unknown>, ...kids: unknown[]) => any
/** The one form, made of whatever `h` makes: elements in a browser, html at Cloudflare. It is turned into text, so it can only use what is inside it. */
export function formOf(h: H, D: FormData) {
  const field = (id: string, label: string, rule: string, props: Record<string, unknown>, tag = 'input') => h('div', { class: 'field' },
    h('label', { for: `c-${id}` }, label, rule === 'optional' && h('span', { class: 'opt' }, ' (optional)')),
    h(tag, { id: `c-${id}`, name: id, dir: 'auto', 'aria-describedby': `c-${id}-bad`, ...props }), h('p', { class: 'bad', id: `c-${id}-bad`, hidden: true }))
  const link = (part: string) => (part === '[Privacy policy]' ? D.links.privacy : part === '[Terms]' ? D.links.terms : '')
  const box = (id: string, text: string) => h('label', {}, h('input', { type: 'checkbox', name: id, value: 'yes' }), h('span', {}, ...text.split(/(\[Privacy policy\]|\[Terms\])/).map(part => (link(part) ? h('a', { href: link(part), target: '_blank', rel: 'noopener' }, part.slice(1, -1)) : part))))
  const hidden = (name: string, value: string) => h('input', { type: 'hidden', name, value })
  return h('form', { method: 'post', action: `${D.api}/join`, id: 'chat-form' },
    field('name', 'Name', 'required', { type: 'text', autocomplete: 'name', maxlength: 120, required: true }),
    D.phone !== 'off' && field('phone', 'Phone', D.phone, { type: 'tel', autocomplete: 'tel', inputmode: 'tel', maxlength: 40, required: D.phone === 'required' }),
    D.email !== 'off' && field('email', 'Email', D.email, { type: 'email', autocomplete: 'email', inputmode: 'email', maxlength: 254, required: D.email === 'required' }),
    field('message', 'Message', 'required', { rows: 3, maxlength: 3000 }, 'textarea'),
    D.phone !== 'off' && h('fieldset', { class: 'boxes', 'aria-describedby': 'c-boxes-bad' }, h('legend', {}, 'Text messages ', h('span', { class: 'opt' }, '(optional)')), box('info', D.texts.info), box('marketing', D.texts.marketing), h('p', { class: 'bad', id: 'c-boxes-bad', hidden: true })),
    h('div', { class: 'trap', 'aria-hidden': 'true' }, h('label', {}, 'Leave this empty', h('input', { type: 'text', name: 'extra', tabindex: -1, autocomplete: 'off' }))),
    hidden('id', D.id ?? ''), hidden('ticket', D.ticket ?? ''), hidden('seal', D.seal), hidden('said', JSON.stringify([D.texts, D.links])),
    h('div', { class: 'foot' }, h('button', { type: 'submit', class: 'send' }, 'Send')))
}

/** Runs on somebody's website, or on /join. It is turned into text too. */
export function client(D: FormData, make: typeof formOf, css: string, readable?: typeof inkOn) {
  const own = D.mode === 'page', w = window as unknown as Record<string, unknown>, given = /^#?([\da-f]{6})$/i.exec(document.currentScript?.dataset.color ?? '')?.[1]
  if (!own) { if (w.__crmChat) return; w.__crmChat = true }
  if (given && readable) { D.color = `#${given}`; D.ink = readable(D.color) }
  const h = (tag: string, props: Record<string, unknown> = {}, ...kids: unknown[]): HTMLElement => {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) if (typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener); else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v))
    el.append(...kids.filter(kid => !!kid) as (Node | string)[])
    return el
  }
  const icon = (d: string) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', d); svg.append(path)
    return svg
  }
  const X = 'M18 6 6 18M6 6l12 12', CHECK = 'M20 6 9 17l-5-5', BUBBLE = 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z', DOWN = 'm6 9 6 6 6-6'
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)))

  // ---- The form ----
  /** Checks it, sends it and says thank you. `begin` gets a ticket when the page did not bring one. */
  function wire(form: HTMLFormElement, find: (id: string) => HTMLElement | null) {
    const box = (id: string) => form.elements.namedItem(id) as HTMLInputElement | null, text = (id: string) => box(id)?.value.trim() ?? ''
    const button = form.querySelector('.send') as HTMLButtonElement, wrong = h('p', { class: 'alert', role: 'alert' })
    let going: Promise<void> | null = null, ready = Date.now() + 2_100
    const begin = () => (going ??= box('ticket')!.value || D.preview ? Promise.resolve() : fetch(`${D.api}/w/start`, { credentials: 'omit' }).then(r => r.json()).then(r => { box('ticket')!.value = r.ticket; ready = Date.now() + 2_100 }).catch(() => { going = null }))
    form.noValidate = true
    if (!text('id')) box('id')!.value = uuid()
    const mark = (id: string, said = '') => {
      const el = box(id), bad = find(`c-${id}-bad`)
      if (!bad) return
      bad.textContent = said; bad.hidden = !said
      if (el && id !== 'boxes') { if (said) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid') }
    }
    const NAMES = ['name', 'phone', 'email', 'message', 'boxes']
    const complain = (errors: Record<string, string>) => {
      for (const id of NAMES) mark(id, errors[id])
      const first = NAMES.find(id => errors[id])
      if (first) (first === 'boxes' ? box('phone') : box(first))?.focus()
      return !!first
    }
    const check = () => {
      const errors: Record<string, string> = {}, phone = text('phone'), email = text('email'), ticked = !!(box('info')?.checked || box('marketing')?.checked)
      if (!text('name')) errors.name = 'Fill in your name'
      if (D.phone === 'required' && !phone) errors.phone = 'Fill in your phone number'
      else if (phone && phone.replace(/\D/g, '').length < 7) errors.phone = 'This does not look like a phone number'
      else if (ticked && !phone) errors.phone = 'Add your phone number to get texts'
      if (D.email === 'required' && !email) errors.email = 'Fill in your email'
      else if (email && !/^\S+@\S+\.\S{2,}$/.test(email)) errors.email = 'This does not look like an email address'
      if (!phone && !email && !errors.phone && !errors.email) errors[D.email === 'off' ? 'phone' : 'email'] = D.phone === 'off' || D.email === 'off' ? 'Fill this in, so we can answer' : 'Add an email or a phone number, so we can answer'
      if (!text('message') && !ticked) errors.message = 'Write a message'
      return errors
    }
    const thank = () => {
      const texts = !!(box('info')?.checked || box('marketing')?.checked), wrote = !!text('message'), to = texts ? text('phone') : text('email') || text('phone')
      const done = h('div', { class: 'done', tabindex: -1, role: 'status' }, h('span', { class: 'mark' }, icon(CHECK)), h('h3', {}, wrote ? D.thanks : 'You are signed up for texts.'), h('p', {}, wrote ? to && `We will answer at ${to}.` : 'Reply STOP to any of them when you want them to end.'),
        D.preview && h('p', {}, 'This is a preview, so nothing was sent.'), h('button', { type: 'button', class: 'again', onclick: () => { done.replaceWith(form); box('message')!.focus() } }, 'Write another message'))
      form.replaceWith(done)
      done.focus({ preventScroll: true })
      done.scrollIntoView({ block: 'nearest' })
      for (const id of ['message']) box(id)!.value = ''
      for (const id of ['info', 'marketing']) if (box(id)) box(id)!.checked = false
      box('id')!.value = uuid()
    }
    const send = async (again = 0): Promise<void> => {
      await begin()
      // A machine is told by its speed, so nothing goes out in the first two seconds.
      if (Date.now() < ready) await new Promise(go => setTimeout(go, ready - Date.now()))
      const values = Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, String(v)]))
      const r = await fetch(`${D.api}/${own ? 'join' : 'w'}`, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ ...values, page: location.href, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) })
      const answer = await r.json().catch(() => null)
      if (r.ok && answer?.ok) return thank()
      if (answer?.code === 'stale' && again < 3) { box('ticket')!.value = answer.ticket; await new Promise(go => setTimeout(go, 2100)); return send(again + 1) }
      if (answer?.errors && complain(answer.errors)) return
      throw new Error(answer?.error ?? 'Something went wrong. Try again in a minute.')
    }
    form.addEventListener('input', e => { const { name } = e.target as HTMLInputElement; if (NAMES.includes(name)) mark(name); else if (name === 'info' || name === 'marketing') { mark('boxes'); if (!check().phone) mark('phone'); if (!check().message) mark('message') } })
    form.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit() } })
    form.addEventListener('submit', e => {
      e.preventDefault()
      wrong.remove()
      if (button.disabled || complain(check())) return
      if (D.preview) return thank()
      button.disabled = true; button.textContent = 'Sending'
      send().catch(err => {
        // A website can forbid its pages to talk to other addresses. Our own page has no such rule.
        const blocked = err instanceof TypeError
        wrong.replaceChildren(blocked ? (own ? 'No connection. Check your internet and try again.' : 'This did not go through. Check your internet and try again, or ') : err.message, ...(blocked && !own ? [h('a', { href: `${D.api}/join`, target: '_blank', rel: 'noopener' }, 'write to us here'), '.'] : []))
        button.before(wrong)
      }).finally(() => { button.disabled = false; button.textContent = 'Send' })
    })
    return { begin, thank }
  }

  if (own) { wire(document.getElementById('chat-form') as HTMLFormElement, id => document.getElementById(id)); return }

  // ---- The chat ----
  const start = () => {
    const host = document.createElement('crm-chat'), root = host.attachShadow({ mode: 'open' })
    // Sites with strict rules refuse a style element, but not this.
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); root.adoptedStyleSheets = [sheet] } catch { root.append(h('style', {}, css)) }
    const face = () => {
      if (!D.picture) return null
      const img = h('img', { src: D.picture, alt: '' }) as HTMLImageElement, el = h('span', { class: 'face' }, img)
      img.addEventListener('error', () => el.remove())
      return el
    }
    const form = make(h, D) as HTMLFormElement, title = h('h2', { id: 'title', tabindex: -1 }, D.greeting || D.business)
    const close = h('button', { type: 'button', class: 'x', 'aria-label': 'Close chat', onclick: () => show(false) }, icon(DOWN))
    const panel = h('section', { class: 'panel', role: 'dialog', 'aria-labelledby': 'title', id: 'panel' }, h('header', { class: 'head' }, face(), h('div', {}, title, D.intro && h('p', {}, D.intro)), close), h('div', { class: 'body' }, form))
    const opener = h('button', { type: 'button', class: 'open', 'aria-expanded': 'false', 'aria-controls': 'panel', 'aria-label': `Write to ${D.business || 'us'}`, onclick: () => show(!on) }, icon(BUBBLE))
    const wrap = h('div', { class: `wrap ${D.side} ${D.theme}`, dir: 'ltr', lang: 'en' }, panel, opener)
    wrap.style.setProperty('--c', D.color); wrap.style.setProperty('--ink', D.ink)
    const { begin, thank } = wire(form, id => root.getElementById(id))
    let on = false, tease: HTMLElement | null = null
    const small = matchMedia('(max-width:480px)'), fit = () => { wrap.classList.toggle('phone', D.preview ? !!D.phoneSize : small.matches) }
    small.addEventListener('change', fit); fit()
    const remember = (what?: string) => { try { if (what) sessionStorage.setItem('crm-chat', what); return sessionStorage.getItem('crm-chat') } catch { return null } }
    const quiet = () => { tease?.remove(); tease = null; remember('seen') }
    function show(open: boolean, focus = true) {
      on = open
      quiet()
      panel.classList.toggle('on', open); panel.inert = !open; wrap.classList.toggle('busy', open)
      opener.setAttribute('aria-expanded', String(open)); opener.setAttribute('aria-label', open ? 'Close chat' : `Write to ${D.business || 'us'}`); opener.replaceChildren(icon(open ? X : BUBBLE))
      if (open) void begin()
      if (!focus) return
      if (!open) opener.focus({ preventScroll: true })
      // On a phone the keyboard would cover half of it before anybody has read a word.
      else if (matchMedia('(pointer:coarse)').matches || !form.isConnected) title.focus({ preventScroll: true })
      else (['name', 'phone', 'email', 'message'].map(id => form.elements.namedItem(id) as HTMLInputElement | null).find(el => el && !el.value) ?? title).focus({ preventScroll: true })
    }
    wrap.addEventListener('keydown', e => {
      // Shortcuts of the website must not hear what is typed here.
      e.stopPropagation()
      if (e.key === 'Escape' && on) show(false)
      if (e.key !== 'Tab' || !on || !wrap.classList.contains('phone')) return
      const stops = [...panel.querySelectorAll<HTMLElement>('button,input:not([type=hidden]):not([tabindex="-1"]),textarea,a')], now = root.activeElement
      const next = e.shiftKey ? (now === stops[0] ? stops.at(-1) : null) : now === stops.at(-1) ? stops[0] : null
      if (next) { e.preventDefault(); next.focus() }
    })
    for (const type of ['keyup', 'keypress']) wrap.addEventListener(type, e => e.stopPropagation())
    panel.inert = true
    root.append(wrap)
    // Next to the body, not in it: some sites replace everything inside it on every click.
    document.documentElement.append(host)
    if (D.preview && D.show !== 'closed') { show(true, false); if (D.show === 'done') { (form.elements.namedItem('message') as HTMLInputElement).value = '-'; thank(); (root.activeElement as HTMLElement | null)?.blur() } }
    else if (D.greeting && (D.preview || !remember())) setTimeout(() => {
      if (on || remember() === 'seen' && !D.preview) return
      tease = h('div', { class: 'tease' }, h('button', { type: 'button', class: 'say', onclick: () => show(true) }, face(), h('span', {}, D.greeting)), h('button', { type: 'button', class: 'x', 'aria-label': 'Hide this', onclick: quiet }, icon(X)))
      wrap.insertBefore(tease, opener)
    }, D.preview ? 0 : 2_500)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start()
}

// ---- Turned into files ----

const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ' ')
/** What a website loads. Nothing is loaded after it but the picture. */
export const chatScript = (d: FormData) => `(${client.toString()})(${inScript(d)},${formOf.toString()},${inScript(THEMES + FORM + CHAT)},${inkOn.toString()});`

const VOID = ['input', 'br', 'img']
class Html { text: string; constructor(text: string) { this.text = text } }
const html = (kid: unknown): string => (kid instanceof Html ? kid.text : kid ? escape(String(kid)) : '')
const asHtml: H = (tag, props = {}, ...kids) => new Html(`<${tag}${Object.entries(props).filter(([, v]) => v !== null && v !== undefined && v !== false).map(([k, v]) => ` ${k}${v === true ? '' : `="${escape(String(v))}"`}`).join('')}>${VOID.includes(tag) ? '' : `${kids.map(html).join('')}</${tag}>`}`)

const vars = (d: Look) => `:root{--c:${d.color};--ink:${d.ink}}`
/** The page /join, for people without a website. The form is in the html, so it can be read and sent without any script. */
export function joinHtml(d: FormData, about: { legal: string; email: string; phone: string; address: string }, nonce: string) {
  const title = `Write to ${d.business || 'us'}`, contact = [about.address, about.email, about.phone].filter(Boolean)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><meta property="og:title" content="${escape(title)}"><meta name="description" content="${escape(d.intro)}">${ICON}
<style nonce="${nonce}">${THEMES}${vars(d)}${FORM}${PAGE}</style></head><body class="${d.theme}"><main>${d.business || d.picture ? `<p class="from">${d.picture ? `<span class="face"><img src="${escape(d.picture)}" alt=""></span>` : ''}<span>${escape(d.business)}</span></p>` : ''}<h1>${escape(d.greeting || title)}</h1><p class="lead">${escape(d.intro)}</p>${html(formOf(asHtml, d))}</main>
<footer><p>${[about.legal || d.business, ...contact].filter(Boolean).map(t => `<span>${escape(t)}</span>`).join(' · ')}</p><p><a href="${escape(d.links.privacy)}">Privacy policy</a> · <a href="${escape(d.links.terms)}">Terms</a></p></footer>
<script nonce="${nonce}">(${client.toString()})(${inScript(d)},${formOf.toString()},'')</script></body></html>`
}
/** The chat on a stand-in for a website, for looking at in the CRM. */
export function chatPreviewHtml(d: FormData, nonce: string) {
  const bars = [[60, 22], [100, 10], [90, 10], [75, 10], [100, 120], [90, 10], [100, 10], [40, 10]].map(([w, h]) => `<i class="w${w} h${h}"></i>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview</title><style nonce="${nonce}">${THEMES}
body{margin:0;min-height:100vh;padding:28px 24px;background:var(--bg)}i{display:block;margin-bottom:12px;border-radius:6px;background:var(--tint)}.h10{height:10px}.h22{height:22px;margin-bottom:20px}.h120{height:120px;margin:22px 0}.w40{width:40%}.w60{width:60%}.w75{width:75%}.w90{width:90%}.w100{width:100%}</style></head>
<body class="${d.theme}">${bars}<script nonce="${nonce}">${chatScript(d)}</script></body></html>`
}
