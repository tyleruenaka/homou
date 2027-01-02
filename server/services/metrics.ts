import { TZDate } from '@date-fns/tz'
import { format } from 'date-fns'
import { matchesCondition, ME, NO_VALUE_OPERATORS, OPERATOR_LABELS } from '../../shared/conditions.ts'
import { OPERATORS } from '../../shared/fields.ts'
import { addDay, ALL_TIME, BUCKET_LABELS, dayText, daysBetween, DEFAULT_RANGE, isRange, OP_LABELS, rangeLabel, resolveRange, spanText, weekOf, type Bucket, type DataColumn, type DataRow, type Format, type Measure, type Period, type Query, type SourceInfo, type WidgetData, type WidgetType, type WorkItem } from '../../shared/metrics.ts'
import type { Condition, ConditionGroup } from '../../shared/types.ts'
import { FIRST_ID, type Whose } from '../../shared/team.ts'
import { byName } from '../../shared/words.ts'
import { sqlite } from '../db/index.ts'
import { asCrm, currentActor, inAllProjects } from '../lib/bus.ts'
import { startOf } from '../lib/day.ts'
import { AppError } from '../lib/errors.ts'
import { formatPhone } from '../lib/phone.ts'
import { getAccount } from '../lib/settings.ts'
import { changes, quote, readyMessages, sources, teamWork, TONES, type Col, type Metric, type Source } from './metric-sources.ts'
import { listPipelines } from './opportunities.ts'

const DAY = 86_400_000
/** Series that can still be told apart by colour. The rest are added up as "Other". */
const MAX_SERIES = 5
const LIMITS: Record<WidgetType, number> = { number: 10, line: 10, area: 10, bar: 10, pie: 5, funnel: 40, table: 25, text: 0 }
/** Past this many a line has more points than pixels, so days become weeks and weeks become months. */
const MAX_POINTS = 400

export const todayIn = (timezone: string, now = Date.now()) => format(new TZDate(now, timezone), 'yyyy-MM-dd')

let made = { at: -1, sources: new Map<string, Source[]>() }
function catalog() {
  const at = changes(), { eyes, looks } = currentActor(), who = looks && eyes && !eyes.admin ? eyes.id : ''
  if (made.at !== at) made = { at, sources: new Map() }
  // It holds names of what is set up and of teammates, and nobody from the CRM. Kept for each member, because a pipeline can be only for some of them.
  return made.sources.get(who) ?? made.sources.set(who, who ? inAllProjects(sources) : asCrm(sources)).get(who)!
}
export function catalogInfo(): SourceInfo[] {
  return catalog().map(s => ({
    key: s.key, label: s.label, description: s.description, date: s.date, metrics: s.metrics.map(({ key, label, help }) => ({ key, label, help })), dates: s.cols.filter(c => c.kind === 'date').map(c => ({ path: c.path, label: c.label })),
    fields: s.cols.map(({ path, label, kind, options, group, number, unit, folder }) => ({ path, label, kind, group, number, ...(options ? { options } : {}), ...(unit ? { unit } : {}), ...(folder ? { folder } : {}) })),
  }))
}

// ---- Checking a question. Errors are read by people and by AI, so they say what would work ----

const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) row = row.reduce<number[]>((next, up, j) => { next.push(j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i); return next }, [])
  return row[b.length]
}
/** Words that nearly every field has say little about which one was meant. */
const COMMON = ['name', 'id', 'at', 'of', 'by', 'type', 'date', 'contact', 'opportunity', 'company']
/** The names most like the one that was given, best first. */
function nearest(name: string, all: { name: string; label?: string }[]) {
  const wanted = words(name), own = all[0]?.name.split('.')[0]
  const score = (o: { name: string; label?: string }) => {
    const has = words(`${o.name} ${o.label ?? ''}`), like = (w: string) => (has.includes(w) ? 1 : w.length > 3 && has.some(h => h.length > 3 && (h.startsWith(w.slice(0, -1)) || w.startsWith(h.slice(0, -1)))) ? 0.8 : 0)
    return wanted.reduce((sum, w) => sum + like(w) * (COMMON.includes(w) ? 0.5 : 3), 0) + (o.name.startsWith(`${own}.`) ? 0.3 : 0) - distance(name.toLowerCase(), o.name.toLowerCase()) / Math.max(name.length, o.name.length)
  }
  return all.map(o => ({ name: o.name, s: score(o) })).filter(o => o.s > 0).sort((a, b) => b.s - a.s).slice(0, 3).map(o => o.name)
}
function missing(what: string, name: string, all: { name: string; label?: string }[]): AppError {
  const near = nearest(name, all)
  return new AppError(`There is no ${what} "${name}".${near.length ? ` Did you mean ${near.map(n => `"${n}"`).join(' or ')}?` : ` These exist: ${all.slice(0, 40).map(o => o.name).join(', ')}${all.length > 40 ? ' and more' : ''}.`}`, { code: 'invalid' })
}
const invalid = (message: string) => new AppError(message, { code: 'invalid' })

const sourceOf = (key: string) => { const all = catalog(), s = all.find(x => x.key === key); if (!s) throw missing('source', key, all.map(x => ({ name: x.key, label: x.label }))); return s }
const colThere = (s: Source, path: string) => s.cols.some(c => c.path === path)
function colOf(s: Source, path: string) {
  const found = s.cols.find(c => c.path === path)
  if (!found) throw missing(`field on ${s.key}`, path, s.cols.map(c => ({ name: c.path, label: c.label })))
  return found
}
const blank = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length)
/** A condition still being filled in does nothing yet. Names of choices are swapped for what is stored, since AI and people know the name. */
function checkConditions(s: Source, group: ConditionGroup | undefined): ConditionGroup | undefined {
  if (!group) return
  const conditions = group.conditions.filter(c => NO_VALUE_OPERATORS.includes(c.op) || !blank(c.value)).map((c): Condition => {
    const field = colOf(s, c.field)
    if (!field.options?.length || NO_VALUE_OPERATORS.includes(c.op)) {
      if (!OPERATORS[field.kind].includes(c.op) && !(field.kind === 'date' ? ['is'] : field.kind === 'checkbox' ? [] : ['is', 'is_not', 'includes_any', 'includes_none']).includes(c.op)) throw invalid(`"${c.op}" does not work on ${c.field}. Use one of: ${OPERATORS[field.kind].join(', ')}`)
      return c
    }
    if (!['is', 'is_not', 'includes_any', 'includes_all', 'includes_none'].includes(c.op)) throw invalid(`"${c.op}" does not work on ${c.field}, which has fixed choices. Use includes_any or includes_none`)
    const value = [c.value].flat().map(v => {
      const t = String(v).trim().toLowerCase(), short = (label: string) => label.toLowerCase().split(': ').slice(1).join(': ')
      const hit = field.options!.find(o => o.value.toLowerCase() === t) ?? field.options!.find(o => o.label.toLowerCase() === t)
      if (hit) return [hit.value]
      // "Won" is a stage in several pipelines.
      const same = field.nested ? field.options!.filter(o => short(o.label) === t) : []
      if (!same.length) throw invalid(`${c.field} has no choice "${v}". Choices: ${field.options!.slice(0, 40).map(o => o.label).join(', ')}`)
      return same.map(o => o.value)
    }).flat()
    return { field: c.field, op: c.op === 'is' ? 'includes_any' : c.op === 'is_not' ? 'includes_none' : c.op, value }
  })
  return conditions.length ? { match: group.match, conditions } : undefined
}
const metricOf = (s: Source, key: string) => { const m = s.metrics.find(x => x.key === key); if (!m) throw missing(`ready-made number on ${s.key}`, key, s.metrics.map(x => ({ name: x.key, label: x.label }))); return m }

