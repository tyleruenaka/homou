import type { EmailStatus } from './campaigns.ts'
import type { FileRow } from './types.ts'

/** A lead platform the owner works in, such as Apollo. */
export type LeadSite = { id: string; name: string; url: string }
export type SiteCheck = { embeddable: boolean; /** Why not, in plain words. */ reason?: string }

/** A file with people that came out of a lead platform, and what became of them. */
export type LeadExport = FileRow & {
  rows: number
  columns: string[]
  /** The platform it was exported from, when the Mac app caught it there. */
  site: string | null
  /** How many of them are in the CRM right now, and how many of those came in after the file did. */
  here: number
  added: number
  /** On the never-email list, or asked not to get emails. */
  blocked: number
  /** Where they were added after the file came in, the most people first. */
  automations: { id: string; name: string; count: number }[]
  /** The owner has said what to do with it. */
  seen: boolean
}
/** `asking`: macOS is showing its question right now. `blocked`: it was answered with no. */
export type DownloadsWatch = { on: boolean; folder: string; problem: 'asking' | 'blocked' | 'missing' | null }
/** What the desktop app asks for now and then. `mac`: an app can be made in this folder. `inApp`: the CRM runs in the downloaded app. `awake`: something goes out by itself within a day. */
export type AppInfo = { mac: boolean; built: boolean; inApp: boolean; unread: number; awake: boolean }

/** Addresses as the platforms give them in their own help pages. */
export const KNOWN_SITES: { name: string; url: string; about: string }[] = [
  { name: 'A-Leads', url: 'https://app.a-leads.co', about: 'Emails and phones' },
  { name: 'Apollo', url: 'https://app.apollo.io', about: 'People and companies' },
  { name: 'Instantly', url: 'https://app.instantly.ai/app/leadfinder', about: 'Its lead finder' },
  { name: 'Clay', url: 'https://app.clay.com', about: 'Many sources in one' },
  { name: 'Sales Navigator', url: 'https://www.linkedin.com/sales', about: 'Search on LinkedIn' },
  { name: 'Lusha', url: 'https://dashboard.lusha.com', about: 'Emails and phones' },
  { name: 'Cognism', url: 'https://app.cognism.com', about: 'Strong in Europe' },
  { name: 'RocketReach', url: 'https://rocketreach.co', about: 'Emails by name' },
  { name: 'Hunter', url: 'https://hunter.io', about: 'Emails by website' },
]

// ---- What a file says about an address ----

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
/** Columns about a second or private address say nothing about the one that is written to. */
const CATCH_ALL = /\bcatch ?all\b/, SAYS = /^(?!.*\b(secondary|tertiary|personal|phone|company)\b)(.*\be ?mail\b.*\b(status|verification|verified|validation|validity|deliverability|result|confidence)\b|(verification|validation|deliverability) (status|result)|(zerobounce|neverbounce|millionverifier|debounce|bouncer) (status|result))( .*)?$/, WHEN = /\b(at|on|date|source|last|provider)\b/
/** Whether a column is about whether the address works, whatever the platform calls it. */
export const saysEmailStatus = (header: string) => { const h = squash(header); return CATCH_ALL.test(h) || (SAYS.test(h) && !WHEN.test(h)) }
const WORDS: [RegExp, EmailStatus][] = [
  [/^(invalid|undeliverable|not deliverable|bad|bounced|hard bounce|does not exist|spam ?trap|do not (mail|email)|abuse|disabled)\b/, 'invalid'], [/^(catch ?all|accept ?all)\b/, 'catch_all'],
  [/^(unverified|not verified|unknown|unavailable|guessed|extrapolated|risky|questionable|pending|update required|likely|probable|unable|timeout|disposable|role)\b/, 'unknown'], [/^(valid|verified|ok|good|deliverable|safe|user managed)\b/, 'valid'],
]
const WORST: EmailStatus[] = ['invalid', 'catch_all', 'unknown', 'valid']
/** What the columns of one row say about its address, the worst of them. A score only counts when none says it in words. Null: they say nothing. */
export function emailStatusOf(row: Record<string, string | null | undefined>): EmailStatus | null {
  const said: EmailStatus[] = [], scored: EmailStatus[] = []
  for (const [header, raw] of Object.entries(row)) {
    if (!saysEmailStatus(header) || !raw?.trim()) continue
    const value = squash(raw), n = Number(raw.replace('%', '')), word = WORDS.find(([pattern]) => pattern.test(value))?.[1]
    if (CATCH_ALL.test(squash(header))) { if (word === 'catch_all' || /^(yes|true|1)$/.test(value)) said.push('catch_all') }
    else if (word) said.push(word)
    else if (/^(true|yes)$/.test(value)) said.push('valid')
    else if (/^(false|no)$/.test(value)) said.push('unknown')
    else if (Number.isFinite(n)) scored.push((n <= 1 ? n * 100 : n) >= 90 ? 'valid' : 'unknown')
  }
  return WORST.find(s => (said.length ? said : scored).includes(s)) ?? null
}

