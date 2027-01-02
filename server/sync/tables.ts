import { is } from 'drizzle-orm'
import { toSnakeCase } from 'drizzle-orm/casing'
import { getTableConfig, SQLiteTable, type SQLiteColumn } from 'drizzle-orm/sqlite-core'
import { sqlite } from '../db/index.ts'
import * as schema from '../db/schema.ts'

/**
 * What goes to Supabase, worked out from the database schema itself. A migration needs nothing here: every connected project gets it by
 * itself the next time the CRM starts (convert.ts). A table that is gone stays on the lists below, because older versions still had it.
 */

/** Stay on this computer. Google's calendars and what was read from pages and files are looked up again on each one. Whoever can read the Supabase project must not get a way to sign in. */
export const LOCAL_TABLES = ['sync_log', 'sync_state', 'sync_files', 'knowledge_chunks', 'google_events', 'google_calendars', 'member_logins', 'sessions', 'api_tokens', 'links', 'sign_in_steps', 'sign_in_tries', 'audit', 'assign_log']
/** How far reading a source got here says nothing about another computer. */
export const LOCAL_COLUMNS: Record<string, string[]> = { knowledge: ['status', 'error', 'item_count', 'synced_at', 'updated_at'] }
/**
 * Settings that belong to one computer: how far it read Google, Twilio and Cloudflare, and what it watches. Written as SQLite globs.
 * Anything saved with setSecret stays here in any case.
 */
export const LOCAL_SETTINGS = ['google', 'google:*', 'google_*', 'mailbox_secret_*', 'mailbox_state_*', 'phone', 'phone_sync', 'phone_texting', 'phone_pictures', 'bluebox*', 'registration', 'cloud', 'cloud_*', 'github', 'github_*', 'ai_companies', 'ai_plan_*', 'ai_host', 'knowledge_seen:*', 'supabase', 'supabase_*', 'cf_sync*', '*downloads*', 'first_run', 'team_address', 'held_*']
/** Parts of a setting that say how this computer is connected. The rest of it is shared. */
export const LOCAL_FIELDS: Record<string, string[]> = { ai: ['mode', 'keyHint', 'problem'] }
/** Two of these under the same name are different things, so the second one gets another name. Anything else made twice becomes one. */
export const RENAMED: Record<string, string> = { calendars: 'slug', projects: 'slug' }
/** Changes all the time and says little by itself, so a version that lost is not kept. */
const QUIET = ['conversations', 'conversation_marks', 'notifications', 'turns', 'contact_locks', 'waiting_events', 'sync_conflicts']

export type Kind = 'text' | 'int' | 'real' | 'bool' | 'json'
export type Column = { name: string; type: Kind; notNull: boolean; default?: unknown; auto?: 'uuid' | 'now'; ms?: boolean }
export type Parent = { col: string; table: string; key: string; gone: 'cascade' | 'set null' }
/** `own`: times this computer fills in itself when a record comes in. */
export type Table = { name: string; pk: string[]; columns: Column[]; parents: Parent[]; uniques: string[][]; quiet: boolean; own: string[] }

const nameOf = (c: SQLiteColumn) => (c.keyAsName ? toSnakeCase(c.name) : c.name)
const kindOf = (c: SQLiteColumn): Kind => (c.dataType === 'boolean' ? 'bool' : c.dataType === 'json' ? 'json' : c.columnType === 'SQLiteReal' ? 'real' : c.dataType === 'number' ? 'int' : 'text')

function describe(table: SQLiteTable): Table {
  const { name, columns, foreignKeys, indexes, primaryKeys } = getTableConfig(table), local = LOCAL_COLUMNS[name] ?? []
  const pk = columns.filter(c => c.primary).map(nameOf)
  return {
    name, quiet: QUIET.includes(name), own: columns.filter(c => local.includes(nameOf(c)) && c.notNull && c.defaultFn).map(nameOf), pk: pk.length ? pk : primaryKeys[0].columns.map(nameOf),
    columns: columns.filter(c => !local.includes(nameOf(c))).map(c => {
      const type = kindOf(c), col = nameOf(c)
      return {
        name: col, type, notNull: c.notNull, ...(c.default !== undefined && { default: c.default }), ...(c.defaultFn && { auto: c.primary ? 'uuid' as const : 'now' as const }),
        ...(type === 'int' && /(^|_)(at|until)$/.test(col) && { ms: true }),
      }
    }),
    parents: foreignKeys.map(f => { const r = f.reference(); return { col: nameOf(r.columns[0]), table: getTableConfig(r.foreignTable).name, key: nameOf(r.foreignColumns[0]), gone: f.onDelete === 'set null' ? 'set null' as const : 'cascade' as const } }),
    uniques: [...columns.filter(c => c.isUnique).map(c => [nameOf(c)]), ...indexes.filter(i => i.config.unique).map(i => i.config.columns.map(c => nameOf(c as SQLiteColumn)))],
  }
}
/** Every table that is kept in Supabase, parents before what belongs to them. */
export const TABLES: Table[] = (() => {
  const left = Object.values(schema).filter(v => is(v, SQLiteTable)).map(t => describe(t as SQLiteTable)).filter(t => !LOCAL_TABLES.includes(t.name)), out: Table[] = []
  while (left.length) {
    const i = left.findIndex(t => t.parents.every(p => p.table === t.name || out.some(o => o.name === p.table)))
    if (i < 0) throw new Error(`These tables belong to each other in a circle: ${left.map(t => t.name).join(', ')}`)
    out.push(...left.splice(i, 1))
  }
  return out
})()
export const tableOf = new Map(TABLES.map(t => [t.name, t]))
export const orderOf = new Map(TABLES.map((t, i) => [t.name, i]))

