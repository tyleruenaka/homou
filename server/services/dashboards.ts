import { asc, eq } from 'drizzle-orm'
import { isDeepStrictEqual } from 'node:util'
import { setImmediate as breathe, setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { conditionGroup } from '../../shared/inputs.ts'
import type { Stale, Whose } from '../../shared/team.ts'
import { ALL_TIME, DEFAULT_RANGE, formatValue, isRange, OP_LABELS, rangeLabel, resolveRange, spanText, type Dashboard, type DataColumn, type Query, type Widget, type WidgetData, type WidgetType } from '../../shared/metrics.ts'
import { dashboards, db } from '../db/index.ts'
import { changed, currentActor } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { acting, assertOwn, can, nameOf } from './members.ts'
import { checkQuery, runQuery, todayIn } from './metrics.ts'
import { overview } from './reports.ts'

// ---- What a question and a widget may look like. The routes and the AI tools both use these ----

const path = z.string().min(1).max(120)
const measureInput = z.object({
  metric: path.optional().describe('A ready-made number of the source, from list_metrics. Prefer this: leave everything else out'), label: z.string().max(100).optional().describe('What it is called on screen'),
  op: z.enum(Object.keys(OP_LABELS) as [keyof typeof OP_LABELS]).optional(), field: path.optional().describe('What is added up, or whose different values are counted'),
  where: conditionGroup.optional().describe('Only count these. For a rate: the part'), of: conditionGroup.optional().describe('For a rate: the whole, when it is not everything'), dateField: path.optional().describe('Which date puts it in the range. "any" ignores the range'),
})
export const queryInput = z.object({
  source: path.describe('From list_metrics'), measures: z.array(measureInput).min(1).max(8), filters: conditionGroup.optional(),
  groupBy: z.object({ field: path.describe('A field, or "date" for the date the numbers look at'), by: z.enum(['day', 'week', 'month', 'quarter', 'weekday', 'hour']).optional().describe('Leave out to fit the length of the range') }).optional(),
  splitBy: path.optional().describe('Turns one number into a series per value'), dateField: path.optional(), range: z.string().max(40).optional().describe('Leave out to follow the page'), compare: z.boolean().optional().describe('Also show the period before'),
  sort: z.enum(['value', 'label']).optional(), dir: z.enum(['asc', 'desc']).optional(), limit: z.number().int().min(1).max(200).optional(),
})
const TYPES = ['number', 'line', 'area', 'bar', 'pie', 'funnel', 'table', 'text'] as const satisfies WidgetType[]
export const widgetInput = z.object({
  title: z.string().max(200), type: z.enum(TYPES), w: z.number().int().min(2).max(12).optional().describe('Columns out of 12'), h: z.number().int().min(1).max(14).optional().describe('Rows of 64 px'),
  query: queryInput.optional(), text: z.string().max(5000).optional().describe('For a text widget, in markdown'), sideways: z.boolean().optional().describe('Bars that lie down. Left out, they do for names and stand up for dates'), stacked: z.boolean().optional().describe('Series on top of each other. Left out, they are with splitBy. Only for measures that never overlap, such as answered and missed'),
})
export type WidgetInput = z.infer<typeof widgetInput> & { id?: string }
export const dashboardInput = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1, 'Give it a name').max(120), description: z.string().max(500).nullish(), range: z.string().max(40).optional(), widgets: z.array(widgetInput.extend({ id: z.string().min(1).max(64).optional() })).max(40, 'A page holds 40 widgets at most').optional(), /** For the whole team. Left out, a new one is for whoever makes it. */ shared: z.boolean().optional(), /** When the page was read that `widgets` were changed on. */ openedAt: z.number().int().optional() })

