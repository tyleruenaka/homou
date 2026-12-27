import { createHmac, randomUUID } from 'node:crypto'
import { AppError } from '../lib/errors.ts'
import { getSetting, setSecret } from '../lib/settings.ts'

export const API = 'https://api.twilio.com'
export type Json = Record<string, any>
type Form = Record<string, string | string[] | undefined>
type Auth = { user: string; pass: string }

/** One of your phone numbers. */
export type Line = {
  sid: string; number: string; label?: string
  /** The number exactly as it was before the CRM touched it. */
  original: Json
  /** Set once every step worked. Texts and calls only run when it is there. Without it the number is on its way back to its old settings. */
  readyAt?: number
  /** Differs from what is set for all numbers. */
  greeting?: string; toVoicemail?: boolean
  /** Whose number it was when that greeting was written. Nobody else's callers hear it. Left out: everybody's. */
  greetingOf?: string
  /** Whether its calls are recorded. Left out, it is as the one switch for all numbers was set, from before each had its own. `notice`: what the other side hears about that, '' for nothing. */
  record?: boolean; notice?: string
  /** Its recordings are written down. */
  transcripts?: boolean
  /** Since when it is not on the Twilio account any more. */
  goneAt?: number
  /** What its calls go to now, when somebody changed that at Twilio. */
  elsewhere?: string
  /** Who rings, the way it was last sent to Twilio, see ringPlan(). Left out, it is the first person. */
  ring?: string
  /** Twilio knows what to ask when the script does not answer. */
  safe?: boolean
}
/** Everything the CRM created or changed at Twilio. Saved after every step, which is what makes setup undoable. */
export type PhoneState = {
  accountSid: string; accountName: string; keySid: string; keySecret: string
  lines: Line[]
  /** The number for people who do not know any of them yet. */
  defaultSid?: string
  /** One script answers the calls of all numbers. `script` says which version of it is there. */
  serviceSid?: string; environmentSid?: string; domain?: string; appSid?: string; identity?: string; script?: number
  /** What writes calls down at Twilio. */
  writerSid?: string
  /** The settings of the script as they were last sent. */
  sent?: string
}
export const sentTo = (s: PhoneState | null): Record<string, string> => JSON.parse(s?.sent ?? '{}')
/** Until now there was one number, and it sat right in the state. */
type OldState = Omit<PhoneState, 'lines'> & { lines?: Line[]; numberSid?: string; number?: string; original?: Json; readyAt?: number }
export function getState(): PhoneState | null {
  const saved = getSetting<OldState>('phone')
  if (!saved || saved.lines) return saved as PhoneState | null
  const { numberSid, number, original, readyAt, ...rest } = saved
  return { ...rest, lines: number ? [{ sid: numberSid ?? number, number, original: original ?? {}, readyAt }] : [], defaultSid: numberSid ?? number }
}
export const saveState = (state: PhoneState) => setSecret('phone', state)
/** Reads, changes and saves in one go, so nothing that was saved meanwhile is lost. */
export function changeState(edit: (s: PhoneState) => void): PhoneState {
  const s = getState()!
  edit(s)
  saveState(s)
  return s
}
export const changeLine = (sid: string, patch: Partial<Line>) => changeState(s => { s.lines = s.lines.map(l => (l.sid === sid ? { ...l, ...patch } : l)) })
/** With at least one number that works here. */
export const readyState = () => { const s = getState(); return s?.lines.some(l => l.readyAt) ? s : null }
export const readyLines = (s: PhoneState | null = getState()) => s?.lines.filter(l => l.readyAt) ?? []
export const defaultLine = (s: PhoneState | null = getState()) => { const lines = readyLines(s); return lines.find(l => l.sid === s!.defaultSid) ?? lines[0] ?? null }
/** What Twilio says a number can do. The keys come in both spellings. */
export const can = (n: Json, what: 'voice' | 'sms') => !n.capabilities || !!(n.capabilities[what] ?? n.capabilities[what.toUpperCase()])