// ---- Keys ----

export type Wire = Record<string, unknown>
export const keyOf = (t: Table, row: Wire) => (t.pk.length === 1 ? String(row[t.pk[0]]) : JSON.stringify(t.pk.map(c => row[c])))
export const partsOf = (t: Table, key: string): Wire => { const parts = t.pk.length === 1 ? [key] : JSON.parse(key) as string[]; return Object.fromEntries(t.pk.map((c, i) => [c, parts[i]])) }
export const byKey = (t: Table) => t.pk.map(c => `"${c}" = @${c}`).join(' and ')

// ---- Values ----

/** Postgres refuses the character zero and half an emoji. Both turn up in email, and one of them must not hold up everything after it. */
const clean = (s: string) => (s.includes('\0') ? s.replaceAll('\0', '') : s).toWellFormed()
const deep = (v: unknown): unknown => (typeof v === 'string' ? clean(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), deep(x)])) : v)
function fromJson(raw: string) {
  try { const v = JSON.parse(raw); return /\\u0000|\\ud[89a-f]/i.test(raw) ? deep(v) : v } catch { return clean(raw) }
}
/** A row as SQLite holds it, the way it goes over the line. */
export function toWire(t: Table, raw: Wire): Wire {
  return Object.fromEntries(t.columns.map(({ name, type }) => {
    const v = raw[name]
    if (v == null) return [name, null]
    return [name, type === 'json' ? fromJson(String(v)) : type === 'bool' ? !!v : type === 'int' ? Math.round(Number(v)) || 0 : type === 'real' ? Number(v) || 0 : clean(String(v))]
  }))
}
/** And back. Columns this version does not know are left out, and so is nothing where there has to be something. */
export function fromWire(t: Table, row: Wire): Wire {
  const out: Wire = {}
  for (const { name, type, notNull } of t.columns) {
    const v = row[name]
    if (v == null) { if (v === null && !notNull) out[name] = null } else out[name] = type === 'json' ? JSON.stringify(v) : type === 'bool' ? Number(v) : v
  }
  return out
}

// ---- Settings ----

const globs = LOCAL_SETTINGS.map(g => new RegExp(`^${g.replaceAll('*', '.*')}$`))
export const isLocalSetting = (key: string) => globs.some(g => g.test(key))
/** Sign-ins are saved with setSecret. This catches one that was saved as a plain setting by mistake. */
export const looksSecret = (value: unknown) => /\b(sk-ant-|(?:sk-|xai-|gsk_|pplx-|whsec_)[\w-]{20}|re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20}|sbp_|sb_secret_|gh[opsur]_|github_pat_|GOCSPX-|ya29\.|1\/\/0[\w-]{20}|cfut_|SK[0-9a-f]{32}|eyJ[\w-]{10,}\.eyJ)/.test(JSON.stringify(value) ?? '')
/** What of a setting may leave, or null when all of it stays. */
export function shareSetting(row: Wire): Wire | null {
  const key = String(row.key), mine = LOCAL_FIELDS[key]
  if (row.secret || isLocalSetting(key)) return null
  if (looksSecret(row.value)) { console.error(`[supabase] the setting "${key}" looks like it holds a key, so it stays on this computer`); return null }
  return mine && row.value ? { ...row, value: Object.fromEntries(Object.entries(row.value).filter(([k]) => !mine.includes(k))) } : row
}
/** A setting from another computer, with the parts only this one knows put back. */
export function mergeSetting(row: Wire): Wire | null {
  const key = String(row.key), mine = LOCAL_FIELDS[key]
  const own = sqlite.prepare('select value, secret from settings where key = ?').get(key) as { value: string | null; secret: number } | undefined
  // A sign-in that is saved here is never replaced from outside.
  if (row.secret || own?.secret || isLocalSetting(key)) return null
  if (!mine || !row.value) return row
  return { ...row, value: { ...row.value, ...Object.fromEntries(Object.entries(own?.value ? JSON.parse(own.value) ?? {} : {}).filter(([k]) => mine.includes(k))) } }
}

// ---- Catching changes ----