const SIZE: Record<WidgetType, { w: number; h: number; least: [w: number, h: number] }> = {
  number: { w: 3, h: 2, least: [2, 2] }, line: { w: 6, h: 5, least: [3, 3] }, area: { w: 6, h: 5, least: [3, 3] }, bar: { w: 6, h: 5, least: [3, 3] }, pie: { w: 4, h: 5, least: [3, 3] }, funnel: { w: 6, h: 5, least: [3, 3] }, table: { w: 6, h: 5, least: [3, 3] }, text: { w: 12, h: 1, least: [2, 1] },
}
const oops = (title: string, message: string) => new AppError(title ? `"${title}": ${message}` : message.replace(/^./, c => c.toUpperCase()), { code: 'invalid' })
/** Whether a kind of chart can show this question honestly. */
function checkShape(type: WidgetType, title: string, q: Query): Query {
  const many = q.measures.length > 1
  if (type === 'number') { if (many) throw oops(title, 'a number shows one number. Make one widget for each'); const { groupBy: _g, splitBy: _s, ...rest } = q; return rest }
  if ((type === 'line' || type === 'area') && !(q.groupBy?.field === 'date' || q.groupBy?.by)) throw oops(title, 'a line needs dates along the bottom. Group by "date", or use bars')
  if (type === 'pie' && (many || !q.groupBy || q.splitBy)) throw oops(title, 'a donut shows how one number splits up. Give it one measure and a groupBy')
  if (type === 'funnel' && !(many ? !q.groupBy : q.groupBy) || (type === 'funnel' && q.splitBy)) throw oops(title, 'a funnel is either several measures in order without groupBy, or one measure grouped by stage')
  if (type === 'bar' && !q.groupBy && !many) throw oops(title, 'bars need something to compare. Add a groupBy, or make it a number')
  return q
}
/** One scale per chart. A count next to an amount of money would suggest a link that is not there. */
function checkScales(type: WidgetType, title: string, data: WidgetData) {
  const formats = new Set(data.columns.map(c => c.format))
  if (['line', 'area', 'bar', 'funnel'].includes(type) && formats.size > 1) throw oops(title, `one chart cannot hold numbers of different kinds (${[...formats].join(' and ')}). Use a table, or a chart for each`)
  if (type === 'pie' && data.columns[0].format === 'percent') throw oops(title, 'a donut needs numbers that add up to a whole. Use bars for rates')
}
export function checkWidget({ id, ...w }: WidgetInput): Widget {
  const size = SIZE[w.type], title = w.title.trim()
  const base = { id: id ?? crypto.randomUUID().slice(0, 8), title, type: w.type, w: Math.min(12, Math.max(size.least[0], w.w ?? size.w)), h: Math.max(size.least[1], w.h ?? size.h) }
  if (w.type === 'text') { if (!title && !w.text?.trim()) throw oops('Text', 'write something'); return { ...base, ...(w.text ? { text: w.text } : {}) } }
  if (!w.query) throw oops(title || w.type, 'say what it shows in "query"')
  let query: Query
  try { query = checkQuery(w.query) } catch (err) { throw err instanceof AppError ? oops(title, err.message) : err }
  query = checkShape(w.type, title, query)
  checkScales(w.type, title, runQuery(query, { range: '7d', type: w.type }))
  return { ...base, query, ...(w.sideways === undefined ? {} : { sideways: w.sideways }), ...(w.stacked === undefined ? {} : { stacked: w.stacked }) }
}

// ---- Keeping them ----