// ---- The desktop app. What the page may ask it, and what it tells the page. ----

/** `by-hand`: there is a new version, and this copy cannot replace itself. `off`: a copy that does not know where new ones come from. */
export type AppUpdate = { state: 'off' | 'current' | 'checking' | 'getting' | 'ready' | 'by-hand' | 'failed'; /** The new one. */ version: string | null }
/** The app people download, which has the whole CRM inside. `withComputer`: it opens when the computer starts. */
export type AppAbout = { version: string; update: AppUpdate; withComputer: boolean }

export type Rect = { x: number; y: number; width: number; height: number }
/** A platform as it stands in the Mac app. */
export type SiteState = {
  id: string
  url: string
  title: string
  loading: boolean
  /** Something has been drawn, so there is something to show. */
  ready: boolean
  back: boolean
  forward: boolean
  /** 1 is the normal size. */
  zoom: number
  problem: string | null
  /** While something is being looked for: which match is marked, and how many there are. */
  found: { at: number; of: number } | null
}
export type AppCommand =
  | { do: 'open'; id: string; url: string }
  /** Where on the page the open platform goes. Null hides it, and it keeps running. */
  | { do: 'place'; rect: Rect | null }
  /** What the platform looks like right now, as a picture that menus can lie on top of. */
  | { do: 'picture' }
  | { do: 'back' | 'forward' | 'reload' | 'stop'; id: string }
  | { do: 'go'; id: string; url: string }
  | { do: 'zoom'; id: string; by: -1 | 0 | 1 }
  | { do: 'find'; id: string; text: string; step: -1 | 0 | 1 }
  /** The platforms on the list. Any other that is open closes. */
  | { do: 'keep'; ids: string[] }
  | { do: 'close' | 'signed-in' | 'forget'; id: string }
  /** In the normal browser. */
  | { do: 'outside'; url: string }
  /** Shows a file the app saved in Finder. */
  | { do: 'reveal'; key: string }
  | { do: 'show' }
  /** What lies behind the page, and whether the window is light or dark. */
  | { do: 'look'; glass: boolean; theme: 'light' | 'dark' | 'system'; /** The opening is on, which starts black. The next start does too, until it was seen to the end. */ opening?: boolean }
  /** `AppAbout`, or null when the app is only the window of a CRM in a folder. The rest is for the downloaded app. */
  | { do: 'about' }
  | { do: 'check' }
  /** Closes the CRM and opens the new version. */
  | { do: 'update' }
  | { do: 'with-computer'; on: boolean }
  /** Asks for the folder of another CRM and goes on with a copy of its data. */
  | { do: 'bring' }
  /** The CRM runs online and the window shows that one. This goes to the page of this computer, where it can be brought back. */
  | { do: 'home' }
  | { do: 'dictate'; on: boolean }
export type AppNews =
  | { on: 'site'; state: SiteState }
  /** An export was caught and is in the CRM. */
  | { on: 'export'; fileId: string; name: string; place?: string }
  /** Any other download. `key` is for `reveal`. */
  | { on: 'saved'; name: string; key: string }
  | { on: 'failed'; text: string }
  /** A page that only works in a normal browser was opened there. */
  | { on: 'outside'; host: string }
  | { on: 'key'; key: 'find' | 'address' }
  | { on: 'about'; about: AppAbout }
  | { on: 'go'; to: string }
/** `window.crmApp`, only there inside the desktop app. */
export type AppBridge = { /** The window can be see-through. Missing in an app from before there was glass. */ glass?: boolean; dictates?: boolean; accounts?: boolean; send(command: AppCommand): Promise<unknown>; listen(fn: (news: AppNews) => void): () => void }