const NOW = `cast(unixepoch('subsec') * 1000 as integer)`
const keySql = (t: Table, row: 'new' | 'old') => (t.pk.length === 1 ? `${row}."${t.pk[0]}"` : `json_array(${t.pk.map(c => `${row}."${c}"`).join(', ')})`)
/** Nothing is written down while changes from Supabase are being put in. */
export const PAUSE = 'pause'
function triggers(t: Table): Record<string, string> {
  const on = `not exists (select 1 from sync_state where key = '${PAUSE}')`
  const shared = (row: 'new' | 'old') => (t.name === 'settings' ? ` and ${row}.secret = 0 and not (${LOCAL_SETTINGS.map(g => `${row}.key glob '${g}'`).join(' or ')})` : '')
  const note = (row: 'new' | 'old', where = '') => `insert into sync_log (tbl, pk, at) select '${t.name}', ${keySql(t, row)}, ${NOW}${where};`
  // A setting that becomes a secret has to leave Supabase, so the old side counts too.
  const either = t.name === 'settings' ? ` and (1${shared('new')} or 1${shared('old')})` : ''
  const make = (kind: string, event: string, when: string, body: string) => [`sync_${t.name}_${kind}`, `create trigger sync_${t.name}_${kind} after ${event} on "${t.name}" when ${on}${when} begin ${body} end`]
  return Object.fromEntries([
    make('added', 'insert', shared('new'), note('new')),
    make('changed', `update of ${t.columns.map(c => `"${c.name}"`).join(', ')}`, either, `${note('new')} ${note('old', ` where ${keySql(t, 'old')} is not ${keySql(t, 'new')}`)}`),
    make('removed', 'delete', shared('old'), note('old')),
  ])
}
const present = () => new Map((sqlite.prepare(`select name, sql from sqlite_master where type = 'trigger' and name glob 'sync_*'`).all() as { name: string; sql: string }[]).map(r => [r.name, r.sql]))
/** From here on every change is written down, whoever makes it. Checked at every start, because a migration that rebuilds a table drops its triggers. */
export const watchChanges = sqlite.transaction(() => {
  const want = Object.assign({}, ...TABLES.map(triggers)) as Record<string, string>, have = present()
  for (const [name, sql] of have) if (want[name]?.toLowerCase() !== sql.toLowerCase()) sqlite.exec(`drop trigger "${name}"`)
  for (const [name, sql] of Object.entries(want)) if (have.get(name)?.toLowerCase() !== sql.toLowerCase()) sqlite.exec(sql)
})
export const stopWatching = sqlite.transaction(() => { for (const name of present().keys()) sqlite.exec(`drop trigger "${name}"`); sqlite.exec('delete from sync_log') })
/** Puts every row on the list of what has to go up, parents first. */
export const logEverything = sqlite.transaction(() => {
  sqlite.exec('delete from sync_log')
  for (const t of TABLES) sqlite.exec(`insert into sync_log (tbl, pk, at) select '${t.name}', ${keySql(t, 'new')}, ${NOW} from "${t.name}" as new`)
  return sqlite.prepare('select count(*) from sync_log').pluck().get() as number
})

// ---- Telling open tabs ----

const TOPICS: Record<string, string[]> = {
  settings: ['settings', 'connections', 'prefs', 'lists'], projects: ['projects', 'me', 'segments', 'pipelines', 'companies', 'contacts', 'opportunities'], segments: ['segments', 'me', 'projects', 'companies', 'contacts', 'opportunities'], companies: ['companies', 'contacts', 'projects', 'segments'], contacts: ['contacts', 'conversations', 'companies', 'opportunities', 'workflows', 'projects', 'segments'], tags: ['tags', 'contacts'], contact_tags: ['tags', 'contacts'],
  custom_fields: ['fields', 'contacts', 'companies', 'opportunities'], custom_values: ['values'], pipelines: ['pipelines', 'opportunities', 'projects', 'segments'], stages: ['pipelines', 'opportunities'], opportunities: ['opportunities', 'contacts', 'companies', 'projects', 'segments'],
  conversations: ['conversations', 'contacts'], messages: ['messages', 'conversations'], calls: ['messages', 'calls'], files: ['files', 'messages'], calendars: ['calendars', 'appointments'], smart_lists: ['lists'],
  workflow_versions: ['workflows'], workflow_runs: ['workflow-runs', 'workflows'], workflow_logs: ['workflow-runs'], agents: ['agents'], ai_runs: ['ai-runs', 'agents'], ai_threads: ['ai-runs'],
  // Everything that shows people, companies or deals: what is deleted disappears there, and what is brought back is there again.
  trash: ['trash', 'contacts', 'companies', 'opportunities', 'conversations', 'messages', 'calls', 'notes', 'files', 'tasks', 'appointments', 'activities', 'tags', 'workflows', 'workflow-runs', 'agents', 'approvals', 'ai-runs', 'notifications'], silenced: [],
  members: ['team', 'me'], contact_followers: ['contacts'], conversation_marks: ['conversations'], numbers: ['phone', 'team'], turns: [],
  site_pages: ['sites'], site_files: ['sites'], site_versions: ['sites'], form_answers: ['form-answers', 'forms'],
  workflow_people: ['workflows'], email_sends: ['emails', 'workflows'], email_events: ['emails', 'workflows'], blocklist: ['workflows', 'blocklist'], contact_locks: ['locks'], sync_conflicts: ['supabase'], waiting_events: [], forgotten: [],
}
export const topicsOf = (table: string) => TOPICS[table] ?? [table]