function checkMeasure(s: Source, m: Measure): Measure {
  if (m.metric) { metricOf(s, m.metric); const where = checkConditions(s, m.where); return { metric: m.metric, ...(m.label ? { label: m.label } : {}), ...(where ? { where } : {}) } }
  if (!m.op) throw invalid(`Every number needs a "metric" from ${s.key} or an "op"`)
  if (!['count', 'rate'].includes(m.op) && !m.field) throw invalid(`"${m.op}" needs a field`)
  if (m.op === 'rate' && !checkConditions(s, m.where)) throw invalid('A rate needs "where": which ones are the part')
  if (m.field) {
    const f = colOf(s, m.field)
    if (f.many) throw invalid(`${m.field} can hold several values, so it can only be used to group or filter`)
    if (['sum', 'avg', 'median', 'min', 'max'].includes(m.op) && !f.number) throw invalid(`"${m.op}" needs a number, and ${m.field} is not one. Numbers on ${s.key}: ${s.cols.filter(c => c.number).map(c => c.path).join(', ')}`)
  }
  if (m.dateField && m.dateField !== 'any') dateOf(s, m.dateField)
  return { ...m, where: checkConditions(s, m.where), of: checkConditions(s, m.of) }
}
function dateOf(s: Source, path: string) {
  const f = colOf(s, path)
  if (f.kind !== 'date') throw invalid(`${path} is not a date. Dates on ${s.key}: ${s.cols.filter(c => c.kind === 'date').map(c => c.path).join(', ')}`)
  return f
}
/** Everything that can be wrong with a question, before it is saved or asked. Returns it with names swapped for what is stored. */
export function checkQuery(q: Query): Query {
  const s = sourceOf(q.source)
  if (!q.measures?.length) throw invalid('Say what to count')
  if (q.range && !isRange(q.range)) throw invalid(`"${q.range}" is not a range. Use a name such as 30d, month, last_month, quarter, last_quarter, year, 12m or all, or two days such as 2026-01-01..2026-03-31`)
  if (q.dateField) dateOf(s, q.dateField)
  const measures = q.measures.map(m => checkMeasure(s, m))
  const groupable = (path: string, what: string) => { const f = colOf(s, path); if (!f.group) throw invalid(`${path} cannot be used to ${what}, because almost every one is different. Use a choice, name or date`); return f }
  const resolved = measures.map(m => resolve(s, m, q))
  if (q.groupBy) {
    const { field, by } = q.groupBy, date = field === 'date' ? null : groupable(field, 'group')
    if (field === 'date' || date?.kind === 'date') {
      const still = field === 'date' && resolved.find(m => m.date === 'any' || m.date === 'end')
      if (still) throw invalid(`"${still.label}" is how things stand at one moment, so it cannot be shown over time. Group it by something else, or leave the grouping out`)
      if (by === 'hour' && (date?.day || (field === 'date' && resolved.some(m => colOf(s, m.date).day)))) throw invalid('That date has no time of day')
    } else if (by) throw invalid(`"by" is only for dates, and ${field} is not one`)
  }
  if (q.splitBy) {
    if (measures.length > 1) throw invalid('Splitting works with one number at a time. Leave out splitBy or keep one of the measures')
    if (q.splitBy === 'date' || groupable(q.splitBy, 'split').kind === 'date') throw invalid('Put the date in groupBy and split by something else')
    if (q.splitBy === q.groupBy?.field) throw invalid('Group and split by two different things')
  }
  const filters = checkConditions(s, q.filters)
  return { ...q, measures, ...(q.groupBy ? { groupBy: { field: q.groupBy.field === resolved[0].date && resolved.every(m => m.date === resolved[0].date) ? 'date' : q.groupBy.field, ...(q.groupBy.by ? { by: q.groupBy.by } : {}) } } : {}), filters }
}

// ---- From a question to SQL ----

