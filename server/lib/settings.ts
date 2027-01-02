import { eq, like, sql } from 'drizzle-orm'
import { COMPANIES, COMPANY, type CompanyKey } from '../../shared/models.ts'
import type { AccountSettings } from '../../shared/types.ts'
import { db, settings } from '../db/index.ts'
import { notify } from '../services/activity.ts'
import { FIRST_ID } from '../../shared/team.ts'
import { changed, currentActor } from './bus.ts'
import { TEAM_PREFS } from './rights.ts'
import { seal, unseal } from './seal.ts'

/** Read all the time, so it is only put together once. */
const readSetting = db.select().from(settings).where(eq(settings.key, sql.placeholder('name'))).prepare()
export function getSetting<T>(name: string): T | null {
  const row = readSetting.get({ name })
  if (!row || row.value == null) return null
  if (!row.secret) return row.value as T
  // Without the .key file it was locked with, nobody can read it, and it has to be connected again.
  try { return JSON.parse(unseal(row.value as string)) as T } catch { return null }
}
export const FOLDER_PREFS = ['file_folders', 'automation_folders', 'contact_folders', 'company_folders', 'opportunity_folders']
/** The first person keeps the names from before there was a team. */
export function prefKey(name: string) {
  const { by } = currentActor()
  return `pref_${name}${by && by !== FIRST_ID && !TEAM_PREFS.has(name) ? `:${by}` : ''}`
}
export const getPref = <T>(name: string) => getSetting<T>(prefKey(name))
export function setPref(name: string, value: unknown) {
  setSetting(prefKey(name), value)
  if (TEAM_PREFS.has(name) || name === 'active_project') changed('prefs')
}
/** Every per-screen choice of this person at once, by its short name. Somebody who only looks at it as them gets none: what AI wrote about their day is in there too. */
export function allPrefs() {
  const out: Record<string, unknown> = {}, guest = currentActor().eyes?.guest
  for (const row of db.select().from(settings).where(like(settings.key, 'pref_%')).all()) {
    const name = row.key.slice(5).split(':')[0]
    if (row.key === prefKey(name) && (!guest || TEAM_PREFS.has(name))) out[name] = !FOLDER_PREFS.includes(name) ? row.value : Array.isArray(row.value) ? row.value.filter(n => n && typeof n === 'string') : []
  }
  return out
}
function write(name: string, value: unknown, secret: boolean, quiet = false) {
  const stored = secret ? seal(JSON.stringify(value)) : value
  db.insert(settings).values({ key: name, value: stored, secret }).onConflictDoUpdate({ target: settings.key, set: { value: stored, secret, updatedAt: Date.now() } }).run()
  if (!quiet) changed('settings', 'connections')
}
export const setSetting = (name: string, value: unknown) => write(name, value, false)
/** For what the CRM only remembers for itself. No screen shows it, so no open tab asks for everything again. */
export const setQuietly = (name: string, value: unknown) => write(name, value, false, true)
/** Encrypted at rest. Never return a secret from an API route. */
export const setSecret = (name: string, value: unknown) => write(name, value, true)
export function removeSetting(name: string) {
  db.delete(settings).where(eq(settings.key, name)).run()
  changed('settings', 'connections')
}

/**
 * Runs once at the start. A database that came back without its .key file holds secrets nobody can read. They are forgotten,
 * so everything can be connected again.
 */
export function forgetLostSecrets() {
  const lost = db.select().from(settings).where(eq(settings.secret, true)).all().filter(row => { try { unseal(row.value as string); return false } catch { return true } }).map(row => row.key)
  if (!lost.length) return
  for (const name of lost) removeSetting(name)
  const ais = COMPANIES.filter(c => lost.includes(`ai_key_${c}`) || lost.includes(`ai_plan_${c}`))
  const what = [...new Set([lost.includes('phone') && 'Twilio', lost.some(name => name.startsWith('google')) && 'Google', lost.some(name => name.startsWith('mailbox_secret_')) && 'your mailboxes', lost.includes('ai_key') && 'Claude', ...ais.map(c => COMPANY[c].name), lost.includes('cloud') && 'Cloudflare', lost.includes('github_token') && 'GitHub', lost.includes('search_key') && 'Perplexity'].filter(Boolean))]
  // Practice mode would quietly swallow what used to go out for real.
  if (lost.includes('phone') || lost.includes('google_tokens') || lost.some(name => name.startsWith('mailbox_secret_'))) setSetting('practice_mode', false)
  if (lost.includes('ai_key')) setSetting('ai', { ...getSetting<object>('ai'), mode: null, keyHint: null })
  if (ais.length) { const all = getSetting<{ companies: object }>('ai_companies'); setSetting('ai_companies', { ...all, companies: Object.fromEntries(Object.entries(all?.companies ?? {}).filter(([c]) => !ais.includes(c as CompanyKey))) }) }
  if (what.length) notify(`Connect ${what.join(' and ')} again`, { body: 'The saved sign-ins cannot be read, because the hidden .key file that belongs to this data is missing.', link: '/settings/connections' })
}

const ACCOUNT_DEFAULTS: AccountSettings = {
  businessName: '', ownerName: '', ownerEmail: '', ownerPhone: '', website: '', address: '',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, currency: 'USD', emailSignature: '', aboutBusiness: '', aiVoice: '',
}
export const getAccount = (): AccountSettings => ({ ...ACCOUNT_DEFAULTS, ...getSetting<Partial<AccountSettings>>('account') })
export const setAccount = (patch: Partial<AccountSettings>) => setSetting('account', { ...getAccount(), ...patch })
