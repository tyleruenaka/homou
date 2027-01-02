import type { FormDoc, FormEnd, FormField, FormStep } from '../forms.ts'
import { byPoints, rangeOf, type Answers } from './rules.ts'

export type KeptFile = { id: string; name: string; size: number; mime: string }
export type FormOptions = { api: string; mode: 'page' | 'inline' | 'preview' | 'popup'; seal?: string; id?: string; ticket?: string; given?: Answers; errors?: Record<string, string>; said?: string; kept?: Record<string, KeptFile[]>; ticked?: { info: boolean; marketing: boolean; aiCalls?: boolean }; params?: URLSearchParams; show?: string; n?: number; popup?: boolean }

const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const attrs = (all: Record<string, unknown>) => Object.entries(all).filter(([, v]) => v !== undefined && v !== null && v !== false && v !== '').map(([k, v]) => ` ${k}${v === true ? '' : `="${esc(v)}"`}`).join('')
const LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|tel:|\/)[^\s)"]*)\)/g
const rich = (text: string) => esc(text.trim()).replace(LINK, (_, label: string, url: string) => `<a href="${url}"${/^https?:/.test(url) ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`)
const lines = (text: string) => text.trim().split(/\n{2,}/).filter(p => p.trim()).map(p => `<p>${rich(p).replace(/\n/g, '<br>')}</p>`).join('')
const CHECK = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
const STAR = '<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="m12 2.6 2.9 5.9 6.5.9-4.7 4.6 1.1 6.4-5.8-3-5.8 3 1.1-6.4-4.7-4.6 6.5-.9z"/></svg>'
const BACK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>'

