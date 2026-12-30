import type { ConnectionKey } from '@shared/connections'
import { HOST_NAMES, type HostKey } from '@shared/host'
import { COMPANIES, isCompany, type CompanyKey } from '@shared/models'
import { lookUp } from '@shared/needs'
import { domainOf } from '@shared/registration'
import type { AccountSettings } from '@shared/types'
import type { Look } from '@/lib/look'

/**
 * The scenes of the opening, in order. A new one is one entry here and its picture in scenes.tsx. `connect` stands for one scene per connection
 * that is needed for what somebody wants to do.
 */
const ORDER = ['name', 'email', 'business', 'website', 'look', 'pipeline', 'goals', 'host', 'connect', 'about', 'people'] as const
export type SceneKey = (typeof ORDER)[number] | 'all' | 'last'

/** The ones most people have an account with, and the one that has every other company in it. */
const FIRST: CompanyKey[] = ['claude', 'openai', 'openrouter']
/** Every company whose models the CRM can use. One of them is enough, so they share a scene, and each new one is in it by itself. */
export const AI = [...FIRST, ...COMPANIES.filter(c => !FIRST.includes(c))]
export type NeedKey = 'ai' | Exclude<ConnectionKey, CompanyKey>
/** The connections a scene is about. In the list of everything each one has a scene to itself. */
export const choicesOf = (key: string): readonly ConnectionKey[] => (key === 'ai' ? AI : [key as ConnectionKey])
export const needOf = (key: string): NeedKey => (isCompany(key) ? 'ai' : key as NeedKey)

/** What people want to do, what it needs, and which entries of the menu it is about. */
export const GOALS = [
  { key: 'customers', label: 'Keep track of customers', needs: [], menu: ['/contacts', '/companies', '/opportunities', '/tasks'] },
  { key: 'agents', label: 'Let AI agents work', needs: ['ai'], menu: ['/chat', '/agents', '/review'] },
  { key: 'email', label: 'Email and calendar', needs: ['google'], menu: ['/conversations', '/calendar'] },
  { key: 'texts', label: 'Texts and calls', needs: ['phone'], menu: ['/conversations'] },
  { key: 'booking', label: 'Website, forms and booking links', needs: ['cloud'], menu: ['/sites', '/forms', '/calendar'] },
  { key: 'cold', label: 'Cold email', needs: ['google', 'cloud'], menu: ['/leads', '/workflows'] },
  { key: 'computers', label: 'Use it on several computers', needs: ['supabase'], menu: [] },
] as const satisfies readonly { key: string; label: string; needs: readonly NeedKey[]; menu: readonly string[] }[]
export type GoalKey = (typeof GOALS)[number]['key']

export const LOOKS = [
  { key: 'dark', label: 'Dark', theme: 'dark', glass: false }, { key: 'light', label: 'Light', theme: 'light', glass: false }, { key: 'glass', label: 'Glass', theme: 'dark', glass: true },
] as const satisfies readonly (Pick<Look, 'glass'> & { key: string; label: string; theme: 'dark' | 'light' })[]
export type LookKey = (typeof LOOKS)[number]['key']

export type Details = Pick<AccountSettings, 'ownerName' | 'ownerEmail' | 'businessName' | 'website' | 'aboutBusiness' | 'timezone' | 'currency'>
const EMAIL = /^[\w'+-]+(\.[\w'+-]+)*@([a-z\d][a-z\d-]*\.)+[a-z]{2,}$/i
export const emailProblem = (v: string) => (EMAIL.test(v.trim()) ? null : v.trim() ? 'That is not an email address' : 'Add your email to go on')
export const websiteProblem = (v: string) => (!v.trim() ? 'Add your website, or say that you have none' : /[\s@]/.test(v.trim()) || !/\.[a-z\d-]{2,}$/i.test(domainOf(v)) ? 'That is not a web address' : null)
export const changesTo = (now: Details, was: Details) => Object.fromEntries((Object.keys(now) as (keyof Details)[]).map(k => [k, now[k].trim()] as const).filter(([k, v]) => v !== was[k] && !(k === 'ownerEmail' && emailProblem(v)) && !(k === 'website' && v && websiteProblem(v)))) as Partial<Details>
/** Everything entered so far, kept in the CRM, so closing it in the middle loses nothing. */
export type Progress = { at: string; look: LookKey; goals: GoalKey[]; host: HostKey | 'here'; /** Wants to see every connection instead of the ones that fit. */ all: boolean; sample: boolean; details: Partial<Details> }
export const START: Progress = { at: ORDER[0], look: 'dark', goals: [], host: 'here', all: false, sample: true, details: {} }

const MOST: NeedKey[] = ['ai', 'google', 'phone', 'cloud', 'supabase', 'vercel', 'github']
const RUNS: Record<Progress['host'], NeedKey[]> = { here: [], cloudflare: ['cloud'], vercel: ['supabase', 'vercel'] }
export const needed = ({ goals, host }: Pick<Progress, 'goals' | 'host'>) => MOST.filter(c => c === 'ai' || RUNS[host].includes(c) || (GOALS.some(g => goals.includes(g.key) && (g.needs as readonly NeedKey[]).includes(c)) && !(c === 'supabase' && host === 'cloudflare')))
export const steps = (s: Pick<Progress, 'goals' | 'host' | 'all'>): string[] => ORDER.flatMap(k => (k !== 'connect' ? [k] : s.all ? ['all'] : needed(s).map(c => `connect:${c}`)))
/** One further or one back. From one connection in the whole list it goes back to the list. Null at either end. */
export function step(s: Pick<Progress, 'at' | 'goals' | 'host' | 'all'>, by: 1 | -1): string | null {
  if (s.all && s.at.startsWith('connect:')) return 'all'
  const all = steps(s), at = all.indexOf(s.at)
  // A connection that is not needed any more, because the answer before it was changed.
  return all[at < 0 ? all.indexOf('goals') : at + by] ?? null
}
export const sceneToOpen = (to: string, ownerEmail: string, again: boolean) => (to === 'last' && !again && emailProblem(ownerEmail) ? 'email' : to)
/** Past every connection. */
export const AFTER_CONNECTIONS: SceneKey = 'about'

export const optionalNote = (host: Progress['host']) => (host === 'here' ? 'All of it is optional. The CRM tells you when something needs one of these.' : `Connect ${HOST_NAMES[host]}${host === 'vercel' ? ' and Supabase' : ''} here, and your CRM moves there right after this setup. The rest is optional.`)

const us = lookUp('texts_to_us')!, MOVES = 'Your whole CRM moves to your own account there, right after this setup.'
const FOR_HOST: Partial<Record<Progress['host'], Partial<Record<NeedKey, string>>>> = { cloudflare: { cloud: MOVES }, vercel: { supabase: lookUp('vercel_store')!.why, vercel: MOVES, cloud: 'Booking links and website chat are on a small page of yours at Cloudflare, also when the CRM runs at Vercel.' } }
/** Why it is needed and how long it takes, as everywhere else. `note` is one more line that is only honest to say right away. */
export const about = (need: NeedKey, host: Progress['host'] = 'here') => { const { why, takes } = lookUp(need)!; return { why: FOR_HOST[host]?.[need] ?? why, takes, note: need === 'phone' ? `${us.title}. ${us.takes}. You can start it later.` : undefined } }
