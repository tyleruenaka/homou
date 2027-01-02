import { COMPANIES, type CompanyKey } from '../../shared/models.ts'
import { isConnected } from '../ai/companies.ts'
import { contacts, db } from '../db/index.ts'
import { blueboxOn } from '../providers/bluebox.ts'
import { githubStatus } from '../providers/github.ts'
import { accountOf } from '../host/accounts.ts'
import { cloudReady } from '../providers/cloud.ts'
import { providerOf } from '../providers/email-adapter.ts'
import { connectionStatus, mailIds } from '../providers/index.ts'
import { searchStatus } from '../providers/perplexity.ts'
import { changed } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import { getSetting, removeSetting, setSetting } from '../lib/settings.ts'
import { link } from '../sync/state.ts'
import { listPipelines, savePipeline } from './opportunities.ts'
import type { ConnectionKey } from '../../shared/connections.ts'
import type { SetupView } from '../../shared/views.ts'

type Stage = [name: string, probability: number, color: string]
const GRAY = '#64748B', BLUE = '#2563EB', TEAL = '#0891B2', GREEN = '#059669', YELLOW = '#CA8A04', ORANGE = '#EA580C', RED = '#DC2626', PURPLE = '#7C3AED'
/** Pipelines to start from. The first one is what a new copy has until another is picked. */
export const STARTERS: { key: string; name: string; description: string; stages: Stage[] }[] = [
  { key: 'sales', name: 'Sales', description: 'Leads you talk to until they buy', stages: [['New lead', 10, GRAY], ['Contacted', 20, BLUE], ['Meeting booked', 40, PURPLE], ['Proposal sent', 70, YELLOW], ['Won', 100, GREEN], ['Lost', 0, RED]] },
  { key: 'outreach', name: 'Cold outreach', description: 'People you write to first', stages: [['Not contacted', 5, GRAY], ['Emailed', 10, BLUE], ['Replied', 30, TEAL], ['Interested', 50, PURPLE], ['Meeting booked', 70, YELLOW], ['Won', 100, GREEN], ['Not interested', 0, RED]] },
  { key: 'support', name: 'Support', description: 'Questions and problems to solve', stages: [['New', 10, GRAY], ['In progress', 40, BLUE], ['Waiting on them', 60, YELLOW], ['Urgent', 80, ORANGE], ['Solved', 100, GREEN]] },
  { key: 'recruiting', name: 'Recruiting', description: 'Candidates from application to hired', stages: [['Applied', 10, GRAY], ['Screening', 20, BLUE], ['Interview', 40, PURPLE], ['Offer', 80, YELLOW], ['Hired', 100, GREEN], ['Not a fit', 0, RED]] },
  { key: 'blank', name: 'My pipeline', description: 'One stage. Add your own in Settings', stages: [['New', 0, GRAY]] },
]
export const starterStages = (stages: Stage[]) => stages.map(([name, probability, color]) => ({ name, probability, color }))

/** Only a brand new copy has this, until setup is finished or skipped. */
type FirstRun = { pipeline: string }
export const startFirstRun = () => setSetting('first_run', { pipeline: STARTERS[0].key } satisfies FirstRun)
/** Someone who already has people in here found their own way, and a CRM that came from another computer is set up already. */
const pending = () => { const run = getSetting<FirstRun>('first_run'); return run && link()?.alone !== false && !db.select({ id: contacts.id }).from(contacts).limit(1).get() ? run : null }

/** Which of the connections are there, for everything that lists them. */
export function connected(): Record<ConnectionKey, boolean> {
  const { phone } = connectionStatus(), mail = mailIds().map(providerOf)
  return { ...Object.fromEntries(COMPANIES.map(c => [c, isConnected(c)])) as Record<CompanyKey, boolean>, google: mail.includes('google'), resend: mail.includes('resend'), smtp: mail.includes('smtp'), phone: phone.connected, bluebox: blueboxOn(), cloud: cloudReady(), vercel: !!accountOf('vercel') || process.env.CRM_HOST === 'vercel', supabase: !!link(), github: githubStatus().connected, search: !!searchStatus() }
}
export function setupView(): SetupView {
  const run = pending()
  return {
    pending: !!run, pipeline: run?.pipeline ?? null,
    pipelines: STARTERS.map(s => ({ ...s, name: s.key === 'blank' ? 'Blank' : s.name, stages: starterStages(s.stages) })),
    connected: connected(),
  }
}
/** Turns the pipeline a new copy came with into another one. */
export function choosePipeline(key: string) {
  const starter = STARTERS.find(s => s.key === key)
  if (!starter) throw new AppError('Pick one of the pipelines')
  if (!pending()) throw new AppError('Setup is done. Change your pipelines in Settings.')
  savePipeline(listPipelines()[0].id, { name: starter.name, stages: starterStages(starter.stages) })
  setSetting('first_run', { pipeline: key } satisfies FirstRun)
}
export function finishSetup() {
  removeSetting('first_run')
  changed('dashboard')
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const CURRENCIES: Record<string, string> = {
  EUR: 'AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK', GBP: 'GB', CHF: 'CH LI', SEK: 'SE', NOK: 'NO', DKK: 'DK', PLN: 'PL', CZK: 'CZ', HUF: 'HU', RON: 'RO', ISK: 'IS', TRY: 'TR', UAH: 'UA', ILS: 'IL', AED: 'AE', SAR: 'SA', ZAR: 'ZA', NGN: 'NG', KES: 'KE', EGP: 'EG', MAD: 'MA',
  INR: 'IN', PKR: 'PK', BDT: 'BD', LKR: 'LK', CNY: 'CN', HKD: 'HK', TWD: 'TW', JPY: 'JP', KRW: 'KR', SGD: 'SG', MYR: 'MY', THB: 'TH', VND: 'VN', PHP: 'PH', IDR: 'ID', AUD: 'AU', NZD: 'NZ', CAD: 'CA', MXN: 'MX', BRL: 'BR', ARS: 'AR', CLP: 'CL', COP: 'CO', PEN: 'PE',
}
/** What people pay with where this computer's clock is. */
export function guessCurrency(timezone = zone()) {
  for (const [currency, places] of Object.entries(CURRENCIES)) if (places.split(' ').some(place => new Intl.Locale(`und-${place}`).getTimeZones?.()?.includes(timezone))) return currency
  return 'USD'
}
