import type { FormDoc, FormEvent } from '../shared/forms.ts'
import { byPoints, checkAnswers, fieldsIn, questionsIn, type Answers } from '../shared/form-kit/rules.ts'
import type { KeptFile } from '../shared/form-kit/render.ts'
import { clean, fingerprint, newTicket, sealOf, ticketAge, tooManyTries, wordsIn } from './booking.ts'
import { embedScript, formHtmlPage, popupScript, type FormPage } from './form-page.ts'
import { room } from './share.ts'
import { getDoc, page, readJson, tooMany, type Ctx, type Env, type Theme } from './store.ts'
import { remembered, visitOf } from './visits.ts'

export const FORM_TABLES = [
  "create table if not exists form_files (id text primary key, form text not null, field text not null, name text not null, mime text not null, size integer not null, pieces integer not null, at integer not null, answer text not null default '')",
  "create index if not exists form_files_open on form_files (at) where answer = ''",
  'create table if not exists form_pieces (file text not null, n integer not null, data text not null, primary key (file, n)) without rowid',
  'create table if not exists form_once (who text primary key, at integer not null)',
]

const MINUTE = 60_000, DAY = 1_440 * MINUTE, MB = 1024 * 1024, PIECE = 524_288
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PER_HOUR = 40, PIECES_PER_HOUR = 160, LARGEST = 10 * MB, TOGETHER = 25 * MB, FILES_UP_TO = 300 * MB, ANSWERS_UP_TO = 400 * MB, PLAIN = 15 * MB
const OPEN = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'x-content-type-options': 'nosniff' }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { ...OPEN, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
const problem = (error: string, status = 400, more: object = {}) => json({ error, ...more }, status)
const ODD = 'Something in the form did not look right. Reload the page and try again.', GONE = 'This form is not open any more.', BUSY = 'Too many tries from your connection. Wait an hour, or contact us another way.', NO_ROOM = 'We cannot take answers here right now. Try again later, or contact us another way.', NO_FILES = 'We cannot take files right now. Send the form without the file.'
const themeOf = (given: string | null): Theme | null => (given === 'light' || given === 'dark' || given === 'auto' ? given : null)
const zone = (v: unknown) => { try { return typeof v === 'string' && v ? new Intl.DateTimeFormat('en-US', { timeZone: v }).resolvedOptions().timeZone : '' } catch { return '' } }

const WAITING = "select count(*) from events where kind = 'form' and json_extract(data, '$.formId')"
const shutText = (doc: FormDoc) => doc.closed || doc.closedText || 'This form is closed.'
async function shutBecause(env: Env, doc: FormDoc): Promise<string | null> {
  if (doc.closed || (doc.closesAt && doc.closesAt <= Date.now())) return shutText(doc)
  if (!doc.limit) return null
  const waiting = await remembered(`waiting ${doc.id}`, 1, async () => (await env.DB.prepare(`select (${WAITING} = ?) as n`).bind(doc.id).first<{ n: number }>())!.n)
  return (doc.taken ?? 0) + waiting >= doc.limit ? shutText(doc) : null
}

function html(request: Request, doc: FormDoc, o: Omit<FormPage, 'nonce'>, status = 200) {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  return new Response(request.method === 'HEAD' ? null : formHtmlPage(doc, { ...o, nonce }), { status, headers: {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' https: data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors *`,
  } })
}
const linksOf = (doc: FormDoc) => ({ privacy: doc.privacyUrl, terms: doc.termsUrl })
async function pageOf(request: Request, env: Env, doc: FormDoc, api: string, more: Partial<FormPage> = {}, status = 200) {
  const url = new URL(request.url)
  return html(request, doc, { api, id: crypto.randomUUID(), ticket: await newTicket(env, doc.id), seal: doc.texts ? await sealOf(env, doc.texts, linksOf(doc)) : '', params: url.searchParams, embed: themeOf(url.searchParams.get('embed')) ?? undefined, ...more }, status)
}

type FileHead = { id: string; field: string; name: string; mime: string; size: number; n: number; of: number }
async function clearFiles(env: Env, age: number) {
  const done = await env.DB.batch(["delete from form_pieces where file in (select id from form_files where answer = '' and at < ?)", "delete from form_files where answer = '' and at < ?"].map(sql => env.DB.prepare(sql).bind(Date.now() - age)))
  return done[1].meta.size_after
}
async function keep(request: Request, env: Env, doc: FormDoc, h: FileHead, data: string): Promise<string | null> {
  const field = fieldsIn(doc.content).find(f => f.id === h.field && f.type === 'file'), name = clean(h.name, 200) || 'file', whole = (v: unknown, least: number, most: number) => Number.isSafeInteger(v) && (v as number) >= least && (v as number) <= most
  if (h.size > LARGEST) return 'Files can have up to 10 MB'
  if (!field || !UUID.test(h.id) || !whole(h.size, 1, LARGEST) || h.of !== Math.ceil(h.size / PIECE) || !whole(h.n, 0, h.of - 1) || data.length !== Math.ceil(Math.min(PIECE, h.size - h.n * PIECE) / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return ODD
  if (!h.n) {
    if (!(await room(env, request, 'forms', 8 + 2 * h.of))) return NO_FILES
    if (await tooManyTries(request, env, 'form file', PIECES_PER_HOUR, h.of)) return BUSY
    if (Math.random() < 0.05) await clearFiles(env, 120 * MINUTE)
  }
  const jobs = [env.DB.prepare(`insert into form_pieces (file, n, data) select ?1, ?2, ?3 where exists (select 1 from form_files where id = ?1 and form = ?4 and size = ?5 and answer = '') on conflict (file, n) do nothing`).bind(h.id, h.n, data, doc.id, h.size)]
  if (!h.n) jobs.unshift(env.DB.prepare('insert into form_files (id, form, field, name, mime, size, pieces, at) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing').bind(h.id, doc.id, h.field, name, /^[\w.+-]+\/[\w.+-]+$/.test(h.mime) ? h.mime : 'application/octet-stream', h.size, h.of, Date.now()))
  const { changes, size_after } = (await env.DB.batch(jobs)).at(-1)!.meta
  if (size_after > FILES_UP_TO && await clearFiles(env, 10 * MINUTE) > FILES_UP_TO) { await letGo(env, [h.id]); return NO_FILES }
  return changes || await env.DB.prepare('select 1 as here from form_pieces where file = ? and n = ?').bind(h.id, h.n).first() ? null : 'Add the file again'
}
const letGo = (env: Env, files: string[]) => env.DB.batch(['delete from form_pieces where file in (select value from json_each(?))', 'delete from form_files where id in (select value from json_each(?))'].map(sql => env.DB.prepare(sql).bind(JSON.stringify(files))))
async function takePiece(request: Request, env: Env, doc: FormDoc) {
  const text = await request.text(), cut = text.indexOf('\n')
  let head: FileHead & { ticket?: string }
  try { head = JSON.parse(text.slice(0, cut)) } catch { return problem(ODD) }
  const age = await ticketAge(env, doc.id, head.ticket)
  if (age === null || age > DAY / 2) return problem('This page was open for a long time. Reload it and try again.', 409)
  const wrong = await keep(request, env, doc, head, text.slice(cut + 1))
  return wrong ? problem(wrong, wrong === BUSY ? 429 : 400) : json({ ok: true })
}
export async function formFile(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method === 'POST') {
    const done = (await readJson<{ done: string[] }>(request, 100_000))?.done
    if (!Array.isArray(done)) return json({ error: 'Bad request' }, 400)
    await letGo(env, done)
    return json({ ok: true })
  }
  const row = await env.DB.prepare('select p.data, f.pieces from form_pieces p join form_files f on f.id = p.file where p.file = ? and p.n = ?').bind(url.searchParams.get('id') ?? '', Number(url.searchParams.get('n')) || 0).first<{ data: string; pieces: number }>()
  return row ? json(row) : json({ error: 'Not found' }, 404)
}

type Given = { id: string; ticket: unknown; extra: unknown; answers: Answers; info: boolean; marketing: boolean; aiCalls?: boolean; words: Record<string, unknown>; timezone: unknown; seconds: unknown; visit: unknown }
type Said = { ok: true; end: string; score: number; most: number } | { ok: false; status: number; error: string; code?: string; ticket?: string; errors?: Record<string, string> }
async function receive(request: Request, env: Env, doc: FormDoc, g: Given): Promise<Said> {
  const no = (error: string, status = 400, more: object = {}): Said => ({ ok: false, status, error, ...more })
  const closed = await shutBecause(env, doc), age = await ticketAge(env, doc.id, g.ticket)
  if (closed) return no(closed, 410, { code: 'closed' })
  if (g.extra || !UUID.test(g.id)) return no(ODD)
  if (age === null || age > DAY / 2) return no('This page was open for a long time. Try again.', 409, { code: 'stale', ticket: await newTicket(env, doc.id) })
  if (age < 2_000) return no('That was very fast. Try again.', 409, { code: 'stale', ticket: String(g.ticket) })
  const wantsTexts = g.info || g.marketing, wantsAi = !!doc.texts?.aiCalls && !!g.aiCalls
  const checked = checkAnswers(doc.content, g.answers, doc.texts ? (wantsTexts ? 'texts' : wantsAi ? 'ai_calls' : false) : false), { values, errors, end } = checked, asked = !!doc.texts && checked.texts, info = asked && g.info, marketing = asked && g.marketing, aiCalls = asked && wantsAi, points = byPoints(doc.kind, doc.content)
  if (Object.keys(errors).length) return no('Check the fields that are marked.', 422, { errors })
  const all = questionsIn(doc.content), pick = (type: string) => { const f = all.find(f => f.type === type && values[f.id]); return f ? String(values[f.id]) : '' }, phone = pick('phone'), words = asked ? await wordsIn(env, g.words) : null
  if ((info || marketing || aiCalls) && (!words || (aiCalls && !words.texts.aiCalls))) return no(ODD)
  const done: Said = { ok: true, end, score: points ? checked.score : 0, most: points ? checked.most : 0 }
  const before = await env.DB.prepare("select 1 as here from events where token = ? and kind = 'form'").bind(g.id).all()
  if (before.results.length) return done
  if (before.meta.size_after > ANSWERS_UP_TO || !(await room(env, request, 'forms', 8))) return no(NO_ROOM, 503)
  if (await tooManyTries(request, env, `form ${doc.id}`, PER_HOUR)) return no(BUSY, 429)

  const wanted = all.filter(f => f.type === 'file').flatMap(f => [values[f.id] ?? []].flat()), files: FormEvent['files'] = []
  if (wanted.length) {
    const { results } = await env.DB.prepare('select f.*, (select count(*) from form_pieces p where p.file = f.id) as here from form_files f where form = ? and id in (select value from json_each(?))').bind(doc.id, JSON.stringify(wanted)).all<KeptFile & { field: string; pieces: number; here: number; answer: string }>()
    for (const f of all.filter(f => f.type === 'file')) for (const id of [values[f.id] ?? []].flat()) {
      const row = results.find(r => r.id === id && r.field === f.id && r.here === r.pieces && (!r.answer || r.answer === g.id))
      if (!row) return no('Check the fields that are marked.', 422, { errors: { [f.id]: 'This file did not arrive. Add it again' } })
      files.push({ field: f.id, id, name: row.name, mime: row.mime, size: row.size })
    }
    if (files.reduce((sum, f) => sum + f.size, 0) > TOGETHER) return no('All files together can have up to 25 MB. Take one out.', 413)
  }
  const person = doc.once && (pick('email') || phone.replace(/\D/g, '')), who = person ? await fingerprint(env, `once ${doc.id} ${person}`) : null
  if (who && await env.DB.prepare('select 1 as here from form_once where who = ?').bind(who).first()) return no('You have sent this already. Thank you.', 409, { code: 'once' })

  const h = request.headers, seconds = Number.isSafeInteger(g.seconds) && (g.seconds as number) > 0 ? Math.min(g.seconds as number, 7_200) : 0, visit = visitOf(request, g.visit)
  const news: FormEvent = {
    id: g.id, formId: doc.id, answers: values, files, score: points ? checked.score : null, end, timezone: zone(g.timezone), visit: visit && { ...visit, ...(seconds && { seconds }) },
    agreed: words ? { info, marketing, ...(words.texts.aiCalls && { aiCalls }), ...words, ...((info || marketing || aiCalls) && { ip: h.get('cf-connecting-ip') ?? '', browser: clean(h.get('user-agent'), 200) }) } : null,
  }
  const [added] = await env.DB.batch([
    env.DB.prepare(`insert into events (kind, token, at, data) select 'form', ?1, ?2, ?3 where not exists (select 1 from events where token = ?1 and kind = 'form') and (?4 is null or (${WAITING} = ?5) < ?4)`).bind(g.id, Date.now(), JSON.stringify(news), doc.limit ? doc.limit - (doc.taken ?? 0) : null, doc.id),
    env.DB.prepare("update form_files set answer = ?1 where id in (select value from json_each(?2)) and exists (select 1 from events where token = ?1 and kind = 'form')").bind(g.id, JSON.stringify(files.map(f => f.id))),
  ])
  if (!added.meta.changes && !(await env.DB.prepare("select 1 as here from events where token = ? and kind = 'form'").bind(g.id).first())) return no(shutText(doc), 410, { code: 'closed' })
  if (who) await env.DB.batch([env.DB.prepare('insert into form_once (who, at) values (?, ?) on conflict (who) do nothing').bind(who, Date.now()), env.DB.prepare('delete from form_once where rowid in (select rowid from form_once order by rowid limit 5) and at < ?').bind(Date.now() - 400 * DAY)])
  return done
}

const base64 = (bytes: Uint8Array) => { let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(text) }
async function plainPost(request: Request, env: Env, doc: FormDoc, api: string): Promise<Response> {
  if (Number(request.headers.get('content-length') ?? 0) > PLAIN) return pageOf(request, env, doc, api, { said: 'All files together can have up to 15 MB here.' }, 413)
  const form = await request.formData().catch(() => null)
  if (!form) return page('Something did not work', '<p>Go back and try again.</p>', 400)
  const text = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : '' }, answers: Answers = {}, kept: Record<string, KeptFile[]> = {}, wrong: Record<string, string> = {}
  for (const f of questionsIn(doc.content)) {
    const given = form.getAll(`a_${f.id}`).map(v => (v === 'other' && f.other ? `other:${text(`a_${f.id}_other`)}` : v))
    if (f.type !== 'file') { answers[f.id] = f.type === 'choices' || f.type === 'address' ? given.filter(v => typeof v === 'string') : String(given[0] ?? ''); continue }
    kept[f.id] = form.getAll(`k_${f.id}`).flatMap(v => { try { const { id, name, size, mime } = JSON.parse(String(v)) as KeptFile; return [{ id: String(id), name: String(name), size: Number(size), mime: String(mime) }] } catch { return [] } })
    const files = (given as unknown[]).filter((v): v is File => v instanceof File && v.size > 0).slice(0, f.many ? 10 : 1)
    if (files.length && !f.many) kept[f.id] = []
    for (const file of files) {
      const id = crypto.randomUUID(), of = Math.max(1, Math.ceil(file.size / PIECE)), bytes = file.size > LARGEST ? new Uint8Array() : new Uint8Array(await file.arrayBuffer())
      for (let n = 0; n < of && !wrong[f.id]; n++) { const said = await keep(request, env, doc, { id, field: f.id, name: file.name, mime: file.type, size: file.size, n, of }, base64(bytes.subarray(n * PIECE, (n + 1) * PIECE))); if (said) wrong[f.id] = said }
      if (!wrong[f.id]) kept[f.id].push({ id, name: file.name, size: file.size, mime: file.type })
    }
    answers[f.id] = kept[f.id].map(k => k.id)
  }
  const id = UUID.test(text('id')) ? text('id') : crypto.randomUUID(), ticked = { info: text('info') === 'yes', marketing: text('marketing') === 'yes', ...(doc.texts?.aiCalls && { aiCalls: text('ai_calls') === 'yes' }) }, from = request.headers.get('referer') ?? ''
  const said: Said = Object.keys(wrong).length ? { ok: false, status: 422, error: 'Check the fields that are marked.', errors: wrong }
    : await receive(request, env, doc, { id, ticket: text('ticket'), extra: text('extra'), answers, ...ticked, words: { said: text('said'), seal: text('seal') }, timezone: '', seconds: 0, visit: { page: from || new URL(request.url).origin } })
  if (said.ok) return html(request, doc, { api, end: { id: said.end, score: said.score, most: said.most } })
  if (said.status === 410) return html(request, { ...doc, closed: said.error }, { api }, 410)
  if (said.status !== 409 && said.status !== 422) return page(said.error.replace(/\.$/, ''), '<p>Go back and try again.</p>', said.status)
  return pageOf(request, env, doc, api, { id, given: answers, kept, ticked, errors: said.errors, said: said.code === 'stale' ? 'Almost there. Check your answers and send them once more.' : said.error, ticket: said.ticket ?? text('ticket') }, said.status)
}

const gone = (embed: Theme | null) => page('This form is not open', '<p>Check the link, or ask the person who sent it for a new one.</p>', 404, embed ?? 'auto')
export async function forms(request: Request, env: Env, _ctx: Ctx, path: string): Promise<Response | null> {
  const [, what, id = '', more, rest] = path.split('/'), reading = request.method === 'GET' || request.method === 'HEAD', posting = request.method === 'POST'
  if (what !== 'f' || !/^[\w-]{1,40}$/.test(id) || rest !== undefined) return null
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...OPEN, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } })
  if (!reading && !posting) return null
  const url = new URL(request.url), api = request.headers.has('x-homou-site') ? '/_homou' : '', plain = posting && /urlencoded|multipart/.test(request.headers.get('content-type') ?? ''), embed = themeOf(url.searchParams.get('embed'))
  if (tooMany(request, posting ? (more === 'file' ? 'form file' : 'form') : 'form look', posting ? (more === 'file' ? 150 : 20) : 240)) return more || (posting && !plain) ? problem('Too many tries. Wait a minute and try again.', 429) : page('Too many visits', '<p>Wait a minute and try again.</p>', 429, embed ?? undefined)
  const doc = await getDoc<FormDoc>(env, `form:${id}`)
  if (reading && (more === 'embed.js' || more === 'popup.js')) {
    const theme = themeOf(url.searchParams.get('theme')) ?? doc?.content.look.theme ?? 'light', at = `${url.origin}${api}/f/${id}`
    return new Response(!doc ? '/* This form is not open. */' : more === 'embed.js' ? embedScript(at, theme) : popupScript(doc, at, theme), { headers: { ...OPEN, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300, stale-while-revalidate=3600' } })
  }
  if (!doc) return more || (posting && !plain) ? problem(GONE, 404) : gone(embed)
  if (reading && more === 'start') { const closed = await shutBecause(env, doc); return closed ? problem(closed, 410) : json({ ticket: await newTicket(env, id) }) }
  if (posting && more === 'file') return takePiece(request, env, doc)
  if (more !== undefined) return null
  if (plain) return plainPost(request, env, doc, api)
  if (posting) {
    const g = await readJson<Record<string, unknown>>(request, 200_000)
    if (!g || typeof g !== 'object' || Array.isArray(g) || !g.answers || typeof g.answers !== 'object') return problem(ODD)
    const answers = Object.fromEntries(Object.entries(g.answers).filter(([, v]) => typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) as Answers
    const said = await receive(request, env, doc, { id: String(g.id), ticket: g.ticket, extra: g.extra, answers, info: g.info === true, marketing: g.marketing === true, aiCalls: g.aiCalls === true, words: { said: g.said, seal: g.seal }, timezone: g.timezone, seconds: g.seconds, visit: g.visit })
    return said.ok ? json(said) : problem(said.error, said.status, { code: said.code, ticket: said.ticket, errors: said.errors })
  }
  const closed = await shutBecause(env, doc)
  return pageOf(request, env, closed ? { ...doc, closed } : doc, api)
}