export const timing = { buildPoll: 1000, lookups: [2_000, 5_000, 10_000], sendTimeout: 15_000, retry: 500 }
let rewrite = (url: string) => url
/** Tests only: sends every Twilio request to a stand-in on this computer. */
export function useFakeTwilio(base: string) {
  if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('The fake must run on this computer')
  rewrite = url => url.replace(/^https:\/\/([\w-]+)\.twilio\.com/, `${base}/$1`)
}

export class TwilioError extends AppError {
  twilioStatus: number
  twilioCode: number | null
  /** True when Twilio may have done it anyway, so it must not simply be repeated. */
  unsure: boolean
  constructor(message: string, opts: { status?: number; code?: number | null; unsure?: boolean } = {}) {
    super(message, { status: 502, code: opts.code === 21422 ? 'taken' : 'twilio' })
    this.twilioStatus = opts.status ?? 0
    this.twilioCode = opts.code ?? null
    this.unsure = opts.unsure ?? false
  }
}
/** Reasons a text or request fails, in plain words with what to do about it. */
const REASONS: Record<number, string> = {
  20003: 'Twilio did not accept your account. Check that it is active and has money in it, or connect it again in Settings.',
  20429: 'Twilio is busy. Wait a minute and try again.',
  21216: 'Twilio blocked this call. It only calls US and Canadian phones once it has verified who you are, which is free. Settings, Phone numbers shows how.',
  21211: 'That does not look like a real phone number. Check it and try again.',
  21408: 'Your Twilio account is not allowed to text that country. You can turn it on in Twilio under Messaging, Geo permissions.',
  21606: 'This number of yours cannot send texts. Choose another one to send from.',
  21608: 'Twilio has not verified your business yet, so you can only text numbers you verified with them. Settings, Phone numbers shows how to get verified.',
  21610: 'They replied STOP, so texts to them are blocked. They can text START to get them again.',
  21404: 'Your Twilio account may not buy numbers yet. Open Twilio, check that it is upgraded and has money in it, then try again.',
  21422: 'Somebody else just took that number. Pick another one.',
  21614: 'That number cannot get texts. It may be a landline, so try calling.',
  21617: 'This text is too long. Keep it under 1,600 characters.',
  21620: 'The picture could not be sent. Use a JPG, PNG or GIF under 5 MB.',
  21631: 'Phone companies there want an address for this number. Get it in Twilio, then use it here.',
  21649: 'Phone companies there want papers about you or your company for this number. Get it in Twilio, then use it here.',
  21635: 'That number is a landline and cannot get texts. Try calling.',
  95250: 'Twilio writes calls down with AI and wants you to accept its terms for that first. It takes one click on their page.',
  30002: 'Your Twilio account is suspended. Open Twilio to see why.',
  30003: 'Their phone is off or out of reach. Try again later.',
  30004: 'Their phone or carrier is blocking your texts. Try calling.',
  30005: 'That number is not in service. Check it with them.',
  30006: 'That number is a landline or cannot get texts. Try calling.',
  30007: 'The carrier marked this text as spam. Reword it, leave out links, and try again.',
  30008: 'The carrier did not say why it failed. Try again, or call them.',
  30019: 'The picture is too large for their carrier. Use a smaller one.',
  30022: 'Phone companies only take so many texts a minute from you. Try again in a few minutes.',
  30023: 'You reached the number of texts T-Mobile takes from you in a day. It starts again at midnight Pacific time.',
  30032: 'Your toll-free number is not verified for texting yet. Finish that in Twilio, then send this again.',
  30033: 'Carriers have paused your registration for business texting. Write to Twilio Support.',
  30034: 'US carriers blocked this because your number is not registered for business texting yet. Add it under Settings, Phone numbers. Then send this again.',
  30035: 'Carriers are still setting this number up. Wait up to a day and do not remove it, then send this again.',
}
Object.assign(REASONS, { 10005: REASONS[21216], 13225: REASONS[21216], 32005: REASONS[21216], 14107: REASONS[20429], 21611: REASONS[20429], 30001: REASONS[20429], 21217: REASONS[21211], 21659: REASONS[21606], 21605: REASONS[21617] })
export const reason = (code: number | string | null | undefined, fallback?: string | null) =>
  (code && REASONS[Number(code)]) || (fallback ? `Twilio said: ${fallback}` : 'The carrier did not deliver this text.')