export const listDashboards = () => db.select().from(dashboards).orderBy(asc(dashboards.position), asc(dashboards.createdAt)).all()
export function getDashboard(id: string): Dashboard {
  const row = db.select().from(dashboards).where(eq(dashboards.id, id)).get()
  if (!row) throw notFound('Dashboard')
  return row
}
type Input = z.input<typeof dashboardInput>
/** `widgets` replaces all of them. One that did not change is not checked again, so a page with a field that is gone can still be moved around. */
function values(input: Partial<Input>, before: Widget[] = []) {
  if (input.range !== undefined && !isRange(input.range)) throw new AppError('Pick dates from the menu', { code: 'invalid' })
  const { id: _, widgets, shared, openedAt: _at, ...rest } = input, seen = new Set<string>()
  const checked = widgets?.map(w => {
    const old = before.find(b => b.id === w.id), same = old && old.type === w.type && isDeepStrictEqual(old.query, w.query), size = SIZE[w.type]
    const widget = same ? { ...old, ...w, id: old.id, w: Math.max(size.least[0], w.w ?? old.w), h: Math.max(size.least[1], w.h ?? old.h) } : checkWidget(w)
    if (seen.has(widget.id)) widget.id = crypto.randomUUID().slice(0, 8)
    seen.add(widget.id)
    return widget
  })
  return { ...rest, ...(checked ? { widgets: checked } : {}), ...(shared === undefined ? {} : { memberId: shared ? null : currentActor().by }) }
}
/** An id brings back one that was deleted, through Undo. */
export function createDashboard(input: Input, position = listDashboards().length): Dashboard {
  const row = db.insert(dashboards).values({ position, memberId: currentActor().by, ...values(input), name: input.name, ...(input.id ? { id: input.id } : {}) }).returning().get()
  changed('dashboards')
  return row
}
export function updateDashboard(id: string, input: Partial<Input>): Dashboard {
  const old = getDashboard(id), { by } = currentActor()
  assertOwn(old)
  // Widgets are saved all together, so what somebody else put on the page since would be gone.
  if (input.widgets && input.openedAt !== undefined && old.editedAt && old.editedAt > input.openedAt && old.editedId !== by) throw new AppError(`${nameOf(old.editedId)} changed this page since you opened it.`, { status: 409, code: 'stale', data: { by: nameOf(old.editedId), at: old.editedAt } satisfies Stale })
  const patch = values(input, old.widgets)
  if (Object.keys(patch).length) db.update(dashboards).set({ ...patch, ...(patch.widgets ? { editedId: by, editedAt: Date.now() } : {}) }).where(eq(dashboards.id, id)).run()
  changed('dashboards')
  return getDashboard(id)
}
/** The copy is for whoever makes it, also of a page that is everybody's. */
export function duplicateDashboard(id: string): Dashboard {
  const { name, description, range, widgets } = getDashboard(id), row = db.insert(dashboards).values({ name: `${name} copy`, description, range, widgets, position: listDashboards().length, memberId: currentActor().by }).returning().get()
  orderDashboards(listDashboards().filter(d => d.id !== row.id).flatMap(d => (d.id === id ? [d.id, row.id] : [d.id])))
  return getDashboard(row.id)
}
export function deleteDashboard(id: string) { assertOwn(getDashboard(id)); db.delete(dashboards).where(eq(dashboards.id, id)).run(); changed('dashboards') }
/** Everybody puts their own in order. The place of one that is everybody's is the same for all, so that needs the right to set things up. */
export function orderDashboards(ids: string[]) {
  const me = acting(), mine = new Set(listDashboards().filter(d => !me || d.memberId === me.id || (d.memberId === null && can(me, 'setup'))).map(d => d.id))
  db.transaction(tx => ids.forEach((id, position) => { if (mine.has(id)) tx.update(dashboards).set({ position }).where(eq(dashboards.id, id)).run() }))
  changed('dashboards')
}

// ---- The numbers ----

const EMPTY: WidgetData = { columns: [], rows: [], group: null, time: false, split: false, about: '', period: null }
/** One that can no longer be worked out, because a field is gone, says so in its own place and leaves the rest alone. */
export function widgetData(w: Pick<Widget, 'type' | 'query'>, range: string, who?: Whose): WidgetData {
  if (!w.query) return EMPTY
  try { return runQuery(w.query, { range, type: w.type, who }) } catch (err) { if (err instanceof AppError) return { ...EMPTY, error: err.message }; throw err }
}
/** The numbers for a widget that is still being made, or what is wrong with it. */
export function previewData(w: Pick<WidgetInput, 'type' | 'query'>, range: string, who?: Whose): WidgetData {
  try { return widgetData(checkWidget({ ...w, title: '' }), range, who) } catch (err) { if (err instanceof AppError) return { ...EMPTY, error: err.message }; throw err }
}
const goodRange = (range: string | undefined, fallback: string) => (range && isRange(range) ? range : fallback)
export function dashboardData(id: string, range?: string, who?: Whose): Promise<Record<string, WidgetData>> {
  const wanted = goodRange(range, getDashboard(id).range)
  // Everybody gets the numbers of what they see, so nobody waits for the answer to somebody else.
  const { eyes, looks, project } = currentActor()
  return calmly(`${id} ${wanted} ${looks && eyes ? `${eyes.id} ${eyes.sees}` : ''} ${looks && project ? project : ''} ${who ?? ''}`, async () => {
    const out: Record<string, WidgetData> = {}
    // Other requests get a turn between two of them.
    for (const w of getDashboard(id).widgets) if (w.query) { out[w.id] = widgetData(w, wanted, who); await breathe() }
    return out
  })
}
/**
 * During an import or a big send something changes many times a second, and every open page asks again each time. The same
 * page is then only worked out again after a rest of ten times what it took. Whoever asks meanwhile gets that next answer.
 */