type Resolved = Required<Pick<Measure, 'op'>> & Pick<Measure, 'where' | 'of'> & { label: string; help: string; field: Col | null; /** A date's path, "any", or "end": how things stood when the range ended. */ date: string; format: Format; better: Metric['better']; adds: boolean; /** Exactly as in the catalogue. */ plain: boolean; against?: ConditionGroup; once: boolean }
/** Nothing found is zero for these. For an average or a rate it is no answer at all. */
const counts = (m: Resolved) => m.op === 'count' || m.op === 'unique' || m.op === 'sum'
const join = (a: ConditionGroup | undefined, b: ConditionGroup | undefined): ConditionGroup | undefined => (!a || !b ? a ?? b : a.match === 'all' && b.match === 'all' ? { match: 'all', conditions: [...a.conditions, ...b.conditions] } : undefined)
function resolve(s: Source, given: Measure, q: Query): Resolved {
  const ready = given.metric ? metricOf(s, given.metric) : null, m: Omit<Measure, 'metric'> = ready ? { ...ready.measure, where: checkConditions(s, ready.measure.where), of: checkConditions(s, ready.measure.of) } : given
  let against = checkConditions(s, ready?.against)
  if (ready && given.where) {
    const and = (g: ConditionGroup | undefined) => { const both = join(g, given.where); if (!both) throw invalid('Put conditions that are joined by "or" in the filters'); return both }
    if (against) { against = and(against); m.where = and(m.where) } else if (m.op === 'rate') m.of = and(m.of); else m.where = and(m.where)
  }
  const field = m.field ? colOf(s, m.field) : null, op = m.op!, unit: Format = op === 'rate' ? 'percent' : op === 'count' || op === 'unique' ? 'number' : field?.unit ?? 'number'
  const label = given.label || (ready?.label ?? (op === 'count' ? (m.where ? conditionText(s, m.where) : s.label) : op === 'rate' ? conditionText(s, m.where!) : op === 'unique' ? `Different ${field!.label.toLowerCase()}` : `${OP_LABELS[op].replace(/ of$/, '')} ${field!.label.toLowerCase()}`))
  const help = ready?.help ?? (op === 'count' ? `How many ${s.noun}.` : op === 'rate' ? `Of the ${s.noun}${m.of ? ` where ${conditionText(s, m.of)}` : ''}, the share where ${conditionText(s, m.where!)}.` : `${OP_LABELS[op]} ${field!.label.toLowerCase()}.`)
  return { op, where: m.where, of: m.of, field, label, help, format: unit, better: ready ? ready.better : null, date: ready?.asOfEnd ? 'end' : m.dateField ?? q.dateField ?? s.date ?? 'any', adds: op === 'count' || op === 'sum' || !!ready?.once, plain: !!ready && !given.where, against, once: !!ready?.once }
}
const valueText = (f: Col | undefined, v: unknown) => [v].flat().map(x => f?.options?.find(o => o.value === x)?.label ?? (f?.kind === 'date' && typeof x === 'number' ? dayText(todayIn(getAccount().timezone, x)) : String(x))).join(' or ')
export function conditionText(s: Source, g: ConditionGroup) {
  return g.conditions.map(c => {
    const f = s.cols.find(x => x.path === c.field), name = f?.label ?? c.field
    if (c.op === 'is_true' || c.op === 'is_false') return `${c.op === 'is_true' ? '' : 'not '}${name}`
    return `${name} ${NO_VALUE_OPERATORS.includes(c.op) ? OPERATOR_LABELS[c.op] : c.op === 'includes_any' ? `is ${valueText(f, c.value)}` : c.op === 'includes_none' ? `is not ${valueText(f, c.value)}` : c.op.endsWith('_days') ? OPERATOR_LABELS[c.op].replace('(days)', `${c.value} days`) : `${OPERATOR_LABELS[c.op]} ${valueText(f, c.value)}`}`
  }).join(g.match === 'any' ? ', or ' : ' and ')
}

/** Local time is the timestamp plus what the clock is ahead of UTC, which changes twice a year in many places. */
const shifts = new Map<string, { until: number; ahead: number }[]>()
function shiftsOf(timezone: string) {
  const known = shifts.get(timezone)
  if (known) return known
  const ahead = (t: number) => -new TZDate(t, timezone).getTimezoneOffset() * 60_000, out: { until: number; ahead: number }[] = []
  let at = Date.UTC(2000, 0, 1)
  for (const last = Date.UTC(2051, 0, 1); at < last; at += 7 * DAY) {
    if (ahead(at) === ahead(at + 7 * DAY)) continue
    let lo = at, hi = at + 7 * DAY
    while (hi - lo > 60_000) { const mid = Math.floor((lo + hi) / 120_000) * 60_000; if (ahead(mid) === ahead(lo)) lo = mid; else hi = mid }
    out.push({ until: hi, ahead: ahead(at) })
  }
  out.push({ until: Infinity, ahead: ahead(at) })
  shifts.set(timezone, out)
  return out
}
type Span = { start: number; end: number; from: string | null; to: string | null }
function aheadSql(x: string, timezone: string, { start, end }: Pick<Span, 'start' | 'end'>) {
  const all = shiftsOf(timezone), first = all.findIndex(s => s.until > start), used = all.slice(first, all.findIndex(s => s.until >= end) + 1)
  return used.length > 1 ? `(case ${used.slice(0, -1).map(s => `when ${x} < ${s.until} then ${s.ahead}`).join(' ')} else ${used.at(-1)!.ahead} end)` : String(used[0].ahead)
}

/** Conditions that SQL has no exact words for are checked by the same function every other filter in the CRM uses. */
function fits(c: Condition, value: unknown) {
  const [object, key] = c.field.split('.')
  return matchesCondition({ [object]: c.field.endsWith('.phone') ? { phone: formatPhone(value as string | null), phone_raw: value } : { [key]: value } }, c)
}