const OFFLINE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH'])
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const header = (a: Auth) => `Basic ${Buffer.from(`${a.user}:${a.pass}`).toString('base64')}`
const keyAuth = (s: PhoneState): Auth => ({ user: s.keySid, pass: s.keySecret })

/** `once`: whatever happens, it is asked one single time. */
export async function request(auth: Auth, method: 'GET' | 'POST' | 'DELETE', url: string, body?: Form | FormData, timeout = 30_000, once = false, extra: Record<string, string> = {}): Promise<Json> {
  let payload: FormData | URLSearchParams | undefined
  if (body instanceof FormData) payload = body
  else if (body) {
    payload = new URLSearchParams()
    for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) if (x !== undefined) payload.append(k, x)
  }
  for (let attempt = 0; ; attempt++) {
    const again = attempt < 2 && !once
    let res: Response
    try {
      res = await fetch(rewrite(url), { method, headers: { ...extra, Authorization: header(auth) }, body: payload, signal: AbortSignal.timeout(timeout) })
    } catch (err) {
      const offline = OFFLINE.has((err as { cause?: { code?: string } }).cause?.code ?? '')
      if (method === 'GET' && again) { await sleep(timing.retry * 2 ** attempt); continue }
      throw new TwilioError(offline ? 'Could not reach Twilio. Check your internet connection and try again.' : 'Twilio did not answer. Try again in a minute.', { unsure: !offline && method !== 'GET' })
    }
    const text = await res.text().catch(() => '')
    let json: Json = {}
    try { json = JSON.parse(text) } catch { /* Deletes and gateway errors have no JSON. */ }
    if (res.ok) return json
    // 429 means Twilio did nothing with it, so any request may be repeated. After a 5xx only a read is safe to repeat.
    if (again && (res.status === 429 || (res.status >= 500 && method === 'GET'))) { await sleep(timing.retry * 2 ** attempt); continue }
    const code = json.code ?? (res.status === 401 ? 20003 : res.status === 429 ? 20429 : null)
    throw new TwilioError(reason(code, json.message ?? `error ${res.status}`), { status: res.status, code, unsure: res.status >= 500 && method !== 'GET' })
  }
}
export const twilio = (s: PhoneState, method: 'GET' | 'POST' | 'DELETE', url: string, body?: Form | FormData, timeout?: number, once?: boolean, extra?: Record<string, string>) => request(keyAuth(s), method, url, body, timeout, once, extra)
export const account = (s: Pick<PhoneState, 'accountSid'>) => `${API}/2010-04-01/Accounts/${s.accountSid}`

/** Pictures and recordings. Twilio needs the key for these, then forwards to a file store. */
export async function download(s: PhoneState, url: string) {
  const res = await fetch(rewrite(url), { headers: { Authorization: header(keyAuth(s)) }, signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new TwilioError('Twilio does not have that file ready yet.', { status: res.status })
  return { mime: (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0], data: Buffer.from(await res.arrayBuffer()) }
}

/** What a browser rings under. The first person has the one from before there was a team. */
export const identityOf = (s: PhoneState, person: { short: string }) => (person.short === '0' ? s.identity! : `${s.identity}_${person.short}`)
/** Lets the browser phone sign in for a while. Made here, so the key itself never leaves the server. */
export function voiceToken(s: PhoneState, identity = s.identity, ttl = 3600) {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${b64({ typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' })}.${b64({
    jti: `${s.keySid}-${randomUUID()}`, iss: s.keySid, sub: s.accountSid, iat: now, exp: now + ttl,
    grants: { identity, voice: { incoming: { allow: true }, outgoing: { application_sid: s.appSid } } },
  })}`
  return `${unsigned}.${createHmac('sha256', s.keySecret).update(unsigned).digest('base64url')}`
}