const INPUTS: Partial<Record<FormField['type'], Record<string, unknown>>> = {
  name: { autocomplete: 'name', maxlength: 120 }, first_name: { autocomplete: 'given-name', maxlength: 120 }, last_name: { autocomplete: 'family-name', maxlength: 120 }, email: { type: 'email', autocomplete: 'email', inputmode: 'email', maxlength: 254, autocapitalize: 'off', spellcheck: 'false' }, phone: { type: 'tel', autocomplete: 'tel', inputmode: 'tel', maxlength: 40 },
  company: { autocomplete: 'organization', maxlength: 300 }, website: { type: 'text', autocomplete: 'url', inputmode: 'url', maxlength: 500, autocapitalize: 'off', spellcheck: 'false' }, text: { maxlength: 300 }, number: { inputmode: 'decimal', maxlength: 40 }, date: { type: 'date' },
}
const PARTS: [label: string, autocomplete: string][] = [['Street and number', 'address-line1'], ['City', 'address-level2'], ['State', 'address-level1'], ['ZIP code', 'postal-code']]
const TAKES = { any: undefined, pictures: 'image/*', documents: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.pages,.numbers,.rtf,.txt,.csv,image/*' }

function fieldHtml(f: FormField, doc: FormDoc, o: FormOptions, uid: string, sure: boolean): string {
  const at = `${uid}-${f.id}`, name = `a_${f.id}`, bad = o.errors?.[f.id], given = o.given?.[f.id], text = String([given].flat()[0] ?? ''), inside = doc.content.look.labels === 'inside'
  const box = { class: `hf-field${f.half ? ' hf-half' : ''}`, 'data-field': f.id, 'data-type': f.type }, must = !!f.required && sure
  const opt = f.required ? '' : ' <span class="hf-opt">(optional)</span>', help = f.help?.trim() ? `<p class="hf-help" id="${at}-help">${rich(f.help).replace(/\n/g, '<br>')}</p>` : ''
  const said = `<p class="hf-bad" id="${at}-bad"${bad ? '' : ' hidden'}>${esc(bad)}</p>`, by = { 'aria-describedby': `${f.help?.trim() ? `${at}-help ` : ''}${at}-bad`, 'aria-invalid': bad ? 'true' : undefined }
  const single = (control: string) => `<div${attrs(box)}><label class="hf-label" for="${at}">${esc(f.label)}${opt}</label>${help}${control}${said}</div>`
  const group = (control: string, role?: string, more = '') => `<fieldset${attrs({ ...box, class: `${box.class}${more}`, role, ...by, 'aria-required': role === 'radiogroup' && f.required ? 'true' : undefined })}><legend class="hf-label">${esc(f.label)}${opt}</legend>${help}${control}${said}</fieldset>`
  const has = (v: string) => [given].flat().includes(v), other = [given].flat().find(v => v?.startsWith('other:'))?.slice(6)
  const pick = (type: 'radio' | 'checkbox', value: string, label: string, image?: string) => `<label class="hf-choice${image ? ' hf-pic' : ''}">${image ? `<img src="${esc(image)}" alt="" loading="lazy">` : ''}<input${attrs({ type, name, value, checked: value === 'other' ? other !== undefined : has(value), required: must && type === 'radio' })}><span>${esc(label)}</span></label>`
  const choices = (type: 'radio' | 'checkbox') => {
    const all = f.options ?? [], pictures = all.some(x => x.image)
    return `<div class="hf-choices${pictures ? ' hf-pics' : ''}">${all.map(x => pick(type, x.id, x.label, x.image)).join('')}${f.other ? pick(type, 'other', 'Something else') : ''}</div>${f.other ? `<input${attrs({ class: 'hf-input hf-other', name: `${name}_other`, value: other, maxlength: 280, placeholder: 'What do you mean?', 'aria-label': `${f.label}: something else`, dir: 'auto' })}>` : ''}`
  }
  switch (f.type) {
    case 'heading': return `<div${attrs({ ...box, class: 'hf-field' })}><h3 class="hf-heading">${esc(f.label)}</h3>${help}</div>`
    case 'words': return `<div${attrs({ ...box, class: 'hf-field hf-words' })}>${lines(f.label)}</div>`
    case 'image': return f.src ? `<div${attrs({ ...box, class: box.class })}><img class="hf-image" src="${esc(f.src)}" alt="${esc(f.label)}" loading="lazy"></div>` : ''
    case 'line': return `<div${attrs({ ...box, class: 'hf-field' })}><hr class="hf-line"></div>`
    case 'hidden': return `<input${attrs({ type: 'hidden', name, 'data-field': f.id, 'data-type': 'hidden', 'data-param': f.param })} value="${esc(text || (f.param && o.params?.get(f.param)) || f.value)}">`
    case 'longtext': return single(`<textarea${attrs({ class: 'hf-input', id: at, name, rows: 4, maxlength: 5000, required: must, placeholder: f.placeholder || (inside ? ' ' : undefined), dir: 'auto', ...by })}>${esc(text)}</textarea>`)
    case 'select': return single(`<span class="hf-select"><select${attrs({ class: 'hf-input', id: at, name, required: must, ...by })}><option value="">${inside && !f.help?.trim() && !doc.content.one ? ' ' : esc(f.placeholder || 'Pick one')}</option>${(f.options ?? []).map(x => `<option${attrs({ value: x.id, selected: has(x.id) })}>${esc(x.label)}</option>`).join('')}${f.other ? `<option value="other"${other !== undefined ? ' selected' : ''}>Something else</option>` : ''}</select></span>${f.other ? `<input${attrs({ class: 'hf-input hf-other', name: `${name}_other`, value: other, maxlength: 280, placeholder: 'What do you mean?', 'aria-label': `${f.label}: something else`, dir: 'auto' })}>` : ''}`)
    case 'choice': return group(choices('radio'), 'radiogroup')
    case 'choices': return group(choices('checkbox'), 'group')
    case 'yesno': return group(`<div class="hf-choices hf-two">${pick('radio', 'yes', 'Yes')}${pick('radio', 'no', 'No')}</div>`, 'radiogroup')
    case 'rating': { const top = rangeOf(f)[1]; return group(`<div class="hf-stars">${Array.from({ length: top }, (_, i) => `<label class="hf-star"><input${attrs({ type: 'radio', name, value: i + 1, checked: has(String(i + 1)), required: must, 'aria-label': `${i + 1} of ${top}` })}>${STAR}</label>`).join('')}</div>`, 'radiogroup') }
    case 'scale': { const [low, top] = rangeOf(f), n = top - low + 1; return group(`<div class="hf-scale hf-of-${n > 7 ? 'many' : 'few'}">${Array.from({ length: n }, (_, i) => `<label class="hf-step-on"><input${attrs({ type: 'radio', name, checked: has(String(low + i)), required: must })} value="${low + i}"><span>${low + i}</span></label>`).join('')}</div>${f.from || f.to ? `<p class="hf-ends"><span>${esc(f.from)}</span><span>${esc(f.to)}</span></p>` : ''}`, 'radiogroup') }
    case 'address': return group(`<div class="hf-address">${PARTS.map(([label, autocomplete], i) => `<div class="hf-part"><label class="hf-small" for="${at}-${i}">${label}</label><input${attrs({ class: 'hf-input', id: `${at}-${i}`, name, value: [given].flat()[i], autocomplete, maxlength: 200, required: must && !i, dir: 'auto' })}></div>`).join('')}</div>`, 'group')
    case 'file': return `<div${attrs(box)}><label class="hf-label" for="${at}">${esc(f.label)}${opt}</label>${help}<div class="hf-drop"><input${attrs({ type: 'file', id: at, name, accept: TAKES[f.accept ?? 'any'], multiple: !!f.many, required: must && !o.kept?.[f.id]?.length, ...by })}><span class="hf-drop-say" aria-hidden="true"><b>${f.many ? 'Choose files' : 'Choose a file'}</b><span> or drop ${f.many ? 'them' : 'it'} here. Up to 10 MB${f.many ? ' each' : ''}.</span></span></div><ul class="hf-files" aria-live="polite">${(o.kept?.[f.id] ?? []).map(x => `<li><span class="hf-file-name">${esc(x.name)}</span><input type="hidden" name="k_${esc(f.id)}" value="${esc(JSON.stringify(x))}"></li>`).join('')}</ul>${said}</div>`
    case 'accept': return `<div${attrs(box)}><label class="hf-box"><input${attrs({ type: 'checkbox', name, value: 'yes', checked: text === 'yes', required: must, ...by })}><span>${rich(f.label)}</span></label>${help}${said}</div>`
    case 'consent': return doc.texts ? consentHtml(doc, o, at, box) : ''
    default: return single(`<input${attrs({ class: 'hf-input', id: at, name, type: 'text', value: text, required: must, placeholder: f.placeholder || (inside ? ' ' : undefined), dir: 'auto', ...INPUTS[f.type], ...by })}>`)
  }
}
function consentHtml(doc: FormDoc, o: FormOptions, at: string, box: Record<string, unknown>) {
  const link = (part: string) => (part === '[Privacy policy]' ? doc.privacyUrl : part === '[Terms]' ? doc.termsUrl : '')
  const one = (name: 'info' | 'marketing' | 'ai_calls', text: string, checked: boolean) => `<label class="hf-box"><input${attrs({ type: 'checkbox', name, value: 'yes', checked })}><span>${text.split(/(\[Privacy policy\]|\[Terms\])/).map(part => (link(part) ? `<a href="${esc(link(part))}" target="_blank" rel="noopener">${esc(part.slice(1, -1))}</a>` : esc(part))).join('')}</span></label>`
  const t = doc.texts!, ai = t.aiCalls ? one('ai_calls', t.aiCalls, !!o.ticked?.aiCalls) : '', label = t.aiCalls ? 'Text messages and AI calls' : 'Text messages'
  return `<fieldset${attrs({ ...box, class: 'hf-field hf-texts', 'aria-describedby': `${at}-bad` })}><legend class="hf-label">${label} <span class="hf-opt">(optional)</span></legend>${one('info', t.info, !!o.ticked?.info)}${one('marketing', t.marketing, !!o.ticked?.marketing)}${ai}<p class="hf-bad" id="${at}-bad" hidden></p></fieldset>`
}

export function endHtml(e: Pick<FormEnd, 'title' | 'text' | 'image' | 'button' | 'notFit'> | null, score?: { got: number; most: number } | 'later', plain = false): string {
  const { title = 'Thank you', text = '', image, button, notFit } = e ?? {}, h = plain ? 'h1' : 'h2'
  return `<div class="hf-end" tabindex="-1" role="status">${image ? `<img class="hf-image" src="${esc(image)}" alt="">` : score || notFit ? '' : `<span class="hf-mark">${CHECK}</span>`}${score ? `<div class="hf-score"><p><strong data-got>${score === 'later' ? '' : score.got}</strong> of <span data-most>${score === 'later' ? '' : score.most}</span></p><progress${score === 'later' ? '' : ` value="${Math.max(0, score.got)}" max="${score.most || 1}"`} aria-hidden="true"></progress></div>` : ''}<${h} class="hf-title">${esc(title)}</${h}>${lines(text)}${button?.label && button.url ? `<p><a class="hf-button" href="${esc(button.url)}"${/^https?:/i.test(button.url) ? ' target="_top"' : ''}>${esc(button.label)}</a></p>` : ''}</div>`
}
export const closedHtml = (doc: Pick<FormDoc, 'closed' | 'closedText'>) => `<div class="hf hf-closed"><div class="hf-end" role="status"><p>${esc(doc.closed || doc.closedText || 'This form is closed.')}</p></div></div>`

const small = ({ id, title, text, showIf, jumps, fields }: FormStep) => ({ id, title: title?.trim() || text?.trim() ? 'yes' : undefined, showIf: showIf || undefined, jumps, fields: fields.map(({ id, type, required, half, options, other, min, max, many, showIf }) => ({ id, type, required, half, options: options?.map(({ id, points, end }) => ({ id, points, end })), other, min, max, many, showIf: showIf || undefined })) })
export function formHtml(doc: FormDoc, o: FormOptions): string {
  const popup = !!o.popup || o.mode === 'popup', name = popup ? `<h2 class="hf-name">${esc(doc.name)}</h2>` : ''
  if (doc.closed && o.mode !== 'preview') return name + closedHtml(doc)
  const { content: c } = doc, uid = `hf-${doc.id.slice(0, 8)}${popup ? '-p' : ''}${o.n && o.n > 1 ? `-${o.n}` : ''}`, many = c.one || c.steps.length > 1, scored = byPoints(doc.kind, c) && c.showScore, files = c.steps.some(s => s.fields.some(f => f.type === 'file'))
  const data = JSON.stringify({ id: doc.id, rev: doc.rev, kind: doc.kind, mode: o.mode, api: o.api, by: c.by, one: c.one, button: c.button, progress: c.progress, once: doc.once, show: o.show, steps: c.steps.map(small), ends: c.ends.map(({ id, from, to, notFit, redirect }) => ({ id, from, to, notFit, redirect, title: '', text: '' })) })
  const hidden = (name: string, value: string | undefined) => `<input type="hidden" name="${name}" value="${esc(value)}" autocomplete="off">`
  let sure = true
  const step = (s: FormStep, i: number) => {
    const certain = sure && !s.showIf
    if (s.jumps?.length) sure = false
    return `<fieldset class="hf-step" data-step="${esc(s.id)}"${attrs({ 'aria-labelledby': s.title?.trim() ? `${uid}-${s.id}` : undefined, 'aria-label': s.title?.trim() || c.steps.length < 2 ? undefined : `Step ${i + 1}` })} tabindex="-1">${s.title?.trim() || s.text?.trim() ? `<div class="hf-head">${s.title?.trim() ? `<h2 class="hf-title" id="${uid}-${esc(s.id)}">${esc(s.title)}</h2>` : ''}${s.text?.trim() ? `<div class="hf-text">${lines(s.text)}</div>` : ''}</div>` : ''}<div class="hf-grid">${s.fields.map(f => fieldHtml(f, doc, o, uid, certain && !f.showIf)).join('')}</div></fieldset>`
  }
  return `${name}<form class="hf${many ? ' hf-many' : ''}${c.one ? ' hf-one' : ''}${c.look.labels === 'inside' ? ' hf-inside' : ''}" id="${uid}"${attrs({ method: 'post', action: `${o.api}/f/${doc.id}`, enctype: files ? 'multipart/form-data' : undefined, 'data-form': doc.id })} data-doc='${data.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/</g, '&lt;')}'>${many && c.progress ? '<div class="hf-progress" role="progressbar" aria-label="How far you are" aria-valuemin="0" aria-valuemax="100" hidden><i></i></div>' : ''}<p class="hf-alert" role="alert"${o.said ? '' : ' hidden'}>${esc(o.said)}</p><div class="hf-steps">${c.steps.map(step).join('')}</div><div class="hf-trap" aria-hidden="true"><label>Leave this empty<input type="text" name="extra" tabindex="-1" autocomplete="off"></label></div>${hidden('id', o.id)}${hidden('ticket', o.ticket)}${doc.texts ? hidden('seal', o.seal ?? doc.seal) + hidden('said', JSON.stringify([doc.texts, { privacy: doc.privacyUrl, terms: doc.termsUrl }])) : ''}<div class="hf-foot"><button type="button" class="hf-back" hidden>${BACK}<span>Back</span></button><button type="submit" class="hf-button hf-send">${esc(c.button)}</button></div>${c.ends.map(e => `<template data-end="${esc(e.id)}">${endHtml(e, scored ? 'later' : undefined)}</template>`).join('')}</form>`
}

const TICK = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M19 7 10 17l-5-5'/%3E%3C/svg%3E\")"
const ARROW = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")"
const DAY = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M8 2v4M16 2v4M3 10h18'/%3E%3Crect x='3' y='4' width='18' height='18' rx='2'/%3E%3C/svg%3E\")"
export const FORM_CSS = `
.hf{--c:var(--site-primary,#2563eb);--on-c:var(--site-primary-foreground,#fff);--ink:var(--site-foreground,#18181b);--bg:var(--site-background,#fff);--card:var(--site-card,#fff);--soft:var(--site-muted-foreground,#5b5b66);--r:var(--site-radius,.625rem);--edge:color-mix(in oklab,var(--ink) 30%,var(--bg));--tint:color-mix(in oklab,var(--c) 9%,var(--card));--bad:color-mix(in oklab,#dc2626 82%,var(--ink));container-type:inline-size;position:relative;display:block;width:100%;max-width:44rem;margin:0 auto;padding:0;color:var(--ink);font-size:1rem;line-height:1.5;text-align:start}
[data-look=brand] .hf{--bad:color-mix(in oklab,#dc2626 30%,var(--ink))}
.hf-name{margin:0 0 1.25rem;font-family:var(--site-font-heading,inherit);font-size:1.375rem;font-weight:600;line-height:1.3;text-wrap:balance;overflow-wrap:anywhere}
.homou-body:has(>.hf-name){isolation:isolate}
.homou-body>.hf-name{position:sticky;top:0;z-index:2;margin:-2rem calc(-1*clamp(1.25rem,5vw,2.25rem)) 1rem;padding:1.125rem 4rem .875rem clamp(1.25rem,5vw,2.25rem);background:var(--site-background,#fff)}
.homou-body>.hf{scroll-margin-top:4.5rem}
.hf *,.hf *::before,.hf *::after{box-sizing:border-box}
.hf [hidden]{display:none!important}
.hf :where(h1,h2,h3,p,ul,fieldset,legend,button,input,textarea,select,progress){margin:0;padding:0;border:0;min-width:0}
.hf :where(button,input,textarea,select){font:inherit;color:inherit;letter-spacing:inherit}
.hf a{color:inherit;text-decoration:underline;text-underline-offset:.2em}
.hf :focus-visible{outline:2px solid var(--c);outline-offset:2px}
.hf-step:focus,.hf-end:focus{outline:0!important}
.hf-step+.hf-step{margin-top:2.5rem}
.hf-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:1.25rem 1rem}
.hf-field{grid-column:1/-1}
.hf-head{margin-bottom:1.5rem}
.hf-title{font-family:var(--site-font-heading,inherit);font-size:1.375rem;font-weight:600;line-height:1.3;text-wrap:balance;overflow-wrap:anywhere}
.hf-text{margin-top:.375rem;color:var(--soft)}.hf-text p+p,.hf-words p+p,.hf-end p+p{margin-top:.75rem}
.hf-heading{font-family:var(--site-font-heading,inherit);font-size:1.125rem;font-weight:600;line-height:1.35}
.hf-label{display:block;margin-bottom:.4375rem;font-weight:500;line-height:1.4;overflow-wrap:anywhere;float:none;width:auto}
.hf-opt{color:var(--soft);font-weight:400}
.hf-help{margin:-.1875rem 0 .5625rem;color:var(--soft);font-size:.875rem;line-height:1.45}
.hf-input{display:block;width:100%;min-height:3rem;padding:.6875rem .875rem;border:1px solid var(--edge);border-radius:calc(var(--r)*.9);background:var(--card);color:var(--ink);font-size:1rem;line-height:1.5;appearance:none;-webkit-appearance:none;transition:border-color .12s,box-shadow .12s}
.hf-input::placeholder{color:var(--soft);opacity:.75}
textarea.hf-input{min-height:7rem;resize:vertical}
.hf-input:focus{outline:0;border-color:var(--c);box-shadow:0 0 0 1px var(--c)}
.hf-input[aria-invalid=true]:not(:focus),.hf-field[aria-invalid=true] .hf-choice:not(:has(:checked)){border-color:var(--bad)}
.hf-input[type=date]{min-width:0}.hf-input[type=date]::-webkit-date-and-time-value{text-align:start}
.hf-input::-webkit-calendar-picker-indicator{width:1.125rem;height:1.125rem;padding:0;background:var(--soft);-webkit-mask:${DAY} center/contain no-repeat;mask:${DAY} center/contain no-repeat;cursor:pointer}
.hf-select{position:relative;display:block}.hf-select .hf-input{padding-inline-end:2.75rem;text-overflow:ellipsis;cursor:pointer}
.hf-select::after{content:"";position:absolute;inset-block:0;inset-inline-end:.875rem;width:1.25rem;background:var(--soft);-webkit-mask:${ARROW} center/contain no-repeat;mask:${ARROW} center/contain no-repeat;pointer-events:none}
.hf option{background:var(--card);color:var(--ink)}
.hf-bad{margin-top:.4375rem;color:var(--bad);font-size:.875rem;font-weight:500;line-height:1.4}
.hf-choices{display:grid;grid-template-columns:minmax(0,1fr);gap:.5rem}
.hf-choice{position:relative;display:flex;align-items:flex-start;gap:.75rem;min-height:3rem;padding:.6875rem .875rem;border:1px solid var(--edge);border-radius:calc(var(--r)*.9);background:var(--card);cursor:pointer;overflow-wrap:anywhere;transition:border-color .12s,background-color .12s;-webkit-tap-highlight-color:transparent}
.hf-choice>span{min-width:0;flex:1}
.hf-choice input,.hf-box input{appearance:none;-webkit-appearance:none;flex:none;width:1.25rem;height:1.25rem;margin-top:.125rem;border:1.5px solid var(--edge);border-radius:.3125rem;background:var(--card);cursor:pointer;transition:background-color .12s,border-color .12s}
.hf-choice input[type=radio]{border-radius:50%}
.hf-choice input:checked,.hf-box input:checked{border-color:var(--c);background:var(--c)}
.hf-choice input[type=radio]:checked{box-shadow:inset 0 0 0 .25rem var(--c),inset 0 0 0 1rem var(--on-c)}
.hf input[type=checkbox]::before{content:"";display:block;width:100%;height:100%;background:var(--on-c);-webkit-mask:${TICK} center/90% no-repeat;mask:${TICK} center/90% no-repeat;opacity:0}
.hf input[type=checkbox]:checked::before{opacity:1}
.hf-choice:has(:checked){border-color:var(--c);background:var(--tint);box-shadow:0 0 0 1px var(--c)}
.hf-choice:has(:focus-visible),.hf-step-on:has(:focus-visible),.hf-star:has(:focus-visible){outline:2px solid var(--c);outline-offset:2px}.hf-choice :focus-visible,.hf-step-on :focus-visible,.hf-star :focus-visible{outline:0}
.hf-pics{grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem}
.hf-pics .hf-pic{flex-wrap:wrap;align-content:flex-start;gap:.625rem;padding:.5rem .5rem .75rem}.hf-pic img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:calc(var(--r)*.65)}.hf-pic input{margin-inline-start:.25rem}
.hf-other{display:none;margin-top:.5rem}
.hf-field:has(input[value=other]:checked,option[value=other]:checked)>.hf-other{display:block}
.hf-stars{display:flex;flex-wrap:wrap;gap:.125rem;margin-inline-start:-.375rem}
.hf-star{position:relative;display:grid;place-items:center;width:2.75rem;height:2.75rem;border-radius:.5rem;color:var(--edge);cursor:pointer;-webkit-tap-highlight-color:transparent}
.hf-star input,.hf-step-on input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.hf-star svg{fill:transparent;transition:fill .12s,color .12s}
.hf-star:has(:checked),.hf-star:has(~.hf-star :checked){color:var(--c)}.hf-star:has(:checked) svg,.hf-star:has(~.hf-star :checked) svg{fill:currentColor}
.hf-scale{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:.375rem}.hf-of-few{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
.hf-step-on{position:relative;display:grid;place-items:center;height:2.875rem;border:1px solid var(--edge);border-radius:calc(var(--r)*.75);background:var(--card);font-weight:500;font-variant-numeric:tabular-nums;cursor:pointer;transition:background-color .12s,border-color .12s;-webkit-tap-highlight-color:transparent}
.hf-step-on:has(:checked){border-color:var(--c);background:var(--c);color:var(--on-c)}
.hf-ends{display:flex;justify-content:space-between;gap:1rem;margin-top:.5rem;color:var(--soft);font-size:.875rem}.hf-ends span:last-child{text-align:end}
.hf-address{display:grid;gap:.75rem}.hf-small{display:block;margin-bottom:.25rem;color:var(--soft);font-size:.875rem}
.hf-drop input{max-width:100%;padding:.25rem 0}.hf-drop ::file-selector-button{min-height:2.75rem;margin-inline-end:.75rem;padding:.5rem 1rem;border:1px solid var(--edge);border-radius:calc(var(--r)*.9);background:var(--card);color:var(--ink);font:inherit;font-weight:500;cursor:pointer}.hf-drop-say{display:none}
.hf-on .hf-drop{position:relative;display:grid;place-items:center;min-height:5.5rem;padding:1rem;border:1.5px dashed var(--edge);border-radius:var(--r);background:var(--card);text-align:center;transition:border-color .12s,background-color .12s}
.hf-on .hf-drop input{position:absolute;inset:0;width:100%;height:100%;padding:0;opacity:0;cursor:pointer}.hf-on .hf-drop:has(:focus-visible){outline:2px solid var(--c);outline-offset:2px}
.hf-on .hf-drop-say{display:block;color:var(--soft);font-size:.9375rem}.hf-drop-say b{color:var(--ink);font-weight:500;text-decoration:underline;text-underline-offset:.2em}
.hf-drop.hf-over{border-color:var(--c)!important;background:var(--tint)!important}
.hf-files{list-style:none}.hf-files li{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem .75rem;margin-top:.5rem;padding:.375rem .375rem .375rem .875rem;border:1px solid var(--edge);border-radius:calc(var(--r)*.9);background:var(--card);min-height:3rem}
.hf-file-name{flex:1;min-width:6rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hf-file-say{color:var(--soft);font-size:.875rem;font-variant-numeric:tabular-nums}.hf-files li.hf-wrong .hf-file-say{color:var(--bad)}
.hf-files button{min-width:2.75rem;min-height:2.25rem;padding:0 .625rem;border-radius:calc(var(--r)*.6);background:transparent;font-size:.875rem;font-weight:500;text-decoration:underline;text-underline-offset:.2em;cursor:pointer}
.hf progress{appearance:none;-webkit-appearance:none;display:block;width:100%;height:.375rem;border-radius:9px;overflow:hidden;background:color-mix(in oklab,var(--ink) 12%,var(--bg))}.hf progress::-webkit-progress-bar{background:transparent}.hf progress::-webkit-progress-value{border-radius:9px;background:var(--c);transition:width .2s}.hf progress::-moz-progress-bar{border-radius:9px;background:var(--c)}
.hf-files progress{flex-basis:100%;height:.25rem;margin-inline-end:.5rem;margin-bottom:.25rem}
.hf-box{display:flex;align-items:flex-start;gap:.75rem;min-height:2.75rem;padding:.375rem 0;cursor:pointer}.hf-box span{min-width:0;overflow-wrap:anywhere}
.hf-texts .hf-box{color:var(--soft);font-size:.8125rem;line-height:1.5}.hf-texts .hf-box+.hf-box{margin-top:.375rem}
.hf-image{display:block;max-width:100%;max-height:24rem;height:auto;border-radius:var(--r)}
.hf-line{height:0;margin:.25rem 0;border:0;border-top:1px solid color-mix(in oklab,var(--ink) 14%,var(--bg))}
.hf-trap{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);opacity:0}
.hf-foot{display:flex;align-items:center;gap:.75rem;margin-top:1.75rem}
.hf-button{display:inline-flex;align-items:center;justify-content:center;min-height:3rem;padding:.625rem 1.5rem;border-radius:var(--r);background:var(--c);color:var(--on-c)!important;font-weight:600;line-height:1.3;text-align:center;text-decoration:none!important;cursor:pointer;transition:opacity .12s;flex:1}
.hf-end .hf-button{flex:none}
.hf-button:disabled{opacity:.6;cursor:default}
.hf-back{display:inline-flex;align-items:center;gap:.25rem;min-height:3rem;padding:.625rem .875rem .625rem .5rem;border-radius:var(--r);background:transparent;color:var(--soft);font-weight:500;cursor:pointer}[dir=rtl] .hf-back svg{transform:scaleX(-1)}
.hf-alert{margin-bottom:1.25rem;padding:.75rem 1rem;border:1px solid var(--bad);border-radius:calc(var(--r)*.9);color:var(--bad);font-weight:500}
.hf-progress{height:.25rem;margin-bottom:2rem;border-radius:9px;background:color-mix(in oklab,var(--ink) 12%,var(--bg));overflow:hidden}.hf-progress i{display:block;width:0;height:100%;border-radius:9px;background:var(--c);transition:width .25s ease-out}
.hf-end{display:flex;flex-direction:column;align-items:flex-start;gap:.875rem;padding:.5rem 0;color:var(--soft);overflow-wrap:anywhere}.hf-end .hf-title{color:var(--ink)}.hf-end p+p{margin-top:0}
.hf-mark{display:grid;place-items:center;width:3rem;height:3rem;border-radius:50%;background:var(--tint);color:var(--c)}
.hf-score{width:100%;max-width:20rem}.hf-score p{margin-bottom:.5rem;font-variant-numeric:tabular-nums}.hf-score strong{color:var(--ink);font-family:var(--site-font-heading,inherit);font-size:2.5rem;font-weight:600;line-height:1.1}
.hf-on.hf-one .hf-field>.hf-label{margin-bottom:.875rem;font-size:1.375rem;font-weight:600;line-height:1.3;text-wrap:balance}.hf-on.hf-one .hf-half>.hf-label{margin-bottom:.4375rem;font-size:1rem;font-weight:500}
.hf-on.hf-one .hf-help{margin:-.5rem 0 1rem;font-size:1rem}.hf-on.hf-one .hf-label .hf-opt{font-size:.9375rem;font-weight:400}.hf-on.hf-one .hf-texts>.hf-label{margin-bottom:.4375rem;font-size:1rem;font-weight:500}
.hf-on.hf-one .hf-steps{min-height:12rem}
.hf-on .hf-step+.hf-step{margin-top:0}
.hf-in .hf-steps{animation:hf-in .2s ease-out}
@keyframes hf-in{from{opacity:0;transform:translateY(.5rem)}}
@keyframes hf-wait{from,to{max-height:0;margin:0;opacity:0;overflow:hidden}}
@media (scripting:enabled){.hf-many:not(.hf-on) .hf-step~.hf-step{animation:hf-wait 3s}}
.hf-inside .hf-field:is([data-type=name],[data-type=first_name],[data-type=last_name],[data-type=email],[data-type=phone],[data-type=company],[data-type=website],[data-type=text],[data-type=longtext],[data-type=number],[data-type=select],[data-type=date]){position:relative}
.hf-inside:not(.hf-one) .hf-field:is([data-type=name],[data-type=first_name],[data-type=last_name],[data-type=email],[data-type=phone],[data-type=company],[data-type=website],[data-type=text],[data-type=longtext],[data-type=number],[data-type=select],[data-type=date]):not(:has(>.hf-help))>.hf-label{position:absolute;z-index:1;top:.4375rem;inset-inline:.9375rem;margin:0;color:var(--soft);font-size:.75rem;font-weight:400;line-height:1.3;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:top .12s,font-size .12s}
.hf-inside:not(.hf-one) .hf-field:not(:has(>.hf-help)):has(>.hf-label+.hf-input:not([type=date]))>.hf-input,.hf-inside:not(.hf-one) .hf-field:not(:has(>.hf-help)) :is(.hf-select>.hf-input,[type=date]){min-height:3.5rem;padding-top:1.375rem;padding-bottom:.375rem}
.hf-inside:not(.hf-one) .hf-field:not(:has(>.hf-help)):is(:has(>.hf-input:not(.hf-other):placeholder-shown:not(:focus)),:has(.hf-select option[value=""]:checked))>.hf-label{top:1.0625rem;font-size:1rem}
.hf-inside:not(.hf-one) .hf-field:not(:has(>.hf-help))>.hf-input:not(:focus,.hf-other)::placeholder{color:transparent}
@container (min-width:28rem){
.hf-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.hf-half{grid-column:auto}.hf-two{grid-template-columns:repeat(2,minmax(0,1fr))}.hf-pics{grid-template-columns:repeat(3,minmax(0,1fr))}
.hf-of-many{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
.hf-address{grid-template-columns:2fr 1fr 1fr}.hf-part:first-child{grid-column:1/-1}
.hf-button{flex:none}.hf-on.hf-many .hf-foot{justify-content:space-between}.hf-on.hf-many .hf-send{margin-inline-start:auto}}
@media (hover:hover){.hf-choice:hover:not(:has(:checked)),.hf-step-on:hover:not(:has(:checked)),.hf-input:hover:not(:focus,[aria-invalid=true]){border-color:color-mix(in oklab,var(--ink) 55%,var(--bg))}.hf-button:hover:not(:disabled){opacity:.9}.hf-back:hover,.hf-files button:hover{color:var(--ink)}.hf-stars:hover .hf-star:has(~.hf-star:hover),.hf-star:hover{color:var(--c)}}
@media (prefers-reduced-motion:reduce){.hf *{animation-duration:.01ms!important;transition:none!important}.hf-in .hf-steps{animation:none}}
@media (forced-colors:active){.hf-choice input,.hf-box input{appearance:auto;-webkit-appearance:auto}.hf input[type=checkbox]::before{display:none}.hf-step-on:has(:checked),.hf-choice:has(:checked){outline:3px solid Highlight}.hf-button{border:1px solid}}
`
