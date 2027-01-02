import { aMonth, SIZES } from './host.ts'
import { AI_CARDS } from './models.ts'

type Entry = { key: string; name: string; /** What it gives you, in one line. */ gives: string; costs: string; /** Other words people search for. */ words: string; /** A small word next to the name. */ mark?: string; /** Folded away until it is connected. */ more?: boolean }
/**
 * Everything the CRM can be connected to, by what a person wants it for, and the only place that says what each one gives and
 * costs. Settings, the first-time setup, Home and the search all show this list. The keys are in links that are already out there.
 */
const LIST = [
  { key: 'ai', name: 'AI models', about: 'Writes, answers and runs your agents. One is enough.', cards: AI_CARDS },
  { key: 'email', name: 'Email and calendar', about: 'Your inbox and your meetings in here.', cards: [
    { key: 'google', name: 'Google', gives: 'Gmail and Google Workspace, with email and calendar.', costs: 'Free', words: 'email gmail calendar mailbox inbox workspace two-way sync' },
    { key: 'resend', name: 'Resend', gives: 'Sends email from your own domain.', costs: 'Free to start', words: 'email mailbox domain api sending cold email', more: true },
    { key: 'smtp', name: 'Other mailboxes', gives: 'Proton, Fastmail, Zoho or any mail server.', costs: 'Free', words: 'email mailbox inbox smtp imap proton bridge fastmail zoho mail server host', more: true },
  ] },
  { key: 'texts', name: 'Texts and calls', about: 'A phone number of your own.', cards: [
    { key: 'phone', name: 'Twilio', gives: 'Texts, calls and voicemail, on one number or many.', costs: 'About $1.15 a month, plus use', words: 'phone sms texts calls voicemail numbers' },
    { key: 'bluebox', name: 'Bluebox', gives: 'An AI voice that calls people through your iPhone.', costs: 'First call free, then $9.99 a month', words: 'calls phone iphone mac ai voice transcript', more: true },
  ] },
  { key: 'website', name: 'Hosting', about: 'Websites, forms and booking links, and your whole CRM online if you like.', cards: [
    { key: 'cloud', name: 'Cloudflare', gives: 'Websites, forms, booking links, chat or your whole CRM.', costs: 'Free to start', mark: 'Recommended', words: 'hosting host online server public page website websites forms booking links website chat domain opens clicks tracking unsubscribe' },
    { key: 'vercel', name: 'Vercel', gives: 'Your whole CRM online, with its data in your Supabase.', costs: `From about ${aMonth(SIZES[0].gb, 'iad1')} a month (estimate)`, words: 'hosting host online server domain deploy' },
  ] },
  // Where the data is stands under it on the page, because that changes (features/settings/data-place.tsx).
  { key: 'data', name: 'Data and backup', about: 'Your data is on this computer.', cards: [
    { key: 'supabase', name: 'Supabase', gives: 'A second copy online, shared by all your computers.', costs: 'The free plan is enough to start', words: 'database data backup sync copy second computer' },
  ] },
  { key: 'knowledge', name: 'Knowledge for AI', about: 'Only for code. Notes, links and files need no connection.', cards: [
    { key: 'github', name: 'GitHub', gives: 'Lets AI look things up in your code. It only reads.', costs: 'Free', words: 'code knowledge repository' },
  ] },
] as const satisfies readonly { key: string; name: string; about: string; cards: readonly Entry[] }[]

export type ConnectionKey = (typeof LIST)[number]['cards'][number]['key'] | 'search'
export type Connection = Entry & { key: ConnectionKey }
export type Topic = { key: string; name: string; about: string; cards: readonly Connection[] }
export const TOPICS: readonly Topic[] = LIST
export const CARDS = TOPICS.flatMap(t => t.cards)
export const CONNECTIONS: readonly ConnectionKey[] = [...CARDS.map(c => c.key), 'search']
export const cardLink = (key: ConnectionKey) => `/settings/connections#${key}`
/** Where everybody connects their own email and calendar. The card of Google only has what is there once for the whole business. */
export const MY_ACCOUNT = '/settings/profile#connections'

/** What solves something. Without `url` it is solved inside the card. */
export type Fix = { label: string; url?: string; /** Sign this Google account in again. */ account?: { id: string; email: string }; mailbox?: string }
export type ConnectionCard = {
  key: ConnectionKey
  /** started: signed in, but something is left to do before it works. busy: connected and still getting ready. */
  state: 'off' | 'started' | 'busy' | 'on'
  /** What it is connected to, or what is left to do. */
  detail: string
  /** It is connected, and this is still missing before one can use it. */
  next?: { label: string; url: string }
  /** What it costs the way it is used now. Null: what is said about it in general. */
  costs: string | null
  /** What is not working right now, in plain words. */
  problem: { text: string; fix?: Fix; /** What is inside the card says it too, so it is not said twice while that is open. */ inside?: boolean; quiet?: boolean } | null
  /** What "Test it" does, for whoever is about to click it. */
  tries: string
  /** Accounts to choose from when there is more than one. */
  accounts: { id: string; name: string }[]
  /** The last test since the CRM was started. */
  test: ConnectionTest | null
}

/** note: it works, with something worth knowing. skipped: not tried, because something before it failed. */
export type TestStep = { title: string; state: 'waiting' | 'running' | 'ok' | 'note' | 'failed' | 'skipped'; text: string; fix?: Fix }
export type ConnectionTest = { kind: TestKind; state: 'running' | 'ok' | 'note' | 'failed'; startedAt: number; finishedAt: number | null; steps: TestStep[] }
/** text and call go to the owner's own phone and cost money, so they only ever follow a click that says the price. */
export type TestKind = 'check' | 'text' | 'call'

export const PARTS = { search: 'AI search', perplexity: 'AI chat' } as const
export function aboutPart(part: keyof typeof PARTS, message: string) {
  const [, no, rest] = /^((?:Perplexity (?:does|did) not (?:accept|let)|Your Perplexity account (?:is|cannot))[^,]*?)\. (.*)$/.exec(message) ?? []
  if (!no) return message
  return `${no} for ${PARTS[part]}.${/ in$/.test(no) ? '' : ` ${rest}`}${part === 'search' ? '' : ` AI chat needs paid API credit, and free sign-up credit does not count.${no.startsWith('Your') ? '' : ' AI search is not affected by this.'}`}`
}
export function cardOf(cards: ConnectionCard[] | undefined, key: ConnectionKey): ConnectionCard | undefined {
  const find = (k: ConnectionKey) => cards?.find(c => c.key === k), card = find(key)
  if (key !== 'perplexity' || !card) return card
  const on = (['search', 'perplexity'] as const).flatMap(part => { const c = find(part); return c && c.state !== 'off' ? { part, problem: c.problem } : [] })
  const works = on.filter(c => !c.problem || c.problem.quiet).map(c => PARTS[c.part]), wrong = on.flatMap(c => c.problem ?? []), [first] = wrong
  return {
    ...card, state: on.length ? 'on' : 'off', detail: works.length ? `${works.join(' and ')} ${works.length > 1 ? 'are' : 'is'} on` : '', costs: null, tries: '', test: null,
    problem: wrong.length < 2 ? first ?? null : { text: wrong.map(p => p.text).join(' '), fix: { label: 'See what to do' }, inside: wrong.every(p => p.inside) },
  }
}
