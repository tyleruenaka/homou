import { useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { endHtml, FORM_CSS, formHtml } from '@shared/form-kit/render'
import { byPoints, fieldsIn, withTexts } from '@shared/form-kit/rules'
import type { FormContent, FormDoc, FormEnd, FormView } from '@shared/forms'
import { aiCallConsentText, inkOn } from '@shared/widget'
import { useWidget } from '@/features/settings/booking-page'
import { BLUEBOX, useAccount } from '@/lib/queries'
import { cn } from '@/lib/utils'

export type Words = { find: string; at?: number; raw: string; hint: string; lines?: boolean; keep?: boolean; save: (text: string) => void; enter?: () => void }

const EXTRA = `:host{display:block}.hf{max-width:none}.hf :is(input,select,textarea,a,button,.hf-star,.hf-step-on){pointer-events:none}.hf-choice,.hf-box,.hf-label{cursor:inherit!important}.hf-inside:not(.hf-one) .hf-field>.hf-label{pointer-events:auto!important}
:where([data-words]){border-radius:3px}[data-words]{outline:0!important;pointer-events:auto!important;cursor:text;min-width:1ch}[data-words]:hover{box-shadow:0 1px 0 0 color-mix(in oklab,currentColor 35%,transparent)}[data-words]:focus{box-shadow:0 1px 0 0 var(--c)}[data-words]:empty::before{content:attr(data-hint);opacity:.5;font-style:normal}[data-words][data-lines]{white-space:pre-wrap;display:block}.hf-say p+p{margin-top:.875rem}.name{margin:0 0 1.75rem;font-size:1.625rem;font-weight:600;line-height:1.25;letter-spacing:-.01em;text-wrap:balance;overflow-wrap:anywhere}`
let sheet: CSSStyleSheet | null = null
const css = () => { if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(FORM_CSS + EXTRA) } return sheet }