/** One SELECT being put together: which tables it needs and the values bound to it. */
class Sql {
  params: Record<string, unknown> = {}
  aliases = new Set<string>()
  source: Source
  timezone: string
  span: Span
  constructor(source: Source, timezone: string, span: Span) { this.source = source; this.timezone = timezone; this.span = span }
  bind(value: unknown) { const name = `v${Object.keys(this.params).length}`; this.params[name] = value; return `@${name}` }
  use(c: Col) { for (const j of c.join ?? []) this.aliases.add(j); return c.sql }
  /** "YYYY-MM-DD" in the account's time zone. */
  day(c: Col, span: Pick<Span, 'start' | 'end'> = this.span) {
    const x = this.use(c), local = `date((${x} + ${aheadSql(x, this.timezone, span)}) / 1000, 'unixepoch')`
    return c.day ? `(case when typeof(${x}) = 'text' then substr(${x}, 1, 10) else ${local} end)` : local
  }
  bucket(c: Col, by: Bucket) {
    const x = this.use(c), local = `(${x} + ${aheadSql(x, this.timezone, this.span)})`, d = c.day ? `cast(julianday(${this.day(c)}) - 2440587.5 as integer)` : `(${local} / ${DAY})`, at = `${d} * 86400, 'unixepoch'`, weekday = `((((${d} + 4) % 7) + 7) % 7)`
    return { day: `date(${at})`, week: `date((${d} - ${weekday}) * 86400, 'unixepoch')`, month: `strftime('%Y-%m-01', ${at})`, quarter: `strftime('%Y-', ${at}) || printf('%02d', (strftime('%m', ${at}) - 1) / 3 * 3 + 1) || '-01'`, weekday: `cast(${weekday} as text)`, hour: `cast((${local} / 3600000) % 24 as text)` }[by]
  }
  /** What makes two of them the same when grouping or counting different ones. */
  key(c: Col) { const x = this.use(c); return c.key ? c.key : c.loose ? `nullif(lower(trim(${x})), '')` : c.kind === 'checkbox' ? `coalesce(${x}, 0)` : x }
  inRange(c: Col) {
    const { start, end, from, to } = this.span, x = this.use(c)
    if (!from || !to) return `${x} is not null`
    return c.day ? `${this.day(c)} between ${quote(from)} and ${quote(to)}` : `${x} >= ${start} and ${x} < ${end}`
  }
  where(g: ConditionGroup | undefined): string | null {
    if (!g?.conditions.length) return null
    const all = g.conditions.map(c => this.condition(c))
    return all.length > 1 ? `(${all.join(g.match === 'any' ? ' or ' : ' and ')})` : all[0]
  }
  /** Only what counts for this teammate. */
  whose(who: Whose) {
    const x = this.use(colOf(this.source, this.source.mate)), one = `${x} = ${this.bind(who === 'me' || who === 'both' ? currentActor().by ?? FIRST_ID : who)}`
    return who === 'none' ? `${x} is null` : who === 'both' ? `(${one} or ${x} is null)` : one
  }
  /** Says the same as `matchesCondition` in shared/conditions.ts, which a test holds it to. */
  condition(c: Condition): string {
    const f = colOf(this.source, c.field), x = this.use(f), low = (v: unknown) => String(v).trim().toLowerCase()
    const values = [c.value].flat().map(v => (f.kind === 'member' && v === ME ? currentActor().by ?? FIRST_ID : v)), oneOf = () => `(${values.map(v => this.bind(low(v))).join(', ')})`
    if (f.many) {
      const { table, on } = f.many, has = (test: string) => `exists (select 1 from ${table} where ${on} and ${test})`, v = `lower(trim(${x}))`
      switch (c.op) {
        case 'is': case 'includes_any': return has(`${v} in ${oneOf()}`)
        case 'is_not': case 'includes_none': return `not ${has(`${v} in ${oneOf()}`)}`
        case 'includes_all': return `(${values.map(one => has(`${v} = ${this.bind(low(one))}`)).join(' and ')})`
        case 'is_empty': return `not ${has(`${x} is not null`)}`
        case 'is_not_empty': return has(`${x} is not null`)
        default: throw invalid(`"${c.op}" does not work on ${c.field}`)
      }
    }
    if (c.op === 'is_empty') return `coalesce(${x}, '') = ''`
    if (c.op === 'is_not_empty') return `coalesce(${x}, '') <> ''`
    if (f.kind === 'checkbox') return c.op === 'is_true' ? `${x} = 1` : `coalesce(${x}, 0) <> 1`
    if (f.kind === 'date' && c.op !== 'is') return this.dateCondition(f, c)
    if (f.number) {
      const n = this.bind(Number([c.value].flat()[0]))
      switch (c.op) { case 'is': return `${x} = ${n}`; case 'is_not': return `${x} is not ${n}`; case 'gt': return `${x} > ${n}`; case 'gte': return `${x} >= ${n}`; case 'lt': return `${x} < ${n}`; case 'lte': return `${x} <= ${n}`; default: throw invalid(`"${c.op}" does not work on ${c.field}`) }
    }
    // Only plain letters are the same in lower case to SQLite.
    const plain = f.kind === 'member' || f.kind !== 'phone' && values.every(v => /^[\x20-\x7e]*$/.test(String(v)) && !/^\+?[\d\s().-]{7,}$/.test(String(v).trim())), v = `lower(trim(coalesce(${x}, '')))`
    if (plain && (c.op === 'is' || (c.op === 'includes_any' && values.every(one => low(one))))) return `${v} in ${oneOf()}`
    if (plain && (c.op === 'is_not' || (c.op === 'includes_none' && values.every(one => low(one))))) return `${v} not in ${oneOf()}`
    return this.matches(c, x)
  }
  /** Which values are in that column, and which of them fit. SQL then only has to look for those. */
  matches(c: Condition, x: string) {
    const tables = `${typeof this.source.from === 'string' ? this.source.from : this.source.from(this.span, this.source.date ?? '')} ${this.source.joins.filter(([alias]) => this.aliases.has(alias)).map(j => j[1]).join(' ')}`
    const good = (sqlite.prepare(`select distinct ${x} from ${tables}`).pluck().all() as unknown[]).filter(v => fits(c, v))
    const list = `${x} in (select value from json_each(${this.bind(JSON.stringify(good.filter(v => v !== null)))}))`
    return good.includes(null) ? `(${list} or ${x} is null)` : `coalesce(${list}, 0)`
  }
  dateCondition(f: Col, c: Condition): string {
    const now = Date.now(), today = todayIn(this.timezone, now), days = Number(c.value), wide = { start: 0, end: 9e15 }
    // A birthday comes round every year.
    if (f.path === 'contact.date_of_birth' && c.op.endsWith('_days')) return this.matches(c, this.use(f))
    if (f.day) {
      const d = this.day(f, wide), at = typeof c.value === 'number' ? c.value : Date.parse(String(c.value)), day = /^\d{4}-\d{2}-\d{2}$/.test(String(c.value)) ? String(c.value) : todayIn(this.timezone, at), onTheDot = typeof c.value !== 'number' || startOf(day, this.timezone) === at
      switch (c.op) {
        case 'before': return `${d} ${onTheDot ? '<' : '<='} ${this.bind(day)}`
        case 'after': return `${d} > ${this.bind(day)}`
        case 'in_last_days': return `${d} between ${this.bind(addDay(today, -days))} and ${this.bind(today)}`
        case 'not_in_last_days': return `coalesce(${d}, '') < ${this.bind(addDay(today, -days))}`
        default: return `${d} between ${this.bind(today)} and ${this.bind(addDay(today, days))}`
      }
    }
    const x = this.use(f), at = typeof c.value === 'number' ? c.value : /^\d{4}-\d{2}-\d{2}$/.test(String(c.value)) ? startOf(String(c.value), this.timezone) : Date.parse(String(c.value)), dayStart = (n: number) => startOf(addDay(today, n), this.timezone)
    switch (c.op) {
      case 'before': return `${x} < ${this.bind(at)}`
      case 'after': return `${x} > ${this.bind(at)}`
      // Exactly midnight stands for that whole day.
      case 'in_last_days': return `(${x} >= ${this.bind(now - days * DAY)} or ${x} = ${this.bind(dayStart(-days))}) and ${x} <= ${this.bind(now)}`
      case 'not_in_last_days': return `(${x} is null or (${x} < ${this.bind(now - days * DAY)} and ${x} <> ${this.bind(dayStart(-days))}))`
      default: return `(${x} >= ${this.bind(now)} or ${x} = ${this.bind(dayStart(0))}) and ${x} <= ${this.bind(now + days * DAY)}`
    }
  }
}

