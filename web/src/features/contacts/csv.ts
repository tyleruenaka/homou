import { format } from 'date-fns'
import Papa from 'papaparse'
import type { FieldKind } from '@shared/fields'
import type { ContactView, CustomField } from '@shared/types'
import type { Consent } from '@shared/widget'
import { phoneText, readNumber } from '@/lib/format'
import { valueText } from './data'

/** A place a spreadsheet column can go. `names` are the headings other apps use for it. */
export type Target = { id: string; label: string; kind: FieldKind | 'tags' | 'dnd' | 'type' | 'agreed' | 'moment'; names: string[]; options?: string[]; folder?: string | null }
const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const t = (id: string, label: string, names: string, kind: Target['kind'] = 'text'): Target => ({ id, label, kind, names: [squash(label), ...names.split(' ').filter(Boolean)] })
export const importTargets = (fields: CustomField[]): Target[] => [
  t('name', 'Full name', 'name contactname contact displayname clientname customername'), t('firstName', 'First name', 'first givenname fname'), t('lastName', 'Last name', 'last surname familyname lname'),
  t('email', 'Email', 'emailaddress primaryemail workemail email1value email1 mail', 'email'), t('phone', 'Phone', 'phonenumber mobile mobilephone mobilenumber mobilephonenumber cell cellphone telephone tel primaryphone workphone businessphone phone1value phone1', 'phone'),
  t('additionalEmails', 'Other emails', 'otheremail secondaryemail personalemail homeemail alternateemail additionalemail additionalemails email2 email2value email2address', 'email'), t('additionalPhones', 'Other phones', 'otherphone homephone officephone secondaryphone alternatephone additionalphone additionalphones phone2 phone2value', 'phone'),
  t('companyName', 'Company', 'companyname organization organisation organizationname organization1name business businessname account accountname firm associatedcompany primaryassociatedcompany primarycompany'), t('jobTitle', 'Job title', 'title position role organizationtitle organization1title'),
  t('tags', 'Tags', 'tag labels label groups categories', 'tags'), t('type', 'Type (lead or customer)', 'type contacttype', 'type'), t('source', 'Source', 'leadsource contactsource'), t('website', 'Website', 'url web site companywebsite website1value websiteurl webpage', 'url'),
  t('address1', 'Street address', 'address street address1 address1street streetaddress1 addressline1'), t('city', 'City', 'town address1city'), t('state', 'State', 'province region address1region st'), t('postalCode', 'Postal code', 'zip zipcode postcode address1postalcode'), t('country', 'Country', 'address1country'),
  t('timezone', 'Timezone', ''), t('dateOfBirth', 'Birthday', 'dateofbirth dob birthdate', 'date'), t('dnd', 'Do not contact', 'dnd donotdisturb donotcontact unsubscribed optedout optout', 'dnd'),
  ...fields.filter(f => f.object === 'contact').map((f): Target => ({ id: `custom.${f.key}`, label: f.name, kind: f.type, names: [squash(f.name), squash(f.key)], options: f.options, folder: f.folder })),
]
/** A column with names or email addresses of teammates. The import turns them into ids. */
export const ASSIGNED = 'assignedTo'
/** What a file of contacts can say about texts, next to everything else. */
export const contactTargets = (fields: CustomField[], team = false): Target[] => [
  ...importTargets(fields), ...(team ? [t(ASSIGNED, 'Assigned to', 'assigned assigneduser owner contactowner recordowner accountowner leadowner salesrep teammate')] : []), t('texts', 'Agreed to texts', 'textconsent smsconsent smsoptin textoptin', 'agreed'), t('texts.at', 'When asked about texts', 'smsconsentdate textconsentdate smsoptindate', 'moment'),
  t('texts.where', 'Where asked about texts', 'smsconsentsource textconsentsource smsoptinsource'), t('texts.phone', 'Number asked about texts', '', 'phone'),
]
const EMAIL = /^\S+@\S+\.\S+$/, PHONE = /^\+?[\d\s().-]{10,20}$/

