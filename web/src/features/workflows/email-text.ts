import { TZDate } from '@date-fns/tz'
import type { EmailStats, Wording } from '@shared/campaigns'
import type { DayKey, EmailSettings, Sending } from '@shared/types'

// ---- How numbers read ----

/** "42%", or "6.1%" when it is small enough for the rest to matter. Null when there is nothing to divide by. */
export function percent(n: number, of: number) {
  if (!of) return null
  const p = (n / of) * 100
  return `${p > 0 && p < 10 ? Math.round(p * 10) / 10 : Math.round(p)}%`
}
export const midSentence = (text: string) => text.replace(/^(To|Ye)/, t => t.toLowerCase())

/** The wording that is really ahead: at least 60 people each, and a gap that chance alone would make less than once in 20 times. */
export function leader<V extends Pick<EmailStats, 'contacted' | 'replied'> & { variantId: string }>(variants: V[]): string | null {
  const tried = variants.filter(v => v.contacted > 0).sort((a, b) => b.replied / b.contacted - a.replied / a.contacted)
  if (tried.length < 2) return null
  const [best, ...rest] = tried
  return rest.every(v => {
    if (Math.min(best.contacted, v.contacted) < 60) return false
    const all = (best.replied + v.replied) / (best.contacted + v.contacted), spread = Math.sqrt(all * (1 - all) * (1 / best.contacted + 1 / v.contacted))
    return spread > 0 && (best.replied / best.contacted - v.replied / v.contacted) / spread > 1.96
  }) ? best.variantId : null
}

// ---- When it sends ----