/** One side of a chart: what the rows or the series are. `date` is the one the measure looks at. */
type Axis = { key: (q: Sql, date: Col | null) => string; /** Follows the date of each number. */ dates?: boolean; name?: (q: Sql) => string; many?: Col; only?: (q: Sql) => string }
type Cell = { row: string | null; series: string | null; name: string | null; values: (number | null)[] }
const OTHER = '~other', at = (row: string | null, series: string | null) => `${row ?? '\0'}|${series ?? '\0'}`
const colAxis = (c: Col): Axis => ({ key: q => `cast(${q.key(c)} as text)`, name: q => `min(${c.loose || c.key ? `trim(${q.use(c)})` : q.use(c)})`, many: c.many ? c : undefined })
/** The same, with everything that was not chosen added up under one key. What can hold several values has no rest: it would count some twice. */
function chosenAxis(c: Col, keys: (string | null)[]): Axis {
  const base = colAxis(c), some = keys.filter(k => k !== null), listed = (q: Sql) => `(${some.map(k => q.bind(k)).join(', ')})`
  if (c.many) return { ...base, only: q => { const k = base.key(q, null); return `(${some.length ? `${k} in ${listed(q)}` : '0'}${keys.includes(null) ? ` or ${k} is null` : ''})` } }
  if (!keys.length) return { ...base, key: () => quote(OTHER) }
  return { ...base, key: q => { const k = base.key(q, null); return `case${keys.includes(null) ? ` when ${k} is null then null` : ''}${some.length ? ` when ${k} in ${listed(q)} then ${k}` : ''} else ${quote(OTHER)} end` } }
}

function mentions(m: Resolved, q: Query, field: string) {
  return [q.groupBy?.field, q.splitBy, ...[q.filters, m.where, m.of, m.against].flatMap(g => g?.conditions.map(c => c.field) ?? [])].includes(field)
}
/** Not every SQLite can say this itself. */
function middle(values: (number | null)[]) {
  const v = values.filter(x => x !== null).sort((a, b) => a - b), n = v.length
  return n ? (v[(n - 1) >> 1] + v[n >> 1]) / 2 : null
}
/** Runs one question over one stretch of time. Numbers that look at different dates are asked one by one and put side by side. */
function ask(s: Source, q: Query, measures: Resolved[], span: Span, timezone: string, rows: Axis | null, series: Axis | null, whose?: Whose): Map<string, Cell> {
  const out = new Map<string, Cell>(), and = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(' and ')
  const collect = (text: string, sql: Sql, which: number[]) => {
    for (const r of sqlite.prepare(text).all(sql.params) as Record<string, any>[]) {
      const key = at(r.row_key, r.series_key), cell = out.get(key) ?? { row: r.row_key, series: r.series_key, name: r.name, values: measures.map(m => (counts(m) ? 0 : null)) }
      which.forEach((i, n) => { cell.values[i] = measures[i].op === 'median' ? middle(JSON.parse(r[`n${n}`] ?? '[]')) : r[`n${n}`] })
      out.set(key, cell)
    }
  }
  const usualOf = (m: Resolved) => s.usual && !mentions(m, q, s.usual.field) && s.usual.sql
  /** Everything after "select". Comes last, because by then it is known which tables are needed. */
  const rest = (sql: Sql, date: string, dateCol: Col | null, more?: string) => {
    const test = and(s.base, date === 'end' ? s.asOfEnd!(span.end) : dateCol && sql.inRange(dateCol), sql.where(q.filters), whose && sql.whose(whose), rows?.only?.(sql), series?.only?.(sql), more)
    const several = [...new Set([rows?.many, series?.many].filter(c => c !== undefined))].map(c => { sql.use(c); return `left join ${c.many!.table} on ${c.many!.on}` })
    return `from ${typeof s.from === 'string' ? s.from : s.from(span, date)} ${s.joins.filter(([alias]) => sql.aliases.has(alias)).map(j => j[1]).join(' ')} ${several.join(' ')} ${test && `where ${test}`}`
  }
  const all = measures.map((m, i) => ({ m, i })), once = rows?.dates ? all.filter(x => x.m.once) : []
  for (const { m, i } of once) {
    const sql = new Sql(s, timezone, span), dateCol = colOf(s, m.date), first = `select ${sql.key(m.field!)} who, ${series?.key(sql, dateCol) ?? 'null'} series_key, min(${sql.use(dateCol)}) at`, inner = rest(sql, m.date, dateCol, and(usualOf(m), sql.where(m.where)))
    collect(`select ${rows!.key(sql, { ...dateCol, sql: 'f.at', join: [] })} row_key, f.series_key, null name, count(*) n0 from (${first} ${inner} group by 1, 2) f group by 1, 2`, sql, [i])
  }
  // The same record can be here for two automations. Added up, it is still one.
  const added = s.record ? all.filter(x => ['sum', 'avg', 'median'].includes(x.m.op)) : []
  for (const { m, i } of added) {
    const sql = new Sql(s, timezone, span), dateCol = m.date === 'any' || m.date === 'end' ? null : colOf(s, m.date)
    sql.use(m.field!)
    const each = `select ${s.record!.key} id, ${rows?.key(sql, dateCol) ?? 'null'} row_key, ${series?.key(sql, dateCol) ?? 'null'} series_key, ${(rows?.name ?? series?.name)?.(sql) ?? 'null'} name, max(${m.field!.cents ?? m.field!.sql}) x ${rest(sql, m.date, dateCol, and(usualOf(m), sql.where(m.where)))} group by 1, 2, 3`
    collect(`select row_key, series_key, min(name) name, ${m.op === 'sum' ? 'coalesce(sum(x), 0)' : m.op === 'median' ? 'json_group_array(x)' : `${m.op}(x)`} n0 from (${each}) ${rows || series ? 'group by 1, 2' : ''}`, sql, [i])
  }
  for (const [date, group] of Map.groupBy(all.filter(x => !once.includes(x) && !added.includes(x)), x => x.m.date)) {
    const sql = new Sql(s, timezone, span), dateCol = date === 'any' || date === 'end' ? null : colOf(s, date)
    const values = group.map(({ m }) => {
      const usual = usualOf(m), when = (test: string) => (test ? ` filter (where ${test})` : ''), what = m.field && m.op !== 'count' ? `distinct ${sql.key(m.field)}` : s.record ? `distinct ${s.record.key}` : '*'
      if (m.op === 'rate') { const whole = and(usual, sql.where(m.against ?? m.of)), part = and(m.against ? usual : whole, sql.where(m.where)); return `1.0 * count(${what})${when(part)} / nullif(count(${what})${when(whole)}, 0)` }
      const test = when(and(usual, sql.where(m.where)))
      if (m.op === 'count' || m.op === 'unique') return `count(${what})${test}`
      sql.use(m.field!)
      const x = m.field!.cents ?? m.field!.sql
      return m.op === 'sum' ? `coalesce(sum(${x})${test}, 0)` : m.op === 'median' ? `json_group_array(${x})${test}` : `${m.op}(${x})${test}`
    })
    const row = rows?.key(sql, dateCol) ?? 'null', col = series?.key(sql, dateCol) ?? 'null', name = (rows?.name ?? series?.name)?.(sql) ?? 'null'
    collect(`select ${row} row_key, ${col} series_key, ${name} name, ${values.map((v, n) => `${v} n${n}`).join(', ')} ${rest(sql, date, dateCol)} ${rows || series ? 'group by 1, 2' : ''}`, sql, group.map(x => x.i))
  }
  return out
}

