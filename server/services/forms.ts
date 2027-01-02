import { createHash, createHmac } from 'node:crypto'
import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { z } from 'zod'
import { formHtmlPage } from '../../cloud/form-page.ts'
import { ADDRESS, asks, fieldsIn, formProblems, inWords, questionsIn, SAVES, sayAnswer, screensOf, withTexts } from '../../shared/form-kit/rules.ts'
import { START, TEMPLATES, templateOf } from '../../shared/form-kit/templates.ts'
import { DEFAULT_FORM_SETTINGS, FORM_WORDS, type FieldType, type Form, type FormAnswer, type FormAnswerRow, type FormContent, type FormDoc, type FormEvent, type FormField, type FormKind, type FormRow, type FormSettings, type FormStats, type FormView } from '../../shared/forms.ts'
import { addDay, ALL_TIME, DEFAULT_RANGE, resolveRange } from '../../shared/metrics.ts'
import type { ContactView, CustomField, WorkflowRun } from '../../shared/types.ts'
import { aiCallConsentText, consentTexts } from '../../shared/widget.ts'
import { contacts, db, formAnswers, forms, sitePages, sites, withDeleted } from '../db/index.ts'
import { asSeen, changed, emit, onTopics, runAs } from '../lib/bus.ts'
import { AppError, needs, notFound } from '../lib/errors.ts'
import { checked } from '../lib/http.ts'
import { normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { onPulled, onPush, sources } from '../providers/cloud-hooks.ts'
import { askPage, PageError, type Keys, type Place } from '../providers/cloud-setup.ts'
import { cloudReady, cloudUrl, queuePush, signKey } from '../providers/cloud.ts'
import { setFields } from '../workflows/fields.ts'
import { logActivity, notify } from './activity.ts'
import { noteAiCallAsked, noteAsked } from './consent.ts'
import { createContact, updateContact, type ContactInput } from './contacts.ts'
import { createField, listFields } from './fields.ts'
import { saveFile } from './files.ts'
import { mailAnswer, mailsAnswers } from './notices.ts'
import { createOpportunity, listOpportunities } from './opportunities.ts'
import { formCounts } from './site-stats.ts'
import { addTag, listTags } from './tags.ts'
import { anybody, comeBack, isDeleted } from './trash.ts'
import { bookingConsent, consentLinks, widgetSettings } from './widget.ts'

type Row = typeof forms.$inferSelect
const PICTURE = /^(data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*|https:\/\/\S+|\/\S+)?$/
const id = z.string().regex(/^[\w-]{1,40}$/, 'One of the parts has an odd name'), words = (max: number) => z.string().max(max, 'This text is too long'), picture = z.string().max(200_000, 'This picture is too big').regex(PICTURE, 'Use a JPG, PNG, WebP or GIF picture')
const link = z.string().trim().max(2_000).transform(v => (/^[\w-]+(\.[\w-]+)+/.test(v) ? `https://${v}` : v)).refine(v => !v || /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(v), 'Type a web address such as example.com')
const TYPES = ['name', 'first_name', 'last_name', 'email', 'phone', 'company', 'address', 'website', 'text', 'longtext', 'number', 'date', 'select', 'choice', 'choices', 'yesno', 'rating', 'scale', 'file', 'consent', 'accept', 'hidden', 'heading', 'words', 'image', 'line'] as const satisfies readonly FieldType[]
const rule = z.object({ match: z.enum(['all', 'any']), when: z.array(z.object({ field: z.string().max(40), op: z.enum(['is', 'is_not', 'has', 'filled', 'empty', 'more', 'less']), value: words(300) })).max(20) })
const field = z.object({
  id, type: z.enum(TYPES), label: words(5_000), help: words(1_000).optional(), placeholder: words(200).optional(), required: z.boolean().optional(), half: z.boolean().optional(),
  options: z.array(z.object({ id, label: words(300), image: picture.optional(), points: z.number().min(-1_000).max(1_000).optional(), end: z.string().max(40).optional() })).max(200).optional(), other: z.boolean().optional(), min: z.number().optional(), max: z.number().optional(), from: words(100).optional(), to: words(100).optional(),
  value: words(500).optional(), param: words(60).optional(), accept: z.enum(['any', 'pictures', 'documents']).optional(), many: z.boolean().optional(), src: picture.optional(), aiCalls: z.boolean().optional(), saveTo: words(100).optional(), showIf: rule.nullish(),
}).superRefine(({ type, min, max }, ctx) => { if ((type === 'rating' || type === 'scale') && (max ?? 5) - (min ?? 0) > 20) ctx.addIssue({ code: 'custom', message: 'A scale can have up to 20 steps' }) })
export const contentInput = z.object({
  steps: z.array(z.object({ id, title: words(300).optional(), text: words(2_000).optional(), fields: z.array(field).max(100), showIf: rule.nullish(), jumps: z.array(z.object({ rule, to: z.string().max(40) })).max(20).optional() })).min(1, 'A form needs at least one step').max(50),
  one: z.boolean(), button: words(60).transform(v => v.trim() || 'Send'),
  ends: z.array(z.object({ id, title: words(300), text: words(3_000), image: picture.optional(), button: z.object({ label: words(60), url: link }).optional(), redirect: link.optional(), from: z.number().optional(), to: z.number().optional(), notFit: z.boolean().optional() })).max(30), by: z.enum(['points', 'picks']).optional(),
  look: z.object({ color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Pick a color'), corners: z.enum(['sharp', 'soft', 'round']), theme: z.enum(['light', 'dark', 'auto']), labels: z.enum(['above', 'inside']) }),
  progress: z.boolean(), showScore: z.boolean(),
}).superRefine((c, ctx) => {
  const ids = [...c.steps, ...c.steps.flatMap(s => s.fields), ...c.ends].map(x => x.id)
  if (new Set(ids).size < ids.length) ctx.addIssue({ code: 'custom', message: 'Two parts of the form have the same name' })
  if (JSON.stringify(c).length > 400_000) ctx.addIssue({ code: 'custom', message: 'This form is too big. Use fewer or smaller pictures' })
})
const settingsInput = z.object({
  tagIds: z.array(z.string()).max(50), notify: z.boolean(), email: z.boolean(), newDeal: z.object({ pipelineId: z.string(), stageId: z.string() }).nullable(), closesAt: z.number().int().nullable(), limit: z.number().int().min(1).max(1_000_000).nullable(), closedText: words(500).transform(v => v.trim() || DEFAULT_FORM_SETTINGS.closedText), once: z.boolean(),
}).partial()
const kind = z.enum(['form', 'survey', 'quiz'])
export const formInput = z.object({ kind, template: z.string().max(60).optional(), name: z.string().trim().max(200).optional(), content: contentInput.optional() })
export const formPatch = z.object({ name: z.string().trim().min(1, 'Give it a name').max(200), content: contentInput, settings: settingsInput }).partial()
export const writeInput = z.object({ ask: z.string().trim().min(3, 'Say what the form is for').max(4_000), kind })

const rowOf = (formId: string): Row => { const row = db.select().from(forms).where(and(eq(forms.id, formId), isNull(forms.deletedAt))).get(); if (!row) throw notFound('Form'); return row }
const settingsOf = (row: Row): FormSettings => ({ ...DEFAULT_FORM_SETTINGS, ...row.settings })
const isChanged = (row: Row) => !!row.live && JSON.stringify(row.live.content) !== JSON.stringify(row.content)
const urlOf = (row: Row) => { const page = cloudUrl(); return page && row.live ? `${page}/f/${row.id}` : null }
const on = (column: SQLiteColumn, formId: string) => sql`instr(${column}, ${formId}) > 0`
const sitesWith = (formId: string) => db.select({ id: sites.id, name: sites.name }).from(sites).where(and(isNull(sites.deletedAt), sql`(${on(sites.header, formId)} or ${on(sites.footer, formId)} or exists (select 1 from ${sitePages} where ${sitePages.siteId} = ${sites.id} and ${on(sitePages.html, formId)}))`)).all()
const countOf = (formId: string) => db.select({ n: sql<number>`count(*)`, last: sql<number | null>`max(${formAnswers.createdAt})` }).from(formAnswers).where(eq(formAnswers.formId, formId)).get()!

export const listForms = (): FormRow[] => db.select().from(forms).where(isNull(forms.deletedAt)).orderBy(desc(forms.updatedAt)).all().map(row => {
  const { n, last } = countOf(row.id)
  return { id: row.id, name: row.name, kind: row.kind, createdAt: row.createdAt, updatedAt: row.updatedAt, live: !!row.live, changed: isChanged(row), answers: n, lastAt: last, url: urlOf(row), sites: sitesWith(row.id), ends: (row.live?.content ?? row.content).ends.map(({ id, title }) => ({ id, title })) }
})
export function getForm(formId: string): FormView {
  const row = rowOf(formId), url = urlOf(row), { deletedAt: _, ...form } = row
  return {
    ...form, settings: settingsOf(row), changed: isChanged(row), url, answers: asSeen(() => countOf(formId)).n, sites: sitesWith(formId),
    embed: url && `<script src="${url}/embed.js" async></script>`, popup: url && `<a href="${url}" data-form="${formId}">${row.kind === 'quiz' ? 'Start the quiz' : row.name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</a>\n<script src="${url}/popup.js" async></script>`,
  }
}
const nameFor = (wanted: string) => { const taken = new Set(db.select({ name: forms.name }).from(forms).where(isNull(forms.deletedAt)).all().map(f => f.name.toLowerCase())); let name = wanted; for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${wanted} ${i}`; return name }

function ownEnds(content: FormContent): FormContent {
  const ids = new Map(content.ends.map(e => [e.id, `e${crypto.randomUUID().slice(0, 8)}`]))
  return { ...content, ends: content.ends.map(e => ({ ...e, id: ids.get(e.id)! })), steps: content.steps.map(s => ({ ...s, ...(s.jumps && { jumps: s.jumps.map(j => ({ ...j, to: ids.get(j.to) ?? j.to })) }), fields: s.fields.map(f => (f.options?.some(o => o.end) ? { ...f, options: f.options.map(o => ({ ...o, ...(o.end && { end: ids.get(o.end) }) })) } : f)) })) }
}
export function makeForm({ kind, template, name, content }: z.infer<typeof formInput>): FormView {
  const from = template ? templateOf(template) : undefined
  if (template && !from) throw notFound('Template')
  const used = content ? checked(contentInput, content) : ownEnds(from?.content ?? START[kind]), look = { ...used.look, ...(!content && getSetting('widget') ? { color: widgetSettings().color } : {}) }
  const row = db.insert(forms).values({ kind: from?.kind ?? kind, name: nameFor(name || from?.name || `New ${FORM_WORDS[kind].one}`), content: asFields({ ...used, look }), settings: DEFAULT_FORM_SETTINGS }).returning().get()
  watch(row.id)
  changed('forms')
  return getForm(row.id)
}
export function copyForm(formId: string): FormView {
  const { name, kind, content, settings } = rowOf(formId), row = db.insert(forms).values({ kind, name: nameFor(`${name} copy`), content: ownEnds(content), settings }).returning().get()
  watch(row.id)
  changed('forms')
  return getForm(row.id)
}
export function updateForm(formId: string, { name, content, settings }: z.infer<typeof formPatch>): FormView {
  const row = rowOf(formId)
  db.update(forms).set({ ...(name && { name }), ...(content && { content: asFields(content) }), ...(settings && { settings: { ...settingsOf(row), ...settings } }) }).where(eq(forms.id, formId)).run()
  changed('forms')
  if (settings && row.live) queuePush()
  return getForm(formId)
}
const KINDS: Partial<Record<FieldType, CustomField['type']>> = { longtext: 'longtext', number: 'number', rating: 'number', scale: 'number', date: 'date', select: 'select', choice: 'select', choices: 'multiselect', yesno: 'checkbox', accept: 'checkbox', website: 'url', email: 'email', phone: 'phone' }
function asFields(content: FormContent): FormContent {
  if (!fieldsIn(content).some(f => f.saveTo === 'new')) return content
  const make = (f: FormField) => {
    const name = f.label.trim().replace(/[?:.]+$/, '').slice(0, 80) || 'Answer', type = f.other && f.type !== 'choices' ? 'text' : KINDS[f.type] ?? 'text'
    const known = listFields('contact').find(c => c.name.toLowerCase() === name.toLowerCase())
    try { return `contact.${(known ?? createField({ object: 'contact', name, type, options: type === 'select' || type === 'multiselect' ? (f.options ?? []).map(o => o.label).filter(Boolean) : [] })).key}` } catch (err) { if (err instanceof AppError) return undefined; throw err }
  }
  return { ...content, steps: content.steps.map(s => ({ ...s, fields: s.fields.map(f => (f.saveTo === 'new' ? { ...f, saveTo: make(f) } : f)) })) }
}
export function publishForm(formId: string): FormView {
  const row = rowOf(formId), problem = formProblems(row.content, row.kind).find(p => p.unfilled !== 'warn')
  if (problem) throw new AppError(problem.text, { code: 'not_ready', data: problem })
  if (!cloudReady()) throw needs('form_links')
  db.update(forms).set({ live: { at: Date.now(), content: row.content } }).where(eq(forms.id, formId)).run()
  withLegal(formDoc(formId))
  changed('forms')
  queuePush()
  return getForm(formId)
}
function setAway(formId: string, values: Partial<Row>) {
  db.update(forms).set(values).where(eq(forms.id, formId)).run()
  changed('forms')
  queuePush()
}
export function formOffline(formId: string): FormView { rowOf(formId); setAway(formId, { live: null }); return getForm(formId) }
export function deleteForm(formId: string) { rowOf(formId); setAway(formId, { deletedAt: Date.now() }) }
export function bringBackForm(formId: string): FormView {
  if (!db.select({ id: forms.id }).from(forms).where(eq(forms.id, formId)).get()) throw notFound('Form')
  setAway(formId, { deletedAt: null })
  return getForm(formId)
}

export type Links = { privacy: string; terms: string }
const legalName = () => widgetSettings().legalName || getAccount().businessName
function textsFor(content: FormContent) {
  const consent = fieldsIn(content).find(f => f.type === 'consent'), wantAi = !!consent?.aiCalls
  const { topics, offers, extra } = widgetSettings(), { ownerEmail, ownerPhone } = getAccount(), legal = legalName()
  const base = bookingConsent()?.texts ?? (legal && (ownerEmail || ownerPhone) && consent ? consentTexts({ legal, topics, offers, extra }) : null)
  return base ? (wantAi ? { ...base, aiCalls: aiCallConsentText({ legal, extra }) } : base) : null
}
export function sealFor(texts: NonNullable<FormDoc['texts']>, { privacy, terms }: Links) {
  const key = signKey()
  return key ? createHmac('sha256', key).update(`said ${JSON.stringify(texts.aiCalls ? [texts.info, texts.marketing, texts.aiCalls, privacy, terms] : [texts.info, texts.marketing, privacy, terms])}`).digest().subarray(0, 15).toString('base64url') : ''
}
function docOf(row: Row, given: FormContent, links: Links = consentLinks()): FormDoc {
  const { closesAt, limit, closedText, once } = settingsOf(row), { businessName, ownerName } = getAccount(), all = textsFor(given), content = withTexts(given, !!all), texts = fieldsIn(content).some(f => f.type === 'consent') ? all : null
  const taken = limit ? withDeleted(() => countOf(row.id).n) : undefined, over = (closesAt && closesAt <= Date.now()) || (limit && taken! >= limit)
  return {
    id: row.id, name: row.name, kind: row.kind, content, business: businessName || ownerName, legal: legalName(), texts, privacyUrl: links.privacy, termsUrl: links.terms, closed: over ? closedText : '', closedText, closesAt, limit, taken, once, seal: texts ? sealFor(texts, links) : '',
    rev: createHash('sha256').update(JSON.stringify([content, texts, links])).digest('hex').slice(0, 12),
  }
}
const known = (formId: string) => db.select().from(forms).where(and(eq(forms.id, formId), isNull(forms.deletedAt))).get()
export function formDoc(formId: string, links?: Links): FormDoc | null {
  const row = known(formId)
  return row?.live ? docOf(row, row.live.content, links) : null
}
export const draftDoc = (formId: string, links?: Links): FormDoc | null => { const row = known(formId); return row ? { ...docOf(row, row.content, links), closed: '' } : null }
export function previewForm(formId: string, nonce: string, { theme, show }: { theme?: 'light' | 'dark' | 'auto'; show?: string }) {
  const doc = draftDoc(formId)
  if (!doc) throw notFound('Form')
  return formHtmlPage({ ...doc, content: { ...doc.content, look: { ...doc.content.look, theme: theme ?? doc.content.look.theme } } }, { api: '', nonce, preview: true, show })
}

function withLegal(doc: FormDoc | null) {
  const widget = getSetting<{ since?: number }>('widget')
  if (doc?.texts && !widget?.since) setSetting('widget', { ...widget, since: Date.now() })
  return doc
}
function watch(formId: string) {
  const key = `form:${formId}`
  if (!sources.has(key)) onPush(key, () => withLegal(formDoc(formId)))
}

const place = (page: string) => (URL.canParse(page) ? `${new URL(page).hostname.replace(/^www\./, '')}${new URL(page).pathname.replace(/\/$/, '')}` : '')
const quietly = (job: () => void) => { try { job(); return true } catch (err) { if (!(err instanceof AppError)) throw err; return false } }
type Person = { name: string; first: string; last: string; email: string | null; phone: string | null; timezone: string; source: string }
function personOf(p: Person, formName: string): ContactView | null {
  const { email, phone, timezone } = p, called: ContactInput = p.first || p.last ? { firstName: p.first, lastName: p.last } : { name: p.name }
  if (!email && !phone) return null
  const before = (email && anybody({ email })) || (phone && anybody({ phone })) || null, found = before && comeBack(before.id, `They filled in "${formName}"`)
  if (!found) return createContact({ ...called, email, phone, type: 'lead', source: p.source, timezone: timezone || null })
  const patch: ContactInput = {}
  if (found.type === 'cold' || found.type === 'other') patch.type = 'lead'
  if (!found.firstName && !found.lastName && (p.first || p.last || p.name)) Object.assign(patch, called)
  if (!found.timezone && timezone) patch.timezone = timezone
  if (email && !found.email) patch.email = email
  if (phone && !anybody({ phone })) { if (found.phone) patch.additionalPhones = [...found.additionalPhones, phone]; else patch.phone = phone }
  else if (email && found.email && !anybody({ email })) patch.additionalEmails = [...found.additionalEmails, email]
  return Object.keys(patch).length ? updateContact(found.id, patch) : found
}
const OWN = ['contact.name', 'contact.first_name', 'contact.last_name', 'contact.email', 'contact.phone']
const BLANK: Record<string, (c: ContactView) => unknown> = {
  'contact.company_name': c => c.companyId, 'contact.website': c => c.website, 'contact.address1': c => c.address1, 'contact.city': c => c.city, 'contact.state': c => c.state, 'contact.postal_code': c => c.postalCode, 'contact.country': c => c.country,
  'contact.job_title': c => c.jobTitle, 'contact.source': c => c.source, 'contact.date_of_birth': c => c.dateOfBirth, 'contact.timezone': c => c.timezone, 'contact.type': c => c.type,
}
function saveAnswers(contact: ContactView, fields: FormField[], answers: FormEvent['answers']) {
  const own = listFields('contact'), values: Record<string, unknown> = {}, save = (v: typeof values) => { setFields({ contactId: contact.id } as WorkflowRun, v) }
  for (const f of fields) {
    const given = answers[f.id], path = f.saveTo ?? SAVES[f.type]
    if (given === undefined) continue
    if (f.type === 'address' && !path) { if (!contact.address1 && !contact.city) ADDRESS.forEach((p, i) => { if (given[i]) values[p] = given[i] }) }
    else if (path?.startsWith('contact.') && !OWN.includes(path) && !BLANK[path]?.(contact)) {
      const said = inWords(f, given), many = f.type === 'choices' ? own.find(c => `contact.${c.key}` === path && c.type === 'multiselect') : undefined
      values[path] = many ? [said].flat().filter(v => many.options.includes(v)) : said
    }
  }
  if (Object.keys(values).length && !quietly(() => save(values))) for (const [path, value] of Object.entries(values)) quietly(() => save({ [path]: value }))
}

async function bringFile(fileId: string): Promise<Buffer | null> {
  const at = getSetting<Keys & Place>('cloud')
  if (!at?.url) return null
  const parts: Buffer[] = []
  try {
    for (let n = 0, all = 1; n < all; n++) {
      const { data, pieces } = await askPage<{ data: string; pieces: number }>(at, at, `/sync/form-file?id=${encodeURIComponent(fileId)}&n=${n}`)
      parts.push(Buffer.from(data, 'base64'))
      all = pieces
    }
    return Buffer.concat(parts)
  } catch (err) { if (err instanceof PageError && err.status === 404) return null; throw err }
}
const letFilesGo = async (ids: string[]) => { const at = getSetting<Keys & Place>('cloud'); if (at?.url && ids.length) await askPage(at, at, '/sync/form-file', { done: ids }).catch(() => {}) }

export async function takeForm(e: FormEvent, at: number) {
  const row = db.select().from(forms).where(eq(forms.id, e.formId)).get(), fileIds = e.files.map(f => f.id)
  if (!row || withDeleted(() => db.select({ id: formAnswers.id }).from(formAnswers).where(eq(formAnswers.id, e.id)).get())) return letFilesGo(fileIds)
  const files = new Map<string, Buffer>()
  for (const f of e.files) { const data = await bringFile(f.id); if (data) files.set(f.id, data) }
  runAs({ actor: 'contact', depth: 0 }, () => db.transaction(() => { take(row, e, at, files) }))
  await letFilesGo(fileIds)
  if (settingsOf(row).limit) queuePush()
}
function take(row: Row, e: FormEvent, at: number, files: Map<string, Buffer>) {
  const settings = settingsOf(row), live = row.live?.content ?? row.content, asked = new Map([...questionsIn(row.content), ...questionsIn(live)].map(f => [f.id, f]))
  const order = questionsIn(live).map(f => f.id), given = Object.keys(e.answers).sort((a, b) => order.indexOf(a) - order.indexOf(b)), fields = given.map(k => asked.get(k)).filter(f => !!f)
  const first = (type: FieldType, path: string) => { const f = fields.find(f => f.type === type) ?? fields.find(f => f.saveTo === path); return f ? String([e.answers[f.id]].flat()[0]) : '' }
  const email = normalizeEmail(first('email', 'contact.email')), phone = normalizePhone(first('phone', 'contact.phone')), had = phone ? anybody({ phone }) : null, knew = had && !isDeleted(had.id) ? had : null
  const told = fields.find(f => f.saveTo === 'contact.source'), source = told ? String(inWords(told, e.answers[told.id])) : e.visit?.source && e.visit.source !== 'Direct' ? e.visit.source : 'Website form', end = live.ends.find(x => x.id === e.end), result = end?.title || null
  const contact = personOf({ name: first('name', 'contact.name'), first: first('first_name', 'contact.first_name'), last: first('last_name', 'contact.last_name'), email, phone, timezone: e.timezone, source }, row.name)

  const saved = e.files.flatMap(f => { const data = files.get(f.id); return data ? [{ field: f.field, ...saveFile({ name: f.name, mime: f.mime, data, ...(contact ? { contactId: contact.id } : { folder: 'Form answers' }) }) }] : [] })
  const answers = given.map((k): FormAnswer => {
    const f = asked.get(k), label = f?.label || 'A question from before'
    if (f?.type === 'file') return { field: k, label, type: 'file', value: '', files: saved.filter(s => s.field === k).map(({ id, name, size, mime }) => ({ id, name, size, mime })) }
    return { field: k, label, type: f?.type ?? 'text', value: f ? inWords(f, e.answers[k]) : e.answers[k] }
  })
  if (phone && e.agreed) {
    const consentId = fieldsIn(live).find(f => f.type === 'consent')?.id ?? 'texts'
    const added: FormAnswer[] = [{ field: consentId, label: 'May text', type: 'consent', value: e.agreed.info ? `Yes, answers${e.agreed.marketing ? ', reminders and offers' : ' and reminders'}` : e.agreed.marketing ? 'Yes, offers' : 'No' }]
    if (e.agreed.texts.aiCalls) added.push({ field: `${consentId}_ai_calls`, label: 'May make AI calls', type: 'consent', value: e.agreed.aiCalls ? 'Yes' : 'No' })
    answers.splice(answers.findIndex(a => a.type === 'phone') + 1, 0, ...added)
  }
  db.insert(formAnswers).values({ id: e.id, formId: row.id, contactId: contact?.id ?? null, answers, score: e.score, result: live.ends.length > 1 ? result : null, visit: e.visit, createdAt: at }).run()

  const page = e.visit?.page ?? '', said = answers.filter(a => a.type !== 'consent').map(a => ({ label: a.label, value: sayAnswer(a), long: a.type === 'longtext' })).filter(a => a.value), graded = [e.score !== null && `Score ${e.score}`, live.ends.length > 1 && result].filter(Boolean).join(', ')
  if (contact) {
    saveAnswers(contact, fields, e.answers)
    if (phone && e.agreed) {
      noteAsked(contact.id, knew?.id, e.agreed, { at, how: 'form', phone, page })
      if (e.agreed.texts.aiCalls) noteAiCallAsked(contact.id, knew?.id, e.agreed, { at, how: 'form', phone, page })
    }
    logActivity({ type: 'form_answer', title: `Filled in "${row.name}"${place(page) && ` on ${place(page)}`}`, contactId: contact.id, createdAt: at, meta: { formId: row.id, answerId: e.id, answers: said.map(({ label, value }) => ({ label, value })), ...(graded && { result: graded }), preview: said.map(a => `${a.label}: ${a.value}`).join('\n').slice(0, 1_000) } })
    for (const t of listTags()) if (settings.tagIds.includes(t.id)) addTag(contact.id, t.id)
    const deal = !end?.notFit && settings.newDeal
    if (deal && !listOpportunities({ contactId: contact.id, pipelineId: deal.pipelineId, status: 'open' }).length) quietly(() => { createOpportunity({ contactId: contact.id, ...deal, source: row.name }) })
  }
  const link = `/forms/${row.id}?tab=answers&answer=${e.id}`
  if (settings.notify) {
    const who = contact?.name ?? (first('name', 'contact.name') || 'Somebody'), body = [graded, ...said.filter(a => !fields.some(f => f.label === a.label && f.type in SAVES)).sort((a, b) => Number(b.long) - Number(a.long)).slice(0, 3).map(a => `${a.label.replace(/[:?]+$/, '')}: ${a.value.replace(/\s+/g, ' ').slice(0, 160)}`)].filter(Boolean).reduce<string>((all, part) => (all ? `${all}${/[.!?]$/.test(all) ? ' ' : '. '}${part}` : String(part)), '')
    notify(`${who} filled in "${row.name}"`, { body, link, who, group: 'forms', kind: 'message', about: contact?.id ?? e.id, to: contact?.assignedId ? [contact.assignedId] : { kind: 'everyone' } })
  }
  if (mailsAnswers(settings.email)) mailAnswer(e.id, link)
  changed('form-answers', 'forms')
  const text = said.map(a => `${a.label}: ${a.value}`).join('\n')
  emit('form.submitted', { contactId: contact?.id, data: { formId: row.id, answerId: e.id, score: e.score, result, end: e.end, page, snapshot: { form: { name: row.name, answers: text, result: result ?? '', score: e.score ?? '', page } } } })
}
onPulled<FormEvent>('form', item => takeForm(item.data, item.at))

const PAGE = 50
const nameOfThem = sql<string | null>`coalesce(nullif(trim(${contacts.firstName} || ' ' || ${contacts.lastName}), ''), ${contacts.email}, ${contacts.phone})`
const rowsOf = (formId: string, search = '') => {
  const text = search.trim().toLowerCase()
  return and(eq(formAnswers.formId, formId), text ? sql`(instr(lower(${formAnswers.answers}), ${text}) > 0 or instr(lower(coalesce(${formAnswers.result}, '')), ${text}) > 0 or instr(lower(coalesce(${nameOfThem}, '')), ${text}) > 0)` : undefined)
}
const columns = { id: formAnswers.id, formId: formAnswers.formId, contactId: contacts.id, contactName: nameOfThem, answers: formAnswers.answers, score: formAnswers.score, result: formAnswers.result, visit: formAnswers.visit, createdAt: formAnswers.createdAt }
export function listAnswers(formId: string, { search, skip = 0 }: { search?: string; skip?: number } = {}): { rows: FormAnswerRow[]; total: number } {
  rowOf(formId)
  const where = rowsOf(formId, search), rows = db.select(columns).from(formAnswers).leftJoin(contacts, eq(contacts.id, formAnswers.contactId)).where(where).orderBy(desc(formAnswers.createdAt), desc(formAnswers.id)).limit(PAGE).offset(skip).all()
  return { rows, total: db.select({ n: sql<number>`count(*)` }).from(formAnswers).leftJoin(contacts, eq(contacts.id, formAnswers.contactId)).where(where).get()!.n }
}
export function deleteAnswer(formId: string, answerId: string) {
  if (!db.delete(formAnswers).where(and(eq(formAnswers.id, answerId), eq(formAnswers.formId, formId))).run().changes) throw notFound('Answer')
  changed('form-answers', 'forms')
}
const cell = (v: string | number | null | undefined) => { const text = String(v ?? ''), safe = /^[=+\-@\t\r]/.test(text) && !/^[+-]?[\d\s().-]+$/.test(text) ? `'${text}` : text; return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe }
export function answersCsv(formId: string): { name: string; text: string } {
  const row = rowOf(formId), { timezone } = getAccount(), all = db.select(columns).from(formAnswers).leftJoin(contacts, eq(contacts.id, formAnswers.contactId)).where(eq(formAnswers.formId, formId)).orderBy(desc(formAnswers.createdAt)).all()
  const labels = new Map([...questionsIn(row.live?.content ?? row.content).map(f => [f.id, f.label] as const)])
  for (const r of all) for (const a of r.answers) if (!labels.has(a.field)) labels.set(a.field, a.label)
  const scored = all.some(r => r.score !== null), results = all.some(r => r.result)
  const head = ['Date', 'Contact', ...labels.values(), ...(scored ? ['Score'] : []), ...(results ? ['Result'] : []), 'Page', 'Came from']
  const lines = all.map(r => [format(new TZDate(r.createdAt, timezone), 'yyyy-MM-dd HH:mm'), r.contactName, ...[...labels.keys()].map(k => { const a = r.answers.find(x => x.field === k); return a && (a.type === 'date' ? String(a.value) : sayAnswer(a)) }), ...(scored ? [r.score] : []), ...(results ? [r.result] : []), r.visit?.page, r.visit?.source])
  return { name: row.name, text: `\uFEFF${[head, ...lines].map(l => l.map(cell).join(',')).join('\r\n')}` }
}

const CHOICES: FieldType[] = ['select', 'choice', 'choices', 'yesno', 'rating', 'scale']
export async function formStats(formId: string, range = DEFAULT_RANGE): Promise<FormStats> {
  const row = rowOf(formId), { timezone } = getAccount(), day = (at: number) => format(new TZDate(at, timezone), 'yyyy-MM-dd'), today = day(Date.now()), startOf = (d: string) => { const [y, m, n] = d.split('-').map(Number); return new TZDate(y, m - 1, n, timezone).getTime() }
  const period = range === ALL_TIME ? { from: day(row.createdAt), to: today } : resolveRange(range, today) ?? resolveRange(DEFAULT_RANGE, today)!, content = row.live?.content ?? row.content
  const rows = db.select({ answers: formAnswers.answers, visit: formAnswers.visit, at: formAnswers.createdAt }).from(formAnswers).where(and(eq(formAnswers.formId, formId), gte(formAnswers.createdAt, startOf(period.from)), lt(formAnswers.createdAt, startOf(addDay(period.to, 1))))).all()
  const counts = await formCounts(formId, period.from, period.to).catch(() => ({} as Record<string, number>)), days = Map.groupBy(rows, r => day(r.at)), took = rows.map(r => r.visit?.seconds ?? 0).filter(Boolean).sort((a, b) => a - b)
  const starts = Math.max(counts.start ?? 0, rows.length), screens = screensOf({ steps: content.steps.map(step => ({ step, fields: step.fields })), answers: {}, end: null }, content.one).map(({ step, fields }, i) => { const first = content.one ? fields.find(asks) : undefined; return { id: first?.id ?? step.id, title: first?.label || step.title || `Step ${i + 1}`, fields } })
  const passed = (n: number) => { const ahead = new Set(screens.slice(n).flatMap(x => x.fields.map(f => f.id))); return rows.filter(r => r.answers.some(a => ahead.has(a.field))).length }
  const steps = screens.map(({ id, title }, i) => ({ id, title, reached: i ? Math.max(counts[`step:${id}`] ?? 0, passed(i)) : starts }))
  return {
    views: Math.max(counts.view ?? 0, starts), starts, answers: rows.length, seconds: took[Math.floor(took.length / 2)] ?? 0, steps,
    questions: questionsIn(content).filter(f => f.type !== 'hidden').map(f => {
      const given = rows.flatMap(r => r.answers.filter(a => a.field === f.id && (a.files?.length || a.value.length))), said = given.flatMap(a => a.value), numbers = ['rating', 'scale', 'number'].includes(f.type) ? said.map(Number).filter(n => !Number.isNaN(n)) : []
      const tally = new Map<string, number>(f.type === 'yesno' ? [['Yes', 0], ['No', 0]] : f.type === 'rating' || f.type === 'scale' ? Array.from({ length: (f.max ?? (f.type === 'rating' ? 5 : 10)) - (f.type === 'rating' ? 1 : f.min ?? 0) + 1 }, (_, i) => [String(i + (f.type === 'rating' ? 1 : f.min ?? 0)), 0]) : (f.options ?? []).map(o => [o.label, 0]))
      if (CHOICES.includes(f.type)) for (const v of said) tally.set(v, (tally.get(v) ?? 0) + 1)
      return { id: f.id, label: f.label, type: f.type, total: given.length, values: [...tally].map(([label, count]) => ({ label, count })), average: numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null }
    }),
    days: [...days].map(([d, some]) => ({ day: d, answers: some.length })).sort((a, b) => (a.day < b.day ? -1 : 1)),
  }
}

export { TEMPLATES }
export function startForms() {
  const all = () => { for (const { id } of db.select({ id: forms.id }).from(forms).all()) watch(id) }, about = () => JSON.stringify([bookingConsent(), widgetSettings(), getAccount()])
  let last = about()
  all()
  onTopics(topics => {
    if (topics.includes('forms')) all()
    if (!topics.includes('settings')) return
    const now = about()
    if (now !== last) { last = now; queuePush() }
  })
}