const parts = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
const lightness = (hex: string) => { const [r, g, b] = parts(hex).map(v => v / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
function onDark(hex: string) {
  let now = hex
  while (lightness(now) < 0.2) now = `#${parts(now).map(v => Math.min(255, Math.round(v + (255 - v) * 0.12 + 1)).toString(16).padStart(2, '0')).join('')}`
  return now
}
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
export function lookVars({ color, corners }: FormContent['look'], dark: boolean): CSSProperties {
  const c = dark ? onDark(color) : color, [paper, ink, soft, card] = dark ? ['#161618', '#f4f4f5', '#adadb8', '#1d1d20'] : ['#ffffff', '#18181b', '#5c5c66', '#ffffff']
  return { '--site-primary': c, '--site-primary-foreground': inkOn(c), '--site-foreground': ink, '--site-background': paper, '--site-card': card, '--site-muted-foreground': soft, '--site-radius': { sharp: '0rem', soft: '.625rem', round: '1.25rem' }[corners], background: paper, color: ink, fontFamily: FONT, colorScheme: dark ? 'dark' : 'light' } as CSSProperties
}
const made = (tag: string, className: string) => Object.assign(document.createElement(tag), { className })
function wholeHead(head: Element | null, all: boolean) {
  const out = (head?.cloneNode(true) as HTMLElement | undefined) ?? made('div', 'hf-head')
  if (all && !out.querySelector('.hf-title')) out.prepend(made('h2', 'hf-title'))
  if (all && !out.querySelector('.hf-text')) out.append(made('div', 'hf-text'))
  return out.outerHTML
}
function wholeEnd(html: string) {
  const box = document.createElement('template')
  box.innerHTML = html
  const title = box.content.querySelector('.hf-title')!, say = made('div', 'hf-say')
  for (let next = title.nextElementSibling; next && !next.querySelector('.hf-button'); next = title.nextElementSibling) say.append(next)
  title.after(say)
  return box.innerHTML
}
export function usePermission(content: FormContent) {
  const { data } = useWidget(), { data: account } = useAccount(), { data: bluebox } = useQuery(BLUEBOX)
  const consent = fieldsIn(content).find(f => f.type === 'consent'), own = !!consent, aiCalls = !!consent?.aiCalls
  const known = !!data?.legalName && !!(account?.ownerEmail || account?.ownerPhone), asks = data?.onBooking === 'asks' || (own && known)
  const texts = data && asks ? (aiCalls ? { ...data.texts, aiCalls: aiCallConsentText({ legal: data.legalName, extra: data.settings.extra }) } : data.texts) : null
  return { state: data && (asks ? 'asks' as const : !known ? 'no_business' as const : 'no_phone' as const), texts, links: data?.links, own, aiCalls, mayAskAi: aiCalls || !!bluebox?.on, name: !!data?.legalName }
}
export function usePieces(form: FormView, content: FormContent) {
  const { texts, links } = usePermission(content), privacy = links?.privacy ?? '#', terms = links?.terms ?? '#'
  return useMemo(() => {
    const all = withTexts(content, !!texts), doc: FormDoc = { id: form.id, name: form.name, kind: form.kind, content: { ...all, steps: all.steps.map(s => ({ ...s, showIf: null })), ends: [] }, business: '', legal: '', texts, privacyUrl: privacy, termsUrl: terms, closed: '', rev: '' }
    const box = document.createElement('template')
    box.innerHTML = formHtml(doc, { api: '', mode: 'preview' })
    const root = box.content, one = (q: string) => root.querySelector(q)?.outerHTML ?? '', name = (v: string) => CSS.escape(v)
    return {
      shell: cn('hf hf-on', content.one && 'hf-one', content.look.labels === 'inside' && 'hf-inside'), field: (id: string) => one(`[data-field="${name(id)}"]`), head: (id: string, all: boolean) => wholeHead(root.querySelector(`[data-step="${name(id)}"] .hf-head`), all), foot: (last: boolean) => `<div class="hf-foot"><span class="hf-button hf-send">${last ? '' : 'Next'}</span></div>`,
      end: (e: FormEnd, score: { got: number; most: number }) => wholeEnd(endHtml({ ...e, button: e.button && { label: e.button.label || ' ', url: e.button.url || '#' } }, content.showScore && byPoints(form.kind, content) ? score : undefined)),
    }
  }, [form.id, form.kind, form.name, content, texts, privacy, terms])
}

export function Shown({ html, shell, words = [], focus, onFocused, className }: { html: string; shell: string; words?: Words[]; focus?: boolean; onFocused?: () => void; className?: string }) {
  const host = useRef<HTMLDivElement>(null), latest = useRef(words), typing = useRef(false), [round, setRound] = useState(0)
  latest.current = words
  useLayoutEffect(() => {
    if (typing.current) return
    const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' })
    if (!root.adoptedStyleSheets.length) root.adoptedStyleSheets = [css()]
    root.innerHTML = `<div class="${shell}">${html}</div>`
    for (const el of root.querySelectorAll('input,select,textarea,button,a')) el.setAttribute('tabindex', '-1')
    for (const el of root.querySelectorAll('label[for]')) el.removeAttribute('for')
    latest.current.forEach((w, i) => {
      const found = root.querySelectorAll<HTMLElement>(w.find)[w.at ?? 0]
      if (!found) return
      const label = found.matches('.hf-label') ? found.appendChild(document.createElement('span')) : found
      if (label !== found) { const more = found.querySelector('.hf-opt'); for (const n of [...found.childNodes]) if (n.nodeType === 3) n.remove(); found.prepend(label); if (more) more.before(' ') }
      const plain = () => { label.textContent = w.raw }
      if (!w.keep) plain()
      label.contentEditable = 'plaintext-only'
      if (label.contentEditable !== 'plaintext-only') label.contentEditable = 'true'
      label.dataset.words = String(i)
      label.dataset.hint = w.hint
      if (w.lines) label.dataset.lines = ''
      label.setAttribute('role', 'textbox')
      label.setAttribute('aria-label', w.hint)
      label.spellcheck = true
      const now = () => latest.current[i] ?? w
      label.onfocus = () => { typing.current = true; if (w.keep) label.textContent = now().raw }
      label.oninput = () => now().save((w.lines ? label.innerText : label.textContent ?? '').replace(/\u00a0/g, ' ').replace(w.lines ? /\n$/ : /\s*\n\s*/g, w.lines ? '' : ' '))
      label.onblur = () => { typing.current = false; setRound(n => n + 1) }
      label.onkeydown = e => {
        if (e.isComposing) return
        if (e.key === 'Escape') { e.stopPropagation(); label.blur() }
        if (e.key === 'Enter' && !w.lines) { e.preventDefault(); label.blur(); now().enter?.() }
      }
    })
  }, [html, shell, words.map(w => w.raw).join('\n'), round])
  useEffect(() => {
    const root = host.current!.shadowRoot!, stop = (e: Event) => e.preventDefault()
    root.addEventListener('click', stop)
    return () => root.removeEventListener('click', stop)
  }, [])
  useEffect(() => {
    if (!focus) return
    const el = host.current!.shadowRoot!.querySelector<HTMLElement>('[data-words]')
    if (el) { el.focus({ preventScroll: true }); getSelection()?.selectAllChildren(el) }
    onFocused?.()
  }, [focus, onFocused])
  return <div ref={host} className={className} />
}
