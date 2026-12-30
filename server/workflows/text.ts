import { getPath } from '../../shared/conditions.ts'
import { AppError } from '../lib/errors.ts'
import { render } from '../lib/merge.ts'
import { fence, inline } from '../ai/voice.ts'
import { taggedKnowledge } from '../services/knowledge.ts'

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
/** Applies `fn` to every piece of text inside a value. */
export const mapText = (v: unknown, fn: (text: string) => string): any =>
  typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map(x => mapText(x, fn)) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapText(x, fn)])) : v
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\n/g, '<br>')

/** For emails: whatever a tag puts in shows up as text, never as markup. */
export const renderHtml = (template: string, ctx: Record<string, any>) => render(template, mapText(ctx, escapeHtml))
export const KNOWLEDGE_TAG = /\{\{\s*knowledge\.(\w+)/g
const NEAR = 200
/** For AI: text that came from outside is marked as such, so a customer cannot give Claude orders through a merge tag. */
export function renderPrompt(template: string | undefined, ctx: Record<string, any>) {
  const who = ctx.contact.name || 'the contact'
  const one = (t: string) => inline(t, 2_000), steps = Object.fromEntries(Object.entries(ctx.steps as Record<string, Record<string, unknown>>).map(([id, out]) => [id, id.startsWith('ai_research') && typeof out.text === 'string' ? { ...out, text: out.text && fence('what AI found on the web', out.text, 10_000) } : /^ai_(write|decide|agent)/.test(id) ? out : { ...mapText(out, one), ...(typeof out.body === 'string' && { body: fence('a reply', out.body, 10_000) }) }]))
  const filled = {
    ...ctx, steps, ...Object.fromEntries(['contact', 'company', 'opportunity', 'appointment', 'lead'].map(k => [k, mapText(ctx[k], one)])),
    form: { ...mapText(ctx.form, one), answers: ctx.form?.answers && fence('answers in a form', ctx.form.answers, 10_000) },
    message: { ...ctx.message, body: ctx.message.body && fence(who, ctx.message.body, 10_000), subject: ctx.message.subject && inline(ctx.message.subject) },
  }
  const around = (at: number) => render(template!.slice(Math.max(0, at - NEAR), at + NEAR), filled)
  const knowledge = Object.fromEntries([...(template ?? '').matchAll(KNOWLEDGE_TAG)].map(m => [m[1], taggedKnowledge(m[1], around(m.index))]))
  return render(template, { ...filled, knowledge }).trim()
}

const ONE_TAG = /^\s*\{\{\s*([\w.-]+)\s*\}\}\s*$/
/** The value itself when the setting is a single merge tag, so dates and numbers are not turned into text first. */
export function rawValue(template: string | undefined, ctx: Record<string, any>): unknown {
  const tag = ONE_TAG.exec(template ?? '')
  const value = tag ? getPath(ctx, tag[1]) : undefined
  return typeof value === 'number' || typeof value === 'boolean' || isObject(value) || Array.isArray(value) ? value : render(template, ctx)
}
/** "$1,200" and "1200" are the same number. Blank counts as nothing yet, so "add 1" works on an empty field. */
export function toNumber(value: unknown): number {
  if (typeof value === 'number') return value
  const text = String(value ?? '').trim()
  const n = Number(text.replace(/[$€£,%\s]/g, ''))
  if (Number.isNaN(n)) throw new AppError(`"${text}" is not a number`)
  return n
}