/** `lines` says where each person is in the file, so a row can be found again in the spreadsheet. */
export type Sheet = { headers: string[]; rows: string[][]; lines: number[] }
/** Excel often saves accents the old Windows way, which is not valid UTF-8. */
export function decodeCsv(bytes: ArrayBuffer) {
  if (new Uint8Array(bytes)[0] === 0xff) return new TextDecoder('utf-16le').decode(bytes)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return new TextDecoder('windows-1252').decode(bytes) }
}
/** Reads a file. When the first line is already a person rather than headings, columns are just numbered. */
export function readCsv(raw: string): Sheet {
  let text = raw.replace(/^\uFEFF/, ''), found = Papa.parse<string[]>(text)
  // A quotation mark that is never closed takes every line below it along as one cell. Without that mark they are people again.
  for (let i = 0; i < 25; i++) {
    const at = found.errors.find(e => e.type === 'Quotes')?.index
    if (!at || text[at - 1] !== '"') break
    text = text.slice(0, at - 1) + text.slice(at)
    found = Papa.parse<string[]>(text)
  }
  // Empty rows go, but the ones below them keep the number they have in the spreadsheet.
  const full = found.data.flatMap((r, i) => (r.some(c => c.trim()) ? [i] : []))
  const all = full.map(i => found.data[i].map(c => c.trim().replace(/^'(?=[=+@-])/, '')))
  const width = Math.max(0, ...all.slice(0, 50).map(r => r.length))
  const headless = all[0]?.some(c => EMAIL.test(c) || (PHONE.test(c) && /\d{7}/.test(c.replace(/\D/g, ''))))
  const headers = Array.from({ length: width }, (_, i) => (!headless && all[0]?.[i]) || `Column ${i + 1}`)
  return { headers, rows: headless ? all : all.slice(1), lines: full.slice(headless ? 0 : 1).map(i => i + 1) }
}
const MORE: Record<string, string> = { email: 'additionalEmails', phone: 'additionalPhones' }
/** Matches each column to a field by its heading, or by what is in it. Each field is used once. */
export function guessTargets({ headers, rows }: Sheet, targets: Target[]): (string | null)[] {
  const used = new Set<string>()
  const take = (id: string | undefined) => { if (!id || used.has(id)) return null; used.add(id); return id }
  const out: (string | null)[] = headers.map(() => null), asked = (h: string) => targets.find(x => x.names.includes(squash(h)))?.id
  const look = (find: (h: string) => string | undefined) => headers.forEach((h, i) => { out[i] ??= take(find(h)) })
  // "Job title" goes before "Title", which is a "Mr." in Outlook. A second phone or email column goes to the other ones.
  look(h => targets.find(x => x.names[0] === squash(h))?.id)
  look(asked)
  look(h => { const other = MORE[asked(h) ?? '']; return targets.find(x => x.id === other)?.id })
  return out.map((found, i) => {
    if (found) return found
    const seen = rows.slice(0, 50).map(r => r[i]).filter(Boolean), most = (re: RegExp) => seen.length > 0 && seen.filter(v => re.test(v)).length > seen.length / 2
    return most(EMAIL) ? take('email') : most(PHONE) ? take('phone') : null
  })
}
/** Google Contacts puts this between several values in one cell. */
const AND = ' ::: '
const pieces = (v: string) => (v.includes(AND) ? v.split(AND) : /[;|]/.test(v) ? v.split(/[;|]/) : v.split(',')).map(s => s.trim()).filter(Boolean)
const YES = /^(1|true|yes|y|x|on|all)$/i
/** A day as "YYYY-MM-DD", or null when it is not one. `dayFirst` is for 3/4/2026 meaning April 3. */
function toDay(v: string, dayFirst: boolean, past: boolean) {
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(v), parts = /^(\d{1,2})([/.-])(\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/.exec(v)
  let year: number, month: number, day: number
  if (iso) [year, month, day] = iso.slice(1).map(Number)
  else if (parts) {
    [month, day, year] = [Number(parts[1]), Number(parts[3]), Number(parts[4])]
    // Dots are only used with the day first. Elsewhere there is no month 13, whatever the rest of the column does.
    if (month > 12 || (day <= 12 && (dayFirst || parts[2] === '.'))) [month, day] = [day, month]
  } else {
    // Date reads "Room 5" as a day in May, so there has to be a month, a day and a year in it.
    const d = /(^|[^a-z])(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(v) && /\d\D+\d/.test(v) ? new Date(v) : null
    if (!d || Number.isNaN(d.getTime())) return null
    ;[year, month, day] = [d.getFullYear(), d.getMonth() + 1, d.getDate()]
  }
  const now = new Date().getFullYear()
  if (year < 100) year += year + 2000 > now + 20 ? 1900 : 2000
  // 3/4/49 is not a birthday that is still to come.
  if (past && year > now) year -= 100
  const at = new Date(year, month - 1, day)
  return at.getMonth() === month - 1 && at.getDate() === day ? format(at, 'yyyy-MM-dd') : null
}
/** Whether a column writes 31/12/2026. One day after the 12th gives it away. */
export const isDayFirst = (rows: string[][], i: number) => rows.some(r => /^(1[3-9]|2\d|3[01])[/-]\d{1,2}[/-]\d/.test(r[i] ?? ''))
/** "Okafor, Ngozi" the way people say it. What comes after the comma in "Ann Lee, MD" is no first name. */
const spoken = (v: string) => v.replace(/^([^,]+),\s*(?!\s|(?:jr|sr|i{1,3}|iv|md|phd|dds|cpa|esq|mba|rn|inc|llc|ltd|gmbh)\b)([^,]+)$/i, '$2 $1')
const isZone = (v: string) => { try { return !!new Intl.DateTimeFormat('en-US', { timeZone: v }) } catch { return false } }
/** "yes" is every way. Our own export names the ways when it is not all of them. */
function blocks(v: string) {
  if (YES.test(v)) return { all: true }
  const on = { sms: /text|sms/i.test(v), email: /e-?mail/i.test(v), call: /call|phone/i.test(v) }, some = Object.entries(on).filter(([, yes]) => yes)
  return some.length ? Object.fromEntries(some) : null
}
const AGREED: Record<string, [info: boolean, marketing: boolean]> = { all: [true, true], info: [true, false], marketing: [false, true], none: [false, false] }
const KINDS: Record<string, keyof typeof AGREED> = { 'information and marketing': 'all', both: 'all', 'information only': 'info', information: 'info', 'marketing only': 'marketing', marketing: 'marketing', 'did not agree': 'none', no: 'none', n: 'none', false: 'none', '0': 'none' }
/** Only what is plain counts. A bare "yes" does not say to what, so it is not one to marketing. */
function agreement(v: string) {
  const kind = KINDS[v.toLowerCase()] ?? (/^(1|true|yes|y)$/i.test(v) ? 'info' : null), stopped = /^((texted )?stop|stopped|unsubscribed|opted out)$/i.test(v)
  return kind || stopped ? { info: AGREED[kind ?? 'none'][0], marketing: AGREED[kind ?? 'none'][1], ...(stopped && { stopped }) } : null
}
/** "2026-05-03 14:25", or only the day. */
function moment(v: string, dayFirst: boolean) {
  const time = /\d[ T]\d{1,2}:\d\d/.test(v) ? new Date(v.replace(' ', 'T')).getTime() : NaN, day = Number.isNaN(time) ? toDay(v, dayFirst, true) : null
  return day ? new Date(`${day}T00:00`).getTime() : Number.isNaN(time) ? null : time
}
function convert({ id, kind, options }: Target, v: string, dayFirst: boolean): unknown {
  const option = (s: string) => options?.find(o => o.toLowerCase() === s.toLowerCase()) ?? s
  // A whole story in the column for tags is no tag.
  if (kind === 'tags') {
    // "* myContacts" is Google's own and on everybody. Mailchimp writes each tag in quotation marks.
    const all = pieces(v).filter(t => !t.startsWith('* ')).map(t => t.replace(/^"(.+)"$/, '$1')), tags = all.filter(t => t.length <= 100).slice(0, 100)
    return tags.length || !all.length ? tags : null
  }
  if (id.startsWith('additional')) return pieces(v).map(a => a.slice(0, 500)).slice(0, 20)
  if (kind === 'dnd') return blocks(v)
  if (kind === 'agreed') return agreement(v)
  if (kind === 'moment') return moment(v, dayFirst)
  if (kind === 'type') return ['lead', 'customer', 'cold', 'other'].find(x => x === v.toLowerCase().replace(/ leads?$/, '')) ?? null
  if (id === 'name') return spoken(v).slice(0, 500)
  if (id === 'timezone') return isZone(v) ? v : null
  if (kind === 'checkbox') return YES.test(v)
  if (kind === 'number' || kind === 'money') return readNumber(v)
  if (kind === 'select') return option(v)
  if (kind === 'multiselect') return options?.includes(v) ? [v] : pieces(v).map(option)
  if (kind === 'date') return toDay(v, dayFirst, id === 'dateOfBirth')
  return kind === 'longtext' ? v : v.slice(0, 500)
}
/** One spreadsheet line as the input the import expects. Blank cells are left out. `onLost` hears about a value that does not fit its field. */
export function toRow(cells: string[], map: (string | null)[], targets: Target[], dayFirst: boolean[] = [], onLost?: (target: Target, value: string) => void) {
  const row: Record<string, unknown> = {}, custom: Record<string, unknown> = {}, texts: Record<string, unknown> = {}
  map.forEach((id, i) => {
    const target = targets.find(x => x.id === id), other = MORE[id ?? '']
    // Several in one cell: the first one is the main one.
    const [cell, ...rest] = cells[i]?.includes(AND) && (other || target?.kind === 'url') ? pieces(cells[i]) : [cells[i]]
    const value = target && cell ? convert(target, cell, !!dayFirst[i]) : null
    if (rest.length && targets.some(x => x.id === other)) row[other] = [...(row[other] as string[] ?? []), ...rest]
    if (value == null) { if (target && cells[i] && target.kind !== 'dnd') onLost?.(target, cells[i]); return }
    if (id!.startsWith('custom.')) custom[id!.slice(7)] = value
    else if (id!.startsWith('texts')) Object.assign(texts, id === 'texts' ? value : { [id!.slice(6)]: value })
    else row[id!] = id!.startsWith('additional') ? [...(row[id!] as string[] ?? []), ...value as string[]] : value
  })
  // When and where say nothing without what.
  if ('info' in texts) row.texts = texts
  return Object.keys(custom).length ? { ...row, custom } : row
}

/** What they were asked about texts, for the number texts go to. */
const asked = (c: Consent | null | undefined) => ({
  'Agreed to texts': !c ? '' : c.state === 'stopped' ? 'Texted STOP' : c.state === 'no' ? 'Did not agree' : c.info && c.marketing ? 'Information and marketing' : c.info ? 'Information only' : 'Marketing only',
  'When asked about texts': c ? format(c.at, 'yyyy-MM-dd HH:mm') : '', 'Where asked about texts': !c || c.state === 'stopped' ? '' : c.how === 'text' ? `Texted ${c.note}` : c.page ?? c.note ?? '', 'Number asked about texts': c ? phoneText(c.phone) : '',
})
const WAYS = [['sms', 'text'], ['email', 'email'], ['call', 'call']] as const
/** Every field, under headings the import recognises again. */
export function toCsv(people: (ContactView & { consent?: Consent | null })[], fields: CustomField[], team: { id: string; name: string }[] = []) {
  const names = new Map(team.map(p => [p.id, p.name]))
  const mine = fields.filter(f => f.object === 'contact')
  return Papa.unparse(people.map(c => ({
    'First name': c.firstName, 'Last name': c.lastName, Email: c.email, Phone: phoneText(c.phone), Company: c.companyName, 'Job title': c.jobTitle, Type: c.type, Tags: c.tags.map(x => x.name).join('; '), Source: c.source, Website: c.website,
    'Street address': c.address1, City: c.city, State: c.state, 'Postal code': c.postalCode, Country: c.country, Timezone: c.timezone, Birthday: c.dateOfBirth, 'Do not contact': WAYS.every(([k]) => c.dnd.all || c.dnd[k]) ? 'yes' : WAYS.flatMap(([k, way]) => (c.dnd[k] ? way : [])).join(', '), ...asked(c.consent),
    ...Object.fromEntries(mine.map(f => { const v = c.custom[f.key]; return [f.name, f.type === 'date' || f.type === 'number' || f.type === 'money' ? v ?? '' : Array.isArray(v) ? v.join('; ') : valueText(f.type, v)] })),
    'Other emails': c.additionalEmails.join('; '), 'Other phones': c.additionalPhones.map(phoneText).join('; '), ...(team.length && { 'Assigned to': names.get(c.assignedId ?? '') ?? '' }), Added: format(c.createdAt, 'yyyy-MM-dd'),
  })), { escapeFormulae: true })
}