export const WEEK: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
export const DAY_NAME: Record<DayKey, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
const BY_NUMBER: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
export const minutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
export const clock = (hhmm: string) => { const at = minutes(hhmm); if (at === 1440) return 'midnight'; const h = Math.floor(at / 60), m = at % 60; return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}` }
/** "Monday to Friday", "every day" or "Monday, Wednesday and Friday". */
export function daysText(days: DayKey[]) {
  const on = WEEK.filter(d => days.includes(d)), first = WEEK.indexOf(on[0])
  if (!on.length) return 'no days'
  if (on.length === 7) return 'every day'
  if (on.length > 2 && WEEK.indexOf(on.at(-1)!) - first === on.length - 1) return `${DAY_NAME[on[0]]} to ${DAY_NAME[on.at(-1)!]}`
  const names = on.map(d => DAY_NAME[d])
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
}
type Windows = Sending['windows']
/** The days with at least one window. */
export const openDays = (windows: Windows) => WEEK.filter(d => windows.some(w => w.days.includes(d) && w.start < w.end))
export const isAnyTime = (windows: Windows) => openDays(windows).length === 7 && WEEK.every(d => windows.some(w => w.days.includes(d) && w.start === '00:00' && w.end >= '23:59'))
/** "Monday to Friday, 9 AM to 11 AM and 2 PM to 4 PM". Windows on the same days share a line. */
export function windowsText(windows: Windows): string {
  if (isAnyTime(windows)) return 'Any time'
  const by = Map.groupBy(windows.filter(w => w.days.length && w.start < w.end), w => WEEK.filter(d => w.days.includes(d)).join())
  return [...by.values()].map(all => `${daysText(all[0].days).replace(/^e/, 'E')}, ${all.toSorted((a, b) => a.start.localeCompare(b.start)).map(w => `${clock(w.start)} to ${clock(w.end)}`).join(' and ')}`).join('. ') || 'Never, no day is picked'
}
/** The first moment it may send from `now` on. Null when its days are over or none are picked. */
export function firstOpening(s: Pick<Sending, 'windows' | 'timezone' | 'startDate' | 'endDate'>, now = Date.now()): number | null {
  const today = new TZDate(now, s.timezone)
  for (let i = 0; i < 400; i++) {
    const day = new TZDate(today.getFullYear(), today.getMonth(), today.getDate() + i, s.timezone)
    const text = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    if (s.endDate && text > s.endDate) return null
    if (s.startDate && text < s.startDate) continue
    const at = (hhmm: string) => new TZDate(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes(hhmm), s.timezone).getTime()
    const next = s.windows.filter(w => w.days.includes(BY_NUMBER[day.getDay()]) && w.start < w.end && at(w.end) > now).map(w => Math.max(now, at(w.start)))
    if (next.length) return Math.min(...next)
  }
  return null
}
export const aboutDays = (n: number) => (n <= 1 ? 'one day' : n > 45 ? `about ${Math.round(n / 30)} months` : n > 20 ? `about ${Math.round(n / 7)} weeks` : `about ${n} days`)

// ---- Writing ----

const strip = (html: string) => html.replace(/<br\s*\/?>|<\/(p|li|h\d|div|blockquote)>/gi, '\n').replace(/<[^<>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim()
export const plain = strip
const ROTATE = /\{\{\s*RANDOM\s*\|((?:[^{}]|\{\{[^{}]*\}\})*)\}\}/gi
/** A tag may be one of the choices. Loose braces and bars would end the text too early, so they go. */
export const rotate = (options: string[]) => `{{RANDOM | ${options.map(o => o.split(/(\{\{[^{}]*\}\})/).map((x, i) => (i % 2 ? x : x.replace(/[|{}\s]+/g, ' '))).join('').trim()).filter(Boolean).join(' | ')}}}`
/** The text with the first choice wherever it rotates. */
export const firstOf = (text: string) => text.replace(ROTATE, (_, all: string) => /^(?:[^|{}]|\{\{[^{}]*\}\})*/.exec(all)![0].trim())
export const wordCount = (html: string) => firstOf(strip(html)).replace(/\{\{[^}]*\}\}/g, 'word').split(/\s+/).filter(w => /[\p{L}\d]/u.test(w)).length

/** Phrases spam filters weigh against a first email. Words with an everyday meaning, such as "free" in "feel free", are left alone. */
const SPAM = ['100% free', 'absolutely free', 'act now', 'apply now', 'best price', 'buy now', 'call now', 'cash bonus', 'click below', 'click here', 'congratulations', 'double your', 'earn extra', 'exclusive deal', 'extra income', 'for free', 'free trial', 'get paid', 'guarantee', 'guaranteed', 'increase sales', 'incredible deal', 'limited time', 'lowest price', 'make money', 'money back', 'no obligation', 'no strings attached', 'once in a lifetime', 'order now', 'passive income', 'risk free', 'risk-free', 'satisfaction', 'save big', 'special offer', 'this is not spam', 'urgent', 'winner', 'work from home']
export const spamWords = (text: string) => { const low = ` ${text.toLowerCase().replace(/\s+/g, ' ')} `; return SPAM.filter(w => new RegExp(`(?<![\\p{L}\\d])${w}(?![\\p{L}\\d])`, 'u').test(low)).filter((w, _, all) => !all.some(o => o !== w && o.includes(w))) }
/** "[what you do]", left over from a ready-made email. */
export const leftToFill = (v: Pick<Wording, 'subject' | 'html'>) => [...new Set(`${v.subject}\n${strip(v.html)}`.match(/\[[^[\]\n]{3,80}\]/g) ?? [])]

export type Hint = { id: string; text: string; warn?: boolean }
/** Quiet advice about one email. At most what is worth acting on. */
export function hints(v: Pick<Wording, 'subject' | 'html'>, first: boolean): Hint[] {
  const text = strip(v.html), words = wordCount(v.html), out: Hint[] = []
  const left = leftToFill(v), spam = spamWords(`${v.subject} ${text}`), links = new Set(v.html.match(/href="https?:[^"]+"/g) ?? []).size
  if (left.length) out.push({ id: 'left', warn: true, text: `Still to fill in: ${left.join(', ')}` })
  if (words > 150) out.push({ id: 'long', text: `${words} words. ${first ? 'First emails' : 'Follow-ups'} under ${first ? 120 : 80} words get more replies` })
  if (firstOf(v.subject).length > 60) out.push({ id: 'subject', text: 'Long subject. Phones show about 40 letters' })
  if (spam.length) out.push({ id: 'spam', text: `Spam filters dislike ${spam.slice(0, 4).map(w => `"${w}"`).join(', ')}` })
  if (first && links > 1) out.push({ id: 'links', text: `${links} links. One or none lands in the inbox more often` })
  if (/[A-Z]{4,}.*[A-Z]{4,}/.test(v.subject.replace(/\{\{.*?\}\}/g, '')) || /!{2,}|!.*!.*!/.test(`${v.subject} ${text}`)) out.push({ id: 'loud', text: 'Capitals and exclamation marks read as shouting' })
  return out
}

/** Names other tools use for the same thing. The server knows these too, so an email can be pasted in as it is. */
const ALSO: Record<string, string> = { firstname: 'contact.first_name', lastname: 'contact.last_name', fullname: 'contact.name', name: 'contact.name', companyname: 'contact.company_name', company: 'contact.company_name', email: 'contact.email', phone: 'contact.phone', website: 'contact.website', jobtitle: 'contact.job_title', title: 'contact.job_title', city: 'contact.city', state: 'contact.state', country: 'contact.country', sendingaccountname: 'user.name', sendingaccountfirstname: 'user.first_name' }
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const TAG = /\{\{\s*([\w.-]+)\s*(\|[^{}]*)?\}\}/g
/** Gives a tag the word to use for people where it is blank. */
export const withFallback = (text: string, path: string, word: string) => text.replace(TAG, (all, name: string, fallback?: string) => (name === path && !fallback ? `{{${path} | ${word.replace(/[|{}]/g, '').trim()}}}` : all))
/** Fills an email here, for a person who is not in the CRM yet. Blank tags come back in `blank`. */
export function fillLocally(text: string, record: Record<string, unknown>) {
  const blank = new Set<string>()
  const lead = Object.fromEntries(Object.entries((record.lead ?? {}) as object).map(([k, v]) => [squash(k), v]))
  const valueOf = (path: string): unknown => (path.startsWith(VAR) ? lead[squash(path.slice(VAR.length))] : path.includes('.') ? path.split('.').reduce<any>((at, key) => at?.[key], record) : lead[squash(path)] ?? (ALSO[squash(path)] ? valueOf(ALSO[squash(path)]) : undefined))
  const out = firstOf(text).replace(TAG, (_, path: string, fallback?: string) => {
    const value = valueOf(path), other = fallback?.slice(1).trim()
    if (value == null || value === '') { if (!other) blank.add(path); return other ?? '' }
    return String(value)
  })
  return { text: out, blank: [...blank] }
}

/** Extra columns of an import are used as {{lead.column_name}}. */
export const VAR = 'lead.'
export const varKey = (header: string) => header.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'column'

/** Whether an email goes out as plain text. `first`: nobody can have had one before it. */
export const goesPlain = (textOnly: EmailSettings['textOnly'], first: boolean) => textOnly === 'all' || (textOnly === 'first' && first)

const ADDRESS = /^[^\s@]+@[a-z\d-]+(\.[a-z\d-]+)+$/, DOMAIN = /^[a-z\d-]+(\.[a-z\d-]+)*\.[a-z]{2,}$/
/**
 * What a list of people or companies to leave alone says, from the one column that holds them. A customer list often has a website next to
 * each address, and taking that too would block the whole company.
 */
export function toBlock(rows: string[][]): string[] {
  const cells = rows.map(r => r.map(c => c.trim().toLowerCase().replace(/^(https?:\/\/(www\.)?|www\.|@)|\/.*$/g, ''))), columns = Array.from({ length: Math.max(0, ...cells.map(r => r.length)) }, (_, i) => cells.map(r => r[i] ?? ''))
  const best = (pattern: RegExp) => columns.map(values => ({ values, n: values.filter(v => pattern.test(v)).length })).filter(c => c.n).sort((a, b) => b.n - a.n)[0]?.values
  return [...new Set((best(ADDRESS) ?? best(DOMAIN) ?? []).filter(v => ADDRESS.test(v) || DOMAIN.test(v)))]
}