// ---- Dates along the bottom ----

type Slot = { key: string; label: string; title: string; from?: string; to?: string }
const monthText = (day: string, style: 'short' | 'long', year: boolean) => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: style, ...(year ? { year: 'numeric' } : {}) })
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const clock = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
/** Every step from the first day to the last, so days on which nothing happened are there too. */
function slots(by: Bucket, from: string, to: string): Slot[] {
  if (by === 'weekday') return WEEKDAYS.map((title, i) => ({ key: String(i), label: title.slice(0, 3), title }))
  if (by === 'hour') return Array.from({ length: 24 }, (_, h) => ({ key: String(h), label: clock(h), title: `${clock(h)} to ${clock((h + 1) % 24)}` }))
  const out: Slot[] = [], next = (d: string) => (by === 'day' ? addDay(d, 1) : by === 'week' ? addDay(d, 7) : `${addDay(d, by === 'month' ? 31 : 92).slice(0, 8)}01`)
  const quarter = (d: string) => `Q${(Number(d.slice(5, 7)) + 2) / 3}`
  for (let start = by === 'day' ? from : by === 'week' ? weekOf(from) : `${from.slice(0, 5)}${by === 'month' ? from.slice(5, 7) : String(Math.floor((Number(from.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`; start <= to; start = next(start)) {
    const first = start < from ? from : start, end = addDay(next(start), -1), last = end > to ? to : end
    out.push({ key: start, from: first, to: last, ...(by === 'day' ? { label: dayText(start), title: new Date(start).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) } : by === 'week' ? { label: dayText(first), title: spanText(first, last) }
      : by === 'month' ? { label: monthText(start, 'short', start.slice(5, 7) === '01' || (!out.length && start.slice(0, 4) !== to.slice(0, 4))), title: monthText(start, 'long', true) } : { label: `${quarter(start)}${start.slice(5, 7) === '01' || !out.length ? ` ${start.slice(0, 4)}` : ''}`, title: `${quarter(start)} ${start.slice(0, 4)}` }) })
  }
  return out
}
function fit(by: Bucket | undefined, from: string, to: string): Bucket {
  const length = daysBetween(from, to)
  if (by === 'weekday' || by === 'hour') return by
  const wanted = by ?? (length <= 31 ? 'day' : length <= 184 ? 'week' : 'month')
  return wanted === 'day' && length > MAX_POINTS ? fit('week', from, to) : wanted === 'week' && length / 7 > MAX_POINTS ? 'month' : wanted
}

// ---- Links to the list behind a number ----

/** All conditions as one list that must all be true, or null when they cannot be written that way. */
const flat = (...groups: (ConditionGroup | undefined)[]) => (groups.some(g => g && g.match === 'any' && g.conditions.length > 1) ? null : groups.flatMap(g => g?.conditions ?? []))
/** Only reports know these, so the list screens cannot filter by them. */
const REPORT_ONLY = ['opportunity.stages_reached', 'opportunity.lead_source', 'opportunity.days_in_stage', 'opportunity.days_to_close', 'opportunity.forecast']
function listLink(s: Source, q: Query, m: Resolved, span: Span, timezone: string, more: Condition[], whose?: Whose): string | null {
  // "Mine or nobody's" is no filter a list could show.
  if (whose === 'both') return null
  if (whose) more = [...more, whose === 'none' ? { field: s.mate, op: 'is_empty' } : { field: s.mate, op: 'includes_any', value: [whose] }]
  const own = { contacts: 'contact.', opportunities: 'opportunity.' }[s.key], limits = m.op === 'rate' ? null : flat(q.filters, m.where)
  if (!own || !limits || (m.date === 'end' && span.to !== todayIn(timezone))) return null
  let conditions = [...limits, ...(m.date === 'any' || m.date === 'end' || !span.from ? [] : [{ field: m.date, op: 'after', value: span.start - 1 }, { field: m.date, op: 'before', value: span.end }] as Condition[]), ...more]
  if (conditions.some(c => !c.field.startsWith(own) || REPORT_ONLY.includes(c.field))) return null
  const params = new URLSearchParams()
  if (s.key === 'opportunities') {
    const one = (field: string) => { const found = conditions.find(c => c.field === field && c.op === 'includes_any' && [c.value].flat().length === 1); return found && String([found.value].flat()[0]) }
    const all = listPipelines(), stage = one('opportunity.stage_id'), pipeline = one('opportunity.pipeline_id') ?? (stage ? all.find(p => p.stages.some(x => x.id === stage))?.id : all.length === 1 ? all[0].id : undefined)
    // That screen shows one pipeline at a time.
    if (!pipeline) return null
    const status = m.date === 'end' ? 'open' : one('opportunity.status')
    conditions = conditions.filter(c => c.field !== 'opportunity.pipeline_id' && !(status && c.field === 'opportunity.status'))
    if (status !== 'open') params.set('status', status ?? 'all')
    params.set('pipeline', pipeline)
  }
  if (conditions.length) params.set('filters', JSON.stringify({ match: 'all', conditions }))
  return `/${s.key}${params.size ? `?${params}` : ''}`
}
/** Numbers about right now that have a screen of their own. */
const SCREENS: Record<string, string> = { 'conversations.needs_reply': '/conversations?view=needs_reply', 'conversations.open': '/conversations?view=all', 'tasks.overdue': '/tasks', 'tasks.open': '/tasks', 'approvals.pending': '/review' }

// ---- Asking ----

