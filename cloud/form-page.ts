import type { FormDoc } from '../shared/forms.ts'
import { endHtml, FORM_CSS, formHtml, type FormOptions } from '../shared/form-kit/render.ts'
import { FORM_SCRIPT } from '../shared/form-kit/script.ts'
import { byPoints, questionsIn } from '../shared/form-kit/rules.ts'
import { inkOn } from '../shared/widget.ts'
import { escape, ICON, SCHEME, type Theme } from './store.ts'

const parts = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const lightness = (hex: string) => { const [r, g, b] = parts(hex).map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
function onDark(hex: string) {
  let now = hex
  while (lightness(now) < 0.13) now = `#${parts(now).map(v => Math.min(255, Math.round(v + (255 - v) * 0.12 + 1)).toString(16).padStart(2, '0')).join('')}`
  return now
}
const colors = (color: string, dark: boolean) => { const c = dark ? onDark(color) : color; return `--site-primary:${c};--site-primary-foreground:${inkOn(c)};${dark ? '--site-background:#161618;--site-foreground:#f4f4f5;--site-muted-foreground:#adadb8;--site-card:#1d1d20;--site-border:#3a3a41' : '--site-background:#fff;--site-foreground:#18181b;--site-muted-foreground:#5c5c66;--site-card:#fff;--site-border:#e4e4e7'}` }
const CORNERS = { sharp: '0rem', soft: '.625rem', round: '1.25rem' }
const FONT = 'ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif'
const PAGE = `
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--site-background);color:var(--site-foreground);font:16px/1.5 ${FONT};-webkit-font-smoothing:antialiased}
.page{display:flex;flex-direction:column;min-height:100dvh;padding:clamp(1.5rem,7vh,4.5rem) 1.25rem 1.5rem;box-sizing:border-box}
main{box-sizing:border-box;width:100%;max-width:38rem;margin:0 auto;flex:1}
.from{margin:0 0 .375rem;color:var(--site-muted-foreground);font-weight:500;overflow-wrap:anywhere}
.from:not(:has(+.name)){margin-bottom:1.25rem}
.name{margin:0 0 1.75rem;font-size:1.625rem;font-weight:600;line-height:1.25;letter-spacing:-.01em;text-wrap:balance;overflow-wrap:anywhere}
.sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.page footer{width:100%;max-width:38rem;margin:3rem auto 0;color:var(--site-muted-foreground);font-size:.8125rem;overflow-wrap:anywhere}.page footer a{color:inherit;text-underline-offset:.2em}
.embed{background:transparent}.embed main{max-width:none;padding:4px}
.embed .hf{max-width:none}
`

function around() {
  if (window === window.parent) return
  const tell = () => window.parent.postMessage({ homou: { height: Math.ceil(document.querySelector('main')!.getBoundingClientRect().height) } }, '*')
  new ResizeObserver(tell).observe(document.querySelector('main')!)
  tell()
}

export type FormPage = Omit<FormOptions, 'mode'> & { nonce: string; embed?: Theme; preview?: boolean; end?: { id: string; score: number; most: number } }
export function formHtmlPage(doc: FormDoc, { nonce, embed, preview, end, ...o }: FormPage): string {
  const { look, steps, ends, showScore } = doc.content, theme = embed ?? look.theme, title = doc.business ? `${doc.name} | ${doc.business}` : doc.name, last = end && (ends.find(e => e.id === end.id) ?? null), go = last?.redirect
  const css = `:root{color-scheme:${SCHEME[theme]};--site-radius:${CORNERS[look.corners]};${colors(look.color, theme === 'dark')}}${theme === 'auto' ? `@media (prefers-color-scheme:dark){:root{${colors(look.color, true)}}}` : ''}${PAGE}${FORM_CSS}`
  const heading = end || doc.closed ? '' : `<h1 class="${embed ? 'sr' : 'name'}">${escape(doc.name)}</h1>`
  const body = end ? `<div class="hf hf-on">${endHtml(last ?? null, byPoints(doc.kind, doc.content) && showScore ? { got: end.score, most: end.most } : undefined, true)}</div>` : formHtml(doc, { ...o, mode: preview ? 'preview' : 'page' })
  const footer = !embed && doc.texts ? `<footer>${escape(doc.legal || doc.business)} · <a href="${escape(doc.privacyUrl)}" target="_blank" rel="noopener">Privacy policy</a> · <a href="${escape(doc.termsUrl)}" target="_blank" rel="noopener">Terms</a></footer>` : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><meta name="robots" content="noindex"><meta property="og:title" content="${escape(title)}">${steps[0]?.text ? `<meta property="og:description" content="${escape(steps[0].text.slice(0, 200))}">` : ''}${go && !preview ? `<meta http-equiv="refresh" content="0;url=${escape(go)}">` : ''}
${ICON}<style nonce="${nonce}">${css}</style></head><body class="${embed ? 'embed' : 'page'}"><main>${!embed && doc.business ? `<p class="from">${escape(doc.business)}</p>` : ''}${heading}${body}</main>${footer}
<script nonce="${nonce}">(${FORM_SCRIPT})(document);(${around.toString()})()</script></body></html>`
}

function popup(id: string, address: string, scheme: string, name: string, look: string, font: string) {
  const w = window as unknown as Record<string, unknown>, mine = `__homouForm${id}`
  if (w[mine]) return
  w[mine] = true
  let dialog: HTMLDialogElement | null = null, frame: HTMLIFrameElement
  const open = () => {
    if (!dialog) {
      const host = document.createElement('homou-form'), root = host.attachShadow({ mode: 'open' }), css = `dialog{box-sizing:border-box;width:min(640px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 24px);margin:auto;padding:0;border:0;border-radius:16px;background:Canvas;color:CanvasText;color-scheme:${scheme};box-shadow:0 24px 64px rgb(0 0 0/.3);overflow:auto;overscroll-behavior:contain}dialog::backdrop{background:rgb(0 0 0/.55)}header{position:sticky;top:0;z-index:1;display:flex;align-items:flex-start;gap:8px;padding:8px 8px 4px calc(clamp(16px,5vw,32px) + 4px);background:Canvas}h2{flex:1;min-width:0;margin:0;padding:10px 0;font:600 20px/1.2 ${font};overflow-wrap:anywhere}iframe{display:block;box-sizing:border-box;width:100%;height:420px;border:0;padding:12px clamp(16px,5vw,32px) 28px;color-scheme:${scheme}}button{flex:none;display:grid;place-items:center;width:44px;height:44px;margin:0;padding:0;border:0;border-radius:99px;background:none;color:inherit;cursor:pointer}button:focus-visible{outline:2px solid currentColor;outline-offset:-4px}svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}`
      dialog = document.createElement('dialog')
      frame = document.createElement('iframe')
      const bar = document.createElement('header'), title = document.createElement('h2'), close = document.createElement('button'), q = new URLSearchParams(location.search)
      q.set('homou_page', location.href.split(/[?#]/)[0])
      q.set('homou_from', document.referrer)
      frame.src = `${address}&${q}`
      frame.title = dialog.ariaLabel = title.textContent = name
      close.type = 'button'
      close.ariaLabel = 'Close'
      close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
      close.addEventListener('click', () => dialog!.close())
      dialog.addEventListener('click', e => { if (e.target === dialog) dialog!.close() })
      bar.append(title, close)
      dialog.append(bar, frame)
      try { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); root.adoptedStyleSheets = [sheet] } catch { const style = document.createElement('style'); style.textContent = css; root.append(style) }
      root.append(dialog)
      document.documentElement.append(host)
    }
    if (!dialog.open) dialog.showModal()
  }
  addEventListener('message', e => {
    const what = frame && e.source === frame.contentWindow && e.data?.homou
    if (!what) return
    if (what.height > 0) frame.style.height = `${what.height + 40}px`
    if (typeof what.show === 'number') dialog!.scrollTop = 0
    if (/^https?:\/\//i.test(what.go)) location.href = what.go
  })
  document.addEventListener('click', e => {
    const link = (e.target as Element).closest?.<HTMLAnchorElement>(`[data-form="${id}"],a[href$="#form-${id}"]`)
    if (!link || e.metaKey || e.ctrlKey) return
    e.preventDefault()
    open()
  })
  const dress = () => { for (const a of document.querySelectorAll<HTMLElement>(`a[data-form="${id}"]`)) if (!a.className && !a.getAttribute('style')) a.style.cssText = look }
  dress()
  addEventListener('DOMContentLoaded', dress)
}
export function popupScript({ id, name, content: { look } }: FormDoc, page: string, theme: Theme) {
  const button = `display:inline-block;box-sizing:border-box;min-height:48px;padding:12px 24px;border-radius:${CORNERS[look.corners]};background:${look.color};color:${inkOn(look.color)};font-weight:600;line-height:24px;text-align:center;text-decoration:none`
  return `(${popup.toString()})(${[id, `${page}?embed=${theme}`, SCHEME[theme], name, button, FONT].map(v => JSON.stringify(v)).join(',')})`
}

function frameIn(address: string, scheme: string) {
  const frame = document.createElement('iframe'), q = new URLSearchParams(location.search)
  q.set('homou_page', location.href.split(/[?#]/)[0])
  q.set('homou_from', document.referrer)
  frame.src = `${address}&${q}`
  frame.title = 'Form'
  frame.loading = 'lazy'
  frame.setAttribute('scrolling', 'no')
  frame.style.cssText = `display:block;width:100%;height:480px;border:0;color-scheme:${scheme}`
  document.currentScript!.after(frame)
  addEventListener('message', e => {
    const what = e.source === frame.contentWindow && e.data?.homou
    if (!what) return
    if (what.height > 0) frame.style.height = `${what.height}px`
    if (/^https?:\/\//i.test(what.go)) location.href = what.go
    if (typeof what.show === 'number' && frame.getBoundingClientRect().top < 0) frame.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' })
  })
}
export const embedScript = (page: string, theme: Theme) => `(${frameIn.toString()})(${JSON.stringify(`${page}?embed=${theme}`)},${JSON.stringify(SCHEME[theme])})`
export const hasFiles = (doc: FormDoc) => questionsIn(doc.content).some(f => f.type === 'file')
