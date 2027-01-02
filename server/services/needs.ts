import { MY_ACCOUNT } from '../../shared/connections.ts'
import { COMPANIES, COMPANY } from '../../shared/models.ts'
import { lookUp, NEEDS, SLEEP, STORED, STORED_ONLINE, STORED_TWICE, wayTo, type NeedKey, type NeedState, type NeedStates, type UseKey } from '../../shared/needs.ts'
import { anyConnected, isConnected } from '../ai/companies.ts'
import { sqlite } from '../db/index.ts'
import { teamAddress } from '../lib/address.ts'
import { changed, onTopics } from '../lib/bus.ts'
import type { AppError } from '../lib/errors.ts'
import { getAccount } from '../lib/settings.ts'
import { accountOf } from '../host/accounts.ts'
import { blueboxOn } from '../providers/bluebox.ts'
import { cloudReady, cloudStatus } from '../providers/cloud.ts'
import { githubStatus } from '../providers/github.ts'
import { googleApp } from '../providers/google-auth.ts'
import { connectionStatus } from '../providers/index.ts'
import { searchReady } from '../providers/perplexity.ts'
import { getState } from '../providers/twilio-api.ts'
import { link } from '../sync/state.ts'
import { listCalendars } from './calendars.ts'
import { acting } from './members.ts'
import { registrationView } from './registration.ts'
import { connected } from './setup.ts'

/** Texts to US phones, as far as your own numbers go. Numbers from elsewhere need no registration. */
function toUs(): NeedState {
  if (!connectionStatus().phone.connected) return 'off'
  const { numbers } = registrationView()
  return !numbers.length || numbers.some(n => n.state === 'ready') ? 'on' : numbers.some(n => n.state !== 'out') ? 'soon' : 'off'
}
const is = (yes: unknown): NeedState => (yes ? 'on' : 'off'), filled = (key: 'businessName' | 'address' | 'website') => () => is(getAccount()[key].trim())
/** Of whoever asks: a teammate signs with their own name. */
const mine = (key: 'name' | 'email' | 'phone') => () => is(acting() ? acting()![key]?.trim() : getAccount()[({ name: 'ownerName', email: 'ownerEmail', phone: 'ownerPhone' } as const)[key]].trim())
/** The app at Google is made once by the owner. After that everybody signs in with their own account. */
const atGoogle = (what: 'connected' | 'calendar') => () => (connectionStatus().google[what] ? 'on' : googleApp()?.secret ? 'soon' : 'off')
const STATE: Record<NeedKey, () => NeedState> = {
  ai: () => is(anyConnected()), google: atGoogle('connected'), resend: () => is(connected().resend), smtp: () => is(connected().smtp), cloud: () => (cloudReady() ? 'on' : cloudStatus().starting ? 'soon' : 'off'), vercel: () => is(accountOf('vercel') || process.env.CRM_HOST === 'vercel'), phone: () => (connectionStatus().phone.connected ? 'on' : getState() ? 'soon' : 'off'), us_texts: toUs, bluebox: () => is(blueboxOn()), supabase: () => is(link()), github: () => is(githubStatus().connected), search: () => is(searchReady()), google_calendar: atGoogle('calendar'),
  online: () => is(process.env.CRM_HOST), way_in: () => is(teamAddress()), calendar: () => is(listCalendars().some(c => c.active)), business_name: filled('businessName'), address: filled('address'), your_email: mine('email'), your_name: mine('name'), your_phone: mine('phone'), website: filled('website'),
}
/** What is there already of everything the CRM can need. From what is known here, nobody is asked. */
export const needStates = () => Object.fromEntries(Object.entries(STATE).map(([key, state]) => [key, state()])) as NeedStates
/** The same for one of them. */
export const isThere = (name: UseKey | NeedKey) => STATE[lookUp(name)!.key]() === 'on'
/** A link to where it goes on, for AI. */
export const wayFor = (name: UseKey | NeedKey) => { const need = lookUp(name)!, { action, to } = wayTo(need, STATE[need.key]()); return `[${action}](${to})` }
let known = ''
/** Open tabs only hear of it when something really is there now, or gone. */
onTopics(topics => {
  // The last news of a day can come right after the database was closed.
  if (!sqlite.open || !topics.some(t => ['connections', 'settings', 'cloud', 'google', 'mailboxes', 'ai', 'supabase', 'knowledge', 'registration', 'calendars', 'team'].includes(t))) return
  const now = JSON.stringify(needStates()), before = known
  known = now
  if (before !== now) changed('needs')
})

const SAYS: Record<NeedState, string> = { on: 'connected', soon: 'set up, but not ready yet', off: 'not connected' }
/** The same for Ask AI, so it can say what is missing, why, and where to go. */
export function needsForAi() {
  const states = needStates(), ais = COMPANIES.filter(isConnected).map(c => COMPANY[c].name).join(', '), list = (keys: NeedKey[]) => keys.map(k => { const n = NEEDS[k]; return `- ${n.name}${k === 'ai' && ais ? ` (${ais})` : ''}: ${n.to ? SAYS[states[k]] : 'not possible yet'}. ${n.adds}${states[k] === 'on' ? '' : ` ${states[k] === 'soon' && 'soon' in n ? [n.soon, 'next' in n && `[${n.next.action}](${n.next.to})`].filter(Boolean).join(' ') : [n.why, n.costs && `Costs: ${n.costs}.`, n.takes && `Takes: ${n.takes}.`, `Without it: ${n.without}`, n.to && `[${n.action}](${n.to})`].filter(Boolean).join(' ')}`}` })
  const mail = (['google', 'resend', 'smtp'] as const).filter(k => connected()[k]), email: NeedKey[] = !mail.length ? ['google'] : mail.includes('google') ? mail : [...mail, 'google_calendar']
  return [...list((['ai', ...email, 'cloud', 'phone', 'us_texts', 'supabase', 'github', 'search', 'way_in', 'online'] as const).filter(k => !(k === 'supabase' && states.online === 'on' && states.supabase !== 'on'))), ...(states.online === 'on' ? [STORED_ONLINE] : [states.supabase === 'on' ? STORED_TWICE : STORED, SLEEP.general]), `Everybody connects their own email and calendar, under [My profile](${MY_ACCOUNT}). Everything else only the owner can connect or disconnect, on the screen the link leads to.`].join('\n')
}
/** What Ask AI adds to an error that is only something missing, so the owner hears why, what it costs and where to go. */
export function missingForAi({ code, data }: AppError) {
  const { need: name, link } = typeof data === 'object' && data ? data as { need?: unknown; link?: string } : { need: data, link: undefined }, need = ['not_connected', 'not_set_up'].includes(code) && lookUp(name)
  return need && need.to ? `. ${[need.why, need.costs && `Costs: ${need.costs}.`, `Until then: ${need.without}`, link ? `[Open it](${link})` : wayFor(need.key)].filter(Boolean).join(' ')}` : ''
}