const byValue = (a: number | null, b: number | null, dir: 1 | -1) => (a == null || b == null ? Number(a == null) - Number(b == null) : (a - b) * dir)
/** Answers a question. `range` is what the page is set to, for questions without a range of their own. */
export function runQuery(given: Query, { range = DEFAULT_RANGE, type = 'table', who }: { range?: string; type?: WidgetType; /** Only what counts for one teammate, as in every list. */ who?: Whose } = {}): WidgetData {
  const q = checkQuery(given), s = sourceOf(q.source), measures = (type === 'number' ? q.measures.slice(0, 1) : q.measures).map(m => resolve(s, m, q))
  const whose = who && colThere(s, s.mate) ? who : undefined
  if (['messages', 'replies', 'team'].includes(s.key)) readyMessages()
  const { timezone } = getAccount(), chosen = q.range ?? range, period = chosen === ALL_TIME ? null : resolveRange(chosen, todayIn(timezone))
  const spanOf = (from: string, to: string): Span => ({ from, to, start: startOf(from, timezone), end: startOf(addDay(to, 1), timezone) })
  const span: Span = period ? spanOf(period.from, period.to) : { start: 0, end: 9e15, from: null, to: null }
  const moment = measures.every(m => m.date === 'any'), before = period && !moment && (type === 'number' ? q.compare !== false : q.compare) ? spanOf(period.before.from, period.before.to) : null
  const run = (over: Span, rows: Axis | null, series: Axis | null, which = measures) => ask(s, q, which, over, timezone, rows, series, whose)
  const nameOf = (c: Col, key: string | null, name: string | null) => (key === OTHER ? 'Other' : key === null ? c.blank ?? `No ${c.label.toLowerCase()}` : c.kind === 'checkbox' ? (key === '1' ? 'Yes' : 'No') : c.options?.find(o => (c.loose ? o.value.trim().toLowerCase() === key : o.value === key))?.label ?? (c.options && !c.loose ? 'No longer there' : name ?? key))
  const place = (c: Col, key: string | null) => { const i = c.options?.findIndex(o => (c.loose ? o.value.trim().toLowerCase() === key : o.value === key)) ?? -1; return i < 0 ? undefined : i }
  const look = (c: Col, key: string | null) => ({ slot: key === OTHER ? undefined : place(c, key), ...(key && /\.(status|result)$/.test(c.path) && TONES[key] ? { tone: TONES[key] } : {}) })
  /** "Sales: Demo" is just "Demo" when everything is from Sales. */
  const shorten = <T extends { label: string }>(c: Col, list: T[]) => { const first = list.map(x => (x.label.includes(': ') ? x.label.split(': ')[0] : null)).filter(x => x !== null); return c.nested && first.length && new Set(first).size === 1 ? list.map(x => (x.label.startsWith(`${first[0]}: `) ? { ...x, label: x.label.slice(first[0]!.length + 2) } : x)) : list }

  // What the series are.
  const split = q.splitBy ? colOf(s, q.splitBy) : null
  let seriesKeys: (string | null)[] = [null], seriesAxis: Axis | null = null, columns: DataColumn[]
  if (split) {
    const totals = [...run(span, null, colAxis(split)).values()], best = totals.toSorted((a, b) => byValue(a.values[0], b.values[0], -1)).filter(c => c.values[0]), top = best.slice(0, MAX_SERIES)
    const order = (key: string | null) => (key === null ? 1e6 : place(split, key) ?? 1e5)
    seriesKeys = (split.options ? top.toSorted((a, b) => order(a.series) - order(b.series)) : top).map(c => c.series)
    seriesAxis = chosenAxis(split, seriesKeys)
    if (best.length > top.length && !split.many) seriesKeys.push(OTHER)
    const sums = run(span, null, seriesAxis), then = before && run(before, null, seriesAxis), names = new Map(totals.map(c => [c.series, c.name]))
    columns = shorten(split, seriesKeys.map(key => ({ key: key ?? 'none', label: nameOf(split, key, names.get(key) ?? null), format: measures[0].format, total: sums.get(at(null, key))?.values[0] ?? null, ...(then ? { before: then.get(at(null, key))?.values[0] ?? null } : {}), better: measures[0].better, adds: measures[0].adds, ...look(split, key) })))
  } else {
    const totals = run(span, null, null).get(at(null, null))?.values ?? [], then = before && run(before, null, null).get(at(null, null))?.values
    columns = measures.map((m, i) => ({ key: `m${i}`, label: m.label, format: m.format, total: totals[i] ?? null, ...(then ? { before: m.date === 'any' ? null : then[i] ?? null } : {}), better: m.better, adds: m.adds, link: (!q.filters && !whose && m.plain && SCREENS[`${s.key}.${q.measures[i].metric}`]) || (listLink(s, q, m, span, timezone, [], whose) ?? undefined) }))
  }
  const valuesAt = (cells: Map<string, Cell>, row: string | null) => (split ? seriesKeys.map(k => cells.get(at(row, k))?.values[0] ?? (counts(measures[0]) ? 0 : null)) : cells.get(at(row, null))?.values ?? measures.map(m => (counts(m) ? 0 : null)))

  // What the rows are.
  let rows: DataRow[] = [], group: string | null = null, time = false, trend: WidgetData['trend'], hidden = ''
  const groupCol = q.groupBy && q.groupBy.field !== 'date' ? colOf(s, q.groupBy.field) : null
  const bounds = (c: Col): [string, string] | null => {
    const sql = new Sql(s, timezone, span), day = sql.day(c), only = [s.base, `${sql.use(c)} is not null`].filter(Boolean).join(' and ')
    const found = sqlite.prepare(`select min(${day}) a, max(${day}) b from ${typeof s.from === 'string' ? s.from : s.from(span, c.path)} ${s.joins.filter(([alias]) => sql.aliases.has(alias)).map(j => j[1]).join(' ')} where ${only}`).get(sql.params) as { a: string | null; b: string | null }
    return found.a && found.b ? [found.a, found.b] : null
  }
  /** From the first to the last day anything happened, when the range has no ends of its own. */
  const stretch = (cols: Col[]): [string, string] | null => { const all = cols.map(bounds).filter(b => b !== null); return all.length ? [all.map(b => b[0]).sort()[0], all.map(b => b[1]).sort().at(-1)!] : null }
  const dated = [...new Set(measures.map(m => m.date).filter(d => d !== 'any' && d !== 'end'))].map(d => colOf(s, d))
  const timeAxis = (by: Bucket, c: Col | null): Axis => ({ key: (sql, date) => sql.bucket(c ?? date!, by), dates: !c })

  if (q.groupBy && (!groupCol || groupCol.kind === 'date')) {
    const ends = groupCol || !period ? stretch(groupCol ? [groupCol] : dated) : [period.from, period.to] as [string, string], by = ends && fit(q.groupBy.by, ...ends)
    time = true
    group = by ? BUCKET_LABELS[by] : 'Date'
    if (ends && by) {
      const axis = timeAxis(by, groupCol), cells = run(span, axis, seriesAxis), then = before && !groupCol ? run(before, axis, seriesAxis) : null, earlier = then && slots(by, before!.from!, before!.to!)
      rows = slots(by, ...ends).map((slot, i) => {
        const inside = slot.from && !groupCol ? spanOf(slot.from, slot.to!) : null, links = inside ? measures.map(m => listLink(s, q, m, inside, timezone, [], whose)) : []
        return { key: slot.key, label: slot.label, title: slot.title, values: valuesAt(cells, slot.key), ...(then ? { before: earlier![i] ? valuesAt(then, earlier![i].key) : columns.map(() => null) } : {}), ...linked(links) }
      })
    }
  } else if (groupCol) {
    group = groupCol.label
    const all = [...run(span, colAxis(groupCol), null).values()], limit = Math.min(200, q.limit ?? LIMITS[type]), natural = q.sort === 'label' || (!q.sort && !!groupCol.ordered)
    const order = (key: string | null) => (key === null ? 1e6 : place(groupCol, key) ?? 1e5), dir = q.dir === 'asc' ? 1 : -1
    // The first number decides, and a tie goes to the next one.
    const worth = (a: Cell, b: Cell) => { for (let i = 0; i < measures.length; i++) { const d = byValue(a.values[i], b.values[i], dir); if (d) return d } return 0 }
    const names = (c: Cell) => nameOf(groupCol, c.row, c.name)
    let sorted = all.filter(c => c.values.some((v, i) => v || (v === 0 && !counts(measures[i])))).toSorted(natural ? (a, b) => (order(a.row) - order(b.row) || byName(names(a), names(b))) * (q.dir === 'desc' ? -1 : 1) : worth)
    // Every stage of a pipeline belongs in the picture, also the empty ones.
    if (natural && groupCol.ordered && groupCol.path.includes('stage')) { const seen = new Set(sorted.map(c => c.row)), part = new Set(listPipelines().filter(p => p.stages.some(x => seen.has(x.id))).flatMap(p => p.stages.map(x => x.id))), none = groupCol.options!.filter(o => part.has(o.value) && !seen.has(o.value)).map(o => ({ row: o.value, series: null, name: null, values: valuesAt(new Map(), null) })); sorted = [...sorted, ...none].sort((a, b) => (order(a.row) - order(b.row)) * (q.dir === 'desc' ? -1 : 1)) }
    // One name less would only be swapped for "Other".
    const top = sorted.length === limit + 1 ? sorted : sorted.slice(0, limit), rest = sorted.length - top.length, other = rest > 0 && !groupCol.many
    const keys = top.map(c => c.row), axis = chosenAxis(groupCol, keys), cells = split || other ? run(span, axis, seriesAxis) : new Map(all.map(c => [at(c.row, null), c])), then = before && run(before, axis, seriesAxis)
    rows = shorten(groupCol, top.map((c): DataRow => {
      const pick: Condition[] = c.row === null ? [{ field: groupCol.path, op: 'is_empty' }] : groupCol.kind === 'checkbox' ? [{ field: groupCol.path, op: c.row === '1' ? 'is_true' : 'is_false' }] : groupCol.options ? [{ field: groupCol.path, op: 'includes_any', value: [c.row] }] : [{ field: groupCol.path, op: 'is', value: names(c) }]
      const own = c.row !== null && groupCol.link?.(c.row), failed = (m: Resolved) => m.where?.conditions.some(x => /^(run|step)\.status$/.test(x.field) && String(x.value) === 'failed')
      const links = own ? measures.map(m => (own.startsWith('/workflows/') && failed(m) ? `${own}${own.includes('?') ? '&' : '?tab=people&'}show=failed` : own)) : measures.map(m => listLink(s, q, m, span, timezone, pick, whose))
      return { key: c.row, label: names(c), values: valuesAt(cells, c.row), ...(then ? { before: valuesAt(then, c.row) } : {}), ...look(groupCol, c.row), ...linked(links) }
    }))
    if (rest > 0 && !other) hidden = `Shows ${top.length} of ${sorted.length}.`
    if (other) rows.push({ key: OTHER, label: 'Other', title: `${rest} more`, values: valuesAt(cells, OTHER), ...(then ? { before: valuesAt(then, OTHER) } : {}), other: true })
  } else if (type === 'number' && period && period.from !== period.to && dated.length) {
    const by = fit(undefined, period.from, period.to), cells = run(span, timeAxis(by, null), null)
    trend = slots(by, period.from, period.to).map(slot => valuesAt(cells, slot.key)[0])
  }

  const standing = measures.every(m => m.date === 'any' || (m.date === 'end' && !period))
  const help = [...new Set(measures.map(m => m.help))], about = [measures.length > 1 ? measures.map(m => `${m.label}: ${m.help}`).join('\n') : help[0], q.filters && `Only where ${conditionText(s, q.filters)}.`, !standing && q.range && `Always shows ${rangeLabel(q.range).replace(/^./, c => c.toLowerCase())}.`, standing && 'This is how it stands right now, whatever dates you pick.', !!groupCol?.many && 'One can be in several rows, so they add up to more than the total.', !!groupCol && s.record?.apart.includes(groupCol.path) && s.record.note, hidden].filter(Boolean).join('\n')
  return { columns, rows, group, time, split: !!split, ...(trend ? { trend } : {}), about, period: moment ? null : period, ...(standing ? { now: true } : {}), ...(groupCol?.kind === 'member' ? { people: true } : {}) }
}
/** What is behind a number of a teammate, the newest first. */
export function workOf(memberId: string, what: string, range: string): WorkItem[] {
  readyMessages()
  const { timezone } = getAccount(), period = range === ALL_TIME ? null : resolveRange(range, todayIn(timezone)) ?? resolveRange(DEFAULT_RANGE, todayIn(timezone))!
  const span = period ? { start: startOf(period.from, timezone), end: startOf(addDay(period.to, 1), timezone) } : { start: 0, end: 9e15 }
  const found = sqlite.prepare(`select tw.at, tw.id, v.id talk, coalesce(t.title, ap.title, o.name) title, coalesce(nullif(trim(c.first_name || ' ' || c.last_name), ''), c.email, c.phone) name from ${teamWork(span)} tw
    left join contacts c on c.id = tw.contact_id left join conversations v on v.id = tw.talk left join tasks t on t.id = tw.id and tw.what = 'task' left join appointments ap on ap.id = tw.id and tw.what = 'meeting' left join opportunities o on o.id = tw.id and tw.what = 'won'
    where tw.what = ? and tw.who = ? and tw.at >= ? and tw.at < ? order by tw.at desc limit 200`).all(what, memberId, span.start, span.end) as { at: number; id: string | null; talk: string | null; title: string | null; name: string | null }[]
  const to: Record<string, string> = { task: '/tasks?open=', meeting: '/calendar?appointment=', won: '/opportunities?deal=' }
  return found.map(f => ({ at: f.at, title: f.title ?? f.name, about: f.title && f.name && !f.title.includes(f.name) ? f.name : null, link: to[what] ? `${to[what]}${f.id}` : f.talk && `/conversations/${f.talk}` }))
}
/** One link for the whole row when every number leads to the same place. */
function linked(links: (string | null)[]): Pick<DataRow, 'link' | 'links'> {
  if (!links.some(Boolean)) return {}
  return links.every(l => l === links[0]) ? { link: links[0]! } : { links }
}