const recent = new Map<string, { restUntil: number; next: Promise<unknown> | null }>()
function calmly<T>(key: string, work: () => Promise<T>): Promise<T> {
  const last = recent.get(key)
  if (last?.next) return last.next as Promise<T>
  if (recent.size > 100) recent.clear()
  const state = { restUntil: last?.restUntil ?? 0, next: null as Promise<unknown> | null }
  recent.set(key, state)
  const next = (async () => {
    await sleep(Math.max(0, Math.min(3000, state.restUntil - Date.now())))
    // From here on a change may already be missed, so whoever asks now waits for the one after.
    state.next = null
    const start = performance.now()
    try { return await work() } finally { state.restUntil = Date.now() + (performance.now() - start) * 10 }
  })()
  state.next = next
  return next
}

// ---- In words, for AI ----

const short = (text: string, max = 80) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max)}...` : flat }
const before = (c: DataColumn, currency: string) => (c.before === undefined ? '' : ` (before: ${formatValue(c.before, c.format, currency)})`)
/** A widget's numbers as a small table with bars between the columns. */
export function dataText(d: WidgetData, max = 40): string {
  const { currency } = getAccount()
  if (d.error) return `Problem: ${d.error}`
  if (!d.columns.length) return 'Nothing in this period.'
  if (!d.group) return d.columns.map(c => `${short(c.label)}: ${formatValue(c.total, c.format, currency)}${before(c, currency)}`).join('\n')
  const line = (cells: string[]) => cells.join(' | '), then = d.rows.some(r => r.before)
  const rows = d.rows.slice(0, max).map(r => line([short((d.time && r.title) || r.label), ...d.columns.map((c, i) => `${formatValue(r.values[i], c.format, currency)}${then ? ` (before: ${formatValue(r.before?.[i], c.format, currency)})` : ''}`)]))
  return [line([d.group, ...d.columns.map(c => short(c.label))]), ...rows, d.rows.length > max ? `(${d.rows.length - max} more rows)` : '', line(['All together', ...d.columns.map(c => `${formatValue(c.total, c.format, currency)}${before(c, currency)}`)])].filter(Boolean).join('\n')
}
export const spanWords = (range: string, compared = true) => { const p = range === ALL_TIME ? null : resolveRange(range, todayIn(getAccount().timezone)); return p ? `${p.label === spanText(p.from, p.to) ? '' : `${p.label}, `}${p.from} to ${p.to}${compared ? `, compared with ${p.before.from} to ${p.before.to}` : ''}` : 'All time' }
/** A dashboard with the numbers that are on it now. Labels in it can be words from outside, so fence it before it goes to AI. `queries` adds what each widget asks, for changing it. */
export function describeDashboard(id: string, range?: string, queries = false): string {
  const d = getDashboard(id), wanted = goodRange(range, d.range)
  return [`Dashboard "${d.name}"${d.description ? `: ${d.description.replace(/\.$/, '')}` : ''}. Dates: ${spanWords(wanted)}.`, ...d.widgets.map(w => `[${w.id}] ${w.title || '(no title)'}, ${w.type}, ${w.w} wide, ${w.h} high${w.query?.range ? `, always ${rangeLabel(w.query.range)}` : ''}${queries && w.query ? `\nquery: ${JSON.stringify(w.query)}` : ''}\n${w.type === 'text' ? short(w.text ?? '', 200) : dataText(widgetData(w, wanted), 12)}`)].join('\n\n')
}
/** The overview on Reports, without the numbers per day. */
export function describeReports(range = DEFAULT_RANGE, pipelineId?: string): string {
  const p = resolveRange(range, todayIn(getAccount().timezone)) ?? resolveRange(DEFAULT_RANGE, todayIn(getAccount().timezone))!
  const { contactsByDay: _c, wonByDay: _w, messagesByDay: _m, callsByDay: _k, ...rest } = overview({ from: p.from, to: p.to, before: p.before, pipelineId })
  return `Reports, the overview, ${range === p.label || p.label === spanText(p.from, p.to) ? '' : `${p.label.toLowerCase()}, `}from ${p.from} to ${p.to}, compared with ${p.before.from} to ${p.before.to}. Money is in cents. "previous" is the period before.\n${JSON.stringify(rest)}`
}
