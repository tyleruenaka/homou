import type { SiteSettings } from '../sites.ts'

export type ScriptOptions = { api: string; site: string; stats: boolean; cookies: boolean; ids: { googleAnalytics: string; tagManager: string; metaPixel: string } }
export type FormWord = { form: string; what: string }

export const needsNotice = (s: Pick<SiteSettings, 'cookieNotice' | 'googleAnalytics' | 'tagManager' | 'metaPixel'>) => s.cookieNotice === 'on' || (s.cookieNotice === 'auto' && !!(s.googleAnalytics || s.tagManager || s.metaPixel))

const CSS = `
dialog.homou-box{width:min(36rem,calc(100vw - 1.5rem));max-width:none;max-height:calc(100vh - 1.5rem);max-height:calc(100dvh - 1.5rem);margin:auto;padding:0;border:0;border-radius:min(var(--site-radius,12px),24px);background:var(--site-background,#fff);color:var(--site-foreground,#18181b);box-shadow:0 24px 64px rgb(0 0 0/.3);overflow:auto;overscroll-behavior:contain}
dialog.homou-box::backdrop{background:rgb(0 0 0/.55)}
html:has(dialog.homou-box[open]){overflow:hidden}
.homou-close{position:sticky;top:.5rem;z-index:1;display:grid;place-items:center;width:2.75rem;height:2.75rem;margin:.5rem .5rem -3.25rem auto;padding:0;border:0;border-radius:99px;background:var(--site-background,#fff);color:inherit;cursor:pointer}
.homou-close svg{width:1.25rem;height:1.25rem;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.homou-body{padding:2rem clamp(1.25rem,5vw,2.25rem)}
dialog.homou-box .homou-frame{display:block;width:100%;height:26rem;border:0}
.homou-cookies{position:fixed;z-index:2147483001;inset:auto 1rem 1rem;max-width:27rem;padding:1.125rem 1.25rem;border:1px solid var(--site-border,#d4d4da);border-radius:min(var(--site-radius,12px),20px);background:var(--site-background,#fff);color:var(--site-foreground,#18181b);box-shadow:0 12px 40px rgb(0 0 0/.2);font-size:.9375rem;line-height:1.5}
.homou-cookies p{margin:0 0 .875rem}.homou-cookies a{text-decoration:underline;text-underline-offset:3px}
.homou-cookies div{display:flex;gap:.625rem}
.homou-cookies button{flex:1;min-height:2.75rem;padding:.5rem 1rem;border:1px solid currentColor;border-radius:min(var(--site-radius,10px),99px);background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}
.homou-close:focus-visible,.homou-cookies button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
@media print{.homou-cookies{display:none}}
`

