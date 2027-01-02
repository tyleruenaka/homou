import type { FormContent, FormField, FormKind } from '../forms.ts'
import { formLogic, type Answers, type FormLogic } from './rules.ts'

type Doc = Pick<FormContent, 'steps' | 'ends' | 'by' | 'one' | 'button' | 'progress'> & { id: string; rev: string; kind: FormKind; mode: 'page' | 'inline' | 'preview' | 'popup'; api: string; once?: boolean; show?: string }
type Upload = { id: string; name: string; size: number; mime: string; done: boolean; job: Promise<void>; stop: () => void }

function wire(root: Document | HTMLElement, L: FormLogic) {
  const PIECE = 524_288, LARGEST = 10 * 1024 * 1024, TOGETHER = 25 * 1024 * 1024, OTHER = 'other:'
  const quietly = <T>(job: () => T): T | undefined => { try { return job() } catch { return undefined } }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)))
  const make = (tag: string, props: Record<string, string>, ...kids: (Node | string)[]) => { const el = document.createElement(tag); for (const k in props) el.setAttribute(k, props[k]); el.append(...kids); return el }
  const told = new Set<string>()

  function start(form: HTMLFormElement) {
    const D = JSON.parse(form.dataset.doc!) as Doc, preview = D.mode === 'preview', inFrame = window !== window.parent, edge = form.closest('dialog') ? 80 : 0, fields = D.steps.flatMap(s => s.fields)
    const $ = <T extends HTMLElement = HTMLElement>(what: string) => form.querySelector<T>(what)!, all = <T extends HTMLElement = HTMLInputElement>(what: string) => [...form.querySelectorAll<T>(what)]
    const button = $<HTMLButtonElement>('.hf-send'), back = $<HTMLButtonElement>('.hf-back'), alert = $('.hf-alert'), bar = $('.hf-progress'), stage = $('.hf-steps')
    const hidden = (name: string) => form.elements.namedItem(name) as HTMLInputElement, boxOf = (f: { id: string }) => $(`[data-field="${f.id}"]`), named = (f: { id: string }) => all(`[name="a_${f.id}"]`)
    const uploads = new Map<string, Upload[]>()
    let at = 0, began = 0, touched = 0, sending = false, asking: Promise<void> | null = null, ready = Date.now() + 2_100
    form.dataset.on = '1'
    form.noValidate = true
    form.classList.add('hf-on')
    if (!hidden('id').value) hidden('id').value = uuid()

    const tell = (what: string, more: object = {}) => { if (inFrame) window.parent.postMessage({ homou: { form: D.id, what, ...more } }, '*'); form.dispatchEvent(new CustomEvent('homou', { bubbles: true, detail: { form: D.id, what, ...more } })) }
    const count = (name: string, seconds = 0) => {
      if (preview || told.has(D.id + name) || navigator.webdriver) return
      told.add(D.id + name)
      const body = JSON.stringify({ f: D.id, g: [name], ...(seconds && { s: seconds }) })
      quietly(() => { if (!navigator.sendBeacon?.(`${D.api}/v`, body)) void fetch(`${D.api}/v`, { method: 'POST', body, keepalive: true }).catch(() => {}) })
    }
    const begin = () => (asking ??= hidden('ticket').value || preview ? Promise.resolve() : fetch(`${D.api}/f/${D.id}/start`, { credentials: 'omit' }).then(async r => {
      const answer = await r.json()
      if (r.status === 410) return shut(answer.error)
      hidden('ticket').value = answer.ticket
      ready = Date.now() + 2_100
    }).catch(() => { asking = null }))
    const shut = (why: string) => { form.replaceChildren(make('div', { class: 'hf-end', role: 'status' }, make('p', {}, why))); sending = true }

    for (const el of all('[data-param]')) { const value = new URLSearchParams(location.search).get(el.dataset.param!); if (value) el.value = value.slice(0, 500) }

    function read(): Answers {
      const out: Answers = {}
      for (const f of fields) {
        const els = named(f), other = () => $<HTMLInputElement>(`[name="a_${f.id}_other"]`)?.value ?? '', one = (v: string) => (v === 'other' ? OTHER + other() : v)
        if (f.type === 'file') out[f.id] = (uploads.get(f.id) ?? []).map(u => u.id)
        else if (f.type === 'address') out[f.id] = els.map(e => e.value)
        else if (f.type === 'choices') out[f.id] = els.filter(e => e.checked).map(e => one(e.value))
        else if (els[0]?.type === 'radio' || els[0]?.type === 'checkbox') out[f.id] = one(els.find(e => e.checked)?.value ?? '')
        else out[f.id] = one(els[0]?.value ?? '')
      }
      return out
    }
    const ticked = (name: string) => !!$<HTMLInputElement>(`[name="${name}"]`)?.checked, texts = () => (ticked('info') || ticked('marketing') ? 'texts' : ticked('ai_calls') ? 'ai_calls' : false)
    const screens = () => L.screensOf(L.wayOf(D, read()), D.one)
    const keyOf = (s: ReturnType<typeof screens>[number] | undefined) => (s ? (D.one ? s.fields.find(L.asks)?.id ?? s.step.id : s.step.id) : '')
    function mark(id: string, say = '') {
      const box = form.querySelector<HTMLElement>(`[data-field="${id}"]`), bad = box?.querySelector<HTMLElement>('.hf-bad')
      if (!box || !bad) return
      bad.textContent = say
      bad.hidden = !say
      for (const el of [box, ...box.querySelectorAll('.hf-input')]) if (el.matches('fieldset,.hf-input:not(.hf-other)')) { if (say) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid') }
    }
    const complain = (say = '') => { alert.textContent = say; alert.hidden = !say; if (say) alert.scrollIntoView({ block: 'nearest' }) }
    const focusOn = (id: string) => (form.querySelector<HTMLElement>(`[data-field="${id}"] :is(input:not([type=hidden]):checked,select,textarea)`) ?? form.querySelector<HTMLElement>(`[data-field="${id}"] input:not([type=hidden])`))?.focus()

    function draw() {
      const way = L.wayOf(D, read()), list = L.screensOf(way, D.one)
      at = Math.max(0, Math.min(at, list.length - 1))
      const now = list[at], shown = new Set(now?.fields.map(f => f.id)), many = list.length > 1 || at > 0
      for (const s of D.steps) {
        const el = $(`[data-step="${s.id}"]`), here = s.id === now?.step.id
        el.hidden = !here
        if (here) for (const f of s.fields) { const box = form.querySelector<HTMLElement>(`[data-field="${f.id}"]`); if (box && f.type !== 'hidden') box.hidden = !shown.has(f.id) }
        const head = el.querySelector<HTMLElement>('.hf-head')
        if (head) head.hidden = D.one && here && list.findIndex(x => x.step.id === s.id) !== at
      }
      back.hidden = at === 0
      const word = sending ? 'Sending' : at === list.length - 1 && !way.end ? D.button : 'Next'
      if (button.textContent !== word) button.textContent = word
      if (bar) {
        const part = Math.round((at / list.length) * 100)
        bar.hidden = !many
        bar.setAttribute('aria-valuenow', String(part))
        bar.setAttribute('aria-valuetext', `${at + 1} of ${list.length}`)
        ;(bar.firstElementChild as HTMLElement).style.width = `${Math.max(part, 4)}%`
      }
      return list
    }
    function go(to: number, forward = true) {
      at = to
      touched = 0
      const list = draw(), box = $(`[data-step="${list[at]?.step.id}"]`)
      if (at) count(`step:${keyOf(list[at])}`)
      complain()
      form.classList.remove('hf-in')
      void form.offsetWidth
      form.classList.add('hf-in')
      const first = [...box.querySelectorAll<HTMLElement>('.hf-field:not([hidden]) :is(input:not([type=hidden]),select,textarea)')].find(e => !e.closest('[hidden]'))
      if (forward && first && !matchMedia('(pointer:coarse)').matches) first.focus({ preventScroll: true })
      else box.focus({ preventScroll: true })
      const top = form.getBoundingClientRect().top
      if (inFrame) window.parent.postMessage({ homou: { show: 0 } }, '*')
      else if (top < edge || top > innerHeight * 0.7) form.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' })
    }
    function check(only?: FormField[]) {
      const checked = L.checkAnswers(D, read(), texts()), ids = only?.map(f => f.id) ?? fields.map(f => f.id), wrong = ids.filter(id => checked.errors[id])
      for (const id of ids) mark(id, checked.errors[id])
      for (const f of only ?? fields) for (const u of uploads.get(f.id) ?? []) if (!u.done && !u.name) wrong.push(f.id)
      if (wrong.length) focusOn(wrong[0])
      return { ...checked, ok: !wrong.length }
    }
    function next() {
      const list = screens()
      if (sending || !check(list[at]?.fields).ok) return
      if (at < screens().length - 1) go(at + 1)
      else send()
    }

    function finish(end: string, score: number, most: number) {
      const e = D.ends.find(x => x.id === end) ?? null, own = $<HTMLTemplateElement>(`template[data-end="${end}"]`), page = own?.content.cloneNode(true) as DocumentFragment | undefined
      if (began && !preview) count('sent', Math.min(7_200, Math.round((Date.now() - began) / 1000)))
      if (!preview) quietly(() => { if (D.once) localStorage.setItem(`homou-form-${D.id}`, '1') })
      tell('sent', { end, score })
      if (e?.redirect && !preview) {
        window.addEventListener('pageshow', () => { if (D.once) shut('You have sent this already. Thank you.'); else hidden('id').value = uuid() }, { once: true })
        if (inFrame && D.mode === 'page') { window.parent.postMessage({ homou: { go: new URL(e.redirect, location.href).href } }, '*'); return }
        location.href = e.redirect
        return
      }
      const screen = (page?.firstElementChild ?? make('div', { class: 'hf-end', role: 'status', tabindex: '-1' }, make('h2', { class: 'hf-title' }, 'Thank you'))) as HTMLElement, got = screen.querySelector('[data-got]'), of = screen.querySelector('[data-most]'), line = screen.querySelector('progress')
      if (got && of && line) { got.textContent = String(score); of.textContent = String(most); line.max = most || 1; line.value = Math.max(0, score) }
      if (preview && e?.redirect) screen.append(make('p', {}, `From here they go to ${e.redirect}`))
      if (preview) screen.append(make('p', {}, 'This is a preview, so nothing was sent.'))
      form.replaceChildren(screen)
      screen.focus({ preventScroll: true })
      if (inFrame) window.parent.postMessage({ homou: { show: 0 } }, '*')
      else if (screen.getBoundingClientRect().top < edge) form.scrollIntoView({ block: 'start' })
    }
    const came = () => quietly(() => JSON.parse(sessionStorage.getItem('homou') ?? 'null')) as Record<string, unknown> | null | undefined
    function visit() {
      const q = new URLSearchParams(location.search), said = (name: string) => (q.get(name) ?? '').slice(0, 200), id = ['gclid', 'gbraid', 'wbraid', 'msclkid', 'ttclid', 'fbclid'].find(k => q.get(k)), page = said('homou_page') || location.href.split(/[?#]/)[0], from = q.has('homou_page') ? said('homou_from') : document.referrer
      const host = quietly(() => new URL(from).host) ?? '', own = quietly(() => new URL(page).host)
      return { landing: quietly(() => new URL(page).pathname) ?? '', referrer: host === own ? '' : host, source: said('utm_source') || said('ref'), medium: said('utm_medium'), tag: said('utm_campaign'), term: said('utm_term'), content: said('utm_content'), click: id ? `${id}=${said(id)}` : '', pages: 1, ...came(), page }
    }
    async function post(again = 0): Promise<void> {
      await begin()
      if (sending && !form.contains(button)) return
      if (Date.now() < ready) await new Promise(done => setTimeout(done, ready - Date.now()))
      await Promise.all([...uploads.values()].flat().map(u => u.job))
      const { ok, values, texts: asked } = check()
      if (!ok) { const list = screens(), to = list.findIndex(s => s.fields.some(f => !form.querySelector<HTMLElement>(`[data-field="${f.id}"] .hf-bad`)?.hidden)); if (to >= 0 && to !== at) { const say = alert.textContent; go(to); complain(say ?? '') } return }
      const said = (name: string) => hidden(name)?.value ?? ''
      const r = await fetch(`${D.api}/f/${D.id}`, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ id: said('id'), ticket: said('ticket'), extra: said('extra'), rev: D.rev, answers: values, info: asked && ticked('info'), marketing: asked && ticked('marketing'), ...($<HTMLInputElement>('[name="ai_calls"]') && { aiCalls: asked && ticked('ai_calls') }), seal: said('seal'), said: said('said'), timezone: quietly(() => Intl.DateTimeFormat().resolvedOptions().timeZone), seconds: began ? Math.round((Date.now() - began) / 1000) : 0, visit: visit() }) })
      const answer = await r.json().catch(() => null) as { ok?: boolean; code?: string; ticket?: string; error?: string; errors?: Record<string, string>; end?: string; score?: number; most?: number } | null
      if (r.ok && answer?.ok) return finish(answer.end ?? '', answer.score ?? 0, answer.most ?? 0)
      if (answer?.code === 'stale' && again < 3) { hidden('ticket').value = answer.ticket!; await new Promise(done => setTimeout(done, 2_100)); return post(again + 1) }
      if (r.status === 410) return shut(answer!.error!)
      if (answer?.errors) {
        const list = screens(), wrong = Object.keys(answer.errors), to = list.findIndex(s => s.fields.some(f => wrong.includes(f.id)))
        if (to < 0) throw new Error('This form has changed since you opened it. Reload the page and try again.')
        if (to !== at) go(to)
        for (const id of wrong) mark(id, answer.errors[id])
        focusOn(wrong[0])
        return
      }
      throw new Error(answer?.error ?? 'Something went wrong. Try again in a minute.')
    }
    function send() {
      const checked = check()
      if (preview) return finish(checked.end, checked.score, checked.most)
      sending = button.disabled = true
      button.textContent = 'Sending'
      complain()
      post().catch(err => complain(err instanceof TypeError ? 'This did not go through. Check your internet and try again.' : (err as Error).message)).finally(() => { if (!form.contains(button)) return; sending = button.disabled = false; draw() })
    }

    function upload(f: FormField, file: File) {
      const list = $(`[data-field="${f.id}"] .hf-files`), say = make('span', { class: 'hf-file-say' }), line = make('progress', { max: '1', value: '0' }) as HTMLProgressElement, off = make('button', { type: 'button', 'aria-label': `Remove ${file.name}` }, 'Remove'), row = make('li', {}, make('span', { class: 'hf-file-name' }, file.name), say, off, line)
      const mine = uploads.get(f.id) ?? [], stop = new AbortController(), wrong = (why: string) => { say.textContent = why; row.classList.add('hf-wrong'); line.remove() }
      const drop = () => { stop.abort(); row.remove(); uploads.set(f.id, (uploads.get(f.id) ?? []).filter(u => u !== up)); mark(f.id) }
      const up: Upload = { id: uuid(), name: file.name, size: file.size, mime: file.type, done: false, job: Promise.resolve(), stop: drop }
      if (!f.many) for (const u of mine) u.stop()
      off.addEventListener('click', () => { drop(); boxOf(f).querySelector('input')?.focus() })
      list.append(row)
      if (!file.size) return wrong('This file is empty')
      if (file.size > LARGEST) return wrong('Too big. Files can have up to 10 MB')
      if ([...uploads.values()].flat().reduce((sum, u) => sum + u.size, file.size) > TOGETHER) return wrong('Too much. All files together can have up to 25 MB')
      uploads.set(f.id, [...(uploads.get(f.id) ?? []), up])
      mark(f.id)
      if (preview) { line.remove(); up.done = true; return }
      up.job = (async () => {
        await begin()
        const of = Math.ceil(file.size / PIECE)
        for (let n = 0; n < of; n++) {
          const text = await new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result).split(',')[1] ?? ''); reader.onerror = () => fail(new Error('This file could not be read')); reader.readAsDataURL(file.slice(n * PIECE, (n + 1) * PIECE)) })
          for (let tries = 0; ; tries++) try {
            const r = await fetch(`${D.api}/f/${D.id}/file`, { method: 'POST', credentials: 'omit', signal: stop.signal, headers: { 'content-type': 'text/plain' }, body: `${JSON.stringify({ id: up.id, field: f.id, name: file.name, mime: file.type, size: file.size, n, of, ticket: hidden('ticket').value })}\n${text}` })
            if (r.ok) break
            throw new Error((await r.json().catch(() => null))?.error ?? 'This did not go through')
          } catch (err) { if (stop.signal.aborted) return; if (!(err instanceof TypeError) || tries > 1) throw err; await new Promise(done => setTimeout(done, 1_000 * (tries + 1))) }
          line.value = (n + 1) / of
          say.textContent = `${Math.round(((n + 1) / of) * 100)}%`
        }
        up.done = true
        line.remove()
        say.textContent = file.size < 1_048_576 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1_048_576).toFixed(1)} MB`
      })().catch(err => { uploads.set(f.id, (uploads.get(f.id) ?? []).filter(u => u !== up)); wrong((err as Error).message) })
    }
    for (const f of fields) if (f.type === 'file') {
      const zone = boxOf(f).querySelector<HTMLElement>('.hf-drop')!, input = zone.querySelector('input')!, take = (files: FileList | null | undefined) => { for (const file of [...files ?? []].slice(0, f.many ? 10 : 1)) upload(f, file) }
      input.addEventListener('change', () => { take(input.files); input.value = '' })
      for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) zone.addEventListener(type, e => { e.preventDefault(); zone.classList.toggle('hf-over', type === 'dragenter' || type === 'dragover'); if (type === 'drop') take((e as DragEvent).dataTransfer?.files) })
    }

    let pressing = false
    form.addEventListener('pointerdown', () => { touched = Date.now(); pressing = true })
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { pressing = false })
    form.addEventListener('focusin', () => { void begin() })
    const changed = (e: Event) => {
      const el = e.target as HTMLInputElement, id = el.closest<HTMLElement>('[data-field]')?.dataset.field, f = fields.find(x => x.id === id)
      if (!f || el.name === 'extra') return
      if (!began) { began = Date.now(); count('start') }
      const phone = fields.find(x => x.type === 'phone')
      if (f.type === 'consent') { if (phone && !texts()) mark(phone.id) } else mark(f.id)
      draw()
      if (el.value === 'other' && e.type === 'change' && el.checked !== false) form.querySelector<HTMLElement>(`[name="a_${f.id}_other"]`)?.focus()
      const list = screens(), now = list[at]?.fields.filter(L.asks) ?? []
      if (e.type !== 'change' || !['choice', 'yesno', 'rating', 'scale'].includes(f.type) || el.type !== 'radio' || el.value === 'other' || now.length !== 1 || at >= list.length - 1 || Date.now() - touched > 1_000) return
      const was = at
      setTimeout(() => { if (at === was && !sending) next() }, 260)
    }
    form.addEventListener('input', changed)
    form.addEventListener('change', changed)
    form.addEventListener('focusout', e => {
      const el = e.target as HTMLInputElement, f = fields.find(x => x.id === el.closest<HTMLElement>('[data-field]')?.dataset.field)
      if (!f || !el.value || !['email', 'phone', 'website', 'number', 'date'].includes(f.type)) return
      const look = () => { const { bad } = L.valueOf(f, el.value); if (bad && document.activeElement !== el) mark(f.id, bad) }
      if (pressing) window.addEventListener('pointerup', () => setTimeout(look, 60), { once: true }); else look()
    })
    form.addEventListener('keydown', e => { touched = 0; if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); next() } })
    form.addEventListener('submit', e => { e.preventDefault(); next() })
    back.addEventListener('click', () => { if (!sending) go(at - 1, false) })

    if (D.once && !preview && quietly(() => localStorage.getItem(`homou-form-${D.id}`))) return shut('You have sent this already. Thank you.')
    if (D.show) {
      if (D.ends.some(e => e.id === D.show)) { const { score, most } = L.scoreOf(D, read()); return finish(D.show, score, most) }
      const to = D.one ? screens().findIndex(s => s.fields.some(f => f.id === D.show) || s.step.id === D.show) : screens().findIndex(s => s.step.id === D.show || s.fields.some(f => f.id === D.show))
      at = Math.max(0, to)
    }
    draw()
    const seen = () => count('view')
    if (typeof IntersectionObserver === 'function' && D.mode !== 'popup') { const eye = new IntersectionObserver(all => { if (all.some(e => e.isIntersecting)) { eye.disconnect(); seen() } }); eye.observe(stage) } else seen()
  }
  const forms = [...root.querySelectorAll<HTMLFormElement>('form.hf[data-doc]')]
  for (const form of root instanceof HTMLElement && root.matches('form.hf[data-doc]') ? [root as HTMLFormElement, ...forms] : forms) if (!form.dataset.on) try { start(form) } catch (err) { console.error(err) }
}

const tight = (code: string) => code.replace(/\n\s+/g, '\n').replace(/ {2,}/g, ' ')
export const FORM_SCRIPT = `function(root){return (${tight(wire.toString())})(root,(${tight(formLogic.toString())})())}`
export const formScript = Object.assign((root: Document | HTMLElement) => wire(root, formLogic()), { toString: () => FORM_SCRIPT })