function client(D: ScriptOptions, css: string, wire: ((root: Document | HTMLElement) => void) | null) {
  const w = window as any, d = document
  if (w.__homou) return
  w.__homou = 1
  const quietly = <T,>(job: () => T): T | undefined => { try { return job() } catch { return undefined } }
  const box = (tag: string, props: Record<string, string> = {}, ...kids: (Node | string)[]) => { const el = d.createElement(tag); for (const k in props) el.setAttribute(k, props[k]); el.append(...kids); return el }
  let dressed = false
  const dress = () => {
    if (dressed) return
    dressed = true
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); d.adoptedStyleSheets = [...d.adoptedStyleSheets, sheet] } catch { d.head.append(box('style', {}, css)) }
  }

  type Came = { landing: string; referrer: string; source: string; medium: string; tag: string; term: string; content: string; click: string; pages: number }
  const camefrom = (): Came => {
    const q = new URLSearchParams(location.search), said = (name: string) => (q.get(name) ?? '').slice(0, 100)
    const outside = quietly(() => new URL(d.referrer)), referrer = outside && outside.host && outside.host !== location.host ? outside.host : ''
    const id = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'ttclid', 'fbclid'].find(k => q.get(k))
    const now: Came = { landing: location.pathname, referrer, source: said('utm_source') || said('ref'), medium: said('utm_medium'), tag: said('utm_campaign'), term: said('utm_term'), content: said('utm_content'), click: id ? `${id}=${q.get(id)!.slice(0, 250)}` : '', pages: 1 }
    const old = quietly(() => JSON.parse(sessionStorage.getItem('homou') ?? 'null') as Came | null), told = (c: Came) => [c.referrer, c.source, c.medium, c.tag, c.click].join('\n')
    const came = old && old.pages && (told(now).trim() === '' || told(now) === told(old)) ? { ...old, pages: old.pages + 1 } : now
    quietly(() => sessionStorage.setItem('homou', JSON.stringify(came)))
    return came
  }
  const came = camefrom()

  const counting = D.stats && !navigator.webdriver && d.documentElement.dataset.missing === undefined
  const tell = (more: Record<string, unknown>) => {
    if (!counting) return
    const url = `${D.api}/v`, body = JSON.stringify({ p: location.pathname, ...more })
    quietly(() => { if (!navigator.sendBeacon?.(url, body)) void fetch(url, { method: 'POST', body, keepalive: true }).catch(() => {}) })
  }
  const IDLE = 60_000
  let from = 0, act = 0, seconds = 0, told = 0, did: Record<string, 1> = {}
  const goal = (name: string) => { if (did[name]) return; did[name] = 1; tell({ g: [name] }) }
  const add = (now: number) => { if (from) seconds += Math.max(0, Math.min(now, act + IDLE) - from) / 1000 }
  const alive = () => { const now = Date.now(); if (from && now - act > IDLE) { add(now); from = now } act = now }
  const show = () => { from = act = Date.now() }
  const hide = () => {
    add(Date.now())
    from = 0
    if (seconds < 1 || told > 9) return
    told++
    tell({ s: Math.round(seconds) })
    seconds = 0
  }
  const view = () => { did = {}; seconds = told = 0; tell({ v: true, came, touch: navigator.maxTouchPoints > 1 }); if (d.visibilityState !== 'hidden') show() }

  const forms: Record<string, HTMLDialogElement> = {}
  const openForm = (id: string) => {
    let dialog = forms[id]
    if (!dialog) {
      dress()
      const ready = [...d.querySelectorAll<HTMLTemplateElement>('template[data-form]')].find(t => t.dataset.form === id), body = box('div', ready ? { class: 'homou-body' } : {})
      const close = box('button', { type: 'button', class: 'homou-close', 'aria-label': 'Close' })
      close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
      dialog = forms[id] = box('dialog', { class: 'homou-box', 'aria-label': 'Form' }, close, body) as HTMLDialogElement
      if (ready) body.append(ready.content.cloneNode(true))
      else body.append(box('iframe', { class: 'homou-frame', title: 'Form', src: `${D.api}/f/${encodeURIComponent(id)}?embed=light&homou_page=${encodeURIComponent(location.href.split(/[?#]/)[0])}` }))
      const title = body.querySelector('h1,h2,h3,legend')?.textContent?.trim()
      if (title) dialog.setAttribute('aria-label', title)
      close.addEventListener('click', () => dialog.close())
      dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close() })
      d.body.append(dialog)
      if (ready && wire) quietly(() => wire(body))
    }
    if (!dialog.open) dialog.showModal()
    if (!matchMedia('(pointer:coarse)').matches) dialog.querySelector<HTMLElement>('input:not([type=hidden]):not([tabindex="-1"]),select,textarea')?.focus({ preventScroll: true })
  }
  const openChat = () => {
    const open = () => { const button = d.querySelector('crm-chat')?.shadowRoot?.querySelector<HTMLElement>('.open'); if (button && button.getAttribute('aria-expanded') !== 'true') button.click(); return !!button }
    const instead = () => (d.querySelector('[data-homou="form"],[id*="contact"],footer') ?? d.body).scrollIntoView()
    if (open()) return
    if (!d.querySelector('script[src*="/w.js"]')) return instead()
    let looks = 0
    const again = setInterval(() => { if (open()) clearInterval(again); else if (++looks > 40) { clearInterval(again); instead() } }, 100)
  }
  const go = (hash: string) => {
    if (hash === '#chat') { openChat(); return true }
    if (hash === '#cookies') { ask(); return true }
    const id = /^#form-([\w-]+)$/.exec(hash)?.[1]
    if (!id || d.getElementById(hash.slice(1))) return false
    openForm(id)
    return true
  }

  const TOOLS: [RegExp, (id: string) => void][] = [
    [/^(G|GT|AW|DC)-[\w-]+$/i, id => { load(`https://www.googletagmanager.com/gtag/js?id=${id}`); w.dataLayer = w.dataLayer || []; w.gtag = w.gtag || function () { w.dataLayer.push(arguments) }; w.gtag('js', new Date()); w.gtag('config', id) }],
    [/^GTM-\w+$/i, id => { w.dataLayer = w.dataLayer || []; w.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' }); load(`https://www.googletagmanager.com/gtm.js?id=${id}`) }],
    [/^\d{5,20}$/, id => {
      if (!w.fbq) { const f = w.fbq = w._fbq = function () { if (f.callMethod) f.callMethod.apply(f, arguments); else f.queue.push(arguments) } as any; f.push = f; f.loaded = true; f.version = '2.0'; f.queue = []; load('https://connect.facebook.net/en_US/fbevents.js') }
      w.fbq('init', id)
      w.fbq('track', 'PageView')
    }],
  ]
  const load = (src: string) => { const s = d.createElement('script'); s.async = true; s.src = src; d.head.append(s) }
  const ids = [D.ids.googleAnalytics, D.ids.tagManager, D.ids.metaPixel].map(id => (id ?? '').trim()).filter(Boolean)
  let loaded = false
  const tools = () => { if (loaded || self.origin === 'null') return; loaded = true; for (const id of ids) quietly(() => TOOLS.find(([is]) => is.test(id))?.[1](id)) }
  const choice = (made?: string) => quietly(() => { if (made) localStorage.setItem('homou-cookies', made); return localStorage.getItem('homou-cookies') })
  function ask() {
    if (d.querySelector('.homou-cookies')) return
    dress()
    const policy = d.querySelector<HTMLAnchorElement>('a[href*="privacy"]')?.href
    const pick = (label: string, made: 'yes' | 'no') => { const b = box('button', { type: 'button' }, label); b.addEventListener('click', () => { bar.remove(); choice(made); if (made === 'yes') tools(); else if (loaded) location.reload() }); return b }
    const bar = box('section', { class: 'homou-cookies', 'aria-label': 'Cookies' }, box('p', {}, 'We would like to use cookies to see how people use this website and whether our ads work. ', ...(policy ? [box('a', { href: policy }, 'Privacy policy')] : [])), box('div', {}, pick('No thanks', 'no'), pick('Accept', 'yes')))
    d.body.append(bar)
  }
  const consent = () => {
    if (navigator.doNotTrack === '1' || (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl) return
    if (!D.cookies) return tools()
    const made = choice()
    if (made === 'yes') tools()
    else if (made !== 'no') ask()
  }

  const clicked = (e: MouseEvent) => {
    const first = e.composedPath()[0] as Element, link = (e.target as Element).closest?.<HTMLAnchorElement>('a[href]')
    if ((e.target as Element).localName === 'crm-chat') { if (first.closest?.('.say') || first.closest?.('.open')) goal('chat'); return }
    if (!link) return
    const kind = ({ 'tel:': 'call', 'sms:': 'text', 'mailto:': 'email' } as Record<string, string>)[link.protocol]
    if (kind) goal(kind)
    else if (/\/(b|_homou\/b)\/[^/]+\/?$/.test(link.pathname)) goal('booking')
    if (link.hash && link.host === location.host && link.pathname === location.pathname && !e.metaKey && !e.ctrlKey) {
      if (go(link.hash)) e.preventDefault()
      else quietly(() => { const field = d.getElementById(link.hash.slice(1))?.querySelector<HTMLElement>('form.hf .hf-field:not([hidden]) :is(input,textarea,select)'); if (field) setTimeout(() => field.focus({ preventScroll: true }), 400) })
    }
  }
  const heard = ({ form, what }: FormWord) => { if (form && what === 'sent') goal(`form:${form}`) }

  const start = () => {
    quietly(view)
    d.addEventListener('visibilitychange', () => { if (d.visibilityState === 'hidden') hide(); else show() })
    addEventListener('pagehide', hide)
    addEventListener('pageshow', e => { if (e.persisted) view() })
    for (const type of ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart']) addEventListener(type, alive, { passive: true, capture: true })
    d.addEventListener('click', e => { quietly(() => clicked(e)) })
    d.addEventListener('homou', e => { quietly(() => heard((e as CustomEvent<FormWord>).detail)) })
    addEventListener('message', e => {
      const what = e.data?.homou, frame = what && [...d.querySelectorAll('iframe')].find(f => f.contentWindow === e.source)
      if (!frame) return
      if (what.booked) goal('book')
      if (what.form) heard(what)
      if (!frame.classList.contains('homou-frame')) return
      if (what.height > 0) frame.style.height = `${what.height}px`
      if (typeof what.show === 'number') { const top = frame.getBoundingClientRect().top + what.show; if (top < 0 || top > innerHeight / 2) { frame.style.scrollMarginTop = `${24 - what.show}px`; frame.scrollIntoView() } }
      if (/^https?:\/\//i.test(what.go)) location.href = what.go
    })
    addEventListener('hashchange', () => { quietly(() => go(location.hash)) })
    if (wire) quietly(() => wire(d))
    quietly(consent)
    if (location.hash) quietly(() => go(location.hash))
  }
  const awake = () => { if ((d as { prerendering?: boolean }).prerendering) d.addEventListener('prerenderingchange', start, { once: true }); else start() }
  if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', awake); else awake()
}

const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, ' ')
const tight = (code: string) => code.replace(/\n\s+/g, '\n').replace(/ {2,}/g, ' ')
export const siteScript = (opts: ScriptOptions, form: string | null = null) => `(${tight(client.toString())})(${inScript(opts)},${inScript(CSS.trim())},${form});\n`
